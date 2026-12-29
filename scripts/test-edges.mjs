#!/usr/bin/env node
// N7 (tramo A): the session arrows at the edges of the window (AC3, AC5, AC6, AC7, AC8) on `vite dev` with a fake
// clock, `?fixture=islas&sessions=6`, 1280x800. The extra sessions come from ui/src/dev/fixture.ts (`&sessions=N`).
// Local, like test:card: it is not part of the CI.
//
//   node scripts/test-edges.mjs [case,case]        (or `npm run test:edges [case,case]` from ui/)
//
// Cases: n7.render, n7.privacy, n7.click, n7.right-click, n7.blink, n7.focus-kept, n7.more, n7.keys, n7.keys-blocked,
// n7.drag, n7.layout, n7.rest, n7.ambient, n7.sheets.
// QA (union A+B, edge cases): n7.qa-repeat, n7.qa-gone, n7.qa-counts, n7.qa-codex-privacy, n7.qa-card, n7.qa-pan,
// n7.qa-hidden, n7.qa-notify, n7.qa-dblclick.
// ADR 0055 («Esperan»): espera.list, espera.keys, espera.loop, espera.option, espera.held, espera.enter, espera.ways, espera.still, espera.mark, espera.same,
// espera.layout, espera.base. The last one compares pixels with another commit, served from target/base-<commit> in the
// next port: TEST_EDGES_BASE=571f92f (the one before «Esperan»); without that variable it is skipped (`SKIP <name>`).
// Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
// `n7.sheets` writes the PNG sheets to target/qa-n7a/ (or TEST_EDGES_OUT). Port: TEST_EDGES_PORT (default 5173), GPU: TEST_EDGES_GPU=1; it
// reuses a vite that answers there or starts one and stops it on exit. Playwright comes from ui/ or from NODE_PATH.
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { watchFrames } from "./frame-errors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const PORT = Number(process.env.TEST_EDGES_PORT ?? 5173);
const base = `http://localhost:${PORT}`;
const OUT = process.env.TEST_EDGES_OUT ?? path.join(repo, "target", "qa-n7a");
const T0 = Date.parse("2026-12-17T12:00:00Z");
const AT = 45000;
const AFTER_SCRIPT = 76000;

let playwright;
try {
  playwright = createRequire(path.join(repo, "ui", "package.json"))("playwright");
} catch {
  try {
    playwright = createRequire(import.meta.url)("playwright");
  } catch {
    process.stderr.write("Playwright no está instalado (no correr `playwright install`; usar el del entorno via NODE_PATH)\n");
    process.exit(6);
  }
}

// --- vite (same block as test-card.mjs) ---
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

// --- helpers ---
class Check extends Error {}
/** The case did not run: neither ok nor a failure. */
class Skip extends Error {}
const expect = (cond, why) => { if (!cond) throw new Check(why); };

async function open(browser, { from = base, query = "&qa-ambient=0", at = AT, finishScript = false, size = [1280, 800], reducedMotion = "no-preference", pose = "overview" } = {}) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR", reducedMotion,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.goto(`${from}/?fixture=islas&pose=${pose}${query}`);
  const deadline = Date.now() + 60000;
  for (;;) {
    const ready = await page.evaluate(() => {
      const s = window.__aoScene?.stats();
      if (s?.meshError) return { error: s.meshError };
      return window.__ao?.world?.()?.sessionId && s?.meshReady && window.__aoCard ? { ok: true } : null;
    }).catch(() => null);
    if (ready?.error) throw new Check(`malla: ${ready.error}`);
    if (ready?.ok) break;
    if (Date.now() > deadline) throw new Check("la escena no cargó en 60 s");
    await sleep(50);
  }
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.clock.fastForward(finishScript ? AFTER_SCRIPT : at);
  await page.clock.runFor(3000);
  if (finishScript) {
    for (let i = 0; i < 120; i++) {
      if (!(await page.evaluate(() => document.querySelector(".voxel-dialog--live") !== null))) break;
      await page.clock.runFor(2000);
    }
    await page.clock.runFor(2000);
  }
  for (let i = 0; i < 40 && !(await stats(page)).settled; i++) await page.clock.runFor(500);
  expect((await stats(page)).settled, "la escena no se asentó");
  return { context, page, errors };
}

const six = "&sessions=6&qa-ambient=0";
const stats = (page) => page.evaluate(() => window.__aoScene.stats());
const sessionId = (page) => page.evaluate(() => window.__ao.world()?.sessionId ?? null);
/** Session ids of the arrows of one side, nearest first (the order of the DOM). */
const sideIds = (page, side) => page.evaluate((s) => [...document.querySelectorAll(`.voxel-edges--${s} .voxel-edge:not(.voxel-edge--more)`)].map((b) => b.dataset.fid.replace("voxel-edge:", "")), side);
const edgeBox = (page, fid) => page.evaluate((f) => {
  const b = document.querySelector(`[data-fid="${f}"]`);
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
}, fid);
async function clickEdge(page, fid, opts) {
  const b = await edgeBox(page, fid);
  expect(b, `no hay una flecha ${fid}`);
  await page.mouse.move(b.cx, b.cy);
  await page.mouse.click(b.cx, b.cy, opts);
  await page.clock.runFor(300);
}
async function drag(page, [x, y], [dx, dy], opts = {}) {
  await page.mouse.move(x, y);
  await page.mouse.down(opts);
  for (let i = 1; i <= 8; i++) { await page.mouse.move(x + dx * i / 8, y + dy * i / 8); await page.clock.runFor(16); }
  await page.mouse.up(opts);
  await page.clock.runFor(300);
}
const hasCard = (page) => page.evaluate(() => document.querySelector(".voxel-card") !== null);
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const cases = {
  async "n7.render"(browser) {
    const { context, page, errors } = await open(browser, { query: six });
    try {
      const left = await sideIds(page, "left");
      const right = await sideIds(page, "right");
      expect(left.length === 2 && right.length === 3, `izquierda ${left.length}, derecha ${right.length} (esperado 2 y 3)`);
      expect(left.join() === "fx-extra-1,fx-pausa", `izquierda: ${left}`);
      expect(right.join() === "fx-extra-2,fx-extra-3,fx-extra-4", `derecha: ${right}`);
      const slots = await page.evaluate(() => ({
        active: document.querySelectorAll(".voxel-slot:not(.voxel-slot--pause, .voxel-slot--waits)").length,
        pause: document.querySelector('[data-fid="voxel-pause"]') !== null,
        nav: [...document.querySelectorAll("nav.voxel-edges")].map((n) => n.getAttribute("aria-label")),
      }));
      expect(slots.active === 0, `${slots.active} botones de sesión en la barra`);
      expect(slots.pause, "falta «Pausa»");
      expect(slots.nav.join() === "Sesiones a la izquierda,Sesiones a la derecha", `nav: ${slots.nav}`);
      const text = await page.evaluate(() => [...document.querySelectorAll(".voxel-edge")].map((b) => b.textContent).join(" | "));
      expect(/Proyecto 2/.test(text) && /pide permiso/.test(text) && /pregunta/.test(text) && /trabajando/.test(text), `texto: ${text}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "n7.privacy"(browser) {
    const { context, page } = await open(browser, { query: six });
    try {
      const all = await page.evaluate(() => [...document.querySelectorAll(".voxel-edge")].map((b) => [b.textContent, b.title, b.getAttribute("aria-label")].join("|")).join("\n"));
      expect(all.length > 0, "no hay flechas");
      expect(!all.includes("SECRET"), "una flecha trae un texto secreto");
      const bad = await page.evaluate(() => [...document.querySelectorAll(".voxel-edge")].some((b) => /SECRET|Which option/.test(b.outerHTML)));
      expect(!bad, "el HTML de una flecha trae un texto secreto");
    } finally { await context.close(); }
  },
  async "n7.click"(browser) {
    const { context, page } = await open(browser, { query: six });
    try {
      expect((await sessionId(page)) === "fx-islas", `sesión de partida: ${await sessionId(page)}`);
      await clickEdge(page, "voxel-edge:fx-extra-3");
      expect((await sessionId(page)) === "fx-extra-3", `sesión tras el clic: ${await sessionId(page)}`);
      expect(!(await hasCard(page)), "un clic en la flecha abrió una ficha");
      const left = await sideIds(page, "left");
      expect(left.includes("fx-islas") && !left.includes("fx-extra-3"), `las flechas no se reordenaron: ${left}`);
      expect((await sideIds(page, "right")).join() === "fx-extra-4", `derecha: ${await sideIds(page, "right")}`);
    } finally { await context.close(); }
  },
  async "n7.right-click"(browser) {
    const { context, page } = await open(browser, { query: six });
    try {
      await clickEdge(page, "voxel-edge:fx-extra-3", { button: "right" });
      expect((await sessionId(page)) === "fx-islas", `el clic derecho viajó a ${await sessionId(page)}`);
      await clickEdge(page, "voxel-edge:fx-extra-3", { button: "middle" });
      expect((await sessionId(page)) === "fx-islas", `el clic del medio viajó a ${await sessionId(page)}`);
    } finally { await context.close(); }
  },
  async "n7.blink"(browser) {
    const { context, page } = await open(browser, { query: six });
    try {
      const info = await page.evaluate(() => {
        const read = (f) => {
          const b = document.querySelector(`[data-fid="${f}"]`);
          return { blink: b.dataset.blink, name: getComputedStyle(b).animationName, text: b.textContent };
        };
        return { perm: read("voxel-edge:fx-extra-2"), ask: read("voxel-edge:fx-extra-3"), work: read("voxel-edge:fx-extra-4") };
      });
      expect(info.perm.blink === "true" && info.perm.name !== "none", `permiso: ${JSON.stringify(info.perm)}`);
      expect(info.ask.blink === "false" && info.ask.name === "none", `la pregunta parpadea: ${JSON.stringify(info.ask)}`);
      expect(info.work.blink === "false" && info.work.name === "none", `trabajando parpadea: ${JSON.stringify(info.work)}`);
    } finally { await context.close(); }
    const reduced = await open(browser, { query: six, reducedMotion: "reduce" });
    try {
      const r = await reduced.page.evaluate(() => {
        const b = document.querySelector('[data-fid="voxel-edge:fx-extra-2"]');
        return { blink: b.dataset.blink, name: getComputedStyle(b).animationName, mark: getComputedStyle(b.querySelector(".voxel-edge__mark")).animationName };
      });
      expect(r.blink === "true" && r.name === "none" && r.mark === "none", `con movimiento reducido: ${JSON.stringify(r)}`);
    } finally { await reduced.context.close(); }
  },
  async "n7.focus-kept"(browser) {
    const { context, page } = await open(browser, { query: six });
    try {
      // the pause list opens, the focus goes to an arrow, and «Dar por terminada» (fx-pausa) changes the model under it
      await page.evaluate(() => document.querySelector('[data-fid="voxel-pause"]').click());
      await page.clock.runFor(200);
      await page.evaluate(() => document.querySelector('[data-fid="voxel-edge:fx-extra-4"]').focus());
      const before = await sideIds(page, "left");
      await page.evaluate(() => document.querySelector(".voxel-paused__dismiss").click());
      await page.clock.runFor(500);
      const after = await sideIds(page, "left");
      expect(before.includes("fx-pausa") && !after.includes("fx-pausa"), `el delta no cambió las flechas: ${before} -> ${after}`);
      const focus = await page.evaluate(() => document.activeElement?.dataset?.fid ?? null);
      expect(focus === "voxel-edge:fx-extra-4", `el foco quedó en ${focus}`);
    } finally { await context.close(); }
  },
  async "n7.more"(browser) {
    const { context, page } = await open(browser, { query: "&sessions=8&qa-ambient=0" });
    try {
      const right = await sideIds(page, "right");
      expect(right.length === 3, `derecha: ${right}`);
      const more = await page.evaluate(() => {
        const b = document.querySelector(".voxel-edges--right .voxel-edge--more");
        return b ? { text: b.textContent, aria: b.getAttribute("aria-label") } : null;
      });
      expect(more && more.text === "+1", `«+N»: ${JSON.stringify(more)}`);
      await page.evaluate(() => document.querySelector(".voxel-edges--right .voxel-edge--more").click());
      await page.clock.runFor(300);
      expect((await sessionId(page)) === "fx-extra-6", `«+1» viajó a ${await sessionId(page)} (esperado fx-extra-6)`);
    } finally { await context.close(); }
  },
  async "n7.keys"(browser) {
    const { context, page } = await open(browser, { query: six });
    try {
      await page.focus("#scene");
      const r0 = (await sideIds(page, "right"))[0];
      await page.keyboard.press("Control+ArrowRight");
      await page.clock.runFor(300);
      expect((await sessionId(page)) === r0, `Ctrl+→ fue a ${await sessionId(page)} (esperado ${r0})`);
      const l0 = (await sideIds(page, "left"))[0];
      await page.keyboard.press("Control+ArrowLeft");
      await page.clock.runFor(3000 /* QA (union A+B): let the trip end; the canvas keys are ignored while it lasts */);
      expect((await sessionId(page)) === l0, `Ctrl+← fue a ${await sessionId(page)} (esperado ${l0})`);
      // ADR 0058: the arrow alone moves the map, Shift+arrow turns: neither changes the session
      const here = await sessionId(page);
      const a0 = (await stats(page)).camera;
      await page.keyboard.press("Shift+ArrowRight");
      await page.clock.runFor(300);
      const a1 = (await stats(page)).camera;
      expect((await sessionId(page)) === here && Math.abs(a1.azimuth - a0.azimuth) > 0.5, `Mayús+→ solo debía girar (${a0.azimuth} -> ${a1.azimuth}, sesión ${await sessionId(page)})`);
      await page.keyboard.press("ArrowRight");
      await page.clock.runFor(600);
      const a2 = (await stats(page)).camera;
      const moved = Math.hypot(a2.target[0] - a1.target[0], a2.target[1] - a1.target[1], a2.target[2] - a1.target[2]);
      expect((await sessionId(page)) === here && moved > 1e-3, `→ debía mover el mapa (target movió ${moved})`);
      // at the extreme nothing happens
      for (let i = 0; i < 10 && (await sideIds(page, "right")).length > 0; i++) {
        await page.keyboard.press("Control+ArrowRight");
        await page.clock.runFor(200);
      }
      expect((await sideIds(page, "right")).length === 0, "no se llegó al extremo derecho");
      const end = await sessionId(page);
      await page.keyboard.press("Control+ArrowRight");
      await page.clock.runFor(300);
      expect((await sessionId(page)) === end, "Ctrl+→ en el extremo cambió de sesión");
    } finally { await context.close(); }
  },
  async "n7.keys-blocked"(browser) {
    const { context, page } = await open(browser, { query: six });
    try {
      const here = await sessionId(page);
      // a text field somewhere in the page
      await page.evaluate(() => {
        const i = document.createElement("input");
        i.id = "qa-input";
        document.body.append(i);
        i.focus();
      });
      await page.keyboard.press("Control+ArrowRight");
      await page.clock.runFor(300);
      expect((await sessionId(page)) === here, "Ctrl+→ viajó con el foco en un <input>");
      await page.evaluate(() => document.getElementById("qa-input").remove());
      // an open dialog
      await page.evaluate(() => {
        const d = document.createElement("dialog");
        d.id = "qa-dialog";
        d.setAttribute("open", "");
        document.body.append(d);
      });
      await page.keyboard.press("Control+ArrowRight");
      await page.clock.runFor(300);
      expect((await sessionId(page)) === here, "Ctrl+→ viajó con un dialog[open]");
      await page.evaluate(() => document.getElementById("qa-dialog").remove());
      // Opciones: a layer with its inputs
      await page.evaluate(() => document.querySelector('[data-fid="voxel-options"]').click());
      await page.clock.runFor(500);
      const inputs = await page.evaluate(() => {
        const i = document.querySelector("#view input, #view select");
        if (i) i.focus();
        return { layer: !document.getElementById("view").hidden, input: i !== null, focused: document.activeElement?.tagName };
      });
      expect(inputs.layer, "no abrió Opciones");
      await page.keyboard.press("Control+ArrowRight");
      await page.clock.runFor(300);
      expect((await sessionId(page)) === here, `Ctrl+→ viajó con la capa abierta (input ${inputs.input}, foco ${inputs.focused})`);
      await page.evaluate(() => document.querySelector('[data-fid="layer:back"]').click());
      await page.clock.runFor(300);
      await page.focus("#scene");
      await page.keyboard.press("Control+ArrowRight");
      await page.clock.runFor(300);
      expect((await sessionId(page)) !== here, "cerrada la capa, Ctrl+→ no viajó");
    } finally { await context.close(); }
  },
  async "n7.drag"(browser) {
    const { context, page } = await open(browser, { query: six });
    try {
      const here = await sessionId(page);
      const b = await edgeBox(page, "voxel-edge:fx-extra-4");
      // a drag that starts 10 px from the box (past the column's inner edge) reaches the scene
      const start = [b.left - 10, b.cy];
      const c0 = (await stats(page)).camera;
      await drag(page, start, [-70, 0], { button: "right" });
      const c1 = (await stats(page)).camera;
      expect((await sessionId(page)) === here, "el arrastre derecho viajó");
      expect(Math.abs(c1.azimuth - c0.azimuth) > 0.5, `el arrastre derecho no giró (${c0.azimuth} -> ${c1.azimuth})`);
      await drag(page, [b.left - 10, b.cy], [-70, 0]);
      const c2 = (await stats(page)).camera;
      const moved = Math.hypot(c2.target[0] - c1.target[0], c2.target[1] - c1.target[1], c2.target[2] - c1.target[2]);
      expect((await sessionId(page)) === here, "el arrastre izquierdo viajó");
      expect(moved > 1e-3, `el arrastre izquierdo no movió el mapa (${moved})`);
      // a press on the arrow released outside is not a click
      await page.mouse.move(b.cx, b.cy);
      await page.mouse.down();
      await page.mouse.move(b.cx - 300, b.cy + 40, { steps: 4 });
      await page.mouse.up();
      await page.clock.runFor(300);
      expect((await sessionId(page)) === here, "soltar afuera viajó");
      expect(!(await hasCard(page)), "un arrastre abrió una ficha");
    } finally { await context.close(); }
  },
  async "n7.layout"(browser) {
    const notes = [];
    for (const size of [[1280, 800], [900, 600]]) {
      for (const pose of ["overview", "hero", "main-close"]) {
        const { context, page } = await open(browser, { query: "&sessions=7&qa-ambient=0", size, pose });
        try {
          const tag = `${size[0]}x${size[1]} ${pose}`;
          const boxes = () => page.evaluate(() => {
            const rect = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height }; };
            const all = (sel) => [...document.querySelectorAll(sel)].map(rect).filter((r) => r.w > 0 && r.h > 0);
            const labels = [...document.querySelectorAll(".voxel-label")].filter((l) => l.style.visibility !== "hidden" && l.style.display !== "none").map(rect).filter((r) => r.w > 0);
            return {
              edges: all(".voxel-edge"),
              hud: [...all(".voxel-corner"), ...all(".voxel-tools"), ...all(".voxel-sessions")],
              card: all(".voxel-card"), history: all(".voxel-history:not([hidden])"), labels,
            };
          });
          const b0 = await boxes();
          expect(b0.edges.length >= 5, `${tag}: solo ${b0.edges.length} flechas`);
          for (const e of b0.edges) {
            expect(!b0.hud.some((h) => overlaps(e, h)), `${tag}: una flecha corta el HUD`);
            expect(!b0.labels.some((l) => overlaps(e, l)), `${tag}: un cartel corta una flecha`);
          }
          if (pose === "overview") {
            await page.evaluate(() => window.__aoCard.open("main"));
            await page.clock.runFor(500);
            await page.evaluate(() => document.querySelector("#voxel-history-toggle").click());
            await page.clock.runFor(500);
            const b1 = await boxes();
            expect(b1.card.length === 1 && b1.history.length === 1, `${tag}: no se abrieron la ficha y el historial`);
            for (const e of b1.edges) {
              expect(!b1.card.some((c) => overlaps(e, c)), `${tag}: una flecha corta la ficha`);
              expect(!b1.history.some((h) => overlaps(e, h)), `${tag}: una flecha corta el historial`);
              expect(!b1.hud.some((h) => overlaps(e, h)), `${tag}: con ficha e historial, una flecha corta el HUD`);
            }
          }
          notes.push(tag);
        } finally { await context.close(); }
      }
    }
    return `${notes.length} combinaciones sin cortes`;
  },
  async "n7.rest"(browser) {
    const { context, page } = await open(browser, { query: six, finishScript: true });
    try {
      await page.clock.runFor(2000);
      expect(await page.evaluate(() => document.querySelector('[data-blink="true"]') !== null), "no hay una flecha parpadeando");
      const f0 = (await stats(page)).frames;
      await page.clock.runFor(30000);
      const d = (await stats(page)).frames - f0;
      expect(d === 0, `frames +${d} en 30 s con una flecha parpadeando y qa-ambient=0`);
      return `frames +${d} en 30 s`;
    } finally { await context.close(); }
  },
  async "n7.ambient"(browser) {
    const { context, page } = await open(browser, { query: "&sessions=6", finishScript: true });
    try {
      expect(await page.evaluate(() => document.querySelector('[data-blink="true"]') !== null), "no hay una flecha parpadeando");
      // ADR 0065: 24 while something happens, 12 with somebody walking and 8 at rest, so only the rest gives 240
      await page.evaluate(() => window.__aoScene.setAmbient(24, true));
      await page.clock.runFor(16000);
      const f0 = (await stats(page)).frames;
      await page.clock.runFor(30000);
      const d = (await stats(page)).frames - f0;
      expect(d >= 239 && d <= 241, `frames +${d} en 30 s con el ambiente en reposo (esperado 240 ± 1)`);
      return `frames +${d} en 30 s`;
    } finally { await context.close(); }
  },
  async "n7.sheets"(browser) {
    fs.mkdirSync(OUT, { recursive: true });
    const written = [];
    const shot = async (page, name) => {
      const file = path.join(OUT, `${name}.png`);
      fs.writeFileSync(file, await page.screenshot());
      written.push(name);
    };
    /** Pauses the blink of every arrow at `ms` into its cycle (the CSS animation runs outside the fake clock). */
    const phase = (page, ms) => page.evaluate((t) => {
      for (const a of document.getAnimations()) { a.pause(); a.currentTime = t; }
    }, ms);
    for (const sky of ["dia", "atardecer"]) {
      for (const size of [[1280, 800], [900, 600]]) {
        const tag = `${sky}-${size[0]}x${size[1]}`;
        const query = (n) => `&sessions=${n}&qa-ambient=0&sky=${sky}`;
        // 1 session: «Dar por terminada» to fx-pausa, no arrows left
        {
          const { context, page } = await open(browser, { query: query(2), size });
          try {
            await page.evaluate(() => document.querySelector('[data-fid="voxel-pause"]').click());
            await page.clock.runFor(200);
            await page.evaluate(() => document.querySelector(".voxel-paused__dismiss").click());
            await page.clock.runFor(800);
            expect(await page.evaluate(() => document.querySelectorAll(".voxel-edge").length) === 0, `${tag}: con 1 sesión quedaron flechas`);
            await shot(page, `n7a-1-sesion-${tag}`);
          } finally { await context.close(); }
        }
        {
          const { context, page } = await open(browser, { query: query(3), size });
          try { await shot(page, `n7a-3-sesiones-${tag}`); } finally { await context.close(); }
        }
        {
          const { context, page } = await open(browser, { query: query(8), size });
          try {
            await shot(page, `n7a-8-sesiones-mas-${tag}`);
            await phase(page, 100);
            await shot(page, `n7a-parpadeo-A-${tag}`);
            await phase(page, 600);
            await shot(page, `n7a-parpadeo-B-${tag}`);
          } finally { await context.close(); }
        }
        {
          const { context, page } = await open(browser, { query: query(7), size });
          try {
            await shot(page, `n7a-7-sesiones-${tag}`);
            await page.evaluate(() => window.__aoCard.open("main"));
            await page.clock.runFor(500);
            await shot(page, `n7a-ficha-${tag}`);
            await page.evaluate(() => document.querySelector(".voxel-card__close")?.click());
            await page.clock.runFor(300);
            await page.evaluate(() => document.querySelector("#voxel-history-toggle").click());
            await page.clock.runFor(500);
            await shot(page, `n7a-historial-${tag}`);
          } finally { await context.close(); }
        }
      }
    }
    return `${written.length} hojas en ${path.relative(repo, OUT)}`;
  },
};

// --- QA (tester, N7 union A+B): edge cases the criteria do not cover, on the HUD fixture with a test-only hook ----------
// The served dev/fixture.ts gets a few lines appended (page.route): the delta emitter, the fixture store, the host events
// and, with window.__qaCodex, a made-up Codex session in the snapshot. No production file is touched.
const QA_HOOK = `
;window.__qa = { emit, sessions: () => structuredClone([...state.sessions.values()]) };
const __listen = fixtureListen;
fixtureListen = (ev, cb) => { (window.__qaEvents ??= {})[ev] = cb; return __listen(ev, cb); };
const __snap = snapshotNow;
snapshotNow = () => {
  const s = __snap();
  if (window.__qaCodex && !s.sessions.some((x) => x.tool?.id === "codex")) {
    const from = s.sessions.find((x) => x.id === "fx-islas");
    s.sessions.push({ ...structuredClone(from), id: "codex:qa-snap", tool: CODEX_TOOL, displayName: "CODEX-SNAP", startedAt: from.startedAt + 1 });
  }
  return s;
};`;

async function openQa(browser, { query = six, reducedMotion = "no-preference", codex = false, finishScript = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR", reducedMotion });
  const page = await context.newPage();
  const errors = [];
  const logs = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  page.on("console", (m) => logs.push(m.text()));
  if (codex) await context.addInitScript(() => { window.__qaCodex = true; });
  await page.route(/\/src\/dev\/fixture\.ts/, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()) + QA_HOOK });
  });
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.goto(`${base}/?fixture=islas&pose=overview${query}`);
  const deadline = Date.now() + 90000;
  for (;;) {
    const ready = await page.evaluate(() => window.__qa && window.__ao?.world?.()?.sessionId && window.__aoScene?.stats().meshReady).catch(() => false);
    if (ready) break;
    if (Date.now() > deadline) throw new Check("la escena no cargó");
    await sleep(100);
  }
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.clock.fastForward(finishScript ? AFTER_SCRIPT : AT);
  for (let i = 0; i < 60; i++) {
    await page.clock.runFor(1000);
    if (await page.evaluate(() => window.__aoScene.stats().settled && !document.querySelector(".voxel-dialog--live"))) break;
  }
  return { context, page, errors, logs };
}

const travel = (page) => page.evaluate(() => window.__aoScene.stats().travel);
const state = (page) => page.evaluate(() => {
  const s = window.__aoScene.stats();
  return { phase: s.travel.phase, scene: s.travel.session, target: s.travel.target, swaps: s.travel.swaps, veil: s.travel.veilVisible,
    hud: window.__ao.world()?.sessionId ?? null, opacity: document.querySelector("#overlay").style.opacity, islands: s.islands, cam: s.camera };
});
async function until(page, phase, limit = 200) {
  for (let i = 0; i < limit; i++) {
    if ((await travel(page)).phase === phase) return;
    await page.clock.runFor(32);
  }
  throw new Check(`el viaje no llegó a «${phase}» (está en ${(await travel(page)).phase})`);
}
async function rested(page, tag) {
  await until(page, "idle", 600).catch((e) => { throw new Check(`${tag}: ${e.message}`); });
  await page.clock.runFor(600);
  const s = await state(page);
  expect(!s.veil && s.opacity === "" && s.scene === s.hud, `${tag}: en reposo quedó ${JSON.stringify({ ...s, cam: undefined })}`);
  return s;
}
const camDiff = (a, b) => Math.max(...a.position.map((v, i) => Math.abs(v - b.position[i])), ...a.target.map((v, i) => Math.abs(v - b.target[i])));
const clickNow = (page, id) => page.evaluate((i) => document.querySelector(`[data-fid="voxel-edge:${i}"]`).click(), id);
const emit = (page, part) => page.evaluate((p) => window.__qa.emit({ sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [], ...p }), part);
/** Upserts a copy of `from` as `id` with `patch`. */
const upsert = (page, id, patch = {}, from = "fx-extra-4") => page.evaluate(([i, p, f]) => {
  const all = window.__qa.sessions();
  const s = structuredClone(all.find((x) => x.id === i) ?? all.find((x) => x.id === f) ?? all[0]);
  Object.assign(s, { id: i }, p);
  window.__qa.emit({ sessionsUpserted: [{ ...s, agents: [] }], sessionsRemoved: [], agentsUpserted: s.agents.map((a) => [i, a]), agentsRemoved: [], spawned: [], handoffs: [] });
}, [id, patch, from]);
const CODEX = { id: "codex", label: "Codex", informs: ["status", "subagents", "tokens", "model"] };
const edges = (page) => page.evaluate(() => [...document.querySelectorAll(".voxel-edge")].map((b) => ({
  fid: b.dataset.fid, blink: b.dataset.blink, state: b.dataset.state, text: b.textContent, aria: b.getAttribute("aria-label"), title: b.title })));

Object.assign(cases, {
  async "n7.qa-repeat"(browser) {
    const { context, page, errors } = await openQa(browser, { query: "&sessions=8&qa-ambient=0" });
    try {
      // the same target three times and then Ctrl+arrow repeated, all before the swap: one swap, the last destination
      let s0 = (await state(page)).swaps;
      await clickNow(page, "fx-extra-2");
      await page.clock.runFor(80);
      await clickNow(page, "fx-extra-3");
      await clickNow(page, "fx-extra-3").catch(() => {});
      await page.keyboard.press("Control+ArrowRight");
      await page.keyboard.press("Control+ArrowRight");
      expect((await travel(page)).phase === "out", `fase ${(await travel(page)).phase}`);
      let s = await rested(page, "repetidos en out");
      expect(s.swaps === s0 + 1, `repetidos en out: swaps +${s.swaps - s0}`);
      const note = [`out: destino ${s.hud}`];
      // back to the origin before the swap: it ends where it started
      const origin = s.hud;
      s0 = s.swaps;
      await page.keyboard.press("Control+ArrowLeft");
      await page.clock.runFor(80);
      await page.keyboard.press("Control+ArrowRight");
      s = await rested(page, "ida y vuelta antes del cambio");
      expect(s.hud === origin && s.scene === origin && s.islands > 0, `ida y vuelta: ${s.hud} (origen ${origin}), ${s.islands} islas`);
      note.push(`ida y vuelta: swaps +${s.swaps - s0}`);
      // held Ctrl+arrow (key repeat) across several phases
      await page.focus("#scene");
      await page.keyboard.down("Control");
      for (let i = 0; i < 12; i++) { await page.keyboard.down("ArrowLeft"); await page.clock.runFor(150); }
      await page.keyboard.up("ArrowLeft");
      await page.keyboard.up("Control");
      s = await rested(page, "Ctrl+← sostenida");
      // during `in`, another one chains
      s0 = s.swaps;
      await page.keyboard.press("Control+ArrowRight");
      await until(page, "in");
      await page.keyboard.press("Control+ArrowRight");
      s = await rested(page, "encadenado en in");
      expect(s.swaps === s0 + 2, `encadenado: swaps +${s.swaps - s0}`);
      const c = s.cam;
      await drag(page, [640, 400], [-60, 0], { button: "right" });
      expect(Math.abs((await state(page)).cam.azimuth - c.azimuth) > 0.5, "tras los viajes el arrastre ya no gira");
      expect(!errors.length, errors.join("; "));
      return note.join(", ");
    } finally { await context.close(); }
  },
  async "n7.qa-gone"(browser) {
    const { context, page, errors } = await openQa(browser);
    try {
      const gone = (id) => emit(page, { sessionsRemoved: [id] });
      // the destination closes before the swap
      await clickNow(page, "fx-extra-3");
      await page.clock.runFor(100);
      await gone("fx-extra-3");
      let s = await rested(page, "destino cerrado en out");
      expect(s.hud !== "fx-extra-3" && s.scene === s.hud, `quedó en ${s.scene}`);
      const notes = [`destino cerrado en out -> ${s.hud}`];
      // the destination closes while coming down: chains to another one
      const next = (await sideIds(page, "right"))[0] ?? (await sideIds(page, "left"))[0];
      await clickNow(page, next);
      await until(page, "in");
      await gone(next);
      s = await rested(page, "destino cerrado en in");
      expect(s.hud !== next, `quedó en la sesión cerrada ${next}`);
      notes.push(`cerrado en in -> ${s.hud}`);
      // the origin closes before the swap
      const from = s.hud;
      const to = (await sideIds(page, "right"))[0] ?? (await sideIds(page, "left"))[0];
      await clickNow(page, to);
      await page.clock.runFor(100);
      await gone(from);
      s = await rested(page, "origen cerrado en out");
      expect(s.hud === to, `origen cerrado: quedó en ${s.hud}, esperado ${to}`);
      // every session closes mid-trip
      const other = (await sideIds(page, "right"))[0] ?? (await sideIds(page, "left"))[0];
      await clickNow(page, other);
      await page.clock.runFor(200);
      const ids = await page.evaluate(() => window.__qa.sessions().map((x) => x.id));
      await emit(page, { sessionsRemoved: ids });
      await page.clock.runFor(1500);
      s = await state(page);
      expect(s.hud === null && s.phase === "idle" && !s.veil && s.opacity === "" && s.islands === 0, `0 sesiones a mitad del viaje: ${JSON.stringify({ ...s, cam: undefined })}`);
      expect((await edges(page)).length === 0, "0 sesiones: quedaron flechas");
      await page.keyboard.press("Control+ArrowRight");
      await page.clock.runFor(300);
      // the first session to come back appears directly, and the camera answers
      await page.evaluate(() => { window.__qa.emit({ sessionsUpserted: [{ id: "fx-back", tool: { id: "claude", label: "Claude", informs: ["status", "tokens"] }, project: "back", displayName: "Vuelta", title: "x", status: "working", stale: false, startedAt: Date.now(), lastActivityAt: Date.now(), wait: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, partial: false }, agents: [] }], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] }); });
      await page.clock.runFor(1500);
      s = await state(page);
      expect(s.phase === "idle" && s.opacity === "", `sesión nueva tras 0: ${s.phase}`);
      notes.push(`0 sesiones a mitad -> mundo vacío; la siguiente: ${s.hud}`);
      expect(!errors.length, errors.join("; "));
      return notes.join(", ");
    } finally { await context.close(); }
  },
  async "n7.qa-counts"(browser) {
    const { context, page, errors } = await openQa(browser, { query: "&sessions=8&qa-ambient=0" });
    try {
      // 8 base + 4: the right side overflows
      for (let k = 20; k < 24; k++) await upsert(page, `fx-more-${k}`, { displayName: `Extra ${k}`, startedAt: Date.now() + k, wait: null, status: "working" });
      await page.clock.runFor(500);
      let all = await edges(page);
      const more = () => all.find((e) => e.fid === "voxel-edge-more:right");
      expect(more()?.text === "+5" && more().blink === "false", `+N derecha: ${JSON.stringify(more())}`);
      // a permission pending in a hidden session
      await upsert(page, "fx-more-23", { wait: { reason: "permission", since: 1 } });
      await page.clock.runFor(500);
      all = await edges(page);
      expect(more().blink === "true" && /pide permiso/.test(more().aria), `+N con permiso oculto: ${JSON.stringify(more())}`);
      const anim = await page.evaluate(() => getComputedStyle(document.querySelector('[data-fid="voxel-edge-more:right"]')).animationName);
      expect(anim !== "none", "+N con permiso no anima");
      const left = await sideIds(page, "left"), right = await sideIds(page, "right");
      expect(left.length <= 3 && right.length === 3, `${left.length}/${right.length}`);
      // «+N» walks to the hidden ones until the permission one shows its own arrow
      await page.evaluate(() => document.querySelector('[data-fid="voxel-edge-more:right"]').click());
      await rested(page, "+N");
      // exactly one session: no arrows, the keys do nothing
      const here = (await state(page)).hud;
      await emit(page, { sessionsRemoved: await page.evaluate((h) => window.__qa.sessions().map((x) => x.id).filter((i) => i !== h), here) });
      await page.clock.runFor(1000);
      expect((await edges(page)).length === 0, "1 sesión: quedaron flechas");
      const t0 = await travel(page);
      await page.focus("#scene");
      await page.keyboard.press("Control+ArrowRight");
      await page.keyboard.press("Control+ArrowLeft");
      await page.clock.runFor(500);
      const s = await state(page);
      expect(s.hud === here && s.swaps === t0.swaps && s.phase === "idle", "1 sesión: Ctrl+flecha hizo algo");
      expect(!errors.length, errors.join("; "));
      return "+5 sin parpadeo; permiso oculto parpadea en «+5»; 1 sesión sin flechas";
    } finally { await context.close(); }
  },
  async "n7.qa-codex-privacy"(browser) {
    const { context, page, errors, logs } = await openQa(browser, { codex: true });
    try {
      const names = async () => (await page.evaluate(() => document.querySelector("#edges").outerHTML + [...document.querySelectorAll(".voxel-slot, .voxel-paused")].map((e) => e.outerHTML).join("")));
      // a Codex session in the snapshot (reloaded as after a notice) and one in a delta
      await page.evaluate(() => window.__qaEvents["office://notify-click"]?.({ sessionId: null }));
      await page.clock.runFor(500);
      await upsert(page, "codex:qa-delta", { tool: CODEX, displayName: "CODEX-DELTA", title: "SECRET-CODEX", waitDetail: "SECRET-CODEX" });
      await upsert(page, "qa-codex-provider", { tool: CODEX, displayName: "CODEX-PROVIDER", title: "SECRET-CODEX" });
      await page.clock.runFor(500);
      expect(await page.evaluate(() => window.__qa.sessions().some((s) => s.tool?.id === "codex")), "la sesión Codex no llegó al fixture");
      let html = await names();
      // N8B-B2: Codex sessions have their arrow, with the folder's name and the tool, and nothing else of theirs
      expect(/CODEX-(DELTA|PROVIDER)/.test(html) && /voxel-edge__tool">Codex</.test(html), "ninguna sesión Codex aparece en las flechas");
      expect(!/SECRET/.test(html), "el título de una sesión Codex aparece en las flechas");
      // secrets in every text field, through live deltas, on a visible and on a hidden session
      for (const id of ["fx-extra-2", "fx-extra-3", "fx-extra-4"]) {
        await page.evaluate((i) => {
          const s = window.__qa.sessions().find((x) => x.id === i);
          s.title = "SECRET-TITLE"; s.waitDetail = "SECRET-DETAIL"; s.lastPrompt = "SECRET-PROMPT";
          for (const a of s.agents) { a.description = "SECRET-AGENT"; a.activity = "SECRET-ACT"; a.name = "SECRET-NAME"; }
          window.__qa.emit({ sessionsUpserted: [{ ...s, agents: [] }], sessionsRemoved: [], agentsUpserted: s.agents.map((a) => [i, a]), agentsRemoved: [], spawned: [], handoffs: [] });
        }, id);
      }
      // same display name twice: the detail tells them apart without any title
      await upsert(page, "fx-twin", { displayName: "Proyecto 4", title: "SECRET-TWIN", startedAt: Date.now() });
      await page.clock.runFor(500);
      html = await names();
      expect(!/SECRET|Which option/.test(html), `secreto en las flechas: ${/.{30}(SECRET|Which option).{30}/.exec(html)?.[0]}`);
      await page.focus("#scene");
      for (let i = 0; i < 3; i++) { await page.keyboard.press("Control+ArrowRight"); await rested(page, "codex/privacidad"); }
      expect(!/SECRET/.test(await page.evaluate(() => document.querySelector("#edges").outerHTML)), "secreto tras viajar");
      const bad = logs.filter((l) => /SECRET|CODEX-|Proyecto|Which option/.test(l));
      expect(!bad.length, `consola con nombres o secretos: ${bad.length}`);
      expect(!errors.length, errors.join("; "));
      return `Codex (snapshot y delta) con flecha y herramienta; 0 secretos en flechas y consola (${logs.length} líneas)`;
    } finally { await context.close(); }
  },
  async "n7.qa-card"(browser) {
    const { context, page, errors } = await openQa(browser);
    try {
      await page.evaluate(() => window.__aoCard.open("main"));
      await page.clock.runFor(500);
      expect(await hasCard(page), "no abrió la ficha");
      const b = await edgeBox(page, "voxel-edge:fx-extra-3");
      await page.mouse.click(b.cx, b.cy);
      await page.clock.runFor(100);
      expect(!(await hasCard(page)), "la ficha siguió abierta al viajar");
      expect((await travel(page)).phase === "out", "no viajó");
      // a click on the scene during the trip opens nothing
      await page.mouse.click(640, 400);
      await page.mouse.dblclick(640, 420);
      await page.clock.runFor(100);
      expect(!(await hasCard(page)), "un clic durante el viaje abrió una ficha");
      await rested(page, "ficha");
      // Ctrl+arrow with the card open and the focus inside it
      await page.evaluate(() => window.__aoCard.open("main"));
      await page.clock.runFor(500);
      await page.evaluate(() => document.querySelector(".voxel-card button")?.focus());
      await page.keyboard.press("Control+ArrowLeft");
      await page.clock.runFor(100);
      expect(!(await hasCard(page)) && (await travel(page)).phase === "out", "Ctrl+← con la ficha abierta");
      await rested(page, "ficha teclado");
      // the selected session closes by itself with its card open (no selectSession involved)
      await page.evaluate(() => window.__aoCard.open("main"));
      await page.clock.runFor(500);
      const here = (await state(page)).hud;
      await emit(page, { sessionsRemoved: [here] });
      await page.clock.runFor(100);
      const after = await hasCard(page);
      await rested(page, "cierre con ficha");
      expect(!errors.length, errors.join("; "));
      return `al cerrarse la sesión elegida con la ficha abierta, la ficha ${after ? "QUEDA ABIERTA y pasa a mostrar la sesión nueva" : "se cierra"}`;
    } finally { await context.close(); }
  },
  async "n7.qa-pan"(browser) {
    const results = [];
    const reference = await openQa(browser);
    let ref;
    try {
      await reference.page.focus("#scene");
      await reference.page.keyboard.press("Control+ArrowRight");
      ref = (await rested(reference.page, "referencia")).cam;
    } finally { await reference.context.close(); }
    const scenario = async (name, before, during, after) => {
      const { context, page, errors } = await openQa(browser);
      try {
        await page.focus("#scene");
        await before?.(page);
        await page.keyboard.press("Control+ArrowRight");
        await page.clock.runFor(100);
        await during?.(page);
        await until(page, "idle", 600);
        await after?.(page);
        await page.clock.runFor(3000);
        const s = await state(page);
        results.push(`${name}: desvío ${camDiff(ref, s.cam).toFixed(4)}`);
        expect(s.opacity === "" && !s.veil && !errors.length, `${name}: ${errors.join("; ")}`);
        return { page, diff: camDiff(ref, s.cam) };
      } finally { await context.close(); }
    };
    const down = async (page, button) => { await page.mouse.move(640, 400); await page.mouse.down({ button }); for (let i = 1; i <= 5; i++) { await page.mouse.move(640 - i * 30, 400); await page.clock.runFor(16); } };
    const diffs = {};
    const run = async (n, ...f) => { diffs[n] = (await scenario(n, ...f)).diff; };
    await run("inercia de giro", async (p) => { await down(p, "right"); await p.mouse.up({ button: "right" }); });
    await run("inercia de paneo", async (p) => { await down(p, "left"); await p.mouse.up(); });
    await run("Shift+flecha, rueda y arrastres durante el viaje", null, async (p) => {
      await p.keyboard.press("Shift+ArrowRight");
      await p.keyboard.press("ArrowUp");
      await p.keyboard.press("Home");
      await p.mouse.move(640, 400);
      await p.mouse.wheel(0, 600);
      await drag(p, [640, 400], [-120, 30]);
      await drag(p, [640, 400], [-120, 30], { button: "right" });
    });
    await run("paneo sostenido al viajar, suelta durante", (p) => down(p, "left"), async (p) => { await p.mouse.move(300, 300); await p.mouse.up(); },
      async (p) => { await p.mouse.move(900, 600, { steps: 5 }); });
    await run("paneo sostenido, suelta al llegar", (p) => down(p, "left"), async (p) => { await p.mouse.move(300, 300); },
      async (p) => { await p.mouse.up(); await p.mouse.move(900, 600, { steps: 5 }); });
    await run("giro sostenido, suelta al llegar", (p) => down(p, "right"), async (p) => { await p.mouse.move(300, 300); },
      async (p) => { await p.mouse.up({ button: "right" }); await p.mouse.move(900, 600, { steps: 5 }); });
    const off = Object.entries(diffs).filter(([, d]) => d > 1e-3);
    expect(!off.length, `la cámara no quedó en la vista general: ${results.join("; ")}`);
    return results.join("; ");
  },
  async "n7.qa-hidden"(browser) {
    const notes = [];
    const hide = (page, hidden) => page.evaluate((h) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    const { context, page, errors } = await openQa(browser);
    try {
      let dest = "fx-extra-3";
      for (const at of ["out", "hold", "in"]) {
        await clickNow(page, dest);
        if (at === "out") await page.clock.runFor(100); else await until(page, at);
        await hide(page, true);
        await page.clock.runFor(5000);
        const h = await state(page);
        await hide(page, false);
        await page.clock.runFor(1000);
        const s = await rested(page, `oculta en ${at}`);
        expect(h.phase === "idle" && s.hud === dest && s.scene === dest && s.islands > 0, `oculta en ${at}: oculta=${h.phase}, quedó ${s.scene}`);
        notes.push(`oculta en ${at}: done`);
        dest = (await sideIds(page, "left"))[0] ?? (await sideIds(page, "right"))[0];
      }
      // host minimized (office://minimized) in the middle of a trip
      for (const at of ["out", "in"]) {
        const min = (m) => page.evaluate((v) => window.__qaEvents["office://minimized"](v), m);
        await clickNow(page, dest);
        if (at === "out") await page.clock.runFor(100); else await until(page, at);
        await min(true);
        await page.clock.runFor(5000);
        const h = await state(page);
        await min(false);
        await page.clock.runFor(2000);
        const s = await rested(page, `minimizada en ${at}`);
        expect(s.hud === dest, `minimizada en ${at}: quedó ${s.hud}`);
        notes.push(`minimizada en ${at}: minimizada fase ${h.phase}, al volver termina`);
        dest = (await sideIds(page, "left"))[0] ?? (await sideIds(page, "right"))[0];
      }
      // reduced motion switched on mid-trip
      await clickNow(page, dest);
      await page.clock.runFor(100);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.clock.runFor(200);
      let s = await rested(page, "reducido a mitad");
      expect(s.hud === dest, `reducido a mitad: ${s.hud}`);
      dest = (await sideIds(page, "left"))[0] ?? (await sideIds(page, "right"))[0];
      const swaps = s.swaps;
      await clickNow(page, dest);
      s = await state(page);
      expect(s.phase === "idle" && s.scene === dest && s.swaps === swaps, `con movimiento reducido: ${s.phase} ${s.scene}`);
      notes.push("reducido: directo y corta el viaje en curso");
      expect(!errors.length, errors.join("; "));
      return notes.join("; ");
    } finally { await context.close(); }
  },
  async "n7.qa-notify"(browser) {
    const { context, page, errors } = await openQa(browser);
    try {
      const notify = (id) => page.evaluate((i) => window.__qaEvents["office://notify-click"]({ sessionId: i }), id);
      await notify("fx-extra-2");
      await page.clock.runFor(100);
      { const q = await state(page); expect(q.phase === "out", `el aviso no viaja: ${JSON.stringify({ ...q, cam: undefined })}, errores ${errors.join("; ")}`); }
      await notify("fx-extra-1");
      let s = await rested(page, "avisos");
      expect(s.hud === "fx-extra-1", `quedó ${s.hud}`);
      // with a layer open: the notice closes it and travels
      await page.evaluate(() => document.querySelector('[data-fid="voxel-options"]').click());
      await page.clock.runFor(300);
      await notify("fx-extra-2");
      await page.clock.runFor(100);
      s = await state(page);
      const phase = s.phase;
      s = await rested(page, "aviso con capa");
      expect(s.hud === "fx-extra-2", `quedó ${s.hud}`);
      expect(!errors.length, errors.join("; "));
      return `aviso durante otro viaje gana el último; con Opciones abierta: fase ${phase} al pedirlo`;
    } finally { await context.close(); }
  },
});

// QA: the N2 card moves the left column of arrows (body:has(.voxel-card)) between the two clicks of a double click.
cases["n7.qa-dblclick"] = async function (browser) {
  const out = [];
  for (const size of [[1280, 800], [900, 600], [900, 600, 520, 320], [640, 400]]) {
    for (const query of ["&qa-ambient=0", six]) {
      const { context, page } = await open(browser, { query, size: size.slice(0, 2), finishScript: true });
      try {
        const [x0, y0, x1, y1] = (await stats(page)).mainScreen;
        // a fixed point on Main (its left side) when given, else the centre of its box
        const x = size[2] ?? Math.round((x0 + x1) / 2 * size[0]), y = size[3] ?? Math.round((y0 + y1) / 2 * size[1]);
        const here = await sessionId(page);
        await page.mouse.dblclick(x, y);
        await page.clock.runFor(2500);
        const s = await stats(page);
        const now = await sessionId(page);
        const tag = `${size[0]}x${size[1]} ${query === six ? "6" : "2"} sesiones, doble clic en Main (${x},${y})`;
        out.push(`${tag}: ${now === here ? `queda (isla ${s.camera.selectedIsland})` : `VIAJA a ${now}`}`);
      } finally { await context.close(); }
    }
  }
  expect(!out.some((o) => o.includes("VIAJA")), out.join("; "));
  return out.join("; ");
};

// --- ADR 0055: «Esperan» and Ctrl+down, with `&proyecto=lista&esperan=1`: fx-espera-1 (a question held, the oldest) and
// fx-espera-2 (a permission that only the hook knows of) in the task «llms», and fx-espera-3 (a question of Antigravity,
// only read here) in «guion», of another repository. The app opens on fx-islas, which asks for nothing until 60 s.
const [W1, W2, W3] = ["fx-espera-1", "fx-espera-2", "fx-espera-3"];
const HOME = "task:00000000000000c0", LLMS = "task:00000000000000f0", GUION = "task:00000000000000f1";
const waitPage = (browser, { query = "", size } = {}) => open(browser, { at: 1000, size, query: `&qa-ambient=0&proyecto=lista&esperan=1${query}` });
/** What was answered or let go, in order. */
const answered = (page) => page.evaluate(() => window.__aoSent().filter(([cmd]) => /^control_(decide|answer|release)/.test(cmd)).map(([cmd, a]) => `${cmd}:${a.sessionId}`));
const loadsOf = (page) => page.evaluate(() => window.__aoCalls().get_snapshot);
const waitsNow = (page) => page.evaluate(() => {
  const list = document.querySelector("#voxel-waits"), button = document.querySelector("[data-fid='voxel-waits']"), a = document.activeElement;
  const dialog = document.querySelector(".voxel-dialog--wait");
  const rows = [...(list?.querySelectorAll("[data-fid^='voxel-wait:']") ?? [])];
  return {
    world: window.__ao.world()?.sessionId ?? null, open: !!list && !list.hidden, scroll: list?.scrollTop ?? 0,
    rows: rows.map((b) => b.dataset.fid.slice(11)), marked: rows.filter((b) => b.getAttribute("aria-current") === "true").map((b) => b.dataset.fid.slice(11)).join(),
    meta: rows.map((b) => b.querySelector("small").textContent.replaceAll("\u00a0", " ")), button: button && { aria: button.getAttribute("aria-label"), blink: button.dataset.blink },
    foot: list?.querySelector(".voxel-waits__silent")?.textContent ?? null, notice: dialog?.querySelector(".voxel-dialog__notice")?.textContent ?? null,
    text: dialog?.querySelector(".wbody pre")?.textContent ?? dialog?.querySelector("legend, .voxel-dialog__question")?.textContent ?? null,
    focus: a === dialog && a ? "pedido" : a?.dataset?.fid ?? (a?.className || a?.tagName),
  };
});
/** The text that tells whose request is on screen. */
const ASKS_OF = { [W1]: "¿Qué versión dejo?", [W2]: "npm run release -- --dir C:/demo/llms", [W3]: "¿Sumo el segundo ejemplo?" };
/** Changes sessions as the core does. */
const patch = (page, changes) => page.evaluate((all) => {
  const sessions = window.__aoSessions();
  window.__aoDelta({
    sessionsUpserted: Object.entries(all).map(([id, over]) => ({ ...sessions.find((s) => s.id === id), ...over, agents: [] })),
    sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [],
  });
}, changes);
const QUIET = { status: "working", wait: null, waitDetail: null };
const asksNow = { status: "waiting", wait: { reason: "permission", since: T0 }, waitDetail: { kind: "tool", tool: "Bash", command: "SECRET-CMD", target: "C:/SECRET-PATH", truncated: false } };
/** fx-espera-2 asks in Claude and the hook holds nothing: it is read here, and fx-espera-1, of its task, is answered here. */
const onlyRead = async (page) => {
  await page.evaluate(() => window.__aoHolds([]));
  await patch(page, { [W2]: { ...asksNow, wait: { reason: "permission", since: T0 - 7 * 60_000 } } });
};
/** What is on screen once `ok` takes it: a notice loads before it goes. The clock of the page is still, so it is asked from here. */
async function waitsUntil(page, ok, when) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const s = await waitsNow(page);
    if (ok(s)) return s;
    expect(Date.now() < deadline, `${when}: ${JSON.stringify(s)}`);
    await sleep(50);
  }
}
/** The three ways to a request. */
const WAYS = {
  aviso: (page, id) => page.evaluate((i) => window.__aoNotify(i), id),
  lista: async (page, id) => {
    if (!(await waitsNow(page)).open) await page.click("[data-fid='voxel-waits']");
    await page.click(`[data-fid='voxel-wait:${id}']`);
  },
  tecla: async (page, id) => {
    await page.focus("#scene");
    const { rows, marked } = await waitsNow(page);
    const from = rows.indexOf(marked), to = rows.indexOf(id);
    for (let i = 0; i < (from < 0 ? to + 1 : (to - from + rows.length) % rows.length || rows.length); i++) await page.keyboard.press("Control+ArrowDown");
  },
};

/** The app of another commit: its files go to target/, with the dependencies and the vite of this one. */
async function serveCommit(commit) {
  const dir = path.join(repo, "target", `base-${commit}`), deps = fs.realpathSync(path.join(repo, "ui", "node_modules"));
  const link = path.join(dir, "ui", "node_modules");
  if (!fs.existsSync(path.join(dir, "ui", "src"))) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync("git", ["-C", repo, "archive", "-o", path.join(dir, "base.tar"), commit, "ui", "crates/office-core/tests/fixtures/opencode"]);
    execFileSync("tar", ["-xf", "base.tar"], { cwd: dir });
  }
  if (!fs.existsSync(link)) fs.symlinkSync(deps, link, "junction");
  // left there, clearing target/ could go through it and delete the dependencies. Only the link goes, whatever happens next
  const unlink = () => { if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link); };
  process.once("exit", unlink);
  const { createServer } = await import(pathToFileURL(path.join(deps, "vite", "dist", "node", "index.js")).href);
  const root = path.join(dir, "ui"), port = PORT + 1;
  const server = await createServer({
    root, configFile: path.join(root, "vite.config.ts"), cacheDir: path.join(dir, "vite-cache"), logLevel: "error", server: { port, strictPort: true, fs: { allow: [dir, deps] } },
  });
  const close = async () => { try { await server.close(); } finally { unlink(); } };
  try { await server.listen(); } catch (error) { await close(); throw error; }
  return { url: `http://localhost:${port}`, close };
}

Object.assign(cases, {
  async "espera.list"(browser) {
    // AC6 to AC8: a row per session of all the projects, with nothing of what they ask; a click opens that request, and the
    // answer goes to its session. The app opens nothing by itself, neither when they come nor once they are answered
    const { context, page, errors } = await waitPage(browser);
    try {
      let s = await waitsNow(page);
      expect(s.world === HOME && !s.open && s.text === null, `al llegar las esperas: ${JSON.stringify(s)}`);
      expect(s.button.aria === "Te esperan 3" && s.button.blink === "true", JSON.stringify(s.button));
      await page.click("[data-fid='voxel-waits']");
      s = await waitsNow(page);
      expect(s.open && s.rows.join() === [W1, W2, W3].join() && s.focus === `voxel-wait:${W1}` && s.world === HOME, `abierta: ${JSON.stringify(s)}`);
      expect(s.meta.join("|") === "pregunta · Claude · 12 m|pide permiso · Claude · 7 m|pregunta · Antigravity · 4 m", s.meta.join("|"));
      expect(s.foot === "Codex no avisa si espera.", `pie: ${s.foot}`);
      const bar = await page.evaluate(() => [...document.querySelectorAll(".voxel-sessions, .voxel-sessions *")].flatMap((e) => [e.textContent, e.title, e.getAttribute("aria-label")]).join("\n"));
      for (const bad of ["SECRET", "¿Qué versión", "¿Sumo", "La corta", "npm run", "C:/", "task:", "proj:", "fx-"]) expect(!bar.includes(bad), `la barra muestra «${bad}»`);
      // the second one of a task with two that are answered here
      await page.click(`[data-fid='voxel-wait:${W2}']`);
      s = await waitsNow(page);
      expect(s.world === LLMS && s.text === ASKS_OF[W2] && s.marked === W2 && s.focus === "pedido" && s.notice === null, `el segundo: ${JSON.stringify(s)}`);
      await page.clock.runFor(3000);
      await page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ }).click();
      await page.clock.runFor(500);
      s = await waitsNow(page);
      expect((await answered(page)).join() === `control_decide:${W2}`, `mandó ${await answered(page)}`);
      expect(s.world === LLMS && s.rows.join() === [W1, W3].join(), `contestado: ${JSON.stringify(s)}`);
      await page.keyboard.press("Escape");
      await page.click(`[data-fid='voxel-waits']`);
      await page.clock.runFor(2000);
      await page.locator(".voxel-dialog--wait label", { hasText: "La corta" }).click();
      await page.locator(".voxel-dialog--wait button", { hasText: "Enviar respuesta" }).click();
      await patch(page, { [W1]: QUIET });
      await page.clock.runFor(500);
      s = await waitsNow(page);
      expect((await answered(page)).at(-1) === `control_answer:${W1}`, `mandó ${await answered(page)}`);
      expect(s.world === LLMS && s.rows.join() === W3 && s.text === null && s.button.aria === "Te espera 1", `sin más en la tarea: ${JSON.stringify(s)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "espera.keys"(browser) {
    // AC9: around the list; one press, one request, also held down; and not from a field, a layer nor a dialog
    const { context, page, errors } = await waitPage(browser);
    const eaten = (p) => p.evaluate(() => { window.__eaten = 0; addEventListener("keydown", (e) => { if (e.key === "ArrowDown" && e.defaultPrevented) window.__eaten++; }); });
    try {
      await eaten(page);
      await page.focus("#scene");
      const seen = [];
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press("Control+ArrowDown");
        const s = await waitsNow(page);
        const id = Object.keys(ASKS_OF).find((x) => ASKS_OF[x] === s.text);
        expect(s.focus === "pedido" && s.marked === id && !s.open && s.world === (id === W3 ? GUION : LLMS), `${i + 1}: ${JSON.stringify(s)}`);
        seen.push(id);
        await page.clock.runFor(700);
      }
      expect(seen.join() === [W1, W2, W3, W1].join(), `recorrió ${seen}`);
      expect((await page.evaluate(() => window.__eaten)) === 4, "no frenó la tecla al actuar");
      await page.keyboard.down("Control");
      for (let i = 0; i < 6; i++) await page.keyboard.down("ArrowDown");
      await page.keyboard.up("ArrowDown");
      await page.keyboard.up("Control");
      expect((await waitsNow(page)).marked === W2, `sostenida llegó a ${(await waitsNow(page)).marked}`);
      const still = async (when) => {
        await page.evaluate(() => { window.__eaten = 0; });
        await page.keyboard.press("Control+ArrowDown");
        await page.clock.runFor(100);
        const s = await waitsNow(page);
        expect(s.marked === W2 && (await page.evaluate(() => window.__eaten)) === 0, `${when}: actuó, ${JSON.stringify(s)}`);
      };
      for (const tag of ["input", "textarea", "select"]) {
        await page.evaluate((t) => { const i = Object.assign(document.createElement(t), { id: "qa-field" }); document.body.append(i); i.focus(); }, tag);
        await still(`en un <${tag}>`);
        await page.evaluate(() => document.getElementById("qa-field").remove());
      }
      await page.evaluate(() => { const i = Object.assign(document.createElement("div"), { id: "qa-field", contentEditable: "true" }); document.body.append(i); i.focus(); });
      await still("en un contenteditable");
      await page.evaluate(() => document.getElementById("qa-field").remove());
      await page.evaluate(() => { const d = Object.assign(document.createElement("dialog"), { id: "qa-dialog" }); d.setAttribute("open", ""); document.body.append(d); });
      await still("con un dialog[open]");
      await page.evaluate(() => document.getElementById("qa-dialog").remove());
      await page.click("[data-fid='voxel-options']");
      await still("con Opciones");
      await page.click("[data-fid='layer:back']");
      await page.keyboard.press("Control+ArrowDown");
      expect((await waitsNow(page)).marked === W3, "cerrada la capa, no siguió");
      // back by «Tareas» to a task that does not wait: the one gone to before no longer counts, and the oldest is next
      await page.keyboard.press("Control+ArrowDown");
      expect((await waitsNow(page)).marked === W1, "no volvió al primero");
      if (await page.evaluate(() => document.querySelector("#voxel-tasks").hidden)) await page.click("[data-fid='voxel-tasks']");
      await page.click(`[data-fid='voxel-task:${HOME}']`);
      expect((await waitsNow(page)).world === HOME && (await waitsNow(page)).text === null, "no volvió a la tarea sin esperas");
      await page.keyboard.press("Control+ArrowDown");
      expect((await waitsNow(page)).marked === W1, `desde una tarea sin esperas fue a ${(await waitsNow(page)).marked}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    // nobody waits: nothing, and the key is not taken
    const none = await open(browser, { at: 1000, query: "&qa-ambient=0&proyecto=lista" });
    try {
      await eaten(none.page);
      await none.page.focus("#scene");
      await none.page.keyboard.press("Control+ArrowDown");
      await none.page.clock.runFor(300);
      const s = await waitsNow(none.page);
      expect(s.world === HOME && s.button === null && !s.open && (await none.page.evaluate(() => window.__eaten)) === 0, `sin esperas: ${JSON.stringify(s)}`);
    } finally { await none.context.close(); }
  },
  async "espera.loop"(browser) {
    // the second one is only read here, and its task shows the first instead: the next is the third, not the two in circles
    const { context, page, errors } = await waitPage(browser);
    try {
      await onlyRead(page);
      await page.focus("#scene");
      const seen = [];
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Control+ArrowDown");
        const s = await waitsNow(page);
        seen.push(`${s.marked.slice(-1)}${s.notice ? "*" : ""}`);
        await page.clock.runFor(700);
      }
      expect(seen.join() === "1,1*,3,1,1*,3", `recorrió ${seen}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "espera.option"(browser) {
    // the focus is in an option of a question, chosen: Ctrl+down leaves it, with one wait or with several, and the Enter after
    // it sends nothing. The key does not change what was chosen. Also from a field to write in, which no request has today:
    // the case adds it to the form
    for (const multi of [false, true]) for (const way of ["mouse", "teclado", "campo de texto"]) for (const single of [false, true]) {
      const when = `${multi ? "casilla" : "radio"}, ${way}, ${single ? "una espera" : "varias"}`;
      const { context, page, errors } = await waitPage(browser);
      try {
        if (single) {
          await page.evaluate(() => window.__aoHolds([]));
          await patch(page, { [W3]: QUIET });
        }
        if (multi) await page.evaluate((id) => {
          const { waitDetail } = window.__aoSessions().find((s) => s.id === id);
          window.__aoAsks([{ sessionId: id, toolUseId: "ask-espera", questions: waitDetail.questions.map((q) => ({ ...q, multiSelect: true })), deadline: Date.now() + 600_000, sending: false }]);
        }, W1);
        await page.focus("#scene");
        await page.keyboard.press("Control+ArrowDown");
        await page.clock.runFor(2000);
        if (way !== "teclado") await page.locator(".voxel-dialog--wait label", { hasText: "La corta" }).click();
        else {
          await page.keyboard.press("Tab");
          await page.keyboard.press("Space");
        }
        const chosen = multi ? "checkbox:true,checkbox:false" : "radio:true,radio:false";
        if (way === "campo de texto") await page.evaluate(() => {
          const field = Object.assign(document.createElement("input"), { type: "text", id: "qa-text" });
          document.querySelector(".voxel-dialog--wait form fieldset").append(field);
          field.focus();
        });
        const options = () => page.evaluate(() => [...document.querySelectorAll(".voxel-dialog--wait input:not(#qa-text)")].map((i) => `${i.type}:${i.checked}`).join());
        const ready = await page.evaluate(() => document.activeElement.matches(".voxel-dialog--wait input") && !document.querySelector("[data-fid^='send:']").disabled);
        expect(ready && (await options()) === chosen, `${when}: ${await options()}, el caso no prueba nada`);
        await page.keyboard.press("Control+ArrowRight");
        expect((await waitsNow(page)).marked === W1 && await page.evaluate(() => document.activeElement.matches(".voxel-dialog--wait input")), `${when}: Ctrl+→ actuó`);
        await page.keyboard.press("Control+ArrowDown");
        const s = await waitsNow(page);
        const sends = async (key) => {
          await page.keyboard.press(key);
          await page.clock.runFor(50);
          expect((await answered(page)).length === 0, `${when}: ${key} mandó ${await answered(page)}`);
        };
        for (const key of ["Enter", "Space"]) await sends(key);
        await page.clock.runFor(2000);
        for (const key of ["Enter", "Space"]) await sends(key);
        expect(s.focus === "pedido" && s.marked === (single ? W1 : W2), `${when}: ${JSON.stringify(s)}`);
        if (!single) for (let i = 0; i < 2; i++) await page.keyboard.press("Control+ArrowDown");
        expect((await options()) === chosen, `${when}: la tecla cambió lo elegido, ${await options()}`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "espera.held"(browser) {
    // the arrow goes down before Ctrl, so that every Ctrl+down is a repeat: it goes to no other, but it leaves the control
    const { context, page, errors } = await waitPage(browser);
    try {
      for (const [id, control] of [[W1, "input:checked"], [W2, "[data-fid^='perm-approve']"]]) {
        await WAYS.tecla(page, id);
        await page.clock.runFor(2000);
        if (id === W1) await page.locator(".voxel-dialog--wait label", { hasText: "La corta" }).click();
        await page.focus(`.voxel-dialog--wait ${control}`);
        await page.keyboard.down("ArrowDown");
        await page.keyboard.down("Control");
        for (let i = 0; i < 3; i++) await page.keyboard.down("ArrowDown");
        await page.keyboard.up("ArrowDown");
        await page.keyboard.up("Control");
        const s = await waitsNow(page);
        await page.keyboard.press("Enter");
        await page.clock.runFor(50);
        expect((await answered(page)).length === 0, `${id}: Enter mandó ${await answered(page)}`);
        expect(s.marked === id && s.focus === "pedido", `${id}: ${JSON.stringify(s)}`);
      }
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "espera.enter"(browser) {
    // Ctrl+down and then Enter or Space never answers: at once, again and again, held down, and with the guard over
    const { context, page, errors } = await waitPage(browser);
    const none = async (when) => {
      await page.clock.runFor(50);
      expect((await answered(page)).length === 0, `${when}: contestó ${await answered(page)}`);
    };
    const hammer = async (when) => {
      for (const key of ["Enter", "Space"]) {
        await page.keyboard.press(key);
        for (let i = 0; i < 4; i++) await page.keyboard.down(key);
        await page.keyboard.up(key);
        await none(`${when}, ${key}`);
      }
    };
    try {
      // the question already has its answer chosen: Enter in one of its controls would send it
      await page.focus("#scene");
      await page.keyboard.press("Control+ArrowDown");
      await page.clock.runFor(2000);
      await page.locator(".voxel-dialog--wait label", { hasText: "La corta" }).click();
      expect(await page.evaluate(() => document.querySelector(".voxel-dialog--wait [data-fid^='send:']").disabled === false), "la respuesta no quedó lista: el caso no prueba nada");
      const lost = [];
      for (const [when, wait] of [["enseguida", 0], ["pasado el protector", 2000]]) {
        for (let i = 0; i < 3; i++) {
          await page.keyboard.press("Control+ArrowDown");
          await page.clock.runFor(wait);
          const s = await waitsNow(page);
          await hammer(`${when}, ${s.marked}`);
          if (s.focus !== "pedido") lost.push(`${s.marked}: ${s.focus}`);
        }
      }
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press("Control+ArrowDown");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Space");
      }
      await none("ráfaga");
      // Enter with Ctrl still down, and drawn again under the key
      await page.keyboard.down("Control");
      for (let i = 0; i < 6; i++) { await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter"); }
      await page.keyboard.up("Control");
      await none("sin soltar Ctrl");
      expect(!lost.length, `el foco quedó en ${lost}`);
      for (const id of [W1, W2]) {
        await WAYS.tecla(page, id);
        await page.clock.runFor(2000);
        await patch(page, { [id]: { lastActivityAt: T0 + 1 } });
        await page.evaluate(() => window.__aoHold("fx-flechas", `perm-${Math.random()}`, "npm test"));
        await hammer(`redibujado, ${id}`);
      }
      // the same keys on a button do answer
      await WAYS.tecla(page, W1);
      await page.clock.runFor(2000);
      await page.focus(".voxel-dialog--wait [data-fid^='send:']");
      await page.keyboard.press("Enter");
      await page.clock.runFor(50);
      expect((await answered(page)).join() === `control_answer:${W1}`, `en el botón: ${await answered(page)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "espera.ways"(browser) {
    // the notice, the list and the key are one way: the same request, focus and guard, and the line of «otro pedido». Only
    // the notice loads first
    for (const [way, go] of Object.entries(WAYS)) {
      const { context, page, errors } = await waitPage(browser);
      try {
        const approve = page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ });
        const loads = await loadsOf(page);
        await go(page, W2);
        await waitsUntil(page, (s) => s.world === LLMS && s.text === ASKS_OF[W2] && s.marked === W2 && s.focus === "pedido", way);
        expect((await loadsOf(page)) - loads === (way === "aviso" ? 1 : 0), `${way}: cargó ${(await loadsOf(page)) - loads} veces`);
        await approve.click();
        await page.clock.runFor(50);
        expect((await answered(page)).length === 0, `${way}: un clic en viaje contestó`);
        await page.clock.runFor(1500);
        await approve.click();
        await page.clock.runFor(50);
        expect((await answered(page)).join() === `control_decide:${W2}`, `${way}: leído, mandó «${await answered(page)}»`);
        await onlyRead(page);
        await page.clock.runFor(16_000); // the one just answered says «Enviando…» for a while
        // the key counts from the last one gone to
        if (way === "tecla") { await page.focus("#scene"); await page.keyboard.press("Control+ArrowDown"); } else await go(page, W2);
        const line = `Este es otro pedido de la misma tarea. ${way === "aviso" ? "El del aviso" : "El que buscabas"} se contesta en Claude.`;
        await waitsUntil(page, (s) => s.notice === line && s.text === ASKS_OF[W1] && s.marked === W1, `${way}, otro pedido`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "espera.still"(browser) {
    // AC12: new data never changes the task nor opens the list, and the focus and the scroll stay where they were
    const { context, page, errors } = await waitPage(browser, { size: [900, 600] });
    const more = (n) => page.evaluate(([list, over]) => {
      const from = window.__aoSessions().find((s) => s.id === "fx-gemela");
      window.__aoDelta({ sessionsUpserted: list.map((k) => ({ ...from, ...over, id: `fx-nueva-${k}`, placeId: `fx-nueva-${k}`, displayName: `Nueva ${k}`, agents: [] })), sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
    }, [n, asksNow]);
    try {
      await more([1, 2, 3]);
      let s = await waitsNow(page);
      expect(!s.open && s.world === HOME && s.button.aria === "Te esperan 6", `llegan tres más: ${JSON.stringify(s)}`);
      await page.click("[data-fid='voxel-waits']");
      await page.focus(`[data-fid='voxel-wait:${W3}']`);
      await page.evaluate(() => { document.querySelector("#voxel-waits").scrollTop = 60; });
      expect((await waitsNow(page)).scroll === 60, "la lista no se desplaza: el caso no prueba nada");
      const same = async (when, rows) => {
        s = await waitsNow(page);
        expect(s.open && s.world === HOME && s.focus === `voxel-wait:${W3}` && s.scroll === 60 && s.rows.length === rows, `${when}: ${JSON.stringify(s)}`);
      };
      await more([4]);
      await same("llega otra", 7);
      const before = s.meta.join();
      await page.clock.fastForward(60_000 - 1);
      await page.clock.runFor(1000);
      expect((await waitsNow(page)).meta.join() !== before, "el minuto no cambió nada: el caso no prueba nada");
      s = await waitsNow(page);
      await same("pasa un minuto", s.rows.length);
      await page.evaluate(() => window.__aoHolds([]));
      await same("se resuelve otra", s.rows.length - 1);
      // the wheel left the one with the focus out of sight: the list does not go back to it
      await page.focus(`[data-fid='voxel-wait:${W1}']`);
      const far = await page.evaluate(() => {
        const list = document.querySelector("#voxel-waits");
        list.scrollTop = 9999;
        return [list.scrollTop, document.activeElement.getBoundingClientRect().bottom < list.getBoundingClientRect().top];
      });
      expect(far[1], "la fila con foco sigue a la vista: el caso no prueba nada");
      await patch(page, { [W3]: { wait: { reason: "question", since: T0 - 3 * 60_000 } } });
      s = await waitsNow(page);
      expect(s.scroll === far[0] && s.focus === `voxel-wait:${W1}`, `con el foco fuera de la vista: ${JSON.stringify(s)}, estaba en ${far[0]}`);
      await page.focus(`[data-fid='voxel-wait:${W3}']`);
      // the row with the focus goes away: to the bar
      await patch(page, { [W3]: QUIET });
      s = await waitsNow(page);
      expect(s.open && s.focus === "voxel-waits" && s.world === HOME, `se fue la del foco: ${JSON.stringify(s)}`);
      await page.keyboard.press("Escape");
      expect(!(await waitsNow(page)).open, "Escape no la cerró");
      await more([5]);
      s = await waitsNow(page);
      expect(!s.open && s.focus === "voxel-waits" && s.world === HOME, `cerrada, llega otra: ${JSON.stringify(s)}`);
      // all of them are solved with the list open and the focus in it; the next wait does not open it again
      await page.keyboard.press("Enter");
      s = await waitsNow(page);
      expect(s.open && s.focus.startsWith("voxel-wait:"), `abierta: ${JSON.stringify(s)}`);
      await patch(page, Object.fromEntries(s.rows.map((id) => [id, QUIET])));
      s = await waitsNow(page);
      expect(s.button === null && !s.open && /^voxel-(tasks|task:|pause)/.test(s.focus), `sin esperas: ${JSON.stringify(s)}`);
      await more([6]);
      s = await waitsNow(page);
      expect(s.button.aria === "Te espera 1" && !s.open && s.world === HOME, `otra después: ${JSON.stringify(s)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "espera.mark"(browser) {
    // the row marked is the one of the dialog at once, also when the data change which one it shows; and with a single
    // session, which had no bar, the button is there
    const { context, page, errors } = await waitPage(browser);
    try {
      await page.click("[data-fid='voxel-waits']");
      await page.click(`[data-fid='voxel-wait:${W1}']`);
      await patch(page, { [W1]: QUIET });
      let s = await waitsNow(page);
      expect(s.text === ASKS_OF[W2] && s.marked === W2 && s.button.blink === "true", `resuelto el primero: ${JSON.stringify(s)}`);
      await patch(page, { [W3]: QUIET });
      s = await waitsNow(page);
      expect(s.rows.join() === W2 && s.button.blink === "false", `queda el que se ve: ${JSON.stringify(s)}`);
      // it is solved outside with the focus in its dialog: to the scene. With the focus somewhere else, it stays there
      const held = "npm run release -- --dir C:/demo/llms";
      const solved = async (from) => {
        await page.focus(from);
        await page.evaluate(() => window.__aoHolds([]));
        const { text, focus } = await waitsNow(page);
        expect(text === null, "sigue el diálogo");
        await page.evaluate(([id, command]) => window.__aoHold(id, "perm-espera", command), [W2, held]);
        return [focus, await page.evaluate(() => document.activeElement.id)];
      };
      expect((await solved(".voxel-dialog--wait"))[1] === "scene", "el foco del pedido resuelto no fue a la escena");
      expect((await solved("[data-fid='voxel-options']"))[0] === "voxel-options", "el foco que no estaba en el pedido se movió");
      await page.evaluate((only) => window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: window.__aoSessions().map((x) => x.id).filter((id) => id !== only), agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] }), W2);
      const bar = () => page.evaluate(() => [...document.querySelectorAll(".voxel-toolbar button")].map((b) => b.dataset.fid).join());
      expect((await bar()) === "voxel-waits", `una sola sesión: ${await bar()}`);
      await page.focus("[data-fid='voxel-waits']");
      await page.evaluate(() => window.__aoHolds([]));
      s = await waitsNow(page);
      expect((await bar()) === "" && s.focus === "voxel-consumo", `resuelta la única: ${await bar()}, foco ${s.focus}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "espera.same"(browser) {
    // an answer sent stops counting after a while, and nothing tells the page. A redraw of the bar alone (the quota, the
    // resources, the minute) says the same as the dialog, and the key goes on from what is seen
    const { context, page, errors } = await waitPage(browser, { query: "&limites=ok" });
    try {
      // by its task and not by the key, which would go on from the last one it went to
      if (await page.evaluate(() => document.querySelector("#voxel-tasks").hidden)) await page.click("[data-fid='voxel-tasks']");
      await page.click(`[data-fid='voxel-task:${LLMS}']`);
      // the script redraws all of it at 20.3 s and 30.1 s: sent at 15 s, the answer stops counting between the two
      const since = async () => (await page.evaluate(() => Date.now())) - T0 - 1000;
      const go = async (to) => { expect((await since()) < to, `ya pasaron ${await since()} ms`); await page.clock.runFor(to - (await since())); };
      await go(15_000);
      await page.locator(".voxel-dialog--wait label", { hasText: "La corta" }).click();
      await page.locator(".voxel-dialog--wait button", { hasText: "Enviar respuesta" }).click();
      await go(27_000);
      expect((await answered(page)).join() === `control_answer:${W1}` && (await waitsNow(page)).text === ASKS_OF[W1], "el diálogo ya no está en el contestado: el caso no prueba nada");
      const quota = () => page.evaluate(() => {
        const now = Date.now();
        window.__aoQuota({
          revision: now, snapshot: { status: "estimated", start: now, resetsAt: now + 3_600_000, usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 0 }, countedTenths: 10, estimatedPercent: 1, calibrationSamples: 1 },
          rankings: { sessions: [], agents: [], moreSessions: 0, moreAgents: 0 }, threshold: 90, costs: null,
        });
      });
      const agree = async (when) => {
        const s = await waitsNow(page);
        expect(ASKS_OF[s.marked] === s.text, `${when}: la lista marca ${s.marked} y el diálogo dice «${s.text}»`);
        return s;
      };
      await quota();
      const last = await agree("al redibujar la barra");
      await page.focus("#scene");
      await page.keyboard.press("Control+ArrowDown");
      const next = await agree("la tecla");
      expect(last.marked === W1 && next.marked === W2, `desde ${last.marked} fue a ${next.marked}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    // «Ver detalle» draws the dialog again, by then with another request
    const detail = await waitPage(browser);
    try {
      const { page } = detail;
      await WAYS.tecla(page, W2);
      await patch(page, { [W2]: { ...asksNow, wait: { reason: "permission", since: T0 - 7 * 60_000 } } });
      const go = async (to) => page.clock.runFor(to - (await page.evaluate(() => Date.now())) + T0 + 1000);
      await go(15_000);
      await page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ }).click();
      await go(27_000);
      expect((await waitsNow(page)).marked === W2, "el diálogo ya no está en el contestado: el caso no prueba nada");
      await page.click(".voxel-dialog--wait [data-fid^='detail:']");
      const s = await waitsNow(page);
      expect(s.text === ASKS_OF[W1] && s.marked === W1, `«Ver detalle»: ${JSON.stringify(s)}`);
      expect(!detail.errors.length, detail.errors.join("; "));
    } finally { await detail.context.close(); }
  },
  async "espera.layout"(browser) {
    // AC10: the three buttons fit, «Esperan» is read whole, and the open list is over nothing, beside a dialog
    const notes = [];
    for (const size of [[900, 600], [1280, 800], [1670, 940]]) {
      for (const query of ["", "&sessions=8&limites=ok"]) {
        const { context, page, errors } = await waitPage(browser, { size, query });
        try {
          await page.click("[data-fid='voxel-waits']");
          await page.click(`[data-fid='voxel-wait:${W2}']`);
          for (const history of [false, true]) {
            if (history) await page.click("#voxel-history-toggle");
            await page.clock.runFor(3000);
            const where = `${size.join("x")}${query && " llena"}${history ? " con Historial" : ""}`;
            const o = await page.evaluate(() => {
              const bar = document.querySelector(".voxel-toolbar"), word = document.querySelector(".voxel-slot--waits .voxel-slot__title");
              const range = document.createRange();
              range.selectNodeContents(word);
              const rects = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length > 0).map((e) => {
                const r = e.getBoundingClientRect();
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, id: e.dataset.fid ?? e.id ?? e.className };
              });
              const one = (sel) => rects(sel)[0];
              return {
                buttons: bar.children.length, over: bar.scrollWidth - bar.clientWidth, word: [range.getBoundingClientRect().width, word.clientWidth],
                mine: [one("#voxel-waits"), one(".voxel-toolbar")], dialog: one(".voxel-dialog--wait"),
                rest: rects(".voxel-dialog--wait, button.voxel-edge, .voxel-corner, .voxel-tools, .voxel-history"), size: [innerWidth, innerHeight],
              };
            });
            expect(o.buttons === 3 && o.over <= 0, `${where}: ${o.buttons} botones, la barra se pasa ${o.over} px`);
            expect(o.word[0] <= o.word[1], `${where}: «Esperan» mide ${o.word[0]} y tiene ${o.word[1]}`);
            expect(o.dialog && o.mine[0], `${where}: falta el diálogo o la lista`);
            for (const m of o.mine) {
              expect(m.left >= 0 && m.top >= 0 && m.right <= o.size[0] && m.bottom <= o.size[1], `${where}: ${m.id} sale de la ventana`);
              const hit = o.rest.filter((r) => overlaps(m, r)).map((r) => r.id);
              expect(!hit.length, `${where}: ${m.id} pisa ${hit}`);
            }
            notes.push(`${where}: ${o.rest.length} partes`);
          }
          expect(!errors.length, errors.join("; "));
        } finally { await context.close(); }
      }
    }
    return `0 superposiciones; ${notes.join(", ")}`;
  },
  async "espera.base"(browser) {
    // AC11: without waits, the arrows, the bar, the lists and the corner are the ones of before, pixel by pixel
    if (!process.env.TEST_EDGES_BASE) throw new Skip("no se comparó, falta TEST_EDGES_BASE");
    const old = await serveCommit(process.env.TEST_EDGES_BASE);
    const PARTS = [".voxel-corner", ".voxel-tools", ".voxel-toolbar", "#voxel-tasks", "#voxel-paused", ".voxel-edges--left", ".voxel-edges--right"];
    let count = 0;
    try {
      for (const size of [[900, 600], [1280, 800], [1670, 940]]) for (const query of ["&qa-ambient=0&proyecto=lista", "&qa-ambient=0"]) {
        const pages = [];
        try {
          for (const from of [old.url, base]) pages.push(await open(browser, { at: 1000, size, query, from }));
          for (const step of [null, "voxel-pause", "voxel-tasks", "voxel-history-toggle"]) {
            const shots = [];
            for (const { page } of pages) {
              if (step) await page.evaluate((f) => document.querySelector(`[data-fid='${f}']`)?.click(), step);
              await page.clock.runFor(1000);
              shots.push(await page.evaluate((all) => all.map((sel) => {
                const e = document.querySelector(sel);
                if (!e || e.getClientRects().length === 0) return null;
                const r = e.getBoundingClientRect();
                return { x: r.left, y: r.top, width: r.width, height: r.height };
              }), PARTS));
            }
            const where = `${size.join("x")} ${query} ${step ?? "al abrir"}`;
            expect(JSON.stringify(shots[0]) === JSON.stringify(shots[1]), `${where}: ${JSON.stringify(shots)}`);
            // the scene behind is not of this comparison
            for (const { page } of pages) await page.addStyleTag({ content: "#scene, #overlay { visibility: hidden !important; }" });
            for (const [i, clip] of shots[0].entries()) {
              if (!clip || !clip.width || !clip.height) continue;
              const [a, b] = [await pages[0].page.screenshot({ clip, animations: "disabled" }), await pages[1].page.screenshot({ clip, animations: "disabled" })];
              const differ = a.equals(b) ? 0 : await pages[1].page.evaluate(async (both) => {
                const [x, y] = await Promise.all(both.map(async (data) => {
                  const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
                  const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
                  c.drawImage(img, 0, 0);
                  return c.getImageData(0, 0, img.width, img.height).data;
                }));
                let n = 0;
                for (let k = 0; k < x.length; k += 4) if (x[k] !== y[k] || x[k + 1] !== y[k + 1] || x[k + 2] !== y[k + 2]) n++;
                return n;
              }, [a.toString("base64"), b.toString("base64")]);
              expect(differ === 0, `${where}: ${PARTS[i]} cambió ${differ} px`);
              count++;
            }
          }
        } finally { for (const { context } of pages) await context.close(); }
      }
    } finally { await old.close(); }
    expect(count > 0, "no comparó ningún recorte");
    return `${count} recortes iguales`;
  },
});

let failed = 0;
try {
  await ensureVite();
  const only = process.argv[2];
  for (const [name, run] of Object.entries(cases)) {
    if (only && !only.split(",").includes(name)) continue;
    // one browser per case: a long run of WebGL contexts can crash the renderer of the shared one
    for (let attempt = 1; ; attempt++) {
      const browser = await playwright.chromium.launch(process.env.TEST_EDGES_GPU === "1" ? { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] } : undefined); // much faster
      try {
        const frames = watchFrames(browser);
        const note = await run(browser);
        expect(!frames.length, frames.join("; "));
        console.log(`CHECK ${name} ok${note ? ` (${note})` : ""}`);
      } catch (error) {
        if (error instanceof Skip) { console.log(`SKIP ${name}: ${error.message}`); break; }
        if (attempt < 3 && /Target crashed|ERR_ABORTED/.test(String(error?.message ?? error))) { await browser.close().catch(() => {}); continue; }
        failed++;
        console.log(`FAIL ${name}: ${error instanceof Check ? error.message : error?.stack ?? error}`);
      } finally {
        await browser.close().catch(() => {});
      }
      break;
    }
  }
} catch (e) {
  process.stderr.write(`${e?.stack ?? e}\n`);
  failed++;
} finally {
  stopVite();
}
process.exit(failed ? 1 : 0);
