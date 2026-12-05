import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { encodeObjectDefs, encodeEquipment, emptyEquipment, decodeEquip, encodeMobDefeated } from '@adv/protocol';
import { createServer } from 'node:net';
import { once } from 'node:events';
import * as THREE from 'three';
import { WorldConnection, surroundingRegions } from '../dist/connection.js';
import { bushesCrossBorder, createRegionView, disposeRegionView, regionIsNearby } from '../dist/region-view.js';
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

test('bush foliage reveals the wooden base and keeps upper leaves full height', () => {
  const size = 3;
  const blocks = new Uint16Array(size ** 3).fill(EMPTY);
  const set = (x, y, z, value) => { blocks[x + size * (y + size * z)] = value; };
  set(1, 1, 1, 8);
  set(2, 1, 1, 9);
  set(2, 2, 1, 10);
  set(2, 0, 1, 1);
  const material = new THREE.MeshStandardMaterial();
  const atlas = { material, rows: new Map([[1, 1], [8, 2], [9, 3], [10, 4]]), height: 160 };
  const mesh = createRegionView({ x: 0, y: 0, z: 0, blocks }, size, material, atlas);
  const position = mesh.geometry.getAttribute('position');
  const normal = mesh.geometry.getAttribute('normal');
  const vertices = [];
  for (let i = 0; i < position.count; i++) vertices.push({
    x: position.getX(i), y: position.getY(i), z: position.getZ(i),
    nx: normal.getX(i), ny: normal.getY(i)
  });
  assert.ok(vertices.some(v => v.x === 2 && v.y === 1 && v.z === 1 && v.nx === 1),
    'the exposed side of the wooden stem must not be culled');
  assert.ok(vertices.some(v => v.x === 2 && Math.abs(v.y - 1.4) < 1e-6 && v.z === 1 && v.ny === -1),
    'the lower foliage has a visible underside above the ground');
  assert.ok(vertices.some(v => v.x === 3 && v.y === 3 && v.z === 1 && v.ny === 1),
    'the upper foliage remains full height');
  disposeRegionView(mesh); material.dispose();
});

test('bush bases follow stems across region borders', () => {
  const size = 2;
  const left = { x: -1, y: 0, z: 0, blocks: new Uint16Array(8).fill(EMPTY) };
  const right = { x: 0, y: 0, z: 0, blocks: new Uint16Array(8).fill(EMPTY) };
  left.blocks[1] = 8;
  right.blocks[0] = 10;
  assert.equal(bushesCrossBorder(left, right, size), true);
  assert.equal(bushesCrossBorder(right, left, size), true);
  const material = new THREE.MeshStandardMaterial();
  const mesh = createRegionView(right, size, material, undefined, (x, y, z) =>
    x === -1 && y === 0 && z === 0 ? 8 : undefined);
  const position = mesh.geometry.getAttribute('position');
  assert.ok(Array.from({ length: position.count }, (_, i) => position.getY(i)).every(y => y >= 0.4 - 1e-6));
  right.blocks[0] = EMPTY;
  assert.equal(bushesCrossBorder(left, right, size), false);
  disposeRegionView(mesh); material.dispose();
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

test('cave minerals use their emissive material without exposing internal faces', () => {
  const material = new THREE.MeshStandardMaterial();
  const minerals = new THREE.MeshStandardMaterial({ emissive: 0xffffff });
  const atlas = { material, minerals, rows: new Map([[2, 1], [31, 2], [32, 3]]), height: 128 };
  const blocks = new Uint16Array(8).fill(EMPTY);
  blocks[0] = 2; blocks[1] = 31; blocks[3] = 32;
  const mesh = createRegionView({ x: 0, y: 0, z: 0, blocks }, 2, material, atlas);
  assert.equal(mesh.children.length, 1);
  assert.equal(mesh.children[0].material, minerals);
  assert.equal(mesh.children[0].geometry.getAttribute('position').count, 9 * 6);
  assert.equal(mesh.geometry.getAttribute('position').count, 5 * 6);
  disposeRegionView(mesh); material.dispose(); minerals.dispose();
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

test('wall torches are slender emissive shafts and do not hide the supporting wall', () => {
  const material = new THREE.MeshStandardMaterial();
  const minerals = new THREE.MeshStandardMaterial({ emissive: 0xffffff });
  const atlas = { material, minerals, rows: new Map([[2, 1], [33, 2]]), height: 96 };
  const blocks = new Uint16Array(8).fill(EMPTY);
  blocks[0] = 2; blocks[1] = 33;
  const mesh = createRegionView({ x: 0, y: 0, z: 0, blocks }, 2, material, atlas);
  assert.equal(mesh.geometry.getAttribute('position').count, 36);
  const torch = mesh.children.find(child => child.material === minerals);
  assert.ok(torch);
  const box = new THREE.Box3().setFromBufferAttribute(torch.geometry.getAttribute('position'));
  assert.ok(box.min.x >= 1 && box.max.x < 1.5);
  assert.ok(box.max.z - box.min.z < 0.2);
  assert.ok(box.max.y - box.min.y > 0.6 && box.max.y < 1);
  disposeRegionView(mesh); material.dispose(); minerals.dispose();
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
          socket.write(frame(Opcode.ObjectDefs, 1, encodeObjectDefs([{ id: 1000, name: 'Cap', type: 'snowcap', png: Buffer.from([1]), equip: 'head' }])));
          socket.write(frame(Opcode.Equipment, 1, encodeEquipment({ ...emptyEquipment(), head: 12 })));
          socket.write(frame(Opcode.Textures, message.id, encodeTextures([{ id: 0, png: Buffer.from([1, 2, 3]), equip: 'feet' }])));
        } else if (message.opcode === Opcode.GetEntities) {
          socket.write(frame(Opcode.Entities, message.id, encodeEntities([{ name: 'player', type: 'human', png: Buffer.from([4, 5]) }])));
        } else if (message.opcode === Opcode.GetActors) {
          socket.write(frame(Opcode.Actors, message.id, encodeActors([{ id: 1, x: 17, y: 5, z: 0, heading: 0, walking: true }])));
          socket.write(frame(Opcode.Bears, 1, encodeActors([{ id: 2, x: 17, y: 5, z: 1, heading: 0, walking: false }])));
          socket.write(frame(Opcode.Snakes, 1, encodeActors([{ id: 2, x: 18, y: 5, z: 1, heading: 0, walking: true }])));
          socket.write(frame(Opcode.Scorpions, 1, encodeActors([{ id: 2, x: 19, y: 5, z: 1, heading: 0, walking: true }])));
        } else if (message.opcode === Opcode.Equip) {
          const { slot, item } = decodeEquip(message.body);
          socket.write(frame(Opcode.Equipment, message.id, encodeEquipment({ ...emptyEquipment(), [slot]: item })));
        } else if (message.opcode === Opcode.Attack) {
          socket.write(frame(Opcode.MobDefeated, 1, encodeMobDefeated({ kind: 3, id: 2, name: 'goblin', gold: 3 })));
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
  const earlyEquipment = once(connection, 'equipment');
  const login = await connection.login('alice', 'secret');
  assert.equal((await earlyEquipment)[0].head, 12);
  assert.equal(login.textures[0].equip, 'feet');
  assert.equal(login.objects[0].equip, 'head');
  assert.equal(login.objects[0].id, 1000);
  const changedEquipment = once(connection, 'equipment');
  connection.equip('head', 0);
  assert.deepEqual((await changedEquipment)[0], emptyEquipment());
  assert.equal(login.displayName, 'Test');
  assert.deepEqual([...login.textures[0].png], [1, 2, 3]);
  assert.equal(login.entities[0].name, 'player');
  assert.equal(login.entities[0].type, 'human');
  assert.deepEqual([...login.entities[0].png], [4, 5]);
  const bearsReceived = once(connection, 'bears');
  const snakesReceived = once(connection, 'snakes');
  const scorpionsReceived = once(connection, 'scorpions');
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
  const [snakes] = await snakesReceived;
  assert.deepEqual(snakes, [{ id: 2, x: 18, y: 5, z: 1, heading: 0, walking: true }]);
  const [scorpions] = await scorpionsReceived;
  assert.deepEqual(scorpions, [{ id: 2, x: 19, y: 5, z: 1, heading: 0, walking: true }]);
  const defeated = once(connection, 'mob-defeated');
  connection.attack({ kind: 3, id: 2 });
  assert.deepEqual((await defeated)[0], { kind: 3, id: 2, name: 'goblin', gold: 3 });
  assert.equal(requested.length, 150);
});
