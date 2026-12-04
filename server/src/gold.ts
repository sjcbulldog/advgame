import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { encodeGoldDrops, REGION_SIZE, type GoldDrop, type Position } from '@adv/protocol';
import type { CombatJournal } from './combat-journal.js';

const LIMIT = 100000;
const regionKey = (p: Position) => `${Math.floor(p.x / REGION_SIZE)},${Math.floor(p.y / REGION_SIZE)},${Math.floor(p.z / REGION_SIZE)}`;

export class GoldStore {
  private readonly drops = new Map<number, GoldDrop>();
  private readonly regions = new Map<string, Set<number>>();
  private nextId = 1;
  private writing: Promise<void> = Promise.resolve();
  revision = 0;

  private constructor(private readonly filename: string, private readonly journal?: CombatJournal) {}

  get canAdd(): boolean { return this.drops.size < LIMIT && this.nextId <= 0xffffffff; }

  static async open(directory: string, journal?: CombatJournal): Promise<GoldStore> {
    const store = new GoldStore(path.join(directory, 'gold.json'), journal);
    try {
      const data: unknown = JSON.parse(await readFile(store.filename, 'utf8'));
      const saved = data as { version?: unknown; nextId?: unknown; drops?: unknown } | null;
      if (!saved || saved.version !== 1 || !Number.isSafeInteger(saved.nextId) ||
          (saved.nextId as number) < 1 || (saved.nextId as number) > 0x100000000 ||
          !Array.isArray(saved.drops) || saved.drops.length > LIMIT) throw new Error('Invalid gold state');
      store.nextId = saved.nextId as number;
      for (const raw of saved.drops) {
        try { encodeGoldDrops([raw]); } catch { throw new Error('Invalid gold drop'); }
        const drop = raw as GoldDrop;
        if (drop.id >= store.nextId || store.drops.has(drop.id)) throw new Error('Invalid gold drop');
        store.insert({ id: drop.id, x: drop.x, y: drop.y, z: drop.z, amount: drop.amount });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return store;
  }

  private insert(drop: GoldDrop): void {
    this.drops.set(drop.id, drop);
    const key = regionKey(drop);
    const ids = this.regions.get(key) ?? new Set<number>();
    ids.add(drop.id);
    this.regions.set(key, ids);
  }

  add(at: Position, amount: number): GoldDrop | undefined {
    if (!this.canAdd) return undefined;
    const drop = { id: this.nextId, x: at.x, y: at.y, z: at.z, amount };
    encodeGoldDrops([drop]);
    this.nextId++;
    this.insert(drop);
    this.revision++;
    return { ...drop };
  }

  take(id: number, amount: number): boolean {
    const drop = this.drops.get(id);
    if (!drop || !Number.isSafeInteger(amount) || amount <= 0 || amount > drop.amount) return false;
    drop.amount -= amount;
    if (drop.amount === 0) {
      this.drops.delete(id);
      const key = regionKey(drop);
      const ids = this.regions.get(key)!;
      ids.delete(id);
      if (!ids.size) this.regions.delete(key);
    }
    this.revision++;
    return true;
  }

  near(center: Position, radius = 2): GoldDrop[] {
    const result: GoldDrop[] = [];
    for (let z = center.z - radius; z <= center.z + radius; z++) {
      for (let y = center.y - radius; y <= center.y + radius; y++) {
        for (let x = center.x - radius; x <= center.x + radius; x++) {
          for (const id of this.regions.get(`${x},${y},${z}`) ?? []) {
            result.push({ ...this.drops.get(id)! });
            if (result.length >= 256) return result;
          }
        }
      }
    }
    return result;
  }

  save(): Promise<void> {
    const snapshot = JSON.stringify({ version: 1, nextId: this.nextId, drops: [...this.drops.values()] });
    if (this.journal) return this.writing = this.journal.write({ file: 'gold.json', data: Buffer.from(snapshot) });
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true });
      const temporary = `${this.filename}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.filename);
    });
    return this.writing;
  }
}
