// ADR 0066: what of the islands is out of sight, past the frame or under a panel, where the camera goes to show it, and the
// notices at the edges that say so. index.ts gives it the outlines on screen and the boxes of the panels, and moves the camera. All
// of it is pure but `createNotices`, at the end, that has the four buttons of the page.
import { PerspectiveCamera, Vector3 } from "three";
import { FIELD_OF_VIEW, type CameraPose } from "./voxel-camera";
import {
  areaOf, boundsOf, clipTo, convexHull, NEW_ROOM, overlaps, placeSigns, projectPoints, ROOM, shareInSight, type IslandShape, type Outline, type Point, type Rect, type Sign, type SignsInput, type Size,
} from "./voxel-labels";
import { dragShift, keepInSight, type PanArea } from "./voxel-pan";

/** The canvas and what is over it, in pixels. */
export interface Screen { width: number; height: number; panels: readonly Rect[] }

/** The panels without what one has over another, so that their areas add up. Worked out once for each list. */
const pieces = new WeakMap<readonly Rect[], Rect[]>();
function piecesOf(panels: readonly Rect[]): Rect[] {
  const known = pieces.get(panels), out: Rect[] = [];
  if (known) return known;
  for (const panel of panels) {
    let rest = [panel];
    for (const other of [...out]) rest = rest.flatMap((rect) => without(rect, other));
    out.push(...rest);
  }
  pieces.set(panels, out);
  return out;
}
/** What is left of a rectangle without another: over it, under it and at its sides. */
function without(rect: Rect, other: Rect): Rect[] {
  if (!overlaps(rect, other)) return [rect];
  const top = Math.max(rect.top, other.top), bottom = Math.min(rect.bottom, other.bottom);
  return [{ ...rect, bottom: top }, { ...rect, top: bottom }, { ...rect, top, bottom, right: other.left }, { ...rect, top, bottom, left: other.right }]
    .filter((r) => r.right > r.left && r.bottom > r.top);
}

/** What there is of an outline, in square pixels: all of it, what is in the frame, and what of that is under no panel. */
interface Sight { whole: number; framed: number; free: number }
function sightOf(hull: readonly Point[], { width, height, panels }: Screen): Sight {
  const whole = areaOf(hull);
  if (hull.length < 3 || whole <= 0) return { whole: 0, framed: 0, free: 0 };
  const box = boundsOf(hull);
  if (box.right <= 0 || box.left >= width || box.bottom <= 0 || box.top >= height) return { whole, framed: 0, free: 0 };
  const inside = box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height;
  const seen = inside ? hull : clipTo(hull, { left: 0, top: 0, right: width, bottom: height }), framed = inside ? whole : areaOf(seen);
  let free = framed;
  for (const piece of piecesOf(panels)) if (overlaps(piece, box)) free -= areaOf(clipTo(seen, piece));
  return { whole, framed, free: free > framed * 1e-6 ? free : 0 };
}

/** What part (0 to 1) of an outline is on screen and under no panel. Another island in front does not count. */
export function openShare(hull: readonly Point[], screen: Screen): number {
  const { whole, free } = sightOf(hull, screen);
  return whole ? free / whole : 0;
}

/** What the panels leave of the window, in square pixels: an island nearer than that cannot show more. */
const roomOf = (screen: Screen): number =>
  sightOf([{ x: 0, y: 0 }, { x: screen.width, y: 0 }, { x: screen.width, y: screen.height }, { x: 0, y: screen.height }], screen).free;

/** An island for the camera to show: the points of its outline and where it stands. */
export interface Subject { id: string; outline: Outline; center: { x: number; y: number; z: number } }

/** ADR 0066: under this share the island of the open card is covered, and what the camera looks for: nearly all of it, that share, or some. */
const COVERED = 0.6, WHOLE = 0.85, SOME = 0.35;
/** How the camera looks for them: pans of this many pixels, then shorter ones next to the one that serves, and only if none does, from farther away. */
const PAN = { coarse: 48, fine: 16 }, ZOOMS = [1, 1.2, 1.45, 1.75, 2.1, 2.6];
/** How far apart (px) the signs are tried: next to a place without room there is none. */
const SIGN_STEP = 40;
/**
 * The most a search may do, in outlines worked out: to see what is in sight, and to place signs. It all happens in one frame, so
 * whatever the world and the window it has to end. With no more to spend it takes the best it has.
 */
export const LOOKS_MAX = 800, SIGNS_MAX = 500;
/** Looking at this many places for the signs takes as long as working out an outline. */
const PLACES = 25;
/** What one try of the signs may take of `SIGNS_MAX`, and how many there are at least, also when the view as it is took it all. */
const TRY_MAX = 125, TRIES_MIN = 2;
/** What a search did, in how many places it tried the signs too; `LOOKS_MAX` and `SIGNS_MAX` are its limits. */
export interface Work { looks: number; signs: number; tries: number }
const noWork = (): Work => ({ looks: 0, signs: 0, tries: 0 });

/** The view of a pose and the islands seen from it; `by` moves the camera, which is the same as moving every island the other way. */
function viewOf({ target, offset }: CameraPose, screen: Screen) {
  const { width, height } = screen;
  const lens = new PerspectiveCamera(FIELD_OF_VIEW, width / height, 0.5, 5000);
  lens.position.copy(target).add(offset);
  lens.lookAt(target);
  lens.updateMatrixWorld();
  const matrix = lens.projectionMatrix.clone().multiply(lens.matrixWorldInverse).elements;
  const project = (points: Float64Array, { center }: Subject, by: Shift3) =>
    projectPoints(points, { x: center.x - by.x, y: center.y - by.y, z: center.z - by.z }, matrix, width, height);
  const hull = (island: Subject, by: Shift3) => convexHull(project(island.outline.points, island, by));
  /** What part of the slices of an island is in sight: nearer to its blocks than the outline, that has a lot of sky in it. */
  const slices = (island: Subject): number => {
    const all = island.outline.parts.map((part) => sightOf(convexHull(project(part, island, STILL)), screen)), sum = (of: "whole" | "free") => all.reduce((total, sight) => total + sight[of], 0);
    return sum("free") / Math.max(1, sum("whole"));
  };
  /** The islands as the signs see them. The ones out of the frame, and the ones that hide none of `signed`, are not worked out: they change nothing. */
  const shapes = (islands: readonly Subject[], by: Shift3, signed: ReadonlySet<string>, work: Work): IslandShape[] => {
    const all = islands.map((island) => {
      const points = project(island.outline.points, island, by), box = boundsOf(points), out = !overlaps(box, { left: 0, top: 0, right: width, bottom: height });
      if (!out) work.signs++;
      return { island, box, hull: out ? [] : convexHull(points), depth: lens.position.clone().add(by).distanceTo(island.center as Vector3) };
    });
    const behind = all.filter(({ island }) => signed.has(island.id));
    return all.map(({ island, box, hull: outline, depth }) => {
      let parts: Point[][] | undefined; // asked for twice: by what is in sight, and by the signs
      const hides = outline.length > 2 && behind.some((other) => depth < other.depth && overlaps(box, other.box));
      return { id: island.id, depth, hull: outline, parts: () => {
        if (!parts && hides) work.signs += island.outline.parts.length;
        return parts ??= hides ? island.outline.parts.map((part) => convexHull(project(part, island, by))) : [];
      } };
    });
  };
  return { hull, slices, shapes };
}
interface Shift3 { x: number; y: number; z: number }
const STILL: Shift3 = { x: 0, y: 0, z: 0 };

/** Pans of the screen, the shortest first. */
function pansOf(width: number, height: number, step: number): Point[] {
  const out: Point[] = [];
  for (let x = -Math.floor(width * 0.7 / step); x * step <= width * 0.7; x++) for (let y = -Math.floor(height * 0.7 / step); y * step <= height * 0.7; y++) out.push({ x: x * step, y: y * step });
  return out.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
}

export interface Showing {
  pose: CameraPose;
  /** The islands of the world, for what hides behind another; the ones to show are among them. */
  islands: readonly Subject[];
  show: readonly string[];
  screen: Screen;
  /** Where a hand may take the camera: outside of it, the next gesture would begin with a jump. */
  area: PanArea;
  /** The signs that have to find a place: the one of the island to show, and the ones that choose before it. */
  signs?: readonly Sign[];
}

/**
 * The poses around one, from near to far: to a side, up or down, and from farther away. `find` gives the nearest one with that zoom
 * from which every island of `show` is in sight, at least `share` of each, and the first of them has its sign if `signed`. What was
 * worked out for one question serves for the next. `most`: the square pixels that are enough for each island.
 */
function searchFrom({ pose, islands, show, screen, area, signs = [] }: Showing, most: number, least: number, work: Work) {
  const { width, height } = screen, view = viewOf(pose, screen), names = new Set(signs.map(({ id }) => id)), wanted = show.flatMap((id) => islands.find((island) => island.id === id) ?? []);
  const place = (zoom: number) => {
    const offset = pose.offset.clone().multiplyScalar(zoom), eye = { target: pose.target, position: pose.target.clone().add(offset) };
    const right = dragShift({ x: 1, y: 0 }, eye, height), down = dragShift({ x: 0, y: 1 }, eye, height), back = pose.offset.clone().multiplyScalar(zoom - 1);
    const shift = ({ x, y }: Point) => ({ x: right.x * x + down.x * y, z: right.z * x + down.z * y });
    const move = (pan: Point): Shift3 => { const { x, z } = shift(pan); return { x: back.x + x, y: back.y, z: back.z + z }; };
    /** The least of what is in sight of them; -1 where the hand may not go, or with no more to spend. */
    const look = (pan: Point): number => {
      const { x, z } = shift(pan), slip = keepInSight(area, eye, width / height, { x, z });
      if (Math.hypot(slip.x - x, slip.z - z) > 0.01) return -1;
      let share = 1;
      for (const island of wanted) {
        if (work.looks >= LOOKS_MAX) return -1;
        work.looks++;
        const { whole, free } = sightOf(view.hull(island, move(pan)), screen);
        share = Math.min(share, whole ? free / Math.min(whole, most) : 0);
        if (share < least) break;
      }
      return share;
    };
    const crowded: Point[] = [];
    const signed = (pan: Point): boolean => {
      if (crowded.some(({ x, y }) => Math.hypot(pan.x - x, pan.y - y) < SIGN_STEP)) return false;
      work.tries++;
      if (signFits(view.shapes(islands, move(pan), names, work), show[0], screen, signs, work, { most: TRY_MAX })) return true;
      crowded.push(pan);
      return false;
    };
    const step = Math.max(PAN.coarse, width / 24) * (zoom > 1 ? 1.5 : 1), known = pansOf(width, height, step).map((pan) => ({ pan, share: NaN }));
    const over = () => work.signs >= SIGNS_MAX && work.tries >= TRIES_MIN;
    /** The first that serves. With nothing left to try signs it looks no further: what is left to look with is for the search without them. */
    const first = (pans: { pan: Point; share: number }[], share: number, withSign: boolean): Point | null => {
      for (const at of pans) {
        if (withSign && over()) return null;
        if (Number.isNaN(at.share)) at.share = look(at.pan);
        if (at.share >= share && (!withSign || signed(at.pan))) return at.pan;
      }
      return null;
    };
    return (share: number, withSign: boolean): CameraPose | null => {
      const found = first(known, share, withSign);
      if (!found) return null;
      const far = Math.hypot(found.x, found.y), near: Point[] = [];
      for (let x = -step; x <= step; x += PAN.fine) for (let y = -step; y <= step; y += PAN.fine) near.push({ x: found.x + x, y: found.y + y });
      const nearer = near.filter(({ x, y }) => Math.hypot(x, y) < far).sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y)).map((pan) => ({ pan, share: NaN }));
      const best = first(nearer, share, withSign) ?? found;
      const { x, z } = shift(best);
      return { target: pose.target.clone().add(new Vector3(x, 0, z)), offset };
    };
  };
  const places = new Map<number, ReturnType<typeof place>>();
  return (zoom: number, share: number, withSign = false): CameraPose | null => {
    if (!wanted.length) return null;
    const at = places.get(zoom) ?? place(zoom);
    places.set(zoom, at);
    return at(share, withSign);
  };
}

type Placed = SignsInput["previous"];
const NONE_PLACED: Placed = { signs: new Map(), hidden: new Set() };
/**
 * Whether the sign of an island finds a place among the ones that choose before it, looking for it with `most` of the work at most.
 * When that is not enough to place them all: true if it has one alone, since the others take little room, and null if not even that is
 * known. `spare`: a bit more in sight than the 0.2 that `placeSigns` asks for. `previous`: the signs on screen, that keep theirs with less.
 */
function signFits(shapes: readonly IslandShape[], id: string, { width, height, panels }: Screen, signs: readonly Sign[], work: Work,
  { most, spare = true, previous = NONE_PLACED }: { most: number; spare?: boolean; previous?: Placed }): boolean | null {
  if (spare && shareInSight(id, shapes, panels, { left: 0, top: 0, right: width, bottom: height }) < 0.22) return false;
  const at = new Map(shapes.map((shape) => [shape.id, shape]));
  const own = signs.flatMap((sign) => {
    const hull = at.get(sign.id)?.hull;
    return hull?.length ? [{ ...sign, x: (boundsOf(hull).left + boundsOf(hull).right) / 2 }] : [];
  });
  const all = Math.max(0, most) * PLACES, places = { left: all };
  const placed = (some: Sign[]) => placeSigns({ width, height, panels, islands: shapes, signs: some, previous, mode: "settle", places }).signs.has(id);
  // the others only take places from it: if it has none alone, there is no need to place them, and that is what takes long
  const alone = placed(own.filter((sign) => sign.id === id)), known = places.left > 0, fits = alone && (own.length < 2 || placed(own) || places.left <= 0);
  work.signs += Math.ceil((all - Math.max(0, places.left)) / PLACES);
  return fits || (known ? false : null);
}

export interface Uncovering extends Omit<Showing, "show" | "signs"> {
  /** The island of the card. */
  id: string;
  signs: readonly Sign[];
  /** The signs that are on screen now, before the card takes any away. */
  previous?: Placed;
  /** The panels that were there before the card. */
  others: readonly Rect[];
  /** The person put the camera where it is, and not the overview. */
  byHand: boolean;
}

/**
 * Where the camera goes when the card of an island opens: nowhere unless the panels cover the island or take its sign away, and then
 * as little as it takes. What is past the frame is not covered: whoever came that near wants to see it from there, and from the hand's
 * camera it goes farther away only when the island cannot be seen otherwise. In the overview, that nobody chose, the island comes out
 * whole and with its sign, whatever takes them away (AC30).
 */
export function uncover({ pose, islands, id, screen, area, signs, previous = NONE_PLACED, others, byHand }: Uncovering, work = noWork()): CameraPose | null {
  const own = islands.find((island) => island.id === id);
  if (!own) return null;
  const view = viewOf(pose, screen), { whole, framed, free } = sightOf(view.hull(own, STILL), screen), room = roomOf(screen);
  const shapes = view.shapes(islands, STILL, new Set(signs.map((sign) => sign.id)), work), had = previous.signs.has(id);
  // as the scene will place it: a sign that is there stays with less than what a new one asks for, and then nothing has to move; nor
  // when there are so many signs that it cannot be told
  const fits = (panels: readonly Rect[]) => signFits(shapes, id, { ...screen, panels }, signs, work, { most: SIGNS_MAX - work.signs, spare: !byHand && !had, previous }) ?? had;
  // by the outline and, from the hand's camera, by the slices too: with a lot of sky in its outline an island can be in sight all the same
  const hidden = free < COVERED * Math.min(framed, room) && !(byHand && view.slices(own) >= COVERED), signed = fits(screen.panels);
  if (!hidden && signed && (byHand || free >= SOME * whole)) return null;
  const input: Showing = { pose, islands, show: [id], screen, area, signs };
  if (!byHand) {
    const find = searchFrom(input, room, SOME, work);
    // farther away, only if from here more than a third of it stays covered
    const ways = [[1, WHOLE], [1, COVERED], ...ZOOMS.slice(1).flatMap((zoom) => [[zoom, WHOLE], [zoom, COVERED]]), ...ZOOMS.map((zoom) => [zoom, SOME])];
    for (const withSign of hidden || free < SOME * whole ? [true, false] : [true]) for (const [zoom, share] of ways) {
      const found = find(zoom, share, withSign);
      if (found) return found;
    }
    return null;
  }
  // so near that it had no sign before either, the card does not take it
  const sign = signed || had || fits(others);
  if (!hidden && !sign) return null;
  const most = Math.min(room, Math.max(framed, SOME * whole)), find = searchFrom(input, most, Math.min(SOME, free / most), work);
  const aside = sign ? find(1, WHOLE, true) ?? find(1, COVERED, true) : null;
  if (!signed && (aside || !hidden)) return aside;
  // of an island as big as the room that is left, another place may show as much and no more; and from nearer it is bigger, and less of it may be in sight
  const clearer = (to: CameraPose | null) => {
    if (!to) return null;
    const there = viewOf(to, screen), sight = sightOf(there.hull(own, STILL), screen);
    if (sight.free / sight.whole < free / whole) return null;
    return sight.free / Math.min(sight.whole, room) > free / Math.min(whole, room) * 1.15 && there.slices(own) > view.slices(own) * 1.05 ? to : null;
  };
  const over = clearer(aside) ?? clearer(find(1, WHOLE)) ?? clearer(find(1, COVERED)) ?? clearer(find(1, free / most + 0.15));
  if (over || free >= SOME * Math.min(framed, room)) return over;
  for (const share of [COVERED, SOME]) for (const zoom of ZOOMS) {
    const found = find(zoom, share);
    if (found) return found;
  }
  return null;
}

/** Whether the camera may move for the card: a click asks for it; the window that changes does not, and what the hand placed stays (ADR 0058). */
export const mayUncover = (why: "click" | "resize", mode: "overview" | "manual" | "island"): boolean => why === "click" || mode !== "manual";

/** Whether the overview stays as it is though the world changes: while a card is read, if its island is still there, and with the history unless islands come or go. */
export const holdsOverview = ({ card, islands, history, changed }: { card: string | null; islands: { has(id: string): boolean }; history: boolean; changed: boolean }): boolean =>
  (card !== null && islands.has(card)) || (history && !changed);

// --- the islands out of sight ---

export type Side = "left" | "right" | "top" | "bottom";
/** The most urgent first. */
export type AwayState = "ask" | "work" | "wait" | "done";
const STATES: readonly AwayState[] = ["ask", "work", "wait", "done"];
const urgent = (a: AwayState, b: AwayState): AwayState => (STATES.indexOf(a) < STATES.indexOf(b) ? a : b);

/** What each island does, for its notice. In a hub nobody works: it has the most urgent of the islands that hang from it, near or far. */
export function awayStates(islands: readonly { id: string; anchor: string | null; hub: boolean; state: AwayState }[]): Map<string, AwayState> {
  const byId = new Map(islands.map((island) => [island.id, island])), out = new Map(islands.map(({ id, hub, state }) => [id, hub ? "done" : state]));
  for (const { hub, state, anchor } of islands) {
    if (hub) continue;
    const seen = new Set<string>();
    for (let at = byId.get(anchor ?? ""); at && !seen.has(at.id); at = byId.get(at.anchor ?? "")) {
      seen.add(at.id);
      if (at.hub) out.set(at.id, urgent(out.get(at.id)!, state));
    }
  }
  return out;
}

export interface AwayIsland { id: string; state: AwayState; center: { x: number; y: number; z: number }; hull: readonly Point[] }
/** The islands out of sight to one side: `to` is the middle of them, on the plan. */
export interface AwayGroup { side: Side; ids: string[]; state: AwayState; to: { x: number; z: number } }

/** An island is out of sight under the first share, and it is back over the second: one at the edge does not blink. */
const GONE = 0.07, BACK = 0.15;
/** From so near that its outline is many times the frame, an island is in sight when it takes this much of it. */
const LOOMS = 0.02;
const shows = (hull: readonly Point[], screen: Screen, least: number): boolean => {
  const share = openShare(hull, screen);
  return share > least || share * areaOf(hull) > LOOMS * screen.width * screen.height;
};
/** How much farther to another side an island has to be to change of notice. */
const TURNS = 1.25;

/**
 * The islands that cannot be seen, by the side they are to: past the frame, behind the camera, or in the frame and under the
 * panels. `camera` is its projection × view, in column order; `before`, what this gave for the last frame. The same world, camera and
 * window always give the same islands; `before` only says to which of two sides, and when one that shows a sliver counts as back.
 */
export function offscreenGroups(islands: readonly AwayIsland[], camera: ArrayLike<number>, screen: Screen, before: readonly AwayGroup[] = []): AwayGroup[] {
  const last = new Map(before.flatMap(({ side, ids }) => ids.map((id) => [id, side] as const)));
  const groups = new Map<Side, AwayGroup & { count: number }>();
  for (const { id, state, center: { x, y, z }, hull } of islands) {
    const was = last.get(id);
    if (shows(hull, screen, was ? BACK : GONE)) continue;
    // before dividing by the depth, so one behind the camera is to the side where the camera has to turn or go back to
    const across = camera[0] * x + camera[4] * y + camera[8] * z + camera[12], up = camera[1] * x + camera[5] * y + camera[9] * z + camera[13];
    const far: Record<Side, number> = { left: -across, right: across, top: up, bottom: -up };
    let side = (["left", "right", "top", "bottom"] as const).reduce((a, b) => (far[b] > far[a] ? b : a));
    if (was && far[was] > 0 && far[side] < far[was] * TURNS) side = was;
    const group = groups.get(side) ?? { side, ids: [], state: "done" as AwayState, to: { x: 0, z: 0 }, count: 0 };
    groups.set(side, group);
    group.ids.push(id);
    group.to = { x: group.to.x + (x - group.to.x) / ++group.count, z: group.to.z + (z - group.to.z) / group.count };
    group.state = urgent(group.state, state);
  }
  return [...groups.values()].map(({ side, ids, state, to }) => ({ side, ids, state, to }));
}

/**
 * Whether the person has some island to look at: one that would get no notice, and with some block on screen, since an outline has sky
 * in it. `view` is as the `camera` of `offscreenGroups`.
 */
export function anyInSight(islands: readonly { hull: readonly Point[]; blocks: ArrayLike<number>; center: { x: number; y: number; z: number } }[], view: ArrayLike<number>, screen: Screen): boolean {
  const { width, height, panels } = screen;
  return islands.some(({ hull, blocks, center }) => {
    if (!shows(hull, screen, GONE)) return false;
    for (let i = 0; i < blocks.length; i += 4) {
      const x = blocks[i] + center.x, y = blocks[i + 1] + center.y, z = blocks[i + 2] + center.z, w = view[3] * x + view[7] * y + view[11] * z + view[15];
      if (w < 0.5) continue;
      const u = ((view[0] * x + view[4] * y + view[8] * z + view[12]) / w + 1) * width / 2, v = (1 - (view[1] * x + view[5] * y + view[9] * z + view[13]) / w) * height / 2;
      if (u > 0 && u < width && v > 0 && v < height && !panels.some((b) => u > b.left && u < b.right && v > b.top && v < b.bottom)) return true;
    }
    return false;
  });
}

/** Where a camera sees all the islands of a notice from: `pose` has them in the frame, and this takes them out from under the panels. */
export function poseOver(input: Omit<Showing, "signs">, work = noWork()): CameraPose {
  const least = BACK + 0.05, find = searchFrom(input, roomOf(input.screen), least, work);
  for (const share of [WHOLE, COVERED, SOME, least]) for (const zoom of ZOOMS) {
    const found = find(zoom, share);
    if (found) return found;
  }
  return input.pose;
}

// --- the places of the notices ---

export interface NoticeSizes { full: Size; short: Size }
export interface NoticePlace { side: Side; box: Rect; level: "full" | "short" }
const NOTICE_EDGE = 8, NOTICE_ROOM = 6, NOTICE_STEP = 8;
/** How far from its side (of the frame) a notice goes before saying less. */
const NOTICE_BAND = 0.3;
/** Once everything stops, a notice only leaves a place that is free for one this much nearer the middle of its side. */
const NOTICE_GAIN = 48;

/**
 * Who chooses first. With the camera moving the notices stay where they are and the signs go around them. Otherwise the signs choose
 * as if there were no notices, so none ever leaves its place because of one: with the float of the islands they come and go some
 * pixels, and it is the notice that makes room. They are drawn at the end, when the notices have their place: the sign that opens under
 * the pointer grows away from them, or it would end under one. Gives the boxes of the notices.
 */
export function inTurn(mode: SignsInput["mode"], placeSigns: (taken: readonly Rect[]) => void, placeNotices: () => Rect[], drawSigns: (taken: readonly Rect[]) => void): Rect[] {
  if (mode !== "moving") placeSigns([]);
  const taken = placeNotices();
  if (mode === "moving") placeSigns(taken);
  drawSigns(taken);
  return taken;
}

/**
 * A place for each notice, along its side and as near its middle as it can: never over a panel nor another notice, and over a sign
 * only when there is nowhere else. It keeps the place it had while that serves. From a sign it is as far as a sign is from a panel
 * (`ROOM`, and `NEW_ROOM` more for a place it did not have).
 */
export function placeNotices(notices: readonly { side: Side; sizes: NoticeSizes }[], { width, height, panels }: Screen, signs: readonly Rect[], before: readonly NoticePlace[] = [],
  mode: SignsInput["mode"] = "settle"): NoticePlace[] {
  const placed: NoticePlace[] = [];
  const free = (box: Rect, room: number, apart: number, over: boolean) => box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height
    && !panels.some((panel) => overlaps(box, panel, room)) && !placed.some((other) => overlaps(box, other.box, room)) && (over || !signs.some((sign) => overlaps(box, sign, apart)));
  /** `along` its side from the middle, and `into` the frame, where its outer edge goes. */
  const boxAt = (side: Side, { width: w, height: h }: Size, along: number, into: number): Rect => {
    const across = side === "left" || side === "right";
    const left = Math.round(across ? (side === "left" ? into : width - into - w) : width / 2 + along - w / 2);
    const top = Math.round(across ? height / 2 + along - h / 2 : side === "top" ? into : height - into - h);
    return { left, top, right: left + w, bottom: top + h };
  };
  /** Into the frame costs more than along its side. */
  const costOf = (side: Side, { left, right, top, bottom }: Rect) => (side === "left" || side === "right" ? (side === "left" ? left : width - right) * 4 + Math.abs(top + bottom - height) / 2
    : (side === "top" ? top : height - bottom) * 4 + Math.abs(left + right - width) / 2);
  const look = (side: Side, size: Size, deep: number, over: boolean): Rect | null => {
    const across = side === "left" || side === "right", long = across ? height - size.height : width - size.width, tall = across ? width - size.width : height - size.height;
    let best: Rect | null = null, least = Infinity;
    for (let into = NOTICE_EDGE; into <= tall * deep && into * 4 < least; into += NOTICE_STEP) {
      along: for (let step = 0; step * NOTICE_STEP <= long / 2; step++) for (const sign of step ? [-1, 1] : [1]) {
        if (into * 4 + step * NOTICE_STEP >= least) break along;
        const box = boxAt(side, size, sign * step * NOTICE_STEP, into);
        if (free(box, NOTICE_ROOM, ROOM + NEW_ROOM, over)) [best, least] = [box, into * 4 + step * NOTICE_STEP];
      }
    }
    return best;
  };
  for (const { side, sizes } of notices) {
    const was = before.find((place) => place.side === side);
    if (was) {
      const { width: w, height: h } = sizes[was.level], { left, right, top, bottom } = was.box;
      // it grows and shrinks from the edge it is at, around its middle
      const x = side === "left" ? left : side === "right" ? right - w : Math.round((left + right - w) / 2), y = side === "top" ? top : side === "bottom" ? bottom - h : Math.round((top + bottom - h) / 2);
      const box = { left: x, top: y, right: x + w, bottom: y + h };
      if (free(box, 1, ROOM, mode === "moving")) {
        const better = mode === "settle" ? look(side, sizes.full, NOTICE_BAND, false) : null;
        if (!better || (was.level === "full" && costOf(side, better) > costOf(side, box) - NOTICE_GAIN)) {
          placed.push({ side, box, level: was.level });
          continue;
        }
      }
    }
    search: for (const over of [false, true]) for (const deep of [NOTICE_BAND, 1]) for (const level of ["full", "short"] as const) {
      const box = look(side, sizes[level], deep, over);
      if (!box) continue;
      placed.push({ side, box, level });
      break search;
    }
  }
  return placed;
}

// --- the notices on the page ---

export interface NoticeText { side: Side; ids: string[]; state: AwayState; names: string[] }
const ARROW: Record<Side, string> = { left: "\u2190", right: "\u2192", top: "\u2191", bottom: "\u2193" };
const WHERE: Record<Side, string> = { left: "a la izquierda", right: "a la derecha", top: "arriba", bottom: "abajo" };
const MARK: Record<AwayState, string> = { ask: "!", work: "\u25cf", wait: "\u25cb", done: "\u2713" };
const DOING: Record<AwayState, string> = { ask: "espera respuesta", work: "trabaja", wait: "inactivo", done: "termin\u00f3" };

/** What a notice says, on it and to a screen reader: the island, or how many and which ones, and the most urgent of what they do. */
export function noticeText({ side, names, state }: NoticeText): { text: string; label: string } {
  const [name] = names, n = names.length, list = n < 2 ? name : `${names.slice(0, -1).join(", ")} y ${names[n - 1]}`;
  return n === 1 ? { text: name, label: `Ir a ${name}, ${WHERE[side]}: ${DOING[state]}` }
    : { text: `${n} islas`, label: `Ir a ${n} islas, ${WHERE[side]}: ${list}. Al menos una ${DOING[state]}` };
}

/** The four buttons, one for each side. `go` takes the camera to the islands of one; `leave` takes the focus when one goes away with it. */
export function createNotices(host: HTMLElement, go: (ids: readonly string[]) => void, leave: () => void) {
  const make = (side: Side) => {
    const root = document.createElement("button"), [arrow, mark, name] = ["arrow", "mark", "name"].map((part) => {
      const el = document.createElement("span");
      el.className = `voxel-away__${part}`;
      return el;
    });
    root.type = "button";
    root.className = "voxel-away";
    root.dataset.side = side;
    root.hidden = true;
    arrow.textContent = ARROW[side];
    root.append(arrow, mark, name);
    host.append(root);
    const entry = { root, mark, name, ids: [] as string[], label: "", sizes: { full: { width: 0, height: 0 }, short: { width: 0, height: 0 } } };
    root.addEventListener("click", () => go(entry.ids));
    return entry;
  };
  const entries = { left: make("left"), right: make("right"), top: make("top"), bottom: make("bottom") };
  let placed: NoticePlace[] = [], around = "";
  /** What each text takes, so counting while the camera moves does not measure again. */
  const sizes = new Map<string, NoticeSizes>();

  return {
    /** Writes and places the notices of this moment; what is not told of goes away. Gives the boxes they take. */
    show(texts: readonly NoticeText[], screen: Screen, signs: readonly Rect[], mode: SignsInput["mode"]): Rect[] {
      const told = new Map(texts.map((text) => [text.side, text]));
      for (const [side, entry] of Object.entries(entries) as [Side, typeof entries.left][]) {
        const text = told.get(side), { root } = entry;
        if (!text) {
          if (root.hidden) continue;
          if (document.activeElement === root) leave();
          root.hidden = true;
          // no name stays on the page: its islands may be of another project by now
          entry.ids = [];
          entry.label = entry.mark.textContent = entry.name.textContent = "";
          for (const said of ["title", "aria-label", "data-state", "data-count"]) root.removeAttribute(said);
          continue;
        }
        const { text: name, label } = noticeText(text);
        entry.ids = text.ids;
        if (entry.label !== label || root.dataset.state !== text.state) {
          entry.label = label;
          root.dataset.state = text.state;
          entry.mark.textContent = MARK[text.state];
          entry.name.textContent = name;
          if (text.ids.length > 1) root.dataset.count = String(text.ids.length); // what is left of it without room
          else delete root.dataset.count;
          root.title = label;
          root.setAttribute("aria-label", label);
        }
        root.hidden = false;
        const key = `${text.state} ${name}`;
        entry.sizes = sizes.get(key) ?? measure(root);
        sizes.set(key, entry.sizes);
      }
      const now = JSON.stringify(screen.panels);
      placed = placeNotices(texts.map(({ side }) => ({ side, sizes: entries[side].sizes })), screen, signs, placed, mode === "still" && now !== around ? "settle" : mode);
      around = now;
      for (const { side } of texts) {
        const { root } = entries[side], place = placed.find((p) => p.side === side);
        root.dataset.level = place?.level ?? "short";
        root.style.visibility = place ? "" : "hidden";
        if (place) Object.assign(root.style, { left: `${place.box.left}px`, top: `${place.box.top}px` });
      }
      return placed.map(({ box }) => box);
    },
    /** The font or the width of the screen changed. */
    forgetSizes: () => sizes.clear(),
    stats: () => placed.map(({ side, box, level }) => ({ side, box, level, ids: entries[side].ids, state: entries[side].root.dataset.state, label: entries[side].label })),
  };
}

function measure(root: HTMLElement): NoticeSizes {
  const read = (level: string): Size => {
    root.dataset.level = level;
    return { width: Math.ceil(root.offsetWidth), height: Math.ceil(root.offsetHeight) };
  };
  return { full: read("full"), short: read("short") };
}
