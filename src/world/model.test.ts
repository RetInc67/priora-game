import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWorld, extractCitySector, ROAD_KINDS, type CityData} from './model';

test('buildWorld welds endpoints, filters non-drivable roads, and queries spatial grid', () => {
  const sample: CityData = {
    roads: [
      {kind: 'primary', name: 'Boulevard Royal', pts: [[0, 0], [50, 0]]},
      {kind: 'secondary', name: 'Rue Test', pts: [[50.1, 0.1], [50, 40]]},
      {kind: 'elevator', name: 'Lift', pts: [[10, 10], [10, 20]]},
    ],
    buildings: [
      {pts: [[20, 20], [30, 20], [30, 30], [20, 30]], h: 14},
      {pts: [[200, 200], [210, 200], [210, 210], [200, 210]], h: 12},
    ],
    trees: [[15, 15], [500, 500]],
    lamps: [[25, 10]],
  };

  const world = buildWorld(sample);
  assert.equal(world.edges.length, 2); // elevator filtered out
  assert.equal(world.edges[0].width, ROAD_KINDS.primary.width);
  assert.equal(world.nodes.length, 3); // (50,0) and (50.1,0.1) welded within 0.5m
  assert.equal(world.onRoad(25, 0), true);
  assert.equal(world.onRoad(25, 25), false);

  const nearBuildings = world.grid.near(25, 25, 10);
  assert.equal(nearBuildings.length, 1);
  assert.equal(nearBuildings[0].h, 14);

  const sector = extractCitySector(sample, 0, 0, 100);
  assert.equal(sector.buildings.length, 1);
  assert.equal(sector.trees?.length, 1);
});
