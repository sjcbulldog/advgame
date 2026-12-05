import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { dropMobItem, rollNpcGold } from '../dist/combat-loot.js';

test('NPC purses cover 1 through 10 gold and reject invalid randomness', () => {
  assert.equal(rollNpcGold(() => 0), 1);
  assert.equal(rollNpcGold(() => 0.999999), 10);
  for (const value of [-1, 1, NaN, Infinity]) assert.throws(() => rollNpcGold(() => value), /Invalid loot/);
});

test('mob loot has a 25 percent boundary and selects only ordinary tools or torches', () => {
  const defs = ['sword', 'door', 'hammer', 'sign', 'torch', 'snowcap'].map((type, index) => ({ id: 1000 - index * 100, type }));
  const created = [];
  const objects = { createItem: (...args) => { created.push(args); return true; } };
  const at = { x: 1, y: 2, z: 3 };
  assert.equal(dropMobItem(objects, defs, at, () => 0.25), false);
  for (const [chance, selection] of [[0, 0], [0.249999, 0.999999]]) {
    const samples = [chance, selection];
    assert.equal(dropMobItem(objects, defs, at, () => samples.shift()), true);
  }
  assert.deepEqual(created, [[800, { at }], [600, { at }]], 'loot uses catalog IDs and has no custom labels or quest identity');
  assert.equal(dropMobItem(objects, [{ type: 'sword' }], at, () => { throw new Error('must not roll'); }), false);
  assert.throws(() => dropMobItem({ createItem: () => false }, defs, at, () => 0), /Cannot create mob loot/);
});
