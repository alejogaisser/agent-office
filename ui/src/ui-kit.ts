// v3 (ADR 0018): the small DOM vocabulary of the dense console look. Only builders: the look is in styles.css.

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export interface Mod {
  root: HTMLElement;
  title: HTMLElement;
  meta: HTMLElement;
  body: HTMLElement;
}

export interface ModOptions {
  /** Id of the heading, so the module can be labelled by it. */
  id?: string;
  meta?: string;
  level?: 2 | 3;
  /** Question or permission: the header takes the accent. */
  alert?: boolean;
}

/** A module: a 1px bordered header row (title left, metadata right) over a body. */
export function mod(title: string, o: ModOptions = {}): Mod {
  const root = el("section", "mod" + (o.alert ? " mod--alert" : ""));
  const head = el("header", "mod__head");
  const heading = el(o.level === 3 ? "h3" : "h2", "mod__title", title);
  if (o.id) {
    heading.id = o.id;
    root.setAttribute("aria-labelledby", o.id);
  }
  const meta = el("span", "mod__meta", o.meta ?? "");
  head.append(heading, meta);
  const body = el("div", "mod__body");
  root.append(head, body);
  return { root, title: heading, meta, body };
}

export interface SegBarOptions {
  cells: number;
  filled: number;
  /** Index of the cell that carries the threshold notch. */
  marker?: number | null;
  tone: "neutral" | "accent";
  /** A value with a range: the bar is a `meter`. Otherwise it is an `img`. */
  meter?: { now: number; max: number; text: string };
  label: string;
}

/** A row of square cells, `filled` of them on. */
export function segBar(o: SegBarOptions): HTMLElement {
  const root = el("div", "seg");
  const filled = Math.max(0, Math.min(o.cells, Math.round(o.filled)));
  root.dataset.filled = String(filled);
  root.dataset.tone = o.tone;
  if (o.meter) {
    root.setAttribute("role", "meter");
    root.setAttribute("aria-valuemin", "0");
    root.setAttribute("aria-valuemax", String(o.meter.max));
    root.setAttribute("aria-valuenow", String(o.meter.now));
    root.setAttribute("aria-valuetext", o.meter.text);
  } else {
    root.setAttribute("role", "img");
  }
  root.setAttribute("aria-label", o.label);
  for (let i = 0; i < o.cells; i++) {
    const cell = el("span", "seg__cell");
    cell.dataset.on = i < filled ? "1" : "0";
    if (o.marker === i) cell.dataset.marker = "1";
    root.append(cell);
  }
  return root;
}

export type BlockState = "work" | "idle" | "empty";

/** One square per agent: working (accent), present (grey) or an empty slot. */
export function blockRow(states: BlockState[], label: string): HTMLElement {
  const root = el("span", "blocks");
  root.setAttribute("role", "img");
  root.setAttribute("aria-label", label);
  for (const s of states) {
    const b = el("span", "blocks__cell");
    b.dataset.state = s;
    root.append(b);
  }
  return root;
}

/** A thin bar whose inner width is `fraction` (0..1) of the track. */
export function miniBar(fraction: number, label: string): HTMLElement {
  const root = el("span", "minibar");
  root.setAttribute("role", "img");
  root.setAttribute("aria-label", label);
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const inner = el("span", "minibar__fill");
  inner.style.width = `${+(clamped * 100).toFixed(1)}%`;
  root.append(inner);
  return root;
}

/** A large numeral with a small label. */
export function bigNum(value: string, label: string, tone: "neutral" | "accent" = "neutral"): HTMLElement {
  const root = el("span", "bignum");
  root.dataset.tone = tone;
  root.append(el("span", "bignum__v", value), el("span", "bignum__l", label));
  return root;
}
