// F8a: radar (depuración y seguridad). Pico rocoso nevado sobre una repisa en y = 0, con un mástil reticulado fino y
// una antena de disco inclinada hacia la cámara (+x+z), baliza de farol en la punta, hielo en las caras al norte,
// coníferas con la copa nevada y una caseta de piedra con ventanas. Panza en espina angosta y profunda.
import * as kit from "../../../ui/src/scene/kit/kit.mjs";
import { cellAt, material as m } from "../../../ui/src/scene/baked/grid.mjs";
import { createBuilder } from "../builder.mjs";
import { roleTerrain } from "../terrain.mjs";

const PEAK = { x: -2, z: -3, height: 13, radius: 9 };
const MAST_HEIGHT = 20; // 12 rows of 3×3 lattice, then an 8-cell rod
const LATTICE = 12;
const HUT = { x: 8, z: 7, hx: 3, hz: 2, walls: 4 };

export const profile = {
  maxY: 48, floorY: -20,
  shape: { n: 2.1, rx: 17, rz: 17, coast: 0.1 },
  relief: { peak: PEAK.height, radius: PEAK.radius, x: PEAK.x, z: PEAK.z, crag: 0.5 },
  underside: { depth: 21, edge: 2, exponent: 1.5, reach: 15, lobes: 2, lobeAmp: 3, lobeSigma: 2.5, noise: 3 },
  strata: [m.slate, m.shale, m.slate, m.limestone, m.slate, m.shale],
  soil: m.slate,
  cap: { code: m.snow, alt: m.slate, altPct: 0.18 },
  rim: { ledge: false, vinesPct: 0.45, vineLen: [2, 7] },
  vineCode: m.ice,
  drips: { count: 11, len: [4, 15], minR: 0.15, maxR: 0.8, spacing: 4 },
  roots: { count: 4, len: [5, 9] },
  dripCore: m.slate,
  dripMoss: 0.2,
  mossPct: 0.12,
  curtains: 1,
};

export function compose(seed, plant) {
  const t = roleTerrain(seed, { ...profile, width: plant.width, depth: plant.depth });
  const { grid, masks, helpers } = t;
  const { hash, noise } = helpers;
  const { rockAt, topAt, distanceAt } = masks;
  const b = createBuilder(grid, "radar", hash);
  const { get, set, box, place, features } = b;
  const at = (x, y, z) => cellAt(grid, x, y, z);

  // ---------- ice on the north (-z) faces of the peak, frost streaks on the steep sides, bare crags ----------
  for (const [x, z] of t.features.rock) {
    const top = topAt(x, z);
    if (top <= 0) continue;
    const steep = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => topAt(x + dx, z + dz) <= top - 2);
    if (top >= 3 && steep && noise(x, z, 2.5, 320) < 0.5) set(x, top, z, hash(x, z, 321) > 0.4 ? m.slate : m.shale);
    const northTop = rockAt(x, z - 1) ? topAt(x, z - 1) : -1;
    for (let y = Math.max(1, northTop + 1); y < top; y++) set(x, y, z, hash(x, z, 300 + y) > 0.2 ? m.ice : m.snow);
    // Other exposed faces: snow streaks that follow a coherent field.
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1]]) {
      const side = rockAt(x + dx, z + dz) ? topAt(x + dx, z + dz) : -1;
      for (let y = Math.max(1, side + 1); y < top; y++) if (noise(x + y, z - y, 3, 310) > 0.62) set(x, y, z, m.snow);
    }
  }

  // ---------- plinth on the summit and the lattice mast ----------
  let mx = PEAK.x, mz = PEAK.z, peakTop = -Infinity;
  for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) {
    const top = topAt(PEAK.x + dx, PEAK.z + dz);
    if (top > peakTop) { peakTop = top; mx = PEAK.x + dx; mz = PEAK.z + dz; }
  }
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    const x = mx + dx, z = mz + dz;
    if (!rockAt(x, z)) continue;
    for (let y = topAt(x, z); y < peakTop; y++) set(x, y, z, m.slate);
    set(x, peakTop, z, dx === 0 && dz === 0 ? m.chiseled : m.slatework);
  }
  const base = peakTop + 1;
  const mastTop = base + MAST_HEIGHT - 1;
  // Hollow lattice: four posts and a slatework hoop every 4 rows, then a single wire rod.
  for (let y = base; y <= mastTop; y++) {
    const k = y - base;
    if (k >= LATTICE) { set(mx, y, mz, m.wire); continue; }
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const corner = dx !== 0 && dz !== 0, middle = dx === 0 && dz === 0;
      let v = 0;
      // Painted like a real mast: the corner posts in white and dark bands of 3, so it never reads as a black stick.
      const post = Math.floor(k / 3) % 2 === 0 ? m.plaster : m.wire;
      if (middle) v = k === LATTICE - 1 ? m.slatework : 0;
      else if (k % 4 === 0 || k === LATTICE - 1) v = corner ? post : m.slatework;
      else if (corner) v = post;
      if (v) set(mx + dx, y, mz + dz, v);
    }
  }
  // Guy platforms halfway up: a slatework collar with two lanterns.
  const collar = base + LATTICE - 1;
  for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
    if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) continue;
    if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
    set(mx + dx, collar, mz + dz, m.slatework);
  }
  set(mx + 2, collar + 1, mz, m.lantern);
  set(mx, collar + 1, mz + 2, m.lantern);
  features.mast = { x: mx, z: mz, base, top: mastTop, half: 1 };

  // ---------- dish: a concave disc of radius 3.5 on the rod, facing +x+z and a little up, on a 2-cell arm ----------
  const dish = [];
  {
    const n = [1, 1.8, 1];
    const len = Math.hypot(...n);
    const [nx, ny, nz] = n.map((v) => v / len);
    const yc = mastTop - 3;
    const C = [mx + 2, yc, mz + 2];
    set(mx + 1, yc, mz, m.wire);
    set(mx + 1, yc, mz + 1, m.wire);
    const thickness = (Math.abs(nx) + Math.abs(ny) + Math.abs(nz)) / 2;
    for (let dy = -4; dy <= 4; dy++) for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) {
      const along = dx * nx + dy * ny + dz * nz;
      const rho2 = dx * dx + dy * dy + dz * dz - along * along;
      if (rho2 > 3.5 * 3.5) continue;
      // Paraboloid: the rim rises towards the facing side.
      if (Math.abs(along - 0.08 * rho2) > thickness) continue;
      const x = C[0] + dx, y = C[1] + dy, z = C[2] + dz;
      if (get(x, y, z)) continue;
      // Pale concave face, wire rim and back.
      set(x, y, z, rho2 < 2.2 * 2.2 && along - 0.08 * rho2 > -0.2 ? m.plaster : m.wire);
      dish.push([x, y, z]);
    }
    // Feed arm towards the focus with a gold receiver; the beacon crowns the rod (never red: red is a state colour).
    features.dish = { center: C, cells: dish };
    set(mx, mastTop + 1, mz, m.lantern);
    features.beacon = [mx, mastTop + 1, mz];
  }
  // ---------- stone hut with lit windows on the front ledge ----------
  const H = HUT;
  const hx0 = H.x - H.hx, hx1 = H.x + H.hx, hz0 = H.z - H.hz, hz1 = H.z + H.hz;
  box(hx0 - 1, hx1 + 1, 0, 0, hz0 - 1, hz1 + 1, m.cobble);
  for (let y = 1; y <= H.walls; y++) for (let z = hz0; z <= hz1; z++) for (let x = hx0; x <= hx1; x++) {
    const ex = x === hx0 || x === hx1, ez = z === hz0 || z === hz1;
    if (!ex && !ez) { set(x, y, z, m.air); continue; }
    let v = ex && ez ? m.chiseled : y === 1 ? m.slatework : m.cobble;
    if (!(ex && ez) && (y === 2 || y === 3) && ((ez && (x - H.x) % 2 === 0) || (ex && z === H.z))) v = m.window;
    set(x, y, z, v);
  }
  for (let y = 1; y <= 2; y++) set(H.x + 1, y, hz1, m.air);
  set(H.x + 1, 3, hz1, m.lantern);
  box(hx0, hx1, H.walls + 1, H.walls + 1, hz0, hz1, m.slatework);
  place(kit.gableRoof({ span: 7, length: 2 * H.hx + 1, overhang: 1, kind: "slate", ridge: "slate", gable: "cobble" }),
    { x: H.x, y: H.walls + 1, z: H.z }, { allowOverlap: true });
  // A chimney of cobble with a lantern-warm top.
  set(hx0 + 1, H.walls + 2, hz0, m.cobble); set(hx0 + 1, H.walls + 3, hz0, m.cobble); set(hx0 + 1, H.walls + 4, hz0, m.cobble);
  features.buildings = [{ name: "caseta", top: H.walls + 4 }];

  // ---------- path of slatework steps from the hut to the plinth ----------
  {
    let x = H.x, z = hz0 - 2, y = 0;
    const steps = [];
    for (let guard = 0; guard < 60 && (Math.abs(x - mx) > 2 || Math.abs(z - mz) > 2); guard++) {
      const dx = Math.sign(mx - x), dz = Math.sign(mz - z);
      if (Math.abs(mx - x) >= Math.abs(mz - z)) x += dx; else z += dz;
      const top = topAt(x, z);
      if (!rockAt(x, z)) break;
      for (const [ox, oz] of [[0, 0], [1, 0], [0, 1]]) {
        const tx = x + ox, tz = z + oz;
        if (!rockAt(tx, tz) || get(tx, topAt(tx, tz) + 1, tz)) continue;
        set(tx, topAt(tx, tz), tz, m.slatework);
      }
      steps.push([x, top, z]);
      y = top;
    }
    features.path = steps;
    void y;
  }

  // ---------- snowy conifers on the ledge, and lantern posts ----------
  const spots = [];
  for (const [x, z] of t.features.rock) {
    if (topAt(x, z) === 0 && distanceAt(x, z) >= 2.5 && Math.hypot(x - PEAK.x, z - PEAK.z) > PEAK.radius + 2.5) spots.push([x, z]);
  }
  spots.sort(([ax, az], [bx, bz]) => hash(ax, az, 171) - hash(bx, bz, 171));
  const planted = [];
  const clear = (x, z, r) => {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const tx = x + dx, tz = z + dz;
      if (!rockAt(tx, tz)) return false;
      for (let y = Math.max(1, topAt(tx, tz) + 1); y <= 12; y++) if (get(tx, y, tz)) return false;
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && (topAt(tx, tz) !== 0 || at(tx, 0, tz) !== m.snow && at(tx, 0, tz) !== m.slate)) return false;
    }
    return true;
  };
  for (const [x, z] of spots) {
    if (planted.length >= 10) break;
    if (planted.some(([px, pz]) => Math.hypot(px - x, pz - z) < 4.5)) continue;
    if (Math.abs(x - H.x) <= H.hx + 3 && Math.abs(z - H.z) <= H.hz + 3) continue;
    if (!clear(x, z, 2)) continue;
    b.conifer(x, 1, z, 7 + Math.floor(hash(x, z, 172) * 5), { snowy: true, radius: 2.4 });
    planted.push([x, z]);
  }
  for (const [x, z] of [[H.x - H.hx - 2, H.z + H.hz + 1], [H.x + H.hx + 2, H.z - H.hz - 1]]) {
    if (rockAt(x, z) && topAt(x, z) === 0 && !get(x, 1, z)) b.lantern(x, 1, z, 2, m.slatework);
  }

  // A frozen pond and snow-capped boulders on the open ledge.
  {
    const pond = { x: 11, z: -3 };
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
      const x = pond.x + dx, z = pond.z + dz;
      const d = Math.hypot(dx, dz * 1.3) + 0.6 * (noise(x, z, 2, 340) - 0.5);
      if (d > 3 || !rockAt(x, z) || topAt(x, z) !== 0 || distanceAt(x, z) < 2 || get(x, 1, z)) continue;
      set(x, 0, z, m.ice);
    }
    features.pond = pond;
    let boulders = 0;
    for (const [x, z] of spots) {
      if (boulders >= 5) break;
      if (hash(x, z, 350) < 0.7 || get(x, 1, z) || get(x, 0, z) !== m.snow || distanceAt(x, z) < 3) continue;
      if (Math.hypot(x - pond.x, z - pond.z) < 5 || Math.abs(x - H.x) <= H.hx + 2 && Math.abs(z - H.z) <= H.hz + 2) continue;
      const big = hash(x, z, 351) > 0.5;
      set(x, 1, z, m.slate);
      if (big) { b.putInAir(x + 1, 1, z, m.shale); b.putInAir(x, 1, z + 1, m.slate); set(x, 2, z, m.shale); }
      b.putInAir(x, big ? 3 : 2, z, m.snow);
      boulders++;
    }
  }

  // Snow dust on the hut roof and on flat stone tops.
  for (let z = hz0 - 2; z <= hz1 + 2; z++) for (let x = hx0 - 2; x <= hx1 + 2; x++) {
    for (let y = H.walls + 1; y <= H.walls + 5; y++) {
      const v = get(x, y, z);
      if (v === m.slatework && !get(x, y + 1, z) && hash(x, z, 330 + y) > 0.45) { set(x, y + 1, z, m.snow); break; }
    }
  }

  features.pruned = b.prune([0, -2, 0]);
  return { grid, features: { ...t.features, ...features } };
}
