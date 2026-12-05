import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorldStore, generateRegion, terrainHeight, isTrunk, isForest, buildingSite, buildingItemsIn, setBuildings, bushBlocks, WATER, WATER_LEVEL, BUSH_STEM, BUSH_LEAVES, SAND, SNOW, SNOW_LINE } from '../dist/world.js';
import { forestBears, grassSnakes, desertScorpions } from '../dist/bears.js';
import { isGrassland, isDesert } from '../dist/world.js';
import { EMPTY, REGION_SIZE } from '@adv/protocol';

test('forest bears spawn deterministically on loaded, clear grass without generating terrain', () => {
  const world = new WorldStore(42);
  const center = { x: 0, y: 0, z: 0 };
  assert.deepEqual(forestBears(world, center), []);
  assert.equal(world.size, 0);
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) world.getRegion({ x, y: 0, z });
  const before = world.size;
  const bears = forestBears(world, center);
  assert.ok(bears.length > 0);
  assert.deepEqual(forestBears(world, center), bears);
  assert.equal(new Set(bears.map(bear => bear.id)).size, bears.length);
  assert.equal(world.size, before);
  for (const bear of bears) {
    const x = Math.floor(bear.x), z = Math.floor(bear.z);
    assert.ok(isForest(x, z, world.seed));
    assert.equal(bear.y, terrainHeight(x, z, world.seed) + 1);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      assert.equal(world.getLoadedBlock({ x: x + dx, y: bear.y - 1, z: z + dz }), 0);
      assert.equal(world.getLoadedBlock({ x: x + dx, y: bear.y, z: z + dz }), EMPTY);
      assert.equal(world.getLoadedBlock({ x: x + dx, y: bear.y + 1, z: z + dz }), EMPTY);
    }
  }
  const bear = bears[0], x = Math.floor(bear.x), z = Math.floor(bear.z);
  world.setBlock({ x, y: bear.y, z }, 2);
  assert.ok(!forestBears(world, center).some(other => other.x === bear.x && other.z === bear.z));
  assert.deepEqual(forestBears(world, { ...center, y: 10 }), []);
});

test('forest goblins require only a single clear block and never generate missing terrain', () => {
  const world = new WorldStore(42), center = { x: 0, y: 0, z: 0 };
  assert.deepEqual(forestBears(world, center, 2, true), []);
  assert.equal(world.size, 0);
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) world.getRegion({ x, y: 0, z });
  const before = world.size;
  const goblins = forestBears(world, center, 2, true);
  assert.ok(goblins.length > 0);
  assert.deepEqual(forestBears(world, center, 2, true), goblins);
  const goblin = goblins[0], x = Math.floor(goblin.x), z = Math.floor(goblin.z);
  assert.equal(world.getLoadedBlock({ x, y: goblin.y - 1, z }), 0);
  world.setBlock({ x, y: goblin.y + 1, z }, 2);
  assert.ok(forestBears(world, center, 2, true).some(other => other.x === goblin.x && other.z === goblin.z));
  assert.ok(!forestBears(world, center).some(other => other.x === goblin.x && other.z === goblin.z));
  world.setBlock({ x, y: goblin.y, z }, 2);
  assert.ok(!forestBears(world, center, 2, true).some(other => other.x === goblin.x && other.z === goblin.z));
  assert.equal(world.size, before);
});

test('snakes spawn deterministically on open loaded grass, not in forests, water or obstructions', () => {
  const world = new WorldStore(42), center = { x: 0, y: 0, z: 0 };
  assert.deepEqual(grassSnakes(world, center, 4), []);
  assert.equal(world.size, 0);
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) world.getRegion({ x, y: 0, z });
  const before = world.size;
  const snakes = grassSnakes(world, center, 4);
  assert.ok(snakes.length > 0);
  assert.deepEqual(grassSnakes(world, center, 4), snakes);
  assert.equal(new Set(snakes.map(snake => snake.id)).size, snakes.length);
  for (const snake of snakes) {
    const x = Math.floor(snake.x), z = Math.floor(snake.z);
    assert.ok(isGrassland(x, z, world.seed));
    assert.equal(isForest(x, z, world.seed), false);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      assert.equal(world.getLoadedBlock({ x: x + dx, y: snake.y - 1, z: z + dz }), 0);
      assert.equal(world.getLoadedBlock({ x: x + dx, y: snake.y, z: z + dz }), EMPTY);
    }
  }
  const snake = snakes[0], x = Math.floor(snake.x), z = Math.floor(snake.z);
  const samePosition = other => other.x === snake.x && other.z === snake.z;
  world.setBlock({ x, y: snake.y, z }, 2);
  assert.ok(!grassSnakes(world, center, 4).some(samePosition));
  world.setBlock({ x, y: snake.y, z }, EMPTY);
  world.setBlock({ x, y: snake.y - 1, z }, WATER);
  assert.ok(!grassSnakes(world, center, 4).some(samePosition));
  assert.deepEqual(grassSnakes(world, { ...center, y: 10 }, 4), []);
  assert.equal(world.size, before);
});

test('scorpions spawn only on clear loaded desert sand without generating terrain', () => {
  for (const [seed, x, z] of [[42, -3, 3], [12345, 2, 5]]) {
    const world = new WorldStore(seed), center = { x, y: 0, z };
    assert.deepEqual(desertScorpions(world, center), []);
    assert.equal(world.size, 0);
    for (let rx = x - 2; rx <= x + 2; rx++) for (let rz = z - 2; rz <= z + 2; rz++) {
      world.getRegion({ x: rx, y: 0, z: rz });
    }
    const size = world.size, scorpions = desertScorpions(world, center);
    assert.ok(scorpions.length > 0);
    assert.deepEqual(desertScorpions(world, center), scorpions);
    assert.equal(new Set(scorpions.map(actor => actor.id)).size, scorpions.length);
    for (const scorpion of scorpions) {
      const x = Math.floor(scorpion.x), z = Math.floor(scorpion.z);
      assert.equal(isDesert(x, z, seed), true);
      assert.equal(isForest(x, z, seed), false);
      assert.equal(isGrassland(x, z, seed), false);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        assert.equal(world.getLoadedBlock({ x: x + dx, y: scorpion.y - 1, z: z + dz }), SAND);
        assert.equal(world.getLoadedBlock({ x: x + dx, y: scorpion.y, z: z + dz }), EMPTY);
      }
    }
    const scorpion = scorpions[0], cell = { x: Math.floor(scorpion.x), y: scorpion.y, z: Math.floor(scorpion.z) };
    const samePosition = actor => actor.x === scorpion.x && actor.z === scorpion.z;
    world.setBlock(cell, 2);
    assert.ok(!desertScorpions(world, center).some(samePosition));
    world.setBlock(cell, EMPTY);
    for (const surface of [0, WATER, 2]) {
      world.setBlock({ ...cell, y: cell.y - 1 }, surface);
      assert.ok(!desertScorpions(world, center).some(samePosition));
    }
    assert.deepEqual(desertScorpions(world, { ...center, y: 10 }), []);
    assert.equal(world.size, size);
  }
});

test('house generation picks between the configured house types', () => {
  const seed = 42;
  setBuildings([
    { id: 0, type: 'house', name: 'House', width: 8, length: 8, height: 4, sides: 6, floor: 6, roof: 6 },
    { id: 1, type: 'house', name: 'Brick House', width: 12, length: 12, height: 4, sides: 11, floor: 6, roof: 6 }
  ]);
  try {
    const seen = new Set();
    for (let cx = -6; cx < 6; cx++) for (let cz = -6; cz < 6; cz++) {
      const site = buildingSite(cx, cz, seed);
      if (site) seen.add(site.def.id);
    }
    assert.deepEqual([...seen].sort(), [0, 1]);
  } finally { setBuildings([]); }
});

test('generated houses deliver their floating contents once, with the region that holds them', () => {
  const seed = 42;
  const def = { id: 0, type: 'house', name: 'House', width: 8, length: 8, height: 4, sides: 3, floor: 1, roof: 2,
    contains: [{ object: 5, placed: false }, { object: 6, placed: false }] };
  setBuildings([def]);
  try {
    let site;
    for (let cx = 0; cx < 6 && !site; cx++) site = buildingSite(cx, 0, seed);
    assert.ok(site);
    const world = new WorldStore(seed);
    const delivered = [];
    world.onGenerate = region => delivered.push(...buildingItemsIn(region, seed));
    const at = { x: site.x + 3, y: site.level + 1, z: site.z + 3 };
    world.getBlock(at);
    for (let dx = 0; dx < 8; dx++) for (let dz = 0; dz < 8; dz++) world.getBlock({ x: site.x + dx, y: site.level + 1, z: site.z + dz });
    assert.deepEqual(delivered.map(item => item.object).sort(), [5, 6]);
    for (const item of delivered) {
      assert.equal(item.at.y, site.level + 1);
      assert.equal(world.getBlock(item.at), EMPTY);
    }
    world.getBlock(at);
    assert.equal(delivered.length, 2, 'regions already generated never deliver again');
  } finally { setBuildings([]); }
});

test('houses sit on levelled treeless ground with materials, a door and a roof sloping with the base length', () => {
  const seed = 42;
  const def = { id: 0, type: 'house', name: 'House', width: 8, length: 8, height: 4, sides: 3, floor: 1, roof: 2, window: 7 };
  setBuildings([def]);
  try {
    let site;
    for (let cx = 0; cx < 6 && !site; cx++) site = buildingSite(cx, 0, seed);
    assert.ok(site, 'houses should be generated readily');
    const { x, z, level } = site;
    const world = new WorldStore(seed);
    const at = (dx, dy, dz) => world.getBlock({ x: x + dx, y: level + dy, z: z + dz });
    for (let dx = -1; dx <= 8; dx++) for (let dz = -1; dz <= 8; dz++) assert.equal(terrainHeight(x + dx, z + dz, seed), level);
    for (let dx = -3; dx <= 10; dx++) for (let dz = -3; dz <= 10; dz++) assert.equal(isTrunk(x + dx, z + dz, seed), false);
    assert.equal(at(3, 0, 3), def.floor);
    assert.equal(at(0, 2, 3), def.sides);
    assert.equal(at(4, 1, 0), 12);
    assert.equal(at(4, 2, 0), 13);
    assert.equal(at(4, 3, 0), def.sides);
    assert.equal(at(3, 2, 3), EMPTY);
    // Exactly one window, at eye height in the middle of a wall other than the front.
    const windows = [];
    for (let dx = 0; dx < 8; dx++) for (let dz = 0; dz < 8; dz++) for (let dy = 1; dy <= 4; dy++) if (at(dx, dy, dz) === 7) windows.push([dx, dy, dz]);
    assert.equal(windows.length, 1);
    const [wx, wy, wz] = windows[0];
    assert.equal(wy, 2);
    assert.ok([[4, 7], [0, 4], [7, 4]].some(([ex, ez]) => ex === wx && ez === wz));
    // Roof rises one block per row from the front to the middle and falls back down.
    for (const [dz, rise] of [[0, 1], [1, 2], [2, 3], [3, 4], [4, 4], [5, 3], [6, 2], [7, 1]]) {
      assert.equal(at(3, 4 + rise, dz), def.roof);
      assert.equal(at(3, 5 + rise, dz), EMPTY);
    }
  } finally { setBuildings([]); }
});

test('short bushes of stem, foliage and berry blocks are scattered over mountain slopes only', () => {
  const seed = 42;
  const world = new WorldStore(seed);
  let found;
  for (let x = -500; x < 500 && !found; x++) for (let z = -500; z < 500; z++) {
    if (bushBlocks(x, z, seed).get(terrainHeight(x, z, seed) + 1) === BUSH_STEM) { found = { x, z }; break; }
  }
  assert.ok(found, 'mountains should have bushes');
  const ground = terrainHeight(found.x, found.z, seed);
  assert.ok(ground > 10 && ground <= 22);
  const at = (dx, dy, dz) => world.getBlock({ x: found.x + dx, y: ground + dy, z: found.z + dz });
  assert.equal(at(0, 1, 0), BUSH_STEM);
  assert.equal(at(0, 2, 0), BUSH_LEAVES);
  assert.equal(at(0, 3, 0), EMPTY);
});

test('lakes are filled with water up to the water level over a dirt bed, and spawn stays dry', () => {
  const seed = 42;
  let lakeColumn;
  for (let x = -300; x < 300 && !lakeColumn; x++) for (let z = -300; z < 300; z++) {
    if (terrainHeight(x, z, seed) < WATER_LEVEL) { lakeColumn = { x, z }; break; }
  }
  assert.ok(lakeColumn, 'the world should contain lakes');
  const top = terrainHeight(lakeColumn.x, lakeColumn.z, seed);
  const world = new WorldStore(seed);
  const block = y => world.getBlock({ x: lakeColumn.x, y, z: lakeColumn.z });
  assert.equal(block(top), 1);
  for (let y = top + 1; y <= WATER_LEVEL; y++) assert.equal(block(y), WATER);
  assert.equal(block(WATER_LEVEL + 1), EMPTY);
  for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) assert.ok(terrainHeight(x, z, seed) >= WATER_LEVEL);
});

test('forest tree density is halved without changing forest zones or scattered trees', () => {
  let forestColumns = 0, forestTrees = 0, scatteredTrees = 0;
  for (const seed of [42, 99, 12345]) {
    for (let x = -128; x <= 128; x++) for (let z = -128; z <= 128; z++) {
      const forest = isForest(x, z, seed);
      if (forest) forestColumns++;
      if (isTrunk(x, z, seed)) {
        if (forest) forestTrees++;
        else scatteredTrees++;
      }
    }
  }
  // The same area previously contained 2,139 forest trees and 216 scattered trees.
  assert.ok(Math.abs(forestTrees / 2139 - 0.5) < 0.05, `expected half the forest trees, got ${forestTrees}`);
  assert.equal(forestColumns, 25797, 'forest boundaries and eligible terrain are unchanged');
  assert.equal(scatteredTrees, 216, 'non-forest tree density is unchanged');
});

test('trees are generated with trunks on grass, leaves above, and match across region borders', () => {
  const seed = 99;
  const world = new Map();
  for (let rz = -3; rz <= 3; rz++) for (let ry = 0; ry <= 1; ry++) for (let rx = -3; rx <= 3; rx++) {
    const region = generateRegion({ x: rx, y: ry, z: rz }, seed);
    for (let i = 0; i < region.blocks.length; i++) {
      if (region.blocks[i] === EMPTY) continue;
      const x = i % REGION_SIZE, y = Math.floor(i / REGION_SIZE) % REGION_SIZE, z = Math.floor(i / REGION_SIZE ** 2);
      world.set(`${rx * REGION_SIZE + x},${ry * REGION_SIZE + y},${rz * REGION_SIZE + z}`, region.blocks[i]);
    }
  }
  const logs = [...world].filter(([, type]) => type === 3).map(([key]) => key.split(',').map(Number));
  assert.ok(logs.length > 4, 'expected some trees');
  assert.ok([...world.values()].includes(4), 'expected leaves');
  for (const [x, y, z] of logs) {
    if (y < 1 || world.get(`${x},${y - 1},${z}`) === 3) continue;
    assert.equal(world.get(`${x},${y - 1},${z}`), 0, 'a trunk grows from grass');
  }
});

test('mountain tops above the snow line wear a snowcap on their highest block', () => {
  const seed = 42;
  let capped = 0;
  for (let x = -400; x <= 400 && capped < 5; x += 5) for (let z = -400; z <= 400 && capped < 5; z += 5) {
    const top = terrainHeight(x, z, seed);
    const rx = Math.floor(x / REGION_SIZE), rz = Math.floor(z / REGION_SIZE);
    const at = y => generateRegion({ x: rx, y: Math.floor(y / REGION_SIZE), z: rz }, seed)
      .blocks[(x - rx * REGION_SIZE) + REGION_SIZE * ((y - Math.floor(y / REGION_SIZE) * REGION_SIZE) + REGION_SIZE * (z - rz * REGION_SIZE))];
    if (top > SNOW_LINE) {
      capped++;
      assert.equal(at(top), 2);
      assert.equal(at(top + 1), SNOW);
      assert.notEqual(at(top + 2), SNOW);
    } else if (top > 0 && top <= SNOW_LINE && x % 25 === 0) {
      assert.notEqual(at(top + 1), SNOW);
    }
  }
  assert.ok(capped > 0, 'expected a peak above the snow line');
});
test('generation is deterministic, seeded and handles negative coordinates', () => {
  const p = { x: -1, y: 0, z: -1 };
  const a = new WorldStore(42);
  const b = new WorldStore(42);
  a.getRegion({ x: 0, y: 0, z: 0 });
  assert.deepEqual(a.getRegion(p), b.getRegion(p));
  assert.notDeepEqual(generateRegion(p, 42), generateRegion(p, 123));
  assert.ok(generateRegion({ x: 0, y: 10, z: 0 }, 42).blocks.every(t => t === EMPTY));
  assert.ok(generateRegion({ x: 0, y: -10, z: 0 }, 42).blocks.every(t => t === 2));
  assert.equal(a.getRegion(p), a.getRegion(p));
});

test('deserts form broad deterministic sand surfaces with sand beneath and no trees', () => {
  for (const [seed, rx, rz] of [[42, -3, 3], [12345, 2, 5]]) {
    const world = new WorldStore(seed);
    const region = world.getRegion({ x: rx, y: 0, z: rz });
    assert.deepEqual(region, generateRegion({ x: rx, y: 0, z: rz }, seed));
    let columns = 0;
    for (let x = rx * 16; x < (rx + 1) * 16; x++) for (let z = rz * 16; z < (rz + 1) * 16; z++) {
      const top = terrainHeight(x, z, seed);
      if (world.getBlock({ x, y: top, z }) !== SAND) continue;
      columns++;
      for (let depth = 1; depth <= 3; depth++) assert.equal(world.getBlock({ x, y: top - depth, z }), SAND);
      assert.equal(world.getBlock({ x, y: top - 4, z }), 2);
      assert.equal(isTrunk(x, z, seed), false);
      assert.notEqual(bushBlocks(x, z, seed).get(top + 1), BUSH_STEM);
    }
    assert.ok(columns > 100, 'a desert should cover a broad contiguous area');
    assert.equal(world.getBlock({ x: 0, y: terrainHeight(0, 0, seed), z: 0 }), 0, 'spawn remains grass');
  }
  assert.notDeepEqual(generateRegion({ x: -3, y: 0, z: 3 }, 42), generateRegion({ x: -3, y: 0, z: 3 }, 12345));
});

test('saved regions retain their blocks while unexplored regions generate sand', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-desert-save-'));
  const filename = path.join(directory, 'world.gz');
  t.after(async () => { await unlink(filename).catch(() => {}); await rmdir(directory); });
  const world = new WorldStore(42);
  const saved = world.getRegion({ x: -3, y: 0, z: 3 });
  saved.blocks.fill(1);
  await world.save(filename);
  const restored = await WorldStore.load(filename, 99);
  assert.deepEqual(restored.getRegion({ x: -3, y: 0, z: 3 }).blocks, saved.blocks);
  assert.ok(restored.getRegion({ x: -2, y: 0, z: 3 }).blocks.some(type => type === SAND));
});

test('NPC stock retains sparse object definition IDs across world saves', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-world-object-ids-'));
  const filename = path.join(directory, 'world.gz');
  t.after(async () => { await unlink(filename).catch(() => {}); await rmdir(directory); });
  const world = new WorldStore(7);
  const home = { entity: 'shopkeeper', y: 40, minX: 0, maxX: 2, minZ: 0, maxZ: 2, spawnX: 1, spawnZ: 1,
    stock: [{ id: 1, object: 1000, cost: 5 }],
    initialStock: [{ id: 1, object: 1000, cost: 5 }, { id: 2, object: 32767, cost: 0 }] };
  world.addNpcHome(home);
  await world.save(filename);
  const restored = await WorldStore.load(filename, 7);
  assert.deepEqual(restored.npcHomes, [home]);
});

test('saves and restores all generated regions; corrupt files are not overwritten', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-world-'));
  const filename = path.join(directory, 'world.gz');
  t.after(async () => { await unlink(filename).catch(() => {}); await rmdir(directory); });
  const original = await WorldStore.load(filename, 17);
  const region = original.getRegion({ x: -2, y: 0, z: 4 });
  await original.save(filename);
  const restored = await WorldStore.load(filename, 99);
  assert.equal(restored.seed, 17);
  assert.equal(restored.size, 1);
  assert.deepEqual(restored.getRegion(region), region);
  await restored.save(filename);
  await writeFile(filename, 'not a valid world');
  await assert.rejects(() => WorldStore.load(filename, 17));
  assert.equal(await readFile(filename, 'utf8'), 'not a valid world');
});
