// Fase 1 (C0): DEV-only fake backend. ipc.ts loads this module with a dynamic import only when
// `import.meta.env.DEV` and `?fixture=islas` are both present, so it never reaches the production build.
//
// `islas.ndjson` has one message per line: `{"t": ms, "snapshot": ...}` or `{"t": ms, "delta": ...}`.
// Every time field (startedAt, lastActivityAt, activitySince, atMs, since, updatedAt, closedAt, completedAt,
// resetsAt, generatedAt) is an offset in ms from the script start (the same basis as `t`); it becomes epoch ms here.
// Durations (workedMs, elapsedMs, sessionElapsedMs) are not shifted.
//
// Query: `fixture=islas`, `loop=1` (repeat), `speed=2` (play faster), `roles=1` (Fase 1.1: after the first run, each role
// is called a second time: `islas-roles.ndjson`, offsets from the same script start; 6 relays). The script is the one
// `simulate.mjs --scenario islas` plays (phases 1-6; `--repeat` plays the roles tail), plus `fixtureOnly` sibling legs
// the real data never has.
import raw from "./islas.ndjson?raw";
import rolesRaw from "./islas-roles.ndjson?raw";
import { Store } from "../store";
import type { Catalog, Delta, QuotaUpdate, Snapshot, StoryEvent, StoryView } from "../types";

interface Msg {
  t: number;
  snapshot?: Snapshot;
  delta?: Delta;
}

const TIME_KEYS = new Set([
  "startedAt", "lastActivityAt", "activitySince", "atMs", "since", "updatedAt", "closedAt", "completedAt", "resetsAt", "generatedAt",
]);
/** Quiet time after the last message before a `loop=1` run starts over. */
const LOOP_GAP_MS = 6000;
const SESSION_IDS = ["fx-islas", "fx-pausa"];

const query = new URLSearchParams(location.search);
const withRoles = query.get("roles") === "1";

const script: Msg[] = (withRoles ? `${raw}\n${rolesRaw}` : raw)
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => JSON.parse(l) as Msg)
  .sort((a, b) => a.t - b.t);

const loop = query.get("loop") === "1";
const speed = Math.min(20, Math.max(0.1, Number(query.get("speed")) || 1));

function shift<T>(v: T, base: number): T {
  if (Array.isArray(v)) return v.map((x) => shift(x, base)) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] = TIME_KEYS.has(k) && typeof x === "number" ? x + base : shift(x, base);
    }
    return out as T;
  }
  return v;
}

const listeners = new Set<(d: Delta) => void>();
const state = new Store();
let story: StoryEvent[] = [];
let timers: number[] = [];
let base = 0;
let started = false;

function emit(d: Delta): void {
  state.apply(d);
  if (d.story?.length) story.push(...d.story);
  for (const cb of [...listeners]) cb(d);
}

function snapshotAsDelta(s: Snapshot): Delta {
  return {
    sessionsUpserted: s.sessions.map((x) => ({ ...x, agents: [] })),
    sessionsRemoved: [],
    agentsUpserted: s.sessions.flatMap((x) => x.agents.map((a): [string, typeof a] => [x.id, a])),
    agentsRemoved: [],
    spawned: [],
    handoffs: [],
  };
}

function play(first: boolean): void {
  base = Date.now();
  story = [];
  const [head, ...rest] = script;
  const snap = shift(head.snapshot!, base);
  if (first) state.load(snap);
  else emit(snapshotAsDelta(snap));
  for (const m of rest) {
    timers.push(window.setTimeout(() => {
      if (m.snapshot) emit(snapshotAsDelta(shift(m.snapshot, base)));
      else if (m.delta) emit(shift(m.delta, base));
    }, m.t / speed));
  }
  if (loop) {
    const end = (script[script.length - 1].t + LOOP_GAP_MS) / speed;
    timers.push(window.setTimeout(() => {
      emit({ sessionsUpserted: [], sessionsRemoved: [...SESSION_IDS], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
      play(false);
    }, end));
  }
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  play(true);
}

function snapshotNow(): Snapshot {
  ensureStarted();
  return { generatedAt: Date.now(), sessions: structuredClone([...state.sessions.values()]), error: null };
}

function quota(): QuotaUpdate {
  const now = Date.now();
  return {
    revision: 1,
    snapshot: {
      status: "estimated", start: now - 3 * 3_600_000, resetsAt: now + 2 * 3_600_000,
      usage: { input: 380_000, cacheWrite: 120_000, cacheRead: 2_400_000, output: 90_000 },
      countedTenths: 6_000_000, estimatedPercent: 38, calibrationSamples: 3,
    },
    rankings: { sessions: [], agents: [], moreSessions: 0, moreAgents: 0 },
    threshold: 90,
    costs: null,
  };
}

const CATALOG: Catalog = { teams: [] };

/** Stands in for Tauri's `invoke`. Unknown commands reject so a missing stub is loud. */
export async function fixtureInvoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  switch (cmd) {
    case "get_snapshot": return snapshotNow();
    case "get_catalog": return CATALOG;
    case "get_ambient_fps": return 12;
    case "get_stale_after_minutes": return 60;
    case "get_finished_max_minutes": return 240;
    case "get_graphics_test_hour": return null;
    case "get_timeline": return null;
    case "get_session_flow": return null;
    case "get_usage_status": return { enabled: false, newSince: null, path: null };
    case "get_quota": return quota();
    case "get_story": {
      ensureStarted();
      const id = String(args?.sessionId ?? "");
      return { entries: story.filter((e) => e.sessionId === id), partial: false } satisfies StoryView;
    }
    case "get_options_status":
      return {
        notify: { permission: false, question: false, finished: false }, alertThresholdPct: null, lastDelivery: null,
        usage: { enabled: false, newSince: null, path: null }, usageFirstAt: null, usageRecent: [], ambientFps: 12,
      };
    case "get_control_status":
      return {
        state: "off", timeoutSec: 60, timeoutInvalid: false, activatedAt: 0, appStartedAt: 0, settingsPath: "", backupPath: "",
        portFile: "", hookExe: null, hookExeMissing: false, holds: [], readOnly: [], permHolds: [], permReadOnly: [], note: null, rev: 1,
      };
    case "dismiss_session": {
      const id = String(args?.sessionId ?? "");
      emit({ sessionsUpserted: [], sessionsRemoved: [id], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
      return true;
    }
    case "focus_claude": return "refused";
    case "usage_mark":
    case "set_visible":
    case "sync_window_state":
      return undefined;
    default:
      throw new Error(`fixture: comando sin stub: ${cmd}`);
  }
}

/** Stands in for Tauri's `listen`: only deltas ever arrive; every other event stays silent. */
export function fixtureListen(event: string, cb: (payload: unknown) => void): () => void {
  if (event !== "office://delta") return () => {};
  const fn = (d: Delta): void => cb(d);
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Stops the script (tests that reload the page do not need it; kept for symmetry). */
export function fixtureStop(): void {
  for (const t of timers) window.clearTimeout(t);
  timers = [];
  started = false;
}
