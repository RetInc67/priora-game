import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {gunzipSync} from 'three/addons/libs/fflate.module.js';
import {PRIORA_PHYSICS} from '../config/prioraPhysics';
import type {PrioraLodTier} from '../config/qualityPresets';
import type {CarChassisState} from '../physics/carChassis';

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
  anchors: PrioraAnchors;
  triangleCountFull: number;
  triangleCountActive: number;
  applyChassisPose: (state: CarChassisState) => void;
  setLod: (tier: PrioraLodTier) => void;
  setShadows: (enabled: boolean) => void;
  dispose: () => void;
}

// Measured from public/models/priora.glb node 115 matrix; +Math.PI aligns car FRONT (hood/grille) to +Z
const GLB_YAW_OFFSET_RAD =
  Math.atan2(0.44812976127128445, 0.8939685212930831) + Math.PI;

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

  // Windshield & lamp lenses
  if (/Car_windshield_glass/i.test(name)) {
    return new THREE.MeshPhysicalMaterial({
      name,
      color: new THREE.Color(0x9cb3c4),
      metalness: 0.05,
      roughness: 0.08,
      clearcoat: isSoftwareGl ? 0.4 : 1.0,
      clearcoatRoughness: 0.06,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      side: THREE.DoubleSide,
      envMapIntensity: 1.2,
    });
  }

  // Body paint (Car_Paint) -> deep graphite-blue Lada Priora metallic clearcoat
  if (/Car_Paint/i.test(name)) {
    return new THREE.MeshPhysicalMaterial({
      name,
      color: new THREE.Color(0x18212c),
      metalness: 0.58,
      roughness: 0.24,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.35,
      side: THREE.DoubleSide,
    });
  }

  // Tires (pneu) -> matte dark rubber
  if (/pneu/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x1b1d21),
      metalness: 0.04,
      roughness: 0.86,
      side: THREE.DoubleSide,
    });
  }

  // Chrome trim & polished rim accents
  if (/Chrome|Bling_Bling_chrom/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0xdbe1e8),
      metalness: 0.92,
      roughness: 0.16,
      envMapIntensity: 1.4,
      side: THREE.DoubleSide,
    });
  }

  // Brake rotors & metal parts with embedded textures
  if (/Light_iron|Dark_metal/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: map ? new THREE.Color(0xffffff) : baseColor,
      map,
      metalness: /Light_iron/i.test(name) ? 0.82 : 0.65,
      roughness: /Light_iron/i.test(name) ? 0.28 : 0.42,
      envMapIntensity: 1.1,
      side: THREE.DoubleSide,
    });
  }

  // Brake calipers (blue/accent) & rim carbon
  if (/CRBN_JANTE/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x272b32),
      metalness: 0.35,
      roughness: 0.44,
      side: THREE.DoubleSide,
    });
  }

  if (/plaquette_de_frein/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0x3a3e46),
      metalness: 0.45,
      roughness: 0.5,
      side: THREE.DoubleSide,
    });
  }

  // Headlights & rear optics
  if (/headlight4/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(0xeef4ff),
      emissive: new THREE.Color(0xfff4dd),
      emissiveIntensity: 0.18,
      metalness: 0.2,
      roughness: 0.12,
      side: THREE.DoubleSide,
    });
  }

  if (/farka2|priora_optik_rear/i.test(name)) {
    return new THREE.MeshStandardMaterial({
      name,
      color: /farka2/i.test(name) ? new THREE.Color(0xb81a1a) : new THREE.Color(0x9a2020),
      emissive: new THREE.Color(0x550808),
      emissiveIntensity: 0.2,
      metalness: 0.15,
      roughness: 0.22,
      side: THREE.DoubleSide,
    });
  }

  // Interior upholstery & matte plastics
  if (/Black_Plastic|Plastic_Black_5|priora_obivka3/i.test(name)) {
    const lifted = /Plastic_Black_5/i.test(name) ? 0x262930 : 0x1a1c21;
    return new THREE.MeshStandardMaterial({
      name,
      color: new THREE.Color(lifted),
      metalness: 0.05,
      roughness: 0.76,
      side: THREE.DoubleSide,
    });
  }

  // Fallback PBR conversion preserving original baseColor
  const liftedColor = baseColor.clone();
  if (liftedColor.r < 0.03 && liftedColor.g < 0.03 && liftedColor.b < 0.03) {
    liftedColor.setHex(0x20232a);
  }
  return new THREE.MeshStandardMaterial({
    name,
    color: map ? new THREE.Color(0xffffff) : liftedColor,
    map,
    metalness: 0.25,
    roughness: 0.55,
    side: THREE.DoubleSide,
  });
}

function countGeometryTriangles(geom: THREE.BufferGeometry): number {
  if (geom.index) return Math.round(geom.index.count / 3);
  const pos = geom.getAttribute('position');
  return pos ? Math.round(pos.count / 3) : 0;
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
      const copy = new Uint8Array(compressed.byteLength);
      copy.set(compressed);
      const stream = new Blob([copy]).stream().pipeThrough(ds);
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
  let gltf: import('three/addons/loaders/GLTFLoader.js').GLTF;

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
      : obj.material?.name ?? '';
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
      ? mesh.material[0]?.name ?? ''
      : mesh.material?.name ?? '';
    if (!/pneu/i.test(matName)) continue;
    tireMeshes.push(mesh);
    computeMeshVertexBox(mesh, _box);
    _box.getCenter(_center);
    _box.getSize(_size);
    const corner: CornerKey =
      _center.z >= 0 ? (_center.x >= 0 ? 'FL' : 'FR') : _center.x >= 0 ? 'RL' : 'RR';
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
      ? mesh.material[0]?.name ?? ''
      : mesh.material?.name ?? '';
    if (/Car_Paint|Black_Plastic/i.test(matName)) {
      bodyShadowMeshes.push(mesh);
    }
    if (/Car_windshield_glass/i.test(matName)) {
      mesh.renderOrder = 2;
    }
  }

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
        ? mesh.material[0]?.name ?? ''
        : mesh.material?.name ?? '';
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
  const zCenterOffset = (flWorld.z + frWorld.z + rlWorld.z + rrWorld.z) * 0.25;
  const yGroundLift = -tireMinY;

  alignedStage.position.set(-xCenterOffset, yGroundLift, -zCenterOffset);
  alignedStage.updateMatrixWorld(true);

  const wheelbaseActual =
    (flWorld.z + frWorld.z) * 0.5 - (rlWorld.z + rrWorld.z) * 0.5;
  const trackWidthActual =
    ((flWorld.x - frWorld.x) + (rlWorld.x - rrWorld.x)) * 0.5;
  const wheelRadiusVisual = tireRadiusAligned * scaleToMeters;

  // Interior anchor coordinates in Priora root space (+X left, +Y up, +Z forward)
  const anchors: PrioraAnchors = {
    driverEyeLocal: new THREE.Vector3(0.35, 1.14, 0.02),
    steeringAnchorLocal: new THREE.Vector3(0.35, 0.86, 0.44),
    shifterAnchorLocal: new THREE.Vector3(0.0, 0.56, 0.28),
    dashAnchorLocal: new THREE.Vector3(0.35, 0.90, 0.68),
    pedalsAnchorLocal: new THREE.Vector3(0.35, 0.34, 0.72),
    wheelRadiusVisual,
    wheelbaseActual,
    trackWidthActual,
    scaleToMeters,
  };

  const restWheelY = {
    FL: steerFL.position.y,
    FR: steerFR.position.y,
    RL: hubRL.position.y,
    RR: hubRR.position.y,
  };
  const invScale = 1 / scaleToMeters;

  let currentLod: PrioraLodTier = 'high';
  let shadowsEnabled = true;

  const applyShadowAndLod = () => {
    for (const m of microDetailMeshes) {
      m.visible = currentLod === 'high';
    }
    for (const m of bodyShadowMeshes) {
      m.castShadow = shadowsEnabled;
      m.receiveShadow = shadowsEnabled;
    }
    for (const m of heavyWheelShadowMeshes) {
      // On medium/low presets, skip shadow pass for 430k-tri wheel treads/spokes
      m.castShadow = shadowsEnabled && currentLod === 'high';
      m.receiveShadow = shadowsEnabled;
    }
  };

  const countActiveTriangles = (): number => {
    let total = 0;
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.visible) {
        total += countGeometryTriangles(obj.geometry);
      }
    });
    return total;
  };

  applyShadowAndLod();

  const asset: PrioraVehicleAsset = {
    root,
    bodyGroup,
    wheels: {steerFL, steerFR, hubRL, hubRR, wheelFL, wheelFR, wheelRL, wheelRR},
    anchors,
    triangleCountFull,
    triangleCountActive: countActiveTriangles(),
    applyChassisPose(state: CarChassisState) {
      root.position.set(state.rootPosition.x, state.rootPosition.y, state.rootPosition.z);
      root.quaternion.set(
        state.orientation.x,
        state.orientation.y,
        state.orientation.z,
        state.orientation.w,
      );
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
    setLod(tier: PrioraLodTier) {
      currentLod = tier;
      applyShadowAndLod();
      asset.triangleCountActive = countActiveTriangles();
    },
    setShadows(enabled: boolean) {
      shadowsEnabled = enabled;
      applyShadowAndLod();
    },
    dispose() {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });
    },
  };
  return asset;
}
