import {createSurfaceSample} from './surface';
import type {DriveSurfaceType, SurfaceSample, WorldSurfaceIndex} from './surface';
import {surfaceHeight} from './terrain';

export interface SurfaceTriangle {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  cx: number;
  cy: number;
  cz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  surfaceType: DriveSurfaceType;
  gripScale: number;
  normalX: number;
  normalY: number;
  normalZ: number;
}

export function createTriangleRecord(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  surfaceType: DriveSurfaceType,
  gripScale: number,
): SurfaceTriangle | null {
  const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-5 || Math.abs(ny) < len * 0.65) return null;
  const inv = Math.sign(ny) / len;
  return {
    ax,
    ay,
    az,
    bx,
    by,
    bz,
    cx,
    cy,
    cz,
    minX: Math.min(ax, bx, cx),
    maxX: Math.max(ax, bx, cx),
    minZ: Math.min(az, bz, cz),
    maxZ: Math.max(az, bz, cz),
    surfaceType,
    gripScale,
    normalX: nx * inv,
    normalY: ny * inv,
    normalZ: nz * inv,
  };
}

export function createMeshSurfaceIndex(
  triangles: SurfaceTriangle[],
  options: {fallbackHeight?: number; cellSizeM?: number; streetName?: string} = {},
): WorldSurfaceIndex {
  const cellSize = Math.max(2, options.cellSizeM ?? 16);
  const cells = new Map<number, SurfaceTriangle[]>();
  // Числовой ключ: без сборки строк 500 раз в секунду
  const cellKey = (ix: number, iz: number) => (ix + 32768) * 65536 + (iz + 32768);
  const key = (x: number, z: number) => cellKey(Math.floor(x / cellSize), Math.floor(z / cellSize));
  for (const tri of triangles) {
    const x0 = Math.floor(tri.minX / cellSize),
      x1 = Math.floor(tri.maxX / cellSize);
    const z0 = Math.floor(tri.minZ / cellSize),
      z1 = Math.floor(tri.maxZ / cellSize);
    for (let ix = x0; ix <= x1; ix++)
      for (let iz = z0; iz <= z1; iz++) {
        const k = cellKey(ix, iz);
        let bucket = cells.get(k);
        if (!bucket) cells.set(k, (bucket = []));
        bucket.push(tri);
      }
  }
  const fallback = options.fallbackHeight;
  // The caller can supply its own result for the 120 Hz suspension and hull probes.
  const sample = (
    x: number,
    z: number,
    referenceY?: number,
    out = createSurfaceSample(),
    maxStepM = Infinity,
  ): SurfaceSample => {
    const candidates = cells.get(key(x, z));
    let best: SurfaceTriangle | undefined;
    let height = -Infinity,
      score = Infinity;
    if (candidates)
      for (let i = 0; i < candidates.length; i++) {
        const t = candidates[i];
        if (x < t.minX - 0.001 || x > t.maxX + 0.001 || z < t.minZ - 0.001 || z > t.maxZ + 0.001) continue;
        const dx = x - t.ax,
          dz = z - t.az,
          ux = t.bx - t.ax,
          uz = t.bz - t.az,
          vx = t.cx - t.ax,
          vz = t.cz - t.az;
        const inv = 1 / (ux * vz - vx * uz);
        const b = (dx * vz - dz * vx) * inv,
          c = (dz * ux - dx * uz) * inv;
        if (b < -1e-5 || c < -1e-5 || b + c > 1.00001) continue;
        const h = t.ay + b * (t.by - t.ay) + c * (t.cy - t.ay);
        // Prefer the upper layer of overlapping road/kerb faces, but stay on our bridge deck.
        const cost = referenceY === undefined ? -h : Math.abs(h - referenceY);
        if (cost > maxStepM) continue;
        if (best && (Math.abs(h - height) < 0.22 ? h <= height : cost >= score)) continue;
        best = t;
        height = h;
        score = cost;
      }
    out.missing = !best && fallback === undefined;
    out.height = best ? height : (fallback ?? referenceY ?? surfaceHeight(x, z));
    out.normal.x = best?.normalX ?? 0;
    out.normal.y = best?.normalY ?? 1;
    out.normal.z = best?.normalZ ?? 0;
    out.surfaceType = best?.surfaceType ?? 'terrain';
    out.gripScale = best?.gripScale ?? 0.78;
    return out;
  };
  return {sample, streetNameAt: () => options.streetName ?? 'Городская сеть'};
}
