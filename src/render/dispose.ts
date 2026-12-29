import * as THREE from 'three';

/** Own resources per asset. GLTF meshes can share materials, maps and ImageBitmaps. */
export function disposeTree(root: THREE.Object3D, extra: Iterable<THREE.Material> = []) {
  const materials = new Set(extra);
  const geometries = new Set<THREE.BufferGeometry>();
  const textures = new Set<THREE.Texture>();
  const bitmaps = new Set<ImageBitmap>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) geometries.add(obj.geometry);
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
      if (Array.isArray(obj.material)) obj.material.forEach((m) => materials.add(m));
      else materials.add(obj.material);
    }
    if (obj instanceof THREE.Light) obj.dispose();
  });
  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => {
    for (const value of Object.values(m)) if (value instanceof THREE.Texture) textures.add(value);
    m.dispose();
  });
  textures.forEach((t) => {
    if (typeof ImageBitmap !== 'undefined' && t.image instanceof ImageBitmap) bitmaps.add(t.image);
    t.dispose();
  });
  bitmaps.forEach((image) => image.close());
  root.removeFromParent();
  root.clear();
}
