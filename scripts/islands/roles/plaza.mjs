// N1: plaza, the team hub ("nudo"). A small round plaza island between Main and the agents of a team: light stone in
// rings around a two-tier fountain (pool, pedestal, upper basin, jet and a lantern on top), four paths on the axes, a
// canal on the front path that falls off the edge as a waterfall with mist, four lantern pillars of 2×2 on the
// diagonals, four round trees (two cherry blossoms), a clipped hedge ring broken at the paths, flowers toward the rim,
// four benches facing the fountain, over a smooth limestone belly. The lowest island of the hierarchy (Main > agents >
// hub): 30×30, about 7 cells over the floor. Nothing that rises 2 or more over the plaza is thinner than 2×2.
import { material as m } from "../../../ui/src/scene/baked/grid.mjs";
import { createBuilder } from "../builder.mjs";
import { roleTerrain } from "../terrain.mjs";

export const PLAZA = Object.freeze({ x: 0, z: 0, pool: 4.4, water: 3.6, inner: 5.5, mid: 8, outer: 9.5, hedge: 10.5, pillar: 5, tree: 8 });

export const profile = {
  maxY: 20, floorY: -30,
  shape: { n: 2, rx: 12.8, rz: 12.8, coast: 0.02 },
  relief: "flat",
  // A smooth limestone bowl, shallow and round, like the refugio's.
  underside: { depth: 12, edge: 3, exponent: 0.8, reach: 11, lobes: 0, noise: 1 },
  strata: [m.limestone, m.limestone, m.shale, m.limestone, m.limestone],
  soil: m.earth,
  cap: { code: m.grass, alt: m.grass, altPct: 0 },
  rim: { ledge: false, vinesPct: 0.12, vineLen: [2, 5] },
  drips: { count: 8, len: [4, 16], minR: 0.05, maxR: 0.6, spacing: 3.5 },
  roots: { count: 0, len: [4, 6] },
  dripCore: m.limestone,
  dripMoss: 0.08,
  mossPct: 0.04,
  curtains: 1,
  bowl: m.limestone,
};

export function compose(seed, plant) {
  const t = roleTerrain(seed, { ...profile, width: plant.width, depth: plant.depth });
  const { grid, masks, helpers } = t;
  const { hash } = helpers;
  const { rockAt, distanceAt } = masks;
  const b = createBuilder(grid, "plaza", hash);
  const { get, set, box, features } = b;
  const P = PLAZA;
  const dist = (x, z) => Math.hypot(x - P.x, z - P.z);
  const cells = [];
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) if (rockAt(x, z)) cells.push([x, z]);

  // ---------- the white rim: light stone on the edge, the upper band of the bowl repainted ----------
  for (const [x, z] of t.features.border) set(x, 0, z, hash(x, z, 800) > 0.25 ? m.smoothstone : m.ashlar);
  for (const [x, z] of t.features.rock) {
    if (distanceAt(x, z) >= 2.5) continue;
    for (let y = -4; y < 0; y++) {
      const v = get(x, y, z);
      if (v !== m.earth && v !== m.grass && v !== m.moss) continue;
      const open = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => !get(x + dx, y, z + dz));
      if (open) set(x, y, z, m.limestone);
    }
  }

  // ---------- the plaza in rings: pool, chiseled, smooth stone with ashlar, cobble, then the lawn ----------
  for (const [x, z] of cells) {
    if (distanceAt(x, z) < 1.5) continue;
    const d = dist(x, z);
    if (d <= P.pool) set(x, 0, z, m.chiseled);
    else if (d <= P.inner) set(x, 0, z, m.chiseled);
    else if (d <= P.mid) set(x, 0, z, hash(x, z, 810) > 0.2 ? m.smoothstone : m.ashlar);
    else if (d <= P.outer) set(x, 0, z, hash(x, z, 811) > 0.12 ? m.cobble : m.smoothstone);
  }
  // Four paths of 3 on the axes, out to the rim (the +z one is the canal's).
  for (const [x, z] of cells) {
    if (distanceAt(x, z) < 1.5 || dist(x, z) <= P.inner) continue;
    const onX = Math.abs(z) <= 1, onZ = Math.abs(x) <= 1;
    if (!onX && !onZ) continue;
    set(x, 0, z, hash(x, z, 812) > 0.22 ? m.smoothstone : m.ashlar);
  }
  // Cobble edging along the paths where they cross the lawn.
  for (const [x, z] of cells) {
    if (distanceAt(x, z) < 1.5 || dist(x, z) <= P.outer || get(x, 0, z) !== m.grass) continue;
    if ((Math.abs(z) === 2 && Math.abs(x) >= 3) || (Math.abs(x) === 2 && Math.abs(z) >= 3)) {
      if (hash(x, z, 813) > 0.45) set(x, 0, z, m.cobble);
    }
  }

  // ---------- fountain: pool, pedestal, upper basin, jet and lantern ----------
  const spill = (x, d) => (x === -1 || x === 0) && d > P.water;
  for (let dz = -5; dz <= 5; dz++) for (let dx = -5; dx <= 5; dx++) {
    const x = P.x + dx, z = P.z + dz;
    const d = Math.hypot(dx, dz);
    if (d > P.pool || !rockAt(x, z)) continue;
    set(x, 0, z, m.chiseled);
    if (d <= P.water) set(x, 1, z, m.water);
    else set(x, 1, z, dz > 0 && spill(dx, d) ? m.water : m.slatework);
  }
  // Pedestal 3×3 (y = 1..2) and upper basin 5×5 at y = 3 with water in the middle 3×3.
  box(-1, 1, 1, 2, -1, 1, m.ashlar);
  for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
    const rim = Math.abs(dx) === 2 || Math.abs(dz) === 2;
    set(dx, 3, dz, rim ? m.smoothstone : m.water);
  }
  set(0, 4, 0, m.water);
  set(0, 5, 0, m.lantern);
  features.lanterns.push([0, 5, 0]);
  // Overflow: four trickles from the basin rim down to the pool.
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) set(dx, 2, dz, m.water);
  features.fountain = { x: P.x, z: P.z };

  // ---------- canal on the +z path: a recessed water strip with curbs, falling off the rim ----------
  const lanes = [-1, 0];
  const zEdge = (x) => { let e = 0; for (let z = 0; z < grid.minZ + grid.depth; z++) if (rockAt(x, z)) e = z; return e; };
  const z0 = Math.max(...lanes.map(zEdge));
  for (const x of lanes) {
    for (let z = 5; z <= z0; z++) {
      if (!rockAt(x, z)) { set(x, -1, z, m.limestone); }
      set(x, 0, z, m.water);
    }
  }
  for (const x of [-2, 1]) {
    for (let z = 5; z <= z0; z++) {
      if (!rockAt(x, z) || distanceAt(x, z) < 1) continue;
      set(x, 0, z, m.smoothstone);
      set(x, 1, z, hash(x, z, 814) > 0.2 ? m.smoothstone : m.ashlar);
    }
  }
  b.waterfall([lanes[0], 0, z0 + 1], 16, 2);

  // ---------- four lantern pillars of 2×2 on the diagonals ----------
  features.pillars = [];
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const x0 = sx > 0 ? P.pillar : -P.pillar - 1, z0p = sz > 0 ? P.pillar : -P.pillar - 1;
    box(x0, x0 + 1, 1, 2, z0p, z0p + 1, m.slatework);
    box(x0, x0 + 1, 3, 3, z0p, z0p + 1, m.lantern);
    for (let k = 0; k < 4; k++) features.lanterns.push([x0 + (k & 1), 3, z0p + (k >> 1)]);
    features.pillars.push([x0, z0p]);
  }

  // ---------- hedge ring, flowers toward the rim, benches ----------
  for (const [x, z] of cells) {
    if (distanceAt(x, z) < 1.2 || get(x, 1, z) || get(x, 0, z) !== m.grass && get(x, 0, z) !== m.cobble && get(x, 0, z) !== m.smoothstone) continue;
    const d = dist(x, z);
    if (Math.abs(d - P.hedge) <= 0.55 && Math.abs(x) > 2 && Math.abs(z) > 2 && get(x, 0, z) === m.grass) set(x, 1, z, m.hedge);
    else if (d > P.hedge + 0.6 && get(x, 0, z) === m.grass && helpers.noise(x, z, 2.2, 815) > 0.4) set(x, 0, z, m.flowers);
  }
  // Four flower beds in the cobble ring, lens-shaped and edged with a low hedge, between the paths and the trees.
  features.beds = 0;
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    for (let dz = -3; dz <= 3; dz++) for (let dx = -4; dx <= 4; dx++) {
      const x = sx * 4 + dx, z = sz * 8 + dz;
      if (!rockAt(x, z) || get(x, 1, z) || get(x, 0, z) === m.water || get(x, 0, z) === m.grass || get(x, 0, z) === m.chiseled) continue;
      const d = (dx / 2.9) ** 2 + (dz / 1.4) ** 2;
      if (d <= 0.55) set(x, 0, z, m.flowers);
      else if (d <= 1.15) set(x, 1, z, m.hedge);
    }
    features.beds++;
  }
  features.benches = 0;
  for (const [cx, cz] of [[6, 2], [6, -2], [-6, 2], [-6, -2]]) {
    // A bench of 3 along z, two cells from the x axis path, facing the fountain.
    const zs = cz > 0 ? [cz, cz + 1, cz + 2] : [cz - 2, cz - 1, cz];
    for (const z of zs) if (rockAt(cx, z) && !get(cx, 1, z)) set(cx, 1, z, m.oak);
    features.benches++;
  }

  // ---------- four round trees on the diagonals (two cherry blossoms), over the hedge ring ----------
  const kinds = { "1,1": m.leaves, "-1,-1": m.leaves, "-1,1": m.cherry, "1,-1": m.cherry };
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const x = sx * P.tree, z = sz * P.tree;
    if (!rockAt(x, z)) throw new Error(`island.plaza: el árbol no apoya en ${x},${z}`);
    b.roundTree(x, 1, z, 5, 2, { code: kinds[`${sx},${sz}`], salt: 160 + (sx + 1) * 3 + (sz + 1) });
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
