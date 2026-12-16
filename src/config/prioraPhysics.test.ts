import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRIORA_PHYSICS,
  interpolateTorqueNm,
  wheelAngularVelToEngineRpm,
  engineRpmToRoadSpeedKmh,
  getRpmShiftHint,
} from './prioraPhysics';

test('Priora config matches real 1.6 16V specifications', () => {
  assert.equal(PRIORA_PHYSICS.chassis.massKg, 1100);
  assert.equal(PRIORA_PHYSICS.chassis.frontWeightRatio, 0.6);
  assert.equal(PRIORA_PHYSICS.chassis.rearWeightRatio, 0.4);
  assert.equal(PRIORA_PHYSICS.chassis.wheelbaseM, 2.49);
  assert.equal(PRIORA_PHYSICS.engine.idleRpm, 800);
  assert.equal(PRIORA_PHYSICS.engine.redlineRpm, 6500);
  assert.equal(PRIORA_PHYSICS.transmission.finalDriveRatio, 3.7);
  assert.equal(PRIORA_PHYSICS.transmission.gears['1'], 3.64);
  assert.equal(PRIORA_PHYSICS.transmission.gears['5'], 0.78);
  assert.ok(Math.abs(PRIORA_PHYSICS.tires.wheelRadiusM - 0.29805) < 1e-4);
});

test('Torque curve peaks at 145 Nm @ 4000 RPM and yields ~98 hp @ 5600 RPM', () => {
  assert.equal(interpolateTorqueNm(4000), 145);
  const t5600 = interpolateTorqueNm(5600);
  const hp5600 = (t5600 * 5600) / 7023; // metric hp = Nm * RPM / 7023
  assert.ok(hp5600 >= 96 && hp5600 <= 101, `Expected ~98 hp, got ${hp5600}`);
});

test('RPM <-> road speed kinematics follow gear ratio and tire radius without speed gates', () => {
  const kmhIn1st = engineRpmToRoadSpeedKmh(4000, '1');
  // 4000 / (3.64 * 3.7) = 296.998 wheel rpm -> 4.950 rev/s * 2*pi*0.29805 = 9.27 m/s = 33.37 km/h
  assert.ok(Math.abs(kmhIn1st - 33.37) < 0.2, `Expected ~33.37 km/h, got ${kmhIn1st}`);

  const kmhIn5th = engineRpmToRoadSpeedKmh(3000, '5');
  // 3000 / (0.78 * 3.7) = 1039.5 wheel rpm -> 116.8 km/h
  assert.ok(Math.abs(kmhIn5th - 116.8) < 0.3, `Expected ~116.8 km/h, got ${kmhIn5th}`);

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
