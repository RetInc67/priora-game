import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {DRACOLoader} from 'three/addons/loaders/DRACOLoader.js';
import {MeshoptDecoder} from 'meshoptimizer/decoder';
import {MeshoptSimplifier} from 'meshoptimizer/simplifier';
import {WHEEL_MOUNTS} from '../physics/carChassis';
import {PRIORA_PHYSICS} from '../config/prioraPhysics';
import {assertValidGlbBuffer} from '../utils/assetFetch';
import {disposeTree} from './dispose';
import type {PrioraWheelRig} from './prioraLoader';

export interface Exterior {
  root: THREE.Group;
  sync: (wheels: PrioraWheelRig, scale: number, rest: number, brake: number, lights: boolean) => void;
}
const tireName = /tyre|tire|pneu|резин|шина/i;
const frontName = /front|(?:wheel|rim|tyre|tire)[_. -]?(?:lf|rf|fl|fr)|перед/i;
const rearName = /rear|(?:wheel|rim|tyre|tire)[_. -]?(?:lr|rr|rl)|задн/i;

function names(mesh: THREE.Mesh) {
  let label = Array.isArray(mesh.material) ? '' : mesh.material.name;
  for (let obj: THREE.Object3D | null = mesh; obj; obj = obj.parent) label += ' ' + obj.name;
  return label;
}

// Work in the uploaded scene's world coordinates, including Sketchfab's
// nested unit conversions. The four separated tyres define the two axles.
export function fitExterior(scene: THREE.Group, reverse = false): Exterior {
  scene.updateMatrixWorld(true);
  const parts: Array<{
    mesh: THREE.Mesh;
    box: THREE.Box3;
    size: THREE.Vector3;
    center: THREE.Vector3;
    label: string;
  }> = [];
  const bounds = new THREE.Box3();
  const v = new THREE.Vector3();
  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj instanceof THREE.SkinnedMesh || obj instanceof THREE.InstancedMesh)
      throw new Error('Для кузова нужна статическая GLB-модель.');
    const pos = obj.geometry.getAttribute('position');
    const box = new THREE.Box3();
    for (let i = 0; i < pos.count; i++)
      box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld));
    if (box.isEmpty()) return;
    bounds.union(box);
    parts.push({
      mesh: obj,
      box,
      size: box.getSize(new THREE.Vector3()),
      center: box.getCenter(new THREE.Vector3()),
      label: names(obj),
    });
  });
  const height = bounds.max.y - bounds.min.y;
  const candidates = parts
    .filter(
      ({box, size}) =>
        size.y > height * 0.26 &&
        size.y < height * 0.57 &&
        box.min.y < bounds.min.y + height * 0.14 &&
        Math.max(size.x, size.z) < size.y * 1.35 &&
        Math.max(size.x, size.z) > size.y * 0.68,
    )
    .sort((a, b) => Number(tireName.test(b.label)) - Number(tireName.test(a.label)) || b.size.y - a.size.y);
  const wheels: typeof parts = [];
  for (const p of candidates) {
    if (wheels.every((w) => w.center.distanceTo(p.center) > height * 0.53)) wheels.push(p);
    if (wheels.length === 4) break;
  }
  if (wheels.length !== 4) throw new Error('Нужны четыре отдельные шины в GLB. Текущая машина сохранена.');
  const a = wheels[0];
  const others = wheels
    .slice(1)
    .sort((b, c) => a.center.distanceToSquared(b.center) - a.center.distanceToSquared(c.center));
  const axleA = a.center.clone().lerp(others[0].center, 0.5);
  const axleB = others[1].center.clone().lerp(others[2].center, 0.5);
  const base = axleA.distanceTo(axleB);
  const scale = PRIORA_PHYSICS.chassis.wheelbaseM / base;
  const track = a.center.distanceTo(others[0].center) * scale;
  if (!(track > 1.05 && track < 1.82 && height * scale > 1.08 && height * scale < 1.9))
    throw new Error('Не удалось определить оси Приоры. Проверьте колёса и ориентацию GLB.');
  const mid = axleA.clone().lerp(axleB, 0.5);
  const fwd = axleA.clone().sub(axleB).setY(0).normalize();
  // A Priora has the shorter overhang in front. Explicit axle names win.
  let direction = mid.clone().sub(bounds.getCenter(v)).dot(fwd);
  for (const wheel of wheels) {
    if (frontName.test(wheel.label) || rearName.test(wheel.label)) {
      direction = v.copy(wheel.center).sub(mid).dot(fwd) * (frontName.test(wheel.label) ? 1 : -1);
      break;
    }
  }
  if (direction < 0 !== reverse) fwd.negate();
  const align = new THREE.Matrix4()
    .makeRotationY(-Math.atan2(fwd.x, fwd.z))
    .scale(new THREE.Vector3(scale, scale, scale));
  const corners = wheels
    .map((p) => {
      const offset = p.center.clone().sub(mid).applyMatrix4(align);
      const id = (offset.z > 0 ? 0 : 2) + (offset.x > 0 ? 0 : 1);
      const mount = WHEEL_MOUNTS[id];
      const hub = new THREE.Group(),
        rim = new THREE.Group();
      const radius = (p.size.y * scale) / 2;
      if (radius < 0.23 || radius > 0.39) throw new Error('Размер колеса вне диапазона Приоры.');
      hub.position.set(mount.x, radius, mount.z);
      hub.add(rim);
      return {id, hub, rim, radius, point: p.center};
    })
    .sort((a, b) => a.id - b.id);
  if (corners.some((c, i) => c.id !== i)) throw new Error('Колёса не образуют две оси.');
  const root = new THREE.Group();
  root.name = 'LocalPriora';
  for (const c of corners) root.add(c.hub);
  const body = new THREE.Group();
  body.position.set(
    0,
    corners.reduce((s, c) => s + c.radius, 0) / 4,
    (WHEEL_MOUNTS[0].z + WHEEL_MOUNTS[2].z) * 0.5,
  );
  root.add(body);
  const rear = new Set<THREE.MeshStandardMaterial>(),
    front = new Set<THREE.MeshStandardMaterial>();
  const world = new THREE.Matrix4();
  for (const part of parts) {
    const {mesh, size, label, center} = part;
    // Fit compact pieces as well as named hubs and brakes. Calipers steer
    // with the knuckle but do not spin with the disc.
    const corner = corners.find(
      (c) =>
        center.distanceTo(c.point) * scale < c.radius * 0.87 &&
        Math.max(size.x, size.y, size.z) * scale < c.radius * 2.7,
    );
    const parent = corner ? (/caliper|plaquette|суппорт/i.test(label) ? corner.hub : corner.rim) : body;
    const source = corner?.point ?? mid;
    world.makeTranslation(-source.x, -source.y, -source.z).premultiply(align).multiply(mesh.matrixWorld);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(world);
    mesh.matrixWorldNeedsUpdate = true;
    mesh.castShadow = false;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (mat instanceof THREE.MeshStandardMaterial) {
        if (/tail.?light|brake.?light|stop.?light/i.test(mat.name)) rear.add(mat);
        if (/head.?light|low.?beam/i.test(mat.name)) front.add(mat);
      }
    }
    parent.add(mesh);
  }
  root.updateMatrixWorld(true);
  const hubs: THREE.Group[] = [],
    rims: THREE.Group[] = [];

  return {
    root,
    sync(rig, rigScale, rest, brake, lights) {
      if (!hubs.length) {
        hubs.push(rig.steerFL, rig.steerFR, rig.hubRL, rig.hubRR);
        rims.push(rig.wheelFL, rig.wheelFR, rig.wheelRL, rig.wheelRR);
      }
      for (let i = 0; i < 4; i++) {
        const c = corners[i];
        c.hub.position.y = c.radius + (hubs[i].position.y - rest) * rigScale;
        c.hub.rotation.y = hubs[i].rotation.y;
        c.rim.rotation.x = rims[i].rotation.x;
      }
      for (const m of rear) {
        m.emissive.setHex(0xf02013);
        m.emissiveIntensity = (lights ? 0.45 : 0.03) + brake * 1.9;
      }
      for (const m of front) {
        m.emissive.setHex(0xffecc9);
        m.emissiveIntensity = lights ? 0.9 : 0;
      }
    },
  };
}

// Some exports use KHR_materials_unlit on the whole car. Without a
// lighting pass an untextured dark finish becomes a black silhouette.
function lightExterior(scene: THREE.Group) {
  const converted = new Map<THREE.MeshBasicMaterial, THREE.MeshStandardMaterial>();
  function upgrade(m: THREE.Material) {
    if (!(m instanceof THREE.MeshBasicMaterial)) return m;
    const cached = converted.get(m);
    if (cached) return cached;
    const glass = /windshield|glass|window|стекл/i.test(m.name);
    const paint = /car.?paint|body.?paint|кузов/i.test(m.name);
    const color = m.color.clone();
    if (!m.map && Math.max(color.r, color.g, color.b) < 0.014) color.setHex(paint ? 0x233145 : 0x171b22);
    const next = new THREE.MeshStandardMaterial({
      name: m.name,
      color,
      map: m.map,
      vertexColors: m.vertexColors,
      transparent: glass || m.transparent,
      opacity: glass ? Math.min(m.opacity, 0.26) : m.opacity,
      alphaTest: m.alphaTest,
      alphaMap: m.alphaMap,
      side: m.side,
      depthWrite: !glass && m.depthWrite,
      forceSinglePass: true,
      roughness: glass ? 0.12 : paint ? 0.25 : 0.67,
      metalness: paint ? 0.53 : 0.08,
    });
    converted.set(m, next);
    return next;
  }
  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (!obj.geometry.getAttribute('normal')) obj.geometry.computeVertexNormals();
    obj.material = Array.isArray(obj.material) ? obj.material.map(upgrade) : upgrade(obj.material);
  });
  converted.forEach((_, old) => old.dispose());
}

async function reduceExterior(scene: THREE.Group) {
  const unique = new Set<THREE.BufferGeometry>();
  let triangles = 0;
  scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !unique.has(obj.geometry)) {
      unique.add(obj.geometry);
      triangles += (obj.geometry.index?.count ?? 0) / 3;
    }
  });
  if (triangles < 210000 || !MeshoptSimplifier.supported) return;
  await MeshoptSimplifier.ready;
  const fraction = Math.max(0.08, 180000 / triangles);
  for (const g of unique) {
    if (!g.index || g.groups.length || g.index.count < 2400) continue;
    const position = g.attributes.position;
    if (!(position instanceof THREE.BufferAttribute) || !(position.array instanceof Float32Array)) continue;
    const [idx] = MeshoptSimplifier.simplify(
      new Uint32Array(g.index.array),
      position.array,
      3,
      3 * Math.floor((g.index.count * fraction) / 3),
      0.0025,
      ['Permissive', 'PreserveFolds'],
    );
    if (!idx.length) continue;
    const attrs = Object.entries(g.attributes);
    if (
      Object.keys(g.morphAttributes).length ||
      attrs.some(([, a]) => !(a instanceof THREE.BufferAttribute))
    ) {
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      continue;
    }
    const [remap, count] = MeshoptSimplifier.compactMesh(idx);
    for (const [key, attr] of attrs) {
      const size = attr.itemSize;
      const out = new THREE.BufferAttribute(attr.array.slice(0, count * size), size, attr.normalized);
      for (let i = 0; i < remap.length; i++) {
        if (remap[i] >= count) continue;
        for (let j = 0; j < size; j++) out.array[remap[i] * size + j] = attr.array[i * size + j];
      }
      g.setAttribute(key, out);
    }
    g.setIndex(new THREE.BufferAttribute(count < 65535 ? new Uint16Array(idx) : idx, 1));
    g.computeBoundingSphere();
  }
}

export async function loadLocalExterior(file: Blob, reverse = false) {
  const bytes = await file.arrayBuffer();
  assertValidGlbBuffer(bytes);
  const view = new DataView(bytes);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, view.getUint32(12, true))));
  for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (item.uri && !/^data:/i.test(item.uri)) throw new Error('Нужен один GLB со встроенными текстурами.');
  }
  const draco = new DRACOLoader().setDecoderPath(import.meta.env.BASE_URL + 'draco/').setWorkerLimit(2);
  let scene: THREE.Group | undefined;
  try {
    const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
    scene = (await loader.parseAsync(bytes, '')).scene;
    await reduceExterior(scene);
    lightExterior(scene);
    return fitExterior(scene, reverse);
  } catch (e) {
    if (scene) disposeTree(scene);
    throw e;
  } finally {
    draco.dispose();
  }
}
