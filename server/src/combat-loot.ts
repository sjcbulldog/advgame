import type { Position } from '@adv/protocol';
import type { CombatObjectTexture } from './resources.js';
import type { ObjectStore } from './objects.js';

const LOOT_TYPES = new Set(['axe', 'shovel', 'pickaxe', 'hammer', 'torch']);

function sample(random: () => number): number {
  const value = random();
  if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('Invalid loot random sample');
  return value;
}

export function rollNpcGold(random: () => number = Math.random): number {
  return 1 + Math.floor(sample(random) * 10);
}

export function dropMobItem(objects: ObjectStore, definitions: readonly CombatObjectTexture[], at: Position,
  random: () => number = Math.random): boolean {
  const candidates = definitions.flatMap((definition, index) => LOOT_TYPES.has(definition.type) ? [definition.id ?? index] : []);
  if (!candidates.length || sample(random) >= 0.25) return false;
  const def = candidates[Math.floor(sample(random) * candidates.length)];
  if (!objects.createItem(def, { at })) throw new Error('Cannot create mob loot');
  return true;
}
