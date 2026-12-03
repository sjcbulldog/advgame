import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { cameraRelativeMovement } from '../dist/movement.js';

const offset = new THREE.Vector3(22, 20, 26);
const up = new THREE.Vector3(0, 1, 0);

test('WASD follows the camera ground-plane facing and strafing directions before and after rotation', () => {
  for (const heading of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
    const camera = new THREE.PerspectiveCamera();
    camera.position.copy(offset).applyAxisAngle(up, heading);
    camera.lookAt(0, 0, 0);
    const forward = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
    const right = forward.clone().cross(up);
    for (const [input, expected] of [
      [new THREE.Vector3(0, 0, -1), forward],
      [new THREE.Vector3(0, 0, 1), forward.clone().negate()],
      [new THREE.Vector3(1, 0, 0), right],
      [new THREE.Vector3(-1, 0, 0), right.clone().negate()]
    ]) {
      const actual = cameraRelativeMovement(input, offset, heading);
      assert.ok(actual.distanceTo(expected) < 1e-10);
      assert.equal(actual.y, 0);
    }
  }
});

test('camera rotation preserves world-vertical controls and normalized diagonal speed', () => {
  for (const heading of [0, Math.PI / 2]) {
    assert.ok(cameraRelativeMovement(up, offset, heading).distanceTo(up) < 1e-10);
    assert.ok(cameraRelativeMovement(up.clone().negate(), offset, heading).distanceTo(up.clone().negate()) < 1e-10);
    const diagonal = cameraRelativeMovement(new THREE.Vector3(1, 1, -1), offset, heading);
    assert.ok(Math.abs(diagonal.length() - 1) < 1e-10);
    assert.ok(Math.abs(diagonal.y - 1 / Math.sqrt(3)) < 1e-10);
  }
});
