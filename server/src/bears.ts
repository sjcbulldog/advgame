import { EMPTY, MAX_COORD, REGION_SIZE, type Actor, type Position } from '@adv/protocol';
import { GRASS, isForest, terrainHeight, type WorldStore } from './world.js';

export interface BearCandidate { rx: number; rz: number; x: number; y: number; z: number; heading: number }

function hash(x: number, z: number, seed: number): number {
  let value = (Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495) ^ seed) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return (value ^ (value >>> 16)) >>> 0;
}

// Each region deterministically supplies at most one bear; only already-loaded ground is inspected.
export function forestBearCandidates(world: WorldStore, center: Position, radius = 2): BearCandidate[] {
  const bears: BearCandidate[] = [];
  for (let rz = Math.max(-MAX_COORD, center.z - radius); rz <= Math.min(MAX_COORD, center.z + radius); rz++) {
    for (let rx = Math.max(-MAX_COORD, center.x - radius); rx <= Math.min(MAX_COORD, center.x + radius); rx++) {
      const regionHash = hash(rx, rz, world.seed);
      if (regionHash % 3 === 0) continue;
      for (let attempt = 0; attempt < 8; attempt++) {
        const sample = hash(rx, rz, world.seed ^ Math.imul(attempt + 1, 0x45d9f3b));
        const x = rx * REGION_SIZE + 1 + sample % (REGION_SIZE - 2);
        const z = rz * REGION_SIZE + 1 + (sample >>> 8) % (REGION_SIZE - 2);
        if (!isForest(x, z, world.seed)) continue;
        const y = terrainHeight(x, z, world.seed) + 1;
        if (Math.abs(Math.floor(y / REGION_SIZE) - center.y) > radius) continue;
        let clear = true;
        for (let dz = -1; dz <= 1 && clear; dz++) for (let dx = -1; dx <= 1 && clear; dx++) {
          if (world.getLoadedBlock({ x: x + dx, y: y - 1, z: z + dz }) !== GRASS ||
              world.getLoadedBlock({ x: x + dx, y, z: z + dz }) !== EMPTY ||
              world.getLoadedBlock({ x: x + dx, y: y + 1, z: z + dz }) !== EMPTY) clear = false;
        }
        if (!clear) continue;
        bears.push({ rx, rz, x: x + 0.5, y, z: z + 0.5, heading: (sample >>> 16) / 0x10000 * Math.PI * 2 - Math.PI });
        break;
      }
    }
  }
  return bears.slice(0, 128);
}

export function forestBears(world: WorldStore, center: Position, radius = 2): Actor[] {
  const ids = new Set<number>();
  return forestBearCandidates(world, center, radius).flatMap(({ rx, rz, ...candidate }) => {
    const id = hash(rx, rz, world.seed) || 1;
    if (ids.has(id)) return [];
    ids.add(id);
    return [{ ...candidate, id, walking: false }];
  });
}
