import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ABILITIES, abilityModifier, validPlayerStats, validAbilities, type Abilities, type PlayerStats } from '@adv/protocol';

const FILE = 'stats.json';
export const STARTING_GOLD = 10;
const BASE_HEALTH = 10;

// 4d6, dropping the lowest die, for each ability.
export function rollAbilities(random: () => number = Math.random): Abilities {
  const abilities = {} as Abilities;
  for (const ability of ABILITIES) {
    const dice = Array.from({ length: 4 }, () => 1 + Math.floor(random() * 6)).sort((a, b) => a - b);
    abilities[ability] = dice[1] + dice[2] + dice[3];
  }
  return abilities;
}

export function newPlayerStats(random: () => number = Math.random): PlayerStats {
  const abilities = rollAbilities(random);
  const maxHealth = Math.max(1, BASE_HEALTH + abilityModifier(abilities.constitution) * 2);
  return { ...abilities, health: maxHealth, maxHealth, gold: STARTING_GOLD };
}

// Abilities, health and gold of every player, kept in the world directory keyed by user id.
export class PlayerStatsStore {
  private writing: Promise<void> = Promise.resolve();

  private constructor(private readonly filename: string, private readonly stats: Map<string, PlayerStats>,
    private readonly random: () => number) {}

  static async open(directory: string, random: () => number = Math.random): Promise<PlayerStatsStore> {
    const filename = path.join(directory, FILE);
    const stats = new Map<string, PlayerStats>();
    try {
      const data = JSON.parse(await readFile(filename, 'utf8')) as Record<string, unknown>;
      for (const [id, value] of Object.entries(data)) if (validPlayerStats(value) && validAbilities(value)) stats.set(id, { ...value });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return new PlayerStatsStore(filename, stats, random);
  }

  // A new player gets random abilities, full health and the starting gold.
  get(userId: string): PlayerStats {
    let stats = this.stats.get(userId);
    if (!stats) {
      stats = newPlayerStats(this.random);
      this.stats.set(userId, stats);
      void this.save().catch(() => undefined);
    }
    return { ...stats };
  }

  isDead(userId: string): boolean { return this.get(userId).health === 0; }

  // Returns the player's remaining health.
  damage(userId: string, amount: number): number {
    this.get(userId);
    const stats = this.stats.get(userId)!;
    if (!Number.isInteger(amount) || amount < 0) return stats.health;
    stats.health = Math.max(0, stats.health - amount);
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
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true });
      const temporary = `${this.filename}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.filename);
    });
    return this.writing;
  }
}
