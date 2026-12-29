import * as THREE from 'three';
import {createWallMesh} from '../world/wallMesh';
import {DRACOLoader} from 'three/addons/loaders/DRACOLoader.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {disposeTree} from './dispose';
import {SpatialGrid, type WorldBuilding, type WorldModel} from '../world/model';
import type {WorldSurfaceIndex} from '../world/surface';
import {createMeshSurfaceIndex, createTriangleRecord, type SurfaceTriangle} from '../world/meshSurface';
import {assertValidGlbBuffer} from '../utils/assetFetch';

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
  dispose: () => void;
}

export interface GlbCityVisual extends CitySectorVisual {
  surfaceIndex: WorldSurfaceIndex;
  obstacleWorld: WorldModel;
  spawnPose: SpawnPose;
  setShadows: (enabled: boolean, includeRailings?: boolean) => void;
  updateDrawDistance: (camX: number, camZ: number, drawDistanceM: number) => void;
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
export async function loadGlbCityVisual(
  maxAnisotropy: number,
  options: {isSoftwareGl?: boolean; mobile?: boolean; lowMemory?: boolean} = {},
): Promise<GlbCityVisual> {
  const appBase = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  const draco = new DRACOLoader();
  draco.setWorkerLimit(2);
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
    const [city, collision] = await Promise.allSettled([
      load(`${appBase}spb_visual.glb`),
      load(`${appBase}spb_collider.glb`),
    ]);
    if (city.status === 'rejected' || collision.status === 'rejected') {
      if (city.status === 'fulfilled') disposeTree(city.value.scene);
      if (collision.status === 'fulfilled') disposeTree(collision.value.scene);
      throw city.status === 'rejected' ? city.reason : (collision as PromiseRejectedResult).reason;
    }
    visualGltf = city.value;
    colliderGltf = collision.value;
  } finally {
    draco.dispose();
  }

  try {
    const group = new THREE.Group();
    group.name = 'SaintPetersburgVisual';
    const visual = visualGltf.scene;
    visual.name = 'SaintPetersburgVisualMesh';
    const mobileMats = new Map<THREE.MeshStandardMaterial, THREE.MeshLambertMaterial>();
    const resized = new Set<THREE.Texture>();
    visual.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = true;
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of materials) {
          if (mat instanceof THREE.MeshStandardMaterial) {
            mat.envMapIntensity = Math.min(mat.envMapIntensity || 1, 0.8);
            if (mat.map) mat.map.anisotropy = Math.min(maxAnisotropy, 2);
            // Keep the car PBR. The city has diffuse maps and uniform roughness,
            // so mobile GPUs can skip the environment lookup for the buildings.
            if ((options.mobile || options.isSoftwareGl) && !Array.isArray(obj.material)) {
              let lite = mobileMats.get(mat);
              if (!lite) {
                const map = mat.map;
                const image = map?.image;
                if (
                  options.lowMemory &&
                  map &&
                  !resized.has(map) &&
                  (image instanceof HTMLImageElement ||
                    (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap)) &&
                  image.width > 256
                ) {
                  const c = document.createElement('canvas');
                  c.width = 256;
                  c.height = 256;
                  const ctx = c.getContext('2d');
                  if (ctx) {
                    ctx.drawImage(image, 0, 0, 256, 256);
                    if ('close' in image) image.close();
                    map.image = c;
                    map.needsUpdate = true;
                    resized.add(map);
                  }
                }
                lite = new THREE.MeshLambertMaterial({
                  map,
                  color: mat.color,
                  opacity: mat.opacity,
                  transparent: mat.transparent,
                  side: mat.side,
                  alphaTest: mat.alphaTest,
                  depthWrite: mat.depthWrite,
                  vertexColors: mat.vertexColors,
                  emissive: mat.emissive,
                });
                mobileMats.set(mat, lite);
              }
              obj.material = lite;
            }
          }
        }
      }
    });
    mobileMats.forEach((_, m) => m.dispose());
    mobileMats.clear();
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
          const tri = createTriangleRecord(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, 'asphalt', 1);
          if (tri && tri.normalY > 0.35) triangles.push(tri);
        }
      } else {
        wallMeshes.push(obj);
      }
    });

    let wallSize = 0;
    for (const m of wallMeshes)
      wallSize += (m.geometry.index ?? m.geometry.getAttribute('position')).count * 3;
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
    }

    disposeTree(collider);
    if (triangles.length === 0) throw new Error('В spb_collider.glb не найдена геометрия ground_*');
    const surfaceIndex = createMeshSurfaceIndex(triangles, {
      cellSizeM: 5,
      streetName: 'Санкт-Петербург',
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
    // The GLB marker faces a parked car 2.5 m away. Start on its clear
    // approach so there is also space for the far chase boom behind us.
    const spawnX = Number(spawnData[0]) - 10;
    const spawnY = Number(spawnData[1]);
    const spawnZ = Number(spawnData[2]);
    const spawnSurface = surfaceIndex.sample(spawnX, spawnZ, spawnY);
    const spawnPose: SpawnPose = {
      mapX: spawnX,
      mapY: -spawnZ,
      x: spawnX,
      y: spawnSurface.height + 0.003,
      z: spawnZ,
      heading: Math.PI,
      streetName: 'Санкт-Петербург',
      normal: spawnSurface.normal,
    };

    let lastCullX = Number.NaN,
      lastCullZ = Number.NaN,
      lastCullDist = Number.NaN;

    // Всё, что целиком за туманом, не рисуем
    const cullList: Array<{mesh: THREE.Mesh; sphere: THREE.Sphere}> = [];
    visual.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.geometry.computeBoundingSphere();
      obj.matrixAutoUpdate = false;
      obj.matrixWorldAutoUpdate = false;
      cullList.push({mesh: obj, sphere: obj.geometry.boundingSphere!.clone().applyMatrix4(obj.matrixWorld)});
    });

    return {
      group,
      surfaceIndex,
      obstacleWorld,
      spawnPose,
      setShadows(enabled: boolean) {
        const active = !(options.isSoftwareGl ?? false) && enabled;
        visual.traverse((obj) => {
          if (obj instanceof THREE.Mesh) obj.castShadow = active;
        });
      },
      updateDrawDistance(camX: number, camZ: number, drawDistanceM: number) {
        if (drawDistanceM === lastCullDist && (camX - lastCullX) ** 2 + (camZ - lastCullZ) ** 2 < 9) return;
        lastCullX = camX;
        lastCullZ = camZ;
        lastCullDist = drawDistanceM;
        for (const {mesh, sphere} of cullList) {
          const reach = drawDistanceM + sphere.radius + 6;
          const dx = sphere.center.x - camX,
            dz = sphere.center.z - camZ;
          mesh.visible = dx * dx + dz * dz < reach * reach;
        }
      },
      dispose() {
        disposeTree(group);
        cullList.length = 0;
      },
    };
  } catch (error) {
    disposeTree(visualGltf.scene);
    disposeTree(colliderGltf.scene);
    throw error;
  }
}
