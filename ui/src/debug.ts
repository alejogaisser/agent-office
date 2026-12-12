import { clearFrameTiming, fit, frameTiming, isHidden, renderInfo, stats } from "./scene/renderer";
import { lighting } from "./scene/lighting";
import type { OfficeScene } from "./scene/office";
import type { Store } from "./store";

let lastDeltaAt = 0;
let lastDeltaSize = 0;

export function noteDelta(size: number): void {
  lastDeltaAt = Date.now();
  lastDeltaSize = size;
}

/** F3 overlay: frames, deltas, sessions, agents, floor, room lights, walkers, draw calls, geometries, fibers, fit. F4: scene only. */
export function initDebug(el: HTMLElement, store: Store, office: OfficeScene): void {
  let timer: number | null = null;
  const draw = (): void => {
    let agents = 0;
    for (const s of store.sessions.values()) agents += s.agents.length;
    const last = lastDeltaAt ? new Date(lastDeltaAt).toISOString().slice(11, 23) : "-";
    const d = office.debug();
    const r = renderInfo();
    const moving = frameTiming(true);
    const idle = frameTiming(false);
    const dpr = window.devicePixelRatio || 1;
    const rect = document.getElementById("scene")?.getBoundingClientRect(); // v3: the crop for screenshots, in screen pixels
    const stage = rect
      ? `${Math.round(rect.left * dpr)},${Math.round(rect.top * dpr)} ${Math.round(rect.width * dpr)}x${Math.round(rect.height * dpr)} @${dpr}`
      : "-";
    el.textContent = [
      `frames ${stats.frames}`,
      `hora ${lighting.time} (${lighting.source})`,
      `fps ${moving.fps.toFixed(1)} · reposo ${idle.fps.toFixed(1)}`,
      `frameMs p95 ${moving.p95.toFixed(1)} · ${moving.samples} muestras`,
      `slowFrames ${moving.slow} (${(moving.samples ? 100 * moving.slow / moving.samples : 0).toFixed(1)}%)`,
      `last delta ${last} (${lastDeltaSize})`,
      `sessions ${store.sessions.size}`,
      `agents ${agents}`,
      `floor ${d.floor}`,
      `cells ${d.cells}`,
      `edges ${d.edges}`,
      `fibers links=${d.fibers.links} particles=${d.fibers.particles} bursts=${d.fibers.bursts}`,
      `build ${d.buildMs.toFixed(1)} ms`,
      ...(d.decor ? [
        `decor rugs=${d.decor.rugs} doors=${d.decor.doors} windows=${d.decor.windows}`,
        `  ceiling=${d.decor.ceiling} teamSign=${d.decor.teamSign} common=${d.decor.common}`,
        `  roleRooms=${d.decor.roleRooms} themed=${d.decor.themed} desks=${d.decor.equippedDesks}`,
      ] : ["decor -"]),
      `lit ${d.lit} dim ${d.dim} dark ${d.dark}`,
      `walkers ${d.walkers}`,
      `calls ${r.calls}`,
      `geometries ${r.geometries}`,
      `fit ${fit.ok ? "ok" : "BAD"} (${Math.round(fit.fill * 100)}%)`,
      `stage ${stage}`,
    ].join("\n");
  };
  window.addEventListener("keydown", (e) => {
    if (e.key === "F4" && !e.altKey) {
      // v3: F4 hides every DOM overlay over the canvas (for screenshots); it never asks for a render.
      e.preventDefault();
      el.parentElement?.classList.toggle("scene-only");
      return;
    }
    if (e.key !== "F3") return;
    e.preventDefault();
    if (e.shiftKey) {
      clearFrameTiming();
      if (!el.hidden) draw();
      return;
    }
    el.hidden = !el.hidden;
    if (!el.hidden) {
      draw();
      // refresh the text only (no 3D render) while the overlay is open and visible
      timer = window.setInterval(() => {
        if (!isHidden()) draw();
      }, 500);
    } else if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  });
}
