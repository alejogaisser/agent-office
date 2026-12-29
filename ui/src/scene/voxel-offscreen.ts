// ADR 0066: what of the islands is out of sight, past the frame or under a panel, and where the camera goes to show it. Pure:
// index.ts gives it the outlines on screen and the boxes of the panels, moves the camera and draws the notices.
import { PerspectiveCamera, Vector3 } from "three";
import { FIELD_OF_VIEW, type CameraPose } from "./voxel-camera";
import {
  areaOf, boundsOf, clipTo, contains, convexHull, overlaps, placeSigns, projectPoints, shareInSight, type IslandShape, type Outline, type Point, type Rect, type Sign,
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
