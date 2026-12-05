import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { encodeEquip, decodeEquipment, emptyEquipment } from '@adv/protocol';
import { decodeMobDefeated, bedType, chestType, decodeChestContents, encodeChestMove } from '@adv/protocol';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { Decoder, Opcode, frame, encodeLogin, encodePosition, decodeRegion, decodeTextures, decodeEntities, decodeActors, decodeWelcome, encodePlayerState, decodePlayerState, decodeWorldObjects, decodeInventory, decodeObjectDefs, encodeHit, encodePlace, encodePlaceSign, encodeHitSign, decodeSigns, decodeBlockChange, encodeHold, decodeHold, decodeNpcSay, decodeNpcInventory, encodeNpcPurchase, encodeNpcGive, decodeQuests, encodeSelectQuest, decodeObjectLabels, decodeStats, EMPTY, BLOCK_DEF, HITS_TO_BREAK, MAX_INVENTORY } from '@adv/protocol';
import { startServer } from '../dist/server.js';
import { WorldStore } from '../dist/world.js';
import { ObjectStore } from '../dist/objects.js';
import { Npcs, npcCombatKey } from '../dist/npcs.js';
import { PlayerStatsStore } from '../dist/stats.js';
import { QuestProgress } from '../dist/quest-progress.js';
import { CombatJournal } from '../dist/combat-journal.js';
import { EntityCombatStore } from '../dist/combat-state.js';
import { BearSpawnStore } from '../dist/bear-spawns.js';
import { GoldStore } from '../dist/gold.js';
import { PlayerPositions } from '../dist/positions.js';
import { loadTextures } from '../dist/resources.js';
import { mkdir, mkdtemp, readFile, writeFile, rm, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CombatTargetKind, encodeCombatTarget, decodeCombatResult, decodeCombatEvent, decodeCombatHealth, decodeGoldDrops, decodeProgression } from '@adv/protocol';

async function peer(port) {
  const socket = createConnection({ port, host: '127.0.0.1' });
  const decoder = new Decoder();
  const messages = [];
  const waiting = [];
  socket.on('error', () => {});
  socket.on('data', data => {
    for (const message of decoder.push(data)) {
      if (waiting.length) waiting.shift()(message);
      else messages.push(message);
    }
  });
  await once(socket, 'connect');
  return {
    socket,
    next: () => messages.length ? Promise.resolve(messages.shift()) : new Promise(resolve => waiting.push(resolve))
  };
}

const auth = async (login, password) =>
  login === 'alice' && password === 'correct' ? { id: '1', displayName: 'Alice' } : null;
const textures = {
  blocks: [{ id: 0, png: Buffer.from([1, 2, 3]), tools: 'shovel' },
    ...[{ id: 1, tools: 'shovel' }, { id: 7, tools: 'hammer' }, { id: 11, tools: 'pickaxe' },
      { id: 28, tools: 'shovel' }].map(block => ({ ...block, png: Buffer.from([1]) }))],
  entities: [{ name: 'player', type: 'human', png: Buffer.from([4, 5]) },
    { name: 'vampire', type: 'human', png: Buffer.from([6, 7]) }]
};

test('equipment enforces catalog slots for objects and blocks, swaps, persists and synchronizes sessions', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-equip-server-'));
  const names = ['cap', 'tool', 'shirt', 'pants', 'default'];
  const objects = await ObjectStore.open(directory, names, names.map(() => 'hammer'));
  for (const def of [0, 0, 1, 2, 3, 4]) objects.createItem(def, { userId: '1' });
  objects.createItem(0, { userId: '2' });
  objects.createBlock(0, '1');
  objects.createBlock(2, '1');
  const service = await startServer({ world: new WorldStore(7), objects, port: 0, authenticate: auth,
    textures: { ...textures,
      blocks: [{ ...textures.blocks[0], equip: 'head' }, { id: 2, png: Buffer.from([1]), equip: 'feet' }],
      objects: names.map((name, index) => ({ name, type: 'hammer', png: Buffer.from([1]),
        ...(['head', 'hands', 'torso', 'trunk'][index] ? { equip: ['head', 'hands', 'torso', 'trunk'][index] } : {}) })) } });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const peers = [await peer(service.port), await peer(service.port)];
  const equipment = async (p, predicate) => {
    for (;;) {
      const message = await p.next();
      if (message.opcode === Opcode.Equipment) {
        const slots = decodeEquipment(message.body);
        if (predicate(slots)) return slots;
      }
    }
  };
  for (const p of peers) {
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    assert.deepEqual(await equipment(p, () => true), emptyEquipment());
  }
  const equip = async (slot, item) => {
    peers[0].socket.write(frame(Opcode.Equip, 5, encodeEquip(slot, item)));
    const snapshots = await Promise.all(peers.map(p => equipment(p, slots => slots[slot] === item)));
    assert.deepEqual(snapshots[0], snapshots[1]);
  };
  for (const [slot, id] of [['head', 1], ['head', 2], ['head', 8], ['hands', 3],
    ['hands', 6], ['torso', 4], ['trunk', 5], ['feet', 9]]) await equip(slot, id);
  assert.equal(objects.inventory('1').length, 8);
  const expected = { head: 8, hands: 6, torso: 4, trunk: 5, feet: 9 };
  assert.deepEqual(objects.equipment('1'), expected);
  await objects.save();
  assert.deepEqual((await ObjectStore.open(directory, names)).equipment('1'), expected);
  const p = peers[0];
  for (const [slot, item] of [['hands', 1], ['head', 6], ['head', 7], ['feet', 999]]) {
    p.socket.write(frame(Opcode.Equip, 6, encodeEquip(slot, item)));
  }
  p.socket.write(frame(Opcode.Hold, 7, encodeHold(1)));
  p.socket.write(frame(Opcode.GetRegion, 8, encodePosition({ x: 0, y: 2, z: 0 })));
  while ((await p.next()).opcode !== Opcode.Region) {}
  assert.deepEqual(objects.equipment('1'), expected, 'rejects wrong slots, unowned items, and legacy Hold bypass');
  await equip('torso', 0);
  assert.equal(objects.inventory('1').length, 8);
  assert.equal(objects.equipment('1').torso, 0);
});

test('sparse unordered object IDs persist across catalog reorder and synchronize every connected session', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-addinv-'));
  const journal = await CombatJournal.open(directory);
  const names = ['hammer', 'pickaxe'];
  const ids = [1000, 7];
  const objects = await ObjectStore.open(directory, names, names, journal, ids);
  const service = await startServer({ world: new WorldStore(7), objects, journal, port: 0,
    authenticate: (login, password) => login === 'bob' ? Promise.resolve({ id: '2', displayName: 'Bob' }) : auth(login, password),
    textures: { ...textures, blocks: [...textures.blocks, { id: 2, png: Buffer.from([1]) }],
      objects: names.map((name, index) => ({ id: ids[index], name, type: name, png: Buffer.from([1]) })) } });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const inventory = async (p, count) => {
    for (;;) {
      const message = await p.next();
      if (message.opcode === Opcode.Inventory) {
        const items = decodeInventory(message.body);
        if (items.length === count) return items;
      }
    }
  };
  const sessions = [await peer(service.port), await peer(service.port)];
  for (const p of sessions) {
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    await inventory(p, 0);
  }
  await service.addInventory('1', 'block', 0, 2);
  for (const p of sessions) assert.deepEqual((await inventory(p, 2)).map(item => item.def), [BLOCK_DEF, BLOCK_DEF]);
  await service.addInventory('1', 'object', 7);
  for (const p of sessions) assert.deepEqual((await inventory(p, 3)).map(item => item.def), [BLOCK_DEF, BLOCK_DEF, 7]);
  await service.addInventory('2', 'object', 1000, 3);
  await service.addInventory('2', 'block', 2, 2);
  const bob = await peer(service.port);
  bob.socket.write(frame(Opcode.Login, 1, encodeLogin('bob', 'correct')));
  assert.deepEqual((await inventory(bob, 5)).map(item => item.def), [1000, 1000, 1000, BLOCK_DEF | 2, BLOCK_DEF | 2]);
  const restored = await ObjectStore.open(directory, [...names].reverse(), [...names].reverse(), undefined, [...ids].reverse());
  assert.deepEqual(restored.inventory('1'), objects.inventory('1'));
  assert.deepEqual(restored.inventory('2'), objects.inventory('2'));
  const revision = objects.revision;
  for (const [kind, id] of [['object', 0], ['object', 1], ['object', 2], ['block', 99], ['block', 65535], ['block', 32768],
    ['block', -1], ['object', 0.5], ['object', Number.MAX_SAFE_INTEGER + 1], ['invalid', 0]]) {
    await assert.rejects(() => service.addInventory('1', kind, id), /Unknown block or object ID/);
  }
  for (const kind of ['block', 'object']) {
    const id = kind === 'object' ? 1000 : 0;
    for (const quantity of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(() => service.addInventory('1', kind, id, quantity), /Quantity must be a positive integer/);
    }
    await assert.rejects(() => service.addInventory('1', kind, id, MAX_INVENTORY - 2), /not have enough space/);
  }
  assert.equal(objects.revision, revision);
  await service.addInventory('1', 'object', 1000, MAX_INVENTORY - objects.inventory('1').length);
  for (const kind of ['block', 'object']) {
    await assert.rejects(() => service.addInventory('1', kind, kind === 'object' ? 1000 : 0), /Inventory is full/);
  }
  assert.equal(objects.inventory('1').length, MAX_INVENTORY);
  assert.equal(objects.inventory('2').length, 5);
});

test('gold collection is shared across sessions, persisted, and leaves overflow in the world', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-gold-pickup-'));
  const journal = await CombatJournal.open(directory);
  const gold = await GoldStore.open(directory, journal);
  const stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
  gold.add({ x: 4, y: 40, z: 0 }, 5);
  await gold.save();
  const service = await startServer({ world: new WorldStore(7), authenticate: auth, textures, journal, gold, stats, port: 0 });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const one = await peer(service.port), two = await peer(service.port);
  const waitFor = async (p, opcode, predicate = () => true) => {
    for (;;) { const m = await p.next(); console.log('OP', m.opcode, m.opcode === Opcode.Hold ? decodeHold(m.body) : ''); if (m.opcode === opcode && predicate(m.body)) return m; }
  };
  for (const p of [one, two]) {
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    await waitFor(p, Opcode.Welcome);
    assert.deepEqual(decodeProgression((await waitFor(p, Opcode.Progression)).body), { xp: 0, level: 1 });
    p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false })));
    await waitFor(p, Opcode.GoldDrops, body => decodeGoldDrops(body).length === 1);
  }
  for (const p of [one, two]) p.socket.write(frame(Opcode.Move, 2,
    encodePlayerState({ x: 4.5, y: 40, z: 0.5, heading: 0, walking: false })));
  await waitFor(one, Opcode.Stats, body => decodeStats(body).gold === 15);
  await waitFor(two, Opcode.GoldDrops, body => decodeGoldDrops(body).length === 0);
  assert.equal(stats.get('1').gold, 15);
  assert.deepEqual(gold.near({ x: 0, y: 2, z: 0 }), []);
  stats.addGold('1', 0xffffffff - 2 - 15);
  gold.add({ x: 4, y: 40, z: 0 }, 5);
  await waitFor(one, Opcode.Stats, body => decodeStats(body).gold === 0xffffffff);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 })[0].amount, 3);
  const restoredGold = await GoldStore.open(directory);
  const restoredStats = await PlayerStatsStore.open(directory);
  assert.equal(restoredGold.near({ x: 0, y: 2, z: 0 })[0].amount, 3);
  assert.equal(restoredStats.get('1').gold, 0xffffffff);
});

test('goblins replace saved forest bears with weak combat, persistent deaths, rewards and respawns', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-goblin-combat-'));
  let service;
  t.after(async () => { await service?.close(); await rm(directory, { recursive: true, force: true }); });
  const world = new WorldStore(7);
  for (let x = -2; x <= 5; x++) for (let z = -2; z <= 2; z++) for (let y = 39; y <= 42; y++) {
    world.setBlock({ x, y, z }, y === 39 ? 0 : EMPTY);
  }
  const catalog = await loadTextures();
  const goblin = catalog.entities.find(entity => entity.name === 'goblin');
  goblin.combat = { ...goblin.combat, speed: 0, respawnMs: 1000 };
  catalog.entities.push({ ...goblin, name: 'bear', type: 'bear',
    combat: { ...goblin.combat, maxHealth: 99 } });
  catalog.objects = [{ name: 'test sword', type: 'sword', png: Buffer.from([8]),
    weapon: { dice: 1, sides: 100, ability: 'strength', reach: 2.5, cooldownMs: 100 } },
    { name: 'loot torch', type: 'torch', png: Buffer.from([8]) }];
  let journal, combat, bearSpawns, gold, stats, objects;
  const openStores = async () => {
    journal = await CombatJournal.open(directory);
    combat = await EntityCombatStore.open(directory, journal);
    bearSpawns = await BearSpawnStore.open(directory, journal);
    gold = await GoldStore.open(directory, journal);
    stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
    objects = await ObjectStore.open(directory, ['test sword', 'loot torch'], ['sword', 'torch'], journal);
  };
  const waitFor = async (p, opcode) => {
    for (;;) { const m = await p.next(); if (m.opcode === opcode) return m; }
  };
  const connect = async (x = 1.5) => {
    const p = await peer(service.port);
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    await waitFor(p, Opcode.Welcome);
    p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x, y: 40, z: 0.5, heading: 0, walking: false })));
    p.socket.write(frame(Opcode.GetActors, 3, encodePosition({ x: 0, y: 2, z: 0 })));
    return p;
  };
  const openServer = () => startServer({ world, authenticate: auth, textures: catalog,
    journal, combat, bearSpawns, gold, stats, objects, random: () => 0.7, lootRandom: () => 0, port: 0 });
  await openStores();
  const spawn = bearSpawns.ensure({ rx: 0, rz: 0, x: 2.5, y: 40, z: 0.5, heading: 0 });
  combat.ensure('bear:0:0', 99);
  await Promise.all([bearSpawns.save(), combat.save()]);
  objects.createItem(0, { userId: '1' });
  objects.setHeld('1', objects.inventory('1')[0].id);
  await objects.save();
  service = await openServer();
  const p = await connect();
  assert.ok(decodeActors((await waitFor(p, Opcode.Bears)).body).some(actor => actor.id === spawn.id));
  const entries = decodeCombatHealth((await waitFor(p, Opcode.CombatHealth)).body);
  assert.deepEqual(entries.find(entry => entry.kind === CombatTargetKind.Bear && entry.id === spawn.id),
    { kind: CombatTargetKind.Bear, id: spawn.id, health: 6, maxHealth: 6 });
  const event = decodeCombatEvent((await waitFor(p, Opcode.CombatEvent)).body);
  assert.equal(event.result.damage, 1, 'a normal goblin hit is much weaker than a bear hit');
  p.socket.write(frame(Opcode.Attack, 4, encodeCombatTarget({ kind: CombatTargetKind.Bear, id: spawn.id })));
  assert.equal(decodeCombatResult((await waitFor(p, Opcode.CombatResult)).body).health, 0);
  assert.deepEqual(decodeMobDefeated((await waitFor(p, Opcode.MobDefeated)).body),
    { kind: CombatTargetKind.Bear, id: spawn.id, name: 'goblin', gold: goblin.combat.gold });
  assert.equal(objects.near({ x: 0, y: 2, z: 0 })[0].def, 1, 'random torch drops on the ground');
  assert.equal(stats.progression('1').xp, goblin.combat.xp);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 })[0].amount, goblin.combat.gold);
  await service.close();
  service = undefined;
  await openStores();
  assert.equal(combat.ensure('goblin:0:0', 6).health, 0);
  assert.equal(combat.ensure('bear:0:0', 99).health, 99, 'old bear health is not reused');
  assert.deepEqual(bearSpawns.find(spawn.id), spawn);
  assert.equal(objects.near({ x: 0, y: 2, z: 0 }).length, 1, 'random loot survives restart without duplication');
  service = await openServer();
  const reconnected = await connect(-2.5);
  assert.equal(decodeActors((await waitFor(reconnected, Opcode.Bears)).body).some(actor => actor.id === spawn.id), false);
  const deadline = Date.now() + 3000;
  while (combat.ensure('goblin:0:0', 6).health === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(combat.ensure('goblin:0:0', 6).health, 6);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 }).length, 1);
});

test('idle forest goblins mill about between trees near their spawn', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-goblin-wander-'));
  let service;
  t.after(async () => { await service?.close(); await rm(directory, { recursive: true, force: true }); });
  const world = new WorldStore(7);
  for (let x = -24; x <= 12; x++) for (let z = -10; z <= 10; z++) for (let y = 39; y <= 42; y++) {
    world.setBlock({ x, y, z }, y === 39 ? 0 : EMPTY);
  }
  for (const [x, z] of [[4, 0], [0, 4], [-1, -3], [5, 3]]) for (let y = 40; y <= 42; y++) world.setBlock({ x, y, z }, 1);
  const catalog = await loadTextures();
  const journal = await CombatJournal.open(directory);
  const combat = await EntityCombatStore.open(directory, journal);
  const bearSpawns = await BearSpawnStore.open(directory, journal);
  const gold = await GoldStore.open(directory, journal);
  const stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
  const spawn = bearSpawns.ensure({ rx: 0, rz: 0, x: 2.5, y: 40, z: 0.5, heading: 0 });
  await bearSpawns.save();
  service = await startServer({ world, authenticate: auth, textures: catalog,
    journal, combat, bearSpawns, gold, stats, random: () => 0.7, port: 0 });
  const p = await peer(service.port);
  const waitFor = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await waitFor(Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: -20.5, y: 40, z: 0.5, heading: 0, walking: false })));
  const visited = new Set();
  let farthest = 0;
  for (const deadline = Date.now() + 9000; Date.now() < deadline && (visited.size < 3 || farthest < 1.5);) {
    p.socket.write(frame(Opcode.GetActors, 3, encodePosition({ x: 0, y: 2, z: 0 })));
    const actor = decodeActors((await waitFor(Opcode.Bears)).body).find(actor => actor.id === spawn.id);
    assert.ok(actor);
    assert.ok(Math.hypot(actor.x - spawn.x, actor.z - spawn.z) <= 8, 'goblins stay near their spawn');
    visited.add(`${Math.floor(actor.x)},${Math.floor(actor.z)}`);
    farthest = Math.max(farthest, Math.hypot(actor.x - spawn.x, actor.z - spawn.z));
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  assert.ok(visited.size >= 3 && farthest >= 1.5, `goblin wandered through ${visited.size} cells`);
});

for (const [species, kind, opcode, surface] of [
  ['snake', CombatTargetKind.Snake, Opcode.Snakes, 0],
  ['scorpion', CombatTargetKind.Scorpion, Opcode.Scorpions, 28]
]) test(`${species}s wander, attack weakly and persist combat and loot independently of goblins`, { timeout: 15000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), `adv-${species}-combat-`));
  let service;
  t.after(async () => { await service?.close(); await rm(directory, { recursive: true, force: true }); });
  const world = new WorldStore(7);
  for (let x = -12; x <= 8; x++) for (let z = -6; z <= 6; z++) for (let y = 39; y <= 42; y++) {
    world.setBlock({ x, y, z }, y === 39 ? surface : EMPTY);
  }
  const catalog = await loadTextures();
  const mob = catalog.entities.find(entity => entity.name === species);
  mob.combat = { ...mob.combat, respawnMs: 1500 };
  const goblin = catalog.entities.find(entity => entity.name === 'goblin');
  goblin.combat = { ...goblin.combat, speed: 0, detectionRange: 0 };
  catalog.objects = [{ name: 'sword', type: 'sword', png: Buffer.from([8]),
    weapon: { dice: 1, sides: 100, ability: 'strength', reach: 2.5, cooldownMs: 100 } },
    { name: 'torch', type: 'torch', png: Buffer.from([8]) }];
  let journal, combat, bearSpawns, mobSpawns, gold, stats, objects;
  const openStores = async () => {
    journal = await CombatJournal.open(directory);
    combat = await EntityCombatStore.open(directory, journal);
    bearSpawns = await BearSpawnStore.open(directory, journal);
    mobSpawns = await BearSpawnStore.open(directory, journal, `${species}s.json`);
    gold = await GoldStore.open(directory, journal);
    stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
    objects = await ObjectStore.open(directory, ['sword', 'torch'], ['sword', 'torch'], journal);
  };
  const waitFor = async (p, opcode) => {
    for (;;) { const message = await p.next(); if (message.opcode === opcode) return message; }
  };
  const snapshot = async p => {
    p.socket.write(frame(Opcode.GetActors, 3, encodePosition({ x: 0, y: 2, z: 0 })));
    return decodeActors((await waitFor(p, opcode)).body);
  };
  const connect = async () => {
    const p = await peer(service.port);
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    await waitFor(p, Opcode.Welcome);
    p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: -10.5, y: 40, z: 0.5, heading: 0, walking: false })));
    return p;
  };
  const openServer = () => startServer({ world, authenticate: auth, textures: catalog,
    journal, combat, bearSpawns, [`${species}Spawns`]: mobSpawns, gold, stats, objects, random: () => 0.7, lootRandom: () => 0, port: 0 });
  await openStores();
  const spawn = mobSpawns.ensure({ rx: 0, rz: 0, x: 2.5, y: 40, z: 0.5, heading: 0 });
  const forestSpawn = bearSpawns.ensure({ rx: 0, rz: 0, x: 6.5, y: 40, z: 0.5, heading: 0 });
  assert.equal(spawn.id, forestSpawn.id, 'IDs may overlap because species have separate combat kinds');
  await Promise.all([mobSpawns.save(), bearSpawns.save()]);
  objects.createItem(0, { userId: '1' });
  objects.setHeld('1', objects.inventory('1')[0].id);
  await objects.save();
  service = await openServer();
  const p = await connect();
  let actor = (await snapshot(p)).find(actor => actor.id === spawn.id);
  assert.ok(actor);
  const deadline = Date.now() + 4000;
  while (Math.hypot(actor.x - spawn.x, actor.z - spawn.z) < 0.1 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    actor = (await snapshot(p)).find(actor => actor.id === spawn.id);
  }
  assert.ok(Math.hypot(actor.x - spawn.x, actor.z - spawn.z) >= 0.1, `${species}s move even without a nearby enemy`);
  mob.combat.speed = 0;
  actor = (await snapshot(p)).find(actor => actor.id === spawn.id);
  p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: actor.x - 0.5, y: 40, z: actor.z, heading: 0, walking: false })));
  const attack = decodeCombatEvent((await waitFor(p, Opcode.CombatEvent)).body);
  assert.deepEqual(attack.attacker, { kind, id: spawn.id });
  assert.equal(attack.result.damage, 1);
  p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: actor.x - 2, y: 40, z: actor.z, heading: 0, walking: false })));
  p.socket.write(frame(Opcode.Attack, 4, encodeCombatTarget({ kind, id: spawn.id })));
  assert.equal(decodeCombatResult((await waitFor(p, Opcode.CombatResult)).body).health, 0);
  assert.deepEqual(decodeMobDefeated((await waitFor(p, Opcode.MobDefeated)).body),
    { kind, id: spawn.id, name: species, gold: 1 });
  assert.equal(combat.ensure('goblin:0:0', 6).health, 6);
  assert.equal(stats.progression('1').xp, 5);
  await service.close();
  service = undefined;
  await openStores();
  assert.deepEqual(mobSpawns.find(spawn.id), spawn);
  assert.deepEqual(bearSpawns.find(forestSpawn.id), forestSpawn);
  assert.equal(combat.ensure(`${species}:0:0`, 4).health, 0);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 })[0].amount, 1);
  assert.equal(objects.near({ x: 0, y: 2, z: 0 }).length, 1);
  service = await openServer();
  const reconnected = await connect();
  assert.ok(!(await snapshot(reconnected)).some(actor => actor.id === spawn.id));
  const respawnDeadline = Date.now() + 4000;
  while (combat.ensure(`${species}:0:0`, 4).health === 0 && Date.now() < respawnDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    await snapshot(reconnected);
  }
  assert.equal(combat.ensure(`${species}:0:0`, 4).health, 4);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 }).length, 1);
  assert.equal(objects.near({ x: 0, y: 2, z: 0 }).length, 1);
});

test('bear death shares XP, saves one gold drop, survives restart and respawns', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-bear-combat-'));
  let service;
  t.after(async () => { await service?.close(); await rm(directory, { recursive: true, force: true }); });
  const world = new WorldStore(7);
  for (let x = -2; x <= 5; x++) for (let z = -2; z <= 2; z++) for (let y = 39; y <= 42; y++) {
    world.setBlock({ x, y, z }, y === 39 ? 0 : EMPTY);
  }
  const abilities = { strength: 10, dexterity: 10, constitution: 10, intelligence: 10, wisdom: 10, charisma: 10 };
  const bearDef = { mob: true, abilities, maxHealth: 9, speed: 0, detectionRange: 0, respawnMs: 3000, xp: 11, gold: 7,
    attack: { dice: 1, sides: 2, ability: 'strength', reach: 2, cooldownMs: 1000 } };
  const catalog = { ...textures, entities: [...textures.entities, { name: 'bear', type: 'bear', png: Buffer.from([8]), combat: bearDef }] };
  const authenticate = async (login, password) => password === 'correct' && (login === 'alice' || login === 'bob')
    ? { id: login === 'alice' ? '1' : '2', displayName: login } : null;
  let journal, combat, bearSpawns, gold, stats, objects;
  const openStores = async () => {
    journal = await CombatJournal.open(directory);
    combat = await EntityCombatStore.open(directory, journal);
    bearSpawns = await BearSpawnStore.open(directory, journal);
    gold = await GoldStore.open(directory, journal);
    stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
    objects = await ObjectStore.open(directory, [], [], journal);
  };
  const openServer = () => startServer({ world, authenticate, textures: catalog, journal, combat, bearSpawns, gold, stats, objects, random: () => 0.99, port: 0 });
  const waitFor = async (p, opcode, predicate = () => true) => {
    for (;;) { const m = await p.next(); console.log('OP', m.opcode, m.opcode === Opcode.Hold ? decodeHold(m.body) : ''); if (m.opcode === opcode && predicate(m.body)) return m; }
  };
  const connect = async login => {
    const p = await peer(service.port);
    p.socket.write(frame(Opcode.Login, 1, encodeLogin(login, 'correct')));
    await waitFor(p, Opcode.Welcome);
    p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false })));
    p.socket.write(frame(Opcode.GetActors, 3, encodePosition({ x: 0, y: 2, z: 0 })));
    return p;
  };
  await openStores();
  const spawn = bearSpawns.ensure({ rx: 0, rz: 0, x: 2.5, y: 40, z: 0.5, heading: 0 });
  await bearSpawns.save();
  service = await openServer();
  const alice = await connect('alice');
  assert.ok(decodeActors((await waitFor(alice, Opcode.Bears)).body).some(actor => actor.id === spawn.id));
  const attack = frame(Opcode.Attack, 4, encodeCombatTarget({ kind: CombatTargetKind.Bear, id: spawn.id }));
  alice.socket.write(attack);
  assert.equal(decodeCombatResult((await waitFor(alice, Opcode.CombatResult)).body).damage, 5);
  alice.socket.destroy();
  const bob = await connect('bob');
  await waitFor(bob, Opcode.Bears);
  const observer = await connect('bob');
  await waitFor(observer, Opcode.Bears);
  observer.socket.write(frame(Opcode.GetRegion, 7, encodePosition({ x: 0, y: 2, z: 0 })));
  await waitFor(observer, Opcode.Region);
  bob.socket.write(frame(Opcode.GetActors, 3, encodePosition({ x: 0, y: 2, z: 0 })));
  const health = decodeCombatHealth((await waitFor(bob, Opcode.CombatHealth)).body);
  assert.deepEqual(health.find(entry => entry.kind === CombatTargetKind.Bear && entry.id === spawn.id),
    { kind: CombatTargetKind.Bear, id: spawn.id, health: 4, maxHealth: 9 });
  bob.socket.write(attack);
  assert.equal(decodeCombatResult((await waitFor(bob, Opcode.CombatResult)).body).health, 0);
  assert.equal(decodeMobDefeated((await waitFor(bob, Opcode.MobDefeated)).body).gold, 7);
  assert.equal(decodeMobDefeated((await waitFor(observer, Opcode.MobDefeated)).body).gold, 7, 'every session of a contributor is notified');
  assert.equal(stats.progression('1').xp, 6);
  assert.equal(stats.progression('2').xp, 5);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 })[0].amount, 7);
  await service.close();
  service = undefined;

  await openStores();
  assert.equal(combat.ensure('bear:0:0', 9).health, 0);
  assert.equal(stats.progression('1').xp, 6);
  assert.equal(stats.progression('2').xp, 5);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 }).length, 1);
  service = await openServer();
  const reconnected = await connect('bob');
  assert.equal(decodeActors((await waitFor(reconnected, Opcode.Bears)).body).some(actor => actor.id === spawn.id), false);
  const deadline = Date.now() + 5000;
  while (combat.ensure('bear:0:0', 9).health === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(combat.ensure('bear:0:0', 9).health, 9);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 }).length, 1);
});

test('hostile bear pursues up a ledge, attacks within range, and stops when the player leaves', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-bear-ai-'));
  const journal = await CombatJournal.open(directory);
  const combat = await EntityCombatStore.open(directory, journal);
  const bearSpawns = await BearSpawnStore.open(directory, journal);
  const gold = await GoldStore.open(directory, journal);
  const stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
  const objects = await ObjectStore.open(directory, [], [], journal);
  const world = new WorldStore(7);
  for (let x = -3; x <= 11; x++) for (let z = -3; z <= 3; z++) for (let y = 39; y <= 43; y++) {
    world.setBlock({ x, y, z }, y === 39 || (x >= 4 && y === 40) ? 0 : EMPTY);
  }
  const spawn = bearSpawns.ensure({ rx: 0, rz: 0, x: 0.5, y: 40, z: 0.5, heading: 0 });
  await bearSpawns.save();
  const abilities = { strength: 10, dexterity: 10, constitution: 10, intelligence: 10, wisdom: 10, charisma: 10 };
  const bearDef = { mob: true, abilities, maxHealth: 20, speed: 5, detectionRange: 12, respawnMs: 3000, xp: 0, gold: 0,
    attack: { dice: 1, sides: 2, ability: 'strength', reach: 2, cooldownMs: 1000 } };
  const catalog = { ...textures, entities: [...textures.entities, { name: 'bear', type: 'bear', png: Buffer.from([8]), combat: bearDef }] };
  const service = await startServer({ world, authenticate: auth, textures: catalog, journal, combat, bearSpawns, gold, stats, objects, random: () => 0.99, port: 0 });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const p = await peer(service.port);
  const waitFor = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await waitFor(Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: 7.5, y: 41, z: 0.5, heading: 0, walking: false })));
  p.socket.write(frame(Opcode.GetActors, 3, encodePosition({ x: 0, y: 2, z: 0 })));
  assert.equal(decodeActors((await waitFor(Opcode.Bears)).body).find(actor => actor.id === spawn.id).x, 0.5);
  const before = stats.get('1').health;
  const deadline = Date.now() + 4000;
  while (stats.get('1').health === before && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(stats.get('1').health < before);
  const event = decodeCombatEvent((await waitFor(Opcode.CombatEvent)).body);
  assert.deepEqual(event.attacker, { kind: CombatTargetKind.Bear, id: spawn.id });
  assert.equal(event.role, 2);
  assert.equal(event.result.damage, before - stats.get('1').health);
  p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: 50.5, y: 40, z: 0.5, heading: 0, walking: false })));
  p.socket.write(frame(Opcode.GetRegion, 3, encodePosition({ x: 0, y: 2, z: 0 })));
  await waitFor(Opcode.Region);
  const health = stats.get('1').health;
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.equal(stats.get('1').health, health);
});

test('NPC death drops stock and gifts, survives restart, and restores only non-duplicated quest stock', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-npc-combat-'));
  let service;
  t.after(async () => { await service?.close(); await rm(directory, { recursive: true, force: true }); });
  let journal = await CombatJournal.open(directory);
  let combat = await EntityCombatStore.open(directory, journal);
  let objects = await ObjectStore.open(directory, ['sword'], ['sword'], journal);
  let stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
  let gold = await GoldStore.open(directory, journal);
  let purseRolls = 0;
  const filename = path.join(directory, 'world.adv.gz');
  let world = new WorldStore(7);
  world.useJournal(journal, filename);
  for (let x = 0; x <= 2; x++) for (let z = 0; z <= 3; z++) {
    for (let y = 39; y <= 42; y++) world.setBlock({ x, y, z }, y === 39 ? 0 : EMPTY);
  }
  const stock = [{ id: 1, object: 0, label: 'Quest sword', questRef: 'quest-sword' }, { id: 2, object: 0, label: 'Ordinary' }];
  const home = { entity: 'shopkeeper', y: 40, minX: 0, maxX: 0, minZ: 2, maxZ: 2, spawnX: 0, spawnZ: 2,
    questRef: 'shop', stock: stock.map(item => ({ ...item })), initialStock: stock.map(item => ({ ...item })) };
  world.addNpcHome(home);
  assert.equal(objects.createItem(0, { userId: '2' }, 'Gift', 'gift-ref'), true);
  objects.giveNpc('2', objects.inventory('2')[0].id, 1, stock.map(item => item.id));
  await Promise.all([world.save(filename), objects.save()]);
  const abilities = { strength: 10, dexterity: 10, constitution: 10, intelligence: 10, wisdom: 10, charisma: 10 };
  const npcDef = { mob: false, abilities, maxHealth: 1,
    attack: { dice: 1, sides: 2, ability: 'strength', reach: 2.5, cooldownMs: 1000 },
    speed: 0, detectionRange: 0, respawnMs: 2000, xp: 0, gold: 0 };
  const catalog = { ...textures,
    entities: [...textures.entities, { name: 'shopkeeper', type: 'human', png: Buffer.from([8]), combat: npcDef }],
    objects: [{ name: 'sword', type: 'sword', png: Buffer.from([9]) }] };
  const open = async () => {
    const npcs = new Npcs(world, name => catalog.entities.findIndex(entity => entity.name === name), type => type !== EMPTY);
    service = await startServer({ world, npcs, combat, objects, stats, gold, journal, saveWorld: () => world.save(filename),
      authenticate: auth, textures: catalog, random: () => 0.99, lootRandom: () => ++purseRolls === 1 ? 0.4 : 0.8, port: 0 });
    return npcs;
  };
  let npcs = await open();
  assert.equal(home.gold, 5);
  assert.equal((await WorldStore.load(filename, 7)).npcHomes[0].gold, 5, 'starting gold is saved before clients connect');
  const p = await peer(service.port);
  const waitFor = async (socket, opcode, predicate = () => true) => {
    for (;;) { const message = await socket.next(); if (message.opcode === opcode && predicate(message.body)) return message; }
  };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await waitFor(p, Opcode.Welcome);
  p.socket.write(Buffer.concat([
    frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false })),
    frame(Opcode.TalkNpc, 3, encodeHold(1))
  ]));
  await waitFor(p, Opcode.NpcSay);
  const before = stats.get('1');
  p.socket.write(frame(Opcode.Attack, 4, encodeCombatTarget({ kind: CombatTargetKind.Npc, id: 1 })));
  const result = decodeCombatResult((await waitFor(p, Opcode.CombatResult)).body);
  assert.equal(result.health, 0);
  assert.equal(result.damage, 1);
  assert.deepEqual(npcs.actors(), []);
  assert.equal(npcs.questBuildingLocation('shop'), undefined);
  assert.deepEqual(home.stock, []);
  assert.equal(objects.npcInventory(1).length, 0);
  assert.ok(objects.hasQuestRef('quest-sword'));
  assert.ok(objects.hasQuestRef('gift-ref'));
  assert.equal(objects.near({ x: 0, y: 2, z: 0 }, 1).length, 3);
  assert.equal(home.gold, 0);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 })[0].amount, 5);
  assert.equal(stats.get('1').gold, before.gold);
  assert.deepEqual(stats.progression('1'), { xp: 0, level: 1 });
  p.socket.write(Buffer.concat([
    frame(Opcode.TalkNpc, 3, encodeHold(1)),
    frame(Opcode.GetRegion, 3, encodePosition({ x: 0, y: 2, z: 0 }))
  ]));
  for (;;) {
    const message = await p.next();
    assert.notEqual(message.opcode, Opcode.NpcSay, 'dead NPCs cannot start a conversation');
    if (message.opcode === Opcode.Region) break;
  }
  await service.close();
  service = undefined;

  journal = await CombatJournal.open(directory);
  combat = await EntityCombatStore.open(directory, journal);
  objects = await ObjectStore.open(directory, ['sword'], ['sword'], journal);
  stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
  gold = await GoldStore.open(directory, journal);
  world = await WorldStore.load(filename, 7);
  world.useJournal(journal, filename);
  npcs = await open();
  assert.equal(purseRolls, 1, 'restarting a dead NPC never rerolls its purse');
  assert.equal(world.npcHomes[0].gold, 0);
  assert.deepEqual(npcs.actors(), [], 'the dead NPC remains absent after restart');
  assert.equal(combat.ensure(npcCombatKey(world.npcHomes[0]), 1).health, 0);
  const deadline = Date.now() + 5000;
  while (npcs.actors().length === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(npcs.actors().length, 1);
  assert.equal(world.npcHomes[0].gold, 9);
  assert.equal(purseRolls, 2);
  assert.deepEqual(world.npcHomes[0].stock.map(item => item.label), ['Ordinary']);
  assert.ok(objects.hasQuestRef('quest-sword'));
  assert.equal(combat.ensure(npcCombatKey(world.npcHomes[0]), 1).health, 1);
  await service.close();
  service = undefined;
  const savedWorld = await WorldStore.load(filename, 7);
  assert.equal(savedWorld.npcHomes[0].gold, 9);
  assert.deepEqual(savedWorld.npcHomes[0].stock.map(item => item.label), ['Ordinary']);
});

test('an attacked NPC ends conversation, retaliates, and disengages when the attacker leaves', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-npc-retaliation-'));
  const journal = await CombatJournal.open(directory);
  const combat = await EntityCombatStore.open(directory, journal);
  const objects = await ObjectStore.open(directory, ['sword'], ['sword'], journal);
  const stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
  const world = new WorldStore(7);
  const filename = path.join(directory, 'world.adv.gz');
  world.useJournal(journal, filename);
  for (let z = 0; z <= 3; z++) for (let y = 39; y <= 42; y++) {
    world.setBlock({ x: 0, y, z }, y === 39 ? 0 : EMPTY);
  }
  world.addNpcHome({ entity: 'shopkeeper', y: 40, minX: 0, maxX: 0, minZ: 2, maxZ: 2, spawnX: 0, spawnZ: 2, initialStock: [] });
  const abilities = { strength: 10, dexterity: 10, constitution: 10, intelligence: 10, wisdom: 10, charisma: 10 };
  const npcDef = { mob: false, abilities, maxHealth: 100, speed: 1, detectionRange: 0, respawnMs: 2000, xp: 0, gold: 0,
    attack: { dice: 1, sides: 2, ability: 'strength', reach: 2.5, cooldownMs: 1000 } };
  const catalog = { ...textures,
    entities: [...textures.entities, { name: 'shopkeeper', type: 'human', png: Buffer.from([8]), combat: npcDef }],
    objects: [{ name: 'sword', type: 'sword', png: Buffer.from([9]) }] };
  const npcs = new Npcs(world, name => catalog.entities.findIndex(entity => entity.name === name), type => type !== EMPTY);
  let rolls = 0;
  const service = await startServer({ world, npcs, combat, objects, stats, journal, saveWorld: () => world.save(filename),
    authenticate: auth, textures: catalog, random: () => rolls++ === 0 ? 0 : 0.99, port: 0 });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const p = await peer(service.port);
  const waitFor = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await waitFor(Opcode.Welcome);
  p.socket.write(Buffer.concat([
    frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false })),
    frame(Opcode.TalkNpc, 3, encodeHold(1))
  ]));
  await waitFor(Opcode.NpcSay);
  const initialHealth = stats.get('1').health;
  p.socket.write(frame(Opcode.Attack, 4, encodeCombatTarget({ kind: CombatTargetKind.Npc, id: 1 })));
  assert.equal(decodeHold((await waitFor(Opcode.EndTalk)).body), 1);
  const attack = decodeCombatResult((await waitFor(Opcode.CombatResult)).body);
  assert.equal(attack.hit, false, 'even a missed attack provokes retaliation');
  const deadline = Date.now() + 2000;
  while (stats.get('1').health === initialHealth && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(stats.get('1').health < initialHealth, 'NPC damages its attacker');
  const damagedHealth = stats.get('1').health;
  p.socket.write(Buffer.concat([
    frame(Opcode.Move, 2, encodePlayerState({ x: 50.5, y: 40, z: 0.5, heading: 0, walking: false })),
    frame(Opcode.GetRegion, 3, encodePosition({ x: 0, y: 2, z: 0 }))
  ]));
  await waitFor(Opcode.Region);
  await new Promise(resolve => setTimeout(resolve, 150));
  p.socket.write(Buffer.concat([
    frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false })),
    frame(Opcode.TalkNpc, 3, encodeHold(1))
  ]));
  await waitFor(Opcode.NpcSay);
  assert.equal(stats.get('1').health, damagedHealth);
});

test('a configured mob NPC attacks unprovoked and awards XP and gold on death', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-npc-mob-'));
  const journal = await CombatJournal.open(directory);
  const combat = await EntityCombatStore.open(directory, journal);
  const gold = await GoldStore.open(directory, journal);
  const objects = await ObjectStore.open(directory, [], [], journal);
  const stats = await PlayerStatsStore.open(directory, () => 0.5, journal);
  const world = new WorldStore(7);
  const filename = path.join(directory, 'world.adv.gz');
  world.useJournal(journal, filename);
  for (let x = -1; x <= 2; x++) for (let z = -1; z <= 3; z++) for (let y = 39; y <= 42; y++) {
    world.setBlock({ x, y, z }, y === 39 ? 0 : EMPTY);
  }
  world.addNpcHome({ entity: 'vampire', y: 40, minX: 0, maxX: 0, minZ: 2, maxZ: 2, spawnX: 0, spawnZ: 2, initialStock: [] });
  const abilities = { strength: 10, dexterity: 10, constitution: 10, intelligence: 10, wisdom: 10, charisma: 10 };
  const mob = { mob: true, abilities, maxHealth: 1, speed: 0, detectionRange: 4, respawnMs: 3000, xp: 20, gold: 4,
    attack: { dice: 1, sides: 2, ability: 'strength', reach: 2.5, cooldownMs: 1000 } };
  const catalog = { ...textures, entities: textures.entities.map(entity => entity.name === 'vampire' ? { ...entity, combat: mob } : entity) };
  const npcs = new Npcs(world, name => catalog.entities.findIndex(entity => entity.name === name), type => type !== EMPTY);
  const service = await startServer({ world, npcs, combat, objects, stats, gold, journal, saveWorld: () => world.save(filename),
    authenticate: auth, textures: catalog, random: () => 0.99, lootRandom: () => 0.4, port: 0 });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const p = await peer(service.port);
  const waitFor = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await waitFor(Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false })));
  const event = decodeCombatEvent((await waitFor(Opcode.CombatEvent)).body);
  assert.deepEqual(event.attacker, { kind: CombatTargetKind.Npc, id: 1 });
  assert.equal(event.role, 2);
  assert.ok(event.result.damage > 0);
  p.socket.write(frame(Opcode.Attack, 3, encodeCombatTarget({ kind: CombatTargetKind.Npc, id: 1 })));
  assert.equal(decodeCombatResult((await waitFor(Opcode.CombatResult)).body).health, 0);
  assert.equal(stats.progression('1').xp, 20);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 })[0].amount, 9);
  assert.equal(decodeMobDefeated((await waitFor(Opcode.MobDefeated)).body).gold, 9);
});

test('player attacks enforce weapon, loaded line of sight and shared cooldown, and persist death', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-player-combat-'));
  const world = new WorldStore(7);
  for (let x = 0; x <= 2; x++) for (let z = 0; z <= 3; z++) {
    for (let y = 39; y <= 42; y++) world.setBlock({ x, y, z }, y === 39 ? 0 : EMPTY);
  }
  await writeFile(path.join(directory, 'objects.json'), JSON.stringify({
    nextId: 4, held: { '1': 1 }, objects: [
      { id: 1, name: 'sign', userId: '1' }, { id: 2, name: 'sign', userId: '2' }, { id: 3, name: 'sword', userId: '1' }
    ]
  }));
  const objects = await ObjectStore.open(directory, ['sign', 'sword'], ['sign', 'sword']);
  const stats = await PlayerStatsStore.open(directory, () => 0.5);
  const service = await startServer({
    world, objects, stats, random: () => 0.99, port: 0,
    authenticate: async login => ({ id: login, displayName: login }),
    textures: { ...textures, objects: [{ name: 'sign', type: 'sign', png: Buffer.from([8]) },
      { name: 'sword', type: 'sword', png: Buffer.from([9]), weapon: { dice: 2, sides: 2, ability: 'strength', reach: 2.5, cooldownMs: 1000 } }] }
  });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const alice = await peer(service.port), duplicate = await peer(service.port), bob = await peer(service.port), observer = await peer(service.port);
  const waitFor = async (p, opcode) => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m; } };
  for (const [p, user, z] of [[alice, '1', 0.5], [duplicate, '1', 0.5], [bob, '2', 2.5], [observer, '3', 3.5]]) {
    p.socket.write(frame(Opcode.Login, 1, encodeLogin(user, 'pw')));
    await waitFor(p, Opcode.Welcome);
    p.socket.write(Buffer.concat([
      frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z, heading: 0, walking: false })),
      frame(Opcode.GetRegion, 3, encodePosition({ x: 0, y: 2, z: 0 }))
    ]));
    await waitFor(p, Opcode.Region);
  }
  const attack = frame(Opcode.Attack, 4, encodeCombatTarget({ kind: CombatTargetKind.Player, id: 2 }));
  const barrier = frame(Opcode.GetRegion, 3, encodePosition({ x: 0, y: 2, z: 0 }));
  const initial = stats.get('2').health;
  bob.socket.write(Buffer.concat([
    frame(Opcode.Move, 2, encodePlayerState({ x: 100.5, y: 40, z: 0.5, heading: 0, walking: false })),
    barrier
  ]));
  await waitFor(bob, Opcode.Region);
  alice.socket.write(Buffer.concat([attack, barrier]));
  await waitFor(alice, Opcode.Region);
  assert.equal(stats.get('2').health, initial, 'a distant target cannot be hit');
  bob.socket.write(Buffer.concat([
    frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z: 2.5, heading: 0, walking: false })),
    barrier
  ]));
  await waitFor(bob, Opcode.Region);
  alice.socket.write(Buffer.concat([attack, barrier]));
  await waitFor(alice, Opcode.Region);
  assert.equal(stats.get('2').health, initial, 'a held non-weapon cannot attack');
  objects.setHeld('1', 0);
  world.setBlock({ x: 0, y: 41, z: 1 }, 0);
  alice.socket.write(Buffer.concat([attack, barrier]));
  await waitFor(alice, Opcode.Region);
  assert.equal(stats.get('2').health, initial, 'a solid block prevents the attack');
  world.setBlock({ x: 0, y: 41, z: 1 }, EMPTY);
  objects.setHeld('1', 3);
  alice.socket.write(attack);
  const result = decodeCombatResult((await waitFor(alice, Opcode.CombatResult)).body);
  assert.equal(result.critical, true);
  assert.equal(result.damage, 9, 'the held sword supplies its configured damage dice');
  assert.equal(result.damage, initial - stats.get('2').health);
  assert.deepEqual(decodeCombatEvent((await waitFor(duplicate, Opcode.CombatEvent)).body),
    { attacker: { kind: CombatTargetKind.Player, id: 1 }, result, role: 1 });
  assert.deepEqual(decodeCombatEvent((await waitFor(bob, Opcode.CombatEvent)).body),
    { attacker: { kind: CombatTargetKind.Player, id: 1 }, result, role: 2 });
  assert.deepEqual(decodeCombatEvent((await waitFor(observer, Opcode.CombatEvent)).body),
    { attacker: { kind: CombatTargetKind.Player, id: 1 }, result, role: 0 });
  duplicate.socket.write(Buffer.concat([attack, barrier]));
  await waitFor(duplicate, Opcode.Region);
  assert.equal(stats.get('2').health, result.health, 'cooldown is shared across sessions');
  stats.damage('2', stats.get('2').health - 1);
  objects.setHeld('1', 0);
  await new Promise(resolve => setTimeout(resolve, 1050));
  alice.socket.write(attack);
  const fatal = decodeCombatResult((await waitFor(alice, Opcode.CombatResult)).body);
  assert.equal(fatal.health, 0);
  assert.equal(fatal.damage, 1);
  assert.equal(stats.get('2').gold, 0);
  assert.equal(objects.inventory('2').length, 0);
  const reopened = await PlayerStatsStore.open(directory);
  assert.equal(reopened.get('2').health, 0);
});

test('authenticated drops update inventory, held item and shared floating objects without duplication', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-server-drop-'));
  let service;
  t.after(async () => {
    await service?.close();
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(path.join(directory, 'objects.json'), JSON.stringify({
    nextId: 3, held: { '1': 1 }, objects: [
      { id: 1, name: 'sword', userId: '1' }, { id: 2, name: 'sword', userId: '2' }
    ]
  }));
  const objects = await ObjectStore.open(directory, ['sword'], ['sword']);
  const world = new WorldStore(7);
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
    for (let y = 39; y <= 44; y++) world.setBlock({ x, y, z }, y === 39 ? 2 : EMPTY);
  }
  service = await startServer({
    world, objects, port: 0, authenticate: async login => ({ id: login, displayName: login }),
    textures: { ...textures, objects: [{ name: 'sword', type: 'sword', png: Buffer.from([8]) }] }
  });
  const peers = await Promise.all([peer(service.port), peer(service.port)]);
  const waitFor = async (p, opcode, predicate) => {
    for (;;) {
      const message = await p.next();
      if (message.opcode === opcode && predicate(message.body)) return message;
    }
  };
  for (const [i, p] of peers.entries()) {
    p.socket.write(frame(Opcode.Login, 1, encodeLogin(String(i + 1), 'password')));
    assert.equal((await p.next()).opcode, Opcode.Welcome);
    p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: i ? 8.5 : 0.5, y: 40, z: 0.5, heading: 0, walking: false })));
  }
  peers[0].socket.write(Buffer.concat([
    frame(Opcode.Drop, 4, encodeHold(2)),
    frame(Opcode.Drop, 4, encodeHold(1)),
    frame(Opcode.Drop, 4, encodeHold(1))
  ]));
  await waitFor(peers[0], Opcode.Inventory, body => decodeInventory(body).length === 0);
  await waitFor(peers[0], Opcode.Hold, body => decodeHold(body) === 0);
  const snapshots = await Promise.all(peers.map(p =>
    waitFor(p, Opcode.WorldObjects, body => decodeWorldObjects(body).some(item => item.id === 1))));
  assert.deepEqual(decodeWorldObjects(snapshots[0].body), decodeWorldObjects(snapshots[1].body));
  assert.equal(objects.inventory('2').length, 1);
  assert.equal(objects.near({ x: 0, y: 2, z: 0 }, 2).length, 1);
});

test('dead players do not attract nearby world items', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-dead-pickup-'));
  const world = new WorldStore(7);
  const objects = await ObjectStore.open(directory, ['sword']);
  const stats = await PlayerStatsStore.open(directory);
  const service = await startServer({ world, objects, stats, authenticate: auth, port: 0, textures });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  while ((await p.next()).opcode !== Opcode.Welcome) {}
  p.socket.write(Buffer.concat([
    frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false })),
    frame(Opcode.GetRegion, 3, encodePosition({ x: 0, y: 2, z: 0 }))
  ]));
  while ((await p.next()).opcode !== Opcode.Region) {}
  await service.damage('alice', 65535);
  objects.createItem(0, { at: { x: 0, y: 40, z: 0 } });
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(objects.inventory('1').length, 0);
  assert.equal(objects.near({ x: 0, y: 2, z: 0 }, 1).length, 1);
});

test('requires authentication and handles concurrent independent clients', { timeout: 10000 }, async t => {
  const world = new WorldStore(7);
  const service = await startServer({ world, authenticate: auth, port: 0, textures });
  t.after(() => service.close());
  const bad = await peer(service.port);
  bad.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'wrong')));
  assert.equal((await bad.next()).opcode, Opcode.Error);
  const unauth = await peer(service.port);
  unauth.socket.write(frame(Opcode.GetRegion, 1, encodePosition({ x: 0, y: 0, z: 0 })));
  assert.equal((await unauth.next()).opcode, Opcode.Error);
  assert.equal(world.size, 0);
  const peers = await Promise.all([peer(service.port), peer(service.port)]);
  await Promise.all(peers.map(async p => {
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    assert.equal((await p.next()).opcode, Opcode.Welcome);
    p.socket.write(frame(Opcode.GetTextures, 3));
    const catalog = await p.next();
    assert.equal(catalog.opcode, Opcode.Textures);
    assert.deepEqual(decodeTextures(catalog.body), textures.blocks);
    p.socket.write(frame(Opcode.GetEntities, 4));
    const entities = await p.next();
    assert.equal(entities.opcode, Opcode.Entities);
    assert.deepEqual(decodeEntities(entities.body), textures.entities);
    p.socket.write(frame(Opcode.GetRegion, 2, encodePosition({ x: -1, y: 0, z: 2 })));
    const response = await p.next();
    assert.equal(response.id, 2);
    assert.equal(response.opcode, Opcode.Region);
    assert.deepEqual(decodeRegion(response.body), world.getRegion({ x: -1, y: 0, z: 2 }));
  }));
  // The requested region plus the spawn region generated to place the new player.
  assert.equal(world.size, 2);
  for (const p of peers) {
    p.socket.write(frame(Opcode.GetActors, 5, encodePosition({ x: 0, y: 0, z: 0 })));
    const response = await p.next();
    assert.equal(response.opcode, Opcode.Actors);
    assert.deepEqual(decodeActors(response.body), []);
    const bears = await p.next();
    assert.equal(bears.opcode, Opcode.Bears);
    assert.deepEqual(decodeActors(bears.body), []);
  }
  assert.equal(world.size, 2);
});

test('bear snapshots require the configured bear entity', { timeout: 10000 }, async t => {
  const world = new WorldStore(42);
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) world.getRegion({ x, y: 0, z });
  const withBear = { ...textures, entities: [...textures.entities, { name: 'bear', type: 'bear', png: Buffer.from([8]) }] };
  const without = await startServer({ world, authenticate: auth, port: 0, textures });
  const withEntity = await startServer({ world, authenticate: auth, port: 0, textures: withBear });
  t.after(async () => { await without.close(); await withEntity.close(); });
  for (const [service, enabled] of [[without, false], [withEntity, true]]) {
    const p = await peer(service.port);
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    assert.equal((await p.next()).opcode, Opcode.Welcome);
    p.socket.write(frame(Opcode.GetActors, 5, encodePosition({ x: 0, y: 0, z: 0 })));
    assert.equal((await p.next()).opcode, Opcode.Actors);
    const snapshot = await p.next();
    assert.equal(snapshot.opcode, Opcode.Bears);
    assert.equal(decodeActors(snapshot.body).length > 0, enabled);
  }
});

test('bear snapshots share durable unique spawn identities across overlapping clients and restart', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-bear-server-'));
  let service;
  t.after(async () => { await service?.close(); await rm(directory, { recursive: true, force: true }); });
  const world = new WorldStore(42);
  for (let x = -2; x <= 3; x++) for (let z = -2; z <= 2; z++) world.getRegion({ x, y: 0, z });
  let journal = await CombatJournal.open(directory);
  let bearSpawns = await BearSpawnStore.open(directory, journal);
  const withBear = { ...textures, entities: [...textures.entities, { name: 'bear', type: 'bear', png: Buffer.from([8]) }] };
  const open = async () => {
    service = await startServer({ world, authenticate: auth, port: 0, textures: withBear, journal, bearSpawns });
    const p = await peer(service.port);
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    while ((await p.next()).opcode !== Opcode.Welcome) {}
    return p;
  };
  const request = async (p, center) => {
    p.socket.write(frame(Opcode.GetActors, 5, encodePosition(center)));
    for (;;) {
      const message = await p.next();
      if (message.opcode === Opcode.Bears) return decodeActors(message.body);
    }
  };
  let p = await open();
  const center = { x: 0, y: 0, z: 0 };
  const original = await request(p, center);
  assert.ok(original.length > 0);
  assert.equal(new Set(original.map(bear => bear.id)).size, original.length);
  const other = await peer(service.port);
  other.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  while ((await other.next()).opcode !== Opcode.Welcome) {}
  const overlap = await request(other, { x: 1, y: 0, z: 0 });
  for (const bear of original.filter(actor => Math.floor(actor.x / 16) >= -1)) {
    assert.deepEqual(overlap.find(actor => actor.id === bear.id), bear);
  }
  const bear = original[0];
  world.setBlock({ x: Math.floor(bear.x), y: bear.y, z: Math.floor(bear.z) }, 2);
  assert.deepEqual((await request(p, center)).find(actor => actor.id === bear.id), bear);
  await service.close();
  service = undefined;
  journal = await CombatJournal.open(directory);
  bearSpawns = await BearSpawnStore.open(directory, journal);
  p = await open();
  assert.deepEqual(await request(p, center), original);
});

test('relays player positions to other clients and persists the last position', { timeout: 10000 }, async t => {
  const saved = new Map([['2', { x: 5, y: 6, z: 7, heading: 1, walking: false }]]);
  const users = { alice: { id: '1', displayName: 'Alice' }, bob: { id: '2', displayName: 'Bob' } };
  const service = await startServer({
    world: new WorldStore(7), port: 0, textures,
    authenticate: async (login, password) => password === 'pw' ? users[login] ?? null : null,
    positions: { load: async id => saved.get(id) ?? null, save: async (id, state) => { saved.set(id, state); } }
  });
  t.after(() => service.close());
  const login = async (name) => {
    const p = await peer(service.port);
    p.socket.write(frame(Opcode.Login, 1, encodeLogin(name, 'pw')));
    return { p, welcome: decodeWelcome((await p.next()).body) };
  };
  const bob = await login('bob');
  assert.deepEqual(bob.welcome.state, saved.get('2'));
  const alice = await login('alice');
  assert.deepEqual({ x: alice.welcome.state.x, z: alice.welcome.state.z }, { x: 0.5, z: 0.5 });
  const moved = { x: 1.5, y: 2, z: 3.5, heading: 0.5, walking: true };
  alice.p.socket.write(frame(Opcode.Move, 4, encodePlayerState(moved)));
  for (;;) {
    const message = await bob.p.next();
    if (message.opcode !== Opcode.Players) continue;
    const players = decodeActors(message.body);
    if (!players.some(actor => actor.id === 1)) continue;
    assert.deepEqual(players.find(actor => actor.id === 1), { id: 1, ...moved, heading: Math.fround(moved.heading) });
    break;
  }
  alice.p.socket.destroy();
  for (let i = 0; i < 50 && !saved.has('1'); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(saved.get('1').x, 1.5);
});

test('rejects malformed frames and pipelined requests during authentication', { timeout: 10000 }, async t => {
  let release;
  const service = await startServer({
    world: new WorldStore(7), port: 0, textures,
    authenticate: () => new Promise(resolve => { release = resolve; })
  });
  t.after(() => service.close());
  const malformed = await peer(service.port);
  const closed = once(malformed.socket, 'close');
  malformed.socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
  await closed;
  const p = await peer(service.port);
  p.socket.write(Buffer.concat([
    frame(Opcode.Login, 1, encodeLogin('alice', 'correct')),
    frame(Opcode.GetRegion, 2, encodePosition({ x: 0, y: 0, z: 0 }))
  ]));
  assert.equal((await p.next()).opcode, Opcode.Error);
  release({ id: '1', displayName: 'Alice' });
});

test('objects in the world are sent to players and picked up on entering their block', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-objects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({ nextId: 2, placed: [], objects: [{ id: 1, name: 'sword', x: 3, y: 5, z: 3 }] }));
  const objects = await ObjectStore.open(dir, ['sword'], ['sword']);
  const service = await startServer({
    world: new WorldStore(7), port: 0, objects, authenticate: auth,
    textures: { ...textures, objects: [{ name: 'sword', type: 'sword', png: Buffer.from([8]) }] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  const seen = [];
  const next = async () => { const m = await p.next(); seen.push(m.opcode); return m; };
  assert.equal((await next()).opcode, Opcode.Welcome);
  const defs = await next();
  assert.equal(defs.opcode, Opcode.ObjectDefs);
  assert.equal(decodeObjectDefs(defs.body)[0].name, 'sword');
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 1.5, y: 5, z: 3.5, heading: 0, walking: false })));
  for (;;) {
    const m = await next();
    if (m.opcode === Opcode.WorldObjects && decodeWorldObjects(m.body).length === 1) break;
  }
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 6.5, y: 5, z: 3.5, heading: 0, walking: false })));
  for (;;) {
    const m = await next();
    if (m.opcode === Opcode.Inventory && decodeInventory(m.body).length === 1) {
      assert.deepEqual(decodeInventory(m.body).map(item => item.id), [1]);
      break;
    }
  }
  assert.deepEqual(objects.near({ x: 0, y: 0, z: 0 }, 2), []);
});

test('hitting a block with the right tool eight times turns it into a floating object', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-mining-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, placed: [], objects: [{ id: 1, name: 'shovel', userId: '1' }, { id: 2, name: 'axe', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['shovel', 'axe'], ['shovel', 'axe']);
  const world = new WorldStore(7);
  let y = 0;
  while (world.getBlock({ x: 0, y, z: 0 }) !== 1) y++;
  // Undermine the block so the mined object must fall to the next solid block.
  world.setBlock({ x: 0, y: y - 1, z: 0 }, 65535);
  let rest = y - 1;
  while (world.getBlock({ x: 0, y: rest - 1, z: 0 }) === 65535) rest--;
  const service = await startServer({
    world, port: 0, objects, authenticate: auth,
    textures: { ...textures, objects: [
      { name: 'shovel', type: 'shovel', png: Buffer.from([8]) }, { name: 'axe', type: 'axe', png: Buffer.from([9]) }
    ] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 2.5, y, z: 0.5, heading: 0, walking: false })));
  const hit = item => frame(Opcode.Hit, 5, encodeHit({ x: 0, y, z: 0, item }));
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(hit(2));
  for (let i = 0; i < HITS_TO_BREAK - 1; i++) p.socket.write(hit(1));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 1);
  p.socket.write(hit(1));
  for (;;) {
    const m = await p.next();
    if (m.opcode === Opcode.BlockChange) { assert.deepEqual(decodeBlockChange(m.body), { x: 0, y, z: 0, type: 65535 }); break; }
  }
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 65535);
  assert.deepEqual(objects.near({ x: 0, y: Math.floor(rest / 16), z: 0 }, 0).map(o => ({ def: o.def, y: o.y })), [{ def: BLOCK_DEF | 1, y: rest }]);
});

test('sand can be mined with a shovel and collected as a sand block', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-sand-mining-'));
  let service;
  t.after(async () => { await service?.close(); await rm(dir, { recursive: true, force: true }); });
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, objects: [{ id: 1, name: 'shovel', userId: '1' }, { id: 2, name: 'axe', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['shovel', 'axe'], ['shovel', 'axe']);
  const world = new WorldStore(7);
  const at = { x: 0, y: 40, z: 0 };
  world.setBlock({ ...at, y: 39 }, 2);
  world.setBlock(at, 28);
  service = await startServer({
    world, objects, port: 0, authenticate: auth,
    textures: { ...textures, objects: [
      { name: 'shovel', type: 'shovel', png: Buffer.from([8]) },
      { name: 'axe', type: 'axe', png: Buffer.from([9]) }
    ] }
  });
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 2.5, y: 40, z: 0.5, heading: 0, walking: false })));
  const hit = item => frame(Opcode.Hit, 5, encodeHit({ ...at, item }));
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(hit(2));
  for (let i = 0; i < HITS_TO_BREAK - 1; i++) p.socket.write(hit(1));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(world.getBlock(at), 28);
  p.socket.write(hit(1));
  for (;;) {
    const message = await p.next();
    if (message.opcode === Opcode.BlockChange) break;
  }
  assert.equal(world.getBlock(at), EMPTY);
  assert.ok(objects.near({ x: 0, y: 2, z: 0 }, 2).some(item => item.def === (BLOCK_DEF | 28)));
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false })));
  for (;;) {
    const message = await p.next();
    if (message.opcode === Opcode.Inventory && decodeInventory(message.body).some(item => item.def === (BLOCK_DEF | 28))) break;
  }
});

test('a held block is placed on the aimed face, never inside a player, and the next one is held', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-place-block-'));
  let service;
  t.after(async () => { await service?.close(); await rm(dir, { recursive: true, force: true }); });
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 4, objects: [{ id: 1, name: '', block: 1, userId: '1' }, { id: 2, name: '', block: 1, userId: '1' }, { id: 3, name: '', block: 2, userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, [], []);
  const world = new WorldStore(7);
  world.setBlock({ x: 0, y: 40, z: 0 }, 2);
  world.setBlock({ x: 2, y: 39, z: 0 }, 2);
  service = await startServer({ world, objects, port: 0, authenticate: auth, textures });
  const p = await peer(service.port);
  const until = async condition => { while (!condition()) await new Promise(resolve => setTimeout(resolve, 20)); };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 2.5, y: 40, z: 0.5, heading: 0, walking: false })));
  p.socket.write(frame(Opcode.Hold, 5, encodeHold(1)));
  await until(() => objects.heldBy('1') === 1);
  // The player's own cell is refused.
  p.socket.write(frame(Opcode.Place, 6, encodePlace({ x: 2, y: 40, z: 0, item: 1, target: { x: 2, y: 39, z: 0 } })));
  // Not adjacent to the aimed block is refused.
  p.socket.write(frame(Opcode.Place, 7, encodePlace({ x: 0, y: 42, z: 0, item: 1, target: { x: 0, y: 40, z: 0 } })));
  p.socket.write(frame(Opcode.Place, 8, encodePlace({ x: 0, y: 41, z: 0, item: 1, target: { x: 0, y: 40, z: 0 } })));
  await until(() => objects.heldBy('1') === 2);
  assert.equal(world.getBlock({ x: 0, y: 41, z: 0 }), 1);
  assert.equal(world.getBlock({ x: 2, y: 40, z: 0 }), EMPTY);
  assert.equal(world.getBlock({ x: 0, y: 42, z: 0 }), EMPTY);
  assert.deepEqual(objects.inventory('1').map(item => item.id).sort(), [2, 3]);
});

test('catalog tools accept multiple types and each striking object uses its own strength', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-tool-strength-'));
  let service;
  t.after(async () => { await service?.close(); await rm(dir, { recursive: true, force: true }); });
  const definitions = [
    { id: 1000, name: 'fast', type: 'axe', strength: 2 },
    { id: 7, name: 'slow', type: 'axe', strength: 3 },
    { id: 32767, name: 'hammer', type: 'hammer', strength: 1 },
    { id: 501, name: 'shovel', type: 'shovel', strength: 1 }
  ];
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 5, objects: definitions.map((object, index) => ({ id: index + 1, name: object.name, userId: '1' }))
  }));
  const objects = await ObjectStore.open(dir, definitions.map(object => object.name), definitions.map(object => object.type),
    undefined, definitions.map(object => object.id));
  const world = new WorldStore(7);
  const at = { x: 0, y: 40, z: 0 };
  world.setBlock({ ...at, y: 39 }, 2);
  world.setBlock(at, 11);
  service = await startServer({
    world, objects, port: 0, authenticate: auth,
    textures: { blocks: [{ id: 11, tools: 'axe, hammer', png: Buffer.from([1]) }], entities: textures.entities,
      objects: definitions.map(object => ({ ...object, png: Buffer.from([8]) })) }
  });
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 2.5, y: 40, z: 0.5, heading: 0, walking: false })));
  const hit = item => p.socket.write(frame(Opcode.Hit, 5, encodeHit({ ...at, item })));
  const barrier = async () => {
    p.socket.write(frame(Opcode.GetRegion, 6, encodePosition({ x: 0, y: 2, z: 0 })));
    while ((await p.next()).opcode !== Opcode.Region) {}
  };
  hit(4); // A strength-1 tool of the wrong type must not break the block.
  hit(1);
  hit(2);
  hit(2);
  await barrier();
  assert.equal(world.getBlock(at), 11, 'strikes are not shared across distinct tools of the same type');
  hit(2);
  await barrier();
  assert.equal(world.getBlock(at), EMPTY, 'slow axe requires exactly three strikes');
  world.setBlock(at, 11);
  hit(3);
  await barrier();
  assert.equal(world.getBlock(at), EMPTY, 'the second listed tool type is accepted');
});

test('stone and bricks need a pickaxe; a shovel cannot break them', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-pickaxe-'));
  let service;
  t.after(async () => { await service?.close(); await rm(dir, { recursive: true, force: true }); });
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, objects: [{ id: 1, name: 'shovel', userId: '1' }, { id: 2, name: 'pickaxe', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['shovel', 'pickaxe'], ['shovel', 'pickaxe']);
  const world = new WorldStore(7);
  const at = { x: 0, y: 40, z: 0 };
  world.setBlock({ ...at, y: 39 }, 2);
  world.setBlock(at, 11);
  service = await startServer({
    world, objects, port: 0, authenticate: auth,
    textures: { ...textures, objects: [
      { name: 'shovel', type: 'shovel', png: Buffer.from([8]) },
      { name: 'pickaxe', type: 'pickaxe', png: Buffer.from([9]) }
    ] }
  });
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 2.5, y: 40, z: 0.5, heading: 0, walking: false })));
  const hit = item => frame(Opcode.Hit, 5, encodeHit({ ...at, item }));
  for (let i = 0; i < HITS_TO_BREAK + 2; i++) p.socket.write(hit(1));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(world.getBlock(at), 11);
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(hit(2));
  for (;;) {
    const message = await p.next();
    if (message.opcode === Opcode.BlockChange) break;
  }
  assert.equal(world.getBlock(at), EMPTY);
});

test('players keep their inventory on login and new players start with none', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-starter-'));
  let service;
  t.after(async () => { await service?.close(); await rm(dir, { recursive: true, force: true }); });
  const definitions = [{ name: 'sword', type: 'sword' }, { name: 'door', type: 'door' }, { name: 'torch', type: 'torch' }];
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, initializedPlayers: ['1'], objects: [{ id: 1, name: 'sword', userId: '1' }, { id: 2, name: 'door', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, definitions.map(item => item.name), definitions.map(item => item.type));
  const stats = await PlayerStatsStore.open(dir, () => 0.5, undefined, 4);
  service = await startServer({
    world: new WorldStore(7), port: 0, objects, stats,
    authenticate: async login => ({ id: login, displayName: login }),
    textures: { ...textures, objects: definitions.map(item => ({ ...item, png: Buffer.from([8]) })) }
  });
  const login = async id => {
    const p = await peer(service.port);
    p.socket.write(frame(Opcode.Login, 1, encodeLogin(id, 'password')));
    assert.equal((await p.next()).opcode, Opcode.Welcome);
    for (;;) {
      const message = await p.next();
      if (message.opcode === Opcode.Inventory) return { p, inventory: decodeInventory(message.body) };
    }
  };
  const existing = await login('1');
  assert.deepEqual(existing.inventory.map(item => item.def).sort((a, b) => a - b), [0, 1]);
  const fresh = await login('2');
  assert.deepEqual(fresh.inventory, []);
  assert.equal(stats.get('2').gold, 4);
  // addGold works for online and offline players and refreshes the online player's stats.
  assert.equal(await service.addGold('2', 6), 10);
  for (;;) {
    const message = await fresh.p.next();
    if (message.opcode === Opcode.Stats && decodeStats(message.body).gold === 10) break;
  }
  assert.equal(await service.addGold('9', 3), 7);
  await assert.rejects(() => service.addGold('2', 0), /positive integer/);
  await assert.rejects(() => service.addGold('2', 0xffffffff), /maximum/);
  assert.equal(stats.get('2').gold, 10);
  await service.close();
  service = undefined;
  const saved = JSON.parse(await readFile(path.join(dir, 'objects.json'), 'utf8'));
  assert.equal(saved.objects.filter(item => item.userId === '2').length, 0);
  assert.equal((await PlayerStatsStore.open(dir)).get('9').gold, 7);
});

test('objects within two blocks are collected after their flight time, farther ones are not', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-attract-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const objects = await ObjectStore.open(dir, ['hammer'], ['hammer']);
  objects.addBlock(1, { x: 11, y: 5, z: 10 });
  objects.addBlock(1, { x: 14, y: 5, z: 10 });
  const state = { x: 10.5, y: 4.1, z: 10.5, heading: 0, walking: false };
  assert.equal(objects.attract('1', state, 1000), false);
  assert.equal(objects.attract('1', state, 1100), false);
  assert.equal(objects.attract('1', state, 1500), true);
  assert.equal(objects.inventory('1').length, 1);
  assert.equal(objects.near({ x: 0, y: 0, z: 0 }, 1).length, 1);
});

test('only a hammer breaks a window, which becomes a window block object', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-window-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, placed: [], objects: [{ id: 1, name: 'shovel', userId: '1' }, { id: 2, name: 'hammer', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['shovel', 'hammer'], ['shovel', 'hammer']);
  const world = new WorldStore(7);
  const y = 40;
  world.setBlock({ x: 0, y, z: 0 }, 7);
  world.setBlock({ x: 0, y: y - 1, z: 0 }, 2);
  const service = await startServer({
    world, port: 0, objects, authenticate: auth,
    textures: { ...textures, objects: [
      { name: 'shovel', type: 'shovel', png: Buffer.from([8]) }, { name: 'hammer', type: 'hammer', png: Buffer.from([9]) }
    ] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 2.5, y: y - 1, z: 0.5, heading: 0, walking: false })));
  const hit = item => frame(Opcode.Hit, 5, encodeHit({ x: 0, y, z: 0, item }));
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(hit(1));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 7);
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(hit(2));
  for (;;) {
    const m = await p.next();
    if (m.opcode === Opcode.BlockChange) { assert.deepEqual(decodeBlockChange(m.body), { x: 0, y, z: 0, type: 65535 }); break; }
  }
  assert.ok(objects.near({ x: 0, y: Math.floor(y / 16), z: 0 }, 1).some(o => o.def === (BLOCK_DEF | 7)));
});

test('a door is placed across the view, opens and closes with use, and is broken by a hammer', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-door-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, placed: [], objects: [{ id: 1, name: 'door', userId: '1' }, { id: 2, name: 'hammer', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['door', 'hammer'], ['door', 'hammer']);
  const world = new WorldStore(7);
  const y = 40;
  for (const y2 of [y, y + 1]) world.setBlock({ x: 0, y: y2, z: 0 }, 65535);
  world.setBlock({ x: 0, y: y - 1, z: 0 }, 2);
  const service = await startServer({
    world, port: 0, objects, authenticate: auth,
    textures: { blocks: [{ id: 0, png: Buffer.from([1]) }], entities: textures.entities, objects: [
      { name: 'door', type: 'door', tools: 'hammer', png: Buffer.from([8]) }, { name: 'hammer', type: 'hammer', png: Buffer.from([9]) }
    ] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 0.5, y, z: 3.5, heading: 0, walking: false })));
  const settle = () => new Promise(resolve => setTimeout(resolve, 100));
  p.socket.write(frame(Opcode.Place, 5, encodePlace({ x: 0, y, z: 0, item: 1, target: { x: 0, y: y - 1, z: 0 } })));
  await settle();
  // Facing along -z, the door spans x.
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 12);
  assert.equal(world.getBlock({ x: 0, y: y + 1, z: 0 }), 13);
  p.socket.write(frame(Opcode.Use, 6, encodePosition({ x: 0, y: y + 1, z: 0 })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 16);
  assert.equal(world.getBlock({ x: 0, y: y + 1, z: 0 }), 17);
  p.socket.write(frame(Opcode.Use, 7, encodePosition({ x: 0, y, z: 0 })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 12);
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(frame(Opcode.Hit, 8, encodeHit({ x: 0, y: y + 1, z: 0, item: 2 })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 65535);
  assert.equal(world.getBlock({ x: 0, y: y + 1, z: 0 }), 65535);
  assert.ok(objects.near({ x: 0, y: Math.floor(y / 16), z: 0 }, 1).some(o => o.def === 0));
});

test('a bed is placed along the view on two floor cells, broken by a hammer, and drops when its floor goes', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-bed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 5, placed: [], objects: [{ id: 1, name: 'bed', userId: '1' }, { id: 2, name: 'hammer', userId: '1' },
      { id: 3, name: 'shovel', userId: '1' }, { id: 4, name: 'bed', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['bed', 'hammer', 'shovel'], ['bed', 'hammer', 'shovel']);
  const world = new WorldStore(7);
  const y = 40;
  for (let x = -1; x <= 2; x++) for (let z = -2; z <= 1; z++) {
    for (const y2 of [y, y + 1, y + 2]) world.setBlock({ x, y: y2, z }, 65535);
    world.setBlock({ x, y: y - 1, z }, z === -2 ? 65535 : x === 1 ? 1 : 2);
    world.setBlock({ x, y: y - 2, z }, 2);
  }
  const service = await startServer({
    world, port: 0, objects, authenticate: auth,
    textures: { blocks: [{ id: 0, png: Buffer.from([1]) }, { id: 1, tools: 'shovel', png: Buffer.from([1]) },
      ...Array.from({ length: 8 }, (_, i) => ({ id: 37 + i, png: Buffer.from([2]), solid: false }))], entities: textures.entities, objects: [
      { name: 'bed', type: 'bed', tools: 'hammer', png: Buffer.from([8]) }, { name: 'hammer', type: 'hammer', png: Buffer.from([9]) },
      { name: 'shovel', type: 'shovel', png: Buffer.from([10]) }
    ] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  const settle = () => new Promise(resolve => setTimeout(resolve, 100));
  const beds = () => objects.near({ x: 0, y: Math.floor(y / 16), z: 0 }, 1).filter(o => o.def === 0).length;
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 0.5, y, z: 3.5, heading: 0, walking: false })));
  // Facing -z from z=-1 the head would hang over the missing floor at z=-2.
  p.socket.write(frame(Opcode.Place, 5, encodePlace({ x: 0, y, z: -1, item: 1, target: { x: 0, y: y - 1, z: -1 } })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: -1 }), 65535);
  p.socket.write(frame(Opcode.Place, 6, encodePlace({ x: 0, y, z: 0, item: 1, target: { x: 0, y: y - 1, z: 0 } })));
  await settle();
  // Facing -z: foot where aimed, head one cell further along -z.
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), bedType(false, 1, false));
  assert.equal(world.getBlock({ x: 0, y, z: -1 }), bedType(true, 1, false));
  assert.ok(!objects.inventory('1').some(item => item.id === 1));
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(frame(Opcode.Hit, 7, encodeHit({ x: 0, y, z: -1, item: 2 })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 65535);
  assert.equal(world.getBlock({ x: 0, y, z: -1 }), 65535);
  assert.equal(beds(), 1);
  // Facing +x, the head lies on the dirt at x=1; digging that dirt out drops the whole bed.
  p.socket.write(frame(Opcode.Move, 8, encodePlayerState({ x: 0.5, y, z: 3.5, heading: -Math.PI / 2, walking: false })));
  p.socket.write(frame(Opcode.Place, 9, encodePlace({ x: 0, y, z: 0, item: 4, target: { x: 0, y: y - 1, z: 0 } })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), bedType(false, 0, true));
  assert.equal(world.getBlock({ x: 1, y, z: 0 }), bedType(true, 0, true));
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(frame(Opcode.Hit, 10, encodeHit({ x: 1, y: y - 1, z: 0, item: 3 })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 65535);
  assert.equal(world.getBlock({ x: 1, y, z: 0 }), 65535);
  assert.equal(beds(), 2);
});

test('a chest is placed facing the player, opened to store and take items, and spills them when broken by a hammer', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-chest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 4, placed: [], objects: [{ id: 1, name: 'chest', userId: '1' }, { id: 2, name: 'hammer', userId: '1' }, { id: 3, name: 'sword', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['chest', 'hammer', 'sword'], ['chest', 'hammer', 'sword']);
  const world = new WorldStore(7);
  const y = 40;
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 4; z++) {
    for (const y2 of [y, y + 1, y + 2]) world.setBlock({ x, y: y2, z }, 65535);
    world.setBlock({ x, y: y - 1, z }, 2);
  }
  const service = await startServer({
    world, port: 0, objects, authenticate: auth,
    textures: { blocks: [{ id: 0, png: Buffer.from([1]) }, ...Array.from({ length: 4 }, (_, i) => ({ id: 45 + i, png: Buffer.from([2]) }))],
      entities: textures.entities, objects: [
        { name: 'chest', type: 'chest', tools: 'hammer', png: Buffer.from([8]) }, { name: 'hammer', type: 'hammer', png: Buffer.from([9]) },
        { name: 'sword', type: 'sword', png: Buffer.from([10]) }
      ] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  const settle = () => new Promise(resolve => setTimeout(resolve, 100));
  const contents = async () => {
    for (;;) {
      const message = await p.next();
      if (message.opcode === Opcode.ChestContents) return decodeChestContents(message.body);
    }
  };
  const at = { x: 0, y, z: 1 };
  p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: 0.5, y, z: 3.5, heading: 0, walking: false })));
  // Not into the player's own cell.
  p.socket.write(frame(Opcode.Place, 3, encodePlace({ x: 0, y, z: 3, item: 1, target: { x: 0, y: y - 1, z: 3 } })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 3 }), 65535);
  // Facing -z, the chest's front turns back toward the player (+z).
  p.socket.write(frame(Opcode.Place, 4, encodePlace({ ...at, item: 1, target: { x: 0, y: y - 1, z: 1 } })));
  await settle();
  assert.equal(world.getBlock(at), chestType(2));
  assert.ok(!objects.inventory('1').some(item => item.id === 1));
  // Moving items needs the chest open first.
  p.socket.write(frame(Opcode.ChestPut, 5, encodeChestMove({ ...at, item: 3 })));
  await settle();
  assert.ok(objects.inventory('1').some(item => item.id === 3));
  p.socket.write(frame(Opcode.Use, 6, encodePosition(at)));
  assert.deepEqual(await contents(), { ...at, open: true, items: [] });
  p.socket.write(frame(Opcode.ChestPut, 7, encodeChestMove({ ...at, item: 3 })));
  assert.deepEqual((await contents()).items, [{ id: 3, def: 2 }]);
  assert.ok(!objects.inventory('1').some(item => item.id === 3));
  p.socket.write(frame(Opcode.ChestTake, 8, encodeChestMove({ ...at, item: 3 })));
  assert.deepEqual((await contents()).items, []);
  assert.ok(objects.inventory('1').some(item => item.id === 3));
  p.socket.write(frame(Opcode.ChestPut, 9, encodeChestMove({ ...at, item: 3 })));
  assert.deepEqual((await contents()).items.map(item => item.id), [3]);
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(frame(Opcode.Hit, 10, encodeHit({ ...at, item: 2 })));
  assert.deepEqual(await contents(), { ...at, open: false, items: [] });
  await settle();
  assert.equal(world.getBlock(at), 65535);
  const lying = objects.near({ x: 0, y: Math.floor(y / 16), z: 0 }, 1).map(o => o.def).sort();
  assert.deepEqual(lying, [0, 2], 'the chest and the sword it held lie on the floor');
  assert.deepEqual(objects.chestItems(at), []);
});

test('a snowcap is placed on top of a solid block and mined with a shovel back into a snowcap', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-snow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, placed: [], objects: [{ id: 1, name: 'snowcap', userId: '1' }, { id: 2, name: 'shovel', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['snowcap', 'shovel'], ['snowcap', 'shovel']);
  const world = new WorldStore(7);
  const y = 40;
  world.setBlock({ x: 0, y, z: 0 }, 65535);
  world.setBlock({ x: 0, y: y - 1, z: 0 }, 2);
  const service = await startServer({
    world, port: 0, objects, authenticate: auth,
    textures: { blocks: [{ id: 0, png: Buffer.from([1]) }, { id: 30, png: Buffer.from([2]), solid: false }], entities: textures.entities, objects: [
      { name: 'snowcap', type: 'snowcap', tools: 'shovel', png: Buffer.from([8]) }, { name: 'shovel', type: 'shovel', png: Buffer.from([9]) }
    ] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 0.5, y, z: 3.5, heading: 0, walking: false })));
  const settle = () => new Promise(resolve => setTimeout(resolve, 100));
  // A cap must be aimed at the block below it.
  p.socket.write(frame(Opcode.Place, 5, encodePlace({ x: 0, y, z: 0, item: 1, target: { x: 1, y: y - 1, z: 0 } })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 65535);
  p.socket.write(frame(Opcode.Place, 6, encodePlace({ x: 0, y, z: 0, item: 1, target: { x: 0, y: y - 1, z: 0 } })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 30);
  assert.ok(!objects.inventory('1').some(item => item.id === 1));
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(frame(Opcode.Hit, 7, encodeHit({ x: 0, y, z: 0, item: 2 })));
  await settle();
  assert.equal(world.getBlock({ x: 0, y, z: 0 }), 65535);
  assert.ok(objects.near({ x: 0, y: Math.floor(y / 16), z: 0 }, 1).some(o => o.def === 0));
});
test('torches validate wall placement, broadcast and persist, and drop when removed or unsupported', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-torches-'));
  const journal = await CombatJournal.open(dir);
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({ nextId: 7, placed: [], objects: [
    ...[1, 2, 3, 4].map(id => ({ id, name: 'torch', userId: '1' })),
    { id: 5, name: 'pickaxe', userId: '1' }, { id: 6, name: 'torch', userId: 'someone-else' }
  ] }));
  const objects = await ObjectStore.open(dir, ['torch', 'pickaxe'], ['torch', 'pickaxe'], journal);
  const world = new WorldStore(7, journal);
  const target = { x: 0, y: 40, z: 0 };
  for (let x = -5; x <= 5; x++) for (let z = -5; z <= 5; z++) {
    world.setBlock({ x, y: 38, z }, 2);
    for (let y = 39; y <= 44; y++) world.setBlock({ x, y, z }, EMPTY);
  }
  world.setBlock(target, 2);
  const filename = path.join(dir, 'world.adv.gz');
  const service = await startServer({ world, objects, journal, port: 0, authenticate: auth,
    saveWorld: () => world.save(filename),
    textures: { ...textures,
      blocks: [...textures.blocks, { id: 2, png: Buffer.from([1]), tools: 'pickaxe' }, { id: 5, png: Buffer.from([1]), solid: false },
        ...[33, 34, 35, 36].map(id => ({ id, png: Buffer.from([1]), solid: false }))],
      objects: [{ name: 'torch', type: 'torch', png: Buffer.from([1]) },
        { name: 'pickaxe', type: 'pickaxe', png: Buffer.from([1]) }] } });
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const p = await peer(service.port), observer = await peer(service.port);
  const next = async (peer, opcode, predicate = () => true) => {
    for (;;) { const message = await peer.next(); if (message.opcode === opcode && predicate(message.body)) return message.body; }
  };
  for (const peer of [p, observer]) {
    peer.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    await next(peer, Opcode.Welcome);
  }
  let sequence = 10;
  const move = (x, z) => p.socket.write(frame(Opcode.Move, sequence++,
    encodePlayerState({ x, y: 40, z, heading: 0, walking: false })));
  const barrier = async () => {
    p.socket.write(frame(Opcode.GetRegion, sequence++, encodePosition({ x: 0, y: 2, z: 0 })));
    await next(p, Opcode.Region);
  };
  const place = (item, at, backing = target) =>
    p.socket.write(frame(Opcode.Place, sequence++, encodePlace({ ...at, item, target: backing })));
  move(3.5, 0.5);
  const at = { x: 1, y: 40, z: 0 };
  place(1, { x: 0, y: 41, z: 0 });
  place(1, { x: 1, y: 40, z: 1 });
  place(6, at);
  place(5, at);
  await barrier();
  assert.equal(objects.inventory('1').length, 5);
  assert.equal(world.getBlock(at), EMPTY);
  world.setBlock(at, 2);
  place(1, at);
  await barrier();
  assert.equal(world.getBlock(at), 2);
  world.setBlock(at, EMPTY);
  world.setBlock(target, 5);
  place(1, at);
  await barrier();
  assert.equal(world.getBlock(at), EMPTY);
  world.setBlock(target, 2);
  world.setBlock({ x: 2, y: 41, z: 0 }, 2);
  place(1, at);
  await barrier();
  assert.equal(world.getBlock(at), EMPTY);
  world.setBlock({ x: 2, y: 41, z: 0 }, EMPTY);
  move(20.5, 0.5);
  place(1, at);
  await barrier();
  assert.equal(world.getBlock(at), EMPTY);
  assert.equal(objects.inventory('1').length, 5);

  const faces = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [face, [x, z]] of faces.entries()) {
    move(0.5 + x * 3, 0.5 + z * 3);
    objects.setHeld('1', face + 1);
    place(face + 1, { x, y: 40, z });
    await next(observer, Opcode.BlockChange, body => decodeBlockChange(body).type === 33 + face);
    await next(p, Opcode.Inventory, body => !decodeInventory(body).some(item => item.id === face + 1));
    assert.equal(world.getBlock({ x, y: 40, z }), 33 + face);
    assert.equal(objects.heldBy('1'), 0);
  }
  const restored = await WorldStore.load(filename, 0);
  for (const [face, [x, z]] of faces.entries()) assert.equal(restored.getBlock({ x, y: 40, z }), 33 + face);
  const restoredObjects = await ObjectStore.open(dir, ['torch', 'pickaxe'], ['torch', 'pickaxe']);
  assert.deepEqual(restoredObjects.inventory('1').map(item => item.id), [5]);
  move(3.5, 0.5);
  p.socket.write(frame(Opcode.Use, sequence++, encodePosition(at)));
  await next(observer, Opcode.BlockChange, body => {
    const change = decodeBlockChange(body);
    return change.x === 1 && change.y === 40 && change.z === 0 && change.type === EMPTY;
  });
  await next(p, Opcode.WorldObjects, body => decodeWorldObjects(body).some(item => item.def === 0));
  assert.equal((await WorldStore.load(filename, 0)).getBlock(at), EMPTY);
  assert.equal(objects.near({ x: 0, y: 2, z: 0 }, 1).filter(item => item.def === 0).length, 1);
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(frame(Opcode.Hit, sequence++, encodeHit({ ...target, item: 5 })));
  await next(observer, Opcode.BlockChange, body => {
    const change = decodeBlockChange(body);
    return change.z === -1 && change.type === EMPTY;
  });
  await barrier();
  for (const [x, z] of faces) assert.equal(world.getBlock({ x, y: 40, z }), EMPTY);
  assert.equal(objects.near({ x: 0, y: 2, z: 0 }, 1).filter(item => item.def === 0).length, 4);
});

test('a quest NPC offers its object on talking and gives it, once, to a player within reach', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-gift-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({ nextId: 1, placed: [], objects: [] }));
  const objects = await ObjectStore.open(dir, ['axe'], ['axe']);
  const world = new WorldStore(7);
  world.addNpcHome({ entity: 'shopkeeper', y: 40, minX: 0, maxX: 3, minZ: 0, maxZ: 3, spawnX: 1, spawnZ: 1, gives: { object: 0, label: 'Sir Lancelot Sword' } });
  const npcs = new Npcs(world, () => 0);
  const service = await startServer({
    world, port: 0, objects, npcs, authenticate: auth,
    textures: { blocks: [{ id: 0, png: Buffer.from([1]) }], entities: textures.entities, objects: [{ name: 'axe', type: 'axe', png: Buffer.from([9]) }] }
  });

  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  const say = async () => { for (;;) { const m = await p.next(); if (m.opcode === Opcode.NpcSay) return decodeNpcSay(m.body); } };
  const labels = async () => { for (;;) { const m = await p.next(); if (m.opcode === Opcode.ObjectLabels && decodeObjectLabels(m.body).length) return decodeObjectLabels(m.body); } };
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 30.5, y: 40, z: 30.5, heading: 0, walking: false })));
  await new Promise(resolve => setTimeout(resolve, 100));
  p.socket.write(frame(Opcode.TakeNpcItem, 5, encodeHold(1)));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(objects.inventory('1').filter(item => item.def === 0 && objects.labels([item.id]).length).length, 0);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 1.5, y: 40, z: 4.5, heading: 0, walking: false })));
  await new Promise(resolve => setTimeout(resolve, 100));
  p.socket.write(frame(Opcode.TalkNpc, 6, encodeHold(1)));
  const offer = await say();
  assert.equal(offer.offer, true);
  assert.match(offer.text, /Sir Lancelot Sword/);
  p.socket.write(frame(Opcode.TakeNpcItem, 7, encodeHold(1)));
  assert.equal((await say()).offer, false);
  assert.equal((await labels())[0].text, 'Sir Lancelot Sword');
  assert.equal(world.npcHomes[0].gives, undefined);
  p.socket.write(frame(Opcode.TalkNpc, 8, encodeHold(1)));
  assert.equal((await say()).offer, false);
});
test('NPC purchases validate conversation, stock and gold, then remove only the chosen item', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-shop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const objects = await ObjectStore.open(dir, ['axe'], ['axe']);
  const stats = await PlayerStatsStore.open(dir);
  const world = new WorldStore(7);
  world.addNpcHome({ entity: 'shopkeeper', y: 40, minX: 0, maxX: 3, minZ: 0, maxZ: 3, spawnX: 1, spawnZ: 1,
    stock: [{ id: 1, object: 0, label: 'Free axe', cost: 0 }, { id: 2, object: 0, label: 'Fine axe', cost: 5 }, { id: 3, object: 0, label: 'Expensive axe', cost: 20 }] });
  const npcs = new Npcs(world, () => 0);
  const service = await startServer({ world, port: 0, objects, npcs, stats,
    authenticate: async (login, password) => login === 'bob' ? { id: '2', displayName: 'Bob' } : auth(login, password),
    textures: { ...textures, objects: [{ name: 'axe', type: 'axe', png: Buffer.from([9]) }] } });
  t.after(() => service.close());
  const p = await peer(service.port);
  const next = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m.body; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await next(Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 1.5, y: 40, z: 4.5, heading: 0, walking: false })));
  p.socket.write(frame(Opcode.BuyNpcItem, 5, encodeNpcPurchase(1, 2)));
  p.socket.write(frame(Opcode.TalkNpc, 6, encodeHold(1)));
  assert.equal(decodeNpcSay(await next(Opcode.NpcSay)).offer, true);
  assert.deepEqual(decodeNpcInventory(await next(Opcode.NpcInventory)).items.map(item => item.cost), [0, 5, 20]);
  const other = await peer(service.port);
  const otherNext = async opcode => { for (;;) { const m = await other.next(); if (m.opcode === opcode) return m.body; } };
  other.socket.write(frame(Opcode.Login, 1, encodeLogin('bob', 'correct')));
  await otherNext(Opcode.Welcome);
  other.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 1.5, y: 40, z: 4.5, heading: 0, walking: false })));
  other.socket.write(frame(Opcode.TalkNpc, 6, encodeHold(1)));
  await otherNext(Opcode.NpcSay);
  assert.equal(decodeNpcInventory(await otherNext(Opcode.NpcInventory)).items.length, 3);
  assert.equal(stats.get('1').gold, 10);
  p.socket.write(frame(Opcode.BuyNpcItem, 7, encodeNpcPurchase(1, 3)));
  assert.match(decodeNpcSay(await next(Opcode.NpcSay)).text, /enough gold/);
  assert.equal(stats.get('1').gold, 10);
  assert.equal(world.npcHomes[0].stock.length, 3);
  p.socket.write(frame(Opcode.BuyNpcItem, 8, encodeNpcPurchase(1, 2)));
  assert.deepEqual(decodeNpcInventory(await next(Opcode.NpcInventory)).items.map(item => item.id), [1, 3]);
  assert.deepEqual(decodeNpcInventory(await otherNext(Opcode.NpcInventory)).items.map(item => item.id), [1, 3]);
  assert.equal(stats.get('1').gold, 5);
  assert.ok(objects.labels(objects.inventory('1').map(item => item.id)).some(label => label.text === 'Fine axe'));
  p.socket.write(frame(Opcode.BuyNpcItem, 9, encodeNpcPurchase(1, 2)));
  assert.deepEqual(decodeNpcInventory(await next(Opcode.NpcInventory)).items.map(item => item.id), [1, 3]);
  assert.equal(stats.get('1').gold, 5);
  p.socket.write(frame(Opcode.BuyNpcItem, 10, encodeNpcPurchase(1, 1)));
  assert.deepEqual(decodeNpcInventory(await next(Opcode.NpcInventory)).items.map(item => item.id), [3]);
  assert.equal(stats.get('1').gold, 5);
  await world.save(path.join(dir, 'world.gz'));
  assert.deepEqual((await WorldStore.load(path.join(dir, 'world.gz'), 0)).npcHomes[0].stock.map(item => item.id), [3]);
});
test('quest advances on reported town entry and purchase of the indexed NPC item', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-network-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const world = new WorldStore(7);
  world.addTown({ key: 'town', x: 10, z: 0, level: 39, width: 4, length: 4, height: 8 });
  world.addNpcHome({ entity: 'shopkeeper', y: 40, minX: 11, maxX: 11, minZ: 1, maxZ: 1, spawnX: 11, spawnZ: 1,
    gives: { object: 0, label: 'Quest axe', cost: 5, questRef: 'quest-axe' } });
  const objects = await ObjectStore.open(dir, ['axe'], ['axe']);
  const stats = await PlayerStatsStore.open(dir);
  const questProgress = await QuestProgress.open(dir, [{ key: 'quest', name: 'A quest', steps: [
    { type: 'find', target: 'town', text: 'Find the town' },
    { type: 'get-object', target: 'quest-axe', text: 'Get the axe' }
  ] }]);
  const service = await startServer({ world, objects, stats, questProgress, npcs: new Npcs(world, () => 0), port: 0, authenticate: auth,
    textures: { ...textures, objects: [{ name: 'axe', type: 'axe', png: Buffer.from([9]) }] } });
  t.after(() => service.close());
  const p = await peer(service.port);
  const next = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m.body; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await next(Opcode.Welcome);
  assert.equal(decodeQuests(await next(Opcode.Quests))[0].active, false);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 0.5, y: 40, z: 1.5, heading: 0, walking: false })));
  p.socket.write(frame(Opcode.SelectQuest, 4, encodeSelectQuest(0)));
  const townQuest = decodeQuests(await next(Opcode.Quests))[0];
  assert.equal(townQuest.step, 'Find the town');
  assert.deepEqual(townQuest.target, { x: 12, z: 2 });
  assert.equal(townQuest.progress, 0);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 10.5, y: 40, z: 1.5, heading: 0, walking: true })));
  const itemQuest = decodeQuests(await next(Opcode.Quests))[0];
  assert.equal(itemQuest.step, 'Get the axe');
  assert.deepEqual(itemQuest.target, { x: 11.5, z: 1.5 });
  assert.equal(itemQuest.progress, 1);
  assert.deepEqual(itemQuest.recentSteps, ['Find the town']);
  p.socket.write(frame(Opcode.TalkNpc, 4, encodeHold(1)));
  await next(Opcode.NpcInventory);
  p.socket.write(frame(Opcode.BuyNpcItem, 4, encodeNpcPurchase(1, 1)));
  const completed = decodeQuests(await next(Opcode.Quests))[0];
  assert.equal(completed.completed, true);
  assert.equal(completed.active, false);
  assert.equal(completed.progress, 2);
  assert.deepEqual(completed.recentSteps, ['Get the axe']);
  assert.equal(stats.get('1').gold, 5);
  await questProgress.save();
});

test('cave find quest directs the client to the entrance and advances there', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-cave-quest-network-'));
  const world = new WorldStore(7);
  world.addCave({ key: 'cave', x: 10, z: 0, ground: 39 });
  const questProgress = await QuestProgress.open(dir, [{ key: 'quest', name: 'Cave quest', steps: [
    { type: 'find', target: 'cave', text: 'Find the cave' }
  ] }]);
  const service = await startServer({ world, questProgress, port: 0, authenticate: auth, textures });
  t.after(async () => { await service.close(); await questProgress.save(); await rm(dir, { recursive: true, force: true }); });
  const p = await peer(service.port);
  const next = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m.body; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await next(Opcode.Welcome);
  await next(Opcode.Quests);
  p.socket.write(frame(Opcode.Move, 2, encodePlayerState({ x: 0, y: 40, z: 0.5, heading: 0, walking: false })));
  p.socket.write(frame(Opcode.SelectQuest, 3, encodeSelectQuest(0)));
  const selected = decodeQuests(await next(Opcode.Quests))[0];
  assert.deepEqual(selected.target, { x: 10.5, z: 0.5 });
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 11, y: 40, z: 0.5, heading: 0, walking: true })));
  const completed = decodeQuests(await next(Opcode.Quests))[0];
  assert.equal(completed.completed, true);
  assert.deepEqual(completed.recentSteps, ['Find the cave']);
});

test('quest completion unlocks a previously hidden quest without losing completion feedback', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-unlock-network-'));
  const world = new WorldStore(7);
  world.addTown({ key: 'town', x: 10, z: 0, level: 39, width: 4, length: 4, height: 8 });
  const questProgress = await QuestProgress.open(dir, [
    { key: 'later', id: 'later', name: 'Later', predecessors: ['first'],
      steps: [{ type: 'find', target: 'town', text: 'Later step' }] },
    { key: 'first', id: 'first', name: 'First',
      steps: [{ type: 'find', target: 'town', text: 'First step' }] }
  ]);
  const service = await startServer({ world, questProgress, port: 0, authenticate: auth, textures });
  t.after(async () => { await service.close(); await questProgress.save(); await rm(dir, { recursive: true, force: true }); });
  const p = await peer(service.port);
  const next = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m.body; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await next(Opcode.Welcome);
  assert.deepEqual(decodeQuests(await next(Opcode.Quests)).map(q => q.id), [1]);
  p.socket.write(Buffer.concat([
    frame(Opcode.SelectQuest, 2, encodeSelectQuest(0)),
    frame(Opcode.SelectQuest, 3, encodeSelectQuest(1))
  ]));
  const selected = decodeQuests(await next(Opcode.Quests))[0];
  assert.equal(selected.id, 1);
  assert.equal(selected.active, true);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 11, y: 40, z: 1, heading: 0, walking: true })));
  const unlocked = decodeQuests(await next(Opcode.Quests));
  assert.deepEqual(unlocked.map(q => q.id), [0, 1]);
  assert.equal(unlocked[0].active, false);
  assert.equal(unlocked[1].completed, true);
  assert.deepEqual(unlocked[1].recentSteps, ['First step']);
});

test('quest update reports every step completed in one movement', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-multiple-'));
  const world = new WorldStore(7);
  world.addTown({ key: 'town', x: 10, z: 0, level: 39, width: 4, length: 4, height: 8 });
  const questProgress = await QuestProgress.open(dir, [{ key: 'quest', name: 'A quest', steps: [
    { type: 'find', target: 'town', text: 'First step' },
    { type: 'find', target: 'town', text: 'Last step' }
  ] }]);
  const service = await startServer({ world, questProgress, port: 0, authenticate: auth, textures });
  t.after(async () => { await service.close(); await questProgress.save(); await rm(dir, { recursive: true, force: true }); });
  const p = await peer(service.port);
  const next = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m.body; } };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await next(Opcode.Welcome);
  await next(Opcode.Quests);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 0, y: 40, z: 1, heading: 0, walking: false })));
  p.socket.write(frame(Opcode.SelectQuest, 4, encodeSelectQuest(0)));
  await next(Opcode.Quests);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 11, y: 40, z: 1, heading: 0, walking: true })));
  const completed = decodeQuests(await next(Opcode.Quests))[0];
  assert.equal(completed.completed, true);
  assert.deepEqual(completed.recentSteps, ['First step', 'Last step']);
});

test('quest target follows another player and a dropped item, or reports an unknown location', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-quest-target-'));
  const world = new WorldStore(7);
  const objects = await ObjectStore.open(dir, ['axe'], ['axe']);
  objects.createItem(0, { userId: 'bob' }, 'Quest axe', 'quest-axe');
  const questProgress = await QuestProgress.open(dir, [{ key: 'quest', name: 'A quest', steps: [
    { type: 'get-object', target: 'quest-axe', text: 'Get the axe' }
  ] }]);
  const service = await startServer({ world, objects, questProgress, port: 0,
    authenticate: async login => ({ id: login, displayName: login }), textures });
  t.after(async () => { await service.close(); await questProgress.save(); await rm(dir, { recursive: true, force: true }); });
  const alice = await peer(service.port);
  const waitForTarget = async predicate => {
    for (;;) {
      const message = await alice.next();
      if (message.opcode !== Opcode.Quests) continue;
      const quest = decodeQuests(message.body)[0];
      if (quest.active && predicate(quest.target)) return quest;
    }
  };
  alice.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await alice.next()).opcode, Opcode.Welcome);
  alice.socket.write(frame(Opcode.SelectQuest, 4, encodeSelectQuest(0)));
  await waitForTarget(target => target === undefined);
  const bob = await peer(service.port);
  bob.socket.write(frame(Opcode.Login, 1, encodeLogin('bob', 'correct')));
  await bob.next();
  bob.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 8.5, y: 40, z: 2.5, heading: 0, walking: false })));
  await waitForTarget(target => target?.x === 8.5 && target.z === 2.5);
  bob.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 9.5, y: 40, z: 3.5, heading: 0, walking: false })));
  await waitForTarget(target => target?.x === 9.5 && target.z === 3.5);
  assert.equal(objects.drop('bob', objects.inventory('bob')[0].id, { x: 20, y: 40, z: -2 }), true);
  await waitForTarget(target => target?.x === 20.5 && target.z === -1.5);
});

test('giving items to NPCs transfers ownership and only the specified handoff advances the quest', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-npc-give-'));
  const objects = await ObjectStore.open(dir, ['axe'], ['axe']);
  objects.createItem(0, { userId: '1' }, 'Quest axe', 'quest-axe');
  objects.createItem(0, { userId: '1' }, 'Ordinary axe');
  objects.createItem(0, { userId: 'other' }, 'Other axe');
  objects.addBlock(2, { x: 20, y: 40, z: 20 });
  objects.pickup('1', { x: 20.5, y: 40, z: 20.5, heading: 0, walking: false });
  const world = new WorldStore(7);
  for (const [x, questRef] of [[0, 'target-npc'], [12, 'wrong-npc']]) world.addNpcHome({
    entity: 'shopkeeper', questRef, y: 40, minX: x, maxX: x, minZ: 0, maxZ: 0, spawnX: x, spawnZ: 0
  });
  const questProgress = await QuestProgress.open(dir, [{ key: 'quest', name: 'Deliver', steps: [
    { type: 'give-object', target: 'target-npc', object: 'quest-axe', text: 'Deliver the axe' }
  ] }]);
  const service = await startServer({ world, objects, questProgress, npcs: new Npcs(world, () => 0), port: 0, authenticate: auth,
    textures: { ...textures, objects: [{ name: 'axe', type: 'axe', png: Buffer.from([9]) }] } });
  t.after(async () => { await service.close(); await questProgress.save(); await rm(dir, { recursive: true, force: true }); });
  const p = await peer(service.port);
  const next = async opcode => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m.body; } };
  const talk = async (id, x) => {
    p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x, y: 40, z: 0.5, heading: 0, walking: false })));
    p.socket.write(frame(Opcode.TalkNpc, 4, encodeHold(id)));
    await next(Opcode.NpcSay);
    return decodeNpcInventory(await next(Opcode.NpcInventory));
  };
  const give = async (npc, item) => {
    p.socket.write(frame(Opcode.GiveNpcItem, 4, encodeNpcGive(npc, item)));
    return decodeNpcSay(await next(Opcode.NpcSay));
  };
  const take = async (npc, item) => {
    p.socket.write(frame(Opcode.BuyNpcItem, 4, encodeNpcPurchase(npc, item)));
    await next(Opcode.NpcSay);
    await next(Opcode.NpcInventory);
  };
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  await next(Opcode.Welcome); await next(Opcode.Quests);
  p.socket.write(frame(Opcode.SelectQuest, 4, encodeSelectQuest(0)));
  const selected = decodeQuests(await next(Opcode.Quests))[0];
  assert.deepEqual(selected.target, { x: 0.5, z: 0.5 });
  const questId = objects.inventory('1').find(item => objects.labels([item.id])[0]?.text === 'Quest axe').id;
  const ordinaryId = objects.inventory('1').find(item => objects.labels([item.id])[0]?.text === 'Ordinary axe').id;
  const otherId = objects.inventory('other')[0].id;
  const blockId = objects.inventory('1').find(item => item.def === (BLOCK_DEF | 2)).id;
  objects.setHeld('1', questId);
  assert.deepEqual((await talk(1, 0.5)).items, []);
  assert.match((await give(1, otherId)).text, /cannot take/);
  await give(1, ordinaryId);
  let stock = decodeNpcInventory(await next(Opcode.NpcInventory));
  assert.equal(questProgress.snapshot('1')[0].completed, false);
  assert.equal(stock.items[0].cost, 0);
  await take(1, stock.items[0].id);
  await talk(2, 12.5);
  await give(2, questId);
  stock = decodeNpcInventory(await next(Opcode.NpcInventory));
  assert.equal(questProgress.snapshot('1')[0].completed, false);
  assert.equal(objects.heldBy('1'), 0);
  await take(2, stock.items[0].id);
  await talk(1, 0.5);
  p.socket.write(frame(Opcode.GiveNpcItem, 4, encodeNpcGive(1, questId)));
  assert.deepEqual(decodeQuests(await next(Opcode.Quests))[0].recentSteps, ['Deliver the axe']);
  await next(Opcode.NpcSay);
  stock = decodeNpcInventory(await next(Opcode.NpcInventory));
  assert.equal(questProgress.snapshot('1')[0].completed, true);
  assert.equal(stock.items[0].name, 'Quest axe');
  await objects.save();
  assert.equal((await ObjectStore.open(dir, ['axe'], ['axe'])).npcInventory(1)[0].questRef, 'quest-axe');
  await take(1, stock.items[0].id);
  assert.equal(objects.hasQuestItem('1', 'quest-axe'), true);
  await give(1, blockId);
  stock = decodeNpcInventory(await next(Opcode.NpcInventory));
  assert.equal(stock.items[0].def, BLOCK_DEF | 2);
  await take(1, stock.items[0].id);
  assert.ok(objects.inventory('1').some(item => item.id === blockId));
});

test('the held item is stored with the objects and restored for the same user', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-held-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, placed: [], objects: [{ id: 1, name: 'axe', userId: '1' }, { id: 2, name: 'axe', userId: '2' }]
  }));
  const store = await ObjectStore.open(dir, ['axe'], ['axe']);
  store.setHeld('1', 2);
  assert.equal(store.heldBy('1'), 0);
  store.setHeld('1', 1);
  await store.save();
  const reopened = await ObjectStore.open(dir, ['axe'], ['axe']);
  assert.equal(reopened.heldBy('1'), 1);
  assert.equal(reopened.heldBy('2'), 0);
  reopened.setHeld('1', 0);
  assert.equal(reopened.heldBy('1'), 0);
});

test('a sign needs all four corners against solid blocks, carries text and is broken by a hammer', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-sign-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 4, placed: [], objects: [{ id: 1, name: 'sign', userId: '1' }, { id: 2, name: 'hammer', userId: '1' }, { id: 3, name: 'sign', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['sign', 'hammer'], ['sign', 'hammer']);
  const world = new WorldStore(7);
  const y = 40;
  // A two-by-two wall at z=0 over x 0..1, with free air in front of it.
  for (let x = -1; x <= 2; x++) for (let dy = 0; dy < 2; dy++) {
    world.setBlock({ x, y: y + dy, z: 0 }, x >= 0 && x <= 1 ? 2 : 65535);
    world.setBlock({ x, y: y + dy, z: 1 }, 65535);
  }
  const service = await startServer({
    world, port: 0, objects, authenticate: auth,
    textures: { blocks: [{ id: 0, png: Buffer.from([1]) }], entities: textures.entities, objects: [
      { name: 'sign', type: 'sign', tools: 'hammer,axe', png: Buffer.from([8]) }, { name: 'hammer', type: 'hammer', strength: 3, png: Buffer.from([9]) }
    ] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 1, y, z: 4.5, heading: 0, walking: false })));
  const settle = () => new Promise(resolve => setTimeout(resolve, 150));
  const shape = { x: 0, y, z: 1, face: 0, width: 2, height: 2 };
  // Three wide: the right-hand corner has no block behind it.
  p.socket.write(frame(Opcode.PlaceSign, 5, encodePlaceSign({ ...shape, width: 3, height: 1, item: 3, text: 'No' })));
  await settle();
  assert.equal(world.signs.length, 0);
  p.socket.write(frame(Opcode.PlaceSign, 6, encodePlaceSign({ ...shape, item: 1, text: 'Hello, travellers' })));
  await settle();
  assert.equal(world.signs.length, 1);
  assert.equal(world.signs[0].text, 'Hello, travellers');
  // The sign item was spent, and the same cells cannot hold another sign.
  p.socket.write(frame(Opcode.PlaceSign, 7, encodePlaceSign({ ...shape, width: 1, height: 1, item: 3, text: 'Again' })));
  await settle();
  assert.equal(world.signs.length, 1);
  for (;;) {
    const m = await p.next();
    if (m.opcode === Opcode.Signs && decodeSigns(m.body).length) { assert.equal(decodeSigns(m.body)[0].text, 'Hello, travellers'); break; }
  }
  const id = world.signs[0].id;
  for (let i = 0; i < 2; i++) p.socket.write(frame(Opcode.HitSign, 8, encodeHitSign({ id, item: 2 })));
  await settle();
  assert.equal(world.signs.length, 1);
  p.socket.write(frame(Opcode.HitSign, 9, encodeHitSign({ id, item: 2 })));
  await settle();
  assert.equal(world.signs.length, 0);
  assert.ok(objects.near({ x: 0, y: Math.floor(y / 16), z: 0 }, 3).some(o => o.def === 0));
});

test('mining the block behind a sign corner makes the sign fall as an item', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-signfall-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, placed: [], objects: [{ id: 1, name: 'pickaxe', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, ['sign', 'pickaxe'], ['sign', 'pickaxe']);
  const world = new WorldStore(7);
  const y = 40;
  world.setBlock({ x: 0, y, z: 0 }, 2);
  world.setBlock({ x: 0, y, z: 1 }, 65535);
  world.addSign({ x: 0, y, z: 1, face: 0, width: 1, height: 1 }, 'Gone soon');
  const service = await startServer({
    world, port: 0, objects, authenticate: auth,
    textures: { blocks: [{ id: 0, png: Buffer.from([1]) }, { id: 2, png: Buffer.from([1]), tools: 'pickaxe' }], entities: textures.entities, objects: [
      { name: 'sign', type: 'sign', png: Buffer.from([8]) }, { name: 'pickaxe', type: 'pickaxe', png: Buffer.from([9]) }
    ] }
  });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  p.socket.write(frame(Opcode.Move, 4, encodePlayerState({ x: 0.5, y, z: 3.5, heading: 0, walking: false })));
  for (let i = 0; i < HITS_TO_BREAK; i++) p.socket.write(frame(Opcode.Hit, 5, encodeHit({ x: 0, y, z: 0, item: 1 })));
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(world.signs.length, 0);
  assert.ok(objects.near({ x: 0, y: Math.floor(y / 16) - 1, z: 0 }, 2).some(o => o.def === 0));
});
test('players start with 10 gold, abilities and full health; zero health blocks actions', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-stats-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stats = await PlayerStatsStore.open(dir);
  const world = new WorldStore(7);
  const service = await startServer({ world, port: 0, authenticate: auth, textures, stats });
  t.after(() => service.close());
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  assert.equal((await p.next()).opcode, Opcode.Welcome);
  const next = async () => { for (;;) { const m = await p.next(); if (m.opcode === Opcode.Stats) return decodeStats(m.body); } };
  const first = await next();
  assert.equal(first.gold, 10);
  assert.equal(first.health, first.maxHealth);
  for (const a of ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma']) assert.ok(first[a] >= 3 && first[a] <= 18);
  assert.equal(await service.damage('alice', 1000), 0);
  assert.equal((await next()).health, 0);
  assert.equal(stats.isDead('1'), true);
  await stats.save();
  assert.equal((await PlayerStatsStore.open(dir)).get('1').gold, 0);
});

test('player death and respawn persist drops, gold, position and synchronize duplicate sessions', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-respawn-'));
  const journal = await CombatJournal.open(dir);
  const stats = await PlayerStatsStore.open(dir, () => 0.5, journal);
  const objects = await ObjectStore.open(dir, ['sword'], ['sword'], journal);
  const positions = await PlayerPositions.open(dir, journal);
  const savedStates = [];
  const trackedPositions = { load: id => positions.load(id), get: id => positions.get(id),
    save: (id, state) => { savedStates.push({ ...state }); return positions.save(id, state); } };
  objects.createItem(0, { userId: '1' }, 'Quest sword', 'quest-sword');
  objects.setHeld('1', objects.inventory('1')[0].id);
  await objects.save();
  const world = new WorldStore(7);
  const worldFile = path.join(dir, 'world.adv.gz');
  world.useJournal(journal, worldFile);
  const service = await startServer({ world, objects, stats, positions: trackedPositions, journal, port: 0, authenticate: auth,
    saveWorld: () => world.save(worldFile),
    textures: { ...textures, objects: [{ name: 'sword', type: 'sword', png: Buffer.from([8]) }] } });
  let closed = false;
  t.after(async () => { if (!closed) await service.close(); await rm(dir, { recursive: true, force: true }); });
  const a = await peer(service.port), b = await peer(service.port);
  const next = async (p, opcode) => { for (;;) { const m = await p.next(); if (m.opcode === opcode) return m; } };
  for (const p of [a, b]) {
    p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
    await next(p, Opcode.Welcome);
  }
  const death = { x: 70000.5, y: 40, z: 0.5, heading: 0, walking: false };
  a.socket.write(Buffer.concat([frame(Opcode.Move, 4, encodePlayerState({ ...death, x: 20.5 })),
    frame(Opcode.GetRegion, 7, encodePosition({ x: 1, y: 2, z: 0 }))]));
  await next(a, Opcode.Region);
  b.socket.write(Buffer.concat([frame(Opcode.Move, 4, encodePlayerState(death)),
    frame(Opcode.GetRegion, 7, encodePosition({ x: Math.floor(death.x / 16), y: 2, z: 0 }))]));
  await next(b, Opcode.Region);
  assert.equal(await service.damage('alice', 1000), 0);
  assert.equal((await PlayerStatsStore.open(dir)).get('1').gold, 0);
  assert.equal((await PlayerPositions.open(dir)).get('1').x, death.x);
  const dropped = await ObjectStore.open(dir, ['sword'], ['sword']);
  assert.equal(dropped.heldBy('1'), 0);
  assert.deepEqual(dropped.questItemLocation('quest-sword'), { x: 70000.5, z: 0.5 });
  let visible;
  do { visible = decodeWorldObjects((await next(a, Opcode.WorldObjects)).body); } while (!visible.length);
  assert.deepEqual(visible.map(item => item.x), [70000]);
  a.socket.write(Buffer.concat([frame(Opcode.Respawn, 4),
    frame(Opcode.GetRegion, 10, encodePosition({ x: 0, y: 1, z: 0 })),
    frame(Opcode.Move, 4, encodePlayerState(death))]));
  let target, pipelinedRegion = false;
  while (!target || !pipelinedRegion) {
    const message = await a.next();
    if (message.opcode === Opcode.Respawned) target = decodePlayerState(message.body);
    if (message.opcode === Opcode.Region && message.id === 10) pipelinedRegion = true;
  }
  assert.deepEqual(decodePlayerState((await next(b, Opcode.Respawned)).body), target);
  assert.equal(target.x, 0.5);
  assert.equal(target.z, 0.5);
  assert.notEqual(world.getBlock({ x: 0, y: target.y - 1, z: 0 }), EMPTY);
  assert.equal((await PlayerStatsStore.open(dir)).get('1').health, stats.get('1').maxHealth);
  assert.deepEqual((await PlayerPositions.open(dir)).get('1'), target);
  const savedWorld = await WorldStore.load(worldFile, 0);
  assert.notEqual(savedWorld.getBlock({ x: 0, y: target.y - 1, z: 0 }), EMPTY);
  for (const p of [a, b]) {
    p.socket.write(Buffer.concat([frame(Opcode.Move, 4, encodePlayerState(death)),
      frame(Opcode.GetRegion, 8, encodePosition({ x: 0, y: 0, z: 0 }))]));
    await next(p, Opcode.Region);
  }
  assert.deepEqual((await PlayerPositions.open(dir)).get('1'), target);
  a.socket.write(frame(Opcode.RespawnReady, 4));
  const moved = { ...target, x: target.x + 1 };
  a.socket.write(Buffer.concat([frame(Opcode.Move, 4, encodePlayerState(moved)),
    frame(Opcode.GetRegion, 9, encodePosition({ x: 0, y: 0, z: 0 }))]));
  await next(a, Opcode.Region);
  await service.close();
  closed = true;
  assert.deepEqual(savedStates.at(-1), moved);
  assert.deepEqual((await PlayerPositions.open(dir)).get('1'), moved);
});

test('legacy dead players drop retained inventory when they respawn', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-legacy-respawn-'));
  const journal = await CombatJournal.open(dir);
  const stats = await PlayerStatsStore.open(dir, () => 0.5, journal, 25);
  const objects = await ObjectStore.open(dir, ['sword'], ['sword'], journal);
  const positions = await PlayerPositions.open(dir, journal);
  const death = { x: 20.5, y: 40, z: 20.5, heading: 0, walking: false };
  objects.createItem(0, { userId: '1' }, 'Old quest', 'legacy-quest');
  await Promise.all([objects.save(), positions.save('1', death)]);
  stats.damage('1', 1000);
  await stats.save();
  const service = await startServer({ world: new WorldStore(7), objects, stats, positions, journal, port: 0, authenticate: auth, textures });
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  while ((await p.next()).opcode !== Opcode.Welcome) {}
  p.socket.write(frame(Opcode.Respawn, 4));
  while ((await p.next()).opcode !== Opcode.Respawned) {}
  assert.deepEqual(objects.questItemLocation('legacy-quest'), { x: 20.5, z: 20.5 });
  // Respawning restores the configured new-player gold.
  assert.equal(stats.get('1').gold, 25);
  assert.equal(objects.inventory('1').length, 0);
});

test('new players start with the configured gold near the configured spawn column', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-new-player-'));
  const stats = await PlayerStatsStore.open(dir, () => 0.5, undefined, 3);
  const spawn = { x: 40, z: -24 };
  const service = await startServer({ world: new WorldStore(7), stats, spawn, port: 0, authenticate: auth, textures });
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  let message;
  while ((message = await p.next()).opcode !== Opcode.Welcome) {}
  const { state } = decodeWelcome(message.body);
  assert.ok(Math.abs(state.x - 40.5) <= 8 && Math.abs(state.z + 23.5) <= 8, `spawned at ${state.x}, ${state.z}`);
  assert.equal(stats.get('1').gold, 3);
});

test('a failed player-death transaction stops gameplay and replays all death files', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-player-death-recovery-'));
  const journal = await CombatJournal.open(dir);
  const stats = await PlayerStatsStore.open(dir, () => 0.5, journal);
  const objects = await ObjectStore.open(dir, ['sword'], ['sword'], journal);
  const positions = await PlayerPositions.open(dir, journal);
  objects.createItem(0, { userId: '1' }, 'Quest sword', 'quest-sword');
  await objects.save();
  const world = new WorldStore(7);
  const worldFile = path.join(dir, 'world.adv.gz');
  world.useJournal(journal, worldFile);
  await mkdir(worldFile);
  const service = await startServer({ world, objects, stats, positions, journal, saveWorld: () => world.save(worldFile),
    port: 0, authenticate: auth, textures });
  let closed = false;
  t.after(async () => { if (!closed) await service.close(); await rm(dir, { recursive: true, force: true }); });
  const p = await peer(service.port);
  p.socket.write(frame(Opcode.Login, 1, encodeLogin('alice', 'correct')));
  while ((await p.next()).opcode !== Opcode.Welcome) {}
  await stats.save();
  const death = { x: 25.5, y: 40, z: 30.5, heading: 0, walking: false };
  p.socket.write(Buffer.concat([frame(Opcode.Move, 4, encodePlayerState(death)),
    frame(Opcode.GetRegion, 7, encodePosition({ x: 1, y: 2, z: 1 }))]));
  while ((await p.next()).opcode !== Opcode.Region) {}
  await assert.rejects(() => service.damage('alice', 1000));
  await service.close();
  closed = true;
  await rmdir(worldFile);
  await CombatJournal.open(dir);
  const restoredStats = (await PlayerStatsStore.open(dir)).get('1');
  assert.equal(restoredStats.health, 0);
  assert.equal(restoredStats.gold, 0);
  assert.deepEqual((await ObjectStore.open(dir, ['sword'])).questItemLocation('quest-sword'), { x: 25.5, z: 30.5 });
  assert.deepEqual((await PlayerPositions.open(dir)).get('1'), death);
  assert.ok((await WorldStore.load(worldFile, 0)).size > 0);
});
