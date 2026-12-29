import {
  getRpmShiftHint,
  interpolateTorqueNm,
  PRIORA_PHYSICS,
  wheelAngularVelToEngineRpm,
  type GearId,
} from '../config/prioraPhysics';
import {
  stepCarChassis,
  type CarChassisState,
  type CarInputState,
  type StepEnvironmentOptions,
} from './carChassis';

export type IgnitionState = 'off' | 'acc' | 'crank' | 'running' | 'stalled';

export interface DrivetrainInput {
  throttle: number; // 0..1
  clutchPedal: number; // 0 = released (engaged), 1 = pressed (disengaged)
  keyCranking: boolean;
  gearRequest?: GearId | null;
}

export interface DrivetrainTelemetry {
  ignition: IgnitionState;
  gear: GearId;
  rpm: number;
  engineTorqueNm: number;
  clutchTorqueNm: number;
  clutchPedal: number;
  clutchEngagement: number;
  clutchSlipRpm: number;
  clutchSlipping: boolean;
  gearboxInputRpm: number;
  axleTorqueNm: number;
  fuelCut: boolean;
  lugging: boolean;
  shiftHint: 'UP' | 'DOWN' | null;
  gearError: string | null;
  grindActive: boolean;
  vibrationIntensity: number; // 0..1 physics-driven vibration amplitude (0 when engine off / smooth cruise)
  vibrationFreqHz: number;
  vibrationEvent: 'none' | 'crank' | 'idle' | 'slip' | 'grind' | 'lug' | 'stall' | 'fuelcut';
}

export interface DrivetrainState {
  ignition: IgnitionState;
  gear: GearId;
  omegaEngineRadPerSec: number;
  fuelCut: boolean;
  crankTimerSec: number;
  stallTimerSec: number;
  postStartFlareSec: number;
  idleIntegral: number;
  /** Наполнение впуска 0..1: крутящий момент следует за педалью газа с задержкой. */
  intakeLoad: number;
  grindTimerSec: number;
  stallPulseTimerSec: number;
  lastGearError: string | null;
  lastGearErrorTimerSec: number;
  telemetry: DrivetrainTelemetry;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, v: number): number {
  const x = clamp((v - edge0) / (edge1 - edge0), 0, 1);
  return x * x * (3 - 2 * x);
}

/** Постоянные времени впуска: набор и сброс момента. */
const INTAKE_RISE_SEC = 0.06;
const INTAKE_FALL_SEC = 0.14;
/** Просадка оборотов, при которой регулятор холостого хода отдаёт весь запас. */
const IDLE_FULL_AUTHORITY_DROOP_RPM = 220;
/** Доли stallRpm: ниже DEAD двигатель глохнет мгновенно, выше FULL горит полноценно. */
const STALL_DEAD_FRACTION = 0.6;
const COMBUSTION_FULL_FRACTION = 0.92;
/** Трение скольжения диска относительно трения покоя. */
const CLUTCH_KINETIC_RATIO = 0.88;
const CLUTCH_SLIP_THRESHOLD_RAD_S = 4;
/** При полностью выжатом сцеплении двигатель отделён от колёс и не должен глохнуть от их остановки. */
const CLUTCH_STALL_RELEASE = 0.82;
/** Запас оборотов сверх отсечки, после которого понижение передачи блокируется. */
const DOWNSHIFT_OVERREV_MARGIN_RPM = 800;

export function computeClutchEngagement(clutchPedal: number): number {
  const {biteStart, biteEnd, engagementExponent} = PRIORA_PHYSICS.clutch;
  const c = clamp(clutchPedal, 0, 1);
  if (c >= biteEnd) return 0;
  if (c <= biteStart) return 1;
  const norm = (biteEnd - c) / (biteEnd - biteStart);
  return Math.pow(norm, engagementExponent);
}

export function createDrivetrainState(options?: {
  running?: boolean;
  gear?: GearId;
  rpm?: number;
}): DrivetrainState {
  const running = options?.running ?? false;
  const gear = options?.gear ?? 'N';
  const rpm = options?.rpm ?? (running ? PRIORA_PHYSICS.engine.idleRpm : 0);
  const omega = (rpm * 2 * Math.PI) / 60;
  const ignition: IgnitionState = running ? 'running' : 'off';

  return {
    ignition,
    gear,
    omegaEngineRadPerSec: omega,
    fuelCut: false,
    crankTimerSec: 0,
    stallTimerSec: 0,
    postStartFlareSec: 0,
    idleIntegral: 0,
    intakeLoad: 0,
    grindTimerSec: 0,
    stallPulseTimerSec: 0,
    lastGearError: null,
    lastGearErrorTimerSec: 0,
    telemetry: {
      ignition,
      gear,
      rpm,
      engineTorqueNm: 0,
      clutchTorqueNm: 0,
      clutchPedal: 0,
      clutchEngagement: 1,
      clutchSlipRpm: 0,
      clutchSlipping: false,
      gearboxInputRpm: 0,
      axleTorqueNm: 0,
      fuelCut: false,
      lugging: false,
      shiftHint: null,
      gearError: null,
      grindActive: false,
      vibrationIntensity: 0,
      vibrationFreqHz: 0,
      vibrationEvent: 'none',
    },
  };
}

export interface GearShiftResult {
  shifted: boolean;
  gear: GearId;
  error: string | null;
}

/**
 * Validates and executes an H-gate gear change (R, N, 1..5).
 * Shifting into gear requires clutch pressed while engine is turning or car is moving,
 * and shifting into Reverse requires low/zero forward speed.
 */
export function attemptGearShift(
  state: DrivetrainState,
  targetGear: GearId,
  clutchPedal: number,
  forwardSpeedKmh: number,
  throttle = 0,
): GearShiftResult {
  if (targetGear === state.gear) {
    return {shifted: false, gear: state.gear, error: null};
  }

  // Под нагрузкой шестерни зажаты: нейтраль без сцепления доступна только после сброса газа.
  if (targetGear === 'N') {
    if (clutchPedal <= 0.7 && throttle > 0.05) {
      const msg = 'Сбросьте газ или выжмите сцепление!';
      state.grindTimerSec = PRIORA_PHYSICS.transmission.shiftGrindDurationSec;
      state.lastGearError = msg;
      state.lastGearErrorTimerSec = 1.6;
      return {shifted: false, gear: state.gear, error: msg};
    }
    state.gear = 'N';
    state.lastGearError = null;
    state.lastGearErrorTimerSec = 0;
    return {shifted: true, gear: 'N', error: null};
  }

  const engineTurning =
    state.ignition === 'running' || state.ignition === 'crank' || state.omegaEngineRadPerSec > 8;
  const carMoving = Math.abs(forwardSpeedKmh) > 2.0;

  if ((engineTurning || carMoving) && clutchPedal <= PRIORA_PHYSICS.transmission.minClutchToShift) {
    const msg = 'Выжмите сцепление!';
    state.grindTimerSec = PRIORA_PHYSICS.transmission.shiftGrindDurationSec;
    state.lastGearError = msg;
    state.lastGearErrorTimerSec = 1.6;
    return {shifted: false, gear: state.gear, error: msg};
  }

  if (targetGear === 'R' && forwardSpeedKmh > PRIORA_PHYSICS.transmission.maxReverseEngageSpeedKmh) {
    const msg = 'Остановитесь для включения R';
    state.grindTimerSec = PRIORA_PHYSICS.transmission.shiftGrindDurationSec;
    state.lastGearError = msg;
    state.lastGearErrorTimerSec = 1.6;
    return {shifted: false, gear: state.gear, error: msg};
  }

  // Направление качения против передачи и перекрут коленвала при понижении
  const ratio = PRIORA_PHYSICS.transmission.gears[targetGear] * PRIORA_PHYSICS.transmission.finalDriveRatio;
  const syncRpm = ((forwardSpeedKmh / 3.6 / PRIORA_PHYSICS.tires.wheelRadiusM) * ratio * 60) / (2 * Math.PI);
  const againstRolling =
    targetGear !== 'R' && forwardSpeedKmh < -PRIORA_PHYSICS.transmission.maxReverseEngageSpeedKmh;
  const overRev =
    targetGear !== 'R' && syncRpm > PRIORA_PHYSICS.engine.fuelCutRpm + DOWNSHIFT_OVERREV_MARGIN_RPM;

  if (againstRolling || overRev) {
    const msg = overRev ? 'Слишком высокая скорость для этой передачи' : 'Остановитесь';
    state.grindTimerSec = PRIORA_PHYSICS.transmission.shiftGrindDurationSec;
    state.lastGearError = msg;
    state.lastGearErrorTimerSec = 1.6;
    return {shifted: false, gear: state.gear, error: msg};
  }

  state.gear = targetGear;
  state.lastGearError = null;
  state.lastGearErrorTimerSec = 0;
  return {shifted: true, gear: targetGear, error: null};
}

/**
 * Transitions ignition key (`off -> acc`, or clears `stalled` when turning key).
 */
export function setIgnitionPower(state: DrivetrainState, target: 'off' | 'acc'): void {
  if (target === 'off') {
    state.ignition = 'off';
    state.fuelCut = false;
    state.crankTimerSec = 0;
    state.stallTimerSec = 0;
    state.idleIntegral = 0;
  } else if (state.ignition === 'off' || state.ignition === 'stalled') {
    state.ignition = 'acc';
    state.crankTimerSec = 0;
    state.stallTimerSec = 0;
  }
}

export interface DrivetrainStepContext {
  wheelAngularVelFL: number;
  wheelAngularVelFR: number;
  forwardSpeedMps: number;
  estimatedRoadLoadForceN?: number;
}

export interface DrivetrainStepResult {
  frontAxleTorqueNm: number;
  vibrationIntensity: number;
  vibrationFreqHz: number;
}

interface DrivetrainPreparedStep {
  netEngineTorqueNm: number;
  engagement: number;
  totalRatio: number;
  cap: number;
  crankSpinning: boolean;
  clutchSlipping: boolean;
  clutchTorqueSum: number;
  clutchSubstepCount: number;
  minAxleTorqueNm: number;
}

function computeEngineStepTorque(
  state: DrivetrainState,
  throttle: number,
  keyCranking: boolean,
  dt: number,
  clutchPedal: number,
  prep: DrivetrainPreparedStep,
): void {
  const cfg = PRIORA_PHYSICS;
  const eng = cfg.engine;

  if (keyCranking) {
    if (state.ignition === 'off' || state.ignition === 'acc' || state.ignition === 'stalled') {
      state.ignition = 'crank';
      state.crankTimerSec = 0;
      state.stallTimerSec = 0;
      state.fuelCut = false;
    }
  } else if (state.ignition === 'crank') {
    state.ignition = 'acc';
    state.crankTimerSec = 0;
  }

  const rpm = (state.omegaEngineRadPerSec * 60) / (2 * Math.PI);

  if (rpm >= eng.fuelCutRpm) state.fuelCut = true;
  else if (state.fuelCut && rpm <= eng.fuelCutRecoverRpm) state.fuelCut = false;

  let netEngineTorqueNm = 0;
  let crankSpinning = false;

  if (state.ignition === 'crank') {
    crankSpinning = true;
    state.crankTimerSec += dt;
    const starterScale = clamp(1 - rpm / (eng.starterTargetRpm * 1.35), 0, 1);
    const starterT = eng.starterTorqueNm * starterScale;
    const compressionDrag = rpm > 10 ? 7 + rpm * 0.012 : 0;
    netEngineTorqueNm = starterT - compressionDrag;

    if (state.crankTimerSec >= eng.starterMinCrankSec && rpm >= eng.starterCatchRpm) {
      state.ignition = 'running';
      state.postStartFlareSec = 0.6;
      state.idleIntegral = 0;
      state.stallTimerSec = 0;
    }
  } else if (state.ignition === 'running') {
    const starting = state.postStartFlareSec > 0;
    const deadRpm = eng.stallRpm * STALL_DEAD_FRACTION;

    // Сцепление разрывает механическую связь с колёсами: остановка колёс
    // не должна продолжать таймер заглохания двигателя.
    if (clutchPedal >= CLUTCH_STALL_RELEASE) {
      state.stallTimerSec = 0;
    } else if (rpm < eng.stallRpm) {
      state.stallTimerSec = Math.min(eng.stallHoldSec, state.stallTimerSec + dt);
    } else {
      // Плавный спад таймера при возврате оборотов выше порога
      state.stallTimerSec = Math.max(0, state.stallTimerSec - 2.5 * dt);
    }

    const immediateDeadStall = rpm < deadRpm && clutchPedal < CLUTCH_STALL_RELEASE;
    const heldBelowStall =
      !starting &&
      clutchPedal < CLUTCH_STALL_RELEASE &&
      rpm < eng.stallRpm &&
      state.stallTimerSec >= eng.stallHoldSec;

    if (immediateDeadStall || heldBelowStall) {
      state.ignition = 'stalled';
      state.stallPulseTimerSec = 0.28;
      state.idleIntegral = 0;
      state.intakeLoad = 0;
      state.fuelCut = false;
    } else {
      const targetIdle = starting ? eng.idleTargetFlareRpm : eng.idleRpm;

      // Closed-throttle pumping + internal friction curve (-14 Nm idle, -36 Nm @ 4000, -58 Nm @ 6500)
      const closedBraking =
        rpm <= 900
          ? -14 * clamp(rpm / 800, 0, 1)
          : -(
              14 +
              (eng.engineBrakingNmAt4000 - 14) * clamp((rpm - 900) / (4000 - 900), 0, 1) +
              28 * clamp((rpm - 4000) / (6500 - 4000), 0, 1.15)
            );

      // Регулятор холостого хода работает всегда: при просадке он поддерживает
      // двигатель и с закрытым, и с приоткрытым дросселем
      let iacTorque = 0;
      if (rpm < targetIdle + 240) {
        const err = targetIdle - rpm;
        const integralRate = throttle < 0.08 ? err : -state.idleIntegral * 3;
        state.idleIntegral = clamp(state.idleIntegral + integralRate * dt, -260, 420);
        const kp = Math.max(
          eng.idleKp,
          err > 0 ? eng.idleRegulatorMaxTorqueNm / IDLE_FULL_AUTHORITY_DROOP_RPM : 0,
        );
        const rawIac = 14 + err * kp + state.idleIntegral * eng.idleKi;
        iacTorque = clamp(rawIac, 0, eng.idleRegulatorMaxTorqueNm);
      } else {
        state.idleIntegral *= 1 - Math.min(1, 3 * dt);
      }

      // Наполнение впуска: после сброса газа момент спадает не мгновенно
      const rpmRatio = clamp(rpm / eng.peakPowerRpm, 0.08, 1.15);
      const thPow = Math.pow(throttle, 1.35);
      const rawFlow = thPow / (thPow + 0.35 * rpmRatio);
      const targetLoad = clamp(rawFlow * (1 + 0.35 * rpmRatio), 0, 1);
      const tau = targetLoad > state.intakeLoad ? INTAKE_RISE_SEC : INTAKE_FALL_SEC;
      state.intakeLoad += (targetLoad - state.intakeLoad) * (1 - Math.exp(-dt / tau));

      const idleTorque = iacTorque + closedBraking;
      let running = closedBraking;
      if (!state.fuelCut) {
        const wot = interpolateTorqueNm(Math.max(rpm, 350));
        const driverTorque = closedBraking + state.intakeLoad * (wot - closedBraking);
        running = Math.max(idleTorque, driverTorque);
      }

      // На очень низких оборотах сгорание срывается, остаётся только сопротивление
      const combustion = starting ? 1 : smoothstep(deadRpm, eng.stallRpm * COMBUSTION_FULL_FRACTION, rpm);
      netEngineTorqueNm = combustion * running - (1 - combustion) * eng.internalFrictionNm;
    }
  }

  if (state.ignition === 'off' || state.ignition === 'acc' || state.ignition === 'stalled') {
    state.intakeLoad = 0;
    // Трение и компрессия; при нулевых оборотах их удерживающее действие считает solver
    netEngineTorqueNm = state.omegaEngineRadPerSec > 0.1 ? -(eng.internalFrictionNm * 1.15 + rpm * 0.008) : 0;
  }

  prep.netEngineTorqueNm = netEngineTorqueNm;
  prep.crankSpinning = crankSpinning;
}

function finalizeTelemetry(
  state: DrivetrainState,
  prep: DrivetrainPreparedStep,
  throttle: number,
  clutchPedal: number,
  wheelAvgOmega: number,
): DrivetrainStepResult {
  const cfg = PRIORA_PHYSICS;
  const eng = cfg.engine;
  const trans = cfg.transmission;

  if (
    (state.ignition === 'off' || state.ignition === 'acc' || state.ignition === 'stalled') &&
    state.omegaEngineRadPerSec < 0.2
  ) {
    state.omegaEngineRadPerSec = 0;
  }

  const rpm = (state.omegaEngineRadPerSec * 60) / (2 * Math.PI);
  const avgClutchTorqueNm = prep.clutchSubstepCount > 0 ? prep.clutchTorqueSum / prep.clutchSubstepCount : 0;
  const frontAxleTorqueNm =
    prep.totalRatio !== 0 ? avgClutchTorqueNm * prep.totalRatio * trans.efficiency : 0;
  const gearboxInputOmega = prep.totalRatio !== 0 ? wheelAvgOmega * prep.totalRatio : 0;
  const gearboxInputRpm = (gearboxInputOmega * 60) / (2 * Math.PI);

  const clutchSlipRpm = prep.totalRatio !== 0 && prep.engagement > 0.01 ? rpm - gearboxInputRpm : 0;
  const isGearHigh = state.gear === '2' || state.gear === '3' || state.gear === '4' || state.gear === '5';
  const lugging =
    state.ignition === 'running' &&
    isGearHigh &&
    prep.engagement > 0.5 &&
    throttle > 0.3 &&
    rpm >= eng.stallRpm &&
    rpm < eng.luggingRpmThreshold;

  let vibrationIntensity = 0;
  let vibrationFreqHz = 0;
  let vibrationEvent: DrivetrainTelemetry['vibrationEvent'] = 'none';

  if (state.grindTimerSec > 0) {
    vibrationIntensity = Math.max(
      vibrationIntensity,
      0.55 * (state.grindTimerSec / trans.shiftGrindDurationSec),
    );
    vibrationFreqHz = 34;
    vibrationEvent = 'grind';
  }
  if (state.stallPulseTimerSec > 0) {
    vibrationIntensity = Math.max(vibrationIntensity, 0.45 * (state.stallPulseTimerSec / 0.28));
    vibrationFreqHz = 14;
    vibrationEvent = 'stall';
  }
  if (prep.crankSpinning) {
    vibrationIntensity = Math.max(vibrationIntensity, 0.28);
    vibrationFreqHz = Math.max(6, (rpm / 60) * 2);
    vibrationEvent = 'crank';
  }
  if (prep.engagement > 0.02 && prep.engagement < 0.98 && prep.clutchSlipping) {
    const biteVib = 0.1 + 0.12 * prep.engagement;
    if (biteVib > vibrationIntensity) {
      vibrationIntensity = biteVib;
      vibrationFreqHz = 28;
      vibrationEvent = 'slip';
    }
  }
  if (lugging) {
    const lugFactor = clamp((eng.luggingRpmThreshold - rpm) / 650, 0.1, 1) * throttle;
    const lugVib = 0.2 + 0.38 * lugFactor;
    if (lugVib > vibrationIntensity) {
      vibrationIntensity = lugVib;
      vibrationFreqHz = Math.max(11, (rpm / 60) * 1.4);
      vibrationEvent = 'lug';
    }
  }
  if (state.fuelCut && throttle > 0.5) {
    if (0.26 > vibrationIntensity) {
      vibrationIntensity = 0.26;
      vibrationFreqHz = 16;
      vibrationEvent = 'fuelcut';
    }
  }

  const t = state.telemetry;
  t.ignition = state.ignition;
  t.gear = state.gear;
  t.rpm = rpm;
  t.engineTorqueNm = prep.netEngineTorqueNm;
  t.clutchTorqueNm = avgClutchTorqueNm;
  t.clutchPedal = clutchPedal;
  t.clutchEngagement = prep.engagement;
  t.clutchSlipRpm = clutchSlipRpm;
  t.clutchSlipping = prep.clutchSlipping;
  t.gearboxInputRpm = gearboxInputRpm;
  t.axleTorqueNm = frontAxleTorqueNm;
  t.fuelCut = state.fuelCut;
  t.lugging = lugging;
  t.shiftHint = state.ignition === 'running' ? getRpmShiftHint(rpm, state.gear) : null;
  t.gearError = state.lastGearError;
  t.grindActive = state.grindTimerSec > 0;
  t.vibrationIntensity = vibrationIntensity;
  t.vibrationFreqHz = vibrationFreqHz;
  t.vibrationEvent = vibrationEvent;

  void wheelAngularVelToEngineRpm;

  return {
    frontAxleTorqueNm,
    vibrationIntensity,
    vibrationFreqHz,
  };
}

function advanceTimersAndGear(
  state: DrivetrainState,
  input: DrivetrainInput,
  dt: number,
  forwardSpeedKmh: number,
  clutchPedal: number,
): void {
  if (state.grindTimerSec > 0) state.grindTimerSec = Math.max(0, state.grindTimerSec - dt);
  if (state.stallPulseTimerSec > 0) {
    state.stallPulseTimerSec = Math.max(0, state.stallPulseTimerSec - dt);
  }
  if (state.lastGearErrorTimerSec > 0) {
    state.lastGearErrorTimerSec = Math.max(0, state.lastGearErrorTimerSec - dt);
    if (state.lastGearErrorTimerSec === 0) state.lastGearError = null;
  }
  if (state.postStartFlareSec > 0) {
    state.postStartFlareSec = Math.max(0, state.postStartFlareSec - dt);
  }
  if (input.gearRequest !== undefined && input.gearRequest !== null) {
    attemptGearShift(state, input.gearRequest, clutchPedal, forwardSpeedKmh, input.throttle);
  }
}

// A drivetrain owns its scratch buffers and 720 Hz callbacks. Do not retain
// chassis or world objects in module-level strong references across resets.
function createCoupling(state: DrivetrainState) {
  const cfg = PRIORA_PHYSICS;
  const invIe = 1 / cfg.engine.inertiaKgM2;
  const Iw = cfg.tires.wheelInertiaKgM2;
  const eff = cfg.transmission.efficiency;
  const inputBuffer: CarInputState = {steer: 0, throttle: 0, brake: 0, handbrake: false};
  const environment: StepEnvironmentOptions = {};
  const prep: DrivetrainPreparedStep = {
    netEngineTorqueNm: 0,
    engagement: 0,
    totalRatio: 0,
    cap: 0,
    crankSpinning: false,
    clutchSlipping: false,
    clutchTorqueSum: 0,
    clutchSubstepCount: 0,
    minAxleTorqueNm: 0,
  };
  let throttle = 0,
    clutchPedal = 0,
    invIwGb = 0;
  function prepare(input: DrivetrainInput, dt: number, forwardSpeedMps: number) {
    throttle = clamp(input.throttle, 0, 1);
    clutchPedal = clamp(input.clutchPedal, 0, 1);
    advanceTimersAndGear(state, input, dt, forwardSpeedMps * 3.6, clutchPedal);
    computeEngineStepTorque(state, throttle, input.keyCranking, dt, clutchPedal, prep);
    prep.engagement = computeClutchEngagement(clutchPedal);
    prep.totalRatio = cfg.transmission.gears[state.gear] * cfg.transmission.finalDriveRatio;
    prep.cap = prep.engagement * cfg.clutch.maxStaticTorqueNm;
    prep.clutchSlipping = false;
    prep.clutchTorqueSum = prep.clutchSubstepCount = prep.minAxleTorqueNm = 0;
    invIwGb = (prep.totalRatio * prep.totalRatio * eff) / (2 * Iw);
  }
  const solveSubstep = (
    subDt: number,
    omegaFL: number,
    omegaFR: number,
    tireTorqueFL: number,
    tireTorqueFR: number,
    brakeCapFL = 0,
    brakeCapFR = 0,
  ): number => {
    const {netEngineTorqueNm, totalRatio, cap} = prep;
    let clutchT = 0;
    let engineTorque = netEngineTorqueNm;
    const engineOff = state.ignition === 'off' || state.ignition === 'acc' || state.ignition === 'stalled';
    let heldByCompression = false;
    if (totalRatio !== 0 && cap > 0.05) {
      const wheelAvg = 0.5 * (omegaFL + omegaFR);
      const totalTireTorque = tireTorqueFL + tireTorqueFR;
      const totalBrakeCap = brakeCapFL + brakeCapFR;
      const omegaEFree = state.omegaEngineRadPerSec + netEngineTorqueNm * invIe * subDt;

      // Apply tire + rolling resistance first, then clamp wheel deceleration via brake torque
      // so holding brakes at standstill never flips omegaWFree backward in the clutch solver.
      const omegaWAfterTire = wheelAvg - (totalTireTorque / (2 * Iw)) * subDt;
      const maxBrakeDeltaW = (totalBrakeCap / (2 * Iw)) * subDt;
      const omegaWFree =
        Math.abs(omegaWAfterTire) <= maxBrakeDeltaW
          ? 0
          : omegaWAfterTire - Math.sign(omegaWAfterTire) * maxBrakeDeltaW;

      // When brakes hold wheels still against clutch engagement, treat the braked wheels as
      // anchored (infinite inertia up to totalBrakeCap) so dumping the clutch on the brake stalls cleanly.
      const wheelHeldByBrake = omegaWFree === 0 && totalBrakeCap > 20;
      const invIwEff = wheelHeldByBrake ? 0 : invIwGb;

      const rawSyncClutchT = (omegaEFree - omegaWFree * totalRatio) / ((invIe + invIwEff) * subDt);
      const slip = state.omegaEngineRadPerSec - wheelAvg * totalRatio;
      const limit = Math.abs(slip) > CLUTCH_SLIP_THRESHOLD_RAD_S ? cap * CLUTCH_KINETIC_RATIO : cap;
      if (Math.abs(rawSyncClutchT) > limit) {
        prep.clutchSlipping = true;
        clutchT = Math.sign(rawSyncClutchT) * limit;
      } else {
        clutchT = rawSyncClutchT;
      }

      // If the brake cannot hold the full clutch torque, fall back to dynamic wheel acceleration
      if (wheelHeldByBrake && Math.abs(clutchT * totalRatio * eff) > totalBrakeCap) {
        const dynRaw = omegaEFree / ((invIe + invIwGb) * subDt);
        clutchT = clamp(dynRaw, -limit, limit);
      }

      // Заглохший двигатель на передаче удерживает машину компрессией
      if (engineOff && state.omegaEngineRadPerSec < 0.5) {
        const holdT = (-omegaWFree * totalRatio) / (invIwGb * subDt);
        const holdCap = Math.min(cap, cfg.engine.internalFrictionNm * 1.15);
        // Отрицательный holdT означает вращение вперёд: его ограничивает компрессия,
        // положительный означает откат назад
        if (Math.abs(holdT) <= holdCap) {
          clutchT = holdT;
          heldByCompression = true;
        } else if (holdT > 0) {
          clutchT = holdCap;
          heldByCompression = true;
          prep.clutchSlipping = true;
        } else {
          engineTorque = -holdCap;
          const driveT = (-holdCap * invIe * subDt - omegaWFree * totalRatio) / ((invIe + invIwGb) * subDt);
          clutchT = clamp(driveT, -cap, cap);
        }
      }
    }
    prep.clutchTorqueSum += clutchT;
    prep.clutchSubstepCount++;
    state.omegaEngineRadPerSec = heldByCompression
      ? 0
      : Math.max(0, state.omegaEngineRadPerSec + (engineTorque - clutchT) * invIe * subDt);
    const axleTorque = clutchT * totalRatio * eff;
    if (axleTorque < prep.minAxleTorqueNm) prep.minAxleTorqueNm = axleTorque;
    return axleTorque;
  };

  environment.frontAxleSubstepSolver = solveSubstep;
  return {
    inputBuffer,
    environment,
    prepare,
    solveSubstep,
    finalize: (wheelAvgOmega: number) => finalizeTelemetry(state, prep, throttle, clutchPedal, wheelAvgOmega),
  };
}

const couplings = new WeakMap<DrivetrainState, ReturnType<typeof createCoupling>>();
export function prepareCoupledDrivetrainStep(
  state: DrivetrainState,
  input: DrivetrainInput,
  dt: number,
  forwardSpeedMps: number,
) {
  let coupled = couplings.get(state);
  if (!coupled) {
    coupled = createCoupling(state);
    couplings.set(state, coupled);
  }
  coupled.prepare(input, dt, forwardSpeedMps);
  return coupled;
}

/**
 * Standalone 120 Hz drivetrain step (for diagnostics or unit tests without full chassis coupling).
 */
export function stepDrivetrain(
  state: DrivetrainState,
  input: DrivetrainInput,
  dt: number,
  ctx: DrivetrainStepContext,
): DrivetrainStepResult {
  const cfg = PRIORA_PHYSICS;
  const coupled = prepareCoupledDrivetrainStep(state, input, dt, ctx.forwardSpeedMps);
  const substeps = 6;
  const subDt = dt / substeps;
  const R = cfg.tires.wheelRadiusM;
  const gearRatio = cfg.transmission.gears[state.gear];
  const totalRatio = gearRatio * cfg.transmission.finalDriveRatio;
  const eqWheelInertia = 0.5 * (cfg.chassis.massKg * R * R + 2 * cfg.tires.wheelInertiaKgM2);
  let wAvg = 0.5 * (ctx.wheelAngularVelFL + ctx.wheelAngularVelFR);
  const roadLoadT = 0.5 * (ctx.estimatedRoadLoadForceN ?? 0) * R;
  for (let s = 0; s < substeps; s++) {
    const axleT = coupled.solveSubstep(subDt, wAvg, wAvg, roadLoadT, roadLoadT);
    if (totalRatio !== 0) {
      wAvg += ((axleT - 2 * roadLoadT) / (2 * eqWheelInertia)) * subDt;
    }
  }
  return coupled.finalize(0.5 * (ctx.wheelAngularVelFL + ctx.wheelAngularVelFR));
}

/**
 * Advances both the 1.6 16V drivetrain and 4-wheel Priora chassis over `dt` (120 Hz)
 * with exact 720 Hz synchronous clutch/front-wheel coupling.
 */
export function stepCoupledPowertrain(
  chassis: CarChassisState,
  drivetrain: DrivetrainState,
  driveIn: DrivetrainInput,
  carIn: Omit<CarInputState, 'throttle'>,
  dt: number,
  env: Omit<StepEnvironmentOptions, 'frontAxleSubstepSolver' | 'frontAxleTorqueOverrideNm'> = {},
): DrivetrainStepResult {
  const coupled = prepareCoupledDrivetrainStep(drivetrain, driveIn, dt, chassis.telemetry.forwardSpeedMps);
  const {inputBuffer, environment} = coupled;
  inputBuffer.throttle = driveIn.throttle;
  inputBuffer.brake = carIn.brake;
  inputBuffer.steer = carIn.steer;
  inputBuffer.handbrake = carIn.handbrake;
  inputBuffer.tempReverse = carIn.tempReverse;
  environment.world = env.world;
  environment.sampler = env.sampler;
  stepCarChassis(chassis, inputBuffer, dt, environment);
  return coupled.finalize(
    0.5 * (chassis.wheels[0].angularVelRadPerSec + chassis.wheels[1].angularVelRadPerSec),
  );
}
