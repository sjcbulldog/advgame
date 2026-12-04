import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { EMPTY } from '@adv/protocol';
import { loadTextures } from '../dist/resources.js';
import { initializeCaves, initializeQuestFeatures, initializeTowns, initializeTorchStock, loadQuests, restoreNpcInitialStock, restoreNpcPrices, restoreQuestWorld } from '../dist/quests.js';
import { setBuildings, WorldStore } from '../dist/world.js';
import { ObjectStore } from '../dist/objects.js';

test('real quest creates every building and connected roads on a common level, once', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-world-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'world.gz');
  const resources = await loadTextures();
  setBuildings(resources.buildings);
  t.after(() => setBuildings([]));
  const quests = resources.quests.filter(entry => entry.name === 'Collinsville');
  const quest = quests[0];
  assert.equal(quest.name, 'Collinsville');
  assert.equal(quest.buildings.length, 4);
  assert.ok(quest.buildings.some(building => building.name === 'Weapons Shop'));

  const world = new WorldStore(42);
  const [town] = initializeTowns(world, quests);
  const { x, z, level } = town;
  const at = (dx, dy, dz) => world.getBlock({ x: x + dx, y: level + dy, z: z + dz });
  let bx = 2;
  for (const { def } of quest.buildings) {
    const doorX = bx + (def.width >> 1);
    for (let dz = 2; dz <= 4; dz++) assert.equal(at(doorX, 0, dz), 2);
    for (let dz = 5; dz <= 7; dz++) assert.equal(at(doorX, 0, dz), 1);
    assert.equal(at(doorX, 1, 8), 12);
    assert.equal(at(doorX, 2, 8), 13);
    assert.equal(at(bx + 1, 0, 9), def.floor);
    assert.equal(at(bx + 1, 1, 9), EMPTY);
    bx += def.width + 4;
  }
  for (let dx = 1; dx < bx - 2; dx++) assert.equal(at(dx, 0, 3), 2);
  const width = bx - 1;
  const length = Math.max(...quest.buildings.map(building => building.def.length)) + 10;
  for (let dz = 0; dz < length; dz++) for (let dx = 0; dx < width; dx++) {
    assert.notEqual(at(dx, 0, dz), EMPTY, `missing ground at ${dx},${dz}`);
    if (dz < 8) assert.equal(at(dx, 1, dz), EMPTY, `blocked road at ${dx},${dz}`);
  }
  assert.deepEqual(world.signs.map(sign => sign.text), quest.buildings.map(building => building.name));
  bx = 2;
  for (const [i, { def }] of quest.buildings.entries()) {
    const sign = world.signs[i];
    assert.deepEqual([sign.x, sign.y, sign.z, sign.face, sign.width, sign.height], [x + bx + (def.width >> 1) + 1, level + 3, z + 7, 2, 3, 1]);
    bx += def.width + 4;
  }
  world.setBlock({ x: x + 1, y: level, z: z + 3 }, 28);
  await world.save(filename);
  const saved = await readFile(filename);
  const restored = await WorldStore.load(filename, 123);
  assert.deepEqual(initializeTowns(restored, quests), []);
  assert.equal(restored.getBlock({ x: x + 1, y: level, z: z + 3 }), 28);
  await assert.rejects(() => restored.save(path.join(filename, 'cannot-write.gz')));
  assert.deepEqual(await readFile(filename), saved);
});

test('town placement avoids generated columns at any altitude', async t => {
  const resources = await loadTextures();
  setBuildings(resources.buildings);
  t.after(() => setBuildings([]));
  const quests = resources.quests.filter(entry => entry.name === 'Collinsville');
  const first = initializeTowns(new WorldStore(42), quests)[0];
  const world = new WorldStore(42);
  const occupied = { x: Math.floor(first.x / 16), y: -20, z: Math.floor(first.z / 16) };
  const region = world.getRegion(occupied);
  region.blocks[0] = 28;
  const next = initializeTowns(world, quests)[0];
  assert.notDeepEqual([next.x, next.z], [first.x, first.z]);
  assert.equal(world.getRegion(occupied).blocks[0], 28);
});

test('free torches migrate into existing shop stock once without replacing gifts or restocking on restart', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-torch-stock-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const resources = await loadTextures();
  const torch = resources.objects.findIndex(object => object.type === 'torch');
  const objects = await ObjectStore.open(directory, resources.objects.map(object => object.name), resources.objects.map(object => object.type));
  const world = new WorldStore(42);
  setBuildings([]);
  initializeTowns(world, resources.quests, objects);
  const home = world.npcHomes.find(home => home.stock?.some(item => item.object === torch));
  const count = home.stock.length;
  assert.equal(initializeTorchStock(world, resources.quests, objects, torch), true);
  assert.equal(home.stock.length, count);
  home.stock = [];
  assert.equal(initializeTorchStock(world, resources.quests, objects, torch), false);
  assert.equal(home.stock.length, 0);

  const old = new WorldStore(42);
  initializeTowns(old, resources.quests, objects);
  const shop = old.npcHomes.find(home => home.stock?.some(item => item.object === torch));
  shop.stock = undefined;
  shop.initialStock = undefined;
  shop.gives = { object: 0, label: 'Original gift', questRef: 'original-gift' };
  objects.createItem(0, { userId: 'alice' });
  const giftId = objects.inventory('alice')[0].id;
  const homeId = old.npcHomes.indexOf(shop) + 1;
  objects.giveNpc('alice', giftId, homeId, [1]);
  assert.equal(initializeTorchStock(old, resources.quests, objects, torch), true);
  assert.equal(shop.gives, undefined);
  assert.equal(shop.stock[0].questRef, 'original-gift');
  assert.equal(shop.stock.filter(item => item.object === torch).length, count);
  assert.ok(shop.stock.every(item => item.id !== 2), 'preserves existing NPC gift slot');
  assert.equal(shop.initialStock.length, count + 1);
  shop.stock = shop.stock.filter(item => item.object !== torch);
  const filename = path.join(directory, 'world.gz');
  await old.save(filename);
  const resumed = await WorldStore.load(filename, 0);
  assert.equal(initializeTorchStock(resumed, resources.quests, objects, torch), false);
  assert.equal(resumed.npcHomes[homeId - 1].stock.length, 1);
  await objects.save();
});

test('quest files resolve relative to the manifest and preserve init order', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-files-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const def = { id: 1, type: 'house', name: 'House', width: 3, length: 3, height: 2, sides: 6, floor: 6, roof: 6 };
  const blocks = new Map([['stone', 2], ['dirt', 1]]);
  const entry = name => ({ type: 'town', name, road: ['stone', 'dirt'], buildings: [{ id: 1, name: 'House' }] });
  await writeFile(path.join(directory, 'a.json'), JSON.stringify({ init: [entry('first'), entry('second')] }));
  await writeFile(path.join(directory, 'b.json'), JSON.stringify({ init: [{ ...entry('third'), road: undefined, roads: ['dirt'] }] }));
  const quests = await loadQuests(directory, ['a.json', 'b.json'], [def], blocks);
  assert.deepEqual(quests.map(quest => quest.name), ['first', 'second', 'third']);
  const world = new WorldStore(42);
  setBuildings([]);
  const towns = initializeTowns(world, quests);
  assert.deepEqual(towns.map(town => town.name), ['first', 'second', 'third']);
  assert.equal(world.getBlock({ x: towns[2].x + 3, y: towns[2].level, z: towns[2].z + 6 }), 1);
  assert.equal(new Set(quests.map(quest => quest.key)).size, 3);
  await assert.rejects(() => loadQuests(directory, ['a.json', 'a.json'], [def], blocks), /Duplicate quest/);
  await writeFile(path.join(directory, 'a.json'), JSON.stringify({ init: [{ ...entry('bad'), buildings: [{ id: 999, name: 'bad' }] }] }));
  await assert.rejects(() => loadQuests(directory, ['a.json'], [def], blocks), /Unknown building/);
  await writeFile(path.join(directory, 'a.json'), JSON.stringify({ init: [{ ...entry('bad'), road: ['water'] }] }));
  await assert.rejects(() => loadQuests(directory, ['a.json'], [def], blocks), /road material/);
  await writeFile(path.join(directory, 'a.json'), JSON.stringify({ init: [{ type: 'castle' }] }));
  await assert.rejects(() => loadQuests(directory, ['a.json'], [def], blocks), /Unsupported quest init/);
});

test('quest IDs and predecessor references are validated across files', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-prerequisites-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const write = (file, quest) => writeFile(path.join(directory, file), JSON.stringify({ init: [], ...quest }));
  const load = async () => {
    const definitions = [];
    await loadQuests(directory, ['b.json', 'a.json'], [], new Map(), [], definitions);
    return definitions;
  };
  await write('a.json', { id: 'first' });
  await write('b.json', { id: 'second', predecessors: ['first'] });
  const definitions = await load();
  assert.deepEqual(definitions.map(q => [q.id, q.predecessors]), [['second', ['first']], ['first', undefined]]);
  await write('b.json', { id: 'first' });
  await assert.rejects(load, /Duplicate quest id/);
  await write('b.json', { id: 'second', predecessors: ['missing'] });
  await assert.rejects(load, /Unknown quest predecessor/);
  await write('b.json', { id: 'second', predecessors: ['first', 'first'] });
  await assert.rejects(load, /Invalid predecessors/);
  await write('b.json', { id: 'second', predecessors: ['second'] });
  await assert.rejects(load, /Cyclic quest predecessors/);
  await write('b.json', { id: 'second', predecessors: ['first'] });
  await write('a.json', { id: 'first', predecessors: ['second'] });
  await assert.rejects(load, /Cyclic quest predecessors/);
  await write('a.json', { id: '' });
  await assert.rejects(load, /Invalid id/);
});

test('placement constraints resolve forward town/cave qindices locally and reject invalid anchors or cycles', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-constraint-schema-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const def = { id: 1, type: 'house', name: 'Hut', width: 3, length: 3, height: 2, sides: 6, floor: 6, roof: 6 };
  const town = { type: 'town', name: 'Town', qindex: 7, road: ['stone'],
    buildings: [{ id: 1, qindex: 21, contains: { object: 0, qindex: 22 } }] };
  const cave = { type: 'cave', name: 'Cave', size: 'small', qindex: 19 };
  const constraint = { anchor: 19, operator: 'lt', distance: 80.5 };
  const write = (file, init) => writeFile(path.join(directory, file), JSON.stringify({ init }));
  const load = (files = ['a.json'], caves = []) =>
    loadQuests(directory, files, [def], new Map([['stone', 2]]), ['Sword'], [], caves);
  await write('a.json', [{ ...town, constraint }, cave]);
  await write('b.json', [{ ...town, constraint }, cave]);
  const caves = [];
  const towns = await load(['a.json', 'b.json'], caves);
  assert.equal(towns[0].constraint.anchor, caves[0].key);
  assert.equal(towns[1].constraint.anchor, caves[1].key);
  assert.notEqual(towns[0].constraint.anchor, towns[1].constraint.anchor);
  assert.equal(towns[0].constraint.distance, 80.5);
  assert.notEqual(caves[0].key, JSON.stringify(['a.json', 19]), 'qindex is not the init array index');
  for (const invalid of [null, [], 'invalid', {}, { ...constraint, anchor: '19' }, { ...constraint, anchor: -1 },
    { ...constraint, anchor: 1.5 }, { ...constraint, anchor: 4294967296 },
    { ...constraint, operator: 'le' }, { ...constraint, distance: -1 }, { ...constraint, distance: '80' },
    { ...constraint, distance: Infinity }, ...[99, 21, 22].map(anchor => ({ ...constraint, anchor }))]) {
    await write('a.json', [{ ...town, constraint: invalid }, cave]);
    await assert.rejects(load, /constraint/i, JSON.stringify(invalid));
  }
  await write('a.json', [{ ...town, constraint: { ...constraint, anchor: 7 } }, cave]);
  await assert.rejects(load, /Cyclic placement/);
  await write('a.json', [{ ...town, constraint }, { ...cave, constraint: { ...constraint, anchor: 7 } }]);
  await assert.rejects(load, /Cyclic placement/);
  await write('a.json', [{ ...town, constraint }]);
  await assert.rejects(() => load(['a.json', 'b.json']), /anchor must name a town or cave/);
});

test('forward cross-type constraints generate anchors first and preserve saved locations after edits', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-constraint-order-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const def = { id: 1, type: 'house', name: 'Hut', width: 3, length: 3, height: 2, sides: 6, floor: 6, roof: 6 };
  const town = { type: 'town', name: 'Dependent', qindex: 7, road: ['stone'], buildings: [{ id: 1 }],
    constraint: { anchor: 19, operator: 'gt', distance: 120 } };
  await writeFile(path.join(directory, 'a.json'), JSON.stringify({ init: [town,
    { type: 'cave', name: 'Cave', size: 'small', qindex: 19, constraint: { anchor: 33, operator: 'lt', distance: 240 } },
    { ...town, name: 'Anchor', qindex: 33, constraint: { anchor: 'spawn', operator: 'lt', distance: 80 } }
  ] }));
  const caves = [];
  const towns = await loadQuests(directory, ['a.json'], [def], new Map([['stone', 2]]), [], [], caves);
  const objects = await ObjectStore.open(directory, []);
  setBuildings([]);
  const world = new WorldStore(42);
  const created = initializeQuestFeatures(world, towns, caves, objects);
  assert.deepEqual(created.towns.map(town => town.name), ['Anchor', 'Dependent']);
  assert.equal(created.caves.length, 1);
  const center = town => ({ x: town.x + town.width / 2, z: town.z + town.length / 2 });
  const anchor = world.getTown(towns[1].key), dependent = world.getTown(towns[0].key), cave = world.getCave(caves[0].key);
  const entrance = { x: cave.x + 0.5, z: cave.z + 0.5 };
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  assert.ok(distance(center(anchor), { x: 0.5, z: 0.5 }) < 80);
  assert.ok(distance(center(anchor), entrance) < 240);
  assert.ok(distance(center(dependent), entrance) > 120);
  const edited = { x: dependent.x + 1, y: dependent.level, z: dependent.z + 3 };
  world.setBlock(edited, 28);
  const filename = path.join(directory, 'world.gz');
  await world.save(filename);
  const resumed = await WorldStore.load(filename, 0);
  for (const feature of [...towns, ...caves]) feature.constraint = { anchor: 'spawn', operator: 'lt', distance: 0 };
  assert.deepEqual(initializeQuestFeatures(resumed, towns, caves, objects), { towns: [], caves: [] });
  assert.deepEqual(resumed.getTown(towns[1].key), anchor);
  assert.deepEqual(resumed.getTown(towns[0].key), dependent);
  assert.deepEqual(resumed.getCave(caves[0].key), cave);
  assert.equal(resumed.getLoadedBlock(edited), 28);
});

test('town constraints use strict horizontal distances and never generate an unsuitable site', () => {
  setBuildings([]);
  const def = { id: 1, type: 'house', name: 'Hut', width: 3, length: 3, height: 2, sides: 6, floor: 6, roof: 6 };
  const town = { key: 'town', name: 'Town', roads: [2], buildings: [{ name: 'Hut', def }] };
  const original = new WorldStore(42);
  initializeTowns(original, [town]);
  const site = original.getTown(town.key);
  for (const operator of ['lt', 'gt']) {
    const world = new WorldStore(42);
    world.addTown({ ...site, key: 'anchor', x: site.x - 3, z: site.z - 4, level: 900000 });
    world.hasGeneratedColumns = (x, z) => x !== site.x || z !== site.z;
    const constrained = { ...town, constraint: { anchor: 'anchor', operator, distance: 5 } };
    assert.throws(() => initializeTowns(world, [constrained]), /satisfying its placement constraint/);
    assert.equal(world.size, 0);
    assert.equal(world.hasQuestInit(town.key), false);
    assert.equal(world.getTown(town.key), undefined);
    constrained.constraint.distance += operator === 'lt' ? 0.01 : -0.01;
    initializeTowns(world, [constrained]);
    assert.deepEqual(world.getTown(town.key), site);
  }
  for (const constraint of [{ anchor: 'spawn', operator: 'lt', distance: 0 },
    { anchor: 'spawn', operator: 'gt', distance: Number.MAX_VALUE }]) {
    const world = new WorldStore(42);
    assert.throws(() => initializeTowns(world, [{ ...town, constraint }]), /placement constraint/);
    assert.equal(world.size, 0);
  }
});

test('a building that contains an object gives it to its NPC, or floats it when there is none', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-contains-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const shop = { id: 2, type: 'house', name: 'Shop', width: 7, length: 7, height: 3, sides: 6, floor: 6, roof: 6, npc: 'shopkeeper' };
  const hut = { id: 1, type: 'house', name: 'Hut', width: 3, length: 3, height: 2, sides: 6, floor: 6, roof: 6 };
  const blocks = new Map([['stone', 2], ['dirt', 1]]);
  const write = buildings => writeFile(path.join(directory, 'a.json'), JSON.stringify({ init: [{ type: 'town', name: 'T', road: ['stone', 'dirt'], buildings }] }));
  await write([{ id: 2, name: 'Shop', contains: { object: 'Sword', name: 'Sir Lancelot Sword' } }, { id: 1, name: 'Hut', contains: { object: 0 } }]);
  const quests = await loadQuests(directory, ['a.json'], [shop, hut], blocks, ['Sword']);
  const created = [];
  const world = new WorldStore(42);
  setBuildings([]);
  initializeTowns(world, quests, { createItem: (...args) => { created.push(args); return true; } });
  assert.deepEqual(world.npcHomes.map(home => home.gives), [{ object: 0, label: 'Sir Lancelot Sword' }]);
  assert.equal(created.length, 1);
  assert.equal(created[0][0], 0);
  assert.equal(created[0][2], undefined);
  await write([{ id: 1, name: 'Hut', contains: { object: 5 } }]);
  await assert.rejects(() => loadQuests(directory, ['a.json'], [shop, hut], blocks, ['Sword']), /Unknown object .* contained in building "Hut" in town "T"/);
});

test('priced NPC stock accepts multiple items and restores unambiguous prices in old saves', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-prices-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const def = { id: 2, type: 'house', name: 'Shop', width: 7, length: 7, height: 3, sides: 6, floor: 6, roof: 6, npc: 'shopkeeper' };
  const write = contains => writeFile(path.join(directory, 'shop.json'), JSON.stringify({ init: [{ type: 'town', name: 'T',
    road: ['stone'], buildings: [{ id: 2, contains }] }] }));
  await write([{ object: 0, name: 'Gift' }, { object: 0, name: 'Sword', cost: 5 }]);
  const quests = await loadQuests(directory, ['shop.json'], [def], new Map([['stone', 2]]), ['Sword']);
  const world = new WorldStore(42);
  setBuildings([]);
  initializeTowns(world, quests);
  assert.deepEqual(world.npcHomes[0].stock.map(item => [item.id, item.cost ?? 0]), [[1, 0], [2, 5]]);
  const old = new WorldStore(42);
  old.addNpcHome({ entity: 'shopkeeper', y: 1, minX: 0, maxX: 2, minZ: 0, maxZ: 2, spawnX: 1, spawnZ: 1,
    gives: { object: 0, label: 'Sword' } });
  assert.equal(restoreNpcPrices(old, quests), true);
  assert.equal(old.npcHomes[0].gives.cost, 5);
  assert.equal(restoreNpcPrices(old, quests), false);
  await write({ object: 0, cost: -1 });
  await assert.rejects(() => loadQuests(directory, ['shop.json'], [def], new Map([['stone', 2]]), ['Sword']), /cost/);
  await write([null]);
  await assert.rejects(() => loadQuests(directory, ['shop.json'], [def], new Map([['stone', 2]]), ['Sword']), /contains/);
});

test('towns with more than 8 buildings are laid out as a square grid', () => {
  const def = { id: 1, type: 'house', name: 'House', width: 3, length: 3, height: 2, sides: 6, floor: 6, roof: 6 };
  const town = count => ({ key: `grid${count}`, name: 'Grid', roads: [2, 1],
    buildings: Array.from({ length: count }, () => ({ name: 'House', def })) });
  const world = new WorldStore(42);
  const [nine] = initializeTowns(world, [town(9)]);
  const columnX = [2, 16, 23];
  const door = (col, row) => world.getBlock({ x: nine.x + columnX[col] + 1, y: nine.level + 1, z: nine.z + row * 13 + 8 });
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) assert.equal(door(col, row), 12, `door ${col},${row}`);
  // The cross road runs at right angles to the row roads, through the gap in the middle column.
  for (let dx = 9; dx <= 11; dx++) for (let dz = 2; dz <= 2 * 13 + 4; dz++) {
    assert.equal(world.getBlock({ x: nine.x + dx, y: nine.level, z: nine.z + dz }), 2, `cross road ${dx},${dz}`);
  }
  // A town of exactly 8 stays in one row.
  const line = new WorldStore(42);
  const [eight] = initializeTowns(line, [town(8)]);
  assert.equal(line.getBlock({ x: eight.x + 2 + 7 * 7 + 1, y: eight.level + 1, z: eight.z + 8 }), 12);
});

test('legacy saves without quest metadata remain readable', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-legacy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'world.gz');
  await writeFile(filename, gzipSync(JSON.stringify({ version: 1, generator: 1, seed: 42, regions: [] })));
  assert.equal((await WorldStore.load(filename, 0)).size, 0);
});

test('quest steps resolve qindices and reject unknown or duplicate targets', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-steps-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const def = { id: 2, type: 'house', name: 'Shop', width: 7, length: 7, height: 3, sides: 6, floor: 6, roof: 6, npc: 'shopkeeper' };
  const entry = { type: 'town', name: 'Town', qindex: 0, road: ['stone'], buildings: [
    { id: 2, qindex: 2, contains: { object: 0, name: 'Special sword', qindex: 1 } }
  ] };
  const write = (init, steps) => writeFile(path.join(directory, 'a.json'), JSON.stringify({ Name: 'Quest', init, steps }));
  const load = async () => {
    const definitions = [];
    const towns = await loadQuests(directory, ['a.json'], [def], new Map([['stone', 2]]), ['Sword'], definitions);
    return { towns, definitions };
  };
  await write([entry], [{ type: 'find', target: 0, text: 'Find it' }, { type: 'get-object', object: 1, text: 'Take it' },
    { type: 'give-object', building: 2, object: 1 }]);
  const { towns, definitions } = await load();
  assert.equal(definitions[0].name, 'Quest');
  assert.equal(definitions[0].steps[0].target, towns[0].key);
  assert.equal(definitions[0].steps[1].target, towns[0].buildings[0].contains.questRef);
  assert.equal(definitions[0].steps[2].target, towns[0].buildings[0].questRef);
  assert.equal(definitions[0].steps[2].object, towns[0].buildings[0].contains.questRef);
  await write([entry], [{ type: 'get-object', object: 0 }]);
  await assert.rejects(load, /Unknown get-object target/);
  await write([entry], [{ type: 'give-object', building: 2, object: 0 }]);
  await assert.rejects(load, /Unknown give-object object/);
  await write([entry], [{ type: 'give-object', building: 0, object: 1 }]);
  await assert.rejects(load, /Unknown give-object target/);
  await write([entry], [{ type: 'find', qindex: 0 }]);
  await assert.rejects(load, /Quest steps must use/);
  const noNpc = { ...def, npc: undefined };
  await write([entry], [{ type: 'give-object', building: 2, object: 1 }]);
  await assert.rejects(() => loadQuests(directory, ['a.json'], [noNpc], new Map([['stone', 2]]), ['Sword']), /has no NPC/);
  await write([{ ...entry, qindex: 1 }], []);
  await assert.rejects(load, /Duplicate qindex/);
  await write([entry], [{ type: 'unknown', qindex: 1 }]);
  await assert.rejects(load, /Unknown quest step type/);
});

test('older towns and named NPC quest items migrate without regenerating the world', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-migrate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const def = { id: 2, type: 'house', name: 'Shop', width: 7, length: 7, height: 3, sides: 6, floor: 6, roof: 6, npc: 'shopkeeper' };
  await writeFile(path.join(directory, 'a.json'), JSON.stringify({ Name: 'Quest', init: [{
    type: 'town', name: 'Town', qindex: 0, road: ['stone'], buildings: [
      { id: 2, name: 'Shop', contains: { object: 0, name: 'Quest sword', qindex: 1 } }, { id: 2, name: 'Other shop', qindex: 2 }
    ]
  }], steps: [{ type: 'find', target: 0 }, { type: 'get-object', object: 1 }, { type: 'give-object', building: 2, object: 1 }] }));
  const towns = await loadQuests(directory, ['a.json'], [def], new Map([['stone', 2]]), ['Sword']);
  const objects = await ObjectStore.open(directory, ['Sword']);
  const world = new WorldStore(42);
  setBuildings([]);
  initializeTowns(world, towns, objects);
  const filename = path.join(directory, 'world.gz');
  await world.save(filename);
  const raw = JSON.parse((await import('node:zlib')).gunzipSync(await readFile(filename)));
  delete raw.towns;
  delete raw.npcs[0].gives.questRef;
  delete raw.npcs[1].questRef;
  delete raw.npcs[0].initialStock;
  delete raw.npcs[1].initialStock;
  await writeFile(filename, gzipSync(JSON.stringify(raw)));
  const old = await WorldStore.load(filename, 0);
  const before = old.size;
  const restored = restoreQuestWorld(old, towns, objects);
  assert.equal(restored.worldChanged, true);
  assert.equal(old.getTown(towns[0].key).x, world.getTown(towns[0].key).x);
  assert.equal(old.npcHomes[0].gives.questRef, towns[0].buildings[0].contains.questRef);
  assert.equal(old.npcHomes[1].questRef, towns[0].buildings[1].questRef);
  assert.equal(old.size, before);
  assert.equal(restoreNpcInitialStock(old, towns), true);
  assert.deepEqual(old.npcHomes[0].initialStock, [{ id: 1, ...towns[0].buildings[0].contains }]);
  assert.deepEqual(old.npcHomes[1].initialStock, []);
  assert.equal(restoreNpcInitialStock(old, towns), false);
  await old.save(filename);
  const reopened = await WorldStore.load(filename, 0);
  assert.deepEqual(reopened.npcHomes[0].initialStock, old.npcHomes[0].initialStock);
  delete reopened.npcHomes[0].initialStock;
  reopened.addNpcHome({ ...reopened.npcHomes[0] });
  assert.equal(restoreNpcInitialStock(reopened, towns), false);
  assert.equal(reopened.npcHomes[0].initialStock, undefined);
  assert.equal(reopened.npcHomes[2].initialStock, undefined);
});
