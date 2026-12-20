import { CubicBezierCurve3, Vector3 } from "three";
import type { IslandModel } from "../view-models";
import { OVERVIEW_DIRECTION } from "./voxel-camera";
import type { MeshedRecipe } from "./voxel-mesh";

/** N1: where a direct child of Main sits: its team, the ring (-1: spiral fallback) and the slot on it. */
export interface Sector {
  team: string;
  ring: 0 | 1 | -1;
  slot: number;
}

export interface Island {
  model: IslandModel;
  center: Vector3;
  recipe: MeshedRecipe;
  born: number;
  building: number | null;
  sector: Sector | null;
}

export interface Route {
  from: string;
  to: string;
  fixtureOnly: boolean;
  points: Vector3[];
  building: number | null;
}

// N1: ring 0 has 8 slots 45° apart starting at 3.10 rad (where the first island always fell); ring 1 has 8 slots
// between them, RING_STEP further out. Each team prefers a slot and grows by adjacency towards the camera's front.
export const RING0_START = 3.10;
export const SLOT_STEP = Math.PI / 4;
export const RING_STEP = 68;
const SLOTS = 8;
export const PREFERRED_SLOT: Record<string, number> = { software: 0, general: 4, product: 2, content: 6, game: 2 };
const UNKNOWN_TEAM_SLOT = 6;
export const FRONT_ANGLE = Math.atan2(OVERVIEW_DIRECTION.z, OVERVIEW_DIRECTION.x);
const PUSHES = [0, 2, 4];
const ATTEMPT_CAP = 70;

const stats = { bridgeWaived: 0, overflow: 0 };
/** Counters of the placements that gave up a rule: a bridge check waived, a team that left its rings. */
export const layoutStats = () => ({ ...stats });

type Footprint = Pick<Island["recipe"], "halfX" | "halfZ">;
const radius = ({ halfX, halfZ }: Footprint) => Math.hypot(halfX, halfZ);

export function terraceGapRatio(from: Island, to: Island, main: Island): number {
  const gap = from.center.distanceTo(to.center) - radius(from.recipe) - radius(to.recipe);
  return gap / (2 * radius(main.recipe));
}

interface Placement {
  center: Vector3;
  sector: Sector | null;
}

const inBox = (point: Vector3, { center, recipe }: Island) =>
  Math.abs(point.x - center.x) <= recipe.halfX && Math.abs(point.z - center.z) <= recipe.halfZ;

/**
 * The test every candidate passes: the separation of always, and (when `bridges`) bridges that do not cross other
 * islands: the new bridge enters no box but its ends', and no placed bridge enters the new box. makeRoute is untouched.
 */
function candidateTest(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, parent: Island | undefined) {
  const placed = [...islands.values()];
  const main = placed.find((island) => !island.model.parentId);
  const gap = Math.min(16, (main ? 2 * radius(main.recipe) : 64) * 0.42);
  const mine = radius(recipe);
  let routes: Route[] | undefined;
  const placedRoutes = () => routes ??= placed.flatMap((island) => {
    const from = island.model.parentId ? islands.get(island.model.parentId) : undefined;
    return from && island.model.agentId !== model.agentId ? [makeRoute(from, island)] : [];
  });
  const spaced = (point: Vector3) => placed.every((island) => island.center.distanceTo(point) >= radius(island.recipe) + mine + gap);
  const clear = (point: Vector3) => {
    const temp: Island = { model, center: point, recipe, born: 0, building: null, sector: null };
    if (parent) {
      const route = makeRoute(parent, temp).points;
      if (placed.some((island) => island !== parent && island.model.agentId !== model.agentId
        && route.some((p) => inBox(p, island)))) return false;
    }
    return placedRoutes().every((route) => !route.points.some((p) => inBox(p, temp)));
  };
  return (point: Vector3, bridges: boolean) => spaced(point) && (!bridges || clear(point));
}

type Test = ReturnType<typeof candidateTest>;

/** The search of always: a heading fan and a growing distance; after ATTEMPT_CAP tries the bridges stop being checked. */
function search(origin: Vector3, angle: number, distance: number, test: Test): Vector3 {
  for (let attempt = 0; ; attempt++) {
    const heading = angle + (attempt % 7 === 0 ? 0 : (attempt % 2 ? 1 : -1) * Math.ceil((attempt % 7) / 2) * 0.19);
    const headingVector = new Vector3(Math.cos(heading), 0, Math.sin(heading));
    const spacing = distance + Math.floor(attempt / 7) * 8;
    const point = new Vector3(
      Math.round(origin.x + headingVector.x * spacing), 0, Math.round(origin.z + headingVector.z * spacing),
    );
    if (point.length() <= origin.length() + 14) continue;
    if (attempt < ATTEMPT_CAP) {
      if (test(point, true)) return point;
    } else if (test(point, false)) {
      if (!test(point, true)) stats.bridgeWaived++;
      return point;
    }
  }
}

const slotAngle = (ring: 0 | 1, slot: number) => RING0_START + slot * SLOT_STEP + (ring === 1 ? SLOT_STEP / 2 : 0);
const wrap = (slot: number) => ((slot % SLOTS) + SLOTS) % SLOTS;
const angleBetween = (a: number, b: number) => Math.abs(((a - b + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
const slotDistance = (a: number, b: number) => Math.min(wrap(a - b), wrap(b - a));

/** Direct child of Main (or of nothing): the slot of its team's arc on ring 0, else ring 1, else the spiral of before. */
function sectorPosition(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, parent: Island | undefined): Placement {
  const origin = new Vector3();
  const test = candidateTest(islands, model, recipe, parent);
  const team = model.team ?? "general";
  const preferred = PREFERRED_SLOT[team] ?? UNKNOWN_TEAM_SLOT;
  const base = (parent ? radius(parent.recipe) : 14) + radius(recipe) + 17;
  const sectors = [...islands.values()].flatMap((island) => island.sector ? [island.sector] : []);
  const ring0: (string | null)[] = Array.from({ length: SLOTS }, () => null);
  const ring1 = new Set<number>();
  for (const s of sectors) {
    if (s.ring === 0) ring0[s.slot] = s.team;
    else if (s.ring === 1) ring1.add(s.slot);
  }
  const mine = ring0.map((owner, slot) => (owner === team ? slot : -1)).filter((slot) => slot >= 0);

  // a free slot inside a team's arc (between two of its slots, not along the longest way round) is kept for that team
  const reserved = new Map<number, string>();
  for (const owner of new Set(ring0.flatMap((o) => (o ? [o] : [])))) {
    const own = ring0.flatMap((o, slot) => (o === owner ? [slot] : []));
    const gaps = own.map((slot, k) => ({ from: slot, size: wrap(own[(k + 1) % own.length] - slot) - 1 }));
    const longest = gaps.reduce((best, gap) => (gap.size > best.size ? gap : best), gaps[0]);
    for (const gap of gaps) {
      if (gap === longest) continue;
      for (let k = 1; k <= gap.size; k++) if (!ring0[wrap(gap.from + k)]) reserved.set(wrap(gap.from + k), owner);
    }
  }
  const reservedFor = (slot: number) => reserved.get(slot) ?? null;
  const front = (ring: 0 | 1) => (a: number, b: number) =>
    angleBetween(slotAngle(ring, a), FRONT_ANGLE) - angleBetween(slotAngle(ring, b), FRONT_ANGLE) || a - b;
  const order = (ring: 0 | 1, slots: number[], key: (slot: number) => number = () => 0) =>
    [...new Set(slots)].sort((a, b) => key(a) - key(b) || front(ring)(a, b));

  const place = (ring: 0 | 1, slot: number): Vector3 | null => {
    const angle = slotAngle(ring, slot);
    const distance = base + (ring === 1 ? RING_STEP : 0);
    for (const push of PUSHES) {
      const point = new Vector3(Math.round(Math.cos(angle) * (distance + push)), 0, Math.round(Math.sin(angle) * (distance + push)));
      if (test(point, true)) return point;
    }
    return null;
  };
  const first = (ring: 0 | 1, slots: number[]): Placement | null => {
    for (const slot of slots) {
      const center = place(ring, slot);
      if (center) return { center, sector: { team, ring, slot } };
    }
    return null;
  };

  const all = Array.from({ length: SLOTS }, (_, slot) => slot);
  const open = all.filter((slot) => !ring0[slot]);
  const usable = open.filter((slot) => !reservedFor(slot));
  let found: Placement | null;
  if (!mine.length) {
    const roomy = usable.filter((slot) => !ring0[wrap(slot - 1)] && !ring0[wrap(slot + 1)]);
    const away = (slot: number) => slotDistance(slot, preferred);
    found = first(0, usable.includes(preferred) ? [preferred] : [])
      ?? first(0, order(0, roomy, away))
      ?? first(0, order(0, usable, away));
  } else {
    const kept = open.filter((slot) => reservedFor(slot) === team);
    const next = usable.filter((slot) => mine.some((own) => slotDistance(slot, own) === 1));
    found = first(0, order(0, kept)) ?? first(0, order(0, next));
  }
  if (!found) {
    const between = (slot: number) => [slot, wrap(slot + 1)].filter((s) => ring0[s] === team).length;
    const free = all.filter((slot) => !ring1.has(slot));
    const near = mine.length ? free.filter((slot) => between(slot) > 0) : free;
    const rank = mine.length
      ? (slot: number) => 2 - between(slot)
      : (slot: number) => Math.round(angleBetween(slotAngle(1, slot), slotAngle(0, preferred)) * 1000);
    found = first(1, order(1, near, rank));
  }
  if (found) return found;

  stats.overflow++;
  const siblings = [...islands.values()].filter((island) => island.model.parentId === model.parentId).length;
  const angle = slotAngle(0, mine[0] ?? preferred);
  return { center: search(origin, angle, base + 26 * Math.floor(siblings / SLOTS), test), sector: { team, ring: -1, slot: -1 } };
}

/** A grandchild stays on its parent's branch, as before; the bridge check is the only addition. */
function branchPosition(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, parent: Island): Placement {
  const origin = parent.center;
  const siblingCount = [...islands.values()].filter((island) => island.model.parentId === model.parentId).length;
  const angle = Math.atan2(origin.z, origin.x) + (siblingCount % 2 ? 0.77 : -1.05);
  const distance = radius(parent.recipe) + radius(recipe) + 17 + 18 * Math.floor(siblingCount / 2);
  return { center: search(origin, angle, distance, candidateTest(islands, model, recipe, parent)), sector: null };
}

function position(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe): Placement {
  if (!model.parentId) return { center: new Vector3(), sector: null };
  const parent = islands.get(model.parentId);
  return !parent || parent.center.lengthSq() === 0
    ? sectorPosition(islands, model, recipe, parent)
    : branchPosition(islands, model, recipe, parent);
}

export function createIsland(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, now: number): Island {
  const previous = islands.get(model.agentId);
  const placed = previous ?? position(islands, model, recipe);
  return {
    model,
    center: placed.center,
    sector: placed.sector,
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
    const { blocks, terraceStart, terraceEnd } = island.recipe;
    for (let i = terraceStart; i < terraceEnd; i += 4) {
      const half = blocks[i + 3] / 2;
      const x = rayInterval(blocks[i], half, outward.x);
      const z = rayInterval(blocks[i + 2], half, outward.z);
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
