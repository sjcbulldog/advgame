import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type PlayerState, type QuestStatus } from '@adv/protocol';
import type { ObjectStore } from './objects.js';
import type { QuestDefinition } from './quests.js';
import type { TownBounds, WorldStore } from './world.js';
import { log } from './logger.js';
import type { CombatJournal } from './combat-journal.js';

interface Progress { current?: string; steps: Map<string, number> }

function enterTown(from: PlayerState, to: PlayerState, town: TownBounds, start: number): number | undefined {
  let low = start, high = 1;
  for (const [a, b, min, max] of [
    [from.x, to.x, town.x, town.x + town.width],
    [from.y, to.y, town.level, town.level + town.height],
    [from.z, to.z, town.z, town.z + town.length]
  ]) {
    const d = b - a;
    if (d === 0) { if (a < min || a >= max) return undefined; continue; }
    const t1 = (min - a) / d, t2 = (max - a) / d;
    low = Math.max(low, Math.min(t1, t2)); high = Math.min(high, Math.max(t1, t2));
    if (low > high) return undefined;
  }
  return low;
}

export class QuestProgress {
  private readonly players = new Map<string, Progress>();
  private writing: Promise<void> = Promise.resolve();
  private constructor(private readonly filename: string, readonly definitions: QuestDefinition[], private readonly journal?: CombatJournal) {}

  static async open(directory: string, definitions: QuestDefinition[], journal?: CombatJournal): Promise<QuestProgress> {
    const progress = new QuestProgress(path.join(directory, 'quests.json'), definitions, journal);
    try {
      const data = JSON.parse(await readFile(progress.filename, 'utf8'));
      if (!data || data.version !== 1 || !Array.isArray(data.players) || data.players.length > 100000) throw new Error('Invalid quest progress');
      for (const entry of data.players) {
        if (!entry || typeof entry.user !== 'string' || !entry.user || progress.players.has(entry.user) ||
            (entry.current !== undefined && typeof entry.current !== 'string') || !Array.isArray(entry.steps) ||
            entry.steps.length > 1024 || entry.steps.some((step: unknown) => !Array.isArray(step) ||
              step.length !== 2 || typeof step[0] !== 'string' || !Number.isInteger(step[1]) || step[1] < 0 || step[1] > 256)) {
          throw new Error('Invalid quest progress');
        }
        const steps = new Map<string, number>(entry.steps);
        if (steps.size !== entry.steps.length) throw new Error('Duplicate quest progress');
        progress.players.set(entry.user, { current: entry.current, steps });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return progress;
  }

  private player(user: string): Progress {
    let player = this.players.get(user);
    if (!player) { player = { steps: new Map() }; this.players.set(user, player); }
    return player;
  }

  private visible(player: Progress, quest: QuestDefinition): boolean {
    return (quest.predecessors ?? []).every(id => {
      const predecessor = this.definitions.find(candidate => candidate.id === id);
      return predecessor !== undefined && (player.steps.get(predecessor.key) ?? 0) >= predecessor.steps.length;
    });
  }

  select(user: string, id: number): void {
    const quest = this.definitions[id];
    if (!quest) return;
    const player = this.player(user);
    if (!this.visible(player, quest) || (player.steps.get(quest.key) ?? 0) >= quest.steps.length) return;
    if (player.current !== quest.key) { player.current = quest.key; this.changed(); }
  }

  update(user: string, position: PlayerState | undefined, previous: PlayerState | undefined,
    world: WorldStore, objects?: ObjectStore): void {
    const player = this.player(user);
    const quest = this.definitions.find(q => q.key === player.current);
    if (!quest || !this.visible(player, quest)) return;
    let index = player.steps.get(quest.key) ?? 0;
    const original = index;
    let cursor = 0;
    while (index < quest.steps.length) {
      const step = quest.steps[index];
      const town = step.type === 'find' ? world.getTown(step.target) : undefined;
      const cave = step.type === 'find' ? world.getCave(step.target) : undefined;
      const bounds = town ?? (cave && { key: cave.key, x: cave.x - 1, z: cave.z - 1, level: cave.ground - 1,
        width: 4, length: 3, height: 4 });
      const entry = position && bounds ? enterTown(previous ?? position, position, bounds, cursor) : undefined;
      const done = step.type === 'find' ? entry !== undefined :
        step.type === 'get-object' && objects?.hasQuestItem(user, step.target) === true;
      if (!done) break;
      if (entry !== undefined) cursor = entry;
      index++;
    }
    if (index !== original) {
      player.steps.set(quest.key, index);
      if (index >= quest.steps.length) player.current = undefined;
      this.changed();
    }
  }

  give(user: string, building: string | undefined, object: string | undefined): void {
    const player = this.player(user);
    const quest = this.definitions.find(q => q.key === player.current);
    if (!quest || !this.visible(player, quest)) return;
    const index = player.steps.get(quest.key) ?? 0;
    const step = quest.steps[index];
    if (!step || step.type !== 'give-object' || step.target !== building || step.object !== object || object === undefined) return;
    player.steps.set(quest.key, index + 1);
    if (index + 1 >= quest.steps.length) player.current = undefined;
    this.changed();
  }

  snapshot(user: string, locate?: (step: QuestDefinition['steps'][number]) => QuestStatus['target']): QuestStatus[] {
    const player = this.player(user);
    return this.definitions.flatMap((quest, id) => {
      if (!this.visible(player, quest)) return [];
      const index = player.steps.get(quest.key) ?? 0;
      const completed = index >= quest.steps.length;
      const active = !completed && player.current === quest.key;
      const target = active ? locate?.(quest.steps[index]) : undefined;
      return [{ id, name: quest.name, completed, active, step: active ? quest.steps[index].text : '',
        progress: Math.min(index, quest.steps.length), ...(target ? { target } : {}) }];
    });
  }

  private changed(): void { void this.save().catch(error => log.error(`Quest progress save failed: ${(error as Error).message}`)); }

  save(): Promise<void> {
    const snapshot = JSON.stringify({ version: 1, players: [...this.players].map(([user, player]) => ({
      user, ...(player.current === undefined ? {} : { current: player.current }), steps: [...player.steps]
    })) });
    if (this.journal) return this.writing = this.journal.write({ file: 'quests.json', data: Buffer.from(snapshot) });
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true });
      const temporary = `${this.filename}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.filename);
    });
    return this.writing;
  }
}
