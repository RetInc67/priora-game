import * as THREE from 'three';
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
export async function loadGlbCityVisual(
  maxAnisotropy: number,
  options: {isSoftwareGl?: boolean} = {},
): Promise<GlbCityVisual> {
  const isSoftwareGl = options.isSoftwareGl ?? false;
  const appBase = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  const cityBaseUrl = `${appBase}models/city/`;

  const blob = await fetchCityBlobFromParts(cityBaseUrl);
  const blobUrl = URL.createObjectURL(blob);
  const loader = new GLTFLoader();
  let gltf;
  try {
    gltf = await loader.loadAsync(blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }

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

  const sanitizeMeshGeometry = (geo: THREE.BufferGeometry): boolean => {
    const pos = geo.getAttribute('position');
    if (!pos || pos.count === 0) return false;

    const validVert = new Uint8Array(pos.count);
    let hasBadPos = false;
    let firstValidIdx = -1;
    for (let i = 0; i < pos.count; i++) {
      const ok =
        Number.isFinite(pos.getX(i)) &&
        Number.isFinite(pos.getY(i)) &&
        Number.isFinite(pos.getZ(i));
      validVert[i] = ok ? 1 : 0;
      if (ok && firstValidIdx === -1) firstValidIdx = i;
      if (!ok) hasBadPos = true;
    }
    if (firstValidIdx === -1) return false;

    if (hasBadPos) {
      const idx = geo.getIndex();
      const count = idx ? idx.count : pos.count;
      const cleanIdx: number[] = [];
      for (let i = 0; i + 2 < count; i += 3) {
        const ia = idx ? idx.getX(i) : i;
        const ib = idx ? idx.getX(i + 1) : i + 1;
        const ic = idx ? idx.getX(i + 2) : i + 2;
        if (validVert[ia] && validVert[ib] && validVert[ic]) {
          cleanIdx.push(ia, ib, ic);
        }
      }
      if (cleanIdx.length === 0) return false;
      geo.setIndex(cleanIdx);

      // Replace unreferenced bad vertex positions with a valid on-mesh vertex so Three.js computeBoundingBox stays exact & NaN-free
      const fx = pos.getX(firstValidIdx);
      const fy = pos.getY(firstValidIdx);
      const fz = pos.getZ(firstValidIdx);
      for (let i = 0; i < pos.count; i++) {
        if (!validVert[i]) pos.setXYZ(i, fx, fy, fz);
      }
      pos.needsUpdate = true;
    }

    const uv = geo.getAttribute('uv');
    if (uv) {
      let hasBadUv = false;
      for (let i = 0; i < uv.count; i++) {
        if (!Number.isFinite(uv.getX(i)) || !Number.isFinite(uv.getY(i))) {
          uv.setXY(i, 0, 0);
          hasBadUv = true;
        }
      }
      if (hasBadUv) uv.needsUpdate = true;
    }

    const norm = geo.getAttribute('normal');
    if (norm) {
      let hasBadNorm = false;
      for (let i = 0; i < norm.count; i++) {
        if (
          !Number.isFinite(norm.getX(i)) ||
          !Number.isFinite(norm.getY(i)) ||
          !Number.isFinite(norm.getZ(i))
        ) {
          norm.setXYZ(i, 0, 1, 0);
          hasBadNorm = true;
        }
      }
      if (hasBadNorm) norm.needsUpdate = true;
    }

    return true;
  };

  const isBoxFinite = (box: THREE.Box3): boolean =>
    !box.isEmpty() &&
    Number.isFinite(box.min.x) &&
    Number.isFinite(box.min.y) &&
    Number.isFinite(box.min.z) &&
    Number.isFinite(box.max.x) &&
    Number.isFinite(box.max.y) &&
    Number.isFinite(box.max.z);

  // Pass 1: Compute tight world bounds and measure exact asphalt road deck Y (0.045 m in big_city_russian.glb).
  const bounds = new THREE.Box3();
  const roadYBins = new Map<number, number>();
  const validMeshes = new Set<THREE.Mesh>();

  rawCity.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geo = obj.geometry as THREE.BufferGeometry;
    if (!sanitizeMeshGeometry(geo)) return;
    validMeshes.add(obj);

    const pos = geo.getAttribute('position');
    const idx = geo.getIndex();
    const count = idx ? idx.count : pos.count;

    geo.computeBoundingBox();
    if (geo.boundingBox && isBoxFinite(geo.boundingBox)) {
      const worldBox = geo.boundingBox.clone().applyMatrix4(obj.matrixWorld);
      if (isBoxFinite(worldBox)) {
        bounds.union(worldBox);
      }
    }

    const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const matName = (rawMat?.name || '').trim();
    const groupName = getRootGroupName(obj, rawCity);
    const cls = classifyMeshSurface(obj.name, matName, groupName);
    if (cls.skipVisual) {
      obj.visible = false;
      validMeshes.delete(obj);
      return;
    }
    if (!cls.isAnyRoad) return;

    for (let i = 0; i + 2 < count; i += 3) {
      _a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(obj.matrixWorld);
      _b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(obj.matrixWorld);
      _c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(obj.matrixWorld);
      _ab.subVectors(_b, _a);
      _ac.subVectors(_c, _a);
      _triNorm.crossVectors(_ab, _ac);
      const len = _triNorm.length();
      if (!Number.isFinite(len) || len < 1e-4) continue;
      if (_triNorm.y / len > 0.96) {
        const cy = (_a.y + _b.y + _c.y) / 3;
        if (!Number.isFinite(cy)) continue;
        // 0.01 m bin precision keeps road asphalt (0.045) distinct from curb (0.025) & sidewalk (0.010)
        const bin = Math.round(cy * 100);
        roadYBins.set(bin, (roadYBins.get(bin) ?? 0) + 1);
      }
    }
  });

  if (!isBoxFinite(bounds)) {
    throw new Error('3D-карта города не содержит корректной геометрии');
  }
  const center = bounds.getCenter(new THREE.Vector3());

  let groundRoadY = bounds.min.y;
  let bestBinCount = -1;
  roadYBins.forEach((cnt, bin) => {
    const y = bin / 100;
    if (cnt > bestBinCount) {
      bestBinCount = cnt;
      groundRoadY = y;
    }
  });
  if (!Number.isFinite(groundRoadY)) groundRoadY = bounds.min.y;

  const offsetX = Number.isFinite(center.x) ? -center.x : 0;
  const offsetY = -groundRoadY;
  const offsetZ = Number.isFinite(center.z) ? -center.z : 0;

  const worldMinX = bounds.min.x + offsetX;
  const worldMaxX = bounds.max.x + offsetX;
  const worldMinZ = bounds.min.z + offsetZ;
  const worldMaxZ = bounds.max.z + offsetZ;

  const seenMaterials = new Set<THREE.Material>();
  const matIdMap = new Map<THREE.Material, number>();
  let nextMatId = 1;
  const targetAnisotropy = Math.min(isSoftwareGl ? 1 : 4, maxAnisotropy);
  const asphaltPbr = createAsphaltPbr(targetAnisotropy);
  const fallbackAsphaltTex = asphaltPbr.map;
  const fallbackGrassTex = createProceduralGrassTexture(targetAnisotropy);
  const fallbackConcreteTex = createProceduralConcreteTexture(targetAnisotropy);
  const fallbackBarkTex = createBarkWoodTexture(targetAnisotropy);
  const fallbackFoliageTex = createProceduralFoliageTexture(targetAnisotropy);
  const fallbackLatticeTex = createProceduralLatticeTexture(targetAnisotropy);
  const facadePbrs: BuildingFacadePbr[] = [
    createBuildingFacadePbr(0, targetAnisotropy),
    createBuildingFacadePbr(1, targetAnisotropy),
    createBuildingFacadePbr(2, targetAnisotropy),
    createBuildingFacadePbr(3, targetAnisotropy),
  ];

  const carPalette = [0x515f45, 0x4f687d, 0x8a8d8f, 0x7a423e, 0xa29980];
  const foliageTints = [0xd4dfc2, 0xe2e8ce, 0xc4d4b4, 0xd8e2be];

  const getMatId = (
    mat: THREE.Material,
    cls: ReturnType<typeof classifyMeshSurface>,
    meshName: string,
  ) => {
    let id = matIdMap.get(mat);
    if (!id) {
      id = nextMatId++;
      matIdMap.set(mat, id);
    }
    if (!seenMaterials.has(mat)) {
      seenMaterials.add(mat);
      const std = mat as THREE.MeshStandardMaterial;
      // Strip obj2gltf "m0_" prefix for clean pattern matching
      const mName = (std.name || '').trim().replace(/^m\d+_/i, '');
      const cleanMeshName = meshName.replace(/^m\d+_/i, '');
      const lowerM = mName.toLowerCase();
      const lowerN = cleanMeshName.toLowerCase();
      const combined = `${lowerM} ${lowerN}`;

      const isBrokenDdsGrass = /^(material_3|material_93)$/i.test(mName);
      const isBrokenDdsGlass = /^(material_31|material_33|material_62)$/i.test(mName);
      const isWindowMat = isBrokenDdsGlass || /glass|window|okn/i.test(combined);
      const isLatticeAlpha =
        /^alpha_material_(126|95)$/i.test(mName) || /vishka|lep_|pylon|setka|chainlink/i.test(combined);
      const isFoliageMat =
        !isLatticeAlpha &&
        (/^alpha_/i.test(mName) ||
          /hedgerow|largebush|nature_kust|hawthorn|leaf|foliage|bush|kust/i.test(combined));
      const isBarkOrWoodMat =
        /^material_114$/i.test(mName) || /ash_tree_cluster|benchoutdoor|trunk|bark|wood/i.test(combined);
      const isGrassMat = isBrokenDdsGrass || /^1?grass/i.test(lowerN) || /grass|trav|lawn/i.test(combined);
      const isCurbMat =
        cls.isCurb || /^material_(2|128)$/i.test(mName) || /kerb|curb|barrier/i.test(combined);
      const isRoadMat =
        cls.isPrimaryRoad || /^material_1$/i.test(mName) || /^1road_sub0_1$/i.test(lowerN);
      const isMetalFenceMat =
        /^material_115$/i.test(mName) || /metzabor|fence|zabor/i.test(combined);
      const isPoleMat =
        /^material_(124|125)$/i.test(mName) || /stolb|pole/i.test(combined);
      const isParkedCarMat = /uaz|car00|78rus/i.test(combined);
      const isLampMat = /lampa|lampochk|lights/i.test(lowerM);
      const isHorizonWall = /^1wall_006/i.test(lowerN) || /^material_48$/i.test(mName);

      // Strip any 1x1 / 2x2 / tiny stub maps so placeholders never tint materials solid blue
      if (!hasWorkingTextureImage(std.normalMap)) std.normalMap = null;
      if (!hasWorkingTextureImage(std.roughnessMap)) std.roughnessMap = null;
      if (!hasWorkingTextureImage(std.metalnessMap)) std.metalnessMap = null;
      if (!hasWorkingTextureImage(std.emissiveMap)) std.emissiveMap = null;

      const hasValidMap =
        !isBrokenDdsGrass && !isBrokenDdsGlass && hasWorkingTextureImage(std.map);

      if (hasValidMap && std.map) {
        std.map.colorSpace = THREE.SRGBColorSpace;
        std.map.anisotropy = targetAnisotropy;
        std.map.generateMipmaps = true;
        std.map.minFilter = THREE.LinearMipmapLinearFilter;
        std.map.magFilter = THREE.LinearFilter;
        if (cls.isDecal || /^decal1$/i.test(mName)) {
          std.map.wrapS = THREE.ClampToEdgeWrapping;
          std.map.wrapT = THREE.ClampToEdgeWrapping;
        }
        std.map.needsUpdate = true;
      }

      if (!hasValidMap) {
        std.map = null;
        std.roughnessMap = null;
        if (isWindowMat) {
          std.color.setHex(0x3a5469);
          std.roughness = 0.14;
          std.metalness = 0.68;
          std.envMapIntensity = 0.9;
          std.side = THREE.DoubleSide;
        } else if (isLampMat) {
          std.color.setHex(0xf2e2ba);
          std.emissive = new THREE.Color(0xffe0a3);
          std.emissiveIntensity = 0.6;
          std.roughness = 0.36;
          std.metalness = 0.08;
          std.side = THREE.DoubleSide;
        } else if (isLatticeAlpha) {
          std.map = fallbackLatticeTex;
          std.color.setHex(0x758087);
          std.alphaTest = 0.4;
          std.transparent = false;
          std.depthWrite = true;
          std.roughness = 0.48;
          std.metalness = 0.62;
          std.envMapIntensity = 0.48;
          std.side = THREE.DoubleSide;
        } else if (isFoliageMat) {
          std.map = fallbackFoliageTex;
          std.color.setHex(foliageTints[id % foliageTints.length]);
          std.alphaTest = 0.4;
          std.transparent = false;
          std.depthWrite = true;
          std.roughness = 0.88;
          std.metalness = 0.0;
          std.envMapIntensity = 0.2;
          std.side = THREE.DoubleSide;
        } else if (isBarkOrWoodMat) {
          std.map = fallbackBarkTex;
          std.color.setHex(0xffffff);
          std.roughness = 0.94;
          std.metalness = 0.0;
          std.envMapIntensity = 0.14;
          std.side = THREE.DoubleSide;
        } else if (isGrassMat) {
          std.map = fallbackGrassTex;
          std.color.setHex(0xe8efe0);
          std.roughness = 0.95;
          std.metalness = 0.0;
          std.envMapIntensity = 0.14;
          std.side = THREE.DoubleSide;
        } else if (isRoadMat) {
          std.map = asphaltPbr.map;
          std.roughnessMap = asphaltPbr.roughnessMap;
          std.color.setHex(0xc8ccd2);
          std.roughness = 1.0;
          std.metalness = 0.03;
          std.envMapIntensity = 0.22;
          std.side = THREE.DoubleSide;
          std.polygonOffset = true;
          std.polygonOffsetFactor = -1;
          std.polygonOffsetUnits = -2;
        } else if (isCurbMat) {
          std.map = fallbackConcreteTex;
          std.color.setHex(0xb8b5ad);
          std.roughness = 0.9;
          std.metalness = 0.0;
          std.envMapIntensity = 0.18;
          std.side = THREE.DoubleSide;
        } else if (isParkedCarMat) {
          std.color.setHex(carPalette[id % carPalette.length]);
          std.roughness = 0.34;
          std.metalness = 0.42;
          std.envMapIntensity = 0.72;
          std.side = THREE.DoubleSide;
        } else if (isMetalFenceMat) {
          std.color.setHex(0x4a5952);
          std.roughness = 0.54;
          std.metalness = 0.56;
          std.envMapIntensity = 0.42;
          std.side = THREE.DoubleSide;
        } else if (isPoleMat) {
          std.color.setHex(0x646a70);
          std.roughness = 0.62;
          std.metalness = 0.44;
          std.envMapIntensity = 0.34;
          std.side = THREE.DoubleSide;
        } else if (isHorizonWall) {
          std.map = fallbackConcreteTex;
          std.color.setHex(0x9b9a92);
          std.roughness = 0.92;
          std.metalness = 0.0;
          std.envMapIntensity = 0.16;
          std.side = THREE.DoubleSide;
        } else if (/balkon/i.test(combined)) {
          std.map = fallbackConcreteTex;
          std.color.setHex(0xc4c0b7);
          std.roughness = 0.88;
          std.metalness = 0.0;
          std.envMapIntensity = 0.22;
          std.side = THREE.DoubleSide;
        } else {
          // Soviet/Russian apartment buildings: 4 detailed panel & brick facade textures with windows & balconies
          const fp = facadePbrs[id % facadePbrs.length];
          std.map = fp.map;
          std.roughnessMap = fp.roughnessMap;
          std.color.setHex(0xffffff);
          std.roughness = 1.0;
          std.metalness = 0.05;
          std.envMapIntensity = 0.32;
          std.side = THREE.DoubleSide;
        }
      } else if (/^alpha_/i.test(mName)) {
        std.alphaTest = 0.4;
        std.transparent = false;
        std.depthWrite = true;
        std.roughness = 0.88;
        std.metalness = 0.0;
        std.envMapIntensity = 0.2;
        std.side = THREE.DoubleSide;
      } else if (isLampMat) {
        std.emissive = new THREE.Color(0xffe2aa);
        std.emissiveIntensity = 0.65;
        std.roughness = 0.4;
        std.metalness = 0.1;
        std.side = THREE.DoubleSide;
      } else if (cls.isWater || /^CityWaterBlue$/i.test(mName)) {
        std.roughness = 0.22;
        std.metalness = 0.18;
        std.envMapIntensity = 0.65;
        std.side = THREE.DoubleSide;
      } else if (cls.isPrimaryRoad) {
        std.color.setHex(0xe8e8ea);
        std.roughness = 0.9;
        std.metalness = 0.02;
        std.envMapIntensity = 0.18;
        std.side = THREE.DoubleSide;
        std.polygonOffset = true;
        std.polygonOffsetFactor = -1;
        std.polygonOffsetUnits = -2;
      } else {
        std.color.multiplyScalar(0.95);
        std.roughness = 0.88;
        std.metalness = 0.02;
        std.envMapIntensity = 0.24;
        std.side = THREE.DoubleSide;
      }
      std.needsUpdate = true;
    }
    return id;
  };

  // Pass 2: Extract spatial chunks + drivable physics triangles + solid walls + spawn candidates
  const group = new THREE.Group();
  group.name = 'RussianStreetsCity';

  // Horizon backdrop below the neighborhood so edges blend cleanly into daylight fog
  const groundSpan = Math.max(worldMaxX - worldMinX, worldMaxZ - worldMinZ) + 2800;
  const groundGeo = new THREE.PlaneGeometry(groundSpan, groundSpan);
  groundGeo.rotateX(-Math.PI / 2);
  const groundBackdrop = new THREE.Mesh(
    groundGeo,
    new THREE.MeshStandardMaterial({
      color: 0x55604d,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.12,
    }),
  );
  groundBackdrop.name = 'CityGroundBackdrop';
  groundBackdrop.position.set(0, bounds.min.y + offsetY - 0.8, 0);
  groundBackdrop.receiveShadow = true;
  groundBackdrop.castShadow = false;
  groundBackdrop.renderOrder = -4;
  groundBackdrop.frustumCulled = false;
  groundBackdrop.matrixAutoUpdate = false;
  groundBackdrop.updateMatrix();
  group.add(groundBackdrop);

  const chunkMap = new Map<string, ChunkAccumulator>();
  const surfaceTriangles: SurfaceTriangle[] = [];
  const wallBuildings: WorldBuilding[] = [];
  const seenWallKeys = new Set<string>();
  const noSpawnBoxes: Array<{minX: number; maxX: number; minZ: number; maxZ: number}> = [];
  const straightSegments: Array<{
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    cx: number;
    cz: number;
    cy: number;
    dx: number;
    dz: number;
    width: number;
    length: number;
  }> = [];
  const spawnCandidates: Array<{
    cx: number;
    cz: number;
    cy: number;
    area: number;
    isPrimary: boolean;
    dirX: number;
    dirZ: number;
  }> = [];

  const _na = new THREE.Vector3();
  const _nb = new THREE.Vector3();
  const _nc = new THREE.Vector3();
  const _boxTmp = new THREE.Box3();

  const shadowStructureChunks: THREE.Mesh[] = [];
  const shadowRailingChunks: THREE.Mesh[] = [];

  rawCity.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (!validMeshes.has(obj)) return;
    const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!rawMat) return;

    const matName = (rawMat.name || '').trim();
    const groupName = getRootGroupName(obj, rawCity);
    const cls = classifyMeshSurface(obj.name, matName, groupName);
    if (cls.skipVisual) return;

    const matTag = getMeshTag(cls, obj.name, matName);
    const matId = getMatId(rawMat, cls, obj.name);
    const geo = obj.geometry as THREE.BufferGeometry;
    const pos = geo.getAttribute('position');
    if (!pos) return;
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const normAttr = geo.getAttribute('normal');
    const uvAttr = geo.getAttribute('uv');
    const idx = geo.getIndex();
    const count = idx ? idx.count : pos.count;

    // Track individual crosswalks, stop lines, bus-bay markings, and compact hubs so initial spawn avoids them
    // (Skip giant combined city-wide AABBs from merged meshes like IntersectionAprons / Crosswalks!)
    if (cls.isDecal) {
      for (let i = 0; i + 2 < count; i += 3) {
        const ia = idx ? idx.getX(i) : i;
        const ib = idx ? idx.getX(i + 1) : i + 1;
        const ic = idx ? idx.getX(i + 2) : i + 2;
        _a.fromBufferAttribute(pos, ia).applyMatrix4(obj.matrixWorld);
        _b.fromBufferAttribute(pos, ib).applyMatrix4(obj.matrixWorld);
        _c.fromBufferAttribute(pos, ic).applyMatrix4(obj.matrixWorld);
        const pad = 2.5;
        noSpawnBoxes.push({
          minX: Math.min(_a.x, _b.x, _c.x) + offsetX - pad,
          maxX: Math.max(_a.x, _b.x, _c.x) + offsetX + pad,
          minZ: Math.min(_a.z, _b.z, _c.z) + offsetZ - pad,
          maxZ: Math.max(_a.z, _b.z, _c.z) + offsetZ + pad,
        });
      }
    } else if (
      cls.isHubOrYard ||
      groupName === 'PackDetails_RoadYard_BusBays' ||
      groupName === 'JunctionHubs_ZeroGaps'
    ) {
      geo.computeBoundingBox();
      if (geo.boundingBox && isBoxFinite(geo.boundingBox)) {
        _boxTmp.copy(geo.boundingBox).applyMatrix4(obj.matrixWorld);
        if (isBoxFinite(_boxTmp)) {
          const sx = _boxTmp.max.x - _boxTmp.min.x;
          const sz = _boxTmp.max.z - _boxTmp.min.z;
          if (sx <= 60 && sz <= 60) {
            const pad = 4;
            noSpawnBoxes.push({
              minX: _boxTmp.min.x + offsetX - pad,
              maxX: _boxTmp.max.x + offsetX + pad,
              minZ: _boxTmp.min.z + offsetZ - pad,
              maxZ: _boxTmp.max.z + offsetZ + pad,
            });
          }
        }
      }
    }

    // Collect straight primary asphalt road corridors using world-space AABB (axis-agnostic!)
    if (cls.isAnyRoad && cls.isPrimaryRoad) {
      geo.computeBoundingBox();
      if (geo.boundingBox && isBoxFinite(geo.boundingBox)) {
        _boxTmp.copy(geo.boundingBox).applyMatrix4(obj.matrixWorld);
        if (!isBoxFinite(_boxTmp)) return;
        const sx = _boxTmp.max.x - _boxTmp.min.x;
        const sz = _boxTmp.max.z - _boxTmp.min.z;
        const length = Math.max(sx, sz);
        const width = Math.min(sx, sz);
        // Filter out sweeping corner meshes (which have large both-axis footprints like 800×114 m)
        if (length >= 120 && width >= 8 && width <= 30) {
          const alongX = sx >= sz;
          straightSegments.push({
            minX: _boxTmp.min.x + offsetX,
            maxX: _boxTmp.max.x + offsetX,
            minZ: _boxTmp.min.z + offsetZ,
            maxZ: _boxTmp.max.z + offsetZ,
            cx: (_boxTmp.min.x + _boxTmp.max.x) * 0.5 + offsetX,
            cz: (_boxTmp.min.z + _boxTmp.max.z) * 0.5 + offsetZ,
            cy: _boxTmp.max.y + offsetY,
            dx: alongX ? 1 : 0,
            dz: alongX ? 0 : 1,
            width,
            length,
          });
        }
      }
    }

    // Keep single flat water/concrete island planes unchunked with frozen static matrices
    if (cls.isWater || cls.isGroundPlane) {
      const cloned = geo.clone();
      cloned.applyMatrix4(obj.matrixWorld);
      cloned.translate(offsetX, offsetY, offsetZ);
      cloned.computeBoundingBox();
      cloned.computeBoundingSphere();
      const mesh = new THREE.Mesh(cloned, rawMat);
      mesh.name = `${matTag}_surface`;
      mesh.renderOrder = cls.renderOrder;
      mesh.castShadow = false;
      mesh.receiveShadow = cls.receiveShadow;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);

      if (cls.isDrivable) {
        const cPos = cloned.getAttribute('position');
        const cIdx = cloned.getIndex();
        const cCount = cIdx ? cIdx.count : cPos.count;
        for (let i = 0; i + 2 < cCount; i += 3) {
          _a.fromBufferAttribute(cPos, cIdx ? cIdx.getX(i) : i);
          _b.fromBufferAttribute(cPos, cIdx ? cIdx.getX(i + 1) : i + 1);
          _c.fromBufferAttribute(cPos, cIdx ? cIdx.getX(i + 2) : i + 2);
          const rec = createTriangleRecord(
            _a.x, _a.y, _a.z,
            _b.x, _b.y, _b.z,
            _c.x, _c.y, _c.z,
            cls.surfaceType,
            cls.gripScale,
          );
          if (rec) surfaceTriangles.push(rec);
        }
      }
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
      const bucket = cls.isDecal
        ? 'D'
        : cls.isHubOrYard
          ? 'H'
          : cls.isAnyRoad
            ? 'R'
            : cls.isCurb
              ? 'C'
              : cls.isSidewalk
                ? 'S'
                : cls.isBarrier
                  ? 'B'
                  : 'P';
      const chunkKey = `${matId}:${bucket}:${cellX},${cellZ}`;

      let acc = chunkMap.get(chunkKey);
      if (!acc) {
        acc = {
          material: rawMat,
          name: `${matTag}_${cellX}_${cellZ}`,
          castBase: cls.castShadowBase,
          isRailing: cls.isRailing,
          receiveShadow: cls.receiveShadow,
          renderOrder: cls.renderOrder,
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
      const nyAbs = Math.abs(_triNorm.y) / area2;
      const nySigned = _triNorm.y / area2;

      if (cls.isDrivable && nyAbs >= 0.65) {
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
          if (area >= 2.0 && midY >= -6 && midY <= 12) {
            const e0x = bx - ax;
            const e0z = bz - az;
            const l0 = Math.hypot(e0x, e0z) || 1;
            spawnCandidates.push({
              cx: centroidX,
              cz: centroidZ,
              cy: midY,
              area,
              isPrimary: cls.isPrimaryRoad,
              dirX: e0x / l0,
              dirZ: e0z / l0,
            });
          }
        }
      }

      if (cls.isObstacle && Math.abs(nySigned) < 0.45) {
        const triMinY = Math.min(ay, by, cy);
        const triMaxY = Math.max(ay, by, cy);
        if (triMaxY - triMinY >= 0.25 && triMaxY >= -0.5 && triMinY <= 26) {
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
          if (maxD >= 0.12 && maxD <= 2500) {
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

  rawCity.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.geometry.dispose();
  });

  const surfaceIndex = createMeshSurfaceIndex(surfaceTriangles, {
    fallbackHeight: 0.0,
    cellSizeM: 22,
    streetName: 'Российские улицы',
  });

  // Soft outer perimeter walls just outside city island bounds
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

  const isClearOfNoSpawn = (x: number, z: number) => {
    for (let i = 0; i < noSpawnBoxes.length; i++) {
      const b = noSpawnBoxes[i];
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return false;
    }
    return true;
  };

  // Spawn straight in the right-hand lane of the longest central boulevard, clear of hubs/crosswalks/bus bays
  let chosenX = 0;
  let chosenY = 0;
  let chosenZ = 0;
  let chosenDirX = 1;
  let chosenDirZ = 0;
  let foundPreferred = false;

  if (straightSegments.length > 0) {
    const scored = straightSegments.map((seg) => {
      const distCenter = Math.hypot(seg.cx, seg.cz);
      const widthBonus = seg.width >= 12 ? 320 : 0;
      return {
        seg,
        score: Math.min(seg.length, 1050) + widthBonus - distCenter * 1.2,
      };
    });
    scored.sort((a, b) => b.score - a.score);

    for (const item of scored) {
      const {seg} = item;
      // Exact 1:1 GOST inner right-hand lane center (3.50 m lane => centerline + 1.75 m!)
      const laneOffset = 1.75;
      const rx = -seg.dz;
      const rz = seg.dx;
      const halfSpan = Math.max(0, seg.length * 0.5 - 35);

      const candidates: Array<{sx: number; sz: number; distCenter: number}> = [];
      for (let t = -halfSpan; t <= halfSpan; t += 14) {
        const sx = seg.cx + seg.dx * t + rx * laneOffset;
        const sz = seg.cz + seg.dz * t + rz * laneOffset;
        if (!isClearOfNoSpawn(sx, sz)) continue;
        // Prefer spawning ~35-45 m west of central intersection stop line so the 4-way crosswalks sit cleanly ahead
        const dGoal = Math.hypot(sx - -75, sz - 0);
        candidates.push({sx, sz, distCenter: dGoal});
      }
      candidates.sort((a, b) => a.distCenter - b.distCenter);

      for (const cand of candidates) {
        const centerSurf = surfaceIndex.sample(cand.sx, cand.sz, seg.cy);
        if (centerSurf.surfaceType !== 'asphalt') continue;

        let ok = true;
        for (const dist of [-12, 0, 12, 26]) {
          const px = cand.sx + seg.dx * dist;
          const pz = cand.sz + seg.dz * dist;
          const ps = surfaceIndex.sample(px, pz, centerSurf.height);
          if (ps.surfaceType !== 'asphalt' || Math.abs(ps.height - centerSurf.height) > 0.35) {
            ok = false;
            break;
          }
          const col = resolveBuildingCollisions(
            px,
            pz,
            seg.dx,
            seg.dz,
            -rx,
            -rz,
            1.15,
            2.4,
            obstacleWorld,
            ps.height,
          );
          if (col.hit) {
            ok = false;
            break;
          }
        }
        if (ok) {
          chosenX = cand.sx;
          chosenY = centerSurf.height;
          chosenZ = cand.sz;
          chosenDirX = seg.dx;
          chosenDirZ = seg.dz;
          foundPreferred = true;
          break;
        }
      }
      if (foundPreferred) break;
    }
  }

  if (!foundPreferred && spawnCandidates.length > 0) {
    // Score primary road triangles (1ROAD_SUB0_1) by widest collision-free forward street corridor
    const sorted = [...spawnCandidates].sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      return b.area - a.area;
    });

    // Pick up to 140 spatially spread candidates so search finishes in a few ms
    const picked: typeof spawnCandidates = [];
    for (let i = 0; i < sorted.length && picked.length < 140; i++) {
      const c = sorted[i];
      let tooClose = false;
      for (let j = 0; j < picked.length; j++) {
        if ((picked[j].cx - c.cx) ** 2 + (picked[j].cz - c.cz) ** 2 < 25) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) picked.push(c);
    }

    let bestScore = -1;
    for (let i = 0; i < picked.length; i++) {
      const c = picked[i];
      const baseSurf = surfaceIndex.sample(c.cx, c.cz, c.cy);
      if (baseSurf.surfaceType !== 'asphalt') continue;

      // Reject spots directly overlapping walls, poles, fences, or parked cars
      const spotCol = resolveBuildingCollisions(
        c.cx, c.cz, 1, 0, 0, 1, 1.45, 2.7, obstacleWorld, baseSurf.height,
      );
      if (spotCol.hit) continue;

      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2;
        const dx = Math.cos(ang);
        const dz = Math.sin(ang);
        const rx = -dz;
        const rz = dx;

        let clearBack = true;
        for (const bd of [-3, -6]) {
          const px = c.cx + dx * bd;
          const pz = c.cz + dz * bd;
          const ps = surfaceIndex.sample(px, pz, baseSurf.height);
          if (ps.surfaceType !== 'asphalt' || Math.abs(ps.height - baseSurf.height) > 1.0) {
            clearBack = false;
            break;
          }
          const col = resolveBuildingCollisions(
            px, pz, dx, dz, -rx, -rz, 1.25, 2.5, obstacleWorld, ps.height,
          );
          if (col.hit) {
            clearBack = false;
            break;
          }
        }
        if (!clearBack) continue;

        let clearDist = 0;
        for (let d = 3; d <= 36; d += 3) {
          const px = c.cx + dx * d;
          const pz = c.cz + dz * d;
          const ps = surfaceIndex.sample(px, pz, baseSurf.height);
          if (ps.surfaceType !== 'asphalt' || Math.abs(ps.height - baseSurf.height) > 1.8) break;
          const col = resolveBuildingCollisions(
            px, pz, dx, dz, -rx, -rz, 1.25, 2.5, obstacleWorld, ps.height,
          );
          if (col.hit) break;
          clearDist = d;
        }
        const score =
          clearDist +
          (c.isPrimary ? 10 : 0) -
          Math.hypot(c.cx, c.cz) * 0.05 -
          (1 - baseSurf.normal.y) * 180;
        if (score > bestScore && clearDist >= 6) {
          bestScore = score;
          chosenX = c.cx;
          chosenY = baseSurf.height;
          chosenZ = c.cz;
          chosenDirX = dx;
          chosenDirZ = dz;
          foundPreferred = true;
        }
      }
    }

    if (!foundPreferred) {
      chosenX = sorted[0].cx;
      chosenY = sorted[0].cy;
      chosenZ = sorted[0].cz;
      chosenDirX = sorted[0].dirX;
      chosenDirZ = sorted[0].dirZ;
    }
  }

  const spawnSurf = surfaceIndex.sample(chosenX, chosenZ, chosenY);
  const spawnPose: SpawnPose = {
    mapX: chosenX,
    mapY: -chosenZ,
    x: chosenX,
    // Spawn slightly above asphalt (+0.06 m) so wheels never clip or snag on start
    y: spawnSurf.height + 0.06,
    z: chosenZ,
    // carChassis heading convention: fwd = (cos(heading), 0, -sin(heading))
    heading: Math.atan2(-chosenDirZ, chosenDirX),
    streetName: 'Российские улицы',
    normal: spawnSurf.normal,
  };

  group.updateMatrixWorld(true);
  const asphaltTex = fallbackAsphaltTex;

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
      const maxRange = drawDistanceM + 200;
      for (let i = 0; i < cullableChunks.length; i++) {
        const ch = cullableChunks[i];
        const dist = Math.hypot(ch.cx - camX, ch.cz - camZ) - ch.radius;
        ch.mesh.visible = dist <= maxRange;
      }
    },
    dispose() {
      asphaltTex.dispose();
      asphaltPbr.roughnessMap.dispose();
      fallbackGrassTex.dispose();
      fallbackConcreteTex.dispose();
      fallbackBarkTex.dispose();
      fallbackFoliageTex.dispose();
      fallbackLatticeTex.dispose();
      for (const fp of facadePbrs) {
        fp.map.dispose();
        fp.roughnessMap.dispose();
      }
      const disposedMats = new Set<THREE.Material>();
      const disposedTex = new Set<THREE.Texture>();
      group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (!disposedMats.has(material)) {
            disposedMats.add(material);
            const std = material as THREE.MeshStandardMaterial;
            if (std.map && !disposedTex.has(std.map)) {
              disposedTex.add(std.map);
              std.map.dispose();
            }
            if (std.roughnessMap && !disposedTex.has(std.roughnessMap)) {
              disposedTex.add(std.roughnessMap);
              std.roughnessMap.dispose();
            }
            material.dispose();
          }
        }
      });
    },
  };
}



