export type HapticEvent = 'shiftOk' | 'shiftGrind' | 'stall' | 'crankCatch' | 'bump';

const HAPTIC_PATTERNS: Record<HapticEvent, number | number[]> = {
  shiftOk: 16,
  shiftGrind: [35, 30, 45],
  stall: [75, 35, 55],
  crankCatch: 22,
  bump: 18,
};

let lastHapticMs = 0;

export function triggerHaptic(event: HapticEvent, enabled = true): boolean {
  if (!enabled) return false;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return false;
  }
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (event === 'bump' && now - lastHapticMs < 140) return false;
  if (now - lastHapticMs < 35 && event === 'shiftOk') return false;
  lastHapticMs = now;
  try {
    return navigator.vibrate(HAPTIC_PATTERNS[event]);
  } catch {
    return false;
  }
}
