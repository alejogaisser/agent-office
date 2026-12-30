// ADR 0057: what the Node tests of the scene share: the checks (and `--parts`, to run them shared out), the bundle of ui/src/scene/ with Vite's
// esbuild, the baked grids and the invented worlds (N1's fixtures and the 200 random sequences).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeGrid } from "../ui/src/scene/baked/grid.mjs";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = false;

// With `--parts=N` a suite that calls `inParts` runs N times at once, and each check is done by the first run that gets to it:
// it takes the file of its number in `shared`. All the runs go by all the checks in the same order, so none is left out.
const shared = process.env.CHECK_PARTS, passed = [], done = [], mine = new Set();
let apart = [];
const partFile = (kind, k) => join(shared, `${kind}-${k}.json`);
/** The number of this check if it is for this run, or -1. */
function take(name) {
  const k = passed.push(name) - 1;
  if (!shared) return k;
  if (apart.some((names) => names.includes(name) && names.some((other) => mine.has(other)))) return -1;
  try {
    writeFileSync(partFile("taken", k), "", { flag: "wx" });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    return -1;
  }
  mine.add(name);
  return k;
}
const lineOf = (name, { note, error }) => error === undefined ? `CHECK ${name} ok${note ? ` (${note})` : ""}` : `FAIL ${name}: ${error}`;
/** Does check `k`; `piece`: the check it is a piece of, when it is one. */
function settle(k, name, fn, piece) {
  const result = { name, piece };
  try {
    result.note = fn();
  } catch (e) {
    failed = true;
    result.error = e.message;
  }
  if (!shared) return console.log(lineOf(name, result));
  writeFileSync(partFile("done", k), JSON.stringify(result));
  done.push(k);
}
export const check = (name, fn) => {
  const k = take(name);
  if (k >= 0) settle(k, name, fn);
};
/** The same for what takes its time. */
export const checkLater = async (name, fn) => {
  const k = take(name);
  if (k < 0) return;
  let done;
  try {
    const note = await fn();
    done = () => note;
  } catch (e) {
    done = () => { throw e; };
  }
  settle(k, name, done);
};
/** A long check that is the same thing on each of `items`, whose note is `lead` and theirs: the runs of `--parts` share them out. */
export const checkEach = (name, lead, items, fn) => {
  if (!shared) return check(name, () => lead + items.map((item) => fn(item)).join("; "));
  items.forEach((item, i) => {
    const each = `${name} (${i + 1} de ${items.length})`, k = take(each);
    if (k >= 0) settle(k, each, () => fn(item), { name, lead, last: i === items.length - 1 });
  });
};
/**
 * For a suite to accept `--parts=N` (2 to 8; without it nothing changes). It goes before its first check. `alone`: lists of checks
 * that are not done by the same run, because one of them spoils what the others read.
 */
export async function inParts(alone = []) {
  apart = alone;
  const option = process.argv.slice(2).find((arg) => arg.startsWith("--parts"));
  if (shared || !option) return;
  const count = Number(option.split("=")[1]);
  if (!Number.isInteger(count) || count < 2 || count > 8) {
    console.error(`FAIL ${option}: es --parts=N, con N de 2 a 8`);
    process.exit(1);
  }
  const dir = mkdtempSync(join(tmpdir(), "test-parts-")), problems = [], read = (kind, k) => {
    const file = join(dir, `${kind}-${k}.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  };
  try {
    const codes = await Promise.all(Array.from({ length: count }, (_, part) => new Promise((done) => {
      const run = spawn(process.execPath, [process.argv[1]], { stdio: "inherit", env: { ...process.env, CHECK_PARTS: dir, CHECK_PART: String(part) } });
      run.on("error", (e) => done(e.message));
      run.on("close", (code) => done(code));
    })));
    const lists = codes.map((_, part) => read("passed", part)), whole = lists.filter(Boolean).sort((a, b) => b.length - a.length)[0] ?? [];
    lists.forEach((list, part) => {
      if (!list) problems.push(`la parte ${part + 1} no terminó (salida ${codes[part]})`);
      else if (list.join("\n") !== whole.join("\n")) problems.push(`la parte ${part + 1} no pasó por las mismas comprobaciones`);
    });
    // each one was done once: the lists of what each run did have, together, every number and none twice
    const each = codes.map((_, part) => read("mine", part) ?? []), all = each.flat().sort((a, b) => a - b);
    if (!whole.length || all.length !== whole.length || all.some((k, i) => k !== i)) problems.push(`se hicieron ${all.length} de ${whole.length}`);
    let lines = 0, pieces = [];
    whole.forEach((name, k) => {
      const result = read("done", k), { piece } = result ?? {};
      if (result?.name !== name) return problems.push(`${name} no se hizo`);
      if (result.error !== undefined) failed = true;
      if (piece) pieces.push(result);
      if (piece && !piece.last) return;
      const wrong = pieces.find(({ error }) => error !== undefined);
      console.log(piece ? lineOf(piece.name, wrong ?? { note: piece.lead + pieces.map(({ note }) => note).join("; ") }) : lineOf(name, result));
      pieces = [];
      lines++;
    });
    for (const problem of problems) console.log(`FAIL parts: ${problem}`);
    if (problems.length || codes.some((code) => code !== 0)) failed = true;
    else console.log(`PARTS ${lines} comprobaciones, cada una una vez (${each.map((list) => list.length).join(" + ")} de ${whole.length} partes)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}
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
export const finish = () => {
  if (shared) {
    writeFileSync(partFile("mine", process.env.CHECK_PART), JSON.stringify(done));
    writeFileSync(partFile("passed", process.env.CHECK_PART), JSON.stringify(passed));
  }
  process.exit(failed ? 1 : 0);
};

let esbuild;
try {
  esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
} catch (e) {
  console.error("FAIL esbuild not found in ui/node_modules (Vite no longer brings it?).", e.message);
  process.exit(1);
}
/** Bundles the exports asked for (`{ "voxel-layout.ts": "GAP, support", three: "Vector3" }`; an array of pairs repeats a file; without names it only runs it) and loads them. `define`: more of esbuild's. `from`: another folder with the code of ui/. */
export const loadScene = async (entries, define = {}, from = root) => (await loadScenes(1, entries, define, from))[0];
/** The same `count` times: each one is new, and shares nothing with the others. */
export async function loadScenes(count, entries, define = {}, from = root) {
  const dir = mkdtempSync(join(tmpdir(), "test-scene-"));
  try {
    const entry = join(dir, "entry.ts"), out = join(dir, "scene.mjs");
    writeFileSync(entry, Object.entries(entries).map(([file, names]) =>
      `${names ? `export { ${names} } from` : "import"} ${JSON.stringify(file.endsWith(".ts") ? join(from, "ui/src/scene", file) : file)};`).join("\n"));
    await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
      nodePaths: [join(root, "ui", "node_modules")], define: { "import.meta.env.DEV": "false", ...define } });
    const scenes = [];
    for (let i = 0; i < count; i++) scenes.push(await import(`${pathToFileURL(out).href}?${i}`));
    return scenes;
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
