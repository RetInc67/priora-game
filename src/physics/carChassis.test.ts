import test from 'node:test';
import assert from 'node:assert/strict';
import {PRIORA_PHYSICS} from '../config/prioraPhysics';
import {buildWorld, type CityData} from '../world/model';
import {createWorldSurfaceIndex, type SurfaceSampler} from '../world/surface';
import {createCarChassisState, stepCarChassis} from './carChassis';

const FIXED_DT = PRIORA_PHYSICS.simulation.fixedDt;

const flatAsphalt: SurfaceSampler = () => ({
  height: 0,
  normal: {x: 0, y: 1, z: 0},
  surfaceType: 'asphalt',
  gripScale: 1,
});

function makeSlopeSampler(slopeRisePerMeterZ: number): SurfaceSampler {
  // Ground rises along +X? Let's match car heading=0 -> forward along +X!
  // Let's make height rise along +X so heading=0 faces UPHILL!
  const len = Math.hypot(slopeRisePerMeterZ, 1);
  const nx = -slopeRisePerMeterZ / len;
  const ny = 1 / len;
  return (x: number) => ({
    height: x * slopeRisePerMeterZ,
    normal: {x: nx, y: ny, z: 0},
    surfaceType: 'asphalt',
    gripScale: 1,
  });
}

test('1. Static rest on flat ground: 60/40 weight split, zero jitter', () => {
  const car = createCarChassisState({x: 0, y: 0, z: 0, heading: Math.PI / 2});
  for (let i = 0; i < 240; i++) {
    stepCarChassis(car, {throttle: 0, brake: 0, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: flatAsphalt,
    });
  }

  const totalLoad = car.telemetry.wheelLoadsN.reduce((a, b) => a + b, 0);
  const expectedWeight = PRIORA_PHYSICS.chassis.massKg * PRIORA_PHYSICS.chassis.gravityMps2;
  assert.ok(
    Math.abs(totalLoad - expectedWeight) < 25,
    `Total normal load ${totalLoad.toFixed(1)}N should equal ${expectedWeight.toFixed(1)}N`,
  );
  assert.ok(
    Math.abs(car.telemetry.frontLoadPct - 60) < 0.8,
    `Expected ~60% front weight, got ${car.telemetry.frontLoadPct.toFixed(2)}%`,
  );
  assert.ok(
    Math.abs(car.telemetry.rearLoadPct - 40) < 0.8,
    `Expected ~40% rear weight, got ${car.telemetry.rearLoadPct.toFixed(2)}%`,
  );
  assert.ok(
    Math.abs(car.linearVel.y) < 0.002 && car.telemetry.speedMps < 0.002,
    `Expected zero jitter at rest, got vy=${car.linearVel.y}, speed=${car.telemetry.speedMps}`,
  );
  assert.ok(
    Math.abs(car.rootPosition.y) < 0.005,
    `Expected flush rest height ~0m, got ${car.rootPosition.y.toFixed(4)}m`,
  );
});

test('2. Drop from 0.3m settles smoothly in 1-2 cycles without bouncing forever or sinking', () => {
  const car = createCarChassisState({
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    dropHeightM: 0.3,
  });

  let minY = Infinity;
  let zeroCrossings = 0;
  let prevOffset = 0.3;
  let settleTimeSec = -1;

  for (let step = 0; step < 300; step++) {
    stepCarChassis(car, {throttle: 0, brake: 0, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: flatAsphalt,
    });
    const y = car.rootPosition.y;
    if (y < minY) minY = y;
    if (
      (Math.abs(prevOffset) > 0.0002 || Math.abs(y) > 0.0002) &&
      ((prevOffset > 0 && y <= 0) || (prevOffset < 0 && y >= 0))
    ) {
      zeroCrossings++;
    }
    prevOffset = y;
    if (
      settleTimeSec < 0 &&
      step > 30 &&
      Math.abs(y) < 0.005 &&
      Math.abs(car.linearVel.y) < 0.02
    ) {
      settleTimeSec = (step + 1) * FIXED_DT;
    }
  }

  assert.ok(minY > -0.13, `Suspension should not bottom through floor, minY=${minY.toFixed(4)}m`);
  assert.ok(
    zeroCrossings >= 1 && zeroCrossings <= 5,
    `Expected 1-2 oscillation cycles (<=5 half-crossings), got ${zeroCrossings}`,
  );
  assert.ok(
    settleTimeSec > 0 && settleTimeSec < 1.8,
    `Expected drop to settle within 1.8s, settled at ${settleTimeSec}`,
  );
  assert.ok(Math.abs(car.rootPosition.y) < 0.003);
});

test('3. Acceleration shifts load from front to rear (squat) and accelerates car forward', () => {
  const car = createCarChassisState({x: 0, y: 0, z: 0, heading: Math.PI / 2});
  for (let i = 0; i < 180; i++) {
    stepCarChassis(car, {throttle: 1, brake: 0, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: flatAsphalt,
    });
  }
  assert.ok(car.telemetry.speedKmh > 22, `Expected strong acceleration, got ${car.telemetry.speedKmh.toFixed(1)} km/h`);
  assert.ok(
    car.telemetry.frontLoadPct < 57 && car.telemetry.rearLoadPct > 43,
    `Expected rear weight transfer under accel, got F=${car.telemetry.frontLoadPct.toFixed(1)}% / R=${car.telemetry.rearLoadPct.toFixed(1)}%`,
  );
  assert.ok(
    car.telemetry.pitchDeg < -0.3,
    `Expected nose-up squat (pitchDeg < 0), got ${car.telemetry.pitchDeg.toFixed(2)} deg`,
  );
});

test('4. Braking from 60 km/h shifts load forward (dive) and stops within 15-20 m on dry asphalt', () => {
  const v60 = 60 / 3.6;
  const car = createCarChassisState({
    x: 0,
    y: 0,
    z: 0,
    heading: -Math.PI / 2, // +Z forward
    initialSpeedMps: v60,
  });

  // Settle 2 ticks then apply full brake
  for (let i = 0; i < 4; i++) {
    stepCarChassis(car, {throttle: 0, brake: 0, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: flatAsphalt,
    });
  }
  const startZ = car.rootPosition.z;
  let peakFrontLoadPct = 60;
  let peakPitchDeg = 0;

  for (let step = 0; step < 600; step++) {
    stepCarChassis(car, {throttle: 0, brake: 1, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: flatAsphalt,
    });
    if (car.telemetry.frontLoadPct > peakFrontLoadPct) peakFrontLoadPct = car.telemetry.frontLoadPct;
    if (car.telemetry.pitchDeg > peakPitchDeg) peakPitchDeg = car.telemetry.pitchDeg;
    if (car.telemetry.speedMps < 0.05) break;
  }

  const stoppingDistanceM = car.rootPosition.z - startZ;
  assert.ok(car.telemetry.speedMps < 0.15, `Car should stop, speed=${car.telemetry.speedMps}`);
  assert.ok(
    peakFrontLoadPct > 70,
    `Expected strong forward weight transfer, peak front=${peakFrontLoadPct.toFixed(1)}%`,
  );
  assert.ok(
    peakPitchDeg > 0.8,
    `Expected nose-down braking dive (pitchDeg > 0), got ${peakPitchDeg.toFixed(2)} deg`,
  );
  assert.ok(
    stoppingDistanceM >= 14.5 && stoppingDistanceM <= 20.5,
    `Expected 60->0 dry stopping distance in 15-20m, got ${stoppingDistanceM.toFixed(2)}m`,
  );
});

test('5. High-speed turn induces outward body roll and FWD understeer at limit', () => {
  const car = createCarChassisState({
    x: 0,
    y: 0,
    z: 0,
    heading: Math.PI / 2,
    initialSpeedMps: 75 / 3.6, // 75 km/h
  });

  let peakRollDeg = 0;
  let maxFrontSlipDeg = 0;
  let maxRearSlipDeg = 0;

  for (let i = 0; i < 240; i++) {
    stepCarChassis(car, {throttle: 0.55, brake: 0, steer: 1, handbrake: false}, FIXED_DT, {
      sampler: flatAsphalt,
    });
    if (Math.abs(car.telemetry.rollDeg) > Math.abs(peakRollDeg)) {
      peakRollDeg = car.telemetry.rollDeg;
    }
    const avgFrontSlip =
      (Math.abs(car.telemetry.slipAngleDeg[0]) + Math.abs(car.telemetry.slipAngleDeg[1])) * 0.5;
    const avgRearSlip =
      (Math.abs(car.telemetry.slipAngleDeg[2]) + Math.abs(car.telemetry.slipAngleDeg[3])) * 0.5;
    if (avgFrontSlip > maxFrontSlipDeg) maxFrontSlipDeg = avgFrontSlip;
    if (avgRearSlip > maxRearSlipDeg) maxRearSlipDeg = avgRearSlip;
  }

  assert.ok(
    peakRollDeg > 1.2,
    `Expected outward body roll (+deg when steering left), got ${peakRollDeg.toFixed(2)} deg`,
  );
  assert.ok(
    maxFrontSlipDeg > maxRearSlipDeg,
    `FWD understeer: front slip angle (${maxFrontSlipDeg.toFixed(1)} deg) should exceed rear (${maxRearSlipDeg.toFixed(1)} deg)`,
  );
  // Ackermann: FL (inner on left turn) > FR (outer)
  assert.ok(car.wheels[0].steerAngleRad > car.wheels[1].steerAngleRad);
});

test('6. Handbrake at speed locks only rear wheels while front wheels keep rolling', () => {
  const car = createCarChassisState({
    x: 0,
    y: 0,
    z: 0,
    heading: Math.PI / 2,
    initialSpeedMps: 50 / 3.6,
  });

  for (let i = 0; i < 45; i++) {
    stepCarChassis(car, {throttle: 0, brake: 0, steer: 0, handbrake: true}, FIXED_DT, {
      sampler: flatAsphalt,
    });
  }

  assert.equal(car.wheels[2].locked, true, 'RL should lock under handbrake');
  assert.equal(car.wheels[3].locked, true, 'RR should lock under handbrake');
  assert.equal(car.wheels[0].locked, false, 'FL must stay unlocked under handbrake alone');
  assert.equal(car.wheels[1].locked, false, 'FR must stay unlocked under handbrake alone');
  assert.ok(car.wheels[0].angularVelRadPerSec > 10, 'Front wheels should continue rolling');
});

test('7. Slope: rolls backward without brake and holds stationary with handbrake', () => {
  // 9% uphill slope rising along +X (heading = 0)
  const slopeSampler = makeSlopeSampler(0.09);
  const n = slopeSampler(0, 0).normal;

  const carRoll = createCarChassisState({x: 0, y: 0, z: 0, heading: 0, normal: n});
  for (let i = 0; i < 240; i++) {
    stepCarChassis(carRoll, {throttle: 0, brake: 0, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: slopeSampler,
    });
  }
  assert.ok(
    carRoll.rootPosition.x < -0.5 && carRoll.telemetry.forwardSpeedMps < -0.4,
    `Car should roll backward downhill, x=${carRoll.rootPosition.x.toFixed(2)}, vFwd=${carRoll.telemetry.forwardSpeedMps.toFixed(2)}`,
  );

  const carHold = createCarChassisState({x: 0, y: 0, z: 0, heading: 0, normal: n});
  for (let i = 0; i < 360; i++) {
    stepCarChassis(carHold, {throttle: 0, brake: 0, steer: 0, handbrake: true}, FIXED_DT, {
      sampler: slopeSampler,
    });
  }
  assert.ok(
    Math.abs(carHold.rootPosition.x) < 0.03 && carHold.telemetry.speedMps < 0.01,
    `Handbrake should hold car on 9% slope, dx=${carHold.rootPosition.x.toFixed(4)}, speed=${carHold.telemetry.speedMps.toFixed(4)}`,
  );
});

test('8. Curb (0.15 m) & Luxembourg sidewalk/building collision stay stable with no explosion', () => {
  const sampleCity: CityData = {
    roads: [{kind: 'primary', name: 'Test Ave', pts: [[0, -40], [0, 80]]}],
    buildings: [{pts: [[14, 10], [24, 10], [24, 25], [14, 25]], h: 12}],
  };
  const world = buildWorld(sampleCity);
  const surfaceIndex = createWorldSurfaceIndex(world);

  // Car drives across road edge onto 0.15m curb and into building footprint
  const car = createCarChassisState({
    x: 2.0,
    y: 0.02,
    z: -15,
    heading: 0, // +X toward road edge (x=6.0 curb) and building (x=14)
    initialSpeedMps: 8,
  });

  for (let i = 0; i < 360; i++) {
    stepCarChassis(car, {throttle: 0.4, brake: 0, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: surfaceIndex.sample,
      world,
    });
    assert.ok(Number.isFinite(car.cogPosition.x) && Number.isFinite(car.cogPosition.y));
    assert.ok(Math.abs(car.telemetry.accelLongG) < 8, 'No physics spike on curb/wall');
  }
  assert.ok(
    car.cogPosition.x < 14.1,
    `Car must not tunnel through building wall x>=14, got x=${car.cogPosition.x.toFixed(2)}`,
  );
});

test('9. Fixed 120 Hz accumulator yields frame-rate-independent simulation (30 FPS vs 144 FPS)', () => {
  const runSim = (renderHz: number) => {
    const car = createCarChassisState({x: 0, y: 0, z: 0, heading: Math.PI / 2});
    const frameDt = 1 / renderHz;
    let acc = 0;
    const totalFrames = Math.round(4.0 * renderHz);
    for (let f = 0; f < totalFrames; f++) {
      acc += frameDt;
      while (acc >= FIXED_DT - 1e-12) {
        stepCarChassis(car, {throttle: 0.8, brake: 0, steer: 0.35, handbrake: false}, FIXED_DT, {
          sampler: flatAsphalt,
        });
        acc -= FIXED_DT;
      }
    }
    return car;
  };

  const at30 = runSim(30);
  const at144 = runSim(144);
  assert.ok(
    Math.abs(at30.rootPosition.x - at144.rootPosition.x) < 1e-4 &&
      Math.abs(at30.rootPosition.z - at144.rootPosition.z) < 1e-4 &&
      Math.abs(at30.telemetry.speedKmh - at144.telemetry.speedKmh) < 1e-4,
    `30Hz vs 144Hz mismatch: dz=${Math.abs(at30.rootPosition.z - at144.rootPosition.z)}, dv=${Math.abs(at30.telemetry.speedKmh - at144.telemetry.speedKmh)}`,
  );
});

test('10. Inverted rollover: roof collision hull prevents ground penetration and settles calmly', () => {
  const car = createCarChassisState({x: 0, y: 0, z: 0, heading: 0, dropHeightM: 0.8});
  // Flip upside down around local Z (forward) axis: 180° roll -> up axis becomes (0, -1, 0)
  car.orientation = {x: 0, y: 0, z: 1, w: 0};
  car.cogPosition.y = 1.65;
  car.linearVel = {x: 0, y: 0, z: 2.5};
  car.angularVel = {x: 0, y: 0, z: 0};

  let minCogY = Infinity;
  for (let i = 0; i < 360; i++) {
    stepCarChassis(car, {throttle: 0, brake: 0, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: flatAsphalt,
    });
    assert.ok(Number.isFinite(car.cogPosition.y), 'CoG Y must stay finite during rollover');
    if (car.cogPosition.y < minCogY) minCogY = car.cogPosition.y;
  }

  // Roof collision points sit at local y = +0.92 m above CoG -> inverted CoG must stay around >= 0.88 m above y=0
  assert.ok(
    minCogY >= 0.85,
    `Roof must not penetrate ground during inverted rollover, minCogY=${minCogY.toFixed(3)}m`,
  );
  assert.ok(
    car.telemetry.speedMps < 1.2,
    `Sliding roof friction should slow and settle car, speed=${car.telemetry.speedMps.toFixed(2)}m/s`,
  );
});

test('11. Low curb-height thin barrier stops car from driving off road into lawn', () => {
  const curbWorld: CityData = {
    roads: [{kind: 'primary', name: 'Curb Test', pts: [[0, -20], [0, 20]]}],
    buildings: [{pts: [[6.0, -20], [6.4, -20], [6.4, 20], [6.0, 20]], h: 0.55}],
  };
  const world = buildWorld(curbWorld);
  const car = createCarChassisState({
    x: 1.5,
    y: 0.02,
    z: 0,
    heading: 0, // +X toward thin curb barrier at x=6.0
    initialSpeedMps: 6,
  });

  for (let i = 0; i < 240; i++) {
    stepCarChassis(car, {throttle: 0.35, brake: 0, steer: 0, handbrake: false}, FIXED_DT, {
      sampler: flatAsphalt,
      world,
    });
  }

  assert.ok(
    car.cogPosition.x < 6.05,
    `Car must be stopped by low curb barrier at x=6.0, got x=${car.cogPosition.x.toFixed(2)}`,
  );
});

