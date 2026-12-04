import { EMPTY, MAX_COORD, REGION_SIZE, type Actor, type Position } from '@adv/protocol';
import { GRASS, SAND, isForest, isGrassland, isDesert, terrainHeight, type WorldStore } from './world.js';

export interface BearCandidate { rx: number; rz: number; x: number; y: number; z: number; heading: number }

function hash(x: number, z: number, seed: number): number {
  let value = (Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495) ^ seed) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return (value ^ (value >>> 16)) >>> 0;
}

// Legacy names identify the forest population; the catalog now selects goblins.
export function forestBearCandidates(world: WorldStore, center: Position, radius = 2, smallHuman = false): BearCandidate[] {
  return groundCandidates(world, center, radius, smallHuman, 'forest');
}

export function grassSnakeCandidates(world: WorldStore, center: Position, radius = 2): BearCandidate[] {
  return groundCandidates(world, center, radius, true, 'grassland');
}

export function desertScorpionCandidates(world: WorldStore, center: Position, radius = 2): BearCandidate[] {
  return groundCandidates(world, center, radius, true, 'desert');
}

function groundCandidates(world: WorldStore, center: Position, radius: number, smallHuman: boolean,
  habitat: 'forest' | 'grassland' | 'desert'): BearCandidate[] {
  const bears: BearCandidate[] = [];
  const seed = habitat === 'desert' ? world.seed ^ 0x3c6ef372 : habitat === 'grassland' ? world.seed ^ 0x6a09e667 : world.seed;
  const suitable = habitat === 'desert' ? isDesert : habitat === 'grassland' ? isGrassland : isForest;
  const surface = habitat === 'desert' ? SAND : GRASS;
  for (let rz = Math.max(-MAX_COORD, center.z - radius); rz <= Math.min(MAX_COORD, center.z + radius); rz++) {
    for (let rx = Math.max(-MAX_COORD, center.x - radius); rx <= Math.min(MAX_COORD, center.x + radius); rx++) {
      const regionHash = hash(rx, rz, seed);
      if (habitat !== 'forest' ? regionHash % 3 !== 0 : regionHash % 3 === 0) continue;
      for (let attempt = 0; attempt < 8; attempt++) {
        const sample = hash(rx, rz, seed ^ Math.imul(attempt + 1, 0x45d9f3b));
        const x = rx * REGION_SIZE + 1 + sample % (REGION_SIZE - 2);
        const z = rz * REGION_SIZE + 1 + (sample >>> 8) % (REGION_SIZE - 2);
        if (!suitable(x, z, world.seed)) continue;
        const y = terrainHeight(x, z, world.seed) + 1;
        if (Math.abs(Math.floor(y / REGION_SIZE) - center.y) > radius) continue;
        let clear = true;
        const clearance = smallHuman && habitat === 'forest' ? 0 : 1;
        for (let dz = -clearance; dz <= clearance && clear; dz++) for (let dx = -clearance; dx <= clearance && clear; dx++) {
          if (world.getLoadedBlock({ x: x + dx, y: y - 1, z: z + dz }) !== surface ||
              world.getLoadedBlock({ x: x + dx, y, z: z + dz }) !== EMPTY ||
              (!smallHuman && world.getLoadedBlock({ x: x + dx, y: y + 1, z: z + dz }) !== EMPTY)) clear = false;
        }
        if (!clear) continue;
        bears.push({ rx, rz, x: x + 0.5, y, z: z + 0.5, heading: (sample >>> 16) / 0x10000 * Math.PI * 2 - Math.PI });
        break;
      }
    }
  }
  return bears.slice(0, 128);
}

export function forestBears(world: WorldStore, center: Position, radius = 2, smallHuman = false): Actor[] {
  return candidateActors(forestBearCandidates(world, center, radius, smallHuman), world.seed);
}

export function grassSnakes(world: WorldStore, center: Position, radius = 2): Actor[] {
  return candidateActors(grassSnakeCandidates(world, center, radius), world.seed ^ 0x6a09e667);
}

export function desertScorpions(world: WorldStore, center: Position, radius = 2): Actor[] {
  return candidateActors(desertScorpionCandidates(world, center, radius), world.seed ^ 0x3c6ef372);
}

function candidateActors(candidates: BearCandidate[], seed: number): Actor[] {
  const ids = new Set<number>();
  return candidates.flatMap(({ rx, rz, ...candidate }) => {
    const id = hash(rx, rz, seed) || 1;
    if (ids.has(id)) return [];
    ids.add(id);
    return [{ ...candidate, id, walking: false }];
  });
}
