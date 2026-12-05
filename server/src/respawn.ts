import { EMPTY, type PlayerState, type Position } from '@adv/protocol';

// Search a bounded area near the spawn column (origin). A usable cell has a supported
// neighbour, so a player is not revived inside a one-block enclosure.
export function findRespawn(getBlock: (p: Position) => number | undefined, solid: (type: number) => boolean,
  ground: (x: number, z: number) => number, origin: { x: number; z: number } = { x: 0, z: 0 }): PlayerState | undefined {
  const block = (x: number, y: number, z: number) => getBlock({ x, y, z });
  const free = (type: number | undefined) => type !== undefined && (type === EMPTY || !solid(type)) && type !== 5;
  const standable = (x: number, y: number, z: number) => {
    const below = block(x, y - 1, z);
    return below !== undefined && below !== EMPTY && solid(below) &&
      free(block(x, y, z)) && free(block(x, y + 1, z));
  };
  for (let radius = 0; radius <= 8; radius++) {
    for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue;
      const x = origin.x + dx, z = origin.z + dz;
      const base = ground(x, z) + 1;
      for (let offset = 0; offset <= 64; offset++) for (const y of offset ? [base + offset, base - offset] : [base]) {
        if (!standable(x, y, z)) continue;
        const exit = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) =>
          [0, 1, -1].some(dy => standable(x + dx, y + dy, z + dz) &&
            (dy <= 0 || free(block(x, y + 2, z))) &&
            (dy >= 0 || free(block(x + dx, y + 2, z + dz)))));
        if (exit) return { x: x + 0.5, y, z: z + 0.5, heading: 0, walking: false };
      }
    }
  }
  return undefined;
}
