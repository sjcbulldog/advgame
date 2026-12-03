import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorldClock, parseGameTime } from '../dist/clock.js';

test('settime accepts HH:MM, bare hours and names but rejects invalid times', () => {
  assert.equal(parseGameTime('06:00'), 900);
  assert.equal(parseGameTime(' 12 '), 1800);
  assert.equal(parseGameTime('noon'), 1800);
  assert.equal(parseGameTime('23:59'), (23 + 59 / 60) * 150);
  for (const bad of ['', '24:00', '12:60', 'later', '1:2']) assert.equal(parseGameTime(bad), undefined);
});

test('clock runs, can be set, and persists in the world directory', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clock-'));
  try {
    const clock = await WorldClock.open(dir);
    clock.set(1800);
    assert.ok(clock.now() >= 1800 && clock.now() < 1802);
    assert.equal(clock.format().slice(0, 2), '12');
    await clock.save();
    const reopened = await WorldClock.open(dir);
    assert.ok(reopened.now() >= 1800 && reopened.now() < 1805);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
