import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { EMPTY, encodeNpcs, decodeNpcs, bedType, isBed, isChest, chestType, TORCH_BASE } from '@adv/protocol';
import { Npcs } from '../dist/npcs.js';
import { counterPlan, interiorOf, siteBlock, siteItems, parseBuildings, contentsLayout } from '../dist/buildings.js';
import { WorldStore } from '../dist/world.js';

const COUNTER = 30;
const shop = { id: 2, type: 'house', name: 'Shop', width: 6, length: 6, height: 4, sides: 6, floor: 6, roof: 6, counter: COUNTER, npc: 'shopkeeper' };

test('a counter faces the door with room behind it and a gap at one end', () => {
  for (const windowSide of [0, 1, 2]) {
    const site = { def: shop, x: 0, z: 0, level: 0, windowSide };
    const plan = counterPlan(shop, windowSide);
    const at = (lx, dy, lz) => siteBlock(site, lx, dy, lz);
    for (let lx = 1; lx <= 4; lx++) {
      assert.equal(at(lx, 1, plan.row), lx === plan.gap ? undefined : COUNTER, `counter at ${lx}`);
      assert.equal(at(lx, 2, plan.row), undefined);
      assert.equal(at(lx, 1, plan.row + 1), undefined, 'room behind the counter');
    }
    assert.ok(plan.gap === 1 || plan.gap === 4);
    assert.equal(interiorOf(site).spawnZ, plan.row + 1);
  }
  assert.equal(counterPlan({ ...shop, counter: undefined }, 0), undefined);
});

test('building definitions accept counter material and an npc naming an entity', () => {
  const blocks = new Map([['planks', 6], ['smoothwood', 29]]);
  const raw = [{ id: 2, type: 'house', name: 'Shop', npc: 'shopkeeper', base: { width: 6, length: 6, height: 4 },
    materials: { sides: 'planks', floor: 'planks', roof: 'planks', counter: 'smoothwood' } }];
  const [def] = parseBuildings(raw, blocks, new Set(['shopkeeper']));
  assert.equal(def.counter, 29);
  assert.equal(def.npc, 'shopkeeper');
  assert.throws(() => parseBuildings(raw, blocks, new Set(['player'])), /npc must name an entity/);
});

test('building contents place beds and torches and float other objects', () => {
  const blocks = new Map([['planks', 6]]);
  const objects = [{ name: 'Sword', type: 'sword' }, { name: 'Torch', type: 'torch' }, { name: 'Bed', type: 'bed' }];
  const house = contains => [{ id: 0, type: 'house', name: 'House', base: { width: 8, length: 8, height: 4 },
    materials: { sides: 'planks', floor: 'planks', roof: 'planks' }, contains }];
  const [def] = parseBuildings(house([{ object: 'Bed', placed: true }, { object: 1, placed: true }, { object: 'Sword' }]), blocks, new Set(), objects);
  assert.deepEqual(def.contains.map(item => [item.object, item.placed]), [[2, true], [1, true], [0, false]]);
  assert.throws(() => parseBuildings(house([{ object: 'Sword', placed: true }]), blocks, new Set(), objects), /cannot be placed/);
  assert.throws(() => parseBuildings(house([{ object: 'Shield' }]), blocks, new Set(), objects), /Unknown object/);
  assert.throws(() => parseBuildings(house([{ object: 3 }]), blocks, new Set(), objects), /Unknown object/);
  assert.throws(() => parseBuildings(house([{ object: 0, placed: 'yes' }]), blocks, new Set(), objects), /placed must be true or false/);

  const site = { def, x: 64, z: 128, level: 10, windowSide: 0 };
  const found = [];
  for (let lz = 1; lz < 7; lz++) for (let dy = 1; dy < 4; dy++) for (let lx = 1; lx < 7; lx++) {
    const type = siteBlock(site, 64 + lx, 10 + dy, 128 + lz);
    if (type !== undefined) found.push(type);
  }
  assert.deepEqual(found.filter(isBed).length % 2, 0);
  assert.ok([2, 4].includes(found.filter(isBed).length), 'a single or a double bed');
  assert.equal(found.filter(type => type >= TORCH_BASE && type < TORCH_BASE + 4).length, 1);
  const single = contentsLayout(def, 0, 0), double = contentsLayout(def, 0, 1);
  const beds = layout => [...layout.blocks].filter(([, type]) => isBed(type)).map(([cell, type]) => [cell, type]).sort();
  assert.deepEqual(beds(single), [['4,1,5', bedType(false, 1, true)], ['4,1,6', bedType(true, 1, true)]], 'a single is centred against the back wall');
  assert.deepEqual(beds(double), [['3,1,5', bedType(false, 1, true)], ['3,1,6', bedType(true, 1, true)],
    ['4,1,5', bedType(false, 1, true)], ['4,1,6', bedType(true, 1, true)]], 'a double is two beds side by side');
  const [twin] = parseBuildings(house([{ object: 'Bed', placed: true }, { object: 'Bed', placed: true }]), blocks, new Set(), objects);
  assert.deepEqual(beds(contentsLayout(twin, 0, 0)).map(([cell]) => cell), ['3,1,5', '3,1,6', '5,1,5', '5,1,6'], 'separate beds keep a gap');
  const items = siteItems(site);
  assert.equal(items.length, 1);
  assert.equal(items[0].object, 0);
  assert.equal(items[0].at.y, 11);
  assert.equal(siteBlock(site, items[0].at.x, 11, items[0].at.z), undefined, 'floating objects rest on open floor');
});

test('placed chests stand against a side wall at the back of the room, facing in', () => {
  const blocks = new Map([['planks', 6]]);
  const objects = [{ name: 'Chest', type: 'chest' }, { name: 'Bed', type: 'bed' }];
  const [def] = parseBuildings([{ id: 0, type: 'house', name: 'House', base: { width: 8, length: 8, height: 4 },
    materials: { sides: 'planks', floor: 'planks', roof: 'planks' },
    contains: [{ object: 'Bed', placed: true }, { object: 'Chest', placed: true }, { object: 0, placed: true }] }], blocks, new Set(), objects);
  const chests = [...contentsLayout(def, 0, 0).blocks].filter(([, type]) => isChest(type)).sort();
  assert.deepEqual(chests, [['1,1,6', chestType(0)], ['6,1,6', chestType(1)]]);
});

test('an NPC wanders its building, walks out through the counter gap and never leaves', () => {
  const world = new WorldStore(42);
  const site = { def: shop, x: 100, z: 100, level: 5, windowSide: 0 };
  for (let dz = -1; dz <= shop.length; dz++) for (let dx = -1; dx <= shop.width; dx++) {
    for (let dy = 0; dy < 8; dy++) {
      world.setBlock({ x: site.x + dx, y: site.level + dy, z: site.z + dz }, siteBlock(site, site.x + dx, site.level + dy, site.z + dz) ?? EMPTY);
    }
  }
  const room = interiorOf(site);
  world.addNpcHome({ entity: 'shopkeeper', y: site.level + 1, minX: site.x + room.minX, maxX: site.x + room.maxX,
    minZ: site.z + room.minZ, maxZ: site.z + room.maxZ, spawnX: site.x + room.spawnX, spawnZ: site.z + room.spawnZ });
  const npcs = new Npcs(world, () => 0, type => type !== EMPTY);
  const plan = counterPlan(shop, 0);
  let customerSide = false;
  for (let i = 0; i < 20000; i++) {
    npcs.tick(0.05);
    const [npc] = npcs.actors();
    const cx = Math.floor(npc.x), cz = Math.floor(npc.z);
    assert.ok(cx >= site.x + 1 && cx <= site.x + 4 && cz >= site.z + 1 && cz <= site.z + 4, `left the building at ${npc.x},${npc.z}`);
    assert.equal(world.getBlock({ x: cx, y: site.level + 1, z: cz }), EMPTY, 'inside a solid block');
    if (cz < site.z + plan.row) customerSide = true;
  }
  assert.ok(customerSide, 'should use the gap to reach the front of the room');
});

test('an NPC stands still while someone is talking to it and wanders again afterwards', () => {
  const world = new WorldStore(42);
  world.addNpcHome({ entity: 'shopkeeper', y: 40, minX: 0, maxX: 5, minZ: 0, maxZ: 5, spawnX: 2, spawnZ: 2 });
  const npcs = new Npcs(world, () => 0, () => false);
  const start = npcs.actors()[0];
  npcs.setTalking(1, true);
  for (let i = 0; i < 400; i++) npcs.tick(0.05);
  assert.deepEqual([npcs.actors()[0].x, npcs.actors()[0].z, npcs.actors()[0].walking], [start.x, start.z, false]);
  npcs.setTalking(1, false);
  for (let i = 0; i < 400; i++) npcs.tick(0.05);
  assert.notDeepEqual([npcs.actors()[0].x, npcs.actors()[0].z], [start.x, start.z]);
});

test('pursuit routes around walls on loaded floor and stops when the route becomes obstructed', () => {
  const world = new WorldStore(42);
  for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) {
    for (let y = 39; y <= 42; y++) world.setBlock({ x, y, z }, y === 39 || (x === 2 && z < 4 && (y === 40 || y === 41)) ? 0 : EMPTY);
  }
  world.addNpcHome({ entity: 'shopkeeper', y: 40, minX: 0, maxX: 4, minZ: 0, maxZ: 4, spawnX: 0, spawnZ: 0 });
  const npcs = new Npcs(world, () => 0, type => type !== EMPTY);
  const size = world.size;
  for (let i = 0; i < 250; i++) {
    if (i % 10 === 0) npcs.pursue(1, { x: 4.5, z: 0.5 }, 2);
    npcs.tick(0.05);
    const npc = npcs.actors()[0];
    assert.equal(world.getLoadedBlock({ x: Math.floor(npc.x), y: 40, z: Math.floor(npc.z) }), EMPTY);
  }
  assert.ok(npcs.actors()[0].x > 3.5);
  assert.equal(world.size, size, 'pursuit must not generate terrain');
  npcs.pursue(1, { x: 4.5, z: 2.5 }, 2);
  const previous = npcs.actors()[0];
  world.setBlock({ x: 4, y: 40, z: 1 }, 0);
  for (let i = 0; i < 20; i++) npcs.tick(0.05);
  assert.equal(npcs.actors()[0].z, previous.z);
});

test('retaliating NPCs can leave their home and return after disengaging', () => {
  const world = new WorldStore(42);
  for (let x = -2; x <= 10; x++) for (let z = -2; z <= 2; z++) for (let y = 39; y <= 42; y++) {
    world.setBlock({ x, y, z }, y === 39 ? 0 : EMPTY);
  }
  world.addNpcHome({ entity: 'shopkeeper', y: 40, minX: 0, maxX: 1, minZ: 0, maxZ: 0, spawnX: 0, spawnZ: 0 });
  const npcs = new Npcs(world, () => 0, type => type !== EMPTY);
  const size = world.size;
  npcs.pursue(1, { x: 7.5, z: 0.5 }, 2);
  for (let i = 0; i < 80; i++) npcs.tick(0.05);
  assert.ok(npcs.actors()[0].x > 6);
  npcs.stopPursuit(1);
  for (let i = 0; i < 80; i++) npcs.tick(0.05);
  assert.ok(npcs.actors()[0].x < 2);
  assert.equal(world.size, size);
});

test('NPC pursuit crosses a one-block change in elevation and returns home', () => {
  const world = new WorldStore(42);
  for (let x = -2; x <= 8; x++) for (let z = -3; z <= 3; z++) for (let y = 39; y <= 43; y++) {
    world.setBlock({ x, y, z }, y === 39 || (x >= 2 && y === 40) ? 0 : EMPTY);
  }
  world.addNpcHome({ entity: 'shopkeeper', y: 40, minX: 0, maxX: 1, minZ: 0, maxZ: 0, spawnX: 0, spawnZ: 0 });
  const npcs = new Npcs(world, () => 0, type => type !== EMPTY);
  const size = world.size;
  for (let i = 0; i < 100; i++) {
    if (i % 10 === 0) npcs.pursue(1, { x: 5.5, y: 41, z: 0.5 }, 2);
    npcs.tick(0.05);
    const npc = npcs.actors()[0];
    assert.equal(world.getLoadedBlock({ x: Math.floor(npc.x), y: npc.y, z: Math.floor(npc.z) }), EMPTY);
  }
  assert.equal(npcs.actors()[0].y, 41);
  assert.ok(npcs.actors()[0].x > 4);
  npcs.stopPursuit(1);
  for (let i = 0; i < 100; i++) npcs.tick(0.05);
  assert.equal(npcs.actors()[0].y, 40);
  assert.ok(npcs.actors()[0].x < 2);
  assert.equal(world.size, size);
});

test('NPC actors round-trip through the protocol', () => {
  const npcs = [{ id: 1, entity: 2, x: 1.5, y: 6, z: -3.5, heading: 1, walking: true }];
  const decoded = decodeNpcs(encodeNpcs(npcs));
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].entity, 2);
  assert.equal(decoded[0].z, -3.5);
  assert.equal(decoded[0].walking, true);
});
