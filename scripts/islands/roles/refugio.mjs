// ADR 0057: refugio (general y roles sin diseño propio). Una aldea bajo un cerezo gigante: el árbol sobre su terraza al
// fondo, una casa grande con galería a la izquierda, una casita a la derecha, la plaza con la fuente en el medio, la huerta
// cercada adelante y un arroyo que nace al pie del árbol, hace un estanque y cae por el borde del frente.
// El frente de la isla es +x+z, de donde mira la vista general.
import { cellAt, material as m, neighbors, vegetation } from "../../../ui/src/scene/baked/grid.mjs";
import { createBuilder } from "../builder.mjs";
import { landmarks } from "../landmarks.mjs";
import { roleTerrain } from "../terrain.mjs";

export const TREE = Object.freeze({ x: -7, z: -13, h: 4 });
/** How far down the overview looks, roughly (rad). */
const OVERVIEW_TILT = 0.55;
export const PLAZA = Object.freeze({ x: 4, z: 5, r: 7 });
export const GARDEN = Object.freeze({ x0: -13, x1: 1, z0: 18, z1: 27 });

export const profile = {
  maxY: 40, floorY: -26,
  shape: { n: 2.25, rx: 33.6, rz: 31.6, coast: 0.13 },
  relief: { shelves: [
    { x: -9, z: -16, rx: 20, rz: 12, h: 4 }, { x: -9, z: -15, rx: 24, rz: 14.5, h: 2 },
    { x: 17, z: -19, rx: 13, rz: 9, h: 2 },
  ] },
  underside: { depth: 20, edge: 3, exponent: 0.85, reach: 22, lobes: 7, lobeAmp: 8, lobeSigma: 4, noise: 6, cliff: 3 },
  strata: [m.earth, m.earth, m.shale, m.shale, m.earth, m.earth, m.shale, m.limestone, m.shale, m.slate, m.earth, m.shale, m.slate],
  soil: m.earth,
  cap: { code: m.grass, alt: m.moss, altPct: 0.36 },
  rim: { ledge: true, vinesPct: 0.4, vineLen: [2, 13] },
  drips: { count: 18, len: [4, 18], minR: 0.15, maxR: 0.92, spacing: 5 },
  roots: { count: 12, len: [5, 11] },
  dripMoss: 0.25, mossPct: 0, curtains: 0.7,
};

export function compose(seed, plant) {
  const t = roleTerrain(seed, { ...profile, width: plant.width, depth: plant.depth });
  const { grid, masks, helpers } = t;
  const { hash, noise } = helpers;
  const { rockAt, topAt, distanceAt } = masks;
  const b = createBuilder(grid, "refugio", hash);
  const L = landmarks(b, hash, noise);
  const { get, set, inside, features } = b;
  const floor = (x, z) => (rockAt(x, z) ? topAt(x, z) : -1);
  const each = (visit) => { for (const [x, z] of t.features.rock) visit(x, z, topAt(x, z)); };
  const isLawn = (x, z) => rockAt(x, z) && [m.grass, m.moss].includes(get(x, topAt(x, z), z)) && !get(x, topAt(x, z) + 1, z);

  // ---------- water: spring under the tree, stream, pond, lip ----------
  const course = [[3, -4], [6, -2], [11, -1], [17, 3], [20, 9], [23, 14], [26, 18], [31, 23]];
  const wide = [1.4, 1.4, 2.2, 5.2, 3.6, 2.4, 2.6, 2.8];
  const wetAt = (x, z) => {
    let best = Infinity;
    for (let i = 0; i + 1 < course.length; i++) {
      const [ax, az] = course[i], [bx, bz] = course[i + 1], dx = bx - ax, dz = bz - az;
      const s = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      best = Math.min(best, Math.hypot(x - ax - dx * s, z - az - dz * s) - (wide[i] + (wide[i + 1] - wide[i]) * s) - 0.9 * (noise(x, z, 3, 700) - 0.5));
    }
    return best;
  };
  const water = [];
  each((x, z, y) => {
    if (y > 0) return;
    const d = wetAt(x, z);
    if (d <= 0) {
      if (y === 0) set(x, 0, z, m.air);
      for (const deep of [-2, -3]) if (get(x, deep, z)) set(x, deep, z, hash(x, z, 701) > 0.5 ? m.shale : m.slate);
      const ripple = noise(x + z * 0.6, z - x * 0.6, 2.4, 702);
      set(x, -1, z, d > -0.9 && hash(x, z, 703) > 0.45 || ripple > 0.8 ? m.foam : m.water);
      water.push([x, z]);
    } else if (d < 1.25 && y === 0) set(x, 0, z, hash(x, z, 704) > 0.45 ? m.cobble : hash(x, z, 705) > 0.4 ? m.mossy : m.smoothstone);
  });
  const wet = new Set(water.map(([x, z]) => `${x},${z}`));
  // The spring: water over the edge of the terrace.
  for (const x of [2, 3, 4]) {
    let z = -10;
    while (topAt(x, z) >= 4 || topAt(x, z) > 1) z++;
    for (let zz = z - 1; zz > z - 6; zz--) if (topAt(x, zz) > 1) set(x, topAt(x, zz), zz, x === 3 && zz % 2 ? m.foam : m.water);
    for (let y = topAt(x, z - 1) - 1; y >= -1; y--) if (!get(x, y, z) || y <= topAt(x, z)) set(x, y, z, y === -1 ? m.foam : x === 3 ? m.foam : m.water);
  }
  // The fall: one sheet over every free column beside the lip. Foam where it breaks over the edge and where it opens into
  // mist, both with a wavy border shared by neighbouring columns; between them only water, so it reads as a single flow.
  const lanes = new Map();
  for (const [x, z] of water) for (const [dx, dz] of neighbors) {
    const px = x + dx, pz = z + dz;
    if (!rockAt(px, pz) && inside(px, 0, pz)) lanes.set(`${px},${pz}`, [px, pz]);
  }
  const fall = [];
  for (const [x, z] of lanes.values()) {
    const along = (x - z) * 0.7, length = 22 + Math.round(noise(along, 0, 3, 706) * 3);
    const lip = 1 + Math.round(noise(along, 7, 2, 707) * 1.4), foot = 4 + Math.round(noise(along, 13, 2, 708) * 3);
    for (let k = 0; k < length; k++) {
      const y = -1 - k, now = get(x, y, z);
      if (now && !vegetation.has(now)) break;
      const left = length - 1 - k;
      set(x, y, z, left === 0 ? m.mistTail : left === 1 ? m.mistBlend : k < lip || left < foot ? m.foam : m.water);
    }
    fall.push({ x, z, length });
  }
  features.falls.push(...fall);
  // A ford of flat stones across the mouth, one step before the lip. A bridge that comes from that side ends on it: with only
  // water there, it went over the pond and ended 14 blocks inside the island.
  const lip = new Set(water.filter(([x, z]) => neighbors.some(([dx, dz]) => lanes.has(`${x + dx},${z + dz}`))).map(([x, z]) => `${x},${z}`));
  for (const [x, z] of water) {
    if (lip.has(`${x},${z}`) || !neighbors.some(([dx, dz]) => lip.has(`${x + dx},${z + dz}`))) continue;
    set(x, 0, z, hash(x, z, 713) > 0.6 ? m.mossy : hash(x, z, 714) > 0.5 ? m.cobble : m.smoothstone);
  }
  // Lily pads, level with the water.
  for (const [x, z] of water) {
    const d = wetAt(x, z);
    if (d < -0.9 && x < 27 && noise(x, z, 2, 709) * 0.6 + hash(x, z, 709) * 0.4 > 0.68) set(x, -1, z, m.hedge);
  }

  // ---------- paths ----------
  const paved = new Set();
  const pave = (points, half, salt) => {
    for (let i = 0; i + 1 < points.length; i++) {
      const [ax, az] = points[i], [bx, bz] = points[i + 1], n = Math.ceil(Math.hypot(bx - ax, bz - az) * 2);
      for (let s = 0; s <= n; s++) {
        const px = ax + (bx - ax) * s / n, pz = az + (bz - az) * s / n;
        for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
          const x = Math.round(px) + dx, z = Math.round(pz) + dz;
          if (Math.hypot(x - px, z - pz) > half + 0.7 * (noise(x, z, 2.5, salt) - 0.4) || !isLawn(x, z) || distanceAt(x, z) < 1.6) continue;
          const y = topAt(x, z), pick = hash(x, z, salt + 1);
          set(x, y, z, pick > 0.72 ? m.cobble : pick > 0.6 ? m.mossy : pick > 0.5 ? m.shalework : m.smoothstone);
          paved.add(`${x},${z}`);
        }
      }
    }
  };
  const P = PLAZA;
  each((x, z, y) => {
    const d = Math.hypot(x - P.x, z - P.z);
    if (y || d > P.r + 0.6 * noise(x, z, 3, 710) || wet.has(`${x},${z}`) || !isLawn(x, z)) return;
    const ring = Math.round(d) === P.r - 1;
    set(x, 0, z, ring ? m.shalework : hash(x, z, 711) > 0.82 ? m.mossy : hash(x, z, 712) > 0.6 ? m.ashlar : m.smoothstone);
    paved.add(`${x},${z}`);
  });
  pave([[6, 11], [6, 17], [9, 22], [10, 28]], 1.7, 720);
  pave([[-2, 9], [-9, 15], [-17, 18]], 1.5, 730);
  pave([[9, 1], [12, -5], [16, -11]], 1.4, 740);

  // ---------- stairs up to the tree ----------
  for (const x of [-4, -3, -2, -1]) for (let z = -8; z <= 2; z++) {
    if (!rockAt(x, z)) continue;
    const step = Math.max(0, Math.min(4, -z - 1));
    for (let y = Math.min(topAt(x, z), step); y <= step; y++) set(x, y, z, y === step ? m.smoothstone : m.cobble);
    for (let y = step + 1; y <= 6; y++) set(x, y, z, m.air);
    paved.add(`${x},${z}`);
  }

  // ---------- houses ----------
  L.house({ x: -19, y: 1, z: 9, front: [0, 1], w2: 6, d2: 4, roof: m.copper, gallery: true, chimney: [-1, -1], floor });
  L.house({ x: 17, y: 3, z: -17, front: [0, 1], w2: 4, d2: 4, roof: m.hay, ridge: "w", floors: 1, chimney: [1, -1], floor });

  // ---------- the giant cherry ----------
  const T = TREE, base = T.h + 1;
  const knee = [T.x + 1, base + 9, T.z + 1], fork = [T.x - 1, base + 15, T.z - 1];
  L.limb([T.x, base - 2, T.z], knee, 3.7, 2.7, L.bark, [-1.6, 0, 0.6]);
  L.limb(knee, fork, 2.7, 2.3, L.bark, [0.8, 0, 0]);
  for (let i = 0; i < 8; i++) {
    const a = i * 0.785 + 0.3 + hash(i, 2, 750) * 0.3, long = 6 + hash(i, 1, 750) * 5;
    const x = T.x + Math.cos(a) * long, z = T.z + Math.sin(a) * long;
    L.limb([T.x + Math.cos(a) * 2, base + 1.8, T.z + Math.sin(a) * 2], [x, floor(Math.round(x), Math.round(z)) + 0.3, z], 1.4, 0.5, L.bark,
      [Math.sin(a * 3) * 0.8, -1.1, Math.cos(a * 3) * 0.8]);
  }
  const pads = [
    { from: 0.95, x: -6, y: 28.8, z: -13, rx: 11.5, ry: 6, rz: 10.5 },
    { from: 0.75, x: 9, y: 28, z: -17, rx: 10.5, ry: 5, rz: 9 },
    { from: 0.7, x: 6, y: 26.5, z: -4, rx: 8, ry: 4.4, rz: 6.5 },
    { from: 0.8, x: -21, y: 27, z: -17, rx: 10.5, ry: 5, rz: 9 },
    { from: 0.65, x: -18, y: 24, z: -4, rx: 8, ry: 4, rz: 6.5 },
    { from: 0.85, x: -7, y: 27, z: -25, rx: 10, ry: 5, rz: 7 },
    { from: 0.35, x: 9, y: 19, z: -11, rx: 5, ry: 3.2, rz: 4.5 },
  ];
  const tips = [];
  pads.forEach((p, i) => {
    const start = p.from < 0.5 ? [T.x + 1, base + 8, T.z + 1] : [fork[0], base + 9 + p.from * 7, fork[2]];
    const tip = [p.x, p.y - 1.2, p.z];
    L.limb(start, tip, p.from < 0.5 ? 1.3 : 1.7, 0.8, L.bark, [0, p.from < 0.5 ? 1 : -2.2, 0]);
    for (let k = 0; k < 3; k++) {
      const a = i * 1.3 + k * 2.1, reach = 0.62;
      const twig = [p.x + Math.cos(a) * p.rx * reach, p.y - 0.4 + hash(i, k, 751), p.z + Math.sin(a) * p.rz * reach];
      L.limb([tip[0] * 0.7 + start[0] * 0.3, tip[1] * 0.7 + start[1] * 0.3, tip[2] * 0.7 + start[2] * 0.3], twig, 1, 0.87, L.bark, [0, -0.8, 0]);
      tips.push(twig);
    }
    tips.push(tip);
  });
  // Windows in the crown, slanted towards the overview: what is behind them (branches, sky, the garden) shows from there.
  const window = (x, y, z) => {
    const up = (y - 26) / Math.tan(OVERVIEW_TILT) * 0.7;
    return noise(x - up, z - up, 6, 752) > 0.62;
  };
  const giant = L.crown(tips, pads, m.blossom, { top: 35, gap: window });
  features.trees.push({ kind: "cherry", giant: true, x: T.x, y: base, z: T.z, height: 36 - base, blossom: giant });

  // ---------- two smaller cherries ----------
  const cherry = (x, z, h, lean, r, salt) => {
    const y = floor(x, z) + 1, top = [x + lean[0], y + h, z + lean[1]];
    L.limb([x, y - 1, z], top, 1.5, 0.8, L.bark, [-lean[0] * 0.4, 0, -lean[1] * 0.4]);
    for (let i = 0; i < 4; i++) L.limb([x, y + 1, z], [x + Math.cos(i * 1.6 + salt) * 2.6, y - 0.6, z + Math.sin(i * 1.6 + salt) * 2.6], 0.8, 0.5, L.bark);
    const small = [0, 1, 2, 3].map((i) => {
      const a = i * 2.1 + salt, far = i ? r * 0.72 : 0;
      return { x: top[0] + Math.cos(a) * far, y: top[1] + (i ? 0.4 - i * 0.9 : 2), z: top[2] + Math.sin(a) * far, rx: r * (i ? 0.62 : 0.72), ry: r * 0.42, rz: r * (i ? 0.58 : 0.68) };
    });
    for (const p of small) L.limb([top[0], top[1] - 2, top[2]], [p.x, p.y - 0.6, p.z], 0.8, 0.5, L.bark);
    const blossom = L.crown(small.map((p) => [p.x, p.y, p.z]), small, m.blossom, { salt: salt * 10 });
    features.trees.push({ kind: "cherry", giant: false, x, y, z, height: h + 4, blossom });
  };
  cherry(29, 8, 9, [1.5, 0], 5.6, 1);
  cherry(-28, -1, 11, [-1, 1], 6.5, 2);

  // ---------- garden: beds of wheat, cabbages and vines behind a fence ----------
  const G = GARDEN, fenced = [];
  for (let x = G.x0; x <= G.x1; x++) fenced.push([x, G.z0]);
  for (let z = G.z0 + 1; z <= G.z1; z++) fenced.push([G.x1, z]);
  for (let x = G.x1 - 1; x >= G.x0; x--) fenced.push([x, G.z1]);
  for (let z = G.z1 - 1; z > G.z0; z--) fenced.push([G.x0, z]);
  let crops = 0;
  for (let z = G.z0 + 1; z < G.z1; z++) for (let x = G.x0 + 1; x < G.x1; x++) {
    if (!rockAt(x, z) || topAt(x, z) !== 0 || distanceAt(x, z) < 1.6) continue;
    const row = (z - G.z0 - 1) % 3, bed = Math.floor((z - G.z0 - 1) / 3);
    if (x === -6) { set(x, 0, z, m.cobble); continue; }
    if (row === 2) { set(x, 0, z, hash(x, z, 760) > 0.3 ? m.earth : m.cobble); continue; }
    set(x, 0, z, m.earth);
    const left = x < -6;
    if (bed === 0) { set(x, 1, z, m.wheat); if ((x + z) % 2 === 0) set(x, 2, z, m.wheat); crops++; }
    else if (bed === 1 && (x + z) % 2 === 0) { set(x, 1, z, left ? m.hedge : m.leaves); crops++; }
    else if (bed === 2 && x % 2 === 0) { set(x, 1, z, left ? m.leaves : m.hay); if (left) set(x, 2, z, m.vine); crops++; }
  }
  features.garden = { ...G, crops };
  L.fence(fenced, floor, { skip: (x, z) => !rockAt(x, z) || topAt(x, z) !== 0 || (z === G.z0 && x === -6) });

  // ---------- bridge of planks over the stream ----------
  for (let z = -6; z <= 3; z++) for (let x = 9; x <= 12; x++) {
    if (Math.abs(z + 1.5) > 4) continue;
    const y = Math.abs(z + 1.5) > 3 ? 0 : 1;
    if (y || wet.has(`${x},${z}`)) set(x, y, z, x === 9 || x === 12 ? m.timber : m.oak);
    paved.add(`${x},${z}`);
    if (y && (x === 9 || x === 12)) { set(x, 2, z, Math.abs(z + 1.5) > 2 ? m.timber : m.oak); if (Math.abs(z + 1.5) > 2) set(x, 3, z, m.timber); }
  }

  // ---------- fountain, lamps ----------
  L.fountain(P.x, 1, P.z, 3);
  for (const [x, z, dir] of [[0, 15, [1, 0]], [12, 24, [-1, 0]], [13, -8, [0, 1]], [-14, 16, [1, 0]]]) {
    if (rockAt(x, z) && !get(x, floor(x, z) + 1, z)) L.lampPost(x, floor(x, z) + 1, z, dir);
  }
  // The bales of the harvest, beside the garden.
  for (const [x, z, h, code] of [[3, 20, 1, m.hay], [3, 21, 2, m.hay], [4, 21, 1, m.hay]]) {
    if (!isLawn(x, z)) continue;
    for (let k = 1; k <= h; k++) set(x, topAt(x, z) + k, z, code);
  }
  // Lanterns on short chains from the giant tree.
  let hung = 0;
  const under = [];
  each((x, z) => {
    let y = 34;
    while (y > 12 && !(get(x, y, z) === 0 && get(x, y + 1, z))) y--;
    if (y > 14) under.push([x, y + 1, z]);
  });
  under.sort((p, q) => hash(p[0], p[2], 770) - hash(q[0], q[2], 770));
  for (const [x, y, z] of under) {
    if (hung >= 11) break;
    if (features.hanging.some(([hx, , hz]) => Math.hypot(hx - x, hz - z) < 6) || Math.hypot(x - T.x, z - T.z) < 9) continue;
    if (L.hangLantern(x, y, z, hash(x, z, 771) > 0.6 ? 2 : 1)) hung++;
  }

  // ---------- plants: hedges at the foot of the houses and the terrace, bushes in a few groups, fallen petals ----------
  const near = (list, x, z, d) => list.some((o) => Math.hypot(o.x - x, o.z - z) < d);
  const houses = features.houses;
  let petals = 0;
  each((x, z, y) => {
    if (!isLawn(x, z) || paved.has(`${x},${z}`)) return;
    const edge = distanceAt(x, z), h = hash(x, z, 780);
    const foot = neighbors.some(([dx, dz]) => topAt(x + dx, z + dz) > y + 1);
    const wall = houses.some((o) => Math.abs(x - o.x) <= o.w2 + 2 && Math.abs(z - o.z) <= o.d2 + 2);
    const grove = noise(x, z, 5, 781) > 0.72 && edge > 1.8 && !(x > 2 && z > 12 && x < 22);
    const drift = features.trees.some((o) => Math.hypot(o.x - x, o.z - z) < (o.giant ? 21 : 7)) ? noise(x, z, 3.5, 782) * 0.55 + h * 0.45 : 0;
    if ((foot && h > 0.35) || (wall && h > 0.45)) {
      set(x, y + 1, z, h > 0.8 ? m.blossom : m.hedge);
      if (h > 0.62 && h < 0.8) set(x, y + 2, z, m.hedge);
    } else if (grove && h > 0.25) {
      set(x, y + 1, z, h > 0.7 ? m.leaves : m.hedge);
      if (h > 0.5 && noise(x, z, 5, 781) > 0.78) set(x, y + 2, z, m.leaves);
    } else if (drift > 0.64) { set(x, y, z, m.blossom); petals++; }
    else if (wetAt(x, z) < 2.6 && noise(x, z, 4, 783) > 0.55 && h > 0.6) for (let k = 1; k <= (h > 0.85 ? 2 : 1); k++) set(x, y + k, z, m.hedge);
  });
  features.petals = petals;

  // ---------- the lawn: a few groups that read from the overview, each of flowers of one color, a rock and a bush ----------
  const lawn = (x, z) => isLawn(x, z) && !paved.has(`${x},${z}`) && distanceAt(x, z) > 2.2;
  const around = (cx, cz, rx, rz, visit) => {
    for (let z = Math.floor(cz - rz - 1); z <= cz + rz + 1; z++) for (let x = Math.floor(cx - rx - 1); x <= cx + rx + 1; x++) {
      if (lawn(x, z)) visit(x, z, topAt(x, z), Math.hypot((x - cx) / rx, (z - cz) / rz) + 0.5 * (noise(x, z, 2, 800) - 0.5));
    }
  };
  /** Flowers of one color: thick in the middle, loose petals on the grass at the edge. */
  const flowers = (cx, cz, rx, rz, code) => around(cx, cz, rx, rz, (x, z, y, d) => {
    const h = hash(x, z, 801);
    if (d < 0.8 && h > 0.22) set(x, y + 1, z, h > 0.86 ? m.hedge : code);
    else if (d < 1.15 && h > 0.35) set(x, y, z, code);
  });
  const mound = (cx, cz, radius, high, codes) => around(cx, cz, radius, radius, (x, z, y, d) => {
    for (let k = 1; k <= Math.round(high * (1.15 - d)); k++) set(x, y + k, z, codes[Math.floor(hash(x + k * 7, z, 802) * codes.length)]);
  });
  const rock = [m.cobble, m.cobble, m.smoothstone, m.mossy], bush = [m.hedge, m.hedge, m.leaves];
  for (const [x, z] of [[11, 18], [13, 19], [15, 19], [17, 20], [19, 20]]) if (lawn(x, z)) { set(x, topAt(x, z), z, m.smoothstone); paved.add(`${x},${z}`); }
  mound(18.5, 16, 1.8, 2, rock); // between the path and the pond
  flowers(14, 14.5, 4, 3, m.cherry);
  mound(21, 24, 2.4, 3, rock); // by the shore
  flowers(16.5, 25, 3.8, 2.4, m.blossom);
  mound(14.5, 22.5, 1.5, 2, bush);
  mound(-5, 29, 1.7, 2, rock); // in front of the garden
  flowers(-0.5, 29.5, 4.2, 2.2, m.cherry);
  mound(5, 25, 1.7, 2, bush); // between the garden and the path
  flowers(5.5, 28.5, 2.6, 1.9, m.blossom);
  mound(-16.5, 22.5, 1.9, 2, bush); // on the left
  flowers(-21, 21.5, 3.2, 2.2, m.blossom);
  mound(29.5, -6, 2.3, 3, rock); // on the right, behind the pond
  flowers(26.5, -9, 2.6, 3, m.cherry);
  mound(27, -3, 1.6, 2, bush);
  // Moss and grass creep down the rock from the edge, and in a few patches lower: fields of noise, not stripes.
  for (const [x, z] of t.features.rock) for (let y = -24; y < topAt(x, z); y++) {
    const now = get(x, y, z);
    if (![m.earth, m.shale, m.slate, m.limestone].includes(now) || !neighbors.some(([dx, dz]) => !get(x + dx, y, z + dz))) continue;
    const lip = topAt(x, z) - y, field = noise(x + z * 0.7, y + (x - z) * 0.4, 3.4, 792);
    if (field > (lip <= 3 ? 0.42 + lip * 0.08 : 0.76)) set(x, y, z, m.moss);
  }
  // The vines of the edge open in gaps: one strand of three goes, and the rock behind shows.
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (rockAt(x, z) || hash(x, z, 793) > 0.36) continue;
    for (let y = 1; y > -24; y--) if (get(x, y, z) === m.vine) set(x, y, z, m.air);
  }
  // Blossoms and darker leaves among the vines of the edge.
  for (let y = -24; y <= 0; y++) for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (cellAt(grid, x, y, z) !== m.vine) continue;
    const h = hash(x * 3 + y, z * 5 - y, 790);
    if (h > 0.985) set(x, y, z, m.blossom);
    else if (noise(x + z, y * 0.6, 3, 791) > 0.55) set(x, y, z, m.hedge);
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
