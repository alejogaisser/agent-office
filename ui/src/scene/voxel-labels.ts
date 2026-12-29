// ADR 0044: where the signs of the islands and the tags of the persons go on screen. Pure: no DOM, no three. It gets the
// silhouette of every island (the convex outline of its blocks, projected), the panels and the size of each sign, and
// gives back a place and a level for each one. Order: panels, signs, tags.
//
// A sign never covers another sign, a panel, more than OTHER_COVER of another island nor more than OWN_COVER of its own.
// When there is no room it says less: full -> short (name and figures) -> mark (the state sign alone) -> hidden. The
// finished ones give way first, then the ones that wait for nothing, then the ones at work; Main, the chosen one and the
// one that asks for something stay at short. The one that asks has its sign while any part of its island is on screen, even
// under a panel: with no other place it may cover islands, never a panel or a sign.
//
// A sign keeps its place while the place still serves; a new one is only taken with some room to spare, so that two
// frames in a row do not disagree.

export interface Point { x: number; y: number }
export interface Rect { left: number; top: number; right: number; bottom: number }
export interface Size { width: number; height: number }
export interface Line { x1: number; y1: number; x2: number; y2: number }

/**
 * Most of an island's outline a sign may cover: another one's, and its own. ADR 0044 says 2 % and 10 %; a bit less here,
 * because the outline comes from a few points and lacks up to 2 % of the real one.
 */
export const OTHER_COVER = 0.016;
export const OWN_COVER = 0.095;
/** What a sign asks of a place it did not have before. */
const NEW_OTHER_COVER = 0.008;
const NEW_OWN_COVER = 0.075;
export const NEW_ROOM = 4;
/** Free pixels between two signs, and between a sign and the edge of the screen. */
export const ROOM = 4;
const EDGE = 6;
/** Farther than this from its island, a line joins them. */
export const LINE_FROM = 24;
/** Side of the smallest sign. */
export const MARK_SIDE = 22;
/** An island gets a sign with this much of its outline in sight, and keeps it down to the second (AC26 asks for 30 %). */
const SHOW_SHARE = 0.2;
const KEEP_SHARE = 0.15;

export type SignLevel = "mark" | "short" | "full";
const LEVELS: readonly SignLevel[] = ["mark", "short", "full"];
/** Who gives way first (0) and last. */
export type SignGroup = 0 | 1 | 2 | 3;
export const SIGN_DONE = 0, SIGN_IDLE = 1, SIGN_WORK = 2, SIGN_KEEP = 3;

// --- outlines ---

/** The few points of a recipe (x, y, z in a row) that make its outline from any side, and the same by slices of its height. */
export interface Outline { points: Float64Array; parts: Float64Array[] }

const DIRECTIONS = (() => {
  // a Fibonacci sphere: evenly spread directions
  const all: [number, number, number][] = [];
  const n = 128, golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y);
    all.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r]);
  }
  return all;
})();

function extremes(blocks: ArrayLike<number>, from: number, to: number, every: number): Float64Array {
  const seen = new Set<string>(), out: number[] = [];
  for (let d = 0; d < DIRECTIONS.length; d += every) {
    const [dx, dy, dz] = DIRECTIONS[d];
    const spread = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
    let best = -Infinity, at = -1;
    for (let i = 0; i < blocks.length; i += 4) {
      const y = blocks[i + 1];
      if (y < from || y >= to) continue;
      const reach = blocks[i] * dx + y * dy + blocks[i + 2] * dz + blocks[i + 3] / 2 * spread;
      if (reach > best) { best = reach; at = i; }
    }
    if (at < 0) return new Float64Array();
    const half = blocks[at + 3] / 2;
    const p = [blocks[at] + Math.sign(dx) * half, blocks[at + 1] + Math.sign(dy) * half, blocks[at + 2] + Math.sign(dz) * half];
    const key = p.join();
    if (!seen.has(key)) { seen.add(key); out.push(...p); }
  }
  return Float64Array.from(out);
}

/** Slices of an island's height that hide what is behind (one outline of a tower on a wide base would hide its sides too). */
const SLICES = 4;

/** `blocks` as in a meshed recipe: x, y, z and size of each one. Once per recipe, at boot. */
export function outlineOf(blocks: ArrayLike<number>): Outline {
  let low = Infinity, high = -Infinity;
  for (let i = 1; i < blocks.length; i += 4) { low = Math.min(low, blocks[i]); high = Math.max(high, blocks[i]); }
  const step = (high - low + 1) / SLICES;
  return {
    points: extremes(blocks, -Infinity, Infinity, 1),
    parts: Array.from({ length: SLICES }, (_, k) => extremes(blocks, low + k * step, low + (k + 1) * step, 5)).filter((p) => p.length > 0),
  };
}

/** The points on screen of an island at `center`; `m` is the camera's projection × view (column order, as in three). */
export function projectPoints(points: Float64Array, center: { x: number; y: number; z: number }, m: ArrayLike<number>, width: number, height: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i] + center.x, y = points[i + 1] + center.y, z = points[i + 2] + center.z;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (w < 0.1) continue; // behind the camera
    out.push({ x: ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * width / 2, y: (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * height / 2 });
  }
  return out;
}

/** The convex outline of some points, in order; fewer than 3 give none. */
export function convexHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return [];
  const turn = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Point[]) => {
    const chain: Point[] = [];
    for (const p of list) {
      while (chain.length >= 2 && turn(chain[chain.length - 2], chain[chain.length - 1], p) <= 0) chain.pop();
      chain.push(p);
    }
    chain.pop();
    return chain;
  };
  const hull = [...half(sorted), ...half(sorted.reverse())];
  return hull.length < 3 ? [] : hull;
}

export function areaOf(polygon: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** The part of a convex polygon inside a rectangle. */
export function clipTo(polygon: readonly Point[], rect: Rect): Point[] {
  let list = polygon as Point[];
  for (let side = 0; side < 4 && list.length > 0; side++) {
    const vertical = side < 2, limit = side === 0 ? rect.left : side === 1 ? rect.right : side === 2 ? rect.top : rect.bottom;
    const sign = side % 2 ? -1 : 1;
    const inside = (p: Point) => sign * ((vertical ? p.x : p.y) - limit);
    const next: Point[] = [];
    for (let i = 0; i < list.length; i++) {
      const a = list[i], b = list[(i + 1) % list.length], da = inside(a), db = inside(b);
      if (da >= 0) next.push(a);
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const t = da / (da - db);
        next.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    list = next;
  }
  return list;
}

export function boundsOf(points: readonly Point[]): Rect {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of points) {
    if (x < box.left) box.left = x;
    if (x > box.right) box.right = x;
    if (y < box.top) box.top = y;
    if (y > box.bottom) box.bottom = y;
  }
  return box;
}

export const overlaps = (a: Rect, b: Rect, room = 0): boolean =>
  a.left < b.right + room && a.right > b.left - room && a.top < b.bottom + room && a.bottom > b.top - room;

/** Whether a point is inside a convex polygon. */
export function contains(polygon: readonly Point[], x: number, y: number): boolean {
  let positive = false, negative = false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const side = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (side > 0) positive = true;
    else if (side < 0) negative = true;
    if (positive && negative) return false;
  }
  return polygon.length > 2;
}

/** The point of a polygon's border closest to `p`. */
function closest(polygon: readonly Point[], p: Point): Point {
  let best = polygon[0], distance = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
    const q = { x: a.x + dx * t, y: a.y + dy * t }, d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
    if (d < distance) { distance = d; best = q; }
  }
  return best;
}

/** The line between a box and its island, or null while they are close. */
function lineTo(box: Rect, hull: readonly Point[], from = LINE_FROM): Line | null {
  if (hull.length < 3 || clipTo(hull, box).length > 0) return null;
  const into = (p: Point): Point => ({ x: Math.min(box.right, Math.max(box.left, p.x)), y: Math.min(box.bottom, Math.max(box.top, p.y)) });
  let end = closest(hull, { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }), start = into(end);
  end = closest(hull, start);
  start = into(end);
  return Math.hypot(end.x - start.x, end.y - start.y) > from ? { x1: start.x, y1: start.y, x2: end.x, y2: end.y } : null;
}

// --- signs ---

/** An island or a team hub on screen: its outline, the outlines that hide what is behind (asked for only if needed), and its distance to the camera. */
export interface IslandShape { id: string; hull: Point[]; parts: () => Point[][]; depth: number }

export interface Sign {
  id: string;
  group: SignGroup;
  /** It asks the user for something: a sign for sure while any part of its island is on screen. */
  asks?: boolean;
  /** Where its island is anchored, in pixels: a sign over it is centered here. */
  x: number;
  sizes: { full: Size; short: Size };
}

export interface Placement {
  level: SignLevel;
  /** Index of SLOTS, or -1 for a place found by looking all over the screen, `dx`, `dy` from the middle of the island. */
  slot: number;
  dx: number;
  dy: number;
  box: Rect;
  line: Line | null;
}

export interface SignsInput {
  width: number;
  height: number;
  panels: readonly Rect[];
  islands: readonly IslandShape[];
  /** The most important first: it chooses first. */
  signs: readonly Sign[];
  previous: { signs: ReadonlyMap<string, Placement>; hidden: ReadonlySet<string> };
  /**
   * `still`: nothing but the float of the islands; `moving`: the camera moves; `settle`: it stopped, or what the signs
   * say changed. Only then a sign leaves a place that serves to say more in another one.
   */
  mode: "still" | "moving" | "settle";
  /** How many places may still be looked at, for who has a limit of work (voxel-offscreen.ts): each one takes from it, and with none left no other serves. */
  places?: { left: number };
}

export interface SignsResult {
  signs: Map<string, Placement>;
  /** Islands in sight whose sign has no room at all. */
  hidden: Set<string>;
}

interface Slot { side: 0 | 1 | 2 | 3; along: number; gap: number }
const TOP = 0, RIGHT = 1, LEFT = 2, BOTTOM = 3;
/** The places around an island, the preferred ones first: over it, then at its sides, then under it, always close. */
export const SLOTS: readonly Slot[] = (() => {
  const all: (Slot & { cost: number })[] = [];
  for (const side of [TOP, RIGHT, LEFT, BOTTOM] as const) for (const gap of [6, 20, 38, 60, 86, 116, 150]) for (const along of [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9]) {
    all.push({ side, gap, along, cost: gap + [0, 20, 22, 30][side] + Math.abs(along) * 26 });
  }
  return all.sort((a, b) => a.cost - b.cost).map(({ side, along, gap }) => ({ side, along, gap }));
})();

interface Shape extends IslandShape { seen: Point[]; box: Rect; area: number; whole: number }

function shapeOf(island: IslandShape, view: Rect): Shape {
  const seen = clipTo(island.hull, view);
  return { ...island, seen, box: boundsOf(seen), area: areaOf(seen), whole: areaOf(island.hull) };
}

/** Which part of an island's outline on screen a box covers. */
function coverOf(shape: Shape, box: Rect): number {
  if (shape.area <= 0 || !overlaps(box, shape.box)) return 0;
  return areaOf(clipTo(shape.seen, box)) / shape.area;
}

/** Which part of an island's outline is in sight: on screen, not behind a closer island nor under a panel. */
export function shareInSight(id: string, islands: readonly IslandShape[], panels: readonly Rect[], view: Rect): number {
  const own = islands.find((i) => i.id === id);
  return own && own.hull.length > 2 ? shareOf(shapeOf(own, view), frontsOf(islands), panels) : 0;
}

interface Front { id: string; depth: number; part: Point[]; box: Rect }
const frontsOf = (islands: readonly IslandShape[]): Front[] =>
  islands.flatMap(({ id, depth, parts }) => parts().filter((part) => part.length > 2).map((part) => ({ id, depth, part, box: boundsOf(part) })));

const SAMPLES = 9;
function shareOf(shape: Shape, fronts: readonly Front[], panels: readonly Rect[]): number {
  if (shape.area <= 0 || shape.whole <= 0) return 0;
  const over = panels.filter((p) => overlaps(p, shape.box));
  const front = fronts.filter((f) => f.depth < shape.depth && f.id !== shape.id && overlaps(f.box, shape.box));
  let inside = 0, seen = 0;
  for (let i = 0; i < SAMPLES; i++) for (let j = 0; j < SAMPLES; j++) {
    const x = shape.box.left + (shape.box.right - shape.box.left) * (i + 0.5) / SAMPLES;
    const y = shape.box.top + (shape.box.bottom - shape.box.top) * (j + 0.5) / SAMPLES;
    if (!contains(shape.seen, x, y)) continue;
    inside++;
    const at = (box: Rect) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    if (!over.some(at) && !front.some((f) => at(f.box) && contains(f.part, x, y))) seen++;
  }
  return inside === 0 ? 0 : seen / inside * shape.area / shape.whole;
}

/** The lowest and the highest y of a convex polygon between two x (or the other way round with `flip`). */
function span(polygon: readonly Point[], from: number, to: number, flip: boolean): [number, number] | null {
  let low = Infinity, high = -Infinity;
  const take = (v: number) => { if (v < low) low = v; if (v > high) high = v; };
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i], q = polygon[(i + 1) % polygon.length];
    const pu = flip ? p.y : p.x, pv = flip ? p.x : p.y, qu = flip ? q.y : q.x, qv = flip ? q.x : q.y;
    if (pu >= from && pu <= to) take(pv);
    for (const u of [from, to]) if ((pu < u && qu > u) || (pu > u && qu < u)) take(pv + (qv - pv) * (u - pu) / (qu - pu));
  }
  return low === Infinity ? null : [low, high];
}

/** Rank of each level in LEVELS; -1 for a sign that is not there. */
const FULL = 2, SHORT = 1, MARK = 0, NONE = -1;
/** What each group may say at most as the room runs out: by group, and the last step holds whatever happens. */
const STAGES: readonly (readonly number[])[] = [
  [FULL, FULL, FULL, FULL], [SHORT, FULL, FULL, FULL], [SHORT, SHORT, FULL, FULL], [SHORT, SHORT, SHORT, FULL], [SHORT, SHORT, SHORT, SHORT],
  [MARK, SHORT, SHORT, SHORT], [MARK, MARK, SHORT, SHORT], [MARK, MARK, MARK, SHORT],
];

interface Found { slot: number; dx: number; dy: number; box: Rect }

/** Places every sign. The same input gives the same result. */
export function placeSigns(input: SignsInput): SignsResult {
  const { width, height, panels, previous } = input;
  const view: Rect = { left: 0, top: 0, right: width, bottom: height };
  const shapes = input.islands.filter((i) => i.hull.length > 2).map((i) => shapeOf(i, view)).filter((s) => s.area > 0);
  const byId = new Map(shapes.map((s) => [s.id, s]));
  let fronts: Front[] | null = null;
  const signs = input.signs.filter((sign) => {
    const shape = byId.get(sign.id);
    if (!shape) return false;
    if (sign.asks) return true; // the dialog with its question may be what covers it
    const known = previous.signs.has(sign.id) || previous.hidden.has(sign.id);
    if (known && input.mode === "still") return true; // nothing moved: it is as much in sight as before
    return shareOf(shape, fronts ??= frontsOf(input.islands), panels) >= (known ? KEEP_SHARE : SHOW_SHARE);
  });
  const own = signs.map((sign) => byId.get(sign.id)!);
  const others = signs.map((_, i) => shapes.filter((s) => s !== own[i]));

  const sizeAt = (i: number, level: number): Size =>
    level === MARK ? { width: MARK_SIDE, height: MARK_SIDE } : signs[i].sizes[LEVELS[level] as "full" | "short"];
  function boxAt(left: number, top: number, { width: w, height: h }: Size): Rect {
    left = Math.round(Math.min(width - w - EDGE, Math.max(EDGE, left)));
    top = Math.round(Math.min(height - h - EDGE, Math.max(EDGE, top)));
    return { left, top, right: left + w, bottom: top + h };
  }
  function slotBox(i: number, { slot, dx, dy }: Pick<Placement, "slot" | "dx" | "dy">, level: number): Rect | null {
    const size = sizeAt(i, level), shape = own[i];
    const middleY = (shape.box.top + shape.box.bottom) / 2;
    if (slot < 0) return boxAt((shape.box.left + shape.box.right) / 2 + dx - size.width / 2, middleY + dy - size.height / 2, size);
    const { side, along, gap } = SLOTS[slot];
    if (side === TOP || side === BOTTOM) {
      const middle = Math.min(shape.box.right, Math.max(shape.box.left, signs[i].x));
      const left = middle + along * ((shape.box.right - shape.box.left) + size.width) / 2 - size.width / 2;
      const edge = span(shape.seen, left, left + size.width, false);
      return edge && boxAt(left, side === TOP ? edge[0] - gap - size.height : edge[1] + gap, size);
    }
    const top = middleY + along * ((shape.box.bottom - shape.box.top) + size.height) / 2 - size.height / 2;
    const edge = span(shape.seen, top, top + size.height, true);
    return edge && boxAt(side === LEFT ? edge[0] - gap - size.width : edge[1] + gap, top, size);
  }
  /** Whoever asked has a limit, and it was reached: nothing else is worked out. */
  const spent = () => input.places !== undefined && input.places.left <= 0;
  /** On screen and off the panels. */
  function clear(box: Rect, fresh: boolean): boolean {
    if (input.places && input.places.left-- <= 0) return false;
    if (box.left < EDGE || box.top < EDGE || box.right > width - EDGE || box.bottom > height - EDGE) return false;
    const room = ROOM + (fresh ? NEW_ROOM : 0);
    return !panels.some((panel) => overlaps(box, panel, room));
  }
  /** Whether a box is a place for the sign, whatever the other signs do. */
  function serves(i: number, box: Rect, fresh: boolean): boolean {
    if (!clear(box, fresh)) return false;
    for (const shape of others[i]) if (coverOf(shape, box) > (fresh ? NEW_OTHER_COVER : OTHER_COVER)) return false;
    return coverOf(own[i], box) <= (fresh ? NEW_OWN_COVER : OWN_COVER);
  }
  // the places of a sign that serve do not depend on the other signs: worked out once, as they are asked for
  const served = signs.map(() => LEVELS.map((): { next: number; found: Found[] } => ({ next: 0, found: [] })));
  function* placesOf(i: number, level: number): Generator<Found> {
    const known = served[i][level];
    for (let k = 0; ; k++) {
      while (k >= known.found.length && known.next < SLOTS.length && !spent()) {
        const slot = known.next++, box = slotBox(i, { slot, dx: 0, dy: 0 }, level);
        if (box && serves(i, box, true)) known.found.push({ slot, dx: 0, dy: 0, box });
      }
      if (k >= known.found.length) return;
      yield known.found[k];
    }
  }
  /**
   * The places all over the screen for a sign at short, the cheapest first. Like the ones of `placesOf`, they are worked out as they are
   * asked for: the first ones are nearly always enough, and there are thousands. `costOf` gives null where the sign may not go, and
   * never less than how far (px) the place is from the island.
   */
  function everywhere(i: number, costOf: (box: Rect, far: number) => number | null): () => Generator<Found> {
    const size = sizeAt(i, SHORT), { box: { left: l, right: r, top: t, bottom: b } } = own[i], ring = 32;
    const lefts: number[] = [], tops: number[] = [], rings: number[][] = [];
    if (spent()) return function* () {};
    for (let left = EDGE; left <= width - size.width - EDGE; left += 20) lefts.push(left);
    for (let top = EDGE; top <= height - size.height - EDGE; top += 14) tops.push(top);
    const boxOf = (at: number): Found => {
      const box = boxAt(lefts[at % lefts.length], tops[Math.floor(at / lefts.length)], size);
      return { slot: -1, dx: (box.left + box.right) / 2 - (l + r) / 2, dy: (box.top + box.bottom) / 2 - (t + b) / 2, box };
    };
    const across = lefts.map((_, at) => boxOf(at).dx), down = tops.map((_, row) => (lefts.length ? boxOf(row * lefts.length).dy : 0));
    down.forEach((dy, row) => across.forEach((dx, column) => (rings[Math.floor(Math.hypot(dx, dy) / ring)] ??= []).push(row * lefts.length + column)));
    const found: Found[] = [];
    let next = 0, waiting: { found: Found; cost: number; at: number }[] = [];
    return function* () {
      for (let k = 0; ; k++) {
        while (k >= found.length && next < rings.length && !spent()) {
          for (const at of rings[next] ?? []) {
            if (spent()) break;
            const place = boxOf(at), cost = costOf(place.box, Math.hypot(place.dx, place.dy));
            if (cost !== null) waiting.push({ found: place, cost, at });
          }
          next++;
          // what is farther costs more than this: these ones go before
          const ready = next < rings.length ? waiting.filter(({ cost }) => cost < next * ring) : waiting;
          waiting = next < rings.length ? waiting.filter(({ cost }) => cost >= next * ring) : [];
          found.push(...ready.sort((x, y) => x.cost - y.cost || x.at - y.at).map((place) => place.found));
        }
        if (k >= found.length) return;
        yield found[k];
      }
    };
  }
  /** The closest place anywhere on screen, for the signs that may not go below short. */
  const anywhere = signs.map((): (() => Generator<Found>) | null => null);
  const lookAround = (i: number) => (anywhere[i] ??= everywhere(i, (box, far) => (serves(i, box, true) ? far : null)))();
  /** The last resort of the one that asks: any place off the panels, close and with the least of the islands under it. */
  const overIslands = signs.map((): (() => Generator<Found>) | null => null);
  const lookOver = (i: number) => (overIslands[i] ??= everywhere(i, (box, far) =>
    (clear(box, true) ? far + others[i].reduce((sum, other) => sum + coverOf(other, box), 0) * 1000 + coverOf(own[i], box) * 300 : null)))();

  const before = signs.map((sign) => previous.signs.get(sign.id));
  const level0 = before.map((p) => p ? LEVELS.indexOf(p.level) : NONE);
  /** Where the sign was, if that place still serves at the level it had. */
  const kept = signs.map((_, i): Found | null => {
    const p = before[i], box = p && slotBox(i, p, level0[i]);
    // a place over islands (lookOver) holds until everything settles, so it does not jump with the float
    const holds = box && (serves(i, box, false) || (signs[i].asks && p.slot < 0 && input.mode !== "settle" && clear(box, false)));
    return p && box && holds ? { slot: p.slot, dx: p.dx, dy: p.dy, box } : null;
  });
  const free = (box: Rect, taken: readonly (Rect | null)[], room: number, except = -1) =>
    taken.every((other, k) => k === except || other === null || !overlaps(box, other, room));

  function done(found: readonly (Found | null)[], levels: readonly number[]): SignsResult {
    const result: SignsResult = { signs: new Map(), hidden: new Set() };
    signs.forEach((sign, i) => {
      const at = found[i];
      if (!at || levels[i] === NONE) result.hidden.add(sign.id);
      else result.signs.set(sign.id, { level: LEVELS[levels[i]], slot: at.slot, dx: at.dx, dy: at.dy, box: at.box, line: lineTo(at.box, own[i].seen) });
    });
    return result;
  }

  // Everything still serves: nobody moves. A sign without room waits for the camera or for the signs to change.
  if (input.mode !== "settle" && signs.every((sign, i) => kept[i] !== null || (input.mode === "still" && !sign.asks && previous.hidden.has(sign.id)))
    && signs.every((_, i) => kept[i] === null || free(kept[i]!.box, kept.map((k) => k && k.box), ROOM, i))) {
    return done(kept, level0);
  }

  /** The same place at another level, when it serves. */
  function sameSlot(i: number, level: number): Found | null {
    const p = before[i];
    if (!p) return null;
    if (level === level0[i]) return kept[i];
    const box = slotBox(i, p, level);
    return box && serves(i, box, level > level0[i]) ? { slot: p.slot, dx: p.dx, dy: p.dy, box } : null;
  }
  const same = signs.map((_, i) => LEVELS.map((_l, level) => sameSlot(i, level)));
  /** A sign whose place serves does not leave it to say more, but when everything settles. */
  const stays = (i: number, level: number) => kept[i] !== null && input.mode !== "settle" && level > level0[i];
  function look(i: number, level: number, taken: readonly (Rect | null)[], soft: readonly (Rect | null)[], over = false): Found | null {
    const here = same[i][level];
    if (here && free(here.box, taken, ROOM + (level > level0[i] ? NEW_ROOM : 0), i)) return here;
    if (stays(i, level)) return null;
    // first where nobody was, so that one that moves does not push the others
    let second: Found | null = null;
    for (const place of placesOf(i, level)) {
      if (!free(place.box, taken, ROOM + NEW_ROOM, i)) continue;
      if (free(place.box, soft, ROOM, i)) return place;
      second ??= place;
    }
    if (second || level !== SHORT || signs[i].group !== SIGN_KEEP) return second;
    for (const place of lookAround(i)) if (free(place.box, taken, ROOM + NEW_ROOM, i)) return place;
    if (over) for (const place of lookOver(i)) if (free(place.box, taken, ROOM + NEW_ROOM, i)) return place;
    return null;
  }
  const nobody: Rect[] = [];
  /** The most each sign could say if it were alone: what it lacks for its own reasons takes nothing from the others. */
  const best = signs.map((_, i) => [FULL, SHORT, MARK].find((level) => look(i, level, nobody, nobody) !== null) ?? NONE);
  /** The ones that ask and have no place that respects the islands, not even alone. */
  const over = signs.map((sign, i) => !!sign.asks && best[i] < SHORT);
  over.forEach((yes, i) => { if (yes && look(i, SHORT, nobody, nobody, true)) best[i] = SHORT; });
  const where = kept.map((k) => k && k.box);

  function attempt(caps: readonly number[], whatever: boolean): { found: (Found | null)[]; levels: number[] } | null {
    const found: (Found | null)[] = signs.map(() => null), levels = signs.map(() => NONE), taken: (Rect | null)[] = signs.map(() => null);
    for (let i = 0; i < signs.length; i++) {
      const cap = Math.min(caps[signs[i].group], best[i]);
      for (let level = cap; level > NONE && !found[i]; level--) {
        // the ones still to come keep their places if they can
        found[i] = look(i, level, taken, where.map((box, k) => (k > i ? box : null)), over[i] || (whatever && !!signs[i].asks));
        if (found[i]) levels[i] = level;
        else if (!whatever) return null;
      }
      taken[i] = found[i]?.box ?? null;
    }
    return { found, levels };
  }
  let result: ReturnType<typeof attempt> = null;
  for (let k = 0; k < STAGES.length && !result; k++) result = attempt(STAGES[k], k === STAGES.length - 1);
  const { found, levels } = result!;

  // What a crowded corner took from the rest of the screen comes back, the most important first. One never says more than
  // a stronger one that competes for the same room and had to give way.
  const reach = signs.map((_, i) => {
    const { width: w, height: h } = sizeAt(i, FULL), { left, top, right, bottom } = own[i].box;
    return { left: left - w - LINE_FROM, top: top - h - LINE_FROM, right: right + w + LINE_FROM, bottom: bottom + h + LINE_FROM };
  });
  const weaker = (i: number, level: number) => signs.some((other, k) =>
    other.group > signs[i].group && levels[k] < best[k] && levels[k] < level && overlaps(reach[i], reach[k]));
  for (let i = 0; i < signs.length; i++) {
    for (let level = Math.max(levels[i], NONE) + 1; level <= best[i] && !weaker(i, level); level++) {
      const boxes = found.map((f) => f && f.box);
      const place = look(i, level, boxes, nobody);
      if (!place) continue;
      found[i] = place;
      levels[i] = level;
    }
  }
  return done(found, levels);
}

/**
 * The box of a sign that opens to say everything (the pointer is over it): it holds the one it had, so the pointer stays
 * inside, on screen and off the panels; of the ways to grow, the one that covers the fewest signs. Null without any.
 */
export function expandBox(from: Rect, { width: w, height: h }: Size, panels: readonly Rect[], signs: readonly Rect[], screen: Size): Rect | null {
  let best: Rect | null = null, fewest = Infinity;
  for (const t of [0.5, 0, 1]) for (const u of [1, 0, 0.5]) {
    const left = Math.round(Math.min(screen.width - w - EDGE, Math.max(EDGE, from.left - (w - (from.right - from.left)) * t)));
    const top = Math.round(Math.min(screen.height - h - EDGE, Math.max(EDGE, from.top - (h - (from.bottom - from.top)) * u)));
    const box = { left, top, right: left + w, bottom: top + h };
    if (left < EDGE || top < EDGE || panels.some((p) => overlaps(box, p))) continue;
    const covered = signs.filter((s) => overlaps(box, s)).length;
    if (covered < fewest) { fewest = covered; best = box; }
  }
  return best;
}

// --- tags ---

/** The most tags at once by the size of the screen: enough to tell who is who, and the island still shows. */
export const tagsMax = (width: number, height: number): number => Math.min(8, Math.max(3, Math.round(width * height / 170_000)));
/** The most of its own island all the tags may cover together. */
const TAGS_COVER = 0.16;

export interface Tag {
  id: string;
  /** The box of all the ground its person walks over, so the tag does not move with every step. */
  person: Rect;
  /** Where the person is now, for the line; `person` without it. */
  now?: Rect;
  size: Size;
  /** 0 was asked for: it always shows. The others go in this order while there is room. */
  group: number;
}
export interface TagPlacement { slot: number; box: Rect; line: Line | null }

export interface TagsInput {
  width: number;
  height: number;
  /** The panels and the signs. */
  blocked: readonly Rect[];
  /** Every island but the one of the persons. */
  others: readonly IslandShape[];
  own?: IslandShape;
  /** The persons on screen, with the ground they walk over: no tag covers one. */
  bodies: readonly Rect[];
  /** How many tags at once, besides the ones that were asked for. */
  max: number;
  tags: readonly Tag[];
  previous: ReadonlyMap<string, TagPlacement>;
}

/** Around a person: over the head first, then to the sides, then farther. */
const TAG_SLOTS = (() => {
  const all: { x: number; y: number; gap: number; cost: number }[] = [];
  for (const gap of [4, 18, 36, 58, 84, 114]) for (const [x, y, extra] of [[0, -1, 0], [0.5, -1, 4], [-0.5, -1, 5], [1, -1, 10], [-1, -1, 11],
    [1, 0, 12], [-1, 0, 13], [1, 1, 24], [-1, 1, 25], [0, 1, 26]]) all.push({ x, y, gap, cost: gap + extra });
  return all.sort((a, b) => a.cost - b.cost);
})();

/** Places the tags after the signs: they may cover their own island, a little, and nothing else. The ones without room do not show. */
export function placeTags(input: TagsInput): Map<string, TagPlacement> {
  const { width, height, blocked, bodies } = input;
  const view: Rect = { left: 0, top: 0, right: width, bottom: height };
  const shapes = (list: readonly IslandShape[]) => list.filter((i) => i.hull.length > 2).map((i) => shapeOf(i, view)).filter((s) => s.area > 0);
  const others = shapes(input.others), [own] = shapes(input.own ? [input.own] : []);
  const boxOf = ({ person, size }: Tag, slot: number): Rect => {
    const { x, y, gap } = TAG_SLOTS[slot];
    const cx = (person.left + person.right) / 2, cy = (person.top + person.bottom) / 2;
    const left = Math.round(x === 1 ? person.right + gap : x === -1 ? person.left - gap - size.width : cx - size.width / 2 + x * size.width * 0.7);
    const top = Math.round(y === 0 ? cy - size.height / 2 : y < 0 ? person.top - gap - size.height : person.bottom + gap);
    return { left, top, right: left + size.width, bottom: top + size.height };
  };
  const placed = new Map<string, TagPlacement>();
  const taken: Rect[] = [];
  let held: Rect[] = []; // where the other tags were: one that is asked for goes around them if it can
  let covered = 0; // of the own island, by the ones nobody asked for
  const onOwn = (box: Rect) => (own ? coverOf(own, box) : 0);
  const free = (box: Rect, margin: number) => box.left >= EDGE && box.top >= EDGE && box.right <= width - EDGE && box.bottom <= height - EDGE
    && ![...blocked, ...taken, ...held].some((b) => overlaps(box, b, margin)) && !bodies.some((b) => overlaps(box, b, margin > 1 ? 3 : 0));
  const serves = (box: Rect, fresh: boolean) => free(box, fresh ? ROOM : 1) && !others.some((shape) => coverOf(shape, box) > (fresh ? NEW_OTHER_COVER : OTHER_COVER));
  const put = (tag: Tag, slot: number, box: Rect) => {
    const person = tag.now ?? tag.person;
    const line = lineTo(box, [{ x: person.left, y: person.top }, { x: person.right, y: person.top }, { x: person.right, y: person.bottom },
      { x: person.left, y: person.bottom }], 10);
    placed.set(tag.id, { slot, box, line });
    taken.push(box);
    if (tag.group > 0) covered += onOwn(box);
  };
  const keep = (tag: Tag): boolean => {
    const slot = input.previous.get(tag.id)?.slot;
    if (slot === undefined || slot < 0) return false;
    const box = boxOf(tag, slot);
    if (!serves(box, false) || (tag.group > 0 && covered + onOwn(box) > TAGS_COVER * 1.15)) return false;
    put(tag, slot, box);
    return true;
  };
  /** The nearest place that serves, better off the island than over it. */
  const look = (tag: Tag): boolean => {
    let best: { slot: number; box: Rect; cost: number } | null = null;
    for (let slot = 0; slot < TAG_SLOTS.length; slot++) {
      const { cost } = TAG_SLOTS[slot];
      if (best && cost >= best.cost) break;
      const box = boxOf(tag, slot);
      if (!serves(box, true)) continue;
      const over = onOwn(box);
      if (tag.group > 0 && covered + over > TAGS_COVER) continue;
      const total = cost + (own ? 45 * over * own.area / (tag.size.width * tag.size.height) : 0);
      if (!best || total < best.cost) best = { slot, box, cost: total };
    }
    if (best) put(tag, best.slot, best.box);
    return best !== null;
  };
  /** The one that was asked for shows whatever happens: the nearest free spot of the screen, even over another island. */
  const force = (tag: Tag): boolean => {
    const { person, size } = tag;
    let best: { box: Rect; far: number } | null = null;
    for (let top = EDGE; top + size.height <= height - EDGE; top += 8) for (let left = EDGE; left + size.width <= width - EDGE; left += 8) {
      const box = { left, top, right: left + size.width, bottom: top + size.height };
      const far = Math.hypot(left + size.width / 2 - (person.left + person.right) / 2, top + size.height / 2 - (person.top + person.bottom) / 2);
      if ((!best || far < best.far) && free(box, 1)) best = { box, far };
    }
    if (best) put(tag, -1, best.box);
    return best !== null;
  };
  for (const tag of input.tags.filter((t) => t.group === 0)) {
    if (keep(tag)) continue;
    held = input.tags.flatMap((t) => t.group > 0 && (input.previous.get(t.id)?.slot ?? -1) >= 0 ? [boxOf(t, input.previous.get(t.id)!.slot)] : []);
    const fits = look(tag) || force(tag);
    held = [];
    if (!fits) force(tag);
  }
  const room = placed.size + input.max;
  for (const group of [...new Set(input.tags.map((tag) => tag.group))].filter((g) => g > 0).sort((a, b) => a - b)) {
    // the ones whose place serves keep it, so that a new one does not push them
    const looking = input.tags.filter((tag) => tag.group === group && !(placed.size < room && keep(tag)));
    for (const tag of looking) if (placed.size < room) look(tag);
  }
  return placed;
}
