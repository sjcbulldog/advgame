import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorldStore, generateRegion } from '../dist/world.js';
import { EMPTY } from '@adv/protocol';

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
