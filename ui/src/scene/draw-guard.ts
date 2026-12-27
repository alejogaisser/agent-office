// A frame that throws does not stop the world: it is told on the console and another one is asked for. One that keeps failing
// waits longer each time, whoever asks for frames meanwhile, and it does not say the same again and again. Pure: no DOM.

/** The wait after the first failure; it doubles up to the longest one while they go on. */
export const RETRY_MS = 250;
export const RETRY_MAX_MS = 8000;
/** Every so often, the same error is told once and no more than a few different ones are. */
export const TELL_EVERY_MS = 60_000;
export const TELL_MOST = 3;

export interface DrawGuard {
  failed(error: unknown, now: number): void;
  drawn(): void;
  /** How long until a frame may be tried, in ms; 0 while nothing fails. */
  wait(now: number): number;
}

export function createDrawGuard(tell: (error: unknown) => void): DrawGuard {
  let failures = 0, retryAt = 0, since = -Infinity;
  const told = new Set<string>();
  return {
    failed(error, now) {
      retryAt = now + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.min(failures++, 10));
      if (now - since >= TELL_EVERY_MS) {
        told.clear();
        since = now;
      }
      const text = String(error);
      if (told.has(text) || told.size >= TELL_MOST) return;
      told.add(text);
      tell(error);
    },
    drawn() { failures = retryAt = 0; },
    wait: (now) => Math.max(0, retryAt - now),
  };
}
