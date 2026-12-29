import { CubicBezierCurve3, PerspectiveCamera, Vector3 } from "three";
import type { IslandModel } from "../view-models";
import { FIELD_OF_VIEW, FRAME_LOW, FRAME_TALL, OVERVIEW_DIRECTION, fitPerspective, islandBounds, islandBox, type CameraPose } from "./voxel-camera";
import type { MeshedRecipe } from "./voxel-mesh";
import { PAN_KEY_STEP, panExcess, panZone } from "./voxel-pan";

export interface Island {
  model: IslandModel;
  center: Vector3;
  recipe: MeshedRecipe;
  born: number;
  building: number | null;
  /** N1: the island the bridge to this one starts from (Main for a hub, the team hub for a direct child, the parent below). */
  anchor: string | null;
  /** N1: the team, when this island is the hub of a team. */
  hub: string | null;
}

export interface Route {
  from: string;
  to: string;
  fixtureOnly: boolean;
  points: Vector3[];
  building: number | null;
  /** N1: ms a bridge takes to build when it is one leg of a two-leg relay (BUILD when missing). */
  buildSpan?: number;
}

// N1: Main in the middle, one hub island ("nudo") per team that has a direct child of Main, and the islands of the team
// around its hub. Directions are screen compass degrees from FRONT_ANGLE towards the left of the screen (+ is left).
export const HUB_PREFIX = "hub:";
export const FRONT_ANGLE = Math.atan2(OVERVIEW_DIRECTION.z, OVERVIEW_DIRECTION.x);
export const TEAM_COMPASS: Record<string, number> = { software: 90, general: -90, content: -45, product: 135, game: -135 };
export const SPARE_COMPASS = [45, 0, 180];
/**
 * ADR 0047: the hub of whoever takes over (`relevo`) has the direction of the games, the only free one without a panel over
 * it. With both, the first to arrive has it and the other goes to the back, in the middle. It is not one more entry of
 * TEAM_COMPASS: the known directions are kept free of agents, so one more would move islands in worlds without a relay.
 */
export const RELAY_HUB = "relevo";
const SHARED_WITH: Record<string, string> = { [RELAY_HUB]: "game", game: RELAY_HUB };
const SHARED_BACK = 180;
const compassTeam = (team: string) => (team === RELAY_HUB ? "game" : team);
/** Free space between the edges of two islands along the line of their centres, by class of pair. */
export const GAP = { mainHub: 60, link: 28, team: 24, other: 36 } as const;
/**
 * The fan of a team around its hub: rings RING_STEP apart (closer for the big islands: `ringsFor`), and on each ring the
 * headings (°) off the Main→hub axis every `step`. Up to `limit` off the axis; the headings past `free` only while the
 * neighbouring compass direction has no hub ("borrowed"). Of the places where it fits, an island takes the one that costs
 * least: near the middle of the overview, hiding none of those that came before and leaving headings for the bridges of who
 * comes next. Nothing of that depends on who comes later nor on whether a hub is there yet, so an island that is placed
 * again, on coming back to a session or on coming back itself, takes the same place.
 */
export const FAN = { step: 8, limit: 104, free: 56, rings: 6 } as const;
/** The least distance between two rings of a fan. */
export const RING_STEP = 72;
/**
 * ADR 0057: the rings of a fan for this island. Two big ones in rings 72 apart would touch, and the next free ring would be
 * too far: when its size plus the gap of a team is more than that, it looks every part of that size
 * (RING_PARTS). The islands of up to 48 cells keep the rings of always.
 */
export function ringsFor(recipe: Footprint, u: { x: number; z: number }): { step: number; count: number } {
  const whole = Math.ceil(2 * support(recipe, u) + GAP.team);
  return whole > RING_STEP ? { step: whole / RING_PARTS, count: FAN.rings * RING_PARTS } : { step: RING_STEP, count: FAN.rings };
}
const RING_PARTS = 3;
/** The most a bridge leaves the line between its two islands (makeRoute). */
const BRIDGE_BOW = 9;
const PUSHES = [0, 2, 4];
const HUB_PUSHES = [0, 4, 8, 12, 16, 20];
const FAN_LIMIT = 45;
const ATTEMPT_CAP = 70;
const DEG = Math.PI / 180;

const stats = { bridgeWaived: 0, overflow: 0, borrowed: 0, orphan: 0 };
/** Counters of the placements that gave up a rule: a bridge check waived, a spiral, a borrowed slot, a child without hub. */
export const layoutStats = () => ({ ...stats });

type Footprint = Pick<Island["recipe"], "halfX" | "halfZ">;
const radius = ({ halfX, halfZ }: Footprint) => Math.hypot(halfX, halfZ);

export const hubId = (team: string) => `${HUB_PREFIX}${team}`;
export const isHub = (id: string) => id.startsWith(HUB_PREFIX);

/** Radius of the island's ellipse along the unit direction `u` (x, z). */
export function support({ halfX, halfZ }: Footprint, u: { x: number; z: number }): number {
  const d = Math.hypot(halfZ * u.x, halfX * u.z);
  return d === 0 ? Math.max(halfX, halfZ) : (halfX * halfZ) / d;
}

// ADR 0057: how a place looks from the overview, to choose between the free ones. The camera is taken over Main, looking from
// OVERVIEW_DIRECTION at VIEW_DISTANCE: close to where it is with many islands, and always the same, so what arrives later
// moves nobody. Each recipe has the outline of its blocks from there, in squares of SQUARE blocks.
const VIEW_DISTANCE = 380;
const SQUARE = 3;
/** Closer to that camera than this, an island is beside it: it is out of the frame. */
const NEAREST = 60;
/** What hiding (or being hidden by) a whole island is worth, in blocks away from the middle of the frame. */
const HIDDEN_COST = 700;
/** What each degree around its hub that an island takes is worth, in the same blocks: the bridges of who comes next go through there. */
const HEADING_COST = 5.5;
/** The role of the island of a whole session that joined (task-place.ts). */
const SESSION_ROLE = "session";
/**
 * ADR 0063: the headings (°) off the Main→hub axis of the sessions that joined, in turns. A session brings its own islands
 * with it, so each one gets a side: they stay out of each other's way, and one that is missing moves fewer of the rest.
 */
const SESSION_LANES = [-40, 40, 0];
/** What a place costs a session: each block between it and its hub past the gap of a bridge, and each degree off its heading. */
const AWAY_COST = 2, LANE_COST = 1;
/** From the middle of the frame to its top, with room for an island that is cut a little; what is past it counts OUTSIDE_COST times more. */
const FRAME_REACH = 130;
const OUTSIDE_COST = 2;
/** Width by height of the frame the places are compared with. */
const VIEW_ASPECT = 16 / 9;
const SIDEWAYS = new Vector3(0, 1, 0).cross(OVERVIEW_DIRECTION).normalize();
const UPWARDS = new Vector3().crossVectors(OVERVIEW_DIRECTION, SIDEWAYS).normalize();
type Spot = Pick<Island, "center" | "recipe">;
interface Outline { left: number; low: number; width: number; height: number; filled: Uint8Array; count: number }
const outlines = new WeakMap<object, Outline>();
function outlineOf(recipe: MeshedRecipe): Outline {
  let outline = outlines.get(recipe);
  if (!outline) {
    const { blocks } = recipe, squares = new Int32Array(blocks.length / 2);
    let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
    for (let i = 0, k = 0; i < blocks.length; i += 4, k += 2) {
      const u = squares[k] = Math.floor((blocks[i] * SIDEWAYS.x + blocks[i + 2] * SIDEWAYS.z) / SQUARE);
      const v = squares[k + 1] = Math.floor((blocks[i] * UPWARDS.x + blocks[i + 1] * UPWARDS.y + blocks[i + 2] * UPWARDS.z) / SQUARE);
      left = Math.min(left, u);
      right = Math.max(right, u);
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
    const width = right - left + 1, height = high - low + 1, filled = new Uint8Array(width * height);
    for (let k = 0; k < squares.length; k += 2) filled[(squares[k + 1] - low) * width + squares[k] - left] = 1;
    outline = { left, low, width, height, filled, count: filled.reduce((sum, x) => sum + x, 0) };
    outlines.set(recipe, outline);
  }
  return outline;
}

/** The part (0 to 1) of the island behind that the one in front hides; the order of the two does not matter. */
export function covered(a: Spot, b: Spot): number {
  const seen = ({ center, recipe }: Spot) => {
    const depth = VIEW_DISTANCE - center.dot(OVERVIEW_DIRECTION);
    return { depth, x: center.dot(SIDEWAYS) / depth, y: center.dot(UPWARDS) / depth, outline: outlineOf(recipe) };
  };
  let front = seen(a), back = seen(b);
  if (front.depth > back.depth) [front, back] = [back, front];
  if (front.depth < NEAREST) return 0;
  const near = front.outline, far = back.outline, scale = front.depth / back.depth;
  const du = (back.x - front.x) * front.depth / SQUARE, dv = (back.y - front.y) * front.depth / SQUARE;
  // Only the squares of the one behind that fall on the box of the one in front: most pairs have none.
  const firstU = Math.max(0, Math.floor((near.left - du) / scale - far.left) - 1), lastU = Math.min(far.width, Math.ceil((near.left + near.width - du) / scale - far.left) + 1);
  const firstV = Math.max(0, Math.floor((near.low - dv) / scale - far.low) - 1), lastV = Math.min(far.height, Math.ceil((near.low + near.height - dv) / scale - far.low) + 1);
  if (firstU >= lastU || firstV >= lastV) return 0;
  let hidden = 0;
  for (let v = firstV; v < lastV; v++) {
    const row = Math.floor((v + far.low + 0.5) * scale + dv) - near.low;
    if (row < 0 || row >= near.height) continue;
    for (let u = firstU; u < lastU; u++) {
      const column = Math.floor((u + far.left + 0.5) * scale + du) - near.left;
      if (column >= 0 && column < near.width) hidden += far.filled[v * far.width + u] & near.filled[row * near.width + column];
    }
  }
  return hidden / far.count;
}

/** How far from the middle of the frame the farthest side of an island is, in blocks at the distance of Main, and more if it is outside. */
function awayFromMiddle({ center, recipe }: Spot): number {
  const { left, low, width, height } = outlineOf(recipe), x = center.dot(SIDEWAYS), y = center.dot(UPWARDS);
  const size = VIEW_DISTANCE / Math.max(NEAREST, VIEW_DISTANCE - center.dot(OVERVIEW_DIRECTION));
  const away = size * Math.max(Math.max(-x - left * SQUARE, x + (left + width) * SQUARE) / VIEW_ASPECT, -y - low * SQUARE, y + (low + height) * SQUARE);
  return away + OUTSIDE_COST * Math.max(0, away - FRAME_REACH);
}

type Placed = Pick<Island, "model" | "center" | "recipe" | "anchor">;

/** Free distance between two islands along their centre line: |ca − cb| − ρa − ρb. */
export function clearance(a: Pick<Island, "center" | "recipe">, b: Pick<Island, "center" | "recipe">): number {
  const between = b.center.clone().sub(a.center).setY(0);
  const length = between.length();
  if (length === 0) return -Infinity;
  const u = { x: between.x / length, z: between.z / length };
  return length - support(a.recipe, u) - support(b.recipe, u);
}

/** The gap a pair of islands has to keep: Main–hub, hub–its child and parent–child, same team, and everything else. */
export function gapOf(a: Pick<Placed, "model" | "anchor">, b: Pick<Placed, "model" | "anchor">): number {
  const [x, y] = [a, b];
  const main = (i: Pick<Placed, "model">) => !i.model.parentId;
  const hub = (i: Pick<Placed, "model">) => isHub(i.model.agentId);
  if ((main(x) && hub(y)) || (main(y) && hub(x))) return GAP.mainHub;
  if (main(x) || main(y)) return GAP.other;
  const linked = (p: Pick<Placed, "model" | "anchor">, c: Pick<Placed, "model" | "anchor">) =>
    c.anchor === p.model.agentId || c.model.parentId === p.model.agentId;
  if (linked(x, y) || linked(y, x)) return GAP.link;
  const same = x.model.team != null && x.model.team === y.model.team;
  return same ? GAP.team : GAP.other;
}

export function terraceGapRatio(from: Island, to: Island, main: Island): number {
  const gap = from.center.distanceTo(to.center) - radius(from.recipe) - radius(to.recipe);
  return gap / (2 * radius(main.recipe));
}

interface Placement {
  center: Vector3;
  anchor: string | null;
}

const inBox = (point: Vector3, { center, recipe }: Pick<Island, "center" | "recipe">) =>
  Math.abs(point.x - center.x) <= recipe.halfX && Math.abs(point.z - center.z) <= recipe.halfZ;

/** Half side of a hub (the plaza is 30×30): used to keep the spots of the hubs still to come free. */
const HUB_HALF = 13.5;

/** The spots where a hub of a compass direction no team has taken yet would go, so no agent settles in them. */
function reservedSpots(islands: Map<string, Island>): Vector3[] {
  const main = mainOf(islands);
  if (!main) return [];
  const taken = new Set([...islands.values()].filter((island) => island.hub !== null).map(compassOf));
  const plaza = plazaOf(islands);
  return [...Object.values(TEAM_COMPASS), ...SPARE_COMPASS].filter((deg) => !taken.has(deg)).map((deg) => {
    const u = unit(FRONT_ANGLE + deg * DEG);
    return hubPoint(main, u, plaza ? support(plaza, u) : HUB_HALF, 0);
  });
}
const plazaOf = (islands: Map<string, Island>) => [...islands.values()].find((island) => island.hub !== null)?.recipe;
/** Where a hub goes along `u`, `push` blocks further than its place. */
function hubPoint({ center, recipe }: Spot, u: { x: number; z: number }, half: number, push: number): Vector3 {
  const distance = support(recipe, u) + half + GAP.mainHub + 1 + push;
  return new Vector3(Math.round(center.x + u.x * distance), 0, Math.round(center.z + u.z * distance));
}

/**
 * The hubs that are not there yet, one per free direction and each on its exact place: whoever is placed now keeps to them, to
 * their bridges and to what they hide, as it will when it is placed again with all the hubs first. None until there is a first hub.
 */
function hubsToCome(islands: Map<string, Island>): Island[] {
  const main = mainOf(islands), recipe = plazaOf(islands);
  if (!main || !recipe) return [];
  return reservedSpots(islands).map((center) => {
    const team = `?${center.x},${center.z}`;
    return { model: { ...main.model, agentId: hubId(team), parentId: main.model.agentId, team }, center, recipe, born: 0, building: null,
      anchor: main.model.agentId, hub: team };
  });
}

/**
 * The test every candidate passes: the separation of its class of pair with every placed island, and (when `bridges`)
 * bridges that do not cross other islands: the new bridge enters no box but its ends', and no placed bridge enters the
 * new box. makeRoute is untouched.
 */
interface Bounded { route: Route; minX: number; maxX: number; minZ: number; maxZ: number }
/** The routes of the placed islands (with the x/z bounds of their points) and the hubs still to come, shared by the tests of one placement. */
interface PlacedRoute { from: Island; island: Island; area: Area; exact?: Bounded }
type RouteCache = { routes?: PlacedRoute[]; toCome?: Island[] };

interface Area { minX: number; maxX: number; minZ: number; maxZ: number }
type Ends = Pick<Island, "center" | "recipe">;
/**
 * An area every point of the route between two islands is inside of: the boxes of its two ends and its midpoint (which sits
 * at most 9 off the centre line), plus a margin for the blocks of the terrace edge. A route is only built when this touches a box.
 */
function reach(a: Ends, b: Ends): Area {
  const pad = 9 + 6;
  const mx = (a.center.x + b.center.x) / 2, mz = (a.center.z + b.center.z) / 2;
  return {
    minX: Math.min(a.center.x - a.recipe.halfX, b.center.x - b.recipe.halfX, mx) - pad,
    maxX: Math.max(a.center.x + a.recipe.halfX, b.center.x + b.recipe.halfX, mx) + pad,
    minZ: Math.min(a.center.z - a.recipe.halfZ, b.center.z - b.recipe.halfZ, mz) - pad,
    maxZ: Math.max(a.center.z + a.recipe.halfZ, b.center.z + b.recipe.halfZ, mz) + pad,
  };
}
const touches = (area: Area, { center, recipe }: Ends) => area.maxX >= center.x - recipe.halfX && area.minX <= center.x + recipe.halfX
  && area.maxZ >= center.z - recipe.halfZ && area.minZ <= center.z + recipe.halfZ;

const bounded = (route: Route): Bounded => {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of route.points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { route, minX, maxX, minZ, maxZ };
};
/** Whether the x/z bounds of some points can touch the box of an island (false: no point is inside it). */
const near = (b: Bounded, { center, recipe }: Pick<Island, "center" | "recipe">) =>
  b.maxX >= center.x - recipe.halfX && b.minX <= center.x + recipe.halfX
  && b.maxZ >= center.z - recipe.halfZ && b.minZ <= center.z + recipe.halfZ;

/** The routes of islands already placed do not change from one placement to the next: kept while both ends stay as they were. */
const placedCache = new Map<string, { from: Island["center"]; to: Island["center"]; fromRecipe: MeshedRecipe; toRecipe: MeshedRecipe; bounds: Bounded }>();
function placedRoute(from: Island, to: Island): Bounded {
  const key = `${from.model.agentId}>${to.model.agentId}`;
  const hit = placedCache.get(key);
  if (hit && hit.fromRecipe === from.recipe && hit.toRecipe === to.recipe && hit.from.equals(from.center) && hit.to.equals(to.center)) return hit.bounds;
  if (placedCache.size >= 512) placedCache.clear();
  const bounds = bounded(makeRoute(from, to));
  placedCache.set(key, { from: from.center.clone(), to: to.center.clone(), fromRecipe: from.recipe, toRecipe: to.recipe, bounds });
  return bounds;
}

function candidateTest(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, anchor: Island | undefined,
  group?: Island, shared: RouteCache = {}) {
  const agent = !isHub(model.agentId) && !!model.parentId;
  const toCome = agent ? shared.toCome ??= hubsToCome(islands) : [];
  const placed = [...islands.values(), ...toCome];
  const mine = { model, anchor: anchor?.model.agentId ?? null };
  const placedRoutes = () => shared.routes ??= placed.flatMap((island): PlacedRoute[] => {
    const from = island.anchor ? islands.get(island.anchor) : undefined;
    return from && island.model.agentId !== model.agentId ? [{ from, island, area: reach(from, island) }] : [];
  });
  const spots = agent && !toCome.length ? reservedSpots(islands) : []; // before the first hub, whose size is not known
  const free = (point: Vector3) => spots.every((spot) => {
    const u = new Vector3(point.x - spot.x, 0, point.z - spot.z);
    const d = u.length();
    return d === 0 ? false : d >= HUB_HALF + GAP.other + support(recipe, { x: u.x / d, z: u.z / d });
  });
  // An agent of a team stays closer to its hub than to Main and to any other hub, there or still to come: it reads as a group.
  const rivals = !group ? [] : placed.filter((island) => island !== group && (island.hub !== null || !island.model.parentId)).map((island) => island.center);
  const grouped = (point: Vector3) => !group || rivals.every((rival) => point.distanceTo(rival) > point.distanceTo(group.center) + 1);
  // `support` is between the short half and the long one: only the pairs in between need the real clearance.
  const pairs = placed.filter((island) => island.model.agentId !== model.agentId).map((island) => {
    const gap = gapOf(island, mine), { halfX, halfZ } = island.recipe;
    return { island, gap, x: island.center.x, z: island.center.z, close: Math.min(halfX, halfZ) + Math.min(recipe.halfX, recipe.halfZ) + gap - 1e-6,
      far: Math.max(halfX, halfZ) + Math.max(recipe.halfX, recipe.halfZ) + gap + 1e-6 };
  });
  const apart = (point: Vector3) => pairs.every(({ island, gap, x, z, close, far }) => {
    const distance = Math.hypot(point.x - x, point.z - z);
    return distance >= far || (distance >= close && clearance(island, { center: point, recipe }) >= gap);
  });
  const spaced = (point: Vector3) => free(point) && apart(point) && grouped(point);
  const clear = (point: Vector3) => {
    const temp = { model, center: point, recipe, born: 0, building: null, anchor: mine.anchor, hub: null } as Island;
    // The bridges that are there go first: they are worked out already, and the new one costs more than all the rest.
    const crossed = placedRoutes().some((entry) => {
      if (!touches(entry.area, temp)) return false;
      const route = entry.exact ??= placedRoute(entry.from, entry.island);
      return near(route, temp) && route.route.points.some((p) => inBox(p, temp));
    });
    if (crossed) return false;
    if (anchor) {
      // A route that cannot touch any other box (see `reach`) is not built.
      const others = placed.filter((island) => island !== anchor && island.model.agentId !== model.agentId);
      const area = reach(anchor, temp);
      const hit = others.filter((island) => touches(area, island));
      if (hit.length) {
        const curve = routeCurve(anchor, temp);
        if (hit.some((island) => goesDeep(curve, island))) return false;
        const mineRoute = routePoints(curve);
        if (hit.some((island) => mineRoute.some((p) => inBox(p, island)))) return false;
      }
    }
    return true;
  };
  return Object.assign((point: Vector3, bridges: boolean) => spaced(point) && (!bridges || clear(point)), { spaced, clear });
}

type Test = ReturnType<typeof candidateTest>;

/**
 * The search of always: a heading fan and a growing distance; after ATTEMPT_CAP tries the bridges stop being checked.
 * Before that it looks around at more headings and farther: with big islands the first look is not enough (ADR 0057).
 */
function search(origin: Vector3, angle: number, distance: number, test: Test): Vector3 {
  for (let attempt = 0; ; attempt++) {
    const heading = angle + (attempt % 7 === 0 ? 0 : (attempt % 2 ? 1 : -1) * Math.ceil((attempt % 7) / 2) * 0.19);
    const headingVector = new Vector3(Math.cos(heading), 0, Math.sin(heading));
    const spacing = distance + Math.floor(attempt / 7) * 8;
    const point = new Vector3(
      Math.round(origin.x + headingVector.x * spacing), 0, Math.round(origin.z + headingVector.z * spacing),
    );
    if (attempt === ATTEMPT_CAP) {
      // before giving up a bridge check: every heading around the origin at growing distances. It goes before the next line: this
      // try may be one of those that head for Main, and the look around must not go with it.
      for (const [rings, turns] of [[9, 10], [24, 24]]) for (let ring = 0; ring < rings; ring++) for (let turn = 0; turn <= turns; turn++) for (const sign of turn === 0 ? [1] : [1, -1]) {
        const around = angle + sign * turn * Math.PI / turns;
        const spot = new Vector3(Math.round(origin.x + Math.cos(around) * (distance + ring * 10)), 0,
          Math.round(origin.z + Math.sin(around) * (distance + ring * 10)));
        if (test(spot, true)) return spot;
      }
    }
    if (point.length() <= origin.length() + 14) continue;
    if (attempt < ATTEMPT_CAP) {
      if (test(point, true)) return point;
    } else if (test(point, false)) {
      if (!test(point, true)) stats.bridgeWaived++;
      return point;
    }
  }
}

const unit = (angle: number) => ({ x: Math.cos(angle), z: Math.sin(angle) });
const angleBetween = (a: number, b: number) => Math.abs(((a - b + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
const angleOf = (point: Vector3) => Math.atan2(point.z, point.x);
const mainOf = (islands: Map<string, Island>) => [...islands.values()].find((island) => !island.model.parentId);

/** Compass degree (from FRONT_ANGLE) a hub sits at, snapped to the nearest known direction; used to know which are taken. */
function compassOf(hub: Island): number {
  const all = [...Object.values(TEAM_COMPASS), ...SPARE_COMPASS];
  const turn = angleOf(hub.center) - FRONT_ANGLE;
  return all.reduce((best, deg) => (angleBetween(turn, deg * DEG) < angleBetween(turn, best * DEG) ? deg : best), all[0]);
}

/** The direction of a hub: its team's compass, else the first free spare one; null when none is left (the spiral). */
function hubDirection(islands: Map<string, Island>, team: string): number | null {
  const known = TEAM_COMPASS[compassTeam(team)];
  const hubs = [...islands.values()].filter((island) => island.hub !== null);
  const used = new Set(hubs.map(compassOf));
  const other = SHARED_WITH[team];
  if (known !== undefined && !(used.has(known) && hubs.some((island) => island.hub === other))) return known;
  if (known !== undefined && !used.has(SHARED_BACK)) return SHARED_BACK;
  return SPARE_COMPASS.find((deg) => !used.has(deg)) ?? null;
}

/** A hub: on its team's compass heading at D1 from Main, pushed outwards up to 5 times by 4, else the spiral. */
function hubPosition(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, main: Island | undefined): Placement {
  const test = candidateTest(islands, model, recipe, main);
  const origin = main?.center ?? new Vector3();
  const team = model.team ?? "general";
  const deg = hubDirection(islands, team);
  const angle = FRONT_ANGLE + (deg ?? -112.5) * DEG;
  const u = unit(angle);
  const distance = (main ? support(main.recipe, u) : 40) + support(recipe, u) + GAP.mainHub + 1;
  const anchor = main?.model.agentId ?? null;
  if (deg !== null) {
    for (const push of HUB_PUSHES) {
      const point = main ? hubPoint(main, u, support(recipe, u), push) : new Vector3(Math.round(u.x * (distance + push)), 0, Math.round(u.z * (distance + push)));
      if (test(point, true)) return { center: point, anchor };
    }
  }
  stats.overflow++;
  return { center: search(origin, angle, distance, test), anchor };
}

/** Whether an island comes before another in the world, whatever the order they are placed in now. */
const before = (a: IslandModel, b: IslandModel) => a.startedAt < b.startedAt || (a.startedAt === b.startedAt && byName(a.agentId, b.agentId) < 0);

/** The fan around a hub: the cheapest of its places (see FAN) that passes the strictest test any of them passes. */
function fanPosition(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, main: Island | undefined): Placement {
  const team = model.team ?? "general";
  const hub = islands.get(hubId(team));
  if (!hub) {
    // a direct child whose hub is missing: the spiral from Main, as before N1
    stats.orphan++;
    const angle = FRONT_ANGLE + (TEAM_COMPASS[compassTeam(team)] ?? 0) * DEG;
    const origin = main?.center ?? new Vector3();
    const distance = (main ? radius(main.recipe) : 14) + radius(recipe) + GAP.other;
    return { center: search(origin, angle, distance, candidateTest(islands, model, recipe, main)), anchor: main?.model.agentId ?? null };
  }
  const axis = angleOf(hub.center);
  // first the team reads as a group (closer to its hub than to anything else), then, if that leaves no room, any free slot
  const shared: RouteCache = {};
  const strict = candidateTest(islands, model, recipe, hub, hub, shared), loose = candidateTest(islands, model, recipe, hub, undefined, shared);
  const slotPoint = (heading: number, ring: number, push: number): Vector3 | null => {
    const u = unit(axis + heading * DEG), rings = ringsFor(recipe, u);
    if (ring >= rings.count) return null;
    const away = Math.ceil(support(hub.recipe, u) + support(recipe, u) + GAP.link + ring * rings.step) + 1 + push;
    return new Vector3(Math.round(hub.center.x + u.x * away), 0, Math.round(hub.center.z + u.z * away));
  };
  const headings = [0];
  for (let k = 1; k * FAN.step <= FAN.limit; k++) headings.push(k * FAN.step, -k * FAN.step);
  // ADR 0063: from afar any place looks near the middle of the frame, so a session that joined went far from its hub and took its
  // islands out of sight. For it only its hub and its heading count, not what is seen from the overview. Its turn comes from the
  // world and not from who is already placed: opened whole, a task lists its newest session first.
  const session = model.roleKey === SESSION_ROLE;
  const lane = SESSION_LANES[Math.max(0, (hub.model as Partial<HubModel>).sessions?.indexOf(model.agentId) ?? 0) % SESSION_LANES.length];
  /** `clear`: whether no bridge is in the way, once it is worked out; it is the same for the strict test and the loose one. */
  const slots: { point: Vector3; ring: number; borrowed: boolean; price: number; clear?: boolean }[] = [];
  for (let ring = 0; ring < FAN.rings * RING_PARTS; ring++) {
    for (const heading of headings) {
      const point = slotPoint(heading, ring, 0);
      if (!point) continue;
      const side = support(recipe, unit(axis + heading * DEG)) + BRIDGE_BOW;
      const taken = Math.asin(Math.min(1, side / Math.hypot(point.x - hub.center.x, point.z - hub.center.z))) / DEG;
      const borrowed = Math.abs(heading) > FAN.free;
      const price = session ? AWAY_COST * Math.max(0, clearance(hub, { center: point, recipe }) - GAP.link) + LANE_COST * Math.abs(heading - lane)
        : awayFromMiddle({ center: point, recipe }) + HEADING_COST * taken;
      // a little further is one more place, that costs the same and a bit: not one to fall back on when a later island is in the way
      for (const push of PUSHES) {
        const pushed = slotPoint(heading, ring, push)!;
        if (borrowed || angleBetween(angleOf(pushed), axis) <= FAN_LIMIT * DEG + 1e-9) slots.push({ point: pushed, ring, borrowed, price: price + push });
      }
    }
  }
  slots.sort((a, b) => a.price - b.price || a.ring - b.ring);
  // Only those that came before count, in the order of the world, and every hub: see FAN.
  const others = [...islands.values()].filter((island) => island.hub !== null || island === main || before(island.model, model)).concat(shared.toCome ?? []);
  for (const test of [strict, loose]) {
    let best: { point: Vector3; borrowed: boolean; cost: number } | undefined;
    for (const slot of slots) {
      const { point, borrowed, price } = slot, most = best?.cost ?? Infinity;
      if (price >= most) break; // from here on, not even one that hides nothing is better
      if (slot.clear === false || !test.spaced(point)) continue;
      // The bridges are what takes long, so they are the last thing asked, and only of a place that would be the best.
      let hidden = 0, cost = price;
      if (!session) for (const island of others) {
        hidden += covered(island, { center: point, recipe });
        cost = price + HIDDEN_COST * hidden;
        if (cost >= most) break;
      }
      if (cost < most && (slot.clear ??= test.clear(point))) best = { point, borrowed, cost };
    }
    if (!best) continue;
    if (best.borrowed) stats.borrowed++;
    if (test !== strict) stats.overflow++;
    return { center: best.point, anchor: hub.model.agentId };
  }
  stats.overflow++;
  const u = unit(axis);
  const distance = support(hub.recipe, u) + support(recipe, u) + GAP.link;
  return { center: search(hub.center, axis, distance, loose), anchor: hub.model.agentId };
}

/** A grandchild stays on its parent's branch, as before, heading away from the parent's anchor; the bridge check is the only addition. */
function branchPosition(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, parent: Island): Placement {
  const origin = parent.center;
  const from = islands.get(parent.anchor ?? "")?.center ?? new Vector3();
  const siblingCount = [...islands.values()].filter((island) => island.model.parentId === model.parentId && before(island.model, model)).length;
  const angle = Math.atan2(origin.z - from.z, origin.x - from.x) + (siblingCount % 2 ? 0.77 : -1.05);
  const distance = Math.ceil(support(parent.recipe, unit(angle)) + support(recipe, unit(angle)) + GAP.link) + 1 + 18 * Math.floor(siblingCount / 2);
  return { center: search(origin, angle, distance, candidateTest(islands, model, recipe, parent)), anchor: parent.model.agentId };
}

/** The island a bridge to `model` starts from: Main for a hub, its team's hub for a direct child, its parent for the rest. */
export function anchorOf(islands: Map<string, Island>, model: IslandModel): string | null {
  if (!model.parentId) return null;
  if (isHub(model.agentId)) return model.parentId;
  const parent = islands.get(model.parentId);
  if (parent && !parent.model.parentId) {
    const hub = hubId(model.team ?? "general");
    return islands.has(hub) ? hub : model.parentId;
  }
  return model.parentId;
}

function position(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe): Placement {
  if (!model.parentId) return { center: new Vector3(), anchor: null };
  const main = mainOf(islands);
  if (isHub(model.agentId)) return hubPosition(islands, model, recipe, main);
  const parent = islands.get(model.parentId);
  return !parent || !parent.model.parentId
    ? fanPosition(islands, model, recipe, parent ?? main)
    : branchPosition(islands, model, recipe, parent);
}

export function createIsland(islands: Map<string, Island>, model: IslandModel, recipe: MeshedRecipe, now: number): Island {
  const previous = islands.get(model.agentId);
  const placed = previous ? { center: previous.center, anchor: anchorOf(islands, model) } : position(islands, model, recipe);
  return {
    model,
    center: placed.center,
    anchor: placed.anchor,
    hub: isHub(model.agentId) ? model.team ?? model.agentId.slice(HUB_PREFIX.length) : null,
    recipe,
    born: previous?.born ?? now,
    building: previous?.building ?? null,
  };
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** `sessions`: the sessions that joined through this hub, in the order they started (ADR 0063). */
interface HubModel extends IslandModel { sessions: string[] }

/** The hub models of a session, one per team with a direct child of Main, in the order their first child arrived. */
export function hubModels(main: IslandModel, islands: IslandModel[]): IslandModel[] {
  const teams = new Map<string, IslandModel[]>();
  for (const model of islands) {
    if (model.parentId !== main.agentId) continue;
    const team = model.team ?? "general";
    teams.set(team, [...(teams.get(team) ?? []), model]);
  }
  return [...teams].map(([team, children]): HubModel => ({
    agentId: hubId(team), parentId: main.agentId, roleKey: "", name: "",
    mark: children.every((child) => child.mark === "done") ? "done" : "wait",
    statusText: "", timeText: "", tokensText: "", startedAt: Math.min(...children.map((child) => child.startedAt)), team, people: [],
    sessions: children.filter((child) => child.roleKey === SESSION_ROLE).sort((a, b) => (before(a, b) ? -1 : 1)).map((child) => child.agentId),
  })).sort((a, b) => a.startedAt - b.startedAt || byName(compassTeam(a.team!), compassTeam(b.team!)) || byName(a.team!, b.team!));
}

/** The legs a relay between two islands flies, in order: up the anchors from `from` to the meeting island, down to `to`. */
export function pathLegs(islands: Map<string, Island>, fromId: string, toId: string): [string, string][] {
  const chain = (id: string) => {
    const ids = [id];
    for (let node = islands.get(id); node?.anchor && !ids.includes(node.anchor); node = islands.get(node.anchor)) ids.push(node.anchor);
    return ids;
  };
  const up = chain(fromId), down = chain(toId);
  const meet = up.find((id) => down.includes(id));
  if (meet === undefined) return [[fromId, toId]];
  const path = [...up.slice(0, up.indexOf(meet) + 1), ...down.slice(0, down.indexOf(meet)).reverse()];
  return path.slice(1).map((id, i): [string, string] => [path[i], id]);
}

// --- the framing budget: the overview never sits further than the layout of a44cc42 would for the same session ---

const legacyAngles = [3.10, 0.24, -1.60, 1.56, -0.66, 2.14, -2.46, 0.77];

/** `position()` of a44cc42 verbatim (pure): the one ring of islands around Main, the grandchildren on their branch. */
function legacyPosition(placed: Island[], model: IslandModel, recipe: Footprint, byId: Map<string, Island>): Vector3 {
  if (!model.parentId) return new Vector3();
  const parent = byId.get(model.parentId);
  const origin = parent?.center ?? new Vector3();
  const isDirect = !parent || parent.center.lengthSq() === 0;
  const siblingCount = placed.filter((island) => island.model.parentId === model.parentId).length;
  const offset = isDirect ? 0 : Math.atan2(origin.z, origin.x);
  const angle = isDirect ? legacyAngles[siblingCount % legacyAngles.length] : offset + (siblingCount % 2 ? 0.77 : -1.05);
  const main = placed.find((island) => !island.model.parentId);
  const mainWidth = main ? 2 * radius(main.recipe) : 64;
  const baseDistance = (parent ? radius(parent.recipe) : 14) + radius(recipe) + 17;
  const distance = baseDistance + (isDirect ? 26 * Math.floor(siblingCount / legacyAngles.length) : 18 * Math.floor(siblingCount / 2));
  for (let attempt = 0; ; attempt++) {
    const heading = angle + (attempt % 7 === 0 ? 0 : (attempt % 2 ? 1 : -1) * Math.ceil((attempt % 7) / 2) * 0.19);
    const headingVector = new Vector3(Math.cos(heading), 0, Math.sin(heading));
    const spacing = distance + Math.floor(attempt / 7) * 8;
    const point = new Vector3(
      Math.round(origin.x + headingVector.x * spacing), 0, Math.round(origin.z + headingVector.z * spacing),
    );
    if (point.length() <= origin.length() + 14) continue;
    if (placed.every((island) => island.center.distanceTo(point)
      >= radius(island.recipe) + radius(recipe) + Math.min(16, mainWidth * 0.42))) return point;
  }
}

/**
 * The points a camera fit of a44cc42 would frame for these models (in arrival order): the bounds of every island and the
 * bridges between them while the session has ≤12 islands, else Main and the chains of the active and the focused island.
 */
/** The points of a legacy fit and where its focused island sat (the camera leans 8 % towards it); `before`, the same with the islands at their old size. */
export type LegacyFit = Vector3[] & { speaker?: Vector3; before?: LegacyFit };

/** ADR 0063: the size of the islands that grew, before they did: Main is measured against what it was with them. */
const OLD_SIZES: Record<string, Pick<MeshedRecipe, "halfX" | "halfZ" | "top" | "bottom">> = {
  refugio: { halfX: 18.5, halfZ: 17.5, top: 15.5, bottom: -29.5 },
};
const oldRecipes = new WeakMap<MeshedRecipe, MeshedRecipe>();
function oldRecipe(recipe: MeshedRecipe): MeshedRecipe {
  const size = OLD_SIZES[recipe.id];
  if (!size) return recipe;
  // not a copy: the vertices may be out of memory by now (ADR 0061), and copying reads them
  return oldRecipes.get(recipe) ?? oldRecipes.set(recipe, Object.assign(Object.create(recipe) as MeshedRecipe, size)).get(recipe)!;
}

export function legacyFitPoints(main: Island, models: IslandModel[], recipeOf: (model: IslandModel) => MeshedRecipe,
  focus: { activeId?: string | null; focusId?: string | null } = {}): LegacyFit {
  const fit = legacyPoints(main, models, recipeOf, focus);
  if (models.some((model) => recipeOf(model).id in OLD_SIZES)) fit.before = legacyPoints(main, models, (model) => oldRecipe(recipeOf(model)), focus);
  return fit;
}

function legacyPoints(main: Island, models: IslandModel[], recipeOf: (model: IslandModel) => MeshedRecipe,
  focus: { activeId?: string | null; focusId?: string | null } = {}): LegacyFit {
  const placed: Island[] = [];
  const byId = new Map<string, Island>();
  const put = (island: Island) => { placed.push(island); byId.set(island.model.agentId, island); };
  put({ ...main, center: new Vector3(), anchor: null, hub: null, building: null });
  for (const model of models) {
    const recipe = recipeOf(model);
    put({ model, center: legacyPosition(placed, model, recipe, byId), recipe, born: 0, building: null, anchor: model.parentId, hub: null });
  }
  let framed = placed;
  if (placed.length > 12) {
    const keep = new Set<Island>([placed[0]]);
    for (const target of [focus.activeId, focus.focusId]) {
      for (let island = byId.get(target ?? ""); island && !keep.has(island); island = byId.get(island.model.parentId ?? "")) keep.add(island);
    }
    framed = [...keep];
  }
  const ids = new Set(framed.map((island) => island.model.agentId));
  const points = framed.flatMap(islandBounds);
  for (const island of placed) {
    const parent = byId.get(island.model.parentId ?? "");
    if (parent && ids.has(parent.model.agentId) && ids.has(island.model.agentId)) points.push(...legacyRoute(parent, island).points);
  }
  return Object.assign(points, { speaker: byId.get(focus.focusId ?? "")?.center });
}

/** The bridges of the legacy fit, kept while the same two islands sit at the same places (every add asks for all of them again). */
const legacyRoutes = new Map<string, Route>();
function legacyRoute(from: Island, to: Island): Route {
  const key = [from.model.agentId, from.recipe.id, from.center.x, from.center.y, from.center.z,
    to.model.agentId, to.recipe.id, to.center.x, to.center.y, to.center.z].join("|");
  let route = legacyRoutes.get(key);
  if (!route) {
    if (legacyRoutes.size >= 256) legacyRoutes.clear();
    route = makeRoute(from, to);
    legacyRoutes.set(key, route);
  }
  return route;
}

export interface OverviewInput {
  islands: Map<string, Island>;
  routes: Iterable<Route>;
  /** The points `legacyFitPoints` gave for the same session: they set the budget. */
  legacy: LegacyFit;
  activeId: string | null;
  focusId: string | null;
  view: Vector3;
  aspect: number;
  tall: boolean;
  speaker?: Vector3;
  /** What covers the canvas and stays there (ADR 0063), in the coordinates of the frame: -1 to 1, up and to the right. */
  panels?: { left: number; right: number; top: number; bottom: number }[];
  /** DEV pose `overview`: frame every island whatever the budget. */
  all?: boolean;
  /** `aim` of the last choice, for a frame nobody asked for: it looks there still, unless somewhere else shows clearly more. */
  held?: Aim | null;
}

/** Where a subset looks from its middle, in blocks: to the right and up. */
export interface Aim { x: number; y: number }

export interface OverviewChoice {
  pose: CameraPose;
  rule: "all" | "subset" | "many";
  ids: string[];
  /** The best frame still sits further than the budget. */
  overBudget: boolean;
  /** Camera distance of the chosen frame, the budget of the old layout, and the distance that framing everything would take. */
  used: number;
  budget: number;
  everything: number | null;
  /** Null when the frame has everything, or is too far away to choose. */
  aim: Aim | null;
}

/** ADR 0063: the least of its old height that Main keeps in the overview. */
const MAIN_KEEPS = 0.8;
/** How far (blocks) from the middle of a subset its camera may look: sideways, up or down, and the steps of the first try and of the second. */
const AIM = { wide: 64, high: 32, step: 16, fine: 8 };
/** What seeing Main or the active island whole is worth, against any other, and a hub, that has no agent; and what 100 blocks cost: away from the middle, and that the pan loses. */
const FIRST_WEIGHT = 3, HUB_WEIGHT = 0.5, AIM_COST = 0.5, ROOM_COST = 3;
/** ADR 0066: the look of before stays when another one shows less than this more in all, in islands, and none of them this much more. */
const HOLD_GAIN = 0.1, HOLD_LOSS = 0.2;

/**
 * The overview camera. Everything in frame when it fits the budget of the old layout; otherwise Main, the hubs, the active
 * team and the chain of the focus; then fewer, and the camera moves sideways, without getting any further, to where it sees most
 * of the ones that were left out. With more than 12 agent islands (hubs do not count) Main and the chains, as before.
 */
export function chooseOverview(input: OverviewInput): OverviewChoice {
  const { islands, view, aspect, tall, speaker } = input;
  const routes = [...input.routes];
  const main = mainOf(islands);
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, aspect, 1, 5000);
  const corners = main ? (() => { const box = islandBox(main); return [box.min.x, box.max.x].flatMap((x) => [box.min.y, box.max.y]
    .flatMap((y) => [box.min.z, box.max.z].map((z) => new Vector3(x, y, z)))); })() : [];
  /** How tall Main looks (its height on screen, in NDC) from a pose: this is what stays as big as in the old layout. */
  const size = (pose: CameraPose) => {
    if (!corners.length) return 1;
    camera.position.copy(pose.target).add(pose.offset);
    camera.lookAt(pose.target);
    camera.updateMatrixWorld();
    const ys = corners.map((corner) => corner.clone().project(camera).y);
    return Math.max(...ys) - Math.min(...ys);
  };
  const reach = (pose: CameraPose) => pose.target.clone().add(pose.offset).distanceTo(main?.center ?? new Vector3());
  const legacyPose = input.legacy.length ? fitPerspective(input.legacy, view, aspect, tall, input.legacy.speaker, false) : undefined;
  const budget = legacyPose ? reach(legacyPose) : Infinity;
  const old = input.legacy.before;
  // ADR 0063: Main gives up some height so that the islands that grew are in frame, and never more than MAIN_KEEPS of what it had.
  const target = Math.max(legacyPose ? size(legacyPose) : 0, old ? MAIN_KEEPS * size(fitPerspective(old, view, aspect, tall, old.speaker, false)) : 0);
  const enough = (pose: CameraPose) => size(pose) >= target - 1e-9;
  const hubOf = (island: Island | undefined): Island | undefined => {
    for (let node = island, seen = 0; node && seen < 32; node = islands.get(node.anchor ?? ""), seen++) if (node.hub !== null) return node;
    return undefined;
  };
  const chain = (id: string | null) => {
    const out: Island[] = [];
    for (let node = islands.get(id ?? ""); node && !out.includes(node); node = islands.get(node.anchor ?? "")) out.push(node);
    return out;
  };
  const fit = (list: Island[], rule: OverviewChoice["rule"]) => {
    const ids = new Set(list.map((island) => island.model.agentId));
    const points = list.flatMap(islandBounds);
    for (const route of routes) if (ids.has(route.from) && ids.has(route.to)) points.push(...route.points);
    // the camera leans 8 % towards the speaker; when that costs Main size the frame goes without it
    let pose = fitPerspective(points, view, aspect, tall, speaker, false);
    if (speaker && !enough(pose)) {
      const plain = fitPerspective(points, view, aspect, tall, undefined, false);
      if (size(plain) > size(pose)) pose = plain;
    }
    return { pose, rule, ids: [...ids], fits: enough(pose) };
  };
  const everyone = [...islands.values()];
  const agents = everyone.filter((island) => island.hub === null && island.model.parentId !== null).length;
  const hubs = everyone.filter((island) => island.hub !== null);
  const focusChains = [...chain(input.activeId), ...chain(input.focusId)];
  const unique = (list: (Island | undefined)[]) => [...new Set(list.filter((island): island is Island => !!island))];
  const everything = fit(everyone, "all");
  /**
   * ADR 0063: a subset leaves islands out, and centred on itself it may leave them out next to an empty side, or under a
   * notice. With Main as tall as it is, the camera looks a bit to a side, up or down, where most of the islands are in sight; the nearest to
   * the middle of the ones that are as good. Unless it takes a lot, the hand
   * keeps the room it has from the middle to go to either side: past the islands there is a limit (voxel-pan.ts).
   *
   * Every look has the heading of `from`, so on the axes of the camera a look only slides the points and changes the distance:
   * the looks are compared there, and the pose of the best one comes from the camera itself.
   */
  const aimed = (from: CameraPose): { pose: CameraPose; aim: Aim | null } => {
    const height = size(from), distance = from.offset.length(); // `size` leaves the camera there
    const sideways = new Vector3(), upward = new Vector3(), back = new Vector3();
    camera.matrixWorld.extractBasis(sideways, upward, back);
    const { 0: lensX, 5: lensY } = camera.projectionMatrix.elements;
    const along = (points: Vector3[]) => points.map((point) => {
      const away = point.clone().sub(from.target);
      return { x: away.dot(sideways), y: away.dot(upward), z: away.dot(back) };
    });
    const mainPoints = along(corners);
    const shown = everyone.map((island) => ({ points: along(islandBounds(island)),
      weight: island === main || island.model.agentId === input.activeId ? FIRST_WEIGHT : island.hub !== null ? HUB_WEIGHT : 1 }));
    const zone = panZone(everyone, routes), key = distance * PAN_KEY_STEP;
    const beside = (x: number) => from.target.clone().addScaledVector(sideways, x);
    /** How much of a step of the keyboard to either side the limit of the pan would take, `x` to a side. */
    const cut = (x: number) => Math.max(...[-1, 0, 1].map((steps) => panExcess(zone, beside(x).addScaledVector(sideways, steps * key)))) - panExcess(zone, beside(x));
    const room = cut(0);
    /** Backs off (or in) until Main is as tall as from the middle: its height goes with the inverse of the distance. Whether it gets there. */
    const settle = (tallNow: () => number, scale: (by: number) => void): boolean => {
      for (let i = 0; i < 6; i++) scale(tallNow() / height);
      const slack = tallNow() / height;
      if (slack < 1) scale(slack);
      return Math.abs(slack - 1) <= 1e-3;
    };
    /** The distance of a look `y` up or down; to a side Main is as tall. */
    const distanceAt = (y: number): number | null => {
      let far = distance;
      return settle(() => {
        let low = Infinity, top = -Infinity;
        for (const point of mainPoints) {
          const at = (point.y - y * upward.y) / (far - point.z + y * back.y);
          low = Math.min(low, at); top = Math.max(top, at);
        }
        return (top - low) * lensY;
      }, (by) => { far *= by; }) ? far : null;
    };
    const common = (from: number, to: number, least: number, most: number) => Math.max(0, Math.min(to, most) - Math.max(from, least));
    const tallest = tall ? FRAME_TALL : FRAME_LOW, panels = input.panels ?? [];
    /** The part (0 to 1) of the box of an island in sight: on the usable part of the frame and under no panel. */
    const inSight = (points: { x: number; y: number; z: number }[], x: number, y: number, far: number): number => {
      let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
      for (const point of points) {
        const depth = far - point.z + y * back.y, atX = (point.x - x) * lensX / depth, atY = (point.y - y * upward.y) * lensY / depth;
        left = Math.min(left, atX); right = Math.max(right, atX); low = Math.min(low, atY); high = Math.max(high, atY);
      }
      const area = (right - left) * (high - low);
      let covered = 0;
      for (const p of panels) covered += common(left, right, p.left, p.right) * common(low, high, p.bottom, p.top);
      return common(left, right, -1, 1) * common(low, high, -tallest, tallest) / area * Math.max(0, 1 - covered / area);
    };
    let best: Aim = { x: 0, y: 0 }, most = -Infinity;
    const lostAt = (x: number) => ROOM_COST * Math.max(0, cut(x) - room);
    const worth = ({ x, y }: Aim, far: number, lost: number) =>
      shown.reduce((sum, { points, weight }) => sum + inSight(points, x, y, far) * weight, 0) - (AIM_COST * Math.hypot(x, y) + lost) / 100;
    const compare = (xs: number[], ys: number[]): void => {
      const rows = ys.filter((y) => Math.abs(y) <= AIM.high).map((y) => ({ y, far: distanceAt(y) }));
      for (const x of xs) {
        if (Math.abs(x) > AIM.wide) continue;
        const lost = lostAt(x);
        for (const { y, far } of rows) {
          if (far === null) continue;
          const seen = worth({ x, y }, far, lost);
          if (seen > most + 1e-6) [most, best] = [seen, { x, y }];
        }
      }
    };
    const steps = (reach: number, step: number) => Array.from({ length: 2 * reach / step + 1 }, (_, i) => i * step - reach);
    compare(steps(AIM.wide, AIM.step), steps(AIM.high, AIM.step));
    const { x, y } = best, near = steps(AIM.fine, AIM.fine);
    compare(near.map((dx) => x + dx), near.map((dy) => y + dy));
    if (most === -Infinity) return { pose: from, aim: null };
    const { held } = input;
    if (held) {
      const far = distanceAt(held.y), farBest = distanceAt(best.y)!;
      if (far !== null && worth(held, far, lostAt(held.x)) > most - HOLD_GAIN && shown.every(({ points }) =>
        inSight(points, held.x, held.y, far) > inSight(points, best.x, best.y, farBest) - HOLD_LOSS)) best = held;
    }
    const pose = { target: beside(best.x).add(new Vector3(0, best.y, 0)), offset: from.offset.clone() };
    settle(() => size(pose), (by) => { pose.offset.multiplyScalar(by); });
    return { pose, aim: best };
  };
  /** A subset frame tighter than the old one backs off along its view until Main is exactly as tall as before: more islands in frame. */
  const done = (tried: ReturnType<typeof fit>): OverviewChoice => {
    let { pose } = tried, aim: Aim | null = null;
    if (tried.rule !== "all" && tried.fits && size(pose) > target + 1e-9) {
      let low = 1, high = 2;
      const scaled = (k: number): CameraPose => ({ target: pose.target, offset: tried.pose.offset.clone().multiplyScalar(k) });
      while (enough(scaled(high)) && high < 64) { low = high; high *= 2; }
      for (let i = 0; i < 40; i++) {
        const mid = (low + high) / 2;
        if (enough(scaled(mid))) low = mid; else high = mid;
      }
      pose = scaled(low);
    }
    if (tried.rule === "subset" && tried.fits) ({ pose, aim } = aimed(pose));
    return { pose, aim, rule: tried.rule, ids: tried.ids, overBudget: !tried.fits, used: reach(pose), budget, everything: reach(everything.pose) };
  };
  const many = agents > 12 && !input.all;
  if (input.all || (!many && everything.fits)) return done(everything);
  // Does not fit: Main first, then as much as fits while Main stays as big as before: the hubs, the chain of the active and
  // the focused island, the rest of the active team, then the others by their distance from Main.
  const team = hubOf(islands.get(input.activeId ?? ""));
  const rank = (island: Island) => island.center.distanceTo(main?.center ?? island.center);
  const wanted = many ? unique([main, ...focusChains])
    : unique([main, ...hubs, ...focusChains, ...everyone.filter((island) => team && hubOf(island) === team).sort((x, y) => rank(x) - rank(y)),
      ...[...everyone].sort((x, y) => rank(x) - rank(y))]);
  let best = fit(wanted.slice(0, 1), many ? "many" : "subset");
  for (let n = 2; n <= wanted.length; n++) {
    const tried = fit(wanted.slice(0, n), many ? "many" : "subset");
    if (tried.fits) best = tried;
  }
  return done(best);
}

export function routeKey(from: string, to: string): string {
  return JSON.stringify([from, to].sort());
}

/** The points of a bridge are at most this far apart along its curve. */
const ROUTE_STEP = 1.5;
const routePoints = (curve: CubicBezierCurve3) => curve.getSpacedPoints(Math.max(12, Math.ceil(curve.getLength() / ROUTE_STEP)));

/**
 * Whether the curve of a bridge goes so far into the box of an island that some of its points are inside for sure. It looks at
 * a few places of the curve, a small part of what its points take; when it says no, the points have to be looked at.
 */
const DEEP_LOOKS = 32;
function goesDeep({ v0, v1, v2, v3 }: CubicBezierCurve3, { center, recipe }: Ends): boolean {
  const wide = recipe.halfX - 2 * ROUTE_STEP, deep = recipe.halfZ - 2 * ROUTE_STEP;
  for (let k = 1; k < DEEP_LOOKS; k++) {
    const t = k / DEEP_LOOKS, r = 1 - t, a = r * r * r, b = 3 * r * r * t, c = 3 * r * t * t, d = t * t * t;
    if (Math.abs(a * v0.x + b * v1.x + c * v2.x + d * v3.x - center.x) <= wide
      && Math.abs(a * v0.z + b * v1.z + c * v2.z + d * v3.z - center.z) <= deep) return true;
  }
  return false;
}

export function makeRoute(from: Island, to: Island, fixtureOnly = false): Route {
  return { from: from.model.agentId, to: to.model.agentId, fixtureOnly, points: routePoints(routeCurve(from, to, fixtureOnly)), building: null };
}

function routeCurve(from: Ends, to: Ends, fixtureOnly = false): CubicBezierCurve3 {
  const between = to.center.clone().sub(from.center);
  const bend = new Vector3(between.z, 0, -between.x).normalize();
  if (bend.x + bend.z < 0) bend.negate();
  const length = between.length();
  const midpoint = from.center.clone().lerp(to.center, 0.5)
    .addScaledVector(bend, fixtureOnly ? Math.max(20, length * 0.49) : Math.min(9, length * 0.13));

  function terraceEdge(island: Ends): Vector3 {
    const outward = midpoint.clone().sub(island.center).normalize();
    let edge = 0;
    // Intersect the ray with the actual base blocks so diagonal routes begin at the cliff.
    const { blocks } = island.recipe;
    const { order, reach } = terraceOrder(island.recipe);
    for (let k = 0; k < order.length; k++) {
      // the exit of a block is never further than its far corner: once that is not past the edge, no later block adds to it
      if (reach[k] <= edge) break;
      const i = order[k];
      const half = blocks[i + 3] / 2;
      rayInterval(blocks[i], half, outward.x, hitX);
      rayInterval(blocks[i + 2], half, outward.z, hitZ);
      const exit = Math.min(hitX[1], hitZ[1]);
      if (exit >= Math.max(0, hitX[0], hitZ[0])) edge = Math.max(edge, exit);
    }
    return island.center.clone().addScaledVector(outward, edge).setY(1.25);
  }

  const start = terraceEdge(from), end = terraceEdge(to);
  const lift = Math.min(7.5, Math.max(3, start.distanceTo(end) * 0.12));
  const first = start.clone().lerp(midpoint, 0.64).setY(lift);
  const second = end.clone().lerp(midpoint, 0.64).setY(lift);
  const curve = new CubicBezierCurve3(start, first, second, end);
  curve.arcLengthDivisions = 48;
  return curve;
}

/** The terrace blocks of a recipe from the one reaching furthest from the centre to the one reaching least (cached per recipe). */
const terraceOrders = new WeakMap<object, { order: Int32Array; reach: Float64Array }>();
function terraceOrder(recipe: MeshedRecipe): { order: Int32Array; reach: Float64Array } {
  let cached = terraceOrders.get(recipe);
  if (!cached) {
    const { blocks, terraceStart, terraceEnd } = recipe;
    const all: [number, number][] = [];
    for (let i = terraceStart; i < terraceEnd; i += 4) {
      const half = blocks[i + 3] / 2;
      all.push([i, Math.hypot(Math.abs(blocks[i]) + half, Math.abs(blocks[i + 2]) + half) + 1e-6]);
    }
    all.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    cached = { order: Int32Array.from(all, (e) => e[0]), reach: Float64Array.from(all, (e) => e[1]) };
    terraceOrders.set(recipe, cached);
  }
  return cached;
}

/** Works out the terrace order of a recipe ahead of its first bridge (boot warm-up): the sort is the cost of a cold `makeRoute`. */
export function warmTerraceOrder(recipe: MeshedRecipe): void {
  terraceOrder(recipe);
  outlineOf(recipe);
}

const hitX: [number, number] = [0, 0], hitZ: [number, number] = [0, 0];

/** The interval of the ray along one axis inside [center - half, center + half], written into `out` (no allocation: it runs per candidate). */
function rayInterval(center: number, half: number, direction: number, out: [number, number]): void {
  if (direction === 0) {
    if (Math.abs(center) <= half) { out[0] = 0; out[1] = Infinity; } else { out[0] = Infinity; out[1] = -Infinity; }
    return;
  }
  const a = (center - half) / direction, b = (center + half) / direction;
  out[0] = Math.min(a, b);
  out[1] = Math.max(a, b);
}
