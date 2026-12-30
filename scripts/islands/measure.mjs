// F8: mediciones puras de las islas de rol sobre `{ grid, features }`. Genéricas (planta, flotación, goteos, rutas,
// ventanas, piezas, alto) y por rol (estudio, radar, taller, banco, puesto, archivo, refugio, plaza). Las usan test-roles.mjs y el resumen del horneado.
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

const keptOf = (grid, entry) => {
  let kept = 0;
  entry.cells.forEach(([x, y, z], i) => { if (cellAt(grid, x, y, z) === entry.codes[i]) kept++; });
  return kept / entry.cells.length;
};

// ---------- taller ----------
export function taller(grid, features) {
  const houses = features.houses.map((h) => {
    // Faces with a timberFrame that kept >= 90 % of its cells, a gableRoof that kept >= 90 %, the ridge from the roof.
    const faces = new Set(h.frames.filter((f) => keptOf(grid, f) >= 0.9 && f.name === "timberFrame")
      .map((f) => `${f.origin.x},${f.origin.z}`)).size;
    const roofed = h.roof.name === "gableRoof" && keptOf(grid, h.roof) >= 0.9;
    const ridge = Math.max(...h.roof.cells.map(([, y]) => y));
    // Chimney: brick cells of its stack; tip = highest brick.
    const bricks = h.chimney.cells.filter(([x, y, z]) => cellAt(grid, x, y, z) === m.brick);
    const tip = Math.max(...bricks.map(([, y]) => y));
    return { name: h.name, faces, roofed, ridge, chimney: { bricks: bricks.length, tip, over: tip - ridge } };
  });
  // Streets: from the first door front, walk at y = 1 over the paving (cobble with a few mossy cells).
  const paving = new Set([m.cobble, m.mossy]);
  const fronts = features.doorFronts;
  const stand = (x, z) => paving.has(cellAt(grid, x, 0, z)) && !cellAt(grid, x, 1, z) && !cellAt(grid, x, 2, z);
  const seen = new Set();
  const stack = [[fronts[0][0], fronts[0][2]]];
  let cobble = 0;
  while (stack.length) {
    const [x, z] = stack.pop();
    const k = `${x},${z}`;
    if (seen.has(k) || !stand(x, z)) continue;
    seen.add(k);
    if (cellAt(grid, x, 0, z) === m.cobble) cobble++;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) stack.push([x + dx, z + dz]);
  }
  const reached = fronts.filter(([x, , z]) => seen.has(`${x},${z}`)).length;
  const walks = fronts.slice(1).map((f) => walkPath(grid, fronts[0], f));
  // Forge: window and lantern cells inside its walls' box (one cell of margin).
  const F = features.forge;
  let lit = 0;
  for (let y = 0; y <= F.top; y++) for (let z = F.z0 - 1; z <= F.z1 + 1; z++) for (let x = F.x0 - 1; x <= F.x1 + 1; x++) {
    const v = cellAt(grid, x, y, z);
    if (v === m.window || v === m.lantern) lit++;
  }
  return {
    houses, tiles: countCodes(grid, m.tile),
    streets: { fronts: fronts.length, reached, cells: seen.size, cobble: cobble / Math.max(1, seen.size) * 100, walks },
    forge: { lit },
  };
}

// ---------- banco ----------
export function banco(grid, features) {
  const counts = topCodes(grid, features);
  const flowers = (counts.get(m.flowers) ?? 0) / features.rock.length * 100;
  const W = features.windmill;
  // Tower: highest tower cell over y = 0 inside its plan.
  let tower = -Infinity;
  for (let y = 0; y < grid.minY + grid.height; y++) for (let z = W.z - W.half; z <= W.z + W.half; z++) for (let x = W.x - W.half; x <= W.x + W.half; x++) {
    if (architecture.has(cellAt(grid, x, y, z))) tower = Math.max(tower, y);
  }
  // Blades: the arms recorded by the compositor, measured on the grid: reach from the hub along the arm, sail cells,
  // all in the plane z = hub z, 6-connected with the tower through the spars, hub and axle.
  const [hx, hy, hz] = W.hub;
  const arms = W.arms.map((a) => {
    const sails = a.sails.filter(([x, y, z]) => cellAt(grid, x, y, z) === m.sail);
    const spar = a.spar.filter(([x, y, z]) => cellAt(grid, x, y, z) === m.oak);
    const reach = Math.max(0, ...[...sails, ...spar].map(([x, y]) => Math.abs(x - hx) + Math.abs(y - hy)));
    const planar = [...sails, ...spar].every(([, , z]) => z === hz);
    return { dir: a.dir, reach, sails: sails.length, planar };
  });
  const dirs = new Set(arms.map((a) => a.dir.join(",")));
  const cross = ["0,1", "0,-1", "1,0", "-1,0"].every((d) => dirs.has(d));
  // 6-connectivity from a sail cell to the tower over sail, oak, wire and tower cells.
  const ok = new Set([m.sail, m.oak, m.plaster, m.cobble, m.smoothstone, m.chiseled, m.roof, m.window, m.timber]);
  const start = W.arms[0].sails[W.arms[0].sails.length - 1];
  const seen = new Set();
  const stack = [start];
  let touches = false;
  while (stack.length && !touches) {
    const [x, y, z] = stack.pop();
    const k = gridIndex(grid, x, y, z);
    if (k < 0 || seen.has(k) || !ok.has(cellAt(grid, x, y, z))) continue;
    seen.add(k);
    if (Math.abs(x - W.x) <= W.half && Math.abs(z - W.z) <= W.half && y <= W.top && y >= 1 && cellAt(grid, x, y, z) !== m.oak && cellAt(grid, x, y, z) !== m.sail) touches = true;
    for (const [dx, dy, dz] of STEPS6) stack.push([x + dx, y + dy, z + dz]);
  }
  // Field: wheat cells, and rows: lines of wheat along x separated by a furrow (no wheat) on both sides.
  const wheat = countCodes(grid, m.wheat);
  const Fd = features.field;
  let rows = 0;
  for (let z = Fd.z0; z <= Fd.z1; z++) {
    let n = 0;
    for (let x = Fd.x0; x <= Fd.x1; x++) if (cellAt(grid, x, Fd.y, z) === m.wheat) n++;
    const furrow = (zz) => { for (let x = Fd.x0; x <= Fd.x1; x++) if (cellAt(grid, x, Fd.y, zz) === m.wheat) return false; return true; };
    if (n >= 6 && furrow(z - 1) && furrow(z + 1)) rows++;
  }
  // Bales: 2×2×2 blocks of hay.
  const bales = features.bales.filter(([x, y, z]) => {
    for (let dy = 0; dy < 2; dy++) for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) if (cellAt(grid, x + dx, y + dy, z + dz) !== m.hay) return false;
    return true;
  }).length;
  return {
    flowers: { pct: flowers }, windmill: { tower, top: W.top },
    blades: { arms, cross, sails: arms.reduce((n, a) => n + a.sails, 0), connected: touches },
    field: { wheat, rows }, bales: { count: bales },
  };
}

// ---------- archivo ----------
const STONE = new Set([m.ashlar, m.smoothstone, m.chiseled, m.cobble, m.cracked, m.mossy, m.shalework]);
export function archivo(grid, features) {
  const C = features.ringCentre;
  const ring = features.pieces.filter((p) => p.name === "arch");
  const openings = arches(features);
  const distances = ring.map((p) => Math.hypot(p.origin.x - C.x, p.origin.z - C.z));
  const radius = distances.reduce((a, d) => a + d, 0) / Math.max(1, distances.length);
  // Columns: contiguous stone on the axis from the base up (capped at the healthy height of the kit column).
  const columns = features.columns.map((c) => {
    let h = 0;
    for (let y = c.base; y < grid.minY + grid.height; y++) {
      if (!STONE.has(cellAt(grid, c.x, y, c.z))) break;
      h++;
      if (h >= features.columnHeight) break;
    }
    return { ...c, measured: h };
  });
  const healthy = Math.max(0, ...columns.filter((c) => c.healthy).map((c) => c.measured));
  const cut = columns.filter((c) => !c.healthy && c.measured < 0.7 * healthy).length;
  // Fallen: stone cells on the floor, still in place, resting on something.
  const fallen = features.fallen.filter(([x, y, z]) => STONE.has(cellAt(grid, x, y, z)) && cellAt(grid, x, y - 1, z)).length;
  // Weathering over the architecture stone above the floor.
  let stone = 0, worn = 0;
  for (let y = 1; y < grid.minY + grid.height; y++) for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    const v = cellAt(grid, x, y, z);
    if (!STONE.has(v)) continue;
    stone++;
    if (v === m.mossy || v === m.cracked) worn++;
  }
  // Vines: border columns with a vine (or hanging leaves) in an outside neighbour at or below the top.
  const rock = new Set(features.rock.map(([x, z]) => `${x},${z}`));
  let hung = 0;
  for (const [x, z] of features.border) {
    let found = false;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (rock.has(`${x + dx},${z + dz}`)) continue;
      for (let y = 1; y >= -20 && !found; y--) if (cellAt(grid, x + dx, y, z + dz) === m.vine) found = true;
    }
    if (found) hung++;
  }
  return {
    arches: { count: openings.filter((o) => o >= 5).length, openings },
    ring: { radius, spread: Math.max(0, ...distances.map((d) => Math.abs(d - radius))), count: distances.length },
    books: countCodes(grid, m.books),
    ruin: { healthy, cut, columns: columns.map((c) => c.measured), fallen },
    weathering: { pct: worn / Math.max(1, stone) * 100, stone },
    vines: { pct: hung / features.border.length * 100 },
  };
}

// ---------- refugio (ADR 0057) ----------
const RED = new Set([m.brick, m.tile, m.flowers]);
const ROCK = new Set([m.earth, m.shale, m.slate, m.limestone]);
/** Towards the camera of the overview, per block travelled on the ground. */
const SIGHT = { x: 0.615, y: 0.528, z: 0.788 };
const HANGERS = new Set([m.vine, m.hedge, m.moss]);
export function refugio(grid, features) {
  const top = heights(grid).top;
  // The cherries: how much blossom each has, the trunk seen level by level, and whether the giant one is the highest point.
  const giant = features.trees.find((t) => t.giant), small = features.trees.filter((t) => t.kind === "cherry" && !t.giant);
  let trunk = 0;
  for (let y = giant.y; y < giant.y + 9; y++) {
    let wood = 0;
    for (let z = giant.z - 5; z <= giant.z + 5; z++) for (let x = giant.x - 5; x <= giant.x + 5; x++) {
      if ([m.log, m.timber].includes(cellAt(grid, x, y, z))) wood++;
    }
    if (wood >= 12) trunk++;
  }
  let peak = 0;
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (cellAt(grid, x, top, z) === m.blossom && Math.hypot(x - giant.x, z - giant.z) < 24) peak++;
  }
  const next = Math.max(...small.map((t) => t.y + t.height), ...features.houses.map((h) => h.chimney.tip));
  // The houses: how much of each roof a crown hides in the overview, and that its door opens onto free ground.
  const houses = features.houses.map((h) => {
    let roof = 0, covered = 0, windows = 0, stone = 0;
    for (let z = h.z - h.d2 - 3; z <= h.z + h.d2 + 3; z++) for (let x = h.x - h.w2 - 3; x <= h.x + h.w2 + 3; x++) {
      let y = h.ridge;
      while (y >= h.eave && cellAt(grid, x, y, z) !== h.roof) y--;
      if (y >= h.eave) {
        roof++;
        for (let d = 1.5; d < 70; d += 0.5) {
          if (cellAt(grid, Math.round(x + d * SIGHT.x), Math.round(y + 0.5 + d * SIGHT.y), Math.round(z + d * SIGHT.z)) === m.blossom) { covered++; break; }
        }
      }
      for (let yy = h.y; yy < h.ridge; yy++) if (cellAt(grid, x, yy, z) === m.window) windows++;
      if ([m.cobble, m.mossy, m.shalework].includes(cellAt(grid, x, h.y - 1, z))) stone++;
    }
    const [dx, dy, dz] = h.door;
    const door = !!cellAt(grid, dx, dy - 1, dz) && [0, 1, 2].every((k) => !cellAt(grid, dx, dy + k, dz));
    return { roof, covered: covered / roof * 100, windows, stone, door, chimney: h.chimney.tip - h.ridge };
  });
  const lanterns = features.hanging.filter(([x, y, z]) => cellAt(grid, x, y, z) === m.lantern && cellAt(grid, x, y + 1, z) && !cellAt(grid, x, y - 1, z)).length;
  const F = features.fountain;
  let water = 0, high = 0;
  for (let y = F.y; y < F.y + 7; y++) for (let z = F.z - 4; z <= F.z + 4; z++) for (let x = F.x - 4; x <= F.x + 4; x++) {
    if (Math.hypot(x - F.x, z - F.z) > 4 || ![m.water, m.foam].includes(cellAt(grid, x, y, z))) continue;
    water++;
    if (y >= F.y + 3) high++;
  }
  const falls = features.falls.map(({ x, z }) => {
    let y = -1, length = 0, foam = 0, last = 0;
    while (liquid.has(cellAt(grid, x, y, z))) { last = cellAt(grid, x, y, z); if (last === m.foam) foam++; length++; y--; }
    return { length, foam, tail: last === m.mistTail };
  });
  let petals = 0, red = 0;
  for (const [x, z] of features.rock) for (let y = 0; y <= 6; y++) {
    if (cellAt(grid, x, y, z) === m.blossom && !cellAt(grid, x, y + 1, z) && ROCK.has(cellAt(grid, x, y - 1, z))) petals++;
  }
  for (const v of grid.cells) if (RED.has(v)) red++;
  // The skirt: what shows from the four sides between the grass and 14 under it, rock or hanging plants.
  let rock = 0, hang = 0;
  for (let y = -14; y < 0; y++) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const across = dx ? grid.depth : grid.width;
    for (let i = 0; i < across; i++) {
      let x = dx ? (dx > 0 ? grid.minX + grid.width - 1 : grid.minX) : grid.minX + i;
      let z = dz ? (dz > 0 ? grid.minZ + grid.depth - 1 : grid.minZ) : grid.minZ + i;
      while (x >= grid.minX && x < grid.minX + grid.width && z >= grid.minZ && z < grid.minZ + grid.depth && !cellAt(grid, x, y, z)) { x -= dx; z -= dz; }
      const v = cellAt(grid, x, y, z);
      if (ROCK.has(v)) rock++;
      else if (HANGERS.has(v)) hang++;
    }
  }
  return { giant: { height: top - giant.y + 1, blossom: giant.blossom, others: small.map((t) => t.blossom), trunk, peak, over: top - next }, houses,
    garden: { crops: features.garden.crops, fence: features.fences.reduce((n, v) => n + v, 0) }, fountain: { water, high }, falls,
    lanterns, petals, red, skirt: { rock: rock / (rock + hang) * 100, hang: hang / (rock + hang) * 100 }, flat: flatGround(grid, features) };
}

/**
 * AC19: the share of the rock columns that are plain ground (grass, moss, earth or fallen petals) with nothing within 3
 * cells: no plant, building, water, paving, step nor edge.
 */
export function flatGround(grid, features, reach = 3) {
  const plain = new Set([m.grass, m.moss, m.earth, m.blossom, m.snow]);
  const at = new Map(features.rock.map(([x, z]) => [`${x},${z}`, topOf(grid, x, z)]));
  let flat = 0;
  for (const [x, z] of features.rock) {
    const own = at.get(`${x},${z}`);
    let empty = plain.has(own.v);
    for (let dz = -reach; dz <= reach && empty; dz++) for (let dx = -reach; dx <= reach && empty; dx++) {
      if (Math.hypot(dx, dz) > reach) continue;
      const near = at.get(`${x + dx},${z + dz}`);
      if (!near || near.y !== own.y || !plain.has(near.v)) empty = false;
    }
    if (empty) flat++;
  }
  return { pct: flat / features.rock.length * 100 };
}

// ---------- plaza ----------
export function plaza(grid, features) {
  const G = features.fountain;
  // Fountain: water within 4 of the centre, and how much of it stands at y >= 3 (the upper tier and the jet).
  let water = 0, high = 0;
  for (let y = 0; y < grid.minY + grid.height; y++) for (let z = G.z - 4; z <= G.z + 4; z++) for (let x = G.x - 4; x <= G.x + 4; x++) {
    if (Math.hypot(x - G.x, z - G.z) <= 4 && cellAt(grid, x, y, z) === m.water) { water++; if (y >= 3) high++; }
  }
  // Lanterns: lantern cells, and those whose 2×2 footprint stands on a full 2×2 of slatework one cell below.
  let lanterns = 0, onPillar = 0;
  for (let y = 1; y < grid.minY + grid.height; y++) for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (cellAt(grid, x, y, z) !== m.lantern) continue;
    lanterns++;
    const full = [[0, 0], [1, 0], [0, 1], [1, 1]].some(([ox, oz]) => [[0, 0], [1, 0], [0, 1], [1, 1]]
      .every(([dx, dz]) => cellAt(grid, x - ox + dx, y - 1, z - oz + dz) === m.slatework));
    if (full) onPillar++;
  }
  return {
    fountain: { water, high }, lanterns: { count: lanterns, onPillar }, waterfall: waterfalls(grid, features),
    hedges: countCodes(grid, m.hedge), cherries: countCodes(grid, m.cherry), flowers: countCodes(grid, m.flowers),
  };
}

// ---------- puesto ----------
export function puesto(grid, features) {
  const crown = new Set([m.pine, m.leaves, m.cherry]);
  const trees = features.trees.filter((t) => {
    const trunk = cellAt(grid, t.x, t.y, t.z) === m.trunk || cellAt(grid, t.x, t.y, t.z) === m.log;
    let top = 0;
    for (let y = t.y; y < t.y + t.height + 2; y++) for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) if (crown.has(cellAt(grid, t.x + dx, y, t.z + dz))) top++;
    return trunk && top > 0;
  });
  const conifers = trees.filter((t) => t.kind === "conifer").length;
  let covered = 0;
  for (const [x, z] of features.rock) {
    const top = topOf(grid, x, z);
    if (top && crown.has(top.v) && top.y >= 2) covered++;
  }
  const T = features.watchtower;
  const tallest = Math.max(...trees.map((t) => t.y + t.height - 1));
  let wood = 0, tip = -Infinity;
  for (let y = 0; y < grid.minY + grid.height; y++) for (let z = T.z - T.half - 1; z <= T.z + T.half + 1; z++) for (let x = T.x - T.half - 1; x <= T.x + T.half + 1; x++) {
    const v = cellAt(grid, x, y, z);
    if (!v || !architecture.has(v) && v !== m.lantern) continue;
    if (v === m.log || v === m.oak) wood++;
    tip = Math.max(tip, y);
  }
  // Platform: the largest square of oak at the platform level, and a roof over it.
  let platform = 0;
  for (let n = 9; n >= 1 && !platform; n--) {
    for (let z0 = T.z - 4; z0 + n - 1 <= T.z + 4 && !platform; z0++) for (let x0 = T.x - 4; x0 + n - 1 <= T.x + 4 && !platform; x0++) {
      let full = true;
      for (let z = z0; z < z0 + n && full; z++) for (let x = x0; x < x0 + n; x++) if (cellAt(grid, x, T.platform, z) !== m.oak) { full = false; break; }
      if (full) platform = n;
    }
  }
  let roofed = false;
  for (let y = T.platform + 2; y <= tip; y++) if (architecture.has(cellAt(grid, T.x, y, T.z)) && cellAt(grid, T.x, y, T.z) !== m.window) roofed = true;
  return {
    trees: { count: trees.length, conifers, pct: conifers / Math.max(1, trees.length) * 100 },
    canopy: { pct: covered / features.rock.length * 100 },
    watchtower: { height: tip, wood, platform, roofed, tallest, ratio: tip / tallest },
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
  if (role === "taller") {
    const t = taller(grid, features);
    return { ...base, houses: t.houses.length, chimneys: t.houses.map((h) => h.chimney.over).join(","), tiles: t.tiles,
      streets: `${t.streets.reached}/${t.streets.fronts}`, forge: t.forge.lit };
  }
  if (role === "banco") {
    const k = banco(grid, features);
    return { ...base, flowers: Number(k.flowers.pct.toFixed(1)), windmill: k.windmill.tower, sails: k.blades.sails,
      reach: k.blades.arms.map((a) => a.reach).join(","), wheat: k.field.wheat, bales: k.bales.count };
  }
  if (role === "puesto") {
    const p = puesto(grid, features);
    return { ...base, trees: `${p.trees.count}/${p.trees.conifers}`, canopy: Number(p.canopy.pct.toFixed(1)),
      watchtower: `${p.watchtower.height}/${p.watchtower.tallest}` };
  }
  if (role === "archivo") {
    const a = archivo(grid, features);
    return { ...base, arches: a.arches.count, ring: `${a.ring.radius.toFixed(1)}±${a.ring.spread.toFixed(1)}`, books: a.books,
      ruin: `${a.ruin.cut}/${a.ruin.healthy} ${a.ruin.fallen}`, weathering: Number(a.weathering.pct.toFixed(1)), vines: Number(a.vines.pct.toFixed(1)) };
  }
  if (role === "refugio") {
    const r = refugio(grid, features);
    return { ...base, giant: `${r.giant.height}/${r.giant.blossom}/${r.giant.others.join("+")}`, houses: r.houses.length, crops: r.garden.crops,
      fence: r.garden.fence, fountain: r.fountain.water, falls: r.falls.map((f) => f.length).join(","), hanging: r.lanterns, petals: r.petals,
      skirt: `${r.skirt.rock.toFixed(0)}/${r.skirt.hang.toFixed(0)}`, flat: Number(r.flat.pct.toFixed(1)) };
  }
  if (role === "plaza") {
    const p = plaza(grid, features);
    return { ...base, fountain: `${p.fountain.water}/${p.fountain.high}`, lanterns: `${p.lanterns.count}/${p.lanterns.onPillar}`,
      waterfall: p.waterfall.map((f) => f.length).join(","), hedges: p.hedges };
  }
  return base;
}
