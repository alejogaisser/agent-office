#!/usr/bin/env node
// fixes-a: fast Node tests of the pure parts of ui/src/scene/ (no browser): LOD choice, the AOI1 RLE, the island layout and routes, the role batch the worker and the main-thread fallback
// share, and the camera fit. Bundles voxel-mesh.ts, voxel-mesh-batch.ts, voxel-islands.ts, voxel-layout.ts,
// voxel-camera.ts, voxel-recipes.ts and voxel-materials.ts (three included) with Vite's esbuild, as test-motion.mjs;
// grid.mjs is imported directly and the baked grids are read from disk. Later sessions add their cases here
// (fixes-b: lod.silhouette, lod.cost). ADR 0057: the cube mesher is in test-mesh.mjs, the pan in test-move.mjs, and the bundle
// and the invented worlds in scene-kit.mjs. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-scene.mjs        (or `npm run test:scene` from ui/)
//   node scripts/test-scene.mjs --parts=3        the same checks shared out among three runs at once
import { readFileSync } from "node:fs";
import { cellAt, decodeGrid, encodeGrid, material, materialKind, MAX_CELLS } from "../ui/src/scene/baked/grid.mjs";
import { roleTerrain } from "./islands/terrain.mjs";
import { compileGlsl } from "./glsl.mjs";
import { check, checkEach, finish, inParts, loadGrid, loadScene, loadScenes, ok, random, rlePath, throwsWith, worlds } from "./scene-kit.mjs";

await inParts();

const scene = await loadScene({
  "voxel-mesh.ts": "meshIsland",
  "voxel-frame.ts": "closestSamples",
  "voxel-mesh-batch.ts": "buildRoleBatch, isMeshBatch, meshRoleIsland, meshTransferables",
  "voxel-islands.ts": "HUB_COARSEST, STAGE_BYTES, stageTasks, takeStage",
  "voxel-layout.ts": "FAN, FRONT_ANGLE, GAP, HUB_PREFIX, RELAY_HUB, RING_STEP, SPARE_COMPASS, TEAM_COMPASS, anchorOf, chooseOverview, clearance, covered, createIsland, gapOf, hubId, hubModels, isHub, layoutStats, legacyFitPoints, makeRoute, pathLegs, support, ringsFor",
  "voxel-camera.ts": "FIELD_OF_VIEW, OVERVIEW_DIRECTION, fitPerspective, hitIsland, islandBox, islandBounds, keepCameraClear",
  "voxel-recipes.ts": "recipeId, recipeIds",
  "voxel-materials.ts": "voxelKinds, voxelMaterial, voxelTile",
  "voxel-surfaces.ts": "islandDepthMaterial, islandSurfaces",
  "voxel-vertex.ts": "VERTEX_WORDS, facesOf, readCorners, readFace, trianglesOf",
  "voxel-sky.ts": "createVoxelSky",
  "voxel-life.ts": "createLife",
  "voxel-motion.ts": "WIND_AMPLITUDE, islandLift, quantize, worldClocks",
  "voxel-travel.ts": "TRAVEL_HOLD_MAX_MS, TRAVEL_HOLD_MIN_MS, TRAVEL_IN_MS, TRAVEL_OUT_MS, TRAVEL_RISE, TRAVEL_SLIDE, tripHoldStart, tripOffset, tripPhase",
  "voxel-veil.ts": "createCloudVeil",
  "voxel-pan.ts": "lateralAxis",
  "voxel-preload.ts": "layoutJob, layoutSession, worldSignature",
  three: "BoxGeometry, Color, Matrix4, OrthographicCamera, PerspectiveCamera, Ray, Scene, ShaderChunk, ShaderLib, Vector3",
  "voxel-detail.ts": "KEEP, MID_PIXELS, NEAR_PIXELS, chooseLevels, levelFor, outOfFrame",
});
const { Vector3, Ray, PerspectiveCamera, voxelKinds } = scene;
const { BoxGeometry, Color, Matrix4, OrthographicCamera, Scene, ShaderChunk, ShaderLib } = scene;

// ADR 0064: the samples of the edges when the card does not offer two for both the color and the depth.
check("edges.closest", () => {
  const cases = [[[8, 4, 2, 1], [8, 4, 2, 1], 2], [[8, 4, 1], [8, 4, 1], 4], [[8, 4], [8, 4], 4], [[16, 8, 4, 2], [8, 4], 4], [[8, 3], [3, 8], 3], [[1], [1], 0], [[], [4], 0], [[2], [4], 0]];
  for (const [color, depth, wanted] of cases) for (const list of [color, [...color].reverse()]) {
    const got = scene.closestSamples(Int32Array.from(list), Int32Array.from(depth));
    ok(got === wanted, `color ${list}, profundidad ${depth}: ${got} (esperado ${wanted})`);
  }
  return `${cases.length} placas`;
});

// --- LOD choice (voxel-detail.ts, ADR 0057) ---
/** An island of a world: a block of `pixels` on screen; `size` scales the triangles of a real one. */
const lodItem = (id, pixels, size = 1, priority = 0) => ({ id, pixelsPerBlock: pixels, tris: [74650, 17628, 4036].map((n) => Math.round(n * size)), priority });
const lodCost = (items, levels) => items.reduce((sum, item) => sum + item.tris[levels.get(item.id)], 0);

check("lod.size", () => {
  // Without a tight budget, the size of a block decides, and an island keeps its level until the block is clearly smaller.
  const { NEAR_PIXELS: near, MID_PIXELS: mid, KEEP: keep } = scene;
  const cases = [[near, undefined, 0], [near - 0.01, undefined, 1], [near * keep, 0, 0], [near * keep - 0.01, 0, 1], [mid, undefined, 1],
    [mid - 0.01, undefined, 2], [mid - 0.01, 2, 2], [mid, 2, 1], [mid * keep, 1, 1], [mid * keep - 0.01, 1, 2]];
  for (const [pixels, previous, level] of cases) {
    const got = scene.levelFor(pixels, previous);
    ok(got === level, `levelFor(${pixels}, ${previous}) = ${got} (esperado ${level})`);
    const chosen = scene.chooseLevels([lodItem("a", pixels)], new Map(previous === undefined ? [] : [["a", previous]]), 1e9).get("a");
    ok(chosen === level, `chooseLevels(${pixels}, ${previous}) = ${chosen} (esperado ${level})`);
  }
  return `${cases.length} casos`;
});

check("lod.budget", () => {
  // Attack: 25 big islands and Main, the zoom in jumps back and forth, islands that come and go: the cap holds in every frame.
  const next = random(57), budget = 1_000_000;
  let previous = new Map(), most = 0, frames = 0;
  for (let i = 0; i < 4000; i++) {
    const zoom = i % 7 === 0 ? next() * 8 : 0.4 + 3 * Math.abs(Math.sin(i / 40)), count = 1 + Math.floor(next() * 25);
    const items = [{ id: "main", pixelsPerBlock: zoom, tris: [167168, 40976, 9372], priority: 1 }];
    for (let k = 0; k < count; k++) items.push(lodItem(`i${k}`, zoom * (0.5 + next()), 0.4 + next()));
    const levels = scene.chooseLevels(items, previous, budget), cost = lodCost(items, levels);
    ok(levels.size === items.length, `${levels.size} niveles para ${items.length} islas`);
    ok(cost <= budget, `cuadro ${i}: ${cost} triángulos`);
    // Main gives up detail after every other island: never coarser than asked while one of the others is at its finest.
    const main = levels.get("main"), asked = scene.levelFor(zoom, previous.get("main"));
    ok(main <= Math.max(asked, previous.get("main") ?? 0) || items.slice(1).every((item) => levels.get(item.id) === 2), `cuadro ${i}: Main cedió antes que otra`);
    most = Math.max(most, cost);
    previous = levels;
    frames++;
  }
  // A budget nothing fits in: everything at its coarsest, and no error.
  ok([...scene.chooseLevels([lodItem("a", 9), lodItem("b", 9)], new Map(), 1).values()].every((level) => level === 2), "sin lugar no baja a lo mínimo");
  ok(scene.chooseLevels([], new Map(), budget).size === 0, "sin islas");
  return `${frames} cuadros, máximo ${most} de ${budget}`;
});

check("lod.flicker", () => {
  // Attack: the zoom moved ±2 % for 200 frames around every size, with room to spare and with a tight budget.
  let sizes = 0;
  for (const budget of [1e9, 1_000_000, 700_000, 300_000]) for (let center = 0.5; center <= 2.6; center += 0.02) {
    const base = Array.from({ length: 14 }, (_, k) => lodItem(`i${k}`, center * (0.8 + k * 0.03), 0.6 + (k % 5) * 0.1));
    let previous = scene.chooseLevels(base, new Map(), budget);
    const changes = new Map();
    for (let frame = 0; frame < 200; frame++) {
      const items = base.map((item) => ({ ...item, pixelsPerBlock: item.pixelsPerBlock * (1 + 0.02 * (frame % 2 ? 1 : -1) * Math.cos(frame / 9)) }));
      const levels = scene.chooseLevels(items, previous, budget);
      for (const [id, level] of levels) if (level !== previous.get(id)) changes.set(id, (changes.get(id) ?? 0) + 1);
      previous = levels;
    }
    const worst = Math.max(0, ...changes.values());
    ok(worst <= 1, `presupuesto ${budget}, bloque ${center.toFixed(2)} px: una isla cambia ${worst} veces`);
    sizes++;
  }
  return `${sizes} tamaños × 200 cuadros`;
});

check("lod.trim", () => {
  // Attack: up to 10 islands, the camera in jumps, islands that go in and out of the frame and come and go, a scenery that beats. Next to it,
  // the same story without the small cap: who is in the frame is always as there, and so is everybody once the cap goes away.
  const next = random(5740), budget = 920_000, trim = { limit: 0, out: new Set(), held: new Map() };
  let drawn = new Map(), plain = new Map(), trimmed = 0, given = 0, back = 0, unhooked = 0;
  for (let i = 0; i < 20_000; i++) {
    const zoom = i % 5 === 0 ? next() * 6 : 1.5 + Math.sin(i / 30), count = 3 + Math.floor(next() * 7), few = i % 400 < 330;
    const items = Array.from({ length: count }, (_, k) => lodItem(`i${k}`, zoom * (0.6 + k * 0.09), 0.5 + k * 0.1, k === 0 ? 1 : k === 1 ? 2 : 0));
    if (i % 3 === 0) trim.out = new Set(items.filter(() => next() < 0.4).map(({ id }) => id));
    trim.limit = few ? 460_000 - 20_000 * Math.floor(next() * 2) : Infinity;
    const was = trim.held, limit = trim.limit;
    const levels = scene.chooseLevels(items.map((item) => ({ ...item, trim })), drawn, budget), whole = scene.chooseLevels(items, plain, budget);
    for (const { id } of items) {
      const [a, b] = [levels.get(id), whole.get(id)];
      ok(a === b || a > b && few && trim.out.has(id), `paso ${i}: ${id} en ${a}, sin el tope ${b}, ${trim.out.has(id) ? "fuera" : "a la vista"}`);
      ok(a === b ? !trim.held.has(id) : trim.held.get(id) === b, `paso ${i}: ${id} baja y no se anota`);
      if (was.has(id) && a === b) back++;
    }
    const cost = lodCost(items, levels), full = lodCost(items, whole);
    ok(cost <= limit + 20_000 || cost === full, `paso ${i}: ${cost} triángulos con ${limit}`);
    if (trim.held.size) trimmed++;
    else if (full > limit) given++;
    if (!few) unhooked++;
    drawn = levels;
    plain = whole;
  }
  ok(trimmed > 500 && given > 500 && back > 500, `la prueba no aprieta: ${trimmed} con recorte, ${given} donde no alcanzaba, ${back} vueltas`);

  // no coming and going: the camera and the scenery tremble around every place where the cap starts to matter
  let worst = 0, lowered = 0;
  for (let limit = 300_000; limit <= 520_000; limit += 5_000) {
    const base = Array.from({ length: 7 }, (_, k) => lodItem(`i${k}`, 2 + k * 0.02, 0.8 + (k % 3) * 0.1)), changes = new Map();
    const shaky = { limit, out: new Set(["i0", "i1", "i2", "i5"]), held: new Map() };
    let previous = new Map();
    for (let frame = 0; frame < 200; frame++) {
      shaky.limit = limit - (frame % 2 ? 20_000 : 0);
      const levels = scene.chooseLevels(base.map((item, k) => ({ ...item, pixelsPerBlock: item.pixelsPerBlock * (1 + 0.02 * Math.sin(frame + k)), trim: shaky })), previous, budget);
      if (frame) for (const [id, level] of levels) if (level !== previous.get(id)) changes.set(id, (changes.get(id) ?? 0) + 1);
      previous = levels;
    }
    lowered += shaky.held.size;
    worst = Math.max(worst, ...changes.values(), 0);
    ok(worst <= 1, `con ${limit}: una isla cambia ${worst} veces`);
  }
  ok(lowered > 10, `la prueba no aprieta: ${lowered} islas bajaron`);
  return `${trimmed} pasos con recorte, ${given} sin que alcance, ${back} vueltas, ${unhooked} sin tope; al temblar, ${worst} cambio como mucho`;
});

check("lod.frame", () => {
  // Attack: boxes and cameras anywhere, also around and behind the camera: one that is said to be out has no point in the frame.
  const next = random(91), point = new scene.Vector3(), some = (size) => (next() - 0.5) * size;
  let out = 0, inside = 0;
  for (let i = 0; i < 6000; i++) {
    const camera = new scene.PerspectiveCamera(scene.FIELD_OF_VIEW, 0.6 + next() * 2, 0.1, 5000);
    camera.position.set(some(600), 5 + next() * 300, some(600));
    camera.lookAt(some(200), 0, some(200));
    camera.updateMatrixWorld();
    const m = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).elements;
    const center = [some(700), some(30), some(700)], half = [10 + next() * 30, 5 + next() * 20, 10 + next() * 30];
    const low = center.map((c, k) => c - half[k]), high = center.map((c, k) => c + half[k]);
    const shows = Array.from({ length: 200 }, () => point.set(...low.map((v, k) => v + (high[k] - v) * next())).project(camera)).some(({ x, y, z }) => Math.abs(x) <= 1 && Math.abs(y) <= 1 && z >= -1 && z <= 1);
    const is = scene.outOfFrame(m, low, high, 0);
    ok(!(is && shows), `caja ${i}: dice que está fuera y se ve`);
    ok(is || !scene.outOfFrame(m, low, high, 0.03), `caja ${i}: fuera con margen y no sin él`);
    if (is) out++;
    if (shows) inside++;
  }
  ok(out > 1500 && inside > 500, `la prueba no aprieta: ${out} fuera, ${inside} a la vista`);
  return `${out} fuera y ${inside} a la vista de 6000`;
});

check("lod.order", () => {
  // The order the islands arrive in changes nothing, not even with ties; what one is drawn at does not depend on its name being first.
  const next = random(5757);
  for (let round = 0; round < 300; round++) {
    const items = Array.from({ length: 12 }, (_, k) => lodItem(`i${k}`, Math.round(next() * 6) / 2, 1, k === 3 ? 2 : 0));
    const previous = new Map(items.filter(() => next() < 0.5).map((item) => [item.id, Math.floor(next() * 3)]));
    const flat = (list) => JSON.stringify([...scene.chooseLevels(list, previous, 400_000)].sort(([a], [b]) => (a < b ? -1 : 1)));
    const shuffled = items.map((item) => [next(), item]).sort(([a], [b]) => a - b).map(([, item]) => item);
    ok(flat(items) === flat(shuffled) && flat(items) === flat([...items].reverse()), `ronda ${round}: el orden cambia los niveles`);
  }
  return "300 rondas";
});

// --- AOI1 RLE (baked/grid.mjs) ---
check("rle.roundtrip", () => {
  const width = 300, height = 2, depth = 300;
  const cells = new Uint8Array(width * height * depth);
  // First layer all air: one run longer than 65 535 cells, split by the encoder.
  for (let i = width * depth; i < cells.length; i += 7) cells[i] = 1 + (i % (materialKind.length - 1));
  const grid = { seed: 4242, width, height, depth, minX: -150, minY: -1, minZ: -150, cells };
  const back = decodeGrid(encodeGrid(grid));
  for (const key of ["seed", "width", "height", "depth", "minX", "minY", "minZ"]) ok(back[key] === grid[key], `${key} ${back[key]}`);
  ok(Buffer.from(back.cells).equals(Buffer.from(cells)), "las celdas no vuelven iguales");
  let checked = 0;
  for (const id of scene.recipeIds) {
    const bytes = readFileSync(rlePath(id));
    ok(Buffer.from(encodeGrid(decodeGrid(bytes))).equals(bytes), `${id}.rle no se re-codifica byte a byte`);
    checked++;
  }
  ok(checked === 9, `${checked} grillas`);
  return "tramo de 90 000 celdas, 9 .rle byte a byte";
});

check("rle.errors", () => {
  const cells = new Uint8Array(8);
  cells[3] = 4;
  const good = encodeGrid({ seed: 1, width: 2, height: 2, depth: 2, minX: 0, minY: 0, minZ: 0, cells });
  decodeGrid(good);
  throwsWith(() => decodeGrid(good.slice(0, good.length - 1)), "Grilla AOI1 truncada");
  const badMagic = good.slice();
  badMagic[0] ^= 0xff;
  throwsWith(() => decodeGrid(badMagic), "Firma de grilla inválida");
  const zeroRun = good.slice();
  zeroRun[20] = 0;
  zeroRun[21] = 0;
  throwsWith(() => decodeGrid(zeroRun), "Tramo RLE inválido");
  const outOfRange = good.slice();
  outOfRange[22] = materialKind.length;
  throwsWith(() => decodeGrid(outOfRange), "Tramo RLE inválido");
});

// ADR 0059: what the format cannot keep stops the bake. Without it the .rle is not read back, or is another grid.
check("rle.bake", () => {
  const grid = (change) => ({ seed: 1, width: 4, height: 3, depth: 5, minX: 0, minY: 0, minZ: 0, cells: new Uint8Array(60).fill(1), ...change }), flat = (width, cells = Math.max(0, Math.trunc(width)) || 0) => grid({ width, height: 1, depth: 1, cells: new Uint8Array(cells).fill(1) });
  const sides = (size) => `La grilla es de ${size} y cada lado es un número entero de 1 a 65535`, starts = (at) => `La grilla empieza en (${at}) y cada número es entero, de −32768 a 32767`, coded = (code, at) => `La celda (${at}) tiene el material ${code} y no existe: van de 0 a ${materialKind.length - 1}`;
  const bad = {
    "lado de 65.536": [flat(65_536), sides("65536×1×1")], "lado de 70.000": [flat(70_000), sides("70000×1×1")], "alto de 65.536": [grid({ width: 1, height: 65_536, depth: 1, cells: new Uint8Array(65_536) }), sides("1×65536×1")],
    "fondo de 65.536": [grid({ width: 1, height: 1, depth: 65_536, cells: new Uint8Array(65_536) }), sides("1×1×65536")],
    "ancho 0": [flat(0), sides("0×1×1")], "alto 0": [grid({ height: 0, cells: new Uint8Array(0) }), sides("4×0×5")], "fondo negativo": [grid({ depth: -5 }), sides("4×3×-5")], "ancho 2,5": [grid({ width: 2.5 }), sides("2.5×3×5")],
    "ancho NaN": [grid({ width: NaN }), sides("NaN×3×5")], "sin alto": [grid({ height: undefined }), sides("4×undefined×5")],
    "código 52": [grid({ cells: new Uint8Array(60).fill(52, 17, 18) }), coded(52, "1, 0, 4")], "código 255": [grid({ minX: -2, minY: -9, minZ: 3, cells: new Uint8Array(60).fill(255, 59) }), coded(255, "1, -7, 7")], "código 300": [grid({ cells: new Uint16Array(60).fill(300) }), coded(300, "0, 0, 0")],
    "una celda de menos": [grid({ cells: new Uint8Array(59) }), "La grilla de 4×3×5 son 60 celdas y tiene 59"], "una celda de más": [grid({ cells: new Uint8Array(61) }), "La grilla de 4×3×5 son 60 celdas y tiene 61"], "sin celdas": [grid({ cells: new Uint8Array(0) }), "La grilla de 4×3×5 son 60 celdas y tiene 0"],
    "minX −40.000": [grid({ minX: -40_000 }), starts("-40000, 0, 0")], "minX −32.769": [grid({ minX: -32_769 }), starts("-32769, 0, 0")], "minY 32.768": [grid({ minY: 32_768 }), starts("0, 32768, 0")], "minZ 0,5": [grid({ minZ: 0.5 }), starts("0, 0, 0.5")], "minZ NaN": [grid({ minZ: NaN }), starts("0, 0, NaN")],
    "semilla de 33 bits": [grid({ seed: 2 ** 32 }), "La semilla 4294967296 no es un entero de 0 a 4294967295"], "semilla 1,5": [grid({ seed: 1.5 }), "La semilla 1.5 no es un entero de 0 a 4294967295"],
  };
  const wrong = [];
  for (const [name, [value, message]] of Object.entries(bad)) {
    let said = "";
    try { encodeGrid(value); } catch (e) { said = e.message; }
    if (said !== message) wrong.push(`${name} ${said ? `dice «${said}»` : "se hornea sin avisar"}`);
  }
  ok(!wrong.length, `${wrong.length} de ${Object.keys(bad).length}: ${wrong.join("; ")}`);
  // and the last ones that do fit come back as they were
  for (const last of [flat(65_535), grid({ minX: -32_768, minY: 32_767, minZ: -32_768 }), grid({ seed: 0xffffffff, cells: new Uint8Array(60).fill(51) })]) {
    const { cells, ...box } = last, back = decodeGrid(encodeGrid(last)), { cells: read, ...found } = back;
    ok(Buffer.from(read).equals(Buffer.from(cells)) && Object.entries(box).every(([key, value]) => found[key] === value), `${JSON.stringify(box)} vuelve como ${JSON.stringify(found)}`);
  }
  return `${Object.keys(bad).length} grillas que no entran avisan al hornear`;
});

// ADR 0059: the limit of a grid is in one place, and it is looked at when it is baked and when it is read.
check("rle.limit", () => {
  const grid = (width, height, depth) => ({ seed: 1, width, height, depth, minX: -(width >> 1), minY: -40, minZ: -(depth >> 1), cells: new Uint8Array(width * height * depth).fill(1, 0, 9) });
  ok(MAX_CELLS === 6_000_000, `el límite es ${MAX_CELLS}`);
  const last = grid(200, 150, 200), bytes = encodeGrid(last), back = decodeGrid(bytes);
  ok(back.cells.length === MAX_CELLS && Buffer.from(back.cells).equals(Buffer.from(last.cells)), "la grilla justo en el límite no vuelve igual");
  ok(scene.meshIsland("refugio", last, voxelKinds).blocks.length === 9 * 4, "la grilla justo en el límite no se convierte en malla");
  const message = "La grilla de 200×151×200 tiene 6.040.000 celdas y el límite es 6.000.000";
  throwsWith(() => encodeGrid(grid(200, 151, 200)), message);
  // one that was written by something else: the same, before asking for its memory
  const header = bytes.slice();
  new DataView(header.buffer).setUint16(10, 151, true);
  throwsWith(() => decodeGrid(header), message);
  new DataView(header.buffer).setUint16(10, 0, true);
  throwsWith(() => decodeGrid(header), "Dimensiones de grilla inválidas");
  new DataView(header.buffer).setUint32(8, 0xffffffff, true);
  new DataView(header.buffer).setUint16(12, 0xffff, true);
  throwsWith(() => decodeGrid(header), "La grilla de 65535×65535×65535 tiene 281.462.092.005.375 celdas y el límite es 6.000.000");
  // and an island that is composed over it stops before it starts
  throwsWith(() => roleTerrain(1, { width: 300, depth: 300, maxY: 40 }), "La grilla de 300×81×300 tiene 7.290.000 celdas y el límite es 6.000.000");
  return "200×150×200 pasa, una fila más no";
});

check("rle.codes", () => {
  // The codes for the islands to come go at the end: the ones there were did not move.
  const { orangeleaf, goldleaf, crystal } = material;
  ok([orangeleaf, goldleaf, crystal].join() === "49,50,51" && materialKind.length === 52 && Object.keys(material).length === 52, `${orangeleaf}, ${goldleaf}, ${crystal} de ${materialKind.length}`);
  ok(Object.values(material).every((code, i) => code === i) && material.blossom === 48 && materialKind[48] === "blossom", "un código se movió");
  ok([49, 50, 51].map((code) => materialKind[code]).join() === "orangeleaf,goldleaf,amethyst", `${materialKind.slice(49)}`);
  ok(voxelKinds.at(-1) === "orangeleaf" && voxelKinds.at(-2) === "blossom", `la paleta termina en ${voxelKinds.slice(-2)}`);
  // Red is the color of the state: every tone of the new leaves is orange, between 20 and 45 degrees.
  const { color } = scene.voxelTile("orangeleaf", 0);
  for (let i = 0; i < color.length; i += 4) {
    const [r, g, b] = color.slice(i, i + 3), hue = 60 * (g - b) / (r - b);
    ok(r > g && g > b && hue >= 20 && hue <= 45, `rgb(${r}, ${g}, ${b}) no es naranja: ${hue.toFixed(0)}°`);
  }
});

// --- the role batch (voxel-mesh-batch.ts), shared by the worker and the main-thread fallback ---
const batchStart = performance.now();
const batch = scene.buildRoleBatch(voxelKinds, loadGrid);
const batchMs = performance.now() - batchStart;
const byId = new Map("recipes" in batch ? batch.recipes.map((recipe) => [recipe.id, recipe]) : []);

check("batch.roles", () => {
  ok(!("error" in batch), `error: ${batch.error}`);
  ok(batch.recipes.length === 9, `${batch.recipes.length} recetas`);
  ok(JSON.stringify(batch.recipes.map(({ id }) => id)) === JSON.stringify(scene.recipeIds), `orden ${batch.recipes.map(({ id }) => id)}`);
  ok(batch.recipes.every((recipe) => recipe.detail.length === 2 && scene.facesOf(recipe.solid) > 0), "receta sin mallas");
  return `9 recetas en ${batchMs.toFixed(0)} ms`;
});

check("batch.error", () => {
  const broken = scene.buildRoleBatch(voxelKinds, () => { throw new Error("grilla rota"); });
  ok(JSON.stringify(broken) === '{"error":"grilla rota"}', JSON.stringify(broken));
});

check("batch.guard", () => {
  ok(scene.isMeshBatch({ error: "x" }), "rechaza { error }");
  ok(scene.isMeshBatch(batch), "rechaza el lote real");
  const [first] = batch.recipes;
  const { detail: _detail, ...noDetail } = first;
  const none = new Int16Array(0), empty = (level) => ({ ...level, solid: { ...level.solid, vertices: none }, liquid: { ...level.liquid, vertices: none } });
  /** The first recipe with something else in it. */
  const lie = (change) => ({ recipes: [{ ...first, ...change }] });
  // what an island may be without: its liquid, its solid, or what is seen from afar
  const flowing = { ...first.liquid, vertices: first.solid.vertices };
  for (const [label, value] of [["sin líquido", lie({ liquid: { ...first.liquid, vertices: none } })], ["sin sólido", lie({ solid: { ...first.solid, vertices: none }, liquid: flowing })],
    ["sin detalle lejano", lie({ detail: [first.detail[0], empty(first.detail[1])] })], ["sin detalle", lie({ detail: first.detail.map(empty) })],
    ["un solo bloque", { recipes: [scene.meshIsland("refugio", { seed: 1, width: 1, height: 1, depth: 1, minX: 0, minY: 0, minZ: 0, cells: new Uint8Array([1]) }, voxelKinds)] }]]) {
    ok(scene.isMeshBatch(value), `rechaza una isla ${label}`);
  }
  // what has the shape of a mesh and is none
  const taken = (array) => { const copy = array.slice(); structuredClone(copy, { transfer: [copy.buffer] }); return copy; }, all = (change) => { const level = (one) => ({ ...one, solid: change(one.solid), liquid: change(one.liquid) }); return lie({ ...level(first), detail: first.detail.map(level) }); };
  ok(first.liquid.vertices.length && taken(first.blocks).length === 0, "la isla de la prueba no sirve");
  const lies = [["todas las mallas vacías", all((mesh) => ({ ...mesh, vertices: none }))], ["la malla de cerca vacía", lie(empty(first))],
    ["buffers transferidos", all((mesh) => ({ ...mesh, vertices: taken(mesh.vertices) }))], ["el sólido transferido", lie({ solid: { ...first.solid, vertices: taken(first.solid.vertices) } })],
    ["el líquido lejano transferido", lie({ detail: [first.detail[0], { ...first.detail[1], liquid: { ...first.liquid, vertices: taken(first.liquid.vertices) } }] })], ["los bloques transferidos", lie({ blocks: taken(first.blocks) })],
    ["cero bloques", lie({ blocks: first.blocks.slice(0, 0) })], ["bloque y medio", lie({ blocks: first.blocks.slice(0, 6) })], ["un medio que no es un número", lie({ solid: { ...first.solid, middle: new Float32Array([0, NaN, 0]) } })],
    ["la planta de un número", lie({ footprint: [first.footprint[0]] })], ["la planta en NaN", lie({ footprint: [NaN, 1] })], ["la terraza fuera de los bloques", lie({ terraceEnd: first.blocks.length + 4 })],
    ["al revés", lie({ top: first.bottom, bottom: first.top })], ["sin ancho", lie({ halfX: 0 })],
    ...["top", "bottom", "halfX", "halfZ", "radius", "footprint", "terraceStart", "terraceEnd"].flatMap((name) => [undefined, NaN, Infinity, "1"].map((value) => [`${name} ${value}`, lie({ [name]: value })]))];
  const passed = lies.filter(([, value]) => scene.isMeshBatch(value)).map(([label]) => label);
  ok(!passed.length, `acepta ${passed.length} de ${lies.length}: ${passed.join(", ")}`);
  for (const [label, value] of [["null", null], ["{}", {}], ['{recipes:"x"}', { recipes: "x" }],
    ["receta sin detail", { recipes: [noDetail] }], ["{ nope: 1 }", { nope: 1 }], ["una receta null", { recipes: [null] }],
    ["un nivel sin mallas", { recipes: [{ ...first, detail: [first.detail[0], {}] }] }], ["receta sin bloques", { recipes: [{ ...first, blocks: [] }] }],
    ["vértices en una lista", { recipes: [{ ...first, solid: { ...first.solid, vertices: [0] } }] }],
    ["media cara", { recipes: [{ ...first, liquid: { ...first.liquid, vertices: new Int16Array(12) } }] }]]) {
    ok(!scene.isMeshBatch(value), `acepta ${label}`);
  }
});

// --- fixes-b: thin pieces survive the coarse levels (meshCoarse, decision 4) ---
/** Integer cells a mesh covers, rebuilt from its faces: the middle of the face − normal · size / 2. */
function meshCells(mesh, visit) {
  for (let i = 0; i < scene.facesOf(mesh); i++) {
    const face = scene.readFace(mesh, i), scale = face.size;
    const [x, y, z] = [face.x - face.nx * scale / 2, face.y - face.ny * scale / 2, face.z - face.nz * scale / 2];
    const lo = (c) => Math.round(c - (scale - 1) / 2);
    for (let dy = 0; dy < scale; dy++) for (let dz = 0; dz < scale; dz++) for (let dx = 0; dx < scale; dx++) {
      visit(lo(x) + dx, lo(y) + dy, lo(z) + dz);
    }
  }
}
/** Front (x,y) and side (z,y) silhouettes of the cells with y ≥ 1, as "u,y" keys, and the top cell. */
function silhouette(meshes) {
  const front = new Set(), side = new Set();
  let top = -Infinity;
  for (const mesh of meshes) meshCells(mesh, (x, y, z) => {
    top = Math.max(top, y);
    if (y < 1) return;
    front.add(`${x},${y}`);
    side.add(`${z},${y}`);
  });
  return { front, side, top };
}
const lost = (near, level) => [...near].filter((key) => {
  const [u, y] = key.split(",").map(Number);
  return !(level.has(`${u - 1},${y}`) || level.has(`${u},${y}`) || level.has(`${u + 1},${y}`));
}).length;
const triangles = ({ solid, liquid }) => scene.trianglesOf(solid) + scene.trianglesOf(liquid);

check("lod.silhouette", () => {
  const notes = [], problems = [];
  for (const recipe of "recipes" in batch ? batch.recipes : []) {
    const near = silhouette([recipe.solid]);
    const total = near.front.size + near.side.size;
    const levels = recipe.detail.map((level, i) => {
      const step = i === 0 ? 2 : 4;
      const coarse = silhouette([level.solid, level.liquid]);
      const missing = lost(near.front, coarse.front) + lost(near.side, coarse.side);
      const share = missing / total;
      if (share > 0.005) problems.push(`${recipe.id} ${step === 2 ? "mid" : "far"} pierde ${missing}/${total}`);
      if (coarse.top < near.top - step) problems.push(`${recipe.id} ${step === 2 ? "mid" : "far"} tope ${coarse.top} < ${near.top}−${step}`);
      return `${missing}`;
    });
    notes.push(`${recipe.id} ${levels.join("/")} de ${total}`);
  }
  ok(notes.length === 9, `${notes.length} recetas`);
  ok(!problems.length, problems.join("; "));
  return `perdidas mid/far: ${notes.join(", ")}`;
});

check("lod.cost", () => {
  ok("recipes" in batch, "sin lote");
  return `tris near/mid/far: ${batch.recipes.map((recipe) =>
    `${recipe.id} ${triangles(recipe)}/${triangles(recipe.detail[0])}/${triangles(recipe.detail[1])}`).join(", ")}`;
});

// --- layout and routes (voxel-layout.ts), with the real recipes ---
// N1: Main in the middle, one hub island per team with a direct child of Main, the team's islands around its hub.
// Fixtures are [id, parent, team] in arrival order; each island takes the next role recipe in turn (the same as for the
// constants measured on a44cc42 with `node scripts/n1-compare.mjs --root <worktree of a44cc42>`).
const { model, radius, roleRecipes, mainModel, buildFixture, layout, FIXTURES, randomSpec, SEEDS, routesOf } = worlds(scene, byId);
const centersOf = (islands) => JSON.stringify([...islands].map(([id, i]) => [id, i.center.x, i.center.z]));
const boxHit = (p, island) => Math.abs(p.x - island.center.x) <= island.recipe.halfX && Math.abs(p.z - island.center.z) <= island.recipe.halfZ;
/** Bridges (from the anchor) that go through an island that is not one of their ends, as «from→to through id». */
function crossings(islands) {
  const found = [];
  for (const island of islands.values()) {
    const from = islands.get(island.anchor ?? "");
    if (!from) continue;
    const route = scene.makeRoute(from, island);
    for (const other of islands.values()) {
      if (other === from || other === island) continue;
      if (route.points.some((p) => boxHit(p, other))) found.push(`${from.model.agentId}→${island.model.agentId} por ${other.model.agentId}`);
    }
  }
  return found;
}
// Measured on main (a44cc42) with scripts/n1-compare.mjs --size 1280x800,1670x940: bridges that reach Main per fixture, the
// bridge crossings over the 200 seeds, and per size [distance from the camera to Main, Main's height in px] of the overview.
const MAIN_BRIDGES = { a: 2, b: 5, c: 5, d: 8, equipos: 9 };
const MAIN_CROSSINGS = 100;
// ADR 0057: `d` and `equipos` have a `refugio`, now of 72 cells: the same old layout sits further to frame it (approved by Alejo, 28/12).
const MAIN_VIEW = {
  a: { "1280x800": [435.52, 493.37], "1670x940": [435.52, 579.71] },
  b: { "1280x800": [445.44, 481.53], "1670x940": [445.44, 565.8] },
  c: { "1280x800": [445.44, 481.53], "1670x940": [445.44, 565.8] },
  d: { "1280x800": [592.96, 364.4], "1670x940": [592.96, 428.17] },
  equipos: { "1280x800": [575.93, 375.36], "1670x940": [575.93, 441.05] },
};

const unitOf = (angle) => ({ x: Math.cos(angle), z: Math.sin(angle) });
function levelProblems(islands, spec, fixture) {
  const bad = [];
  const hubs = [...islands.values()].filter((i) => i.hub !== null);
  const teams = new Set(spec.filter(([, parent]) => parent === "main").map(([, , team]) => team));
  if (hubs.length !== teams.size || hubs.some((h) => !teams.has(h.hub) || h.model.agentId !== scene.hubId(h.hub))) {
    bad.push(`nudos ${hubs.map((h) => h.model.agentId)} (equipos ${[...teams]})`);
  }
  for (const [id, parent, team] of spec) {
    const want = parent === "main" ? scene.hubId(team) : parent;
    if (islands.get(id).anchor !== want) bad.push(`${id} ancla ${islands.get(id).anchor} (esperada ${want})`);
  }
  for (const hub of hubs) if (hub.anchor !== "main") bad.push(`${hub.model.agentId} ancla ${hub.anchor}`);
  const atMain = [...islands.values()].filter((i) => i.anchor === "main").length;
  if (atMain !== hubs.length) bad.push(`${atMain} puentes en Main y ${hubs.length} nudos`);
  if (fixture) {
    const main = islands.get("main");
    for (const hub of hubs) {
      const u = unitOf(scene.FRONT_ANGLE + scene.TEAM_COMPASS[hub.hub] * Math.PI / 180);
      const d = scene.support(main.recipe, u) + scene.support(hub.recipe, u) + scene.GAP.mainHub + 1;
      const off = Math.hypot(hub.center.x - u.x * d, hub.center.z - u.z * d);
      if (off > 2) bad.push(`${hub.model.agentId} a ${off.toFixed(1)} de su posición de brújula`);
    }
  }
  return bad;
}
/** Direct children that sit closer to their own hub than to any other hub and to Main: [closer, total]. */
function nearOwnHub(islands, spec) {
  let closer = 0, total = 0;
  for (const [id, parent, team] of spec) {
    if (parent !== "main") continue;
    const c = islands.get(id).center, own = c.distanceTo(islands.get(scene.hubId(team)).center);
    const others = [...islands.values()].filter((i) => (i.hub !== null && i.hub !== team) || i.model.agentId === "main");
    total++;
    if (others.every((o) => c.distanceTo(o.center) > own)) closer++;
  }
  return [closer, total];
}

check("layout.levels", () => {
  for (const [name, spec] of Object.entries(FIXTURES)) {
    const islands = buildFixture(spec);
    const bad = levelProblems(islands, spec, true);
    ok(!bad.length, `F-${name}: ${bad.join("; ")}`);
    const [closer, total] = nearOwnHub(islands, spec);
    ok(closer === total, `F-${name}: ${closer}/${total} agentes más cerca de su nudo que de otro nudo o de Main`);
  }
  let closer = 0, total = 0;
  for (const seed of SEEDS) {
    const spec = randomSpec(seed), islands = buildFixture(spec);
    const bad = levelProblems(islands, spec, false);
    ok(!bad.length, `semilla ${seed}: ${bad.join("; ")}`);
    const [c, t] = nearOwnHub(islands, spec);
    closer += c;
    total += t;
  }
  ok(closer / total >= 0.98, `${closer}/${total} agentes de las semillas más cerca de su nudo`);
  return `F-a…F-d, equipos y ${SEEDS.length} semillas; ${(100 * closer / total).toFixed(1)} % de los agentes de las semillas más cerca de su nudo`;
});

check("layout.stable", () => {
  const first = layout(), second = layout();
  for (const [id, island] of first) ok(island.center.equals(second.get(id).center), `${id} cambió de centro`);
  const child = first.get("hijo-2");
  const again = scene.createIsland(first, child.model, child.recipe, 999);
  ok(again.center.equals(child.center) && again.born === child.born && again.anchor === child.anchor, "una isla existente cambió");
  // (i) the same sequence twice
  for (const seed of SEEDS) ok(centersOf(buildFixture(randomSpec(seed))) === centersOf(buildFixture(randomSpec(seed))), `semilla ${seed} distinta`);
  // (ii) live: arrivals and departures of the last arrival; nobody that is placed moves (agent or hub), even when createIsland is
  // asked again, and a hub goes only with its last direct child
  // (iii) and the final model, rebuilt from nothing and without the departures, has the same centres
  for (const seed of SEEDS) {
    const next = random(seed + 1000), spec = randomSpec(seed), live = new Map(), models = [], order = [];
    const recipeOf = (id) => byId.get(roleRecipes[spec.findIndex(([other]) => other === id) % roleRecipes.length]);
    live.set("main", scene.createIsland(live, mainModel, byId.get("observatorio"), 0));
    spec.forEach((entry, i) => {
      const [id, parent, team] = entry;
      const seen = new Map([...live].map(([key, island]) => [key, island.center.clone()]));
      const agent = model(id, parent, team, i + 1);
      models.push(agent);
      for (const hub of scene.hubModels(mainModel, models)) {
        if (!live.has(hub.agentId)) live.set(hub.agentId, scene.createIsland(live, hub, byId.get("plaza"), 0));
      }
      live.set(id, scene.createIsland(live, agent, recipeOf(id), 0));
      order.push(entry);
      for (const [key, was] of seen) ok(live.get(key).center.equals(was), `semilla ${seed}: ${key} se movió al llegar ${id}`);
      for (const [key, island] of [...live]) {
        const repeat = scene.createIsland(live, island.model, island.recipe, 9);
        ok(repeat.center.equals(island.center) && repeat.anchor === island.anchor, `semilla ${seed}: ${key} cambió al repetir`);
      }
      if (order.length > 2 && next() < 0.25 && !spec.some(([, other]) => other === id)) {
        live.delete(id);
        models.pop();
        order.pop();
        // a hub leaves with its last direct child
        for (const [key, island] of [...live]) if (island.hub !== null && !models.some((m) => m.parentId === "main" && m.team === island.hub)) live.delete(key);
        for (const [key, was] of seen) if (live.has(key)) ok(live.get(key).center.equals(was), `semilla ${seed}: ${key} se movió con la baja`);
        for (const key of scene.hubModels(mainModel, models).map((hub) => hub.agentId)) ok(live.has(key), `semilla ${seed}: falta ${key}`);
      }
    });
    const rebuilt = new Map();
    rebuilt.set("main", scene.createIsland(rebuilt, mainModel, byId.get("observatorio"), 0));
    const rebuiltModels = [];
    for (const [id, parent, team] of order) {
      const agent = model(id, parent, team, spec.findIndex(([other]) => other === id) + 1);
      rebuiltModels.push(agent);
      for (const hub of scene.hubModels(mainModel, rebuiltModels)) {
        if (!rebuilt.has(hub.agentId)) rebuilt.set(hub.agentId, scene.createIsland(rebuilt, hub, byId.get("plaza"), 0));
      }
      rebuilt.set(id, scene.createIsland(rebuilt, agent, recipeOf(id), 0));
    }
    ok(centersOf(live) === centersOf(rebuilt), `semilla ${seed}: el rearmado no da los centros en vivo`);
  }
  // (iv) F-b in its 10 interleavings of two teams: the arrival of the other team moves nobody
  const fb = FIXTURES.b, software = fb.slice(0, 3), general = fb.slice(3);
  const fbRecipe = (id) => roleRecipes[fb.findIndex(([other]) => other === id) % roleRecipes.length];
  let reference, orders = 0;
  for (let mask = 0; mask < 32; mask++) {
    if (mask.toString(2).split("1").length - 1 !== 2) continue;
    let s = 0, g = 0;
    const spec = [];
    for (let bit = 0; bit < 5; bit++) spec.push((mask >> bit) & 1 ? general[g++] : software[s++]);
    const sorted = JSON.stringify([...buildFixture(spec, fbRecipe)].map(([id, i]) => [id, i.center.x, i.center.z]).sort());
    reference ??= sorted;
    ok(sorted === reference, `orden ${mask.toString(2)}: los centros cambian`);
    orders++;
  }
  ok(orders === 10, `${orders} intercalados`);
  return `${SEEDS.length} secuencias con bajas, ${orders} intercalados de F-b`;
});

/** Distance between the sampled (72 points) edges of two islands. */
function edgeGap(a, b) {
  const rim = (i) => Array.from({ length: 72 }, (_, k) => [i.center.x + i.recipe.halfX * Math.cos(k * Math.PI / 36), i.center.z + i.recipe.halfZ * Math.sin(k * Math.PI / 36)]);
  const edgesA = rim(a), edgesB = rim(b);
  let best = Infinity;
  for (const [ax, az] of edgesA) for (const [bx, bz] of edgesB) best = Math.min(best, Math.hypot(ax - bx, az - bz));
  return best;
}
function spacingProblems(islands) {
  const list = [...islands.values()], bad = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    const free = scene.clearance(a, b), gap = scene.gapOf(a, b);
    if (free < gap - 1e-9) bad.push(`${a.model.agentId}/${b.model.agentId} a ${free.toFixed(1)} (hueco ${gap})`);
    if (a.center.distanceTo(b.center) > a.recipe.radius + b.recipe.radius + 40) continue;
    const edge = edgeGap(a, b), teams = a.model.team && b.model.team && a.model.team !== b.model.team;
    if (edge < 16) bad.push(`${a.model.agentId}/${b.model.agentId} borde a ${edge.toFixed(1)} (<16)`);
    else if (teams && edge < 26) bad.push(`${a.model.agentId}/${b.model.agentId} de equipos distintos, borde a ${edge.toFixed(1)} (<26)`);
  }
  return bad;
}

check("layout.spacing", () => {
  const islands = [...layout().values()];
  ok(islands.length === 13, `${islands.length} islas`);
  let tightest = Infinity;
  for (let i = 0; i < islands.length; i++) for (let j = i + 1; j < islands.length; j++) {
    tightest = Math.min(tightest, scene.clearance(islands[i], islands[j]) - scene.gapOf(islands[i], islands[j]));
  }
  const bad0 = spacingProblems(layout());
  ok(!bad0.length, bad0.join(", "));
  for (const [name, spec] of Object.entries(FIXTURES)) {
    const bad = spacingProblems(buildFixture(spec));
    ok(!bad.length, `F-${name}: ${bad.join(", ")}`);
  }
  for (const seed of SEEDS) {
    const bad = spacingProblems(buildFixture(randomSpec(seed)));
    ok(!bad.length, `semilla ${seed}: ${bad.join(", ")}`);
  }
  return `holgura mínima del arnés ${tightest.toFixed(2)}; F-a…F-d, equipos y ${SEEDS.length} secuencias (bordes ≥16 y ≥26 entre equipos)`;
});

// ADR 0057: two islands of 72 cells in rings 72 apart would touch: the rings follow the real size.
check("layout.rings", () => {
  const refugio = byId.get("refugio"), small = byId.get("radar");
  for (let deg = 0; deg < 360; deg += 5) {
    const u = unitOf(deg * Math.PI / 180);
    const big = scene.ringsFor(refugio, u), whole = 2 * scene.support(refugio, u) + scene.GAP.team, same = scene.ringsFor(small, u);
    ok(whole > scene.RING_STEP && big.step < scene.RING_STEP, `a ${deg}°: paso ${big.step}`);
    ok(Array.from({ length: big.count }, (_, k) => k * big.step).some((d) => d >= whole && d < whole + 1.01), `a ${deg}°: ningún anillo a ${whole.toFixed(1)}`);
    ok(same.step === scene.RING_STEP && same.count === scene.FAN.rings, `a ${deg}°: una isla chica cambia de anillos`);
  }
  // Attack: a team where every island is the biggest. The gaps hold with 25; the bridges, checked one by one, with 12. A
  // more crowded single team runs out of free headings around its hub, as before with smaller islands: it is only counted.
  const crowd = (n) => buildFixture(Array.from({ length: n }, (_, i) => [`r${i}`, "main", "general"]), () => "refugio");
  const twelve = crowd(12), all = crowd(25), bad = [...spacingProblems(twelve), ...crossings(twelve), ...spacingProblems(all)];
  ok(!bad.length, bad.slice(0, 4).join("; "));
  return `12 refugios de un equipo sin cruces; 25 con todos sus huecos y ${crossings(all).length} cruces de puente`;
});

check("layout.bridges", () => {
  const before = scene.layoutStats();
  for (const [name, spec] of Object.entries(FIXTURES)) {
    const islands = buildFixture(spec);
    const cross = crossings(islands);
    ok(!cross.length, `F-${name}: ${cross.join("; ")}`);
    const atMain = [...islands.values()].filter((i) => i.anchor === "main").length;
    ok(atMain <= MAIN_BRIDGES[name], `F-${name}: ${atMain} puentes en Main (main ${MAIN_BRIDGES[name]})`);
  }
  ok(scene.layoutStats().bridgeWaived === before.bridgeWaived, "F-a…F-d y equipos con puente sin revisar");
  let waivedRuns = 0, total = 0;
  for (const seed of SEEDS) {
    const start = scene.layoutStats().bridgeWaived;
    const cross = crossings(buildFixture(randomSpec(seed))).length;
    total += cross;
    if (scene.layoutStats().bridgeWaived === start) ok(!cross, `semilla ${seed}: ${cross} cruces con todos los puentes revisados`);
    else waivedRuns++;
  }
  ok(total <= MAIN_CROSSINGS, `${total} cruces en las semillas (main ${MAIN_CROSSINGS})`);
  ok(waivedRuns <= 5, `${waivedRuns} semillas con puente exento`);
  return `F-a…F-d y equipos sin cruces; semillas: ${total} cruces (main ${MAIN_CROSSINGS}), ${waivedRuns} con puente exento`;
});

// Before giving up a bridge check, the search looks at every heading around the parent. In these short chains the try it had to
// do it at is one that heads for Main, and it was skipped with it: the bridge of the last one went over another island.
check("layout.around", () => {
  const chains = {
    "de cinco": [["a0", "main", "game"], ["a1", "a0", "software"], ["a2", "a1", "product"], ["a3", "a1", "product"], ["a4", "a1", "product"]],
    "de seis": [["a0", "main", "general"], ["a1", "a0", "general"], ["a2", "a1", "product"], ["a3", "a1", "software"], ["a4", "a2", "general"], ["a5", "a1", "general"]],
  };
  for (const [name, spec] of Object.entries(chains)) {
    const before = scene.layoutStats().bridgeWaived, islands = buildFixture(spec), cross = crossings(islands), gaps = spacingProblems(islands);
    ok(scene.layoutStats().bridgeWaived === before, `cadena ${name}: se dejó de controlar un puente habiendo lugar`);
    ok(!cross.length && !gaps.length, `cadena ${name}: ${[...cross, ...gaps].join("; ")}`);
  }
  return `${Object.keys(chains).length} cadenas sin cruces`;
});

check("layout.hub-models", () => {
  const kids = [model("a", "main", "software", 5, "done"), model("b", "main", "software", 3, "done"), model("c", "main", "general", 4, "work"),
    model("g", "a", "software", 1, "work")];
  const hubs = scene.hubModels(mainModel, kids);
  ok(hubs.map((h) => h.agentId).join() === "hub:software,hub:general", `orden ${hubs.map((h) => h.agentId)}`);
  ok(hubs[0].mark === "done" && hubs[1].mark === "wait", `marcas ${hubs.map((h) => h.mark)} (un nieto en curso no cuenta)`);
  ok(hubs[0].startedAt === 3 && hubs[1].startedAt === 4, `startedAt ${hubs.map((h) => h.startedAt)}`);
  ok(hubs.every((h) => h.parentId === "main" && h.name === "" && h.roleKey === "" && h.team === h.agentId.slice(4)), "campos del nudo");
  const tie = scene.hubModels(mainModel, [model("x", "main", "product", 2), model("y", "main", "content", 2), model("z", "main", "game", 1)]);
  ok(tie.map((h) => h.team).join() === "game,content,product", `desempate ${tie.map((h) => h.team)}`);
  const working = scene.hubModels(mainModel, [model("p", "main", "product", 1, "done"), model("q", "main", "product", 2, "work")]);
  ok(working[0].mark === "wait", "un hijo en curso deja el nudo en espera");
  ok(scene.hubModels(mainModel, [model("g", "a", "software")]).length === 0, "un nieto no levanta un nudo");
  return "marca, startedAt y orden";
});

// AC34, ADR 0047: whoever takes over has a hub of its own, where the one of the games was.
check("layout.relay-hub", () => {
  const relay = scene.RELAY_HUB, as = (spec, from, to) => spec.map(([id, parent, team]) => [id, parent, team === from ? to : team]);
  const spots = (islands) => JSON.stringify([...islands].map(([id, i]) => [id.replace(`hub:${relay}`, "hub:game"), i.center.x, i.center.z]));
  // without games: every island where it was when the relay used the hub of the games
  for (const seed of SEEDS) {
    const before = randomSpec(seed);
    ok(spots(buildFixture(as(before, "game", relay))) === spots(buildFixture(before)), `semilla ${seed}: el mundo cambió`);
  }
  const tie = (team) => scene.hubModels(mainModel, [model("x", "main", "general", 2), model("y", "main", team, 2), model("z", "main", "content", 2)]).map((h) => h.team.replace(relay, "game")).join();
  ok(tie(relay) === tie("game"), `desempate ${tie(relay)} y ${tie("game")}`);
  // with both: the first one has the place, the other goes to the back, and nobody that is placed moves
  const at = (islands, team) => {
    const { x, z } = islands.get(scene.hubId(team)).center, turn = (Math.atan2(z, x) - scene.FRONT_ANGLE) * 180 / Math.PI;
    return Math.round(((turn + 540) % 360) - 180);
  };
  const near = (a, b) => Math.abs(((a - b + 540) % 360) - 180) <= 2;
  let runs = 0;
  for (const base of [[], ...Object.values(FIXTURES).map((spec) => spec.filter(([, , team]) => team !== "game"))]) for (const [first, second] of [[relay, "game"], ["game", relay]]) {
    const one = [...base, ["primera", "main", first]], both = [...one, ["segunda", "main", second], ["tercera", "main", second]];
    const alone = buildFixture(one), islands = buildFixture(both), name = `${base.length} agentes, primero ${first}`;
    ok(near(at(islands, first), scene.TEAM_COMPASS.game), `${name}: ${first} a ${at(islands, first)}°`);
    ok(near(at(islands, second), 180), `${name}: ${second} a ${at(islands, second)}°`);
    for (const [id, island] of alone) ok(islands.get(id).center.equals(island.center), `${name}: ${id} se movió`);
    ok(islands.get("primera").anchor === scene.hubId(first) && ["segunda", "tercera"].every((id) => islands.get(id).anchor === scene.hubId(second)), `${name}: un agente cuelga del nudo del otro`);
    const cross = crossings(islands);
    ok(!cross.length, `${name}: ${cross.join("; ")}`);
    runs++;
  }
  return `${SEEDS.length} mundos sin juegos iguales; ${runs} con los dos nudos, sin cruces`;
});

/** Main's height in px from an overview pose, and the same pose of the old layout (the budget). */
function framing(spec, size, activeId) {
  const [width, height] = size.split("x").map(Number), islands = buildFixture(spec);
  const models = spec.map(([id, parent, team], i) => model(id, parent, team, i + 1));
  const recipeOf = (agent) => byId.get(roleRecipes[models.indexOf(agent) % roleRecipes.length]);
  const aspect = width / height, tall = height >= 680;
  const active = activeId ?? spec.at(-1)[0];
  const legacy = scene.legacyFitPoints(islands.get("main"), models, recipeOf, { activeId: active, focusId: active });
  const choice = scene.chooseOverview({ islands, routes: routesOf(islands), legacy, activeId: active, focusId: active,
    view: scene.OVERVIEW_DIRECTION, aspect, tall, speaker: islands.get(active).center });
  const camera = new PerspectiveCamera(scene.FIELD_OF_VIEW, aspect, 1, 5000);
  const heightOf = (pose) => {
    camera.position.copy(pose.target).add(pose.offset);
    camera.lookAt(pose.target);
    camera.updateMatrixWorld();
    const box = scene.islandBox(islands.get("main"));
    const ys = [box.min.x, box.max.x].flatMap((x) => [box.min.y, box.max.y].flatMap((y) => [box.min.z, box.max.z]
      .map((z) => new Vector3(x, y, z).project(camera).y)));
    return (Math.max(...ys) - Math.min(...ys)) * height / 2;
  };
  const budgetPose = scene.fitPerspective(legacy, scene.OVERVIEW_DIRECTION, aspect, tall, legacy.speaker, false);
  return { choice, px: heightOf(choice.pose), legacyPx: heightOf(budgetPose), reach: budgetPose.target.clone().add(budgetPose.offset).length(),
    islands };
}

// The decision of 20/12: the overview camera is never further from Main than the old layout's, so Main is as big as on main;
// whatever does not fit may stay out of the frame (the person orbits and zooms), the LOD follows the usual distance rule.
check("layout.framing", () => {
  const notes = [];
  for (const [name, spec] of Object.entries(FIXTURES)) {
    for (const size of ["1280x800", "1670x940"]) {
      const [reach, px] = MAIN_VIEW[name][size];
      const got = framing(spec, size);
      ok(Math.abs(got.reach - reach) < 0.02, `F-${name} ${size}: legacyFitPoints da ${got.reach.toFixed(2)} de distancia a Main y a44cc42 ${reach}`);
      ok(Math.abs(got.legacyPx - px) < 0.02, `F-${name} ${size}: el presupuesto da Main de ${got.legacyPx.toFixed(2)} px y a44cc42 ${px}`);
      ok(!got.choice.overBudget, `F-${name} ${size}: fuera de presupuesto`);
      ok(got.px >= px - 0.01, `F-${name} ${size}: Main de ${got.px.toFixed(2)} px (main ${px})`);
      if (size === "1280x800") notes.push(`${name} ${got.choice.rule} Main ${got.px.toFixed(0)}/${px} px`);
      // every agent as the active one
      for (const [id] of spec) {
        const swept = framing(spec, size, id);
        ok(!swept.choice.overBudget && swept.px >= swept.legacyPx - 0.01, `F-${name} ${size} activa ${id}: Main de ${swept.px.toFixed(2)} px (presupuesto ${swept.legacyPx.toFixed(2)})`);
      }
    }
  }
  let rules = {};
  for (const seed of SEEDS) {
    const got = framing(randomSpec(seed), "1280x800");
    ok(!got.choice.overBudget && got.px >= got.legacyPx - 0.01, `semilla ${seed}: Main de ${got.px.toFixed(2)} px (presupuesto ${got.legacyPx.toFixed(2)})`);
    rules[got.choice.rule] = (rules[got.choice.rule] ?? 0) + 1;
  }
  return `${notes.join(", ")}; semillas ${JSON.stringify(rules)}`;
});

/** The blocks of a baked island that can be seen from the overview: [x, y, z, …], with air on one of the three sides that face it. */
const shells = new Map();
function shellOf(id) {
  if (shells.has(id)) return shells.get(id);
  const grid = loadGrid(id), out = [];
  for (let y = grid.minY; y < grid.minY + grid.height; y++) for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
    if (cellAt(grid, x, y, z) && !(cellAt(grid, x + 1, y, z) && cellAt(grid, x, y + 1, z) && cellAt(grid, x, y, z + 1))) out.push(x, y, z);
  }
  shells.set(id, out);
  return out;
}
/**
 * What the overview shows of each island at 1670x940, drawing its real blocks at half that size, with half a frame more on each
 * side: the part of it that others hide, and the part that is seen. It uses nothing of what chooses the places.
 */
function drawn(agents, active) {
  const spec = agents.map(([role, team]) => [role, "main", team]), recipeOf = (agent) => byId.get(scene.recipeId(agent.agentId, false));
  const islands = buildFixture(spec, (id) => scene.recipeId(id, false)), models = spec.map(([id, parent, team], i) => model(id, parent, team, i + 1));
  const legacy = scene.legacyFitPoints(islands.get("main"), models, recipeOf, { activeId: active, focusId: active });
  const { pose } = scene.chooseOverview({ islands, routes: routesOf(islands), legacy, activeId: active, focusId: active, view: scene.OVERVIEW_DIRECTION,
    aspect: 1670 / 940, tall: true, speaker: islands.get(active).center });
  const camera = new PerspectiveCamera(scene.FIELD_OF_VIEW, 1670 / 940, 1, 5000), W = 835, H = 470, wide = W * 2, tall = H * 2;
  camera.position.copy(pose.target).add(pose.offset);
  camera.lookAt(pose.target);
  camera.updateMatrixWorld();
  const e = camera.matrixWorldInverse.elements, focal = H / 2 / Math.tan(scene.FIELD_OF_VIEW * Math.PI / 360);
  const depth = new Float32Array(wide * tall).fill(Infinity), top = new Int16Array(wide * tall).fill(-1), all = [...islands.values()];
  const masks = all.map(({ center, recipe }, n) => {
    const shell = shellOf(recipe.id), mask = new Uint8Array(wide * tall);
    for (let i = 0; i < shell.length; i += 3) {
      const x = shell[i] + center.x, y = shell[i + 1], z = shell[i + 2] + center.z, far = -(e[2] * x + e[6] * y + e[10] * z + e[14]);
      if (far < 5) continue;
      const size = focal / far, u = (e[0] * x + e[4] * y + e[8] * z + e[12]) * size + W, v = H - (e[1] * x + e[5] * y + e[9] * z + e[13]) * size, half = size * 0.72;
      for (let row = Math.max(0, Math.round(v - half)); row < Math.min(tall, Math.round(v + half)); row++) for (let col = Math.max(0, Math.round(u - half)); col < Math.min(wide, Math.round(u + half)); col++) {
        const at = row * wide + col;
        mask[at] = 1;
        if (far < depth[at]) { depth[at] = far; top[at] = n; }
      }
    }
    return mask;
  });
  return all.flatMap((island, n) => {
    if (island.hub !== null || island.model.agentId === "main") return [];
    let own = 0, hidden = 0, seen = 0;
    masks[n].forEach((filled, at) => {
      if (!filled) return;
      const col = at % wide, row = (at - col) / wide;
      own++;
      if (top[at] !== n) hidden++;
      else if (col >= W / 2 && col < W * 1.5 && row >= H / 2 && row < H * 1.5) seen++;
    });
    return [{ id: island.model.agentId, hidden: own ? hidden / own : 0, seen: own ? seen / own : 0 }];
  });
}

// ADR 0057: with the islands of today and `refugio` at its size, one covers another no more than before it (df56ed1).
check("layout.hidden", () => {
  const team = (name, roles) => roles.split(" ").map((role) => [role, name]);
  const software = team("software", "software-architect software-engineer software-test-engineer software-debugger software-docs-writer software-security-reviewer");
  const worlds = {
    // [agents, the active one, on df56ed1: hidden on average and at most, and what is seen on average (%)]
    equipos: [[...software.slice(0, 3), ...team("general", "Explore general-purpose"), ...team("product", "product-discovery product-spec product-ux"), ...team("content", "content-writer")],
      "software-engineer", 2.8, 17, 97.2],
    ocho: [[...software.slice(0, 5), ...team("general", "Explore general-purpose")], "general-purpose", 3.9, 14, 77.4],
    veinticinco: [[...software, ...team("product", "product-discovery product-spec product-ux product-research product-docs"),
      ...team("game", "game-programmer game-designer game-tester game-artist game-docs"), ...team("content", "content-writer content-editor content-scout content-docs"),
      ...team("general", "Explore general-purpose plan-helper general-memory")], "software-architect", 2.5, 20, 57.4],
  };
  const notes = [];
  for (const [name, [agents, active, mean, most, seen]] of Object.entries(worlds)) {
    const list = drawn(agents, active), average = (key) => 100 * list.reduce((sum, island) => sum + island[key], 0) / list.length;
    const worst = list.reduce((a, b) => (b.hidden > a.hidden ? b : a)), at = 100 * worst.hidden;
    ok(list.length === agents.length, `${name}: ${list.length} islas`);
    ok(average("hidden") <= mean && at <= most, `${name}: tapado ${average("hidden").toFixed(1)} % en promedio y ${at.toFixed(0)} % en ${worst.id} (antes ${mean} y ${most})`);
    ok(average("seen") >= seen, `${name}: se ve ${average("seen").toFixed(1)} % en promedio (antes ${seen})`);
    notes.push(`${name}: tapado ${average("hidden").toFixed(1)} %, peor ${at.toFixed(0)} %, a la vista ${average("seen").toFixed(0)} %`);
  }
  return notes.join("; ");
});

/** `count` worlds of `teams`, each with its agents in the order they arrived; `below` of them hang from another agent. */
function arrivals(first, count, teams, most, below = 0) {
  const roles = roleRecipes.length;
  return Array.from({ length: count }, (_, k) => {
    const next = random(first + k), direct = 4 + Math.floor(next() * (most - 3));
    const list = Array.from({ length: direct }, (_, i) => ({ ...model(`d${i}`, "main", teams[Math.floor(next() * teams.length)], i + 1), roleKey: `${Math.floor(next() * roles)}` }));
    for (let i = 0; i < below; i++) list.push({ ...model(`g${i}`, `d${Math.floor(next() * direct)}`, teams[Math.floor(next() * teams.length)], direct + i + 1), roleKey: `${Math.floor(next() * roles)}` });
    return list;
  });
}
/** The islands by role of a real session, up to one per role we know: the 60 worlds where the moves were counted. */
function sessions() {
  const named = { software: "architect engineer test-engineer debugger docs-writer security-reviewer code-reviewer", product: "discovery spec ux research docs",
    game: "programmer designer tester artist docs", content: "writer editor scout docs" };
  const roles = Object.entries(named).flatMap(([team, list]) => list.split(" ").map((role) => [`${team}-${role}`, team]))
    .concat(["Explore", "general-purpose", "plan-helper", "general-memory"].map((role) => [role, "general"]));
  return Array.from({ length: 60 }, (_, k) => {
    const next = random(9000 + k), n = 4 + Math.floor(next() * 21);
    return roles.map((role) => [next(), role]).sort((a, b) => a[0] - b[0]).slice(0, n).map(([, [role, team]], i) => ({ ...model(role, "main", team, i + 1), roleKey: role }));
  });
}
/**
 * Tasks with other sessions in them, as `taskWorld` lists them: the newest session first with its own agents, and the ones of the
 * session in the middle at the end. Each world is the list after every arrival, so the last one is the task opened whole.
 */
function tasks(first, count) {
  const names = ["software-architect", "software-engineer", "software-test-engineer", "software-code-reviewer", "Explore", "software-debugger", "content-writer"];
  const teamOf = (role) => (role === "Explore" ? "general" : role.split("-")[0]);
  return Array.from({ length: count }, (_, k) => {
    const next = random(first + k), all = [], add = (session, id, parentId, role, team) => all.push({ session, agent: { ...model(id, parentId, team, all.length + 1), roleKey: role } });
    const agents = (session, n) => {
      const at = session ? `@s${session}/` : "", roles = names.map((role) => [next(), role]).sort((a, b) => a[0] - b[0]).slice(0, n).map(([, role]) => role);
      roles.forEach((role, i) => add(session, `${at}role:${role}`, i > 0 && next() < 0.25 ? `${at}role:${roles[i - 1]}` : `${at}main`, role, teamOf(role)));
    };
    agents(0, 1 + Math.floor(next() * 4));
    for (let session = 1, n = 1 + Math.floor(next() * 3); session <= n; session++) {
      add(session, `@s${session}/main`, "main", "session", scene.RELAY_HUB);
      agents(session, Math.floor(next() * 5));
    }
    if (next() < 0.5) {
      const role = ["product-spec", "general-purpose"][Math.floor(next() * 2)];
      add(0, `role:${role}`, "main", role, role.split("-")[0]);
    }
    const listed = (n) => all.slice(0, n).sort((a, b) => (b.session || -1) - (a.session || -1) || a.agent.startedAt - b.agent.startedAt).map(({ agent }) => agent);
    return all.map((_, i) => listed(i + 1));
  });
}
const TASKS = tasks(4000, 120);
const recipeFor = ({ agentId, roleKey }) => byId.get(agentId === "main" ? "observatorio" : scene.isHub(agentId) ? "plaza" : scene.recipeId(roleKey, false));
const openWorld = (list) => scene.layoutSession({ sessionId: "x", main: mainModel, islands: list, activeAgentId: null }, recipeFor, 0).islands;

// ADR 0063: the island of a session that joined stays by its hub, and its agents with it. The numbers are the ones of df56ed1 on
// these 120 tasks (240 sessions), edge to edge; with nothing to pay for being far they were 317 blocks away on average.
check("layout.sessions", () => {
  const far = { sesiones: [], agentes: [] };
  for (const steps of TASKS) {
    const list = steps.at(-1), islands = openWorld(list), hub = islands.get(scene.hubId(scene.RELAY_HUB));
    for (const { agentId, roleKey, parentId } of list) {
      if (roleKey === "session") far.sesiones.push(scene.clearance(hub, islands.get(agentId)));
      else if (parentId.endsWith("/main")) far.agentes.push(scene.clearance(islands.get(parentId), islands.get(agentId)));
    }
  }
  const was = { sesiones: { count: 240, mean: 72.9, tenth: 105.6, most: 247.5 }, agentes: { count: 396, mean: 40.3, most: 111.9 } }, notes = [];
  for (const [name, limit] of Object.entries(was)) {
    const all = far[name].sort((a, b) => a - b), mean = all.reduce((sum, d) => sum + d, 0) / all.length, tenth = all[Math.floor(all.length * 0.9)], most = all.at(-1);
    const got = `${name}: media ${mean.toFixed(1)}, una de cada diez a ${tenth.toFixed(1)}, la peor a ${most.toFixed(1)}`;
    ok(all.length === limit.count, `${all.length} ${name} (esperado ${limit.count})`);
    ok(mean <= limit.mean && tenth <= (limit.tenth ?? Infinity) && most <= limit.most, `${got} (df56ed1 ${Object.values(limit).slice(1).join(", ")})`);
    notes.push(got);
  }
  return notes.join("; ");
});

/** Invented sessions of one to twelve islands and what df56ed1 showed: Main's height in px at 1670x940 and at 1280x800. */
const ROSTER = [["software-architect", "software"], ["software-engineer", "software"], ["software-test-engineer", "software"], ["software-debugger", "software"],
  ["software-docs-writer", "software"], ["Explore", "general"], ["general-purpose", "general"], ["software-code-reviewer", "software"], ["product-spec", "product"],
  ["product-discovery", "product"], ["content-writer", "content"], ["content-editor", "content"]];
const ROSTERS = [2, 3, 4, 5, 6, 8, 10, 12].map((n) => [`primeros ${n}`, ROSTER.slice(0, n)]).concat(Array.from({ length: 10 }, (_, k) => {
  const next = random(k + 1), n = 3 + Math.floor(next() * 7);
  return [`azar ${k + 1}`, [...ROSTER].sort(() => next() - 0.5).slice(0, n)];
}));
const MAIN_WAS = { "1670x940": [573.9, 573.9, 573.9, 565.7, 565.7, 519.9, 420.2, 684, 592.8, 479, 468.3, 468.7, 598.8, 563, 569, 563, 565.7, 632.7],
  "1280x800": [481.4, 481.4, 481.4, 481.4, 481.4, 442.4, 357.6, 582.1, 504.5, 407.7, 398.6, 398.9, 509.6, 479.1, 484.2, 479.1, 481.4, 538.4] };
// ADR 0063: the islands that grew are in frame because Main gives up some height, never more than a fifth of what it had, and no
// more islands are out of the frame than today. The vertices of the designs may be out of memory by then (ADR 0061).
check("layout.floor", () => {
  const recipeOf = (agent) => {
    const { solid, liquid, detail, ...recipe } = recipeFor(agent);
    for (const name of ["solid", "liquid", "detail"]) Object.defineProperty(recipe, name, { enumerable: true, get() { throw new Error(`leyó la malla de ${recipe.id}`); } });
    return recipe;
  }, notes = [];
  for (const [size, limit] of [["1670x940", 7], ["1280x800", 9]]) {
    const [width, height] = size.split("x").map(Number), kept = [], out = [];
    ROSTERS.forEach(([name, roles], k) => {
      const models = roles.map(([role, team], i) => ({ ...model(`r${i}`, "main", team, i + 1), roleKey: role })), islands = openWorld(models);
      const { pose } = scene.chooseOverview({ islands, routes: routesOf(islands), legacy: scene.legacyFitPoints(islands.get("main"), models, recipeOf), activeId: null, focusId: null,
        view: scene.OVERVIEW_DIRECTION, aspect: width / height, tall: true });
      const camera = new PerspectiveCamera(scene.FIELD_OF_VIEW, width / height, 1, 5000), at = new Vector3();
      camera.position.copy(pose.target).add(pose.offset);
      camera.lookAt(pose.target);
      camera.updateMatrixWorld();
      const { min, max } = scene.islandBox(islands.get("main"));
      const ys = [min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) => [min.z, max.z].map((z) => at.set(x, y, z).project(camera).y)));
      kept.push([(Math.max(...ys) - Math.min(...ys)) * height / 2, name]);
      for (const { hub, center, recipe: { blocks } } of islands.values()) {
        let seen = false;
        for (let i = 0; i < blocks.length && !seen; i += 4) {
          const { x, y } = at.set(blocks[i] + center.x, blocks[i + 1], blocks[i + 2] + center.z).project(camera);
          seen = Math.abs(x) < 1 && Math.abs(y) < 1;
        }
        if (!seen && hub === null) out.push(name);
      }
    });
    const [least, name] = kept.map(([px, who], k) => [px / MAIN_WAS[size][k], who]).sort((a, b) => a[0] - b[0])[0];
    ok(least >= 0.8 - 1e-3, `${size}, ${name}: Main queda al ${(100 * least).toFixed(1)} % del alto que tenía`);
    ok(out.length <= limit, `${size}: ${out.length} islas fuera del cuadro (${out.join(", ")}; límite ${limit})`);
    notes.push(`${size}: Main al ${(100 * least).toFixed(1)} % como poco (${name}), ${out.length} islas fuera`);
  }
  return notes.join("; ");
});

// ADR 0063: the overview is chosen again when the active agent, the focus, the window or a panel changes, and it is made cheap for
// that. Each choice of a run of changes is the one that code without a past makes: nothing is kept from the update before.
const pasts = await loadScenes(14, { "voxel-layout.ts": "chooseOverview" });
check("layout.fresh", () => {
  const models = ROSTERS[4][1].map(([role, team], i) => ({ ...model(`r${i}`, "main", team, i + 1), roleKey: role })), islands = openWorld(models);
  const corner = { left: -1, right: -0.4, top: 1, bottom: 0.2 }, edge = { left: 0.2, right: 1, top: 0.6, bottom: -0.7 };
  const start = { active: null, focus: null, size: [1280, 800], panels: [], turn: 0 };
  // with `r5` and with `r3` active the islands in frame are the same ones: only where the camera looks changes
  const steps = [["el principio", {}], ["un panel", { panels: [edge] }], ["otro panel", { panels: [corner] }], ["el agente activo", { active: "r5" }], ["otro agente activo", { active: "r3" }],
    ["el panel, a otro lado", { panels: [edge] }], ["el foco", { focus: "r5" }], ["otro foco", { focus: "r1" }], ["la ventana", { size: [900, 700] }],
    ["la ventana, más ancha", { size: [1670, 940] }], ["una isla que se corrió", { moved: "r3" }], ["el rumbo", { turn: 2.1 }], ["una isla que se fue", { gone: "r0" }], ["de nuevo el principio", start]];
  let now = start, before = "";
  steps.forEach(([name, change], i) => {
    now = { ...now, ...change };
    if (change.gone) islands.delete(change.gone);
    // the same islands with the same names, one of them somewhere else
    if (change.moved) islands.set(change.moved, { ...islands.get(change.moved), center: islands.get(change.moved).center.clone().add(new Vector3(40, 0, -30)) });
    const [width, height] = now.size, own = models.filter(({ agentId }) => islands.has(agentId));
    const input = () => ({ islands, routes: routesOf(islands), legacy: scene.legacyFitPoints(islands.get("main"), own, recipeFor, { activeId: now.active, focusId: now.focus }),
      activeId: now.active, focusId: now.focus, view: scene.OVERVIEW_DIRECTION.clone().applyAxisAngle(new Vector3(0, 1, 0), now.turn), aspect: width / height, tall: true,
      speaker: islands.get(now.focus)?.center, panels: now.panels });
    const told = ({ pose, rule, ids }) => JSON.stringify([rule, ids, pose.target.toArray(), pose.offset.toArray()]);
    const choice = scene.chooseOverview(input()), got = told(choice), fresh = told(pasts[i].chooseOverview(input()));
    ok(choice.rule === "subset", `${name}: entra todo (${choice.rule}), no elige hacia dónde mirar`);
    ok(got === fresh, `${name}: quedó algo de antes, ${got} (de cero ${fresh})`);
    ok(got !== before, `${name}: la cámara no cambia, no prueba nada`);
    before = got;
  });
  return `${steps.length} cambios seguidos, cada uno igual que de cero`;
});

// ADR 0062: an island goes back to its place. On coming back to a session, on opening the app again and when one that left is
// back, everybody is where it was; and when the world is another one, no more islands move than on df56ed1.
{
  const recipeOf = ({ agentId, roleKey }) => byId.get(agentId === "main" ? "observatorio" : scene.isHub(agentId) ? "plaza"
    : /^\d+$/.test(roleKey) ? roleRecipes[Number(roleKey)] : scene.recipeId(roleKey, false));
  const open = (list) => scene.layoutSession({ sessionId: "x", main: mainModel, islands: list, activeAgentId: null }, recipeOf, 0).islands;
  /** The session in sight, as the scene does: who leaves goes, who is there keeps its place. */
  const see = (steps, islands = new Map()) => {
    for (const list of steps) {
      const want = [mainModel, ...scene.hubModels(mainModel, list), ...list], ids = new Set(want.map(({ agentId }) => agentId));
      for (const id of [...islands.keys()]) if (!ids.has(id)) islands.delete(id);
      for (const agent of want) islands.set(agent.agentId, scene.createIsland(islands, agent, recipeOf(agent), 0));
    }
    return islands;
  };
  const moved = (from, to) => [...from].filter(([id, { center }]) => to.has(id) && !to.get(id).center.equals(center)).length;
  /** Each world is the list after every arrival; the ones that are one list arrive in its order. */
  const count = (lists) => {
    const n = { islands: 0, back: 0, arrives: 0, far: 0, leaves: 0, again: 0, others: 0, without: 0, hangs: 0 };
    for (const world of lists) {
      const steps = Array.isArray(world[0]) ? world : world.map((_, i) => world.slice(0, i + 1)), list = steps.at(-1), before = steps.at(-2) ?? [];
      const seen = see(steps), whole = open(list), last = list.at(-1), parents = new Set(list.map(({ parentId }) => parentId));
      n.islands += list.length;
      n.back += moved(seen, whole);
      n.arrives += moved(see([before]), see([before, list]));
      n.far += moved(open(before), whole);
      for (let i = 0; i < list.length; i += Math.ceil(list.length / 4)) {
        if (parents.has(list[i].agentId)) continue;
        const less = list.filter((_, j) => j !== i), live = see([less], new Map(seen));
        n.leaves += moved(seen, live);
        const again = see([list], live), alone = (all) => new Map([[list[i].agentId, all.get(list[i].agentId)]]);
        n.again += moved(alone(seen), again);
        n.others += moved(seen, again) - moved(alone(seen), again);
        n.without += moved(whole, open(less));
      }
      if (last.parentId === "main") n.hangs += moved(whole, open([...list.slice(0, -1), { ...last, parentId: list[0].agentId }]));
    }
    return n;
  };
  const known = ["software", "general", "product", "content", "game"];
  const worlds = {
    "sesiones de hoy": [sessions(), { without: 310, hangs: 60 }],
    // on df56ed1, counted the same way: islands that move when one is not there any more, and when one hangs from another
    "con nietos": [arrivals(300, 60, known, 16, 4), { without: 266, hangs: 0 }],
    "con un equipo sin dirección": [arrivals(300, 60, [...known, "finance"], 16), { without: 190, hangs: 60 }],
    // The only limit that is not the one of df56ed1, which moved 403: Alejo accepted these 413 on 28/12 (ADR 0062)
    "con dos equipos sin dirección": [arrivals(300, 60, ["software", "general", "finance", "ventas"], 16), { without: 413, hangs: 60 }],
    "con relevo y juegos": [arrivals(300, 60, ["software", "general", scene.RELAY_HUB, "game"], 16), { without: 408, hangs: 64 }],
    // in the last one of these a later island is in the way of a place that was not taken: who comes back does not go beside it
    "con relevo y juegos, otros": [arrivals(1000, 60, ["software", "general", scene.RELAY_HUB, "game"], 16), { without: 407, hangs: 61 }],
    // The islands of other sessions of the task. Here an island may be elsewhere when the task is opened whole, because it lists the
    // newest session first: df56ed1 did it too, and these are its numbers.
    "con sesiones que se suman": [TASKS, { back: 591, far: 147, without: 225, hangs: 124 }],
  };
  checkEach("layout.return", "0 mudanzas al volver, reabrir, llegar otra y salir y volver en los mundos de una sesión; ", Object.entries(worlds), ([name, [lists, most]]) => {
    const n = count(lists);
    for (const [key, what] of Object.entries({ back: "al volver sin cambios", arrives: "al llegar otra", far: "al llegar otra lejos de la vista", leaves: "al salir una", again: "al salir y volver", others: "al volver una que salió" })) {
      ok(n[key] <= (most[key] ?? 0), `${name}: ${n[key]} islas se mudan ${what}`);
    }
    for (const [key, what] of Object.entries({ without: "al faltar una", hangs: "al colgar de otra" })) ok(n[key] <= most[key], `${name}: ${n[key]} islas se mudan ${what} (límite ${most[key]})`);
    return `${name} ${n.islands} islas: ${n.back ? `${n.back} al reabrir, ` : ""}${n.without} al faltar una, ${n.hangs} al colgar de otra`;
  });
}

// What an island hides is counted only where the two boxes meet: it has to be the same as counting all of it, square by square.
check("layout.covered", () => {
  const at = 380, wide = 3, view = scene.OVERVIEW_DIRECTION, side = new Vector3(0, 1, 0).cross(view).normalize(), up = new Vector3().crossVectors(view, side).normalize();
  const shapes = new Map(roleRecipes.concat("observatorio").map((id) => {
    const { blocks } = byId.get(id), filled = new Set();
    for (let i = 0; i < blocks.length; i += 4) {
      const p = new Vector3(blocks[i], blocks[i + 1], blocks[i + 2]);
      filled.add(`${Math.floor((p.x * side.x + p.z * side.z) / wide)},${Math.floor(p.dot(up) / wide)}`);
    }
    return [id, { filled, squares: [...filled].map((key) => key.split(",").map(Number)) }];
  }));
  const next = random(57), ids = [...shapes.keys()];
  let some = 0, none = 0;
  for (let i = 0; i < 1500; i++) {
    const [a, b] = [0, 1].map(() => ({ recipe: byId.get(ids[Math.floor(next() * ids.length)]), center: new Vector3(Math.round(next() * 260 - 130), 0, Math.round(next() * 260 - 130)) }));
    const [front, back] = [a, b].sort((x, y) => (at - x.center.dot(view)) - (at - y.center.dot(view)));
    const near = at - front.center.dot(view), far = at - back.center.dot(view), scale = near / far;
    const du = (back.center.dot(side) / far - front.center.dot(side) / near) * near / wide, dv = (back.center.dot(up) / far - front.center.dot(up) / near) * near / wide;
    const { filled } = shapes.get(front.recipe.id), { squares } = shapes.get(back.recipe.id);
    const hidden = near < 60 ? 0 : squares.filter(([u, v]) => filled.has(`${Math.floor((u + 0.5) * scale + du)},${Math.floor((v + 0.5) * scale + dv)}`)).length;
    const got = scene.covered(a, b);
    ok(Math.abs(got - hidden / squares.length) < 1e-9, `par ${i}, ${front.recipe.id} delante de ${back.recipe.id}: ${got} (contado entero ${hidden / squares.length})`);
    if (hidden) some++; else none++;
  }
  ok(some > 200 && none > 200, `${some} pares se tapan y ${none} no`);
  return `1500 pares: ${some} se tapan, ${none} no`;
});

// Placing an island is done in one frame. With a team of 25 of the biggest it took 27 ms each (4 on df56ed1). The clock of the
// machine does not count: it is compared with bridges, the same work that made it slow.
check("layout.cost", () => {
  const refugio = byId.get("refugio"), agents = Array.from({ length: 25 }, (_, i) => model(`r${i}`, "main", "general", i + 1)), ratios = [], times = [];
  for (let turn = 0; turn < 7; turn++) {
    const islands = buildFixture([]), all = [];
    islands.set(scene.hubId("general"), scene.createIsland(islands, scene.hubModels(mainModel, agents)[0], byId.get("plaza"), 0));
    for (const agent of agents) {
      const began = performance.now();
      islands.set(agent.agentId, scene.createIsland(islands, agent, refugio, 0));
      all.push(performance.now() - began);
    }
    const [from, ...rest] = [...islands.values()].slice(1), began = performance.now();
    for (let i = 0; i < 100; i++) scene.makeRoute(from, rest[i % rest.length]);
    ratios.push(all.sort((a, b) => a - b)[12] / (performance.now() - began));
    times.push(all[12]);
  }
  const mid = (list) => list.sort((a, b) => a - b)[3];
  ok(mid(ratios) <= 7, `ubicar una isla cuesta ${(100 * mid(ratios)).toFixed(0)} puentes (${mid(times).toFixed(1)} ms)`);
  return `ubicar una de 25 refugio cuesta lo que ${(100 * mid(ratios)).toFixed(0)} puentes (${mid(times).toFixed(1)} ms)`;
});

check("route.ends", () => {
  const islands = layout();
  const pairs = [["main", "hijo-0"], ["main", "hijo-5"], ["hijo-1", "nieto-1"]];
  for (const [from, to] of pairs) {
    const a = islands.get(from), b = islands.get(to);
    const route = scene.makeRoute(a, b);
    ok(route.points.length >= 12, `${from}→${to}: ${route.points.length} puntos`);
    for (const [point, island] of [[route.points[0], a], [route.points.at(-1), b]]) {
      ok(Math.abs(point.y - 1.25) < 1e-9, `${from}→${to}: extremo en y=${point.y}`);
      ok(Math.abs(point.x - island.center.x) <= island.recipe.halfX + 1 && Math.abs(point.z - island.center.z) <= island.recipe.halfZ + 1,
        `${from}→${to}: extremo fuera de ${island.model.agentId}`);
    }
  }
});

// ADR 0057: the same with an island of 72 cells, from every side: the bridge ends on its edge, on something solid of the
// grid, and does not go into the island nor into Main or the hub it comes from.
check("route.big", () => {
  const big = loadGrid("refugio"), grids = { observatorio: loadGrid("observatorio"), plaza: loadGrid("plaza"), refugio: big };
  const deepest = { observatorio: 0, plaza: 0, refugio: 0 };
  let routes = 0;
  for (const other of ["observatorio", "plaza"]) for (let deg = 0; deg < 360; deg += 5) {
    const u = unitOf(deg * Math.PI / 180), far = scene.support(byId.get(other), u) + scene.support(byId.get("refugio"), u) + scene.GAP.link;
    const at = (id, recipe, x, z) => ({ model: model(id, null), recipe: byId.get(recipe), center: new Vector3(Math.round(x), 0, Math.round(z)) });
    const from = at("a", other, 0, 0), to = at("b", "refugio", u.x * far, u.z * far), { points } = scene.makeRoute(from, to);
    routes++;
    for (const [end, island] of [[points[0], from], [points.at(-1), to]]) {
      const grid = grids[island.recipe.id], over = (p) => [0, -1].some((y) => cellAt(grid, Math.round(p.x - island.center.x), y, Math.round(p.z - island.center.z)));
      const near = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => over({ x: end.x + dx, z: end.z + dz }));
      ok(near, `${other}→refugio a ${deg}°: el puente termina en el aire en ${island.model.agentId}`);
      for (const p of points) if (over(p)) deepest[island.recipe.id] = Math.max(deepest[island.recipe.id], Math.hypot(p.x - end.x, p.z - end.z));
    }
  }
  ok(deepest.refugio <= 4 && deepest.plaza <= 4, `el puente entra ${deepest.refugio.toFixed(1)} bloques en refugio y ${deepest.plaza.toFixed(1)} en el nudo`);
  return `${routes} puentes desde Main y un nudo, cada 5°: terminan en el borde; pasan hasta ${deepest.refugio.toFixed(1)} bloques sobre refugio (Main, sin cambios: ${deepest.observatorio.toFixed(1)})`;
});

// --- fixes-e: the clocks of «Mundo vivo» and the staged upload ---
check("water.clock", () => {
  const phases = new Set();
  for (const now of [1000, 4321, 9999]) {
    const off = scene.worldClocks(now, true, { world: false, agents: true });
    ok(off.world === 0 && off.wind === 0 && off.live === false, `world:false → ${JSON.stringify(off)}`);
    ok(scene.islandLift("main", off.phase, off.live) === 0, "el flotado no es 0 exacto con world:false");
    phases.add(off.phase);
    const on = scene.worldClocks(now, true, { world: true, agents: true });
    ok(on.world === on.phase && on.live && on.wind === scene.WIND_AMPLITUDE, `world:true → ${JSON.stringify(on)}`);
  }
  ok(phases.size === 3, "la fase no cambia con world:false");
  const still = scene.worldClocks(4321, false, { world: true, agents: true });
  ok(still.phase === 0 && still.world === 0 && still.wind === 0 && !still.live && !still.agents, JSON.stringify(still));
});

const time = { value: 0 }, flow = { value: 0 };
const materials = new Map(voxelKinds.map((kind) => [kind, scene.voxelMaterial(kind, time)]));
const surfaces = scene.islandSurfaces(materials, time, 1, { value: 1 }, { value: 0 }, { value: 1 }, { value: new Vector3(1, 1, 1) }, flow);

check("water.surfaces", () => {
  const state = { cut: { value: 0 }, tint: { value: new Color() }, dormant: { value: false }, flat: { value: false },
    fade: { value: 1 }, outgoing: { value: false }, islandLift: { value: 0 } };
  for (const liquid of [true, false]) {
    const stub = { uniforms: {}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
    surfaces.create(state, liquid).onBeforeCompile(stub);
    ok(stub.uniforms.voxelTime === (liquid ? flow : time), `${liquid ? "líquido" : "sólido"}: voxelTime no sigue ${liquid ? "flow" : "time"}`);
    if (liquid) {
      const names = new Set([...(stub.vertexShader + stub.fragmentShader).matchAll(/uniform\s+float\s+(\w*ime\w*)/g)].map((m) => m[1]));
      ok([...names].join() === "voxelTime", `uniforms de tiempo en el agua: ${[...names]}`);
    }
  }
});

// ADR 0059: the shaders take nothing from the attributes of a common mesh but `position`, and only through `readVoxel`.
check("shader.vertices", () => {
  const state = { cut: { value: 0 }, tint: { value: new Color() }, dormant: { value: false }, flat: { value: false },
    fade: { value: 1 }, outgoing: { value: false }, islandLift: { value: 0 }, bakedSun: { value: 1 } };
  const materials = { sólido: surfaces.create(state, false), líquido: surfaces.create(state, true), sombra: scene.islandDepthMaterial(state) };
  for (const [name, made] of Object.entries(materials)) {
    const { vertexShader, fragmentShader } = ShaderLib[name === "sombra" ? "depth" : "standard"], stub = { uniforms: {}, vertexShader, fragmentShader };
    made.onBeforeCompile(stub);
    const text = stub.vertexShader.replace(/\/\/.*$/gm, ""), main = text.slice(text.indexOf("void main()"));
    ok(text.match(/\breadVoxel\(\)/g)?.length === 2 && main.indexOf("readVoxel()") < main.indexOf("voxelNormal"), `${name}: no lee el vértice al empezar`);
    ok(main.includes("vec3 transformed = voxelPosition;") && main.includes("vec3 objectNormal = voxelNormal;"), `${name}: no usa la posición o la normal del vértice`);
    const chunks = [...main.matchAll(/#include <(\w+)>/g)].map(([, chunk]) => chunk);
    for (const chunk of ["uv_vertex", "begin_vertex", "beginnormal_vertex"]) ok(!chunks.includes(chunk), `${name}: queda ${chunk}`);
    ok(!/\b(?:position|normal|uv)\b/.test(main), `${name}: usa un atributo suelto: ${main.match(/.*\b(?:position|normal|uv)\b.*/)?.[0]}`);
    ok([...text.matchAll(/attribute \w+ (\w+)/g)].map(([, one]) => one).join() === "voxelData", `${name}: atributos`);
    for (const [open, close] of ["{}", "()"]) ok(text.split(open).length === text.split(close).length, `${name}: ${open}${close} sin cerrar`);
  }
});

// ADR 0059: and with those numbers each shader gets what the mesh says. The shaders run here (glsl.mjs) on real vertices, and what is
// expected comes from the faces: where their block is, their light, their corner. How the shader is written does not matter. `change`:
// what is done to the text of each shader before (`shader.values-breaks`).
function shaderValues(change = (text) => text) {
  const state = { cut: { value: 0 }, tint: { value: new Color() }, dormant: { value: false }, flat: { value: false },
    fade: { value: 1 }, outgoing: { value: false }, islandLift: { value: 0 }, bakedSun: { value: 1 } };
  const built = (made, name) => {
    const { vertexShader, fragmentShader } = ShaderLib[name], stub = { uniforms: {}, vertexShader, fragmentShader }, defines = { DEPTH_PACKING: "3200" }, chunks = ShaderChunk;
    made.onBeforeCompile(stub);
    // what three puts in front of a shader (WebGLProgram), and with a normal map what `uv_pars_vertex` declares: only what ours use
    const front = "uniform mat4 modelMatrix; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; attribute vec3 position; vec4 gl_Position;", relief = "uniform mat3 normalMapTransform; varying vec2 vNormalMapUv;";
    const text = change(stub.vertexShader), vertex = { stage: "vertex", chunks, includes: ["project_vertex"] };
    compileGlsl(text, { ...vertex, defines, declared: front }); // the water and the shadow have no normal map
    return { vertex: compileGlsl(text, { ...vertex, defines: { ...defines, USE_NORMALMAP: "" }, declared: front + relief }),
      fragment: name === "depth" && compileGlsl(change(stub.fragmentShader), { stage: "fragment", chunks, defines, declared: "uniform mat4 viewMatrix; float gl_FragDepth; vec4 gl_FragColor;" }) };
  };
  const columns = ({ elements }) => [0, 4, 8, 12].map((i) => elements.slice(i, i + 4)), near = (a, b, by = 1e-9) => [a].flat().length === [b].flat().length && [a].flat().every((n, i) => Math.abs(n - [b].flat()[i]) <= by);
  // an island somewhere, floating a quarter of a block, and the light where the scene has it
  const at = new Vector3(40, 0.25, -23), lift = 0.25, model = new Matrix4().makeTranslation(at), light = new OrthographicCamera(-60, 60, 60, -60, 1, 400);
  light.position.set(-55, 91.4, 73).add(at);
  light.lookAt(at);
  light.updateMatrixWorld();
  const ray = new Vector3(0, 0, -1).transformDirection(light.matrixWorld), project = new Matrix4().multiplyMatrices(light.projectionMatrix, light.matrixWorldInverse);
  const normalMapTransform = [[2, 0, 0], [0, 3, 0], [0.25, 0.5, 1]];
  const given = { modelMatrix: columns(model), viewMatrix: columns(light.matrixWorldInverse), modelViewMatrix: columns(new Matrix4().multiplyMatrices(light.matrixWorldInverse, model)), projectionMatrix: columns(light.projectionMatrix),
    normalMapTransform, islandLift: lift, voxelWind: 0, voxelTime: 0.7, islandCut: Infinity, opacity: 1 };
  /** What is wrong with a face of `mesh`: `run` gives what a shader works out for a vertex of it. */
  const facing = (mesh, i, run, look) => {
    const face = scene.readFace(mesh, i), corners = scene.readCorners(mesh, i), out = [];
    for (let k = 0; k < 4; k++) {
      const [x, y, z, ...data] = mesh.vertices.subarray((4 * i + k) * scene.VERTEX_WORDS, (4 * i + k + 1) * scene.VERTEX_WORDS), here = { x: x / 2, y: y / 2, z: z / 2 };
      const corner = corners.findIndex((one) => one.x === here.x && one.y === here.y && one.z === here.z);
      ok(corner >= 0, "el vértice no es de su cara");
      const numbers = { position: [x, y, z], voxelData: [z, ...data] };
      out[corner] = run(numbers);
      look(face, corners[corner], [corner % 2, corner < 2 ? 1 : 0], out[corner]);
    }
    return { face, corners: out };
  };
  const counts = {}, seen = { contact: new Set(), dark: new Set(), size: new Set() };
  /** Goes over one of each `step` faces of the three levels of two islands. */
  const over = (part, step, fn) => {
    for (const id of ["refugio", "plaza"]) for (const level of [byId.get(id), ...byId.get(id).detail]) for (let i = 0; i < scene.facesOf(level[part]); i += step) { fn(level[part], i); counts[part] = (counts[part] ?? 0) + 1; }
  };
  for (const [part, liquid] of [["solid", false], ["liquid", true]]) {
    const { vertex } = built(surfaces.create(state, liquid), "standard");
    over(part, liquid ? 7 : 61, (mesh, i) => facing(mesh, i, (numbers) => vertex.run({ ...given, ...numbers }), (face, corner, uv, got) => {
      const where = `${part}, cara ${i} en ${face.x},${face.y},${face.z} de lado ${face.size}`, is = (name, wanted) => ok(near(got[name], wanted), `${where}: ${name} es ${got[name]} y va ${wanted}`);
      const local = [corner.x, corner.y, corner.z], normal = [face.nx, face.ny, face.nz], center = [face.x, face.y, face.z].map((n, axis) => n - normal[axis] * face.size / 2);
      seen.contact.add(corner.contact);
      seen.dark.add(corner.dark);
      seen.size.add(face.size);
      is("transformed", local);
      is("objectNormal", normal);
      is("islandY", corner.y);
      is("voxelLayerShade", [face.layer, face.shade]);
      is("voxelUv", uv);
      is("voxelFace", normal.map(Math.abs));
      is("voxelWorld", [local[0] + at.x, local[1] + at.y - lift, local[2] + at.z]);
      is("voxelLocalHeight", (corner.y - center[1]) / face.size + 0.5);
      is("vNormalMapUv", [2 * uv[0] + 0.25, 3 * uv[1] + 0.5]);
      is("voxelAO", 0.58 + 0.14 * corner.contact);
      is("voxelSun", 1 - 0.25 * corner.dark);
      // the tile and the tone are of the block: one number, from the cell its middle is in
      const cell = [center[0] + at.x, center[1] + at.y - lift, center[2] + at.z].map((n) => Math.floor(n + 0.5));
      ok(got.voxelHash === vertex.call("hashCell", cell), `${where}: la baldosa no es la de la celda ${cell}`);
    }));
  }
  ok([...seen.contact].sort().join() === "0,1,2,3" && [...seen.dark].sort().join() === "0,1,2,3,4" && [...seen.size].sort().join() === "1,2,4", `no vio todas las luces: ${[...seen.contact]}; ${[...seen.dark]}; ${[...seen.size]}`);
  // The shadow: the light meets the face of a block and the depth it keeps is the one of where it leaves that block.
  const shadow = built(scene.islandDepthMaterial(state), "depth"), sun = ray.toArray();
  let shaded = 0;
  over("solid", 97, (mesh, i) => {
    const { face, corners } = facing(mesh, i, (numbers) => shadow.vertex.run({ ...given, ...numbers }), (_, corner, __, got) => ok(got.islandY === corner.y, "la sombra se corta a otra altura"));
    const normal = [face.nx, face.ny, face.nz];
    if (normal.reduce((sum, n, axis) => sum + n * sun[axis], 0) >= 0) return; // it looks away from the light
    for (const [u, v] of [[0.5, 0.5], [0.125, 0.25], [0.875, 0.375]]) {
      const weights = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v], blend = (name) => { const all = corners.map((one) => [one[name]].flat()); return all[0].map((_, n) => weights.reduce((sum, w, k) => sum + w * all[k][n], 0)); };
      const got = shadow.fragment.run({ ...given, vHighPrecisionZW: blend("vHighPrecisionZW"), cubePoint: blend("cubePoint"), cubeHalf: corners[3].cubeHalf, depthScale: corners[3].depthScale, islandY: 0 });
      const here = scene.readCorners(mesh, i), start = ["x", "y", "z"].map((axis) => weights.reduce((sum, w, k) => sum + w * here[k][axis], 0)), center = [face.x, face.y, face.z].map((n, axis) => n - normal[axis] * face.size / 2);
      const travel = Math.min(...sun.map((d, axis) => (Math.abs(d) < 1e-9 ? Infinity : (center[axis] + Math.sign(d) * face.size / 2 - start[axis]) / d)));
      const wanted = new Vector3(...start.map((n, axis) => n + sun[axis] * travel)).add(at).applyMatrix4(project).z * 0.5 + 0.5;
      ok(near(got.gl_FragDepth, wanted, 1e-6) && near(got.gl_FragColor[0], 1 - wanted, 1e-6), `la sombra de la cara ${i}, de lado ${face.size}: profundidad ${got.gl_FragDepth} y va ${wanted}`);
      shaded++;
    }
  });
  ok(shadow.fragment.run({ ...given, islandCut: 1, islandY: 2, vHighPrecisionZW: [0, 1] }) === null, "lo que está sobre el corte da sombra");
  return `${counts.solid} caras sólidas y ${counts.liquid} líquidas de los tres niveles; ${shaded} puntos de sombra`;
}
check("shader.values", () => shaderValues());

// What glsl.mjs does not let through: what the card would not take, or would work out in another way.
check("shader.language", () => {
  const front = "uniform float given; uniform vec3 place; attribute vec3 position; varying float made; vec4 gl_Position;", before = "float third(float a) { return a / 3.0; }\nint twice(int a) { return a * 2; }\n";
  const shader = (body, more = before, options = {}) => compileGlsl(`${more}void main() { ${body} }`, { stage: "vertex", declared: front, ...options }), problems = [];
  const stops = (name, says, make) => {
    let said = "";
    try { make(); } catch (e) { said = e.message; }
    if (!said.includes(says)) problems.push(`${name}: ${said ? `dice «${said}»` : "pasa"}, y va «${says}»`);
  };
  // a line that is wrong is wrong when it is compiled, and also where nobody gets to run it
  const lines = {
    "suma de float y int": ["made = 1.0 + 1;", "no existe float + int"], "int por float": ["made = 2 * given;", "no existe int * float"], "float entre int": ["made = given / 2;", "no existe float / int"], "uint y int": ["uint a = 1u + 1;", "no existe uint + int"],
    "vec y número entero": ["vec3 a = place * 2;", "no existe vec3 * int"], "vec y ivec": ["vec3 a = place + ivec3(1);", "no existe vec3 + ivec3"], "ivec y uvec": ["ivec3 a = ivec3(1) + uvec3(1u);", "no existe ivec3 + uvec3"], "vec de distinto largo": ["vec3 a = place + vec2(1.0);", "no existe vec3 + vec2"],
    "compara float y int": ["if (given > 1) made = 1.0;", "no existe float > int"], "compara int y uint": ["bool a = 1 == 1u;", "no existe int == uint"], "bits de un float": ["float a = given & 1.0;", "no existe float & float"], "corre por un float": ["int a = 1 << 1.0;", "no existe int << float"],
    "float a = int": ["float a = 1;", "a es float y le toca int"], "int a = float": ["int a = 1.0;", "a es int y le toca float"], "uint a = int": ["uint a = 1;", "a es uint y le toca int"], "vec3 a = ivec3": ["vec3 a = ivec3(1);", "a es vec3 y le toca ivec3"], "vec2 a = vec3": ["vec2 a = place;", "a es vec2 y le toca vec3"],
    "asigna un int": ["made = 1;", "made es float y le toca int"], "suma un int": ["made += 1;", "no existe float + int"], "multiplica un int por un float": ["int a = 1; a *= 2.0;", "no existe int * float"], "parte de un vec": ["vec3 a = place; a.xz = ivec2(1);", "a es vec2 y le toca ivec2"], "suma a una parte": ["vec3 a = place; a.x += 1;", "no existe float + int"],
    "número con vec": ["made *= place;", "made es float y le toca vec3"], "argumento int": ["made = third(1);", "no existe third(int)"], "argumento float": ["int a = twice(1.0);", "no existe twice(float)"], "argumento de más": ["made = third(1.0, 1.0);", "no existe third(float, float)"], "argumento de GLSL": ["made = max(0, given);", "no existe max(int, float)"],
    "vec con un int y un vec": ["made = min(given, place);", "no existe min(float, vec3)"], "elige entre float e int": ["made = given > 1.0 ? 1.0 : 0;", "no existe ? float : int"], "condición que no es bool": ["if (given) made = 1.0;", "una condición es bool y es float"], "&& de un float": ["bool a = given && true;", "no existe float && bool"], "menos un bool": ["bool a = -true;", "no existe -bool"],
    "lee sin declarar": ["made = givven;", "givven no está declarado"], "asigna sin declarar": ["maid = 1.0;", "maid no está declarado"], "suma sin declarar": ["maid += 1.0;", "maid no está declarado"], "parte sin declarar": ["plase.x = 1.0;", "plase no está declarado"], "función sin declarar": ["made = fourth(1.0);", "no conoce fourth()"], "función de GLSL que no conoce": ["made = cos(1.0);", "no conoce cos()"],
    "argumento sin declarar": ["made = third(givven);", "givven no está declarado"], "de otro bloque": ["{ float a = 1.0; } made = a;", "a no está declarado"], "de otra función": ["made = a;", "a no está declarado"], "antes de declararla": ["made = a; float a = 1.0;", "a no está declarado"], "consigo misma": ["float a = a;", "a no está declarado"],
    "dos veces": ["float a = 1.0; float a = 2.0;", "a ya está declarado"], "cambia un uniform": ["given = 1.0;", "given no se puede cambiar"], "cambia un atributo": ["position.x = 1.0;", "position no se puede cambiar"], "gl_ que no está": ["gl_PointSize = 1.0;", "gl_PointSize no está declarado"], "palabra de GLSL": ["float half = 1.0;", "«half» no puede ser un nombre"],
    "z de un vec2": ["made = place.xy.z;", ".z de vec2"], "parte repetida": ["vec3 a = place; a.xx = vec2(1.0);", "a se cambia dos veces en el mismo lugar"], "lugar de más": ["made = place[3];", "no existe vec3[3]"], "lugar float": ["made = place[1.0];", "no existe vec3[float]"], "vec3 de dos": ["vec3 a = vec3(1.0, 1.0);", "no conoce vec3(float, float)"],
    "devuelve en main": ["return 1.0;", "main devuelve void y no float"], "discard": ["discard;", "discard es de un fragment"], "++": ["int a = 1; a++;", "no conoce «a ++»"], "const": ["const float a = 1.0;", "no conoce «const» acá"], "1.0f": ["made = 1.0f;", "«1.0f» no es un número que conozca"], "octal": ["int a = 010;", "«010» no es un número que conozca"],
  };
  for (const [name, [line, says]] of Object.entries(lines)) {
    stops(name, says, () => shader(line));
    stops(`${name}, donde no se corre`, says, () => shader(`if (given > 5.0) { ${line} }`));
  }
  const wholes = {
    "devuelve int": ["float f() { return 1; }", "f devuelve float y no int"], "devuelve float": ["int f(int a) { if (a > 0) return a; return 1.0; }", "f devuelve int y no float"], "devuelve vec por ivec": ["ivec3 f() { return vec3(1.0); }", "f devuelve ivec3 y no vec3"], "devuelve nada": ["float f() { return; }", "f devuelve float y no void"], "no devuelve": ["float f() { float a = 1.0; }", "f no devuelve nada"],
    "se llama a sí misma": ["float f(float a) { return f(a); }", "no conoce f()"], "antes de estar": ["float f() { return g(); } float g() { return 1.0; }", "no conoce g()"], "función dos veces": ["float f() { return 1.0; } float f() { return 1.0; }", "f ya está declarado"], "varying entero": ["varying uint a;", "un varying entero es flat"], "variable de main": ["float f() { return b; }", "b no está declarado"],
    "nombre que ya puso three": ["uniform vec3 position;", "position ya está declarado"], "gl_ propio": ["float gl_Mine;", "«gl_Mine» no puede ser un nombre"], "tipo que no conoce": ["uniform sampler2D a;", "no conoce el tipo sampler2D"], "valor global": ["float a = 1.0;", "va «;» y está «=»"],
    "#if de un nombre que no está": ["#if NOTHING == 1\n#endif\n", "no conoce «#if NOTHING == 1»"], "#define con valor": ["#define A 1\n", "no conoce «#define A 1»"], "#include que no existe": ["#include <nothing>\n", "#include <nothing> no existe"], "#ifdef sin cerrar": ["#ifdef A\n", "falta un #endif"],
  };
  for (const [name, [more, says]] of Object.entries(wholes)) stops(name, says, () => shader("float b = 1.0; made = b;", `${more}\n`));
  stops("sin declarar lo de un #include", "vThing no está declarado", () => shader("vThing = 1.0;", "#include <thing>\n", { chunks: { thing: "varying float vThing;" } }));
  stops("cambia un varying en un fragment", "made no se puede cambiar", () => compileGlsl("void main() { made = 1.0; }", { stage: "fragment", declared: "varying float made;" }));
  // what it does take is worked out as the card does
  const gives = (line, more) => { try { return shader(line, more).run({ given: 1, place: [1, 2, 3], position: [0, 0, 0] }); } catch (e) { return { made: e.message }; } };
  const values = {
    "5 / 2": 2, "-5 / 2": -2, "7u / 2u": 3, "2147483647 + 1": -2147483648, "65536 * 65537": 65536, "0u - 1u": 4294967295, "0xffffffffu >> 28": 15, "-9 >> 1": -5, "-1 & 7": 7, "int(2.9)": 2, "int(-2.9)": -2, "uint(-1)": 4294967295, "twice(5) / 4": 2, "(ivec3(5, 7, 9) / 2).y": 3,
    "5.0 / 2.0": 2.5, "place.z / 2.0": 1.5, "given > 0.5 ? 0.25 : 1.0": 0.25, "place[2]": 3, "third(6.0)": 2,
  };
  for (const [line, wanted] of Object.entries(values)) {
    const { made } = gives(`made = float(${line});`);
    if (made !== wanted) problems.push(`${line} da ${made} y en la placa ${wanted}`);
  }
  const { made, b } = gives("float b = 1.0; { float b = 2.0; made = b; } b += made;");
  if (made !== 2 || b !== 3) problems.push(`un nombre repetido en otro bloque: ${made} y ${b}`);
  for (const [line, says] of [["int a = 1 / 0;", "1 / 0 no está definido"], ["uint a = uint(-given);", "uint(-1) no está definido"], ["int a = int(given * 1e10);", "no está definido"], ["int a = 1 << 32;", "correr 32 bits no está definido"], ["float a; made = a;", "a no tiene valor"]]) stops(line, says, () => shader(line).run({ given: 1 }));
  stops("un uniform de otro largo", "place es vec3 y le dan 1,2", () => shader("made = place.x;").run({ place: [1, 2] }));
  ok(!problems.length, `${problems.length} problemas:\n  ${problems.join("\n  ")}`);
  return `${2 * Object.keys(lines).length + Object.keys(wholes).length + 2} errores que no pasan, también donde no se corre; ${Object.keys(values).length} cuentas como en la placa`;
});

// And each of those mistakes, made on purpose in our shaders (in memory), makes `shader.values` fail.
check("shader.values-breaks", () => {
  const breaks = {
    "división entera": ["0.25 * voxelLight.y", "float(int(voxelLight.y) / 4)", "voxelSun es 1 y va"], "división entera en la sombra": ["cubeHalf = 0.5 * voxelSurface.w;", "cubeHalf = float(int(voxelSurface.w) / 2);", "la sombra de la cara"],
    "int en una cuenta": ["0.14 * voxelLight.x", "0.14 * voxelLight.x * 1", "no existe float * int"], "ivec en una cuenta": ["voxelFace = abs(voxelNormal);", "voxelFace = abs(voxelNormal) * ivec3(1);", "no existe vec3 * ivec3"], "int al comparar, donde no se corre": ["voxelSurface.w < 3.0", "voxelSurface.w < 3", "no existe float < int"],
    "int al asignar": ["islandY = voxelPosition.y;", "islandY = 0; islandY = voxelPosition.y;", "islandY es float y le toca int"], "int al sumar": ["islandY = voxelPosition.y;", "islandY = voxelPosition.y; islandY += 0;", "no existe float + int"], "int al declarar, donde no se corre": ["float sway = voxelWind", "float still = 0; float sway = voxelWind", "still es float y le toca int"],
    "vec como argumento": ["hashCell(ivec3(floor(worldCenter + 0.5)))", "hashCell(floor(worldCenter + 0.5))", "no existe hashCell(vec3)"], "int como argumento, en la sombra": ["max(0.0, min(exitAt.x", "max(0, min(exitAt.x", "no existe max(int, float)"], "int al devolver": ["return h ^ (h >> 16u);", "return int(h ^ (h >> 16u));", "hashCell devuelve uint y no int"],
    "asigna sin declarar": ["islandY = voxelPosition.y;", "islandHigh = voxelPosition.y; islandY = voxelPosition.y;", "islandHigh no está declarado"], "asigna sin declarar, donde no se corre": ["transformed.xz += sway", "transformd.xz += sway", "transformd no está declarado"], "lee sin declarar, donde no se corre": ["float sway = voxelWind *", "float sway = voxelWindy *", "voxelWindy no está declarado"],
    "lee sin declarar, en la sombra": ["fragCoordZ += travel * depthScale;", "fragCoordZ += travel * depthScales;", "depthScales no está declarado"], "relieve fuera de su #ifdef": ["islandY = voxelPosition.y;", "islandY = voxelPosition.y; vNormalMapUv = vNormalMapUv;", "vNormalMapUv no está declarado"],
  };
  const wrong = [];
  for (const [name, [from, to, says]] of Object.entries(breaks)) {
    let used = 0, said = "";
    try {
      shaderValues((text) => {
        const times = text.split(from).length - 1;
        ok(times < 2, `«${from}» está ${times} veces`);
        used += times;
        return text.replace(from, () => to);
      });
    } catch (e) { said = e.message; }
    if (!used || !said.includes(says)) wrong.push(`${name}: ${used ? said ? `dice «${said}»` : "shader.values pasa" : `no está «${from}»`}, y va «${says}»`);
  }
  ok(!wrong.length, `${wrong.length} de ${Object.keys(breaks).length}:\n  ${wrong.join("\n  ")}`);
  return `${Object.keys(breaks).length} errores en los shaders de verdad, cada uno se nota`;
});

check("water.sky", () => {
  const sky = scene.createVoxelSky(new Vector3(0, 1, 0), flow);
  ok(sky.mesh.material.uniforms.skyTime === flow, "skyTime no sigue flow");
});

check("water.life", () => {
  const recipe = byId.get("observatorio");
  const life = scene.createLife(new Scene(), new BoxGeometry(1, 1, 1));
  life.setRecipes([{ id: "main", recipe, center: { x: 0, y: 0, z: 0 } }]);
  life.update(1, new Map(), () => "near", false);
  const a = life.stats();
  life.update(7.5, new Map(), () => "near", false);
  const b = life.stats();
  ok(a.spray.count === 0 && b.spray.count === 0 && a.puffs.meanX === b.puffs.meanX, `apagado: gotas ${a.spray.count}/${b.spray.count}, x ${a.puffs.meanX}/${b.puffs.meanX}`);
  life.update(1, new Map(), () => "near", true);
  const c = life.stats();
  life.update(7.5, new Map(), () => "near", true);
  const d = life.stats();
  ok(d.spray.count > 0 && c.puffs.meanX !== d.puffs.meanX, `encendido: gotas ${d.spray.count}, x ${c.puffs.meanX}/${d.puffs.meanX}`);
});

const uploadedNone = () => false;
check("stage.plan", () => {
  for (const recipe of batch.recipes) {
    const tasks = scene.stageTasks(recipe, uploadedNone);
    const arrays = new Set(tasks.map((t) => t.array));
    ok(arrays.size === tasks.length, `${recipe.id}: arrays repetidos`);
    let total = 0;
    for (const level of [recipe, ...recipe.detail]) for (const mesh of [level.solid, level.liquid]) {
      if (!scene.facesOf(mesh)) continue;
      total += mesh.vertices.byteLength;
      ok(arrays.has(mesh.vertices), `${recipe.id}: falta un array`);
    }
    ok(tasks.reduce((n, t) => n + t.bytes, 0) === total, `${recipe.id}: bytes`);
    const order = tasks.map(({ level, part }) => 2 * level + part);
    ok(order.every((at, i) => i === 0 || at > order[i - 1]), `${recipe.id}: van en el orden ${order}`);
    const queue = [...tasks];
    while (queue.length) {
      const taken = scene.takeStage(queue, scene.STAGE_BYTES);
      ok(taken.length === 1 || taken.reduce((n, t) => n + t.bytes, 0) <= scene.STAGE_BYTES, `${recipe.id}: tanda sobre el presupuesto`);
    }
  }
  const main = batch.recipes.find((r) => r.id === "observatorio");
  const marked = new WeakSet();
  for (const task of scene.stageTasks(main, uploadedNone)) marked.add(task.array);
  ok(scene.stageTasks(main, (a) => marked.has(a)).length === 0, "Main marcado da tareas");
});

check("stage.cost", () => {
  return batch.recipes.map((recipe) => {
    const bytes = scene.stageTasks(recipe, uploadedNone).reduce((n, t) => n + t.bytes, 0);
    const frames = (() => { const q = scene.stageTasks(recipe, uploadedNone); let n = 0; while (q.length) { scene.takeStage(q, scene.STAGE_BYTES); n++; } return n; })();
    return recipe.id === "observatorio" ? `${recipe.id} ${(bytes / 1048576).toFixed(1)} MB precargado: 0 tareas de subida` : `${recipe.id} ${(bytes / 1048576).toFixed(1)} MB/${frames} cuadros`;
  }).join(", ");
});

// The transfer empties the buffers it takes: it is done on a copy, because the checks that follow read the recipes.
check("batch.transfer", () => {
  const sent = structuredClone(batch), buffers = scene.meshTransferables(sent);
  ok(new Set(buffers).size === buffers.length, "buffers repetidos");
  ok(buffers.length > 0 && scene.meshTransferables({ error: "x" }).length === 0, `${buffers.length} buffers`);
  const copy = structuredClone(sent, { transfer: buffers });
  ok(buffers.every((buffer) => buffer.byteLength === 0), "quedaron buffers con datos");
  ok(copy.recipes.length === 9 && copy.recipes[0].solid.vertices.length > 0, "la copia llegó vacía");
  return `${buffers.length} buffers`;
});

// --- camera (voxel-camera.ts) ---
check("camera.fit", () => {
  const next = random(29);
  const camera = new PerspectiveCamera(scene.FIELD_OF_VIEW, 1.6, 0.1, 5000);
  let worst = 0;
  for (let i = 0; i < 20; i++) {
    const halfX = 2 + next() * 40, halfZ = 2 + next() * 40;
    const island = { center: new Vector3(Math.round((next() - 0.5) * 200), 0, Math.round((next() - 0.5) * 200)),
      recipe: { halfX, halfZ, bottom: -5 - next() * 60, top: next() * 60 } };
    const points = scene.islandBounds(island);
    const { target, offset } = scene.fitPerspective(points, scene.OVERVIEW_DIRECTION, 1.6, true, undefined, true);
    camera.position.copy(target).add(offset);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    for (const point of points) {
      const p = point.clone().project(camera);
      worst = Math.max(worst, Math.abs(p.x), Math.abs(p.y));
      ok(Math.abs(p.x) <= 0.94 && Math.abs(p.y) <= 0.94 && p.z < 1, `caja ${i}: punto en NDC (${p.x.toFixed(3)}, ${p.y.toFixed(3)})`);
    }
  }
  const empty = scene.fitPerspective([], scene.OVERVIEW_DIRECTION, 1.6, true);
  ok(empty.target.equals(new Vector3(0, 8, 0)) && empty.offset.equals(scene.OVERVIEW_DIRECTION.clone().multiplyScalar(70)),
    "sin puntos no da la pose por defecto");
  return `20 cajas, NDC máx ${worst.toFixed(3)}`;
});

const fakeIsland = (blocks = new Float64Array(0)) => ({ center: new Vector3(), recipe: {
  halfX: 0.5, halfZ: 0.5, bottom: -0.5, top: 0.5, blocks } });

check("camera.clear", () => {
  const island = { center: new Vector3(4, 0, -3), recipe: { halfX: 10, halfZ: 8, bottom: -20, top: 12 } };
  const position = new Vector3(5, 2, -2);
  const target = new Vector3(-30, 0, -40);
  scene.keepCameraClear(position, target, [island]);
  ok(!scene.islandBox(island).expandByScalar(1.5).containsPoint(position), `la cámara sigue dentro en ${position.toArray()}`);
});

check("camera.hit", () => {
  const island = fakeIsland(new Float64Array([0, 0, 0, 1]));
  const miss = scene.hitIsland(new Ray(new Vector3(-10, 5, 0), new Vector3(1, 0, 0)), island, 100, 10);
  ok(miss === 100, `rayo que no toca: ${miss}`);
  const hit = scene.hitIsland(new Ray(new Vector3(-10, 0, 0), new Vector3(1, 0, 0)), island, 100, 10);
  ok(Math.abs(hit - 9.5) < 1e-9, `rayo que toca: ${hit}`);
  const cut = scene.hitIsland(new Ray(new Vector3(-10, 0, 0), new Vector3(1, 0, 0)), island, 100, -1);
  ok(cut === 100, `cut bajo el bloque: ${cut}`);
});

// --- N7: the trip between sessions (voxel-travel.ts), its cloud veil (voxel-veil.ts) and the layouts prepared ahead (voxel-preload.ts) ---
check("travel.timeline", () => {
  const { TRAVEL_OUT_MS: OUT, TRAVEL_HOLD_MIN_MS: MIN, TRAVEL_HOLD_MAX_MS: MAX, TRAVEL_IN_MS: IN } = scene;
  const pose = { target: new Vector3(3, 1, -4), offset: new Vector3(40, 30, 50) };
  let frames = 0;
  for (const dir of [1, -1]) {
    // ready only after 250 ms of hold
    const trip = { dir, outStart: 1000, outFrom: 0, swapAt: null, inStart: null };
    const phases = [];
    let cover = -1, readyAt = 1000 + OUT + 250, firstIn = null;
    for (let now = 1000; now < 1000 + OUT + MAX + IN + 100; now += 8, frames++) {
      const s = scene.tripPhase(trip, now, now >= readyAt);
      if (phases.at(-1) !== s.phase) phases.push(s.phase);
      if (s.phase === "out") {
        ok(s.cover >= cover, `out: cover baja de ${cover} a ${s.cover}`);
        ok(s.cover < 1, "out: cover llegó a 1 antes del final");
        ok(s.slide === 0 || Math.sign(s.slide) === dir, `out: slide ${s.slide} con dir ${dir}`);
        ok(s.rise >= 0 && s.rise <= scene.TRAVEL_RISE, "out: rise fuera de rango");
        cover = s.cover;
      } else if (s.phase === "hold") {
        ok(s.cover === 1 && s.slide === dir * scene.TRAVEL_SLIDE, "hold: no está cerrado");
      } else if (s.phase === "in") {
        if (firstIn === null) cover = 1;
        firstIn ??= now;
        ok(s.cover <= cover, `in: cover sube de ${cover} a ${s.cover}`);
        ok(s.slide === 0 || Math.sign(s.slide) === -dir, `in: slide ${s.slide} con dir ${dir}`);
        cover = s.cover;
      } else {
        ok(s.cover === 0 && s.slide === 0 && s.rise === 0, "done no es exactamente 0");
      }
    }
    ok(phases.join() === "out,hold,in,done", `fases ${phases}`);
    ok(firstIn - (1000 + OUT) >= 250 && firstIn - (1000 + OUT) < 250 + 8, `el hold terminó a ${firstIn - 1000 - OUT} ms (esperado 250: cuando está listo)`);
    ok(trip.inStart === firstIn, "inStart no quedó anotado");
    ok(scene.tripPhase({ ...trip, inStart: null }, 1000, false).cover === 0, "cover al empezar no es 0");
    ok(scene.tripPhase({ ...trip, inStart: null }, 1000 + OUT, true).phase === "hold", "en el final de out no hay hold");
    // hold: at least MIN even when ready, at most MAX even when never ready
    const quick = { dir, outStart: 0, outFrom: 0, swapAt: null, inStart: null };
    ok(scene.tripPhase(quick, OUT + MIN - 1, true).phase === "hold", "hold más corto que el mínimo");
    ok(scene.tripPhase(quick, OUT + MIN, true).phase === "in" && quick.inStart === OUT + MIN, "hold no termina al estar listo");
    const stuck = { dir, outStart: 0, outFrom: 0, swapAt: null, inStart: null };
    ok(scene.tripPhase(stuck, OUT + MAX - 1, false).phase === "hold", "hold cortado antes del máximo");
    ok(scene.tripPhase(stuck, OUT + MAX, false).phase === "in", "hold pasó el máximo");
    // in: cover 0 from 70 % on, everything exactly 0 at the end, and the pose with no offset is the pose
    ok(scene.tripPhase({ ...quick }, OUT + MIN + IN * 0.7, true).cover === 0, "in: cover no es 0 a 70 %");
    const end = scene.tripPhase({ ...quick }, OUT + MIN + IN, true);
    ok(end.phase === "done" && end.slide === 0 && end.rise === 0 && end.cover === 0, "el desplazamiento final no es exactamente 0");
    const same = scene.tripOffset(pose, end.slide, end.rise);
    ok(same.target.equals(pose.target) && same.offset.equals(pose.offset), "tripOffset(0, 0) mueve la pose");
    // a chained trip starts on the cover and the camera it left
    for (const c of [0.13, 0.5, 0.97]) {
      const chained = { dir, outStart: 5000, outFrom: c, outSlide: -0.2, outRise: 0.1, swapAt: null, inStart: null };
      const first = scene.tripPhase(chained, 5000, false);
      ok(first.phase === "out" && first.cover === c && first.slide === -0.2 && first.rise === 0.1, `encadenado desde ${c}: ${JSON.stringify(first)}`);
    }
  }
  // the offset: sideways along screen right (flat) and up, as shares of the distance
  const moved = scene.tripOffset(pose, 0.55, 0.3), d = pose.offset.length();
  const right = scene.lateralAxis(pose.target.clone().add(pose.offset), pose.target);
  ok(Math.abs(moved.target.clone().sub(pose.target).dot(right) - 0.55 * d) < 1e-9 && Math.abs(moved.target.y - pose.target.y) < 1e-12, "slide no es lateral");
  ok(Math.abs(moved.offset.y - pose.offset.y - 0.3 * d) < 1e-9 && moved.offset.x === pose.offset.x, "rise no es vertical");
  return `2 direcciones, ${frames} cuadros de 8 ms: out → hold → in → done`;
});

check("veil.noise", () => {
  const sky = scene.createVoxelSky(new Vector3(0, 1, 0), { value: 0 });
  const veil = scene.createCloudVeil(sky);
  const skyShader = sky.mesh.material.fragmentShader, veilShader = veil.mesh.material.fragmentShader;
  for (const name of ["hash", "noise", "cloudShape"]) {
    const body = (text) => new RegExp(`  float ${name}\\(vec2 p\\) \\{[\\s\\S]*?\\n  \\}\\n`).exec(text)?.[0];
    const mine = body(veilShader);
    ok(mine && mine.length > 60, `el velo no tiene ${name}`);
    ok(skyShader.includes(mine), `${name} del velo no es subcadena del cielo`);
  }
  for (const name of ["sunDirection", "upper", "halo", "haloStrength", "cloudLight", "cloudShade"]) {
    ok(veil.mesh.material.uniforms[name] === sky.mesh.material.uniforms[name], `${name} no se comparte por referencia`);
  }
  const material = veil.mesh.material;
  ok(veil.mesh.renderOrder === 1000 && material.transparent && !material.depthTest && !material.depthWrite && !material.fog && !material.toneMapped, "el velo no se dibuja al final, sin profundidad ni niebla");
  ok(veil.mesh.visible === false, "el velo está visible en reposo");
  veil.set(0.4, 0.3, 0.2, 1, 1.6, 2);
  ok(veil.mesh.visible && material.uniforms.veilCover.value === 0.4 && material.uniforms.veilDir.value === 1, "set no lo muestra");
  veil.set(0, 0, 0, -1, 1.6);
  ok(veil.mesh.visible === false, "con cover 0 queda visible");
  veil.dispose();
  sky.dispose();
  return "hash, noise y cloudShape son subcadenas del cielo; 6 uniformes compartidos";
});

check("stage.compiles", () => {
  const compile = (id) => ({ kind: "compile", id });
  const upload = (bytes) => ({ kind: "upload", recipe: "estudio", level: 0, part: 0, array: new Int16Array(bytes / 2), bytes });
  const queue = () => [compile("a"), upload(100), compile("b"), compile("c"), upload(100), compile("d")];
  const names = (tasks) => tasks.map((t) => (t.kind === "compile" ? t.id : "up")).join();
  ok(names(scene.takeStage(queue(), Infinity)) === "a,up,b,c,up,d", "sin tope cambió");
  ok(names(scene.takeStage(queue(), Infinity, () => false, 2)) === "a,up,b", `tope 2: ${names(scene.takeStage(queue(), Infinity, () => false, 2))}`);
  ok(scene.takeStage(queue(), Infinity, () => false, 0).length === 0, "tope 0 tomó tareas");
  const rest = queue();
  scene.takeStage(rest, Infinity, () => false, 1);
  ok(names(rest) === "up,b,c,up,d" || names(rest) === "b,c,up,d", `la cola quedó ${names(rest)}`);
});

/** The placement loop of `setWorld` as it was before N7 (parents first, `createIsland`, a bridge from each anchor), the reference of the layouts prepared ahead. */
function placementLoop(world, recipeOf) {
  const desired = [world.main, ...scene.hubModels(world.main, world.islands), ...world.islands];
  const ids = new Set(desired.map((agent) => agent.agentId));
  const islands = new Map(), remaining = [...desired];
  while (remaining.length) {
    const index = remaining.findIndex((agent) => !agent.parentId || islands.has(agent.parentId) || !ids.has(agent.parentId));
    const [agent] = remaining.splice(Math.max(0, index), 1);
    islands.set(agent.agentId, scene.createIsland(islands, agent, recipeOf(agent), 0));
  }
  const routes = new Map();
  for (const island of islands.values()) {
    const parent = islands.get(island.anchor ?? "");
    if (parent) routes.set(JSON.stringify([parent.model.agentId, island.model.agentId].sort()), scene.makeRoute(parent, island));
  }
  return { islands, routes };
}
const worldOf = (spec, id = "n7") => ({ sessionId: id, title: "", elapsedText: "", stage: null, main: mainModel,
  islands: spec.map(([agent, parent, team], i) => model(agent, parent, team, i + 1)), archived: 0, activeAgentId: null });

check("preload.same-layout", () => {
  const nested = roleRecipes.map((_, i) => [`hijo-${i}`, "main", "general"]);
  roleRecipes.slice(0, 4).forEach((_, i) => nested.push([`nieto-${i}`, `hijo-${i}`, "general"]));
  const cases = [...Object.entries(FIXTURES), ["nested", nested], ...SEEDS.map((seed) => [`semilla ${seed}`, randomSpec(seed)])];
  let islandsTotal = 0, steps = 0;
  for (const [name, spec] of cases) {
    const world = worldOf(spec);
    const indexOf = new Map(spec.map(([id], i) => [id, i]));
    const recipeOf = (agent) => byId.get(agent.agentId === "main" ? "observatorio" : scene.isHub(agent.agentId) ? "plaza"
      : roleRecipes[indexOf.get(agent.agentId) % roleRecipes.length]);
    const reference = placementLoop(world, recipeOf);
    const whole = scene.layoutSession(world, recipeOf, 0);
    const job = scene.layoutJob(world, recipeOf, 0);
    let slices = 1;
    while (!job.step(0.2)) slices++;
    steps += slices;
    for (const [label, got] of [["layoutSession", whole], ["layoutJob de 0,2 ms", job.result()]]) {
      ok(JSON.stringify([...got.islands.keys()]) === JSON.stringify([...reference.islands.keys()]), `${name}: orden de islas de ${label}`);
      for (const [id, island] of reference.islands) {
        const mine = got.islands.get(id);
        ok(mine.center.x === island.center.x && mine.center.y === island.center.y && mine.center.z === island.center.z, `${name}: centro de ${id} (${label})`);
        ok(mine.anchor === island.anchor && mine.hub === island.hub && mine.recipe === island.recipe && mine.born === island.born, `${name}: ancla o receta de ${id} (${label})`);
      }
      ok(JSON.stringify([...got.routes.keys()]) === JSON.stringify([...reference.routes.keys()]), `${name}: puentes de ${label}`);
      for (const [key, route] of reference.routes) {
        const mine = got.routes.get(key);
        ok(mine.from === route.from && mine.to === route.to && mine.points.length === route.points.length
          && mine.points.every((p, i) => p.x === route.points[i].x && p.y === route.points[i].y && p.z === route.points[i].z), `${name}: puente ${key} (${label})`);
      }
    }
    // with the blocks of the islands at hand a bridge goes from edge to edge; without them it would go from middle to middle
    for (const { from, to, points } of reference.routes.values()) for (const [end, id] of [[points[0], from], [points.at(-1), to]]) {
      const { center, recipe } = reference.islands.get(id), away = Math.hypot(end.x - center.x, end.z - center.z);
      ok(away > Math.min(recipe.halfX, recipe.halfZ) / 2, `${name}: el puente ${from}→${to} toca ${id} a ${away.toFixed(1)} de su centro`);
    }
    islandsTotal += reference.islands.size;
    ok(whole.sig === scene.worldSignature(world) && whole.sessionId === "n7", `${name}: firma o sesión`);
  }
  // the signature ignores texts and marks' texts, and moves with ids, parents, teams and recipes
  const base = worldOf(FIXTURES.b), sig = scene.worldSignature(base);
  const texts = { ...base, title: "otro", main: { ...base.main, statusText: "x" }, islands: base.islands.map((i) => ({ ...i, timeText: "9 min", tokensText: "1k", statusText: "y", name: "z" })) };
  ok(scene.worldSignature(texts) === sig, "la firma cambia con los textos");
  const edit = (change) => scene.worldSignature({ ...base, islands: base.islands.map((agent, i) => (i === 1 ? { ...agent, ...change } : agent)) });
  for (const change of [{ agentId: "otro" }, { parentId: "architect" }, { team: "game" }, { roleKey: "software-engineer" }]) {
    ok(edit(change) !== sig, `la firma ignora ${Object.keys(change)}`);
  }
  ok(scene.worldSignature({ ...base, islands: base.islands.slice(1) }) !== sig, "la firma ignora una isla que falta");
  return `${cases.length} sesiones (${islandsTotal} islas), ${steps} tramos de 0,2 ms; centros, anclas y puentes idénticos`;
});

finish();
