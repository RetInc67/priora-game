import test from 'node:test';
import assert from 'node:assert/strict';
import {
  combineInputSources,
  computeHGateGearFromNorm,
  createGamepadButtonTracker,
  createTouchInputState,
  sampleGamepadList,
  shapeStickSteer,
  stepTouchSteerSelfCenter,
} from './inputManager';

test('shapeStickSteer respects deadzone and left-positive sign', () => {
  assert.equal(shapeStickSteer(0.08), 0);
  assert.equal(shapeStickSteer(-0.11), 0);
  const left = shapeStickSteer(-1);
  const right = shapeStickSteer(1);
  assert.equal(left, 1);
  assert.equal(right, -1);
  assert.ok(shapeStickSteer(-0.5) > 0 && shapeStickSteer(-0.5) < 0.5);
});

test('stepTouchSteerSelfCenter holds when active and returns to 0 faster at speed', () => {
  const s = createTouchInputState();
  s.steerActive = true;
  s.steerValue = 0.8;
  assert.equal(stepTouchSteerSelfCenter(s, 40, 0.1), 0.8);

  s.steerActive = false;
  const slow = createTouchInputState();
  slow.steerValue = 0.8;
  const fast = createTouchInputState();
  fast.steerValue = 0.8;
  stepTouchSteerSelfCenter(slow, 0, 0.1);
  stepTouchSteerSelfCenter(fast, 60, 0.1);
  assert.ok(fast.steerValue < slow.steerValue);
  assert.ok(slow.steerValue < 0.8 && fast.steerValue > 0);
});

test('computeHGateGearFromNorm maps 3x2 + center Neutral H-gate slots accurately', () => {
  assert.equal(computeHGateGearFromNorm(0.15, 0.15), '1');
  assert.equal(computeHGateGearFromNorm(0.15, 0.85), '2');
  assert.equal(computeHGateGearFromNorm(0.5, 0.15), '3');
  assert.equal(computeHGateGearFromNorm(0.5, 0.85), '4');
  assert.equal(computeHGateGearFromNorm(0.85, 0.15), '5');
  assert.equal(computeHGateGearFromNorm(0.85, 0.85), 'R');
  assert.equal(computeHGateGearFromNorm(0.15, 0.5), 'N');
  assert.equal(computeHGateGearFromNorm(0.5, 0.5), 'N');
  assert.equal(computeHGateGearFromNorm(0.85, 0.5), 'N');
});

test('sampleGamepadList emits clean edge triggers and analog triggers', () => {
  const tracker = createGamepadButtonTracker();
  const makePad = (pressedIndices: number[], axes: number[] = [-0.6, 0], rt = 0.75, lt = 0) => ({
    connected: true,
    id: 'Xbox Wireless Controller',
    axes,
    buttons: Array.from({length: 12}, (_, i) => ({
      pressed: pressedIndices.includes(i),
      value: i === 7 ? rt : i === 6 ? lt : pressedIndices.includes(i) ? 1 : 0,
    })),
  });

  const frame1 = sampleGamepadList([makePad([5, 0])], tracker);
  assert.equal(frame1.connected, true);
  assert.equal(frame1.shiftUpEdge, true);
  assert.equal(frame1.handbrake, true);
  assert.equal(frame1.throttle, 0.75);
  assert.ok(frame1.steer > 0);

  // Holding button 5 next frame must not re-fire shiftUpEdge
  const frame2 = sampleGamepadList([makePad([5, 0])], tracker);
  assert.equal(frame2.shiftUpEdge, false);
  assert.equal(frame2.handbrake, true);
});

test('combineInputSources preserves sticky touch clutch while allowing simultaneous gas and steer', () => {
  const touch = createTouchInputState();
  touch.clutchSticky = 0.48; // held at bite point
  touch.throttle = 0.65;
  touch.steerValue = -0.35;
  const tracker = createGamepadButtonTracker();
  const gamepad = sampleGamepadList([], tracker);

  const combined = combineInputSources({
    keyboardSteer: 0,
    keyboardThrottle: 0,
    keyboardBrake: 0,
    keyboardClutchCurrent: 0,
    keyboardHandbrake: false,
    keyboardCranking: false,
    touch,
    gamepad,
    throttleOverride: null,
    clutchOverride: null,
    pendingGearRequest: '1',
  });

  assert.equal(combined.clutchPedal, 0.48);
  assert.equal(combined.throttle, 0.65);
  assert.equal(combined.steer, -0.35);
  assert.equal(combined.gearRequest, '1');
});
