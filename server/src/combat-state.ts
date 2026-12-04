import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CombatJournal } from './combat-journal.js';

interface EntityState {
  health: number;
  maxHealth: number;
  respawnAt: number;
  contributions: Map<string, number>;
}

export interface EntityCombatState {
  health: number;
  maxHealth: number;
  respawnAt: number;
}

export interface EntityDamage {
  damage: number;
  killed: boolean;
  contributions: Map<string, number>;
}

function validKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && key.length <= 1024 && !/[\u0000-\u001f]/.test(key);
}

function inRange(value: unknown, min: number, max: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
}

// State is keyed by a persistent spawn identity, not by the runtime actor index.
export class EntityCombatStore {
  private readonly entities = new Map<string, EntityState>();
  private writing: Promise<void> = Promise.resolve();

  private constructor(private readonly filename: string, private readonly journal?: CombatJournal) {}

  static async open(directory: string, journal?: CombatJournal): Promise<EntityCombatStore> {
    const store = new EntityCombatStore(path.join(directory, 'combat.json'), journal);
    try {
      const data: unknown = JSON.parse(await readFile(store.filename, 'utf8'));
      if (!data || typeof data !== 'object' || (data as { version?: unknown }).version !== 1 ||
          !Array.isArray((data as { entities?: unknown }).entities)) throw new Error('Invalid combat state');
      const entries = (data as { entities: unknown[] }).entities;
      if (entries.length > 100000) throw new Error('Too many combat entities');
      for (const raw of entries) {
        const entry = raw as { key?: unknown; health?: unknown; maxHealth?: unknown; respawnAt?: unknown; contributions?: unknown };
        if (!entry || !validKey(entry.key) || store.entities.has(entry.key) ||
            !inRange(entry.maxHealth, 1, 65535) || !inRange(entry.health, 0, entry.maxHealth) ||
            !inRange(entry.respawnAt, 0, Number.MAX_SAFE_INTEGER) ||
            (entry.health === 0) !== (entry.respawnAt > 0) || !Array.isArray(entry.contributions) ||
            entry.contributions.length > entry.maxHealth) throw new Error('Invalid combat entity');
        const contributions = new Map<string, number>();
        for (const pair of entry.contributions) {
          if (!Array.isArray(pair) || pair.length !== 2 || !validKey(pair[0]) ||
              !inRange(pair[1], 1, 65535) || contributions.has(pair[0])) throw new Error('Invalid combat contribution');
          contributions.set(pair[0], pair[1]);
        }
        if ([...contributions.values()].reduce((sum, damage) => sum + damage, 0) > entry.maxHealth - entry.health) {
          throw new Error('Invalid combat contribution total');
        }
        store.entities.set(entry.key, { health: entry.health, maxHealth: entry.maxHealth, respawnAt: entry.respawnAt, contributions });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return store;
  }

  ensure(key: string, maxHealth: number): EntityCombatState {
    if (!validKey(key) || !inRange(maxHealth, 1, 65535)) throw new Error('Invalid combat entity');
    let entity = this.entities.get(key);
    if (!entity) {
      if (this.entities.size >= 100000) throw new Error('Too many combat entities');
      entity = { health: maxHealth, maxHealth, respawnAt: 0, contributions: new Map() };
      this.entities.set(key, entity);
    }
    return { health: entity.health, maxHealth: entity.maxHealth, respawnAt: entity.respawnAt };
  }

  damage(key: string, amount: number, contributor: string | undefined, now: number, respawnMs: number): EntityDamage | undefined {
    const entity = this.entities.get(key);
    if (!entity || entity.health === 0 || !inRange(amount, 1, 65535) ||
        (contributor !== undefined && !validKey(contributor)) ||
        !inRange(now, 0, Number.MAX_SAFE_INTEGER) || !inRange(respawnMs, 1, 86400000) ||
        !Number.isSafeInteger(now + respawnMs)) return undefined;
    const damage = Math.min(amount, entity.health);
    entity.health -= damage;
    if (contributor) entity.contributions.set(contributor, (entity.contributions.get(contributor) ?? 0) + damage);
    const killed = entity.health === 0;
    if (killed) entity.respawnAt = now + respawnMs;
    return { damage, killed, contributions: new Map(entity.contributions) };
  }

  respawn(key: string, now: number): boolean {
    const entity = this.entities.get(key);
    if (!entity || !inRange(now, 0, Number.MAX_SAFE_INTEGER) || entity.health !== 0 || now < entity.respawnAt) return false;
    entity.health = entity.maxHealth;
    entity.respawnAt = 0;
    entity.contributions.clear();
    return true;
  }

  serialize(): string {
    return JSON.stringify({ version: 1, entities: [...this.entities].map(([key, entity]) => ({
      key, health: entity.health, maxHealth: entity.maxHealth, respawnAt: entity.respawnAt,
      contributions: [...entity.contributions]
    })) });
  }

  save(): Promise<void> {
    const snapshot = this.serialize();
    if (this.journal) return this.writing = this.journal.write({ file: 'combat.json', data: Buffer.from(snapshot) });
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true });
      const temporary = `${this.filename}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.filename);
    });
    return this.writing;
  }
}
