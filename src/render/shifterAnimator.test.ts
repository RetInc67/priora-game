import test from 'node:test';
import assert from 'node:assert/strict';
import {buildHGateSegments, HGateShifterAnimator} from './shifterAnimator';

test('H-gate shifter paths always travel orthogonally through Neutral crossbar', () => {
  // 1 -> 2 passes through (-1, 0) Neutral notch
  const s12 = buildHGateSegments(-1, 1, '2');
  assert.equal(s12.length, 2);
  assert.deepEqual([s12[0].toLane, s12[0].toRow], [-1, 0]);
  assert.deepEqual([s12[1].toLane, s12[1].toRow], [-1, -1]);

  // 2 -> 3 pulls out to (-1, 0), slides to (0, 0), pushes to (0, +1)
  const s23 = buildHGateSegments(-1, -1, '3');
  assert.equal(s23.length, 3);
  assert.deepEqual([s23[0].toLane, s23[0].toRow], [-1, 0]);
  assert.deepEqual([s23[1].toLane, s23[1].toRow], [0, 0]);
  assert.deepEqual([s23[2].toLane, s23[2].toRow], [0, 1]);

  // 4 -> R pulls out to (0, 0), slides to (+1, 0), pulls back to (+1, -1)
  const s4R = buildHGateSegments(0, -1, 'R');
  assert.equal(s4R.length, 3);
  assert.deepEqual([s4R[0].toLane, s4R[0].toRow], [0, 0]);
  assert.deepEqual([s4R[1].toLane, s4R[1].toRow], [1, 0]);
  assert.deepEqual([s4R[2].toLane, s4R[2].toRow], [1, -1]);
});

test('HGateShifterAnimator never teleports diagonally from 1st to 5th', () => {
  const anim = new HGateShifterAnimator('1');
  assert.equal(anim.lane, -1);
  assert.equal(anim.row, 1);

  anim.setTargetGear('5');
  assert.equal(anim.isAnimating(), true);

  let sawNeutralCenter = false;
  for (let i = 0; i < 40; i++) {
    const out = anim.step(0.02);
    // At every instant either moving vertically (lane fixed) or laterally (row ~ 0)
    assert.ok(
      Math.abs(out.row) < 0.01 ||
        Math.abs(out.lane + 1) < 0.01 ||
        Math.abs(out.lane - 1) < 0.01,
      `Diagonal shortcut detected at step ${i}: lane=${out.lane.toFixed(3)}, row=${out.row.toFixed(3)}`,
    );
    if (Math.abs(out.row) < 0.05 && Math.abs(out.lane) < 0.25) sawNeutralCenter = true;
  }

  assert.equal(sawNeutralCenter, true, 'Must slide through Neutral center rail when shifting 1 -> 5');
  assert.equal(anim.isAnimating(), false);
  assert.equal(anim.lane, 1);
  assert.equal(anim.row, 1);
});

test('Shifter direction signs match Priora car frame (+X left, +Y up, +Z forward)', () => {
  const anim = new HGateShifterAnimator('N');
  anim.setTargetGear('1');
  for (let i = 0; i < 30; i++) anim.step(0.02);
  const g1 = anim.step(0.01);
  assert.ok(g1.pitchX > 0.15, '1st gear must pitch forward (+X rotation moves knob +Z)');
  assert.ok(g1.rollZ < -0.1, '1st gear must tilt left (-Z rotation moves knob +X)');

  anim.setTargetGear('R');
  for (let i = 0; i < 40; i++) anim.step(0.02);
  const gR = anim.step(0.01);
  assert.ok(gR.pitchX < -0.15, 'Reverse gear must pull back (-X rotation moves knob -Z)');
  assert.ok(gR.rollZ > 0.1, 'Reverse gear must tilt right (+Z rotation moves knob -X)');
});
