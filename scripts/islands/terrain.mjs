// F8: terreno flotante paramétrico para las islas de rol, a tamaño nativo (sin escalar). Mismo método que
// citadel/terrain.mjs (máscara superelíptica con ruido de costa, panza en cono invertido con lóbulos, estratos, goteos que
// se afinan, raíces con apoyo, cortinas y lianas agrupadas por ruido, musgo), con parámetros por rol.
// Puro y determinista: todo sale de `hash`/`noise` con la semilla y de un orden de iteración fijo.
import { cellAt, checkGridSize, gridIndex, material as m, neighbors } from "../../ui/src/scene/baked/grid.mjs";
import { disc, makeNoise, terrainCodes } from "../citadel/terrain.mjs";

export const MIN_Y = -40;
const rockish = new Set([...terrainCodes, m.snow, m.ice]);

// profile: { width, depth, maxY, floorY, shape: { n, rx, rz, coast }, relief, underside: { depth, edge, exponent, lobes,
//   noise, cliff (how far the rock walls of the edge drop here and there) }, strata: [codes], soil, cap: { code, alt, altPct }, rim: { ledge, vinesPct, vineLen: [a, b] },
//   drips: { count, len: [a, b] }, roots: { count, len: [a, b] }, mossPct, bowl }
// relief: "flat" | { peak, radius, x, z, crag } | { shelves: [{ x, z, rx, rz, h }] }
export function roleTerrain(seed, profile) {
  const { hash, noise } = makeNoise(seed);
  const { width, depth } = profile;
  const minX = -Math.floor(width / 2), minZ = -Math.floor(depth / 2), minY = MIN_Y;
  const maxY = profile.maxY ?? 60;
  const floorY = profile.floorY ?? minY + 2;
  const height = maxY - minY + 1;
  checkGridSize(width, height, depth);
  const grid = { seed, width, height, depth, minX, minY, minZ, cells: new Uint8Array(width * height * depth) };
  const col = (x, z) => (z - minZ) * width + (x - minX);
  const inGrid = (x, z) => x >= minX && x < minX + width && z >= minZ && z < minZ + depth;
  const put = (x, y, z, value) => {
    const index = gridIndex(grid, x, y, z);
    if (index < 0) throw new Error(`island: vóxel fuera de la grilla en ${x},${y},${z}`);
    grid.cells[index] = value;
  };
  const putInAir = (x, y, z, value) => {
    if (gridIndex(grid, x, y, z) >= 0 && !cellAt(grid, x, y, z)) { put(x, y, z, value); return true; }
    return false;
  };

  // --- mask: superellipse with a noisy coast, one free column on every side for the vines ---
  const { n, rx, rz, coast: coastAmp = 0.06 } = profile.shape;
  const rock = new Uint8Array(width * depth);
  const radial = new Float32Array(width * depth);
  const spin = hash(0, 0, 1) * 2 * Math.PI;
  for (let z = minZ; z < minZ + depth; z++) for (let x = minX; x < minX + width; x++) {
    const angle = Math.atan2(z, x);
    const coast = 1 + coastAmp * (2 * noise(x, z, 6, 2) - 1) + 0.03 * Math.sin(angle * 3 + spin);
    const r = (Math.abs(x / rx) ** n + Math.abs(z / rz) ** n) ** (1 / n) / coast;
    radial[col(x, z)] = r;
    const edge = x <= minX + 1 || x >= minX + width - 2 || z <= minZ + 1 || z >= minZ + depth - 2;
    if (!edge && r <= 1) rock[col(x, z)] = 1;
  }
  const rockAt = (x, z) => (inGrid(x, z) ? rock[col(x, z)] : 0);
  const radialAt = (x, z) => (inGrid(x, z) ? radial[col(x, z)] : 9);

  const outside = [];
  for (let z = minZ; z < minZ + depth; z++) for (let x = minX; x < minX + width; x++) {
    if (!rockAt(x, z) && neighbors.some(([dx, dz]) => rockAt(x + dx, z + dz))) outside.push([x, z]);
  }
  const edgeDistance = new Float32Array(width * depth);
  for (let z = minZ; z < minZ + depth; z++) for (let x = minX; x < minX + width; x++) {
    if (!rockAt(x, z)) continue;
    let best = Infinity;
    for (const [ox, oz] of outside) best = Math.min(best, (x - ox) ** 2 + (z - oz) ** 2);
    edgeDistance[col(x, z)] = Math.sqrt(best);
  }
  const distanceAt = (x, z) => (rockAt(x, z) ? edgeDistance[col(x, z)] : 0);
  const rim = profile.rim ?? {};
  const isRim = (x, z) => !!rim.ledge && rockAt(x, z) && distanceAt(x, z) < 1.5;

  // --- relief above y = 0 ---
  const relief = profile.relief ?? "flat";
  const reliefAt = (x, z) => {
    if (relief === "flat" || isRim(x, z)) return 0;
    if (relief.peak) {
      const d = Math.hypot(x - (relief.x ?? 0), z - (relief.z ?? 0));
      const crag = relief.crag ?? 0.25;
      const t = Math.max(0, 1 - d / (relief.radius * (1 + crag * (noise(x, z, 4, 301) - 0.5))));
      if (t <= 0) return 0;
      const h = relief.peak * t ** 0.85 + 2.2 * (noise(x, z, 3, 302) - 0.5) * t;
      return Math.max(0, Math.round(h));
    }
    if (relief.shelves) {
      let best = 0;
      for (const s of relief.shelves) {
        const d = Math.hypot((x - s.x) / s.rx, (z - s.z) / s.rz) * (1 + 0.12 * (noise(x, z, 4, 303) - 0.5));
        if (d <= 1) best = Math.max(best, s.h);
      }
      return best;
    }
    return 0;
  };

  // --- lobes of the underside ---
  const under = profile.underside;
  const lobes = [];
  for (let i = 0; i < (under.lobes ?? 0); i++) {
    const a = (i / under.lobes) * 2 * Math.PI + (hash(i, 0, 31) - 0.5) * 1.2 + spin;
    const r = 0.12 + hash(i, 1, 31) * 0.3;
    lobes.push({
      x: Math.round(Math.cos(a) * r * rx), z: Math.round(Math.sin(a) * r * rz),
      amplitude: (under.lobeAmp ?? 6) + Math.round(hash(i, 2, 31) * 3), sigma: (under.lobeSigma ?? 3) + hash(i, 3, 31) * 1.2,
    });
  }

  // --- strata ---
  const strataCodes = profile.strata;
  const soil = profile.soil ?? m.earth;
  const strata = (x, y, z, top) => {
    if (y >= top - 2 && y >= -3) return soil;
    const layer = Math.floor(-y + x * 0.12 + noise(x, z, 7, 6) * 3 + 20) % strataCodes.length;
    return strataCodes[layer];
  };

  // --- columns ---
  const columns = [];
  const edgeDepth = under.edge ?? 3;
  for (let z = minZ; z < minZ + depth; z++) for (let x = minX; x < minX + width; x++) {
    if (!rockAt(x, z)) continue;
    const r = Math.min(1, radialAt(x, z));
    const t = Math.min(1, distanceAt(x, z) / (under.reach ?? 14));
    let d = edgeDepth + (under.depth - edgeDepth) * t ** (under.exponent ?? 1)
      + (under.noise ?? 4) * (noise(x, z, 6, 11) - 0.5) + 2 * noise(x, z, 3, 12) + (under.cliff ?? 0) * noise(x, z, 9, 13);
    for (const lobe of lobes) d += lobe.amplitude * Math.exp(-((x - lobe.x) ** 2 + (z - lobe.z) ** 2) / (2 * lobe.sigma ** 2));
    const top = isRim(x, z) ? -1 : reliefAt(x, z);
    const bottom = Math.max(floorY, Math.min(top - 2, -Math.round(d)));
    columns.push({ x, z, top, bottom, r });
  }
  const columnMap = new Map(columns.map((c) => [col(c.x, c.z), c]));
  const columnOf = (x, z) => (inGrid(x, z) ? columnMap.get(col(x, z)) : undefined);
  const topAt = (x, z) => columnOf(x, z)?.top ?? -Infinity;

  const cap = profile.cap;
  for (const c of columns) {
    for (let y = c.bottom; y < c.top; y++) put(c.x, y, c.z, strata(c.x, y, c.z, c.top));
    const alt = cap.alt !== undefined && noise(c.x, c.z, 5, 7) > 1 - (cap.altPct ?? 0.4);
    put(c.x, c.top, c.z, alt ? cap.alt : cap.code);
  }

  // --- drips: stratified lengths, tapering to a 1-cell tip, never below floorY ---
  const drips = [];
  const occupiedNear = (x, z, list, gap) => list.some((d) => Math.hypot(d.x - x, d.z - z) < gap);
  function drip(c, length) {
    const R0 = length < 12 ? 1 : length < 20 ? 2 : 3;
    let cx = c.x, cz = c.z;
    const sections = [];
    const tipCount = 1 + Math.floor(hash(c.x, c.z, 41) * 3);
    for (let k = 0; k < length; k++) {
      const y = c.bottom - 1 - k;
      if (k > 0 && k % 4 === 0) {
        const pick = Math.floor(hash(c.x + k, c.z, 42) * 6);
        const [dx, dz] = pick < 4 ? neighbors[pick] : [0, 0];
        const below = columnOf(cx + dx, cz + dz);
        if (below && !isRim(cx + dx, cz + dz)) {
          putInAir(cx + dx, y + 1, cz + dz, soil);
          cx += dx; cz += dz;
        }
      }
      const t = k / length;
      const r = k >= length - 3 ? 0 : Math.max(k < length / 2 ? 1 : 0, Math.round(R0 * (1 - t) ** 0.8));
      let count = 0;
      for (const [dx, dz] of disc(r)) {
        const x = cx + dx, z = cz + dz;
        let value;
        if (k >= length - tipCount) value = hash(x, z, 44 + k) > 0.5 ? m.moss : m.root;
        else if (k < length * 0.35) value = strata(x, y, z, c.top);
        else value = profile.dripCore ?? soil;
        const outer = dx * dx + dz * dz >= r * r && r > 0;
        if (outer && value !== m.root && noise(x + y * 3, z - y * 2, 3, 45) > 1 - (profile.dripMoss ?? 0.52)) value = m.moss;
        if (putInAir(x, y, z, value) || cellAt(grid, x, y, z)) count++;
      }
      sections.push(count);
    }
    drips.push({ x: c.x, z: c.z, top: c.bottom - 1, length, sections, rock: 1 });
  }
  {
    const want = profile.drips;
    const [lo, hi] = want.len;
    const candidates = columns.filter((c) => c.r >= (want.minR ?? 0.2) && c.r <= (want.maxR ?? 0.9) && !isRim(c.x, c.z))
      .sort((a, b) => hash(a.x, a.z, 40) - hash(b.x, b.z, 40));
    const chosen = [];
    const pick = (list, count) => {
      for (const c of list) {
        if (chosen.length >= count) break;
        if (chosen.includes(c) || occupiedNear(c.x, c.z, chosen, want.spacing ?? 5)) continue;
        if (neighbors.some(([dx, dz]) => !columnOf(c.x + dx, c.z + dz))) continue;
        chosen.push(c);
      }
    };
    // A quarter of the drips first, under the shallowest columns (the long ones need the room), then by hash.
    pick([...candidates].sort((a, b) => b.bottom - a.bottom), Math.ceil(want.count / 4));
    pick(candidates, want.count);
    // Quantile i of n, squared: many short drips and a few long ones. The longest go under the shallowest columns, so
    // they fit above floorY; the order of the drips themselves stays the hash order.
    const wanted = chosen.map((_, i) => {
      const q = chosen.length === 1 ? 1 : i / (chosen.length - 1);
      return lo + Math.round(q * q * (hi - lo));
    }).sort((a, b) => b - a);
    const byRoom = chosen.map((c, i) => ({ c, i })).sort((a, b) => b.c.bottom - a.c.bottom || a.i - b.i);
    const lengthOf = new Map(byRoom.map(({ c }, k) => [c, wanted[k]]));
    for (const c of chosen) {
      const length = Math.min(lengthOf.get(c), c.bottom - 1 - floorY);
      if (length >= 3) drip(c, length);
    }
  }

  // --- roots: 1 cell, a sideways step every 3 cells with a support cell ---
  const roots = [];
  {
    const want = profile.roots ?? { count: 0, len: [6, 12] };
    const candidates = columns.filter((c) => c.r >= 0.45 && !isRim(c.x, c.z))
      .sort((a, b) => hash(a.x, a.z, 70) - hash(b.x, b.z, 70));
    for (const c of candidates) {
      if (roots.length >= want.count) break;
      if (occupiedNear(c.x, c.z, roots, 4) || occupiedNear(c.x, c.z, drips, 3)) continue;
      const length = want.len[0] + Math.floor(hash(c.x, c.z, 71) * (want.len[1] - want.len[0] + 1));
      if (c.bottom - length < floorY) continue;
      const path = [];
      let x = c.x, z = c.z, turns = 0;
      for (let k = 0; k < length; k++) {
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
  }

  // --- curtains of vines under the overhangs of the belly ---
  for (const c of columns) {
    if (c.r < 0.5 || (profile.curtains ?? 0.62) >= 1) continue;
    if (noise(c.x, c.z, 4, 80) < (profile.curtains ?? 0.62) || hash(c.x, c.z, 81) < 0.35) continue;
    const length = 2 + Math.floor(hash(c.x, c.z, 82) * 6);
    if (cellAt(grid, c.x, c.bottom - 1, c.z)) continue;
    for (let k = 1; k <= length; k++) if (c.bottom - k < floorY || !putInAir(c.x, c.bottom - k, c.z, m.vine)) break;
  }

  // --- vines from the edge ---
  const border = columns.filter(({ x, z }) => neighbors.some(([dx, dz]) => !columnOf(x + dx, z + dz)));
  {
    const [vlo, vhi] = rim.vineLen ?? [3, 12];
    border.sort((a, b) => noise(b.x, b.z, 7, 21) - noise(a.x, a.z, 7, 21));
    const wanted = Math.ceil(border.length * (rim.vinesPct ?? 0.5));
    let hung = 0;
    for (const c of border) {
      if (hung >= wanted) break;
      const clump = noise(c.x, c.z, 2.5, 23);
      const length = Math.max(vlo, Math.min(vhi, vlo + Math.floor(clump * clump * (vhi - vlo + 3) + hash(c.x, c.z, 22) * 3 - 1)));
      for (const [dx, dz] of neighbors) {
        const tx = c.x + dx, tz = c.z + dz;
        if (columnOf(tx, tz)) continue;
        if (c.top - length < floorY) continue;
        if (Array.from({ length }, (_, i) => cellAt(grid, tx, c.top - i, tz)).some(Boolean)) continue;
        for (let i = 0; i < length; i++) put(tx, c.top - i, tz, profile.vineCode ?? m.vine);
        hung++;
        break;
      }
    }
  }

  // --- moss (or the bowl stone) on the exposed rock ---
  const exposedRock = [];
  for (const c of columns) {
    for (let y = floorY; y < Math.min(c.top, 0); y++) {
      const v = cellAt(grid, c.x, y, c.z);
      if (!rockish.has(v) || v === m.grass || v === m.moss) continue;
      const open = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]
        .some(([dx, dy, dz]) => !cellAt(grid, c.x + dx, y + dy, c.z + dz));
      if (open) exposedRock.push([c.x, y, c.z]);
    }
  }
  if (profile.bowl) for (const [x, y, z] of exposedRock) if (y < -1) put(x, y, z, profile.bowl);
  const field = ([x, y, z]) => noise(x + y * 5, z - y * 3, 4, 90) * 0.75 + hash(x * 7 + y, z, 91) * 0.25;
  const band = exposedRock.filter(([, y]) => y >= -8).sort((a, b) => field(b) - field(a));
  const deep = exposedRock.filter(([, y]) => y < -8).sort((a, b) => field(b) - field(a));
  const mossPct = profile.mossPct ?? 0.35;
  for (const [x, y, z] of band.slice(0, Math.ceil(band.length * mossPct))) put(x, y, z, m.moss);
  for (const [x, y, z] of deep.slice(0, Math.ceil(deep.length * mossPct * 0.5))) put(x, y, z, m.moss);

  const rockColumns = columns.map((c) => [c.x, c.z]);
  return {
    grid,
    masks: { rockAt, distanceAt, topAt, isRim, columnOf, radialAt, inGrid },
    features: { drips, roots, lobes, rock: rockColumns, border: border.map((c) => [c.x, c.z]) },
    helpers: { hash, noise, put, putInAir, strata },
  };
}
