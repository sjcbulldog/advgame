import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { EMPTY, encodeNpcs, decodeNpcs } from '@adv/protocol';
import { Npcs } from '../dist/npcs.js';
import { counterPlan, interiorOf, siteBlock, parseBuildings } from '../dist/buildings.js';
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

test('NPC actors round-trip through the protocol', () => {
  const npcs = [{ id: 1, entity: 2, x: 1.5, y: 6, z: -3.5, heading: 1, walking: true }];
  const decoded = decodeNpcs(encodeNpcs(npcs));
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].entity, 2);
  assert.equal(decoded[0].z, -3.5);
  assert.equal(decoded[0].walking, true);
});
