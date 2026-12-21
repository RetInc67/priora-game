import type {GearId} from '../config/prioraPhysics';

export type TouchSteerMode = 'wheel' | 'buttons';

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
  steerValue: number; // -1..+1 (+1 left, -1 right)
  /**
   * Фактический угол передних колёс, нормированный в -1..+1 (+1 left). Пишет игровой цикл, читает виджет руля,
   * чтобы руль на экране показывал то, что реально делают колёса, а не сырой ввод пальца.
   */
  steerVisual?: number;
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
export function stepTouchSteerSelfCenter(
  state: TouchInputState,
  speedKmh: number,
  dt: number,
): number {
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
    steerValue: 0,
    steerVisual: 0,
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
    return {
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
export function combineInputSources(p: CombineInputsParams): UnifiedInputFrame {
  const steerSum = p.keyboardSteer + p.touch.steerValue + p.gamepad.steer;
  const steer = clampSigned(steerSum);

  const throttle = clamp01(
    Math.max(
      p.keyboardThrottle,
      p.touch.throttle,
      p.gamepad.throttle,
      p.throttleOverride ?? 0,
    ),
  );
  const brake = clamp01(Math.max(p.keyboardBrake, p.touch.brake, p.gamepad.brake));

  const clutchPedal =
    p.clutchOverride !== null
      ? clamp01(p.clutchOverride)
      : clamp01(Math.max(p.keyboardClutchCurrent, p.touch.clutchSticky, p.gamepad.clutch));

  const handbrake = p.keyboardHandbrake || p.touch.handbrakeLatch || p.gamepad.handbrake;

  return {
    steer,
    throttle,
    brake,
    clutchPedal,
    handbrake,
    keyCranking: p.keyboardCranking,
    gearRequest: p.pendingGearRequest,
    gamepadConnected: p.gamepad.connected,
    gamepadName: p.gamepad.name,
  };
}

/* ========================================================================== */
/*  Shared helpers                                                            */
/* ========================================================================== */

function approach(current: number, target: number, rate: number, dt: number): number {
  const step = rate * dt;
  return current < target ? Math.min(target, current + step) : Math.max(target, current - step);
}

function clampDt(dt: number): number {
  return !(dt > 0) ? 0 : dt > 0.1 ? 0.1 : dt;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

/* ========================================================================== */
/*  KEYBOARD                                                                  */
/* ========================================================================== */

export type KeyAction =
  | 'throttle'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'handbrake'
  | 'clutch'
  | 'camera'
  | 'crank';

/**
 * Physical key codes (KeyboardEvent.code), so the layout is identical on any language layout
 * and Shift+Digit still reports "DigitN" (gear selection works while the clutch key is held).
 */
export const KEY_BINDINGS: Readonly<Record<KeyAction, readonly string[]>> = {
  throttle: ['KeyW'],
  brake: ['KeyS'],
  steerLeft: ['KeyA'],
  steerRight: ['KeyD'],
  handbrake: ['Space'],
  clutch: ['ShiftLeft', 'ShiftRight'],
  camera: ['KeyV'],
  // Starter (held). Not part of the requested layout; kept on a free key. Change here if needed.
  crank: ['KeyE'],
};

export const GEAR_KEY_BINDINGS: ReadonlyArray<readonly [GearId, readonly string[]]> = [
  ['1', ['Digit1', 'Numpad1']],
  ['2', ['Digit2', 'Numpad2']],
  ['3', ['Digit3', 'Numpad3']],
  ['4', ['Digit4', 'Numpad4']],
  ['5', ['Digit5', 'Numpad5']],
  ['R', ['KeyR']],
  ['N', ['KeyN']],
];

const ACTION_BY_CODE = new Map<string, KeyAction>();
const GEAR_BY_CODE = new Map<string, GearId>();

/** Returns human-readable descriptions of every physical key bound to more than one function. */
export function findKeyBindingConflicts(): string[] {
  const owner = new Map<string, string>();
  const conflicts: string[] = [];
  const claim = (code: string, name: string) => {
    const prev = owner.get(code);
    if (prev !== undefined && prev !== name) conflicts.push(`${code}: ${prev} <-> ${name}`);
    else owner.set(code, name);
  };
  for (const action of Object.keys(KEY_BINDINGS) as KeyAction[]) {
    for (const code of KEY_BINDINGS[action]) claim(code, action);
  }
  for (const [gear, codes] of GEAR_KEY_BINDINGS) {
    for (const code of codes) claim(code, `gear ${gear}`);
  }
  return conflicts;
}

(function buildKeyLookups() {
  for (const action of Object.keys(KEY_BINDINGS) as KeyAction[]) {
    for (const code of KEY_BINDINGS[action]) ACTION_BY_CODE.set(code, action);
  }
  for (const [gear, codes] of GEAR_KEY_BINDINGS) {
    for (const code of codes) GEAR_BY_CODE.set(code, gear);
  }
  const conflicts = findKeyBindingConflicts();
  if (conflicts.length > 0 && typeof console !== 'undefined') {
    console.warn('[inputManager] key binding conflicts:', conflicts);
  }
})();

/** Response rates in units/second for analog emulation of keyboard pedals and steering. */
const KB_RATE = {
  throttleUp: 4.5,
  throttleDown: 9,
  brakeUp: 7,
  brakeDown: 12,
  clutchDown: 9, // pressing the pedal
  clutchUp: 5, // releasing the pedal (gentler, avoids drivetrain jerk)
  steerIn: 3.4,
  steerCenter: 5.5,
  steerReverse: 8,
} as const;

export class KeyboardInput {
  private readonly held = new Set<string>();
  private pendingGear: GearId | null = null;
  private cameraPending = false;

  private throttle = 0;
  private brake = 0;
  private steer = 0; // +1 left, -1 right (same convention as the rest of the file)
  private clutch = 0;

  private win: Window | null = null;
  private doc: Document | null = null;

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (isEditableTarget(e.target)) return;

    // Cmd on macOS swallows the keyup of every other key: drop all state when it is pressed.
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') {
      this.reset();
      return;
    }
    // Leave browser/OS shortcuts (Ctrl+R, Alt+Tab, Cmd+W ...) alone.
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const action = ACTION_BY_CODE.get(e.code);
    const gear = GEAR_BY_CODE.get(e.code);
    if (action === undefined && gear === undefined) return;

    e.preventDefault(); // Space/arrows would scroll, digits could trigger browser actions
    // Auto-repeat and keys already registered never re-trigger anything. This is also what makes
    // holding V toggle the camera exactly once. After a focus-loss reset a still-held key stays
    // inactive until it is physically pressed again (safe: no surprise throttle on refocus).
    if (e.repeat || this.held.has(e.code)) return;
    this.held.add(e.code);

    if (action === 'camera') this.cameraPending = true;
    if (gear !== undefined) this.pendingGear = gear;
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (ACTION_BY_CODE.has(e.code) || GEAR_BY_CODE.has(e.code)) {
      if (!isEditableTarget(e.target)) e.preventDefault(); // stops Space "clicking" a focused button
    }
    // Always release, regardless of modifiers or focus target, so nothing can get stuck.
    this.held.delete(e.code);
  };

  private readonly onBlur = (): void => this.reset();

  private readonly onVisibility = (): void => {
    if (this.doc && this.doc.visibilityState !== 'visible') this.reset();
  };

  attach(win: Window = window, doc: Document = document): void {
    this.detach();
    this.win = win;
    this.doc = doc;
    win.addEventListener('keydown', this.onKeyDown);
    win.addEventListener('keyup', this.onKeyUp);
    win.addEventListener('blur', this.onBlur);
    win.addEventListener('pagehide', this.onBlur);
    doc.addEventListener('visibilitychange', this.onVisibility);
  }

  detach(): void {
    if (this.win) {
      this.win.removeEventListener('keydown', this.onKeyDown);
      this.win.removeEventListener('keyup', this.onKeyUp);
      this.win.removeEventListener('blur', this.onBlur);
      this.win.removeEventListener('pagehide', this.onBlur);
    }
    if (this.doc) this.doc.removeEventListener('visibilitychange', this.onVisibility);
    this.win = null;
    this.doc = null;
    this.reset();
  }

  /** Releases every key and zeroes the analog pedals immediately (focus loss, tab switch, detach). */
  reset(): void {
    this.held.clear();
    this.pendingGear = null;
    this.cameraPending = false;
    this.throttle = 0;
    this.brake = 0;
    this.steer = 0;
    this.clutch = 0;
  }

  private down(action: KeyAction): boolean {
    for (const code of KEY_BINDINGS[action]) if (this.held.has(code)) return true;
    return false;
  }

  /** Advance analog emulation. Call once per frame. */
  update(dt: number, speedKmh = 0): void {
    const d = clampDt(dt);
    if (d === 0) return;

    const thrTarget = this.down('throttle') ? 1 : 0;
    this.throttle = approach(
      this.throttle,
      thrTarget,
      thrTarget > this.throttle ? KB_RATE.throttleUp : KB_RATE.throttleDown,
      d,
    );

    const brkTarget = this.down('brake') ? 1 : 0;
    this.brake = approach(
      this.brake,
      brkTarget,
      brkTarget > this.brake ? KB_RATE.brakeUp : KB_RATE.brakeDown,
      d,
    );

    const clTarget = this.down('clutch') ? 1 : 0;
    this.clutch = approach(
      this.clutch,
      clTarget,
      clTarget > this.clutch ? KB_RATE.clutchDown : KB_RATE.clutchUp,
      d,
    );

    // A and D together cancel out.
    const steerTarget = (this.down('steerLeft') ? 1 : 0) - (this.down('steerRight') ? 1 : 0);
    let rate: number;
    if (steerTarget === 0) rate = KB_RATE.steerCenter;
    else if (Math.sign(this.steer) === -steerTarget) rate = KB_RATE.steerReverse;
    else rate = KB_RATE.steerIn * (1 - 0.45 * Math.min(1, Math.abs(speedKmh) / 120));
    this.steer = approach(this.steer, steerTarget, rate, d);
  }

  get steerValue(): number {
    return this.steer;
  }
  get throttleValue(): number {
    return this.throttle;
  }
  get brakeValue(): number {
    return this.brake;
  }
  get clutchValue(): number {
    return this.clutch;
  }
  get handbrake(): boolean {
    return this.down('handbrake');
  }
  get cranking(): boolean {
    return this.down('crank');
  }

  /** True once per V press (never while it is merely held). */
  consumeCameraToggle(): boolean {
    const v = this.cameraPending;
    this.cameraPending = false;
    return v;
  }

  /** Last gear key pressed since the previous call, or null. */
  consumeGearRequest(): GearId | null {
    const g = this.pendingGear;
    this.pendingGear = null;
    return g;
  }

  /** Keyboard half of CombineInputsParams. */
  toCombineParams(): Pick<
    CombineInputsParams,
    | 'keyboardSteer'
    | 'keyboardThrottle'
    | 'keyboardBrake'
    | 'keyboardClutchCurrent'
    | 'keyboardHandbrake'
    | 'keyboardCranking'
  > {
    return {
      keyboardSteer: this.steer,
      keyboardThrottle: this.throttle,
      keyboardBrake: this.brake,
      keyboardClutchCurrent: this.clutch,
      keyboardHandbrake: this.handbrake,
      keyboardCranking: this.cranking,
    };
  }
}

/* ========================================================================== */
/*  MOUSE (free look + Pointer Lock)                                          */
/* ========================================================================== */

export interface MouseLookOptions {
  /** Radians per pixel. */
  sensitivity?: number;
  invertY?: boolean;
  /** Request Pointer Lock on mouse click instead of using click-and-drag look. */
  lockOnClick?: boolean;
}

export interface MouseLookDelta {
  /** Positive = mouse moved right. Radians. */
  yaw: number;
  /** Positive = mouse moved down (negated when invertY). Radians. */
  pitch: number;
}

/** Chromium occasionally reports huge movementX/Y spikes right after lock/unlock; drop them. */
const MOUSE_SPIKE_PX = 300;

export class MouseLookInput {
  private el: HTMLElement | null = null;
  private doc: Document | null = null;
  private win: Window | null = null;

  private sensitivity: number;
  private invertY: boolean;
  private lockOnClick: boolean;

  private dragPointerId: number | null = null;
  private lastX = 0;
  private lastY = 0;
  private lockedFlag = false;
  private yawAcc = 0;
  private pitchAcc = 0;

  constructor(opts: MouseLookOptions = {}) {
    this.sensitivity = opts.sensitivity ?? 0.0025;
    this.invertY = opts.invertY ?? false;
    this.lockOnClick = opts.lockOnClick ?? false;
  }

  setOptions(opts: MouseLookOptions): void {
    if (opts.sensitivity !== undefined) this.sensitivity = opts.sensitivity;
    if (opts.invertY !== undefined) this.invertY = opts.invertY;
    if (opts.lockOnClick !== undefined) this.lockOnClick = opts.lockOnClick;
  }

  get locked(): boolean {
    return this.lockedFlag;
  }
  get dragging(): boolean {
    return this.dragPointerId !== null;
  }
  get looking(): boolean {
    return this.lockedFlag || this.dragPointerId !== null;
  }

  private accumulate(dx: number, dy: number): void {
    if (Math.abs(dx) > MOUSE_SPIKE_PX || Math.abs(dy) > MOUSE_SPIKE_PX) return;
    this.yawAcc += dx * this.sensitivity;
    this.pitchAcc += (this.invertY ? -dy : dy) * this.sensitivity;
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return; // touch is handled by TouchControlBinder
    if (e.button !== 0 && e.button !== 2) return;
    if (this.lockOnClick) {
      if (!this.lockedFlag) void this.requestPointerLock();
      return;
    }
    if (this.dragPointerId !== null) return;
    this.dragPointerId = e.pointerId;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    try {
      this.el?.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already gone */
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    if (this.lockedFlag) {
      this.accumulate(e.movementX, e.movementY);
      return;
    }
    if (this.dragPointerId === null || e.pointerId !== this.dragPointerId) return;
    this.accumulate(e.clientX - this.lastX, e.clientY - this.lastY);
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private readonly onPointerEnd = (e: PointerEvent): void => {
    if (e.pointerId === this.dragPointerId) this.endDrag();
  };

  private readonly onContextMenu = (e: Event): void => {
    // Right-button drag look must not pop up the browser menu.
    e.preventDefault();
  };

  private readonly onLockChange = (): void => {
    this.lockedFlag = !!this.doc && this.doc.pointerLockElement === this.el;
    this.endDrag();
    this.yawAcc = 0; // discard the jump that can accompany lock transitions
    this.pitchAcc = 0;
  };

  private readonly onLockError = (): void => {
    this.lockedFlag = false;
  };

  private readonly onFocusLoss = (): void => {
    this.endDrag();
    this.yawAcc = 0;
    this.pitchAcc = 0;
  };

  private readonly onVisibility = (): void => {
    if (this.doc && this.doc.visibilityState !== 'visible') {
      this.onFocusLoss();
      if (this.lockedFlag) this.exitPointerLock();
    }
  };

  private endDrag(): void {
    const id = this.dragPointerId;
    this.dragPointerId = null;
    if (id !== null) {
      try {
        if (this.el?.hasPointerCapture(id)) this.el.releasePointerCapture(id);
      } catch {
        /* already released */
      }
    }
  }

  attach(el: HTMLElement, win: Window = window, doc: Document = document): void {
    this.detach();
    this.el = el;
    this.win = win;
    this.doc = doc;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerup', this.onPointerEnd);
    el.addEventListener('pointercancel', this.onPointerEnd);
    el.addEventListener('lostpointercapture', this.onPointerEnd);
    el.addEventListener('contextmenu', this.onContextMenu);
    doc.addEventListener('pointerlockchange', this.onLockChange);
    doc.addEventListener('pointerlockerror', this.onLockError);
    doc.addEventListener('visibilitychange', this.onVisibility);
    win.addEventListener('blur', this.onFocusLoss);
    win.addEventListener('pagehide', this.onFocusLoss);
  }

  detach(): void {
    if (this.lockedFlag) this.exitPointerLock();
    this.endDrag();
    if (this.el) {
      this.el.removeEventListener('pointerdown', this.onPointerDown);
      this.el.removeEventListener('pointermove', this.onPointerMove);
      this.el.removeEventListener('pointerup', this.onPointerEnd);
      this.el.removeEventListener('pointercancel', this.onPointerEnd);
      this.el.removeEventListener('lostpointercapture', this.onPointerEnd);
      this.el.removeEventListener('contextmenu', this.onContextMenu);
    }
    if (this.doc) {
      this.doc.removeEventListener('pointerlockchange', this.onLockChange);
      this.doc.removeEventListener('pointerlockerror', this.onLockError);
      this.doc.removeEventListener('visibilitychange', this.onVisibility);
    }
    if (this.win) {
      this.win.removeEventListener('blur', this.onFocusLoss);
      this.win.removeEventListener('pagehide', this.onFocusLoss);
    }
    this.el = null;
    this.doc = null;
    this.win = null;
    this.lockedFlag = false;
    this.yawAcc = 0;
    this.pitchAcc = 0;
  }

  /** Must be called from a user gesture (click / key). Resolves true if the browser accepted it. */
  async requestPointerLock(): Promise<boolean> {
    const el = this.el;
    if (!el || typeof el.requestPointerLock !== 'function') return false;
    if (this.lockedFlag) return true;
    type LockFn = (o?: {unadjustedMovement?: boolean}) => Promise<void> | void;
    const lock = el.requestPointerLock.bind(el) as unknown as LockFn;
    try {
      // Raw (unaccelerated) movement where supported; falls back below if the option is rejected.
      const r = lock({unadjustedMovement: true});
      if (r && typeof (r as Promise<void>).then === 'function') await r;
      return true;
    } catch {
      try {
        const r2 = lock();
        if (r2 && typeof (r2 as Promise<void>).then === 'function') await r2;
        return true;
      } catch {
        return false;
      }
    }
  }

  exitPointerLock(): void {
    if (this.doc && this.doc.pointerLockElement && typeof this.doc.exitPointerLock === 'function') {
      this.doc.exitPointerLock();
    }
  }

  /** Accumulated look rotation since the last call (radians); resets the accumulator. */
  consumeDelta(): MouseLookDelta {
    const out = {yaw: this.yawAcc, pitch: this.pitchAcc};
    this.yawAcc = 0;
    this.pitchAcc = 0;
    return out;
  }

  reset(): void {
    this.onFocusLoss();
  }
}

/* ========================================================================== */
/*  TOUCH (multitouch, per-control pointer ownership)                         */
/* ========================================================================== */

export type TouchControlRole =
  | 'steerWheel' // horizontal drag, centre of the element = straight
  | 'steerLeft' // hold-button steering
  | 'steerRight'
  | 'throttle' // vertical analog slider
  | 'brake' // vertical analog slider
  | 'clutch' // vertical analog slider, position is LATCHED on release; double-tap releases
  | 'handbrake' // tap toggles the latch
  | 'shifter'; // H-gate pad

export interface TouchControlOptions {
  /** For throttle/brake/clutch: which edge of the element is 100%. Default 'top'. */
  fullAt?: 'top' | 'bottom';
}

export interface TouchBinderOptions {
  onGearRequest?: (gear: GearId) => void;
  /** Smoothing of the steering wheel, 1/s. Higher = snappier. Default 22. */
  wheelResponse?: number;
  /** Smoothing of left/right steering buttons, 1/s. Default 5. */
  buttonResponse?: number;
}

interface ActiveTouch {
  /** End the interaction without committing taps (cancel / focus loss). */
  cancel(): void;
}

const CLUTCH_DOUBLE_TAP_MS = 320;
const CLUTCH_TAP_MOVE_PX = 10;

/** Deadzone + gentle curve for finger steering, input and output both in -1..+1. */
export function shapeTouchSteer(raw: number, deadzone = 0.03, exponent = 1.2): number {
  const mag = Math.abs(raw);
  if (mag <= deadzone) return 0;
  const norm = Math.min(1, (mag - deadzone) / (1 - deadzone));
  const curved = Math.pow(norm, exponent);
  return raw < 0 ? -curved : curved;
}

/**
 * Wires DOM elements to a TouchInputState. Every control owns exactly the pointer that touched it
 * first; extra fingers on the same control are ignored and a finger leaving/ending never affects
 * the others, so throttle + steering + clutch can be used simultaneously.
 */
export class TouchControlBinder {
  private readonly active = new Map<number, ActiveTouch>();
  private readonly unbinders = new Set<() => void>();

  private wheelTarget: number | null = null;
  private steerLeftHeld = false;
  private steerRightHeld = false;
  private steerRaf = 0;
  private steerLast = 0;

  private lastClutchTapAt = 0;

  private win: Window | null = null;
  private doc: Document | null = null;

  private readonly wheelResponse: number;
  private readonly buttonResponse: number;

  constructor(
    private readonly state: TouchInputState,
    private readonly opts: TouchBinderOptions = {},
  ) {
    this.wheelResponse = opts.wheelResponse ?? 22;
    this.buttonResponse = opts.buttonResponse ?? 5;
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.win = window;
      this.doc = document;
      window.addEventListener('blur', this.onFocusLoss);
      window.addEventListener('pagehide', this.onFocusLoss);
      document.addEventListener('visibilitychange', this.onVisibility);
    }
  }

  private readonly onFocusLoss = (): void => this.releaseTransient();

  private readonly onVisibility = (): void => {
    if (this.doc && this.doc.visibilityState !== 'visible') this.releaseTransient();
  };

  /**
   * Cancels every held finger: throttle, brake and steering drop to zero.
   * Latched controls (clutch position, handbrake) intentionally keep their state.
   */
  releaseTransient(): void {
    for (const t of Array.from(this.active.values())) t.cancel();
    this.active.clear();
    this.wheelTarget = null;
    this.steerLeftHeld = false;
    this.steerRightHeld = false;
    this.state.throttle = 0;
    this.state.brake = 0;
    this.refreshSteer();
  }

  /** Also clears the latched clutch and handbrake (e.g. when the car is reset). */
  resetAll(): void {
    this.releaseTransient();
    this.state.clutchSticky = 0;
    this.state.handbrakeLatch = false;
    this.state.steerValue = 0;
    this.state.steerActive = false;
  }

  dispose(): void {
    for (const unbind of Array.from(this.unbinders)) unbind();
    this.releaseTransient();
    if (this.win) {
      this.win.removeEventListener('blur', this.onFocusLoss);
      this.win.removeEventListener('pagehide', this.onFocusLoss);
    }
    if (this.doc) this.doc.removeEventListener('visibilitychange', this.onVisibility);
    this.win = null;
    this.doc = null;
    if (this.steerRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.steerRaf);
    this.steerRaf = 0;
  }

  /** Binds an element to a control role. Returns an unbind function. */
  bind(el: HTMLElement, role: TouchControlRole, options: TouchControlOptions = {}): () => void {
    const fullAtTop = (options.fullAt ?? 'top') === 'top';
    el.style.touchAction = 'none';
    el.style.userSelect = 'none';
    (el.style as CSSStyleDeclaration & {webkitUserSelect?: string}).webkitUserSelect = 'none';

    let activeId: number | null = null;
    let downY = 0;
    let movedFar = false;
    let lastGear: GearId | null = null;

    const pedalValue = (e: PointerEvent): number => {
      const r = el.getBoundingClientRect();
      if (r.height <= 0) return 0;
      const ny = (e.clientY - r.top) / r.height;
      const v = clamp01(fullAtTop ? 1 - ny : ny);
      return v < 0.02 ? 0 : v > 0.98 ? 1 : v;
    };

    const wheelValue = (e: PointerEvent): number => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0) return 0;
      const nx = (e.clientX - r.left) / r.width;
      return shapeTouchSteer(clampSigned((0.5 - nx) * 2)); // left of centre => +steer
    };

    const apply = (e: PointerEvent, isDown: boolean): void => {
      switch (role) {
        case 'throttle':
          this.state.throttle = pedalValue(e);
          break;
        case 'brake':
          this.state.brake = pedalValue(e);
          break;
        case 'clutch': {
          this.state.clutchSticky = pedalValue(e);
          if (isDown) {
            downY = e.clientY;
            movedFar = false;
          } else if (Math.abs(e.clientY - downY) > CLUTCH_TAP_MOVE_PX) {
            movedFar = true;
          }
          break;
        }
        case 'steerWheel':
          this.wheelTarget = wheelValue(e);
          this.refreshSteer();
          break;
        case 'steerLeft':
          this.steerLeftHeld = true;
          this.refreshSteer();
          break;
        case 'steerRight':
          this.steerRightHeld = true;
          this.refreshSteer();
          break;
        case 'shifter': {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) break;
          const gear = computeHGateGearFromNorm(
            (e.clientX - r.left) / r.width,
            (e.clientY - r.top) / r.height,
          );
          if (gear !== lastGear) {
            lastGear = gear;
            this.opts.onGearRequest?.(gear);
          }
          break;
        }
        case 'handbrake':
          break; // toggled on release
      }
    };

    const finish = (e: PointerEvent | null, commit: boolean): void => {
      const id = activeId;
      if (id === null) return;
      activeId = null;
      this.active.delete(id);
      try {
        if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
      } catch {
        /* already released */
      }

      switch (role) {
        case 'throttle':
          this.state.throttle = 0;
          break;
        case 'brake':
          this.state.brake = 0;
          break;
        case 'clutch': {
          // Position stays latched. A quick double tap (no drag) lets the pedal up.
          if (commit && e && !movedFar) {
            const now = e.timeStamp;
            if (now - this.lastClutchTapAt < CLUTCH_DOUBLE_TAP_MS) {
              this.state.clutchSticky = 0;
              this.lastClutchTapAt = 0;
            } else {
              this.lastClutchTapAt = now;
            }
          } else {
            this.lastClutchTapAt = 0;
          }
          break;
        }
        case 'steerWheel':
          this.wheelTarget = null;
          this.refreshSteer();
          break;
        case 'steerLeft':
          this.steerLeftHeld = false;
          this.refreshSteer();
          break;
        case 'steerRight':
          this.steerRightHeld = false;
          this.refreshSteer();
          break;
        case 'handbrake':
          if (commit) this.state.handbrakeLatch = !this.state.handbrakeLatch;
          break;
        case 'shifter':
          lastGear = null;
          break;
      }
    };

    const onDown = (e: PointerEvent): void => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (activeId !== null) return; // a second finger on the same control must not disturb the first
      e.preventDefault();
      activeId = e.pointerId;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already gone */
      }
      this.active.set(e.pointerId, {cancel: () => finish(null, false)});
      apply(e, true);
    };
    const onMove = (e: PointerEvent): void => {
      if (e.pointerId !== activeId) return;
      apply(e, false);
    };
    const onUp = (e: PointerEvent): void => {
      if (e.pointerId !== activeId) return;
      finish(e, true);
    };
    const onCancel = (e: PointerEvent): void => {
      if (e.pointerId !== activeId) return;
      finish(e, false);
    };
    const onContext = (e: Event): void => e.preventDefault(); // long-press menu on touch

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    el.addEventListener('lostpointercapture', onCancel);
    el.addEventListener('contextmenu', onContext);

    const unbind = (): void => {
      if (activeId !== null) finish(null, false);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
      el.removeEventListener('lostpointercapture', onCancel);
      el.removeEventListener('contextmenu', onContext);
      this.unbinders.delete(unbind);
    };
    this.unbinders.add(unbind);
    return unbind;
  }

  /** Recomputes steerActive and runs the easing loop only while a steering finger is down. */
  private refreshSteer(): void {
    const anyActive = this.wheelTarget !== null || this.steerLeftHeld || this.steerRightHeld;
    this.state.steerActive = anyActive;
    if (anyActive && !this.steerRaf && typeof requestAnimationFrame === 'function') {
      this.steerLast = typeof performance !== 'undefined' ? performance.now() : 0;
      this.steerRaf = requestAnimationFrame(this.steerTick);
    }
  }

  private readonly steerTick = (now: number): void => {
    this.steerRaf = 0;
    const dt = clampDt((now - this.steerLast) / 1000);
    this.steerLast = now;

    let target: number;
    let rate: number;
    if (this.wheelTarget !== null) {
      target = this.wheelTarget;
      rate = this.wheelResponse;
    } else if (this.steerLeftHeld || this.steerRightHeld) {
      target = (this.steerLeftHeld ? 1 : 0) - (this.steerRightHeld ? 1 : 0);
      rate = target === 0 ? this.buttonResponse * 1.6 : this.buttonResponse;
    } else {
      return; // released: stepTouchSteerSelfCenter takes over from here
    }

    const cur = this.state.steerValue;
    const next = cur + (target - cur) * (1 - Math.exp(-rate * dt));
    this.state.steerValue = Math.abs(target - next) < 0.001 ? target : next;
    this.steerRaf = requestAnimationFrame(this.steerTick);
  };
}

/* ========================================================================== */
/*  Optional facade                                                           */
/* ========================================================================== */

export interface InputManagerAttachTargets {
  window?: Window;
  document?: Document;
  /** Element that receives mouse look (usually the renderer canvas). */
  canvas?: HTMLElement;
}

export interface BuildFrameOptions {
  throttleOverride?: number | null;
  clutchOverride?: number | null;
}

/**
 * Convenience wrapper that owns keyboard + mouse + touch + gamepad and produces the same
 * UnifiedInputFrame as combineInputSources(). Usage is optional; every piece above can be used
 * on its own. Per frame:  manager.update(dt, speedKmh);  const frame = manager.buildFrame();
 */
export class InputManager {
  readonly keyboard = new KeyboardInput();
  readonly mouse: MouseLookInput;
  readonly touch: TouchInputState = createTouchInputState();
  readonly touchControls: TouchControlBinder;

  private readonly gamepadTracker = createGamepadButtonTracker();
  private touchGear: GearId | null = null;
  private cameraToggle = false;
  private pauseEdge = false;
  private lastGamepad: GamepadSample | null = null;

  constructor(mouseOptions: MouseLookOptions = {}, touchOptions: TouchBinderOptions = {}) {
    this.mouse = new MouseLookInput(mouseOptions);
    this.touchControls = new TouchControlBinder(this.touch, {
      ...touchOptions,
      onGearRequest: (g) => {
        this.touchGear = g;
        touchOptions.onGearRequest?.(g);
      },
    });
  }

  attach(targets: InputManagerAttachTargets = {}): void {
    const win = targets.window ?? window;
    const doc = targets.document ?? document;
    this.keyboard.attach(win, doc);
    if (targets.canvas) this.mouse.attach(targets.canvas, win, doc);
  }

  detach(): void {
    this.keyboard.detach();
    this.mouse.detach();
    this.touchControls.dispose();
  }

  /** Per-frame analog update (keyboard ramps, touch steering self-centering). */
  update(dt: number, speedKmh = 0): void {
    const d = clampDt(dt);
    this.keyboard.update(d, speedKmh);
    stepTouchSteerSelfCenter(this.touch, speedKmh, d);
  }

  buildFrame(opts: BuildFrameOptions = {}): UnifiedInputFrame {
    const pads =
      typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
        ? navigator.getGamepads()
        : [];
    const gamepad = sampleGamepadList(pads, this.gamepadTracker);
    this.lastGamepad = gamepad;
    if (gamepad.cameraEdge) this.cameraToggle = true;
    if (gamepad.pauseEdge) this.pauseEdge = true;

    const gear = this.keyboard.consumeGearRequest() ?? this.touchGear;
    this.touchGear = null;

    return combineInputSources({
      ...this.keyboard.toCombineParams(),
      touch: this.touch,
      gamepad,
      throttleOverride: opts.throttleOverride ?? null,
      clutchOverride: opts.clutchOverride ?? null,
      pendingGearRequest: gear,
    });
  }

  /** Last sampled gamepad (for shift-up/down and ignition edges, which are not in the frame). */
  get gamepad(): GamepadSample | null {
    return this.lastGamepad;
  }

  /** One-shot: V key or gamepad camera button. Never repeats while a key is held. */
  consumeCameraToggle(): boolean {
    const v = this.keyboard.consumeCameraToggle() || this.cameraToggle;
    this.cameraToggle = false;
    return v;
  }

  consumePauseEdge(): boolean {
    const v = this.pauseEdge;
    this.pauseEdge = false;
    return v;
  }

  /** Full reset of all held input (keyboard, mouse, held fingers). Latched touch controls stay. */
  releaseAll(): void {
    this.keyboard.reset();
    this.mouse.reset();
    this.touchControls.releaseTransient();
    this.touchGear = null;
    this.cameraToggle = false;
  }
}
