#!/usr/bin/env node
// N4: the 5-hour and weekly limits in the corner block and in Consumo (AC8, AC9, AC11) on `vite dev` with a fake clock,
// `?fixture=islas&limites=<case>`. Every value is invented (ui/src/dev/fixture.ts). Local, like test:card: not in CI.
//
//   node scripts/test-limits.mjs [case,case]        (or `npm run test:limits [case,case]` from ui/)
//
// Cases: n4.ok, n4.parcial, n4.vencido, n4.sin, n4.over, n4.a11y, n4.revision, n4.expiry, n4.no-alert, n4.size, n4.rest, e1.ranking.
// Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails. n4.size also writes the captures
// target/qa-visual/n4-{esquina,consumo}[-atardecer]-<width>.png. The fixture has no resource sample, so n4.size writes
// three made-up resource lines (and the context line, when missing) into the corner to measure it at its tallest.
// Vite: reuses one answering on http://localhost:5173/ or starts one and stops it on exit (TEST_LIMITS_PORT changes the
// port). Playwright is resolved with createRequire from ui/ or from NODE_PATH (never run `playwright install`).
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { watchFrames } from "./frame-errors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const PORT = Number(process.env.TEST_LIMITS_PORT ?? 5173);
const base = `http://localhost:${PORT}`;
const T0 = Date.parse("2026-12-17T12:00:00Z");
const AT = 45000;
const AFTER_SCRIPT = 76000;
const SIZES = [{ width: 1280, height: 800 }, { width: 900, height: 600 }];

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
const stats = (page) => page.evaluate(() => window.__aoScene.stats());

async function open(browser, limits, { viewport = SIZES[0], query = "", finishScript = false } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message ?? e)));
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  // The first load waits for vite to prebundle.
  await page.goto(`${base}/?fixture=islas&pose=overview&limites=${limits}&qa-ambient=0${query}`, { timeout: 90000 });
  const deadline = Date.now() + 90000;
  for (;;) {
    const ready = await page.evaluate(() => {
      const s = window.__aoScene?.stats();
      if (s?.meshError) return { error: s.meshError };
      return window.__ao?.world?.()?.sessionId && s?.meshReady && window.__aoQuota ? { ok: true } : null;
    }).catch(() => null);
    if (ready?.error) throw new Check(`malla: ${ready.error}`);
    if (ready?.ok) break;
    if (Date.now() > deadline) throw new Check("la escena no cargó en 90 s");
    await sleep(50);
  }
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.clock.fastForward(finishScript ? AFTER_SCRIPT : AT);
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

/** An invented update, as the host sends it. */
const update = (page, revision, codex, claude = 38) => page.evaluate(([rev, windows, percent]) => {
  const now = Date.now();
  const win = (used) => ({ usedTenths: used, sampledAt: now, resetsAt: now + 3_600_000 });
  window.__aoQuota({
    revision: rev,
    snapshot: {
      status: "estimated", start: now - 3_600_000, resetsAt: now + 3_600_000,
      usage: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 }, countedTenths: 40, estimatedPercent: percent,
      calibrationSamples: 1,
    },
    rankings: { sessions: [], agents: [], moreSessions: 0, moreAgents: 0 },
    threshold: 90,
    costs: null,
    ...(windows ? { codex: { fiveHour: win(windows[0]), week: win(windows[1]) } } : {}),
  });
}, [revision, codex, claude]);

const cornerText = (page) => page.evaluate(() => [...document.querySelectorAll(".voxel-corner__window, .voxel-corner__codexline")]
  .filter((e) => e.getClientRects().length > 0).map((e) => e.textContent));

async function openConsumo(page) {
  await page.evaluate(() => document.querySelector('[data-fid="voxel-consumo"]').click());
  await page.clock.runFor(300);
}

const consumo = (page) => page.evaluate(() => {
  const module = (root) => root ? {
    title: root.querySelector(".mod__title").textContent,
    meta: root.querySelector(".mod__meta").textContent,
    text: root.textContent,
  } : null;
  const codex = document.querySelector("#view .codex-limits");
  return {
    claude: module(document.querySelector("#view .quota-panel")),
    codex: module(codex),
    order: [...document.querySelectorAll("#view .mod__title")].map((e) => e.textContent),
    rows: [...(codex?.querySelectorAll(".codex-row") ?? [])].map((row) => {
      const bar = row.querySelector(".seg");
      return {
        text: row.querySelector("p").textContent,
        bar: bar && {
          role: bar.getAttribute("role"), now: bar.getAttribute("aria-valuenow"), text: bar.getAttribute("aria-valuetext"),
          tone: bar.dataset.tone, filled: bar.querySelectorAll('.seg__cell[data-on="1"]').length, cells: bar.children.length,
        },
      };
    }),
  };
});

function noData(row, name) {
  expect(row.text === `${name}: sin dato`, `la fila ${name} dice «${row.text}»`);
  expect(!row.bar, `la fila ${name} sin dato tiene barra`);
}

const DATE = String.raw`\d\d/\d\d `;
const HOUR = String.raw`\d\d:\d\d`;
const row = (name, percent, resetDated) => new RegExp(`^${name}: ${percent} % · se libera ${resetDated ? DATE : ""}${HOUR} · muestra de ${HOUR}$`);

async function inCase(browser, limits, run, options) {
  const { context, page, errors } = await open(browser, limits, options);
  try {
    await run(page);
    expect(errors.length === 0, `errores de página: ${errors.join(" | ")}`);
  } finally {
    await context.close();
  }
}

const cases = {
  "n4.ok": (browser) => inCase(browser, "ok", async (page) => {
    const corner = await cornerText(page);
    expect(/^Claude 5 h: ~38 % estimado · se libera ~\d\d:\d\d$/.test(corner[0]), `esquina: ${corner[0]}`);
    expect(corner[1] === "Codex 5 h: 41 % observado" && corner[2] === "Codex 7 d: 12,5 % observado", `esquina: ${corner.join(" | ")}`);
    await openConsumo(page);
    const c = await consumo(page);
    expect(c.claude.title === "Claude · límite de 5 h", `título de Claude: ${c.claude.title}`);
    expect(c.claude.text.includes("estimado"), "el módulo de Claude no dice «estimado»");
    expect(!/Semana|7 d/i.test(c.claude.text), "el módulo de Claude tiene una fila semanal");
    expect(c.codex.title === "Límites de Codex" && c.codex.meta === "observado", `módulo de Codex: ${c.codex.title} / ${c.codex.meta}`);
    expect(c.order.indexOf(c.claude.title) === 0 && c.order[1] === c.codex.title, `orden: ${c.order.join(" | ")}`);
    expect(c.rows.length === 2, `${c.rows.length} filas`);
    expect(row("5 h", "41", false).test(c.rows[0].text), `fila 5 h: ${c.rows[0].text}`);
    expect(row("7 d", "12,5", true).test(c.rows[1].text), `fila 7 d: ${c.rows[1].text}`);
    expect(c.codex.text.includes("Lo informa Codex en sus archivos locales. Vale a la hora de la muestra."), "falta la nota");
  }),

  "n4.parcial": (browser) => inCase(browser, "parcial", async (page) => {
    const corner = await cornerText(page);
    expect(corner[2] === "Codex 7 d: sin dato", `esquina: ${corner.join(" | ")}`);
    await openConsumo(page);
    const c = await consumo(page);
    expect(row("5 h", "41", false).test(c.rows[0].text) && c.rows[0].bar, `fila 5 h: ${c.rows[0].text}`);
    noData(c.rows[1], "7 d");
  }),

  "n4.vencido": (browser) => emptyCase(browser, "vencido"),
  "n4.sin": (browser) => emptyCase(browser, "sin"),

  "n4.over": (browser) => inCase(browser, "over", async (page) => {
    expect((await cornerText(page))[1] === "Codex 5 h: 104,5 % observado", "la esquina no escribe 104,5 %");
    await openConsumo(page);
    const [five] = (await consumo(page)).rows;
    expect(row("5 h", "104,5", false).test(five.text), `fila 5 h: ${five.text}`);
    expect(five.bar.now === "100" && five.bar.filled === five.bar.cells, `barra: ${JSON.stringify(five.bar)}`);
  }),

  "n4.a11y": (browser) => inCase(browser, "ok", async (page) => {
    await openConsumo(page);
    const c = await consumo(page);
    for (const [i, [name, percent]] of [["5 h", "41"], ["7 d", "12,5"]].entries()) {
      const bar = c.rows[i].bar;
      expect(bar?.role === "meter", `la barra de ${name} no es un meter`);
      for (const part of ["Codex", name, `${percent} %`, "observado"]) {
        expect(bar.text.includes(part), `aria-valuetext de ${name} sin «${part}»: ${bar.text}`);
      }
    }
  }),

  "n4.revision": (browser) => inCase(browser, "ok", async (page) => {
    await openConsumo(page);
    await update(page, 3, [550, 660], 52);
    const newer = { corner: await cornerText(page), consumo: await consumo(page) };
    expect(newer.corner.includes("Codex 5 h: 55 % observado") && newer.corner[0].includes("~52 %"), `la revisión 3 no llegó: ${newer.corner.join(" | ")}`);
    await update(page, 2, [770, 880], 61);
    await update(page, 0, null, 61);
    await page.clock.runFor(100);
    const after = { corner: await cornerText(page), consumo: await consumo(page) };
    expect(JSON.stringify(after) === JSON.stringify(newer), `una revisión menor cambió algo: ${after.corner.join(" | ")}`);
  }),

  "n4.expiry": (browser) => inCase(browser, "sin", async (page) => {
    await openConsumo(page);
    await update(page, 2, [410, 125]);
    expect(/^5 h: 41 %/.test((await consumo(page)).rows[0].text), "la actualización no llegó");
    // Both windows reset in one hour and the host says nothing.
    await page.clock.fastForward(3_700_000);
    await page.clock.runFor(61_000);
    const { rows } = await consumo(page);
    noData(rows[0], "5 h");
    noData(rows[1], "7 d");
  }),

  "n4.no-alert": (browser) => inCase(browser, "ok", async (page) => {
    await update(page, 2, [990, 990]);
    expect((await cornerText(page)).includes("Codex 5 h: 99 % observado"), "la actualización no llegó");
    await openConsumo(page);
    const found = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("span"));
      const accents = ["--accent", "--accent-strong", "--accent-dim", "--accent-fill"].map((token) => {
        probe.style.color = `var(${token})`;
        return getComputedStyle(probe).color;
      });
      probe.remove();
      const painted = [...document.querySelectorAll(".codex-limits, .codex-limits *, .voxel-corner__codex, .voxel-corner__codex *")]
        .filter((e) => {
          const s = getComputedStyle(e);
          return [s.color, s.backgroundColor, s.borderTopColor].some((color) => accents.includes(color));
        }).map((e) => e.className);
      const alert = [...document.querySelectorAll(".quota-alert")].some((e) => e.getClientRects().length > 0);
      const tones = [...document.querySelectorAll(".codex-limits .seg")].map((e) => e.dataset.tone);
      return { painted, alert, tones };
    });
    expect(!found.alert, "hay una alerta visible");
    expect(found.painted.length === 0, `usan el rojo: ${found.painted.join(", ")}`);
    expect(found.tones.join() === "neutral,neutral", `tonos: ${found.tones.join()}`);
  }),

  async "n4.size"(browser) {
    const dir = path.join(repo, "target", "qa-visual");
    fs.mkdirSync(dir, { recursive: true });
    for (const viewport of SIZES) {
      for (const sky of ["dia", "atardecer"]) {
        const tag = `${sky === "dia" ? "" : "-atardecer"}-${viewport.width}`;
        await inCase(browser, "ok", async (page) => {
          const found = await page.evaluate(() => {
            const corner = document.querySelector(".voxel-corner");
            const res = corner.querySelector(".voxel-corner__res");
            res.hidden = false;
            const made = ["Agent Office 1,2 % · 690 MB", "Claude 12 % · 1,4 GB", "Codex 3,4 % · 520 MB"];
            [...res.children].forEach((line, i) => { line.hidden = false; line.textContent = made[i]; });
            const ctx = corner.querySelector(".voxel-corner__ctx");
            if (ctx.hidden) {
              ctx.hidden = false;
              ctx.querySelector(".voxel-corner__ctxtext").textContent = "Contexto 61 % · 245k de 400k";
            }
            const box = corner.getBoundingClientRect();
            const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect() ?? null;
            const meets = (o) => !!o && o.width > 0 && o.left < box.right && o.right > box.left && o.top < box.bottom && o.bottom > box.top;
            const out = [...corner.querySelectorAll("span")].filter((line) => {
              const r = line.getBoundingClientRect();
              if (r.width === 0) return false;
              return r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5
                || line.scrollWidth > line.clientWidth + 1;
            }).map((line) => line.textContent);
            return {
              tools: meets(rect(".voxel-tools")),
              sessions: meets(rect(".voxel-sessions")),
              present: !!rect(".voxel-tools") && !!rect(".voxel-sessions"),
              inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
              codex: corner.querySelectorAll(".voxel-corner__codexline").length,
              out,
              size: `${Math.round(box.width)}x${Math.round(box.height)}`,
            };
          });
          const at = `${viewport.width}x${viewport.height}`;
          expect(found.present && found.codex === 2, `${at}: faltan los controles o las líneas de Codex`);
          expect(!found.tools, `${at}: la esquina corta a .voxel-tools`);
          expect(!found.sessions, `${at}: la esquina corta a .voxel-sessions`);
          expect(found.inside, `${at}: la esquina se sale de la ventana`);
          expect(found.out.length === 0, `${at}: líneas fuera de la caja: ${found.out.join(" | ")}`);
          if (sky === "dia") console.log(`n4.size ${at}: esquina ${found.size}`);
          await page.screenshot({ path: path.join(dir, `n4-esquina${tag}.png`), animations: "disabled" });
          await openConsumo(page);
          await page.screenshot({ path: path.join(dir, `n4-consumo${tag}.png`), animations: "disabled" });
        }, { viewport, query: `&sky=${sky}` });
      }
    }
  },

  // without a percentage the panel still says what was spent and by whom, and never that nothing was
  "e1.ranking": (browser) => inCase(browser, "sin", async (page) => {
    await openConsumo(page);
    const send = async (revision, countedTenths, rows) => {
      await page.evaluate(([rev, counted, list]) => {
        const now = Date.now();
        const row = { sessionId: "fx-islas", sessionTitle: "Sim Islas", role: null, countedTenths: counted, percentTenths: 1000 };
        window.__aoQuota({
          revision: rev,
          snapshot: {
            status: "unavailable", start: now - 3_600_000, resetsAt: null,
            usage: { input: counted / 10, cacheWrite: 0, cacheRead: 0, output: 0 }, countedTenths: counted,
            estimatedPercent: null, calibrationSamples: 0,
          },
          rankings: { sessions: list ? [row] : [], agents: list ? [{ ...row, role: "Main" }] : [], moreSessions: 0, moreAgents: 0 },
          threshold: 90,
          costs: list ? { launched: 1, startupTenths: 100, byModel: { "claude-opus-5-5": counted } } : null,
        });
      }, [revision, countedTenths, rows]);
      await page.clock.runFor(300);
      return page.evaluate(() => {
        const panel = document.querySelector("#view .quota-panel");
        const ranks = document.querySelector("#view .quota-ranks-wrap");
        return {
          status: panel.querySelector(".quota-status").textContent,
          quota: panel.querySelector(".quota-hero").textContent + panel.querySelector(".quota-gauge").textContent,
          gauge: !panel.querySelector(".quota-gauge").hidden,
          costs: panel.querySelector(".flow-window-costs").hidden ? "" : panel.querySelector(".flow-window-costs").textContent,
          empty: ranks.querySelector(".phelp")?.textContent ?? "",
          rows: [...ranks.querySelectorAll(".rank__v")].map((e) => e.textContent),
        };
      });
    };
    const missing = await send(20, 6000, false);
    expect(missing.empty === "Hay consumo, pero todavía falta el detalle de quién lo usó.", `sin detalle: «${missing.empty}»`);
    const shown = await send(21, 6000, true);
    expect(shown.rows.join(" | ") === "600 tokens · 100 % | 600 tokens · 100 %", `filas: ${shown.rows.join(" | ")}`);
    expect(shown.costs.includes("claude-opus-5-5 · 600 tokens"), `costos: «${shown.costs}»`);
    expect(shown.status === "No se pudo estimar el % con el historial disponible.", `estado: ${shown.status}`);
    expect(!shown.gauge && !shown.quota.includes("%"), `inventa un porcentaje: «${shown.quota}»`);
    const none = await send(22, 0, false);
    expect(none.empty === "Todavía no hay consumo para mostrar en esta ventana.", `en cero: «${none.empty}»`);
  }),
  "n4.rest": (browser) => inCase(browser, "ok", async (page) => {
    const before = (await stats(page)).frames;
    await update(page, 2, [620, 730], 44);
    await page.clock.runFor(30_000);
    expect((await cornerText(page)).includes("Codex 5 h: 62 % observado"), "la actualización no llegó a la esquina");
    const added = (await stats(page)).frames - before;
    expect(added === 0, `${added} cuadros con la app quieta`);
  }, { finishScript: true }),
};

/** `vencido` and `sin`: both windows read «sin dato», and the corner has no Codex lines. */
function emptyCase(browser, limits) {
  return inCase(browser, limits, async (page) => {
    const corner = await cornerText(page);
    expect(corner.length === 1 && corner[0].startsWith("Claude 5 h"), `esquina: ${corner.join(" | ")}`);
    await openConsumo(page);
    const c = await consumo(page);
    expect(c.rows.length === 2, `${c.rows.length} filas`);
    noData(c.rows[0], "5 h");
    noData(c.rows[1], "7 d");
    expect(!c.codex.text.includes("se libera") && !/(^|[^\d,])0 %/.test(c.codex.text), `módulo de Codex: ${c.codex.text}`);
  });
}

const wanted = process.argv[2] ? process.argv[2].split(",") : Object.keys(cases);
const unknown = wanted.filter((name) => !cases[name]);
if (unknown.length) {
  process.stderr.write(`casos desconocidos: ${unknown.join(", ")}\n`);
  process.exit(2);
}

await ensureVite();
const browser = await playwright.chromium.launch();
const frames = watchFrames(browser);
let failed = false;
try {
  for (const name of wanted) {
    try {
      frames.length = 0;
      await cases[name](browser);
      expect(!frames.length, frames.join("; "));
      console.log(`CHECK ${name} ok`);
    } catch (e) {
      failed = true;
      console.log(`FAIL ${name}: ${e instanceof Check ? e.message : (e.stack ?? e)}`);
    }
  }
} finally {
  await browser.close();
  stopVite();
}
process.exit(failed ? 1 : 0);
