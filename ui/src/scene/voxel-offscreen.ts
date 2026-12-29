// ADR 0066: what of the islands is out of sight, past the frame or under a panel, where the camera goes to show it, and the
// notices at the edges that say so. index.ts gives it the outlines on screen and the boxes of the panels, and moves the camera. All
// of it is pure but `createNotices`, at the end, that has the four buttons of the page.
import { PerspectiveCamera, Vector3 } from "three";
import { FIELD_OF_VIEW, type CameraPose } from "./voxel-camera";
import {
  areaOf, boundsOf, clipTo, contains, convexHull, overlaps, placeSigns, projectPoints, shareInSight, type IslandShape, type Outline, type Point, type Rect, type Sign, type SignsInput, type Size,
} from "./voxel-labels";
import { dragShift, keepInSight, type PanArea } from "./voxel-pan";

/** The canvas and what is over it, in pixels. */
export interface Screen { width: number; height: number; panels: readonly Rect[] }

const SAMPLES = 9;
/** What part (0 to 1) of an outline is on screen and under no panel. Another island in front does not count. */
export function openShare(hull: readonly Point[], { width, height, panels }: Screen): number {
  const whole = areaOf(hull);
  if (hull.length < 3 || whole <= 0) return 0;
  const box = boundsOf(hull);
  if (box.right <= 0 || box.left >= width || box.bottom <= 0 || box.top >= height) return 0;
  const inside = box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height;
  const over = panels.filter((panel) => overlaps(panel, box));
  if (inside && !over.length) return 1;
  const seen = inside ? hull : clipTo(hull, { left: 0, top: 0, right: width, bottom: height }), on = boundsOf(seen);
  const share = areaOf(seen) / whole;
  if (!over.length || !seen.length) return share;
  let all = 0, free = 0;
  for (let i = 0; i < SAMPLES; i++) for (let j = 0; j < SAMPLES; j++) {
    const x = on.left + (on.right - on.left) * (i + 0.5) / SAMPLES, y = on.top + (on.bottom - on.top) * (j + 0.5) / SAMPLES;
    if (!contains(seen, x, y)) continue;
    all++;
    if (!over.some((p) => x >= p.left && x <= p.right && y >= p.top && y <= p.bottom)) free++;
  }
  return all ? share * free / all : 0;
}

/** An island for the camera to show: the points of its outline and where it stands. */
export interface Subject { id: string; outline: Outline; center: { x: number; y: number; z: number } }

/** ADR 0066: under this share the island of the open card is covered, and what the camera looks for: nearly all of it, that share, or some. */
const COVERED = 0.6, WHOLE = 0.85, SOME = 0.35;
/** How the camera looks for them: pans of this many pixels, and only if none is good, from farther away. */
const PAN = { fine: 16, coarse: 48 }, ZOOMS = [1, 1.2, 1.45, 1.75, 2.1, 2.6];
/** The most places where the signs are worked out, a millisecond or so each, and how far apart (px): next to one without room there is none. */
const SIGN_TRIES = 40, SIGN_STEP = 40;

/** The view of a pose and the islands seen from it; `by` moves the camera, which is the same as moving every island the other way. */
function viewOf({ target, offset }: CameraPose, { width, height }: Screen) {
  const lens = new PerspectiveCamera(FIELD_OF_VIEW, width / height, 0.5, 5000);
  lens.position.copy(target).add(offset);
  lens.lookAt(target);
  lens.updateMatrixWorld();
  const matrix = lens.projectionMatrix.clone().multiply(lens.matrixWorldInverse).elements;
  const project = (points: Float64Array, { center }: Subject, by: Vector3) =>
    projectPoints(points, { x: center.x - by.x, y: center.y - by.y, z: center.z - by.z }, matrix, width, height);
  return {
    hull: (island: Subject, by: Vector3) => convexHull(project(island.outline.points, island, by)),
    shape: (island: Subject, by: Vector3): IslandShape => ({ id: island.id, depth: lens.position.clone().add(by).distanceTo(island.center as Vector3),
      hull: convexHull(project(island.outline.points, island, by)), parts: () => island.outline.parts.map((part) => convexHull(project(part, island, by))) }),
  };
}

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
  step?: number;
  /** The signs that have to find a place: the one of the island to show, and the ones that choose before it. */
  signs?: readonly Sign[];
}

/**
 * The nearest pose from which every island of `show` is in sight, at least `share` of each, and the first of them has its sign:
 * to a side, up or down, and only when no place serves, from farther away. Null when there is none.
 */
export function poseShowing({ pose, islands, show, screen, area, step = PAN.fine, signs }: Showing, share: number): CameraPose | null {
  const { width, height } = screen, view = viewOf(pose, screen), wanted = show.flatMap((id) => islands.find((island) => island.id === id) ?? []);
  if (!wanted.length) return null;
  const by = new Vector3();
  let tries = 0;
  for (const zoom of ZOOMS) {
    const offset = pose.offset.clone().multiplyScalar(zoom), eye = { target: pose.target, position: pose.target.clone().add(offset) };
    const crowded: Point[] = [];
    for (const pan of pansOf(width, height, step)) {
      if (crowded.some(({ x, y }) => Math.hypot(pan.x - x, pan.y - y) < SIGN_STEP)) continue;
      const shift = dragShift(pan, eye, height);
      by.copy(pose.offset).multiplyScalar(zoom - 1);
      by.x += shift.x; by.z += shift.z;
      if (!wanted.every((island) => openShare(view.hull(island, by), screen) >= share)) continue;
      const slip = keepInSight(area, { target: pose.target.clone().add(new Vector3(shift.x, 0, shift.z)), position: pose.target.clone().add(pose.offset).add(by) }, width / height);
      if (Math.hypot(slip.x, slip.z) > 0.01) continue;
      if (signs) {
        if (tries++ >= SIGN_TRIES) return null;
        if (!signFits(islands.map((island) => view.shape(island, by)), show[0], screen, signs)) {
          crowded.push(pan);
          continue;
        }
      }
      return { target: pose.target.clone().add(new Vector3(shift.x, 0, shift.z)), offset };
    }
  }
  return null;
}

/** Whether the sign of an island finds a place among the ones that choose before it. */
export function signFits(shapes: readonly IslandShape[], id: string, { width, height, panels }: Screen, signs: readonly Sign[]): boolean {
  if (shareInSight(id, shapes, panels, { left: 0, top: 0, right: width, bottom: height }) < 0.22) return false; // `placeSigns` asks for 0.2
  const at = new Map(shapes.map((shape) => [shape.id, shape]));
  const own = signs.flatMap((sign) => {
    const hull = at.get(sign.id)?.hull;
    return hull?.length ? [{ ...sign, x: (boundsOf(hull).left + boundsOf(hull).right) / 2 }] : [];
  });
  return placeSigns({ width, height, panels, islands: shapes, signs: own, previous: { signs: new Map(), hidden: new Set() }, mode: "settle" }).signs.has(id);
}

/**
 * Where the camera goes when the card of an island opens: nowhere unless the island would be covered or without its sign, and then
 * as little as it takes.
 */
export function uncover(pose: CameraPose, islands: readonly Subject[], id: string, screen: Screen, area: PanArea, signs: readonly Sign[]): CameraPose | null {
  const own = islands.find((island) => island.id === id);
  if (!own) return null;
  const view = viewOf(pose, screen), still = new Vector3();
  if (openShare(view.hull(own, still), screen) >= COVERED && signFits(islands.map((island) => view.shape(island, still)), id, screen, signs)) return null;
  const input: Showing = { pose, islands, show: [id], screen, area, signs };
  for (const share of [WHOLE, COVERED, SOME]) {
    const found = poseShowing(input, share);
    if (found) return found;
  }
  return null;
}

// --- the islands out of sight ---

export type Side = "left" | "right" | "top" | "bottom";
/** The most urgent first. A hub has the one of its islands: nobody asks from it. */
export type AwayState = "ask" | "work" | "wait" | "done";
const STATES: readonly AwayState[] = ["ask", "work", "wait", "done"];
export interface AwayIsland { id: string; state: AwayState; center: { x: number; y: number; z: number }; hull: readonly Point[] }
/** The islands out of sight to one side: `to` is the middle of them, on the plan. */
export interface AwayGroup { side: Side; ids: string[]; state: AwayState; to: { x: number; z: number } }

/** An island is out of sight under the first share, and it is back over the second: one at the edge does not blink. */
const GONE = 0.07, BACK = 0.15;
/** From so near that its outline is many times the frame, an island is in sight when it takes this much of it. */
const LOOMS = 0.02;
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
    const share = openShare(hull, screen), was = last.get(id);
    if (share > (was ? BACK : GONE) || share * areaOf(hull) > LOOMS * screen.width * screen.height) continue;
    // before dividing by the depth, so one behind the camera is to the side where the camera has to turn or go back to
    const across = camera[0] * x + camera[4] * y + camera[8] * z + camera[12], up = camera[1] * x + camera[5] * y + camera[9] * z + camera[13];
    const far: Record<Side, number> = { left: -across, right: across, top: up, bottom: -up };
    let side = (["left", "right", "top", "bottom"] as const).reduce((a, b) => (far[b] > far[a] ? b : a));
    if (was && far[was] > 0 && far[side] < far[was] * TURNS) side = was;
    const group = groups.get(side) ?? { side, ids: [], state: "done" as AwayState, to: { x: 0, z: 0 }, count: 0 };
    groups.set(side, group);
    group.ids.push(id);
    group.to = { x: group.to.x + (x - group.to.x) / ++group.count, z: group.to.z + (z - group.to.z) / group.count };
    if (STATES.indexOf(state) < STATES.indexOf(group.state)) group.state = state;
  }
  return [...groups.values()].map(({ side, ids, state, to }) => ({ side, ids, state, to }));
}

/** Where a camera sees all the islands of a notice from: `pose` has them in the frame, and this takes them out from under the panels. */
export function poseOver(input: Omit<Showing, "step" | "signs">): CameraPose {
  for (const share of [WHOLE, COVERED, SOME, BACK + 0.05]) {
    const found = poseShowing({ ...input, step: PAN.coarse }, share);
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
 * A place for each notice, along its side and as near its middle as it can: never over a panel nor another notice, and over a sign
 * only when there is nowhere else. It keeps the place it had while that serves. With the camera moving the signs go around the
 * notices, which stay (`moving`); once it stops the signs choose first, and the notices go where they leave room.
 */
export function placeNotices(notices: readonly { side: Side; sizes: NoticeSizes }[], { width, height, panels }: Screen, signs: readonly Rect[], before: readonly NoticePlace[] = [],
  mode: SignsInput["mode"] = "settle"): NoticePlace[] {
  const placed: NoticePlace[] = [];
  const free = (box: Rect, room: number, over: boolean) => box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height
    && !panels.some((panel) => overlaps(box, panel, room)) && !placed.some((other) => overlaps(box, other.box, room)) && (over || !signs.some((sign) => overlaps(box, sign, room / 2)));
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
        if (free(box, NOTICE_ROOM, over)) [best, least] = [box, into * 4 + step * NOTICE_STEP];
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
      if (free(box, 1, mode === "moving")) {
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
