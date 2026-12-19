// F6: pruebas del kit arquitectónico (ui/src/scene/kit/kit.mjs). Sin dependencias: importa el .mjs directamente.
// Salida: `CHECK <nombre> ok` o `FAIL <nombre>: <motivo>`; código 1 si algo falla. Imprime `kit sha256=<hex>`.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const kit = await import(pathToFileURL(join(root, "ui/src/scene/kit/kit.mjs")).href);
const { bounds, transform, compose, archOpening, spireRatio, kitKinds, kitPieceNames, catalogSpec, buildPart, buildExhibit } = kit;

let failed = false;
const check = (name, fn) => {
  try {
    fn();
    console.log(`CHECK ${name} ok`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const eq = (a, b, m) => {
  if (a !== b) throw new Error(`${m ?? "expected"}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
};
const ok = (c, m) => {
  if (!c) throw new Error(m);
};

// Por pieza: casos de la tabla del plan. El primero es el de referencia (simetría, rotación, conectividad).
// dims = ancho x alto x profundidad.
const cases = {
  wall: [
    { o: { length: 9, height: 5, crenels: true }, n: 50, dims: [9, 6, 1] },
    { o: { length: 9, height: 5, thickness: 2 }, n: 90, dims: [9, 5, 2] },
  ],
  arch: [
    { o: { span: 5, height: 4 }, n: 31, dims: [7, 10, 1] },
    { o: { span: 7, height: 6 }, n: 49, dims: [9, 14, 1] },
    { o: { span: 5, height: 4, thickness: 2 }, n: 62, dims: [7, 10, 2] },
    { o: { span: 5, height: 4, fill: "glazed" }, n: 70, dims: [7, 10, 1] },
  ],
  column: [
    { o: { height: 8, radius: 1 }, n: 96, dims: [5, 8, 5] },
    { o: { height: 12, radius: 2 }, n: 284, dims: [7, 12, 7] },
    { o: { height: 6, radius: 0 }, n: 22, dims: [3, 6, 3] },
  ],
  buttress: [
    { o: { height: 9, depth: 3, width: 1 }, n: 18, dims: [1, 9, 3] },
    { o: { height: 12, depth: 4, width: 2 }, n: 60, dims: [2, 12, 4] },
  ],
  spire: [
    { o: { radius: 2, height: 30 }, n: 330, dims: [5, 30, 5] },
    { o: { radius: 3, height: 49 }, n: 853, dims: [7, 49, 7] },
  ],
  dome: [
    { o: { radius: 4 }, n: 167, dims: [9, 7, 9] },
    { o: { radius: 6 }, n: 363, dims: [13, 9, 13] },
    { o: { radius: 4, finialHeight: 0 }, n: 165, dims: [9, 5, 9] },
  ],
  gableRoof: [
    { o: { span: 7, length: 8, overhang: 1 }, n: 128, dims: [10, 4, 7] },
    { o: { span: 9, length: 10, overhang: 1 }, n: 210, dims: [12, 5, 9] },
  ],
  timberFrame: [
    { o: { length: 9, height: 7 }, n: 63, dims: [9, 7, 1], kinds: { oak: 47, plaster: 16 } },
    { o: { length: 13 }, n: 91, dims: [13, 7, 1], kinds: { oak: 67, plaster: 24 } },
  ],
  railing: [
    { o: { length: 9 }, n: 17, dims: [9, 3, 1] },
    { o: { length: 10 }, n: 20, dims: [10, 3, 1] },
  ],
  stairs: [{ o: { width: 3, rise: 6 }, n: 63, dims: [3, 6, 6] }],
};
const mirrorZ = new Set(["column", "spire", "dome", "gableRoof"]);
const quarter = new Set(["column", "spire", "dome"]);
const evaluated = [];
const mk = (name, o) => {
  const p = kit[name](o);
  evaluated.push({ name, o, blocks: p.blocks });
  return p;
};
const keyOf = (b) => `${b.x},${b.y},${b.z},${b.kind}`;
const setOf = (p) => new Set(p.blocks.map(keyOf));
const sameSet = (a, b) => a.size === b.size && [...a].every((k) => b.has(k));
const dimsOf = (p) => { const b = bounds(p); return [b.width, b.height, b.depth]; };

ok(kitPieceNames.length === 10, "kitPieceNames");
for (const name of kitPieceNames) {
  const list = cases[name];
  const first = mk(name, list[0].o);

  check(`${name}.count`, () => {
    for (const c of list) {
      const p = mk(name, c.o);
      eq(p.blocks.length, c.n, `${name} ${JSON.stringify(c.o)}`);
      if (c.kinds) {
        for (const [kind, n] of Object.entries(c.kinds)) eq(p.blocks.filter((b) => b.kind === kind).length, n, `${kind} de ${JSON.stringify(c.o)}`);
      }
    }
    const seen = new Set();
    let prev = null;
    for (const b of first.blocks) {
      const k = `${b.x},${b.y},${b.z}`;
      ok(!seen.has(k), `posición repetida ${k}`);
      seen.add(k);
      ok(kitKinds.includes(b.kind), `tipo ajeno ${b.kind}`);
      ok(!("size" in b) && !("shade" in b), "bloque no unitario");
      ok(!prev || prev.y < b.y || (prev.y === b.y && (prev.z < b.z || (prev.z === b.z && prev.x < b.x))), `orden roto en ${k}`);
      prev = b;
    }
    eq(first.name, name, "name");
  });

  check(`${name}.bounds`, () => {
    for (const c of list) {
      const p = mk(name, c.o);
      eq(dimsOf(p).join("x"), c.dims.join("x"), `bounds de ${JSON.stringify(c.o)}`);
      eq(bounds(p).minY, 0, "minY");
    }
  });

  check(`${name}.symmetry`, () => {
    const b = bounds(first);
    const mirrored = new Set(first.blocks.map((k) => keyOf({ ...k, x: b.minX + b.maxX - k.x })));
    ok(sameSet(setOf(first), mirrored), "no es simétrica en x");
    if (mirrorZ.has(name)) {
      const mz = new Set(first.blocks.map((k) => keyOf({ ...k, z: b.minZ + b.maxZ - k.z })));
      ok(sameSet(setOf(first), mz), "no es simétrica en z");
    }
    if (quarter.has(name)) ok(sameSet(setOf(first), setOf(transform(first, { rotation: 90 }))), "cambia al rotar 90");
  });

  check(`${name}.rotation`, () => {
    const r = (p, rotation) => transform(p, { rotation });
    for (const rotation of [90, 180, 270]) eq(r(first, rotation).blocks.length, first.blocks.length, `cantidad con ${rotation}`);
    const b = bounds(first);
    for (const rotation of [90, 270]) {
      const rb = bounds(r(first, rotation));
      eq(`${rb.width}x${rb.depth}`, `${b.depth}x${b.width}`, `ancho y profundidad con ${rotation}`);
    }
    let turned = first;
    for (let i = 0; i < 4; i++) turned = r(turned, 90);
    ok(sameSet(setOf(turned), setOf(first)), "cuatro giros de 90 no dan el original");
    ok(sameSet(setOf(r(r(first, 90), 270)), setOf(first)), "90 y 270 no se anulan");
  });

  check(`${name}.connected`, () => {
    for (const c of list) {
      const p = mk(name, c.o);
      const cells = new Map(p.blocks.map((k) => [`${k.x},${k.y},${k.z}`, k]));
      const minY = bounds(p).minY;
      const queue = p.blocks.filter((k) => k.y === minY);
      const seen = new Set(queue.map((k) => `${k.x},${k.y},${k.z}`));
      for (let i = 0; i < queue.length; i++) {
        const { x, y, z } = queue[i];
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const k = `${x + dx},${y + dy},${z + dz}`;
          if (cells.has(k) && !seen.has(k)) { seen.add(k); queue.push(cells.get(k)); }
        }
      }
      eq(seen.size, p.blocks.length, `bloques sueltos en ${JSON.stringify(c.o)}`);
    }
  });
}

check("arch.opening", () => {
  eq(archOpening(mk("arch", { span: 5 })), 5, "span 5");
  eq(archOpening(mk("arch", { span: 7 })), 7, "span 7");
  for (const span of [5, 7]) {
    const p = mk("arch", { span, height: 4 });
    const b = bounds(p);
    const cx = b.minX + 1 + (span - 1) / 2;
    const column = p.blocks.filter((k) => k.x === cx && k.z === b.maxZ);
    eq(column.length, 1, `bloques en la columna central de span ${span}`);
    eq(column[0].kind, "chiseled", "la llave es la primera celda maciza sobre el vértice");
    eq(column[0].y, b.maxY, "la llave queda en la hilera de coronación (y=0 hasta el vértice vacío)");
  }
});

check("spire.ratio", () => {
  eq(spireRatio(mk("spire", { radius: 2, height: 30 })), 6, "r2 h30");
  eq(spireRatio(mk("spire", { radius: 3, height: 49 })), 7, "r3 h49");
});

check("errors", () => {
  const bad = [
    ["arch", "span", () => kit.arch({ span: 2 })],
    ["arch", "span", () => kit.arch({ span: 4.5 })],
    ["wall", "thickness", () => kit.wall({ thickness: 4 })],
    ["wall", "height", () => kit.wall({ height: -1 })],
    ["column", "kind", () => kit.column({ kind: "stone" })],
    ["timberFrame", "length", () => kit.timberFrame({ length: 8 })],
    ["gableRoof", "span", () => kit.gableRoof({ span: 6 })],
    ["dome", "radius", () => kit.dome({ radius: 1 })],
    ["spire", "radius", () => kit.spire({ radius: 0 })],
    ["transform", "rotation", () => transform(kit.wall(), { rotation: 45 })],
    ["buttress", "depth", () => kit.buttress({ height: 3, depth: 4 })],
  ];
  for (const [name, param, run] of bad) {
    let result;
    try { result = run(); } catch (e) {
      ok(e instanceof Error, "no es Error");
      ok(e.message.startsWith(`kit.${name}: ${param}`), `mensaje ${JSON.stringify(e.message)}`);
      continue;
    }
    throw new Error(`kit.${name}: ${param} no falló (devolvió ${result?.blocks?.length} bloques)`);
  }
});

// --- tipos y paleta (se lee el fuente de voxel-materials.ts sin importarlo) ---
const source = readFileSync(join(root, "ui/src/scene/voxel-materials.ts"), "utf8");
const block = source.match(/const palette = \{([\s\S]*?)\} as const;/);
const entries = block ? [...block[1].matchAll(/^\s*(\w+): \[([^\]]*)\]/gm)].map((m) => [m[1], [...m[2].matchAll(/"(#[0-9a-fA-F]{6})"/g)].map((h) => h[1])]) : [];
const keys = entries.map(([k]) => k);
const original = ["grass", "earth", "shale", "cracked", "mossy", "chiseled", "smoothstone", "cobble", "slate", "limestone", "sandstone",
  "terracotta", "snow", "copper", "oak", "pine", "leaves", "cherry", "goldleaf", "gold", "crimson", "amethyst", "window", "darkwindow",
  "glazed", "lantern", "water", "moss", "foam", "mistWater", "mistBlend", "mistTail", "wire", "packet", "work", "cloud"];

check("kinds.exist", () => {
  ok(keys.length > 0, "no se pudo leer palette");
  for (const kind of kitKinds) ok(keys.includes(kind), `${kind} no está en palette`);
  eq(new Set(kitKinds).size, kitKinds.length, "kitKinds repetidos");
});

check("palette.order", () => {
  eq(keys.slice(0, original.length).join(","), original.join(","), "las claves existentes cambiaron de orden");
  eq(keys.indexOf("plaster"), original.length, "plaster va justo después de cloud");
  eq(keys.indexOf("roof"), original.length + 1, "roof va después de plaster");
});

check("palette.saturation", () => {
  const colors = entries.filter(([k]) => k === "plaster" || k === "roof").flatMap(([, list]) => list);
  eq(colors.length, 8, "colores nuevos");
  for (const hex of colors) {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const s = max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
    ok(s <= 0.65, `${hex} tiene S=${s.toFixed(2)}`);
  }
});

// --- catálogo ---
const exhibits = catalogSpec.map((spec) => ({ spec, piece: buildExhibit(spec) }));
for (const { piece } of exhibits) evaluated.push({ name: `exhibit:${piece.name}`, o: null, blocks: piece.blocks });
const partsOf = (name) => catalogSpec.flatMap(({ parts }) => parts.filter((part) => part.piece === name));

check("catalog.exhibits", () => {
  eq(catalogSpec.length, 11, "exhibiciones");
  eq(new Set(catalogSpec.map((s) => s.id)).size, 11, "ids repetidos");
  for (const { piece } of exhibits) ok(piece.blocks.length > 0, `${piece.name} vacía`);
});
check("catalog.arches", () => {
  const arches = partsOf("arch");
  ok(arches.length >= 4, "faltan arcos en el catálogo");
  for (const part of arches) {
    const open = archOpening(buildPart({ ...part, options: { ...part.options, fill: null }, at: { x: 0, y: 0, z: 0, rotation: 0 } }));
    ok(open >= 5, `arco con hueco ${open}`);
  }
});
check("catalog.spires", () => {
  const spires = partsOf("spire");
  eq(spires.length, 2, "chapiteles");
  for (const part of spires) {
    const ratio = spireRatio(buildPart({ ...part, at: { x: 0, y: 0, z: 0, rotation: 0 } }));
    ok(ratio >= 6, `chapitel ${ratio}:1`);
  }
});
check("compose.order", () => {
  const a = kit.wall({ length: 3, height: 1, kind: "cobble", cap: "cobble" });
  const b = kit.wall({ length: 3, height: 1, kind: "gold", cap: "gold" });
  const joined = compose("x", [a, transform(b, { x: 1 })]);
  eq(joined.blocks.length, 4, "unión");
  eq(joined.blocks.find((k) => k.x === 1).kind, "gold", "el último gana");
});

const sha = createHash("sha256").update(JSON.stringify(evaluated)).digest("hex");
console.log(`kit sha256=${sha}`);
process.exit(failed ? 1 : 0);
