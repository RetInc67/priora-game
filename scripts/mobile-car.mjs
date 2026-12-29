import {NodeIO} from '@gltf-transform/core';
import {KHRMaterialsUnlit} from '@gltf-transform/extensions';
import {MeshoptSimplifier as simplify} from 'meshoptimizer';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {gunzipSync, gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';

// Keep the source rig, material boundaries and all moving parts. Do the heavy
// vertex processing once at build time instead of during WebView startup.
const source = 'original/models/';
const dest = 'public/models/';
const manifest = JSON.parse(await readFile(source + 'priora.manifest.json', 'utf8'));
const bytes = Buffer.concat(await Promise.all(manifest.parts.map((p) => readFile(source + p.file))));
const io = new NodeIO().registerExtensions([KHRMaterialsUnlit]);
const doc = await io.readBinary(gunzipSync(bytes));
await simplify.ready;
let before = 0,
  after = 0;
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  for (const p of mesh.listPrimitives()) {
    for (const key of p.listSemantics()) {
      if (/^TEXCOORD_[1-9]/.test(key)) p.getAttribute(key).dispose();
    }
    const idx = p.getIndices(),
      pos = p.getAttribute('POSITION');
    const original = new Uint32Array(idx.getArray());
    before += original.length;
    const wheel = /pneu|jante|iron|metal|visse|frein|Bling|Default_Material|Material\.0/i.test(
      p.getMaterial().getName(),
    );
    // Preserve the topology used for connected-component separation of the wheel and shifter.
    const rig = /^Object_(116|117|121|122)$/.test(node.getName());
    if (original.length > 1800 && !rig) {
      const target = 3 * Math.floor((original.length * (wheel ? 0.24 : 0.56)) / 3);
      const [reduced] = simplify.simplify(original, pos.getArray(), 3, target, wheel ? 0.004 : 0.0007, [
        'Permissive',
        'PreserveFolds',
      ]);
      if (reduced.length > 0) {
        const [remap, count] = simplify.compactMesh(reduced);
        for (const attr of p.listAttributes()) {
          const values = attr.getArray(),
            size = attr.getElementSize();
          const out = new values.constructor(count * size);
          for (let i = 0; i < remap.length; i++)
            if (remap[i] < count) {
              for (let k = 0; k < size; k++) out[remap[i] * size + k] = values[i * size + k];
            }
          attr.setArray(out);
        }
        idx.setArray(count < 65535 ? new Uint16Array(reduced) : reduced);
      }
    }
    after += idx.getCount();
  }
}
const raw = await io.writeBinary(doc);
const compressed = gzipSync(raw, {level: 6});
await mkdir(dest, {recursive: true});
const file = 'priora.mobile.bin';
await writeFile(dest + file, compressed);
await writeFile(
  dest + 'priora.manifest.json',
  JSON.stringify(
    {
      version: 1,
      compression: 'gzip',
      uncompressedBytes: raw.byteLength,
      compressedBytes: compressed.length,
      sha256: createHash('sha256').update(raw).digest('hex'),
      parts: [{file, bytes: compressed.length}],
    },
    null,
    2,
  ),
);
console.log('Priora triangles', before / 3, '→', after / 3, 'GLB bytes', raw.byteLength);
