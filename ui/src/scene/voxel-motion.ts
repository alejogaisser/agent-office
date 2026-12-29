// F10: pure motion functions (no three), shared by the scene and scripts/test-motion.mjs. Everything animated is a
// function of time quantized to 12 steps per second, so two captures on the same fake clock match byte for byte.

/** Seconds snapped down to the 1/12 s step (the F9 lesson: the fake clock drifts ±3 ms between runs). */
export function quantize(t: number): number {
  return Math.floor(t * 12) / 12;
}

/** Steps per second of the world's phase: while something happens, and at rest with nobody walking (ADR 0065). */
export const PHASE_HZ = 12;
export const REST_HZ = 10;

/** The phase at `t` seconds in steps of `hz`; never before `shown`, the one on screen: the steps of the two paces do not match. */
export function phaseAt(t: number, hz: number, shown = 0): number {
  return Math.max(shown, Math.floor(t * hz) / hz);
}

/** The first step of `hz` after the phase on screen, in seconds, whatever the pace that one came from. */
export function nextStep(shown: number, hz: number): number {
  return (Math.floor(shown * hz + 1e-6) + 1) / hz;
}

/** Degrees per second of the automatic turn. */
export const AUTO_ORBIT_DEG_S = 3;

/** Azimuth in degrees after `elapsedMs` of automatic turn from `startDeg`. */
export function autoOrbitAngle(startDeg: number, elapsedMs: number): number {
  return startDeg + AUTO_ORBIT_DEG_S * Math.max(0, elapsedMs) / 1000;
}

// F10b · Living world. The islands float as whole groups; bridges, packets and labels follow them.

/** Highest float of an island above (and below) its rest height, in blocks. */
export const FLOAT_AMPLITUDE = 0.3;

/** Stable 0..1 number for a string (FNV-1a), the per-island seed of the float. */
export function hash01(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0) / 0x100000000;
}

/** Seconds of one float cycle for an island: 6 to 10 s, its own. */
export function floatPeriod(id: string): number {
  return 6 + 4 * hash01(id);
}

/** Float of an island at `t` seconds (already quantized): ±FLOAT_AMPLITUDE on its own period and phase. */
export function floatLift(id: string, t: number): number {
  return FLOAT_AMPLITUDE * Math.sin(2 * Math.PI * (t / floatPeriod(id) + hash01(id + "φ")));
}

/**
 * Elevation of an island at `t`. `live` false (no ambient, reduced motion, «Mundo vivo» off) gives exactly 0 float,
 * never `floatLift(0)`: phase is 0 without the ambient and the island would stay shifted. F10d: `event` adds the rise
 * and the sink (float + rise + sink).
 */
export function islandLift(id: string, t: number, live: boolean, event = 0): number {
  return (live ? floatLift(id, t) : 0) + event;
}

/**
 * fixes-e: the clocks of one frame, the single place that says what «Mundo vivo» and «Personajes» stop. `phase` is the
 * ambient clock (lanterns, windows, amethyst, the work cube); `world` the clock of the water and the sky's clouds
 * (0 with the world off, so the falls stand in one pose); `wind` the leaves' sway; `live` the float, the spray and the
 * wind; `agents` the characters. `hz` is the pace of the steps and `shown` the phase on screen, which never goes back.
 */
export function worldClocks(now: number, animated: boolean, prefs: { world: boolean; agents: boolean }, hz = PHASE_HZ, shown = 0):
  { phase: number; world: number; wind: number; live: boolean; agents: boolean } {
  const phase = animated ? phaseAt(now / 1000, hz, shown) : 0;
  const live = animated && prefs.world;
  return { phase, world: live ? phase : 0, wind: live ? WIND_AMPLITUDE : 0, live, agents: animated && prefs.agents };
}

/** Lift of point `i` of `n` on a bridge between two islands: linear from one end's lift to the other's. */
export function routeLift(i: number, n: number, liftFrom: number, liftTo: number): number {
  return n <= 1 ? liftFrom : liftFrom + (liftTo - liftFrom) * (i / (n - 1));
}

/** Blocks that sway in the wind (vertex shader, near and mid detail). Not the moss: it lies on the rock, and moving it opened cracks. */
export const WIND_KINDS = ["leaves", "cherry", "goldleaf", "orangeleaf", "blossom", "hedge", "flowers", "wheat"] as const;

/** Sway amplitude in blocks with «Mundo vivo» on. */
export const WIND_AMPLITUDE = 0.08;
/** Seconds of one gust. */
export const WIND_PERIOD = 2.6;

/** Horizontal sway of the block in cell (x, z) at `t`: the same formula as the shader, for tests and particles. */
export function windSway(x: number, z: number, t: number, amplitude = WIND_AMPLITUDE): number {
  return amplitude * Math.sin(2 * Math.PI * t / WIND_PERIOD + 0.35 * (x + z));
}

// F10d · Events. Each one has a fixed length and ends with nothing left to draw (D12). Progress is a function of the
// time since the event started, snapped to the same 1/12 s steps as the rest of the animation (rounded, not floored,
// so an event ends within ±42 ms of its length instead of up to 83 ms late).

/** A new island rises this many blocks from below over RISE_MS (the 0028 cut reveal still plays on top). */
export const RISE_MS = 1400;
export const RISE_DEPTH = 18;
/** Dust lingers this long after the island arrives. */
export const DUST_MS = 600;
/** A messenger bird carries the packet along the bridge in this long (was 630 ms for the bare packet). */
export const TRAVEL_MS = 1100;
/** Sparkles where a returned packet lands. */
export const SPARKLE_MS = 700;
/** A finished island sinks SINK blocks over SINK_MS and dims; back to work, it rises again over REVIVE_MS. */
export const SINK_MS = 900;
export const SINK = 1.2;
export const REVIVE_MS = 600;

/** Elapsed seconds snapped to the nearest 1/12 s step (an event then ends within half a step of its length). */
export function eventStep(seconds: number): number {
  return Math.round(seconds * 12) / 12;
}

/** 0..1 progress of an event that started at `start` and lasts `ms`; `-Infinity` (jumped to its end) gives 1. */
export function eventProgress(start: number, now: number, ms: number): number {
  if (start === -Infinity) return 1;
  return Math.min(1, Math.max(0, eventStep((now - start) / 1000) * 1000 / ms));
}

const easeOut = (p: number) => 1 - (1 - p) ** 3;
const easeInOut = (p: number) => p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;

/** Rise of a new island under its float: −RISE_DEPTH at the start, 0 from RISE_MS on (and with no rise). */
export function riseLift(start: number | null, now: number): number {
  return start === null ? 0 : -RISE_DEPTH * (1 - easeOut(eventProgress(start, now, RISE_MS)));
}

/** Sink of a finished island: 0 until `doneAt`, −SINK after SINK_MS; `-Infinity` is already sunk (seen done). */
export function sinkLift(doneAt: number | null, now: number): number {
  return doneAt === null ? 0 : -SINK * easeInOut(eventProgress(doneAt, now, SINK_MS));
}

/** An island's done state: when it sank, when it came back to work and from what depth. */
export interface MarkState { doneAt: number | null; reviveAt: number | null; from: number }

/**
 * Next done state of an island. `wasDone` undefined means first seen: already done starts sunk with no animation.
 * `animate` false (reduced motion, no ambient) jumps every change to its end.
 */
export function markEvent(prev: MarkState | undefined, wasDone: boolean | undefined, done: boolean, now: number,
  animate: boolean): MarkState {
  const start = animate ? now : -Infinity;
  if (wasDone === undefined || !prev) return { doneAt: done ? -Infinity : null, reviveAt: null, from: 0 };
  if (done && !wasDone) return { doneAt: start, reviveAt: null, from: 0 };
  if (!done && wasDone) return { doneAt: null, reviveAt: start, from: markLift(prev, now) };
  return prev;
}

/** Lift from the done state: the sink, or the way back up from the depth it had when it went back to work. */
export function markLift(state: MarkState | undefined, now: number): number {
  if (!state) return 0;
  if (state.doneAt !== null) return sinkLift(state.doneAt, now);
  if (state.reviveAt === null) return 0;
  return state.from * (1 - easeOut(eventProgress(state.reviveAt, now, REVIVE_MS)));
}

/** 0 (working tint) to 1 (dormant tint), following the sink and the way back. */
export function markDim(state: MarkState | undefined, now: number): number {
  return Math.min(1, Math.max(0, -markLift(state, now) / SINK));
}

/** True while a sink or a revive is still moving. */
export function markMoving(state: MarkState | undefined, now: number): boolean {
  if (!state) return false;
  if (state.doneAt !== null) return eventProgress(state.doneAt, now, SINK_MS) < 1;
  return state.reviveAt !== null && eventProgress(state.reviveAt, now, REVIVE_MS) < 1;
}
