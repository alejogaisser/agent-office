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
  `export { detailFor, HUB_COARSEST, pickDetail } from ${src("voxel-islands.ts")};`,
  `export { FAN, FRONT_ANGLE, GAP, HUB_PREFIX, RELAY_HUB, RING_STEP, SPARE_COMPASS, TEAM_COMPASS, anchorOf, chooseOverview, clearance, createIsland, gapOf, hubId, hubModels, isHub, layoutStats, legacyFitPoints, makeRoute, pathLegs, support } from ${src("voxel-layout.ts")};`,
  `export { FIELD_OF_VIEW, OVERVIEW_DIRECTION, fitPerspective, hitIsland, islandBox, islandBounds, keepCameraClear } from ${src("voxel-camera.ts")};`,
  `export { PAN_KEY_STEP, PAN_REACH, keyPanDelta, lateralAxis, lateralOnly, limitTarget, panExcess, panRects, panSegments, panZone } from ${src("voxel-pan.ts")};`,
  `export { recipeIds } from ${src("voxel-recipes.ts")};`,
  `export { voxelKinds } from ${src("voxel-materials.ts")};`,
  `export { islandSurfaces } from ${src("voxel-surfaces.ts")};`,
  `export { createVoxelSky } from ${src("voxel-sky.ts")};`,
  `export { createLife } from ${src("voxel-life.ts")};`,
  `export { WIND_AMPLITUDE, islandLift, quantize, worldClocks } from ${src("voxel-motion.ts")};`,
  `export { STAGE_BYTES, stageTasks, takeStage } from ${src("voxel-islands.ts")};`,
  `export { voxelMaterial } from ${src("voxel-materials.ts")};`,
  `export { TRAVEL_HOLD_MAX_MS, TRAVEL_HOLD_MIN_MS, TRAVEL_IN_MS, TRAVEL_OUT_MS, TRAVEL_RISE, TRAVEL_SLIDE, tripHoldStart, tripOffset, tripPhase } from ${src("voxel-travel.ts")};`,
  `export { createCloudVeil } from ${src("voxel-veil.ts")};`,
  `export { layoutJob, layoutSession, worldSignature } from ${src("voxel-preload.ts")};`,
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
      // a team hub never drops to the 4-block cubes (a plain box), and otherwise follows the same rule as an island
      ok(scene.pickDetail(pixels, previous, false, scene.HUB_COARSEST) === 1, `nudo (${pixels}, ${previous}) fuera de mid`);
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

// --- the role batch (voxel-mesh-batch.ts), shared by the worker and the main-thread fallback ---
const batchStart = performance.now();
const batch = scene.buildRoleBatch(voxelKinds, loadGrid);
const batchMs = performance.now() - batchStart;
const byId = new Map("recipes" in batch ? batch.recipes.map((recipe) => [recipe.id, recipe]) : []);

check("batch.roles", () => {
  ok(!("error" in batch), `error: ${batch.error}`);
  ok(batch.recipes.length === 9, `${batch.recipes.length} recetas`);
  ok(JSON.stringify(batch.recipes.map(({ id }) => id)) === JSON.stringify(scene.recipeIds), `orden ${batch.recipes.map(({ id }) => id)}`);
  ok(batch.recipes.every((recipe) => recipe.detail.length === 2 && recipe.solid.indices.length > 0), "receta sin mallas");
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
const model = (agentId, parentId, team = "general", startedAt = 0, mark = "work") => ({ agentId, parentId, roleKey: "", name: agentId,
  mark, statusText: "", timeText: "", tokensText: "", startedAt, team });
const radius = ({ halfX, halfZ }) => Math.hypot(halfX, halfZ);
const roleRecipes = scene.recipeIds.filter((id) => id !== "observatorio" && id !== "plaza");
const mainModel = model("main", null, null);
/** The arrival sequence of `spec`: every hub is created right before its team's first direct child, as the scene does. */
const buildFixture = (spec, mapRecipe = (_, i) => roleRecipes[i % roleRecipes.length]) => {
  const islands = new Map(), models = [];
  islands.set("main", scene.createIsland(islands, mainModel, byId.get("observatorio"), 0));
  spec.forEach(([id, parent, team], i) => {
    const agent = model(id, parent, team, i + 1);
    models.push(agent);
    for (const hub of scene.hubModels(mainModel, models)) {
      if (!islands.has(hub.agentId)) islands.set(hub.agentId, scene.createIsland(islands, hub, byId.get("plaza"), 0));
    }
    islands.set(id, scene.createIsland(islands, agent, byId.get(mapRecipe(id, i)), 0));
  });
  return islands;
};
function layout() {
  const spec = roleRecipes.map((id, i) => [`hijo-${i}`, "main", "general"]);
  roleRecipes.slice(0, 4).forEach((id, i) => spec.push([`nieto-${i}`, `hijo-${i}`, "general"]));
  return buildFixture(spec, (id) => {
    const [kind, n] = id.split("-");
    return kind === "hijo" ? roleRecipes[Number(n)] : roleRecipes[(Number(n) + 3) % roleRecipes.length];
  });
}
const FIXTURES = {
  a: [["architect", "main", "software"], ["coder", "main", "software"], ["tester", "coder", "software"]],
  b: [["architect", "main", "software"], ["coder", "main", "software"], ["tester", "main", "software"],
    ["explore", "main", "general"], ["plan", "main", "general"]],
  c: [["discovery", "main", "product"], ["spec", "main", "product"], ["ux", "main", "product"], ["reviewer", "main", "product"],
    ["writer", "main", "content"]],
  // the DEV fixture `lod` of ui/src/dev/island-preview.ts: 8 direct islands and 3 below the first three
  d: [["software-architect", "main", "software"], ["software-engineer", "main", "software"],
    ["software-test-engineer", "main", "software"], ["software-debugger", "main", "software"],
    ["software-docs-writer", "main", "software"], ["Explore", "main", "general"], ["general-purpose", "main", "general"],
    ["product-spec", "main", "product"], ["game-programmer", "software-architect", "game"],
    ["software-security-reviewer", "software-engineer", "software"], ["content-writer", "software-test-engineer", "content"]],
  // the DEV fixture `equipos`: software 3, general 2, product 3 and a content writer (4 hubs)
  equipos: [["architect", "main", "software"], ["engineer", "main", "software"], ["tester", "main", "software"],
    ["Explore", "main", "general"], ["general-purpose", "main", "general"],
    ["discovery", "main", "product"], ["spec", "main", "product"], ["ux", "main", "product"],
    ["content-writer", "main", "content"]],
};
/** Random sequences with a seed (F-e): up to 16 direct children and 6 grandchildren of up to 6 teams, every arrival in order. */
const TEAMS = ["software", "general", "product", "content", "game", "finance"];
function randomSpec(seed) {
  const next = random(seed);
  const direct = 1 + Math.floor(next() * 16), below = Math.floor(next() * 7);
  const spec = [];
  for (let i = 0; i < direct; i++) spec.push([`d${i}`, "main", TEAMS[Math.floor(next() * TEAMS.length)]]);
  for (let i = 0; i < below; i++) spec.push([`g${i}`, `d${Math.floor(next() * direct)}`, TEAMS[Math.floor(next() * TEAMS.length)]]);
  return spec;
}
const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1);
const centersOf = (islands) => JSON.stringify([...islands].map(([id, i]) => [id, i.center.x, i.center.z]));
const boxHit = (p, island) => Math.abs(p.x - island.center.x) <= island.recipe.halfX && Math.abs(p.z - island.center.z) <= island.recipe.halfZ;
const routesOf = (islands) => [...islands.values()].flatMap((island) => {
  const from = islands.get(island.anchor ?? "");
  return from ? [scene.makeRoute(from, island)] : [];
});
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
const MAIN_VIEW = {
  a: { "1280x800": [435.52, 493.37], "1670x940": [435.52, 579.71] },
  b: { "1280x800": [445.44, 481.53], "1670x940": [445.44, 565.8] },
  c: { "1280x800": [445.44, 481.53], "1670x940": [445.44, 565.8] },
  d: { "1280x800": [586.57, 368.11], "1670x940": [586.57, 432.53] },
  equipos: { "1280x800": [563.27, 382.28], "1670x940": [563.27, 449.18] },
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
  ok(copy.recipes.length === 9 && copy.recipes[0].solid.positions.length > 0, "la copia llegó vacía");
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

// N6: the pan limit (islands and bridges) and the keyboard step (voxel-pan.ts), pure.
const panFixtures = () => [
  ...["a", "b", "c", "d"].map((k) => buildFixture(FIXTURES[k])),
  buildFixture(FIXTURES.equipos),
  ...SEEDS.map((seed) => buildFixture(randomSpec(seed))),
];
check("pan.limit", () => {
  const next = random(606), reach = scene.PAN_REACH;
  const segDist = (s, x, z) => {
    const dx = s.bx - s.ax, dz = s.bz - s.az, len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / len2)) : 0;
    return Math.hypot(x - (s.ax + dx * t), z - (s.az + dz * t));
  };
  const zoneDist = (zone, x, z) => Math.min(
    ...zone.rects.map((r) => Math.hypot(x - Math.min(Math.max(x, r.minX), r.maxX), z - Math.min(Math.max(z, r.minZ), r.maxZ))),
    ...zone.segments.map((seg) => segDist(seg, x, z)));
  let cases = 0, outside = 0;
  const empty = scene.panZone([]);
  for (let i = 0; i < 200; i++) {
    const p = new Vector3((next() - 0.5) * 200, 1 + next(), (next() - 0.5) * 200);
    const q = scene.limitTarget(empty, new Vector3(), p);
    ok(Math.abs(Math.hypot(q.x, q.z) - Math.min(reach, Math.hypot(p.x, p.z))) < 1e-6 && q.y === p.y, "sin islas el límite no es el disco de PAN_REACH");
  }
  panFixtures().forEach((islands, index) => {
    const rects = scene.panZone(islands.values(), routesOf(islands)), start0 = new Vector3(rects.rects[0].minX, 0, rects.rects[0].minZ);
    ok(rects.segments.length > 0 || islands.size < 2, "caso " + index + ": sin tramos de puente");
    const xs = rects.rects.flatMap((r) => [r.minX, r.maxX]).concat(rects.segments.flatMap((q) => [q.ax, q.bx]));
    const zs = rects.rects.flatMap((r) => [r.minZ, r.maxZ]).concat(rects.segments.flatMap((q) => [q.az, q.bz]));
    const x0 = Math.min(...xs) - reach, x1 = Math.max(...xs) + reach, z0 = Math.min(...zs) - reach, z1 = Math.max(...zs) + reach;
    const grid = [];
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) {
      const x = x0 + (x1 - x0) * i / 40, z = z0 + (z1 - z0) * j / 40;
      if (zoneDist(rects, x, z) <= reach) grid.push([x, z]);
    }
    const cell = Math.hypot((x1 - x0) / 40, (z1 - z0) / 40);
    const point = () => new Vector3(x0 - 40 + next() * (x1 - x0 + 80), next() * 10, z0 - 40 + next() * (z1 - z0 + 80));
    for (let n = 0; n < 6; n++) {
      const p = point(), start = point(), at = (v) => scene.panExcess(rects, v);
      cases++;
      const got = scene.limitTarget(rects, start0, p);
      ok(got.y === p.y, "y cambió");
      if (at(p) === 0) {
        ok(got === p || (got.x === p.x && got.z === p.z), `caso ${index}: un punto dentro cambió`);
      } else {
        outside++;
        ok(Math.abs(zoneDist(rects, got.x, got.z) - reach) < 1e-6, `caso ${index}: sale a ${zoneDist(rects, got.x, got.z)} y no a ${reach}`);
        const d = Math.hypot(got.x - p.x, got.z - p.z), best = Math.min(...grid.map(([x, z]) => Math.hypot(x - p.x, z - p.z)));
        ok(best >= d - 1e-6 && best <= d + cell, `caso ${index}: fuerza bruta ${best} contra ${d}`);
      }
      const again = scene.limitTarget(rects, start0, got);
      ok(Math.hypot(again.x - got.x, again.z - got.z) < 1e-6, "aplicarlo dos veces da otra cosa");
      const e = at(start), moved = scene.limitTarget(rects, start, p);
      ok(at(moved) <= e + 1e-6, `caso ${index}: el exceso subió de ${e} a ${at(moved)}`);
      const twice = scene.limitTarget(rects, start, moved);
      ok(Math.hypot(twice.x - moved.x, twice.z - moved.z) < 1e-6 && moved.y === p.y, "con prev afuera: no es idempotente");
    }
  });
  return `${cases} puntos (${outside} fuera) sobre F-a…F-d, equipos y ${SEEDS.length} semillas, y el disco sin islas`;
});

// N6: the zone stays connected: from Main, steps of limitTarget towards the centre of each island along its chain of anchors reach it.
check("pan.connected", () => {
  const STEP = 10;
  let islandsChecked = 0, worst = 0, worstId = "";
  panFixtures().forEach((islands, index) => {
    const zone = scene.panZone(islands.values(), routesOf(islands)), main = islands.get("main");
    if (!main) return;
    for (const island of islands.values()) {
      if (island === main) continue;
      const chain = [];
      for (let at = island; at; at = islands.get(at.anchor ?? "")) chain.unshift(at);
      ok(chain[0] === main, `caso ${index}: ${island.model.agentId} no cuelga de Main`);
      let cur = new Vector3(main.center.x, 0, main.center.z), steps = 0, path = 0, last = main;
      for (const hop of chain.slice(1)) {
        path += Math.hypot(hop.center.x - last.center.x, hop.center.z - last.center.z);
        last = hop;
      }
      const limit = Math.ceil(path / STEP) + 2 * chain.length;
      for (const hop of chain.slice(1)) {
        const goal = new Vector3(hop.center.x, 0, hop.center.z);
        for (let guard = 0; guard < 400 && cur.distanceTo(goal) > 1e-6 && steps <= limit; guard++) {
          const toward = goal.clone().sub(cur), len = toward.length();
          const next = cur.clone().addScaledVector(toward, Math.min(STEP, len) / len);
          const moved = scene.limitTarget(zone, cur, next);
          ok(scene.panExcess(zone, moved) <= 1e-6, `caso ${index}: sale de la zona`);
          cur = moved;
          steps++;
        }
      }
      ok(cur.distanceTo(new Vector3(island.center.x, 0, island.center.z)) < 1e-6 && steps <= limit,
        `caso ${index}: ${island.model.agentId} sin llegar en ${limit} pasos (${steps}, a ${cur.x.toFixed(1)},${cur.z.toFixed(1)})`);
      if (steps / limit > worst) { worst = steps / limit; worstId = `${island.model.agentId} ${steps}/${limit}`; }
      islandsChecked++;
    }
  });
  return `${islandsChecked} islas alcanzadas desde Main en pasos de ${STEP} celdas; peor ${worstId}`;
});

check("pan.keys", () => {
  let cases = 0;
  for (let a = 0; a < 8; a++) for (const d of [12, 70, 300]) {
    const target = new Vector3(5, 2, -7), az = a * Math.PI / 4, el = 0.6;
    const position = target.clone().add(new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(d));
    const left = scene.keyPanDelta("ArrowLeft", position, target), right = scene.keyPanDelta("ArrowRight", position, target);
    const cam = new PerspectiveCamera();
    cam.position.copy(position);
    cam.lookAt(target);
    cam.updateMatrixWorld();
    const screenRight = new Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    ok(Math.abs(right.length() - scene.PAN_KEY_STEP * d) < 1e-9 && Math.abs(left.length() - scene.PAN_KEY_STEP * d) < 1e-9, "paso distinto de PAN_KEY_STEP · distancia");
    ok(right.clone().add(left).length() < 1e-9, "izquierda y derecha no se anulan");
    ok(Math.abs(right.y) < 1e-12 && Math.abs(left.y) < 1e-12, "el paso no es horizontal");
    ok(right.clone().normalize().dot(screenRight.clone().setY(0).normalize()) > 1 - 1e-9, "Derecha no apunta a la derecha de pantalla");
    for (const key of ["ArrowUp", "ArrowDown", "Home", "+", "a"]) ok(scene.keyPanDelta(key, position, target).length() === 0, `${key} da un paso`);
    cases++;
  }
  return `${cases} combinaciones de azimut y distancia`;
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
  const upload = (bytes) => ({ kind: "upload", recipe: "estudio", level: 0, part: 0, name: "position", array: new Float32Array(bytes / 4), bytes });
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

process.exit(failed ? 1 : 0);
