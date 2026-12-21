#!/usr/bin/env node
// N6 (AC12): cost of a sideways pan sweep against an orbit sweep of the same length, on the `lod` fixture (12 islands).
//
//   node scripts/measure-pan.mjs [runs=3]
//
// Real clock (no page.clock), headless Chromium at 1280x800, one fresh context per run and variant, the real mouse in real
// time. A recorder in the page logs the interval between animation frames; a sweep takes 2 s, with Main at one extreme of
// the pan and another island at the other. Four variants alternate in every run: pan, orbit, pan with an add halfway
// (`__ao.setCount(n + 1)`) and orbit with the same add. Prints the p95 and the max of the intervals per variant (median
// over the runs, and the worst) and, from one extra pan sweep sampled apart, how often the shadow focus island and the
// level of detail changed (informative). Exit 1 if the pan is over the orbit: p95 ×1.10 or max + 17 ms, with or without the add.
// Vite: reuses one already answering on http://localhost:5173/, or starts one and stops it on exit.
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = "http://localhost:5173";
const runs = Number(process.argv[2] ?? 3);
const playwright = createRequire(path.join(repo, "ui", "package.json"))("playwright");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SWEEP_MS = 2000, STEP_MS = 20, START_COUNT = 11;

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
let vite = null;
const stopVite = () => { if (vite && vite.exitCode === null) vite.kill(); vite = null; };
process.on("SIGINT", () => { stopVite(); process.exit(130); });

async function ensureVite() {
  const first = await get(`${base}/`);
  if (isVite(first)) return;
  if (first) throw new Error("el puerto 5173 responde otra cosa que vite");
  vite = spawn(process.execPath, [path.join(repo, "ui", "node_modules", "vite", "bin", "vite.js"), "--port", "5173", "--strictPort"], {
    cwd: path.join(repo, "ui"), stdio: "ignore",
  });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (isVite(await get(`${base}/`))) return;
    await sleep(200);
  }
  throw new Error("vite no respondió en 30 s");
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const p95 = (xs) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))];
const f1 = (v) => v.toFixed(1);

async function openScene(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/?fixture=lod&staged=1&pose=overview`);
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (await page.evaluate(() => window.__aoScene?.stats().meshReady && window.__ao?.world?.()).catch(() => null)) break;
    await sleep(200);
  }
  await page.evaluate((n) => window.__ao.setCount(n), START_COUNT);
  for (let i = 0; i < 150; i++) {
    if (await page.evaluate(() => window.__aoScene.stats().settled).catch(() => false)) break;
    await sleep(200);
  }
  await page.evaluate(() => {
    window.__iv = [];
    let last = performance.now();
    const loop = (t) => {
      window.__iv.push(t - last);
      last = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  return { context, page, errors };
}

/** Goes to the left limit of the pan, so that dragging left sweeps the whole archipelago. */
async function toLeftLimit(page) {
  await page.evaluate(() => {
    const { camera } = window.__aoScene.stats();
    const fx = camera.target[0] - camera.position[0], fz = camera.target[2] - camera.position[2], len = Math.hypot(fx, fz);
    const right = [-fz / len, fx / len];
    window.__aoScene.panTo(camera.target[0] - right[0] * 1000, camera.target[2] - right[1] * 1000);
  });
  await sleep(1500);
}

/** One 2 s sweep of the mouse from right to left; `add` puts one more island halfway. Returns the frame intervals. */
async function sweep(page, button, add, onStep) {
  await page.mouse.move(1180, 400);
  await page.mouse.down({ button });
  await page.evaluate(() => { window.__iv = []; });
  const steps = SWEEP_MS / STEP_MS, t0 = Date.now();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(1180 - i * 1080 / steps, 400);
    if (add && i === steps / 2) await page.evaluate((n) => window.__ao.setCount(n), START_COUNT + 1);
    if (onStep) await onStep();
    const wait = t0 + i * STEP_MS - Date.now();
    if (wait > 0) await sleep(wait);
  }
  await page.mouse.up({ button });
  return page.evaluate(() => window.__iv.slice(1));
}

await ensureVite();
const browser = await playwright.chromium.launch();
const result = { pan: [], orbit: [], panAdd: [], orbitAdd: [] };
let ok = true;
try {
  for (let r = 0; r < runs; r++) {
    for (const [name, button, add] of [["pan", "right", false], ["orbit", "left", false], ["panAdd", "right", true], ["orbitAdd", "left", true]]) {
      const { context, page, errors } = await openScene(browser);
      try {
        if (button === "right") await toLeftLimit(page);
        const iv = await sweep(page, button, add);
        result[name].push({ p95: p95(iv), max: Math.max(...iv), frames: iv.length });
        console.log(`run ${r + 1} ${name.padEnd(8)} p95=${f1(p95(iv))} max=${f1(Math.max(...iv))} frames=${iv.length}${errors.length ? ` errores: ${errors.join("; ")}` : ""}`);
        if (errors.length) ok = false;
      } finally { await context.close(); }
    }
  }
  // informative: how often the shadow focus and the level of detail change during a pan sweep
  const { context, page } = await openScene(browser);
  try {
    await toLeftLimit(page);
    let focus = null, lod = null, focusChanges = 0, lodChanges = 0;
    await sweep(page, "right", false, async () => {
      const s = await page.evaluate(() => { const x = window.__aoScene.stats(); return { shadow: x.shadow.id, lod: JSON.stringify(x.lod) }; });
      if (focus !== null && s.shadow !== focus) focusChanges++;
      if (lod !== null && s.lod !== lod) lodChanges++;
      focus = s.shadow;
      lod = s.lod;
    });
    console.log(`focus changes=${focusChanges} lod changes=${lodChanges}`);
  } finally { await context.close(); }
} finally {
  await browser.close();
  stopVite();
}
const agg = (name) => ({ p95: median(result[name].map((x) => x.p95)), max: median(result[name].map((x) => x.max)), worst: Math.max(...result[name].map((x) => x.max)) });
for (const [pan, orbit] of [["pan", "orbit"], ["panAdd", "orbitAdd"]]) {
  const a = agg(pan), b = agg(orbit);
  console.log(`${pan} p95=${f1(a.p95)} max=${f1(a.max)} (peor ${f1(a.worst)}) | ${orbit} p95=${f1(b.p95)} max=${f1(b.max)} (peor ${f1(b.worst)})`);
  if (a.p95 > b.p95 * 1.1) { ok = false; console.log(`FAIL ${pan}: p95 ${f1(a.p95)} > ${f1(b.p95)} × 1,10`); }
  if (a.max > b.max + 17) { ok = false; console.log(`FAIL ${pan}: max ${f1(a.max)} > ${f1(b.max)} + 17 ms`); }
}
process.exit(ok ? 0 : 1);
