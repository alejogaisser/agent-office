// F8b: banco (pruebas). Una pradera de flores con un molino de torre sobre una loma: cruz «+» de cuatro aspas de lona en
// un plano vertical que mira a +z, techo cónico, ventanas; surcos de trigo con cerca, fardos de paja, un galpón de tablas,
// un estanque y algunos frutales. Panza con estratos de terracota y arenisca. El frente mira a +x+z.
import * as kit from "../../../ui/src/scene/kit/kit.mjs";
import { material as m } from "../../../ui/src/scene/baked/grid.mjs";
import { disc } from "../../citadel/terrain.mjs";
import { createBuilder } from "../builder.mjs";
import { roleTerrain } from "../terrain.mjs";

export const MILL = Object.freeze({ x: -6, z: -8, half: 3, hill: 2, walls: 21, hub: 18, arm: 12, sail: 3 });
const FIELD = { x0: 0, x1: 19, z0: 1, z1: 18 };
const BARN = { x0: 4, x1: 12, z0: -13, z1: -7 };
const POND = { x: -11, z: 9, r: 3 };

export const profile = {
  maxY: 40, floorY: -24,
  shape: { n: 2.2, rx: 21, rz: 21, coast: 0.07 },
  relief: { shelves: [{ x: MILL.x, z: MILL.z, rx: 9, rz: 8, h: 1 }, { x: MILL.x, z: MILL.z, rx: 5.8, rz: 5.8, h: 2 }] },
  underside: { depth: 21, edge: 3, exponent: 1.35, reach: 14, lobes: 4, lobeAmp: 5, lobeSigma: 3.2, noise: 5 },
  strata: [m.sandstone, m.tile, m.earth, m.sandstone, m.tile, m.sandstone, m.shale],
  soil: m.earth,
  cap: { code: m.flowers, alt: m.grass, altPct: 0.3 },
  rim: { ledge: true, vinesPct: 0.22, vineLen: [2, 8] },
  drips: { count: 16, len: [4, 20], minR: 0.25, maxR: 1, spacing: 4.5 },
  roots: { count: 8, len: [5, 11] },
  dripCore: m.sandstone,
  mossPct: 0.16,
  curtains: 0.8,
};

export function compose(seed, plant) {
  const t = roleTerrain(seed, { ...profile, width: plant.width, depth: plant.depth });
  const { grid, masks, helpers } = t;
  const { hash, noise } = helpers;
  const { rockAt, isRim, topAt, distanceAt } = masks;
  const b = createBuilder(grid, "banco", hash);
  const { get, set, box, place, features } = b;
  const claimed = new Set();
  const ck = (x, z) => `${x},${z}`;
  const claim = (x0, x1, z0, z1) => { for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) claimed.add(ck(x, z)); };
  const free = (x, z) => !claimed.has(ck(x, z));
  const flat = (x, z) => rockAt(x, z) && !isRim(x, z) && topAt(x, z) === 0;
  const ground = (x, z) => rockAt(x, z) && !isRim(x, z);
  features.buildings = [];

  // ---------- windmill: cobble plinth, plaster tower with timber bands, conical roof, axle and four sails ----------
  const M = MILL;
  const base = M.hill + 1;
  for (let z = M.z - M.half; z <= M.z + M.half; z++) for (let x = M.x - M.half; x <= M.x + M.half; x++) {
    if (topAt(x, z) !== M.hill) throw new Error(`island.banco: el molino no apoya en la loma en ${x},${z}`);
  }
  // Plinth ring one cell wider, then the tower.
  for (let z = M.z - M.half - 1; z <= M.z + M.half + 1; z++) for (let x = M.x - M.half - 1; x <= M.x + M.half + 1; x++) {
    if (Math.abs(x - M.x) === M.half + 1 && Math.abs(z - M.z) === M.half + 1) continue;
    set(x, M.hill, z, m.cobble);
  }
  for (let y = base; y <= M.walls; y++) for (let z = M.z - M.half; z <= M.z + M.half; z++) for (let x = M.x - M.half; x <= M.x + M.half; x++) {
    const ox = Math.abs(x - M.x), oz = Math.abs(z - M.z);
    if (ox < M.half && oz < M.half) { set(x, y, z, m.air); continue; }
    let v = m.plaster;
    if (ox === M.half && oz === M.half) v = y <= base + 1 ? m.cobble : m.timber;
    else if (y <= base + 1) v = m.cobble;
    else if (y === base + 6 || y === M.walls) v = m.timber;
    else if (y === base + 12) v = m.timber;
    else if ((ox === 0 || oz === 0) && [3, 4, 9, 10, 14, 15].includes(y - base)) v = m.window;
    set(x, y, z, v);
  }
  // Door on the front (+z), a lantern over it.
  for (let y = base; y <= base + 1; y++) set(M.x, y, M.z + M.half, m.air);
  set(M.x, base + 2, M.z + M.half, m.timber);
  set(M.x + 1, base + 2, M.z + M.half + 1, m.lantern);
  // Gallery: a timber ring around the tower under the sails, held by the walls.
  for (let z = M.z - M.half - 1; z <= M.z + M.half + 1; z++) for (let x = M.x - M.half - 1; x <= M.x + M.half + 1; x++) {
    const ox = Math.abs(x - M.x), oz = Math.abs(z - M.z);
    if (ox <= M.half && oz <= M.half) continue;
    if (ox === M.half + 1 && oz === M.half + 1) continue;
    set(x, base + 6, z, m.timber);
    if ((x + z) % 2 === 0) set(x, base + 7, z, m.oak);
  }
  // Conical roof: rings of roof slate stepping in, a gold finial.
  const roofY = M.walls + 1;
  for (let k = 0; k <= 4; k++) for (const [dx, dz] of disc(4 - k)) set(M.x + dx, roofY + k, M.z + dz, m.roof);
  set(M.x, roofY + 5, M.z, m.roof);
  set(M.x, roofY + 6, M.z, m.gold);
  // Axle out of the front face and the hub.
  const hz = M.z + M.half + 2;
  set(M.x, M.hub, M.z + M.half + 1, m.oak);
  set(M.x, M.hub, hz, m.oak);
  const hub = [M.x, M.hub, hz];
  // Four arms in a «+»: spar of oak from the hub, sail of canvas two wide on the trailing side, oak bars at the ends.
  const arms = [];
  for (const [dx, dy, px, py] of [[0, 1, 1, 0], [1, 0, 0, -1], [0, -1, -1, 0], [-1, 0, 0, 1]]) {
    const spar = [], sails = [];
    for (let k = 1; k <= M.arm; k++) {
      const x = M.x + dx * k, y = M.hub + dy * k;
      set(x, y, hz, m.oak);
      spar.push([x, y, hz]);
      if (k < 2) continue;
      for (let j = 1; j <= M.sail; j++) {
        const sx = x + px * j, sy = y + py * j;
        set(sx, sy, hz, m.sail);
        sails.push([sx, sy, hz]);
      }
      if (k === 2 || k === 7 || k === M.arm) set(x + px * (M.sail + 1), y + py * (M.sail + 1), hz, m.oak);
    }
    arms.push({ dir: [dx, dy], spar, sails });
  }
  // A ring of oak where the sails meet the hub, so the cross reads from afar.
  for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) set(M.x + dx, M.hub + dy, hz, m.oak);
  features.windmill = { x: M.x, z: M.z, half: M.half, top: roofY + 6, hub, arms };
  features.buildings.push({ name: "molino", top: roofY + 6 });
  claim(M.x - M.half - 2, M.x + M.half + 2, M.z - M.half - 2, M.z + M.half + 3);

  // ---------- wheat field: rows along x on tilled earth, furrows between, a fence with a gate ----------
  const F = FIELD;
  const inField = (x, z) => x >= F.x0 && x <= F.x1 && z >= F.z0 && z <= F.z1 && flat(x, z) && distanceAt(x, z) >= 2.5 && free(x, z);
  const fieldCells = [];
  for (let z = F.z0; z <= F.z1; z++) for (let x = F.x0; x <= F.x1; x++) if (inField(x, z)) fieldCells.push([x, z]);
  const gateX = F.x0 + 4;
  for (const [x, z] of fieldCells) {
    const border = b.neighbors.some(([dx, dz]) => !inField(x + dx, z + dz));
    if (border) {
      const gate = Math.abs(x - gateX) <= 1 && !inField(x, z - 1);
      if (!gate) { set(x, 1, z, m.oak); if ((x + z) % 4 === 0) set(x, 2, z, m.oak); }
      else set(x, 0, z, m.earth);
      continue;
    }
    set(x, 0, z, m.earth);
    if ((z - F.z0) % 2 === 0) {
      set(x, 1, z, m.wheat);
      // Ripe patches stand two high.
      if (noise(x, z, 4, 520) > 0.5) set(x, 2, z, m.wheat);
    } else if (hash(x, z, 521) > 0.93) set(x, 0, z, m.water);
  }
  features.field = { x0: F.x0, x1: F.x1, z0: F.z0, z1: F.z1, y: 1 };
  for (const [x, z] of fieldCells) claimed.add(ck(x, z));

  // ---------- bales of hay 2×2×2, a pair stacked ----------
  const bales = [];
  const bale = (x, y, z) => { box(x, x + 1, y, y + 1, z, z + 1, m.hay); bales.push([x, y, z]); claim(x, x + 1, z, z + 1); };
  for (const [x, z] of [[14, -5], [17, -2], [-1, 5], [-2, 9], [21, 3], [15, -9], [5, -4], [19, -6], [-4, 14]]) {
    if (bales.length >= 6) break;
    const ok = [[0, 0], [1, 0], [0, 1], [1, 1]].every(([dx, dz]) => flat(x + dx, z + dz) && free(x + dx, z + dz) && !get(x + dx, 1, z + dz));
    if (ok) bale(x, 1, z);
  }
  // Stack one on top of the first bale that stands.
  if (bales.length) { const [x, , z] = bales[0]; bale(x, 3, z); }
  features.bales = bales;

  // ---------- barn: oak planks on a cobble plinth, timber corners, big door, windows, slate gable roof ----------
  {
    const B = BARN;
    for (let z = B.z0 - 1; z <= B.z1 + 1; z++) for (let x = B.x0 - 1; x <= B.x1 + 1; x++) {
      if (!flat(x, z)) throw new Error(`island.banco: galpón fuera del piso en ${x},${z}`);
    }
    box(B.x0, B.x1, 0, 0, B.z0, B.z1, m.cobble);
    const top = 5;
    for (let y = 1; y <= top; y++) for (let z = B.z0; z <= B.z1; z++) for (let x = B.x0; x <= B.x1; x++) {
      const ex = x === B.x0 || x === B.x1, ez = z === B.z0 || z === B.z1;
      if (!ex && !ez) continue;
      let v = ex && ez ? m.timber : y === 1 ? m.cobble : y === top ? m.timber : m.oak;
      if (ez && !ex && (y === 3 || y === 4) && (x - B.x0) % 3 === 1) v = m.window;
      if (ex && !ez && (y === 3 || y === 4) && z === (B.z0 + B.z1) / 2) v = m.window;
      set(x, y, z, v);
    }
    const mid = (B.x0 + B.x1) / 2;
    for (let y = 1; y <= 3; y++) for (let x = mid - 1; x <= mid + 1; x++) set(x, y, B.z1, m.air);
    for (let x = mid - 1; x <= mid + 1; x++) set(x, 4, B.z1, m.timber);
    // Hay inside, seen through the door.
    box(mid - 1, mid + 1, 1, 2, B.z0 + 1, B.z0 + 2, m.hay);
    box(B.x0 + 1, B.x1 - 1, top, top, B.z0 + 1, B.z1 - 1, m.timber);
    place(kit.gableRoof({ span: 9, length: B.x1 - B.x0 + 1, overhang: 1, kind: "roof", ridge: "oak", gable: "oak" }),
      { x: mid, y: top + 1, z: (B.z0 + B.z1) / 2 }, { allowOverlap: true });
    set(mid, top + 2, B.z1, m.window);
    features.barn = B;
    features.buildings.push({ name: "galpón", top: top + 5 });
    claim(B.x0 - 1, B.x1 + 1, B.z0 - 1, B.z1 + 2);
  }

  // ---------- pond with a sandstone rim and reeds ----------
  {
    const P = POND;
    for (const [dx, dz] of disc(P.r + 1)) {
      const x = P.x + dx, z = P.z + dz;
      if (!flat(x, z)) continue;
      const d = Math.hypot(dx, dz);
      if (d <= P.r - 0.5) { set(x, 0, z, m.water); set(x, -1, z, m.earth); }
      else if (d <= P.r + 0.6) { set(x, 0, z, hash(x, z, 530) > 0.5 ? m.sandstone : m.grass); if (hash(x, z, 531) > 0.6) set(x, 1, z, m.leaves); }
    }
    claim(P.x - P.r - 1, P.x + P.r + 1, P.z - P.r - 1, P.z + P.r + 1);
  }

  // ---------- paths of packed earth with sandstone stepping stones: barn → mill → pond → front edge ----------
  const path = (from, to) => {
    let [x, z] = from;
    for (let guard = 0; guard < 80 && (x !== to[0] || z !== to[1]); guard++) {
      if (Math.abs(to[0] - x) >= Math.abs(to[1] - z)) x += Math.sign(to[0] - x); else z += Math.sign(to[1] - z);
      for (const [ox, oz] of [[0, 0], [1, 0]]) {
        const tx = x + ox, tz = z + oz;
        if (!ground(tx, tz) || get(tx, topAt(tx, tz) + 1, tz) || get(tx, topAt(tx, tz), tz) === m.water) continue;
        if (!free(tx, tz) && get(tx, topAt(tx, tz), tz) !== m.flowers && get(tx, topAt(tx, tz), tz) !== m.grass) continue;
        set(tx, topAt(tx, tz), tz, hash(tx, tz, 540) > 0.7 ? m.sandstone : m.earth);
        claimed.add(ck(tx, tz));
      }
    }
  };
  path([11, -7], [M.x, M.z + M.half + 2]);
  path([M.x, M.z + M.half + 2], [gateX, F.z0 + 1]);
  path([M.x, M.z + M.half + 2], [POND.x + 2, POND.z - POND.r - 1]);
  path([-3, 3], [-3, 21]);

  // ---------- fruit trees, a cherry, flower tufts and lantern posts ----------
  const roomy = (x, z, r) => {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const tx = x + dx, tz = z + dz;
      if (!rockAt(tx, tz)) return false;
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && (!ground(tx, tz) || !free(tx, tz) || distanceAt(tx, tz) < 2)) return false;
      for (let y = 1; y <= 12; y++) if (get(tx, y, tz)) return false;
    }
    return true;
  };
  const spots = [];
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) if (ground(x, z) && free(x, z)) spots.push([x, z]);
  spots.sort(([ax, az], [bx, bz]) => hash(ax, az, 550) - hash(bx, bz, 550));
  const planted = [];
  for (const [x, z] of spots) {
    if (planted.length >= 7) break;
    if (planted.some(([px, pz]) => Math.hypot(px - x, pz - z) < 7)) continue;
    if (!roomy(x, z, 2)) continue;
    const y = topAt(x, z) + 1;
    b.roundTree(x, y, z, 4 + Math.floor(hash(x, z, 551) * 2), 2, { code: m.leaves, salt: 552 });
    planted.push([x, z]);
    claim(x - 1, x + 1, z - 1, z + 1);
  }
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (!ground(x, z) || !free(x, z)) continue;
    const y = topAt(x, z);
    if (get(x, y + 1, z) || get(x, y, z) !== m.flowers && get(x, y, z) !== m.grass) continue;
    const field = noise(x, z, 3.5, 560);
    if (field > 0.6 && hash(x, z, 561) > 0.3) set(x, y + 1, z, m.flowers);
    else if (field < 0.2 && hash(x, z, 562) > 0.55) set(x, y + 1, z, m.leaves);
  }
  for (const [x, z] of [[gateX - 2, F.z0], [gateX + 2, F.z0], [M.x + 3, M.z + M.half + 3], [10, -6]]) {
    if (ground(x, z) && !get(x, topAt(x, z) + 1, z)) b.lantern(x, topAt(x, z) + 1, z, 2, m.timber);
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
