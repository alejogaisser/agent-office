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
