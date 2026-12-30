import type {Exterior} from './localCar';
import {createInstruments} from './instruments';
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {DRACOLoader} from 'three/addons/loaders/DRACOLoader.js';
import {gunzipSync} from 'three/addons/libs/fflate.module.js';
import {PRIORA_PHYSICS, type GearId} from '../config/prioraPhysics';
import type {PrioraLodTier} from '../config/qualityPresets';
import {disposeTree} from './dispose';
import {WHEEL_MOUNTS, type CarChassisState} from '../physics/carChassis';
import {HGateShifterAnimator} from './shifterAnimator';

export interface PrioraWheelRig {
  steerFL: THREE.Group;
  steerFR: THREE.Group;
  hubRL: THREE.Group;
  hubRR: THREE.Group;
  wheelFL: THREE.Group;
  wheelFR: THREE.Group;
  wheelRL: THREE.Group;
  wheelRR: THREE.Group;
}

export interface PrioraAnchors {
  /** Local coordinates relative to Priora root (center-bottom at road contact y=0, +Z forward) */
  driverEyeLocal: THREE.Vector3;
  steeringAnchorLocal: THREE.Vector3;
  shifterAnchorLocal: THREE.Vector3;
  dashAnchorLocal: THREE.Vector3;
  pedalsAnchorLocal: THREE.Vector3;
  wheelRadiusVisual: number;
  wheelbaseActual: number;
  trackWidthActual: number;
  scaleToMeters: number;
}

export interface PrioraVehicleAsset {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  wheels: PrioraWheelRig;
  steeringWheelPivot: THREE.Group;
  shifterPivot: THREE.Group;
  anchors: PrioraAnchors;
  triangleCountFull: number;
  triangleCountActive: number;
  applyChassisPose: (state: CarChassisState) => void;
  updateInteriorControls: (steerNorm: number, gear: GearId, dt: number, vibrationIntensity?: number) => void;
  setHeadlights: (on: boolean) => void;
  setBrakeLights: (intensity: number) => void;
  setLod: (tier: PrioraLodTier) => void;
  setExterior: (exterior: Exterior | null) => void;
  setShadows: (enabled: boolean, castDynamic?: boolean) => void;
  setCabinLight: (on: boolean) => void;
  updateGauges: (rpm: number, kmh: number) => void;
  dispose: () => void;
}

// Measured from public/models/priora.glb node 115 matrix; +Math.PI aligns car FRONT (hood/grille) to +Z
const GLB_YAW_OFFSET_RAD = Math.atan2(0.44812976127128445, 0.8939685212930831) + Math.PI;

function upgradeMaterialToPBR(
  mat: THREE.Material,
  maxAnisotropy: number,
  isSoftwareGl: boolean,
): THREE.Material {
  const name = mat.name || '';
  const std = mat as THREE.MeshStandardMaterial & THREE.MeshBasicMaterial;
  const baseColor = std.color ? std.color.clone() : new THREE.Color(0x22262e);
  const map = std.map ?? null;

  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = Math.min(8, maxAnisotropy);
    map.needsUpdate = true;
  }

  // Windshield, side/rear glass & headlamp outer lenses
  if (/Car_windshield_glass/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x162129),
      metalness: 0.05,
      roughness: 0.08,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      envMapIntensity: 0.34,
    });
  }

  // Body paint (Car_Paint) -> deep graphite-blue Lada Priora metallic clearcoat (calibrated daylight)
  if (/Car_Paint/i.test(name)) {
    return new THREE.MeshPhysicalMaterial({
      name,
      color: new THREE.Color(0x1b4778),
      metalness: 0.56,
      roughness: 0.25,
      clearcoat: 0.76,
      clearcoatRoughness: 0.1,
      envMapIntensity: 0.95,
      side: THREE.DoubleSide,
    });
  }

  // Tires (pneu) -> matte dark rubber
  if (/pneu/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x17191d),
      metalness: 0.03,
      roughness: 0.88,
      envMapIntensity: 0.35,
      side: THREE.DoubleSide,
    });
  }

  // Chrome trim & polished rim accents
  if (/Chrome|Bling_Bling_chrom/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0xc5cdd6),
      metalness: 0.9,
      roughness: 0.18,
      envMapIntensity: 1.0,
      side: THREE.DoubleSide,
    });
  }

  // Brake rotors & metal parts with embedded textures
  if (/Light_iron|Dark_metal/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: map ? new THREE.Color(0xdedede) : baseColor,
      map,
      metalness: /Light_iron/i.test(name) ? 0.82 : 0.65,
      roughness: /Light_iron/i.test(name) ? 0.28 : 0.42,
      envMapIntensity: 0.8,
      side: THREE.DoubleSide,
    });
  }

  // Brake calipers & rim carbon
  if (/CRBN_JANTE/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x22252b),
      metalness: 0.32,
      roughness: 0.46,
      envMapIntensity: 0.6,
      side: THREE.DoubleSide,
    });
  }

  if (/plaquette_de_frein/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x32363d),
      metalness: 0.42,
      roughness: 0.52,
      envMapIntensity: 0.5,
      side: THREE.DoubleSide,
    });
  }

  // Despite its GLB name, `headlight4` sits strictly at aligned Z=[-1.95,-1.75] (REAR taillight outer lamp housing)
  if (/headlight4/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x9a1414),
      emissive: new THREE.Color(0xd21414),
      emissiveIntensity: 0.08,
      metalness: 0.24,
      roughness: 0.16,
      envMapIntensity: 0.65,
      side: THREE.DoubleSide,
    });
  }

  // `lk_lf_ls` sits at aligned Z=[-1.94, +0.58] (rear tail bezel + side accents — NOT front headlights)
  if (/lk_lf_ls/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x4b525c),
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
      metalness: 0.55,
      roughness: 0.34,
      envMapIntensity: 0.7,
      side: THREE.DoubleSide,
    });
  }

  // `farka2` sits strictly at aligned Z=[-1.95,-1.72] (REAR taillight/brake inner lens)
  if (/farka2/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x8e1212),
      emissive: new THREE.Color(0xc81212),
      emissiveIntensity: 0.08,
      metalness: 0.26,
      roughness: 0.18,
      envMapIntensity: 0.65,
      side: THREE.DoubleSide,
    });
  }

  // Rear optics base material (front half of priora_optik_rear at Z=+1.88 is split into bright chrome headlight material below)
  if (/priora_optik_rear/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x881010),
      emissive: new THREE.Color(0xc41010),
      emissiveIntensity: 0.08,
      metalness: 0.28,
      roughness: 0.16,
      envMapIntensity: 0.65,
      side: THREE.DoubleSide,
    });
  }

  // Interior upholstery & matte plastics (realistic charcoal with clear cabin detail readability)
  if (/Black_Plastic|Plastic_Black_5|priora_obivka3/i.test(name)) {
    const isTrim = /Plastic_Black_5/i.test(name);
    const isFabric = /priora_obivka3/i.test(name);
    const colorHex = isTrim ? 0x252c36 : isFabric ? 0x232737 : 0x151920;
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(colorHex),
      metalness: 0.04,
      roughness: isFabric ? 0.9 : isTrim ? 0.72 : 0.8,
      envMapIntensity: isFabric ? 0.45 : 0.62,
      side: THREE.DoubleSide,
    });
  }

  // Interior cluster details / trim / misc (priora_misc, vehicle_generic_detail2)
  if (/priora_misc|vehicle_generic_detail2/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x3a404c),
      metalness: 0.2,
      roughness: 0.56,
      envMapIntensity: 0.65,
      side: THREE.DoubleSide,
    });
  }

  // Fallback PBR conversion preserving original baseColor
  const liftedColor = baseColor.clone();
  if (liftedColor.r < 0.03 && liftedColor.g < 0.03 && liftedColor.b < 0.03) {
    liftedColor.setHex(0x1b1e24);
  }
  return new THREE.MeshStandardMaterial({
    name,
    color: map ? new THREE.Color(0xe6e6e6) : liftedColor,
    map,
    metalness: 0.22,
    roughness: 0.58,
    envMapIntensity: 0.55,
    side: THREE.DoubleSide,
  });
}

/**
 * 3-зонная тонировка общего меша стекла (оси машины: +Z вперёд, +Y вверх):
 * 0 = линзы фар/фонарей (почти прозрачные),
 * 1 = лобовое стекло (лёгкая заводская тонировка, отличный обзор),
 * 2 = боковые и заднее стёкла (более тёмный оттенок снаружи, прозрачнее изнутри).
 */
function applyRearGlassTint(mesh: THREE.Mesh): void {
  const material = mesh.material;
  if (Array.isArray(material) || !/Car_windshield_glass/i.test(material.name)) return;
  const geom = mesh.geometry;
  const pos = geom.getAttribute('position');
  if (!geom.getAttribute('normal')) geom.computeVertexNormals();
  const normal = geom.getAttribute('normal');

  mesh.updateWorldMatrix(true, false);
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const tint = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    n.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
    if (p.y <= 0.88) {
      tint[i] = 0; // линзы фар и фонарей
    } else if (p.z > 0.08 && Math.abs(n.x) < 0.62) {
      tint[i] = 1; // лобовое стекло
    } else {
      tint[i] = 2; // боковые и заднее стёкла
    }
  }
  geom.setAttribute('aGlassZone', new THREE.BufferAttribute(tint, 1));

  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aGlassZone;\nvarying float vGlassZone;',
      )
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlassZone = aGlassZone;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlassZone;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float isRearSide = smoothstep(1.2, 1.8, vGlassZone);
        float isWindshield = smoothstep(0.2, 0.8, vGlassZone) * (1.0 - isRearSide);
        float insideView = gl_FrontFacing ? 1.0 : 0.42;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.08, 0.11), isRearSide * 0.65);
        diffuseColor.a = mix(0.09, 0.055, isWindshield);
        diffuseColor.a = mix(diffuseColor.a, 0.32, isRearSide);
        diffuseColor.a *= mix(1.0, insideView, max(isWindshield, isRearSide));`,
      );
  };
  material.customProgramCacheKey = () => 'priora-glass-tint-v3';
}

function countGeometryTriangles(geom: THREE.BufferGeometry): number {
  if (geom.index) return Math.round(geom.index.count / 3);
  const pos = geom.getAttribute('position');
  return pos ? Math.round(pos.count / 3) : 0;
}

/**
 * Splits a merged BufferGeometry into [keptGeometry, extractedGeometry] using
 * quantized-position connected components matching `predicate(bounds)`.
 * Preserves all vertex attributes (position, normal, uv, etc.) cleanly.
 */
function extractConnectedComponents(
  mesh: THREE.Mesh,
  predicate: (info: {vertCount: number; min: THREE.Vector3; max: THREE.Vector3}) => boolean,
): THREE.BufferGeometry | null {
  const geom = mesh.geometry;
  const posAttr = geom.getAttribute('position');
  if (!posAttr) return null;
  const indexAttr = geom.getIndex();
  const nv = posAttr.count;
  const ni = indexAttr ? indexAttr.count : nv;
  if (ni < 3) return null;

  mesh.updateWorldMatrix(true, false);
  const mw = mesh.matrixWorld;
  const vtx = new THREE.Vector3();

  // Compute world-space aligned vertices & union-find by quantized 1mm coordinates
  const alignedX = new Float32Array(nv);
  const alignedY = new Float32Array(nv);
  const alignedZ = new Float32Array(nv);
  const parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (a: number) => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    let cur = a;
    while (parent[cur] !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };
  const uni = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const vmap = new Map<number, number>();
  for (let i = 0; i < nv; i++) {
    vtx.fromBufferAttribute(posAttr, i).applyMatrix4(mw);
    alignedX[i] = vtx.x;
    alignedY[i] = vtx.y;
    alignedZ[i] = vtx.z;
    const key =
      (Math.round(vtx.x * 1000) * 16384 + Math.round(vtx.y * 1000)) * 16384 + Math.round(vtx.z * 1000);
    const prev = vmap.get(key);
    if (prev !== undefined) uni(prev, i);
    else vmap.set(key, i);
  }

  for (let i = 0; i < ni; i += 3) {
    const a = indexAttr ? indexAttr.getX(i) : i;
    const b = indexAttr ? indexAttr.getX(i + 1) : i + 1;
    const c = indexAttr ? indexAttr.getX(i + 2) : i + 2;
    uni(a, b);
    uni(a, c);
  }

  const comps = new Map<number, {vertCount: number; min: THREE.Vector3; max: THREE.Vector3}>();
  for (let i = 0; i < nv; i++) {
    const r = find(i);
    let info = comps.get(r);
    if (!info) {
      info = {
        vertCount: 0,
        min: new THREE.Vector3(Infinity, Infinity, Infinity),
        max: new THREE.Vector3(-Infinity, -Infinity, -Infinity),
      };
      comps.set(r, info);
    }
    info.vertCount++;
    const x = alignedX[i];
    const y = alignedY[i];
    const z = alignedZ[i];
    if (x < info.min.x) info.min.x = x;
    if (y < info.min.y) info.min.y = y;
    if (z < info.min.z) info.min.z = z;
    if (x > info.max.x) info.max.x = x;
    if (y > info.max.y) info.max.y = y;
    if (z > info.max.z) info.max.z = z;
  }

  const matchedRoots = new Set<number>();
  for (const [r, info] of comps) {
    if (predicate(info)) matchedRoots.add(r);
  }
  if (matchedRoots.size === 0) return null;

  const keepIdx: number[] = [];
  const takeIdx: number[] = [];
  for (let i = 0; i < ni; i += 3) {
    const a = indexAttr ? indexAttr.getX(i) : i;
    const b = indexAttr ? indexAttr.getX(i + 1) : i + 1;
    const c = indexAttr ? indexAttr.getX(i + 2) : i + 2;
    if (matchedRoots.has(find(a))) {
      takeIdx.push(a, b, c);
    } else {
      keepIdx.push(a, b, c);
    }
  }
  if (takeIdx.length === 0) return null;

  // Compact extracted vertices into its own clean geometry (preserving local attributes!)
  const remap = new Int32Array(nv).fill(-1);
  const compactVerts: number[] = [];
  const compactIndices = new Uint32Array(takeIdx.length);
  for (let i = 0; i < takeIdx.length; i++) {
    const oldIdx = takeIdx[i];
    let niIdx = remap[oldIdx];
    if (niIdx === -1) {
      niIdx = compactVerts.length;
      remap[oldIdx] = niIdx;
      compactVerts.push(oldIdx);
    }
    compactIndices[i] = niIdx;
  }

  const extracted = new THREE.BufferGeometry();
  for (const attrName of Object.keys(geom.attributes)) {
    const src = geom.getAttribute(attrName) as THREE.BufferAttribute;
    const itemSize = src.itemSize;
    const outArr = new Float32Array(compactVerts.length * itemSize);
    for (let i = 0; i < compactVerts.length; i++) {
      const o = compactVerts[i];
      for (let k = 0; k < itemSize; k++) {
        outArr[i * itemSize + k] = src.getComponent(o, k);
      }
    }
    extracted.setAttribute(attrName, new THREE.BufferAttribute(outArr, itemSize, src.normalized));
  }
  extracted.setIndex(new THREE.BufferAttribute(compactIndices, 1));
  extracted.computeBoundingBox();
  extracted.computeBoundingSphere();

  // Keep only the non-extracted triangles on the original body mesh
  geom.setIndex(keepIdx);
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return extracted;
}

interface ChunkedGlbManifest {
  version: number;
  compression: 'gzip' | 'none';
  uncompressedBytes: number;
  compressedBytes: number;
  parts: Array<{file: string; bytes: number}>;
}

async function gunzipBuffer(compressed: Uint8Array): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === 'function') {
    try {
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([compressed as Uint8Array<ArrayBuffer>]).stream().pipeThrough(ds);
      return await new Response(stream).arrayBuffer();
    } catch {
      // Fallback to fflate JS gunzip if browser stream fails
    }
  }
  const out = gunzipSync(compressed);
  const copy = new Uint8Array(out.byteLength);
  copy.set(out);
  return copy.buffer;
}

async function fetchChunkedGlbArrayBuffer(
  manifestUrl: string,
  onProgress?: (fraction: number) => void,
): Promise<ArrayBuffer> {
  const res = await fetch(manifestUrl);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${manifestUrl}`);
  }
  const manifest = (await res.json()) as ChunkedGlbManifest;
  const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
  const totalBytes = Math.max(1, manifest.compressedBytes);
  const combined = new Uint8Array(totalBytes);
  let offset = 0;

  for (const part of manifest.parts) {
    const partUrl = `${baseDir}${part.file}`;
    const partRes = await fetch(partUrl);
    if (!partRes.ok) {
      throw new Error(`HTTP ${partRes.status} loading ${partUrl}`);
    }
    if (partRes.body && typeof partRes.body.getReader === 'function') {
      const reader = partRes.body.getReader();
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        if (value) {
          combined.set(value, offset);
          offset += value.byteLength;
          onProgress?.(Math.min(0.95, (offset / totalBytes) * 0.95));
        }
      }
    } else {
      const chunk = new Uint8Array(await partRes.arrayBuffer());
      combined.set(chunk, offset);
      offset += chunk.byteLength;
      onProgress?.(Math.min(0.95, (offset / totalBytes) * 0.95));
    }
  }

  const assembled = offset === combined.byteLength ? combined : combined.subarray(0, offset);
  const glbBuffer =
    manifest.compression === 'gzip'
      ? await gunzipBuffer(assembled)
      : assembled.buffer.slice(assembled.byteOffset, assembled.byteOffset + assembled.byteLength);
  onProgress?.(1);
  return glbBuffer;
}

export async function loadPrioraModel(options: {
  url?: string;
  manifestUrl?: string;
  maxAnisotropy?: number;
  isSoftwareGl?: boolean;
  onProgress?: (fraction: number) => void;
}): Promise<PrioraVehicleAsset> {
  const manifestUrl = options.manifestUrl ?? '/models/priora.manifest.json';
  const fallbackUrl = options.url;
  const maxAnisotropy = options.maxAnisotropy ?? 4;
  const isSoftwareGl = options.isSoftwareGl ?? false;

  const loader = new GLTFLoader();
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(import.meta.env.BASE_URL + 'draco/');
  loader.setDRACOLoader(dracoLoader);
  let gltf: import('three/addons/loaders/GLTFLoader.js').GLTF;

  try {
    if (!fallbackUrl || options.manifestUrl) {
      const glbBuffer = await fetchChunkedGlbArrayBuffer(manifestUrl, options.onProgress);
      const basePath = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
      gltf = await new Promise((resolve, reject) => {
        loader.parse(glbBuffer, basePath, resolve, reject);
      });
    } else {
      gltf = await new Promise((resolve, reject) => {
        loader.load(
          fallbackUrl,
          resolve,
          (ev) => {
            if (ev.total > 0 && options.onProgress) {
              options.onProgress(Math.min(1, ev.loaded / ev.total));
            }
          },
          reject,
        );
      });
    }
  } finally {
    dracoLoader.dispose();
  }

  // Rotate raw GLTF root by +GLB_YAW_OFFSET_RAD so front points along +Z, left +X, right -X
  const rawHolder = new THREE.Group();
  rawHolder.rotation.y = GLB_YAW_OFFSET_RAD;
  rawHolder.add(gltf.scene);
  rawHolder.updateMatrixWorld(true);

  const root = new THREE.Group();
  root.name = 'LadaPrioraRoot';

  const alignedStage = new THREE.Group();
  alignedStage.name = 'PrioraAlignedStage';
  root.add(alignedStage);

  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'PrioraBody';
  alignedStage.add(bodyGroup);

  // Separate meshes into body vs wheel/brake components.
  // In priora.glb, node 115 ("_56") holds the 19 body/interior/glass meshes,
  // while sibling nodes under GLTF_SceneRootNode hold the 56 wheel/brake sub-meshes.
  const bodyMeshSet = new Set<THREE.Mesh>();
  const wheelMeshes: THREE.Mesh[] = [];
  const upgradedMatCache = new Map<THREE.Material, THREE.Material>();

  gltf.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    // Upgrade KHR_materials_unlit -> calibrated PBR
    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map((m) => {
        let up = upgradedMatCache.get(m);
        if (!up) {
          up = upgradeMaterialToPBR(m, maxAnisotropy, isSoftwareGl);
          upgradedMatCache.set(m, up);
        }
        return up;
      });
    } else if (obj.material) {
      let up = upgradedMatCache.get(obj.material);
      if (!up) {
        up = upgradeMaterialToPBR(obj.material, maxAnisotropy, isSoftwareGl);
        upgradedMatCache.set(obj.material, up);
      }
      obj.material = up;
    }

    // Identify whether mesh belongs to the body parent group (19 meshes) or wheel assemblies (56 meshes)
    const matName = Array.isArray(obj.material)
      ? obj.material.map((m) => m.name).join(',')
      : (obj.material?.name ?? '');
    const isWheelOrBrake =
      /pneu|CRBN_JANTE|Light_iron|Dark_metal|visse|plaquette_de_frein|Bling_Bling_chrom|Default_Material|Material\.0/i.test(
        matName,
      );

    if (isWheelOrBrake) {
      wheelMeshes.push(obj);
    } else {
      bodyMeshSet.add(obj);
    }
  });

  // Compute world-space vertex centers of the 4 tires ("pneu*") in aligned coordinates
  const _box = new THREE.Box3();
  const _center = new THREE.Vector3();
  const _size = new THREE.Vector3();
  const _vtx = new THREE.Vector3();
  const _quat = new THREE.Quaternion();
  const _yAxis = new THREE.Vector3(0, 1, 0);

  const computeMeshVertexBox = (mesh: THREE.Mesh, outBox: THREE.Box3): THREE.Box3 => {
    outBox.makeEmpty();
    const pos = mesh.geometry.getAttribute('position');
    if (!pos) return outBox;
    mesh.updateWorldMatrix(true, false);
    for (let i = 0; i < pos.count; i++) {
      _vtx.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      outBox.expandByPoint(_vtx);
    }
    return outBox;
  };

  // Detect exact baked steering angle of a tire mesh (yaw around Y minimizing bounding X width)
  const detectTireUnsteerYawRad = (mesh: THREE.Mesh, pivot: THREE.Vector3): number => {
    const pos = mesh.geometry.getAttribute('position');
    if (!pos) return 0;
    mesh.updateWorldMatrix(true, false);
    const ptsX: number[] = [];
    const ptsZ: number[] = [];
    // Sample vertices (step by 1 or 2 for speed)
    const step = pos.count > 4000 ? 2 : 1;
    for (let i = 0; i < pos.count; i += step) {
      _vtx.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      ptsX.push(_vtx.x - pivot.x);
      ptsZ.push(_vtx.z - pivot.z);
    }
    let bestRad = 0;
    let bestWidth = Infinity;
    for (let deg = -30; deg <= 30; deg += 0.2) {
      const rad = (deg * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      let minX = Infinity;
      let maxX = -Infinity;
      for (let i = 0; i < ptsX.length; i++) {
        const rx = ptsX[i] * c + ptsZ[i] * s;
        if (rx < minX) minX = rx;
        if (rx > maxX) maxX = rx;
      }
      const w = maxX - minX;
      if (w < bestWidth) {
        bestWidth = w;
        bestRad = rad;
      }
    }
    return bestRad;
  };

  type CornerKey = 'FL' | 'FR' | 'RL' | 'RR';
  const cornerCenters: Record<CornerKey, THREE.Vector3> = {
    FL: new THREE.Vector3(0.7067, -0.306, 1.2825),
    FR: new THREE.Vector3(-0.6605, -0.306, 1.3104),
    RL: new THREE.Vector3(0.7067, -0.306, -1.1227),
    RR: new THREE.Vector3(-0.656, -0.306, -1.1228),
  };

  const tireMeshes: THREE.Mesh[] = [];
  let frUnsteerYawRad = 0;
  let tireRadiusAligned = 0.301;
  for (const mesh of wheelMeshes) {
    const matName = Array.isArray(mesh.material)
      ? (mesh.material[0]?.name ?? '')
      : (mesh.material?.name ?? '');
    if (!/pneu/i.test(matName)) continue;
    tireMeshes.push(mesh);
    computeMeshVertexBox(mesh, _box);
    _box.getCenter(_center);
    _box.getSize(_size);
    const corner: CornerKey = _center.z >= 0 ? (_center.x >= 0 ? 'FL' : 'FR') : _center.x >= 0 ? 'RL' : 'RR';
    cornerCenters[corner].copy(_center);
    tireRadiusAligned = _size.y * 0.5;
    if (corner === 'FR') {
      frUnsteerYawRad = detectTireUnsteerYawRad(mesh, _center);
    }
  }

  // Raw GLB FR wheel was exported turned (~ -14.4 deg) and shifted slightly forward/left;
  // align FR center symmetrically with RR.x and FL.z and un-rotate all FR sub-meshes to 0 deg.
  const frRawCenter = cornerCenters.FR.clone();
  const frIdealCenter = new THREE.Vector3(
    cornerCenters.RR.x,
    (cornerCenters.FL.y + cornerCenters.RR.y) * 0.5,
    cornerCenters.FL.z,
  );
  cornerCenters.FR.copy(frIdealCenter);

  // Classify every wheel mesh BEFORE re-parenting while still in raw aligned pose
  const cornerBuckets: Record<CornerKey, THREE.Mesh[]> = {FL: [], FR: [], RL: [], RR: []};
  for (const mesh of wheelMeshes) {
    computeMeshVertexBox(mesh, _box);
    _box.getCenter(_center);
    const dists: Array<[CornerKey, number]> = [
      ['FL', _center.distanceToSquared(cornerCenters.FL)],
      ['FR', _center.distanceToSquared(frRawCenter)],
      ['RL', _center.distanceToSquared(cornerCenters.RL)],
      ['RR', _center.distanceToSquared(cornerCenters.RR)],
    ];
    dists.sort((a, b) => a[1] - b[1]);
    cornerBuckets[dists[0][0]].push(mesh);
  }

  // Build 4 clean wheel rigs at exact symmetric axle centers
  const steerFL = new THREE.Group();
  steerFL.name = 'steerFL';
  steerFL.position.copy(cornerCenters.FL);

  const steerFR = new THREE.Group();
  steerFR.name = 'steerFR';
  steerFR.position.copy(frIdealCenter);

  const hubRL = new THREE.Group();
  hubRL.name = 'hubRL';
  hubRL.position.copy(cornerCenters.RL);

  const hubRR = new THREE.Group();
  hubRR.name = 'hubRR';
  hubRR.position.copy(cornerCenters.RR);

  const wheelFL = new THREE.Group();
  wheelFL.name = 'wheelFL';
  steerFL.add(wheelFL);

  const wheelFR = new THREE.Group();
  wheelFR.name = 'wheelFR';
  steerFR.add(wheelFR);

  const wheelRL = new THREE.Group();
  wheelRL.name = 'wheelRL';
  hubRL.add(wheelRL);

  const wheelRR = new THREE.Group();
  wheelRR.name = 'wheelRR';
  hubRR.add(wheelRR);

  alignedStage.add(steerFL, steerFR, hubRL, hubRR);
  alignedStage.updateMatrixWorld(true);

  const microDetailMeshes: THREE.Mesh[] = [];
  const heavyWheelShadowMeshes: THREE.Mesh[] = [];
  const bodyShadowMeshes: THREE.Mesh[] = [];
  let triangleCountFull = 0;

  // Attach body meshes into bodyGroup preserving world transforms
  for (const mesh of bodyMeshSet) {
    const tris = countGeometryTriangles(mesh.geometry);
    triangleCountFull += tris;
    bodyGroup.attach(mesh);
    const matName = Array.isArray(mesh.material)
      ? (mesh.material[0]?.name ?? '')
      : (mesh.material?.name ?? '');
    if (/Car_Paint|Black_Plastic/i.test(matName)) {
      bodyShadowMeshes.push(mesh);
    }
    if (/Car_windshield_glass/i.test(matName)) {
      mesh.renderOrder = 2;
    }
  }
  alignedStage.updateMatrixWorld(true);

  // Extract steering wheel (rim + spokes + airbag + emblem) & gear shifter (stalk + knob + cap)
  // into dedicated animated pivot groups measured directly in aligned car space (+X left, +Y up, +Z forward).
  const steeringWheelPivot = new THREE.Group();
  steeringWheelPivot.name = 'steeringWheelPivot';
  // Centre of the outer ring fitted in aligned GLB coordinates, before
  // scaling to metres. attach() preserves each component's neutral transform.
  steeringWheelPivot.position.set(0.336594, 0.23475, 0.42839);
  bodyGroup.add(steeringWheelPivot);

  const shifterPivot = new THREE.Group();
  shifterPivot.name = 'shifterPivot';
  shifterPivot.position.set(-0.004, -0.142, 0.41);
  bodyGroup.add(shifterPivot);

  alignedStage.updateMatrixWorld(true);

  const isSteeringComponent = (
    meshName: string,
    info: {vertCount: number; min: THREE.Vector3; max: THREE.Vector3},
  ): boolean => {
    if (meshName === 'Object_121') {
      return (
        info.vertCount >= 500 &&
        info.min.x > 0.145 &&
        info.max.x < 0.53 &&
        info.min.y > 0.055 &&
        info.max.y < 0.41 &&
        info.min.z > 0.345 &&
        info.max.z < 0.54
      );
    }
    if (meshName === 'Object_117') {
      return (
        info.vertCount >= 50 &&
        info.min.x > 0.21 &&
        info.max.x < 0.47 &&
        info.min.y > 0.095 &&
        info.max.y < 0.27 &&
        info.min.z > 0.35 &&
        info.max.z < 0.44
      );
    }
    return false;
  };

  const isShifterComponent = (
    meshName: string,
    info: {vertCount: number; min: THREE.Vector3; max: THREE.Vector3},
  ): boolean => {
    if (meshName === 'Object_122') {
      return (
        info.vertCount >= 200 &&
        info.min.x > -0.045 &&
        info.max.x < 0.04 &&
        info.min.y > -0.15 &&
        info.max.y < 0.01 &&
        info.min.z > 0.36 &&
        info.max.z < 0.46
      );
    }
    if (meshName === 'Object_116') {
      return (
        info.vertCount >= 200 &&
        info.min.x > -0.04 &&
        info.max.x < 0.035 &&
        info.min.y > -0.07 &&
        info.max.y < 0.0 &&
        info.min.z > 0.365 &&
        info.max.z < 0.445
      );
    }
    return false;
  };

  const extractedMeshes: THREE.Mesh[] = [];
  for (const mesh of bodyMeshSet) {
    if (mesh.name === 'Object_121' || mesh.name === 'Object_117') {
      const partGeom = extractConnectedComponents(mesh, (info) => isSteeringComponent(mesh.name, info));
      if (partGeom) {
        const partMesh = new THREE.Mesh(partGeom, mesh.material);
        partMesh.name = `${mesh.name}_steering`;
        partMesh.position.copy(mesh.position);
        partMesh.quaternion.copy(mesh.quaternion);
        partMesh.scale.copy(mesh.scale);
        bodyGroup.add(partMesh);
        steeringWheelPivot.attach(partMesh);
        extractedMeshes.push(partMesh);
      }
    }
    if (mesh.name === 'Object_122' || mesh.name === 'Object_116') {
      const partGeom = extractConnectedComponents(mesh, (info) => isShifterComponent(mesh.name, info));
      if (partGeom) {
        const partMesh = new THREE.Mesh(partGeom, mesh.material);
        partMesh.name = `${mesh.name}_shifter`;
        partMesh.position.copy(mesh.position);
        partMesh.quaternion.copy(mesh.quaternion);
        partMesh.scale.copy(mesh.scale);
        bodyGroup.add(partMesh);
        shifterPivot.attach(partMesh);
        extractedMeshes.push(partMesh);
      }
    }
  }
  for (const m of extractedMeshes) bodyMeshSet.add(m);

  if (steeringWheelPivot.children.length !== 2) {
    throw new Error('В модели Priora не найдены обод и ступица руля');
  }
  alignedStage.updateMatrixWorld(true);

  // Un-rotate and re-center FR meshes cleanly around frRawCenter -> frIdealCenter
  if (cornerBuckets.FR.length > 0 && Math.abs(frUnsteerYawRad) > 1e-4) {
    const frTempPivot = new THREE.Group();
    frTempPivot.position.copy(frRawCenter);
    alignedStage.add(frTempPivot);
    alignedStage.updateMatrixWorld(true);
    for (const mesh of cornerBuckets.FR) {
      frTempPivot.attach(mesh);
    }
    _quat.setFromAxisAngle(_yAxis, frUnsteerYawRad);
    frTempPivot.quaternion.copy(_quat);
    frTempPivot.position.copy(frIdealCenter);
    alignedStage.updateMatrixWorld(true);
    for (const mesh of cornerBuckets.FR) {
      alignedStage.attach(mesh);
    }
    alignedStage.remove(frTempPivot);
    alignedStage.updateMatrixWorld(true);
  }

  // Attach wheel & brake meshes to proper steering/hub vs rotating wheel groups
  for (const corner of ['FL', 'FR', 'RL', 'RR'] as const) {
    for (const mesh of cornerBuckets[corner]) {
      const tris = countGeometryTriangles(mesh.geometry);
      triangleCountFull += tris;

      const matName = Array.isArray(mesh.material)
        ? (mesh.material[0]?.name ?? '')
        : (mesh.material?.name ?? '');
      const isCaliper = /plaquette_de_frein/i.test(matName);
      const isMicroDetail = /visse|plaquette_de_frein/i.test(matName);
      if (isMicroDetail) microDetailMeshes.push(mesh);
      heavyWheelShadowMeshes.push(mesh);

      if (corner === 'FL') {
        (isCaliper ? steerFL : wheelFL).attach(mesh);
      } else if (corner === 'FR') {
        (isCaliper ? steerFR : wheelFR).attach(mesh);
      } else if (corner === 'RL') {
        (isCaliper ? hubRL : wheelRL).attach(mesh);
      } else {
        (isCaliper ? hubRR : wheelRR).attach(mesh);
      }
    }
  }

  // Normalize scale to exact Priora wheelbase (2.49 m), center X symmetry, and ground tires flush at y=0
  const rawFrontZ = (cornerCenters.FL.z + cornerCenters.FR.z) * 0.5;
  const rawRearZ = (cornerCenters.RL.z + cornerCenters.RR.z) * 0.5;
  const rawWheelbase = Math.max(1.0, rawFrontZ - rawRearZ);
  const scaleToMeters = PRIORA_PHYSICS.chassis.wheelbaseM / rawWheelbase;
  alignedStage.scale.setScalar(scaleToMeters);
  alignedStage.updateMatrixWorld(true);

  // Measure exact tire bottom vertex bounds after scaling to seat y=0 cleanly without AABB inflation
  let tireMinY = Infinity;
  for (const tire of tireMeshes) {
    computeMeshVertexBox(tire, _box);
    if (_box.min.y < tireMinY) tireMinY = _box.min.y;
  }
  if (!Number.isFinite(tireMinY)) {
    const fullBox = new THREE.Box3().setFromObject(alignedStage);
    tireMinY = fullBox.min.y;
  }

  const flWorld = new THREE.Vector3();
  const frWorld = new THREE.Vector3();
  const rlWorld = new THREE.Vector3();
  const rrWorld = new THREE.Vector3();
  wheelFL.getWorldPosition(flWorld);
  wheelFR.getWorldPosition(frWorld);
  wheelRL.getWorldPosition(rlWorld);
  wheelRR.getWorldPosition(rrWorld);

  const xCenterOffset = (flWorld.x + frWorld.x + rlWorld.x + rrWorld.x) * 0.25;
  // The simulation's origin is the CoG projection, not the midpoint between axles.
  const zCenterOffset = (flWorld.z + frWorld.z) * 0.5 - WHEEL_MOUNTS[0].z;
  const yGroundLift = -tireMinY;

  alignedStage.position.set(-xCenterOffset, yGroundLift, -zCenterOffset);
  alignedStage.updateMatrixWorld(true);
  const frontSplitOpticMat = new THREE.MeshStandardMaterial({
    name: 'priora_front_optic_chrome',
    color: new THREE.Color(0xc8d2de),
    emissive: new THREE.Color(0xffefd0),
    emissiveIntensity: 0.08,
    metalness: 0.78,
    roughness: 0.22,
    envMapIntensity: 1.15,
    side: THREE.DoubleSide,
  });
  for (const mesh of Array.from(bodyMeshSet)) {
    applyRearGlassTint(mesh);
    const matName = Array.isArray(mesh.material)
      ? (mesh.material[0]?.name ?? '')
      : (mesh.material?.name ?? '');

    // Debadge overlapping rear trunk emblems/letters (LADA / PRIORA / crooked emblem)
    // while keeping the horizontal chrome trunk molding strip above the license plate.
    if (/^Chrome$/i.test(matName)) {
      const removedBadges = extractConnectedComponents(mesh, (info) => {
        if (info.max.z > -1.85) return false;
        const centerY = (info.min.y + info.max.y) * 0.5;
        const centerX = (info.min.x + info.max.x) * 0.5;
        const upperTrunkBadge = centerY > 0.225;
        const lowerRightLettering = centerY < 0.12 && centerX > 0.3;
        return upperTrunkBadge || lowerRightLettering;
      });
      if (removedBadges) removedBadges.dispose();
    }

    if (!/priora_optik_rear/i.test(matName)) continue;
    // Split front headlight reflector bowls (aligned Z > 0.2) onto clean satin-chrome material
    // while keeping rear ruby taillights (aligned Z < -0.2) on the red taillight material.
    const extractedFrontOptic = extractConnectedComponents(mesh, (info) => {
      const centerZ = (info.min.z + info.max.z) * 0.5;
      return centerZ > 0.2;
    });
    if (extractedFrontOptic) {
      const frontOpticMesh = new THREE.Mesh(extractedFrontOptic, frontSplitOpticMat);
      frontOpticMesh.name = 'priora_front_optic_split';
      mesh.parent?.add(frontOpticMesh);
      frontOpticMesh.position.copy(mesh.position);
      frontOpticMesh.quaternion.copy(mesh.quaternion);
      frontOpticMesh.scale.copy(mesh.scale);
      bodyMeshSet.add(frontOpticMesh);
    }
  }

  const wheelbaseActual = (flWorld.z + frWorld.z) * 0.5 - (rlWorld.z + rrWorld.z) * 0.5;
  const trackWidthActual = (flWorld.x - frWorld.x + (rlWorld.x - rrWorld.x)) * 0.5;
  const wheelRadiusVisual = tireRadiusAligned * scaleToMeters;

  // Interior anchor coordinates in Priora root space (+X left, +Y up, +Z forward)
  const steeringAnchorLocal = new THREE.Vector3();
  steeringWheelPivot.getWorldPosition(steeringAnchorLocal);
  const shifterAnchorLocal = new THREE.Vector3();
  shifterPivot.getWorldPosition(shifterAnchorLocal);
  const anchors: PrioraAnchors = {
    // Natural driver eye position: balanced height & distance for clear road + cluster + wheel framing
    driverEyeLocal: new THREE.Vector3(steeringAnchorLocal.x, 1.1, steeringAnchorLocal.z - 0.62),
    steeringAnchorLocal,
    shifterAnchorLocal,
    dashAnchorLocal: new THREE.Vector3(steeringAnchorLocal.x, 0.9, steeringAnchorLocal.z + 0.25),
    pedalsAnchorLocal: new THREE.Vector3(steeringAnchorLocal.x, 0.34, steeringAnchorLocal.z + 0.28),
    wheelRadiusVisual,
    wheelbaseActual,
    trackWidthActual,
    scaleToMeters,
  };

  // Track FRONT headlight material (split Z>+0.2 from priora_optik_rear) + REAR ruby taillight materials
  // + 1 lightweight low-beam SpotLight (no shadow map for Android FPS).
  const headlightMats: THREE.MeshStandardMaterial[] = [frontSplitOpticMat];
  const taillightMats: THREE.MeshStandardMaterial[] = [];
  upgradedMatCache.forEach((m) => {
    if (!(m instanceof THREE.MeshStandardMaterial)) return;
    if (/headlight4|farka2|priora_optik_rear/i.test(m.name)) taillightMats.push(m);
  });

  const lowBeamLight = new THREE.SpotLight(0xfff1d4, 0, 42, Math.PI * 0.28, 0.62, 1.25);
  lowBeamLight.position.set(0, 0.68, 2.02);
  lowBeamLight.castShadow = false;
  const lowBeamTarget = new THREE.Object3D();
  lowBeamTarget.position.set(0, 0.08, 16.0);
  root.add(lowBeamLight, lowBeamTarget);
  lowBeamLight.target = lowBeamTarget;

  // Lightweight non-shadow cabin dome light positioned below the roof liner so dashboard, wheel,
  // shifter, and seats stay clearly visible without bleeding through the exterior roof.
  const cabinDomeLight = new THREE.PointLight(0xe5f2ff, 0.38, 1.5, 1.3);
  cabinDomeLight.position.set(0.26, 1.22, -0.15);
  cabinDomeLight.castShadow = false;
  cabinDomeLight.visible = false;
  root.add(cabinDomeLight);

  // Subtle symmetric front headlight glow sprites (zero jagged white polygon artifacts!)
  const makeHeadlightGlowTex = () => {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const g = c.getContext('2d');
    if (g) {
      const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
      grad.addColorStop(0, 'rgba(255, 250, 232, 0.95)');
      grad.addColorStop(0.28, 'rgba(255, 238, 196, 0.58)');
      grad.addColorStop(0.65, 'rgba(255, 224, 165, 0.16)');
      grad.addColorStop(1, 'rgba(255, 220, 150, 0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
  const hlGlowTex = makeHeadlightGlowTex();
  const hlGlowMat = new THREE.SpriteMaterial({
    map: hlGlowTex,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const hlSpriteL = new THREE.Sprite(hlGlowMat);
  const hlSpriteR = new THREE.Sprite(hlGlowMat);
  // Placed symmetrically snug inside measured Car_windshield_glass headlamp centers
  const hlPosL = new THREE.Vector3(0.62, 0.026, 1.87)
    .multiplyScalar(scaleToMeters)
    .add(alignedStage.position);
  const hlPosR = new THREE.Vector3(-0.559, 0.026, 1.87)
    .multiplyScalar(scaleToMeters)
    .add(alignedStage.position);
  hlSpriteL.position.set(hlPosL.x, hlPosL.y + 0.008, hlPosL.z + 0.015);
  hlSpriteR.position.set(hlPosR.x, hlPosR.y + 0.008, hlPosR.z + 0.015);
  hlSpriteL.scale.set(0.38, 0.28, 1);
  hlSpriteR.scale.set(0.38, 0.28, 1);
  root.add(hlSpriteL, hlSpriteR);

  let headlightsOn = false;
  let lastBrakeLevel = 0;

  const syncLightEmissives = () => {
    for (const m of headlightMats) {
      m.emissiveIntensity = headlightsOn ? 0.95 : 0.08;
    }
    const rearLevel = (headlightsOn ? 0.72 : 0.08) + lastBrakeLevel * 2.2;
    for (const m of taillightMats) {
      m.emissiveIntensity = rearLevel;
    }
    lowBeamLight.intensity = headlightsOn ? 6.8 : 0;
    lowBeamLight.visible = headlightsOn; // выключенный свет иначе всё равно считается в каждом пикселе
    hlGlowMat.opacity = headlightsOn ? 0.85 : 0;
  };
  syncLightEmissives();

  // Exact measured steering column unit axis pointing toward the driver (rim plane fit, tilt = 20.63 deg)
  // Right-hand rule: +angle rotates top (+Y) toward +X (driver's LEFT = counter-clockwise).
  const _steerAxis = new THREE.Vector3(0, 0.35236, -0.93586).normalize();
  const _steerQuat = new THREE.Quaternion();
  const _shifterEuler = new THREE.Euler(0, 0, 0, 'ZXY');
  const maxSteeringHalfRad = PRIORA_PHYSICS.steering.steeringWheelLockRad * 0.5; // ±540° (3 turns lock-to-lock)

  const shifterAnim = new HGateShifterAnimator('N');

  const hubs = [steerFL, steerFR, hubRL, hubRR];
  for (let i = 0; i < 4; i++) {
    hubs[i].position.x = (WHEEL_MOUNTS[i].x + xCenterOffset) / scaleToMeters;
    hubs[i].position.z = (WHEEL_MOUNTS[i].z + zCenterOffset) / scaleToMeters;
  }
  const restWheelY = {
    FL: steerFL.position.y,
    FR: steerFR.position.y,
    RL: hubRL.position.y,
    RR: hubRR.position.y,
  };
  const invScale = 1 / scaleToMeters;

  let currentLod: PrioraLodTier = 'high';
  let shadowsEnabled = true;
  let castDynamic = false;

  const applyShadowAndLod = () => {
    for (const m of microDetailMeshes) {
      m.visible = currentLod === 'high';
    }
    for (const m of bodyShadowMeshes) {
      m.castShadow = shadowsEnabled && castDynamic;
      m.receiveShadow = shadowsEnabled;
    }
    for (const m of heavyWheelShadowMeshes) {
      // On medium/low presets, skip shadow pass for 430k-tri wheel treads/spokes
      m.castShadow = shadowsEnabled && castDynamic && currentLod === 'high';
      m.receiveShadow = shadowsEnabled;
    }
  };

  const countActiveTriangles = (): number => {
    let total = 0;
    root.traverseVisible((obj) => {
      if (obj instanceof THREE.Mesh) {
        total += countGeometryTriangles(obj.geometry);
      }
    });
    return total;
  };

  applyShadowAndLod();

  let exterior: Exterior | null = null;
  function showExterior() {
    const cabin = cabinDomeLight.visible;
    alignedStage.visible = cabin || !exterior;
    if (exterior) exterior.root.visible = !cabin;
    hlSpriteL.visible = hlSpriteR.visible = !exterior && !cabin;
    asset.triangleCountActive = countActiveTriangles();
  }
  const instruments = createInstruments();
  root.add(instruments.panel);
  const asset: PrioraVehicleAsset = {
    updateGauges: instruments.update,
    setExterior(next) {
      if (exterior) disposeTree(exterior.root);
      exterior = next;
      if (next) root.add(next.root);
      showExterior();
    },
    root,
    bodyGroup,
    wheels: {steerFL, steerFR, hubRL, hubRR, wheelFL, wheelFR, wheelRL, wheelRR},
    steeringWheelPivot,
    shifterPivot,
    anchors,
    triangleCountFull,
    triangleCountActive: countActiveTriangles(),
    applyChassisPose(state: CarChassisState) {
      root.position.set(state.rootPosition.x, state.rootPosition.y, state.rootPosition.z);
      root.quaternion.set(state.orientation.x, state.orientation.y, state.orientation.z, state.orientation.w);
      steerFL.rotation.y = state.wheels[0].steerAngleRad;
      steerFR.rotation.y = state.wheels[1].steerAngleRad;

      steerFL.position.y = restWheelY.FL + state.wheels[0].visualTravelOffsetM * invScale;
      steerFR.position.y = restWheelY.FR + state.wheels[1].visualTravelOffsetM * invScale;
      hubRL.position.y = restWheelY.RL + state.wheels[2].visualTravelOffsetM * invScale;
      hubRR.position.y = restWheelY.RR + state.wheels[3].visualTravelOffsetM * invScale;

      wheelFL.rotation.x = state.wheels[0].spinAngleRad;
      wheelFR.rotation.x = state.wheels[1].spinAngleRad;
      wheelRL.rotation.x = state.wheels[2].spinAngleRad;
      wheelRR.rotation.x = state.wheels[3].spinAngleRad;
    },
    updateInteriorControls(steerNorm: number, gear: GearId, dt: number, vibrationIntensity = 0) {
      if (exterior?.root.visible)
        exterior.sync(asset.wheels, scaleToMeters, restWheelY.FL, lastBrakeLevel, headlightsOn);
      const clampedSteer = Math.max(-1, Math.min(1, steerNorm));
      // Already smoothed by steering rate, caster and render interpolation.
      _steerQuat.setFromAxisAngle(_steerAxis, clampedSteer * maxSteeringHalfRad);
      steeringWheelPivot.quaternion.copy(_steerQuat);

      shifterAnim.setTargetGear(gear);
      const sh = shifterAnim.step(dt, vibrationIntensity);
      _shifterEuler.set(sh.pitchX, 0, sh.rollZ, 'ZXY');
      shifterPivot.quaternion.setFromEuler(_shifterEuler);
    },
    setHeadlights(on: boolean) {
      if (headlightsOn === on) return;
      headlightsOn = on;
      syncLightEmissives();
    },
    setBrakeLights(intensity: number) {
      const next = Math.max(0, Math.min(1, intensity));
      if (Math.abs(next - lastBrakeLevel) < 0.02) return;
      lastBrakeLevel = next;
      syncLightEmissives();
    },
    setLod(tier: PrioraLodTier) {
      currentLod = tier;
      applyShadowAndLod();
      asset.triangleCountActive = countActiveTriangles();
    },
    setShadows(enabled: boolean, dynamic = false) {
      shadowsEnabled = enabled;
      castDynamic = dynamic;
      applyShadowAndLod();
    },
    setCabinLight(on: boolean) {
      if (cabinDomeLight.visible === on) return;
      instruments.panel.visible = on;
      cabinDomeLight.visible = on;
      for (const hub of hubs) hub.visible = !on;
      showExterior();
    },
    dispose() {
      disposeTree(root, [...upgradedMatCache.keys(), ...upgradedMatCache.values(), frontSplitOpticMat]);
      upgradedMatCache.clear();
    },
  };
  return asset;
}
