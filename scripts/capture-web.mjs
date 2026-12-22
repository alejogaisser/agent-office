#!/usr/bin/env node
// Deterministic screenshots of the island scene, from `vite dev`, for the agent (and humans) to look at.
//
//   node scripts/capture-web.mjs --fase f<n>|fixes[a-z]|n<n> [--pose hero,overview,main-close,island-close] [--at 45000]
//     [--island-test 1 | --fixture lod|equipos | --kit 1 | --role <id>] [--labels 0] [--sky dia|atardecer] [--ambient 1]
//     [--frames N --step ms] [--motion world=0,agents=0,orbit=1]
//
// fixes-a: `--fase fixes[a-z]?` is accepted too; the metrics line adds `boot=<source>` (worker, main or the failed state:
// a silent main-thread fallback must not pass for a good capture) and `cam=x,y,z` (the camera position, 2 decimals).
// fixes-b: the metrics line adds `waterFog=` (the share of the fog the water takes: 1 by day, less at dusk).
// F10a: `--frames N` (1..60, one pose only) takes N frames from --at every `--step` ms (1..5000, default 250) without
// waiting for the scene to settle and with the ambient on (no `qa-ambient=0`), writes <name>-<pose>-seq-NN.png and a
// contact sheet <name>-<pose>-seq.png (cells of 426x266, 3 columns up to 6 frames, else 4), assembled in the same
// Chromium with page.setContent, and prints `seq sha256=<hex>`. `--motion` maps to `&motion=world0,agents0,orbit1`.
// F9: `--sky atardecer` loads the sunset theme (`&sky=atardecer`) and writes <fase>-atardecer-<pose>.png; the default
// is the day theme (`--sky dia`, plain names). The capture passes `qa-ambient=0` so the scene draws nothing at rest
// (cheaper, same pixels: `phase` still follows the fake clock); `--ambient 1` drops it. The metrics line adds
// `atmosphere`, `accentPct` and `ambientLive`.
// F8: `--role <id>` loads the isolated role view (`island=role&role=<id>&labels=0`, one island in Main's slot, no labels)
// and writes <fase>-role-<id>-<pose>.png. `--labels 0` hides the labels in any mode and adds the suffix `-nolabels`.
// N7: `--fixture viaje` (scene alone, four sessions: 0 Uno, 1 lod, 2 equipos, 3 grande) takes `--session k` (default 1) and
// `--travel k` (loads session --session, flies to k on the fake clock — the direction is the one of the index, wrapped
// modulo 4 — and waits for the trip to end; with `--frames` the flight is what the sheet shows, one frame every --step).
// `--pin <ms>` makes the picture be taken at exactly --at + <ms> of fake time, by a forced redraw, whatever path led
// there (a direct load and a trip give the same pixels). `--canvas 1` shoots only the canvas (names get `-canvas`).
// Method: Playwright with a fake clock (page.clock): install, pauseAt, fastForward to --at ms of the fixture script,
// then runFor until the scene settles. Date.now, performance.now, timers and requestAnimationFrame are all fake, so the
// same frame comes out byte for byte. Also fixed: viewport 1280x800 at DPR 1, UTC, es-AR, CSS animations disabled, and a
// real-time wait for the fixture to load before the clock jumps. Hashes hold for the same machine and Chromium only.
// Output: target/qa-visual/<fase>-<pose>.png and one metrics line per pose on stdout. `buildMs` is 0 (frozen clock).
// Vite: reuses one already answering on http://localhost:5173/, or starts one and stops it on exit.
// Playwright is not in ui/package.json: it is resolved with createRequire (never run `playwright install`).
//
// Exit codes: 0 ok, 2 bad arguments, 3 scene not ready or not settled, 4 no WebGL, 5 page errors,
//             6 Playwright missing, 7 vite not available.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const POSES = ["hero", "overview", "main-close", "island-close"];
const PORT = 5173;
const base = `http://localhost:${PORT}`;
const T0 = Date.parse("2026-12-17T12:00:00Z");
const ROLES = ["estudio", "taller", "banco", "radar", "archivo", "puesto", "refugio", "plaza"];
const USAGE = "uso: node scripts/capture-web.mjs --fase f<n>|fixes[a-z]|n<n> [--pose hero,overview,main-close,island-close] [--at 45000] [--island-test 1 | --fixture lod | --kit 1 | --role <id>] [--labels 0] [--sky dia|atardecer] [--ambient 1] [--frames 1..60 --step 1..5000] [--motion world=0,agents=0,orbit=1] [--stage all] [--fixture viaje --session 0..3 --travel 0..3 --pin ms] [--canvas 1]";
const CELL = { width: 426, height: 266 };
/** F10d: `--frames` plays this many ms before --at on the fake clock instead of jumping (see capturePage). */
const LEAD = 12000;
/** F10d: the animation-frame grid of `--frames` (ms of fake time). */
const TICK = 16;

function usage(msg) {
  if (msg) process.stderr.write(`${msg}\n`);
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}

// --- arguments (validated before opening anything) ---
const argv = process.argv.slice(2);
const known = new Set(["--fase", "--pose", "--at", "--island-test", "--fixture", "--kit", "--role", "--labels", "--sky", "--ambient", "--frames", "--step", "--motion", "--stage", "--session", "--travel", "--pin", "--canvas"]);
const values = new Map();
for (let i = 0; i < argv.length; i++) {
  if (!known.has(argv[i])) usage(`argumento desconocido: ${argv[i]}`);
  const v = argv[i + 1];
  if (v === undefined || v.startsWith("--")) usage(`falta el valor de ${argv[i]}`);
  values.set(argv[i], v);
  i++;
}
const fase = values.get("--fase");
if (!fase || !/^(f\d+[a-z]?|fixes[a-z]?|n\d+)$/.test(fase)) usage("--fase es obligatoria y tiene la forma f<n>, fixes<x> o n<n>, por ejemplo f0, fixesa o n1");
const atText = values.get("--at") ?? "45000";
if (!/^\d+$/.test(atText)) usage("--at es un entero de milisegundos >= 0");
const at = Number(atText);
const testSeed = values.get("--island-test");
const fixture = values.get("--fixture") ?? "islas";
if (!["islas", "lod", "equipos", "viaje"].includes(fixture) || (testSeed && values.has("--fixture"))) {
  usage("--fixture admite islas, lod, equipos o viaje y no se combina con --island-test");
}
// N7: the trip fixture options
const indexOf = (name) => {
  const text = values.get(name);
  if (text !== undefined && !/^[0-3]$/.test(text)) usage(`${name} es un entero entre 0 y 3`);
  return text === undefined ? undefined : Number(text);
};
const session = indexOf("--session");
const travelTo = indexOf("--travel");
if ((session !== undefined || travelTo !== undefined) && fixture !== "viaje") usage("--session y --travel solo van con --fixture viaje");
const from = session ?? 1;
const pinText = values.get("--pin");
if (pinText !== undefined && !/^\d+$/.test(pinText)) usage("--pin es un entero de milisegundos >= 0");
const pin = pinText === undefined ? undefined : Number(pinText);
if (pin !== undefined && values.has("--frames")) usage("--pin no se combina con --frames");
const canvasValue = values.get("--canvas");
if (canvasValue !== undefined && canvasValue !== "1") usage("--canvas admite solo el valor 1");
const canvasOnly = canvasValue === "1";
/** N7: the direction of a trip from session `from` to `to`: +1 to a later one, -1 to an earlier one, wrapping modulo 4. */
const tripDir = (a, b) => ((b - a + 4) % 4 === 3 ? -1 : 1);
if (testSeed !== undefined && (!/^[1-9]\d*$/.test(testSeed) || Number(testSeed) > 0xffffffff)) {
  usage("--island-test requiere una semilla entre 1 y 4294967295");
}
const kitValue = values.get("--kit");
if (kitValue !== undefined && kitValue !== "1") usage("--kit admite solo el valor 1");
const kit = kitValue === "1";
if (kit && (testSeed !== undefined || values.has("--fixture"))) usage("--kit no se combina con --island-test ni con --fixture");
const role = values.get("--role");
if (role !== undefined && !ROLES.includes(role)) usage(`--role admite ${ROLES.join(", ")} (recibido ${role})`);
if (role !== undefined && (testSeed !== undefined || values.has("--fixture") || kit)) {
  usage("--role no se combina con --island-test, --fixture ni --kit");
}
const labelsValue = values.get("--labels");
if (labelsValue !== undefined && labelsValue !== "0") usage("--labels admite solo el valor 0");
const noLabels = labelsValue === "0" || role !== undefined;
const sky = values.get("--sky") ?? "dia";
if (!["dia", "atardecer"].includes(sky)) usage(`--sky admite dia o atardecer (recibido ${sky})`);
const ambientValue = values.get("--ambient");
if (ambientValue !== undefined && ambientValue !== "1") usage("--ambient admite solo el valor 1");
const skyTag = sky === "atardecer" ? "-atardecer" : "";
const baseName = (role !== undefined ? `${fase}-role-${role}` : kit ? `${fase}-kit`
  : testSeed === undefined ? fase : `${fase}-test${testSeed === "1" ? "" : `-${testSeed}`}`) + skyTag;
// fixes-e: `--stage all` uploads every island in one frame (`&qa-stage=all`, the fixes-d behavior), name suffix `-stageall`.
const stageValue = values.get("--stage");
if (stageValue !== undefined && stageValue !== "all") usage("--stage admite solo el valor all");
const stageTag = stageValue === "all" ? "-stageall" : "";
const tripTag = fixture === "viaje" ? `-s${from}${travelTo !== undefined ? `-t${travelTo}` : ""}` : "";
const captureName = (labelsValue === "0" && role === undefined ? `${baseName}-nolabels` : baseName) + stageTag + tripTag + (canvasOnly ? "-canvas" : "");
const poses = (values.get("--pose") ?? (testSeed || kit || role ? (role ? "main-close" : "hero") : POSES.join(","))).split(",").filter(Boolean);
if (!poses.length) usage("--pose vacía");
const framesText = values.get("--frames");
const stepText = values.get("--step");
if (framesText !== undefined && (!/^\d+$/.test(framesText) || Number(framesText) < 1 || Number(framesText) > 60)) {
  usage("--frames es un entero entre 1 y 60");
}
if (stepText !== undefined && framesText === undefined) usage("--step requiere --frames");
if (stepText !== undefined && (!/^\d+$/.test(stepText) || Number(stepText) < 1 || Number(stepText) > 5000)) {
  usage("--step es un entero de milisegundos entre 1 y 5000");
}
const frames = framesText === undefined ? 0 : Number(framesText);
const step = Number(stepText ?? "250");
if (frames && poses.length !== 1) usage("--frames admite una sola pose");
const motionText = values.get("--motion");
let motionQuery = "";
if (motionText !== undefined) {
  const parts = motionText.split(",");
  if (!parts.every((p) => /^(world|agents|orbit)=[01]$/.test(p))) usage("--motion admite world=0|1, agents=0|1, orbit=0|1 separados por comas");
  motionQuery = `&motion=${parts.map((p) => p.replace("=", "")).join(",")}`;
}
for (const pose of poses) {
  if (kit && !["hero", "main-close"].includes(pose)) usage(`--kit admite las poses hero y main-close (recibido ${pose})`);
  if (!POSES.includes(pose)) {
    process.stderr.write(`pose desconocida: ${pose} (válidas: ${POSES.join(", ")})\n`);
    process.exit(2);
  }
}

// --- Playwright ---
let playwright;
try {
  playwright = createRequire(import.meta.url)("playwright");
} catch {
  try {
    playwright = createRequire(path.join(repo, "ui", "package.json"))("playwright");
  } catch {
    process.stderr.write("Playwright no está instalado (no correr `playwright install`; usar el del entorno via NODE_PATH)\n");
    process.exit(6);
  }
}

// --- vite ---
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
  });
}
const isVite = (res) => !!res && res.status === 200 && res.body.includes("/src/main.ts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let vite = null;
function stopVite() {
  if (vite && vite.exitCode === null) vite.kill();
  vite = null;
}
process.on("SIGINT", () => { stopVite(); process.exit(130); });
process.on("SIGTERM", () => { stopVite(); process.exit(143); });

async function ensureVite() {
  const first = await get(`${base}/`);
  if (isVite(first)) { console.log("vite: reutilizado"); return; }
  if (first) { process.stderr.write(`el puerto ${PORT} responde otra cosa que vite\n`); process.exit(7); }
  vite = spawn(process.execPath, [path.join(repo, "ui", "node_modules", "vite", "bin", "vite.js"), "--port", String(PORT), "--strictPort"], {
    cwd: path.join(repo, "ui"), stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  vite.stderr.on("data", (c) => { err += c; });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (vite.exitCode !== null) break;
    if (isVite(await get(`${base}/`))) { console.log("vite: iniciado"); return; }
    await sleep(200);
  }
  process.stderr.write(`vite no respondió en 30 s\n${err.slice(-500)}\n`);
  stopVite();
  process.exit(7);
}

// --- capture ---
async function capture(browser, pose) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR",
  });
  try {
    const page = await context.newPage();
    const errors = [];
    let navigations = 0;
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations++;
    });
    try {
      return await capturePage(page, pose, errors);
    } catch (error) {
      // Vite can reload a fresh page while it optimizes the scene's imports.
      if (navigations > 1) return { retry: true };
      throw error;
    }
  } finally {
    await context.close();
  }
}

async function capturePage(page, pose, errors) {
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  page.on("console", (msg) => {
    if (msg.type() === "error" && msg.text().includes("THREE.WebGLProgram")) errors.push(msg.text());
  });
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  if (frames) {
    // F10d: performance.now counted from the fake Date.now, and animation frames on a fixed 16 ms grid of it (fake
    // timers), so neither the time origin nor the phase of the frame grid shifts by a millisecond or two between runs
    // with the navigation and load timing: the frames of a sequence land on the same fake times every run (a build
    // cut or a rise caught 1 ms apart is a different picture).
    await page.addInitScript((tick) => {
      const origin = Date.now();
      performance.now = () => Date.now() - origin;
      window.requestAnimationFrame = (callback) => {
        const now = performance.now();
        return window.setTimeout(() => callback(performance.now()), tick - (now % tick));
      };
      window.cancelAnimationFrame = (id) => window.clearTimeout(id);
    }, TICK);
  }
  const source = role ? `island=role&role=${role}` : kit ? "kit=1" : testSeed ? `island=test&seed=${testSeed}`
    : fixture === "viaje" ? `fixture=viaje&session=${from}` : `fixture=${fixture}`;
  const restOff = ambientValue === "1" || frames > 0 ? "" : "&qa-ambient=0";
  await page.goto(`${base}/?${source}${noLabels ? "&labels=0" : ""}&pose=${pose}&sky=${sky}${restOff}${motionQuery}${stageValue === "all" ? "&qa-stage=all" : ""}`);
  // Real-time polling from Node: waitForFunction would use the fake requestAnimationFrame.
  const deadline = Date.now() + 30000;
  for (;;) {
    const ready = await page.evaluate(([seed, kitMode, roleId]) => {
      const stats = window.__aoScene?.stats();
      if (stats?.meshError) return stats;
      if (roleId) return stats?.previewRole === roleId && stats.islands === 1 ? stats : null;
      if (kitMode) return stats?.kit?.exhibits > 0 && stats.islands === 1 ? stats : null;
      if (seed) return stats?.previewMetrics?.seed === Number(seed) && stats.islands === 1 ? stats : null;
      return window.__ao?.world?.()?.sessionId ? stats : null;
    }, [testSeed, kit, role]).catch(() => null);
    if (ready?.meshError) throw new Error(ready.meshError);
    if (ready && ready.meshReady !== false) break;
    if (Date.now() > deadline) { process.stderr.write(`${pose}: la escena no cargó en 30 s\n`); return { code: 3 }; }
    await sleep(50);
  }
  await page.evaluate(() => document.fonts.ready.then(() => true));
  if (frames) {
    // F10d: the last LEAD ms before --at play on the fake clock frame by frame (no jump), so the script's events fire
    // at their own times and the frames after --at do not depend on what a jump fired at once.
    const lead = Math.min(at, LEAD);
    await page.clock.fastForward(at - lead);
    await page.clock.runFor(lead);
    if (travelTo !== undefined) await page.evaluate(([k, dir]) => window.__ao.travel(k, dir), [travelTo, tripDir(from, travelTo)]);
    return sequence(page, pose, errors);
  }
  await page.clock.fastForward(at);
  const stats = () => page.evaluate(() => window.__aoScene.stats());
  let spent = 0;
  if (travelTo !== undefined) {
    await page.evaluate(([k, dir]) => window.__ao.travel(k, dir), [travelTo, tripDir(from, travelTo)]);
    // 100 ms steps of fake time until the trip is over; `spent` counts them against --pin
    for (let i = 0; i < 100; i++) {
      await page.clock.runFor(100);
      spent += 100;
      if ((await stats()).travel.phase === "idle") break;
    }
  }
  if (pin !== undefined) {
    // N7: the last frame at exactly --at + --pin, the same for a direct load and for a trip that ended earlier
    if (spent > pin) { process.stderr.write(`${pose}: el viaje tardó ${spent} ms, más que --pin ${pin}\n`); return { code: 3 }; }
    await page.clock.fastForward(pin - spent);
    await page.evaluate(() => window.__aoScene.redraw());
    await page.clock.runFor(200);
    // whatever frames ran after the first redraw (a direct load keeps staging, a trip does not), the world's clock (leaves
    // sway on 1/12 s steps) must be the same in the last one: jump a second ahead and draw once more, settled.
    await page.clock.fastForward(1000);
    await page.evaluate(() => window.__aoScene.redraw());
    await page.clock.runFor(100);
  } else await page.clock.runFor(3000);
  let s = await stats();
  for (let i = 0; i < 20 && !s.settled; i++) {
    await page.clock.runFor(500);
    s = await stats();
  }
  if (s.fit === "WebGL no disponible") { process.stderr.write(`${pose}: WebGL no disponible\n`); return { code: 4 }; }
  if (!s.settled) { process.stderr.write(`${pose}: escena sin asentar\n`); return { code: 3 }; }
  if (errors.length) { process.stderr.write(`${pose}: errores de página:\n${errors.map((e) => `  ${e}`).join("\n")}\n`); return { code: 5 }; }
  const labels = await page.evaluate(() => [...document.querySelectorAll(".voxel-label")]
    .filter((el) => getComputedStyle(el).visibility === "visible").length);
  const png = await shoot(page);
  const dir = path.join(repo, "target", "qa-visual");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${captureName}-${pose}.png`);
  fs.writeFileSync(file, png);
  if (pose === "hero" && !testSeed && !kit && !role && !noLabels && sky === "dia") fs.writeFileSync(path.join(dir, `${fase}.png`), png);
  const sha = crypto.createHash("sha256").update(png).digest("hex");
  const rel = path.relative(repo, file).split(path.sep).join("/");
  const meshStats = s.mainTriangles === undefined ? "" : ` mainTris=${s.mainTriangles} workerMs=${s.workerMs.toFixed(1)}`;
  const previewStats = s.previewMetrics ? ` preview=${JSON.stringify(s.previewMetrics)}` : "";
  const kitStats = s.kit ? ` kit=exhibits=${s.kit.exhibits} arches=${s.kit.arches.join(",")} spires=${s.kit.spires.map((r) => r.toFixed(1)).join(",")}` : "";
  const mainHeight = s.heights?.find((h) => h.recipeId === "observatorio")?.height;
  const otherHeights = (s.heights ?? []).filter((h) => h.recipeId !== "observatorio").map((h) => h.height);
  const vac4 = mainHeight !== undefined && otherHeights.length
    ? ` vac4=${mainHeight}/${Math.max(...otherHeights)}=${(mainHeight / Math.max(...otherHeights)).toFixed(2)}` : "";
  const screen = s.mainScreen ? ` mainScreen=${s.mainScreen.join(",")}` : "";
  // N1: the team hubs ("hub:<team>") are islands of the scene but not agents: lod= counts Main and the agents only
  const lodOf = (level) => (s.details ?? []).filter((d) => !d.id.startsWith("hub:") && d.level === level).length;
  const lodStats = s.lod ? ` lod=${lodOf("near")}/${lodOf("mid")}/${lodOf("far")} shadow=${s.shadow?.id ?? ""}` : "";
  // N1: cropped= islands (Main and agents) with part of their box outside the canvas, hidden= labels that did not fit or are hidden
  const cropStats = s.screens ? ` cropped=${s.screens.filter((i) => i.cropped).length} hidden=${s.hiddenLabels}` : "";
  // F10c: each drawn character's state and height on screen (px), e.g. `agents=main:walk:13.8`.
  const bootStats = ` boot=${s.boot ? s.boot.source ?? s.boot.state : "?"}`;
  const camStats = s.camera ? ` cam=${s.camera.position.map((v) => v.toFixed(2)).join(",")}` : "";
  const fogStats = s.waterFog === undefined ? "" : ` waterFog=${s.waterFog}`;
  const agentStats = s.agents?.length ? ` agents=${s.agents.map((a) => `${a.id}:${a.state}${a.bang ? "!" : ""}:${a.screenPx.toFixed(1)}`).join(",")}` : "";
  console.log(`${captureName}-${pose} ${rel} sha256=${sha} tris=${s.tris} calls=${s.calls} voxels=${s.voxels} islands=${s.islands} labels=${labels} overlap=${s.overlap}${cropStats} atmosphere=${s.atmosphere} accentPct=${(s.accentPct ?? 0).toFixed(3)} ambientLive=${s.ambientLive} frames=${s.frames} fit=${s.fit} buildMs=0.0(reloj congelado)${bootStats}${camStats}${fogStats}${meshStats}${vac4}${screen}${lodStats}${agentStats}${previewStats}${kitStats}`);
  return { code: 0 };
}

/** N7: the page, or only the canvas (everything else hidden, so the DOM signs and the HUD stay out of it). */
async function shoot(page) {
  if (!canvasOnly) return page.screenshot({ animations: "disabled" });
  await page.addStyleTag({ content: "body *{visibility:hidden !important}canvas.voxel-canvas{visibility:visible !important}" });
  const box = await page.locator("canvas.voxel-canvas").boundingBox();
  return page.screenshot({ animations: "disabled", clip: box });
}

/** F10a: N frames every `step` ms from --at (no settling: events in flight are the point), then the contact sheet. */
async function sequence(page, pose, errors) {
  const dir = path.join(repo, "target", "qa-visual");
  fs.mkdirSync(dir, { recursive: true });
  const shots = [];
  for (let i = 0; i < frames; i++) {
    // One step before every frame, so frame 0 is drawn after the jump to --at.
    await page.clock.runFor(step);
    const s = await page.evaluate(() => window.__aoScene.stats());
    if (s.fit === "WebGL no disponible") { process.stderr.write(`${pose}: WebGL no disponible\n`); return { code: 4 }; }
    if (errors.length) { process.stderr.write(`${pose}: errores de página:\n${errors.map((e) => `  ${e}`).join("\n")}\n`); return { code: 5 }; }
    const png = await shoot(page);
    const name = `${captureName}-${pose}-seq-${String(i).padStart(2, "0")}.png`;
    fs.writeFileSync(path.join(dir, name), png);
    shots.push(png);
    console.log(`${name} t=${at + (i + 1) * step} sha256=${crypto.createHash("sha256").update(png).digest("hex")} frames=${s.frames} flying=${s.camera?.flying} settled=${s.settled}${s.travel ? ` travel=${s.travel.phase}:${s.travel.cover.toFixed(2)}` : ""}`);
  }
  const sheet = await contactSheet(page.context(), shots);
  const file = path.join(dir, `${captureName}-${pose}-seq.png`);
  fs.writeFileSync(file, sheet.png);
  const rel = path.relative(repo, file).split(path.sep).join("/");
  console.log(`seq ${rel} sha256=${crypto.createHash("sha256").update(sheet.png).digest("hex")} cells=${sheet.cols}x${sheet.rows} cell=${CELL.width}x${CELL.height} step=${step}`);
  return { code: 0 };
}

async function contactSheet(context, shots) {
  const cols = shots.length <= 3 ? shots.length : shots.length <= 6 ? 3 : 4;
  const rows = Math.ceil(shots.length / cols);
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: cols * CELL.width, height: rows * CELL.height });
    const cells = shots.map((png) => `<img src="data:image/png;base64,${png.toString("base64")}">`).join("");
    await page.setContent(`<!doctype html><style>html,body{margin:0;background:#000}body{display:grid;grid-template-columns:repeat(${cols},${CELL.width}px);grid-auto-rows:${CELL.height}px}img{width:${CELL.width}px;height:${CELL.height}px;display:block}</style>${cells}`);
    await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
    return { png: await page.screenshot({ animations: "disabled" }), cols, rows };
  } finally {
    await page.close();
  }
}

let code = 0;
try {
  await ensureVite();
  const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader"] });
  try {
    for (const pose of poses) {
      let result = await capture(browser, pose);
      if (result.retry) {
        console.warn(`${pose}: Vite recargó la página, repitiendo captura`);
        result = await capture(browser, pose);
      }
      if (result.retry) {
        console.error(`${pose}: Vite volvió a recargar la página durante la captura`);
        code = 3;
        break;
      }
      if (result.code !== 0) { code = result.code; break; }
    }
  } finally {
    await browser.close();
  }
} catch (e) {
  process.stderr.write(`${e?.stack ?? e}\n`);
  code = code || 1;
} finally {
  stopVite();
}
process.exit(code);
