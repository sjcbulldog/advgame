import { EMPTY, type NpcActor } from '@adv/protocol';
import type { NpcHome, WorldStore } from './world.js';

const SPEED = 1.2;
const MIN_WAIT = 1;
const MAX_WAIT = 4;

interface Cell { x: number; z: number }
interface PathCell extends Cell { y: number }

interface Npc {
  id: number;
  entity: number;
  home: NpcHome;
  x: number;
  y: number;
  z: number;
  heading: number;
  walking: boolean;
  path: PathCell[];
  segment?: { from: PathCell; to: PathCell };
  wait: number;
  talkers: number;
  alive: boolean;
  pursuing: boolean;
  returning: boolean;
  pursuitSpeed: number;
}

export function npcCombatKey(home: NpcHome): string {
  return `npc:${JSON.stringify([home.entity, home.y, home.spawnX, home.spawnZ])}`;
}

// Keeps NPCs wandering between random cells of their building's interior, never leaving it. Cells are
// connected by 4-neighbour paths over free floor, so a counter with a gap is walked around, not through.
export class Npcs {
  private readonly npcs: Npc[] = [];

  constructor(private readonly world: WorldStore, entityIndex: (name: string) => number,
    private readonly isSolid: (type: number) => boolean = type => type !== EMPTY,
    private readonly random: () => number = Math.random) {
    for (const home of world.npcHomes) {
      const entity = entityIndex(home.entity);
      if (entity < 0) continue;
      this.npcs.push({ id: this.npcs.length + 1, entity, home, x: home.spawnX + 0.5, y: home.y, z: home.spawnZ + 0.5,
        heading: 0, walking: false, path: [], wait: MIN_WAIT + this.random() * (MAX_WAIT - MIN_WAIT), talkers: 0,
        alive: true, pursuing: false, returning: false, pursuitSpeed: SPEED });
    }
  }

  get size(): number { return this.npcs.length; }

  find(id: number): { home: NpcHome; x: number; y: number; z: number } | undefined {
    return this.npcs.find(npc => npc.id === id && npc.alive);
  }

  all(): readonly { id: number; home: NpcHome; x: number; y: number; z: number }[] { return this.npcs; }

  setAlive(id: number, alive: boolean): void {
    const npc = this.npcs.find(entry => entry.id === id);
    if (!npc || npc.alive === alive) return;
    npc.alive = alive;
    npc.path = [];
    npc.segment = undefined;
    npc.walking = false;
    npc.talkers = 0;
    npc.pursuing = false;
    npc.returning = false;
    if (alive) { npc.x = npc.home.spawnX + 0.5; npc.y = npc.home.y; npc.z = npc.home.spawnZ + 0.5; npc.heading = 0; npc.wait = MIN_WAIT; }
  }

  stopPursuit(id: number): void {
    const npc = this.npcs.find(entry => entry.id === id);
    if (!npc || !npc.pursuing) return;
    if (npc.segment) npc.path = [npc.segment.to];
    else this.pursue(id, { x: npc.home.spawnX + 0.5, y: npc.home.y, z: npc.home.spawnZ + 0.5 }, npc.pursuitSpeed);
    npc.returning = true;
    npc.wait = 1;
  }

  pursue(id: number, target: { x: number; y?: number; z: number }, speed: number): void {
    const npc = this.npcs.find(entry => entry.id === id && entry.alive);
    if (!npc) return;
    npc.pursuing = true;
    npc.returning = false;
    npc.pursuitSpeed = speed;
    if (npc.segment) return;
    const start = { x: Math.floor(npc.x), y: Math.floor(npc.y), z: Math.floor(npc.z) };
    const key = (cell: PathCell) => `${cell.x},${cell.y},${cell.z}`;
    const parents = new Map<string, PathCell | undefined>([[key(start), undefined]]);
    const queue = [start];
    const distance = (cell: PathCell) => Math.hypot(cell.x + 0.5 - target.x, cell.y - (target.y ?? npc.home.y), cell.z + 0.5 - target.z);
    let best = start, bestDistance = distance(start);
    for (let head = 0; head < queue.length; head++) {
      const current = queue[head];
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1, -1]) {
        const next = { x: current.x + dx, y: current.y + dy, z: current.z + dz };
        if (queue.length >= 512 || parents.has(key(next)) ||
            Math.abs(next.x - npc.home.spawnX) > 20 || Math.abs(next.z - npc.home.spawnZ) > 20 ||
            Math.abs(next.y - npc.home.y) > 20 || !this.standable(next) || !this.clearStep(current, next)) continue;
        parents.set(key(next), current);
        queue.push(next);
        const d = distance(next);
        if (d < bestDistance) { best = next; bestDistance = d; }
      }
    }
    const path: PathCell[] = [];
    while (parents.get(key(best))) {
      path.unshift(best);
      best = parents.get(key(best))!;
    }
    npc.path = path;
    if (!path.length) npc.walking = false;
  }

  questItemLocation(questRef: string): { x: number; z: number } | undefined {
    const npc = this.npcs.find(n => n.alive && (n.home.gives ? [n.home.gives] : n.home.stock ?? []).some(item => item.questRef === questRef));
    return npc ? { x: npc.x, z: npc.z } : undefined;
  }

  questBuildingLocation(questRef: string): { x: number; z: number } | undefined {
    const npc = this.npcs.find(n => n.alive && n.home.questRef === questRef);
    return npc ? { x: npc.x, z: npc.z } : undefined;
  }

  homeLocation(home: number): { x: number; z: number } | undefined {
    const npc = this.npcs.find(n => n.alive && this.world.npcHomes.indexOf(n.home) + 1 === home);
    return npc ? { x: npc.x, z: npc.z } : undefined;
  }

  // An NPC being talked to stands still until every player talking to it is done.
  setTalking(id: number, talking: boolean): void {
    const npc = this.npcs.find(n => n.id === id);
    if (!npc) return;
    npc.talkers = Math.max(0, npc.talkers + (talking ? 1 : -1));
    if (talking) { if (!npc.segment) npc.path = []; npc.walking = false; }
  }

  actors(): NpcActor[] {
    return this.npcs.filter(npc => npc.alive).map(npc => ({ id: npc.id, entity: npc.entity, x: npc.x, y: npc.y, z: npc.z,
      heading: npc.heading, walking: npc.walking }));
  }

  tick(dt: number): void {
    for (const npc of this.npcs) if (npc.alive) this.step(npc, dt);
  }

  private standable(cell: PathCell): boolean {
    const below = this.world.getLoadedBlock({ ...cell, y: cell.y - 1 });
    const feet = this.world.getLoadedBlock(cell);
    const head = this.world.getLoadedBlock({ ...cell, y: cell.y + 1 });
    return below !== undefined && feet !== undefined && head !== undefined && this.isSolid(below) &&
      !this.isSolid(feet) && !this.isSolid(head);
  }

  private clearStep(from: PathCell, to: PathCell): boolean {
    if (from.y === to.y) return true;
    const cell = to.y > from.y ? from : to;
    const block = this.world.getLoadedBlock({ ...cell, y: Math.max(from.y, to.y) + 1 });
    return block !== undefined && !this.isSolid(block);
  }

  private free(home: NpcHome, x: number, z: number): boolean {
    if (x < home.minX || x > home.maxX || z < home.minZ || z > home.maxZ) return false;
    return !this.isSolid(this.world.getBlock({ x, y: home.y, z })) && !this.isSolid(this.world.getBlock({ x, y: home.y + 1, z }));
  }

  // Random reachable cell and the path to it, or undefined when the NPC is boxed in.
  private plan(npc: Npc): Cell[] | undefined {
    const { home } = npc;
    const start = { x: Math.floor(npc.x), z: Math.floor(npc.z) };
    const key = (c: Cell) => `${c.x},${c.z}`;
    const parents = new Map<string, Cell | undefined>([[key(start), undefined]]);
    const queue = [start];
    for (let head = 0; head < queue.length; head++) {
      const cell = queue[head];
      for (const next of [{ x: cell.x + 1, z: cell.z }, { x: cell.x - 1, z: cell.z }, { x: cell.x, z: cell.z + 1 }, { x: cell.x, z: cell.z - 1 }]) {
        if (parents.has(key(next)) || !this.free(home, next.x, next.z)) continue;
        parents.set(key(next), cell);
        queue.push(next);
      }
    }
    if (queue.length < 2) return undefined;
    let target = queue[1 + Math.floor(this.random() * (queue.length - 1))];
    const path: Cell[] = [];
    while (parents.get(key(target))) {
      path.unshift(target);
      target = parents.get(key(target))!;
    }
    return path;
  }

  private step(npc: Npc, dt: number): void {
    if (npc.talkers > 0) { npc.walking = false; return; }
    if (!npc.path.length) {
      npc.walking = false;
      if (npc.returning) {
        if (Math.hypot(npc.x - npc.home.spawnX - 0.5, npc.y - npc.home.y, npc.z - npc.home.spawnZ - 0.5) < 0.1) {
          npc.returning = npc.pursuing = false;
          npc.wait = MIN_WAIT;
        } else {
          npc.wait -= dt;
          if (npc.wait <= 0) {
            this.pursue(npc.id, { x: npc.home.spawnX + 0.5, y: npc.home.y, z: npc.home.spawnZ + 0.5 }, npc.pursuitSpeed);
            npc.returning = true;
            npc.wait = 1;
          }
          return;
        }
      }
      if (npc.pursuing) return;
      npc.wait -= dt;
      if (npc.wait > 0) return;
      npc.wait = MIN_WAIT + this.random() * (MAX_WAIT - MIN_WAIT);
      npc.path = (this.plan(npc) ?? []).map(cell => ({ ...cell, y: npc.home.y }));
      if (!npc.path.length) return;
    }
    let remaining = (npc.pursuing ? npc.pursuitSpeed : SPEED) * dt;
    while (remaining > 0 && npc.path.length) {
      const goal = npc.path[0];
      if (npc.pursuing) {
        const from = npc.segment?.from ?? { x: Math.floor(npc.x), y: Math.floor(npc.y), z: Math.floor(npc.z) };
        if (!this.standable(goal) || !this.clearStep(from, goal)) {
          if (npc.segment && this.standable(from)) { npc.x = from.x + 0.5; npc.y = from.y; npc.z = from.z + 0.5; }
          npc.segment = undefined; npc.path = []; npc.walking = false; return;
        }
        if (!npc.segment) {
          npc.segment = { from, to: goal };
          if (goal.y > from.y) npc.y = goal.y;
        }
      }
      const dx = goal.x + 0.5 - npc.x, dz = goal.z + 0.5 - npc.z;
      const distance = Math.hypot(dx, dz);
      // Forward is -Z at heading 0.
      if (distance > 1e-9) npc.heading = Math.atan2(-dx, -dz);
      if (distance <= remaining) {
        npc.x = goal.x + 0.5;
        npc.y = goal.y;
        npc.z = goal.z + 0.5;
        npc.path.shift();
        npc.segment = undefined;
        remaining = 0;
      } else {
        npc.x += dx / distance * remaining;
        npc.z += dz / distance * remaining;
        remaining = 0;
      }
    }
    npc.walking = npc.path.length > 0 || remaining === 0;
  }
}
