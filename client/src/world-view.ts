import * as THREE from 'three';
import type { World } from '@adv/world';

export function createWorldView(world: World, colors: readonly number[]): {
  group: THREE.Group;
  materials: THREE.MeshStandardMaterial[];
} {
  const group = new THREE.Group();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const materials = colors.map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.8 }));

  for (const block of world) {
    const material = materials[block.type];
    if (!material) throw new RangeError(`No display information for block type ${block.type}`);
    const cube = new THREE.Mesh(geometry, material);
    cube.position.set(block.x, block.y, block.z);
    group.add(cube);
  }
  return { group, materials };
}
