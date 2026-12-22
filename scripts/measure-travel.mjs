#!/usr/bin/env node
// N7-AC18: the cost of the trip between sessions, frame by frame, in the worst cases (calqued on measure-adds.mjs).
//
//   node scripts/measure-travel.mjs [runs=3]
//
// Real clock (no page.clock), headless Chromium at 1280x800, one fresh context per case and per run, on `?fixture=viaje`
// (0 Uno, 1 lod, 2 equipos, 3 grande: 30 islands with 5 hubs). The cases rotate their order in every run, and the
// maximum over the runs is what counts (a single run proves nothing: the lesson of 21/12):
//   (a) cold      the first trip after boot, to «grande», with `qa-preload=0` (the layout is made under the clouds)
//   (b) preloaded the trip to «grande» after its layout was prepared in idle time
//   (c) back      from «grande» back to lod (prepared as well)
//   (d) combined  the trip to «grande» (cold) with an add of a hub and an agent of a new team in the frame of the swap
// Reads `__aoScene.stats().travel.log` (one record per frame of the trip: `totalMs` = stage + build + submit, `prepMs` =
// the layout slice and the signs measured that frame, `intervalMs` = rAF to rAF) and prints the frame of the swap by
// sections (adopt, labels, reconcile, life, aim). Exit 1 when:
//   - a frame of the trip has `totalMs` > 16, or a preparation slice (`prepMs`) is over 16 ms (slices aim at 4 ms, but one
//     island or one half of a walk is not split);
//   - `lastHoldMs` is over 250 in (b) and (c), or over 1000 in (a) and (d) (reaching TRAVEL_HOLD_MAX_MS fails);
//   - an idle slice of the preload (`preload.sliceMaxMs`) is over 16 ms.
// MEASURE_GPU=1 draws with the real GPU: without it every frame takes ~200 ms and the holds are not the app's.
// Vite: reuses one already answering on http://localhost:5173/, or starts one and stops it on exit.
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5173;
const base = `http://localhost:${PORT}`;
const runs = Number(process.argv[2] ?? 3);
const playwright = createRequire(path.join(repo, "ui", "package.json"))("playwright");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  if (first) throw new Error(`el puerto ${PORT} responde otra cosa que vite`);
  vite = spawn(process.execPath, [path.join(repo, "ui", "node_modules", "vite", "bin", "vite.js"), "--port", String(PORT), "--strictPort"], {
    cwd: path.join(repo, "ui"), stdio: "ignore",
  });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (isVite(await get(`${base}/`))) return;
    await sleep(200);
  }
  throw new Error("vite no respondió en 30 s");
}

const f1 = (v) => v.toFixed(1);
const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] ?? 0;
let ok = true;
const fail = (why) => { ok = false; console.log(`FAIL: ${why}`); };

/** Polls the page (real time) until `fn` returns something truthy. */
async function until(page, fn, why, ms = 90000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await page.evaluate(fn).catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(why);
    await sleep(50);
  }
}
const settled = (page) => until(page, () => { const s = window.__aoScene?.stats(); return s?.meshReady && s.settled && window.__ao ? true : null; }, "la escena no se asentó");
async function tripOf(page, k, dir, hook) {
  const before = await page.evaluate(() => { const t = window.__aoScene.stats().travel; return { swaps: t.swaps, frames: t.frames }; });
  if (hook) await page.evaluate(hook);
  await page.evaluate(([to, d]) => window.__ao.travel(to, d), [k, dir]);
  const deadline = Date.now() + 30000;
  for (;;) {
    const done = await page.evaluate((swaps) => { const t = window.__aoScene.stats().travel; return t.swaps > swaps && t.phase === "idle"; }, before.swaps);
    if (done) break;
    if (Date.now() > deadline) throw new Error("el viaje no terminó en 30 s");
    await sleep(50);
  }
  return page.evaluate((frames) => {
    const s = window.__aoScene.stats();
    return { log: s.travel.log.slice(-(s.travel.frames - frames)), lastHoldMs: s.travel.lastHoldMs, sections: s.travel.swapSections,
      preload: s.preload, swaps: s.travel.swaps };
  }, before.frames);
}
const CASES = {
  async cold(page) { return tripOf(page, 3, 1); },
  async preloaded(page) {
    await page.evaluate(() => window.__ao.preload([3]));
    await until(page, () => (window.__aoScene.stats().preload.cached >= 1 && window.__aoScene.stats().preload.pending === 0) || null, "la precarga no terminó", 30000);
    return tripOf(page, 3, 1);
  },
  async back(page) {
    await page.evaluate(() => window.__ao.preload([3]));
    await until(page, () => (window.__aoScene.stats().preload.cached >= 1 && window.__aoScene.stats().preload.pending === 0) || null, "la precarga no terminó", 30000);
    await tripOf(page, 3, 1);
    await page.evaluate(() => window.__ao.preload([1]));
    await until(page, () => (window.__aoScene.stats().preload.cached >= 1 && window.__aoScene.stats().preload.pending === 0) || null, "la precarga de vuelta no terminó", 30000);
    return tripOf(page, 1, -1);
  },
  async combined(page) { return tripOf(page, 3, 1, () => { window.__aoScene.onSwap = () => window.__ao.grow(3); }); },
};
const CASE_INFO = {
  cold: { label: "(a) frío", query: "&qa-preload=0", hold: 1000 },
  preloaded: { label: "(b) precargada", query: "", hold: 250 },
  back: { label: "(c) de vuelta", query: "", hold: 250 },
  combined: { label: "(d) combinado", query: "&qa-preload=0", hold: 1000 },
};

await ensureVite();
const browser = await playwright.chromium.launch(process.env.MEASURE_GPU === "1"
  ? { channel: "chromium", args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] } : {});
const worst = Object.fromEntries(Object.keys(CASES).map((name) => [name, { total: 0, prep: 0, hold: 0, slice: 0, frames: 0, intervals: [], sections: {} }]));
try {
  for (let r = 0; r < runs; r++) {
    const names = Object.keys(CASES);
    const order = [...names.slice(r % names.length), ...names.slice(0, r % names.length)];
    for (const name of order) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      page.on("pageerror", (e) => fail(`pageerror ${e.message}`));
      try {
        await page.goto(`${base}/?fixture=viaje&session=1${CASE_INFO[name].query}`);
        await settled(page);
        const result = await CASES[name](page);
        const total = Math.max(...result.log.map((f) => f.totalMs));
        const prep = Math.max(...result.log.map((f) => f.prepMs));
        const w = worst[name];
        w.total = Math.max(w.total, total);
        w.prep = Math.max(w.prep, prep);
        w.hold = Math.max(w.hold, result.lastHoldMs);
        w.slice = Math.max(w.slice, result.preload.sliceMaxMs);
        w.frames = Math.max(w.frames, result.log.length);
        w.intervals.push(...result.log.map((f) => f.intervalMs).filter((ms) => ms > 0));
        for (const [section, ms] of Object.entries(result.sections)) w.sections[section] = Math.max(w.sections[section] ?? 0, ms);
        const swapFrame = result.log.find((f) => f.phase === "hold") ?? result.log[0];
        console.log(`run ${r + 1} ${CASE_INFO[name].label}: ${result.log.length} cuadros, total max=${f1(total)} prep max=${f1(prep)} hold=${f1(result.lastHoldMs)} ms, cuadro del cambio total=${f1(swapFrame.totalMs)}`);
      } catch (error) {
        fail(`${CASE_INFO[name].label}: ${error.message}`);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  stopVite();
}
console.log(`--- máximo de ${runs} corridas ---`);
for (const [name, w] of Object.entries(worst)) {
  const info = CASE_INFO[name];
  const sections = Object.entries(w.sections).map(([k, v]) => `${k}=${f1(v)}`).join(" ");
  console.log(`${info.label}: cuadros=${w.frames} total max=${f1(w.total)} prep max=${f1(w.prep)} lastHoldMs=${f1(w.hold)} slice de precarga max=${f1(w.slice)} | cambio: ${sections} | rAF p95=${f1(percentile(w.intervals, 0.95))} (informativo)`);
  if (w.total > 16) fail(`${info.label}: un cuadro del viaje pasa 16 ms (${f1(w.total)})`);
  if (w.prep > 16) fail(`${info.label}: un tramo de preparación pasa 16 ms (${f1(w.prep)})`);
  if (w.hold > info.hold) fail(`${info.label}: lastHoldMs ${f1(w.hold)} pasa ${info.hold}`);
  if (w.slice > 16) fail(`${info.label}: un tramo de precarga en reposo pasa 16 ms (${f1(w.slice)})`);
}
process.exit(ok ? 0 : 1);
