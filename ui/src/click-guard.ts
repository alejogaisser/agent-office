// A request (a permission or a question) comes on screen by itself, over the world or in the place of another one that
// was solved outside: a click that was on its way would approve something nobody read. Every way to press a button ends
// in a `click`, so the ones whose press began before the new request had been in sight for a moment are dropped before
// any button hears them. The hour of a press is the one of its event: with the page stuck it is heard late, but it was
// made before.

/** How long the new request is in sight before its buttons take a press. */
export const GUARD_MS = 700;
/** The click of a space comes with the hour it was let go; the rest is for the rounding of the clock. */
const SAME_MS = 50;

/** Two places closer than this are the same one: with the screen at 125 or 150 % they come with fractions. */
const SAME_PX = 1;

/** Where the buttons of a dialog are on screen, by `data-fid`, and what they are in. */
export interface Placed {
  scroll: number;
  /** Left, top, width and height of the dialog, and all that it scrolls. */
  frame: number[];
  /** `fixed`: at the foot of the dialog (`.wfoot`), where its scroll does not take it. `out`: out of sight, behind that foot. */
  at: Map<string, { x: number; y: number; fixed: boolean; out: boolean }>;
}

export function placed(dialog: HTMLElement): Placed {
  const frame = dialog.getBoundingClientRect();
  const foot = dialog.querySelector(".wfoot")?.getBoundingClientRect().top;
  const at: Placed["at"] = new Map();
  for (const e of dialog.querySelectorAll<HTMLElement>("button, input")) {
    const r = e.getBoundingClientRect();
    const fixed = e.closest(".wfoot") !== null;
    at.set(e.dataset.fid ?? "", { x: r.left, y: r.top, fixed, out: !fixed && foot !== undefined && r.top >= foot });
  }
  return { scroll: dialog.scrollTop, frame: [frame.left, frame.top, frame.width, frame.height, dialog.scrollHeight], at };
}

/**
 * Whether a button is somewhere else, or is new, and not because the user scrolled. `base` is what the next one is
 * compared with: what is not enough to count stays pending there, so many small moves add up.
 */
export function follow(before: Placed, now: Placed): { moved: boolean; base: Placed } {
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= SAME_PX;
  const slid = now.scroll - before.scroll;
  // with everything in its place inside of the dialog, only the scroll of the user moves it on screen
  const still = now.frame.every((n, i) => near(n, before.frame[i]!)) && [...now.at].every(([fid, { x, y, fixed, out }]) => {
    const old = before.at.get(fid);
    if (old?.out && out) return true;
    return old !== undefined && near(old.x, x) && near(old.y - (fixed ? 0 : slid), y);
  });
  const at: Placed["at"] = new Map();
  for (const [fid, { x, y, fixed, out }] of now.at) {
    const old = before.at.get(fid);
    if (old?.out && out) {
      at.set(fid, { x, y, fixed, out }); // nobody can press it, there nor here
      continue;
    }
    const top = old && old.y - (still && !fixed ? slid : 0);
    if (!old || top === undefined || !near(old.x, x) || !near(top, y)) return { moved: true, base: now };
    at.set(fid, { x: old.x, y: top, fixed, out });
  }
  return { moved: false, base: { scroll: now.scroll, frame: still ? before.frame : now.frame, at } };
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
  private told = false;

  /**
   * `painted` calls back once what changed now is on screen. `tell` hears whether the buttons take a press or not, for
   * them to look like it, and `later` is only when to ask that again: what decides is always `blocks`.
   */
  constructor(
    private readonly painted: (then: () => void) => void,
    private readonly clock: () => number,
    private readonly tell: (waits: boolean) => void = () => {},
    private readonly later: (then: () => void, ms: number) => void = () => {},
  ) {}

  /** What the dialog asks now, null without a dialog. Whatever is new waits, whether it takes the place of another or not. */
  show(key: string | null): void {
    if (key === this.shown) return;
    this.shown = key;
    this.arm();
  }

  /**
   * Whether the window is minimized, hidden or without the focus, or a layer is over the dialog. Once it is back it
   * starts again, also one already read: the click that brings the window back was not for a button.
   */
  cover(covered: boolean): void {
    if (covered === this.covered) return;
    this.covered = covered;
    this.arm();
  }

  /** The buttons changed their place on screen by themselves: a click that was going to one could land on another. */
  moved(): void {
    this.arm();
  }

  private arm(): void {
    const turn = ++this.turn;
    if (this.shown !== null) this.until = Infinity;
    this.say();
    if (this.shown === null || this.covered) return; // a minimized window may still paint: `cover` comes back here
    this.painted(() => {
      // another one may have come meanwhile: it waits for its own paint
      if (turn !== this.turn) return;
      this.until = this.clock() + GUARD_MS;
      this.say();
    });
  }

  private say(): void {
    const waits = this.shown !== null && this.blocks(this.clock());
    if (waits !== this.told) this.tell((this.told = waits));
    if (!waits || this.until === Infinity) return;
    const turn = this.turn;
    this.later(() => {
      if (turn === this.turn) this.say();
    }, Math.ceil(this.until - this.clock()));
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
