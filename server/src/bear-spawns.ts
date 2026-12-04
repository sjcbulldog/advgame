import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { encodeActors, MAX_COORD, REGION_SIZE, type Actor, type Position } from '@adv/protocol';
import type { BearCandidate } from './bears.js';
import type { CombatJournal } from './combat-journal.js';

const LIMIT = 100000;
const key = (x: number, z: number) => `${x},${z}`;

export interface BearSpawn extends Actor { rx: number; rz: number }

function validSpawn(value: unknown): value is BearSpawn {
  const spawn = value as BearSpawn | null;
  if (!spawn || !Number.isInteger(spawn.rx) || Math.abs(spawn.rx) > MAX_COORD ||
      !Number.isInteger(spawn.rz) || Math.abs(spawn.rz) > MAX_COORD ||
      !Number.isInteger(spawn.y) || spawn.x !== Math.floor(spawn.x) + 0.5 ||
      spawn.z !== Math.floor(spawn.z) + 0.5 || Math.floor(spawn.x / REGION_SIZE) !== spawn.rx ||
      Math.floor(spawn.z / REGION_SIZE) !== spawn.rz || spawn.walking !== false) return false;
  try { encodeActors([spawn]); return true; } catch { return false; }
}

export class BearSpawnStore {
  private readonly spawns = new Map<string, BearSpawn>();
  private readonly byId = new Map<number, BearSpawn>();
  private nextId = 1;
  private writing: Promise<void> = Promise.resolve();

  private constructor(private readonly filename: string, private readonly journal?: CombatJournal) {}

  get canAdd(): boolean { return this.spawns.size < LIMIT && this.nextId <= 0xffffffff; }

  static async open(directory: string, journal?: CombatJournal, file: 'bears.json' | 'snakes.json' | 'scorpions.json' = 'bears.json'): Promise<BearSpawnStore> {
    const store = new BearSpawnStore(path.join(directory, file), journal);
    try {
      const data: unknown = JSON.parse(await readFile(store.filename, 'utf8'));
      const saved = data as { version?: unknown; nextId?: unknown; spawns?: unknown } | null;
      if (!saved || saved.version !== 1 || !Number.isSafeInteger(saved.nextId) ||
          (saved.nextId as number) < 1 || (saved.nextId as number) > 0x100000000 ||
          !Array.isArray(saved.spawns) || saved.spawns.length > LIMIT) throw new Error('Invalid bear spawns');
      store.nextId = saved.nextId as number;
      for (const raw of saved.spawns) {
        if (!validSpawn(raw) || raw.id >= store.nextId || store.spawns.has(key(raw.rx, raw.rz)) ||
            store.byId.has(raw.id)) throw new Error('Invalid bear spawn');
        const spawn = { id: raw.id, rx: raw.rx, rz: raw.rz, x: raw.x, y: raw.y, z: raw.z, heading: raw.heading, walking: false };
        store.spawns.set(key(spawn.rx, spawn.rz), spawn);
        store.byId.set(spawn.id, spawn);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return store;
  }

  get(rx: number, rz: number): BearSpawn | undefined {
    const spawn = this.spawns.get(key(rx, rz));
    return spawn && { ...spawn };
  }

  find(id: number): BearSpawn | undefined {
    const spawn = this.byId.get(id);
    return spawn && { ...spawn };
  }

  ensure(candidate: BearCandidate): BearSpawn | undefined {
    const existing = this.get(candidate.rx, candidate.rz);
    if (existing) return existing;
    if (!this.canAdd) return undefined;
    const spawn = { ...candidate, id: this.nextId, walking: false };
    if (!validSpawn(spawn)) throw new Error('Invalid bear spawn');
    this.nextId++;
    this.spawns.set(key(spawn.rx, spawn.rz), spawn);
    this.byId.set(spawn.id, spawn);
    return { ...spawn };
  }

  near(center: Position, radius = 2): BearSpawn[] {
    const result: BearSpawn[] = [];
    for (let z = Math.max(-MAX_COORD, center.z - radius); z <= Math.min(MAX_COORD, center.z + radius); z++) {
      for (let x = Math.max(-MAX_COORD, center.x - radius); x <= Math.min(MAX_COORD, center.x + radius); x++) {
        const spawn = this.spawns.get(key(x, z));
        if (spawn && Math.abs(Math.floor(spawn.y / REGION_SIZE) - center.y) <= radius) result.push({ ...spawn });
      }
    }
    return result;
  }

  save(): Promise<void> {
    const snapshot = JSON.stringify({ version: 1, nextId: this.nextId, spawns: [...this.spawns.values()] });
    if (this.journal) return this.writing = this.journal.write({ file: path.basename(this.filename), data: Buffer.from(snapshot) });
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true });
      const temporary = `${this.filename}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.filename);
    });
    return this.writing;
  }
}
