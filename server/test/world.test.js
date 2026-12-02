import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorldStore, generateRegion } from '../dist/world.js';
import { EMPTY, REGION_SIZE } from '@adv/protocol';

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
