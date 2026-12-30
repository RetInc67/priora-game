import {NodeIO} from '@gltf-transform/core';
import {EXTTextureWebP, KHRDracoMeshCompression} from '@gltf-transform/extensions';
import {MeshoptSimplifier as simplify} from 'meshoptimizer';
import draco from 'draco3dgltf';
import {stat, rename} from 'node:fs/promises';
import {compact} from './mesh.mjs';

const src = 'original/spb_visual.glb',
  dest = 'public/spb_visual.glb';
const modified = async (path) => (await stat(path)).mtimeMs;
const built = await modified(dest).catch(() => 0);
if (
  built >
  Math.max(await modified(src), await modified(new URL(import.meta.url)), await modified('scripts/mesh.mjs'))
)
  process.exit(0);
const io = new NodeIO()
  .registerExtensions([KHRDracoMeshCompression, EXTTextureWebP])
  .registerDependencies({
    'draco3d.decoder': await draco.createDecoderModule(),
    'draco3d.encoder': await draco.createEncoderModule(),
  });
const doc = await io.read(src);
await simplify.ready;
const scene = doc.getRoot().listScenes()[0];
let srcCount = 0,
  nearCount = 0,
  farCount = 0;
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const p = mesh.listPrimitives()[0],
    pos = p.getAttribute('POSITION');
  const idx = new Uint32Array(p.getIndices().getArray());
  const low = pos.getMin([])[1],
    high = pos.getMax([])[1];
  srcCount += idx.length;
  // Keep the road surface and lane markings exactly as authored. Buildings
  // and small props have different error budgets, in metres in this map.
  const detail = high < 10 && high - low > 0.38;
  const heavy = detail && idx.length > 4800;

  const reduce = (ratio, err) =>
    simplify.simplifyWithAttributes(
      idx,
      pos.getArray(),
      3,
      p.getAttribute('TEXCOORD_0').getArray(),
      2,
      [0.04, 0.04],
      null,
      3 * Math.floor((idx.length * ratio) / 3),
      err,
      ['ErrorAbsolute', 'Permissive', 'Prune'],
    )[0];
  const near = heavy ? reduce(0.125, 0.042) : idx;
  let other = near.length;
  if (heavy && near.length > 2200) {
    const far = reduce(0.035, 0.19);
    if (far.length && far.length < near.length * 0.78) {
      const lod = p.clone();
      compact(lod, far, true);
      const sibling = doc.createNode(node.getName() + '_far').setMesh(doc.createMesh().addPrimitive(lod));
      // Sparse objects (e.g. fences around the edge of a square) can span
      // a whole city block without actually being near the vehicle.
      const cells = new Set();
      const xyz = pos.getArray();
      for (let i = 0; i < xyz.length; i += 3)
        cells.add(1024 * Math.floor(xyz[i] / 16) + Math.floor(xyz[i + 2] / 16) + 512);
      node.setExtras({...node.getExtras(), detailLevel: 1, cells: Array.from(cells)});
      sibling.setExtras({detailLevel: 2, source: node.getName()});
      scene.addChild(sibling);
      other = far.length;
    }
  }
  if (heavy && near.length) compact(p, near);
  nearCount += p.getIndices().getCount();
  farCount += other;
}
doc
  .createExtension(KHRDracoMeshCompression)
  .setRequired(true)
  .setEncoderOptions({
    quantizationBits: {POSITION: 19, NORMAL: 10, TEX_COORD: 15},
    encodeSpeed: 5,
    decodeSpeed: 6,
  });
console.log('City triangles', srcCount / 3, '→ near', nearCount / 3, 'far', farCount / 3);
await io.write(dest + '.tmp.glb', doc);
await rename(dest + '.tmp.glb', dest);
