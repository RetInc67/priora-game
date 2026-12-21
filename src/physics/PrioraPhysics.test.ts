import test from 'node:test';
import assert from 'node:assert/strict';
import type {SurfaceSampler} from '../world/surface';
import {PrioraPhysics} from './PrioraPhysics';

const flatAsphalt: SurfaceSampler = () => ({
  height: 0,
  normal: {x: 0, y: 1, z: 0},
  surfaceType: 'asphalt',
  gripScale: 1,
});

test('1. Mobile controls (0..1 steer, smooth pedals) & deltaTime lag clamping stay stable', () => {
  const sim = new PrioraPhysics({autoShift: true, startRunning: true});
  sim.setMobileControls({
    throttle: 0.7,
    brake: 0,
    handbrake: 0,
    steer: 0.75, // 0..1 normalized -> +0.5 left steer
    steerIs01: true,
  });

  // Simulate huge mobile frame lag spikes (2.5 s) -> must clamp safely with zero explosion
  for (let i = 0; i < 15; i++) {
    const snap = sim.step(2.5, {sampler: flatAsphalt});
    assert.ok(Number.isFinite(snap.position.x));
    assert.ok(Number.isFinite(snap.position.y));
    assert.ok(Number.isFinite(snap.position.z));
    assert.ok(snap.position.y > -0.2 && snap.position.y < 0.5);
  }
  const snap = sim.getSnapshot();
  assert.ok(snap.chassis.steerAngleDeg > 5, `Expected left steer > 5 deg, got ${snap.chassis.steerAngleDeg}`);
});

test('2. Non-ABS emergency braking locks front disc wheels before rear drum wheels', () => {
  const sim = new PrioraPhysics({autoShift: true, startRunning: true, initialGear: '1'});
  // Accelerate up to ~75 km/h first
  sim.setMobileControls({throttle: 1, brake: 0, handbrake: false, steer: 0});
  for (let i = 0; i < 600; i++) {
    sim.step(1 / 60, {sampler: flatAsphalt});
    if (sim.getSnapshot().chassis.speedKmh >= 75) break;
  }
  assert.ok(sim.getSnapshot().chassis.speedKmh >= 70);

  // Slam brake without ABS
  sim.setMobileControls({throttle: 0, brake: 1, handbrake: false, steer: 0});
  let frontLockedFirst = false;
  let rearLockedBeforeFront = false;
  for (let i = 0; i < 180; i++) {
    const snap = sim.step(1 / 120, {sampler: flatAsphalt});
    const fl = snap.chassis.wheelLocked[0] || snap.chassis.wheelLocked[1];
    const rl = snap.chassis.wheelLocked[2] || snap.chassis.wheelLocked[3];
    if (rl && !fl) rearLockedBeforeFront = true;
    if (fl && !rl) {
      frontLockedFirst = true;
      break;
    }
  }
  assert.equal(rearLockedBeforeFront, false, 'Rear drums must not lock before front discs');
  assert.equal(frontLockedFirst, true, 'Front disc brakes should lock first without ABS');
});

test('3. Auto-shift 5MT accelerates 0-100 km/h in ~11.5s and reaches ~183 km/h top speed', () => {
  const sim = new PrioraPhysics({autoShift: true, startRunning: true, initialGear: '1'});
  sim.setMobileControls({throttle: 1, brake: 0, handbrake: false, steer: 0});

  let timeTo100Sec = -1;
  let sawClutchDip = false;
  let maxSpeedKmh = 0;
  let wheelspinOccurred = false;
  let simTime = 0;
  const frameDt = 1 / 60;

  for (let i = 0; i < 60 * 90; i++) {
    const snap = sim.step(frameDt, {sampler: flatAsphalt});
    simTime += frameDt;
    if (snap.shiftingNow) sawClutchDip = true;
    if (snap.chassis.speedKmh < 35 && Math.max(snap.chassis.slipRatio[0], snap.chassis.slipRatio[1]) > 0.08) {
      wheelspinOccurred = true;
    }
    if (timeTo100Sec < 0 && snap.chassis.speedKmh >= 100) {
      timeTo100Sec = simTime;
    }
    if (snap.chassis.speedKmh > maxSpeedKmh) maxSpeedKmh = snap.chassis.speedKmh;
  }

  assert.equal(sawClutchDip, true, 'Auto-shift should execute clutch dip between gears');
  assert.equal(wheelspinOccurred, true, 'Hard 1st gear launch should induce front wheelspin');
  assert.ok(
    timeTo100Sec >= 9.5 && timeTo100Sec <= 13.5,
    `Expected realistic ~11.5s 0-100 km/h, got ${timeTo100Sec.toFixed(2)}s`,
  );
  assert.ok(
    maxSpeedKmh >= 175 && maxSpeedKmh <= 190,
    `Expected realistic ~183 km/h top speed, got ${maxSpeedKmh.toFixed(1)} km/h`,
  );
});

test('4. Lift-off / handbrake in corner kicks rear slip angle; hard launch triggers subtle torque steer', () => {
  const sim = new PrioraPhysics({autoShift: true, startRunning: true, initialGear: '1'});
  sim.setMobileControls({throttle: 1, brake: 0, handbrake: false, steer: 0});
  let maxTorqueSteerDeg = 0;
  for (let i = 0; i < 120; i++) {
    const snap = sim.step(1 / 60, {sampler: flatAsphalt});
    const absSteer = Math.abs(snap.chassis.steerAngleDeg);
    if (absSteer > maxTorqueSteerDeg) maxTorqueSteerDeg = absSteer;
  }
  assert.ok(maxTorqueSteerDeg > 0.01, `Expected subtle torque steer during launch, got ${maxTorqueSteerDeg} deg`);

  // Build speed to ~70 km/h and turn left + lift throttle + pull handbrake -> rear oversteer slip
  for (let i = 0; i < 240; i++) {
    sim.step(1 / 60, {sampler: flatAsphalt});
  }
  sim.setMobileControls({throttle: 0, brake: 0, handbrake: true, steer: 0.7});
  let peakRearSlipDeg = 0;
  for (let i = 0; i < 60; i++) {
    const snap = sim.step(1 / 60, {sampler: flatAsphalt});
    const rearSlip = 0.5 * (Math.abs(snap.chassis.slipAngleDeg[2]) + Math.abs(snap.chassis.slipAngleDeg[3]));
    if (rearSlip > peakRearSlipDeg) peakRearSlipDeg = rearSlip;
  }
  assert.ok(peakRearSlipDeg > 6, `Expected strong rear oversteer slip > 6 deg, got ${peakRearSlipDeg.toFixed(1)}`);
});
