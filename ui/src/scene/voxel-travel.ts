import { Vector3 } from "three";
import type { TravelDir } from "../world-api";
import type { CameraPose } from "./voxel-camera";
import { lateralAxis } from "./voxel-pan";

// N7: the timeline of a trip between sessions (sube, nubes, baja), a pure function of time so it can be tested offline.
// `out`: the camera rises and slides toward the side of the arrow while the cloud bank comes in (cover 0 → 1).
// `hold`: cover 1, the world is swapped and finished under the clouds. `in`: the camera starts on the opposite side,
// high up, and comes down onto the overview of the other session while the clouds open.

export const TRAVEL_OUT_MS = 520;
/** The clouds stay closed at least this long, and as long as the new world is not ready, up to the maximum. */
export const TRAVEL_HOLD_MIN_MS = 100;
export const TRAVEL_HOLD_MAX_MS = 1500;
export const TRAVEL_IN_MS = 700;
/** Sideways slide and rise, as a share of the camera distance, so it reads the same at any zoom. */
export const TRAVEL_SLIDE = 0.55;
export const TRAVEL_RISE = 0.30;
/** Under the clouds: instances compiled and signs measured per frame, and the slice of layout work per frame (ms). */
export const TRAVEL_COMPILES_PER_FRAME = 6;
export const TRAVEL_LABELS_PER_FRAME = 4;
export const TRAVEL_PREP_SLICE_MS = 4;

export interface Trip {
  dir: TravelDir;
  outStart: number;
  /** The cover (and the camera offsets) the trip starts from: not 0 when it chains onto another trip. */
  outFrom: number;
  outSlide?: number;
  outRise?: number;
  /** Set by the scene when the world is swapped. */
  swapAt: number | null;
  /** Set by `tripPhase` the first time the hold is over. */
  inStart: number | null;
}

export type TripPhase = "out" | "hold" | "in" | "done";

export interface TripState {
  phase: TripPhase;
  /** 0 clear, 1 the whole screen is cloud. */
  cover: number;
  /** Signed, as a share of the camera distance: positive is screen right. */
  slide: number;
  /** Camera rise as a share of the camera distance. */
  rise: number;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (u: number) => u * u * (3 - 2 * u);

/** When the clouds close: the end of `out`. */
export const tripHoldStart = (trip: Trip): number => trip.outStart + TRAVEL_OUT_MS;

/**
 * The state of the trip at `now`. `ready` says the new world is drawn and measured under the clouds. When the hold is
 * over for the first time, this call records `trip.inStart = now` (the only mutation), and from then on `in` runs by itself.
 */
export function tripPhase(trip: Trip, now: number, ready: boolean): TripState {
  const holdStart = tripHoldStart(trip);
  if (trip.inStart === null) {
    if (now < holdStart) {
      const e = smooth(clamp01((now - trip.outStart) / TRAVEL_OUT_MS));
      const target = trip.dir * TRAVEL_SLIDE;
      return {
        phase: "out",
        cover: trip.outFrom + (1 - trip.outFrom) * e,
        slide: (trip.outSlide ?? 0) + (target - (trip.outSlide ?? 0)) * e,
        rise: (trip.outRise ?? 0) + (TRAVEL_RISE - (trip.outRise ?? 0)) * e,
      };
    }
    const held = now - holdStart;
    if (held < TRAVEL_HOLD_MIN_MS || (!ready && held < TRAVEL_HOLD_MAX_MS)) {
      return { phase: "hold", cover: 1, slide: trip.dir * TRAVEL_SLIDE, rise: TRAVEL_RISE };
    }
    trip.inStart = now;
  }
  const u = clamp01((now - trip.inStart) / TRAVEL_IN_MS);
  if (u >= 1) return { phase: "done", cover: 0, slide: 0, rise: 0 };
  const e = 1 - (1 - u) ** 3;
  // The clouds open before the camera stops: gone at 70 % of the way.
  return {
    phase: "in",
    cover: 1 - smooth(clamp01(u / 0.7)),
    slide: -trip.dir * TRAVEL_SLIDE * (1 - e) + 0,
    rise: TRAVEL_RISE * (1 - e),
  };
}

/** `pose` moved `slide` sideways (along screen right, flat) and `rise` up, both as shares of the camera distance. */
export function tripOffset(pose: CameraPose, slide: number, rise: number): CameraPose {
  const d = pose.offset.length();
  const right = lateralAxis(pose.target.clone().add(pose.offset), pose.target);
  return {
    target: pose.target.clone().addScaledVector(right, slide * d),
    offset: pose.offset.clone().add(new Vector3(0, rise * d, 0)),
  };
}
