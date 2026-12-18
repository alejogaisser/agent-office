// F8b: puesto (exploración). Un bosque denso de coníferas oscuras con algunos robles, sobre un relieve suave de musgo,
// y una atalaya de troncos que asoma por encima del dosel: cuatro postes con riostras escalonadas, escalera, plataforma
// de roble con baranda, garita con ventanas y techo a cuatro aguas con baliza. Claro con fogata y bancos de troncos,
// sendero de tierra, rocas con musgo y troncos caídos. Panza con raíces largas. El frente mira a +x+z.
import { material as m } from "../../../ui/src/scene/baked/grid.mjs";
import { disc } from "../../citadel/terrain.mjs";
import { createBuilder } from "../builder.mjs";
import { roleTerrain } from "../terrain.mjs";

export const TOWER = Object.freeze({ x: 2, z: -4, half: 2, platform: 19, hut: 4, roof: 24 });
const CLEARING = { x: 3, z: 1, r: 7 };

export const profile = {
  maxY: 44, floorY: -26,
  shape: { n: 2.1, rx: 19, rz: 23, coast: 0.09 },
  relief: { shelves: [{ x: -8, z: -12, rx: 8, rz: 7, h: 1 }, { x: -9, z: -13, rx: 4.5, rz: 4, h: 2 }, { x: 9, z: 12, rx: 5, rz: 5, h: 1 }] },
  underside: { depth: 22, edge: 3, exponent: 1.3, reach: 14, lobes: 4, lobeAmp: 5, lobeSigma: 3, noise: 5 },
  strata: [m.earth, m.shale, m.earth, m.slate, m.earth, m.shale],
  soil: m.earth,
  cap: { code: m.moss, alt: m.grass, altPct: 0.35 },
  rim: { ledge: true, vinesPct: 0.45, vineLen: [3, 11] },
  drips: { count: 16, len: [5, 21], minR: 0.25, maxR: 1, spacing: 4.5 },
  roots: { count: 22, len: [8, 16] },
  dripMoss: 0.6,
  mossPct: 0.45,
  curtains: 0.55,
};

export function compose(seed, plant) {
  const t = roleTerrain(seed, { ...profile, width: plant.width, depth: plant.depth });
  const { grid, masks, helpers } = t;
  const { hash, noise } = helpers;
  const { rockAt, isRim, topAt, distanceAt } = masks;
  const b = createBuilder(grid, "puesto", hash);
  const { get, set, box, features } = b;
  const claimed = new Set();
  const ck = (x, z) => `${x},${z}`;
  const claim = (x0, x1, z0, z1) => { for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) claimed.add(ck(x, z)); };
  const free = (x, z) => !claimed.has(ck(x, z));
  const ground = (x, z) => rockAt(x, z) && !isRim(x, z);
  features.buildings = [];

  // ---------- watchtower: log posts, stepped oak braces, ladder, oak platform with railing, hut, hip roof, beacon ----------
  const T = TOWER;
  for (let z = T.z - T.half - 1; z <= T.z + T.half + 1; z++) for (let x = T.x - T.half - 1; x <= T.x + T.half + 1; x++) {
    if (!ground(x, z) || topAt(x, z) !== 0) throw new Error(`island.puesto: la atalaya no apoya en el piso en ${x},${z}`);
  }
  const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz]) => [T.x + sx * T.half, T.z + sz * T.half]);
  for (const [x, z] of corners) {
    set(x, 0, z, m.cobble);
    for (let y = 1; y < T.platform; y++) set(x, y, z, m.log);
  }
  // Braces: on each face a zigzag that climbs 2 cells per sideways step (3-cell columns that overlap by one), from post to post, every storey of 8.
  const faces = [
    { a: corners[0], b: corners[1] }, { a: corners[1], b: corners[3] }, { a: corners[3], b: corners[2] }, { a: corners[2], b: corners[0] },
  ];
  for (const [fi, { a, b: bb }] of faces.entries()) {
    const dx = Math.sign(bb[0] - a[0]), dz = Math.sign(bb[1] - a[1]);
    const span = Math.abs(bb[0] - a[0]) + Math.abs(bb[1] - a[1]);
    for (let storey = 0; storey < 2; storey++) {
      const y0 = 2 + storey * 8;
      const flip = (storey + fi) % 2 === 1;
      for (let s = 0; s <= span; s++) {
        const k = flip ? span - s : s;
        const x = a[0] + dx * k, z = a[1] + dz * k;
        for (const yy of [y0 + s * 2, y0 + s * 2 + 1, y0 + s * 2 + 2]) if (yy < T.platform && !get(x, yy, z)) set(x, yy, z, m.oak);
      }
      // A horizontal girt at the top of each brace.
      for (let s = 1; s < span; s++) set(a[0] + dx * s, y0 + span * 2 + 1, a[1] + dz * s, m.log);
    }
  }
  // Ladder on the front (+z) face, one cell out, with rungs every cell up to the platform.
  const ladderX = T.x, ladderZ = T.z + T.half + 1;
  for (let y = 1; y < T.platform; y++) set(ladderX, y, ladderZ, m.oak);
  set(ladderX, 0, ladderZ, m.cobble);
  // Platform 7×7 of oak with timber joists, overhanging the posts by one.
  const P = T.half + 1;
  for (let z = T.z - P; z <= T.z + P; z++) for (let x = T.x - P; x <= T.x + P; x++) set(x, T.platform, z, m.oak);
  for (let z = T.z - P; z <= T.z + P; z++) for (const x of [T.x - P, T.x + P]) set(x, T.platform - 1, z, m.timber);
  // Railing: posts at corners and middles, a rail on top, open gaps between.
  for (let z = T.z - P; z <= T.z + P; z++) for (let x = T.x - P; x <= T.x + P; x++) {
    const edge = Math.abs(x - T.x) === P || Math.abs(z - T.z) === P;
    if (!edge) continue;
    const post = (Math.abs(x - T.x) === P && Math.abs(z - T.z) === P) || x === T.x || z === T.z;
    if (post) set(x, T.platform + 1, z, m.log);
    set(x, T.platform + 2, z, m.timber);
  }
  set(ladderX, T.platform + 1, T.z + P, m.air);
  set(ladderX, T.platform + 2, T.z + P, m.air);
  // Hut: 5×5 of logs with three windows per side, door to the ladder side.
  const hy0 = T.platform + 1, hy1 = T.platform + T.hut;
  for (let y = hy0; y <= hy1; y++) for (let z = T.z - T.half; z <= T.z + T.half; z++) for (let x = T.x - T.half; x <= T.x + T.half; x++) {
    const ox = Math.abs(x - T.x), oz = Math.abs(z - T.z);
    if (ox < T.half && oz < T.half) continue;
    const corner = ox === T.half && oz === T.half;
    set(x, y, z, corner ? m.log : y === hy0 || y === hy1 ? m.oak : m.window);
  }
  for (let y = hy0; y <= hy0 + 1; y++) set(T.x, y, T.z + T.half, m.air);
  // Hip roof of timber shingles stepping in from a 9×9 eave, a lantern beacon and a slatework finial.
  const R = T.half + 1;
  let ry = T.roof;
  for (let r = R; r >= 0; r--, ry++) {
    for (let z = T.z - r; z <= T.z + r; z++) for (let x = T.x - r; x <= T.x + r; x++) {
      const rim = Math.abs(x - T.x) === r || Math.abs(z - T.z) === r;
      set(x, ry, z, r === R && rim ? m.timber : m.roof);
    }
  }
  set(T.x, ry, T.z, m.lantern);
  set(T.x, ry + 1, T.z, m.slatework);
  features.watchtower = { x: T.x, z: T.z, half: T.half, platform: T.platform, top: ry + 1 };
  features.buildings.push({ name: "atalaya", top: ry + 1 });
  claim(T.x - P - 1, T.x + P + 1, T.z - P - 1, T.z + P + 1);

  // ---------- clearing: campfire, log benches, a lean-to of logs and a woodpile ----------
  const C = CLEARING;
  for (const [dx, dz] of disc(C.r)) claimed.add(ck(C.x + dx, C.z + dz));
  {
    const fx = C.x + 1, fz = C.z + 2;
    for (const [dx, dz] of disc(1)) set(fx + dx, 0, fz + dz, Math.abs(dx) + Math.abs(dz) ? m.cobble : m.lantern);
    set(fx, 1, fz, m.lantern);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) set(fx + dx, 1, fz + dz, m.cobble);
    // Benches: logs lying along x and z.
    for (let k = -1; k <= 1; k++) { set(fx + k, 1, fz + 3, m.log); set(fx - 3, 1, fz + k, m.log); set(fx + 3, 1, fz + k, m.log); }
    // Woodpile against the tower footing.
    box(T.x + P + 1, T.x + P + 2, 1, 2, T.z - 1, T.z + 1, m.log);
    features.campfire = [fx, 1, fz];
  }

  // ---------- earth path from the front edge to the clearing and on to the ladder ----------
  const trail = [];
  {
    let x = 9, z = 22;
    while (!ground(x, z) && z > 0) z--;
    for (let guard = 0; guard < 80; guard++) {
      const tx = T.x, tz = T.z + P + 2;
      if (x === tx && z === tz) break;
      if (Math.abs(tz - z) > Math.abs(tx - x) || hash(x, z, 600) > 0.6) z += Math.sign(tz - z) || 0; else x += Math.sign(tx - x);
      if (Math.sign(tz - z) === 0 && Math.sign(tx - x) === 0) break;
      for (const [ox, oz] of [[0, 0], [1, 0]]) {
        const px = x + ox, pz = z + oz;
        if (!ground(px, pz) || get(px, topAt(px, pz) + 1, pz)) continue;
        set(px, topAt(px, pz), pz, hash(px, pz, 601) > 0.8 ? m.cobble : m.earth);
        claimed.add(ck(px, pz));
        trail.push([px, pz]);
      }
    }
  }
  features.trail = trail;

  // ---------- the forest: conifers in a dense irregular stand, oaks between, ferns, boulders, fallen logs ----------
  const spots = [];
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (ground(x, z) && free(x, z) && distanceAt(x, z) >= 1.5) spots.push([x, z]);
  }
  spots.sort(([ax, az], [bx, bz]) => hash(ax, az, 610) - hash(bx, bz, 610));
  const planted = [];
  const clear = (x, y, z, r, h) => {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) for (let yy = y; yy < y + h; yy++) {
      const v = get(x + dx, yy, z + dz);
      if (v && v !== m.pine && v !== m.leaves) return false;
    }
    return true;
  };
  for (const [x, z] of spots) {
    if (planted.some(([px, pz]) => Math.hypot(px - x, pz - z) < 4)) continue;
    const y = topAt(x, z) + 1;
    if (get(x, y, z)) continue;
    const conifer = hash(x, z, 611) < 0.74;
    // Taller near the middle of the stand, shorter at the rim; the tallest stay well under the tower.
    const reach = Math.min(1, distanceAt(x, z) / 8);
    if (conifer) {
      const giant = hash(x, z, 616) > 0.88;
      const h = giant ? 15 + Math.floor(hash(x, z, 617) * 2) : 6 + Math.round(reach * 4 + hash(x, z, 612) * 4);
      if (!clear(x, y, z, 1, h)) continue;
      b.conifer(x, y, z, h, { radius: 2.2 + hash(x, z, 613) * 0.8 });
    } else {
      const h = 4 + Math.floor(hash(x, z, 614) * 3);
      if (!clear(x, y, z, 1, h + 2)) continue;
      b.roundTree(x, y, z, h, 3, { salt: 615 });
    }
    planted.push([x, z]);
  }
  // Undergrowth: ferns and bushes of leaves on the moss, mossy boulders, fallen logs.
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (!ground(x, z) || !free(x, z)) continue;
    const y = topAt(x, z);
    if (get(x, y + 1, z)) continue;
    const field = noise(x, z, 3, 620);
    if (field > 0.58 && hash(x, z, 621) > 0.45) set(x, y + 1, z, m.leaves);
    else if (field < 0.14 && hash(x, z, 622) > 0.7) set(x, y + 1, z, m.pine);
  }
  for (const [x, z] of [[-12, 4], [12, -10], [-6, 15], [14, 3], [-15, -9]]) {
    if (![[0, 0], [1, 0], [0, 1], [1, 1]].every(([dx, dz]) => ground(x + dx, z + dz) && topAt(x + dx, z + dz) === topAt(x, z))) continue;
    const y = topAt(x, z) + 1;
    for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      if (get(x + dx, y, z + dz)) set(x + dx, y, z + dz, m.air);
      set(x + dx, y, z + dz, hash(x + dx, z + dz, 630) > 0.45 ? m.mossy : m.cobble);
    }
    set(x, y + 1, z, m.mossy);
    set(x, y + 2, z, m.moss);
  }
  for (const [x, z, len, along] of [[-14, -3, 5, [0, 1]], [10, 7, 4, [1, 0]], [-4, -18, 4, [1, 0]]]) {
    for (let k = 0; k < len; k++) {
      const lx = x + along[0] * k, lz = z + along[1] * k;
      if (!ground(lx, lz)) continue;
      const y = topAt(lx, lz) + 1;
      if (!get(lx, y, lz)) set(lx, y, lz, m.log);
      if (k % 2 === 0 && !get(lx, y + 1, lz)) set(lx, y + 1, lz, m.moss);
    }
  }

  // ---------- a ranger's lean-to by the clearing: log walls, two windows, a sloped timber roof ----------
  {
    const x0 = C.x - 6, z0 = C.z + 1;
    const ok = [];
    for (let z = z0; z <= z0 + 4; z++) for (let x = x0; x <= x0 + 4; x++) ok.push(ground(x, z) && topAt(x, z) === 0);
    if (ok.every(Boolean)) {
      for (let z = z0; z <= z0 + 4; z++) for (let x = x0; x <= x0 + 4; x++) {
        set(x, 0, z, m.oak);
        for (let y = 1; y <= 5; y++) if (get(x, y, z) === m.pine || get(x, y, z) === m.leaves || get(x, y, z) === m.trunk) set(x, y, z, m.air);
      }
      for (let y = 1; y <= 3; y++) for (let z = z0; z <= z0 + 4; z++) for (let x = x0; x <= x0 + 4; x++) {
        const ex = x === x0 || x === x0 + 4, ez = z === z0 || z === z0 + 4;
        if (!ex && !ez) continue;
        set(x, y, z, ex && ez ? m.log : y === 2 && (x === x0 + 2 || z === z0 + 2) ? m.window : m.log);
      }
      for (let y = 1; y <= 2; y++) set(x0 + 4, y, z0 + 2, m.air);
      for (let z = z0 - 1; z <= z0 + 5; z++) for (let x = x0 - 1; x <= x0 + 5; x++) set(x, x <= x0 + 1 ? 5 : x <= x0 + 3 ? 4 : 4, z, x <= x0 + 1 ? m.timber : m.roof);
      features.buildings.push({ name: "cobertizo", top: 5 });
    }
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
