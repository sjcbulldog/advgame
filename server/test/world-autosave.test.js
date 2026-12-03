import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorldStore } from '../dist/world.js';
import { startWorldAutosave } from '../dist/world-autosave.js';

test('periodically saves new world changes to the backing file without waiting for shutdown', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-world-autosave-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'world.adv.gz');
  const world = new WorldStore(42);
  const at = { x: 0, y: 1, z: 0 };
  let write;
  let calls = 0;
  const autosave = startWorldAutosave({
    save(file) { calls++; write = world.save(file); return write; }
  }, filename);
  t.after(() => autosave.stop());
  world.setBlock(at, 28);
  t.mock.timers.tick(59_999);
  assert.equal(calls, 0);
  t.mock.timers.tick(1);
  await write;
  assert.equal((await WorldStore.load(filename, 0)).getBlock(at), 28);
  world.setBlock(at, 1);
  t.mock.timers.tick(60_000);
  await write;
  assert.equal(calls, 2);
  assert.equal((await WorldStore.load(filename, 0)).getBlock(at), 1);
  await autosave.stop();
  world.setBlock(at, 2);
  await world.save(filename);
  assert.equal((await WorldStore.load(filename, 0)).getBlock(at), 2);
  t.mock.timers.tick(120_000);
  assert.equal(calls, 2);
});

test('slow or failed autosaves do not overlap, stop waits for them, and failures are retried', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let calls = 0;
  let release;
  const errors = [];
  const autosave = startWorldAutosave({
    save() {
      calls++;
      if (calls === 1) return Promise.reject(new Error('disk full'));
      return new Promise(resolve => { release = resolve; });
    }
  }, 'world.gz', error => errors.push(error.message));
  t.after(() => autosave.stop());
  t.mock.timers.tick(60_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ['disk full']);
  t.mock.timers.tick(60_000);
  assert.equal(calls, 2);
  t.mock.timers.tick(180_000);
  assert.equal(calls, 2);
  let stopped = false;
  const stopping = autosave.stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await stopping;
  assert.equal(stopped, true);
  t.mock.timers.tick(120_000);
  assert.equal(calls, 2);
});
