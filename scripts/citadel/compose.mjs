// F7: compositor de la ciudadela de Main. Arma con el kit de F6 (las piezas tal cual) una ciudadela sobre las rocas de
// terrain.mjs y devuelve `{ grid, features }`. Puro y determinista; los errores empiezan con `citadel: `.
// Frente a la cámara: la pose general mira desde +x+z, así que lo alto va atrás del centro y las terrazas bajan hacia
// +x+z. El satélite queda a la izquierda de pantalla (−x+z) y el peñón a la derecha (+x−z).
import * as kit from "../../ui/src/scene/kit/kit.mjs";
import { cellAt, gridIndex, material as m, neighbors, vegetation } from "../../ui/src/scene/baked/grid.mjs";
import { GRID, MAIN_TOP, PINNACLE, ROCK, SATELLITE, disc, mainTerrain } from "./terrain.mjs";

export const PALACE = Object.freeze({ x: -4, z: -6 });
// Loggia box (A) and upper hall (B): sizes give whole arcades of span 5 with shared piers (6n + 1 cells).
const A = { x0: PALACE.x - 22, x1: PALACE.x + 22, z0: PALACE.z - 16, z1: PALACE.z + 16, base: 5, roof: 14 };
const B = { x0: PALACE.x - 15, x1: PALACE.x + 15, z0: PALACE.z - 12, z1: PALACE.z + 12, base: 15, roof: 24 };
const T1_TOP = 4;

const kitCode = {
  limestone: m.ashlar, smoothstone: m.smoothstone, chiseled: m.chiseled, cobble: m.cobble, cracked: m.cracked,
  mossy: m.mossy, shale: m.shalework, slate: m.slatework, copper: m.copper, oak: m.oak, gold: m.gold,
  glazed: m.glazed, window: m.window, wire: m.wire, lantern: m.lantern, plaster: m.plaster, roof: m.roof,
};
/** fixes-c: the citadel's architecture palette (none red), for test-citadel's bridge.suspension. */
export const citadelKitCodes = Object.freeze([...new Set(Object.values(kitCode))]);

export function bakeMainIsland(seed) {
  if (!Number.isInteger(seed) || seed < 1 || seed > 0xffffffff) {
    throw new Error(`citadel: seed debe ser un entero entre 1 y 4294967295 (recibido ${String(seed)})`);
  }
  const { grid, masks, features: ground, helpers } = mainTerrain(seed);
  const { hash, noise } = helpers;
  const { rockAt, distanceAt, isRim } = masks;
  const get = (x, y, z) => cellAt(grid, x, y, z);
  const set = (x, y, z, value) => {
    const index = gridIndex(grid, x, y, z);
    if (index < 0) throw new Error(`citadel: vóxel fuera de la grilla en ${x},${y},${z}`);
    grid.cells[index] = value;
  };
  const isMain = (x, z) => rockAt(x, z) === ROCK.main;
  // Corridors at T0 level for the galleries that lead to each bridge (notches in T1).
  const corridors = [
    { x0: -26, x1: -12, z0: SATELLITE.z - 4, z1: SATELLITE.z + 2 },
    { x0: 13, x1: 28, z0: PINNACLE.z - 1, z1: PINNACLE.z + 5 },
  ];
  const inCorridor = (x, z) => corridors.some((c) => x >= c.x0 && x <= c.x1 && z >= c.z0 && z <= c.z1);
  const isT1 = (x, z) => isMain(x, z) && distanceAt(x, z) >= 7 && !inCorridor(x, z);
  const surface = (x, z) => (isT1(x, z) ? T1_TOP : isRim(x, z) ? MAIN_TOP - 1 : isMain(x, z) ? MAIN_TOP : -Infinity);
  const claimed = new Set();
  const ck = (x, z) => `${x},${z}`;
  const claim = (x, z) => claimed.add(ck(x, z));
  const free = (x, z) => !claimed.has(ck(x, z));

  const features = {
    pieces: [], terraces: [], waterfalls: [], bridges: {}, colonnade: null, dome: null, pruned: null,
    drips: ground.drips, roots: ground.roots, lobes: ground.lobes, spires: [],
  };

  function place(piece, at, { allowOverlap = false, fill = null } = {}) {
    const placed = kit.transform(piece, at);
    const cells = [], codes = [];
    for (const b of placed.blocks) {
      const code = kitCode[b.kind];
      if (code === undefined) throw new Error(`citadel: tipo sin código ${b.kind}`);
      const current = get(b.x, b.y, b.z);
      if (!allowOverlap && current && !vegetation.has(current)) {
        throw new Error(`citadel: ${piece.name} se superpone en ${b.x},${b.y},${b.z}`);
      }
      set(b.x, b.y, b.z, code);
      cells.push([b.x, b.y, b.z]);
      codes.push(code);
    }
    const entry = { name: piece.name, origin: { x: 0, y: 0, z: 0, rotation: 0, ...at }, cells, codes, local: piece, fill };
    features.pieces.push(entry);
    return entry;
  }
  const box = (x0, x1, y0, y1, z0, z1, value) => {
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) set(x, y, z, value);
  };
  const ring = (cx, cz, r, y0, y1, value, every = 0, alt = value) => {
    const outer = disc(r), inner = new Set(disc(r - 1).map(([x, z]) => `${x},${z}`));
    for (let y = y0; y <= y1; y++) for (const [dx, dz] of outer) {
      if (inner.has(`${dx},${dz}`)) continue;
      const step = Math.round((Math.atan2(dz, dx) + Math.PI) * r);
      set(cx + dx, y, cz + dz, every && step % every === 0 ? alt : value);
    }
  };
  const mainColumns = [];
  for (let z = GRID.minZ; z < GRID.minZ + GRID.depth; z++) {
    for (let x = GRID.minX; x < GRID.minX + GRID.width; x++) if (isMain(x, z)) mainColumns.push([x, z]);
  }

  // ---------- T1: terrace with a retaining wall, 7 in from the edge ----------
  const t1Edge = (x, z) => isT1(x, z) && neighbors.some(([dx, dz]) => !isT1(x + dx, z + dz));
  for (const [x, z] of mainColumns) {
    if (!isT1(x, z)) continue;
    const edge = t1Edge(x, z);
    for (let y = 1; y < T1_TOP; y++) set(x, y, z, edge ? m.ashlar : m.earth);
    set(x, T1_TOP, z, edge ? m.smoothstone : noise(x, z, 5, 100) > 0.6 ? m.moss : m.grass);
  }

  // ---------- palace A: loggia of span-5 arches on the four faces, inner wall with windows ----------
  for (let z = A.z0; z <= A.z1; z++) for (let x = A.x0; x <= A.x1; x++) {
    set(x, T1_TOP, z, (x + z) % 4 === 0 ? m.chiseled : m.smoothstone);
    claim(x, z);
  }
  const archA = kit.arch({ span: 5, height: 3, kind: "limestone", keystone: "chiseled" });
  const archB = kit.arch({ span: 5, height: 3, kind: "limestone", keystone: "chiseled", fill: "glazed" });
  function arcade(piece, from, to, fixed, axis, rotation, y, opts = {}) {
    const centers = [];
    for (let c = from + 3; c + 3 <= to; c += 6) centers.push(c);
    for (const c of centers) {
      const at = axis === "x" ? { x: c, y, z: fixed, rotation } : { x: fixed, y, z: c, rotation };
      place(piece, at, { allowOverlap: true, ...opts });
    }
    return centers;
  }
  const aCentersX = arcade(archA, A.x0 + 4, A.x1 - 4, A.z1, "x", 0, A.base);
  arcade(archA, A.x0 + 4, A.x1 - 4, A.z0, "x", 180, A.base);
  const aCentersZ = arcade(archA, A.z0 + 4, A.z1 - 4, A.x1, "z", 270, A.base);
  arcade(archA, A.z0 + 4, A.z1 - 4, A.x0, "z", 90, A.base);
  // Inner wall two cells in, windows in alternate bays.
  const inner = { x0: A.x0 + 2, x1: A.x1 - 2, z0: A.z0 + 2, z1: A.z1 - 2 };
  for (let y = A.base; y < A.roof; y++) {
    for (let x = inner.x0; x <= inner.x1; x++) for (const z of [inner.z0, inner.z1]) {
      const bay = aCentersX.findIndex((c) => Math.abs(x - c) <= 1);
      set(x, y, z, bay >= 0 && bay % 2 === 0 && y >= A.base + 2 && y <= A.base + 5 ? m.window : m.ashlar);
    }
    for (let z = inner.z0; z <= inner.z1; z++) for (const x of [inner.x0, inner.x1]) {
      const bay = aCentersZ.findIndex((c) => Math.abs(z - c) <= 1);
      set(x, y, z, bay >= 0 && bay % 2 === 0 && y >= A.base + 2 && y <= A.base + 5 ? m.window : m.ashlar);
    }
  }
  // Front door: the two central bays of the inner wall are open (air) for the entrance hall.
  for (let y = A.base; y < A.base + 5; y++) for (let x = PALACE.x - 2; x <= PALACE.x + 2; x++) set(x, y, inner.z1, m.air);
  box(A.x0, A.x1, A.roof, A.roof, A.z0, A.z1, m.smoothstone);
  for (let x = A.x0; x <= A.x1; x++) for (const z of [A.z0, A.z1]) set(x, A.roof, z, m.chiseled);
  for (let z = A.z0; z <= A.z1; z++) for (const x of [A.x0, A.x1]) set(x, A.roof, z, m.chiseled);

  // Roof stairs at the back (T1 -> A roof), and the crenellated parapet with a gap for them.
  const roofStair = { x: PALACE.x + 9, from: PALACE.x };
  // Parapet of the A roof.
  const parapet = (from, to, fixed, axis, rotation) => {
    const length = to - from + 1;
    if (length < 1) return;
    const c = from + Math.floor((length - 1) / 2);
    place(kit.wall({ length, height: 1, crenels: true, kind: "limestone", cap: "chiseled" }),
      axis === "x" ? { x: c, y: A.roof + 1, z: fixed, rotation } : { x: fixed, y: A.roof + 1, z: c, rotation }, { allowOverlap: true });
  };
  parapet(A.x0 + 4, A.x1 - 4, A.z1, "x", 0);
  parapet(A.x0 + 4, roofStair.x - 3, A.z0, "x", 0);
  parapet(roofStair.x + 3, A.x1 - 4, A.z0, "x", 0);
  parapet(A.z0 + 4, A.z1 - 4, A.x0, "z", 90);
  parapet(A.z0 + 4, A.z1 - 4, A.x1, "z", 90);

  // ---------- palace B: glazed arcade with buttresses ----------
  box(B.x0, B.x1, A.roof, A.roof, B.z0, B.z1, m.smoothstone);
  const bCentersX = arcade(archB, B.x0, B.x1, B.z1, "x", 0, B.base, { fill: "glazed" });
  arcade(archB, B.x0, B.x1, B.z0, "x", 180, B.base, { fill: "glazed" });
  const bCentersZ = arcade(archB, B.z0, B.z1, B.x1, "z", 270, B.base, { fill: "glazed" });
  arcade(archB, B.z0, B.z1, B.x0, "z", 90, B.base, { fill: "glazed" });
  const pier = kit.buttress({ height: 8, depth: 3, width: 1, kind: "limestone", cap: "chiseled" });
  for (const c of bCentersX.slice(0, -1)) {
    place(pier, { x: c + 3, y: B.base, z: B.z1 + 1, rotation: 0 });
    place(pier, { x: c + 3, y: B.base, z: B.z0 - 1, rotation: 180 });
  }
  for (const c of bCentersZ.slice(0, -1)) {
    place(pier, { x: B.x1 + 1, y: B.base, z: c + 3, rotation: 270 });
    place(pier, { x: B.x0 - 1, y: B.base, z: c + 3, rotation: 90 });
  }
  box(B.x0, B.x1, B.roof, B.roof, B.z0, B.z1, m.smoothstone);
  for (let x = B.x0; x <= B.x1; x++) for (const z of [B.z0, B.z1]) set(x, B.roof, z, m.chiseled);
  for (let z = B.z0; z <= B.z1; z++) for (const x of [B.x0, B.x1]) set(x, B.roof, z, m.chiseled);
  for (let x = B.x0; x <= B.x1; x += 2) for (const z of [B.z0, B.z1]) set(x, B.roof + 1, z, m.chiseled);
  for (let z = B.z0; z <= B.z1; z += 2) for (const x of [B.x0, B.x1]) set(x, B.roof + 1, z, m.chiseled);

  // ---------- drum, copper dome and lantern ----------
  const DOME_R = 11, drumBase = B.roof + 1, drumRows = 5;
  ring(PALACE.x, PALACE.z, DOME_R, drumBase, drumBase, m.chiseled);
  ring(PALACE.x, PALACE.z, DOME_R, drumBase + 1, drumBase + drumRows - 2, m.ashlar, 3, m.window);
  ring(PALACE.x, PALACE.z, DOME_R, drumBase + drumRows - 1, drumBase + drumRows - 1, m.chiseled);
  ring(PALACE.x, PALACE.z, DOME_R + 1, drumBase + drumRows - 1, drumBase + drumRows - 1, m.chiseled);
  const domeBase = drumBase + drumRows;
  const domeEntry = place(kit.dome({ radius: DOME_R, kind: "copper", finialHeight: 0 }), { x: PALACE.x, y: domeBase, z: PALACE.z });
  const lanternBase = domeBase + DOME_R + 1;
  const lanternColumn = kit.column({ height: 5, radius: 0, kind: "smoothstone", capital: "chiseled" });
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    place(lanternColumn, { x: PALACE.x + Math.round(2 * Math.cos(a)), y: lanternBase, z: PALACE.z + Math.round(2 * Math.sin(a)) },
      { allowOverlap: true });
  }
  place(kit.dome({ radius: 2, kind: "copper", finialHeight: 0 }), { x: PALACE.x, y: lanternBase + 5, z: PALACE.z }, { allowOverlap: true });
  const crown = place(kit.spire({ radius: 1, height: 14, kind: "copper", tip: "gold", tipHeight: 3 }),
    { x: PALACE.x, y: lanternBase + 8, z: PALACE.z });
  features.dome = { x: PALACE.x, z: PALACE.z, radius: DOME_R, base: domeBase, drum: { base: drumBase, rows: drumRows } };
  features.spires.push({ entry: crown, role: "lantern" });

  // ---------- corner towers of A with copper spires; pinnacles at the corners of B ----------
  const TOWER_TOP = 26;
  function tower(cx, cz, half, y0, top, spireOpts, crenelKind = "chiseled") {
    for (let y = y0; y <= top; y++) for (let z = cz - half; z <= cz + half; z++) for (let x = cx - half; x <= cx + half; x++) {
      const wallCell = Math.abs(x - cx) === half || Math.abs(z - cz) === half;
      if (!wallCell && y !== top) { set(x, y, z, m.air); continue; }
      const face = Math.abs(x - cx) === half && Math.abs(z - cz) === half ? "corner" : "face";
      let value = face === "corner" ? m.chiseled : m.ashlar;
      if (y === top || (y - y0) % 9 === 0) value = m.chiseled;
      else if (face === "face" && (x === cx || z === cz) && (y - y0) % 4 >= 1 && (y - y0) % 4 <= 2) value = m.window;
      set(x, y, z, value);
    }
    for (let z = cz - half; z <= cz + half; z++) for (let x = cx - half; x <= cx + half; x++) {
      const rim = Math.abs(x - cx) === half || Math.abs(z - cz) === half;
      if (rim && (x + z) % 2 === 0) set(x, top + 1, z, kitCode[crenelKind]);
    }
    for (const x of [cx - half, cx + half]) for (const z of [cz - half, cz + half]) set(x, top + 1, z, m.lantern);
    if (spireOpts) {
      const entry = place(kit.spire(spireOpts), { x: cx, y: top + 1, z: cz }, { allowOverlap: true });
      features.spires.push({ entry, role: "tower" });
    }
  }
  // Plinth: anything of A or its towers standing beyond T1 gets a masonry base down to T0.
  for (let z = A.z0 - 3; z <= A.z1 + 3; z++) for (let x = A.x0 - 3; x <= A.x1 + 3; x++) {
    const inTower = (Math.abs(x - A.x0) <= 3 || Math.abs(x - A.x1) <= 3) && (Math.abs(z - A.z0) <= 3 || Math.abs(z - A.z1) <= 3);
    const inA = x >= A.x0 && x <= A.x1 && z >= A.z0 && z <= A.z1;
    if ((inA || inTower) && !isT1(x, z) && isMain(x, z)) for (let y = surface(x, z) + 1; y <= T1_TOP; y++) set(x, y, z, m.ashlar);
  }
  for (const [cx, cz] of [[A.x0, A.z0], [A.x0, A.z1], [A.x1, A.z0], [A.x1, A.z1]]) {
    // The corner nearest the camera (+x+z) stays low so the dome reads over it.
    const front = cx === A.x1 && cz === A.z1;
    tower(cx, cz, 3, A.base, front ? 16 : TOWER_TOP,
      front ? { radius: 1, height: 18, kind: "copper", tip: "gold", tipHeight: 1 } : { radius: 2, height: 30, kind: "copper", tip: "gold", tipHeight: 2 });
    for (let z = cz - 3; z <= cz + 3; z++) for (let x = cx - 3; x <= cx + 3; x++) claim(x, z);
  }
  for (const [cx, cz] of [[B.x0, B.z0], [B.x0, B.z1], [B.x1, B.z0], [B.x1, B.z1]]) {
    const entry = place(kit.spire({ radius: 1, height: 18, kind: "copper", tip: "gold", tipHeight: 1 }), { x: cx, y: B.roof + 1, z: cz },
      { allowOverlap: true });
    features.spires.push({ entry, role: "pinnacle" });
  }

  // ---------- stairs between the levels ----------
  const t1Max = (axis, fixed, dir) => {
    let best = null;
    for (let s = 0; s < 60; s++) {
      const x = axis === "z" ? fixed : PALACE.x + dir * s, z = axis === "z" ? PALACE.z + dir * s : fixed;
      if (isT1(x, z)) best = s;
    }
    return best;
  };
  const stairs = [];
  {
    // +z: from T0 up to T1, width 5 on the axis of the palace.
    const s = t1Max("z", PALACE.x, 1);
    const zEdge = PALACE.z + s;
    const entry = place(kit.stairs({ width: 5, rise: T1_TOP, kind: "cobble", tread: "smoothstone" }),
      { x: PALACE.x, y: 1, z: zEdge + T1_TOP, rotation: 0 }, { allowOverlap: true });
    for (let z = zEdge + 1; z <= zEdge + T1_TOP + 2; z++) for (let x = PALACE.x - 2; x <= PALACE.x + 2; x++) claim(x, z);
    stairs.push({ from: [PALACE.x, 1, zEdge + T1_TOP + 1], to: [PALACE.x, T1_TOP + 1, zEdge - 1], entry });
  }
  {
    const s = t1Max("x", PALACE.z, 1);
    const xEdge = PALACE.x + s;
    const entry = place(kit.stairs({ width: 5, rise: T1_TOP, kind: "cobble", tread: "smoothstone" }),
      { x: xEdge + T1_TOP, y: 1, z: PALACE.z, rotation: 270 }, { allowOverlap: true });
    for (let x = xEdge + 1; x <= xEdge + T1_TOP + 2; x++) for (let z = PALACE.z - 2; z <= PALACE.z + 2; z++) claim(x, z);
    stairs.push({ from: [xEdge + T1_TOP + 1, 1, PALACE.z], to: [xEdge - 1, T1_TOP + 1, PALACE.z], entry });
  }
  {
    // Back: T1 -> A roof, rise 10, climbing towards +x along the back arcade; its top tread meets the roof edge.
    const rise = A.roof - T1_TOP;
    const entry = place(kit.stairs({ width: 3, rise, kind: "cobble", tread: "smoothstone" }),
      { x: roofStair.from, y: T1_TOP + 1, z: A.z0 - 2, rotation: 90 }, { allowOverlap: true });
    for (let x = roofStair.from; x < roofStair.from + rise; x++) for (let z = A.z0 - 3; z <= A.z0 - 1; z++) claim(x, z);
    stairs.push({ from: [roofStair.from - 1, T1_TOP + 1, A.z0 - 2], to: [roofStair.x, A.roof + 1, A.z0], entry });
  }

  // ---------- fixes-c: suspension rig for a bridge ----------
  // The overview cameras look from +x+z and Main's rim hides both decks, so each bridge gets a pylon at each head that
  // rises `rise` cells over its deck (light stone in bands, a lantern on each leg), a portal beam across the deck, two
  // `wire` cables that sag between the leg tops (one per rail row) and hangers down to the deck or rail. Every cell is
  // 6-connected (steps get a filler cell, like the rope rail) and goes into bridge.cells; pylons, cables, hangers and
  // backstays are listed for test-citadel (bridge.suspension, bridge.visible).
  // The stone bridge's Main pylon rises higher so its cap clears the gallery roof next to it (y = 13, merlons at 14).
  const PYLON_RISE = 12, MAIN_RISE = 17, CABLE_SAG = 3;
  function rigger(bridge) {
    const own = new Set();
    // A cable may cross its own portal beam (skewed heads): that cell stays beam.
    const add = (x, y, z, value) => {
      const index = gridIndex(grid, x, y, z);
      if (value === m.wire && own.has(index)) return false;
      const current = get(x, y, z);
      if (current && !vegetation.has(current)) throw new Error(`citadel: el puente colgante choca en ${x},${y},${z} (${current})`);
      own.add(index);
      set(x, y, z, value);
      bridge.cells.push([x, y, z]);
      return true;
    };
    // A wire through consecutive columns [x, y, fixed] in row z; `fixed` ends are existing blocks (a leg cap, an
    // anchor). A step of dy gets |dy| filler cells on the side that is not fixed, so the wire stays face-connected.
    // Its cell list keeps a crossed beam cell, so the list alone is connected.
    const wire = (z, cols) => {
      const cells = [];
      const put = (x, y) => { add(x, y, z, m.wire); cells.push([x, y, z]); };
      cols.forEach(([x, y, fixed], i) => {
        if (!fixed) put(x, y);
        if (!i) return;
        const [px, py, pFixed] = cols[i - 1];
        if (y < py) for (let k = y + 1; k <= py; k++) fixed ? put(px, k - 1) : put(x, k);
        if (y > py) for (let k = py + 1; k <= y; k++) pFixed ? put(x, k - 1) : put(px, k);
      });
      return cells;
    };
    return { add, wire };
  }
  function suspend(bridge, heads, hangerXs) {
    const { add, wire } = rigger(bridge);
    bridge.pylons = heads.map(({ legs, deck, rise = PYLON_RISE }) => {
      const top = deck + rise;
      for (const [x, z, ground] of legs) {
        for (let y = ground + 1; y <= top; y++) {
          const k = y - ground - 1;
          add(x, y, z, k < 2 ? m.smoothstone : y === top || k % 3 === 2 ? m.chiseled : m.plaster);
        }
        add(x, top + 1, z, m.lantern);
        claim(x, z);
      }
      // Portal beam between the two legs, two cells under their caps (a 4-connected line in x-z).
      const [[ax, az], [bx, bz]] = legs;
      for (let x = ax, z = az; ;) {
        if (z !== bz) z += Math.sign(bz - z); else x += Math.sign(bx - x);
        if (x === bx && z === bz) break;
        add(x, top - 2, z, m.chiseled);
      }
      return { legs: legs.map(([x, z]) => [x, z]), deck, top, lanterns: legs.map(([x, z]) => [x, top + 1, z]) };
    });
    bridge.cables = [];
    bridge.hangers = [];
    bridge.backstays = [];
    for (let side = 0; side < 2; side++) {
      const [ax, z] = heads[0].legs[side], [bx, bz] = heads[1].legs[side];
      if (bz !== z) throw new Error(`citadel: cable fuera de fila (${z} / ${bz})`);
      const ya = bridge.pylons[0].top, yb = bridge.pylons[1].top, dir = Math.sign(bx - ax), span = Math.abs(bx - ax);
      const cols = [[ax, ya, true]];
      for (let i = 1; i < span; i++) {
        const t = i / span;
        cols.push([ax + dir * i, Math.round(ya + (yb - ya) * t - CABLE_SAG * 4 * t * (1 - t)), false]);
      }
      cols.push([bx, yb, true]);
      const cells = wire(z, cols);
      bridge.cables.push({ z, from: [ax, ya], to: [bx, yb], cells });
      for (const hx of hangerXs) {
        const cableY = Math.min(...cells.filter(([x]) => x === hx).map(([, y]) => y));
        const hanger = [];
        let y = cableY - 1;
        for (; !get(hx, y, z); y--) {
          if (cableY - y > 24) throw new Error(`citadel: péndola sin tablero en ${hx},${z}`);
          add(hx, y, z, m.wire); hanger.push([hx, y, z]);
        }
        bridge.hangers.push({ x: hx, z, top: cableY, bottom: y, cells: hanger });
      }
    }
  }
  // Backstays: from each leg cap of a pylon, a wire that runs `out` (+1 or -1 in x, away from the gap) and drops one
  // cell every three until it rests on a block or meets one (within 10 cells, or it is not built). Run after the
  // galleries, whose roofs they land on.
  function backstay(bridge, head, out) {
    const { wire } = rigger(bridge);
    const { legs, top } = bridge.pylons[head];
    for (const [x0, z] of legs) {
      const cols = [[x0, top, true]];
      let anchored = false;
      for (let k = 1; k <= 10 && !anchored; k++) {
        const x = x0 + out * k, y = top - Math.floor(k / 3);
        const current = get(x, y, z);
        anchored = Boolean(current && !vegetation.has(current)) || Boolean(get(x, y - 1, z));
        cols.push([x, y, Boolean(current && !vegetation.has(current))]);
      }
      if (!anchored) throw new Error(`citadel: tirante sin anclaje desde ${x0},${top},${z}`);
      bridge.backstays.push({ z, from: [x0, top], cells: wire(z, cols) });
    }
  }

  // ---------- satellite: floor, colonnade and stone bridge ----------
  const satCells = [];
  for (let z = GRID.minZ; z < GRID.minZ + GRID.depth; z++) for (let x = GRID.minX; x < GRID.minX + GRID.width; x++) {
    if (rockAt(x, z) === ROCK.satellite) satCells.push([x, z]);
  }
  for (const [x, z] of satCells) {
    const d = Math.hypot(x - SATELLITE.x, z - SATELLITE.z);
    const pattern = Math.round(d) % 3 === 0 || (x - SATELLITE.x === 0 || z - SATELLITE.z === 0) ? m.chiseled : m.smoothstone;
    set(x, SATELLITE.top, z, d > SATELLITE.radius - 0.5 && hash(x, z, 120) > 0.55 ? m.moss : pattern);
  }
  const COL_R = 6, COL_H = 11;
  const colonnade = { x: SATELLITE.x, z: SATELLITE.z, radius: COL_R, floor: SATELLITE.top, columns: [] };
  const shaft = kit.column({ height: COL_H, radius: 0, kind: "smoothstone", capital: "chiseled" });
  for (let i = 0; i < 10; i++) {
    // Phase chosen so a gap between two columns faces the stone bridge (row z = S.z - 1).
    const a = (i * Math.PI) / 5 + Math.PI / 18;
    const x = SATELLITE.x + Math.round(COL_R * Math.cos(a)), z = SATELLITE.z + Math.round(COL_R * Math.sin(a));
    const entry = place(shaft, { x, y: SATELLITE.top + 1, z }, { allowOverlap: true });
    colonnade.columns.push({ x, z, entry });
  }
  const ringTop = SATELLITE.top + 1 + COL_H;
  {
    const outer = disc(COL_R + 1), innerSet = new Set(disc(COL_R - 1).map(([x, z]) => `${x},${z}`));
    for (let y = ringTop; y <= ringTop; y++) for (const [dx, dz] of outer) {
      if (innerSet.has(`${dx},${dz}`)) continue;
      const x = SATELLITE.x + dx, z = SATELLITE.z + dz;
      set(x, y, z, noise(x * 2, z * 2 + y, 3, 121) > 0.62 ? m.mossy : y === ringTop ? m.smoothstone : m.chiseled);
    }
  }
  set(SATELLITE.x, SATELLITE.top + 1, SATELLITE.z, m.chiseled);
  set(SATELLITE.x, SATELLITE.top + 2, SATELLITE.z, m.lantern);
  colonnade.ringY = ringTop;
  features.colonnade = colonnade;

  const stone = { cells: [], pieces: [] };
  {
    const zc = SATELLITE.z - 1;
    const rows = [zc - 2, zc - 1, zc, zc + 1, zc + 2];
    let xe = -Infinity, xs = -Infinity;
    // The westmost Main column that every bridge row shares.
    for (const z of rows) {
      for (let x = GRID.minX; x < PALACE.x; x++) if (isMain(x, z)) { xe = Math.max(xe, x); break; }
    }
    for (const z of rows) for (let x = GRID.minX; x < xe; x++) if (rockAt(x, z) === ROCK.satellite) xs = Math.max(xs, x);
    // Bridgehead: raise the ledge to y = 0 on the bridge rows and clear vines in the corridor.
    for (const z of [zc - 3, ...rows, zc + 3]) for (let x = xs + 1; x < xe; x++) {
      for (let y = -40; y <= 12; y++) if (vegetation.has(get(x, y, z))) set(x, y, z, m.air);
    }
    const rise = 5;
    const entry = place(kit.stairs({ width: 5, rise, kind: "limestone", tread: "smoothstone" }),
      { x: xe - rise, y: -5, z: zc, rotation: 90 }, { allowOverlap: true });
    stone.pieces.push(entry);
    // Level deck from the foot of the stairs to the satellite floor (y = -5), around the columns' bases.
    for (let x = xs + 1; x < xe - rise; x++) for (const z of rows) {
      if (!get(x, -5, z)) { set(x, -5, z, m.smoothstone); stone.cells.push([x, -5, z]); }
    }
    // Stepped balustrade: one railing piece per pair of treads, only where it stays under y = 0 (fixes-c: higher up
    // the suspension hangers take its place, so the y = 0 plane outside the rocks does not fill up).
    const railHeight = kit.bounds(kit.railing({ length: 2 })).height;
    for (let x = xe - rise; x < xe; x += 2) {
      const treadY = Math.min(-1, x + 1 - xe);
      if (treadY + railHeight >= 0) continue;
      for (const z of [zc - 2, zc + 2]) {
        stone.pieces.push(place(kit.railing({ length: 2, post: "chiseled", rail: "smoothstone", baluster: "wire" }),
          { x, y: treadY + 1, z, rotation: 0 }, { allowOverlap: true }));
      }
    }
    // Arch under the bridge, its crown under the deck.
    const gapMid = Math.round((xs + xe) / 2);
    const under = kit.arch({ span: 5, height: 2, thickness: 3, kind: "limestone", keystone: "chiseled" });
    const archHeight = kit.bounds(under).height;
    const underEntry = place(under, { x: gapMid, y: -6 - archHeight + 1, z: zc }, { allowOverlap: true });
    stone.pieces.push(underEntry);
    // Vines that would hang only from the arch go.
    for (const [x, y, z] of underEntry.cells) for (let k = y - 1; vegetation.has(get(x, k, z)); k--) set(x, k, z, m.air);
    for (const p of stone.pieces) stone.cells.push(...p.cells);
    // Pylons at the outer deck rows: on the rim of Main, and on the last deck cell by the satellite (its rock edge on
    // row zc + 2 holds the base, capital and ring of a colonnade column). One hanger halfway, 3 cells from each leg.
    suspend(stone, [
      { legs: [[xe, zc - 2, surface(xe, zc - 2)], [xe, zc + 2, surface(xe, zc + 2)]], deck: -1, rise: MAIN_RISE },
      { legs: [[xs + 1, zc - 2, SATELLITE.top], [xs + 1, zc + 2, SATELLITE.top]], deck: SATELLITE.top },
    ], [xe - 3]);
    stone.from = [xe + 2, 1, zc];
    stone.to = [xs - 1, SATELLITE.top + 1, zc];
    stone.ends = { main: xe, satellite: xs, rows };
    for (const z of rows) for (let x = xe; x <= xe + 3; x++) claim(x, z);
  }
  features.bridges.stone = stone;

  // ---------- pinnacle: watchtower and rope bridge ----------
  {
    tower(PINNACLE.x, PINNACLE.z, 2, PINNACLE.top + 1, PINNACLE.top + 16,
      { radius: 1, height: 20, kind: "copper", tip: "gold", tipHeight: 2 }, "smoothstone");
    for (let y = PINNACLE.top + 1; y <= PINNACLE.top + 3; y++) set(PINNACLE.x - 2, y, PINNACLE.z, m.air);
  }
  const rope = { cells: [], posts: [], deck: [] };
  {
    const z0 = PINNACLE.z + 2, rows = [z0, z0 + 1];
    let xe = Infinity, xp = Infinity;
    for (const z of rows) {
      let last = -Infinity;
      for (let x = 0; x < GRID.minX + GRID.width; x++) if (isMain(x, z)) last = x;
      xe = Math.min(xe, last);
    }
    for (const z of rows) for (let x = xe + 1; x < GRID.minX + GRID.width; x++) {
      if (rockAt(x, z) === ROCK.pinnacle) { xp = Math.min(xp, x); break; }
    }
    for (const z of [z0 - 2, z0 - 1, ...rows, z0 + 2, z0 + 3]) for (let x = xe + 1; x < xp; x++) {
      for (let y = -40; y <= 12; y++) if (vegetation.has(get(x, y, z))) set(x, y, z, m.air);
    }
    const n = xp - xe - 1; // cells over the gap
    const y0 = MAIN_TOP - 1, y1 = PINNACLE.top, SAG = 2.6;
    const profile = [];
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0 : i / (n - 1);
      profile.push(Math.round(y0 + (y1 - y0) * t - SAG * 4 * t * (1 - t)));
    }
    for (let pass = 0; pass < 4; pass++) for (let i = 1; i < n; i++) {
      if (profile[i] < profile[i - 1] - 1) profile[i] = profile[i - 1] - 1;
      if (profile[i - 1] < profile[i] - 1) profile[i - 1] = profile[i] - 1;
    }
    const add = (x, y, z, value) => { set(x, y, z, value); rope.cells.push([x, y, z]); };
    for (let i = 0; i < n; i++) {
      const x = xe + 1 + i, y = profile[i];
      for (const z of rows) { add(x, y, z, m.oak); rope.deck.push([x, y, z]); }
      if (i > 0 && profile[i - 1] !== y) {
        // Support cell under the higher plank, at the lower level.
        const hx = profile[i - 1] > y ? x - 1 : x;
        for (const z of rows) add(hx, Math.min(profile[i - 1], y), z, m.oak);
      }
    }
    // Posts every 3 planks (and at both ends) on outrigger planks, rope of wire two above the deck.
    const postAt = (i) => i === 0 || i === n - 1 || i % 3 === 0;
    for (const z of [z0 - 1, z0 + 2]) {
      for (let i = 0; i < n; i++) {
        const x = xe + 1 + i, y = profile[i];
        if (postAt(i)) {
          add(x, y, z, m.oak);
          add(x, y + 1, z, m.oak);
          rope.posts.push([x, y + 1, z]);
        }
        add(x, y + 2, z, m.wire);
        if (i > 0 && profile[i - 1] !== y) {
          const hx = profile[i - 1] > y ? x - 1 : x;
          add(hx, Math.min(profile[i - 1], y) + 2, z, m.wire);
        }
      }
    }
    // fixes-c: the anchor posts became pylons. They stand on rock: the last Main column and the first pinnacle column
    // of each rail row; hangers every 3 from the Main leg of the first row.
    const anchors = [z0 - 1, z0 + 2].map((z) => {
      let ax = xe, px = xp;
      while (!isMain(ax, z) && ax > xe - 6) ax--;
      while (rockAt(px, z) !== ROCK.pinnacle && px < xp + 6) px++;
      return { z, ax, px };
    });
    const hang = [];
    for (let x = anchors[0].ax + 3; x < Math.min(...anchors.map((a) => a.px)); x += 3) hang.push(x);
    suspend(rope, [
      { legs: anchors.map(({ z, ax }) => [ax, z, surface(ax, z)]), deck: profile[0] },
      { legs: anchors.map(({ z, px }) => [px, z, PINNACLE.top]), deck: profile[n - 1] },
    ], hang);
    rope.from = [xe - 2, 1, z0];
    rope.to = [xp + 1, PINNACLE.top + 1, z0];
    rope.ends = { main: [xe + 1, profile[0]], pinnacle: [xe + n, profile[n - 1]], rows };
    rope.profile = profile;
    for (const z of [z0 - 1, ...rows, z0 + 2]) for (let x = xe - 3; x <= xe; x++) claim(x, z);
  }
  features.bridges.rope = rope;

  // ---------- galleries: covered arcades on T0 from each bridgehead towards the palace ----------
  const galleryArch = kit.arch({ span: 5, height: 4, kind: "limestone", keystone: "chiseled" });
  const galleryHeight = kit.bounds(galleryArch).height;
  function gallery(zc, start, dir) {
    let xStart = start;
    // Longest run of T0 (not T1, not ledge) along x on the five rows around zc.
    const okRow = (x) => [-2, -1, 0, 1, 2].every((dz) => isMain(x, zc + dz) && !isT1(x, zc + dz) && !isRim(x, zc + dz));
    for (let skip = 0; skip < 6 && !okRow(xStart); skip++) xStart -= dir;
    let length = 0;
    while (length < 40 && okRow(xStart + dir * length)) length++;
    const n = Math.floor((length - 1) / 6);
    if (n < 1) return 0;
    const span = 6 * n + 1;
    const x0 = dir > 0 ? xStart : xStart - span + 1;
    for (let i = 0; i < n; i++) {
      const c = x0 + 3 + 6 * i;
      place(galleryArch, { x: c, y: 1, z: zc + 2, rotation: 0 }, { allowOverlap: true });
      place(galleryArch, { x: c, y: 1, z: zc - 2, rotation: 180 }, { allowOverlap: true });
    }
    const roof = 1 + galleryHeight;
    box(x0, x0 + span - 1, roof, roof, zc - 2, zc + 2, m.smoothstone);
    for (const z of [zc - 2, zc + 2]) {
      place(kit.railing({ length: span, post: "chiseled", rail: "smoothstone", baluster: "wire" }),
        { x: x0 + Math.floor((span - 1) / 2), y: roof + 1, z, rotation: 0 }, { allowOverlap: true });
    }
    for (let x = x0; x < x0 + span; x++) for (let z = zc - 1; z <= zc + 1; z++) { set(x, 0, z, m.cobble); claim(x, z); }
    for (let x = x0; x < x0 + span; x++) for (const z of [zc - 2, zc + 2]) claim(x, z);
    return n;
  }
  features.galleries = [
    gallery(SATELLITE.z - 1, features.bridges.stone.ends.main + 2, 1),
    gallery(PINNACLE.z + 2, features.bridges.rope.ends.main[0] - 3, -1),
  ];
  // fixes-c: the stone bridge's Main pylon ties back onto the gallery roof behind it (the rope bridge has open
  // ground behind its pylon, too far down for a backstay).
  backstay(features.bridges.stone, 0, 1);

  // ---------- canals, fountains and waterfalls ----------
  function fountain(cx, cz, r) {
    const level = surface(cx, cz);
    for (const [dx, dz] of disc(r)) {
      const x = cx + dx, z = cz + dz;
      const d = Math.hypot(dx, dz);
      set(x, level, z, d > r - 1 ? m.chiseled : m.water);
      if (d > r - 1) set(x, level + 1, z, (dx + dz) % 2 === 0 ? m.smoothstone : m.chiseled);
      claim(x, z);
    }
    for (const [dx, dz] of disc(r + 2)) if (Math.hypot(dx, dz) > r) {
      const x = cx + dx, z = cz + dz;
      if (surface(x, z) === level && free(x, z)) { set(x, level, z, m.smoothstone); claim(x, z); }
    }
    set(cx, level + 1, cz, m.chiseled);
    set(cx, level + 2, cz, m.chiseled);
    set(cx, level + 3, cz, m.water);
    for (const [dx, dz] of neighbors) set(cx + dx, level + 2, cz + dz, m.water);
  }
  function canal(sx, sz, dx, dz, width, salt) {
    // Each lane walks from the fountain rim to its own first cell outside Main, then hangs its fall.
    const side = dx !== 0 ? [0, 1] : [1, 0];
    const length = 32 + Math.floor(hash(sx, sz, salt) * 12);
    const fall = { lanes: [], length, top: MAIN_TOP - 1 };
    for (let w = 0; w < width; w++) {
      let x = sx + side[0] * w, z = sz + side[1] * w;
      for (let step = 0; step < 80 && isMain(x, z); step++) {
        const level = surface(x, z);
        const prev = surface(x - dx, z - dz);
        if (step > 0 && prev > level) for (let y = level + 1; y <= prev; y++) set(x, y, z, m.water);
        set(x, level, z, m.water);
        if (isRim(x, z)) set(x, MAIN_TOP, z, m.water);
        claim(x, z);
        for (const b of [-1, width]) {
          if (w !== (b < 0 ? 0 : width - 1)) continue;
          const bx = x + side[0] * (b - w), bz = z + side[1] * (b - w);
          if (isMain(bx, bz) && free(bx, bz) && !isRim(bx, bz) && surface(bx, bz) === level) {
            set(bx, level, bz, m.smoothstone); claim(bx, bz);
          }
        }
        x += dx; z += dz;
      }
      for (let y = 12; y >= -60; y--) if (vegetation.has(get(x, y, z))) set(x, y, z, m.air);
      for (let k = 0; k < length; k++) {
        const y = MAIN_TOP - 1 - k;
        const value = k === length - 1 ? m.mistTail : k === length - 2 ? m.mistBlend : k === length - 3 ? m.mistWater : m.water;
        if (get(x, y, z) && !vegetation.has(get(x, y, z))) throw new Error(`citadel: la cascada choca en ${x},${y},${z}`);
        set(x, y, z, value);
      }
      fall.lanes.push([x, z]);
    }
    features.waterfalls.push(fall);
  }
  const frontFountain = { x: PALACE.x, z: A.z1 + 11 };
  fountain(frontFountain.x, frontFountain.z, 4);
  canal(frontFountain.x + 4, frontFountain.z, 1, 0, 2, 130);
  const backGarden = { x: A.x0 - 11, z: PALACE.z };
  fountain(backGarden.x, backGarden.z, 3);
  canal(backGarden.x - 3, backGarden.z, -1, 0, 2, 131);

  // ---------- paths and plazas ----------
  const pave = (x, z, value) => {
    if (!isMain(x, z) || !free(x, z) || isRim(x, z)) return;
    const level = surface(x, z);
    if (get(x, level + 1, z)) return;
    set(x, level, z, value);
    claim(x, z);
  };
  // T1 avenue from the front door to the stairs, and from the east face to the east stairs.
  for (let z = A.z1 + 1; z <= PALACE.z + 40; z++) for (let x = PALACE.x - 2; x <= PALACE.x + 2; x++) {
    if (isMain(x, z)) pave(x, z, Math.abs(x - PALACE.x) === 2 ? m.chiseled : m.smoothstone);
  }
  for (let x = A.x1 + 1; x <= PALACE.x + 52; x++) for (let z = PALACE.z - 2; z <= PALACE.z + 2; z++) {
    if (isMain(x, z)) pave(x, z, Math.abs(z - PALACE.z) === 2 ? m.chiseled : m.smoothstone);
  }
  // Ring paths: inside the T1 wall, and on T0 inside the parapet.
  for (const [x, z] of mainColumns) {
    const d = distanceAt(x, z);
    if (isT1(x, z) && d >= 8 && d < 10) pave(x, z, m.cobble);
    if (!isT1(x, z) && d >= 2.5 && d < 4.5) pave(x, z, noise(x, z, 3, 140) > 0.7 ? m.mossy : m.cobble);
  }
  // Courtyard around A on T1.
  for (const [x, z] of mainColumns) {
    if (!isT1(x, z)) continue;
    const ring2 = x >= A.x0 - 6 && x <= A.x1 + 6 && z >= A.z0 - 6 && z <= A.z1 + 6;
    if (ring2) pave(x, z, (x + z) % 3 === 0 ? m.chiseled : m.smoothstone);
  }

  // ---------- T0 parapet with lanterns ----------
  const wallPost = kit.wall({ length: 1, height: 2, kind: "limestone", cap: "smoothstone" });
  const wallCren = kit.wall({ length: 1, height: 2, kind: "limestone", cap: "smoothstone", crenels: true });
  for (const [x, z] of mainColumns) {
    const d = distanceAt(x, z);
    if (d < 1.5 || d >= 2.5 || !free(x, z) || isT1(x, z)) continue;
    if (noise(x, z, 9, 150) < 0.33) continue;
    if (get(x, 1, z) || get(x, 0, z) === m.water) continue;
    const crenel = (x + z) % 2 === 0;
    place(crenel ? wallCren : wallPost, { x, y: 1, z }, { allowOverlap: false });
    if (!crenel && hash(x, z, 151) < 0.2) set(x, 3, z, m.lantern);
    claim(x, z);
  }

  // ---------- T1 retaining wall buttresses ----------
  const prop = kit.buttress({ height: T1_TOP, depth: 2, width: 1, kind: "limestone", cap: "smoothstone" });
  for (const [x, z] of mainColumns) {
    if (!t1Edge(x, z)) continue;
    const out = neighbors.find(([dx, dz]) => !isT1(x + dx, z + dz));
    const [dx, dz] = out;
    const along = dx !== 0 ? z : x;
    if (((along % 7) + 7) % 7 !== 0) continue;
    const ox = x + dx, oz = z + dz;
    const cells = [[ox, oz], [ox + dx, oz + dz]];
    if (cells.some(([cx, cz]) => !free(cx, cz) || isT1(cx, cz) || !isMain(cx, cz) || isRim(cx, cz) || get(cx, 1, cz))) continue;
    const rotation = dz === 1 ? 0 : dz === -1 ? 180 : dx === 1 ? 270 : 90;
    place(prop, { x: ox, y: 1, z: oz, rotation });
    for (const [cx, cz] of cells) claim(cx, cz);
  }

  // ---------- gardens: parterres, flowers, round trees and pines ----------
  function roundTree(x, z, heightT, radius) {
    const level = surface(x, z);
    const crownY = level + heightT;
    for (let y = level + 1; y <= crownY; y++) set(x, y, z, m.trunk);
    for (let dy = -2; dy <= 2; dy++) for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) {
      const taper = radius - Math.abs(dy + 0.3) * 0.6;
      if (Math.hypot(dx, dz) < taper + hash(x + dx, z + dz, dy + 160) * 0.7 && !get(x + dx, crownY + dy, z + dz)) {
        set(x + dx, crownY + dy, z + dz, m.leaves);
      }
    }
  }
  function pine(x, z, heightP) {
    const level = surface(x, z);
    for (let y = level + 1; y <= level + 2; y++) set(x, y, z, m.trunk);
    for (let k = 0; k < heightP; k++) {
      const y = level + 3 + k;
      const r = Math.max(0, Math.round((heightP - k) / heightP * 2.6 - (k % 3 === 2 ? 0.6 : 0)));
      for (const [dx, dz] of disc(r)) if (!get(x + dx, y, z + dz)) set(x + dx, y, z + dz, m.pine);
    }
    set(x, level + 3 + heightP, z, m.pine);
  }
  const roomy = (x, z, r) => {
    const level = surface(x, z);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const tx = x + dx, tz = z + dz;
      if (!isMain(tx, tz) || surface(tx, tz) !== level || isRim(tx, tz)) return false;
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && !free(tx, tz)) return false;
      for (let y = level + 1; y <= level + 12; y++) if (get(tx, y, tz)) return false;
    }
    return true;
  };
  // Ring of pines around the back fountain (a nod to ref. 3).
  for (let i = 0; i < 9; i++) {
    const a = (i * 2 * Math.PI) / 9;
    const x = backGarden.x + Math.round(7 * Math.cos(a)), z = backGarden.z + Math.round(7 * Math.sin(a));
    if (isMain(x, z) && !isRim(x, z) && free(x, z) && !get(x, surface(x, z) + 1, z)) pine(x, z, 7 + Math.floor(hash(x, z, 170) * 4));
  }
  const treeSpots = mainColumns.slice().sort(([ax, az], [bx, bz]) => hash(ax, az, 171) - hash(bx, bz, 171));
  const trees = [];
  for (const [x, z] of treeSpots) {
    if (trees.length >= 46) break;
    const d = distanceAt(x, z);
    if (d < 4.5) continue;
    if (trees.some((t) => Math.hypot(t[0] - x, t[1] - z) < 6)) continue;
    const big = hash(x, z, 172) > 0.45;
    if (!roomy(x, z, big ? 3 : 2)) continue;
    if (noise(x, z, 8, 173) > 0.5) roundTree(x, z, big ? 6 + Math.floor(hash(x, z, 174) * 3) : 4, big ? 3 : 2);
    else pine(x, z, big ? 9 : 6);
    trees.push([x, z]);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) claim(x + dx, z + dz);
  }
  // Flower beds and low hedges on the free grass.
  for (const [x, z] of mainColumns) {
    if (!free(x, z) || isRim(x, z)) continue;
    const level = surface(x, z);
    if (get(x, level + 1, z) || ![m.grass, m.moss].includes(get(x, level, z))) continue;
    const bloom = noise(x, z, 4, 180);
    if (bloom > 0.74) set(x, level + 1, z, m.cherry);
    else if (bloom < 0.2 && isT1(x, z)) set(x, level + 1, z, m.leaves);
  }

  // ---------- weathering and ivy ----------
  for (const p of features.pieces) {
    p.cells.forEach(([x, y, z], i) => {
      if (p.codes[i] !== m.ashlar || get(x, y, z) !== m.ashlar) return;
      const floor = y >= A.roof + 1 ? A.roof : y >= T1_TOP + 1 ? T1_TOP : MAIN_TOP;
      if (y - floor > 3) return;
      const n = noise(x * 2 + y, z * 2 - y, 3, 190);
      if (n > 0.76) set(x, y, z, hash(x, z, 191 + y) > 0.5 ? m.mossy : m.cracked);
    });
  }
  // Ivy from the A roof edge and from the T1 wall.
  const ivy = (x, y, z, length) => {
    for (let k = 0; k < length; k++) {
      if (get(x, y - k, z)) break;
      set(x, y - k, z, m.vine);
    }
  };
  for (let x = A.x0; x <= A.x1; x++) {
    if (noise(x, 0, 3, 200) > 0.62) ivy(x, A.roof, A.z1 + 1, 2 + Math.floor(hash(x, 0, 201) * 5));
    const overStair = x >= roofStair.from - 1 && x <= roofStair.x + 1;
    if (!overStair && noise(x, 1, 3, 200) > 0.62) ivy(x, A.roof, A.z0 - 1, 2 + Math.floor(hash(x, 1, 201) * 5));
  }
  for (let z = A.z0; z <= A.z1; z++) {
    if (noise(z, 2, 3, 200) > 0.62) ivy(A.x1 + 1, A.roof, z, 2 + Math.floor(hash(z, 2, 201) * 5));
    if (noise(z, 3, 3, 200) > 0.62) ivy(A.x0 - 1, A.roof, z, 2 + Math.floor(hash(z, 3, 201) * 5));
  }
  for (const [x, z] of mainColumns) {
    if (!t1Edge(x, z) || noise(x, z, 3, 202) < 0.55) continue;
    for (const [dx, dz] of neighbors) {
      const ox = x + dx, oz = z + dz;
      if (!isT1(ox, oz) && isMain(ox, oz) && !get(ox, 1, oz)) { ivy(ox, T1_TOP, oz, 2 + Math.floor(hash(x, z, 203) * 3)); break; }
    }
  }

  // ---------- terraces ----------
  const pinCells = [];
  for (let z = GRID.minZ; z < GRID.minZ + GRID.depth; z++) for (let x = GRID.minX; x < GRID.minX + GRID.width; x++) {
    if (rockAt(x, z) === ROCK.pinnacle) pinCells.push([x, z]);
  }
  features.rocks = { main: mainColumns, satellite: satCells, pinnacle: pinCells };
  features.terraces = [
    { name: "T0", y: MAIN_TOP }, { name: "T1", y: T1_TOP }, { name: "A", y: A.roof }, { name: "B", y: B.roof },
  ];
  features.stairs = stairs;
  features.palace = { A, B, center: PALACE };

  // ---------- prune loose vegetation ----------
  features.pruned = prune(grid);
  // ---------- crop to the highest block + 2 ----------
  let top = GRID.minY;
  for (let y = GRID.maxY; y >= GRID.minY; y--) {
    const start = (y - GRID.minY) * GRID.depth * GRID.width;
    if (grid.cells.subarray(start, start + GRID.depth * GRID.width).some((v) => v)) { top = y; break; }
  }
  const height = top + 2 - GRID.minY + 1;
  const cropped = { ...grid, height, cells: grid.cells.slice(0, height * GRID.depth * GRID.width) };
  return { grid: cropped, features };
}

// Removes vegetation that does not touch the component of the Main rock. Architecture and rock are never removed.
function prune(grid) {
  const { width, depth, height, cells } = grid;
  const seen = new Uint8Array(cells.length);
  const start = gridIndex(grid, 0, MAIN_TOP - 1, 0);
  const stack = [start];
  seen[start] = 1;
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
  let removed = 0, others = 0, total = 0;
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i]) continue;
    if (vegetation.has(cells[i])) total++;
    if (seen[i]) continue;
    if (vegetation.has(cells[i])) { cells[i] = 0; removed++; } else others++;
  }
  return { vegetation: removed, loose: others, total };
}
