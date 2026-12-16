/**
 * Terrain heightfield sampler ported from cityLux/src/world/terrain.js.
 * Pure data + math: no Three.js, no DOM, shared between physics and rendering.
 * Coordinate law: three.x = map.x, three.z = -map.y (north is -Z).
 */

export interface HeightfieldData {
  nx: number;
  ny: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  base?: number;
  spacing?: number;
  source?: string;
  heights: number[];
}

export interface Vec3Plain {
  x: number;
  y: number;
  z: number;
}

interface BridgeSpan {
  a: [number, number];
  b: [number, number];
  ha: number;
  hb: number;
  half: number;
}

let FIELD: HeightfieldData | null = null;
const spans: BridgeSpan[] = [];

export function setHeightfield(hf: HeightfieldData | null): void {
  if (!hf) {
    FIELD = null;
    return;
  }
  if (
    hf.nx < 2 ||
    hf.ny < 2 ||
    hf.heights.length !== hf.nx * hf.ny ||
    !hf.heights.every(Number.isFinite) ||
    hf.maxX <= hf.minX ||
    hf.maxY <= hf.minY
  ) {
    throw new Error('Invalid terrain grid');
  }
  FIELD = {...hf, heights: [...hf.heights]};
}

export function hasTerrain(): boolean {
  return FIELD !== null;
}

export function terrainField(): HeightfieldData | null {
  return FIELD;
}

/**
 * Ground elevation (world Y) at Three.js world (x, z).
 * Piecewise planar over the rendered SW-to-NE grid triangles.
 */
export function groundHeight(x: number, z: number): number {
  const f = FIELD;
  if (!f) return 0;
  const mapY = -z;
  let gx = ((x - f.minX) / (f.maxX - f.minX)) * (f.nx - 1);
  let gy = ((mapY - f.minY) / (f.maxY - f.minY)) * (f.ny - 1);
  gx = Math.max(0, Math.min(f.nx - 1, gx));
  gy = Math.max(0, Math.min(f.ny - 1, gy));
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const ix2 = Math.min(f.nx - 1, ix + 1);
  const iy2 = Math.min(f.ny - 1, iy + 1);
  const fx = gx - ix;
  const fy = gy - iy;
  const h = f.heights;
  const h00 = h[iy * f.nx + ix];
  const h10 = h[iy * f.nx + ix2];
  const h01 = h[iy2 * f.nx + ix];
  const h11 = h[iy2 * f.nx + ix2];
  return fx >= fy
    ? h00 + (h10 - h00) * fx + (h11 - h10) * fy
    : h00 + (h11 - h01) * fx + (h01 - h00) * fy;
}

export function groundNormal(x: number, z: number, step = 1.5): Vec3Plain {
  if (!FIELD) return {x: 0, y: 1, z: 0};
  const hL = groundHeight(x - step, z);
  const hR = groundHeight(x + step, z);
  const hD = groundHeight(x, z - step);
  const hU = groundHeight(x, z + step);
  const nx = -(hR - hL) * (2 * step);
  const nz = -(hU - hD) * (2 * step);
  const ny = 2 * step * (2 * step);
  const len = Math.hypot(nx, ny, nz) || 1;
  return {x: nx / len, y: ny / len, z: nz / len};
}

export function minGroundUnder(pts: ReadonlyArray<[number, number]>): number {
  let lo = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      lo = Math.min(lo, groundHeight(a[0] + (b[0] - a[0]) * t, -a[1] - (b[1] - a[1]) * t));
    }
  }
  return lo === Infinity ? 0 : lo;
}

export function seatGroundUnder(pts: ReadonlyArray<[number, number]>): number {
  let sx = 0;
  let sy = 0;
  for (const [px, py] of pts) {
    sx += px;
    sy += py;
  }
  const n = pts.length || 1;
  return groundHeight(sx / n, -(sy / n));
}

export interface TerrainWorldInput {
  edges: Array<{
    name?: string;
    pts: Array<[number, number]>;
    width: number;
    bridge?: boolean;
    deckHeights?: number[];
  }>;
  findel?: {
    anchor: [number, number];
    core?: {x0: number; x1: number; y0: number; y1: number};
  } | null;
}

export function configureTerrain(world: TerrainWorldInput): void {
  spans.length = 0;
  if (!FIELD) return;
  const airport = world.findel;
  if (airport?.core) {
    const {x0, x1, y0, y1} = airport.core;
    const h = groundHeight(airport.anchor[0], -airport.anchor[1]);
    for (let j = 0; j < FIELD.ny; j++) {
      for (let i = 0; i < FIELD.nx; i++) {
        const x = FIELD.minX + (i * (FIELD.maxX - FIELD.minX)) / (FIELD.nx - 1);
        const y = FIELD.minY + (j * (FIELD.maxY - FIELD.minY)) / (FIELD.ny - 1);
        const distance = Math.max(x0 - x, x - x1, y0 - y, y - y1, 0);
        const t = Math.max(0, 1 - distance / 80);
        const smooth = t * t * (3 - 2 * t);
        const k = j * FIELD.nx + i;
        FIELD.heights[k] += (h - FIELD.heights[k]) * smooth;
      }
    }
  }

  const groups = new Map<string, TerrainWorldInput['edges']>();
  for (const edge of world.edges) {
    edge.bridge = /^Pont /i.test(edge.name ?? '');
    if (!edge.bridge || !edge.name) continue;
    const list = groups.get(edge.name) ?? [];
    list.push(edge);
    groups.set(edge.name, list);
  }

  for (const edges of groups.values()) {
    const points = edges.flatMap((e) => e.pts);
    if (points.length < 2) continue;
    let a = points[0];
    let b = points[1];
    let longest = 0;
    for (const p of points) {
      for (const q of points) {
        const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
        if (d > longest) {
          longest = d;
          a = p;
          b = q;
        }
      }
    }
    if (longest < 1e-6) continue;
    const ha = groundHeight(a[0], -a[1]);
    const hb = groundHeight(b[0], -b[1]);
    const heightAt = (p: [number, number]) => {
      const t = Math.max(
        0,
        Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / longest),
      );
      return ha + (hb - ha) * t;
    };
    for (const edge of edges) {
      edge.deckHeights = edge.pts.map(heightAt);
      for (let i = 1; i < edge.pts.length; i++) {
        spans.push({
          a: edge.pts[i - 1],
          b: edge.pts[i],
          ha: edge.deckHeights[i - 1],
          hb: edge.deckHeights[i],
          half: edge.width / 2 + 2.4,
        });
      }
    }
  }
}

export function surfaceHeight(x: number, z: number, reference?: number, ceiling = Infinity): number {
  const ground = groundHeight(x, z);
  let selected = ground;
  for (const s of spans) {
    const dx = s.b[0] - s.a[0];
    const dy = s.b[1] - s.a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) continue;
    const t = ((x - s.a[0]) * dx + (-z - s.a[1]) * dy) / len2;
    if (t < -0.002 || t > 1.002) continue;
    if (Math.hypot(x - s.a[0] - t * dx, -z - s.a[1] - t * dy) > s.half) continue;
    const h = s.ha + (s.hb - s.ha) * Math.max(0, Math.min(1, t));
    if (h < ground - 0.5 || h > ceiling) continue;
    if (
      reference === undefined
        ? h > selected
        : Math.abs(h - reference) < Math.abs(selected - reference)
    ) {
      selected = h;
    }
  }
  return selected;
}

export function surfaceNormal(x: number, z: number, reference?: number, step = 1.5): Vec3Plain {
  const selected = surfaceHeight(x, z, reference);
  for (const s of spans) {
    const dx = s.b[0] - s.a[0];
    const dy = s.b[1] - s.a[1];
    const length2 = dx * dx + dy * dy;
    if (length2 < 1e-6) continue;
    const t = ((x - s.a[0]) * dx + (-z - s.a[1]) * dy) / length2;
    if (t < 0 || t > 1 || Math.hypot(x - s.a[0] - t * dx, -z - s.a[1] - t * dy) > s.half) continue;
    if (Math.abs(s.ha + (s.hb - s.ha) * t - selected) > 0.01) continue;
    const gx = ((s.hb - s.ha) * dx) / length2;
    const gz = -((s.hb - s.ha) * dy) / length2;
    const length = Math.hypot(gx, 1, gz) || 1;
    return {x: -gx / length, y: 1 / length, z: -gz / length};
  }
  return groundNormal(x, z, step);
}
