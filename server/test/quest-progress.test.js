import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { QuestProgress } from '../dist/quest-progress.js';
import { WorldStore } from '../dist/world.js';
import { ObjectStore } from '../dist/objects.js';
import { Npcs } from '../dist/npcs.js';

test('quest selection, ordered steps, specific item ownership and per-player persistence', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-progress-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const definitions = [
    { key: 'a', name: 'A', steps: [{ type: 'find-town', target: 'town', text: 'Find town' },
      { type: 'get-object', target: 'quest-item', text: 'Get sword' }] },
    { key: 'b', name: 'B', steps: [{ type: 'get-object', target: 'other-item', text: 'Get other' }] }
  ];
  const world = new WorldStore(7);
  world.addTown({ key: 'town', x: 10, z: 20, level: 4, width: 5, length: 5, height: 8 });
  const objects = await ObjectStore.open(dir, ['sword']);
  const progress = await QuestProgress.open(dir, definitions);
  const pos = (x, y, z) => ({ x, y, z, heading: 0, walking: false });
  objects.createItem(0, { userId: 'alice' }, 'ordinary');
  progress.select('alice', 0);
  progress.update('alice', pos(12, 30, 22), undefined, world, objects);
  assert.equal(progress.snapshot('alice')[0].step, 'Find town');
  progress.update('alice', pos(16, 5, 22), pos(8, 5, 22), world, objects);
  assert.equal(progress.snapshot('alice')[0].step, 'Get sword');
  progress.select('alice', 1);
  assert.deepEqual(progress.snapshot('alice').map(q => q.active), [false, true]);
  progress.select('alice', 0);
  assert.equal(progress.snapshot('alice')[0].step, 'Get sword');
  await progress.save();
  const resumed = await QuestProgress.open(dir, definitions);
  assert.equal(resumed.snapshot('alice')[0].active, true);
  assert.equal(resumed.snapshot('alice')[0].step, 'Get sword');
  progress.update('alice', pos(12, 5, 22), undefined, world, objects);
  assert.equal(progress.snapshot('alice')[0].completed, false);
  objects.createItem(0, { userId: 'bob' }, 'Quest sword', 'quest-item');
  progress.update('alice', pos(12, 5, 22), undefined, world, objects);
  assert.equal(progress.snapshot('alice')[0].completed, false);
  objects.createItem(0, { userId: 'alice' }, 'Quest sword', 'quest-item');
  progress.update('alice', pos(12, 5, 22), undefined, world, objects);
  assert.equal(progress.snapshot('alice')[0].completed, true);
  assert.equal(progress.snapshot('alice')[0].active, false);
  assert.equal(progress.snapshot('bob')[0].completed, false);
  progress.select('alice', 0);
  assert.equal(progress.snapshot('alice')[0].active, false);
  await progress.save();
  await objects.save();
  await world.save(path.join(dir, 'world.gz'));
  const restored = await QuestProgress.open(dir, definitions);
  assert.equal(restored.snapshot('alice')[0].completed, true);
  assert.equal((await ObjectStore.open(dir, ['sword'])).hasQuestItem('alice', 'quest-item'), true);
  assert.equal((await WorldStore.load(path.join(dir, 'world.gz'), 0)).getTown('town').x, 10);
});

test('crossing multiple towns only completes them in step order', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-order-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const world = new WorldStore(1);
  for (const [key, x] of [['first', 10], ['second', 0]]) world.addTown({ key, x, z: 0, level: 0, width: 2, length: 2, height: 4 });
  const progress = await QuestProgress.open(dir, [{ key: 'a', name: 'A', steps: [
    { type: 'find-town', target: 'first', text: 'First' }, { type: 'find-town', target: 'second', text: 'Second' }
  ] }]);
  const pos = x => ({ x, y: 1, z: 1, heading: 0, walking: true });
  progress.select('1', 0);
  progress.update('1', pos(20), pos(-5), world);
  assert.equal(progress.snapshot('1')[0].step, 'Second');
  progress.update('1', pos(-5), pos(20), world);
  assert.equal(progress.snapshot('1')[0].completed, true);
  await progress.save();
});

test('quest item locations follow NPC stock, floating items and their carriers', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-location-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const world = new WorldStore(1);
  world.addNpcHome({ entity: 'shopkeeper', y: 1, minX: 4, maxX: 4, minZ: 5, maxZ: 5, spawnX: 4, spawnZ: 5,
    stock: [{ id: 1, object: 0, questRef: 'item' }] });
  const npcs = new Npcs(world, () => 0);
  assert.deepEqual(npcs.questItemLocation('item'), { x: 4.5, z: 5.5 });
  assert.equal(npcs.questItemLocation('missing'), undefined);
  const objects = await ObjectStore.open(dir, ['sword']);
  objects.createItem(0, { at: { x: -3, y: 1, z: 6 } }, 'Sword', 'item');
  assert.deepEqual(objects.questItemLocation('item'), { x: -2.5, z: 6.5 });
  objects.pickup('bob', { x: -2.5, y: 1, z: 6.5, heading: 0, walking: false });
  assert.deepEqual(objects.questItemLocation('item'), { userId: 'bob' });
  assert.equal(objects.questItemLocation('missing'), undefined);
});

test('giving requires the matching active step, building and specific quest object', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-give-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const progress = await QuestProgress.open(dir, [{ key: 'q', name: 'Q', steps: [
    { type: 'give-object', target: 'building', object: 'item', text: 'Deliver' }
  ] }]);
  progress.give('alice', 'building', 'item');
  progress.select('alice', 0);
  progress.give('alice', 'other', 'item');
  progress.give('alice', 'building', 'other');
  progress.give('alice', 'building', undefined);
  assert.equal(progress.snapshot('alice')[0].completed, false);
  progress.give('alice', 'building', 'item');
  assert.equal(progress.snapshot('alice')[0].completed, true);
  await progress.save();
  assert.equal((await QuestProgress.open(dir, progress.definitions)).snapshot('alice')[0].completed, true);
});

test('NPC gift slots avoid existing stock and refuse gifts when full', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-npc-slots-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const objects = await ObjectStore.open(dir, ['sword']);
  objects.createItem(0, { userId: 'alice' }, 'Sword');
  const id = objects.inventory('alice')[0].id;
  assert.equal(objects.giveNpc('alice', id, 1, Array.from({ length: 64 }, (_, i) => i + 1)), undefined);
  assert.equal(objects.inventory('alice').length, 1);
  assert.ok(objects.giveNpc('alice', id, 1, [1, 3]));
  assert.equal(objects.npcInventory(1)[0].id, 2);
  await objects.save();
  const restored = await ObjectStore.open(dir, ['sword']);
  assert.equal(restored.npcInventory(1)[0].id, 2);
  assert.equal(restored.takeNpc('alice', 1, 2), true);
  assert.equal(restored.inventory('alice')[0].id, id);
});
