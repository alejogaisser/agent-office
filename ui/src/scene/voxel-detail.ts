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
}

/** Physical pixels per block from which an island is worth its full detail, and its middle one. */
export const NEAR_PIXELS = 1.6;
export const MID_PIXELS = 0.8;
/** An island keeps its detail until its blocks are this much smaller than the size that gave it (no flicker). */
export const KEEP = 0.85;
/** To go up a level there has to be this share of the budget to spare, so it does not go down again right after. */
export const SPARE = 0.1;
/** Between two islands of the same priority, one takes the detail of the other only when its blocks are this much bigger. */
const OUTRANKS = 1 / KEEP;

/** The level the size on screen asks for, on its own. */
export function levelFor(pixelsPerBlock: number, previous?: Level): Level {
  const near = previous === 0 ? NEAR_PIXELS * KEEP : NEAR_PIXELS;
  const mid = previous !== undefined && previous <= 1 ? MID_PIXELS * KEEP : MID_PIXELS;
  return pixelsPerBlock >= near ? 0 : pixelsPerBlock >= mid ? 1 : 2;
}

/**
 * The level of each island. `previous` holds the ones drawn now (none: a first draw). The triangles of the answer never
 * pass `budget`, unless not even every island at its coarsest level fits.
 */
export function chooseLevels(items: readonly DetailItem[], previous: ReadonlyMap<string, Level>, budget: number): Map<string, Level> {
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
