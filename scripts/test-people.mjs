#!/usr/bin/env node
// Stage 2 in the scene, in a real browser with the GPU: the signs that cover nothing (ADR 0044), one person per agent
// (0041) and the messages between them (0042, 0043). Invented data only (`dev/fixture.ts`, `dev/island-preview.ts`).
//
//   node scripts/test-people.mjs [case,case]     TEST_PEOPLE_PORT (5173 by default) reuses a vite that answers there
//
// One fresh context per case with a fake clock. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.TEST_PEOPLE_PORT) || 5173;
const base = `http://localhost:${PORT}`;
const T0 = Date.parse("2026-12-17T12:00:00Z");
const GPU = { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] };

let playwright;
for (const from of [path.join(repo, "ui", "package.json"), import.meta.url]) {
  try { playwright ??= createRequire(from)("playwright"); } catch { /* the next one */ }
}
if (!playwright) {
  process.stderr.write("Playwright no está instalado (no correr `playwright install`)\n");
  process.exit(6);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const answers = () => new Promise((resolve) => {
  const req = http.get(`${base}/`, { timeout: 2000 }, (res) => {
    let body = "";
    res.setEncoding("utf8");
    res.on("data", (c) => { body += c; });
    res.on("end", () => resolve(res.statusCode === 200 && body.includes("/src/main.ts") ? "vite" : "other"));
  });
  req.on("error", () => resolve(null));
  req.on("timeout", () => { req.destroy(); resolve(null); });
});
let vite = null;
const stopVite = () => { if (vite && vite.exitCode === null) vite.kill(); vite = null; };
async function ensureVite() {
  const first = await answers();
  if (first === "vite") return;
  if (first) throw new Error(`el puerto ${PORT} responde otra cosa que vite`);
  vite = spawn(process.execPath, [path.join(repo, "ui", "node_modules", "vite", "bin", "vite.js"), "--port", String(PORT), "--strictPort"], { cwd: path.join(repo, "ui"), stdio: "ignore" });
  for (let i = 0; i < 150; i++) {
    if (await answers() === "vite") return;
    await sleep(200);
  }
  throw new Error("vite no respondió en 30 s");
}

class Check extends Error {}
const expect = (cond, why) => { if (!cond) throw new Check(why); };

async function open(browser, query, { size = [1280, 800], at = 0, reducedMotion = "no-preference" } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR", reducedMotion });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.goto(`${base}/?${query}`);
  for (let i = 0; ; i++) {
    if (await page.evaluate(() => !!window.__ao?.world?.()?.sessionId && !!window.__aoScene?.stats().meshReady).catch(() => false)) break;
    if (i > 1200) throw new Check("la escena no cargó en 60 s");
    await sleep(50);
  }
  if (at) await page.clock.fastForward(at);
  await page.clock.runFor(3000);
  return { context, page, errors };
}
const stats = (page) => page.evaluate(() => window.__aoScene.stats());

/**
 * What the signs on screen cover, from the page as drawn: the boxes of the DOM against each other, the panels and the
 * outline of every island worked out from all its blocks, by counting points.
 */
const measureSigns = (page) => page.evaluate(() => {
  const shown = (e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.visibility !== "hidden" && s.display !== "none" && r.width > 0 && r.height > 0; };
  const rect = (e, id) => { const r = e.getBoundingClientRect(); return { id, left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  const signs = [...document.querySelectorAll(".voxel-label")].filter(shown).map((e) => ({ ...rect(e, e.dataset.agentId), level: e.dataset.level }));
  const panels = [...document.querySelectorAll(".voxel-corner, .voxel-tools, .voxel-sessions, .voxel-dialog, .voxel-history, .voxel-card, button.voxel-edge")].filter(shown).map((e) => rect(e, e.className));
  const hits = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const inside = (hull, x, y) => {
    let last = 0;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length], s = Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
      if (s && last && s !== last) return false;
      if (s) last = s;
    }
    return hull.length > 2;
  };
  const bad = [], sight = [];
  signs.forEach((a, i) => {
    for (const b of [...signs.slice(i + 1), ...panels]) if (hits(a, b)) bad.push(`${a.id} pisa a ${b.id}`);
    if (a.left < 0 || a.top < 0 || a.right > innerWidth || a.bottom > innerHeight) bad.push(`${a.id} se sale`);
  });
  const islands = window.__aoScene.silhouettes();
  let own = 0, other = 0;
  for (const island of islands) {
    const xs = island.hull.map((p) => p.x), ys = island.hull.map((p) => p.y);
    const under = new Map(signs.map((s) => [s.id, 0]));
    let all = 0, whole = 0, seen = 0;
    const front = islands.filter((o) => o.depth < island.depth);
    const step = 3;
    for (let x = Math.min(...xs) + 1; x < Math.max(...xs); x += step) for (let y = Math.min(...ys) + 1; y < Math.max(...ys); y += step) {
      if (!inside(island.hull, x, y)) continue;
      whole++;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
      all++;
      for (const s of signs) if (x >= s.left && x <= s.right && y >= s.top && y <= s.bottom) under.set(s.id, under.get(s.id) + 1);
      if (!panels.some((p) => x >= p.left && x <= p.right && y >= p.top && y <= p.bottom) && !front.some((o) => inside(o.hull, x, y))) seen++;
    }
    for (const [id, n] of under) {
      const part = all ? n / all : 0;
      if (id === island.id) own = Math.max(own, part); else other = Math.max(other, part);
      if (part > (id === island.id ? 0.1 : 0.02) + 0.002) bad.push(`el cartel de ${id} cubre ${(part * 100).toFixed(1)} % de ${island.id}`);
    }
    if (!island.hub && whole && seen / whole >= 0.3 && !signs.some((s) => s.id === island.id)) bad.push(`${island.id} tiene ${(seen / whole * 100).toFixed(0)} % a la vista y no tiene cartel`);
    if (!island.hub && whole) sight.push([island.id, seen / whole]);
  }
  return { bad, own, other, signs: signs.map(({ id, level }) => [id, level]), sight };
});

/** AC24 and AC26: a whole turn, every 15°, on the way and once it stopped. */
const turning = (name, query, at) => async (browser) => {
  const notes = [];
  for (const size of [[900, 600], [1920, 1080]]) {
    const { context, page, errors } = await open(browser, query, { size, at });
    try {
      const levels = { full: 0, short: 0, mark: 0 }, where = `${name} ${size.join("x")}`;
      let own = 0, other = 0;
      for (let k = 0; k <= 24; k++) {
        if (k > 0) {
          await page.evaluate(() => window.__aoScene.orbit(15));
          await page.clock.runFor(120); // on the way
          const moving = await measureSigns(page);
          expect(!moving.bad.length, `${where} a ${k * 15}°, girando: ${moving.bad.join("; ")}`);
          await page.clock.runFor(400);
        }
        const m = await measureSigns(page);
        expect(!m.bad.length, `${where} a ${k * 15}°: ${m.bad.join("; ")}`);
        if (k === 0 && name === "lanzados") {
          const three = m.signs.filter(([id]) => id === "main" || id.startsWith("@codex:"));
          expect(three.length === 3 && three.every(([, level]) => level !== "mark"), `vista general: ${JSON.stringify(m.signs)}`);
        }
        for (const [, level] of m.signs) levels[level]++;
        own = Math.max(own, m.own);
        other = Math.max(other, m.other);
      }
      expect(!errors.length, errors.join("; "));
      notes.push(`${where}: ${levels.full} completos, ${levels.short} cortos, ${levels.mark} marcas; cubre hasta ${(other * 100).toFixed(1)} % de otra y ${(own * 100).toFixed(1)} % de la propia`);
    } finally { await context.close(); }
  }
  return notes.join(" | ");
};

const cases = {
  // the case of Alejo: Claude and two Codex launched through Orca
  "labels.lanzados": turning("lanzados", "fixture=islas&tarea=lanzados", 20000),
  "labels.equipos": turning("equipos", "fixture=equipos", 0),
  // AC26: at rest, with the islands floating, a sign follows its island and keeps its side.
  async "labels.still"(browser) {
    const { context, page } = await open(browser, "fixture=equipos", { size: [900, 600] });
    try {
      await page.clock.runFor(1000);
      const slots = (s) => JSON.stringify(s.signs.map(({ id, level, slot }) => [id, level, slot]));
      const first = await stats(page), tops = new Map();
      for (let k = 0; k < 60; k++) {
        await page.clock.runFor(200);
        const s = await stats(page);
        expect(slots(s) === slots(first), `a los ${k * 200} ms un cartel cambió de lugar`);
        for (const { id, box } of s.signs) tops.set(id, [...(tops.get(id) ?? []), box.top]);
      }
      const last = await stats(page), jumps = [...tops.values()].map((list) => Math.max(...list) - Math.min(...list));
      expect(Math.max(...jumps) <= 6, `un cartel se movió ${Math.max(...jumps)} px en reposo`);
      expect(last.frames - first.frames <= 12 * 12 + 4, `${last.frames - first.frames} cuadros en 12 s`);
      return `12 s, ${first.signs.length} carteles en su lugar, hasta ${Math.max(...jumps)} px con la flotación, ${last.frames - first.frames} cuadros`;
    } finally { await context.close(); }
  },
  // ADR 0044: what a sign left out shows under the pointer, and the click still opens that island.
  async "labels.hover"(browser) {
    const { context, page } = await open(browser, "fixture=viaje&session=3", { size: [900, 600] });
    try {
      const s = await stats(page);
      const small = s.signs.find(({ level }) => level !== "full");
      expect(small, `ningún cartel corto: ${JSON.stringify(s.signs.map(({ id, level }) => [id, level]))}`);
      const at = [(small.box.left + small.box.right) / 2, (small.box.top + small.box.bottom) / 2];
      const frames = s.frames;
      const seen = () => page.evaluate((id) => { const e = document.querySelector(`.voxel-label[data-agent-id="${id}"]`); return { level: e.dataset.level, shown: e.style.visibility !== "hidden", meta: e.querySelector(".voxel-label-meta").offsetHeight }; }, small.id);
      await page.mouse.move(...at);
      const over = await seen();
      expect(over.shown && over.level === "full" && over.meta > 0, `con el puntero encima: ${JSON.stringify(over)}`);
      const m = await measureSigns(page);
      expect(!m.bad.some((b) => b.includes("pisa a")), m.bad.join("; "));
      expect((await stats(page)).frames === frames, "pasar el puntero pidió cuadros");
      await page.mouse.click(...at);
      expect((await page.evaluate(() => window.__ao.picks())).at(-1) === small.id, "el clic no abre esa isla");
      await page.mouse.move(450, 590);
      await page.clock.runFor(100);
      expect((await seen()).level === small.level || (await seen()).level === "short", "no vuelve a achicarse");
      return `${small.id}: ${small.level} → full → ${(await seen()).level}, sin cuadros de más`;
    } finally { await context.close(); }
  },
};

let failed = 0;
try {
  await ensureVite();
  const only = process.argv[2]?.split(",");
  for (const [name, run] of Object.entries(cases)) {
    if (only && !only.includes(name)) continue;
    for (let attempt = 1; ; attempt++) {
      const browser = await playwright.chromium.launch(GPU);
      try {
        const note = await run(browser);
        console.log(`CHECK ${name} ok${note ? ` (${note})` : ""}`);
      } catch (error) {
        // the renderer of a shared machine can die on its own: a case gets 3 tries for that and nothing else
        if (attempt < 3 && /Target crashed/.test(String(error?.message ?? error))) continue;
        failed++;
        console.log(`FAIL ${name}: ${error instanceof Check ? error.message : error?.stack ?? error}`);
      } finally { await browser.close().catch(() => {}); }
      break;
    }
  }
} catch (e) {
  process.stderr.write(`${e?.stack ?? e}\n`);
  failed++;
} finally { stopVite(); }
process.exit(failed ? 1 : 0);
