import { Box3, MathUtils, Ray, Vector3 } from "three";
import type { Island } from "./voxel-layout";

export const FIELD_OF_VIEW = 35;
export const MIN_ELEVATION = MathUtils.degToRad(10);
export const MAX_ELEVATION = MathUtils.degToRad(80);
export const MIN_DISTANCE = 15;
export const MAX_DISTANCE = 600;
export const OVERVIEW_DIRECTION = new Vector3(0.78, 0.67, 1).normalize();
/** The part of the screen a fit fills, the rest is for the panels: across, and up and down on a tall window and on a low one. */
const FRAME_WIDE = 0.82;
export const FRAME_TALL = 0.79, FRAME_LOW = 0.69;
const UP = new Vector3(0, 1, 0);
const cameraClearance = 1.5;

export interface CameraPose {
  target: Vector3;
  offset: Vector3;
}

export function islandBox({ center, recipe }: Island): Box3 {
  return new Box3(
    new Vector3(center.x - recipe.halfX, recipe.bottom, center.z - recipe.halfZ),
    new Vector3(center.x + recipe.halfX, recipe.top, center.z + recipe.halfZ),
  );
}

/** The 8 corners a camera fit keeps in frame: the island's box with 2 cells of headroom over its top. */
export function islandBounds(island: Island): Vector3[] {
  const y = island.recipe;
  const c = island.center;
  return [-y.halfX, y.halfX].flatMap((x) => [-y.halfZ, y.halfZ].flatMap((z) =>
    [y.bottom, y.top + 2].map((yy) => new Vector3(c.x + x, yy, c.z + z))));
}

// Solve for distance using each point's depth and the usable part of the frustum.
export function fitPerspective(points: Vector3[], view: Vector3, aspect: number, tall: boolean,
  speaker?: Vector3, close = false): CameraPose {
  if (!points.length) return { target: new Vector3(0, 8, 0), offset: view.clone().multiplyScalar(70) };
  const right = new Vector3().crossVectors(UP, view).normalize();
  const up = new Vector3().crossVectors(view, right).normalize();
  const bounds = new Box3().setFromPoints(points.map((point) => new Vector3(
    point.dot(right), point.dot(up), point.dot(view),
  )));
  const mid = bounds.getCenter(new Vector3());
  const target = right.clone().multiplyScalar(mid.x).addScaledVector(up, mid.y).addScaledVector(view, mid.z);
  if (speaker) target.lerp(speaker, 0.08);
  const tangent = Math.tan(MathUtils.degToRad(FIELD_OF_VIEW / 2));
  let distance = MIN_DISTANCE;
  for (const point of points) {
    const delta = point.clone().sub(target);
    const x = Math.abs(delta.dot(right)) / (tangent * aspect * (close ? 0.94 : FRAME_WIDE));
    const y = Math.abs(delta.dot(up)) / (tangent * (close ? 0.94 : tall ? FRAME_TALL : FRAME_LOW));
    distance = Math.max(distance, delta.dot(view) + Math.max(x, y) + 2);
  }
  return { target, offset: view.clone().multiplyScalar(distance) };
}

export function keepCameraClear(position: Vector3, target: Vector3, islands: Iterable<Island>): void {
  const view = position.clone().sub(target).normalize();
  const exit = new Vector3();
  const boxes = Array.from(islands, (island) => islandBox(island).expandByScalar(cameraClearance));
  // Overlapping clearance boxes can require more than one outward correction.
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes.find((candidate) => candidate.containsPoint(position));
    if (!box) break;
    // A ray from beyond the far side hits the outward face first.
    const ahead = position.clone().addScaledVector(view, box.getSize(new Vector3()).length() + 1);
    if (!new Ray(ahead, view.clone().negate()).intersectBox(box, exit)) break;
    position.copy(exit).addScaledVector(view, 0.01);
  }
}

export function hitIsland(ray: Ray, island: Island, limit: number, cut: number): number {
  const hit = ray.intersectBox(islandBox(island), new Vector3());
  if (!hit || hit.distanceToSquared(ray.origin) >= limit * limit) return limit;
  const local = ray.clone();
  local.origin.sub(island.center);
  const box = new Box3();
  const blocks = island.recipe.blocks;
  for (let i = 0; i < blocks.length; i += 4) {
    const x = blocks[i], y = blocks[i + 1], z = blocks[i + 2], half = blocks[i + 3] / 2;
    if (y - half > cut) continue;
    box.min.set(x - half, y - half, z - half);
    box.max.set(x + half, Math.min(y + half, cut), z + half);
    if (local.intersectBox(box, hit)) limit = Math.min(limit, hit.distanceTo(local.origin));
  }
  return limit;
}
