import * as THREE from 'three';
import type { WorldPosition } from './bridge.js';

export const EYE_HEIGHT = 1.6;
const up = new THREE.Vector3(0, 1, 0);

export function turnWithMouse(heading: number, movementX: number): number {
  return heading - movementX * 0.0025;
}

const MAX_PITCH = Math.PI / 2 - 0.05;
const right = new THREE.Vector3(1, 0, 0);

export function lookUpWithMouse(pitch: number, movementY: number): number {
  return Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch - movementY * 0.0025));
}

export function updateFirstPersonCamera(camera: THREE.Camera, position: WorldPosition, heading: number, pitch = 0): void {
  camera.position.set(position.x, position.y + EYE_HEIGHT, position.z);
  camera.quaternion.setFromAxisAngle(up, heading).multiply(new THREE.Quaternion().setFromAxisAngle(right, pitch));
}

// Walks the voxels along the view direction and returns the first non-empty block within reach.
export function targetBlock(
  position: WorldPosition, heading: number, pitch: number, reach: number,
  blockAt: (x: number, y: number, z: number) => number | undefined, empty: number
): WorldPosition | undefined {
  return targetFace(position, heading, pitch, reach, blockAt, empty)?.block;
}

// Like targetBlock, but also returns the empty cell in front of the struck face (where a new object would go).
export function targetFace(
  position: WorldPosition, heading: number, pitch: number, reach: number,
  blockAt: (x: number, y: number, z: number) => number | undefined, empty: number
): { block: WorldPosition; before?: WorldPosition; distance: number } | undefined {
  const origin = { x: position.x, y: position.y + EYE_HEIGHT, z: position.z };
  const dir = {
    x: -Math.sin(heading) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(heading) * Math.cos(pitch)
  };
  const cell = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) };
  const axes = ['x', 'y', 'z'] as const;
  const step = {} as Record<'x' | 'y' | 'z', number>;
  const next = {} as Record<'x' | 'y' | 'z', number>;
  const delta = {} as Record<'x' | 'y' | 'z', number>;
  for (const axis of axes) {
    step[axis] = dir[axis] > 0 ? 1 : -1;
    delta[axis] = dir[axis] === 0 ? Infinity : Math.abs(1 / dir[axis]);
    const edge = dir[axis] > 0 ? cell[axis] + 1 - origin[axis] : origin[axis] - cell[axis];
    next[axis] = dir[axis] === 0 ? Infinity : edge * delta[axis];
  }
  let before: WorldPosition | undefined;
  let distance = 0;
  for (;;) {
    const type = blockAt(cell.x, cell.y, cell.z);
    if (type !== undefined && type !== empty) return { block: { ...cell }, before, distance };
    const axis = axes.reduce((best, a) => next[a] < next[best] ? a : best);
    if (next[axis] > reach) return undefined;
    before = { ...cell };
    distance = next[axis];
    cell[axis] += step[axis];
    next[axis] += delta[axis];
  }
}
