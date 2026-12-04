import { EMPTY, MAX_COORD, REGION_SIZE, type Actor, type Position } from '@adv/protocol';
import type { GroundCell, LoadedBlock } from './combat-geometry.js';
import type { BearSpawn } from './bear-spawns.js';

export interface ActiveBear {
  smallHuman: boolean;
  spawn: BearSpawn;
  actor: Actor;
  seen: number;
  lastPlan: number;
  nextAttack: number;
  path: GroundCell[];
  nextWander?: number;
  segment?: { from: GroundCell; to: GroundCell };
}

export class BearCombat {
  private readonly bears = new Map<number, ActiveBear>();
  constructor(private readonly smallHuman = false) {}

  visit(spawn: BearSpawn, now: number): ActiveBear | undefined {
    let bear = this.bears.get(spawn.id);
    if (!bear) {
      if (this.bears.size >= 2048) return undefined;
      bear = { spawn, smallHuman: this.smallHuman, actor: { id: spawn.id, x: spawn.x, y: spawn.y, z: spawn.z, heading: spawn.heading, walking: false },
        seen: now, lastPlan: 0, nextAttack: 0, path: [] };
      this.bears.set(spawn.id, bear);
    }
    bear.seen = now;
    return bear;
  }

  get(id: number): ActiveBear | undefined { return this.bears.get(id); }
  active(): Iterable<ActiveBear> { return this.bears.values(); }
  sweep(now: number): void {
    for (const [id, bear] of this.bears) if (now - bear.seen > 5000) this.bears.delete(id);
  }
  reset(bear: ActiveBear): void {
    bear.actor = { id: bear.spawn.id, x: bear.spawn.x, y: bear.spawn.y, z: bear.spawn.z, heading: bear.spawn.heading, walking: false };
    bear.path = [];
    bear.segment = undefined;
    bear.lastPlan = bear.nextAttack = 0;
  }
}

export function bearCanStand(cell: GroundCell, getBlock: LoadedBlock,
  solid: (type: number) => boolean = type => type !== EMPTY, smallHuman = false): boolean {
  const radius = smallHuman ? 0 : 1;
  for (let x = cell.x - radius; x <= cell.x + radius; x++) for (let z = cell.z - radius; z <= cell.z + radius; z++) {
    const below = getBlock({ x, y: cell.y - 1, z });
    const feet = getBlock({ x, y: cell.y, z });
    if (below === undefined || feet === undefined || !solid(below) || solid(feet)) return false;
    if (!smallHuman) {
      const head = getBlock({ x, y: cell.y + 1, z });
      if (head === undefined || solid(head)) return false;
    }
  }
  return true;
}

export function planBear(bear: ActiveBear, target: Position, getBlock: LoadedBlock,
  solid: (type: number) => boolean): void {
  if (bear.segment) return;
  const start = { x: Math.floor(bear.actor.x), y: Math.floor(bear.actor.y), z: Math.floor(bear.actor.z) };
  const limit = (MAX_COORD + 2) * REGION_SIZE;
  if (![target.x, target.y, target.z].every(value => Number.isFinite(value) && Math.abs(value) <= limit) ||
      !bearCanStand(start, getBlock, solid, bear.smallHuman)) { bear.path = []; bear.actor.walking = false; return; }
  const key = (cell: GroundCell) => `${cell.x},${cell.y},${cell.z}`;
  const distance = (cell: GroundCell) => Math.hypot(cell.x + 0.5 - target.x, cell.y - target.y, cell.z + 0.5 - target.z);
  const parents = new Map<string, GroundCell | undefined>([[key(start), undefined]]);
  const queue = [start];
  let best = start, bestDistance = distance(start);
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (bestDistance <= (bear.smallHuman ? 0.75 : 1.5)) break;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const step = bear.smallHuman ? 1 : 3;
      for (const [stride, dy] of [[1, 0], [step, 1], [step, -1]]) {
        const next = { x: current.x + dx * stride, y: current.y + dy, z: current.z + dz * stride };
        if (queue.length >= 512 || parents.has(key(next)) ||
            Math.hypot(next.x - start.x, next.y - start.y, next.z - start.z) > 32 ||
            !bearCanStand(next, getBlock, solid, bear.smallHuman) ||
            (dy && !bearClearStep(current, next, getBlock, solid, bear.smallHuman))) continue;
        parents.set(key(next), current);
        queue.push(next);
        const d = distance(next);
        if (d < bestDistance) { best = next; bestDistance = d; }
      }
    }
  }
  const path: GroundCell[] = [];
  while (parents.get(key(best))) {
    path.unshift(best);
    best = parents.get(key(best))!;
  }
  bear.path = path;
  if (!bear.path.length) bear.actor.walking = false;
}

function bearClearStep(from: GroundCell, to: GroundCell, getBlock: LoadedBlock,
  solid: (type: number) => boolean, smallHuman: boolean): boolean {
  const dx = Math.sign(to.x - from.x), dz = Math.sign(to.z - from.z);
  const y = Math.max(from.y, to.y);
  const radius = smallHuman ? 0 : 1, stride = smallHuman ? 1 : 3;
  for (let n = 0; n <= stride; n++) for (let x = -radius; x <= radius; x++) for (let z = -radius; z <= radius; z++) {
    for (let height = 0; height < (smallHuman ? 1 : 2); height++) {
      const block = getBlock({ x: from.x + dx * n + x, y: y + height, z: from.z + dz * n + z });
      if (block === undefined || solid(block)) return false;
    }
  }
  return true;
}

export function moveBear(bear: ActiveBear, distance: number, getBlock: LoadedBlock,
  solid: (type: number) => boolean): void {
  while (distance > 0 && bear.path.length) {
    const cell = bear.path[0];
    const from = bear.segment?.from ?? { x: Math.floor(bear.actor.x), y: Math.floor(bear.actor.y), z: Math.floor(bear.actor.z) };
    if (!bearCanStand(cell, getBlock, solid, bear.smallHuman) ||
        (cell.y !== from.y && !bearClearStep(from, cell, getBlock, solid, bear.smallHuman))) {
      if (bear.segment && bearCanStand(from, getBlock, solid, bear.smallHuman)) {
        bear.actor.x = from.x + 0.5; bear.actor.y = from.y; bear.actor.z = from.z + 0.5;
      }
      bear.path = []; bear.segment = undefined; break;
    }
    if (!bear.segment) {
      bear.segment = { from, to: cell };
      if (cell.y > from.y) bear.actor.y = cell.y;
    }
    const dx = cell.x + 0.5 - bear.actor.x, dz = cell.z + 0.5 - bear.actor.z;
    const remaining = Math.hypot(dx, dz);
    if (remaining > 1e-9) bear.actor.heading = Math.atan2(-dx, -dz);
    if (remaining <= distance) {
      bear.actor.x = cell.x + 0.5;
      bear.actor.z = cell.z + 0.5;
      bear.actor.y = cell.y;
      bear.path.shift();
      bear.segment = undefined;
      distance = 0;
    } else {
      bear.actor.x += dx / remaining * distance;
      bear.actor.z += dz / remaining * distance;
      distance = 0;
    }
  }
  bear.actor.walking = bear.path.length > 0;
}
