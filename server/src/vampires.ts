import { REGION_SIZE, type Position, type Actor } from '@adv/protocol';
import { terrainHeight, isTrunk } from './world.js';

const RADIUS = 2;
const LIMIT = 128;

interface Vampire extends Actor {
  homeX: number;
  homeZ: number;
  random: number;
  turnTime: number;
  targetY: number;
}

function hash(x: number, z: number, seed: number): number {
  let n = (Math.imul(x, 73856093) ^ Math.imul(z, 19349663) ^ seed) >>> 0;
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b) >>> 0;
  return (n ^ (n >>> 16)) >>> 0;
}

export class Vampires {
  private readonly actors = new Map<string, Vampire>();
  private nextId = 1;

  constructor(private readonly seed: number) {}

  private random(actor: Vampire): number {
    actor.random = (Math.imul(actor.random, 1664525) + 1013904223) >>> 0;
    return actor.random / 0x100000000;
  }

  private ground(x: number, z: number): number {
    let top = -Infinity;
    for (const bx of [Math.floor(x - 0.35 + 1e-7), Math.floor(x + 0.35 - 1e-7)]) {
      for (const bz of [Math.floor(z - 0.35 + 1e-7), Math.floor(z + 0.35 - 1e-7)]) {
        top = Math.max(top, isTrunk(bx, bz, this.seed) ? Infinity : terrainHeight(bx, bz, this.seed) + 1);
      }
    }
    return top;
  }

  update(centers: Position[], dt: number): void {
    const wanted = new Map<string, { x: number; z: number }>();
    for (const center of centers) {
      for (let x = center.x - RADIUS; x <= center.x + RADIUS; x++) {
        for (let z = center.z - RADIUS; z <= center.z + RADIUS; z++) {
          wanted.set(`${x},${z}`, { x, z });
        }
      }
    }
    for (const key of this.actors.keys()) if (!wanted.has(key)) this.actors.delete(key);
    for (const [key, home] of wanted) {
      if (this.actors.size >= LIMIT) break;
      if (this.actors.has(key)) continue;
      const value = hash(home.x, home.z, this.seed);
      if (value % 4 !== 0) continue;
      const x = home.x * REGION_SIZE + 2.5 + (value >>> 8) % 11;
      const z = home.z * REGION_SIZE + 2.5 + (value >>> 16) % 11;
      const y = this.ground(x, z);
      if (!Number.isFinite(y)) continue;
      this.actors.set(key, {
        id: this.nextId++, x, y, z, heading: value / 0x100000000 * Math.PI * 2,
        walking: false, homeX: home.x, homeZ: home.z, random: value, turnTime: 0, targetY: y
      });
    }
    for (const actor of this.actors.values()) {
      actor.turnTime -= dt;
      if (actor.turnTime <= 0) {
        actor.heading = this.random(actor) * Math.PI * 2;
        actor.walking = this.random(actor) > 0.2;
        actor.turnTime = 1.5 + this.random(actor) * 3;
      }
      if (actor.walking) {
        const x = actor.x - Math.sin(actor.heading) * 1.5 * dt;
        const z = actor.z - Math.cos(actor.heading) * 1.5 * dt;
        const y = this.ground(x, z);
        if (x < actor.homeX * REGION_SIZE + 0.5 || x > (actor.homeX + 1) * REGION_SIZE - 0.5 ||
          z < actor.homeZ * REGION_SIZE + 0.5 || z > (actor.homeZ + 1) * REGION_SIZE - 0.5 ||
          Math.abs(y - actor.targetY) > 1) {
          actor.walking = false;
          actor.turnTime = 0;
        } else {
          actor.targetY = y;
          if (y <= actor.y + 1e-7) { actor.x = x; actor.z = z; }
        }
      }
      actor.y += Math.sign(actor.targetY - actor.y) * Math.min(Math.abs(actor.targetY - actor.y), dt * 8);
    }
  }

  snapshot(center: Position): Actor[] {
    return [...this.actors.values()]
      .filter(actor => Math.abs(Math.floor(actor.x / REGION_SIZE) - center.x) <= RADIUS &&
        Math.abs(Math.floor(actor.y / REGION_SIZE) - center.y) <= RADIUS &&
        Math.abs(Math.floor(actor.z / REGION_SIZE) - center.z) <= RADIUS)
      .map(({ id, x, y, z, heading, walking }) => ({ id, x, y, z, heading, walking }));
  }
}
