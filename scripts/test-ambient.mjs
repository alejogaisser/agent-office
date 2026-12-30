#!/usr/bin/env node
// F9: the ambient at rest, the rest criterion of F1 (redefined) and the sky theme, on `vite dev` with a fake clock.
// F10: the animation cases, `f10a.*` (camera, switches), `f10b.*` (living world) and `f10.reduced`; later sessions add
// `f10d.*`; F10c adds `f10c.*` (characters); F10d adds `f10d.*` (events: rise, messenger, sparkle, sink, end).
// fixes-d adds `f10b.water-off` and `f10d.relay-new` / `f10d.relay-existing`.
// fixes-a adds `fixes.worker-*` (`?qa-worker=error|hang|garbage|fail-once`: notice, main-thread fallback, «Reintentar»);
// they open with `waitReady: false` and poll the boot in real time before moving the clock.
// fixes-e adds `fixes.stage` and `fixes.stage-reduced` (the staged upload of a new island) and the
// scene's own `relayTimes` in `f10d.relay-new`; `f10b.water-off` holds the float still and reads `stats().clocks`.
//
//   node scripts/test-ambient.mjs [case,case]        (or `npm run test:ambient [case,case]` from ui/)
//
// One fresh browser context per case, viewport 640x400, page.clock installed and paused. Each case waits for the
// fixture world (`__ao.world().sessionId`), runs the fixture script to its end and waits for `settled`, then counts
// `__aoScene.stats().frames` over fake time. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
// Vite: reuses one already answering on http://localhost:5173/ (TEST_AMBIENT_PORT), or starts one and stops it on exit.
// TEST_AMBIENT_GPU=1 draws with the GPU instead of by software.
// Playwright is resolved with createRequire from ui/ (never run `playwright install`).
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { watchFrames } from "./frame-errors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const PORT = Number(process.env.TEST_AMBIENT_PORT) || 5173;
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
async function open(browser, { query = "", reducedMotion = "no-preference", init, at, fixture = "islas", waitReady = true, size = [640, 400] } = {}) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR", reducedMotion,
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
  if (!waitReady) {
    // fixes-a: only until the boot started (the worker cases drive the rest themselves).
    await until(page, () => (window.__aoScene?.stats().boot?.attempts ?? 0) >= 1, "el arranque no empezó");
    return { context, page, errors };
  }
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
  await finish(page);
  return { context, page, errors };
}

/** Polls `fn` in the page in real time (the fake clock stays put) until it returns something truthy. */
async function until(page, fn, why, ms = 60000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await page.evaluate(fn).catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) throw new Check(why);
    await sleep(50);
  }
}

/** Runs the fixture script to its end on the fake clock and waits for the scene to settle. */
async function finish(page) {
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
}

const stats = (page) => page.evaluate(() => window.__aoScene.stats());

/**
 * The overview with nobody speaking, as the person gets it: with Home. Without the focus the camera stays where it is, leaning to
 * whoever spoke last, and Home is what frames it again. ADR 0063: on df56ed1 that lean did not fit, so both were the same place.
 */
async function nobodySpeaks(page) {
  await page.evaluate(() => window.__aoScene.focus(null));
  await page.focus("canvas#scene");
  await page.keyboard.press("Home");
  await page.clock.runFor(4000);
}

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

/** Drags the canvas `px` to the right in `steps` moves of 16 ms each and lets go while it still moves. The right button turns. */
async function drag(page, px = 200, steps = 5, button = "left") {
  await page.mouse.move(320, 200);
  await page.mouse.down({ button });
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(320 + i * px / steps, 200);
    await page.clock.runFor(16);
  }
  await page.mouse.up({ button });
  return steps * 16;
}

/**
 * N6: a drag of `px`,`py` from (x0, 200) in `steps` moves of 16 ms, with the given button and Shift held; it lets go while
 * it still moves and returns the milliseconds the drag took.
 */
async function dragWith(page, { button = "left", shift = false, px = 120, py = 0, steps = 6, x0 = 320, y0 = 200 } = {}) {
  await page.mouse.move(x0, y0);
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.down({ button });
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(x0 + i * px / steps, y0 + i * py / steps);
    await page.clock.runFor(16);
  }
  await page.mouse.up({ button });
  if (shift) await page.keyboard.up("Shift");
  return steps * 16;
}

/**
 * N6: the target over Main, far from the limit of the pan. The overview may look at a place next to it (ADR 0063), and there the
 * limit slides a small drag by a hundredth of a block; what it does at the limit is `move.sight`.
 */
async function overMain(page) {
  await page.evaluate(() => window.__aoScene.panTo(0, 0));
  await page.clock.runFor(1000);
}

/** N6: screen right of the camera, flat on the plane (from a `stats().camera`). */
function cameraRight({ position, target }) {
  const fx = target[0] - position[0], fz = target[2] - position[2], len = Math.hypot(fx, fz);
  return [-fz / len, 0, fx / len];
}
/** ADR 0058, voxel-pan.ts: with reduced motion a press of a key is one step, as long as this much of a held one. */
const KEY_STEP_MS = 110;
/** What the keys move in `ms`, in blocks, to a side and ahead: the height of the window in a second, on the ground in the middle of the view. */
function keyStep({ position, target, fov }, ms) {
  const sine = (position[1] - target[1]) / Math.hypot(...sub3(position, target)), far = position[1] / sine;
  const side = ms / 1000 * 2 * Math.tan(fov * Math.PI / 360) * far;
  return { side, ahead: side * Math.min(3, 1 / sine) };
}
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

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

// F10d: event lengths (voxel-motion.ts). An event ends within half a 1/12 s step (42 ms) of its length.
const RISE_MS = 1400, RISE_DEPTH = 18, DUST_MS = 600, TRAVEL_MS = 1100, SPARKLE_MS = 700, SINK_MS = 900, SINK = 1.2;
const BUILD_MS = 860, PULSE_MS = 610;

/** A real return leg of the fixture world (child island → its parent), for `__aoScene.relay`. */
async function relayPair(page) {
  return page.evaluate(() => {
    const w = window.__ao.world();
    const child = w.islands.find((i) => i.parentId);
    return { kind: "return", fromAgentId: child.agentId, toAgentId: child.parentId, atMs: 0 };
  });
}

/** Samples `pick(stats)` every `every` ms for `ms`; returns [{ t, v }] with t counted from the call. */
async function samples(page, ms, every, pick, arg) {
  const out = [];
  for (let t = every; t <= ms; t += every) {
    await page.clock.runFor(every);
    out.push({ t, v: await page.evaluate(pick, arg) });
  }
  return out;
}

/** ADR 0058: an event of the wheel as Windows sends it; `notch`: from a mouse (120 each), or `units` of a fine one, otherwise two fingers of a touchpad. */
async function wheel(page, deltaX, deltaY, { notch = false, ctrl = false, units = 0 } = {}) {
  await page.evaluate(([dx, dy, whole, ctrlKey, part]) => {
    const event = new WheelEvent("wheel", { deltaX: dx, deltaY: dy, deltaMode: 0, ctrlKey, clientX: innerWidth / 2, clientY: innerHeight / 2, bubbles: true, cancelable: true });
    Object.defineProperty(event, "wheelDeltaY", { value: whole ? -Math.sign(dy) * 120 : part ? -Math.sign(dy) * part : -dy });
    document.querySelector("canvas#scene").dispatchEvent(event);
  }, [deltaX, deltaY, notch, ctrl, units]);
}

/** The island whose blocks are at a point, sampled over the window: what is really seen, team hubs too. */
const inSight = (page, fine = 1) => page.evaluate((fine) => {
  const seen = new Set(), across = 24 * fine, down = 15 * fine;
  for (let i = 0; i < across; i++) for (let j = 0; j < down; j++) {
    const id = window.__aoScene.islandAt((i + 0.5) / across * innerWidth, (j + 0.5) / down * innerHeight);
    if (id) seen.add(id);
  }
  return [...seen];
}, fine);

/**
 * A point of the window with an island (not a team hub) under it, and no sign: the nearest one to the middle. `room`: with the same
 * island this many pixels around it too.
 */
const islandPoint = (page, room = 0) => page.evaluate((around) => {
  const spots = [];
  for (let i = 1; i < 40; i++) for (let j = 1; j < 25; j++) spots.push([i / 40 * innerWidth, j / 25 * innerHeight]);
  const far = ([x, y]) => Math.hypot(x - innerWidth / 2, y - innerHeight / 2);
  const signs = window.__aoScene.stats().signs.map(({ box }) => box);
  return spots.sort((a, b) => far(a) - far(b)).find(([x, y]) => {
    const id = window.__aoScene.islandAt(x, y);
    return id && !id.startsWith("hub:") && document.elementFromPoint(x, y)?.id === "scene" && !signs.some((box) => x >= box.left - 2 && x <= box.right + 2 && y >= box.top - 2 && y <= box.bottom + 2)
      && (!around || Array.from({ length: 8 }, (_, k) => k * Math.PI / 4).every((a) => window.__aoScene.islandAt(x + Math.cos(a) * around, y + Math.sin(a) * around) === id));
  }) ?? null;
}, room);

/** Where a place of the world is on screen, in pixels from the middle, for a `stats().camera`. */
function fromMiddle({ position, target, fov }, [x, y, z], height) {
  const unit = (v) => v.map((n) => n / Math.hypot(...v));
  const ahead = unit(sub3(target, position)), right = unit([-ahead[2], 0, ahead[0]]), at = sub3([x, y, z], position);
  const up = [right[1] * ahead[2] - right[2] * ahead[1], right[2] * ahead[0] - right[0] * ahead[2], right[0] * ahead[1] - right[1] * ahead[0]];
  const scale = height / 2 / Math.tan(fov * Math.PI / 360) / dot3(at, ahead);
  return { x: dot3(at, right) * scale, y: -dot3(at, up) * scale };
}

/**
 * How far (px) what was in the middle of the view went, on the ground. The target says nothing of it: the first gesture brings it down
 * to the ground along the view, up to 70 blocks in the overview, and nothing moves on screen (ADR 0058).
 */
function carried(before, after, height) {
  const { position: [px, py, pz], target: [tx, ty, tz] } = before, k = py / (py - ty);
  const { x, y } = fromMiddle(after, [px + (tx - px) * k, 0, pz + (tz - pz) * k], height);
  return Math.hypot(x, y);
}

/** Carries the map with two fingers, that leave no glide, until the middle of the outline of an island is at a place of the window. */
async function bringTo(page, id, [x, y]) {
  for (let i = 0; i < 12; i++) {
    const at = await page.evaluate((who) => {
      const hull = window.__aoScene.silhouettes().find((island) => island.id === who).hull, xs = hull.map((p) => p.x), ys = hull.map((p) => p.y);
      return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    }, id), dx = x - at[0], dy = y - at[1];
    if (Math.hypot(dx, dy) < 6) return true;
    const steps = Math.ceil(Math.hypot(dx, dy) / 40);
    for (let k = 0; k < steps; k++) await wheel(page, -dx / steps || 0.01, -dy / steps);
    await page.clock.runFor(400);
  }
  return false;
}

/** Another size of the window, once the scene has it. */
const resizeTo = async (page, width, height) => {
  await page.setViewportSize({ width, height });
  const told = () => page.evaluate(() => { const { width, height } = document.querySelector("canvas#scene"); return [width, height]; });
  for (let i = 0; i < 60; i++) {
    const [w, h] = await told();
    if (Math.abs(w / h - width / height) < 0.01 && Math.abs(w / width - await page.evaluate(() => Math.min(devicePixelRatio, 1.25))) < 0.01) return;
    await sleep(50);
  }
  throw new Check(`la escena no se enteró de ${width}x${height}`);
};
/** ADR 0058: the ground in the middle of the view of a `stats().camera`. */
const middleOf = ({ position: [px, py, pz], target: [tx, ty, tz] }) => { const k = py / (py - ty); return [px + (tx - px) * k, 0, pz + (tz - pz) * k]; };
/** The two flights that go over the most sky, in the world of four teams; each one leaves the flight just begun. */
const cutFlights = (page) => ({
  inicio: async () => {
    await page.evaluate(() => {
      const { area } = window.__aoScene.stats().camera;
      window.__aoScene.look({ target: [area.maxX + 400, 0, area.maxZ + 400], azimuth: 45, elevation: 35, distance: 60 });
    });
    await page.clock.runFor(500);
    await page.focus("canvas#scene");
    await page.keyboard.press("Home");
  },
  aviso: async () => {
    await nobodySpeaks(page); // a notice keeps for a while an island that shows a sliver
    await lookAt(page, "role:product-ux", 135, 35, 50);
    const found = await page.evaluate(() => {
      const group = window.__aoScene.stats().away.groups.find(({ ids }) => ids.join() === "role:general-purpose");
      if (group) document.querySelector(`.voxel-away[data-side="${group.side}"]`).click();
      return !!group;
    });
    expect(found, "no está el aviso de la isla lejana");
    await page.focus("canvas#scene");
  },
});
/**
 * What each gesture does the moment it takes the camera, with no time between looking at it and moving: how many blocks the middle of the
 * view goes past what the gesture asks for, the most of its steps. It lets go at the end.
 */
const handGestures = (page, [width, height], reduced = false) => {
  const camera = async () => (await stats(page)).camera, x = width / 2, y = height / 2;
  const steps = async (count, act, asked, wait = 0) => {
    let most = 0;
    for (let i = 1; i <= count; i++) {
      const before = await camera();
      await act(i);
      if (wait) await page.clock.runFor(wait);
      const went = Math.hypot(...sub3(middleOf(await camera()), middleOf(before)));
      most = Math.max(most, went - asked(before));
      if (!wait) await page.clock.runFor(16);
    }
    return most;
  };
  /** The blocks of some pixels to a side, in the middle of the view. */
  const blocks = (cam, px) => px / height * keyStep(cam, 1000).side;
  const press = async (button, count, move, asked) => {
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    const most = await steps(count, (i) => page.mouse.move(...move(i)), asked);
    await page.mouse.up({ button });
    return most;
  };
  return {
    arrastre: () => press("left", 6, (i) => [x + i * 8, y], (cam) => blocks(cam, 8)),
    giro: () => press("right", 6, (i) => [x + i * 8, y], () => 0),
    rueda: () => steps(3, () => wheel(page, 0, -100, { notch: true }), () => 0),
    "rueda que aleja": () => steps(3, () => wheel(page, 0, 100, { notch: true }), () => 0),
    "dos dedos": () => steps(4, () => wheel(page, 9, 0), (cam) => blocks(cam, 9)),
    "+": () => steps(2, () => page.keyboard.press("+"), () => 0),
    flecha: async () => {
      let first = true;
      const most = await steps(6, async () => { if (first) await page.keyboard.down("ArrowRight"); first = false; }, (cam) => keyStep(cam, reduced ? KEY_STEP_MS : 34).side, 16);
      await page.keyboard.up("ArrowRight");
      return most;
    },
  };
};

/** Looks at an island from a place, with it in the middle of the window. */
const lookAt = async (page, id, azimuth, elevation, distance) => {
  await page.evaluate(([who, a, e, d]) => { const r = window.__aoScene.stats().recipes.find((x) => x.agentId === who); window.__aoScene.look({ target: [r.x, 0, r.z], azimuth: a, elevation: e, distance: d }); }, [id, azimuth, elevation, distance]);
  await page.clock.runFor(2000);
};
/** Where the pointer reaches the blocks of an island with no sign nor name over them: the point farthest to the right, where no card opens; null without any. */
const pointOn = (page, id) => page.evaluate((who) => {
  const { signs, tags } = window.__aoScene.stats(), spots = [];
  for (let y = 5; y < innerHeight; y += 15) for (let x = 5; x < innerWidth; x += 15) {
    if (document.elementFromPoint(x, y)?.id === "scene" && window.__aoScene.islandAt(x, y) === who && ![...signs, ...tags].some(({ box: b }) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)) spots.push([x, y]);
  }
  return spots.sort((p, q) => q[0] - p[0])[0] ?? null;
}, id);
const closeCard = async (page) => {
  await page.evaluate(() => { const close = document.querySelector(".voxel-card__close"); if (close) close.click(); else document.querySelector(".voxel-card")?.remove(); });
  await page.clock.runFor(300);
};
/** The world of `viaje` has no panels of its own: with the next click a card opens, as wide as the real one and as tall as it can be. */
const lendCard = (page) => page.evaluate(() => window.addEventListener("click", () => {
  const card = document.createElement("div");
  card.className = "voxel-card";
  card.style.height = "100vh"; // its `max-height` cuts it
  document.querySelector("#overlay").parentElement.append(card);
}, { capture: true, once: true }));

/** The island of a new agent, with something to do or not. Needs `&codex=1` or `&proyecto=`. */
const arrive = (page, id, team, activity = "writing") => page.evaluate(([agentId, group, does]) => {
  const at = Date.now();
  window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: [], agentsRemoved: [], handoffs: [], spawned: [{ sessionId: "fx-islas", agentId, fromAgentId: "main" }],
    agentsUpserted: [["fx-islas", { id: agentId, parentId: "main", role: { key: agentId, label: agentId, color: "#888", team: group, room: agentId, plugin: null }, description: null, activity: does,
      toolName: null, target: null, activitySince: at, startedAt: at, lastActivityAt: at, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false }, model: null, skills: [], spawnDepth: 1, countedTenths: 100 }]] });
}, [id, team, activity]);
const leave = (page, id) => page.evaluate((agentId) => window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [["fx-islas", agentId]], handoffs: [], spawned: [] }), id);

// fixes-a: the worker failure cases (`?qa-worker=…`).
const bootNotice = (kind) => document.querySelector(`.voxel-empty[data-boot="${kind}"]`) !== null;
const lodSum = (lod) => lod.near + lod.mid + lod.far;
let normalLod = null;
/** `stats().lod` of the normal boot after the script, measured once and shared by the worker cases. */
async function baselineLod(browser) {
  if (normalLod) return normalLod;
  const { context, page } = await open(browser);
  try {
    normalLod = (await stats(page)).lod;
    return normalLod;
  } finally { await context.close(); }
}

/** The fallback cases: the notice shows before the clock moves, then the main thread builds the world. */
async function fallbackCase(browser, qa) {
  const { context, page, errors } = await open(browser, { query: `&qa-worker=${qa}`, waitReady: false });
  try {
    await until(page, () => window.__aoScene.stats().boot.state === "fallback", "no pasó al fallback");
    expect(await page.evaluate(bootNotice, "fallback"), "sin aviso data-boot=fallback antes de mover el reloj");
    const role = await page.evaluate(() => document.querySelector('.voxel-empty[data-boot="fallback"]').getAttribute("role"));
    expect(role === "status", `role=${role}`);
    return await fallbackReady(browser, page, errors, "fallback");
  } finally { await context.close(); }
}

async function fallbackReady(browser, page, errors, label) {
  await page.clock.runFor(3000);
  await until(page, () => window.__aoScene.stats().boot.state !== "fallback", "el fallback no terminó");
  const s = await stats(page);
  expect(JSON.stringify({ state: s.boot.state, source: s.boot.source, attempts: s.boot.attempts })
    === '{"state":"ready","source":"main","attempts":1}', `boot=${JSON.stringify(s.boot)}`);
  expect(s.meshReady === true, "meshReady=false");
  expect(!(await page.evaluate(() => document.querySelector(".voxel-empty[data-boot]") !== null)), "el aviso sigue en pantalla");
  await finish(page);
  const lod = (await stats(page)).lod;
  const normal = await baselineLod(browser);
  expect(lodSum(lod) === lodSum(normal), `lod=${JSON.stringify(lod)} (normal ${JSON.stringify(normal)})`);
  expect(!errors.length, errors.join("; "));
  return `${label}: aviso antes del reloj, boot=main/1 ("${s.boot.error}"), lod ${JSON.stringify(lod)} = normal ${JSON.stringify(normal)}, 0 pageerror`;
}

/** Hue (degrees) and saturation (0–1, HSL) of a computed `rgb(…)`/`rgba(…)` color. */
function hueSat(css) {
  const [r, g, b] = css.match(/[\d.]+/g).slice(0, 3).map((v) => Number(v) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d === 0) return { hue: 0, sat: 0 };
  const sat = d / (1 - Math.abs(2 * l - 1));
  const hue = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return { hue: (hue + 360) % 360, sat };
}

/**
 * What part (0 to 1) of the outline of each island is on screen and under no panel, team hubs too. A notice of the ones out of
 * sight does not count as a panel: it is small, and it is not what hides them. `framed`: under a panel too.
 */
const openShares = (page, framed = false) => page.evaluate((under) => {
  const through = document.head.appendChild(document.createElement("style")), out = {};
  through.textContent = ".voxel-away { pointer-events: none !important; }";
  for (const { id, hull } of window.__aoScene.silhouettes()) {
    const xs = hull.map((p) => p.x), ys = hull.map((p) => p.y), side = (x, y) => hull.map((a, k) => { const b = hull[(k + 1) % hull.length]; return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x); });
    const inside = (x, y) => { const s = side(x, y); return s.every((v) => v >= 0) || s.every((v) => v <= 0); };
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    let all = 0, free = 0;
    for (let i = 0; i < 48 && hull.length > 2; i++) for (let j = 0; j < 48; j++) {
      const x = left + (i + 0.5) / 48 * (right - left), y = top + (j + 0.5) / 48 * (bottom - top);
      if (!inside(x, y)) continue;
      all++;
      if (x >= 0 && y >= 0 && x < innerWidth && y < innerHeight && (under || document.elementFromPoint(x, y)?.id === "scene")) free++;
    }
    out[id] = all ? free / all : 0;
  }
  through.remove();
  return out;
}, framed);

/** The notices of the islands out of sight, as they are on the page, and what is wrong with them: over something, cut, without a name. */
const awayOf = (page) => page.evaluate(() => {
  const box = (el) => { const { left, top, right, bottom } = el.getBoundingClientRect(); return { left, top, right, bottom }; };
  const over = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
  const shown = [...document.querySelectorAll(".voxel-away")].filter((el) => !el.hidden && el.style.visibility !== "hidden" && el.offsetWidth > 0);
  const { groups, notices } = window.__aoScene.stats().away, bad = [];
  const panels = [...document.querySelectorAll(".voxel-corner, .voxel-tools, .voxel-sessions, .voxel-dialog, .voxel-history, .voxel-card, button.voxel-edge, .voxel-hint, #notices > *")].map((el) => [el.className || el.id, box(el)]).filter(([, b]) => b.right > b.left && b.bottom > b.top);
  const signs = window.__aoScene.stats().signs.map(({ id, box: b }) => [`cartel de ${id}`, b]);
  if (shown.length !== groups.length) bad.push(`${groups.length} grupos y ${shown.length} avisos`);
  for (const [i, el] of shown.entries()) {
    const mine = box(el), side = el.dataset.side;
    if (mine.left < 0 || mine.top < 0 || mine.right > innerWidth || mine.bottom > innerHeight) bad.push(`${side} fuera de la ventana`);
    for (const [name, other] of [...panels, ...signs, ...shown.slice(i + 1).map((e) => [`el de ${e.dataset.side}`, box(e)])]) if (over(mine, other)) bad.push(`${side} pisa ${name}`);
    if (el.tagName !== "BUTTON" || !el.getAttribute("aria-label")) bad.push(`${side} no es un botón con nombre`);
    const told = notices.find((n) => n.side === side);
    if (!told || Math.abs(told.box.right - mine.right) > 1.5 || Math.abs(told.box.bottom - mine.bottom) > 1.5) bad.push(`${side} no mide lo que se contó`);
  }
  return { bad, groups, notices: shown.map((el) => ({ side: el.dataset.side, state: el.dataset.state, level: el.dataset.level, label: el.getAttribute("aria-label"), box: box(el) })) };
});

/** `move.unstick-*`: from close to an island, straight ahead to the one nearest to it, going farther away each time the map stops. */
async function unstick(browser, way) {
  const notes = [];
  for (const session of [0, 1, 3]) {
    const { context, page, errors } = await viaje(browser, `&session=${session}&qa-ambient=0`);
    try {
      const camera = async () => (await stats(page)).camera, { recipes } = await stats(page), apart = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
      // the hubs are low and lonely: it is there that the map stops. Over a tall island the camera is already far, to be out of it
      const rest = recipes.filter((r) => r.agentId !== "main" && !r.agentId.startsWith("hub:"));
      const starts = [recipes.find((r) => r.agentId === "main"), ...recipes.filter((r) => r.agentId.startsWith("hub:")), ...rest.filter((_, i) => i % Math.ceil(rest.length / 3) === 0)];
      const acts = {
        wheel: [async () => {
          await page.mouse.move(320, 200);
          await page.mouse.down();
          await page.mouse.move(320, 350, { steps: 5 });
          await page.clock.runFor(120); // still: it is put down, not thrown
          await page.mouse.up();
          await page.clock.runFor(32);
        }, async (times) => { await wheel(page, 0, times * 100, { notch: true }); await page.clock.runFor(32); }],
        keys: [async () => {
          await page.keyboard.down("ArrowUp");
          await page.clock.runFor(350);
          await page.keyboard.up("ArrowUp");
          await page.clock.runFor(32);
        }, async (times) => { await page.keyboard.press(times > 0 ? "-" : "+"); await page.clock.runFor(32); }],
      };
      const [ahead, zoom] = acts[way];
      let stops = 0, most = 0, stopped = 0;
      for (const [i, from] of starts.entries()) {
        const next = recipes.filter((r) => r !== from).sort((a, b) => apart(a, from) - apart(b, from))[0], where = `sesión ${session}, desde ${from.agentId}${next ? ` a ${next.agentId}` : ""}`;
        const to = next ? [(next.x - from.x) / apart(next, from), (next.z - from.z) / apart(next, from)] : [0, -1];
        await page.focus("canvas#scene");
        await page.evaluate((view) => window.__aoScene.look(view), { target: [from.x, 0, from.z], azimuth: Math.atan2(-to[0], -to[1]) * 180 / Math.PI, elevation: [28, 50, 15][i % 3], distance: 15 });
        await page.clock.runFor(100);
        const gone = async () => { const { target } = await camera(); return (target[0] - from.x) * to[0] + (target[2] - from.z) * to[1]; };
        const box = (await camera()).area, end = next ? apart(next, from) - 5 : from.z - box.minZ - 0.1;
        /** Goes on until it stops; how far that was. */
        const push = async () => {
          const start = await gone();
          for (let k = 0, last = start; k < 60; k++) {
            await ahead();
            const now = await gone();
            if (now >= end || now - last < 0.02) return now - start;
            last = now;
          }
          throw new Check(`${where}: no se frena nunca`);
        };
        expect(await push() > 1, `${where}: no se movió de entrada`);
        let zooms = 0;
        for (; await gone() < end; zooms++) {
          const { distance } = await camera();
          expect(distance < 599, `${where}: del todo lejos, quedó a ${(await gone()).toFixed(1)} de ${end.toFixed(1)} bloques`);
          await zoom(1);
          const far = (await camera()).distance, went = await push();
          expect(far > distance * 1.02 && (went > 0.05 || await gone() >= end), `${where}: alejar de ${distance.toFixed(1)} a ${far.toFixed(1)} no la destrabó (avanzó ${went.toFixed(3)})`);
        }
        stopped += zooms > 0;
        expect((await inSight(page)).length > 0, `${where}: al llegar no hay ninguna isla en cuadro`);
        if (next) { // coming near again, it stays on the other one
          for (let k = 0, far = Infinity; k < 90; k++) { // until it is as near as it can be
            const { distance } = await camera();
            if (distance > far - 1e-3) break;
            far = distance;
            await zoom(-1);
          }
          const { target } = await camera(), here = [...recipes].sort((a, b) => apart(a, { x: target[0], z: target[2] }) - apart(b, { x: target[0], z: target[2] }))[0];
          expect(here !== from, `${where}: al acercar volvió a ${from.agentId}`);
        }
        stops += zooms;
        most = Math.max(most, zooms);
      }
      expect(stopped >= (session ? 2 : 1), `sesión ${session}: solo se frenó en ${stopped} de ${starts.length} viajes, no prueba nada`);
      expect(!errors.length, errors.join("; "));
      notes.push(`sesión ${session}: ${stopped} de ${starts.length} viajes frenados, ${stops} pasos de zoom, ${most} seguidos como mucho`);
    } finally { await context.close(); }
  }
  return notes.join("; ");
}

const allOn = () => { try { localStorage.setItem("ao.motion", JSON.stringify({ world: true, agents: true, autoOrbit: true })); } catch { /* ignore */ } };

// --- N7: the trip between sessions, on `?fixture=viaje` (scene alone: 0 Uno, 1 lod, 2 equipos, 3 grande) ---
const viaje = async (browser, query = "&session=1&qa-ambient=0", options = {}) => {
  const opened = await open(browser, { fixture: "viaje", query, at: 1, ...options });
  await settle(opened.page);
  return opened;
};
/** Steps the fake clock 16 ms at a time (paced in real time, so the async compiles can land) until `test(stats)`. */
async function stepUntil(page, test, why, limit = 500) {
  for (let i = 0; i < limit; i++) {
    const s = await stats(page);
    if (test(s)) return s;
    await page.clock.runFor(16);
    await sleep(4);
  }
  throw new Check(why);
}
/** Plays a trip out in 16 ms steps; returns what each step saw. */
async function fly(page, until = (s) => s.travel.phase === "idle") {
  const seen = [];
  for (let i = 0; i < 600; i++) {
    const s = await stats(page);
    seen.push({ phase: s.travel.phase, cover: s.travel.cover, swaps: s.travel.swaps, swapCover: s.travel.swapCover, frames: s.frames });
    if (seen.length > 1 && until(s)) return { seen, last: s };
    await page.clock.runFor(16);
    await sleep(4);
  }
  throw new Check("el viaje no terminó en 600 pasos");
}
const alignTo = async (page, ms) => {
  const now = await page.evaluate(() => Date.now());
  await page.clock.fastForward(ms - now);
};
const order = (seen) => seen.map((x) => x.phase).filter((p, i, all) => p !== all[i - 1]).join(">");
const worldOf = (s) => JSON.stringify(s.recipes.map(({ agentId, recipeId, x, z }) => [agentId, recipeId, x, z]).sort());

// --- cases ---
const cases = {
  async "ambient.on"(browser) {
    const { context, page, errors } = await open(browser);
    try {
      const s = await stats(page);
      expect(s.settled, "sin asentar");
      const d = await delta(page, 30000);
      const after = await stats(page);
      expect(d >= 239 && d <= 241, `frames +${d} en 30 s (esperado 240 ± 1)`);
      expect(after.ambientLive === true, `ambientLive=${after.ambientLive}`);
      expect(after.settled === true, "dejó de estar asentada con el ambiente");
      expect(!errors.length, errors.join("; "));
      return `frames +${d} en 30 s`;
    } finally { await context.close(); }
  },
  // A frame that throws: it is told once, tried again with longer waits, never with the window hidden, and the world goes on, on
  // screen: what breaks is the pass of the shadows, which draws somewhere else. `whole`: the same scene, that never failed.
  async "ambient.draw-error"(browser) {
    const { context, page } = await open(browser);
    const whole = await open(browser);
    try {
      const shot = async (p, at) => {
        await alignTo(p, T0 + at);
        await p.evaluate(() => window.__aoScene.redraw());
        await p.clock.runFor(250); // the middle of a step of the rest, not the edge of one
        return crypto.createHash("sha256").update(await p.screenshot({ animations: "disabled" })).digest("hex").slice(0, 12);
      };
      const told = [];
      page.on("console", (msg) => { if (msg.type() === "error") told.push(msg.text()); });
      const thrown = [];
      page.on("pageerror", (e) => thrown.push(String(e.message ?? e)));
      await page.evaluate(() => {
        const proto = WebGL2RenderingContext.prototype, clear = proto.clear;
        window.__broken = true;
        window.__tries = 0;
        proto.clear = function (...args) {
          if (window.__broken) { window.__tries++; throw new Error("cuadro roto a propósito"); }
          return clear.apply(this, args);
        };
      });
      const tries = () => page.evaluate(() => window.__tries);
      const at = (await stats(page)).frames;
      // one second at a time: an error that nobody catches also cuts what the clock was running
      for (let i = 0; i < 60; i++) await page.clock.runFor(1000).catch((e) => thrown.push(e.message));
      const failed = await tries();
      expect(failed >= 3 && failed <= 14, `${failed} intentos en 60 s`);
      expect((await stats(page)).frames === at, "contó un cuadro que no se dibujó");
      expect(told.length === 1 && !thrown.length, `consola: ${JSON.stringify(told)}; sin atajar: ${thrown.join("; ")}`);
      // asked for at every refresh, as with the camera moving
      for (let i = 0; i < 300; i++) {
        await page.evaluate(() => window.__aoScene.redraw());
        await page.clock.runFor(16);
      }
      expect((await tries()) - failed <= 2, `${(await tries()) - failed} intentos en 4,8 s de pedidos seguidos`);
      await page.evaluate(() => window.__aoScene.setMinimized(true));
      const before = await tries();
      await page.clock.runFor(30000);
      expect((await tries()) === before, "siguió intentando con la ventana minimizada");
      await page.evaluate(() => { window.__broken = false; window.__aoScene.setMinimized(false); });
      await page.clock.runFor(9000);
      const rate = await delta(page, 10000);
      expect(rate >= 79 && rate <= 81, `al arreglarse: ${rate} cuadros en 10 s (esperado 80 ± 1)`);
      // frames that are counted may still be drawn where nobody sees them
      const later = Math.ceil(((await page.evaluate(() => Date.now())) - T0) / 1000) * 1000 + 60000;
      const [one, two] = [await shot(whole.page, later), await shot(whole.page, later + 5000)];
      expect(one !== two, "la escena sana no cambia en 5 s: no hay qué comparar");
      const seen = [await shot(page, later), await shot(page, later + 5000)];
      expect(seen.join() === `${one},${two}`, `en pantalla no volvió el mundo: ${seen} (la escena sana, ${one},${two})`);
      return `${failed} intentos en 60 s, 1 aviso, y después ${rate / 10} cuadros/s, iguales en pantalla a los de una escena sana`;
    } finally {
      await context.close();
      await whole.context.close();
    }
  },
  // I5: another scale of Windows with the same size in CSS pixels: the canvas gets its pixels, and the camera does not move. The
  // window says no `resize`, so what is seen is what the scene listens to. Back to exactly 100 % is left out: there the emulation
  // does not tell any media query.
  async "ambient.scale"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const cdp = await context.newCDPSession(page);
      const seen = () => page.evaluate(() => { const c = document.getElementById("scene"); return { size: `${c.width}x${c.height}`, css: `${c.clientWidth}x${c.clientHeight}`, ratio: devicePixelRatio }; });
      let resized = 0;
      await page.exposeFunction("__resized", () => { resized++; });
      await page.evaluate(() => window.addEventListener("resize", () => window.__resized()));
      const camera = JSON.stringify((await stats(page)).camera.position);
      const notes = [];
      // up and down, twice: what listens has to go on listening. Over 125 % it stays in 1.25
      for (const [ratio, size] of [[1.25, "800x500"], [1.1, "704x440"], [1.5, "800x500"], [1.1, "704x440"]]) {
        const frames = (await stats(page)).frames;
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 640, height: 400, deviceScaleFactor: ratio, mobile: false });
        await cdp.send("Page.captureScreenshot"); // the media queries are looked at with a real frame, and the page is at rest
        await page.clock.runFor(500);
        const s = await seen();
        expect(Math.abs(s.ratio - ratio) < 1e-3 && s.css === "640x400", `la escala no cambió: ${JSON.stringify(s)}`);
        expect(s.size === size, `al ${ratio * 100} %: ${s.size} (esperado ${size})`);
        expect((await stats(page)).frames > frames, `al ${ratio * 100} % no volvió a dibujar`);
        notes.push(`${Math.round(ratio * 100)} % ${s.size}`);
      }
      expect(JSON.stringify((await stats(page)).camera.position) === camera, "la cámara se movió");
      expect(resized === 0, `la ventana avisó «resize» ${resized} veces: no se sabe quién ajustó el mundo`);
      expect(!errors.length, errors.join("; "));
      return `${notes.join(", ")}, sin «resize» de la ventana`;
    } finally { await context.close(); }
  },
  async "ambient.adaptive"(browser) {
    const { context, page } = await open(browser);
    try {
      await page.evaluate(() => window.__aoScene.setAmbient(24, true));
      await page.clock.runFor(16000);
      const idle = await delta(page, 1000);
      expect(idle >= 7 && idle <= 9, "reposo: " + idle + " cuadros/s");
      // Model a rAF timestamp older than the timer clock and record only actual draws.
      await page.evaluate(() => {
        const raf = window.requestAnimationFrame;
        const steps = [];
        let measuring = true;
        let frames = window.__aoScene.stats().frames;
        window.requestAnimationFrame = (callback) => raf.call(window, (at) => {
          callback(measuring ? at - 24 : at);
          if (!measuring) return;
          const s = window.__aoScene.stats();
          if (s.frames === frames) return;
          frames = s.frames;
          steps.push(Math.round(s.clocks.phase * 8));
        });
        window.__aoIdleTrace = {
          reset: () => { steps.length = 0; },
          finish: () => {
            measuring = false;
            window.requestAnimationFrame = raf;
            return steps;
          },
        };
      });
      await page.clock.runFor(200);
      await page.evaluate(() => window.__aoIdleTrace.reset());
      await page.clock.runFor(2000);
      const steps = await page.evaluate(() => window.__aoIdleTrace.finish());
      expect(steps.length >= 15 && steps.length <= 17, "rAF temprano: " + steps.length + " cuadros en 2 s");
      expect(steps.slice(1).every((step, i) => step - steps[i] === 1),
        "pasos repetidos o salteados con rAF temprano: " + steps.join(","));
      const beforeLabels = (await stats(page)).frames;
      await page.keyboard.press("F4");
      await page.clock.runFor(16);
      expect((await stats(page)).frames > beforeLabels, "la invalidación de etiquetas esperó al próximo paso");
      const labels = await delta(page, 1000);
      await page.keyboard.press("F4");
      expect(labels >= 7 && labels <= 10, "las etiquetas despertaron el ambiente: " + labels + " cuadros/s");

      await page.focus("canvas#scene");
      const before = (await stats(page)).frames;
      await page.keyboard.press("ArrowLeft");
      await page.clock.runFor(16);
      expect((await stats(page)).frames > before, "la tecla no dibujó en el siguiente rAF");
      await page.clock.runFor(13000);
      const active = await delta(page, 1000);
      expect(active >= 22 && active <= 26, "actividad reciente: " + active + " cuadros/s");
      await page.clock.runFor(1100);
      const after = await delta(page, 1000);
      expect(after >= 7 && after <= 9, "después de 15 s: " + after + " cuadros/s");

      await page.evaluate(() => window.__aoScene.setAmbient(6, true));
      const low = await delta(page, 2000);
      expect(low >= 11 && low <= 13, "ajuste de 6 fps: " + low + " cuadros en 2 s");
      await page.evaluate(() => window.__aoScene.setAmbient(24, true));
      const pair = await relayPair(page);
      const beforeEvent = (await stats(page)).frames;
      await page.evaluate((event) => window.__aoScene.relay(event), pair);
      await page.clock.runFor(16);
      expect((await stats(page)).frames > beforeEvent, "el relevo no dibujó en el siguiente rAF");
      const event = await delta(page, 400);
      expect(event >= 22, "relevo F10d: " + event + " cuadros en 400 ms");
      return [idle, steps.length, active, event].join("/") + " cuadros en reposo (1 s), rAF temprano (2 s), reciente (1 s) y relevo (400 ms)";
    } finally { await context.close(); }
  },
  async "ambient.manual-refresh"(browser) {
    const { context, page } = await open(browser);
    try {
      await page.evaluate(() => window.__aoScene.setAmbient(24, true));
      await page.clock.runFor(16000);
      await page.focus("canvas#scene");
      const before = (await stats(page)).frames;
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press("ArrowRight");
        await page.clock.runFor(16);
      }
      const keys = (await stats(page)).frames - before;
      expect(keys >= 27, "teclas: " + keys + " cuadros en 480 ms");
      const beforeDrag = (await stats(page)).frames;
      await drag(page, 200, 30);
      const dragged = (await stats(page)).frames - beforeDrag;
      const coast = await delta(page, 300);
      expect(dragged >= 27 && coast >= 16, "arrastre/inercia: " + dragged + "/" + coast + " cuadros en 480/300 ms");
      return "cuadros con teclas, arrastre e inercia " + [keys, dragged, coast].join("/");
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
      await page.mouse.down({ button: "right" });
      for (let i = 1; i <= 10; i++) {
        await page.mouse.move(320 + i * 20, 200);
        await page.clock.runFor(16);
      }
      await page.mouse.up({ button: "right" });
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
  // ADR 0058: the camera moves over the plan. What can be checked without a browser is in test-move.mjs; here, the real events.
  // AC6: 400 px of the left button carry the map in X and in Z and turn nothing; the right one, and Shift, turn and carry nothing.
  async "move.drag"(browser) {
    const { context, page } = await open(browser, { fixture: "lod", query: "&qa-ambient=0", at: 3000 });
    try {
      await settle(page);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.clock.runFor(2000);
      const notes = [], camera = async () => (await stats(page)).camera, home = await camera();
      // the overview of this world looks at a point under the sea: here it starts from the ground, as every gesture does
      const start = async () => {
        await page.evaluate((c) => window.__aoScene.look({ target: [0, 0, 0], azimuth: c.azimuth, elevation: c.elevation, distance: c.distance }), home);
        await page.clock.runFor(1000);
      };
      const middle = { x0: 640, y0: 400, steps: 20 };
      const same = (a, b, what) => {
        const off = { giro: turned(a.azimuth, b.azimuth), altura: Math.abs(a.elevation - b.elevation), distancia: Math.abs(a.distance - b.distance) };
        expect(Object.values(off).every((v) => v < 1e-3), `${what}: cambió ${JSON.stringify(off)} (tope 0,001)`);
      };
      for (const [px, py] of [[400, 0], [-400, 0], [0, 120], [0, -120], [150, 90]]) { // short of the limit of this world
        await start();
        const before = await camera(), ground = [...before.target];
        await page.mouse.move(middle.x0, middle.y0);
        await page.mouse.down();
        for (let i = 1; i <= 20; i++) { await page.mouse.move(640 + px * i / 20, 400 + py * i / 20); await page.clock.runFor(16); }
        const held = await camera(), at = fromMiddle(held, ground, 800);
        // one to one at the middle of the view; what comes down the screen is nearer, and goes a little faster
        expect(Math.hypot(at.x - px, at.y - py) < 8 + Math.abs(py) * 0.3, `${px},${py}: lo que estaba en el medio quedó a ${at.x.toFixed(0)},${at.y.toFixed(0)} px`);
        await page.mouse.up();
        await page.clock.runFor(3000);
        const after = await camera(), moved = sub3(after.target, before.target);
        expect(Math.abs(moved[0]) > 5 && Math.abs(moved[2]) > 5 && Math.abs(moved[1]) < 1e-6, `${px},${py}: el mapa fue ${moved.map((v) => v.toFixed(1))}`);
        same(held, before, `${px},${py}, al arrastrar`);
        same(after, before, `${px},${py}, al soltar`);
        // straight to a side, or straight ahead
        const right = cameraRight(before), side = dot3(moved, right), ahead = dot3(moved, [right[2], 0, -right[0]]);
        expect((!px || side * px < 0) && (!py || ahead * py > 0) && (px || Math.abs(side) < 1e-6) && (py || Math.abs(ahead) < 1e-6), `${px},${py}: fue ${side.toFixed(6)} a la derecha y ${ahead.toFixed(6)} adelante`);
        expect(!after.coasting, `${px},${py}: a los 3 s sigue deslizando`);
        notes.push(`${px},${py} → ${moved[0].toFixed(0)},${moved[2].toFixed(0)}`);
      }
      for (const how of [{ button: "right" }, { shift: true }]) {
        await start();
        const before = await camera();
        await dragWith(page, { ...middle, ...how, px: 200, py: 60 });
        await page.clock.runFor(4000);
        const after = await camera();
        expect(turned(after.azimuth, before.azimuth) > 5 && Math.abs(after.elevation - before.elevation) > 2, `${JSON.stringify(how)}: giró ${turned(after.azimuth, before.azimuth).toFixed(1)}°`);
        expect(Math.hypot(...sub3(after.target, before.target)) < 1e-6 && Math.abs(after.distance - before.distance) < 1e-3, `${JSON.stringify(how)}: movió el mapa o cambió la distancia`);
      }
      await page.evaluate(() => { document.addEventListener("contextmenu", (e) => { window.__contextmenu = e.defaultPrevented; }); });
      await page.mouse.click(640, 400, { button: "right" });
      expect(await page.evaluate(() => window.__contextmenu) === true, "el clic derecho abre el menú del navegador");
      return `${notes.join("; ")}; derecho y Mayús giran`;
    } finally { await context.close(); }
  },
  // AC7: with 25 islands, any of them gets to the middle from the overview: only dragging, only with two fingers, only with the keys.
  async "move.reach"(browser) {
    const W = 1670, H = 940, notes = [];
    const { context, page } = await viaje(browser, "&session=3&qa-ambient=0");
    try {
      await page.setViewportSize({ width: W, height: H });
      await sleep(300); // the size reaches the scene in real time
      await page.focus("canvas#scene");
      await page.keyboard.press("Home");
      await page.clock.runFor(2500);
      const { camera: home, recipes } = await stats(page), all = recipes.filter(({ agentId }) => !agentId.startsWith("hub:"));
      expect(home.mode === "overview" && all.length === 25, `modo ${home.mode}, ${all.length} islas`);
      const limit = (v, most) => Math.max(-most, Math.min(most, v));
      const ways = {
        arrastre: async (off) => {
          const x = limit(-off.x, W * 0.35), y = limit(-off.y, H * 0.3);
          await page.mouse.move(W / 2 - x / 2, H / 2 - y / 2);
          await page.mouse.down();
          await page.mouse.move(W / 2, H / 2);
          await page.mouse.move(W / 2 + x / 2, H / 2 + y / 2);
          await page.clock.runFor(120); // still: it is put down, not thrown
          await page.mouse.up();
        },
        "dos dedos": async (off) => {
          for (let i = 0; i < 10; i++) await wheel(page, Math.round(off.x / 10), Math.round(off.y / 10));
          await page.clock.runFor(200);
        },
        teclado: async (off) => {
          for (const [value, less, more] of [[off.x, "ArrowLeft", "ArrowRight"], [off.y, "KeyW", "KeyS"]]) {
            if (Math.abs(value) < 30) continue;
            const key = value < 0 ? less : more;
            await page.keyboard.down(key);
            await page.clock.runFor(Math.max(16, Math.round(Math.abs(value) / H * 1000)));
            await page.keyboard.up(key);
            await page.clock.runFor(80);
          }
        },
      };
      for (const [name, go] of Object.entries(ways)) {
        let most = 0;
        for (const { agentId, x, z } of all) {
          await page.evaluate((c) => window.__aoScene.look({ target: c.target, azimuth: c.azimuth, elevation: c.elevation, distance: c.distance }), home);
          let off, times = 0;
          for (; times < 15; times++) {
            off = fromMiddle((await stats(page)).camera, [x, 0, z], H);
            if (Math.abs(off.x) < W * 0.05 && Math.abs(off.y) < H * 0.05) break;
            await go(off);
          }
          expect(times < 15, `${name}: ${agentId} quedó a ${off.x.toFixed(0)},${off.y.toFixed(0)} px del medio`);
          const { camera } = await stats(page);
          expect(turned(camera.azimuth, home.azimuth) < 1e-3 && Math.abs(camera.elevation - home.elevation) < 1e-3, `${name}: giró al ir a ${agentId}`);
          most = Math.max(most, times);
        }
        notes.push(`${name} 25 de 25 (hasta ${most} gestos)`);
      }
      return notes.join(", ");
    } finally { await context.close(); }
  },
  // AC8 up close, with the density of N6: at the nearest zoom, step by step to each side, ahead and back, from four headings. Reduced
  // motion makes each press one step, at once. And from about 100 blocks, thrown to each side, there is still an island.
  async "move.clear"(browser) {
    const notes = [];
    for (const session of [0, 1, 3]) {
      const { context, page, errors } = await viaje(browser, `&session=${session}&qa-ambient=0`, { reducedMotion: "reduce" });
      try {
        await page.focus("canvas#scene");
        const { recipes } = await stats(page), pick = [recipes.find((r) => r.agentId === "main"), recipes.find((r) => r.agentId.startsWith("hub:")), recipes.at(-1)];
        const camera = async () => (await stats(page)).camera;
        let steps = 0, walked = 0;
        for (const { agentId, x, z } of new Set(pick.filter(Boolean))) for (let az = 0; az < 360; az += 90) {
          const where = `sesión ${session}, sobre ${agentId}, azimut ${az}`;
          for (const [to, back] of [["ArrowLeft", "ArrowRight"], ["ArrowUp", "ArrowDown"]]) {
            await page.evaluate((view) => window.__aoScene.look(view), { target: [x, 0, z], azimuth: az, elevation: 28, distance: 15 });
            let from = (await camera()).target;
            for (const [key, times] of [[to, 40], [back, 80], [to, 40]]) {
              for (let i = 0; i < 10; i++) await page.keyboard.press("+"); // the nearest, also after getting out of the way of an island
              from = (await camera()).target;
              for (let i = 1; i <= times; i++) {
                await page.keyboard.press(key);
                const now = await camera();
                expect(now.colliding === 0 && now.astray < 1e-6, `${where}: con ${key} ${i}, dentro de ${now.colliding} islas y a ${now.astray} del límite`);
                walked += Math.hypot(...sub3(now.target, from));
                from = now.target;
                steps++;
              }
            }
          }
          for (const side of [1, -1]) {
            await page.evaluate((view) => window.__aoScene.look(view), { target: [x, 0, z], azimuth: az, elevation: 28, distance: 100 });
            const now = await camera(), right = cameraRight(now);
            await page.evaluate(([tx, tz]) => window.__aoScene.panTo(tx, tz), [now.target[0] + side * right[0] * 1000, now.target[2] + side * right[2] * 1000]);
            await page.clock.runFor(100);
            expect((await camera()).astray < 1e-6 && (await inSight(page)).length > 0, `${where}, lado ${side}, a 100 bloques: ninguna isla en cuadro`);
          }
        }
        expect(walked / steps > 0.3, `sesión ${session}: ${(walked / steps).toFixed(2)} bloques por paso, no prueba nada`);
        expect(!errors.length, errors.join("; "));
        notes.push(`sesión ${session}: ${steps} pasos, ${(walked / steps).toFixed(1)} bloques cada uno`);
      } finally { await context.close(); }
    }
    return `${notes.join(", ")}; siempre fuera de las islas`;
  },
  // Up close the map stops at the edge of the island, and going farther away always lets it go on the same way, to the next one: with
  // the drag and the wheel, and from the keyboard. With one island there is no other: it goes on until 40 blocks past its edge.
  async "move.unstick-wheel"(browser) { return unstick(browser, "wheel"); },
  async "move.unstick-keys"(browser) { return unstick(browser, "keys"); },
  // AC8: whatever is done to it, there are blocks of some island in the frame. With 1, 12 and 25 islands, near, far and turned.
  async "move.sight"(browser) {
    const notes = [];
    for (const session of [0, 1, 3]) {
      const { context, page, errors } = await viaje(browser, `&session=${session}&qa-ambient=0`);
      try {
        let views = 0;
        const look = async (what) => {
          await page.clock.runFor(32);
          const seen = await inSight(page), { camera } = await stats(page);
          views++;
          expect(camera.astray < 1e-6 && camera.colliding === 0, `sesión ${session}, ${what}: fuera de lugar ${camera.astray}, dentro de ${camera.colliding} islas`);
          expect(seen.length > 0, `sesión ${session}, ${what}: ninguna isla en cuadro (mira ${camera.target.map((v) => v.toFixed(0))}, distancia ${camera.distance.toFixed(0)}, altura ${camera.elevation.toFixed(0)}, azimut ${camera.azimuth.toFixed(0)})`);
        };
        const throwIt = async (x, y) => { // the pointer goes far out of the window
          await page.mouse.move(320, 200);
          await page.mouse.down();
          await page.evaluate(([dx, dy]) => {
            for (const k of [0.01, 0.5, 1]) document.querySelector("canvas#scene").dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", buttons: 1, clientX: 320 + dx * k, clientY: 200 + dy * k, bubbles: true }));
          }, [x, y]);
          await page.mouse.up();
        };
        const sides = [["derecha", 250, 0], ["izquierda", -250, 0], ["abajo", 0, 150], ["arriba", 0, -150]];
        for (const [name, x, y] of sides) {
          for (let i = 0; i < 200; i++) {
            await page.mouse.move(320, 200);
            await page.mouse.down();
            await page.mouse.move(320 + x, 200 + y, { steps: 2 });
            await page.mouse.up();
            if (i % 40 === 39) await look(`${i + 1} arrastres hacia ${name}`);
          }
          await throwIt(x * 20, y * 33); // 5,000 px
          await look(`salto de 5.000 px hacia ${name}`);
          await page.clock.runFor(1500);
          await look(`después del salto hacia ${name}`);
          // there, all the way in, turning, and pushing on
          for (let i = 0; i < 60; i++) {
            await wheel(page, 0, -100, { notch: true });
            if (i % 6 === 5) await look(`acercando al borde de ${name}`);
          }
          for (let i = 0; i < 6; i++) {
            await dragWith(page, { button: "right", px: 130, py: i % 2 ? 90 : -90 });
            await look(`girando cerca, al borde de ${name}`);
            await dragWith(page, { px: x, py: y });
            await look(`empujando de cerca hacia ${name}`);
          }
          for (let i = 0; i < 60; i++) await wheel(page, 0, 100, { notch: true });
          await look(`lejos, al borde de ${name}`);
        }
        expect(!errors.length, errors.join("; "));
        notes.push(`sesión ${session}: ${views} vistas`);
      } finally { await context.close(); }
    }
    return notes.join(", ");
  },
  async "move.keys"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await nobodySpeaks(page);
      await overMain(page);
      const camera = async () => (await stats(page)).camera, at = async () => (await camera()).target;
      for (let i = 0; i < 3; i++) await page.keyboard.press("+"); // far from the limit for what the keys move here
      await page.clock.runFor(100);
      const notes = [];
      await page.evaluate(() => {
        const raf = window.requestAnimationFrame, log = [];
        let frames = window.__aoScene.stats().frames;
        window.requestAnimationFrame = (callback) => raf.call(window, (at) => {
          callback(at);
          const s = window.__aoScene.stats();
          if (s.frames !== frames) log.push([at, ...s.camera.target, s.camera.azimuth, s.camera.elevation]);
          frames = s.frames;
        });
        window.__aoTake = () => log.splice(0);
      });
      // held, it goes at the same speed in every frame; let go, it stops there
      for (const [key, side, ahead] of [["ArrowRight", 1, 0], ["ArrowLeft", -1, 0], ["ArrowUp", 0, 1], ["ArrowDown", 0, -1], ["KeyD", 1, 0], ["KeyA", -1, 0], ["KeyW", 0, 1], ["KeyS", 0, -1]]) {
        await overMain(page);
        const start = await camera(), right = cameraRight(start), forward = [right[2], 0, -right[0]];
        await page.evaluate(() => window.__aoTake());
        await page.keyboard.down(key);
        await page.clock.runFor(130);
        await page.keyboard.up(key);
        const log = await page.evaluate(() => window.__aoTake());
        const steps = log.slice(1).map(([t, ...p], i) => Math.hypot(...sub3(p, log[i].slice(1))) / (t - log[i][0])), want = keyStep(start, 1)[side ? "side" : "ahead"];
        const end = await camera(), moved = sub3(end.target, start.target);
        await page.clock.runFor(1000);
        const later = await camera();
        expect(dot3(moved, right) * side >= 0 && dot3(moved, forward) * ahead >= 0 && Math.abs(side ? dot3(moved, forward) : dot3(moved, right)) < 1e-6 && Math.hypot(...moved) > 5, `${key}: fue ${moved.map((v) => v.toFixed(1))}`);
        expect(steps.length >= 6 && steps.every((v) => Math.abs(v - want) < 0.01 * want), `${key} no va a ${want.toFixed(3)} bloques por ms: ${steps.map((v) => v.toFixed(3)).join(" ")}`);
        expect(Math.hypot(...sub3(later.target, end.target)) < 1e-9 && later.keys === 0, `${key}: siguió ${Math.hypot(...sub3(later.target, end.target)).toFixed(3)} después de soltar`);
        expect(turned(end.azimuth, start.azimuth) < 1e-6 && Math.abs(end.elevation - start.elevation) < 1e-6 && Math.abs(end.distance - start.distance) < 1e-6, `${key} giró`);
      }
      // the shortest press moves a little, and the key that repeats does not start it again
      await overMain(page);
      let before = await camera();
      await page.keyboard.press("ArrowRight");
      await page.clock.runFor(500);
      const tap = Math.hypot(...sub3(await at(), before.target));
      expect(tap > 1 && tap < before.distance * 0.1, `un toque movió ${tap.toFixed(2)}`);
      notes.push(`un toque, ${tap.toFixed(1)} bloques`);
      // with Shift it turns, also when Shift is let go right after
      for (const [press, what] of [["Shift+ArrowLeft", "azimuth"], ["Shift+ArrowUp", "elevation"], ["Shift+KeyD", "azimuth"]]) {
        before = await camera();
        await page.keyboard.press(press);
        await page.clock.runFor(500);
        const after = await camera();
        expect(Math.abs(after[what] - before[what]) > 1 && Math.hypot(...sub3(after.target, before.target)) < 1e-6, `${press}: ${what} ${before[what].toFixed(1)}→${after[what].toFixed(1)}, movió ${Math.hypot(...sub3(after.target, before.target)).toFixed(3)}`);
      }
      // and at its own speed, a quarter of a turn in a second (half of that up and down), without moving anything else
      for (const [key, at, rate] of [["ArrowLeft", 4, 0.09], ["ArrowRight", 4, 0.09], ["ArrowUp", 5, 0.045], ["ArrowDown", 5, 0.045]]) {
        before = await camera();
        await page.evaluate(() => window.__aoTake());
        await page.keyboard.down("Shift");
        await page.keyboard.down(key);
        await page.clock.runFor(130);
        await page.keyboard.up(key);
        await page.keyboard.up("Shift");
        const log = await page.evaluate(() => window.__aoTake()), after = await camera(), other = at === 4 ? "elevation" : "azimuth";
        const steps = log.slice(1).map((row, i) => turned(row[at], log[i][at]) / (row[0] - log[i][0]));
        expect(steps.length >= 6 && steps.every((v) => Math.abs(v - rate) < 0.01 * rate), `Mayús+${key} no gira a ${rate}° por ms: ${steps.map((v) => v.toFixed(4)).join(" ")}`);
        expect(Math.hypot(...sub3(after.target, before.target)) < 1e-6 && Math.abs(after.distance - before.distance) < 1e-6 && Math.abs(after[other] - before[other]) < 1e-6, `Mayús+${key} movió, acercó o giró para otro lado`);
      }
      // zoom and Home as always, with Shift too
      for (const [press, times] of [["+", 1 / 1.12], ["Shift++", 1 / 1.12], ["-", 1.12]]) {
        before = await camera();
        await page.keyboard.press(press);
        await page.clock.runFor(16);
        const after = await camera();
        expect(Math.abs(after.distance - before.distance * times) < 1e-6 && Math.hypot(...sub3(after.target, before.target)) < 1e-9, `${press}: distancia ${before.distance}→${after.distance}, movió ${Math.hypot(...sub3(after.target, before.target))}`);
      }
      before = await camera();
      await page.keyboard.press("Shift+Home");
      expect((await camera()).flying && Math.hypot(...sub3(await at(), before.target)) < 1e-6, "Mayús+Inicio no voló como Inicio");
      await page.clock.runFor(2000);
      await overMain(page);
      // the shortcuts of the app and what is written are not of the camera: one by one, to know which
      const world = () => page.evaluate(() => window.__ao.world().sessionId), here = await world();
      const quiet = async (what) => {
        await page.clock.runFor(500);
        const s = await stats(page);
        expect(await world() === here && s.travel.phase === "idle", `${what}: se fue a otro proyecto`);
        expect(Math.hypot(...sub3(s.camera.target, before.target)) < 1e-9 && Math.hypot(...sub3(s.camera.position, before.position)) < 1e-9 && s.camera.keys === 0,
          `${what} movió la cámara: ${Math.hypot(...sub3(s.camera.position, before.position)).toFixed(3)} bloques, ${s.camera.keys} teclas`);
      };
      before = await camera();
      // Ctrl+right has nowhere to go here: the only other project of `islas` is to the left
      for (const press of ["Control+ArrowRight", "Control+ArrowUp", "Control+KeyA", "Alt+KeyW", "Meta+KeyD"]) { await page.keyboard.press(press); await quiet(press); }
      await page.evaluate(() => {
        const field = document.createElement("textarea");
        field.id = "probe";
        field.style.cssText = "position:fixed;left:0;top:0;z-index:99";
        document.body.append(field);
        field.focus();
      });
      for (const letter of "wasd WASD") { await page.keyboard.type(letter); await quiet(`escribir «${letter}»`); }
      for (const press of ["ArrowLeft", "ArrowUp", "Shift+ArrowLeft", "Home", "End", "+", "Backspace", "Control+ArrowLeft", "Control+ArrowRight"]) { await page.keyboard.press(press); await quiet(`${press} en un campo`); }
      expect(await page.evaluate(() => document.querySelector("#probe").value) === "wasd WASD", "la cámara se quedó con lo que se escribe");
      // a key that was down before going to the field does not go on
      await page.focus("canvas#scene");
      await page.keyboard.down("KeyD");
      await page.clock.runFor(100);
      await page.focus("#probe");
      await page.clock.runFor(100);
      before = await camera();
      await quiet("una tecla apretada al pasar a un campo");
      await page.keyboard.up("KeyD");
      await page.evaluate(() => document.querySelector("#probe").remove());
      const label = await page.evaluate(() => document.querySelector("canvas#scene").getAttribute("aria-label"));
      expect(["Flechas o WASD para mover", "Mayús+flechas para girar", "Inicio", "Arrastrar mueve"].every((text) => label.includes(text)), `aria-label=${label}`);
      // and Ctrl+left travels to that project (N7): the view changes because the world does, and no key is left held
      await page.focus("canvas#scene");
      await page.keyboard.press("Control+ArrowLeft");
      await page.clock.runFor(100);
      expect((await camera()).keys === 0, "Ctrl+← deja una tecla apretada");
      for (let i = 0; i < 100 && await world() === here; i++) { await page.clock.runFor(100); await sleep(10); }
      expect(await world() !== here, "Ctrl+← no fue al proyecto de la izquierda");
      return `ocho teclas parejas y sin seguir al soltar; ${notes.join(", ")}; atajos y campos intactos`;
    } finally { await context.close(); }
  },
  // Whatever moves the camera is seen at the next refresh, with nothing drawing before (no ambient) and from the rest of ADR 0065.
  async "move.wake"(browser) {
    const notes = [];
    for (const [name, query] of [["sin ambiente", "&qa-ambient=0"], ["en reposo", ""]]) {
      const { context, page } = await open(browser, { query });
      try {
        await page.focus("canvas#scene");
        const acts = {
          "→": () => page.keyboard.down("ArrowRight"), "D": () => page.keyboard.down("KeyD"), "Mayús+←": async () => { await page.keyboard.down("Shift"); await page.keyboard.down("ArrowLeft"); },
          "Mayús+↑": async () => { await page.keyboard.down("Shift"); await page.keyboard.down("ArrowUp"); }, "+": () => page.keyboard.press("+"), "Inicio": () => page.keyboard.press("Home"),
          "dos dedos": () => wheel(page, 12, 5), "la rueda": () => wheel(page, 0, -100, { notch: true }),
        };
        for (const [what, act] of Object.entries(acts)) {
          await page.clock.runFor(16000);
          const idle = await delta(page, 1000), before = await stats(page);
          expect(query ? idle === 0 : idle >= 7 && idle <= 9, `${name}, antes de ${what}: ${idle} cuadros en un segundo`);
          await act();
          await page.clock.runFor(17); // one refresh
          const after = await stats(page), went = Math.hypot(...sub3(after.camera.position, before.camera.position));
          for (const key of ["ArrowRight", "KeyD", "ArrowLeft", "ArrowUp", "Shift"]) await page.keyboard.up(key);
          expect(after.frames > before.frames && went > 0, `${name}, ${what}: en el cuadro siguiente dibujó ${after.frames - before.frames} y la cámara fue ${went}`);
        }
        notes.push(`${name}: ${Object.keys(acts).length} gestos`);
      } finally { await context.close(); }
    }
    return `${notes.join("; ")}, todos en el cuadro siguiente`;
  },
  // Nothing goes on after the gesture: not the glide, nor a key whose release never came.
  async "move.loops"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.focus("canvas#scene");
      const notes = [], down = async (...keys) => { for (const key of keys) await page.keyboard.down(key); await page.clock.runFor(200); };
      const release = async (...keys) => { for (const key of keys) await page.keyboard.up(key); };
      const cases = {
        "arrastre soltado en movimiento": () => dragWith(page, { px: 200, steps: 8 }),
        "arrastre contra el límite": async () => { for (let i = 0; i < 4; i++) await dragWith(page, { px: 600, x0: 20, steps: 8 }); },
        "botón soltado fuera de la vista": async () => {
          await page.mouse.move(320, 200);
          await page.mouse.down();
          await page.mouse.move(380, 200, { steps: 3 });
          await page.evaluate(() => window.dispatchEvent(new Event("blur")));
          await page.mouse.up();
        },
        "dos dedos": async () => { for (let i = 0; i < 6; i++) await wheel(page, 9, 14); },
        "tecla soltada": async () => { await down("ArrowRight"); await release("ArrowRight"); },
        "tecla apretada al perder el foco": async () => { await down("ArrowRight"); await page.evaluate(() => document.querySelector("canvas#scene").blur()); },
        "tecla apretada al irse a otra ventana": async () => { await down("KeyW"); await page.evaluate(() => window.dispatchEvent(new Event("blur"))); },
        "tecla apretada al minimizar": async () => { await down("KeyS"); await page.evaluate(() => { window.__aoScene.setMinimized(true); window.__aoScene.setMinimized(false); }); },
        "dos teclas opuestas": () => down("ArrowLeft", "ArrowRight"),
        "tecla y Ctrl": async () => { await down("ArrowUp"); await page.keyboard.press("Control"); },
      };
      for (const [name, act] of Object.entries(cases)) {
        await page.focus("canvas#scene");
        await overMain(page);
        const from = (await stats(page)).camera.target;
        await act();
        const moved = Math.hypot(...sub3((await stats(page)).camera.target, from));
        await page.clock.runFor(3000);
        const s = await stats(page), frames = await delta(page, 10000), after = (await stats(page)).camera, both = name === "dos teclas opuestas";
        // two opposite keys still down are the hand of the person: nothing moves nor draws, and letting go of one the other goes on
        expect(s.camera.keys === (both ? 2 : 0), `${name}: quedan ${s.camera.keys} teclas apretadas`);
        expect(frames === 0 && !s.camera.coasting && !s.camera.flying && s.settled === !both, `${name}: ${frames} cuadros en 10 s, deslizando ${s.camera.coasting}, asentada ${s.settled}`);
        if (both) {
          await release("ArrowLeft");
          await page.clock.runFor(200);
          const right = cameraRight(after), went = dot3(sub3((await stats(page)).camera.target, after.target), right);
          expect(went > 1, `${name}: al soltar una, la otra movió ${went.toFixed(2)}`);
        }
        await release("ArrowLeft", "ArrowRight", "ArrowUp", "KeyW", "KeyS");
        await page.clock.runFor(200);
        const end = await stats(page);
        expect(end.camera.keys === 0 && end.settled, `${name}: al soltar todo quedan ${end.camera.keys} teclas, asentada ${end.settled}`);
        expect(Math.hypot(...sub3(after.target, s.camera.target)) < 1e-9, `${name}: siguió moviéndose`);
        expect(both ? moved < 1e-9 : moved > 0.5, `${name}: no se movió, así que no prueba nada`);
        notes.push(name);
      }
      return `${notes.length} finales, 0 cuadros después`;
    } finally { await context.close(); }
  },
  // The wheel of a mouse zooms, two fingers carry the map, and a pinch zooms: with the real camera behind.
  async "move.wheel"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await nobodySpeaks(page);
      await overMain(page);
      const camera = async () => (await stats(page)).camera, notes = [];
      const run = async (events, options) => {
        await page.clock.runFor(1000);
        const before = await camera();
        for (const [x, y] of events) { await wheel(page, x, y, options); await page.clock.runFor(16); }
        await page.clock.runFor(500);
        const after = await camera(), moved = sub3(after.target, before.target), right = cameraRight(before);
        return { zoom: after.distance / before.distance, seen: carried(before, after, 400), side: dot3(moved, right), ahead: dot3(moved, [right[2], 0, -right[0]]), turned: turned(after.azimuth, before.azimuth) };
      };
      // by what is seen: the first gesture brings the target down to the ground, and what was in the middle stays there
      const near = await run([[0, -100], [0, -100], [0, -100]], { notch: true }), far = await run([[0, 100], [0, 100]], { notch: true });
      expect(near.zoom < 0.9 && far.zoom > 1.05 && Math.max(near.seen, far.seen) < 0.01 && Math.max(near.turned, far.turned) < 1e-6, `rueda: ${JSON.stringify([near, far])}`);
      expect(Math.hypot(far.side, far.ahead) < 1e-6, `rueda, con la mira ya en el suelo: ${JSON.stringify(far)}`);
      notes.push(`rueda: el medio se corre ${near.seen.toFixed(4)} px (la mira, ${Math.hypot(near.side, near.ahead).toFixed(0)} bloques)`);
      for (const [name, events, side, ahead] of [["a la derecha", [[3, 0], [12, 1], [20, 0], [4, 0]], 1, 0], ["hacia abajo", [[0, 2], [0, 11], [0, 30], [0, 6]], 0, -1], ["en diagonal", [[-3, -4], [-14, -18], [-9, -9]], -1, 1]]) {
        await overMain(page); // each one from the same place: the ones before may leave it at the limit, where the map slides along the edge
        const got = await run(events);
        expect(Math.abs(got.zoom - 1) < 1e-6 && got.turned < 1e-6 && got.seen > 10, `dos dedos ${name}: ${JSON.stringify(got)}`);
        expect((side ? got.side * side > 1 : Math.abs(got.side) < 1e-6) && (ahead ? got.ahead * ahead > 1 : Math.abs(got.ahead) < 4), `dos dedos ${name}: ${JSON.stringify(got)}`);
        notes.push(`${name} ${got.side.toFixed(0)}/${got.ahead.toFixed(0)}`);
      }
      const pinch = await run([[0, -3], [0, -6], [0, -5]], { ctrl: true });
      expect(pinch.zoom < 0.95 && pinch.seen < 0.01 && Math.hypot(pinch.side, pinch.ahead) < 1e-6, `pellizco: ${JSON.stringify(pinch)}`);
      // the page itself neither scrolls nor grows
      const eaten = await page.evaluate(() => [[0, 9, false], [0, 100, false], [0, 9, true]].map(([deltaX, deltaY, ctrlKey]) => {
        const event = new WheelEvent("wheel", { deltaX, deltaY, ctrlKey, bubbles: true, cancelable: true });
        document.querySelector("canvas#scene").dispatchEvent(event);
        return event.defaultPrevented;
      }));
      expect(eaten.every(Boolean), `la página se queda con ${eaten}`);
      // what this browser gives for its own wheel, to know that the simulated one is alike
      await page.evaluate(() => window.addEventListener("wheel", (e) => { window.__real = [e.deltaY, e.wheelDeltaY, e.deltaMode]; }, { once: true, capture: true }));
      const distance = (await camera()).distance;
      await page.mouse.move(320, 200);
      await page.mouse.wheel(0, 240);
      await sleep(100);
      await page.clock.runFor(100);
      notes.push(`rueda del navegador ${JSON.stringify(await page.evaluate(() => window.__real))} ×${((await camera()).distance / distance).toFixed(3)}`);
      return notes.join("; ");
    } finally { await context.close(); }
  },
  // ADR 0058: «Rueda y dos dedos». Automático: a wheel zooms, a fine one too, and two fingers carry the map. Siempre acercar: what goes up
  // or down zooms, whatever it comes from. It holds at once, is kept, and takes nothing else with it.
  async "move.wheel-option"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0" });
    const notes = [];
    try {
      const camera = async () => (await stats(page)).camera;
      const pressed = () => page.locator("#view li.owheel button").evaluateAll((all) => all.map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`).join());
      const kept = () => page.evaluate(() => localStorage.getItem("ao.wheel"));
      /** A gesture event by event: how much it zooms and how far it carries the map, and that no event does much more than the others of its size. */
      const run = async (what, events) => {
        await nobodySpeaks(page); // the ones before may have left it as far as it goes
        await overMain(page);
        await wheel(page, 0.01, 0); // the first gesture brings the target to the ground, and its distance is another one
        await page.clock.runFor(600);
        const before = await camera();
        let last = before, zoomed = 0, moved = 0;
        for (const [dx, dy, options] of events) {
          await wheel(page, dx, dy, options);
          await page.clock.runFor(16);
          const now = await camera(), px = carried(last, now, 400), times = Math.abs(Math.log(now.distance / last.distance));
          expect(px <= Math.hypot(dx, dy) * 1.4 + 0.5 && times <= Math.hypot(dx, dy) * (options?.ctrl ? 6e-3 : 6e-4) + 1e-6, `${what}: con ${dx},${dy} se corre ${px.toFixed(1)} px y acerca ×${Math.exp(times).toFixed(3)}: un salto`);
          if (times > 1e-6) zoomed++;
          if (px > 0.05) moved++;
          last = now;
        }
        await page.clock.runFor(600);
        const after = await camera();
        expect(carried(last, after, 400) < 0.01 && Math.abs(after.distance - last.distance) < 1e-6 && turned(after.azimuth, before.azimuth) < 1e-6, `${what}: al terminar sigue`);
        expect(!zoomed || !moved, `${what}: ${zoomed} eventos acercan y ${moved} mueven`);
        return zoomed ? "acerca" : moved ? "mueve" : "nada";
      };
      const fine = [15, 15, 30, 45, 30, 15].map((units) => [0, units / 1.2, { units }]), slide = [2, 5, 12, 26, 40, 30, 14, 6, 2, 1];
      const gestures = {
        rueda: [[0, 100, { notch: true }], [0, 100, { notch: true }], [0, 100, { notch: true }]],
        "rueda fina": fine,
        "dos dedos": slide.map((v) => [0, v]),
        "de costado": slide.map((v) => [v, 0]),
        pellizco: [[0, 3, { ctrl: true }], [0, 6, { ctrl: true }], [0, 4, { ctrl: true }]],
      };
      const all = async (what, twoFingers) => {
        const want = { rueda: "acerca", "rueda fina": "acerca", "dos dedos": twoFingers, "de costado": "mueve", pellizco: "acerca" };
        for (const [name, events] of Object.entries(gestures)) {
          const got = await run(`${what}, ${name}`, events);
          expect(got === want[name], `${what}: ${name} ${got}, y tenía que ser «${want[name]}»`);
        }
        // what is not of the wheel does the same
        await overMain(page);
        for (const button of ["left", "right"]) {
          const a = await camera();
          await dragWith(page, { button, px: 120 });
          await page.clock.runFor(3000);
          const b = await camera(), turn = turned(a.azimuth, b.azimuth), px = carried(a, b, 400);
          expect(button === "right" ? turn > 10 && px < 0.5 : turn < 1e-3 && px > 60, `${what}: el botón ${button} giró ${turn.toFixed(2)}° y corrió ${px.toFixed(1)} px`);
        }
        const a = await camera();
        await page.keyboard.press("ArrowRight");
        await page.clock.runFor(500);
        expect(carried(a, await camera(), 400) > 5, `${what}: la flecha no mueve`);
      };
      const choose = async (action) => {
        await openOptions(page);
        await page.locator(`#view button[data-wheel="${action}"]`).focus();
        await page.keyboard.press("Enter");
        await page.clock.runFor(500);
        expect(await page.evaluate(() => document.activeElement?.dataset.wheel) === action, "al elegir, el foco se fue del botón");
        const row = await pressed(), text = await page.locator('#view [data-card="graficos"]').innerText();
        await page.keyboard.press("Escape");
        await page.clock.runFor(500);
        await page.focus("canvas#scene");
        return { row, text };
      };
      await openOptions(page);
      expect(await pressed() === "Automático:true,Siempre acercar:false", `de entrada: ${await pressed()}`);
      expect((await page.locator("#view li.owheel").innerText()).includes("Rueda y dos dedos:"), "la fila no dice qué es");
      if (process.env.TEST_AMBIENT_OUT) await page.locator('#view [data-card="graficos"]').screenshot({ path: path.join(process.env.TEST_AMBIENT_OUT, "opciones-rueda.png") });
      await page.keyboard.press("Escape");
      await page.clock.runFor(500);
      await page.focus("canvas#scene");
      expect(await kept() === null, "guardó algo sin elegir nada");
      await all("automático", "mueve");
      const zoom = await choose("zoom");
      expect(zoom.row === "Automático:false,Siempre acercar:true" && zoom.text.includes("dos dedos hacia arriba o abajo acercan"), `al elegir: ${zoom.row}; ${zoom.text}`);
      await all("siempre acercar", "acerca");
      expect(await kept() === "zoom", `guardado: ${await kept()}`);
      await reload(page);
      await finish(page);
      await page.focus("canvas#scene");
      await all("al reabrir", "acerca");
      const auto = await choose("auto");
      expect(auto.row === "Automático:true,Siempre acercar:false" && auto.text.includes("dos dedos mueven"), `de vuelta: ${auto.row}`);
      expect(await run("de vuelta en automático", gestures["dos dedos"]) === "mueve" && await kept() === "auto", "de vuelta en automático, dos dedos no mueven");
      expect(!errors.length, errors.join("; "));
      notes.push("los dos modos, con teclado y al reabrir");
    } finally { await context.close(); }
    const inits = {
      "valor roto": () => { try { localStorage.setItem("ao.wheel", "{mal"); localStorage.setItem("ao.drag", "turn"); localStorage.setItem("ao.motion", '{"world":false}'); } catch { /* ignore */ } },
      "sin permiso": () => { Object.defineProperty(window, "localStorage", { get() { throw new Error("sin permiso"); } }); },
    };
    for (const [name, init] of Object.entries(inits)) {
      const other = await open(browser, { query: "&qa-ambient=0", init });
      try {
        await overMain(other.page);
        await wheel(other.page, 0.01, 0);
        await other.page.clock.runFor(600);
        const camera = async () => (await stats(other.page)).camera, a = await camera();
        for (const v of [4, 12, 20]) { await wheel(other.page, 0, v); await other.page.clock.runFor(16); }
        const b = await camera();
        expect(Math.abs(a.distance - b.distance) < 1e-6 && carried(a, b, 400) > 5, `${name}: dos dedos no mueven`);
        await dragWith(other.page, { px: 120 });
        await other.page.clock.runFor(3000);
        const turn = turned((await camera()).azimuth, b.azimuth), broken = name === "valor roto";
        expect(broken ? turn > 10 : turn < 1e-3, `${name}: el arrastre giró ${turn.toFixed(1)}°`);
        expect((await stats(other.page)).motion.prefs.world === !broken, `${name}: cambió la animación`);
        expect(!other.errors.length, `${name}: ${other.errors.join("; ")}`);
        notes.push(name);
      } finally { await other.context.close(); }
    }
    return notes.join("; ");
  },
  // AC10: after moving it by hand, a minute of others speaking moves nothing. Home and a double click on the sky go back.
  async "move.stays"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const ids = await page.evaluate(() => ["main", ...window.__ao.world().islands.map((i) => i.agentId)]);
      const camera = async () => (await stats(page)).camera, notes = [];
      const same = (a, b) => Math.hypot(...sub3(a.target, b.target)) < 1e-9 && Math.hypot(...sub3(a.position, b.position)) < 1e-9;
      const talk = async (ms, name) => {
        const before = await camera();
        for (let t = 0; t < ms; t += 2000) {
          await page.evaluate((id) => window.__aoScene.focus(id), ids[(t / 2000) % ids.length]);
          await page.clock.runFor(2000);
          const now = await camera();
          expect(same(now, before) && !now.flying, `${name}: a los ${t + 2000} ms la cámara se movió sola`);
        }
      };
      const ways = {
        arrastrar: () => dragWith(page, { px: 120, py: 40 }),
        girar: () => dragWith(page, { button: "right", px: 80 }),
        rueda: () => wheel(page, 0, -100, { notch: true }),
        "dos dedos": async () => { for (let i = 0; i < 4; i++) await wheel(page, 20, 9); },
        teclas: () => page.keyboard.press("ArrowRight"),
      };
      for (const [name, act] of Object.entries(ways)) {
        await nobodySpeaks(page);
        await act();
        await page.clock.runFor(4000);
        expect((await camera()).mode === "manual", `${name}: modo ${(await camera()).mode}`);
        await talk(name === "arrastrar" ? 60000 : 12000, name);
        notes.push(name);
      }
      // Home, and the sky: the same place
      await page.evaluate(() => window.__aoScene.focus(null));
      await page.keyboard.press("Home");
      await page.clock.runFor(2000);
      const home = await camera();
      expect(home.mode === "overview", `Inicio dejó el modo ${home.mode}`);
      await dragWith(page, { px: 160 });
      await page.clock.runFor(2000);
      expect(Math.hypot(...sub3((await camera()).target, home.target)) > 1, "el arrastre no la movió");
      await page.keyboard.press("Home");
      await page.clock.runFor(100);
      expect((await camera()).flying, "Inicio no voló");
      await page.clock.runFor(900);
      const again = await camera(), off = Math.max(Math.hypot(...sub3(again.target, home.target)), Math.abs(again.distance - home.distance));
      expect(off < 0.05, `un segundo después, Inicio quedó a ${off.toFixed(3)} de la vista general`);
      const sky = async () => {
        const point = await page.evaluate(() => {
          const signs = window.__aoScene.stats().signs.map(({ box }) => box);
          for (let y = 30; y < innerHeight * 0.6; y += 10) for (let x = 60; x < innerWidth - 60; x += 10) {
            if (document.elementFromPoint(x, y)?.id !== "scene" || signs.some((b) => x > b.left - 8 && x < b.right + 8 && y > b.top - 8 && y < b.bottom + 8)) continue;
            if ([[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]].every(([dx, dy]) => window.__aoScene.islandAt(x + dx, y + dy) === null)) return [x, y];
          }
          return null;
        });
        expect(point, "no encontré cielo");
        return point;
      };
      await dragWith(page, { px: 150, py: 30 });
      await page.clock.runFor(2000);
      const away = await camera();
      expect(Math.hypot(...sub3(away.target, home.target)) > 1, "el arrastre no la movió");
      let point = await sky();
      await page.mouse.click(...point);
      await page.clock.runFor(1500);
      expect(same(await camera(), away), "un solo clic en el cielo movió la cámara");
      await page.mouse.dblclick(...point);
      await page.clock.runFor(100);
      expect((await camera()).flying, "el doble clic en el cielo no voló");
      await page.clock.runFor(2000);
      const back = await camera();
      expect(back.mode === "overview" && Math.hypot(...sub3(back.target, home.target)) < 0.05 && Math.abs(back.distance - home.distance) < 0.05, `el doble clic en el cielo dejó la mira a ${Math.hypot(...sub3(back.target, home.target)).toFixed(2)}`);
      // two quick drags from the same place are not a double click, wherever they end
      for (const from of [await sky(), await islandPoint(page)]) {
        for (let i = 0; i < 2; i++) {
          await page.mouse.move(...from);
          await page.mouse.down({ clickCount: i + 1 });
          await page.mouse.move(from[0] + 30, from[1] + 20, { steps: 3 });
          await page.mouse.up({ clickCount: i + 1 });
        }
        await page.clock.runFor(1500);
        expect((await camera()).mode === "manual", `dos arrastres seguidos dejaron el modo ${(await camera()).mode}`);
      }
      // a double click on an island still flies there, also with the map moved (an island that arrives while it is held: `move.arrival`)
      await page.keyboard.press("Home");
      await page.clock.runFor(3000);
      await dragWith(page, { px: 60 });
      await page.clock.runFor(4000);
      expect((await camera()).mode === "manual", "el arrastre no la tomó");
      const main = await mainCenter(page);
      await page.mouse.dblclick(main.x, main.y);
      await page.clock.runFor(1500);
      const flown = await camera();
      expect(flown.mode === "island" && flown.selectedIsland === "main", `doble clic en Main: ${flown.mode} ${flown.selectedIsland}`);
      return `quieta con quién habla después de ${notes.join(", ")}; Inicio y el cielo vuelven; Main con doble clic`;
    } finally { await context.close(); }
  },
  // ADR 0058: the island the person was looking at leaves and there is only sky: the camera goes back over the plan, once, as far as
  // the limit asks. Never under the hand, nor with some island still in sight, nor because one arrives.
  async "move.gone"(browser) {
    const notes = [];
    for (const size of [[640, 400], [1280, 800]]) for (const reducedMotion of ["no-preference", "reduce"]) {
      const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&codex=1", size, reducedMotion });
      const camera = async () => (await stats(page)).camera, went = (a, b) => Math.hypot(...sub3(a.position, b.position));
      const names = Array.from({ length: 10 }, (_, i) => `rol-${i}`), reduced = reducedMotion === "reduce", done = [];
      const middle = size.map((v) => v / 2);
      const bring = async (list) => {
        for (const name of list) { await arrive(page, name, `equipo-${name.slice(4)}`); await page.clock.runFor(1500); }
        await page.clock.runFor(6000);
        await settle(page);
      };
      /** A double click on the farthest one and an arrow: the camera is of the person, and she sees that island only. */
      const goFar = async (what) => {
        const { recipes } = await stats(page), main = recipes.find((r) => r.agentId === "main");
        const missing = names.filter((name) => !recipes.some((r) => r.agentId === `role:${name}`));
        if (missing.length) await bring(missing);
        const far = (await stats(page)).recipes.filter((r) => r.agentId.startsWith("role:rol-")).sort((a, b) => Math.hypot(b.x - main.x, b.z - main.z) - Math.hypot(a.x - main.x, a.z - main.z));
        const tried = [];
        for (const { agentId: id } of far.slice(0, 3)) for (const azimuth of [0, 120, 240]) { // the places change with the order they come in
          await lookAt(page, id, azimuth, 45, 60);
          const at = await pointOn(page, id);
          if (!at) continue;
          await page.mouse.dblclick(...at);
          await page.clock.runFor(3000);
          await closeCard(page);
          await page.focus("canvas#scene");
          await page.keyboard.press("ArrowUp");
          await page.clock.runFor(2000);
          const { mode, astray } = await camera(), seen = await inSight(page);
          if (mode === "manual" && astray < 1e-6 && seen.length === 1 && seen[0] === id) return id;
          tried.push(`${id}: modo ${mode}, a la vista ${seen}`);
        }
        throw new Check(`${what}: no prueba nada: ${tried.join("; ")}`);
      };
      const gone = async (id) => {
        for (let i = 0; i < 20 && (await stats(page)).recipes.some((r) => r.agentId === id); i++) await page.clock.runFor(16);
        expect(!(await stats(page)).recipes.some((r) => r.agentId === id), `${id} no se fue`);
      };
      const still = async (what, ms = 3000) => {
        const before = await camera();
        await page.clock.runFor(ms);
        const after = await camera();
        expect(went(before, after) < 1e-9 && !after.flying, `${what}: la cámara se movió ${went(before, after).toFixed(2)}`);
      };
      /** Back at the limit, as she was looking, and with something to see. */
      const back = async (what, before, halfway = false) => {
        await page.clock.runFor(3000);
        const after = await camera(), seen = await inSight(page);
        expect(seen.length > 0 && (halfway || after.astray < 1e-6) && after.mode === "manual", `${what}: a la vista ${seen.length}, fuera de lugar ${after.astray.toFixed(1)}, modo ${after.mode}`);
        expect(turned(after.azimuth, before.azimuth) < 1e-6 && Math.abs(after.elevation - before.elevation) < 1e-6 && Math.abs(after.distance - before.distance) < 1e-6, `${what}: giró o cambió la distancia`);
        await still(`${what}, después de volver`);
        // the next gesture finds nothing to pay
        await page.mouse.move(...middle);
        await page.mouse.down();
        await page.mouse.move(middle[0] + 8, middle[1], { steps: 2 });
        await page.clock.runFor(32);
        const held = await camera();
        await page.mouse.up();
        expect(went(after, held) < 4, `${what}: el primer gesto salta ${went(after, held).toFixed(1)}`);
        await page.clock.runFor(2000);
        return after;
      };
      const cases = {
        "se va": async (what) => {
          const id = await goFar(what), before = await camera();
          await leave(page, id.slice(5));
          await gone(id);
          const path = [await camera()];
          for (let i = 0; i < 90; i++) { await page.clock.runFor(16); path.push(await camera()); }
          const last = path.at(-1), all = went(before, last), steps = [before, ...path].map((c, i, list) => i ? went(list[i - 1], c) : 0), most = Math.max(...steps), moving = steps.filter((v) => v > 1e-6).length;
          expect(all > 20, `${what}: volvió ${all.toFixed(1)}: no prueba nada`);
          expect(reduced ? moving === 1 : moving > 20 && most < all * 0.15, `${what}: ${all.toFixed(0)} bloques en ${moving} cuadros, el más largo de ${most.toFixed(1)}`);
          expect(Math.abs(steps.reduce((sum, v) => sum + v, 0) - all) < 0.5, `${what}: no fue derecho`);
          await back(what, before);
          done.push(`vuelve ${all.toFixed(0)} en ${moving} cuadros`);
        },
        "se va otra": async (what) => {
          const id = await goFar(what), before = await camera(), other = names.map((name) => `role:${name}`).find((name) => name !== id);
          await leave(page, other.slice(5));
          await gone(other);
          await page.clock.runFor(3000);
          expect(went(before, await camera()) < 1e-9, `${what}: la cámara se movió ${went(before, await camera()).toFixed(2)}`);
          await arrive(page, other.slice(5), `equipo-${other.slice(9)}`);
          await page.clock.runFor(6000);
          expect((await stats(page)).recipes.some((r) => r.agentId === other), `${what}: no volvió a llegar`);
          expect(went(before, await camera()) < 1e-9, `${what}: al llegar una, la cámara se movió ${went(before, await camera()).toFixed(2)}`);
        },
        "queda otra al fondo": async (what) => {
          const id = await goFar(what), { recipes } = await stats(page), at = recipes.find((r) => r.agentId === id), main = recipes.find((r) => r.agentId === "main");
          // from behind it, low, with the others at the bottom of the view
          await lookAt(page, id, Math.atan2(at.x - main.x, at.z - main.z) * 180 / Math.PI, 14, 60);
          const before = await camera();
          expect(before.astray < 1e-6, `${what}: fuera de lugar ${before.astray.toFixed(1)} antes de irse`);
          await leave(page, id.slice(5));
          await gone(id);
          await page.clock.runFor(3000);
          const after = await camera(), seen = await inSight(page);
          expect(went(before, after) < 1e-9, `${what}: la cámara se movió ${went(before, after).toFixed(2)}`);
          expect(seen.length > 0 && after.astray > 10, `${what}: a la vista ${seen}, fuera de lugar ${after.astray.toFixed(1)}: no prueba nada`);
          for (const [how, act] of [["la rueda", () => wheel(page, 0, -100, { notch: true })], ["una flecha", () => page.keyboard.press("ArrowRight")], ["dos dedos", () => wheel(page, 6, 0)]]) {
            const was = await camera();
            await act();
            await page.clock.runFor(16);
            expect(went(was, await camera()) < 8, `${what}: ${how} salta ${went(was, await camera()).toFixed(1)}`);
            await page.clock.runFor(1000);
          }
        },
        "con la mano puesta": async (what) => {
          for (const [how, down, move, up] of [
            ["arrastrando", () => page.mouse.down(), (i) => page.mouse.move(middle[0] + 10 + i * 2, middle[1]), () => page.mouse.up()],
            ["girando", () => page.mouse.down({ button: "right" }), (i) => page.mouse.move(middle[0] + 10 + i * 2, middle[1]), () => page.mouse.up({ button: "right" })],
            ...(reduced ? [] : [["con una tecla", () => page.keyboard.down("ArrowLeft"), async () => {}, () => page.keyboard.up("ArrowLeft")]]),
            ["con dos dedos", () => wheel(page, 4, 0), () => wheel(page, 4, 0), async () => {}],
          ]) {
            const id = await goFar(`${what}, ${how}`);
            await page.mouse.move(...middle);
            await down();
            await move(0);
            await page.clock.runFor(how === "girando" ? 3000 : 48);
            await leave(page, id.slice(5));
            await gone(id);
            if (["arrastrando", "girando"].includes(how)) await still(`${what}, ${how}`);
            for (let i = 1; i <= 8; i++) {
              const before = await camera();
              await move(i);
              await page.clock.runFor(16);
              const step = went(before, await camera());
              expect(step < 4, `${what}, ${how}: salta ${step.toFixed(1)} bajo la mano`);
            }
            const held = await camera();
            expect(held.astray > 10, `${what}, ${how}: no quedó afuera, no prueba nada`);
            await up();
            await page.clock.runFor(how === "girando" ? 6000 : 2000);
            await back(`${what}, ${how}`, await camera());
          }
        },
        "varias seguidas": async (what) => {
          const id = await goFar(what), before = await camera(), others = (await stats(page)).recipes.map((r) => r.agentId).filter((a) => a.startsWith("role:rol-") && a !== id).slice(0, 4);
          for (const one of [id, ...others]) { await leave(page, one.slice(5)); await page.clock.runFor(120); }
          await back(what, before);
        },
        "con su ficha": async (what) => {
          const id = await goFar(what), at = await pointOn(page, id);
          await page.mouse.click(...at);
          await page.clock.runFor(1500);
          const before = await camera();
          expect(await page.evaluate(() => !!document.querySelector(".voxel-card")), `${what}: no se abrió la ficha`);
          await leave(page, id.slice(5));
          await gone(id);
          await back(what, before);
        },
        ...(!reduced && { "se la agarra a la vuelta": async (what) => {
          const id = await goFar(what), start = await camera();
          await leave(page, id.slice(5));
          await gone(id);
          await page.clock.runFor(150);
          expect((await camera()).flying, `${what}: no estaba volviendo`);
          await page.mouse.move(...middle);
          await page.mouse.down();
          await still(`${what}, con el botón apretado`, 1000);
          let before = await camera();
          for (let i = 1; i <= 10; i++) {
            await page.mouse.move(middle[0] + i * 2, middle[1]);
            await page.clock.runFor(16);
            const now = await camera();
            expect(went(before, now) < 4, `${what}: salta ${went(before, now).toFixed(1)} bajo la mano`);
            before = now;
          }
          await page.clock.runFor(200);
          await page.mouse.up();
          await back(what, start, true); // where she left it there may be an island in sight already: then it stays
        } }),
      };
      try {
        for (const [name, run] of Object.entries(cases)) await run(`${size.join("x")}${reduced ? " reducido" : ""}, ${name}`);
        expect(!errors.length, errors.join("; "));
        notes.push(`${size.join("x")}${reduced ? " reducido" : ""}: ${done.join()}`);
      } finally { await context.close(); }
    }
    // taken half way back, with few islands: where it is then, what is left to go is not what there was at the start
    for (const size of [[640, 400], [1280, 800]]) {
      const { context, page, errors } = await open(browser, { fixture: "lod", query: "&qa-ambient=0", at: 3000, size });
      const camera = async () => (await stats(page)).camera, went = (a, b) => Math.hypot(...sub3(a.position, b.position)), [x, y] = size.map((v) => v / 2);
      const gestures = {
        arrastre: [() => page.mouse.down(), (i) => page.mouse.move(x + 4 + i * 2, y), () => page.mouse.up()],
        giro: [() => page.mouse.down({ button: "right" }), (i) => page.mouse.move(x + 4 + i, y), () => page.mouse.up({ button: "right" })],
        rueda: [() => {}, (i) => i === 1 && wheel(page, 0, -100, { notch: true }), () => {}],
        flecha: [() => page.keyboard.down("ArrowLeft"), () => {}, () => page.keyboard.up("ArrowLeft")],
      };
      let taken = 0, left = 0, most = 0;
      try {
        await settle(page);
        for (const count of [2, 3, 4, 6]) for (const ms of [150, 400, 650]) for (const [name, [down, move, up]] of Object.entries(gestures)) {
          const what = `${size.join("x")}, quedan ${count}, ${name} a los ${ms} ms de vuelta`;
          await page.evaluate(() => window.__ao.setCount(7));
          await page.clock.runFor(2000);
          await settle(page);
          await lookAt(page, "role:Explore", 200, 45, 60);
          await page.focus("canvas#scene");
          await page.mouse.move(x, y);
          await page.evaluate((n) => window.__ao.setCount(n), count);
          for (let i = 0; i < 20 && !(await camera()).flying; i++) await page.clock.runFor(16);
          await page.clock.runFor(ms);
          let before = await camera();
          expect(before.flying, `${what}: no estaba volviendo, no prueba nada`);
          left = Math.max(left, before.astray);
          await down();
          for (let i = 1; i <= 6; i++) {
            await move(i);
            await page.clock.runFor(16);
            const now = await camera(), step = went(before, now);
            most = Math.max(most, step);
            expect(step < 5, `${what}: salta ${step.toFixed(1)} bajo la mano, con ${before.astray.toFixed(1)} por volver`);
            before = now;
          }
          expect(!before.flying, `${what}: sigue volviendo con la mano puesta`);
          await up();
          await page.clock.runFor(3000);
          expect((await inSight(page)).length > 0, `${what}: al soltar no ve ninguna`);
          taken++;
        }
        expect(left > 50 && !errors.length, `${size.join("x")}: como mucho le faltaban ${left.toFixed(0)}: no prueba nada; ${errors.join("; ")}`);
        notes.push(`${size.join("x")}, tomada ${taken} veces a la vuelta, con hasta ${left.toFixed(0)} por volver: el paso más largo, ${most.toFixed(1)}`);
      } finally { await context.close(); }
    }
    return `${notes.join("; ")}; bajo la mano, con otra que se va o que llega, quieta`;
  },
  // ADR 0058: the hand that comes down stops the glide of a turn, as it stops the one of the map: pressing moves nothing, and carrying
  // the map does not go on turning. To both sides, with both ways of dragging, with the mouse and with the fingers.
  async "move.grab"(browser) {
    const notes = [];
    for (const drags of ["move", "turn"]) {
      const { context, page, errors } = await open(browser, { query: "&qa-ambient=0", init: drags === "turn" ? () => localStorage.setItem("ao.drag", "turn") : undefined });
      try {
        const camera = async () => (await stats(page)).camera, [turns, carries] = drags === "turn" ? ["left", "right"] : ["right", "left"];
        const cdp = await context.newCDPSession(page), touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
        const apart = (a, b) => Math.max(Math.hypot(...sub3(a.position, b.position)), Math.hypot(...sub3(a.target, b.target)));
        const angle = (a, b) => Math.max(turned(a.azimuth, b.azimuth), Math.abs(a.elevation - b.elevation));
        const spin = async (px) => {
          await nobodySpeaks(page);
          await overMain(page);
          await dragWith(page, { button: turns, px, py: 24 });
          await page.clock.runFor(32);
          const a = await camera();
          await page.clock.runFor(16);
          const b = await camera();
          expect(b.coasting && angle(a, b) > 0.1, `${drags}, ${px}: el giro no seguía, no prueba nada`);
          return b;
        };
        let glided = 0;
        for (const px of [140, -140]) {
          const free = await spin(px);
          await page.clock.runFor(3000);
          glided = angle(free, await camera());
          expect(glided > 2, `${drags}, ${px}: suelto desliza ${glided.toFixed(2)}°`);
          const hands = {
            "el mouse": [() => page.mouse.down({ button: carries }), (i) => page.mouse.move(320 + i * 5, 200 + i * 3), () => page.mouse.up({ button: carries })],
            "dos dedos": [async () => { await touch("touchStart", [[300, 200]]); await touch("touchStart", [[300, 200], [360, 200]]); },
              (i) => touch("touchMove", [[300 + i * 5, 200 + i * 3], [360 + i * 5, 200 + i * 3]]), () => touch("touchEnd", [])],
          };
          for (const [hand, [down, move, up]] of Object.entries(hands)) {
            const what = `${drags}, ${px}, con ${hand}`;
            await page.mouse.move(320, 200);
            const start = await spin(px);
            await page.mouse.move(320, 200);
            await down();
            expect(apart(start, await camera()) < 1e-9, `${what}: al apretar salta ${apart(start, await camera())}`);
            await page.clock.runFor(100);
            expect(apart(start, await camera()) < 1e-9, `${what}: apretado sigue ${angle(start, await camera()).toFixed(2)}°`);
            for (let i = 1; i <= 8; i++) { await move(i); await page.clock.runFor(16); }
            const held = await camera();
            await up();
            await page.clock.runFor(3000);
            const after = await camera();
            expect(Math.hypot(...sub3(held.target, start.target)) > 1, `${what}: el mapa no se movió`);
            expect(Math.max(angle(start, held), angle(start, after)) < 0.01, `${what}: al arrastrar gira ${angle(start, held).toFixed(2)}°, y al final ${angle(start, after).toFixed(2)}°`);
          }
          // to turn again: it starts from where it stopped, and glides as always
          const start = await spin(px);
          await page.mouse.move(320, 200);
          await page.mouse.down({ button: turns });
          await page.clock.runFor(300);
          expect(apart(start, await camera()) < 1e-9, `${drags}, ${px}: apretado para girar sigue ${angle(start, await camera()).toFixed(2)}°`);
          for (let i = 1; i <= 6; i++) { await page.mouse.move(320 - Math.sign(px) * i * 20, 200); await page.clock.runFor(16); }
          await page.mouse.up({ button: turns });
          const released = await camera();
          await page.clock.runFor(300);
          expect(angle(start, released) > 2 && angle(released, await camera()) >= 2, `${drags}, ${px}: el giro siguiente gira ${angle(start, released).toFixed(1)}° y desliza ${angle(released, await camera()).toFixed(1)}°`);
        }
        // a plain click in the middle of the glide still opens the card of what is under the pointer
        await spin(60);
        const at = await islandPoint(page, 8);
        expect(at, `${drags}: no hay dónde hacer clic`);
        const id = await page.evaluate(([x, y]) => window.__aoScene.islandAt(x, y), at);
        await page.mouse.click(...at);
        await page.clock.runFor(500);
        expect((await stats(page)).picked[0] === id && await page.evaluate(() => !!document.querySelector(".voxel-card")), `${drags}: el clic en pleno giro abrió ${(await stats(page)).picked}`);
        expect(!errors.length, errors.join("; "));
        notes.push(`${drags === "turn" ? "Girar" : "Mover"}: suelto desliza ${glided.toFixed(1)}°, agarrado 0`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0058: when the window loses the focus, is not seen, or a trip starts, everything is let go of, a turn of OrbitControls too: with
  // the button still down nothing follows the pointer until it is pressed again, and then all is as always.
  async "move.blur"(browser) {
    const notes = [];
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const { context, page, errors } = await viaje(browser, "&session=1&qa-ambient=0", { reducedMotion });
      const camera = async () => (await stats(page)).camera, reduced = reducedMotion === "reduce";
      const apart = (a, b) => Math.max(Math.hypot(...sub3(a.position, b.position)), Math.hypot(...sub3(a.target, b.target)));
      const session = () => page.evaluate(() => window.__ao.world().sessionId);
      const ends = {
        "sin foco": () => page.evaluate(() => window.dispatchEvent(new Event("blur"))),
        "ventana oculta": async () => {
          const show = (hidden) => page.evaluate((v) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => v }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
          await show(true);
          await page.clock.runFor(200);
          await show(false);
        },
        minimizada: () => page.evaluate(() => { window.__aoScene.setMinimized(true); window.__aoScene.setMinimized(false); }),
        viaje: async () => {
          const from = await session();
          await page.evaluate((to) => window.__ao.travel(to, 1), from === "viaje-lod" ? 2 : 1);
          if (reduced) await page.clock.runFor(300);
          else { await page.clock.runFor(100); await page.mouse.move(250, 150, { steps: 3 }); await fly(page); }
          expect(await session() !== from, "no cambió de proyecto");
        },
      };
      try {
        await page.evaluate(() => {
          window.__held = new Set();
          const canvas = document.querySelector("canvas#scene");
          canvas.addEventListener("gotpointercapture", (e) => window.__held.add(e.pointerId));
          canvas.addEventListener("lostpointercapture", (e) => window.__held.delete(e.pointerId));
        });
        for (const [name, end] of Object.entries(ends)) for (const button of ["left", "right"]) {
          const what = `${reduced ? "reducido, " : ""}${name}, ${button === "left" ? "arrastre" : "giro"}`;
          await nobodySpeaks(page);
          await overMain(page);
          const start = await camera();
          await page.mouse.move(320, 200);
          await page.mouse.down({ button });
          for (let i = 1; i <= 6; i++) { await page.mouse.move(320 + i * 8, 200 + i * 3); await page.clock.runFor(16); }
          expect(apart(start, await camera()) > 1, `${what}: no se movió, no prueba nada`);
          expect(await page.evaluate(() => window.__held.size) === 1, `${what}: el puntero no estaba tomado, no prueba nada`);
          const last = await camera();
          await end();
          if (name !== "viaje") expect(apart(last, await camera()) < 1e-9, `${what}: al soltar salta ${apart(last, await camera()).toFixed(2)}`);
          await page.clock.runFor(name === "viaje" ? 1500 : 48);
          const before = await camera();
          if (name !== "viaje") expect(apart(last, before) < 1e-9, `${what}: siguió moviéndose sola ${apart(last, before).toFixed(2)}`);
          for (let i = 1; i <= 8; i++) { await page.mouse.move(360 - i * 25, 220 + i * 10); await page.clock.runFor(16); }
          await page.clock.runFor(1000);
          expect(apart(before, await camera()) < 1e-9, `${what}: con el botón todavía apretado se movió ${apart(before, await camera()).toFixed(2)}`);
          await page.mouse.move(320, 200); // back where it was pressed: not a click for that
          await page.mouse.up({ button });
          await page.mouse.move(200, 120, { steps: 4 });
          await page.clock.runFor(500);
          expect(apart(before, await camera()) < 1e-9, `${what}: ya suelto, el puntero la mueve ${apart(before, await camera()).toFixed(2)}`);
          expect(await page.evaluate(() => window.__held.size) === 0, `${what}: el puntero quedó tomado`);
          const { camera: now, settled } = await stats(page);
          expect(!now.coasting && settled, `${what}: deslizando ${now.coasting}, asentada ${settled}`);
          // and the next gesture of each kind, whole
          await overMain(page);
          for (const next of ["right", "left"]) {
            const a = await camera();
            await dragWith(page, { button: next, px: 120, py: 0 });
            await page.clock.runFor(3000);
            const b = await camera(), turn = turned(a.azimuth, b.azimuth), px = carried(a, b, 400);
            expect(next === "right" ? turn > 10 && px < 0.5 : turn < 1e-3 && px > 60, `${what}: el ${next === "right" ? "giro" : "arrastre"} siguiente giró ${turn.toFixed(2)}° y corrió ${px.toFixed(1)} px`);
          }
          const c = await camera();
          await wheel(page, 0, -100, { notch: true });
          await page.clock.runFor(200);
          expect((await camera()).distance < c.distance * 0.99, `${what}: después la rueda no acerca`);
          if (!reduced) {
            await page.keyboard.down("ArrowUp");
            await page.clock.runFor(100);
            await page.keyboard.up("ArrowUp");
            await page.clock.runFor(200);
            expect((await camera()).keys === 0, `${what}: quedó una tecla`);
          }
        }
        // pressed without moving, the button that comes up later is no click; and two fingers are let go of as well
        const cdp = await context.newCDPSession(page), touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
        const picks = () => page.evaluate(() => window.__ao.picks().length);
        await nobodySpeaks(page);
        const at = await islandPoint(page, 8), none = await picks();
        expect(at, "no hay dónde hacer clic");
        await page.mouse.move(...at);
        await page.mouse.down();
        await ends["sin foco"]();
        await page.mouse.up();
        await page.clock.runFor(200);
        expect(await picks() === none, "soltar el botón después de perder el foco abrió una ficha");
        await page.mouse.click(...at);
        await page.clock.runFor(200);
        expect(await picks() === none + 1, "el clic siguiente no abre la ficha");
        await overMain(page);
        const free = await camera();
        await touch("touchStart", [[300, 200]]);
        await touch("touchStart", [[300, 200], [360, 200]]);
        for (let i = 1; i <= 4; i++) { await touch("touchMove", [[300 + i * 9, 200], [360 + i * 9, 200]]); await page.clock.runFor(16); }
        await sleep(100); // Chrome gives the moves of a finger with its next frame, in real time
        await page.clock.runFor(16);
        const two = await camera();
        expect(apart(free, two) > 1, "dos dedos no movieron: no prueba nada");
        await ends["sin foco"]();
        for (let i = 1; i <= 4; i++) { await touch("touchMove", [[336 - i * 20, 200 + i * 9], [396 + i * 20, 200]]); await page.clock.runFor(16); }
        await touch("touchEnd", []);
        await page.clock.runFor(1000);
        expect(apart(two, await camera()) < 1e-9, `dos dedos, sin foco: siguió ${apart(two, await camera()).toFixed(2)}`);
        await touch("touchStart", [[300, 200]]);
        for (let i = 1; i <= 4; i++) { await touch("touchMove", [[300 + i * 9, 200]]); await page.clock.runFor(16); }
        await touch("touchEnd", []);
        expect(apart(two, await camera()) > 1, "el dedo siguiente no mueve");
        expect(!errors.length, errors.join("; "));
        notes.push(`${reduced ? "reducido" : "normal"}: ${Object.keys(ends).join(", ")}`);
      } finally { await context.close(); }
    }
    return `${notes.join("; ")}; arrastre y giro, y el gesto siguiente entero`;
  },
  // ADR 0058: who takes the camera has it where it is, also in the middle of a flight: the first gesture does what it asks for and no more.
  // What is measured is the ground in the middle of the view: a step of the wheel from far away moves the camera many blocks, and is no jump.
  async "move.cut"(browser) {
    const notes = [], bad = [];
    for (const size of [[640, 400], [1280, 800]]) {
      const { context, page, errors } = await viaje(browser, "&session=2&qa-ambient=0", { size });
      const camera = async () => (await stats(page)).camera, [x, y] = size.map((v) => v / 2), farthest = {};
      try {
        const flights = cutFlights(page), gestures = handGestures(page, size);
        for (const [flight, start] of Object.entries(flights)) for (const [name, times] of [["rueda", [100, 200, 400]], ["arrastre", [100, 200, 400]], ["flecha", [100, 200, 400]],
          ...(size[0] === 640 ? ["giro", "dos dedos", "+", "rueda que aleja"].map((other) => [other, [200]]) : [])]) for (const ms of times) {
          const what = `${size.join("x")}, ${flight}, ${name} a los ${ms} ms`;
          await start();
          await page.clock.runFor(ms);
          const taken = await camera(), jump = await gestures[name](what);
          expect(taken.flying, `${what}: no estaba volando, no prueba nada`);
          farthest[flight] = Math.max(farthest[flight] ?? 0, taken.astray);
          if (jump > 1) bad.push(`${what}: salta ${jump.toFixed(0)} con ${taken.astray.toFixed(0)} hasta el límite`);
          await page.clock.runFor(4000);
          const after = await camera();
          let seen = await inSight(page);
          if (!seen.length) seen = await inSight(page, 5); // a corner of one is enough for it to stay
          if (!seen.length || after.mode !== "manual" || after.flying) bad.push(`${what}: al soltar ve ${seen.length} islas, modo ${after.mode}`);
          await page.clock.runFor(1500);
          if (Math.hypot(...sub3(after.position, (await camera()).position)) > 1e-6) bad.push(`${what}: después sigue moviéndose`);
          const next = await gestures.arrastre(what);
          if (next > 1) bad.push(`${what}: el gesto siguiente salta ${next.toFixed(1)}`);
          if (name === "flecha" && ms === 200) { // from there, nearer and nearer: it is not left with only sky either
            for (let i = 0; i < 30; i++) { await page.keyboard.press("+"); await page.clock.runFor(16); }
            await page.clock.runFor(1500);
            if (!(await inSight(page)).length) bad.push(`${what}, y + hasta el fondo: solo cielo`);
          }
        }
        // as soon as the flight is past the limit nothing is owed: from there the wheel stays by the islands, as always
        for (const [flight, start] of Object.entries(flights)) {
          const what = `${size.join("x")}, ${flight}, rueda apenas entra`;
          await start();
          await page.clock.runFor(100);
          for (let i = 0; i < 40 && (await camera()).astray > 1e-6; i++) await page.clock.runFor(16);
          const taken = await camera();
          expect(taken.flying && taken.astray < 1e-6, `${what}: a ${taken.astray} del límite, no prueba nada`);
          await page.mouse.move(x, y);
          await page.mouse.wheel(0, -720); // a fast one comes with many notches at once
          await sleep(60);
          const { astray } = await camera();
          if (astray > 1e-3) bad.push(`${what}: queda a ${astray.toFixed(1)} del límite`);
          await page.clock.runFor(2000);
        }
        expect(Object.values(farthest).every((v) => v > 50) && Object.keys(farthest).length === 2 && !errors.length, `${size.join("x")}: faltaban como mucho ${JSON.stringify(farthest)}: no prueba nada; ${errors.join("; ")}`);
        notes.push(`${size.join("x")}, con hasta ${Object.values(farthest).map((v) => v.toFixed(0)).join(" y ")} por volver`);
        await page.mouse.move(x, y);
      } finally { await context.close(); }
    }
    expect(!bad.length, `${bad.length} fallas: ${bad.join(" | ")}`);
    return `44 tomas en pleno vuelo, sin salto; ${notes.join("; ")}`;
  },
  // What a flight does that nobody takes: it ends in the same place, whatever is clicked, and nothing brings the camera back afterwards.
  async "move.cut-keeps"(browser) {
    const bad = [], notes = [];
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const { context, page, errors } = await viaje(browser, "&session=2&qa-ambient=0", { reducedMotion });
      const size = [640, 400], camera = async () => (await stats(page)).camera, apart = (a, b) => Math.max(Math.hypot(...sub3(a.position, b.position)), Math.hypot(...sub3(a.target, b.target)));
      try {
        const reduced = reducedMotion === "reduce", flights = cutFlights(page), gestures = handGestures(page, size, reduced), ends = {};
        for (const [flight, start] of Object.entries(flights)) {
          await start();
          await page.clock.runFor(4000);
          const end = ends[flight] = await camera();
          expect(!end.flying && end.mode !== "manual", `${flight}: modo ${end.mode}`);
          for (const name of ["rueda", "arrastre", "flecha", "giro"]) { // it arrived: the first gesture asks for nothing else
            await start();
            await page.clock.runFor(4000);
            const jump = await gestures[name](name);
            if (jump > 1) bad.push(`${reducedMotion}, ${flight}, ${name} al llegar: salta ${jump.toFixed(1)} con ${end.astray.toFixed(1)} hasta el límite`);
            await page.clock.runFor(2500);
            expect((await inSight(page)).length > 0, `${flight}, ${name} al llegar: no queda ninguna isla a la vista`);
          }
          if (reduced) continue;
          for (const [name, act] of Object.entries({
            "un clic": async () => { await page.mouse.move(320, 200); await page.mouse.down(); await page.clock.runFor(32); await page.mouse.up(); },
            "un clic que tiembla con el botón que gira": async () => {
              await page.mouse.move(320, 200);
              await page.mouse.down({ button: "right" });
              const before = await camera();
              await page.mouse.move(322, 201);
              const px = Math.hypot(...sub3(middleOf(before), middleOf(await camera())));
              if (px > 1) bad.push(`${flight}, un clic que tiembla: salta ${px.toFixed(0)} con ${before.astray.toFixed(0)} hasta el límite`);
              await page.clock.runFor(32);
              await page.mouse.up({ button: "right" });
            },
          })) for (const ms of [100, 200, 400]) {
            await start();
            await page.clock.runFor(ms);
            await act();
            await page.clock.runFor(4000);
            const after = await camera();
            if (apart(after, end) > 1e-3 || after.mode !== end.mode) bad.push(`${flight}, ${name} a los ${ms} ms: termina a ${apart(after, end).toFixed(2)}, modo ${after.mode}`);
          }
        }
        // from a flight to another place: it leaves from where it is, gets there, and stays
        if (!reduced) for (const ms of [100, 200, 400]) {
          for (const [name, act, right] of [
            ["Inicio dos veces", () => page.keyboard.press("Home"), async (c) => apart(c, ends.inicio) < 0.05 && c.mode === "overview"],
            ["doble clic", async () => {
              const at = await islandPoint(page);
              if (!at) return null;
              const id = await page.evaluate(([px, py]) => window.__aoScene.islandAt(px, py), at);
              await page.mouse.dblclick(...at);
              return id;
            }, async (c, id) => id === null || (c.mode === "island" && c.selectedIsland === id && (await inSight(page)).includes(id))],
          ]) for (const [flight, start] of Object.entries(flights)) {
            await start();
            await page.clock.runFor(ms);
            const before = await camera(), id = await act(), after = await camera();
            if (apart(before, after) > 1e-6) bad.push(`${flight}, ${name} a los ${ms} ms: salta ${apart(before, after).toFixed(1)}`);
            await page.clock.runFor(4000);
            const end = await camera();
            if (!await right(end, id)) bad.push(`${flight}, ${name} a los ${ms} ms: termina en otro lado, modo ${end.mode}, ${end.selectedIsland}`);
            await page.clock.runFor(2000);
            if (apart(end, await camera()) > 1e-6) bad.push(`${flight}, ${name} a los ${ms} ms: después de llegar se mueve sola`);
          }
        }
        expect(!errors.length, errors.join("; "));
        notes.push(`${reduced ? "reducido" : "normal"}: ${Object.keys(ends).join(", ")}`);
      } finally { await context.close(); }
    }
    expect(!bad.length, `${bad.length} fallas: ${bad.join(" | ")}`);
    return notes.join("; ");
  },
  // The same when what changes is the window, or the world with the camera in the middle of something.
  async "move.cut-window"(browser) {
    const bad = [], notes = [];
    const { context, page, errors } = await open(browser, { fixture: "lod", query: "&qa-ambient=0", at: 3000, size: [1280, 800] });
    const camera = async () => (await stats(page)).camera, apart = (a, b) => Math.hypot(...sub3(a.position, b.position));
    const resize = (width, height) => resizeTo(page, width, height);
    try {
      await settle(page);
      const usual = {}; // what each one does at the limit of the same window: nearer, the limit is nearer too
      for (const [name, to, narrower] of [["igual proporción", [640, 400], false], ["angosta", [768, 800], true]]) for (const how of ["quieta", "volviendo"]) for (const gesture of ["arrastre", "rueda", "flecha"]) {
        const what = `${name}, ${how}, ${gesture}`;
        let before;
        await resize(1280, 800);
        await page.clock.runFor(500);
        if (how === "quieta") {
          await page.evaluate(() => window.__aoScene.look({ target: [0, 0, 0], azimuth: 200, elevation: 35, distance: 250 }));
          for (let i = 0; i < 12; i++) { await wheel(page, 0, -200); await page.clock.runFor(16); } // as far as it goes
          await page.clock.runFor(1000);
          before = await camera();
        } else {
          await page.evaluate(() => window.__ao.setCount(7));
          await page.clock.runFor(2000);
          await settle(page);
          await lookAt(page, "role:Explore", 200, 45, 60);
          await page.evaluate(() => window.__ao.setCount(3));
          for (let i = 0; i < 20 && !(await camera()).flying; i++) await page.clock.runFor(16);
          await page.clock.runFor(200);
          before = await camera();
          expect(before.flying, `${what}: no estaba volviendo`);
        }
        await resize(...to);
        const after = await camera();
        if (apart(before, after) > 1e-6) bad.push(`${what}: al cambiar la ventana se mueve ${apart(before, after).toFixed(1)}`);
        await page.clock.runFor(how === "quieta" ? 500 : 3000);
        const rest = await camera();
        expect(rest.mode === "manual" && !rest.flying, `${what}: modo ${rest.mode}`);
        if (how === "quieta") {
          if (apart(after, rest) > 1e-6) bad.push(`${what}: después de cambiar la ventana vuelve sola`);
          expect(narrower ? rest.astray > 1.2 : rest.astray < 1e-3, `${what}: quedó a ${rest.astray.toFixed(2)} del límite: no prueba nada`);
        } else if (rest.astray > 1e-6) bad.push(`${what}: la vuelta termina a ${rest.astray.toFixed(1)} del límite`);
        const jump = await handGestures(page, to)[gesture](what);
        if (!narrower) usual[how + gesture] = jump;
        if (jump > (narrower ? Math.max(0, usual[how + gesture]) : gesture === "rueda" ? 250 * 0.05 : 0) + 1) bad.push(`${what}: salta ${jump.toFixed(1)} con ${rest.astray.toFixed(1)} hasta el límite`);
        await page.evaluate(() => window.__ao.setCount(12));
        await page.clock.runFor(3000);
      }
      expect(!errors.length, errors.join("; "));
      notes.push("angosta y en proporción, quieta y volviendo");
    } finally { await context.close(); }
    expect(!bad.length, `${bad.length} fallas: ${bad.join(" | ")}`);
    return notes.join("; ");
  },
  // A key that zooms, held down, holds the camera as any other: the way back waits for it to be let go, or for the focus to be lost.
  async "move.cut-held"(browser) {
    const bad = [];
    const { context, page, errors } = await viaje(browser, "&session=2&qa-ambient=0", { size: [640, 400] });
    const camera = async () => (await stats(page)).camera;
    try {
      for (const key of ["+", "-"]) for (const end of ["al soltarla", "sin foco"]) {
        const what = `«${key}» apretada, ${end}`;
        // from over the sky, so that going away does not bring an island in at once
        await page.evaluate(() => { const { area } = window.__aoScene.stats().camera; window.__aoScene.look({ target: [area.maxX + 400, 0, area.maxZ + 400], azimuth: 45, elevation: 80, distance: 60 }); });
        await page.clock.runFor(500);
        await page.focus("canvas#scene");
        await page.keyboard.press("Home");
        await page.clock.runFor(48);
        expect((await camera()).astray > 50, `${what}: no estaba en el cielo`);
        let flew = 0, sky = 0;
        for (let i = 0; i < 10; i++) {
          await page.keyboard.down(key); // the first one, and then its repeats
          for (let j = 0; j < 3; j++) {
            await page.clock.runFor(16);
            if ((await camera()).flying) flew++;
          }
          if (!(await inSight(page)).length) sky++;
        }
        expect(sky > 0, `${what}: nunca hubo solo cielo, no prueba nada`);
        if (flew) bad.push(`${what}: la vuelta arranca ${flew} cuadros con la tecla abajo`);
        const only = !(await inSight(page, 5)).length;
        if (end === "sin foco") await page.evaluate(() => document.querySelector("canvas#scene").blur());
        else await page.keyboard.up(key);
        await page.clock.runFor(3000);
        const { mode, flying, astray } = await camera();
        if (flying || mode !== "manual" || !(await inSight(page, 5)).length || only && astray > 1e-3) bad.push(`${what}: no volvió, a ${astray.toFixed(1)} del límite`);
        await page.keyboard.up(key);
        await page.clock.runFor(2000);
      }
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    expect(!bad.length, `${bad.length} fallas: ${bad.join(" | ")}`);
    return "«+» y «-», al soltarla y sin foco";
  },
  // The world changes, and what is left to go is counted there and then: zooming in for ever stays by the islands, a flight ends where it
  // has to, and a trip that turns back leaves the camera as it was.
  async "move.cut-world"(browser) {
    const bad = [], notes = [], apart = (a, b) => Math.max(Math.hypot(...sub3(a.position, b.position)), Math.hypot(...sub3(a.target, b.target)));
    {
      const { context, page, errors } = await open(browser, { fixture: "lod", query: "&qa-ambient=0", at: 3000 });
      const camera = async () => (await stats(page)).camera;
      try {
        await settle(page);
        const counted = {}, usual = {};
        // from the limit, and from a little past it: with whatever is owed, nearer and nearer there is always an island
        for (const debt of [0, 0.01, 5, 20]) for (let heading = 0; heading < 360; heading += 15) {
          const what = `rumbo ${heading}, debiendo ${debt}, + hasta el fondo`;
          await page.evaluate(() => window.__ao.setCount(12));
          await page.clock.runFor(1500);
          await settle(page);
          await page.evaluate(([degrees, debt]) => {
            const angle = degrees * Math.PI / 180, view = { azimuth: degrees * 7, elevation: 40, distance: 250 };
            window.__aoScene.look({ target: [0, 0, 0], ...view });
            window.__aoScene.panTo(Math.sin(angle) * 3000, Math.cos(angle) * 3000);
            const { position: p, target: [x, y, z] } = window.__aoScene.stats().camera;
            if (debt) window.__aoScene.look({ target: [x + Math.sin(angle) * debt, y, z + Math.cos(angle) * debt], ...view, distance: Math.hypot(p[0] - x, p[1] - y, p[2] - z) });
          }, [heading, debt]);
          await page.clock.runFor(500);
          const before = await camera();
          await page.evaluate(() => window.__ao.setCount(11));
          await page.clock.runFor(1500);
          const after = await camera();
          if (apart(before, after) > 1e-6) bad.push(`${what}: al irse una que no se mira se movió ${apart(before, after).toFixed(1)}`);
          const same = Math.abs(after.astray - before.astray) < 1e-3; // else the one that left was the nearest, and more is owed
          if (same) counted[debt] = (counted[debt] ?? 0) + 1;
          await page.focus("canvas#scene");
          await page.keyboard.press("+");
          const first = Math.hypot(...sub3(middleOf(await camera()), middleOf(after)));
          if (same && !debt) usual[heading] = first;
          if (same && first > (usual[heading] ?? Infinity) + 1 + 1e-6) bad.push(`${what}: el primero la corre ${first.toFixed(1)}, y sin deber nada ${usual[heading].toFixed(1)}`);
          for (let i = 0; i < 32; i++) { await page.keyboard.press("+"); await page.clock.runFor(16); }
          await page.clock.runFor(1500);
          const end = await camera(), seen = await inSight(page);
          if (!seen.length || end.astray > after.astray + 1e-3) bad.push(`${what}: ve ${seen.length} islas, a ${end.distance.toFixed(0)}, a ${end.astray.toFixed(1)} del límite y antes a ${after.astray.toFixed(1)}`);
        }
        expect([0, 0.01, 5, 20].every((debt) => counted[debt] > 12) && !errors.length, `rumbos que sirven: ${JSON.stringify(counted)}; ${errors.join("; ")}`);
        notes.push(`acercando hasta el fondo, rumbos por lo que se debe: ${JSON.stringify(counted)}`);
        // only sky, and an island comes: no hand cut a flight and none left, so nothing takes the camera back after the gesture
        await page.evaluate(() => { const { area } = window.__aoScene.stats().camera; window.__aoScene.look({ target: [area.maxX + 300, 0, area.maxZ + 300], azimuth: 45, elevation: 35, distance: 60 }); });
        await page.clock.runFor(500);
        await page.evaluate(() => window.__ao.setCount(12));
        await page.clock.runFor(1500);
        const sky = await camera(), jump = await handGestures(page, [640, 400]).arrastre();
        await page.clock.runFor(3000);
        const still = await camera();
        expect(sky.astray > 50, `llega una mirando el cielo: a ${sky.astray.toFixed(1)} del límite, no prueba nada`);
        if (jump > 1 || still.astray < sky.astray - 40) bad.push(`llega una mirando el cielo: el gesto salta ${jump.toFixed(1)} y después queda a ${still.astray.toFixed(1)} del límite, de ${sky.astray.toFixed(1)}`);
      } finally { await context.close(); }
    }
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&codex=1" });
    const camera = async () => (await stats(page)).camera, session = () => page.evaluate(() => window.__ao.world().sessionId);
    const drag = async (what) => {
      const jump = await handGestures(page, [640, 400]).arrastre();
      if (jump > 1) bad.push(`${what}: el primer gesto salta ${jump.toFixed(1)}`);
    };
    const come = async (...names) => { for (const name of names) { await arrive(page, name, `equipo-${name}`); await page.clock.runFor(1500); } await page.clock.runFor(6000); await settle(page); };
    /** To the other project and back before the clouds have covered it. */
    const roundTrip = async (what, during = async () => {}) => {
      const from = await session();
      const back = await page.evaluate(() => {
        const arrow = document.querySelector('[data-fid^="voxel-edge:"]'), { x } = arrow.getBoundingClientRect();
        arrow.click();
        return x < innerWidth / 2 ? "Control+ArrowRight" : "Control+ArrowLeft";
      });
      await page.clock.runFor(100);
      expect((await stats(page)).travel.phase === "out", `${what}: no empezó el viaje`);
      await page.focus("canvas#scene");
      await page.keyboard.press(back);
      await during();
      const { seen } = await fly(page);
      expect(await session() === from && seen.some(({ cover }) => cover > 0), `${what}: terminó en ${await session()}`);
    };
    try {
      await come("rol-0", "rol-1", "rol-2");
      // on its way back from the sky, and a trip that turns back
      {
        const what = "una vuelta cortada por un viaje arrepentido";
        await page.evaluate(() => { const { area } = window.__aoScene.stats().camera; window.__aoScene.look({ target: [area.maxX + 300, 0, area.maxZ + 300], azimuth: 45, elevation: 35, distance: 60 }); });
        await page.clock.runFor(500);
        await leave(page, "rol-0");
        for (let i = 0; i < 40 && !(await camera()).flying; i++) await page.clock.runFor(16);
        await page.clock.runFor(150);
        const before = await camera();
        expect(before.flying && before.astray > 50, `${what}: no estaba volviendo`);
        await roundTrip(what);
        await page.clock.runFor(3000);
        const after = await camera();
        if (after.astray > 1e-3 || after.mode !== "manual" || !(await inSight(page)).length) bad.push(`${what}: queda a ${after.astray.toFixed(1)} del límite, modo ${after.mode}`);
        if (turned(after.azimuth, before.azimuth) > 1e-3 || Math.abs(after.distance - before.distance) > 1e-3) bad.push(`${what}: giró`);
        await drag(what);
        notes.push("vuelta y viaje arrepentido");
      }
      // the island in front of the camera leaves under the clouds: taken as they open, before it goes back
      {
        const what = "se va la isla que se miraba durante un viaje arrepentido";
        await arrive(page, "rol-3", "equipo-rol-3");
        await page.clock.runFor(8000);
        await settle(page);
        await lookAt(page, "role:rol-3", 0, 40, 45);
        await roundTrip(what, () => leave(page, "rol-3"));
        const { astray, flying } = await camera();
        expect(astray > 20 && !flying, `${what}: quedó a ${astray.toFixed(1)} del límite, no prueba nada`);
        await drag(what);
        await page.clock.runFor(4000);
        if ((await camera()).flying || !(await inSight(page)).length) bad.push(`${what}: al soltar no ve ninguna`);
        notes.push("la que se miraba se va durante un viaje");
      }
      // Home, and an island arrives
      {
        const what = "Inicio, y llega una isla";
        await page.evaluate(() => window.__aoScene.look({ target: [0, 0, 0], azimuth: 200, elevation: 30, distance: 60 }));
        await page.clock.runFor(500);
        await page.focus("canvas#scene");
        await page.keyboard.press("Home");
        await page.clock.runFor(200);
        await arrive(page, "rol-0", "equipo-rol-0");
        await page.clock.runFor(32);
        expect((await camera()).flying, `${what}: no estaba volando`);
        await page.clock.runFor(6000);
        await settle(page);
        const end = await camera();
        if (end.mode !== "overview" || !(await inSight(page)).length) bad.push(`${what}: modo ${end.mode}`);
        await drag(what);
        await nobodySpeaks(page);
        notes.push("Inicio y una que llega");
      }
      // the notice of many, and one of them leaves
      {
        const what = "aviso de varias, y se va una";
        await lookAt(page, "role:rol-1", 0, 40, 45);
        const ids = await page.evaluate(() => {
          const group = window.__aoScene.stats().away.groups.filter((g) => g.ids.length > 1).find((g) => g.ids.some((id) => id.startsWith("role:")));
          if (group) document.querySelector(`.voxel-away[data-side="${group.side}"]`).click();
          return group?.ids ?? [];
        });
        const gone = ids.find((id) => id.startsWith("role:"));
        expect(gone, `${what}: el aviso es de ${ids}`);
        await page.clock.runFor(200);
        expect((await camera()).flying && (await camera()).mode === "manual", `${what}: no estaba volando`);
        await leave(page, gone.slice(5));
        await page.clock.runFor(4000);
        const end = await camera();
        if (end.flying || end.mode !== "manual" || !(await inSight(page)).length) bad.push(`${what}: modo ${end.mode}, volando ${end.flying}`);
        await drag(what);
        notes.push("aviso de varias y una que se va");
      }
      // Home, and a trip that turns back: the overview is where it says it is
      for (const ms of [60, 250]) {
        const what = `Inicio a los ${ms} ms, y un viaje arrepentido`;
        await page.evaluate(() => window.__aoScene.focus(null));
        await page.clock.runFor(1000);
        await nobodySpeaks(page);
        const home = await camera();
        await page.evaluate(() => window.__aoScene.look({ target: [0, 0, 0], azimuth: 200, elevation: 30, distance: 60 }));
        await page.clock.runFor(500);
        await page.focus("canvas#scene");
        await page.keyboard.press("Home");
        await page.clock.runFor(ms);
        expect((await camera()).flying, `${what}: no estaba volando`);
        await roundTrip(what);
        await page.clock.runFor(3000);
        const end = await camera();
        if (end.mode !== "overview" || apart(end, home) > 0.1) bad.push(`${what}: modo ${end.mode}, a ${apart(end, home).toFixed(0)} bloques de la vista general`);
      }
      // and the window changes on the way: it is framed for the one there is now, as when it changes with nothing going on
      {
        const what = "Inicio, un viaje arrepentido y otra ventana";
        await page.evaluate(() => window.__aoScene.look({ target: [0, 0, 0], azimuth: 200, elevation: 30, distance: 60 }));
        await page.clock.runFor(500);
        await page.focus("canvas#scene");
        await page.keyboard.press("Home");
        await page.clock.runFor(250);
        expect((await camera()).flying, `${what}: no estaba volando`);
        const { width, height } = page.viewportSize();
        await roundTrip(what, () => resizeTo(page, 500, 800));
        await page.clock.runFor(3000);
        const end = await camera();
        await resizeTo(page, width, height);
        await resizeTo(page, 500, 800);
        await page.clock.runFor(500);
        const framed = await camera();
        if (end.mode !== "overview" || apart(end, framed) > 1) bad.push(`${what}: modo ${end.mode}, a ${apart(end, framed).toFixed(0)} bloques del encuadre de esa ventana`);
        notes.push("otra ventana durante el viaje");
      }
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    expect(!bad.length, `${bad.length} fallas: ${bad.join(" | ")}`);
    return notes.join("; ");
  },
  async "move.arrival"(browser) {
    const { context, page } = await open(browser, { fixture: "lod", query: "&qa-ambient=0&staged=1&pose=overview", at: 3000 });
    try {
      await page.evaluate(() => window.__ao.setCount(6));
      await page.clock.runFor(4000);
      await page.mouse.move(320, 200);
      await page.mouse.down();
      for (let i = 1; i <= 6; i++) { await page.mouse.move(320 + i * 20, 200); await page.clock.runFor(16); }
      await page.clock.runFor(3000);
      const before = (await stats(page)).camera.target;
      await page.evaluate(() => window.__ao.setCount(7));
      await page.clock.runFor(3000);
      const after = (await stats(page)).camera.target;
      await page.mouse.up();
      expect(Math.hypot(...sub3(after, before)) < 1e-6, `una isla nueva movió el objetivo ${Math.hypot(...sub3(after, before))}`);
      // the islands leave while it looks at the last of them: the next gesture brings one back into the frame
      await page.evaluate(() => { const { recipes } = window.__aoScene.stats(), at = recipes.find((r) => r.agentId === "role:Explore"); window.__aoScene.look({ target: [at.x, 0, at.z], azimuth: 30, elevation: 40, distance: 60 }); });
      await page.evaluate(() => window.__ao.setCount(1));
      await page.clock.runFor(3000);
      await dragWith(page, { px: 20 });
      await page.clock.runFor(2000);
      expect((await inSight(page)).length > 0, "se fueron las islas y al moverse no apareció ninguna");
      return "isla nueva sin mover; al irse las islas, el gesto siguiente vuelve a una";
    } finally { await context.close(); }
  },
  // AC31: with a card, the history or both, who speaks does not move the overview, and Home ends where it does without them.
  async "panels.home"(browser) {
    const notes = [];
    for (const query of ["", "&tarea=paralelo", "&tarea=permisos"]) for (const size of [[1670, 940], [1280, 800]]) {
      const { context, page, errors } = await open(browser, { query: `&qa-ambient=0&sessions=8${query}`, size });
      try {
        const where = `${query || "islas"} a ${size.join("x")}`;
        const camera = async () => (await stats(page)).camera;
        const apart = (a, b) => Math.max(Math.hypot(...sub3(a.target, b.target)), Math.abs(a.distance - b.distance));
        const speak = (id) => page.evaluate((who) => window.__aoScene.focus(who), id);
        const home = async () => { await page.focus("canvas#scene"); await page.keyboard.press("Home"); await page.clock.runFor(2500); return camera(); };
        const history = () => page.evaluate(() => document.querySelector("[data-fid='voxel-history-toggle']").click());
        const ids = await page.evaluate(() => ["main", ...window.__ao.world().islands.map((i) => i.agentId)]), alone = new Map();
        for (const id of ids) { await speak(id); alone.set(id, await home()); }
        let moved = 0;
        for (const what of ["la ficha", "el historial", "los dos"]) {
          await speak(ids[0]);
          await home();
          if (what !== "la ficha") await history();
          if (what !== "el historial") await page.mouse.click(...await islandPoint(page));
          await page.clock.runFor(3000);
          const parts = await page.evaluate(() => [!!document.querySelector(".voxel-card"), !!document.querySelector(".voxel-history:not([hidden])")]);
          expect(parts[0] === (what !== "el historial") && parts[1] === (what !== "la ficha"), `${where}: no se abrió ${what}: ${parts}`);
          const before = await camera();
          for (const id of ids.slice(1)) {
            await speak(id);
            await page.clock.runFor(10000); // past the 8 s that who speaks waits for the hand
            const off = apart(await camera(), before);
            expect(off < 1e-3, `${where}, con ${what}: habla ${id} y la vista se corre ${off.toFixed(3)}`);
          }
          for (const id of ids) {
            await speak(id);
            const off = apart(await home(), alone.get(id));
            expect(off < 1e-3, `${where}, con ${what}: con ${id}, Inicio termina a ${off.toFixed(3)} de donde termina sin`);
            moved = Math.max(moved, apart(alone.get(id), alone.get(ids[0])));
          }
          if (what !== "la ficha") await history();
          await page.evaluate(() => document.querySelector(".voxel-card__close")?.click());
          await page.clock.runFor(500);
        }
        expect(moved > 1, `${where}: hable quien hable la vista es la misma, así que no prueba nada`);
        expect(!errors.length, errors.join("; "));
        notes.push(where);
      } finally { await context.close(); }
    }
    return `ficha, historial y los dos, hable quien hable: ${notes.join(", ")}`;
  },
  // AC30: the island whose card opens is in sight and with its sign, from the overview; then nothing moves the camera but Home.
  async "card.sight"(browser) {
    const notes = [], bad = [];
    for (const query of ["", "&tarea=paralelo", "&tarea=permisos"]) for (const size of [[1280, 800], [900, 600], [640, 400]]) {
      const { context, page, errors } = await open(browser, { query: `&qa-ambient=0${query}`, size });
      try {
        const camera = async () => (await stats(page)).camera, where = `${query || "islas"} a ${size.join("x")}`;
        const apart = (a, b) => Math.max(Math.hypot(...sub3(a.target, b.target)), Math.abs(a.distance - b.distance));
        const ids = await page.evaluate(() => ["main", ...window.__ao.world().islands.map((i) => i.agentId)]);
        let opened = 0, moved = 0, far = 0, least = 1, worst = "";
        for (const [i, id] of ids.entries()) {
          await nobodySpeaks(page);
          const home = await camera();
          /** A point of its sign, or else of its blocks, that the pointer reaches. */
          const at = await page.evaluate((who) => {
            const free = (x, y) => document.elementFromPoint(x, y)?.id === "scene", sign = window.__aoScene.stats().signs.find((s) => s.id === who);
            if (sign) return [(sign.box.left + sign.box.right) / 2, (sign.box.top + sign.box.bottom) / 2];
            const signs = window.__aoScene.stats().signs.map(({ box }) => box);
            for (let y = 3; y < innerHeight; y += 6) for (let x = 3; x < innerWidth; x += 6) {
              if (free(x, y) && window.__aoScene.islandAt(x, y) === who && !signs.some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)) return [x, y];
            }
            return null;
          }, id);
          if (!at) continue; // out of the frame: `away.reach` goes to it by its notice
          await page.mouse.click(...at);
          await page.clock.runFor(2000);
          const seen = await page.evaluate((who) => {
            const sign = [...document.querySelectorAll(".voxel-label")].find((e) => e.dataset.agentId === who);
            return { picked: window.__aoScene.stats().picked[0], card: !!document.querySelector(".voxel-card"), sign: !!sign && sign.style.display !== "none" && sign.style.visibility !== "hidden" };
          }, id);
          seen.share = (await openShares(page))[id];
          expect(seen.card && seen.picked === id, `${where}: el clic en ${id} abrió ${seen.picked}`);
          if (seen.share < least) [least, worst] = [seen.share, id];
          if (seen.share < 0.3 || !seen.sign) bad.push(`${where}, ${id}: se ve ${(100 * seen.share).toFixed(0)} %${seen.sign ? "" : ", sin cartel"}`);
          opened++;
          const shown = await camera(), off = apart(shown, home);
          if (off > 1e-3) moved++;
          far = Math.max(far, off);
          await page.evaluate((who) => window.__aoScene.focus(who), ids[(i + 1) % ids.length]);
          await page.clock.runFor(10000);
          expect(apart(await camera(), shown) < 1e-6, `${where}, ficha de ${id}: al cambiar quién habla la cámara se movió`);
          await page.evaluate(() => { window.__aoScene.focus(null); document.querySelector(".voxel-card__close").click(); });
          await page.clock.runFor(2000);
          expect(apart(await camera(), shown) < 1e-6, `${where}, ficha de ${id}: al cerrarla la cámara se movió`);
        }
        expect(opened >= 2 && !errors.length, `${where}: se abrieron ${opened}; ${errors.join("; ")}`);
        notes.push(`${where} ${opened} de ${ids.length}, ${moved} con corrimiento (${far.toFixed(0)} bloques el mayor), la que menos se ve ${(100 * least).toFixed(0)} % (${worst})`);
      } finally { await context.close(); }
    }
    expect(!bad.length, bad.join(" | "));
    return notes.join("; ");
  },
  // A double click on an island that its card would cover still goes to that island, though the camera is already taking it out.
  async "card.dblclick"(browser) {
    const done = [];
    for (const size of [[1280, 800], [900, 600], [640, 400]]) {
      const { context, page } = await open(browser, { query: "&qa-ambient=0&tarea=permisos", size });
      try {
        await nobodySpeaks(page);
        const right = 16 + Math.min(360, size[0] - 32), middle = 16 + (size[1] - 240) / 2, ids = await page.evaluate(() => window.__ao.world().islands.map((i) => i.agentId));
        // an island with most of it where the card will be, and some of it out, where the second click still finds the world
        for (const id of ids) {
          if (!await bringTo(page, id, [right - 14, middle])) continue;
          const at = await page.evaluate(([who, from]) => {
            const signs = window.__aoScene.stats().signs.map(({ box }) => box);
            for (let x = innerWidth - 3; x > from + 6; x -= 3) for (let y = 5; y < innerHeight; y += 5) {
              if (window.__aoScene.islandAt(x, y) === who && document.elementFromPoint(x, y)?.id === "scene" && !signs.some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)) return [x, y];
            }
            return null;
          }, [id, right]);
          if (!at) continue;
          await page.mouse.move(...at);
          await page.mouse.down({ clickCount: 1 });
          await page.mouse.up({ clickCount: 1 });
          await page.clock.runFor(200);
          // the camera has to be on its way, and the second click has to reach the world: otherwise this island proves nothing
          const ready = (await stats(page)).camera.flying && await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, at) === "scene";
          if (ready) {
            await page.mouse.down({ clickCount: 2 });
            await page.mouse.up({ clickCount: 2 });
            await page.clock.runFor(2500);
            const { camera, picked } = await stats(page);
            expect(camera.mode === "island" && camera.selectedIsland === id && picked[0] === id, `${size.join("x")}: doble clic en ${id} terminó en ${camera.mode} ${camera.selectedIsland}, ficha de ${picked[0]}`);
            done.push(`${id} a ${size.join("x")}`);
            break;
          }
          await page.evaluate(() => document.querySelector(".voxel-card__close")?.click());
          await page.clock.runFor(1500);
        }
      } finally { await context.close(); }
    }
    expect(done.length > 0, "en ningún tamaño la ficha tapó la isla con el segundo clic sobre el mundo: no prueba nada");
    return `${done.length} de 3 tamaños: ${done.join(", ")}`;
  },
  // The card moves the camera that the person placed only if it covers the island, over the plan, and never farther away; and the sign
  // that was there is still there. With the island in the middle, on one of its persons, and with it where the card opens.
  async "card.near"(browser) {
    const notes = [], bad = [];
    for (const size of [[1670, 940], [640, 400]]) {
      const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&personas=12", size });
      const count = { quietas: 0, corridas: 0, personas: 0, "con cartel": 0 }, views = [];
      for (const id of ["main", "role:software-architect", "role:software-engineer"]) for (const [azimuth, elevation] of [[38, 35], [200, 20]]) {
        for (const distance of [15, 30, 60, 100, 170]) for (const what of id === "role:software-engineer" ? ["isla", "persona"] : ["isla"]) views.push([id, azimuth, elevation, distance, what]);
        for (const distance of [60, 100, 170]) views.push([id, azimuth, elevation, distance, "bajo la ficha"]); // in the wide window the card is far from the middle
      }
      try {
        await nobodySpeaks(page);
        const camera = async () => (await stats(page)).camera, away = (a, b) => Math.hypot(...sub3(a.position, b.position));
        for (const [id, azimuth, elevation, distance, what] of views) {
          const where = `${size.join("x")}, ${id} (${what}) desde ${distance}, azimut ${azimuth}`;
          await lookAt(page, id, azimuth, elevation, distance);
          if (what === "bajo la ficha") {
            await bringTo(page, id, [16 + Math.min(360, size[0] - 32) / 2, 16 + (size[1] - 240) / 2]);
            await page.clock.runFor(1000);
          }
          // a person by its name, or by its body where nothing is over it
          const before = await camera(), at = what !== "persona" ? await pointOn(page, id) : await page.evaluate((who) => {
            const { tags, signs, agents } = window.__aoScene.stats(), free = ([x, y]) => document.elementFromPoint(x, y)?.id === "scene";
            const name = tags.map(({ box: b }) => [(b.left + b.right) / 2, (b.top + b.bottom) / 2]).find(free);
            return name ?? agents.filter((a) => a.id === who && a.screenPx >= 24).map((a) => [a.screen[0] * innerWidth, (a.screen[1] + a.screen[2]) / 2 * innerHeight])
              .find(([x, y]) => free([x, y]) && window.__aoScene.islandAt(x, y) === who && !signs.some(({ box: b }) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)) ?? null;
          }, id);
          if (!at) continue;
          const signed = async () => (await stats(page)).signs.some((sign) => sign.id === id), had = await signed();
          await page.mouse.click(...at);
          await page.clock.runFor(2000);
          const after = await camera(), { picked } = await stats(page);
          expect(picked[0] === id && await page.evaluate(() => !!document.querySelector(".voxel-card")), `${where}: el clic abrió ${picked}`);
          if (what === "persona" && picked[1]) count.personas++;
          if (after.distance > before.distance * 1.001) bad.push(`${where}: se aleja de ${before.distance.toFixed(0)} a ${after.distance.toFixed(0)}`);
          const ended = (await openShares(page))[id], went = away(after, before);
          if (had) count["con cartel"]++;
          if (had && !await signed()) bad.push(`${where}: tenía cartel y con la ficha no${went > 1e-3 ? `, y se movió ${went.toFixed(0)}` : ""}`);
          // the same view with the card open, as tall as it can be: what the camera had to decide with
          await page.evaluate(() => { const card = document.querySelector(".voxel-card"); card.style.height = getComputedStyle(card).maxHeight; });
          await page.evaluate((c) => window.__aoScene.look({ target: c.target, azimuth: c.azimuth, elevation: c.elevation, distance: c.distance }), before);
          await page.clock.runFor(1000);
          const open = (await openShares(page))[id], framed = (await openShares(page, true))[id], keeps = await signed() || !had;
          if (went > 1e-3) count.corridas++;
          else count.quietas++;
          if (open >= 0.75 * framed && keeps && went > 1e-3) bad.push(`${where}: se veía ${(100 * open).toFixed(0)} de ${(100 * framed).toFixed(0)} % y se movió ${went.toFixed(0)}`);
          if (framed > 0.95 && open < 0.4 && ended < open + 0.1) bad.push(`${where}: la ficha la tapa (${(100 * open).toFixed(0)} %) y queda en ${(100 * ended).toFixed(0)} %`);
          await closeCard(page);
        }
        expect(count.quietas > 5 && count.corridas > 2 && count.personas > 2 && count["con cartel"] > 5 && !errors.length, `${size.join("x")}: ${JSON.stringify(count)}: no prueba nada; ${errors.join("; ")}`);
        notes.push(`${size.join("x")} ${JSON.stringify(count)}`);
      } finally { await context.close(); }
    }
    expect(!bad.length, bad.join(" | "));
    return notes.join("; ");
  },
  // Times: the frame of the click, against the ones before it, from the overview, near and with the island where the card opens, also with
  // 31 islands. To run with nothing else in this computer.
  async "card.cost"(browser) {
    const notes = [], slow = [];
    for (const [fixture, query, ids] of [["islas", "&qa-ambient=0", ["main", "role:software-architect"]], ["islas", "&qa-ambient=0&tarea=paralelo", ["main", "role:Explore"]], ["viaje", "&session=3&qa-ambient=0", ["main", "big:0", "big:12"]]]) for (const size of [[1670, 940], [900, 600]]) {
      const { context, page } = fixture === "viaje" ? await viaje(browser, query, { size }) : await open(browser, { fixture, query, size });
      try {
        let worst = 0, calm = 0, where = "", opened = 0, moved = 0, general = 0;
        const step = async () => { const t = performance.now(); await page.clock.runFor(16); return performance.now() - t; };
        for (const id of ids) for (const [what, distance] of [["la vista general", 0], ...[15, 30, 60, 100, 170].map((d) => ["el medio", d]), ...[60, 100, 170].map((d) => ["bajo la ficha", d])]) {
          if (distance) await lookAt(page, id, 38, 35, distance);
          else await nobodySpeaks(page);
          if (what === "bajo la ficha") await bringTo(page, id, [196, 16 + (size[1] - 240) / 2]);
          await page.clock.runFor(1000);
          const at = await pointOn(page, id);
          if (!at) continue;
          for (let i = 0; i < 8; i++) calm = Math.max(calm, await step());
          if (fixture === "viaje") await lendCard(page);
          const before = (await stats(page)).camera;
          await page.mouse.click(...at);
          for (let i = 0; i < 4; i++) { const ms = await step(); if (ms > worst) [worst, where] = [ms, `${id}, ${what}${distance ? ` desde ${distance}` : ""}`]; }
          await page.clock.runFor(1500);
          const { camera: after, picked } = await stats(page);
          if (picked[0] === id && await page.evaluate(() => (document.querySelector(".voxel-card")?.offsetWidth ?? 0) > 0)) {
            opened++;
            if (!distance) general++;
            if (Math.hypot(...sub3(after.position, before.position)) > 1e-3) moved++;
          }
          await closeCard(page);
        }
        const name = `${query} a ${size.join("x")}`;
        expect(opened >= ids.length * 5 && general > 0 && moved > 0, `${name}: ${opened} fichas abiertas, ${general} desde la vista general y ${moved} con la cámara corrida: no prueba nada`);
        if (worst > 50) slow.push(`${name}: ${worst.toFixed(0)} ms, ${where}`);
        notes.push(`${name}: ${worst.toFixed(0)} ms al abrir (${where}), ${calm.toFixed(0)} sin abrir; ${opened} fichas, ${general} desde la vista general, ${moved} corridas`);
      } finally { await context.close(); }
    }
    expect(!slow.length, `cuadros de más de 50 ms: ${slow.join("; ")} (${notes.join("; ")})`);
    return notes.join("; ");
  },
  // The window changes with a card open: the camera put by hand stays, whatever the card covers then; the overview is looked at once, when
  // the size is the last one, and the island of the card is in sight.
  async "card.resize"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0", size: [1280, 800] });
    try {
      const camera = async () => (await stats(page)).camera, same = (a, b) => Math.hypot(...sub3(a.target, b.target)) + Math.hypot(...sub3(a.position, b.position)), id = "role:software-architect";
      const resize = async (width, height) => { await page.setViewportSize({ width, height }); await sleep(120); await page.clock.runFor(50); };
      const pick = async () => {
        await closeCard(page); // Home with a card open leaves the card where it is, over the sign to click on
        await nobodySpeaks(page);
        const box = await page.evaluate((who) => window.__aoScene.stats().signs.find((x) => x.id === who).box, id);
        await page.mouse.click((box.left + box.right) / 2, (box.top + box.bottom) / 2);
        await page.clock.runFor(2000);
        expect((await stats(page)).picked[0] === id, "no se abrió la ficha");
      };
      const notes = [];
      for (const [name, spot] of [["a la vista", [760, 330]], ["fuera de la vista", [-200, 330]]]) {
        await pick();
        await bringTo(page, id, spot);
        await page.clock.runFor(1000);
        const before = await camera(), open = (await openShares(page))[id];
        expect(before.mode === "manual" && (name === "a la vista" ? open > 0.7 : open < 0.05), `${name}: modo ${before.mode}, se ve ${(100 * open).toFixed(0)} %`);
        for (const [w, h] of [[1100, 700], [700, 500], [1400, 860]]) {
          await resize(w, h);
          await page.clock.runFor(2000);
          const off = same(await camera(), before);
          expect(off < 1e-9, `${name}, a mano, ventana de ${w}x${h}: la cámara se mueve ${off.toFixed(1)} bloques`);
        }
        await resize(1280, 800);
        await page.clock.runFor(1000);
        notes.push(`${name} quieta en 3 tamaños`);
      }
      // in the overview: while the window changes no flight begins, and after it, one
      await pick();
      let flights = 0, was = false;
      const watch = async () => { const { flying } = await camera(); if (flying && !was) flights++; was = flying; };
      for (let i = 1; i <= 12; i++) { await resize(1280 - i * 30, 800 - i * 15); await watch(); }
      expect(flights === 0, `mientras cambia el tamaño empieza ${flights} vuelos`);
      for (let i = 0; i < 40; i++) { await page.clock.runFor(50); await watch(); }
      const share = (await openShares(page))[id];
      expect(flights === 1 && share > 0.3 && (await stats(page)).signs.some((sign) => sign.id === id), `en la vista general: ${flights} vuelos y la isla de la ficha se ve ${(100 * share).toFixed(0)} %`);
      return `${notes.join(", ")}; en la vista general, 12 cambios de tamaño seguidos y ${flights} vuelo, la isla se ve ${(100 * share).toFixed(0)} %`;
    } finally { await context.close(); }
  },
  // The island of the open card leaves: the overview is framed again, as Home would.
  async "card.gone"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&codex=1" });
    try {
      const camera = async () => (await stats(page)).camera, apart = (a, b) => Math.max(Math.hypot(...sub3(a.target, b.target)), Math.abs(a.distance - b.distance));
      await arrive(page, "rol-nuevo", "general");
      await page.clock.runFor(6000);
      await nobodySpeaks(page);
      const id = await page.evaluate(() => window.__ao.world().islands.find((i) => i.agentId.includes("rol-nuevo")).agentId);
      const point = () => page.evaluate((who) => {
        const sign = window.__aoScene.stats().signs.find((s) => s.id === who);
        if (sign) return [(sign.box.left + sign.box.right) / 2, (sign.box.top + sign.box.bottom) / 2];
        for (let y = 3; y < innerHeight; y += 6) for (let x = 3; x < innerWidth; x += 6) if (document.elementFromPoint(x, y)?.id === "scene" && window.__aoScene.islandAt(x, y) === who) return [x, y];
        return null;
      }, id);
      const at = await point();
      expect(at, "la isla nueva no está en la vista general");
      await page.mouse.click(...at);
      await page.clock.runFor(2000);
      const before = await camera();
      expect((await stats(page)).picked[0] === id && before.mode === "overview", `ficha de ${(await stats(page)).picked[0]}, modo ${before.mode}`);
      await leave(page, "rol-nuevo");
      await page.clock.runFor(4000);
      const after = await camera();
      expect(!(await stats(page)).recipes.some((r) => r.agentId === id), "la isla sigue");
      await nobodySpeaks(page);
      const home = await camera();
      expect(apart(before, home) > 1, "sin la isla la vista general es la misma: no prueba nada");
      expect(apart(after, home) < 0.05, `al irse la isla de la ficha, la cámara queda a ${apart(after, home).toFixed(1)} de la vista general`);
      expect(!errors.length, errors.join("; "));
      return `se reencuadra: estaba a ${apart(before, home).toFixed(0)} bloques de donde termina`;
    } finally { await context.close(); }
  },
  // With the islands floating, the signs that settled stay in their place: a notice next to one does not push it a second later.
  async "away.float"(browser) {
    const { context, page } = await viaje(browser, "&session=3", { size: [900, 600] });
    try {
      const { recipes } = await stats(page), jumped = [];
      let signs = 0, notices = 0, own = 0;
      for (let i = 0; i < 12; i++) {
        const at = recipes[i * 7 % recipes.length];
        for (const x of [24, 16, 8, 0]) { // it arrives from the side
          await page.evaluate((v) => window.__aoScene.look(v), { target: [at.x + x, 0, at.z], azimuth: i * 77 % 360, elevation: 25 + i % 4 * 12, distance: 150 + i % 4 * 70 });
          await page.clock.runFor(50);
        }
        await page.clock.runFor(450);
        const settled = await stats(page);
        for (let t = 1; t <= 4; t++) {
          await page.clock.runFor(250);
          const now = new Map((await stats(page)).signs.map((sign) => [sign.id, sign]));
          for (const { id, slot, level, box } of settled.signs) {
            const is = now.get(id), far = is ? Math.hypot(is.box.left - box.left, is.box.top - box.top) : Infinity;
            if (is && is.slot === slot && is.level === level && far <= 12) continue;
            // another island that floats into its place moves it too (ADR 0044), with no notice near
            if (settled.away.notices.some(({ box: b }) => b.left < box.right + 8 && b.right > box.left - 8 && b.top < box.bottom + 8 && b.bottom > box.top - 8)) jumped.push(`vista ${i}, ${id} a los ${t * 250} ms: ${far.toFixed(0)} px`);
            else own++;
            now.clear();
            break;
          }
          if (!now.size) break;
        }
        signs += settled.signs.length;
        notices += settled.away.notices.length;
      }
      expect(signs > 20 && notices > 12 && (await stats(page)).ambientLive, `${signs} carteles y ${notices} avisos: no prueba nada`);
      expect(!jumped.length, jumped.join("; "));
      return `12 vistas, ${signs} carteles y ${notices} avisos: ninguno saltó por un aviso en el segundo que sigue (${own} por el flote de otra isla)`;
    } finally { await context.close(); }
  },
  // With the camera still, the sign that opens under the pointer grows away from the notices, and none moves because of it.
  async "away.hover"(browser) {
    const { context, page } = await viaje(browser, "&session=3&qa-ambient=0", { size: [900, 600] });
    try {
      const { recipes } = await stats(page), bad = [];
      let opened = 0, beside = 0, shut = 0;
      for (let i = 0; i < 48; i++) {
        const at = recipes[i * 7 % recipes.length];
        await page.mouse.move(1, 1);
        await page.evaluate((v) => window.__aoScene.look(v), { target: [at.x, 0, at.z], azimuth: i * 77 % 360, elevation: 25 + i % 4 * 12, distance: 260 + i % 4 * 80 });
        await page.clock.runFor(1000);
        const { signs, away } = await stats(page);
        for (const { id, level, box } of signs) {
          if (level === "full") continue;
          await page.mouse.move((box.left + box.right) / 2, (box.top + box.bottom) / 2);
          const seen = await page.evaluate((who) => {
            const sign = [...document.querySelectorAll(".voxel-label")].find((e) => e.dataset.agentId === who), notices = [...document.querySelectorAll(".voxel-away")].filter((e) => !e.hidden && e.style.visibility !== "hidden").map((e) => e.getBoundingClientRect());
            if (!sign || sign.dataset.level !== "full" || sign.style.visibility === "hidden") return null;
            const a = sign.getBoundingClientRect(), within = (room) => notices.filter((b) => a.left < b.right + room && a.right > b.left - room && a.top < b.bottom + room && a.bottom > b.top - room).length;
            return { over: within(0), near: within(80) };
          }, id);
          if (!seen) { shut++; continue; }
          opened++;
          if (seen.near) beside++;
          if (seen.over) bad.push(`vista ${i}, ${id}: se abre con ${seen.over} avisos encima`);
        }
        const now = (await stats(page)).away.notices, still = away.notices.every(({ side, box }) => now.some((n) => n.side === side && Math.abs(n.box.left - box.left) + Math.abs(n.box.top - box.top) < 1));
        if (!still) bad.push(`vista ${i}: un aviso se corrió al pasar el puntero`);
      }
      expect(opened > 10 && beside > 2, `${opened} carteles abiertos, ${beside} cerca de un aviso, ${shut} sin abrirse: no prueba nada`);
      expect(!bad.length, bad.join(" | "));
      return `${opened} carteles abiertos bajo el puntero, ${beside} a menos de 80 px de un aviso, y ninguno debajo; ${shut} sin lugar para abrirse`;
    } finally { await context.close(); }
  },
  // AC9: 30 islands in 640x400: from anywhere, every island is reached by its notice, with the mouse and from the keyboard.
  async "away.reach"(browser) {
    const { context, page, errors } = await viaje(browser, "&session=3&qa-ambient=0");
    try {
      const ids = Object.keys(await openShares(page)), clicks = { mouse: 0, keys: 0 }, bad = [];
      expect(ids.length >= 25, `solo ${ids.length} islas`);
      let most = 0;
      for (const [i, id] of ids.entries()) for (const way of ["mouse", "keys"]) {
        if (i % 2) await nobodySpeaks(page);
        else { // up close, looking somewhere else
          const at = await page.evaluate((who) => window.__aoScene.stats().recipes.find((r) => r.agentId === who), ids[(i + 7) % ids.length]);
          await page.evaluate((v) => window.__aoScene.look(v), { target: [at.x, 0, at.z], azimuth: i * 47 % 360, elevation: 25 + i % 4 * 12, distance: 70 + i % 5 * 30 });
          await page.clock.runFor(700);
        }
        let n = 0;
        for (; n < 5; n++) {
          const { groups, notices } = await awayOf(page), group = groups.find((g) => g.ids.includes(id));
          if (!group) break;
          const { box } = notices.find((notice) => notice.side === group.side);
          if (way === "mouse") await page.mouse.click((box.left + box.right) / 2, (box.top + box.bottom) / 2);
          else {
            await page.focus("canvas#scene");
            for (let k = 0; k < 5 && await page.evaluate(() => document.activeElement?.dataset.side) !== group.side; k++) await page.keyboard.press("Tab");
            await page.keyboard.press("Enter");
          }
          await page.clock.runFor(1500);
          const focused = await page.evaluate(() => { const el = document.activeElement; return el?.id === "scene" || (el?.matches(".voxel-away") && !el.hidden) || el === document.body; });
          expect(focused, `${id}: el foco quedó en algo que ya no está`);
          clicks[way]++;
        }
        const share = (await openShares(page))[id];
        if (n === 5 || share < 0.05) bad.push(`${id} (${way}): ${n} pasos y se ve ${(100 * share).toFixed(0)} %`);
        most = Math.max(most, n);
      }
      expect(!bad.length && !errors.length, [...bad, ...errors].join(" | "));
      expect(clicks.mouse > 5 && clicks.keys > 5, `solo ${clicks.mouse} clics y ${clicks.keys} con el teclado: no prueba nada`);
      expect(most <= 1, `hacen falta ${most} clics seguidos, y 0066 dice que siempre alcanza uno`);
      expect(await page.evaluate(() => window.__ao.picks?.().length ?? 0) === 0, "un aviso abrió una ficha");
      return `${ids.length} islas; ${clicks.mouse} clics y ${clicks.keys} con Tab y Enter, ${most} seguidos como mucho`;
    } finally { await context.close(); }
  },
  // AC9: nothing out of sight goes without its notice, and no notice is over a panel, an arrow, a sign or another one.
  async "away.panels"(browser) {
    const bad = [], notes = [];
    for (const [query, size] of [["", [640, 400]], ["&tarea=paralelo&sessions=8", [640, 400]], ["&tarea=permisos&sessions=8", [900, 600]], ["&tarea=paralelo&sessions=8&limites=ok", [1280, 800]]]) {
      const { context, page, errors } = await open(browser, { query: `&qa-ambient=0${query}`, size });
      try {
        const ids = Object.keys(await openShares(page));
        let views = 0, told = 0, hidden = 0;
        for (const what of ["nada", "la ficha", "los dos"]) {
          if (what === "la ficha") { await nobodySpeaks(page); await page.mouse.click(...await islandPoint(page)); }
          if (what === "los dos") await page.evaluate(() => document.querySelector("[data-fid='voxel-history-toggle']").click());
          await page.clock.runFor(1500);
          for (let i = 0; i < 9; i++) {
            if (i === 0) await nobodySpeaks(page);
            else {
              const at = await page.evaluate((who) => window.__aoScene.stats().recipes.find((r) => r.agentId === who), ids[i % ids.length]);
              await page.evaluate((v) => window.__aoScene.look(v), { target: [at.x, 0, at.z], azimuth: i * 77 % 360, elevation: 20 + i % 5 * 12, distance: 60 + i % 4 * 90 });
              await page.clock.runFor(1000);
            }
            const { bad: wrong, groups } = await awayOf(page), shares = await openShares(page), where = `${query || "islas"} a ${size.join("x")} con ${what}, vista ${i}`;
            bad.push(...wrong.map((why) => `${where}: ${why}`));
            for (const [id, share] of Object.entries(shares)) {
              const says = groups.some((g) => g.ids.includes(id));
              if (share === 0 && !says) bad.push(`${where}: ${id} no se ve y no tiene aviso`);
              if (share > 0.35 && says) bad.push(`${where}: ${id} se ve (${(100 * share).toFixed(0)} %) y tiene aviso`);
              hidden += share === 0;
            }
            views++;
            told += groups.length;
          }
        }
        expect(hidden > 5 && !errors.length, `${query}: ${hidden} islas fuera de la vista; ${errors.join("; ")}`);
        notes.push(`${query || "islas"} a ${size.join("x")}: ${views} vistas, ${told} avisos, ${hidden} islas sin verse`);
      } finally { await context.close(); }
    }
    expect(!bad.length, `${bad.length}: ${bad.slice(0, 8).join(" | ")}`);
    return notes.join("; ");
  },
  // A hub in the frame and under a panel has its notice, that says what its islands do and not the hub, where nobody works.
  async "away.hub"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0&codex=1", size: [900, 600] });
    try {
      await arrive(page, "rol-nuevo", "general");
      await page.clock.runFor(6000);
      await nobodySpeaks(page);
      const corner = await page.evaluate(() => { const b = document.querySelector(".voxel-corner").getBoundingClientRect(); return [(b.left + b.right) / 2, (b.top + b.bottom) / 2]; });
      // from the overview the limit of the camera stops it before the middle of the corner; from here it gets there, and it is smaller than the panel
      await page.evaluate(() => { const r = window.__aoScene.stats().recipes.find((x) => x.agentId === "hub:general"); window.__aoScene.look({ target: [r.x, 0, r.z], azimuth: 38, elevation: 35, distance: 400 }); });
      await page.clock.runFor(1000);
      expect(await bringTo(page, "hub:general", corner), "no llegó a quedar debajo del panel");
      await page.clock.runFor(1000);
      const share = (await openShares(page))["hub:general"], framed = (await openShares(page, true))["hub:general"], { groups, notices } = await awayOf(page), group = groups.find((g) => g.ids.includes("hub:general"));
      expect(framed > 0.9 && share < 0.07, `hub:general está ${(100 * framed).toFixed(0)} % en cuadro y se ve ${(100 * share).toFixed(0)} %: el caso no prueba nada`);
      expect(group, "hub:general está tapado y no tiene aviso");
      const { box, label } = notices.find((n) => n.side === group.side), mark = await page.evaluate(() => window.__ao.world().islands.find((i) => i.agentId.includes("rol-nuevo")).mark);
      expect(label.includes("Nudo general"), `el aviso no lo nombra: ${label}`);
      expect(mark === "work" && /(trabaja|espera respuesta)$/.test(label), `su isla está en «${mark}» y el aviso dice: ${label}`);
      await page.mouse.click((box.left + box.right) / 2, (box.top + box.bottom) / 2);
      await page.clock.runFor(1500);
      const after = (await openShares(page))["hub:general"];
      expect(after > 0.3, `después del clic se ve ${(100 * after).toFixed(0)} %`);
      return `${label}; se ve ${(100 * share).toFixed(0)} % antes y ${(100 * after).toFixed(0)} % después`;
    } finally { await context.close(); }
  },
  // The notices ask for no frame, do not blink and do not move the overview.
  async "away.still"(browser) {
    const { context, page } = await viaje(browser, "&session=3&qa-ambient=0");
    try {
      const look = (azimuth) => page.evaluate((a) => window.__aoScene.look({ target: [0, 0, 0], azimuth: a, elevation: 35, distance: 160 }), azimuth);
      await look(0);
      await page.clock.runFor(1500);
      const told = async () => (await awayOf(page)).notices, first = JSON.stringify(await told());
      expect(JSON.parse(first).length > 1, "menos de dos avisos: no prueba nada");
      const drawn = await delta(page, 10000);
      expect(drawn === 0, `quieta dibujó ${drawn} cuadros en 10 s`);
      expect(JSON.stringify(await told()) === first, "quieta, los avisos cambiaron");
      // a slow pass to one side: an island that leaves does not come and go
      const turns = new Map();
      let was = null, jumps = 0;
      for (let x = -150; x <= 150; x += 2) {
        await page.evaluate((at) => window.__aoScene.look({ target: [at, 0, 0], azimuth: 0, elevation: 35, distance: 160 }), x);
        await page.clock.runFor(32);
        const { groups, notices } = await awayOf(page), now = new Set(groups.flatMap((g) => g.ids));
        if (was) {
          for (const id of new Set([...now, ...was.now])) if (now.has(id) !== was.now.has(id)) turns.set(id, (turns.get(id) ?? 0) + 1);
          for (const { side, box } of notices) { const old = was.notices.find((n) => n.side === side)?.box; if (old && Math.hypot(old.left - box.left, old.top - box.top) > 60) jumps++; }
        }
        was = { now, notices };
      }
      const often = [...turns].filter(([, n]) => n > 2);
      expect(turns.size > 5 && !often.length, `al pasar de largo parpadean: ${JSON.stringify(often)} (cambiaron ${turns.size})`);
      expect(jumps <= 4, `en 150 pasos los avisos saltaron ${jumps} veces`);
      const camera = async () => { await nobodySpeaks(page); return (await stats(page)).camera; }, withThem = await camera();
      await page.addStyleTag({ content: ".voxel-away { display: none !important; }" });
      const without = await camera(), off = Math.max(Math.hypot(...sub3(withThem.target, without.target)), Math.abs(withThem.distance - without.distance));
      expect(off < 1e-3, `con los avisos, Inicio termina a ${off.toFixed(3)}`);
      await page.keyboard.press("F4");
      await page.clock.runFor(500);
      expect(await page.evaluate(() => [...document.querySelectorAll(".voxel-away")].every((el) => el.hidden)), "F4 no quita los avisos");
      return `0 cuadros en 10 s; ${turns.size} islas cambiaron al pasar y ninguna parpadeó; ${jumps} saltos de aviso`;
    } finally { await context.close(); }
  },
  // The first frame of the app already counts its own panels, that come after the world (`panelsLate`): Home ends in the same place.
  async "panels.boot"(browser) {
    const notes = [];
    // where the panels change the view: `permisos` at 1670x940 is framed the same with and without them
    for (const [task, size] of [["paralelo", [1670, 940]], ["permisos", [1280, 800]], ["permisos", [640, 400]]]) {
      const { context, page } = await open(browser, { query: `&qa-ambient=0&sessions=8&limites=ok&tarea=${task}`, size, at: 100, reducedMotion: "reduce" });
      try {
        await page.clock.runFor(100);
        const camera = async () => (await stats(page)).camera, first = await camera();
        const home = async () => { await page.focus("canvas#scene"); await page.keyboard.press("Home"); await page.clock.runFor(100); return camera(); };
        const apart = (a, b) => Math.max(Math.hypot(...sub3(a.target, b.target)), Math.abs(a.distance - b.distance));
        const off = apart(first, await home());
        expect(first.mode === "overview" && off < 1e-3, `${size.join("x")}: la cámara de apertura queda a ${off.toFixed(2)} bloques de la que cuenta los paneles`);
        await page.addStyleTag({ content: ".voxel-corner, .voxel-tools, .voxel-edges { display: none !important; }" });
        const bare = apart(first, await home());
        expect(bare > 1, `${size.join("x")}: sin paneles la cámara es la misma, así que no prueba nada`);
        notes.push(`${task} a ${size.join("x")} (sin contarlos, a ${bare.toFixed(0)} bloques)`);
      } finally { await context.close(); }
    }
    return notes.join(", ");
  },
  // AC11: a drag opens nothing, wherever it ends, also back where it began; a click always opens.
  async "move.open"(browser) {
    const { context, page } = await viaje(browser);
    try {
      const picks = () => page.evaluate(() => window.__ao.picks().length), home = (await stats(page)).camera;
      const back = async () => { await page.evaluate((c) => window.__aoScene.look({ target: c.target, azimuth: c.azimuth, elevation: c.elevation, distance: c.distance }), home); await page.clock.runFor(700); };
      let over = 0;
      for (let i = 0; i < 50; i++) {
        await back();
        // well inside the island: the map goes with the pointer, but 5 px behind it (what a click may shake) and, up and down, up to a fifth less
        const angle = i * 2.4, far = 12 + i % 5 * 20, before = await picks(), room = i % 2 ? 8 : 6 + far * 0.22;
        const from = await islandPoint(page, room) ?? await islandPoint(page, room * 0.7);
        expect(from, `ninguna isla tiene ${(room * 0.7).toFixed(0)} px alrededor`);
        const [x, y] = from, end = i % 2 ? [x + Math.cos(angle) * 2, y + Math.sin(angle) * 2] : [x + Math.cos(angle) * far, y + Math.sin(angle) * far];
        const button = i % 10 === 4 ? "right" : "left";
        await page.mouse.move(x, y);
        await page.mouse.down({ button });
        await page.mouse.move(x + Math.cos(angle) * far, y + Math.sin(angle) * far, { steps: 3 });
        await page.mouse.move(...end, { steps: 2 });
        if (await page.evaluate(([a, b]) => window.__aoScene.islandAt(a, b), end)) over++;
        await page.mouse.up({ button });
        await page.clock.runFor(100);
        expect(await picks() === before, `el arrastre ${i + 1} (${i % 2 ? "de ida y vuelta" : "derecho"}, ${button}) abrió una isla`);
      }
      expect(over >= 40, `solo ${over} de 50 arrastres terminaron sobre una isla`);
      for (let i = 0; i < 50; i++) {
        await back();
        const [x, y] = await islandPoint(page), before = await picks(), shake = i % 3; // a hand that shakes up to 2 px
        await page.mouse.move(x, y);
        await page.mouse.down();
        if (shake) await page.mouse.move(x + shake, y);
        await page.mouse.up();
        expect(await picks() === before + 1, `el clic ${i + 1} (temblor de ${shake} px) no abrió la isla`);
      }
      return `0 de 50 arrastres (${over} terminaron sobre una isla), 50 de 50 clics`;
    } finally { await context.close(); }
  },
  // AC12: «Arrastrar: girar» gives back the old gesture, is remembered, and nothing kept in this computer stops the app from opening.
  async "move.option"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0", init: () => { try { if (!localStorage.getItem("ao.motion")) localStorage.setItem("ao.motion", JSON.stringify({ world: false, agents: true, autoOrbit: false })); } catch { /* ignore */ } } });
    try {
      const camera = async () => (await stats(page)).camera;
      const pressed = () => page.locator("#view li.odrag button").evaluateAll((all) => all.map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`).join());
      const acts = async (button) => {
        await overMain(page);
        const before = await camera();
        await dragWith(page, { button, px: 120, steps: 6 });
        await page.clock.runFor(3000);
        const after = await camera(), px = carried(before, after, 400), angle = turned(after.azimuth, before.azimuth);
        // what is in the middle stays there when it turns, and goes with the pointer when it moves: nothing in between
        return { turns: angle > 2, moves: px > 60, px: Number(px.toFixed(2)), angle: Number(angle.toFixed(3)), clean: angle > 2 ? px < 0.5 : angle < 1e-3 };
      };
      await openOptions(page);
      expect(await pressed() === "Mover:true,Girar:false", `de entrada: ${await pressed()}`);
      const text = await page.locator('#view [data-card="graficos"]').innerText();
      expect(["Arrastrar:", "Seis ajustes", "dos dedos mueven", "flechas o WASD mueven", "Doble clic en el cielo".toLowerCase()].every((t) => text.toLowerCase().includes(t.toLowerCase())), `la tarjeta no explica los gestos: ${text}`);
      await page.locator('#view button[data-drag="turn"]').focus();
      await page.keyboard.press("Enter");
      await page.clock.runFor(500);
      expect(await pressed() === "Mover:false,Girar:true", `al elegir Girar: ${await pressed()}`);
      const check = async (what) => {
        const left = await acts("left"), right = await acts("right");
        expect(left.turns && !left.moves && right.moves && !right.turns && left.clean && right.clean, `${what}: izquierdo ${JSON.stringify(left)}, derecho ${JSON.stringify(right)}`);
        expect((await page.evaluate(() => document.querySelector("canvas#scene").getAttribute("aria-label"))).includes("Arrastrar gira"), `${what}: el nombre de la cámara no lo dice`);
      };
      await page.keyboard.press("Escape");
      await page.clock.runFor(500);
      await check("con Girar");
      await reload(page);
      await finish(page);
      await check("al reabrir");
      const kept = await page.evaluate(() => [Object.keys(localStorage).sort().join(), localStorage.getItem("ao.drag"), localStorage.getItem("ao.motion")]);
      expect(kept[0] === "ao.drag,ao.motion" && kept[1] === "turn" && JSON.parse(kept[2]).world === false, `guardado: ${kept}`);
      await openOptions(page);
      expect(await pressed() === "Mover:false,Girar:true", `opciones al reabrir: ${await pressed()}`);
      await page.locator('#view button[data-drag="move"]').click();
      await page.clock.runFor(500);
      await page.keyboard.press("Escape");
      await page.clock.runFor(500);
      const left = await acts("left");
      expect(left.moves && !left.turns && left.clean, `de vuelta en Mover: ${JSON.stringify(left)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    const inits = {
      "valor roto": () => { try { localStorage.setItem("ao.drag", "{mal"); localStorage.setItem("ao.motion", '{"world":false}'); } catch { /* ignore */ } },
      "vacío": () => { try { localStorage.setItem("ao.drag", ""); localStorage.setItem("ao.motion", '{"world":false}'); } catch { /* ignore */ } },
      "sin permiso": () => { Object.defineProperty(window, "localStorage", { get() { throw new Error("sin permiso"); } }); },
      "lleno": () => { Storage.prototype.setItem = () => { throw new Error("lleno"); }; },
    };
    for (const [name, init] of Object.entries(inits)) {
      const other = await open(browser, { query: "&qa-ambient=0", init });
      try {
        const world = (await stats(other.page)).motion.prefs.world;
        expect(world === !["valor roto", "vacío"].includes(name), `${name}: los otros ajustes quedaron en ${world}`);
        const before = (await stats(other.page)).camera.target;
        await dragWith(other.page, { px: 120 });
        await other.page.clock.runFor(2000);
        expect(Math.hypot(...sub3((await stats(other.page)).camera.target, before)) > 1, `${name}: arrastrar no mueve`);
        expect(!other.errors.length, `${name}: ${other.errors.join("; ")}`);
      } finally { await other.context.close(); }
    }
    return `teclado, clic y reapertura; ${Object.keys(inits).join(", ")} abren igual`;
  },
  // The hint is for who has not used the camera: it leaves by itself, comes back at the next opening, and the first gesture ends it.
  async "move.hint"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0", at: 1000 });
    try {
      const hint = () => page.evaluate(() => document.querySelector(".voxel-hint")?.textContent ?? null), kept = () => page.evaluate(() => localStorage.getItem("ao.drag"));
      await page.clock.runFor(500);
      const text = await hint();
      expect(text?.includes("Arrastrá para moverte"), `al abrir: ${text}`);
      const box = await page.evaluate(() => { const r = document.querySelector(".voxel-hint").getBoundingClientRect(); return [r.left >= 0, r.top >= 0, r.right <= innerWidth, r.bottom <= innerHeight * 0.4, getComputedStyle(document.querySelector(".voxel-hint")).pointerEvents]; });
      expect(box.slice(0, 4).every(Boolean) && box[4] === "none", `la pista no entra o estorba: ${box}`);
      await page.clock.runFor(13000);
      expect(await hint() === null && await kept() === null, "sin usar la cámara, a los 13 s sigue o quedó algo guardado");
      await page.evaluate(() => window.__aoScene.setMotion({ world: false })); // another setting says nothing of the gestures
      await reload(page);
      await page.clock.runFor(1000);
      expect(await hint() !== null, "sin haber usado la cámara, no vuelve a la siguiente apertura");
      await page.mouse.click(320, 200, { button: "right" });
      expect(await hint() !== null, "un clic la sacó");
      await dragWith(page, { px: 60 });
      expect(await hint() === null && await kept() === "move", `después del primer arrastre: ${await hint()}, guardado ${await kept()}`);
      await reload(page);
      await page.clock.runFor(1000);
      expect(await hint() === null, "después de usar la cámara, vuelve");
      return "se va sola, vuelve hasta el primer gesto y no guarda nada más";
    } finally { await context.close(); }
  },
  // The island that is looked at keeps all its detail while the map is dragged over it, with 1, 12 and 25 islands.
  async "move.detail"(browser) {
    const notes = [];
    for (const session of [0, 1, 3]) {
      const { context, page } = await viaje(browser, `&session=${session}&qa-ambient=0`);
      try {
        const { recipes } = await stats(page), hub = (id) => id.startsWith("hub:");
        let frames = 0;
        for (const { agentId, x, z } of recipes.filter((r) => !hub(r.agentId)).slice(0, 6)) {
          await page.evaluate(([tx, tz]) => window.__aoScene.look({ target: [tx, 0, tz], azimuth: 38, elevation: 28, distance: 170 }), [x, z]);
          await page.clock.runFor(1500);
          await page.mouse.move(320, 200);
          await page.mouse.down();
          for (let i = 1; i <= 24; i++) {
            const a = i / 24 * 2 * Math.PI;
            await page.mouse.move(320 + Math.sin(a) * 45, 200 + (1 - Math.cos(a)) * 25);
            await page.clock.runFor(16);
            const s = await stats(page), [tx, , tz] = s.camera.target;
            const nearest = s.recipes.map((r) => ({ id: r.agentId, far: Math.hypot(r.x - tx, r.z - tz) })).sort((p, q) => p.far - q.far)[0].id;
            const shown = s.details.find((d) => d.id === agentId);
            frames++;
            expect(nearest !== agentId || shown.level === "near", `sesión ${session}, ${agentId}: ${shown.level} en el cuadro ${i} del arrastre`);
            expect(s.drawn.islands + s.drawn.scenery <= s.drawn.limit, `sesión ${session}: ${s.drawn.islands + s.drawn.scenery} triángulos, tope ${s.drawn.limit}`);
          }
          await page.mouse.up();
        }
        notes.push(`sesión ${session}: ${frames} cuadros`);
      } finally { await context.close(); }
    }
    return notes.join(", ");
  },
  // N7: a trip owns the camera also from a drag, a glide or a key that were under way.
  async "move.trip"(browser) {
    const { context, page } = await viaje(browser);
    try {
      const notes = [];
      for (const [name, start, end] of [
        ["arrastre", async () => { await page.mouse.move(320, 200); await page.mouse.down(); await page.mouse.move(380, 220, { steps: 3 }); }, () => page.mouse.up()],
        ["envión", () => dragWith(page, { px: 160, steps: 5 }), async () => {}],
        ["tecla", async () => { await page.keyboard.down("ArrowRight"); await page.clock.runFor(100); }, () => page.keyboard.up("ArrowRight")],
      ]) {
        await page.focus("canvas#scene");
        const to = (await page.evaluate(() => window.__ao.world().sessionId)) === "viaje-lod" ? 2 : 1;
        await start();
        await page.evaluate((k) => window.__ao.travel(k, 1), to);
        await page.clock.runFor(100);
        await page.mouse.move(200, 120, { steps: 3 }); // still held
        await wheel(page, 30, 20);
        await fly(page);
        await end();
        await page.clock.runFor(1000);
        const { camera, settled } = await stats(page);
        expect(camera.mode === "overview" && !camera.coasting && camera.keys === 0 && settled, `${name}: modo ${camera.mode}, deslizando ${camera.coasting}, teclas ${camera.keys}`);
        notes.push(name);
      }
      return `el viaje corta ${notes.join(", ")} y termina en la vista general`;
    } finally { await context.close(); }
  },
  async "n6.rest"(browser) {
    const notes = [];
    for (const [name, how] of [["izquierdo", { px: 200, steps: 10, button: "left" }], ["contra el límite", { px: 600, x0: 20, steps: 10, repeat: 3, button: "left" }],
      ["vertical", { px: 0, py: 200, steps: 10, button: "left" }], ["derecho", { px: 200, steps: 10 }], ["Shift+izquierdo", { px: 200, steps: 10, button: "left", shift: true }]]) {
      const { context, page } = await open(browser, { query: "&qa-ambient=0" });
      try {
        const before = (await stats(page)).camera;
        for (let i = 0; i < (how.repeat ?? 1); i++) await dragWith(page, { button: "right", ...how });
        await page.clock.runFor(5000);
        const d = await delta(page, 30000);
        const s = await stats(page);
        expect(d === 0, `${name}: frames +${d} tras soltar`);
        expect(s.camera.coasting === false, `${name}: sigue deslizando`);
        expect(s.settled === true, `${name}: sin asentar`);
        const turns = name === "derecho" || how.shift, went = turns ? turned(s.camera.azimuth, before.azimuth) : Math.hypot(...sub3(s.camera.target, before.target));
        expect(went > 1, `${name}: ${turns ? "giró" : "movió"} ${went}, así que no prueba nada`);
        notes.push(`${name} +0`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0065: at rest eight even steps a second; the fifteen seconds before it as always; the phase neither jumps nor goes back.
  async "rest.pace"(browser) {
    const { context, page } = await open(browser);
    try {
      await page.evaluate(() => {
        const raf = window.requestAnimationFrame, log = [];
        let frames = window.__aoScene.stats().frames;
        window.requestAnimationFrame = (callback) => raf.call(window, (at) => {
          callback(at);
          const s = window.__aoScene.stats();
          if (s.frames !== frames) log.push([performance.now() / 1000, s.clocks.phase]);
          frames = s.frames;
        });
        window.__aoTake = () => log.splice(0);
        window.__aoScene.setAmbient(24, true);
      });
      const take = async (ms) => { await page.clock.runFor(ms); return page.evaluate(() => window.__aoTake()); };
      const whole = (list, name, most = 0.125) => {
        for (const [i, [at, phase]] of list.entries()) {
          expect(at - phase > -0.02 && at - phase < most + 0.03, `${name}: a los ${at} s se ve la fase ${phase}`);
          const jump = i ? phase - list[i - 1][1] : 0;
          expect(jump > -1e-9 && jump < most + 1e-6, `${name}: la fase salta ${jump} s`);
        }
        return list;
      };
      await page.focus("canvas#scene");
      const notes = [];
      for (const late of [0, 37, 71]) { // the rest starts at other points of a step
        await take(late);
        await page.keyboard.press("ArrowLeft");
        await take(8000);
        const before = await take(6500), into = await take(2000), rest = await take(10000);
        await page.keyboard.press("ArrowRight");
        const out = await take(2000);
        whole([...before, ...into, ...rest, ...out], `reposo ${late}`);
        expect(before.length >= 150 && before.length <= 160, `antes de los 15 s: ${before.length} cuadros en 6,5 s`);
        expect(rest.length >= 79 && rest.length <= 81, `en reposo: ${rest.length} cuadros en 10 s`);
        const odd = rest.slice(1).map((x, i) => x[1] - rest[i][1]).filter((d) => Math.abs(d - 0.125) > 1e-6);
        expect(!odd.length, `pasos desparejos en reposo: ${odd}`);
        notes.push(`${before.length}/${rest.length}`);
      }
      // the person's own limit, and nothing at 0
      const own = [];
      for (const [fps, low, high] of [[6, 58, 62], [7, 68, 72], [8, 79, 81], [11, 79, 81], [60, 79, 81], [0, 0, 0]]) {
        await page.evaluate((n) => window.__aoScene.setAmbient(n, true), fps);
        await take(17000);
        const seen = whole(await take(10000), `a ${fps}`, fps < 8 ? 2 / 12 : 0.125).length;
        expect(seen >= low && seen <= high, `con ${fps} elegidos: ${seen} cuadros en 10 s`);
        own.push(`${fps}: ${seen}`);
      }
      return `cuadros en 6,5 s antes y en 10 s de reposo ${notes.join(", ")}; en 10 s según lo elegido ${own.join(", ")}`;
    } finally { await context.close(); }
  },
  // ADR 0065: only the rest is slower. Whatever moves draws the frames it drew with the rest at ten (`986e61a`), each one started at rest.
  async "rest.moves"(browser) {
    const { context, page } = await open(browser, { query: "&proyecto=lista" });
    try {
      await page.evaluate(() => window.__aoScene.setAmbient(24, true));
      const arrive = (id) => page.evaluate((agentId) => {
        const at = Date.now();
        window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: [], agentsRemoved: [], handoffs: [], spawned: [{ sessionId: "fx-islas", agentId, fromAgentId: "main" }],
          agentsUpserted: [["fx-islas", { id: agentId, parentId: "main", role: { key: agentId, label: agentId, color: "#888", team: "general", room: agentId, plugin: null }, description: null, activity: "writing",
            toolName: null, target: null, activitySince: at, startedAt: at, lastActivityAt: at, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false }, model: null, skills: [], spawnDepth: 1, countedTenths: 100 }]] });
      }, id);
      const moves = [
        ["llegada", 700, 43, () => arrive("rol-nuevo")],
        ["giro", 5000, 127, async () => {
          const from = (await stats(page)).camera.azimuth;
          await page.evaluate(() => window.__aoScene.setMotion({ autoOrbit: true }));
          await page.clock.runFor(16000); // it waits its fifteen seconds
          expect(turned((await stats(page)).camera.azimuth, from) > 1, "el giro automático no empezó");
          await page.evaluate(() => window.__aoScene.setAmbient(24, true));
        }],
        ["arrastre", 480, 30, () => dragWith(page, { button: "right", px: 300, steps: 30 }), true],
        ["vuelo", 700, 43, async () => { const { x, y } = await mainCenter(page); await page.mouse.dblclick(x, y); }],
        ["evento", 900, 56, async () => { const pair = await relayPair(page); await page.evaluate((e) => window.__aoScene.relay(e), pair); }],
        ["actividad", 5000, 120, async () => { await page.focus("canvas#scene"); await page.keyboard.press("ArrowLeft"); await page.clock.runFor(8000); }],
      ];
      const notes = [], wrong = [];
      for (const [name, ms, want, start, whole] of moves) {
        await page.evaluate(() => window.__aoScene.setAmbient(24, true)); // a new list of sessions puts back the one of the page
        await page.clock.runFor(30000);
        const rest = await delta(page, 2000);
        if (rest < 15 || rest > 25) wrong.push(`antes de ${name} no estaba en reposo: ${rest} cuadros en 2 s`);
        const before = (await stats(page)).frames;
        await start();
        const got = whole ? (await stats(page)).frames - before : await delta(page, ms);
        notes.push(`${name} ${got}/${ms} ms`);
        await page.evaluate(() => window.__aoScene.setMotion({ autoOrbit: false }));
        if (Math.abs(got - want) > 2) wrong.push(`${name}: ${got} cuadros en ${ms} ms, eran ${want}`);
      }
      // an island that comes up from the water, while the invented story goes on
      const other = await open(browser, { at: 10000 });
      try {
        await other.page.evaluate(() => window.__aoScene.setAmbient(24, true));
        await other.page.clock.runFor(25);
        expect((await stats(other.page)).events.rising.length, "ninguna isla subiendo");
        const got = await delta(other.page, 1200);
        notes.push(`obra ${got}/1200 ms`);
        if (Math.abs(got - 75) > 2) wrong.push(`obra: ${got} cuadros en 1200 ms, eran 75`);
      } finally { await other.context.close(); }
      expect(!wrong.length, `${wrong.join("; ")} (${notes.join(", ")})`);
      return notes.join(", ");
    } finally { await context.close(); }
  },
  async "n6.cadence"(browser) {
    const notes = [];
    for (const button of ["left", "right"]) {
    const { context, page } = await open(browser);
    try {
      await page.evaluate(() => window.__aoScene.setAmbient(24, true));
      await overMain(page);
      await page.clock.runFor(16000);
      const idle = await delta(page, 1000);
      expect(idle >= 7 && idle <= 9, `reposo: ${idle} cuadros/s`);
      const before = (await stats(page)).frames;
      await page.mouse.move(320, 200);
      await page.mouse.down({ button });
      await page.mouse.move(327, 200);
      await page.clock.runFor(16);
      expect((await stats(page)).frames > before, `${button}: al empezar a arrastrar no dibujó en el refresco siguiente`);
      await page.mouse.up({ button });
      const start = (await stats(page)).frames;
      await dragWith(page, { button, px: 300, steps: 30 });
      const during = (await stats(page)).frames - start;
      expect(during >= 27, `arrastre: ${during} cuadros en 480 ms (esperado ≥27)`);
      const glide = await delta(page, 300);
      expect(glide >= 16, `inercia: ${glide} cuadros en 300 ms (esperado ≥16)`);
      await page.clock.runFor(14800);
      const after = await delta(page, 1000);
      expect(after >= 7 && after <= 9, `a los 15,1 s: ${after} cuadros/s`);
      notes.push(`${button}: reposo ${idle}, arrastre ${during}/480 ms, inercia ${glide}/300 ms, +15 s ${after}`);
    } finally { await context.close(); }
    }
    // a key held, and right after letting go the rest comes at its time
    const { context, page } = await open(browser);
    try {
      await page.evaluate(() => window.__aoScene.setAmbient(24, true));
      await page.focus("canvas#scene");
      await page.clock.runFor(16000);
      await page.keyboard.down("ArrowRight");
      const held = await delta(page, 480);
      await page.keyboard.up("ArrowRight");
      await page.clock.runFor(15100);
      const after = await delta(page, 1000);
      expect(held >= 27 && after >= 7 && after <= 9, `tecla: ${held} cuadros en 480 ms, y a los 15,1 s ${after} por segundo`);
      return `${notes.join("; ")}; tecla ${held}/480 ms, +15 s ${after}`;
    } finally { await context.close(); }
  },
  async "n6.reduced"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0", reducedMotion: "reduce" });
    try {
      await page.focus("canvas#scene");
      await overMain(page);
      await dragWith(page, { px: 200, steps: 10 });
      const released = (await stats(page)).camera.target;
      await page.clock.runFor(300);
      const glide = Math.hypot(...sub3((await stats(page)).camera.target, released));
      expect(glide <= 0.01, `tras soltar el objetivo siguió ${glide.toFixed(4)} en 300 ms`);
      const before = (await stats(page)).camera;
      await page.keyboard.down("ArrowRight");
      await page.clock.runFor(16);
      const after = (await stats(page)).camera, step = sub3(after.target, before.target), want = cameraRight(before).map((v) => v * keyStep(before, KEY_STEP_MS).side);
      expect(Math.hypot(...sub3(step, want)) < 1e-6, `→ movió ${step.map((v) => v.toFixed(4))} (esperado ${want.map((v) => v.toFixed(4))})`);
      await page.clock.runFor(1000);
      expect(Math.hypot(...sub3((await stats(page)).camera.target, after.target)) < 1e-9, "con la tecla apretada siguió sin que se repita");
      await page.keyboard.down("ArrowRight"); // Windows repeats it
      await page.clock.runFor(16);
      expect(Math.hypot(...sub3(sub3((await stats(page)).camera.target, after.target), step)) < 1e-6, "la tecla que se repite no dio otro paso igual");
      await page.keyboard.up("ArrowRight");
      {
        const from = (await stats(page)).camera, right = cameraRight(from), size = keyStep(from, KEY_STEP_MS).ahead;
        await page.keyboard.press("ArrowUp");
        await page.clock.runFor(16);
        const moved = sub3((await stats(page)).camera.target, from.target), expected = [right[2] * size, 0, -right[0] * size];
        expect(Math.hypot(...sub3(moved, expected)) < 1e-6, `↑ movió ${moved.map((v) => v.toFixed(4))} (esperado ${expected.map((v) => v.toFixed(4))})`);
        await page.keyboard.press("ArrowDown");
      }
      // 90 degrees in a second, and 45 up and down
      for (const [key, azimuth, elevation] of [["ArrowLeft", 9.9, 0], ["ArrowRight", 9.9, 0], ["ArrowUp", 0, 4.95], ["ArrowDown", 0, 4.95]]) {
        const from = (await stats(page)).camera;
        await page.keyboard.press(`Shift+${key}`);
        await page.clock.runFor(16);
        const to = (await stats(page)).camera;
        expect(Math.abs(turned(to.azimuth, from.azimuth) - azimuth) < 1e-3 && Math.abs(Math.abs(to.elevation - from.elevation) - elevation) < 1e-3, `Mayús+${key} giró ${turned(to.azimuth, from.azimuth)}° y ${to.elevation - from.elevation}°`);
        expect(Math.hypot(...sub3(to.target, from.target)) < 1e-9 && Math.abs(to.distance - from.distance) < 1e-6, `Mayús+${key} movió o acercó`);
      }
      await page.clock.runFor(4000);
      const d = await delta(page, 30000);
      expect(d === 0, `frames +${d} en 30 s de reposo`);
      return `inercia ${glide.toFixed(4)}, frames +0`;
    } finally { await context.close(); }
  },
  async "n6.click"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.evaluate(() => {
        const canvas = document.querySelector("canvas#scene");
        window.__n6 = { clicks: [], downs: [] };
        canvas.addEventListener("pointerdown", (e) => window.__n6.downs.push({ x: e.clientX, y: e.clientY }));
        canvas.addEventListener("click", (e) => window.__n6.clicks.push({ button: e.button, shiftKey: e.shiftKey, x: e.clientX, y: e.clientY }));
      });
      const log = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__n6)));
      const same = (a, b) => Math.hypot(...sub3(a.target, b.target)) < 1e-9 && turned(a.azimuth, b.azimuth) < 1e-9;
      let before = (await stats(page)).camera;
      await page.mouse.click(320, 200);
      await page.clock.runFor(1000);
      let seen = await log(), after = (await stats(page)).camera;
      expect(seen.clicks.length === 1 && seen.clicks[0].button === 0 && seen.clicks[0].shiftKey === false, `clic izquierdo: ${JSON.stringify(seen.clicks)}`);
      expect(same(before, after), "el clic izquierdo movió la cámara");
      await page.mouse.click(320, 200, { button: "right" });
      await page.clock.runFor(1000);
      seen = await log();
      after = (await stats(page)).camera;
      expect(seen.clicks.length === 1, `el clic derecho generó click (${seen.clicks.length})`);
      expect(same(before, after), "el clic derecho movió la cámara");
      await dragWith(page, { px: 20, steps: 4 });
      await page.clock.runFor(4000);
      seen = await log();
      expect(seen.clicks.length === 2 && seen.clicks[1].button === 0, `arrastre izquierdo: ${JSON.stringify(seen.clicks)}`);
      const moved = Math.hypot(seen.clicks[1].x - seen.downs[2].x, seen.clicks[1].y - seen.downs[2].y);
      expect(moved >= 6, `entre pointerdown y click ${moved} px`);
      await dragWith(page, { px: 40, steps: 4, button: "left", shift: true });
      await page.clock.runFor(4000);
      seen = await log();
      expect(seen.clicks.length === 3 && seen.clicks[2].shiftKey === true, `Shift+arrastre: ${JSON.stringify(seen.clicks[2])}`);
      return `clic sin movimiento 1 click; derecho 0; arrastre ${moved} px con click; Shift+arrastre con shiftKey`;
    } finally { await context.close(); }
  },
  async "n6.home"(browser) {
    // What the person sees: wherever the camera was taken, Home ends in the same place, also with somebody speaking and whoever
    // spoke before. Two different ways of leaving, one after the other.
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const [one, other] = await page.evaluate(() => window.__ao.world().islands.map((i) => i.agentId));
      const home = async () => {
        await page.focus("canvas#scene");
        await page.keyboard.press("Home");
        await page.clock.runFor(2000);
        await settle(page);
        const { camera } = await stats(page);
        expect(camera.mode === "overview" && !camera.flying, "Inicio no dejó la vista general quieta");
        return camera;
      };
      const apart = (a, b) => Math.max(Math.hypot(...sub3(a.target, b.target)), turned(a.azimuth, b.azimuth), Math.abs(a.elevation - b.elevation), Math.abs(a.distance - b.distance));
      const ends = {}, notes = [];
      for (const [name, before, now] of [["nadie", null, null], ["después de Main", "main", null], ["después de otra isla", one, null], ["habla una isla", null, one], ["habla Main", other, "main"]]) {
        await page.evaluate((id) => window.__aoScene.focus(id), before);
        await page.clock.runFor(4000);
        await page.evaluate((id) => window.__aoScene.focus(id), now);
        await page.clock.runFor(4000);
        await dragWith(page, { button: "right", px: 160 });
        await page.clock.runFor(2000);
        const left = (await stats(page)).camera, first = await home();
        await dragWith(page, { px: -120 });
        await page.keyboard.press("+");
        await page.clock.runFor(2000);
        const again = (await stats(page)).camera, second = await home();
        expect(apart(left, first) > 0.1 && apart(again, first) > 0.1, `${name}: la cámara no se movió antes de Inicio`);
        expect(apart(first, second) < 1e-3, `${name}: Inicio terminó a ${apart(first, second).toFixed(3)} de donde había terminado`);
        ends[name] = first;
        notes.push(`${name} ${apart(first, second).toFixed(4)}`);
      }
      for (const name of ["después de Main", "después de otra isla"]) expect(apart(ends[name], ends.nadie) < 1e-3, `${name}: sin nadie que hable, Inicio termina a ${apart(ends[name], ends.nadie).toFixed(3)} de otro lugar`);
      return `diferencia entre las dos veces: ${notes.join(", ")}`;
    } finally { await context.close(); }
  },
  async "n6.selection"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.evaluate(() => {
        const probe = document.createElement("p");
        probe.id = "n6-probe";
        probe.textContent = "texto de prueba para la seleccion";
        probe.style.cssText = "position:fixed;left:0;top:0;z-index:0;margin:0;pointer-events:none;color:transparent";
        document.body.append(probe);
        const range = document.createRange();
        range.selectNodeContents(probe);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      const before = await page.evaluate(() => getSelection().toString());
      expect(before.includes("texto de prueba"), `la selección de partida: «${before}»`);
      await dragWith(page, { button: "left", shift: true, px: 120, y0: 300 });
      await page.clock.runFor(1000);
      const after = await page.evaluate(() => getSelection().toString());
      expect(after === before, `Shift+arrastre cambió la selección: «${after}»`);
      return "selección intacta";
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
        await drag(page, 200, 5, "right");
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
      const before = (await stats(page)).camera;
      await drag(page, 200, 5, "right");
      const after = (await stats(page)).camera, released = after.azimuth, px = carried(before, after, 400);
      expect(turned(released, before.azimuth) > 20 && px < 0.5, `con movimiento reducido giró ${turned(released, before.azimuth).toFixed(0)}° y lo del medio se corrió ${px.toFixed(1)} px`);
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
      // in the overview (ADR 0058: only there), 8 s after the last input
      await nobodySpeaks(page);
      await page.keyboard.press("Home");
      const target = (await stats(page)).camera.target;
      await page.clock.runFor(2000);
      let t = 2000;
      const all = (await stats(page)).recipes.map((r) => r.agentId);
      for (const id of ["role:software-engineer", "role:software-test-engineer"]) expect(all.includes(id), `${id} no está en este mundo (${all}): no prueba nada`);
      await page.evaluate(() => window.__aoScene.focus("role:software-engineer"));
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
      expect(s.camera.flying || moved > 0.5, "a T+8 500 ms no siguió a Engineer");
      // An arrow key every 3 s for 15 s: no flight.
      await page.clock.runFor(2000);
      await page.evaluate(() => window.__aoScene.focus(null));
      await page.focus("canvas#scene");
      for (let k = 0; k < 5; k++) {
        await page.keyboard.press("ArrowLeft");
        if (k === 0) {
          await page.clock.runFor(1000);
          await page.evaluate(() => window.__aoScene.focus("role:software-test-engineer"));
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
        expect(badge.includes("Seis ajustes"), "sin «Seis ajustes»");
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
      // Ambient off: the water and lanterns stand still between the two captures. F10d: every island held at lift 0
      // first (finished islands otherwise sit sunk at −SINK, and the override would move them 1,45 instead of 0,25).
      await page.evaluate(() => { window.__aoScene.setAmbient(12, false); window.__aoScene.setMotionOverride({ lift: 0 }); });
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
      // N1: the hubs ("hub:<team>") are islands of the scene but not agents: only agent islands count here
      const far = s.details.filter((d) => d.level === "far" && !d.id.startsWith("hub:")).map((d) => d.id);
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
  // fixes-d · AC22: «Mundo vivo» off stills the water and the falls (one pose, still drawn); on, they flow. F11 saw the
  // falls change with all three switches off. Main's front fall in `main-close` (crop (738,520)–(750,620) at 1280x800,
  // here at 640x400 below the chat box: x 362–380, y 273–323); characters off in both halves so only the world switch differs.
  async "f10b.water-off"(browser) {
    const { context, page } = await open(browser, { query: "&labels=0&pose=main-close" });
    try {
      const clip = { x: 362, y: 273, width: 18, height: 50 };
      const pair = async () => {
        const f0 = (await stats(page)).frames;
        const a = await page.screenshot({ clip, animations: "disabled" });
        await page.clock.runFor(3000);
        const b = await page.screenshot({ clip, animations: "disabled" });
        return { same: a.equals(b), frames: (await stats(page)).frames - f0, clocks: (await stats(page)).clocks };
      };
      // fixes-e: the island floats with «Mundo vivo» on; hold it still so only the water can change the crop.
      await page.evaluate(() => window.__aoScene.setMotionOverride({ lift: 0 }));
      await page.evaluate(() => window.__aoScene.setMotion({ world: false, agents: false }));
      await page.clock.runFor(1000);
      const off = await pair();
      expect(off.frames > 0, "sin cuadros con world:false (la comparación no prueba nada)");
      expect(off.clocks.world === 0, `con world:false clocks.world=${off.clocks.world}`);
      expect(off.same, `con world:false el agua cambió en 3 s (${off.frames} cuadros, clocks=${JSON.stringify(off.clocks)}, lift fija)`);
      await page.evaluate(() => window.__aoScene.setMotion({ world: true }));
      await page.clock.runFor(1000);
      const on = await pair();
      expect(on.frames > 0, "sin cuadros con world:true");
      expect(on.clocks.world > 0, `con world:true clocks.world=${on.clocks.world}`);
      expect(!on.same, "con world:true el agua no cambió en 3 s (lift fija)");
      return `world:false igual tras 3 s (+${off.frames} cuadros, clocks.world=0); world:true distinto (+${on.frames} cuadros, clocks.world=${on.clocks.world.toFixed(2)}), lift fija`;
    } finally { await context.close(); }
  },
  // F10c · AC23, ADR 0041: one character per agent of every island on screen, at any detail; none on a hub.
  async "f10c.count"(browser) {
    let note = "";
    {
      const { context, page } = await open(browser);
      try {
        const s = await stats(page);
        const people = await page.evaluate(() => { const w = window.__ao.world(); return [w.main, ...w.islands].flatMap((i) => i.people.map((p) => p.id)).sort(); });
        const drawn = s.agents.map((a) => a.person).sort();
        expect(people.length > 1, "sin personas");
        expect(JSON.stringify(drawn) === JSON.stringify(people), `personajes ${drawn.join(",")} ≠ agentes ${people.join(",")}`);
        note = `${drawn.length} personajes en ${s.details.filter((d) => !d.id.startsWith("hub:")).length} islas`;
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { fixture: "lod", query: "&pose=overview", at: 3000 });
    try {
      await page.clock.runFor(3000);
      const s = await stats(page);
      const far = s.details.filter((d) => d.level === "far" && !d.id.startsWith("hub:")).map((d) => d.id);
      const all = s.details.filter((d) => !d.id.startsWith("hub:")).map((d) => d.id).sort();
      expect(far.length > 0, `sin islas far (${JSON.stringify(s.lod)})`);
      expect(JSON.stringify(s.agents.map((a) => a.id).sort()) === JSON.stringify(all), `lod: ${s.agents.length} personajes, ${all.length} islas`);
      return `${note}; lod overview: ${far.length} far, ${s.agents.length} personajes`;
    } finally { await context.close(); }
  },
  // N1: one hub (plaza island, id "hub:<team>") per team that has an island hanging from Main: it appears with the first one,
  // goes with the last, and has no label, character or work cube. `--fixture lod` adds one island at a time with `__ao.setCount`.
  async "n1.hubs"(browser) {
    const { context, page } = await open(browser, { fixture: "lod", query: "&staged=1", at: 3000 });
    try {
      const wanted = (n) => page.evaluate((count) => {
        const direct = window.__ao.world().islands.slice(0, Math.max(0, count - 1)).filter((i) => i.parentId === "main");
        return [...new Set(direct.map((i) => "hub:" + i.team))].sort();
      }, n);
      const seen = async (n) => {
        await page.evaluate((count) => window.__ao.setCount(count), n);
        await page.clock.runFor(2500);
        const s = await stats(page);
        const hubs = s.cuts.map((c) => c.id).filter((id) => id.startsWith("hub:")).sort();
        const want = await wanted(n);
        expect(JSON.stringify(hubs) === JSON.stringify(want), `con ${n} islas: nudos ${hubs.join(",")} ≠ ${want.join(",")}`);
        expect(!s.agents.some((a) => a.id.startsWith("hub:")), `personaje en un nudo con ${n} islas`);
        const labels = await page.evaluate(() => [...document.querySelectorAll(".voxel-label")].map((l) => l.dataset.agentId ?? ""));
        expect(!labels.some((id) => id.startsWith("hub:")), `cartel en un nudo con ${n} islas`);
        return hubs.length;
      };
      const up = [];
      for (let n = 1; n <= 12; n++) up.push(await seen(n));
      expect(up[0] === 0 && up.at(-1) >= 3, `nudos al crecer: ${up.join(",")}`);
      const down = [];
      for (let n = 11; n >= 1; n--) down.push(await seen(n));
      expect(down.at(-1) === 0, `quedan nudos con 0 islas: ${down.join(",")}`);
      const s = await stats(page);
      expect(!s.cuts.some((c) => c.id.startsWith("hub:") && c.mark === "work"), "un nudo con marca de trabajo");
      return `nudos al crecer ${up.join(",")}, al bajar ${down.join(",")}; sin cartel ni personaje`;
    } finally { await context.close(); }
  },
  // AC24: work walks (≥1 block in 5 s, always on walkable cells); «En espera» sits with a bouncing «!»; done sits still, without «!»;
  // «Inactivo» (the paused session's Main) sits without «!».
  async "f10c.states"(browser) {
    let note = "";
    {
      // main-close: every island at near or mid detail.
      // Opened at 43 000 so the camera and the detail levels settle before 45 000.
      const { context, page } = await open(browser, { at: 43000, query: "&pose=main-close" });
      try {
        await page.clock.runFor(2100);
        let s = await stats(page);
        // At 640x400 some islands are far: the ones up close are checked.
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
      // ADR 0041: it shows the «!» at once and walks back to its place before it sits.
      let main = s.agents.find((a) => a.id === "main");
      for (let k = 0; k < 50 && main?.state !== "sit"; k++) {
        expect(main?.bang, "Main vuelve a su lugar sin «!»");
        await page.clock.runFor(500);
        main = (await stats(page)).agents.find((a) => a.id === "main");
      }
      expect(main && main.state === "sit" && main.bang, `Main ${JSON.stringify(main && { state: main.state, bang: main.bang })}`);
      const heights = new Set();
      for (let k = 0; k < 20; k++) {
        await page.clock.runFor(100);
        heights.add((await stats(page)).agents.find((a) => a.id === "main").bangY.toFixed(3));
      }
      expect(heights.size >= 2, `la y del «!» tomó ${heights.size} valores en 2 s`);
      const architect = s.agents.find((a) => a.id.includes("architect"));
      expect(architect && architect.state === "sit" && !architect.bang && !architect.moving, `Architect ${JSON.stringify(architect && architect.state)}`);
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
      return `${note}; 65 000: Main sit con «!» (${heights.size} alturas en 2 s), Architect sentado; Inactivo sit sin «!»`;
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
  // AC29: a new island rises RISE_DEPTH over RISE_MS with dust, on top of the 0028 cut reveal.
  async "f10d.rise"(browser) {
    const { context, page } = await open(browser, { at: 10000, query: "&motion=world0" });
    try {
      const before = (await stats(page)).events.total.rise;
      await page.clock.runFor(9);
      await page.clock.runFor(16);
      const s0 = await stats(page);
      // N1: a new agent may rise together with its team hub ("hub:<team>"): the island under test is the agent's, the total counts both
      const id = s0.events.rising.find((x) => !x.startsWith("hub:"));
      expect(id, `ninguna isla subiendo: ${JSON.stringify(s0.events)}`);
      expect(s0.lifts[id] <= -0.9 * RISE_DEPTH, `arranca en ${s0.lifts[id]}`);
      const cut = s0.cuts.find((c) => c.id === id);
      expect(cut && cut.cut < cut.top, "sin corte de aparición");
      const list = await samples(page, 2200, 20, (i) => { const s = window.__aoScene.stats(); return { lift: s.lifts[i], dust: s.events.dust, total: s.events.total.rise }; }, id);
      const at = (x) => 16 + x.t;
      const arrival = list.find((x, k) => list.slice(k).every((y) => y.v.lift === 0));
      expect(arrival && Math.abs(at(arrival) - RISE_MS) <= 50, `llega a su flotación a ${arrival && at(arrival)} ms`);
      const lifts = list.map((x) => x.v.lift);
      expect(lifts.every((y, k) => k === 0 || y >= lifts[k - 1] - 1e-9), "la subida no es monótona");
      const during = list.filter((x) => at(x) < RISE_MS);
      expect(during.every((x) => x.v.dust > 0), `sin polvo en ${during.filter((x) => !x.v.dust).map(at).join(",")}`);
      const after = list.filter((x) => at(x) >= RISE_MS + DUST_MS);
      expect(after.length && after.every((x) => x.v.dust === 0), `polvo tras ${RISE_MS + DUST_MS} ms`);
      expect(list.at(-1).v.total === before + s0.events.rising.length, `total.rise ${before} → ${list.at(-1).v.total} (${s0.events.rising.length} subiendo)`);
      return `${id}: ${s0.lifts[id].toFixed(1)} → 0 a ${at(arrival)} ms, polvo ${Math.max(...list.map((x) => x.v.dust))} cubos máx., 0 desde ${RISE_MS + DUST_MS} ms`;
    } finally { await context.close(); }
  },
  // AC30: the packet rides a messenger bird along the bridge for TRAVEL_MS, close to the raised bridge.
  async "f10d.messenger"(browser) {
    const { context, page } = await open(browser, { at: 25000 });
    try {
      await page.clock.runFor(5000);
      const before = (await stats(page)).events.total.messenger;
      await page.clock.runFor(57);
      const list = await samples(page, 2600, 25, () => { const e = window.__aoScene.stats().events; return { n: e.messengers, near: e.birds.map((b) => b.nearest), total: e.total.messenger }; });
      expect(list.every((x) => x.v.n <= 1), `más de un mensajero: ${Math.max(...list.map((x) => x.v.n))}`);
      const flying = list.filter((x) => x.v.n === 1);
      expect(flying.length, "ningún mensajero");
      const span = flying.at(-1).t - flying[0].t;
      expect(Math.abs(span - TRAVEL_MS) <= 75, `vuela ${span} ms (muestras cada 25 ms)`);
      expect(flying.every((x, k) => k === 0 || x.t - flying[k - 1].t === 25), "el vuelo se corta");
      const far = Math.max(...flying.flatMap((x) => x.v.near));
      expect(far <= 1.5, `a ${far.toFixed(2)} del puente`);
      expect(list.filter((x) => x.t > flying.at(-1).t).every((x) => x.v.n === 0) && list.at(-1).v.n === 0, "queda un mensajero");
      expect(list.at(-1).v.total === before + 1, `total.messenger ${before} → ${list.at(-1).v.total}`);
      return `1 mensajero ${flying[0].t}–${flying.at(-1).t} ms tras el spawn (≈${span} ms), a ≤${far.toFixed(2)} del puente, 0 después`;
    } finally { await context.close(); }
  },
  // fixes-d · AC25 (V-AC6): a spawn to a NEW island lands ≤1450 ms after its packet is created. The bird takes off
  // while the bridge is still growing, flies behind its tip and the bridge is whole by the landing. F11: ~2.0 s.
  async "f10d.relay-new"(browser) {
    const { context, page } = await open(browser, { at: 9000 });
    try {
      // N1: a new agent may bring its team hub with it: the relay flies over every leg (`stats().legs`)
      const pick = () => {
        const s = window.__aoScene.stats();
        const id = s.events.rising.find((x) => !x.startsWith("hub:")) ?? null;
        const legs = s.legs.map(([from, to]) => {
          const route = s.routes.find((r) => (r.from === from && r.to === to) || (r.from === to && r.to === from));
          return { shown: route?.shown ?? 0, total: route?.total ?? 0 };
        });
        return { packets: s.packets, pulses: s.pulses, expansions: s.expansions, id, messengers: s.events.messengers,
          bird: s.events.birds[0]?.progress ?? null, legs };
      };
      await page.clock.runFor(900);
      const first = await page.evaluate(pick);
      const list = await samples(page, 2600, 8, pick);
      const created = list.find((x) => x.v.packets > first.packets);
      expect(created, "no se creó ningún paquete (spawn a 10 009 ms)");
      expect(created.v.expansions === first.expansions + 1 && created.v.id, `el paquete no fue a una isla nueva: ${JSON.stringify(created.v)}`);
      const arrival = list.find((x) => x.v.pulses > first.pulses);
      expect(arrival, "el paquete no llegó en 2,6 s");
      const ms = arrival.t - created.t;
      expect(ms <= 1450, `llega ${ms} ms después de crearse (máx. 1450)`);
      const incomplete = (v) => v.legs.some((leg) => leg.shown < leg.total);
      const growing = list.filter((x) => x.t >= created.t && x.v.legs.length && incomplete(x.v));
      expect(growing.length, "nunca se vio el puente a medio construir");
      const whole = list.find((x) => x.t >= created.t && x.v.legs.length && !incomplete(x.v));
      expect(whole && whole.t <= arrival.t, `el puente se completa a ${whole?.t} ms, después de la llegada (${arrival.t})`);
      const overlap = growing.filter((x) => x.v.messengers > 0);
      expect(overlap.length, "el mensajero no despega mientras se construye el puente");
      // the bird flies the legs laid one after the other (a short straight run joins them over the hub, ≤ 3 % of the flight):
      // it is never ahead of the tip of what is built so far; with one leg the bound is exact
      const behind = (v) => {
        const shown = v.legs.reduce((sum, leg) => sum + leg.shown, 0), total = v.legs.reduce((sum, leg) => sum + leg.total, 0);
        return v.bird <= shown / total + (v.legs.length > 1 ? 0.03 : 1e-9);
      };
      const ahead = overlap.filter((x) => !behind(x.v));
      expect(!ahead.length, `el pájaro pasa la punta del puente: ${JSON.stringify(ahead[0]?.v)}`);
      const launch = list.find((x) => x.v.messengers > 0).t - created.t;
      // fixes-e: the scene's own measure (packet created → landing) agrees with the sampled one.
      const times = (await stats(page)).relayTimes;
      expect(times.fresh.length > 0 && Math.abs(times.fresh.at(-1) - ms) <= 20, `relayTimes.fresh=${JSON.stringify(times.fresh)} frente a ${ms} ms muestreados`);
      return `${created.v.id} (relayTimes ${times.fresh.at(-1).toFixed(0)} ms, ${created.v.legs.length} tramos): despega a ${launch} ms con el puente a ${overlap[0].v.legs.map((leg) => `${leg.shown}/${leg.total}`).join(" + ")}, puente completo a ${whole.t - created.t} ms, llega a ${ms} ms`;
    } finally { await context.close(); }
  },
  // fixes-d · AC25: a relay to an existing island (bridge already built) keeps landing TRAVEL_MS after its packet.
  async "f10d.relay-existing"(browser) {
    const { context, page } = await open(browser);
    try {
      const pair = await relayPair(page);
      const before = (await stats(page)).pulses;
      await page.evaluate((r) => window.__aoScene.relay(r), pair);
      const list = await samples(page, 1600, 8, () => window.__aoScene.stats().pulses);
      const arrival = list.find((x) => x.v > before);
      expect(arrival, "el paquete no llegó en 1,6 s");
      expect(arrival.t >= TRAVEL_MS && arrival.t <= TRAVEL_MS + 50, `llega a ${arrival.t} ms (esperado ${TRAVEL_MS}–${TRAVEL_MS + 50})`);
      return `${pair.fromAgentId}→${pair.toAgentId}: llega a ${arrival.t} ms`;
    } finally { await context.close(); }
  },
  // AC31: a returned packet lands with sparkles for SPARKLE_MS, then nothing.
  async "f10d.sparkle"(browser) {
    const { context, page } = await open(browser, { at: 15000 });
    try {
      await page.clock.runFor(5298);
      const list = await samples(page, 2400, 25, () => { const e = window.__aoScene.stats().events; return { n: e.messengers, sparks: e.sparkles, total: e.total.sparkle }; });
      const flew = list.filter((x) => x.v.n > 0);
      expect(flew.length, "sin mensajero de vuelta");
      const arrival = flew.at(-1).t + 25;
      const lit = list.filter((x) => x.v.sparks > 0);
      expect(lit.length && lit[0].t >= arrival - 25 && lit[0].t <= arrival + 50, `chispas desde ${lit[0]?.t} (llegada ${arrival})`);
      expect(lit.at(-1).t < arrival + SPARKLE_MS + 50, `chispas hasta ${lit.at(-1).t} (llegada ${arrival})`);
      expect(list.filter((x) => x.t >= arrival + SPARKLE_MS + 50).every((x) => x.v.sparks === 0), "quedan chispas");
      expect(list.filter((x) => x.t > lit[0].t && x.t < lit.at(-1).t).every((x) => x.v.sparks > 0), "las chispas se cortan");
      expect(list.at(-1).v.total === list[0].v.total + 1 || list[0].v.total === 1, `total.sparkle ${list[0].v.total} → ${list.at(-1).v.total}`);
      return `llegada a ${arrival} ms, chispas ${lit[0].t}–${lit.at(-1).t} ms (máx. ${Math.max(...lit.map((x) => x.v.sparks))}), 0 después`;
    } finally { await context.close(); }
  },
  // AC32: a finished island sinks SINK over SINK_MS and fades to the dormant tint.
  async "f10d.sink"(browser) {
    const { context, page } = await open(browser, { at: 15000, query: "&motion=world0" });
    try {
      const id = (await page.evaluate(() => window.__ao.world().islands.find((i) => i.roleKey === "software-architect")?.agentId));
      await page.clock.runFor(3000);
      const start = await stats(page);
      expect(start.lifts[id] === 0 && start.cuts.find((c) => c.id === id).tint === start.tints.working, `antes: lift ${start.lifts[id]}`);
      await page.clock.runFor(2298);
      const list = await samples(page, 1400, 25, (i) => { const s = window.__aoScene.stats(); const c = s.cuts.find((x) => x.id === i); return { lift: s.lifts[i], tint: c.tint, dormant: c.dormant, dim: c.dim }; }, id);
      const end = list.find((x, k) => list.slice(k).every((y) => Math.abs(y.v.lift + SINK) < 1e-9));
      expect(end && Math.abs(end.t - SINK_MS) <= 50, `llega a −${SINK} a ${end?.t} ms`);
      const lifts = list.map((x) => x.v.lift);
      expect(lifts.every((y, k) => k === 0 || y <= lifts[k - 1] + 1e-9), "el hundido no es monótono");
      const mid = list.find((x) => x.t >= SINK_MS / 2);
      expect(mid.v.dim > 0 && mid.v.dim < 1 && mid.v.tint !== start.tints.working && mid.v.tint !== start.tints.dormant, `sin fundido a mitad: ${JSON.stringify(mid.v)}`);
      const last = list.at(-1).v;
      expect(last.tint === start.tints.dormant && last.dormant && last.dim === 1, `tinte final ${last.tint} (dormant ${start.tints.dormant})`);
      return `${id}: 0 → −${SINK} a ${end.t} ms, tinte ${start.tints.working} → ${mid.v.tint} → ${last.tint}`;
    } finally { await context.close(); }
  },
  // AC33: with the rest loop off, every event ends: settled and nothing running at its end + 500 ms, then no frames.
  async "f10d.end"(browser) {
    const notes = [];
    {
      const { context, page } = await open(browser, { at: 9000, query: "&qa-ambient=0" });
      try {
        // Rise + dust, bird to the new island and its arrival pulse (spawn at 10 009).
        await page.clock.runFor(1009);
        const riseEnd = Math.max(RISE_MS + DUST_MS, BUILD_MS + TRAVEL_MS + 25 + PULSE_MS);
        await page.clock.runFor(riseEnd + 500);
        let s = await stats(page);
        expect(s.settled && s.events.active === 0, `subida +500 ms: settled=${s.settled} active=${s.events.active}`);
        // Quiet until the next scripted event (20 298).
        const quiet1 = 20298 - (10009 + riseEnd + 500) - 100;
        const d1 = await delta(page, quiet1);
        expect(d1 === 0, `+${d1} cuadros tras la subida`);
        // Return bird + sparkles, and Architect sinking (20 298).
        await page.clock.runFor(100);
        const backEnd = Math.max(TRAVEL_MS + 25 + Math.max(SPARKLE_MS, PULSE_MS), SINK_MS);
        await page.clock.runFor(backEnd + 500);
        s = await stats(page);
        expect(s.settled && s.events.active === 0, `vuelta +500 ms: settled=${s.settled} active=${s.events.active}`);
        const quiet2 = 30057 - (20298 + backEnd + 500) - 100;
        const d2 = await delta(page, quiet2);
        expect(d2 === 0, `+${d2} cuadros tras la vuelta y el hundido`);
        notes.push(`subida +0 en ${(quiet1 / 1000).toFixed(1)} s`, `vuelta/hundido +0 en ${(quiet2 / 1000).toFixed(1)} s`);
      } finally { await context.close(); }
    }
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      // After the script: a return leg by hand (bird, sparkles, pulse), then 30 s with no frames.
      const pair = await relayPair(page);
      await page.evaluate((r) => window.__aoScene.relay(r), pair);
      await page.clock.runFor(16);
      expect((await stats(page)).events.active > 0, "el relay no arrancó un evento");
      await page.clock.runFor(TRAVEL_MS + 25 + Math.max(SPARKLE_MS, PULSE_MS) + 500);
      const s = await stats(page);
      expect(s.settled && s.events.active === 0, `relay +500 ms: settled=${s.settled} active=${s.events.active}`);
      const d = await delta(page, 30000);
      expect(d === 0, `+${d} cuadros en 30 s tras el relay`);
      notes.push("relay a mano +0 en 30 s");
      return notes.join("; ");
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
      // F10d: no float; only finished islands sit at their final sink (−SINK), with no animation.
      const marks = await page.evaluate(() => { const w = window.__ao.world(); return Object.fromEntries([w.main, ...w.islands].map((i) => [i.agentId, i.mark])); });
      // N1: the hubs ("hub:<team>") are not agents and have no mark in the world: they stay out of this check
      const sunk = Object.entries(s.lifts).filter(([id, y]) => y !== 0 && !id.startsWith("hub:"));
      expect(sunk.every(([id, y]) => marks[id] === "done" && Math.abs(y + SINK) < 1e-9), `lifts=${JSON.stringify(s.lifts)}`);
      expect(Object.entries(marks).every(([id, mark]) => mark !== "done" || Math.abs(s.lifts[id] + SINK) < 1e-9), `done sin hundir ${JSON.stringify(s.lifts)}`);
      expect(s.wind === 0, `wind=${s.wind}`);
      expect(s.spray.count === 0, `spray.count=${s.spray.count}`);
      // F10c: the characters are drawn and stand still: same positions at t and t+10 s.
      await page.clock.runFor(10000);
      const later = await stats(page);
      expect(s.agents.length > 0, "sin personajes");
      expect(JSON.stringify(later.agents.map((a) => [a.id, a.position, a.bangY])) === JSON.stringify(s.agents.map((a) => [a.id, a.position, a.bangY])),
        "los personajes se movieron con movimiento reducido");
      // F10d: a relay jumps to its end in the same frame: no bird, no sparkles, nothing running.
      const pair = await relayPair(page);
      const before = later.events.total;
      await page.evaluate((r) => window.__aoScene.relay(r), pair);
      await page.clock.runFor(16);
      const after = await stats(page);
      expect(after.events.active === 0 && after.events.messengers === 0 && after.events.sparkles === 0, `events=${JSON.stringify(after.events)}`);
      expect(after.events.total.messenger === before.messenger && after.events.total.rise === before.rise, "el relay registró un evento");
      return `frames +0, live todo en false, lifts 0 salvo ${sunk.length} hundidas (−${SINK}), wind 0, ${s.agents.length} personajes quietos, relay → events.active=0`;
    } finally { await context.close(); }
  },
  // fixes-e · AC33: a new island's buffers go up a few MB per frame; hidden meanwhile, then shown before its bird lands.
  async "fixes.stage"(browser) {
    const errors = [];
    {
      const { context, page, errors: errs } = await open(browser, { at: 9000 });
      errors.push(errs);
      try {
        const budget = 4 * 1024 * 1024;
        const pick = () => {
          const s = window.__aoScene.stats();
          const hidden = s.staging.hidden;
          return { hidden, last: s.staging.last, pending: s.staging.pending, agents: s.agents.map((a) => a.id),
            spray: s.spray.islands.map((i) => i.id), pulse: s.routes.map((r) => r.pulse), active: s.activeRelay,
            visibleLabels: [...document.querySelectorAll(".voxel-label")].filter((l) => l.style.visibility !== "hidden").map((l) => l.dataset.agentId),
            birds: s.events.birds.length, birdsTo: s.events.messengers, packets: s.packets, pulses: s.pulses };
        };
        const list = await samples(page, 3000, 16, pick);
        const first = list.findIndex((x) => x.v.hidden.length > 0 && !x.v.hidden.includes("main"));
        expect(first >= 0, "ninguna isla nueva quedó oculta");
        const id = list[first].v.hidden[0];
        const frames = list.filter((x) => x.v.hidden.includes(id));
        expect(frames.length >= 2, `${id} oculta ${frames.length} muestras (se piden ≥2)`);
        for (const { t, v } of list) {
          expect(v.last.bytes <= budget || v.last.tasks <= 1, `cuadro a ${t} ms: ${v.last.bytes} bytes en ${v.last.tasks} tareas`);
        }
        for (const { t, v } of frames) {
          expect(!v.agents.includes(id) && !v.spray.includes(id) && !v.visibleLabels.includes(id), `${id} visible a ${t} ms: ${JSON.stringify({ a: v.agents, s: v.spray, l: v.visibleLabels })}`);
        }
        const readyAt = list.find((x) => x.t > frames[0].t && !x.v.hidden.includes(id)).t;
        const landing = await page.evaluate(() => window.__aoScene.stats().relayTimes);
        expect(readyAt < 1200, `${id} queda lista a ${readyAt} ms, tarde para el pájaro`);
        expect(!errors.flat().length && true, errors.flat().join("; "));
        errors.length = 0;
        errors.push(errs);
      } finally { await context.close(); }
    }
    // The add at 10 s is hidden ≤2 frames, with the vertices of the boot; after settling nothing is pending.
    const { meshBytes, serveChanged, sumOf } = await import("./mesh-bytes.mjs"), { of, index } = await meshBytes();
    let served;
    const { context, page, errors: errs2 } = await open({ newContext: async (options) => {
      const made = await browser.newContext(options);
      served = await serveChanged(made);
      return made;
    } }, { at: 9000, init: () => {
      const { bufferData } = WebGL2RenderingContext.prototype;
      window.__sent = {}; // how many buffers of each kind of number and size went to the card; only the meshes are of Int16Array
      WebGL2RenderingContext.prototype.bufferData = function (...args) {
        const key = `${args[1]?.constructor.name} ${args[1]?.byteLength}`;
        window.__sent[key] = (window.__sent[key] ?? 0) + 1;
        return bufferData.apply(this, args);
      };
    } });
    try {
      served();
      const list = await samples(page, 2500, 16, () => { const x = window.__aoScene.stats(); return { hidden: x.staging.hidden, frames: x.frames }; });
      let hiddenFrames = 0, run = 0;
      for (const { v } of list) { run = v.hidden.length ? run + 1 : 0; hiddenFrames = Math.max(hiddenFrames, run); }
      if (process.env.AMBIENT_DEBUG) console.log(JSON.stringify(list.filter((x) => x.v.hidden.length).map((x) => [x.t, x.v.frames])));
      expect(hiddenFrames >= 1 && hiddenFrames <= 2, `la alta quedó oculta ${hiddenFrames} cuadros (se esperan 1–2)`);
      await finish(page);
      const s = await stats(page);
      expect(s.staging.pending === 0, `pendiente ${s.staging.pending}`);
      // ADR 0061: the designs in use are up, whole and sent once, and no other.
      const mb = s.staging.uploadedBytes / 1048576, used = [...new Set(s.recipes.map((r) => r.recipeId))].sort().join();
      expect([...s.staging.designs].sort().join() === used, `en la placa ${s.staging.designs}; en uso ${used}`);
      // ADR 0059: what they weigh is worked out apart (mesh-bytes.mjs), and no two meshes weigh the same.
      const whole = used.split(",").reduce((sum, id) => sum + sumOf(of.get(id)), index), sent = await page.evaluate(() => window.__sent);
      const wrong = [["índice", `Uint32Array ${index}`, 1], ...[...of].flatMap(([id, meshes]) => meshes.map(({ name, bytes }) => [name, `Int16Array ${bytes}`, s.staging.designs.includes(id) ? 1 : 0]))].filter(([, key, times]) => (sent[key] ?? 0) !== times);
      expect(s.staging.uploadedBytes === whole && s.staging.cardBytes === whole, `subido ${s.staging.uploadedBytes} bytes, en la placa ${s.staging.cardBytes}; las mallas en uso y el índice son ${whole}`);
      expect(!wrong.length, wrong.map(([name, key, times]) => `${name}, ${key}, subió ${sent[key] ?? 0} veces y va ${times}`).join("; "));
      expect(!errs2.length, errs2.join("; "));
      return `alta oculta ${hiddenFrames} cuadros, subido ${mb.toFixed(1)} MB, pendiente 0`;
    } finally { await context.close(); }
  },
  // The sign of an island that arrives is measured while the island is hidden, so the frame that shows it does not pay for its text.
  async "sign.early"(browser) {
    const { context, page, errors } = await open(browser, { at: 9000 });
    try {
      const list = await samples(page, 3000, 16, () => { const s = window.__aoScene.stats(); return { hidden: s.staging.hidden, unmeasured: s.unmeasured, frames: s.frames }; });
      const came = [...new Set(list.flatMap((x) => x.v.hidden))].filter((id) => id !== "main" && !id.startsWith("hub:")), late = [];
      expect(came.length > 0, "no llegó ninguna isla");
      for (const id of came) {
        const last = list.findLast((x) => x.v.hidden.includes(id));
        if (last.v.unmeasured.includes(id)) late.push(id);
      }
      expect(!late.length, `se ven antes de medir su cartel: ${late}`);
      expect(!errors.length, errors.join("; "));
      return `${came.length} islas, con el cartel medido mientras estaban ocultas`;
    } finally { await context.close(); }
  },
  // fixes-e · AC34: with reduced motion the island enters hidden and shows complete from its first visible frame.
  async "fixes.stage-reduced"(browser) {
    const { context, page, errors } = await open(browser, { at: 9000, reducedMotion: "reduce" });
    try {
      const pick = () => {
        const s = window.__aoScene.stats();
        return { hidden: s.staging.hidden, cuts: s.cuts.map((c) => [c.id, c.cut >= c.top]), events: s.events.active };
      };
      const list = await samples(page, 4000, 16, pick);
      const seen = new Set();
      let hiddenFrames = 0;
      for (const { t, v } of list) {
        for (const id of v.hidden) { seen.add(id); hiddenFrames++; }
        for (const [id, complete] of v.cuts) {
          if (v.hidden.includes(id)) continue;
          expect(complete, `${id} visible a ${t} ms con el corte por debajo de la cima`);
        }
        expect(v.events === 0, `eventos activos a ${t} ms`);
      }
      expect(seen.size > 0, "ninguna isla pasó por oculta");
      expect(!errors.length, errors.join("; "));
      return `${seen.size} islas pasaron por oculta (${hiddenFrames} muestras), completas desde su primer cuadro visible`;
    } finally { await context.close(); }
  },
  // fixes-a AC7: the worker throws → notice, main-thread fallback, the same world.
  async "fixes.worker-error"(browser) {
    return fallbackCase(browser, "error");
  },
  // fixes-a AC8: the request is never sent → the 15 s timeout, then the fallback.
  async "fixes.worker-hang"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-worker=hang", waitReady: false });
    try {
      const first = await stats(page);
      expect(first.boot.timeoutMs === 15000, `timeoutMs=${first.boot.timeoutMs}`);
      await page.clock.runFor(14900);
      const before = await stats(page);
      expect(before.boot.state === "loading", `a 14,9 s state=${before.boot.state}`);
      expect(!(await page.evaluate(() => document.querySelector(".voxel-empty[data-boot]") !== null)), "aviso antes del timeout");
      await page.clock.runFor(200);
      expect(await page.evaluate(bootNotice, "fallback"), "sin aviso data-boot=fallback a 15,1 s");
      return await fallbackReady(browser, page, errors, "timeoutMs=15000, loading a 14,9 s, fallback a 15,1 s");
    } finally { await context.close(); }
  },
  // fixes-a AC9: an unreadable answer ({ nope: 1 }) → the fallback.
  async "fixes.worker-garbage"(browser) {
    return fallbackCase(browser, "garbage");
  },
  // fixes-a AC10: worker and fallback fail in attempt 1 → alert with «Reintentar» (keyboard), attempt 2 by the worker.
  async "fixes.worker-retry"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-worker=fail-once", waitReady: false });
    try {
      await until(page, () => window.__aoScene.stats().boot.state === "fallback", "no pasó al fallback");
      await page.clock.runFor(100);
      await until(page, () => window.__aoScene.stats().boot.state === "failed", "no llegó a failed");
      const notice = await page.evaluate(() => {
        const el = document.querySelector('.voxel-empty[data-boot="failed"]');
        const button = el?.querySelector("button");
        const colors = (node) => { const c = getComputedStyle(node); return [c.color, c.borderColor, c.backgroundColor]; };
        return el && { role: el.getAttribute("role"), text: el.textContent, button: button?.textContent ?? null,
          colors: [...colors(el), ...(button ? colors(button) : [])] };
      });
      expect(notice, "sin aviso data-boot=failed");
      expect(notice.role === "alert", `role=${notice.role}`);
      expect(notice.text.includes("No se pudo preparar el mundo."), `texto=${notice.text}`);
      expect(notice.button === "Reintentar", `botón=${notice.button}`);
      for (const color of notice.colors) {
        const { hue, sat } = hueSat(color);
        expect(!((hue >= 330 || hue <= 20) && sat >= 0.35), `color rojizo ${color} (h=${hue.toFixed(0)} s=${sat.toFixed(2)})`);
      }
      let tabs = 0;
      for (; tabs < 80; tabs++) {
        await page.keyboard.press("Tab");
        if (await page.evaluate(() => document.activeElement?.closest('.voxel-empty[data-boot="failed"]') !== null
          && document.activeElement?.tagName === "BUTTON")) break;
      }
      expect(tabs < 80, "Tab no llegó al botón Reintentar");
      await page.keyboard.press("Enter");
      await until(page, () => window.__aoScene.stats().boot.state === "ready", "el reintento no terminó");
      const s = await stats(page);
      expect(JSON.stringify({ state: s.boot.state, source: s.boot.source, attempts: s.boot.attempts })
        === '{"state":"ready","source":"worker","attempts":2}', `boot=${JSON.stringify(s.boot)}`);
      expect(!(await page.evaluate(() => document.querySelector(".voxel-empty[data-boot]") !== null)), "el aviso sigue en pantalla");
      await finish(page);
      const lod = (await stats(page)).lod;
      const normal = await baselineLod(browser);
      expect(JSON.stringify(lod) === JSON.stringify(normal), `lod=${JSON.stringify(lod)} (normal ${JSON.stringify(normal)})`);
      expect(!errors.length, errors.join("; "));
      return `alert + «Reintentar» sin rojo (${notice.colors.join(" ")}), ${tabs + 1} Tab + Enter → boot=worker/2, lod ${JSON.stringify(lod)} = normal`;
    } finally { await context.close(); }
  },
  // N7-AC12: the trip 1 → 2: phases in order, the swap under closed clouds, no input moves it, it ends on the direct view.
  async "n7.trip"(browser) {
    const { context, page, errors } = await viaje(browser);
    try {
      let s = await stats(page);
      expect(s.travel.phase === "idle" && s.travel.veilVisible === false && s.travel.swaps === 0, `en reposo: ${JSON.stringify(s.travel)}`);
      const center = await mainCenter(page);
      await page.mouse.click(center.x, center.y);
      await page.clock.runFor(100);
      expect((await page.evaluate(() => window.__ao.picks())).join() === "main", "el clic en reposo no eligió a Main (sin esto, el resto no prueba nada)");
      await page.evaluate(() => window.__ao.travel(2, 1));
      await stepUntil(page, (x) => x.travel.phase === "out" && x.travel.cover > 0.1, "no pasó por out");
      const before = (await stats(page)).camera;
      await dragWith(page, { px: 200, steps: 5 });
      await page.focus("canvas#scene");
      for (const key of ["ArrowLeft", "ArrowUp", "Home", "+"]) await page.keyboard.press(key);
      const mid = (await stats(page)).camera;
      expect(turned(before.azimuth, mid.azimuth) < 1e-6, `el arrastre o las teclas giraron la cámara ${turned(before.azimuth, mid.azimuth)}°`);
      expect(mid.mode === before.mode && mid.flying === false, `modo ${before.mode}→${mid.mode}, flying ${mid.flying}`);
      const point = await mainCenter(page);
      await page.mouse.click(point.x, point.y);
      await page.mouse.dblclick(point.x, point.y);
      s = await stats(page);
      expect(s.camera.mode !== "island" && s.camera.selectedIsland === null, `doble clic eligió ${s.camera.selectedIsland} (modo ${s.camera.mode})`);
      expect((await page.evaluate(() => window.__ao.picks())).length === 1, "un clic eligió una isla durante el viaje");
      const { seen, last } = await fly(page);
      expect(order(seen) === "out>hold>in>idle", `fases ${order(seen)}`);
      expect(last.travel.swaps === 1 && last.travel.swapCover === 1, `swaps=${last.travel.swaps} swapCover=${last.travel.swapCover}`);
      s = await settle(page);
      const opacity = await page.evaluate(() => document.querySelector("#overlay").style.opacity);
      expect(opacity === "" && s.travel.veilVisible === false, `overlay opacity «${opacity}», veilVisible ${s.travel.veilVisible}`);
      expect(s.camera.mode === "overview" && s.camera.flying === false && s.settled, "no quedó en overview asentada");
      // the same session loaded directly
      const direct = await viaje(browser, "&session=2&qa-ambient=0");
      try {
        const d = (await stats(direct.page)).camera;
        const gap = (a, b) => Math.hypot(...sub3(a, b));
        const offsetOf = (c) => sub3(c.position, c.target);
        expect(gap(d.target, s.camera.target) < 1e-6 && gap(offsetOf(d), offsetOf(s.camera)) < 1e-6,
          `cámara distinta: target ${gap(d.target, s.camera.target)}, offset ${gap(offsetOf(d), offsetOf(s.camera))}`);
      } finally { await direct.context.close(); }
      // closed clouds hide both scenes: the same instant of the hold, going to 2 and going to 3, is the same picture
      const shot = async (to) => {
        const opened = await viaje(browser);
        try {
          await alignTo(opened.page, T0 + 100000);
          await opened.page.evaluate((k) => window.__ao.travel(k, 1), to);
          await stepUntil(opened.page, (x) => x.travel.phase === "hold", "no llegó al hold");
          return crypto.createHash("sha256").update(await opened.page.screenshot({ animations: "disabled" })).digest("hex");
        } finally { await opened.context.close(); }
      };
      const [two, three] = [await shot(2), await shot(3)];
      expect(two === three, `en el hold, 1→2 (${two.slice(0, 12)}) y 1→3 (${three.slice(0, 12)}) se ven distinto`);
      expect(!errors.length, errors.join("; "));
      return `${order(seen)}, swapCover 1, sin entradas, cámara = ?session=2 (<1e-6), hold 1→2 = 1→3 (${two.slice(0, 12)})`;
    } finally { await context.close(); }
  },
  // N7-AC13: retarget, chain, events of the destination, deltas, hidden window, reduced motion, null, the same session.
  async "n7.trip-edges"(browser) {
    const notes = [];
    {
      // retarget during out: one swap, ends on the last
      const { context, page } = await viaje(browser);
      try {
        await page.evaluate(() => window.__ao.travel(2, 1));
        await stepUntil(page, (x) => x.travel.phase === "out" && x.travel.cover > 0.1, "no pasó por out");
        await page.evaluate(() => window.__ao.travel(3, 1));
        const { last } = await fly(page);
        expect(last.travel.swaps === 1 && last.travel.session === "viaje-grande" && last.islands === 25, `retarget: swaps=${last.travel.swaps} ${last.travel.session} islas=${last.islands}`);
        notes.push("retarget swaps 1");
      } finally { await context.close(); }
    }
    {
      // another trip during in: chains with no jump of cover
      const { context, page } = await viaje(browser);
      try {
        await page.evaluate(() => window.__ao.travel(2, 1));
        const mid = await stepUntil(page, (x) => x.travel.phase === "in" && x.travel.cover < 0.8 && x.travel.cover > 0.2, "no pasó por in");
        await page.evaluate(() => window.__ao.travel(3, -1));
        const { seen, last } = await fly(page);
        let jump = Math.abs(seen[0].cover - mid.travel.cover);
        for (let i = 1; i < seen.length; i++) jump = Math.max(jump, Math.abs(seen[i].cover - seen[i - 1].cover));
        expect(jump <= 0.1, `salto de cover ${jump.toFixed(3)} al encadenar`);
        expect(last.travel.swaps === 2 && last.travel.session === "viaje-grande", `encadenado: swaps=${last.travel.swaps} ${last.travel.session}`);
        notes.push(`encadena (salto máx ${jump.toFixed(3)})`);
      } finally { await context.close(); }
    }
    {
      // events of the destination during out do not animate the old world; a delta of it applies after the swap
      const { context, page } = await viaje(browser);
      try {
        await page.evaluate(() => window.__ao.travel(2, 1));
        const out = await stepUntil(page, (x) => x.travel.phase === "out" && x.travel.cover > 0.1, "no pasó por out");
        await page.evaluate(() => window.__aoScene.relay({ kind: "spawn", fromAgentId: "main", toAgentId: "role:software-architect", atMs: 0 }));
        await page.clock.runFor(48);
        const after = await stats(page);
        expect(after.packets === out.packets && after.activeRelay === null && after.events.birds.length === 0,
          `relevo en out: packets ${out.packets}→${after.packets}, pájaros ${after.events.birds.length}`);
        await page.evaluate(() => window.__ao.grow(2));
        const { last } = await fly(page);
        expect(last.islands === 11, `el delta del destino durante out dejó ${last.islands} islas (esperado 11)`);
        notes.push("relevo descartado, delta aplicado (11 islas)");
      } finally { await context.close(); }
    }
    {
      // hidden window in the middle: done on the destination when it comes back
      const { context, page } = await viaje(browser);
      try {
        await page.evaluate(() => window.__ao.travel(2, 1));
        await stepUntil(page, (x) => x.travel.phase === "out" && x.travel.cover > 0.2, "no pasó por out");
        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        let s = await stats(page);
        expect(s.travel.phase === "idle" && s.travel.session === "viaje-equipos" && s.islands === 10, `oculta: ${s.travel.phase} ${s.travel.session} islas=${s.islands}`);
        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.clock.runFor(1500);
        s = await settle(page);
        expect(s.travel.phase === "idle" && s.travel.swaps === 1 && s.camera.mode === "overview", "al volver no quedó en la sesión destino");
        notes.push("ventana oculta: done");
      } finally { await context.close(); }
    }
    {
      // reduced motion: a direct switch, never out
      const { context, page } = await viaje(browser, "&session=1&qa-ambient=0", { reducedMotion: "reduce" });
      try {
        await page.evaluate(() => window.__ao.travel(2, 1));
        const s = await stats(page);
        expect(s.travel.phase === "idle" && s.travel.swaps === 0 && s.islands === 10 && s.travel.session === "viaje-equipos", `reducido: ${JSON.stringify(s.travel)} islas=${s.islands}`);
        await page.clock.runFor(500);
        expect((await stats(page)).travel.phase === "idle", "con movimiento reducido pasó por un viaje");
        notes.push("movimiento reducido: directo");
      } finally { await context.close(); }
    }
    {
      // setWorld(null) cancels; the same session does nothing
      const { context, page } = await viaje(browser);
      try {
        await page.evaluate(() => window.__ao.travel(1));
        await page.clock.runFor(300);
        let s = await stats(page);
        expect(s.travel.phase === "idle" && s.travel.swaps === 0, `misma sesión: ${JSON.stringify(s.travel)}`);
        await page.evaluate(() => window.__ao.travel(2, 1));
        await stepUntil(page, (x) => x.travel.phase === "out" && x.travel.cover > 0.2, "no pasó por out");
        await page.evaluate(() => window.__ao.clear());
        await page.clock.runFor(100);
        s = await stats(page);
        const opacity = await page.evaluate(() => document.querySelector("#overlay").style.opacity);
        expect(s.travel.phase === "idle" && s.travel.veilVisible === false && s.islands === 0 && opacity === "" && s.travel.session === null,
          `null: ${s.travel.phase} veil=${s.travel.veilVisible} islas=${s.islands} opacity «${opacity}»`);
        notes.push("setWorld(null) cancela, la misma sesión no hace nada");
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // I1: to another session and back before the swap (1 → 2 → 1). What stays does not move, what is drawn is where the scene
  // believes it is, and it looks as the same change without the trip. A role may be archived or appear meanwhile. The signs are
  // apart: they are placed again under the clouds, and each has to be by its island, not where it was.
  async "n7.trip-back"(browser) {
    const notes = [];
    const drawn = (s) => Object.fromEntries(s.details.map(({ id, x, z }) => [id, [x, z]]));
    const placed = (s) => Object.fromEntries(s.recipes.map(({ agentId, x, z }) => [agentId, [x, z]]));
    const sorted = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
    const picture = async (page) => {
      await settle(page);
      await alignTo(page, T0 + 100000);
      await page.evaluate(() => window.__aoScene.redraw());
      await page.clock.runFor(200);
      await page.evaluate(() => { document.getElementById("overlay").style.visibility = "hidden"; });
      const png = await page.screenshot({ animations: "disabled" });
      await page.evaluate(() => { document.getElementById("overlay").style.visibility = ""; });
      return png.toString("base64");
    };
    /** Pixels that are another colour: the shadows, worked out again, leave some of them up to 15 levels away. */
    const apart = (page, pictures) => page.evaluate(async (all) => {
      const [a, b] = await Promise.all(all.map(async (b64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      }));
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 40) n++;
      return n;
    }, pictures);
    const levels = (s) => JSON.stringify(s.details.map(({ id, level }) => [id, level]).sort());
    /** How far each sign, or the end of its line, is from the island it names, in pixels. */
    const away = (s) => s.signs.map(({ id, box, line }) => {
      const [x0, y0, x1, y1] = s.screens.find((i) => i.id === id).box.map((v, i) => v * (i % 2 ? 400 : 640));
      const at = line ? { left: line.x2, right: line.x2, top: line.y2, bottom: line.y2 } : box;
      return [id, Math.round(Math.hypot(Math.max(0, x0 - at.right, at.left - x1), Math.max(0, y0 - at.bottom, at.top - y1)))];
    });
    const changes = [
      ["sin cambios", () => {}, 12],
      ["rol archivado", () => window.__ao.archive(1, "role:software-debugger"), 11],
      ["rol nuevo", () => window.__ao.grow(1), 13],
    ];
    for (const [name, change, islands] of changes) {
      const { context, page, errors } = await viaje(browser);
      const still = await viaje(browser);
      try {
        const before = placed(await stats(page));
        await page.evaluate(() => window.__ao.travel(2, 1));
        await stepUntil(page, (x) => x.travel.phase === "out" && x.travel.cover > 0.1, "no pasó por out");
        await page.evaluate(change);
        await page.evaluate(() => window.__ao.travel(1, -1));
        expect((await stats(page)).travel.swaps === 0, `${name}: el mundo ya había cambiado (sin esto, no prueba nada)`);
        const { last } = await fly(page);
        expect(last.travel.swaps === 1 && last.travel.session === "viaje-lod" && last.islands === islands,
          `${name}: swaps=${last.travel.swaps} ${last.travel.session} islas=${last.islands} (esperado ${islands})`);
        const s = await settle(page), now = placed(s);
        expect(sorted(drawn(s)) === sorted(now), `${name}: islas dibujadas en otro lugar que el de la escena: ${
          Object.keys(now).filter((id) => String(drawn(s)[id]) !== String(now[id])).join()}`);
        for (const [id, at] of Object.entries(now)) expect(!before[id] || String(before[id]) === String(at), `${name}: ${id} se movió de ${before[id]} a ${at}`);
        await still.page.evaluate(change);
        const pictures = [await picture(page), await picture(still.page)], [here, direct] = [await stats(page), await stats(still.page)];
        expect(sorted(drawn(here)) === sorted(drawn(direct)), `${name}: islas en otro lugar que sin el viaje`);
        // an island at the edge between two levels of detail keeps the one it had, which depends on the way: another picture
        const alike = levels(here) === levels(direct);
        if (alike) expect((await apart(page, pictures)) === 0, `${name}: se ve distinto que sin el viaje (${await apart(page, pictures)} px)`);
        expect(alike || name === "rol nuevo", `${name}: otro nivel de detalle que sin el viaje`);
        const signs = away(here), far = signs.filter(([, px]) => px > 24);
        expect(signs.length > 3 && !far.length, `${name}: carteles lejos de su isla: ${JSON.stringify(far)} de ${signs.length}`);
        // the frames go on, and a click still reaches the island under it
        const point = await mainCenter(page);
        await page.mouse.click(point.x, point.y);
        await page.clock.runFor(100);
        expect((await page.evaluate(() => window.__ao.picks())).join() === "main", `${name}: el clic en Main no la eligió`);
        expect(!errors.length, `${name}: ${errors.join("; ")}`);
        if (name === "rol archivado") {
          // the case is worth something only if working out this world again gives other places
          for (const [to, dir] of [[2, 1], [1, -1]]) {
            await page.evaluate(([k, d]) => window.__ao.travel(k, d), [to, dir]);
            await fly(page);
          }
          expect(sorted(placed(await settle(page))) !== sorted(now), "recalculada, la disposición es la misma: el caso no distingue nada");
        }
        notes.push(alike ? name : `${name} (sin comparar la imagen: otro nivel de detalle)`);
      } finally {
        await context.close();
        await still.context.close();
      }
    }
    return notes.join(", ");
  },
  // N7-AC14: 60 fps only while it lasts, nothing at rest, the normal cadence after, and the preload never asks for a frame.
  async "n7.cadence"(browser) {
    let note = "";
    {
      const { context, page } = await viaje(browser);
      try {
        // the preload: no frames while it runs, no periodic work after
        const frames = (await stats(page)).frames;
        await page.evaluate(() => window.__ao.preload([0, 2, 3]));
        for (let i = 0; i < 300; i++) {
          const { cached, pending } = (await stats(page)).preload;
          if (cached >= 3 && pending === 0) break;
          await page.clock.runFor(100);
          await sleep(30);
        }
        const s = await stats(page);
        expect(s.preload.pending === 0, `precarga: quedan ${s.preload.pending} pasos`);
        expect(s.preload.cached === 3, `precarga: ${s.preload.cached} de 3 en el caché`);
        expect(s.frames === frames, `la precarga dibujó ${s.frames - frames} cuadros`);
        const slices = s.preload.slices;
        const quiet = await delta(page, 30000);
        const after = await stats(page);
        expect(quiet === 0 && after.preload.slices === slices, `tras precargar: ${quiet} cuadros y ${after.preload.slices - slices} tramos en 30 s`);
        note = `precarga ${slices} tramos, 0 cuadros, sin trabajo periódico`;
        // the trip: 60 fps while it lasts, nothing after
        const start = after.frames;
        await page.evaluate(() => window.__ao.travel(2, 1));
        const { seen, last } = await fly(page);
        const rate = (last.frames - start) / ((seen.length - 1) * 16 / 1000);
        expect(rate >= 54, `durante el viaje ${rate.toFixed(1)} cuadros/s (esperado ≥ 54)`);
        await page.clock.runFor(500);
        const rest = await delta(page, 30000);
        expect(rest === 0, `reposo tras done: ${rest} cuadros en 30 s`);
        note += `; viaje ${rate.toFixed(1)} cuadros/s, reposo 0 en 30 s`;
      } finally { await context.close(); }
    }
    {
      const { context, page } = await viaje(browser, "&session=1");
      try {
        await page.evaluate(() => window.__ao.travel(2, 1));
        await fly(page);
        await page.clock.runFor(15100);
        const rate = await delta(page, 1000);
        expect(rate >= 7 && rate <= 9, `con el ambiente, 15,1 s después: ${rate} cuadros/s`);
        note += `; ambiente ${rate} cuadros/s`;
      } finally { await context.close(); }
    }
    return note;
  },
  // N7-AC15: a preloaded session arrives fast; without the preload the layout is made under the clouds, to the same positions.
  async "n7.preload"(browser) {
    let cached, cold, hold;
    {
      const { context, page } = await viaje(browser);
      try {
        await page.evaluate(() => window.__ao.preload([3]));
        for (let i = 0; i < 100 && (await stats(page)).preload.cached < 1; i++) {
          await page.clock.runFor(100);
          await sleep(30);
        }
        const before = (await stats(page)).preload;
        expect(before.cached === 1, "la sesión 3 no quedó en el caché");
        await page.evaluate(() => window.__ao.travel(3, 1));
        const { last } = await fly(page);
        expect(last.preload.hits === before.hits + 1, `hits ${before.hits}→${last.preload.hits}`);
        expect(last.travel.lastHoldMs <= 250, `lastHoldMs ${last.travel.lastHoldMs.toFixed(0)} ms (esperado ≤ 250)`);
        cached = worldOf(await settle(page));
        hold = last.travel.lastHoldMs;
      } finally { await context.close(); }
    }
    {
      const { context, page } = await viaje(browser, "&session=1&qa-ambient=0&qa-preload=0");
      try {
        await page.evaluate(() => window.__ao.preload([3]));
        await page.clock.runFor(2000);
        expect((await stats(page)).preload.cached === 0, "con qa-preload=0 hay caché");
        await page.evaluate(() => window.__ao.travel(3, 1));
        const { last } = await fly(page);
        expect(last.preload.misses === 1 && last.preload.hits === 0, `misses ${last.preload.misses}, hits ${last.preload.hits}`);
        expect(last.travel.swaps === 1 && last.travel.lastHoldMs < 1500, `en frío: swaps ${last.travel.swaps}, hold ${last.travel.lastHoldMs.toFixed(0)} ms`);
        cold = worldOf(await settle(page));
      } finally { await context.close(); }
    }
    expect(cached === cold, "las posiciones en frío no son las del caso precargado");
    return `precargada: hold ${hold.toFixed(0)} ms (≤ 250); en frío: mismas posiciones (${JSON.parse(cold).length} islas)`;
  },
};

let failed = 0;
try {
  await ensureVite();
  const browser = await playwright.chromium.launch({ args: process.env.TEST_AMBIENT_GPU === "1" ? ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] : ["--use-angle=swiftshader"] });
  try {
    const frames = watchFrames(browser);
    const only = process.argv[2];
    for (const [name, run] of Object.entries(cases)) {
      if (only && !only.split(",").includes(name)) continue;
      try {
        frames.length = 0;
        const note = await run(browser);
        expect(!frames.length || name === "ambient.draw-error", frames.join("; ")); // that one breaks them on purpose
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
