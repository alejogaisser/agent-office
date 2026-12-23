// A request (a permission or a question) may be solved outside the app and another one take its place under the pointer:
// a click that was on its way would approve something nobody read. Every way to press a button ends in a `click`, so
// the ones whose press began before the new request had been in sight for a moment are dropped before any button hears
// them. The hour of a press is the one of its event: with the page stuck it is heard late, but it was made before.

/** How long the new request is in sight before its buttons take a press. */
export const GUARD_MS = 700;
/** The new one may come in another delta: it still takes the place of one that left less than this ago. */
export const GONE_MS = 1500;

export class ClickGuard {
  private shown: string | null = null;
  private goneAt = -Infinity;
  /** A press that began before this is not for what is on screen; endless until the new request is painted. */
  private until = -Infinity;
  private pressedAt: number | null = null;
  /** Counts the changes: only the paint of the last one tells of what is on screen. */
  private turn = 0;

  /** `painted` calls back once what changed now is on screen. */
  constructor(private readonly painted: (then: () => void) => void, private readonly clock: () => number) {}

  /** What the dialog asks now, null without a dialog. */
  show(key: string | null): void {
    if (key === this.shown) return;
    const now = this.clock();
    // the third: one left before it was painted, so what is in sight may be older still, and `until` waits for a paint
    const replaces = this.shown !== null || now - this.goneAt < GONE_MS || this.until === Infinity;
    const turn = ++this.turn;
    this.shown = key;
    if (key === null) this.goneAt = now;
    else if (replaces) {
      this.until = Infinity;
      this.painted(() => {
        // another one may have come meanwhile: it waits for its own paint
        if (turn === this.turn) this.until = this.clock() + GUARD_MS;
      });
    }
  }

  /** What is on screen changed by itself: what it asks next takes the place of what was under the pointer. */
  screenChanged(): void {
    this.goneAt = this.clock();
  }

  /** Whether a press that began at `at` is dropped. */
  blocks(at: number): boolean {
    return at < this.until;
  }

  /** Drops the clicks inside `selector`, by pointer or by key, that were not for it; and the ones a key held down repeats. */
  watch(root: Document, selector: string): void {
    const press = (e: PointerEvent | KeyboardEvent): void => {
      if (!(e instanceof KeyboardEvent && e.repeat)) this.pressedAt = e.timeStamp;
    };
    const drop = (e: Event): void => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const inside = (e: Event): Element | null => (e.target instanceof Element && e.target.closest(selector) ? e.target : null);
    root.addEventListener("pointerdown", press, { capture: true });
    root.addEventListener("keydown", (e) => {
      press(e);
      if (e.repeat && (e.key === "Enter" || e.key === " ") && inside(e)?.closest("button")) drop(e);
    }, { capture: true });
    root.addEventListener("click", (e) => {
      // one without a press (a screen reader) counts from itself
      const at = Math.min(this.pressedAt ?? e.timeStamp, e.timeStamp);
      this.pressedAt = null;
      if (inside(e) && this.blocks(at)) drop(e);
    }, { capture: true });
  }
}
