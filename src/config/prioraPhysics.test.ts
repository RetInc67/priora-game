import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRIORA_PHYSICS,
  interpolateTorqueNm,
  wheelAngularVelToEngineRpm,
  engineRpmToRoadSpeedKmh,
  getRpmShiftHint,
} from './prioraPhysics';

test('Priora config matches real 1.6 16V 21127 specifications', () => {
  assert.equal(PRIORA_PHYSICS.chassis.curbMassKg, 1163);
  assert.equal(PRIORA_PHYSICS.chassis.driverMassKg, 80);
  assert.equal(PRIORA_PHYSICS.chassis.massKg, 1243);
  assert.equal(PRIORA_PHYSICS.chassis.frontWeightRatio, 0.6);
  assert.equal(PRIORA_PHYSICS.chassis.rearWeightRatio, 0.4);
  assert.equal(PRIORA_PHYSICS.chassis.wheelbaseM, 2.492);
  assert.equal(PRIORA_PHYSICS.chassis.frontTrackWidthM, 1.41);
  assert.equal(PRIORA_PHYSICS.chassis.rearTrackWidthM, 1.38);
  assert.equal(PRIORA_PHYSICS.engine.idleRpm, 850);
  assert.equal(PRIORA_PHYSICS.engine.redlineRpm, 6200);
  assert.equal(PRIORA_PHYSICS.engine.fuelCutRpm, 6200);
  assert.equal(PRIORA_PHYSICS.transmission.finalDriveRatio, 3.7);
  assert.equal(PRIORA_PHYSICS.transmission.gears['1'], 3.636);
  assert.equal(PRIORA_PHYSICS.transmission.gears['3'], 1.357);
  assert.equal(PRIORA_PHYSICS.transmission.gears['4'], 0.941);
  assert.equal(PRIORA_PHYSICS.transmission.gears['5'], 0.784);
  assert.ok(Math.abs(PRIORA_PHYSICS.tires.wheelRadiusM - 0.289) < 1e-4);
});

test('Torque curve peaks at 148 Nm @ 4000-4200 RPM and yields ~106 hp @ 5800 RPM', () => {
  assert.equal(interpolateTorqueNm(4000), 148);
  assert.equal(interpolateTorqueNm(4200), 148);
  const t5800 = interpolateTorqueNm(5800);
  const hp5800 = (t5800 * 5800) / 7023; // metric hp = Nm * RPM / 7023
  assert.ok(hp5800 >= 104 && hp5800 <= 108, `Expected ~106 hp, got ${hp5800}`);
});

test('RPM <-> road speed kinematics follow gear ratio and tire radius without speed gates', () => {
  const kmhIn1st = engineRpmToRoadSpeedKmh(4000, '1');
  // 4000 / (3.636 * 3.7) = 297.33 wheel rpm -> 4.955 rev/s * 2*pi*0.289 = 8.998 m/s = 32.39 km/h
  assert.ok(Math.abs(kmhIn1st - 32.39) < 0.25, `Expected ~32.39 km/h, got ${kmhIn1st}`);

  const kmhIn5th = engineRpmToRoadSpeedKmh(3000, '5');
  // 3000 / (0.784 * 3.7) = 1034.2 wheel rpm -> 112.7 km/h
  assert.ok(Math.abs(kmhIn5th - 112.7) < 0.3, `Expected ~112.7 km/h, got ${kmhIn5th}`);

  const wheelRad = (kmhIn1st / 3.6) / PRIORA_PHYSICS.tires.wheelRadiusM;
  const backToRpm = wheelAngularVelToEngineRpm(wheelRad, '1');
  assert.ok(Math.abs(backToRpm - 4000) < 0.5);
});

test('Shift advisor depends solely on RPM and gear', () => {
  assert.equal(getRpmShiftHint(3500, '2'), 'UP');
  assert.equal(getRpmShiftHint(3500, '5'), null);
  assert.equal(getRpmShiftHint(1000, '3'), 'DOWN');
  assert.equal(getRpmShiftHint(1000, '1'), null);
  assert.equal(getRpmShiftHint(4000, 'N'), null);
});
