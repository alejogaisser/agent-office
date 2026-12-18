#!/usr/bin/env node
// F10: pure tests of the animation (no browser). Bundles ui/src/motion-prefs.ts and ui/src/scene/voxel-motion.ts with
// Vite's esbuild (as test-roles.mjs) and checks them; later sessions add their cases here (float.*, route.lift,
// spots.edge, sink.*). Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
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

// AC8: no colour of the animation modules is red (hue in [330°, 20°] with saturation ≥ 0.35). Modules that do not
// exist yet (F10b–d) are skipped and counted.
check("palette.nored", () => {
  const files = ["voxel-life.ts", "voxel-agents.ts", "voxel-events.ts"].map((f) => join(root, "ui/src/scene", f));
  const present = files.filter((f) => existsSync(f));
  const reds = [];
  for (const file of present) {
    for (const [, hex] of readFileSync(file, "utf8").matchAll(/(?:0x|#)([0-9a-fA-F]{6})\b/g)) {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      const l = (max + min) / 2;
      const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
      let h = 0;
      if (d) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
      h = (h + 360) % 360;
      if ((h >= 330 || h <= 20) && s >= 0.35) reds.push(`${file.split("/").pop()} #${hex}`);
    }
  }
  ok(!reds.length, `rojos: ${reds.join(", ")}`);
  return `${present.length}/${files.length} módulos`;
});

process.exit(failed ? 1 : 0);
