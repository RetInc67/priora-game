/**
 * Single authoritative physics & vehicle specification config for Lada Priora (2170, 1.6 16V 21126).
 * All physical constants live here—never duplicate vehicle numbers across physics, audio, or UI.
 */

export type GearId = 'R' | 'N' | '1' | '2' | '3' | '4' | '5';

export interface TorquePoint {
  rpm: number;
  torqueNm: number;
}

export const PRIORA_PHYSICS = {
  model: {
    name: 'Lada Priora (ВАЗ-2170)',
    engineCode: '21126 1.6L 16V',
    drivetrain: 'FWD' as const,
  },
  chassis: {
    massKg: 1100,
    gravityMps2: 9.81,
    frontWeightRatio: 0.6,
    rearWeightRatio: 0.4,
    wheelbaseM: 2.49,
    trackWidthM: 1.41,
    cogHeightM: 0.48,
    lengthM: 4.35,
    widthM: 1.68,
    heightM: 1.42,
    inertiaPitchXKgM2: 1580,
    inertiaYawYKgM2: 1720,
    inertiaRollZKgM2: 390,
    dragAreaCdA: 0.68,
    airDensityKgM3: 1.225,
    rollingResistanceCoeff: 0.013,
  },
  tires: {
    spec: '185/65 R14',
    widthM: 0.185,
    aspectRatio: 0.65,
    rimDiameterIn: 14,
    // 0.185 * 0.65 + (14 * 0.0254) / 2 = 0.12025 + 0.1778 = 0.29805 m
    wheelRadiusM: 0.185 * 0.65 + (14 * 0.0254) / 2,
    wheelInertiaKgM2: 0.85,
    dryGripPeakMu: 1.04,
    wetGripPeakMu: 0.72,
    longPeakSlip: 0.11,
    latPeakAngleRad: 0.135,
    slideMuFactor: 0.82,
    loadSensitivity: 0.1,
    relaxationSpeedMps: 0.65,
  },
  engine: {
    peakPowerHp: 98,
    peakPowerRpm: 5600,
    peakTorqueNm: 145,
    peakTorqueRpm: 4000,
    idleRpm: 800,
    idleTargetFlareRpm: 920,
    stallRpm: 420, // below this the engine can no longer sustain combustion under load
    stallHoldSec: 0.25, // ~3-4 firing events near stall speed, not an anti-stall timer
    redlineRpm: 6500,
    fuelCutRpm: 6600,
    fuelCutRecoverRpm: 6420,
    inertiaKgM2: 0.16, // crankshaft + flywheel + clutch cover
    internalFrictionNm: 14,
    engineBrakingNmAt4000: 26, // closed-throttle pumping losses, on top of friction
    starterTorqueNm: 58,
    starterTargetRpm: 360,
    starterCatchRpm: 250,
    starterMinCrankSec: 0.28,
    idleRegulatorMaxTorqueNm: 76,
    idleKp: 0.16,
    idleKi: 0.12,
    luggingRpmThreshold: 1250,
    /** Tabular torque curve (full throttle, Nm vs RPM) for 1.6 16V 21126 */
    torqueCurve: [
      {rpm: 500, torqueNm: 68},
      {rpm: 800, torqueNm: 86},
      {rpm: 1200, torqueNm: 102},
      {rpm: 1600, torqueNm: 114},
      {rpm: 2000, torqueNm: 122},
      {rpm: 2500, torqueNm: 130},
      {rpm: 3000, torqueNm: 137},
      {rpm: 3500, torqueNm: 142},
      {rpm: 4000, torqueNm: 145},
      {rpm: 4500, torqueNm: 143},
      {rpm: 5000, torqueNm: 138},
      {rpm: 5600, torqueNm: 124}, // 124 Nm * 5600 / 7023 ≈ 98.8 hp
      {rpm: 6000, torqueNm: 114},
      {rpm: 6500, torqueNm: 98},
      {rpm: 6800, torqueNm: 0},
    ] as readonly TorquePoint[],
  },
  transmission: {
    finalDriveRatio: 3.7,
    efficiency: 0.89,
    minClutchToShift: 0.55,
    maxReverseEngageSpeedKmh: 3.5,
    shiftGrindDurationSec: 0.32,
    gears: {
      R: -3.53,
      N: 0,
      '1': 3.64,
      '2': 1.95,
      '3': 1.36,
      '4': 0.94,
      '5': 0.78,
    } as Record<GearId, number>,
    gearOrder: ['R', 'N', '1', '2', '3', '4', '5'] as readonly GearId[],
  },
  clutch: {
    maxStaticTorqueNm: 225,
    biteStart: 0.18, // pedal travel (0 = released/engaged, 1 = pressed/disengaged)
    biteEnd: 0.82,
    engagementExponent: 2.2, // softer initial take-up, full capacity unchanged
  },
  suspension: {
    restTravelM: 0.14,
    maxCompressionM: 0.09,
    maxDroopM: 0.08,
    frontSpringNPerM: 24500,
    rearSpringNPerM: 21000,
    frontDamperNsPerM: 2200,
    rearDamperNsPerM: 1950,
    frontDamperBumpNsPerM: 2200,
    frontDamperReboundNsPerM: 3400,
    rearDamperBumpNsPerM: 1900,
    rearDamperReboundNsPerM: 2800,
    bumpStopSpringNPerM: 115000,
    bumpStopDamperNsPerM: 4200,
    frontAntiRollNPerM: 9500,
    rearAntiRollNPerM: 5500,
  },
  steering: {
    maxWheelSteerRad: 0.58, // ~33.2 deg inner/average front wheel lock
    steeringWheelLockRad: 3.1 * Math.PI, // ~3.1 turns lock-to-lock (+/- 558 deg)
    steerRateRadPerSec: 1.65,
    highSpeedSteerFadeKmh: 110,
    selfAlignRate: 6.5,
  },
  brakes: {
    maxBrakeTorqueFrontNm: 1750,
    maxBrakeTorqueRearNm: 820,
    handbrakeTorqueRearNm: 1450,
    brakeRampRatePerSec: 12.0,
  },
  // TEMP(Stage 2): synthetic FWD open-differential torque before Stage 3 adds 1.6 16V engine + clutch + 5MT
  tempStage2Drive: {
    maxFrontAxleTorqueNm: 1680,
    reverseAxleTorqueNm: 980,
    topSpeedLimitKmh: 175,
  },
  simulation: {
    fixedHz: 120,
    fixedDt: 1 / 120,
    maxFrameDt: 0.05,
  },
} as const;

export function interpolateTorqueNm(rpm: number): number {
  const curve = PRIORA_PHYSICS.engine.torqueCurve;
  if (rpm <= curve[0].rpm) {
    return Math.max(0, curve[0].torqueNm * (rpm / curve[0].rpm));
  }
  const last = curve[curve.length - 1];
  if (rpm >= last.rpm) return last.torqueNm;
  for (let i = 0; i < curve.length - 1; i++) {
    const a = curve[i];
    const b = curve[i + 1];
    if (rpm >= a.rpm && rpm <= b.rpm) {
      const t = (rpm - a.rpm) / (b.rpm - a.rpm);
      return a.torqueNm + (b.torqueNm - a.torqueNm) * t;
    }
  }
  return 0;
}

/**
 * Pure drivetrain kinematics (no speed gates): returns theoretical engine RPM
 * rigidly coupled to wheel angular speed for a given gear.
 */
export function wheelAngularVelToEngineRpm(wheelRadPerSec: number, gear: GearId): number {
  const ratio = PRIORA_PHYSICS.transmission.gears[gear];
  if (ratio === 0) return 0;
  const totalRatio = ratio * PRIORA_PHYSICS.transmission.finalDriveRatio;
  const engineRadPerSec = wheelRadPerSec * totalRatio;
  return (engineRadPerSec * 60) / (2 * Math.PI);
}

/**
 * Computes road speed (km/h) directly from engine RPM, selected gear, and tire radius
 * assuming locked clutch and zero tire slip.
 */
export function engineRpmToRoadSpeedKmh(engineRpm: number, gear: GearId): number {
  const ratio = PRIORA_PHYSICS.transmission.gears[gear];
  if (ratio === 0) return 0;
  const totalRatio = ratio * PRIORA_PHYSICS.transmission.finalDriveRatio;
  const wheelRpm = engineRpm / totalRatio;
  const wheelRadPerSec = (wheelRpm * 2 * Math.PI) / 60;
  const mps = wheelRadPerSec * PRIORA_PHYSICS.tires.wheelRadiusM;
  return mps * 3.6;
}

/**
 * RPM-based shift advisor (never speed-gated).
 */
export function getRpmShiftHint(rpm: number, gear: GearId): 'UP' | 'DOWN' | null {
  if (gear === 'N' || gear === 'R') return null;
  if (rpm >= 3200 && gear !== '5') return 'UP';
  if (rpm <= 1250 && gear !== '1') return 'DOWN';
  return null;
}
