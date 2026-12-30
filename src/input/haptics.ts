import type {CarPhysicsTelemetry} from '../physics/carChassis';

const tones = {
  tap: [9],
  shiftOk: [17, 13, 9],
  shiftGrind: [34, 20, 36],
  stall: [72, 40, 44],
  crankCatch: [25, 28, 12, 24, 10],
  launch: [16, 18, 30],
  slip: [9, 20, 9, 20, 10],
  bump: [14, 19, 7],
};
type Cue = keyof typeof tones;
interface NativeHaptics {
  vibrate(patternJson: string, amplitude: number): boolean | void;
  cancel?(): void;
}
declare global {
  interface Window {
    AndroidHaptics?: NativeHaptics;
  }
}
export function playPattern(pattern: number[], amplitude: number): boolean {
  // Native first if supplied by the host. Android can control amplitude,
  // while a web vibration can only change its duty cycle and duration.
  try {
    const bridge = window.AndroidHaptics;
    if (typeof bridge?.vibrate === 'function' && bridge.vibrate(JSON.stringify(pattern), amplitude) !== false)
      return true;
  } catch {}
  try {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function' &&
      navigator.vibrate(pattern)
    );
  } catch {
    return false;
  }
}

export class HapticManager {
  private enabled = true;
  private impactUntil = 0;
  private bumpUntil = 0;
  private slipUntil = 0;
  private launchReady = true;
  private previousImpact = 0;
  private readonly pulse = [0, 0, 0];
  constructor(
    private readonly play = playPattern,
    private readonly now = () => performance.now(),
  ) {}
  setEnabled(on: boolean) {
    if (!on && this.enabled) this.stop();
    this.enabled = on;
  }
  stop() {
    this.impactUntil = this.bumpUntil = this.slipUntil = this.previousImpact = 0;
    this.launchReady = true;
    try {
      window.AndroidHaptics?.cancel?.();
    } catch {}
    try {
      navigator.vibrate?.(0);
    } catch {}
  }
  cue(kind: Cue) {
    if (!this.enabled || this.now() < this.impactUntil) return false;
    return this.play(tones[kind], kind === 'tap' ? 75 : kind === 'slip' ? 95 : 150);
  }
  contact(p: CarPhysicsTelemetry, driven = true) {
    if (!this.enabled) return;
    const time = this.now();
    if (p.impactMps > 0.65 && (time >= this.impactUntil || p.impactMps > this.previousImpact + 1)) {
      const strength = Math.min(1, p.impactMps / 22);
      this.previousImpact = p.impactMps;
      this.pulse[0] = Math.round(13 + 115 * strength);
      this.pulse[1] = Math.round(32 - 18 * strength);
      this.pulse[2] = Math.round(6 + 55 * strength);
      this.impactUntil = time + this.pulse[0] + this.pulse[1] + this.pulse[2] + 65;
      this.play(this.pulse, Math.round(48 + 207 * strength));
      return;
    }
    if (time < this.impactUntil) return;
    if (p.speedKmh < 0.7 && p.throttle < 0.12) this.launchReady = true;
    if (p.bumpM > 0.026 && p.speedKmh > 1 && time >= this.bumpUntil) {
      this.bumpUntil = time + 145;
      this.slipUntil = Math.max(this.slipUntil, time + 85);
      this.cue('bump');
    } else if (driven && this.launchReady && p.speedKmh > 1 && p.throttle > 0.18 && p.groundedCount >= 2) {
      this.launchReady = false;
      this.slipUntil = time + 100;
      this.cue('launch');
    } else if (
      driven &&
      p.throttle > 0.35 &&
      p.groundedCount >= 2 &&
      time >= this.slipUntil &&
      Math.max(Math.abs(p.slipRatio[0]), Math.abs(p.slipRatio[1])) > 0.26
    ) {
      this.slipUntil = time + 210;
      this.cue('slip');
    }
  }
}

export const haptics = new HapticManager();
