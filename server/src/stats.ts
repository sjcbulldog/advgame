import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ABILITIES, abilityModifier, validPlayerStats, validAbilities, type Abilities, type PlayerStats } from '@adv/protocol';
import { levelForXp } from './combat.js';
import type { CombatJournal } from './combat-journal.js';

const FILE = 'stats.json';
export const STARTING_GOLD = 10;
const BASE_HEALTH = 10;
interface StoredStats extends PlayerStats { xp: number }

// 4d6, dropping the lowest die, for each ability.
export function rollAbilities(random: () => number = Math.random): Abilities {
  const abilities = {} as Abilities;
  for (const ability of ABILITIES) {
    const dice = Array.from({ length: 4 }, () => 1 + Math.floor(random() * 6)).sort((a, b) => a - b);
    abilities[ability] = dice[1] + dice[2] + dice[3];
  }
  return abilities;
}

export function newPlayerStats(random: () => number = Math.random, gold = STARTING_GOLD): PlayerStats {
  const abilities = rollAbilities(random);
  const maxHealth = Math.max(1, BASE_HEALTH + abilityModifier(abilities.constitution) * 2);
  return { ...abilities, health: maxHealth, maxHealth, gold };
}

// Abilities, health and gold of every player, kept in the world directory keyed by user id.
export class PlayerStatsStore {
  private writing: Promise<void> = Promise.resolve();

  private constructor(private readonly filename: string, private readonly stats: Map<string, StoredStats>,
    private readonly random: () => number, private readonly journal?: CombatJournal,
    private readonly startingGold = STARTING_GOLD) {}

  // startingGold is given to new players and restored on every respawn.
  static async open(directory: string, random: () => number = Math.random, journal?: CombatJournal,
    startingGold = STARTING_GOLD): Promise<PlayerStatsStore> {
    const filename = path.join(directory, FILE);
    const stats = new Map<string, StoredStats>();
    try {
      const data = JSON.parse(await readFile(filename, 'utf8')) as Record<string, unknown>;
      for (const [id, value] of Object.entries(data)) if (validPlayerStats(value) && validAbilities(value)) {
        const xp = (value as PlayerStats & { xp?: unknown }).xp ?? 0;
        if (!Number.isSafeInteger(xp) || (xp as number) < 0 || (xp as number) > 0xffffffff) throw new Error('Invalid player XP');
        stats.set(id, { ...value, xp: xp as number });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return new PlayerStatsStore(filename, stats, random, journal, startingGold);
  }

  has(userId: string): boolean { return this.stats.has(userId); }

  // A new player gets random abilities, full health and the starting gold.
  get(userId: string): PlayerStats {
    let stats = this.stats.get(userId);
    if (!stats) {
      stats = { ...newPlayerStats(this.random, this.startingGold), xp: 0 };
      this.stats.set(userId, stats);
      void this.save().catch(() => undefined);
    }
    const { xp: _xp, ...player } = stats;
    return player;
  }

  progression(userId: string): { xp: number; level: number } {
    this.get(userId);
    const xp = this.stats.get(userId)!.xp;
    return { xp, level: levelForXp(xp) };
  }

  addXp(userId: string, amount: number): boolean {
    this.get(userId);
    const stats = this.stats.get(userId)!;
    if (!Number.isSafeInteger(amount) || amount < 0 || stats.xp + amount > 0xffffffff) return false;
    const oldLevel = levelForXp(stats.xp);
    const newXp = stats.xp + amount;
    const gain = Math.min(65535 - stats.maxHealth, (levelForXp(newXp) - oldLevel) * 2);
    stats.xp = newXp;
    stats.maxHealth += gain;
    if (stats.health > 0) stats.health += gain;
    void this.save().catch(() => undefined);
    return true;
  }

  isDead(userId: string): boolean { return this.get(userId).health === 0; }

  respawn(userId: string): boolean {
    this.get(userId);
    const stats = this.stats.get(userId)!;
    if (stats.health !== 0) return false;
    stats.health = stats.maxHealth;
    stats.gold = this.startingGold;
    void this.save().catch(() => undefined);
    return true;
  }

  // Returns the player's remaining health.
  damage(userId: string, amount: number): number {
    this.get(userId);
    const stats = this.stats.get(userId)!;
    if (!Number.isInteger(amount) || amount < 0) return stats.health;
    stats.health = Math.max(0, stats.health - amount);
    void this.save().catch(() => undefined);
    return stats.health;
  }

  heal(userId: string, amount: number): number {
    this.get(userId);
    const stats = this.stats.get(userId)!;
    if (!Number.isSafeInteger(amount) || amount <= 0 || stats.health === 0 || stats.health === stats.maxHealth) return stats.health;
    stats.health = Math.min(stats.maxHealth, stats.health + amount);
    void this.save().catch(() => undefined);
    return stats.health;
  }

  addGold(userId: string, amount: number): boolean {
    this.get(userId);
    const stats = this.stats.get(userId)!;
    const gold = stats.gold + amount;
    if (!Number.isInteger(amount) || gold < 0 || gold > 0xffffffff) return false;
    stats.gold = gold;
    void this.save().catch(() => undefined);
    return true;
  }

  save(): Promise<void> {
    const snapshot = JSON.stringify(Object.fromEntries(this.stats));
    if (this.journal) return this.writing = this.journal.write({ file: FILE, data: Buffer.from(snapshot) });
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true });
      const temporary = `${this.filename}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.filename);
    });
    return this.writing;
  }
}
