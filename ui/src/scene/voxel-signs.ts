// The signs of the islands and the tags of their persons as DOM elements over the canvas: their texts, how big each level is,
// and drawing them where voxel-labels.ts says. Every text comes from outside and goes in by `textContent`.
import { FAILED_TEXT, NO_STATUS, type Mark, type PersonModel } from "../view-models";
import { agentState } from "./voxel-agents";
import {
  expandBox, overlaps, placeSigns, placeTags, type Line, type Placement, type Rect, type Sign, type SignsInput, type Size,
  type TagPlacement, type TagsInput,
} from "./voxel-labels";

const statusSymbol: Record<Mark, string> = { work: "●", wait: "○", done: "✓" };

/** Most figures in a sign (ADR 0041); past them, «y N más». */
export const FIGURES_MAX = 24;
/** `error` is drawn as `idle`; only its word is another. */
export type FigureState = "work" | "ask" | "error" | "idle" | "done";

/** What the figure of a person is. */
export function figureOf(person: Pick<PersonModel, "mark" | "statusText" | "asks">): FigureState {
  if (agentState(person).bang) return "ask";
  if (person.mark !== "wait") return person.mark;
  return person.statusText === FAILED_TEXT ? "error" : "idle";
}

/** `people`: what each person of the island does, one figure for each. `without`: how many of them have no place on it. */
export interface SignText { title: string; meta: string; mark: Mark; statusText: string; main: boolean; people: readonly FigureState[]; without: number }

interface Entry {
  root: HTMLElement;
  title: HTMLElement;
  meta: HTMLElement;
  mark: HTMLElement;
  people: HTMLElement;
  figures: string;
  label: string;
  line: HTMLElement | null;
  sizes: { full: Size; short: Size } | null;
}

/** An island in the order in which the signs choose their place. */
export type SignOrder = Pick<Sign, "id" | "group" | "x" | "asks">;

const span = (className: string): HTMLElement => {
  const el = document.createElement("span");
  el.className = className;
  return el;
};

const FIGURE_WORDS: Record<FigureState, [string, string]> = {
  work: ["trabaja", "trabajan"], ask: ["espera respuesta", "esperan respuesta"], error: ["con error", "con error"], idle: ["inactivo", "inactivos"], done: ["terminó", "terminaron"],
};

/** What the figures say, in words: «5 agentes: 2 trabajan, 3 terminaron». Nothing with one, which the sign already says. */
function figureText(people: readonly FigureState[]): string {
  if (people.length < 2) return "";
  const parts = (Object.keys(FIGURE_WORDS) as FigureState[]).map((state) => [people.filter((p) => p === state).length, state] as const).filter(([n]) => n > 0);
  return `${people.length} agentes: ${parts.map(([n, state]) => `${n} ${FIGURE_WORDS[state][n === 1 ? 0 : 1]}`).join(", ")}`;
}

/** All that a sign says, for a screen reader. Without a known status the figures say nothing of what anyone does. */
function labelText(text: SignText): string {
  const doing = text.statusText === NO_STATUS ? "" : figureText(text.people);
  return [text.title, text.statusText, doing, text.without > 0 ? `${text.without} sin lugar en la isla` : "", text.meta].filter(Boolean).join(", ");
}

/** The figures that fit, in the order of the persons: who asks for something first, then who works, then the rest. */
export function shownFigures(people: readonly FigureState[]): FigureState[] {
  const turn = (i: number) => people[i] === "ask" ? 0 : people[i] === "work" ? 1 : 2;
  return [...people.keys()].sort((a, b) => turn(a) - turn(b) || a - b).slice(0, FIGURES_MAX).sort((a, b) => a - b).map((i) => people[i]);
}

function drawFigures(host: HTMLElement, people: readonly FigureState[], without: number): void {
  const shown = shownFigures(people);
  const figures = shown.map((state) => {
    const el = document.createElement("i");
    el.dataset.state = state === "error" ? "idle" : state;
    return el;
  });
  const rest = people.length - shown.length;
  const more = span("voxel-label-more");
  more.textContent = [rest > 0 ? `y ${rest} más` : "", without > 0 ? `${without} sin lugar` : ""].filter(Boolean).join(" · ");
  host.replaceChildren(...figures, ...(more.textContent ? [more] : []));
  host.hidden = people.length === 0;
}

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
        const mark = span("voxel-label-mark"), name = span("voxel-label-name"), title = span("voxel-label-title"), meta = span("voxel-label-meta");
        const people = span("voxel-label-people");
        mark.setAttribute("aria-hidden", "true");
        people.setAttribute("aria-hidden", "true");
        name.append(title, " ", people);
        root.append(mark, name, meta);
        overlay.append(root);
        entry = { root, title, meta, mark, people, figures: "-", label: "", line: null, sizes: null };
        entries.set(id, entry);
      }
      const { root, title, meta, mark } = entry;
      const figures = [text.without, ...text.people].join(" "), label = labelText(text);
      if (title.textContent === text.title && meta.textContent === text.meta && root.dataset.mark === text.mark && entry.figures === figures && entry.label === label) return false;
      if (entry.figures !== figures) {
        const before = entry.figures.split(" ");
        if (before.length !== text.people.length + 1 || before[0] !== String(text.without)) entry.sizes = null;
        entry.figures = figures;
        drawFigures(entry.people, text.people, text.without);
      }
      if (title.textContent !== text.title || meta.textContent !== text.meta) entry.sizes = null;
      title.textContent = text.title;
      meta.textContent = text.meta;
      mark.textContent = statusSymbol[text.mark];
      root.dataset.mark = text.mark;
      entry.label = label;
      root.setAttribute("aria-label", label);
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
    /** Gives every sign its place; `draw` shows them. `order` has the islands that may have one, the most important first; the rest hide. */
    place(input: Omit<SignsInput, "signs" | "previous"> & { order: readonly SignOrder[] }): void {
      const known = input.order.filter(({ id }) => entries.has(id));
      this.measure(known.map(({ id }) => id));
      const signs: Sign[] = known.map((sign) => ({ ...sign, sizes: entries.get(sign.id)!.sizes! }));
      const result = placeSigns({ ...input, signs, previous: { signs: placed, hidden: noRoom } });
      placed = result.signs;
      noRoom = result.hidden;
    },
    /**
     * Draws the signs where they were placed. `opened` is the one under the pointer: it says everything, over whatever it has around but
     * the `panels`, that here are also the notices of the edges (ADR 0066).
     */
    draw({ opened, panels, width, height }: { opened: string | null; panels: readonly Rect[] } & Size): void {
      const drawn = new Map<string, { level: string; box: Rect; line: Line | null }>(placed);
      open = null;
      const at = opened === null ? undefined : placed.get(opened);
      if (at && at.level !== "full") {
        const box = expandBox(at.box, entries.get(opened!)!.sizes!.full, panels, [...placed].filter(([id]) => id !== opened).map(([, p]) => p.box), { width, height });
        if (box) {
          open = opened;
          drawn.set(open!, { level: "full", box, line: null });
          for (const [id, p] of placed) if (id !== open && overlaps(p.box, box)) drawn.delete(id);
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
    /** The same with the one of the open sign too: the notices stay away from it whatever the pointer does. */
    places: (): Rect[] => [...placed.values()].map(({ box }) => box),
    /** What is on screen: the level and the place of each sign, and the ones in sight without room. */
    stats: () => ({ placed, noRoom, open }),
  };
}

/** What the tag of a person says. */
export interface TagText { id: string; name: string; detail: string; mark: Mark; group: number; person: Rect; now: Rect }

/** The names of the persons of the island in focus (ADR 0041), placed after the signs. */
export function createTags(overlay: HTMLElement) {
  interface TagEntry { root: HTMLElement; name: HTMLElement; detail: HTMLElement; mark: HTMLElement; line: HTMLElement | null; size: Size | null }
  const entries = new Map<string, TagEntry>();
  let placed = new Map<string, TagPlacement>();

  function drop(id: string): void {
    const entry = entries.get(id);
    entry?.root.remove();
    entry?.line?.remove();
    entries.delete(id);
    placed.delete(id);
  }

  return {
    /** Draws the tags of `texts`, the most important first; every other one goes away. */
    place(texts: readonly TagText[], room: Omit<TagsInput, "tags" | "previous">): void {
      const ids = new Set(texts.map(({ id }) => id));
      for (const id of [...entries.keys()]) if (!ids.has(id)) drop(id);
      for (const { id, name, detail, mark } of texts) {
        let entry = entries.get(id);
        if (!entry) {
          const root = document.createElement("div");
          root.className = "voxel-tag";
          root.style.visibility = "hidden";
          entry = { root, name: span("voxel-tag-name"), detail: span("voxel-tag-detail"), mark: span("voxel-label-mark"), line: null, size: null };
          entry.mark.setAttribute("aria-hidden", "true");
          root.append(entry.mark, entry.name, entry.detail);
          overlay.append(root);
          entries.set(id, entry);
        }
        if (entry.name.textContent !== name || entry.detail.textContent !== detail || entry.root.dataset.mark !== mark) entry.size = null;
        entry.name.textContent = name;
        entry.detail.textContent = detail;
        entry.mark.textContent = statusSymbol[mark];
        entry.root.dataset.mark = mark;
      }
      for (const entry of entries.values()) entry.size ??= { width: entry.root.offsetWidth, height: entry.root.offsetHeight };
      placed = placeTags({ ...room, previous: placed, tags: texts.map(({ id, person, now, group }) => ({ id, person, now, group, size: entries.get(id)!.size! })) });
      for (const [id, entry] of entries) {
        const p = placed.get(id);
        entry.line = drawLine(overlay, entry.line, p?.line ?? null);
        entry.root.style.visibility = p ? "" : "hidden";
        if (p) Object.assign(entry.root.style, { left: `${p.box.left}px`, top: `${p.box.top}px` });
      }
    },
    clear(): void {
      for (const id of [...entries.keys()]) drop(id);
    },
    forgetSizes(): void {
      for (const entry of entries.values()) entry.size = null;
    },
    /** The person whose tag is under a point of the canvas. */
    at(x: number, y: number): string | null {
      for (const [id, { box }] of placed) if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return id;
      return null;
    },
    stats: () => [...placed].map(([id, { box, slot, line }]) => ({ id, box, slot, line })),
  };
}
