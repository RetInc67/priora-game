import * as THREE from 'three';
import {createWallMesh} from '../world/wallMesh';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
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

const CITY_CHUNK_SIZE_M = 80;
/**
 * russian_streets (uncompressed obj2gltf GLB split into map.part00..02, listed in parts.txt):
 *  - footprint ≈ 238 m × 196 m (1,438 meshes, 194 materials, 168 stub 1x1/324B textures)
 *  - All embedded images are empty Assetto Corsa placeholders -> rescued with high-detail Canvas PBR maps
 *  - Loaded by concatenating parts from parts.txt into a single Blob via GLTFLoader (no DRACOLoader)
 */
const CITY_MODEL_SCALE = 1.0;

async function fetchCityBlobFromParts(baseUrl: string): Promise<Blob> {
  const res = await fetch(`${baseUrl}parts.txt`);
  if (!res.ok) {
    throw new Error(`Не удалось загрузить parts.txt (${res.status})`);
  }
  const text = await res.text();
  const names = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (names.length === 0) {
    throw new Error('Файл parts.txt пуст — нет списка частей карты');
  }

  const buffers = new Array<ArrayBuffer>(names.length);
  const CONCURRENCY = 3;
  for (let start = 0; start < names.length; start += CONCURRENCY) {
    const batch = names.slice(start, start + CONCURRENCY);
    const loaded = await Promise.all(
      batch.map(async (name) => {
        const partRes = await fetchBinaryChecked(`${baseUrl}${name}`);
        return partRes.arrayBuffer();
      }),
    );
    for (let i = 0; i < loaded.length; i++) {
      buffers[start + i] = loaded[i];
    }
  }

  // Validate header from the first chunk before building the combined Blob
  if (buffers[0] && buffers[0].byteLength >= 12) {
    const head = new Uint8Array(buffers[0], 0, 4);
    const magic = String.fromCharCode(head[0], head[1], head[2], head[3]);
    if (magic !== 'glTF') {
      assertValidGlbBuffer(buffers[0], `${baseUrl}${names[0]}`);
    }
  }
  return new Blob(buffers, {type: 'model/gltf-binary'});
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

function getRootGroupName(obj: THREE.Object3D, root: THREE.Object3D): string {
  let curr: THREE.Object3D | null = obj;
  let last = obj.name || '';
  while (curr && curr !== root) {
    if (curr.name) last = curr.name;
    curr = curr.parent;
  }
  return last;
}

function getMeshTag(
  cls: ReturnType<typeof classifyMeshSurface>,
  name: string,
  matName: string,
): string {
  if (cls.isWater) return `CityWaterBlue_${name}`;
  if (cls.isGroundPlane) return `ConcreteIsland_${name}`;
  if (cls.isDecal) return 'BigCityDecal';
  if (cls.isBarrier) return 'BigCityBarrier';
  if (cls.isHubOrYard) return /^RoadYard$/i.test(matName) ? 'BigCityYard' : 'BigCityHub';
  if (cls.isAnyRoad) return 'BigCityRoad';
  if (cls.isCurb) return 'BigCityCurb';
  if (cls.isSidewalk) return 'BigCitySidewalk';
  return matName || name;
}

function classifyMeshSurface(
  name: string,
  matName: string,
  groupName: string,
): {
  skipVisual: boolean;
  isWater: boolean;
  isDrivable: boolean;
  surfaceType: DriveSurfaceType;
  gripScale: number;
  isGroundPlane: boolean;
  isDecal: boolean;
  isPrimaryRoad: boolean;
  isAnyRoad: boolean;
  isHubOrYard: boolean;
  isCurb: boolean;
  isSidewalk: boolean;
  isRailing: boolean;
  isBarrier: boolean;
  isGroundTile: boolean;
  castShadowBase: boolean;
  receiveShadow: boolean;
  isObstacle: boolean;
  renderOrder: number;
} {
  // Strip obj2gltf "m0_" prefix so all Assetto Corsa & VBSP rules match cleanly
  const m = matName.trim().replace(/^m\d+_/i, '');
  const n = name.trim().replace(/^m\d+_/i, '');
  const g = groupName.trim().replace(/^m\d+_/i, '');

  const base = {
    skipVisual: false,
    isWater: false,
    isDrivable: false,
    surfaceType: 'terrain' as DriveSurfaceType,
    gripScale: 0.78,
    isGroundPlane: false,
    isDecal: false,
    isPrimaryRoad: false,
    isAnyRoad: false,
    isHubOrYard: false,
    isCurb: false,
    isSidewalk: false,
    isRailing: false,
    isBarrier: false,
    isGroundTile: false,
    castShadowBase: false,
    receiveShadow: true,
    isObstacle: false,
    renderOrder: 0,
  };

  const lowerN = n.toLowerCase();
  const lowerM = m.toLowerCase();

  // Hide Assetto Corsa technical helpers & black backface duplicates
  if (
    /^ac_/i.test(n) ||
    /^(ac_|__)/i.test(g) ||
    /backface|invis|trigger|hotlap|time_gate|collision_only/i.test(n) ||
    /^(black222|invisible|collision)$/i.test(m)
  ) {
    return {...base, skipVisual: true};
  }

  // Water bodies
  if (/^(CityWaterBlue|ocean__|Object865)/i.test(m) || /water|river|lake|reka/i.test(n)) {
    return {
      ...base,
      isWater: true,
      gripScale: 0.5,
      receiveShadow: false,
      renderOrder: -2,
    };
  }

  // Non-collision decorative props (Garry's Mod/AC nocol_ prefix & floating light sprites)
  if (/^nocol_/i.test(n) || /^#?light_/i.test(n)) {
    const isFoliageProp = /^alpha_/i.test(m) || /tree|leaf|foliage|bush|kust|hedgerow|hawthorn/i.test(lowerN);
    return {
      ...base,
      isDrivable: false,
      isObstacle: false,
      castShadowBase: isFoliageProp,
      isRailing: isFoliageProp,
      receiveShadow: true,
      renderOrder: 0,
    };
  }

  // Alpha-cutout foliage / tree canopies (visual with leafy shadows, no wall snagging)
  if (/^alpha_/i.test(m) || /tree|leaf|foliage|bush|kust|hedgerow|hawthorn/i.test(lowerN)) {
    return {
      ...base,
      isDrivable: false,
      isObstacle: false,
      castShadowBase: true,
      isRailing: true,
      receiveShadow: true,
      renderOrder: 0,
    };
  }

  // Alpha-cutout rules already handled above

  // Grass terrain (1GRASS_* & broken DDS grass material_3 / material_93)
  if (
    /^1?grass/i.test(n) ||
    /^(material_3|material_93)$/i.test(m) ||
    /grass|trav|lawn/i.test(lowerN)
  ) {
    return {
      ...base,
      isDrivable: true,
      surfaceType: 'terrain',
      gripScale: 0.72,
      isGroundTile: true,
      receiveShadow: true,
      renderOrder: -1,
    };
  }

  // Curbs (1KERB_*)
  if (/^1?kerb|^curb|_curb$/i.test(n) || /^bord$/i.test(m)) {
    return {
      ...base,
      isDrivable: true,
      surfaceType: 'sidewalk',
      gripScale: 0.88,
      isCurb: true,
      renderOrder: 0,
    };
  }

  // Dedicated primary asphalt road sheets in russian_streets.glb (1ROAD_SUB0_1, SUB10.001)
  if (
    /^1ROAD_SUB0_1$/i.test(n) ||
    /^1ROAD_SUB0_1ROAD_SUB0_SUB10\.001_1$/i.test(n) ||
    /^material_1$/i.test(m) ||
    (/^(Road|RoadDouble|Road1|Road2x|Road2x2|Road3)$/i.test(m) && !/yard/i.test(m))
  ) {
    return {
      ...base,
      isDrivable: true,
      surfaceType: 'asphalt',
      gripScale: 1.0,
      isPrimaryRoad: true,
      isAnyRoad: true,
      isObstacle: false,
      renderOrder: 0,
    };
  }

  // Merged VBSP/AC road & world blocks (1ROAD_SUB0_*):
  // Horizontal triangles act as drivable ground/asphalt; vertical triangles act as solid building walls!
  if (/road|asphalt|street|lane|pavement|sidewalk/i.test(lowerN) || /asphalt|road/i.test(lowerM)) {
    return {
      ...base,
      isDrivable: true,
      surfaceType: 'asphalt',
      gripScale: 0.96,
      isAnyRoad: true,
      isObstacle: true,
      castShadowBase: true,
      renderOrder: 0,
    };
  }

  // Transparent crosswalk decals & painted lines
  if (/^(decal1|DoubleWhiteLine|WhiteBayLine|BusStopBlue)$/i.test(m) || /crosswalk/i.test(lowerN)) {
    return {
      ...base,
      isDecal: true,
      surfaceType: 'asphalt',
      gripScale: 1.0,
      renderOrder: 2,
    };
  }

  // Concrete ground plane
  if (/^(IslandConcreteGround|FlatConcreteAsphaltBase)$/i.test(m) || /^ConcreteIsland/i.test(n)) {
    return {
      ...base,
      isDrivable: true,
      surfaceType: 'sidewalk',
      gripScale: 0.88,
      isGroundPlane: true,
      isGroundTile: true,
      renderOrder: -2,
    };
  }

  // Glass windows (skip wall generation only if purely interior trim, keep solid otherwise)
  if (/^(material_31|material_33|material_62)$/i.test(m)) {
    return {
      ...base,
      isObstacle: true,
      castShadowBase: false,
      receiveShadow: true,
      renderOrder: 0,
    };
  }

  // Solid buildings, fences (1WALL_*, metzaborik), poles (stolb), parked cars (uaz, car005), benches, props
  if (
    /^1?wall/i.test(n) ||
    /house|build|panel|brick|fence|zabor|stolb|pole|uaz|car00|balkon|garag|skame|bench|kiosk|shop|door|booth/i.test(
      lowerN,
    ) ||
    /^vbsp_object/i.test(lowerN)
  ) {
    return {
      ...base,
      isDrivable: false,
      isBarrier: true,
      isObstacle: true,
      castShadowBase: true,
      receiveShadow: true,
      renderOrder: 0,
    };
  }

  // Any other visible static prop with height becomes a solid obstacle if vertical and casts shadows
  return {
    ...base,
    isObstacle: !/laptop|lampa|lampochk/i.test(lowerM),
    castShadowBase: true,
    receiveShadow: true,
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
  bounds = {minX: -800, minY: -600, maxX: 800, maxY: 600},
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

function createAsphaltPbr(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;

  const rc = document.createElement('canvas');
  rc.width = rc.height = size;
  const rctx = rc.getContext('2d')!;

  // Base dark-grey Russian asphalt
  ctx.fillStyle = '#36393e';
  ctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#d4d4d4'; // ~0.83 matte roughness
  rctx.fillRect(0, 0, size, size);

  let seed = 104729;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // Subtle darker wheel-rut wear lanes
  for (const lx of [size * 0.25, size * 0.75]) {
    const grad = ctx.createLinearGradient(lx - 58, 0, lx + 58, 0);
    grad.addColorStop(0, 'rgba(20,22,26,0)');
    grad.addColorStop(0.5, 'rgba(18,20,24,0.28)');
    grad.addColorStop(1, 'rgba(20,22,26,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(lx - 58, 0, 116, size);

    const rgrad = rctx.createLinearGradient(lx - 58, 0, lx + 58, 0);
    rgrad.addColorStop(0, 'rgba(150,150,150,0)');
    rgrad.addColorStop(0.5, 'rgba(148,148,148,0.45)');
    rgrad.addColorStop(1, 'rgba(150,150,150,0)');
    rctx.fillStyle = rgrad;
    rctx.fillRect(lx - 58, 0, 116, size);
  }

  // Fine mineral stone aggregate grain
  for (let i = 0; i < 24000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1 + (rand() > 0.75 ? 1 : 0);
    const g = 34 + Math.floor(rand() * 58);
    ctx.fillStyle = `rgba(${g},${g + 1},${g + 3},${0.16 + rand() * 0.28})`;
    ctx.fillRect(x, y, w, w);
    const rv = 185 + Math.floor(rand() * 60);
    rctx.fillStyle = `rgba(${rv},${rv},${rv},0.3)`;
    rctx.fillRect(x, y, w, w);
  }

  // Tar-sealed cracks (slightly glossier in roughnessMap)
  ctx.lineCap = 'round';
  rctx.lineCap = 'round';
  for (let k = 0; k < 6; k++) {
    let cx = rand() * size;
    let cy = rand() * size;
    let ang = rand() * Math.PI * 2;
    ctx.strokeStyle = 'rgba(22,23,26,0.68)';
    ctx.lineWidth = 1.1 + rand() * 1.2;
    rctx.strokeStyle = 'rgba(95,95,95,0.75)';
    rctx.lineWidth = 2.2;
    ctx.beginPath();
    rctx.beginPath();
    ctx.moveTo(cx, cy);
    rctx.moveTo(cx, cy);
    for (let s = 0; s < 14; s++) {
      ang += (rand() - 0.5) * 0.85;
      cx += Math.cos(ang) * (8 + rand() * 12);
      cy += Math.sin(ang) * (8 + rand() * 12);
      ctx.lineTo(cx, cy);
      rctx.lineTo(cx, cy);
    }
    ctx.stroke();
    rctx.stroke();
  }

  // Subtle weathered white dashed centerline & faint yellow edge guide markings
  ctx.fillStyle = 'rgba(224,224,218,0.58)';
  ctx.fillRect(size * 0.5 - 5, 22, 10, 118);
  ctx.fillRect(size * 0.5 - 5, 278, 10, 118);
  ctx.fillStyle = 'rgba(218,186,92,0.42)';
  ctx.fillRect(10, 0, 7, size);
  ctx.fillRect(size - 17, 0, 7, size);

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(rc);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;

  return {map, roughnessMap};
}

function createProceduralGrassTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#476135';
  ctx.fillRect(0, 0, size, size);
  let seed = 481516;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Soil / moss / dry grass mottled patches
  for (let i = 0; i < 420; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 4 + rand() * 14;
    const v = rand();
    ctx.fillStyle =
      v < 0.25
        ? 'rgba(54,68,38,0.28)'
        : v < 0.6
          ? 'rgba(84,110,56,0.26)'
          : v < 0.85
            ? 'rgba(104,112,62,0.20)'
            : 'rgba(68,58,40,0.18)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Fine grass blades
  for (let i = 0; i < 8500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const h = 2 + rand() * 5;
    const tilt = (rand() - 0.5) * 3;
    const v = rand();
    ctx.strokeStyle =
      v < 0.35
        ? 'rgba(46,72,34,0.55)'
        : v < 0.72
          ? 'rgba(88,118,58,0.48)'
          : 'rgba(124,132,74,0.40)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + tilt, y - h);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createProceduralConcreteTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#9c9991';
  ctx.fillRect(0, 0, size, size);
  let seed = 918273;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 6500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const shade = 138 + Math.floor((rand() - 0.5) * 48);
    ctx.fillStyle = `rgba(${shade},${shade - 2},${shade - 5},0.35)`;
    ctx.fillRect(x, y, 2, 2);
  }
  // Paving / curb slab expansion seams
  ctx.fillStyle = 'rgba(65,64,58,0.42)';
  for (let p = 0; p < size; p += 64) {
    ctx.fillRect(0, p, size, 2);
    ctx.fillRect(p, 0, 2, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createBarkWoodTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#5c4b3c';
  ctx.fillRect(0, 0, size, size);
  let seed = 88217;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 380; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1 + rand() * 3.5;
    const h = 14 + rand() * 48;
    const v = rand();
    ctx.fillStyle = v < 0.5 ? 'rgba(42,32,24,0.48)' : 'rgba(116,96,76,0.38)';
    ctx.fillRect(x, y, w, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createProceduralFoliageTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  let seed = 733199;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Subtle twigs underneath leaf clusters
  ctx.strokeStyle = '#3f3224';
  ctx.lineWidth = 2.5;
  for (let t = 0; t < 10; t++) {
    const x = 35 + rand() * (size - 70);
    const y = 35 + rand() * (size - 70);
    const ang = rand() * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(ang) * 42, y + Math.sin(ang) * 42);
    ctx.stroke();
  }
  const palette = ['#2f5224', '#3f672d', '#4f7a38', '#26441d', '#628a40', '#547334'];
  for (let i = 0; i < 240; i++) {
    const cx = 18 + rand() * (size - 36);
    const cy = 18 + rand() * (size - 36);
    const rx = 7 + rand() * 12;
    const ry = 4 + rand() * 8;
    const ang = rand() * Math.PI * 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ang);
    ctx.fillStyle = palette[Math.floor(rand() * palette.length)];
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createProceduralLatticeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = '#6f797f';
  ctx.lineWidth = 4;
  for (let i = -size; i <= size * 2; i += 24) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i + size, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
  }
  ctx.lineWidth = 6;
  ctx.strokeRect(2, 2, size - 4, size - 4);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

interface BuildingFacadePbr {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

function createBuildingFacadePbr(
  variant: 0 | 1 | 2 | 3,
  maxAnisotropy: number,
): BuildingFacadePbr {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;

  const rc = document.createElement('canvas');
  rc.width = rc.height = size;
  const rctx = rc.getContext('2d')!;

  const baseColors = ['#9c9a92', '#b0a28d', '#8e5b49', '#8c969e'];
  ctx.fillStyle = baseColors[variant];
  ctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#e6e6e6'; // ~0.90 matte concrete/brick
  rctx.fillRect(0, 0, size, size);

  let seed = 4100 + variant * 997;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  if (variant === 2) {
    // Authentic Russian staggered terracotta brick courses
    const bh = 12;
    const bw = 28;
    for (let y = 0; y < size; y += bh) {
      const off = (Math.floor(y / bh) % 2) * (bw / 2);
      for (let x = -bw; x < size + bw; x += bw) {
        const d = Math.floor((rand() - 0.5) * 32);
        ctx.fillStyle = `rgb(${142 + d},${91 + Math.floor(d * 0.7)},${73 + Math.floor(d * 0.6)})`;
        ctx.fillRect(x + off + 1, y + 1, bw - 2, bh - 2);
      }
      ctx.fillStyle = 'rgba(182,175,164,0.28)';
      ctx.fillRect(0, y, size, 1);
    }
  } else {
    // Precast Soviet concrete panel plaster grain + subtle vertical grime
    for (let i = 0; i < 14000; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const shade = variant === 0 ? 155 : variant === 1 ? 175 : 145;
      const d = Math.floor((rand() - 0.5) * 38);
      ctx.fillStyle = `rgba(${shade + d},${shade + d - 3},${shade + d - 7},0.28)`;
      ctx.fillRect(x, y, 2, 2);
    }
    // Panel seam joints (4 cols x 4 floors)
    ctx.fillStyle = 'rgba(52,50,46,0.42)';
    for (let p = 0; p < size; p += 128) {
      ctx.fillRect(0, p, size, 3);
      ctx.fillRect(p, 0, 3, size);
      const wg = ctx.createLinearGradient(0, p + 3, 0, p + 22);
      wg.addColorStop(0, 'rgba(42,40,36,0.24)');
      wg.addColorStop(1, 'rgba(42,40,36,0)');
      ctx.fillStyle = wg;
      ctx.fillRect(0, p + 3, size, 19);
      ctx.fillStyle = 'rgba(52,50,46,0.42)';
    }
  }

  // Rows of recessed Russian apartment windows & balconies
  const cols = 4;
  const rows = 4;
  const cellW = size / cols;
  const cellH = size / rows;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cx = col * cellW;
      const cy = row * cellH;
      const isBalcony = variant !== 2 && (col === 1 || (variant === 0 && col === 3)) && rand() > 0.25;

      // Window opening
      const wx = cx + 26;
      const wy = cy + 28;
      const ww = cellW - 52;
      const wh = cellH - 58;

      // Concrete lintel / recess shadow
      ctx.fillStyle = 'rgba(42,40,38,0.45)';
      ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);

      // White / weathered frame
      ctx.fillStyle = variant === 2 ? '#e0ddd4' : '#d2d0c8';
      ctx.fillRect(wx, wy, ww, wh);

      // Glossy glass pane (low roughness in roughnessMap)
      const lit = rand() > 0.72;
      const glassGrad = ctx.createLinearGradient(wx, wy, wx + ww, wy + wh);
      if (lit) {
        glassGrad.addColorStop(0, '#6e6a56');
        glassGrad.addColorStop(1, '#4c5258');
      } else {
        glassGrad.addColorStop(0, '#2a3d4f');
        glassGrad.addColorStop(0.55, '#3b5267');
        glassGrad.addColorStop(1, '#1e2c3a');
      }
      ctx.fillStyle = glassGrad;
      ctx.fillRect(wx + 5, wy + 5, ww - 10, wh - 10);

      // Subtle curtains / blinds hint
      if (rand() > 0.45) {
        ctx.fillStyle = 'rgba(205,198,184,0.22)';
        ctx.fillRect(wx + 5, wy + 5, (ww - 10) * 0.3, wh - 10);
      }

      // Smooth reflective glass in roughnessMap
      rctx.fillStyle = '#363636'; // ~0.21 roughness
      rctx.fillRect(wx + 5, wy + 5, ww - 10, wh - 10);

      // Window mullions (T-shape typical for khrushchyovka)
      ctx.fillStyle = '#d0cec6';
      ctx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);
      ctx.fillRect(wx, wy + wh * 0.36, ww, 4);

      // Concrete window sill
      ctx.fillStyle = '#bab6ac';
      ctx.fillRect(wx - 6, wy + wh, ww + 12, 7);

      // Balcony slab & guardrail bar
      if (isBalcony) {
        ctx.fillStyle = variant === 1 ? '#a49885' : '#8d8c85';
        ctx.fillRect(cx + 10, cy + cellH - 36, cellW - 20, 30);
        ctx.fillStyle = 'rgba(40,38,34,0.45)';
        ctx.fillRect(cx + 10, cy + cellH - 6, cellW - 20, 6);
        ctx.fillStyle = '#53585c';
        ctx.fillRect(cx + 10, cy + cellH - 42, cellW - 20, 4);
        ctx.fillStyle = 'rgba(220,220,220,0.9)';
        rctx.fillStyle = '#e6e6e6';
        rctx.fillRect(cx + 10, cy + cellH - 42, cellW - 20, 42);
      }
    }
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(rc);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;

  return {map, roughnessMap};
}

function hasWorkingTextureImage(tex: THREE.Texture | null | undefined): boolean {
  if (!tex || !tex.image) return false;
  const img = tex.image as {width?: number; height?: number; naturalWidth?: number; naturalHeight?: number};
  const w = typeof img.naturalWidth === 'number' ? img.naturalWidth : img.width;
  const h = typeof img.naturalHeight === 'number' ? img.naturalHeight : img.height;
  // Reject 1x1 / 2x2 / 324B solid stub placeholders embedded during AC -> OBJ -> GLB export
  if (typeof w === 'number' && typeof h === 'number') {
    return w > 4 && h > 4;
  }
  if (typeof w === 'number') return w > 4;
  return true;
}

/**
 * Loads uncompressed russian_streets (map.part00..02 from parts.txt) into a Blob via GLTFLoader:
 *  - No DRACOLoader needed
 *  - Automatic cleanup of AC_* helpers and *BACKFACE* duplicates
 *  - Full procedural HTML5 Canvas PBR textures (asphalt+markings+roughnessMap, 4 Russian facades,
 *    grass, concrete slabs, bark/wood, leafy foliage cutout with alphaTest 0.4, lattice)
 *  - Soft shadows (castShadow + receiveShadow on buildings, poles, trees, parked cars; receiveShadow on road)
 *  - Solid wall/obstacle collisions + sloped road surface physics + flat asphalt auto-spawn
 */

/**
 * Загружает новую карту Санкт-Петербурга: визуальная геометрия отдельно,
 * физическая геометрия берётся только из ground_* и walls_* коллайдера.
 */
export async function loadGlbCityVisual(
  maxAnisotropy: number,
  options: {isSoftwareGl?: boolean} = {},
): Promise<GlbCityVisual> {
  const appBase = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  const draco = new (await import('three/addons/loaders/DRACOLoader.js')).DRACOLoader();
  draco.setDecoderPath(`${appBase}draco/`);
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);

  const load = async (url: string) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Не удалось загрузить ${url}: HTTP ${response.status}`);
    const buffer = await response.arrayBuffer();
    assertValidGlbBuffer(buffer, url);
    return loader.parseAsync(buffer, appBase);
  };

  let visualGltf: Awaited<ReturnType<typeof load>>;
  let colliderGltf: Awaited<ReturnType<typeof load>>;
  try {
    [visualGltf, colliderGltf] = await Promise.all([
      load(`${appBase}spb_visual.glb`),
      load(`${appBase}spb_collider.glb`),
    ]);
  } finally {
    draco.dispose();
  }

  const group = new THREE.Group();
  group.name = 'SaintPetersburgVisual';
  const visual = visualGltf.scene;
  visual.name = 'SaintPetersburgVisualMesh';
  visual.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = true;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of materials) {
        if (mat instanceof THREE.MeshStandardMaterial) {
          mat.envMapIntensity = Math.min(mat.envMapIntensity || 1, 0.8);
        }
      }
    }
  });
  group.add(visual);
  group.updateMatrixWorld(true);

  const collider = colliderGltf.scene;
  collider.updateMatrixWorld(true);
  const triangles: SurfaceTriangle[] = [];
  const wallMeshes: THREE.Mesh[] = [];

  collider.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const name = obj.name || '';
    const isGround = name.startsWith('ground_');
    const isWall = name.startsWith('walls_');
    if (!isGround && !isWall) return;

    const geometry = obj.geometry as THREE.BufferGeometry;
    const position = geometry.getAttribute('position');
    if (!position) return;
    const index = geometry.getIndex();
    const count = index ? index.count : position.count;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();

    if (isGround) {
      for (let i = 0; i + 2 < count; i += 3) {
        a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(obj.matrixWorld);
        b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(obj.matrixWorld);
        c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(obj.matrixWorld);
        const tri = createTriangleRecord(
          a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, 'asphalt', 1,
        );
        if (tri && tri.normalY > 0.35) triangles.push(tri);
      }
    } else {
      wallMeshes.push(obj);
    }
  });

  let wallSize = 0;
  for (const m of wallMeshes) wallSize += (m.geometry.index ?? m.geometry.getAttribute('position')).count * 3;
  const wallVerts = new Float32Array(wallSize);
  const v = new THREE.Vector3();
  let offset = 0;
  for (const m of wallMeshes) {
    const position = m.geometry.getAttribute('position');
    const index = m.geometry.index;
    const count = index ? index.count : position.count;
    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(m.matrixWorld);
      wallVerts[offset++] = v.x;
      wallVerts[offset++] = v.y;
      wallVerts[offset++] = v.z;
    }
    m.geometry.dispose();
  }

  if (triangles.length === 0) throw new Error('В spb_collider.glb не найдена геометрия ground_*');
  const surfaceIndex = createMeshSurfaceIndex(triangles, {
    cellSizeM: 12, streetName: 'Санкт-Петербург',
  });
  const obstacleWorld: WorldModel = {
    ...emptyWorldModel([], {minX: -1200, minY: -1200, maxX: 1200, maxY: 1200}),
    wallMesh: createWallMesh(wallVerts),
  };

  // spawn хранится в extras сцены GLB и GLTFLoader переносит его в userData.
  const spawnData = collider.userData.spawn ?? visual.userData.spawn;
  if (!Array.isArray(spawnData) || spawnData.length < 3) {
    throw new Error('В GLB отсутствует scene.userData.spawn');
  }
  const spawnX = Number(spawnData[0]);
  const spawnY = Number(spawnData[1]);
  const spawnZ = Number(spawnData[2]);
  const spawnSurface = surfaceIndex.sample(spawnX, spawnZ, spawnY);
  const spawnPose: SpawnPose = {
    mapX: spawnX, mapY: -spawnZ,
    x: spawnX, y: spawnSurface.height + 0.12, z: spawnZ,
    heading: 0, streetName: 'Санкт-Петербург',
    normal: spawnSurface.normal,
  };

  const asphaltTexture = new THREE.CanvasTexture(document.createElement('canvas'));
  asphaltTexture.image.width = asphaltTexture.image.height = 1;
  let lastCullX = Number.NaN, lastCullZ = Number.NaN, lastCullDist = Number.NaN;

  // Всё, что целиком за туманом, не рисуем
  const cullList: Array<{mesh: THREE.Mesh; sphere: THREE.Sphere}> = [];
  visual.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry.computeBoundingSphere();
    obj.matrixAutoUpdate = false;
    cullList.push({mesh: obj, sphere: obj.geometry.boundingSphere!.clone().applyMatrix4(obj.matrixWorld)});
  });

  return {
    group, asphaltTexture, surfaceIndex, obstacleWorld, spawnPose,
    setShadows(enabled: boolean) {
      const active = !(options.isSoftwareGl ?? false) && enabled;
      visual.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.castShadow = active;
      });
    },
    updateDrawDistance(camX: number, camZ: number, drawDistanceM: number) {
      for (const {mesh, sphere} of cullList) {
        const reach = drawDistanceM + sphere.radius;
        const dx = sphere.center.x - camX, dz = sphere.center.z - camZ;
        mesh.visible = dx * dx + dz * dz < reach * reach;
      }
    },
    dispose() {
      asphaltTexture.dispose();
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      const textures = new Set<THREE.Texture>();
      group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        geometries.add(obj.geometry);
        for (const mat of (Array.isArray(obj.material) ? obj.material : [obj.material])) {
          materials.add(mat);
          const m = mat as THREE.MeshStandardMaterial;
          if (m.map) textures.add(m.map);
          if (m.normalMap) textures.add(m.normalMap);
          if (m.roughnessMap) textures.add(m.roughnessMap);
        }
      });
      geometries.forEach((g) => g.dispose());
      textures.forEach((t) => t.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
