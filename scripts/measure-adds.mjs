#!/usr/bin/env node
// fixes-d: main-thread cost of each island's first add (V-AC12, informative under 0029; F11 found Main's at 71.7 ms).
// fixes-e: one line per frame of each add (the staged upload spreads it over several), `MAIN frames max=<n>
// build max=<ms> total max=<ms>` and `ALL build max=<ms>`; exit 1 if a `build` is over 16 ms (total is informative).
//
//   node scripts/measure-adds.mjs [runs=3] [query=?fixture=islas&speed=3]
//
// Real clock (no page.clock: `buildMs` is 0 under the fake one), headless Chromium at 1280x800, one fresh context per
// run. Reads `__aoScene.stats().adds` (DEV) after four adds: `layout` (setWorld), `stage` (the staged upload of that
// frame), `build` (layout + the draw before `renderer.render`, without the stage; the F3 «build»), `submit` (the render
// call) and `total` (stage + build + submit); `bytes` and `tasks` are the upload of the frame and `interval` the time
// since the previous frame. Also the boot's `warmup` (prepareGraphics, Main's walk, textures). Add `&qa-stage=all` or
// `&qa-prefetch=0` to the query for the other modes.
// Vite: reuses one already answering on http://localhost:5173/, or starts one and stops it on exit.
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = "http://localhost:5173";
const runs = Number(process.argv[2] ?? 3);
const query = process.argv[3] ?? "?fixture=islas&speed=3";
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

await ensureVite();
const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader"] });
let mainBuild = 0, mainTotal = 0, mainFrames = 0, allBuild = 0, ok = true;
const f1 = (v) => v.toFixed(1);
try {
  for (let r = 0; r < runs; r++) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on("pageerror", (e) => { ok = false; console.log(`pageerror ${e.message}`); });
    await page.goto(`${base}/${query}`);
    const deadline = Date.now() + 90000;
    let s = null;
    while (Date.now() < deadline) {
      s = await page.evaluate(() => {
        const x = window.__aoScene?.stats();
        return x && { adds: x.adds, warmupMs: x.warmupMs, precompileMs: x.precompileMs, workerMs: x.workerMs,
          uploadedBytes: x.staging.uploadedBytes };
      }).catch(() => null);
      if (s?.adds?.length >= 4) break;
      await sleep(200);
    }
    if (!s?.adds?.length) { ok = false; console.log(`run ${r + 1}: sin altas en 90 s`); await context.close(); continue; }
    console.log(`run ${r + 1} warmup=${f1(s.warmupMs)} precompile=${f1(s.precompileMs)} worker=${s.workerMs.toFixed(0)} uploaded=${(s.uploadedBytes / 1048576).toFixed(1)}MB`);
    for (const a of s.adds) {
      console.log(`  ${a.ids.join(",")} frames=${a.frames.length} layout=${f1(a.layoutMs)} stage max=${f1(a.stageMs)} build max=${f1(a.buildMs)} submit max=${f1(a.submitMs)} total max=${f1(a.totalMs)}`);
      a.frames.forEach((f, i) => console.log(`    f${i + 1} build=${f1(f.buildMs)} stage=${f1(f.stageMs)} submit=${f1(f.submitMs)} total=${f1(f.totalMs)} bytes=${f.bytes} tasks=${f.tasks} interval=${f1(f.intervalMs)}`));
      allBuild = Math.max(allBuild, a.buildMs);
      if (a.ids.includes("main")) {
        mainBuild = Math.max(mainBuild, a.buildMs);
        mainTotal = Math.max(mainTotal, a.totalMs);
        mainFrames = Math.max(mainFrames, a.frames.length);
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
  stopVite();
}
console.log(`MAIN frames max=${mainFrames} build max=${f1(mainBuild)} total max=${f1(mainTotal)}`);
console.log(`ALL build max=${f1(allBuild)}`);
if (mainBuild > 16 || allBuild > 16) { ok = false; console.log("FAIL: un cuadro con build > 16 ms"); }
process.exit(ok ? 0 : 1);
