import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CombatRecovery, FISTS, levelForXp, parseCombatEntity, parseWeapon, resolveAttack, splitXp } from '../dist/combat.js';
import { PlayerStatsStore } from '../dist/stats.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const abilities = { strength: 16, dexterity: 12, constitution: 14, intelligence: 10, wisdom: 10, charisma: 10 };
const sequence = (...values) => () => {
  assert.ok(values.length, 'unexpected dice roll');
  return values.shift();
};

test('recovery waits after damage and does not accelerate for duplicate sessions', () => {
  const recovery = new CombatRecovery();
  recovery.connected('1', 1000);
  recovery.connected('1', 2000);
  assert.equal(recovery.due('1', 10999), false);
  assert.equal(recovery.due('1', 11000), true);
  assert.equal(recovery.due('1', 11000), false);
  recovery.damaged('1', 12000);
  assert.equal(recovery.due('1', 21999), false);
  assert.equal(recovery.due('1', 22000), true);
  assert.equal(recovery.due('1', 27000), true);
  recovery.disconnected('1');
  recovery.connected('1', 40000);
  assert.equal(recovery.due('1', 49999), false);
});

test('healing respects maximum health and never revives a dead player', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-heal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stats = await PlayerStatsStore.open(directory, () => 0.5);
  const max = stats.get('1').maxHealth;
  stats.damage('1', 2);
  assert.equal(stats.heal('1', 1), max - 1);
  assert.equal(stats.heal('1', 10), max);
  stats.damage('1', max);
  assert.equal(stats.heal('1', 1), 0);
  await stats.save();
});

test('D&D attacks use ability modifiers, defense, damage dice, misses and critical hits', () => {
  assert.deepEqual(resolveAttack(abilities, abilities, FISTS, 1, sequence(0)), { roll: 1, hit: false, critical: false, damage: 0 });
  assert.deepEqual(resolveAttack(abilities, abilities, FISTS, 1, sequence(0.35, 0)), { roll: 8, hit: true, critical: false, damage: 4 });
  assert.deepEqual(resolveAttack(abilities, abilities, FISTS, 1, sequence(0.95, 0, 0.5)), { roll: 20, hit: true, critical: true, damage: 6 });
  const weak = { ...abilities, strength: 1 };
  assert.equal(resolveAttack(weak, abilities, FISTS, 1, sequence(0.95, 0, 0)).damage, 1);
  assert.equal(resolveAttack(abilities, abilities, FISTS, 3, sequence(0.3, 0)).hit, true);
  assert.throws(() => resolveAttack(abilities, abilities, FISTS, 1, () => 1));
});

test('combat definitions validate finite bounded attributes and weapons', () => {
  const entity = { abilities, maxHealth: 16, attack: FISTS, speed: 2, detectionRange: 12, respawnMs: 120000, xp: 25, gold: 3 };
  assert.equal(parseCombatEntity(true, entity).mob, true);
  for (const invalid of [{ ...FISTS, reach: Infinity }, { ...FISTS, sides: 1 }, { ...FISTS, cooldownMs: -1 }, { ...FISTS, ability: 'wisdom' }]) {
    assert.throws(() => parseWeapon(invalid));
  }
  assert.throws(() => parseCombatEntity('true', entity));
  assert.throws(() => parseCombatEntity(true, { ...entity, abilities: { ...abilities, strength: 31 } }));
  assert.throws(() => parseCombatEntity(true, { ...entity, xp: -1 }));
});

test('XP levels and contribution allocation are deterministic and preserve the reward', () => {
  assert.equal(levelForXp(0), 1);
  assert.equal(levelForXp(99), 1);
  assert.equal(levelForXp(100), 2);
  assert.equal(levelForXp(300), 3);
  assert.deepEqual([...splitXp(7, new Map([['b', 1], ['a', 1], ['c', 2]]))], [['a', 2], ['b', 2], ['c', 3]]);
  assert.deepEqual([...splitXp(10, new Map())], []);
  assert.throws(() => splitXp(10, new Map([['a', 0]])));
});

test('progression migrates existing stats and survives reopening without reviving dead players', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-stats-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const original = { ...abilities, health: 0, maxHealth: 14, gold: 9 };
  await writeFile(path.join(directory, 'stats.json'), JSON.stringify({ player: original }));
  const stats = await PlayerStatsStore.open(directory);
  assert.deepEqual(stats.get('player'), original);
  assert.deepEqual(stats.progression('player'), { xp: 0, level: 1 });
  assert.equal(stats.addXp('player', 300), true);
  assert.equal(stats.get('player').health, 0);
  assert.equal(stats.get('player').maxHealth, 18);
  assert.equal(stats.addXp('player', 0x100000000), false);
  await stats.save();
  const restored = await PlayerStatsStore.open(directory);
  assert.deepEqual(restored.progression('player'), { xp: 300, level: 3 });
  assert.equal(restored.get('player').maxHealth, 18);
  assert.equal(restored.get('player').gold, 9);
});
