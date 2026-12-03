import { World } from '@adv/world';

export function createExampleWorld(): World {
  const world = new World();
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      world.set(x, -1, z, 1);
      world.set(x, 0, z, 0);
    }
  }
  world.set(-1, 1, 0, 2).set(0, 1, 0, 2).set(0, 2, 0, 2);
  return world;
}
