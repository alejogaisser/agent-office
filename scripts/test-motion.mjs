#!/usr/bin/env node
// F10: pure tests of the animation (no browser). Bundles ui/src/motion-prefs.ts and ui/src/scene/voxel-motion.ts with
// Vite's esbuild (as test-roles.mjs) and checks them; later sessions add their cases here (float.*, route.lift,
// spots.edge, sink.*). F10c adds the agents' pure parts (voxel-agents.ts, three bundled in). Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-motion.mjs        (or `npm run test:motion` from ui/)
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

let esbuild;
try {
  esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
} catch (e) {
  console.error("FAIL esbuild not found in ui/node_modules (Vite no longer brings it?).", e.message);
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "test-motion-"));
const entry = join(dir, "entry.ts");
writeFileSync(entry, [
  `export * from ${JSON.stringify(join(root, "ui/src/scene/voxel-motion.ts"))};`,
  `export { parseMotion, parseMotionQuery, MOTION_DEFAULTS } from ${JSON.stringify(join(root, "ui/src/motion-prefs.ts"))};`,
  `export * from ${JSON.stringify(join(root, "ui/src/scene/voxel-agents.ts"))};`,
  `export { meshRecipeData } from ${JSON.stringify(join(root, "ui/src/scene/voxel-mesh.ts"))};`,
  `export { recipeFromBlocks } from ${JSON.stringify(join(root, "ui/src/scene/voxel-recipes.ts"))};`,
  `export { voxelKinds } from ${JSON.stringify(join(root, "ui/src/scene/voxel-materials.ts"))};`,
].join("\n"));
const out = join(dir, "motion.mjs");
// motion-prefs.ts reads storage and the query at load: stub the browser globals it touches.
globalThis.window ??= { localStorage: { getItem: () => null, setItem: () => {} } };
globalThis.location ??= { search: "" };
await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error",
  define: { "import.meta.env.DEV": "false" } });
const motion = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const defaults = { world: true, agents: true, autoOrbit: false };

check("prefs.defaults", () => {
  ok(same(motion.MOTION_DEFAULTS, defaults), `defaults=${JSON.stringify(motion.MOTION_DEFAULTS)}`);
  for (const raw of [null, undefined, "", "{mal", "42", "null", "[]", '"world"']) {
    ok(same(motion.parseMotion(raw), defaults), `${JSON.stringify(raw)} → ${JSON.stringify(motion.parseMotion(raw))}`);
  }
});

check("prefs.per-key", () => {
  const parsed = motion.parseMotion('{"world":false,"agents":"no","autoOrbit":true,"extra":1}');
  ok(same(parsed, { world: false, agents: true, autoOrbit: true }), JSON.stringify(parsed));
});

check("prefs.query", () => {
  const parsed = motion.parseMotionQuery("world0,agents0,orbit1");
  ok(same(parsed, { world: false, agents: false, autoOrbit: true }), JSON.stringify(parsed));
  ok(same(motion.parseMotionQuery("orbit1"), { world: true, agents: true, autoOrbit: true }), "orbit1 solo");
});

check("quantize", () => {
  for (const [t, q] of [[0, 0], [1 / 12, 1 / 12], [0.999, 11 / 12], [10.003, 10], [9.997, 9 + 11 / 12]]) {
    ok(Math.abs(motion.quantize(t) - q) < 1e-9, `quantize(${t})=${motion.quantize(t)} (esperado ${q})`);
  }
  // ±3 ms of fake-clock drift lands on the same step away from the edges.
  ok(motion.quantize(45.043) === motion.quantize(45.040), "deriva de 3 ms cambia el paso");
});

check("orbit.angle", () => {
  ok(motion.autoOrbitAngle(10, 0) === 10, "sin tiempo no gira");
  ok(Math.abs(motion.autoOrbitAngle(10, 10000) - 40) < 1e-9, `10 s → ${motion.autoOrbitAngle(10, 10000)}`);
  ok(motion.autoOrbitAngle(10, -500) === 10, "tiempo negativo gira");
  return "3°/s";
});

// F10b · AC16: the float. Ids of `--fixture lod` (Main and its 11 role islands).
const lodIds = ["main", ...["software-architect", "software-engineer", "software-test-engineer", "software-debugger",
  "software-docs-writer", "Explore", "general-purpose", "product-spec", "game-programmer", "software-security-reviewer",
  "content-writer"].map((role) => `role:${role}`)];

check("float.period", () => {
  const periods = lodIds.map((id) => motion.floatPeriod(id));
  ok(periods.every((p) => p >= 6 && p <= 10), `periodos fuera de [6, 10]: ${periods.map((p) => p.toFixed(2)).join(", ")}`);
  const phases = lodIds.map((id) => motion.hash01(id + "φ").toFixed(4));
  ok(new Set(phases).size === lodIds.length, `fases repetidas: ${phases.join(", ")}`);
  ok(new Set(periods.map((p) => p.toFixed(4))).size === lodIds.length, "periodos repetidos");
  return `${Math.min(...periods).toFixed(2)}–${Math.max(...periods).toFixed(2)} s`;
});

check("float.lift", () => {
  for (const id of lodIds) {
    let min = Infinity, max = -Infinity;
    for (let t = 0; t <= 10; t += 1 / 12) {
      const y = motion.islandLift(id, motion.quantize(t + 1e-9), true);
      ok(Math.abs(y) <= motion.FLOAT_AMPLITUDE + 1e-6, `${id} lift=${y} a t=${t}`);
      min = Math.min(min, y);
      max = Math.max(max, y);
    }
    ok(max - min >= 0.2, `${id} recorrió ${(max - min).toFixed(3)} en 10 s`);
  }
  // Off is exactly 0 at any phase (phase is 0 without the ambient, and floatLift(0) is not 0).
  ok(lodIds.every((id) => motion.islandLift(id, 0, false) === 0 && motion.islandLift(id, 37.5, false) === 0), "apagado no da 0");
  ok(lodIds.some((id) => motion.floatLift(id, 0) !== 0), "floatLift(0) es 0 para todas: el caso «apagado» no se distingue");
  const signs = lodIds.slice(0, 7).map((id) => Math.sign(motion.floatLift(id, 45)));
  ok(signs.includes(1) && signs.includes(-1), `mismo signo en las 7 primeras a 45 s: ${signs.join(",")}`);
});

check("route.lift", () => {
  const n = 9, from = 0.21, to = -0.17;
  const values = Array.from({ length: n }, (_, i) => motion.routeLift(i, n, from, to));
  ok(Math.abs(values[0] - from) < 1e-9 && Math.abs(values[n - 1] - to) < 1e-9, `extremos ${values[0]}, ${values[n - 1]}`);
  for (let i = 1; i < n - 1; i++) {
    ok(Math.abs(values[i] - (from + (to - from) * i / (n - 1))) < 1e-9, `punto ${i} no interpola: ${values[i]}`);
  }
  ok(motion.routeLift(0, 1, 0.1, 0.2) === 0.1, "ruta de un punto");
});

check("wind.kinds", () => {
  const kinds = motion.WIND_KINDS.join(", ");
  ok(kinds === "leaves, cherry, goldleaf, moss, hedge, flowers, wheat", kinds);
  ok(motion.WIND_AMPLITUDE > 0 && motion.WIND_AMPLITUDE <= 0.15, `amplitud ${motion.WIND_AMPLITUDE}`);
  ok(Math.abs(motion.windSway(3, 4, 1.3)) <= motion.WIND_AMPLITUDE + 1e-9, "sway pasa la amplitud");
  ok(motion.windSway(0, 0, 0) === 0 && motion.windSway(1, 0, 0) !== motion.windSway(0, 3, 0), "sway no depende de la celda");
  return kinds;
});

// F10c · AC26 and decision 8: the agents' spots, loop and state, on synthetic recipes.
const synthetic = (kind, half = 4, layers = 5) => {
  const blocks = [];
  for (let x = -half; x <= half; x++) for (let z = -half; z <= half; z++) for (let y = -layers; y < 0; y++) {
    blocks.push({ x, y, z, kind: y === -1 ? kind : "earth" });
  }
  return motion.meshRecipeData(motion.recipeFromBlocks("refugio", blocks), motion.voxelKinds);
};

check("spots.edge", () => {
  // No walkable top (leaves only): one spot on top of the middle column, and the character stands still there.
  const recipe = synthetic("leaves");
  const { cells, spots } = motion.agentSpots(recipe, 7);
  ok(spots.length === 1, `${spots.length} puestos`);
  ok(spots[0].x === 0 && spots[0].z === 0 && spots[0].y === recipe.top, `puesto ${JSON.stringify(spots[0])} (tope ${recipe.top})`);
  const loop = motion.walkLoop(cells, spots, 7);
  const poses = [0, 3.5, 11, 47.25].map((t) => {
    const sample = motion.loopSample(loop, t, true);
    ok(!sample.moving && sample.x === 0 && sample.z === 0 && sample.y === recipe.top, `t=${t} ${JSON.stringify(sample)}`);
    return JSON.stringify(motion.agentPose(motion.AGENT_STYLES.refugio,
      { state: "walk", bang: false, sample, t, live: true, seed: 7, roams: false }).parts);
  });
  ok(new Set(poses).size === 1, "con un puesto la pose cambia con el tiempo");
  return "1 puesto en el tope central, quieto";
});

check("spots.walk", () => {
  // A flat 9x9 grass top: up to 4 distinct spots on it, and the loop never leaves the walkable cells.
  const recipe = synthetic("grass");
  const { cells, spots } = motion.agentSpots(recipe, 3);
  ok(cells.size === 81, `${cells.size} celdas caminables (esperado 81)`);
  ok(spots.length >= 2 && spots.length <= motion.MAX_SPOTS, `${spots.length} puestos`);
  ok(new Set(spots.map((s) => `${s.x},${s.z}`)).size === spots.length, "puestos repetidos");
  const loop = motion.walkLoop(cells, spots, 3);
  ok(loop.period > 0, `periodo ${loop.period}`);
  let moving = 0, travelled = 0, last = null;
  for (let t = 0; t < loop.period; t += 1 / 12) {
    const s = motion.loopSample(loop, motion.quantize(t + 1e-9), true);
    ok(cells.has(`${Math.round(s.x)},${Math.round(s.z)}`), `t=${t.toFixed(2)} fuera de las celdas: ${s.x},${s.z}`);
    if (s.moving) moving++;
    if (last) travelled += Math.hypot(s.x - last.x, s.z - last.z);
    last = s;
  }
  ok(moving > 0, "nunca camina");
  const speed = travelled / (moving / 12);
  ok(Math.abs(speed - motion.AGENT_SPEED) < 0.15, `velocidad ${speed.toFixed(2)} celdas/s`);
  const still = motion.loopSample(loop, 12.5, false);
  ok(still.x === spots[0].x && still.z === spots[0].z && !still.moving, "apagado no queda en el primer puesto");
  return `${spots.length} puestos, periodo ${loop.period.toFixed(1)} s, ${speed.toFixed(2)} celdas/s`;
});

check("agents.state", () => {
  const cases = [
    [{ mark: "work", statusText: "En ejecución" }, "walk", false],
    [{ mark: "wait", statusText: "En espera" }, "sit", true],
    [{ mark: "wait", statusText: "Inactivo" }, "sit", false],
    [{ mark: "wait", statusText: "Con error" }, "sit", false],
    [{ mark: "done", statusText: "Terminó" }, "sleep", false],
  ];
  for (const [model, state, bang] of cases) {
    const got = motion.agentState(model);
    ok(got.state === state && got.bang === bang, `${JSON.stringify(model)} → ${JSON.stringify(got)}`);
  }
  // The bouncing «!» takes several heights while live and holds one when still.
  const sample = { x: 0, y: 0, z: 0, heading: 0, moving: false, travelled: 0 };
  const style = motion.AGENT_STYLES.observatorio;
  const heights = new Set([0, 0.25, 0.5, 0.75].map((t) => motion.agentPose(style, { state: "sit", bang: true, sample, t, live: true, seed: 1 }).bangY));
  const held = new Set([0, 0.25, 0.5].map((t) => motion.agentPose(style, { state: "sit", bang: true, sample, t, live: false, seed: 1 }).bangY));
  ok(heights.size >= 2 && held.size === 1, `«!» vivo ${heights.size} alturas, quieto ${held.size}`);
  return `${cases.length} casos`;
});

// AC8: no colour of the animation modules is red (hue in [330°, 20°] with saturation ≥ 0.35). Modules that do not
// exist yet (F10b–d) are skipped and counted.
function isRed(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  h = (h + 360) % 360;
  return (h >= 330 || h <= 20) && s >= 0.35;
}

check("palette.nored", () => {
  const files = ["voxel-life.ts", "voxel-agents.ts", "voxel-events.ts"].map((f) => join(root, "ui/src/scene", f));
  const present = files.filter((f) => existsSync(f));
  const reds = [];
  for (const file of present) {
    for (const [, hex] of readFileSync(file, "utf8").matchAll(/(?:0x|#)([0-9a-fA-F]{6})\b/g)) {
      if (isRed(hex)) reds.push(`${file.split("/").pop()} #${hex}`);
    }
  }
  // The characters' tones as the scene uses them (every style, skin and hair).
  for (const tone of motion.AGENT_TONES) {
    const hex = tone.toString(16).padStart(6, "0");
    if (isRed(hex)) reds.push(`AGENT_TONES #${hex}`);
  }
  ok(!reds.length, `rojos: ${reds.join(", ")}`);
  return `${present.length}/${files.length} módulos, ${motion.AGENT_TONES.length} tonos de personajes`;
});

process.exit(failed ? 1 : 0);
