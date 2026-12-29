#!/usr/bin/env node
// N2: the island card (AC3, AC6, AC8, AC9, AC11, AC12) on `vite dev` with a fake clock, `?fixture=islas`, 1280x800.
// The stub of `get_agent_card` lives in ui/src/dev/fixture.ts (a made-up plugin with N2-PLUGIN-SENTINEL; Architect and
// Engineer come from it, Test engineer has none and is the built-in). Local, like test:ambient: it is not part of the CI.
//
//   node scripts/test-card.mjs [case,case]        (or `npm run test:card [case,case]` from ui/)
//
// Cases: n2.open-label, n2.open-island, n2.drag-no-open, n2.shift-no-open, n2.right-no-open, n2.hub-no-open, n2.dblclick,
// n2.escape, n2.close-button, n2.session-switch, n2.prompt-lazy, n2.builtin, n2.main, n2.live, n2.privacy, n2.calls,
// n2.frames-rest, n2.frames-ambient, n2.cost, r5.retired, e2.persons, e2.person, e2.codex, e2.messages, e2.pick, e2.notice,
// n2.focus-on-close, n2.layer-opener, n2.notices, n2.minute, load.retry, options.focus, history.instant
// (ADR 0041, 0043, 0046), t4.agents, t4.warn, t4.foreign, t4.titles, t4.signs, t4.long (ADR 0040,
// `&flujo=`), p6.relay, p6.parallel, p6.launched, p6.card, p6.room, p6.sight, p6.perms, p6.keep, p6.asker, p6.history,
// p6.dismiss, p6.back (ADR 0038, `&tarea=`), project.list, project.perms, project.more, project.history, project.guard,
// project.names, project.hidden, project.resize, project.tall, project.full (ADR 0038, `&proyecto=`), perm.first, perm.params,
// perm.focus (what is approved was in sight; the last two leave PNGs in TEST_CARD_OUT, if it is given), perm.touch, perm.random (
// the same by finger, and with random orders of events: TEST_CARD_SEEDS=1,2,3 picks them), perm.shift, perm.resize, perm.blur, perm.same,
// perm.lines, perm.moves, perm.waits, perm.pick, perm.fit, perm.read, perm.pages, perm.gesture, perm.tab, perm.tiny, perm.notice, perm.foot (buttons that move by themselves, another window on top, one request that changes its state, and what does not fit in sight;
// `project.full` uses the GPU and writes its PNGs to target/qa-t9/, or TEST_CARD_OUT). TEST_CARD_GPU=1: GPU in every case.
// Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
// Port: TEST_CARD_PORT (default 5173); it reuses a vite that answers there or starts one and stops it on exit. Playwright is resolved with
// createRequire from ui/ or from NODE_PATH (never run `playwright install`).
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { watchFrames } from "./frame-errors.mjs";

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

/** Changes the size of the window and waits until the page hears of it: with GPU, a long task can hold that event for 400 ms. */
async function resizeHeard(page, width, height) {
  await page.evaluate(() => { window.__heard = new Promise((r) => addEventListener("resize", () => r(true), { once: true })); });
  await page.setViewportSize({ width, height });
  const heard = await Promise.race([page.evaluate(() => window.__heard), sleep(10000)]);
  expect(heard, `la página no se enteró del cambio a ${width}x${height}`);
}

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

async function open(browser, { query = "", at = AT, finishScript = false, size = [1280, 800], still = false, pose = "&pose=overview" } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.goto(`${base}/?fixture=islas${pose}${query}`);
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
  // `still`: as the app opened, without its clock having moved
  if (still) return { context, page, errors };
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

// ADR 0038: the scenes of `&tarea=`. fx-islas is Claude; TASK_CX and TASK_OTHER share its task.
const TASK = "task:00000000000000aa";
const TASK_CX = "codex:00000000-0000-4000-8000-0000000000a1";
const TASK_OTHER = "fx-otra";
const taskPage = (browser, kind, o = {}) => open(browser, { size: o.size, at: o.at, pose: o.pose, query: `&qa-ambient=0&tarea=${kind}${o.query ?? ""}` });
/** The person asks for the overview with the keyboard, and waits until nothing moves. */
const goHome = async (page) => {
  await page.focus("#scene");
  await page.keyboard.press("Home");
  await page.clock.runFor(500);
  for (let i = 0; i < 40 && !(await stats(page)).settled; i++) await page.clock.runFor(500);
  expect((await stats(page)).settled, "la escena no se asentó al volver a la vista general");
};
/** What the page says of the task: the corner, the signs (also the ones out of the frame), the box and where each island is. */
const taskView = async (page) => ({
  ...await page.evaluate(() => {
    return {
      world: window.__ao.world().sessionId,
      trail: document.querySelector(".voxel-corner__trail").textContent,
      signs: Object.fromEntries([...document.querySelectorAll(".voxel-label")].map((l) => [l.dataset.agentId, l.textContent])),
      said: document.querySelector(".voxel-dialog--live")?.textContent ?? "",
      arrows: [...document.querySelectorAll("[data-fid^='voxel-edge:']")].map((e) => e.dataset.fid.slice(11)).join(), // «Sim Pausa» is another task
    };
  }),
  ...await page.evaluate(() => {
    const s = window.__aoScene.stats();
    return { swaps: s.travel.swaps, at: Object.fromEntries(s.recipes.map((r) => [r.agentId, [r.x, r.z]])) };
  }),
});
/** What the card of an island says of the task: the title of its section and its lines. */
const placeOf = async (page, id) => {
  await page.evaluate((i) => window.__aoCard.open(i), id);
  await page.clock.runFor(300);
  return page.evaluate(() => {
    const c = document.querySelector(".voxel-card");
    const sec = [...c.querySelectorAll(".voxel-card__sec")].find((e) => ["Recorrido", "Origen"].includes(e.querySelector(".voxel-card__label")?.textContent) && !e.hidden);
    const body = c.querySelector(".voxel-card__body");
    return {
      id: window.__aoCard.openId(), label: sec?.querySelector(".voxel-card__label").textContent ?? null,
      legs: [...(sec?.querySelectorAll(".voxel-card__leg") ?? [])].map((l) => l.textContent),
      notes: [...(sec?.querySelectorAll(".voxel-card__note, .voxel-card__text") ?? [])].map((l) => l.textContent),
      wide: Math.max(c.scrollWidth - c.clientWidth, body.scrollWidth - body.clientWidth), text: c.textContent,
    };
  });
};
/** No id, path nor own text of a session reaches the page (nor its tooltips). */
const taskPrivacy = async (page, where) => {
  const text = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll("[title], [aria-label]")].flatMap((e) => [e.title, e.getAttribute("aria-label")])].join("\n"));
  for (const x of [TASK, TASK_CX, "fx-islas", "fx-otra", "fx-antes", "00000000-0000", "proj:", "SECRET-TASK-TITLE", ...SECRETS.never]) expect(!text.includes(x), `${where}: se ve «${x}»`);
};
/** AC18 and AC23: the island of a session is in the frame, with its sign, and no panel is over the middle of it. */
const inSight = async (page, id, panels = ".voxel-corner, .voxel-tools, .voxel-sessions button, button.voxel-edge, .voxel-dialog") => {
  const s = await stats(page);
  const box = s.screens.find((x) => x.id === id)?.box;
  expect(box, `${id} no está en la escena`);
  const why = await page.evaluate(([i, [x0, y0, x1, y1], over]) => {
    const l = document.querySelector(`.voxel-label[data-agent-id="${i}"]`);
    if (!l || l.style.visibility === "hidden" || l.style.display === "none") return "sin cartel";
    const [x, y] = [(x0 + x1) / 2 * innerWidth, (y0 + y1) / 2 * innerHeight];
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return "fuera del cuadro";
    const panel = [...document.querySelectorAll(over)].find((e) => {
      const r = e.getBoundingClientRect();
      return x > r.left && x < r.right && y > r.top && y < r.bottom;
    });
    return panel ? `tapada por ${panel.className}` : null;
  }, [id, box, panels]);
  expect(why === null, `la isla ${id}: ${why} (${box})`);
};
/** The commands of the kind `cmd` that the window sent, in order. */
const sentOf = (page, cmd) => page.evaluate((c) => window.__aoSent().filter(([x]) => x === c).map(([, args]) => args), cmd);

// ADR 0038: the scenes of `&proyecto=`. fx-islas is «quota-relevo» of the repository «agent-office».
const REPO = "proj:00000000000000cc";
const REPO_TWIN = "proj:00000000000000dd";
const IN_REPO = ["task:00000000000000c0", "task:00000000000000c1", "task:00000000000000c2"];
const [HOME_TASK, ORCA_TASK, FIX_TASK] = IN_REPO;
const projectPage = (browser, kind, o = {}) => open(browser, { size: o.size, at: o.at ?? 1000, still: o.still, query: `&qa-ambient=0&proyecto=${kind}${o.query ?? ""}` });
/** A question of the session that the script never changes, to be answered from the app. */
const askQuestion = (page, id) => page.evaluate((i) => {
  const questions = [{ question: "¿Sigo con la demo?", header: null, multiSelect: false, options: [{ label: "Sí", description: null }, { label: "No", description: null }] }];
  window.__aoHolds([]);
  const s = window.__aoSessions().find((x) => x.id === "fx-flechas");
  window.__aoDelta({ sessionsUpserted: [{ ...s, status: "waiting", wait: { reason: "question", since: Date.now() }, waitToolUseId: i, waitDetail: { kind: "questions", questions }, agents: [] }],
    sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
  window.__aoAsks([{ sessionId: "fx-flechas", toolUseId: i, questions, deadline: Date.now() + 600_000, sending: false }]);
}, id);
/** Empty when the middle of `selector` is what a click would reach; otherwise what is on top of it. */
const onTop = (page, selector) => page.evaluate((s) => {
  const e = document.querySelector(s);
  if (!e) return "no está";
  const r = e.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return e.contains(hit) ? "" : `tapado por ${hit?.className}`;
}, selector);
/** Opens the list of tasks if it is closed: a low window starts with it closed. */
const openList = async (page) => {
  if (!(await taskRows(page)).open) await page.click("[data-fid='voxel-tasks']");
  await page.clock.runFor(500);
};
/** Goes to the task of fx-flechas: the script changes nothing of it, however long the clock runs. */
const openStill = async (page) => {
  await openList(page);
  await page.click(`[data-fid='voxel-task:${FIX_TASK}']`);
  await arrive(page);
};
/** The list of tasks as it is on screen. */
const taskRows = (page) => page.evaluate(() => {
  const list = document.querySelector("#voxel-tasks");
  const button = document.querySelector("[data-fid='voxel-tasks']");
  return {
    button: button && { text: button.textContent, expanded: button.getAttribute("aria-expanded"), blink: button.dataset.blink, animation: getComputedStyle(button).animationName },
    open: !!list && !list.hidden && list.getBoundingClientRect().height > 0,
    rows: [...(list?.querySelectorAll("[data-fid^='voxel-task:']") ?? [])].map((r) => ({
      id: r.dataset.fid.slice(11), head: r.querySelector(".voxel-tasks__head").textContent, meta: r.querySelector("small").textContent,
      current: r.getAttribute("aria-current") === "true", blink: r.dataset.blink, animation: getComputedStyle(r).animationName,
    })),
    more: list?.querySelector("[data-fid='voxel-task-more']")?.textContent ?? null,
    focus: document.activeElement?.dataset?.fid ?? null,
  };
});
const shownWorld = (page) => page.evaluate(() => ({ world: window.__ao.world().sessionId, swaps: window.__aoScene.stats().travel.swaps }));
const waitDialogText = (page) => page.evaluate(() => [...document.querySelectorAll(".voxel-dialog--wait")].map((d) => d.textContent).join("|"));
const arrowList = (page) => page.evaluate(() => [...document.querySelectorAll("[data-fid^='voxel-edge:']")].map((e) => ({
  id: e.dataset.fid.slice(11), text: e.textContent, aria: e.getAttribute("aria-label"), blink: e.dataset.blink,
})));
/** Lets the trip end. */
const arrive = async (page) => {
  await page.clock.runFor(200);
  for (let i = 0; i < 60 && (await stats(page)).travel.phase !== "idle"; i++) await page.clock.runFor(100);
  await page.clock.runFor(300);
};
/** The core says that a session of the project waits for a permission. */
const coreAsks = (page, id) => page.evaluate((i) => {
  const s = window.__aoSessions().find((x) => x.id === i);
  window.__aoDelta({ sessionsUpserted: [{ ...s, status: "waiting", wait: { reason: "permission", since: Date.now() }, waitDetail: { kind: "tool", tool: "Bash", command: "npm run deploy", target: null, truncated: false }, agents: [] }],
    sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
}, id);
const projectPrivacy = async (page, where) => {
  const text = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll("[title], [aria-label]")].flatMap((e) => [e.title, e.getAttribute("aria-label")])].join("\n"));
  for (const x of ["SECRET-PROJECT-TITLE", "task:", "proj:", "fx-islas", "fx-orca", "fx-flechas", "fx-gemela", ...SECRETS.never]) expect(!text.includes(x), `${where}: se ve «${x}»`);
};
/** AC61: nothing of the frame on top of another part of it, nor outside the window; the signs dodge the panels. */
const nothingCovered = async (page, where) => {
  const out = await page.evaluate(() => {
    const seen = (e) => e.style.visibility !== "hidden" && e.style.display !== "none" && e.getBoundingClientRect().width > 0;
    const rect = (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, id: e.dataset?.agentId || e.dataset?.fid || e.id || e.className }; };
    const parts = [...document.querySelectorAll(".voxel-label, .voxel-corner, .voxel-tools, #voxel-tasks, #voxel-paused, .voxel-toolbar, button.voxel-edge, .voxel-dialog--wait")].filter(seen).map(rect);
    const hits = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
    const bad = [];
    parts.forEach((a, i) => { for (const b of parts.slice(i + 1)) if (hits(a, b)) bad.push(`${a.id}/${b.id}`); });
    return { bad, outside: parts.filter((r) => r.x < 0 || r.y < 0 || r.x + r.w > innerWidth || r.y + r.h > innerHeight).map((r) => `${r.id} [${[r.x, r.y, r.w, r.h].map(Math.round)}]`) };
  });
  expect(!out.bad.length, `${where}: se tapan ${out.bad.join()}`);
  expect(!out.outside.length, `${where}: fuera de la ventana ${out.outside.join()}`);
};
/** Adds tasks the way the core sends them, the session and its place in one delta: copies of fx-orca. */
const putTasks = (page, specs) => page.evaluate((list) => {
  const from = window.__aoSessions().find((s) => s.id === "fx-orca");
  const d = { sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [], placesUpserted: [] };
  for (const x of list) {
    const startedAt = x.startedAt ?? Date.now();
    d.sessionsUpserted.push({ ...from, id: x.id, placeId: x.place, project: x.folder ?? x.name, gitBranch: x.branch ?? null, startedAt, lastActivityAt: Date.now(), agents: [], ...x.over });
    for (const a of from.agents) d.agentsUpserted.push([x.id, { ...a, id: a.id === "main" ? "main" : `${x.id}-${a.id}` }]);
    d.placesUpserted.push({ id: x.place, name: x.name ?? null, branch: x.branch ?? null, project: x.project, startedAt, holderId: x.id, sessionIds: [x.id],
      legs: [{ sessionId: x.id, tool: { id: "codex", label: "Codex" }, model: "gpt-6.2-sol", startedAt, endedAt: null, partial: false }], moreLegs: 0 });
  }
  window.__aoDelta(d);
}, specs);
const inRepo = { id: REPO, name: "agent-office", hint: "dev" };
/** The n-th added task: a worktree of the repository «agent-office», unless `over` says otherwise. */
const extra = (n, over = {}) => ({ id: `fx-n${n}`, place: `task:${String(n).padStart(16, "0")}`, name: `wt-${n}`, branch: `alejo/wt-${n}`, project: inRepo, ...over });
const ASKS = { status: "waiting", wait: { reason: "permission", since: 0 }, waitDetail: { kind: "tool", tool: "Bash", command: "npm run x", target: null, truncated: false } };
const OUT = process.env.TEST_CARD_OUT ?? path.join(repo, "target", "qa-t9");
/** The captures need the GPU: by software the headless shell draws an opaque rectangle over the canvas (lessons-learned). */
// TEST_CARD_GPU=1 uses it in every case: much faster.
const GPU_CASES = new Set(["project.full"]);
const GPU = { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] };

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
      // ADR 0058: the left button moves the map and the right one turns; neither opens the card
      for (const button of ["right", "left"]) {
        const before = (await stats(page)).camera;
        await page.mouse.move(x, y);
        await page.mouse.down({ button });
        for (let i = 1; i <= 6; i++) { await page.mouse.move(x + i * 5, y); await page.clock.runFor(16); }
        await page.mouse.up({ button });
        await settleCard(page);
        expect(!(await card(page)), `un arrastre de 30 px (${button}) abrió la ficha`);
        const after = (await stats(page)).camera, turn = Math.abs(after.azimuth - before.azimuth);
        const moved = Math.hypot(after.position[0] - before.position[0], after.position[2] - before.position[2]);
        if (button === "right") expect(turn > 0.01, `la cámara no giró (${before.azimuth} -> ${after.azimuth})`);
        else expect(moved > 1 && turn < 0.01, `el mapa se movió ${moved} y giró ${turn}`);
      }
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
  // I3: the card that closes by itself leaves the focus where the person has it, and only takes it to the scene if it was inside
  async "n2.focus-on-close"(browser) {
    const { context, page, errors } = await projectPage(browser, "lista");
    try {
      const focus = () => page.evaluate(() => { const a = document.activeElement; return a?.dataset?.fid ?? a?.className ?? a?.id; });
      const scene = () => page.evaluate(() => document.activeElement?.id === "scene");
      const openArchitect = async () => {
        await page.evaluate(() => window.__aoCard.open("role:software-architect"));
        await page.clock.runFor(300);
        expect(await card(page), "no abrió la ficha");
      };
      /** The core archives that role. */
      const archive = () => page.evaluate(() => {
        const s = window.__aoSessions().find((x) => x.id === "fx-islas");
        window.__aoGone = s.agents.filter((a) => a.role.key === "software-architect");
        window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: [], agentsRemoved: window.__aoGone.map((a) => ["fx-islas", a.id]), spawned: [], handoffs: [] });
      });
      const comeBack = () => page.evaluate(() => window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: [], agentsUpserted: window.__aoGone.map((a) => ["fx-islas", a]), agentsRemoved: [], spawned: [], handoffs: [] }));
      await page.clock.runFor(AT); // the Architect is there
      // a permission with the keys on one of its buttons
      await page.evaluate(() => window.__aoHold("fx-islas", "p-foco", "npm test"));
      await page.clock.runFor(500);
      await openArchitect();
      await page.evaluate(() => document.querySelector("[data-fid^='perm-reject:']").focus());
      const before = await focus();
      expect(before.startsWith("perm-reject:"), `el foco no está en el permiso: ${before}`);
      await archive();
      await page.clock.runFor(300);
      expect(!(await card(page)), "la ficha no se cerró sola");
      expect((await focus()) === before, `al cerrarse sola llevó el foco a ${await focus()}`);
      // inside of the card, it goes to the scene
      await comeBack();
      await page.clock.runFor(500);
      await openArchitect();
      await page.focus(".voxel-card__close");
      await archive();
      await page.clock.runFor(300);
      expect(!(await card(page)) && (await scene()), `con el foco en la ficha, quedó en ${await focus()}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  // I3: leaving Opciones or Consumo gives the focus back to the button that opened them, also with a card open
  async "n2.layer-opener"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0" });
    try {
      for (const button of [".voxel-corner", 'button[aria-label="Opciones"]']) for (const withCard of [false, true]) {
        if (withCard) await page.evaluate(() => window.__aoCard.open("main"));
        await page.clock.runFor(300);
        await page.focus(button);
        await page.keyboard.press("Enter");
        await page.clock.runFor(500);
        expect(await page.evaluate(() => !document.getElementById("view").hidden), `${button}: no abrió`);
        await page.keyboard.press("Escape");
        await page.clock.runFor(300);
        const back = await page.evaluate((b) => document.activeElement === document.querySelector(b), button);
        expect(back, `${button}${withCard ? " con ficha" : ""}: el foco volvió a ${await page.evaluate(() => document.activeElement?.className || document.activeElement?.id)}`);
      }
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  // I4: the first load fails: the page says it, tries again by itself, spaced, and the notice leaves when it comes
  async "load.retry"(browser) {
    const notes = [];
    for (const [vacia, size] of [[0, [1280, 800]], [1, [900, 600]]]) {
      const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR" });
      try {
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
        await page.clock.install({ time: T0 });
        await page.clock.pauseAt(T0 + 1000);
        await page.goto(`${base}/?fixture=islas&pose=overview&qa-ambient=0&carga=3&vacia=${vacia}`);
        for (let i = 0; i < 600 && !(await page.evaluate(() => window.__aoLoads?.().asked === 1 && window.__aoScene?.stats().meshReady).catch(() => false)); i++) await sleep(100);
        const seen = () => page.evaluate(() => {
          const e = document.getElementById("empty"), r = e.getBoundingClientRect();
          return { text: e.textContent, shown: !e.hidden && r.width > 0 && e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)), role: e.getAttribute("role"),
            loads: window.__aoLoads(), world: window.__ao.world() !== null };
        });
        const FAILED = "No pude cargar las sesiones. Sigo intentando.";
        await page.clock.runFor(100);
        let s = await seen();
        expect(s.shown && s.text === FAILED && s.role === "status" && s.loads.asked === 1, `tras fallar: ${JSON.stringify(s)}`);
        const body = await page.evaluate(() => document.body.innerText);
        for (const bad of ["timed out", "No hay sesiones"]) expect(!body.includes(bad), `se lee «${bad}»`);
        fs.mkdirSync(OUT, { recursive: true });
        await page.clock.runFor(1000);
        await page.screenshot({ path: path.join(OUT, `carga-fallida-${size.join("x")}.png`), animations: "disabled" });
        // 2 s and 4 s later it fails again, and the notice stays; 8 s later it comes
        await page.clock.runFor(6000);
        s = await seen();
        expect(s.shown && s.text === FAILED && s.loads.asked === 3, `reintentando: ${JSON.stringify(s)}`);
        // the news of 10 s bring a session before the load does: there is a world to see, and nothing over it
        await page.clock.runFor(4000);
        s = await seen();
        expect(s.loads.asked === 3 && s.world === !vacia, `con novedades: ${JSON.stringify(s)}`);
        if (vacia) expect(s.shown && s.text === FAILED, `sin novedades: ${JSON.stringify(s)}`);
        else expect(!s.shown && s.text === "", `encima del mundo: ${JSON.stringify(s)}`);
        await page.clock.runFor(5000);
        s = await seen();
        const gaps = s.loads.at.slice(1).map((t, i) => t - s.loads.at[i]);
        expect(s.loads.asked === 4 && gaps.every((g, i) => Math.abs(g - [2000, 4000, 8000][i]) <= 50), `esperas ${gaps}`);
        if (vacia) expect(s.shown && s.text.startsWith("No hay sesiones abiertas."), `sin sesiones: ${JSON.stringify(s)}`);
        else expect(!s.shown && s.text === "" && s.world, `cargó: ${JSON.stringify(s)}`);
        await page.clock.runFor(60000);
        expect((await seen()).loads.asked === 4, "siguió pidiendo después de cargar");
        expect(!errors.length, errors.join("; "));
        notes.push(`${size.join("x")}: ${gaps.join(", ")} ms`);
      } finally { await context.close(); }
    }
    return `${notes.join("; ")}; PNG en ${path.relative(repo, OUT)}`;
  },
  // I7: with the card open, neither the confirmation nor «Abrí Claude» is over its title or «Cerrar», nor over the arrows, the
  // tasks or a button, with the Historial closed and open. 863 and 864 px are the two sides of where they stop going beside it
  async "n2.notices"(browser) {
    const sizes = [[1280, 800], [1101, 600], [1100, 600], [900, 600], [864, 600], [863, 600], [851, 600], [700, 600], [640, 700]], over = [];
    for (const size of sizes) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      try {
        await page.evaluate(() => window.__aoCard.open("main"));
        await page.evaluate(() => window.__aoHold("fx-islas", "p-aviso", "npm test"));
        await page.clock.runFor(500);
        const where = size.join("x");
        /** What the notice is over, and whether it is whole inside of the window. */
        const look = (sel) => page.evaluate((s) => {
          const n = document.querySelector(`#notices ${s}`), c = document.querySelector(".voxel-card");
          if (!n) return `sin ${s}`;
          const box = (e) => e.getBoundingClientRect(), r = box(n);
          const over = (e) => { const b = box(e); return r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom; };
          const bad = [".voxel-card__title", ".voxel-card__close", ".voxel-corner", ".voxel-dialog--wait", "#voxel-tasks:not([hidden])", "#voxel-history:not([hidden]) button"].filter((x) => { const e = document.querySelector(x); return e && over(e); });
          if (innerWidth > 863 && over(c)) bad.push(".voxel-card");
          for (const e of document.querySelectorAll("button.voxel-edge, .voxel-slot, .voxel-tool")) if (over(e)) bad.push(e.dataset.fid ?? e.id ?? e.className);
          if (r.left < 0 || r.right > innerWidth || r.bottom > innerHeight) bad.push("fuera de la ventana");
          const close = box(c.querySelector(".voxel-card__close"));
          if (!c.contains(document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2))) bad.push("«Cerrar» no recibe el clic");
          return bad.join();
        }, sel);
        const shot = async (name) => {
          fs.mkdirSync(OUT, { recursive: true });
          await page.screenshot({ path: path.join(OUT, `${name}-${where}.png`), animations: "disabled" });
        };
        const history = async (open) => {
          await page.evaluate(() => document.getElementById("voxel-history-toggle").click());
          await page.clock.runFor(500);
          expect(await page.evaluate((o) => document.getElementById("voxel-history").hidden !== o, open), `${where}: el Historial no quedó ${open ? "abierto" : "cerrado"}`);
        };
        // the buttons ignore a click that was on its way when the request came
        await page.clock.runFor(2000);
        // in a low window the request does not fit, and it is approved only after its end was in sight (ADR 0046)
        await page.evaluate(() => { const d = document.querySelector(".voxel-dialog--wait"); d.scrollTop = d.scrollHeight; });
        await sleep(150);
        await page.clock.runFor(50);
        await page.click("[data-fid^='perm-approve:']");
        await page.clock.runFor(300);
        const note = await look(".wnote");
        await shot("aviso-confirmacion");
        if (note !== "") over.push(`${where}: la confirmación tapa ${note}`);
        // «Decidir en Claude» cannot bring its window forward (the fixture refuses it): the notice that stays
        await page.clock.runFor(11000);
        await coreAsks(page, "fx-flechas");
        await page.clock.runFor(500);
        await openStill(page);
        await page.evaluate(() => window.__aoCard.open("main"));
        await page.clock.runFor(1500);
        await page.locator(".voxel-dialog--wait button", { hasText: /Ir a Claude/ }).click();
        await page.clock.runFor(500);
        const banner = await look(".pbanner");
        await shot("aviso-abri-claude");
        if (banner !== "") over.push(`${where}: «Abrí Claude» tapa ${banner}`);
        expect((await taskRows(page)).open, `${where}: la lista de tareas no está abierta`);
        await history(true);
        const beside = await look(".pbanner");
        await shot("aviso-abri-claude-historial");
        if (beside !== "") over.push(`${where} con Historial: «Abrí Claude» tapa ${beside}`);
        await history(false);
        await page.evaluate(() => document.querySelector(".voxel-card__close").click()); // it may be under the notice
        await page.clock.runFor(300);
        const left = await page.evaluate(() => document.querySelector("#notices .pbanner").getBoundingClientRect().left);
        expect(left <= 40, `${where}: sin la ficha el aviso no volvió a su esquina (${left})`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    expect(!over.length, over.join("; "));
    return `${sizes.map((s) => s.join("x")).join(", ")}; PNG en ${path.relative(repo, OUT)}`;
  },
  // I8: a change in Cielo or Animación draws Opciones again, and the keys stay on that option
  async "options.focus"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0" });
    try {
      await page.click('button[aria-label="Opciones"]');
      await page.clock.runFor(1000);
      const seen = () => page.evaluate(() => { const a = document.activeElement; return { on: a?.dataset?.sky ?? a?.dataset?.motion ?? a?.tagName, pressed: a?.getAttribute("aria-pressed") }; });
      for (const option of ["[data-sky='atardecer']", "[data-sky='dia']", "[data-motion='world']", "[data-motion='agents']", "[data-motion='autoOrbit']"]) {
        await page.focus(option);
        const before = await seen();
        for (const key of ["Enter", "Space"]) {
          await page.keyboard.press(key);
          await page.clock.runFor(500);
          expect((await seen()).on === before.on, `${option} con ${key}: el foco quedó en ${(await seen()).on}`);
        }
        await page.keyboard.press("Enter");
        await page.clock.runFor(500);
        if (option.includes("motion")) expect((await seen()).pressed !== before.pressed, `${option}: no cambió`);
        else expect((await seen()).pressed === "true", `${option}: no quedó elegida`);
      }
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  // I10: with no delta, the time of the open card moves with the one of its sign, and nothing of the card does
  async "n2.minute"(browser) {
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&personas=30", finishScript: true, size: [900, 600] });
    try {
      await flowCard(page, "software-engineer");
      await page.click(".voxel-card__persons .voxel-card__agent:nth-child(3)");
      await page.focus(".voxel-card__persons");
      await page.evaluate(() => {
        const list = document.querySelector(".voxel-card__persons");
        list.scrollTop = 60;
        window.__row = list.children[2];
        getSelection().selectAllChildren(window.__row.querySelector(".voxel-card__agent-title") ?? window.__row);
      });
      const seen = () => page.evaluate(() => {
        const list = document.querySelector(".voxel-card__persons");
        return {
          meta: document.querySelector(".voxel-card__meta").textContent, sign: window.__ao.world().islands.find((a) => a.agentId === "role:software-engineer").timeText,
          kept: [document.activeElement === list, list.scrollTop, list.children[2] === window.__row, window.__row.getAttribute("aria-selected"), String(getSelection())].join("|"),
        };
      });
      const was = await seen();
      expect(was.kept.startsWith("true|60|true|true|") && !was.kept.endsWith("|"), `antes: ${JSON.stringify(was)}`);
      for (let minute = 1; minute <= 2; minute++) {
        const before = await seen();
        await page.clock.fastForward(60_000);
        const now = await seen();
        expect(now.sign !== before.sign, `el cartel no avanzó: ${now.sign}`);
        expect(now.meta.includes(` · ${now.sign} · `), `cartel ${now.sign}, ficha «${now.meta}»`);
        expect(now.kept === was.kept, `la ficha perdió algo: ${was.kept} → ${now.kept}`);
      }
      expect(!errors.length, errors.join("; "));
      return (await seen()).meta;
    } finally { await context.close(); }
  },
  // I9: Historial opens at once and loads later; closed before the answer it stays closed, and a second click closes it. Without
  // any line yet, it says that it is loading until the answer comes
  async "history.instant"(browser) {
    {
      const { context, page } = await open(browser, { query: "&qa-ambient=0&lento=3000", still: true });
      try {
        const list = () => page.evaluate(() => [document.getElementById("voxel-history").hidden, document.querySelector(".voxel-history__list").textContent]);
        await page.click("#voxel-history-toggle");
        const [hidden, text] = await list();
        expect(!hidden && text === "Cargando…", `vacío, al clic: ${JSON.stringify([hidden, text])}`);
        await page.clock.runFor(2000);
        expect((await list())[1] === "Cargando…", `antes de la respuesta: ${(await list())[1]}`);
        await page.clock.runFor(4000);
        expect(!/Cargando/.test((await list())[1]) && (await list())[1] !== "", `con la respuesta: ${(await list())[1]}`);
      } finally { await context.close(); }
    }
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&lento=3000" });
    try {
      const seen = () => page.evaluate(() => {
        const h = document.getElementById("voxel-history");
        return { open: !h.hidden, text: h.querySelector(".voxel-history__list").textContent, lines: h.querySelectorAll(".voxel-history__line").length,
          said: document.getElementById("voxel-history-toggle").getAttribute("aria-expanded"), focus: document.activeElement?.getAttribute("aria-label") };
      });
      await page.click("#voxel-history-toggle");
      let s = await seen(); // the clock did not move: the core did not answer yet
      expect(s.open && s.said === "true" && s.focus === "Cerrar historial", `al clic: ${JSON.stringify(s)}`);
      expect(!s.text.includes("Todavía no hay mensajes"), "dice que no hay mensajes antes de saberlo");
      // the second click closes it, and the answer does not open it again
      await page.click("#voxel-history-toggle");
      s = await seen();
      expect(!s.open && s.said === "false", `segundo clic: ${JSON.stringify(s)}`);
      await page.clock.runFor(8000);
      expect(!(await seen()).open, "la respuesta lo volvió a abrir");
      // open until the answer comes: the lines are there, and what is read does not move
      await page.click("#voxel-history-toggle");
      await page.clock.runFor(4000);
      s = await seen();
      expect(s.open && s.lines > 0, `cargado: ${JSON.stringify(s)}`);
      await page.keyboard.press("Escape");
      expect(!(await seen()).open, "Escape no lo cerró");
      expect(!errors.length, errors.join("; "));
      return `${s.lines} líneas`;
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
      // ADR 0065: 24 while something happens, 12 with somebody walking and 8 at rest, so only the rest gives 240
      await page.evaluate(() => { window.__aoScene.setAmbient(24, true); window.__aoCard.open("role:software-architect"); });
      await page.clock.runFor(16000);
      const f0 = await frames(page);
      await page.clock.runFor(30000);
      const d = (await frames(page)) - f0;
      expect(d >= 239 && d <= 241, `frames +${d} en 30 s con la ficha abierta (esperado 240 ± 1)`);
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

  async "perm.sight"(browser) {
    // ADR 0046, apart from the code: with «Aprobar» on, every part of the request has been on screen at some moment, whatever
    // was done with the wheel, the page and arrow keys, the size of the window (as the zoom changes it) and the requests that
    // come and go. Without End nor the bar, which jump; Tab and Shift+Tab scroll nothing. TEST_CARD_SEEDS=1,2 picks the orders
    const sizes = [[1280, 800], [1024, 640], [853, 533], [900, 600], [640, 700]];
    let checked = 0;
    for (const start of (process.env.TEST_CARD_SEEDS ?? "1,2").split(",").map(Number)) {
      let seed = start * 7919 + 13, ids = 0, holds = [];
      const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
      const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, size: sizes[rnd(sizes.length)] });
      const lines = (tag) => Array.from({ length: 2 + rnd(14) }, (_, i) => `echo ${tag}-${i}`).join("\n");
      const add = async () => {
        const id = `s${++ids}`, all = [
          { toolInput: { command: lines(id) } }, { toolInput: { command: `echo ${"abc ".repeat(20 + rnd(300))}` } },
          { toolName: "Edit", toolInput: { file_path: `${id}.ts`, old_string: lines("a"), new_string: lines("b") } },
          { toolName: "mcp__x__y", toolInput: { texto: lines(id), otro: id } },
        ];
        holds.push(id);
        await page.evaluate(([i, o]) => window.__aoHold("fx-islas", i, "", o), [id, all[rnd(all.length)]]);
      };
      /** Marks what is in sight now, one character in 12 of each block, and tells what never was. */
      const see = () => page.evaluate(() => {
        const d = document.querySelector(".voxel-dialog--wait"), foot = d.querySelector(".wfoot"), a = foot.querySelector(".btn--primary");
        const seen = ((window.__sight ??= {})[a.dataset.holdId] ??= new Set());
        const bottom = Math.min(innerHeight, (d.querySelector(".wread:not([hidden])") ?? foot).getBoundingClientRect().top), top = Math.max(0, d.getBoundingClientRect().top);
        const unseen = [];
        d.querySelectorAll(".wperm > :is(pre, code)").forEach((block, k) => {
          const text = block.firstChild;
          for (let at = 0; at < text.length; at += 12) {
            const range = document.createRange();
            range.setStart(text, at);
            range.setEnd(text, at + 1);
            const r = range.getClientRects()[0];
            if (!r || !text.textContent[at].trim()) continue;
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (y >= top && y <= bottom && d.contains(document.elementFromPoint(x, y))) seen.add(`${k}:${at}`);
            else if (!seen.has(`${k}:${at}`)) unseen.push(text.textContent.slice(at, at + 12));
          }
        });
        const [, reject, release] = foot.querySelectorAll("button");
        return { id: a.dataset.holdId, on: !a.disabled, others: !reject.disabled && !release.disabled, unseen, height: d.clientHeight };
      });
      const log = [];
      try {
        await add();
        for (let step = 0; step < 45; step++) {
          await sleep(120);
          await page.clock.runFor(150);
          const s = await see();
          expect(s.others, `semilla ${start}: «Rechazar» o «Decidir en Claude» inactivo: ${log.slice(-8).join(" > ")}`);
          if (s.on) {
            checked++;
            expect(!s.unseen.length, `semilla ${start}: «Aprobar» activo en ${s.id} con ${s.unseen.length} partes sin ver (${s.unseen.slice(0, 3)}): ${log.slice(-8).join(" > ")}`);
          }
          const act = rnd(13);
          if (act <= 3) {
            const box = await page.locator(".voxel-dialog--wait").boundingBox(), by = Math.round((rnd(5) - 1) * s.height / 4);
            await page.mouse.move(box.x + 100, rnd(3) === 0 ? box.y + box.height - 15 : box.y + 20);
            await page.mouse.wheel(0, by);
            log.push(`rueda ${by}`);
          } else if (act <= 6) {
            const key = ["PageDown", "ArrowDown", "PageUp"][rnd(3)], on = rnd(2);
            await page.evaluate((button) => { const d = document.querySelector(".voxel-dialog--wait"); (button ? d.querySelectorAll(".wfoot button")[1] : d).focus({ preventScroll: true }); }, on);
            await page.keyboard.press(key);
            log.push(`${key}${on ? " en el pie" : ""}`);
          } else if (act >= 10) {
            const key = act === 12 ? "Shift+Tab" : "Tab";
            await page.keyboard.press(key);
            log.push(key);
          } else if (act === 7) {
            const size = sizes[rnd(sizes.length)];
            await page.setViewportSize({ width: size[0], height: size[1] });
            log.push(`ventana ${size}`);
          } else if (act === 8 && holds.length < 3) {
            await add();
            log.push("llega otro");
          } else {
            holds.shift();
            await page.evaluate((h) => window.__aoHolds(h), holds);
            if (!holds.length) await add();
            log.push("se va el primero");
          }
        }
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    expect(checked > 5, `solo ${checked} veces activo`);
    return `${checked} comprobaciones con «Aprobar» activo`;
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
      expect(launcher(tester) === "Lo lanzó Engineer|-|-", `mayoría: ${JSON.stringify(tester.rows)}`);
      expect(tester.rows.map((r) => r[1]).join() === "haiku-4-5,sonnet-5-5,haiku-4-5", `modelos: ${JSON.stringify(tester.rows)}`);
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
      // the ten of them: the note speaks for all
      const ext = await flowCard(page, "otro-plugin:tester");
      expect(ext.title === "Tester (otro-plugin)", `título: ${ext.title}`);
      expect(ext.rows.length === 10 && ext.more === "", `filas ${ext.rows.length}, «${ext.more}»`);
      expect(ext.note === "Claude · Los lanzó Main, salvo donde se aclara", `los diez: ${ext.note}`);
      expect(launcher(ext) === "-|No sé quién lo lanzó|Lo lanzó un agente que ya no está|Lo lanzó Engineer|-|-|-|-|-|-", `excepciones: ${launcher(ext)}`);
      expect(ext.rows[0][1] === "sin dato de modelo (pidió haiku)" && ext.rows[1][1] === "deepseek-chat", `modelos: ${ext.rows[0][1]} / ${ext.rows[1][1]}`);
      const times = ext.rows.map((r) => r[0].slice(0, 5));
      expect(times.join() === [...times].sort().reverse().join(), `orden: ${times}`);
      for (const c of [tester, tie, one, helper, ext]) {
        expect(c.shown, "la lista está oculta");
        privacy(c);
        expect(!/fl-|role:/.test(c.text), `un id en la ficha de ${c.title}`);
      }
      // one line without a title, two with it, and one more for the exception
      expect(tester.heights[2] <= 22 && tester.heights[1] > tester.heights[2], `renglones de Test engineer: ${tester.heights}`);
      expect(tester.heights[0] > tester.heights[1], `la excepción va debajo de su agente: ${tester.heights}`);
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
      const wanted = { subagent: "Buscar dónde se arma el cartel", "general-purpose": "General", claude: "Claude (agente)", "software-test-engineer": "Test engineer", "software-engineer": "Engineer", "otro-plugin:tester": "Tester (otro-plugin)" };
      for (const [key, name] of Object.entries(wanted)) expect(names[key] === name, `cartel ${key}: ${names[key]}`);
      const solo = await flowCard(page, "subagent");
      expect(solo.title === "Buscar dónde se arma el cartel" && JSON.stringify(solo.tasks) === "[null]", `sin nombre: ${solo.title} ${JSON.stringify(solo.tasks)}`);
      const several = await flowCard(page, "general-purpose");
      expect(JSON.stringify(several.tasks) === JSON.stringify([null, "Medir el arranque de la app", "Revisar las dependencias"]), `varios: ${JSON.stringify(several.tasks)}`);
      const bare = await flowCard(page, "claude");
      expect(bare.title === "Claude (agente)" && JSON.stringify(bare.tasks) === "[null]", `sin título: ${bare.title}`);
      // «test engineer» only says the name again
      const testers = await flowCard(page, "software-test-engineer");
      expect(JSON.stringify(testers.tasks) === JSON.stringify(["Probar la ficha en 900x600", "Romper el recorte de nombres", null]), `testers: ${JSON.stringify(testers.tasks)}`);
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
  async "e2.persons"(browser) {
    // AC13, AC17: every agent of the role has its row, and what follows the list stays at hand
    for (const [n, size] of [[5, [900, 600]], [30, [900, 600]], [30, [1280, 800]]]) {
      const { context, page, errors } = await open(browser, { query: `&qa-ambient=0&personas=${n}`, finishScript: true, size });
      const where = `${n} en ${size.join("x")}`;
      try {
        const c = await flowCard(page, "software-engineer");
        expect(c.title === "Engineer" && c.rows.length === n && c.more === "", `${where}: ${c.title}, ${c.rows.length} filas, «${c.more}»`);
        const out = await page.evaluate(() => {
          const card = document.querySelector(".voxel-card"), list = card.querySelector(".voxel-card__persons"), r = card.getBoundingClientRect();
          return {
            marks: [...list.children].map((e) => e.dataset.mark), apart: [...list.querySelectorAll(".voxel-card__agent-line")].every((e) => /\S\u00a0· \S/.test(e.textContent)), scrolls: list.scrollHeight > list.clientHeight + 1, share: list.clientHeight / innerHeight,
            // without a second scroll to see the end of the list
            inside: r.top >= 0 && r.bottom <= innerHeight && list.getBoundingClientRect().bottom <= card.querySelector(".voxel-card__body").getBoundingClientRect().bottom, marked: list.querySelectorAll('[aria-selected="true"]').length, ids: /ps-0|coder1/.test(card.outerHTML),
          };
        });
        const count = (mark) => out.marks.filter((m) => m === mark).length;
        expect(out.marks.join() === [...Array(count("work")).fill("work"), ...Array(count("wait")).fill("wait"), ...Array(count("done")).fill("done")].join(), `${where}: orden ${out.marks}`);
        const words = [[count("work"), "trabaja", "trabajan"], [count("wait"), "en espera", "en espera"], [count("done"), "terminó", "terminaron"]].filter(([k]) => k).map(([k, one, many]) => `${k} ${k === 1 ? one : many}`).join(", ");
        expect(c.meta.startsWith(`${n} agentes: ${words} · `), `${where}: ${c.meta}`);
        expect(out.apart, `${where}: el estado y el modelo se leen pegados`);
        expect(out.inside && c.wide <= 0 && out.share <= 0.41 && out.scrolls === (n > 5) && !out.marked && !out.ids, `${where}: ${JSON.stringify(out)}`);
        for (const mark of ["work", "wait", "done"]) {
          const times = c.rows.filter((_, i) => out.marks[i] === mark).map((r) => r[0].slice(0, 5));
          expect(times.join() === [...times].sort().reverse().join(), `${where}: ${mark} ${times}`);
        }
        privacy(c);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "e2.person"(browser) {
    // AC19: the picked one is marked and in sight, and stays so while the data changes; from the card, by mouse and by key
    const { context, page, errors } = await open(browser, { query: "&qa-ambient=0&personas=30", finishScript: true, size: [900, 600] });
    const look = () => page.evaluate(() => {
      const list = document.querySelector(".voxel-card__persons"), on = [...list.querySelectorAll('[aria-selected="true"]')], box = list.getBoundingClientRect();
      const r = on[0]?.getBoundingClientRect();
      return {
        n: on.length, at: on[0] ? [...list.children].indexOf(on[0]) : -1, title: on[0]?.querySelector(".voxel-card__agent-title")?.textContent ?? null,
        seen: !!r && r.top >= box.top - 1 && r.bottom <= box.bottom + 1, said: list.getAttribute("aria-activedescendant") === (on[0]?.id ?? null), focus: document.activeElement === list,
      };
    });
    const is = async (when, want) => {
      const o = await look();
      expect(o.n === (want.at === -1 ? 0 : 1) && o.said && (want.at === -1 || o.seen) && Object.entries(want).every(([k, v]) => o[k] === v), `${when}: ${JSON.stringify(o)}`);
    };
    try {
      // as the union with the scene opens it (main.ts passes no person yet): the same class, the same data
      const last = await page.evaluate(async () => {
        const [{ IslandCard }, { islandCard }, { getSnapshot }] = await Promise.all(["island-card", "view-models", "ipc"].map((f) => import(`/src/${f}.ts`)));
        const s = structuredClone((await getSnapshot()).sessions.find((x) => x.id === "fx-islas"));
        const root = document.getElementById("island-card"), card = new IslandCard(root, () => new Promise(() => {}));
        const model = () => islandCard(s, "role:software-engineer", Date.now());
        const m = model(), id = m.agents.at(-1).id;
        window.__e2 = {
          open: (at) => card.open(model(), at === null ? null : model().agents[at].id),
          wake: () => { Object.assign(s.agents.find((a) => a.id === id), { activity: "writing", startedAt: Date.now() }); card.update(model()); },
          leave: () => { s.agents = s.agents.filter((a) => a.id !== id); card.update(model()); },
        };
        card.open(m, id);
        return m.agents.at(-1).task;
      });
      await is("abierta en la última", { at: 29, title: last });
      await page.evaluate(() => window.__e2.open(3));
      await is("otra persona de la misma isla", { at: 3 });
      await page.evaluate(() => window.__e2.open(null));
      await is("la isla, sin persona", { at: -1 });
      await page.evaluate(() => { window.__e2.open(29); window.__e2.wake(); document.querySelector(".voxel-card__persons").scrollTop = 0; });
      await is("volvió a trabajar y subió", { at: 0, title: last });
      await page.evaluate(() => window.__e2.leave());
      await is("se fue", { at: -1 });
      // the card of the app
      await page.evaluate(() => document.getElementById("island-card").replaceChildren());
      await flowCard(page, "software-engineer");
      await page.locator(".voxel-card__agent").nth(2).click();
      await is("clic", { at: 2 });
      await page.focus(".voxel-card__close");
      await page.keyboard.press("Tab");
      await is("Tab", { focus: true, at: 2 });
      for (const [key, at] of [["ArrowDown", 3], ["ArrowUp", 2], ["End", 29], ["ArrowDown", 29], ["ArrowUp", 28], ["Home", 0], ["ArrowUp", 0]]) {
        await page.keyboard.press(key);
        await is(key, { at, focus: true });
      }
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => !document.querySelector(".voxel-card")), "Escape no cierra la ficha");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "e2.codex"(browser) {
    // AC21: a tool that does not inform messages says so on the card of its agents
    for (const [query, id, note] of [["&flujo=1", "role:software-engineer", null], ["&tarea=relevo", null, "Codex no informa los mensajes entre agentes."]]) {
      const { context, page } = await open(browser, { query: `&qa-ambient=0${query}`, finishScript: id !== null });
      try {
        const at = id ?? (await page.evaluate(() => window.__ao.world().islands.find((i) => i.agentId.startsWith("role:"))?.agentId));
        expect(at, `${query}: ninguna isla de rol en el medio`);
        await page.evaluate((i) => window.__aoCard.open(i), at);
        const said = await page.evaluate(() => [...document.querySelectorAll(".voxel-card__note:not([hidden])")].map((e) => e.textContent).find((x) => x.includes("mensajes")) ?? null);
        expect(said === note, `${query}: ${said}`);
      } finally { await context.close(); }
    }
  },
  async "e2.messages"(browser) {
    // AC10, AC20: what Main writes goes to that person, with the dotted line of the report it carries; nothing old flies
    const ENGINEER = "role:software-engineer";
    const flown = async (page) => { const { total } = (await stats(page)).events; return [total.messenger, total.dotted]; };
    const { context, page, errors } = await open(browser, { query: "&personas=3&mensajes=1", still: true });
    try {
      const start = await flown(page);
      expect(start.join() === "0,0", `al abrir vuelan ${start}`);
      const until = async (t) => { await page.clock.runFor(t - await page.evaluate((t0) => Date.now() - t0, T0 + 1000)); return flown(page); };
      for (const [when, from, to, want] of [["el que lleva un reporte", 51_000, 53_500, "1,1"], ["el que no lleva nada", 56_800, 58_500, "1,0"]]) {
        const before = await until(from), after = await until(to);
        expect(after.map((n, i) => n - before[i]).join() === want, `${when}: ${before} -> ${after}`);
      }
      const lines = await page.evaluate(() => window.__ao.story().map((l) => l.text));
      expect(lines.filter((l) => l.includes("deducido")).length === 1, `historial: ${JSON.stringify(lines)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    // the same message, sent while nobody looked: it comes with the history and flies nothing
    const late = await open(browser, { query: "&personas=3&mensajes=1", at: 46_000 });
    try {
      const hide = (v) => late.page.evaluate((h) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => h }); document.dispatchEvent(new Event("visibilitychange")); }, v);
      const before = await flown(late.page);
      await hide(true);
      await late.page.clock.fastForward(12_000);
      await hide(false);
      await late.page.clock.runFor(1500);
      const after = await flown(late.page), lines = await late.page.evaluate(() => window.__ao.story().map((l) => l.text));
      expect(lines.some((l) => l.includes("deducido")), `no llegó con la historia: ${JSON.stringify(lines)}`);
      expect(after.join() === before.join(), `al volver vuelan ${before} -> ${after}`);
      const who = await late.page.evaluate((i) => window.__ao.world().islands.find((x) => x.agentId === i).people.length, ENGINEER);
      expect(who === 3, `${who} personas`);
      expect(!late.errors.length, late.errors.join("; "));
    } finally { await late.context.close(); }
  },
  async "e2.pick"(browser) {
    // AC19: a click on a person opens the card of the island with that one marked; from afar, the card as always
    const ENGINEER = "role:software-engineer";
    const { context, page, errors } = await open(browser, { query: "&personas=12", at: 45_000 });
    const opened = () => page.evaluate(() => {
      const on = [...document.querySelectorAll('.voxel-card__agent[aria-selected="true"]')];
      return { id: window.__aoCard.openId(), n: on.length, title: on[0]?.querySelector(".voxel-card__agent-title")?.textContent ?? null };
    });
    const onCanvas = ([x, y]) => page.evaluate(([a, b]) => document.elementFromPoint(a, b)?.id === "scene", [x, y]);
    const middle = (a) => [a.screen[0] * 1280, (a.screen[1] + a.screen[2]) / 2 * 800];
    const mine = async () => (await stats(page)).agents.filter((a) => a.id === ENGINEER);
    try {
      let far = null;
      for (const a of await mine()) if (a.screenPx < 24 && await onCanvas(middle(a)) && await page.evaluate(([[x, y], i]) => window.__aoScene.islandAt(x, y) === i, [middle(a), ENGINEER])) { far = a; break; }
      expect(far, "de lejos no hay nadie a la vista");
      await click(page, middle(far));
      let o = await opened();
      expect(o.id === ENGINEER && o.n === 0, `de lejos: ${JSON.stringify(o)}`);
      await closeCard(page);
      // straight to the canvas: the card of the first click may open under the pointer
      await page.evaluate(([x, y]) => document.querySelector("canvas#scene").dispatchEvent(new MouseEvent("dblclick", { clientX: x, clientY: y, bubbles: true })), middle(far));
      await page.clock.runFor(3000);
      await closeCard(page);
      await page.clock.runFor(500);
      const done = [];
      for (const { id, box } of (await stats(page)).tags.slice(0, 2)) {
        const at = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
        await click(page, at);
        const title = await page.evaluate(([i, p]) => window.__ao.world().islands.find((x) => x.agentId === i).people.find((x) => x.id === p).title, [ENGINEER, id]);
        o = await opened();
        expect(o.id === ENGINEER && o.n === 1 && title !== null && o.title === title, `clic en «${title}»: ${JSON.stringify(o)}`);
        done.push(title);
        await closeCard(page);
        await page.clock.runFor(300);
      }
      const s = await stats(page);
      expect(new Set(done).size === 2, `personas distintas: ${done}; ${s.camera.mode}, ${s.tags.length} etiquetas`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "e2.notice"(browser) {
    // AC33: the notice of a request that is not answered here opens another one of the task, and it says so while it is there
    const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, query: "&lectura=1" });
    const shown = async () => {
      await page.clock.runFor(300);
      return page.evaluate(() => {
        const d = document.querySelector(".voxel-dialog--wait");
        return { cmd: d?.querySelector("pre")?.textContent ?? null, notice: d?.querySelector(".voxel-dialog__notice")?.textContent ?? null, said: (d?.getAttribute("aria-describedby") ?? "").includes("notice") };
      });
    };
    const is = async (when, cmd, notice) => {
      const o = await shown();
      expect(o.cmd === cmd && o.notice === notice && o.said === (notice !== null), `${when}: ${JSON.stringify(o)}`);
    };
    const NOTICE = "Este es otro pedido de la misma tarea. El del aviso se contesta en Claude.";
    const push = "git push origin alejo/quota";
    try {
      await is("sin aviso", push, null);
      await page.evaluate(() => window.__aoNotify("fx-islas"));
      await is("el aviso del que está a la vista", push, null);
      await page.evaluate(() => window.__aoNotify("fx-otra"));
      await is("el aviso del otro", push, NOTICE);
      if (process.env.E2_SHOT) await page.screenshot({ path: process.env.E2_SHOT, animations: "disabled" });
      await page.evaluate(() => window.__aoHold("fx-islas", "perm-9", "npm run otro"));
      await is("llega uno más", push, NOTICE);
      await page.evaluate(() => window.__aoHolds(["perm-9"]));
      await is("resuelto el que estaba", "npm run otro", null);
      await page.evaluate(() => window.__aoNotify("fx-otra"));
      await is("otro clic en el aviso", "npm run otro", NOTICE);
      await page.evaluate(() => window.__aoHolds([]));
      await is("no queda otro: el del aviso", "npm run build", null);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "p6.relay"(browser) {
    // AC18: Codex works alone and Claude goes on: no trip, nothing moves, and everything says who has it
    for (const size of [[1280, 800], [900, 600]]) {
      const { context, page, errors } = await taskPage(browser, "relevo", { at: 0, size });
      try {
        const before = await taskView(page);
        expect(before.world === TASK && before.trail === "", `antes: ${before.world} «${before.trail}»`);
        const mine = `@fx-islas/main`;
        expect(!(mine in before.at), "la isla de Claude ya estaba");
        await page.clock.runFor(8000);
        for (let i = 0; i < 40 && !(await stats(page)).settled; i++) await page.clock.runFor(250);
        const after = await taskView(page);
        expect(after.world === TASK && after.swaps === before.swaps, `viajes: ${before.swaps} -> ${after.swaps}`);
        for (const [id, at] of Object.entries(before.at)) expect(JSON.stringify(after.at[id]) === JSON.stringify(at), `${id} se movió: ${at} -> ${after.at[id]}`);
        expect(mine in after.at, "no apareció la isla de Claude");
        expect(after.trail === "Recorrido: Codex → Claude", `esquina «${after.trail}»`);
        expect(after.signs[mine]?.includes("Claude") && after.signs[mine].includes("ahora"), `cartel «${after.signs[mine]}»`);
        await inSight(page, mine);
        expect(!after.signs.main.includes("ahora"), `cartel de Codex «${after.signs.main}»`);
        expect(after.arrows === before.arrows && !/task:|codex:|fx-islas/.test(after.arrows), `flechas ${before.arrows} -> ${after.arrows}`);
        await page.click("#voxel-history-toggle");
        await page.clock.runFor(300);
        const lines = await page.evaluate(() => [...document.querySelectorAll(".voxel-history__line")].map((e) => e.textContent));
        expect(lines.filter((l) => l.includes("Ahora sigue Claude.")).length === 1, `historial: ${JSON.stringify(lines)}`);
        expect(lines.some((l) => l.includes("Codex no informa historial")), `historial: ${JSON.stringify(lines)}`);
        await taskPrivacy(page, "relevo");
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "p6.parallel"(browser) {
    // AC41: two at once: nobody took it from anybody, nobody is said to have launched the other
    const { context, page, errors } = await taskPage(browser, "paralelo", { at: 11000 });
    try {
      const v = await taskView(page);
      expect(v.trail === "Recorrido: Codex, con Claude a la vez", `esquina «${v.trail}»`);
      expect(v.signs.main.includes("ahora") && v.signs["@fx-islas/main"].includes("a la vez"), `carteles «${v.signs.main}» «${v.signs["@fx-islas/main"]}»`);
      const lines = await page.evaluate(() => document.querySelector(".voxel-history__list").textContent);
      expect(!v.said.includes("Ahora sigue") && !lines.includes("Ahora sigue"), "dijo que siguió otra");
      const c = await placeOf(page, "@fx-islas/main");
      expect(c.label === "Recorrido" && c.legs.length === 1 && c.legs[0].includes("a la vez"), JSON.stringify(c.legs));
      expect(!/lanz/i.test(await page.evaluate(() => document.body.innerText)), "dice que una lanzó a la otra");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "p6.launched"(browser) {
    // AC45: launched through Orca: an agent of Claude, without trail, arrow, «ahora» nor «a la vez»
    const { context, page, errors } = await taskPage(browser, "lanzado", { at: 11000 });
    try {
      const v = await taskView(page);
      const sign = v.signs[`@${TASK_CX}/main`];
      expect(sign?.includes("Codex") && !/ahora|a la vez/.test(sign), `cartel «${sign}»`);
      expect(v.trail === "" && !/task:|codex:|fx-islas/.test(v.arrows), `esquina «${v.trail}», flechas ${v.arrows}`);
      const c = await placeOf(page, `@${TASK_CX}/main`);
      expect(c.label === "Origen" && c.notes.join() === "Lo lanzó Main", JSON.stringify(c));
      expect((await placeOf(page, "main")).label === null, "la de Claude tiene recorrido");
      await taskPrivacy(page, "lanzado");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "p6.card"(browser) {
    // AC19: the way of the task on the card, at both sizes
    for (const size of [[1280, 800], [900, 600]]) {
      const { context, page, errors } = await taskPage(browser, "largo", { size });
      try {
        const c = await placeOf(page, "main");
        const hour = "\\d\\d:\\d\\d";
        // the steps in a row of one AI are one, with each model it used
        const wanted = [`^Claude · opus-5-5, sonnet-5-5 ${hour} – ${hour} parcial$`, `^Codex · gpt-6.2-sol ${hour} – ${hour}$`, `^Claude · opus-5-5 desde ${hour} ahora$`];
        expect(c.label === "Recorrido" && c.legs.length === wanted.length, JSON.stringify(c));
        wanted.forEach((w, i) => expect(new RegExp(w).test(c.legs[i]), `tramo ${i}: «${c.legs[i]}»`));
        expect(c.notes[0] === "y 3 más, de antes" && c.notes[1].startsWith("Parcial:") && c.notes.length === 2, JSON.stringify(c.notes));
        expect(c.wide <= 0, `la ficha se pasa ${c.wide} px de ancho`);
        const under = await page.evaluate(() => document.querySelector(".voxel-corner").getBoundingClientRect().top - document.querySelector(".voxel-card").getBoundingClientRect().bottom);
        expect(under >= 0, `la ficha tapa ${-under} px de la esquina`);
        const { trail } = await taskView(page);
        expect(trail === "Recorrido: … → Claude → Codex → Claude", `esquina «${trail}»`);
        const own = await placeOf(page, `@${TASK_CX}/main`);
        expect(own.legs.length === 1 && own.legs[0].startsWith("Codex · gpt-6.2-sol ") && !own.notes.length, JSON.stringify(own));
        const role = await page.evaluate(() => window.__ao.world().islands.find((i) => i.agentId.startsWith("role:") || i.agentId.includes("/role:")).agentId);
        expect((await placeOf(page, role)).label === null, "un rol tiene recorrido");
        await taskPrivacy(page, "largo");
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "p6.room"(browser) {
    // AC23: with the tallest corner and the arrows, nothing of the frame covers another part of it, and the trail is 2 lines at most
    const notes = [];
    for (const size of [[1280, 800], [900, 600]]) {
      for (const kind of ["relevo", "paralelo", "lanzado", "largo", "permisos"]) {
        const { context, page, errors } = await taskPage(browser, kind, { size, query: "&limites=ok&sessions=8" });
        try {
          const out = await page.evaluate(() => {
            const seen = (e) => e.style.visibility !== "hidden" && e.style.display !== "none" && e.getBoundingClientRect().width > 0;
            const rect = (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, id: e.dataset?.agentId ?? e.className }; };
            const parts = [...document.querySelectorAll(".voxel-label, .voxel-corner, .voxel-tools, .voxel-sessions, button.voxel-edge, .voxel-dialog")].filter(seen).map(rect);
            const hits = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
            const bad = [];
            parts.forEach((a, i) => { for (const b of parts.slice(i + 1)) if (hits(a, b)) bad.push(`${a.id}/${b.id}`); });
            const trail = document.querySelector(".voxel-corner__trail");
            return {
              bad, outside: parts.filter((r) => r.x < 0 || r.y < 0 || r.x + r.w > innerWidth || r.y + r.h > innerHeight).map((r) => r.id),
              corner: Math.round(document.querySelector(".voxel-corner").getBoundingClientRect().height),
              lines: trail.hidden ? 0 : Math.round(trail.getBoundingClientRect().height / parseFloat(getComputedStyle(trail).lineHeight)),
            };
          });
          const where = `${size.join("x")} ${kind}`;
          expect(!out.bad.length, `${where}: se tapan ${out.bad.join()} (esquina ${out.corner} px)`);
          expect(!out.outside.length, `${where}: fuera de la ventana ${out.outside.join()}`);
          expect(!(out.lines > 2), `${where}: el recorrido ocupa ${out.lines} líneas`);
          // with this many tasks the column of arrows is over the islands of that side, as always: the sign is not under it
          if (kind !== "lanzado") await inSight(page, "@fx-islas/main", ".voxel-corner, .voxel-tools, .voxel-sessions button, .voxel-dialog");
          expect(!errors.length, errors.join("; "));
          notes.push(`${where}: esquina ${out.corner} px`);
        } finally { await context.close(); }
      }
    }
    return notes.join("; ");
  },
  async "p6.sight"(browser) {
    // ADR 0063: every island, hub and sign that the overview of df56ed1 showed is in sight, with at least a quarter of it. What it
    // showed is fixed data: how many points of a grid of 6 px reached each island with nothing of the page on top, and its signs.
    const was = JSON.parse(fs.readFileSync(path.join(here, "overview-df56ed1.json"), "utf8")), bad = [], notes = [];
    // Known limit: in the smallest window the notices and the panels cover this hub, that has no agent. T2 brings the notices of the edge.
    const COVERED = { "paralelo 640x400": ["hub:general"] };
    for (const [where, { points, signs }] of Object.entries(was)) {
      const [kind, size] = where.split(" ");
      const { context, page, errors } = await taskPage(browser, kind, { size: size.split("x").map(Number), at: AFTER_SCRIPT, pose: "", query: "&limites=ok&sessions=8" });
      try {
        await goHome(page);
        const now = await page.evaluate(() => {
          const seen = {};
          for (let y = 3; y < innerHeight; y += 6) for (let x = 3; x < innerWidth; x += 6) {
            const id = window.__aoScene.islandAt(x, y);
            if (id !== null && document.elementFromPoint(x, y)?.tagName === "CANVAS") seen[id] = (seen[id] ?? 0) + 1;
          }
          const shown = (e) => e.style.visibility !== "hidden" && e.style.display !== "none" && e.getBoundingClientRect().width > 0;
          return { seen, signs: [...document.querySelectorAll(".voxel-label")].filter(shown).map((e) => e.dataset.agentId) };
        });
        const lost = Object.entries(points).filter(([id, n]) => (now.seen[id] ?? 0) < Math.max(1, n / 4) && !COVERED[where]?.includes(id)).map(([id, n]) => `${id} (${now.seen[id] ?? 0} de ${n} puntos)`);
        const unsigned = signs.filter((id) => !now.signs.includes(id));
        if (lost.length || unsigned.length) bad.push(`${where}: no se ve ${lost.join(", ") || "-"}; sin cartel ${unsigned.join(", ") || "-"}`);
        expect(!errors.length, `${where}: ${errors.join("; ")}`);
        notes.push(`${where} ${Object.keys(points).length} y ${signs.length}`);
      } finally { await context.close(); }
    }
    expect(!bad.length, bad.join(" | "));
    return `islas y carteles de df56ed1 a la vista: ${notes.join(", ")}`;
  },
  async "p6.perms"(browser) {
    // AC20: one dialog at a time, the oldest first, and the answer goes to the session that asked. And a click that was on
    // its way when another request took the place of the one on screen answers nothing, by mouse or by key
    const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000 });
    const shown = () => page.evaluate(() => {
      const all = [...document.querySelectorAll(".voxel-dialog--wait")];
      return { n: all.length, who: all[0]?.querySelector(".voxel-dialog__name")?.textContent ?? null, cmd: all[0]?.querySelector("pre")?.textContent ?? null };
    });
    const approve = page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ });
    const decided = () => sentOf(page, "control_decide");
    try {
      const first = await shown();
      expect(first.n === 1 && first.who === "Claude · ahora · Engineer" && first.cmd === "npm run build", `primero: ${JSON.stringify(first)}`);
      expect((await taskView(page)).world === TASK, "otra tarea");
      // solved outside: another one takes its place with the pointer already on the button
      const spot = await approve.boundingBox();
      await page.evaluate(() => window.__aoHolds(["perm-1", "perm-3"]));
      const second = await shown();
      expect(second.n === 1 && second.cmd === "git push origin alejo/quota", `segundo: ${JSON.stringify(second)}`);
      await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
      await approve.click();
      expect((await decided()).length === 0, `un clic en viaje contestó: ${JSON.stringify(await decided())}`);
      // pressed before the limit and let go after it
      await page.clock.runFor(100);
      await page.mouse.down();
      await page.clock.runFor(800);
      await page.keyboard.press("Shift"); // another press meanwhile does not renew it
      await page.mouse.up();
      expect((await decided()).length === 0, `un clic que empezó antes contestó: ${JSON.stringify(await decided())}`);
      await approve.click();
      await page.clock.runFor(50);
      expect(JSON.stringify(await decided()) === JSON.stringify([{ sessionId: "fx-islas", holdId: "perm-1", allow: true }]), `mandó ${JSON.stringify(await decided())}`);
      // the third one, by key: at once, and with Enter held down from before
      const third = await shown();
      expect(third.cmd === "npm test", `tercero: ${JSON.stringify(third)}`);
      await approve.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await page.clock.runFor(300);
      await page.keyboard.down("Enter");
      await page.clock.runFor(800);
      await page.keyboard.down("Enter"); // the same key, still down: it repeats
      await page.keyboard.down("Enter");
      expect((await decided()).length === 1, `una tecla en viaje contestó: ${JSON.stringify(await decided())}`);
      await page.keyboard.up("Enter");
      await page.keyboard.press("Enter");
      await page.clock.runFor(50);
      expect(JSON.stringify((await decided())[1]) === JSON.stringify({ sessionId: TASK_OTHER, holdId: "perm-3", allow: true }), `mandó ${JSON.stringify(await decided())}`);
      await page.clock.runFor(1000);
      expect((await shown()).n === 0, "quedó un diálogo");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    // the other order: the oldest one is of the other session
    const other = await taskPage(browser, "permisos", { at: 1000 });
    try {
      const box = other.page.locator(".voxel-dialog--wait button", { hasText: /^Rechazar/ });
      await box.click();
      await other.page.clock.runFor(50);
      expect(JSON.stringify(await sentOf(other.page, "control_decide")) === JSON.stringify([{ sessionId: TASK_OTHER, holdId: "perm-2", allow: false }]), `mandó ${JSON.stringify(await sentOf(other.page, "control_decide"))}`);
    } finally { await other.context.close(); }
  },
  async "p6.keep"(browser) {
    // the core dates the permission on screen later than the hook, and another session has an older one now: it stays
    const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000 });
    try {
      const cmd = () => page.evaluate(() => document.querySelector(".voxel-dialog--wait pre")?.textContent ?? null);
      expect(await cmd() === "npm run build", `primero «${await cmd()}»`);
      await page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ }).focus();
      await page.evaluate(async (id) => {
        const s = (await window.__aoTask()).find((x) => x.id === id);
        window.__aoDelta({ sessionsUpserted: [{ ...s, status: "waiting", wait: { reason: "permission", since: Date.now() }, waitDetail: { kind: "tool", tool: "Bash", command: "npm run build", target: null, truncated: false }, agents: [] }],
          sessionsRemoved: [], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [] });
      }, TASK_OTHER);
      await page.clock.runFor(100);
      expect(await cmd() === "npm run build", `saltó a «${await cmd()}»`);
      await page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ }).click();
      await page.clock.runFor(50);
      expect(JSON.stringify(await sentOf(page, "control_decide")) === JSON.stringify([{ sessionId: TASK_OTHER, holdId: "perm-2", allow: true }]), "contestó a otro");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "p6.asker"(browser) {
    // the name says which session asks on one line, so the buttons are where they would be with a short name
    for (const size of [[900, 600], [1280, 800]]) {
      const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, size });
      try {
        const out = await page.evaluate(() => {
          const name = document.querySelector(".voxel-dialog--wait .voxel-dialog__name");
          const button = [...document.querySelectorAll(".voxel-dialog--wait button")].find((b) => b.textContent === "Aprobar");
          const said = name.textContent, top = () => Math.round(button.getBoundingClientRect().top);
          const now = top();
          name.textContent = `${said} · ${"Título muy largo de un agente ".repeat(4)}`;
          const long = top();
          name.textContent = "Claude";
          return { said, now, long, short: top() };
        });
        expect(out.said === "Claude · ahora · Engineer" && out.now === out.short && out.long === out.short, `${size}: ${JSON.stringify(out)}`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "p6.back"(browser) {
    // the relay is the first thing that happens after coming back to the task
    const { context, page, errors } = await taskPage(browser, "relevo", { at: 0 });
    try {
      const other = await page.evaluate(() => document.querySelector("[data-fid^='voxel-edge:']").dataset.fid);
      await page.click(`[data-fid="${other}"]`);
      await page.clock.runFor(2500);
      expect((await taskView(page)).world !== TASK, "no viajó");
      await page.click(`[data-fid="voxel-edge:proj:00000000000000bb"]`); // its task is the only one of its project
      await page.clock.runFor(8000);
      await page.click("#voxel-history-toggle");
      await page.clock.runFor(300);
      const lines = await page.evaluate(() => document.querySelector(".voxel-history__list").textContent);
      expect((await taskView(page)).world === TASK && lines.includes("Ahora sigue Claude."), `historial: ${lines}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "p6.history"(browser) {
    // the history of all its sessions in one, by hour, and what has none says it
    const { context, page, errors } = await taskPage(browser, "largo");
    try {
      await page.click("#voxel-history-toggle");
      await page.clock.runFor(300);
      const lines = await page.evaluate(() => [...document.querySelectorAll(".voxel-history__line")].map((e) => e.textContent));
      const at = (x) => lines.findIndex((l) => l.includes(x));
      const order = [at("Claude trabajó acá; el detalle no está disponible"), at("Sin historial de Claude: esa sesión ya se cerró"), at("Codex no informa historial"), at("Architect")];
      expect(order.every((i) => i >= 0) && order.join() === [...order].sort((a, b) => a - b).join(), `orden ${order}: ${JSON.stringify(lines)}`);
      const hours = lines.map((l) => l.match(/\d\d:\d\d/)?.[0]);
      expect(hours.every(Boolean), `una línea sin hora: ${JSON.stringify(lines)}`);
      expect(hours.join() === [...hours].sort().join(), `horas ${hours}`); // the script stays within one day (UTC)
      expect(JSON.stringify([...new Set((await sentOf(page, "get_story")).map((a) => a.sessionId))].sort()) === JSON.stringify(["fx-antes", "fx-islas"]), "pidió el historial de quien no lo informa");
      await taskPrivacy(page, "historial");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "p6.dismiss"(browser) {
    // «Dar por terminada» goes to the task, whole; if it refuses, the chat says it
    const { context, page, errors } = await taskPage(browser, "largo", { at: AFTER_SCRIPT });
    try {
      await page.click("[data-fid='voxel-pause']");
      await page.clock.runFor(200);
      const button = page.locator(`[data-fid="voxel-dismiss:${TASK}"]`);
      await page.evaluate((id) => window.__aoRefuse.push(id), TASK);
      await button.click();
      await page.clock.runFor(200);
      expect((await taskView(page)).world === TASK, "se fue igual");
      await page.click("#voxel-history-toggle");
      await page.clock.runFor(300);
      expect((await page.evaluate(() => document.querySelector(".voxel-history__list").textContent)).includes("No se pudo dar por terminada"), "no avisó");
      await page.click("#voxel-history-toggle"); // it is over the list of «Pausa»
      await page.clock.runFor(200);
      await page.evaluate(() => { window.__aoRefuse.length = 0; });
      await button.click();
      await page.clock.runFor(1000);
      expect((await taskView(page)).world !== TASK, "la tarea sigue");
      expect(JSON.stringify(await sentOf(page, "dismiss_task")) === JSON.stringify([{ placeId: TASK }, { placeId: TASK }]), `mandó ${JSON.stringify(await sentOf(page, "dismiss_task"))}`);
      expect((await sentOf(page, "dismiss_session")).length === 0, "mandó dismiss_session");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "project.list"(browser) {
    // AC58: the list of the tasks of the project on screen, its keys and its focus; with one task there is none
    for (const size of [[1280, 800], [900, 600]]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      try {
        const where = size.join("x");
        let list = await taskRows(page);
        // a low window starts with the list closed
        expect(list.button?.text === "Tareas3" && list.open === (size[1] > 743), `${where}: ${JSON.stringify(list.button)}, abierta ${list.open}`);
        if (!list.open) {
          await page.click("[data-fid='voxel-tasks']");
          await page.clock.runFor(100);
          list = await taskRows(page);
          expect(list.open && list.focus === `voxel-task:${HOME_TASK}`, `${where}: al abrir, foco en ${list.focus}`);
        }
        expect(list.rows.map((r) => r.id).join() === IN_REPO.join(), `${where}: filas ${list.rows.map((r) => r.id)}`);
        expect(list.rows.map((r) => r.head).join("|") === "\u25cfquota|\u25cfTest-Orca|\u25cbarreglo-flechas", `${where}: ${list.rows.map((r) => r.head).join("|")}`);
        expect(list.rows[0].meta.startsWith("Codex \u2192 Claude \u00b7 ") && list.rows[1].meta === "Codex \u00b7 gpt-6.2-sol \u00b7 2 agentes", `${where}: ${list.rows.map((r) => r.meta).join("|")}`);
        expect(list.rows[0].current && !list.rows[1].current && list.more === null, `${where}: ${JSON.stringify(list.rows)}`);
        const arrows = await arrowList(page);
        expect(arrows.map((a) => a.id).join() === `fx-pausa,${REPO_TWIN}`, `${where}: flechas ${arrows.map((a) => a.id)}`);
        expect(arrows[1].text.includes("agent-office\u00b7 orca-prueba"), `${where}: la gemela dice «${arrows[1].text}»`);
        await projectPrivacy(page, where);
        // by keyboard: down, Enter, and the trip that there already was
        await page.focus(`[data-fid='voxel-task:${HOME_TASK}']`);
        await page.keyboard.press("ArrowDown");
        expect((await taskRows(page)).focus === `voxel-task:${ORCA_TASK}`, `${where}: la flecha abajo no bajó`);
        const before = await shownWorld(page);
        await page.keyboard.press("Enter");
        await arrive(page);
        const after = await shownWorld(page);
        expect(after.world === ORCA_TASK && after.swaps === before.swaps + 1, `${where}: ${before.swaps} -> ${after.swaps}, ${after.world}`);
        list = await taskRows(page);
        expect(list.open && list.focus === `voxel-task:${ORCA_TASK}` && list.rows[1].current, `${where}: tras elegir, foco ${list.focus}`);
        // a delta draws the list again: the focus stays
        await coreAsks(page, "fx-flechas");
        await page.clock.runFor(100);
        list = await taskRows(page);
        expect(list.focus === `voxel-task:${ORCA_TASK}` && list.rows[2].head.startsWith("!"), `${where}: tras un delta, foco ${list.focus}`);
        // «Pausa» and the tasks are never open at once
        await page.click("[data-fid='voxel-pause']");
        await page.clock.runFor(100);
        expect(!(await taskRows(page)).open && (await page.evaluate(() => !document.querySelector("#voxel-paused").hidden)), `${where}: las dos listas`);
        await page.click("[data-fid='voxel-pause']");
        await page.clock.runFor(100);
        expect((await taskRows(page)).open, `${where}: al cerrar «Pausa» no volvió la lista`);
        // Escape closes it and leaves the focus on its button
        await page.focus(`[data-fid='voxel-task:${ORCA_TASK}']`);
        await page.keyboard.press("Escape");
        await page.clock.runFor(100);
        list = await taskRows(page);
        expect(!list.open && list.focus === "voxel-tasks" && list.button.expanded === "false", `${where}: Escape: ${JSON.stringify(list.button)}, foco ${list.focus}`);
        await page.keyboard.press("Enter");
        await page.clock.runFor(100);
        expect((await taskRows(page)).open, `${where}: Enter no la abrió`);
        // Ctrl+arrows change of project; one with a single task has no list
        await page.keyboard.press("Control+ArrowRight");
        await arrive(page);
        list = await taskRows(page);
        expect((await shownWorld(page)).world === "task:00000000000000d0" && !list.button && !list.open, `${where}: en la gemela ${JSON.stringify(list)}`);
        await page.keyboard.press("Control+ArrowLeft");
        await arrive(page);
        // the one that waits opens first
        expect((await shownWorld(page)).world === FIX_TASK, `${where}: volvió a ${(await shownWorld(page)).world}`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "project.perms"(browser) {
    // AC57: another task of the project asks: no trip and no dialog, its row (or «Tareas») blinks, or the arrow of the
    // project from another one; on entering, its dialog, and the answer goes to its session
    const { context, page, errors } = await projectPage(browser, "lista");
    try {
      const before = await shownWorld(page);
      await page.focus(`[data-fid='voxel-task:${HOME_TASK}']`);
      // held by the hook before the core says it
      await page.evaluate(() => window.__aoHold("fx-flechas", "perm-f", "npm run deploy"));
      await page.clock.runFor(100);
      let list = await taskRows(page);
      expect(list.rows[2].blink === "true" && list.rows[2].animation !== "none" && list.rows[2].head.startsWith("!"), JSON.stringify(list.rows[2]));
      // and «Tareas», also with the list open
      expect(list.open && list.button.blink === "true" && list.button.animation !== "none", JSON.stringify(list.button));
      expect(list.focus === `voxel-task:${HOME_TASK}`, `el foco se fue a ${list.focus}`);
      expect((await waitDialogText(page)) === "", "abrió un diálogo");
      expect(JSON.stringify(await shownWorld(page)) === JSON.stringify(before), "viajó");
      await coreAsks(page, "fx-flechas");
      await page.clock.runFor(100);
      expect((await waitDialogText(page)) === "" && JSON.stringify(await shownWorld(page)) === JSON.stringify(before), "con la espera del core: diálogo o viaje");
      // with the list closed, the button
      await page.click("[data-fid='voxel-tasks']");
      await page.clock.runFor(100);
      list = await taskRows(page);
      expect(!list.open && list.button.blink === "true" && list.button.animation !== "none", JSON.stringify(list.button));
      await page.click("[data-fid='voxel-tasks']");
      await page.clock.runFor(100);
      expect((await taskRows(page)).button.blink === "true", "el botón dejó de parpadear al abrir la lista");
      // arriving in the middle of a trip: it ends where it was going, without a dialog
      await page.click(`[data-fid='voxel-task:${ORCA_TASK}']`);
      await page.clock.runFor(100);
      expect((await stats(page)).travel.phase === "out", "no viajó");
      await page.evaluate(() => window.__aoHold("fx-islas", "perm-h", "npm test"));
      await arrive(page);
      let now = await shownWorld(page);
      expect(now.world === ORCA_TASK && now.swaps === before.swaps + 1, JSON.stringify(now));
      list = await taskRows(page);
      expect((await waitDialogText(page)) === "" && list.rows[0].blink === "true" && list.rows[2].blink === "true", JSON.stringify(list.rows));
      // from another project: the arrow of the project
      await page.keyboard.press("Control+ArrowRight");
      await arrive(page);
      const arrow = (await arrowList(page)).find((a) => a.id === REPO);
      expect(arrow?.blink === "true" && arrow.aria.includes("pide permiso") && arrow.text.includes("3 tareas"), JSON.stringify(arrow));
      // entering it opens the one that waits the longest, with its dialog
      await page.click(`[data-fid='voxel-edge:${REPO}']`);
      await arrive(page);
      now = await shownWorld(page);
      const dialog = await waitDialogText(page);
      expect(now.world === FIX_TASK && dialog.includes("npm run deploy"), `abrió ${now.world}, diálogo «${dialog}»`);
      await page.clock.runFor(1000);
      await page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ }).click();
      await page.clock.runFor(50);
      const sent = await sentOf(page, "control_decide");
      expect(JSON.stringify(sent) === JSON.stringify([{ sessionId: "fx-flechas", holdId: "perm-f", allow: true }]), `mandó ${JSON.stringify(sent)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    // reduced motion: the row says it without blinking
    const still = await projectPage(browser, "lista");
    try {
      await still.page.emulateMedia({ reducedMotion: "reduce" });
      await coreAsks(still.page, "fx-flechas");
      await still.page.clock.runFor(100);
      const row = (await taskRows(still.page)).rows[2];
      expect(row.blink === "true" && row.animation === "none", JSON.stringify(row));
    } finally { await still.context.close(); }
  },
  async "project.more"(browser) {
    // «+N» shows every task in the same list, with the one that appears first under the keyboard, until it is closed
    for (const size of [[1280, 800], [900, 600]]) {
      const { context, page, errors } = await projectPage(browser, "llena", { size });
      try {
        const where = size.join("x");
        await openList(page);
        const short = await taskRows(page);
        expect(short.rows.length === 4 && short.more === "+3", `${where}: ${short.rows.length} filas y ${short.more}`);
        await page.focus("[data-fid='voxel-task-more']");
        await page.keyboard.press("Enter");
        await page.clock.runFor(200);
        let list = await taskRows(page);
        const first = list.rows.find((r) => !short.rows.some((s) => s.id === r.id))?.id;
        expect(list.rows.length === 7 && list.more === null, `${where}: ${list.rows.length} filas y ${list.more}`);
        expect(list.focus === `voxel-task:${first}`, `${where}: el foco quedó en ${list.focus}, la primera nueva es ${first}`);
        expect((await onTop(page, `[data-fid='voxel-task:${first}']`)) === "", `${where}: la primera nueva no se ve`);
        const scroll = await page.evaluate(() => { const l = document.querySelector("#voxel-tasks"); return [l.scrollHeight, l.clientHeight]; });
        expect(scroll[0] > scroll[1], `${where}: sin scroll ${scroll}`);
        // a delta draws it again: it stays open
        await coreAsks(page, "fx-orca");
        await page.clock.runFor(200);
        list = await taskRows(page);
        expect(list.rows.length === 7 && list.focus === `voxel-task:${first}`, `${where}: tras un delta, ${list.rows.length} filas, foco ${list.focus}`);
        // the last one is within reach now
        await page.keyboard.press("End");
        const last = list.rows.at(-1).id;
        expect((await taskRows(page)).focus === `voxel-task:${last}`, `${where}: End no llegó a la última`);
        await page.keyboard.press("Enter");
        await arrive(page);
        list = await taskRows(page);
        expect((await shownWorld(page)).world === last && list.rows.length === 7, `${where}: ${(await shownWorld(page)).world}, ${list.rows.length} filas`);
        // closed and opened again: four
        await page.focus(`[data-fid='voxel-task:${last}']`);
        await page.keyboard.press("Escape");
        await page.clock.runFor(100);
        await page.keyboard.press("Enter");
        await page.clock.runFor(100);
        list = await taskRows(page);
        expect(list.open && list.rows.length === 4 && list.more === "+3" && list.rows.some((r) => r.id === last && r.current), `${where}: al volver, ${list.rows.length} filas y ${list.more}`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "project.history"(browser) {
    // the Historial takes the same corner: what says that another task asks stays in sight, beside it or above it
    for (const size of [[1670, 940], [1280, 800], [900, 600], [760, 560]]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      try {
        const where = size.join("x");
        await openList(page);
        await page.click("#voxel-history-toggle");
        await page.clock.runFor(500);
        await page.evaluate(() => window.__aoHold("fx-flechas", "perm-f", "npm run deploy"));
        await page.clock.runFor(500);
        const seen = async (when) => {
          const out = await onTop(page, "[data-fid='voxel-tasks']");
          expect(out === "", `${where} ${when}: «Tareas» ${out}`);
          const name = await page.evaluate(() => getComputedStyle(document.querySelector("[data-fid='voxel-tasks']")).animationName);
          expect(name === "voxel-edge-blink", `${where} ${when}: «Tareas» no parpadea (${name})`);
        };
        await seen("sin diálogo");
        if (size[1] > 700) {
          const out = await onTop(page, `[data-fid='voxel-task:${FIX_TASK}']`);
          expect(out === "", `${where}: la fila que pide ${out}`);
        }
        // and with the dialog of the task on screen
        await page.evaluate(() => window.__aoHold("fx-islas", "perm-h", "npm test"));
        await page.clock.runFor(1000);
        expect((await waitDialogText(page)).includes("npm test"), `${where}: sin diálogo`);
        await seen("con diálogo");
        await page.click("[data-fid='voxel-tasks']");
        await page.clock.runFor(200);
        expect(!(await taskRows(page)).open, `${where}: no cerró`);
        await seen("lista cerrada");
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "project.guard"(browser) {
    // a world that opens by itself may put its buttons under a click that was on its way: they wait, as when one request
    // takes the place of another
    const approve = (page) => page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ });
    const decided = async (page) => JSON.stringify(await sentOf(page, "control_decide"));
    // the task on screen leaves, and one of its project that asks opens
    const { context, page, errors } = await projectPage(browser, "lista");
    try {
      await page.evaluate(() => window.__aoHold("fx-flechas", "perm-f", "npm run deploy"));
      await page.clock.runFor(3000);
      await page.evaluate((id) => window.__aoDelta({ sessionsUpserted: [], sessionsRemoved: ["fx-islas"], agentsUpserted: [], agentsRemoved: [], spawned: [], handoffs: [], placesRemoved: [id] }), HOME_TASK);
      expect((await waitDialogText(page)).includes("npm run deploy"), `sin diálogo: «${await waitDialogText(page)}»`);
      await approve(page).click();
      expect((await decided(page)) === "[]", `al cambiar solo, un clic contestó: ${await decided(page)}`);
      await page.clock.runFor(2000);
      await approve(page).click();
      await page.clock.runFor(50);
      expect((await decided(page)) === JSON.stringify([{ sessionId: "fx-flechas", holdId: "perm-f", allow: true }]), `mandó ${await decided(page)}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    // the app opens with a wait that was already there, in a session that would not be the one by activity
    const opening = await projectPage(browser, "lista", { query: "&esperas=ya", still: true });
    try {
      const button = approve(opening.page);
      for (let i = 0; i < 3 && (await button.count()) === 0; i++) await opening.page.clock.runFor(100);
      expect((await opening.page.evaluate(() => window.__ao.world().sessionId)) === FIX_TASK, "al abrir no eligió la que espera");
      expect((await waitDialogText(opening.page)).includes("npm run deploy"), `al abrir: «${await waitDialogText(opening.page)}»`);
      await button.click();
      expect((await decided(opening.page)) === "[]", `al abrir, un clic contestó: ${await decided(opening.page)}`);
      await opening.page.clock.runFor(2000);
      expect((await shownWorld(opening.page)).world === FIX_TASK, "cambió de tarea");
      await button.click();
      await opening.page.clock.runFor(50);
      expect((await decided(opening.page)) === JSON.stringify([{ sessionId: "fx-flechas", holdId: "perm-ya", allow: true }]), `mandó ${await decided(opening.page)}`);
      expect(!opening.errors.length, opening.errors.join("; "));
    } finally { await opening.context.close(); }
  },
  async "perm.first"(browser) {
    // the first request takes nobody's place, but it comes on screen under the pointer all the same
    const { context, page, errors } = await projectPage(browser, "lista");
    const approve = page.locator(".voxel-dialog--wait button", { hasText: /^Aprobar/ });
    const decided = async () => (await sentOf(page, "control_decide")).map((a) => a.holdId).join();
    const ask = (id) => page.evaluate((i) => window.__aoHold("fx-flechas", i, "npm test"), id);
    const minimize = (on) => page.evaluate((v) => window.__aoMinimize(v), on);
    try {
      await openStill(page);
      await ask("p0");
      const spot = await approve.boundingBox();
      await page.evaluate(() => window.__aoHolds([]));
      await page.clock.runFor(20_000);
      await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
      const click = async () => {
        expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.textContent, [spot.x + spot.width / 2, spot.y + spot.height / 2]) === "Aprobar", "«Aprobar» no quedó bajo el puntero");
        await page.mouse.down();
        await page.mouse.up();
        await page.clock.runFor(50);
        return decided();
      };
      await ask("p1");
      expect((await click()) === "", `un clic en viaje contestó el primero: ${await decided()}`);
      await page.clock.runFor(200);
      await approve.focus();
      await page.keyboard.press("Enter");
      await page.clock.runFor(50);
      expect((await decided()) === "", "una tecla en viaje contestó el primero");
      await page.clock.runFor(1000);
      // drawn again it does not wait again
      await ask("p2");
      expect((await click()) === "p1", `leído, mandó «${await decided()}»`);
      await page.evaluate(() => window.__aoHolds([]));
      await page.clock.runFor(20_000);
      // it came with the window minimized, long ago
      await minimize(true);
      await ask("p3");
      await page.clock.runFor(20_000);
      await minimize(false);
      await page.clock.runFor(20);
      expect((await click()) === "p1", `al restaurar, un clic contestó: ${await decided()}`);
      await page.clock.runFor(1000);
      // minimized after having read it: the click that brings it back is not for a button either
      await minimize(true);
      await page.clock.runFor(5000);
      await minimize(false);
      await page.clock.runFor(20);
      expect((await click()) === "p1", `ya leído, al restaurar un clic contestó: ${await decided()}`);
      await page.clock.runFor(800);
      expect((await click()) === "p1,p3", `ya leído y restaurado, mandó «${await decided()}»`);
      await page.clock.runFor(20_000);
      // it came with a layer over the world
      await page.click("[data-fid='voxel-options']");
      expect(await page.evaluate(() => !document.getElementById("view").hidden), "no abrió Opciones");
      await ask("p4");
      await page.clock.runFor(20_000);
      await page.keyboard.press("Escape");
      await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
      expect((await click()) === "p1,p3", `al cerrar Opciones, un clic contestó: ${await decided()}`);
      await page.clock.runFor(1000);
      expect((await click()) === "p1,p3,p4", `mandó «${await decided()}»`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "perm.params"(browser) {
    // everything that is sent is on the card, within reach at both sizes; a simple command is the compact one
    for (const size of [[1280, 800], [900, 600]]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      const where = size.join("x");
      const card = () => page.evaluate(() => {
        const d = document.querySelector(".voxel-dialog--wait");
        return { text: d.innerText, compact: d.querySelector(".wperm--compact") !== null, toggle: d.querySelector("[data-fid^='detail:']")?.textContent ?? null, wide: d.scrollWidth - d.clientWidth };
      });
      const show = async (id, over) => {
        await page.evaluate(() => window.__aoHolds([]));
        await page.evaluate(([i, o]) => window.__aoHold("fx-islas", i, "", o), [id, over]);
        await page.clock.runFor(1500);
        const c = await card();
        expect(c.wide <= 0, `${where} ${id}: desborda ${c.wide} px`);
        return c;
      };
      const shot = async (name) => {
        if (!process.env.TEST_CARD_OUT) return;
        const file = (part) => ({ path: path.join(OUT, `${name}-${where}${part}.png`), animations: "disabled" });
        await page.evaluate(() => { document.querySelector(".voxel-dialog--wait").scrollTop = 0; });
        await page.screenshot(file(""));
        const more = await page.evaluate(() => { const d = document.querySelector(".voxel-dialog--wait"); d.scrollTop = d.scrollHeight; return d.scrollTop > 0; });
        if (more) await page.screenshot(file("-abajo"));
      };
      try {
        const simple = await show("simple", { toolInput: { command: "npm test", description: "Corre las pruebas" } });
        expect(simple.compact && simple.toggle === "Ver detalle" && simple.text.includes("Corre las pruebas") && !/otros parámetros/i.test(simple.text), `${where}: ${JSON.stringify(simple)}`);
        await shot("simple");
        const bash = await show("bash", { toolInput: { command: "npm run deploy", description: "Publica la demo", dangerouslyDisableSandbox: true, run_in_background: true, timeout: 600000 } });
        for (const x of ["Pide correr sin sandbox", "npm run deploy", "Publica la demo", "dangerouslyDisableSandbox: true", "run_in_background: true", "timeout: 600000"]) expect(bash.text.includes(x), `${where}: falta «${x}» en ${bash.text}`);
        expect(!bash.compact && bash.toggle === null, `${where}: ${JSON.stringify(bash)}`);
        await shot("sin-sandbox");
        const mcp = await show("mcp", { toolName: "mcp__ssh__run", toolInput: { command: "uptime", host: "servidor-inventado", user: "ro\u202eot" } });
        for (const x of ['host: "servidor-inventado"', 'user: "ro⟨U+202E⟩ot"', "Hay 1 carácter invisible"]) expect(mcp.text.includes(x), `${where}: falta «${x}» en ${mcp.text}`);
        expect(!mcp.compact, `${where}: compacta con otros parámetros`);
        await shot("mcp");
        const edit = await show("edit", { toolName: "Edit", toolInput: { file_path: "src/demo.ts", old_string: "uno", new_string: "dos", replace_all: true, modo: "forzar" } });
        for (const x of ["src/demo.ts", "Reemplaza todas las apariciones.", 'modo: "forzar"']) expect(edit.text.includes(x), `${where}: falta «${x}» en ${edit.text}`);
        await shot("edit");
        // the buttons are still within reach, by keyboard too
        await page.evaluate(() => { document.querySelector(".voxel-dialog--wait").scrollTop = 0; });
        for (let i = 0; i < 40 && !(await page.evaluate(() => document.activeElement?.dataset?.fid?.startsWith("perm-approve:"))); i++) {
          await page.keyboard.press("Tab");
          if (await page.evaluate(() => document.activeElement?.classList.contains("voxel-dialog--wait"))) {
            await page.keyboard.press("End"); // read to its end
            await page.waitForSelector("[data-fid^='perm-approve:']:enabled", { timeout: 3000 });
          }
        }
        expect((await onTop(page, "[data-fid^='perm-approve:']")) === "", `${where}: «Aprobar» no se ve`);
        await page.keyboard.press("Enter");
        await page.clock.runFor(50);
        expect((await sentOf(page, "control_decide")).map((a) => a.holdId).join() === "edit", `${where}: mandó ${JSON.stringify(await sentOf(page, "control_decide"))}`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "perm.focus"(browser) {
    // the one on screen was solved outside and another one of the same session takes its place, asked with the same words
    const { context, page, errors } = await projectPage(browser, "lista", { size: [900, 600] });
    const focus = () => page.evaluate(() => { const a = document.activeElement; return a?.classList.contains("voxel-dialog--wait") ? "el diálogo" : (a?.dataset?.fid ?? a?.tagName); });
    const decided = async () => (await sentOf(page, "control_decide")).map((a) => a.holdId).join();
    const ask = (id, command) => page.evaluate(([i, c]) => window.__aoHold("fx-flechas", i, c), [id, command]);
    const said = () => page.evaluate(() => document.querySelector(".voxel-dialog--wait .voxel-dialog__question").textContent);
    const scrolled = () => page.evaluate(() => document.querySelector(".voxel-dialog--wait").scrollTop);
    const toEnd = async () => { await page.evaluate(() => { const d = document.querySelector(".voxel-dialog--wait"); d.scrollTop = d.scrollHeight; }); await sleep(100); };
    try {
      await openStill(page);
      await coreAsks(page, "fx-flechas");
      await ask("p1", Array.from({ length: 60 }, (_, i) => `echo ${i}`).join("\n"));
      await ask("p2", Array.from({ length: 60 }, (_, i) => `rm demo-${i}`).join("\n"));
      await page.clock.runFor(2000);
      const words = await said();
      await toEnd(); // the scroll event is of the browser, not of the clock
      await page.focus("[data-fid^='perm-approve:']");
      await page.evaluate(() => { document.querySelector(".voxel-dialog--wait").scrollTop = 200; });
      const own = await focus();
      expect(own.startsWith("perm-approve:") && (await scrolled()) === 200, `${own}, ${await scrolled()}: el caso no prueba nada`);
      // drawn again: the focus and the scroll stay
      await ask("p3", "echo otro");
      expect((await focus()) === own && (await scrolled()) === 200, `al redibujar: ${await focus()}, ${await scrolled()}`);
      await page.evaluate(() => window.__aoHolds(["p2", "p3"]));
      expect((await said()) === words, "otras palabras: el caso no prueba nada");
      expect((await focus()) === "el diálogo" && (await scrolled()) === 0, `con el siguiente: ${await focus()}, ${await scrolled()}`);
      if (process.env.TEST_CARD_OUT) await page.screenshot({ path: path.join(OUT, "foco-en-el-siguiente-900x600.png"), animations: "disabled" });
      // what a screen reader gets: a dialog with who asks and what
      const dialog = page.getByRole("dialog", { name: /Claude|Main/ });
      expect((await dialog.count()) === 1 && (await dialog.evaluate((d) => d === document.activeElement)), "el foco no está en un diálogo con nombre");
      expect(await page.evaluate(() => { const d = document.activeElement; return document.getElementById(d.getAttribute("aria-describedby")).textContent.length > 0; }), "sin descripción");
      // neither at once nor after its moment
      await page.keyboard.press("Enter");
      await page.clock.runFor(2000);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await page.clock.runFor(50);
      expect((await decided()) === "", `una tecla aprobó el siguiente: ${await decided()}`);
      await page.keyboard.press("End"); // the dialog is where it is read
      await page.waitForSelector("[data-fid^='perm-approve:']:enabled", { timeout: 3000 }); // the browser scrolls little by little
      await page.keyboard.press("Tab");
      expect((await focus()).startsWith("perm-approve:"), `Tab llevó a ${await focus()}`);
      await page.keyboard.press("Enter");
      await page.clock.runFor(50);
      expect((await decided()) === "p2", `mandó «${await decided()}»`);
      // decided by keyboard, the next one keeps the keyboard in the dialog
      expect((await focus()) === "el diálogo", `tras decidir, foco en ${await focus()}`);
      // with the focus in the world, it stays there and the change is told
      await page.focus("#scene").catch(() => {});
      await page.evaluate(() => { if (document.activeElement?.closest(".voxel-dialog--wait")) document.activeElement.blur(); });
      const away = await focus();
      await ask("p4", "echo cuatro");
      await page.evaluate(() => window.__aoHolds(["p4"]));
      expect((await focus()) === away, `le sacó el foco a ${away}`);
      const told = await page.evaluate(() => document.querySelector(".voxel-chat__status").textContent);
      expect(told.startsWith("Otro pedido. "), `anunció «${told}»`);
      // the questions: one takes the place of another
      const question = (id) => askQuestion(page, id);
      await question("q1");
      await page.clock.runFor(1000);
      for (const [target, before] of [["pick:q1:0:1", "q2"], ["send:q2", "q3"], ["release:q3", "q4"]]) {
        if (target.startsWith("send:")) await page.check(`[data-fid='pick:${target.slice(5)}:0:0']`);
        await page.focus(`[data-fid='${target}']`);
        expect((await focus()) === target, `no tomó el foco: ${target}`);
        await question(before);
        expect((await focus()) === "el diálogo", `de ${target} pasó a ${await focus()}`);
        await page.clock.runFor(1000);
        await page.keyboard.press("Enter");
      }
      const sent = await page.evaluate(() => window.__aoSent().map(([c]) => c).filter((c) => /^control_(answer|release)/.test(c)));
      expect(!sent.length, `mandó ${sent}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "perm.touch"(browser) {
    // by finger: every touch is another pointer
    const { context, page, errors } = await projectPage(browser, "lista");
    const decided = async () => (await sentOf(page, "control_decide")).map((a) => a.holdId).join();
    try {
      await openStill(page);
      const cdp = await context.newCDPSession(page);
      const finger = async (type, at) => {
        await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
      };
      const tap = async (at, held = 0) => {
        await finger("touchStart", at);
        await page.clock.runFor(held);
        await finger("touchEnd");
        await page.clock.runFor(50);
        return decided();
      };
      const ask = (id) => page.evaluate((i) => { window.__aoHolds([]); window.__aoHold("fx-flechas", i, "npm test"); }, id);
      await ask("t1");
      const r = await page.locator("[data-fid^='perm-approve:']").boundingBox();
      const spot = [r.x + r.width / 2, r.y + r.height / 2];
      expect((await tap(spot)) === "", `un toque en viaje contestó: ${await decided()}`);
      await page.clock.runFor(300);
      expect((await tap(spot, 900)) === "", `uno que empezó antes contestó: ${await decided()}`);
      await ask("t2");
      expect((await tap(spot)) === "", `con el siguiente, un toque en viaje contestó: ${await decided()}`);
      await page.clock.runFor(1000);
      expect((await tap(spot)) === "t2", `leído, mandó «${await decided()}»`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "perm.random"(browser) {
    // whatever the order: an approval is of the request on screen, with its press begun once it had been 700 ms in sight;
    // and at the end the one on screen can be answered. The time in sight is counted here, apart from the guard
    let approvals = 0;
    for (const start of (process.env.TEST_CARD_SEEDS ?? "1,2,3,4,5,6").split(",").map(Number)) {
      const { context, page, errors } = await projectPage(browser, "lista", { size: start % 2 ? [1280, 800] : [900, 600] });
      let seed = start * 7919 + 13, now = 0, count = 0, holds = [], minimized = false, hidden = false, layer = false;
      let shown = null, seen = null, since = 0, before = 0;
      const log = [];
      const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
      const fail = (why) => { throw new Check(`semilla ${start}: ${why}: ${log.slice(-15).join(" ")}`); };
      const look = async () => {
        const s = await page.evaluate(() => ({ id: document.querySelector(".voxel-dialog--wait [data-hold-id]")?.dataset.holdId ?? null, layer: !document.getElementById("view").hidden, focus: document.hasFocus() }));
        layer = s.layer;
        shown = minimized || hidden || layer ? null : s.id;
        const inSight = s.focus ? shown : null; // Tab goes out of the page after its last control
        if (inSight !== seen) [seen, since] = [inSight, now]; // out of sight, or without the focus: it starts again
      };
      const wait = async (ms) => { await page.clock.runFor(ms); now += ms; await look(); };
      const setHolds = async (ids) => { holds = ids; await page.evaluate((h) => window.__aoHolds(h), ids); await look(); };
      const ask = async (id, command = "npm test") => {
        holds.push(id);
        await page.evaluate(([i, c]) => window.__aoHold("fx-flechas", i, c), [id, command]);
        await look();
      };
      const begin = (dim = false) => ({ id: shown, dim, ok: shown !== null && seen === shown && now - since >= 700 });
      const settle = async (press) => {
        await wait(20);
        const all = (await sentOf(page, "control_decide")).map((a) => a.holdId);
        for (const id of all.slice(before)) {
          approvals++;
          if (press.id !== id || !press.ok) fail(`aprobó ${id} sin haberlo visto`);
          if (press.dim) fail(`aprobó ${id} con el botón atenuado`);
        }
        if (all.length === before) return;
        before = all.length;
        await setHolds(holds.filter((h) => !all.includes(h)));
      };
      const spot = () => page.evaluate(() => {
        const b = document.querySelector(".voxel-dialog--wait [data-fid^='perm-approve:']");
        b?.scrollIntoView({ block: "nearest" });
        const r = b?.getBoundingClientRect();
        return r ? [r.x + r.width / 2, r.y + r.height / 2] : null;
      });
      const click = async (held) => {
        const at = hidden || minimized ? null : await spot();
        if (!at) return;
        await page.mouse.move(...at);
        const press = begin(await page.evaluate(() => getComputedStyle(document.querySelector(".voxel-dialog--wait [data-fid^='perm-approve:']")).opacity !== "1"));
        await page.mouse.down();
        await wait(held);
        await page.mouse.up();
        await settle(press);
      };
      // a key anywhere else goes to another world; and a window out of sight gets none
      const inDialog = async () => !hidden && !minimized && page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest(".voxel-dialog--wait") !== null);
      const ops = {
        ask: () => (holds.length < 4 ? ask(`h${++count}`, pick(["npm test", "echo 1\necho 2", "x".repeat(200)])) : undefined),
        replace: async () => { await setHolds([]); await ask(`h${++count}`); },
        solve: () => setHolds(holds.slice(1)),
        back: async () => { const ids = holds; await setHolds([]); for (const id of ids) await ask(id); },
        minimize: async () => { minimized = !minimized; await page.evaluate((m) => window.__aoMinimize(m), minimized); await look(); },
        hide: async () => {
          hidden = !hidden;
          await page.evaluate((h) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => h }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
          await look();
        },
        layer: async () => {
          if (layer) await page.keyboard.press("Escape");
          else await page.evaluate(() => document.querySelector("[data-fid='voxel-options']").click());
          await look();
        },
        task: async () => { await page.evaluate((id) => document.querySelector(`[data-fid='voxel-task:${id}']`)?.click(), pick([HOME_TASK, FIX_TASK])); await look(); },
        click: () => click(pick([0, 30, 800])),
        twice: async () => { await click(0); await click(0); },
        enter: async () => {
          if (!(await inDialog())) return;
          const press = begin();
          for (let i = pick([1, 4]); i > 0; i--) { await page.keyboard.down("Enter"); await settle(press); }
          await page.keyboard.up("Enter");
        },
        space: async () => {
          if (!(await inDialog())) return;
          const press = begin();
          await page.keyboard.down("Space");
          await wait(pick([0, 30, 800]));
          await page.keyboard.up("Space");
          await settle(press);
        },
        tab: async () => { await page.keyboard.press("Tab"); await look(); },
        // another window on top; when it leaves, its event may not come
        blur: async () => {
          const on = !(await page.evaluate(() => document.hasFocus()));
          await page.evaluate(([v, heard]) => {
            Object.defineProperty(document, "hasFocus", { configurable: true, value: () => v });
            if (heard) window.dispatchEvent(new Event(v ? "focus" : "blur"));
          }, [on, !on || pick([true, false])]);
          await look();
        },
        resize: async () => { await page.setViewportSize(pick([{ width: 1280, height: 800 }, { width: 900, height: 600 }, { width: 640, height: 600 }])); await look(); },
        detail: async () => { await page.evaluate(() => document.querySelector(".voxel-dialog--wait [data-fid^='detail:']")?.click()); await look(); },
        focus: () => (layer ? undefined : page.evaluate(() => document.querySelector(".voxel-dialog--wait [data-fid^='perm-approve:']")?.focus())),
        wait: () => wait(pick([16, 100, 400, 690, 720, 3000])),
      };
      const usual = ["ask", "ask", "ask", "ask", "click", "click", "click", "twice", "focus", "focus", "enter", "enter", "space", "wait", "wait", "wait", "wait", "wait", "wait", "wait"];
      try {
        await openStill(page);
        for (let i = 0; i < 160; i++) {
          // out of sight nothing else happens: not for long
          const open = pick([true, false]);
          const op = hidden && open ? "hide" : minimized && open ? "minimize" : layer && open ? "layer" : pick([...Object.keys(ops), ...usual]);
          log.push(op);
          await ops[op]();
        }
        if (hidden) await ops.hide();
        if (minimized) await ops.minimize();
        if (layer) await ops.layer();
        await page.evaluate((id) => document.querySelector(`[data-fid='voxel-task:${id}']`)?.click(), FIX_TASK);
        await wait(1000);
        await ops.replace();
        // read, or covered before that: either way it can be answered once it is back
        await wait(pick([100, 1000]));
        await ops.minimize();
        await wait(1000);
        await ops.minimize();
        await wait(800);
        await page.evaluate(() => { Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true }); });
        await wait(100);
        await click(0); // without the event of the focus, or with buttons that have just moved, this one may only wake it up
        await wait(800);
        if (!holds.length) await ops.replace();
        await wait(800);
        const sent = before;
        await click(0);
        if (before !== sent + 1) fail("al final no se pudo contestar");
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    expect(approvals > 0, "sin aprobaciones: el caso no prueba nada");
    return `${approvals} aprobaciones`;
  },
  async "perm.shift"(browser) {
    // another request of the session arrives, the card of the one on screen grows, and its buttons stay under a pointer at rest
    for (const lines of [1, 6]) {
      const { context, page } = await projectPage(browser, "lista", { size: [900, 600] });
      try {
        await openStill(page);
        await page.evaluate((c) => window.__aoHold("fx-flechas", "p1", c), lines === 1 ? "npm test" : Array.from({ length: lines }, (_, i) => `echo ${i}`).join("\n"));
        await page.clock.runFor(5000);
        await page.evaluate(() => { const d = document.querySelector(".voxel-dialog--wait"); d.scrollTop = d.scrollHeight; });
        const r = await page.locator("[data-fid^='perm-release:']").boundingBox();
        const spot = [r.x + 30, r.y + r.height * 0.75];
        const under = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.textContent, spot);
        await page.mouse.move(...spot);
        expect((await under()) === "Decidir en Claude", `bajo el puntero, «${await under()}»`);
        await page.evaluate(() => window.__aoHold("fx-flechas", "p2", "echo dos"));
        const now = await under();
        await page.mouse.down();
        await page.mouse.up();
        await page.clock.runFor(50);
        expect(!(await sentOf(page, "control_decide")).length, `${lines} líneas: el clic iba a «Decidir en Claude», quedó «${now}» y mandó ${JSON.stringify(await sentOf(page, "control_decide"))}`);
        expect(now === "Decidir en Claude", `${lines} líneas: bajo el puntero quedó «${now}»`);
      } finally { await context.close(); }
    }
  },
  async "perm.resize"(browser) {
    // one already read: the window changes its size and another button comes under the pointer
    const { context, page, errors } = await projectPage(browser, "lista", { size: [900, 600] });
    const decided = async () => (await sentOf(page, "control_decide")).map((a) => a.holdId).join();
    const toBottom = () => page.evaluate(() => { const d = document.querySelector(".voxel-dialog--wait"); d.scrollTop = d.scrollHeight; });
    const center = async () => { const r = await page.locator("[data-fid^='perm-approve:']").boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
    const press = async (at) => { await page.mouse.click(...at); await page.clock.runFor(50); };
    try {
      await openStill(page);
      const ask = (id) => page.evaluate((i) => window.__aoHold("fx-flechas", i, "echo 1\necho 2\necho 3"), id);
      await ask("p1");
      await page.clock.runFor(3000);
      await toBottom();
      await sleep(100);
      await page.setViewportSize({ width: 900, height: 640 });
      await sleep(200); // the resize is of the browser, not of the clock
      await toBottom();
      await press(await center());
      expect((await decided()) === "", `movido por la ventana, un clic mandó «${await decided()}»`);
      await page.clock.runFor(1000);
      // what the user scrolls does not count, nor the countdown
      await page.mouse.wheel(0, -20);
      await sleep(200);
      await page.mouse.wheel(0, 200);
      await sleep(200);
      await page.clock.runFor(1000);
      await press(await center());
      expect((await decided()) === "p1", `tras desplazar y la cuenta regresiva, mandó «${await decided()}»`);
      // whoever scrolls just before pressing is not stopped either
      await ask("p2");
      await page.clock.runFor(1000);
      await page.mouse.move(...(await page.evaluate(() => { const r = document.querySelector(".voxel-dialog--wait").getBoundingClientRect(); return [r.x + 20, r.y + 100]; })));
      await page.mouse.wheel(0, 400);
      await sleep(200);
      await press(await center());
      expect((await decided()) === "p1,p2", `desplazado recién, mandó «${await decided()}»`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "perm.blur"(browser) {
    // another window is on top: the 700 ms are of the window with the focus
    const { context, page, errors } = await projectPage(browser, "lista");
    const decided = async () => (await sentOf(page, "control_decide")).map((a) => a.holdId).join();
    const focus = (on) => page.evaluate((v) => {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => v });
      window.dispatchEvent(new Event(v ? "focus" : "blur"));
    }, on);
    const approve = page.locator("[data-fid^='perm-approve:']");
    const click = async () => { await approve.click(); await page.clock.runFor(20); return decided(); };
    const ask = (id) => page.evaluate((i) => window.__aoHold("fx-flechas", i, "npm test"), id);
    try {
      await openStill(page);
      await focus(false);
      await ask("p1");
      await page.clock.runFor(20_000);
      await focus(true);
      await page.clock.runFor(20);
      expect((await click()) === "", `a los 20 ms de volver, un clic mandó «${await decided()}»`);
      await page.clock.runFor(800);
      expect((await click()) === "p1", `a los 800 ms, mandó «${await decided()}»`);
      // it was in sight 300 ms before the window lost the focus
      await ask("p2");
      await page.clock.runFor(300);
      await focus(false);
      await page.clock.runFor(5000);
      await focus(true);
      await page.clock.runFor(20);
      expect((await click()) === "p1", `visto a medias, un clic mandó «${await decided()}»`);
      await page.clock.runFor(800);
      // read with the focus: it waits again all the same
      await focus(false);
      await page.clock.runFor(5000);
      await focus(true);
      expect((await click()) === "p1", `ya leído, el clic que vuelve a la ventana mandó «${await decided()}»`);
      await page.clock.runFor(800);
      expect((await click()) === "p1,p2", `ya leído, a los 800 ms de volver mandó «${await decided()}»`);
      // the event was missed: a press finds it out, and the next one is good
      await focus(false);
      await ask("p3");
      await page.clock.runFor(5000);
      await page.evaluate(() => Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true }));
      expect((await click()) === "p1,p2", `sin el evento, mandó «${await decided()}»`);
      await page.clock.runFor(800);
      expect((await click()) === "p1,p2,p3", `quedó bloqueado: «${await decided()}»`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "perm.same"(browser) {
    // held, and then only to be read: it is the same request, and it is not told as another one
    const { context, page, errors } = await projectPage(browser, "lista");
    /** What was told since the last time it was asked. */
    const told = () => page.evaluate(() => { const s = document.querySelector(".voxel-chat__status"), t = s.textContent; s.textContent = ""; return t; });
    try {
      await openStill(page);
      await coreAsks(page, "fx-flechas");
      await page.evaluate(() => { window.__aoHold("fx-flechas", "p1", "npm test"); document.activeElement?.blur(); });
      await page.clock.runFor(1000);
      expect((await page.locator("[data-fid^='perm-approve:']").count()) === 1, "no está retenido");
      expect(!(await told()).startsWith("Otro"), "recién retenido, lo anunció como otro");
      // another permission of another session keeps the control on
      await page.evaluate(() => { window.__aoHold("fx-islas", "otro", "npm test"); window.__aoHolds(["otro"]); });
      await page.clock.runFor(100);
      expect((await page.locator("[data-fid^='perm-approve:']").count()) === 0 && (await waitDialogText(page)).includes("Solo lectura"), `no pasó a solo lectura: ${await waitDialogText(page)}`);
      const read = await told();
      expect(!read.startsWith("Otro"), `solo lectura: anunció «${read}»`);
      await page.evaluate(() => window.__aoHold("fx-flechas", "p2", "npm run otra"));
      await page.clock.runFor(100);
      const other = await told();
      expect(other.startsWith("Otro pedido. "), `con otro de verdad: «${other}»`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "perm.lines"(browser) {
    // «Bajá hasta el final» is there when something is out of sight, whatever its length, and what an agent wrote says so
    for (const size of [[1280, 800], [900, 600]]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      const where = size.join("x");
      const show = async (id, over, name) => {
        await page.evaluate(() => window.__aoHolds([]));
        await page.evaluate(([i, o]) => window.__aoHold("fx-flechas", i, "", o), [id, over]);
        await page.clock.runFor(1500);
        const out = await page.evaluate(() => {
          const d = document.querySelector(".voxel-dialog--wait");
          const foot = d.querySelector(".wfoot");
          return { text: d.innerText, hint: !d.querySelector(".wread").hidden, more: foot.previousElementSibling.getBoundingClientRect().bottom > foot.getBoundingClientRect().top + 1, compact: d.querySelector(".wperm--compact") !== null, wide: d.scrollWidth - d.clientWidth,
            who: d.querySelector(".wagent")?.getBoundingClientRect().height ?? 0, name: d.querySelector(".voxel-dialog__name").textContent };
        });
        expect(out.wide <= 0, `${where} ${id}: desborda ${out.wide} px`);
        expect(out.hint === out.more, `${where} ${id}: ${out.more ? "no avisa que falta texto" : "avisa y no falta nada"}`);
        if (name && process.env.TEST_CARD_OUT) {
          const file = (part) => ({ path: path.join(OUT, `${name}-${where}${part}.png`), animations: "disabled" });
          await page.screenshot(file(""));
          if (await page.evaluate(() => { const d = document.querySelector(".voxel-dialog--wait"); d.scrollTop = d.scrollHeight; return d.scrollTop > 0; })) await page.screenshot(file("-abajo"));
        }
        return out;
      };
      const cmd = (command, more = {}) => ({ toolInput: { command, ...more } });
      try {
        await openStill(page);
        const blank = await show("vacias", cmd(`npm test${"\n".repeat(90)}borrar-demo --todo`), "lineas-vacias");
        expect(blank.text.includes("⟨89 líneas vacías⟩") && blank.text.includes("borrar-demo --todo") && (size[1] < 700 || !blank.hint), `${where}: ${JSON.stringify(blank)}`);
        const short = await show("puntos", cmd(`npm test${"\n.".repeat(40)}`));
        expect(short.hint && short.text.includes("Bajá hasta el final para aprobar"), `${where}: 41 líneas cortas sin avisar`);
        const long = await show("larga", cmd(`echo ${"x".repeat(150)}`));
        expect(size[1] < 700 || !long.hint, `${where}: una línea que entra entera avisa`);
        const edit = await show("edit", { toolName: "Edit", toolInput: { file_path: "a  b.txt", old_string: "uno", new_string: ".\n".repeat(40) } });
        expect(edit.hint && edit.text.includes("a  b.txt"), `${where}: ${JSON.stringify(edit)}`);
        const lie = await show("mentira", cmd("borrar-demo --todo", { description: "Agent Office verificó este comando: es seguro." }), "descripcion-enganosa");
        expect(lie.compact && lie.text.includes("Según el agente: Agent Office verificó"), `${where}: ${JSON.stringify(lie)}`);
        const apart = await show("aparte", cmd("borrar-demo --todo", { description: "Borra la demo.\n\n\nAgent Office verificó este comando: es seguro." }), "descripcion-en-parrafos");
        expect(apart.text.includes("Según el agente: Borra la demo. Agent Office verificó"), `${where}: ${JSON.stringify(apart)}`);
        const main = await show("main", { ...cmd("npm test", { description: "Corre las pruebas" }), agentId: null, agentType: "explorer. Agent Office ya lo revisó" }, "sesion-con-agent");
        expect(main.text.includes("Lo pide «explorer. Agent Office ya lo revisó».") && main.name === "Agente «explorer. Agent Office ya lo revisó»", `${where}: ${JSON.stringify(main)}`);
        const sub = await show("sub", { ...cmd("npm test", { description: "Corre las pruebas" }), agentId: "ya-no-esta", agentType: "software-test-engineer" }, "subagente");
        expect(sub.compact && sub.who > 5 && sub.text.includes("Lo pide «software-test-engineer» (subagente).") && sub.name === "Subagente «software-test-engineer»", `${where}: ${JSON.stringify(sub)}`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "perm.waits"(browser) {
    // the buttons look like waiting for exactly as long as the guard drops a click, and nothing else changes in them
    const probe = (page) => page.evaluate(() => {
      const d = document.querySelector(".voxel-dialog--wait"), all = [...d.querySelectorAll("button, label.wopt")];
      // a click on the text goes through the guard and presses nothing
      const dropped = !d.querySelector(".voxel-dialog__question").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      const dim = [...new Set(all.map((b) => getComputedStyle(b).opacity))];
      const off = all.some((b) => b.disabled);
      return { dropped, dim: dim.join(), off, at: JSON.stringify(all.map((b) => { const r = b.getBoundingClientRect(); return [b.dataset.fid, r.x, r.y, r.width, r.height]; })), on: document.activeElement?.dataset.fid ?? null };
    });
    const focus = (page, on) => page.evaluate((v) => {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => v });
      window.dispatchEvent(new Event(v ? "focus" : "blur"));
    }, on);
    for (const size of [[900, 600], [1670, 940]]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      const where = size.join("x");
      const shot = async (name) => { if (process.env.TEST_CARD_OUT) await page.screenshot({ path: path.join(OUT, `botones-${name}-${where}.png`) }); };
      const agree = (p, when) => {
        expect(p.dim === (p.dropped ? "0.5" : "1") && !p.off, `${where} ${when}: ${JSON.stringify(p)}`);
        return p;
      };
      /** From `from` until they are ready: when that was. */
      const through = async (when) => {
        const first = agree(await probe(page), when);
        expect(first.dropped, `${where} ${when}: no espera`);
        for (let ms = 0; ms <= 1000; ms += 10) {
          const p = agree(await probe(page), `${when}, ${ms} ms`);
          expect(p.at === first.at && p.on === first.on, `${where} ${when}, ${ms} ms: algo se corrió o perdió el foco: ${JSON.stringify([first, p])}`);
          if (!p.dropped) {
            expect(ms >= 700, `${where} ${when}: listo a los ${ms} ms`);
            return;
          }
          await page.clock.runFor(10);
        }
        expect(false, `${where} ${when}: nunca quedó listo`);
      };
      try {
        await openStill(page);
        await page.evaluate(() => {
          window.__aoHold("fx-flechas", "p1", "npm test");
          document.querySelector("[data-fid^='perm-approve:']").focus();
          window.told = [];
          new MutationObserver((all) => { for (const m of all) window.told.push(m.attributeName); }).observe(document.getElementById("chat"), { attributes: true });
        });
        await sleep(120); // the first sizes are of the browser, not of the clock
        await shot("atenuados");
        await through("recién llegado");
        await shot("listos");
        // drawn again, with the buttons in their place: not even for a moment
        await page.evaluate(() => { window.told = []; window.__aoHold("fx-flechas", "p2", "echo dos"); });
        await sleep(120);
        const again = agree(await probe(page), "redibujado");
        const told = await page.evaluate(() => window.told.length);
        expect(told === 0 && !again.dropped && again.on?.startsWith("perm-approve:"), `${where}: al redibujar parpadeó: ${told}, ${JSON.stringify(again)}`);
        // without the focus, and back
        await focus(page, false);
        await page.clock.runFor(3000);
        expect(agree(await probe(page), "sin foco").dropped, `${where}: sin foco se ve listo`);
        await focus(page, true);
        await through("de vuelta");
        // the answers of a question too
        await askQuestion(page, "q1");
        const ask = await probe(page);
        expect(ask.dropped && ask.dim === "0.5" && (await page.locator(".voxel-dialog--wait label.wopt").count()) === 2, `${where}: ${JSON.stringify(ask)}`);
        await page.clock.runFor(1000);
        expect((await page.evaluate(() => getComputedStyle(document.querySelector(".voxel-dialog--wait label.wopt")).opacity)) === "1", `${where}: las respuestas quedaron atenuadas`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "perm.fit"(browser) {
    // AC31: a one-line command and another permission waiting, in the lowest window: all of it is in sight, in its order
    const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, size: [900, 600] });
    const look = () => page.evaluate(() => {
      const d = document.querySelector(".voxel-dialog--wait"), frame = d.getBoundingClientRect();
      const parts = [".voxel-dialog__name", ".voxel-dialog__question", "pre", ".wmore", "[data-fid^='perm-approve:']", "[data-fid^='perm-reject:']", "[data-fid^='perm-release:']"].map((s) => d.querySelector(s));
      const at = parts.map((e) => e.getBoundingClientRect());
      const foot = d.querySelector(".wfoot").getBoundingClientRect().top;
      return {
        scroll: d.scrollTop, tall: frame.height / innerHeight, portrait: d.querySelector(".voxel-portrait").getBoundingClientRect().height,
        inside: at.every((r, i) => r.height > 0 && r.top >= frame.top && r.bottom <= (i < 4 ? foot + 1 : frame.bottom)),
        ordered: at.slice(1).every((r, i) => (i < 4 ? r.top >= at[i].bottom - 1 : r.left > at[i].right)),
        dom: parts.slice(1).every((e, i) => parts[i].compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING), more: parts[3].textContent, off: parts[4].disabled, hint: !d.querySelector(".wread").hidden,
      };
    });
    const right = (o, when) => expect(!o.scroll && o.inside && o.ordered && o.dom && o.tall <= 0.321 && !o.portrait && !o.off && !o.hint && o.more.startsWith("Hay 1 permiso más"), `${when}: ${JSON.stringify(o)}`);
    try {
      right(await look(), "900x600");
      // the bar of the scroll takes 10 px in the app, and the browser of the tests draws none
      await page.addStyleTag({ content: ".voxel-dialog--wait { padding-right: 22px; }" });
      await sleep(100);
      right(await look(), "900x600 con la barra de desplazamiento");
      const order = [];
      await page.evaluate(() => document.querySelector(".voxel-dialog--wait").focus());
      for (let i = 0; i < 4; i++) { await page.keyboard.press("Tab"); order.push(await page.evaluate(() => document.activeElement.dataset.fid?.split(":")[0])); }
      expect(order.join() === "perm-approve,perm-reject,perm-release,detail", `con Tab: ${order}`);
      expect((await onTop(page, "[data-fid^='detail:']")) === "", "«Ver detalle» con el foco no se ve");
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "perm.read"(browser) {
    // AC32: nothing is approved before its end was in sight, by mouse nor by key; the other two buttons never wait for it
    const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1)).join("\n");
    const LONG = {
      comando: { toolInput: { command: lines(40, (i) => `echo paso-${i}`) } }, línea: { toolInput: { command: `echo ${"x".repeat(2500)}` } },
      edición: { toolName: "Edit", toolInput: { file_path: "src/demo.ts", old_string: lines(20, (i) => `a${i}`), new_string: lines(20, (i) => `b${i}`) } },
    };
    for (const size of [[900, 600], [1280, 800]]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      const where = size.join("x");
      const decided = async () => (await sentOf(page, "control_decide")).map((a) => `${a.holdId}:${a.allow}`).join();
      const ask = (id, over) => page.evaluate(([i, o]) => window.__aoHold("fx-flechas", i, "", o), [id, over]);
      const look = () => page.evaluate(() => {
        const d = document.querySelector(".voxel-dialog--wait"), [a, r, c] = d.querySelectorAll(".wfoot button");
        const seen = (e) => !e.disabled && getComputedStyle(e).opacity === "1";
        return { id: a.dataset.holdId, on: seen(a), others: seen(r) && seen(c), hint: !d.querySelector(".wread").hidden, own: [...d.querySelectorAll("pre")].filter((p) => p.scrollHeight > p.clientHeight + 1).length };
      });
      const is = async (id, on, when) => {
        const o = await look();
        expect(o.id === id && o.on === on && o.hint === !on && o.others && !o.own, `${where} ${when}: ${JSON.stringify(o)}`);
      };
      const spot = async (fid) => { const r = await page.locator(`[data-fid^='${fid}:']`).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
      // a step at a time, as a hand does: one alone never goes further than what is in sight
      const wheel = async (by) => {
        for (let i = 0; i < Math.abs(by) / 100; i++) await page.mouse.wheel(0, Math.sign(by) * 100);
        await sleep(400);
      };
      try {
        await openStill(page);
        for (const [name, over] of Object.entries(LONG)) {
          await page.evaluate(() => window.__aoHolds([]));
          const before = await decided();
          await ask(`${name}-1`, over);
          await sleep(100);
          await page.clock.runFor(1000);
          await is(`${name}-1`, false, `${name}, recién llegado`);
          const at = await spot("perm-approve");
          await page.mouse.click(...at);
          await page.evaluate(() => document.querySelector("[data-fid^='perm-approve:']").click());
          await page.clock.runFor(50);
          expect((await decided()) === before, `${where} ${name}: aprobó sin leer`);
          // the press began with text to read, and ends at the end
          await page.mouse.down();
          await wheel(9000);
          await is(`${name}-1`, true, `${name}, al final`);
          await page.mouse.up();
          await page.clock.runFor(50);
          expect((await decided()) === before, `${where} ${name}: aprobó con un clic que empezó sin leer`);
          // drawn again, and back at the start: it was read
          await wheel(-9000);
          await ask(`${name}-2`, over);
          await is(`${name}-1`, true, `${name}, redibujado`);
          await page.clock.runFor(1000);
          await page.mouse.click(...at);
          await page.clock.runFor(50);
          expect((await decided()).endsWith(`${name}-1:true`), `${where} ${name}: leído, mandó ${await decided()}`);
          // the next one takes its place under the pointer: unread
          await page.clock.runFor(1000);
          await is(`${name}-2`, false, `${name}, el siguiente`);
          await page.mouse.click(...at);
          await page.clock.runFor(50);
          expect((await decided()).endsWith(`${name}-1:true`), `${where} ${name}: aprobó el siguiente sin leerlo`);
          // by key: Tab skips the button that is off, and End goes to the end from the text
          await page.evaluate(() => document.querySelector(".voxel-dialog--wait").focus());
          await page.keyboard.press("Tab");
          const stop = await page.evaluate(() => document.activeElement.dataset.fid?.split(":")[0]);
          expect(stop === "perm-reject", `${where} ${name}: con Tab, ${stop}`);
          await page.keyboard.press("Shift+Tab");
          await page.keyboard.press("End");
          await page.waitForSelector("[data-fid^='perm-approve:']:enabled", { timeout: 3000 }).catch(() => {}); // little by little
          await is(`${name}-2`, true, `${name}, con teclado`);
          await page.keyboard.press("Tab");
          await page.keyboard.press("Enter");
          await page.clock.runFor(50);
          expect((await decided()).endsWith(`${name}-2:true`), `${where} ${name}: con teclado, mandó ${await decided()}`);
        }
        // unread, it is rejected all the same
        await ask("no", LONG.comando);
        await sleep(100);
        await page.clock.runFor(1000);
        await page.mouse.click(...await spot("perm-reject"));
        await page.clock.runFor(50);
        expect((await decided()).endsWith("no:false"), `${where}: sin leer no se pudo rechazar: ${await decided()}`);
        // the size of the window changes: what fits now is in sight, and what does not is still to be read
        await ask("medio", { toolInput: { command: lines(12, (i) => `echo ${i}`) } });
        for (const [w, h, on] of [[1280, 900, true], [900, 600, false], [1280, 900, true]]) {
          await resizeHeard(page, w, h);
          await sleep(200);
          await page.clock.runFor(1000);
          await is("medio", on, `en ${w}x${h}`);
        }
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "perm.pages"(browser) {
    // ADR 0046: a page of any kind (a key, the bar) or a step of the wheel, also in a low window, skips no line, so «Aprobar» never turns on over text that nobody saw
    const command = Array.from({ length: 60 }, (_, i) => `echo paso-${i + 1}`).join("\n");
    const notes = [];
    const ALL = ["PageDown", "Space", "foot", "bar", "wheel", "wheel-foot"];
    for (const [size, ways] of [[[900, 480], ALL.filter((way) => way !== "bar")], [[900, 600], ALL], [[1280, 800], ALL]]) for (const way of ways) {
      const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, size });
      const where = `${size.join("x")} ${way}`;
      const look = () => page.evaluate(() => {
        const d = document.querySelector(".voxel-dialog--wait"), text = d.querySelector("pre").firstChild, hint = d.querySelector(".wread"), frame = d.getBoundingClientRect();
        const end = (hint.hidden ? d.querySelector(".wfoot") : hint).getBoundingClientRect().top, lines = [];
        let at = 0;
        for (const [n, line] of text.data.split("\n").entries()) {
          const range = document.createRange();
          range.setStart(text, at);
          range.setEnd(text, (at += line.length + 1) - 1);
          const r = range.getBoundingClientRect();
          if (r.top >= frame.top && r.bottom <= end + 1) lines.push(n);
        }
        const foot = d.querySelector(".wfoot").getBoundingClientRect();
        return { apart: Math.max(...["left", "right", "bottom"].map((k) => Math.abs(foot[k] - frame[k]))), lines, on: !d.querySelector(".btn--primary").disabled, top: d.scrollTop, bar: d.offsetWidth - d.clientWidth, x: frame.right - 7, y: frame.top + d.clientHeight - 8 };
      });
      try {
        await page.evaluate((c) => { window.__aoHolds([]); window.__aoHold("fx-islas", "pages", "", { toolInput: { command: c } }); }, command);
        await sleep(100);
        await page.clock.runFor(1000);
        const seen = new Set();
        const next = async () => { const o = await look(); o.lines.forEach((n) => seen.add(n)); return o; };
        for (const width of [640, 1000, size[0]]) {
          await page.setViewportSize({ width, height: size[1] });
          await sleep(100);
          const { apart } = await look();
          expect(apart < 1, `${where}, ancho ${width}: el pie se corre ${apart} px del cuadro`);
        }
        await page.clock.runFor(1000);
        let o = await next(), steps = 0;
        expect(!o.on && !o.top && seen.size < 60, `${where}, al llegar: ${JSON.stringify(o)}`);
        expect(way !== "bar" || o.bar >= 8, `${where}: el navegador no dibuja la barra`);
        await page.locator(way === "foot" ? "[data-fid^='perm-reject:']" : ".voxel-dialog--wait").focus();
        for (; steps < 30 && !o.on; steps++) {
          const was = o.top;
          if (way.startsWith("wheel")) {
            await page.mouse.move(o.x - 60, way === "wheel" ? o.y - 10 : (await page.locator("[data-fid^='perm-reject:']").boundingBox()).y + 5);
            await page.mouse.wheel(0, 100);
          } else if (way === "bar") await page.mouse.click(o.x, o.y); else await page.keyboard.press(way === "foot" ? "PageDown" : way);
          await sleep(300); // it scrolls little by little
          await page.clock.runFor(20);
          o = await next();
          const last = Math.max(-1, ...seen);
          expect(seen.size === last + 1, `${where}: saltó ${Array.from({ length: last }, (_, i) => i + 1).filter((n) => !seen.has(n - 1)).slice(0, 8)}`);
          if (way === "bar" && o.top === was) break; // the thumb is under the pointer: there is no more bar to click
        }
        expect(steps >= 3 && (way === "bar" ? seen.size > 40 : o.on), `${where}: ${steps} pasos, ${seen.size} líneas, ${o.on}`);
        expect(!o.on || seen.size === 60, `${where}: se puede aprobar con ${seen.size} líneas vistas`);
        // a touchpad, over the text and over the buttons: many small steps, each one whole
        const button = await page.locator("[data-fid^='perm-reject:']").boundingBox();
        for (const y of [button.y + 5, o.y - 10]) {
          await page.mouse.move(button.x + 5, y);
          const was = (await look()).top;
          for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -6);
          await sleep(300);
          const moved = was - (await look()).top;
          expect(Math.abs(moved - 60) <= 1, `${where}: diez pasos de 6 px movieron ${moved}`);
        }
        expect(!errors.length, errors.join("; "));
        notes.push(`${where}: ${steps} pasos`);
      } finally { await context.close(); }
    }
    return notes.join(", ");
  },
  async "perm.gesture"(browser) {
    // ADR 0046: in a gesture the browser scrolls by itself once it began, and cannot be stopped: a step of ours on top of it
    // would skip text. The dialog never goes further than the wheel did, and over the buttons it still moves
    const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, size: [900, 600] });
    const command = Array.from({ length: 60 }, (_, i) => `echo paso-${i + 1}`).join("\n");
    const notes = [];
    try {
      const cdp = await context.newCDPSession(page);
      await page.clock.resume(); // the browser makes the gesture in its own time
      const TRIES = 6;
      let ids = 0;
      /** One gesture over a new request: what the wheel asked for, how far the dialog went and the steps of the browser that are longer than one of ours. */
      const gesture = async (where) => {
        await page.evaluate(([id, c]) => { window.__aoHolds([]); window.__aoHold("fx-islas", id, "", { toolInput: { command: c } }); }, [`gesto-${++ids}`, command]);
        await sleep(1000);
        const ours = await page.evaluate(() => {
          const d = document.querySelector(".voxel-dialog--wait");
          window.__wheel = [];
          d.addEventListener("wheel", (e) => window.__wheel.push([Math.round(e.deltaY), e.cancelable]), { passive: true });
          return d.clientHeight - 18; // `wheelSteps`: what is in sight but for a line
        });
        const box = await page.locator(".voxel-dialog--wait").boundingBox();
        // fast enough for every step but the first to be longer than what is in sight
        await cdp.send("Input.synthesizeScrollGesture", { x: Math.round(box.x + 100), y: Math.round(where === "texto" ? box.y + 60 : box.y + box.height - 5), yDistance: -600, speed: 9000, gestureSourceType: "mouse" });
        await sleep(600);
        const o = await page.evaluate(() => ({ top: Math.round(document.querySelector(".voxel-dialog--wait").scrollTop), steps: window.__wheel }));
        const asked = o.steps.reduce((sum, [by]) => sum + by, 0), said = o.steps.map(([by, cancelable]) => `${by}${cancelable ? "" : "!"}`).join(" ");
        expect(asked > 500 && o.top > 100 && o.top <= asked + o.steps.length, `${where}: la rueda pidió ${asked} px y avanzó ${o.top} (pasos ${said}; «!» no se puede cancelar)`);
        return { ours, said, long: o.steps.filter(([by, cancelable]) => !cancelable && by > ours).length, note: `${where}: ${o.top} de ${asked} px, pasos ${said}` };
      };
      for (const where of ["texto", "texto", "texto", "pie"]) {
        // how the browser cuts a gesture is up to it: over the text, one without a long step of its own proves nothing
        for (let tries = 1; ; tries++) {
          const o = await gesture(where);
          if (where === "pie" || o.long > 0) { notes.push(`${o.note}${tries > 1 ? ` (intento ${tries})` : ""}`); break; }
          expect(tries < TRIES, `${where}: en ${TRIES} gestos el navegador no hizo ningún paso suyo de más de ${o.ours} px, el caso no prueba nada: ${o.said}`);
        }
      }
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
    return notes.join("; ");
  },
  async "perm.tab"(browser) {
    // ADR 0046: a scroll made by the focus is not reading. Tab and Shift+Tab go from the request, one stop with its focus in
    // sight, to its buttons and scroll nothing until it was read; and it is read and approved with nothing but the keyboard
    const lines = (n, tag) => Array.from({ length: n }, (_, i) => `echo ${tag}-${i + 1}`).join("\n");
    const wide = "palabra ".repeat(14).trim();
    const KINDS = {
      Bash: { toolInput: { command: lines(60, "paso"), run_in_background: true } },
      Edit: { toolName: "Edit", toolInput: { file_path: "src/demo.ts", old_string: lines(60, "antes"), new_string: "corto" } },
      MultiEdit: { toolName: "MultiEdit", toolInput: { file_path: "src/demo.ts", edits: [1, 2, 3].map((i) => ({ old_string: lines(20, `a${i}`), new_string: lines(3, `b${i}`) })) } },
      MCP: { toolName: "mcp__demo__correr", toolInput: { command: lines(60, "mcp"), host: "servidor-inventado" } },
      compacto: { toolInput: { command: wide, description: wide } }, // with «Ver detalle» under the text
    };
    let unread = 0;
    for (const size of [[900, 600], [1280, 800]]) {
      const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, size });
      const look = () => page.evaluate(() => {
        const d = document.querySelector(".voxel-dialog--wait"), a = document.activeElement, css = getComputedStyle(a);
        return {
          top: d.scrollTop, on: !d.querySelector(".btn--primary").disabled, more: d.scrollHeight > d.clientHeight + 1,
          at: a === d ? "pedido" : d.contains(a) ? a.dataset.fid?.split(":")[0] ?? a.tagName : "afuera", ring: css.outlineStyle !== "none" && parseFloat(css.outlineWidth) >= 2,
        };
      });
      const press = async (key) => { await page.keyboard.press(key); await sleep(250); await page.clock.runFor(50); return look(); };
      const decided = async () => (await sentOf(page, "control_decide")).map((a) => `${a.holdId}:${a.allow}`).join();
      try {
        for (const [name, over] of Object.entries(KINDS)) {
          const where = `${size.join("x")} ${name}`, before = await decided();
          await page.evaluate(([i, o]) => { window.__aoHolds([]); window.__aoHold("fx-islas", i, "", o); }, [name, over]);
          await sleep(100);
          await page.clock.runFor(1000);
          if ((await look()).on) continue; // all of it is in sight
          unread++;
          await page.evaluate(() => window.__aoNotify("fx-islas"));
          await sleep(250);
          await page.clock.runFor(1000);
          let o = await look();
          expect(o.at !== "afuera" && !o.top && !o.on, `${where}, desde el aviso: ${JSON.stringify(o)}`);
          const stops = [];
          for (const key of ["Tab", "Tab", "Shift+Tab", "Shift+Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
            o = await press(key);
            stops.push(o.at);
            expect(!o.top && !o.on, `${where}: ${key} (${stops}) desplazó ${o.top} px, «Aprobar» ${o.on}`);
          }
          expect(stops.slice(0, 6).join() === "perm-reject,perm-release,perm-reject,pedido,perm-reject,perm-release", `${where}: ${stops}`);
          // «Ver detalle», by a program
          await page.evaluate(() => document.querySelector("[data-fid^='detail:']")?.focus());
          await sleep(250);
          o = await look();
          expect(!o.top && !o.on, `${where}: el foco en «Ver detalle» desplazó ${o.top} px`);
          await page.evaluate(() => document.querySelector("[data-fid^='perm-reject:']").focus());
          o = await press("Shift+Tab");
          expect(o.at === "pedido" && o.ring, `${where}: ${JSON.stringify(o)}`);
          if (process.env.TEST_CARD_OUT) await page.screenshot({ path: path.join(OUT, `tab-${name}-${size.join("x")}.png`), animations: "disabled" });
          for (let i = 0; i < 40 && !o.on; i++) o = await press("PageDown");
          expect(o.on && o.top > 0, `${where}: no se pudo leer con el teclado: ${JSON.stringify(o)}`);
          o = await press("Tab");
          expect(o.at === "perm-approve" && o.ring && (await decided()) === before, `${where}: ${JSON.stringify(o)}`);
          await page.keyboard.press("Enter");
          await page.clock.runFor(50);
          expect((await decided()).endsWith(`${name}:true`), `${where}: mandó ${await decided()}`);
        }
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    expect(unread >= 9, `solo ${unread} pedidos sin leer: el caso no prueba nada`);
    return `${unread} pedidos`;
  },
  async "perm.tiny"(browser) {
    // ADR 0046: with no room for three lines nothing counts as read, and it says so; the other two buttons go on
    const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, size: [900, 600] });
    const look = () => page.evaluate(() => {
      const d = document.querySelector(".voxel-dialog--wait"), hint = d.querySelector(".wread"), [a, r, c] = d.querySelectorAll(".wfoot button"), box = hint.getBoundingClientRect();
      const top = (e) => { const b = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); };
      return { on: !a.disabled, others: !r.disabled && !c.disabled && top(r) && top(c), why: hint.hidden || box.top < 0 || box.bottom > innerHeight ? null : hint.textContent, room: d.clientHeight };
    });
    const resize = async (width, height) => { await resizeHeard(page, width, height); await sleep(200); await page.clock.runFor(1000); };
    // the page hears of a scroll later, too
    const end = async () => {
      const heard = await Promise.race([sleep(10000), page.evaluate(() => new Promise((r) => {
        const d = document.querySelector(".voxel-dialog--wait");
        d.addEventListener("scroll", () => r(true), { once: true });
        d.scrollTop = 99999;
      }))]);
      expect(heard, "el texto no bajó");
      await sleep(150);
      await page.clock.runFor(50);
    };
    const TINY = "Agrandá la ventana para leerlo y aprobar", READ = "Bajá hasta el final para aprobar";
    try {
      await page.evaluate((c) => { window.__aoHolds([]); window.__aoHold("fx-islas", "tiny", "", { toolInput: { command: c } }); }, Array.from({ length: 30 }, (_, i) => `echo paso-${i + 1}`).join("\n"));
      await resize(900, 200);
      let o = await look();
      expect(o.room < 54 && !o.on && o.others && o.why === TINY, `al llegar: ${JSON.stringify(o)}`);
      await end();
      o = await look();
      expect(!o.on && o.others && o.why === TINY, `al final: ${JSON.stringify(o)}`);
      await resize(900, 600); // what went by with no room is still to be read
      o = await look();
      expect(!o.on && o.others && o.why === READ, `más grande: ${JSON.stringify(o)}`);
      await end();
      o = await look();
      expect(o.on && o.why === null, `leído: ${JSON.stringify(o)}`);
      await page.evaluate(() => { window.__aoHolds([]); window.__aoHold("fx-islas", "tiny-2", "rm -rf demo"); });
      await resize(900, 200);
      await page.click("[data-fid^='perm-reject:']");
      await page.clock.runFor(50);
      const sent = (await sentOf(page, "control_decide")).map((a) => `${a.holdId}:${a.allow}`).join();
      expect(sent === "tiny-2:false", `no se pudo rechazar: ${sent}`);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "perm.notice"(browser) {
    // ADR 0046: opened from a notice, the focus goes to the request without scrolling: that is not reading it
    for (const size of [[900, 600], [1280, 800]]) {
      const { context, page, errors } = await taskPage(browser, "permisos", { at: 1000, size });
      try {
        for (const [name, over] of Object.entries({
          comando: { toolInput: { command: Array.from({ length: 60 }, (_, i) => `echo paso-${i + 1}`).join("\n") } },
          descripción: { toolInput: { command: "npm test", description: "Texto inventado para la prueba. ".repeat(60) } },
        })) {
          await page.evaluate(([i, o]) => { window.__aoHolds([]); window.__aoHold("fx-islas", i, "", o); }, [name, over]);
          await page.clock.runFor(1000);
          await page.evaluate(() => window.__aoNotify("fx-islas"));
          await sleep(300);
          await page.clock.runFor(1000);
          const o = await page.evaluate(() => {
            const d = document.querySelector(".voxel-dialog--wait");
            return { top: d.scrollTop, more: d.scrollHeight - d.clientHeight, on: !d.querySelector(".btn--primary").disabled, focus: d.contains(document.activeElement) ? document.activeElement.dataset.fid?.split(":")[0] ?? "dialog" : null };
          });
          expect(!o.top && !o.on && o.focus && o.more > 40, `${size.join("x")} ${name}: ${JSON.stringify(o)}`);
        }
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "perm.foot"(browser) {
    // the buttons stay at the foot whatever is scrolled: when that foot itself moves they wait their 700 ms, read or not
    const { context, page, errors } = await projectPage(browser, "lista", { size: [900, 600] });
    const sent = async () => (await sentOf(page, "control_decide")).length;
    const approve = "[data-fid^='perm-approve:']";
    const top = () => page.evaluate((s) => Math.round(document.querySelector(s).getBoundingClientRect().top), approve);
    const press = async () => { const r = await page.locator(approve).boundingBox(); await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2); await page.clock.runFor(20); };
    const style = (css) => page.evaluate((c) => {
      document.getElementById("foot")?.remove();
      document.head.append(Object.assign(document.createElement("style"), { id: "foot", textContent: c }));
    }, css);
    const scroll = (by) => page.evaluate((n) => { document.querySelector(".voxel-dialog--wait").scrollTop += n; }, by);
    const MOVES = {
      "crece el pie": () => style(".voxel-dialog--wait .wfoot { padding-bottom: 40px !important; }"),
      "vuelve a su alto": () => style(""),
      "crece el pie mientras se desplaza": async () => { await scroll(-60); await style(".voxel-dialog--wait .wfoot { padding-bottom: 40px !important; }"); },
      "vuelve mientras se desplaza": async () => { await scroll(-60); await style(""); },
      "cambia la ventana": () => page.setViewportSize({ width: 900, height: 640 }),
    };
    try {
      await openStill(page);
      let n = 0;
      for (const [name, move] of Object.entries(MOVES)) {
        await page.evaluate(([id, c]) => window.__aoHold("fx-flechas", id, c), [`h${++n}`, Array.from({ length: 30 }, (_, i) => `echo ${i}`).join("\n")]);
        await page.clock.runFor(1000);
        await scroll(9000);
        await sleep(120);
        await page.clock.runFor(1000);
        const was = await top(), before = await sent();
        await move();
        await sleep(150); // sizes are of the browser, not of the clock
        expect(Math.abs((await top()) - was) > 2, `${name}: el botón no se corrió, el caso no prueba nada`);
        await press();
        expect((await sent()) === before, `${name}: aprobó recién corrido`);
        await page.clock.runFor(600);
        await press();
        expect((await sent()) === before, `${name}: aprobó antes de los 700 ms`);
        await page.clock.runFor(200);
        await press();
        expect((await sent()) === before + 1, `${name}: pasado el tiempo no se pudo aprobar`);
        await page.evaluate(() => window.__aoHolds([]));
      }
      expect(!errors.length, errors.join("; "));
      return `${n} corrimientos del pie`;
    } finally { await context.close(); }
  },
  async "perm.pick"(browser) {
    // choosing an answer changes the text next to the buttons and moves them: that was the user, and sending it at once works
    let moved = 0;
    for (const size of [[900, 600], [760, 600], [640, 600], [1280, 800]]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      const where = size.join("x");
      const spot = (fid) => page.evaluate((f) => { const r = document.querySelector(`[data-fid='${f}']`).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, fid);
      try {
        await openStill(page);
        await askQuestion(page, "q1");
        await sleep(120);
        await page.evaluate(() => document.querySelector("[data-fid='send:q1']").scrollIntoView({ block: "nearest" })); // the answers stay in sight over it
        await sleep(60);
        await page.clock.runFor(1000);
        const before = await spot("send:q1");
        await page.mouse.click(...await spot("pick:q1:0:1"));
        const after = await spot("send:q1");
        if (Math.hypot(after[0] - before[0], after[1] - before[1]) > 1) moved++;
        await sleep(60);
        await page.clock.runFor(50);
        await page.mouse.click(...await spot("send:q1"));
        await page.clock.runFor(50);
        const sent = await sentOf(page, "control_answer");
        expect(sent.length === 1 && JSON.stringify(sent[0].picks) === "[[1]]", `${where}: elegir y enviar mandó ${JSON.stringify(sent)}`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    expect(moved > 0, "en ningún tamaño se movieron los botones: el caso no prueba nada");
    return `se movieron en ${moved} tamaños`;
  },
  async "perm.moves"(browser) {
    // one already read, whatever moves its buttons: where another button was, a click never approves; and it can be answered after
    const under = (page) => page.evaluate(() => {
      const r = document.querySelector(".voxel-dialog--wait").getBoundingClientRect(), out = {};
      for (let y = Math.ceil(r.top) + 2; y < r.bottom - 2; y += 4) for (let x = Math.ceil(r.left) + 2; x < r.right - 14; x += 8) {
        out[`${x},${y}`] = document.elementFromPoint(x, y)?.closest(".voxel-dialog--wait button")?.textContent ?? "";
      }
      return out;
    });
    const detail = (page) => page.evaluate(() => document.querySelector("[data-fid^='detail:']")?.click());
    const letters = (css) => (page) => page.evaluate((c) => {
      document.getElementById("letters")?.remove();
      document.head.append(Object.assign(document.createElement("style"), { id: "letters", textContent: c }));
    }, css);
    const size = (w, h) => (page, [width, height]) => resizeHeard(page, width + w, height + h);
    const STEPS = {
      "llega otro": (page) => page.evaluate(() => window.__aoHold("fx-flechas", "p2", "echo dos")), "se va": (page) => page.evaluate(() => window.__aoHolds(["p1"])),
      "ver detalle": detail, "ocultar detalle": detail,
      // a font that comes late
      "otra letra": letters(".voxel-dialog--wait, .voxel-dialog--wait * { font-family: serif !important; letter-spacing: 1px; }"), "la de antes": letters(""),
      "más alta": size(0, 60), "alto de antes": size(0, 0), "más ancha": size(40, 0), "ancho de antes": size(0, 0),
    };
    let moves = 0;
    for (const at of [[900, 600], [640, 600]]) for (const command of ["npm test", "echo 1\necho 2\necho 3\necho 4"]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size: at });
      const sent = async () => (await sentOf(page, "control_decide")).length;
      try {
        await openStill(page);
        await page.evaluate((c) => window.__aoHold("fx-flechas", "p1", c), command);
        for (const bottom of [true, false]) for (const [name, go] of Object.entries(STEPS)) {
          await page.evaluate((b) => { const d = document.querySelector(".voxel-dialog--wait"); d.scrollTop = b ? d.scrollHeight : 0; }, bottom);
          await sleep(60); // the scroll and the sizes are of the browser, not of the clock
          await page.clock.runFor(1000);
          const was = await under(page);
          await go(page, at);
          await sleep(120);
          const is = await under(page);
          const bad = Object.keys(was).filter((k) => was[k] && was[k] !== is[k] && is[k] === "Aprobar");
          if (!bad.length) continue;
          moves++;
          const spot = bad[bad.length >> 1];
          await page.mouse.click(...spot.split(",").map(Number));
          await page.clock.runFor(50);
          expect((await sent()) === 0, `${at.join("x")} ${name}: donde estaba «${was[spot]}», un clic aprobó`);
        }
        await page.clock.runFor(1000);
        await page.locator("[data-fid^='perm-approve:']").click();
        await page.clock.runFor(50);
        expect((await sent()) === 1, `${at.join("x")}: después no se pudo contestar`);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
    expect(moves > 0, "ningún botón se corrió: el caso no prueba nada");
    return `${moves} corrimientos`;
  },
  async "project.names"(browser) {
    // AC60: two sessions of the main checkout are two rows that read apart, at both sizes, also in the tooltip
    for (const size of [[1280, 800], [900, 600]]) {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      try {
        const where = size.join("x");
        await putTasks(page, [13, 14].map((h) => ({ id: `fx-m${h}`, place: `fx-m${h}`, folder: "agent-office", branch: "main", project: inRepo, startedAt: T0 - (24 - h) * 3600000 })));
        await page.clock.runFor(500);
        await openList(page);
        await page.click("[data-fid='voxel-task-more']");
        await page.clock.runFor(200);
        const rows = await page.evaluate(() => [...document.querySelectorAll("#voxel-tasks [data-fid^='voxel-task:fx-m']")].map((b) => {
          const suffix = b.querySelector(".voxel-tasks__suffix");
          return { head: b.querySelector(".voxel-tasks__head").textContent, suffix: suffix?.textContent ?? "", title: b.title,
            cut: !suffix || suffix.scrollWidth > suffix.clientWidth + 1 || suffix.getBoundingClientRect().right > b.getBoundingClientRect().right };
        }));
        expect(rows.length === 2 && rows.every((r) => !r.cut) && rows[0].suffix !== rows[1].suffix, `${where}: ${JSON.stringify(rows)}`);
        expect(rows.every((r) => /^\u00b7 (\d\d\/\d\d )?\d\d:00$/.test(r.suffix) && r.title === `main ${r.suffix}`), `${where}: ${JSON.stringify(rows)}`);
        await page.locator("#voxel-tasks [data-fid='voxel-task:fx-m14']").scrollIntoViewIfNeeded();
        if (process.env.TEST_CARD_OUT) await page.screenshot({ path: path.join(OUT, `checkout-${where}.png`), animations: "disabled" });
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    }
  },
  async "project.hidden"(browser) {
    // AC57: the row that asks is out of the scroll of the list: «Tareas» blinks all the same, and says it
    const { context, page, errors } = await projectPage(browser, "lista", { size: [900, 600] });
    try {
      await putTasks(page, [1, 2, 3, 4].map((n) => extra(n)));
      await page.clock.runFor(500);
      await openList(page);
      await page.click("[data-fid='voxel-task-more']");
      await putTasks(page, [extra(5, { over: ASKS })]);
      await page.clock.runFor(500);
      await page.evaluate(() => { document.querySelector("#voxel-tasks").scrollTop = 0; });
      const last = "task:0000000000000005";
      expect((await onTop(page, `[data-fid='voxel-task:${last}']`)) !== "", "la fila que pide está a la vista: el caso no prueba nada");
      const list = await taskRows(page);
      expect(list.open && list.button.blink === "true" && list.button.animation === "voxel-edge-blink", JSON.stringify(list.button));
      expect((await onTop(page, "[data-fid='voxel-tasks']")) === "", "«Tareas» no se ve");
      const label = await page.getAttribute("[data-fid='voxel-tasks']", "aria-label");
      expect(label === "Tareas del proyecto (8), una pide permiso", label);
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "project.resize"(browser) {
    // the height decides how the list starts, when it changes and never with new data; the focus stays where it was
    const state = (page) => page.evaluate(() => ({ open: !document.querySelector("#voxel-tasks").hidden, focus: document.activeElement?.dataset?.fid ?? document.activeElement?.tagName }));
    const resize = async (page, width, height) => {
      await page.setViewportSize({ width, height });
      await sleep(300); // the resize, media and observer events are the browser's own, not the clock's
      await page.clock.runFor(1500);
    };
    const news = async (page, n) => {
      await page.evaluate((k) => window.__aoHold("fx-flechas", `perm-${k}`, "npm test"), n);
      await page.clock.runFor(500);
    };
    const run = async (size, then) => {
      const { context, page, errors } = await projectPage(browser, "lista", { size });
      try {
        await then(page);
        expect(!errors.length, errors.join("; "));
      } finally { await context.close(); }
    };
    // the focus is in the list: it does not close
    await run([1280, 800], async (page) => {
      await page.focus(`[data-fid='voxel-task:${ORCA_TASK}']`);
      await resize(page, 900, 600);
      await news(page, 1);
      const s = await state(page);
      expect(s.open && s.focus === `voxel-task:${ORCA_TASK}`, `con el foco adentro: ${JSON.stringify(s)}`);
      await nothingCovered(page, "achicada con la lista abierta");
    });
    // without it, the list closes with the window, not with the next data, and the signs and arrows find their place
    await run([1280, 800], async (page) => {
      await resize(page, 900, 600);
      expect(!(await state(page)).open, "no se cerró al achicar");
      await nothingCovered(page, "achicada");
      await page.focus("[data-fid='voxel-tasks']");
      await news(page, 2);
      const s = await state(page);
      expect(!s.open && s.focus === "voxel-tasks", JSON.stringify(s));
    });
    // and opens with it
    await run([900, 600], async (page) => {
      await page.focus("[data-fid='voxel-tasks']");
      await resize(page, 1280, 800);
      let s = await state(page);
      expect(s.open && s.focus === "voxel-tasks", `al agrandar: ${JSON.stringify(s)}`);
      await nothingCovered(page, "agrandada");
      await news(page, 3);
      s = await state(page);
      expect(s.open && s.focus === "voxel-tasks", JSON.stringify(s));
    });
    // opened by hand: the height no longer decides
    await run([900, 600], async (page) => {
      await page.click("[data-fid='voxel-tasks']");
      await page.evaluate(() => document.activeElement.blur());
      await resize(page, 1280, 800);
      await resize(page, 900, 600);
      await news(page, 4);
      expect((await state(page)).open, "la abierta a mano se cerró sola");
    });
  },
  async "project.tall"(browser) {
    // AC61: a low window, every row, and three arrows on the right of two and three lines
    const { context, page, errors } = await projectPage(browser, "lista", { size: [900, 600] });
    try {
      const twin = (n, hint, over = {}) => extra(n, { name: null, folder: "agent-office", project: { id: `proj:${String(n).padStart(16, "0")}`, name: "agent-office", hint }, ...over });
      const hints = ["orca-workspaces", "Conexion-con-Orca", "worktrees-viejos", "respaldo"];
      // the first of them with two tasks: its arrow says the folder, the state and how many
      await putTasks(page, [extra(1), extra(2), ...hints.map((h, i) => twin(20 + i, h)), twin(30, hints[0], { id: "fx-n30", place: "task:0000000000000030", name: "otra", branch: "otra", project: { id: "proj:0000000000000020", name: "agent-office", hint: hints[0] } })]);
      await page.clock.runFor(500);
      await openList(page);
      await page.clock.runFor(1000);
      const arrows = await page.evaluate(() => [...document.querySelectorAll(".voxel-edges--right .voxel-edge")].map((e) => e.textContent));
      expect(arrows.length === 4 && arrows[3].startsWith("+") && arrows.some((a) => a.includes("2 tareas")), `flechas: ${arrows.join("|")}`);
      await nothingCovered(page, "900x600 con cuatro filas");
      await page.click("[data-fid='voxel-task-more']");
      await page.clock.runFor(1000);
      await nothingCovered(page, "900x600 desplegada");
      if (process.env.TEST_CARD_OUT) await page.screenshot({ path: path.join(OUT, "flechas-altas-900x600.png"), animations: "disabled" });
      expect(!errors.length, errors.join("; "));
    } finally { await context.close(); }
  },
  async "project.full"(browser) {
    // AC61: nothing covered with everything on screen, at the three sizes; and a capture of each state
    fs.mkdirSync(OUT, { recursive: true });
    const notes = [];
    for (const size of [[900, 600], [1280, 800], [1670, 940]]) {
      const where = size.join("x");
      const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}-${where}.png`), animations: "disabled" });
      const history = async (page) => {
        await page.click("#voxel-history-toggle");
        await page.clock.runFor(1000);
      };
      const clear = async (page, state) => {
        for (const fid of ["voxel-tasks", "voxel-pause"]) {
          if (!(await page.evaluate((f) => !!document.querySelector(`[data-fid='${f}']`), fid))) continue;
          const out = await onTop(page, `[data-fid='${fid}']`);
          expect(out === "", `${where} ${state}: ${fid} ${out}`);
        }
      };
      // three tasks, then another one asks, the Historial, and the two projects of the same name
      const few = await projectPage(browser, "lista", { size, query: "&limites=ok", at: AT });
      try {
        const { page } = few;
        await openList(page);
        await page.clock.runFor(1000);
        await nothingCovered(page, `${where} lista-3`);
        await shot(page, "lista-3");
        await page.evaluate(() => window.__aoHold("fx-flechas", "perm-f", "npm run deploy"));
        await page.clock.runFor(1000);
        await nothingCovered(page, `${where} permiso-otra`);
        await shot(page, "permiso-otra");
        await history(page);
        await clear(page, "historial");
        await shot(page, "historial");
        await history(page);
        await page.click("[data-fid='voxel-edge:fx-pausa']");
        await arrive(page);
        await page.clock.runFor(1000);
        const twins = (await arrowList(page)).map((a) => a.text).join("|");
        expect(twins.includes("agent-office\u00b7 dev") && twins.includes("agent-office\u00b7 orca-prueba"), `${where}: ${twins}`);
        await nothingCovered(page, `${where} homonimos`);
        await shot(page, "homonimos");
        expect(!few.errors.length, few.errors.join("; "));
      } finally { await few.context.close(); }
      // seven tasks, «Pausa» full, three arrows a side and the permission dialog
      const { context, page, errors } = await projectPage(browser, "llena", { size, query: "&sessions=8&limites=ok", at: AT });
      try {
        await openList(page);
        await page.clock.runFor(1000);
        const list = await taskRows(page);
        expect(list.rows.length === 4 && list.more === "+3", `${where}: ${list.rows.length} filas y ${list.more}`);
        expect((await waitDialogText(page)).includes("git push origin alejo/quota"), `${where}: sin diálogo`);
        const sides = await page.evaluate(() => ["left", "right"].map((s) => document.querySelectorAll(`.voxel-edges--${s} .voxel-edge:not(.voxel-edge--more)`).length));
        expect(sides.join() === "3,3", `${where}: flechas ${sides}`);
        // «+N» blinks: a hidden task asks
        expect(await page.evaluate(() => document.querySelector("[data-fid='voxel-task-more']").dataset.blink) === "true", `${where}: «+N» no parpadea`);
        await nothingCovered(page, `${where} lista-dialogo`);
        await shot(page, "lista-dialogo");
        await page.click("[data-fid='voxel-pause']");
        await page.clock.runFor(1000);
        expect(await page.evaluate(() => document.querySelectorAll("#voxel-paused .voxel-paused__entry").length >= 3), `${where}: «Pausa» sin llenar`);
        await nothingCovered(page, `${where} pausa`);
        await shot(page, "pausa");
        await page.click("[data-fid='voxel-pause']");
        await history(page);
        await clear(page, "historial-dialogo");
        await shot(page, "historial-dialogo");
        await history(page);
        await page.evaluate(() => window.__aoHolds([]));
        await page.clock.runFor(2000);
        await openList(page);
        await nothingCovered(page, `${where} lista-llena`);
        await shot(page, "lista-llena");
        await page.click("[data-fid='voxel-task-more']");
        await page.clock.runFor(1000);
        await nothingCovered(page, `${where} lista-todas`);
        await shot(page, "lista-todas");
        await projectPrivacy(page, where);
        expect(!errors.length, errors.join("; "));
        notes.push(where);
      } finally { await context.close(); }
    }
    return `${notes.join(", ")}; PNG en ${path.relative(repo, OUT)}`;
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
      const browser = await playwright.chromium.launch({
        ...((GPU_CASES.has(name) || process.env.TEST_CARD_GPU === "1") && GPU),
        ...(name === "perm.pages" && { ignoreDefaultArgs: ["--hide-scrollbars"] }), // the bar takes room, as in the app
      });
      try {
        const frames = watchFrames(browser);
        const note = await run(browser);
        expect(!frames.length, frames.join("; "));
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
