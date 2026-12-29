#!/usr/bin/env node
// N8B-B2: Codex sessions next to Claude's (AC1-AC4, AC8, AC9, AC11, AC12) on `vite dev` with
// `?fixture=islas&codex=1` (ui/src/dev/fixture.ts). Start and fake clock as in test-edges.mjs; `b2.cost` runs on the
// real clock. Local, like test:edges: it is not part of the CI.
//
//   node scripts/test-codex-view.mjs [case,case]        (or `npm run test:codex-view [case,case]` from ui/)
//
// Cases: b2.switch, b2.badge, b2.card, b2.actions, b2.edges, b2.layout, b2.low, b2.hush, b2.rest, b2.cost (run it on a quiet
// machine), tool.unknown (ADR 0039: a tool nobody knows and a session without one).
// Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails. `b2.layout` writes PNGs to target/qa-b2/ (or
// TEST_CODEX_OUT). Port: TEST_CODEX_PORT (default 5173); it reuses a vite that answers there or starts one and stops
// it on exit. Playwright comes from ui/ or from NODE_PATH.
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { watchFrames } from "./frame-errors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const PORT = Number(process.env.TEST_CODEX_PORT ?? 5173);
const base = `http://localhost:${PORT}`;
const OUT = process.env.TEST_CODEX_OUT ?? path.join(repo, "target", "qa-b2");
const T0 = Date.parse("2026-12-17T12:00:00Z");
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

const CX = "codex:00000000-0000-4000-8000-000000000001";
const CX_PAUSED = "codex:00000000-0000-4000-8000-000000000002";
const CX_UUID = /00000000-0000-4000-8000/;
// `tool` as the contract has it (ADR 0039)
const CODEX = { id: "codex", label: "Codex", informs: ["status", "subagents", "tokens", "model"] };
const CLAUDE = { id: "claude", label: "Claude", informs: ["status", "model", "subagents", "tokens", "contextLimit", "steps", "waits", "story", "skills", "agentDefs", "answers"] };
const CODEX_AGENTS = "main,role:content-writer,role:software-engineer,role:subagent";

const stats = (page) => page.evaluate(() => window.__aoScene.stats());
const sessionId = (page) => page.evaluate(() => window.__ao.world()?.sessionId ?? null);
const calls = (page, cmd) => page.evaluate((c) => window.__aoCalls()[c] ?? 0, cmd);
const emit = (page, delta) => page.evaluate((d) => window.__aoDelta({
  sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [], ...d,
}), delta);
const agentIds = (page) => page.evaluate(() => {
  const w = window.__ao.world();
  return w ? [w.main, ...w.islands].map((i) => i.agentId).sort().join() : "";
});
const mainName = (page) => page.evaluate(() => window.__ao.world().main.name);
const corner = (page) => page.evaluate(() => document.querySelector(".voxel-corner__session").textContent);
const cardText = (page) => page.evaluate(() => document.querySelector(".voxel-card")?.textContent ?? null);

/** A header like the core's for a Codex session (invented); `over` patches it. Times come from the page's clock. */
async function header(page, over = {}) {
  const now = await page.evaluate(() => Date.now());
  return {
    id: CX, title: "SECRET-CODEX-TITLE", displayName: null, project: "islas", cwd: "", gitBranch: null, status: "working",
    wait: null, waitDetail: null, source: "mtime", tool: CODEX, startedAt: now - 60_000, lastActivityAt: now - 80_000,
    agents: [], archivedDone: 0, activeTeams: [], storyRev: 0, countedTenths: 420_000,
    context: { usedTokens: 84_000, limitTokens: null, percent: null, level: null }, ...over,
  };
}

/** Reduced motion by default (the app draws on demand, far fewer frames to render); the cases about motion ask for it. */
async function open(browser, { query = "&qa-ambient=0", size = [1280, 800], reducedMotion = "reduce" } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR", reducedMotion });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.goto(`${base}/?fixture=islas&codex=1&pose=overview${query}`);
  await ready(page);
  // the whole script: nothing else arrives on its own afterwards (the passing boxes are not waited for)
  await page.clock.fastForward(AFTER_SCRIPT);
  await page.clock.runFor(3000);
  await settle(page);
  return { context, page, errors };
}

async function ready(page) {
  const deadline = Date.now() + 60000;
  for (;;) {
    const state = await page.evaluate(() => {
      const s = window.__aoScene?.stats();
      if (s?.meshError) return { error: s.meshError };
      return window.__ao?.world?.()?.sessionId && s?.meshReady && window.__aoCard ? { ok: true } : null;
    }).catch(() => null);
    if (state?.error) throw new Check(`malla: ${state.error}`);
    if (state?.ok) break;
    if (Date.now() > deadline) throw new Check("la escena no cargó en 60 s");
    await sleep(50);
  }
  await page.evaluate(() => document.fonts.ready.then(() => true));
}

async function settle(page) {
  for (let i = 0; i < 60; i++) {
    const s = await stats(page);
    if (s.settled && s.travel.phase === "idle") return;
    await page.clock.runFor(500);
  }
  throw new Check("la escena no se asentó");
}

const click = async (page, selector) => {
  const found = await page.evaluate((s) => { const e = document.querySelector(s); e?.click(); return e !== null; }, selector);
  expect(found, `no está ${selector}`);
  await page.clock.runFor(300);
};
const goArrow = async (page, id) => { await click(page, `[data-fid="voxel-edge:${id}"]`); await settle(page); };
const key = async (page, combo) => { await page.focus("#scene"); await page.keyboard.press(combo); await page.clock.runFor(300); await settle(page); };
const closeCard = async (page) => { await page.evaluate(() => document.querySelector(".voxel-card__close")?.click()); await page.clock.runFor(300); };

/** A point of the canvas (no HUD on top) whose nearest island is `id` (or starts with it, for «hub:»). */
async function islandPoint(page, id) {
  const p = await page.evaluate((wanted) => {
    for (let y = 40; y < innerHeight - 40; y += 6) for (let x = 40; x < innerWidth - 40; x += 6) {
      if (document.elementFromPoint(x, y)?.tagName !== "CANVAS") continue;
      const hit = window.__aoScene.islandAt(x, y);
      if (hit !== null && (wanted.endsWith(":") ? hit.startsWith(wanted) : hit === wanted)) return [x, y];
    }
    return null;
  }, id);
  expect(p, `${id} no está en pantalla`);
  return p;
}

/** Everything a reader or a screen reader can get from the page's text. */
const readable = (page) => page.evaluate(() => [
  document.body.textContent,
  ...[...document.querySelectorAll("[title], [aria-label]")].flatMap((e) => [e.getAttribute("title"), e.getAttribute("aria-label")]),
].join("\n"));
/** The titles of the fixture's Codex subagents (fixture.ts): signs, notices of the edge, chat and card only. */
const AGENT_TITLES = ["Revisar el importador", "Escribir la guía", "Buscar la fuga de memoria"];
const WHERE = { left: "a la izquierda", right: "a la derecha", top: "arriba", bottom: "abajo" };
const DOING = { ask: "espera respuesta", work: "trabaja", wait: "inactivo", done: "terminó" };
const AWAY_MARK = { ask: "!", work: "●", wait: "○", done: "✓" }, AWAY_ARROW = { left: "←", right: "→", top: "↑", bottom: "↓" };
/**
 * ADR 0066: a notice says the names of its islands, that may be the title of an agent, and nothing else: each one word by word, with the
 * names of the signs of this page. A hidden one says nothing. Gives how many carry the title of an agent.
 */
async function awayNotices(page, where) {
  const { notices, groups, names } = await page.evaluate(() => ({
    notices: [...document.querySelectorAll(".voxel-away")].map((e) => ({ side: e.dataset.side, hidden: e.hidden, state: e.dataset.state ?? null, text: e.textContent,
      title: e.getAttribute("title"), aria: e.getAttribute("aria-label") })),
    groups: Object.fromEntries(window.__aoScene.stats().away.groups.map((g) => [g.side, g])),
    names: Object.fromEntries([...document.querySelectorAll(".voxel-label")].map((e) => [e.dataset.agentId, e.querySelector(".voxel-label-title").textContent])),
  }));
  expect(notices.length === 4, `${where}: ${notices.length} avisos de borde`);
  let titled = 0;
  for (const { side, hidden, state, text, title, aria } of notices) {
    const at = `${where}: el aviso de ${side}`;
    if (hidden) {
      expect(text === AWAY_ARROW[side] && !title && !aria, `${at} está oculto y conserva «${text}», «${title}», «${aria}»`);
      continue;
    }
    const group = groups[side];
    expect(group?.ids.length > 0 && state === group.state, `${at} está a la vista sin islas, o dice ${state}`);
    const own = group.ids.map((id) => (id.startsWith("hub:") ? `Nudo ${id.slice(4)}` : names[id]));
    expect(own.every(Boolean), `${at}: ${group.ids} no tienen todas su cartel`);
    const says = own.length === 1 ? `Ir a ${own[0]}, ${WHERE[side]}: ${DOING[state]}`
      : `Ir a ${own.length} islas, ${WHERE[side]}: ${own.slice(0, -1).join(", ")} y ${own.at(-1)}. Al menos una ${DOING[state]}`;
    const shows = `${AWAY_ARROW[side]}${AWAY_MARK[state]}${own.length === 1 ? own[0] : `${own.length} islas`}`;
    expect(text === shows && title === says && aria === says, `${at} dice «${text}», «${title}», «${aria}», y tenía que decir «${shows}», «${says}»`);
    if (AGENT_TITLES.some((t) => says.includes(t))) titled++;
  }
  return titled;
}
/** The three states of the notices: none, over the sky, none, and the same again. They say and take the same, and nothing is left behind. */
async function noticesComeBack(page, where) {
  const sky = async () => {
    await page.evaluate(() => {
      const { area } = window.__aoScene.stats().camera;
      window.__aoScene.look({ target: [area.maxX + 300, 0, area.maxZ + 300], azimuth: 45, elevation: 35, distance: 60 });
    });
    await page.clock.runFor(1000);
    expect(await privacy(page, `${where}, mirando el cielo`) > 0, `${where}: ningún aviso lleva el título de un agente, no prueba nada`);
    return page.evaluate(() => JSON.stringify([...document.querySelectorAll(".voxel-away:not([hidden])")].map((e) => [e.dataset.side, e.dataset.count, e.textContent, e.offsetWidth, e.offsetHeight])));
  };
  const home = async () => {
    await key(page, "Home");
    await page.clock.runFor(2000);
    await privacy(page, `${where}, vista general`);
    expect(await page.evaluate(() => document.querySelectorAll(".voxel-away[hidden]").length) > 0, `${where}: ningún aviso se ocultó`);
  };
  await home();
  const first = await sky();
  await home();
  const again = await sky();
  expect(first === again, `${where}: al volver un aviso dice o mide otra cosa: ${first} y ${again}`);
  await home();
}
/** Gives how many notices of the edge carry the title of an agent. */
async function privacy(page, where) {
  const text = await readable(page);
  expect(!text.includes("SECRET"), `${where}: un texto secreto en pantalla`);
  expect(!CX_UUID.test(text), `${where}: un uuid en pantalla`);
  const outside = await page.evaluate(() => [
    ...[...document.querySelectorAll(".voxel-corner, #edges, .voxel-sessions, .voxel-slot, .voxel-paused")].map((e) => e.outerHTML),
    ...[...document.querySelectorAll("[title], [aria-label]")].filter((e) => !e.closest(".voxel-label") && !e.matches(".voxel-away")).flatMap((e) => [e.getAttribute("title"), e.getAttribute("aria-label")]),
  ].join("\n"));
  expect(!AGENT_TITLES.some((t) => outside.includes(t)), `${where}: el título de un agente fuera del cartel, el aviso de borde, el chat o la ficha`);
  return awayNotices(page, where);
}

const badges = (page) => page.evaluate(() => [...document.querySelectorAll(".voxel-edge:not(.voxel-edge--more)")].map((b) => {
  const tool = b.querySelector(".voxel-edge__tool");
  const r = tool?.getBoundingClientRect();
  return { id: b.dataset.fid.replace("voxel-edge:", ""), text: tool?.textContent ?? null, aria: b.getAttribute("aria-label"),
    box: r ? [r.x, r.y, r.width, r.height].map(Math.round).join() : null };
}));
const toolOf = (id) => (id.startsWith("codex:") ? "Codex" : "Claude"); // the fixture's ids
function checkBadges(list, where) {
  expect(list.length > 0, `${where}: no hay flechas`);
  for (const b of list) {
    expect(b.text === toolOf(b.id), `${where}: ${b.id} dice «${b.text}»`);
    expect(b.aria.endsWith(` · ${toolOf(b.id)}`), `${where}: aria-label «${b.aria}»`);
  }
}

const cases = {
  async "b2.switch"(browser) {
    const { context, page, errors } = await open(browser);
    try {
      expect((await sessionId(page)) === "fx-islas", `sesión de partida: ${await sessionId(page)}`);
      const claude = await agentIds(page);
      expect((await mainName(page)) === "Claude", `Main: ${await mainName(page)}`);
      const inCodex = async (how) => {
        expect((await sessionId(page)) === CX, `${how}: sesión ${await sessionId(page)}`);
        expect((await agentIds(page)) === CODEX_AGENTS, `${how}: agentes ${await agentIds(page)}`);
        expect((await mainName(page)) === "Codex", `${how}: Main ${await mainName(page)}`);
      };
      const inClaude = async (how) => {
        expect((await sessionId(page)) === "fx-islas", `${how}: sesión ${await sessionId(page)}`);
        expect((await agentIds(page)) === claude, `${how}: agentes ${await agentIds(page)}`);
        expect((await mainName(page)) === "Claude", `${how}: Main ${await mainName(page)}`);
      };
      await goArrow(page, CX);
      await inCodex("flecha");
      const picked = [];
      for (const id of ["main", "hub:", "role:content-writer"]) {
        await key(page, "Home");
        const [x, y] = await islandPoint(page, id);
        await page.mouse.dblclick(x, y);
        await page.clock.runFor(1500);
        await settle(page);
        const selected = (await stats(page)).camera.selectedIsland;
        expect(id === "hub:" ? selected?.startsWith("hub:") : selected === id, `doble clic en ${id} eligió ${selected}`);
        picked.push(selected);
        await closeCard(page);
      }
      await key(page, "Home");
      await goArrow(page, "fx-islas");
      await inClaude("flecha de vuelta");
      await key(page, "Control+ArrowRight");
      await inCodex("Ctrl+→");
      await key(page, "Control+ArrowLeft");
      await inClaude("Ctrl+←");
      expect(!errors.length, errors.join("; "));
      return picked.join(", ");
    } finally { await context.close(); }
  },
  async "b2.badge"(browser) {
    const { context, page, errors } = await open(browser, { query: "&sessions=6&qa-ambient=0", reducedMotion: "no-preference" });
    try {
      expect((await corner(page)).startsWith("Claude · "), `esquina: ${await corner(page)}`);
      checkBadges(await badges(page), "Claude elegida");
      await privacy(page, "Claude elegida");
      await click(page, '[data-fid="voxel-pause"]');
      const small = await page.evaluate(() => [...document.querySelectorAll("#voxel-paused .voxel-paused__select")].map((b) => [b.dataset.fid.replace("voxel-paused-select:", ""), b.querySelector("small").textContent]));
      expect(small.some(([id]) => id === CX_PAUSED) && small.some(([id]) => id === "fx-pausa"), `«Pausa»: ${JSON.stringify(small)}`);
      for (const [id, meta] of small) expect(meta.startsWith(`${toolOf(id)} · en pausa`), `«Pausa» de ${id}: ${meta}`);

      await page.emulateMedia({ forcedColors: "active" });
      const forced = await page.evaluate(() => [...document.querySelectorAll(".voxel-edge__tool")].every((t) => {
        const s = getComputedStyle(t);
        const r = t.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && s.visibility === "visible" && s.display !== "none" && s.color !== getComputedStyle(t.closest("button")).backgroundColor;
      }));
      expect(forced, "con forcedColors un distintivo no se ve");
      await page.emulateMedia({ forcedColors: "none" });
      const css = fs.readFileSync(path.join(repo, "ui", "src", "styles.css"), "utf8");
      const block = css.slice(css.indexOf("/* N8B-B2")).replace(/\/\*[\s\S]*?\*\//g, "");
      expect(block.includes(".voxel-edge__tool") && !/codex|claude|data-(tool|source|provider)/i.test(block), "el bloque CSS distingue herramientas");

      // a trip: the badges do not change while the camera flies, and a right drag (pan) leaves them where they are
      await click(page, `[data-fid="voxel-edge:${CX}"]`);
      expect((await stats(page)).travel.phase !== "idle", "no hubo viaje");
      const during = [];
      for (let i = 0; i < 40 && (await stats(page)).travel.phase !== "idle"; i++) {
        during.push(JSON.stringify(await badges(page)));
        await page.clock.runFor(100);
      }
      await settle(page);
      during.push(JSON.stringify(await badges(page)));
      expect(during.length > 2 && new Set(during).size === 1, `los distintivos cambiaron durante el viaje (${new Set(during).size} de ${during.length})`);
      expect((await corner(page)).startsWith("Codex · "), `esquina: ${await corner(page)}`);
      checkBadges(await badges(page), "Codex elegida");
      const before = JSON.stringify(await badges(page));
      await page.mouse.move(640, 300);
      await page.mouse.down({ button: "right" });
      for (let i = 1; i <= 8; i++) {
        await page.mouse.move(640 - 15 * i, 300 + 5 * i);
        await page.clock.runFor(16);
        expect(JSON.stringify(await badges(page)) === before, "los distintivos cambiaron con el arrastre");
      }
      await page.mouse.up({ button: "right" });
      await privacy(page, "Codex elegida");
      await noticesComeBack(page, "Codex elegida");

      const ids = await page.evaluate(() => ["fx-islas", "fx-pausa", "fx-extra-1", "fx-extra-2", "fx-extra-3", "fx-extra-4"]);
      await emit(page, { sessionsRemoved: [...ids, CX, CX_PAUSED] });
      await page.clock.runFor(500);
      expect((await corner(page)) === "Sin sesión", `esquina sin sesiones: ${await corner(page)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "b2.card"(browser) {
    const { context, page, errors } = await open(browser);
    try {
      await goArrow(page, CX);
      const fetches = await page.evaluate(() => window.__aoCard.fetches());
      const asked = await calls(page, "get_agent_card");
      const notes = [];
      const sections = () => page.evaluate(() => ({
        title: document.querySelector(".voxel-card__title")?.textContent,
        texts: [...document.querySelectorAll(".voxel-card__text")].map((p) => p.textContent),
        skills: document.querySelector(".voxel-card__skills")?.textContent,
        prompt: document.querySelector(".voxel-card__details") !== null,
      }));
      for (const [id, what, model] of [
        ["role:software-engineer", "Codex no trae la definición de sus agentes.", "gpt-5.1-codex-mini en uso"],
        ["role:subagent", "Codex no trae la definición de sus agentes.", "Sin dato todavía"],
        ["main", "El agente principal de la sesión.", "gpt-5.1-codex en uso"],
      ]) {
        await page.evaluate((i) => window.__aoCard.open(i), id);
        await page.clock.runFor(500);
        const s = await sections();
        expect(s.texts[0] === what && s.texts[1] === model, `${id}: ${JSON.stringify(s)}`);
        expect(s.skills === "Codex no informa skills" && !s.prompt, `${id}: ${JSON.stringify(s)}`);
        expect(id !== "main" || s.title === "Codex", `título de Main: ${s.title}`);
        // the unnamed one is called by its title; the Engineer keeps its name and says its title in the row
        const task = await page.evaluate(() => document.querySelector(".voxel-card__agent-title")?.textContent ?? null);
        if (id === "role:subagent") expect(s.title === "Buscar la fuga de memoria" && task === null, `${id}: ${s.title} / ${task}`);
        if (id === "role:software-engineer") expect(s.title === "Engineer" && task === "Revisar el importador", `${id}: ${s.title} / ${task}`);
        const text = await cardText(page);
        expect(!/Claude Code|plugin|Ver prompt/i.test(text), `${id}: ${text}`);
        notes.push(`${id}: ${s.title}`);
        await closeCard(page);
      }
      // pan, then pick the island on screen again: the same card
      await key(page, "Home");
      let [x, y] = await islandPoint(page, "role:software-engineer");
      await page.mouse.click(x, y);
      await page.clock.runFor(500);
      const first = await cardText(page);
      expect(first, "el clic en la isla no abrió la ficha");
      await closeCard(page);
      await page.clock.runFor(1000);
      await key(page, "Shift+ArrowRight");
      [x, y] = await islandPoint(page, "role:software-engineer");
      await page.mouse.click(x, y);
      await page.clock.runFor(500);
      expect((await cardText(page)) === first, `la ficha cambió tras panear: ${await cardText(page)}`);
      expect((await page.evaluate(() => window.__aoCard.fetches())) === fetches, "la ficha de Codex pidió una definición");
      expect((await calls(page, "get_agent_card")) === asked, "se llamó get_agent_card");
      await privacy(page, "ficha");
      await closeCard(page);
      await noticesComeBack(page, "sin la ficha");
      [x, y] = await islandPoint(page, "role:software-engineer");
      await page.mouse.click(x, y);
      await page.clock.runFor(500);

      // the selected session closes with the card open: it shows the next one's island and asks for its definition
      await emit(page, { sessionsRemoved: [CX] });
      await page.clock.runFor(1000);
      expect((await sessionId(page)) === "fx-islas", `quedó en ${await sessionId(page)}`);
      const next = await cardText(page);
      expect(next && !next.includes("Codex") && !next.includes("Leyendo el plugin"), `ficha tras cerrarse la sesión: ${next}`);
      expect((await page.evaluate(() => window.__aoCard.fetches())) === fetches + 1, "no pidió la definición de la isla de Claude");
      expect(!errors.length, errors.join("; "));
      return notes.join("; ");
    } finally { await context.close(); }
  },
  async "b2.actions"(browser) {
    const { context, page, errors } = await open(browser);
    try {
      await goArrow(page, CX);
      const forbidden = () => page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.textContent).filter((t) => /Ir a Claude|Aprobar|Rechazar/.test(t)));
      expect((await forbidden()).length === 0, `botones: ${await forbidden()}`);

      // history: a fixed text, and no get_story on Codex deltas
      await click(page, "#voxel-history-toggle");
      const empty = () => page.evaluate(() => document.querySelector(".voxel-history:not([hidden]) .voxel-history__list")?.textContent ?? null);
      expect((await empty()) === "Codex no informa historial", `historial: ${await empty()}`);
      const stories = await calls(page, "get_story");
      for (let i = 0; i < 5; i++) {
        await emit(page, { sessionsUpserted: [await header(page, { countedTenths: 430_000 + i * 20_000 })] });
        await page.clock.runFor(200);
      }
      expect((await calls(page, "get_story")) === stories, `get_story +${(await calls(page, "get_story")) - stories}`);
      expect((await empty()) === "Codex no informa historial", `historial tras los deltas: ${await empty()}`);
      await click(page, "#voxel-history-toggle");

      // an invented permission wait: no dialog, nothing in «Te esperan»
      const noticed = () => page.evaluate(() => document.getElementById("notices")?.textContent ?? "");
      const before = await noticed(); // the live region may still say something about a Claude session
      const wait = { status: "waiting", wait: { reason: "permission", since: await page.evaluate(() => Date.now()) }, waitDetail: { kind: "tool", tool: "SECRET-TOOL", command: null, target: null, truncated: false } };
      await emit(page, { sessionsUpserted: [await header(page, wait)] });
      await page.clock.runFor(1000);
      const after = { dialog: await page.evaluate(() => document.querySelector(".voxel-dialog--wait") !== null), notices: await noticed() };
      expect(!after.dialog && after.notices === before, `espera de Codex: ${JSON.stringify([before, after])}`);
      expect((await forbidden()).length === 0, `botones con la espera: ${await forbidden()}`);
      await privacy(page, "espera inventada");
      await emit(page, { sessionsUpserted: [await header(page)] });

      // «Dar por terminada»: refused first, then done
      await click(page, '[data-fid="voxel-pause"]');
      const dismissable = () => page.evaluate(() => [...document.querySelectorAll(".voxel-paused__dismiss")].map((b) => b.dataset.fid.replace("voxel-dismiss:", "")).sort().join());
      // fx-islas too: its turn ended with the script
      expect((await dismissable()) === [CX_PAUSED, "fx-islas", "fx-pausa"].join(), `en pausa: ${await dismissable()}`);
      await page.evaluate((id) => window.__aoRefuse.push(id), CX_PAUSED);
      await click(page, `[data-fid="voxel-dismiss:${CX_PAUSED}"]`);
      await page.clock.runFor(500);
      const said = await page.evaluate(() => [document.querySelector(".voxel-chat__status").textContent, document.querySelector(".voxel-dialog__name")?.textContent]);
      expect(said[0] === "Codex: No se pudo dar por terminada: volvió a trabajar." && said[1] === "Codex", `chat: ${said}`);
      expect((await dismissable()).includes(CX_PAUSED), "rechazada y se fue igual");
      await page.evaluate(() => window.__aoRefuse.splice(0));
      const asked = await calls(page, "dismiss_session");
      await click(page, `[data-fid="voxel-dismiss:${CX_PAUSED}"]`);
      await page.clock.runFor(1000);
      expect((await calls(page, "dismiss_session")) === asked + 1, "no llamó a dismiss_session");
      expect((await dismissable()) === "fx-islas,fx-pausa", `sigue en «Pausa»: ${await dismissable()}`);
      expect(!(await badges(page)).some((b) => b.id === CX_PAUSED), "sigue en las flechas");
      expect((await sessionId(page)) === CX, `el mundo quedó en ${await sessionId(page)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "b2.edges"(browser) {
    const { context, page, errors } = await open(browser);
    try {
      // a stale session has no arrow
      await emit(page, { sessionsUpserted: [await header(page, { stale: "quiet" })] });
      await page.clock.runFor(500);
      expect(!(await badges(page)).some((b) => b.id === CX), "una sesión stale tiene flecha");
      await emit(page, { sessionsUpserted: [await header(page)] });
      await page.clock.runFor(500);

      // the selected Codex session goes away: another one by today's rule, none of its islands left
      await goArrow(page, CX);
      await emit(page, { sessionsRemoved: [CX] });
      await page.clock.runFor(500);
      await settle(page);
      expect((await sessionId(page)) === "fx-islas", `quedó en ${await sessionId(page)}`);
      expect(!(await agentIds(page)).includes("content-writer"), `islas: ${await agentIds(page)}`);
      const islands = (await stats(page)).screens.map((s) => s.id);
      expect(!islands.some((i) => /content-writer|role:subagent/.test(i)), `quedan islas de Codex: ${islands}`);

      // only Codex: the world is drawn
      await emit(page, { sessionsUpserted: [await header(page)], agentsUpserted: [[CX, {
        id: "main", parentId: null, role: { key: "main", label: "Main", color: "", team: null, room: "boss" }, description: null,
        activity: "thinking", toolName: null, target: null, activitySince: T0, startedAt: T0, lastActivityAt: T0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false }, model: null, spawnDepth: 0,
      }]] });
      await emit(page, { sessionsRemoved: ["fx-islas", "fx-pausa"] });
      await page.clock.runFor(500);
      await settle(page);
      const s = await stats(page);
      expect((await sessionId(page)) === CX && s.meshReady && s.screens.some((x) => x.id === "main"), `solo Codex: ${await sessionId(page)}`);

      await emit(page, { sessionsRemoved: [CX, CX_PAUSED] });
      await page.clock.runFor(500);
      const none = await page.evaluate(() => ({ text: document.getElementById("empty").textContent, hidden: document.getElementById("empty").hidden }));
      expect(!none.hidden && none.text === "No hay sesiones abiertas. Abrí Claude Code, Codex, OpenCode o Antigravity en un proyecto y aparece acá.", JSON.stringify(none));
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "b2.layout"(browser) {
    fs.mkdirSync(OUT, { recursive: true });
    const notes = [];
    for (const size of [[1280, 800], [900, 600]]) {
      for (const sky of ["dia", "atardecer"]) {
        const skyQuery = sky === "dia" ? "" : "&sky=atardecer";
        // `limites=ok`: the corner at its tallest; 10 sessions give 3 arrows a side and «+N»
        const { context, page, errors } = await open(browser, { query: `&sessions=8&limites=ok&qa-ambient=0${skyQuery}`, size });
        try {
          const tag = `${size[0]}x${size[1]} ${sky}`;
          const shot = (name) => page.screenshot({ path: path.join(OUT, `b2-${name}-${size[0]}x${size[1]}-${sky}.png`), animations: "disabled" });
          const verify = async (state) => {
            const where = `${tag} ${state}`;
            const b = await page.evaluate(() => {
              const rect = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height }; };
              const all = (sel) => [...document.querySelectorAll(sel)].map(rect).filter((r) => r.w > 0 && r.h > 0);
              return {
                edges: all(".voxel-edge"),
                hud: [...all(".voxel-corner"), ...all(".voxel-tools"), ...all(".voxel-sessions"), ...all(".voxel-card"), ...all(".voxel-history:not([hidden])")],
                sides: ["left", "right"].map((s) => document.querySelectorAll(`.voxel-edges--${s} .voxel-edge:not(.voxel-edge--more)`).length),
                more: document.querySelectorAll(".voxel-edge--more").length,
                clipped: [...document.querySelectorAll(".voxel-edge__tool")].filter((t) => {
                  const r = t.getBoundingClientRect(), o = t.closest("button").getBoundingClientRect();
                  return t.scrollWidth > t.clientWidth || !r.width || r.left < o.left || r.right > o.right || r.bottom > o.bottom || o.left < 0 || o.right > innerWidth;
                }).length,
              };
            });
            const hits = (x, y) => x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
            expect(b.sides.join() === "3,3" && b.more > 0, `${where}: flechas ${b.sides}, «+N» ${b.more}`);
            expect(b.clipped === 0, `${where}: ${b.clipped} distintivos cortados`);
            b.edges.forEach((e, i) => {
              expect(!b.hud.some((h) => hits(e, h)), `${where}: una flecha corta el HUD`);
              expect(!b.edges.slice(i + 1).some((o) => hits(e, o)), `${where}: dos flechas se cortan`);
            });
          };
          for (const tool of ["claude", "codex"]) {
            if (tool === "codex") await goArrow(page, CX);
            await verify(tool);
            await shot(tool);
            await page.evaluate(() => window.__aoCard.open("main"));
            await page.clock.runFor(500);
            await verify(`${tool} con ficha`);
            if (tool === "codex") await shot("ficha-codex");
            await closeCard(page);
            await click(page, "#voxel-history-toggle");
            await verify(`${tool} con historial`);
            await click(page, "#voxel-history-toggle");
          }
          await click(page, '[data-fid="voxel-pause"]');
          await page.clock.runFor(500);
          await shot("pausa");
          expect(!errors.length, errors.join("; "));
          notes.push(tag);
        } finally { await context.close(); }
      }
    }
    return `${notes.join(", ")}; PNG en ${path.relative(repo, OUT)}`;
  },
  /** Low windows: every arrow stays inside the window. */
  async "b2.low"(browser) {
    const notes = [];
    for (const size of [[640, 400], [900, 500], [1280, 560]]) {
      const { context, page } = await open(browser, { query: "&sessions=8&limites=ok&qa-ambient=0", size });
      try {
        const inside = async (state) => {
          const out = await page.evaluate(() => [...document.querySelectorAll(".voxel-edge")].map((e) => e.getBoundingClientRect())
            .filter((r) => r.width > 0 && (r.top < 0 || r.left < 0 || r.right > innerWidth || r.bottom > innerHeight)).length);
          expect(out === 0, `${size.join("x")} ${state}: ${out} flechas fuera de la ventana`);
        };
        await inside("base");
        await goArrow(page, CX);
        await inside("Codex");
        await page.evaluate(() => window.__aoCard.open("main"));
        await page.clock.runFor(500);
        await inside("con ficha");
        await click(page, "#voxel-history-toggle");
        await inside("con ficha e historial");
        notes.push(size.join("x"));
      } finally { await context.close(); }
    }
    return notes.join(", ");
  },
  /** Another session: the queued lines go away, the answer to the user's own action stays. Twins in «Pausa» differ. */
  async "b2.hush"(browser) {
    const { context, page } = await open(browser);
    try {
      await page.clock.runFor(60000); // the lines of the script end
      const TWIN = "codex:00000000-0000-4000-8000-0000000000aa";
      const now = await page.evaluate(() => Date.now());
      const wait = { reason: "finished", since: now - 120_000 };
      const paused = { status: "waiting", wait, project: "gemela" };
      await emit(page, { sessionsUpserted: [await header(page, { ...paused, id: CX_PAUSED, startedAt: now - 900_000 }), await header(page, { ...paused, id: TWIN, startedAt: now - 800_000 })] });
      await click(page, '[data-fid="voxel-pause"]');
      const metas = await page.evaluate((ids) => ids.map((id) => document.querySelector(`[data-fid="voxel-dismiss:${id}"]`)?.parentElement.textContent), [CX_PAUSED, TWIN]);
      expect(metas[0] && metas[1] && metas[0] !== metas[1], `filas gemelas: ${metas}`);
      await page.evaluate((id) => window.__aoRefuse.push(id), CX_PAUSED);
      await click(page, `[data-fid="voxel-dismiss:${CX_PAUSED}"]`);
      const said = () => page.evaluate(() => document.querySelector(".voxel-dialog")?.textContent ?? "");
      expect((await said()).includes("No se pudo dar por terminada"), `caja: ${await said()}`);
      await click(page, `[data-fid="voxel-edge:${CX}"]`);
      expect((await sessionId(page)) === CX, "no cambió de sesión");
      expect((await said()).includes("No se pudo dar por terminada"), "el aviso se perdió al cambiar de sesión");
    } finally { await context.close(); }
  },
  async "b2.rest"(browser) {
    const { context, page } = await open(browser);
    try {
      await goArrow(page, CX);
      // the script of the Claude session left lines queued: they must not play over this one
      expect(!(await page.$(".voxel-dialog")), "habla la sesión anterior");
      await page.clock.runFor(2000);
      await settle(page);
      const f0 = (await stats(page)).frames;
      await page.clock.runFor(30000);
      const d = (await stats(page)).frames - f0;
      expect(d === 0, `frames +${d} en 30 s con Codex elegida y qa-ambient=0`);
      return `frames +${d} en 30 s`;
    } finally { await context.close(); }
  },
  /** AC5 and AC8: the corner, the arrow, «Pausa», the central island, the card and the history say its label, never another. */
  async "tool.unknown"(browser) {
    fs.mkdirSync(OUT, { recursive: true });
    const notes = [];
    const agent = (id, key, label, model) => ({
      id, parentId: id === "main" ? null : "main", role: { key, label, color: "", team: null, room: id === "main" ? "boss" : key },
      description: null, activity: "writing", toolName: null, target: null, activitySince: T0, startedAt: T0, lastActivityAt: T0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false }, model, spawnDepth: id === "main" ? 0 : 1,
    });
    for (const size of [[1280, 800], [900, 600]]) {
      for (const [id, tool, label, state] of [
        ["opencode:qa", { id: "opencode", label: "OpenCode", informs: ["subagents", "model"] }, "OpenCode", "sin dato de estado"],
        ["fx-sin-tool", undefined, "Herramienta sin identificar", "trabajando"],
      ]) {
        const { context, page, errors } = await open(browser, { size });
        try {
          const where = `${size.join("x")} ${label}`;
          const shot = (name) => page.screenshot({ path: path.join(OUT, `tool-${tool?.id ?? "sin"}-${name}-${size.join("x")}.png`), animations: "disabled" });
          const says = (text, what) => {
            expect(text !== null && !/Claude|Codex/.test(text), `${where}, ${what}: «${text}»`);
          };
          const head = (over) => header(page, { id, tool, project: "otra-ia", storyRev: undefined, context: null, ...over });
          await emit(page, {
            sessionsUpserted: [await head()],
            agentsUpserted: [[id, agent("main", "main", "Main", "deepseek-chat")], [id, agent("s1", "explore", "Explore", "qwen3:8b")]],
          });
          await page.clock.runFor(500);

          const arrow = (await badges(page)).find((b) => b.id === id);
          expect(arrow?.text === label && arrow.aria.endsWith(` · ${label}`), `${where}: flecha ${JSON.stringify(arrow)}`);
          says(arrow.aria, "aria de la flecha");
          expect(arrow.aria.includes(`: ${state} · `), `${where}: estado «${arrow.aria}»`);
          await shot("flecha");
          const boxes = await page.evaluate(() => [...document.querySelectorAll(".voxel-edge__tool")].filter((t) => {
            const r = t.getBoundingClientRect(), o = t.closest("button").getBoundingClientRect();
            return !r.width || r.left < o.left || r.right > o.right || r.bottom > o.bottom || o.left < 0 || o.right > innerWidth;
          }).map((t) => t.textContent));
          expect(!boxes.length, `${where}: distintivos fuera de su flecha: ${boxes}`);

          await goArrow(page, id);
          const line = await corner(page);
          expect(line.startsWith(`${label} · `), `${where}: esquina «${line}»`);
          const lines = await page.evaluate(() => [...document.querySelectorAll(".voxel-corner > :not([hidden])")].map((e) => e.textContent));
          says(await page.evaluate(() => [document.querySelector(".voxel-corner__session"), document.querySelector(".voxel-corner__session").nextElementSibling]
            .map((e) => e.textContent).join(" | ")), "esquina");
          // without tokens the line is left out; nothing is filled in
          expect(lines.some((t) => /tokens/.test(t)) === (tool === undefined), `${where}: esquina ${JSON.stringify(lines)}`);
          expect((await mainName(page)) === label, `${where}: isla central ${await mainName(page)}`);
          const signs = await page.evaluate(() => [...document.querySelectorAll(".voxel-label")].map((e) => e.getAttribute("aria-label")));
          says(signs.join(" | "), "carteles");
          if (tool) expect(signs.length > 0 && signs.every((t) => !/trabajando|En ejecución|Escribiendo/i.test(t)), `${where}: carteles ${signs}`);

          const fetches = await page.evaluate(() => window.__aoCard.fetches());
          for (const [island, model] of [["main", "deepseek-chat en uso"], ["role:explore", "qwen3:8b en uso"]]) {
            await page.evaluate((i) => window.__aoCard.open(i), island);
            await page.clock.runFor(500);
            const text = await cardText(page);
            says(text, `ficha de ${island}`);
            expect(text.includes(model), `${where}: ficha de ${island} sin el modelo: ${text}`);
            if (island === "main") expect((await page.evaluate(() => document.querySelector(".voxel-card__title").textContent)) === label, `${where}: título ${text}`);
            if (tool) expect(text.includes(`${label} no informa skills`) && text.includes("sin dato de tokens"), `${where}: ${text}`);
            if (tool && island !== "main") expect(text.includes(`${label} no trae la definición de sus agentes.`), `${where}: ${text}`);
            await shot(`ficha-${island === "main" ? "main" : "agente"}`);
            await closeCard(page);
          }
          if (tool) expect((await page.evaluate(() => window.__aoCard.fetches())) === fetches, `${where}: pidió una definición`);

          await click(page, "#voxel-history-toggle");
          const history = await page.evaluate(() => document.querySelector(".voxel-history:not([hidden])")?.textContent ?? null);
          says(history, "historial");
          if (tool) expect(history.includes(`${label} no informa historial`), `${where}: historial «${history}»`);
          await shot("historial");
          await click(page, "#voxel-history-toggle");

          await emit(page, { sessionsUpserted: [await head({ status: "waiting", wait: { reason: "finished", since: T0 } })] });
          await page.clock.runFor(500);
          await click(page, '[data-fid="voxel-pause"]');
          const meta = await page.evaluate((i) => document.querySelector(`[data-fid="voxel-paused-select:${i}"] small`)?.textContent ?? null, id);
          expect(meta?.startsWith(`${label} · en pausa`), `${where}: «Pausa» «${meta}»`);
          says(meta, "«Pausa»");
          await shot("pausa");

          // a tool that informs waits but does not answer from the app: the question, without buttons
          if (tool) {
            const waits = { ...tool, informs: ["status", "waits"] };
            const waitDetail = { kind: "questions", questions: [{ question: "¿Sigo?", header: null, multiSelect: false, options: [{ label: "Sí", description: null }] }] };
            await emit(page, { sessionsUpserted: [await head({ tool: waits, status: "waiting", wait: { reason: "question", since: T0 + 1 }, waitDetail })] });
            await page.clock.runFor(1000);
            const dialog = await page.evaluate(() => {
              const d = document.querySelector(".voxel-dialog--wait");
              return d && { text: d.textContent, buttons: [...d.querySelectorAll("button")].map((b) => b.textContent) };
            });
            expect(dialog?.text.includes("¿Sigo?") && !/Claude|Solo lectura/.test(dialog.text), `${where}: diálogo ${JSON.stringify(dialog)}`);
            expect(!dialog.buttons.some((b) => /Claude|Aprobar|Rechazar|Sí/.test(b)), `${where}: botones ${dialog.buttons}`);
            await shot("espera");
          }
          expect(!errors.length, errors.join("; "));
          notes.push(where);
        } finally { await context.close(); }
      }
    }
    return notes.join(", ");
  },
  /** Real clock: 6 sessions, a Claude one and a Codex one with the same agents, 3 alternated runs of 100 deltas. */
  async "b2.cost"(browser) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    try {
      const page = await context.newPage();
      await page.goto(`${base}/?fixture=islas&codex=1&sessions=4&pose=overview&qa-ambient=0`);
      await ready(page);
      await sleep(AFTER_SCRIPT);
      const costCx = "codex:00000000-0000-4000-8000-000000000009";
      const roles = [["main", "main", "Main", null], ["a1", "software-engineer", "Engineer", "software"], ["a2", "content-writer", "Writer", "content"], ["a3", "subagent", "Subagent", null]];
      const agent = ([id, k, label, team], activity, tenths) => ({
        id, parentId: id === "main" ? null : "main", role: { key: k, label, color: "", team, room: id === "main" ? "boss" : k },
        description: null, activity, toolName: null, target: null, activitySince: Date.now(), startedAt: Date.now() - 60_000,
        lastActivityAt: Date.now(), tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false },
        model: null, spawnDepth: id === "main" ? 0 : 1, countedTenths: tenths,
      });
      await emit(page, { sessionsRemoved: ["fx-extra-1", "fx-extra-2"] });
      const sessions = {};
      for (const [tool, id] of [["claude", "fx-cost"], ["codex", costCx]]) {
        sessions[tool] = await header(page, { id, project: `costo-${tool}`, tool: tool === "codex" ? CODEX : CLAUDE, startedAt: Date.now() + 3_600_000 });
        await emit(page, { sessionsUpserted: [sessions[tool]], agentsUpserted: roles.map((r) => [id, agent(r, "writing", 1000)]) });
      }
      const max = { claude: 0, codex: 0 };
      for (let run = 0; run < 3; run++) {
        for (const tool of ["claude", "codex"]) {
          const { id } = sessions[tool];
          // the nearest arrow of that side, until the wanted session is the selected one
          for (let i = 0; i < 12 && (await sessionId(page)) !== id; i++) {
            const arrow = await page.$(`[data-fid="voxel-edge:${id}"]`);
            if (arrow) await arrow.click();
            else await page.evaluate(() => document.querySelector(".voxel-edges--right .voxel-edge")?.click());
            await sleep(3000);
          }
          expect((await sessionId(page)) === id, `no se pudo elegir ${tool}`);
          const from = await page.evaluate(() => window.__ao.deltaMs().length);
          for (let i = 0; i < 100; i++) {
            await emit(page, {
              sessionsUpserted: [{ ...sessions[tool], countedTenths: 1000 * (run * 100 + i) }],
              agentsUpserted: [[id, agent(roles[1 + (i % 3)], i % 2 ? "writing" : "reading", 1000 * (run * 100 + i))]],
            });
            await sleep(100);
          }
          const ms = await page.evaluate((n) => window.__ao.deltaMs().slice(n), from);
          max[tool] = Math.max(max[tool], ...ms);
        }
      }
      const note = `máximo Claude ${max.claude.toFixed(2)} ms, Codex ${max.codex.toFixed(2)} ms`;
      expect(max.codex <= max.claude + 1 && max.codex <= 8, note);
      return note;
    } finally { await context.close(); }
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
      const browser = await playwright.chromium.launch({ args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] }); // the GPU, or each case takes minutes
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
