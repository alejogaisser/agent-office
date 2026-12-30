// F8: pruebas de las islas de rol compuestas (scripts/islands/). Hornea cada rol de `composedRoles` dos veces, compara con
// su .rle y mide lo común (planta, flotación, goteos, rutas, ventanas, piezas, alto) y lo propio de cada rol.
// Empaqueta voxel-recipes.ts y voxel-materials.ts con el esbuild de Vite (como test-citadel.mjs) para V-AC4, `kinds` y
// `textures`. Salida: `CHECK <nombre> ok` o `FAIL <nombre>: <motivo>`; código 1 si algo falla. Imprime `vac4 …` y
// `roles sha256=<hex>`.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bakeRoleIsland, ROLE_PROFILES } from "./islands/index.mjs";
import * as measure from "./islands/measure.mjs";
import { cellAt, decodeGrid, encodeGrid, material as m, materialKind } from "../ui/src/scene/baked/grid.mjs";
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
const dir = mkdtempSync(join(tmpdir(), "test-roles-"));
const entry = join(dir, "entry.ts");
writeFileSync(entry, [
  `export { recipeIds } from ${JSON.stringify(join(root, "ui/src/scene/voxel-recipes.ts"))};`,
  `export { voxelKinds, voxelTile } from ${JSON.stringify(join(root, "ui/src/scene/voxel-materials.ts"))};`,
  `export { meshRoleIsland } from ${JSON.stringify(join(root, "ui/src/scene/voxel-mesh-batch.ts"))};`,
  `export { trianglesOf } from ${JSON.stringify(join(root, "ui/src/scene/voxel-vertex.ts"))};`,
  `export { peoplePlaces } from ${JSON.stringify(join(root, "ui/src/scene/voxel-people.ts"))};`,
].join("\n"));
const out = join(dir, "scene.mjs");
await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
  nodePaths: [join(root, "ui", "node_modules")] });
const scene = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });

const rleOf = (role) => readFileSync(join(root, `ui/src/scene/baked/roles/${role}.rle`));
const bakedBytes = [];
const tops = new Map();

for (const role of composedRoles) {
  const island = bakeRoleIsland(role);
  const { grid, features } = island;
  const bytes = encodeGrid(grid);
  bakedBytes.push(bytes);

  check(`${role}.baked`, () => {
    const again = encodeGrid(bakeRoleIsland(role).grid);
    ok(Buffer.from(bytes).equals(Buffer.from(again)), "dos horneados distintos");
    ok(Buffer.from(bytes).equals(rleOf(role)), `${role}.rle no coincide con bakeRoleIsland: correr bake-islands --roles`);
  });
  check(`${role}.native`, () => {
    const p = ROLE_PROFILES[role];
    const n = measure.native(grid, features);
    ok(n.width === p.width && n.depth === p.depth, `planta ${n.width}×${n.depth} en vez de ${p.width}×${p.depth}`);
    ok(n.pct >= 55, `roca en ${n.pct.toFixed(1)} % de la planta`);
  });
  check(`${role}.floating`, () => {
    const comps = measure.components(grid);
    ok(comps.count === 1, `${comps.count} componentes (${comps.sizes.slice(1, 8).join(",")})`);
    const p = features.pruned;
    ok(p && p.removed <= p.total * 0.01, `poda ${p?.removed} de ${p?.total}`);
  });
  check(`${role}.legs`, () => {
    const n = measure.legs(grid);
    ok(n === 0, `${n} prismas`);
  });
  check(`${role}.drips`, () => {
    const d = measure.dripStats(features);
    ok(d.count >= (role === "refugio" ? 4 : role === "plaza" ? 6 : 8), `${d.count} goteos`);
    ok(d.distinct >= 5, `${d.distinct} largos distintos`);
    ok(d.max >= 14, `máximo ${d.max}`);
  });
  check(`${role}.terrace`, () => {
    const t = measure.terrace(grid, features);
    ok(t.pct >= 40, `y = 0 en ${t.pct.toFixed(1)} % de las columnas de roca`);
    ok(t.gaps.every((g) => g <= 3), `huecos al borde ${t.gaps.join(",")}`);
  });
  // The hub plaza has no buildings: no windows to count.
  if (role !== "plaza") check(`${role}.windows`, () => {
    const n = measure.countCodes(grid, m.window);
    ok(n >= 12, `${n} ventanas`);
  });
  check(`${role}.pieces`, () => {
    const bad = measure.pieceIntegrity(grid, features).filter((p) => p.kept < 0.9);
    ok(!bad.length, `${bad.length} piezas con < 90 %: ${bad.slice(0, 3).map((p) => `${p.name} ${(p.kept * 100).toFixed(0)} %`).join(", ")}`);
  });
  check(`${role}.height`, () => {
    const h = measure.heights(grid).height;
    ok(h <= (role === "plaza" ? 40 : 62), `alto ${h}`);
  });

  if (role === "estudio") {
    const e = measure.estudio(grid, features);
    check("estudio.spire", () => {
      ok(e.spire.ratio >= 6 && e.spire.ratio <= 10, `spireRatio ${e.spire.ratio.toFixed(2)}`);
      ok(e.spire.highest, `punta ${e.spire.tip}, celda más alta ${e.spire.top}`);
    });
    check("estudio.tower", () => {
      ok(e.tower.plan[0] <= 7 && e.tower.plan[1] <= 7, `planta ${e.tower.plan.join("×")}`);
      ok(e.tower.roof >= 20 && e.tower.roofed, `techo en ${e.tower.roof}`);
    });
    check("estudio.silhouette", () => ok(e.silhouette.ratio >= 2, `torre ${e.silhouette.tower} / siguiente ${e.silhouette.next}`));
    check("estudio.arches", () => ok(e.arches.count >= 4, `${e.arches.count} arcos con vano ≥5 (${e.arches.openings.join(",")})`));
    check("estudio.waterfall", () => {
      ok(e.waterfall.some((f) => f.length >= 12 && f.tail), `caídas ${e.waterfall.map((f) => `${f.length}${f.tail ? "+bruma" : ""}`).join(",")}`);
    });
    check("estudio.vegetation", () => ok(e.vegetation >= 25, `plantas en ${e.vegetation.toFixed(1)} % de la roca`));
  }
  if (role === "radar") {
    const r = measure.radar(grid, features);
    check("radar.snow", () => ok(r.snow.pct >= 50, `nieve o hielo en ${r.snow.pct.toFixed(1)} %`));
    check("radar.peak", () => {
      ok(r.peak.height >= 8, `pico a ${r.peak.height}`);
      ok(r.peak.distance <= 6, `pico a ${r.peak.distance.toFixed(1)} del centro`);
    });
    check("radar.mast", () => {
      ok(r.mast.plan[0] <= 3 && r.mast.plan[1] <= 3, `planta ${r.mast.plan.join("×")}`);
      ok(r.mast.height >= 18, `alto ${r.mast.height}`);
      ok(r.mast.supported && r.mast.base <= r.peak.height + 2, `base ${r.mast.base} sobre el pico ${r.peak.height}`);
    });
    check("radar.dish", () => ok(r.dish.near >= 12, `${r.dish.near} celdas wire a ≤4 de la punta, conexas`));
    check("radar.pines", () => ok(r.pines.snowy >= 6, `${r.pines.snowy} coníferas nevadas de ${r.pines.count}`));
  }
  if (role === "taller") {
    const t = measure.taller(grid, features);
    check("taller.houses", () => {
      ok(t.houses.length >= 3, `${t.houses.length} casas`);
      const bad = t.houses.filter((h) => h.faces < 2 || !h.roofed);
      ok(!bad.length, bad.map((h) => `${h.name} caras=${h.faces} techo=${h.roofed}`).join(", "));
    });
    check("taller.chimneys", () => {
      const bad = t.houses.filter((h) => h.chimney.bricks < 4 || h.chimney.over < 2);
      ok(t.houses.length >= 3 && !bad.length, bad.map((h) => `${h.name} ladrillos=${h.chimney.bricks} sobre cumbrera=${h.chimney.over}`).join(", "));
    });
    check("taller.roofs", () => ok(t.tiles >= 300, `${t.tiles} celdas tile`));
    check("taller.streets", () => {
      ok(t.streets.reached === t.streets.fronts, `${t.streets.reached} de ${t.streets.fronts} puertas por el empedrado`);
      ok(t.streets.walks.every((n) => n >= 0), `walkPath ${t.streets.walks.join(",")}`);
      ok(t.streets.cobble >= 60, `cobble en ${t.streets.cobble.toFixed(1)} % de la calle`);
    });
    check("taller.forge", () => ok(t.forge.lit >= 8, `${t.forge.lit} celdas window/lantern en la forja`));
  }
  if (role === "banco") {
    const k = measure.banco(grid, features);
    check("banco.flowers", () => ok(k.flowers.pct >= 25, `flores en ${k.flowers.pct.toFixed(1)} % de la roca`));
    check("banco.windmill", () => ok(k.windmill.tower >= 14, `torre hasta y=${k.windmill.tower}`));
    check("banco.blades", () => {
      ok(k.blades.cross && k.blades.arms.length === 4, `aspas ${k.blades.arms.map((a) => a.dir.join("/")).join(" ")}`);
      ok(k.blades.arms.every((a) => a.reach >= 8 && a.planar), `alcance ${k.blades.arms.map((a) => `${a.reach}${a.planar ? "" : "!plano"}`).join(",")}`);
      ok(k.blades.sails >= 40, `${k.blades.sails} celdas sail`);
      ok(k.blades.connected, "las aspas no tocan la torre (6-conexo)");
    });
    check("banco.field", () => ok(k.field.wheat >= 120 && k.field.rows >= 4, `${k.field.wheat} wheat en ${k.field.rows} surcos`));
    check("banco.bales", () => ok(k.bales.count >= 4, `${k.bales.count} fardos`));
  }
  if (role === "puesto") {
    const p = measure.puesto(grid, features);
    check("puesto.trees", () => ok(p.trees.count >= 25 && p.trees.pct >= 60, `${p.trees.count} árboles, ${p.trees.pct.toFixed(0)} % coníferas`));
    check("puesto.canopy", () => ok(p.canopy.pct >= 35, `copas en ${p.canopy.pct.toFixed(1)} % de la roca`));
    check("puesto.watchtower", () => {
      const w = p.watchtower;
      ok(w.height >= 18 && w.platform >= 5 && w.roofed, `atalaya alto=${w.height} plataforma=${w.platform} techo=${w.roofed}`);
      ok(w.ratio >= 1.4, `punta ${w.height} / árbol más alto ${w.tallest} = ${w.ratio.toFixed(2)}`);
    });
  }
  if (role === "archivo") {
    const a = measure.archivo(grid, features);
    check("archivo.arches", () => ok(a.arches.count >= 8, `${a.arches.count} arcos con vano ≥5 (${a.arches.openings.join(",")})`));
    check("archivo.ring", () => ok(a.ring.count >= 8 && a.ring.spread <= 2, `${a.ring.count} centros a R=${a.ring.radius.toFixed(1)}±${a.ring.spread.toFixed(1)}`));
    check("archivo.books", () => ok(a.books >= 150, `${a.books} celdas books`));
    check("archivo.ruin", () => {
      ok(a.ruin.cut >= 4, `${a.ruin.cut} columnas cortadas a <70 % de ${a.ruin.healthy} (${a.ruin.columns.join(",")})`);
      ok(a.ruin.fallen >= 20, `${a.ruin.fallen} bloques caídos apoyados`);
    });
    check("archivo.weathering", () => ok(a.weathering.pct >= 25, `mossy/cracked en ${a.weathering.pct.toFixed(1)} % de ${a.weathering.stone}`));
    check("archivo.vines", () => ok(a.vines.pct >= 40, `lianas en ${a.vines.pct.toFixed(1)} % del borde`));
  }
  if (role === "refugio") {
    const r = measure.refugio(grid, features);
    check("refugio.giant", () => {
      ok(r.giant.height >= 25 && r.giant.peak > 0, `alto ${r.giant.height}, ${r.giant.peak} celdas de copa en el punto más alto`);
      ok(r.giant.over >= 8, `solo ${r.giant.over} sobre lo que le sigue`);
      ok(r.giant.others.length >= 2 && r.giant.others.every((n) => n >= 150 && r.giant.blossom >= n * 5), `flores ${r.giant.blossom} contra ${r.giant.others.join(",")}`);
      ok(r.giant.trunk >= 8, `tronco oscuro en ${r.giant.trunk} de 9 alturas`);
    });
    check("refugio.houses", () => {
      ok(r.houses.length >= 2, `${r.houses.length} casas`);
      const bad = r.houses.filter((h) => h.covered > 35 || !h.door || h.chimney < 1 || h.windows < 10 || h.stone < 30);
      ok(!bad.length, bad.map((h) => JSON.stringify(h)).join(", "));
    });
    check("refugio.garden", () => ok(r.garden.crops >= 30 && r.garden.fence >= 30, `${r.garden.crops} cultivos, ${r.garden.fence} de cerco`));
    check("refugio.fountain", () => ok(r.fountain.water >= 25 && r.fountain.high >= 5, `${r.fountain.water} de agua, ${r.fountain.high} arriba`));
    check("refugio.waterfall", () => ok(r.falls.length >= 4 && r.falls.every((f) => f.length >= 12 && f.tail && f.foam >= 2),
      `caídas ${r.falls.map((f) => `${f.length}/${f.foam}${f.tail ? "+bruma" : ""}`).join(",")}`));
    check("refugio.lanterns", () => ok(r.lanterns >= 12, `${r.lanterns} faroles colgantes`));
    check("refugio.petals", () => ok(r.petals >= 60, `${r.petals} pétalos en el suelo`));
    // Red is the color of the state: no decoration has it.
    check("refugio.red", () => ok(r.red === 0, `${r.red} celdas rojas`));
    check("refugio.skirt", () => ok(r.skirt.rock >= 40 && r.skirt.hang >= 15, `roca ${r.skirt.rock.toFixed(0)} %, plantas ${r.skirt.hang.toFixed(0)} %`));
    check("refugio.flat", () => ok(r.flat.pct <= 10, `suelo llano sin nada a 3 celdas: ${r.flat.pct.toFixed(1)} %`));
    const recipe = scene.meshRoleIsland(role, grid, scene.voxelKinds);
    check("refugio.triangles", () => {
      const n = scene.trianglesOf(recipe.solid) + scene.trianglesOf(recipe.liquid);
      ok(n <= 110000, `${n} triángulos`);
    });
    // AC23: eight persons, each on its own place, on ground, with free cells for the body.
    check("refugio.crew", () => {
      const places = scene.peoplePlaces(recipe).slice(0, 8);
      ok(places.length === 8 && new Set(places.map((p) => `${p.x},${p.z}`)).size === 8, `${places.length} lugares`);
      for (const p of places) {
        const y = Math.round(p.y - 0.5);
        ok(!p.roof && y <= 2, `(${p.x}, ${y}, ${p.z}) no es suelo`);
        ok(cellAt(grid, p.x, y, p.z) && !measure.liquid.has(cellAt(grid, p.x, y, p.z)), `(${p.x}, ${y}, ${p.z}) sin apoyo`);
        for (let k = 1; k <= 4; k++) ok(!cellAt(grid, p.x, y + k, p.z), `(${p.x}, ${y}, ${p.z}) dentro de un bloque`);
      }
    });
  }
  if (role === "plaza") {
    const p = measure.plaza(grid, features);
    check("plaza.fountain", () => {
      ok(p.fountain.water >= 40, `${p.fountain.water} celdas de agua a ≤4 del centro`);
      ok(p.fountain.high >= 2, `${p.fountain.high} celdas de agua con y ≥ 3`);
    });
    check("plaza.lanterns", () => ok(p.lanterns.count >= 5 && p.lanterns.onPillar >= 4,
      `${p.lanterns.count} celdas lantern, ${p.lanterns.onPillar} sobre pilares de 2×2`));
    check("plaza.waterfall", () => ok(p.waterfall.some((f) => f.length >= 14 && f.tail && f.fed),
      `caídas ${p.waterfall.map((f) => `${f.length}${f.tail ? "+bruma" : ""}${f.fed ? "" : " sin fuente"}`).join(",")}`));
    check("plaza.palette", () => {
      const bad = new Set();
      for (const v of grid.cells) if (v && !materialKind[v]) bad.add(v);
      ok(!bad.size, `códigos fuera de material: ${[...bad].join(",")}`);
    });
  }
  tops.set(role, measure.topCodes(grid, features));
  console.log(JSON.stringify({ role, ...measure.roleSummary(role, island) }));
}

check("errors", () => {
  const throws = (fn, prefix) => {
    let message = "";
    try { fn(); } catch (e) { message = e.message; }
    ok(message.startsWith(prefix), `esperaba «${prefix}…», recibido «${message}»`);
  };
  throws(() => bakeRoleIsland("nope", 1), "island: rol desconocido");
  for (const seed of [0, 1.5, 2 ** 32]) throws(() => bakeRoleIsland(composedRoles[0], seed), "island: seed");
  // decodeGrid rejects a code equal to materialKind.length.
  const tiny = { width: 1, height: 1, depth: 1, minX: 0, minY: 0, minZ: 0, seed: 1, cells: new Uint8Array([1]) };
  const bytes = encodeGrid(tiny);
  bytes[bytes.length - 1] = materialKind.length;
  let message = "";
  try { decodeGrid(bytes); } catch (e) { message = e.message; }
  ok(message === "Tramo RLE inválido", `decodeGrid aceptó el código ${materialKind.length} (${message})`);
  bytes[bytes.length - 1] = materialKind.length - 1;
  let threw = false;
  try { decodeGrid(bytes); } catch { threw = true; }
  ok(!threw, `decodeGrid rechazó el código ${materialKind.length - 1}`);
});

check("kinds", () => {
  materialKind.forEach((kind, code) => {
    if (code === 0) return ok(kind === null, "el código 0 no es aire");
    ok(scene.voxelKinds.includes(kind), `el código ${code} (${kind}) no está en la paleta`);
  });
});

// New textures: F8a `ice` (new palette kind) and `snow` (first grid code, own branch now); F8b the seven new kinds; F8c two; ADR 0057 `blossom`.
const newKinds = ["ice", "snow", "brick", "timber", "hay", "wheat", "flowers", "sail", "log", "books", "hedge", "blossom"];
check("textures", () => {
  // Compare the pattern, not the colours: each texel as the luminance rank of its colour inside its own tile.
  const pattern = (kind, variant) => {
    const { color } = scene.voxelTile(kind, variant);
    const lum = [];
    for (let i = 0; i < 256; i++) lum.push(color[i * 4] * 0.3 + color[i * 4 + 1] * 0.59 + color[i * 4 + 2] * 0.11);
    const levels = [...new Set(lum)].sort((a, b) => a - b);
    return lum.map((v) => levels.indexOf(v));
  };
  for (const kind of newKinds) {
    ok(scene.voxelKinds.includes(kind), `${kind} no está en la paleta`);
    const own = pattern(kind, 0);
    for (const other of scene.voxelKinds) {
      if (other === kind) continue;
      const theirs = pattern(other, 0);
      const diff = own.reduce((n, v, i) => n + (v !== theirs[i]), 0);
      ok(diff >= 40, `${kind} difiere de ${other} en ${diff} texeles`);
    }
    const variants = [0, 1, 2, 3].map((v) => pattern(kind, v).join(""));
    ok(new Set(variants).size > 1, `las 4 variantes de ${kind} son iguales`);
  }
});

check("vac4", () => {
  const main = measure.heights(decodeGrid(rleOf("observatorio"))).height;
  // Every non-Main recipe is a composed role (fixes-a dropped the dead branch for the old procedural recipes).
  const others = scene.recipeIds.filter((id) => id !== "observatorio").map((id) => {
    ok(composedRoles.includes(id), `${id} no es un rol compuesto`);
    return measure.heights(decodeGrid(rleOf(id))).height;
  });
  const ratio = main / Math.max(...others);
  console.log(`vac4 main=${main} others=${Math.max(...others)} ratio=${ratio.toFixed(2)}`);
  ok(ratio >= 2, `cociente ${ratio.toFixed(2)}`);
});

// Distinct by machine (a help for V-AC3): L1 distance between the top-view VoxelKind histograms of every pair of roles.
check("distinct", () => {
  const hist = new Map();
  for (const [role, counts] of tops) {
    const byKind = new Map();
    let total = 0;
    for (const [code, n] of counts) { byKind.set(materialKind[code], (byKind.get(materialKind[code]) ?? 0) + n); total += n; }
    for (const [k, n] of byKind) byKind.set(k, n / total);
    hist.set(role, byKind);
  }
  let min = Infinity, pair = "";
  const roles = [...hist.keys()];
  for (let i = 0; i < roles.length; i++) for (let j = i + 1; j < roles.length; j++) {
    const a = hist.get(roles[i]), b = hist.get(roles[j]);
    let d = 0;
    for (const k of new Set([...a.keys(), ...b.keys()])) d += Math.abs((a.get(k) ?? 0) - (b.get(k) ?? 0));
    if (d < min) { min = d; pair = `${roles[i]}/${roles[j]}`; }
  }
  console.log(`distinct min=${min.toFixed(2)} pair=${pair}`);
  ok(roles.length === composedRoles.length && min >= 0.5, `distancia mínima ${min.toFixed(2)} (${pair})`);
});

const hash = createHash("sha256");
for (const bytes of bakedBytes) hash.update(bytes);
console.log(`roles sha256=${hash.digest("hex")}`);
process.exit(failed ? 1 : 0);
