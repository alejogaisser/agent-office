// F8a: estudio (arquitecto). Una aguja sola y alta: torre de revoque con campanario, cornisa y chapitel oscuro con punta
// de oro, atrás a la izquierda; un ala de dos pisos con loggia de arcos; patio de arenisca con fuente que alimenta una
// cascada larga por el borde este; jardín de cerezos, coníferas y setos. El frente mira a +x+z.
import * as kit from "../../../ui/src/scene/kit/kit.mjs";
import { material as m, vegetation } from "../../../ui/src/scene/baked/grid.mjs";
import { disc } from "../../citadel/terrain.mjs";
import { createBuilder } from "../builder.mjs";
import { roleTerrain } from "../terrain.mjs";

export const TOWER = Object.freeze({ x: -8, z: -7, half: 3, walls: 15, belfry: 19, roof: 20 });
const WING = { x0: -4, x1: 14, z0: -10, z1: -4, floor: 9, roof: 13 };
const FOUNTAIN = { x: 4, z: 5, r: 3 };

export const profile = {
  maxY: 48, floorY: -20,
  shape: { n: 2.4, rx: 21, rz: 19, coast: 0.07 },
  relief: "flat",
  // An inverted cone: shallow at the rim, deep under the middle, three lobes, so the belly reads as rock and not a plate.
  underside: { depth: 18, edge: 3, exponent: 1.7, reach: 15, lobes: 3, lobeAmp: 4, lobeSigma: 3.2, noise: 4 },
  strata: [m.sandstone, m.earth, m.sandstone, m.shale, m.earth, m.limestone, m.sandstone, m.earth],
  soil: m.earth,
  cap: { code: m.grass, alt: m.moss, altPct: 0.3 },
  rim: { ledge: true, vinesPct: 0.1, vineLen: [2, 6] },
  drips: { count: 16, len: [4, 17], minR: 0.3, maxR: 1, spacing: 4.5 },
  roots: { count: 8, len: [5, 10] },
  mossPct: 0.07,
  curtains: 0.85,
};

export function compose(seed, plant) {
  const t = roleTerrain(seed, { ...profile, width: plant.width, depth: plant.depth });
  const { grid, masks, helpers } = t;
  const { hash, noise } = helpers;
  const { rockAt, isRim, topAt, distanceAt } = masks;
  const b = createBuilder(grid, "estudio", hash);
  const { get, set, box, place, features } = b;
  const claimed = new Set();
  const ck = (x, z) => `${x},${z}`;
  const claim = (x0, x1, z0, z1) => { for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) claimed.add(ck(x, z)); };
  const free = (x, z) => !claimed.has(ck(x, z));
  const flat = (x, z) => rockAt(x, z) && !isRim(x, z) && topAt(x, z) === 0;
  const sand = { limestone: m.sandstone };
  features.buildings = [];

  // ---------- tower: plaster with sandstone plinth, chiseled quoins, string courses and lit windows ----------
  const T = TOWER;
  for (let y = 0; y <= T.walls; y++) for (let z = T.z - T.half; z <= T.z + T.half; z++) for (let x = T.x - T.half; x <= T.x + T.half; x++) {
    const ox = Math.abs(x - T.x), oz = Math.abs(z - T.z);
    const wall = ox === T.half || oz === T.half;
    if (y === 0 || y === T.walls) { set(x, y, z, y === 0 ? m.smoothstone : m.chiseled); continue; }
    if (!wall) { set(x, y, z, m.air); continue; }
    let v = m.plaster;
    if (ox === T.half && oz === T.half) v = y % 2 ? m.chiseled : m.smoothstone;
    else if (y <= 2) v = m.sandstone;
    else if (y === 8) v = m.smoothstone;
    else if ((x === T.x || z === T.z) && y >= 4 && y % 4 !== 0 && y < T.walls - 1) v = m.window;
    set(x, y, z, v);
  }
  // Door to the patio, on the +z face.
  for (let y = 1; y <= 3; y++) set(T.x, y, T.z + T.half, m.air);
  set(T.x, 4, T.z + T.half, m.chiseled);
  // Belfry: corner piers and side piers, three open cells per face, a bell-lantern inside.
  for (let y = T.walls + 1; y <= T.belfry; y++) for (let z = T.z - T.half; z <= T.z + T.half; z++) for (let x = T.x - T.half; x <= T.x + T.half; x++) {
    const ox = Math.abs(x - T.x), oz = Math.abs(z - T.z);
    if (ox !== T.half && oz !== T.half) continue;
    const pier = ox >= 2 && oz >= 2;
    if (y === T.belfry) set(x, y, z, m.smoothstone);
    else if (pier) set(x, y, z, ox === T.half && oz === T.half ? m.chiseled : m.plaster);
  }
  set(T.x, T.walls + 1, T.z, m.lantern);
  set(T.x, T.walls + 2, T.z, m.gold);
  // Cornice (9×9 ring) over the belfry, dark roof slabs stepping in, corner pinnacles with gold.
  for (let z = T.z - T.half - 1; z <= T.z + T.half + 1; z++) for (let x = T.x - T.half - 1; x <= T.x + T.half + 1; x++) {
    const outer = Math.abs(x - T.x) === T.half + 1 || Math.abs(z - T.z) === T.half + 1;
    set(x, T.roof, z, outer ? m.chiseled : m.roof);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = T.x + sx * (T.half + 1), z = T.z + sz * (T.half + 1);
    set(x, T.roof + 1, z, m.chiseled);
    set(x, T.roof + 2, z, m.chiseled);
    set(x, T.roof + 3, z, m.gold);
  }
  // Dormers on the four sides of the spire base (2-cell gables of roof).
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    set(T.x + dx * 3, T.roof + 1, T.z + dz * 3, m.window);
    set(T.x + dx * 3, T.roof + 2, T.z + dz * 3, m.roof);
    set(T.x + dx * 2, T.roof + 2, T.z + dz * 2, m.roof);
  }
  const spire = place(kit.spire({ radius: 1, height: 18, kind: "roof", tip: "gold", tipHeight: 2 }),
    { x: T.x, y: T.roof + 1, z: T.z });
  // Broach: the spire grows out of a stepped skirt (5×5 without corners, then a cross), and its needle passes through
  // a cross-shaped collar and a gold apple, so the outline tapers 9 → 5 → 3 → 1 instead of a box with a stick on top.
  for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
    if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
    if (!get(T.x + dx, T.roof + 1, T.z + dz)) set(T.x + dx, T.roof + 1, T.z + dz, m.roof);
  }
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) b.putInAir(T.x + dx, T.roof + 3, T.z + dz, m.roof);
  for (let y = T.roof + 11; y <= T.roof + 12; y++) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) b.putInAir(T.x + dx, y, T.z + dz, m.roof);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) b.putInAir(T.x + dx, T.roof + 14, T.z + dz, m.gold);
  features.spire = spire;
  features.tower = { x: T.x, z: T.z, half: T.half, roof: T.roof };
  claim(T.x - T.half - 2, T.x + T.half + 2, T.z - T.half - 2, T.z + T.half + 2);

  // ---------- wing: loggia of span-5 arches on the patio face and the east end, upper floor, gable roof ----------
  const W = WING;
  box(W.x0, W.x1, 0, 0, W.z0, W.z1, m.smoothstone);
  const loggia = kit.arch({ span: 5, height: 2, kind: "limestone", keystone: "chiseled" });
  const frontCenters = [];
  for (let c = W.x0 + 3; c + 3 <= W.x1; c += 6) {
    place(loggia, { x: c, y: 1, z: W.z1, rotation: 0 }, { allowOverlap: true, remap: sand });
    frontCenters.push(c);
  }
  for (let c = W.z0 + 3; c + 3 <= W.z1; c += 6) place(loggia, { x: W.x1, y: 1, z: c, rotation: 270 }, { allowOverlap: true, remap: sand });
  // Inner wall two cells in, windows in alternate bays and a door in the middle one; back and west walls closed.
  for (let y = 1; y < W.floor; y++) {
    for (let x = W.x0; x <= W.x1 - 2; x++) {
      const bay = frontCenters.findIndex((c) => Math.abs(x - c) <= 1);
      const door = bay === 1 && y <= 3;
      set(x, y, W.z1 - 2, door ? m.air : bay >= 0 && y >= 3 && y <= 6 ? m.window : m.plaster);
      set(x, y, W.z0, y <= 1 ? m.sandstone : bay >= 0 && y >= 3 && y <= 6 && bay !== 1 ? m.window : m.plaster);
    }
    for (let z = W.z0; z <= W.z1 - 2; z++) set(W.x1 - 2, y, z, z === W.z0 + 2 && y >= 3 && y <= 6 ? m.window : m.plaster);
  }
  box(W.x0, W.x1, W.floor, W.floor, W.z0, W.z1, m.smoothstone);
  for (let x = W.x0; x <= W.x1; x++) for (const z of [W.z0, W.z1]) set(x, W.floor, z, m.chiseled);
  for (let z = W.z0; z <= W.z1; z++) set(W.x1, W.floor, z, m.chiseled);
  // Upper floor: plaster with oak posts every 3 cells and windows between them.
  for (let y = W.floor + 1; y < W.roof; y++) {
    for (let x = W.x0; x <= W.x1; x++) for (const z of [W.z0, W.z1]) {
      const post = (x - W.x0) % 3 === 0;
      set(x, y, z, post ? m.oak : y === W.floor + 2 && (x - W.x0) % 3 === 2 ? m.window : m.plaster);
    }
    for (let z = W.z0; z <= W.z1; z++) set(W.x1, y, z, z === W.z0 || z === W.z1 ? m.oak : y === W.floor + 2 && z === W.z0 + 3 ? m.window : m.plaster);
  }
  place(kit.gableRoof({ span: 7, length: W.x1 - W.x0 + 1, overhang: 1, kind: "roof", ridge: "roof", gable: "plaster" }),
    { x: (W.x0 + W.x1) / 2, y: W.roof, z: (W.z0 + W.z1) / 2 }, { allowOverlap: true });
  features.buildings.push({ name: "ala", top: W.roof + 3 });
  claim(W.x0 - 1, W.x1 + 2, W.z0 - 1, W.z1 + 1);

  // ---------- patio of sandstone and smoothstone, fountain, canal and the long fall to the east ----------
  const P = { x0: W.x0 - 2, x1: W.x1, z0: W.z1 + 1, z1: 12 };
  for (let z = P.z0; z <= P.z1; z++) for (let x = P.x0; x <= P.x1; x++) {
    if (!flat(x, z)) continue;
    const d = Math.hypot(x - FOUNTAIN.x, z - FOUNTAIN.z);
    set(x, 0, z, Math.round(d) % 3 === 0 ? m.chiseled : (x + z) % 2 === 0 ? m.sandstone : m.smoothstone);
  }
  claim(P.x0, P.x1, P.z0, P.z1);
  for (const [dx, dz] of disc(FOUNTAIN.r)) {
    const x = FOUNTAIN.x + dx, z = FOUNTAIN.z + dz;
    const rim = Math.hypot(dx, dz) > FOUNTAIN.r - 1;
    set(x, 0, z, rim ? m.chiseled : m.water);
    if (rim) set(x, 1, z, m.smoothstone);
  }
  set(FOUNTAIN.x, 1, FOUNTAIN.z, m.chiseled);
  set(FOUNTAIN.x, 2, FOUNTAIN.z, m.chiseled);
  set(FOUNTAIN.x, 3, FOUNTAIN.z, m.water);
  for (const [dx, dz] of b.neighbors) set(FOUNTAIN.x + dx, 2, FOUNTAIN.z + dz, m.water);
  // Canal: two lanes from the fountain rim to the east edge, banks of smoothstone, then the fall.
  let fall = null;
  {
    const lanes = [FOUNTAIN.z, FOUNTAIN.z + 1];
    const ends = [];
    for (const z of lanes) {
      let x = FOUNTAIN.x + FOUNTAIN.r - 1;
      set(x, 1, z, m.air);
      for (; rockAt(x, z); x++) {
        if (isRim(x, z)) { set(x, -1, z, m.water); set(x, 0, z, m.water); } else set(x, 0, z, m.water);
        for (let y = 1; y <= 3; y++) if (get(x, y, z) && vegetation.has(get(x, y, z))) set(x, y, z, m.air);
      }
      ends.push(x);
    }
    for (let x = FOUNTAIN.x + FOUNTAIN.r; x < Math.max(...ends); x++) for (const z of [lanes[0] - 1, lanes[1] + 1]) {
      if (flat(x, z)) { set(x, 0, z, m.smoothstone); if ((x & 3) === 0) set(x, 1, z, m.chiseled); }
      claimed.add(ck(x, z));
    }
    for (const z of lanes) for (let x = FOUNTAIN.x; x < Math.max(...ends); x++) claimed.add(ck(x, z));
    const lanesFall = lanes.map((z, i) => [ends[i], z]);
    // Clear the vines that hang where the fall goes, then hang it from the ledge level.
    for (const [x, z] of lanesFall) for (let y = 2; y >= profile.floorY - 2; y--) if (vegetation.has(get(x, y, z))) set(x, y, z, m.air);
    fall = { lanes: [], length: 17, top: -1 };
    for (const [x, z] of lanesFall) {
      const f = b.waterfall([x, -1, z], 17);
      features.waterfalls.pop();
      fall.lanes.push(...f.lanes);
    }
    features.waterfalls.push(fall);
  }

  // Patio walls (low, sandstone) with an arched gate on the front and lantern posts at the corners.
  const lowWall = kit.wall({ length: 1, height: 2, kind: "limestone", cap: "smoothstone" });
  const wallAt = (x, z) => {
    if (!flat(x, z) || get(x, 0, z) === m.water || get(x, 1, z)) return;
    place(lowWall, { x, y: 1, z }, { remap: sand });
  };
  const gateX = FOUNTAIN.x;
  for (let x = P.x0; x <= P.x1; x++) if (Math.abs(x - gateX) > 3) wallAt(x, P.z1);
  for (let z = P.z0 + 1; z < P.z1; z++) if (Math.abs(z - FOUNTAIN.z) > 2) wallAt(P.x0, z);
  for (let z = P.z0 + 2; z < P.z1; z++) if (z < FOUNTAIN.z - 1 || z > FOUNTAIN.z + 2) wallAt(P.x1, z);
  place(kit.arch({ span: 5, height: 1, kind: "limestone", keystone: "chiseled" }), { x: gateX, y: 1, z: P.z1, rotation: 0 },
    { allowOverlap: true, remap: sand });
  set(gateX, 8, P.z1, m.lantern);
  for (const [x, z] of [[P.x0, P.z1], [P.x1, P.z1], [P.x0, P.z0]]) {
    if (!flat(x, z)) continue;
    // On a wall the lantern sits on its cap; elsewhere on a two-cell sandstone post.
    if (get(x, 2, z)) b.lantern(x, 3, z, 0); else { set(x, 1, z, m.sandstone); b.lantern(x, 2, z, 1, m.sandstone); }
  }
  claim(P.x0 - 1, P.x1 + 1, P.z1, P.z1 + 1);

  // ---------- paths: sandstone from the gate to the front edge, and from the tower to the west edge ----------
  const pave = (x, z, value) => { if (flat(x, z) && free(x, z) && !get(x, 1, z)) { set(x, 0, z, value); claimed.add(ck(x, z)); } };
  for (let z = P.z1 + 1; rockAt(gateX, z); z++) for (let x = gateX - 1; x <= gateX + 1; x++) pave(x, z, x === gateX ? m.sandstone : m.smoothstone);
  for (let x = T.x - T.half - 1; rockAt(x, T.z + T.half + 2); x--) for (let z = T.z + T.half + 1; z <= T.z + T.half + 3; z++) {
    pave(x, z, z === T.z + T.half + 2 ? m.sandstone : m.cobble);
  }
  for (let z = T.z + T.half + 1; z <= P.z0; z++) for (let x = T.x - 1; x <= T.x + 1; x++) pave(x, z, x === T.x ? m.sandstone : m.smoothstone);

  // ---------- parterre: a formal garden of hedges around a gold-topped obelisk, front left ----------
  {
    const G = { x0: -18, x1: -8, z0: 2, z1: 12 };
    const cx = (G.x0 + G.x1) / 2, cz = (G.z0 + G.z1) / 2;
    for (let z = G.z0; z <= G.z1; z++) for (let x = G.x0; x <= G.x1; x++) {
      if (!flat(x, z) || !free(x, z) || distanceAt(x, z) < 2) continue;
      const dx = Math.abs(x - cx), dz = Math.abs(z - cz);
      const border = x === G.x0 || x === G.x1 || z === G.z0 || z === G.z1;
      const walk = dx === 0 || dz === 0 || (dx === dz && dx <= 3);
      if (dx <= 1 && dz <= 1) { set(x, 0, z, m.sandstone); continue; }
      if (walk) { set(x, 0, z, m.sandstone); continue; }
      if (border) { set(x, 1, z, m.leaves); if ((x + z) % 4 === 0) set(x, 2, z, m.leaves); continue; }
      // Beds: blossoms inside low hedges, alternating pink and white-green.
      const ring = Math.max(dx, dz);
      if (ring === 4 || ring === 2) set(x, 1, z, m.leaves);
      else set(x, 1, z, ring === 3 ? m.cherry : hash(x, z, 190) > 0.5 ? m.cherry : m.leaves);
    }
    set(cx, 1, cz, m.chiseled); set(cx, 2, cz, m.smoothstone); set(cx, 3, cz, m.smoothstone); set(cx, 4, cz, m.gold);
    for (const [dx, dz] of [[2, 2], [-2, 2], [2, -2], [-2, -2]]) if (flat(cx + dx, cz + dz)) b.lantern(cx + dx, 1, cz + dz, 1, m.sandstone);
    claim(G.x0 - 1, G.x1 + 1, G.z0 - 1, G.z1 + 1);
    features.parterre = G;
  }

  // ---------- garden: cherries, conifers, round trees, hedges and blossoms ----------
  const roomy = (x, z, r) => {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const tx = x + dx, tz = z + dz;
      const near = Math.abs(dx) <= 1 && Math.abs(dz) <= 1;
      if (near && (!flat(tx, tz) || distanceAt(tx, tz) < 2 || !free(tx, tz))) return false;
      if (!rockAt(tx, tz)) return false;
      for (let y = 1; y <= 10; y++) if (get(tx, y, tz)) return false;
    }
    return true;
  };
  const spots = [];
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) if (flat(x, z)) spots.push([x, z]);
  spots.sort(([ax, az], [bx, bz]) => hash(ax, az, 171) - hash(bx, bz, 171));
  const planted = [];
  for (const [x, z] of spots) {
    if (planted.length >= 30) break;
    if (planted.some(([px, pz]) => Math.hypot(px - x, pz - z) < 4.6)) continue;
    const pick = hash(x, z, 172);
    // Conifers gather at the back (behind the tower), cherries in front, a few round oaks between.
    const back = x + z < -6;
    const kind = back ? (pick < 0.75 ? "conifer" : "round") : pick < 0.55 ? "cherry" : pick < 0.8 ? "round" : "conifer";
    const r = kind === "conifer" ? 1 : 2;
    if (!roomy(x, z, r)) continue;
    if (kind === "conifer") b.conifer(x, 1, z, 9 + Math.floor(hash(x, z, 173) * 4));
    else if (kind === "cherry") b.roundTree(x, 1, z, 4 + Math.floor(hash(x, z, 174) * 2), 3, { code: m.cherry });
    else b.roundTree(x, 1, z, 5 + Math.floor(hash(x, z, 175) * 2), 3);
    planted.push([x, z]);
    claim(x - 1, x + 1, z - 1, z + 1);
  }
  // Hedges hugging the patio walls and blossoms on the free grass.
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (!flat(x, z) || !free(x, z) || get(x, 1, z)) continue;
    const cap = get(x, 0, z);
    if (cap !== m.grass && cap !== m.moss) continue;
    const nearWall = b.neighbors.some(([dx, dz]) => get(x + dx, 2, z + dz) === m.smoothstone && get(x + dx, 1, z + dz) === m.sandstone);
    const bloom = noise(x, z, 4, 180);
    if (nearWall && hash(x, z, 181) > 0.2) { set(x, 1, z, m.leaves); if (hash(x, z, 182) > 0.6) set(x, 2, z, m.leaves); }
    else if (bloom > 0.76 && hash(x, z, 183) > 0.35) set(x, 1, z, m.cherry);
    else if (bloom < 0.16 && hash(x, z, 184) > 0.5) set(x, 1, z, m.leaves);
  }

  // ---------- ivy on the tower and the wing ----------
  for (let z = T.z - T.half; z <= T.z + T.half; z++) for (const x of [T.x - T.half - 1]) {
    if (noise(x, z, 3, 200) > 0.5) b.hangVines(x, 6 + Math.floor(hash(x, z, 201) * 6), z, 4 + Math.floor(hash(z, x, 202) * 5));
  }
  for (let x = T.x - T.half; x <= T.x + T.half; x++) {
    if (noise(x, 9, 3, 203) > 0.55) b.hangVines(x, 5 + Math.floor(hash(x, 1, 204) * 5), T.z - T.half - 1, 3 + Math.floor(hash(x, 2, 205) * 4));
  }
  for (let x = W.x0; x <= W.x1; x++) {
    if (noise(x, 4, 3, 206) > 0.6) b.hangVines(x, W.floor, W.z0 - 1, 2 + Math.floor(hash(x, 3, 207) * 5));
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
