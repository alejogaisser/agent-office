#!/usr/bin/env node
// F9: the ambient at rest, the rest criterion of F1 (redefined) and the sky theme, on `vite dev` with a fake clock.
// F10: the animation cases, `f10a.*` (camera, switches), `f10b.*` (living world) and `f10.reduced`; later sessions add
// `f10d.*`; F10c adds `f10c.*` (characters).
//
//   node scripts/test-ambient.mjs [case,case]        (or `npm run test:ambient [case,case]` from ui/)
//
// One fresh browser context per case, viewport 640x400, page.clock installed and paused. Each case waits for the
// fixture world (`__ao.world().sessionId`), runs the fixture script to its end and waits for `settled`, then counts
// `__aoScene.stats().frames` over fake time. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
// Vite: reuses one already answering on http://localhost:5173/, or starts one and stops it on exit.
// Playwright is resolved with createRequire from ui/ (never run `playwright install`).
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const PORT = 5173;
const base = `http://localhost:${PORT}`;
const T0 = Date.parse("2026-12-17T12:00:00Z");
// The fixture script ends at 70 s; past it nothing new arrives, and once the chat finished reading the story only the
// camera and the ambient can draw.
const AFTER_SCRIPT = 76000;

let playwright;
try {
  playwright = createRequire(path.join(repo, "ui", "package.json"))("playwright");
} catch {
  try {
    playwright = createRequire(import.meta.url)("playwright");
  } catch {
    process.stderr.write("Playwright no está instalado (no correr `playwright install`)\n");
    process.exit(6);
  }
}

// --- vite (same block as capture-web.mjs) ---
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

/**
 * Opens the islands fixture in a fresh context and returns once the scene settled after the script. With `at` (ms of
 * the fixture script) it stops there instead, without waiting for the scene to settle.
 */
async function open(browser, { query = "", reducedMotion = "no-preference", init, at, fixture = "islas" } = {}) {
  const context = await browser.newContext({
    viewport: { width: 640, height: 400 }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR", reducedMotion,
  });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  page.on("console", (msg) => {
    if (msg.type() === "error" && msg.text().includes("THREE.WebGLProgram")) errors.push(msg.text());
  });
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.goto(`${base}/?fixture=${fixture}${query}`);
  const deadline = Date.now() + 60000;
  for (;;) {
    const ready = await page.evaluate(() => {
      const stats = window.__aoScene?.stats();
      if (stats?.meshError) return { error: stats.meshError };
      return window.__ao?.world?.()?.sessionId && stats?.meshReady ? { ok: true } : null;
    }).catch(() => null);
    if (ready?.error) throw new Check(`malla: ${ready.error}`);
    if (ready?.ok) break;
    if (Date.now() > deadline) throw new Check("la escena no cargó en 60 s");
    await sleep(50);
  }
  if (at !== undefined) {
    await page.clock.fastForward(at);
    return { context, page, errors };
  }
  await page.clock.fastForward(AFTER_SCRIPT);
  await page.clock.runFor(3000);
  // The chat keeps reading the script's story lines after it ends, and each speaker moves the camera: wait for it.
  for (let i = 0; i < 120; i++) {
    const talking = await page.evaluate(() => document.querySelector(".voxel-dialog--live") !== null);
    if (!talking) break;
    await page.clock.runFor(2000);
  }
  await page.clock.runFor(2000);
  await settle(page);
  return { context, page, errors };
}

const stats = (page) => page.evaluate(() => window.__aoScene.stats());

async function settle(page) {
  for (let i = 0; i < 40; i++) {
    const s = await stats(page);
    if (s.settled) return s;
    await page.clock.runFor(500);
  }
  throw new Check("la escena no se asentó");
}

/** Frames drawn over `ms` of fake time. */
async function delta(page, ms) {
  const before = (await stats(page)).frames;
  if (process.env.AMBIENT_DEBUG) {
    for (let t = 0; t < ms; t += 1000) {
      await page.clock.runFor(1000);
      const s = await stats(page);
      console.log(`  t+${t + 1000} frames=${s.frames} live=${s.ambientLive} settled=${s.settled} flying=${s.camera.flying} lod=${JSON.stringify(s.lod)} mode=${s.camera.mode}`);
    }
    return (await stats(page)).frames - before;
  }
  await page.clock.runFor(ms);
  return (await stats(page)).frames - before;
}

/** Position of the brightest pixel in the top band of the canvas, and the band's hash. */
async function topBand(page) {
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: 640, height: 60 }, animations: "disabled" });
  const hash = crypto.createHash("sha256").update(png).digest("hex");
  const brightest = await page.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const { data, width } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    let best = -1, at = 0;
    for (let i = 0; i < data.length; i += 4) {
      const v = data[i] + data[i + 1] + data[i + 2];
      if (v > best) { best = v; at = i / 4; }
    }
    return { x: at % width, y: Math.floor(at / width), value: best };
  }, png.toString("base64"));
  return { hash, brightest };
}

/** Smallest angle between two azimuths, in degrees. */
function turned(a, b) {
  const raw = Math.abs(a - b) % 360;
  return Math.min(raw, 360 - raw);
}

/** Drags the canvas `px` to the right in `steps` moves of 16 ms each and lets go while it still moves. */
async function drag(page, px = 200, steps = 5) {
  await page.mouse.move(320, 200);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(320 + i * px / steps, 200);
    await page.clock.runFor(16);
  }
  await page.mouse.up();
  return steps * 16;
}

/** Center of Main on screen, in pixels of the 640x400 viewport. */
async function mainCenter(page) {
  const [x0, y0, x1, y1] = (await stats(page)).mainScreen;
  return { x: Math.round((x0 + x1) / 2 * 640), y: Math.round((y0 + y1) / 2 * 400) };
}

async function openOptions(page) {
  await page.click('button[aria-label="Opciones"]');
  await page.clock.runFor(500);
  const row = page.locator("#view li.omotion");
  await row.waitFor({ timeout: 10000 });
  return row;
}

async function reload(page) {
  await page.reload();
  const deadline = Date.now() + 60000;
  while (!(await page.evaluate(() => window.__aoScene?.stats().meshReady).catch(() => null))) {
    if (Date.now() > deadline) throw new Check("no recargó");
    await sleep(50);
  }
}

const allOn = () => { try { localStorage.setItem("ao.motion", JSON.stringify({ world: true, agents: true, autoOrbit: true })); } catch { /* ignore */ } };

// --- cases ---
const cases = {
  async "ambient.on"(browser) {
    const { context, page, errors } = await open(browser);
    try {
      const s = await stats(page);
      expect(s.settled, "sin asentar");
      const d = await delta(page, 30000);
      const after = await stats(page);
      expect(d >= 180 && d <= 432, `frames +${d} en 30 s (esperado 180–432)`);
      expect(after.ambientLive === true, `ambientLive=${after.ambientLive}`);
      expect(after.settled === true, "dejó de estar asentada con el ambiente");
      expect(!errors.length, errors.join("; "));
      return `frames +${d} en 30 s`;
    } finally { await context.close(); }
  },
  async "ambient.off"(browser) {
    const { context, page } = await open(browser);
    try {
      await page.evaluate(() => window.__aoScene.setAmbient(12, false));
      await page.clock.runFor(1000);
      const d = await delta(page, 30000);
      const s = await stats(page);
      expect(d === 0, `frames +${d} con el ambiente apagado`);
      expect(s.ambientLive === false, `ambientLive=${s.ambientLive}`);
      return "frames +0";
    } finally { await context.close(); }
  },
  async "ambient.fps0"(browser) {
    const { context, page } = await open(browser);
    try {
      await page.evaluate(() => window.__aoScene.setAmbient(0, true));
      await page.clock.runFor(1000);
      const d = await delta(page, 30000);
      const s = await stats(page);
      expect(d === 0, `frames +${d} con ambientFps 0`);
      expect(s.ambientLive === false, `ambientLive=${s.ambientLive}`);
      return "frames +0";
    } finally { await context.close(); }
  },
  async "ambient.reduced"(browser) {
    const { context, page } = await open(browser, { reducedMotion: "reduce" });
    try {
      const d = await delta(page, 30000);
      expect(d === 0, `frames +${d} con movimiento reducido`);
      return "frames +0";
    } finally { await context.close(); }
  },
  async "ambient.minimized"(browser) {
    const { context, page } = await open(browser);
    try {
      await page.evaluate(() => window.__aoScene.setMinimized(true));
      const d = await delta(page, 30000);
      expect(d === 0, `frames +${d} minimizada`);
      await page.evaluate(() => window.__aoScene.setMinimized(false));
      const back = await delta(page, 5000);
      expect(back > 0, "no volvió a dibujar al restaurar");
      return `minimizada +0, restaurada +${back} en 5 s`;
    } finally { await context.close(); }
  },
  async "rest.inertia"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const azimuth = (await stats(page)).camera.azimuth;
      await page.mouse.move(320, 200);
      await page.mouse.down();
      for (let i = 1; i <= 10; i++) {
        await page.mouse.move(320 + i * 20, 200);
        await page.clock.runFor(16);
      }
      await page.mouse.up();
      await page.clock.runFor(5000);
      const d = await delta(page, 30000);
      const s = await stats(page);
      const raw = Math.abs(s.camera.azimuth - azimuth) % 360;
      const turned = Math.min(raw, 360 - raw);
      expect(turned > 1, `el arrastre no giró la cámara (${turned.toFixed(1)}°)`);
      expect(d === 0, `frames +${d} tras soltar`);
      expect(s.camera.flying === false, "la cámara sigue volando");
      expect(s.settled === true, "sin asentar");
      return `giro ${turned.toFixed(1)}°, frames +0`;
    } finally { await context.close(); }
  },
  async "rest.flight"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.evaluate(() => window.__aoScene.orbit(60));
      await page.clock.runFor(500);
      await page.focus("canvas#scene");
      await page.keyboard.press("Home");
      await page.clock.runFor(100);
      const flew = (await stats(page)).camera.flying;
      await page.clock.runFor(4900);
      const d = await delta(page, 30000);
      const s = await stats(page);
      expect(flew, "Inicio no inició un vuelo");
      expect(d === 0, `frames +${d} tras el vuelo`);
      expect(s.camera.flying === false, "la cámara sigue volando");
      expect(s.settled === true, "sin asentar");
      return "frames +0";
    } finally { await context.close(); }
  },
  async "atmosphere.invalid"(browser) {
    const { context, page, errors } = await open(browser, {
      init: () => { try { localStorage.setItem("ao.atmosphere", "neon"); } catch { /* ignore */ } },
    });
    try {
      const s = await stats(page);
      expect(s.atmosphere === "dia", `atmosphere=${s.atmosphere}`);
      expect(!errors.length, `errores de página: ${errors.join("; ")}`);
      return "dia";
    } finally { await context.close(); }
  },
  async "atmosphere.switch"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const before = await stats(page);
      expect(before.atmosphere === "dia", `arrancó en ${before.atmosphere}`);
      expect(before.glow === 1, `glow de día=${before.glow}`);
      await page.evaluate(() => window.__aoScene.setAtmosphere("atardecer"));
      await page.clock.runFor(1000);
      const s = await stats(page);
      const fog = await page.evaluate(() => import("/src/scene/voxel-atmosphere.ts").then((m) => m.ATMOSPHERES.atardecer.fog.color));
      const stored = await page.evaluate(() => localStorage.getItem("ao.atmosphere"));
      expect(s.atmosphere === "atardecer", `atmosphere=${s.atmosphere}`);
      expect(s.fog === fog, `fog=${s.fog} (esperado ${fog})`);
      expect(stored === "atardecer", `localStorage=${stored}`);
      expect(s.frames - before.frames >= 1, "no redibujó al cambiar el tema");
      expect(s.glow >= 1.6, `glow=${s.glow}`);
      return `fog=${s.fog} glow ${before.glow}→${s.glow} frames +${s.frames - before.frames}`;
    } finally { await context.close(); }
  },
  async "sky.rotates"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const a = await topBand(page);
      await page.clock.runFor(1000);
      const again = await topBand(page);
      expect(a.hash === again.hash, "dos capturas en el mismo azimut difieren");
      await page.evaluate(() => window.__aoScene.orbit(90));
      await page.clock.runFor(200);
      const b = await topBand(page);
      const moved = a.brightest.x !== b.brightest.x || a.brightest.y !== b.brightest.y;
      expect(moved && a.hash !== b.hash, `el cielo no giró (${JSON.stringify(a.brightest)} → ${JSON.stringify(b.brightest)})`);
      return `sol ${a.brightest.x},${a.brightest.y} → ${b.brightest.x},${b.brightest.y}`;
    } finally { await context.close(); }
  },
  async "options.sky"(browser) {
    const { context, page } = await open(browser);
    try {
      await page.click('button[aria-label="Opciones"]');
      await page.clock.runFor(500);
      const sunset = page.locator('#view button[data-sky="atardecer"]');
      await sunset.waitFor({ timeout: 10000 });
      expect(await sunset.getAttribute("aria-pressed") === "false", "Atardecer marcado de entrada");
      await sunset.click();
      await page.clock.runFor(500);
      let s = await stats(page);
      expect(s.atmosphere === "atardecer", `clic: atmosphere=${s.atmosphere}`);
      expect(await page.locator('#view button[data-sky="atardecer"]').getAttribute("aria-pressed") === "true", "aria-pressed no cambió");
      // Keyboard: focus «Día» and press Enter.
      await page.locator('#view button[data-sky="dia"]').focus();
      await page.keyboard.press("Enter");
      await page.clock.runFor(500);
      s = await stats(page);
      expect(s.atmosphere === "dia", `Enter: atmosphere=${s.atmosphere}`);
      await page.locator('#view button[data-sky="atardecer"]').focus();
      await page.keyboard.press("Enter");
      await page.clock.runFor(500);
      // Kept after reloading.
      await page.reload();
      const deadline = Date.now() + 60000;
      while (!(await page.evaluate(() => window.__aoScene?.stats().atmosphere).catch(() => null))) {
        if (Date.now() > deadline) throw new Check("no recargó");
        await sleep(50);
      }
      s = await stats(page);
      expect(s.atmosphere === "atardecer", `tras recargar: atmosphere=${s.atmosphere}`);
      return "clic, Enter y recarga";
    } finally { await context.close(); }
  },
  async "f10a.inertia"(browser) {
    let note = "";
    {
      const { context, page } = await open(browser, { query: "&qa-ambient=0" });
      try {
        await drag(page);
        const released = (await stats(page)).camera.azimuth;
        await page.clock.runFor(300);
        const later = await stats(page);
        const glide = turned(later.camera.azimuth, released);
        expect(glide >= 2, `tras soltar giró ${glide.toFixed(2)}° en 300 ms (esperado ≥2°)`);
        await page.clock.runFor(3700);
        const s = await stats(page);
        expect(s.camera.coasting === false, "a +4 000 ms sigue deslizando");
        expect(s.settled === true, "a +4 000 ms sin asentar");
        const d = await delta(page, 30000);
        expect(d === 0, `frames +${d} tras asentar`);
        note = `deslizó ${glide.toFixed(1)}° en 300 ms`;
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { query: "&qa-ambient=0", reducedMotion: "reduce" });
    try {
      await drag(page);
      const released = (await stats(page)).camera.azimuth;
      await page.clock.runFor(300);
      const glide = turned((await stats(page)).camera.azimuth, released);
      expect(glide <= 0.01, `con movimiento reducido giró ${glide.toFixed(3)}° tras soltar`);
      return `${note}, reducido ${glide.toFixed(3)}°`;
    } finally { await context.close(); }
  },
  async "f10a.flight"(browser) {
    let note = "";
    {
      const { context, page } = await open(browser, { query: "&qa-ambient=0" });
      try {
        const { x, y } = await mainCenter(page);
        await page.mouse.dblclick(x, y);
        const samples = [];
        for (let t = 100; t <= 1000; t += 100) {
          await page.clock.runFor(100);
          const s = await stats(page);
          samples.push({ t, ...s.camera });
        }
        const at = (t) => samples.find((s) => s.t === t);
        expect(at(400).flying, "sin vuelo a +400 ms");
        for (let t = 200; t <= 800; t += 100) {
          expect(at(t).distance <= at(t - 100).distance + 1e-6, `la distancia creció entre ${t - 100} y ${t} ms`);
        }
        expect(!at(900).flying, "sigue volando a +900 ms");
        expect(at(900).mode === "island" && at(900).selectedIsland === "main", `mode=${at(900).mode} isla=${at(900).selectedIsland}`);
        expect(samples.every((s) => s.colliding === 0), "la cámara entró en una isla");
        note = `distancia ${at(100).distance.toFixed(1)}→${at(900).distance.toFixed(1)}`;
      } finally { await context.close(); }
    }
    {
      const { context, page } = await open(browser, { query: "&qa-ambient=0" });
      try {
        await page.evaluate(() => window.__aoScene.setAmbient(12, false));
        await page.clock.runFor(500);
        const { x, y } = await mainCenter(page);
        await page.mouse.dblclick(x, y);
        await page.clock.runFor(400);
        expect((await stats(page)).camera.flying, "con el ambiente apagado el doble clic no vuela");
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { query: "&qa-ambient=0", reducedMotion: "reduce" });
    try {
      const { x, y } = await mainCenter(page);
      await page.mouse.dblclick(x, y);
      for (let t = 0; t < 1000; t += 100) {
        await page.clock.runFor(100);
        const s = await stats(page);
        expect(!s.camera.flying, `con movimiento reducido vuela a +${t + 100} ms`);
      }
      const s = await stats(page);
      expect(s.camera.mode === "island" && s.camera.selectedIsland === "main", `reducido: mode=${s.camera.mode}`);
      return `${note}; apagado vuela; reducido salta`;
    } finally { await context.close(); }
  },
  async "f10a.follow"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.evaluate(() => window.__aoScene.focus(null));
      let t = await drag(page, 120);
      const target = (await stats(page)).camera.target;
      await page.clock.runFor(2000 - t);
      t = 2000;
      await page.evaluate(() => window.__aoScene.focus("coder1"));
      for (; t < 7900;) {
        await page.clock.runFor(100);
        t += 100;
        const s = await stats(page);
        expect(!s.camera.flying, `voló a T+${t} ms`);
        expect(s.camera.target.every((v, i) => Math.abs(v - target[i]) < 1e-6), `el objetivo cambió a T+${t} ms`);
      }
      await page.clock.runFor(600);
      const s = await stats(page);
      const moved = Math.hypot(...s.camera.target.map((v, i) => v - target[i]));
      expect(s.camera.flying || moved > 0.5, "a T+8 500 ms no siguió a Coder");
      // An arrow key every 3 s for 15 s: no flight.
      await page.clock.runFor(2000);
      await page.evaluate(() => window.__aoScene.focus(null));
      await page.focus("canvas#scene");
      for (let k = 0; k < 5; k++) {
        await page.keyboard.press("ArrowLeft");
        if (k === 0) {
          await page.clock.runFor(1000);
          await page.evaluate(() => window.__aoScene.focus("tester1"));
        }
        for (let i = k === 0 ? 4 : 6; i > 0; i--) {
          await page.clock.runFor(500);
          expect(!(await stats(page)).camera.flying, `voló con teclas cada 3 s (tecla ${k + 1})`);
        }
      }
      return `voló a T+8 500 (${s.camera.flying ? "volando" : `objetivo ${moved.toFixed(1)}`}); teclas sin vuelo`;
    } finally { await context.close(); }
  },
  async "f10a.autoorbit"(browser) {
    let note = "";
    {
      const { context, page } = await open(browser);
      try {
        let s = await stats(page);
        expect(s.motion.prefs.autoOrbit === false, "giro automático encendido por defecto");
        const a0 = s.camera.azimuth;
        await page.clock.runFor(25000);
        s = await stats(page);
        expect(turned(s.camera.azimuth, a0) < 1e-3, `sin giro automático el azimut cambió ${turned(s.camera.azimuth, a0).toFixed(2)}°`);
        await page.evaluate(() => window.__aoScene.setMotion({ autoOrbit: true }));
        const a1 = s.camera.azimuth;
        await page.clock.runFor(25000);
        s = await stats(page);
        const spun = turned(s.camera.azimuth, a1);
        expect(Math.abs(spun - 30) <= 3, `a 15 s + 10 s giró ${spun.toFixed(2)}° (esperado 30 ± 3)`);
        await page.focus("canvas#scene");
        await page.keyboard.press("ArrowLeft");
        await page.clock.runFor(100);
        const a2 = (await stats(page)).camera.azimuth;
        await page.clock.runFor(5000);
        const still = turned((await stats(page)).camera.azimuth, a2);
        expect(still < 1e-3, `tras una tecla siguió girando ${still.toFixed(2)}°`);
        await page.evaluate(() => window.__aoScene.setAmbient(12, false));
        await page.clock.runFor(100);
        const a3 = (await stats(page)).camera.azimuth;
        await page.clock.runFor(26000);
        const off = turned((await stats(page)).camera.azimuth, a3);
        expect(off < 1e-3, `con el ambiente apagado giró ${off.toFixed(2)}°`);
        await reload(page);
        const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("ao.motion") ?? "{}"));
        const prefs = (await stats(page)).motion.prefs;
        expect(stored.autoOrbit === true && prefs.autoOrbit === true, `tras recargar: ${JSON.stringify(stored)}`);
        note = `giró ${spun.toFixed(1)}° en 10 s`;
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { reducedMotion: "reduce", init: allOn });
    try {
      const a0 = (await stats(page)).camera.azimuth;
      await page.clock.runFor(26000);
      const s = await stats(page);
      expect(turned(s.camera.azimuth, a0) < 1e-3, `con movimiento reducido giró ${turned(s.camera.azimuth, a0).toFixed(2)}°`);
      return `${note}; tecla, apagado y reducido quietos`;
    } finally { await context.close(); }
  },
  async "f10a.options"(browser) {
    {
      const { context, page, errors } = await open(browser, { query: "&qa-ambient=0" });
      try {
        let row = await openOptions(page);
        const text = await row.innerText();
        expect(text.includes("Animación:"), `fila sin «Animación:» (${text})`);
        const names = await row.locator("button").allInnerTexts();
        expect(names.join("|") === "Mundo vivo|Personajes|Giro automático", `botones ${names.join("|")}`);
        const pressed = async () => Promise.all(["world", "agents", "autoOrbit"].map((k) =>
          page.locator(`#view button[data-motion="${k}"]`).getAttribute("aria-pressed")));
        expect((await pressed()).join() === "true,true,false", `aria-pressed ${(await pressed()).join()}`);
        const badge = await page.locator("#view").innerText();
        expect(badge.includes("Cuatro ajustes"), "sin «Cuatro ajustes»");
        await page.locator('#view button[data-motion="autoOrbit"]').click();
        await page.clock.runFor(500);
        expect((await pressed()).join() === "true,true,true", `clic: ${(await pressed()).join()}`);
        await page.locator('#view button[data-motion="world"]').focus();
        await page.keyboard.press("Enter");
        await page.clock.runFor(500);
        expect((await pressed()).join() === "false,true,true", `Enter: ${(await pressed()).join()}`);
        expect(JSON.stringify((await stats(page)).motion.prefs) === '{"world":false,"agents":true,"autoOrbit":true}', "la escena no recibió el cambio");
        await reload(page);
        row = await openOptions(page);
        expect((await pressed()).join() === "false,true,true", `tras recargar: ${(await pressed()).join()}`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { query: "&qa-ambient=0", reducedMotion: "reduce" });
    try {
      const row = await openOptions(page);
      const disabled = await row.locator("button").evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-disabled")));
      expect(disabled.join() === "true,true,true", `aria-disabled ${disabled.join()}`);
      expect((await row.innerText()).includes("Windows"), "el texto no dice que Windows los apaga");
      await page.locator('#view button[data-motion="autoOrbit"]').click({ force: true });
      await page.clock.runFor(500);
      expect((await stats(page)).motion.prefs.autoOrbit === false, "con movimiento reducido el clic cambió la preferencia");
      return "clic, Enter, recarga y reducido";
    } finally { await context.close(); }
  },
  async "f10a.invalid"(browser) {
    const { context, page, errors } = await open(browser, {
      init: () => { try { localStorage.setItem("ao.motion", "{mal"); } catch { /* ignore */ } },
    });
    try {
      const prefs = (await stats(page)).motion.prefs;
      expect(JSON.stringify(prefs) === '{"world":true,"agents":true,"autoOrbit":false}', `prefs=${JSON.stringify(prefs)}`);
      expect(!errors.length, `errores de página: ${errors.join("; ")}`);
      return "defaults";
    } finally { await context.close(); }
  },
  // F10b · AC16: every island floats within ±0.3 on its own beat; «Mundo vivo» off sets them all to 0.
  async "f10b.float"(browser) {
    // The islands script ends with 4 islands; `--fixture lod` has 12 (the criterion asks for 7 or more).
    const { context, page } = await open(browser, { fixture: "lod", at: 3000 });
    try {
      const seen = new Map();
      let mixed = false, ids = [];
      for (let t = 0; t <= 10000; t += 500) {
        const { lifts } = await stats(page);
        ids = Object.keys(lifts);
        for (const [id, y] of Object.entries(lifts)) {
          expect(Math.abs(y) <= 0.3 + 1e-6, `${id} lift=${y}`);
          const range = seen.get(id) ?? { min: Infinity, max: -Infinity };
          seen.set(id, { min: Math.min(range.min, y), max: Math.max(range.max, y) });
        }
        const signs = Object.values(lifts).map(Math.sign);
        mixed ||= signs.includes(1) && signs.includes(-1);
        await page.clock.runFor(500);
      }
      expect(ids.length >= 7, `solo ${ids.length} islas`);
      for (const [id, { min, max }] of seen) expect(max - min >= 0.2, `${id} recorrió ${(max - min).toFixed(3)} en 10 s`);
      expect(mixed, "nunca hubo dos islas con signo distinto");
      await page.evaluate(() => window.__aoScene.setMotion({ world: false }));
      await page.clock.runFor(500);
      const off = Object.values((await stats(page)).lifts);
      expect(off.every((y) => y === 0), `con world:false lifts=${off.join(",")}`);
      const ranges = [...seen.values()].map(({ min, max }) => max - min);
      return `${ids.length} islas, recorrido ${Math.min(...ranges).toFixed(2)}–${Math.max(...ranges).toFixed(2)}`;
    } finally { await context.close(); }
  },
  // AC17: each bridge's ends ride on their islands and the points between interpolate linearly.
  async "f10b.bridges"(browser) {
    const { context, page } = await open(browser);
    try {
      let checked = 0, moved = 0;
      for (let k = 0; k < 3; k++) {
        await page.clock.runFor(1700);
        const s = await stats(page);
        expect(s.routes.length > 0, "sin rutas");
        for (const route of s.routes) {
          const from = s.lifts[route.from], to = s.lifts[route.to];
          expect(route.ends && route.rest && route.offsets, `${route.from}→${route.to} sin ends/rest/offsets`);
          expect(Math.abs(route.ends[0] - (route.rest[0] + from)) <= 1e-3, `${route.from}→${route.to} ends[0]=${route.ends[0]} (esperado ${route.rest[0] + from})`);
          expect(Math.abs(route.ends[1] - (route.rest[1] + to)) <= 1e-3, `${route.from}→${route.to} ends[1]=${route.ends[1]} (esperado ${route.rest[1] + to})`);
          const n = route.offsets.length;
          route.offsets.forEach((o, i) => {
            const want = from + (to - from) * i / (n - 1);
            expect(Math.abs(o - want) <= 1e-3, `${route.from}→${route.to} punto ${i}: ${o} (esperado ${want})`);
          });
          moved = Math.max(moved, Math.abs(from), Math.abs(to));
          checked++;
        }
      }
      expect(moved > 0.05, "las islas no se elevaron durante la prueba");
      return `${checked} rutas comprobadas`;
    } finally { await context.close(); }
  },
  // AC18: raising everything 0.25 with the camera keeps the textures: ≤0.5 % of pixels differ by more than 8.
  async "f10b.texture"(browser) {
    const { context, page } = await open(browser, { query: "&labels=0&motion=world0&pose=island-close&qa-ambient=0" });
    try {
      // Ambient off: the water and lanterns stand still between the two captures.
      await page.evaluate(() => window.__aoScene.setAmbient(12, false));
      await page.clock.runFor(1000);
      const a = (await page.screenshot({ animations: "disabled" })).toString("base64");
      await page.evaluate(() => { window.__aoScene.setMotionOverride({ lift: 0.25 }); window.__aoScene.nudge(0.25); });
      await page.clock.runFor(1000);
      const s = await stats(page);
      expect(Object.values(s.lifts).every((y) => y === 0.25), `lifts=${JSON.stringify(s.lifts)}`);
      const b = (await page.screenshot({ animations: "disabled" })).toString("base64");
      const diff = await page.evaluate(async ([x, y]) => {
        const pixels = async (b64) => {
          const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(bitmap, 0, 0);
          return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        };
        const [p, q] = await Promise.all([pixels(x), pixels(y)]);
        let changed = 0;
        for (let i = 0; i < p.length; i += 4) {
          if (Math.abs(p[i] - q[i]) > 8 || Math.abs(p[i + 1] - q[i + 1]) > 8 || Math.abs(p[i + 2] - q[i + 2]) > 8) changed++;
        }
        return changed / (p.length / 4);
      }, [a, b]);
      expect(diff <= 0.005, `${(diff * 100).toFixed(2)} % de píxeles distintos (máx. 0,5 %)`);
      return `${(diff * 100).toFixed(3)} % distintos`;
    } finally { await context.close(); }
  },
  // AC19: wind only with «Mundo vivo» and the ambient.
  async "f10b.wind"(browser) {
    const { context, page } = await open(browser);
    try {
      const on = (await stats(page)).wind;
      expect(on > 0, `wind=${on} con mundo vivo`);
      await page.evaluate(() => window.__aoScene.setMotion({ world: false }));
      await page.clock.runFor(500);
      const off = (await stats(page)).wind;
      expect(off === 0, `wind=${off} con world:false`);
      await page.evaluate(() => { window.__aoScene.setMotion({ world: true }); window.__aoScene.setAmbient(12, false); });
      await page.clock.runFor(500);
      const still = (await stats(page)).wind;
      expect(still === 0, `wind=${still} con el ambiente apagado`);
      return `wind ${on} → 0 → 0`;
    } finally { await context.close(); }
  },
  // AC20: spray falls under Main's waterfalls in hero; none with world off nor on far islands.
  async "f10b.spray"(browser) {
    let note = "";
    {
      const { context, page } = await open(browser, { query: "&pose=hero" });
      try {
        let s = await stats(page);
        const main = s.spray.islands.find((i) => i.id === "main");
        expect(s.spray.count > 0, "spray.count=0");
        expect(main && main.drops > 0, `Main sin gotas (${JSON.stringify(s.spray.islands)})`);
        expect(main.above === 0, `${main.above} gotas por encima de su emisor`);
        await page.evaluate(() => window.__aoScene.setMotion({ world: false }));
        await page.clock.runFor(500);
        s = await stats(page);
        expect(s.spray.count === 0, `world:false spray.count=${s.spray.count}`);
        note = `Main ${main.emitters} emisores, ${main.drops} gotas`;
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { fixture: "lod", query: "&pose=overview", at: 3000 });
    try {
      await page.clock.runFor(3000);
      const s = await stats(page);
      const far = s.details.filter((d) => d.level === "far").map((d) => d.id);
      expect(far.length > 0, `sin islas far (${JSON.stringify(s.lod)})`);
      const wet = s.spray.islands.filter((i) => far.includes(i.id)).map((i) => i.id);
      expect(!wet.length, `gotas en islas far: ${wet.join(",")}`);
      return `${note}; ${far.length} islas far sin gotas`;
    } finally { await context.close(); }
  },
  // AC21: low cloud groups drift under the islands with «Mundo vivo» and hold still without it.
  async "f10b.puffs"(browser) {
    const { context, page } = await open(browser);
    try {
      let s = await stats(page);
      expect(s.puffs.count >= 6, `puffs.count=${s.puffs.count}`);
      expect(s.puffs.top <= s.puffs.minBottom - 4 + 1e-6, `techo ${s.puffs.top} (fondo ${s.puffs.minBottom})`);
      const x0 = s.puffs.meanX;
      await page.clock.runFor(10000);
      s = await stats(page);
      const drift = s.puffs.meanX - x0;
      expect(Math.abs(drift) > 0.5, `la x media cambió ${drift.toFixed(3)} en 10 s`);
      await page.evaluate(() => window.__aoScene.setMotion({ world: false }));
      await page.clock.runFor(500);
      const x1 = (await stats(page)).puffs.meanX;
      await page.clock.runFor(10000);
      const x2 = (await stats(page)).puffs.meanX;
      expect(x1 === x2, `sin mundo vivo la x media cambió ${x2 - x1}`);
      return `${s.puffs.count} grupos, deriva ${drift.toFixed(1)} en 10 s, techo ${(s.puffs.minBottom - s.puffs.top).toFixed(1)} bajo el fondo`;
    } finally { await context.close(); }
  },
  // F10c · AC23: one character per island at near or mid detail (none still building), none on far islands.
  async "f10c.count"(browser) {
    let note = "";
    {
      const { context, page } = await open(browser);
      try {
        const s = await stats(page);
        const shown = s.details.filter((d) => d.level !== "far").map((d) => d.id).sort();
        const drawn = s.agents.map((a) => a.id).sort();
        expect(shown.length > 0, "sin islas near/mid");
        expect(JSON.stringify(drawn) === JSON.stringify(shown), `personajes ${drawn.join(",")} ≠ islas near/mid ${shown.join(",")}`);
        note = `${drawn.length} personajes en ${s.details.length} islas`;
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { fixture: "lod", query: "&pose=overview", at: 3000 });
    try {
      await page.clock.runFor(3000);
      const s = await stats(page);
      const far = s.details.filter((d) => d.level === "far").map((d) => d.id);
      const near = s.details.filter((d) => d.level !== "far").map((d) => d.id).sort();
      expect(far.length > 0, `sin islas far (${JSON.stringify(s.lod)})`);
      const onFar = s.agents.filter((a) => far.includes(a.id)).map((a) => a.id);
      expect(!onFar.length, `personajes en islas far: ${onFar.join(",")}`);
      expect(JSON.stringify(s.agents.map((a) => a.id).sort()) === JSON.stringify(near), `lod: ${s.agents.length} personajes, ${near.length} near/mid`);
      return `${note}; lod overview: ${far.length} far, ${s.agents.length} personajes`;
    } finally { await context.close(); }
  },
  // AC24: work walks (≥1 block in 5 s, always on walkable cells); «En espera» sits with a bouncing «!»; done sleeps;
  // «Inactivo» (the paused session's Main) sits without «!».
  async "f10c.states"(browser) {
    let note = "";
    {
      // main-close: every island at near or mid detail (in the 640x400 overview the satellites are far, no character).
      // Opened at 43 000 so the camera and the detail levels settle before 45 000.
      const { context, page } = await open(browser, { at: 43000, query: "&pose=main-close" });
      try {
        await page.clock.runFor(2100);
        let s = await stats(page);
        // At 640x400 some islands are far (no character, AC23): every working island with a character is checked.
        const far = s.details.filter((d) => d.level === "far").map((d) => d.id);
        const working = s.cuts.filter((c) => c.mark === "work" && !far.includes(c.id)).map((c) => c.id);
        expect(working.length > 0, `sin islas trabajando a la vista a 45 000 (far: ${far.join(",")})`);
        const path = new Map(working.map((id) => [id, 0]));
        let last = new Map(s.agents.map((a) => [a.id, a]));
        // 45 000 → 50 000 (Coder finishes at 50 232).
        for (let k = 0; k < 20; k++) {
          await page.clock.runFor(245);
          s = await stats(page);
          for (const id of working) {
            const agent = s.agents.find((a) => a.id === id);
            expect(agent, `${id} sin personaje`);
            expect(agent.state === "walk", `${id} state=${agent.state}`);
            expect(agent.walkable, `${id} fuera de sus celdas caminables (${agent.cell})`);
            const before = last.get(id);
            path.set(id, path.get(id) + Math.hypot(agent.position[0] - before.position[0], agent.position[2] - before.position[2]));
          }
          last = new Map(s.agents.map((a) => [a.id, a]));
        }
        for (const [id, d] of path) expect(d >= 1, `${id} caminó ${d.toFixed(2)} en 5 s`);
        note = `45 000: ${working.length} caminan ${Math.min(...path.values()).toFixed(1)}–${Math.max(...path.values()).toFixed(1)} en 5 s`;
      } finally { await context.close(); }
    }
    // island-close: the focus is Architect (near), Main stays at mid detail.
    const { context, page } = await open(browser, { at: 65000, query: "&pose=island-close" });
    try {
      await page.clock.runFor(2500);
      let s = await stats(page);
      const main = s.agents.find((a) => a.id === "main");
      expect(main && main.state === "sit" && main.bang, `Main ${JSON.stringify(main && { state: main.state, bang: main.bang })}`);
      const heights = new Set();
      for (let k = 0; k < 20; k++) {
        await page.clock.runFor(100);
        heights.add((await stats(page)).agents.find((a) => a.id === "main").bangY.toFixed(3));
      }
      expect(heights.size >= 2, `la y del «!» tomó ${heights.size} valores en 2 s`);
      const architect = s.agents.find((a) => a.id.includes("architect"));
      expect(architect && architect.state === "sleep" && !architect.bang, `Architect ${JSON.stringify(architect && architect.state)}`);
      // The paused session's Main is «Inactivo»: sits, no «!».
      // The question's options cover the hotbar: click through the DOM.
      await page.evaluate(() => document.querySelector(".voxel-slot--pause").click());
      await page.clock.runFor(300);
      await page.evaluate(() => document.querySelector(".voxel-paused__select").click());
      await page.clock.runFor(4000);
      s = await stats(page);
      const idle = s.agents.find((a) => a.id === "main");
      const text = await page.evaluate(() => window.__ao.world()?.main?.statusText);
      expect(text === "Inactivo", `Main de la sesión en pausa: «${text}»`);
      expect(idle && idle.state === "sit" && !idle.bang && idle.bangY === null, `Inactivo ${JSON.stringify(idle && { state: idle.state, bang: idle.bang })}`);
      return `${note}; 65 000: Main sit con «!» (${heights.size} alturas en 2 s), Architect sleep; Inactivo sit sin «!»`;
    } finally { await context.close(); }
  },
  // AC27: «Personajes» off stills the characters but keeps them drawn, «!» included.
  async "f10c.toggle"(browser) {
    let note = "";
    {
      const { context, page } = await open(browser, { at: 45000, query: "&pose=main-close" });
      try {
        await page.clock.runFor(3000);
        await page.evaluate(() => window.__aoScene.setMotion({ agents: false }));
        await page.clock.runFor(500);
        const a = (await stats(page)).agents;
        await page.clock.runFor(5000);
        const s = await stats(page);
        expect(s.motion.live.agents === false, `live.agents=${s.motion.live.agents}`);
        expect(a.length > 0 && s.agents.length === a.length, `personajes ${a.length} → ${s.agents.length}`);
        expect(a.some((x) => x.state === "walk"), "ningún caminante para quietar");
        // Positions without the island float (world stays on): x and z exactly, y minus the lift.
        for (const before of a) {
          const after = s.agents.find((x) => x.id === before.id);
          expect(after && after.position[0] === before.position[0] && after.position[2] === before.position[2], `${before.id} se movió`);
          expect(!after.moving, `${before.id} moving=true con agents:false`);
        }
        note = `${a.length} personajes quietos 5 s`;
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { at: 65000 });
    try {
      await page.evaluate(() => window.__aoScene.setMotion({ agents: false }));
      await page.clock.runFor(500);
      const before = (await stats(page)).agents.find((x) => x.id === "main");
      await page.clock.runFor(2000);
      const after = (await stats(page)).agents.find((x) => x.id === "main");
      expect(before.bang && after.bang && after.bangY !== null, "sin «!» con agents:false");
      const lift = (await stats(page)).lifts.main;
      expect(Math.abs((after.bangY - after.position[1]) - (before.bangY - before.position[1])) < 1e-9, `el «!» rebota con agents:false (lift ${lift})`);
      return `${note}; «!» visible y quieto`;
    } finally { await context.close(); }
  },
  // AC4: everything on, reduced motion, nothing moves.
  async "f10.reduced"(browser) {
    const { context, page } = await open(browser, { reducedMotion: "reduce", init: allOn });
    try {
      const d = await delta(page, 30000);
      const s = await stats(page);
      expect(d === 0, `frames +${d} con movimiento reducido`);
      expect(JSON.stringify(s.motion.live) === '{"world":false,"agents":false,"autoOrbit":false}', `live=${JSON.stringify(s.motion.live)}`);
      expect(s.motion.prefs.autoOrbit === true, "no cargó las preferencias encendidas");
      // F10b: no float (no island is sunk until F10d), no wind, no spray.
      expect(Object.values(s.lifts).every((y) => y === 0), `lifts=${JSON.stringify(s.lifts)}`);
      expect(s.wind === 0, `wind=${s.wind}`);
      expect(s.spray.count === 0, `spray.count=${s.spray.count}`);
      // F10c: the characters are drawn and stand still: same positions at t and t+10 s.
      await page.clock.runFor(10000);
      const later = await stats(page);
      expect(s.agents.length > 0, "sin personajes");
      expect(JSON.stringify(later.agents.map((a) => [a.id, a.position, a.bangY])) === JSON.stringify(s.agents.map((a) => [a.id, a.position, a.bangY])),
        "los personajes se movieron con movimiento reducido");
      return `frames +0, live todo en false, lifts 0, wind 0, ${s.agents.length} personajes quietos`;
    } finally { await context.close(); }
  },
};

let failed = 0;
try {
  await ensureVite();
  const browser = await playwright.chromium.launch();
  try {
    const only = process.argv[2];
    for (const [name, run] of Object.entries(cases)) {
      if (only && !only.split(",").includes(name)) continue;
      try {
        const note = await run(browser);
        console.log(`CHECK ${name} ok${note ? ` (${note})` : ""}`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${name}: ${error instanceof Check ? error.message : error?.stack ?? error}`);
      }
    }
  } finally {
    await browser.close();
  }
} catch (e) {
  process.stderr.write(`${e?.stack ?? e}\n`);
  failed++;
} finally {
  stopVite();
}
process.exit(failed ? 1 : 0);
