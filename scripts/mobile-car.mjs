import {compact} from './mesh.mjs';
import {Matrix4, Vector3} from 'three';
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
    // Protect the control assemblies while reducing the surrounding large meshes.
    const rig = /^Object_(116|117|121|122)$/.test(node.getName());
    if (original.length > 1200) {
      let lock = null;
      if (rig) {
        lock = new Uint8Array(pos.getCount());
        const transform = new Matrix4()
          .makeRotationY(Math.atan2(0.44812976127128445, 0.8939685212930831) + Math.PI)
          .multiply(new Matrix4().fromArray(node.getWorldMatrix()));
        const v = new Vector3();
        for (let i = 0; i < lock.length; i++) {
          v.fromArray(pos.getArray(), 3 * i).applyMatrix4(transform);
          const wheel = v.x > 0.14 && v.x < 0.54 && v.y > 0.05 && v.y < 0.42 && v.z > 0.34 && v.z < 0.55;
          const gear = Math.abs(v.x) < 0.05 && v.y > -0.16 && v.y < 0.02 && v.z > 0.35 && v.z < 0.47;
          if (wheel || gear) lock[i] = 1;
        }
      }
      const paint = /Car_Paint|glass/.test(p.getMaterial().getName());
      const target = 3 * Math.floor((original.length * (wheel ? 0.065 : paint ? 0.28 : 0.16)) / 3);
      const [reduced] = simplify.simplifyWithAttributes(
        original,
        pos.getArray(),
        3,
        p.getAttribute('NORMAL').getArray(),
        3,
        [0.002, 0.002, 0.002],
        lock,
        target,
        wheel ? 0.013 : paint ? 0.0014 : 0.003,
        ['Permissive', 'PreserveFolds'],
      );
      if (reduced.length) compact(p, reduced);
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
