import type { Store } from "./store";
// graphics: occupancy matches the people represented in the scene.
import { floorHasAgents } from "./scene/floor-occupancy";
import type { Catalog } from "./types";
import { WORKING } from "./types";
import { REASON_LABEL, timeEl } from "./waits";
import { appendStaleToggle, STALE_TOGGLE_ID, staleRowTitle } from "./stale";
import { bindFullSessionName, sessionNames } from "./session-name";
import { blockRow, type BlockState } from "./ui-kit"; // v3: stage rows.

const MAX_BLOCKS = 8;

export interface SidebarHandlers {
  onBuilding: (id: string) => void;
  onFloor: (team: string) => void;
  onToggleStale?: () => void;
}

const ARROW_MS = 3000;
type Dir = "up" | "down";
const arrows = new Map<string, { dir: Dir; at: number }>();

/** Shows an arrow on a floor row for 3 s (a finite CSS animation, then it is removed). */
export function flashArrow(sessionId: string, team: string, dir: Dir, rerender: () => void): void {
  const key = `${sessionId}:${team}`;
  const at = performance.now();
  arrows.set(key, { dir, at });
  window.setTimeout(() => {
    if (arrows.get(key)?.at === at) {
      arrows.delete(key);
      rerender();
    }
  }, ARROW_MS + 50);
}

/** Buildings newest first; the selected building expands into floor rows 5..1. */
export function renderSidebar(el: HTMLElement, store: Store, catalog: Catalog | null, h: SidebarHandlers): void {
  const active = document.activeElement as HTMLElement | null;
  const focused = active && el.contains(active) ? { id: active.dataset.id, team: active.dataset.team } : null;
  const scrollTop = el.scrollTop;
  el.replaceChildren();
  const head = document.createElement("div");
  head.className = "elev-head";
  const titleText = document.createElement("strong");
  titleText.textContent = "Oficina";
  const titleHint = document.createElement("span");
  titleHint.textContent = "Sesiones de Claude";
  const listed = store.listed();
  const titleCount = document.createElement("span");
  titleCount.className = "elev-count";
  titleCount.textContent = String(listed.length);
  head.append(titleText, titleHint, titleCount);
  el.appendChild(head);
  const names = sessionNames(listed);
  for (const s of listed) {
    const name = names.get(s.id)!;
    const selected = s.id === store.selectedId;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "building" + (selected ? " selected" : "");
    row.dataset.id = s.id;
    row.setAttribute("aria-pressed", String(selected));
    // v3: a status square; the state is also in the text below (never color alone).
    const dot = document.createElement("span");
    dot.className = "sq";
    dot.dataset.state = s.status === "closed" ? "closed" : s.wait && s.wait.reason !== "finished" ? "alert" : s.status;
    dot.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.className = "floor-text";
    const title = document.createElement("span");
    title.className = "floor-title";
    title.textContent = name.title;
    const proj = document.createElement("span");
    proj.className = "floor-project";
    proj.textContent = name.detail;
    const status = document.createElement("span");
    status.className = "floor-status";
    if (s.wait && s.status !== "closed") {
      status.append("te espera ", timeEl(s.wait.since), ` · ${REASON_LABEL[s.wait.reason]}`);
    } else {
      status.textContent = s.status === "working" ? "trabajando" : s.status === "closed" ? "cerrada" : "inactiva";
    }
    if (s.stale) {
      status.append(" · vieja");
      row.classList.add("stale");
      row.title = staleRowTitle(s, store.staleAfterMinutes);
    }
    text.append(title);
    if (name.detail) text.append(proj);
    text.append(status);
    row.append(dot, text);
    bindFullSessionName(row, title, name);
    row.addEventListener("click", () => h.onBuilding(s.id));
    el.appendChild(row);
    if (!selected || !catalog) continue;

    const floors = document.createElement("div");
    floors.className = "floors";
    for (const t of [...catalog.teams].sort((a, b) => b.floor - a.floor)) {
      const occupied = floorHasAgents(s, t); // graphics: finished tallies do not occupy the floor.
      const present = s.agents.filter((a) => a.id !== "main" && a.activity !== "done" && a.role.team === t.key);
      const working = present.filter((a) => WORKING.has(a.activity)).length;
      const fr = document.createElement("button");
      fr.type = "button";
      fr.className = "floor" + (t.key === store.selectedFloor ? " selected" : "") + (occupied ? "" : " dim");
      fr.dataset.team = t.key;
      fr.dataset.id = s.id;
      const num = document.createElement("span");
      num.className = "floor-num";
      num.textContent = String(t.floor);
      const label = document.createElement("span");
      label.className = "floor-title";
      label.textContent = t.label;
      // graphics: keep the empty state readable even on narrow floor rows.
      const floorText = document.createElement("span");
      floorText.className = "floor-text";
      floorText.append(label);
      if (!occupied) {
        const status = document.createElement("span");
        status.className = "floor-status";
        status.textContent = "Sin agentes";
        floorText.append(status);
      }
      const count = document.createElement("span");
      count.className = "floor-count";
      count.textContent = `${working}/${present.length}`;
      count.title = "working agents";
      const cells = Math.min(present.length, MAX_BLOCKS);
      const states: BlockState[] = Array.from({ length: cells }, (_, i) => (i < working ? "work" : "idle"));
      const blocks = blockRow(states, `${t.label}: ${working} trabajando de ${present.length}`);
      const arrow = document.createElement("span");
      arrow.className = "arrow";
      const a = arrows.get(`${s.id}:${t.key}`);
      if (a) {
        const elapsed = performance.now() - a.at;
        if (elapsed < ARROW_MS) {
          arrow.classList.add(a.dir);
          arrow.textContent = a.dir === "down" ? "↓" : "↑";
          arrow.style.animationDelay = `-${Math.round(elapsed)}ms`;
        }
      }
      fr.append(num, floorText, blocks, count, arrow);
      fr.addEventListener("click", () => h.onFloor(t.key));
      floors.appendChild(fr);
    }
    el.appendChild(floors);
  }
  appendStaleToggle(el, store, h.onToggleStale, focused?.id === STALE_TOGGLE_ID);
  el.scrollTop = scrollTop;
  if (focused?.id) {
    const sel = focused.team
      ? `.floor[data-id="${CSS.escape(focused.id)}"][data-team="${CSS.escape(focused.team)}"]`
      : `.building[data-id="${CSS.escape(focused.id)}"]`;
    el.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
  }
}
