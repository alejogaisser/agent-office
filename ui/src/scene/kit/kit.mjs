// Kit arquitectónico voxel (F6): piezas puras y deterministas, solo bloques enteros, con nombre de tipo (`kind`).
// Lo comparten el catálogo DEV (Vite), las pruebas (Node) y, más adelante, el horneado (F7/F8).
// Coordenadas locales: y desde 0 hacia arriba; x centrado (de -floor((w-1)/2) a w-1-floor((w-1)/2)); las piezas
// radiales y las que tienen espesor también se centran en z; el frente mira a +z.
// Todo se valida antes de generar: el mensaje de error es `kit.<pieza>: <parámetro> <regla> (recibido <valor>)`.

export const kitKinds = [
  "limestone", "smoothstone", "chiseled", "cobble", "cracked", "mossy", "shale", "slate", "copper",
  "oak", "gold", "glazed", "window", "wire", "lantern", "plaster", "roof",
];
export const kitPieceNames = ["wall", "arch", "column", "buttress", "spire", "dome", "gableRoof", "timberFrame", "railing", "stairs"];

const MAX = 256;
const fail = (piece, param, rule, value) => {
  throw new Error(`kit.${piece}: ${param} ${rule} (recibido ${typeof value === "string" ? JSON.stringify(value) : String(value)})`);
};
const int = (piece, param, value, min, max = MAX) => {
  if (!Number.isInteger(value) || value < min || value > max) fail(piece, param, `debe ser un entero entre ${min} y ${max}`, value);
  return value;
};
const kindOf = (piece, param, value) => {
  if (!kitKinds.includes(value)) fail(piece, param, "debe ser un tipo del kit", value);
  return value;
};
const flag = (piece, param, value) => {
  if (typeof value !== "boolean") fail(piece, param, "debe ser booleano", value);
  return value;
};
const options = (piece, o) => {
  if (o === null || typeof o !== "object") fail(piece, "options", "debe ser un objeto", o);
  return o;
};
const lo = (n) => -Math.floor((n - 1) / 2);

class Cells {
  constructor() { this.map = new Map(); }
  set(x, y, z, kind) { this.map.set(`${x},${y},${z}`, { x, y, z, kind }); }
  has(x, y, z) { return this.map.has(`${x},${y},${z}`); }
  list() { return sorted([...this.map.values()]); }
}
const sorted = (blocks) => blocks.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
const piece = (name, cells) => ({ name, blocks: cells.list() });

// Celdas (x, z) con dx² + dz² <= r(r+1): 1, 9, 21, 37, 69...
function diskCells(r) {
  const out = [];
  for (let z = -r; z <= r; z++) for (let x = -r; x <= r; x++) if (x * x + z * z <= r * (r + 1)) out.push([x, z]);
  return out;
}

export function wall(o = {}) {
  options("wall", o);
  const { length = 9, height = 5, thickness = 1, kind = "limestone", cap = "smoothstone", crenels = false } = o;
  int("wall", "length", length, 1); int("wall", "height", height, 1); int("wall", "thickness", thickness, 1, 3);
  kindOf("wall", "kind", kind); kindOf("wall", "cap", cap); flag("wall", "crenels", crenels);
  const c = new Cells();
  for (let z = 0; z < thickness; z++) {
    for (let i = 0; i < length; i++) {
      for (let y = 0; y < height; y++) c.set(lo(length) + i, y, lo(thickness) + z, y === height - 1 ? cap : kind);
      if (crenels && i % 2 === 0) c.set(lo(length) + i, height, lo(thickness) + z, cap);
    }
  }
  return piece("wall", c);
}

export function arch(o = {}) {
  options("arch", o);
  const { span = 5, height = 4, pier = 1, crown = 1, thickness = 1, kind = "limestone", keystone = "chiseled", fill = null } = o;
  int("arch", "span", span, 3, 63); int("arch", "height", height, 1); int("arch", "pier", pier, 1, 3);
  int("arch", "crown", crown, 1, 8); int("arch", "thickness", thickness, 1, 3);
  kindOf("arch", "kind", kind); kindOf("arch", "keystone", keystone);
  if (fill !== null && fill !== undefined) kindOf("arch", "fill", fill);
  const width = span + 2 * pier;
  const rows = [];
  for (let t = 0; 2 * Math.round(span - Math.sqrt(span * span - t * t)) < span; t++) {
    const inset = Math.round(span - Math.sqrt(span * span - t * t));
    rows.push([pier + inset, pier + span - 1 - inset]);
  }
  const c = new Cells();
  const x0 = lo(width);
  const centers = span % 2 ? [pier + (span - 1) / 2] : [pier + span / 2 - 1, pier + span / 2];
  for (let tz = 0; tz < thickness; tz++) {
    const z = lo(thickness) + tz;
    const middle = z === 0;
    const put = (i, y, hole) => {
      if (!hole) c.set(x0 + i, y, z, kind);
      else if (fill && middle) c.set(x0 + i, y, z, fill);
    };
    for (let y = 0; y < height; y++) {
      for (let i = 0; i < width; i++) put(i, y, i >= pier && i < pier + span);
    }
    rows.forEach(([a, b], t) => {
      for (let i = 0; i < width; i++) put(i, height + t, i >= a && i <= b);
    });
    for (let k = 0; k < crown; k++) {
      for (let i = 0; i < width; i++) {
        const key = k === 0 && centers.includes(i);
        c.set(x0 + i, height + rows.length + k, z, key ? keystone : kind);
      }
    }
  }
  return piece("arch", c);
}

export function column(o = {}) {
  options("column", o);
  const { height = 8, radius = 1, kind = "smoothstone", capital = "chiseled" } = o;
  int("column", "height", height, 3); int("column", "radius", radius, 0, 4);
  kindOf("column", "kind", kind); kindOf("column", "capital", capital);
  const c = new Cells();
  for (let y = 0; y < height; y++) {
    const edge = y === 0 || y === height - 1;
    for (const [x, z] of diskCells(edge ? radius + 1 : radius)) c.set(x, y, z, edge ? capital : kind);
  }
  return piece("column", c);
}

export function buttress(o = {}) {
  options("buttress", o);
  const { height = 9, depth = 3, width = 1, kind = "cobble", cap = "smoothstone" } = o;
  int("buttress", "height", height, 2);
  int("buttress", "depth", depth, 1, height);
  int("buttress", "width", width, 1, 3);
  kindOf("buttress", "kind", kind); kindOf("buttress", "cap", cap);
  const c = new Cells();
  const topOf = [];
  for (let z = 0; z < depth; z++) {
    for (let y = 0; y < height; y++) if (z < depth - Math.floor((y * depth) / height)) topOf[z] = y;
  }
  for (let z = 0; z < depth; z++) {
    for (let y = 0; y <= topOf[z]; y++) {
      for (let i = 0; i < width; i++) c.set(lo(width) + i, y, z, y === topOf[z] ? cap : kind);
    }
  }
  return piece("buttress", c);
}

export function spire(o = {}) {
  options("spire", o);
  const { radius = 2, height = 30, kind = "roof", tip = "gold", tipHeight = 2 } = o;
  int("spire", "radius", radius, 1, 8); int("spire", "height", height, 2);
  int("spire", "tipHeight", tipHeight, 0, height);
  kindOf("spire", "kind", kind); kindOf("spire", "tip", tip);
  const c = new Cells();
  for (let y = 0; y < height; y++) {
    const r = Math.min(radius, Math.floor(((radius + 1) * (height - y)) / height));
    for (const [x, z] of diskCells(r)) c.set(x, y, z, y >= height - tipHeight ? tip : kind);
  }
  return piece("spire", c);
}

export function dome(o = {}) {
  options("dome", o);
  const { radius = 6, kind = "copper", finial = "gold", finialHeight = 2 } = o;
  int("dome", "radius", radius, 2, 24); int("dome", "finialHeight", finialHeight, 0, 8);
  kindOf("dome", "kind", kind); kindOf("dome", "finial", finial);
  const limit = radius * (radius + 1);
  const inside = (x, y, z) => x * x + Math.max(y, 0) ** 2 + z * z <= limit;
  const c = new Cells();
  for (let y = 0; y <= radius; y++) {
    for (let z = -radius; z <= radius; z++) {
      for (let x = -radius; x <= radius; x++) {
        if (!inside(x, y, z)) continue;
        let edge = false;
        for (let dy = -1; dy <= 1 && !edge; dy++) for (let dz = -1; dz <= 1 && !edge; dz++) for (let dx = -1; dx <= 1; dx++) {
          if ((dx || dy || dz) && !inside(x + dx, y + dy, z + dz)) { edge = true; break; }
        }
        if (edge) c.set(x, y, z, kind);
      }
    }
  }
  for (let i = 0; i < finialHeight; i++) c.set(0, radius + 1 + i, 0, finial);
  return piece("dome", c);
}

export function gableRoof(o = {}) {
  options("gableRoof", o);
  const { span = 7, length = 8, overhang = 1, kind = "roof", ridge = "roof", gable = "plaster" } = o;
  int("gableRoof", "span", span, 5, 63);
  if (span % 2 === 0) fail("gableRoof", "span", "debe ser impar", span);
  int("gableRoof", "length", length, 1); int("gableRoof", "overhang", overhang, 0, 2);
  kindOf("gableRoof", "kind", kind); kindOf("gableRoof", "ridge", ridge); kindOf("gableRoof", "gable", gable);
  const a = (span - 1) / 2;
  const x0 = lo(length);
  const c = new Cells();
  for (let x = x0 - overhang; x <= x0 + length - 1 + overhang; x++) {
    const end = x === x0 || x === x0 + length - 1;
    for (let k = 0; k <= a; k++) {
      if (k === a) { c.set(x, k, 0, ridge); continue; }
      for (let z = -(a - k); z <= a - k; z++) {
        if (Math.abs(z) >= a - k - 1) c.set(x, k, z, kind);
        else if (end) c.set(x, k, z, gable);
      }
    }
  }
  return piece("gableRoof", c);
}

export function timberFrame(o = {}) {
  options("timberFrame", o);
  const { length = 9, height = 7, beam = "oak", infill = "plaster" } = o;
  int("timberFrame", "length", length, 5, 257);
  if ((length - 1) % 4 !== 0) fail("timberFrame", "length", "debe ser 4n+1", length);
  int("timberFrame", "height", height, 5);
  kindOf("timberFrame", "beam", beam); kindOf("timberFrame", "infill", infill);
  const c = new Cells();
  for (let x = 0; x < length; x++) {
    for (let y = 0; y < height; y++) {
      let kind = infill;
      if (y === 0 || y === height - 1 || y === Math.floor(height / 2) || x % 4 === 0) kind = beam;
      else {
        const bx = x % 4;
        const k = (y - 1) % 3;
        if ((Math.floor(x / 4) % 2 === 0 ? bx - 1 : 3 - bx) === k) kind = beam;
      }
      c.set(lo(length) + x, y, 0, kind);
    }
  }
  return piece("timberFrame", c);
}

export function railing(o = {}) {
  options("railing", o);
  const { length = 9, post = "chiseled", rail = "smoothstone", baluster = "wire" } = o;
  int("railing", "length", length, 2);
  kindOf("railing", "post", post); kindOf("railing", "rail", rail); kindOf("railing", "baluster", baluster);
  const c = new Cells();
  for (let x = 0; x < length; x++) {
    const isPost = x % 4 === 0 || x === length - 1;
    const px = lo(length) + x;
    if (isPost) c.set(px, 0, 0, post);
    else if (x % 2 === 0) c.set(px, 0, 0, baluster);
    c.set(px, 1, 0, rail);
    if (isPost) c.set(px, 2, 0, post);
  }
  return piece("railing", c);
}

export function stairs(o = {}) {
  options("stairs", o);
  const { width = 3, rise = 6, kind = "cobble", tread = "smoothstone" } = o;
  int("stairs", "width", width, 1, 64); int("stairs", "rise", rise, 1, 128);
  kindOf("stairs", "kind", kind); kindOf("stairs", "tread", tread);
  const c = new Cells();
  for (let k = 0; k < rise; k++) {
    for (let i = 0; i < width; i++) for (let y = 0; y <= k; y++) c.set(lo(width) + i, y, -k, y === k ? tread : kind);
  }
  return piece("stairs", c);
}

const builders = { wall, arch, column, buttress, spire, dome, gableRoof, timberFrame, railing, stairs };

export function transform(source, at = {}) {
  const { x = 0, y = 0, z = 0, rotation = 0 } = at;
  if (![0, 90, 180, 270].includes(rotation)) fail("transform", "rotation", "debe ser 0, 90, 180 o 270", rotation);
  for (const [name, value] of [["x", x], ["y", y], ["z", z]]) {
    if (!Number.isInteger(value)) fail("transform", name, "debe ser un entero", value);
  }
  const blocks = source.blocks.map((b) => {
    const [rx, rz] = rotation === 90 ? [-b.z, b.x] : rotation === 180 ? [-b.x, -b.z] : rotation === 270 ? [b.z, -b.x] : [b.x, b.z];
    return { x: rx + x, y: b.y + y, z: rz + z, kind: b.kind };
  });
  return { name: source.name, blocks: sorted(blocks) };
}

// El último bloque gana cuando dos piezas se superponen.
export function compose(name, parts) {
  const c = new Cells();
  for (const part of parts) for (const b of part.blocks) c.set(b.x, b.y, b.z, b.kind);
  return { name, blocks: c.list() };
}

export function bounds(source) {
  if (!source.blocks.length) throw new Error("kit.bounds: piece sin bloques");
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { x, y, z } of source.blocks) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minY, maxY, minZ, maxZ, width: maxX - minX + 1, height: maxY - minY + 1, depth: maxZ - minZ + 1 };
}

// La tira de aire más ancha entre bloques en y = minY, en la capa z del frente (maxZ).
export function archOpening(source) {
  const b = bounds(source);
  const solid = new Set(source.blocks.filter((k) => k.y === b.minY && k.z === b.maxZ).map((k) => k.x));
  let best = 0, run = 0, seen = false;
  for (let x = b.minX; x <= b.maxX; x++) {
    if (solid.has(x)) { if (seen) best = Math.max(best, run); seen = true; run = 0; } else run++;
  }
  return best;
}

export function spireRatio(source) {
  const b = bounds(source);
  return b.height / Math.max(b.width, b.depth);
}

// --- Catálogo (datos puros): 11 exhibiciones, ordenadas de izquierda a derecha y por fila. ---
// `discs` y `ring` son solo auxiliares del catálogo (pedestal y tambor); no son piezas del kit.
const at = (x = 0, y = 0, z = 0, rotation = 0) => ({ x, y, z, rotation });
export const catalogSpec = [
  { id: "spire7", label: "Chapitel 7:1", row: "back", parts: [
    { piece: "discs", options: { radius: 4, rows: 2, kind: "chiseled" }, at: at() },
    { piece: "spire", options: { radius: 3, height: 49 }, at: at(0, 2) },
  ] },
  { id: "spire6", label: "Chapitel 6:1", row: "back", parts: [{ piece: "spire", options: { radius: 2, height: 30 }, at: at() }] },
  { id: "dome", label: "Cúpula", row: "back", parts: [
    { piece: "ring", options: { radius: 6, rows: 3, kind: "limestone" }, at: at() },
    { piece: "dome", options: { radius: 6 }, at: at(0, 3) },
  ] },
  { id: "colonnade", label: "Columnata", row: "back", parts: [
    { piece: "column", options: { radius: 1, height: 8 }, at: at(-5) },
    { piece: "column", options: { radius: 1, height: 8 }, at: at(0) },
    { piece: "column", options: { radius: 1, height: 8 }, at: at(5) },
    { piece: "wall", options: { length: 15, height: 1, thickness: 3, kind: "chiseled", cap: "chiseled" }, at: at(0, 8) },
  ] },
  { id: "column", label: "Columna", row: "back", parts: [{ piece: "column", options: { radius: 2, height: 12 }, at: at() }] },
  { id: "arch5", label: "Arco 5", row: "back", parts: [{ piece: "arch", options: { span: 5, height: 4 }, at: at() }] },
  { id: "wall", label: "Muro almenado", row: "front", parts: [{ piece: "wall", options: { length: 9, height: 5, crenels: true }, at: at() }] },
  { id: "stairs", label: "Escalera y baranda", row: "front", parts: [
    { piece: "stairs", options: { width: 3, rise: 6 }, at: at() },
    { piece: "railing", options: { length: 9 }, at: at(3, 0, -1, 90) },
  ] },
  { id: "arcade", label: "Arcada", row: "front", parts: [
    { piece: "arch", options: { span: 7, height: 6 }, at: at(0) },
    { piece: "arch", options: { span: 7, height: 6, fill: "glazed" }, at: at(8) },
    { piece: "arch", options: { span: 7, height: 6 }, at: at(16) },
  ] },
  { id: "buttresses", label: "Contrafuertes", row: "front", parts: [
    { piece: "wall", options: { length: 9, height: 10 }, at: at() },
    { piece: "buttress", options: { height: 9, depth: 3, width: 1 }, at: at(-4, 0, 1) },
    { piece: "buttress", options: { height: 9, depth: 3, width: 1 }, at: at(4, 0, 1) },
  ] },
  { id: "house", label: "Casa de entramado", row: "front", parts: [
    { piece: "timberFrame", options: { length: 9, height: 7 }, at: at(0, 0, 4, 0) },
    { piece: "timberFrame", options: { length: 9, height: 7 }, at: at(0, 0, -4, 180) },
    { piece: "timberFrame", options: { length: 9, height: 7 }, at: at(4, 0, 0, 90) },
    { piece: "timberFrame", options: { length: 9, height: 7 }, at: at(-4, 0, 0, 270) },
    { piece: "gableRoof", options: { span: 11, length: 9, overhang: 1 }, at: at(0, 7) },
  ] },
];

function stack(name, o, ring) {
  const { radius, rows, kind } = o;
  const c = new Cells();
  const inner = ring ? new Set(diskCells(radius - 1).map(([x, z]) => `${x},${z}`)) : new Set();
  for (let y = 0; y < rows; y++) for (const [x, z] of diskCells(radius)) if (!inner.has(`${x},${z}`)) c.set(x, y, z, kind);
  return piece(name, c);
}

export function buildPart({ piece: name, options: o, at: place }) {
  const base = name === "discs" ? stack("discs", o, false) : name === "ring" ? stack("ring", o, true) : builders[name]?.(o);
  if (!base) throw new Error(`kit.catalog: piece desconocida (recibido ${JSON.stringify(name)})`);
  return transform(base, place);
}

export function buildExhibit(spec) {
  return compose(spec.id, spec.parts.map(buildPart));
}
