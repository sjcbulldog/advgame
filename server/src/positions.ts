import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PlayerState } from '@adv/protocol';
import type { CombatJournal } from './combat-journal.js';

const FILE = 'players.json';

// Player positions live in the world directory, keyed by user id.
export class PlayerPositions {
  private writing: Promise<void> = Promise.resolve();

  private constructor(private readonly filename: string, private readonly states: Map<string, PlayerState>,
    private readonly journal?: CombatJournal) {}

  static async open(directory: string, journal?: CombatJournal): Promise<PlayerPositions> {
    const filename = path.join(directory, FILE);
    const states = new Map<string, PlayerState>();
    try {
      const data = JSON.parse(await readFile(filename, 'utf8')) as Record<string, PlayerState>;
      for (const [id, state] of Object.entries(data)) {
        if ([state.x, state.y, state.z, state.heading].every(Number.isFinite)) {
          states.set(id, { x: state.x, y: state.y, z: state.z, heading: state.heading, walking: false });
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return new PlayerPositions(filename, states, journal);
  }

  async load(userId: string): Promise<PlayerState | null> {
    return this.states.get(userId) ?? null;
  }

  get(userId: string): PlayerState | undefined { return this.states.get(userId); }

  save(userId: string, state: PlayerState): Promise<void> {
    this.states.set(userId, { ...state, walking: false });
    const snapshot = JSON.stringify(Object.fromEntries(this.states));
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
