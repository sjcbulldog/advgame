import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { Decoder, Opcode, frame, encodeLogin, encodePosition, decodeRegion, decodeTextures, decodeEntities, decodeActors, decodeWelcome, encodePlayerState, decodeWorldObjects, decodeInventory, decodeObjectDefs, encodeHit, encodePlace, encodePlaceSign, encodeHitSign, decodeSigns, decodeBlockChange, encodeHold, decodeHold, decodeNpcSay, decodeObjectLabels, decodeStats, EMPTY, BLOCK_DEF, HITS_TO_BREAK, MAX_INVENTORY } from '@adv/protocol';
import { startServer } from '../dist/server.js';
import { WorldStore } from '../dist/world.js';
import { ObjectStore } from '../dist/objects.js';
import { Npcs } from '../dist/npcs.js';
import { PlayerStatsStore } from '../dist/stats.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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
  blocks: [{ id: 0, png: Buffer.from([1, 2, 3]) }],
  entities: [{ name: 'player', type: 'human', png: Buffer.from([4, 5]) },
    { name: 'vampire', type: 'human', png: Buffer.from([6, 7]) }]
};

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
  assert.equal(world.size, 1);
  for (const p of peers) {
    p.socket.write(frame(Opcode.GetActors, 5, encodePosition({ x: 0, y: 0, z: 0 })));
    const response = await p.next();
    assert.equal(response.opcode, Opcode.Actors);
    assert.deepEqual(decodeActors(response.body), []);
  }
  assert.equal(world.size, 1);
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
  assert.equal(alice.welcome.state, undefined);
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
    if (m.opcode === Opcode.Inventory && decodeInventory(m.body).length === 2) {
      assert.deepEqual(decodeInventory(m.body).map(item => item.id).sort(), [1, 2]);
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

test('login grants missing configured objects except doors without duplicating carried items', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-starter-'));
  let service;
  t.after(async () => { await service?.close(); await rm(dir, { recursive: true, force: true }); });
  const definitions = [
    { name: 'sword', type: 'sword' }, { name: 'axe', type: 'axe' }, { name: 'shovel', type: 'shovel' },
    { name: 'pickaxe', type: 'pickaxe' }, { name: 'hammer', type: 'hammer' },
    { name: 'other sword', type: 'sword' }, { name: 'door', type: 'door' }
  ];
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: 3, objects: [{ id: 1, name: 'sword', userId: '1' }, { id: 2, name: 'door', userId: '1' }]
  }));
  const objects = await ObjectStore.open(dir, definitions.map(item => item.name), definitions.map(item => item.type));
  service = await startServer({
    world: new WorldStore(7), port: 0, objects,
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
  assert.deepEqual(existing.inventory.map(item => item.def).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6]);
  const fresh = await login('2');
  assert.deepEqual(fresh.inventory.map(item => item.def), [0, 1, 2, 3, 4, 5]);
  const again = await login('1');
  assert.deepEqual(again.inventory, existing.inventory);
  assert.equal(objects.drop('1', existing.inventory.find(item => item.def === 1).id, { x: 0, y: 1, z: 0 }), true);
  const replenished = await login('1');
  assert.deepEqual(replenished.inventory.map(item => item.def).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6]);
});

test('starter items do not exceed inventory capacity', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'adv-starter-cap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'objects.json'), JSON.stringify({
    nextId: MAX_INVENTORY + 1,
    objects: Array.from({ length: MAX_INVENTORY }, (_, i) => ({ id: i + 1, name: '', block: 1, userId: '1' }))
  }));
  const objects = await ObjectStore.open(dir, ['sword'], ['sword']);
  objects.ensureStarterItems('1', [{ name: 'sword', type: 'sword' }]);
  assert.equal(objects.inventory('1').length, MAX_INVENTORY);
  assert.ok(objects.inventory('1').every(item => item.def === (BLOCK_DEF | 1)));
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
      { name: 'door', type: 'door', png: Buffer.from([8]) }, { name: 'hammer', type: 'hammer', png: Buffer.from([9]) }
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
      { name: 'snowcap', type: 'snowcap', png: Buffer.from([8]) }, { name: 'shovel', type: 'shovel', png: Buffer.from([9]) }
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
      { name: 'sign', type: 'sign', png: Buffer.from([8]) }, { name: 'hammer', type: 'hammer', png: Buffer.from([9]) }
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
  for (let i = 0; i < HITS_TO_BREAK - 1; i++) p.socket.write(frame(Opcode.HitSign, 8, encodeHitSign({ id, item: 2 })));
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
    textures: { blocks: [{ id: 0, png: Buffer.from([1]) }], entities: textures.entities, objects: [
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
  assert.equal(service.damage('alice', 1000), 0);
  assert.equal((await next()).health, 0);
  assert.equal(stats.isDead('1'), true);
  await stats.save();
  assert.equal((await PlayerStatsStore.open(dir)).get('1').gold, 10);
});
