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
import { watchFrames } from "./frame-errors.mjs";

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
  await drawn(page);
  return { context, page, errors };
}
const stats = (page) => page.evaluate(() => window.__aoScene.stats());
/** Until every design is on screen: one that was not loaded is meshed in a worker, in real time and not in the fake clock's. */
async function drawn(page) {
  for (let i = 0; i < 600; i++) {
    const { staging, meshing } = await stats(page);
    if (!staging.hidden.length && !meshing.waiting) return;
    await sleep(10);
    await page.clock.runFor(17);
  }
  throw new Check("una isla no terminó de cargar");
}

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

const ENGINEER = "role:software-engineer";
const at = (list, id) => list.filter((a) => a.id === id);
/** Flies to an island like a double click on it, and waits for the camera. (The mouse would open the card over it.) */
async function near(page, id) {
  const flew = await page.evaluate((i) => {
    const [l, t, r, b] = window.__aoScene.stats().screens.find((s) => s.id === i).box;
    for (let k = 0; k < 400; k++) {
      const x = Math.round((l + (r - l) * ((k % 20) + 0.5) / 20) * innerWidth), y = Math.round((t + (b - t) * (Math.floor(k / 20) + 0.5) / 20) * innerHeight); // as a click has them
      if (window.__aoScene.islandAt(x, y) !== i) continue;
      document.querySelector("canvas#scene").dispatchEvent(new MouseEvent("dblclick", { clientX: x, clientY: y, bubbles: true }));
      return true;
    }
    return false;
  }, id);
  expect(flew, `${id} no está a la vista`);
  await page.clock.runFor(2500);
}
/** The people of the world as the scene got it: [island, person]. */
const worldPeople = (page) => page.evaluate(() => { const w = window.__ao.world(); return [w.main, ...w.islands].flatMap((i) => i.people.map((p) => [i.agentId, p.id])); });
const signOf = (page, id) => page.evaluate((i) => {
  const e = document.querySelector(`.voxel-label[data-agent-id="${i}"]`);
  return { figures: [...e.querySelectorAll(".voxel-label-people i")].map((x) => x.dataset.state), more: e.querySelector(".voxel-label-more")?.textContent ?? "", aria: e.getAttribute("aria-label") };
}, id);
/** Changes the invented session (with `&codex=1`): `agents`, a list of what each new or changed agent has of its own. */
const change = (page, sessionId, agents, more = {}) => page.evaluate(([id, list, rest]) => {
  const at = Date.now();
  window.__aoDelta({
    sessionsUpserted: [], sessionsRemoved: [], agentsRemoved: [], spawned: [], handoffs: [], ...rest,
    agentsUpserted: list.map(({ key, label, team, ...own }) => [id, {
      parentId: "main", role: { key, label, color: "#888", team, room: key, plugin: null }, description: null, activity: "writing", toolName: null, target: null,
      activitySince: at, startedAt: at, lastActivityAt: at, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false }, model: null,
      skills: [], spawnDepth: 1, countedTenths: 100, ...own,
    }]),
  });
}, [sessionId, agents, more]);
const helpers = (n, own) => Array.from({ length: n }, (_, i) => ({ id: `ay-${i}`, key: "general-purpose", label: "General purpose", team: "general", ...own(i) }));

/** `n` agents at work on up to 10 role islands, as Claude leaves them while they wait for a permission. */
const reviewers = (n) => Array.from({ length: n }, (_, i) => ({ id: `rev-${i}`, key: `rol-${i % 10}`, label: `Revisor inventado ${i % 10}`, team: ["general", "software", "content"][i % 10 % 3], activity: "running", activitySince: 1000 + i }));
/** The hook holds a permission of each of these agents and of no other (null: Main); their data does not change. */
const holdOnly = (page, agents, sessionId = "fx-islas") => page.evaluate(([list, id]) => {
  window.__aoHolds([]);
  list.forEach((agentId, i) => window.__aoHold(id, `perm-${i}-${agentId}`, "npm test", { agentId }));
}, [agents, sessionId]);
/** What the screen says of who asks: islands with «!» on their sign, persons with «!», and the asking islands on screen. */
const asking = (page, islands) => page.evaluate((ids) => {
  const inside = (hull, x, y) => hull.every((a, i) => { const b = hull[(i + 1) % hull.length], c = hull[(i + 2) % hull.length]; const side = (q) => (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x); return side({ x, y }) * side(c) >= 0; });
  const seen = window.__aoScene.silhouettes().filter(({ id, hull }) => {
    if (!ids.includes(id) || hull.length < 3) return false;
    for (let x = 4; x < innerWidth; x += 8) for (let y = 4; y < innerHeight; y += 8) if (inside(hull, x, y)) return true;
    return false;
  }).map(({ id }) => id);
  // the ones that wait for an answer in the invented story, which goes on
  const waits = [window.__ao.world().main, ...window.__ao.world().islands].flatMap((i) => i.people.filter((p) => p.mark === "wait" && p.statusText === "En espera").map((p) => [i.agentId, p.id]));
  return {
    seen, waits: { signs: [...new Set(waits.map(([id]) => id))].filter((id) => id !== "main"), people: waits.map(([, id]) => id) }, signs: [...document.querySelectorAll(".voxel-label")].filter((e) => e.querySelector('.voxel-label-people i[data-state="ask"]')).map((e) => e.dataset.agentId).sort(),
    people: window.__aoScene.stats().agents.filter((a) => a.bang).map((a) => a.person).sort(),
  };
}, islands);

const cases = {
  // ADR 0044: a permission of Claude leaves its agent «running»: only the hook knows that it asks. Its island has its
  // sign with «!» and nobody else's does; when it is solved, it goes back to what it was.
  async "asks.held"(browser) {
    const notes = [];
    for (const size of [[900, 600], [1280, 800]]) for (const n of [1, 5, 30]) {
      const { context, page, errors } = await open(browser, "fixture=islas&proyecto=lista&qa-ambient=0", { size, at: 76000 });
      try {
        await change(page, "fx-islas", reviewers(n));
        await drawn(page);
        await page.clock.runFor(6000);
        const island = (who) => who === null ? "main" : `role:rol-${Number(who.slice(4)) % 10}`;
        const levels = { full: 0, short: 0 };
        let out = 0;
        const check = async (who, when) => {
          const where = `${size.join("x")}, ${n} personas, pide ${who.map((x) => x ?? "Main")}, ${when}`, ids = [...new Set(who.map(island))];
          const m = await measureSigns(page), got = await asking(page, ids);
          const bad = m.bad.filter((text) => /pisa a|se sale/.test(text));
          expect(!bad.length, `${where}: ${bad.join("; ")}`);
          expect(got.signs.join() === [...new Set([...got.waits.signs, ...ids])].sort().join(), `${where}: «!» en los carteles ${got.signs}`);
          expect(got.people.join() === [...new Set([...got.waits.people, ...who.map((x) => x ?? "main")])].sort().join(), `${where}: «!» en ${got.people}`);
          out += ids.length - got.seen.length;
          for (const id of got.seen) {
            const level = m.signs.find(([x]) => x === id)?.[1] ?? "oculto";
            expect(level === "short" || level === "full", `${where}: cartel de ${id} ${level}`);
            levels[level]++;
          }
        };
        const last = `rev-${n - 1}`, turns = n === 1 ? [["rev-0"], [null], ["rev-0", null]] : [["rev-0"], [last], [`rev-${n >> 1}`, "rev-0"], [null]];
        for (const who of turns) { // one, then another one with no pause, then two at once, then Main
          await holdOnly(page, who);
          await page.clock.runFor(200);
          await check(who, "recién");
          await page.clock.runFor(4000);
          await check(who, "a los 4 s");
          if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `pide-${size.join("x")}-${n}-${who.map((x) => x ?? "main").join("+")}.png`) });
          expect((await page.evaluate(() => window.__aoSessions().find((x) => x.id === "fx-islas").agents.filter((a) => a.id.startsWith("rev-")).every((a) => a.activity === "running"))), "el agente dejó de figurar trabajando");
        }
        for (const who of [[last], [null]]) {
          await holdOnly(page, who);
          await page.clock.runFor(3000);
          for (let k = 1; k <= 24; k++) {
            await page.evaluate(() => window.__aoScene.orbit(15));
            await page.clock.runFor(120);
            await check(who, `girando a ${k * 15}°`);
            await page.clock.runFor(500);
            await check(who, `a ${k * 15}°`);
          }
        }
        await holdOnly(page, [last]);
        await page.clock.runFor(1000);
        const aria = (await signOf(page, island(last))).aria;
        expect(n > 10 ? aria.includes("1 espera respuesta") : aria.includes("Pide permiso") && !aria.includes("En ejecución"), `el cartel dice «${aria}»`);
        await holdOnly(page, []);
        await page.clock.runFor(200);
        const solved = await asking(page, []), sign = await signOf(page, island(last));
        expect(solved.signs.join() === solved.waits.signs.sort().join() && solved.people.join() === solved.waits.people.sort().join(), `resuelto: «!» en ${solved.signs} y ${solved.people}`);
        expect(sign.figures.every((f) => f === "work") && sign.aria.includes(n > 10 ? "3 trabajan" : "En ejecución"), `resuelto: ${sign.figures}, «${sign.aria}»`);
        // nobody of the scene: nobody is marked
        await holdOnly(page, ["nadie"]);
        await page.clock.runFor(500);
        const nobody = await asking(page, []);
        expect(nobody.signs.join() === nobody.waits.signs.sort().join() && nobody.people.join() === nobody.waits.people.sort().join(), `un id de nadie marcó a ${nobody.signs} y ${nobody.people}`);
        expect(!errors.length, errors.join("; "));
        notes.push(`${size.join("x")} con ${n}: ${levels.full} completos, ${levels.short} cortos, ${out} fuera de la ventana`);
      } finally { await context.close(); }
    }
    return notes.join(" | ");
  },
  // Up close: the one that asks sits with «!» while the others work, and its tag says why; then it goes on.
  async "asks.near"(browser) {
    const { context, page } = await open(browser, "fixture=islas&proyecto=lista", { at: 76000 });
    try {
      await change(page, "fx-islas", helpers(5, (i) => ({ key: "software-engineer", label: "Engineer", team: "software", activity: "running", description: `Tarea de prueba ${i}` })));
      await page.clock.runFor(4000);
      await near(page, ENGINEER);
      await holdOnly(page, ["ay-1"]);
      await page.clock.runFor(12000);
      const look = async () => (await stats(page)).agents.filter((a) => /^ay-/.test(a.person)).map((a) => `${a.person} ${a.state}${a.bang ? " !" : ""}`).sort();
      const tag = () => page.evaluate(() => [...document.querySelectorAll(".voxel-tag")].filter((e) => getComputedStyle(e).visibility !== "hidden" && e.style.display !== "none").map((e) => e.textContent));
      const held = await look(), says = await tag();
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "pide-cerca-1280.png") });
      expect(held.join() === "ay-0 walk,ay-1 sit !,ay-2 walk,ay-3 walk,ay-4 walk", `con el permiso: ${held}`);
      expect(says.some((t) => t.includes("Tarea de prueba 1") && t.includes("Pide permiso")), `etiquetas: ${says}`);
      await holdOnly(page, []);
      await page.clock.runFor(3000);
      const solved = await look();
      expect(solved.every((x) => x.endsWith("walk")) && !(await tag()).some((t) => t.includes("Pide permiso")), `resuelto: ${solved}; ${await tag()}`);
      return `${held}; ${says.find((t) => t.includes("Pide permiso"))}`;
    } finally { await context.close(); }
  },
  // The open card follows the permission as it comes and as it is solved, and keeps the focus, the marked row and its scroll.
  async "asks.card"(browser) {
    const notes = [];
    for (const size of [[1280, 800], [900, 600]]) {
      const { context, page, errors } = await open(browser, "fixture=islas&proyecto=lista", { size, at: 76000 });
      try {
        const where = size.join("x"), n = 20;
        await change(page, "fx-islas", helpers(n, (i) => ({ activity: i % 4 ? "running" : "done", description: `Tarea de prueba ${i}` })));
        await page.clock.runFor(4000);
        const id = "role:general-purpose";
        await page.evaluate((i) => window.__aoCard.open(i, null), id);
        await page.clock.runFor(500);
        await page.focus(".voxel-card__persons");
        for (let k = 0; k < 9; k++) await page.keyboard.press("ArrowDown");
        const read = () => page.evaluate((i) => {
          const list = document.querySelector(".voxel-card__persons"), rows = [...list.querySelectorAll(".voxel-card__agent")], marked = rows.filter((r) => r.getAttribute("aria-selected") === "true");
          const text = (r) => `${r.querySelector(".voxel-card__agent-title").textContent}: ${r.querySelector(".voxel-card__agent-head").textContent.split(" · ").at(-1)}`;
          return {
            meta: document.querySelector(".voxel-card__meta").textContent.split(" · ")[0], rows: rows.map(text), focus: document.activeElement === list, scroll: [list.scrollTop, document.querySelector(".voxel-card__body").scrollTop],
            marked: marked.map((r) => r.querySelector(".voxel-card__agent-title").textContent), active: list.getAttribute("aria-activedescendant") === marked[0]?.id,
            sign: [...document.querySelectorAll(`.voxel-label[data-agent-id="${i}"] .voxel-label-people i`)].filter((x) => x.dataset.state === "ask").length,
          };
        }, id);
        await page.evaluate(() => { document.querySelector(".voxel-card__body").scrollTop = 7; });
        const before = await read();
        expect(before.focus && before.marked.length === 1 && before.scroll[0] > 0, `${where}, de entrada: ${JSON.stringify(before)}`);
        const steady = (now, when) => expect(now.focus && now.active && now.marked.join() === before.marked.join() && now.scroll.join() === before.scroll.join(), `${where}, ${when}: foco ${now.focus}, fila ${now.marked} (era ${before.marked}), desplazamiento ${now.scroll} (era ${before.scroll})`);
        for (const [who, meta] of [[["ay-2"], "20 agentes: 1 pide permiso, 14 trabajan, 5 terminaron"], [["ay-7", "ay-3"], "20 agentes: 2 piden permiso, 13 trabajan, 5 terminaron"]]) {
          await holdOnly(page, who);
          await page.clock.runFor(300);
          const now = await read(), asks = now.rows.filter((r) => r.endsWith("Pide permiso"));
          expect(now.meta === meta && now.sign === who.length, `${where}, pide ${who}: «${now.meta}», ${now.sign} «!» en el cartel`);
          expect(asks.map((r) => r.match(/\d+/)[0]).sort().join() === who.map((x) => x.slice(3)).sort().join() && now.rows.slice(0, who.length).join() === asks.join(), `${where}, pide ${who}: ${now.rows.slice(0, 4)}`);
          steady(now, `pide ${who}`);
        }
        await holdOnly(page, []);
        await page.clock.runFor(300);
        const solved = await read();
        expect(solved.meta === before.meta && solved.rows.join() === before.rows.join() && solved.sign === 0, `${where}, resuelto: «${solved.meta}», ${solved.rows.slice(0, 4)}`);
        steady(solved, "resuelto");
        await page.evaluate(() => window.__aoCard.open("main", null));
        const meta = async () => (await page.textContent(".voxel-card__meta")).split(" · ")[0], quiet = await meta();
        await holdOnly(page, [null]);
        expect(await meta() === "Pide permiso", `${where}, ficha de Main: ${await meta()}`);
        await holdOnly(page, []);
        expect(await meta() === quiet, `${where}, ficha de Main resuelta: ${await meta()} (era ${quiet})`);
        expect(!errors.length, errors.join("; "));
        notes.push(`${where}: ${before.marked} marcada a ${before.scroll[0]} px`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0032: a held permission asks for the frames of its change and no more; one that changes nothing here, for none.
  async "asks.rest"(browser) {
    const notes = [];
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const { context, page } = await open(browser, "fixture=islas&proyecto=lista", { at: 76000, reducedMotion });
      try {
        await change(page, "fx-islas", reviewers(5));
        await page.clock.runFor(20000);
        const spend = async (ms) => { const a = (await stats(page)).frames; await page.clock.runFor(ms); return (await stats(page)).frames - a; };
        const before = await spend(12000);
        await holdOnly(page, ["rev-2"]);
        const changed = await spend(12000), held = await spend(12000);
        expect(held <= before + 2, `cuadros en 12 s: ${before} sin pedidos y ${held} con uno`);
        expect(changed - before <= 6, `${changed} cuadros en los 12 s del cambio, contra ${before}`);
        if (reducedMotion === "reduce") {
          await holdOnly(page, []);
          await page.clock.runFor(3000);
          const quiet = await spend(1000);
          await holdOnly(page, ["rev-2"], "fx-flechas"); // of a session that is not on screen
          const other = await spend(1000);
          expect(other <= quiet, `${other} cuadros por un permiso de otra tarea`);
        }
        notes.push(`${reducedMotion === "reduce" ? "movimiento reducido: " : ""}${before} sin pedidos, ${changed} al pedir, ${held} con el pedido`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // ADR 0044: who asks for something has its sign at once, on an island whose state does not change (another one works).
  async "people.ask"(browser) {
    const { context, page } = await open(browser, "fixture=islas&codex=1&qa-ambient=0", { size: [900, 600], at: 76000 });
    try {
      const pair = (i, activity) => [0, 1].map((k) => ({ id: `r${i}-${k}`, key: `rol-${i}`, label: `Rol de prueba con un nombre largo ${i}`, team: ["general", "software", "content", "product"][i % 4], activity: k ? activity : "writing", activitySince: 1000 + i })); // the active one stays the same
      await change(page, "fx-islas", Array.from({ length: 30 }, (_, i) => pair(i, "done")).flat().concat(helpers(1, () => ({}))));
      await page.clock.runFor(6000);
      // the camera goes to each one that speaks, and their box takes room from the signs: once everybody is quiet
      for (let i = 0; i < 60 && await page.evaluate(() => document.querySelector(".voxel-dialog--live") !== null); i++) await page.clock.runFor(2000);
      await page.clock.runFor(2000);
      const level = (s, id) => s.signs.find((x) => x.id === id)?.level ?? "oculto";
      let s = await stats(page);
      const ids = s.screens.filter(({ id }) => id.startsWith("role:rol-")).map(({ id }) => id), box = (id) => s.screens.find((x) => x.id === id).box;
      const small = ids.filter((id) => ["oculto", "mark"].includes(level(s, id)) && box(id)[0] < 0.95 && box(id)[1] > 0.1 && box(id)[3] < 0.75);
      expect(small.length > 0, `ninguna isla a la vista sin cartel: ${ids.map((id) => `${level(s, id)} ${box(id).map((v) => v.toFixed(2))}`)}`);
      const camera = JSON.stringify(s.camera.position);
      let grew = null;
      for (const id of small) {
        const was = level(s, id);
        await change(page, "fx-islas", pair(Number(id.slice("role:rol-".length)), "waiting"));
        await page.clock.runFor(1000);
        s = await stats(page);
        const now = level(s, id), { figures } = await signOf(page, id);
        expect(figures.join() === "work,ask", `en ${id}: ${figures}`);
        // the same as when everything settles: it does not wait for the camera
        await page.evaluate(() => window.dispatchEvent(new Event("resize")));
        await page.clock.runFor(500);
        s = await stats(page);
        expect(JSON.stringify(s.camera.position) === camera, "se movió la cámara");
        expect(level(s, id) === now, `${id} pide algo y su cartel sigue ${now} hasta que algo lo reacomoda (${level(s, id)})`);
        // some have no room at all among 31 islands
        if (["full", "short"].includes(now)) { grew = `${id}: ${was} → ${now}`; break; }
      }
      expect(grew, `ningún cartel creció al pedir algo: ${small}`);
      return `${ids.length} islas; ${grew}`;
    } finally { await context.close(); }
  },
  // ADR 0044: the dialog of the permission opens over the island that asks, and it has its sign all the same (900×600).
  async "people.dialog"(browser) {
    const out = [];
    for (const long of [false, true]) {
      const { context, page } = await open(browser, "fixture=islas&proyecto=lista&qa-ambient=0", { size: [900, 600], at: 76000 });
      try {
        const role = (i, activity) => ({ id: `rol-${i}`, key: `rol-${i}`, label: long ? `Rol de prueba con un nombre largo ${i}` : `Rol ${i}`, team: ["general", "software", "content", "product"][i % 4], activity, activitySince: 1000 + i });
        await change(page, "fx-islas", Array.from({ length: 9 }, (_, i) => role(i, "writing")));
        await drawn(page);
        await page.clock.runFor(8000);
        // the one in front of Main
        const n = 6, asking = `role:rol-${n}`;
        await change(page, "fx-islas", [role(n, "waiting")]);
        await page.evaluate((agentId) => window.__aoHold("fx-islas", "perm-d", "npm test", { agentId }), `rol-${n}`);
        await page.clock.runFor(4000);
        // the user moves the view until that island is at the foot of the screen, where the dialog is
        await page.evaluate(() => {
          const { target: [x, y, z], azimuth, elevation, distance } = window.__aoScene.stats().camera, a = azimuth * Math.PI / 180;
          window.__aoScene.look({ target: [x - 110 * Math.sin(a), y, z - 110 * Math.cos(a)], azimuth, elevation, distance });
        });
        await page.clock.runFor(3000);
        const s = await stats(page), sign = s.signs.find(({ id }) => id === asking);
        if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `permiso${long ? "-largo" : ""}-900.png`) });
        const dialog = await page.evaluate(() => { const r = document.querySelector(".voxel-dialog--wait")?.getBoundingClientRect(); return r && { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
        expect(dialog, "no se abrió el diálogo del permiso");
        const [left, top, right, bottom] = s.screens.find(({ id }) => id === asking).box;
        const under = (Math.min(bottom * 600, dialog.bottom) - Math.max(top * 600, dialog.top)) / ((bottom - top) * 600);
        expect(left * 900 > dialog.left && right * 900 < dialog.right && under > 0.5, `el diálogo no tapa la isla de quien pide: ${s.screens.map(({ id, box }) => `${id} ${box}`).join("; ")}`);
        out.push(`${long ? "largo" : "corto"}: ${asking.slice(5)} con ${Math.round(under * 100)} % bajo el diálogo, cartel ${sign?.level ?? "oculto"}`);
        expect(sign && ["short", "full"].includes(sign.level), out.at(-1));
        const meets = (b) => b.left < sign.box.right && b.right > sign.box.left && b.top < sign.box.bottom && b.bottom > sign.box.top;
        expect(!meets(dialog), "tapa el diálogo");
        expect(!s.signs.some(({ id, box }) => id !== asking && meets(box)), "pisa otro cartel");
      } finally { await context.close(); }
    }
    return out.join("; ");
  },
  // More agents than places: the sign says how many, and the figures and the places go first to who works or asks.
  async "people.full"(browser) {
    const { context, page } = await open(browser, "fixture=islas&codex=1", { at: 76000 });
    try {
      const n = 260; // more than the places of the island of today
      await change(page, "fx-islas", helpers(n, (i) => ({ activity: i === 160 ? "waiting" : i === 165 ? "writing" : "done", startedAt: 1000 + i })));
      await drawn(page);
      await page.clock.runFor(4000);
      const s = await stats(page), id = "role:general-purpose", bodies = at(s.agents, id), sign = await signOf(page, id), without = n - bodies.length;
      expect(bodies.length > 100 && without > 0, `${bodies.length} cuerpos para ${n}`);
      expect(sign.more === `y ${n - 24} más · ${without} sin lugar` && sign.aria.includes(`${without} sin lugar en la isla`), `«${sign.more}», «${sign.aria}»`);
      expect(sign.figures.length === 24 && sign.figures.slice(-2).join() === "ask,work", `figuritas: ${sign.figures}`);
      const there = new Set(bodies.map((b) => b.person));
      expect(["ay-160", "ay-165"].every((who) => there.has(who)), "quien trabaja o pide quedó sin lugar");
      return `${bodies.length} de ${n} en la isla; «${sign.more}»`;
    } finally { await context.close(); }
  },
  // ADR 0032: an island that leaves with a bird on its way does not keep the scene awake.
  async "message.gone"(browser) {
    const { context, page } = await open(browser, "fixture=islas&codex=1", { at: 76000 });
    try {
      await change(page, "fx-islas", helpers(1, () => ({})));
      await drawn(page);
      await page.clock.runFor(6000);
      expect((await stats(page)).settled, "no estaba en reposo");
      await page.evaluate(() => window.__aoScene.relay({ kind: "message", fromAgentId: "main", fromPersonId: "main", toAgentId: "role:general-purpose", toPersonId: "ay-0", atMs: Date.now() }));
      await page.clock.runFor(200);
      expect((await stats(page)).events.birds.length === 1, "no salió el ave");
      await change(page, "fx-islas", [], { agentsRemoved: [["fx-islas", "ay-0"]] });
      await page.clock.runFor(6000);
      const s = await stats(page);
      expect(!(await worldPeople(page)).some(([id]) => id === "role:general-purpose"), "la isla sigue");
      expect(s.settled && s.activeRelay === null, "la escena espera un ave que no llega");
      return "la isla se va con el ave en camino y la escena vuelve al reposo";
    } finally { await context.close(); }
  },
  // AC13 and AC17: a body for each agent and a figure for each in the sign, up to 24; then «y N más».
  async "people.count"(browser) {
    const notes = [];
    for (const n of [1, 5, 30, 44]) {
      const { context, page, errors } = await open(browser, `fixture=islas&personas=${n}`, { at: 45000 });
      try {
        const s = await stats(page), bodies = at(s.agents, ENGINEER), people = (await worldPeople(page)).filter(([id]) => id === ENGINEER);
        expect(people.length === n, `los datos traen ${people.length} personas, no ${n}`);
        expect(bodies.length === n && new Set(bodies.map((b) => b.position.map((v) => v.toFixed(2)).join())).size === n, `${bodies.length} cuerpos para ${n}`);
        const sign = await signOf(page, ENGINEER);
        expect(sign.figures.length === Math.min(24, n), `${sign.figures.length} figuritas para ${n}`);
        expect(sign.more === (n > 24 ? `y ${n - 24} más` : ""), `«${sign.more}» con ${n}`);
        expect(n === 1 || sign.aria.includes(`${n} agentes: `), `el lector de pantalla oye «${sign.aria}»`);
        // each state on the same figure: all of them end at the same height, and who waits is as big as who works
        const sizes = await page.evaluate((id) => {
          const el = document.querySelector(`.voxel-label[data-agent-id="${id}"] .voxel-label-people i`), was = el.dataset.state;
          const px = (v) => parseFloat(v) || 0;
          const of = (state) => {
            el.dataset.state = state;
            const c = getComputedStyle(el, "::after"), out = c.boxSizing === "border-box" ? [0, 0] : [px(c.borderTopWidth) + px(c.borderBottomWidth), px(c.borderLeftWidth) + px(c.borderRightWidth)];
            return { height: px(c.top) + px(c.height) + out[0], width: px(c.width) + out[1], box: el.getBoundingClientRect().height };
          };
          const all = Object.fromEntries(["work", "idle", "ask", "done"].map((state) => [state, of(state)]));
          el.dataset.state = was;
          return all;
        }, ENGINEER);
        expect(sizes.idle.height === sizes.work.height && sizes.idle.width === sizes.work.width, `en espera ${JSON.stringify(sizes.idle)}, trabajando ${JSON.stringify(sizes.work)}`);
        expect(Object.values(sizes).every((x) => x.height <= x.box), `una figurita se sale de su lugar: ${JSON.stringify(sizes)}`);
        const main = await signOf(page, "main");
        expect(main.figures.length === 0, "Main lleva figuritas");
        expect(!errors.length, errors.join("; "));
        notes.push(`${n}: ${bodies.length} cuerpos, ${sign.figures.length} figuritas${sign.more ? ` ${sign.more}` : ""}`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // AC16: who works moves, who finished does not, who waits has its «!»; and nobody jumps.
  async "people.moves"(browser) {
    const { context, page } = await open(browser, "fixture=islas&personas=12", { at: 45000 });
    try {
      const look = () => page.evaluate((i) => window.__ao.world().islands.find((x) => x.agentId === i).people, ENGINEER);
      const before = new Map((await look()).map((p) => [p.id, p.mark])), first = at((await stats(page)).agents, ENGINEER), box = new Map(), last = new Map();
      for (let k = 0; k < 60; k++) {
        await page.clock.runFor(84);
        for (const a of at((await stats(page)).agents, ENGINEER)) {
          const [x, y, z] = a.position, was = last.get(a.person);
          if (was) expect(Math.hypot(x - was[0], z - was[2]) <= 1, `${a.person} saltó`);
          last.set(a.person, [x, y, z]);
          const b = box.get(a.person) ?? [x, x, z, z];
          box.set(a.person, [Math.min(b[0], x), Math.max(b[1], x), Math.min(b[2], z), Math.max(b[3], z)]);
        }
      }
      const world = (await look()).filter((p) => before.get(p.id) === p.mark); // the script may finish one meanwhile
      let moved = 0;
      for (const { id, mark } of world) {
        const [l, r, t, b] = box.get(id), far = Math.hypot(r - l, b - t), one = first.find((a) => a.person === id);
        if (mark === "work" && one.spots.length > 1) { expect(far >= 1, `${id} trabaja y se movió ${far.toFixed(2)} en 5 s`); moved++; }
        if (mark !== "work") expect(far === 0 && one.state === "sit", `${id} no trabaja y se movió ${far.toFixed(2)}`);
        expect(one.bang === (mark === "wait"), `«!» de ${id}: ${one.bang} con ${mark}`);
      }
      expect(moved >= 2, `solo ${moved} caminan`);
      return `${moved} caminan, ${world.filter((p) => p.mark === "done").length} terminadas sentadas, ${world.filter((p) => p.mark === "wait").length} con «!»`;
    } finally { await context.close(); }
  },
  // AC14 and AC18: another arrival, or opening again, leaves everybody in place; and the islands do not know how many there are.
  async "people.same"(browser) {
    const look = async (query, when, then) => {
      const { context, page } = await open(browser, query, { at: when });
      try {
        const read = async () => {
          const s = await stats(page), places = await page.evaluate(() => JSON.parse(JSON.stringify(window.__aoScene.stats().agents.map((a) => [a.person, a.place]))));
          return { places: new Map(places), centers: JSON.stringify(s.recipes), routes: JSON.stringify(s.routes.map(({ from, to, total }) => [from, to, total])) };
        };
        const before = await read();
        if (then) await page.clock.runFor(then);
        return [before, await read()];
      } finally { await context.close(); }
    };
    const [early, late] = await look("fixture=islas&personas=6", 9000, 30000);
    expect(late.places.size > early.places.size, `no llegó nadie más: ${early.places.size} → ${late.places.size}`);
    for (const [id, place] of early.places) if (late.places.has(id)) expect(late.places.get(id) === place, `${id} pasó de ${place} a ${late.places.get(id)}`);
    const [, again] = await look("fixture=islas&personas=6", 45000);
    for (const [id, place] of late.places) expect(again.places.get(id) === place, `al abrir de nuevo ${id} pasó de ${place} a ${again.places.get(id)}`);
    const [, one] = await look("fixture=islas&personas=2", 45000), [, many] = await look("fixture=islas&personas=30", 45000);
    expect(one.centers === many.centers && one.routes === many.routes, "30 personas movieron una isla o un puente");
    return `${late.places.size} personas en su lugar tras una llegada y al abrir de nuevo; islas y puentes iguales con 2 y con 30`;
  },
  // AC19 (scene): up close the click tells the person; from afar, the island as always. And the tags up close.
  async "people.pick"(browser) {
    const { context, page } = await open(browser, "fixture=islas&personas=12", { size: [1280, 800], at: 45000 });
    try {
      let s = await stats(page);
      expect(s.tags.length === 0, "etiquetas de lejos");
      const click = async ([x, y]) => { await page.mouse.click(x, y); return (await stats(page)).picked; };
      const middle = (a) => [a.screen[0] * 1280, (a.screen[1] + a.screen[2]) / 2 * 800];
      const inSight = (point, id) => page.evaluate(([[x, y], i]) => window.__aoScene.islandAt(x, y) === i && document.elementFromPoint(x, y)?.id === "scene", [point, id]);
      let far = null;
      for (const a of at(s.agents, ENGINEER)) if (a.screenPx < 24 && await inSight(middle(a), ENGINEER)) { far = a; break; }
      expect(far, "de lejos no hay nadie a la vista");
      expect(JSON.stringify(await click(middle(far))) === JSON.stringify([ENGINEER, null]), `de lejos (${far.screenPx.toFixed(0)} px) el clic dio ${JSON.stringify((await stats(page)).picked)}`);
      await page.keyboard.press("Escape");
      await near(page, ENGINEER);
      await page.evaluate(() => document.querySelector(".voxel-card__close")?.click());
      await page.clock.runFor(500);
      s = await stats(page);
      expect(s.tags.length >= 3 && s.tags.length <= 6, `${s.tags.length} etiquetas de cerca`);
      const over = await page.evaluate(() => {
        const rects = (q) => [...document.querySelectorAll(q)].filter((e) => { const c = getComputedStyle(e); return c.visibility !== "hidden" && c.display !== "none" && e.offsetWidth > 0; }).map((e) => e.getBoundingClientRect());
        const tags = rects(".voxel-tag"), rest = rects(".voxel-label, .voxel-corner, .voxel-tools, .voxel-sessions, .voxel-dialog, .voxel-card, button.voxel-edge");
        const hits = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        return tags.filter((a, i) => [...tags.slice(i + 1), ...rest].some((b) => hits(a, b))).length;
      });
      expect(over === 0, `${over} etiquetas pisan algo`);
      // by its tag, and by its body where no tag is over it
      const tag = s.tags[0], frames = s.frames;
      await page.mouse.move((tag.box.left + tag.box.right) / 2, (tag.box.top + tag.box.bottom) / 2);
      expect((await stats(page)).frames === frames, "pasar el puntero por una etiqueta pidió cuadros");
      const byTag = await click([(tag.box.left + tag.box.right) / 2, (tag.box.top + tag.box.bottom) / 2]);
      expect(byTag[0] === ENGINEER && byTag[1] === tag.id, `clic en la etiqueta de ${tag.id}: ${JSON.stringify(byTag)}`);
      await page.keyboard.press("Escape");
      await page.evaluate(() => document.querySelector(".voxel-card__close")?.click());
      await page.clock.runFor(300);
      s = await stats(page);
      let hit = 0;
      const free = ([x, y]) => ![...s.tags, ...s.signs].some(({ box }) => x > box.left && x < box.right && y > box.top && y < box.bottom);
      const all = at(s.agents, ENGINEER);
      for (const a of all) {
        const p = middle(a);
        if (a.state !== "sit" || !free(p) || !(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id === "scene", p))) continue;
        if (all.some((b) => b !== a && Math.hypot(b.screen[0] * 1280 - p[0], (b.screen[1] + b.screen[2]) / 2 * 800 - p[1]) < 30)) continue;
        const got = await click(p);
        await page.keyboard.press("Escape");
        await page.evaluate(() => document.querySelector(".voxel-card__close")?.click());
        expect(got[0] === ENGINEER, `clic en ${a.person}: ${JSON.stringify(got)}`);
        if (got[1] !== null) { expect(got[1] === a.person, `clic en ${a.person} dio ${got[1]}`); hit++; }
      }
      expect(hit >= 1, "ningún clic en un cuerpo dio su persona");
      return `de lejos (${far.screenPx.toFixed(0)} px) la isla; de cerca ${s.tags.length} etiquetas sin pisar nada, clic en etiqueta y en ${hit} cuerpos`;
    } finally { await context.close(); }
  },
  // AC20: up close the persons are what shows: few tags, over nobody, still while they walk; one that finished has its own
  // only under the pointer.
  async "people.tags"(browser) {
    const notes = [];
    for (const [n, size, most] of [[5, [1280, 800], 6], [30, [900, 600], 3]]) {
      const { context, page } = await open(browser, `fixture=islas&personas=${n}`, { size, at: 45000 });
      try {
        await near(page, ENGINEER);
        await page.evaluate(() => document.querySelector(".voxel-card__close")?.click());
        await page.mouse.move(2, size[1] - 2);
        await page.clock.runFor(1500);
        const covering = (s) => s.tags.flatMap(({ id, box }) => at(s.agents, ENGINEER).filter(({ screen: [x, top, bottom] }) => {
          const half = (bottom - top) * 0.3;
          return x * size[0] + half > box.left && x * size[0] - half < box.right && bottom * size[1] > box.top && top * size[1] < box.bottom;
        }).map((a) => `${id} sobre ${a.person}`));
        // the same tags where they were; the island floats, and they go with it
        const steady = (s) => s.tags.length === first.tags.length && first.tags.every(({ id, box }) => {
          const now = s.tags.find((t) => t.id === id)?.box;
          return now && Math.abs(now.left - box.left) <= 2 && Math.abs(now.top - box.top) <= 6;
        });
        // a panel that opens over a tag does push it (the chat of the story does)
        const underPanel = (s) => page.evaluate((boxes) => [...document.querySelectorAll(".voxel-dialog, .voxel-card, .voxel-corner, .voxel-label")]
          .filter((e) => e.offsetWidth > 0 && getComputedStyle(e).visibility !== "hidden").map((e) => e.getBoundingClientRect())
          .some((r) => boxes.some((b) => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top)), s.tags.map((t) => t.box));
        const place = (s) => JSON.stringify(s.tags.map(({ id, box }) => [id, Math.round(box.left), Math.round(box.top)]).sort());
        let first = await stats(page);
        const start = first;
        const marks = new Map(await page.evaluate((i) => window.__ao.world().islands.find((x) => x.agentId === i).people.map((p) => [p.id, p.mark]), ENGINEER));
        expect(first.tags.length >= 1 && first.tags.length <= most, `${n} personas: ${first.tags.length} etiquetas`);
        let moved = 0, moves = 0;
        for (let i = 0; i < 40; i++) {
          const s = await stats(page);
          expect(covering(s).length === 0, `${n} personas: ${covering(s)}`);
          if (!steady(s) && await underPanel(first)) { first = s; moves++; }
          expect(steady(s), `${n} personas: a los ${i / 2} s las etiquetas cambiaron, ${place(first)} -> ${place(s)}`);
          moved = Math.max(moved, ...at(s.agents, ENGINEER).map((a) => {
            const [x, , y] = a.screen, [x0, , y0] = start.agents.find((b) => b.person === a.person).screen;
            return Math.hypot((x - x0) * size[0], (y - y0) * size[1]);
          }));
          await page.clock.runFor(500);
        }
        expect(moves <= 2, `${moves} veces se corrieron por un panel`);
        expect(moved >= 10, `nadie caminó (${moved.toFixed(1)} px)`);
        expect(first.tags.every(({ id }) => marks.get(id) !== "done"), "una terminada tiene etiqueta sin que la pidan");
        // one that finished, under the pointer
        let shown = 0, tried = 0;
        for (const a of at((await stats(page)).agents, ENGINEER).filter((a) => marks.get(a.person) === "done")) {
          const [x, y] = [a.screen[0] * size[0], (a.screen[1] + a.screen[2]) / 2 * size[1]];
          if (!(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id === "scene", [x, y]))) continue;
          await page.mouse.move(x, y);
          await page.clock.runFor(300);
          const s = await stats(page);
          tried++;
          // it shows its own, or the one of who stands right in front; the ones behind a house or a tree show none
          const own = s.tags.some(({ id }) => id === a.person);
          const inFront = !own && at(s.agents, ENGINEER).some((b) => b.person !== a.person && s.tags.some(({ id }) => id === b.person)
            && Math.abs(b.screen[0] * size[0] - x) < 15 && b.screen[1] * size[1] < y && b.screen[2] * size[1] > y - 5);
          if (own || inFront) shown++;
          expect(covering(s).length === 0, `bajo el puntero: ${covering(s)}`);
        }
        await page.mouse.move(2, size[1] - 2);
        await page.clock.runFor(300);
        expect(tried >= 2 && shown >= tried * (n > 12 ? 0.7 : 1), `bajo el puntero, ${shown} de ${tried} terminadas mostraron su etiqueta`);
        expect(steady(await stats(page)), `al sacar el puntero las etiquetas no volvieron: ${place(first)} -> ${place(await stats(page))}`);
        notes.push(`${n}: ${first.tags.length} etiquetas quietas 20 s, ${shown}/${tried} terminadas al señalarlas`);
      } finally { await context.close(); }
    }
    return notes.join("; ");
  },
  // AC22 (cadence and draw calls; the GPU is measured apart): persons ask for no frame and add no draw call.
  async "people.rest"(browser) {
    const read = async (n, reducedMotion) => {
      const { context, page } = await open(browser, `fixture=islas&personas=${n}`, { at: 76000, reducedMotion });
      try {
        await page.clock.runFor(60000); // the invented story takes a while to end
        const a = await stats(page);
        await page.clock.runFor(12000);
        const b = await stats(page);
        return { frames: b.frames - a.frames, calls: b.calls, bodies: b.agents.length };
      } finally { await context.close(); }
    };
    const one = await read(3), many = await read(30), most = await read(200);
    expect(many.bodies === one.bodies + 27, `${one.bodies} y ${many.bodies} cuerpos`);
    expect(Math.abs(one.frames - many.frames) <= 2, `cuadros en 12 s: ${one.frames} con 3, ${many.frames} con 30`);
    expect(Math.abs(one.frames - 12 * 12) <= 2, `${one.frames} cuadros en 12 s: no es el reposo con alguien caminando (ADR 0065)`);
    expect(one.calls === many.calls && one.calls === most.calls, `draw calls: ${one.calls}, ${many.calls}, ${most.calls}`);
    const still = await read(30, "reduce"), alone = await read(3, "reduce"); // the chat asks for one now and then
    expect(still.frames === alone.frames && still.frames <= 3, `con movimiento reducido, ${still.frames} cuadros en 12 s con 30 y ${alone.frames} con 3`);
    return `${one.frames} y ${many.frames} cuadros en 12 s con 3 y con 30; ${one.calls} draw calls con 3, 30 y 200; con movimiento reducido, ${still.frames} cuadros con 3 y con 30`;
  },
  // ADR 0065: who walks keeps the twelve of always; with nobody walking, or the characters still, the rest goes at eight.
  async "rest.walk"(browser) {
    const { context, page } = await open(browser, "fixture=islas&proyecto=lista", { at: 76000 });
    try {
      const work = (activity) => change(page, "fx-islas", helpers(2, () => ({ key: "software-engineer", label: "Engineer", team: "software", activity })));
      const rate = async (name, want, walking) => {
        await page.clock.runFor(20000);
        const a = await stats(page), steps = [];
        for (let i = 0, last = a; i < 625; i++) {
          await page.clock.runFor(16);
          const s = await stats(page);
          if (s.frames !== last.frames) steps.push(s.clocks.phase - last.clocks.phase);
          last = s;
        }
        const walk = a.agents.filter((x) => x.state === "walk").length, odd = steps.filter((d) => d !== 0 && Math.abs(d - 1 / want) > 1e-6); // 0: a sign asked for the same step again
        expect(walk > 0 === walking, `${name}: caminan ${walk}`);
        expect(Math.abs(steps.filter(Boolean).length - want * 10) <= 1 && steps.length <= want * 10 + 3 && !odd.length, `${name}: ${steps.length} cuadros en 10 s, pasos desparejos ${odd.slice(0, 5)}`);
        return `${name} ${steps.length}`;
      };
      await work("running");
      await page.clock.runFor(4000);
      await near(page, ENGINEER);
      // 24 is what is drawn while something happens, so a 12 is the rest; the invented story takes a while to end
      await page.evaluate(() => window.__aoScene.setAmbient(24, true));
      await page.clock.runFor(60000);
      const notes = [await rate("caminando", 12, true)];
      const key = (agents) => page.evaluate((v) => window.__aoScene.setMotion(v), { agents });
      await key(false);
      notes.push(await rate("con Personajes apagado", 8, true));
      await key(true);
      notes.push(await rate("otra vez caminando", 12, true));
      await work("completed");
      notes.push(await rate("ya nadie camina", 8, false));
      return `cuadros en 10 s: ${notes.join(", ")}`;
    } finally { await context.close(); }
  },
  // ADR 0065: whatever happens right after a frame of the rest is on screen at the next refresh, not at the next step.
  async "rest.wake"(browser) {
    const { context, page } = await open(browser, "fixture=islas&proyecto=lista", { at: 76000 });
    try {
      const own = (id, more) => ({ id, key: "general-purpose", label: "General purpose", team: "general", activity: "writing", ...more });
      const size = page.viewportSize(), middle = [Math.round(size.width / 2), Math.round(size.height / 2)];
      const sign = async () => page.evaluate(() => { const e = [...document.querySelectorAll(".voxel-label")].map((x) => x.getBoundingClientRect()).find((r) => r.width && r.left > 300 && r.right < innerWidth - 300 && r.top > 150 && r.bottom < innerHeight - 250); return e && [e.left + e.width / 2, e.top + e.height / 2]; });
      const cases = {
        clic: { ready: async () => { const p = await sign(); expect(p, "ningún cartel para tocar"); await page.mouse.move(...p); }, act: async () => { await page.mouse.down(); await page.mouse.up(); } },
        arrastre: { ready: async () => { await page.keyboard.press("Escape"); await page.mouse.move(...middle); }, act: async () => { await page.mouse.down({ button: "right" }); await page.mouse.move(middle[0] + 40, middle[1]); }, end: () => page.mouse.up({ button: "right" }) },
        llegada: { act: () => change(page, "fx-islas", [own("nuevo-1", { key: "rol-nuevo", label: "Rol nuevo" })], { spawned: [{ sessionId: "fx-islas", agentId: "nuevo-1", fromAgentId: "main" }] }) },
        "quién habla": { act: () => change(page, "fx-islas", [own("nuevo-2", { key: "software-engineer", label: "Engineer", team: "software" })]) },
      };
      const notes = [];
      await page.evaluate(() => window.__aoScene.setMotion({ agents: false })); // with somebody walking the wait is shorter
      await page.clock.runFor(60000); // the invented story takes a while to end
      for (const [name, { ready, act, end }] of Object.entries(cases)) {
        await ready?.();
        await page.clock.runFor(26000);
        // a frame of the rest was just drawn: the one before is far, and so is the next
        let last = (await stats(page)).frames, quiet = 0, tries = 0;
        for (;; tries++) {
          expect(tries < 2000, `${name}: no llegó al reposo`);
          await page.clock.runFor(4);
          const { frames } = await stats(page);
          if (frames !== last && quiet >= 100) break;
          quiet = frames === last ? quiet + 4 : 0;
          last = frames;
        }
        const before = (await stats(page)).frames;
        await act();
        await page.clock.runFor(16);
        const now = (await stats(page)).frames;
        notes.push(`${name} ${now - before}`);
        await end?.();
        expect(now > before, `${name}: sin cuadro en el siguiente refresco (${notes.join(", ")})`);
      }
      return `cuadros en los 16 ms siguientes: ${notes.join(", ")}`;
    } finally { await context.close(); }
  },
  // AC10 and AC20 (scene): a message is a packet with a bird that ends at the person it is for, whoever wrote it.
  async "message.lands"(browser) {
    const { context, page, errors } = await open(browser, "fixture=islas&personas=12", { at: 76000 });
    try {
      let s = await stats(page);
      const birds = (await stats(page)).events.total.messenger;
      const people = await worldPeople(page), arch = people.find(([id]) => id.includes("architect")), eng = people.filter(([id]) => id === ENGINEER), test = people.find(([id]) => id.includes("test-engineer"));
      const main = ["main", "main"], notes = [];
      const cases = [["Main a una persona", main, eng[4], "gold"], ["Main a otra", main, eng[9], "gold"], ["una persona a Main", eng[4], main, "violet"], ["entre roles", arch, eng[2], "gold"],
        ["en la misma isla", eng[1], eng[7], "gold"], ["a quien lo lanzó", test, eng[0], "violet"]];
      for (const [name, a, b, tone] of cases) {
        const before = await stats(page), rows = [];
        await page.evaluate(([x, y]) => window.__aoScene.relay({ kind: "message", fromAgentId: x[0], fromPersonId: x[1], toAgentId: y[0], toPersonId: y[1], atMs: Date.now() }), [a, b]);
        for (let t = 0; t < 1300; t += 25) {
          await page.clock.runFor(25);
          s = await stats(page);
          if (s.events.birds.length) rows.push({ bird: s.events.birds[0], tone: s.activeRelay?.tone });
        }
        const seat = s.agents.find((x) => x.person === b[1]), last = rows.at(-1)?.bird;
        expect(last && last.progress > 0.95, `${name}: sin ave`);
        expect(rows.every((r) => !r.tone || r.tone === tone), `${name}: ${rows[0].tone}`);
        // the seat of who walks is not where it is now: only the ones sitting are measured
        const off = (p) => Math.hypot(p[0] - seat.position[0], p[2] - seat.position[2]), d = off(last.land);
        // the last step on screen (1/12 s) may be a few blocks before the end of the flight
        if (seat.state === "sit") expect(d <= 0.5 && off(last.position) <= 9, `${name}: el vuelo termina a ${d.toFixed(1)} bloques, y el último paso a ${off(last.position).toFixed(1)}`);
        expect(last.position[1] > seat.position[1], `${name}: el ave termina bajo tierra`);
        expect(s.events.total.messenger === before.events.total.messenger + 1 && s.events.messengers === 0 && s.expansions === before.expansions, `${name}: ${JSON.stringify(s.events.total)}`);
        expect(s.routes.length === before.routes.length, `${name}: un puente nuevo`);
        await page.clock.runFor(1500);
        expect((await stats(page)).settled, `${name}: no termina`);
        notes.push(`${name} ${seat.state === "sit" ? d.toFixed(1) : "(camina)"}`);
      }
      // the same agents twice: nothing to draw
      await page.evaluate(([x]) => window.__aoScene.relay({ kind: "message", fromAgentId: x[0], fromPersonId: x[1], toAgentId: x[0], toPersonId: x[1], atMs: 0 }), [eng[1]]);
      expect((await stats(page)).events.total.messenger === birds + cases.length, "un mensaje a sí mismo");
      expect(!errors.length, errors.join("; "));
      return notes.join("; ");
    } finally { await context.close(); }
  },
  // AC20 (scene): a deduced relay is a dotted line along the bridges there are, without a bird, that ends with nothing left.
  async "message.relay"(browser) {
    const { context, page } = await open(browser, "fixture=islas&personas=12", { at: 76000 });
    try {
      const people = await worldPeople(page), eng = people.filter(([id]) => id === ENGINEER), test = people.find(([id]) => id.includes("test-engineer")), notes = [];
      for (const [name, a, b] of [["Test engineer → Engineer", test, eng[4]], ["en la misma isla", eng[3], eng[8]]]) {
        const before = await stats(page);
        await page.evaluate(([x, y]) => window.__aoScene.relay({ kind: "relay", fromAgentId: x[0], fromPersonId: x[1], toAgentId: y[0], toPersonId: y[1], atMs: Date.now() }), [a, b]);
        let most = 0, ends = null;
        for (let t = 0; t < 2300; t += 50) {
          await page.clock.runFor(50);
          const s = await stats(page);
          most = Math.max(most, s.events.dots);
          ends ??= s.events.lines[0]?.ends;
          expect(s.events.messengers === 0 && s.activeRelay === null && s.pulses === before.pulses && s.packets === before.packets, `${name}: lleva ave, luces o pulso`);
          expect(s.calls <= before.calls + 1, `${name}: ${s.calls} draw calls, antes ${before.calls}`);
        }
        expect(most >= 4, `${name}: ${most} puntos`);
        const s = await stats(page);
        for (const [i, [, id]] of [a, b].entries()) {
          const one = s.agents.find((x) => x.person === id);
          if (one.state === "sit") expect(Math.hypot(ends[i][0] - one.position[0], ends[i][2] - one.position[2]) < 0.5, `${name}: el trazo no llega a ${id}`);
        }
        expect(s.events.dots === 0 && s.events.lines.length === 0 && s.routes.length === before.routes.length, `${name}: queda algo`);
        notes.push(`${name}: hasta ${most} puntos a la vez`);
      }
      return `${notes.join("; ")}; sin ave, luces ni puentes nuevos`;
    } finally { await context.close(); }
  },
  // Without animation a message is the pulse of its island and a relay nothing; and opening the app flies nothing.
  async "message.still"(browser) {
    const { context, page } = await open(browser, "fixture=islas&personas=12&mensajes=1", { at: 0, reducedMotion: "reduce" });
    try {
      const s0 = await stats(page);
      expect(s0.events.total.messenger === 0 && s0.events.total.dotted === 0, "al abrir vuela algo");
      await page.clock.runFor(76000);
      const people = await worldPeople(page), eng = people.filter(([id]) => id === ENGINEER);
      const before = await stats(page);
      const send = (kind) => page.evaluate(([k, y]) => window.__aoScene.relay({ kind: k, fromAgentId: "main", fromPersonId: "main", toAgentId: y[0], toPersonId: y[1], atMs: 0 }), [kind, eng[4]]);
      await send("relay");
      expect((await stats(page)).pulses === before.pulses, "un relevo sin animación pulsa");
      await send("message");
      const s = await stats(page);
      expect(s.pulses === before.pulses + 1 && s.events.total.messenger === before.events.total.messenger, "un mensaje sin animación no pulsa");
      await page.clock.runFor(1000);
      expect((await stats(page)).settled, "no termina");
      return "0 aves al abrir; el mensaje pulsa, el relevo no se dibuja";
    } finally { await context.close(); }
  },
  // AC21 (scene): Codex shows one person per agent and no packet.
  async "people.codex"(browser) {
    const CX = "codex:00000000-0000-4000-8000-000000000001";
    const { context, page } = await open(browser, "fixture=islas&codex=1", { at: 76000 });
    try {
      await page.evaluate((id) => document.querySelector(`[data-fid="voxel-edge:${id}"]`).click(), CX);
      for (let i = 0; i < 20 && (await page.evaluate(() => window.__ao.world().sessionId)) !== CX; i++) await page.clock.runFor(500);
      await page.clock.runFor(6000);
      const engineers = (activities) => activities.map((activity, i) => ({ id: `cx-${i}`, key: "software-engineer", label: "Engineer", team: "software", activity }));
      await change(page, CX, engineers(["writing", "done", "reading", "waiting"]));
      await drawn(page);
      await page.clock.runFor(4000);
      const first = await stats(page), people = await worldPeople(page);
      expect(people.filter(([id]) => id === ENGINEER).length === 5 && people.length === 8, `personas de Codex: ${JSON.stringify(people)}`);
      expect(JSON.stringify(first.agents.map((a) => a.person).sort()) === JSON.stringify(people.map(([, id]) => id).sort()), `${first.agents.length} cuerpos para ${people.length} agentes`);
      // they finish, go back to work and wait, and one more arrives: nobody says that they wrote to each other
      for (const next of [["done", "writing", "done", "writing"], ["writing", "done", "writing", "done"], ["done", "done", "writing", "waiting", "writing"]]) {
        await change(page, CX, engineers(next));
        for (let i = 0; i < 12; i++) {
          await page.clock.runFor(250);
          const s = await stats(page);
          expect(s.events.messengers === 0 && s.activeRelay === null, "un paquete sin que nadie lo informe");
        }
      }
      const s = await stats(page);
      expect(at(s.agents, ENGINEER).length === 6, `${at(s.agents, ENGINEER).length} cuerpos`);
      expect(s.events.total.messenger === first.events.total.messenger && s.events.total.dotted === first.events.total.dotted, `paquetes inventados: ${JSON.stringify(first.events.total)} -> ${JSON.stringify(s.events.total)}`);
      return `${people.length} personas de Codex, y una más; ${s.events.total.messenger - first.events.total.messenger} paquetes en 3 cambios`;
    } finally { await context.close(); }
  },
  // the case of Alejo: Claude and two Codex launched through Orca
  "labels.lanzados": turning("lanzados", "fixture=islas&tarea=lanzados", 20000),
  "labels.equipos": turning("equipos", "fixture=equipos", 0),
  // AC26: at rest, with the islands floating, a sign follows its island and keeps its side.
  async "labels.still"(browser) {
    const { context, page } = await open(browser, "fixture=equipos", { size: [900, 600] });
    try {
      await page.clock.runFor(16000); // the first fifteen seconds are not the rest (ADR 0065)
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
      expect(Math.abs(last.frames - first.frames - 8 * 12) <= 2, `${last.frames - first.frames} cuadros en 12 s`);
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

  // AC13 and AC17 in any order: agents come, finish, go back to work and leave; the world and the signs say the same as the
  // data, nobody twice nor a ghost. TEST_PEOPLE_SEEDS=1,2 picks the orders
  async "people.random"(browser) {
    let changes = 0;
    for (const start of (process.env.TEST_PEOPLE_SEEDS ?? "1,2").split(",").map(Number)) {
      let seed = start * 7919 + 13, ids = 0;
      const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
      const { context, page, errors } = await open(browser, "fixture=islas&pose=overview&qa-ambient=0&proyecto=lista", { at: 1000 });
      const delta = (d) => page.evaluate((x) => window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [], ...x }), d);
      const agents = () => page.evaluate(() => window.__aoSessions().find((s) => s.id === "fx-islas").agents);
      try {
        const main = (await agents()).find((a) => a.id === "main");
        const roles = ["software-engineer", "software-test-engineer", "software-architect"];
        const log = [];
        for (let step = 1; step <= 60; step++) {
          const others = (await agents()).filter((a) => a.id !== "main"), one = others[rnd(Math.max(1, others.length))];
          const act = rnd(8), t = await page.evaluate(() => Date.now());
          if (act <= 2 || !one) {
            const role = roles[rnd(roles.length)], id = `z${++ids}`;
            await delta({ agentsUpserted: [["fx-islas", { ...main, id, parentId: "main", role: { ...main.role, key: role, label: role, team: "software", room: role }, activity: "running", activitySince: t, startedAt: t, lastActivityAt: t, spawnDepth: 1, skills: [] }]] });
            log.push(`+${id}`);
          } else if (act <= 5) {
            const done = act < 5;
            await delta({ agentsUpserted: [["fx-islas", { ...one, activity: done ? "done" : "writing", activitySince: t, lastActivityAt: t, ...(!done && { roundStartedAt: t }) }]] });
            log.push(`${done ? "termina" : "vuelve"} ${one.id}`);
          } else if (act === 6) {
            await delta({ agentsRemoved: [["fx-islas", one.id]] });
            log.push(`-${one.id}`);
          } else {
            await page.evaluate(() => window.__aoMinimize(true));
            await delta({ agentsRemoved: [["fx-islas", one.id]] });
            await page.evaluate(() => window.__aoMinimize(false));
            log.push(`minimizada -${one.id}`);
          }
          await page.clock.runFor(100 + rnd(3) * 400);
          await sleep(30);
          changes++;
          if (step % 12) continue;
          await page.clock.runFor(20_000);
          await sleep(200);
          await page.clock.runFor(1000);
          const want = (await agents()).filter((a) => a.id !== "main").map((a) => `${a.id} ${a.activity === "done" ? "done" : "work"}`).sort();
          const got = await page.evaluate(() => {
            const w = window.__ao.world();
            return {
              world: w.islands.flatMap((i) => i.people.filter((p) => !p.id.startsWith("@")).map((p) => `${p.id} ${p.mark}`)).sort(),
              bodies: window.__aoScene.stats().agents.map((a) => a.person).filter((p) => p !== "main" && !p.startsWith("@")).sort(),
              signs: w.islands.map((i) => [i.agentId, Math.min(24, i.people.length), document.querySelectorAll(`.voxel-label[data-agent-id="${i.agentId}"] .voxel-label-people i`).length]).filter(([, a, b]) => a !== b),
            };
          });
          const where = `semilla ${start}, paso ${step} (${log.slice(-8).join(", ")})`;
          expect(got.world.join() === want.join(), `${where}: datos ${want} y mundo ${got.world}`);
          expect(got.bodies.join() === want.map((x) => x.split(" ")[0]).sort().join(), `${where}: datos ${want} y cuerpos ${got.bodies}`);
          expect(!got.signs.length, `${where}: figuritas ${JSON.stringify(got.signs)}`);
        }
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    return `${changes} cambios`;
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
        const frames = watchFrames(browser);
        const note = await run(browser);
        expect(!frames.length, frames.join("; "));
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
