import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Vampires } from '../dist/vampires.js';
import { terrainHeight } from '../dist/world.js';

const center = { x: 0, y: 0, z: 0 };

test('vampires spawn deterministically on terrain and wander without entering blocks', () => {
  const first = new Vampires(42);
  const second = new Vampires(42);
  first.update([center], 0);
  second.update([center], 0);
  const initial = first.snapshot(center);
  assert.ok(initial.length > 0 && initial.length <= 25);
  assert.deepEqual(initial, second.snapshot(center));
  for (const actor of initial) {
    assert.ok(actor.y >= terrainHeight(Math.floor(actor.x), Math.floor(actor.z), 42) + 1);
  }
  for (let i = 0; i < 400; i++) {
    first.update([center], 0.05);
    for (const actor of first.snapshot(center)) {
      for (const x of [Math.floor(actor.x - 0.35 + 1e-7), Math.floor(actor.x + 0.35 - 1e-7)]) {
        for (const z of [Math.floor(actor.z - 0.35 + 1e-7), Math.floor(actor.z + 0.35 - 1e-7)]) {
          assert.ok(actor.y + 1e-7 >= terrainHeight(x, z, 42) + 1, 'feet must stay above solid terrain');
        }
      }
    }
  }
  assert.ok(first.snapshot(center).some(actor => {
    const old = initial.find(item => item.id === actor.id);
    return Math.hypot(actor.x - old.x, actor.z - old.z) > 0.1;
  }));
  first.update([], 0);
  assert.deepEqual(first.snapshot(center), []);
});

test('population is globally bounded and snapshots are shared across overlapping views', () => {
  const vampires = new Vampires(42);
  const centers = Array.from({ length: 64 }, (_, x) => ({ x: x * 5, y: 0, z: 0 }));
  vampires.update(centers, 0);
  const actors = centers.flatMap(center => vampires.snapshot(center));
  assert.equal(new Set(actors.map(actor => actor.id)).size, 128);
  assert.deepEqual(vampires.snapshot(center), vampires.snapshot({ ...center }));
  vampires.update([{ x: -30, y: 0, z: -30 }], 0);
  assert.deepEqual(vampires.snapshot(center), []);
});
