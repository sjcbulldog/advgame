import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { createPlayerView, PLAYER_RADIUS } from '../dist/player.js';
import { GroundedPlayer } from '../dist/grounded-player.js';
import { Terrain, EMPTY } from '../dist/terrain.js';

function controller(height, maxY = 16) {
  const position = { x: 0.5, y: 12, z: 0.5 };
  const player = new GroundedPlayer(position, (x, y, z) => y <= height(x, z) ? 0 : EMPTY);
  assert.equal(player.spawn(-16, maxY), true);
  return player;
}

test('server-directed spawn waits for the exact supported location to load', () => {
  const position = { x: 0.5, y: 7, z: 0.5 };
  let loaded = false;
  const player = new GroundedPlayer(position, (_x, y) => y < 3 ? 0 : y < 6 ? EMPTY :
    loaded ? y === 6 ? 0 : EMPTY : undefined);
  assert.equal(player.spawnAt(7), false);
  assert.equal(player.spawned, false);
  loaded = true;
  assert.equal(player.spawnAt(7), true);
  assert.equal(player.position.y, 7);
  assert.equal(player.grounded, true);
});

test('walking through water halves horizontal speed and restores it on dry ground', () => {
  const makePlayer = water => {
    const position = { x: 0.5, y: 1, z: 0.5 };
    const player = new GroundedPlayer(position, (x, y, z) => y <= 0 ? 0 : y === 1 && water(x, z) ? 5 : EMPTY, type => type !== 5);
    assert.equal(player.spawn(-1, 4), true);
    return player;
  };
  const dry = makePlayer(() => false);
  const wet = makePlayer(() => true);
  dry.update(2, 1, 1);
  wet.update(2, 1, 1);
  assert.ok(Math.abs(dry.position.x - 2.5) < 1e-6);
  assert.ok(Math.abs(wet.position.x - 1.5) < 1e-6);
  assert.ok(Math.abs(wet.position.z - 1) < 1e-6);
  const entering = makePlayer(x => x >= 1);
  entering.update(2, 0, 1);
  assert.ok(Math.abs(entering.position.x - 1.75) < 0.06);
  const leaving = makePlayer(x => x < 1);
  leaving.update(2, 0, 1);
  assert.ok(Math.abs(leaving.position.x - 2) < 0.06);
  const flying = makePlayer(() => true);
  flying.toggleFlying();
  flying.update(2, 0, 1);
  assert.ok(Math.abs(flying.position.x - 2.5) < 1e-6);
});

test('flying holds altitude, rises on request, and toggling off lets the player fall to the ground', () => {
  const player = controller(() => 0);
  const ground = player.position.y;
  assert.equal(player.toggleFlying(), true);
  player.update(0, 0, 0.1, 0);
  assert.equal(player.position.y, ground);
  for (let i = 0; i < 10; i++) player.update(0, 0, 0.1, 1);
  assert.ok(player.position.y > ground + 5);
  const height = player.position.y;
  player.update(0, 0, 0.5, 0);
  assert.equal(player.position.y, height);
  assert.equal(player.toggleFlying(), false);
  for (let i = 0; i < 60; i++) player.update(0, 0, 0.05);
  assert.equal(player.position.y, ground);
  assert.equal(player.grounded, true);
});

test('player model is 1.8 blocks high with a sphere head, tube limbs and feet at its origin', () => {
  const player = createPlayerView();
  const bounds = new THREE.Box3().setFromObject(player);
  assert.ok(Math.abs(bounds.min.y) < 1e-6);
  assert.ok(Math.abs(bounds.max.y - bounds.min.y - 1.8) < 1e-6);
  assert.ok(player.getObjectByName('head').geometry instanceof THREE.SphereGeometry);
  assert.ok(player.children.filter(part => part.name !== 'head').every(part => part.geometry instanceof THREE.CylinderGeometry));
  assert.ok(Math.max(Math.abs(bounds.min.x), bounds.max.x) <= PLAYER_RADIUS);
  player.traverse(part => {
    if (part instanceof THREE.Mesh) part.geometry.dispose();
  });
  for (const material of new Set(player.children.map(part => part.material))) material.dispose();
});

test('player material sections cover head, arms, body and legs and restore defaults', () => {
  const player = createPlayerView();
  const materials = Object.fromEntries(['head', 'arms', 'body', 'legs'].map(name =>
    [name, new THREE.MeshStandardMaterial()]));
  const originals = new Map(player.children.map(mesh => [mesh.name, mesh.material]));
  player.applyMaterials(materials);
  for (const [section, names] of Object.entries({
    head: ['head', 'neck'],
    arms: ['left-upper-arm', 'left-forearm', 'right-upper-arm', 'right-forearm'],
    body: ['body', 'shoulders'],
    legs: ['hips', 'left-thigh', 'left-shin', 'left-foot', 'right-thigh', 'right-shin', 'right-foot']
  })) {
    for (const name of names) assert.equal(player.getObjectByName(name).material, materials[section], name);
  }
  player.clearMaterials();
  for (const mesh of player.children) assert.equal(mesh.material, originals.get(mesh.name));
  for (const material of Object.values(materials)) material.dispose();
});
test('walking swings opposite limbs, keeps joints connected and plants a foot without clipping the ground', () => {
  const player = createPlayerView();
  const foot = side => player.getObjectByName(`${side}-foot`);
  const neutralZ = foot('left').position.z;
  player.updateWalking(0.2, 0.1, true);
  assert.ok((foot('left').position.z - neutralZ) * (foot('right').position.z - neutralZ) < 0);
  assert.ok(player.getObjectByName('left-forearm').position.z * (foot('left').position.z - neutralZ) < 0);
  const endpoint = (mesh, sign) => new THREE.Vector3(0, sign * 0.5, 0).applyMatrix4(mesh.matrixWorld);
  for (let frame = 0; frame < 60; frame++) {
    player.updateWalking(0.04, 1 / 60, true);
    player.updateMatrixWorld(true);
    for (const side of ['left', 'right']) {
      for (const [upper, lower] of [['upper-arm', 'forearm'], ['thigh', 'shin']]) {
        assert.ok(endpoint(player.getObjectByName(`${side}-${upper}`), 1)
          .distanceTo(endpoint(player.getObjectByName(`${side}-${lower}`), -1)) < 1e-6);
      }
    }
    const bounds = new THREE.Box3().setFromObject(player);
    assert.ok(bounds.min.y >= -1e-6);
    const lowestFoot = Math.min(foot('left').position.y, foot('right').position.y);
    assert.ok(Math.abs(lowestFoot - 0.05) < 1e-6);
    assert.ok(Math.abs(bounds.max.y - 1.8) < 1e-6);
  }
});

test('head texture face points forward with the player', () => {
  const player = createPlayerView();
  const head = player.getObjectByName('head');
  const faceU = 14 / 32;
  const faceDirection = new THREE.Vector3(-Math.cos(2 * Math.PI * faceU), 0, Math.sin(2 * Math.PI * faceU));
  for (const heading of [0, Math.PI / 2, -Math.PI / 2]) {
    player.rotation.y = heading;
    player.updateMatrixWorld(true);
    const actual = faceDirection.clone().transformDirection(head.matrixWorld);
    const expected = new THREE.Vector3(0, 0, -1).applyQuaternion(player.quaternion);
    assert.ok(actual.distanceTo(expected) < 1e-6);
  }
});

test('walking settles to a neutral pose when stopped, blocked or falling', () => {
  const player = createPlayerView();
  const neutral = player.children.map(part => part.position.clone());
  for (const grounded of [true, false]) {
    player.updateWalking(0.2, 0.1, true);
    for (let frame = 0; frame < 60; frame++) player.updateWalking(grounded ? 0 : 0.2, 1 / 60, grounded);
    player.children.forEach((part, i) => assert.ok(part.position.distanceTo(neutral[i]) < 1e-6));
  }
});

test('terrain lookup crosses negative region boundaries and distinguishes empty from unloaded', () => {
  const terrain = new Terrain(2);
  const blocks = new Uint16Array(8).fill(EMPTY);
  blocks[0] = 0;
  blocks[7] = 2;
  terrain.setRegion({ x: -1, y: -1, z: -1, blocks });
  assert.equal(terrain.getBlock(-2, -2, -2), 0);
  assert.equal(terrain.getBlock(-1, -1, -1), 2);
  assert.equal(terrain.getBlock(-1, -2, -2), EMPTY);
  assert.equal(terrain.getBlock(0, -1, -1), undefined);
  terrain.deleteRegion({ x: -1, y: -1, z: -1 });
  assert.equal(terrain.getBlock(-1, -1, -1), undefined);
});

test('does not step up a block automatically but steps down', () => {
  const player = controller(x => x >= 1 && x < 3 ? 1 : 0);
  for (let i = 0; i < 80; i++) player.update(0.1, 0, 0.025);
  assert.ok(player.position.x < 1, 'blocked by the one-block rise');
  assert.equal(player.position.y, 1);
});

test('jumping while moving forward climbs a single block', () => {
  const player = controller(x => x >= 1 ? 1 : 0);
  player.jump();
  for (let i = 0; i < 240; i++) player.update(0.05, 0, 1 / 60);
  assert.ok(player.position.x > 2);
  assert.equal(player.position.y, 2);
  assert.equal(player.grounded, true);
});
test('jump rises 1.5 blocks, does not double jump and lands', () => {
  const player = controller(() => 0);
  const start = player.position.y;
  assert.equal(player.jump(), true);
  assert.equal(player.jump(), false);
  let max = start;
  for (let i = 0; i < 180; i++) {
    player.update(0, 0, 1 / 120);
    max = Math.max(max, player.position.y);
  }
  assert.ok(Math.abs(max - start - 1.5) < 0.002);
  assert.equal(player.position.y, start);
  assert.equal(player.grounded, true);
  assert.equal(player.jump(), true);
});

test('jump respects low ceilings and treats unloaded space as blocked', () => {
  for (const ceiling of [0, undefined]) {
    const position = { x: 0.5, y: 1, z: 0.5 };
    const player = new GroundedPlayer(position, (_x, y) => y <= 0 ? 0 : y >= 4 ? ceiling : EMPTY);
    assert.equal(player.spawn(-1, 4), true);
    assert.equal(player.jump(), true);
    let max = position.y;
    for (let i = 0; i < 180; i++) {
      player.update(0, 0, 1 / 120);
      max = Math.max(max, position.y);
    }
    assert.ok(max <= 4 - 1.8 + 1e-6);
    assert.equal(position.y, 1);
    assert.equal(player.grounded, true);
  }
});

test('jump can land on a one-block platform', () => {
  const player = controller(x => x >= 1 ? 1 : 0);
  assert.equal(player.jump(), true);
  for (let i = 0; i < 120; i++) {
    player.update(i < 35 ? 0.04 : 0, 0, 1 / 120);
  }
  assert.ok(player.position.x > 1);
  assert.equal(player.position.y, 2);
  assert.equal(player.grounded, true);
});

test('blocks taller climbs and steps under low ceilings without tunneling', () => {
  const wall = controller(x => x >= 1 ? 2 : 0);
  wall.update(8, 0, 0.1);
  assert.ok(wall.position.x + PLAYER_RADIUS <= 1 + 1e-6);
  assert.equal(wall.position.y, 1);
  const position = { x: 0.5, y: 1, z: 0.5 };
  const ceiling = new GroundedPlayer(position, (x, y) => y <= (x >= 1 ? 1 : 0) || y === 3 ? 0 : EMPTY);
  assert.equal(ceiling.spawn(-16, 3), true);
  ceiling.update(2, 0, 0.1);
  assert.ok(position.x + PLAYER_RADIUS <= 1 + 1e-6);
  assert.equal(position.y, 1);
});

test('falls down larger drops and lands with feet on the lower surface', () => {
  const player = controller(x => x >= 1 ? -3 : 0);
  player.update(2, 0, 0.1);
  assert.equal(player.grounded, false);
  assert.ok(player.position.y < 1 && player.position.y > -2);
  for (let i = 0; i < 30; i++) player.update(0, 0, 0.1);
  assert.equal(player.grounded, true);
  assert.equal(player.position.y, -2);
});

test('waits for loaded ground before spawning and cannot walk through unknown regions', () => {
  const position = { x: 0.5, y: 12, z: 0.5 };
  let loaded = false;
  const player = new GroundedPlayer(position, (x, y) => {
    if (!loaded || x >= 1) return undefined;
    return y <= 0 ? 0 : EMPTY;
  });
  assert.equal(player.spawn(-16, 16), false);
  player.update(1, 0, 0.1);
  assert.deepEqual(position, { x: 0.5, y: 12, z: 0.5 });
  loaded = true;
  assert.equal(player.spawn(-16, 16), true);
  player.update(2, 0, 0.1);
  assert.ok(position.x + PLAYER_RADIUS <= 1 + 1e-6);
  assert.equal(position.y, 1);
});

test('pauses falling at unloaded ground and resumes when the lower terrain arrives', () => {
  let loaded = false;
  const position = { x: 0.5, y: 12, z: 0.5 };
  const player = new GroundedPlayer(position, (x, y) => {
    if (x < 1) return y <= 4 ? 0 : EMPTY;
    if (y <= 0 && !loaded) return undefined;
    return y <= 0 ? 0 : EMPTY;
  });
  assert.equal(player.spawn(-16, 16), true);
  player.update(2, 0, 0.1);
  for (let i = 0; i < 30; i++) player.update(0, 0, 0.1);
  assert.ok(position.y >= 1 && position.y < 2);
  assert.equal(player.grounded, false);
  loaded = true;
  for (let i = 0; i < 30; i++) player.update(0, 0, 0.1);
  assert.equal(position.y, 1);
  assert.equal(player.grounded, true);
});
