import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { turnWithMouse, updateFirstPersonCamera } from '../dist/first-person.js';
import { cameraRelativeMovement } from '../dist/movement.js';

test('eye-level camera faces the player heading and WASD follows that direction', () => {
  const camera = new THREE.PerspectiveCamera();
  const position = { x: 3, y: 5, z: -2 };
  for (const heading of [0, Math.PI / 2, -Math.PI / 2]) {
    updateFirstPersonCamera(camera, position, heading);
    assert.deepEqual(camera.position.toArray(), [3, 6.6, -2]);
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const movement = cameraRelativeMovement(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 1), heading);
    assert.ok(forward.distanceTo(movement) < 1e-6);
  }
});

test('moving the mouse right turns the forward view right and left reverses it', () => {
  const heading = turnWithMouse(0, 200);
  const camera = new THREE.PerspectiveCamera();
  updateFirstPersonCamera(camera, { x: 0, y: 0, z: 0 }, heading);
  assert.ok(camera.getWorldDirection(new THREE.Vector3()).x > 0);
  assert.ok(Math.abs(turnWithMouse(heading, -200)) < 1e-6);
});
