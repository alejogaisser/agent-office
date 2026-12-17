import { CubicBezierCurve3, Vector3 } from "three";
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
const mainAngles = [3.10, 0.24, -1.60, 1.56, -0.66, 2.14, -2.46, 0.77];

type Footprint = Pick<Island["recipe"], "halfX" | "halfZ">;
const radius = ({ halfX, halfZ }: Footprint) => Math.hypot(halfX, halfZ);

export function terraceGapRatio(from: Island, to: Island, main: Island): number {
  const gap = from.center.distanceTo(to.center) - radius(from.recipe) - radius(to.recipe);
  return gap / (2 * radius(main.recipe));
}

function position(islands: Map<string, Island>, model: IslandModel, recipe: Footprint): Vector3 {
  if (!model.parentId) return new Vector3();
  const parent = islands.get(model.parentId);
  const origin = parent?.center ?? new Vector3();
  const isDirect = !parent || parent.center.lengthSq() === 0;
  const placed = [...islands.values()];
  const siblingCount = placed.filter((island) => island.model.parentId === model.parentId).length;
  const offset = isDirect ? 0 : Math.atan2(origin.z, origin.x);
  const angle = isDirect ? mainAngles[siblingCount % mainAngles.length] : offset + (siblingCount % 2 ? 0.77 : -1.05);
  const main = placed.find((island) => !island.model.parentId);
  const mainWidth = main ? 2 * radius(main.recipe) : 64;
  const baseDistance = (parent ? radius(parent.recipe) : 14) + radius(recipe) + mainWidth * 0.62 + 2;
  const distance = baseDistance + (isDirect ? 22 * Math.floor(siblingCount / mainAngles.length) : 14 * Math.floor(siblingCount / 2));
  for (let attempt = 0; ; attempt++) {
    const heading = angle + (attempt % 7 === 0 ? 0 : (attempt % 2 ? 1 : -1) * Math.ceil((attempt % 7) / 2) * 0.19);
    const headingVector = new Vector3(Math.cos(heading), 0, Math.sin(heading));
    const spacing = distance + Math.floor(attempt / 7) * 8;
    const point = new Vector3(
      Math.round(origin.x + headingVector.x * spacing), 0, Math.round(origin.z + headingVector.z * spacing),
    );
    if (point.length() <= origin.length() + 14) continue;
    if (placed.every((island) => island.center.distanceTo(point)
      >= radius(island.recipe) + radius(recipe) + mainWidth * 0.42)) return point;
  }
}

export function createIsland(islands: Map<string, Island>, model: IslandModel, now: number): Island {
  const id = recipeId(model.roleKey, model.agentId === "main");
  const recipe = recipes.get(id) ?? makeIsland(id);
  recipes.set(id, recipe);
  const previous = islands.get(model.agentId);
  return {
    model,
    center: previous?.center ?? position(islands, model, recipe),
    recipe,
    born: previous?.born ?? now,
    building: previous?.building ?? null,
  };
}

export function routeKey(from: string, to: string): string {
  return JSON.stringify([from, to].sort());
}

export function makeRoute(from: Island, to: Island, fixtureOnly = false): Route {
  const between = to.center.clone().sub(from.center);
  const bend = new Vector3(between.z, 0, -between.x).normalize();
  if (bend.x + bend.z < 0) bend.negate();
  const length = between.length();
  const midpoint = from.center.clone().lerp(to.center, 0.5)
    .addScaledVector(bend, fixtureOnly ? Math.max(20, length * 0.49) : Math.min(9, length * 0.13));

  function terraceEdge(island: Island): Vector3 {
    const outward = midpoint.clone().sub(island.center).normalize();
    let edge = 0;
    // Intersect the ray with the actual base blocks so diagonal routes begin at the cliff.
    for (const block of island.recipe.blocks) {
      if (block.y !== 0) continue;
      const half = (block.size ?? 1) / 2;
      const x = rayInterval(block.x, half, outward.x);
      const z = rayInterval(block.z, half, outward.z);
      const exit = Math.min(x[1], z[1]);
      if (exit >= Math.max(0, x[0], z[0])) edge = Math.max(edge, exit);
    }
    return island.center.clone().addScaledVector(outward, edge).setY(1.25);
  }

  const start = terraceEdge(from), end = terraceEdge(to);
  const lift = Math.min(7.5, Math.max(3, start.distanceTo(end) * 0.12));
  const first = start.clone().lerp(midpoint, 0.64).setY(lift);
  const second = end.clone().lerp(midpoint, 0.64).setY(lift);
  const curve = new CubicBezierCurve3(start, first, second, end);
  curve.arcLengthDivisions = 48;
  return {
    from: from.model.agentId,
    to: to.model.agentId,
    fixtureOnly,
    points: curve.getSpacedPoints(Math.max(12, Math.ceil(curve.getLength() / 1.5))),
    building: null,
  };
}

function rayInterval(center: number, half: number, direction: number): [number, number] {
  if (direction === 0) return Math.abs(center) <= half ? [0, Infinity] : [Infinity, -Infinity];
  const a = (center - half) / direction, b = (center + half) / direction;
  return [Math.min(a, b), Math.max(a, b)];
}
