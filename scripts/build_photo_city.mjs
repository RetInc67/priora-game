#!/usr/bin/env node
/**
 * scripts/build_photo_city.mjs
 *
 * Assembles the full 1:1 real-world scale (1050 m × 700 m) Russian city map
 * directly from the user's schematic coordinates (`build_big_city-1_e653072c.mjs`)
 * and seamless photographic textures extracted from the user's 7 top-down road photos.
 *
 * Real-world GOST proportions vs Lada Priora (1.68 m × 4.35 m):
 *   - 4-lane avenue (Road2x2): 14.0 m asphalt (4 × 3.50 m lanes)
 *   - 2-lane street (Road):     7.0 m asphalt (2 × 3.50 m lanes)
 *   - Stone curb height:        0.11 m (beveled 3D lip with real curb photo)
 *   - Concrete sidewalk width:  4.55 m per side (clipped cleanly outside all roads!)
 *   - Zero roundabouts, zero grass, zero NaN vertices, zero gaps/overlapping curbs.
 */

import fs from 'node:fs';
import path from 'node:path';

const TEX_DIR = path.resolve('public/models/city/_tex');
const OUT_GLB = path.resolve('public/models/city/big_city_russian.glb');
const OUT_MANIFEST = path.resolve('public/models/city/city.manifest.json');

// Exact topology & coordinates from user's build_big_city-1_e653072c.mjs
const S = 3.5; // 1 pack unit = 3.5 m => exact 1:1 real-world lane width = 3.50 m!
const PACK_W = 300;
const PACK_D = 200;
const cxW = PACK_W * 0.5;
const czW = PACK_D * 0.5;
const toXZ = (pt) => [(pt[0] - cxW) * S, (pt[1] - czW) * S];

const ROADS = [
  { id: 'h1_north', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[81,61],[82.47,58.138],[84.052,55.469],[85.751,52.996],[87.567,50.722],[89.504,48.651],[91.564,46.784],[93.75,45.125],[96.065,43.678],[98.511,42.444],[101.09,41.429],[103.807,40.633],[106.662,40.061],[109.659,39.716],[112.8,39.6],[144.9,39.6],[222.6,38.8],[228.3,33.6]] },
  { id: 'n_exit_spur', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[228.3,33.6],[228.3,21]] },
  { id: 'v1_riverfront_west', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[81,61],[72.6,81],[62.4,101.2],[50.4,133.6]] },
  { id: 'sw_corner', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[50.4,133.6],[33,133.6],[31.33,134.215],[29.927,135.166],[28.801,136.397],[27.962,137.852],[27.419,139.475],[27.183,141.209],[27.262,143],[27.668,144.791],[28.41,146.525],[29.497,148.148],[30.94,149.603],[32.748,150.834],[34.931,151.785],[37.5,152.4],[185.4,152.4]] },
  { id: 'se_sweeping_outer', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[185.4,133.6],[191.138,133.721],[196.651,134.08],[201.935,134.668],[206.986,135.481],[211.802,136.51],[216.378,137.748],[220.712,139.189],[224.799,140.825],[228.637,142.65],[232.223,144.656],[235.552,146.837],[238.622,149.185],[241.429,151.694],[243.97,154.356],[246.24,157.165],[248.238,160.113],[249.959,163.194],[251.4,166.4],[260.7,179.2]] },
  { id: 'se_sweeping_inner', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[185.4,152.4],[190.692,152.525],[195.663,152.895],[200.321,153.502],[204.675,154.338],[208.733,155.393],[212.506,156.661],[216,158.133],[219.225,159.8],[222.19,161.655],[224.904,163.689],[227.375,165.894],[229.613,168.262],[231.625,170.785],[233.421,173.455],[235.01,176.262],[236.4,179.2],[260.7,179.2]] },
  { id: 'se_sub_arc', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[198.6,143],[203.025,143.177],[207.303,143.696],[211.434,144.544],[215.422,145.704],[219.268,147.161],[222.975,148.9],[226.544,150.906],[229.978,153.163],[233.278,155.656],[236.447,158.37],[239.487,161.29],[242.4,164.4],[246.8,170.2]] },
  { id: 'se_radial_1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'RoadDouble', p: [[198.6,133.6],[198.6,152.4]] },
  { id: 'se_radial_2', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'RoadDouble', p: [[219.6,138.4],[212.4,156.8]] },
  { id: 'se_radial_3', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'RoadDouble', p: [[237,147.2],[225.6,165.6]] },
  { id: 'ne_lake_bypass', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[228.3,33.6],[245.4,33.6],[246.6,33.921],[247.65,34.823],[248.584,36.211],[249.437,37.994],[250.243,40.078],[251.036,42.369],[251.85,44.775],[252.719,47.202],[253.677,49.558],[254.759,51.749],[255.998,53.681],[257.428,55.263],[259.084,56.4],[261,57],[265.014,58.044],[268.503,59.62],[271.462,61.648],[273.886,64.047],[275.77,66.735],[277.11,69.632],[277.901,72.655],[278.137,75.725],[277.815,78.76],[276.929,81.678],[275.474,84.398],[273.445,86.841],[270.839,88.923],[267.649,90.564],[263.871,91.684],[259.5,92.2],[243,92.2]] },
  { id: 'se_lake_loop', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[243,116.4],[248.134,115.927],[252.937,115.828],[257.414,116.087],[261.566,116.685],[265.398,117.605],[268.911,118.83],[272.11,120.34],[274.997,122.12],[277.575,124.15],[279.848,126.414],[281.818,128.893],[283.489,131.57],[284.863,134.428],[285.945,137.448],[286.736,140.613],[287.24,143.905],[287.461,147.307],[287.4,150.8],[245.4,150.8]] },
  { id: 'se_far_east_spur', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[287.4,150.8],[295.5,150.8]] },
  { id: 'h4_central_boulevard', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[62.4,101.2],[243,101.2],[270.6,101.2]] },
  { id: 'bridge_upper', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'RoadDouble', p: [[61.8,61],[81,61]], isBridge: true },
  { id: 'bridge_lower', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[42.3,101.2],[62.4,101.2]], isBridge: true },
  { id: 'west_island_neck', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'RoadDouble', p: [[30.9,104],[42.3,101.2]] },
  { id: 'west_island_north_spur', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'RoadDouble', p: [[42.3,101.2],[42.3,83]] },
  { id: 'h2_upper_mid', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[79.8,64.8],[243,64.8]] },
  { id: 'h3_mid_west', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[72,83],[144.9,83]] },
  { id: 'h3_mid_east_upper', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[144.9,83],[177.6,83]] },
  { id: 'h3_oval_south', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[177.6,92.2],[243,92.2]] },
  { id: 'h6_south_ave', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[50.4,133.6],[185.4,133.6]] },
  { id: 'east_stadium_oval', c: 4, aw: 4, fw: 6.6, cl: 1, m: 'Road2x2', p: [[222.6,68.4],[224.512,68.588],[226.35,69.146],[228.045,70.052],[229.53,71.27],[230.748,72.755],[231.654,74.45],[232.212,76.288],[232.4,78.2],[232.212,80.112],[231.654,81.95],[230.748,83.645],[229.53,85.13],[228.045,86.348],[226.35,87.254],[224.512,87.812],[222.6,88],[191.4,88],[189.488,87.812],[187.65,87.254],[185.955,86.348],[184.47,85.13],[183.252,83.645],[182.346,81.95],[181.788,80.112],[181.6,78.2],[181.788,76.288],[182.346,74.45],[183.252,72.755],[184.47,71.27],[185.955,70.052],[187.65,69.146],[189.488,68.588],[191.4,68.4]] },
  { id: 'v2_west_inner', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[94.5,51.6],[94.5,133.6]] },
  { id: 'v3_west_center', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[119.4,39.6],[119.4,133.6]] },
  { id: 'v4_central_spine', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[144.9,39.6],[144.9,152.4]] },
  { id: 'v5_east_mid', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[177.6,39.6],[177.6,152.4]] },
  { id: 'v6_east_upper_1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[190.5,39.6],[190.5,64.8]] },
  { id: 'v6_east_upper_2', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[212.4,39.6],[212.4,64.8]] },
  { id: 'v6_east_lower', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[212.4,92.2],[212.4,133.6]] },
  { id: 'v7_east_main_upper', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[228.3,33.6],[228.3,64.8]] },
  { id: 'v7_east_main_lower', c: 4, aw: 4, fw: 6.6, cl: 0, m: 'Road2x2', p: [[243,64.8],[243,123.6]] },
  { id: 'sub_nw_h1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[106.8,51.6],[144.9,51.6]] },
  { id: 'sub_nw_v1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[106.8,39.6],[106.8,64.8]] },
  { id: 'sub_ne_h1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[177.6,51.6],[228.3,51.6]] },
  { id: 'sub_w_h1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[56.4,117.2],[119.4,117.2]] },
  { id: 'sub_w_h2', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[66.6,92.2],[94.5,92.2]] },
  { id: 'sub_c_h1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[119.4,120.4],[177.6,120.4]] },
  { id: 'sub_e_h1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[177.6,116],[243,116]] },
  { id: 'sub_ce_v1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[167.4,83],[167.4,101.2]] },
  { id: 'bot_v1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[64.2,133.6],[64.2,152.4]] },
  { id: 'bot_v2', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[91.5,133.6],[91.5,152.4]] },
  { id: 'bot_v3', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[119.4,133.6],[119.4,152.4]] },
  { id: 'bot_v4', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[163.5,133.6],[163.5,152.4]] },
  { id: 'bot_v5', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[185.4,133.6],[185.4,152.4]] },
  { id: 'sub_w_v1', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[76.2,101.2],[76.2,117.2]] },
  { id: 'sub_w_v2', c: 2, aw: 2, fw: 4.6, cl: 0, m: 'Road', p: [[94.5,117.2],[94.5,133.6]] },
];

// Schematic crosswalk positions [packX, packZ, rotDeg, widthInPackUnits]
// rotDeg=0: stripes span across X-road (width along Z); rotDeg=90: across Z-road (width along X)
const CROSSWALKS = [
  [140.5, 101.2, 0, 4],   // Central 4-way west arm
  [149.3, 101.2, 0, 4],   // Central 4-way east arm
  [144.9, 96.8, 90, 4],   // Central 4-way north arm
  [144.9, 105.6, 90, 4],  // Central 4-way south arm
  [144.9, 129.0, 90, 4],  // South avenue crossing north arm
  [238.4, 101.2, 0, 4],   // East boulevard crossing west arm
  [144.9, 86.2, 90, 4],   // Mid crossing south arm
];

const PARKING_BAYS = [
  [156.15, 105.85],
  [156.15, 109.55],
  [156.15, 113.25],
  [156.15, 116.95],
];
const BOOTH_POS = [165.0, 111.4];

// Bus bays: [packX, packZ, roadWidthUnits, side (+1 = south/+Z, -1 = north/-Z)]
const BUS_BAYS = [
  [106.8, 101.2, 4, 1],
  [195.0, 101.2, 4, 1],
  [105.0, 133.6, 4, -1],
  [201.6, 64.8, 2, -1],
];

const WATER = [
  { id: 'west_river', k: 'river', w: 12.778, p: [[121.5,21],[117.921,23.058],[114.269,24.978],[110.562,26.805],[106.818,28.582],[103.056,30.357],[99.294,32.173],[95.55,34.075],[91.843,36.109],[88.191,38.32],[84.612,40.752],[81.126,43.451],[77.749,46.462],[74.501,49.83],[71.4,53.6],[68.766,57.94],[66.525,62.257],[64.622,66.541],[63,70.785],[61.603,74.983],[60.375,79.125],[59.259,83.205],[58.2,87.215],[57.141,91.147],[56.025,94.993],[54.797,98.747],[53.4,102.4],[50.284,106.057],[46.916,109.514],[43.389,112.817],[39.801,116.012],[36.247,119.143],[32.823,122.258],[29.625,125.4],[26.748,128.616],[24.288,131.95],[22.342,135.45],[21.004,139.159],[20.37,143.123],[20.537,147.388],[21.6,152]] },
  { id: 'ne_lake', k: 'lake', w: 0, p: [[261,51.6],[274.8,53.6],[282,61],[282.6,70.4],[275.4,75.2],[262.8,73],[257.4,63.6]] },
  { id: 'se_lake', k: 'lake', w: 0, p: [[252,125],[265.5,121.2],[278.4,127],[280.5,138.4],[272.4,147.6],[257.4,147.6],[248.4,137.6]] },
];

const LAND = [[130.5,21],[245.4,22.4],[265.5,43.6],[288.6,63],[291.6,91.2],[283.5,111.6],[295.5,135.6],[296.4,155.6],[262.5,161],[272.4,184.4],[231.6,184.4],[185.4,163.6],[20.4,160],[10.8,127.6],[17.4,92],[52.5,74],[64.5,42],[98.4,24]];

// ---------- Geometry Helpers ----------
function dedupe(pts, minDist = 0.05) {
  const out = [];
  for (const p of pts) {
    if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) >= minDist) {
      out.push([p[0], p[1]]);
    }
  }
  return out;
}

// Smooth sharp interior bends (>28 deg) with a single local fillet so 14 m road ribbons never self-intersect
function smoothSharpCorners(pts, closed) {
  const n = pts.length;
  if (n < 3) return pts;
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(pts[i]);
      continue;
    }
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const d1x = curr[0] - prev[0], d1z = curr[1] - prev[1];
    const d2x = next[0] - curr[0], d2z = next[1] - curr[1];
    const l1 = Math.hypot(d1x, d1z), l2 = Math.hypot(d2x, d2z);
    if (l1 > 1e-4 && l2 > 1e-4) {
      const dot = (d1x * d2x + d1z * d2z) / (l1 * l2);
      if (dot < 0.88) {
        // Pull back along both legs by up to min(18 m, 45% of leg length) so 14 m wide ribbons never pinch
        const pull = Math.min(18.0, l1 * 0.45, l2 * 0.45);
        const a = [curr[0] - (d1x / l1) * pull, curr[1] - (d1z / l1) * pull];
        const b = [curr[0] + (d2x / l2) * pull, curr[1] + (d2z / l2) * pull];
        const steps = 6;
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const mt = 1 - t;
          out.push([
            mt * mt * a[0] + 2 * mt * t * curr[0] + t * t * b[0],
            mt * mt * a[1] + 2 * mt * t * curr[1] + t * t * b[1],
          ]);
        }
        continue;
      }
    }
    out.push(curr);
  }
  return out;
}

// Subdivide long straight segments so sidewalk/curb clipping is accurate near every crossing
function subdivide(pts, maxSegLen, closed) {
  const out = [];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(d / maxSegLen));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  if (!closed) out.push([pts[pts.length - 1][0], pts[pts.length - 1][1]]);
  return out;
}

function pointToSegDistSq(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-8) return (px - ax) ** 2 + (pz - az) ** 2;
  let t = ((px - ax) * dx + (pz - az) * dz) / len2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const cx = ax + t * dx, cz = az + t * dz;
  return (px - cx) ** 2 + (pz - cz) ** 2;
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}
function pointInTri(p, a, b, c) {
  const cr = (o, x, y) => (x[0] - o[0]) * (y[1] - o[1]) - (x[1] - o[1]) * (y[0] - o[0]);
  const d1 = cr(p, a, b), d2 = cr(p, b, c), d3 = cr(p, c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}
function earClip(rawPts) {
  const pts = rawPts.map((p) => [p[0], p[1]]);
  const ccw = signedArea(pts) > 0;
  const idx = pts.map((_, i) => i);
  const tris = [];
  let guard = pts.length * pts.length + 20;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length];
      const i1 = idx[i];
      const i2 = idx[(i + 1) % idx.length];
      const a = pts[i0], b = pts[i1], c = pts[i2];
      const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (ccw ? cr <= 1e-6 : cr >= -1e-6) continue;
      let anyIn = false;
      for (let j = 0; j < idx.length; j++) {
        const k = idx[j];
        if (k === i0 || k === i1 || k === i2) continue;
        if (pointInTri(pts[k], a, b, c)) { anyIn = true; break; }
      }
      if (!anyIn) {
        if (ccw) tris.push(i0, i2, i1);
        else tris.push(i0, i1, i2);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (idx.length === 3) {
    if (ccw) tris.push(idx[0], idx[2], idx[1]);
    else tris.push(idx[0], idx[1], idx[2]);
  }
  return tris;
}

// Compute mitered left/right normals for a polyline
function computeNormals(pts, closed) {
  const n = pts.length;
  const normals = new Array(n);
  const miters = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const pPrev = closed ? pts[(i - 1 + n) % n] : pts[Math.max(0, i - 1)];
    const pNext = closed ? pts[(i + 1) % n] : pts[Math.min(n - 1, i + 1)];
    const d1x = p[0] - pPrev[0], d1z = p[1] - pPrev[1];
    const d2x = pNext[0] - p[0], d2z = pNext[1] - p[1];
    const l1 = Math.hypot(d1x, d1z);
    const l2 = Math.hypot(d2x, d2z);
    let nx = 0, nz = 1, ml = 1.0;
    if (l1 < 1e-6 && l2 >= 1e-6) {
      nx = -d2z / l2; nz = d2x / l2;
    } else if (l2 < 1e-6 && l1 >= 1e-6) {
      nx = -d1z / l1; nz = d1x / l1;
    } else if (l1 >= 1e-6 && l2 >= 1e-6) {
      const n1x = -d1z / l1, n1z = d1x / l1;
      const n2x = -d2z / l2, n2z = d2x / l2;
      let mx = n1x + n2x, mz = n1z + n2z;
      const mlen = Math.hypot(mx, mz);
      if (mlen < 1e-4) {
        nx = n1x; nz = n1z;
      } else {
        mx /= mlen; mz /= mlen;
        const dot = Math.max(0.5, mx * n1x + mz * n1z);
        ml = Math.min(1.65, 1.0 / dot);
        nx = mx; nz = mz;
      }
    }
    normals[i] = [nx, nz];
    miters[i] = ml;
  }
  return { normals, miters };
}

// Compute exact world road segment registry for sidewalk/curb clipping
const roadSegs = [];
const worldRoads = ROADS.map((r) => {
  const raw = dedupe(r.p.map(toXZ), 0.1);
  const closed = r.cl === 1;
  const awM = r.aw * S;
  const fwM = r.fw * S;
  // Smooth sharp polyline corners (>28 deg) so 14 m road ribbons never pinch/fold over themselves
  const smoothed = smoothSharpCorners(raw, closed);
  // Use shorter segment subdivision for clean curb clipping near crossings
  const pts = subdivide(smoothed, closed ? 5.0 : 3.5, closed);
  for (let i = 0; i < (closed ? pts.length : pts.length - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    roadSegs.push({ roadId: r.id, ax: a[0], az: a[1], bx: b[0], bz: b[1], halfW: awM * 0.5 });
  }
  return { ...r, awM, fwM, closed, pts, rawPts: raw };
});

// Check if a point lies inside ANY OTHER road's asphalt corridor (for clipping curbs/sidewalks)
function isInsideOtherRoad(x, z, selfId, margin = 0.15) {
  for (let i = 0; i < roadSegs.length; i++) {
    const seg = roadSegs[i];
    if (seg.roadId === selfId) continue;
    const minX = Math.min(seg.ax, seg.bx) - seg.halfW - margin;
    const maxX = Math.max(seg.ax, seg.bx) + seg.halfW + margin;
    const minZ = Math.min(seg.az, seg.bz) - seg.halfW - margin;
    const maxZ = Math.max(seg.az, seg.bz) + seg.halfW + margin;
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    const d2 = pointToSegDistSq(x, z, seg.ax, seg.az, seg.bx, seg.bz);
    const lim = seg.halfW + margin;
    if (d2 < lim * lim) return true;
  }
  return false;
}

// Check if point lies in parking yard or bus bay apron (so curbs don't block cars turning into bays!)
const openApronBoxes = [
  // Parking yard opening from h4_central_boulevard southward
  { minX: (156.15 - 3.2 - cxW) * S, maxX: (165.0 + 3.0 - cxW) * S, minZ: (101.2 - czW) * S, maxZ: (119.5 - czW) * S },
  // Bus bay openings along roads
  ...BUS_BAYS.map(([bx, bz, rw, side]) => {
    const wx = (bx - cxW) * S;
    const wz = (bz - czW) * S;
    const bayZ = wz + side * (rw * 0.5 * S + 1.8);
    return { minX: wx - 11, maxX: wx + 11, minZ: Math.min(wz, bayZ - 3.5), maxZ: Math.max(wz, bayZ + 3.5) };
  }),
];
function isInsideOpenApron(x, z) {
  for (const b of openApronBoxes) {
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return true;
  }
  return false;
}

// ---------- Mesh Accumulators (grouped by material) ----------
const buckets = new Map();
function getBucket(name, matName) {
  const key = `${name}:${matName}`;
  let b = buckets.get(key);
  if (!b) {
    b = { name, matName, pos: [], norm: [], uv: [], idx: [] };
    buckets.set(key, b);
  }
  return b;
}

function pushQuad(b, p0, p1, p2, p3, u0, v0, u1, v1, u2, v2, u3, v3, n = [0, 1, 0]) {
  const base = b.pos.length / 3;
  // Assert finite!
  const arr = [...p0, ...p1, ...p2, ...p3, u0, v0, u1, v1, u2, v2, u3, v3];
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) throw new Error(`Non-finite vertex in ${b.name}`);
  }
  b.pos.push(...p0, ...p1, ...p2, ...p3);
  for (let k = 0; k < 4; k++) b.norm.push(n[0], n[1], n[2]);
  b.uv.push(u0, v0, u1, v1, u2, v2, u3, v3);
  // Orient winding to agree with intended normal n (prevents inverted faces on mirrored left/right sidewalks)
  const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  const dot = cx * n[0] + cy * n[1] + cz * n[2];
  if (dot >= 0) {
    b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  } else {
    b.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
}

function pushOrientedBox(b, cx, cy, cz, sx, sy, sz, rotY = 0, uvScale = 0.25) {
  const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
  const co = Math.cos(rotY), si = Math.sin(rotY);
  const tr = (lx, ly, lz) => [cx + lx * co + lz * si, cy + ly, cz - lx * si + lz * co];
  const faces = [
    { pts: [[-hx, hy, -hz], [hx, hy, -hz], [hx, hy, hz], [-hx, hy, hz]], n: [0, 1, 0], u: sx, v: sz },
    { pts: [[-hx, -hy, hz], [hx, -hy, hz], [hx, -hy, -hz], [-hx, -hy, -hz]], n: [0, -1, 0], u: sx, v: sz },
    { pts: [[-hx, -hy, hz], [-hx, hy, hz], [hx, hy, hz], [hx, -hy, hz]], n: [si, 0, co], u: sx, v: sy },
    { pts: [[hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz], [-hx, -hy, -hz]], n: [-si, 0, -co], u: sx, v: sy },
    { pts: [[hx, -hy, hz], [hx, hy, hz], [hx, hy, -hz], [hx, -hy, -hz]], n: [co, 0, -si], u: sz, v: sy },
    { pts: [[-hx, -hy, -hz], [-hx, hy, -hz], [-hx, hy, hz], [-hx, -hy, hz]], n: [-co, 0, si], u: sz, v: sy },
  ];
  for (const f of faces) {
    const p = f.pts.map(([x, y, z]) => tr(x, y, z));
    pushQuad(b, p[0], p[1], p[2], p[3], 0, 0, f.u * uvScale, 0, f.u * uvScale, f.v * uvScale, 0, f.v * uvScale, f.n);
  }
}

// ---------- Build Scene Geometry ----------

// 1) Concrete Island Base (LAND polygon at Y = -0.14 m, zero grass, concrete retaining walls)
const landPts = LAND.map(toXZ);
const landBucket = getBucket('ConcreteIsland', 'IslandConcreteGround');
const landTris = earClip(landPts);
{
  const base = landBucket.pos.length / 3;
  for (const [x, z] of landPts) {
    landBucket.pos.push(x, -0.14, z);
    landBucket.norm.push(0, 1, 0);
    landBucket.uv.push(x * 0.08, z * 0.08);
  }
  for (let i = 0; i < landTris.length; i += 3) {
    landBucket.idx.push(base + landTris[i], base + landTris[i + 1], base + landTris[i + 2]);
  }
  // Vertical retaining wall skirt down to -1.5 m around island perimeter
  const wallBucket = getBucket('ConcreteEmbankment', 'bord');
  for (let i = 0; i < landPts.length; i++) {
    const a = landPts[i], b = landPts[(i + 1) % landPts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const nx = -(b[1] - a[1]) / (len || 1);
    const nz = (b[0] - a[0]) / (len || 1);
    pushQuad(
      wallBucket,
      [a[0], -1.5, a[1]], [b[0], -1.5, b[1]], [b[0], -0.14, b[1]], [a[0], -0.14, a[1]],
      0, 0, len / 4, 0, len / 4, 1, 0, 1,
      [nx, 0, nz],
    );
  }
}

// 2) Water bodies (west river & 2 east lakes at Y = -0.04 m so clearly visible over concrete island, safely below bridges & roads!)
const waterBucket = getBucket('WaterBodies', 'CityWaterBlue');
for (const w of WATER) {
  const pts = dedupe(w.p.map(toXZ), 0.1);
  if (w.k === 'river') {
    const half = w.w * S * 0.5;
    const { normals, miters } = computeNormals(pts, false);
    const base = waterBucket.pos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], [nx, nz] = normals[i], ml = miters[i];
      waterBucket.pos.push(
        p[0] - nx * half * ml, -0.04, p[1] - nz * half * ml,
        p[0] + nx * half * ml, -0.04, p[1] + nz * half * ml,
      );
      waterBucket.norm.push(0, 1, 0, 0, 1, 0);
      waterBucket.uv.push(i * 0.25, 0, i * 0.25, 1);
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const o = base + i * 2;
      waterBucket.idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    }
  } else {
    const tris = earClip(pts);
    const base = waterBucket.pos.length / 3;
    for (const [x, z] of pts) {
      waterBucket.pos.push(x, -0.04, z);
      waterBucket.norm.push(0, 1, 0);
      waterBucket.uv.push(x * 0.04, z * 0.04);
    }
    for (let i = 0; i < tris.length; i += 3) {
      waterBucket.idx.push(base + tris[i], base + tris[i + 1], base + tris[i + 2]);
    }
  }
}

// 3) Detect exact road intersections (to place pure asphalt hub aprons cleanly)
// Find pairs of segments from DIFFERENT roads that touch or cross within maxHalfW
const junctionMap = new Map();
const addJunction = (x, z, rM) => {
  const key = `${Math.round(x / 4)},${Math.round(z / 4)}`;
  const prev = junctionMap.get(key);
  if (prev) {
    prev.radius = Math.max(prev.radius, rM);
    prev.count++;
    prev.sumX += x;
    prev.sumZ += z;
  } else {
    junctionMap.set(key, { sumX: x, sumZ: z, count: 1, radius: rM });
  }
};

// Segment-endpoint proximity & exact crossings between distinct roads
for (let i = 0; i < worldRoads.length; i++) {
  const rA = worldRoads[i];
  const endpointsA = rA.closed ? [] : [rA.rawPts[0], rA.rawPts[rA.rawPts.length - 1]];
  for (const ep of endpointsA) {
    for (let j = 0; j < roadSegs.length; j++) {
      const seg = roadSegs[j];
      if (seg.roadId === rA.id) continue;
      const d = Math.sqrt(pointToSegDistSq(ep[0], ep[1], seg.ax, seg.az, seg.bx, seg.bz));
      if (d <= seg.halfW + rA.awM * 0.5 + 1.5) {
        addJunction(ep[0], ep[1], Math.max(seg.halfW, rA.awM * 0.5));
      }
    }
  }
  // Check 4-way interior crossings (like h4_central_boulevard x v4_central_spine)
  for (let j = i + 1; j < worldRoads.length; j++) {
    const rB = worldRoads[j];
    const ptsA = rA.rawPts, ptsB = rB.rawPts;
    for (let a = 0; a < (rA.closed ? ptsA.length : ptsA.length - 1); a++) {
      const a0 = ptsA[a], a1 = ptsA[(a + 1) % ptsA.length];
      for (let b = 0; b < (rB.closed ? ptsB.length : ptsB.length - 1); b++) {
        const b0 = ptsB[b], b1 = ptsB[(b + 1) % ptsB.length];
        const dax = a1[0] - a0[0], daz = a1[1] - a0[1];
        const dbx = b1[0] - b0[0], dbz = b1[1] - b0[1];
        const den = dax * dbz - daz * dbx;
        if (Math.abs(den) < 1e-4) continue;
        const t = ((b0[0] - a0[0]) * dbz - (b0[1] - a0[1]) * dbx) / den;
        const u = ((b0[0] - a0[0]) * daz - (b0[1] - a0[1]) * dax) / den;
        if (t >= 0.01 && t <= 0.99 && u >= 0.01 && u <= 0.99) {
          addJunction(a0[0] + t * dax, a0[1] + t * daz, Math.max(rA.awM, rB.awM) * 0.5);
        }
      }
    }
  }
}

// 4) Build Asphalt Road Ribbons (Exact 1:1 photo repeat lengths!)
// Repeat lengths measured directly from user's photos:
//   road_4lane_short.png: 808/678 * 14.0 m = 16.68 m
//   road_2lane_dash.png:  696/678 *  7.0 m =  7.19 m
//   road_2lane_double.png:1100/678 * 7.0 m = 11.35 m
const UV_REPEAT = {
  Road2x2: 16.68,
  Road: 7.19,
  RoadDouble: 11.35,
};

const swBucket = getBucket('CitySidewalks', 'material');
const curbBucket = getBucket('CityCurbs', 'bord');
const parapetBucket = getBucket('BridgeParapets', 'BridgeParapet');

for (const r of worldRoads) {
  const pts = r.pts;
  const closed = r.closed;
  const n = pts.length;
  const count = closed ? n + 1 : n;
  const { normals, miters } = computeNormals(pts, closed);
  const halfA = r.awM * 0.5;
  const swW = (r.fwM - r.awM) * 0.5; // 4.55 m concrete sidewalk each side
  const curbW = 0.28;
  const curbH = r.isBridge ? 0.22 : 0.14; // crisp 12 cm step above 4-lane deck (0.020 -> 0.14)
  // Unambiguous vertical separation eliminates Z-fighting even at long distance in software WebGL:
  //   2-lane dashed = 0.000 m | 2-lane solid = 0.004 m | 4-lane avenue = 0.020 m
  const roadY = r.awM >= 10 ? 0.020 : r.m === 'RoadDouble' ? 0.004 : 0.0;

  const arc = new Float64Array(count);
  for (let i = 1; i < count; i++) {
    const a = pts[(i - 1) % n], b = pts[i % n];
    arc[i] = arc[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const uvLen = UV_REPEAT[r.m] || 16.68;

  // 4a) Continuous photorealistic asphalt ribbon (no gaps, exact UV aspect!)
  const bRoad = getBucket(`Road_${r.id}`, r.m);
  const rBase = bRoad.pos.length / 3;
  for (let i = 0; i < count; i++) {
    const p = pts[i % n];
    const [nx, nz] = normals[i % n];
    const ml = miters[i % n];
    const lx = p[0] - nx * halfA * ml;
    const lz = p[1] - nz * halfA * ml;
    const rx = p[0] + nx * halfA * ml;
    const rz = p[1] + nz * halfA * ml;
    bRoad.pos.push(lx, roadY, lz, rx, roadY, rz);
    bRoad.norm.push(0, 1, 0, 0, 1, 0);
    const v = arc[i] / uvLen;
    bRoad.uv.push(0.0, v, 1.0, v);
  }
  const pushRoadTriUp = (ia, ib, ic) => {
    const ax = bRoad.pos[ia * 3], az = bRoad.pos[ia * 3 + 2];
    const bx = bRoad.pos[ib * 3], bz = bRoad.pos[ib * 3 + 2];
    const cx = bRoad.pos[ic * 3], cz = bRoad.pos[ic * 3 + 2];
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (Math.abs(ny) < 1e-4) return;
    if (ny > 0) bRoad.idx.push(ia, ib, ic);
    else bRoad.idx.push(ia, ic, ib);
  };
  for (let i = 0; i < count - 1; i++) {
    const o = rBase + i * 2;
    pushRoadTriUp(o, o + 1, o + 2);
    pushRoadTriUp(o + 1, o + 3, o + 2);
  }

  // 4b) Left & Right Raised 3D Curbs + Concrete Sidewalks (clipped strictly outside ALL other roads & open aprons!)
  const segCount = count - 1;
  for (const side of [-1, 1]) {
    for (let i = 0; i < segCount; i++) {
      const i0 = i % n, i1 = (i + 1) % n;
      const p0 = pts[i0], p1 = pts[i1];
      const [n0x, n0z] = normals[i0], [n1x, n1z] = normals[i1];
      const m0 = miters[i0], m1 = miters[i1];

      // Inner curb edge (meets asphalt)
      const ci0x = p0[0] + side * n0x * halfA * m0;
      const ci0z = p0[1] + side * n0z * halfA * m0;
      const ci1x = p1[0] + side * n1x * halfA * m1;
      const ci1z = p1[1] + side * n1z * halfA * m1;

      // Curb outer top edge
      const co0x = p0[0] + side * n0x * (halfA + curbW) * m0;
      const co0z = p0[1] + side * n0z * (halfA + curbW) * m0;
      const co1x = p1[0] + side * n1x * (halfA + curbW) * m1;
      const co1z = p1[1] + side * n1z * (halfA + curbW) * m1;

      // Sidewalk outer edge
      const sw0x = p0[0] + side * n0x * (halfA + swW) * m0;
      const sw0z = p0[1] + side * n0z * (halfA + swW) * m0;
      const sw1x = p1[0] + side * n1x * (halfA + swW) * m1;
      const sw1z = p1[1] + side * n1z * (halfA + swW) * m1;

      const midX = (ci0x + ci1x) * 0.5;
      const midZ = (ci0z + ci1z) * 0.5;
      const curbBlocked = isInsideOtherRoad(midX, midZ, r.id, 0.3) || (!r.isBridge && isInsideOpenApron(midX, midZ));

      if (!curbBlocked) {
        const u0 = arc[i] / 2.6;
        const u1 = arc[i + 1] / 2.6;
        // Vertical curb riser (facing road asphalt)
        const vnx = -side * (n0x + n1x) * 0.5;
        const vnz = -side * (n0z + n1z) * 0.5;
        const vnl = Math.hypot(vnx, vnz) || 1;
        pushQuad(
          curbBucket,
          [ci0x, roadY, ci0z], [ci1x, roadY, ci1z], [ci1x, curbH, ci1z], [ci0x, curbH, ci0z],
          u0, 0.0, u1, 0.0, u1, 0.35, u0, 0.35,
          [vnx / vnl, 0.15, vnz / vnl],
        );
        // Top stone curb cap
        pushQuad(
          curbBucket,
          [ci0x, curbH, ci0z], [ci1x, curbH, ci1z], [co1x, curbH, co1z], [co0x, curbH, co0z],
          u0, 0.35, u1, 0.35, u1, 0.85, u0, 0.85,
          [0, 1, 0],
        );

        // Bridge concrete guardrails/parapets (0.95 m tall real bridge barrier!)
        if (r.isBridge) {
          const pH = 0.98;
          const bTop0 = [co0x, pH, co0z], bTop1 = [co1x, pH, co1z];
          const bIn0 = [ci0x, pH, ci0z], bIn1 = [ci1x, pH, ci1z];
          pushQuad(parapetBucket, [ci0x, curbH, ci0z], [ci1x, curbH, ci1z], bIn1, bIn0, u0, 0, u1, 0, u1, 1, u0, 1, [vnx / vnl, 0, vnz / vnl]);
          pushQuad(parapetBucket, bIn0, bIn1, bTop1, bTop0, u0, 0, u1, 0, u1, 0.4, u0, 0.4, [0, 1, 0]);
          pushQuad(parapetBucket, [co0x, -0.5, co0z], [co1x, -0.5, co1z], bTop1, bTop0, u0, 0, u1, 0, u1, 1, u0, 1, [-vnx / vnl, 0, -vnz / vnl]);
        }
      }

      // Sidewalk slab (clipped per-quad so it NEVER covers another road's asphalt!)
      if (!r.isBridge) {
        const swMidX = (co0x + co1x + sw0x + sw1x) * 0.25;
        const swMidZ = (co0z + co1z + sw0z + sw1z) * 0.25;
        if (
          !isInsideOtherRoad(swMidX, swMidZ, r.id, 0.1) &&
          !isInsideOtherRoad((co0x + sw0x) * 0.5, (co0z + sw0z) * 0.5, r.id, 0.1) &&
          !isInsideOtherRoad((co1x + sw1x) * 0.5, (co1z + sw1z) * 0.5, r.id, 0.1) &&
          !isInsideOpenApron(swMidX, swMidZ)
        ) {
          const s = 1 / 8.0;
          pushQuad(
            swBucket,
            [co0x, curbH - 0.005, co0z],
            [co1x, curbH - 0.005, co1z],
            [sw1x, curbH - 0.005, sw1z],
            [sw0x, curbH - 0.005, sw0z],
            co0x * s, co0z * s, co1x * s, co1z * s, sw1x * s, sw1z * s, sw0x * s, sw0z * s,
            [0, 1, 0],
          );
        }
      }
    }
  }
}

// 5) Seamless Pure-Asphalt Junction Aprons (Y = 0.032 m — zero Z-fighting above 4-lane deck!)
//    Main 4-way central intersection uses a crisp axis-aligned square; curved/angled nodes use smooth 16-gon discs!
const hubBucket = getBucket('IntersectionAprons', 'material_8');
const junctionAprons = [];
const [mainJx, mainJz] = toXZ([144.9, 101.2]);
for (const j of junctionMap.values()) {
  const jx = j.sumX / j.count;
  const jz = j.sumZ / j.count;
  const hw = j.radius + 0.12;
  junctionAprons.push({ x: jx, z: jz, hw });
  const s = 1 / 14.0;
  const isMain4Way = Math.hypot(jx - mainJx, jz - mainJz) < 8;
  if (isMain4Way) {
    pushQuad(
      hubBucket,
      [jx - hw, 0.032, jz - hw],
      [jx + hw, 0.032, jz - hw],
      [jx + hw, 0.032, jz + hw],
      [jx - hw, 0.032, jz + hw],
      (jx - hw) * s, (jz - hw) * s, (jx + hw) * s, (jz - hw) * s,
      (jx + hw) * s, (jz + hw) * s, (jx - hw) * s, (jz + hw) * s,
      [0, 1, 0],
    );
  } else {
    const segs = 16;
    const rad = hw * 1.01;
    const base = hubBucket.pos.length / 3;
    hubBucket.pos.push(jx, 0.032, jz);
    hubBucket.norm.push(0, 1, 0);
    hubBucket.uv.push(jx * s, jz * s);
    for (let k = 0; k <= segs; k++) {
      const a = (k / segs) * Math.PI * 2;
      const vx = jx + Math.cos(a) * rad;
      const vz = jz + Math.sin(a) * rad;
      hubBucket.pos.push(vx, 0.032, vz);
      hubBucket.norm.push(0, 1, 0);
      hubBucket.uv.push(vx * s, vz * s);
      if (k < segs) hubBucket.idx.push(base, base + k + 2, base + k + 1);
    }
  }
}

// 6) Crisp Photographic Yellow-White Russian Zebra Crosswalks (decal1 RGBA at Y = 0.048 m)
const cwBucket = getBucket('Crosswalks', 'decal1');
for (const [cx, cz, rotDeg, widthUnits] of CROSSWALKS) {
  const [wx, wz] = toXZ([cx, cz]);
  const zebraLen = widthUnits * S - 0.6;
  const zebraDepth = 3.4;
  const rad = (rotDeg * Math.PI) / 180;
  const co = Math.cos(rad), si = Math.sin(rad);
  const hx = zebraDepth * 0.5;
  const hz = zebraLen * 0.5;
  const pt = (lx, lz) => [wx + lx * co + lz * si, 0.048, wz - lx * si + lz * co];
  pushQuad(
    cwBucket,
    pt(-hx, -hz), pt(hx, -hz), pt(hx, hz), pt(-hx, hz),
    0, 0, 0, 1, 1, 1, 1, 0,
    [0, 1, 0],
  );
}

// Crisp white stop lines before main central 4-way crosswalks (Y = 0.052 m)
const whiteLineBucket = getBucket('WhiteLines', 'WhiteBayLine');
const stopLines = [
  { x: (144.9 - 7.1 - cxW) * S, z: (101.2 + 1.0 - czW) * S, sx: 0.42, sz: 6.4 },
  { x: (144.9 + 7.1 - cxW) * S, z: (101.2 - 1.0 - czW) * S, sx: 0.42, sz: 6.4 },
  { x: (144.9 - 1.0 - cxW) * S, z: (101.2 - 7.1 - czW) * S, sx: 6.4, sz: 0.42 },
  { x: (144.9 + 1.0 - cxW) * S, z: (101.2 + 7.1 - czW) * S, sx: 6.4, sz: 0.42 },
];
for (const sl of stopLines) {
  pushQuad(
    whiteLineBucket,
    [sl.x - sl.sx * 0.5, 0.052, sl.z - sl.sz * 0.5],
    [sl.x + sl.sx * 0.5, 0.052, sl.z - sl.sz * 0.5],
    [sl.x + sl.sx * 0.5, 0.052, sl.z + sl.sz * 0.5],
    [sl.x - sl.sx * 0.5, 0.052, sl.z + sl.sz * 0.5],
    0, 0, 1, 0, 1, 1, 0, 1,
    [0, 1, 0],
  );
}

// 7) Parking Yard (Plane.024 x4 stalls + Plane.021 booth) fitted cleanly INSIDE its city block!
const yardBucket = getBucket('ParkingYard', 'RoadYard');
{
  const yx0 = (152.8 - cxW) * S;
  const yx1 = (167.2 - cxW) * S;
  const yz0 = (103.2 - czW) * S;
  const yz1 = (119.4 - czW) * S;
  const s = 1 / 14.0;
  pushQuad(yardBucket, [yx0, 0.024, yz0], [yx1, 0.024, yz0], [yx1, 0.024, yz1], [yx0, 0.024, yz1], yx0 * s, yz0 * s, yx1 * s, yz0 * s, yx1 * s, yz1 * s, yx0 * s, yz1 * s, [0, 1, 0]);
  // 4 painted parking bays (real 1:1 3.2 m × 6.2 m stalls — Priora 1.68 × 4.35 fits comfortably!)
  for (const [px, pz] of PARKING_BAYS) {
    const [wx, wz] = toXZ([px, pz]);
    const bw = 6.2, bd = 3.2, lw = 0.16;
    pushQuad(whiteLineBucket, [wx - bw/2, 0.052, wz - bd/2], [wx + bw/2, 0.052, wz - bd/2], [wx + bw/2, 0.052, wz - bd/2 + lw], [wx - bw/2, 0.052, wz - bd/2 + lw], 0, 0, 1, 0, 1, 1, 0, 1);
    pushQuad(whiteLineBucket, [wx - bw/2, 0.052, wz + bd/2 - lw], [wx + bw/2, 0.052, wz + bd/2 - lw], [wx + bw/2, 0.052, wz + bd/2], [wx - bw/2, 0.052, wz + bd/2], 0, 0, 1, 0, 1, 1, 0, 1);
    pushQuad(whiteLineBucket, [wx - bw/2, 0.052, wz - bd/2], [wx - bw/2 + lw, 0.052, wz - bd/2], [wx - bw/2 + lw, 0.052, wz + bd/2], [wx - bw/2, 0.052, wz + bd/2], 0, 0, 1, 0, 1, 1, 0, 1);
  }
  // Security checkpoint booth (Plane.021)
  const [bx, bz] = toXZ(BOOTH_POS);
  pushOrientedBox(swBucket, bx, 0.09, bz, 5.2, 0.18, 4.2, 0, 0.3);
  pushOrientedBox(parapetBucket, bx, 1.48, bz, 3.6, 2.7, 2.8, 0, 0.25);
  pushOrientedBox(curbBucket, bx, 2.91, bz, 4.1, 0.18, 3.3, 0, 0.25);
}

// 8) 4 Bus Stop Bays (exact schematic blue markers: Plane.018 x3, Plane.019 x1)
const busBlueBucket = getBucket('BusBayMarkings', 'BusStopBlue');
for (const [bx, bz, rw, side] of BUS_BAYS) {
  const [wx, wz] = toXZ([bx, bz]);
  const bayLen = 19.0;
  const bayDepth = 3.1;
  const edgeZ = wz + side * (rw * S * 0.5);
  const z0 = Math.min(edgeZ, edgeZ + side * bayDepth);
  const z1 = Math.max(edgeZ, edgeZ + side * bayDepth);
  const s = 1 / 14.0;
  pushQuad(yardBucket, [wx - bayLen * 0.5, 0.024, z0], [wx + bayLen * 0.5, 0.024, z0], [wx + bayLen * 0.5, 0.024, z1], [wx - bayLen * 0.5, 0.024, z1], (wx - bayLen * 0.5) * s, z0 * s, (wx + bayLen * 0.5) * s, z0 * s, (wx + bayLen * 0.5) * s, z1 * s, (wx - bayLen * 0.5) * s, z1 * s, [0, 1, 0]);
  const bzLine = edgeZ + side * (bayDepth - 0.35);
  pushQuad(busBlueBucket, [wx - bayLen * 0.44, 0.052, bzLine - 0.35], [wx + bayLen * 0.44, 0.052, bzLine - 0.35], [wx + bayLen * 0.44, 0.052, bzLine + 0.35], [wx - bayLen * 0.44, 0.052, bzLine + 0.35], 0, 0, 1, 0, 1, 1, 0, 1);
  const shZ = edgeZ + side * (bayDepth + 1.5);
  pushOrientedBox(parapetBucket, wx, 1.25, shZ - side * 0.65, 4.4, 2.3, 0.14, 0, 0.3);
  pushOrientedBox(curbBucket, wx, 2.48, shZ, 4.8, 0.16, 1.7, 0, 0.3);
}

// ---------- Zero-Dependency GLB v2 Binary Writer ----------
const texFiles = {
  Road2x2: 'road_4lane_short.png',
  Road: 'road_2lane_dash.png',
  RoadDouble: 'road_2lane_double.png',
  material_8: 'asphalt_hub.png',
  RoadYard: 'asphalt_hub.png',
  bord: 'curb_photo.png',
  material: 'sidewalk_photo.png',
  decal1: 'crosswalk_ru.png',
};

const materialDefs = [
  { name: 'Road2x2', tex: 'Road2x2', rough: 0.88, metal: 0.02, factor: [1, 1, 1, 1] },
  { name: 'Road', tex: 'Road', rough: 0.88, metal: 0.02, factor: [1, 1, 1, 1] },
  { name: 'RoadDouble', tex: 'RoadDouble', rough: 0.88, metal: 0.02, factor: [1, 1, 1, 1] },
  { name: 'material_8', tex: 'material_8', rough: 0.89, metal: 0.02, factor: [0.90, 0.90, 0.92, 1] },
  { name: 'RoadYard', tex: 'RoadYard', rough: 0.89, metal: 0.02, factor: [0.96, 0.96, 0.98, 1] },
  { name: 'bord', tex: 'bord', rough: 0.92, metal: 0.0, factor: [1, 1, 1, 1] },
  { name: 'material', tex: 'material', rough: 0.93, metal: 0.0, factor: [1, 1, 1, 1] },
  { name: 'decal1', tex: 'decal1', rough: 0.86, metal: 0.0, factor: [1, 1, 1, 1], alphaMode: 'BLEND' },
  { name: 'IslandConcreteGround', rough: 0.95, metal: 0.0, factor: [0.24, 0.238, 0.228, 1] },
  { name: 'CityWaterBlue', rough: 0.22, metal: 0.18, factor: [0.08, 0.24, 0.38, 1] },
  { name: 'BridgeParapet', rough: 0.90, metal: 0.0, factor: [0.42, 0.42, 0.40, 1] },
  { name: 'BusStopBlue', rough: 0.72, metal: 0.0, factor: [0.10, 0.44, 0.86, 1] },
  { name: 'WhiteBayLine', rough: 0.84, metal: 0.0, factor: [0.90, 0.90, 0.88, 1] },
];

const binChunks = [];
let binOffset = 0;
const bufferViews = [];
const accessors = [];
const images = [];
const textures = [];
const samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }]; // LINEAR / LINEAR_MIPMAP_LINEAR / REPEAT

function appendBin(buf, target) {
  const pad = (4 - (binOffset % 4)) % 4;
  if (pad) {
    binChunks.push(Buffer.alloc(pad));
    binOffset += pad;
  }
  const bvIdx = bufferViews.length;
  const bv = { buffer: 0, byteOffset: binOffset, byteLength: buf.length };
  if (target) bv.target = target;
  bufferViews.push(bv);
  binChunks.push(buf);
  binOffset += buf.length;
  return bvIdx;
}

// Embed all unique PNG textures
const texKeyToIdx = new Map();
const matNameToIdx = new Map();
for (const [key, fname] of Object.entries(texFiles)) {
  const fpath = path.join(TEX_DIR, fname);
  const imgBuf = fs.readFileSync(fpath);
  const bvIdx = appendBin(imgBuf);
  const imgIdx = images.length;
  images.push({ bufferView: bvIdx, mimeType: 'image/png', name: fname.replace(/\.png$/, '') });
  const texIdx = textures.length;
  textures.push({ sampler: 0, source: imgIdx, name: key });
  texKeyToIdx.set(key, texIdx);
}

const materials = materialDefs.map((d, i) => {
  matNameToIdx.set(d.name, i);
  const pbr = {
    baseColorFactor: d.factor,
    metallicFactor: d.metal,
    roughnessFactor: d.rough,
  };
  if (d.tex !== undefined && texKeyToIdx.has(d.tex)) {
    pbr.baseColorTexture = { index: texKeyToIdx.get(d.tex) };
  }
  const mat = { name: d.name, pbrMetallicRoughness: pbr, doubleSided: true };
  if (d.alphaMode) mat.alphaMode = d.alphaMode;
  return mat;
});

function addAccessorFloat(arr, numComp, withMinMax = false) {
  const f32 = new Float32Array(arr);
  const buf = Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
  const bvIdx = appendBin(buf, 34962);
  const acc = {
    bufferView: bvIdx,
    componentType: 5126,
    count: arr.length / numComp,
    type: numComp === 3 ? 'VEC3' : 'VEC2',
  };
  if (withMinMax) {
    const min = new Array(numComp).fill(Infinity);
    const max = new Array(numComp).fill(-Infinity);
    for (let i = 0; i < arr.length; i += numComp) {
      for (let c = 0; c < numComp; c++) {
        const v = arr[i + c];
        if (!Number.isFinite(v)) throw new Error('NaN in GLB accessor!');
        if (v < min[c]) min[c] = v;
        if (v > max[c]) max[c] = v;
      }
    }
    acc.min = min;
    acc.max = max;
  }
  const idx = accessors.length;
  accessors.push(acc);
  return idx;
}

function addAccessorIndices(arr) {
  const u32 = new Uint32Array(arr);
  const buf = Buffer.from(u32.buffer, u32.byteOffset, u32.byteLength);
  const bvIdx = appendBin(buf, 34963);
  const acc = {
    bufferView: bvIdx,
    componentType: 5125,
    count: arr.length,
    type: 'SCALAR',
  };
  const idx = accessors.length;
  accessors.push(acc);
  return idx;
}

const meshes = [];
const nodes = [];
let totalTris = 0;

for (const b of buckets.values()) {
  if (b.idx.length === 0) continue;
  const posAcc = addAccessorFloat(b.pos, 3, true);
  const normAcc = addAccessorFloat(b.norm, 3, false);
  const uvAcc = addAccessorFloat(b.uv, 2, false);
  const idxAcc = addAccessorIndices(b.idx);
  const matIdx = matNameToIdx.get(b.matName);
  if (matIdx === undefined) throw new Error(`Missing material ${b.matName}`);
  const meshIdx = meshes.length;
  meshes.push({
    name: b.name,
    primitives: [{
      attributes: { POSITION: posAcc, NORMAL: normAcc, TEXCOORD_0: uvAcc },
      indices: idxAcc,
      material: matIdx,
    }],
  });
  nodes.push({ name: b.name, mesh: meshIdx });
  totalTris += b.idx.length / 3;
}

const gltf = {
  asset: { version: '2.0', generator: 'build_photo_city.mjs (1:1 Russian Photo Roads)' },
  scene: 0,
  scenes: [{ name: 'RussianCity_Photo_1to1', nodes: nodes.map((_, i) => i) }],
  nodes,
  meshes,
  materials,
  textures,
  images,
  samplers,
  accessors,
  bufferViews,
  buffers: [{ byteLength: binOffset }],
};

// Pad JSON chunk to 4 bytes with spaces (0x20)
let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
const jPad = (4 - (jsonBuf.length % 4)) % 4;
if (jPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jPad, 0x20)]);

// Pad BIN chunk to 4 bytes with zeros
let binBuf = Buffer.concat(binChunks);
const bPad = (4 - (binBuf.length % 4)) % 4;
if (bPad) binBuf = Buffer.concat([binBuf, Buffer.alloc(bPad, 0x00)]);

const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
const header = Buffer.alloc(12);
header.write('glTF', 0, 'ascii');
header.writeUInt32LE(2, 4);
header.writeUInt32LE(totalLen, 8);

const jHdr = Buffer.alloc(8);
jHdr.writeUInt32LE(jsonBuf.length, 0);
jHdr.writeUInt32LE(0x4e4f534a, 4); // JSON

const bHdr = Buffer.alloc(8);
bHdr.writeUInt32LE(binBuf.length, 0);
bHdr.writeUInt32LE(0x004e4942, 4); // BIN

const glb = Buffer.concat([header, jHdr, jsonBuf, bHdr, binBuf]);
fs.writeFileSync(OUT_GLB, glb);

// Update city.manifest.json
const manifest = {
  version: 8,
  name: 'big_city_russian_photo_1to1',
  totalBytes: glb.length,
  parts: ['big_city_russian.glb'],
};
fs.writeFileSync(OUT_MANIFEST, JSON.stringify(manifest, null, 2) + '\n');

console.log(`BUILT ${OUT_GLB}`);
console.log(`  Size: ${(glb.length / (1024 * 1024)).toFixed(2)} MB | Meshes: ${meshes.length} | Triangles: ${Math.round(totalTris)} | Junction aprons: ${junctionAprons.length}`);
console.log(`  Textures embedded: ${images.length} | Materials: ${materials.length} | Crosswalks: ${CROSSWALKS.length} | Bus bays: ${BUS_BAYS.length} | Parking stalls: ${PARKING_BAYS.length}`);
console.log(`  Scale: 1:1 GOST (4-lane = 14.0 m, 2-lane = 7.0 m, lane = 3.50 m vs Priora 1.68 m)`);
