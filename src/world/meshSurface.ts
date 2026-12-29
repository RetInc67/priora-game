import * as THREE from 'three';
import type {DriveSurfaceType, SurfaceSample, WorldSurfaceIndex} from './surface';
import {surfaceHeight} from './terrain';

export interface SurfaceTriangle {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  minX: number; maxX: number; minZ: number; maxZ: number;
  surfaceType: DriveSurfaceType;
  gripScale: number;
  normalX: number; normalY: number; normalZ: number;
}

export function createTriangleRecord(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  surfaceType: DriveSurfaceType,
  gripScale: number,
): SurfaceTriangle | null {
  const ab = new THREE.Vector3(bx - ax, by - ay, bz - az);
  const ac = new THREE.Vector3(cx - ax, cy - ay, cz - az);
  const n = new THREE.Vector3().crossVectors(ab, ac);
  if (n.lengthSq() < 1e-10) return null;
  n.normalize();
  if (n.y < 0) n.negate();
  return {
    ax, ay, az, bx, by, bz, cx, cy, cz,
    minX: Math.min(ax, bx, cx), maxX: Math.max(ax, bx, cx),
    minZ: Math.min(az, bz, cz), maxZ: Math.max(az, bz, cz),
    surfaceType, gripScale,
    normalX: n.x, normalY: n.y, normalZ: n.z,
  };
}

function barycentricXZ(t: SurfaceTriangle, x: number, z: number): [number, number, number] | null {
  const v0x = t.bx - t.ax, v0z = t.bz - t.az;
  const v1x = t.cx - t.ax, v1z = t.cz - t.az;
  const v2x = x - t.ax, v2z = z - t.az;
  const den = v0x * v1z - v1x * v0z;
  if (Math.abs(den) < 1e-10) return null;
  const b = (v2x * v1z - v1x * v2z) / den;
  const c = (v0x * v2z - v2x * v0z) / den;
  const a = 1 - b - c;
  return a >= -1e-5 && b >= -1e-5 && c >= -1e-5 ? [a, b, c] : null;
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
    const x0 = Math.floor(tri.minX / cellSize), x1 = Math.floor(tri.maxX / cellSize);
    const z0 = Math.floor(tri.minZ / cellSize), z1 = Math.floor(tri.maxZ / cellSize);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const k = cellKey(ix, iz);
      let bucket = cells.get(k);
      if (!bucket) cells.set(k, bucket = []);
      bucket.push(tri);
    }
  }
  const fallback = options.fallbackHeight;
  const sample = (x: number, z: number, referenceY?: number): SurfaceSample => {
    const candidates = cells.get(key(x, z));
    let best: SurfaceTriangle | undefined;
    let bestHeight = 0;
    let bestScore = Infinity;
    if (candidates) for (const tri of candidates) {
      const weights = barycentricXZ(tri, x, z);
      if (!weights) continue;
      const h = weights[0] * tri.ay + weights[1] * tri.by + weights[2] * tri.cy;
      const score = referenceY === undefined ? -h : Math.abs(h - referenceY);
      if (score < bestScore) { best = tri; bestHeight = h; bestScore = score; }
    }
    if (best) return {
      height: bestHeight,
      normal: {x: best.normalX, y: best.normalY, z: best.normalZ},
      surfaceType: best.surfaceType,
      gripScale: best.gripScale,
    };
    // Нет дороги под точкой: не подставляем землю на высоте 0, она выше асфальта
    // и подбрасывает машину как невидимое препятствие.
    return {
      height: fallback ?? (referenceY === undefined ? surfaceHeight(x, z) : referenceY - 0.6),
      normal: {x: 0, y: 1, z: 0},
      surfaceType: 'terrain',
      gripScale: 0.78,
    };
  };
  return {sample, streetNameAt: () => options.streetName ?? 'Городская сеть'};
}
