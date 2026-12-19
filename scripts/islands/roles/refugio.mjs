// F8c: refugio (general, la receta por defecto). Un jardín circular y calmo (ref. 3): disco de césped con borde de
// piedra clara sobre una panza lisa de caliza en cuenco, un anillo ordenado de coníferas frondosas con un hueco al
// frente (+x+z), setos recortados en aros concéntricos, canteros de flores, una fuente en el centro y faroles; atrás a la
// izquierda, entre los árboles, una cabaña de troncos con techo a dos aguas, chimenea, puerta y ventanas encendidas.
import * as kit from "../../../ui/src/scene/kit/kit.mjs";
import { material as m } from "../../../ui/src/scene/baked/grid.mjs";
import { disc } from "../../citadel/terrain.mjs";
import { createBuilder } from "../builder.mjs";
import { roleTerrain } from "../terrain.mjs";

export const GARDEN = Object.freeze({ x: 0, z: 0, ring: 13.5, gap: 36, hedge: 6, outer: 9.5 });
export const CABIN = Object.freeze({ x0: -10, x1: -4, z0: -9, z1: -4, wall: 4 });

export const profile = {
  maxY: 40, floorY: -32,
  shape: { n: 2, rx: 18.2, rz: 17.6, coast: 0.025 },
  relief: "flat",
  // A smooth limestone bowl: rounded, shallow, no lobes, little noise (ref. 3).
  underside: { depth: 19, edge: 4, exponent: 0.75, reach: 17, lobes: 0, noise: 1.2 },
  strata: [m.limestone, m.limestone, m.shale, m.limestone, m.limestone],
  soil: m.earth,
  cap: { code: m.grass, alt: m.grass, altPct: 0 },
  rim: { ledge: false, vinesPct: 0.1, vineLen: [2, 5] },
  drips: { count: 6, len: [4, 16], minR: 0.05, maxR: 0.55, spacing: 4 },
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
  const { hash, noise } = helpers;
  const { rockAt, topAt, distanceAt } = masks;
  const b = createBuilder(grid, "refugio", hash);
  const { get, set, box, place, putInAir, features } = b;
  const G = GARDEN;
  const lawn = (x, z) => rockAt(x, z) && topAt(x, z) === 0;
  const polar = (x, z) => ({ r: Math.hypot(x - G.x, z - G.z), a: ((Math.atan2(z - G.z, x - G.x) * 180 / Math.PI) + 360) % 360 });
  const inCabin = (x, z, margin = 0) => x >= CABIN.x0 - margin && x <= CABIN.x1 + margin && z >= CABIN.z0 - margin && z <= CABIN.z1 + margin;
  const angleGap = (a, b0) => Math.abs(((a - b0 + 540) % 360) - 180);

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

  // ---------- the cabin: log walls, oak floor and door, lit windows, gable roof, cobble chimney ----------
  const K = CABIN;
  for (let z = K.z0; z <= K.z1; z++) for (let x = K.x0; x <= K.x1; x++) {
    if (!lawn(x, z)) throw new Error(`island.refugio: la cabaña no apoya en el piso en ${x},${z}`);
    set(x, 0, z, m.oak);
  }
  const doorX = K.x0 + 3;
  for (let y = 1; y <= K.wall; y++) for (let z = K.z0; z <= K.z1; z++) for (let x = K.x0; x <= K.x1; x++) {
    const ex = x === K.x0 || x === K.x1, ez = z === K.z0 || z === K.z1;
    if (!ex && !ez) continue;
    let v = m.log;
    const corner = ex && ez;
    if (!corner && y >= 2 && y <= 3) {
      // Windows of 2×2: two on the front and back faces, one on each side face.
      if (ez && (x === K.x0 + 1 || x === K.x0 + 2 || x === K.x1 - 1 || x === K.x1 - 2)) v = m.window;
      if (ex && (z === K.z0 + 2 || z === K.z0 + 3)) v = m.window;
    }
    set(x, y, z, v);
  }
  // Door on the front face (+z), two cells high, with an oak lintel and a step.
  set(doorX, 1, K.z1, m.air);
  set(doorX, 2, K.z1, m.air);
  set(doorX, 3, K.z1, m.oak);
  set(doorX, 0, K.z1 + 1, m.smoothstone);
  features.door = [doorX, 1, K.z1];
  // Gable roof along z, span 9 over the 7 walls (eaves of 1), oak plank gables.
  const roofEntry = place(kit.gableRoof({ span: 9, length: K.z1 - K.z0 + 1, overhang: 1, kind: "roof", ridge: "oak", gable: "plaster" }),
    { x: (K.x0 + K.x1) / 2, y: K.wall + 1, z: K.z0 + 2, rotation: 90 }, { remap: { plaster: m.oak } });
  const ridge = Math.max(...roofEntry.cells.map(([, y]) => y));
  // Chimney: a hearth inside the back wall, a cobble stack through the roof, a slate cap.
  const chim = [K.x0 + 1, K.z0 + 1];
  for (let y = 1; y <= ridge + 2; y++) set(chim[0], y, chim[1], m.cobble);
  set(chim[0], ridge + 3, chim[1], m.slatework);
  set(chim[0] + 1, 1, chim[1], m.lantern);
  features.cabin = { ...K, door: features.door, ridge, chimney: { x: chim[0], z: chim[1], tip: ridge + 2 }, roof: roofEntry };
  // Woodpile against the side, a bench and a lantern by the door.
  box(K.x1 + 1, K.x1 + 1, 1, 2, K.z0 + 1, K.z0 + 3, m.log);
  b.lantern(doorX + 2, 1, K.z1 + 1, 1, m.slatework);

  // ---------- fountain: a dark octagonal basin, water, a column with a spout ----------
  for (const [dx, dz] of disc(3)) {
    const x = G.x + dx, z = G.z + dz;
    const r = Math.hypot(dx, dz);
    set(x, 0, z, m.chiseled);
    if (r > 2.4) set(x, 1, z, m.slatework);
    else set(x, 1, z, m.water);
  }
  for (const [dx, dz] of disc(4)) {
    const r = Math.hypot(dx, dz);
    if (r > 3.4 && lawn(G.x + dx, G.z + dz)) set(G.x + dx, 0, G.z + dz, m.smoothstone);
  }
  box(G.x, G.x, 1, 3, G.z, G.z, m.chiseled);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) set(G.x + dx, 2, G.z + dz, m.slatework);
  set(G.x, 4, G.z, m.water);
  set(G.x, 5, G.z, m.lantern);
  features.fountain = { x: G.x, z: G.z };

  // ---------- paths: from the front gap to the fountain, and on to the cabin door ----------
  const path = (x0, z0, x1, z1) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(z1 - z0));
    for (let i = 0; i <= n; i++) {
      const x = Math.round(x0 + (x1 - x0) * i / n), z = Math.round(z0 + (z1 - z0) * i / n);
      for (const [ox, oz] of [[0, 0], [1, 0], [0, 1]]) {
        const px = x + ox, pz = z + oz;
        if (!lawn(px, pz) || get(px, 0, pz) !== m.grass) continue;
        set(px, 0, pz, hash(px, pz, 801) > 0.2 ? m.smoothstone : m.grass);
      }
    }
  };
  path(4, 4, 12, 12);
  path(-3, -2, doorX, K.z1 + 2);

  // ---------- hedges: an inner ring around the fountain, outer arcs inside the trees, knots with flower beds ----------
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (!lawn(x, z) || get(x, 1, z)) continue;
    const { r, a } = polar(x, z);
    const ground = get(x, 0, z);
    if (ground !== m.grass) continue;
    // Inner ring with four openings on the diagonals and the axes toward the paths.
    if (Math.abs(r - G.hedge) <= 0.55 && angleGap(a, 45) > 14 && angleGap(a, 210) > 14 && angleGap(a, 135) > 10 && angleGap(a, 315) > 10) {
      set(x, 1, z, m.hedge);
      continue;
    }
    // Outer arcs, two high, broken at the front gap and around the cabin.
    if (Math.abs(r - G.outer) <= 0.55 && angleGap(a, 45) > 16 && !inCabin(x, z, 2) && angleGap(a, 315) > 6 && angleGap(a, 135) > 6) {
      set(x, 1, z, m.hedge);
      if (hash(x, z, 802) > 0.15) set(x, 2, z, m.hedge);
      continue;
    }
  }
  // Knots: four flower beds between the rings, each a lens of flowers edged with hedge.
  features.beds = 0;
  for (const centre of [0, 90, 180, 270]) {
    if (centre === 180 || centre === 270) {
      // Toward the cabin there is no room for a whole bed; the 270 one goes, the 180 one is a short row.
    }
    if (centre === 270) continue;
    const ca = centre * Math.PI / 180, cr = (G.hedge + G.outer) / 2;
    const cx = G.x + Math.cos(ca) * cr, cz = G.z + Math.sin(ca) * cr;
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
      const x = Math.round(cx) + dx, z = Math.round(cz) + dz;
      if (!lawn(x, z) || get(x, 1, z) || get(x, 0, z) !== m.grass || inCabin(x, z, 1)) continue;
      // Lens: elongated along the ring.
      const along = dx * -Math.sin(ca) + dz * Math.cos(ca), across = dx * Math.cos(ca) + dz * Math.sin(ca);
      const d = (along / 2.9) ** 2 + (across / 1.25) ** 2;
      if (d <= 0.55) set(x, 0, z, m.flowers);
      else if (d <= 1.15) set(x, 1, z, m.hedge);
    }
    features.beds++;
  }

  // The front walk: flower borders on both sides of the path, edged by a low hedge.
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    const across = Math.abs(x - z), along = (x + z) / Math.SQRT2;
    if (along < 7 || along > 19 || !lawn(x, z) || get(x, 1, z) || get(x, 0, z) !== m.grass) continue;
    if (across >= 2 && across <= 3) set(x, 0, z, m.flowers);
    else if (across === 4) set(x, 1, z, m.hedge);
  }

  // ---------- lamp posts on the inner path ring, benches facing the fountain ----------
  for (const a of [0, 90, 180, 315]) {
    const ra = a * Math.PI / 180;
    const x = Math.round(G.x + Math.cos(ra) * 4.6), z = Math.round(G.z + Math.sin(ra) * 4.6);
    if (!lawn(x, z) || get(x, 1, z) || inCabin(x, z, 1)) continue;
    b.lantern(x, 1, z, 2, m.slatework);
  }
  for (const [x, z, along] of [[3, -4, [1, 0]], [-5, 2, [0, 1]], [4, 3, [0, 1]]]) {
    for (let k = -1; k <= 1; k++) {
      const bx = x + along[0] * k, bz = z + along[1] * k;
      if (lawn(bx, bz) && !get(bx, 1, bz)) set(bx, 1, bz, m.oak);
    }
  }

  // ---------- the ring of conifers: full cones of leaves, a gap toward the front ----------
  const count = 17;
  const step = (360 - G.gap) / (count - 1);
  features.ringTrees = [];
  const cone = (x, y, z, h, radius) => {
    const stem = 2;
    for (let k = 0; k < stem + 2; k++) set(x, y + k, z, m.trunk);
    const crown = h - stem;
    for (let k = 0; k < crown; k++) {
      const yy = y + stem + k;
      const tt = k / crown;
      // Full at the bottom third, tapering to a rounded tip; a notch every third tier gives the stacked look.
      const r = radius * (tt < 0.25 ? 0.82 + tt * 0.7 : (1 - tt) ** 0.85 * 1.15) - (k % 3 === 2 ? 0.45 : 0);
      for (let dz = -Math.ceil(radius); dz <= Math.ceil(radius); dz++) for (let dx = -Math.ceil(radius); dx <= Math.ceil(radius); dx++) {
        const d = Math.hypot(dx, dz);
        if (d > r + 0.35) continue;
        const shade = d > r - 0.8 && (dx + dz + k) % 4 === 0 && hash(x + dx, z + dz, 803 + k) > 0.5 ? m.pine : m.leaves;
        putInAir(x + dx, yy, z + dz, shade);
      }
    }
    putInAir(x, y + h, z, m.leaves);
    features.trees.push({ kind: "conifer", x, y, z, height: h + 1 });
    return y + h;
  };
  for (let i = 0; i < count; i++) {
    const a = 45 + G.gap / 2 + i * step;
    const ra = a * Math.PI / 180;
    // Behind the cabin the tree steps back, so the roof sits in front of its crown.
    const behind = angleGap(a, 222) < 14;
    const r = G.ring + (behind ? 1.2 : (hash(i, 0, 804) - 0.5) * 1.2);
    const x = Math.round(G.x + Math.cos(ra) * r), z = Math.round(G.z + Math.sin(ra) * r);
    if (!lawn(x, z) || get(x, 1, z)) throw new Error(`island.refugio: no hay lugar para la conífera ${i} en ${x},${z}`);
    // Short in front so the garden shows, tall at the back.
    const back = (1 - Math.cos((a - 45) * Math.PI / 180)) / 2;
    const h = 6 + Math.round(back * 7) + Math.floor(hash(i, 1, 804) * 3);
    cone(x, 1, z, h, 2.1 + back * 0.6 + hash(i, 2, 804) * 0.4);
    features.ringTrees.push([x, z]);
  }
  features.ring = { x: G.x, z: G.z, r: G.ring };

  // ---------- small shrubs and flowers along the rim, a few tufts on the lawn ----------
  for (const [x, z] of t.features.rock) {
    if (get(x, 1, z) || get(x, 0, z) !== m.grass) continue;
    const { r } = polar(x, z);
    const d = distanceAt(x, z);
    if (d < 3.5 && d >= 1.5 && noise(x, z, 3, 805) > 0.58) set(x, 1, z, hash(x, z, 806) > 0.3 ? m.leaves : m.hedge);
    else if (r > G.outer + 0.8 && noise(x, z, 2.5, 807) > 0.7) set(x, 0, z, m.flowers);
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
