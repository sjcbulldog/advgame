import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DAY_SECONDS } from '@adv/protocol';

const FILE = 'time.json';
const DEFAULT_START = DAY_SECONDS / 3; // 08:00
const NAMED: Record<string, number> = { dawn: 6, sunrise: 6, day: 8, noon: 12, dusk: 18, sunset: 18, night: 21, midnight: 0 };
const SECONDS_PER_HOUR = DAY_SECONDS / 24;

// Game time of day; a full day passes in one real hour. Stored in the world directory.
export class WorldClock {
  private base: number;
  private started = Date.now();

  private constructor(private readonly filename: string, seconds: number) { this.base = seconds; }

  static async open(directory: string): Promise<WorldClock> {
    const filename = path.join(directory, FILE);
    let seconds = DEFAULT_START;
    try {
      const saved = (JSON.parse(await readFile(filename, 'utf8')) as { seconds?: unknown }).seconds;
      if (typeof saved === 'number' && Number.isFinite(saved)) seconds = ((saved % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return new WorldClock(filename, seconds);
  }

  now(): number {
    return (this.base + (Date.now() - this.started) / 1000) % DAY_SECONDS;
  }

  set(seconds: number): void {
    this.base = seconds;
    this.started = Date.now();
  }

  format(): string {
    const minutes = Math.floor(this.now() / SECONDS_PER_HOUR * 60);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }

  async save(): Promise<void> {
    await mkdir(path.dirname(this.filename), { recursive: true });
    const temporary = `${this.filename}.tmp`;
    await writeFile(temporary, JSON.stringify({ seconds: this.now() }));
    await rename(temporary, this.filename);
  }
}

// Accepts HH:MM (24-hour game time), a bare hour, or a name such as noon or midnight.
export function parseGameTime(text: string): number | undefined {
  const value = text.trim().toLowerCase();
  if (value in NAMED) return NAMED[value] * SECONDS_PER_HOUR;
  const match = /^(\d{1,2})(?::(\d{2}))?$/u.exec(value);
  if (!match) return undefined;
  const hours = Number(match[1]), minutes = Number(match[2] ?? 0);
  if (hours > 23 || minutes > 59) return undefined;
  return (hours + minutes / 60) * SECONDS_PER_HOUR;
}
