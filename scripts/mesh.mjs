import {MeshoptSimplifier as simplify} from 'meshoptimizer';

// Compact all vertex streams using the same index remap. A cloned primitive
// has shared accessors, so detach them before writing a second detail level.
export function compact(p, indices, detached = false) {
  const [remap, count] = simplify.compactMesh(indices);
  for (const key of p.listSemantics()) {
    const src = p.getAttribute(key);
    const values = src.getArray(),
      size = src.getElementSize();
    const out = new values.constructor(count * size);
    for (let i = 0; i < remap.length; i++) {
      if (remap[i] >= count) continue;
      for (let k = 0; k < size; k++) out[remap[i] * size + k] = values[i * size + k];
    }
    p.setAttribute(key, (detached ? src.clone() : src).setArray(out));
  }
  const idx = p.getIndices();
  p.setIndices((detached ? idx.clone() : idx).setArray(count < 65535 ? new Uint16Array(indices) : indices));
}
