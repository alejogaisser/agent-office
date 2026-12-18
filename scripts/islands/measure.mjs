// F8: mediciones puras de las islas de rol sobre `{ grid, features }`. Genéricas (planta, flotación, goteos, rutas,
// ventanas, piezas, alto) y por rol (estudio, radar). Las usan test-roles.mjs y el resumen del horneado.
import { spireRatio } from "../../ui/src/scene/kit/kit.mjs";
import { architecture, cellAt, gridIndex, material as m } from "../../ui/src/scene/baked/grid.mjs";
import {
  arches, components, countCodes, dripStats, heights, legs, liquid, pieceIntegrity, plants, terrain, walkPath, waterfalls,
} from "../citadel/measure.mjs";

export { components, walkPath, legs, heights, pieceIntegrity, arches, countCodes, dripStats, waterfalls, plants, liquid };

const STEPS6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const topOf = (grid, x, z) => {
  for (let y = grid.minY + grid.height - 1; y >= grid.minY; y--) {
    const v = cellAt(grid, x, y, z);
    if (v) return { y, v };
  }
  return null;
};

// Plant of the grid and share of it covered by rock columns.
export function native(grid, features) {
  return { width: grid.width, depth: grid.depth, rock: features.rock.length, pct: features.rock.length / (grid.width * grid.depth) * 100 };
}

// Routes start from the blocks at y = 0: share of rock columns whose cell at y = 0 is a floor (solid, not liquid, with
// no terrain over it), and the gap from the last such block to the rock edge along the 4 axes from the centre.
export function terrace(grid, features) {
  const rock = new Set(features.rock.map(([x, z]) => `${x},${z}`));
  const floor = (x, z) => {
    const v = cellAt(grid, x, 0, z);
    return v && !liquid.has(v) && !terrain.has(cellAt(grid, x, 1, z)) && cellAt(grid, x, 1, z) !== m.snow && cellAt(grid, x, 1, z) !== m.ice;
  };
  let count = 0;
  for (const [x, z] of features.rock) if (floor(x, z)) count++;
  const gaps = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => {
    let edge = 0, last = -1;
    for (let s = 0; s < 80; s++) {
      const x = dx * s, z = dz * s;
      if (rock.has(`${x},${z}`)) edge = s;
      if (cellAt(grid, x, 0, z)) last = s;
    }
    return last < 0 ? Infinity : Math.max(0, edge - last);
  });
  return { pct: count / features.rock.length * 100, gaps };
}

// Top view: share of rock columns whose highest block is a plant (grass, moss, leaves, pine, cherry).
export function vegetationCover(grid, features) {
  let green = 0;
  for (const [x, z] of features.rock) {
    const top = topOf(grid, x, z);
    if (top && plants.has(top.v)) green++;
  }
  return green / features.rock.length * 100;
}

// Histogram of the top view (by VoxelKind code) over the whole plant.
export function topCodes(grid, features) {
  const counts = new Map();
  for (const [x, z] of features.rock) {
    const top = topOf(grid, x, z);
    if (top) counts.set(top.v, (counts.get(top.v) ?? 0) + 1);
  }
  return counts;
}

// ---------- estudio ----------
export function estudio(grid, features) {
  const h = heights(grid);
  const sp = features.spire;
  const ratio = spireRatio(sp.local);
  const tip = Math.max(...sp.cells.map(([, y]) => y));
  const T = features.tower;
  // Tower plan at mid height: occupied cells inside a 9×9 window around its axis.
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const mid = Math.floor(T.roof / 2);
  for (let z = T.z - 6; z <= T.z + 6; z++) for (let x = T.x - 6; x <= T.x + 6; x++) {
    const v = cellAt(grid, x, mid, z);
    if (!v || !architecture.has(v)) continue;
    // Only the tower shell: cells within the tower box (the wing starts beside it).
    if (Math.abs(x - T.x) > T.half || Math.abs(z - T.z) > T.half) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const next = Math.max(...features.buildings.map((b) => b.top));
  const openings = arches(features);
  const falls = waterfalls(grid, features);
  return {
    spire: { ratio, tip, top: h.top, highest: tip === h.top },
    tower: { plan: [maxX - minX + 1, maxZ - minZ + 1], roof: T.roof, roofed: !!cellAt(grid, T.x, T.roof, T.z) },
    silhouette: { tower: tip, next, ratio: tip / next },
    arches: { count: openings.filter((o) => o >= 5).length, openings },
    waterfall: falls.map((f) => ({ length: f.length, tail: f.tail })),
    vegetation: vegetationCover(grid, features),
  };
}

// ---------- radar ----------
export function radar(grid, features) {
  const counts = topCodes(grid, features);
  const white = (counts.get(m.snow) ?? 0) + (counts.get(m.ice) ?? 0);
  // Peak: highest rock (terrain, snow or ice) column top and its distance from the centre.
  let peak = -Infinity, px = 0, pz = 0;
  const rocky = new Set([...terrain, m.snow, m.ice]);
  for (const [x, z] of features.rock) {
    for (let y = grid.minY + grid.height - 1; y >= 0; y--) {
      const v = cellAt(grid, x, y, z);
      if (!rocky.has(v)) continue;
      // Rock only counts when the cells under it down to y = 0 are rock too (not a crown of snow on a tree).
      let solid = true;
      for (let k = y - 1; k >= 0; k--) if (!rocky.has(cellAt(grid, x, k, z)) && cellAt(grid, x, k, z) !== m.slatework && cellAt(grid, x, k, z) !== m.chiseled) { solid = false; break; }
      if (!solid) continue;
      if (y > peak) { peak = y; px = x; pz = z; }
      break;
    }
  }
  const M = features.mast;
  let mastCells = 0, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let y = M.base; y <= M.top; y++) for (let z = M.z - 3; z <= M.z + 3; z++) for (let x = M.x - 3; x <= M.x + 3; x++) {
    const v = cellAt(grid, x, y, z);
    if (v !== m.wire && v !== m.slatework) continue;
    if (y === M.base + 8) continue; // the collar
    if (Math.abs(x - M.x) > 1 || Math.abs(z - M.z) > 1) continue;
    mastCells++;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const supported = !!cellAt(grid, M.x, M.base - 1, M.z) && !!cellAt(grid, M.x - 1, M.base - 1, M.z - 1);
  // Dish: wire cells within 4 of the mast tip, outside the mast column, 6-connected to it through wire.
  const tip = [M.x, M.top, M.z];
  const seen = new Set();
  const stack = [tip];
  let near = 0;
  while (stack.length) {
    const [x, y, z] = stack.pop();
    const k = gridIndex(grid, x, y, z);
    if (k < 0 || seen.has(k)) continue;
    const v = cellAt(grid, x, y, z);
    if (v !== m.wire && v !== m.slatework && v !== m.plaster && v !== m.gold && v !== m.lantern) continue;
    if (Math.hypot(x - tip[0], y - tip[1], z - tip[2]) > 6) continue;
    seen.add(k);
    for (const [dx, dy, dz] of STEPS6) stack.push([x + dx, y + dy, z + dz]);
  }
  for (const [x, y, z] of features.dish.cells) {
    if (cellAt(grid, x, y, z) !== m.wire || !seen.has(gridIndex(grid, x, y, z))) continue;
    if (Math.hypot(x - tip[0], y - tip[1], z - tip[2]) <= 4) near++;
  }
  const pines = features.trees.filter((t) => t.kind === "conifer").map((t) => {
    let snow = 0;
    for (let y = t.y; y < t.y + t.height + 1; y++) for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
      if (cellAt(grid, t.x + dx, y, t.z + dz) === m.snow) snow++;
    }
    return snow;
  });
  return {
    snow: { pct: white / features.rock.length * 100 },
    peak: { height: peak, distance: Math.hypot(px, pz), x: px, z: pz },
    mast: { plan: [maxX - minX + 1, maxZ - minZ + 1], height: M.top - M.base + 1, base: M.base, supported, cells: mastCells, peak },
    dish: { near, cells: features.dish.cells.length },
    pines: { count: pines.length, snowy: pines.filter((n) => n >= 1).length },
  };
}

// Line for the bake: generic numbers plus the role's own.
export function roleSummary(role, { grid, features }) {
  const h = heights(grid);
  const d = dripStats(features);
  let blocks = 0;
  for (const v of grid.cells) if (v) blocks++;
  const base = {
    blocks, grid: [grid.width, grid.height, grid.depth], top: h.top, bottom: h.bottom, height: h.height,
    rock: Number(native(grid, features).pct.toFixed(1)), drips: `${d.count} ${d.min}..${d.max}`, windows: countCodes(grid, m.window),
    vegetation: Number(vegetationCover(grid, features).toFixed(1)), terrace: Number(terrace(grid, features).pct.toFixed(1)),
    pruned: features.pruned,
  };
  if (role === "estudio") {
    const e = estudio(grid, features);
    return { ...base, spire: `${e.spire.ratio.toFixed(1)}@${e.spire.tip}`, arches: e.arches.count,
      waterfalls: e.waterfall.map((f) => f.length).join(",") };
  }
  if (role === "radar") {
    const r = radar(grid, features);
    return { ...base, snow: Number(r.snow.pct.toFixed(1)), peak: r.peak.height, mast: r.mast.height, dish: r.dish.near, pines: r.pines.snowy };
  }
  return base;
}
