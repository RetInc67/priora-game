import * as THREE from 'three';
import {
  groundHeight,
  minGroundUnder,
  seatGroundUnder,
  surfaceHeight,
  surfaceNormal,
  terrainField,
} from '../world/terrain';
import type {WorldEdge, WorldModel} from '../world/model';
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
          nl += directionalLights[0].color * max(dot(N, directionalLights[0].direction), 0.0) * getShadowMask();
        #endif
        nl += ambientLightColor;
        vec3 col = base * (nl + vec3(0.24, 0.26, 0.30));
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
    }),
  );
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
