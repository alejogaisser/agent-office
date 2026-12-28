#!/usr/bin/env node
// N1: offline layout and overview-framing metrics for ANY repo root, so main (a44cc42, in a worktree) and the N1 branch are
// measured with the same code and the same fixtures. Bundles voxel-layout.ts, voxel-camera.ts, voxel-islands.ts and
// voxel-mesh-batch.ts of that root with esbuild (as test-scene.mjs does) and reads its baked .rle files. A root that does not
// export `hubModels` is treated as legacy: no hubs, every island framed while there are <= 12 (collectFit of a44cc42).
//
//   node scripts/n1-compare.mjs [--root <repo>] [--size 1280x800[,1670x940]]
//
// Prints one JSON document. Per fixture (F-a…F-d, `equipos`) and size: bridges that reach Main, the minimum edge gap between
// islands of different teams (72-point ellipses), the overview pose distance, Main's height in px, the LOD level of every
// island (agents and Main), the islands that end up cropped, the minimum screen distance between label anchors and the bridge
// crossings. For the 200 seeds (F-e): the totals of crossings and waived bridges and the extremes of the rest.
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const root = resolve(option("root", here));
const sizes = option("size", "1280x800").split(",").map((text) => text.split("x").map(Number));

const esbuild = createRequire(join(here, "ui", "package.json"))("esbuild");
const src = (file) => JSON.stringify(join(root, "ui/src/scene", file));
const dir = mkdtempSync(join(tmpdir(), "n1-compare-"));
const entry = join(dir, "entry.ts");
writeFileSync(entry, [
  `export * from ${src("voxel-layout.ts")};`,
  `export { FIELD_OF_VIEW, OVERVIEW_DIRECTION, fitPerspective, islandBounds, islandBox, keepCameraClear } from ${src("voxel-camera.ts")};`,
  // ADR 0057: the level comes from the size of a block; the roots before it had `detailFor`, by the size of the whole island.
  existsSync(join(root, "ui/src/scene/voxel-detail.ts")) ? `export { levelFor } from ${src("voxel-detail.ts")};` : `export { detailFor } from ${src("voxel-islands.ts")};`,
  `export { buildRoleBatch } from ${src("voxel-mesh-batch.ts")};`,
  `export { recipeIds } from ${src("voxel-recipes.ts")};`,
  `export { voxelKinds } from ${src("voxel-materials.ts")};`,
  `export { PerspectiveCamera, Vector3 } from "three";`,
].join("\n"));
const out = join(dir, "scene.mjs");
await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
  nodePaths: [join(root, "ui", "node_modules"), join(here, "ui", "node_modules")], define: { "import.meta.env.DEV": "false" } });
const scene = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });
const { decodeGrid } = await import(pathToFileURL(join(root, "ui/src/scene/baked/grid.mjs")).href);
const { Vector3, PerspectiveCamera } = scene;

const batch = scene.buildRoleBatch(scene.voxelKinds, (id) => decodeGrid(readFileSync(join(root, `ui/src/scene/baked/roles/${id}.rle`))));
if ("error" in batch) throw new Error(batch.error);
const byId = new Map(batch.recipes.map((recipe) => [recipe.id, recipe]));
const legacy = typeof scene.hubModels !== "function";
const roleRecipes = scene.recipeIds.filter((id) => id !== "observatorio" && id !== "plaza");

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
// Fixtures are [id, parent, team] in arrival order. The same ones as scripts/test-scene.mjs.
const FIXTURES = {
  a: [["architect", "main", "software"], ["coder", "main", "software"], ["tester", "coder", "software"]],
  b: [["architect", "main", "software"], ["coder", "main", "software"], ["tester", "main", "software"],
    ["explore", "main", "general"], ["plan", "main", "general"]],
  c: [["discovery", "main", "product"], ["spec", "main", "product"], ["ux", "main", "product"], ["reviewer", "main", "product"],
    ["writer", "main", "content"]],
  d: [["software-architect", "main", "software"], ["software-engineer", "main", "software"],
    ["software-test-engineer", "main", "software"], ["software-debugger", "main", "software"],
    ["software-docs-writer", "main", "software"], ["Explore", "main", "general"], ["general-purpose", "main", "general"],
    ["product-spec", "main", "product"], ["game-programmer", "software-architect", "game"],
    ["software-security-reviewer", "software-engineer", "software"], ["content-writer", "software-test-engineer", "content"]],
  // the DEV fixture `equipos`: software 3, general 2, product 3, content 1 (10 agents)
  equipos: [["architect", "main", "software"], ["engineer", "main", "software"], ["tester", "main", "software"],
    ["Explore", "main", "general"], ["general-purpose", "main", "general"],
    ["discovery", "main", "product"], ["spec", "main", "product"], ["ux", "main", "product"],
    ["content-writer", "main", "content"]],
};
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

const model = (agentId, parentId, team, startedAt = 0) => ({ agentId, parentId, roleKey: "", name: agentId, mark: "work",
  statusText: "", timeText: "", tokensText: "", startedAt, team });
const radius = ({ halfX, halfZ }) => Math.hypot(halfX, halfZ);
const anchorOf = (island) => (legacy ? island.model.parentId : island.anchor);
const isHub = (island) => !legacy && island.model.agentId.startsWith(scene.HUB_PREFIX);

/** Builds the arrival sequence: in N1 each hub is created right before its team's first direct child. */
function build(spec) {
  const islands = new Map(), models = [];
  const mainModel = model("main", null, null);
  islands.set("main", scene.createIsland(islands, mainModel, byId.get("observatorio"), 0));
  const recipeOf = (m) => byId.get(roleRecipes[models.indexOf(m) % roleRecipes.length]);
  spec.forEach(([id, parent, team], i) => {
    const m = model(id, parent, team, i + 1);
    models.push(m);
    if (!legacy) {
      for (const hub of scene.hubModels(mainModel, models)) {
        if (!islands.has(hub.agentId)) islands.set(hub.agentId, scene.createIsland(islands, hub, byId.get("plaza"), 0));
      }
    }
    islands.set(id, scene.createIsland(islands, m, recipeOf(m), 0));
  });
  return { islands, models, mainModel, recipeOf, activeId: spec.at(-1)[0] };
}

const routesOf = (islands) => [...islands.values()].flatMap((island) => {
  const from = islands.get(anchorOf(island) ?? "");
  return from ? [scene.makeRoute(from, island)] : [];
});
const boxHit = (p, island) => Math.abs(p.x - island.center.x) <= island.recipe.halfX && Math.abs(p.z - island.center.z) <= island.recipe.halfZ;
function crossings(islands) {
  let found = 0;
  for (const island of islands.values()) {
    const from = islands.get(anchorOf(island) ?? "");
    if (!from) continue;
    const route = scene.makeRoute(from, island);
    for (const other of islands.values()) if (other !== from && other !== island && route.points.some((p) => boxHit(p, other))) found++;
  }
  return found;
}
const bridgesAtMain = (islands) => [...islands.values()].filter((island) => anchorOf(island) === "main").length;

const rim = (island) => Array.from({ length: 72 }, (_, k) => {
  const a = (k / 72) * 2 * Math.PI;
  return [island.center.x + island.recipe.halfX * Math.cos(a), island.center.z + island.recipe.halfZ * Math.sin(a)];
});
/** Minimum distance between the sampled edges of two islands of different teams (Infinity with one team). */
function minTeamGap(islands) {
  const list = [...islands.values()].filter((island) => island.model.team);
  const edges = new Map(list.map((island) => [island, rim(island)]));
  let best = Infinity;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (list[i].model.team === list[j].model.team) continue;
    for (const [ax, az] of edges.get(list[i])) for (const [bx, bz] of edges.get(list[j])) best = Math.min(best, Math.hypot(ax - bx, az - bz));
  }
  return best;
}

/** The overview of the root: all islands while <= 12 agents; otherwise Main plus the chain of the active one (a44cc42 collectFit). */
function overview(built, aspect, tall) {
  const { islands, activeId } = built;
  const view = scene.OVERVIEW_DIRECTION;
  const speaker = islands.get(activeId)?.center;
  if (!legacy) {
    const points = scene.legacyFitPoints(islands.get("main"), built.models, built.recipeOf, { activeId, focusId: activeId });
    const chosen = scene.chooseOverview({ islands, routes: routesOf(islands), legacy: points, activeId, focusId: activeId, view,
      aspect, tall, speaker });
    return { pose: chosen.pose, rule: chosen.rule, framed: new Set(chosen.ids), overBudget: chosen.overBudget, budget: chosen.budget, everything: chosen.everything };
  }
  let framed = [...islands.values()];
  if (islands.size > 12) {
    const keep = new Set([islands.get("main")]);
    for (let island = islands.get(activeId); island && !keep.has(island); island = islands.get(island.model.parentId ?? "")) keep.add(island);
    framed = [...keep];
  }
  const ids = new Set(framed.map((island) => island.model.agentId));
  const points = framed.flatMap(scene.islandBounds);
  for (const route of routesOf(islands)) if (ids.has(route.from) && ids.has(route.to)) points.push(...route.points);
  return { pose: scene.fitPerspective(points, view, aspect, tall, speaker, false), rule: islands.size > 12 ? "many" : "all",
    framed: ids, overBudget: false };
}

function measure(built, [width, height]) {
  const { islands } = built, aspect = width / height, tall = height >= 680;
  const { pose, rule, framed, overBudget, budget, everything } = overview(built, aspect, tall);
  const camera = new PerspectiveCamera(scene.FIELD_OF_VIEW, aspect, 0.1, 5000);
  camera.position.copy(pose.target).add(pose.offset);
  camera.lookAt(pose.target);
  camera.updateMatrixWorld();
  const project = (p) => { const q = p.clone().project(camera); return [(q.x + 1) * width / 2, (1 - q.y) * height / 2, q.z]; };
  const main = islands.get("main");
  const corners = scene.islandBox(main);
  const ys = [corners.min, corners.max].flatMap((a) => [corners.min, corners.max].flatMap((b) => [corners.min, corners.max]
    .map((c) => project(new Vector3(a.x, b.y, c.z))[1])));
  const focal = height / (2 * Math.tan((scene.FIELD_OF_VIEW / 2) * Math.PI / 180));
  const lod = {}, counts = { near: 0, mid: 0, far: 0 }, cropped = [], hubCropped = [];
  const anchors = [];
  for (const [id, island] of islands) {
    const hub = isHub(island);
    const pixels = focal / Math.max(1, island.center.distanceTo(camera.position));
    const level = scene.levelFor ? scene.levelFor(pixels) : scene.detailFor(pixels * Math.max(...island.recipe.footprint), undefined);
    if (!hub) {
      lod[id] = level;
      counts[["near", "mid", "far"][level]]++;
      const [x, y] = project(new Vector3(island.center.x, island.recipe.top + 1.15, island.center.z));
      // a label off the canvas is not drawn: only the visible ones can crowd each other
      if (x >= 0 && x <= width && y >= 0 && y <= height) anchors.push([x, y]);
    }
    const off = scene.islandBounds(island).some((p) => { const [x, y, z] = project(p); return x < 0 || x > width || y < 0 || y > height || z > 1; });
    if (off) (hub ? hubCropped : cropped).push(id);
  }
  let labelMin = Infinity;
  for (let i = 0; i < anchors.length; i++) for (let j = i + 1; j < anchors.length; j++) {
    labelMin = Math.min(labelMin, Math.hypot(anchors[i][0] - anchors[j][0], anchors[i][1] - anchors[j][1]));
  }
  const round = (n, k = 2) => Number(n.toFixed(k));
  return {
    rule, overBudget, budget: budget === undefined ? null : round(budget), everything: everything == null ? null : round(everything), distance: round(pose.offset.length()), mainDistance: round(pose.target.clone().add(pose.offset).length()), mainPx: round(Math.max(...ys) - Math.min(...ys)),
    lod: counts, lodById: lod, cropped, hubCropped, framed: framed.size, framedIds: [...framed], labelMin: round(labelMin),
  };
}

const result = { root, legacy, fixtures: {}, seeds: {} };
for (const [name, spec] of Object.entries(FIXTURES)) {
  const built = build(spec);
  const { islands } = built;
  const before = scene.layoutStats?.() ?? {};
  result.fixtures[name] = {
    agents: spec.length, hubs: [...islands.values()].filter(isHub).length, bridgesAtMain: bridgesAtMain(islands),
    minTeamGap: Number(minTeamGap(islands).toFixed(2)), crossings: crossings(islands),
    sizes: Object.fromEntries(sizes.map((size) => [size.join("x"), measure(built, size)])),
    stats: before,
    // every agent in turn as the active (and focused) one: the overview depends on it
    sweep: Object.fromEntries(spec.map(([id]) => [id, Object.fromEntries(sizes.map((size) => [size.join("x"), measure({ ...built, activeId: id }, size)]))])),
  };
}
const totals = { crossings: 0, bridgesAtMainMax: 0, bridgesAtMainSum: 0, waivedRuns: 0, distanceSum: 0, distanceMax: 0, overBudget: 0, runs: 0, rules: {} };
for (const seed of SEEDS) {
  const start = scene.layoutStats?.().bridgeWaived ?? 0;
  const built = build(randomSpec(seed));
  const cross = crossings(built.islands);
  totals.crossings += cross;
  if ((scene.layoutStats?.().bridgeWaived ?? 0) !== start) totals.waivedRuns++;
  const atMain = bridgesAtMain(built.islands);
  totals.bridgesAtMainSum += atMain;
  totals.bridgesAtMainMax = Math.max(totals.bridgesAtMainMax, atMain);
  const m = measure(built, sizes[0]);
  totals.distanceSum += m.distance;
  totals.distanceMax = Math.max(totals.distanceMax, m.distance);
  if (m.overBudget) totals.overBudget++;
  totals.rules[m.rule] = (totals.rules[m.rule] ?? 0) + 1;
  totals.runs++;
}
result.seeds = { ...totals, distanceMean: Number((totals.distanceSum / totals.runs).toFixed(2)),
  bridgesAtMainMean: Number((totals.bridgesAtMainSum / totals.runs).toFixed(2)), stats: scene.layoutStats?.() ?? {} };
delete result.seeds.distanceSum;
delete result.seeds.bridgesAtMainSum;
console.log(JSON.stringify(result, null, 2));
