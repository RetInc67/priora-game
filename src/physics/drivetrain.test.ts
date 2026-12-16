import test from 'node:test';
import assert from 'node:assert/strict';
import {PRIORA_PHYSICS, wheelAngularVelToEngineRpm} from '../config/prioraPhysics';
import type {SurfaceSampler} from '../world/surface';
import {createCarChassisState, stepCarChassis, type CarInputState} from './carChassis';
import {
  attemptGearShift,
  createDrivetrainState,
  stepCoupledPowertrain,
  type DrivetrainInput,
} from './drivetrain';

const FIXED_DT = PRIORA_PHYSICS.simulation.fixedDt;

const flatAsphalt: SurfaceSampler = () => ({
  height: 0,
  normal: {x: 0, y: 1, z: 0},
  surfaceType: 'asphalt',
  gripScale: 1,
});

function stepCoupled(
  car: ReturnType<typeof createCarChassisState>,
  dtState: ReturnType<typeof createDrivetrainState>,
  driveIn: DrivetrainInput,
  carIn: Omit<CarInputState, 'throttle'>,
) {
  return stepCoupledPowertrain(car, dtState, driveIn, carIn, FIXED_DT, {
    sampler: flatAsphalt,
  });
}

test('1. Starter cranks engine to running idle (~800 RPM) with zero wheel movement in N', () => {
  const car = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2});
  const dtState = createDrivetrainState({running: false, gear: 'N'});

  assert.equal(dtState.ignition, 'off');
  assert.equal(dtState.telemetry.vibrationIntensity, 0);

  // Hold key crank for 0.5s
  let sawCrankVib = false;
  for (let i = 0; i < 60; i++) {
    const r = stepCoupled(
      car,
      dtState,
      {throttle: 0, clutchPedal: 0, keyCranking: true},
      {brake: 0, steer: 0, handbrake: false},
    );
    if (dtState.telemetry.ignition === 'crank' && r.vibrationIntensity > 0.15) sawCrankVib = true;
  }
  assert.equal(sawCrankVib, true, 'Cranking should generate starter vibration');
  assert.equal(dtState.ignition, 'running', 'Engine should start after cranking');

  // Settle at idle for 2.5s
  for (let i = 0; i < 300; i++) {
    stepCoupled(
      car,
      dtState,
      {throttle: 0, clutchPedal: 0, keyCranking: false},
      {brake: 0, steer: 0, handbrake: false},
    );
  }

  assert.ok(
    Math.abs(dtState.telemetry.rpm - 800) < 25,
    `Expected ~800 RPM idle, got ${dtState.telemetry.rpm.toFixed(1)}`,
  );
  assert.ok(car.telemetry.speedKmh < 0.05, 'Car must stay stationary in Neutral');
});

test('2. Throttle in Neutral revs engine to fuel cut and settles back to idle without moving', () => {
  const car = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2});
  const dtState = createDrivetrainState({running: true, gear: 'N'});

  let peakRpm = 0;
  for (let i = 0; i < 180; i++) {
    stepCoupled(
      car,
      dtState,
      {throttle: 1, clutchPedal: 0, keyCranking: false},
      {brake: 0, steer: 0, handbrake: false},
    );
    if (dtState.telemetry.rpm > peakRpm) peakRpm = dtState.telemetry.rpm;
  }
  assert.ok(
    peakRpm >= 6400 && peakRpm <= 6700,
    `Expected rev limiter near 6600 RPM, got ${peakRpm.toFixed(0)}`,
  );

  // Release throttle for ~2.9s
  for (let i = 0; i < 350; i++) {
    stepCoupled(
      car,
      dtState,
      {throttle: 0, clutchPedal: 0, keyCranking: false},
      {brake: 0, steer: 0, handbrake: false},
    );
  }
  assert.ok(
    Math.abs(dtState.telemetry.rpm - 800) < 35,
    `Expected return to ~800 RPM, got ${dtState.telemetry.rpm.toFixed(0)}`,
  );
  assert.ok(car.telemetry.speedKmh < 0.05);
});

test('3. Launch without gas: smooth clutch release creeps forward, sudden dump stalls engine', () => {
  // Smooth bite-point feathering (~2.8s realistic no-gas launch)
  const carSmooth = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2});
  const dtSmooth = createDrivetrainState({running: true, gear: '1'});
  for (let i = 0; i < 360; i++) {
    let clutch = 0;
    if (i < 96) {
      clutch = 1 - (i / 96) * 0.42; // 1.0 -> 0.58 to catch bite point
    } else if (i < 240) {
      clutch = 0.58 - ((i - 96) / 144) * 0.14; // feather 0.58 -> 0.44 while rolling up
    } else if (i < 312) {
      clutch = 0.44 * (1 - (i - 240) / 72); // finish release 0.44 -> 0
    } else {
      clutch = 0;
    }
    stepCoupled(
      carSmooth,
      dtSmooth,
      {throttle: 0, clutchPedal: clutch, keyCranking: false},
      {brake: 0, steer: 0, handbrake: false},
    );
  }
  assert.equal(dtSmooth.ignition, 'running', 'Smooth clutch release should not stall');
  assert.ok(
    carSmooth.telemetry.speedKmh > 5.0 && carSmooth.telemetry.speedKmh < 10.5,
    `Expected ~6-8 km/h idle crawl, got ${carSmooth.telemetry.speedKmh.toFixed(2)} km/h`,
  );

  // Clutch dump without gas
  const carDump = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2});
  const dtDump = createDrivetrainState({running: true, gear: '1'});
  for (let i = 0; i < 60; i++) {
    stepCoupled(
      carDump,
      dtDump,
      {throttle: 0, clutchPedal: 0, keyCranking: false},
      {brake: 0, steer: 0, handbrake: false},
    );
  }
  assert.equal(dtDump.ignition, 'stalled', 'Dumping clutch in 1st without gas must stall');
});

test('4. Launch with gas accelerates in 1st gear and restart works after stall', () => {
  const car = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2});
  const dtState = createDrivetrainState({running: true, gear: '1'});

  // Feather clutch with 70% gas
  for (let i = 0; i < 300; i++) {
    const clutch = Math.max(0, 1 - i / 55);
    stepCoupled(
      car,
      dtState,
      {throttle: 0.7, clutchPedal: clutch, keyCranking: false},
      {brake: 0, steer: 0, handbrake: false},
    );
  }
  assert.equal(dtState.ignition, 'running');
  assert.ok(car.telemetry.speedKmh > 25, `Expected launch > 25 km/h, got ${car.telemetry.speedKmh.toFixed(1)}`);

  const expectedRpm = wheelAngularVelToEngineRpm(
    0.5 * (car.wheels[0].angularVelRadPerSec + car.wheels[1].angularVelRadPerSec),
    '1',
  );
  assert.ok(
    Math.abs(dtState.telemetry.rpm - expectedRpm) < 40,
    `Coupled RPM ${dtState.telemetry.rpm.toFixed(0)} should match wheel RPM ${expectedRpm.toFixed(0)}`,
  );

  // Now test stall + restart
  const car2 = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2});
  const dt2 = createDrivetrainState({running: true, gear: '1'});
  for (let i = 0; i < 60; i++) {
    stepCoupled(car2, dt2, {throttle: 0, clutchPedal: 0, keyCranking: false}, {brake: 0, steer: 0, handbrake: false});
  }
  assert.equal(dt2.ignition, 'stalled');

  // Press clutch and crank starter to restart
  for (let i = 0; i < 70; i++) {
    stepCoupled(car2, dt2, {throttle: 0, clutchPedal: 1, keyCranking: true}, {brake: 0, steer: 0, handbrake: false});
  }
  assert.equal(dt2.ignition, 'running', 'Engine must restart cleanly after stalling');
});

test('5. Shifting without clutch grinds & fails; Reverse blocked while rolling forward', () => {
  const dtState = createDrivetrainState({running: true, gear: 'N'});

  const noClutch = attemptGearShift(dtState, '1', 0.1, 0);
  assert.equal(noClutch.shifted, false);
  assert.equal(dtState.gear, 'N');
  assert.ok(dtState.grindTimerSec > 0);
  assert.ok(noClutch.error);

  // Shift into 2nd properly with clutch pressed
  const okShift = attemptGearShift(dtState, '2', 1.0, 0);
  assert.equal(okShift.shifted, true);
  assert.equal(dtState.gear, '2');

  // Try R while moving forward 30 km/h even with clutch pressed
  const revBlocked = attemptGearShift(dtState, 'R', 1.0, 30);
  assert.equal(revBlocked.shifted, false);
  assert.equal(dtState.gear, '2');
  assert.ok(dtState.grindTimerSec > 0);
});

test('6. Downshift 4 -> 2 at 60 km/h without rev-match creates braking jolt & rapid RPM spike', () => {
  const v60 = 60 / 3.6;
  const car = createCarChassisState({
    x: 0,
    y: 0,
    z: 0,
    heading: -Math.PI / 2,
    initialSpeedMps: v60,
  });
  const startRpm = wheelAngularVelToEngineRpm(v60 / PRIORA_PHYSICS.tires.wheelRadiusM, '4');
  const dtState = createDrivetrainState({running: true, gear: '4', rpm: startRpm});

  // Press clutch, shift to 2nd at idle RPM, then release clutch without blipping gas
  attemptGearShift(dtState, '2', 1.0, 60);
  // Drop engine RPM near idle while clutch pressed
  for (let i = 0; i < 45; i++) {
    stepCoupled(car, dtState, {throttle: 0, clutchPedal: 1, keyCranking: false}, {brake: 0, steer: 0, handbrake: false});
  }
  const preReleaseRpm = dtState.telemetry.rpm;

  let minAxleTorque = 0;
  let peakDiveDeg = 0;
  for (let i = 0; i < 45; i++) {
    const r = stepCoupled(
      car,
      dtState,
      {throttle: 0, clutchPedal: 0, keyCranking: false},
      {brake: 0, steer: 0, handbrake: false},
    );
    if (r.frontAxleTorqueNm < minAxleTorque) minAxleTorque = r.frontAxleTorqueNm;
    if (car.telemetry.pitchDeg > peakDiveDeg) peakDiveDeg = car.telemetry.pitchDeg;
  }

  assert.ok(
    minAxleTorque < -600,
    `Expected strong compression-braking shock, got ${minAxleTorque.toFixed(0)} Nm`,
  );
  assert.ok(
    dtState.telemetry.rpm > preReleaseRpm + 1500,
    `Expected RPM jump on downshift, pre=${preReleaseRpm.toFixed(0)} post=${dtState.telemetry.rpm.toFixed(0)}`,
  );
  assert.ok(peakDiveDeg > 0.3, `Expected nose dive jolt, got ${peakDiveDeg.toFixed(2)} deg`);
});

test('7. Lugging in high gear vibrates chassis; smooth cruise and engine-off have near-zero vibration', () => {
  // Engine off
  const carOff = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2});
  const dtOff = createDrivetrainState({running: false, gear: 'N'});
  const rOff = stepCoupled(carOff, dtOff, {throttle: 0, clutchPedal: 0, keyCranking: false}, {brake: 0, steer: 0, handbrake: false});
  assert.equal(rOff.vibrationIntensity, 0);

  // Lugging: 20 km/h in 4th gear (~900 RPM) under full gas
  const v20 = 20 / 3.6;
  const carLug = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2, initialSpeedMps: v20});
  const rpmLug = wheelAngularVelToEngineRpm(v20 / PRIORA_PHYSICS.tires.wheelRadiusM, '4');
  const dtLug = createDrivetrainState({running: true, gear: '4', rpm: rpmLug});
  const rLug = stepCoupled(carLug, dtLug, {throttle: 0.9, clutchPedal: 0, keyCranking: false}, {brake: 0, steer: 0, handbrake: false});
  assert.equal(dtLug.telemetry.lugging, true);
  assert.ok(rLug.vibrationIntensity > 0.2, `Expected lugging vibration > 0.2, got ${rLug.vibrationIntensity}`);

  // Smooth cruise: 70 km/h in 4th gear (~2500 RPM)
  const v70 = 70 / 3.6;
  const carSmooth = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2, initialSpeedMps: v70});
  const rpmSmooth = wheelAngularVelToEngineRpm(v70 / PRIORA_PHYSICS.tires.wheelRadiusM, '4');
  const dtSmooth = createDrivetrainState({running: true, gear: '4', rpm: rpmSmooth});
  const rSmooth = stepCoupled(carSmooth, dtSmooth, {throttle: 0.25, clutchPedal: 0, keyCranking: false}, {brake: 0, steer: 0, handbrake: false});
  assert.equal(dtSmooth.telemetry.lugging, false);
  assert.equal(rSmooth.vibrationIntensity, 0, 'Smooth cruising should have zero artificial shake');
});

test('8. Reverse gear engages at standstill and accelerates backward with positive engine RPM', () => {
  const car = createCarChassisState({x: 0, y: 0, z: 0, heading: -Math.PI / 2});
  const dtState = createDrivetrainState({running: true, gear: 'N'});

  const shiftR = attemptGearShift(dtState, 'R', 1.0, 0);
  assert.equal(shiftR.shifted, true);
  assert.equal(dtState.gear, 'R');

  for (let i = 0; i < 240; i++) {
    const clutch = Math.max(0, 1 - i / 50);
    stepCoupled(car, dtState, {throttle: 0.5, clutchPedal: clutch, keyCranking: false}, {brake: 0, steer: 0, handbrake: false});
  }
  assert.equal(dtState.ignition, 'running');
  assert.ok(
    car.telemetry.forwardSpeedMps < -3.0,
    `Expected backward velocity in R, got ${car.telemetry.forwardSpeedMps.toFixed(2)} m/s`,
  );
  assert.ok(dtState.telemetry.rpm > 1200, `Engine RPM should stay positive in R, got ${dtState.telemetry.rpm}`);
});
