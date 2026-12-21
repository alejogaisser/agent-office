#!/usr/bin/env node
// N7 (tramo A): the session arrows at the edges of the window (AC3, AC5, AC6, AC7, AC8) on `vite dev` with a fake
// clock, `?fixture=islas&sessions=6`, 1280x800. The extra sessions come from ui/src/dev/fixture.ts (`&sessions=N`).
// Local, like test:card: it is not part of the CI.
//
//   node scripts/test-edges.mjs [case,case]        (or `npm run test:edges [case,case]` from ui/)
//
// Cases: n7.render, n7.privacy, n7.click, n7.right-click, n7.blink, n7.focus-kept, n7.more, n7.keys, n7.keys-blocked,
// n7.drag, n7.layout, n7.rest, n7.ambient, n7.sheets. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
// `n7.sheets` writes the PNG sheets to target/qa-n7a/ (or TEST_EDGES_OUT). Port: TEST_EDGES_PORT (default 5173); it
// reuses a vite that answers there or starts one and stops it on exit. Playwright comes from ui/ or from NODE_PATH.
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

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
      await page.clock.runFor(300);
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

let failed = 0;
try {
  await ensureVite();
  const only = process.argv[2];
  for (const [name, run] of Object.entries(cases)) {
    if (only && !only.split(",").includes(name)) continue;
    // one browser per case: a long run of WebGL contexts can crash the renderer of the shared one
    for (let attempt = 1; ; attempt++) {
      const browser = await playwright.chromium.launch();
      try {
        const note = await run(browser);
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
