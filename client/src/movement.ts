import * as THREE from 'three';

const up = new THREE.Vector3(0, 1, 0);

export function cameraRelativeMovement(input: THREE.Vector3, cameraOffset: THREE.Vector3, heading: number): THREE.Vector3 {
  const yaw = Math.atan2(cameraOffset.x, cameraOffset.z) + heading;
  return input.clone().normalize().applyAxisAngle(up, yaw);
}
