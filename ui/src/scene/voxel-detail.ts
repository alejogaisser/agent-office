// ADR 0057: which detail level each island is drawn at. Pure: it reads sizes on screen and triangle counts, and draws nothing.
//
// The level comes from how big a block is on screen, in physical pixels, and never costs more than a budget: when the
// islands together pass it, the ones with the smallest blocks give up detail first, and Main and the one up close last.

/** 0 = near (every block), 1 = mid (cubes of 2), 2 = far (cubes of 4). */
export type Level = 0 | 1 | 2;

export interface DetailItem {
  id: string;
  /** Size of a block on screen, in physical pixels. */
  pixelsPerBlock: number;
  /** Triangles of each level. */
  tris: readonly [near: number, mid: number, far: number];
  /** The higher, the later it gives up detail. */
  priority: number;
  /** The same one in every item of a world, or none. */
  trim?: Trim;
}

/** ADR 0057: a lower cap that only islands out of the frame pay for. */
export interface Trim {
  /** Triangles the islands should fit in; `Infinity`: nothing to give up. */
  limit: number;
  /** The islands that do not touch the frame. */
  out: ReadonlySet<string>;
  /** What `chooseLevels` left below their level, with the level they would have: it writes it, and starts from it the next time. */
  held: Map<string, Level>;
}

/** Physical pixels per block from which an island is worth its full detail, and its middle one. */
export const NEAR_PIXELS = 1.6;
export const MID_PIXELS = 0.8;
/** An island keeps its detail until its blocks are this much smaller than the size that gave it (no flicker). */
export const KEEP = 0.85;
/** To go up a level there has to be this share of the budget to spare, so it does not go down again right after. */
export const SPARE = 0.1;
/** What a trim that is on may pass its limit by before it is dropped: one step of the scenery, that comes and goes with a bird. */
const TRIM_SLACK = 20_000;
/** Between two islands of the same priority, one takes the detail of the other only when its blocks are this much bigger. */
const OUTRANKS = 1 / KEEP;

/** The level the size on screen asks for, on its own. */
export function levelFor(pixelsPerBlock: number, previous?: Level): Level {
  const near = previous === 0 ? NEAR_PIXELS * KEEP : NEAR_PIXELS;
  const mid = previous !== undefined && previous <= 1 ? MID_PIXELS * KEEP : MID_PIXELS;
  return pixelsPerBlock >= near ? 0 : pixelsPerBlock >= mid ? 1 : 2;
}

/** The side of the coarsest cubes, and room for the leaves that sway. */
const COARSEST = 4, SWAY = 0.1;
/** Where the coarsest cube of the first and of the last block of an island ends: they are on a grid of their own, so one sticks out up to 3 blocks. */
const lowest = (edge: number) => Math.floor((edge + 0.5) / COARSEST) * COARSEST - 0.5 - SWAY;
const highest = (edge: number) => Math.floor((edge - 0.5) / COARSEST) * COARSEST + COARSEST - 0.5 + SWAY;

/** The box of all that is drawn of an island, at any level: its lowest corner and its highest one. */
export function drawnBox({ center: { x, y, z }, recipe: { halfX, halfZ, top, bottom } }: {
  center: { x: number; y: number; z: number }; recipe: { halfX: number; halfZ: number; top: number; bottom: number };
}): [low: number[], high: number[]] {
  return [[x + lowest(-halfX), y + lowest(bottom), z + lowest(-halfZ)], [x + highest(halfX), y + highest(top), z + highest(halfZ)]];
}

/**
 * Whether a box is out of the frame by more than `margin` (a share of half the frame). `m` is projection × view, by columns.
 * All the corners on the wrong side of one edge, or behind the camera: a box it says is out never shows.
 */
export function outOfFrame(m: ArrayLike<number>, low: readonly number[], high: readonly number[], margin: number): boolean {
  const beyond = [0, 0, 0, 0, 0];
  for (let corner = 0; corner < 8; corner++) {
    const x = corner & 1 ? high[0] : low[0], y = corner & 2 ? high[1] : low[1], z = corner & 4 ? high[2] : low[2];
    const [across, up, depth] = [0, 1, 3].map((row) => m[row] * x + m[row + 4] * y + m[row + 8] * z + m[row + 12]);
    const edge = depth * (1 + margin);
    if (across < -edge) beyond[0]++;
    if (across > edge) beyond[1]++;
    if (up < -edge) beyond[2]++;
    if (up > edge) beyond[3]++;
    if (depth <= 0) beyond[4]++;
  }
  return beyond.includes(8);
}

/**
 * The level of each island. `previous` holds the ones drawn now (none: a first draw). The triangles of the answer never
 * pass `budget`, unless not even every island at its coarsest level fits. With a `trim`, the ones out of the frame give up
 * more so that all fit in its limit; the others never do, and if it takes more than that nobody gives up anything.
 */
export function chooseLevels(items: readonly DetailItem[], previous: ReadonlyMap<string, Level>, budget: number): Map<string, Level> {
  const trim = items[0]?.trim;
  if (!trim) return levelsWithin(items, previous, budget);
  // As if nothing had ever been trimmed: what the trim takes leaves no trace in the levels of the big cap.
  const whole = levelsWithin(items, new Map([...previous].map(([id, level]) => [id, trim.held.get(id) ?? level])), budget);
  const levels = new Map(whole), was = trim.held;
  trim.held = new Map();
  let total = items.reduce((sum, { id, tris }) => sum + tris[whole.get(id)!], 0);
  // The ones already trimmed first, and they go back up only with room to spare; then the smallest blocks.
  const kept = ({ id }: DetailItem) => was.has(id) && previous.has(id);
  const out = items.filter(({ id }) => trim.out.has(id))
    .sort((a, b) => +kept(b) - +kept(a) || a.pixelsPerBlock - b.pixelsPerBlock || (a.id < b.id ? -1 : 1));
  for (const coarser of [1, 2] as const) {
    for (const item of out) {
      const level = levels.get(item.id)!, stays = kept(item) && previous.get(item.id)! >= coarser;
      if (level >= coarser || total <= trim.limit * (stays ? 1 - SPARE : 1)) continue;
      total += item.tris[coarser] - item.tris[level];
      levels.set(item.id, coarser);
      trim.held.set(item.id, whole.get(item.id)!);
    }
  }
  if (total <= trim.limit + (out.some(kept) ? TRIM_SLACK : 0)) return levels;
  trim.held.clear();
  return whole;
}

/** The levels that fit in `budget`, wherever the islands are. */
function levelsWithin(items: readonly DetailItem[], previous: ReadonlyMap<string, Level>, budget: number): Map<string, Level> {
  const rows = items.map((item) => {
    const before = previous.get(item.id), want = levelFor(item.pixelsPerBlock, before);
    return { item, want, level: Math.max(want, before ?? want) as Level };
  });
  type Row = (typeof rows)[number];
  // Last to give up detail first; the id settles ties, so the order the islands arrive in changes nothing.
  rows.sort((a, b) => b.item.priority - a.item.priority || b.item.pixelsPerBlock - a.item.pixelsPerBlock
    || (a.item.id < b.item.id ? -1 : 1));
  const cost = ({ item }: Row, level: number) => item.tris[level as Level];
  let total = rows.reduce((sum, row) => sum + cost(row, row.level), 0);
  const set = (row: Row, level: number) => {
    total += cost(row, level) - cost(row, row.level);
    row.level = level as Level;
  };

  // Too much: from the smallest blocks up, first every island to mid, then to far; those with priority only after the rest.
  for (const priority of [...new Set(rows.map(({ item }) => item.priority))].reverse()) {
    for (const coarser of [1, 2]) {
      for (let i = rows.length - 1; i >= 0 && total > budget; i--) {
        if (rows[i].item.priority === priority && rows[i].level < coarser) set(rows[i], coarser);
      }
    }
  }

  // Room to spare: from the biggest blocks down, one level at a time. An island may take the detail of one that ranks clearly below.
  const ceiling = budget * (1 - SPARE);
  for (const finer of [1, 0]) {
    rows.forEach((row, at) => {
      if (row.level !== finer + 1 || row.want > finer) return;
      const undo: [Row, Level][] = [[row, row.level]];
      set(row, finer);
      for (let i = rows.length - 1; i > at && total > ceiling; i--) {
        const other = rows[i], below = other.item.priority < row.item.priority
          || other.item.pixelsPerBlock * OUTRANKS < row.item.pixelsPerBlock;
        if (!below || other.level > finer) continue;
        undo.push([other, other.level]);
        set(other, other.level + 1);
      }
      if (total > ceiling) for (const [other, level] of undo.reverse()) set(other, level);
    });
  }
  return new Map(rows.map(({ item, level }) => [item.id, level]));
}
