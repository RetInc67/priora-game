import {resolveWallMesh} from './wallMesh';
import type {WorldBuilding, WorldEdge, WorldModel} from './model';
import {surfaceHeight, surfaceNormal, type Vec3Plain} from './terrain';

export type DriveSurfaceType = 'asphalt' | 'sidewalk' | 'terrain';

export function createSurfaceSample(): SurfaceSample {
  return {height: 0, normal: {x: 0, y: 1, z: 0}, surfaceType: 'asphalt', gripScale: 1};
}

export interface SurfaceSample {
  missing?: boolean;
  height: number;
  normal: Vec3Plain;
  surfaceType: DriveSurfaceType;
  gripScale: number;
}

export type SurfaceSampler = (
  x: number,
  z: number,
  referenceY?: number,
  out?: SurfaceSample,
  maxStepM?: number,
) => SurfaceSample;

const SIDEWALK_HEIGHT_M = 0.15;
const ROAD_SURFACE_OFFSET_M = 0.02;
const SIDEWALK_CURB_CHAMFER_M = 0.08;
const EDGE_GRID_CELL = 32;

function pointToSegmentClosest(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): {distSq: number; cx: number; cy: number} {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-8) {
    return {distSq: (px - ax) ** 2 + (py - ay) ** 2, cx: ax, cy: ay};
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return {distSq: (px - cx) ** 2 + (py - cy) ** 2, cx, cy};
}

function pointInPolygon(px: number, py: number, pts: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface WorldSurfaceIndex {
  sample: SurfaceSampler;
  streetNameAt: (x: number, z: number) => string;
}

/**
 * Spatial index over Luxembourg roads, sidewalks (0.15 m curb), and terrain/bridge deck.
 * Zero per-call array allocations for smooth 120 Hz 4-wheel raycasting.
 */
export function createWorldSurfaceIndex(world?: WorldModel | null): WorldSurfaceIndex {
  if (!world) {
    return {
      sample: (x, z, referenceY) => ({
        height: surfaceHeight(x, z, referenceY),
        normal: surfaceNormal(x, z, referenceY),
        surfaceType: 'asphalt',
        gripScale: 1.0,
      }),
      streetNameAt: () => 'Luxembourg',
    };
  }

  const cells = new Map<string, WorldEdge[]>();
  for (const e of world.edges) {
    const walk = !e.pedestrianZone && e.width >= 3 ? Math.max(1.2, Math.min(3.6, e.width * 0.3)) : 0;
    const pad = e.width / 2 + walk + 2;
    const x0 = Math.floor((e.aabb.minX - pad) / EDGE_GRID_CELL);
    const x1 = Math.floor((e.aabb.maxX + pad) / EDGE_GRID_CELL);
    const y0 = Math.floor((e.aabb.minY - pad) / EDGE_GRID_CELL);
    const y1 = Math.floor((e.aabb.maxY + pad) / EDGE_GRID_CELL);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const key = `${gx},${gy}`;
        let arr = cells.get(key);
        if (!arr) {
          arr = [];
          cells.set(key, arr);
        }
        arr.push(e);
      }
    }
  }

  const sample: SurfaceSampler = (x, z, referenceY) => {
    const baseH = surfaceHeight(x, z, referenceY);
    const baseN = surfaceNormal(x, z, referenceY);
    const mapY = -z;
    const gx = Math.floor(x / EDGE_GRID_CELL);
    const gy = Math.floor(mapY / EDGE_GRID_CELL);
    const candidates = cells.get(`${gx},${gy}`);

    if (!candidates || candidates.length === 0) {
      return {
        height: baseH,
        normal: baseN,
        surfaceType: 'terrain',
        gripScale: 0.78,
      };
    }

    let onRoad = false;
    let bestSidewalkRamp = 0;

    for (let c = 0; c < candidates.length; c++) {
      const e = candidates[c];
      const half = e.width * 0.5;
      const hasWalk = !e.pedestrianZone && e.width >= 3;
      const walk = hasWalk ? Math.max(1.2, Math.min(3.6, e.width * 0.3)) : 0;
      const maxReach = half + walk;
      if (
        x < e.aabb.minX - maxReach ||
        x > e.aabb.maxX + maxReach ||
        mapY < e.aabb.minY - maxReach ||
        mapY > e.aabb.maxY + maxReach
      ) {
        continue;
      }

      for (let i = 0; i < e.pts.length - 1; i++) {
        const [ax, ay] = e.pts[i];
        const [bx, by] = e.pts[i + 1];
        const {distSq} = pointToSegmentClosest(x, mapY, ax, ay, bx, by);
        if (distSq <= half * half) {
          onRoad = true;
          break;
        }
        if (hasWalk && distSq <= maxReach * maxReach) {
          const distFromEdge = Math.sqrt(distSq) - half;
          const ramp = Math.min(1, Math.max(0, distFromEdge / SIDEWALK_CURB_CHAMFER_M));
          if (ramp > bestSidewalkRamp) bestSidewalkRamp = ramp;
        }
      }
      if (onRoad) break;
    }

    if (onRoad) {
      return {
        height: baseH + ROAD_SURFACE_OFFSET_M,
        normal: baseN,
        surfaceType: 'asphalt',
        gripScale: 1.0,
      };
    }

    if (bestSidewalkRamp > 0) {
      const offset = ROAD_SURFACE_OFFSET_M + (SIDEWALK_HEIGHT_M - ROAD_SURFACE_OFFSET_M) * bestSidewalkRamp;
      return {
        height: baseH + offset,
        normal: baseN,
        surfaceType: 'sidewalk',
        gripScale: 0.92,
      };
    }

    return {
      height: baseH,
      normal: baseN,
      surfaceType: 'terrain',
      gripScale: 0.78,
    };
  };

  const streetNameAt = (x: number, z: number): string => {
    const mapY = -z;
    const gx = Math.floor(x / EDGE_GRID_CELL);
    const gy = Math.floor(mapY / EDGE_GRID_CELL);
    let bestName = '';
    let bestDistSq = 32 * 32;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = cells.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (let c = 0; c < list.length; c++) {
          const e = list[c];
          if (!e.name) continue;
          for (let i = 0; i < e.pts.length - 1; i++) {
            const {distSq} = pointToSegmentClosest(
              x,
              mapY,
              e.pts[i][0],
              e.pts[i][1],
              e.pts[i + 1][0],
              e.pts[i + 1][1],
            );
            if (distSq < bestDistSq) {
              bestDistSq = distSq;
              bestName = e.name;
            }
          }
        }
      }
    }
    return bestName || 'Luxembourg';
  };

  return {sample, streetNameAt};
}

export interface BuildingCollisionResult {
  hit: boolean;
  pushX: number;
  pushZ: number;
  normalX: number;
  normalZ: number;
}

const CAR_FOOTPRINT_OFFSETS: ReadonlyArray<[number, number]> = [
  [-1, 1],
  [1, 1],
  [-1, -1],
  [1, -1],
  [0, 1],
  [0, -1],
  [-1, 0],
  [1, 0],
];

/**
 * Checks the Priora OBB perimeter points against nearby OSM building footprints.
 * Returns minimum separating translation vector in Three.js world XZ coordinates.
 */
export function resolveBuildingCollisions(
  posX: number,
  posZ: number,
  fwdX: number,
  fwdZ: number,
  leftX: number,
  leftZ: number,
  halfWidth: number,
  halfLength: number,
  world?: WorldModel | null,
  carY?: number,
): BuildingCollisionResult {
  if (!world) {
    return {hit: false, pushX: 0, pushZ: 0, normalX: 0, normalZ: 0};
  }
  if (world.wallMesh) {
    return resolveWallMesh(
      world.wallMesh,
      posX,
      posZ,
      fwdX,
      fwdZ,
      leftX,
      leftZ,
      halfWidth,
      halfLength,
      carY ?? 0,
    );
  }
  const mapY = -posZ;
  const near: WorldBuilding[] = world.grid.near(posX, mapY, halfLength + 4);
  if (near.length === 0) {
    return {hit: false, pushX: 0, pushZ: 0, normalX: 0, normalZ: 0};
  }

  const radiusPad = 0.14;
  let totalPushX = 0;
  let totalPushZ = 0;
  let hitNormalX = 0;
  let hitNormalZ = 0;
  let hitCount = 0;

  for (let bIdx = 0; bIdx < near.length; bIdx++) {
    const b = near[bIdx];
    if (carY !== undefined) {
      if (b.minY !== undefined && b.minY > carY + 1.8) continue;
      if (b.maxY !== undefined && b.maxY < carY + 0.22) continue;
    }
    if (
      posX < b.aabb.minX - halfLength - 1 ||
      posX > b.aabb.maxX + halfLength + 1 ||
      mapY < b.aabb.minY - halfLength - 1 ||
      mapY > b.aabb.maxY + halfLength + 1
    ) {
      continue;
    }

    const pts = b.pts;
    if (pts.length < 3) continue;

    for (let k = 0; k < CAR_FOOTPRINT_OFFSETS.length; k++) {
      const [sx, sz] = CAR_FOOTPRINT_OFFSETS[k];
      const wx = posX + leftX * (sx * halfWidth) + fwdX * (sz * halfLength);
      const wz = posZ + leftZ * (sx * halfWidth) + fwdZ * (sz * halfLength);
      const wyMap = -wz;

      // Find nearest boundary edge of building polygon
      let minDistSq = Infinity;
      let closestX = wx;
      let closestY = wyMap;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const c = pts[(i + 1) % pts.length];
        const hit = pointToSegmentClosest(wx, wyMap, a[0], a[1], c[0], c[1]);
        if (hit.distSq < minDistSq) {
          minDistSq = hit.distSq;
          closestX = hit.cx;
          closestY = hit.cy;
        }
      }

      const inside = pointInPolygon(wx, wyMap, pts);
      const dist = Math.sqrt(minDistSq);
      if (!inside && dist >= radiusPad) continue;

      let nxMap = wx - closestX;
      let nyMap = wyMap - closestY;
      const nLen = Math.hypot(nxMap, nyMap);
      if (nLen > 1e-5) {
        nxMap /= nLen;
        nyMap /= nLen;
      } else {
        nxMap = 0;
        nyMap = 1;
      }
      if (inside) {
        nxMap = -nxMap;
        nyMap = -nyMap;
      }

      const pen = inside ? dist + radiusPad : radiusPad - dist;
      const nxWorld = nxMap;
      const nzWorld = -nyMap;

      if (pen > Math.hypot(totalPushX, totalPushZ)) {
        totalPushX = nxWorld * pen;
        totalPushZ = nzWorld * pen;
        hitNormalX = nxWorld;
        hitNormalZ = nzWorld;
      }
      hitCount++;
    }
  }

  return {
    hit: hitCount > 0,
    pushX: totalPushX,
    pushZ: totalPushZ,
    normalX: hitNormalX,
    normalZ: hitNormalZ,
  };
}
