/**
 * Luxembourg city world model ported from cityLux/src/world/model.js.
 * Pure TypeScript (zero Three.js / DOM dependencies) so renderer and physics share exact road widths,
 * welded junction nodes, spatial grids, and city data.
 */

export interface RoadKindSpec {
  width: number;
  drivable: boolean;
  pedestrianZone: boolean;
}

export const ROAD_KINDS: Record<string, RoadKindSpec> = {
  primary: {width: 12.0, drivable: true, pedestrianZone: false},
  secondary: {width: 10.0, drivable: true, pedestrianZone: false},
  tertiary: {width: 9.0, drivable: true, pedestrianZone: false},
  residential: {width: 7.0, drivable: true, pedestrianZone: false},
  unclassified: {width: 7.0, drivable: true, pedestrianZone: false},
  living_street: {width: 6.0, drivable: true, pedestrianZone: false},
  service: {width: 4.5, drivable: true, pedestrianZone: false},
  pedestrian: {width: 4.0, drivable: true, pedestrianZone: true},
  elevator: {width: 0, drivable: false, pedestrianZone: false},
};

export interface RawRoad {
  id?: string | number;
  kind: string;
  name?: string;
  pts: Array<[number, number]>;
  width?: number;
  oneway?: boolean | string;
}

export interface RawBuilding {
  id?: string | number;
  pts: Array<[number, number]>;
  h?: number;
}

export interface CityData {
  meta?: Record<string, unknown>;
  roads: RawRoad[];
  buildings: RawBuilding[];
  trees?: Array<[number, number]>;
  lamps?: Array<[number, number]>;
  water?: Array<Array<[number, number]>>;
  green?: Array<Array<[number, number]>>;
  signals?: Array<[number, number]>;
  crossings?: Array<[number, number]>;
  cafes?: unknown[];
  postboxes?: unknown[];
  monuments?: unknown[];
  steps?: unknown[];
  fountains?: Array<[number, number]>;
  squares?: unknown[];
  parcels?: unknown[];
}

export interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface WorldEdge {
  id: number;
  a: number;
  b: number;
  pts: Array<[number, number]>;
  kind: string;
  name: string;
  width: number;
  oneway: boolean;
  pedestrianZone: boolean;
  length: number;
  aabb: AABB;
  bridge?: boolean;
  deckHeights?: number[];
}

export interface WorldNode {
  id: number;
  x: number;
  y: number;
  edges: number[];
}

export interface WorldBuilding {
  id: number;
  pts: Array<[number, number]>;
  h: number;
  aabb: AABB;
  minY?: number;
  maxY?: number;
}

export interface WorldModel {
  wallMesh?: import('./wallMesh').WallMesh;
  bounds: AABB;
  nodes: WorldNode[];
  edges: WorldEdge[];
  buildings: WorldBuilding[];
  grid: SpatialGrid;
  onRoad: (x: number, y: number, margin?: number) => boolean;
  trees: Array<[number, number]>;
  lamps: Array<[number, number]>;
  water: Array<Array<[number, number]>>;
  green: Array<Array<[number, number]>>;
  signals: Array<[number, number]>;
  crossings: Array<[number, number]>;
  fountains: Array<[number, number]>;
  parcels: unknown[];
}

const WELD_DIST = 0.5;
const GRID_CELL = 32;

export function aabbOf(pts: ReadonlyArray<[number, number]>): AABB {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {minX, minY, maxX, maxY};
}

function polylineLength(pts: ReadonlyArray<[number, number]>): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) {
    sum += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return sum;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-8) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

export class SpatialGrid {
  private cells = new Map<string, number[]>();
  private items: WorldBuilding[];

  constructor(items: WorldBuilding[]) {
    this.items = items;
    for (let idx = 0; idx < items.length; idx++) {
      const b = items[idx];
      const x0 = Math.floor(b.aabb.minX / GRID_CELL);
      const x1 = Math.floor(b.aabb.maxX / GRID_CELL);
      const y0 = Math.floor(b.aabb.minY / GRID_CELL);
      const y1 = Math.floor(b.aabb.maxY / GRID_CELL);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const key = `${gx},${gy}`;
          let arr = this.cells.get(key);
          if (!arr) {
            arr = [];
            this.cells.set(key, arr);
          }
          arr.push(idx);
        }
      }
    }
  }

  near(x: number, y: number, r: number): WorldBuilding[] {
    const x0 = Math.floor((x - r) / GRID_CELL);
    const x1 = Math.floor((x + r) / GRID_CELL);
    const y0 = Math.floor((y - r) / GRID_CELL);
    const y1 = Math.floor((y + r) / GRID_CELL);
    const seen = new Set<number>();
    const out: WorldBuilding[] = [];
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const list = this.cells.get(`${gx},${gy}`);
        if (!list) continue;
        for (const idx of list) {
          if (!seen.has(idx)) {
            seen.add(idx);
            out.push(this.items[idx]);
          }
        }
      }
    }
    return out;
  }
}

class EdgeGrid {
  private cells = new Map<string, number[]>();
  private edges: WorldEdge[];

  constructor(edges: WorldEdge[]) {
    this.edges = edges;
    for (let idx = 0; idx < edges.length; idx++) {
      const e = edges[idx];
      const pad = e.width / 2 + 2;
      const x0 = Math.floor((e.aabb.minX - pad) / GRID_CELL);
      const x1 = Math.floor((e.aabb.maxX + pad) / GRID_CELL);
      const y0 = Math.floor((e.aabb.minY - pad) / GRID_CELL);
      const y1 = Math.floor((e.aabb.maxY + pad) / GRID_CELL);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const key = `${gx},${gy}`;
          let arr = this.cells.get(key);
          if (!arr) {
            arr = [];
            this.cells.set(key, arr);
          }
          arr.push(idx);
        }
      }
    }
  }

  onRoad(x: number, y: number, margin = 0): boolean {
    const gx = Math.floor(x / GRID_CELL);
    const gy = Math.floor(y / GRID_CELL);
    const list = this.cells.get(`${gx},${gy}`);
    if (!list) return false;
    for (const idx of list) {
      const e = this.edges[idx];
      const half = e.width / 2 + margin;
      if (
        x < e.aabb.minX - half ||
        x > e.aabb.maxX + half ||
        y < e.aabb.minY - half ||
        y > e.aabb.maxY + half
      ) {
        continue;
      }
      const halfSq = half * half;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const [ax, ay] = e.pts[i];
        const [bx, by] = e.pts[i + 1];
        if (pointToSegmentDistSq(x, y, ax, ay, bx, by) <= halfSq) {
          return true;
        }
      }
    }
    return false;
  }
}

/**
 * Extracts a spatial slice of the full Luxembourg OSM dataset around (cx, cy) within `radius`
 * so Stage 1 & fast startup render an authentic Luxembourg city district immediately without blocking.
 */
export function extractCitySector(
  city: CityData,
  cx: number,
  cy: number,
  radius: number,
): CityData {
  const r2 = radius * radius;
  const ptIn = (p: [number, number]) => (p[0] - cx) ** 2 + (p[1] - cy) ** 2 <= r2;
  const polyIn = (pts: ReadonlyArray<[number, number]>) => pts.some(ptIn);

  return {
    meta: city.meta,
    roads: city.roads.filter((r) => polyIn(r.pts)),
    buildings: city.buildings.filter((b) => polyIn(b.pts)),
    trees: (city.trees ?? []).filter(ptIn),
    lamps: (city.lamps ?? []).filter(ptIn),
    water: (city.water ?? []).filter(polyIn),
    green: (city.green ?? []).filter(polyIn),
    signals: (city.signals ?? []).filter(ptIn),
    crossings: (city.crossings ?? []).filter(ptIn),
    fountains: (city.fountains ?? []).filter(ptIn),
    parcels: city.parcels ?? [],
  };
}

export function buildWorld(city: CityData): WorldModel {
  const nodes: WorldNode[] = [];
  const nodeBuckets = new Map<string, number[]>();

  const weldNode = (x: number, y: number): number => {
    const gx = Math.floor(x / WELD_DIST);
    const gy = Math.floor(y / WELD_DIST);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = nodeBuckets.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (const id of list) {
          const n = nodes[id];
          if ((n.x - x) ** 2 + (n.y - y) ** 2 <= WELD_DIST * WELD_DIST) {
            return id;
          }
        }
      }
    }
    const id = nodes.length;
    nodes.push({id, x, y, edges: []});
    const key = `${gx},${gy}`;
    const bucket = nodeBuckets.get(key) ?? [];
    bucket.push(id);
    nodeBuckets.set(key, bucket);
    return id;
  };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const stretch = (box: AABB) => {
    if (box.minX < minX) minX = box.minX;
    if (box.minY < minY) minY = box.minY;
    if (box.maxX > maxX) maxX = box.maxX;
    if (box.maxY > maxY) maxY = box.maxY;
  };

  const edges: WorldEdge[] = [];
  for (const r of city.roads) {
    const spec = ROAD_KINDS[r.kind];
    if (!spec || !spec.drivable || r.pts.length < 2) continue;
    const width = typeof r.width === 'number' && r.width > 1 ? r.width : spec.width;
    const a = weldNode(r.pts[0][0], r.pts[0][1]);
    const b = weldNode(r.pts[r.pts.length - 1][0], r.pts[r.pts.length - 1][1]);
    const aabb = aabbOf(r.pts);
    stretch(aabb);
    const edge: WorldEdge = {
      id: edges.length,
      a,
      b,
      pts: r.pts,
      kind: r.kind,
      name: r.name ?? '',
      width,
      oneway: r.oneway === true || r.oneway === 'yes',
      pedestrianZone: spec.pedestrianZone,
      length: polylineLength(r.pts),
      aabb,
    };
    edges.push(edge);
    nodes[a].edges.push(edge.id);
    if (b !== a) nodes[b].edges.push(edge.id);
  }

  const buildings: WorldBuilding[] = [];
  for (const b of city.buildings) {
    if (!b.pts || b.pts.length < 3) continue;
    const aabb = aabbOf(b.pts);
    stretch(aabb);
    buildings.push({
      id: buildings.length,
      pts: b.pts,
      h: b.h ?? 11,
      aabb,
    });
  }

  if (!Number.isFinite(minX)) {
    minX = -200;
    minY = -200;
    maxX = 200;
    maxY = 200;
  }

  const edgeGrid = new EdgeGrid(edges);

  return {
    bounds: {minX, minY, maxX, maxY},
    nodes,
    edges,
    buildings,
    grid: new SpatialGrid(buildings),
    onRoad: (x: number, y: number, margin = 0) => edgeGrid.onRoad(x, y, margin),
    trees: city.trees ?? [],
    lamps: city.lamps ?? [],
    water: city.water ?? [],
    green: city.green ?? [],
    signals: city.signals ?? [],
    crossings: city.crossings ?? [],
    fountains: city.fountains ?? [],
    parcels: city.parcels ?? [],
  };
}
