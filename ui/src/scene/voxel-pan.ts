import { Vector3 } from "three";
import { islandBox } from "./voxel-camera";
import { GAP, type Island } from "./voxel-layout";

/** N6: how far (cells, on the plan) the camera target may stray from the nearest island: half the Main-hub gap. */
export const PAN_REACH = GAP.mainHub / 2;
/** Keyboard pan step as a share of the camera distance. */
export const PAN_KEY_STEP = 0.1;

export interface PanRect { minX: number; maxX: number; minZ: number; maxZ: number }

/** The plan view of every island box (hubs and Main included); with no islands, a null rectangle at the origin. */
export function panRects(islands: Iterable<Island>): PanRect[] {
  const rects = [...islands].map((island) => {
    const box = islandBox(island);
    return { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z };
  });
  return rects.length > 0 ? rects : [{ minX: 0, maxX: 0, minZ: 0, maxZ: 0 }];
}

function nearest(rects: PanRect[], x: number, z: number): { dist: number; px: number; pz: number } {
  let best = { dist: Infinity, px: 0, pz: 0 };
  for (const r of rects) {
    const px = Math.min(Math.max(x, r.minX), r.maxX), pz = Math.min(Math.max(z, r.minZ), r.maxZ);
    const dist = Math.hypot(x - px, z - pz);
    if (dist < best.dist) best = { dist, px, pz };
  }
  return best;
}

/** How far past `reach` of the nearest rectangle the point is (0 inside the allowed zone). */
export function panExcess(rects: PanRect[], p: { x: number; z: number }, reach = PAN_REACH): number {
  return Math.max(0, nearest(rects, p.x, p.z).dist - reach);
}

/**
 * Keeps the target inside the allowed zone widened by the excess `prev` already had: it may never stray farther than
 * it was. A point inside is returned as is; one outside goes back along the ray from the nearest rectangle.
 */
export function limitTarget(rects: PanRect[], prev: Vector3, next: Vector3): Vector3 {
  const allowed = PAN_REACH + panExcess(rects, prev);
  const hit = nearest(rects, next.x, next.z);
  if (hit.dist <= allowed + 1e-9) return next;
  const k = allowed / hit.dist;
  return new Vector3(hit.px + (next.x - hit.px) * k, next.y, hit.pz + (next.z - hit.pz) * k);
}

/** Screen right, flat on the plane: the only direction the pan moves along. */
export function lateralAxis(position: Vector3, target: Vector3): Vector3 {
  const fx = target.x - position.x, fz = target.z - position.z, len = Math.hypot(fx, fz);
  if (len < 1e-9) return new Vector3(1, 0, 0);
  return new Vector3(-fz / len, 0, fx / len);
}

/** Of the move from `prev` to `next`, keeps only the part along `right`; `y` stays `prev`'s. */
export function lateralOnly(prev: Vector3, next: Vector3, right: Vector3): Vector3 {
  const along = (next.x - prev.x) * right.x + (next.y - prev.y) * right.y + (next.z - prev.z) * right.z;
  return prev.clone().addScaledVector(right, along).setY(prev.y);
}

/** Shift+ArrowLeft/Right: a step along screen right; every other key gives the null vector. */
export function keyPanDelta(key: string, position: Vector3, target: Vector3, ratio = PAN_KEY_STEP): Vector3 {
  if (key !== "ArrowLeft" && key !== "ArrowRight") return new Vector3();
  const sign = key === "ArrowRight" ? 1 : -1;
  return lateralAxis(position, target).multiplyScalar(sign * ratio * position.distanceTo(target));
}
