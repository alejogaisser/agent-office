import { Vector3 } from "three";
import type { IslandModel } from "../view-models";
import { makeIsland, recipeId } from "./voxel-recipes";

export interface Island {
  model: IslandModel;
  center: Vector3;
  recipe: ReturnType<typeof makeIsland>;
  born: number;
  building: number | null;
}

export interface Route {
  from: string;
  to: string;
  fixtureOnly: boolean;
  points: Vector3[];
  building: number | null;
}

const recipes = new Map<string, ReturnType<typeof makeIsland>>();
const mainAngles = [2.94, -0.33, -1.72, 1.36, -0.96, 2.14, -2.46, 0.62];

function position(islands: Map<string, Island>, model: IslandModel, radius: number): Vector3 {
  if (!model.parentId) return new Vector3();
  const parent = islands.get(model.parentId);
  const origin = parent?.center ?? new Vector3();
  const isDirect = !parent || parent.center.lengthSq() === 0;
  const placed = [...islands.values()];
  const siblingCount = placed.filter((island) => island.model.parentId === model.parentId).length;
  const offset = isDirect ? 0 : Math.atan2(origin.z, origin.x);
  const angle = isDirect ? mainAngles[siblingCount % mainAngles.length] : offset + (siblingCount % 2 ? 0.77 : -1.05);
  const initialGap = isDirect ? 16 : 12;
  const baseDistance = Math.max(isDirect ? 38 : 27, (parent?.recipe.radius ?? 10) + radius + initialGap);
  const distance = baseDistance + (isDirect ? 17 * Math.floor(siblingCount / mainAngles.length) : 12 * Math.floor(siblingCount / 2));
  for (let attempt = 0; ; attempt++) {
    const heading = angle + (attempt % 7 === 0 ? 0 : (attempt % 2 ? 1 : -1) * Math.ceil((attempt % 7) / 2) * 0.19);
    const spacing = distance + Math.floor(attempt / 7) * 8;
    const point = new Vector3(
      Math.round(origin.x + Math.cos(heading) * spacing), 0, Math.round(origin.z + Math.sin(heading) * spacing),
    );
    if (point.length() > origin.length() + 8 && placed.every((island) => island.center.distanceTo(point) >= island.recipe.radius + radius + 8)) {
      return point;
    }
  }
}

export function createIsland(islands: Map<string, Island>, model: IslandModel, now: number): Island {
  const id = recipeId(model.roleKey, model.agentId === "main");
  const recipe = recipes.get(id) ?? makeIsland(id);
  recipes.set(id, recipe);
  const previous = islands.get(model.agentId);
  return {
    model,
    center: previous?.center ?? position(islands, model, recipe.radius),
    recipe,
    born: previous?.born ?? now,
    building: previous?.building ?? null,
  };
}

export function routeKey(from: string, to: string): string {
  return JSON.stringify([from, to].sort());
}

export function makeRoute(from: Island, to: Island, fixtureOnly = false): Route {
  const cells: Vector3[] = [];
  const centers = [from.center, to.center];
  if (fixtureOnly) {
    // The demonstration route bends around the Main terrace instead of crossing it.
    const between = to.center.clone().sub(from.center);
    const bend = new Vector3(between.z, 0, -between.x).normalize();
    if (bend.x + bend.z < 0) bend.negate();
    bend.multiplyScalar(Math.max(20, between.length() * 0.38)).add(from.center.clone().lerp(to.center, 0.5));
    bend.set(Math.round(bend.x), 0, Math.round(bend.z));
    centers.splice(1, 0, bend);
  }
  function terraceDistance(x: number, z: number, island: Island): number {
    const a = Math.abs(island.center.x - x), b = Math.abs(island.center.z - z);
    return Math.max(a, b, (a + b) / 1.75);
  }
  // Sample a four-connected path so travel and lantern spacing use the same distance.
  for (let i = 1; i < centers.length; i++) {
    const origin = centers[i - 1], end = centers[i];
    const dx = end.x - origin.x, dz = end.z - origin.z;
    const runX = Math.abs(dx), runZ = Math.abs(dz);
    let x = 0, z = 0;
    while (x < runX || z < runZ) {
      if (z === runZ || (x < runX && (x + 0.5) * runZ < (z + 0.5) * runX)) x++;
      else z++;
      const cellX = origin.x + x * Math.sign(dx);
      const cellZ = origin.z + z * Math.sign(dz);
      if (terraceDistance(cellX, cellZ, from) < from.recipe.radius - 0.5 || terraceDistance(cellX, cellZ, to) < to.recipe.radius - 0.5) continue;
      cells.push(new Vector3(cellX, 0.22, cellZ));
    }
  }
  return {
    from: from.model.agentId,
    to: to.model.agentId,
    fixtureOnly,
    points: cells,
    building: null,
  };
}
