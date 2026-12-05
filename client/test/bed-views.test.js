import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { BedViews, layoutBeds } from '../dist/bed-views.js';
import { bedType, EMPTY } from '@adv/world';

// A bed whose foot is at (x, z) with its head one step along the axis.
const bed = (x, z, axis = 0, headPositive = true) => {
  const step = headPositive ? 1 : -1;
  return [{ x, y: 5, z, type: bedType(false, axis, headPositive) },
    { x: x + (axis === 0 ? step : 0), y: 5, z: z + (axis === 1 ? step : 0), type: bedType(true, axis, headPositive) }];
};
const sorted = layouts => layouts.map(({ x, z, length, width }) => `${x},${z}:${length}x${width}`).sort();

test('beds that fill a rectangle side by side or end to end are drawn as one bed', () => {
  assert.deepEqual(sorted(layoutBeds([...bed(0, 0), ...bed(0, 1)])), ['0,0:2x2']);
  assert.deepEqual(sorted(layoutBeds([...bed(0, 0), ...bed(2, 0)])), ['0,0:4x1']);
  assert.deepEqual(sorted(layoutBeds([...bed(0, 0, 1, false), ...bed(1, 0, 1, false), ...bed(2, 0, 1, false)])), ['0,-1:2x3']);
  assert.deepEqual(layoutBeds(bed(0, 0, 1, false)), [{ x: 0, y: 5, z: -1, axis: 1, headPositive: false, length: 2, width: 1 }]);
});

test('beds that are not a filled rectangle, or face different ways, stay separate', () => {
  // An L shape of three beds.
  assert.deepEqual(sorted(layoutBeds([...bed(0, 0), ...bed(0, 1), ...bed(2, 0)])), ['0,0:2x1', '0,1:2x1', '2,0:2x1']);
  // Side by side but offset by one cell.
  assert.deepEqual(sorted(layoutBeds([...bed(0, 0), ...bed(1, 1)])), ['0,0:2x1', '1,1:2x1']);
  // Side by side with the heads at opposite ends.
  assert.deepEqual(sorted(layoutBeds([...bed(0, 0), ...bed(1, 1, 0, false)])), ['0,0:2x1', '0,1:2x1']);
  // Half a bed whose other half is not loaded is drawn alone.
  assert.deepEqual(sorted(layoutBeds([bed(0, 0)[0]])), ['0,0:1x1']);
});

test('bed views follow region updates and unloads', () => {
  const scene = new THREE.Scene(), size = 4;
  const views = new BedViews(scene);
  const blocks = new Uint16Array(size ** 3).fill(EMPTY);
  for (const cell of [...bed(0, 0), ...bed(0, 1)]) blocks[cell.x + size * (1 + size * cell.z)] = cell.type;
  views.setRegion('a', { x: 0, y: 0, z: 0, blocks }, size);
  views.update();
  assert.equal(views.count, 1);
  blocks[0 + size * (1 + size * 1)] = EMPTY;
  blocks[1 + size * (1 + size * 1)] = EMPTY;
  views.setRegion('a', { x: 0, y: 0, z: 0, blocks }, size);
  views.update();
  assert.equal(views.count, 1);
  views.removeRegion('a');
  views.update();
  assert.equal(views.count, 0);
});
