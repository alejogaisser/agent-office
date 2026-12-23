// The signs of the islands as DOM elements over the canvas: their texts, how big each level is, and drawing them where
// voxel-labels.ts says. Every text comes from outside and goes in by `textContent`.
import type { Mark } from "../view-models";
import {
  expandBox, placeSigns, type IslandShape, type Line, type Placement, type Rect, type Sign, type SignGroup, type SignsInput, type Size,
} from "./voxel-labels";

const statusSymbol: Record<Mark, string> = { work: "●", wait: "○", done: "✓" };

export interface SignText { title: string; meta: string; mark: Mark; statusText: string; main: boolean }

interface Entry {
  root: HTMLElement;
  title: HTMLElement;
  meta: HTMLElement;
  mark: HTMLElement;
  line: HTMLElement | null;
  sizes: { full: Size; short: Size } | null;
}

/** An island in the order in which the signs choose their place. */
export interface SignOrder { id: string; group: SignGroup; x: number }

const span = (className: string): HTMLElement => {
  const el = document.createElement("span");
  el.className = className;
  return el;
};

export const hidden = (root: HTMLElement): boolean => root.style.display === "none" || root.style.visibility === "hidden";

/** Draws the thin line from a box to what it names; `null` takes it away. */
export function drawLine(host: HTMLElement, el: HTMLElement | null, line: Line | null): HTMLElement | null {
  if (!line) {
    if (el) el.style.visibility = "hidden";
    return el;
  }
  if (!el) {
    el = document.createElement("div");
    el.className = "voxel-label-line";
    host.prepend(el); // under every sign
  }
  const dx = line.x2 - line.x1, dy = line.y2 - line.y1;
  Object.assign(el.style, { visibility: "", left: `${line.x1}px`, top: `${line.y1}px`, width: `${Math.hypot(dx, dy)}px`, transform: `rotate(${Math.atan2(dy, dx)}rad)` });
  return el;
}

export function createSigns(overlay: HTMLElement) {
  const entries = new Map<string, Entry>();
  let placed = new Map<string, Placement>(), noRoom = new Set<string>();
  let open: string | null = null;

  const setLevel = (entry: Entry, level: string) => { if (entry.root.dataset.level !== level) entry.root.dataset.level = level; };

  return {
    /** Writes what a sign says; true when something changed. */
    show(id: string, text: SignText): boolean {
      let entry = entries.get(id);
      if (!entry) {
        const root = document.createElement("div");
        root.className = "voxel-label";
        root.dataset.agentId = id;
        root.dataset.main = String(text.main);
        root.dataset.level = "full";
        // N1 ciclo 2: out of layout until it is first measured (its text shaping costs 2-4 ms in the add that brings it)
        root.style.display = "none";
        const mark = span("voxel-label-mark"), title = span("voxel-label-title"), meta = span("voxel-label-meta");
        mark.setAttribute("aria-hidden", "true");
        root.append(mark, title, meta);
        overlay.append(root);
        entry = { root, title, meta, mark, line: null, sizes: null };
        entries.set(id, entry);
      }
      const { root, title, meta, mark } = entry;
      if (title.textContent === text.title && meta.textContent === text.meta && root.dataset.mark === text.mark) return false;
      if (title.textContent !== text.title || meta.textContent !== text.meta) entry.sizes = null;
      title.textContent = text.title;
      meta.textContent = text.meta;
      mark.textContent = statusSymbol[text.mark];
      root.dataset.mark = text.mark;
      root.setAttribute("aria-label", `${text.title}, ${text.statusText}, ${text.meta}`);
      return true;
    },
    /** Drops the signs of the islands that left. */
    keep(ids: ReadonlySet<string>): void {
      for (const [id, { root, line }] of entries) {
        if (ids.has(id)) continue;
        root.remove();
        line?.remove();
        entries.delete(id);
        placed.delete(id);
        noRoom.delete(id);
        if (open === id) open = null;
      }
    },
    /** The world changed: no sign has a place to keep. */
    reset(): void {
      placed = new Map();
      noRoom = new Set();
    },
    /** The font or the width of the screen changed: every sign is measured again. */
    forgetSizes(): void {
      for (const entry of entries.values()) entry.sizes = null;
    },
    unmeasured: (): string[] => [...entries].filter(([, { sizes }]) => !sizes).map(([id]) => id),
    /** Measures some signs, all their boxes read at once for each level. */
    measure(ids: readonly string[]): void {
      const todo = ids.map((id) => entries.get(id)).filter((entry): entry is Entry => entry !== undefined && !entry.sizes);
      if (todo.length === 0) return;
      const read = (level: string): Size[] => {
        for (const entry of todo) {
          entry.root.style.visibility = "hidden";
          entry.root.style.display = "";
          setLevel(entry, level);
        }
        return todo.map(({ root }) => ({ width: root.offsetWidth, height: root.offsetHeight }));
      };
      const full = read("full"), short = read("short");
      todo.forEach((entry, i) => {
        entry.sizes = { full: full[i], short: short[i] };
        entry.root.style.display = "none";
      });
    },
    /**
     * Gives every sign its place and draws them. `order` has the islands that may show one, the most important first; the
     * rest hide. `opened` is the one under the pointer: it says everything, over whatever it has around.
     */
    place(input: Omit<SignsInput, "signs" | "previous"> & { order: readonly SignOrder[]; opened: string | null }): void {
      const known = input.order.filter(({ id }) => entries.has(id));
      this.measure(known.map(({ id }) => id));
      const signs: Sign[] = known.map(({ id, group, x }) => ({ id, group, x, sizes: entries.get(id)!.sizes! }));
      const result = placeSigns({ ...input, signs, previous: { signs: placed, hidden: noRoom } });
      placed = result.signs;
      noRoom = result.hidden;
      const drawn = new Map<string, { level: string; box: Rect; line: Line | null }>(placed);
      open = null;
      const at = input.opened === null ? undefined : placed.get(input.opened);
      if (at && at.level !== "full") {
        const box = expandBox(at.box, entries.get(input.opened!)!.sizes!.full, input.panels, [...placed].filter(([id]) => id !== input.opened).map(([, p]) => p.box), input);
        if (box) {
          open = input.opened;
          drawn.set(open!, { level: "full", box, line: null });
          for (const [id, p] of placed) if (id !== open && p.box.left < box.right && p.box.right > box.left && p.box.top < box.bottom && p.box.bottom > box.top) drawn.delete(id);
        }
      }
      for (const [id, entry] of entries) {
        const p = drawn.get(id);
        entry.line = drawLine(overlay, entry.line, p?.line ?? null);
        if (!p) {
          entry.root.style.visibility = "hidden";
          continue;
        }
        setLevel(entry, p.level);
        Object.assign(entry.root.style, { display: "", visibility: "", left: `${p.box.left}px`, top: `${p.box.top}px` });
      }
    },
    hideAll(): void {
      for (const { root, line } of entries.values()) {
        root.style.visibility = "hidden";
        if (line) line.style.visibility = "hidden";
      }
    },
    /** The sign under a point of the page. */
    at(clientX: number, clientY: number): string | null {
      for (const [id, { root }] of entries) {
        if (hidden(root)) continue;
        const box = root.getBoundingClientRect();
        if (clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom) return id;
      }
      return null;
    },
    /** The boxes the signs take, for what goes after them. */
    boxes: (): Rect[] => [...placed].filter(([id]) => id !== open).map(([, p]) => p.box),
    /** What is on screen: the level and the place of each sign, and the ones in sight without room. */
    stats: () => ({ placed, noRoom, open }),
  };
}

export type { IslandShape };
