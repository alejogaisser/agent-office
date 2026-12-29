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
  dismissTask,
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
import { ClickGuard, follow, placed, type Placed } from "./click-guard";
import { createEdges } from "./edge-arrows"; // N7
import { createHud } from "./hud";
import { IslandCard } from "./island-card"; // N2
import { createWorld } from "./scene";
import { ControlUi } from "./control"; // S13
import { OptionsTab } from "./options";
import { Panel } from "./panel";
import { journey, projectInputs, projectKey, taskList, type Shown } from "./project-view";
import { adjacent, edgeModel, neighbors, type EdgeModel } from "./session-edges"; // N7
import { sessionNames } from "./session-name"; // codex: use display names in the session rankings.
import { SnapshotLoader } from "./snapshot-loader";
import { Store } from "./store";
import { StoryFeed } from "./story-feed";
import {
  alsoNamed, arrivals, cornerTrail, isNews, isShared, messageRelays, RelayWatch, sameAsked, speakerIsland, speakerRef, taskBar, taskCard, taskDialog, taskRelay, taskWorld, waitOf, withHolds, type Asked, type Task,
} from "./task-place";
import type { CodexLimits, Delta, QuotaSnapshot, QuotaUpdate, ResourceUsage, SessionView, Snapshot, StoryEvent } from "./types";
import { el } from "./ui-kit";
import { usagePanel } from "./usage-panel";
import { cornerModel, hhmm, type ChatLine, type CornerModel, type WorldModel } from "./view-models";
import { isHidden, setMinimized as setWaitsMinimized, syncWaitClock } from "./waits";
import { nextWait, waitList } from "./waiting-list";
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
const hudRoot = mount("hud");
const hud = createHud(hudRoot);
// «Tareas» and «Pausa» open without new data: the signs dodge the list in the next frame. Heard before the button, which
// may leave the page («+N»)
hudRoot.addEventListener("click", (e) => {
  if (e.target instanceof Element && e.target.closest(".voxel-sessions")) world.requestRender();
}, true);
const chat = createChat(mount("chat"));
const viewEl = mount("view", "main");
// N2: the island card lives next to the canvas (inside #stage) so the signs can dodge it
let cardFetches = 0;
const cardRoot = document.getElementById("island-card") ?? (canvas.parentElement ?? document.body).appendChild(Object.assign(document.createElement("div"), { id: "island-card" }));
const card = new IslandCard(cardRoot, (plugin, name) => {
  cardFetches++;
  return getAgentCard(plugin, name);
});
card.onClose((hadFocus) => {
  if (hadFocus) canvas.focus({ preventScroll: true }); // it may close by itself while the person is answering a request
  world.requestRender(); // the signs may use the corner again: one frame
});
/** `personId`: the one that was clicked, marked in the list (ADR 0041). */
function openCard(id: string, personId: string | null = null): void {
  const m = taskCard(store.selectedTask(), id, Date.now(), control.status);
  if (!m) return;
  card.open(m, personId);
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
  if (!isHidden()) { syncWorld(); syncCard(); } // ADR 0044: the island of who asks, and its card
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
    onInvalidate: () => {
      syncDialog(true);
      renderHud();
    },
  },
  control,
);
store.waits = () => panel.cards();
control.onNote = (text) => panel.note(text);
const options = new OptionsTab(() => drawLayer(), control);

// ---- what the world, the corner block, the selector and the chat show ----

let worldSig = "";
let lastWorld: WorldModel | null = null;
let onScreen: Shown | null = null;
function syncWorld(): void {
  const t = store.selectedTask();
  const model = t ? withHolds(taskWorld(t, Date.now()), t, control.status) : null;
  lastWorld = model;
  const projects = store.projects();
  const prev = onScreen;
  // also when nothing to draw changed: a task may get its project later
  onScreen = t && { taskId: t.id, projectId: projectKey(t), list: projects.find((p) => p.id === projectKey(t))?.tasks.map((x) => x.id) ?? [] };
  const sig = JSON.stringify(model);
  if (sig === worldSig) return;
  worldSig = sig;
  // N7: a change of task travels toward the side of its arrow, or of its row in the list (an arrow, a row, a notice, or
  // a task that went away). Another session in the same task does not: the world keeps its id and only gets one more
  // island (ADR 0038)
  if (prev && onScreen && prev.taskId !== onScreen.taskId) {
    world.setWorld(model, journey(prev, onScreen, projects.map((p) => p.id), lastEdges.order));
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
  // the rows next to the one on screen and then what the nearest arrows open
  const list = onScreen?.list ?? [];
  const at = list.indexOf(onScreen?.taskId ?? "");
  const rows = at < 0 ? [] : [list[at + 1], list[at - 1]];
  const near = new Set([...rows, ...neighbors(lastEdges, 4).map((id) => store.openIn(id))].filter((id) => typeof id === "string"));
  const models = [...near].slice(0, 4).flatMap((id) => {
    const t = store.tasks().get(id);
    return t ? [taskWorld(t, now)] : [];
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
  onSelect: (id) => selectTask(id),
  onWait: (id) => goToWait(id),
  onDismiss: (id) => void dismiss(id),
  onConsumo: () => openLayer("consumo"),
  onOptions: () => openLayer("opciones"),
  onHistory: toggleHistory,
};
function renderHud(): void {
  const now = Date.now();
  const task = store.selectedTask();
  const corner = cornerModel(store.selected(), quota, now, resources, codexLimits, task && cornerTrail(task));
  const all = taskBar(store.tasks().values(), store.selectedTaskId, now);
  // ADR 0038: one arrow per project, and the tasks of the one on screen in a list. N7: with arrows or that list, the
  // bar has no button per session
  const projects = store.projects();
  const waits = panel.cards();
  const here = task && projectKey(task);
  lastEdges = edgeModel(projectInputs(projects, waits), here);
  edges.render(lastEdges, (id) => selectProject(id));
  const tasks = taskList(projects.find((p) => p.id === here), store.selectedTaskId, waits, now);
  // the row marked is the one of the dialog, as `syncDialog` left it: who changes the data calls that one first
  const waiting = waitList(projects, waits, shownWait?.sessionId ?? null, now);
  const active = lastEdges.visible || tasks || (waiting && all.active.length < 2) ? [] : all.active;
  const bar = {
    visible: active.length > 1 || all.paused.length > 0 || tasks !== null || waiting !== null, active, paused: all.paused, ...(tasks && { tasks }), ...(waiting && { waiting }),
  };
  syncPreload();
  lastCorner = corner;
  const sig = JSON.stringify([corner, bar]);
  if (sig === hudSig) return;
  hudSig = sig;
  hud.render(corner, bar, hudHandlers);
}

/** The buttons of a request that has just come on screen ignore a click that was on its way. */
const guard = new ClickGuard(
  (then) => requestAnimationFrame(() => requestAnimationFrame(then)),
  () => performance.now(),
  (waits) => mount("chat").toggleAttribute("data-waits", waits), // out of the dialog, which is drawn again
  (then, ms) => window.setTimeout(then, ms),
);
guard.watch(document, ".voxel-dialog--wait");
/** Where the buttons have to be: the last time they were in sight, without the small moves that did not count. */
let buttons: Placed | null = null;
/** A layer covers the whole window, the dialog too; without the focus, another window may. */
const outOfSight = (): boolean => isHidden() || layerKey !== null || !document.hasFocus();
function syncGuard(): void {
  const covered = outOfSight();
  guard.cover(covered);
  if (!covered) syncButtons();
}
/** `own`: what the user did moved them. */
function syncButtons(own = false): void {
  if (outOfSight()) return; // compared once it is back
  const dialog = document.querySelector<HTMLElement>(".voxel-dialog--wait");
  const now = dialog && placed(dialog);
  if (own || !buttons || !now) {
    buttons = now;
    return;
  }
  const { moved, base } = follow(buttons, now);
  buttons = base;
  if (moved) guard.moved();
}
const inDialog = (e: Event): boolean => e.target instanceof Element && e.target.closest(".voxel-dialog--wait") !== null;
/** What moves them without a redraw: the size of the window, or of what is inside of the dialog. */
const sizes = new ResizeObserver(() => {
  panel.fitHints();
  syncButtons();
});
window.addEventListener("resize", () => {
  panel.fitHints();
  syncButtons();
});
document.addEventListener("scroll", (e) => {
  if (inDialog(e)) syncButtons();
}, { capture: true, passive: true });
document.addEventListener("change", (e) => {
  if (inDialog(e)) syncButtons(true); // choosing an answer changes the text next to the buttons
});
for (const type of ["focus", "blur"]) window.addEventListener(type, syncGuard, { passive: true });
// in case one of those was missed: the press is dropped all the same, and the next one is good
for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, syncGuard, { capture: true, passive: true });
let dialogSig = "";
/** The request on screen: it keeps its place until it is solved, or can only be read and another one can be answered. */
let shownWait: Asked | null = null;
/** The same, with every name it had: held, and then only to be read, it is one request. */
let toldWait: Asked | null = null;
/** The request gone to (`meant`: how to call it), and the one that came on screen for it. */
let clicked: { asked: Asked; shown: Asked | null; meant: string } | null = null;
/** The session gone to last, while what came on screen for it, of the session `shown`, is still there (`nextWait`). */
let went: { id: string; shown: string } | null = null;
/** ADR 0046: what the request on screen says when it is there instead of the one gone to, which is not answered here. */
function clickedNotice(): string | undefined {
  const from = clicked && panel.cards().find((c) => sameAsked(panel.asked(c), clicked!.asked));
  if (clicked && from && shownWait && !sameAsked(shownWait, clicked.asked) && sameAsked(shownWait, (clicked.shown ??= shownWait)))
    return `Este es otro pedido de la misma tarea. ${clicked.meant} se contesta en ${toolLabel(from)}.`;
  clicked = null; // solved, on screen, or the one that was there for it is gone
  return undefined;
}
/**
 * One wait of the task on screen as a dialog; the options come from the panel. Redraws only when it changed. The answer
 * goes to `waiting`, the session that asked, which may not be the one that has the task (ADR 0038).
 */
function syncDialog(force = false): void {
  const task = store.selectedTask();
  const waiting = waitOf(task, panel.cards(), shownWait, (s) => panel.asked(s), (s) => panel.answers(s));
  shownWait = waiting ? panel.asked(waiting) : null;
  if (went && went.shown !== waiting?.id) went = null;
  const notice = clickedNotice();
  const said = task && waiting ? taskDialog(task, waiting, control, Date.now()) : null;
  const dialog = said && notice ? { ...said, notice } : said;
  const request = dialog && waiting ? panel.requestKey(waiting) : null;
  syncGuard();
  guard.show(request);
  const sig = JSON.stringify([request, dialog, dialog ? waiting?.waitDetail : null, waiting?.wait?.since, panel.choicesSignature()]);
  if (!force && sig === dialogSig) return;
  dialogSig = sig;
  const news = !toldWait || !shownWait || !sameAsked(shownWait, toldWait);
  toldWait = dialog && shownWait && (news || !toldWait ? shownWait : alsoNamed(shownWait, toldWait));
  syncButtons();
  const left = !dialog && document.activeElement?.closest(".voxel-dialog--wait");
  // a tool that does not answer from the app gets the question, without buttons
  chat.setWait(dialog, dialog && waiting && informs(waiting, "answers") ? (host) => panel.renderChoices(host, dialog.sessionId) : () => {}, request, news);
  if (left) canvas.focus({ preventScroll: true }); // it was solved with the focus in it: not to <body>
  sizes.disconnect();
  for (const e of document.querySelectorAll(".voxel-dialog--wait, .voxel-dialog--wait > .voxel-dialog__body, .voxel-dialog--wait .wfoot, .voxel-dialog--wait .wfoot > button")) sizes.observe(e);
  syncButtons();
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
  // until the first load comes nobody knows whether there are sessions; the news may bring some before, and then they are what is seen
  const none = store.sessions.size === 0;
  const text = !loader.loaded ? (loader.failed && none ? "No pude cargar las sesiones. Sigo intentando." : "")
    : store.error ?? (none ? "No hay sesiones abiertas. Abrí Claude Code, Codex, OpenCode o Antigravity en un proyecto y aparece acá." : "");
  if (empty.textContent !== text) empty.textContent = text;
  empty.hidden = text === "";
}

/** N2: the open card follows the data (it closes when its island or the session goes away). */
function syncCard(): void {
  const id = card.openId;
  if (id !== null) card.update(taskCard(store.selectedTask(), id, Date.now(), control.status));
}

let chatFor: string | null = null;

function refreshAll(): void {
  if (chatFor !== store.selectedTaskId) {
    chatFor = store.selectedTaskId;
    chat.hush();
  }
  syncWorld();
  syncCard();
  refreshWaits();
  syncDialog();
  renderHud();
  updateEmpty();
  updateAmbient();
}

// ---- the chat: story lines (templates with real numbers) and the history ----

function historyLines(): ChatLine[] {
  const t = store.selectedTask();
  return t ? feed.taskLines(t) : [];
}

let historySig = "";
/** The loads that opening it asked for and that did not come yet: until then, an empty one is not known to be empty. */
let historyLoads = 0;
const historyOpen = (): boolean => document.getElementById("voxel-history")?.hidden === false;
/** The history of the whole task (ADR 0038). While it is closed there is nothing to do: opening it makes it again. */
function drawHistory(opening = false): void {
  if (!opening && !historyOpen()) return;
  const t = store.selectedTask();
  // a session alone without story has nothing to list: the empty text says it
  const mute = t && t.sessions.length === 1 && !isShared(t) && !informs(t.holder, "story") ? `${toolLabel(t.holder)} no informa historial` : undefined;
  const lines = mute ? [] : historyLines();
  const none = mute ?? (historyLoads > 0 ? "Cargando…" : undefined);
  const sig = JSON.stringify([none, lines]);
  if (!opening && sig === historySig) return;
  historySig = sig;
  chat.setHistory(lines, none);
}

/** Asks the core for the story of the sessions of the task that have a newer one. */
async function loadHistory(force = false): Promise<void> {
  const sessions = store.selectedTask()?.sessions.filter((s) => informs(s, "story")) ?? [];
  const news = await Promise.all(sessions.map((s) => feed.load(s, force)));
  if (news.includes(true)) drawHistory();
}

/** It opens at once with what is known; what the core says comes later, and only to a history that is still open. */
function toggleHistory(): void {
  if (historyOpen()) {
    chat.toggleHistory(false);
    return;
  }
  historyLoads++;
  void loadHistory(true).finally(() => {
    historyLoads--;
    drawHistory();
  });
  drawHistory(true);
  chat.toggleHistory(true);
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

/** «Dar por terminada»: the core hides the whole task (the delta removes it); if it refused, the chat says why. */
async function dismiss(taskId: string): Promise<void> {
  const task = store.tasks().get(taskId); // read before: the delta may remove it
  if (!task) return;
  const { id } = task.holder;
  const done = await (task.known ? dismissTask(task.id) : dismissSession(id)).catch(() => false);
  if (!done) say(feed.addLocal(id, localLine(id, toolLabel(task.holder), "No se pudo dar por terminada: volvió a trabajar.")));
}

/** The box names the session with the agent: in a task, several have a Main. */
function say(line: ChatLine): void {
  chat.say({ ...line, speakerAgentId: speakerRef(line.sessionId, line.speakerAgentId) });
}
chat.onSpeaker((ref) => world.focus(speakerIsland(store.selectedTask(), ref)));

const relayWatch = new RelayWatch();
/** «Ahora sigue Claude.»: once per relay, and only of one that happened on screen. */
function sayRelay(t: Task | null): void {
  const relay = relayWatch.next(t);
  if (!t || !relay) return;
  // the one that had it says it, and the camera looks at the one that goes on
  const { id } = t.holder;
  say(feed.addLocal(id, { ...localLine(id, toolLabel(relay.from), relay.text), urgent: false }));
}

/** Permissions have no line in the transcript: the UI says «pedí permiso» once per wait, and does not keep it. */
const permSeen: Asked[] = [];
/** `t` is null for what already waited when the window opened: it is not news. */
function sayPermission(t: Task | null, s: SessionView): void {
  const cs = panel.cards().find((c) => c.id === s.id);
  if (!cs?.wait || cs.wait.reason !== "permission") return;
  const asked = panel.asked(cs);
  if (!isNews(permSeen, asked)) return;
  const d = t && taskDialog(t, cs, control, Date.now());
  if (d) chat.say(feed.addLocal(cs.id, feed.permissionLine(cs, d, asked.holdId))); // its speaker already says of which session
}

// ---- the relays: the packets that travel along the links ----

/** Reports and returns of the same agent arrive together; the packet goes once. */
const reported = new Map<string, number>();
const REPORT_DEDUPE_MS = 5000;
/** `fresh`: the story that is new in this delta. The history that is fetched on opening never comes here. */
function relays(t: Task, d: Delta, fresh: StoryEvent[]): void {
  const now = Date.now();
  // the scene draws islands (one per role and session): the relay between two instances goes between their islands; the
  // one of a session of another task goes nowhere
  const out = (sessionId: string, x: RelayEvent): void => {
    const r = taskRelay(t, sessionId, x);
    if (r) world.relay(r);
  };
  for (const [k, at] of reported) if (now - at > REPORT_DEDUPE_MS * 2) reported.delete(k);
  for (const h of d.handoffs ?? []) {
    if (h.kind !== "spawn") continue;
    out(h.sessionId, { kind: "spawn", fromAgentId: h.fromAgentId, toAgentId: h.toAgentId, atMs: h.atMs, fixtureOnly: h.fixtureOnly });
  }
  for (const r of d.reports ?? []) {
    reported.set(`${r.sessionId}:${r.fromAgentId}`, now);
    out(r.sessionId, { kind: "report", fromAgentId: r.fromAgentId, toAgentId: r.toAgentId, atMs: r.atMs });
  }
  for (const h of d.handoffs ?? []) {
    if (h.kind !== "return") continue;
    if (!h.fixtureOnly && now - (reported.get(`${h.sessionId}:${h.fromAgentId}`) ?? 0) < REPORT_DEDUPE_MS) continue;
    out(h.sessionId, { kind: "return", fromAgentId: h.fromAgentId, toAgentId: h.toAgentId, atMs: h.atMs, fixtureOnly: h.fixtureOnly });
  }
  for (const ev of fresh) for (const r of messageRelays(ev)) out(ev.sessionId, r);
}

// ---- selection ----

function selectTask(id: string): void {
  const task = store.tasks().get(id);
  if (!task || store.selectedTaskId === id) return;
  void usageMark("card", task.holder.id);
  card.close();
  store.select(id);
  refreshAll();
  relayWatch.see(store.selectedTask()); // whoever takes it from now on is news
  drawHistory();
  void loadHistory();
}

/** An arrow: it opens the task that the project opens on. */
function selectProject(id: string): void {
  const task = store.openIn(id);
  if (task) selectTask(task);
}

/**
 * The one way to a request, for a notice, a row of «Esperan» and Ctrl+↓: its task, with it ahead of an older one
 * (`waitOf`), the guard over its buttons and the focus on the dialog, to read it. `meant` is how the request is called
 * when another one of its task is shown.
 */
function goToWait(id: string, meant = "El que buscabas"): void {
  const task = store.taskOf(id);
  if (!task) return;
  closeLayer();
  const waiting = panel.cards().find((c) => c.id === id);
  if (waiting) {
    shownWait = panel.asked(waiting);
    clicked = { asked: shownWait, shown: null, meant };
  }
  selectTask(task.id);
  syncDialog();
  went = waiting && shownWait ? { id, shown: shownWait.sessionId } : null;
  renderHud();
  panel.focusChoices();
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
  const opener = document.activeElement as HTMLElement | null; // before the card closes, which may move the focus
  card.close(); // N2
  if (layerKey === null) layerOpener = opener?.isConnected ? opener : (document.activeElement as HTMLElement | null);
  void usageMark("tab", null, k);
  layerKey = k;
  layerSig = "";
  syncGuard();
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
  syncGuard();
  viewEl.hidden = true;
  viewEl.replaceChildren();
  // the button of a request may have been drawn again meanwhile
  const fid = layerOpener?.isConnected ? undefined : layerOpener?.dataset.fid;
  (fid ? document.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`) : layerOpener)?.focus();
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
// N7: Ctrl+left / Ctrl+right travels to the nearest session of that side (arrows move the camera, Shift+arrows turn it). ADR 0055:
// Ctrl+down goes to the next request that waits
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "ArrowDown") return;
  if (layerKey !== null || document.querySelector("dialog[open]")) return;
  const target = e.target instanceof HTMLElement ? e.target : null;
  // Ctrl+down leaves any field of a request: staying in it, the Enter that follows would send that answer (ADR 0055)
  const leaves = e.key === "ArrowDown" && target?.closest(".voxel-dialog--wait");
  if (!leaves && target?.closest("input, textarea, select, [contenteditable]")) return;
  if (e.key === "ArrowDown") {
    const next = nextWait(panel.cards(), went?.id ?? null, shownWait?.sessionId ?? null);
    if (!next) return;
    e.preventDefault();
    // held down, it would run through all of them and stop anywhere; and with the arrow down before Ctrl every one is a
    // repeat: it goes nowhere, but it leaves the control all the same
    if (!e.repeat) goToWait(next);
    else if (leaves) panel.focusChoices();
    return;
  }
  const id = adjacent(lastEdges, e.key === "ArrowLeft" ? "left" : "right");
  if (!id) return;
  e.preventDefault();
  selectProject(id);
});
window.addEventListener("resize", () => {
  world.resize();
  world.requestRender(); // the arrows and the lists move with the window: the signs dodge them again
});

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
  feed.meet(d.sessionsUpserted);
  const task = store.selectedTask();
  const fresh = feed.push(d.story);
  const before = lastWorld;
  const started = import.meta.env.DEV ? performance.now() : 0;
  refreshAll();
  if (import.meta.env.DEV) deltaMs.push(performance.now() - started);
  if (!task) {
    drawHistory();
    return;
  }
  for (const r of arrivals(before, lastWorld, Date.now())) world.relay(r);
  relays(task, d, fresh);
  for (const s of task.sessions) sayPermission(task, s);
  for (const ev of fresh) {
    const s = task.sessions.find((x) => x.id === ev.sessionId);
    if (s) say(feed.say(ev, s, task.toolNames));
  }
  sayRelay(task);
  drawHistory();
  void loadHistory();
}

const loader = new SnapshotLoader(getSnapshot, takeSnapshot, () => updateEmpty(), () => !isHidden());
document.getElementById("empty")?.setAttribute("role", "status");

function takeSnapshot(snap: Snapshot): void {
  store.load(snap);
  feed.invalidate();
  feed.meet(store.sessions.values());
  for (const s of store.sessions.values()) sayPermission(null, s); // what already waits is not news
  refreshAll();
  relayWatch.see(store.selectedTask());
  drawHistory();
  void loadHistory(true);
}

/** A notification was clicked: reload, then show that session's dialog in its task. */
async function handleNotifyClick(id: string | null): Promise<void> {
  await loader.load().catch(() => {});
  if (typeof id === "string") goToWait(id, "El del aviso");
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
  syncGuard();
  if (document.hidden) {
    store.pendingHandoffs = [];
    syncWaitClock(false);
    updateAmbient();
  } else {
    void loader.load(true); // what happened with the window hidden was not heard
  }
});

// The timers of the corner block, the islands and the open card move by the minute: no delta needed, and no scene frame forced.
window.setInterval(() => {
  if (isHidden()) return;
  syncWorld();
  syncCard();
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
    syncGuard();
    world.setMinimized(m);
    if (m) syncWaitClock(false);
    updateAmbient();
    if (!m) void loader.load(true);
  });
  await onNotifyClick((id) => void handleNotifyClick(id));
  await loader.load();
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
