// v3 (ADR 0018): the small DOM vocabulary of the dense console look. Only builders: the look is in styles.css.

import { icon, type IconName } from "./icons";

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

export interface CardOptions {
  title: string;
  icon: IconName;
  meta?: string | HTMLElement;
}

/** Draws the shared header and returns the body for the caller's own content. */
export function card(host: HTMLElement, options: CardOptions): HTMLElement {
  const header = el("header", "card__head");
  const title = el("h2", "card__title");
  if (host.id) {
    title.id = host.id + "-title";
    host.setAttribute("aria-labelledby", title.id);
  }
  title.append(icon(options.icon), el("span", undefined, options.title));
  header.append(title);
  if (options.meta !== undefined) {
    const meta = el("div", "card__meta");
    meta.append(options.meta);
    header.append(meta);
  }
  const body = el("div", "card__body");
  host.classList.add("card", "dash-card");
  host.replaceChildren(header, body);
  return body;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function ring(percent: number | null, text: string, aria: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.classList.add("gauge-ring");
  svg.setAttribute("viewBox", "0 0 72 72");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", aria);

  const circle = (className: string): SVGCircleElement => {
    const element = document.createElementNS(SVG_NS, "circle");
    element.setAttribute("cx", "36");
    element.setAttribute("cy", "36");
    element.setAttribute("r", "30");
    element.classList.add(className);
    return element;
  };
  svg.append(circle("gauge-ring__track"));
  if (percent !== null && Number.isFinite(percent) && percent > 0) {
    const value = circle("gauge-ring__value");
    value.setAttribute("pathLength", "100");
    value.setAttribute("stroke-dasharray", String(Math.min(100, percent)) + " 100");
    value.setAttribute("transform", "rotate(-90 36 36)");
    svg.append(value);
  }

  const label = document.createElementNS(SVG_NS, "text");
  label.classList.add("gauge-ring__label", "num");
  label.setAttribute("x", "36");
  label.setAttribute("y", "36");
  label.setAttribute("text-anchor", "middle");
  label.setAttribute("dominant-baseline", "central");
  if (percent === null) {
    label.classList.add("gauge-ring__label--empty");
    label.style.whiteSpace = "pre";
    const words = text.split(" ");
    const middle = Math.ceil(words.length / 2);
    const lines = [words.slice(0, middle).join(" "), words.slice(middle).join(" ")].filter(Boolean);
    for (const [i, line] of lines.entries()) {
      const tspan = document.createElementNS(SVG_NS, "tspan");
      tspan.setAttribute("x", "36");
      tspan.setAttribute("y", String(36 + (i - (lines.length - 1) / 2) * 10));
      tspan.textContent = line;
      // Absolute positions wrap visually; a separator keeps the underlying words distinct.
      if (i > 0) label.append(" ");
      label.append(tspan);
    }
  } else {
    label.textContent = text;
  }
  svg.append(label);
  return svg;
}
