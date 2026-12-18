// F7: mediciones puras sobre `{ grid, features }` de la ciudadela. Las usan test-citadel.mjs y el resumen del horneado.
import { archOpening, bounds, spireRatio } from "../../ui/src/scene/kit/kit.mjs";
import { architecture, cellAt, gridIndex, material as m, measureGrid, vegetation } from "../../ui/src/scene/baked/grid.mjs";

const terrain = new Set([m.slate, m.shale, m.earth, m.grass, m.moss, m.limestone]);
const liquid = new Set([m.water, m.mistWater, m.mistBlend, m.mistTail, m.foam]);
const plants = new Set([m.grass, m.moss, m.leaves, m.pine, m.cherry]);
const STEPS6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

const coords = (grid, i) => {
  const plane = grid.width * grid.depth;
  return [grid.minX + (i % grid.width), grid.minY + Math.floor(i / plane), grid.minZ + (Math.floor(i / grid.width) % grid.depth)];
};

// 6-connected components of the occupied cells, optionally without some cells (indices).
export function components(grid, exclude = new Set()) {
  const { width, depth, height, cells } = grid;
  const label = new Int32Array(cells.length).fill(-1);
  const plane = width * depth;
  const sizes = [];
  for (let s = 0; s < cells.length; s++) {
    if (!cells[s] || label[s] >= 0 || exclude.has(s)) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [s];
    label[s] = id;
    while (stack.length) {
      const i = stack.pop();
      size++;
      const x = i % width, z = Math.floor(i / width) % depth, y = Math.floor(i / plane);
      const next = [];
      if (x > 0) next.push(i - 1);
      if (x < width - 1) next.push(i + 1);
      if (z > 0) next.push(i - width);
      if (z < depth - 1) next.push(i + width);
      if (y > 0) next.push(i - plane);
      if (y < height - 1) next.push(i + plane);
      for (const j of next) if (cells[j] && label[j] < 0 && !exclude.has(j)) { label[j] = id; stack.push(j); }
    }
    sizes.push(size);
  }
  return { count: sizes.length, sizes, label };
}

// A walkable cell is air with a solid (non-liquid) block below and air above. Steps go to the 4 neighbours with |dy| <= 1.
export function walkPath(grid, from, to) {
  const stand = (x, y, z) => {
    const below = cellAt(grid, x, y - 1, z);
    return gridIndex(grid, x, y, z) >= 0 && !cellAt(grid, x, y, z) && !cellAt(grid, x, y + 1, z) && below && !liquid.has(below);
  };
  const key = (x, y, z) => gridIndex(grid, x, y, z);
  if (!stand(...from) || !stand(...to)) return -1;
  const seen = new Map([[key(...from), 0]]);
  let frontier = [from];
  for (let steps = 0; frontier.length && steps < 4000; steps++) {
    const next = [];
    for (const [x, y, z] of frontier) {
      if (x === to[0] && y === to[1] && z === to[2]) return steps;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1, -1]) {
        const p = [x + dx, y + dy, z + dz];
        const k = key(...p);
        if (k < 0 || seen.has(k) || !stand(...p)) continue;
        // Going up needs head room over the current cell; going down, over the next one.
        if (dy === 1 && cellAt(grid, x, y + 2, z)) continue;
        if (dy === -1 && cellAt(grid, p[0], y + 1, p[2])) continue;
        seen.set(k, steps + 1);
        next.push(p);
        break;
      }
    }
    frontier = next;
  }
  return -1;
}

const topOf = (grid, x, z) => {
  for (let y = grid.minY + grid.height - 1; y >= grid.minY; y--) {
    const v = cellAt(grid, x, y, z);
    if (v) return { y, v };
  }
  return null;
};

// Top view of the Main rock: share of columns topped by architecture (incl. paving) and by plants, per quadrant.
export function coverage(grid, features) {
  const quadrants = [[0, 0], [0, 0], [0, 0], [0, 0]];
  let arch = 0, green = 0, total = 0;
  for (const [x, z] of features.rocks.main) {
    const top = topOf(grid, x, z);
    total++;
    const q = (x >= 0 ? 1 : 0) + (z >= 0 ? 2 : 0);
    quadrants[q][1]++;
    if (top && architecture.has(top.v)) { arch++; quadrants[q][0]++; }
    if (top && plants.has(top.v)) green++;
  }
  return {
    architecture: arch / total * 100, vegetation: green / total * 100, total,
    quadrants: quadrants.map(([a, t]) => a / t * 100),
  };
}

// Straight prisms ("table legs"): a 2x2 occupied square with its 12 surrounding cells empty, unchanged for >= 8 levels.
export function legs(grid) {
  const runs = new Map();
  let found = 0;
  for (let y = grid.minY + grid.height - 1; y >= grid.minY; y--) {
    const here = new Set();
    for (let z = grid.minZ; z < grid.minZ + grid.depth - 1; z++) for (let x = grid.minX; x < grid.minX + grid.width - 1; x++) {
      if (!cellAt(grid, x, y, z) || !cellAt(grid, x + 1, y, z) || !cellAt(grid, x, y, z + 1) || !cellAt(grid, x + 1, y, z + 1)) continue;
      let empty = true;
      for (let dz = -1; dz <= 2 && empty; dz++) for (let dx = -1; dx <= 2; dx++) {
        if (dx >= 0 && dx <= 1 && dz >= 0 && dz <= 1) continue;
        if (cellAt(grid, x + dx, y, z + dz)) { empty = false; break; }
      }
      if (empty) here.add(`${x},${z}`);
    }
    for (const k of [...runs.keys()]) if (!here.has(k)) runs.delete(k);
    for (const k of here) {
      const n = (runs.get(k) ?? 0) + 1;
      runs.set(k, n);
      if (n === 8) found++;
    }
  }
  return found;
}

export function dripStats(features, rock = 1) {
  const list = features.drips.filter((d) => d.rock === rock);
  const lengths = list.map((d) => d.length);
  const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
  const std = Math.sqrt(lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / lengths.length);
  const tapered = list.filter((d) => d.sections[0] >= 3 * Math.max(...d.sections.slice(-3))).length;
  return { count: list.length, min: Math.min(...lengths), max: Math.max(...lengths), distinct: new Set(lengths).size, std, tapered };
}

// Each lane of each fall: liquid run length from its top, last code, and whether it is fed by water at y >= 0.
export function waterfalls(grid, features) {
  return features.waterfalls.map((fall) => {
    const lanes = fall.lanes.map(([x, z]) => {
      let y = fall.top, length = 0, last = 0;
      while (liquid.has(cellAt(grid, x, y, z))) { last = cellAt(grid, x, y, z); length++; y--; }
      // Flood through liquid from the top of the lane, looking for water standing on a terrace (y >= 0).
      const seen = new Set();
      const stack = [[x, fall.top, z]];
      let fed = false;
      while (stack.length && !fed && seen.size < 20000) {
        const [cx, cy, cz] = stack.pop();
        const k = gridIndex(grid, cx, cy, cz);
        if (k < 0 || seen.has(k) || !liquid.has(cellAt(grid, cx, cy, cz))) continue;
        seen.add(k);
        if (cy >= 0 && cellAt(grid, cx, cy, cz) === m.water && cellAt(grid, cx, cy - 1, cz) && !liquid.has(cellAt(grid, cx, cy - 1, cz))) fed = true;
        for (const [dx, dy, dz] of STEPS6) stack.push([cx + dx, cy + dy, cz + dz]);
      }
      return { length, tail: last === m.mistTail, fed };
    });
    return { length: Math.min(...lanes.map((l) => l.length)), tail: lanes.every((l) => l.tail), fed: lanes.some((l) => l.fed), lanes };
  });
}

export function spires(features) {
  return features.spires.map(({ entry, role }) => ({
    role, ratio: spireRatio(entry.local), tip: Math.max(...entry.cells.map(([, y]) => y)), x: entry.origin.x, z: entry.origin.z,
  }));
}

export function heights(grid) {
  let top = -Infinity, bottom = Infinity;
  for (let i = 0; i < grid.cells.length; i++) {
    if (!grid.cells[i]) continue;
    const y = grid.minY + Math.floor(i / (grid.width * grid.depth));
    top = Math.max(top, y); bottom = Math.min(bottom, y);
  }
  return { top, bottom, height: top - bottom + 1 };
}

// Share of exposed rock cells (a free face on any side) in y in [-10, -1] that are moss.
export function mossBand(grid) {
  let exposed = 0, moss = 0;
  for (let y = -10; y <= -1; y++) for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    const v = cellAt(grid, x, y, z);
    if (!terrain.has(v)) continue;
    if (!STEPS6.some(([dx, dy, dz]) => !cellAt(grid, x + dx, y + dy, z + dz))) continue;
    exposed++;
    if (v === m.moss) moss++;
  }
  return { exposed, moss, pct: moss / exposed * 100 };
}

// Bottom of each Main column: the solid run from the surface down (drips that hang from it included).
export function underside(grid, features) {
  const bottomOf = new Map();
  let lowest = Infinity;
  for (const [x, z] of features.rocks.main) {
    let y = 0;
    while (cellAt(grid, x, y - 1, z) && terrain.has(cellAt(grid, x, y - 1, z))) y--;
    bottomOf.set(`${x},${z}`, y);
  }
  for (let i = 0; i < grid.cells.length; i++) {
    if (!terrain.has(grid.cells[i])) continue;
    lowest = Math.min(lowest, coords(grid, i)[1]);
  }
  const lobes = features.lobes.map((lobe) => {
    const inner = Math.ceil(2 * lobe.sigma);
    let deepest = Infinity, ringMin = Infinity;
    for (const [x, z] of features.rocks.main) {
      const d = Math.hypot(x - lobe.x, z - lobe.z);
      const b = bottomOf.get(`${x},${z}`);
      if (d <= inner) deepest = Math.min(deepest, b);
      else if (d <= inner + 2) ringMin = Math.min(ringMin, b);
    }
    return { x: lobe.x, z: lobe.z, deepest, ringMin, own: deepest < ringMin };
  });
  return { bottom: lowest, lobes };
}

export function pieceIntegrity(grid, features) {
  const same = (want, got) => want === got || (want === m.ashlar && (got === m.mossy || got === m.cracked));
  return features.pieces.map((p) => {
    let kept = 0;
    p.cells.forEach(([x, y, z], i) => { if (same(p.codes[i], cellAt(grid, x, y, z))) kept++; });
    return { name: p.name, kept: kept / p.cells.length };
  });
}

export function arches(features) {
  return features.pieces.filter((p) => p.name === "arch").map((p) => {
    const local = p.fill ? { ...p.local, blocks: p.local.blocks.filter((b) => b.kind !== p.fill) } : p.local;
    return archOpening(local);
  });
}

export function countCodes(grid, code) {
  let n = 0;
  for (const v of grid.cells) if (v === code) n++;
  return n;
}

// Blocks at y = 0 whose column is outside every rock (the gaps and beyond), and outside the Main mask.
export function y0Blocks(grid, features) {
  const main = new Set(features.rocks.main.map(([x, z]) => `${x},${z}`));
  const rocks = new Set([...main, ...features.rocks.satellite.map(([x, z]) => `${x},${z}`),
    ...features.rocks.pinnacle.map(([x, z]) => `${x},${z}`)]);
  let outsideMain = 0, outsideRocks = 0;
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (!cellAt(grid, x, 0, z)) continue;
    if (!main.has(`${x},${z}`)) outsideMain++;
    if (!rocks.has(`${x},${z}`)) outsideRocks++;
  }
  return { outsideMain, outsideRocks };
}

export function summary({ grid, features }) {
  const cover = coverage(grid, features);
  const drips = dripStats(features);
  const h = heights(grid);
  const vines = measureGrid(grid, 0).vines.pct;
  let blocks = 0;
  for (const v of grid.cells) if (v) blocks++;
  return {
    blocks, grid: [grid.width, grid.height, grid.depth], top: h.top, bottom: h.bottom, height: h.height,
    arches: arches(features).length, spires: spires(features).map((s) => `${s.ratio.toFixed(1)}@${s.tip}`).join(","),
    waterfalls: waterfalls(grid, features).map((f) => f.length).join(","),
    drips: `${drips.count} ${drips.min}..${drips.max} sd=${drips.std.toFixed(1)}`, roots: features.roots.length,
    coverage: Number(cover.architecture.toFixed(1)), vegetation: Number(cover.vegetation.toFixed(1)),
    quadrants: cover.quadrants.map((q) => Number(q.toFixed(1))), vines: Number(vines.toFixed(1)),
    windows: countCodes(grid, m.window), copper: countCodes(grid, m.copper), pruned: features.pruned,
  };
}

export { bounds, plants, liquid, terrain };
