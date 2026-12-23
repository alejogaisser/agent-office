// A request (a permission or a question) may be solved outside the app and another one take its place under the pointer:
// a click that was on its way would approve something nobody read. Every way to press a button ends in a `click`, so
// the ones whose press began before the new request had been in sight for a moment are dropped before any button hears
// them. The hour of a press is the one of its event: with the page stuck it is heard late, but it was made before.

/** How long the new request is in sight before its buttons take a press. */
export const GUARD_MS = 700;
/** The new one may come in another delta: it still takes the place of one that left less than this ago. */
export const GONE_MS = 1500;
/** The click of a space comes with the hour it was let go; the rest is for the rounding of the clock. */
const SAME_MS = 50;

export class ClickGuard {
  private shown: string | null = null;
  private goneAt = -Infinity;
  /** A press that began before this is not for what is on screen; endless until the new request is painted. */
  private until = -Infinity;
  /** Another world came on screen since the last `show`. */
  private moved = false;
  /** When each press that has not ended in a click began: one never stands for another. */
  private readonly pointers = new Map<number, number>();
  private readonly keys = new Map<string, { at: number; upAt: number | null }>();
  /** Counts the changes: only the paint of the last one tells of what is on screen. */
  private turn = 0;

  /** `painted` calls back once what changed now is on screen. */
  constructor(private readonly painted: (then: () => void) => void, private readonly clock: () => number) {}

  /** What the dialog asks now, null without a dialog. */
  show(key: string | null): void {
    const now = this.clock();
    if (this.moved) this.goneAt = now; // from here and not from the change: drawing the new world may take long
    this.moved = false;
    if (key === this.shown) return;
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

  /** Another world is on screen: what the next `show` brings takes the place of what was under the pointer. */
  screenChanged(): void {
    this.moved = true;
  }

  /** Whether a press that began at `at` is dropped. */
  blocks(at: number): boolean {
    return at < this.until;
  }

  /** Drops the clicks inside `selector`, by pointer or by key, that were not for it; and the ones a key held down repeats. */
  watch(root: Document, selector: string): void {
    const drop = (e: Event): void => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const inside = (e: Event): Element | null => (e.target instanceof Element && e.target.closest(selector) ? e.target : null);
    const presses = (key: string): boolean => key === "Enter" || key === " ";
    root.addEventListener("pointerdown", (e) => void this.pointers.set(e.pointerId, e.timeStamp), { capture: true });
    root.addEventListener("pointercancel", (e) => void this.pointers.delete(e.pointerId), { capture: true });
    root.addEventListener("keydown", (e) => {
      if (!presses(e.key)) return;
      if (!e.repeat) this.keys.set(e.key, { at: e.timeStamp, upAt: null });
      else if (inside(e)?.closest("button")) drop(e);
    }, { capture: true });
    root.addEventListener("keyup", (e) => {
      const key = this.keys.get(e.key);
      if (key) key.upAt = e.timeStamp;
    }, { capture: true });
    root.addEventListener("click", (e) => {
      // one without a press (a screen reader) counts from itself
      const at = Math.min(this.pressOf(e) ?? e.timeStamp, e.timeStamp);
      if (inside(e) && this.blocks(at)) drop(e);
    }, { capture: true });
  }

  /** When the press that ends in this click began, which no other click uses; null without one. */
  private pressOf(e: MouseEvent): number | null {
    if (e.detail !== 0) {
      const id = (e as PointerEvent).pointerId;
      const at = this.pointers.get(id);
      this.pointers.delete(id);
      return at ?? null;
    }
    // by key: a space presses when it is let go, with the hour of that; an Enter while it is down
    const space = this.keys.get(" ");
    const name = space && space.upAt !== null && e.timeStamp - space.upAt < SAME_MS ? " " : "Enter";
    const key = this.keys.get(name);
    if (!key || (name === "Enter" && key.upAt !== null)) return null;
    this.keys.delete(name);
    return key.at;
  }
}
