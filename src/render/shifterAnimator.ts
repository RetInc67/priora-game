import type {GearId} from '../config/prioraPhysics';

/**
 * Physical 5+R H-gate coordinates:
 * - lane: -1 (1/2 left rail), 0 (3/4/N center rail), +1 (5/R right rail)
 * - row:  +1 (1/3/5 forward), 0 (Neutral rail), -1 (2/4/R back)
 */
export interface GateCoord {
  lane: number;
  row: number;
}

export const H_GATE_COORDS: Record<GearId, GateCoord> = {
  '1': {lane: -1, row: 1},
  '2': {lane: -1, row: -1},
  '3': {lane: 0, row: 1},
  '4': {lane: 0, row: -1},
  '5': {lane: 1, row: 1},
  R: {lane: 1, row: -1},
  N: {lane: 0, row: 0},
};

export interface GateSegment {
  fromLane: number;
  fromRow: number;
  toLane: number;
  toRow: number;
  durationSec: number;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Builds an orthogonal H-gate path from any live (lane, row) to target gear:
 * 1) pull straight back/forward to the Neutral crossbar along the current lane,
 * 2) slide sideways along Neutral to the target lane,
 * 3) push straight forward/back into the target gear slot.
 */
export function buildHGateSegments(fromLane: number, fromRow: number, targetGear: GearId): GateSegment[] {
  const dest = H_GATE_COORDS[targetGear];
  const segments: GateSegment[] = [];
  let curLane = fromLane;
  let curRow = fromRow;

  const needsLateral = Math.abs(dest.lane - curLane) > 0.02;
  const crossingNeutralRow = (curRow > 0.05 && dest.row < -0.05) || (curRow < -0.05 && dest.row > 0.05);

  // Step 1: exit current gear straight into the Neutral line
  if ((needsLateral || crossingNeutralRow) && Math.abs(curRow) > 0.02) {
    const dist = Math.abs(curRow);
    segments.push({
      fromLane: curLane,
      fromRow: curRow,
      toLane: curLane,
      toRow: 0,
      durationSec: 0.075 + dist * 0.055,
    });
    curRow = 0;
  }

  // Step 2: slide laterally along the Neutral crossbar to the target gate lane
  if (needsLateral) {
    const dist = Math.abs(dest.lane - curLane);
    segments.push({
      fromLane: curLane,
      fromRow: curRow,
      toLane: dest.lane,
      toRow: curRow,
      durationSec: 0.07 + dist * 0.06,
    });
    curLane = dest.lane;
  }

  // Step 3: push straight into the target gear slot (or settle to Neutral)
  if (Math.abs(dest.row - curRow) > 0.02) {
    const dist = Math.abs(dest.row - curRow);
    segments.push({
      fromLane: curLane,
      fromRow: curRow,
      toLane: dest.lane,
      toRow: dest.row,
      durationSec: 0.08 + dist * 0.065,
    });
  }

  return segments;
}

export class HGateShifterAnimator {
  public lane: number;
  public row: number;
  private targetGear: GearId;
  private queue: GateSegment[] = [];
  private segElapsed = 0;
  private vibrationPhase = 0;
  private readonly pose = {pitchX: 0, rollZ: 0, lane: 0, row: 0};

  // Angular throw calibrated for Lada Priora 5MT stalk (~10 cm top throw)
  private readonly maxPitchRad = 0.21; // forward/back throw around +X (+ = forward +Z)
  private readonly maxRollRad = 0.165; // left/right rail around +Z (- = left +X)

  constructor(initialGear: GearId = 'N') {
    const c = H_GATE_COORDS[initialGear];
    this.lane = c.lane;
    this.row = c.row;
    this.targetGear = initialGear;
  }

  public getTargetGear(): GearId {
    return this.targetGear;
  }

  public isAnimating(): boolean {
    return this.queue.length > 0;
  }

  public setTargetGear(gear: GearId): void {
    if (gear === this.targetGear) return;
    this.targetGear = gear;
    this.queue = buildHGateSegments(this.lane, this.row, gear);
    this.segElapsed = 0;
  }

  public snapToGear(gear: GearId): void {
    const c = H_GATE_COORDS[gear];
    this.targetGear = gear;
    this.lane = c.lane;
    this.row = c.row;
    this.queue = [];
    this.segElapsed = 0;
  }

  /**
   * Advances the H-gate shifter smoothly and returns rotation angles in car-aligned space
   * (+X left, +Y up, +Z forward):
   * - pitchX: positive pushes knob forward (+Z) into 1/3/5; negative pulls back (-Z) into 2/4/R
   * - rollZ:  negative tilts knob left (+X) into 1/2 rail; positive tilts right (-X) into 5/R rail
   */
  public step(
    dt: number,
    vibrationIntensity = 0,
  ): {pitchX: number; rollZ: number; lane: number; row: number} {
    let remaining = Math.max(0, Math.min(0.05, dt));
    while (this.queue.length > 0 && remaining > 0) {
      const seg = this.queue[0];
      const leftInSeg = seg.durationSec - this.segElapsed;
      if (remaining >= leftInSeg) {
        remaining -= leftInSeg;
        this.lane = seg.toLane;
        this.row = seg.toRow;
        this.queue.shift();
        this.segElapsed = 0;
      } else {
        this.segElapsed += remaining;
        const u = seg.durationSec > 0 ? this.segElapsed / seg.durationSec : 1;
        const eased = easeInOutCubic(u);
        this.lane = seg.fromLane + (seg.toLane - seg.fromLane) * eased;
        this.row = seg.fromRow + (seg.toRow - seg.fromRow) * eased;
        remaining = 0;
      }
    }

    // Subtle tactile engine/grind shudder on the shift lever
    let jx = 0;
    let jz = 0;
    if (vibrationIntensity > 0.02) {
      this.vibrationPhase += Math.max(0, dt) * 190;
      const amp = Math.min(1, vibrationIntensity) * 0.012;
      jx = Math.sin(this.vibrationPhase * 1.13) * amp;
      jz = Math.cos(this.vibrationPhase * 1.37) * amp;
    }

    this.pose.pitchX = this.row * this.maxPitchRad + jx;
    this.pose.rollZ = this.lane * this.maxRollRad + jz;
    this.pose.lane = this.lane;
    this.pose.row = this.row;
    return this.pose;
  }
}
