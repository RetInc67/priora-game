import {PRIORA_PHYSICS} from '../config/prioraPhysics';
import type {WorldModel} from '../world/model';
import {
  createWorldSurfaceIndex,
  createSurfaceSample,
  resolveBuildingCollisions,
  type DriveSurfaceType,
  type SurfaceSampler,
} from '../world/surface';

export type WheelIndex = 0 | 1 | 2 | 3; // 0=FL, 1=FR, 2=RL, 3=RR

export interface CarInputState {
  /** 0..1 forward throttle (TEMP Stage 2; Stage 3 connects pedal to 1.6 16V engine) */
  throttle: number;
  /** 0..1 service brake pedal */
  brake: number;
  /** -1 (full right) .. +1 (full left) */
  steer: number;
  /** Handbrake engaged (locks rear wheels only) */
  handbrake: boolean;
  /** TEMP(Stage 2) reverse switch before 5MT H-shifter in Stage 3 */
  tempReverse?: boolean;
}

export interface WheelRuntimeState {
  roadHeight: number;
  grounded: boolean;
  surfaceType: DriveSurfaceType;
  gripScale: number;
  /** Compression offset relative to static equilibrium (positive = compressed, negative = drooped) */
  compressionFromRestM: number;
  /** Visual vertical wheel travel offset relative to static rest in chassis local frame (m) */
  visualTravelOffsetM: number;
  /** Normal force on this tire (N) */
  normalForceN: number;
  /** Wheel spin angular velocity (rad/s, positive = forward roll) */
  angularVelRadPerSec: number;
  /** Wheel spin angle (rad) for visual wheel rotation */
  spinAngleRad: number;
  /** Wheel steering angle around local +Y (rad, positive = left) */
  steerAngleRad: number;
  /** Longitudinal slip ratio [-1..1] */
  slipRatio: number;
  /** Lateral slip angle (rad) */
  slipAngleRad: number;
  /** Longitudinal tire force in wheel frame (N) */
  forceLongN: number;
  /** Lateral tire force in wheel frame (N) */
  forceLatN: number;
  /** True when wheel is locked by service brake or handbrake */
  locked: boolean;
}

export interface QuatPlain {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface Vec3Plain {
  x: number;
  y: number;
  z: number;
}

export interface CarChassisState {
  /** Center of Gravity world position (m) */
  cogPosition: Vec3Plain;
  /** Chassis visual root world position (ground contact center at rest, m) */
  rootPosition: Vec3Plain;
  /** Chassis orientation quaternion (local +Z fwd, +X left, +Y up) */
  orientation: QuatPlain;
  /** World linear velocity of CoG (m/s) */
  linearVel: Vec3Plain;
  /** World angular velocity (rad/s) */
  angularVel: Vec3Plain;
  /** Center-steered front wheel target/current angle (rad, + left) */
  steerCenterRad: number;
  /** Smoothed brake pedal application [0..1] */
  brakeApplied: number;
  /** Surface wetness [0 = dry asphalt, 1 = wet] (prepared for Stage 9) */
  roadWetness: number;
  /** 4 independent wheels: FL, FR, RL, RR */
  wheels: [WheelRuntimeState, WheelRuntimeState, WheelRuntimeState, WheelRuntimeState];
  /** Computed telemetry snapshot */
  telemetry: CarPhysicsTelemetry;
}

export interface CarPhysicsTelemetry {
  speedMps: number;
  speedKmh: number;
  forwardSpeedMps: number;
  lateralSpeedMps: number;
  wheelRpm: [number, number, number, number];
  wheelLoadsN: [number, number, number, number];
  frontLoadPct: number;
  rearLoadPct: number;
  suspensionTravelMm: [number, number, number, number];
  slipRatio: [number, number, number, number];
  slipAngleDeg: [number, number, number, number];
  wheelLocked: [boolean, boolean, boolean, boolean];
  accelLongG: number;
  accelLatG: number;
  pitchDeg: number;
  rollDeg: number;
  yawDeg: number;
  steerAngleDeg: number;
  steeringWheelDeg: number;
  groundedCount: number;
  handbrake: boolean;
  throttle: number;
  brake: number;
  tempReverse: boolean;
  impactMps: number;
  bumpM: number;
  collided: boolean;
}

export type FrontAxleSubstepSolver = (
  subDt: number,
  omegaFL: number,
  omegaFR: number,
  tireTorqueFL: number,
  tireTorqueFR: number,
  brakeCapFL?: number,
  brakeCapFR?: number,
) => number;

export interface StepEnvironmentOptions {
  sampler?: SurfaceSampler;
  world?: WorldModel | null;
  /** Optional external front axle total torque override (used by Stage 3 drivetrain) */
  frontAxleTorqueOverrideNm?: number;
  /** Optional 720 Hz substep solver coupling engine/clutch inertia directly to FL/FR wheels */
  frontAxleSubstepSolver?: FrontAxleSubstepSolver;
}

const WHEEL_NAMES = ['FL', 'FR', 'RL', 'RR'] as const;
export {WHEEL_NAMES};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function createEmptyWheel(): WheelRuntimeState {
  return {
    roadHeight: 0,
    grounded: true,
    surfaceType: 'asphalt',
    gripScale: 1,
    compressionFromRestM: 0,
    visualTravelOffsetM: 0,
    normalForceN: 0,
    angularVelRadPerSec: 0,
    spinAngleRad: 0,
    steerAngleRad: 0,
    slipRatio: 0,
    slipAngleRad: 0,
    forceLongN: 0,
    forceLatN: 0,
    locked: false,
  };
}

const basis = Array.from({length: 6}, () => ({x: 0, y: 0, z: 0}));
const probe = createSurfaceSample();
const flat = createWorldSurfaceIndex(null);
function rotateVecByQuat(out: Vec3Plain, vx: number, vy: number, vz: number, q: QuatPlain): Vec3Plain {
  const tx = 2 * (q.y * vz - q.z * vy);
  const ty = 2 * (q.z * vx - q.x * vz);
  const tz = 2 * (q.x * vy - q.y * vx);
  out.x = vx + q.w * tx + (q.y * tz - q.z * ty);
  out.y = vy + q.w * ty + (q.z * tx - q.x * tz);
  out.z = vz + q.w * tz + (q.x * ty - q.y * tx);
  return out;
}

function basisToQuat(
  lx: number,
  ly: number,
  lz: number,
  ux: number,
  uy: number,
  uz: number,
  fx: number,
  fy: number,
  fz: number,
): QuatPlain {
  const m00 = lx,
    m01 = ux,
    m02 = fx;
  const m10 = ly,
    m11 = uy,
    m12 = fy;
  const m20 = lz,
    m21 = uz,
    m22 = fz;
  const trace = m00 + m11 + m22;
  let x = 0,
    y = 0,
    z = 0,
    w = 1;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const len = Math.hypot(x, y, z, w) || 1;
  return {x: x / len, y: y / len, z: z / len, w: w / len};
}

function normalizeQuat(q: QuatPlain): void {
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  q.x /= len;
  q.y /= len;
  q.z /= len;
  q.w /= len;
}

/**
 * Analytic Pacejka-like tire curve:
 * - normSlip = |slip| / peakSlip (1.0 at peak grip)
 * - peaks smoothly at 1.0 around normSlip = 1.0, decays to `slideFloor` at high slip
 */
function pacejkaNormalized(normSlip: number, slideFloor: number): number {
  if (normSlip <= 0) return 0;
  const s = Math.min(normSlip, 12);
  const raw = Math.sin(1.65 * Math.atan(1.3 * s));
  if (s <= 1) return Math.max(0, raw);
  return Math.max(slideFloor, raw);
}

/**
 * Creates a grounded or elevated Priora chassis at (x, y, z) facing map heading `headingRad`
 * where map heading matches Three.js forward `(cos(h), 0, -sin(h))`.
 */
export function createCarChassisState(spawn: {
  x: number;
  y: number;
  z: number;
  heading: number;
  normal?: Vec3Plain;
  dropHeightM?: number;
  initialSpeedMps?: number;
  roadWetness?: number;
}): CarChassisState {
  const up = spawn.normal
    ? (() => {
        const l = Math.hypot(spawn.normal.x, spawn.normal.y, spawn.normal.z) || 1;
        return {x: spawn.normal.x / l, y: spawn.normal.y / l, z: spawn.normal.z / l};
      })()
    : {x: 0, y: 1, z: 0};

  const rawFwd = {
    x: Math.cos(spawn.heading),
    y: 0,
    z: -Math.sin(spawn.heading),
  };
  // left = up x rawFwd
  let lx = up.y * rawFwd.z - up.z * rawFwd.y;
  let ly = up.z * rawFwd.x - up.x * rawFwd.z;
  let lz = up.x * rawFwd.y - up.y * rawFwd.x;
  const lLen = Math.hypot(lx, ly, lz) || 1;
  lx /= lLen;
  ly /= lLen;
  lz /= lLen;

  // orthoFwd = left x up
  const fx = ly * up.z - lz * up.y;
  const fy = lz * up.x - lx * up.z;
  const fz = lx * up.y - ly * up.x;

  const orientation = basisToQuat(lx, ly, lz, up.x, up.y, up.z, fx, fy, fz);
  const cogH = PRIORA_PHYSICS.chassis.cogHeightM;
  const drop = spawn.dropHeightM ?? 0;
  const rootPos = {x: spawn.x, y: spawn.y + drop, z: spawn.z};
  const cogPos = {
    x: rootPos.x + up.x * cogH,
    y: rootPos.y + up.y * cogH,
    z: rootPos.z + up.z * cogH,
  };

  const v0 = spawn.initialSpeedMps ?? 0;
  const omega0 = v0 / PRIORA_PHYSICS.tires.wheelRadiusM;
  const wheels: [WheelRuntimeState, WheelRuntimeState, WheelRuntimeState, WheelRuntimeState] = [
    createEmptyWheel(),
    createEmptyWheel(),
    createEmptyWheel(),
    createEmptyWheel(),
  ];

  const mass = PRIORA_PHYSICS.chassis.massKg;
  const g = PRIORA_PHYSICS.chassis.gravityMps2;
  const staticFront = 0.5 * PRIORA_PHYSICS.chassis.frontWeightRatio * mass * g;
  const staticRear = 0.5 * PRIORA_PHYSICS.chassis.rearWeightRatio * mass * g;

  for (let i = 0; i < 4; i++) {
    wheels[i].roadHeight = spawn.y;
    wheels[i].angularVelRadPerSec = omega0;
    wheels[i].normalForceN = drop > 0.01 ? 0 : i < 2 ? staticFront : staticRear;
    wheels[i].grounded = drop <= 0.01;
  }

  return {
    cogPosition: cogPos,
    rootPosition: rootPos,
    orientation,
    linearVel: {x: fx * v0, y: fy * v0, z: fz * v0},
    angularVel: {x: 0, y: 0, z: 0},
    steerCenterRad: 0,
    brakeApplied: 0,
    roadWetness: spawn.roadWetness ?? 0,
    wheels,
    telemetry: {
      speedMps: Math.abs(v0),
      speedKmh: Math.abs(v0) * 3.6,
      forwardSpeedMps: v0,
      lateralSpeedMps: 0,
      wheelRpm: [
        (omega0 * 60) / (2 * Math.PI),
        (omega0 * 60) / (2 * Math.PI),
        (omega0 * 60) / (2 * Math.PI),
        (omega0 * 60) / (2 * Math.PI),
      ],
      wheelLoadsN: [
        wheels[0].normalForceN,
        wheels[1].normalForceN,
        wheels[2].normalForceN,
        wheels[3].normalForceN,
      ],
      frontLoadPct: 60,
      rearLoadPct: 40,
      suspensionTravelMm: [0, 0, 0, 0],
      slipRatio: [0, 0, 0, 0],
      slipAngleDeg: [0, 0, 0, 0],
      wheelLocked: [false, false, false, false],
      accelLongG: 0,
      accelLatG: 0,
      pitchDeg: 0,
      rollDeg: 0,
      yawDeg: (spawn.heading * 180) / Math.PI,
      steerAngleDeg: 0,
      steeringWheelDeg: 0,
      groundedCount: drop > 0.01 ? 0 : 4,
      handbrake: false,
      throttle: 0,
      brake: 0,
      tempReverse: false,
      impactMps: 0,
      bumpM: 0,
      collided: false,
    },
  };
}

// Pre-computed wheel mount offsets relative to CoG (matches 60/40 static load distribution and 1410/1380 mm tracks)
const L = PRIORA_PHYSICS.chassis.wheelbaseM;
const HALF_TRACK_FRONT = PRIORA_PHYSICS.chassis.frontTrackWidthM * 0.5;
const HALF_TRACK_REAR = PRIORA_PHYSICS.chassis.rearTrackWidthM * 0.5;
const Z_FRONT = L * (1 - PRIORA_PHYSICS.chassis.frontWeightRatio); // +0.9968 m
const Z_REAR = -L * PRIORA_PHYSICS.chassis.frontWeightRatio; // -1.4952 m
export const WHEEL_MOUNTS: ReadonlyArray<{x: number; z: number; isFront: boolean}> = [
  {x: +HALF_TRACK_FRONT, z: Z_FRONT, isFront: true}, // FL
  {x: -HALF_TRACK_FRONT, z: Z_FRONT, isFront: true}, // FR
  {x: +HALF_TRACK_REAR, z: Z_REAR, isFront: false}, // RL
  {x: -HALF_TRACK_REAR, z: Z_REAR, isFront: false}, // RR
];

// 14-point rigid body collision hull relative to CoG (y=0.48 m, total car height=1.42 m, length=4.35 m, width=1.68 m)
// Covers roof corners, hood/front bumper, trunk/rear bumper, and lower side sills for accurate rollover collisions.
const CHASSIS_HULL_POINTS: ReadonlyArray<{x: number; y: number; z: number}> = [
  {x: +0.62, y: 0.92, z: +0.52}, // roof front-left (A-pillar top)
  {x: -0.62, y: 0.92, z: +0.52}, // roof front-right
  {x: +0.62, y: 0.92, z: -1.02}, // roof rear-left (C-pillar top)
  {x: -0.62, y: 0.92, z: -1.02}, // roof rear-right
  {x: +0.76, y: 0.34, z: +1.98}, // hood / front bumper left
  {x: -0.76, y: 0.34, z: +1.98}, // hood / front bumper right
  {x: +0.74, y: 0.44, z: -1.96}, // trunk / rear bumper left
  {x: -0.74, y: 0.44, z: -1.96}, // trunk / rear bumper right
  // Underside guards at both overhangs, above a passable 15 cm curb.
  {x: +0.68, y: -0.29, z: +1.86},
  {x: -0.68, y: -0.29, z: +1.86},
  {x: +0.68, y: -0.29, z: -2.29},
  {x: -0.68, y: -0.29, z: -2.29},
  {x: +0.78, y: -0.28, z: -0.18}, // lower sill mid-left
  {x: -0.78, y: -0.28, z: -0.18}, // lower sill mid-right
];

// Scratch buffers for zero-GC 120 Hz step
const _compFromRest = [0, 0, 0, 0];
const _springPlusDamper = [0, 0, 0, 0];
const _normals: [Vec3Plain, Vec3Plain, Vec3Plain, Vec3Plain] = [
  {x: 0, y: 1, z: 0},
  {x: 0, y: 1, z: 0},
  {x: 0, y: 1, z: 0},
  {x: 0, y: 1, z: 0},
];
const _gripScales = [1, 1, 1, 1];
const _groundHeights = [0, 0, 0, 0];
const _rContactX = [0, 0, 0, 0];
const _rContactY = [0, 0, 0, 0];
const _rContactZ = [0, 0, 0, 0];

// Front-axle 6-substep synchronized scratch arrays (FL = 0, FR = 1)
const _fAirborne = [false, false];
const _fMaxBrake = [0, 0];

/** Ниже этой скорости ABS отключается, и колёса можно остановить полностью. */
const ABS_MIN_SPEED_MPS = 1.5;
const ABS_SLIP_LIMIT = 0.13;

function absActive(wheelSpeedMps: number, groundSpeedMps: number): boolean {
  const speed = Math.abs(groundSpeedMps);
  if (speed < ABS_MIN_SPEED_MPS) return false;
  return (speed - wheelSpeedMps * Math.sign(groundSpeedMps)) / speed > ABS_SLIP_LIMIT;
}
const _fWFwdX = [0, 0];
const _fWFwdY = [0, 0];
const _fWFwdZ = [0, 0];
const _fWLeftX = [0, 0];
const _fWLeftY = [0, 0];
const _fWLeftZ = [0, 0];
const _fVLong = [0, 0];
const _fVLat = [0, 0];
const _fLowSpeed = [0, 0];
const _fMaxTireForce = [0, 0];
const _fFyNormBase = [0, 0];
const _fRollingResTorque = [0, 0];
const _fSumFx = [0, 0];
const _fSumFy = [0, 0];
const _fLastKappa = [0, 0];
const _fSubFx = [0, 0];

/**
 * Advances the Lada Priora rigid body, 4-wheel suspension, Pacejka tires, brakes,
 * and collision resolver by one fixed step `dt` (typically 1/120 s).
 */
export function stepCarChassis(
  state: CarChassisState,
  input: CarInputState,
  dt: number,
  env: StepEnvironmentOptions = {},
): void {
  const cfg = PRIORA_PHYSICS;
  const mass = cfg.chassis.massKg;
  const g = cfg.chassis.gravityMps2;
  const cogH = cfg.chassis.cogHeightM;
  const R = cfg.tires.wheelRadiusM;
  const Iw = cfg.tires.wheelInertiaKgM2;

  const sampler = env.sampler ?? (env.world ? createWorldSurfaceIndex(env.world) : flat).sample;

  const throttle = clamp(input.throttle, 0, 1);
  const brakeTarget = clamp(input.brake, 0, 1);
  const steerInput = clamp(input.steer, -1, 1);
  const handbrake = Boolean(input.handbrake);
  const tempReverse = Boolean(input.tempReverse);

  // Smooth brake pedal ramp so emergency braking distance includes realistic hydraulic build
  const rampRate = cfg.brakes.brakeRampRatePerSec;
  if (brakeTarget > state.brakeApplied) {
    state.brakeApplied = Math.min(brakeTarget, state.brakeApplied + rampRate * dt);
  } else {
    state.brakeApplied = Math.max(brakeTarget, state.brakeApplied - rampRate * 1.6 * dt);
  }

  // Chassis world basis vectors (+X left, +Y up, +Z forward)
  const axisLeft = rotateVecByQuat(basis[0], 1, 0, 0, state.orientation);
  const axisUp = rotateVecByQuat(basis[1], 0, 1, 0, state.orientation);
  const axisFwd = rotateVecByQuat(basis[2], 0, 0, 1, state.orientation);

  const forwardSpeed =
    state.linearVel.x * axisFwd.x + state.linearVel.y * axisFwd.y + state.linearVel.z * axisFwd.z;
  const lateralSpeed =
    state.linearVel.x * axisLeft.x + state.linearVel.y * axisLeft.y + state.linearVel.z * axisLeft.z;
  const speedKmh = Math.hypot(forwardSpeed, lateralSpeed) * 3.6;

  // Steering rate limiter + speed sensitivity (EPS) + FWD torque steer on front wheelspin
  const speedFade = 1 / (1 + Math.pow(speedKmh / cfg.steering.highSpeedSteerFadeKmh, 1.45));
  const targetSteerRad = steerInput * cfg.steering.maxWheelSteerRad * speedFade;
  const maxStepSteer = cfg.steering.steerRateRadPerSec * dt;
  const steerDiff = targetSteerRad - state.steerCenterRad;
  if (Math.abs(steerInput) < 0.02) {
    // Self-aligning caster return proportional to road speed
    const alignRate = Math.min(1, (0.35 + Math.abs(forwardSpeed) * 0.12) * cfg.steering.selfAlignRate * dt);
    state.steerCenterRad *= 1 - alignRate;
  } else {
    state.steerCenterRad += clamp(steerDiff, -maxStepSteer, maxStepSteer);
  }

  // FWD torque steer: under hard 1st/2nd-gear wheelspin or asymmetric FL/FR traction, wheel pulls slightly
  const driveTorqueEst =
    env.frontAxleTorqueOverrideNm ?? state.wheels[0].forceLongN * R + state.wheels[1].forceLongN * R;
  const maxFrontSlip = Math.max(Math.abs(state.wheels[0].slipRatio), Math.abs(state.wheels[1].slipRatio));
  if (driveTorqueEst > 280 && maxFrontSlip > 0.05 && speedKmh > 1.5 && speedKmh < 75) {
    const torqueFactor = clamp((driveTorqueEst - 280) / 900, 0, 1);
    const spinFactor = clamp((maxFrontSlip - 0.05) / 0.25, 0, 1);
    const asymSlip = clamp(state.wheels[1].slipRatio - state.wheels[0].slipRatio, -0.5, 0.5);
    // Unequal-length driveshafts give a mild right pull (-0.08) + traction asymmetry kick
    const pullSign = asymSlip * 1.4 - 0.08;
    const driverHoldDamp = 1 - 0.65 * Math.min(1, Math.abs(steerInput));
    state.steerCenterRad = clamp(
      state.steerCenterRad +
        pullSign * torqueFactor * spinFactor * cfg.steering.torqueSteerStrength * driverHoldDamp * dt,
      -cfg.steering.maxWheelSteerRad,
      cfg.steering.maxWheelSteerRad,
    );
  }

  // Ackermann geometry for FL (+X) and FR (-X)
  let steerFL = state.steerCenterRad;
  let steerFR = state.steerCenterRad;
  if (Math.abs(state.steerCenterRad) > 1e-4) {
    const turnRadius = cfg.chassis.wheelbaseM / Math.tan(Math.abs(state.steerCenterRad));
    const inner = Math.atan(cfg.chassis.wheelbaseM / Math.max(0.35, turnRadius - HALF_TRACK_FRONT));
    const outer = Math.atan(cfg.chassis.wheelbaseM / (turnRadius + HALF_TRACK_FRONT));
    if (state.steerCenterRad > 0) {
      steerFL = inner;
      steerFR = outer;
    } else {
      steerFL = -outer;
      steerFR = -inner;
    }
  }
  state.wheels[0].steerAngleRad = steerFL;
  state.wheels[1].steerAngleRad = steerFR;
  state.wheels[2].steerAngleRad = 0;
  state.wheels[3].steerAngleRad = 0;

  // Static spring compressions at rest for exact 60/40 static load equilibrium
  const staticLoadF = 0.5 * cfg.chassis.frontWeightRatio * mass * g;
  const staticLoadR = 0.5 * cfg.chassis.rearWeightRatio * mass * g;
  const staticCompF = staticLoadF / cfg.suspension.frontSpringNPerM;
  const staticCompR = staticLoadR / cfg.suspension.rearSpringNPerM;

  // 1. Sample 4-wheel suspension contact & compute spring/damper/bump-stop forces
  let groundedCount = 0,
    impactMps = 0,
    bumpM = 0;
  let supported = 0;
  for (let i = 0; i < 4; i++) {
    const mount = WHEEL_MOUNTS[i];
    const w = state.wheels[i];

    const rx = axisLeft.x * mount.x + axisFwd.x * mount.z - axisUp.x * cogH;
    const ry = axisLeft.y * mount.x + axisFwd.y * mount.z - axisUp.y * cogH;
    const rz = axisLeft.z * mount.x + axisFwd.z * mount.z - axisUp.z * cogH;
    _rContactX[i] = rx;
    _rContactY[i] = ry;
    _rContactZ[i] = rz;

    const restContactX = state.cogPosition.x + rx;
    const restContactY = state.cogPosition.y + ry;
    const restContactZ = state.cogPosition.z + rz;

    const surf = sampler(restContactX, restContactZ, w.roadHeight, probe, 0.65);
    // A disconnected bridge deck must never pull the car up to its height.
    if (surf.missing) surf.height = w.roadHeight;
    else supported++;
    if (w.grounded) bumpM = Math.max(bumpM, Math.abs(surf.height - w.roadHeight));
    w.roadHeight = surf.height;
    _groundHeights[i] = surf.height;
    _normals[i].x = surf.normal.x;
    _normals[i].y = surf.normal.y;
    _normals[i].z = surf.normal.z;
    _gripScales[i] = surf.gripScale;
    w.surfaceType = surf.surfaceType;
    w.gripScale = surf.gripScale;

    const compFromRest = (surf.height - restContactY) / Math.max(0.45, axisUp.y);
    w.compressionFromRestM = compFromRest;
    _compFromRest[i] = compFromRest;

    if (axisUp.y < 0.12 || compFromRest < -cfg.suspension.maxDroopM) {
      w.grounded = false;
      w.visualTravelOffsetM = -cfg.suspension.maxDroopM;
      _springPlusDamper[i] = 0;
      w.normalForceN = 0;
      continue;
    }

    w.grounded = true;
    groundedCount++;

    // Clamp visual tire travel inside bump/droop stop limits so tire never clips fender or road
    w.visualTravelOffsetM = clamp(
      compFromRest,
      -cfg.suspension.maxDroopM,
      cfg.suspension.maxCompressionM + 0.03,
    );

    const kSpring = mount.isFront ? cfg.suspension.frontSpringNPerM : cfg.suspension.rearSpringNPerM;
    const staticComp = mount.isFront ? staticCompF : staticCompR;
    const totalComp = Math.max(0, staticComp + compFromRest);

    // Velocity at wheel contact point: v_cog + omega x r
    const vwx = state.linearVel.x + (state.angularVel.y * rz - state.angularVel.z * ry);
    const vwy = state.linearVel.y + (state.angularVel.z * rx - state.angularVel.x * rz);
    const vwz = state.linearVel.z + (state.angularVel.x * ry - state.angularVel.y * rx);

    const n = _normals[i];
    // Positive when wheel moves downward toward surface (compression)
    const compVel = -(vwx * n.x + vwy * n.y + vwz * n.z);

    const cBump = mount.isFront ? cfg.suspension.frontDamperBumpNsPerM : cfg.suspension.rearDamperBumpNsPerM;
    const cRebound = mount.isFront
      ? cfg.suspension.frontDamperReboundNsPerM
      : cfg.suspension.rearDamperReboundNsPerM;
    const damperC = compVel >= 0 ? cBump : cRebound;

    let fSus = totalComp * kSpring + compVel * damperC;

    if (compFromRest > cfg.suspension.maxCompressionM) {
      const excess = compFromRest - cfg.suspension.maxCompressionM;
      fSus +=
        excess * cfg.suspension.bumpStopSpringNPerM +
        Math.max(0, compVel) * cfg.suspension.bumpStopDamperNsPerM;
    }

    _springPlusDamper[i] = Math.max(0, fSus);
  }

  // 2. Anti-roll bars (couple left & right wheels per axle)
  if (state.wheels[0].grounded && state.wheels[1].grounded) {
    const arbF = (_compFromRest[0] - _compFromRest[1]) * cfg.suspension.frontAntiRollNPerM;
    _springPlusDamper[0] = Math.max(0, _springPlusDamper[0] + arbF);
    _springPlusDamper[1] = Math.max(0, _springPlusDamper[1] - arbF);
  }
  if (state.wheels[2].grounded && state.wheels[3].grounded) {
    const arbR = (_compFromRest[2] - _compFromRest[3]) * cfg.suspension.rearAntiRollNPerM;
    _springPlusDamper[2] = Math.max(0, _springPlusDamper[2] + arbR);
    _springPlusDamper[3] = Math.max(0, _springPlusDamper[3] - arbR);
  }

  // Accumulate world force & world torque around CoG
  let totalForceX = 0;
  let totalForceY = -mass * g;
  let totalForceZ = 0;
  let totalTorqueX = 0;
  let totalTorqueY = 0;
  let totalTorqueZ = 0;

  // TEMP(Stage 2): FWD open differential front axle drive torque (replaced in Stage 3 by engine+clutch+5MT)
  let totalFrontDriveTorqueNm = 0;
  if (env.frontAxleTorqueOverrideNm !== undefined) {
    totalFrontDriveTorqueNm = env.frontAxleTorqueOverrideNm;
  } else if (throttle > 0.001) {
    const topSpeedMps = cfg.tempStage2Drive.topSpeedLimitKmh / 3.6;
    const speedFadeTorque = tempReverse
      ? clamp(1 - Math.abs(forwardSpeed) / 14, 0, 1)
      : clamp(1 - Math.max(0, forwardSpeed) / topSpeedMps, 0, 1);
    const maxAxleT = tempReverse
      ? -cfg.tempStage2Drive.reverseAxleTorqueNm
      : cfg.tempStage2Drive.maxFrontAxleTorqueNm;
    totalFrontDriveTorqueNm = throttle * maxAxleT * speedFadeTorque;
  }
  const perFrontWheelDriveTorque = 0.5 * totalFrontDriveTorqueNm;

  const baseRoadMu =
    cfg.tires.dryGripPeakMu +
    (cfg.tires.wetGripPeakMu - cfg.tires.dryGripPeakMu) * clamp(state.roadWetness, 0, 1);

  // 3. Tire forces + 6-substep wheel angular dynamics + static brake/handbrake stiction
  const SPIN_SUBSTEPS = 6;
  const subDt = dt / SPIN_SUBSTEPS;

  // 3a. Prepare front wheels (FL=0, FR=1) and run synchronized 720 Hz front-axle spin loop
  for (let i = 0; i < 2; i++) {
    const w = state.wheels[i];
    const fn = _springPlusDamper[i];
    w.normalForceN = fn;
    _fMaxBrake[i] = state.brakeApplied * cfg.brakes.maxBrakeTorqueFrontNm;
    _fSumFx[i] = 0;
    _fSumFy[i] = 0;
    _fLastKappa[i] = 0;
    _fSubFx[i] = 0;

    if (!w.grounded || fn <= 1) {
      _fAirborne[i] = true;
      w.slipRatio = 0;
      w.slipAngleRad = 0;
      w.forceLongN = 0;
      w.forceLatN = 0;
      _fRollingResTorque[i] = 0;
      continue;
    }

    _fAirborne[i] = false;
    const n = _normals[i];
    const rx = _rContactX[i];
    const ry = _rContactY[i];
    const rz = _rContactZ[i];

    totalForceX += n.x * fn;
    totalForceY += n.y * fn;
    totalForceZ += n.z * fn;
    totalTorqueX += ry * (n.z * fn) - rz * (n.y * fn);
    totalTorqueY += rz * (n.x * fn) - rx * (n.z * fn);
    totalTorqueZ += rx * (n.y * fn) - ry * (n.x * fn);

    const cosD = Math.cos(w.steerAngleRad);
    const sinD = Math.sin(w.steerAngleRad);
    const steerFwdX = axisFwd.x * cosD + axisLeft.x * sinD;
    const steerFwdY = axisFwd.y * cosD + axisLeft.y * sinD;
    const steerFwdZ = axisFwd.z * cosD + axisLeft.z * sinD;

    const projDotN = steerFwdX * n.x + steerFwdY * n.y + steerFwdZ * n.z;
    let wFwdX = steerFwdX - n.x * projDotN;
    let wFwdY = steerFwdY - n.y * projDotN;
    let wFwdZ = steerFwdZ - n.z * projDotN;
    const wFwdLen = Math.hypot(wFwdX, wFwdY, wFwdZ) || 1;
    wFwdX /= wFwdLen;
    wFwdY /= wFwdLen;
    wFwdZ /= wFwdLen;

    const wLeftX = n.y * wFwdZ - n.z * wFwdY;
    const wLeftY = n.z * wFwdX - n.x * wFwdZ;
    const wLeftZ = n.x * wFwdY - n.y * wFwdX;

    const vwx = state.linearVel.x + (state.angularVel.y * rz - state.angularVel.z * ry);
    const vwy = state.linearVel.y + (state.angularVel.z * rx - state.angularVel.x * rz);
    const vwz = state.linearVel.z + (state.angularVel.x * ry - state.angularVel.y * rx);

    const vLong = vwx * wFwdX + vwy * wFwdY + vwz * wFwdZ;
    const vLat = vwx * wLeftX + vwy * wLeftY + vwz * wLeftZ;

    const loadRatio = (fn - staticLoadF) / staticLoadF;
    const loadSens = clamp(1 - cfg.tires.loadSensitivity * loadRatio, 0.72, 1.12);
    const muPeak = baseRoadMu * _gripScales[i] * loadSens;
    const maxTireForce = muPeak * fn;

    const alpha = Math.atan2(vLat, Math.max(Math.abs(vLong), cfg.tires.relaxationSpeedMps));
    w.slipAngleRad = alpha;

    const lowSpeedSpeed = Math.hypot(vLong, vLat);
    let fyNormBase = -pacejkaNormalized(Math.abs(alpha) / cfg.tires.latPeakAngleRad, 0.88) * Math.sign(vLat);
    if (lowSpeedSpeed < 0.35) {
      fyNormBase *= lowSpeedSpeed / 0.35;
    }

    _fWFwdX[i] = wFwdX;
    _fWFwdY[i] = wFwdY;
    _fWFwdZ[i] = wFwdZ;
    _fWLeftX[i] = wLeftX;
    _fWLeftY[i] = wLeftY;
    _fWLeftZ[i] = wLeftZ;
    _fVLong[i] = vLong;
    _fVLat[i] = vLat;
    _fLowSpeed[i] = lowSpeedSpeed;
    _fMaxTireForce[i] = maxTireForce;
    _fFyNormBase[i] = fyNormBase;
    _fRollingResTorque[i] =
      fn * cfg.chassis.rollingResistanceCoeff * R * clamp((w.angularVelRadPerSec * R) / 0.25, -1, 1);
  }

  for (let s = 0; s < SPIN_SUBSTEPS; s++) {
    for (let i = 0; i < 2; i++) {
      if (_fAirborne[i]) {
        _fSubFx[i] = 0;
        continue;
      }
      const w = state.wheels[i];
      const wheelSurfaceSpeed = w.angularVelRadPerSec * R;
      const denom = Math.max(Math.abs(_fVLong[i]), Math.abs(wheelSurfaceSpeed), cfg.tires.relaxationSpeedMps);
      const kappa = clamp((wheelSurfaceSpeed - _fVLong[i]) / denom, -1, 1);
      _fLastKappa[i] = kappa;

      let fxNorm =
        pacejkaNormalized(Math.abs(kappa) / cfg.tires.longPeakSlip, cfg.tires.slideMuFactor) *
        Math.sign(kappa);
      let fyNorm = _fFyNormBase[i];
      const combMag = Math.hypot(fxNorm, fyNorm);
      if (combMag > 1) {
        fxNorm /= combMag;
        fyNorm /= combMag;
      }

      const fxSub = fxNorm * _fMaxTireForce[i];
      const fySub = fyNorm * _fMaxTireForce[i];
      _fSubFx[i] = fxSub;
      _fSumFx[i] += fxSub;
      _fSumFy[i] += fySub;
    }

    const absRel0 =
      cfg.brakes.absEnabled &&
      !_fAirborne[0] &&
      absActive(state.wheels[0].angularVelRadPerSec * R, _fVLong[0]);
    const absRel1 =
      cfg.brakes.absEnabled &&
      !_fAirborne[1] &&
      absActive(state.wheels[1].angularVelRadPerSec * R, _fVLong[1]);
    const subDrivePerWheel = env.frontAxleSubstepSolver
      ? 0.5 *
        env.frontAxleSubstepSolver(
          subDt,
          state.wheels[0].angularVelRadPerSec,
          state.wheels[1].angularVelRadPerSec,
          _fAirborne[0] ? 0 : _fSubFx[0] * R + _fRollingResTorque[0],
          _fAirborne[1] ? 0 : _fSubFx[1] * R + _fRollingResTorque[1],
          _fAirborne[0] || absRel0 ? 0 : _fMaxBrake[0],
          _fAirborne[1] || absRel1 ? 0 : _fMaxBrake[1],
        )
      : perFrontWheelDriveTorque;

    for (let i = 0; i < 2; i++) {
      const w = state.wheels[i];
      const netDriveOnWheel = _fAirborne[i]
        ? subDrivePerWheel
        : subDrivePerWheel - _fSubFx[i] * R - _fRollingResTorque[i];
      let alphaImp = 0;
      if (
        !_fAirborne[i] &&
        Math.abs(subDrivePerWheel) < 10 &&
        Math.abs(state.linearVel.y) < 0.01 &&
        Math.abs(_fVLong[i]) < 0.08 &&
        Math.abs(_fLastKappa[i]) < cfg.tires.longPeakSlip
      ) {
        const denom = Math.max(
          Math.abs(_fVLong[i]),
          Math.abs(w.angularVelRadPerSec * R),
          cfg.tires.relaxationSpeedMps,
        );
        const slope = (2.145 * _fMaxTireForce[i] * R * R) / (cfg.tires.longPeakSlip * denom);
        alphaImp = (slope / Iw) * subDt;
      }
      const omegaFree = w.angularVelRadPerSec + ((netDriveOnWheel / Iw) * subDt) / (1 + alphaImp);
      // ABS (только если включено в конфигурации; штатная ВАЗ-2170 без ABS допускает блокировку передка раньше зада)
      const absRelease =
        cfg.brakes.absEnabled && !_fAirborne[i] && absActive(w.angularVelRadPerSec * R, _fVLong[i]);
      const maxBrakeDelta = absRelease ? 0 : (_fMaxBrake[i] / Iw) * subDt;
      if (Math.abs(omegaFree) <= maxBrakeDelta) {
        w.angularVelRadPerSec = 0;
      } else {
        w.angularVelRadPerSec = omegaFree - Math.sign(omegaFree) * maxBrakeDelta;
      }
      w.spinAngleRad += w.angularVelRadPerSec * subDt;
    }
  }

  for (let i = 0; i < 2; i++) {
    const w = state.wheels[i];
    const fn = _springPlusDamper[i];
    if (_fAirborne[i]) {
      w.locked = _fMaxBrake[i] > 80 && Math.abs(w.angularVelRadPerSec) < 0.25;
      continue;
    }

    let fx = _fSumFx[i] / SPIN_SUBSTEPS;
    let fy = _fSumFy[i] / SPIN_SUBSTEPS;
    w.slipRatio = _fLastKappa[i];
    w.locked = _fMaxBrake[i] > 60 && Math.abs(w.angularVelRadPerSec) < 0.25;

    const vLong = _fVLong[i];
    const vLat = _fVLat[i];
    const maxTireForce = _fMaxTireForce[i];
    const wFwdX = _fWFwdX[i];
    const wFwdY = _fWFwdY[i];
    const wFwdZ = _fWFwdZ[i];
    const wLeftX = _fWLeftX[i];
    const wLeftY = _fWLeftY[i];
    const wLeftZ = _fWLeftZ[i];

    if (w.locked && Math.abs(vLong) < 0.45 && Math.abs(perFrontWheelDriveTorque) < 40) {
      const shareMass = (fn / (mass * g)) * mass;
      const gravAlongFwd = -mass * g * wFwdY;
      const stictionReq = -(shareMass * vLong) / dt - (gravAlongFwd * fn) / Math.max(1, mass * g);
      fx = clamp(stictionReq, -maxTireForce, maxTireForce);
    }

    if (_fLowSpeed[i] < 0.25 && Math.abs(vLat) > 1e-4) {
      const shareMass = (fn / (mass * g)) * mass;
      const latDamp = clamp((-(shareMass * vLat) / dt) * 0.35, -maxTireForce * 0.6, maxTireForce * 0.6);
      fy = latDamp;
    }

    const rollResistForce = fn * cfg.chassis.rollingResistanceCoeff * clamp(vLong / 0.2, -1, 1);
    const fxApplied = fx - rollResistForce;

    w.forceLongN = fxApplied;
    w.forceLatN = fy;

    const rx = _rContactX[i];
    const ry = _rContactY[i];
    const rz = _rContactZ[i];
    const fWorldX = wFwdX * fxApplied + wLeftX * fy;
    const fWorldY = wFwdY * fxApplied + wLeftY * fy;
    const fWorldZ = wFwdZ * fxApplied + wLeftZ * fy;

    totalForceX += fWorldX;
    totalForceY += fWorldY;
    totalForceZ += fWorldZ;

    totalTorqueX += ry * fWorldZ - rz * fWorldY;
    totalTorqueY += rz * fWorldX - rx * fWorldZ;
    totalTorqueZ += rx * fWorldY - ry * fWorldX;
  }

  // 3b. Rear wheels (RL=2, RR=3) — undriven
  for (let i = 2; i < 4; i++) {
    const w = state.wheels[i];
    const fn = _springPlusDamper[i];
    w.normalForceN = fn;

    const maxBrakeNm =
      state.brakeApplied * cfg.brakes.maxBrakeTorqueRearNm +
      (handbrake ? cfg.brakes.handbrakeTorqueRearNm : 0);

    if (!w.grounded || fn <= 1) {
      w.slipRatio = 0;
      w.slipAngleRad = 0;
      w.forceLongN = 0;
      w.forceLatN = 0;
      w.locked = maxBrakeNm > 80 && Math.abs(w.angularVelRadPerSec) < 0.25;
      for (let s = 0; s < SPIN_SUBSTEPS; s++) {
        const freeOmega = w.angularVelRadPerSec;
        const maxDecel = (maxBrakeNm / Iw) * subDt;
        if (Math.abs(freeOmega) <= maxDecel) {
          w.angularVelRadPerSec = 0;
        } else {
          w.angularVelRadPerSec = freeOmega - Math.sign(freeOmega) * maxDecel;
        }
        w.spinAngleRad += w.angularVelRadPerSec * subDt;
      }
      continue;
    }

    const n = _normals[i];
    const rx = _rContactX[i];
    const ry = _rContactY[i];
    const rz = _rContactZ[i];

    totalForceX += n.x * fn;
    totalForceY += n.y * fn;
    totalForceZ += n.z * fn;
    totalTorqueX += ry * (n.z * fn) - rz * (n.y * fn);
    totalTorqueY += rz * (n.x * fn) - rx * (n.z * fn);
    totalTorqueZ += rx * (n.y * fn) - ry * (n.x * fn);

    const cosD = Math.cos(w.steerAngleRad);
    const sinD = Math.sin(w.steerAngleRad);
    const steerFwdX = axisFwd.x * cosD + axisLeft.x * sinD;
    const steerFwdY = axisFwd.y * cosD + axisLeft.y * sinD;
    const steerFwdZ = axisFwd.z * cosD + axisLeft.z * sinD;

    const projDotN = steerFwdX * n.x + steerFwdY * n.y + steerFwdZ * n.z;
    let wFwdX = steerFwdX - n.x * projDotN;
    let wFwdY = steerFwdY - n.y * projDotN;
    let wFwdZ = steerFwdZ - n.z * projDotN;
    const wFwdLen = Math.hypot(wFwdX, wFwdY, wFwdZ) || 1;
    wFwdX /= wFwdLen;
    wFwdY /= wFwdLen;
    wFwdZ /= wFwdLen;

    const wLeftX = n.y * wFwdZ - n.z * wFwdY;
    const wLeftY = n.z * wFwdX - n.x * wFwdZ;
    const wLeftZ = n.x * wFwdY - n.y * wFwdX;

    const vwx = state.linearVel.x + (state.angularVel.y * rz - state.angularVel.z * ry);
    const vwy = state.linearVel.y + (state.angularVel.z * rx - state.angularVel.x * rz);
    const vwz = state.linearVel.z + (state.angularVel.x * ry - state.angularVel.y * rx);

    const vLong = vwx * wFwdX + vwy * wFwdY + vwz * wFwdZ;
    const vLat = vwx * wLeftX + vwy * wLeftY + vwz * wLeftZ;

    const loadRatio = (fn - staticLoadR) / staticLoadR;
    const loadSens = clamp(1 - cfg.tires.loadSensitivity * loadRatio, 0.72, 1.12);
    const muPeak = baseRoadMu * _gripScales[i] * loadSens;
    const maxTireForce = muPeak * fn;

    const alpha = Math.atan2(vLat, Math.max(Math.abs(vLong), cfg.tires.relaxationSpeedMps));
    w.slipAngleRad = alpha;

    const lowSpeedSpeed = Math.hypot(vLong, vLat);
    let fyNormBase = -pacejkaNormalized(Math.abs(alpha) / cfg.tires.latPeakAngleRad, 0.88) * Math.sign(vLat);
    if (lowSpeedSpeed < 0.35) {
      fyNormBase *= lowSpeedSpeed / 0.35;
    }

    let sumFx = 0;
    let sumFy = 0;
    let lastKappa = 0;
    const rollingResTorque =
      fn * cfg.chassis.rollingResistanceCoeff * R * clamp((w.angularVelRadPerSec * R) / 0.25, -1, 1);

    for (let s = 0; s < SPIN_SUBSTEPS; s++) {
      const wheelSurfaceSpeed = w.angularVelRadPerSec * R;
      const denom = Math.max(Math.abs(vLong), Math.abs(wheelSurfaceSpeed), cfg.tires.relaxationSpeedMps);
      const kappa = clamp((wheelSurfaceSpeed - vLong) / denom, -1, 1);
      lastKappa = kappa;

      let fxNorm =
        pacejkaNormalized(Math.abs(kappa) / cfg.tires.longPeakSlip, cfg.tires.slideMuFactor) *
        Math.sign(kappa);
      let fyNorm = fyNormBase;

      const combMag = Math.hypot(fxNorm, fyNorm);
      if (combMag > 1) {
        fxNorm /= combMag;
        fyNorm /= combMag;
      }

      const fxSub = fxNorm * maxTireForce;
      const fySub = fyNorm * maxTireForce;
      sumFx += fxSub;
      sumFy += fySub;

      const netDriveOnWheel = -fxSub * R - rollingResTorque;
      let alphaImp = 0;
      if (
        Math.abs(state.linearVel.y) < 0.01 &&
        Math.abs(vLong) < 0.08 &&
        Math.abs(kappa) < cfg.tires.longPeakSlip
      ) {
        const slope = (2.145 * maxTireForce * R * R) / (cfg.tires.longPeakSlip * denom);
        alphaImp = (slope / Iw) * subDt;
      }
      const omegaFree = w.angularVelRadPerSec + ((netDriveOnWheel / Iw) * subDt) / (1 + alphaImp);
      const absRelease = cfg.brakes.absEnabled && !handbrake && absActive(w.angularVelRadPerSec * R, vLong);
      const maxBrakeDelta = absRelease ? 0 : (maxBrakeNm / Iw) * subDt;
      if (Math.abs(omegaFree) <= maxBrakeDelta) {
        w.angularVelRadPerSec = 0;
      } else {
        w.angularVelRadPerSec = omegaFree - Math.sign(omegaFree) * maxBrakeDelta;
      }
      w.spinAngleRad += w.angularVelRadPerSec * subDt;
    }

    let fx = sumFx / SPIN_SUBSTEPS;
    let fy = sumFy / SPIN_SUBSTEPS;
    w.slipRatio = lastKappa;
    w.locked = maxBrakeNm > 60 && Math.abs(w.angularVelRadPerSec) < 0.25;

    if (w.locked && Math.abs(vLong) < 0.45) {
      const shareMass = (fn / (mass * g)) * mass;
      const gravAlongFwd = -mass * g * wFwdY;
      const stictionReq = -(shareMass * vLong) / dt - (gravAlongFwd * fn) / Math.max(1, mass * g);
      fx = clamp(stictionReq, -maxTireForce, maxTireForce);
    }

    if (lowSpeedSpeed < 0.25 && Math.abs(vLat) > 1e-4) {
      const shareMass = (fn / (mass * g)) * mass;
      const latDamp = clamp((-(shareMass * vLat) / dt) * 0.35, -maxTireForce * 0.6, maxTireForce * 0.6);
      fy = latDamp;
    }

    const rollResistForce = fn * cfg.chassis.rollingResistanceCoeff * clamp(vLong / 0.2, -1, 1);
    const fxApplied = fx - rollResistForce;

    w.forceLongN = fxApplied;
    w.forceLatN = fy;

    const fWorldX = wFwdX * fxApplied + wLeftX * fy;
    const fWorldY = wFwdY * fxApplied + wLeftY * fy;
    const fWorldZ = wFwdZ * fxApplied + wLeftZ * fy;

    totalForceX += fWorldX;
    totalForceY += fWorldY;
    totalForceZ += fWorldZ;

    totalTorqueX += ry * fWorldZ - rz * fWorldY;
    totalTorqueY += rz * fWorldX - rx * fWorldZ;
    totalTorqueZ += rx * fWorldY - ry * fWorldX;
  }

  // 4. Aerodynamic drag
  const vMag = Math.hypot(state.linearVel.x, state.linearVel.y, state.linearVel.z);
  const dragCoeff = 0.5 * cfg.chassis.airDensityKgM3 * cfg.chassis.dragAreaCdA * vMag;
  totalForceX -= dragCoeff * state.linearVel.x;
  totalForceY -= dragCoeff * state.linearVel.y;
  totalForceZ -= dragCoeff * state.linearVel.z;

  // 5. Linear velocity & position integration (semi-implicit Euler at 120 Hz)
  const ax = totalForceX / mass;
  const ay = totalForceY / mass;
  const az = totalForceZ / mass;

  state.linearVel.x += ax * dt;
  state.linearVel.y += ay * dt;
  state.linearVel.z += az * dt;

  // If parked flat/on hill with locked brakes & near-zero speed, snap residual micro-creep cleanly to zero
  const postSpeed = Math.hypot(state.linearVel.x, state.linearVel.y, state.linearVel.z);
  const rearLockedBoth = state.wheels[2].locked && state.wheels[3].locked;
  const allLocked = state.wheels[0].locked && state.wheels[1].locked && rearLockedBoth;
  if ((allLocked || (rearLockedBoth && throttle < 0.01)) && postSpeed < 0.04 && groundedCount >= 3) {
    const slopePullMag = Math.abs(mass * g * axisFwd.y);
    const holdCapacity = (allLocked ? 1.0 : 0.4) * mass * g * baseRoadMu;
    if (slopePullMag < holdCapacity * 0.92) {
      state.linearVel.x *= 0.6;
      state.linearVel.z *= 0.6;
      if (postSpeed < 0.008) {
        state.linearVel.x = 0;
        state.linearVel.z = 0;
      }
    }
  }

  state.cogPosition.x += state.linearVel.x * dt;
  state.cogPosition.y += state.linearVel.y * dt;
  state.cogPosition.z += state.linearVel.z * dt;

  // 6. Angular dynamics in chassis local principal frame (Ix pitch, Iy yaw, Iz roll)
  const tauLocalX = totalTorqueX * axisLeft.x + totalTorqueY * axisLeft.y + totalTorqueZ * axisLeft.z;
  const tauLocalY = totalTorqueX * axisUp.x + totalTorqueY * axisUp.y + totalTorqueZ * axisUp.z;
  const tauLocalZ = totalTorqueX * axisFwd.x + totalTorqueY * axisFwd.y + totalTorqueZ * axisFwd.z;

  let wLocalX =
    state.angularVel.x * axisLeft.x + state.angularVel.y * axisLeft.y + state.angularVel.z * axisLeft.z;
  let wLocalY = state.angularVel.x * axisUp.x + state.angularVel.y * axisUp.y + state.angularVel.z * axisUp.z;
  let wLocalZ =
    state.angularVel.x * axisFwd.x + state.angularVel.y * axisFwd.y + state.angularVel.z * axisFwd.z;

  // Mild yaw damping + pitch/roll numerical stability damping
  wLocalX += ((tauLocalX - 45 * wLocalX) / cfg.chassis.inertiaPitchXKgM2) * dt;
  wLocalY += ((tauLocalY - 30 * wLocalY) / cfg.chassis.inertiaYawYKgM2) * dt;
  wLocalZ += ((tauLocalZ - 25 * wLocalZ) / cfg.chassis.inertiaRollZKgM2) * dt;

  state.angularVel.x = axisLeft.x * wLocalX + axisUp.x * wLocalY + axisFwd.x * wLocalZ;
  state.angularVel.y = axisLeft.y * wLocalX + axisUp.y * wLocalY + axisFwd.y * wLocalZ;
  state.angularVel.z = axisLeft.z * wLocalX + axisUp.z * wLocalY + axisFwd.z * wLocalZ;

  // Quaternion derivative: dq = 0.5 * omega_quat * q * dt
  const wx = state.angularVel.x;
  const wy = state.angularVel.y;
  const wz = state.angularVel.z;
  const qx = state.orientation.x;
  const qy = state.orientation.y;
  const qz = state.orientation.z;
  const qw = state.orientation.w;

  state.orientation.x += 0.5 * (wx * qw + wy * qz - wz * qy) * dt;
  state.orientation.y += 0.5 * (wy * qw + wz * qx - wx * qz) * dt;
  state.orientation.z += 0.5 * (wz * qw + wx * qy - wy * qx) * dt;
  state.orientation.w += 0.5 * (-wx * qx - wy * qy - wz * qz) * dt;
  normalizeQuat(state.orientation);

  // Recompute updated basis for ground clamp, collision, and telemetry
  const newLeft = rotateVecByQuat(basis[3], 1, 0, 0, state.orientation);
  const newUp = rotateVecByQuat(basis[4], 0, 1, 0, state.orientation);
  const newFwd = rotateVecByQuat(basis[5], 0, 0, 1, state.orientation);

  // Stop at the last supported edge instead of driving forever over missing terrain.
  if (!supported && newUp.y > 0.6) {
    state.cogPosition.x -= state.linearVel.x * dt;
    state.cogPosition.z -= state.linearVel.z * dt;
    state.linearVel.x = state.linearVel.z = 0;
  }
  const roadY = (_groundHeights[0] + _groundHeights[1] + _groundHeights[2] + _groundHeights[3]) * 0.25;
  // Full 3D oriented chassis/roof collision hull (relative to CoG in local +X left, +Y up, +Z forward)
  // Prevents roof, pillars, hood, trunk, or sills from penetrating the ground during rollovers.
  let maxPen = 0;

  for (let p = 0; p < CHASSIS_HULL_POINTS.length; p++) {
    const pt = CHASSIS_HULL_POINTS[p];
    const rx = newLeft.x * pt.x + newUp.x * pt.y + newFwd.x * pt.z;
    const ry = newLeft.y * pt.x + newUp.y * pt.y + newFwd.y * pt.z;
    const rz = newLeft.z * pt.x + newUp.z * pt.y + newFwd.z * pt.z;
    const wx = state.cogPosition.x + rx;
    const wy = state.cogPosition.y + ry;
    const wz = state.cogPosition.z + rz;

    const surf = sampler(wx, wz, roadY, probe, 0.85);
    const pen = (surf.missing ? roadY : surf.height) + 0.025 - wy;
    if (pen <= 0) continue;

    const nx = surf.normal.x;
    const ny = surf.normal.y;
    const nz = surf.normal.z;
    if (pen > maxPen) {
      maxPen = pen;
    }

    // Contact point velocity: v + omega x r
    const vx = state.linearVel.x + (state.angularVel.y * rz - state.angularVel.z * ry);
    const vy = state.linearVel.y + (state.angularVel.z * rx - state.angularVel.x * rz);
    const vz = state.linearVel.z + (state.angularVel.x * ry - state.angularVel.y * rx);
    const vn = vx * nx + vy * ny + vz * nz;

    if (vn < 0) {
      impactMps = Math.max(impactMps, -vn);
      // Effective inverse mass along normal including angular term (isotropic approximation for stability)
      const rCrossNx = ry * nz - rz * ny;
      const rCrossNy = rz * nx - rx * nz;
      const rCrossNz = rx * ny - ry * nx;
      const invI = 1 / 1200;
      const angTerm = (rCrossNx * rCrossNx + rCrossNy * rCrossNy + rCrossNz * rCrossNz) * invI;
      const invEffMass = 1 / mass + angTerm;
      const restitution = vn < -1.5 ? 0.14 : 0.0;
      const jn = (-(1 + restitution) * vn) / invEffMass;

      state.linearVel.x += (jn * nx) / mass;
      state.linearVel.y += (jn * ny) / mass;
      state.linearVel.z += (jn * nz) / mass;

      state.angularVel.x += rCrossNx * jn * invI;
      state.angularVel.y += rCrossNy * jn * invI;
      state.angularVel.z += rCrossNz * jn * invI;

      // Sliding friction against asphalt/ground when scraping on roof or side
      const tvx = vx - vn * nx;
      const tvy = vy - vn * ny;
      const tvz = vz - vn * nz;
      const tSpeed = Math.hypot(tvx, tvy, tvz);
      if (tSpeed > 0.05) {
        const tx = tvx / tSpeed;
        const ty = tvy / tSpeed;
        const tz = tvz / tSpeed;
        const jt = Math.min(jn * 0.45, (tSpeed / invEffMass) * 0.45);
        state.linearVel.x -= (jt * tx) / mass;
        state.linearVel.y -= (jt * ty) / mass;
        state.linearVel.z -= (jt * tz) / mass;
      }

      // Gently damp chaotic spin while scraping inverted on the ground
      state.angularVel.x *= 0.96;
      state.angularVel.z *= 0.96;
    }
  }
  if (maxPen > 0) {
    state.cogPosition.y += maxPen;
    if (state.linearVel.y < 0) state.linearVel.y *= 0.25;
  }

  // 7. Static building footprint collisions
  let collided = false;
  if (env.world) {
    const center = (Z_FRONT + Z_REAR) * 0.5;
    const col = resolveBuildingCollisions(
      state.cogPosition.x + center * newFwd.x,
      state.cogPosition.z + center * newFwd.z,
      newFwd.x,
      newFwd.z,
      newLeft.x,
      newLeft.z,
      cfg.chassis.widthM * 0.5,
      cfg.chassis.lengthM * 0.5,
      env.world,
      Math.max(roadY, state.cogPosition.y - cfg.chassis.cogHeightM),
    );
    if (col.hit) {
      collided = true;
      state.cogPosition.x += col.pushX;
      state.cogPosition.z += col.pushZ;
      const vn = state.linearVel.x * col.normalX + state.linearVel.z * col.normalZ;
      if (vn < 0) {
        impactMps = Math.max(impactMps, -vn);
        const bounce = vn < -2.5 ? 1.08 : 1.0;
        state.linearVel.x -= col.normalX * vn * bounce;
        state.linearVel.z -= col.normalZ * vn * bounce;
        // Трение пропорционально силе удара: скольжение вдоль стены не останавливает машину
        const speed = Math.hypot(state.linearVel.x, state.linearVel.z);
        const loss = Math.min(speed * 0.15, -vn * 0.09);
        if (speed > 1e-6) {
          state.linearVel.x *= 1 - loss / speed;
          state.linearVel.z *= 1 - loss / speed;
        }
        // Вращение гасим только при настоящем ударе
        if (vn < -1) state.angularVel.y *= 0.7;
      }
    }
  }

  // Re-probe after integration AND wall correction. Excess beyond the bump stop
  // lifts the chassis, not just the rubber. Keep real droop when airborne.
  if (newUp.y > 0.5) {
    let lift = 0;
    const stop = cfg.suspension.maxCompressionM;
    for (let i = 0; i < 4; i++) {
      const m = WHEEL_MOUNTS[i],
        w = state.wheels[i];
      const x = state.cogPosition.x + newLeft.x * m.x + newFwd.x * m.z - newUp.x * cogH;
      const y = state.cogPosition.y + newLeft.y * m.x + newFwd.y * m.z - newUp.y * cogH;
      const z = state.cogPosition.z + newLeft.z * m.x + newFwd.z * m.z - newUp.z * cogH;
      const sample = sampler(x, z, w.roadHeight, probe, 0.65);
      if (!sample.missing) {
        if (w.grounded) bumpM = Math.max(bumpM, Math.abs(sample.height - w.roadHeight));
        w.roadHeight = sample.height;
      }
      const overlap = w.roadHeight - y;
      _compFromRest[i] = overlap;
      lift = Math.max(lift, overlap - stop * newUp.y);
    }
    if (lift > 0) {
      state.cogPosition.y += lift;
      if (state.linearVel.y < -2) impactMps = Math.max(impactMps, -state.linearVel.y);
      state.linearVel.y = Math.max(0, state.linearVel.y);
    }
    for (let i = 0; i < 4; i++) {
      state.wheels[i].visualTravelOffsetM = clamp(
        (_compFromRest[i] - lift) / newUp.y,
        -cfg.suspension.maxDroopM,
        stop,
      );
    }
  }

  // Update visual root origin (CoG minus cogHeight along local +Y)
  state.rootPosition.x = state.cogPosition.x - newUp.x * cogH;
  state.rootPosition.y = state.cogPosition.y - newUp.y * cogH;
  state.rootPosition.z = state.cogPosition.z - newUp.z * cogH;

  // 8. Telemetry update
  const vFwdPost = state.linearVel.x * newFwd.x + state.linearVel.y * newFwd.y + state.linearVel.z * newFwd.z;
  const vLatPost =
    state.linearVel.x * newLeft.x + state.linearVel.y * newLeft.y + state.linearVel.z * newLeft.z;

  const accelLong = (ax * newFwd.x + ay * newFwd.y + az * newFwd.z) / g;
  const accelLat = (ax * newLeft.x + ay * newLeft.y + az * newLeft.z) / g;

  const frontLoad = state.wheels[0].normalForceN + state.wheels[1].normalForceN;
  const rearLoad = state.wheels[2].normalForceN + state.wheels[3].normalForceN;
  const totalLoad = frontLoad + rearLoad;

  // Pitch (+ = nose down around local +X) and Roll (+ = left side up / leaning right around local +Z)
  const pitchRad = Math.asin(clamp(-newFwd.y, -1, 1));
  const rollRad = Math.asin(clamp(newLeft.y, -1, 1));
  const yawRad = Math.atan2(-newFwd.z, newFwd.x);

  const steerRatio = (cfg.steering.steeringWheelLockRad * 0.5) / cfg.steering.maxWheelSteerRad;
  const t = state.telemetry;
  t.speedMps = Math.hypot(vFwdPost, vLatPost);
  t.speedKmh = t.speedMps * 3.6;
  t.forwardSpeedMps = vFwdPost;
  t.lateralSpeedMps = vLatPost;

  const radToRpm = 60 / (2 * Math.PI);
  for (let i = 0; i < 4; i++) {
    t.wheelRpm[i] = state.wheels[i].angularVelRadPerSec * radToRpm;
    t.wheelLoadsN[i] = state.wheels[i].normalForceN;
    t.suspensionTravelMm[i] = state.wheels[i].compressionFromRestM * 1000;
    t.slipRatio[i] = state.wheels[i].slipRatio;
    t.slipAngleDeg[i] = (state.wheels[i].slipAngleRad * 180) / Math.PI;
    t.wheelLocked[i] = state.wheels[i].locked;
  }

  t.frontLoadPct = totalLoad > 1 ? (frontLoad / totalLoad) * 100 : 60;
  t.rearLoadPct = totalLoad > 1 ? (rearLoad / totalLoad) * 100 : 40;
  t.accelLongG = accelLong;
  t.accelLatG = accelLat;
  t.pitchDeg = (pitchRad * 180) / Math.PI;
  t.rollDeg = (rollRad * 180) / Math.PI;
  t.yawDeg = (yawRad * 180) / Math.PI;
  t.steerAngleDeg = (state.steerCenterRad * 180) / Math.PI;
  t.steeringWheelDeg = t.steerAngleDeg * steerRatio;
  t.groundedCount = groundedCount;
  t.handbrake = handbrake;
  t.throttle = throttle;
  t.brake = state.brakeApplied;
  t.tempReverse = tempReverse;
  t.impactMps = impactMps;
  t.bumpM = bumpM;
  t.collided = collided;
}
