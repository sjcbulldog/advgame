import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { EMPTY } from '@adv/protocol';
import { loadTextures } from '../dist/resources.js';
import { initializeTowns, loadQuests } from '../dist/quests.js';
import { setBuildings, WorldStore } from '../dist/world.js';

test('real quest creates every building and connected roads on a common level, once', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-world-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'world.gz');
  const resources = await loadTextures();
  setBuildings(resources.buildings);
  t.after(() => setBuildings([]));
  const quests = resources.quests.filter(entry => entry.name === 'XeroVille');
  const quest = quests[0];
  assert.equal(quest.name, 'XeroVille');
  assert.equal(quest.buildings.length, 6);
  assert.equal(quest.buildings.filter(building => building.name === "Bill's House").length, 2);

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
  const quests = resources.quests.filter(entry => entry.name === 'XeroVille');
  const first = initializeTowns(new WorldStore(42), quests)[0];
  const world = new WorldStore(42);
  const occupied = { x: Math.floor(first.x / 16), y: -20, z: Math.floor(first.z / 16) };
  const region = world.getRegion(occupied);
  region.blocks[0] = 28;
  const next = initializeTowns(world, quests)[0];
  assert.notDeepEqual([next.x, next.z], [first.x, first.z]);
  assert.equal(world.getRegion(occupied).blocks[0], 28);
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
