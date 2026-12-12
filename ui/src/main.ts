import "./theme"; // v3: the design tokens become CSS custom properties first, before anything draws.
// codex: consumption summary starts independently of the office snapshot.
import { getQuota, onQuota, onQuotaClick } from "./ipc";
import type { QuotaUpdate } from "./types";
import { usagePanel } from "./usage-panel";
import "./styles.css";
// graphics: local test clock
import { getGraphicsTestHour } from "./ipc";
import { setTestHour } from "./scene/lighting";
import {
  focusClaude,
  getAmbientFps,
  getCatalog,
  getFinishedMaxMinutes,
  getStaleAfterMinutes,
  getSnapshot,
  getUsageStatus,
  onDelta,
  onMinimized,
  onNotifyClick,
  setVisible,
  syncWindowState,
  usageMark,
} from "./ipc";
import { Store } from "./store";
import { el } from "./ui-kit";
import { flashArrow, renderSidebar } from "./sidebar";
import { initTooltip } from "./tooltip";
import { initDebug, noteDelta } from "./debug";
import {
  initRenderer,
  isHidden,
  onCameraChange,
  requestRender,
  resetZoom,
  rotate,
  setAmbient,
  setMinimized,
} from "./scene/renderer";
import { OfficeScene } from "./scene/office";
import { Panel } from "./panel";
import { TimelineTab } from "./timeline";
import { OptionsTab } from "./options";
import { FlowPanel } from "./flow-panel";
import { Dashboard, type ViewKey } from "./dashboard"; // S21: the cards and the views
import { ControlUi } from "./control"; // S13
import { syncWaitClock } from "./waits";
import { sessionNames } from "./session-name"; // codex: use display names in the session rankings.
import type { Catalog, Delta, Handoff } from "./types";
import { TopNav } from "./topbar"; // S21: top navigation

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const store = new Store();
const sidebar = $("sidebar");
const stage = $("stage");
const canvas = $<HTMLCanvasElement>("scene");
const overlay = $("overlay");
const empty = $("empty");
/** S21: switches the view; the scene only runs (and only gets frames) on Centro de control. */
function setView(v: ViewKey): void {
  dashboard.setView(v);
  updateAmbient();
  if (dashboard.sceneVisible()) requestRender(); // the stage has its size back: draw once
  refreshTopBar();
}
const topbar = new TopNav($("topnav"), {
  onView: setView,
  onBell: () => {
    setView("control");
    panel.focusFirst();
  },
  onControl: () => setView("opciones"),
});

// S13: the control's state. It redraws the panel (footer, cards, Opciones) when it changes.
const control = new ControlUi(() => {
  panel.invalidate();
  syncWaitClock(panel.cards().length > 0 && !isHidden()); // S14: a hold arrives without a core delta
  refreshTopBar();
  dashboard.render(); // Opciones shows the control's state
});
let ambientFps = 24; // graphics: fallback if the render setting is unavailable
let catalog: Catalog | null = null;
let catalogFailed = false;
const panel = new Panel($("decisions"), store, {
  onSelect: (id) => {
    void usageMark("card", id);
    selectBuilding(id);
    panel.render();
  },
  onGoClaude: async (id) => {
    void usageMark("goto-claude", id);
    const r = await focusClaude().catch(() => "refused" as const);
    if (r !== "focused") panel.showBanner(id, r);
  },
  onTimeline: (id) => {
    void usageMark("card", id);
    selectBuilding(id);
    setView("trazabilidad");
  },
  onOptions: () => {
    void usageMark("tab", null, "opciones");
    setView("opciones");
  },
  onShowControl: () => setView("control"),
}, control);
control.onNote = (text) => panel.note(text);
let usageOn = false;
// The timeline feeds the trace card and the Trazabilidad view; the flow, the Agentes view; Opciones, its own view.
const timeline = new TimelineTab(store, () => dashboard.render(), () => usageOn);
const flowPanel = new FlowPanel(() => dashboard.render());
// S8: «Opciones», read-only.
const options = new OptionsTab(() => dashboard.render(), control);
const dashboard = new Dashboard(
  { store, timeline, flow: flowPanel, options, catalog: () => catalog, sidebar },
  {
    onSession: (id) => selectBuilding(id),
    onTraceAll: () => setView("trazabilidad"),
    onConsumo: () => setView("consumo"),
  },
);
const office = new OfficeScene(overlay, $("sign"), (id) => {
  void usageMark("marker", id);
  panel.focusWait(id);
});

refreshTopBar();
initRenderer(canvas, stage, (now) => office.frame(now, stage.clientWidth, stage.clientHeight));
onCameraChange(() => office.repositionLabels(stage.clientWidth, stage.clientHeight));
initTooltip({
  canvas,
  el: $("tooltip"),
  pickables: () => office.pickables(),
  agentFor: (id) => (store.selectedId ? store.agent(store.selectedId, id) : undefined),
});
initDebug($("debug"), store, office);
$("rot-left").addEventListener("click", () => rotate(-1));
$("rot-right").addEventListener("click", () => rotate(1));
$("fit").addEventListener("click", () => resetZoom());

function updateAmbient(): void {
  // graphics: the visible office has ambient motion even when nobody is working.
  setAmbient(ambientFps, !isHidden() && office.floorKey !== null && dashboard.sceneVisible());
}

function updateEmpty(): void {
  const none = !catalogFailed && !store.error && store.sessions.size === 0;
  const msg = catalogFailed ? "catalog unavailable" : (store.error ?? "");
  if (none) {
    // S21: Spanish empty state, a title and one line.
    empty.replaceChildren(el("p", "empty__title", "No hay sesiones abiertas"), el("p", "empty__hint", "Abrí Claude Code en un proyecto y aparece acá."));
  } else {
    empty.textContent = msg;
  }
  empty.hidden = !none && msg === "";
}

function drawSidebar(): void {
  renderSidebar(sidebar, store, catalog, {
    onBuilding: selectBuilding,
    onFloor: selectFloor,
    onToggleStale: () => {
      store.showStale = !store.showStale;
      drawSidebar();
      refreshTopBar(); // The session list and hidden waits both depend on showStale.
      dashboard.render(); // the switcher lists the same sessions
    },
  });
}

/** S21: the tab count (sessions listed), the bell and the control chip. */
function refreshTopBar(): void {
  topbar.update({
    view: dashboard.current(),
    sessions: store.listed().length,
    waiting: panel.cards().length,
    control: control.status?.state ?? "off",
  });
}

function refreshWaits(): void {
  panel.render();
  refreshTopBar();
  dashboard.render();
  syncWaitClock(panel.cards().length > 0 && !isHidden());
  control.scheduleCheck(panel.cards()); // S13
}

function buildScene(): void {
  office.buildFloor(catalogFailed ? null : store.selected(), store.selectedFloor);
}

function selectBuilding(id: string): void {
  if (store.selectedId === id && office.sessionId === id) return;
  store.selectBuilding(id);
  refreshWaits();
  drawSidebar();
  buildScene();
  updateAmbient();
}

function selectFloor(team: string): void {
  if (store.selectedFloor === team && office.floorKey === team) return;
  store.selectFloor(team);
  refreshWaits();
  drawSidebar();
  buildScene();
  updateAmbient();
}

function rebuildAll(): void {
  refreshWaits();
  drawSidebar();
  buildScene();
  updateEmpty();
  updateAmbient();
  requestRender();
}

/** Floor rows show a down or up arrow for 3 s when a handoff crosses floors. */
function flashHandoffs(sid: string, handoffs: Handoff[]): void {
  const floorOf = (team: string): number => catalog?.teams.find((t) => t.key === team)?.floor ?? 0;
  for (const h of handoffs) {
    if (h.sessionId !== sid) continue;
    const from = h.relayFromAgentId ? store.agent(sid, h.relayFromAgentId)?.role.team ?? null : h.fromTeam;
    const to = h.toTeam;
    if (!from || !to || from === to) continue;
    const dir = floorOf(to) < floorOf(from) ? "down" : "up";
    flashArrow(sid, from, dir, drawSidebar);
    flashArrow(sid, to, dir === "down" ? "up" : "down", drawSidebar);
  }
}

function onDeltaMsg(d: Delta): void {
  if (isHidden()) {
    store.pendingHandoffs = [];
    return;
  }
  noteDelta(d.agentsUpserted.length + d.sessionsUpserted.length + d.spawned.length);
  office.discardReports(d.sessionsRemoved); // codex: bound live report deduplication to existing sessions.
  const ch = store.apply(d);
  const handoffs = store.pendingHandoffs;
  store.pendingHandoffs = [];
  const sel = store.selected();
  if (sel) flashHandoffs(sel.id, handoffs);
  drawSidebar();
  refreshWaits();
  updateEmpty();
  if (!sel) {
    office.buildFloor(null, null);
    updateAmbient(); // graphics: stop the idle timer when the last floor disappears.
    return;
  }
  if (catalogFailed) return;
  if (office.sessionId !== sel.id || office.floorKey !== store.selectedFloor) {
    buildScene();
    office.burstHandoffs(sel, handoffs); // the rebuild skips applyDelta: the handoffs of this delta still burst
  } else if (ch.sessions.has(sel.id) || d.reports?.some((report) => report.sessionId === sel.id)) {
    office.applyDelta(sel, handoffs, d.spawned, d.reports); // codex: tick only live events for the visible selection.
  }
  updateAmbient();
}

async function reloadSnapshot(): Promise<void> {
  store.load(await getSnapshot());
  rebuildAll();
  timeline.markStale();
}

/** A notification was clicked: reload, then show that session's card in Centro de control (or just open it). */
async function handleNotifyClick(id: string | null): Promise<void> {
  await reloadSnapshot().catch(() => {});
  if (typeof id === "string" && store.sessions.has(id)) {
    selectBuilding(id);
    panel.render();
    panel.focusWait(id);
    return;
  }
  setView("control");
}

let minimized = false;
let lastWake = 0;
/** The window cannot get focus or input while minimized: if it does, the host flag is stale, so resync. */
function wakeIfStuck(): void {
  if (!minimized) return;
  const now = performance.now();
  if (now - lastWake < 500) return;
  lastWake = now;
  void syncWindowState().catch(() => {});
}
window.addEventListener("focus", wakeIfStuck, { capture: true, passive: true });
window.addEventListener("focus", () => timeline.markStale(), { passive: true });
window.addEventListener("focus", () => options.markStale(), { passive: true });
document.addEventListener("pointerdown", wakeIfStuck, { capture: true, passive: true });
document.addEventListener("keydown", wakeIfStuck, { capture: true, passive: true });

document.addEventListener("visibilitychange", () => {
  void setVisible(!document.hidden);
  if (document.hidden) {
    store.pendingHandoffs = [];
    office.cancelLiveMotion(); // codex: settle destination and gestures on hide.
    syncWaitClock(false);
    updateAmbient();
  } else {
    void reloadSnapshot();
  }
});

// graphics: update the pending override without requesting a frame.
async function syncGraphicsTestHour(): Promise<void> {
  const initial = await getGraphicsTestHour().catch(() => null);
  setTestHour(initial);
  if (initial === null) return;
  const refresh = async (): Promise<void> => {
    if (!isHidden()) {
      try { setTestHour(await getGraphicsTestHour()); } catch { /* Keep the last value. */ }
    }
    window.setTimeout(refresh, 300);
  };
  window.setTimeout(refresh, 300);
}

async function start(): Promise<void> {
  await syncGraphicsTestHour();
  try {
    ambientFps = await getAmbientFps();
  } catch {
    // keep the default
  }
  try {
    store.staleAfterMinutes = await getStaleAfterMinutes();
  } catch {
    // keep the default (60)
  }
  try {
    panel.setFinishedLimit(await getFinishedMaxMinutes());
  } catch {
    // keep the default (240)
  }
  try {
    usageOn = (await getUsageStatus()).enabled;
    timeline.markStale();
  } catch {
    // keep «registro apagado»: every entry shows as new
  }
  try {
    catalog = await getCatalog();
    office.setCatalog(catalog);
  } catch {
    catalogFailed = true;
    updateEmpty();
  }
  void control.start(); // S13: opt-in control status and its events
  await onDelta(onDeltaMsg);
  await onMinimized((m) => {
    minimized = m;
    setMinimized(m);
    if (m) {
      store.pendingHandoffs = [];
      office.cancelLiveMotion(); // codex: do not catch up on restore.
      syncWaitClock(false);
    }
    updateAmbient();
    if (!m) void reloadSnapshot();
  });
  await onNotifyClick((id) => void handleNotifyClick(id));
  await reloadSnapshot();
}

void start();

// codex: the quota entry points open the Consumo view.
usagePanel.setNavigation(() => {
  setView("consumo");
  usagePanel.focusRankings();
}, (id) => {
  const session = store.sessions.get(id);
  if (!session) return undefined;
  const name = sessionNames(store.sessions.values()).get(id)!; // codex: project or disambiguating start time.
  return { title: name.detail ? `${name.title} · ${name.detail}` : name.title, closed: session.status === "closed" };
});

function acceptQuota(update: QuotaUpdate): void {
  usagePanel.apply(update);
  panel.render();
  refreshTopBar();
  dashboard.render(); // the rings
}

async function syncQuota(): Promise<void> {
  try {
    await onQuota(acceptQuota);
    await onQuotaClick(() => {
      setView("consumo");
      usagePanel.focus();
    });
  } finally {
    acceptQuota(await getQuota());
  }
}
void syncQuota().catch(() => {});
