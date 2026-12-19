#!/usr/bin/env node
// fixes-a: fast Node tests of the pure parts of ui/src/scene/ (no browser): LOD choice, the cube mesher (faces, culling,
// liquids, AO), the AOI1 RLE, the island layout and routes, the role batch the worker and the main-thread fallback
// share, and the camera fit. Bundles voxel-mesh.ts, voxel-mesh-batch.ts, voxel-islands.ts, voxel-layout.ts,
// voxel-camera.ts, voxel-recipes.ts and voxel-materials.ts (three included) with Vite's esbuild, as test-motion.mjs;
// grid.mjs is imported directly and the baked grids are read from disk. Later sessions add their cases here
// (fixes-b: lod.silhouette, lod.cost). Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-scene.mjs        (or `npm run test:scene` from ui/)
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeGrid, encodeGrid, materialKind } from "../ui/src/scene/baked/grid.mjs";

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
const ok = (c, msg) => {
  if (!c) throw new Error(msg);
};
const throwsWith = (fn, message) => {
  try {
    fn();
  } catch (e) {
    ok(e.message === message, `lanzó «${e.message}» (esperado «${message}»)`);
    return;
  }
  throw new Error(`no lanzó «${message}»`);
};

let esbuild;
try {
  esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
} catch (e) {
  console.error("FAIL esbuild not found in ui/node_modules (Vite no longer brings it?).", e.message);
  process.exit(1);
}
const src = (file) => JSON.stringify(join(root, "ui/src/scene", file));
const dir = mkdtempSync(join(tmpdir(), "test-scene-"));
const entry = join(dir, "entry.ts");
writeFileSync(entry, [
  `export { meshBlocks, meshRecipeData } from ${src("voxel-mesh.ts")};`,
  `export { buildRoleBatch, isMeshBatch, meshRoleIsland, meshTransferables } from ${src("voxel-mesh-batch.ts")};`,
  `export { detailFor, pickDetail } from ${src("voxel-islands.ts")};`,
  `export { createIsland, makeRoute } from ${src("voxel-layout.ts")};`,
  `export { FIELD_OF_VIEW, OVERVIEW_DIRECTION, fitPerspective, hitIsland, islandBox, islandBounds, keepCameraClear } from ${src("voxel-camera.ts")};`,
  `export { recipeIds } from ${src("voxel-recipes.ts")};`,
  `export { voxelKinds } from ${src("voxel-materials.ts")};`,
  `export { islandSurfaces } from ${src("voxel-surfaces.ts")};`,
  `export { createVoxelSky } from ${src("voxel-sky.ts")};`,
  `export { createLife } from ${src("voxel-life.ts")};`,
  `export { WIND_AMPLITUDE, islandLift, quantize, worldClocks } from ${src("voxel-motion.ts")};`,
  `export { STAGE_BYTES, stageTasks, takeStage } from ${src("voxel-islands.ts")};`,
  `export { voxelMaterial } from ${src("voxel-materials.ts")};`,
  `export { BoxGeometry, Color, PerspectiveCamera, Ray, Scene, ShaderLib, Vector3 } from "three";`,
].join("\n"));
const out = join(dir, "scene.mjs");
await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
  nodePaths: [join(root, "ui", "node_modules")], define: { "import.meta.env.DEV": "false" } });
const scene = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });
const { Vector3, Ray, PerspectiveCamera, voxelKinds } = scene;
const { BoxGeometry, Color, Scene, ShaderLib } = scene;

const rlePath = (id) => join(root, `ui/src/scene/baked/roles/${id}.rle`);
const loadGrid = (id) => decodeGrid(readFileSync(rlePath(id)));
/** Deterministic [0, 1) numbers (mulberry32). */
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

// --- LOD choice (voxel-islands.ts) ---
check("lod.detail", () => {
  const cases = [[325, undefined, 0], [324, undefined, 1], [280, 0, 0], [279, 0, 1], [112, undefined, 1],
    [111, undefined, 2], [139, 2, 2], [140, 2, 1]];
  for (const [pixels, previous, level] of cases) {
    const got = scene.detailFor(pixels, previous);
    ok(got === level, `detailFor(${pixels}, ${previous}) = ${got} (esperado ${level})`);
  }
  return `${cases.length} casos`;
});

check("lod.pick", () => {
  for (const previous of [undefined, 0, 1, 2]) {
    for (let pixels = 0; pixels <= 600; pixels += 7) {
      const loose = scene.pickDetail(pixels, previous, false);
      ok(loose >= 1, `sin sombra pickDetail(${pixels}, ${previous}) = 0`);
      ok(loose === Math.max(1, scene.detailFor(pixels, previous)), `sin sombra (${pixels}, ${previous}) = ${loose}`);
      ok(scene.pickDetail(pixels, previous, true) === scene.detailFor(pixels, previous), `con sombra (${pixels}, ${previous})`);
    }
  }
});

// --- the cube mesher (voxel-mesh.ts) ---
const block = (x, y, z, kind = "slate") => ({ x, y, z, kind });
const faces = (mesh) => mesh.indices.length / 6;

check("mesh.cube", () => {
  const { solid, liquid } = scene.meshBlocks([block(0, 0, 0)], voxelKinds, 1, 1);
  ok(faces(solid) === 6 && faces(liquid) === 0, `caras ${faces(solid)}/${faces(liquid)}`);
  ok(solid.positions.length / 3 === 24, `vértices ${solid.positions.length / 3}`);
  ok(solid.indices.length === 36, `índices ${solid.indices.length}`);
  ok(solid.occlusion.length === 24 && solid.occlusion.every((light) => light === 3), `AO ${[...solid.occlusion]}`);
});

check("mesh.cull", () => {
  const pair = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0)], voxelKinds, 2, 2).solid;
  ok(faces(pair) === 10, `2 vecinos: ${faces(pair)} caras`);
  const cube = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) cube.push(block(x, y, z));
  const solid = scene.meshBlocks(cube, voxelKinds, 2, 2).solid;
  ok(faces(solid) === 54, `3×3×3: ${faces(solid)} caras`);
  return "2 vecinos 10 caras, 3×3×3 54";
});

check("mesh.liquid", () => {
  const nextTo = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0, "water")], voxelKinds, 2, 2);
  ok(faces(nextTo.solid) === 6, `piedra junto al agua: ${faces(nextTo.solid)} caras (debe conservar la suya)`);
  ok(faces(nextTo.liquid) === 5, `agua junto a la piedra: ${faces(nextTo.liquid)} caras`);
  const pool = scene.meshBlocks([block(0, 0, 0, "water"), block(1, 0, 0, "water")], voxelKinds, 2, 2);
  ok(faces(pool.liquid) === 10, `agua con agua: ${faces(pool.liquid)} caras`);
  // Faces of one kind: every face has 4 vertices whose first `voxelSurface` value is the kind's layer.
  const facesOf = (mesh, kind) => mesh.surfaces.filter((value, i) => i % 4 === 0 && value === voxelKinds.indexOf(kind)).length / 4;
  for (const kind of ["slate", "water"]) {
    const mist = scene.meshBlocks([block(0, 0, 0, kind), block(1, 0, 0, "mistWater")], voxelKinds, 2, 2);
    const own = facesOf(kind === "water" ? mist.liquid : mist.solid, kind);
    ok(own === 6, `${kind} junto a mistWater: ${own} caras`);
  }
});

check("mesh.ao", () => {
  // The floor's top face: the 4 vertices of block (0,0,0) with normal +y at y = 0.5.
  const topLights = (blocks) => {
    const { solid } = scene.meshBlocks(blocks, voxelKinds, 3, 3);
    const lights = [];
    for (let v = 0; v < solid.positions.length / 3; v++) {
      const [x, y, z] = solid.positions.slice(v * 3, v * 3 + 3);
      if (solid.normals[v * 3 + 1] === 1 && y === 0.5 && Math.abs(x) <= 0.5 && Math.abs(z) <= 0.5) {
        lights.push({ x, z, light: solid.occlusion[v] });
      }
    }
    ok(lights.length === 4, `${lights.length} vértices en la cara superior`);
    return lights;
  };
  const wall = topLights([block(0, 0, 0), block(1, 1, 0)]);
  const count = (lights, value) => lights.filter(({ light }) => light === value).length;
  ok(count(wall, 2) === 2 && count(wall, 3) === 2, `pared: luces ${wall.map(({ light }) => light)}`);
  ok(wall.every(({ x, light }) => light === (x > 0 ? 2 : 3)), "la sombra no cae del lado de la pared");
  const corner = topLights([block(0, 0, 0), block(1, 1, 0), block(0, 1, 1)]);
  const inner = corner.find(({ x, z }) => x > 0 && z > 0);
  ok(inner.light === 0, `esquina: ${inner.light}`);
  return `pared ${wall.map(({ light }) => light).join(",")}, esquina 0`;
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
  ok(checked === 8, `${checked} grillas`);
  return "tramo de 90 000 celdas, 8 .rle byte a byte";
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

// --- the role batch (voxel-mesh-batch.ts), shared by the worker and the main-thread fallback ---
const batchStart = performance.now();
const batch = scene.buildRoleBatch(voxelKinds, loadGrid);
const batchMs = performance.now() - batchStart;
const byId = new Map("recipes" in batch ? batch.recipes.map((recipe) => [recipe.id, recipe]) : []);

check("batch.roles", () => {
  ok(!("error" in batch), `error: ${batch.error}`);
  ok(batch.recipes.length === 8, `${batch.recipes.length} recetas`);
  ok(JSON.stringify(batch.recipes.map(({ id }) => id)) === JSON.stringify(scene.recipeIds), `orden ${batch.recipes.map(({ id }) => id)}`);
  ok(batch.recipes.every((recipe) => recipe.detail.length === 2 && recipe.solid.indices.length > 0), "receta sin mallas");
  return `8 recetas en ${batchMs.toFixed(0)} ms`;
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
  for (const [label, value] of [["null", null], ["{}", {}], ['{recipes:"x"}', { recipes: "x" }],
    ["receta sin detail", { recipes: [noDetail] }], ["{ nope: 1 }", { nope: 1 }]]) {
    ok(!scene.isMeshBatch(value), `acepta ${label}`);
  }
});

// --- fixes-b: thin pieces survive the coarse levels (meshCoarse, decision 4) ---
/** Integer cells a mesh covers, rebuilt from its quads: face center − normal·scale/2, scale = surfaces[3]. */
function meshCells(mesh, visit) {
  const { positions, normals, surfaces } = mesh;
  for (let first = 0; first < positions.length / 3; first += 4) {
    const center = [0, 1, 2].map((axis) => (positions[first * 3 + axis] + positions[first * 3 + 3 + axis]
      + positions[first * 3 + 6 + axis] + positions[first * 3 + 9 + axis]) / 4);
    const scale = surfaces[first * 4 + 3];
    const [x, y, z] = center.map((c, axis) => c - normals[first * 3 + axis] * scale / 2);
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
const triangles = ({ solid, liquid }) => (solid.indices.length + liquid.indices.length) / 3;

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
  ok(notes.length === 8, `${notes.length} recetas`);
  ok(!problems.length, problems.join("; "));
  return `perdidas mid/far: ${notes.join(", ")}`;
});

check("lod.cost", () => {
  ok("recipes" in batch, "sin lote");
  return `tris near/mid/far: ${batch.recipes.map((recipe) =>
    `${recipe.id} ${triangles(recipe)}/${triangles(recipe.detail[0])}/${triangles(recipe.detail[1])}`).join(", ")}`;
});

// --- layout and routes (voxel-layout.ts), with the real recipes ---
const model = (agentId, parentId) => ({ agentId, parentId, roleKey: "", name: agentId, mark: "work", statusText: "",
  timeText: "", tokensText: "", startedAt: 0 });
function layout() {
  const islands = new Map();
  const add = (agentId, parentId, id) => islands.set(agentId, scene.createIsland(islands, model(agentId, parentId), byId.get(id), 0));
  add("main", null, "observatorio");
  const roles = scene.recipeIds.filter((id) => id !== "observatorio");
  roles.forEach((id, i) => add(`hijo-${i}`, "main", id));
  roles.slice(0, 4).forEach((id, i) => add(`nieto-${i}`, `hijo-${i}`, roles[(i + 3) % roles.length]));
  return islands;
}
const radius = ({ halfX, halfZ }) => Math.hypot(halfX, halfZ);

check("layout.spacing", () => {
  const islands = [...layout().values()];
  ok(islands.length === 12, `${islands.length} islas`);
  const gap = Math.min(16, 0.42 * 2 * radius(islands[0].recipe));
  let tightest = Infinity;
  for (let i = 0; i < islands.length; i++) for (let j = i + 1; j < islands.length; j++) {
    const a = islands[i], b = islands[j];
    const slack = a.center.distanceTo(b.center) - radius(a.recipe) - radius(b.recipe) - gap;
    tightest = Math.min(tightest, slack);
    ok(slack >= -1e-9, `${a.model.agentId}/${b.model.agentId} a ${slack.toFixed(2)} del mínimo`);
  }
  return `66 pares, holgura mínima ${tightest.toFixed(2)}`;
});

check("layout.stable", () => {
  const first = layout(), second = layout();
  for (const [id, island] of first) ok(island.center.equals(second.get(id).center), `${id} cambió de centro`);
  const child = first.get("hijo-2");
  const again = scene.createIsland(first, child.model, child.recipe, 999);
  ok(again.center.equals(child.center) && again.born === child.born, "una isla existente cambió de centro");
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
      if (!mesh.indices.length) continue;
      for (const array of [mesh.positions, mesh.normals, mesh.uvs, mesh.surfaces, mesh.occlusion, mesh.indices]) {
        total += array.byteLength;
        ok(arrays.has(array), `${recipe.id}: falta un array`);
      }
    }
    ok(tasks.reduce((n, t) => n + t.bytes, 0) === total, `${recipe.id}: bytes`);
    for (const [i, t] of tasks.entries()) {
      if (t.name === "position") continue;
      const first = tasks.findIndex((o) => o.level === t.level && o.part === t.part);
      ok(tasks[first].name === "position" && first < i, `${recipe.id}: position no va primero`);
    }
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

// Last of the batch: the transfer empties the original buffers.
check("batch.transfer", () => {
  const buffers = scene.meshTransferables(batch);
  ok(new Set(buffers).size === buffers.length, "buffers repetidos");
  ok(buffers.length > 0 && scene.meshTransferables({ error: "x" }).length === 0, `${buffers.length} buffers`);
  const copy = structuredClone(batch, { transfer: buffers });
  ok(buffers.every((buffer) => buffer.byteLength === 0), "quedaron buffers con datos");
  ok(copy.recipes.length === 8 && copy.recipes[0].solid.positions.length > 0, "la copia llegó vacía");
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

process.exit(failed ? 1 : 0);
