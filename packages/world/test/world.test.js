import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { World } from '../index.js';

test('stores, replaces and removes blocks at integer coordinates', () => {
  const world = new World().set(-1, 0, 3, 0).set(1, 0, 3, 2);
  assert.equal(world.get(-1, 0, 3), 0);
  assert.equal(world.get(0, 0, 3), undefined);
  world.set(-1, 0, 3, 5);
  assert.equal(world.size, 2);
  assert.equal(world.get(-1, 0, 3), 5);
  assert.equal(world.delete(1, 0, 3), true);
  assert.equal(world.delete(1, 0, 3), false);
  assert.equal(world.size, 1);
});

test('round-trips JSON without exposing stored blocks', () => {
  const original = new World().set(-2, 1, 0, 3).set(0, 0, 0, 0);
  const copy = World.fromJSON(JSON.parse(JSON.stringify(original)));
  const blocks = [...copy];
  assert.deepEqual(blocks, [...original]);
  blocks[0].type = 99;
  assert.equal(copy.get(-2, 1, 0), 3);
});

test('rejects invalid coordinates, types and serialized data', () => {
  const world = new World();
  for (const value of [0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => world.set(value, 0, 0, 1), TypeError);
    assert.throws(() => world.get(0, value, 0), TypeError);
    assert.throws(() => world.set(0, 0, 0, value), TypeError);
  }
  assert.throws(() => world.set(0, 0, 0, -1), TypeError);
  assert.throws(() => World.fromJSON({ blocks: [null] }), TypeError);
  assert.throws(() => World.fromJSON({}), TypeError);
});
