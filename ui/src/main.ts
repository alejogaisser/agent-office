// Fase 1: the whole window is the voxel world. This file wires the data to the three surfaces the scene lane
// provides (`createWorld`, `createHud`, `createChat`; contract in world-api.ts) and keeps every rule of the
// waits and the control (S13/S14) through panel.ts, control.ts and perm-card.ts. It draws nothing itself,
// except the two layers (Consumo and Opciones) that open over the world with «Volver» and Escape.
//
// Elements it expects in index.html (found by id; any missing one is created at the end of <body>):
//   canvas#scene, #overlay, #hud, #chat, main#view (the layer, hidden by default), #notices (live region,
//   banner and note) and, optional, #empty (the «no hay sesiones» text).
import { informs, toolLabel } from "./session-presentation";
import "./theme"; // v3: the design tokens become CSS custom properties first, before anything draws.
import "./styles.css";
import {
  dismissSession,
  focusClaude,
  getAgentCard,
  getAmbientFps,
  getQuota,
  getSnapshot,
  onDelta,
  onMinimized,
  onNotifyClick,
  onQuota,
  onQuotaClick,
  onResources,
  setVisible,
  syncWindowState,
  usageMark,
} from "./ipc";
import { createChat } from "./chat";
import { createEdges } from "./edge-arrows"; // N7
import { createHud } from "./hud";
import { IslandCard } from "./island-card"; // N2
import { createWorld } from "./scene";
import { ControlUi } from "./control"; // S13
import { OptionsTab } from "./options";
import { Panel } from "./panel";
import { adjacent, edgeInputs, edgeModel, neighbors, travelDir, type EdgeModel } from "./session-edges"; // N7
import { sessionNames } from "./session-name"; // codex: use display names in the session rankings.
import { Store } from "./store";
import { StoryFeed } from "./story-feed";
import type { CodexLimits, Delta, QuotaSnapshot, QuotaUpdate, ResourceUsage, SessionView } from "./types";
import { el } from "./ui-kit";
import { usagePanel } from "./usage-panel";
import { cornerModel, hhmm, hotbarModel, islandCard, islandIdOf, islandRelay, waitDialog, worldModel, type ChatLine, type CornerModel, type WorldModel } from "./view-models";
import { isHidden, setMinimized as setWaitsMinimized, syncWaitClock } from "./waits";
import type { HudHandlers, RelayEvent } from "./world-api";

/** The element with this id, or a new one at the end of `<body>` (the page markup belongs to the scene lane). */
function mount<T extends HTMLElement>(id: string, tag: keyof HTMLElementTagNameMap = "div"): T {
  const found = document.getElementById(id);
  if (found) return found as T;
  const node = document.createElement(tag);
  node.id = id;
  document.body.append(node);
  return node as T;
}

const store = new Store();
const feed = new StoryFeed();
const canvas = mount<HTMLCanvasElement>("scene", "canvas");
const world = createWorld(canvas, mount("overlay"));
const hud = createHud(mount("hud"));
const chat = createChat(mount("chat"));
const viewEl = mount("view", "main");
// N2: the island card lives next to the canvas (inside #stage) so the signs can dodge it
let cardFetches = 0;
const cardRoot = document.getElementById("island-card") ?? (canvas.parentElement ?? document.body).appendChild(Object.assign(document.createElement("div"), { id: "island-card" }));
const card = new IslandCard(cardRoot, (plugin, name) => {
  cardFetches++;
  return getAgentCard(plugin, name);
});
card.onClose(() => {
  canvas.focus({ preventScroll: true });
  world.requestRender(); // the signs may use the corner again: one frame
});
function openCard(id: string): void {
  const m = islandCard(store.selected(), id, Date.now());
  if (!m) return;
  card.open(m);
  world.requestRender();
}
world.onPick(openCard);
// N7: the session arrows live next to the canvas too (inside #stage); the signs dodge them (button.voxel-edge)
const edgesRoot = document.getElementById("edges") ?? (canvas.parentElement ?? document.body).appendChild(Object.assign(document.createElement("div"), { id: "edges" }));
const edges = createEdges(edgesRoot);
let lastEdges: EdgeModel = edgeModel([], null);
let ambientFps = 24; // graphics: fallback if the render setting is unavailable
let quota: QuotaSnapshot | null = null;
let codexLimits: CodexLimits | null = null; // N4
let quotaRevision = -1; // N4: an older update never replaces a newer one
let resources: ResourceUsage | null = null; // N5
let lastCorner: CornerModel | null = null;

// ---- the waits and the control (S13/S14): unchanged rules, drawn as the chat dialog's options ----

const control = new ControlUi(() => {
  panel.invalidate();
  syncWaitClock(panel.cards().length > 0 && !isHidden()); // S14: a hold arrives without a core delta
  syncDialog();
  renderHud();
  drawLayer(); // Opciones shows the control state: redraw it when the control changes
});
const panel = new Panel(
  mount("notices"),
  store,
  {
    onGoClaude: async (id) => {
      void usageMark("goto-claude", id);
      const r = await focusClaude().catch(() => "refused" as const);
      if (r !== "focused") panel.showBanner(id, r);
    },
    onOptions: () => openLayer("opciones"),
    onInvalidate: () => syncDialog(true),
  },
  control,
);
control.onNote = (text) => panel.note(text);
const options = new OptionsTab(() => drawLayer(), control);

// ---- what the world, the corner block, the selector and the chat show ----

let worldSig = "";
let lastWorld: WorldModel | null = null;
let shownSession: string | null = null;
function syncWorld(): void {
  const s = store.selected();
  const model = s ? worldModel(s, Date.now()) : null;
  lastWorld = model;
  const sig = JSON.stringify(model);
  if (sig === worldSig) return;
  worldSig = sig;
  // N7: a change of session travels toward the side of its arrow (the arrow, a notice, or a session that closed)
  const prev = shownSession;
  shownSession = model?.sessionId ?? null;
  if (prev && model && prev !== model.sessionId) {
    const fresh = edgeModel(edgeInputs(store.sessions.values()), store.selectedId).order;
    world.setWorld(model, travelDir(fresh.includes(prev) ? fresh : lastEdges.order, prev, model.sessionId));
  } else {
    world.setWorld(model);
  }
}

// N7: the layout of the nearest sessions is prepared in idle time; only when their structure changes, once a second at most
const PRELOAD_MS = 1000;
let preloadSig = "";
let preloadAt = 0;
let preloadTimer = 0;
function structure(m: WorldModel): string {
  return `${m.sessionId}|${[m.main, ...m.islands].map((i) => `${i.agentId}:${i.parentId ?? ""}:${i.roleKey}:${i.team ?? ""}`).join(",")}`;
}
function syncPreload(): void {
  if (preloadTimer) return;
  const now = Date.now();
  const models = neighbors(lastEdges, 4).flatMap((id) => {
    const s = store.sessions.get(id);
    return s ? [worldModel(s, now)] : [];
  });
  const sig = models.map(structure).join("#");
  if (sig === preloadSig) return;
  const wait = preloadAt + PRELOAD_MS - now;
  if (wait > 0) {
    preloadTimer = window.setTimeout(() => {
      preloadTimer = 0;
      syncPreload();
    }, wait);
    return;
  }
  preloadSig = sig;
  preloadAt = now;
  world.preload(models);
}

let hudSig = "";
const hudHandlers: HudHandlers = {
  onSelect: (id) => selectSession(id),
  onDismiss: (id) => void dismiss(id),
  onConsumo: () => openLayer("consumo"),
  onOptions: () => openLayer("opciones"),
  onHistory: () => void toggleHistory(),
};
function renderHud(): void {
  const now = Date.now();
  const corner = cornerModel(store.selected(), quota, now, resources, codexLimits);
  const all = hotbarModel([...store.sessions.values()], store.selectedId, now);
  // N7: with arrows the bar keeps only «Pausa» (the active sessions are the arrows)
  lastEdges = edgeModel(edgeInputs(store.sessions.values()), store.selectedId);
  edges.render(lastEdges, (id) => selectSession(id));
  const bar = lastEdges.visible ? { ...all, active: [], visible: all.paused.length > 0 } : all;
  syncPreload();
  lastCorner = corner;
  const sig = JSON.stringify([corner, bar]);
  if (sig === hudSig) return;
  hudSig = sig;
  hud.render(corner, bar, hudHandlers);
}

let dialogSig = "";
/** The wait of the selected session as a dialog; the options come from the panel. Redraws only when it changed. */
function syncDialog(force = false): void {
  const sel = store.selected();
  const waiting = sel ? panel.cards().find((c) => c.id === sel.id) : undefined;
  const dialog = waiting ? waitDialog(waiting, control) : null;
  const sig = JSON.stringify([dialog, dialog ? waiting?.waitDetail : null, waiting?.wait?.since, panel.choicesSignature()]);
  if (!force && sig === dialogSig) return;
  dialogSig = sig;
  // a tool that does not answer from the app gets the question, without buttons
  chat.setWait(dialog, dialog && sel && informs(sel, "answers") ? (host) => panel.renderChoices(host, dialog.sessionId) : () => {});
}

function refreshWaits(): void {
  panel.render();
  syncWaitClock(panel.cards().length > 0 && !isHidden());
  control.scheduleCheck(panel.cards()); // S13
}

function updateAmbient(): void {
  // graphics: the visible world has ambient motion even when nobody is working; a layer over it stops it.
  world.setAmbient(ambientFps, !isHidden() && store.selected() !== null && layerKey === null);
}

function updateEmpty(): void {
  const empty = document.getElementById("empty");
  if (!empty) return;
  const none = !store.error && store.sessions.size === 0;
  empty.textContent = none ? "No hay sesiones abiertas. Abrí Claude Code o Codex en un proyecto y aparece acá." : (store.error ?? "");
  empty.hidden = !none && !store.error;
}

/** N2: the open card follows the data (it closes when its island or the session goes away). */
function syncCard(): void {
  const id = card.openId;
  if (id !== null) card.update(islandCard(store.selected(), id, Date.now()));
}

let chatFor: string | null = null;

function refreshAll(): void {
  if (chatFor !== store.selectedId) {
    chatFor = store.selectedId;
    chat.hush();
  }
  syncWorld();
  syncCard();
  renderHud();
  refreshWaits();
  syncDialog();
  updateEmpty();
  updateAmbient();
}

// ---- the chat: story lines (templates with real numbers) and the history ----

function historyLines(): ChatLine[] {
  const s = store.selected();
  return s ? feed.lines(s) : [];
}

async function loadHistory(force = false): Promise<void> {
  const s = store.selected();
  if (!s) {
    chat.setHistory([]);
    return;
  }
  if (!informs(s, "story")) {
    chat.setHistory([], `${toolLabel(s)} no informa historial`); // nothing to ask the core for
    return;
  }
  await feed.load(s, force);
  if (store.selectedId === s.id) chat.setHistory(feed.lines(s));
}

async function toggleHistory(): Promise<void> {
  await loadHistory(true);
  chat.toggleHistory();
}

function localLine(sessionId: string, speaker: string, text: string): ChatLine {
  return {
    key: `local:${sessionId}:${Date.now()}`,
    sessionId,
    speakerAgentId: "main",
    roleKey: "main",
    speaker,
    text: `${speaker}: ${text}`,
    time: hhmm(Date.now()),
    live: true,
    urgent: true,
  };
}

/** «Dar por terminada»: the core hides it (the delta removes it); if it refused, the chat says why. */
async function dismiss(id: string): Promise<void> {
  const tool = toolLabel(store.sessions.get(id) ?? {}); // read before: the delta may remove it
  const done = await dismissSession(id).catch(() => false);
  if (!done) chat.say(feed.addLocal(id, localLine(id, tool, "No se pudo dar por terminada: volvió a trabajar.")));
}

chat.onSpeaker((agentId) => world.focus(islandIdOf(store.selected(), agentId)));

/** Permissions have no line in the transcript: the UI says «pedí permiso» once per wait, and does not keep it. */
const permSeen = new Set<string>();
function sayPermission(sel: SessionView, seed: boolean): void {
  const cs = panel.cards().find((c) => c.id === sel.id);
  if (!cs?.wait || cs.wait.reason !== "permission") return;
  const key = `${cs.id}:${cs.wait.since}`;
  if (permSeen.has(key)) return;
  permSeen.add(key);
  if (seed) return;
  const d = waitDialog(cs, control);
  if (d) chat.say(feed.addLocal(cs.id, feed.permissionLine(cs, d.speakerAgentId, d.speaker, d.roleKey)));
}

// ---- the relays: the packets that travel along the links ----

/** Reports and returns of the same agent arrive together; the packet goes once. */
const reported = new Map<string, number>();
const REPORT_DEDUPE_MS = 5000;
function relays(sel: SessionView, d: Delta): void {
  const now = Date.now();
  // the scene draws islands (one per role): the relay between two instances goes between their islands
  const out = (x: RelayEvent): void => {
    const r = islandRelay(sel, x);
    if (r) world.relay(r);
  };
  for (const [k, at] of reported) if (now - at > REPORT_DEDUPE_MS * 2) reported.delete(k);
  for (const h of d.handoffs ?? []) {
    if (h.sessionId !== sel.id || h.kind !== "spawn") continue;
    out({ kind: "spawn", fromAgentId: h.fromAgentId, toAgentId: h.toAgentId, atMs: h.atMs, fixtureOnly: h.fixtureOnly });
  }
  for (const r of d.reports ?? []) {
    if (r.sessionId !== sel.id) continue;
    reported.set(`${sel.id}:${r.fromAgentId}`, now);
    out({ kind: "report", fromAgentId: r.fromAgentId, toAgentId: r.toAgentId, atMs: r.atMs });
  }
  for (const h of d.handoffs ?? []) {
    if (h.sessionId !== sel.id || h.kind !== "return") continue;
    if (!h.fixtureOnly && now - (reported.get(`${sel.id}:${h.fromAgentId}`) ?? 0) < REPORT_DEDUPE_MS) continue;
    out({ kind: "return", fromAgentId: h.fromAgentId, toAgentId: h.toAgentId, atMs: h.atMs, fixtureOnly: h.fixtureOnly });
  }
}

// ---- selection ----

function selectSession(id: string): void {
  if (store.selectedId === id) return;
  void usageMark("card", id);
  card.close();
  store.select(id);
  refreshAll();
  void loadHistory();
}

// ---- the layers: Consumo and Opciones open over the world, with «Volver» and Escape ----

type LayerKey = "consumo" | "opciones";
let layerKey: LayerKey | null = null;
let layerSig = "";
let layerOpener: HTMLElement | null = null;

function drawLayer(): void {
  if (!layerKey) return;
  const sig = layerKey === "opciones" ? `opciones|${options.signature()}` : "consumo";
  if (sig === layerSig) return;
  layerSig = sig;
  const active = document.activeElement as HTMLElement | null;
  const fid = active && viewEl.contains(active) ? (active.closest("[data-fid]")?.getAttribute("data-fid") ?? null) : null;
  const scrollTop = viewEl.scrollTop;
  const back = el("button", "btn layer-back", "Volver");
  back.type = "button";
  back.dataset.fid = "layer:back";
  back.addEventListener("click", closeLayer);
  const head = el("header", "layer-head");
  head.append(back);
  if (layerKey === "consumo") {
    usagePanel.refreshCodex(); // N4
    viewEl.replaceChildren(head, usagePanel.element, usagePanel.codexElement);
    usagePanel.mountRankings(viewEl);
  } else {
    const page = el("div");
    options.render(page);
    viewEl.replaceChildren(head, page);
  }
  viewEl.scrollTop = scrollTop;
  if (fid) viewEl.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`)?.focus();
}

function openLayer(k: LayerKey): void {
  card.close(); // N2
  if (layerKey === null) layerOpener = document.activeElement as HTMLElement | null;
  void usageMark("tab", null, k);
  layerKey = k;
  layerSig = "";
  viewEl.hidden = false;
  viewEl.dataset.view = k;
  drawLayer();
  viewEl.querySelector<HTMLElement>('[data-fid="layer:back"]')?.focus();
  updateAmbient();
}

function closeLayer(): void {
  if (layerKey === null) return;
  layerKey = null;
  layerSig = "";
  viewEl.hidden = true;
  viewEl.replaceChildren();
  layerOpener?.focus();
  layerOpener = null;
  updateAmbient();
  world.requestRender(); // the world has its size back: draw once
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
  if (layerKey !== null) {
    e.preventDefault();
    closeLayer();
  } else if (card.openId !== null) {
    e.preventDefault();
    card.close(); // N2: no layer and no dialog: Escape closes the island card
  }
});
// N7: Ctrl+left / Ctrl+right travels to the nearest session of that side (arrows turn, Shift+arrows pan)
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (layerKey !== null || document.querySelector("dialog[open]")) return;
  const target = e.target instanceof HTMLElement ? e.target : null;
  if (target?.closest("input, textarea, select, [contenteditable]")) return;
  const id = adjacent(lastEdges, e.key === "ArrowLeft" ? "left" : "right");
  if (!id) return;
  e.preventDefault();
  selectSession(id);
});
window.addEventListener("resize", () => world.resize());

// ---- deltas, snapshot, window state ----

const deltaMs: number[] = []; // N8B-B2, DEV only: what each delta's repaint took

function onDeltaMsg(d: Delta): void {
  if (isHidden()) {
    store.pendingHandoffs = [];
    return;
  }
  store.apply(d);
  store.pendingHandoffs = [];
  feed.forget(d.sessionsRemoved);
  const sel = store.selected();
  const fresh = feed.push(d.story);
  const started = import.meta.env.DEV ? performance.now() : 0;
  refreshAll();
  if (import.meta.env.DEV) deltaMs.push(performance.now() - started);
  if (!sel) {
    chat.setHistory([]);
    return;
  }
  relays(sel, d);
  sayPermission(sel, false);
  const mine = fresh.filter((ev) => ev.sessionId === sel.id);
  for (const ev of mine) chat.say(feed.say(ev, sel));
  if (mine.length > 0) chat.setHistory(feed.lines(sel));
  else if (sel.storyRev !== undefined) void loadHistory();
}

async function reloadSnapshot(): Promise<void> {
  store.load(await getSnapshot());
  feed.invalidate();
  const sel = store.selected();
  for (const s of store.sessions.values()) sayPermission(s, true); // what already waits is not news
  refreshAll();
  if (sel) void loadHistory(true);
  else chat.setHistory([]);
}

/** A notification was clicked: reload, then show that session's dialog. */
async function handleNotifyClick(id: string | null): Promise<void> {
  await reloadSnapshot().catch(() => {});
  if (typeof id === "string" && store.sessions.has(id)) {
    closeLayer();
    selectSession(id);
    panel.focusChoices();
  }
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
window.addEventListener("focus", () => options.markStale(), { passive: true });
document.addEventListener("pointerdown", wakeIfStuck, { capture: true, passive: true });
document.addEventListener("keydown", wakeIfStuck, { capture: true, passive: true });

document.addEventListener("visibilitychange", () => {
  void setVisible(!document.hidden);
  if (document.hidden) {
    store.pendingHandoffs = [];
    syncWaitClock(false);
    updateAmbient();
  } else {
    void reloadSnapshot();
  }
});

// The timers of the corner block and the islands move by the minute: no delta needed, and no scene frame forced.
window.setInterval(() => {
  if (isHidden()) return;
  syncWorld();
  renderHud();
  if (layerKey === "consumo") usagePanel.refreshCodex(); // N4: a window may have reset since it was drawn
}, 60_000);

async function start(): Promise<void> {
  try {
    ambientFps = await getAmbientFps();
  } catch {
    // keep the default
  }
  void control.start(); // S13: opt-in control status and its events
  await onDelta(onDeltaMsg);
  await onResources((r) => {
    resources = r;
    renderHud();
  });
  await onMinimized((m) => {
    minimized = m;
    setWaitsMinimized(m);
    world.setMinimized(m);
    if (m) syncWaitClock(false);
    updateAmbient();
    if (!m) void reloadSnapshot();
  });
  await onNotifyClick((id) => void handleNotifyClick(id));
  await reloadSnapshot();
}

void start();

// codex: the quota entry points open the Consumo layer.
usagePanel.setNavigation(
  () => {
    openLayer("consumo");
    usagePanel.focusRankings();
  },
  (id) => {
    const session = store.sessions.get(id);
    if (!session) return undefined;
    const name = sessionNames(store.sessions.values()).get(id)!; // codex: project or disambiguating start time.
    return { title: name.detail ? `${name.title} · ${name.detail}` : name.title, closed: session.status === "closed" };
  },
);

function acceptQuota(update: QuotaUpdate): void {
  // N4: two host threads publish, so events can arrive out of order.
  if (update.revision < quotaRevision) return;
  quotaRevision = update.revision;
  usagePanel.apply(update);
  quota = update.snapshot;
  codexLimits = update.codex ?? null;
  panel.render();
  renderHud();
}

async function syncQuota(): Promise<void> {
  try {
    await onQuota(acceptQuota);
    await onQuotaClick(() => {
      openLayer("consumo");
      usagePanel.focus();
    });
  } finally {
    acceptQuota(await getQuota());
  }
}
void syncQuota().catch(() => {});

// DEV only: the fixture's query, the story the feed holds, and the last corner block (V-AC16 compares against it).
if (import.meta.env.DEV) {
  (window as unknown as { __ao: unknown }).__ao = {
    fixture: new URLSearchParams(location.search).get("fixture"),
    story: () => historyLines(),
    corner: () => lastCorner,
    world: () => lastWorld,
    deltaMs: () => [...deltaMs],
  };
  (window as unknown as { __aoCard: unknown }).__aoCard = {
    timings: () => card.timings(),
    fetches: () => cardFetches,
    openId: () => card.openId,
    open: openCard, // the tests open the cards of islands that are off screen at the fixture's framing
  };
}
