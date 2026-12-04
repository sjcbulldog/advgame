import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

const JOURNAL = 'combat-transaction.json';
const FILES = new Set(['world.adv.gz', 'objects.json', 'stats.json', 'players.json', 'quests.json', 'combat.json', 'bears.json', 'snakes.json', 'scorpions.json', 'gold.json']);
const MAX_SNAPSHOT = 64 * 1024 * 1024;
const MAX_JOURNAL = 128 * 1024 * 1024;

export interface Snapshot { file: string; data: Uint8Array }

async function replaceFile(filename: string, data: Uint8Array): Promise<void> {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, 'wx');
    try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, filename);
  } finally {
    await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
  }
}

function validateSnapshots(entries: Snapshot[], limitSize = true): Snapshot[] {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > FILES.size) throw new Error('Invalid combat transaction');
  const seen = new Set<string>();
  return entries.map(entry => {
    if (!entry || !FILES.has(entry.file) || seen.has(entry.file) ||
        !(entry.data instanceof Uint8Array) || (limitSize && entry.data.byteLength > MAX_SNAPSHOT)) {
      throw new Error('Invalid combat transaction snapshot');
    }
    seen.add(entry.file);
    return { file: entry.file, data: Buffer.from(entry.data) };
  });
}

// All related save writes must use this coordinator; an interrupted commit is replayed before opening stores.
export class CombatJournal {
  private queue: Promise<void> = Promise.resolve();
  private failedTransaction?: Error;
  private batch?: {
    entries: Map<string, Snapshot>;
    waiters: { resolve(): void; reject(error: unknown): void }[];
  };

  private constructor(private readonly directory: string) {}

  static async open(directory: string): Promise<CombatJournal> {
    await mkdir(directory, { recursive: true });
    const journal = new CombatJournal(directory);
    const filename = path.join(directory, JOURNAL);
    let text: string;
    try {
      if ((await stat(filename)).size > MAX_JOURNAL) throw new Error('Combat transaction is too large');
      text = await readFile(filename, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return journal;
      throw error;
    }
    const saved: unknown = JSON.parse(text);
    if (!saved || typeof saved !== 'object' || (saved as { version?: unknown }).version !== 1 ||
        !Array.isArray((saved as { entries?: unknown }).entries)) throw new Error('Invalid combat transaction');
    if ((saved as { entries: unknown[] }).entries.length > FILES.size) throw new Error('Invalid combat transaction');
    const entries = (saved as { entries: unknown[] }).entries.map(raw => {
      const entry = raw as { file?: unknown; data?: unknown } | null;
      if (!entry || typeof entry.file !== 'string' || typeof entry.data !== 'string' ||
          entry.data.length > Math.ceil(MAX_SNAPSHOT / 3) * 4 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(entry.data)) {
        throw new Error('Invalid combat transaction snapshot');
      }
      return { file: entry.file, data: Buffer.from(entry.data, 'base64') };
    });
    await journal.apply(validateSnapshots(entries));
    await unlink(filename);
    return journal;
  }

  write(snapshot: Snapshot): Promise<void> {
    const [entry] = validateSnapshots([snapshot], Boolean(this.batch));
    if (this.batch) {
      this.batch.entries.set(entry.file, entry);
      return new Promise<void>((resolve, reject) => this.batch!.waiters.push({ resolve, reject }));
    }
    return this.enqueue(() => replaceFile(path.join(this.directory, entry.file), entry.data), false);
  }

  // The callback mutates live state; callers must prevalidate and stop the server on failure.
  transaction(update: () => void): Promise<void> {
    if (this.batch) throw new Error('Nested combat transactions are not supported');
    const batch = { entries: new Map<string, Snapshot>(), waiters: [] as { resolve(): void; reject(error: unknown): void }[] };
    this.batch = batch;
    try {
      const result = update() as unknown;
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') throw new Error('Combat transaction must be synchronous');
      this.batch = undefined;
      if (!batch.entries.size) return Promise.resolve();
      const committed = this.commit([...batch.entries.values()]);
      for (const waiter of batch.waiters) void committed.then(waiter.resolve, waiter.reject);
      return committed;
    } catch (error) {
      this.batch = undefined;
      for (const waiter of batch.waiters) waiter.reject(error);
      throw error;
    }
  }

  commit(snapshots: Snapshot[]): Promise<void> {
    if (this.batch) throw new Error('Cannot commit inside a combat transaction');
    const entries = validateSnapshots(snapshots);
    const journal = Buffer.from(JSON.stringify({ version: 1, entries: entries.map(entry => ({
      file: entry.file, data: Buffer.from(entry.data).toString('base64')
    })) }));
    if (journal.length > MAX_JOURNAL) throw new Error('Combat transaction is too large');
    return this.enqueue(async () => {
      await replaceFile(path.join(this.directory, JOURNAL), journal);
      await this.apply(entries);
      await unlink(path.join(this.directory, JOURNAL));
    }, true);
  }

  private enqueue(operation: () => Promise<void>, transaction: boolean): Promise<void> {
    const result = this.queue.then(async () => {
      if (this.failedTransaction !== undefined) throw this.failedTransaction;
      try { await operation(); } catch (error) {
        if (transaction) this.failedTransaction = error instanceof Error ? error : new Error('Combat transaction failed');
        throw error;
      }
    });
    this.queue = result.catch(() => {});
    return result;
  }

  private async apply(entries: Snapshot[]): Promise<void> {
    for (const entry of entries) await replaceFile(path.join(this.directory, entry.file), entry.data);
  }
}
