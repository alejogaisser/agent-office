#!/usr/bin/env node
// N2: the island card (AC3, AC6, AC8, AC9, AC11, AC12) on `vite dev` with a fake clock, `?fixture=islas`, 1280x800.
// The stub of `get_agent_card` lives in ui/src/dev/fixture.ts (a made-up plugin with N2-PLUGIN-SENTINEL; Architect and
// Engineer come from it, Test engineer has none and is the built-in). Local, like test:ambient: it is not part of the CI.
//
//   node scripts/test-card.mjs [case,case]        (or `npm run test:card [case,case]` from ui/)
//
// Cases: n2.open-label, n2.open-island, n2.drag-no-open, n2.shift-no-open, n2.right-no-open, n2.hub-no-open, n2.dblclick,
// n2.escape, n2.close-button, n2.session-switch, n2.prompt-lazy, n2.builtin, n2.main, n2.live, n2.privacy, n2.calls,
// n2.frames-rest, n2.frames-ambient, n2.cost, r5.retired, t4.agents, t4.warn, t4.foreign, t4.titles, t4.signs, t4.long (ADR 0040,
// `&flujo=`). Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
// Vite: reuses one answering on http://localhost:5173/ or starts one and stops it on exit. Playwright is resolved with
// createRequire from ui/ or from NODE_PATH (never run `playwright install`).
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const PORT = Number(process.env.TEST_CARD_PORT ?? 5173);
const base = `http://localhost:${PORT}`;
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

// --- vite (same block as test-ambient.mjs) ---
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
 * Every `description` and `target` of the fixture script (4+ chars) and its project paths: none may reach a card, but
 * for one thing: the `description` of an agent is its title, and it may be in the title of its own row.
 */
function fixtureSecrets() {
  const out = new Set(["C:/sim", "sim/islas", "N2-MAIN-PROMPT-SENTINEL"]);
  const titles = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if ((k === "description" || k === "target") && typeof x === "string" && x.length >= 4) (k === "description" && v.role ? titles : out).add(x);
        else walk(x);
      }
    }
  };
  for (const name of ["islas.ndjson", "islas-roles.ndjson"]) {
    for (const line of fs.readFileSync(path.join(repo, "ui", "src", "dev", name), "utf8").split("\n")) if (line.trim()) walk(JSON.parse(line));
  }
  return { never: [...out], titles: [...titles] };
}
const SECRETS = fixtureSecrets();

async function open(browser, { query = "", at = AT, finishScript = false, size = [1280, 800] } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.goto(`${base}/?fixture=islas&pose=overview${query}`);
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

const stats = (page) => page.evaluate(() => window.__aoScene.stats());
const card = (page) => page.evaluate(() => {
  const c = document.querySelector(".voxel-card");
  const rest = c?.cloneNode(true);
  rest?.querySelectorAll(".voxel-card__agent-title").forEach((e) => e.remove());
  return c ? { title: c.querySelector(".voxel-card__title")?.textContent ?? "", text: c.textContent ?? "", rest: rest.textContent, mark: c.dataset.mark, skills: [...c.querySelectorAll(".voxel-card__skill")].map((e) => e.textContent) } : null;
});

/** ADR 0040: the card of a role island of `&flujo=`: title, «Qué hace», the rows of its agents and what was asked of the plugin. */
async function flowCard(page, key) {
  await page.evaluate((k) => window.__aoCard.open(`role:${k}`), key);
  await page.clock.runFor(300);
  const openId = await page.evaluate(() => window.__aoCard.openId());
  expect(openId === `role:${key}`, `${key}: la ficha no abrió (abierta: ${openId})`);
  return page.evaluate(() => {
    const c = document.querySelector(".voxel-card");
    return {
      title: c.querySelector(".voxel-card__title").textContent,
      what: c.querySelector(".voxel-card__text").textContent,
      shown: !c.querySelector(".voxel-card__agents").closest(".voxel-card__sec").hidden,
      note: c.querySelector(".voxel-card__agents").previousElementSibling.textContent,
      // head, model and, only when the note does not say it, the launcher; the title of each line apart
      rows: [...c.querySelectorAll(".voxel-card__agent")].map((r) => [...r.querySelectorAll(".voxel-card__agent-head, .voxel-card__agent-model, .voxel-card__launcher")].map((e) => e.textContent)),
      tasks: [...c.querySelectorAll(".voxel-card__agent")].map((r) => r.querySelector(".voxel-card__agent-title")?.textContent ?? null),
      titleHeights: [...c.querySelectorAll(".voxel-card__agent-title")].map((e) => Math.round(e.getBoundingClientRect().height)),
      model: [...c.querySelectorAll(".voxel-card__sec")].find((e) => e.querySelector(".voxel-card__label").textContent === "Modelo").querySelector(".voxel-card__text").textContent,
      meta: c.querySelector(".voxel-card__meta").textContent,
      wide: Math.max(...[c, c.querySelector(".voxel-card__body")].map((e) => e.scrollWidth - e.clientWidth)),
      rest: (() => { const copy = c.cloneNode(true); copy.querySelectorAll(".voxel-card__agent-title").forEach((e) => e.remove()); return copy.textContent; })(),
      heights: [...c.querySelectorAll(".voxel-card__agent")].map((r) => Math.round(r.getBoundingClientRect().height)),
      warns: [...c.querySelectorAll(".voxel-card__warn")].map((e) => e.textContent),
      // everything drawn in the warning color, whatever its class
      yellow: (() => {
        const probe = c.appendChild(Object.assign(document.createElement("i"), { className: "voxel-card__warn" }));
        const warn = getComputedStyle(probe).color;
        probe.remove();
        return [...c.querySelectorAll("*")].filter((e) => getComputedStyle(e).color === warn).map((e) => e.textContent);
      })(),
      more: c.querySelector(".voxel-card__agents + .voxel-card__note:not([hidden])")?.textContent ?? "",
      asked: window.__aoFixture?.lastCard ?? null,
      text: c.textContent,
    };
  });
}

/** Center of the visible sign of an island, in page pixels. */
async function labelCenter(page, id) {
  const box = await page.evaluate((i) => {
    const l = document.querySelector(`.voxel-label[data-agent-id="${i}"]`);
    if (!l || l.style.visibility === "hidden" || l.style.display === "none") return null;
    const r = l.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }, id);
  expect(box, `el cartel de ${id} no está visible`);
  return box;
}

/** Center of the screen box of an island (`stats().screens`, fractions of the canvas). */
async function islandCenter(page, id) {
  const s = await stats(page);
  const i = s.screens.find((x) => x.id === id);
  expect(i, `${id} no está en screens`);
  const [x0, y0, x1, y1] = i.box;
  return [Math.round((x0 + x1) / 2 * 1280), Math.round((y0 + y1) / 2 * 800)];
}

/** A point of the canvas where a team hub is the nearest island and no sign is on top of it. */
async function hubPoint(page) {
  const p = await page.evaluate(() => {
    const labels = [...document.querySelectorAll(".voxel-label")].filter((l) => l.style.visibility !== "hidden" && l.style.display !== "none").map((l) => l.getBoundingClientRect());
    for (let y = 40; y < 760; y += 6) for (let x = 40; x < 1240; x += 6) {
      if (labels.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) continue;
      if (window.__aoScene.islandAt(x, y)?.startsWith("hub:")) return [x, y];
    }
    return null;
  });
  expect(p, "no hay ningún nudo de equipo en pantalla");
  return p;
}

const closeCard = async (page) => { await page.evaluate(() => document.querySelector(".voxel-card__close")?.click()); await page.clock.runFor(100); };
const settleCard = async (page) => { await page.clock.runFor(300); };
const frames = async (page) => (await stats(page)).frames;

async function click(page, [x, y], opts) {
  await page.mouse.move(x, y);
  await page.mouse.click(x, y, opts);
  await settleCard(page);
}

/** Fails when the card shows a path, an install path or any text of the fixture's agents. */
function privacy(c) {
  for (const bad of [":\\", "\\\\", "/Users/", "installPath", ...SECRETS.never]) expect(!c.text.includes(bad), `la ficha de ${c.title} contiene «${bad}»`);
  expect(typeof c.rest === "string" && SECRETS.titles.length > 0, "sin texto o sin títulos que revisar");
  for (const bad of SECRETS.titles) expect(!c.rest.includes(bad), `la ficha de ${c.title} contiene «${bad}» fuera del título de su renglón`);
}

const cases = {
  async "n2.open-label"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await click(page, await labelCenter(page, "role:software-architect"));
      const c = await card(page);
      expect(c && c.title.startsWith("Architect"), `ficha: ${JSON.stringify(c?.title)}`);
      privacy(c);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "n2.open-island"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await click(page, await labelCenter(page, "role:software-architect"));
      expect((await card(page))?.title.startsWith("Architect"), "no abrió la de Architect");
      await click(page, await islandCenter(page, "main"));
      const c = await card(page);
      expect(c && c.title === "Claude", `la ficha no cambió a Main: ${JSON.stringify(c?.title)}`);
    } finally { await context.close(); }
  },
  async "n2.drag-no-open"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const [x, y] = await islandCenter(page, "main");
      const before = (await stats(page)).camera.azimuth;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 6; i++) { await page.mouse.move(x + i * 5, y); await page.clock.runFor(16); }
      await page.mouse.up();
      await settleCard(page);
      expect(!(await card(page)), "un arrastre de 30 px abrió la ficha");
      const after = (await stats(page)).camera.azimuth;
      expect(Math.abs(after - before) > 0.01, `la cámara no giró (${before} -> ${after})`);
    } finally { await context.close(); }
  },
  async "n2.shift-no-open"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const p = await islandCenter(page, "main");
      await page.keyboard.down("Shift");
      await click(page, p);
      await page.keyboard.up("Shift");
      expect(!(await card(page)), "Shift+clic abrió la ficha");
    } finally { await context.close(); }
  },
  async "n2.right-no-open"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await click(page, await islandCenter(page, "main"), { button: "right" });
      expect(!(await card(page)), "el clic derecho abrió la ficha");
    } finally { await context.close(); }
  },
  async "n2.hub-no-open"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const p = await hubPoint(page);
      await click(page, p);
      expect(!(await card(page)), `un clic sobre el nudo en ${p} abrió la ficha`);
    } finally { await context.close(); }
  },
  async "n2.dblclick"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      const [x, y] = await islandCenter(page, "main");
      await page.mouse.move(x, y);
      await page.mouse.dblclick(x, y);
      await page.clock.runFor(2500);
      expect((await card(page))?.title === "Claude", "la ficha no quedó abierta");
      const mode = (await stats(page)).camera.mode;
      expect(mode === "island", `camera.mode=${mode}`);
    } finally { await context.close(); }
  },
  async "n2.escape"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await click(page, await islandCenter(page, "main"));
      expect(await card(page), "no abrió");
      await page.keyboard.press("Escape");
      await settleCard(page);
      expect(!(await card(page)), "Escape no cerró la ficha");
      const active = await page.evaluate(() => document.activeElement?.id);
      expect(active === "scene", `el foco quedó en ${active}`);
    } finally { await context.close(); }
  },
  async "n2.close-button"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await click(page, await islandCenter(page, "main"));
      expect(await card(page), "no abrió");
      await page.click(".voxel-card__close");
      await settleCard(page);
      expect(!(await card(page)), "«Cerrar» no cerró la ficha");
    } finally { await context.close(); }
  },
  async "n2.session-switch"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await click(page, await islandCenter(page, "main"));
      expect(await card(page), "no abrió");
      await page.evaluate(() => document.querySelector('[data-fid="voxel-pause"]')?.click());
      await page.clock.runFor(300);
      const picked = await page.evaluate(() => {
        const b = document.querySelector(".voxel-paused__select");
        if (!b) return false;
        b.click();
        return true;
      });
      expect(picked, "no hay una sesión en pausa para elegir");
      await page.clock.runFor(500);
      expect(!(await card(page)), "cambiar de sesión no cerró la ficha");
    } finally { await context.close(); }
  },
  async "n2.prompt-lazy"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.evaluate(() => window.__aoCard.open("role:software-architect"));
      await page.clock.runFor(300);
      const pre = await page.evaluate(() => document.querySelector(".voxel-card__prompt")?.textContent);
      expect(pre === "", `el <pre> no está vacío antes de desplegar: ${JSON.stringify(pre?.slice(0, 40))}`);
      await page.click(".voxel-card__summary");
      // the `toggle` event of <details> is a task of its own: poll in real time until the text is there
      for (let i = 0; i < 50 && !(await page.evaluate(() => document.querySelector(".voxel-card__prompt")?.textContent)); i++) await sleep(50);
      await page.clock.runFor(300);
      const text = await page.evaluate(() => document.querySelector(".voxel-card__prompt")?.textContent ?? "");
      expect(text.includes("N2-PLUGIN-SENTINEL"), "el prompt desplegado no trae el centinela del plugin");
      expect(!text.includes("N2-MAIN-PROMPT-SENTINEL"), "trae el prompt de Main");
      const c = await card(page);
      expect(c.text.includes("Recortado a 32 KB."), "falta el aviso de recorte");
      expect(c.text.includes("De fixture-agents 1.0.0, solo lectura."), "falta el origen del plugin");
    } finally { await context.close(); }
  },
  async "n2.builtin"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.evaluate(() => window.__aoCard.open("role:software-test-engineer"));
      await page.clock.runFor(300);
      const c = await card(page);
      expect(c && c.title.startsWith("Test engineer"), `ficha: ${JSON.stringify(c?.title)}`);
      expect(c.text.includes("No viene de un plugin: es un agente integrado de Claude Code o uno de usuario o de proyecto."), "falta el texto de integrado");
      expect(!(await page.evaluate(() => document.querySelector(".voxel-card__details") !== null)), "tiene sección Prompt");
      privacy(c);
    } finally { await context.close(); }
  },
  async "r5.retired"(browser) {
    // the retired agents of gaisser-agents 5.0.0 (fixture `&retirados=`): what the card says instead of a definition
    const intro = "Este agente se retiró del equipo. ";
    const skill = `${intro}Ahora es una skill.`;
    const reviewer = `${intro}Ahora lo cubre Code reviewer.`;
    const game = `${intro}Ahora es parte de la skill game-team.`;
    const missing = "No encontré su definición en los plugins instalados.";
    const installed = "Definicion de prueba de un agente retirado.";
    const retired = {
      "software-performance-reviewer": reviewer, "software-db-engineer": skill, "software-devops": skill,
      "software-diagrammer": skill, "software-docs-writer": skill, "product-spec": skill, "content-brand": skill,
      "content-writer": skill, "game-designer": game, "game-network-engineer": game, "game-programmer": game,
      "game-technical-artist": game,
    };
    const variants = [
      ["1", { ...retired, "software-nuevo": missing }],
      ["instalados", { "software-devops": installed, "game-programmer": installed }],
      ["ajeno", { "software-performance-reviewer": missing, "software-devops": missing, "game-programmer": missing }],
    ];
    for (const [query, wanted] of variants) {
      const { context, page, errors } = await open(browser, { query: `&qa-ambient=0&retirados=${query}` });
      try {
        for (const [key, text] of Object.entries(wanted)) {
          await page.evaluate((k) => window.__aoCard.open(`role:${k}`), key);
          await page.clock.runFor(300);
          // a card that does not open leaves the one before on screen: its text must not pass for this key
          const openId = await page.evaluate(() => window.__aoCard.openId());
          expect(openId === `role:${key}`, `${query} ${key}: la ficha no abrió (abierta: ${openId})`);
          // the first «Qué hace» paragraph of the card
          const what = await page.evaluate(() => document.querySelector(".voxel-card__text")?.textContent);
          expect(what === text, `${query} ${key}: ${JSON.stringify(what)}`);
        }
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "n2.main"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.evaluate(() => window.__aoCard.open("main"));
      await page.clock.runFor(300);
      const c = await card(page);
      expect(c && c.skills.join(",") === "claude-api,software-team", `skills de Main: ${JSON.stringify(c?.skills)}`);
      expect(c.text.includes("El agente principal de la sesión. No tiene definición en un plugin."), "falta el texto de Main");
      expect(!(await page.evaluate(() => document.querySelector(".voxel-card__details") !== null)), "Main tiene sección Prompt");
      privacy(c);
    } finally { await context.close(); }
  },
  async "n2.live"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.evaluate(() => window.__aoCard.open("role:software-architect"));
      await page.clock.runFor(300);
      const before = await card(page);
      expect(!before.skills.includes("n2-live"), "la skill aparece antes de tiempo");
      await page.click(".voxel-card__summary"); // an open prompt must survive the update
      await page.clock.runFor(6000); // the fixture's Architect calls the skill at 50 s
      const after = await card(page);
      expect(after && after.skills.includes("n2-live"), `la skill nueva no aparece: ${JSON.stringify(after?.skills)}`);
      expect(await page.evaluate(() => document.querySelector(".voxel-card__details")?.open === true), "el delta plegó el prompt");
    } finally { await context.close(); }
  },
  async "n2.privacy"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      for (const id of ["main", "role:software-architect", "role:software-engineer", "role:software-test-engineer"]) {
        await page.evaluate((i) => window.__aoCard.open(i), id);
        await page.clock.runFor(300);
        if (await page.evaluate(() => document.querySelector(".voxel-card__summary") !== null)) await page.click(".voxel-card__summary");
        await page.clock.runFor(300);
        const c = await card(page);
        expect(c, `${id}: no abrió`);
        privacy(c);
      }
    } finally { await context.close(); }
  },
  async "n2.calls"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      for (const id of ["role:software-architect", "role:software-engineer", "role:software-test-engineer"]) {
        await page.evaluate((i) => window.__aoCard.open(i), id);
        await page.clock.runFor(300);
      }
      const stub = () => page.evaluate(() => window.__aoFixture?.cardCalls ?? 0);
      expect((await stub()) === 3, `3 aperturas dieron ${await stub()} llamadas en el stub`);
      await page.clock.runFor(60000); // 60 s of fixture deltas with the card open
      const mark = await page.evaluate(() => window.__aoCard.fetches());
      expect((await stub()) === 3 && mark === 3, `tras 60 s de deltas: stub=${await stub()} ui=${mark}`);
    } finally { await context.close(); }
  },
  async "n2.frames-rest"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0", finishScript: true });
    try {
      await page.clock.runFor(2000);
      const f0 = await frames(page);
      await page.evaluate(() => window.__aoCard.open("role:software-architect"));
      await page.clock.runFor(1500);
      const f1 = await frames(page);
      expect(f1 - f0 <= 1, `abrir sumó ${f1 - f0} cuadros`);
      await page.clock.runFor(10000);
      const f2 = await frames(page);
      expect(f2 === f1, `10 s con la ficha abierta sumaron ${f2 - f1} cuadros`);
      await page.click(".voxel-card__close");
      await page.clock.runFor(1500);
      const f3 = await frames(page);
      expect(f3 - f2 <= 1, `cerrar sumó ${f3 - f2} cuadros`);
      return `abrir +${f1 - f0}, 10 s +${f2 - f1}, cerrar +${f3 - f2}`;
    } finally { await context.close(); }
  },
  async "n2.frames-ambient"(browser) {
    const { context, page } = await open(browser, { finishScript: true });
    try {
      await page.evaluate(() => window.__aoCard.open("role:software-architect"));
      await page.clock.runFor(15000);
      const f0 = await frames(page);
      await page.clock.runFor(30000);
      const d = (await frames(page)) - f0;
      expect(d >= 359 && d <= 361, `frames +${d} en 30 s con la ficha abierta (esperado 360 ± 1)`);
      return `frames +${d} en 30 s`;
    } finally { await context.close(); }
  },
  async "n2.cost"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0" });
    try {
      for (let i = 0; i < 20; i++) {
        await page.evaluate(() => window.__aoCard.open("role:software-architect"));
        await page.clock.runFor(200);
        await page.click(".voxel-card__summary");
        await page.clock.runFor(200);
        await closeCard(page);
      }
      await page.evaluate(() => window.__aoCard.open("role:software-architect"));
      await page.clock.runFor(60000); // deltas with the card open
      const t = await page.evaluate(() => window.__aoCard.timings());
      const max = (a) => Math.max(0, ...a);
      const warm = t.openMs.slice(1);
      expect(t.openMs[0] <= 12, `primera apertura ${t.openMs[0].toFixed(2)} ms (≤ 12)`);
      expect(max(warm) <= 4, `aperturas en caliente, máximo ${max(warm).toFixed(2)} ms (≤ 4)`);
      expect(max(t.updateMs) <= 2, `updateMs máximo ${max(t.updateMs).toFixed(2)} ms (≤ 2)`);
      expect(max(t.promptMs) <= 16, `promptMs máximo ${max(t.promptMs).toFixed(2)} ms (≤ 16)`);
      return `open frío ${t.openMs[0].toFixed(2)}, caliente máx ${max(warm).toFixed(2)}, arrive máx ${max(t.arriveMs).toFixed(2)}, update máx ${max(t.updateMs).toFixed(2)}, prompt máx ${max(t.promptMs).toFixed(2)} ms`;
    } finally { await context.close(); }
  },
};

// ---- ADR 0040 (AC36-AC39) on `&flujo=` of the fixture ----
Object.assign(cases, {
  async "t4.agents"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&flujo=1" });
    try {
      const launcher = (c) => c.rows.map((r) => r[2] ?? "-").join("|");
      // most were launched by Main: said once, the exception says its own
      const tester = await flowCard(page, "software-test-engineer");
      expect(tester.note === "Claude · Los lanzó Main, salvo donde se aclara", `mayoría: ${tester.note}`);
      expect(launcher(tester) === "-|-|Lo lanzó Engineer", `mayoría: ${JSON.stringify(tester.rows)}`);
      expect(tester.rows.map((r) => r[1]).join() === "sonnet-5-5,haiku-4-5,haiku-4-5", `modelos: ${JSON.stringify(tester.rows)}`);
      // a tie: nothing above, every line says who
      const tie = await flowCard(page, "software-architect");
      expect(tie.note === "Claude" && launcher(tie) === "Lo lanzó Main|Lo lanzó Engineer", `empate: ${tie.note} ${launcher(tie)}`);
      // a single agent
      const one = await flowCard(page, "software-engineer");
      expect(one.note === "Claude · Lo lanzó Main" && launcher(one) === "-", `un agente: ${one.note} ${launcher(one)}`);
      // unknown launcher
      const helper = await flowCard(page, "qa-tools:helper");
      expect(helper.note === "Claude" && launcher(helper) === "No sé quién lo lanzó", `desconocido: ${helper.note} ${launcher(helper)}`);
      expect(helper.rows[0][1] === "sin dato de modelo" && helper.more === "", `helper: ${JSON.stringify(helper)}`);
      // more than 8: the note speaks only for the lines shown
      const ext = await flowCard(page, "otro-plugin:tester");
      expect(ext.title === "Tester (otro-plugin) x10", `título: ${ext.title}`);
      expect(ext.rows.length === 8 && ext.more === "y 2 más", `filas ${ext.rows.length}, «${ext.more}»`);
      expect(ext.note === "Claude · A estos los lanzó Main, salvo donde se aclara", `más de 8: ${ext.note}`);
      expect(launcher(ext) === "-|No sé quién lo lanzó|Lo lanzó un agente que ya no está|Lo lanzó Engineer|-|-|-|-", `excepciones: ${launcher(ext)}`);
      expect(ext.rows[0][1] === "sin dato de modelo (pidió haiku)" && ext.rows[1][1] === "deepseek-chat", `modelos: ${ext.rows[0][1]} / ${ext.rows[1][1]}`);
      const times = ext.rows.map((r) => r[0].slice(0, 5));
      expect(times.join() === [...times].sort().reverse().join(), `orden: ${times}`);
      for (const c of [tester, tie, one, helper, ext]) {
        expect(c.shown, "la lista está oculta");
        privacy(c);
        expect(!/fl-|role:/.test(c.text), `un id en la ficha de ${c.title}`);
      }
      // one line without a title, two with it, and one more for the exception
      expect(tester.heights[1] <= 18 && tester.heights[0] > tester.heights[1], `renglones de Test engineer: ${tester.heights}`);
      expect(tester.heights[2] > tester.heights[0], `la excepción va debajo de su agente: ${tester.heights}`);
      await page.evaluate(() => window.__aoCard.open("main"));
      await page.clock.runFor(300);
      expect(await page.evaluate(() => document.querySelector(".voxel-card__agents").closest(".voxel-card__sec").offsetHeight === 0), "Main muestra la lista");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "t4.warn"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0&flujo=1" });
    try {
      // yellow is for two things only: another model than the asked one, and a launcher nobody knows
      const wanted = {
        "software-architect": [],
        "software-test-engineer": [],
        "software-engineer": ["Pidió opus, usó sonnet-5-5"],
        "qa-tools:helper": ["No sé quién lo lanzó"],
        "otro-plugin:tester": ["No sé quién lo lanzó", "Lo lanzó un agente que ya no está"],
      };
      for (const [key, warns] of Object.entries(wanted)) {
        const c = await flowCard(page, key);
        expect(JSON.stringify(c.warns) === JSON.stringify(warns), `${key}: ${JSON.stringify(c.warns)}`);
        expect(JSON.stringify(c.yellow) === JSON.stringify(warns), `${key}, en amarillo: ${JSON.stringify(c.yellow)}`);
      }
      const sign = (id) => page.evaluate((i) => document.querySelector(`.voxel-label[data-agent-id="role:${i}"] .voxel-label-meta`)?.textContent ?? "", id);
      expect((await sign("software-engineer")).endsWith("\nsonnet-5-5 ≠ pedido"), `cartel con diferencia: ${await sign("software-engineer")}`);
      for (const id of ["software-architect", "software-test-engineer", "otro-plugin:tester"]) {
        expect(!(await sign(id)).includes("≠"), `cartel sin diferencia: ${id}: ${await sign(id)}`);
      }
    } finally { await context.close(); }
  },
  async "t4.foreign"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0&flujo=1" });
    try {
      const found = await flowCard(page, "otro-plugin:tester");
      expect(JSON.stringify(found.asked) === '["otro-plugin","tester"]', `pidió ${JSON.stringify(found.asked)}`);
      expect(found.what === "Definicion de prueba del tester de otro plugin.", `qué hace: ${found.what}`);
      for (const [key, plugin, name] of [["otro-plugin:software-devops", "otro-plugin", "software-devops"], ["qa-tools:helper", "qa-tools", "helper"]]) {
        const c = await flowCard(page, key);
        expect(JSON.stringify(c.asked) === JSON.stringify([plugin, name]), `pidió ${JSON.stringify(c.asked)}`);
        expect(c.what === "No encontré su definición en los plugins instalados.", `${key}: ${c.what}`);
        expect(!c.text.includes("retiró"), `${key}: lo llama retirado`);
      }
    } finally { await context.close(); }
  },
  async "t4.titles"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&flujo=1&codex=1" });
    const logs = [];
    page.on("console", (m) => logs.push(m.text()));
    try {
      // the sign: an unnamed agent alone is called by its title, several keep the general name, the others their own
      const names = await page.evaluate(() => Object.fromEntries(window.__ao.world().islands.map((i) => [i.agentId.slice(5), i.name])));
      const wanted = { subagent: "Buscar dónde se arma el cartel", "general-purpose": "General x3", claude: "Claude (agente)", "software-test-engineer": "Test engineer x3", "software-engineer": "Engineer", "otro-plugin:tester": "Tester (otro-plugin) x10" };
      for (const [key, name] of Object.entries(wanted)) expect(names[key] === name, `cartel ${key}: ${names[key]}`);
      const solo = await flowCard(page, "subagent");
      expect(solo.title === "Buscar dónde se arma el cartel" && JSON.stringify(solo.tasks) === "[null]", `sin nombre: ${solo.title} ${JSON.stringify(solo.tasks)}`);
      const several = await flowCard(page, "general-purpose");
      expect(JSON.stringify(several.tasks) === JSON.stringify([null, "Medir el arranque de la app", "Revisar las dependencias"]), `varios: ${JSON.stringify(several.tasks)}`);
      const bare = await flowCard(page, "claude");
      expect(bare.title === "Claude (agente)" && JSON.stringify(bare.tasks) === "[null]", `sin título: ${bare.title}`);
      // «test engineer» only says the name again
      const testers = await flowCard(page, "software-test-engineer");
      expect(JSON.stringify(testers.tasks) === JSON.stringify(["Romper el recorte de nombres", null, "Probar la ficha en 900x600"]), `testers: ${JSON.stringify(testers.tasks)}`);
      const ext = await flowCard(page, "otro-plugin:tester");
      expect(ext.tasks[5] === null && ext.tasks[6] === "Revisar el módulo 4", `ajenos: ${JSON.stringify(ext.tasks)}`);
      expect([...ext.tasks[4]].length === 40 && ext.tasks[4].includes("…"), `título largo: ${ext.tasks[4]}`);
      // «Modelo» says what the header says, though the newest informed none
      expect(ext.meta.endsWith("\ndeepseek-chat") && ext.model === "deepseek-chat en uso", `modelo: ${JSON.stringify(ext.meta)} / ${ext.model}`);
      for (const c of [solo, several, testers, ext]) {
        expect(c.titleHeights.every((h) => h <= 18) && c.wide <= 0, `${c.title}: títulos ${c.titleHeights}, ancho ${c.wide}`);
        privacy(c);
      }
      // titles are on the signs and in the card: not in the corner, the arrows, the sessions, a tooltip nor the console
      const outside = await page.evaluate(() => [
        ...[...document.querySelectorAll(".voxel-corner, #edges, .voxel-sessions")].map((e) => e.outerHTML),
        ...[...document.querySelectorAll("[title], [aria-label]")].filter((e) => !e.closest(".voxel-label")).flatMap((e) => [e.getAttribute("title"), e.getAttribute("aria-label")]),
        document.title,
      ].join("\n"));
      for (const title of ["Buscar dónde", "Revisar las dep", "Romper el recorte", "Revisar el módulo", "Arreglar la flecha"]) {
        expect(!outside.includes(title) && !logs.some((l) => l.includes(title)), `«${title}» fuera del cartel y la ficha`);
      }
      // markup in a title is text, on the sign and in the card
      await page.evaluate(() => {
        const at = Date.now();
        window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: [], agentsRemoved: [], spawned: [], handoffs: [], agentsUpserted: [["fx-islas", {
          id: "fl-solo", parentId: "main", role: { key: "subagent", label: "Subagent", color: "#888", team: "general", room: "general-other", plugin: null },
          description: "<img src=x>\u202e <b>hola</b>", activity: "done", toolName: null, target: null, activitySince: at, startedAt: at, lastActivityAt: at,
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, partial: false }, model: null, skills: [], spawnDepth: 1, countedTenths: 100,
        }]] });
      });
      await page.clock.runFor(1000);
      const marked = await flowCard(page, "subagent");
      const dom = await page.evaluate(() => ({ tags: document.querySelectorAll(".voxel-card img, .voxel-card b, .voxel-label img, .voxel-label b").length, sign: document.querySelector('.voxel-label[data-agent-id="role:subagent"]')?.textContent ?? "" }));
      expect(marked.title === "<img src=x> <b>hola</b>" && dom.tags === 0 && dom.sign.includes(marked.title), `marcado: ${marked.title} ${JSON.stringify(dom)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "t4.signs"(browser) {
    // AC39: signs with model and long names cover no other sign and no panel, and none grows past a few lines
    const notes = [];
    for (const size of [[900, 600], [1280, 800]]) {
      for (const flow of ["", "&flujo=1", "&flujo=largo"]) {
        const { context, page, errors } = await open(browser, { query: `&qa-ambient=0${flow}`, size, finishScript: true });
        try {
          const out = await page.evaluate(() => {
            const rect = (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, id: e.dataset?.agentId ?? e.className }; };
            const labels = [...document.querySelectorAll(".voxel-label")].filter((l) => l.style.visibility !== "hidden" && l.style.display !== "none").map(rect);
            const panels = [...document.querySelectorAll(".voxel-corner, .voxel-tools, .voxel-sessions, button.voxel-edge, .voxel-dialog")].map(rect).filter((r) => r.w > 0);
            const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
            const bad = [];
            labels.forEach((a, i) => { for (const b of [...labels.slice(i + 1), ...panels]) if (hits(a, b)) bad.push(`${a.id}/${b.id}`); });
            const outside = labels.filter((r) => r.x < 0 || r.y < 0 || r.x + r.w > innerWidth || r.y + r.h > innerHeight).map((r) => r.id);
            return { bad, outside, labels: labels.length, tallest: Math.max(...labels.map((r) => r.h)), main: document.querySelector('.voxel-label[data-main="true"] .voxel-label-meta').textContent };
          });
          const where = `${size.join("x")}${flow}`;
          expect(!out.bad.length, `${where}: se tapan ${out.bad.join()}`);
          expect(!out.outside.length, `${where}: fuera de la ventana ${out.outside.join()}`);
          expect(out.tallest <= 100, `${where}: un cartel de ${out.tallest} px`);
          if (flow === "&flujo=1") expect(out.main.startsWith("Claude · opus-5-5\n"), `${where}: cartel central «${out.main}»`);
          notes.push(`${where}: ${out.labels} carteles, alto máx ${Math.round(out.tallest)}`);
          expect(!errors.length, errors.join("; "));
        } finally { await context.close(); }
      }
    }
    return notes.join("; ");
  },
  async "t4.long"(browser) {
    const { context, page } = await open(browser, { query: "&qa-ambient=0&flujo=largo", size: [900, 600] });
    try {
      const key = await page.evaluate(() => window.__ao.world().islands.find((i) => i.agentId.includes(":", 5)).agentId.slice(5));
      const c = await flowCard(page, key);
      expect(c.title.length >= 130 && c.rows[0][1].startsWith("Pidió haiku, usó "), `${c.title.length} ${JSON.stringify(c.rows)}`);
      // a title of 200 characters without a space: one line, in the row and on the sign of an unnamed one
      expect([...c.tasks[0]].length === 40 && c.titleHeights[0] <= 18, `título: ${c.tasks[0]} ${c.titleHeights}`);
      const solo = await page.evaluate(() => window.__ao.world().islands.find((i) => i.agentId === "role:subagent").name);
      expect([...solo].length === 40 && solo.includes("…"), `cartel sin nombre: ${solo}`);
      const box = await page.evaluate(() => {
        const card = document.querySelector(".voxel-card");
        const body = card.querySelector(".voxel-card__body");
        const r = card.getBoundingClientRect();
        return { wide: Math.max(card.scrollWidth - card.clientWidth, body.scrollWidth - body.clientWidth), right: r.right, bottom: r.bottom, body: body.clientHeight };
      });
      expect(box.wide <= 0 && box.right <= 900 && box.bottom <= 600 && box.body >= 100, `ficha: ${JSON.stringify(box)}`);
    } finally { await context.close(); }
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
      const browser = await playwright.chromium.launch();
      try {
        const note = await run(browser);
        console.log(`CHECK ${name} ok${note ? ` (${note})` : ""}`);
      } catch (error) {
        // the renderer of a shared machine can die on its own ("Target crashed"): a case gets 3 tries for that and nothing else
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
