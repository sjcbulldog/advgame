import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EntityCombatStore } from '../dist/combat-state.js';
import { BearSpawnStore } from '../dist/bear-spawns.js';
import { GoldStore } from '../dist/gold.js';

test('entity wounds, kill contributions and respawn deadlines survive a restart', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let state = await EntityCombatStore.open(dir);
  assert.deepEqual(state.ensure('bear:12:34', 10), { health: 10, maxHealth: 10, respawnAt: 0 });
  assert.equal(state.damage('bear:12:34', 4, 'alice', 100, 1000).damage, 4);
  await state.save();
  state = await EntityCombatStore.open(dir);
  assert.equal(state.ensure('bear:12:34', 10).health, 6);
  const killed = state.damage('bear:12:34', 20, 'bob', 200, 1000);
  assert.equal(killed.damage, 6);
  assert.equal(killed.killed, true);
  assert.deepEqual([...killed.contributions], [['alice', 4], ['bob', 6]]);
  assert.equal(state.damage('bear:12:34', 1, 'alice', 201, 1000), undefined);
  await state.save();
  state = await EntityCombatStore.open(dir);
  assert.equal(state.respawn('bear:12:34', 1199), false);
  assert.equal(state.respawn('bear:12:34', 1200), true);
  assert.equal(state.respawn('bear:12:34', 1201), false);
  assert.equal(state.damage('bear:12:34', 1, 'bob', 1201, 1000).contributions.size, 1);
});

test('combat state rejects corrupted saved data rather than silently respawning entities', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-corrupt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const entity of [
    { key: 'bear:1', health: 0, maxHealth: 10, respawnAt: 0, contributions: [] },
    { key: 'bear:1', health: 9, maxHealth: 10, respawnAt: 0, contributions: [['a', 2]] },
    { key: 'bear:1', health: 9, maxHealth: 10, respawnAt: 0, contributions: [['a', 1], ['a', 1]] }
  ]) {
    await writeFile(path.join(dir, 'combat.json'), JSON.stringify({ version: 1, entities: [entity] }));
    await assert.rejects(() => EntityCombatStore.open(dir), /Invalid combat/);
  }
});

test('bear spawn IDs persist independently of candidate order and terrain changes', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-bear-spawns-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let spawns = await BearSpawnStore.open(dir);
  const first = { rx: -1, rz: 2, x: -0.5, y: 8, z: 32.5, heading: 0 };
  const second = { rx: 1, rz: 2, x: 16.5, y: 8, z: 32.5, heading: 1 };
  const one = spawns.ensure(first), two = spawns.ensure(second);
  assert.notEqual(one.id, two.id);
  await spawns.save();
  spawns = await BearSpawnStore.open(dir);
  assert.deepEqual(spawns.ensure({ ...first, x: -1.5 }), one, 'a changed candidate cannot move a registered spawn');
  assert.deepEqual(spawns.ensure(second), two);
  assert.deepEqual(spawns.find(one.id), one);
  assert.deepEqual(spawns.near({ x: 0, y: 0, z: 2 }).map(spawn => spawn.id), [one.id, two.id]);
  assert.throws(() => spawns.ensure({ ...second, rx: 3 }), /Invalid bear spawn/);
  await writeFile(path.join(dir, 'bears.json'), JSON.stringify({ version: 1, nextId: 3, spawns: [one, { ...two, id: one.id }] }));
  await assert.rejects(() => BearSpawnStore.open(dir), /Invalid bear spawn/);
});

test('gold drops preserve location and partial pickups across restart', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-gold-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let gold = await GoldStore.open(dir);
  const drop = gold.add({ x: -17, y: 40, z: 5 }, 10);
  assert.deepEqual(gold.near({ x: -2, y: 2, z: 0 }, 0), [drop]);
  assert.equal(gold.take(drop.id, 4), true);
  await gold.save();
  gold = await GoldStore.open(dir);
  assert.equal(gold.near({ x: -2, y: 2, z: 0 }, 0)[0].amount, 6);
  assert.equal(gold.take(drop.id, 7), false);
  assert.equal(gold.take(drop.id, 6), true);
  assert.deepEqual(gold.near({ x: -2, y: 2, z: 0 }, 0), []);
  await gold.save();
  await writeFile(path.join(dir, 'gold.json'), JSON.stringify({ version: 1, nextId: 2, drops: [{ ...drop, amount: 0 }] }));
  await assert.rejects(() => GoldStore.open(dir), /Invalid gold/);
});
