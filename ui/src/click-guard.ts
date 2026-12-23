// A request (a permission or a question) comes on screen by itself, over the world or in the place of another one that
// was solved outside: a click that was on its way would approve something nobody read. Every way to press a button ends
// in a `click`, so the ones whose press began before the new request had been in sight for a moment are dropped before
// any button hears them. The hour of a press is the one of its event: with the page stuck it is heard late, but it was
// made before.

/** How long the new request is in sight before its buttons take a press. */
export const GUARD_MS = 700;
/** The click of a space comes with the hour it was let go; the rest is for the rounding of the clock. */
const SAME_MS = 50;

/** Where the buttons of a dialog are: on screen, and inside of what it scrolls. */
export interface Placed {
  /** What does not change by scrolling. */
  layout: string;
  /** By `data-fid`: left and top on screen. */
  at: Map<string, [number, number]>;
}

export function placed(dialog: HTMLElement): Placed {
  const frame = dialog.getBoundingClientRect();
  const at = new Map<string, [number, number]>();
  const layout = [frame.left, frame.top, frame.width, frame.height, dialog.scrollHeight].map(Math.round);
  for (const e of dialog.querySelectorAll<HTMLElement>("button, input")) {
    const r = e.getBoundingClientRect();
    at.set(e.dataset.fid ?? "", [r.left, r.top]);
    layout.push(Math.round(r.left), Math.round(r.top + dialog.scrollTop));
  }
  return { layout: layout.join(), at };
}

/** Whether a button is somewhere else, or is new, and not because the user scrolled. */
export function shifted(before: Placed, now: Placed): boolean {
  if (before.layout === now.layout) return false;
  return [...now.at].some(([fid, [x, y]]) => {
    const old = before.at.get(fid);
    return !old || Math.abs(old[0] - x) > 1 || Math.abs(old[1] - y) > 1;
  });
}

export class ClickGuard {
  private shown: string | null = null;
  /** A press that began before this is not for what is on screen; endless until the new request is painted. */
  private until = -Infinity;
  /** Nothing of the dialog is in sight. */
  private covered = false;
  /** When each press that has not ended in a click began: one never stands for another. */
  private readonly pointers = new Map<number, number>();
  private readonly keys = new Map<string, { at: number; upAt: number | null }>();
  /** Counts the changes: only the paint of the last one tells of what is on screen. */
  private turn = 0;

  /** `painted` calls back once what changed now is on screen. */
  constructor(private readonly painted: (then: () => void) => void, private readonly clock: () => number) {}

  /** What the dialog asks now, null without a dialog. Whatever is new waits, whether it takes the place of another or not. */
  show(key: string | null): void {
    if (key === this.shown) return;
    this.shown = key;
    this.arm();
  }

  /** Whether the window is minimized, hidden or without the focus, or a layer is over the dialog: what comes meanwhile waits until it is back. */
  cover(covered: boolean): void {
    if (covered === this.covered) return;
    this.covered = covered;
    // one covered before its moment was over starts again when it is back; one already read does not
    if (covered ? this.clock() < this.until : this.until === Infinity) this.arm();
  }

  /** The buttons changed their place on screen by themselves: a click that was going to one could land on another. */
  moved(): void {
    this.arm();
  }

  private arm(): void {
    const turn = ++this.turn;
    if (this.shown === null) return;
    this.until = Infinity;
    if (this.covered) return; // a minimized window may still paint: `cover` comes back here
    this.painted(() => {
      // another one may have come meanwhile: it waits for its own paint
      if (turn === this.turn) this.until = this.clock() + GUARD_MS;
    });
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
