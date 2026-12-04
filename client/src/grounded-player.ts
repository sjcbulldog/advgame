import type { WorldPosition } from './bridge.js';
import { PLAYER_HEIGHT, PLAYER_RADIUS } from './player.js';
import { EMPTY, type BlockLookup } from './terrain.js';

const EPSILON = 1e-7;
const GRAVITY = 24;
const TERMINAL_SPEED = 32;
const STEP_SPEED = 8;
const JUMP_HEIGHT = 1.5;
const FLY_SPEED = 10;
const WATER = 5;

interface Step {
  targetY: number;
  axis?: 'x' | 'z';
  distance?: number;
}

export class GroundedPlayer {
  spawned = false;
  grounded = false;
  flying = false;
  private velocityY = 0;
  private step?: Step;

  constructor(readonly position: WorldPosition, private readonly blockAt: BlockLookup,
    private readonly isSolid: (type: number) => boolean = () => true) {}

  get rising(): boolean { return !this.grounded && this.velocityY > 0; }
  get stepping(): boolean { return this.step !== undefined; }

  private footprint(x: number, z: number): { minX: number; maxX: number; minZ: number; maxZ: number } {
    return {
      minX: Math.floor(x - PLAYER_RADIUS + EPSILON),
      maxX: Math.floor(x + PLAYER_RADIUS - EPSILON),
      minZ: Math.floor(z - PLAYER_RADIUS + EPSILON),
      maxZ: Math.floor(z + PLAYER_RADIUS - EPSILON)
    };
  }

  private canOccupy(x: number, y: number, z: number): boolean {
    const bounds = this.footprint(x, z);
    for (let bx = bounds.minX; bx <= bounds.maxX; bx++) {
      for (let bz = bounds.minZ; bz <= bounds.maxZ; bz++) {
        for (let by = Math.floor(y + EPSILON); by <= Math.floor(y + PLAYER_HEIGHT - EPSILON); by++) {
          const type = this.blockAt(bx, by, bz);
          if (type === undefined || (type !== EMPTY && this.isSolid(type))) return false;
        }
      }
    }
    return true;
  }

  private supported(x: number, y: number, z: number): boolean {
    if (Math.abs(y - Math.round(y)) > EPSILON) return false;
    const bounds = this.footprint(x, z);
    for (let bx = bounds.minX; bx <= bounds.maxX; bx++) {
      for (let bz = bounds.minZ; bz <= bounds.maxZ; bz++) {
        const type = this.blockAt(bx, Math.round(y) - 1, bz);
        if (type !== undefined && type !== EMPTY && this.isSolid(type)) return true;
      }
    }
    return false;
  }

  spawnAt(y: number): boolean {
    const { x, z } = this.position;
    if (!Number.isInteger(y) || !this.canOccupy(x, y, z) || !this.supported(x, y, z)) return false;
    this.position.y = y;
    this.velocityY = 0;
    this.step = undefined;
    this.flying = false;
    this.spawned = this.grounded = true;
    return true;
  }

  spawn(minY: number, maxY: number, preferredY?: number): boolean {
    const top = Math.floor(maxY - PLAYER_HEIGHT);
    const candidates: number[] = [];
    if (preferredY !== undefined && Number.isFinite(preferredY)) {
      const start = Math.min(top, Math.max(minY + 1, Math.round(preferredY)));
      for (let y = start; y > minY; y--) candidates.push(y);
      for (let y = start + 1; y <= top; y++) candidates.push(y);
    } else {
      for (let y = top; y > minY; y--) candidates.push(y);
    }
    for (const y of candidates) {
      if (this.spawnAt(y)) return true;
    }
    return false;
  }

  toggleFlying(): boolean {
    if (!this.spawned) return false;
    this.flying = !this.flying;
    this.velocityY = 0;
    this.step = undefined;
    if (this.flying) this.grounded = false;
    return this.flying;
  }

  jump(): boolean {
    if (!this.spawned || !this.grounded || this.step || this.flying) return false;
    this.velocityY = Math.sqrt(2 * GRAVITY * JUMP_HEIGHT);
    this.grounded = false;
    return true;
  }

  private horizontal(axis: 'x' | 'z', distance: number): void {
    if (distance === 0 || this.step) return;
    const { x, y, z } = this.position;
    const nextX = axis === 'x' ? x + distance : x;
    const nextZ = axis === 'z' ? z + distance : z;
    if (this.canOccupy(nextX, y, nextZ)) {
      this.position[axis] += distance;
    }
  }

  private advanceStep(dt: number): void {
    const step = this.step;
    if (!step) return;
    const difference = step.targetY - this.position.y;
    const nextY = this.position.y + Math.sign(difference) * Math.min(Math.abs(difference), STEP_SPEED * dt);
    if (!this.canOccupy(this.position.x, nextY, this.position.z)) {
      this.step = undefined;
      return;
    }
    this.position.y = nextY;
    if (Math.abs(nextY - step.targetY) <= EPSILON) {
      this.position.y = step.targetY;
      if (step.axis && step.distance !== undefined) {
        const x = step.axis === 'x' ? this.position.x + step.distance : this.position.x;
        const z = step.axis === 'z' ? this.position.z + step.distance : this.position.z;
        if (this.canOccupy(x, nextY, z)) this.position[step.axis] += step.distance;
      }
      this.step = undefined;
      this.grounded = this.supported(this.position.x, this.position.y, this.position.z);
    }
  }

  update(dx: number, dz: number, dt: number, rise = 0): void {
    if (!this.spawned) return;
    // Small sweeps prevent fast horizontal movement and falling from skipping blocks.
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / 0.1), Math.ceil(dt * 60));
    const elapsed = dt / steps;
    if (this.flying) {
      this.grounded = false;
      this.velocityY = 0;
      this.step = undefined;
      for (let i = 0; i < steps; i++) {
        this.horizontal('x', dx / steps);
        this.horizontal('z', dz / steps);
        const nextY = this.position.y + rise * FLY_SPEED * elapsed;
        if (rise !== 0 && this.canOccupy(this.position.x, nextY, this.position.z)) this.position.y = nextY;
      }
      return;
    }
    for (let i = 0; i < steps; i++) {
      if (this.step) { this.advanceStep(elapsed); continue; }
      this.grounded = this.velocityY <= 0 && this.supported(this.position.x, this.position.y, this.position.z);
      const speed = this.blockAt(Math.floor(this.position.x), Math.floor(this.position.y + EPSILON), Math.floor(this.position.z)) === WATER ? 0.5 : 1;
      this.horizontal('x', dx / steps * speed);
      this.horizontal('z', dz / steps * speed);
      if (this.step) { this.advanceStep(elapsed); continue; }
      const { x, y, z } = this.position;
      if (this.grounded && !this.supported(x, y, z) &&
        this.canOccupy(x, y - 1, z) && this.supported(x, y - 1, z)) {
        this.step = { targetY: y - 1 };
        this.advanceStep(elapsed);
        continue;
      }
      this.grounded = this.velocityY <= 0 && this.supported(x, this.position.y, z);
      if (this.grounded) { this.velocityY = 0; continue; }
      const oldVelocity = this.velocityY;
      this.velocityY = Math.max(oldVelocity - GRAVITY * elapsed, -TERMINAL_SPEED);
      const nextY = this.position.y + (oldVelocity + this.velocityY) * elapsed / 2;
      const count = Math.max(1, Math.ceil(Math.abs(nextY - this.position.y) / 0.1));
      const delta = (nextY - this.position.y) / count;
      for (let n = 0; n < count; n++) {
        const candidate = this.position.y + delta;
        if (this.canOccupy(x, candidate, z)) {
          this.position.y = candidate;
        } else {
          if (delta < 0) {
            const floor = Math.floor(this.position.y + EPSILON);
            if (floor >= candidate && this.canOccupy(x, floor, z) && this.supported(x, floor, z)) {
              this.position.y = floor;
              this.grounded = true;
            }
          }
          this.velocityY = 0;
          break;
        }
      }
    }
  }
}
