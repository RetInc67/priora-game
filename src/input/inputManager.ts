import type {GearId} from '../config/prioraPhysics';

export interface GamepadSample {
  connected: boolean;
  name: string;
  steer: number; // +1 left, -1 right
  throttle: number; // 0..1
  brake: number; // 0..1
  clutch: number; // 0..1
  handbrake: boolean;
  shiftUpEdge: boolean;
  shiftDownEdge: boolean;
  ignitionEdge: boolean;
  cameraEdge: boolean;
  pauseEdge: boolean;
}

export interface GamepadButtonTracker {
  prevShiftUp: boolean;
  prevShiftDown: boolean;
  prevIgnition: boolean;
  prevCamera: boolean;
  prevPause: boolean;
}

export interface TouchInputState {
  steerActive: boolean;
  steerTarget: number;
  steerResponse: number;
  steerValue: number; // -1..+1 (+1 left, -1 right)
  throttle: number; // 0..1
  brake: number; // 0..1
  /** Sticky clutch pedal (0 = released, 1 = fully pressed) stays where set until changed or released */
  clutchSticky: number;
  handbrakeLatch: boolean;
}

export interface UnifiedInputFrame {
  steer: number; // +1 left, -1 right
  throttle: number; // 0..1
  brake: number; // 0..1
  clutchPedal: number; // 0..1 (0 released, 1 pressed)
  handbrake: boolean;
  keyCranking: boolean;
  gearRequest: GearId | null;
  gamepadConnected: boolean;
  gamepadName: string;
}

/**
 * Alias kept for callers that refer to the unified frame as "UnifiedInputState".
 * (The original file exports `UnifiedInputFrame`; both names are the same type.)
 */
export type UnifiedInputState = UnifiedInputFrame;

export function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function clampSigned(v: number): number {
  return v <= -1 ? -1 : v >= 1 ? 1 : v;
}

/**
 * Applies axial deadzone and smooth non-linear response curve for analog stick steering.
 * Stick left (raw < 0) maps to +steer (Priora left = +X).
 */
export function shapeStickSteer(rawAxisX: number, deadzone = 0.12, exponent = 1.35): number {
  const mag = Math.abs(rawAxisX);
  if (mag <= deadzone) return 0;
  const norm = Math.min(1, (mag - deadzone) / (1 - deadzone));
  const curved = Math.pow(norm, exponent);
  return rawAxisX < 0 ? curved : -curved;
}

/**
 * Self-centers the touch steering wheel smoothly when the user lifts their finger.
 * Higher vehicle speed aligns faster (like real front-axle caster trail).
 */
export function stepTouchSteerSelfCenter(state: TouchInputState, speedKmh: number, dt: number): number {
  if (state.steerActive) return state.steerValue;
  if (Math.abs(state.steerValue) < 1e-3) {
    state.steerValue = 0;
    return 0;
  }
  const speedNorm = Math.min(1, Math.abs(speedKmh) / 60);
  const returnRate = 3.2 + speedNorm * 4.8;
  state.steerValue *= Math.exp(-returnRate * dt);
  if (Math.abs(state.steerValue) < 0.006) state.steerValue = 0;
  return state.steerValue;
}

/**
 * Maps normalized local coordinates (nx, ny in [0..1]) on the 3-column H-gate shifter pad
 * to Priora 5+R gear gates:
 *   Col 0 (left):  1 (top), N (mid), 2 (bottom)
 *   Col 1 (mid):   3 (top), N (mid), 4 (bottom)
 *   Col 2 (right): 5 (top), N (mid), R (bottom)
 */
export function computeHGateGearFromNorm(nx: number, ny: number): GearId {
  const x = clamp01(nx);
  const y = clamp01(ny);

  // Neutral crossbar across the horizontal center band
  if (y >= 0.36 && y <= 0.64) {
    return 'N';
  }
  const top = y < 0.36;
  if (x < 0.34) {
    return top ? '1' : '2';
  }
  if (x <= 0.66) {
    return top ? '3' : '4';
  }
  return top ? '5' : 'R';
}

export function createTouchInputState(): TouchInputState {
  return {
    steerActive: false,
    steerTarget: 0,
    steerResponse: 22,
    steerValue: 0,
    throttle: 0,
    brake: 0,
    clutchSticky: 0,
    handbrakeLatch: false,
  };
}

export function createGamepadButtonTracker(): GamepadButtonTracker {
  return {
    prevShiftUp: false,
    prevShiftDown: false,
    prevIgnition: false,
    prevCamera: false,
    prevPause: false,
  };
}

export interface GamepadLike {
  connected: boolean;
  id?: string;
  axes: ReadonlyArray<number>;
  buttons: ReadonlyArray<{pressed: boolean; value: number}>;
}

/**
 * Reads the primary connected gamepad into normalized Priora driving signals + edge triggers.
 * Supports standard W3C mapping (Xbox / PlayStation / Bluetooth Android & iOS controllers).
 */
const disconnected: GamepadSample = {
  connected: false,
  name: '',
  steer: 0,
  throttle: 0,
  brake: 0,
  clutch: 0,
  handbrake: false,
  shiftUpEdge: false,
  shiftDownEdge: false,
  ignitionEdge: false,
  cameraEdge: false,
  pauseEdge: false,
};

export function sampleGamepadList(
  gamepads: ReadonlyArray<GamepadLike | null | undefined>,
  tracker: GamepadButtonTracker,
): GamepadSample {
  let pad: GamepadLike | null = null;
  for (const g of gamepads) {
    if (g && g.connected) {
      pad = g;
      break;
    }
  }
  if (!pad) {
    tracker.prevShiftUp = false;
    tracker.prevShiftDown = false;
    tracker.prevIgnition = false;
    tracker.prevCamera = false;
    tracker.prevPause = false;
    return disconnected;
  }

  const btn = (idx: number) => pad!.buttons[idx];
  const pressed = (idx: number) => Boolean(btn(idx)?.pressed);
  const val = (idx: number) => clamp01(btn(idx)?.value ?? 0);

  const steer = shapeStickSteer(pad.axes[0] ?? 0);
  const throttle = val(7); // RT
  const brake = val(6); // LT
  const clutch = val(4); // LB
  const handbrake = pressed(0); // A / Cross

  const shiftUpNow = pressed(5) || pressed(1); // RB or B
  const shiftDownNow = pressed(2); // X
  const ignitionNow = pressed(8); // Back / View / Share
  const cameraNow = pressed(3); // Y / Triangle
  const pauseNow = pressed(9); // Start / Options

  const sample: GamepadSample = {
    connected: true,
    name: pad.id || 'Gamepad',
    steer,
    throttle,
    brake,
    clutch,
    handbrake,
    shiftUpEdge: shiftUpNow && !tracker.prevShiftUp,
    shiftDownEdge: shiftDownNow && !tracker.prevShiftDown,
    ignitionEdge: ignitionNow && !tracker.prevIgnition,
    cameraEdge: cameraNow && !tracker.prevCamera,
    pauseEdge: pauseNow && !tracker.prevPause,
  };

  tracker.prevShiftUp = shiftUpNow;
  tracker.prevShiftDown = shiftDownNow;
  tracker.prevIgnition = ignitionNow;
  tracker.prevCamera = cameraNow;
  tracker.prevPause = pauseNow;

  return sample;
}

export interface CombineInputsParams {
  keyboardSteer: number; // -1..+1
  keyboardThrottle: number; // 0..1
  keyboardBrake: number; // 0..1
  keyboardClutchCurrent: number; // 0..1
  keyboardHandbrake: boolean;
  keyboardCranking: boolean;
  touch: TouchInputState;
  gamepad: GamepadSample;
  throttleOverride: number | null;
  clutchOverride: number | null;
  pendingGearRequest: GearId | null;
}

/**
 * Merges Keyboard + Multi-Touch + Gamepad + HUD overrides cleanly without input drop or fighting.
 */
export function combineInputSources(
  p: CombineInputsParams,
  out = {} as UnifiedInputFrame,
): UnifiedInputFrame {
  const steerSum = p.keyboardSteer + p.touch.steerValue + p.gamepad.steer;
  const steer = clampSigned(steerSum);

  const throttle = clamp01(
    Math.max(p.keyboardThrottle, p.touch.throttle, p.gamepad.throttle, p.throttleOverride ?? 0),
  );
  const brake = clamp01(Math.max(p.keyboardBrake, p.touch.brake, p.gamepad.brake));

  const clutchPedal =
    p.clutchOverride !== null
      ? clamp01(p.clutchOverride)
      : clamp01(Math.max(p.keyboardClutchCurrent, p.touch.clutchSticky, p.gamepad.clutch));

  const handbrake = p.keyboardHandbrake || p.touch.handbrakeLatch || p.gamepad.handbrake;

  out.steer = steer;
  out.throttle = throttle;
  out.brake = brake;
  out.clutchPedal = clutchPedal;
  out.handbrake = handbrake;
  out.keyCranking = p.keyboardCranking;
  out.gearRequest = p.pendingGearRequest;
  out.gamepadConnected = p.gamepad.connected;
  out.gamepadName = p.gamepad.name;
  return out;
}

/** Deadzone + gentle curve for finger steering, input and output both in -1..+1. */
export function shapeTouchSteer(raw: number, deadzone = 0.03, exponent = 1.2): number {
  const mag = Math.abs(raw);
  if (mag <= deadzone) return 0;
  const norm = Math.min(1, (mag - deadzone) / (1 - deadzone));
  const curved = Math.pow(norm, exponent);
  return raw < 0 ? -curved : curved;
}

/** Top of each pedal is full travel. End bands allow a thumb to reach both stops. */
export function pedalPosition(y: number, top: number, height: number) {
  return height > 0 ? clamp01((0.93 - (y - top) / height) / 0.86) : 0;
}
