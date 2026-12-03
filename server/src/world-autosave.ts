import type { WorldStore } from './world.js';

const AUTOSAVE_INTERVAL_MS = 60_000;

export function startWorldAutosave(world: Pick<WorldStore, 'save'>, filename: string,
  onError: (error: unknown) => void = error => console.error('World autosave failed:', (error as Error).message)
): { stop(): Promise<void> } {
  let pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (pending) return;
    pending = (async () => {
      try { await world.save(filename); } catch (error) { onError(error); }
    })().finally(() => { pending = undefined; });
  }, AUTOSAVE_INTERVAL_MS);
  return {
    stop() {
      clearInterval(timer);
      return pending ?? Promise.resolve();
    }
  };
}
