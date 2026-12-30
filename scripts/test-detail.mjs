#!/usr/bin/env node
// ADR 0057 and 0061, in a real browser with the GPU: the detail of the islands, its cap, the shadow of the sun, the new
// `refugio`, and the designs that go up to the card, leave it and come back after losing the graphics context.
// Each case tries to break one limit of the plan (AC1 to AC5, AC23, AC26 of T1) and reads what the page really drew: the
// triangles come from the calls to WebGL, the light from the pixels, and what is a face, a floor or a wall from the baked
// grid, never from the function under test.
//
//   node scripts/test-detail.mjs [case,case]     TEST_DETAIL_PORT (5173 by default) reuses a vite that answers there
//
// One fresh context per case with a fake clock. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { watchFrames } from "./frame-errors.mjs";
import { meshBytes, serveChanged, SLOW, sumOf } from "./mesh-bytes.mjs";
import { loadGrid, loadScene, random, root as repo } from "./scene-kit.mjs";
import { cellAt, material as m } from "../ui/src/scene/baked/grid.mjs";

const PORT = Number(process.env.TEST_DETAIL_PORT) || 5173;
const base = `http://localhost:${PORT}`;
const T0 = Date.parse("2026-12-17T12:00:00Z");
const GPU = { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] };
const FRAME_LIMIT = 1_000_000, FEW_LIMIT = 540_000;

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

/**
 * Runs in the page before anything else: adds up the triangles of every call to WebGL, frame by frame, those that go to the
 * frame (ADR 0064: a buffer with samples, copied to the canvas) apart from those that go to a texture (the shadow map), and reads the pixels of `__gl.points` right after drawing.
 */
function watchGl() {
  const T = window.__gl = { frames: [], points: null, light: [], canvas: 0, other: 0 };
  const proto = WebGL2RenderingContext.prototype, frames = new WeakSet();
  let target = null, inFrame = false;
  const attach = proto.framebufferRenderbuffer;
  proto.framebufferRenderbuffer = function (kind, point, ...rest) {
    if (point === this.COLOR_ATTACHMENT0) frames.add(target); // the shadow map has a texture there
    return attach.call(this, kind, point, ...rest);
  };
  const bind = proto.bindFramebuffer;
  proto.bindFramebuffer = function (kind, buffer) {
    if (kind !== this.READ_FRAMEBUFFER) target = buffer;
    return bind.call(this, kind, buffer);
  };
  const add = (mode, triangles) => { if (mode === 4 && inFrame) T[target && !frames.has(target) ? "other" : "canvas"] += triangles; };
  for (const [name, count] of [["drawElements", (a) => a[1] / 3], ["drawArrays", (a) => a[2] / 3],
    ["drawElementsInstanced", (a) => a[1] / 3 * a[4]], ["drawArraysInstanced", (a) => a[2] / 3 * a[3]]]) {
    const call = proto[name];
    proto[name] = function (...args) { add(args[0], count(args)); return call.apply(this, args); };
  }
  const linear = Float32Array.from({ length: 256 }, (_, v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (draw) => raf((t) => {
    T.canvas = T.other = 0;
    inFrame = true;
    draw(t);
    inFrame = false;
    if (!T.canvas) return;
    T.frames.push([T.canvas, T.other]);
    if (!T.points) return;
    const gl = document.querySelector("#scene").getContext("webgl2"), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    T.buffer ??= new Uint8Array(w * h * 4);
    bind.call(gl, gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, T.buffer);
    bind.call(gl, gl.FRAMEBUFFER, target);
    T.light.push(T.points.map(([x, y]) => {
      const i = ((h - 1 - Math.floor(y * h)) * w + Math.floor(x * w)) * 4;
      return 0.2126 * linear[T.buffer[i]] + 0.7152 * linear[T.buffer[i + 1]] + 0.0722 * linear[T.buffer[i + 2]];
    }));
  });
}

async function open(browser, query, { size = [1670, 940], density = 1.5, reducedMotion = "no-preference", watch = true, init, boot = 0, before } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: density, timezoneId: "UTC", locale: "es-AR", reducedMotion });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  if (watch) await page.addInitScript(watchGl);
  if (init) await page.addInitScript(init);
  await before?.(page);
  await page.goto(`${base}/island-preview.html?${query}`);
  if (boot) {
    await page.waitForFunction(() => window.__aoScene);
    await page.clock.runFor(boot);
  }
  await ready(page);
  return { context, page, errors };
}
const stats = (page) => page.evaluate(() => window.__aoScene.stats());
async function ready(page) {
  for (let i = 0; ; i++) {
    if (await page.evaluate(() => !!window.__aoScene?.stats().meshReady).catch(() => false)) break;
    if (i > 1200) throw new Check("la escena no cargó en 60 s");
    await sleep(50);
  }
  await settle(page);
}
async function settle(page) {
  for (let i = 0; i < 80; i++) {
    await page.clock.runFor(250);
    if ((await stats(page)).settled) return;
    await sleep(10); // the programs are compiled in real time
  }
  const s = await stats(page);
  throw new Check(`la escena no se asentó: ${JSON.stringify({ flying: s.camera.flying, coasting: s.camera.coasting, camera: s.camera.position, target: s.camera.target, distance: s.camera.distance, excess: s.camera.astray, staging: s.staging, events: s.events, fading: s.details.filter((d) => d.from).length, routes: s.routes.length })}`);
}
async function show(page, agents) {
  await page.evaluate((list) => window.__ao.show(list), agents);
  await page.clock.runFor(1500);
  await settle(page);
}
const look = (page, view) => page.evaluate((v) => window.__aoScene.look(v), view);
const step = (page, ms = 17) => page.clock.runFor(ms);
const crowd = async (page, count) => { await page.evaluate((n) => window.__ao.setCount(n), count); await page.clock.runFor(1500); await settle(page); };
/** The same page twice, the second one without the cap of few islands (ADR 0057). */
async function twins(browser, query, options = {}) {
  let found = false;
  const plain = async (page) => page.route((url) => url.pathname.endsWith("/scene/index.ts"), async (route) => {
    const response = await route.fetch(), body = await response.text();
    found = body.includes("const FEW_ISLANDS = 10;");
    await route.fulfill({ response, body: body.replace("const FEW_ISLANDS = 10;", "const FEW_ISLANDS = 0;") });
  });
  const one = await open(browser, query, options), two = await open(browser, query, { ...options, before: plain });
  expect(found, "no se encontró el valor de «pocas islas»");
  return { pages: [one.page, two.page], errors: () => [...one.errors, ...two.errors], close: () => Promise.all([one.context.close(), two.context.close()]) };
}
/** Each island: its level, whether it is fading, and whether its box touches the frame, worked out here with the planes of the camera. */
async function seen(page) {
  const s = await stats(page), { drawn, details, recipes, lifts } = s, { width, height } = page.viewportSize(), camera = cameraOf(s, [width, height]);
  const frustum = new scene.Frustum().setFromProjectionMatrix(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse));
  return { drawn, islands: details.map(({ id, level, from, blend, x, z }) => {
    const { halfX, halfZ, top, bottom } = recipeOf(recipes.find((r) => r.agentId === id).recipeId).recipe, y = lifts[id] ?? 0;
    const box = new scene.Box3(new scene.Vector3(x - halfX, y + bottom, z - halfZ), new scene.Vector3(x + halfX, y + top, z + halfZ));
    return { id, level, from, blend, touches: frustum.intersectsBox(box) };
  }) };
}
/** Whether two pages show the same to the byte. The first capture may come before the last frame is on screen (also with the same page twice), so it asks again. */
async function sameImage([one, two]) {
  for (let i = 0; i < 4; i++) {
    const [a, b] = [await one.screenshot(), await two.screenshot()];
    if (a.equals(b)) return true;
    await sleep(200);
  }
  return false;
}
/**
 * One frame of the two pages against each other: every island in the frame is at the level and in the middle of the fade of the page without the cap.
 * The one that has just had its detail back (`now`) has to be whole, and for a while (`back`) its fades are its own: they start later than there.
 */
function fadesAgainst(mine, plain, now, back) {
  return mine.islands.flatMap((island, i) => {
    const { id, level, from, blend, touches } = island, other = plain.islands[i];
    if (!touches || level === other.level && from === other.from && Math.abs(blend - other.blend) < 1e-6) return [];
    if (level === other.level && (from === null || !now.includes(id)) && back.has(id)) return [];
    return [`${id} en ${from ?? ""}>${level} al ${Math.round(blend * 100)} %, sin el tope ${other.from ?? ""}>${other.level} al ${Math.round(other.blend * 100)} %`];
  });
}
/** What is wrong with the view of `mine` against the one of `plain`, and how many islands the cap left with less detail. */
function against(mine, plain) {
  const wrong = [];
  let lower = 0;
  for (const [i, island] of mine.islands.entries()) {
    const other = plain.islands[i];
    if (island.id !== other.id) wrong.push(`${island.id} no es ${other.id}`);
    if (island.level === other.level && (island.from === other.from || !island.touches)) continue;
    if (island.touches) wrong.push(`${island.id} a la vista en ${island.from ?? ""}>${island.level}, sin el tope ${other.from ?? ""}>${other.level}`);
    else lower++;
  }
  const total = mine.drawn.islands + mine.drawn.scenery;
  if (total > mine.drawn.limit) wrong.push(`${total} triángulos con un tope de ${mine.drawn.limit}`);
  return { wrong, lower };
}

/** `n` islands of the biggest design, in five teams, with `people` persons each. */
const big = (n, people = 1, mark) => Array.from({ length: n }, (_, i) => [`oficio-${i}`, ["software", "general", "product", "content", "game"][i % 5], people, mark]);
const TEAMS = [["software-architect", "software"], ["software-engineer", "software"], ["software-test-engineer", "software"], ["software-debugger", "software"],
  ["software-docs-writer", "software"], ["Explore", "general"], ["general-purpose", "general"], ["oficio-raro", "general"],
  ["product-spec", "product"], ["product-discovery", "product"], ["content-writer", "content"], ["content-editor", "content"]];

// ---- what the grid says: faces, the sun on them and which ones the camera sees ----
const scene = await loadScene({ "voxel-mesh-batch.ts": "meshRoleIsland", "voxel-materials.ts": "voxelKinds", "voxel-camera.ts": "FIELD_OF_VIEW",
  "voxel-vertex.ts": "facesOf, readCorners, readFace", three: "Box3, Frustum, PerspectiveCamera, Vector3" });
const meshes = new Map();
const recipeOf = (id) => {
  if (!meshes.has(id)) { const grid = loadGrid(id); meshes.set(id, { grid, recipe: scene.meshRoleIsland(id, grid, scene.voxelKinds) }); }
  return meshes.get(id);
};
function cameraOf(s, [width, height]) {
  const camera = new scene.PerspectiveCamera(scene.FIELD_OF_VIEW, width / height, 1, 10000);
  camera.position.set(...s.camera.position);
  camera.lookAt(...s.camera.target);
  camera.updateMatrixWorld();
  return camera;
}
/** The faces of an island that the camera sees whole: middle on screen (0–1), kind, normal and the four numbers of light. */
function facesInSight(s, size, island, part = "solid") {
  const { grid, recipe } = recipeOf(island.recipeId), camera = cameraOf(s, size), lift = s.lifts[island.agentId] ?? 0;
  const mesh = recipe[part], out = [];
  const eye = camera.position.clone().sub(new scene.Vector3(island.x, lift, island.z));
  for (let i = 0; i < scene.facesOf(mesh); i++) {
    const face = scene.readFace(mesh, i), middle = new scene.Vector3(face.x, face.y, face.z);
    const normal = new scene.Vector3(face.nx, face.ny, face.nz), towards = eye.clone().sub(middle), far = towards.length();
    towards.normalize();
    if (normal.dot(towards) < 0.3) continue;
    const on = middle.clone().add(new scene.Vector3(island.x, lift, island.z)).project(camera);
    if (Math.abs(on.x) > 0.98 || Math.abs(on.y) > 0.98 || on.z > 1) continue;
    let free = true;
    for (let d = 0.3; free && d < Math.min(far, 160); d += 0.3) {
      const p = middle.clone().addScaledVector(normal, 0.05).addScaledVector(towards, d);
      if (cellAt(grid, Math.round(p.x), Math.round(p.y), Math.round(p.z))) free = false;
    }
    if (!free) continue;
    const corners = scene.readCorners(mesh, i);
    out.push({ at: [(on.x + 1) / 2, (1 - on.y) / 2], kind: scene.voxelKinds[face.layer], normal: normal.toArray(), middle: middle.toArray(),
      contact: corners.map(({ contact }) => contact), dark: corners.map(({ dark }) => dark) });
  }
  return out;
}
/** The outlines on screen (0–1) of the faces of lanterns and windows of every island that look at the camera, hidden or not. */
function lampsOnScreen(s, size) {
  const camera = cameraOf(s, size), out = [];
  for (const island of s.recipes) {
    const { solid } = recipeOf(island.recipeId).recipe, at = new scene.Vector3(island.x, s.lifts[island.agentId] ?? 0, island.z);
    for (let i = 0; i < scene.facesOf(solid); i++) {
      const face = scene.readFace(solid, i);
      if (!["lantern", "window"].includes(scene.voxelKinds[face.layer])) continue;
      const corners = scene.readCorners(solid, i).map(({ x, y, z }) => new scene.Vector3(x, y, z).add(at));
      if (new scene.Vector3(face.nx, face.ny, face.nz).dot(camera.position.clone().sub(corners[0])) <= 0) continue;
      const seen = corners.map((corner) => corner.project(camera));
      if (seen.every((c) => c.z < 1 && Math.abs(c.x) < 1.1 && Math.abs(c.y) < 1.1)) out.push(seen.map((c) => [(c.x + 1) / 2, (1 - c.y) / 2]));
    }
  }
  return out;
}
/**
 * Runs in the page before anything else: the bytes of the buffers that are on the card, from the calls to WebGL, and whether a
 * frame ever drew an island whose buffers were not all there (the card says it with an error, or there are fewer indices or fewer
 * vertices than what it draws: the index is one for every island, so it says nothing about the vertices of each one). `on`: how many buffers the card has of each kind of number and size. Only the meshes of the islands are of Int16Array.
 */
function watchBuffers() {
  const T = window.__buffers = { live: 0, short: [], errors: [], sent: [], most: [0, 0], on: {} }, proto = WebGL2RenderingContext.prototype;
  let ours = new WeakMap();
  const count = (buffer, by) => { const key = ours.get(buffer); if (key) T.on[key] = (T.on[key] ?? 0) + by; };
  let sizes = new WeakMap(), bound = new Map(), arrays = new WeakMap(), layouts = new WeakMap(), vertices = null;
  const wrap = (name, before) => { const call = proto[name]; proto[name] = function (...args) { before.call(this, args); return call.apply(this, args); }; };
  // the index buffer is of the vertex array that is bound, the other one is of the context
  wrap("bindVertexArray", ([array]) => { vertices = array; });
  wrap("bindBuffer", ([kind, buffer]) => { if (kind === 34963 && vertices) arrays.set(vertices, buffer); else bound.set(kind, buffer); });
  wrap("bufferData", function ([kind, data]) {
    const buffer = kind === 34963 && vertices ? arrays.get(vertices) : bound.get(kind), bytes = typeof data === "number" ? data : data.byteLength;
    if (!buffer || this.isContextLost()) return;
    T.live += bytes - (sizes.get(buffer) ?? 0);
    T.sent.push(bytes);
    count(buffer, -1);
    ours.set(buffer, typeof data === "number" ? "" : `${data.constructor.name} ${bytes}`);
    count(buffer, 1);
    sizes.set(buffer, bytes);
  });
  wrap("deleteBuffer", ([buffer]) => { if (buffer) { T.live -= sizes.get(buffer) ?? 0; count(buffer, -1); ours.delete(buffer); sizes.delete(buffer); } });
  // where each vertex array looks for its attributes: location → buffer, kind of number and bytes from a vertex to the next
  wrap("vertexAttribPointer", ([place, , type, , stride]) => { if (vertices) layouts.set(vertices, (layouts.get(vertices) ?? new Map()).set(place, { buffer: bound.get(34962), type, stride })); });
  wrap("drawElements", function ([, count, type, offset]) {
    if (this.isContextLost()) return;
    const buffer = vertices ? arrays.get(vertices) : bound.get(34963), layout = [...layouts.get(vertices ?? T)?.values() ?? []], end = offset + count * (type === 5125 ? 4 : 2);
    const corners = 4 * Math.ceil(end / 4 / 6); // of an island: four for each six indices of four bytes
    if ((sizes.get(buffer) ?? 0) < end || (vertices && !layout.length) || layout.some((one) => one.type === 5122 && (sizes.get(one.buffer) ?? 0) < corners * one.stride)) T.short.push(count);
  });
  window.addEventListener("webglcontextlost", () => { sizes = new WeakMap(); bound = new Map(); arrays = new WeakMap(); layouts = new WeakMap(); vertices = null; T.live = 0; T.on = {}; ours = new WeakMap(); }, true);
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (draw) => raf((t) => {
    T.sent = [];
    draw(t);
    const sent = T.sent.filter((bytes) => bytes > 65_536), bytes = sent.reduce((sum, n) => sum + n, 0);
    if (sent.length > 1 && bytes > T.most[0]) T.most = [bytes, sent.length]; // one array alone may be bigger than the share of a frame
    const gl = document.querySelector("#scene")?.getContext("webgl2"), error = gl && !gl.isContextLost() ? gl.getError() : 0;
    if (error && error !== 37442) T.errors.push(error); // CONTEXT_LOST_WEBGL is told once
  });
}
const buffers = (page) => page.evaluate(() => ({ live: window.__buffers.live, short: window.__buffers.short.length, errors: window.__buffers.errors }));
/** The meshes of `meshes` (mesh-bytes.mjs) that are on the card: no two of them weigh the same. */
const onCard = async (page, meshes) => { const on = await page.evaluate(() => window.__buffers.on); return meshes.filter(({ bytes }) => on[`Int16Array ${bytes}`] === 1); };
/** The card has every mesh of the designs in use and the index, each one once, and none of the other designs. */
async function exactly(page, used, where) {
  const { of, index } = await meshBytes(), on = await page.evaluate(() => window.__buffers.on);
  const wanted = [["índice", `Uint32Array ${index}`, 1], ...[...of].flatMap(([id, meshes]) => meshes.map(({ name, bytes }) => [name, `Int16Array ${bytes}`, used.includes(id) ? 1 : 0]))];
  const wrong = wanted.filter(([, key, times]) => (on[key] ?? 0) !== times).map(([name, key, times]) => `${name}, ${key}, está ${on[key] ?? 0} veces y va ${times}`);
  expect(!wrong.length, `${where}: ${wrong.join("; ")}`);
}
/** The most a frame sent to the card in several buffers, from here on. */
const sentFrom = (page) => page.evaluate(() => { window.__buffers.most = [0, 0]; });
const mostSent = (page) => page.evaluate(() => window.__buffers.most);
/** Until the page lets go of the vertices: it does it in idle moments, after the places of the persons. */
async function letGo(page) {
  for (let i = 0; i < 120; i++) {
    if ((await stats(page)).meshing.heldBytes === 0) return;
    await page.clock.runFor(1000);
  }
  throw new Check(`la página sigue guardando ${(await stats(page)).meshing.heldBytes} bytes de vértices`);
}
/** How many pixels of two shots differ by more than 2 of 255, and the farthest one. */
const differ = (page, one, two) => page.evaluate(async (shots) => {
  const [a, b] = await Promise.all(shots.map(async (b64) => {
    const map = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()), c = new OffscreenCanvas(map.width, map.height).getContext("2d");
    c.drawImage(map, 0, 0);
    return c.getImageData(0, 0, map.width, map.height).data;
  }));
  let pixels = 0, most = 0;
  for (let i = 0; i < a.length; i += 4) {
    const off = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (off > 2) pixels++;
    most = Math.max(most, off);
  }
  return { pixels, most, total: a.length / 4 };
}, [one.toString("base64"), two.toString("base64")]);
const context3d = (page, what) => page.evaluate((name) => {
  const gl = document.querySelector("#scene").getContext("webgl2");
  (window.__lose ??= gl.getExtension("WEBGL_lose_context"))[name]();
}, what);
/** What the card says of what the frame is drawn on, and of the canvas it is copied to. */
const samplesOf = (page) => page.evaluate(() => {
  const gl = document.querySelector("#scene").getContext("webgl2"), read = () => ({ samples: gl.getParameter(gl.SAMPLES), depth: gl.getParameter(gl.DEPTH_BITS), complete: gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE });
  const own = gl.getParameter(gl.FRAMEBUFFER_BINDING), frame = read(), size = own && [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT].map((at) => {
    gl.bindRenderbuffer(gl.RENDERBUFFER, gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, at, gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME));
    return [gl.RENDERBUFFER_SAMPLES, gl.RENDERBUFFER_WIDTH, gl.RENDERBUFFER_HEIGHT].map((n) => gl.getRenderbufferParameter(gl.RENDERBUFFER, n)).join();
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const canvas = read();
  gl.bindFramebuffer(gl.FRAMEBUFFER, own);
  return { own: !!own, frame, size, canvas, wide: gl.drawingBufferWidth, high: gl.drawingBufferHeight, error: gl.getError() };
});
/** In the page, before anything else: `__grab()` gives the bytes of the canvas, alpha and all, right after the next frame. */
function watchCanvas() {
  const raf = window.requestAnimationFrame.bind(window), bind = WebGL2RenderingContext.prototype.bindFramebuffer;
  window.requestAnimationFrame = (draw) => raf((t) => {
    draw(t);
    if (!window.__want) return;
    const gl = document.querySelector("#scene").getContext("webgl2"), own = gl.getParameter(gl.FRAMEBUFFER_BINDING), bytes = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    bind.call(gl, gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    bind.call(gl, gl.FRAMEBUFFER, own);
    window.__bytes = bytes;
    window.__want = false;
  });
}
async function canvasBytes(page) {
  await page.evaluate(() => { window.__want = true; window.__aoScene.redraw(); });
  await page.clock.runFor(100);
  const url = await page.evaluate(() => new Promise((done) => { const read = new FileReader(); read.onload = () => done(read.result); read.readAsDataURL(new Blob([window.__bytes])); }));
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}
/**
 * Changes what the page loads: `plain`, as if the browser smoothed the edges (the canvas with `antialias` and no buffer of its
 * own); `bare`, without the sky, so that what is behind the canvas shows. Gives whether it found everything to change.
 */
const rewired = async (page, { plain, bare }) => {
  const left = new Set([...plain ? ["antialias: false, depth: false", "voxel-frame"] : [], ...bare ? ["scene.add(sky.mesh);"] : []]);
  const swap = (text, from, to) => { if (text.includes(from)) left.delete(from); return text.replace(from, to); };
  await page.route((url) => /\/scene\/(index|voxel-frame)\.ts$/.test(url.pathname), async (route) => {
    const response = await route.fetch();
    let body = await response.text();
    if (new URL(route.request().url()).pathname.endsWith("index.ts")) {
      if (plain) body = swap(body, "antialias: false, depth: false", "antialias: true");
      if (bare) body = swap(body, "scene.add(sky.mesh);", "");
    } else if (plain) {
      left.delete("voxel-frame");
      body = "export const createFrame = () => ({ resize() {}, use() {}, clip() {}, present() {} });";
    }
    await route.fulfill({ response, body });
  });
  return () => !left.size;
};
const MB = (bytes) => `${(bytes / 2 ** 20).toFixed(1)} MB`;

const spread = (list, n) => Array.from({ length: Math.min(n, list.length) }, (_, i) => list[Math.floor(i * list.length / Math.min(n, list.length))]);
const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
const islandOf = (s, id) => s.recipes.find((r) => r.agentId === id);

/** What each scene draws; but for «ocho islas», what it drew on 1258665, before the edges and the pace of the rest changed (ADR 0064): the triangles of the islands, how many there are and the ones at middle detail; the others, near. Whoever changes the detail on purpose changes it here. */
const DETAIL_WAS = {
  "ocho islas": { query: "fixture=lod", count: 8, size: "1670x940", triangles: 434766, mid: "role:software-docs-writer", islands: 10 }, // with the cap of few islands (ADR 0057); before, 461860 and none
  "doce islas": { query: "fixture=lod", size: "1670x940", triangles: 647106, mid: "", islands: 15 },
  "cuatro equipos": { query: "fixture=equipos", size: "1670x940", triangles: 604004, mid: "role:product-ux", islands: 14 },
  "cuatro equipos, ventana chica": { query: "fixture=equipos", size: "900x600", triangles: 228214, mid: "hub:general hub:product hub:software main role:Explore role:general-purpose role:product-discovery role:product-spec role:product-ux role:software-architect role:software-test-engineer", islands: 14 },
  "cuatro equipos, ventana grande": { query: "fixture=equipos", size: "1920x1080", triangles: 662990, mid: "", islands: 14 },
  "veinticinco islas": { query: "fixture=viaje&session=3", size: "1670x940", triangles: 882924, mid: "big:10 big:11 big:12 big:13 big:14 big:15 big:21 big:6 big:7 big:8 big:9", islands: 30 },
  "veinticinco islas, ventana mínima": { query: "fixture=viaje&session=3", size: "640x400", triangles: 738824, mid: "big:0 big:10 big:11 big:12 big:13 big:14 big:15 big:19 big:2 big:20 big:21 big:4 big:6 big:7 big:8 big:9 hub:game hub:product", islands: 30 },
};

const cases = {
  // ADR 0064: the edges have the two samples asked for, read from the card, also after everything that makes the buffers again.
  // The canvas has none, nor depth: it would be memory for nothing.
  async "edges.samples"(browser) {
    const { context, page, errors } = await open(browser, "fixture=equipos", { density: 1 }), notes = [];
    try {
      const look2 = async (when, samples = 2) => {
        await settle(page);
        const { own, frame, size, canvas, wide, high, error } = await samplesOf(page), box = `${samples},${wide},${high}`;
        expect(own && frame.complete && frame.samples === samples && frame.depth >= 24, `${when}: ${JSON.stringify(frame)} (se piden ${samples} muestras)`);
        expect(size.every((x) => x === box), `${when}: los búferes son ${size.join(" y ")}, el lienzo ${box}`);
        expect(canvas.samples === 0 && canvas.depth === 0, `${when}: el lienzo reserva ${JSON.stringify(canvas)}`);
        expect(!error && !errors.length, `${when}: WebGL ${error}, ${errors.join("; ")}`);
        notes.push(`${when} ${wide}x${high}`);
      };
      await look2("al abrir");
      await page.setViewportSize({ width: 1101, height: 703 });
      await look2("otra ventana");
      const cdp = await context.newCDPSession(page);
      const resized = async (width, height, deviceScaleFactor) => {
        const wide = () => page.evaluate(() => document.querySelector("#scene").width), was = await wide();
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
        await cdp.send("Page.captureScreenshot"); // the media queries are looked at with a real frame (ambient.scale)
        for (let i = 0; i < 100 && await wide() === was; i++) { await sleep(20); await page.clock.runFor(50); }
      };
      await resized(1101, 703, 1.5);
      await look2("otra densidad");
      const back = async () => { await context3d(page, "restoreContext"); for (let i = 0; i < 50 && await page.evaluate(() => document.querySelector("#scene").getContext("webgl2").isContextLost()); i++) await sleep(20); };
      await context3d(page, "loseContext");
      await sleep(30);
      await back();
      await look2("contexto recuperado");
      await context3d(page, "loseContext");
      await sleep(30);
      await resized(1303, 811, 1.2);
      await back();
      await look2("otra ventana con el contexto perdido");
      expect(new Set(notes.map((x) => x.split(" ").at(-1))).size === 4, `los tamaños no cambiaron: ${notes.join("; ")}`);
    } finally { await context.close(); }
    // cards that do not offer two: the closest there is, and without any the scene is drawn all the same
    for (const [offered, wanted] of [[[8, 4, 1], 4], [[], 0]]) {
      const got = await open(browser, "fixture=equipos", { density: 1, init: `(() => { const proto = WebGL2RenderingContext.prototype, ask = proto.getInternalformatParameter; proto.getInternalformatParameter = function (...a) { return a[2] === this.SAMPLES ? Int32Array.from(${JSON.stringify(offered)}) : ask.apply(this, a); }; })()` });
      try {
        const { frame, error } = await samplesOf(got.page), shot = await got.page.screenshot(), where = `si la placa ofrece ${offered.join(", ") || "nada"}`;
        expect(frame.samples === wanted && frame.complete && !error && !got.errors.length, `${where}: ${JSON.stringify(frame)}, WebGL ${error}, ${got.errors.join("; ")}`);
        const lit = await got.page.evaluate(async (b64) => { const map = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()), c = new OffscreenCanvas(map.width, map.height).getContext("2d"); c.drawImage(map, 0, 0); return new Set(new Uint32Array(c.getImageData(0, 0, map.width, map.height).data.buffer)).size; }, shot.toString("base64"));
        expect(lit > 5000, `${where}: la escena tiene ${lit} colores`);
        notes.push(`${where}, ${wanted}`);
      } finally { await got.context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0064: with its own buffer the scene is the one the browser gives with two samples, byte by byte of the canvas: tones,
  // color, alpha, shadow map, clouds of a trip, and after another window and a lost context.
  async "edges.same"(browser) {
    const plain = await playwright.chromium.launch({ args: [...GPU.args, "--webgl-msaa-sample-count=2"] }), notes = [];
    try {
      const scenes = {
        "8 islas": { query: "fixture=lod", run: (page) => page.evaluate(() => window.__ao.setCount(8)) },
        "una de cerca, con su sombra": { query: "fixture=equipos", async run(page) { const at = islandOf(await stats(page), "role:general-purpose"); await look(page, { target: [at.x, 4, at.z], azimuth: 38, elevation: 25, distance: 130 }); } },
        "al atardecer": { query: "fixture=equipos", run: (page) => page.evaluate(() => window.__aoScene.setAtmosphere("atardecer")) },
        "un viaje": { query: "fixture=viaje&session=1", trip: true, async run(page) { await page.evaluate(() => window.__ao.travel(2)); } },
        "otra ventana, densidad 1": { query: "fixture=equipos", density: 1, run: (page) => page.setViewportSize({ width: 1101, height: 703 }) },
        "sin cielo, con lo de atrás a la vista": { query: "fixture=equipos", bare: true, run: () => {} },
        "contexto recuperado": { query: "fixture=equipos", async run(page) { await context3d(page, "loseContext"); await sleep(30); await page.clock.runFor(200); await context3d(page, "restoreContext"); await sleep(300); } },
      };
      for (const [name, { query, run, density, trip, bare }] of Object.entries(scenes)) {
        const seen = [];
        for (const side of [browser, plain]) {
          let changed;
          const { context, page, errors } = await open(side, `${query}&qa-ambient=0`, { density, init: watchCanvas, watch: false, reducedMotion: trip ? "no-preference" : "reduce", before: async (p) => { changed = await rewired(p, { plain: side === plain, bare }); } });
          try {
            await run(page);
            if (trip) await page.clock.runFor(700); else { await page.clock.runFor(500); await settle(page); }
            expect(changed(), "no se pudo volver al suavizado del navegador");
            const { own, frame, canvas } = await samplesOf(page);
            expect(side === plain ? !own && canvas.samples === 2 : own && frame.samples === 2, `${name}: se comparan ${JSON.stringify({ own, frame, canvas })}`);
            seen.push(await canvasBytes(page));
            expect(!errors.length, errors.join("; "));
          } finally { await context.close(); }
        }
        const [a, b] = seen;
        let other = 0, most = 0, clear = 0;
        expect(a.length === b.length, `${name}: ${a.length} y ${b.length} bytes`);
        for (let i = 0; i < a.length; i++) { const off = Math.abs(a[i] - b[i]); if (off) other++; if (off > most) most = off; if (i % 4 === 3 && b[i] < 255) clear++; }
        expect(!!clear === !!bare, `${name}: ${clear} píxeles con transparencia`);
        expect(most <= 1, `${name}: ${other} bytes distintos, hasta ${most} de 255`);
        notes.push(`${name}: ${other} bytes distintos de ${a.length}${clear ? `, ${clear} píxeles con transparencia` : ""}`);
      }
    } finally { await plain.close(); }
    return notes.join("; ");
  },
  // The detail is not what pays for the memory nor for the rest: the same triangles and levels as before.
  async "edges.levels"(browser) {
    const notes = [];
    for (const [name, { query, count, size, triangles, mid, islands }] of Object.entries(DETAIL_WAS)) {
      const { context, page } = await open(browser, `${query}&qa-ambient=0`, { size: size.split("x").map(Number), reducedMotion: "reduce" });
      try {
        if (count) await crowd(page, count);
        const { drawn, details } = await stats(page), was = new Set(mid.split(" ").filter(Boolean));
        const other = details.filter(({ id, level }) => level !== (was.has(id) ? "mid" : "near")).map(({ id, level }) => `${id} en ${level}`);
        expect(!other.length && details.length === islands && [...was].every((id) => details.some((d) => d.id === id)), `${name}: ${details.length} islas (se esperaban ${islands}), ${other.join(", ")}`);
        expect(drawn.islands === triangles, `${name}: ${drawn.islands} triángulos (se esperaban ${triangles})`);
        notes.push(`${name}: ${islands} islas, ${triangles}`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0057, few islands: in the overview only what is out of the frame gives up detail, and the image is the same to the byte.
  async "few.view"(browser) {
    const notes = [];
    for (const [size, density] of [[[1670, 940], 1.5], [[1280, 800], 1.5], [[900, 600], 1.5], [[1920, 1080], 1]]) {
      const { pages, errors, close } = await twins(browser, "fixture=lod&qa-ambient=0", { size, density, reducedMotion: "reduce" });
      try {
        for (const page of pages) await crowd(page, 8);
        const [mine, plain] = [await seen(pages[0]), await seen(pages[1])], { wrong } = against(mine, plain);
        const low = mine.islands.filter(({ level }) => level !== "near");
        expect(!wrong.length, `${size.join("x")}: ${wrong.join("; ")}`);
        expect(mine.islands.length === 10 && low.length === 1 && low.every(({ touches }) => !touches), `${size.join("x")}: de ${mine.islands.length}, con menos detalle ${JSON.stringify(low)}`);
        expect(plain.islands.every(({ level }) => level === "near") && plain.drawn.limit === FRAME_LIMIT, `${size.join("x")}: sin el tope ya había menos detalle`);
        expect(mine.drawn.limit === FEW_LIMIT && mine.drawn.islands < plain.drawn.islands, `${size.join("x")}: ${JSON.stringify(mine.drawn)}`);
        expect(await sameImage(pages), `${size.join("x")}: la imagen no es la misma que sin el tope`);
        expect(!errors().length, errors().join("; "));
        notes.push(`${size.join("x")} ×${density}: 9 de 10, baja ${low[0].id}, ${mine.drawn.islands} de ${plain.drawn.islands}`);
      } finally { await close(); }
    }
    return `${notes.join("; ")}; la imagen, igual`;
  },
  // ADR 0057, few islands: the one looked at has all its detail and nobody in the frame has less than with the big cap, from the very frame it comes in.
  async "few.near"(browser) {
    const notes = [];
    for (const reducedMotion of ["reduce", "no-preference"]) {
      const { pages, errors, close } = await twins(browser, "fixture=lod&qa-ambient=0", { reducedMotion });
      try {
        for (const page of pages) await crowd(page, 8);
        const places = (await stats(pages[0])).details;
        let views = 0, lower = 0, returns = 0, was = new Set();
        const check = async (name, own) => {
          const [mine, plain] = [await seen(pages[0]), await seen(pages[1])], got = against(mine, plain);
          expect(!got.wrong.length, `${name}: ${got.wrong.join("; ")}`);
          if (own) expect(mine.islands.find(({ id }) => id === own).level === "near", `${name}: no tiene todo el detalle`);
          const less = new Set(mine.islands.filter(({ level }, i) => level !== plain.islands[i].level).map(({ id }) => id));
          returns += [...was].filter((id) => !less.has(id) && mine.islands.find((x) => x.id === id).touches).length;
          was = less;
          lower = Math.max(lower, got.lower);
          views++;
        };
        for (const distance of [30, 60, 100, 160, 240]) for (const [i, { id, x, z }] of places.entries()) {
          // a jump: the first frame already has to be right, not only the one at rest
          for (const page of pages) { await look(page, { target: [x, 0, z], azimuth: 40 + i * 67, elevation: 25 + distance % 50, distance }); await step(page); }
          await check(`${id} a ${distance}, primer cuadro`, id);
          for (const page of pages) await step(page, 600);
          await check(`${id} a ${distance}`, id);
          if (i % 3 === 0 && reducedMotion === "reduce") expect(await sameImage(pages), `${id} a ${distance}: la imagen no es la misma que sin el tope`);
        }
        // sideways, frame by frame: islands come into the frame while the camera moves
        const [from, to] = [places[0], places.at(-1)];
        for (let k = 0; k <= 160; k++) {
          const u = Math.abs((k % 80) / 40 - 1);
          for (const page of pages) { await look(page, { target: [from.x + (to.x - from.x) * u * 1.4, 0, from.z + (to.z - from.z) * u * 1.4], azimuth: 38 + k, elevation: 28, distance: 170 }); await step(page); }
          await check(`de costado, cuadro ${k}`);
        }
        // the double click, from the overview
        let clicks = 0;
        for (const { id } of places) {
          for (const page of pages) { await page.focus("#scene"); await page.keyboard.press("Home"); await step(page, 1200); }
          const at = await pages[0].evaluate((want) => {
            for (let y = 60; y < innerHeight - 60; y += 12) for (let x = 40; x < innerWidth - 40; x += 12) if (window.__aoScene.islandAt(x, y) === want && document.elementFromPoint(x, y)?.id === "scene") return [x, y];
            return null;
          }, id);
          if (!at) continue;
          clicks++;
          for (const page of pages) await page.mouse.dblclick(...at);
          for (let k = 0; k < 12; k++) { for (const page of pages) await step(page, 100); await check(`doble clic en ${id}, ${k + 1}00 ms`, k === 11 ? id : undefined); }
        }
        expect(clicks >= 5 && lower >= 1 && returns >= 10, `la prueba no aprieta: ${clicks} dobles clics, ${lower} con menos detalle a la vez, ${returns} vueltas al cuadro`);
        expect(!errors().length, errors().join("; "));
        notes.push(`${reducedMotion}: ${views} lecturas, ${clicks} dobles clics, ${returns} islas que volvieron completas, hasta ${lower} fuera del cuadro con menos`);
      } finally { await close(); }
    }
    return notes.join("; ");
  },
  // ADR 0057, few islands: one that has its detail back does not cut the fades of the others. Flights from each island to the overview and back, and the zoom out and in over it, frame by frame.
  async "few.fades"(browser) {
    const notes = [], refugios = big(8).map(([key, , ...rest]) => [key, "software", ...rest]);
    for (const [name, query, size, density, list] of [["8 islas", "fixture=lod", [900, 600], 1], ["8 islas", "fixture=lod", [1024, 700], 1], ["8 refugios", "fixture=mundo", [1670, 940], 1.5, refugios]]) {
      const { pages, errors, close } = await twins(browser, `${query}&qa-ambient=0`, { size, density });
      const label = `${name}, ${size.join("x")}`;
      try {
        const overview = [];
        for (const page of pages) {
          await (list ? show(page, list) : crowd(page, 8));
          const { target, azimuth, elevation, distance } = (await stats(page)).camera;
          overview.push({ target, azimuth, elevation, distance });
        }
        expect(JSON.stringify(overview[0]) === JSON.stringify(overview[1]), `${label}: las dos páginas no miran lo mismo`);
        // how far the size of a block passes from near to middle detail in this window
        const edge = size[1] * density / (2 * Math.tan(scene.FIELD_OF_VIEW * Math.PI / 360)) / 1.6, next = random(3);
        const all = overview[0], places = (await stats(pages[0])).details, back = new Map(), wrong = new Set();
        let frames = 0, together = 0, returns = 0, most = 0, low = new Set();
        const frame = async (view, where) => {
          for (const page of pages) { await look(page, view); await step(page, 16); } // one refresh, so that the two pages draw the same frames
          const [mine, plain] = [await seen(pages[0]), await seen(pages[1])];
          const now = new Set(mine.islands.filter(({ level }, i) => level !== plain.islands[i].level).map(({ id }) => id)), had = [...low].filter((id) => !now.has(id));
          frames++;
          for (const id of had) back.set(id, frames);
          returns += had.length;
          low = now;
          if (had.length && plain.islands.some(({ id, from, touches }) => from && touches && !had.includes(id))) together++;
          const recent = new Set([...back].filter(([, at]) => frames - at < 30).map(([id]) => id)); // a fade is shorter than 30 frames
          for (const what of [...fadesAgainst(mine, plain, had, recent), ...against(mine, plain).wrong.filter((text) => !text.includes("a la vista"))]) wrong.add(`${where}: ${what}`);
          // the triangles are the ones of the calls to WebGL, fades included
          for (const [canvas] of await pages[0].evaluate(() => window.__gl.frames.splice(0))) {
            most = Math.max(most, canvas);
            if (canvas > mine.drawn.limit) wrong.add(`${where}: ${canvas} triángulos con un tope de ${mine.drawn.limit}`);
          }
        };
        const flight = async (from, to, where) => {
          const turn = ((to.azimuth - from.azimuth) % 360 + 540) % 360 - 180;
          for (let k = 1; k <= 24; k++) {
            const u = 1 - (1 - k / 24) ** 3, mix = (a, b) => a + (b - a) * u;
            await frame({ target: from.target.map((v, i) => mix(v, to.target[i])), azimuth: from.azimuth + turn * u, elevation: mix(from.elevation, to.elevation), distance: mix(from.distance, to.distance) }, `${where}, cuadro ${k}`);
          }
          for (const page of pages) await step(page, 496);
          for (const [canvas] of await pages[0].evaluate(() => window.__gl.frames.splice(0))) if (canvas > FRAME_LIMIT) wrong.add(`${where}, al parar: ${canvas} triángulos`);
        };
        for (const [i, { id, x, z }] of places.entries()) {
          const distance = i % 2 ? 70 : 130, near = { target: [x, 0, z], azimuth: 38 + i * 67 + distance, elevation: 30, distance };
          await flight(near, all, `${label}, de ${id} a la vista general`);
          await flight(all, near, `${label}, a ${id}`);
          const away = { ...near, distance: 640 };
          await flight(near, away, `${label}, alejando de ${id}`);
          await flight(away, near, `${label}, acercando a ${id}`);
          // from a side, with the island out of the frame, to it, while the sizes of the others pass the edge
          const side = { ...near, target: [x + (next() - 0.5) * 900, 0, z + (next() - 0.5) * 900], elevation: 15 + next() * 45, distance: edge * (1.05 + next() * 0.3) };
          await flight(near, side, `${label}, apartándose de ${id}`);
          await flight(side, { ...side, target: near.target, distance: edge * 0.8 }, `${label}, volviendo a ${id}`);
        }
        expect(!wrong.size, `${wrong.size} cosas mal en ${frames} cuadros: ${[...wrong].slice(0, 4).join("; ")}`);
        expect(together >= 3, `${label}: la prueba no aprieta, solo ${together} vueltas mientras otra isla cambiaba (${returns} vueltas)`);
        expect(!errors().length, errors().join("; "));
        notes.push(`${label}: ${frames} cuadros, ${returns} vueltas, ${together} con otra isla a medio fundir, hasta ${most} triángulos`);
      } finally { await close(); }
    }
    return notes.join("; ");
  },
  // ADR 0057: where «few» ends. 10 islands with Main and the hubs have the small cap and 11 the one of always; crossing it, back and forth, nobody in the frame changes.
  async "few.edge"(browser) {
    const { pages, errors, close } = await twins(browser, "fixture=mundo");
    try {
      const world = (n) => TEAMS.slice(0, n).map(([key]) => [key, "software", 1]); // one team: Main, its hub and the rest
      const put = async (n) => { for (const page of pages) await show(page, world(n)); return [await seen(pages[0]), await seen(pages[1])]; };
      const limits = [], trimmed = [];
      for (const n of [8, 9, 8, 10, 7, 9, 8]) {
        const [mine, plain] = await put(n), { wrong, lower } = against(mine, plain);
        expect(!wrong.length, `con ${n + 2}: ${wrong.join("; ")}`);
        expect(mine.islands.length === n + 2, `con ${n} de un equipo hay ${mine.islands.length} islas`);
        if (n > 8) expect(mine.drawn.limit === FRAME_LIMIT && !lower && mine.drawn.islands === plain.drawn.islands, `con ${n + 2} islas no vale el tope de siempre: ${JSON.stringify(mine.drawn)}`);
        limits.push(`${n + 2}: ${mine.drawn.limit / 1000} mil`);
      }
      // close enough for some to be out: 10 trims, one more gives it all back, frame by frame
      const target = (await stats(pages[0])).details.find(({ id }) => id !== "main");
      const view = { target: [target.x, 0, target.z], azimuth: 38, elevation: 28 };
      for (const n of [8, 9, 8]) {
        for (const page of pages) { await page.evaluate((list) => window.__ao.show(list), world(n)); await look(page, { ...view, distance: 200 }); }
        for (let k = 0; k < 60; k++) {
          for (const page of pages) await step(page, 34);
          const { wrong } = against(await seen(pages[0]), await seen(pages[1]));
          expect(!wrong.length, `pasando a ${n + 2}, cuadro ${k}: ${wrong.join("; ")}`);
        }
        for (const page of pages) await settle(page);
        const mine = await seen(pages[0]), { lower } = against(mine, await seen(pages[1]));
        trimmed.push(`${n + 2} de cerca: ${lower}, tope ${mine.drawn.limit / 1000} mil`);
        expect(n > 8 ? !lower && mine.drawn.limit === FRAME_LIMIT : lower > 0, `con ${n + 2}, de cerca: ${lower} con menos detalle, ${JSON.stringify(mine.drawn)}`);
      }
      // many persons at once: what they take is counted in the same frame (ADR 0063), with the cap that holds
      let most = 0;
      for (const people of [1, 12, 30, 60, 1, 60]) {
        for (const page of pages) { await page.evaluate((list) => window.__ao.show(list), world(8).map(([key, team]) => [key, team, people])); await look(page, { ...view, distance: 200 }); }
        for (let k = 0; k < 40; k++) {
          for (const page of pages) await step(page, 34);
          const mine = await seen(pages[0]), { wrong } = against(mine, await seen(pages[1]));
          expect(!wrong.length, `con ${people} personas por isla, cuadro ${k}: ${wrong.join("; ")}`);
          if (mine.drawn.limit === FEW_LIMIT) most = Math.max(most, mine.drawn.islands + mine.drawn.scenery);
        }
      }
      // up close, where a small cap would find a lot to take: with 11 islands, and with 25 of the biggest, everything is as with the big one
      let far = 0;
      for (const list of [world(9), big(25)]) {
        for (const page of pages) await show(page, list);
        for (const { id, x, z } of (await stats(pages[0])).details) for (const distance of [40, 110]) {
          for (const page of pages) { await look(page, { target: [x, 0, z], azimuth: 38, elevation: 28, distance }); await step(page); await step(page, 600); }
          const [mine, plain] = [await seen(pages[0]), await seen(pages[1])], { wrong, lower } = against(mine, plain);
          far += mine.islands.filter(({ level, touches }) => level === "near" && !touches).length;
          expect(!wrong.length && !lower && mine.drawn.limit === FRAME_LIMIT, `con ${mine.islands.length}, sobre ${id} a ${distance}: ${lower} con menos detalle, tope ${mine.drawn.limit}; ${wrong.join("; ")}`);
        }
      }
      expect(far >= 50, `la prueba no aprieta: solo ${far} islas completas fuera del cuadro`);
      await show(pages[0], world(8));
      // still, and trembling in and out around where islands leave the frame
      let worst = 0, moved = 0;
      const [page] = pages, across = [Math.cos(38 * Math.PI / 180), -Math.sin(38 * Math.PI / 180)], places = [];
      const levels = () => page.evaluate(() => window.__aoScene.stats().details.map(({ level }) => level).join());
      const at = (distance, side) => ({ target: [view.target[0] + side * across[0], 0, view.target[2] + side * across[1]], azimuth: 38, elevation: 28, distance });
      for (const distance of [160, 220, 300]) {
        let before = "";
        for (let side = -distance; side <= distance; side += distance / 60) {
          await look(page, at(distance, side));
          await step(page);
          const now = await levels();
          if (before && now !== before) places.push([distance, side]);
          before = now;
        }
      }
      expect(places.length >= 6, `solo ${places.length} lugares donde cambia algo`);
      for (const [distance, side] of places) {
        const changes = new Map(), was = new Map();
        for (let k = -1; k < 90; k++) {
          // still, slow and from one end to the other every frame, moving over the step where it changed
          const swing = k < 20 ? 0 : k < 60 ? Math.sin(k / 3) : k % 2 ? 1 : -1;
          await look(page, at(distance, side - distance / 60 * (1 - (k + 1) / 90) + swing * 0.004 * distance));
          await step(page);
          for (const { id, level } of await page.evaluate(() => window.__aoScene.stats().details)) {
            if (k >= 0 && was.get(id) !== level) changes.set(id, (changes.get(id) ?? 0) + 1);
            was.set(id, level);
          }
        }
        for (const [id, n] of changes) expect(n <= 1, `${id} cambió ${n} veces a ${distance.toFixed(0)} bloques`);
        worst = Math.max(worst, ...changes.values(), 0);
        moved += changes.size;
      }
      expect(moved >= 3, `al temblar solo cambiaron ${moved} islas`);
      expect(!errors().length, errors().join("; "));
      return `tope con ${limits.join(", ")}; ${trimmed.join("; ")}; con personas, hasta ${most} de ${FEW_LIMIT}; al temblar en ${places.length} lugares cambiaron ${moved}, ${worst} vez como mucho`;
    } finally { await close(); }
  },
  // AC1: with the density of the notebook, no island of `equipos` is drawn with the coarsest cubes.
  async "detail.level"(browser) {
    const { context, page, errors } = await open(browser, "fixture=equipos");
    try {
      const s = await stats(page);
      expect(s.details.length === 14, `${s.details.length} islas (Main, 9 y 4 nudos)`);
      expect(s.lod.far === 0, `far = ${s.lod.far}: ${s.details.filter((d) => d.level === "far").map((d) => d.id)}`);
      expect(!errors.length, errors.join("; "));
      return `near ${s.lod.near}, mid ${s.lod.mid}, far ${s.lod.far}; el bloque más chico mide ${Math.min(...s.details.map((d) => d.pixels)).toFixed(2)} px`;
    } finally { await context.close(); }
  },
  // AC2: 25 big islands and Main, 200 persons: the whole zoom by wheel and by keyboard, jumps in the middle of a fade, trips
  // of messages, islands that arrive. The triangles are the ones of the calls to WebGL.
  async "detail.budget"(browser) {
    const { context, page, errors } = await open(browser, "fixture=mundo");
    try {
      await show(page, big(25, 8));
      let s = await stats(page);
      expect(s.recipes.filter((r) => r.recipeId === "refugio").length === 25, "no son 25 refugios");
      let most = 0, frames = 0, fades = 0, all = 0, asked = 0;
      const where = {};
      const read = async (stage) => {
        const got = await page.evaluate(() => { const list = window.__gl.frames.splice(0), t = window.__aoScene.stats(); return { list, drawn: t.drawn, tris: t.tris, fading: t.details.filter((d) => d.from).length }; });
        for (const [canvas] of got.list) { most = Math.max(most, canvas); where[stage] = Math.max(where[stage] ?? 0, canvas); }
        frames += got.list.length;
        if (got.fading) fades++;
        const last = got.list.at(-1);
        if (last) {
          all = Math.max(all, last[0] + last[1]);
          asked = Math.max(asked, got.drawn.islands + got.drawn.scenery);
          expect(last[0] <= got.drawn.islands + got.drawn.scenery, `${stage}: WebGL dibujó ${last[0]} y la escena cuenta ${got.drawn.islands} + ${got.drawn.scenery}`);
        }
        expect(most <= FRAME_LIMIT, `${stage}: ${most} triángulos en un cuadro`);
      };
      await read("vista general");
      await page.evaluate(() => document.querySelector("#scene").setAttribute("tabindex", "0"));
      await page.focus("#scene");
      for (const key of [..."-".repeat(22), ..."+".repeat(40), ..."-".repeat(40)]) { await page.keyboard.press(key); await step(page, 50); await read("teclado"); }
      await page.mouse.move(835, 470);
      for (const turn of [...Array(40).fill(-240), ...Array(40).fill(240)]) { await page.mouse.wheel(0, turn); await step(page, 34); await read("rueda"); }
      await settle(page);
      const next = random(57), ids = s.recipes.map((r) => r.agentId);
      for (let i = 0; i < 260; i++) {
        const at = s.recipes[Math.floor(next() * s.recipes.length)];
        await look(page, { target: [at.x, 0, at.z], azimuth: next() * 360, elevation: 10 + next() * 69, distance: 20 * 120 ** next() });
        if (i % 9 === 0) await page.evaluate(([from, to]) => window.__aoScene.relay({ fromAgentId: from, toAgentId: to, kind: "spawn", atMs: 0 }), [ids[0], ids[1 + i % (ids.length - 1)]]).catch(() => {});
        for (let k = 0; k < 1 + i % 4; k++) await step(page, 17 + 40 * (i % 3));
        await read("saltos");
      }
      // from far above everything is in the frame, and from there the target passes from island to island
      for (let i = 0; i < 60; i++) {
        const at = s.recipes[i % s.recipes.length];
        await look(page, { target: [at.x * 0.5, 0, at.z * 0.5], azimuth: i * 13, elevation: 79, distance: 700 + 25 * (i % 8) });
        await step(page, 34);
        await read("todas a la vista");
      }
      await page.evaluate((list) => window.__ao.show(list), big(28, 8));
      for (let i = 0; i < 60; i++) { await step(page, 34); await read("llegan tres"); }
      expect((await stats(page)).events.total.messenger >= 10, "los mensajes no salieron");
      expect(fades >= 20, `solo ${fades} lecturas con una mezcla en curso`);
      expect(most >= FRAME_LIMIT * 0.8, `la prueba no aprieta: máximo ${most}`);
      expect(!errors.length, errors.join("; "));
      return `máximo ${Math.round(most)} de ${FRAME_LIMIT} en ${frames} cuadros (${fades} lecturas en plena mezcla); ${Object.entries(where).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ")}; con el pase de sombra ${Math.round(all)}; la escena contó hasta ${asked}`;
    } finally { await context.close(); }
  },
  // ADR 0063: a world that arrives whole, with its persons. The detail of a frame was decided with the persons of the frame before,
  // and there were none: that one frame went over the cap (1,057,515 with 25 islands of 30). Every frame of the arrival counts,
  // and the detail goes to its place once: no island takes a level it had left.
  async "detail.arrive"(browser) {
    const notes = [];
    for (const [islands, people, mark, reducedMotion] of [[25, 30, "error"], [25, 30, "work"], [25, 20, "error"], [40, 8, "error"], [25, 30, "error", "reduce"]]) {
      const name = `${islands} islas de ${people} (${mark}${reducedMotion ? ", movimiento reducido" : ""})`;
      const { context, page, errors } = await open(browser, "fixture=mundo", { reducedMotion });
      try {
        await page.evaluate((list) => { window.__gl.frames.length = 0; window.__ao.show(list); }, big(islands, people, mark));
        const levels = new Map();
        for (let i = 0; i < 90; i++) {
          await step(page, 34);
          for (const { id, level } of (await stats(page)).details) {
            const had = levels.get(id) ?? levels.set(id, []).get(id);
            if (had.at(-1) !== level) had.push(level);
          }
        }
        await settle(page);
        const frames = await page.evaluate(() => window.__gl.frames.map(([canvas]) => canvas)), s = await stats(page), most = Math.max(...frames);
        expect(s.recipes.filter((r) => r.recipeId === "refugio").length === islands, `${name}: no llegaron todas`);
        expect(most >= FRAME_LIMIT * 0.8, `${name}: la prueba no aprieta, máximo ${most}`);
        expect(most <= FRAME_LIMIT, `${name}: ${most} triángulos en el cuadro ${frames.indexOf(most)} de ${frames.length}`);
        for (const [id, had] of levels) expect(new Set(had).size === had.length, `${name}: ${id} volvió a un detalle que había dejado (${had.join(", ")})`);
        expect(!errors.length, errors.join("; "));
        notes.push(`${name} ${Math.round(most)} en ${frames.length} cuadros`);
      } finally { await context.close(); }
    }
    return `máximo de ${FRAME_LIMIT}: ${notes.join("; ")}`;
  },
  // The bigger world zooms out farther than before. All the way out, from any side, the camera has to come to rest: the
  // rounding of that distance kept it «moving», at 60 frames per second, for as long as the window was open.
  async "detail.rest"(browser) {
    const { context, page } = await open(browser, "fixture=viaje&session=1", { density: 1 });
    try {
      await page.evaluate(() => document.querySelector("#scene").setAttribute("tabindex", "0"));
      await page.focus("#scene");
      await page.mouse.move(835, 470);
      let most = 0, far = 0;
      for (let k = 0; k < 24; k++) {
        // ADR 0058: Shift turns, for as long as the key is held; these are the 10 degrees that a press used to turn
        await page.keyboard.down("Shift");
        for (const [key, ms] of [["ArrowLeft", 112], [k % 2 ? "ArrowUp" : "ArrowDown", 224]]) {
          await page.keyboard.down(key);
          await page.clock.runFor(ms);
          await page.keyboard.up(key);
        }
        await page.keyboard.up("Shift");
        for (let i = 0; i < 12; i++) { await page.keyboard.press("-"); await step(page); }
        await page.mouse.wheel(0, 240);
        await page.clock.runFor(4000);
        const before = await stats(page);
        await page.clock.runFor(1000);
        const after = await stats(page);
        most = Math.max(most, after.frames - before.frames);
        far = Math.max(far, after.camera.distance);
        expect(!after.camera.coasting && after.frames - before.frames <= 14, `lado ${k}, a ${after.camera.distance}: ${after.frames - before.frames} cuadros en 1 s, en movimiento: ${after.camera.coasting}`);
      }
      return `24 lados a ${far.toFixed(1)} bloques: hasta ${most} cuadros por segundo en reposo`;
    } finally { await context.close(); }
  },
  // With nothing else drawing (reduced motion), the detail is decided with the persons and bridges in the scene, whenever
  // each design arrived: the same session always opens the same, and the reserve of 60,000 is not used up.
  async "detail.open"(browser) {
    const seen = new Set();
    let most = 0;
    for (let k = 0; k < 6; k++) {
      const { context, page, errors } = await open(browser, "fixture=viaje&session=3", { reducedMotion: "reduce" });
      try {
        const { drawn, details } = await stats(page);
        most = Math.max(most, drawn.islands + drawn.scenery);
        expect(most + 60_000 <= FRAME_LIMIT, `al abrir, ${most} triángulos: usa la reserva`);
        seen.add(details.map(({ id, level }) => `${id} ${level}`).sort().join());
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    expect(seen.size === 1, `abrir la misma sesión dio ${seen.size} detalles distintos`);
    return `6 veces la misma sesión de 25, el mismo detalle; ${most} triángulos`;
  },
  // AC3: the zoom trembles ±2 % for 200 frames around every place where some island changes its level.
  async "detail.flicker"(browser) {
    const notes = [];
    /** 200 frames around `distance`: how many times each island changed its level. */
    const tremble = async (page, view, distance) => {
      const changes = new Map(), was = new Map();
      for (let k = -1; k < 200; k++) {
        // slow, then from one end to the other every frame, then every six: the fades end, or never do
        const swing = k < 0 ? 0 : k < 70 ? Math.sin(k / 5) : k < 130 ? (k % 2 ? 1 : -1) : (Math.floor(k / 14) % 2 ? 1 : -1);
        await look(page, { ...view, distance: distance * (1 + 0.02 * swing) });
        await step(page);
        for (const { id, level } of await page.evaluate(() => window.__aoScene.stats().details)) {
          if (k >= 0 && was.get(id) !== level) changes.set(id, (changes.get(id) ?? 0) + 1);
          was.set(id, level);
        }
      }
      return changes;
    };
    // by size: a small window, where the size of a block passes both thresholds and the 15 % of margin of each
    {
      const { context, page } = await open(browser, "fixture=mundo", { size: [640, 400], density: 1 });
      try {
        await show(page, TEAMS);
        const s = await stats(page), focal = 400 / (2 * Math.tan(scene.FIELD_OF_VIEW * Math.PI / 360));
        let worst = 0, moved = 0;
        for (const id of ["main", "role:general-purpose", "role:software-debugger"]) {
          const at = islandOf(s, id);
          for (const pixels of [1.6, 1.6 * 0.85, 0.8, 0.8 * 0.85]) {
            const changes = await tremble(page, { target: [at.x, 0, at.z], azimuth: 38, elevation: 28 }, focal / pixels);
            for (const [other, n] of changes) expect(n <= 1, `${other} cambió ${n} veces con ${id} a ${pixels.toFixed(2)} px por bloque`);
            worst = Math.max(worst, ...changes.values(), 0);
            moved += changes.size;
          }
        }
        expect(moved > 0, "ninguna isla cambió: la prueba no pasó por un umbral");
        notes.push(`por tamaño, 12 umbrales: ${moved} islas cambiaron, ${worst} vez como mucho`);
      } finally { await context.close(); }
    }
    // by the cap: 25 big islands that want more than there is
    {
      const { context, page } = await open(browser, "fixture=mundo");
      try {
        await show(page, big(25));
        const s = await stats(page);
        let worst = 0, moved = 0, places = 0;
        for (const at of [islandOf(s, "main"), islandOf(s, "role:oficio-7")]) {
          const view = { target: [at.x, 0, at.z], azimuth: 38, elevation: 28 }, found = [];
          let was = "";
          for (let distance = 60; distance < 2400; distance *= 1.03) {
            await look(page, { ...view, distance });
            await step(page);
            const now = await page.evaluate(() => window.__aoScene.stats().details.map((d) => d.level).join());
            if (was && now !== was) found.push(distance);
            was = now;
          }
          expect(found.length >= 3, `${at.agentId}: solo ${found.length} cambios de nivel en todo el zoom`);
          for (const distance of spread(found, 7)) {
            const changes = await tremble(page, view, distance);
            for (const [other, n] of changes) expect(n <= 1, `${other} cambió ${n} veces a ${distance.toFixed(0)} bloques de ${at.agentId}`);
            worst = Math.max(worst, ...changes.values(), 0);
            moved += changes.size;
            places++;
          }
        }
        notes.push(`por el tope, ${places} distancias: ${moved} islas cambiaron, ${worst} vez como mucho`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0061: the card has the designs in use and the page has the vertices of nobody. What reads an island after that (a click,
  // the persons, the shadow of the one up close, the ground at every detail) does not miss them. A design that comes and goes
  // is not freed and loaded each time; one that nobody uses for a minute leaves the card.
  async "design.use"(browser) {
    let served;
    const { context, page, errors } = await open(browser, "fixture=mundo", { init: watchBuffers, before: async (one) => { served = await serveChanged(one); } });
    try {
      served();
      // the persons have their own buffers, that grow: the world with the most of them goes first
      const some = [["software-architect", "software", 3], ["Explore", "general", 1, "done"], ["general-purpose", "general", 2]];
      await show(page, some);
      await exactly(page, (await stats(page)).staging.designs, "al llegar");
      await letGo(page);
      let s = await stats(page);
      const used = (now) => [...new Set(now.recipes.map((r) => r.recipeId))].sort().join();
      expect([...s.staging.designs].sort().join() === used(s), `en la placa: ${s.staging.designs}; en uso: ${used(s)}`);
      const some3 = (await buffers(page)).live, designs = s.staging.cardBytes;
      expect(some3 >= designs && some3 < designs + 6 * 2 ** 20, `WebGL tiene ${some3} bytes y la escena cuenta ${designs}`);
      // everything that reads an island, near, mid and far
      for (const distance of [70, 420, 900]) {
        const at = islandOf(s, "role:general-purpose");
        await look(page, { target: [at.x, 0, at.z], azimuth: 38, elevation: 30, distance });
        await settle(page);
        const now = await stats(page);
        expect(now.agents.filter((a) => a.id === "role:general-purpose").length === 2, `a ${distance}: ${now.agents.length} personas`);
      }
      const at = islandOf(s, "role:general-purpose");
      await look(page, { target: [at.x, 6, at.z], azimuth: 38, elevation: 30, distance: 120 });
      await settle(page);
      await page.mouse.click(835, 470);
      await settle(page);
      expect((await page.evaluate(() => window.__ao.picks)).at(-1) === "role:general-purpose", "el clic no encontró la isla");
      expect((await stats(page)).shadow.id === "role:general-purpose", "la isla de cerca no da sombra");
      // it comes and goes every second for a minute and a half: nobody loads anything
      const before = await stats(page);
      for (let i = 0; i < 45; i++) {
        await page.evaluate((list) => window.__ao.show(list), i % 2 ? some : some.slice(0, 2));
        await page.clock.runFor(2000);
      }
      s = await stats(page);
      expect(s.meshing.asked === before.meshing.asked && s.staging.uploadedBytes === before.staging.uploadedBytes, `con una isla que va y viene se cargó ${s.meshing.asked - before.meshing.asked} veces`);
      // nobody uses it for a minute: it leaves the card, and only it
      await show(page, some.slice(0, 2));
      const still = (await buffers(page)).live;
      await page.clock.runFor(62_000);
      s = await stats(page);
      const less = (await buffers(page)).live;
      expect(!s.staging.designs.includes("refugio") && [...s.staging.designs].sort().join() === used(s), `en la placa: ${s.staging.designs}`);
      const refugio = (await meshBytes()).of.get("refugio"), stays = await onCard(page, refugio);
      expect(still - less === sumOf(refugio), `la placa soltó ${still - less} bytes y las mallas de refugio son ${sumOf(refugio)}; quedan ${stays.map(({ name }) => name).join(", ") || "todas afuera"}`);
      await exactly(page, s.staging.designs, "sin refugio");
      const after = await buffers(page);
      expect(!after.short && !after.errors.length && !errors.length, `${after.short} dibujos cortos, WebGL ${after.errors}, ${errors.join("; ")}`);
      return `con 5 diseños: ${MB(some3)} en la placa y 0 bytes de vértices en la página; 45 idas y vueltas sin cargar nada; sin refugio, ${MB(less)}`;
    } finally { await context.close(); }
  },
  // ADR 0061: an island of a design that is not loaded. Frame by frame: it is not in the scene until all of it is on the card,
  // its first frame is already the final one, and no frame sends more than its share.
  async "design.arrive"(browser) {
    const notes = [];
    for (const fault of ["", "error", "garbage", "hang"]) {
      const { context, page, errors } = await open(browser, `fixture=mundo&labels=0${fault && `&qa-remesh=${fault}`}`, { init: watchBuffers, reducedMotion: "reduce" });
      try {
        const some = [["software-architect", "software"], ["Explore", "general"]], id = "role:general-purpose";
        await show(page, some);
        await letGo(page);
        await show(page, [...some, ["general-purpose", "general"]]);
        const at = islandOf(await stats(page), id);
        await show(page, some);
        await page.clock.runFor(62_000);
        await look(page, { target: [at.x, 0, at.z], azimuth: 38, elevation: 30, distance: 170 });
        await settle(page);
        const asked = (await stats(page)).meshing, empty = await page.screenshot();
        expect(!(await stats(page)).staging.designs.includes("refugio"), "refugio sigue en la placa: la prueba no prueba nada");
        await page.evaluate((list) => window.__ao.show(list), [...some, ["general-purpose", "general"]]);
        await sentFrom(page);
        let hidden = 0, first = null;
        for (let i = 0; i < 4000 && !first; i++) {
          await step(page);
          const { staging } = await stats(page);
          expect(staging.last.bytes <= 4 * 2 ** 20 || staging.last.tasks === 1, `un cuadro subió ${staging.last.bytes} bytes en ${staging.last.tasks} tareas`);
          if (staging.hidden.includes(id)) { hidden++; await sleep(2); } else first = await page.screenshot();
        }
        expect(first, "la isla no apareció");
        const [bytes, sent] = await mostSent(page);
        expect(bytes > 0 && bytes <= 4 * 2 ** 20, `un cuadro mandó a la placa ${bytes} bytes en ${sent} buffers`);
        expect(hidden > 0, "no esperó por su malla: la prueba no prueba nada");
        await settle(page);
        await page.clock.runFor(2000);
        const last = await page.screenshot(), changed = await differ(page, first, last), added = await differ(page, empty, last);
        expect(added.pixels > 50_000, `la isla ocupa ${added.pixels} píxeles: la cámara no la mira`);
        expect(changed.pixels < added.pixels * 0.002, `su primer cuadro no es el final: ${changed.pixels} píxeles distintos de ${added.pixels}`);
        const now = (await stats(page)).meshing, seen = await buffers(page);
        expect(now.asked === asked.asked + 1 && (fault ? now.main > asked.main : now.worker === asked.worker + 1), `quién la preparó: ${JSON.stringify(now)}`);
        expect(now.heldBytes === 0, `quedaron ${now.heldBytes} bytes de vértices en la página`);
        expect(!seen.short && !seen.errors.length && !errors.length, `${seen.short} dibujos cortos, WebGL ${seen.errors}, ${errors.join("; ")}`);
        // and with the same worker, or without it, everything comes back after losing the context
        await context3d(page, "loseContext");
        await page.clock.runFor(200);
        await context3d(page, "restoreContext");
        await sleep(100);
        await settle(page);
        await page.clock.runFor(2000);
        const again = await differ(page, last, await page.screenshot());
        expect(again.pixels < added.pixels * 0.002, `tras perder el contexto: ${again.pixels} píxeles distintos`);
        notes.push(`${fault || "con el worker"}: oculta ${hidden} cuadros, después entera (${changed.pixels} de ${added.pixels} píxeles distintos del final)`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0061: an island whose mesh takes long, or never comes, is no reason to draw: the scene rests as if it was not there. The
  // worker does not answer for 15 s, or it fails and the main thread cannot do it either.
  async "design.wait"(browser) {
    const notes = [];
    for (const reducedMotion of ["reduce", "no-preference"]) for (const fault of ["hang", "error"]) {
      const { context, page, errors } = await open(browser, `fixture=mundo&labels=0&qa-remesh=${fault}`, { density: 1, reducedMotion });
      try {
        const name = `${fault === "hang" ? "el worker no contesta" : "fallan el worker y el hilo principal"}, ${reducedMotion === "reduce" ? "movimiento reducido" : "con movimiento"}`;
        const some = [["software-architect", "software"], ["Explore", "general"]], id = "role:general-purpose";
        await show(page, some);
        await letGo(page);
        const grids = /baked-island\.ts/;
        if (fault === "error") await context.route(grids, (route) => route.abort());
        /** Frames in 10 s, after the ones the change itself asks for. */
        const frames = async () => { const from = (await stats(page)).frames; await page.clock.runFor(10_000); return (await stats(page)).frames - from; };
        const rest = await frames();
        await page.evaluate((list) => window.__ao.show(list), [...some, ["general-purpose", "general"]]);
        for (let i = 0; i < 20; i++) { await page.clock.runFor(100); await sleep(10); }
        const waiting = await frames(), s = await stats(page);
        expect(s.staging.hidden.includes(id) && s.meshing.waiting === 1, `${name}: la isla no espera su malla, la prueba no prueba nada: ${JSON.stringify(s.meshing)}`);
        expect(!s.settled, `${name}: la escena dice que terminó y falta una isla`);
        expect(waiting <= rest + 5, `${name}: ${waiting} cuadros en 10 s mientras falta una malla, y ${rest} sin esa isla`);
        // whoever delivers it asks for the frame: the island comes without anybody touching anything
        if (fault === "error") await context.unroute(grids);
        for (let i = 0; i < 60 && (await stats(page)).staging.hidden.length; i++) { await page.clock.runFor(250); await sleep(20); }
        expect(!(await stats(page)).staging.hidden.length, `${name}: la isla no apareció`);
        expect(!errors.length, errors.join("; "));
        notes.push(`${name}: ${waiting} cuadros en 10 s (${rest} sin esa isla), y después aparece`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0031 and 0061: whoever opened the app without the worker does not wait 15 s for it again with each design.
  async "design.noworker"(browser) {
    const { context, page, errors } = await open(browser, "fixture=mundo&labels=0&qa-worker=hang&qa-remesh=hang", { density: 1, reducedMotion: "reduce", boot: 15_100 });
    try {
      const some = [["software-architect", "software"], ["Explore", "general"]], all = [...some, ["general-purpose", "general"]], times = [];
      expect((await stats(page)).boot.source === "main", "el arranque no cayó al hilo principal: la prueba no prueba nada");
      await show(page, some);
      await letGo(page);
      for (let turn = 0; turn < 2; turn++) { // also the second time
        const before = (await stats(page)).meshing;
        await page.evaluate((list) => window.__ao.show(list), all);
        let ms = 0;
        for (; ms < 16_000 && (await stats(page)).staging.hidden.length; ms += 50) { await page.clock.runFor(50); await sleep(20); }
        const now = (await stats(page)).meshing;
        expect(now.main === before.main + 1 && now.worker === before.worker, `quién la preparó: ${JSON.stringify(now)}`);
        expect(ms < 3000, `vuelta ${turn + 1}: la isla tardó ${ms} ms en aparecer`);
        times.push(ms);
        await show(page, some);
        await page.clock.runFor(62_000);
        expect(!(await stats(page)).staging.designs.includes("refugio"), "refugio sigue en la placa");
      }
      expect(!errors.length, errors.join("; "));
      return `arranque sin worker: un diseño nuevo aparece en ${times.join(" y ")} ms`;
    } finally { await context.close(); }
  },
  // ADR 0061: the card loses everything. The islands come back as they were, also when their state changes, one leaves, one
  // comes back or one of a new design arrives in the middle, and when it is lost again before they are back.
  async "design.context"(browser) {
    const { context, page, errors } = await open(browser, "fixture=mundo&labels=0", { init: watchBuffers, reducedMotion: "reduce" });
    try {
      const all = (arch, exp, ref, more = []) => [["software-architect", "software", 2, arch], ["Explore", "general", 1, exp], ["general-purpose", "general", 3, ref], ...more];
      const put = (list) => page.evaluate((agents) => window.__ao.show(agents), list);
      await show(page, all("work", "wait", "work", [["product-spec", "product"]]));
      await letGo(page);
      const s = await stats(page), middle = islandOf(s, "role:Explore");
      const shot = async () => {
        await look(page, { target: [middle.x * 0.5, 0, middle.z * 0.5], azimuth: 38, elevation: 34, distance: 420 });
        await settle(page);
        await page.clock.runFor(3000);
        await settle(page);
        return page.screenshot();
      };
      const lose = async () => { await context3d(page, "loseContext"); await sleep(30); await page.clock.runFor(200); };
      const back = async () => { await context3d(page, "restoreContext"); for (let i = 0; i < 50 && await page.evaluate(() => document.querySelector("#scene").getContext("webgl2").isContextLost()); i++) await sleep(20); };
      const base = all("work", "wait", "work"), other = all("done", "error", "wait"), fresh = [["content-writer", "content"]];
      /** Each one ends in `end`; what happens in between is what tries to break it. */
      const attacks = {
        "se pierde y vuelve": { end: base, async run() { await lose(); await back(); } },
        "cambian los estados con el contexto perdido": { end: other, async run() { await lose(); await put(other); await page.clock.runFor(500); await back(); } },
        "cambian los estados mientras vuelven": { end: other, async run() { await lose(); await back(); await step(page); await put(other); } },
        "una isla sale antes y vuelve con el contexto perdido": { end: base, async run() { await show(page, base.slice(0, 2)); await lose(); await put(base); await page.clock.runFor(500); await back(); } },
        "una isla sale antes y vuelve justo después": { end: base, async run() { await show(page, base.slice(0, 2)); await lose(); await back(); await put(base); } },
        "una isla sale con el contexto perdido y vuelve": { end: base, async run() { await lose(); await put(base.slice(0, 2)); await page.clock.runFor(500); await back(); await step(page, 100); await put(base); } },
        "su diseño ya no estaba cargado": { end: base, async run() { await show(page, base.slice(0, 2)); await page.clock.runFor(62_000); expect(!(await stats(page)).staging.designs.includes("refugio"), "refugio sigue cargado"); await put(base); await step(page); await lose(); await back(); } },
        "llega un diseño nuevo con el contexto perdido": { end: [...base, ...fresh], async run() { await lose(); await put([...base, ...fresh]); await page.clock.runFor(500); await back(); } },
        "se pierde otra vez antes de que vuelvan": { end: base, async run() { await lose(); await back(); await step(page, 60); await lose(); await back(); await step(page); await lose(); await back(); } },
      };
      const notes = [];
      for (const [name, { end, run }] of Object.entries(attacks)) {
        await show(page, end);
        const wanted = await shot(), before = (await stats(page));
        await show(page, base);
        await shot();
        await sentFrom(page);
        await run();
        const now = await shot(), after = await stats(page), { pixels, most, total } = await differ(page, wanted, now);
        const [bytes, sent] = await mostSent(page);
        expect(bytes > 0 && bytes <= 4 * 2 ** 20, `${name}: un cuadro mandó a la placa ${bytes} bytes en ${sent} buffers`);
        expect(!after.staging.hidden.length, `${name}: no volvieron ${after.staging.hidden}`);
        const state = (x) => JSON.stringify([x.details.map((d) => [d.id, d.level]).sort(), x.cuts.map((c) => [c.id, c.mark, c.tint, c.dormant]).sort(), x.agents.map((a) => [a.person, a.state]).sort()]);
        expect(state(after) === state(before), `${name}: ${state(after)} en vez de ${state(before)}`);
        expect(pixels < total * 0.0005, `${name}: ${pixels} píxeles distintos, hasta ${most} de 255`);
        await letGo(page);
        const { short, errors: wrong } = await buffers(page);
        expect(!short && !wrong.length && !errors.length, `${name}: ${short} dibujos cortos, WebGL ${wrong}, ${errors.join("; ")}`);
        notes.push(`${name}: ${pixels}`);
      }
      // and it still can be clicked and drawn with its shadow
      const at = islandOf(await stats(page), "role:general-purpose");
      await look(page, { target: [at.x, 6, at.z], azimuth: 38, elevation: 30, distance: 120 });
      await settle(page);
      await page.mouse.click(835, 470);
      await settle(page);
      expect((await page.evaluate(() => window.__ao.picks)).at(-1) === "role:general-purpose", "después de todo, el clic no encontró la isla");
      return `píxeles distintos de ${1670 * 940 * 2.25}: ${notes.join("; ")}`;
    } finally { await context.close(); }
  },
  // ADR 0061: the page gives back the bytes of the vertices at once, without the garbage collector. An engine that cannot do it
  // shows the same: a design that was let go comes back, also when the context is lost with a part of it on the card.
  async "design.free"(browser) {
    const notes = [], { of, index } = await meshBytes(), refugio = of.get("refugio");
    for (const instant of [true, false]) {
      let served;
      const { context, page, errors } = await open(browser, "fixture=mundo&labels=0", { watch: false, reducedMotion: "reduce", init: instant ? () => {
        const { transfer } = ArrayBuffer.prototype;
        window.__freed = 0;
        ArrayBuffer.prototype.transfer = function (...args) { window.__freed += this.byteLength; return transfer.apply(this, args); };
      } : () => { delete ArrayBuffer.prototype.transfer; }, before: async (one) => { await one.addInitScript(watchBuffers); served = await serveChanged(one, SLOW); } });
      try {
        const where = instant ? "con transfer" : "sin transfer", id = "role:general-purpose";
        const some = [["software-architect", "software"], ["Explore", "general"]], all = [...some, ["general-purpose", "general"]];
        const freed = () => page.evaluate(() => (ArrayBuffer.prototype.transfer ? window.__freed : -1));
        served();
        // before another island comes: one whose vertices went already is meshed, and let go, again
        await letGo(page);
        const boot = await freed(), whole = sumOf([...of.values()].flat()) + index;
        expect(boot === (instant ? whole : -1), `${where}: la página soltó ${boot} bytes; las mallas de los ${of.size} diseños y el índice son ${whole}`);
        await show(page, all);
        const at = islandOf(await stats(page), id);
        await look(page, { target: [at.x, 0, at.z], azimuth: 38, elevation: 30, distance: 170 });
        const shot = async () => { await settle(page); await page.clock.runFor(3000); await settle(page); return page.screenshot(); };
        const wanted = await shot();
        const leave = async () => {
          await show(page, some);
          await page.clock.runFor(62_000);
          expect(!(await stats(page)).staging.designs.includes("refugio"), `${where}: refugio sigue en la placa`);
          await page.evaluate((list) => window.__ao.show(list), all);
        };
        await leave();
        const back = await differ(page, wanted, await shot());
        await leave();
        const before = (await stats(page)).staging.uploadedBytes;
        expect(!(await onCard(page, refugio)).length, `${where}: refugio ya estaba en la placa: la prueba no prueba nada`);
        // the first frame that has something of it on the card has to have only a part: with all of it, nothing was half loaded
        let part = [];
        for (let i = 0; i < 4000 && !part.length; i++) {
          await step(page);
          part = await onCard(page, refugio);
          if (!part.length) await sleep(2);
        }
        expect(part.length > 0 && part.length < refugio.length, `${where}: refugio no se vio a medias: ${part.length} de sus ${refugio.length} mallas en la placa`);
        const { staging } = await stats(page);
        expect(staging.uploadedBytes - before === sumOf(part) && staging.pending > 0, `${where}: con ${sumOf(part)} bytes de refugio en la placa, la escena cuenta ${staging.uploadedBytes - before} y ${staging.pending} pendientes`);
        await context3d(page, "loseContext");
        await page.clock.runFor(200);
        await context3d(page, "restoreContext");
        await sleep(100);
        const lost = await differ(page, wanted, await shot());
        for (const [what, { pixels, total }] of [["la isla que vuelve", back], ["el contexto perdido a mitad de la carga", lost]])
          expect(pixels < total * 0.0005, `${where}, ${what}: ${pixels} píxeles distintos`);
        const now = await stats(page);
        expect(now.meshing.heldBytes === 0 && !now.staging.hidden.length && !errors.length, `${where}: quedan ${now.meshing.heldBytes} bytes, sin volver ${now.staging.hidden}, ${errors.join("; ")}`);
        notes.push(`${where}: ${instant ? `${boot} bytes devueltos al abrir, ` : ""}perdido con ${part.length} de ${refugio.length} mallas, ${back.pixels} y ${lost.pixels} píxeles distintos`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // AC4: the same pixels of the same island, up close and not: only the point the camera turns around moves, along its line
  // of sight. The faces in the sun and in the shade are the ones of the baked grid. Also in every frame of the change.
  async "detail.sun"(browser) {
    const notes = [];
    for (const [id, theme] of [["role:general-purpose", "dia"], ["role:general-purpose", "atardecer"], ["role:software-debugger", "dia"], ["main", "dia"]]) {
      const { context, page } = await open(browser, "fixture=mundo&labels=0");
      try {
        await page.evaluate((t) => { window.__aoScene.setMotion({ world: false, agents: false }); window.__aoScene.setMotionOverride({ lift: 0 }); window.__aoScene.setAtmosphere(t); }, theme);
        await show(page, TEAMS);
        let s = await stats(page);
        const at = islandOf(s, id), size = [1670, 940];
        // from the first side where some point of the line of sight, farther than the island, has another one as the nearest
        let near = null, away = null;
        for (const azimuth of [20, 50, 80, -10, -40, 110]) {
          const view = { azimuth, elevation: 40 };
          near = { target: [at.x, 4, at.z], ...view, distance: id === "main" ? 260 : 150 };
          await look(page, near);
          await settle(page);
          s = await stats(page);
          expect(s.shadow.id === id, `la isla en foco es ${s.shadow.id}`);
          const eye = s.camera.position, line = s.camera.target.map((v, k) => v - eye[k]), length = Math.hypot(...line);
          for (let far = length; far < 3000 && !away; far += 5) {
            const p = eye.map((v, k) => v + line[k] / length * far);
            const order = s.recipes.map((r) => [Math.hypot(r.x - p[0], p[1], r.z - p[2]), r.agentId]).sort((a, b) => a[0] - b[0]);
            if (order[0][1] !== id && order[1][0] - order[0][0] > 2) away = { target: p, ...view, distance: far };
          }
          if (away) break;
        }
        expect(away, "ningún punto de la mirada deja otra isla más cerca");
        const every = facesInSight(s, size, at), faces = every.filter((f) => f.normal[0] * -55 + f.normal[1] * 91 + f.normal[2] * 73 > 0 && f.contact.every((c) => c === 3)
          && !["leaves", "blossom", "cherry", "hedge", "flowers", "wheat", "lantern", "window"].includes(f.kind));
        const sun = spread(faces.filter((f) => f.dark.every((d) => d === 0)), 500), shade = spread(faces.filter((f) => f.dark.every((d) => d === 4)), 500);
        expect(sun.length >= 60 && shade.length >= 40, `${sun.length} caras al sol y ${shade.length} a la sombra`);
        const any = spread(every, 1500); // and all of them alike, with their edges, corners and leaves
        const take = async () => page.evaluate(() => window.__gl.light.splice(0));
        await page.evaluate((points) => { window.__gl.points = points; }, [...sun, ...shade, ...any].map((f) => f.at));
        const split = (light) => [mean(light.slice(0, sun.length)), mean(light.slice(sun.length, sun.length + shade.length)), mean(light.slice(sun.length + shade.length))];
        const settled = async (v) => { await look(page, v); await settle(page); await page.evaluate(() => window.__aoScene.redraw()); await step(page); return split((await take()).at(-1)); };
        const inFocus = await settled(near), level = (await stats(page)).details.find((d) => d.id === id).level;
        const outFocus = await settled(away), after = await stats(page);
        expect(after.shadow.id !== id, `sigue en foco ${id}`);
        expect(after.details.find((d) => d.id === id).level === level, "cambió de nivel: no se compara lo mismo");
        if (process.env.DETAIL_DEBUG) {
          const light = {};
          for (const [name, v] of [["en foco", near], ["fuera", away]]) { await look(page, v); await settle(page); await page.evaluate(() => window.__aoScene.redraw()); await step(page); light[name] = (await take()).at(-1).slice(sun.length + shade.length); }
          const by = new Map();
          any.forEach((f, i) => { const k = `${f.kind} ${f.normal} ${f.dark.join("")}`, g = by.get(k) ?? by.set(k, [0, 0, 0]).get(k); g[0]++; g[1] += light["en foco"][i]; g[2] += light["fuera"][i]; });
          console.log(id, theme, [...by].sort((a, b) => Math.abs(b[1][1] - b[1][2]) - Math.abs(a[1][1] - a[1][2])).slice(0, 14).map(([k, g]) => `${k}: ${g[0]} caras ${(g[1] / g[0]).toFixed(3)} → ${(g[2] / g[0]).toFixed(3)}`).join("\n"));
        }
        const gap = (a, b) => Math.abs(a / b - 1) * 100, off = [gap(outFocus[0], inFocus[0]), gap(outFocus[1], inFocus[1]), gap(outFocus[2], inFocus[2])];
        expect(shade.length && inFocus[1] < inFocus[0] * 0.75, `la sombra no se nota en foco: ${inFocus}`);
        // the frames in between, both ways: none darker nor lighter than both ends by more than the margin
        let jump = 0, frames = 0;
        for (const [to, from, end] of [[near, outFocus, inFocus], [away, inFocus, outFocus], [near, outFocus, inFocus]]) {
          await look(page, to);
          for (let k = 0; k < 20; k++) await step(page);
          for (const light of await take()) {
            frames++;
            split(light).forEach((v, k) => { jump = Math.max(jump, (v / Math.max(from[k], end[k]) - 1) * 100, (1 - v / Math.min(from[k], end[k])) * 100); });
          }
        }
        const text = `${id} de ${theme} (${level}): al sol ${inFocus[0].toFixed(4)} en foco y ${outFocus[0].toFixed(4)} fuera, ${off[0].toFixed(1)} %; a la sombra ${inFocus[1].toFixed(4)} y ${outFocus[1].toFixed(4)}, ${off[1].toFixed(1)} %; toda la isla ${off[2].toFixed(1)} %; en el paso (${frames} cuadros) hasta ${jump.toFixed(1)} %; ${sun.length} y ${shade.length} caras`;
        if (process.env.DETAIL_DEBUG) console.log(text);
        expect(off[0] <= 5 && off[1] <= 5 && off[2] <= 5 && jump <= 5 && frames >= 3, text);
        notes.push(text);
      } finally { await context.close(); }
    }
    return notes.join(" | ");
  },
  // AC5: what an island looks like is its own: open again, arrive the other way around, without others, one after the other.
  async "detail.same"(browser) {
    const designs = async (page) => Object.fromEntries((await stats(page)).recipes.filter((r) => !r.agentId.startsWith("hub:")).map((r) => [r.agentId, r.recipeId]));
    const { context, page } = await open(browser, "fixture=mundo&labels=0", { reducedMotion: "reduce" });
    try {
      await show(page, TEAMS);
      const first = await designs(page), picture = async () => { await page.evaluate(() => window.__aoScene.redraw()); await step(page); return page.screenshot({ animations: "disabled" }); };
      const was = await picture();
      expect(Object.keys(first).length === TEAMS.length + 1 && new Set(Object.values(first)).size >= 7, `${JSON.stringify(first)}`);
      const same = async (when, some = Object.keys(first)) => { const now = await designs(page); for (const id of some) expect(now[id] === first[id], `${when}: ${id} pasó de ${first[id]} a ${now[id]}`); expect(Object.keys(now).length === some.length, `${when}: ${Object.keys(now).length} islas`); };
      for (let k = 1; k <= 3; k++) {
        await page.reload();
        await ready(page);
        await show(page, TEAMS);
        await same(`recarga ${k}`);
        expect(was.equals(await picture()), `recarga ${k}: la imagen no es la misma`);
      }
      await page.reload();
      await ready(page);
      await show(page, [...TEAMS].reverse());
      await same("al revés");
      const kept = TEAMS.filter((_, i) => i % 3 === 0);
      await show(page, kept);
      await same("sin las otras", ["main", ...kept.map(([role]) => `role:${role}`)]);
      await page.reload();
      await ready(page);
      for (let n = 1; n <= TEAMS.length; n++) { await page.evaluate((list) => window.__ao.show(list), TEAMS.slice(0, n).reverse()); await step(page, 200); }
      await settle(page);
      await same("de a una");
      return `${TEAMS.length + 1} islas, ${new Set(Object.values(first)).size} diseños: iguales en 3 recargas (0 píxeles de diferencia), al revés, sin ${TEAMS.length - kept.length} de ellas y de a una`;
    } finally { await context.close(); }
  },
  // AC23: eight persons on the refuge, at work and walking: apart, on ground and never inside a block, for 30 s.
  async "refugio.people"(browser) {
    const { context, page } = await open(browser, "fixture=mundo");
    try {
      await show(page, [["general-purpose", "general", 8], ["software-debugger", "software", 1]]);
      const { grid } = recipeOf("refugio"), at = islandOf(await stats(page), "role:general-purpose"), liquid = new Set([m.water, m.foam, m.mistWater, m.mistBlend, m.mistTail]);
      let apart = Infinity, walked = 0, looks = 0;
      const start = new Map();
      for (let k = 0; k < 360; k++) {
        await step(page, 84);
        const s = await stats(page), lift = s.lifts[at.agentId] ?? 0, all = s.agents.filter((a) => a.id === at.agentId);
        expect(all.length === 8, `${all.length} cuerpos`);
        all.forEach((a, i) => {
          const [x, y, z] = [a.position[0] - at.x, a.position[1] - lift, a.position[2] - at.z];
          // The cells its middle is over: two while it goes from one to the next.
          const cells = [[Math.floor(x + 0.45), Math.floor(z + 0.45)], [Math.ceil(x - 0.45), Math.ceil(z - 0.45)]];
          expect(cells.some(([cx, cz]) => [0, 1, 2].some((d) => { const v = cellAt(grid, cx, Math.round(y - 0.5) - d + 1, cz); return v && !liquid.has(v); })), `${a.person} sin suelo en ${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}`);
          for (let up = 1.6; up <= 3.6; up++) expect(!cellAt(grid, Math.round(x), Math.round(y - 0.5 + up), Math.round(z)), `${a.person} dentro de un bloque en ${x.toFixed(2)}, ${(y + up).toFixed(2)}, ${z.toFixed(2)}`);
          for (const b of all.slice(i + 1)) apart = Math.min(apart, Math.hypot(b.position[0] - a.position[0], b.position[2] - a.position[2]));
          const from = start.get(a.person) ?? start.set(a.person, [x, z]).get(a.person);
          walked = Math.max(walked, Math.hypot(x - from[0], z - from[1]));
          looks++;
        });
      }
      expect(apart > 0.9, `dos personas a ${apart.toFixed(2)} bloques`);
      expect(walked >= 1, "nadie caminó");
      return `8 cuerpos en ${looks} miradas (30 s): sobre suelo y fuera de los bloques, a ${apart.toFixed(2)} bloques o más entre sí; el que más se alejó, ${walked.toFixed(1)}`;
    } finally { await context.close(); }
  },
  // The refuge answers to the mouse where its blocks are seen (the crown, the houses, the water) and on its sign.
  async "refugio.click"(browser) {
    const { context, page } = await open(browser, "fixture=mundo");
    try {
      const size = [1670, 940], id = "role:general-purpose";
      await show(page, TEAMS.filter(([role]) => !["software-debugger", "software-docs-writer", "oficio-raro", "content-editor"].includes(role))); // with these, the overview has it in sight
      await page.evaluate(() => { window.__aoScene.setMotion({ world: false, agents: false }); window.__aoScene.setMotionOverride({ lift: 0 }); });
      await settle(page);
      const click = async (x, y) => { await page.mouse.click(x, y); return page.evaluate(() => window.__ao.picks.splice(0)); };
      const tried = async (where) => {
        const s = await stats(page), hulls = await page.evaluate(() => window.__aoScene.silhouettes()), own = hulls.find((h) => h.id === id);
        // an island behind the camera has no outline on screen
        const eye = s.camera.position, sight = s.camera.target.map((v, k) => v - eye[k]);
        const ahead = new Set(s.recipes.filter((r) => (r.x - eye[0]) * sight[0] + (0 - eye[1]) * sight[1] + (r.z - eye[2]) * sight[2] > 0).map((r) => r.agentId));
        const inside = (hull, x, y) => { let last = 0; for (let i = 0; i < hull.length; i++) { const a = hull[i], b = hull[(i + 1) % hull.length], side = Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)); if (side && last && side !== last) return false; if (side) last = side; } return true; };
        const free = ({ at: [u, v] }) => { const x = u * size[0], y = v * size[1]; return !s.signs.some(({ box }) => x > box.left - 2 && x < box.right + 2 && y > box.top - 2 && y < box.bottom + 2) && !hulls.some((h) => h !== own && ahead.has(h.id) && h.depth < own.depth && inside(h.hull, x, y)); };
        const kinds = new Map();
        for (const part of ["solid", "liquid"]) for (const f of facesInSight(s, size, islandOf(s, id), part)) if (free(f)) kinds.set(f.kind, [...(kinds.get(f.kind) ?? []), f]);
        let clicks = 0;
        for (const [kind, list] of kinds) for (const f of spread(list, 3)) {
          const [x, y] = [Math.round(f.at[0] * size[0]), Math.round(f.at[1] * size[1])]; // a click has whole pixels: the nearest, or the page drops the rest
          const got = await click(x, y);
          expect(got.join() === id, `${where}: el clic en ${kind} (${x.toFixed(0)}, ${y.toFixed(0)}) dio «${got}»`);
          clicks++;
        }
        expect(kinds.has("blossom") && kinds.has("water") && clicks >= 20, `${where}: ${clicks} clics en ${[...kinds.keys()]}`);
        const sign = s.signs.find((x) => x.id === id);
        expect(sign, `${where}: sin cartel`);
        expect(sign.box.left >= 0 && sign.box.top >= 0 && sign.box.right <= size[0] && sign.box.bottom <= size[1], `${where}: el cartel se sale ${JSON.stringify(sign.box)}`);
        const got = await click((sign.box.left + sign.box.right) / 2, (sign.box.top + sign.box.bottom) / 2);
        expect(got.join() === id, `${where}: el clic en el cartel dio «${got}»`);
        expect(!(await click(3, 937)).length, `${where}: el clic en el cielo eligió una isla`);
        return `${where}: ${clicks} clics en ${kinds.size} materiales y el cartel (${sign.level})`;
      };
      const far = await tried("vista general");
      const at = islandOf(await stats(page), id);
      await look(page, { target: [at.x, 4, at.z], azimuth: 38, elevation: 28, distance: 150 });
      await settle(page);
      return `${far}; ${await tried("de cerca")}`;
    } finally { await context.close(); }
  },
  // AC26 for the refuge: with reduced motion, or «Mundo vivo» off, ten seconds change nothing, and what moves is still there.
  async "detail.still"(browser) {
    const notes = [];
    for (const [name, reducedMotion, prefs] of [["movimiento reducido", "reduce", null], ["«Mundo vivo» apagado", "no-preference", { world: false, agents: false }], ["encendido", "no-preference", null]]) {
      const { context, page } = await open(browser, "fixture=equipos&labels=0", { reducedMotion });
      try {
        if (prefs) await page.evaluate((p) => window.__aoScene.setMotion(p), prefs);
        let s = await stats(page);
        const at = islandOf(s, "role:general-purpose"), size = [1670, 940];
        await look(page, { target: [at.x, 4, at.z], azimuth: 38, elevation: 25, distance: 130 });
        await settle(page);
        const picture = async () => { await page.evaluate(() => window.__aoScene.redraw()); await step(page); return page.screenshot({ animations: "disabled" }); };
        const one = await picture();
        s = await stats(page);
        await page.clock.runFor(10000);
        const two = await picture(), later = await stats(page);
        const away = await page.evaluate(async ([pair, quads]) => {
          let width = 0;
          const [a, b] = await Promise.all(pair.map(async (b64) => {
            const map = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()), c = new OffscreenCanvas(map.width, map.height).getContext("2d");
            width = map.width;
            c.drawImage(map, 0, 0);
            return c.getImageData(0, 0, map.width, map.height).data;
          }));
          // where a lantern or a window is, by the grid and not by its color, with one more pixel around for the smoothed edge
          const height = a.length / 4 / width, c = new OffscreenCanvas(width, height).getContext("2d");
          c.lineWidth = 3;
          for (const quad of quads) {
            c.beginPath();
            // around the middle: the corners of a face do not come in the order of its outline
            const x = quad.reduce((sum, q) => sum + q[0], 0) / 4, y = quad.reduce((sum, q) => sum + q[1], 0) / 4;
            quad.sort((p, q) => Math.atan2(p[1] - y, p[0] - x) - Math.atan2(q[1] - y, q[0] - x)).forEach(([u, v]) => c.lineTo(u * width, v * height));
            c.closePath();
            c.fill();
            c.stroke();
          }
          const lamp = c.getImageData(0, 0, width, height).data;
          let lamps = 0, most = 0, others = 0;
          const where = [];
          for (let i = 0; i < a.length; i += 4) {
            const off = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
            if (!off) continue;
            if (lamp[i + 3]) { lamps++; most = Math.max(most, off); } else { others++; if (where.length < 3) where.push([i / 4 % width, Math.floor(i / 4 / width), off]); }
          }
          return { lamps, most, others, where };
        }, [[one.toString("base64"), two.toString("base64")], lampsOnScreen(s, size)]);
        expect(later.frames > s.frames, "la segunda captura no dibujó de nuevo");
        if (name === "encendido") { expect(away.others > 1000, `encendido cambian solo ${away.others} píxeles: la comparación no prueba nada`); notes.push(`${name}: ${away.others} píxeles distintos`); continue; }
        // Nothing else moves. The lanterns and the windows are measured apart: they are not of «Mundo vivo» and flicker with the
        // ambient since 0030, a little (8 of 255 at most); with reduced motion they are still too.
        expect(away.others === 0, `${name}: ${away.others} píxeles distintos tras 10 s fuera de faroles y ventanas (${away.where.map(([x, y, off]) => `${x},${y} por ${off}`).join("; ")})`);
        expect(prefs ? away.most <= 8 : away.lamps === 0, `${name}: faroles y ventanas cambian ${away.lamps} píxeles, hasta ${away.most} de 255`);
        // the water, the foam, the blossom and the lanterns, face by face
        const seen = [...facesInSight(s, size, at, "liquid"), ...facesInSight(s, size, at)], shown = {};
        const is = { water: ([r, g, b]) => b > r + 25 && g > r, foam: ([r, g, b]) => b > r && g > 110, blossom: ([r, g, b]) => r > g + 8 && b > g - 12, lantern: ([r, g]) => r > 150 && g > 100 };
        for (const kind of Object.keys(is)) {
          const list = spread(seen.filter((f) => f.kind === kind), 80);
          expect(list.length >= 4, `${name}: ${list.length} caras de ${kind} a la vista`);
          const colors = await page.evaluate(async ([b64, points]) => {
            const map = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()), c = new OffscreenCanvas(map.width, map.height).getContext("2d");
            c.drawImage(map, 0, 0);
            return points.map(([x, y]) => [...c.getImageData(Math.floor(x * map.width), Math.floor(y * map.height), 1, 1).data]);
          }, [two.toString("base64"), list.map((f) => f.at)]);
          shown[kind] = colors.filter(is[kind]).length / list.length;
          expect(shown[kind] >= 0.8, `${name}: solo ${(shown[kind] * 100).toFixed(0)} % de ${kind} a la vista`);
        }
        notes.push(`${name}: 0 píxeles distintos${away.lamps ? `; aparte, faroles y ventanas: ${away.lamps} píxeles, hasta ${away.most} de 255` : ""}; a la vista ${Object.entries(shown).map(([k, v]) => `${k} ${(v * 100).toFixed(0)} %`).join(", ")}`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
};

const only = process.argv[2]?.split(",");
const unknown = only?.filter((name) => !cases[name]);
if (unknown?.length) { process.stderr.write(`casos desconocidos: ${unknown.join(", ")}\n`); process.exit(2); }
let failed = false;
await ensureVite();
const browser = await playwright.chromium.launch(GPU), broken = watchFrames(browser);
try {
  for (const [name, run] of Object.entries(cases)) {
    if (only && !only.includes(name)) continue;
    broken.length = 0;
    const from = Date.now();
    try {
      const note = await run(browser);
      expect(!broken.length, broken[0]);
      console.log(`CHECK ${name} ok (${note}) ${Math.round((Date.now() - from) / 1000)} s`);
    } catch (e) {
      failed = true;
      console.log(`FAIL ${name}: ${e instanceof Check ? e.message : e.stack}`);
    }
  }
} finally {
  await browser.close();
  stopVite();
}
process.exit(failed ? 1 : 0);
