import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { Decoder, Opcode, frame, encodeLogin, encodePosition, decodeRegion, decodeTextures, decodeEntities, decodeActors } from '@adv/protocol';
import { startServer } from '../dist/server.js';
import { WorldStore } from '../dist/world.js';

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
