// F8b: taller (código). Un caserío bajo y denso: casas de piso bajo de piedra y alto de entramado oscuro con voladizo,
// techos a dos aguas de tejas de terracota y chimeneas de ladrillo que pasan la cumbrera; una forja abierta con el
// fogón encendido; calles de empedrado entre las puertas, plaza con pozo, huertas con cercas y algunos árboles.
// El frente mira a +x+z.
import * as kit from "../../../ui/src/scene/kit/kit.mjs";
import { material as m } from "../../../ui/src/scene/baked/grid.mjs";
import { disc } from "../../citadel/terrain.mjs";
import { createBuilder } from "../builder.mjs";
import { roleTerrain } from "../terrain.mjs";

const GROUND = 4; // stone ground floor: y = 1..4
const UPPER = 6; // timber storey: y = 5..10 (beams at 5, 8, 10)
// Houses: centre, long axis, long side (4n + 1), door face. The short side is always 7 (9 with the jetty).
export const HOUSES = Object.freeze([
  { name: "casa-oeste", cx: -12, cz: -9, axis: "x", length: 13, door: "+z", infill: m.plaster, storeys: 2 },
  { name: "casa-norte", cx: 5, cz: -10, axis: "x", length: 9, door: "+z", infill: m.sandstone, storeys: 2 },
  { name: "casa-sur", cx: -13, cz: 9, axis: "z", length: 9, door: "+x", infill: m.sandstone },
  { name: "casa-este", cx: 15, cz: 6, axis: "x", length: 9, door: "-z", infill: m.plaster },
  { name: "casa-chica", cx: 4, cz: 12, axis: "z", length: 9, door: "-x", infill: m.plaster },
]);
const FORGE = { x0: 12, x1: 20, z0: -10, z1: -4 };
const SQUARE = { x: 0, z: 2 };

export const profile = {
  maxY: 40, floorY: -32,
  shape: { n: 2.7, rx: 25, rz: 20, coast: 0.06 },
  relief: "flat",
  underside: { depth: 24, edge: 4, exponent: 1.25, reach: 14, lobes: 5, lobeAmp: 6, lobeSigma: 3.6, noise: 5 },
  strata: [m.shale, m.earth, m.limestone, m.shale, m.slate, m.earth, m.limestone],
  soil: m.earth,
  cap: { code: m.grass, alt: m.moss, altPct: 0.22 },
  rim: { ledge: true, vinesPct: 0.18, vineLen: [2, 7] },
  drips: { count: 20, len: [5, 22], minR: 0.25, maxR: 1, spacing: 4.5 },
  roots: { count: 10, len: [6, 12] },
  mossPct: 0.3,
  curtains: 0.7,
};

export function compose(seed, plant) {
  const t = roleTerrain(seed, { ...profile, width: plant.width, depth: plant.depth });
  const { grid, masks, helpers } = t;
  const { hash, noise } = helpers;
  const { rockAt, isRim, topAt, distanceAt } = masks;
  const b = createBuilder(grid, "taller", hash);
  const { get, set, box, place, features } = b;
  const claimed = new Set();
  const ck = (x, z) => `${x},${z}`;
  const claim = (x0, x1, z0, z1) => { for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) claimed.add(ck(x, z)); };
  const free = (x, z) => !claimed.has(ck(x, z));
  const flat = (x, z) => rockAt(x, z) && !isRim(x, z) && topAt(x, z) === 0;
  const need = (x0, x1, z0, z1, what) => {
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      if (!flat(x, z)) throw new Error(`island.taller: ${what} fuera del piso en ${x},${z}`);
    }
  };
  const roofRemap = { roof: m.tile, oak: m.timber };
  features.houses = [];
  features.buildings = [];
  const doorFronts = [];

  // ---------- houses: stone ground floor, jettied timber storey, tiled gable roof, brick chimney ----------
  for (const H of HOUSES) {
    const half = (H.length - 1) / 2;
    // Local frame: u along the long axis, v across. world(u, v) maps to x/z.
    const W = H.axis === "x" ? (u, v) => [H.cx + u, H.cz + v] : (u, v) => [H.cx + v, H.cz + u];
    const [ax0, az0] = W(-half - 1, -5), [ax1, az1] = W(half + 1, 5);
    need(Math.min(ax0, ax1), Math.max(ax0, ax1), Math.min(az0, az1), Math.max(az0, az1), H.name);
    const door = { "+z": [0, 3], "-z": [0, -3], "+x": [0, 3], "-x": [0, -3] }[H.door];
    // Foundation of smoothstone one cell wider than the ground floor.
    for (let v = -4; v <= 4; v++) for (let u = -half - 1; u <= half + 1; u++) {
      const [x, z] = W(u, v);
      set(x, 0, z, Math.abs(v) === 4 || Math.abs(u) === half + 1 ? m.cobble : m.smoothstone);
    }
    // Ground floor: cobble walls, smoothstone quoins, 2-cell windows every 4 along the long faces, door on the front.
    for (let y = 1; y <= GROUND; y++) for (let v = -3; v <= 3; v++) for (let u = -half; u <= half; u++) {
      const [x, z] = W(u, v);
      const edgeU = Math.abs(u) === half, edgeV = Math.abs(v) === 3;
      if (!edgeU && !edgeV) { set(x, y, z, m.air); continue; }
      let value = m.cobble;
      if (edgeU && edgeV) value = y % 2 ? m.smoothstone : m.chiseled;
      else if (y === GROUND) value = m.timber;
      else if (edgeV && (u + half) % 4 === 2 && (y === 2 || y === 3)) value = m.window;
      else if (edgeU && v === 0 && (y === 2 || y === 3)) value = m.window;
      set(x, y, z, value);
    }
    // Door: two cells of air, timber lintel; a step of smoothstone in front.
    const doorCell = W(door[0], door[1]);
    for (let y = 1; y <= 2; y++) set(doorCell[0], y, doorCell[1], m.air);
    set(doorCell[0], 3, doorCell[1], m.timber);
    const out = W(door[0], door[1] + Math.sign(door[1]));
    const out2 = W(door[0], door[1] + 2 * Math.sign(door[1]));
    doorFronts.push([out2[0], 1, out2[1]]);
    // Corbels under the jetty, one per post.
    for (let u = -half; u <= half; u += 4) for (const v of [-4, 4]) { const [x, z] = W(u, v); set(x, GROUND, z, m.timber); }
    // Timber storey: four frames of height 6 around a (length × 9) plan, jettied one cell over the long faces.
    const frames = [];
    const timberRemap = { oak: m.timber, plaster: H.infill };
    const frameLong = kit.timberFrame({ length: H.length, height: UPPER, beam: "oak", infill: "plaster" });
    const frameShort = kit.timberFrame({ length: 9, height: UPPER, beam: "oak", infill: "plaster" });
    const rotLong = H.axis === "x" ? 0 : 90;
    const rotShort = H.axis === "x" ? 90 : 0;
    const storeys = H.storeys ?? 1;
    const ROOF_Y = GROUND + storeys * UPPER + 1;
    for (let s = 0; s < storeys; s++) {
      const y = GROUND + 1 + s * UPPER;
      for (const v of [-4, 4]) {
        const [x, z] = W(0, v);
        frames.push(place(frameLong, { x, y, z, rotation: rotLong }, { allowOverlap: true, remap: timberRemap }));
      }
      for (const u of [-half, half]) {
        const [x, z] = W(u, 0);
        frames.push(place(frameShort, { x, y, z, rotation: rotShort }, { allowOverlap: true, remap: timberRemap }));
      }
    }
    // Windows in the frame bays: columns whose two lower infill cells are both plaster.
    for (const f of frames) {
      const byCol = new Map();
      f.cells.forEach(([x, y, z], i) => {
        if (f.codes[i] !== H.infill) return;
        const k = `${x},${z}`;
        if (!byCol.has(k)) byCol.set(k, new Set());
        byCol.get(k).add(y);
      });
      for (const [k, ys] of byCol) {
        const y0 = f.origin.y;
        if (!ys.has(y0 + 1) || !ys.has(y0 + 2)) continue;
        const [x, z] = k.split(",").map(Number);
        set(x, y0 + 1, z, m.window);
        set(x, y0 + 2, z, m.window);
      }
    }
    // Ceiling under the roof (keeps the roof from reading hollow from below the eaves).
    for (let v = -3; v <= 3; v++) for (let u = -half + 1; u <= half - 1; u++) { const [x, z] = W(u, v); set(x, ROOF_Y - 1, z, m.timber); }
    const roof = place(kit.gableRoof({ span: 11, length: H.length, overhang: 1, kind: "roof", ridge: "oak", gable: "plaster" }),
      { x: H.cx, y: ROOF_Y, z: H.cz, rotation: H.axis === "x" ? 0 : 90 }, { allowOverlap: true, remap: roofRemap });
    const ridge = ROOF_Y + 5;
    // A small window in each gable.
    for (const u of [-half, half]) { const [x, z] = W(u, 0); set(x, ROOF_Y + 2, z, m.window); }
    // Chimney: 2×1 brick stack in the back wall, through the back slope, two above the ridge, a darker crown.
    const chimneyU = half >= 6 ? -half + 3 : half - 3;
    const back = -Math.sign(door[1]) * 3;
    const top = ridge + 3;
    const cells = [];
    for (let y = 1; y <= top; y++) for (const du of [0, 1]) {
      const [x, z] = W(chimneyU + du, back);
      set(x, y, z, y === top ? m.slatework : m.brick);
      cells.push([x, y, z]);
    }
    features.houses.push({
      name: H.name, cx: H.cx, cz: H.cz, axis: H.axis, length: H.length, ridge, frames, roof,
      chimney: { cells, top, base: W(chimneyU, back) }, door: [doorCell[0], 1, doorCell[1]], front: [out2[0], 1, out2[1]],
      bounds: { x0: Math.min(ax0, ax1), x1: Math.max(ax0, ax1), z0: Math.min(az0, az1), z1: Math.max(az0, az1) },
    });
    features.buildings.push({ name: H.name, top });
    // Step of smoothstone and a lantern bracket beside the door.
    set(out[0], 0, out[1], m.smoothstone);
    const side = W(door[0] + 1, door[1]);
    set(side[0], 3, side[1], m.lantern);
    claim(Math.min(ax0, ax1), Math.max(ax0, ax1), Math.min(az0, az1), Math.max(az0, az1));
  }

  // ---------- forge: open arcade on the front, glowing hearth, brick chimney, anvil, lit side windows ----------
  {
    const F = FORGE;
    need(F.x0 - 1, F.x1 + 1, F.z0 - 1, F.z1 + 1, "forja");
    box(F.x0 - 1, F.x1 + 1, 0, 0, F.z0 - 1, F.z1 + 1, m.cobble);
    box(F.x0, F.x1, 0, 0, F.z0, F.z1, m.smoothstone);
    const wallTop = 5;
    for (let y = 1; y <= wallTop; y++) for (let z = F.z0; z <= F.z1; z++) for (let x = F.x0; x <= F.x1; x++) {
      const ex = x === F.x0 || x === F.x1, ez = z === F.z0 || z === F.z1;
      if (!ex && !ez) continue;
      let value = ex && ez ? (y % 2 ? m.chiseled : m.smoothstone) : y === wallTop ? m.timber : m.brick;
      if (ex && !ez && (y === 2 || y === 3) && (z - F.z0) % 2 === 1) value = m.window;
      if (z === F.z0 && !ex && (y === 2 || y === 3) && (x - F.x0) % 4 === 2) value = m.window;
      set(x, y, z, value);
    }
    // Open front: two span-3 bays under a timber beam, a brick pier between them.
    const midX = (F.x0 + F.x1) / 2;
    for (let y = 1; y <= 3; y++) for (let x = F.x0 + 1; x <= F.x1 - 1; x++) if (x !== midX) set(x, y, F.z1, m.air);
    for (let x = F.x0 + 1; x <= F.x1 - 1; x++) set(x, 4, F.z1, m.timber);
    // Hearth: brick block with a glowing core against the back wall, bellows of timber, anvil on a chiseled stump.
    box(F.x0 + 1, F.x0 + 3, 1, 2, F.z0 + 1, F.z0 + 2, m.brick);
    set(F.x0 + 2, 1, F.z0 + 2, m.lantern); set(F.x0 + 2, 2, F.z0 + 2, m.lantern); set(F.x0 + 1, 2, F.z0 + 2, m.lantern);
    set(F.x0 + 3, 2, F.z0 + 2, m.lantern);
    set(F.x0 + 4, 1, F.z0 + 1, m.timber);
    set(midX + 1, 1, F.z0 + 4, m.chiseled); set(midX + 1, 2, F.z0 + 4, m.slatework); set(midX + 2, 2, F.z0 + 4, m.slatework);
    set(F.x1 - 1, 1, F.z0 + 1, m.oak); set(F.x1 - 1, 1, F.z0 + 2, m.oak); set(F.x1 - 2, 1, F.z0 + 1, m.oak);
    set(F.x1 - 1, 2, F.z0 + 1, m.oak);
    // Ceiling and roof.
    box(F.x0 + 1, F.x1 - 1, wallTop, wallTop, F.z0 + 1, F.z1 - 1, m.timber);
    const roof = place(kit.gableRoof({ span: 9, length: F.x1 - F.x0 + 1, overhang: 1, kind: "roof", ridge: "oak", gable: "plaster" }),
      { x: midX, y: wallTop + 1, z: (F.z0 + F.z1) / 2 }, { allowOverlap: true, remap: roofRemap });
    // Big chimney over the hearth: 3×2 brick, a slatework crown.
    const top = wallTop + 1 + 4 + 5;
    for (let y = 1; y <= top; y++) for (let x = F.x0 + 1; x <= F.x0 + 3; x++) for (const z of [F.z0, F.z0 + 1]) {
      if (y <= 2 && z === F.z0 + 1) continue;
      set(x, y, z, y >= top - 1 ? m.slatework : m.brick);
    }
    // Lanterns on the arcade.
    set(F.x0, 4, F.z1 + 1, m.lantern); set(F.x1, 4, F.z1 + 1, m.lantern);
    set(F.x0, 3, F.z1 + 1, m.timber); set(F.x1, 3, F.z1 + 1, m.timber);
    features.forge = { ...F, top, roof };
    features.buildings.push({ name: "forja", top });
    doorFronts.push([midX - 2, 1, F.z1 + 2]);
    claim(F.x0 - 2, F.x1 + 2, F.z0 - 2, F.z1 + 2);
  }

  // ---------- streets of cobble: a main street, a cross street, the square, a path from each door ----------
  const street = new Set();
  const pave = (x, z, force = false) => {
    if (!flat(x, z)) return;
    const k = ck(x, z);
    if (!force && !free(x, z) && !street.has(k) && get(x, 0, z) !== m.smoothstone && get(x, 0, z) !== m.cobble) return;
    if (get(x, 1, z)) return;
    set(x, 0, z, hash(x, z, 401) > 0.88 ? m.mossy : m.cobble);
    street.add(k);
  };
  const lane = (x0, x1, z0, z1) => { for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) pave(x, z); };
  // Main street along x through the square, cross street along z.
  lane(-24, 24, -1, 0);
  lane(-2, -1, -20, 6);
  // Square: a disc around the well.
  for (const [dx, dz] of disc(5)) pave(SQUARE.x + dx, SQUARE.z + dz);
  // Door paths to the network.
  const toNetwork = ([x, , z]) => {
    // Walk to the nearest street cell along a straight then perpendicular path.
    let best = null;
    for (const k of street) {
      const [sx, sz] = k.split(",").map(Number);
      const d = Math.abs(sx - x) + Math.abs(sz - z);
      if (!best || d < best.d) best = { sx, sz, d };
    }
    for (let zz = Math.min(z, best.sz); zz <= Math.max(z, best.sz); zz++) for (const xx of [x, x + 1]) pave(xx, zz, true);
    for (let xx = Math.min(x, best.sx); xx <= Math.max(x, best.sx); xx++) for (const zz of [best.sz]) pave(xx, zz, true);
  };
  for (const front of doorFronts) {
    // Pave the step cells between the door and the front.
    toNetwork(front);
  }
  for (const h of features.houses) {
    // The cell right outside the door joins the street too (the smoothstone step already counts as paving).
    const [dx, , dz] = h.door;
    for (const [nx, nz] of b.neighbors.map(([a, c]) => [dx + a, dz + c])) if (get(nx, 0, nz) === m.smoothstone && !get(nx, 1, nz)) street.add(ck(nx, nz));
  }
  claim(-25, 25, -1, 0);
  claim(-2, -1, -21, 6);
  for (const k of street) claimed.add(k);
  features.streets = [...street].map((k) => k.split(",").map(Number));
  features.doorFronts = doorFronts;

  // ---------- well in the square: cobble ring, water, two timber posts and a tiny tiled roof ----------
  {
    const { x, z } = SQUARE;
    for (const [dx, dz] of disc(1)) {
      const edge = Math.abs(dx) + Math.abs(dz) > 0;
      set(x + dx, 0, z + dz, edge ? m.cobble : m.water);
      if (edge) set(x + dx, 1, z + dz, m.cobble);
    }
    for (const dx of [-1, 1]) for (let y = 2; y <= 4; y++) set(x + dx, y, z, m.timber);
    for (let dx = -2; dx <= 2; dx++) for (const dz of [-1, 0, 1]) set(x + dx, 5, z + dz, Math.abs(dz) === 1 ? m.tile : m.timber);
    for (let dx = -2; dx <= 2; dx++) set(x + dx, 6, z, m.tile);
    set(x, 4, z, m.timber);
    features.well = { x, z };
  }

  // ---------- lantern posts along the streets ----------
  for (const [lx, lz] of [[-20, 1], [-8, 1], [8, 1], [20, 1], [0, -16], [0, 16], [-3, 8], [-3, -6]]) {
    if (flat(lx, lz) && !get(lx, 1, lz) && get(lx, 0, lz) !== m.water) { b.lantern(lx, 1, lz, 2, m.timber); claimed.add(ck(lx, lz)); }
  }

  // ---------- gardens: fenced vegetable beds with hedges, round trees, barrels and crates ----------
  const fence = (x, z) => { if (flat(x, z) && free(x, z) && !get(x, 1, z)) { set(x, 1, z, m.oak); claimed.add(ck(x, z)); } };
  const garden = (x0, x1, z0, z1) => {
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      if (!flat(x, z) || !free(x, z)) continue;
      const border = x === x0 || x === x1 || z === z0 || z === z1;
      if (border) { fence(x, z); if ((x + z) % 3 === 0 && get(x, 1, z) === m.oak) set(x, 2, z, m.oak); continue; }
      set(x, 0, z, m.earth);
      if ((z - z0) % 2 === 0) set(x, 1, z, hash(x, z, 410) > 0.3 ? m.leaves : m.cherry);
      claimed.add(ck(x, z));
    }
  };
  garden(-8, -3, 8, 15);
  garden(-20, -16, -3, -2);
  // Barrels and crates by the forge and the houses.
  for (const [x, z, h] of [[21, -6, 2], [22, -6, 1], [21, -5, 1], [-6, -5, 2], [-5, -5, 1], [9, 4, 1], [10, 3, 2]]) {
    if (!flat(x, z) || get(x, 1, z)) continue;
    for (let y = 1; y <= h; y++) set(x, y, z, (x + z) % 2 ? m.oak : m.timber);
    claimed.add(ck(x, z));
  }
  // Trees: round oaks and a couple of conifers on the free grass near the edge.
  const roomy = (x, z, r) => {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const tx = x + dx, tz = z + dz;
      if (!rockAt(tx, tz)) return false;
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && (!flat(tx, tz) || !free(tx, tz) || distanceAt(tx, tz) < 2)) return false;
      if (street.has(ck(tx, tz))) return false;
      for (let y = 1; y <= 12; y++) if (get(tx, y, tz)) return false;
    }
    return true;
  };
  const spots = [];
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) if (flat(x, z) && free(x, z)) spots.push([x, z]);
  spots.sort(([ax, az], [bx, bz]) => hash(ax, az, 420) - hash(bx, bz, 420));
  const planted = [];
  for (const [x, z] of spots) {
    if (planted.length >= 16) break;
    if (planted.some(([px, pz]) => Math.hypot(px - x, pz - z) < 5)) continue;
    const kind = hash(x, z, 421) < 0.7 ? "round" : "conifer";
    if (!roomy(x, z, kind === "round" ? 2 : 1)) continue;
    if (kind === "round") b.roundTree(x, 1, z, 5 + Math.floor(hash(x, z, 422) * 3), 3, { code: hash(x, z, 423) > 0.85 ? m.cherry : m.leaves });
    else b.conifer(x, 1, z, 9 + Math.floor(hash(x, z, 424) * 4));
    planted.push([x, z]);
    claim(x - 1, x + 1, z - 1, z + 1);
  }
  // Bushes and flowers of leaves on the remaining grass, and ivy on a couple of walls.
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (!flat(x, z) || !free(x, z) || get(x, 1, z)) continue;
    const cap = get(x, 0, z);
    if (cap !== m.grass && cap !== m.moss) continue;
    const field = noise(x, z, 4, 430);
    if (field > 0.74 && hash(x, z, 431) > 0.3) { set(x, 1, z, m.leaves); if (hash(x, z, 432) > 0.7) set(x, 2, z, m.leaves); }
    else if (field < 0.18 && hash(x, z, 433) > 0.6) set(x, 1, z, m.leaves);
  }
  for (const h of features.houses) {
    const { x0, x1, z0 } = h.bounds;
    for (let x = x0 + 2; x <= x1 - 2; x++) {
      if (noise(x, z0, 3, 440) > 0.62) b.hangVines(x, GROUND, z0 + 1, 2 + Math.floor(hash(x, z0, 441) * 3));
    }
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
