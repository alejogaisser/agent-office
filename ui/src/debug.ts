import { clearFrameTiming, fit, frameTiming, isHidden, renderInfo, stats } from "./scene/renderer";
import { lighting } from "./scene/lighting";
import { voxelDiagnostics } from "./scene";
import type { OfficeScene } from "./scene/office";
import type { Store } from "./store";
import type { SessionView, TaskListView } from "./types";
import { elapsed, hhmm } from "./view-models";
import type { WorldApi } from "./world-api";

function taskLine(tasks: TaskListView | null | undefined): string {
  if (!tasks) return "sel tasks -";
  const id = tasks.items.find((item) => item.status === "in_progress")?.id.replace(/[\r\n\u2028\u2029]/g, " ") ?? "-";
  return `sel tasks ${tasks.completed}/${tasks.total} ${tasks.percent}% src=${tasks.source} in=${id} partial=${tasks.partial ? "yes" : "no"}`;
}

function startLine(startedAt: number | undefined): string {
  if (startedAt === undefined || !Number.isFinite(new Date(startedAt).getTime())) return "sel inicio -";
  return `sel inicio ${hhmm(startedAt)} · transcurrido ${elapsed(Date.now() - startedAt)}`;
}

function tokenLine(session: SessionView | null): string {
  if (session?.countedTenths === undefined) return "sel tokens -";
  const total = session.countedTenths;
  const agents = session.agents.filter((agent) => agent.countedTenths !== undefined);
  agents.sort((a, b) => (b.countedTenths ?? 0) - (a.countedTenths ?? 0));
  const shares = agents.slice(0, 3).map(({ role, countedTenths = 0 }) => {
    const percent = total > 0 ? countedTenths / total * 100 : 0;
    return `${role.label} ${percent.toFixed(1)}%`;
  });
  return [`sel tokens ${(total / 10_000).toFixed(1)} k`, ...shares].join(" · ");
}

const REGIONS = ["dash", "topnav", "wf-active", "wf-agents", "wf-flow", "stage", "decisions", "trace", "progress", "resources", "summary"] as const;

function layoutLine(): string {
  const dash = document.getElementById("dash");
  const html = document.documentElement;
  const width = html.clientWidth;
  const height = html.clientHeight;
  const columns = dash && !dash.hidden
    ? getComputedStyle(dash).gridTemplateColumns.trim().split(/\s+/).length
    : window.matchMedia("(max-width: 999px)").matches ? 1 : 3;
  const scroll = html.scrollHeight > height || !!dash && dash.scrollHeight > dash.clientHeight;
  const hscroll = html.scrollWidth > width || !!dash && dash.scrollWidth > dash.clientWidth;
  const found = REGIONS.filter((id) => id !== "dash" && document.getElementById(id)).length;
  return "layout " + width + "x" + height + " cols=" + columns + " scroll=" + (scroll ? "yes" : "no")
    + " hscroll=" + (hscroll ? "yes" : "no") + " regions=" + found + "/10";
}

let lastDeltaAt = 0;
let lastDeltaSize = 0;

export function noteDelta(size: number): void {
  lastDeltaAt = Date.now();
  lastDeltaSize = size;
}

function initVoxelDebug(el: HTMLElement, world: WorldApi): void {
  let timer: number | undefined;
  const draw = (): void => {
    if (document.hidden) return;
    const d = world.debug();
    const extra = voxelDiagnostics(world);
    el.textContent = [
      `voxels ${d.voxels} islands ${d.islands}`,
      `calls ${d.calls} · buildMs ${d.buildMs.toFixed(1)} · frames ${d.frames}`,
      `packets ${d.packets} · pulses ${d.pulses} · expansions ${d.expansions}`,
      d.fit.startsWith("fit ") ? d.fit : `fit ${d.fit}`,
      `labels overlap=${extra?.overlap ?? 0}`,
      `accentPct ${extra?.accentPct.toFixed(2) ?? "0.00"}`,
      ...((extra?.recipes ?? []).map((r) => `${r.agentId} recipeId=${r.recipeId} height=${r.height}`)),
    ].join("\n");
  };
  window.addEventListener("keydown", (event) => {
    if (event.key !== "F3" || event.altKey || event.repeat) return;
    event.preventDefault();
    el.hidden = !el.hidden;
    if (el.hidden) {
      window.clearInterval(timer);
      timer = undefined;
    } else {
      draw();
      timer = window.setInterval(draw, 400);
    }
  });
}

export function initDebug(el: HTMLElement, store: Store, office: OfficeScene | WorldApi): void {
  if ("setWorld" in office) {
    initVoxelDebug(el, office);
    return;
  }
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
    const selected = store.selected();
    el.textContent = [
      `frames ${stats.frames}`,
      layoutLine(),
      `stage ${stage}`,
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
      taskLine(selected?.tasks),
      startLine(selected?.startedAt),
      tokenLine(selected),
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
