/**
 * Точные столкновения со стенами: треугольники walls_* режутся горизонтальной
 * плоскостью на высоте кузова, полученные отрезки выталкивают прямоугольник машины.
 */
const CELL = 4;
const SLICE_HEIGHTS = [0.31, 0.7, 1.12]; // метры над дорогой под машиной

const keyOf = (x: number, z: number) => x * 65536 + z;
export interface WallMesh {
  marks: Uint32Array;
  epoch: number;
  segment: Float64Array;
  result: {hit: boolean; pushX: number; pushZ: number; normalX: number; normalZ: number};
  tris: Float32Array; // 9 чисел на треугольник, мировые координаты
  cells: Map<number, number[]>;
}

/** Оставляет только крутые грани (стены) и раскладывает их по сетке. Массив переписывается на месте. */
export function createWallMesh(source: Float32Array): WallMesh {
  const cells = new Map<number, number[]>();
  let n = 0;
  for (let i = 0; i + 8 < source.length; i += 9) {
    const ax = source[i],
      ay = source[i + 1],
      az = source[i + 2];
    const bx = source[i + 3],
      by = source[i + 4],
      bz = source[i + 5];
    const cx = source[i + 6],
      cy = source[i + 7],
      cz = source[i + 8];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6 || Math.abs(ny) > 0.6 * len) continue;
    if (n !== i) source.copyWithin(n, i, i + 9);
    const x1 = Math.floor(Math.max(ax, bx, cx) / CELL);
    const z1 = Math.floor(Math.max(az, bz, cz) / CELL);
    for (let gx = Math.floor(Math.min(ax, bx, cx) / CELL); gx <= x1; gx++) {
      for (let gz = Math.floor(Math.min(az, bz, cz) / CELL); gz <= z1; gz++) {
        const key = keyOf(gx, gz);
        const list = cells.get(key);
        if (list) list.push(n);
        else cells.set(key, [n]);
      }
    }
    n += 9;
  }
  return {
    tris: n < source.length * 0.8 ? source.slice(0, n) : source.subarray(0, n),
    cells,
    marks: new Uint32Array(n / 9),
    epoch: 0,
    segment: new Float64Array(4),
    result: {hit: false, pushX: 0, pushZ: 0, normalX: 0, normalZ: 0},
  };
}

export function resolveWallMesh(
  mesh: WallMesh,
  posX: number,
  posZ: number,
  fwdX: number,
  fwdZ: number,
  leftX: number,
  leftZ: number,
  halfWidth: number,
  halfLength: number,
  baseY: number,
) {
  const fl = Math.hypot(fwdX, fwdZ) || 1;
  const ll = Math.hypot(leftX, leftZ) || 1;
  const fx = fwdX / fl,
    fz = fwdZ / fl,
    lx = leftX / ll,
    lz = leftZ / ll;
  const reach = Math.hypot(halfWidth, halfLength) + 0.5;
  const t = mesh.tris;

  let cx = posX,
    cz = posZ,
    hit = false;
  const seg = mesh.segment;
  // Repeat only after penetration, so clearing one wall cannot push us into its neighbour.
  for (let pass = 0; pass < 3; pass++) {
    if (++mesh.epoch >= 0xffffffff) {
      mesh.marks.fill(0);
      mesh.epoch = 1;
    }
    const startX = cx,
      startZ = cz;

    for (let gx = Math.floor((posX - reach) / CELL); gx <= Math.floor((posX + reach) / CELL); gx++) {
      for (let gz = Math.floor((posZ - reach) / CELL); gz <= Math.floor((posZ + reach) / CELL); gz++) {
        const bucket = mesh.cells.get(keyOf(gx, gz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const o = bucket[i],
            id = o / 9;
          if (mesh.marks[id] === mesh.epoch) continue;
          mesh.marks[id] = mesh.epoch;
          if (
            Math.max(t[o + 1], t[o + 4], t[o + 7]) < baseY + SLICE_HEIGHTS[0] ||
            Math.min(t[o + 1], t[o + 4], t[o + 7]) > baseY + SLICE_HEIGHTS[2]
          )
            continue;
          for (const h of SLICE_HEIGHTS) {
            const y = baseY + h;
            let found = 0;
            for (let e = 0; e < 3 && found < 2; e++) {
              const p = o + e * 3,
                q = o + ((e + 1) % 3) * 3;
              if (t[p + 1] > y === t[q + 1] > y) continue;
              const k = (y - t[p + 1]) / (t[q + 1] - t[p + 1]);
              seg[found * 2] = t[p] + (t[q] - t[p]) * k;
              seg[found * 2 + 1] = t[p + 2] + (t[q + 2] - t[p + 2]) * k;
              found++;
            }
            if (found < 2) continue;

            // отрезок в осях машины: u вбок, v вперёд
            const au = (seg[0] - cx) * lx + (seg[1] - cz) * lz;
            const av = (seg[0] - cx) * fx + (seg[1] - cz) * fz;
            const bu = (seg[2] - cx) * lx + (seg[3] - cz) * lz;
            const bv = (seg[2] - cx) * fx + (seg[3] - cz) * fz;
            const du = bu - au,
              dv = bv - av;
            const len = Math.hypot(du, dv);
            if (len < 1e-4) continue;
            const nu = -dv / len,
              nv = du / len;
            const d = au * nu + av * nv;
            const overN = halfWidth * Math.abs(nu) + halfLength * Math.abs(nv) - Math.abs(d);
            const plusU = Math.max(au, bu) + halfWidth,
              minusU = halfWidth - Math.min(au, bu);
            const plusV = Math.max(av, bv) + halfLength,
              minusV = halfLength - Math.min(av, bv);
            const overU = Math.min(plusU, minusU),
              overV = Math.min(plusV, minusV);
            if (overN <= 1e-6 || overU <= 1e-6 || overV <= 1e-6) continue;

            let pu: number, pv: number;
            // мелкое касание всегда выталкиваем по нормали стены, чтобы не цепляться за стыки треугольников
            if (overN <= 0.3 || (overN <= overU && overN <= overV)) {
              const s = d > 0 ? -overN : overN;
              pu = nu * s;
              pv = nv * s;
            } else if (overU <= overV) {
              pu = plusU < minusU ? plusU : -minusU;
              pv = 0;
            } else {
              pu = 0;
              pv = plusV < minusV ? plusV : -minusV;
            }
            cx += lx * pu + fx * pv;
            cz += lz * pu + fz * pv;
            hit = true;
          }
        }
      }
    }
    if (Math.abs(cx - startX) + Math.abs(cz - startZ) < 1e-5) break;
  }
  let pushX = cx - posX,
    pushZ = cz - posZ;
  const push = Math.hypot(pushX, pushZ);
  if (push > 0.6) {
    pushX *= 0.6 / push;
    pushZ *= 0.6 / push;
  }
  const out = mesh.result;
  out.hit = hit;
  out.pushX = pushX;
  out.pushZ = pushZ;
  out.normalX = push > 1e-6 ? (cx - posX) / push : 0;
  out.normalZ = push > 1e-6 ? (cz - posZ) / push : 0;
  return out;
}

/** Дистанция до ближайшей стены вдоль луча (dir нормирован) или maxDist. Без аллокаций треугольников. */
export function raycastWallMesh(
  mesh: WallMesh,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
): number {
  const t = mesh.tris;
  const ex = ox + dx * maxDist,
    ez = oz + dz * maxDist;
  const gx1 = Math.floor(Math.max(ox, ex) / CELL),
    gz1 = Math.floor(Math.max(oz, ez) / CELL);
  let best = maxDist;
  for (let gx = Math.floor(Math.min(ox, ex) / CELL); gx <= gx1; gx++) {
    for (let gz = Math.floor(Math.min(oz, ez) / CELL); gz <= gz1; gz++) {
      const list = mesh.cells.get(keyOf(gx, gz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        const ay = t[o + 1],
          by = t[o + 4],
          cy = t[o + 7];
        if (Math.max(ay, by, cy) - Math.min(ay, by, cy) < 0.5) continue; // бордюры камеру не держат
        // Мёллер–Трумбор, двусторонний
        const ax = t[o],
          az = t[o + 2];
        const ux = t[o + 3] - ax,
          uy = by - ay,
          uz = t[o + 5] - az;
        const vx = t[o + 6] - ax,
          vy = cy - ay,
          vz = t[o + 8] - az;
        const px = dy * vz - dz * vy,
          py = dz * vx - dx * vz,
          pz = dx * vy - dy * vx;
        const det = ux * px + uy * py + uz * pz;
        if (Math.abs(det) < 1e-9) continue;
        const sx = ox - ax,
          sy = oy - ay,
          sz = oz - az;
        const u = (sx * px + sy * py + sz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = sy * uz - sz * uy,
          qy = sz * ux - sx * uz,
          qz = sx * uy - sy * ux;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (v < 0 || u + v > 1) continue;
        const d = (vx * qx + vy * qy + vz * qz) / det;
        if (d > 0 && d < best) best = d;
      }
    }
  }
  return best;
}
