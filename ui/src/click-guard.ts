// A request (a permission or a question) may be solved outside the app and another one take its place under the pointer:
// a click that was on its way would approve something nobody read. Every way to press a button ends in a `click`, so
// the ones that arrive right after the change are dropped before any button hears them.

/** How long the new buttons ignore the clicks. */
export const GUARD_MS = 700;
/** The new one may come in another delta: it still takes the place of one that left less than this ago. */
export const GONE_MS = 1500;

export class ClickGuard {
  private shown: string | null = null;
  private goneAt = -Infinity;
  private until = -Infinity;

  /** What the dialog asks now, null without a dialog. */
  show(key: string | null, now: number): void {
    if (key === this.shown) return;
    if (key === null) this.goneAt = now;
    else if (this.shown !== null || now - this.goneAt < GONE_MS) this.until = now + GUARD_MS;
    this.shown = key;
  }

  blocks(now: number): boolean {
    return now < this.until;
  }

  /** Drops the clicks inside `selector`, by pointer or by key, while it blocks; and the ones a key held down repeats. */
  watch(root: Document, selector: string): void {
    const drop = (e: Event): void => {
      if (!(e.target instanceof Element) || !e.target.closest(selector)) return;
      const repeated = e instanceof KeyboardEvent && e.repeat && (e.key === "Enter" || e.key === " ") && e.target.closest("button");
      if (!repeated && (e.type !== "click" || !this.blocks(performance.now()))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    root.addEventListener("click", drop, { capture: true });
    root.addEventListener("keydown", drop, { capture: true });
  }
}
