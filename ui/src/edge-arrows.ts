// N7: the arrows at the left and right edges of the window, one per session. DOM only, built with `el()` and
// `textContent` (no HTML strings). The blink is CSS (styles.css), so it never asks the scene for a frame.
import type { EdgeArrow, EdgeModel } from "./session-edges";
import { el } from "./ui-kit";

const MARKS: Record<string, string> = { working: "\u25CF", permission: "!", question: "?", paused: "\u25CB", unknown: "", idle: "" };

export interface Edges {
  render(m: EdgeModel, go: (id: string) => void): void;
}

function button(fid: string, go: (id: string) => void, id: string): HTMLButtonElement {
  const b = el("button", "voxel-edge");
  b.type = "button";
  b.dataset.fid = fid;
  b.addEventListener("click", () => go(id));
  return b;
}

function arrowButton(a: EdgeArrow, go: (id: string) => void): HTMLButtonElement {
  const b = button(`voxel-edge:${a.sessionId}`, go, a.sessionId);
  b.dataset.side = a.side;
  b.dataset.state = a.state;
  b.dataset.blink = String(a.blink);
  b.title = a.detail ? `${a.title} \u00B7 ${a.detail}` : a.title;
  b.setAttribute("aria-label", `${a.aria} \u00B7 ${a.toolLabel}`);
  const body = el("span", "voxel-edge__body");
  body.append(el("span", "voxel-edge__title", a.title));
  const state = el("span", "voxel-edge__state");
  state.append(el("span", "voxel-edge__mark", MARKS[a.state] ?? ""), el("span", undefined, a.stateText));
  const tool = el("span", "voxel-edge__tool", a.toolLabel); // N8B-B2: in the state line, a third one does not fit at 900x600
  // a name of several words («Herramienta sin identificar») breaks into lines inside the arrow
  if (a.toolLabel.includes(" ")) tool.style.whiteSpace = "normal";
  state.append(tool);
  body.append(state);
  b.append(el("span", "voxel-edge__chev"), body);
  return b;
}

function moreButton(side: "left" | "right", count: number, id: string, blink: boolean, go: (id: string) => void): HTMLButtonElement {
  const b = button(`voxel-edge-more:${side}`, go, id);
  b.classList.add("voxel-edge--more");
  b.dataset.side = side;
  b.dataset.state = blink ? "permission" : "more";
  b.dataset.blink = String(blink);
  const label = `${count} sesiones m\u00E1s a la ${side === "left" ? "izquierda" : "derecha"}${blink ? ", una pide permiso" : ""}`;
  b.title = label;
  b.setAttribute("aria-label", `Ir a la siguiente: ${label}`);
  b.append(el("span", "voxel-edge__plus", `+${count}`));
  return b;
}

/** The longest pause between the two clicks of a double click (the Windows default). */
const DOUBLE_CLICK_MS = 500;

export function createEdges(root: HTMLElement): Edges {
  const navs = {
    left: el("nav", "voxel-edges voxel-edges--left"),
    right: el("nav", "voxel-edges voxel-edges--right"),
  };
  navs.left.setAttribute("aria-label", "Sesiones a la izquierda");
  navs.right.setAttribute("aria-label", "Sesiones a la derecha");
  for (const nav of [navs.left, navs.right]) nav.hidden = true;
  root.append(navs.left, navs.right);
  // A click on an island opens its card and moves the left arrows, maybe under the pointer: the second click of a double
  // click must still reach the scene.
  let held = 0;
  document.addEventListener("pointerdown", (event) => {
    if (!(event.target instanceof HTMLCanvasElement)) return;
    root.dataset.held = "true";
    window.clearTimeout(held);
    held = window.setTimeout(() => { delete root.dataset.held; }, DOUBLE_CLICK_MS);
  }, { capture: true, passive: true });
  let sig = "";
  return {
    render(m, go) {
      const next = JSON.stringify(m);
      if (next === sig) return;
      sig = next;
      const active = document.activeElement as HTMLElement | null;
      const fid = active && root.contains(active) ? (active.dataset.fid ?? null) : null;
      for (const side of ["left", "right"] as const) {
        const nav = navs[side];
        const arrows = side === "left" ? m.left : m.right;
        const more = side === "left" ? m.moreLeft : m.moreRight;
        const moreId = side === "left" ? m.moreLeftId : m.moreRightId;
        const moreBlink = side === "left" ? m.moreBlinkLeft : m.moreBlinkRight;
        const items = m.visible ? arrows.map((a) => arrowButton(a, go)) : [];
        if (m.visible && more > 0 && moreId) items.push(moreButton(side, more, moreId, moreBlink, go));
        nav.replaceChildren(...items);
        nav.hidden = items.length === 0;
      }
      if (fid) root.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`)?.focus({ preventScroll: true });
    },
  };
}
