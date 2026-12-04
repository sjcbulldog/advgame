import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EMPTY, BLOCK_DEF, emptyEquipment } from '@adv/protocol';
import { ObjectStore } from '../dist/objects.js';
import { dropPosition } from '../dist/drop.js';
import { WorldStore } from '../dist/world.js';
import { dropNpcItems, restoreNpcStock } from '../dist/combat-inventory.js';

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

test('equipment preserves legacy hands, swaps and unequips, and clears on every ownership transfer', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-equipment-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, 'objects.json'), JSON.stringify({ nextId: 7, held: { '1': 1 }, objects: [
    ...[1, 2, 3, 4, 5].map(id => ({ id, name: 'hammer', userId: '1' })),
    { id: 6, name: 'hammer', userId: '2' }
  ] }));
  const objects = await ObjectStore.open(directory, ['hammer']);
  assert.equal(objects.equipment('1').hands, 1);
  assert.equal(objects.setEquipped('1', 'head', 6), false);
  assert.equal(objects.setEquipped('1', 'head', 2), true);
  objects.setEquipped('1', 'head', 3);
  assert.equal(objects.inventory('1').length, 5, 'swaps retain ownership of the previous item');
  assert.equal(objects.equipment('1').head, 3);
  objects.setEquipped('1', 'torso', 4);
  objects.setEquipped('1', 'feet', 5);
  await objects.save();
  const restored = await ObjectStore.open(directory, ['hammer']);
  assert.deepEqual(restored.equipment('1'), { head: 3, hands: 1, torso: 4, trunk: 0, feet: 5 });
  assert.equal(restored.drop('1', 3, { x: 0, y: 5, z: 0 }), true);
  assert.equal(restored.equipment('1').head, 0);
  assert.ok(restored.giveNpc('1', 4, 1, []));
  assert.equal(restored.equipment('1').torso, 0);
  assert.ok(restored.consume('1', 5));
  assert.equal(restored.equipment('1').feet, 0);
  restored.setEquipped('1', 'trunk', 2);
  restored.setEquipped('1', 'trunk', 0);
  assert.equal(restored.equipment('1').trunk, 0);
  restored.setEquipped('1', 'trunk', 2);
  restored.validateEquipment(() => 'hands');
  assert.equal(restored.equipment('1').trunk, 0, 'catalog changes return incompatible equipment to inventory');
  restored.setEquipped('1', 'head', 2);
  assert.equal(restored.dropPlayerInventory('1', { x: 0, y: 5, z: 0 }), 2);
  assert.deepEqual(restored.equipment('1'), emptyEquipment());
  assert.deepEqual(restored.equipment('2'), emptyEquipment());
  await restored.save();
  assert.deepEqual((await ObjectStore.open(directory, ['hammer'])).equipment('1'), emptyEquipment());
});

test('death inventory transfers retain IDs, blocks, labels and quest references across restart', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-death-drops-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, 'objects.json'), JSON.stringify({ nextId: 5, objects: [
    { id: 1, name: 'hammer', userId: '1', label: 'Quest hammer', questRef: 'quest-1' },
    { id: 2, name: '', block: 1, userId: '1' },
    { id: 3, name: 'hammer', userId: '2' },
    { id: 4, name: 'hammer', npcHome: 1, npcSlot: 2, label: 'Gift', questRef: 'quest-2' }
  ] }));
  const objects = await ObjectStore.open(directory, ['hammer']);
  const world = new WorldStore(42);
  const home = { entity: 'shopkeeper', y: 1, minX: 0, maxX: 2, minZ: 0, maxZ: 2, spawnX: 1, spawnZ: 1,
    gives: { object: 0, label: 'Stock', questRef: 'quest-3' } };
  world.addNpcHome(home);
  objects.setHeld('1', 1);
  const at = { x: 0, y: 5, z: 0 };
  assert.throws(() => objects.dropPlayerInventory('1', { ...at, x: NaN }));
  assert.equal(objects.inventory('1').length, 2);
  assert.equal(objects.dropPlayerInventory('1', at), 2);
  assert.equal(objects.heldBy('1'), 0);
  assert.throws(() => objects.dropNpcInventory(1, [{ id: 1, object: 99 }], at), /Invalid NPC inventory/);
  assert.equal(objects.npcInventory(1).length, 1);
  assert.equal(home.gives.questRef, 'quest-3');
  assert.equal(dropNpcItems(world, objects, home, at), 2);
  assert.equal(dropNpcItems(world, objects, home, at), 0);
  assert.deepEqual(home.stock, []);
  assert.equal(home.gives, undefined);
  assert.deepEqual(objects.inventory('2'), [{ id: 3, def: 0 }]);
  await objects.save();
  const restored = await ObjectStore.open(directory, ['hammer']);
  assert.deepEqual(restored.near({ x: 0, y: 0, z: 0 }, 1).map(item => [item.id, item.def]),
    [[1, 0], [2, BLOCK_DEF | 1], [4, 0], [5, 0]]);
  assert.deepEqual(restored.labels([1, 4, 5]).map(label => label.text), ['Quest hammer', 'Gift', 'Stock']);
  for (const ref of ['quest-1', 'quest-2', 'quest-3']) assert.deepEqual(restored.questItemLocation(ref), { x: 0.5, z: 0.5 });
});

test('NPC respawn stock does not duplicate quest items in objects or other NPC stock', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-stock-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const objects = await ObjectStore.open(directory, ['hammer']);
  const world = new WorldStore(42);
  const home = { entity: 'shopkeeper', y: 1, minX: 0, maxX: 2, minZ: 0, maxZ: 2, spawnX: 1, spawnZ: 1,
    initialStock: [{ id: 1, object: 0 }, { id: 2, object: 0, questRef: 'carried' },
      { id: 3, object: 0, questRef: 'other-stock' }, { id: 4, object: 0, questRef: 'absent' },
      { id: 5, object: 0, questRef: 'given' }] };
  world.addNpcHome(home);
  world.addNpcHome({ entity: 'shopkeeper', y: 1, minX: 3, maxX: 5, minZ: 0, maxZ: 2, spawnX: 4, spawnZ: 1,
    gives: { object: 0, questRef: 'other-stock' } });
  objects.createItem(0, { userId: '1' }, undefined, 'carried');
  objects.createItem(0, { userId: '1' }, undefined, 'given');
  objects.giveNpc('1', objects.inventory('1')[1].id, 2, [1]);
  assert.equal(restoreNpcStock(world, objects, home), true);
  assert.deepEqual(home.stock.map(item => item.id), [1, 4]);
  assert.equal(restoreNpcStock(world, objects, home), false);
  assert.equal(dropNpcItems(world, objects, home, { x: 1, y: 1, z: 1 }), 2);
  assert.equal(restoreNpcStock(world, objects, home), true);
  assert.deepEqual(home.stock.map(item => item.id), [1]);
});
