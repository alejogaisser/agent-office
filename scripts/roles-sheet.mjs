#!/usr/bin/env node
// F8: lámina numerada de las 7 islas de rol, sin etiquetas, para el juicio humano de V-AC3. La clave número → rol va a un
// JSON aparte y el stdout no nombra roles, así quien mira la lámina no se contamina. Nunca entra a un commit (target/).
//
//   node scripts/roles-sheet.mjs --fase f<n>[a-z] [--order <entero>]
//
// Lee target/qa-visual/<fase>-role-<rol>-main-close.png (capture-web --role <rol>) de los 7 roles. Orden: Fisher-Yates
// con el `hash` de makeNoise(order) (por defecto 8). Salida: <fase>-roles-sheet.png, <fase>-roles-key.json y `sha256=`.
// Códigos: 0 ok, 2 argumentos o archivos faltantes, 6 Playwright ausente. Todo se valida antes de abrir el navegador.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { makeNoise } from "./citadel/terrain.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const ROLES = ["estudio", "taller", "banco", "radar", "archivo", "puesto", "refugio"];
const USAGE = "uso: node scripts/roles-sheet.mjs --fase f<n>[a-z] [--order <entero>]";

function usage(msg) {
  process.stderr.write(`${msg}\n${USAGE}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const values = new Map();
for (let i = 0; i < argv.length; i += 2) {
  if (!["--fase", "--order"].includes(argv[i])) usage(`argumento desconocido: ${argv[i]}`);
  if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) usage(`falta el valor de ${argv[i]}`);
  values.set(argv[i], argv[i + 1]);
}
const fase = values.get("--fase");
if (!fase || !/^f\d+[a-z]?$/.test(fase)) usage("--fase es obligatoria y tiene la forma f<n>[a-z], por ejemplo f8a");
const order = Number(values.get("--order") ?? "8");
if (!Number.isInteger(order) || order < 1 || order > 0xffffffff) usage(`--order es un entero entre 1 y 4294967295 (recibido ${values.get("--order")})`);
const dir = path.join(repo, "target", "qa-visual");
const shots = ROLES.map((role) => path.join(dir, `${fase}-role-${role}-main-close.png`));
for (const file of shots) {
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

// Deterministic Fisher-Yates permutation of the roles.
const { hash } = makeNoise(order);
const shuffled = ROLES.map((role, i) => ({ role, shot: shots[i] }));
for (let i = shuffled.length - 1; i > 0; i--) {
  const j = Math.floor(hash(i, order % 997, 8) * (i + 1));
  [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
}
const key = Object.fromEntries(shuffled.map(({ role }, i) => [String(i + 1), role]));

const dataUrl = (file) => `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;
// The islands sit in the middle of each capture: crop to the central part so they read larger.
const tiles = shuffled.map(({ shot }, i) => `<figure><div class="crop"><img src="${dataUrl(shot)}"></div><b>${i + 1}</b></figure>`);
const legend = `<figure class="legend"><p>Roles: archivo (documentación) · banco (pruebas) · estudio (arquitectura) ·
  puesto (exploración) · radar (depuración y seguridad) · refugio (general) · taller (código)</p>
  <p class="ask">Escribí número → rol</p></figure>`;
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; width: 1600px; height: 900px; background: #15171c; color: #e8e6df; font: 18px/1.35 monospace; }
  .grid { display: grid; grid-template-columns: repeat(4, 382px); grid-template-rows: repeat(2, 432px); gap: 12px;
    padding: 12px; }
  figure { position: relative; margin: 0; background: #0d0e12; overflow: hidden; }
  .crop { width: 382px; height: 432px; overflow: hidden; }
  .crop img { width: 640px; height: 400px; margin: -2px 0 0 -129px; transform: scale(1.08); transform-origin: 50% 40%;
    display: block; }
  b { position: absolute; top: 8px; left: 12px; font-size: 56px; color: #fff; text-shadow: 0 2px 6px #000; }
  .legend { padding: 28px; font-size: 21px; }
  .ask { margin-top: 36px; font-size: 26px; color: #f3d27a; }
</style></head><body><div class="grid">${tiles.join("")}${legend}</div></body></html>`;

const browser = await playwright.chromium.launch({ args: ["--use-angle=swiftshader"] });
let code = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  const png = await page.screenshot();
  fs.mkdirSync(dir, { recursive: true });
  const sheet = path.join(dir, `${fase}-roles-sheet.png`);
  const keyFile = path.join(dir, `${fase}-roles-key.json`);
  fs.writeFileSync(sheet, png);
  fs.writeFileSync(keyFile, `${JSON.stringify(key, null, 2)}\n`);
  const rel = (file) => path.relative(repo, file).split(path.sep).join("/");
  console.log(`${rel(sheet)} sha256=${crypto.createHash("sha256").update(png).digest("hex")}`);
  console.log(rel(keyFile));
} catch (e) {
  process.stderr.write(`${e?.stack ?? e}\n`);
  code = 1;
} finally {
  await browser.close();
}
process.exit(code);
