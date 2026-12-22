#!/usr/bin/env node
// Lámina de comparación: la referencia a la izquierda y la captura a la derecha, a la misma altura, con rótulos y la
// lista de rasgos a revisar. Para el humano; nunca entra a un commit (queda en target/).
//
//   node scripts/compare-ref.mjs --fase f<n> [--ref 1..4] [--pose main-close] [--role <id>]
//
// F8: `--role <id>` usa la captura aislada <fase>-role-<id>-<pose>.png, guarda <fase>-<id>-vs-ref<n>.png y lista los
// rasgos de ese rol.
// Salida: target/qa-visual/<fase>-vs-ref<n>.png y `sha256=`. Códigos: 0 ok, 2 argumentos o archivos faltantes,
// 6 Playwright ausente. Todo se valida antes de abrir el navegador. Playwright se resuelve como en capture-web.mjs.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const POSES = ["hero", "overview", "main-close", "island-close"];
const USAGE = "uso: node scripts/compare-ref.mjs --fase f<n> [--ref 1..4] [--pose main-close] [--role <id>]";
const FEATURES = ["arcadas en terrazas", "cúpula cobre", "columnata en roca satélite", "puente", "vegetación colgante", "goteos"];
// F8: features to check per role (plan F8, step 13; the roles without a reference list their silhouette and colour).
const ROLE_FEATURES = {
  estudio: ["torre fina", "chapitel", "cascada larga"],
  radar: ["pico nevado", "mástil reticulado", "antena de disco", "coníferas nevadas"],
  taller: ["casas de entramado", "chimeneas", "tejas rojizas"],
  banco: ["molino con aspas", "campo de flores", "surcos de trigo"],
  archivo: ["anillo de arcos", "columnas rotas", "musgo y lianas", "piedra gris"],
  puesto: ["bosque denso", "atalaya de madera"],
  refugio: ["anillo de coníferas", "setos", "fuente", "borde claro", "cabaña"],
};

function usage(msg) {
  process.stderr.write(`${msg}\n${USAGE}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const values = new Map();
for (let i = 0; i < argv.length; i += 2) {
  if (!["--fase", "--ref", "--pose", "--role"].includes(argv[i])) usage(`argumento desconocido: ${argv[i]}`);
  if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) usage(`falta el valor de ${argv[i]}`);
  values.set(argv[i], argv[i + 1]);
}
const fase = values.get("--fase");
if (!fase || !/^f\d+[a-z]?$/.test(fase)) usage("--fase es obligatoria y tiene la forma f<n>, por ejemplo f7");
const ref = values.get("--ref") ?? "1";
if (!/^[1-4]$/.test(ref)) usage(`falta el archivo docs/refs/ref${ref}.png (--ref admite 1, 2, 3 o 4)`);
const pose = values.get("--pose") ?? "main-close";
if (!POSES.includes(pose)) usage(`pose desconocida: ${pose} (válidas: ${POSES.join(", ")})`);
const role = values.get("--role");
if (role !== undefined && !Object.hasOwn(ROLE_FEATURES, role)) usage(`--role admite ${Object.keys(ROLE_FEATURES).join(", ")} (recibido ${role})`);
const refFile = path.join(repo, "docs", "refs", `ref${ref}.png`);
const shotFile = path.join(repo, "target", "qa-visual", role ? `${fase}-role-${role}-${pose}.png` : `${fase}-${pose}.png`);
const features = role ? ROLE_FEATURES[role] : FEATURES;
for (const file of [refFile, shotFile]) {
  if (!fs.existsSync(file)) usage(`falta el archivo ${path.relative(repo, file).split(path.sep).join("/")}`);
}

let playwright;
try {
  playwright = createRequire(import.meta.url)("playwright");
} catch {
  try {
    playwright = createRequire(path.join(repo, "ui", "package.json"))("playwright");
  } catch {
    process.stderr.write("Playwright no está instalado (no correr `playwright install`; usar el del entorno via NODE_PATH)\n");
    process.exit(6);
  }
}

const dataUrl = (file) => `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;
const escape = (text) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; width: 1600px; height: 900px; background: #15171c; color: #e8e6df; font: 18px/1.3 monospace; }
  .row { display: flex; gap: 24px; justify-content: center; padding: 28px 24px 0; }
  figure { margin: 0; text-align: center; }
  img { height: 640px; display: block; image-rendering: pixelated; }
  figcaption { margin-top: 10px; font-size: 20px; }
  ul { list-style: none; display: flex; gap: 28px; justify-content: center; padding: 0; margin: 26px 0 0; font-size: 17px; }
  li::before { content: "☐ "; }
</style></head><body>
  <div class="row">
    <figure><img src="${dataUrl(refFile)}"><figcaption>ref. ${ref} (dirección, no material)</figcaption></figure>
    <figure><img src="${dataUrl(shotFile)}"><figcaption>${escape(fase)}${role ? ` · ${escape(role)}` : ""} · ${escape(pose)}</figcaption></figure>
  </div>
  <ul>${features.map((f) => `<li>${escape(f)}</li>`).join("")}</ul>
</body></html>`;

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader"] });
let code = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  // Two images side by side can be wider than the page: scale both to fit while keeping the same height.
  await page.evaluate(() => {
    const imgs = [...document.querySelectorAll("img")];
    const total = imgs.reduce((sum, img) => sum + img.naturalWidth * 640 / img.naturalHeight, 0) + 72;
    if (total > 1600) for (const img of imgs) img.style.height = `${Math.floor(640 * 1600 / total)}px`;
  });
  const png = await page.screenshot();
  const out = path.join(repo, "target", "qa-visual", role ? `${fase}-${role}-vs-ref${ref}.png` : `${fase}-vs-ref${ref}.png`);
  fs.writeFileSync(out, png);
  console.log(`${path.relative(repo, out).split(path.sep).join("/")} sha256=${crypto.createHash("sha256").update(png).digest("hex")}`);
} catch (e) {
  process.stderr.write(`${e?.stack ?? e}\n`);
  code = 1;
} finally {
  await browser.close();
}
process.exit(code);
