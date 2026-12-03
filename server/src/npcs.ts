import { EMPTY, type NpcActor } from '@adv/protocol';
import type { NpcHome, WorldStore } from './world.js';

const SPEED = 1.2;
const MIN_WAIT = 1;
const MAX_WAIT = 4;

interface Cell { x: number; z: number }

interface Npc {
  id: number;
  entity: number;
  home: NpcHome;
  x: number;
  z: number;
  heading: number;
  walking: boolean;
  path: Cell[];
  wait: number;
  talkers: number;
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
      this.npcs.push({ id: this.npcs.length + 1, entity, home, x: home.spawnX + 0.5, z: home.spawnZ + 0.5,
        heading: 0, walking: false, path: [], wait: MIN_WAIT + this.random() * (MAX_WAIT - MIN_WAIT), talkers: 0 });
    }
  }

  get size(): number { return this.npcs.length; }

  find(id: number): { home: NpcHome; x: number; z: number } | undefined {
    return this.npcs.find(npc => npc.id === id);
  }

  questItemLocation(questRef: string): { x: number; z: number } | undefined {
    const npc = this.npcs.find(n => (n.home.gives ? [n.home.gives] : n.home.stock ?? []).some(item => item.questRef === questRef));
    return npc ? { x: npc.x, z: npc.z } : undefined;
  }

  questBuildingLocation(questRef: string): { x: number; z: number } | undefined {
    const npc = this.npcs.find(n => n.home.questRef === questRef);
    return npc ? { x: npc.x, z: npc.z } : undefined;
  }

  homeLocation(home: number): { x: number; z: number } | undefined {
    const npc = this.npcs.find(n => this.world.npcHomes.indexOf(n.home) + 1 === home);
    return npc ? { x: npc.x, z: npc.z } : undefined;
  }

  // An NPC being talked to stands still until every player talking to it is done.
  setTalking(id: number, talking: boolean): void {
    const npc = this.npcs.find(n => n.id === id);
    if (!npc) return;
    npc.talkers = Math.max(0, npc.talkers + (talking ? 1 : -1));
    if (talking) { npc.path = []; npc.walking = false; }
  }

  actors(): NpcActor[] {
    return this.npcs.map(npc => ({ id: npc.id, entity: npc.entity, x: npc.x, y: npc.home.y, z: npc.z,
      heading: npc.heading, walking: npc.walking }));
  }

  tick(dt: number): void {
    for (const npc of this.npcs) this.step(npc, dt);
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
      npc.wait -= dt;
      if (npc.wait > 0) return;
      npc.wait = MIN_WAIT + this.random() * (MAX_WAIT - MIN_WAIT);
      npc.path = this.plan(npc) ?? [];
      if (!npc.path.length) return;
    }
    let remaining = SPEED * dt;
    while (remaining > 0 && npc.path.length) {
      const goal = npc.path[0];
      const dx = goal.x + 0.5 - npc.x, dz = goal.z + 0.5 - npc.z;
      const distance = Math.hypot(dx, dz);
      // Forward is -Z at heading 0.
      if (distance > 1e-9) npc.heading = Math.atan2(-dx, -dz);
      if (distance <= remaining) {
        npc.x = goal.x + 0.5;
        npc.z = goal.z + 0.5;
        npc.path.shift();
        remaining -= distance;
      } else {
        npc.x += dx / distance * remaining;
        npc.z += dz / distance * remaining;
        remaining = 0;
      }
    }
    npc.walking = npc.path.length > 0 || remaining === 0;
  }
}
