import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { ChestLids, lidAngle, OPEN_ANGLE } from '../dist/chest-lid.js';
import { chestType } from '@adv/world';

const atlas = () => ({ rows: new Map([[chestType(0), 0]]), height: 32, material: new THREE.MeshBasicMaterial() });

test('an opened chest lid swings up about its back edge, then shuts and goes away on close', () => {
  const scene = new THREE.Scene();
  const lids = new ChestLids(scene, atlas());
  lids.open(4, 10, -2, 3);
  assert.equal(scene.children.length, 0, 'only chest blocks get a lid');
  lids.open(4, 10, -2, chestType(0));
  assert.equal(scene.children.length, 2);
  const [group] = scene.children;
  const front = () => group.children[0].getWorldPosition(new THREE.Vector3());
  assert.ok(Math.abs(front().y - (11 - 11 / 64)) < 0.01, 'closed, the lid covers the top of the chest');
  lids.update(0.1);
  assert.ok(lids.swing > 0 && lids.swing < 1, 'the lid opens over time');
  for (let i = 0; i < 10; i++) lids.update(0.1);
  assert.equal(lids.swing, 1);
  // Facing +x, the hinge is the -x edge and the lid's middle rises above it.
  assert.ok(front().y > 11.3 && front().x < 4.5);
  lids.close();
  lids.update(0.1);
  assert.equal(scene.children.length, 2, 'the lid swings shut before it goes');
  for (let i = 0; i < 10; i++) lids.update(0.1);
  assert.equal(scene.children.length, 0);
  lids.open(1, 2, 3, chestType(0));
  lids.removeAt(1, 2, 3);
  assert.equal(scene.children.length, 0, 'a broken chest loses its lid at once');
});

test('the lid angle eases from shut to fully open', () => {
  assert.equal(lidAngle(0), 0);
  assert.equal(lidAngle(1), OPEN_ANGLE);
  assert.ok(Math.abs(lidAngle(0.5) - OPEN_ANGLE / 2) < 1e-9);
  assert.ok(lidAngle(0.1) < OPEN_ANGLE * 0.1);
});
