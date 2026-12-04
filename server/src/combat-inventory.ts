import type { Position } from '@adv/protocol';
import type { ObjectStore } from './objects.js';
import type { NpcHome, WorldStore } from './world.js';

// The caller must persist world and objects together with the death state.
export function dropNpcItems(world: WorldStore, objects: ObjectStore, home: NpcHome, at: Position): number {
  const index = world.npcHomes.indexOf(home);
  if (index < 0) throw new Error('Unknown NPC home');
  const stock = home.gives ? [{ id: 1, ...home.gives }] : home.stock ?? [];
  const count = objects.dropNpcInventory(index + 1, stock, at);
  delete home.gives;
  home.stock = [];
  return count;
}

// Called only as part of a respawn; indexed stock is restored only if absent everywhere.
export function restoreNpcStock(world: WorldStore, objects: ObjectStore, home: NpcHome): boolean {
  const index = world.npcHomes.indexOf(home);
  if (index < 0 || home.initialStock === undefined || home.gives || home.stock?.length ||
      objects.npcInventory(index + 1).length) return false;
  const refs = new Set<string>();
  for (const other of world.npcHomes) {
    for (const item of other.gives ? [other.gives] : other.stock ?? []) {
      if (item.questRef) refs.add(item.questRef);
    }
  }
  home.stock = [];
  for (const item of home.initialStock) {
    if (item.questRef && (refs.has(item.questRef) || objects.hasQuestRef(item.questRef))) continue;
    home.stock.push({ ...item });
    if (item.questRef) refs.add(item.questRef);
  }
  return true;
}
