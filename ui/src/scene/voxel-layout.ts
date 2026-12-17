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

export const voxelViewDirection = new Vector3(0.78, 0.67, 1).normalize();
export const voxelViewHorizontal = new Vector3(0, 1, 0).cross(voxelViewDirection).normalize();
export const voxelViewVertical = voxelViewDirection.clone().cross(voxelViewHorizontal).normalize();

type Footprint = Pick<Island["recipe"], "halfX" | "halfZ" | "radius">;

export function projectedTerraceWidth(footprint: Footprint): number {
  return 2 * (Math.abs(voxelViewHorizontal.x) * footprint.halfX
    + Math.abs(voxelViewHorizontal.z) * footprint.halfZ);
}

export function projectedTerraceGap(origin: Vector3, from: Footprint, destination: Vector3, to: Footprint): number {
  const delta = destination.clone().sub(origin);
  const dx = delta.dot(voxelViewHorizontal), dy = delta.dot(voxelViewVertical);
  const distance = Math.hypot(dx, dy);
  if (!distance) return 0;
  const x = Math.abs(voxelViewHorizontal.x * dx + voxelViewVertical.x * dy) / distance;
  const z = Math.abs(voxelViewHorizontal.z * dx + voxelViewVertical.z * dy) / distance;
  return distance - x * (from.halfX + to.halfX) - z * (from.halfZ + to.halfZ);
}

export function projectedTerraceGapRatio(from: Island, to: Island, main: Island): number {
  return projectedTerraceGap(from.center, from.recipe, to.center, to.recipe) / projectedTerraceWidth(main.recipe);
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
  const mainWidth = main ? projectedTerraceWidth(main.recipe) : 48;
  const baseDistance = (parent?.recipe.radius ?? 10) + recipe.radius + (isDirect ? 23 : 17);
  const distance = baseDistance + (isDirect ? 17 * Math.floor(siblingCount / mainAngles.length) : 12 * Math.floor(siblingCount / 2));
  for (let attempt = 0; ; attempt++) {
    const heading = angle + (attempt % 7 === 0 ? 0 : (attempt % 2 ? 1 : -1) * Math.ceil((attempt % 7) / 2) * 0.19);
    const headingVector = new Vector3(Math.cos(heading), 0, Math.sin(heading));
    const projectedStep = Math.hypot(headingVector.dot(voxelViewHorizontal), headingVector.dot(voxelViewVertical));
    const nominal = origin.clone().addScaledVector(headingVector, distance);
    const shortfall = parent ? mainWidth * 0.56 - projectedTerraceGap(origin, parent.recipe, nominal, recipe) : 0;
    const spacing = distance + Math.max(0, shortfall + 1) / projectedStep + Math.floor(attempt / 7) * 8;
    const point = new Vector3(
      Math.round(origin.x + headingVector.x * spacing), 0, Math.round(origin.z + headingVector.z * spacing),
    );
    if (point.length() <= origin.length() + 10) continue;
    if (parent && projectedTerraceGap(origin, parent.recipe, point, recipe) < mainWidth * 0.56) continue;
    if (placed.every((island) => island.center.distanceTo(point) >= island.recipe.radius + recipe.radius + 11
      && projectedTerraceGap(island.center, island.recipe, point, recipe) >= mainWidth * 0.34)) return point;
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
