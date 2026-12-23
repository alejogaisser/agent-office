// N7: which sessions get an arrow at the edge of the window, where, and with what state. Pure: no DOM, no scene.
// The name on an arrow comes from `sessionNames()` only (never `SessionView.title`, which can carry a prompt,
// and never `waitDetail`). `EdgeInput` is the contract for N8: another source only has to build these inputs.
import { sessionNames } from "./session-name";
import { informs, toolLabel } from "./session-presentation";
import type { SessionView } from "./types";
import type { TravelDir } from "./world-api";

/** `idle` is not shown as an arrow: it only keeps its place in the order (the selected session may be one). */
export type EdgeState = "permission" | "question" | "working" | "paused" | "unknown" | "idle";

export interface EdgeInput {
  id: string;
  title: string;
  detail: string;
  startedAt: number;
  state: EdgeState;
  /** N8B-B2: the id of the tool the session comes from (`""` without one); the order and the sides do not depend on it. */
  source: string;
  /** The name of that tool, as the arrow shows it. */
  toolLabel: string;
}

export interface EdgeArrow {
  sessionId: string;
  title: string;
  detail: string;
  state: EdgeState;
  stateText: string;
  side: "left" | "right";
  /** N8B-B2: as in `EdgeInput`; `aria` does not name the tool (edge-arrows.ts adds it). */
  source: string;
  toolLabel: string;
  /** 0 = the nearest to the selected session. */
  rank: number;
  blink: boolean;
  aria: string;
}

export interface EdgeModel {
  visible: boolean;
  left: EdgeArrow[];
  right: EdgeArrow[];
  moreLeft: number;
  moreRight: number;
  /** The first session hidden behind «+N» of each side (where «+N» travels); null without «+N». */
  moreLeftId: string | null;
  moreRightId: string | null;
  moreBlinkLeft: boolean;
  moreBlinkRight: boolean;
  /** Every known session id by `startedAt` then `id`, hidden ones included (for `travelDir`). */
  order: string[];
}

export const EDGE_MAX_PER_SIDE = 3;

const STATE_TEXT: Record<EdgeState, string> = {
  permission: "pide permiso",
  question: "pregunta",
  working: "trabajando",
  paused: "en pausa",
  unknown: "sin dato de estado",
  idle: "inactiva",
};

function stateOf(s: SessionView): EdgeState {
  if (s.stale || s.status === "closed") return "idle";
  if (s.wait?.reason === "finished") return "paused";
  if (s.wait?.reason === "permission") return "permission";
  if (s.wait?.reason === "question") return "question";
  if (s.wait) return "question";
  if (!informs(s, "status")) return "unknown"; // whatever `status` says: it is not this tool's to say
  if (s.status === "working") return "working";
  return "idle";
}

/** One input per session: the ones the hotbar listed (working, waiting, paused) have a state; the rest are `idle`. */
export function edgeInputs(sessions: Iterable<SessionView>): EdgeInput[] {
  const all = [...sessions];
  const names = sessionNames(all);
  return all.map((s) => {
    const name = names.get(s.id)!;
    return { id: s.id, title: name.title, detail: name.detail, startedAt: s.startedAt, state: stateOf(s), source: s.tool?.id ?? "", toolLabel: toolLabel(s) };
  });
}

const empty = (order: string[]): EdgeModel => ({
  visible: false, left: [], right: [], moreLeft: 0, moreRight: 0, moreLeftId: null, moreRightId: null,
  moreBlinkLeft: false, moreBlinkRight: false, order,
});

function arrow(input: EdgeInput, side: "left" | "right", rank: number): EdgeArrow {
  const stateText = STATE_TEXT[input.state];
  const who = input.detail ? `${input.title} (${input.detail})` : input.title;
  return {
    sessionId: input.id, title: input.title, detail: input.detail, state: input.state, stateText, side, rank, source: input.source, toolLabel: input.toolLabel,
    blink: input.state === "permission", aria: `Ir a la sesión ${who}: ${stateText}`,
  };
}

/** Sessions go in a line by start (oldest left, newest right) around the selected one. */
export function edgeModel(inputs: EdgeInput[], selectedId: string | null): EdgeModel {
  const sorted = [...inputs].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  const order = sorted.map((i) => i.id);
  const at = selectedId === null ? -1 : order.indexOf(selectedId);
  if (at < 0) return empty(order);
  const shown = (i: EdgeInput): boolean => i.state !== "idle";
  const older = sorted.slice(0, at).filter(shown).reverse(); // nearest first
  const newer = sorted.slice(at + 1).filter(shown);
  const side = (list: EdgeInput[], name: "left" | "right") => {
    const head = list.slice(0, EDGE_MAX_PER_SIDE).map((input, rank) => arrow(input, name, rank));
    const rest = list.slice(EDGE_MAX_PER_SIDE);
    return { head, more: rest.length, moreId: rest[0]?.id ?? null, blink: rest.some((i) => i.state === "permission") };
  };
  const l = side(older, "left");
  const r = side(newer, "right");
  return {
    visible: l.head.length + r.head.length > 0,
    left: l.head, right: r.head, moreLeft: l.more, moreRight: r.more, moreLeftId: l.moreId, moreRightId: r.moreId,
    moreBlinkLeft: l.blink, moreBlinkRight: r.blink, order,
  };
}

/** Side of the journey: 1 toward newer sessions (right), -1 toward older ones; 1 when either is unknown. */
export function travelDir(order: string[], fromId: string, toId: string): TravelDir {
  const from = order.indexOf(fromId);
  const to = order.indexOf(toId);
  if (from < 0 || to < 0) return 1;
  return to < from ? -1 : 1;
}

/** The nearest session of that side (the first hidden one when no arrow is visible); null at the extreme. */
export function adjacent(m: EdgeModel, side: "left" | "right"): string | null {
  const arrows = side === "left" ? m.left : m.right;
  return arrows[0]?.sessionId ?? (side === "left" ? m.moreLeftId : m.moreRightId);
}

/** Up to `n` visible neighbours, right and left alternating, the nearest first. */
export function neighbors(m: EdgeModel, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < n && (i < m.right.length || i < m.left.length); i++) {
    if (i < m.right.length && out.length < n) out.push(m.right[i].sessionId);
    if (i < m.left.length && out.length < n) out.push(m.left[i].sessionId);
  }
  return out;
}
