import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { World, BED_BASE, isBed, bedType, bedParts, bedPartner, blockTools, matchesTool } from '../index.js';

test('bed blocks encode head, axis and head direction and find their other half', () => {
  const foot = bedType(false, 1, true), head = bedType(true, 1, true);
  assert.deepEqual([foot, head], [BED_BASE + 6, BED_BASE + 7]);
  assert.deepEqual(bedParts(head), { head: true, axis: 1, headPositive: true });
  assert.deepEqual(bedPartner(foot, { x: 3, y: 4, z: 5 }), { x: 3, y: 4, z: 6 });
  assert.deepEqual(bedPartner(head, { x: 3, y: 4, z: 6 }), { x: 3, y: 4, z: 5 });
  assert.deepEqual(bedPartner(bedType(false, 0, false), { x: 3, y: 4, z: 5 }), { x: 2, y: 4, z: 5 });
  assert.equal(isBed(BED_BASE - 1), false);
  assert.equal(isBed(BED_BASE + 8), false);
});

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

test('catalog tools match types and placed objects inherit their rules', () => {
  const blocks = [{ id: 0, tools: 'axe, shovel' }, { id: BED_BASE, tools: 'pickaxe' }];
  const objects = [{ type: 'bed', tools: 'axe,hammer' }];
  assert.ok(matchesTool(blockTools(0, blocks, objects), 'axe'));
  assert.ok(matchesTool(blockTools(0, blocks, objects), 'shovel'));
  assert.equal(matchesTool(blockTools(0, blocks, objects), 'pickaxe'), false);
  assert.equal(blockTools(BED_BASE, blocks, objects), 'pickaxe');
  assert.equal(blockTools(BED_BASE + 1, blocks, objects), 'axe,hammer');
  assert.equal(matchesTool(blockTools(5, blocks, objects), 'axe'), false);
  assert.equal(matchesTool(undefined, undefined), false);
});
