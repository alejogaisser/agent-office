// F8: herramientas de los compositores de rol. `place` coloca piezas del kit tal cual (con `remap` de tipos a códigos
// nuevos, así el kit no cambia), y el resto arma lo que el kit no tiene: cajas, anillos, árboles, faroles, cascadas,
// lianas y la poda final. Puro y determinista; los errores empiezan con `island.<rol>: `.
import * as kit from "../../ui/src/scene/kit/kit.mjs";
import { cellAt, gridIndex, material as m, neighbors, vegetation } from "../../ui/src/scene/baked/grid.mjs";
import { disc } from "../citadel/terrain.mjs";

export const kitCode = Object.freeze({
  limestone: m.ashlar, smoothstone: m.smoothstone, chiseled: m.chiseled, cobble: m.cobble, cracked: m.cracked,
  mossy: m.mossy, shale: m.shalework, slate: m.slatework, copper: m.copper, oak: m.oak, gold: m.gold,
  glazed: m.glazed, window: m.window, wire: m.wire, lantern: m.lantern, plaster: m.plaster, roof: m.roof,
});
const liquid = new Set([m.water, m.mistWater, m.mistBlend, m.mistTail, m.foam]);
// Loose cells of these codes are pruned like vegetation (snow on a crown, a hanging lantern chain never is).
const soft = new Set([...vegetation, m.snow]);

export function createBuilder(grid, role, hash = () => 0.5) {
  const tag = `island.${role}`;
  const features = { pieces: [], waterfalls: [], trees: [], lanterns: [], pruned: null };
  const get = (x, y, z) => cellAt(grid, x, y, z);
  const inside = (x, y, z) => gridIndex(grid, x, y, z) >= 0;
  const set = (x, y, z, value) => {
    const index = gridIndex(grid, x, y, z);
    if (index < 0) throw new Error(`${tag}: vóxel fuera de la grilla en ${x},${y},${z}`);
    grid.cells[index] = value;
  };
  const putInAir = (x, y, z, value) => {
    if (inside(x, y, z) && !get(x, y, z)) { set(x, y, z, value); return true; }
    return false;
  };
  const box = (x0, x1, y0, y1, z0, z1, value) => {
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) set(x, y, z, value);
  };
  // Hollow round ring of radius r (disc(r) minus disc(r - 1)); `every` swaps in `alt` along the ring.
  const ring = (cx, cz, r, y0, y1, value, every = 0, alt = value) => {
    const outer = disc(r), innerSet = new Set(disc(r - 1).map(([x, z]) => `${x},${z}`));
    for (let y = y0; y <= y1; y++) for (const [dx, dz] of outer) {
      if (innerSet.has(`${dx},${dz}`)) continue;
      const step = Math.round((Math.atan2(dz, dx) + Math.PI) * r);
      set(cx + dx, y, cz + dz, every && step % every === 0 ? alt : value);
    }
  };

  function place(piece, at, { allowOverlap = false, fill = null, remap = {} } = {}) {
    const placed = kit.transform(piece, at);
    const cells = [], codes = [];
    for (const b of placed.blocks) {
      const code = remap[b.kind] ?? kitCode[b.kind];
      if (code === undefined) throw new Error(`${tag}: tipo sin código ${b.kind}`);
      const current = get(b.x, b.y, b.z);
      if (!allowOverlap && current && !soft.has(current)) throw new Error(`${tag}: ${piece.name} se superpone en ${b.x},${b.y},${b.z}`);
      set(b.x, b.y, b.z, code);
      cells.push([b.x, b.y, b.z]);
      codes.push(code);
    }
    const entry = { name: piece.name, origin: { x: 0, y: 0, z: 0, rotation: 0, ...at }, cells, codes, local: piece, fill };
    features.pieces.push(entry);
    return entry;
  }

  // Conifer standing on (x, y - 1, z): trunk, then tiers that shrink with a notch every third row (2-cell steps, so the
  // crown is 6-connected). `snowy` caps the tiers and the tip with snow.
  function conifer(x, y, z, h, { snowy = false, code = m.pine, trunk = m.trunk, radius = 2.6 } = {}) {
    const stem = Math.max(2, Math.round(h * 0.22));
    for (let k = 0; k < stem; k++) set(x, y + k, z, trunk);
    const crown = h - stem;
    const cells = [];
    for (let k = 0; k < crown; k++) {
      const yy = y + stem + k;
      const r = Math.max(0, Math.round((crown - k) / crown * radius - (k % 3 === 2 ? 0.7 : 0)));
      for (const [dx, dz] of disc(r)) {
        if (putInAir(x + dx, yy, z + dz, code)) cells.push([x + dx, yy, z + dz, r]);
      }
      if (k < 2) set(x, yy, z, trunk);
    }
    const tip = y + stem + crown;
    putInAir(x, tip, z, snowy ? m.snow : code);
    if (snowy) {
      // Snow on the upper face of each tier: a crown cell with air above and a little hash so it is patchy.
      for (const [cx, cy, cz] of cells) {
        if (!get(cx, cy + 1, cz) && hash(cx * 3 + cy, cz, 501) > 0.25) set(cx, cy + 1, cz, m.snow);
      }
    }
    features.trees.push({ kind: "conifer", x, y, z, height: tip - y + 1, snowy });
    return tip;
  }

  function roundTree(x, y, z, h, radius, { code = m.leaves, trunk = m.trunk, salt = 160 } = {}) {
    const crownY = y + h - 1;
    for (let yy = y; yy <= crownY; yy++) set(x, yy, z, trunk);
    for (let dy = -2; dy <= 2; dy++) for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) {
      const taper = radius - Math.abs(dy + 0.3) * 0.6;
      if (Math.hypot(dx, dz) < taper + hash(x + dx, z + dz, dy + salt) * 0.7) putInAir(x + dx, crownY + dy, z + dz, code);
    }
    features.trees.push({ kind: "round", x, y, z, height: h + 2 });
  }

  // A post of `post` cells with a lantern on top, standing on (x, y - 1, z).
  function lantern(x, y, z, post = 1, postCode = m.oak) {
    for (let k = 0; k < post; k++) set(x, y + k, z, postCode);
    set(x, y + post, z, m.lantern);
    features.lanterns.push([x, y + post, z]);
  }

  // A fall `len` long starting at `from` and going down; the last three cells fade into mist.
  function waterfall(from, len, width = 1, along = [1, 0]) {
    const lanes = [];
    for (let w = 0; w < width; w++) {
      const x = from[0] + along[0] * w, z = from[2] + along[1] * w;
      for (let k = 0; k < len; k++) {
        const y = from[1] - k;
        const value = k === len - 1 ? m.mistTail : k === len - 2 ? m.mistBlend : k === len - 3 ? m.mistWater : m.water;
        const current = get(x, y, z);
        if (current && !vegetation.has(current) && !liquid.has(current)) throw new Error(`${tag}: la cascada choca en ${x},${y},${z}`);
        set(x, y, z, value);
      }
      lanes.push([x, z]);
    }
    const fall = { lanes, length: len, top: from[1] };
    features.waterfalls.push(fall);
    return fall;
  }

  // Ivy from the outer face of a wall cell (x, y, z) going down `length` cells through air.
  function hangVines(x, y, z, length, code = m.vine) {
    let n = 0;
    for (let k = 0; k < length; k++) {
      if (!inside(x, y - k, z) || get(x, y - k, z)) break;
      set(x, y - k, z, code);
      n++;
    }
    return n;
  }

  // Removes soft cells (vegetation, snow) that do not touch the component of `start`. Anything else loose is an error.
  function prune(start = [0, -1, 0]) {
    const { width, depth, height, cells } = grid;
    const seen = new Uint8Array(cells.length);
    const first = gridIndex(grid, ...start);
    if (first < 0 || !cells[first]) throw new Error(`${tag}: la poda arranca en aire ${start.join(",")}`);
    const stack = [first];
    seen[first] = 1;
    const plane = width * depth;
    while (stack.length) {
      const i = stack.pop();
      const x = i % width, z = Math.floor(i / width) % depth, y = Math.floor(i / plane);
      const next = [];
      if (x > 0) next.push(i - 1);
      if (x < width - 1) next.push(i + 1);
      if (z > 0) next.push(i - width);
      if (z < depth - 1) next.push(i + width);
      if (y > 0) next.push(i - plane);
      if (y < height - 1) next.push(i + plane);
      for (const j of next) if (!seen[j] && cells[j]) { seen[j] = 1; stack.push(j); }
    }
    let removed = 0, total = 0;
    const loose = [];
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i]) continue;
      if (soft.has(cells[i])) total++;
      if (seen[i]) continue;
      if (soft.has(cells[i])) { cells[i] = 0; removed++; } else loose.push(i);
    }
    if (loose.length) {
      const i = loose[0];
      const x = grid.minX + (i % width), z = grid.minZ + (Math.floor(i / width) % depth), y = grid.minY + Math.floor(i / plane);
      throw new Error(`${tag}: bloque suelto en ${x},${y},${z} (código ${cells[i]}; ${loose.length} en total)`);
    }
    features.pruned = { removed, total };
    return features.pruned;
  }

  return { get, set, inside, putInAir, box, ring, place, conifer, roundTree, lantern, waterfall, hangVines, prune, features, neighbors };
}
