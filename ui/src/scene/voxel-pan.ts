// ADR 0058: how the camera moves over the world, pure: the limit, the drag, the two fingers, the wheel and the keys. index.ts wires it.
import { MathUtils, Vector3 } from "three";
import type { DragAction } from "../motion-prefs";
import { FIELD_OF_VIEW, islandBox } from "./voxel-camera";
import type { Island, Route } from "./voxel-layout";

/** How far (cells) past the outermost islands the middle of the view may go. */
export const EDGE = 40;
/** A pointer that travels more than this (px) from where it was pressed drags; less than this is a click. */
export const DRAG_SLOP = 5;
/** Of the circle of ground that is in the frame whatever the heading, the share in which an island has to be. */
const SIGHT = 0.85;
/** Of an island, what counts as being on it, as an ellipse: the corners of its box are empty and its coast is uneven. */
const CORE = 0.72;
/** From low down, the ground runs away from the pointer: it moves at most this many times what it would seen from above. */
const DEPTH_GAIN_MAX = 3;
const TANGENT = Math.tan(MathUtils.degToRad(FIELD_OF_VIEW / 2));

export interface Eye { position: Vector3; target: Vector3 }
/** A move over the plan (x/z). */
export interface Shift { x: number; z: number }
/** Pixels, as a drag gives them: right and down are positive. */
export interface Pixels { x: number; y: number }
export interface PanRect { minX: number; maxX: number; minZ: number; maxZ: number }
/** Where the middle of the view may be: inside `box`, and near one of `cores`, an ellipse in the middle of each island. */
export interface PanArea { cores: (Shift & { halfX: number; halfZ: number })[]; box: PanRect }

/** The area of the islands, team hubs and Main included; with none, around the origin. */
export function panArea(islands: Iterable<Island>): PanArea {
  const cores: PanArea["cores"] = [], box: PanRect = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const island of islands) {
    const { min, max } = islandBox(island), { x, z } = island.center;
    cores.push({ x, z, halfX: (max.x - min.x) / 2 * CORE, halfZ: (max.z - min.z) / 2 * CORE });
    box.minX = Math.min(box.minX, min.x - EDGE);
    box.maxX = Math.max(box.maxX, max.x + EDGE);
    box.minZ = Math.min(box.minZ, min.z - EDGE);
    box.maxZ = Math.max(box.maxZ, max.z + EDGE);
  }
  return cores.length ? { cores, box } : { cores: [{ x: 0, z: 0, halfX: 1, halfZ: 1 }], box: { minX: -EDGE, maxX: EDGE, minZ: -EDGE, maxZ: EDGE } };
}

/**
 * The ground in the middle of the view, how far it is and the sine of the elevation. The target of the overview can be over or
 * under the ground, and there what is seen in the middle is another place.
 */
export function groundPoint({ position, target }: Eye): Shift & { distance: number; sine: number } {
  const x = target.x - position.x, z = target.z - position.z, away = Math.max(1e-6, position.distanceTo(target));
  const sine = (position.y - target.y) / away, distance = position.y / sine;
  if (!(sine > 0.05 && distance >= 1)) return { x: target.x, z: target.z, distance: away, sine: Math.max(0.05, sine) };
  return { x: position.x + x / away * distance, z: position.z + z / away * distance, distance, sine };
}

/** Going around an island, a target this near the ground is as good as on it: a flight to an island ends on the island, over it or under it. */
const NEAR_GROUND = 10;

/**
 * Where the target goes when a hand takes the camera: to the ground in the middle of the view, that does not change, and everything
 * turns around it. Around one over or under the ground, though by little, the middle would slip. Null: it stays where it is.
 * `aroundIsland`: the camera had flown to one island, and it is around the island that it turns.
 */
export function handTarget(eye: Eye, aroundIsland: boolean): (Shift & { distance: number }) | null {
  if (Math.abs(eye.target.y) <= (aroundIsland ? NEAR_GROUND : 1e-6)) return null;
  const { x, z, distance } = groundPoint(eye);
  return { x, z, distance };
}

/** The radius of the largest circle of ground, around the middle of the view, that is whole in the frame. */
export function sightReach(distance: number, sine: number, aspect: number): number {
  const cosine = Math.sqrt(Math.max(0, 1 - sine * sine)), across = TANGENT * aspect;
  return distance * Math.min(TANGENT / (sine + TANGENT * cosine), across / Math.hypot(1, across * cosine));
}

/**
 * What of the move `by` can be done without losing the islands: the middle of the view stays in the area, and so near an island that
 * it is in the frame whatever the heading. Without `by` it says how much the view has to move to be there already.
 */
export function keepInSight({ cores, box }: PanArea, eye: Eye, aspect: number, by: Shift = { x: 0, z: 0 }): Shift {
  const at = groundPoint(eye), reach = SIGHT * sightReach(at.distance, at.sine, aspect);
  const wantX = at.x + by.x, wantZ = at.z + by.z;
  let x = MathUtils.clamp(wantX, box.minX, box.maxX), z = MathUtils.clamp(wantZ, box.minZ, box.maxZ);
  let near = Infinity, nearX = 0, nearZ = 0;
  for (const core of cores) {
    // the point of the ellipse on the way to its middle
    const dx = x - core.x, dz = z - core.z, inside = Math.min(1, 1 / Math.max(1e-9, Math.hypot(dx / core.halfX, dz / core.halfZ)));
    const apart = Math.hypot(dx, dz) * (1 - inside);
    if (apart < near) [near, nearX, nearZ] = [apart, core.x + dx * inside, core.z + dz * inside];
  }
  if (near > reach) {
    x = nearX + (x - nearX) * reach / near;
    z = nearZ + (z - nearZ) * reach / near;
  }
  // rounding must not move a camera that is in its place
  return Math.hypot(x - wantX, z - wantZ) < 1e-9 ? by : { x: x - at.x, z: z - at.z };
}

/**
 * What the camera lacks to be at the limit, and how far the ground in the middle of the view was. `cut`: a hand cut a flight there.
 * `paying`: a zoom has begun to pay it.
 */
export type Owed = Shift & { distance: number; cut: boolean; paying: boolean };

/** What is owed from here; null: it is in its place. */
export function owedAt(area: PanArea, eye: Eye, aspect: number, cut = false): Owed | null {
  const { x, z } = keepInSight(area, eye, aspect);
  return Math.hypot(x, z) > 1e-6 ? { x, z, distance: groundPoint(eye).distance, cut, paying: false } : null;
}

/** How many blocks of what is owed the first step of zoom pays at the most. */
const FIRST_PAID = 1;

/**
 * The same, when the camera is where no gesture put it: `owed` is how far that left it from the limit (`owedAt`). No gesture pays it at
 * once: it goes on as if the camera was where it should be, and what is owed only gets less. Nearer, it gets less with the distance, and
 * what was in sight stays in sight. Where a hand cut a flight a zoom or a turn moves nothing, and it is counted again: the way back
 * waits for the hand to let go.
 */
export function keepOwed(area: PanArea, eye: Eye, aspect: number, owed: Owed | null, by?: Shift): { by: Shift; owed: Owed | null } {
  if (!owed) return { by: keepInSight(area, eye, aspect, by), owed };
  if (!by && owed.cut) return { by: { x: 0, z: 0 }, owed: owedAt(area, eye, aspect, true) };
  const from = ({ position, target }: Eye, { x, z }: Shift): Eye => {
    const add = new Vector3(x, 0, z);
    return { position: position.clone().add(add), target: target.clone().add(add) };
  };
  const { distance } = groundPoint(eye), all = Math.hypot(owed.x, owed.z), paid = by ? 0 : Math.min(owed.paying ? 1 : FIRST_PAID / all, Math.max(0, 1 - distance / owed.distance));
  const { x, z } = keepInSight(area, from(eye, owed), aspect, by), step = { x: x + owed.x * paid, z: z + owed.z * paid };
  // a turn changes the distance by its rounding, and that is no zoom
  const rest = owedAt(area, from(eye, step), aspect), left = all * (1 - paid);
  if (!rest) return { by: step, owed: null };
  const share = Math.hypot(rest.x, rest.z) < left ? rest : { x: owed.x * (1 - paid), z: owed.z * (1 - paid) };
  return { by: step, owed: { x: share.x, z: share.z, distance, cut: owed.cut, paying: owed.paying || paid > 1e-9 } };
}

/** Screen right, flat on the plane. */
export function lateralAxis(position: Vector3, target: Vector3): Vector3 {
  const fx = target.x - position.x, fz = target.z - position.z, len = Math.hypot(fx, fz);
  if (len < 1e-9) return new Vector3(1, 0, 0);
  return new Vector3(-fz / len, 0, fx / len);
}

/** The move that carries the ground in the middle of the view `x`, `y` pixels over the screen, as if it was held. */
export function dragShift({ x, y }: Pixels, eye: Eye, height: number): Shift {
  const { distance, sine } = groundPoint(eye), cell = 2 * TANGENT * distance / Math.max(1, height);
  const right = lateralAxis(eye.position, eye.target), ahead = y * cell * Math.min(DEPTH_GAIN_MAX, 1 / sine);
  return { x: right.z * ahead - right.x * x * cell, z: -right.x * ahead - right.z * x * cell };
}

/** Whether a drag turns the camera (true) or moves the map (false); null: that button does neither. A modifier swaps them. */
export function dragTurns(button: number, modified: boolean, drag: DragAction): boolean | null {
  if (button !== 0 && button !== 2) return null;
  return ((button === 0) === (drag === "turn")) !== modified;
}

// --- the glide after letting go ---

const GLIDE_MS = 180;
/** A pointer still for this long before letting go was put down, not thrown. */
const THROW_MS = 80;
const GLIDE_MIN = 0.02, GLIDE_MAX = 4;

export interface DragStep extends Pixels { at: number }

/** Adds a step to the trail of a drag, that only keeps what `releaseSpeed` looks at. */
export function trailOf(trail: readonly DragStep[], step: DragStep): DragStep[] {
  return [...trail.filter(({ at }) => step.at - at <= THROW_MS), step];
}

/** The speed (px/ms) of a drag when it is let go, or null when it was still. */
export function releaseSpeed(trail: readonly DragStep[], now: number): Pixels | null {
  const recent = trail.filter(({ at }) => now - at <= THROW_MS);
  if (recent.length < 2) return null;
  const span = Math.max(8, now - recent[0].at);
  // the first one says how far it had come before
  const x = recent.slice(1).reduce((sum, step) => sum + step.x, 0) / span, y = recent.slice(1).reduce((sum, step) => sum + step.y, 0) / span;
  const speed = Math.hypot(x, y), most = Math.min(1, GLIDE_MAX / speed);
  return speed < GLIDE_MIN ? null : { x: x * most, y: y * most };
}

/** `ms` more of a glide: the pixels it covers and the speed that is left, null at the end. */
export function glideStep(speed: Pixels, ms: number): { by: Pixels; speed: Pixels | null } {
  const left = Math.exp(-ms / GLIDE_MS), covered = GLIDE_MS * (1 - left), next = { x: speed.x * left, y: speed.y * left };
  return { by: { x: speed.x * covered, y: speed.y * covered }, speed: Math.hypot(next.x, next.y) < GLIDE_MIN ? null : next };
}

// --- the keyboard ---

/** Held down, a key crosses the height of the window in a second. */
const KEY_HEIGHTS_PER_MS = 1 / 1000;
const KEY_TURN_PER_MS = MathUtils.degToRad(90) / 1000, KEY_TILT_PER_MS = MathUtils.degToRad(45) / 1000;
/** The shortest press moves for this long, or it would not be seen. */
export const KEY_TAP_MS = 50;
/** With reduced motion every press is one step, at once, as long as this much of a held key. */
export const KEY_STEP_MS = 110;

const DIRECTIONS: Record<string, readonly [x: number, y: number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1], KeyA: [-1, 0], KeyD: [1, 0], KeyW: [0, 1], KeyS: [0, -1],
};
/** Where a key goes (right and ahead are positive): the arrows by what they say, WASD by its place on the keyboard; null for any other. */
export const keyDirection = ({ key, code }: { key: string; code: string }): readonly [number, number] | null =>
  DIRECTIONS[key] ?? (code.startsWith("Key") ? DIRECTIONS[code] : undefined) ?? null;

/** The sum of the keys held, no faster in diagonal. */
export function heading(held: Iterable<readonly [number, number]>): readonly [number, number] | null {
  let x = 0, y = 0;
  for (const [dx, dy] of held) [x, y] = [x + dx, y + dy];
  [x, y] = [Math.sign(x), Math.sign(y)];
  const length = Math.hypot(x, y);
  return length ? [x / length, y / length] : null;
}

/** `ms` of keys held towards `to`, as the drag that does the same. */
export const keyDrag = ([x, y]: readonly [number, number], ms: number, height: number): Pixels =>
  ({ x: -x * KEY_HEIGHTS_PER_MS * ms * height || 0, y: y * KEY_HEIGHTS_PER_MS * ms * height });

/** `ms` of keys held towards `to`, turning: what the azimuth and the polar angle change, in radians. */
export const keyTurn = ([x, y]: readonly [number, number], ms: number): { theta: number; phi: number } =>
  ({ theta: -x * KEY_TURN_PER_MS * ms || 0, phi: -y * KEY_TILT_PER_MS * ms || 0 });

// --- the wheel and the two fingers ---

/** Events of the same swipe come closer together than this. */
export const SWIPE_MS = 150;
const NOTCH = 120;
/** Pixels of a line of the wheel, in units of `wheelDeltaY` (100 px for 3 lines and 120): Windows scrolls a whole number of them per notch. */
const LINE = 3.6;
/** The parts of a notch that a fine wheel gives are not smaller than this one of 120; the first steps of two fingers are. */
const FINE_MIN = 8;
/** Told to zoom always, the first pixels of a swipe do not say yet whether it goes up or to a side. */
const LEAN = 4;

export interface WheelInput {
  deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean;
  /** Not in the standard, but WebView2 has it: 120 for each notch of a wheel, whatever the scale of Windows and the lines per notch. */
  wheelDeltaY?: number;
  /** The scale of Windows (`devicePixelRatio`): `deltaY` comes divided by it. */
  scale?: number;
  at: number;
}
/** What a gesture does. `x`, `y`: how far it has gone; `over`: the next event starts another one. */
export interface WheelSwipe { kind: "move" | "zoom"; at: number; x: number; y: number; over: boolean }

/**
 * Whether a step comes from the wheel of a mouse. Whole notches, or parts of one in a wheel of high resolution: these are a round part
 * of 120 and scroll a whole number of lines, while a touchpad gives any number, the same in pixels as in `wheelDeltaY`.
 */
function fromMouse({ deltaX, deltaY, deltaMode, wheelDeltaY, scale = 1 }: WheelInput): boolean {
  if (deltaX) return false;
  if (deltaMode !== 0) return true;
  const px = Math.abs(deltaY), units = Math.abs(wheelDeltaY ?? 0);
  if (!units) return px >= 50;
  if (units % NOTCH === 0) return true;
  if (Math.abs(units - px) < 1 || Math.abs(units - px * scale) < 1) return false;
  const lines = px * scale * LINE / units;
  let part = NOTCH, rest = units; // the greatest that divides both
  while (rest) [part, rest] = [rest, part % rest];
  return part >= FINE_MIN && lines > 0.9 && Math.abs(lines - Math.round(lines)) < 0.02;
}

/**
 * Windows sends the touchpad and the wheel of a mouse as the same event. Two fingers move the map, a wheel zooms, and a pinch, that
 * comes with `ctrlKey`, always zooms. The first event of a gesture says which one it is, and it goes on like that until it ends:
 * nothing is kept to look at it later. `last` is what this gave for the event before. With `zooms`, what goes up or down zooms,
 * whatever it comes from, and only what goes to a side moves.
 */
export function readWheel(last: WheelSwipe | null, input: WheelInput, zooms = false): WheelSwipe {
  const { deltaX, deltaY, ctrlKey, at } = input, going = last && !last.over && at - last.at <= SWIPE_MS ? last : null;
  if (ctrlKey) return { kind: "zoom", at, x: 0, y: 0, over: true };
  if (!deltaX && !deltaY) return going ? { ...going, at } : { kind: "zoom", at, x: 0, y: 0, over: true };
  const x = (going?.x ?? 0) + Math.abs(deltaX), y = (going?.y ?? 0) + Math.abs(deltaY);
  if (going && !(zooms && going.x + going.y <= LEAN)) {
    // to a side there is no zoom: going on like that does not make the gesture longer, and what comes after it is another one
    return going.kind === "zoom" && !deltaY ? going : { ...going, at, x, y };
  }
  return { kind: (zooms ? y >= x : fromMouse(input)) ? "zoom" : "move", at, x, y, over: false };
}

// --- the zone of N6 ---
// ADR 0058 replaced it as the limit of the camera. The overview (voxel-layout.ts, ADR 0063) still weighs with it how much room it
// leaves to either side, and the places it chooses would change without it.

const PAN_REACH = 10;
/** A step to a side as a share of the camera distance. */
export const PAN_KEY_STEP = 0.1;
/** A bridge enters the zone as at most this many straight pieces of its curve. */
const SEGMENTS_PER_ROUTE = 12;

/** A piece of bridge on the plan (x/z). */
export interface PanSegment { ax: number; az: number; bx: number; bz: number }
/** The allowed zone: every point within `PAN_REACH` of a rectangle (island) or a segment (bridge). */
export interface PanZone { rects: PanRect[]; segments: PanSegment[] }

/** The plan view of every island box (hubs and Main included); with no islands, a null rectangle at the origin. */
export function panRects(islands: Iterable<Island>): PanRect[] {
  const rects = [...islands].map((island) => {
    const box = islandBox(island);
    return { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z };
  });
  return rects.length > 0 ? rects : [{ minX: 0, maxX: 0, minZ: 0, maxZ: 0 }];
}

/** The plan view of every bridge: its points thinned to at most `SEGMENTS_PER_ROUTE` pieces, ends always kept. */
export function panSegments(routes: Iterable<Route>): PanSegment[] {
  const out: PanSegment[] = [];
  for (const { points } of routes) {
    if (points.length < 2) continue;
    const pieces = Math.min(SEGMENTS_PER_ROUTE, points.length - 1);
    let prev = points[0];
    for (let i = 1; i <= pieces; i++) {
      const next = points[Math.round(i * (points.length - 1) / pieces)];
      out.push({ ax: prev.x, az: prev.z, bx: next.x, bz: next.z });
      prev = next;
    }
  }
  return out;
}

export function panZone(islands: Iterable<Island>, routes: Iterable<Route> = []): PanZone {
  return { rects: panRects(islands), segments: panSegments(routes) };
}

function nearest(zone: PanZone, x: number, z: number): { dist: number; px: number; pz: number } {
  let best = { dist: Infinity, px: 0, pz: 0 };
  for (const r of zone.rects) {
    const px = Math.min(Math.max(x, r.minX), r.maxX), pz = Math.min(Math.max(z, r.minZ), r.maxZ);
    const dist = Math.hypot(x - px, z - pz);
    if (dist < best.dist) best = { dist, px, pz };
  }
  for (const s of zone.segments) {
    const dx = s.bx - s.ax, dz = s.bz - s.az, len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / len2)) : 0;
    const px = s.ax + dx * t, pz = s.az + dz * t, dist = Math.hypot(x - px, z - pz);
    if (dist < best.dist) best = { dist, px, pz };
  }
  return best;
}

/** How far past `reach` of the nearest island or bridge the point is (0 inside the allowed zone). */
export function panExcess(zone: PanZone, p: { x: number; z: number }, reach = PAN_REACH): number {
  return Math.max(0, nearest(zone, p.x, p.z).dist - reach);
}
