import * as THREE from 'three';
import type { WorldPosition } from './bridge.js';

export const EYE_HEIGHT = 1.6;
const up = new THREE.Vector3(0, 1, 0);

export function turnWithMouse(heading: number, movementX: number): number {
  return heading - movementX * 0.0025;
}

export function updateFirstPersonCamera(camera: THREE.Camera, position: WorldPosition, heading: number): void {
  camera.position.set(position.x, position.y + EYE_HEIGHT, position.z);
  camera.quaternion.setFromAxisAngle(up, heading);
}
