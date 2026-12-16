import test from 'node:test';
import assert from 'node:assert/strict';
import {setHeightfield, groundHeight, groundNormal, hasTerrain} from './terrain';

test('Heightfield bilinear triangle sampling and coordinate law', () => {
  setHeightfield({
    nx: 2,
    ny: 2,
    minX: 0,
    maxX: 10,
    minY: 0,
    maxY: 10,
    heights: [
      0, 10, // y=0 (map south -> z=0): x=0 -> 0, x=10 -> 10
      0, 10, // y=10 (map north -> z=-10): x=0 -> 0, x=10 -> 10
    ],
  });

  assert.equal(hasTerrain(), true);
  assert.ok(Math.abs(groundHeight(0, 0) - 0) < 1e-6);
  assert.ok(Math.abs(groundHeight(10, 0) - 10) < 1e-6);
  assert.ok(Math.abs(groundHeight(5, -5) - 5) < 1e-6);

  const n = groundNormal(5, -5, 1);
  // Slope rises +1 in height per +1 in X -> normal points toward (-1, 1, 0)/sqrt(2)
  assert.ok(n.x < -0.5 && n.y > 0.5 && Math.abs(n.z) < 1e-5);
  setHeightfield(null);
});
