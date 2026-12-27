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
// n7.qa-hidden, n7.qa-notify, n7.qa-dblclick. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
// `n7.sheets` writes the PNG sheets to target/qa-n7a/ (or TEST_EDGES_OUT). Port: TEST_EDGES_PORT (default 5173), GPU: TEST_EDGES_GPU=1; it
// reuses a vite that answers there or starts one and stops it on exit. Playwright comes from ui/ or from NODE_PATH.
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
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
const expect = (cond, why) => { if (!cond) throw new Check(why); };

async function open(browser, { query = "&qa-ambient=0", at = AT, finishScript = false, size = [1280, 800], reducedMotion = "no-preference", pose = "overview" } = {}) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR", reducedMotion,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.goto(`${base}/?fixture=islas&pose=${pose}${query}`);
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
        active: document.querySelectorAll(".voxel-slot:not(.voxel-slot--pause)").length,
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
      // the arrow alone turns, Shift+arrow pans: neither changes the session
      const here = await sessionId(page);
      const a0 = (await stats(page)).camera;
      await page.keyboard.press("ArrowRight");
      await page.clock.runFor(300);
      const a1 = (await stats(page)).camera;
      expect((await sessionId(page)) === here && Math.abs(a1.azimuth - a0.azimuth) > 0.5, `→ solo debía girar (${a0.azimuth} -> ${a1.azimuth}, sesión ${await sessionId(page)})`);
      await page.keyboard.press("Shift+ArrowRight");
      await page.clock.runFor(600);
      const a2 = (await stats(page)).camera;
      const moved = Math.hypot(a2.target[0] - a1.target[0], a2.target[1] - a1.target[1], a2.target[2] - a1.target[2]);
      expect((await sessionId(page)) === here && moved > 1e-3, `Shift+→ debía panear (target movió ${moved})`);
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
      await drag(page, start, [-70, 0]);
      const c1 = (await stats(page)).camera;
      expect((await sessionId(page)) === here, "el arrastre izquierdo viajó");
      expect(Math.abs(c1.azimuth - c0.azimuth) > 0.5, `el arrastre izquierdo no giró (${c0.azimuth} -> ${c1.azimuth})`);
      await drag(page, [b.left - 10, b.cy], [-70, 0], { button: "right" });
      const c2 = (await stats(page)).camera;
      const moved = Math.hypot(c2.target[0] - c1.target[0], c2.target[1] - c1.target[1], c2.target[2] - c1.target[2]);
      expect((await sessionId(page)) === here, "el arrastre derecho viajó");
      expect(moved > 1e-3, `el arrastre derecho no panó (${moved})`);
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
      await page.clock.runFor(15000);
      const f0 = (await stats(page)).frames;
      await page.clock.runFor(30000);
      const d = (await stats(page)).frames - f0;
      expect(d >= 359 && d <= 361, `frames +${d} en 30 s con el ambiente a 12 (esperado 360 ± 1)`);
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
      await drag(page, [640, 400], [-60, 0]);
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
    await run("inercia de giro", async (p) => { await down(p, "left"); await p.mouse.up(); });
    await run("inercia de paneo", async (p) => { await down(p, "right"); await p.mouse.up({ button: "right" }); });
    await run("Shift+flecha, rueda y arrastres durante el viaje", null, async (p) => {
      await p.keyboard.press("Shift+ArrowRight");
      await p.keyboard.press("ArrowUp");
      await p.keyboard.press("Home");
      await p.mouse.move(640, 400);
      await p.mouse.wheel(0, 600);
      await drag(p, [640, 400], [-120, 30]);
      await drag(p, [640, 400], [-120, 30], { button: "right" });
    });
    await run("paneo sostenido al viajar, suelta durante", (p) => down(p, "right"), async (p) => { await p.mouse.move(300, 300); await p.mouse.up({ button: "right" }); },
      async (p) => { await p.mouse.move(900, 600, { steps: 5 }); });
    await run("paneo sostenido, suelta al llegar", (p) => down(p, "right"), async (p) => { await p.mouse.move(300, 300); },
      async (p) => { await p.mouse.up({ button: "right" }); await p.mouse.move(900, 600, { steps: 5 }); });
    await run("giro sostenido, suelta al llegar", (p) => down(p, "left"), async (p) => { await p.mouse.move(300, 300); },
      async (p) => { await p.mouse.up(); await p.mouse.move(900, 600, { steps: 5 }); });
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
