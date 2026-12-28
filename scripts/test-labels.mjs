#!/usr/bin/env node
// ADR 0044: where the signs and the tags go (ui/src/scene/voxel-labels.ts). Pure, no browser: bundles it with the esbuild
// that Vite brings, with the baked recipes for the real outlines and invented screens for the rest. What the signs cover
// is measured here again, with areas worked out by sampling, and not with the functions under test.
// Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-labels.mjs
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeGrid } from "../ui/src/scene/baked/grid.mjs";
import { worlds } from "./scene-kit.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = false;
const check = (name, fn) => {
  try {
    const note = fn();
    console.log(`CHECK ${name} ok${note ? ` (${note})` : ""}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const ok = (c, msg) => { if (!c) throw new Error(msg); };

const esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
const src = (file) => JSON.stringify(join(root, "ui/src/scene", file));
const dir = mkdtempSync(join(tmpdir(), "test-labels-"));
const entry = join(dir, "entry.ts"), out = join(dir, "labels.mjs");
writeFileSync(entry, [
  `export * from ${src("voxel-labels.ts")};`,
  `export { shownFigures } from ${src("voxel-signs.ts")};`,
  `export { buildRoleBatch } from ${src("voxel-mesh-batch.ts")};`,
  `export { voxelKinds } from ${src("voxel-materials.ts")};`,
  `export { FIELD_OF_VIEW, hitIsland } from ${src("voxel-camera.ts")};`,
  `export { recipeIds } from ${src("voxel-recipes.ts")};`,
  `export { GAP, clearance, createIsland, gapOf, hubId, hubModels, isHub, makeRoute } from ${src("voxel-layout.ts")};`,
  `export { Matrix4, PerspectiveCamera, Ray, Vector3 } from "three";`,
].join("\n"));
await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
  nodePaths: [join(root, "ui", "node_modules")], define: { "import.meta.env.DEV": "false" } });
const L = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const RANK = { mark: 0, short: 1, full: 2 };
const { SIGN_DONE, SIGN_IDLE, SIGN_WORK, SIGN_KEEP } = L;

// ---- an invented screen ----
/** An island as an octagon a bit taller than wide. */
const octagon = (x, y, r) => Array.from({ length: 8 }, (_, k) => ({ x: x + r * Math.cos((k + 0.5) * Math.PI / 4), y: y + 1.15 * r * Math.sin((k + 0.5) * Math.PI / 4) }));
const island = (id, x, y, r, depth = 100) => { const hull = octagon(x, y, r); return { id, hull, parts: () => [hull], depth }; };
const SIZES = { full: { width: 171, height: 58 }, short: { width: 110, height: 26 } };
const sign = (id, group, x, sizes = SIZES) => ({ id, group, x, sizes });
const none = () => ({ signs: new Map(), hidden: new Set() });
const screen = (o) => ({ width: 900, height: 600, panels: [], previous: none(), mode: "settle", ...o });

const inside = (hull, x, y) => {
  let last = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length], s = Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
    if (s !== 0 && last !== 0 && s !== last) return false;
    if (s !== 0) last = s;
  }
  return true;
};
/** Part of the outline on screen under a box, by counting points. */
function covered(hull, box, width, height, step = 2) {
  let all = 0, under = 0;
  const xs = hull.map((p) => p.x), ys = hull.map((p) => p.y);
  if (Math.min(...xs) > box.right || Math.max(...xs) < box.left || Math.min(...ys) > box.bottom || Math.max(...ys) < box.top) return 0;
  for (let x = Math.max(0, Math.min(...xs)) + step / 2; x < Math.min(width, Math.max(...xs)); x += step) {
    for (let y = Math.max(0, Math.min(...ys)) + step / 2; y < Math.min(height, Math.max(...ys)); y += step) {
      if (!inside(hull, x, y)) continue;
      all++;
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) under++;
    }
  }
  return all ? under / all : 0;
}
const hits = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
/** What AC24 asks of a screen; throws with the first thing wrong. */
function clean(input, result, where = "") {
  const placed = [...result.signs];
  placed.forEach(([id, { box }], i) => {
    ok(box.left >= 0 && box.top >= 0 && box.right <= input.width && box.bottom <= input.height, `${where} ${id} fuera de la pantalla`);
    for (const [other, p] of placed.slice(i + 1)) ok(!hits(box, p.box), `${where} ${id} pisa a ${other}`);
    for (const panel of input.panels) ok(!hits(box, panel), `${where} ${id} pisa un panel`);
    for (const shape of input.islands) {
      const part = covered(shape.hull, box, input.width, input.height);
      ok(part <= (shape.id === id ? 0.102 : 0.022), `${where} el cartel de ${id} cubre ${(part * 100).toFixed(1)} % de ${shape.id}`);
    }
  });
}

// ---- outlines ----
const batch = L.buildRoleBatch(L.voxelKinds, (id) => decodeGrid(readFileSync(join(root, `ui/src/scene/baked/roles/${id}.rle`))));
const recipes = new Map(batch.recipes.map((r) => [r.id, r]));
const outlines = new Map(batch.recipes.map((r) => [r.id, L.outlineOf(r.blocks)]));
function camera(azimuth, distance, width, height, target = [0, 0, 0], elevation = 0.55) {
  const c = new L.PerspectiveCamera(L.FIELD_OF_VIEW, width / height, 0.5, 2400);
  c.position.set(target[0] + Math.sin(azimuth) * Math.cos(elevation) * distance, target[1] + Math.sin(elevation) * distance, target[2] + Math.cos(azimuth) * Math.cos(elevation) * distance);
  c.lookAt(...target);
  c.updateMatrixWorld();
  return { m: new L.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse).elements, position: c.position };
}

check("labels.outline", () => {
  let worst = 1, most = 0;
  for (const [id, recipe] of recipes) {
    const corners = [];
    for (let i = 0; i < recipe.blocks.length; i += 4) {
      const [x, y, z, size] = recipe.blocks.subarray(i, i + 4), h = size / 2;
      for (const dx of [-h, h]) for (const dy of [-h, h]) for (const dz of [-h, h]) corners.push(x + dx, y + dy, z + dz);
    }
    most = Math.max(most, outlines.get(id).points.length / 3);
    for (let k = 0; k < 8; k++) {
      const { m } = camera(k * Math.PI / 4, 180, 900, 600);
      const zero = { x: 0, y: 0, z: 0 };
      const real = L.areaOf(L.convexHull(L.projectPoints(Float64Array.from(corners), zero, m, 900, 600)));
      const few = L.areaOf(L.convexHull(L.projectPoints(outlines.get(id).points, zero, m, 900, 600)));
      ok(few <= real * 1.0001, `${id}: el contorno se sale de los bloques`);
      worst = Math.min(worst, few / real);
    }
  }
  ok(worst >= 0.98, `el peor contorno tiene ${(worst * 100).toFixed(1)} % del área real`);
  return `9 recetas, 8 lados: ≥ ${(worst * 100).toFixed(1)} % del contorno real con hasta ${most} puntos`;
});

// ---- signs ----
const PANELS_900 = [{ left: 16, top: 430, right: 214, bottom: 584 }, { left: 811, top: 488, right: 884, bottom: 584 }, { left: 16, top: 291, right: 224, bottom: 336 }, { left: 262, top: 502, right: 638, bottom: 583 }];

/** `n` islands at random with Main in the middle; each one with a group. */
function crowd(seed, n, width = 900, height = 600, panels = PANELS_900) {
  const r = random(seed);
  const islands = [island("main", width / 2, height * 0.42, 120, 100)];
  const signs = [sign("main", SIGN_KEEP, width / 2, { full: { width: 187, height: 60 }, short: { width: 150, height: 28 } })];
  for (let i = 0; i < n; i++) {
    const x = r() * width, y = 60 + r() * (height - 120), id = `i${i}`;
    islands.push(island(id, x, y, 34 + r() * 30, 60 + r() * 100));
    signs.push(sign(id, i === 0 ? SIGN_KEEP : [SIGN_DONE, SIGN_IDLE, SIGN_WORK][Math.floor(r() * 3)], x));
  }
  const view = { left: 0, top: 0, right: width, bottom: height };
  return { input: screen({ width, height, panels, islands, signs: signs.sort((a, b) => b.group - a.group) }), view };
}

check("labels.clean", () => {
  let signs = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const { input } = crowd(seed, 3 + seed % 10);
    const result = L.placeSigns(input);
    clean(input, result, `semilla ${seed}:`);
    signs += result.signs.size;
  }
  return `150 pantallas, ${signs} carteles`;
});

/** AC24, the case of Alejo as measured on screen at 900×600: two islands of one hub, 100 px each and 171 px of sign. */
check("labels.lanzados", () => {
  const islands = [island("main", 380, 300, 125, 100), island("hub", 638, 305, 40, 105), island("codex-1", 665, 262, 48, 120), island("codex-2", 758, 315, 52, 90)];
  const signs = [sign("main", SIGN_KEEP, 374), sign("codex-1", SIGN_WORK, 665), sign("codex-2", SIGN_WORK, 758)];
  const input = screen({ islands, signs, panels: PANELS_900 });
  const result = L.placeSigns(input);
  clean(input, result);
  for (const s of signs) ok(RANK[result.signs.get(s.id)?.level] >= RANK.short, `${s.id}: ${result.signs.get(s.id)?.level ?? "oculto"}`);
  return [...result.signs].map(([id, p]) => `${id} ${p.level}`).join(", ");
});

// ---- AC25: who gives way ----
check("labels.cede", () => {
  const seen = { full: 0, short: 0, mark: 0, hidden: 0 };
  let compared = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const { input } = crowd(1000 + seed, 11);
    const result = L.placeSigns(input);
    const levelOf = (id) => RANK[result.signs.get(id)?.level] ?? -1;
    for (const s of input.signs) seen[result.signs.get(s.id)?.level ?? "hidden"]++;
    const alone = new Map(input.signs.map((s) => [s.id, RANK[L.placeSigns({ ...input, signs: [s] }).signs.get(s.id)?.level] ?? -1]));
    const box = (id) => L.boundsOf(input.islands.find((i) => i.id === id).hull);
    for (const strong of input.signs) {
      const has = levelOf(strong.id);
      if (strong.group === SIGN_KEEP) ok(has !== RANK.mark, `semilla ${seed}: ${strong.id}, que no baja de corto, quedó en marca`);
      if (has >= alone.get(strong.id)) continue; // it lacks nothing that another one took
      for (const weak of input.signs) {
        if (weak.group >= strong.group) continue;
        const a = box(strong.id), b = box(weak.id);
        // they want the same room when a whole sign of each one could meet beside their islands
        if (a.left - 195 > b.right || b.left - 195 > a.right || a.top - 82 > b.bottom || b.top - 82 > a.bottom) continue;
        compared++;
        ok(levelOf(weak.id) <= has, `semilla ${seed}: ${weak.id} (grupo ${weak.group}) dice más que ${strong.id} (grupo ${strong.group})`);
      }
    }
  }
  ok(seen.full && seen.short && seen.mark, `no se vieron todos los niveles: ${JSON.stringify(seen)}`);
  ok(compared > 20, `solo ${compared} comparaciones`);
  return `150 pantallas de 12 islas: ${seen.full} completos, ${seen.short} cortos, ${seen.mark} marcas, ${seen.hidden} sin lugar; ${compared} pares que compiten`;
});

check("labels.steps", () => {
  // The same screen with less and less room: every sign goes full -> short -> mark -> hidden and never back.
  const ids = ["trabaja", "espera", "termino"], groups = [SIGN_WORK, SIGN_IDLE, SIGN_DONE];
  const steps = [];
  let before = [2, 2, 2];
  for (let width = 700; width >= 170; width -= 10) {
    const islands = ids.map((id, i) => island(id, width / 2, 130 + i * 62, 30, 100 + i));
    const result = L.placeSigns(screen({ width, height: 330, islands, signs: ids.map((id, i) => sign(id, groups[i], width / 2)) }));
    const levels = ids.map((id) => RANK[result.signs.get(id)?.level] ?? -1);
    ok(levels[0] >= levels[1] && levels[1] >= levels[2], `ancho ${width}: trabaja ${levels[0]}, espera ${levels[1]}, terminó ${levels[2]}`);
    if (levels.join() !== before.join()) steps.push(`${width}:${levels.join("")}`);
    before = levels;
  }
  ok(before[2] < 2, "nunca cedió");
  return steps.join(" ");
});

/** The dialog of the permission opens at the foot of the screen, over the island that asks. */
const DIALOG = PANELS_900[3];
check("labels.asks", () => {
  const box = (result) => result.signs.get("pide")?.box;
  const level = (result, id = "pide") => RANK[result.signs.get(id)?.level] ?? -1;
  let over = 0, whole = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const { input } = crowd(3000 + seed, 4 + seed % 27), r = random(seed);
    // from all of it under the dialog to a corner of it on screen
    const under = seed % 3 ? island("pide", 300 + r() * 300, 542, 34, 80) : island("pide", 300 + r() * 300, 600 + 40, 44, 80);
    const long = { full: { width: 260, height: 74 }, short: { width: 195, height: 28 } };
    // one in five has islands all over the screen: no place respects them
    const wall = seed % 5 ? [] : Array.from({ length: 70 }, (_, i) => island(`w${i}`, (i % 10) * 100, Math.floor(i / 10) * 100, 62, 200));
    const ask = (asks) => ({ ...input, islands: [...input.islands, ...wall, under], signs: [{ ...sign("pide", asks ? SIGN_KEEP : SIGN_WORK, 450, long), asks }, ...input.signs] });
    ok(level(L.placeSigns(ask(false))) < 0, `semilla ${seed}: sin pedir nada tiene cartel bajo el diálogo`);
    const wants = ask(true), result = L.placeSigns(wants);
    ok(level(result) >= RANK.short, `semilla ${seed}: quien pide quedó ${result.signs.get("pide")?.level ?? "oculto"}`);
    ok(!wants.panels.some((panel) => hits(box(result), panel)), `semilla ${seed}: tapa un panel`);
    ok([...result.signs].every(([id, p]) => id === "pide" || !hits(p.box, box(result))), `semilla ${seed}: pisa otro cartel`);
    if (level(result) === RANK.full) whole++;
    if (wants.islands.some((i) => covered(i.hull, box(result), 900, 600) > (i.id === "pide" ? 0.102 : 0.022))) over++;
    // the rest of the signs keep to their own rules
    if (!wall.length) clean(wants, { signs: new Map([...result.signs].filter(([id]) => id !== "pide")) }, `semilla ${seed}:`);
    // with the float of the islands it stays where it is
    let previous = result;
    for (const lift of [1, -1, 1, 0]) {
      const next = L.placeSigns({ ...wants, mode: "still", previous, islands: wants.islands.map((i) => { const hull = i.hull.map((p) => ({ x: p.x, y: p.y + lift })); return { ...i, hull, parts: () => [hull] }; }) });
      ok(next.signs.get("pide")?.slot === previous.signs.get("pide").slot && Math.abs(box(next).left - box(previous).left) <= 3 && Math.abs(box(next).top - box(previous).top) <= 3,
        `semilla ${seed}: el cartel salta con la flotación`);
      previous = next;
    }
  }
  ok(over === 30, `${over} pantallas con el cartel sobre una isla, y son 30 las que no dejan otro lugar`);
  // the dialog opens over an island that had its sign, with nothing else moving
  const islands = [island("pide", 450, 542, 34)], signs = [{ ...sign("pide", SIGN_KEEP, 450), asks: true }];
  const before = L.placeSigns(screen({ islands, signs }));
  const opened = L.placeSigns(screen({ islands, signs, panels: [DIALOG], mode: "still", previous: before }));
  ok(level(opened) >= RANK.short && !hits(box(opened), DIALOG), "al abrirse el diálogo se quedó sin cartel");
  // a panel over everything leaves no room; when it closes, the sign is back without waiting for the camera
  const none = L.placeSigns(screen({ islands, signs, panels: [{ left: 0, top: 0, right: 900, bottom: 600 }], mode: "still", previous: opened }));
  ok(level(none) < 0, "entró donde no había lugar");
  ok(level(L.placeSigns(screen({ islands, signs, mode: "still", previous: none }))) >= RANK.short, "no volvió al cerrarse el panel");
  // out of the window: none, as anyone else
  ok(level(L.placeSigns(screen({ islands: [island("pide", 450, 700, 34)], signs }))) < 0, "tiene cartel fuera de la ventana");
  return `150 pantallas con la isla bajo el diálogo: ${whole} completos, ${150 - whole} cortos, ${over} sobre una isla por falta de lugar`;
});

// ---- AC26: signs that hold still ----
const RING = ["taller", "estudio", "banco", "radar", "archivo", "puesto", "refugio", "taller", "estudio", "banco", "radar"];
/** Main and eleven islands with the plazas of their teams, where the app puts them (the DEV fixture `lod`), all in the frame at 640. */
const APP = (() => {
  const { buildFixture, FIXTURES } = worlds(L, recipes);
  const places = [...buildFixture(FIXTURES.d, (_, i) => RING[i]).values()].map(({ model, recipe, center: { x, z } }) => ({ id: model.agentId, recipe: recipe.id, x, z }));
  const middle = (axis) => (Math.min(...places.map((p) => p[axis])) + Math.max(...places.map((p) => p[axis]))) / 2;
  return { places, distance: 640, target: [middle("x"), 5, middle("z")] };
})();
/** From where the whole world is seen to up close, by the wheel: the closer, the more an island covers and the sooner it leaves. */
const DISTANCES = [640, 485, 330].map((distance) => ({ ...APP, distance }));
/** The same eleven in two tight rings around Main, closer than the app ever puts them (24 blocks of gap): only to time a crowd. */
const CROWD = { distance: 330, target: [0, 5, 0], places: [{ id: "main", recipe: "observatorio", x: 0, z: 0 }, ...RING.map((recipe, i) => {
  const a = i * 2 * Math.PI / RING.length, d = i % 2 ? 120 : 95;
  return { id: `i${i}`, recipe, x: Math.cos(a) * d, z: Math.sin(a) * d };
})] };
/** One of those worlds, from one side of the camera. */
function archipelago(azimuth, lift = 0, { places, distance, target } = APP, width = 900, height = 600) {
  const { m, position } = camera(azimuth, distance, width, height, target);
  const shape = (id, recipe, x, z, up) => {
    const at = { x, y: up, z }, outline = outlines.get(recipe);
    return { id, depth: Math.hypot(position.x - x, position.y, position.z - z), hull: L.convexHull(L.projectPoints(outline.points, at, m, width, height)),
      parts: () => outline.parts.map((p) => L.convexHull(L.projectPoints(p, at, m, width, height))) };
  };
  const islands = places.map(({ id, recipe, x, z }, i) => shape(id, recipe, x, z, lift * (i === 0 ? 1 : (i - 1) % 3 - 1)));
  const signs = islands.filter(({ id }) => !L.isHub(id)).map((s, i) => { const b = L.boundsOf(s.hull); return sign(s.id, i === 0 ? SIGN_KEEP : i % 3, (b.left + b.right) / 2); }).sort((a, b) => b.group - a.group);
  return screen({ width, height, islands, signs, panels: PANELS_900 });
}
const slots = (result) => JSON.stringify([...result.signs].map(([id, p]) => [id, p.level, p.slot, p.dx, p.dy]).sort());

check("labels.float", () => {
  // the islands float ±0.3 blocks for 20 s: no sign changes its side or what it says
  const notes = [];
  for (const world of DISTANCES) {
    let previous = L.placeSigns(archipelago(0.6, 0, world)), first = slots(previous), moved = 0;
    for (let k = 0; k < 240; k++) {
      const input = { ...archipelago(0.6, 0.3 * Math.sin(k / 12), world), previous, mode: "still" };
      previous = L.placeSigns(input);
      clean(input, previous, `a ${world.distance}, paso ${k}:`);
      ok(slots(previous) === first, `a ${world.distance}, en el paso ${k} un cartel cambió de lugar`);
      // the camera stopped or a text changed in between: neither does it move for that
      if (k % 40 === 39) moved += slots(L.placeSigns({ ...input, previous, mode: "settle" })) === first ? 0 : 1;
    }
    ok(moved === 0, `a ${world.distance}, al asentarse, ${moved} de 6 veces cambió algo`);
    ok(previous.signs.size >= 4, `a ${world.distance}, solo ${previous.signs.size} carteles`);
    notes.push(`${previous.signs.size} a ${world.distance}`);
  }
  return `240 pasos, carteles quietos: ${notes.join(", ")}`;
});

check("labels.turn", () => {
  const notes = [];
  for (const world of DISTANCES) {
    const at = (deg) => `a ${world.distance}, ${deg}°:`;
    let previous = L.placeSigns(archipelago(0, 0, world)), changes = 0, shown = 0;
    for (let deg = 1; deg <= 360; deg++) {
      const input = { ...archipelago(deg * Math.PI / 180, 0, world), previous, mode: "moving" };
      const result = L.placeSigns(input);
      clean(input, result, at(deg));
      const boxes = [...result.signs];
      for (const s of input.signs) {
        const now = result.signs.get(s.id), was = previous.signs.get(s.id);
        const share = L.shareInSight(s.id, input.islands, input.panels, { left: 0, top: 0, right: 900, bottom: 600 });
        if (share >= 0.3) { shown++; ok(now, `${at(deg)} ${s.id} tiene ${(share * 100).toFixed(0)} % a la vista y no tiene cartel ni marca`); }
        if (!now || !was || (now.slot === was.slot && now.slot >= 0)) continue;
        changes++;
        // alone, a sign keeps the place that serves: if it does, somebody else has to be there now
        const alone = L.placeSigns({ ...input, signs: [s], previous: { signs: new Map([[s.id, was]]), hidden: new Set() } }).signs.get(s.id);
        ok(!alone || alone.slot !== was.slot || boxes.some(([id, p]) => id !== s.id && p.box.left < alone.box.right + 8 && p.box.right + 8 > alone.box.left && p.box.top < alone.box.bottom + 8 && p.box.bottom + 8 > alone.box.top),
          `${at(deg)} ${s.id} cambió de lugar y el suyo servía`);
      }
      previous = result;
    }
    ok(changes >= 50 && shown >= 1000, `a ${world.distance}, solo ${changes} cambios de lugar y ${shown} veces una isla a la vista: la prueba no prueba nada`);
    notes.push(`a ${world.distance}, ${changes} cambios de lugar con motivo y ${shown} veces una isla a la vista con cartel o marca`);
  }
  return `360°: ${notes.join("; ")}`;
});

check("labels.settle", () => {
  // coming from a turn, the signs that lost words take them back once the camera stops
  const notes = [], sum = (r) => [...r.signs.values()].reduce((n, p) => n + RANK[p.level] + 1, 0);
  for (const world of DISTANCES) {
    const at = `a ${world.distance}:`;
    let previous = L.placeSigns(archipelago(0, 0, world)), changes = 0;
    for (let deg = 3; deg <= 120; deg += 3) {
      const next = L.placeSigns({ ...archipelago(deg * Math.PI / 180, 0, world), previous, mode: "moving" });
      for (const [id, { slot, level }] of next.signs) if (previous.signs.get(id)?.slot !== slot || previous.signs.get(id)?.level !== level) changes++;
      previous = next;
    }
    ok(changes >= 20, `${at} solo ${changes} cambios en el giro, la prueba no prueba nada`);
    const end = archipelago(120 * Math.PI / 180, 0, world);
    const settled = L.placeSigns({ ...end, previous, mode: "settle" }), fresh = L.placeSigns(end);
    clean(end, settled, at);
    // a sign only loses words to a stronger one that wins some
    const change = (s) => (RANK[settled.signs.get(s.id)?.level] ?? -1) - (RANK[previous.signs.get(s.id)?.level] ?? -1);
    for (const s of end.signs) ok(change(s) >= 0 || end.signs.some((o) => o.group >= s.group && change(o) > 0), `${at} ${s.id} dice menos al parar y nadie gana`);
    ok(sum(settled) >= sum(fresh) - 2, `${at} parados dicen ${sum(settled)}, recién abiertos ${sum(fresh)}`);
    notes.push(`${at} ${changes} cambios, girando ${sum(previous)}, parados ${sum(settled)}, recién abiertos ${sum(fresh)}`);
  }
  return notes.join("; ");
});

check("labels.line", () => {
  const input = screen({ islands: [island("a", 450, 300, 50)], signs: [sign("a", SIGN_WORK, 450)] });
  ok(L.placeSigns(input).signs.get("a").line === null, "línea con el cartel pegado");
  // every place close to it is taken by panels
  const around = [{ left: 350, top: 170, right: 550, bottom: 236 }, { left: 350, top: 364, right: 550, bottom: 430 }, { left: 350, top: 170, right: 396, bottom: 430 }, { left: 504, top: 170, right: 550, bottom: 430 }];
  const far = L.placeSigns({ ...input, panels: around }).signs.get("a");
  ok(far?.line, "sin línea a más de 24 px");
  const { x1, y1, x2, y2 } = far.line;
  ok(Math.hypot(x2 - x1, y2 - y1) > L.LINE_FROM && inside(octagon(450, 300, 51), x2, y2), "la línea no llega a la isla");
});

check("labels.open", () => {
  const panels = [{ left: 0, top: 0, right: 200, bottom: 100 }];
  for (const from of [{ left: 205, top: 104, right: 227, bottom: 126 }, { left: 870, top: 560, right: 892, bottom: 582 }, { left: 440, top: 300, right: 462, bottom: 322 }]) {
    const box = L.expandBox(from, SIZES.full, panels, [], { width: 900, height: 600 });
    ok(box && box.left <= from.left && box.right >= from.right && box.top <= from.top && box.bottom >= from.bottom, `el puntero queda afuera: ${JSON.stringify(box)}`);
    ok(!hits(box, panels[0]) && box.right <= 900 && box.bottom <= 600, "pisa un panel o se sale");
  }
});

// ---- tags ----
const TAG = { width: 150, height: 36 };
const people = (n, width = 900) => Array.from({ length: n }, (_, i) => {
  const x = width / 2 - 130 + (i % 6) * 52, y = 210 + Math.floor(i / 6) * 60;
  return { id: `p${i}`, size: TAG, group: 2, person: { left: x, top: y, right: x + 18, bottom: y + 36 } };
});
check("labels.tags", () => {
  const own = island("own", 450, 300, 180), other = island("other", 130, 120, 70);
  const blocked = [{ left: 380, top: 40, right: 560, bottom: 100 }, ...PANELS_900], all = people(12), bodies = all.map((t) => t.person);
  const grouped = (list, group) => list.map((t) => ({ ...t, group: group(t.id) }));
  const input = { width: 900, height: 600, blocked, own, others: [other], bodies, max: L.tagsMax(900, 600), tags: grouped(all, (id) => (id === "p7" ? 1 : 2)), previous: new Map() };
  ok(L.tagsMax(900, 600) === 3 && L.tagsMax(1280, 800) <= 6 && L.tagsMax(1920, 1080) <= 8, "demasiadas etiquetas para la pantalla");
  const clean = (placed, why) => [...placed].forEach(([id, { box }], i, boxes) => {
    for (const [b, p] of boxes.slice(i + 1)) ok(!hits(box, p.box), `${why}: ${id} pisa a ${b}`);
    for (const b of blocked) ok(!hits(box, b), `${why}: ${id} pisa un cartel o un panel`);
    ok(!bodies.some((b) => hits(box, b)), `${why}: ${id} tapa a una persona`);
    ok(box.left >= 0 && box.right <= 900 && box.top >= 0 && box.bottom <= 600, `${why}: ${id} se sale`);
  });
  const placed = L.placeTags(input);
  clean(placed, "12 personas");
  ok(placed.size >= 2 && placed.size <= 3 && placed.has("p7"), `${[...placed.keys()]} con lugar`);
  for (const [id, { box }] of placed) ok(covered(other.hull, box, 900, 600) <= 0.025, `${id} cubre otra isla`);
  ok([...placed.values()].reduce((n, { box }) => n + covered(own.hull, box, 900, 600), 0) <= 0.2, "entre todas tapan la isla");
  // whoever is under the pointer has its tag, wherever it stands, and still covers nobody
  for (const { id } of all) {
    const asked = L.placeTags({ ...input, tags: grouped(all, (one) => (one === id ? 0 : 2)), previous: placed });
    ok(asked.has(id), `${id}, bajo el puntero, no tiene etiqueta`);
    clean(asked, `con ${id} pedida`);
    for (const [other, p] of placed) if (other !== id) ok(JSON.stringify(asked.get(other)?.box) === JSON.stringify(p.box), `al señalar a ${id} se corrió la etiqueta de ${other}`);
  }
  // even with the island full of persons
  const packed = Array.from({ length: 200 }, (_, i) => ({ id: `q${i}`, size: TAG, person: { left: 280 + (i % 20) * 18, top: 130 + Math.floor(i / 20) * 34, right: 298 + (i % 20) * 18, bottom: 160 + Math.floor(i / 20) * 34 }, group: 2 }));
  const full = L.placeTags({ ...input, bodies: packed.map((t) => t.person), tags: packed.map((t) => (t.id === "q95" ? { ...t, group: 0 } : t)) });
  ok(full.has("q95") && !packed.some((t) => hits(full.get("q95").box, t.person)), "con 200 personas, la pedida no se ve o tapa a alguien");
  // a new one does not move the others, and one that asks for something goes before
  const more = L.placeTags({ ...input, max: 4, tags: [{ ...people(13)[12], id: "nueva", group: 2 }, ...input.tags], previous: placed });
  for (const [id, p] of placed) ok(more.get(id)?.slot === p.slot, `${id} se corrió`);
  const urgent = all.find((t) => !placed.has(t.id)).id;
  ok(L.placeTags({ ...input, tags: grouped(all, (id) => (id === urgent ? 1 : 2)), previous: placed }).has(urgent), "la que pide algo no pasa antes que las que trabajan");
  // a person walking over its own ground leaves the tags where they are
  const walked = (dx) => L.placeTags({ ...input, tags: input.tags.map((t) => ({ ...t, now: { ...t.person, left: t.person.left + dx, right: t.person.right + dx } })), previous: placed });
  for (const dx of [-6, 0, 6]) for (const [id, p] of walked(dx)) ok(JSON.stringify(p.box) === JSON.stringify(placed.get(id)?.box), `${id} se movió con un paso`);
  return `${placed.size} de 12 a 900x600; la pedida, siempre`;
});

// ADR 0041: with more persons than figures, nobody that asks or works stays behind «y N más».
check("labels.figures", () => {
  const people = Array.from({ length: 60 }, (_, i) => (i === 40 ? "ask" : i >= 50 ? "work" : i % 9 === 0 ? "idle" : "done")), shown = L.shownFigures(people);
  ok(shown.length === 24 && shown.filter((s) => s === "work").length === 10 && shown.filter((s) => s === "ask").length === 1, shown.join());
  ok(shown.join() === [...people.slice(0, 13), "ask", ...people.slice(50)].join(), `en otro orden: ${shown}`);
  const few = ["done", "ask", "idle", "work"];
  ok(L.shownFigures(few).join() === few.join(), "con pocas, cambia el orden");
  ok(L.shownFigures(Array(30).fill("ask")).length === 24, "más de 24 que piden");
});

// ---- cost ----
/** What placing the signs did before this change (c0f4e60): a ray to each island against the blocks of the others, then the boxes. */
function placeBefore(islands, view, eye) {
  const boxes = [];
  for (const own of islands) {
    const anchor = new L.Vector3(own.center.x, own.recipe.top + 1.15, own.center.z);
    const p = anchor.clone().applyMatrix4(view);
    if (Math.abs(p.x) > 0.96 || Math.abs(p.y) > 0.95) continue;
    const direction = anchor.sub(eye), distance = direction.length(), ray = new L.Ray(eye, direction.normalize());
    if (islands.some((other) => other !== own && L.hitIsland(ray, other, distance, other.recipe.top) < distance)) continue;
    const x = (p.x + 1) * 450, y = (1 - p.y) * 300, { width: w, height: h } = SIZES.full, stagger = Math.max(32, Math.round(w * 0.42));
    for (const [dx, dy] of [[0, -h - 6], [stagger, -h - 6], [-stagger, -h - 6], [0, 6], [stagger, 6], [-stagger, 6], [0, -2 * h - 14], [0, h + 14]]) {
      const left = Math.round(Math.min(894 - w, Math.max(6, x - w / 2 + dx))), top = Math.round(Math.min(594 - h, Math.max(6, y + dy)));
      const box = { left: left - 3, top: top - 3, right: left + w + 3, bottom: top + h + 3 };
      if ([...boxes, ...PANELS_900].some((b) => hits(box, b))) continue;
      boxes.push(box);
      break;
    }
  }
}
check("labels.cost", () => {
  const tags = people(12);
  const time = (mode, step, before) => {
    let previous = L.placeSigns(archipelago(0, 0, CROWD)), tagged = new Map();
    const all = [];
    for (let k = 0; k < 900; k++) {
      const azimuth = k * step;
      const { m, position } = camera(azimuth, CROWD.distance, 900, 600, CROWD.target);
      const view = new L.Matrix4().fromArray(m);
      const old = CROWD.places.map(({ recipe, x, z }) => ({ recipe: recipes.get(recipe), center: new L.Vector3(x, 0, z) }));
      const started = performance.now(); // projecting the outlines counts too
      if (before) placeBefore(old, view, position);
      else {
        const input = { ...archipelago(azimuth, 0.3 * Math.sin(k / 12), CROWD), previous, mode };
        previous = L.placeSigns(input);
        tagged = L.placeTags({ width: 900, height: 600, blocked: [...input.panels, ...[...previous.signs.values()].map((p) => p.box)], others: input.islands.slice(1), own: input.islands[0], max: 12, bodies: tags.map((t) => t.person), tags, previous: tagged });
      }
      if (k >= 200) all.push(performance.now() - started);
    }
    all.sort((a, b) => a - b);
    return [all[Math.floor(all.length / 2)], all[Math.floor(all.length * 0.95)]];
  };
  const turn = 0.25 * Math.PI / 180; // 3°/s at 12 steps per second
  const was = { still: time("still", 0, true), turning: time("moving", turn, true) };
  const now = { still: time("still", 0), turning: time("moving", turn), settle: time("settle", 0) };
  const say = ([p50, p95]) => `${p50.toFixed(2)}/${p95.toFixed(2)}`;
  const note = `ms p50/p95, 12 islas y 12 etiquetas: quieto ${say(now.still)} (antes ${say(was.still)}), girando ${say(now.turning)} (antes ${say(was.turning)}), al asentarse, una vez, ${say(now.settle)}`;
  ok(now.still[1] <= was.still[1] + 1 && now.turning[1] <= was.turning[1] + 1, note);
  return note;
});

process.exit(failed ? 1 : 0);
