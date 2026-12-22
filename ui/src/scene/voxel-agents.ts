import {
  type BufferGeometry, type Camera, Color, DynamicDrawUsage, InstancedMesh, Euler, Matrix4, MeshStandardMaterial,
  type Scene, Vector3,
} from "three";
import type { IslandModel } from "../view-models";
import { voxelKinds, type VoxelKind } from "./voxel-materials";
import type { MeshedRecipe } from "./voxel-mesh";
import { hash01 } from "./voxel-motion";
import { recipeId, type RecipeId } from "./voxel-recipes";

// F10c · Agents. One cube character per visible island, drawn as a single instanced batch of unit cubes (V-AC1, cubic
// heads). Working agents walk a fixed loop between spots of their island's walkable ground; an agent waiting for an
// answer sits with a bouncing «!», any other wait sits, a finished one sleeps. The pose is a pure function of the
// quantized phase `t`, so two captures on the same fake clock match. No colour here is red (V-AC5): red is the island's
// «working» mark only.

/** Characters are drawn twice their model size (≈3.6 blocks tall) so they read at ~4 px per block. */
export const AGENT_SCALE = 2;
/** Walking speed in blocks per second, and the pause at each spot (2 to 4 s). */
export const AGENT_SPEED = 1.2;
export const PAUSE_MIN = 2;
export const PAUSE_SPREAD = 2;
/** Most spots per island, and how far (BFS steps) from the first spot the others may be. */
export const MAX_SPOTS = 4;
export const SPOT_REACH = 12;
/** Model units travelled per full stride (two steps). */
const STRIDE = 0.55;
/** Most cubes one character uses. */
const CUBES_PER_AGENT = 26;
/** The status text of an agent waiting for an answer (view-models.ts `agentStatus`). */
export const WAITING_TEXT = "En espera";

export type AgentState = "walk" | "sit" | "sleep";

/** State of the character for an island: work → walk; «En espera» → sit with «!»; other wait → sit; done → sleep. */
export function agentState(model: Pick<IslandModel, "mark" | "statusText">): { state: AgentState; bang: boolean } {
  if (model.mark === "work") return { state: "walk", bang: false };
  if (model.mark === "done") return { state: "sleep", bang: false };
  return { state: "sit", bang: model.statusText === WAITING_TEXT };
}

/** A walkable cell: recipe-local column (x, z) and the height of its top face. */
export interface Cell { x: number; z: number; y: number }

/** Tops a character can stand on: earth, stone and wood. */
const WALKABLE: ReadonlySet<VoxelKind> = new Set<VoxelKind>([
  "grass", "earth", "moss", "mossy", "shale", "cracked", "chiseled", "smoothstone", "cobble", "slate", "limestone",
  "sandstone", "snow", "oak", "log", "timber",
]);
const cellKey = (x: number, z: number) => `${x},${z}`;
const NEIGHBORS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** Column tops of a recipe (any block), keyed by `x,z`. */
function columnTops(blocks: ArrayLike<number>): Map<string, number> {
  const tops = new Map<string, number>();
  for (let i = 0; i < blocks.length; i += 4) {
    const key = cellKey(Math.round(blocks[i]), Math.round(blocks[i + 2]));
    const top = blocks[i + 1] + blocks[i + 3] / 2;
    if (top > (tops.get(key) ?? -Infinity)) tops.set(key, top);
  }
  return tops;
}

/**
 * How open a cell is (0 under a roof or a canopy): in how many of the 8 compass directions nothing within six cells rises over a ~37° slope from it
 * (walls, roofs, trees). A character on a cell open on 7 or 8 sides shows from most camera angles.
 */
function openSides(tops: Map<string, number>, cell: Cell): number {
  if ((tops.get(cellKey(cell.x, cell.z)) ?? -Infinity) > cell.y + 1.2) return 0;
  let clear = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    let blocked = false;
    for (let k = 1; k <= 6 && !blocked; k++) {
      const top = tops.get(cellKey(cell.x + k * dx, cell.z + k * dz)) ?? -Infinity;
      blocked = top > cell.y + 1.2 + 0.75 * k * Math.hypot(dx, dz);
    }
    if (!blocked) clear++;
  }
  return clear;
}

/**
 * Walkable cells of a recipe: tops of full earth, stone or wood blocks with four blocks of air above (room for the
 * figure) standing on three more blocks (ground, not a roof), the highest per column, connected 4-way with steps of at most one block. Returns the component (of 8 or more cells if any) with the most open cells (no wall,
 * roof or tree rising over them from most sides), then the largest, then the one closest to the middle; `open` marks its open cells.
 */
export function walkableCells(recipe: Pick<MeshedRecipe, "blocks" | "solid">): Map<string, Cell & { open: boolean; sides: number }> {
  const tops = columnTops(recipe.blocks);
  // Ground, not a roof or a floor over a room: the three blocks under the top are there too.
  const filled = new Set<number>();
  const at = (x: number, y: number, z: number) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
  for (let i = 0; i < recipe.blocks.length; i += 4) {
    filled.add(at(Math.round(recipe.blocks[i]), Math.round(recipe.blocks[i + 1]), Math.round(recipe.blocks[i + 2])));
  }
  const { positions, normals, surfaces } = recipe.solid;
  const cells = new Map<string, Cell>();
  for (let v = 0; v + 3 < positions.length / 3; v += 4) {
    if (normals[v * 3 + 1] !== 1 || surfaces[v * 4 + 3] !== 1) continue;
    const kind = voxelKinds[surfaces[v * 4]];
    if (!WALKABLE.has(kind)) continue;
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) {
      x += positions[(v + k) * 3] / 4;
      y += positions[(v + k) * 3 + 1] / 4;
      z += positions[(v + k) * 3 + 2] / 4;
    }
    const cx = Math.round(x), cz = Math.round(z), key = cellKey(cx, cz);
    const block = Math.round(y - 0.5);
    if ([1, 2, 3, 4].some((d) => filled.has(at(cx, block + d, cz)))) continue;
    if (![1, 2, 3].every((d) => filled.has(at(cx, block - d, cz)))) continue;
    if (y > (cells.get(key)?.y ?? -Infinity)) cells.set(key, { x: cx, z: cz, y });
  }
  const seen = new Set<string>();
  const components: (Cell & { open: boolean; sides: number })[][] = [];
  for (const [key, start] of cells) {
    if (seen.has(key)) continue;
    seen.add(key);
    const component = [start];
    for (let i = 0; i < component.length; i++) {
      const cell = component[i];
      for (const [dx, dz] of NEIGHBORS) {
        const next = cellKey(cell.x + dx, cell.z + dz);
        const other = cells.get(next);
        if (!other || seen.has(next) || Math.abs(other.y - cell.y) > 1) continue;
        seen.add(next);
        component.push(other);
      }
    }
    components.push(component.map((cell) => ({ ...cell, open: false, sides: openSides(tops, cell) })));
  }
  // Open = the most sides that still leaves 8 cells somewhere (dense islands like the workshop only have streets).
  const all = components.filter((c) => c.length >= 8).flat();
  const need = [8, 7, 6, 5].find((sides) => all.filter((cell) => cell.sides >= sides).length >= 8) ?? 5;
  for (const cell of all) cell.open = cell.sides >= need;
  // The roomiest ground wins (most open cells, then most cells, then closest to the middle): a character in an alley
  // or on a terrace between towers hides behind them from most angles.
  let best: (Cell & { open: boolean; sides: number })[] = [], bestScore = [-1, -1, -Infinity];
  for (const component of components) {
    const score = [component.length >= 8 ? component.filter((cell) => cell.open).length : -1, component.length,
      -Math.min(...component.map(({ x, z }) => x * x + z * z))];
    if (score[0] > bestScore[0] || (score[0] === bestScore[0] && (score[1] > bestScore[1]
      || (score[1] === bestScore[1] && score[2] > bestScore[2])))) {
      best = component;
      bestScore = score;
    }
  }
  return new Map(best.map((cell) => [cellKey(cell.x, cell.z), cell]));
}

/** BFS steps from `from` to every cell of its component. */
function distances(cells: Map<string, Cell>, from: Cell): Map<string, number> {
  const steps = new Map([[cellKey(from.x, from.z), 0]]);
  const queue = [from];
  for (let i = 0; i < queue.length; i++) {
    const cell = queue[i];
    const d = steps.get(cellKey(cell.x, cell.z))!;
    for (const [dx, dz] of NEIGHBORS) {
      const key = cellKey(cell.x + dx, cell.z + dz);
      const other = cells.get(key);
      if (!other || steps.has(key) || Math.abs(other.y - cell.y) > 1) continue;
      steps.set(key, d + 1);
      queue.push(other);
    }
  }
  return steps;
}

/** Shortest 4-way path from `a` to `b` over the walkable cells, both ends included. */
export function walkPath(cells: Map<string, Cell>, a: Cell, b: Cell): Cell[] {
  const steps = distances(cells, b);
  const path = [a];
  let cell = a;
  for (let guard = 0; guard < cells.size && (cell.x !== b.x || cell.z !== b.z); guard++) {
    const here = steps.get(cellKey(cell.x, cell.z));
    if (here === undefined) break;
    let next: Cell | undefined;
    for (const [dx, dz] of NEIGHBORS) {
      const other = cells.get(cellKey(cell.x + dx, cell.z + dz));
      if (other && steps.get(cellKey(other.x, other.z)) === here - 1 && Math.abs(other.y - cell.y) <= 1) {
        next = other;
        break;
      }
    }
    if (!next) break;
    path.push(next);
    cell = next;
  }
  return path;
}

/**
 * Up to MAX_SPOTS spots of an island: the open walkable cell closest to its middle, then, within SPOT_REACH steps, the
 * open cell farthest from the spots already chosen (any cell within half that reach while fewer than 3 are found); the
 * seed breaks ties and spreads islands apart. No walkable cell: one spot on top of the column closest to the middle,
 * so the character stands there.
 */
// fixes-e: the walkable cells depend only on the recipe (25 ms for a role island, 136 ms for Main) and nothing
// changes them afterwards, so they are worked out once per recipe (`warm`, at boot) and not on an island's first frame.
const cellCache = new WeakMap<object, ReturnType<typeof walkableCells>>();
function cachedCells(recipe: Pick<MeshedRecipe, "blocks" | "solid">): ReturnType<typeof walkableCells> {
  let cells = cellCache.get(recipe);
  if (!cells) cellCache.set(recipe, cells = walkableCells(recipe));
  return cells;
}

export function agentSpots(recipe: Pick<MeshedRecipe, "blocks" | "solid" | "top">, seed = 0) {
  const cells = cachedCells(recipe);
  if (!cells.size) {
    let best: Cell = { x: 0, z: 0, y: recipe.top }, bestDistance = Infinity;
    const { blocks } = recipe;
    for (let i = 0; i < blocks.length; i += 4) {
      const x = Math.round(blocks[i]), z = Math.round(blocks[i + 2]);
      const distance = x * x + z * z, top = blocks[i + 1] + blocks[i + 3] / 2;
      if (distance < bestDistance || (distance === bestDistance && top > best.y)) {
        best = { x, z, y: top };
        bestDistance = distance;
      }
    }
    return { cells: new Map([[cellKey(best.x, best.z), { ...best, open: true, sides: 8 }]]), spots: [best] };
  }
  const open = [...cells.values()].filter((cell) => cell.open);
  const candidates = open.length ? open : [...cells.values()];
  let first = candidates[0];
  for (const cell of candidates) {
    const d = cell.x * cell.x + cell.z * cell.z, f = first.x * first.x + first.z * first.z;
    if (d < f || (d === f && (cell.x < first.x || (cell.x === first.x && cell.z < first.z)))) first = cell;
  }
  const spots: Cell[] = [first];
  const reach = distances(cells, first);
  const nearest = new Map(reach);
  // Open cells first; with too few of them (streets between houses) the rest may be any cell, but close (6 steps),
  // so the character stays around its open spot.
  let openOnly = open.length > 0;
  while (spots.length < MAX_SPOTS) {
    let pick: Cell | undefined, score = 2;
    for (const [key, d] of reach) {
      if (d > (openOnly ? SPOT_REACH : SPOT_REACH / 2) || (openOnly && !cells.get(key)!.open)) continue;
      const s = nearest.get(key)! + 1.5 * hash01(`${seed}:${key}`);
      if (s > score) {
        score = s;
        pick = cells.get(key);
      }
    }
    if (!pick && openOnly && spots.length < 3) {
      openOnly = false;
      continue;
    }
    if (!pick) break;
    spots.push(pick);
    for (const [key, d] of distances(cells, pick)) nearest.set(key, Math.min(nearest.get(key) ?? Infinity, d));
  }
  return { cells, spots };
}

type Leg = { walk: false; at: Cell; duration: number; heading: number }
  | { walk: true; path: Cell[]; duration: number };
export interface WalkLoop { legs: Leg[]; period: number; offset: number }

/** The fixed loop over the spots: pause 2–4 s at each, then walk to the next at AGENT_SPEED. One spot: stand still. */
export function walkLoop(cells: Map<string, Cell>, spots: Cell[], seed: number): WalkLoop {
  const legs: Leg[] = [];
  spots.forEach((spot, i) => {
    legs.push({ walk: false, at: spot, duration: PAUSE_MIN + PAUSE_SPREAD * hash01(`${seed}:pause:${i}`), heading: 0 });
    if (spots.length < 2) return;
    const path = walkPath(cells, spot, spots[(i + 1) % spots.length]);
    if (path.length > 1) legs.push({ walk: true, path, duration: (path.length - 1) / AGENT_SPEED });
  });
  // A pause faces where its spot was reached from (the first one, where the loop closes).
  legs.forEach((leg, i) => {
    if (leg.walk) return;
    const before = legs[(i - 1 + legs.length) % legs.length];
    if (before.walk) {
      const [a, b] = before.path.slice(-2);
      leg.heading = Math.atan2(b.x - a.x, b.z - a.z);
    } else {
      leg.heading = Math.atan2(leg.at.x, leg.at.z);
    }
  });
  const period = legs.reduce((sum, leg) => sum + leg.duration, 0);
  return { legs, period, offset: period * hash01(`${seed}:offset`) };
}

/**
 * Where a sitting or sleeping character rests: the first spot (then the walkable cell closest to the middle) with
 * room to lie down, i.e. the cells one ahead and one and two behind along some axis are walkable at the same height.
 * Faces along that axis (head towards the cells behind). Falls back to the first spot facing out.
 */
export function restSpot(cells: Map<string, Cell & { open?: boolean }>, spots: Cell[]): { cell: Cell; heading: number } {
  const level = (cell: Cell, dx: number, dz: number) => {
    const other = cells.get(cellKey(cell.x + dx, cell.z + dz));
    return !!other && Math.abs(other.y - cell.y) < 1e-3;
  };
  const byMiddle = [...cells.values()].filter((cell) => cell.open !== false).sort((a, b) => a.x * a.x + a.z * a.z - (b.x * b.x + b.z * b.z) || a.x - b.x || a.z - b.z);
  for (const cell of [...spots, ...byMiddle]) {
    for (const [dx, dz] of NEIGHBORS) {
      if (level(cell, dx, dz) && level(cell, -dx, -dz) && level(cell, -2 * dx, -2 * dz)) {
        return { cell, heading: Math.atan2(dx, dz) };
      }
    }
  }
  return { cell: spots[0], heading: Math.atan2(spots[0].x, spots[0].z) };
}

export interface LoopSample { x: number; y: number; z: number; heading: number; moving: boolean; travelled: number }

/** Where the loop is at `t` seconds; `live` false stands still at the first spot. */
export function loopSample(loop: WalkLoop, t: number, live: boolean): LoopSample {
  const first = loop.legs[0] as Extract<Leg, { walk: false }>;
  if (!live || loop.legs.length < 2 || loop.period <= 0) {
    return { x: first.at.x, y: first.at.y, z: first.at.z, heading: first.heading, moving: false, travelled: 0 };
  }
  let u = ((t + loop.offset) % loop.period + loop.period) % loop.period;
  for (const leg of loop.legs) {
    if (u >= leg.duration) {
      u -= leg.duration;
      continue;
    }
    if (!leg.walk) return { x: leg.at.x, y: leg.at.y, z: leg.at.z, heading: leg.heading, moving: false, travelled: u };
    const along = u * AGENT_SPEED;
    const i = Math.min(leg.path.length - 2, Math.floor(along));
    const f = along - i, a = leg.path[i], b = leg.path[i + 1];
    // Steps up or down happen in the second half of the move, like climbing onto the next block.
    const rise = Math.min(1, Math.max(0, (f - 0.35) / 0.4));
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * rise, z: a.z + (b.z - a.z) * f,
      heading: Math.atan2(b.x - a.x, b.z - a.z), moving: true, travelled: along };
  }
  return { x: first.at.x, y: first.at.y, z: first.at.z, heading: first.heading, moving: false, travelled: 0 };
}

// --- look ---

type Hat = "crown" | "hardhat" | "cap" | "beanie" | "beret" | "explorer" | "hood" | "none";
type Tool = "scroll" | "wrench" | "board" | "book" | "spyglass" | "none";
interface Style { shirt: number; pants: number; hat: Hat; hatTone: number; trim: number; tool: Tool; toolTone: number }

/** Per-role look (by island recipe): shirt, hat and tool. Every tone stays out of the red band. */
export const AGENT_STYLES: Record<RecipeId, Style> = {
  observatorio: { shirt: 0x6a50c8, pants: 0x3b3566, hat: "crown", hatTone: 0xf6c945, trim: 0x5fd4e0, tool: "none", toolTone: 0xf6c945 },
  estudio: { shirt: 0x3d7fd8, pants: 0x34405a, hat: "hardhat", hatTone: 0xf4cf47, trim: 0xf4cf47, tool: "scroll", toolTone: 0xa9d8ff },
  taller: { shirt: 0xe39a33, pants: 0x2f4f7a, hat: "cap", hatTone: 0x2f4f7a, trim: 0x2f4f7a, tool: "wrench", toolTone: 0xb9c2cc },
  banco: { shirt: 0x4fae5b, pants: 0x34405a, hat: "cap", hatTone: 0x2f7d3d, trim: 0xf2f4ee, tool: "board", toolTone: 0xeee6cf },
  radar: { shirt: 0x7a58d0, pants: 0x2d2f45, hat: "beanie", hatTone: 0x3fc7d6, trim: 0x24263a, tool: "none", toolTone: 0x3fc7d6 },
  archivo: { shirt: 0x2aa5b5, pants: 0x34405a, hat: "beret", hatTone: 0x23566b, trim: 0x23566b, tool: "book", toolTone: 0x8a5a33 },
  puesto: { shirt: 0xb39a55, pants: 0x4b4636, hat: "explorer", hatTone: 0xd5b071, trim: 0x6d5a35, tool: "spyglass", toolTone: 0xd8ad45 },
  refugio: { shirt: 0x5aa8e6, pants: 0x34405a, hat: "hood", hatTone: 0x8fa4b8, trim: 0x8fa4b8, tool: "none", toolTone: 0xffffff },
  // The hub island has no agent; the entry only keeps the record total over RecipeId.
  plaza: { shirt: 0x5aa8e6, pants: 0x34405a, hat: "hood", hatTone: 0x8fa4b8, trim: 0x8fa4b8, tool: "none", toolTone: 0xffffff },
};
const SKINS = [0xf1c9a0, 0xe0b088, 0xc28d62, 0x9c6b47];
const HAIRS = [0x3b2a1e, 0x5a3c24, 0xd8b25a, 0x2b2b33];
const EYES = 0x1d1f2a;
const SHOES = 0x2a2622;
const BANG = 0xffd23f;
const ZZZ = 0xdfeaff;
/** Every literal tone of the characters, for palette.nored. */
export const AGENT_TONES = [...Object.values(AGENT_STYLES).flatMap((s) => [s.shirt, s.pants, s.hatTone, s.trim, s.toolTone]),
  ...SKINS, ...HAIRS, EYES, SHOES, BANG, ZZZ];

type V3 = [number, number, number];
/** One cube of a pose: box `size` centred `offset` from a `pivot` that turns `rx` (pitch) and `rz` (roll). */
export interface Part { pivot: V3; rx: number; rz: number; ry?: number; offset: V3; size: V3; tone: number; overlay: boolean }

/** Model heights (units before AGENT_SCALE): hips, shoulders, head centre and top. */
const HIP = 0.56, SHOULDER = 1.12, HEAD = 1.4, HEAD_TOP = 1.65;
/** Top of the figure with its hat: ≈1.8 model units, 3.6 blocks drawn. */
export const FIGURE_TOP = 1.8;

function hatParts(style: Style, hair: number): Part[] {
  const part = (offset: V3, size: V3, tone: number, rx = 0, rz = 0): Part =>
    ({ pivot: [0, HEAD, 0], rx, rz, offset: [offset[0], offset[1] - HEAD, offset[2]], size, tone, overlay: false });
  const hairCap = [part([0, HEAD_TOP - 0.03, -0.02], [0.52, 0.1, 0.52], hair), part([0, HEAD + 0.05, -0.23], [0.5, 0.34, 0.08], hair)];
  switch (style.hat) {
    case "crown": return [...hairCap,
      part([0, HEAD_TOP + 0.05, 0], [0.5, 0.1, 0.5], style.hatTone),
      ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz]) => part([sx * 0.2, HEAD_TOP + 0.16, sz * 0.2], [0.1, 0.12, 0.1], style.hatTone)),
      part([0, HEAD_TOP + 0.05, 0.255], [0.1, 0.08, 0.02], style.trim)];
    case "hardhat": return [part([0, HEAD_TOP + 0.06, 0], [0.52, 0.16, 0.52], style.hatTone),
      part([0, HEAD_TOP - 0.01, 0.06], [0.6, 0.05, 0.66], style.hatTone), part([0, HEAD + 0.05, -0.23], [0.5, 0.3, 0.08], hair)];
    case "cap": return [part([0, HEAD_TOP + 0.04, -0.01], [0.52, 0.12, 0.52], style.hatTone),
      part([0, HEAD_TOP, 0.33], [0.4, 0.04, 0.2], style.trim), part([0, HEAD + 0.05, -0.23], [0.5, 0.3, 0.08], hair)];
    case "beanie": return [part([0, HEAD_TOP + 0.05, 0], [0.52, 0.18, 0.52], style.hatTone),
      part([0, HEAD_TOP + 0.18, 0], [0.14, 0.1, 0.14], style.trim),
      part([-0.27, HEAD, 0], [0.06, 0.2, 0.2], style.trim), part([0.27, HEAD, 0], [0.06, 0.2, 0.2], style.trim)];
    case "beret": return [...hairCap, part([0.04, HEAD_TOP + 0.05, 0], [0.56, 0.08, 0.5], style.hatTone, 0, -0.18),
      part([0.04, HEAD_TOP + 0.12, 0], [0.08, 0.06, 0.08], style.hatTone)];
    case "explorer": return [part([0, HEAD_TOP + 0.01, 0], [0.74, 0.04, 0.74], style.hatTone),
      part([0, HEAD_TOP + 0.1, 0], [0.44, 0.16, 0.44], style.hatTone), part([0, HEAD_TOP + 0.04, 0], [0.46, 0.04, 0.46], style.trim),
      part([0, HEAD + 0.05, -0.23], [0.5, 0.3, 0.08], hair)];
    case "hood": return [part([0, HEAD_TOP + 0.02, -0.03], [0.56, 0.1, 0.56], style.hatTone),
      part([0, HEAD + 0.02, -0.27], [0.56, 0.5, 0.08], style.hatTone),
      part([-0.27, HEAD + 0.02, -0.03], [0.04, 0.46, 0.5], style.hatTone), part([0.27, HEAD + 0.02, -0.03], [0.04, 0.46, 0.5], style.hatTone)];
    default: return hairCap;
  }
}

function toolPart(style: Style): Part[] {
  // Held in the right hand: offsets from the right shoulder, down the arm.
  const at = (offset: V3, size: V3): Part =>
    ({ pivot: [-0.35, SHOULDER, 0], rx: 0, rz: 0, offset, size, tone: style.toolTone, overlay: false });
  switch (style.tool) {
    case "scroll": return [at([0, -0.48, 0.1], [0.1, 0.1, 0.42])];
    case "wrench": return [at([0, -0.5, 0.16], [0.07, 0.07, 0.34]), at([0, -0.5, 0.34], [0.07, 0.14, 0.08])];
    case "board": return [at([0, -0.46, 0.14], [0.05, 0.3, 0.24])];
    case "book": return [at([0, -0.46, 0.12], [0.1, 0.26, 0.2])];
    case "spyglass": return [at([0, -0.48, 0.16], [0.08, 0.08, 0.36])];
    default: return [];
  }
}

/** `roams` false (one spot): a working character stands still instead of working at its spot. */
export interface PoseInput { state: AgentState; bang: boolean; sample: LoopSample; t: number; live: boolean; seed: number; roams?: boolean }

/**
 * The cubes of a character for its state at `t` (model units, feet at the origin, facing +z). Pure: the same input
 * gives the same cubes. `live` false holds a still pose (walk stands, «!» and «z» hold their place).
 */
export function agentPose(style: Style, input: PoseInput): { parts: Part[]; bangY: number | null; lying: boolean } {
  const { state, bang, sample, t, live, seed } = input;
  const skin = SKINS[Math.floor(hash01(`${seed}:skin`) * SKINS.length)];
  const hair = HAIRS[Math.floor(hash01(`${seed}:hair`) * HAIRS.length)];
  const beat = (period: number, phase = 0) => (live ? Math.sin(2 * Math.PI * (t / period + phase)) : 0);
  let legL = 0, legR = 0, armL = 0, armR = 0, armSpreadL = 0, armSpreadR = 0, bob = 0, headTurn = 0, headNod = 0;
  let sitDrop = 0;
  if (state === "walk" && sample.moving) {
    const swing = Math.sin(2 * Math.PI * sample.travelled / STRIDE);
    legL = 0.6 * swing;
    legR = -0.6 * swing;
    armL = -0.55 * swing;
    armR = 0.55 * swing;
    bob = 0.05 * Math.abs(Math.cos(2 * Math.PI * sample.travelled / STRIDE));
  } else if (state === "walk" && live && input.roams) {
    // At a spot: hammer at the work (right arm strikes, the head follows).
    const strike = Math.abs(Math.sin(2 * Math.PI * t / 0.9 + seed));
    armR = -1.1 - 0.9 * strike;
    armL = -0.35;
    headNod = 0.12 * strike;
  } else if (state === "sit") {
    legL = legR = -Math.PI / 2;
    armL = armR = -0.5;
    sitDrop = HIP - 0.12;
    headTurn = bang ? 0.35 * beat(2.4, hash01(`${seed}:look`)) : 0;
    headNod = bang ? -0.18 : 0.12 + 0.06 * beat(3.2);
    if (bang) armR = -2.6 + 0.35 * beat(0.8);
  } else if (state === "sleep") {
    armSpreadL = 0.12;
    armSpreadR = -0.12;
  }
  const y0 = bob - sitDrop;
  const body = (pivot: V3, rx: number, offset: V3, size: V3, tone: number, rz = 0): Part =>
    ({ pivot: [pivot[0], pivot[1] + y0, pivot[2]], rx, rz, offset, size, tone, overlay: false });
  const breathe = state === "sleep" ? 0.02 * (1 + beat(3)) : 0;
  const parts: Part[] = [
    body([0.13, HIP, 0], legL, [0, -0.25, 0], [0.22, 0.5, 0.24], style.pants),
    body([-0.13, HIP, 0], legR, [0, -0.25, 0], [0.22, 0.5, 0.24], style.pants),
    body([0.13, HIP, 0], legL, [0, -0.52, 0.02], [0.23, 0.08, 0.28], SHOES),
    body([-0.13, HIP, 0], legR, [0, -0.52, 0.02], [0.23, 0.08, 0.28], SHOES),
    body([0, HIP, 0], 0, [0, 0.29, 0], [0.52, 0.58 + breathe, 0.3 + breathe], style.shirt),
    body([0, HIP, 0], 0, [0, 0.04, 0.001], [0.53, 0.08, 0.31], style.trim),
    body([0.35, SHOULDER, 0], armL, [0, -0.25, 0], [0.17, 0.52, 0.19], style.shirt, armSpreadL),
    body([-0.35, SHOULDER, 0], armR, [0, -0.25, 0], [0.17, 0.52, 0.19], style.shirt, armSpreadR),
    body([0.35, SHOULDER, 0], armL, [0, -0.49, 0], [0.175, 0.08, 0.195], skin, armSpreadL),
    body([-0.35, SHOULDER, 0], armR, [0, -0.49, 0], [0.175, 0.08, 0.195], skin, armSpreadR),
  ];
  // Head, eyes (closed when asleep) and hat turn together around the neck.
  const head: Part[] = [
    { pivot: [0, HEAD, 0], rx: 0, rz: 0, offset: [0, 0, 0], size: [0.5, 0.5, 0.5], tone: skin, overlay: false },
    { pivot: [0, HEAD, 0], rx: 0, rz: 0, offset: [0.12, 0.02, 0.252], size: [0.07, state === "sleep" ? 0.025 : 0.09, 0.02], tone: EYES, overlay: false },
    { pivot: [0, HEAD, 0], rx: 0, rz: 0, offset: [-0.12, 0.02, 0.252], size: [0.07, state === "sleep" ? 0.025 : 0.09, 0.02], tone: EYES, overlay: false },
    ...hatParts(style, hair),
  ];
  for (const part of head) {
    part.ry = headTurn;
    part.rx = headNod + part.rx;
    part.pivot = [part.pivot[0], part.pivot[1] + y0, part.pivot[2]];
    parts.push(part);
  }
  const hand = toolPart(style).map((part) => ({ ...part, rx: armR, rz: armSpreadR, pivot: [part.pivot[0], part.pivot[1] + y0, part.pivot[2]] as V3 }));
  parts.push(...hand);

  let bangY: number | null = null;
  const top = HEAD_TOP + y0 + 0.3;
  if (bang) {
    const hop = live ? 0.22 * Math.abs(Math.sin(2 * Math.PI * t / 0.9)) : 0;
    bangY = top + 0.25 + hop;
    const overlay = (offset: V3, size: V3): Part => ({ pivot: [0, bangY!, 0], rx: 0, rz: 0, offset, size, tone: BANG, overlay: true });
    parts.push(overlay([0, 0.34, 0], [0.2, 0.42, 0.2]), overlay([0, 0, 0], [0.2, 0.18, 0.2]));
  }
  if (state === "sleep") {
    // Three «z» cubes drift up from the head and start over.
    for (let k = 0; k < 3; k++) {
      const u = live ? ((t / 2.4 + k / 3) % 1) : k / 3;
      const size = 0.16 + 0.12 * u;
      parts.push({ pivot: [0, 0.4, -0.55], rx: 0, rz: 0, offset: [0.3 * u + 0.1 * Math.sin(u * 6), 0.35 + 1.2 * u, 0.1 * u],
        size: [size, size * 0.7, size * 0.5], tone: ZZZ, overlay: true });
    }
  }
  return { parts, bangY, lying: state === "sleep" };
}

// --- batch ---

/** How far the 2-block cubes of mid detail rise over a block top at height `y` (voxel-mesh.ts meshCoarse). */
export function coarseRaise(y: number): number {
  const block = Math.round(y - 0.5);
  return Math.floor(block / 2) * 2 + 1.5 - (block + 0.5);
}

export interface AgentIsland {
  id: string;
  model: IslandModel;
  recipe: MeshedRecipe;
  center: { x: number; y: number; z: number };
  building: number | null;
}
type Level = "near" | "mid" | "far" | undefined;
interface Walker { recipe: MeshedRecipe; cells: Map<string, Cell>; spots: Cell[]; loop: WalkLoop; seed: number; rest: ReturnType<typeof restSpot> }

export function createAgents(scene: Scene, geometry: BufferGeometry) {
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
  let mesh = makeMesh(16 * CUBES_PER_AGENT);
  const walkers = new Map<string, Walker>();
  const colors = new Map<number, Color>();
  const tone = (hex: number) => colors.get(hex) ?? colors.set(hex, new Color(hex)).get(hex)!;
  const matrix = new Matrix4(), root = new Matrix4(), body = new Matrix4(), local = new Matrix4(), step = new Matrix4();
  const euler = new Euler(), axis = new Vector3(), point = new Vector3();
  let drawn: { id: string; state: AgentState; bang: boolean; position: V3; feet: V3; head: V3; cell: [number, number];
    walkable: boolean; spots: [number, number][]; bangY: number | null; moving: boolean }[] = [];

  function makeMesh(capacity: number): InstancedMesh {
    const next = new InstancedMesh(geometry, material, capacity);
    next.name = "voxel-agents";
    next.instanceMatrix.setUsage(DynamicDrawUsage);
    next.frustumCulled = false;
    next.receiveShadow = true;
    next.count = 0;
    scene.add(next);
    return next;
  }

  // fixes-d: the walk of an island is a pure function of its id and recipe, kept per recipe so it is computed once.
  // Main's (3 000 walkable cells) cost ~100 ms on the main thread; `prepare` runs it during boot instead of on its add.
  const prepared = new WeakMap<MeshedRecipe, Map<string, Walker>>();
  const halves = new Map<string, { recipe: MeshedRecipe; seed: number; cells: ReturnType<typeof agentSpots>["cells"]; spots: Cell[] }>();
  function prepare(id: string, recipe: MeshedRecipe, half?: { seed: number; cells: ReturnType<typeof agentSpots>["cells"]; spots: Cell[] }): Walker {
    const byId = prepared.get(recipe) ?? prepared.set(recipe, new Map()).get(recipe)!;
    const known = byId.get(id);
    if (known) return known;
    const seed = half?.seed ?? Math.floor(hash01(id) * 1e6);
    const { cells, spots } = half ?? agentSpots(recipe, seed);
    const next = { recipe, cells, spots, loop: walkLoop(cells, spots, seed), seed, rest: restSpot(cells, spots) };
    byId.set(id, next);
    return next;
  }

  function walker(island: AgentIsland): Walker {
    const known = walkers.get(island.id);
    if (known && known.recipe === island.recipe) return known;
    const next = prepare(island.id, island.recipe);
    walkers.set(island.id, next);
    return next;
  }

  return {
    /** fixes-d: computes the walk of island `id` ahead of its first draw (boot warm-up). */
    prepare(id: string, recipe: MeshedRecipe): void {
      prepare(id, recipe);
    },
    /**
     * fixes-e: the same as `prepare`, in two steps so a frame pays for one (spots ~9 ms, then loop and rest ~5 ms).
     * Returns true when the walk is complete.
     */
    prepareStep(id: string, recipe: MeshedRecipe): boolean {
      const byId = prepared.get(recipe) ?? prepared.set(recipe, new Map()).get(recipe)!;
      if (byId.has(id)) return true;
      const half = halves.get(id);
      if (!half || half.recipe !== recipe) {
        const seed = Math.floor(hash01(id) * 1e6);
        halves.set(id, { recipe, seed, ...agentSpots(recipe, seed) });
        return false;
      }
      prepare(id, recipe, half);
      halves.delete(id);
      return true;
    },
    /** N7: the walk of island `id` is worked out, so drawing its character costs nothing extra. */
    prepared: (id: string, recipe: MeshedRecipe): boolean => prepared.get(recipe)?.has(id) ?? false,
    /** fixes-e: the recipe's walkable cells, ahead of any island that uses it (boot). */
    warm(recipe: MeshedRecipe): void {
      cachedCells(recipe);
    },
    /**
     * Places every character at `t` (quantized seconds). Islands at far detail, not drawn yet or still being built
     * get none. `live` false («Personajes» off, no ambient, reduced motion) holds still poses, still drawn.
     */
    update(islands: AgentIsland[], lifts: Map<string, number>, level: (id: string) => Level, t: number, live: boolean) {
      for (const id of walkers.keys()) if (!islands.some((island) => island.id === id)) walkers.delete(id);
      const needed = islands.length * CUBES_PER_AGENT;
      if (needed > mesh.instanceMatrix.count) {
        scene.remove(mesh);
        mesh.dispose();
        mesh = makeMesh(2 ** Math.ceil(Math.log2(needed)));
      }
      let n = 0;
      drawn = [];
      for (const island of islands) {
        const detail = level(island.id);
        if (island.building !== null || detail === undefined || detail === "far") continue;
        const w = walker(island);
        const { state, bang } = agentState(island.model);
        // Walkers follow their loop; sitters sit at the first spot; sleepers lie where there is room.
        const { cell: seat, heading } = w.rest;
        const sample = state === "walk" ? loopSample(w.loop, t, live) : state === "sit" ? loopSample(w.loop, t, false)
          : { x: seat.x, y: seat.y, z: seat.z, heading, moving: false, travelled: 0 };
        const { parts, bangY, lying } = agentPose(AGENT_STYLES[recipeId(island.model.roleKey, island.id === "main")],
          { state, bang, sample, t, live, seed: w.seed, roams: w.spots.length > 1 });
        const x = island.center.x + sample.x, z = island.center.z + sample.z;
        // Mid detail draws 2-block cubes whose tops sit up to a block above the real ground: stand on them.
        const ground = detail === "mid" ? sample.y + coarseRaise(sample.y) : sample.y;
        const y = island.center.y + (lifts.get(island.id) ?? 0) + ground;
        root.makeRotationY(sample.heading).scale(axis.set(AGENT_SCALE, AGENT_SCALE, AGENT_SCALE)).setPosition(x, y, z);
        body.copy(root);
        if (lying) {
          // On its back along the island, centred on the cell: back on the ground, face up.
          body.multiply(local.makeTranslation(0, 0.24, 0.85)).multiply(step.makeRotationX(-Math.PI / 2));
        }
        for (const part of parts) {
          if (n >= mesh.instanceMatrix.count) break;
          matrix.copy(part.overlay ? root : body)
            .multiply(local.makeTranslation(part.pivot[0], part.pivot[1], part.pivot[2]))
            .multiply(step.makeRotationFromEuler(euler.set(part.rx, part.ry ?? 0, part.rz, "YXZ")));
          matrix.multiply(local.makeTranslation(part.offset[0], part.offset[1], part.offset[2]))
            .multiply(step.makeScale(part.size[0], part.size[1], part.size[2]));
          mesh.setMatrixAt(n, matrix);
          mesh.setColorAt(n, tone(part.tone));
          n++;
        }
        const head = point.set(0, lying ? 0.45 : FIGURE_TOP, lying ? -0.6 : 0).applyMatrix4(root).toArray() as V3;
        const cell: [number, number] = [Math.round(sample.x), Math.round(sample.z)];
        drawn.push({ id: island.id, state, bang, position: [x, y, z], feet: [x, y, z], head, cell,
          walkable: w.cells.has(cellKey(cell[0], cell[1])), spots: w.spots.map((s) => [s.x, s.z]),
          bangY: bangY === null ? null : y + bangY * AGENT_SCALE, moving: sample.moving });
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    },
    /** Drawn characters; `screenPx` is the feet-to-head height on a canvas `height` pixels tall. */
    stats(camera: Camera, height: number) {
      return drawn.map(({ feet, head, ...rest }) => {
        const a = new Vector3(...feet).project(camera), b = new Vector3(...head).project(camera);
        return { ...rest, visible: true, screenPx: Math.abs(b.y - a.y) * height / 2,
          screen: [(a.x + 1) / 2, (1 - b.y) / 2, (1 - a.y) / 2] };
      });
    },
    cubes: () => mesh.count,
    dispose() {
      scene.remove(mesh);
      mesh.dispose();
      material.dispose();
    },
  };
}
