// F7: pruebas de la ciudadela de Main (scripts/citadel/). Hornea una vez, compara con observatorio.rle y mide.
// Empaqueta voxel-recipes.ts y voxel-materials.ts con el esbuild de Vite (como test-world.mjs) para V-AC4 y `kinds`.
// Salida: `CHECK <nombre> ok` o `FAIL <nombre>: <motivo>`; código 1 si algo falla. Imprime `vac4 …` y `citadel sha256=<hex>`.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bakeMainIsland } from "./citadel/compose.mjs";
import * as measure from "./citadel/measure.mjs";
import {
  architecture, cellAt, decodeGrid, encodeGrid, gridIndex, material as m, materialKind, measureGrid, occupiedCells,
} from "../ui/src/scene/baked/grid.mjs";
import { composedRoles } from "../ui/src/scene/baked/roles.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = false;
const check = (name, fn) => {
  try {
    fn();
    console.log(`CHECK ${name} ok`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const ok = (c, msg) => {
  if (!c) throw new Error(msg);
};

let esbuild;
try {
  esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
} catch (e) {
  console.error("FAIL esbuild not found in ui/node_modules (Vite no longer brings it?).", e.message);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "test-citadel-"));
const entry = join(dir, "entry.ts");
writeFileSync(entry, [
  `export { makeIsland, recipeIds } from ${JSON.stringify(join(root, "ui/src/scene/voxel-recipes.ts"))};`,
  `export { voxelKinds } from ${JSON.stringify(join(root, "ui/src/scene/voxel-materials.ts"))};`,
].join("\n"));
const out = join(dir, "scene.mjs");
await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
  nodePaths: [join(root, "ui", "node_modules")] });
const scene = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });

const baked = bakeMainIsland(171);
const { grid, features } = baked;
const bytes = encodeGrid(grid);
const at = (x, y, z) => cellAt(grid, x, y, z);

check("errors", () => {
  for (const seed of [0, 1.5, 2 ** 32]) {
    let message = "";
    try { bakeMainIsland(seed); } catch (e) { message = e.message; }
    ok(message.startsWith("citadel: seed"), `bakeMainIsland(${seed}) no lanzó citadel: seed (${message})`);
  }
  const bad = encodeGrid({ seed: 1, width: 1, height: 1, depth: 1, minX: 0, minY: 0, minZ: 0, cells: new Uint8Array([1]) });
  bad[bad.length - 1] = materialKind.length;
  let message = "";
  try { decodeGrid(bad); } catch (e) { message = e.message; }
  ok(message === "Tramo RLE inválido", `decodeGrid aceptó el código ${materialKind.length} (${message})`);
  const last = encodeGrid({ seed: 1, width: 1, height: 1, depth: 1, minX: 0, minY: 0, minZ: 0, cells: new Uint8Array([materialKind.length - 1]) });
  ok(decodeGrid(last).cells[0] === materialKind.length - 1, "decodeGrid rechaza el último código");
});

check("kinds", () => {
  materialKind.forEach((kind, code) => {
    if (code === 0) return ok(kind === null, "el código 0 no es aire");
    ok(scene.voxelKinds.includes(kind), `el código ${code} (${kind}) no está en la paleta`);
  });
  ok(materialKind.length === Math.max(...Object.values(m)) + 1, "materialKind no cubre todos los códigos");
});

check("baked.matches", () => {
  const file = readFileSync(join(root, "ui/src/scene/baked/roles/observatorio.rle"));
  ok(Buffer.from(bytes).equals(file), "observatorio.rle no coincide con bakeMainIsland(171): correr bake-islands --roles");
});

check("terraces", () => {
  const levels = features.terraces.slice(0, 3);
  for (const level of levels) {
    let columns = 0;
    for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) for (let x = grid.minX; x < grid.minX + grid.width; x++) {
      const v = at(x, level.y, z);
      if (v && !measure.liquid.has(v) && !at(x, level.y + 1, z)) columns++;
    }
    ok(columns >= 200, `${level.name} (y=${level.y}) tiene ${columns} columnas de piso`);
  }
  for (let i = 1; i < levels.length; i++) ok(levels[i].y - levels[i - 1].y >= 4, `${levels[i].name} a menos de 4 de ${levels[i - 1].name}`);
  ok(features.stairs.length >= 2, "faltan escaleras");
  for (const s of features.stairs) {
    const steps = measure.walkPath(grid, s.from, s.to);
    ok(steps >= 0, `la escalera ${s.from} -> ${s.to} no es transitable`);
  }
});

check("arches", () => {
  const openings = measure.arches(features);
  ok(openings.length >= 40, `${openings.length} arcos`);
  ok(openings.every((o) => o >= 5), `hueco mínimo ${Math.min(...openings)}`);
});

check("pieces", () => {
  const bad = measure.pieceIntegrity(grid, features).filter((p) => p.kept < 0.9);
  ok(!bad.length, `${bad.length} piezas con < 90 %: ${bad.slice(0, 3).map((p) => `${p.name} ${(p.kept * 100).toFixed(0)} %`).join(", ")}`);
});

check("dome", () => {
  const d = features.dome;
  ok(d.radius >= 8, `radio ${d.radius}`);
  const domeEntry = features.pieces.find((p) => p.name === "dome" && p.origin.y === d.base);
  const copper = domeEntry.cells.filter(([x, y, z]) => at(x, y, z) === m.copper);
  ok(copper.length >= 600, `${copper.length} celdas de cobre en la cúpula`);
  ok(Math.max(...copper.map(([, y]) => y)) >= 36, "el cobre más alto queda bajo y = 36");
  const { center } = features.palace;
  ok(Math.hypot(d.x - center.x, d.z - center.z) <= 12, "cúpula lejos del palacio");
  let windows = 0;
  for (let y = d.drum.base; y < d.drum.base + d.drum.rows; y++) {
    for (let z = d.z - d.radius - 1; z <= d.z + d.radius + 1; z++) for (let x = d.x - d.radius - 1; x <= d.x + d.radius + 1; x++) {
      if (at(x, y, z) === m.window) windows++;
    }
  }
  ok(windows >= 8, `tambor con ${windows} ventanas`);
});

check("windows", () => {
  const n = measure.countCodes(grid, m.window);
  ok(n >= 60, `${n} celdas window`);
});

// Bridge cells (decks, arches, railings, ropes, posts) as grid indices.
const bridgeIndex = new Set([...features.bridges.stone.cells, ...features.bridges.rope.cells]
  .map(([x, y, z]) => gridIndex(grid, x, y, z)));
check("satellite", () => {
  const comps = measure.components(grid, bridgeIndex);
  const big = comps.sizes.filter((s) => s > 0);
  ok(comps.count === 3, `${comps.count} componentes sin los puentes (${big.slice(0, 6).join(",")})`);
  const owner = (x, z, y) => comps.label[gridIndex(grid, x, y, z)];
  const mainLabel = owner(0, -1, 0);
  const [sx, sz] = features.rocks.satellite[0];
  const satLabel = owner(sx, sz, -6);
  ok(satLabel !== mainLabel && satLabel >= 0, "el satélite no es una componente propia");
  // Air gap: smallest horizontal (Euclidean) distance between Main and satellite cells, minus one, rounded down.
  const mainCols = new Set(), satCols = new Set();
  for (let i = 0; i < grid.cells.length; i++) {
    if (comps.label[i] !== mainLabel && comps.label[i] !== satLabel) continue;
    const x = grid.minX + (i % grid.width), z = grid.minZ + (Math.floor(i / grid.width) % grid.depth);
    (comps.label[i] === mainLabel ? mainCols : satCols).add(`${x},${z}`);
  }
  let gap = Infinity;
  for (const s of satCols) {
    const [x, z] = s.split(",").map(Number);
    for (let dz = -12; dz <= 12; dz++) for (let dx = -12; dx <= 12; dx++) {
      if (mainCols.has(`${x + dx},${z + dz}`)) gap = Math.min(gap, Math.floor(Math.hypot(dx, dz)) - 1);
    }
  }
  ok(gap >= 4 && gap <= 10, `hueco Main–satélite ${gap}`);
});

check("colonnade", () => {
  const c = features.colonnade;
  ok(c.columns.length >= 8, `${c.columns.length} columnas`);
  for (const col of c.columns) {
    const r = Math.hypot(col.x - c.x, col.z - c.z);
    ok(Math.abs(r - c.radius) <= 1, `columna a radio ${r.toFixed(1)}`);
    ok(at(col.x, c.floor, col.z), `columna ${col.x},${col.z} sin piso`);
    ok(at(col.x, c.ringY, col.z), `columna ${col.x},${col.z} sin anillo arriba`);
  }
  // The ring: one 4-connected loop at ringY that holds every column top.
  const seen = new Set();
  const stack = [[c.columns[0].x, c.columns[0].z]];
  while (stack.length) {
    const [x, z] = stack.pop();
    const k = `${x},${z}`;
    if (seen.has(k) || !at(x, c.ringY, z) || Math.hypot(x - c.x, z - c.z) > c.radius + 2) continue;
    seen.add(k);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) stack.push([x + dx, z + dz]);
  }
  ok(c.columns.every((col) => seen.has(`${col.x},${col.z}`)), "el anillo no es continuo");
});

const rockColumns = new Set([...features.rocks.main, ...features.rocks.satellite, ...features.rocks.pinnacle].map(([x, z]) => `${x},${z}`));
check("bridge.stone", () => {
  const b = features.bridges.stone;
  const steps = measure.walkPath(grid, b.from, b.to);
  ok(steps >= 0, `sin camino de ${b.from} a ${b.to}`);
  const outside = new Set(b.cells.filter(([x, y, z]) => !rockColumns.has(`${x},${z}`) && y >= -5).map(([x, , z]) => `${x},${z}`));
  ok(outside.size >= 4, `${outside.size} columnas del puente fuera de las rocas`);
  ok(b.pieces.some((p) => p.name === "arch"), "sin arco debajo");
});

check("bridge.rope", () => {
  const b = features.bridges.rope;
  ok(measure.walkPath(grid, b.from, b.to) >= 0, `sin camino de ${b.from} a ${b.to}`);
  ok(b.deck.every(([x, y, z]) => at(x, y, z) === m.oak), "el tablero no es de roble");
  const [x0, y0] = b.ends.main, [x1, y1] = b.ends.pinnacle;
  const sag = Math.max(...b.deck.map(([x, y]) => y0 + (y1 - y0) * (x - x0) / (x1 - x0) - y));
  ok(sag >= 2, `comba ${sag.toFixed(2)}`);
  ok(b.posts.length >= 4, `${b.posts.length} postes`);
  for (const [x, y, z] of b.posts) {
    ok(at(x, y - 1, z) === m.oak && at(x, y + 1, z) === m.wire, `poste ${x},${y},${z} sin tablero o cuerda`);
  }
});

check("spires", () => {
  const list = measure.spires(features).filter((s) => s.role !== "lantern");
  const slim = list.filter((s) => s.ratio >= 6 && s.ratio <= 10);
  ok(slim.length >= 8, `${slim.length} chapiteles entre 6:1 y 10:1`);
  ok(Math.max(...slim.map((s) => s.tip)) >= 55, `punta más alta ${Math.max(...slim.map((s) => s.tip))}`);
});

check("waterfalls", () => {
  const falls = measure.waterfalls(grid, features);
  const good = falls.filter((f) => f.length >= 25 && f.tail && f.fed);
  ok(good.length >= 2, `${good.length} cascadas válidas (${falls.map((f) => `${f.length}/${f.tail}/${f.fed}`).join(" ")})`);
});

check("drips", () => {
  const d = measure.dripStats(features);
  ok(d.count >= 20, `${d.count} goteos`);
  ok(d.min <= 8 && d.max >= 28, `largos ${d.min}..${d.max}`);
  ok(d.distinct >= 8, `${d.distinct} largos distintos`);
  ok(d.std >= 5, `desvío ${d.std.toFixed(1)}`);
  ok(d.tapered === d.count, `${d.count - d.tapered} goteos sin afinar`);
});

check("roots", () => {
  const roots = features.roots;
  ok(roots.length >= 16, `${roots.length} raíces`);
  ok(roots.every((r) => r.length >= 8 && r.length <= 24), "raíz fuera de 8..24");
  ok(roots.every((r) => r.turns >= 2), "raíz con menos de 2 desvíos");
  ok(roots.every((r) => at(r.x, r.top, r.z) === m.root), "raíz ausente de la grilla");
});

check("legs", () => {
  const n = measure.legs(grid);
  ok(n === 0, `${n} prismas`);
});

check("vines", () => {
  const pct = measureGrid(grid, bytes.length).vines.pct;
  ok(pct >= 45, `lianas ${pct.toFixed(1)} %`);
});

check("moss", () => {
  const band = measure.mossBand(grid);
  ok(band.pct >= 30, `musgo ${band.pct.toFixed(1)} % de ${band.exposed}`);
});

check("underside", () => {
  const u = measure.underside(grid, features);
  ok(u.bottom <= -50, `fondo ${u.bottom}`);
  const own = u.lobes.filter((l) => l.own).length;
  ok(own >= 3, `${own} lóbulos con mínimo propio (${u.lobes.map((l) => `${l.deepest}/${l.ringMin}`).join(" ")})`);
});

check("coverage", () => {
  const c = measure.coverage(grid, features);
  ok(c.architecture >= 45 && c.architecture <= 80, `cobertura ${c.architecture.toFixed(1)} %`);
  ok(c.quadrants.every((q) => q >= 30), `cuadrantes ${c.quadrants.map((q) => q.toFixed(0)).join(",")}`);
});

check("vegetation", () => {
  const c = measure.coverage(grid, features);
  ok(c.vegetation >= 15, `vegetación ${c.vegetation.toFixed(1)} %`);
});

check("floating", () => {
  const comps = measure.components(grid);
  ok(comps.count === 1, `${comps.count} componentes (${comps.sizes.slice(1, 8).join(",")})`);
  const p = features.pruned;
  ok(p.vegetation <= p.total * 0.01, `poda ${p.vegetation} de ${p.total}`);
  ok(p.loose === 0, `${p.loose} celdas sueltas de arquitectura o terreno`);
});

check("y0", () => {
  const y = measure.y0Blocks(grid, features);
  console.log(`y0 outsideRocks=${y.outsideRocks} outsideMain=${y.outsideMain}`);
  ok(y.outsideRocks <= 12, `${y.outsideRocks} bloques en y = 0 fuera de las rocas`);
});

check("vac4", () => {
  const main = measure.heights(grid).height;
  const others = scene.recipeIds.filter((id) => id !== "observatorio").map((id) => {
    const roleGrid = decodeGrid(readFileSync(join(root, `ui/src/scene/baked/roles/${id}.rle`)));
    // F8: composed roles carry their own architecture; they measure with their grid alone.
    if (composedRoles.includes(id)) return measure.heights(roleGrid).height;
    const island = scene.makeIsland(id);
    let top = -Infinity, bottom = Infinity;
    for (const { x, y, z } of occupiedCells(roleGrid)) {
      if (y < 1 || Math.abs(x) >= island.halfX || Math.abs(z) >= island.halfZ) { top = Math.max(top, y); bottom = Math.min(bottom, y); }
    }
    for (const { y } of island.blocks) if (y > 0) { top = Math.max(top, y); bottom = Math.min(bottom, y); }
    return top - bottom + 1;
  });
  const ratio = main / Math.max(...others);
  console.log(`vac4 main=${main} others=${Math.max(...others)} ratio=${ratio.toFixed(2)}`);
  ok(ratio >= 2, `cociente ${ratio.toFixed(2)}`);
});

void architecture;
console.log(`citadel sha256=${createHash("sha256").update(bytes).digest("hex")}`);
process.exit(failed ? 1 : 0);
