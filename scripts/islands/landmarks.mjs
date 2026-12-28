// ADR 0057: piezas grandes para las islas de unas 72 celdas: árboles gigantes con ramas y copas en racimos, casas con
// aleros y galería, fuente, faroles colgantes, cercos y caídas de agua. Trabajan sobre un `createBuilder` y anotan lo que
// construyen en `features` (casas, faroles, árboles, caídas). Puro y determinista: todo sale de `hash` y `noise`.
import { material as m, vegetation } from "../../ui/src/scene/baked/grid.mjs";

const SIX = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

export function landmarks(b, hash, noise) {
  const { get, set, inside, features } = b;
  Object.assign(features, { houses: [], hanging: [], falls: [], fences: [] });

  /** Paints a cell, rounding; outside the grid it does nothing. `over`: false only air, "soft" air or plants, true anything. */
  const paint = (x, y, z, value, over = false) => {
    x = Math.round(x); y = Math.round(y); z = Math.round(z);
    if (!inside(x, y, z)) return false;
    const now = get(x, y, z);
    if (now && over !== true && !(over === "soft" && vegetation.has(now))) return false;
    set(x, y, z, value);
    return true;
  };

  /** A tapering round beam from `a` to `c`, bent sideways by `bend` in the middle. `value` may be a function of (x, y, z, t). */
  function limb(a, c, r0, r1, value, bend = [0, 0, 0], over = true) {
    const n = Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]) * 2);
    for (let i = 0; i <= n; i++) {
      const t = i / n, swell = Math.sin(Math.PI * t), r = r0 + (r1 - r0) * t, R = Math.ceil(r);
      const p = [0, 1, 2].map((k) => a[k] + (c[k] - a[k]) * t + bend[k] * swell);
      for (let y = -R; y <= R; y++) for (let z = -R; z <= R; z++) for (let x = -R; x <= R; x++) {
        if (x * x + y * y + z * z > r * r + 0.25) continue;
        const at = [Math.round(p[0] + x), Math.round(p[1] + y), Math.round(p[2] + z)];
        paint(...at, typeof value === "function" ? value(...at, t) : value, over);
      }
    }
  }
  /** Bark: dark logs with darker furrows that climb the trunk. */
  const bark = (x, y, z) => (noise(x * 2 + z, z * 2 - x + y * 0.35, 2.2, 940) > 0.62 ? m.timber : m.log);

  /**
   * A crown in loose clumps. It grows in chunks of 2×2×2 (they read as blocks of blossom from afar) out of `seeds`, the
   * tips of the branches, through the flat ellipsoids of `pads`; the noise eats their edge, so it has holes where the
   * branches and the sky show, and every chunk touches another. `gap(x, y, z)`: true where it leaves a window open.
   */
  function crown(seeds, pads, code, { ragged = 0.5, salt = 0, fringe = 0.2, bite = 0.42, top = Infinity, gap = () => false } = {}) {
    const key = (x, y, z) => `${x},${y},${z}`;
    const fill = (x, y, z) => {
      const wx = x * 2 + 0.5, wy = y * 2 + 0.5, wz = z * 2 + 0.5;
      if (gap(wx, wy, wz)) return -1;
      let best = -Infinity;
      for (const p of pads) best = Math.max(best, 1 - Math.hypot((wx - p.x) / p.rx, (wy - p.y) / p.ry, (wz - p.z) / p.rz));
      const clump = noise(wx + wy * 1.7, wz - wy * 1.3, 4.5, 950 + salt) * 0.45 + hash(x * 31 + y, z * 17 - y, 951 + salt) * 0.55;
      return best - ragged * (clump - 0.42);
    };
    const chunks = new Map(), queue = [];
    const push = (x, y, z) => {
      const k = key(x, y, z);
      if (chunks.has(k) || y * 2 + 1 > top) return;
      const dense = fill(x, y, z) > 0;
      chunks.set(k, dense);
      if (dense) queue.push([x, y, z]);
    };
    for (const [x, y, z] of seeds) {
      const at = [x, y, z].map((v) => Math.floor(v / 2));
      if (chunks.get(key(...at))) continue;
      chunks.set(key(...at), true);
      queue.push(at);
    }
    let cells = 0;
    const loose = []; // blocks out of the chunks
    for (let i = 0; i < queue.length; i++) {
      const [x, y, z] = queue[i];
      for (let c = 0; c < 8; c++) if (paint(x * 2 + (c & 1), y * 2 + ((c >> 1) & 1), z * 2 + (c >> 2), code)) cells++;
      for (const [dx, dy, dz] of SIX) push(x + dx, y + dy, z + dz);
    }
    // The edge of the crown is eaten block by block: open corners go, so it ends in single blocks and not in slabs.
    for (const [x, y, z] of queue) for (let c = 0; c < 8; c++) {
      const px = x * 2 + (c & 1), py = y * 2 + ((c >> 1) & 1), pz = z * 2 + (c >> 2);
      if (get(px, py, pz) !== code) continue;
      const open = SIX.filter(([dx, dy, dz]) => !get(px + dx, py + dy, pz + dz)).length;
      if (open >= 2 && hash(px * 5 + py, pz * 7 - py * 3, 959 + salt) < bite) { set(px, py, pz, m.air); cells--; }
    }
    // Loose blocks: single ones that stick out of the chunks, and strands of one to three under the edge.
    for (const [x, y, z] of queue) {
      for (const [i, [dx, dy, dz]] of SIX.entries()) {
        if (dy < 0 || chunks.get(key(x + dx, y + dy, z + dz)) || hash(x * 13 + i, z * 11 + y, 956 + salt) > 0.3) continue;
        const u = hash(x + i, z - y, 957 + salt) > 0.5 ? 1 : 0, v = hash(z + i, x + y, 958 + salt) > 0.5 ? 1 : 0;
        const out = (d, side) => (d > 0 ? 2 : d < 0 ? -1 : side);
        const px = x * 2 + out(dx, u), py = y * 2 + out(dy, dx ? v : u), pz = z * 2 + out(dz, v);
        if (py <= top && paint(px, py, pz, code)) { cells++; loose.push([px, py, pz]); }
      }
      if (chunks.get(key(x, y - 1, z)) || hash(x * 7 + y, z * 5, 952 + salt) > fringe) continue;
      const ax = x * 2 + (hash(x, z, 953 + y) > 0.5 ? 1 : 0), az = z * 2 + (hash(z, x, 954 + y) > 0.5 ? 1 : 0);
      if (get(ax, y * 2, az) !== code) continue;
      const drop = 1 + Math.floor(hash(x, z, 955 + y) * 3);
      for (let k = 1; k <= drop && paint(ax, y * 2 - k, az, code); k++) { cells++; loose.push([ax, y * 2 - k, az]); }
    }
    // A block that lost what it held on to, by the bites, would float.
    for (const [x, y, z] of loose) {
      if (get(x, y, z) === code && SIX.every(([dx, dy, dz]) => !get(x + dx, y + dy, z + dz))) { set(x, y, z, m.air); cells--; }
    }
    return cells;
  }

  /** A lantern on a chain of `length` links under the block at (x, y, z); it needs `length` + 2 free cells. */
  function hangLantern(x, y, z, length) {
    if (!get(x, y, z)) return false;
    for (let k = 1; k <= length + 2; k++) if (!inside(x, y - k, z) || get(x, y - k, z)) return false;
    for (let k = 1; k <= length; k++) set(x, y - k, z, m.wire);
    set(x, y - length - 1, z, m.lantern);
    features.lanterns.push([x, y - length - 1, z]);
    features.hanging.push([x, y - length - 1, z]);
    return true;
  }

  /** A post with an arm towards `dir` and its lantern hanging, standing on (x, y - 1, z). */
  function lampPost(x, y, z, [dx, dz], height = 5) {
    for (let k = 0; k < height; k++) set(x, y + k, z, m.timber);
    set(x + dx, y + height - 1, z + dz, m.oak);
    set(x + dx, y + height - 2, z + dz, m.lantern);
    features.lanterns.push([x + dx, y + height - 2, z + dz]);
    features.hanging.push([x + dx, y + height - 2, z + dz]);
  }

  /** A fence along the points of `path` (each step one cell): posts every third cell and a rail between
   *  their tops, with air under it so it does not read as a wall. */
  function fence(path, floor, { post = m.timber, rail = m.oak, skip = () => false } = {}) {
    let built = 0;
    path.forEach(([x, z], i) => {
      if (skip(x, z)) return;
      const y = floor(x, z) + 1;
      if (get(x, y, z)) return;
      const corner = i > 0 && i < path.length - 1 && (path[i - 1][0] !== path[i + 1][0]) && (path[i - 1][1] !== path[i + 1][1]);
      const last = i === 0 || i === path.length - 1 || skip(...(path[i - 1] ?? [x, z])) || skip(...(path[i + 1] ?? [x, z]));
      if (corner || last || i % 3 === 0) {
        set(x, y, z, post);
        set(x, y + 1, z, post);
      } else set(x, y + 1, z, rail);
      built++;
    });
    features.fences.push(built);
  }

  /** Tiered fountain: a stone basin, a column with a bowl that spills on four sides, and a jet. */
  function fountain(cx, y, cz, r = 4) {
    for (let z = -r - 1; z <= r + 1; z++) for (let x = -r - 1; x <= r + 1; x++) {
      const d = Math.hypot(x, z);
      if (d <= r + 1.3) paint(cx + x, y - 1, cz + z, d > r + 0.3 ? m.smoothstone : m.chiseled, true);
      if (d > r + 0.3) continue;
      const wall = d > r - 0.75;
      paint(cx + x, y, cz + z, wall ? m.ashlar : m.water, true);
      if (wall && (Math.abs(x) === r || Math.abs(z) === r) && (x === 0 || z === 0)) paint(cx + x, y + 1, cz + z, m.chiseled, true);
    }
    for (let k = 0; k <= 4; k++) paint(cx, y + k, cz, k === 4 ? m.water : m.chiseled, true);
    for (let z = -2; z <= 2; z++) for (let x = -2; x <= 2; x++) {
      const d = Math.hypot(x, z);
      if (d === 0 || d > 2.3) continue;
      paint(cx + x, y + 2, cz + z, d < 1.2 ? m.chiseled : m.smoothstone, true);
      if (d < 1.5) paint(cx + x, y + 3, cz + z, m.water, true);
      else paint(cx + x, y + 3, cz + z, m.smoothstone, true);
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      paint(cx + dx * 2, y + 3, cz + dz * 2, m.water, true);
      for (let k = 0; k <= 3; k++) paint(cx + dx * 3, y + k, cz + dz * 3, k ? m.water : m.foam, true);
    }
    paint(cx, y + 5, cz, m.foam, true);
    features.fountain = { x: cx, y, z: cz, r };
  }

  /**
   * A half-timbered house. `front` is the side of the door and the gallery: [dx, dz]. In its own axes: u along the front
   * (0 in the middle), w outwards (0 in the middle, `d2` at the front wall). Stone base, a ground floor, an upper floor
   * that overhangs one block, a roof with deep eaves that flares at the bottom, a chimney and lanterns under the eaves.
   */
  function house({ x: cx, y, z: cz, front: [fx, fz], w2, d2, roof = m.timber, trim = m.log, ridge = "u", gallery = false,
    floors = 2, stone = m.cobble, chimney = [1, -1], floor = () => 0 }) {
    const at = (u, w) => [cx + u * fz + w * fx, cz - u * fx + w * fz];
    const put = (u, yy, w, value, over = true) => { const [px, pz] = at(u, w); return paint(px, yy, pz, value, over); };
    const masonry = (u, yy, w) => { const n = hash(u * 5 + yy, w * 7 + cx, 960); return n > 0.8 ? m.mossy : n > 0.6 ? m.shalework : stone; };
    const ground = 5, upper = floors > 1 ? 5 : 0, eave = y + ground + upper;
    // The base goes down to the ground under every cell, one block wider than the walls.
    for (let w = -d2 - 1; w <= d2 + 1; w++) for (let u = -w2 - 1; u <= w2 + 1; u++) {
      const [px, pz] = at(u, w), wide = Math.abs(u) > w2 || Math.abs(w) > d2;
      for (let yy = Math.min(floor(px, pz), y - 1); yy <= y - (wide ? 1 : 0); yy++) put(u, yy, w, masonry(u, yy, w));
      for (let yy = y; yy < eave + 1; yy++) if (!wide || yy >= y + 1) put(u, yy, w, m.air);
    }
    for (let w = -d2; w <= d2; w++) for (let u = -w2; u <= w2; u++) put(u, y - 1, w, m.oak);
    const jut = floors > 1 ? 1 : 0;
    const wall = (from, height, a, d, story) => {
      for (let k = 0; k < height; k++) for (let w = -d; w <= d; w++) for (let u = -a; u <= a; u++) {
        const eu = Math.abs(u) === a, ew = Math.abs(w) === d;
        if (!eu && !ew) continue;
        const along = eu ? w : u, half = eu ? d : a;
        const corner = eu && ew, post = corner || (half - Math.abs(along)) % 4 === 0 && Math.abs(along) > 1;
        const base = story === 0 && k === 0, beam = k === height - 1;
        const glass = !post && k >= 2 && k <= 3 && (half - Math.abs(along)) % 4 !== 2 ;
        const wide = !post && k >= 1 && k <= 3 && Math.abs(along) <= 1 && story === 1;
        put(u, from + k, w, base ? masonry(u, k, w) : corner ? trim : beam || post ? m.timber : glass || wide ? m.window : m.plaster);
      }
    };
    wall(y, ground, w2, d2, 0);
    if (floors > 1) {
      // Joists: the ends of the beams of the upper floor stick out under it.
      for (let w = -d2 - 1; w <= d2 + 1; w++) for (let u = -w2 - 1; u <= w2 + 1; u++) {
        const out = Math.abs(u) > w2 || Math.abs(w) > d2;
        put(u, y + ground, w, out ? ((u + w) % 2 === 0 ? trim : m.timber) : m.oak);
      }
      wall(y + ground + 1, upper - 1, w2 + jut, d2 + jut, 1);
    }
    // Door: sunk one block, with a frame and a step.
    for (let u = -1; u <= 1; u++) for (let k = 0; k <= 3; k++) {
      const frame = Math.abs(u) === 1 || k === 3;
      put(u, y + k, d2, frame ? trim : m.air);
      if (!frame) put(u, y + k, d2 - 1, k === 2 ? m.window : m.oak);
    }
    for (let u = -1; u <= 1; u++) put(u, y - 1, d2 + 1, m.smoothstone);
    // Flower boxes under the windows of the front.
    const sill = floors > 1 ? y + ground + 2 : y + 1;
    for (const u of floors > 1 && !gallery ? [-w2 + 1, w2 - 1] : [-w2 + 1, -w2 + 2, w2 - 2, w2 - 1]) {
      const w = (floors > 1 && !gallery ? d2 + jut : d2) + 1;
      put(u, gallery ? y + 1 : sill - 1, w, m.timber, false);
      put(u, (gallery ? y + 1 : sill - 1) + 1, w, hash(u + cx, cz, 961) > 0.4 ? m.blossom : m.hedge, false);
    }
    // Roof: two slopes across the ridge, flat for two rows at the eaves, two blocks over the walls all around.
    const across = (ridge === "u" ? d2 : w2) + jut, along = (ridge === "u" ? w2 : d2) + jut;
    const reach = across + 2, long = along + 2;
    const place = (a, c, yy, value, over = true) => (ridge === "u" ? put(c, yy, a, value, over) : put(a, yy, c, value, over));
    const rise = (a) => Math.max(0, reach - Math.abs(a) - 1);
    const top = eave + rise(0);
    for (let c = -long; c <= long; c++) for (let a = -reach; a <= reach; a++) {
      const h = eave + rise(a), edge = Math.abs(c) === long;
      place(a, c, h, edge ? trim : (c + 40) % 5 === 0 && Math.abs(a) > 1 && roof !== m.timber ? roof : roof);
      if (rise(a) > 0) place(a, c, h - 1, edge ? trim : roof);
      // Gable walls under the roof, with a window in the middle.
      if (Math.abs(c) === along) for (let yy = eave; yy < h - (rise(a) > 0 ? 1 : 0); yy++) {
        const glass = Math.abs(a) <= 1 && yy - eave >= 1 && yy - eave <= 2;
        place(a, c, yy, glass ? m.window : a === 0 || yy === eave ? m.timber : m.plaster);
      }
    }
    for (let c = -long; c <= long; c++) place(0, c, top + 1, trim);
    for (const c of [-long, long]) place(0, c, top + 2, trim);
    // Rafters showing under the eaves.
    for (let c = -along; c <= along; c += 3) for (const s of [-1, 1]) place(s * (across + 1), c, eave - 1, m.timber, false);
    // Chimney on the outside of a side wall, through the roof.
    const [cu, cw] = [chimney[0] * (w2 + jut), chimney[1] * Math.max(1, d2 - 2)];
    let tip = y;
    for (let yy = y; yy <= top + 3; yy++) for (const du of [0, chimney[0]]) for (const dw of [0, 1]) {
      put(cu + du, yy, cw + dw, yy === top + 3 ? m.slatework : masonry(cu + du, yy, cw + dw));
      tip = yy;
    }
    // Gallery along the front, on posts, with a rail and lanterns under it.
    if (gallery) {
      const deck = y + ground, out = d2 + 4;
      for (let u = -w2; u <= w2; u++) for (let w = d2 + 1; w <= out; w++) put(u, deck, w, w === out || Math.abs(u) === w2 ? trim : m.oak);
      for (const u of [-w2, 0, w2]) {
        const [px, pz] = at(u, out);
        for (let yy = floor(px, pz) + 1; yy < deck; yy++) put(u, yy, out, trim);
      }
      for (let u = -w2; u <= w2; u++) {
        const post = (u + w2) % 3 === 0;
        if (post) put(u, deck + 1, out, m.timber);
        put(u, deck + 2, out, post ? m.timber : m.oak);
      }
      for (const u of [-w2, w2]) for (let w = d2 + 3; w < out; w++) put(u, deck + 2, w, m.oak);
      // The door to the gallery.
      for (let u = -1; u <= 0; u++) for (let k = 1; k <= 3; k++) put(u, deck + k, d2 + jut, k === 3 ? m.timber : m.oak);
      for (const u of [-w2 + 3, w2 - 3]) hangLantern(...((p) => [p[0], deck, p[1]])(at(u, out - 1)), 0);
    }
    // Lanterns at the ends of the front eave.
    const lamps = ridge === "u" ? [[-w2 - jut - 1, d2 + jut + 1], [w2 + jut + 1, d2 + jut + 1]] : [[-w2 - jut - 1, d2 + jut + 1], [w2 + jut + 1, d2 + jut + 1]];
    for (const [u, w] of lamps) {
      const [px, pz] = at(u, w);
      let yy = eave + 6;
      while (yy > eave - 3 && !get(px, yy, pz)) yy--;
      while (get(px, yy - 1, pz)) yy--;
      hangLantern(px, yy, pz, 1);
    }
    const [dx, dz] = at(0, d2 + 1);
    features.houses.push({ x: cx, y, z: cz, w2, d2, eave, ridge: top + 1, chimney: { tip }, door: [dx, y, dz], roof });
  }

  return { paint, limb, bark, crown, hangLantern, lampPost, fence, fountain, house };
}
