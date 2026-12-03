import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createServer } from 'node:net';
import { once } from 'node:events';
import * as THREE from 'three';
import { WorldConnection, surroundingRegions } from '../dist/connection.js';
import { createRegionView, disposeRegionView, regionIsNearby } from '../dist/region-view.js';
import { Decoder, Opcode, frame, encodeRegion, encodeTextures, encodeEntities, encodeActors, decodePosition, EMPTY, REGION_VOLUME } from '@adv/protocol';

test('view regions use floor division around negative positions', () => {
  const regions = surroundingRegions({ x: -0.1, y: 0, z: -16.1 });
  assert.equal(regions.length, 125);
  assert.deepEqual(regions[0], { x: -1, y: 0, z: -2 });
  assert.equal(new Set(regions.map(p => `${p.x},${p.y},${p.z}`)).size, 125);
});

test('meshing preserves type zero and removes internal cube faces', () => {
  const blocks = new Uint16Array(8).fill(EMPTY);
  blocks[0] = 0;
  blocks[1] = 1;
  const material = new THREE.MeshStandardMaterial();
  const mesh = createRegionView({ x: -1, y: 0, z: 0, blocks }, 2, material);
  assert.equal(mesh.geometry.getAttribute('position').count, 10 * 6);
  assert.deepEqual(mesh.position.toArray(), [-2, 0, 0]);
  assert.equal(regionIsNearby({ x: -3, y: 0, z: 0 }, { x: -0.1, y: 0, z: 0 }, 16, 2), true);
  assert.equal(regionIsNearby({ x: 2, y: 0, z: 0 }, { x: -0.1, y: 0, z: 0 }, 16, 2), false);
  mesh.geometry.dispose(); material.dispose();
});

test('meshing selects the correct atlas tile for each face and block type', () => {
  const material = new THREE.MeshStandardMaterial();
  const atlas = { material, rows: new Map([[0, 1], [1, 2]]), height: 96 };
  const mesh = createRegionView({ x: 0, y: 0, z: 0, blocks: Uint16Array.of(0) }, 1, material, atlas);
  const uv = mesh.geometry.getAttribute('uv');
  for (const [face, tile] of [2, 3, 0, 1, 4, 5].entries()) {
    assert.ok(Math.abs(uv.getX(face * 6) - (tile * 32 + 0.5) / 192) < 1e-6);
    assert.ok(Math.abs(uv.getY(face * 6) - (1 - 63.5 / 96)) < 1e-6);
    assert.ok(Math.abs(uv.getY(face * 6 + 2) - (1 - 32.5 / 96)) < 1e-6);
  }
  mesh.geometry.dispose(); material.dispose();
});

test('water renders as a translucent child mesh and the blocks beneath it stay visible', () => {
  const material = new THREE.MeshStandardMaterial();
  const water = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
  const atlas = { material, water, rows: new Map([[1, 1], [5, 2]]), height: 96 };
  // A dirt block under one water block in a 2-high column.
  const blocks = new Uint16Array(8).fill(EMPTY);
  blocks[0] = 1; blocks[2] = 5;
  const mesh = createRegionView({ x: 0, y: 0, z: 0, blocks }, 2, material, atlas);
  assert.equal(mesh.children.length, 1);
  assert.equal(mesh.children[0].material, water);
  assert.ok(mesh.children[0].geometry.getAttribute('position').count >= 6);
  assert.equal(mesh.geometry.getAttribute('position').count, 36);
  mesh.geometry.dispose(); mesh.children[0].geometry.dispose(); material.dispose(); water.dispose();
});

test('a window is a thin translucent pane parallel to the wall it sits in', () => {
  const material = new THREE.MeshStandardMaterial();
  const glass = new THREE.MeshStandardMaterial({ transparent: true });
  const atlas = { material, window: glass, rows: new Map([[2, 1], [7, 2]]), height: 96 };
  const blocks = new Uint16Array(8).fill(EMPTY);
  blocks[0] = 7; blocks[4] = 2; // a wall block behind the window along z
  const mesh = createRegionView({ x: 0, y: 0, z: 0, blocks }, 2, material, atlas);
  const pane = mesh.children.find(child => child.material === glass);
  assert.ok(pane);
  const box = new THREE.Box3().setFromBufferAttribute(pane.geometry.getAttribute('position'));
  assert.ok(Math.abs(box.max.x - box.min.x - 0.125) < 1e-6);
  assert.equal(box.max.y - box.min.y, 1);
  assert.equal(box.max.z - box.min.z, 1);
  disposeRegionView(mesh); material.dispose(); glass.dispose();
});

test('main-process streaming deduplicates requests and loads only new regions after movement', { timeout: 10000 }, async t => {
  const requested = [];
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const decoder = new Decoder();
    socket.on('data', data => {
      for (const message of decoder.push(data)) {
        if (message.opcode === Opcode.Login) socket.write(frame(Opcode.Welcome, message.id, Buffer.from('Test')));
        else if (message.opcode === Opcode.GetTextures) {
          socket.write(frame(Opcode.Textures, message.id, encodeTextures([{ id: 0, png: Buffer.from([1, 2, 3]) }])));
        } else if (message.opcode === Opcode.GetEntities) {
          socket.write(frame(Opcode.Entities, message.id, encodeEntities([{ name: 'player', type: 'human', png: Buffer.from([4, 5]) }])));
        } else if (message.opcode === Opcode.GetActors) {
          socket.write(frame(Opcode.Actors, message.id, encodeActors([{ id: 1, x: 17, y: 5, z: 0, heading: 0, walking: true }])));
          socket.write(frame(Opcode.Bears, 1, encodeActors([{ id: 2, x: 17, y: 5, z: 1, heading: 0, walking: false }])));
        } else {
          const p = decodePosition(message.body);
          requested.push(p);
          socket.write(frame(Opcode.Region, message.id, encodeRegion({
            ...p, blocks: new Uint16Array(REGION_VOLUME).fill(EMPTY)
          })));
        }
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const connection = new WorldConnection(server.address().port);
  t.after(async () => {
    connection.disconnect();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  const login = await connection.login('alice', 'secret');
  assert.equal(login.displayName, 'Test');
  assert.deepEqual([...login.textures[0].png], [1, 2, 3]);
  assert.equal(login.entities[0].name, 'player');
  assert.equal(login.entities[0].type, 'human');
  assert.deepEqual([...login.entities[0].png], [4, 5]);
  const bearsReceived = once(connection, 'bears');
  assert.throws(() => connection.move({ x: NaN, y: 0, z: 0 }));
  let count = 0;
  let loaded;
  connection.on('region', () => { if (++count === 125) loaded(); });
  const first = new Promise(resolve => { loaded = resolve; });
  connection.move({ x: 0, y: 0, z: 0 });
  connection.move({ x: 1, y: 0, z: 0 });
  await first;
  assert.equal(requested.length, 125);
  const second = new Promise(resolve => {
    connection.on('region', () => { if (count === 150) resolve(); });
  });
  connection.move({ x: 16, y: 0, z: 0 });
  await second;
  assert.equal(requested.length, 150);
  assert.ok(requested.slice(125).every(p => p.x === 3));
  const [actors] = await once(connection, 'actors');
  assert.equal(actors[0].id, 1);
  const [bears] = await bearsReceived;
  assert.equal(bears[0].id, 2);
  assert.equal(requested.length, 150);
});
