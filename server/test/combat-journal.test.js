import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CombatJournal } from '../dist/combat-journal.js';
import { EntityCombatStore } from '../dist/combat-state.js';
import { PlayerStatsStore } from '../dist/stats.js';
import { ObjectStore } from '../dist/objects.js';
import { PlayerPositions } from '../dist/positions.js';
import { WorldStore } from '../dist/world.js';
import { dropNpcItems } from '../dist/combat-inventory.js';
import { GoldStore } from '../dist/gold.js';

test('combat transactions serialize with normal saves and copy their snapshots', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = await CombatJournal.open(dir);
  const data = Buffer.from('new objects');
  const first = journal.write({ file: 'stats.json', data: Buffer.from('old stats') });
  const commit = journal.commit([{ file: 'objects.json', data }, { file: 'stats.json', data: Buffer.from('new stats') }]);
  data.fill(0);
  const after = journal.write({ file: 'stats.json', data: Buffer.from('later stats') });
  await Promise.all([first, commit, after]);
  assert.equal(await readFile(path.join(dir, 'objects.json'), 'utf8'), 'new objects');
  assert.equal(await readFile(path.join(dir, 'stats.json'), 'utf8'), 'later stats');
  await assert.rejects(() => readFile(path.join(dir, 'combat-transaction.json')), { code: 'ENOENT' });
  assert.throws(() => journal.commit([{ file: '..\\other', data: Buffer.from('x') }]), /Invalid/);
  assert.throws(() => journal.commit([{ file: 'stats.json', data }, { file: 'stats.json', data }]), /Invalid/);
});

test('transaction groups the latest synchronous writes and resolves their save promises', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-batch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = await CombatJournal.open(dir);
  const saves = [];
  const done = journal.transaction(() => {
    saves.push(journal.write({ file: 'stats.json', data: Buffer.from('first') }));
    saves.push(journal.write({ file: 'objects.json', data: Buffer.from('objects') }));
    saves.push(journal.write({ file: 'stats.json', data: Buffer.from('last') }));
  });
  await Promise.all([done, ...saves]);
  assert.equal(await readFile(path.join(dir, 'stats.json'), 'utf8'), 'last');
  assert.equal(await readFile(path.join(dir, 'objects.json'), 'utf8'), 'objects');
  assert.throws(() => journal.transaction(() => journal.transaction(() => {})), /Nested/);
});

test('coordinated stores save one consistent transition and retain later updates', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-stores-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = await CombatJournal.open(dir);
  const stats = await PlayerStatsStore.open(dir, () => 0.5, journal);
  const objects = await ObjectStore.open(dir, ['sword'], ['sword'], journal);
  const positions = await PlayerPositions.open(dir, journal);
  const combat = await EntityCombatStore.open(dir, journal);
  const world = new WorldStore(42);
  const worldFile = path.join(dir, 'world.adv.gz');
  world.useJournal(journal, worldFile);
  const initialHealth = stats.get('1').health;
  const saves = [];
  const transition = journal.transaction(() => {
    stats.damage('1', 1);
    objects.createItem(0, { at: { x: 2, y: 4, z: 2 } });
    saves.push(objects.save());
    combat.ensure('bear:0:0', 10);
    combat.damage('bear:0:0', 3, '1', 100, 1000);
    saves.push(combat.save());
    saves.push(positions.save('1', { x: 1.5, y: 5, z: 2.5, heading: 0, walking: false }));
    world.setBlock({ x: 1, y: 5, z: 1 }, 2);
    saves.push(world.save(worldFile));
  });
  stats.damage('1', 1);
  await Promise.all([transition, ...saves, stats.save()]);
  assert.equal((await PlayerStatsStore.open(dir)).get('1').health, initialHealth - 2);
  assert.equal((await ObjectStore.open(dir, ['sword'], ['sword'])).near({ x: 0, y: 0, z: 0 }, 1).length, 1);
  assert.equal((await EntityCombatStore.open(dir)).ensure('bear:0:0', 10).health, 7);
  assert.equal((await PlayerPositions.open(dir)).get('1').x, 1.5);
  assert.equal((await WorldStore.load(worldFile, 0)).getBlock({ x: 1, y: 5, z: 1 }), 2);
});

test('startup replays an interrupted transaction before stores read files', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'stats.json'), 'old stats');
  await writeFile(path.join(dir, 'objects.json'), 'already replaced objects');
  await writeFile(path.join(dir, 'combat-transaction.json'), JSON.stringify({ version: 1, entries: [
    { file: 'objects.json', data: Buffer.from('new objects').toString('base64') },
    { file: 'stats.json', data: Buffer.from('new stats').toString('base64') }
  ] }));
  await CombatJournal.open(dir);
  assert.equal(await readFile(path.join(dir, 'objects.json'), 'utf8'), 'new objects');
  assert.equal(await readFile(path.join(dir, 'stats.json'), 'utf8'), 'new stats');
  await assert.rejects(() => readFile(path.join(dir, 'combat-transaction.json')), { code: 'ENOENT' });
});

test('interrupted NPC death replays stock, inventory, purse and death state together', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-death-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = await CombatJournal.open(dir);
  const objects = await ObjectStore.open(dir, ['sword'], ['sword'], journal);
  const combat = await EntityCombatStore.open(dir, journal);
  const gold = await GoldStore.open(dir, journal);
  const world = new WorldStore(42);
  const worldFile = path.join(dir, 'world.adv.gz');
  world.useJournal(journal, worldFile);
  const home = { entity: 'shopkeeper', y: 1, minX: 0, maxX: 2, minZ: 0, maxZ: 2, spawnX: 1, spawnZ: 1,
    gives: { object: 0, questRef: 'quest-item' }, initialStock: [{ id: 1, object: 0, questRef: 'quest-item' }], gold: 7 };
  world.addNpcHome(home);
  combat.ensure('npc:1', 10);
  await mkdir(worldFile);
  const saves = [];
  const transition = journal.transaction(() => {
    combat.damage('npc:1', 10, 'player', 100, 1000);
    dropNpcItems(world, objects, home, { x: 1, y: 1, z: 1 });
    gold.add({ x: 1, y: 1, z: 1 }, home.gold);
    home.gold = 0;
    saves.push(objects.save(), combat.save(), gold.save(), world.save(worldFile));
    for (const save of saves) void save.catch(() => {});
  });
  await assert.rejects(transition);
  await Promise.allSettled(saves);
  await rmdir(worldFile);
  await CombatJournal.open(dir);
  const restoredWorld = await WorldStore.load(worldFile, 0);
  const restoredObjects = await ObjectStore.open(dir, ['sword']);
  const restoredCombat = await EntityCombatStore.open(dir);
  assert.equal(restoredCombat.ensure('npc:1', 10).respawnAt, 1100);
  assert.deepEqual(restoredWorld.npcHomes[0].stock, []);
  assert.equal(restoredWorld.npcHomes[0].gives, undefined);
  assert.equal(restoredWorld.npcHomes[0].gold, 0);
  assert.equal((await GoldStore.open(dir)).near({ x: 0, y: 0, z: 0 })[0].amount, 7);
  assert.equal(restoredObjects.hasQuestRef('quest-item'), true);
  assert.equal(restoredObjects.near({ x: 0, y: 0, z: 0 }, 1).length, 1);
});

test('interrupted mob death replays health, XP and gold together', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-mob-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = await CombatJournal.open(dir);
  const combat = await EntityCombatStore.open(dir, journal);
  const stats = await PlayerStatsStore.open(dir, () => 0.5, journal);
  const gold = await GoldStore.open(dir, journal);
  const objects = await ObjectStore.open(dir, ['hammer'], ['hammer'], journal);
  combat.ensure('bear:0:0', 5);
  stats.get('1');
  await stats.save();
  await mkdir(path.join(dir, 'gold.json'));
  const saves = [];
  const transition = journal.transaction(() => {
    combat.damage('bear:0:0', 5, '1', 100, 1000);
    stats.addXp('1', 30);
    gold.add({ x: 1, y: 1, z: 1 }, 3);
    objects.createItem(0, { at: { x: 1, y: 1, z: 1 } });
    saves.push(combat.save(), stats.save(), gold.save(), objects.save());
    for (const save of saves) void save.catch(() => {});
  });
  await assert.rejects(transition);
  await Promise.allSettled(saves);
  await rmdir(path.join(dir, 'gold.json'));
  await CombatJournal.open(dir);
  assert.equal((await EntityCombatStore.open(dir)).ensure('bear:0:0', 5).respawnAt, 1100);
  assert.equal((await PlayerStatsStore.open(dir)).progression('1').xp, 30);
  assert.equal((await GoldStore.open(dir)).near({ x: 0, y: 0, z: 0 })[0].amount, 3);
  assert.equal((await ObjectStore.open(dir, ['hammer'])).near({ x: 0, y: 0, z: 0 })[0].def, 0);
});

test('corrupt recovery journals never replace valid save files', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-invalid-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'stats.json'), 'original');
  await writeFile(path.join(dir, 'combat-transaction.json'), JSON.stringify({ version: 1, entries: [
    { file: 'stats.json', data: Buffer.from('bad').toString('base64') },
    { file: '..\\outside.json', data: 'eA==' }
  ] }));
  await assert.rejects(() => CombatJournal.open(dir), /Invalid/);
  assert.equal(await readFile(path.join(dir, 'stats.json'), 'utf8'), 'original');
});

test('a failed transaction blocks later saves and is replayed after its cause is removed', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = await CombatJournal.open(dir);
  await mkdir(path.join(dir, 'objects.json'));
  await assert.rejects(() => journal.commit([
    { file: 'stats.json', data: Buffer.from('new stats') },
    { file: 'objects.json', data: Buffer.from('new objects') }
  ]));
  await assert.rejects(() => journal.write({ file: 'stats.json', data: Buffer.from('unsafe later save') }));
  assert.equal(await readFile(path.join(dir, 'stats.json'), 'utf8'), 'new stats');
  await assert.rejects(() => CombatJournal.open(dir));
  await rmdir(path.join(dir, 'objects.json'));
  await CombatJournal.open(dir);
  assert.equal(await readFile(path.join(dir, 'objects.json'), 'utf8'), 'new objects');
  assert.equal(await readFile(path.join(dir, 'stats.json'), 'utf8'), 'new stats');
});

test('a failed ordinary save does not prevent subsequent saves', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-combat-save-retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = await CombatJournal.open(dir);
  await mkdir(path.join(dir, 'objects.json'));
  await assert.rejects(() => journal.write({ file: 'objects.json', data: Buffer.from('objects') }));
  await rmdir(path.join(dir, 'objects.json'));
  await journal.write({ file: 'objects.json', data: Buffer.from('retried') });
  assert.equal(await readFile(path.join(dir, 'objects.json'), 'utf8'), 'retried');
});
