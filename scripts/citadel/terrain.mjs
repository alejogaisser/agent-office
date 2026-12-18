// F7: rocas de Main a tamaño nativo (sin escalar): la roca grande, la roca satélite y el peñón, con su panza,
// goteos que se afinan, raíces, musgo y lianas. Puro y determinista: todo sale de `hash`/`noise` con la semilla.
import { cellAt, gridIndex, material as m, neighbors } from "../../ui/src/scene/baked/grid.mjs";

export const GRID = Object.freeze({ minX: -48, width: 96, minZ: -40, depth: 80, minY: -64, maxY: 96 });
export const SATELLITE = Object.freeze({ x: -40, z: 31, radius: 8, bite: 14, top: -5 });
export const PINNACLE = Object.freeze({ x: 41, z: -33, radius: 5, bite: 13, top: -2 });
export const MAIN_TOP = 0;
// Columns of the masks.
export const ROCK = Object.freeze({ none: 0, main: 1, satellite: 2, pinnacle: 3 });

// Same hash and value noise as `generate()` in bake-islands.mjs (copied so the other grids keep their bytes).
export function makeNoise(seed) {
  function hash(x, z, salt) {
    let value = seed ^ Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1) ^ Math.imul(salt, 0x9e3779b1);
    value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
    value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
    return ((value ^ (value >>> 16)) >>> 0) / 0x100000000;
  }
  function noise(x, z, scale, salt) {
    const u = x / scale, v = z / scale;
    const ix = Math.floor(u), iz = Math.floor(v);
    const blend = (t) => t * t * (3 - 2 * t);
    const mix = (a, b, t) => a + (b - a) * t;
    const dx = blend(u - ix), dz = blend(v - iz);
    return mix(mix(hash(ix, iz, salt), hash(ix + 1, iz, salt), dx),
      mix(hash(ix, iz + 1, salt), hash(ix + 1, iz + 1, salt), dx), dz);
  }
  return { hash, noise };
}

// Round disc: x² + z² <= r² + r/2 (1, 5, 13, 29...), centred on 0.
export function disc(r) {
  const out = [];
  for (let z = -r; z <= r; z++) for (let x = -r; x <= r; x++) if (x * x + z * z <= r * r + r / 2) out.push([x, z]);
  return out;
}

export const terrainCodes = new Set([m.slate, m.shale, m.earth, m.grass, m.moss, m.limestone]);

export function mainTerrain(seed) {
  const { hash, noise } = makeNoise(seed);
  const { minX, width, minZ, depth, minY, maxY } = GRID;
  const height = maxY - minY + 1;
  const grid = { seed, width, height, depth, minX, minY, minZ, cells: new Uint8Array(width * height * depth) };
  const col = (x, z) => (z - minZ) * width + (x - minX);
  const inGrid = (x, z) => x >= minX && x < minX + width && z >= minZ && z < minZ + depth;
  const put = (x, y, z, value) => {
    const index = gridIndex(grid, x, y, z);
    if (index < 0) throw new Error(`citadel: vóxel fuera de la grilla en ${x},${y},${z}`);
    grid.cells[index] = value;
  };
  const putInAir = (x, y, z, value) => {
    if (gridIndex(grid, x, y, z) >= 0 && !cellAt(grid, x, y, z)) { put(x, y, z, value); return true; }
    return false;
  };

  // --- masks ---
  const rock = new Uint8Array(width * depth);
  const coastSpin = hash(0, 0, 1) * 2 * Math.PI;
  for (let z = minZ; z < minZ + depth; z++) for (let x = minX; x < minX + width; x++) {
    const angle = Math.atan2(z, x);
    const coast = 1 + 0.06 * (2 * noise(x, z, 7, 2) - 1) + 0.025 * Math.sin(angle * 3 + coastSpin);
    const shape = (Math.abs(x / 46) ** 2.6 + Math.abs(z / 39) ** 2.6) ** (1 / 2.6) / coast;
    const toS = Math.hypot(x - SATELLITE.x, z - SATELLITE.z), toP = Math.hypot(x - PINNACLE.x, z - PINNACLE.z);
    const edge = x === minX || x === minX + width - 1 || z === minZ || z === minZ + depth - 1;
    if (!edge && shape <= 1 && toS >= SATELLITE.bite && toP >= PINNACLE.bite) rock[col(x, z)] = ROCK.main;
    else if (!edge && toS <= SATELLITE.radius * (1 + 0.16 * (noise(x, z, 3, 3) - 0.5))) rock[col(x, z)] = ROCK.satellite;
    else if (!edge && toP <= PINNACLE.radius * (1 + 0.16 * (noise(x, z, 3, 4) - 0.5))) rock[col(x, z)] = ROCK.pinnacle;
  }
  const rockAt = (x, z) => (inGrid(x, z) ? rock[col(x, z)] : ROCK.none);

  // Distance from each Main column to the nearest column outside Main (Euclidean, over the outer ring).
  const outside = [];
  for (let z = minZ; z < minZ + depth; z++) for (let x = minX; x < minX + width; x++) {
    if (rockAt(x, z) !== ROCK.main && neighbors.some(([dx, dz]) => rockAt(x + dx, z + dz) === ROCK.main)) outside.push([x, z]);
  }
  const edgeDistance = new Float32Array(width * depth);
  for (let z = minZ; z < minZ + depth; z++) for (let x = minX; x < minX + width; x++) {
    if (rockAt(x, z) !== ROCK.main) continue;
    let best = Infinity;
    for (const [ox, oz] of outside) best = Math.min(best, (x - ox) ** 2 + (z - oz) ** 2);
    edgeDistance[col(x, z)] = Math.sqrt(best);
  }
  const distanceAt = (x, z) => (rockAt(x, z) === ROCK.main ? edgeDistance[col(x, z)] : 0);
  // The outer ring of Main is a ledge one block down, so the vines start below y = 0 (routes use the y = 0 blocks).
  const isRim = (x, z) => rockAt(x, z) === ROCK.main && distanceAt(x, z) < 1.5;

  // --- lobes of the underside ---
  const lobes = [];
  const lobeSeeds = [[0.25, 0.6], [0.12, 2.3], [0.42, 3.9], [0.38, 5.2]];
  lobeSeeds.forEach(([radial, angle], i) => {
    const a = angle + (hash(i, 0, 31) - 0.5) * 0.7;
    const r = radial + hash(i, 1, 31) * 0.12;
    const x = Math.round(Math.cos(a) * r * 44), z = Math.round(Math.sin(a) * r * 37);
    lobes.push({ x, z, amplitude: 17 + Math.round(hash(i, 2, 31) * 7), sigma: 4 + hash(i, 3, 31) * 1.2 });
  });

  // --- strata ---
  const strata = (x, y, z, top) => {
    if (y >= top - 2) return m.earth;
    const layer = Math.floor(-y + x * 0.12 + noise(x, z, 7, 6) * 3 + 10) % 10;
    return [m.earth, m.earth, m.shale, m.earth, m.slate, m.shale, m.earth, m.limestone, m.shale, m.earth][layer];
  };

  // --- columns ---
  const columns = [];
  for (let z = minZ; z < minZ + depth; z++) for (let x = minX; x < minX + width; x++) {
    const kind = rockAt(x, z);
    if (!kind) continue;
    let top, bottom;
    if (kind === ROCK.main) {
      const r = Math.min(1, Math.max(0, 1 - distanceAt(x, z) / 34));
      // An inverted, lumpy cone: shallow at the ledge, ~45 deep in the middle, plus the lobes.
      let d = 4 + 36 * Math.min(1, distanceAt(x, z) / 38) + 10 * (noise(x, z, 8, 11) - 0.5) + 4 * noise(x, z, 3, 12);
      for (const lobe of lobes) d += lobe.amplitude * Math.exp(-((x - lobe.x) ** 2 + (z - lobe.z) ** 2) / (2 * lobe.sigma ** 2));
      top = isRim(x, z) ? MAIN_TOP - 1 : MAIN_TOP;
      bottom = Math.max(minY + 2, MAIN_TOP - Math.round(d));
      columns.push({ x, z, kind, top, bottom, r });
    } else if (kind === ROCK.satellite) {
      const r = Math.min(1, Math.hypot(x - SATELLITE.x, z - SATELLITE.z) / (SATELLITE.radius + 0.5));
      top = SATELLITE.top;
      bottom = top - Math.round(4 + 20 * (1 - r) ** 0.9 + 5 * noise(x, z, 4, 13));
      columns.push({ x, z, kind, top, bottom, r });
    } else {
      const r = Math.min(1, Math.hypot(x - PINNACLE.x, z - PINNACLE.z) / (PINNACLE.radius + 0.5));
      top = PINNACLE.top;
      bottom = top - Math.round(4 + 30 * (1 - r) ** 1.6 + 4 * noise(x, z, 3, 14));
      columns.push({ x, z, kind, top, bottom, r });
    }
  }
  const columnAt = new Map(columns.map((c) => [col(c.x, c.z), c]));
  const columnOf = (x, z) => (inGrid(x, z) ? columnAt.get(col(x, z)) : undefined);

  for (const c of columns) {
    for (let y = c.bottom; y < c.top; y++) put(c.x, y, c.z, strata(c.x, y, c.z, c.top));
    const lush = noise(c.x, c.z, 5, 7);
    put(c.x, c.top, c.z, lush > 0.55 ? m.moss : m.grass);
  }

  // --- drips: stratified lengths so short and very long ones always appear; they taper to a 1-cell tip ---
  const drips = [];
  const occupiedNear = (x, z, list, gap) => list.some((d) => Math.hypot(d.x - x, d.z - z) < gap);
  function drip(c, length) {
    const R0 = length < 12 ? 1 : length < 22 ? 2 : 3;
    let cx = c.x, cz = c.z;
    const sections = [];
    const tipCount = 1 + Math.floor(hash(c.x, c.z, 41) * 3);
    const lowerRock = (x, z) => {
      const below = columnOf(x, z);
      return below && below.kind === c.kind && !isRim(x, z);
    };
    for (let k = 0; k < length; k++) {
      const y = c.bottom - 1 - k;
      if (k > 0 && k % 4 === 0) {
        // One axis at a time, so the overlap cell shares a face with the previous centre.
        const pick = Math.floor(hash(c.x + k, c.z, 42) * 6);
        const [dx, dz] = pick < 4 ? neighbors[pick] : [0, 0];
        if (lowerRock(cx + dx, cz + dz)) {
          // One overlap cell keeps the shaft 6-connected after the shift.
          putInAir(cx + dx, y + 1, cz + dz, m.earth);
          cx += dx; cz += dz;
        }
      }
      const t = k / length;
      const r = k >= length - 3 ? 0 : Math.max(k < length / 2 ? 1 : 0, Math.round(R0 * (1 - t) ** 0.8));
      const cells = disc(r);
      let count = 0;
      for (const [dx, dz] of cells) {
        const x = cx + dx, z = cz + dz;
        let value;
        if (k >= length - tipCount) value = hash(x, z, 44 + k) > 0.5 ? m.moss : m.root;
        else if (k < length * 0.35) value = strata(x, y, z, c.top);
        else value = m.earth;
        const outer = dx * dx + dz * dz >= r * r && r > 0;
        if (outer && value !== m.root && noise(x + y * 3, z - y * 2, 3, 45) > 0.48) value = m.moss;
        if (putInAir(x, y, z, value)) count++;
        else if (cellAt(grid, x, y, z)) count++;
      }
      sections.push(count);
    }
    drips.push({ x: c.x, z: c.z, top: c.bottom - 1, length, sections, rock: c.kind });
  }
  function placeDrips(kind, wanted, minR, maxR, spacing, minLength, span, salt) {
    const candidates = columns.filter((c) => c.kind === kind && c.r >= minR && c.r <= maxR && !isRim(c.x, c.z))
      .sort((a, b) => hash(a.x, a.z, salt) - hash(b.x, b.z, salt));
    const chosen = [];
    for (const c of candidates) {
      if (chosen.length >= wanted) break;
      if (occupiedNear(c.x, c.z, chosen, spacing)) continue;
      // The drip and the cells around its root must be under rock of the same column set.
      if (neighbors.some(([dx, dz]) => !columnOf(c.x + dx * 2, c.z + dz * 2))) continue;
      chosen.push(c);
    }
    // Stratified lengths: quantile i of n, squared, so there are many short drips and a few very long ones.
    const order = chosen.map((c, i) => ({ c, q: (i + hash(c.x, c.z, salt + 1)) / chosen.length }))
      .sort((a, b) => hash(a.c.z, a.c.x, salt + 2) - hash(b.c.z, b.c.x, salt + 2));
    for (const { c, q } of order) {
      const length = Math.min(minLength + Math.floor(q * q * span), c.bottom - 1 - (minY + 1));
      if (length >= 4) drip(c, length);
    }
  }
  placeDrips(ROCK.main, 28, 0.18, 0.93, 6, 6, 27, 40);
  placeDrips(ROCK.satellite, 5, 0, 0.8, 3, 5, 14, 50);
  placeDrips(ROCK.pinnacle, 4, 0.2, 0.85, 2, 4, 10, 60);

  // --- roots: 1 cell, 8 to 24 long, near the edge, a sideways step every 3 cells with a support cell ---
  const roots = [];
  const rootCandidates = columns.filter((c) => c.kind === ROCK.main && c.r >= 0.6 && !isRim(c.x, c.z))
    .sort((a, b) => hash(a.x, a.z, 70) - hash(b.x, b.z, 70));
  for (const c of rootCandidates) {
    if (roots.length >= 22) break;
    if (occupiedNear(c.x, c.z, roots, 5) || occupiedNear(c.x, c.z, drips, 4)) continue;
    const length = 8 + Math.floor(hash(c.x, c.z, 71) * 17);
    if (c.bottom - length < minY + 1) continue;
    const path = [];
    let x = c.x, z = c.z, turns = 0, okPath = true;
    for (let k = 0; k < length && okPath; k++) {
      const y = c.bottom - 1 - k;
      if (k > 0 && k % 3 === 0) {
        const [dx, dz] = neighbors[Math.floor(hash(c.x + k, c.z - k, 72) * 4)];
        path.push([x + dx, y + 1, z + dz]);
        x += dx; z += dz; turns++;
      }
      path.push([x, y, z]);
    }
    if (path.some(([px, py, pz]) => cellAt(grid, px, py, pz) || gridIndex(grid, px, py, pz) < 0)) continue;
    for (const [px, py, pz] of path) put(px, py, pz, m.root);
    roots.push({ x: c.x, z: c.z, top: c.bottom - 1, length, turns });
  }

  // --- curtains of vines under the overhangs of the belly ---
  for (const c of columns) {
    if (c.kind !== ROCK.main || c.r < 0.45) continue;
    if (noise(c.x, c.z, 4, 80) < 0.62 || hash(c.x, c.z, 81) < 0.35) continue;
    const length = 2 + Math.floor(hash(c.x, c.z, 82) * 9);
    if (cellAt(grid, c.x, c.bottom - 1, c.z)) continue;
    for (let k = 1; k <= length; k++) if (!putInAir(c.x, c.bottom - k, c.z, m.vine)) break;
  }

  // --- vines from the edge (Main from the ledge at y = -1; ivy on the small rocks) ---
  const border = columns.filter(({ x, z }) => neighbors.some(([dx, dz]) => !columnOf(x + dx, z + dz)));
  border.sort((a, b) => noise(b.x, b.z, 7, 21) - noise(a.x, a.z, 7, 21));
  const wanted = Math.ceil(border.length * 0.64);
  let hung = 0;
  for (const c of border) {
    if (hung >= wanted) break;
    const small = c.kind !== ROCK.main;
    // Curtains: the length follows a coherent field (long clumps beside short fringes), with a little jitter.
    const clump = noise(c.x, c.z, 2.5, 23);
    const length = small ? 5 + Math.floor(hash(c.x, c.z, 22) * 9)
      : Math.max(3, Math.min(22, 3 + Math.floor(clump * clump * 24 + hash(c.x, c.z, 22) * 4 - 1)));
    for (const [dx, dz] of neighbors) {
      const tx = c.x + dx, tz = c.z + dz;
      if (columnOf(tx, tz)) continue;
      if (Array.from({ length }, (_, i) => cellAt(grid, tx, c.top - i, tz)).some(Boolean)) continue;
      if (gridIndex(grid, tx, c.top - length, tz) < 0) continue;
      for (let i = 0; i < length; i++) put(tx, c.top - i, tz, m.vine);
      hung++;
      break;
    }
  }

  // --- moss: coherent patches on the exposed rock; the band y in [-10, -1] gets the most ---
  const exposedRock = [];
  for (const c of columns) {
    for (let y = c.bottom - 40; y <= c.top; y++) {
      const v = cellAt(grid, c.x, y, c.z);
      if (!terrainCodes.has(v)) continue;
      const open = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]
        .some(([dx, dy, dz]) => !cellAt(grid, c.x + dx, y + dy, c.z + dz));
      if (open) exposedRock.push([c.x, y, c.z]);
    }
  }
  // Drip cells outside their column's range are also rock: include the exposed drip cells.
  const band = exposedRock.filter(([, y]) => y >= -10 && y <= -1);
  const deep = exposedRock.filter(([, y]) => y < -10);
  const field = ([x, y, z]) => noise(x + y * 5, z - y * 3, 4, 90) * 0.75 + hash(x * 7 + y, z, 91) * 0.25;
  band.sort((a, b) => field(b) - field(a));
  for (const [x, y, z] of band.slice(0, Math.ceil(band.length * 0.42))) put(x, y, z, m.moss);
  deep.sort((a, b) => field(b) - field(a));
  for (const [x, y, z] of deep.slice(0, Math.ceil(deep.length * 0.22))) put(x, y, z, m.moss);

  const masks = { rock, col, rockAt, distanceAt, isRim, columnOf, inGrid };
  return { grid, masks, features: { drips, roots, lobes }, helpers: { hash, noise, put, putInAir, strata } };
}
