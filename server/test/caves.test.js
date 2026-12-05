import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { EMPTY, REGION_SIZE } from '@adv/protocol';
import { WorldStore, naturalCaveSite, setBuildings, AMETHYST, CRYSTAL, WATER } from '../dist/world.js';
import { caveBounds, caveLootLocations } from '../dist/caves.js';
import { loadQuests, initializeCaves, initializeQuestFeatures, initializeTowns } from '../dist/quests.js';
import { ObjectStore } from '../dist/objects.js';
import { QuestProgress } from '../dist/quest-progress.js';
import { CombatJournal } from '../dist/combat-journal.js';
import { loadTextures } from '../dist/resources.js';

test('natural caves have small entrances, accessible stairs and three chamber sizes', () => {
  setBuildings([]);
  const seed = 42;
  const found = new Map();
  for (let ring = 1; ring <= 12 && found.size < 3; ring++) {
    for (let x = -ring; x <= ring; x++) for (let z = -ring; z <= ring; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== ring) continue;
      const site = naturalCaveSite(x, z, seed);
      if (site && !found.has(site.size)) found.set(site.size, site);
    }
  }
  assert.equal(found.size, 3);
  const counts = [];
  for (const size of ['small', 'medium', 'large']) {
    const site = found.get(size);
    const world = new WorldStore(seed);
    for (let dx = 0; dx <= 8; dx++) {
      const y = site.ground + 1 - dx;
      for (let dy = 0; dy < 2; dy++) assert.equal(world.getBlock({ x: site.x + dx, y: y + dy, z: site.z }), EMPTY);
      assert.notEqual(world.getBlock({ x: site.x + dx, y: y - 1, z: site.z }), EMPTY);
    }
    let count = 0;
    for (let x = site.centerX - site.radius; x <= site.centerX + site.radius; x++) {
      for (let z = site.z - site.radius; z <= site.z + site.radius; z++) {
        if ((x - site.centerX) ** 2 + (z - site.z) ** 2 > site.radius ** 2) continue;
        count++;
        for (let dy = 0; dy < site.height; dy++) assert.equal(world.getBlock({ x, y: site.floor + dy, z }), EMPTY);
        assert.notEqual(world.getBlock({ x, y: site.floor - 1, z }), EMPTY);
      }
    }
    counts.push(count);
    assert.ok(site.ground >= 2);
    assert.equal(world.getBlock({ x: site.x + 1, y: site.ground, z: site.z }), EMPTY);
    assert.notEqual(world.getBlock({ x: site.x + 1, y: site.ground, z: site.z + 1 }), EMPTY);
    assert.deepEqual(naturalCaveSite(Math.floor(site.x / 64), Math.floor(site.z / 64), seed), site);
  }
  assert.ok(counts[0] < counts[1] && counts[1] < counts[2]);
});

test('large caves have connected rooms, formations, pools, and consistent cross-cell generation', () => {
  setBuildings([]);
  let site;
  for (let z = -15; z <= 15 && !site; z++) for (let x = -15; x <= 15; x++) {
    const candidate = naturalCaveSite(x, z, 42);
    if (candidate?.size === 'large') {
      site = candidate;
      break;
    }
  }
  assert.ok(site);
  const world = new WorldStore(42);
  const bounds = caveBounds(site);
  const queue = [[site.centerX, site.z]], visited = new Set([`${site.centerX},${site.z}`]);
  const clear = block => block === EMPTY || block === WATER;
  for (let i = 0; i < queue.length; i++) {
    const [x, z] = queue[i];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, nz = z + dz, key = `${nx},${nz}`;
      if (nx < bounds.minX || nx > bounds.maxX || nz < bounds.minZ || nz > bounds.maxZ || visited.has(key)) continue;
      if (!clear(world.getBlock({ x: nx, y: site.floor, z: nz })) ||
          !clear(world.getBlock({ x: nx, y: site.floor + 1, z: nz })) ||
          clear(world.getBlock({ x: nx, y: site.floor - 1, z: nz }))) continue;
      visited.add(key);
      queue.push([nx, nz]);
    }
  }
  for (const sign of [-1, 1]) assert.ok(visited.has(`${site.centerX + 22},${site.z + sign * 15}`));
  assert.ok(visited.size > 400, 'large caves have substantially more walkable area than the original chamber');
  for (const sign of [-1, 1]) {
    const x = site.centerX + 22, z = site.z + sign * 15;
    assert.equal(world.getBlock({ x: x - 3, y: site.floor, z: z + sign * 3 }), AMETHYST);
    assert.equal(world.getBlock({ x: x + 3, y: site.floor + 1, z: z - sign * 3 }), CRYSTAL);
    assert.equal(world.getBlock({ x: x + 2, y: site.floor - 1, z: z + sign * 3 }), WATER);
    assert.equal(world.getBlock({ x: x + 2, y: site.floor, z: z + sign * 3 }), EMPTY);
    assert.notEqual(world.getBlock({ x: x + 2, y: site.floor - 2, z: z + sign * 3 }), EMPTY);
  }
  const rampZ = site.z + 15;
  for (let dx = 28; dx <= 54; dx++) {
    const floor = site.floor - Math.floor((dx - 28) * 24 / 26);
    for (let dy = 0; dy < 2; dy++) assert.equal(world.getBlock({ x: site.centerX + dx, y: floor + dy, z: rampZ }), EMPTY);
    assert.notEqual(world.getBlock({ x: site.centerX + dx, y: floor - 1, z: rampZ }), EMPTY);
  }
  const deepFloor = site.floor - 24;
  const deepQueue = [[site.centerX + 64, rampZ]], deepVisited = new Set([`${site.centerX + 64},${rampZ}`]);
  for (let i = 0; i < deepQueue.length; i++) {
    const [x, z] = deepQueue[i];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, nz = z + dz, key = `${nx},${nz}`;
      if (nx < site.centerX + 54 || nx > bounds.maxX || nz < bounds.minZ || nz > bounds.maxZ || deepVisited.has(key)) continue;
      if (!clear(world.getBlock({ x: nx, y: deepFloor, z: nz })) ||
          !clear(world.getBlock({ x: nx, y: deepFloor + 1, z: nz })) ||
          clear(world.getBlock({ x: nx, y: deepFloor - 1, z: nz }))) continue;
      deepVisited.add(key);
      deepQueue.push([nx, nz]);
    }
  }
  for (let column = 0; column < 4; column++) for (let row = 0; row < 5; row++) {
    assert.ok(deepVisited.has(`${site.centerX + 64 + column * 24},${site.z - 33 + row * 24}`));
  }
  assert.ok(deepVisited.size >= visited.size * 10, 'the lower network alone has at least ten times the former walkable area');
  const deepPool = { x: site.centerX + 66, z: site.z + 18 };
  assert.equal(world.getBlock({ ...deepPool, y: deepFloor - 1 }), WATER);
  assert.equal(world.getBlock({ ...deepPool, y: deepFloor }), EMPTY);
  assert.notEqual(world.getBlock({ ...deepPool, y: deepFloor - 2 }), EMPTY);
  const oppositeOrder = new WorldStore(42);
  const probes = [[site.centerX + 136, site.z + 63, deepFloor], [site.centerX + 22, site.z - 15, site.floor], [site.centerX, site.z, site.floor]];
  for (const [x, z, y] of probes.reverse()) {
    assert.equal(oppositeOrder.getBlock({ x, y: y + 2, z }), world.getBlock({ x, y: y + 2, z }));
  }
  assert.equal(world.getBlock({ x: site.centerX + 136, y: deepFloor + 2, z: site.z + 63 }), EMPTY);
});

test('large quest caves reserve all room columns and avoid explored terrain', async t => {
  setBuildings([]);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-large-cave-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cave = { key: 'large', name: 'Large', size: 'large' };
  const objects = await ObjectStore.open(dir, []);
  const first = new WorldStore(42);
  const [site] = initializeCaves(first, [cave], objects);
  const bounds = caveBounds(site);
  assert.equal(first.hasGeneratedColumns(bounds.maxX, bounds.maxZ, bounds.maxX, bounds.maxZ), true);
  assert.notEqual(first.getLoadedBlock({ x: site.centerX + 136, y: site.floor - 24, z: site.z + 63 }), undefined);
  const explored = new WorldStore(42);
  const changed = { x: site.centerX + 136, y: site.floor - 24, z: site.z + 63 };
  explored.setBlock(changed, 6);
  const [replacement] = initializeCaves(explored, [cave], objects);
  assert.notDeepEqual([replacement.x, replacement.z], [site.x, site.z]);
  assert.equal(explored.getBlock(changed), 6);
});

test('configured quest town and large cave initialize without overlapping', async t => {
  setBuildings([]);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-cave-configured-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const resources = await loadTextures();
  const world = new WorldStore(42);
  const objects = await ObjectStore.open(dir, resources.objects.map(object => object.name), resources.objects.map(object => object.type),
    undefined, resources.objects.map(object => object.id));
  const { caves: sites } = initializeQuestFeatures(world, resources.quests, resources.caves, objects);
  assert.equal(sites.length, resources.caves.length);
  for (const [index, site] of sites.entries()) {
    assert.equal(world.getCave(resources.caves[index].key).x, site.x);
    assert.equal(world.getBlock({ x: site.centerX, y: site.floor, z: site.z }), EMPTY);
  }
  const town = world.getTown(resources.quests[0].key);
  const center = { x: town.x + town.width / 2, z: town.z + town.length / 2 };
  assert.ok(Math.hypot(center.x - 0.5, center.z - 0.5) < 80);
  assert.ok(Math.hypot(sites[0].x + 0.5 - center.x, sites[0].z + 0.5 - center.z) > 500);
});

test('cave constraints use strict entrance distances before reserving any regions', async t => {
  setBuildings([]);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-cave-constraint-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const objects = await ObjectStore.open(directory, []);
  const cave = { key: 'cave', name: 'Cave', size: 'small' };
  const [site] = initializeCaves(new WorldStore(42), [cave], objects);
  const bounds = caveBounds(site);
  for (const operator of ['lt', 'gt']) {
    const world = new WorldStore(42);
    world.addTown({ key: 'anchor', x: site.x - 3, z: site.z - 4, level: 900000, width: 1, length: 1, height: 1 });
    world.hasGeneratedColumns = (x, z) => x !== bounds.minX || z !== bounds.minZ;
    const constrained = { ...cave, constraint: { anchor: 'anchor', operator, distance: 5 } };
    assert.throws(() => initializeCaves(world, [constrained], objects), /satisfying its placement constraint/);
    assert.equal(world.size, 0);
    assert.equal(world.hasQuestInit(cave.key), false);
    assert.equal(world.getCave(cave.key), undefined);
    constrained.constraint.distance += operator === 'lt' ? 0.01 : -0.01;
    assert.deepEqual(initializeCaves(world, [constrained], objects), [site]);
  }
  const world = new WorldStore(42);
  assert.throws(() => initializeCaves(world, [{ ...cave,
    constraint: { anchor: 'spawn', operator: 'lt', distance: 0 } }], objects), /placement constraint/);
  assert.equal(world.size, 0);
});

test('quest caves initialize once with floating quest objects and survive restart', async t => {
  setBuildings([]);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-cave-quest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'world.adv.gz');
  await writeFile(path.join(dir, 'quest.json'), JSON.stringify({
    id: 'caves', init: [
      { type: 'cave', name: 'Small', size: 'small', qindex: 2, contains: { object: 0, name: 'Cave sword', qindex: 1 } },
      { type: 'cave', name: 'Medium', size: 'medium' },
      { type: 'cave', name: 'Large', size: 'large', contains: [
        { object: 0, name: 'Large cave sword', qindex: 3 },
        { object: 0, name: 'Second treasure', qindex: 4 },
        { object: 0, name: 'Third treasure', qindex: 5 }
      ] }
    ], steps: [{ type: 'get-object', object: 1 }]
  }));
  const definitions = [], caves = [];
  assert.deepEqual(await loadQuests(dir, ['quest.json'], [], new Map(), ['Sword'], definitions, caves), []);
  const journal = await CombatJournal.open(dir);
  const objects = await ObjectStore.open(dir, ['Sword'], ['sword'], journal);
  const world = new WorldStore(42);
  world.useJournal(journal, filename);
  let created;
  await journal.transaction(() => {
    created = initializeCaves(world, caves, objects);
    void world.save(filename).catch(() => {});
    void objects.save().catch(() => {});
  });
  assert.deepEqual(created.map(site => site.size), ['small', 'medium', 'large']);
  const first = created[0], ref = JSON.stringify(['quest.json', 1]);
  const large = created[2], largeRef = JSON.stringify(['quest.json', 3]);
  const deep = objects.questItemPosition(largeRef);
  const treasures = [3, 4, 5].map(index => objects.questItemPosition(JSON.stringify(['quest.json', index])));
  assert.equal(new Set(treasures.map(at => `${at.x},${at.z}`)).size, 3, 'contained objects spread through different deep rooms');
  for (const at of treasures) {
    assert.ok(at.y < large.floor && at.x > large.centerX + large.radius * 4);
    assert.equal(world.getBlock(at), EMPTY);
    assert.equal(world.getBlock({ ...at, y: at.y + 1 }), EMPTY);
    assert.ok(![EMPTY, WATER].includes(world.getBlock({ ...at, y: at.y - 1 })));
  }
  assert.deepEqual(caveLootLocations(large, 42), caveLootLocations(large, 42));
  assert.notDeepEqual(caveLootLocations(large, 42).slice(0, 3), caveLootLocations(large, 43).slice(0, 3));
  const item = objects.questItemPosition(ref);
  assert.ok(item.x > first.centerX, 'small cave treasure is toward the back of the chamber');
  assert.notEqual(world.getBlock({ ...item, y: item.y - 1 }), EMPTY);
  const progress = await QuestProgress.open(dir, definitions);
  progress.select('alice', 0);
  const at = { x: item.x + 0.5, y: item.y, z: item.z + 0.5, heading: 0, walking: false };
  assert.equal(objects.pickup('alice', at), true);
  progress.update('alice', at, undefined, world, objects);
  assert.equal(progress.snapshot('alice')[0].completed, true);
  assert.equal(objects.hasQuestItem('alice', ref), true);
  await objects.save();
  const reopenedWorld = await WorldStore.load(filename, 0);
  assert.deepEqual(reopenedWorld.getCave(caves[0].key), { key: caves[0].key, x: first.x, z: first.z, ground: first.ground });
  const reopenedObjects = await ObjectStore.open(dir, ['Sword']);
  assert.deepEqual(initializeCaves(reopenedWorld, caves, reopenedObjects), []);
  assert.deepEqual(reopenedObjects.questItemPosition(largeRef), deep);
  assert.equal(reopenedObjects.hasQuestItem('alice', ref), true);
  assert.equal(reopenedObjects.inventory('alice').length, 1);
  const withoutLarge = JSON.parse(gunzipSync(await readFile(filename)));
  withoutLarge.caves = withoutLarge.caves.filter(cave => cave.key !== caves[2].key);
  await writeFile(filename, gzipSync(JSON.stringify(withoutLarge)));
  const recoveredLarge = await WorldStore.load(filename, 0);
  assert.deepEqual(initializeCaves(recoveredLarge, [caves[2]], reopenedObjects), [large]);
  assert.deepEqual(reopenedObjects.questItemPosition(largeRef), deep);
});

test('quest cave definitions validate size, targets and contained items', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-cave-definition-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const write = quest => writeFile(path.join(dir, 'q.json'), JSON.stringify(quest));
  const load = () => loadQuests(dir, ['q.json'], [], new Map(), ['Sword'], [], []);
  await write({ init: [{ type: 'cave', name: 'C', size: 'huge' }] });
  await assert.rejects(load, /Invalid cave size/);
  await write({ init: [{ type: 'cave', name: 'C', size: 'small', qindex: 1, contains: { object: 0, qindex: 1 } }] });
  await assert.rejects(load, /Duplicate qindex/);
  await write({ init: [{ type: 'cave', name: 'C', size: 'small', contains: { object: 'missing' } }] });
  await assert.rejects(load, /Unknown object.*cave/);
  await write({ init: [{ type: 'cave', name: 'C', size: 'small', qindex: 1, contains: { object: 0, qindex: 2 } }],
    steps: [{ type: 'find', target: 1 }] });
  const definitions = [], caves = [];
  await loadQuests(dir, ['q.json'], [], new Map(), ['Sword'], definitions, caves);
  assert.equal(definitions[0].steps[0].target, caves[0].key);
  await write({ init: [{ type: 'cave', name: 'C', size: 'small', qindex: 1, contains: { object: 0, qindex: 2 } }],
    steps: [{ type: 'find', target: 2 }] });
  await assert.rejects(load, /Unknown find target/);
  await write({ init: [{ type: 'cave', name: 'C', size: 'small', qindex: 1 }],
    steps: [{ type: 'find', target: 99 }] });
  await assert.rejects(load, /Unknown find target/);
  const resources = await loadTextures();
  assert.ok(resources.caves.some(cave => cave.name === "Beginner's Cave"));
});

test('legacy cave locations recover from chamber items or fall back without duplicating objects', async t => {
  setBuildings([]);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-cave-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'world.adv.gz');
  const objects = await ObjectStore.open(dir, ['Sword']);
  const cave = { key: 'old', name: 'Old cave', size: 'small', contains: [
    { object: 0, questRef: 'item' }, { object: 0 }
  ] };
  const world = new WorldStore(42);
  const [original] = initializeCaves(world, [cave], objects);
  await world.save(filename);
  await objects.save();
  const raw = JSON.parse(gunzipSync(await readFile(filename)));
  delete raw.caves;
  await writeFile(filename, gzipSync(JSON.stringify(raw)));
  const oldCenterObjects = await ObjectStore.open(path.join(dir, 'legacy-center'), ['Sword']);
  oldCenterObjects.createItem(0, { at: { x: original.centerX, y: original.floor, z: original.z } }, undefined, 'item');
  assert.deepEqual(initializeCaves(await WorldStore.load(filename, 0), [cave], oldCenterObjects), [original],
    'legacy first-room-center items still recover their original cave');
  const recovered = await WorldStore.load(filename, 0);
  assert.deepEqual(initializeCaves(recovered, [cave], objects), [original]);
  assert.deepEqual(recovered.getCave('old'), { key: 'old', x: original.x, z: original.z, ground: original.ground });
  await recovered.save(filename);
  assert.deepEqual(initializeCaves(await WorldStore.load(filename, 0), [cave], objects), []);

  const legacy = await WorldStore.load(filename, 0);
  const data = JSON.parse(gunzipSync(await readFile(filename)));
  delete data.caves;
  await writeFile(filename, gzipSync(JSON.stringify(data)));
  const moved = await WorldStore.load(filename, 0);
  const items = objects.near({ x: Math.floor(original.centerX / REGION_SIZE), y: Math.floor(original.floor / REGION_SIZE),
    z: Math.floor(original.z / REGION_SIZE) }, 1);
  for (const item of items) {
    assert.equal(objects.pickup('alice', { x: item.x + 0.5, y: item.y, z: item.z + 0.5, heading: 0, walking: false }), true);
  }
  const before = moved.size;
  const [replacement] = initializeCaves(moved, [cave], objects);
  assert.notDeepEqual([replacement.x, replacement.z], [original.x, original.z]);
  assert.ok(moved.size > before);
  assert.equal(objects.inventory('alice').length, 2);
  assert.deepEqual(objects.near({ x: Math.floor(replacement.centerX / REGION_SIZE), y: Math.floor(replacement.floor / REGION_SIZE),
    z: Math.floor(replacement.z / REGION_SIZE) }, 0), []);
  assert.equal(legacy.getCave('old').x, original.x);
  await moved.save(filename);
  assert.deepEqual(initializeCaves(await WorldStore.load(filename, 0), [cave], objects), []);
});

test('saved cave metadata is optional and validated independently of NPC data', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-cave-save-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'world.adv.gz');
  const data = { version: 1, generator: 1, seed: 42, regions: [], caves: [{ key: 'c', x: 10, z: -5, ground: 3 }] };
  await writeFile(filename, gzipSync(JSON.stringify(data)));
  assert.deepEqual((await WorldStore.load(filename, 0)).getCave('c'), data.caves[0]);
  data.caves.push({ ...data.caves[0] });
  await writeFile(filename, gzipSync(JSON.stringify(data)));
  await assert.rejects(WorldStore.load(filename, 0), /Invalid quest cave/);
  data.caves = [{ key: 'bad', x: 1e9, z: 0, ground: 3 }];
  await writeFile(filename, gzipSync(JSON.stringify(data)));
  await assert.rejects(WorldStore.load(filename, 0), /Invalid quest cave/);
});

test('quest caves avoid explored columns and do not duplicate an existing quest item', async t => {
  setBuildings([]);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-cave-existing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const world = new WorldStore(42);
  const existing = naturalCaveSite(-1, 2, 42);
  assert.equal(existing.size, 'small');
  const altered = { x: existing.centerX, y: existing.floor, z: existing.z };
  world.setBlock(altered, 6);
  const objects = await ObjectStore.open(dir, ['Sword']);
  const ref = JSON.stringify(['old.json', 1]);
  objects.createItem(0, { userId: 'alice' }, undefined, ref);
  const [site] = initializeCaves(world, [{
    key: 'new-cave', name: 'New cave', size: 'small', contains: { object: 0, questRef: ref }
  }], objects);
  assert.notDeepEqual([site.x, site.z], [existing.x, existing.z]);
  assert.equal(world.getBlock(altered), 6);
  assert.equal(objects.inventory('alice').length, 1);
  assert.deepEqual(objects.near({ x: Math.floor(site.centerX / REGION_SIZE), y: Math.floor(site.floor / REGION_SIZE),
    z: Math.floor(site.z / REGION_SIZE) }, 0), []);
  await objects.save();
});
