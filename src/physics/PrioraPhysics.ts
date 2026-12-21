import {PRIORA_PHYSICS, type GearId} from '../config/prioraPhysics';
import type {SurfaceSampler} from '../world/surface';
import type {WorldModel} from '../world/model';
import {
  createCarChassisState,
  type CarChassisState,
  type CarPhysicsTelemetry,
} from './carChassis';
import {
  attemptGearShift,
  createDrivetrainState,
  setIgnitionPower,
  stepCoupledPowertrain,
  type DrivetrainState,
  type DrivetrainTelemetry,
} from './drivetrain';

// ============================================================================
// ТЮНИНГ-КОНСТАНТЫ LADA PRIORA 2 (ВАЗ-21704/21724, 1.6 16V 21127, 5МТ)
// Удобны для быстрой подстройки поведения под мобильные устройства (Android).
// ============================================================================
export const PRIORA_TUNING_CONSTANTS = {
  /** Масса автомобиля: 1163 кг снаряжённая + 80 кг водитель */
  MASS_KG: PRIORA_PHYSICS.chassis.massKg,
  /** Колёсная база (м) и колея передней/задней осей (м) */
  WHEELBASE_M: PRIORA_PHYSICS.chassis.wheelbaseM,
  FRONT_TRACK_M: PRIORA_PHYSICS.chassis.frontTrackWidthM,
  REAR_TRACK_M: PRIORA_PHYSICS.chassis.rearTrackWidthM,
  /** Высота центра масс (м) */
  COG_HEIGHT_M: PRIORA_PHYSICS.chassis.cogHeightM,

  /** Жёсткость пружин (Н/м): мягкая энергоёмкая стоковая подвеска */
  FRONT_SPRING_N_PER_M: PRIORA_PHYSICS.suspension.frontSpringNPerM,
  REAR_SPRING_N_PER_M: PRIORA_PHYSICS.suspension.rearSpringNPerM,
  /** Амортизаторы сжатия / отбоя (Н·с/м) */
  FRONT_DAMPER_BUMP: PRIORA_PHYSICS.suspension.frontDamperBumpNsPerM,
  FRONT_DAMPER_REBOUND: PRIORA_PHYSICS.suspension.frontDamperReboundNsPerM,
  REAR_DAMPER_BUMP: PRIORA_PHYSICS.suspension.rearDamperBumpNsPerM,
  REAR_DAMPER_REBOUND: PRIORA_PHYSICS.suspension.rearDamperReboundNsPerM,
  /** Стабилизаторы поперечной устойчивости (Н/м) */
  FRONT_ANTI_ROLL_N_PER_M: PRIORA_PHYSICS.suspension.frontAntiRollNPerM,
  REAR_ANTI_ROLL_N_PER_M: PRIORA_PHYSICS.suspension.rearAntiRollNPerM,

  /** Шины 185/65 R14: пиковый коэффициент сцепления и радиус колеса */
  TIRE_DRY_MU: PRIORA_PHYSICS.tires.dryGripPeakMu,
  TIRE_WET_MU: PRIORA_PHYSICS.tires.wetGripPeakMu,
  TIRE_RADIUS_M: PRIORA_PHYSICS.tires.wheelRadiusM,

  /** Двигатель ВАЗ-21127: 106 л.с. @ 5800, 148 Н·м @ 4000–4200, отсечка 6200 об/мин */
  ENGINE_PEAK_POWER_HP: PRIORA_PHYSICS.engine.peakPowerHp,
  ENGINE_PEAK_TORQUE_NM: PRIORA_PHYSICS.engine.peakTorqueNm,
  ENGINE_REDLINE_RPM: PRIORA_PHYSICS.engine.redlineRpm,
  ENGINE_FUEL_CUT_RPM: PRIORA_PHYSICS.engine.fuelCutRpm,

  /** Оптимизация шага физики под Android (защита от «улёта» при лагах FPS) */
  FIXED_DT_SEC: PRIORA_PHYSICS.simulation.fixedDt,
  MAX_DELTA_TIME_SEC: PRIORA_PHYSICS.simulation.maxFrameDt,
  MAX_SUBSTEPS_PER_FRAME: 8,

  /** Длительность выжима сцепления при смене передачи в авторежиме (сек) */
  AUTO_SHIFT_CLUTCH_DIP_SEC: PRIORA_PHYSICS.transmission.shiftClutchDipSec,
} as const;

export interface PrioraMobileControlsInput {
  /** Газ: 0..1 */
  throttle: number;
  /** Тормоз: 0..1 */
  brake: number;
  /** Ручник: boolean или 0..1 (> 0.5 считается затянутым) */
  handbrake: boolean | number;
  /**
   * Поворот руля:
   * - стандартный диапазон -1 (вправо) .. +1 (влево), либо
   * - нормализованный 0..1 (0 = вправо, 0.5 = прямо, 1 = влево), если задан `steerIs01: true`
   */
  steer: number;
  /** Если true, входной `steer` интерпретируется как 0..1 (центр = 0.5) */
  steerIs01?: boolean;
  /** Сцепление (для ручного режима): 0 = отпущено, 1 = выжато */
  clutchPedal?: number;
  /** Запрос переключения передачи (для ручной МКПП) */
  gearRequest?: GearId | null;
  /** Удержание ключа стартера */
  keyCranking?: boolean;
}

export interface PrioraSpawnOptions {
  x?: number;
  y?: number;
  z?: number;
  headingRad?: number;
  autoShift?: boolean;
  startRunning?: boolean;
  initialGear?: GearId;
  roadWetness?: number;
}

export interface PrioraStepEnvironment {
  sampler?: SurfaceSampler;
  world?: WorldModel | null;
}

export interface PrioraSnapshot {
  chassis: CarPhysicsTelemetry;
  drivetrain: DrivetrainTelemetry;
  position: {x: number; y: number; z: number};
  orientation: {x: number; y: number; z: number; w: number};
  autoShift: boolean;
  shiftingNow: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

const FORWARD_GEARS: readonly GearId[] = ['1', '2', '3', '4', '5'];

/**
 * Модульный симулятор физики Lada Priora (ВАЗ-2170) с фиксированным шагом 120 Гц,
 * защитой от скачков deltaTime, поддержкой мобильного управления и реалистичной
 * связкой «двигатель ВАЗ-21127 — сцепление — 5МТ — МакФерсон/балка — шины 185/65 R14».
 */
export class PrioraPhysics {
  public readonly chassis: CarChassisState;
  public readonly drivetrain: DrivetrainState;

  private accumulatorSec = 0;
  private autoShiftEnabled: boolean;
  private shiftPhaseTimerSec = 0;
  private pendingAutoTargetGear: GearId | null = null;
  private shiftChangedDuringDip = false;
  private shiftCooldownSec = 0;

  private controls: {
    throttle: number;
    brake: number;
    handbrake: boolean;
    steer: number;
    clutchPedal: number;
    gearRequest: GearId | null;
    keyCranking: boolean;
  } = {
    throttle: 0,
    brake: 0,
    handbrake: false,
    steer: 0,
    clutchPedal: 0,
    gearRequest: null,
    keyCranking: false,
  };

  constructor(options: PrioraSpawnOptions = {}) {
    this.autoShiftEnabled = options.autoShift ?? true;
    const startRunning = options.startRunning ?? true;
    const initialGear = options.initialGear ?? (this.autoShiftEnabled ? '1' : 'N');

    this.chassis = createCarChassisState({
      x: options.x ?? 0,
      y: options.y ?? 0,
      z: options.z ?? 0,
      heading: options.headingRad ?? 0,
      roadWetness: options.roadWetness ?? 0,
    });
    this.drivetrain = createDrivetrainState({
      running: startRunning,
      gear: initialGear,
    });
  }

  /** Включить или отключить ассистент переключения передач с паузой сцепления */
  public setAutoShift(enabled: boolean): void {
    this.autoShiftEnabled = enabled;
  }

  /** Задать влажность покрытия: 0 = сухой асфальт, 1 = мокрый */
  public setRoadWetness(wetness: number): void {
    this.chassis.roadWetness = clamp(wetness, 0, 1);
  }

  /** Управление замком зажигания ('off' | 'acc') */
  public setIgnitionPower(target: 'off' | 'acc'): void {
    setIgnitionPower(this.drivetrain, target);
  }

  /**
   * Плавное мобильное/сенсорное управление:
   * - throttle, brake: [0..1]
   * - handbrake: boolean или [0..1]
   * - steer: [-1..+1] либо [0..1] при steerIs01=true
   */
  public setMobileControls(input: PrioraMobileControlsInput): void {
    const rawSteer = input.steerIs01 ? clamp(input.steer, 0, 1) * 2 - 1 : clamp(input.steer, -1, 1);
    this.controls.throttle = clamp(input.throttle, 0, 1);
    this.controls.brake = clamp(input.brake, 0, 1);
    this.controls.handbrake =
      typeof input.handbrake === 'number' ? input.handbrake > 0.5 : Boolean(input.handbrake);
    this.controls.steer = rawSteer;
    if (input.clutchPedal !== undefined) {
      this.controls.clutchPedal = clamp(input.clutchPedal, 0, 1);
    }
    if (input.gearRequest !== undefined) {
      this.controls.gearRequest = input.gearRequest;
    }
    this.controls.keyCranking = Boolean(input.keyCranking);
  }

  /**
   * Обновление физики на один кадр рендера с жёстким ограничением deltaTime,
   * чтобы при просадках FPS на Android кузов оставался стабильным.
   */
  public step(deltaTimeSec: number, env: PrioraStepEnvironment = {}): PrioraSnapshot {
    const clampedDt = clamp(
      Number.isFinite(deltaTimeSec) ? deltaTimeSec : 0,
      0,
      PRIORA_TUNING_CONSTANTS.MAX_DELTA_TIME_SEC,
    );
    this.accumulatorSec += clampedDt;

    const fixedDt = PRIORA_TUNING_CONSTANTS.FIXED_DT_SEC;
    let substeps = 0;
    while (
      this.accumulatorSec >= fixedDt - 1e-12 &&
      substeps < PRIORA_TUNING_CONSTANTS.MAX_SUBSTEPS_PER_FRAME
    ) {
      this.stepFixed(fixedDt, env);
      this.accumulatorSec -= fixedDt;
      substeps++;
    }

    // Если аккумулятор переполнен после длинного фриза, сбрасываем остаток
    if (substeps >= PRIORA_TUNING_CONSTANTS.MAX_SUBSTEPS_PER_FRAME) {
      this.accumulatorSec = 0;
    }

    return this.getSnapshot();
  }

  private stepFixed(dt: number, env: PrioraStepEnvironment): void {
    let throttle = this.controls.throttle;
    let clutchPedal = this.controls.clutchPedal;
    let gearReq = this.controls.gearRequest;
    this.controls.gearRequest = null;

    if (this.autoShiftEnabled) {
      const auto = this.computeAutoClutchAndShift(dt, throttle, this.controls.brake);
      throttle = auto.throttle;
      clutchPedal = auto.clutchPedal;
      if (auto.gearRequest !== null) {
        gearReq = auto.gearRequest;
      }
    }

    stepCoupledPowertrain(
      this.chassis,
      this.drivetrain,
      {
        throttle,
        clutchPedal,
        keyCranking: this.controls.keyCranking,
        gearRequest: gearReq,
      },
      {
        brake: this.controls.brake,
        steer: this.controls.steer,
        handbrake: this.controls.handbrake,
      },
      dt,
      env,
    );
  }

  /**
   * Ассистент МКПП с имитацией выжима сцепления и кратковременного сброса газа:
   * - плавный старт с 1-й передачи без заглохания на месте;
   * - переключение вверх/вниз с потерей тяги на время хода вилки и сцепления (~0.24 с).
   */
  private computeAutoClutchAndShift(
    dt: number,
    throttleIn: number,
    brakeIn: number,
  ): {throttle: number; clutchPedal: number; gearRequest: GearId | null} {
    if (this.shiftCooldownSec > 0) {
      this.shiftCooldownSec = Math.max(0, this.shiftCooldownSec - dt);
    }

    const speedKmh = this.chassis.telemetry.speedKmh;
    const fwdSpeedMps = this.chassis.telemetry.forwardSpeedMps;
    const rpm = this.drivetrain.telemetry.rpm;
    const currentGear = this.drivetrain.gear;

    // 1. Если сейчас идёт переключение передачи — выжимаем сцепление и отпускаем газ
    if (this.shiftPhaseTimerSec > 0 && this.pendingAutoTargetGear) {
      this.shiftPhaseTimerSec = Math.max(0, this.shiftPhaseTimerSec - dt);
      const halfDur = PRIORA_TUNING_CONSTANTS.AUTO_SHIFT_CLUTCH_DIP_SEC * 0.5;
      let gearRequest: GearId | null = null;
      if (!this.shiftChangedDuringDip && this.shiftPhaseTimerSec <= halfDur) {
        this.shiftChangedDuringDip = true;
        gearRequest = this.pendingAutoTargetGear;
      }
      if (this.shiftPhaseTimerSec === 0) {
        this.pendingAutoTargetGear = null;
        this.shiftChangedDuringDip = false;
        this.shiftCooldownSec = 0.45;
      }
      return {
        throttle: 0.05,
        clutchPedal: 1.0,
        gearRequest,
      };
    }

    // 2. Автовыбор 1-й / задней на малой скорости
    if (currentGear === 'N' && (throttleIn > 0.05 || brakeIn > 0.05)) {
      attemptGearShift(this.drivetrain, '1', 1.0, fwdSpeedMps * 3.6);
    }

    // 3. Проверка необходимости переключения вверх/вниз в движении
    const gearIdx = FORWARD_GEARS.indexOf(currentGear);
    if (this.shiftCooldownSec <= 0 && gearIdx >= 0) {
      // Переключение вверх у отсечки (~6180 об/мин под полным газом, ~3400 при спокойной езде)
      const upshiftRpm = throttleIn > 0.65 ? 6180 : 3400;
      if (gearIdx < FORWARD_GEARS.length - 1 && rpm >= upshiftRpm && speedKmh > 12) {
        this.pendingAutoTargetGear = FORWARD_GEARS[gearIdx + 1];
        this.shiftPhaseTimerSec = PRIORA_TUNING_CONSTANTS.AUTO_SHIFT_CLUTCH_DIP_SEC;
        this.shiftChangedDuringDip = false;
        return {throttle: 0.05, clutchPedal: 1.0, gearRequest: null};
      }

      // Переключение вниз при падении оборотов ниже 1650 об/мин
      if (gearIdx > 0 && rpm < 1650 && speedKmh > 6) {
        this.pendingAutoTargetGear = FORWARD_GEARS[gearIdx - 1];
        this.shiftPhaseTimerSec = PRIORA_TUNING_CONSTANTS.AUTO_SHIFT_CLUTCH_DIP_SEC;
        this.shiftChangedDuringDip = false;
        return {throttle: 0.05, clutchPedal: 1.0, gearRequest: null};
      }
    }

    // 4. Плавное подведение сцепления при старте с места на 1-й передаче
    let clutch = 0;
    if (currentGear === '1' || currentGear === 'R') {
      if (throttleIn < 0.04 && speedKmh < 8) {
        // Стоим на месте: держим сцепление выжатым, чтобы мотор не заглох
        clutch = 1.0;
      } else if (speedKmh < 14) {
        // Удерживаем обороты старта ~2200-3300 об/мин в рабочей зоне схватывания сцепления
        const launchTargetRpm = 1900 + 1400 * throttleIn;
        const rpmHeadroom = clamp((launchTargetRpm - rpm) / 1400, 0, 1);
        const speedDone = clamp((speedKmh - 1.5) / 12.5, 0, 1);
        clutch = clamp((0.28 + 0.30 * rpmHeadroom) * (1 - speedDone), 0, 0.58);
      }
    }

    return {throttle: throttleIn, clutchPedal: clutch, gearRequest: null};
  }

  public getSnapshot(): PrioraSnapshot {
    return {
      chassis: this.chassis.telemetry,
      drivetrain: this.drivetrain.telemetry,
      position: this.chassis.rootPosition,
      orientation: this.chassis.orientation,
      autoShift: this.autoShiftEnabled,
      shiftingNow: this.shiftPhaseTimerSec > 0,
    };
  }
}
