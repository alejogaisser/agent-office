// F10: pure motion functions (no three), shared by the scene and scripts/test-motion.mjs. Everything animated is a
// function of time quantized to 12 steps per second, so two captures on the same fake clock match byte for byte.

/** Seconds snapped down to the 1/12 s step (the F9 lesson: the fake clock drifts ±3 ms between runs). */
export function quantize(t: number): number {
  return Math.floor(t * 12) / 12;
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
 * Elevation of an island at `t`. `live` false (no ambient, reduced motion, «Mundo vivo» off) gives exactly 0, never
 * `floatLift(0)`: phase is 0 without the ambient and the island would stay shifted.
 */
export function islandLift(id: string, t: number, live: boolean): number {
  return live ? floatLift(id, t) : 0;
}

/** Lift of point `i` of `n` on a bridge between two islands: linear from one end's lift to the other's. */
export function routeLift(i: number, n: number, liftFrom: number, liftTo: number): number {
  return n <= 1 ? liftFrom : liftFrom + (liftTo - liftFrom) * (i / (n - 1));
}

/** Blocks that sway in the wind (vertex shader, near and mid detail). */
export const WIND_KINDS = ["leaves", "cherry", "goldleaf", "moss", "hedge", "flowers", "wheat"] as const;

/** Sway amplitude in blocks with «Mundo vivo» on. */
export const WIND_AMPLITUDE = 0.08;
/** Seconds of one gust. */
export const WIND_PERIOD = 2.6;

/** Horizontal sway of the block in cell (x, z) at `t`: the same formula as the shader, for tests and particles. */
export function windSway(x: number, z: number, t: number, amplitude = WIND_AMPLITUDE): number {
  return amplitude * Math.sin(2 * Math.PI * t / WIND_PERIOD + 0.35 * (x + z));
}
