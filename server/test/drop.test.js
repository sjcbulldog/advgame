import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EMPTY, BLOCK_DEF } from '@adv/protocol';
import { ObjectStore } from '../dist/objects.js';
import { dropPosition } from '../dist/drop.js';

const state = { x: 0.5, y: 5, z: 0.5, heading: 0, walking: false };
const solid = type => type !== EMPTY && type !== 5;
const flat = p => p.y < 5 ? 2 : EMPTY;

test('drop location favors forward ground, stays outside pickup range, and avoids walls and water', () => {
  assert.deepEqual(dropPosition(state, flat, solid), { x: 0, y: 5, z: -3 });
  const sideways = dropPosition({ ...state, heading: Math.PI / 2 }, flat, solid);
  assert.deepEqual(sideways, { x: -3, y: 5, z: 0 });
  const wall = p => p.z === -1 && p.y >= 5 ? 2 : flat(p);
  const around = dropPosition(state, wall, solid);
  assert.ok(around);
  assert.ok(around.z >= 0, 'must not drop through a wall');
  assert.equal(dropPosition(state, () => 2, solid), undefined);
  assert.equal(dropPosition(state, p => p.y < 5 ? 5 : EMPTY, solid), undefined);
});

test('dropping transfers exactly one owned item, clears its held state, persists and allows pickup', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-drop-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, 'objects.json'), JSON.stringify({
    nextId: 4, objects: [
      { id: 1, name: 'hammer', userId: '1' },
      { id: 2, name: 'hammer', userId: '1' },
      { id: 3, name: '', block: 1, userId: '2' }
    ]
  }));
  const objects = await ObjectStore.open(directory, ['hammer'], ['hammer']);
  const at = dropPosition(state, flat, solid);
  objects.setHeld('1', 1);
  const revision = objects.revision;
  assert.equal(objects.drop('1', 3, at), false);
  assert.equal(objects.drop('1', 999, at), false);
  assert.equal(objects.revision, revision);
  assert.equal(objects.drop('1', 1, at), true);
  assert.equal(objects.drop('1', 1, at), false);
  assert.equal(objects.heldBy('1'), 0);
  assert.deepEqual(objects.inventory('1'), [{ id: 2, def: 0 }]);
  assert.deepEqual(objects.near({ x: 0, y: 0, z: 0 }, 2), [{ id: 1, def: 0, ...at }]);
  assert.equal(objects.attract('1', state, 0), false);
  assert.equal(objects.attract('1', state, 10000), false);
  await objects.save();
  const restored = await ObjectStore.open(directory, ['hammer'], ['hammer']);
  assert.deepEqual(restored.near({ x: 0, y: 0, z: 0 }, 2), objects.near({ x: 0, y: 0, z: 0 }, 2));
  assert.equal(restored.pickup('2', { ...state, x: at.x + 0.5, y: at.y, z: at.z + 0.5 }), true);
  assert.equal(restored.inventory('2').length, 2);
  assert.equal(restored.drop('2', 3, at), true);
  assert.ok(restored.near({ x: 0, y: 0, z: 0 }, 2).some(item => item.def === (BLOCK_DEF | 1)));
});
