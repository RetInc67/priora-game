/**
 * Single authoritative physics & vehicle specification config for Lada Priora (2170, 1.6 16V 21127).
 * All physical constants live here—never duplicate vehicle numbers across physics, audio, or UI.
 */

export type GearId = 'R' | 'N' | '1' | '2' | '3' | '4' | '5';

export interface TorquePoint {
  rpm: number;
  torqueNm: number;
}

export const PRIORA_PHYSICS = {
  model: {
    name: 'Lada Priora 2 (ВАЗ-21704/21724)',
    engineCode: '21127 1.6L 16V',
    drivetrain: 'FWD' as const,
  },
  chassis: {
    curbMassKg: 1163,
    driverMassKg: 80,
    massKg: 1163 + 80, // 1243 кг снаряженная + водитель
    gravityMps2: 9.81,
    frontWeightRatio: 0.6,
    rearWeightRatio: 0.4,
    wheelbaseM: 2.492,
    frontTrackWidthM: 1.41,
    rearTrackWidthM: 1.38,
    trackWidthM: 1.41,
    cogHeightM: 0.48,
    lengthM: 4.35,
    widthM: 1.68,
    heightM: 1.42,
    inertiaPitchXKgM2: 1750,
    inertiaYawYKgM2: 1920,
    inertiaRollZKgM2: 430,
    dragAreaCdA: 0.6464,
    airDensityKgM3: 1.225,
    rollingResistanceCoeff: 0.0065,
  },
  tires: {
    spec: '185/65 R14',
    widthM: 0.185,
    aspectRatio: 0.65,
    rimDiameterIn: 14,
    // Номинальный радиус 185/65 R14 около 0.298 м; динамический радиус под нагрузкой ~0.289 м.
    wheelRadiusM: 0.289,
    wheelInertiaKgM2: 0.82,
    dryGripPeakMu: 1.02,
    wetGripPeakMu: 0.71,
    longPeakSlip: 0.11,
    latPeakAngleRad: 0.135,
    slideMuFactor: 0.81,
    loadSensitivity: 0.13,
    relaxationSpeedMps: 0.65,
  },
  engine: {
    peakPowerHp: 106,
    peakPowerRpm: 5800,
    peakTorqueNm: 148,
    peakTorqueRpm: 4100,
    idleRpm: 850,
    idleTargetFlareRpm: 950,
    stallRpm: 500, // порог заглохания под нагрузкой; требуется просадка ~0.14 с (ниже ~300 об — мгновенно)
    stallHoldSec: 0.14, // короткая защита от одиночных пиков: 140 мс ниже 500 об/мин
    redlineRpm: 6200,
    fuelCutRpm: 6200,
    fuelCutRecoverRpm: 6050,
    inertiaKgM2: 0.22, // инерция коленвала, маховика и корзины сцепления
    internalFrictionNm: 14,
    engineBrakingNmAt4000: 27, // насосные потери на сбросе газа
    starterTorqueNm: 58,
    starterTargetRpm: 360,
    starterCatchRpm: 250,
    starterMinCrankSec: 0.8,
    idleRegulatorMaxTorqueNm: 44, // реалистичный запас РХХ/ЭДЗ: держит 850 об и позволяет ползти при плавном сцеплении, но не спасает от броска
    idleKp: 0.14,
    idleKi: 0.10,
    luggingRpmThreshold: 1100,
    /** Внешняя скоростная характеристика ВАЗ-21127 1.6 16V, 106 л.с. */
    torqueCurve: [
      {rpm: 450, torqueNm: 16},
      {rpm: 750, torqueNm: 42},
      {rpm: 850, torqueNm: 58},
      {rpm: 1000, torqueNm: 92},
      {rpm: 1200, torqueNm: 108},
      {rpm: 1600, torqueNm: 120},
      {rpm: 2000, torqueNm: 125},
      {rpm: 2500, torqueNm: 132},
      {rpm: 3000, torqueNm: 138},
      {rpm: 3500, torqueNm: 144},
      {rpm: 4000, torqueNm: 148},
      {rpm: 4200, torqueNm: 148},
      {rpm: 4500, torqueNm: 145},
      {rpm: 5000, torqueNm: 140},
      {rpm: 5800, torqueNm: 128},
      {rpm: 6200, torqueNm: 115},
    ] as readonly TorquePoint[],
  },
  transmission: {
    finalDriveRatio: 3.7,
    efficiency: 0.9,
    minClutchToShift: 0.7,
    maxReverseEngageSpeedKmh: 3.5,
    shiftGrindDurationSec: 0.32,
    shiftClutchDipSec: 0.24,
    gears: {
      R: -3.5,
      N: 0,
      '1': 3.636,
      '2': 1.950,
      '3': 1.357,
      '4': 0.941,
      '5': 0.784,
    } as Record<GearId, number>,
    gearOrder: ['R', 'N', '1', '2', '3', '4', '5'] as readonly GearId[],
  },
  clutch: {
    maxStaticTorqueNm: 215,
    biteStart: 0.22, // полный зацеп ниже 22% хода педали (0 = отпущено, 1 = выжато)
    biteEnd: 0.78, // широкий рабочий ход сцепления 22–78% для точной дозировки на старте
    engagementExponent: 1.55,
  },
  suspension: {
    restTravelM: 0.16,
    maxCompressionM: 0.105,
    maxDroopM: 0.095,
    frontSpringNPerM: 22800,
    rearSpringNPerM: 18800,
    frontDamperNsPerM: 2650,
    rearDamperNsPerM: 2250,
    frontDamperBumpNsPerM: 2650,
    frontDamperReboundNsPerM: 3850,
    rearDamperBumpNsPerM: 2250,
    rearDamperReboundNsPerM: 3250,
    bumpStopSpringNPerM: 120000,
    bumpStopDamperNsPerM: 4800,
    frontAntiRollNPerM: 10800,
    rearAntiRollNPerM: 6400,
  },
  steering: {
    maxWheelSteerRad: 0.58, // ~33.2° средний угол поворота передних колёс
    steeringWheelLockRad: 3.0 * Math.PI, // ~3 оборота от упора до упора (±540°)
    steerRateRadPerSec: 1.7,
    highSpeedSteerFadeKmh: 105,
    selfAlignRate: 6.5,
    torqueSteerStrength: 0.28,
  },
  brakes: {
    absEnabled: false, // Стандарт/Норма: false; Люкс с ABS: true (ABS модулируется по проскальзыванию колёс)
    maxBrakeTorqueFrontNm: 1550,
    maxBrakeTorqueRearNm: 650,
    handbrakeTorqueRearNm: 1550,
    brakeRampRatePerSec: 12.0,
  },
  // TEMP(Stage 2): используется только при шаге шасси без сцепленной трансмиссии
  tempStage2Drive: {
    maxFrontAxleTorqueNm: 1780,
    reverseAxleTorqueNm: 1050,
    topSpeedLimitKmh: 183,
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
