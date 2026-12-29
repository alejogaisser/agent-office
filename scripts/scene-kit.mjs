// ADR 0057: what test-scene.mjs, test-move.mjs and test-mesh.mjs share: the checks, the bundle of ui/src/scene/ with Vite's
// esbuild, the baked grids and the invented worlds (N1's fixtures and the 200 random sequences).
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeGrid } from "../ui/src/scene/baked/grid.mjs";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = false;
export const check = (name, fn) => {
  try {
    const note = fn();
    console.log(`CHECK ${name} ok${note ? ` (${note})` : ""}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
/** The same for what takes its time. */
export const checkLater = async (name, fn) => {
  let done;
  try {
    const note = await fn();
    done = () => note;
  } catch (e) {
    done = () => { throw e; };
  }
  check(name, done);
};
export const ok = (c, msg) => {
  if (!c) throw new Error(msg);
};
export const throwsWith = (fn, message) => {
  try {
    fn();
  } catch (e) {
    ok(e.message === message, `lanzó «${e.message}» (esperado «${message}»)`);
    return;
  }
  throw new Error(`no lanzó «${message}»`);
};

/** Ends the run: exit code 1 if any check failed. */
export const finish = () => process.exit(failed ? 1 : 0);

let esbuild;
try {
  esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
} catch (e) {
  console.error("FAIL esbuild not found in ui/node_modules (Vite no longer brings it?).", e.message);
  process.exit(1);
}
/** Bundles the exports asked for (`{ "voxel-layout.ts": "GAP, support", three: "Vector3" }`; an array of pairs repeats a file; without names it only runs it) and loads them. `define`: more of esbuild's. */
export async function loadScene(entries, define = {}) {
  const dir = mkdtempSync(join(tmpdir(), "test-scene-"));
  try {
    const entry = join(dir, "entry.ts"), out = join(dir, "scene.mjs");
    writeFileSync(entry, Object.entries(entries).map(([file, names]) =>
      `${names ? `export { ${names} } from` : "import"} ${JSON.stringify(file.endsWith(".ts") ? join(root, "ui/src/scene", file) : file)};`).join("\n"));
    await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
      nodePaths: [join(root, "ui", "node_modules")], define: { "import.meta.env.DEV": "false", ...define } });
    return await import(pathToFileURL(out).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const rlePath = (id) => join(root, `ui/src/scene/baked/roles/${id}.rle`);
export const loadGrid = (id) => decodeGrid(readFileSync(rlePath(id)));
/** Deterministic [0, 1) numbers (mulberry32). */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The invented worlds, on the scene of a bundle (createIsland, hubModels, makeRoute, recipeIds) and its recipes by id. */
export function worlds(scene, byId) {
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
  const routesOf = (islands) => [...islands.values()].flatMap((island) => {
    const from = islands.get(island.anchor ?? "");
    return from ? [scene.makeRoute(from, island)] : [];
  });
  return { model, radius, roleRecipes, mainModel, buildFixture, layout, FIXTURES, randomSpec, SEEDS, routesOf };
}
