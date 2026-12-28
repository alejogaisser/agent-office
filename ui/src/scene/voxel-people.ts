// ADR 0041: one person per agent on the island of its role. Where each one stands, the ground it works on and how it goes
// from one to the other. Pure: it reads recipes and the clock, and draws nothing (voxel-agents.ts does).
//
// A person takes the first free place of its island when it arrives and keeps it. Working, it walks around its own zone;
// when it stops, it walks back to its place and sits. Everything passes through the place, so nobody jumps, and no zone
// has the place of another person nor touches another zone, so nobody walks into anybody.
import type { IslandModel, PersonModel } from "../view-models";
import {
  AGENT_SPEED, agentSpots, agentState, cellKey, loopAt, loopSample, NEIGHBORS, reachable, SPOT_REACH, WALKABLE, walkLoop, walkPath, walkSample,
  type Cell, type LoopSample, type WalkLoop,
} from "./voxel-agents";
import { voxelKinds, type VoxelKind } from "./voxel-materials";
import type { MeshedRecipe } from "./voxel-mesh";
import { hash01 } from "./voxel-motion";

type Ground = Pick<MeshedRecipe, "blocks" | "solid" | "top">;

/** Where a person stands and sits, and where it looks. `roof`: up on a building. */
export interface Place extends Cell { heading: number; roof: boolean }

/** Towards the camera of the overview, on the ground and per block travelled on it (OVERVIEW_DIRECTION). */
const FRONT = { x: 0.615, z: 0.788, rise: 0.528 };
/** An island to one side of the overview is seen turned up to about this much (radians). */
const ASIDE = [-0.35, 0.35];
/** Distance between places: as far as there is room for, so the first persons spread over the whole island. */
const APART = [10, 7, 5, 4];
/** How wide a person is, and how much of its height has to show over the one in front, seen from the overview (blocks). */
const WIDE = 2.2;
const SHOWS = 2.4;
/** Heights of a person (blocks over the ground) that have to be in sight from the front. */
const BODY = [0.8, 2, 3.2];
/** Persons with zones of the same size: a zone is made for as many as this, so it does not change with every arrival. */
export const CREW_SIZES = [1, 6, 12, 24, 48, Infinity];
/** How far from its place a person works, and its pauses: shorter than those of one that has the island for itself. */
const ZONE_REACH = 5;
const ZONE_SPOTS = 4;
const ZONE_PAUSE: [number, number] = [1, 1];

/** Cells a stretch of ground needs to count as room to walk, and the most places of an island (the core sends 200 agents). */
const ROOM = 12;
const MOST_PLACES = 200;
/** What a frame gives to the places of an island. */
export const LAYOUT_STEP_MS = 6;
/** The ground is what is at most this much over the level of the island, and what one can walk up to from there: a hill, not a roof. */
const LEDGE = 2;

/** Tops nobody stands on: plants, liquids and thin things. */
const NO_TOP: ReadonlySet<VoxelKind> = new Set<VoxelKind>([
  "leaves", "cherry", "blossom", "goldleaf", "hedge", "flowers", "wheat", "water", "foam", "mistWater", "mistBlend", "mistTail",
]);

const FRONT_HEADING = Math.atan2(FRONT.x, FRONT.z);
const gap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

type Top = Cell & { natural: boolean; deep: boolean };

/** Side of the grid the columns of a recipe are looked up in; the islands are under 100 blocks wide. */
const SIDE = 128;
const slot = (x: number, z: number) => (z + SIDE / 2) * SIDE + x + SIDE / 2;

/** The highest block top of each column. */
function columns(recipe: Ground): Float32Array {
  const out = new Float32Array(SIDE * SIDE).fill(-Infinity);
  for (let i = 0; i < recipe.blocks.length; i += 4) {
    const at = slot(Math.round(recipe.blocks[i]), Math.round(recipe.blocks[i + 2])), top = recipe.blocks[i + 1] + recipe.blocks[i + 3] / 2;
    if (top > out[at]) out[at] = top;
  }
  return out;
}

/** The tops a person fits on: the highest of each column. `natural`: earth, stone or wood; `deep`: ground, not a roof. */
function tops(recipe: Ground, heights: Float32Array): Map<string, Top> {
  const under = new Uint8Array(SIDE * SIDE); // how many of the three blocks under the top are there
  for (let i = 0; i < recipe.blocks.length; i += 4) {
    const at = slot(Math.round(recipe.blocks[i]), Math.round(recipe.blocks[i + 2])), below = Math.round(heights[at] - 0.5 - recipe.blocks[i + 1]);
    if (below >= 1 && below <= 3) under[at] |= 1 << below;
  }
  const out = new Map<string, Top>();
  const { positions, normals, surfaces } = recipe.solid;
  for (let v = 0; v + 3 < positions.length / 3; v += 4) {
    if (normals[v * 3 + 1] !== 1 || surfaces[v * 4 + 3] !== 1) continue;
    const kind = voxelKinds[surfaces[v * 4]], y = positions[v * 3 + 1];
    const x = Math.round((positions[v * 3] + positions[(v + 3) * 3]) / 2), z = Math.round((positions[v * 3 + 2] + positions[(v + 3) * 3 + 2]) / 2);
    const at = slot(x, z);
    if (!NO_TOP.has(kind) && y >= heights[at] - 1e-6) out.set(cellKey(x, z), { x, z, y, natural: WALKABLE.has(kind), deep: under[at] === 0b1110 });
  }
  return out;
}

/** `ground`: every cell one can walk on; `sight`: the cells that show from the front. */
interface Layout { places: Place[]; ground: Map<string, Cell>; sight: Set<string> }
const heightCache = new WeakMap<object, Float32Array>();
/** The highest block of a column of an island (recipe-local), or -Infinity off it. */
export function topAt(recipe: Ground, x: number, z: number): number {
  const heights = heightCache.get(recipe) ?? heightCache.set(recipe, columns(recipe)).get(recipe)!;
  return Math.abs(x) < SIDE / 2 - 1 && Math.abs(z) < SIDE / 2 - 1 ? heights[slot(Math.round(x), Math.round(z))] : -Infinity;
}

const placeCache = new WeakMap<object, Layout>();

/**
 * The places of an island, the first persons first: the ground that shows from the front and from both sides of it, then
 * what shows only from the front, both from the middle outwards, far apart first and nobody in front of another; then the
 * same closer together, down to 2 blocks; then the ground that does not show. Up on a building, only past all that.
 */
export const peoplePlaces = (recipe: Ground): Place[] => layOut(recipe).places;

/** The layouts that were started and are not done: 15–75 ms each with the PC idle, so whoever can wait goes in steps. */
const layoutWork = new WeakMap<object, Generator<void, Layout>>();
const workOf = (recipe: Ground) => layoutWork.get(recipe) ?? layoutWork.set(recipe, layingOut(recipe)).get(recipe)!;
function layOut(recipe: Ground): Layout {
  const known = placeCache.get(recipe);
  if (known) return known;
  const work = workOf(recipe);
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}
/** Works out the places of an island for about `ms`, a step at least; true when they are known. */
export function layOutStep(recipe: Ground, ms: number): boolean {
  const work = placeCache.has(recipe) ? null : workOf(recipe), until = performance.now() + ms;
  while (work && !work.next().done) if (performance.now() >= until) return false;
  return true;
}

function* layingOut(recipe: Ground): Generator<void, Layout> {
  const { cells } = agentSpots(recipe);
  yield;
  topAt(recipe, 0, 0);
  const heights = heightCache.get(recipe)!;
  yield;
  const free = tops(recipe, heights);
  yield;
  const height = (x: number, z: number) => heights[slot(x, z)] ?? -Infinity;
  const seen = (cell: Cell, turn = 0, most = 1): boolean => {
    const toX = FRONT.x * Math.cos(turn) - FRONT.z * Math.sin(turn), toZ = FRONT.x * Math.sin(turn) + FRONT.z * Math.cos(turn);
    let hidden = 0;
    for (const h of BODY) {
      for (let d = 1; d < 40; d += 0.5) {
        const x = Math.round(cell.x + d * toX), z = Math.round(cell.z + d * toZ);
        if (x >= SIDE / 2 || z >= SIDE / 2) break;
        if (height(x, z) > cell.y + h + d * FRONT.rise) {
          hidden++;
          break;
        }
      }
    }
    return hidden <= most;
  };
  const front = (cell: Cell) => cell.x * FRONT.x + cell.z * FRONT.z;
  const ground = new Map<string, Cell>([...free].filter(([, top]) => top.natural));
  for (const [key, cell] of cells) ground.set(key, cell);
  // Room to walk: ground, not a roof, in a stretch of ROOM cells or more.
  const roomy = new Set<string>();
  const solid = new Map([...ground].filter(([key]) => cells.has(key) || free.get(key)!.deep));
  const level = [...solid.values()].map(({ y }) => y).sort((a, b) => a - b)[solid.size >> 1] ?? Infinity;
  const roof = ({ y }: Cell) => y > level + LEDGE;
  const deep = new Map<string, Cell>();
  for (const [key, cell] of solid) {
    if (deep.has(key) || roof(cell)) continue;
    const stretch = reachable(solid, cell);
    for (const [k, c] of stretch) {
      deep.set(k, c);
      if (stretch.size >= ROOM) roomy.add(k);
    }
    yield;
  }
  // ground that shows from everywhere, from the front, ledges that show, ground that does not, and up on the buildings
  const passes: Cell[][] = [[], [], [], [], [], []], sight = new Set<string>(), roofs = new Set<Cell>();
  let looked = 0;
  for (const [key, cell] of new Map<string, Cell>([...free, ...ground])) {
    if (++looked % 100 === 0) yield;
    if (seen(cell)) sight.add(key);
    if (roomy.has(key)) passes[!sight.has(key) ? 3 : seen(cell, 0, 0) && ASIDE.every((turn) => seen(cell, turn, 0)) ? 0 : 1].push(cell);
    else if (deep.has(key) || !roof(cell)) passes[sight.has(key) ? 2 : 3].push(cell);
    else {
      roofs.add(cell);
      passes[sight.has(key) && ground.has(key) ? 4 : 5].push(cell);
    }
  }
  // from the middle of what shows, in depth as much as sideways: the edge comes last
  const shown = passes[0].length + passes[1].length ? [...passes[0], ...passes[1]] : [...ground.values()];
  const middle = { x: shown.reduce((n, c) => n + c.x, 0) / Math.max(1, shown.length), z: shown.reduce((n, c) => n + c.z, 0) / Math.max(1, shown.length) };
  const off = (cell: Cell) => (cell.x - middle.x) ** 2 + (cell.z - middle.z) ** 2;
  for (const list of passes) list.sort((a, b) => off(a) - off(b) || a.x - b.x || a.z - b.z);
  /** Whether one of two persons hides the other from the overview. */
  const inFront = (a: Cell, b: Cell) => Math.abs((a.x - b.x) * FRONT.z - (a.z - b.z) * FRONT.x) < WIDE
    && Math.abs((front(a) - front(b)) * FRONT.rise - (a.y - b.y)) < SHOWS;
  /** Looks at the front, or to the side nearest to it with room for the legs. */
  const heading = (cell: Cell): number => {
    const options = NEIGHBORS.map(([dx, dz]) => ({ angle: Math.atan2(dx, dz), over: Math.max(0, height(cell.x + dx, cell.z + dz) - cell.y) }));
    return options.sort((a, b) => Math.min(a.over, 1) - Math.min(b.over, 1) || gap(a.angle, FRONT_HEADING) - gap(b.angle, FRONT_HEADING))[0].angle;
  };
  const places: Place[] = [];
  const fill = (list: readonly Cell[], apart: number, clear: boolean): void => {
    for (const cell of list) {
      if (places.length >= MOST_PLACES) return;
      if (places.some((p) => Math.hypot(p.x - cell.x, p.z - cell.z) < apart - 1e-6 || (clear && inFront(p, cell)))) continue;
      places.push({ x: cell.x, z: cell.z, y: cell.y, heading: heading(cell), roof: roofs.has(cell) });
    }
  };
  const [open, walk, ledge, hidden, ...above] = passes;
  const turns: [readonly Cell[], number, boolean][] = [
    ...[open, walk, ledge].flatMap((list) => APART.map((apart): [Cell[], number, boolean] => [list, apart, true])),
    ...[3, 2].flatMap((apart) => [open, walk, ledge].map((list): [Cell[], number, boolean] => [list, apart, false])),
    ...[hidden, ...above].flatMap((list) => [4, 3, 2].map((apart): [Cell[], number, boolean] => [list, apart, false])),
  ];
  for (const turn of turns) {
    yield;
    fill(...turn);
  }
  const out = { places, ground, sight };
  placeCache.set(recipe, out);
  return out;
}

const zoneCache = new WeakMap<object, Map<number, Map<string, Cell>[]>>();

/**
 * The cells each of the first `size` places works on (at least its own): the ground nearer to it than to any other place,
 * within ZONE_REACH steps, that is not beside another's place nor beside a zone before
 * it, and never the place of one of the next to come. A place on a narrow top is its whole zone.
 */
export function peopleZones(recipe: Ground, size: number): Map<string, Cell>[] {
  const bySize = zoneCache.get(recipe) ?? zoneCache.set(recipe, new Map()).get(recipe)!;
  const known = bySize.get(size);
  if (known) return known;
  const { places, ground: cells } = layOut(recipe), used = places.slice(0, size);
  const reserved = new Map(places.slice(0, CREW_SIZES[CREW_SIZES.indexOf(size) + 2]).map((place, i) => [cellKey(place.x, place.z), i]));
  const owner = new Map<string, number>(), steps = new Map<string, number>();
  const queue: Cell[] = [];
  // Past the last size there is no ground left to share: everybody works at its place.
  if (size !== Infinity) used.forEach((place, i) => {
    const key = cellKey(place.x, place.z), cell = cells.get(key);
    if (!cell) return;
    owner.set(key, i);
    steps.set(key, 0);
    queue.push(cell);
  });
  for (let at = 0; at < queue.length; at++) {
    const cell = queue[at], key = cellKey(cell.x, cell.z);
    if (steps.get(key)! >= ZONE_REACH) continue;
    for (const [dx, dz] of NEIGHBORS) {
      const next = cellKey(cell.x + dx, cell.z + dz), other = cells.get(next);
      if (!other || owner.has(next) || Math.abs(other.y - cell.y) > 1) continue;
      owner.set(next, owner.get(key)!);
      steps.set(next, steps.get(key)! + 1);
      queue.push(other);
    }
  }
  const around = [...NEIGHBORS, [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const zones = used.map((place, i) => {
    const mine = new Map<string, Cell>([[cellKey(place.x, place.z), { x: place.x, z: place.z, y: place.y }]]);
    for (const [key, by] of owner) {
      const at = reserved.get(key);
      if (by !== i || at !== undefined) continue;
      const cell = cells.get(key)!;
      const free = around.every(([dx, dz]) => {
        const beside = cellKey(cell.x + dx, cell.z + dz), seat = reserved.get(beside);
        return (seat === undefined || seat === i || seat >= size) && (owner.get(beside) ?? i) >= i;
      });
      if (free) mine.set(key, cell);
    }
    return reachable(mine, place);
  });
  bySize.set(size, zones);
  return zones;
}

/** Up to ZONE_SPOTS spots of `cells`: `place` first, then each one far from the ones before, where they show from the front. */
function spotsOf(recipe: Ground, cells: Map<string, Cell>, place: Cell, seed: number): Cell[] {
  const { sight } = layOut(recipe), spots = [cells.get(cellKey(place.x, place.z))!];
  const shows = [...cells].filter(([key]) => sight.has(key)).map(([, cell]) => cell);
  while (spots.length < ZONE_SPOTS) {
    let pick: Cell | undefined, score = 0;
    for (const cell of shows.length > 1 ? shows : cells.values()) {
      const apart = Math.min(...spots.map((spot) => Math.hypot(spot.x - cell.x, spot.z - cell.z)));
      const s = apart + hash01(`${seed}:${cellKey(cell.x, cell.z)}`);
      if (apart >= 1 && s > score) {
        score = s;
        pick = cell;
      }
    }
    if (!pick) break;
    spots.push(pick);
  }
  return spots;
}

/** A person where it is now. `place` is its index in the island's places; `home` true while it is at its place for good. */
export interface Standing {
  islandId: string;
  person: PersonModel;
  place: number;
  seed: number;
  state: "walk" | "sit";
  bang: boolean;
  /** Works on the spot (hammering) while it does not walk. */
  busy: boolean;
  sample: LoopSample;
  seat: Place;
  cells: ReadonlyMap<string, Cell>;
  spots: Cell[];
  /** The cells it moves over while it shares the island; empty for one that sits or has the island for itself. */
  roam: readonly Cell[];
}

interface Walk { cells: Map<string, Cell>; spots: Cell[]; loop: WalkLoop }
interface Member {
  person: PersonModel;
  /** Infinity without one: the island is full. */
  place: number;
  seed: number;
  /** It is on the island: one that arrives waits while somebody walks back over its place. */
  here: boolean;
  /** Going around since `since`, or walking back along `path` from `along` (blocks) at `since`; neither: at its place. */
  round: { size: number; since: number | null; walk: Walk } | null;
  back: { size: number; since: number; along: number; path: Cell[] } | null;
}
interface Crew { recipe: MeshedRecipe; members: Map<string, Member>; taken: number; size: number }

export interface CrewIsland { id: string; model: IslandModel; recipe: MeshedRecipe; building: number | null }

/** The persons an island shows: a model without them (the previews) still shows one. */
export const peopleOf = (model: IslandModel): PersonModel[] => model.people.length ? model.people
  : [{ id: model.agentId, mark: model.mark, statusText: model.statusText, name: model.name, title: null, model: null, startedAt: model.startedAt }];

/** Who goes first where there is no room for all: who asks for something and who works, then who waits, then who finished. */
const rank = (person: PersonModel) => person.mark === "work" || agentState(person).bang ? 0 : person.mark === "wait" ? 1 : 2;

const seedOf = (id: string) => Math.floor(hash01(id) * 1e6);

export function createCrews() {
  const crews = new Map<string, Crew>();
  let pending = false;
  // fixes-d/fixes-e: the walk of a person that has the island for itself is a pure function of the island's id and recipe, kept
  // per recipe and worked out ahead (`prepare` at boot for Main, `prepareStep` one part per frame).
  const prepared = new WeakMap<MeshedRecipe, Map<string, Walk>>();
  const halves = new Map<string, { recipe: MeshedRecipe; seed: number; cells: Walk["cells"]; spots: Cell[] }>();
  const known = (recipe: MeshedRecipe) => prepared.get(recipe) ?? prepared.set(recipe, new Map()).get(recipe)!;

  function half(id: string, recipe: MeshedRecipe) {
    const seed = seedOf(id);
    if (id === "main") return { recipe, seed, ...agentSpots(recipe, seed) };
    // Alone it still keeps off the places of the next ones: whoever arrives finds its own free.
    const { places, ground } = layOut(recipe), next = new Set(places.slice(1, CREW_SIZES[2]).map(({ x, z }) => cellKey(x, z)));
    const cells = reachable(new Map([...ground].filter(([key]) => !next.has(key))), places[0], SPOT_REACH);
    return { recipe, seed, cells, spots: spotsOf(recipe, cells, places[0], seed) };
  }
  function prepare(id: string, recipe: MeshedRecipe): Walk {
    const byId = known(recipe), walk = byId.get(id);
    if (walk) return walk;
    const { seed, cells, spots } = halves.get(id)?.recipe === recipe ? halves.get(id)! : half(id, recipe);
    halves.delete(id);
    const next = { cells, spots, loop: walkLoop(cells, spots, seed) };
    byId.set(id, next);
    return next;
  }

  const walks = new Map<string, Walk>();
  function zoneWalk(crew: Crew, member: Member): Walk {
    const key = `${crew.recipe.id}|${crew.size}|${member.place}|${member.seed}`;
    let walk = walks.get(key);
    if (!walk) {
      const cells = peopleZones(crew.recipe, crew.size)[member.place];
      const spots = spotsOf(crew.recipe, cells, peoplePlaces(crew.recipe)[member.place], member.seed);
      walks.set(key, walk = { cells, spots, loop: walkLoop(cells, spots, member.seed, ZONE_PAUSE) });
    }
    return walk;
  }
  const walkOf = (id: string, crew: Crew, member: Member): Walk => crew.size === 1 ? prepare(id, crew.recipe) : zoneWalk(crew, member);

  const seatOf = (id: string, recipe: MeshedRecipe, place: number): Place => {
    if (id !== "main") return peoplePlaces(recipe)[place];
    const [spot] = prepare(id, recipe).spots;
    return { ...spot, heading: FRONT_HEADING, roof: false };
  };

  const roomOf = ({ id, recipe }: Pick<CrewIsland, "id" | "recipe">): number => id === "main" ? 1 : peoplePlaces(recipe).length;

  function crewOf(island: CrewIsland): { crew: Crew; fresh: boolean } {
    let crew = crews.get(island.id), fresh = false;
    if (!crew || crew.recipe !== island.recipe) {
      crews.set(island.id, crew = { recipe: island.recipe, members: new Map(), taken: 0, size: 1 });
      fresh = true;
    }
    const people = peopleOf(island.model), ids = new Set(people.map(({ id }) => id));
    for (const id of crew.members.keys()) if (!ids.has(id)) crew.members.delete(id);
    const room = roomOf(island), arrived = people.filter(({ id }) => !crew.members.has(id));
    if (crew.taken + arrived.length > room) arrived.sort((a, b) => rank(a) - rank(b));
    // A new one takes the first place nobody ever had: the one of an agent that left stays empty.
    for (const person of people) crew.members.set(person.id, Object.assign(crew.members.get(person.id) ?? { place: Infinity, seed: seedOf(person.id), here: false, round: null, back: null }, { person }));
    for (const { id } of arrived) if (crew.taken < room) crew.members.get(id)!.place = crew.taken++;
    // On a full island, who has no place takes one that was left; nobody gives up its own.
    const waiting = [...crew.members.values()].filter(({ place }) => place === Infinity).sort((a, b) => rank(a.person) - rank(b.person));
    if (waiting.length) {
      const used = new Set([...crew.members.values()].map(({ place }) => place));
      for (let place = 0; place < room && waiting.length; place++) if (!used.has(place)) waiting.shift()!.place = place;
    }
    crew.size = CREW_SIZES.find((size) => size >= crew.taken)!;
    return { crew, fresh };
  }

  function step(id: string, crew: Crew, fresh: boolean, t: number, live: boolean): void {
    const members = [...crew.members.values()].filter(({ place }) => place < Infinity);
    const works = (member: Member) => agentState(member.person).state === "walk";
    if (!live) {
      for (const member of members) member.round = member.back = null;
      return;
    }
    if (fresh) {
      // Already here when the world opened: in the middle of its round, always the same one at the same time.
      for (const member of members) if (works(member)) member.round = { size: crew.size, since: null, walk: walkOf(id, crew, member) };
      return;
    }
    for (const member of members) {
      const { round } = member;
      if (round && (!works(member) || round.size !== crew.size)) {
        const { cells } = round.walk, seat = seatOf(id, crew.recipe, member.place);
        const { leg, u } = loopAt(loopSince(round), t);
        if (leg.walk) {
          const along = u * AGENT_SPEED, i = Math.min(leg.path.length - 2, Math.floor(along));
          member.back = { size: round.size, since: t, along: along - i, path: [leg.path[i], ...walkPath(cells, leg.path[i + 1], seat)] };
        } else {
          member.back = { size: round.size, since: t, along: 0, path: walkPath(cells, leg.at, seat) };
        }
        member.round = null;
      }
      const { back } = member;
      if (back && (t < back.since || back.along + (t - back.since) * AGENT_SPEED >= back.path.length - 1)) member.back = null;
    }
    // A zone is of a crew size: nobody goes out to the new ones while somebody is still on an old one.
    if (members.some(({ round, back }) => (round ?? back)?.size !== undefined && (round ?? back)!.size !== crew.size)) return;
    for (const member of members) {
      if (works(member) && !member.round && !member.back) member.round = { size: crew.size, since: t, walk: walkOf(id, crew, member) };
    }
  }
  /** The cells somebody still has to walk over to get back. */
  function wayBack(crew: Crew, t: number): Set<string> {
    const cells = new Set<string>();
    for (const { back } of crew.members.values()) if (back) {
      for (const { x, z } of back.path.slice(Math.floor(back.along + (t - back.since) * AGENT_SPEED))) cells.add(cellKey(x, z));
    }
    return cells;
  }
  const loopSince = ({ since, walk: { loop } }: NonNullable<Member["round"]>): WalkLoop => since === null ? loop : { ...loop, offset: -since };

  function stand(islandId: string, crew: Crew, member: Member, t: number): Standing {
    const { person, place, seed, round, back } = member;
    const seat = seatOf(islandId, crew.recipe, place);
    const { state, bang } = agentState(person);
    const still = { x: seat.x, y: seat.y, z: seat.z, heading: seat.heading, moving: false, travelled: 0 };
    const sample = round ? loopSample(loopSince(round), t, true) : back ? walkSample(back.path, back.along + (t - back.since) * AGENT_SPEED) : still;
    const walk = round?.walk ?? null;
    return { islandId, person, place, seed, state: state === "walk" || back ? "walk" : "sit", bang, busy: state === "walk", sample, seat,
      cells: walk?.cells ?? (islandId === "main" ? prepare("main", crew.recipe).cells : layOut(crew.recipe).ground), spots: walk?.spots ?? [seat],
      roam: (round || back) && crew.size > 1 && islandId !== "main" ? [...peopleZones(crew.recipe, (round ?? back)!.size)[place].values()] : [] };
  }

  return {
    /** fixes-d: works out the walk of who is alone on island `id` ahead of its first draw (boot). */
    prepare(id: string, recipe: MeshedRecipe): void { prepare(id, recipe); },
    /** fixes-e: the same in two steps, so a frame pays for one. True when the walk is complete. */
    prepareStep(id: string, recipe: MeshedRecipe): boolean {
      if (known(recipe).has(id)) return true;
      if (id !== "main" && !layOutStep(recipe, LAYOUT_STEP_MS)) return false;
      if (halves.get(id)?.recipe !== recipe) {
        halves.set(id, half(id, recipe));
        return false;
      }
      prepare(id, recipe);
      return true;
    },
    /** N7: the walk of island `id` is worked out, so drawing its persons costs nothing extra. */
    prepared: (id: string, recipe: MeshedRecipe): boolean => prepared.get(recipe)?.has(id) ?? false,
    /** fixes-e: the walkable ground of a recipe, ahead of any island that uses it (boot). */
    warm(recipe: MeshedRecipe): void { agentSpots(recipe); },
    /** The places of a recipe, in steps of about `ms`, and the zones of each crew size, for idle moments: each is true when done. */
    placeSteps: (recipe: MeshedRecipe): ((ms: number) => boolean)[] => [(ms) => layOutStep(recipe, ms),
      ...CREW_SIZES.slice(1).map((size) => () => peopleZones(recipe, size).length > 0)],
    /** How many of the agents of an island have no place on it, or null while its places are not known. */
    without: (id: string, recipe: MeshedRecipe, people: number): number | null =>
      id === "main" || placeCache.has(recipe) ? Math.max(0, people - roomOf({ id, recipe })) : null,
    /** Some island on screen waits for its places: it needs one more frame. */
    pending: (): boolean => pending,
    /** Another session: every place is free again. */
    clear(): void {
      crews.clear();
      walks.clear();
    },
    /**
     * Every person of the islands on screen at `t` (quantized seconds). `live` false: all still, at their places. With
     * `stepMs`, an island whose places are not known works them out for that long and shows its persons once it has them.
     */
    update(islands: readonly CrewIsland[], t: number, live: boolean, stepMs = Infinity): Standing[] {
      const ids = new Set(islands.map(({ id }) => id));
      for (const id of crews.keys()) if (!ids.has(id)) crews.delete(id);
      const out: Standing[] = [];
      pending = false;
      for (const island of islands) {
        if (island.building !== null) continue;
        if (island.id !== "main" && (pending ? !placeCache.has(island.recipe) : !layOutStep(island.recipe, stepMs))) {
          pending = true;
          continue;
        }
        const { crew, fresh } = crewOf(island);
        step(island.id, crew, fresh, t, live);
        const way = wayBack(crew, t);
        for (const member of crew.members.values()) {
          if (member.place === Infinity) continue;
          if (!member.here && way.size) {
            const { x, z } = seatOf(island.id, crew.recipe, member.place);
            if (way.has(cellKey(x, z))) continue;
          }
          member.here = true;
          out.push(stand(island.id, crew, member, t));
        }
      }
      return out;
    },
    /** The place of a person of an island, or null without one. */
    seat(islandId: string, personId: string): Place | null {
      const crew = crews.get(islandId), member = crew?.members.get(personId);
      if (!crew || !member || member.place === Infinity) return null;
      return seatOf(islandId, crew.recipe, member.place);
    },
  };
}
