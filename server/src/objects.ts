import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { EMPTY, REGION_SIZE, positionKey, type InventoryItem, type PlayerState, type Position, type Region,
  type WorldObject, MAX_INVENTORY, MAX_WORLD_OBJECTS, BLOCK_DEF } from '@adv/protocol';
import { GRASS, DIRT, STONE, LOG } from './world.js';

// Object types the program knows how to handle; adv.json objects must use one of them.
export const OBJECT_TYPES = new Set(['sword', 'axe', 'shovel', 'pickaxe']);

// The tool type needed to break each kind of block; other blocks cannot be mined.
export const BLOCK_TOOLS = new Map<number, string>([[GRASS, 'shovel'], [DIRT, 'shovel'], [STONE, 'pickaxe'], [LOG, 'axe']]);

const FILE = 'objects.json';
const SPAWN_ODDS = 600;

interface Stored { id: number; name: string; block?: number; userId?: string; x?: number; y?: number; z?: number }

function hash(x: number, y: number, z: number, seed: number): number {
  let n = (Math.imul(x, 73856093) ^ Math.imul(y, 83492791) ^ Math.imul(z, 19349663) ^ Math.imul(seed, 2654435761)) >>> 0;
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d) >>> 0;
  return (n ^ (n >>> 12)) >>> 0;
}

// Objects live either in the world (a free block above a solid block) or in a player's inventory.
export class ObjectStore {
  private readonly objects = new Map<number, Stored>();
  private readonly placed = new Set<string>();
  private readonly held = new Map<string, number>();
  private nextId = 1;
  private writing: Promise<void> = Promise.resolve();
  revision = 0;
  private dirty = false;

  private constructor(private readonly filename: string, private readonly names: string[], private readonly types: string[]) {}

  static async open(directory: string, names: string[], types: string[] = []): Promise<ObjectStore> {
    const store = new ObjectStore(path.join(directory, FILE), names, types);
    try {
      const data = JSON.parse(await readFile(store.filename, 'utf8'));
      store.nextId = Number.isSafeInteger(data.nextId) && data.nextId > 0 ? data.nextId : 1;
      for (const key of Array.isArray(data.placed) ? data.placed : []) if (typeof key === 'string') store.placed.add(key);
      for (const [userId, id] of Object.entries(data.held && typeof data.held === 'object' ? data.held : {})) {
        if (Number.isSafeInteger(id)) store.held.set(userId, id as number);
      }
      for (const object of Array.isArray(data.objects) ? data.objects : []) {
        const block = Number.isInteger(object.block) && object.block >= 0 && object.block < EMPTY ? object.block : undefined;
        if (!Number.isSafeInteger(object.id) || (block === undefined && !names.includes(object.name))) continue;
        const where = typeof object.userId === 'string' ? { userId: object.userId } :
          [object.x, object.y, object.z].every(Number.isInteger) ? { x: object.x, y: object.y, z: object.z } : undefined;
        if (where) store.objects.set(object.id, { id: object.id, name: block === undefined ? object.name : '', ...(block === undefined ? {} : { block }), ...where });
        store.nextId = Math.max(store.nextId, object.id + 1);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return store;
  }

  private change(): void { this.revision++; this.dirty = true; }

  // A freshly generated region receives its initial objects exactly once.
  populate(region: Region, seed: number, isSolid: (type: number) => boolean): void {
    const key = positionKey(region);
    if (this.placed.has(key) || !this.names.length) return;
    this.placed.add(key);
    this.dirty = true;
    const at = (x: number, y: number, z: number) => region.blocks[x + REGION_SIZE * (y + REGION_SIZE * z)];
    for (let z = 0; z < REGION_SIZE; z++) {
      for (let x = 0; x < REGION_SIZE; x++) {
        const wx = region.x * REGION_SIZE + x, wz = region.z * REGION_SIZE + z;
        const value = hash(wx, region.y, wz, seed);
        if (value % SPAWN_ODDS !== 0) continue;
        for (let y = REGION_SIZE - 1; y >= 1; y--) {
          const below = at(x, y - 1, z);
          if (at(x, y, z) === EMPTY && below === GRASS && isSolid(below)) {
            this.objects.set(this.nextId, {
              id: this.nextId, name: this.names[(value >>> 10) % this.names.length],
              x: wx, y: region.y * REGION_SIZE + y, z: wz
            });
            this.nextId++;
            this.change();
            break;
          }
        }
      }
    }
  }

  private def(object: Stored): number {
    return object.block !== undefined ? BLOCK_DEF | object.block : this.names.indexOf(object.name);
  }

  // The held item must still be carried by the user; 0 means nothing is held.
  heldBy(userId: string): number {
    const id = this.held.get(userId) ?? 0;
    return this.objects.get(id)?.userId === userId ? id : 0;
  }

  setHeld(userId: string, id: number): void {
    if (id === 0) { if (this.held.delete(userId)) this.change(); return; }
    if (this.objects.get(id)?.userId !== userId || this.held.get(userId) === id) return;
    this.held.set(userId, id);
    this.change();
  }

  // The tool type of an inventory item, if the user carries it and it is a tool.
  toolOf(userId: string, itemId: number): string | undefined {
    const object = this.objects.get(itemId);
    return object?.userId === userId && object.block === undefined ? this.types[this.names.indexOf(object.name)] : undefined;
  }

  // Objects resting on a mined block fall until something solid is below them.
  settleAbove(at: Position, land: (x: number, y: number, z: number) => number): void {
    for (const object of this.objects.values()) {
      if (object.x !== at.x || object.z !== at.z || object.y === undefined || object.y <= at.y) continue;
      const y = land(object.x, object.y, object.z);
      if (y !== object.y) { object.y = y; this.change(); }
    }
  }

  // A mined block becomes an ordinary world object floating in the cell it came from.
  addBlock(block: number, at: Position): void {
    this.objects.set(this.nextId, { id: this.nextId, name: '', block, x: at.x, y: at.y, z: at.z });
    this.nextId++;
    this.change();
  }

  near(center: Position, radius: number): WorldObject[] {
    const result: WorldObject[] = [];
    for (const object of this.objects.values()) {
      if (object.x === undefined || object.y === undefined || object.z === undefined) continue;
      if (Math.abs(Math.floor(object.x / REGION_SIZE) - center.x) > radius ||
        Math.abs(Math.floor(object.y / REGION_SIZE) - center.y) > radius ||
        Math.abs(Math.floor(object.z / REGION_SIZE) - center.z) > radius) continue;
      result.push({ id: object.id, def: this.def(object), x: object.x, y: object.y, z: object.z });
      if (result.length >= MAX_WORLD_OBJECTS) break;
    }
    return result;
  }

  inventory(userId: string): InventoryItem[] {
    const items: InventoryItem[] = [];
    for (const object of this.objects.values()) {
      if (object.userId === userId) items.push({ id: object.id, def: this.def(object) });
      if (items.length >= MAX_INVENTORY) break;
    }
    return items;
  }

  // Entering the block that holds an object moves it into the player's inventory.
  // Moves are reported a few times per second, so the path since the last report is swept too.
  pickup(userId: string, state: PlayerState, previous?: PlayerState): boolean {
    const cells = new Set<string>();
    const distance = previous ? Math.hypot(state.x - previous.x, state.y - previous.y, state.z - previous.z) : 0;
    const steps = distance > 0 && distance < 64 ? Math.ceil(distance / 0.25) : 0;
    for (let i = 0; i <= steps; i++) {
      const t = steps ? i / steps : 1;
      const p = previous ? {
        x: previous.x + (state.x - previous.x) * t, y: previous.y + (state.y - previous.y) * t,
        z: previous.z + (state.z - previous.z) * t
      } : state;
      cells.add(`${Math.floor(p.x)},${Math.floor(p.y + 1e-6)},${Math.floor(p.z)}`);
    }
    let carried = this.inventory(userId).length;
    let picked = false;
    for (const object of this.objects.values()) {
      if (carried >= MAX_INVENTORY) break;
      if (object.userId !== undefined || !cells.has(`${object.x},${object.y},${object.z}`)) continue;
      delete object.x; delete object.y; delete object.z;
      object.userId = userId;
      carried++;
      picked = true;
    }
    if (picked) this.change();
    return picked;
  }

  save(): Promise<void> {
    if (!this.dirty) return this.writing;
    this.dirty = false;
    const snapshot = JSON.stringify({ nextId: this.nextId, placed: [...this.placed], held: Object.fromEntries(this.held), objects: [...this.objects.values()] });
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true });
      const temporary = `${this.filename}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.filename);
    });
    return this.writing;
  }
}
