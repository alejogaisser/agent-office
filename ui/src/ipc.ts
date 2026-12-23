// codex: local consumption IPC type.
import type { QuotaUpdate } from "./types";
import type { OptionsStatus } from "./types"; // S8
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";
import type { AgentCard, Delta, ResourceUsage, Snapshot, StoryView } from "./types";

// Fase 1: in DEV only, `?fixture=islas` swaps the host for a scripted fake (dev/fixture.ts). In production the
// condition is a constant false, so the dynamic import and the script are dropped from the bundle.
const fixture = import.meta.env.DEV && new URLSearchParams(location.search).get("fixture") === "islas"
  ? import("./dev/fixture")
  : null;

function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return fixture ? fixture.then((m) => m.fixtureInvoke(cmd, args) as Promise<T>) : tauriInvoke<T>(cmd, args);
}

function listen<T>(event: string, handler: (e: { payload: T }) => void): Promise<UnlistenFn> {
  return fixture
    ? fixture.then((m) => m.fixtureListen(event, (payload) => handler({ payload: payload as T })))
    : tauriListen<T>(event, handler);
}

export function getSnapshot(): Promise<Snapshot> {
  return invoke<Snapshot>("get_snapshot");
}

export function getAmbientFps(): Promise<number> {
  return invoke<number>("get_ambient_fps");
}

export type FocusResult = "focused" | "refused" | "notFound";

/** Brings the open Claude desktop window to the front (host-side, no launch, no network). */
export function focusClaude(): Promise<FocusResult> {
  return invoke<FocusResult>("focus_claude");
}

/** Asks the host to re-read whether the window is minimized (backup for a missed restore event). */
export function syncWindowState(): Promise<void> {
  return invoke<void>("sync_window_state");
}

export function setVisible(visible: boolean): Promise<void> {
  return invoke<void>("set_visible", { visible });
}

export function onDelta(cb: (d: Delta) => void): Promise<UnlistenFn> {
  return listen<Delta>("office://delta", (e) => cb(e.payload));
}

/** Rust reports window minimize/restore (WebView2 does not flip document.hidden). */
export function onMinimized(cb: (minimized: boolean) => void): Promise<UnlistenFn> {
  return listen<boolean>("office://minimized", (e) => cb(e.payload));
}

/** A Windows notification was clicked: the session to select, or null when unknown. */
export function onNotifyClick(cb: (sessionId: string | null) => void): Promise<UnlistenFn> {
  return listen<{ sessionId: string | null }>("office://notify-click", (e) => cb(e.payload?.sessionId ?? null));
}

/** Fase 1: «Dar por terminada». False when the core refused (it works or waits on a question or permission) or the id is unknown. */
export function dismissSession(sessionId: string): Promise<boolean> {
  return invoke<boolean>("dismiss_session", { sessionId });
}

/** ADR 0038: the same for a whole task (`PlaceView.id`): the core hides all of its sessions or none. */
export function dismissTask(placeId: string): Promise<boolean> {
  return invoke<boolean>("dismiss_task", { placeId });
}

/** Fase 1: the story of one session (ids and numbers; the chat lines are templates). Null when unknown. */
export function getStory(sessionId: string): Promise<StoryView | null> {
  return invoke<StoryView | null>("get_story", { sessionId });
}

/** N2: the definition of an agent in the installed plugin, read on demand (once per card opening, never per delta). */
export function getAgentCard(plugin: string | null, name: string): Promise<AgentCard> {
  return invoke<AgentCard>("get_agent_card", { plugin, name });
}

export type UsageAction = "card" | "pill" | "marker" | "tab" | "goto-claude";

/** Notes an intentional action in the usage log (ids only, never text). Never rejects. */
export function usageMark(what: UsageAction, sessionId?: string | null, tab?: string): Promise<void> {
  return invoke<void>("usage_mark", { what, sessionId: sessionId ?? null, tab: tab ?? null }).catch(() => {});
}

// codex: listen first, then ask for the current quota state.
export function getQuota(): Promise<QuotaUpdate> {
  return invoke<QuotaUpdate>("get_quota");
}

export function onQuota(cb: (update: QuotaUpdate) => void): Promise<UnlistenFn> {
  return listen<QuotaUpdate>("office://quota", (event) => cb(event.payload));
}

/** N5: one sample every 2 s while the window is visible. Nothing in the fixture. */
export function onResources(cb: (r: ResourceUsage) => void): Promise<UnlistenFn> {
  return listen<ResourceUsage>("office://resources", (e) => cb(e.payload));
}

// codex: opening a native quota notification scrolls to the account limit.
export function onQuotaClick(cb: () => void): Promise<UnlistenFn> {
  return listen("office://quota-click", cb);
}

// S8: read-only «Opciones»: one query and one event.
export function getOptionsStatus(): Promise<OptionsStatus> {
  return invoke<OptionsStatus>("get_options_status");
}

export function onOptionsChanged(cb: () => void): Promise<UnlistenFn> {
  return listen("office://options-changed", () => cb());
}

// S13: opt-in control. Commands reject with an `OptinError` object when they cannot write.
import type { ControlStatus, OptinPreview, UndoOutcome, UndoVariant } from "./types";

export function getControlStatus(): Promise<ControlStatus> {
  return invoke<ControlStatus>("get_control_status");
}

export function controlPreview(): Promise<OptinPreview> {
  return invoke<OptinPreview>("control_preview");
}

export function controlEnable(): Promise<ControlStatus> {
  return invoke<ControlStatus>("control_enable");
}

export function controlUndoPreview(): Promise<UndoVariant> {
  return invoke<UndoVariant>("control_undo_preview");
}

export function controlUndo(): Promise<UndoOutcome> {
  return invoke<UndoOutcome>("control_undo");
}

/** `picks[q]` are the chosen option indexes of question `q`. Rejects with a string. */
export function controlAnswer(sessionId: string, toolUseId: string, picks: number[][]): Promise<void> {
  return invoke<void>("control_answer", { sessionId, toolUseId, picks });
}

/** «Contestar en Claude»: frees the hook without deciding. */
export function controlRelease(sessionId: string, toolUseId: string): Promise<void> {
  return invoke<void>("control_release", { sessionId, toolUseId });
}

// S14: approve or reject a held permission, or send it to Claude without deciding.
export function controlDecide(sessionId: string, holdId: string, allow: boolean): Promise<void> {
  return invoke<void>("control_decide", { sessionId, holdId, allow });
}

export function controlReleasePerm(sessionId: string, holdId: string): Promise<void> {
  return invoke<void>("control_release_perm", { sessionId, holdId });
}

export function controlCheck(): Promise<ControlStatus> {
  return invoke<ControlStatus>("control_check");
}

export function controlRetry(): Promise<ControlStatus> {
  return invoke<ControlStatus>("control_retry");
}

export function onControl(cb: (s: ControlStatus) => void): Promise<UnlistenFn> {
  return listen<ControlStatus>("office://control", (e) => cb(e.payload));
}
