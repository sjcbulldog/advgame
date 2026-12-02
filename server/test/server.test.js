import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { Decoder, Opcode, frame, encodeLogin, encodePosition, decodeRegion, decodeTextures, decodeEntities, decodeActors, decodeWelcome, encodePlayerState, decodeWorldObjects, decodeInventory, decodeObjectDefs } from '@adv/protocol';
import { startServer } from '../dist/server.js';
import { WorldStore } from '../dist/world.js';
import { ObjectStore } from '../dist/objects.js';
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
  const snapshots = [];
  for (const p of peers) {
    p.socket.write(frame(Opcode.GetActors, 5, encodePosition({ x: 0, y: 0, z: 0 })));
    const response = await p.next();
    assert.equal(response.opcode, Opcode.Actors);
    snapshots.push(decodeActors(response.body));
  }
  assert.ok(snapshots[0].length > 0);
  assert.deepEqual(snapshots[0].map(actor => actor.id), snapshots[1].map(actor => actor.id));
  assert.equal(world.size, 1, 'NPCs must not generate extra terrain regions');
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
  const objects = await ObjectStore.open(dir, ['sword']);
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
      assert.deepEqual(decodeInventory(m.body), [{ id: 1, def: 0 }]);
      break;
    }
  }
  assert.deepEqual(objects.near({ x: 0, y: 0, z: 0 }, 2), []);
});