import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {DRACOLoader} from 'three/addons/loaders/DRACOLoader.js';
import {
  groundHeight,
  minGroundUnder,
  seatGroundUnder,
  surfaceHeight,
  surfaceNormal,
  terrainField,
} from '../world/terrain';
import {
  aabbOf,
  SpatialGrid,
  type WorldBuilding,
  type WorldEdge,
  type WorldModel,
} from '../world/model';
import {
  resolveBuildingCollisions,
  type DriveSurfaceType,
  type WorldSurfaceIndex,
} from '../world/surface';
import {
  createMeshSurfaceIndex,
  createTriangleRecord,
  type SurfaceTriangle,
} from '../world/meshSurface';
import {
  assertValidGlbBuffer,
  fetchBinaryChecked,
  fetchJsonChecked,
  glbNeedsDraco,
} from '../utils/assetFetch';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

export interface SpawnPose {
  mapX: number;
  mapY: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  streetName: string;
  normal: {x: number; y: number; z: number};
}

export function findSpawnPose(world: WorldModel): SpawnPose {
  let best: {edge: WorldEdge; score: number} | null = null;
  for (const e of world.edges) {
    if (e.kind !== 'primary' && e.kind !== 'secondary' && e.kind !== 'tertiary') continue;
    if (e.length < 40) continue;
    const mid = e.pts[Math.floor(e.pts.length / 2)];
    const d = Math.hypot(mid[0], mid[1] - 140);
    const kindBonus = e.kind === 'primary' ? 0 : e.kind === 'secondary' ? 220 : 420;
    const score = d + kindBonus;
    if (!best || score < best.score) best = {edge: e, score};
  }
  const road = best?.edge ?? world.edges[0];
  const i = Math.max(1, Math.floor(road.pts.length / 2));
  const [ax, ay] = road.pts[i - 1];
  const [bx, by] = road.pts[i];
  const mapX = (ax + bx) * 0.5;
  const mapY = (ay + by) * 0.5;
  const x = mapX;
  const z = -mapY;
  const y = surfaceHeight(x, z);
  const normal = surfaceNormal(x, z, y);
  const heading = Math.atan2(by - ay, bx - ax);

  return {
    mapX,
    mapY,
    x,
    y,
    z,
    heading,
    streetName: road.name || 'Luxembourg Avenue',
    normal,
  };
}

function groundGeometry(): THREE.BufferGeometry {
  const f = terrainField();
  if (!f) return new THREE.PlaneGeometry(2400, 2400).rotateX(-Math.PI / 2);
  const positions: number[] = [];
  const indices: number[] = [];
  for (let j = 0; j < f.ny; j++) {
    for (let i = 0; i < f.nx; i++) {
      const x = f.minX + (i * (f.maxX - f.minX)) / (f.nx - 1);
      const y = f.minY + (j * (f.maxY - f.minY)) / (f.ny - 1);
      positions.push(x, groundHeight(x, -y) - 0.05, -y);
      if (i < f.nx - 1 && j < f.ny - 1) {
        const a = j * f.nx + i;
        const b = a + 1;
        const d = a + f.nx;
        const c = d + 1;
        indices.push(a, b, c, a, c, d);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function clipPoly(poly: number[][], distance: (v: number[]) => number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = distance(a);
    const db = distance(b);
    if (da >= -1e-8) out.push(a);
    if ((da < -1e-8 && db > 1e-8) || (da > 1e-8 && db < -1e-8)) {
      const t = da / (da - db);
      out.push(a.map((v, k) => v + (b[k] - v) * t));
    }
  }
  return out;
}

function drapeGeometry(geometry: THREE.BufferGeometry, offset: number | null = null): THREE.BufferGeometry {
  const f = terrainField();
  if (!f) return geometry;
  const p = geometry.attributes.position as THREE.BufferAttribute;
  const index = geometry.index;
  const attrs = Object.entries(geometry.attributes).filter(
    ([name]) => name !== 'position' && name !== 'normal',
  ) as Array<[string, THREE.BufferAttribute]>;
  const output: number[] = [];
  const other: number[][] = attrs.map(() => []);
  const sx = (f.maxX - f.minX) / (f.nx - 1);
  const sy = (f.maxY - f.minY) / (f.ny - 1);

  const vertex = (i: number): number[] => {
    const x = p.getX(i);
    const y = -p.getZ(i);
    const values = [x, y, offset ?? p.getY(i) - groundHeight(x, -y)];
    for (const [, a] of attrs) {
      for (let k = 0; k < a.itemSize; k++) {
        values.push(a.array[i * a.itemSize + k]);
      }
    }
    return values;
  };

  const emit = (poly: number[][]) => {
    for (let j = 1; j < poly.length - 1; j++) {
      for (const v of [poly[0], poly[j], poly[j + 1]]) {
        output.push(v[0], groundHeight(v[0], -v[1]) + v[2], -v[1]);
        let k = 3;
        attrs.forEach(([, a], n) => {
          for (let m = 0; m < a.itemSize; m++) other[n].push(v[k++]);
        });
      }
    }
  };

  const count = index ? index.count : p.count;
  for (let n = 0; n < count; n += 3) {
    const tri = [0, 1, 2].map((k) => vertex(index ? index.getX(n + k) : n + k));
    const [a, b, c] = tri;
    if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-7) {
      emit(tri);
      continue;
    }
    const x0 = Math.max(0, Math.floor((Math.min(...tri.map((v) => v[0])) - f.minX) / sx));
    const x1 = Math.min(f.nx - 2, Math.floor((Math.max(...tri.map((v) => v[0])) - f.minX) / sx));
    const y0 = Math.max(0, Math.floor((Math.min(...tri.map((v) => v[1])) - f.minY) / sy));
    const y1 = Math.min(f.ny - 2, Math.floor((Math.max(...tri.map((v) => v[1])) - f.minY) / sy));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const left = f.minX + x * sx;
        const bottom = f.minY + y * sy;
        let poly = clipPoly(tri, (v) => v[0] - left);
        poly = clipPoly(poly, (v) => left + sx - v[0]);
        poly = clipPoly(poly, (v) => v[1] - bottom);
        poly = clipPoly(poly, (v) => bottom + sy - v[1]);
        if (poly.length < 3) continue;
        const diagonal = (v: number[]) => (v[0] - left) / sx - (v[1] - bottom) / sy;
        emit(clipPoly(poly, diagonal));
        emit(clipPoly(poly, (v) => -diagonal(v)));
      }
    }
  }

  geometry.setIndex(null);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(output, 3));
  attrs.forEach(([name, a], n) =>
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(other[n], a.itemSize)),
  );
  geometry.deleteAttribute('normal');
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function createAsphaltTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#3d4149';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 11000; i++) {
    const g = 38 + ((i * 73) % 62);
    const a = 0.08 + ((i * 19) % 10) * 0.014;
    ctx.fillStyle = `rgba(${g},${g},${g + 4},${a})`;
    const x = (i * 197.3) % 256;
    const y = (i * 113.7) % 256;
    ctx.fillRect(x, y, 2, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  return tex;
}

function buildRoads(world: WorldModel, asphaltTex: THREE.CanvasTexture): THREE.Mesh {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let v = 0;

  const disc = (cx: number, cy: number, r: number) => {
    const SEG = 10;
    const centre = v;
    pos.push(cx, groundHeight(cx, -cy) + 0.02, -cy);
    uv.push(0.5, 0.5);
    for (let k = 0; k <= SEG; k++) {
      const a = (k / SEG) * Math.PI * 2;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      pos.push(px, groundHeight(px, -py) + 0.02, -py);
      uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
    }
    for (let k = 0; k < SEG; k++) idx.push(centre, centre + 1 + k, centre + 2 + k);
    v += 2 + SEG;
  };

  for (const e of world.edges) {
    const half = e.width / 2;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const [x1, y1] = e.pts[i];
      const [x2, y2] = e.pts[i + 1];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * half;
      const ny = (dx / len) * half;
      const gLL = groundHeight(x1 + nx, -(y1 + ny)) + 0.02;
      const gLR = groundHeight(x1 - nx, -(y1 - ny)) + 0.02;
      const gRL = groundHeight(x2 + nx, -(y2 + ny)) + 0.02;
      const gRR = groundHeight(x2 - nx, -(y2 - ny)) + 0.02;
      pos.push(
        x1 + nx, gLL, -(y1 + ny),
        x1 - nx, gLR, -(y1 - ny),
        x2 + nx, gRL, -(y2 + ny),
        x2 - nx, gRR, -(y2 - ny),
      );
      const uWidth = e.width / 4;
      const uLen = len / 4;
      uv.push(0, 0, uWidth, 0, 0, uLen, uWidth, uLen);
      idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      v += 4;
      if (i > 0) disc(x1, y1, half);
    }
  }

  const edgeById = new Map(world.edges.map((e) => [e.id, e]));
  for (const n of world.nodes) {
    if (n.edges.length < 2) continue;
    let r = 0;
    for (const id of n.edges) {
      const e = edgeById.get(id);
      if (e && e.width / 2 > r) r = e.width / 2;
    }
    if (r > 0) disc(n.x, n.y, r);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  drapeGeometry(g, 0.02);

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: asphaltTex,
    roughness: 0.82,
    metalness: 0.04,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'LuxembourgRoads';
  mesh.receiveShadow = true;
  return mesh;
}

function buildSidewalks(world: WorldModel): THREE.Mesh {
  const SIDEWALK_H = 0.15;
  const STEP = 3.0;
  const MIN_RUN = 5;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let v = 0;

  const walkWidth = (roadW: number) => Math.max(1.2, Math.min(3.6, roadW * 0.3));
  const hasWalk = (e: WorldEdge) => !e.pedestrianZone && e.width >= 3;

  const quad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    u: number,
    flip: boolean,
  ) => {
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    uv.push(0, 0, 1, 0, 0, u, 1, u);
    if (flip) idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    else idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    v += 4;
  };

  interface Sample {
    ix: number;
    iy: number;
    ox: number;
    oy: number;
    keep: boolean;
  }

  const ribbon = (a: Sample, b: Sample, flip: boolean) => {
    const len = Math.hypot(b.ix - a.ix, b.iy - a.iy);
    if (len < 1e-3) return;
    const u = len / 3;
    const gia = groundHeight(a.ix, -a.iy);
    const gib = groundHeight(b.ix, -b.iy);
    const goa = groundHeight(a.ox, -a.oy);
    const gob = groundHeight(b.ox, -b.oy);
    quad(
      a.ix, gia + 0.02, -a.iy,
      b.ix, gib + 0.02, -b.iy,
      a.ix, gia + SIDEWALK_H, -a.iy,
      b.ix, gib + SIDEWALK_H, -b.iy,
      u,
      flip,
    );
    quad(
      a.ix, gia + SIDEWALK_H, -a.iy,
      a.ox, goa + SIDEWALK_H, -a.oy,
      b.ix, gib + SIDEWALK_H, -b.iy,
      b.ox, gob + SIDEWALK_H, -b.oy,
      u,
      flip,
    );
  };

  for (const e of world.edges) {
    if (!hasWalk(e)) continue;
    const half = e.width / 2;
    const walk = walkWidth(e.width);
    for (const side of [1, -1]) {
      const samples: Sample[] = [];
      for (let i = 0; i < e.pts.length - 1; i++) {
        const [x1, y1] = e.pts[i];
        const [x2, y2] = e.pts[i + 1];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy * side;
        const ny = ux * side;
        const n = Math.max(1, Math.ceil(len / STEP));
        for (let k = 0; k <= n; k++) {
          const t = (k / n) * len;
          const px = x1 + ux * t;
          const py = y1 + uy * t;
          const on = (dist: number) => world.onRoad(px + nx * dist, py + ny * dist, 0);
          const clear = !on(half + 0.15) && !on(half + walk / 2) && !on(half + walk - 0.15);
          samples.push({
            ix: px + nx * half,
            iy: py + ny * half,
            ox: px + nx * (half + walk),
            oy: py + ny * (half + walk),
            keep: clear,
          });
        }
      }
      let run: Sample[] = [];
      let runLen = 0;
      const flush = () => {
        if (runLen >= MIN_RUN) {
          for (let i = 0; i < run.length - 1; i++) ribbon(run[i], run[i + 1], side > 0);
        }
        run = [];
        runLen = 0;
      };
      for (const s of samples) {
        if (!s.keep) {
          flush();
          continue;
        }
        if (run.length) runLen += Math.hypot(s.ix - run[run.length - 1].ix, s.iy - run[run.length - 1].iy);
        run.push(s);
      }
      flush();
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  drapeGeometry(g);

  const mesh = new THREE.Mesh(
    g,
    new THREE.MeshStandardMaterial({color: 0x9c9890, roughness: 0.9, metalness: 0.0}),
  );
  mesh.name = 'LuxembourgSidewalks';
  mesh.receiveShadow = true;
  return mesh;
}

function buildMarkings(world: WorldModel): THREE.Mesh {
  const pos: number[] = [];
  const idx: number[] = [];
  let v = 0;

  const quad = (cx: number, cz: number, hx: number, hz: number, ax: number, az: number) => {
    const nx = -az;
    const nz = ax;
    const cxA = cx + ax * hx + nx * hz;
    const czA = cz + az * hx + nz * hz;
    const cxB = cx - ax * hx + nx * hz;
    const czB = cz - az * hx + nz * hz;
    const cxC = cx + ax * hx - nx * hz;
    const czC = cz + az * hx - nz * hz;
    const cxD = cx - ax * hx - nx * hz;
    const czD = cz - az * hx - nz * hz;
    pos.push(
      cxA, groundHeight(cxA, -czA) + 0.05, -czA,
      cxB, groundHeight(cxB, -czB) + 0.05, -czB,
      cxC, groundHeight(cxC, -czC) + 0.05, -czC,
      cxD, groundHeight(cxD, -czD) + 0.05, -czD,
    );
    idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    v += 4;
  };

  for (const e of world.edges) {
    if (e.width < 7 || e.pedestrianZone) continue;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const [x1, y1] = e.pts[i];
      const [x2, y2] = e.pts[i + 1];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const ax = dx / len;
      const az = dy / len;
      for (let d = 2; d < len - 1; d += 6) {
        quad(x1 + ax * (d + 1.5), y1 + az * (d + 1.5), 1.5, 0.12, ax, az);
      }
    }
  }

  for (const p of world.crossings) {
    let best: {e: WorldEdge; i: number} | null = null;
    let bd = 1e9;
    for (const e of world.edges) {
      if (e.width < 7) continue;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const mx = (e.pts[i][0] + e.pts[i + 1][0]) / 2;
        const my = (e.pts[i][1] + e.pts[i + 1][1]) / 2;
        const dd = (mx - p[0]) ** 2 + (my - p[1]) ** 2;
        if (dd < bd) {
          bd = dd;
          best = {e, i};
        }
      }
    }
    if (!best || bd > 25 * 25) continue;
    const e = best.e;
    const [x1, y1] = e.pts[best.i];
    const [x2, y2] = e.pts[best.i + 1];
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const ax = (x2 - x1) / len;
    const az = (y2 - y1) / len;
    const half = e.width / 2;
    for (let s = -half + 0.5; s < half; s += 1.0) {
      quad(p[0] + -az * s, p[1] + ax * s, 0.35, half * 0.6, ax, az);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  drapeGeometry(g, 0.05);
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({color: 0xdad7cd}));
  mesh.name = 'LuxembourgMarkings';
  mesh.renderOrder = 1;
  return mesh;
}

function buildBuildings(world: WorldModel): {mesh: THREE.Mesh; uniforms: Record<string, THREE.IUniform>} {
  const pos: number[] = [];
  const norm: number[] = [];
  const rnd: number[] = [];
  const idx: number[] = [];
  const bas: number[] = [];
  let v = 0;

  for (const bl of world.buildings) {
    const pts = bl.pts;
    const n = pts.length;
    const h = bl.h;
    const seed = ((bl.id * 9301 + 49297) % 233280) / 233280;
    let area2 = 0;
    for (let i = 0; i < n - 1; i++) {
      area2 += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1];
    }
    if (n < 4 || Math.abs(area2) < 12) continue;

    const base = seatGroundUnder(pts) - 0.3;
    const top = base + h;
    const foundation = Math.min(base, minGroundUnder(pts) - 0.5);

    for (let i = 0; i < n - 1; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[i + 1];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = dy / len;
      const nz = dx / len;
      const ox = nx * (0.015 + seed * 0.025);
      const oy = -nz * (0.015 + seed * 0.025);
      pos.push(
        x1 + ox, foundation, -(y1 + oy),
        x2 + ox, foundation, -(y2 + oy),
        x1 + ox, top, -(y1 + oy),
        x2 + ox, top, -(y2 + oy),
      );
      for (let k = 0; k < 4; k++) {
        norm.push(nx, 0, nz);
        rnd.push(seed);
        bas.push(base);
      }
      idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
      v += 4;
    }

    const roofStart = v;
    const flat: THREE.Vector2[] = [];
    for (let i = 0; i < n - 1; i++) {
      const [x, y] = pts[i];
      pos.push(x, top, -y);
      norm.push(0, 1, 0);
      rnd.push(seed);
      bas.push(base);
      flat.push(new THREE.Vector2(x, y));
      v++;
    }
    for (const tri of THREE.ShapeUtils.triangulateShape(flat, [])) {
      idx.push(roofStart + tri[0], roofStart + tri[2], roofStart + tri[1]);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aBase', new THREE.Float32BufferAttribute(bas, 1));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute('aRnd', new THREE.Float32BufferAttribute(rnd, 1));
  g.setIndex(idx);

  const customUniforms = {
    uNight: {value: 0},
    uDiffuse: {value: new THREE.Color(0x9a938b)},
    uRoof: {value: new THREE.Color(0x4b4541)},
  };

  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.lights,
      THREE.UniformsLib.fog,
      customUniforms,
    ]),
    lights: true,
    fog: true,
    side: THREE.DoubleSide,
    vertexShader: `
      #include <common>
      #include <fog_pars_vertex>
      #include <shadowmap_pars_vertex>
      attribute float aRnd; attribute float aBase;
      varying float vRnd; varying float vLocalY; varying vec3 vWorld; varying vec3 vNormalW;
      void main() {
        vRnd = aRnd;
        vLocalY = position.y - aBase;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
        #if NUM_DIR_LIGHT_SHADOWS > 0
          vec4 shadowWorldPosition = wp + vec4(vNormalW * 0.05, 0.0);
          vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * shadowWorldPosition;
        #endif
      }
    `,
    fragmentShader: `
      #include <common>
      #include <packing>
      #include <fog_pars_fragment>
      #include <bsdfs>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>
      #include <shadowmask_pars_fragment>
      uniform float uNight; uniform vec3 uDiffuse; uniform vec3 uRoof;
      varying float vRnd; varying float vLocalY; varying vec3 vWorld; varying vec3 vNormalW;
      float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
      void main() {
        bool roof = vNormalW.y > 0.7;
        vec2 fc = vec2(dot(vWorld.xz, vec2(vNormalW.z, -vNormalW.x)), vLocalY);
        vec2 cell = floor(fc / vec2(2.4, 3.1));
        vec2 inCell = fract(fc / vec2(2.4, 3.1));
        bool ground = !roof && vLocalY < 3.4 && vLocalY > 0.35;
        vec2 shopIn = fract(fc / vec2(3.6, 3.2));
        bool shopGlass = ground && vLocalY > 0.9 && vLocalY < 2.9 && shopIn.x > 0.14 && shopIn.x < 0.86 && fract(shopIn.x * 4.0) > 0.18;
        bool isWin = !roof && !ground && inCell.x > 0.28 && inCell.x < 0.78 && inCell.y > 0.30 && inCell.y < 0.75;
        float wr = hash(cell + vRnd * 97.0);
        vec3 base = roof ? uRoof : uDiffuse * (0.86 + 0.14 * hash(vec2(vRnd, 1.0)));
        if (!roof) {
          base *= 0.96 + 0.08 * hash(floor(fc * 9.0));
          float ledge = smoothstep(0.0, 0.05, abs(fract(fc.y / 3.1) - 0.02));
          base *= mix(0.80, 1.0, ledge);
          base *= 1.0 - smoothstep(3.0, 0.0, vLocalY) * 0.12;
        }
        vec3 N = gl_FrontFacing ? vNormalW : -vNormalW;
        vec3 nl = vec3(0.0);
        #if NUM_DIR_LIGHTS > 0
          nl += directionalLights[0].color * 0.55 * max(dot(N, directionalLights[0].direction), 0.0) * getShadowMask();
        #endif
        nl += ambientLightColor;
        vec3 col = base * (nl + vec3(0.40, 0.43, 0.48));
        if (isWin) {
          vec3 dayGlass = mix(vec3(0.18, 0.22, 0.28), vec3(0.50, 0.60, 0.70), hash(cell * 1.7));
          float lit = step(wr, 0.55) * uNight;
          vec3 warm = mix(vec3(1.0, 0.75, 0.42), vec3(1.0, 0.87, 0.6), hash(cell * 3.1));
          col = mix(dayGlass * nl, warm * 1.4, lit);
        } else if (ground) {
          if (vLocalY < 0.9) col *= 0.65;
          if (shopGlass) {
            vec3 dayShop = mix(vec3(0.14, 0.16, 0.20), vec3(0.36, 0.44, 0.52), hash(cell * 1.9));
            col = dayShop * nl;
          }
        }
        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'LuxembourgBuildings';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return {mesh, uniforms: mat.uniforms};
}

function buildParks(world: WorldModel): THREE.Mesh {
  const shapes: THREE.Shape[] = [];
  for (const pts of world.green) {
    if (pts.length < 3) continue;
    const s = new THREE.Shape();
    s.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
    shapes.push(s);
  }
  const g = shapes.length ? new THREE.ShapeGeometry(shapes) : new THREE.BufferGeometry();
  if (shapes.length) {
    g.rotateX(-Math.PI / 2);
    drapeGeometry(g, 0.0);
  }
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({color: 0x35583a}));
  m.name = 'LuxembourgParks';
  m.receiveShadow = true;
  return m;
}

function buildTrees(world: WorldModel): THREE.InstancedMesh | null {
  const valid = world.trees.filter(([tx, ty]) => !world.onRoad(tx, ty, 0.6));
  if (!valid.length) return null;

  const rawTrunk = new THREE.CylinderGeometry(0.14, 0.26, 2.3, 6);
  const trunk = rawTrunk.index ? rawTrunk.toNonIndexed() : rawTrunk;
  if (trunk !== rawTrunk) rawTrunk.dispose();
  trunk.translate(0, 1.15, 0);
  const crownA = new THREE.IcosahedronGeometry(1.75, 1);
  crownA.translate(0, 3.6, 0);
  const crownB = new THREE.IcosahedronGeometry(1.35, 1);
  crownB.translate(0.75, 3.1, 0.4);
  const crownC = new THREE.IcosahedronGeometry(1.25, 1);
  crownC.translate(-0.7, 3.2, -0.4);

  const merged = mergeGeometries([trunk, crownA, crownB, crownC]);
  trunk.dispose();
  crownA.dispose();
  crownB.dispose();
  crownC.dispose();
  if (!merged) return null;

  const mat = new THREE.MeshStandardMaterial({
    color: 0x426e45,
    roughness: 0.85,
    metalness: 0.02,
  });
  const inst = new THREE.InstancedMesh(merged, mat, valid.length);
  inst.name = 'LuxembourgTrees';
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  for (let i = 0; i < valid.length; i++) {
    const [tx, ty] = valid[i];
    const gy = groundHeight(tx, -ty);
    const s = 0.85 + ((i * 37) % 30) * 0.01;
    dummy.position.set(tx, gy, -ty);
    dummy.rotation.y = (i * 1.618) % (Math.PI * 2);
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.31 + ((i * 13) % 10) * 0.004, 0.34, 0.34 + ((i * 7) % 8) * 0.015);
    inst.setColorAt(i, color);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();
  return inst;
}

export function createContactShadowDisc(): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 12, 64, 64, 62);
  grad.addColorStop(0, 'rgba(8,10,14,0.68)');
  grad.addColorStop(0.55, 'rgba(8,10,14,0.35)');
  grad.addColorStop(1, 'rgba(8,10,14,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2.4, 4.9),
    new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    }),
  );
  mesh.renderOrder = 2;
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.025;
  mesh.name = 'PrioraContactShadow';
  return mesh;
}

export interface CitySectorVisual {
  group: THREE.Group;
  asphaltTexture: THREE.CanvasTexture;
  dispose: () => void;
}

export function buildCityTestSectorVisual(
  world: WorldModel,
  maxAnisotropy: number,
  options: {treesEnabled: boolean},
): CitySectorVisual {
  const group = new THREE.Group();
  group.name = 'LuxembourgTestSector';

  const asphaltTex = createAsphaltTexture(maxAnisotropy);
  const terrain = new THREE.Mesh(
    groundGeometry(),
    new THREE.MeshLambertMaterial({color: 0x3b4837}),
  );
  terrain.name = 'LuxembourgTerrain';
  terrain.receiveShadow = true;

  const roads = buildRoads(world, asphaltTex);
  const sidewalks = buildSidewalks(world);
  const markings = buildMarkings(world);
  const parks = buildParks(world);
  const buildings = buildBuildings(world);

  group.add(terrain, parks, roads, sidewalks, markings, buildings.mesh);

  const trees = options.treesEnabled ? buildTrees(world) : null;
  if (trees) group.add(trees);

  return {
    group,
    asphaltTexture: asphaltTex,
    dispose() {
      asphaltTex.dispose();
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    },
  };
}
export interface GlbCityVisual extends CitySectorVisual {
  surfaceIndex: WorldSurfaceIndex;
  obstacleWorld: WorldModel;
  spawnPose: SpawnPose;
  setShadows: (enabled: boolean, includeRailings?: boolean) => void;
  updateDrawDistance: (camX: number, camZ: number, drawDistanceM: number) => void;
}

const CITY_CHUNK_SIZE_M = 120;
/**
 * big_city_72.glb is authored at 1:1 real-world meters:
 *  - 10 m × 10 m modular road tiles (8 m drivable asphalt + 1 m sidewalks)
 *  - 30 m × 30 m roundabouts, 5 m elevated bridge deck, 6.75 m street lights
 *  - footprint ≈ 720 m × 740 m
 */
const CITY_MODEL_SCALE = 1.0;

/**
 * Generates a crisp nearest-filtered 16×16-cell Kenney City Kit (Roads) colormap texture
 * matching the UV swatches embedded in big_city_72.glb (which ships without its PNG image).
 */
function createKenneyColormapTexture(): THREE.CanvasTexture {
  const SIZE = 256;
  const CELL = SIZE / 16; // 16 px per UV column/row (u = col/16 + 0.03125)
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#9d9b94';
  ctx.fillRect(0, 0, SIZE, SIZE);

  const fillRange = (col: number, vMin: number, vMax: number, color: string) => {
    const x = col * CELL;
    const y0 = Math.floor(vMin * SIZE);
    const y1 = Math.ceil(vMax * SIZE);
    ctx.fillStyle = color;
    ctx.fillRect(x, y0, CELL, Math.max(1, y1 - y0));
  };

  // Col 0 (u≈0.03): asphalt outer shoulder (v>0.74) & warm streetlamp bulb (v≈0.63)
  fillRange(0, 0.74, 1.0, '#3d4149');
  fillRange(0, 0.56, 0.72, '#ffe89c');

  // Col 1 (u≈0.09): sign white graphics/borders, cone reflective stripe, roundabout center grass
  fillRange(1, 0.48, 0.56, '#f0f3f5');
  fillRange(1, 0.56, 0.70, '#f3f5f7');
  fillRange(1, 0.70, 0.75, '#e8edf0');
  fillRange(1, 0.75, 1.0, '#4f7343');

  // Col 2 (u≈0.16): primary driving lane asphalt
  fillRange(2, 0.74, 1.0, '#31353c');

  // Col 3 (u≈0.22): dark curb/trim, bridge pillar lower band, sign backing frame
  fillRange(3, 0.74, 1.0, '#4c5058');

  // Col 4 (u≈0.28): road lane markings & zebra crosswalk stripes
  fillRange(4, 0.74, 1.0, '#e6e2d5');

  // Col 11 (u≈0.72): highway sign panel (classic green)
  fillRange(11, 0.48, 0.76, '#236b45');

  // Col 13 (u≈0.84): safety red accent
  fillRange(13, 0.48, 0.70, '#cc443d');

  // Col 14 (u≈0.91): fallback muted park grass (barriers use dedicated material)
  fillRange(14, 0.74, 1.0, '#556b47');

  // Col 15 (u≈0.97): light concrete sidewalk/poles (v>0.74) & safety orange cones/barriers (v≈0.50..0.74)
  fillRange(15, 0.48, 0.74, '#e86820');
  fillRange(15, 0.74, 1.0, '#9fa19b');

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

async function fetchCityGlb(baseUrl: string): Promise<ArrayBuffer> {
  const manifest = await fetchJsonChecked<{parts?: string[]}>(`${baseUrl}city.manifest.json`);
  const names = Array.isArray(manifest.parts) ? manifest.parts.filter(Boolean) : [];
  if (names.length === 0) {
    throw new Error('Файл city.manifest.json не содержит список частей карты');
  }

  // Parallel chunk download (batches of 3) to speed up loading without saturating mobile sockets
  const chunks = new Array<Uint8Array>(names.length);
  const CONCURRENCY = 3;
  for (let start = 0; start < names.length; start += CONCURRENCY) {
    const batch = names.slice(start, start + CONCURRENCY);
    const loaded = await Promise.all(
      batch.map(async (name) => {
        const res = await fetchBinaryChecked(`${baseUrl}${name}`);
        return new Uint8Array(await res.arrayBuffer());
      }),
    );
    for (let i = 0; i < loaded.length; i++) {
      chunks[start + i] = loaded[i];
    }
  }

  let totalBytes = 0;
  for (let i = 0; i < chunks.length; i++) totalBytes += chunks[i].byteLength;
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  const buffer = merged.buffer;
  assertValidGlbBuffer(buffer, `${baseUrl}city.manifest.json`);
  return buffer;
}

interface ChunkAccumulator {
  material: THREE.Material;
  name: string;
  castBase: boolean;
  isRailing: boolean;
  receiveShadow: boolean;
  renderOrder: number;
  positions: number[];
  normals: number[];
  uvs: number[];
  hasUv: boolean;
}

interface RouteSegment {
  mx: number;
  mz: number;
  dx: number;
  dz: number;
}

const CITY_WATER_RE = /^(ocean__|Object865)/i;
const CITY_GROUND_TILE_RE = /^(tile-low)/i;
const CITY_BARRIER_RE = /-barrier($|_| )/i;
const CITY_PILLAR_RE = /^(bridge-pillar)/i;
const CITY_LIGHT_RE = /^(light-)/i;
const CITY_SIGN_RE = /^(sign-)/i;
const CITY_PROP_RE = /^(construction-)/i;
const CITY_ROAD_RE = /^(road-(?!.*barrier))/i;
const CITY_PRIMARY_ROAD_RE = /^(road-straight|road-bridge|road-roundabout)/i;

function classifyMeshSurface(name: string, matName: string): {
  skipVisual: boolean;
  isWater: boolean;
  isDrivable: boolean;
  surfaceType: DriveSurfaceType;
  gripScale: number;
  isGroundPlane: boolean;
  isDecal: boolean;
  isPrimaryRoad: boolean;
  isAnyRoad: boolean;
  isRailing: boolean;
  isBarrier: boolean;
  isGroundTile: boolean;
  castShadowBase: boolean;
  receiveShadow: boolean;
  isObstacle: boolean;
} {
  const m = matName.trim();
  const n = name.trim();

  if (CITY_WATER_RE.test(m)) {
    return {
      skipVisual: false,
      isWater: true,
      isDrivable: false,
      surfaceType: 'terrain',
      gripScale: 0.5,
      isGroundPlane: false,
      isDecal: false,
      isPrimaryRoad: false,
      isAnyRoad: false,
      isRailing: false,
      isBarrier: false,
      isGroundTile: false,
      castShadowBase: false,
      receiveShadow: false,
      isObstacle: false,
    };
  }

  if (CITY_GROUND_TILE_RE.test(n)) {
    return {
      skipVisual: false,
      isWater: false,
      isDrivable: true,
      surfaceType: 'terrain',
      gripScale: 0.78,
      isGroundPlane: false,
      isDecal: false,
      isPrimaryRoad: false,
      isAnyRoad: false,
      isRailing: false,
      isBarrier: false,
      isGroundTile: true,
      castShadowBase: false,
      receiveShadow: true,
      isObstacle: false,
    };
  }

  if (CITY_BARRIER_RE.test(n) && !CITY_PROP_RE.test(n)) {
    return {
      skipVisual: false,
      isWater: false,
      isDrivable: false,
      surfaceType: 'terrain',
      gripScale: 0.78,
      isGroundPlane: false,
      isDecal: false,
      isPrimaryRoad: false,
      isAnyRoad: false,
      isRailing: false,
      isBarrier: true,
      isGroundTile: false,
      castShadowBase: true,
      receiveShadow: true,
      isObstacle: true,
    };
  }

  if (CITY_ROAD_RE.test(n)) {
    return {
      skipVisual: false,
      isWater: false,
      isDrivable: true,
      surfaceType: 'asphalt',
      gripScale: 1.0,
      isGroundPlane: false,
      isDecal: false,
      isPrimaryRoad: CITY_PRIMARY_ROAD_RE.test(n),
      isAnyRoad: true,
      isRailing: false,
      isBarrier: false,
      isGroundTile: false,
      castShadowBase: false,
      receiveShadow: true,
      isObstacle: false,
    };
  }

  if (CITY_PILLAR_RE.test(n) || CITY_PROP_RE.test(n)) {
    return {
      skipVisual: false,
      isWater: false,
      isDrivable: false,
      surfaceType: 'terrain',
      gripScale: 0.78,
      isGroundPlane: false,
      isDecal: false,
      isPrimaryRoad: false,
      isAnyRoad: false,
      isRailing: false,
      isBarrier: false,
      isGroundTile: false,
      castShadowBase: true,
      receiveShadow: true,
      isObstacle: true,
    };
  }

  if (CITY_LIGHT_RE.test(n) || CITY_SIGN_RE.test(n)) {
    return {
      skipVisual: false,
      isWater: false,
      isDrivable: false,
      surfaceType: 'terrain',
      gripScale: 0.78,
      isGroundPlane: false,
      isDecal: false,
      isPrimaryRoad: false,
      isAnyRoad: false,
      isRailing: false,
      isBarrier: false,
      isGroundTile: false,
      castShadowBase: true,
      receiveShadow: true,
      isObstacle: false,
    };
  }

  return {
    skipVisual: false,
    isWater: false,
    isDrivable: false,
    surfaceType: 'terrain',
    gripScale: 0.78,
    isGroundPlane: false,
    isDecal: false,
    isPrimaryRoad: false,
    isAnyRoad: false,
    isRailing: false,
    isBarrier: false,
    isGroundTile: false,
    castShadowBase: false,
    receiveShadow: true,
    isObstacle: false,
  };
}

function buildThinWallBuilding(
  id: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  minY: number,
  maxY: number,
): WorldBuilding {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz) || 1;
  const nx = (-dz / len) * 0.22;
  const nz = (dx / len) * 0.22;
  const pts: Array<[number, number]> = [
    [ax + nx, -(az + nz)],
    [bx + nx, -(bz + nz)],
    [bx - nx, -(bz - nz)],
    [ax - nx, -(az - nz)],
  ];
  return {
    id,
    pts,
    h: Math.max(0.5, maxY - minY),
    aabb: aabbOf(pts),
    minY,
    maxY,
  };
}

function emptyWorldModel(
  buildings: WorldBuilding[],
  bounds = {minX: -650, minY: -650, maxX: 650, maxY: 650},
): WorldModel {
  return {
    bounds,
    nodes: [],
    edges: [],
    buildings,
    grid: new SpatialGrid(buildings),
    onRoad: () => true,
    trees: [],
    lamps: [],
    water: [],
    green: [],
    signals: [],
    crossings: [],
    fountains: [],
    parcels: [],
  };
}

/**
 * Loads big_city_72.glb as a spatially chunked, shadow- and draw-call-optimized
 * 3D city scene with procedural Kenney colormap materials, solid barrier collisions,
 * continuous countryside horizon, and right-lane straight-road spawning.
 */
export async function loadGlbCityVisual(
  maxAnisotropy: number,
  options: {isSoftwareGl?: boolean} = {},
): Promise<GlbCityVisual> {
  const isSoftwareGl = options.isSoftwareGl ?? false;
  const appBase = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  const cityBaseUrl = `${appBase}models/city/`;
  const buffer = await fetchCityGlb(cityBaseUrl);

  const loader = new GLTFLoader();
  let dracoLoader: DRACOLoader | null = null;
  if (glbNeedsDraco(buffer)) {
    dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(`${appBase}draco/`);
    loader.setDRACOLoader(dracoLoader);
  }

  const gltf = await loader
    .parseAsync(buffer, cityBaseUrl)
    .finally(() => dracoLoader?.dispose());

  const rawCity = gltf.scene;
  rawCity.scale.setScalar(CITY_MODEL_SCALE);
  rawCity.updateMatrixWorld(true);

  const _a = new THREE.Vector3();
  const _b = new THREE.Vector3();
  const _c = new THREE.Vector3();
  const _ab = new THREE.Vector3();
  const _ac = new THREE.Vector3();
  const _triNorm = new THREE.Vector3();
  const _normalMat = new THREE.Matrix3();

  // Pass 1: Compute tight bounds and measure dominant ground-level road deck Y.
  const bounds = new THREE.Box3();
  const roadYBins = new Map<number, number>();
  const rawRouteSegments: RouteSegment[] = [];

  rawCity.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geo = obj.geometry as THREE.BufferGeometry;
    const pos = geo.getAttribute('position');
    if (!pos) return;
    const idx = geo.getIndex();
    const count = idx ? idx.count : pos.count;

    geo.computeBoundingBox();
    if (geo.boundingBox) {
      bounds.union(geo.boundingBox.clone().applyMatrix4(obj.matrixWorld));
    }

    if (!CITY_ROAD_RE.test(obj.name)) return;

    for (let i = 0; i + 2 < count; i += 3) {
      _a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(obj.matrixWorld);
      _b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(obj.matrixWorld);
      _c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(obj.matrixWorld);
      _ab.subVectors(_b, _a);
      _ac.subVectors(_c, _a);
      _triNorm.crossVectors(_ab, _ac);
      const len = _triNorm.length();
      if (len < 1e-3) continue;
      if (_triNorm.y / len > 0.96) {
        const cy = (_a.y + _b.y + _c.y) / 3;
        // Bucket at 0.05 m precision so 0.10 m road deck and 0.20 m sidewalk remain distinct
        const bin = Math.round(cy * 20);
        roadYBins.set(bin, (roadYBins.get(bin) ?? 0) + 1);
      }
    }
  });

  if (bounds.isEmpty()) {
    throw new Error('3D-карта города не содержит геометрии');
  }
  const center = bounds.getCenter(new THREE.Vector3());

  let groundRoadY = bounds.min.y;
  let bestBinCount = -1;
  roadYBins.forEach((cnt, bin) => {
    const y = bin / 20;
    if (y > bounds.min.y + 1.5) return;
    if (cnt > bestBinCount) {
      bestBinCount = cnt;
      groundRoadY = y;
    }
  });

  const offsetX = -center.x;
  const offsetY = -groundRoadY;
  const offsetZ = -center.z;

  const routeSegments: RouteSegment[] = rawRouteSegments.map((s) => ({
    mx: s.mx + offsetX,
    mz: s.mz + offsetZ,
    dx: s.dx,
    dz: s.dz,
  }));

  const worldMinX = bounds.min.x + offsetX;
  const worldMaxX = bounds.max.x + offsetX;
  const worldMinZ = bounds.min.z + offsetZ;
  const worldMaxZ = bounds.max.z + offsetZ;

  // Build crisp procedural Kenney colormap + dedicated barrier/grass materials
  const colormapTex = createKenneyColormapTexture();
  const roadPaletteMat = new THREE.MeshStandardMaterial({
    name: 'BigCityPalette',
    map: colormapTex,
    roughness: 0.86,
    metalness: 0.04,
    envMapIntensity: 0.28,
    side: THREE.DoubleSide,
  });
  const barrierMat = new THREE.MeshStandardMaterial({
    name: 'BigCityBarrier',
    color: 0xb6bac0,
    roughness: 0.78,
    metalness: 0.14,
    envMapIntensity: 0.35,
    side: THREE.DoubleSide,
  });
  const grassTileMat = new THREE.MeshStandardMaterial({
    name: 'BigCityGrass',
    color: 0x566c48,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.18,
    side: THREE.DoubleSide,
  });

  const seenMaterials = new Set<THREE.Material>([roadPaletteMat, barrierMat, grassTileMat]);
  const matIdMap = new Map<THREE.Material, number>();
  let nextMatId = 1;
  const targetAnisotropy = Math.min(isSoftwareGl ? 1 : 8, maxAnisotropy);

  const getMatId = (mat: THREE.Material) => {
    let id = matIdMap.get(mat);
    if (!id) {
      id = nextMatId++;
      matIdMap.set(mat, id);
    }
    if (!seenMaterials.has(mat)) {
      seenMaterials.add(mat);
      const std = mat as THREE.MeshStandardMaterial;
      if (std.map) {
        std.map.colorSpace = THREE.SRGBColorSpace;
        std.map.anisotropy = targetAnisotropy;
        std.map.generateMipmaps = true;
        std.map.minFilter = THREE.LinearMipmapLinearFilter;
        std.map.magFilter = THREE.LinearFilter;
        std.map.needsUpdate = true;
      }
      if (std.color) std.color.multiplyScalar(0.88);
      std.roughness = 0.9;
      std.metalness = 0.0;
      std.envMapIntensity = 0.28;
      std.needsUpdate = true;
    }
    return id;
  };

  // Pass 2: Extract spatial chunks + drivable physics triangles + solid walls + spawn candidates
  const group = new THREE.Group();
  group.name = 'BigCity72';

  // Continuous countryside ground backdrop out to the horizon fog (below road/tile bottoms)
  const groundSpan = Math.max(worldMaxX - worldMinX, worldMaxZ - worldMinZ) + 2600;
  const groundGeo = new THREE.PlaneGeometry(groundSpan, groundSpan);
  groundGeo.rotateX(-Math.PI / 2);
  const groundBackdrop = new THREE.Mesh(
    groundGeo,
    new THREE.MeshStandardMaterial({
      color: 0x4c603f,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.14,
    }),
  );
  groundBackdrop.name = 'CityGroundBackdrop';
  groundBackdrop.position.set(0, -groundRoadY - 0.15, 0);
  groundBackdrop.receiveShadow = true;
  groundBackdrop.castShadow = false;
  groundBackdrop.renderOrder = -2;
  groundBackdrop.frustumCulled = false;
  groundBackdrop.matrixAutoUpdate = false;
  groundBackdrop.updateMatrix();
  group.add(groundBackdrop);

  const chunkMap = new Map<string, ChunkAccumulator>();
  const surfaceTriangles: SurfaceTriangle[] = [];
  const wallBuildings: WorldBuilding[] = [];
  const seenWallKeys = new Set<string>();
  const spawnCandidates: Array<{
    cx: number;
    cz: number;
    cy: number;
    area: number;
    isPrimary: boolean;
    dirX: number;
    dirZ: number;
  }> = [];
  const straightTiles: Array<{cx: number; cz: number; cy: number; dx: number; dz: number}> = [];

  const _na = new THREE.Vector3();
  const _nb = new THREE.Vector3();
  const _nc = new THREE.Vector3();
  const _tileFwd = new THREE.Vector3();

  const shadowStructureChunks: THREE.Mesh[] = [];
  const shadowRailingChunks: THREE.Mesh[] = [];

  rawCity.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!rawMat) return;

    const matName = (rawMat.name || '').trim();
    const cls = classifyMeshSurface(obj.name, matName);
    if (cls.skipVisual) return;

    const isUntexturedPalette = /^colormap$/i.test(matName) && !(rawMat as THREE.MeshStandardMaterial).map;
    const mat = isUntexturedPalette
      ? (cls.isBarrier ? barrierMat : cls.isGroundTile ? grassTileMat : roadPaletteMat)
      : rawMat;
    const matTag = cls.isBarrier
      ? 'BigCityBarrier'
      : cls.isGroundTile
        ? 'BigCityGrass'
        : cls.isAnyRoad
          ? 'BigCityRoad'
          : (matName || obj.name);

    const matId = getMatId(mat);
    const geo = obj.geometry as THREE.BufferGeometry;
    const pos = geo.getAttribute('position');
    if (!pos) return;
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const normAttr = geo.getAttribute('normal');
    const uvAttr = geo.getAttribute('uv');
    const idx = geo.getIndex();
    const count = idx ? idx.count : pos.count;

    // Collect exact ground-level road-straight tile centers & road axes for crisp spawning
    if (/^road-straight($|_)/i.test(obj.name)) {
      _a.set(0, 0, 0).applyMatrix4(obj.matrixWorld);
      const wy = _a.y + offsetY;
      if (Math.abs(wy) < 0.6) {
        _tileFwd.set(1, 0, 0).transformDirection(obj.matrixWorld);
        const len = Math.hypot(_tileFwd.x, _tileFwd.z) || 1;
        straightTiles.push({
          cx: _a.x + offsetX,
          cz: _a.z + offsetZ,
          cy: wy,
          dx: _tileFwd.x / len,
          dz: _tileFwd.z / len,
        });
      }
    }

    // Keep single flat water/ground planes unchunked with frozen static matrices
    if (cls.isWater || cls.isGroundPlane) {
      const cloned = geo.clone();
      cloned.applyMatrix4(obj.matrixWorld);
      cloned.translate(offsetX, offsetY, offsetZ);
      cloned.computeBoundingBox();
      cloned.computeBoundingSphere();
      const mesh = new THREE.Mesh(cloned, mat);
      mesh.name = `${matName || obj.name}_surface`;
      mesh.renderOrder = -1;
      mesh.castShadow = false;
      mesh.receiveShadow = cls.receiveShadow;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      return;
    }

    _normalMat.getNormalMatrix(obj.matrixWorld);
    const hasUv = Boolean(uvAttr);

    for (let i = 0; i + 2 < count; i += 3) {
      const ia = idx ? idx.getX(i) : i;
      const ib = idx ? idx.getX(i + 1) : i + 1;
      const ic = idx ? idx.getX(i + 2) : i + 2;

      _a.fromBufferAttribute(pos, ia).applyMatrix4(obj.matrixWorld);
      _b.fromBufferAttribute(pos, ib).applyMatrix4(obj.matrixWorld);
      _c.fromBufferAttribute(pos, ic).applyMatrix4(obj.matrixWorld);

      const ax = _a.x + offsetX;
      const ay = _a.y + offsetY;
      const az = _a.z + offsetZ;
      const bx = _b.x + offsetX;
      const by = _b.y + offsetY;
      const bz = _b.z + offsetZ;
      const cx = _c.x + offsetX;
      const cy = _c.y + offsetY;
      const cz = _c.z + offsetZ;

      const centroidX = (ax + bx + cx) / 3;
      const centroidZ = (az + bz + cz) / 3;
      const cellX = Math.floor(centroidX / CITY_CHUNK_SIZE_M);
      const cellZ = Math.floor(centroidZ / CITY_CHUNK_SIZE_M);
      const chunkKey = `${matId}:${cls.isBarrier ? 'B' : cls.isGroundTile ? 'G' : cls.isAnyRoad ? 'R' : 'P'}:${cellX},${cellZ}`;

      let acc = chunkMap.get(chunkKey);
      if (!acc) {
        acc = {
          material: mat,
          name: `${matTag}_${cellX}_${cellZ}`,
          castBase: cls.castShadowBase,
          isRailing: cls.isRailing,
          receiveShadow: cls.receiveShadow,
          renderOrder: cls.isDecal ? 1 : 0,
          positions: [],
          normals: [],
          uvs: [],
          hasUv,
        };
        chunkMap.set(chunkKey, acc);
      }

      if (normAttr) {
        _na.fromBufferAttribute(normAttr, ia).applyMatrix3(_normalMat).normalize();
        _nb.fromBufferAttribute(normAttr, ib).applyMatrix3(_normalMat).normalize();
        _nc.fromBufferAttribute(normAttr, ic).applyMatrix3(_normalMat).normalize();
      } else {
        _ab.set(bx - ax, by - ay, bz - az);
        _ac.set(cx - ax, cy - ay, cz - az);
        _na.crossVectors(_ab, _ac).normalize();
        _nb.copy(_na);
        _nc.copy(_na);
      }

      acc.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      acc.normals.push(_na.x, _na.y, _na.z, _nb.x, _nb.y, _nb.z, _nc.x, _nc.y, _nc.z);
      if (acc.hasUv && uvAttr) {
        acc.uvs.push(
          uvAttr.getX(ia), uvAttr.getY(ia),
          uvAttr.getX(ib), uvAttr.getY(ib),
          uvAttr.getX(ic), uvAttr.getY(ic),
        );
      }

      // Geometric face normal for physics & wall collision
      _ab.set(bx - ax, by - ay, bz - az);
      _ac.set(cx - ax, cy - ay, cz - az);
      _triNorm.crossVectors(_ab, _ac);
      const area2 = _triNorm.length();
      if (area2 < 1e-4) continue;
      // Note: some exported road faces may be wound downward (doubleSided); take abs for drivable check
      const nyAbs = Math.abs(_triNorm.y) / area2;
      const nySigned = _triNorm.y / area2;

      if (cls.isDrivable && nyAbs >= 0.55) {
        const rec = createTriangleRecord(
          ax, ay, az,
          bx, by, bz,
          cx, cy, cz,
          cls.surfaceType,
          cls.gripScale,
        );
        if (rec) surfaceTriangles.push(rec);

        if (cls.isAnyRoad && nyAbs > 0.96) {
          const midY = (ay + by + cy) / 3;
          const area = area2 * 0.5;
          // Prefer flat harbor-level asphalt triangles near y = 0 for clean initial spawn
          if (Math.abs(midY) < 0.8 && area >= 4.0) {
            let ux = 1;
            let uz = 0;
            if (routeSegments.length > 0) {
              let bestDistSq = Infinity;
              for (let r = 0; r < routeSegments.length; r++) {
                const seg = routeSegments[r];
                const d2 = (seg.mx - centroidX) ** 2 + (seg.mz - centroidZ) ** 2;
                if (d2 < bestDistSq) {
                  bestDistSq = d2;
                  ux = seg.dx;
                  uz = seg.dz;
                }
              }
            } else {
              const e0x = bx - ax;
              const e0z = bz - az;
              const l0 = Math.hypot(e0x, e0z) || 1;
              ux = e0x / l0;
              uz = e0z / l0;
            }
            spawnCandidates.push({
              cx: centroidX,
              cz: centroidZ,
              cy: midY,
              area,
              isPrimary: cls.isPrimaryRoad,
              dirX: ux,
              dirZ: uz,
            });
          }
        }
      }

      // Extract solid steep walls/barriers/pillars around drivable elevation range
      if (cls.isObstacle && Math.abs(nySigned) < 0.45) {
        const triMinY = Math.min(ay, by, cy);
        const triMaxY = Math.max(ay, by, cy);
        if (triMaxY - triMinY >= 0.35 && triMaxY >= 0.2 && triMinY <= 46) {
          const dAB = (bx - ax) ** 2 + (bz - az) ** 2;
          const dAC = (cx - ax) ** 2 + (cz - az) ** 2;
          const dBC = (cx - bx) ** 2 + (cz - bz) ** 2;
          let p1x = ax;
          let p1z = az;
          let p2x = bx;
          let p2z = bz;
          let maxD = dAB;
          if (dAC > maxD) {
            maxD = dAC;
            p2x = cx;
            p2z = cz;
          }
          if (dBC > maxD) {
            maxD = dBC;
            p1x = bx;
            p1z = bz;
            p2x = cx;
            p2z = cz;
          }
          if (maxD >= 0.5 && maxD <= 900) {
            const k1 = `${Math.round(p1x * 2)},${Math.round(p1z * 2)}`;
            const k2 = `${Math.round(p2x * 2)},${Math.round(p2z * 2)}`;
            const edgeKey = `${k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`}|${Math.round(triMinY * 0.5)}`;
            if (!seenWallKeys.has(edgeKey)) {
              seenWallKeys.add(edgeKey);
              wallBuildings.push(
                buildThinWallBuilding(
                  wallBuildings.length,
                  p1x,
                  p1z,
                  p2x,
                  p2z,
                  triMinY,
                  triMaxY,
                ),
              );
            }
          }
        }
      }
    }
  });

  const cullableChunks: Array<{mesh: THREE.Mesh; cx: number; cz: number; radius: number}> = [];
  chunkMap.forEach((acc) => {
    if (acc.positions.length === 0) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
    if (acc.hasUv && acc.uvs.length > 0) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
    }
    g.computeBoundingBox();
    g.computeBoundingSphere();

    const mesh = new THREE.Mesh(g, acc.material);
    mesh.name = acc.name;
    mesh.renderOrder = acc.renderOrder;
    mesh.frustumCulled = true;
    mesh.receiveShadow = acc.receiveShadow;
    mesh.castShadow = !isSoftwareGl && acc.castBase && !acc.isRailing;
    // Freeze static world matrices so Three.js skips redundant per-frame matrix updates
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    if (acc.castBase) {
      if (acc.isRailing) shadowRailingChunks.push(mesh);
      else shadowStructureChunks.push(mesh);
    }
    if (g.boundingSphere) {
      cullableChunks.push({
        mesh,
        cx: g.boundingSphere.center.x,
        cz: g.boundingSphere.center.z,
        radius: g.boundingSphere.radius,
      });
    }
    group.add(mesh);
  });

  // Dispose raw unchunked source geometries
  rawCity.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.geometry.dispose();
  });

  const surfaceIndex = createMeshSurfaceIndex(surfaceTriangles, {
    fallbackHeight: 0.0,
    cellSizeM: 18,
    streetName: 'Большой город',
  });

  // Soft outer perimeter walls just outside city bounds
  const pad = 25;
  const px0 = worldMinX - pad;
  const px1 = worldMaxX + pad;
  const pz0 = worldMinZ - pad;
  const pz1 = worldMaxZ + pad;
  wallBuildings.push(
    buildThinWallBuilding(wallBuildings.length, px0, pz0, px1, pz0, -10, 60),
    buildThinWallBuilding(wallBuildings.length, px1, pz0, px1, pz1, -10, 60),
    buildThinWallBuilding(wallBuildings.length, px1, pz1, px0, pz1, -10, 60),
    buildThinWallBuilding(wallBuildings.length, px0, pz1, px0, pz0, -10, 60),
  );

  const obstacleWorld = emptyWorldModel(wallBuildings, {
    minX: px0 - 20,
    minY: -pz1 - 20,
    maxX: px1 + 20,
    maxY: -pz0 + 20,
  });

  // Spawn dead-straight in the right-hand lane of a flat ground-level road-straight near city center
  let chosenX = 0;
  let chosenZ = 0;
  let chosenDirX = 1;
  let chosenDirZ = 0;
  let foundPreferred = false;

  if (straightTiles.length > 0) {
    const scored = straightTiles.map((t) => {
      let run = 0;
      for (const step of [-10, 10, 20, 30, 40]) {
        const s = surfaceIndex.sample(t.cx + t.dx * step, t.cz + t.dz * step, t.cy);
        if (s.surfaceType === 'asphalt' && Math.abs(s.height - t.cy) < 0.8) run++;
      }
      let revRun = 0;
      for (const step of [-10, 10, 20, 30, 40]) {
        const s = surfaceIndex.sample(t.cx - t.dx * step, t.cz - t.dz * step, t.cy);
        if (s.surfaceType === 'asphalt' && Math.abs(s.height - t.cy) < 0.8) revRun++;
      }
      const bestRun = Math.max(run, revRun);
      const distCenter = Math.hypot(t.cx, t.cz);
      return {
        t,
        useRev: revRun > run,
        score: bestRun * 140 - distCenter,
      };
    });
    scored.sort((a, b) => b.score - a.score);

    for (const item of scored) {
      const dx = item.useRev ? -item.t.dx : item.t.dx;
      const dz = item.useRev ? -item.t.dz : item.t.dz;
      const rx = -dz;
      const rz = dx;
      const sx = item.t.cx + rx * 1.65;
      const sz = item.t.cz + rz * 1.65;
      const centerSurf = surfaceIndex.sample(sx, sz, item.t.cy);
      if (centerSurf.surfaceType !== 'asphalt') continue;

      let ok = true;
      for (const dist of [-6, 0, 8, 16]) {
        const px = sx + dx * dist;
        const pz = sz + dz * dist;
        const ps = surfaceIndex.sample(px, pz, centerSurf.height);
        if (ps.surfaceType !== 'asphalt' || Math.abs(ps.height - centerSurf.height) > 0.8) {
          ok = false;
          break;
        }
        const col = resolveBuildingCollisions(px, pz, dx, dz, -rx, -rz, 1.15, 2.4, obstacleWorld, ps.height);
        if (col.hit) {
          ok = false;
          break;
        }
      }
      if (ok) {
        chosenX = sx;
        chosenZ = sz;
        chosenDirX = dx;
        chosenDirZ = dz;
        foundPreferred = true;
        break;
      }
    }
  }

  if (!foundPreferred && spawnCandidates.length > 0) {
    spawnCandidates.sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      return Math.hypot(a.cx, a.cz) - Math.hypot(b.cx, b.cz);
    });
    chosenX = spawnCandidates[0].cx;
    chosenZ = spawnCandidates[0].cz;
    chosenDirX = spawnCandidates[0].dirX;
    chosenDirZ = spawnCandidates[0].dirZ;
  }

  const spawnSurf = surfaceIndex.sample(chosenX, chosenZ, 0);
  const spawnPose: SpawnPose = {
    mapX: chosenX,
    mapY: -chosenZ,
    x: chosenX,
    y: spawnSurf.height,
    z: chosenZ,
    // carChassis heading convention: fwd = (cos(heading), 0, -sin(heading))
    heading: Math.atan2(-chosenDirZ, chosenDirX),
    streetName: 'Большой город',
    normal: spawnSurf.normal,
  };

  group.updateMatrixWorld(true);
  const asphaltTex = createAsphaltTexture(maxAnisotropy);

  // Cache last draw-distance cull state so stationary frames skip chunk scans completely
  let lastCullX = Number.NaN;
  let lastCullZ = Number.NaN;
  let lastCullDist = Number.NaN;

  return {
    group,
    asphaltTexture: asphaltTex,
    surfaceIndex,
    obstacleWorld,
    spawnPose,
    setShadows(enabled: boolean, includeRailings = false) {
      const active = !isSoftwareGl && enabled;
      for (const m of shadowStructureChunks) m.castShadow = active;
      for (const m of shadowRailingChunks) m.castShadow = active && includeRailings;
    },
    updateDrawDistance(camX: number, camZ: number, drawDistanceM: number) {
      if (
        Math.abs(drawDistanceM - lastCullDist) < 1 &&
        Math.hypot(camX - lastCullX, camZ - lastCullZ) < 10
      ) {
        return;
      }
      lastCullX = camX;
      lastCullZ = camZ;
      lastCullDist = drawDistanceM;
      const maxRange = drawDistanceM + 140;
      for (let i = 0; i < cullableChunks.length; i++) {
        const ch = cullableChunks[i];
        const dist = Math.hypot(ch.cx - camX, ch.cz - camZ) - ch.radius;
        ch.mesh.visible = dist <= maxRange;
      }
    },
    dispose() {
      asphaltTex.dispose();
      colormapTex.dispose();
      const disposedMats = new Set<THREE.Material>();
      group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (!disposedMats.has(material)) {
            disposedMats.add(material);
            material.dispose();
          }
        }
      });
    },
  };
}


