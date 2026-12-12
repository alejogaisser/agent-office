import type * as THREE from "three";
import type { FloorPlan } from "../types";
import { Mesher, P, chair, coffee, cooler, plant, table, tv } from "./props";

export const COMMON_LABELS = new Set(["cafe", "meeting", "restrooms", "printer", "water", "reception"]);

export interface DecorCounts {
  rugs: number;
  doors: number;
  ceiling: number;
  teamSign: number;
  windows: number;
  common: number;
  roleRooms: number;
  themed: number;
  equippedDesks: number;
}

export function buildCommon(m: Mesher, key: string): void {
  switch (key) {
    case "cafe":
      table(m, 2.55, 0.77, 0, 3.3, 0.8);
      coffee(m, 1.07, 0.65);
      m.push(4.95, 0.82);
      m.box(0, 0, 0, 0.85, 1.75, 0.68, P.white);
      m.box(0, 1.05, 0.36, 0.74, 0.045, 0.04, P.metal);
      for (const x of [2.05, 3.2]) {
        m.push(x, 1.65);
        m.cyl(0, 0, 0, 0.075, 0.56, P.metal);
        m.cyl(0, 0.55, 0, 0.22, 0.065, P.teal);
      }
      break;
    case "meeting":
      m.push(3, 1.6);
      // An eight-sided cylinder with the oval scaled along the long axis.
      m.oval(0, 0.69, 0, 1.48, 0.63, 0.075, P.wood);
      for (const x of [-0.8, 0.8]) m.cyl(x, 0, 0, 0.11, 0.69, P.metal);
      for (const x of [2, 3, 4]) {
        chair(m, x, 0.77, 0, P.navy);
        chair(m, x, 2.47, Math.PI, P.navy);
      }
      tv(m, 5.45, 0.36);
      break;
    case "restrooms":
      m.push(1.5, 1.15);
      m.box(0, 0, 0, 0.09, 1.42, 1.85, P.teal);
      for (const x of [-0.65, 0.65]) {
        m.box(x, 0.4, -0.81, 1.16, 0.95, 0.08, P.teal);
        m.box(x, 0, -0.35, 0.38, 0.65, 0.23, P.white);
        m.cyl(x, 0.26, -0.06, 0.23, 0.17, P.white);
      }
      break;
    case "printer":
      table(m, 1.5, 1.02, 0, 1.32, 0.72, P.metal);
      m.push(1.5, 1.02);
      m.box(0, 0.73, 0, 0.76, 0.39, 0.53, P.dark);
      m.box(0, 0.83, 0.31, 0.55, 0.055, 0.32, P.metal);
      m.box(0, 0.89, 0.34, 0.37, 0.015, 0.22, P.paper);
      break;
    case "water":
      cooler(m, 1.5, 1.0);
      m.push(0.66, 1.0);
      m.cyl(0, 0, 0, 0.2, 0.48, P.metal);
      break;
    case "reception":
      table(m, 1.34, 1.15, 0, 1.8, 0.65, P.darkWood);
      table(m, 0.58, 1.62, Math.PI / 2, 1.05, 0.55, P.darkWood);
      m.push(1.5, 0.35);
      m.box(0, 0.72, 0, 1.3, 0.48, 0.08, P.teal);
      plant(m, 2.42, 1.0);
      break;
  }
}

/**
 * v3: detail geometry only (corridor rugs, door lintels, window frames, the stairs sign).
 * Sky panes, ceiling panels and the pulse are gone: the wireframe office has no daylight.
 */
export function buildFloorDecor(plan: FloorPlan): { detail: THREE.BufferGeometry; counts: DecorCounts; dispose(): void } {
  const counts: DecorCounts = {
    rugs: 0, doors: 0, ceiling: 0, teamSign: 0, windows: 0, common: 0,
    roleRooms: 0, themed: 0, equippedDesks: 0,
  };
  const detail = new Mesher();
  const color = P.dark; // inert: the floor scene repaints every vertex color from the tokens

  for (const r of plan.corridors) {
    const horizontal = r.w > r.d;
    const len = horizontal ? r.w : r.d;
    detail.push(r.x + r.w / 2, r.z + r.d / 2, horizontal ? 0 : Math.PI / 2);
    detail.box(0, 0.006, 0, len - 0.55, 0.015, 1.2, color);
    detail.box(0, 0.021, 0, len - 0.75, 0.006, 0.99, color);
    counts.rugs++;
  }

  function windowAt(x: number, z: number, rotation: number): void {
    detail.push(x, z, rotation);
    detail.box(0, 0.69, 0, 2.1, 0.13, 0.16, color);
    detail.box(0, 1.52, 0, 2.1, 0.11, 0.16, color);
    for (const side of [-0.98, 0, 0.98]) detail.box(side, 0.79, 0, 0.11, 0.77, 0.16, color);
    counts.windows++;
  }

  for (const c of plan.cells) {
    const south = Math.abs(c.door[1] - c.rect.z - c.rect.d) < 0.01;
    const { x, z, w, d } = c.rect;
    detail.push(c.door[0], c.door[1] + (south ? -0.08 : 0.08));
    detail.box(0, 1.18, 0, 1.63, 0.19, 0.16, color);
    detail.box(0, 1.23, south ? 0.085 : -0.085, 0.93, 0.07, 0.025, color);
    counts.doors++;
    if (z === 0) windowAt(x + w / 2, z + 0.075, 0);
    if (z + d === plan.depth) windowAt(x + w / 2, z + d - 0.075, 0);
    if (x === 0) windowAt(x + 0.075, z + d / 2, Math.PI / 2);
    if (COMMON_LABELS.has(c.key)) counts.common++;
    if (c.kind === "stairs") {
      detail.push(x + w - 0.73, z + 0.6);
      detail.box(0, 0, 0, 0.58, 0.12, 0.42, color);
      detail.box(0, 0.12, 0, 0.09, 1.33, 0.09, color);
      detail.box(0, 0.82, 0, 1.14, 0.66, 0.09, color);
      for (const index of [0, 1, 2]) detail.box(0, 0.94 + index * 0.16, 0.06, 0.86, 0.065, 0.03, color);
      counts.teamSign++;
    }
  }

  const geometry = detail.build();
  return { detail: geometry, counts, dispose: () => geometry.dispose() };
}
