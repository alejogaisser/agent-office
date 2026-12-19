// F8c: archivo (documentación y memoria). Una biblioteca de arcos en ruinas sobre roca flotante (ref. 4): anillo
// octogonal de ocho arcos de piedra con columnas en las esquinas y un arquitrabe con tramos caídos y almenas rotas;
// estantes de libros en los vanos de atrás y en el patio, con nichos encendidos; plaza circular de piedra labrada con un
// fuego en un aro de vidrio; columnas cortadas, tambores y arquitrabes caídos por el piso; musgo, matas y lianas que
// desbordan el anillo y la roca; un pórtico suelto afuera, a la derecha. El frente mira a +x+z.
import * as kit from "../../../ui/src/scene/kit/kit.mjs";
import { material as m } from "../../../ui/src/scene/baked/grid.mjs";
import { disc } from "../../citadel/terrain.mjs";
import { createBuilder } from "../builder.mjs";
import { roleTerrain } from "../terrain.mjs";

// Ring centre and radius: the eight arches stand on the four sides of an octagon, at R from the centre.
// The back half stands taller than the front one (lo alto atrás): arch tops at y = 14 and 11, the band right above.
export const RING = Object.freeze({ x: -1, z: -2, r: 12, backPier: 8, frontPier: 5, top: 14, frontTop: 11 });
const W = m.ashlar; // pale stone of the ruin (kit limestone); the band's inner course is darker stone brick

export const profile = {
  maxY: 40, floorY: -30,
  shape: { n: 2.05, rx: 23, rz: 21, coast: 0.08 },
  relief: "flat",
  // Deep lobed belly of grey stone under a band of earth, with moss curtains (ref. 4).
  underside: { depth: 25, edge: 4, exponent: 1.25, reach: 15, lobes: 5, lobeAmp: 6, lobeSigma: 3.4, noise: 6 },
  strata: [m.shale, m.slate, m.shale, m.earth, m.slate, m.shale, m.limestone, m.slate],
  soil: m.earth,
  cap: { code: m.grass, alt: m.moss, altPct: 0.3 },
  rim: { ledge: true, vinesPct: 0.46, vineLen: [3, 10] },
  drips: { count: 16, len: [5, 22], minR: 0.25, maxR: 1, spacing: 4.5 },
  roots: { count: 8, len: [6, 12] },
  dripMoss: 0.45,
  mossPct: 0.2,
  curtains: 0.7,
};

const STONE = new Set([m.ashlar, m.smoothstone, m.chiseled, m.cobble, m.cracked, m.mossy, m.shalework]);

export function compose(seed, plant) {
  const t = roleTerrain(seed, { ...profile, width: plant.width, depth: plant.depth });
  const { grid, masks, helpers } = t;
  const { hash, noise } = helpers;
  const { rockAt, isRim, topAt } = masks;
  const b = createBuilder(grid, "archivo", hash);
  const { get, set, box, place, putInAir, features } = b;
  const C = RING;
  const floor = (x, z) => rockAt(x, z) && !isRim(x, z) && topAt(x, z) === 0;
  features.columns = [];
  features.fallen = [];
  features.shelves = [];
  features.ringArches = [];
  features.ringCentre = { x: C.x, z: C.z, r: C.r };
  features.columnHeight = C.top;

  // ---------- plaza: concentric rings of dressed stone around a glass ring and the fire, a worn floor beyond ----------
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (!floor(x, z)) continue;
    const dx = x - C.x, dz = z - C.z;
    const r = Math.hypot(dx, dz);
    let v = null;
    if (r <= 1.5) v = m.lantern;
    else if (r <= 2.6) v = m.chiseled;
    else if (r <= 3.6) v = m.glazed;
    else if (r <= 4.6) v = m.chiseled;
    else if (r <= 6.6) v = (Math.round(Math.atan2(dz, dx) * 4) + Math.round(r)) % 2 ? m.smoothstone : m.cobble;
    else if (noise(x, z, 4, 725) * 0.7 + hash(x, z, 726) * 0.3 < 0.7 - Math.max(0, r - 20) / 4) {
      const k = hash(x, z, 700);
      v = k < 0.4 ? m.cobble : k < 0.62 ? m.smoothstone : k < 0.78 ? m.mossy : k < 0.9 ? m.cracked : m.chiseled;
    }
    if (v) set(x, 0, z, v);
  }
  // The fire: a lantern flame on the glowing hearth, ringed by four cobble kerbs.
  set(C.x, 1, C.z, m.lantern);
  for (const [dx, dz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) set(C.x + dx, 1, C.z + dz, m.cobble);
  features.fire = [C.x, 1, C.z];

  // ---------- the arcade: two arches per side of the octagon, piers shared ----------
  const arcade = (pier) => kit.arch({ span: 5, height: pier, pier: 2, thickness: 2, kind: "limestone", keystone: "chiseled" });
  const sides = [
    { rotation: 90, at: (c) => ({ x: C.x + C.r, z: C.z + c }), name: "+x", front: true },
    { rotation: 270, at: (c) => ({ x: C.x - C.r, z: C.z + c }), name: "-x", front: false },
    { rotation: 0, at: (c) => ({ x: C.x + c, z: C.z + C.r - 1 }), name: "+z", front: true },
    { rotation: 180, at: (c) => ({ x: C.x + c, z: C.z - C.r + 1 }), name: "-z", front: false },
  ];
  for (const side of sides) {
    const piece = arcade(side.front ? C.frontPier : C.backPier);
    for (const c of [-4, 3]) {
      const at = side.at(c);
      const entry = place(piece, { ...at, y: 1, rotation: side.rotation }, { allowOverlap: true });
      features.ringArches.push({ side: side.name, x: at.x, z: at.z, entry, top: side.front ? C.frontTop : C.top });
    }
  }

  // ---------- corner columns (kit), the front one broken ----------
  const corners = [[10, 10], [10, -11], [-11, 10], [-11, -11]];
  for (const [dx, dz] of corners) {
    const x = C.x + dx, z = C.z + dz;
    if (dx > 0 && dz > 0) {
      // The broken front column: plinth, a shaft that snaps off at a slant, no capital.
      for (const [px, pz] of disc(2)) set(x + px, 1, z + pz, m.chiseled);
      for (const [px, pz] of disc(1)) {
        const h = 5 + Math.round(hash(x + px, z + pz, 701) * 2) - (px + pz > 0 ? 1 : 0);
        for (let y = 2; y <= h; y++) set(x + px, y, z + pz, W);
      }
      set(x, 6, z, W);
      features.columns.push({ x, z, base: 1, healthy: false });
      continue;
    }
    place(kit.column({ height: C.top, radius: 1, kind: "limestone", capital: "chiseled" }), { x, y: 1, z });
    features.columns.push({ x, z, base: 1, healthy: true });
  }

  // ---------- the architrave: an octagonal band over the arches and columns, lower in front, with fallen spans ----------
  const inBand = (dx, dz) => {
    const ax = Math.abs(dx + 0.5) - 0.5, az = Math.abs(dz + 0.5) - 0.5;
    const outer = Math.max(ax, az) <= 13 && ax + az <= 22;
    const inner = Math.max(ax, az) <= 10 && ax + az <= 19;
    return outer && !inner;
  };
  const isFront = (dx, dz) => (dx > 0 && dx >= Math.abs(dz)) || (dz > 0 && dz >= Math.abs(dx));
  const beamAt = (dx, dz) => (isFront(dx, dz) ? C.frontTop : C.top) + 1;
  // Gaps: the front corner is gone; a span of the +x side fell; over the +z side only stubs of the lower course remain.
  const gone = (dx, dz, y, beam) => {
    if (dx >= 5 && dz >= 5) return true;
    if (dx >= 10 && dz >= -4 && dz <= 1) return true;
    if (dx >= 10 && dz > 1) return y > beam;
    if (dz >= 10 && dx >= -9) return y > beam || (dx >= -1 && hash(dx, dz, 727) > 0.3) || (dx >= -5 && dx < -1);
    return false;
  };
  const band = [];
  for (let dz = -14; dz <= 14; dz++) for (let dx = -14; dx <= 14; dx++) {
    if (!inBand(dx, dz)) continue;
    const beam = beamAt(dx, dz);
    band.push([dx, dz, beam]);
    for (const y of [beam, beam + 1]) {
      if (gone(dx, dz, y, beam)) continue;
      const outerEdge = !inBand(dx + Math.sign(dx), dz) || !inBand(dx, dz + Math.sign(dz));
      set(C.x + dx, y, C.z + dz, y === beam && outerEdge ? m.smoothstone : y === beam + 1 && outerEdge ? m.chiseled : y === beam ? m.shalework : W);
    }
  }
  // Crown: broken merlons on the outer edge of the back half, jagged.
  for (const [dx, dz, beam] of band) {
    const x = C.x + dx, z = C.z + dz;
    if (!get(x, beam + 1, z) || isFront(dx, dz)) continue;
    const outerEdge = !inBand(dx + Math.sign(dx), dz) || !inBand(dx, dz + Math.sign(dz));
    if (!outerEdge) continue;
    const field = noise(x, z, 3, 702);
    if (field < 0.42) continue;
    const h = 1 + (field > 0.7 ? 1 : 0) + (hash(x, z, 703) > 0.75 ? 1 : 0);
    for (let k = 1; k <= h; k++) set(x, beam + 1 + k, z, k === h && hash(x, z, 704) > 0.5 ? m.cracked : W);
  }

  // ---------- bookcases in the four back arches, and free-standing stacks in the court ----------
  const shelf = (cells, top) => {
    // cells: [x, z] of one row; books from y = 1 to top - 1, an oak board on top, a few lit reading niches.
    const list = [];
    for (const [x, z] of cells) {
      for (let y = 1; y < top; y++) {
        if (get(x, y, z)) continue;
        const niche = hash(x * 3 + y, z, 705) > 0.8 && y >= 2 && y <= 4;
        set(x, y, z, niche ? m.window : m.books);
        list.push([x, y, z]);
      }
      if (!get(x, top, z)) set(x, top, z, m.oak);
    }
    features.shelves.push(list);
  };
  for (const a of features.ringArches) {
    if (a.side !== "-x" && a.side !== "-z") continue;
    const cells = [];
    for (let k = -2; k <= 2; k++) {
      // The inner layer of the arch (toward the court).
      if (a.side === "-x") cells.push([C.x - C.r + 1, a.z + (a.entry.origin.rotation === 270 ? -k : k)]);
      else cells.push([a.x + k, C.z - C.r + 1]);
    }
    shelf(cells, 7);
  }
  // Court stacks: three rows behind the fire, one toppled flat.
  const stacks = [
    { x0: -8, x1: -4, z: -7 }, { x0: -2, x1: 2, z: -8 },
  ];
  for (const s of stacks) {
    const cells = [];
    for (let x = C.x + s.x0; x <= C.x + s.x1; x++) cells.push([x, C.z + s.z]);
    shelf(cells, 5);
  }
  {
    // Along z on the -x side of the court.
    const cells = [];
    for (let z = C.z - 3; z <= C.z + 1; z++) cells.push([C.x - 8, z]);
    shelf(cells, 4);
  }
  // A toppled case: books spilled flat on the floor with its board beside them.
  const spilled = [];
  for (let x = C.x + 3; x <= C.x + 7; x++) for (let z = C.z - 8; z <= C.z - 7; z++) {
    if (!get(x, 1, z) && get(x, 0, z)) { set(x, 1, z, z === C.z - 7 ? m.oak : m.books); spilled.push([x, 1, z]); }
  }
  for (const [x, z] of [[C.x + 4, C.z - 6], [C.x + 6, C.z - 5], [C.x + 2, C.z - 9], [C.x - 3, C.z - 5], [C.x - 6, C.z - 3]]) {
    if (!get(x, 1, z) && get(x, 0, z)) { set(x, 1, z, m.books); spilled.push([x, 1, z]); }
  }
  features.shelves.push(spilled);

  // ---------- broken columns in the court ----------
  const stubs = [[-7, 3, 4], [3, -5, 5], [5, 3, 3], [-4, 7, 6]];
  for (const [dx, dz, h] of stubs) {
    const x = C.x + dx, z = C.z + dz;
    for (const [px, pz] of disc(2)) if (get(x + px, 0, z + pz) && !get(x + px, 1, z + pz)) set(x + px, 1, z + pz, m.chiseled);
    for (const [px, pz] of disc(1)) {
      const top = h + (px === 0 && pz === 0 ? 0 : Math.round(hash(x + px, z + pz, 706) * 2) - 1);
      for (let y = 2; y <= Math.max(2, top); y++) set(x + px, y, z + pz, W);
    }
    features.columns.push({ x, z, base: 1, healthy: false });
  }

  // ---------- fallen pieces: drums, beam blocks and rubble, lying on the floor ----------
  const lay = (x, y, z, v = W) => {
    if (!get(x, y - 1, z) || get(x, y, z)) return false;
    set(x, y, z, v);
    features.fallen.push([x, y, z]);
    return true;
  };
  // Drums: 2×2 sections lying along an axis, three long.
  for (const [dx, dz, along] of [[-9, 6, [0, 1]], [7, 1, [1, 0]], [1, -4, [1, 0]], [-3, 9, [1, 0]], [13, 10, [0, 1]]]) {
    for (let k = 0; k < 3; k++) for (let w = 0; w < 2; w++) for (let y = 1; y <= 2; y++) {
      const x = C.x + dx + along[0] * k + along[1] * w, z = C.z + dz + along[1] * k + along[0] * w;
      if (!floor(x, z) && y === 1) continue;
      lay(x, y, z, k === 0 && y === 2 ? m.cracked : W);
    }
  }
  // Beam blocks from the fallen spans, under the gaps.
  for (const [dx, dz, len, along] of [[13, -2, 4, [0, 1]], [3, 14, 4, [1, 0]], [9, 12, 3, [0, 1]], [15, 6, 3, [1, 0]]]) {
    for (let k = 0; k < len; k++) {
      const x = C.x + dx + along[0] * k, z = C.z + dz + along[1] * k;
      if (lay(x, 1, z, k % 2 ? m.smoothstone : W) && k < len - 1 && hash(x, z, 707) > 0.4) lay(x, 2, z, W);
    }
  }
  // Rubble: single blocks scattered by the broken column and the gaps.
  for (let i = 0; i < 40; i++) {
    const a = hash(i, 0, 708) * Math.PI * 2, r = 3 + hash(i, 1, 708) * 15;
    const x = C.x + 8 + Math.round(Math.cos(a) * r * 0.6), z = C.z + 8 + Math.round(Math.sin(a) * r * 0.6);
    if (!rockAt(x, z) || isRim(x, z)) continue;
    lay(x, topAt(x, z) + 1, z, hash(i, 2, 708) > 0.5 ? m.cobble : m.cracked);
  }

  // ---------- a loose portico outside, to the right: two piers with a lintel, a third one broken ----------
  {
    const px = C.x + 19;
    const piers = [[px, C.z - 4, 10], [px, C.z + 3, 10], [px, C.z + 9, 4]];
    for (const [x, z, h] of piers) {
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!rockAt(x + dx, z + dz) || isRim(x + dx, z + dz)) throw new Error(`island.archivo: el pórtico no apoya en ${x + dx},${z + dz}`);
        const top = h === 10 ? h : h + Math.round(hash(x + dx, z + dz, 709) * 2);
        for (let y = topAt(x + dx, z + dz) + 1; y <= top; y++) set(x + dx, y, z + dz, y === 1 ? m.chiseled : W);
      }
    }
    for (let z = C.z - 5; z <= C.z + 4; z++) for (let x = px - 1; x <= px + 1; x++) {
      set(x, 11, z, x === px ? W : m.smoothstone);
      if (x === px) set(x, 12, z, z % 3 === 0 ? m.chiseled : W);
    }
    features.portico = { x: px, top: 12 };
  }

  // ---------- weathering: moss low and on the tops, cracks scattered; kit cells weather only a few of their bricks ----------
  const pieceCode = new Map();
  for (const p of features.pieces) p.cells.forEach(([x, y, z], i) => pieceCode.set(`${x},${y},${z}`, p.codes[i]));
  for (let y = 1; y <= C.top + 5; y++) for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    const v = get(x, y, z);
    if (!STONE.has(v) || v === m.cracked || v === m.mossy) continue;
    const code = pieceCode.get(`${x},${y},${z}`);
    if (code !== undefined && code !== W) continue;
    const low = Math.max(0, 1 - y / 9);
    const open = !get(x, y + 1, z);
    const mossField = noise(x + y * 2, z - y, 4, 710);
    if (mossField + low * 0.45 + (open ? 0.15 : 0) > 0.76) set(x, y, z, m.mossy);
    else if (hash(x * 5 + y, z, 711) > 0.74) set(x, y, z, m.cracked);
  }

  // ---------- greenery: leaf clumps on the crown spilling down, ivy down the arches, bushes on the rim ----------
  const blob = (x0, y0, z0, r, down = 0) => {
    for (let dy = -down; dy <= Math.ceil(r * 0.7); dy++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const reach = r - (dy > 0 ? dy * 0.9 : -dy * 0.35);
      if (Math.hypot(dx, dz) <= reach + hash(x0 + dx, z0 + dz, 712 + dy) * 0.8) putInAir(x0 + dx, y0 + dy, z0 + dz, m.leaves);
    }
  };
  for (const [dx, dz, r] of [[-13, 4, 3], [-10, -12, 3], [6, -13, 2], [-13, -6, 2], [12, 6, 2], [-5, 13, 2]]) {
    const x = C.x + dx, z = C.z + dz;
    let y = beamAt(dx, dz) + 1;
    while (get(x, y + 1, z) && y < C.top + 5) y++;
    if (!get(x, y, z)) continue;
    blob(x, y + 1, z, r, 3);
  }
  // Ivy: from the underside of the band's outer overhang, down the outer faces of the arches and columns.
  for (const [dx, dz, beam] of band) {
    const x = C.x + dx, z = C.z + dz;
    if (!get(x, beam, z) || get(x, beam - 1, z)) continue;
    const field = noise(x, z, 3, 713);
    if (field < 0.5 || hash(x, z, 728) < 0.25) continue;
    const length = 2 + Math.floor(field * field * 8 + hash(x, z, 714) * 4);
    b.hangVines(x, beam - 1, z, length);
  }
  // Inner ivy on some piers.
  for (const a of features.ringArches) {
    for (const [x, y, z] of a.entry.cells) {
      if (y !== a.top || hash(x, z, 715) < 0.7) continue;
      for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
        if (!get(nx, y, nz) && Math.hypot(nx - C.x, nz - C.z) < Math.hypot(x - C.x, z - C.z)) { b.hangVines(nx, y, nz, 3 + Math.floor(hash(x, z, 716) * 6)); break; }
      }
    }
  }
  // Bushes along the rim, spilling over the edge, and tufts on the floor.
  for (const [x, z] of t.features.border) {
    const field = noise(x, z, 4, 717);
    if (field < 0.62 || hash(x, z, 718) < 0.35) continue;
    blob(x, 0, z, field > 0.72 ? 2 : 1, 1);
  }
  for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (!floor(x, z) || get(x, 1, z)) continue;
    const r = Math.hypot(x - C.x, z - C.z);
    const v = get(x, 0, z);
    if ((v === m.grass || v === m.moss) && noise(x, z, 3, 719) > 0.66 && hash(x, z, 720) > 0.5) set(x, 1, z, m.leaves);
    else if (STONE.has(v) && r > 4 && noise(x, z, 3, 721) > 0.72) set(x, 0, z, hash(x, z, 722) > 0.5 ? m.moss : m.grass);
  }
  // A few young trees outside the ring.
  for (const [dx, dz] of [[-17, 9], [12, -15], [-15, -12]]) {
    const x = C.x + dx, z = C.z + dz;
    if (!floor(x, z) || get(x, 1, z)) continue;
    b.roundTree(x, 1, z, 4 + Math.floor(hash(x, z, 723) * 2), 2, { salt: 724 });
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
