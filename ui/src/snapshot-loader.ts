// The whole load (`get_snapshot`): one at a time, and when it fails it is tried again by itself, waiting longer each time. What
// is shown meanwhile is up to main.ts, which reads `loaded` and `failed`.
import type { Snapshot } from "./types";

/** The wait after each failure in a row; the last one goes on. */
export const RETRY_MS = [2000, 4000, 8000, 16_000, 30_000];

export class SnapshotLoader {
  /** At least one load came: what is on screen are all the sessions. */
  loaded = false;
  /** The last load failed. */
  failed = false;
  private tries = 0;
  private timer: number | undefined;
  private running: Promise<void> | null = null;
  private next: Promise<void> | null = null;

  /** `wanted`: false with the window hidden, where nothing is retried: coming back loads again. */
  constructor(
    private readonly fetch: () => Promise<Snapshot>,
    private readonly apply: (snap: Snapshot) => void,
    private readonly onFail: () => void,
    private readonly wanted: () => boolean,
  ) {}

  /**
   * Resolves when the load ends, well or not. With one on its way it waits for that one; `fresh` asks for another after it,
   * because what was asked before may not have what happened since.
   */
  load(fresh = false): Promise<void> {
    if (this.running) {
      if (!fresh) return this.next ?? this.running;
      this.next ??= this.running.catch(() => {}).then(() => {
        this.next = null;
        return this.load();
      });
      return this.next;
    }
    window.clearTimeout(this.timer);
    this.running = this.once().finally(() => { this.running = null; });
    return this.running;
  }

  private async once(): Promise<void> {
    let snap: Snapshot;
    try {
      snap = await this.fetch();
    } catch (error) {
      console.warn("No se pudieron cargar las sesiones", error);
      this.failed = true;
      this.timer = window.setTimeout(() => {
        if (this.wanted()) void this.load();
      }, RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)]);
      this.onFail();
      return;
    }
    this.failed = false;
    this.loaded = true;
    this.tries = 0;
    this.apply(snap);
  }
}
