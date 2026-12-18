#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs, isDeepStrictEqual } from "node:util";
import {
  cellAt, decodeGrid, encodeGrid, gridIndex, material as m, measureGrid, neighbors, occupiedCells,
} from "../ui/src/scene/baked/grid.mjs";
import { bakeMainIsland } from "./citadel/compose.mjs";
import { summary } from "./citadel/measure.mjs";
import { composedRoles } from "../ui/src/scene/baked/roles.mjs";
import { bakeRoleIsland } from "./islands/index.mjs";
import { roleSummary } from "./islands/measure.mjs";

const directory = new URL("../ui/src/scene/baked/", import.meta.url);
const { values } = parseArgs({
  options: { seed: { type: "string", default: "1" }, check: { type: "boolean" }, roles: { type: "boolean" } },
});
const seed = Number(values.seed);
if (!/^[1-9]\d*$/.test(values.seed) || !Number.isInteger(seed) || seed > 0xffffffff) {
  throw new Error("La semilla tiene que ser un entero entre 1 y 4294967295");
}

function generate(seed) {
  function hash(x, z, salt) {
    let value = seed ^ Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1) ^ Math.imul(salt, 0x9e3779b1);
    value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
    value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
    return ((value ^ (value >>> 16)) >>> 0) / 0x100000000;
  }

  function noise(x, z, scale, salt) {
    const u = x / scale, v = z / scale;
    const ix = Math.floor(u), iz = Math.floor(v);
    const blend = (t) => t * t * (3 - 2 * t);
    const mix = (a, b, t) => a + (b - a) * t;
    const dx = blend(u - ix), dz = blend(v - iz);
    return mix(mix(hash(ix, iz, salt), hash(ix + 1, iz, salt), dx),
      mix(hash(ix, iz + 1, salt), hash(ix + 1, iz + 1, salt), dx), dz);
  }

  const grid = { seed, width: 55, height: 47, depth: 51, minX: -27, minY: -27, minZ: -25,
    cells: new Uint8Array(55 * 47 * 51) };
  const columns = new Map();
  const key = (x, z) => `${x},${z}`;
  const put = (x, y, z, value) => {
    const index = gridIndex(grid, x, y, z);
    if (index < 0) throw new Error(`Vóxel fuera de la grilla en ${x},${y},${z}`);
    grid.cells[index] = value;
  };
  const putInAir = (x, y, z, value) => {
    if (!cellAt(grid, x, y, z)) put(x, y, z, value);
  };
  const spin = hash(0, 0, 1) * 2 * Math.PI;
  for (let z = -23; z <= 23; z++) for (let x = -25; x <= 25; x++) {
    const angle = Math.atan2(z / 18, x / 21);
    const coast = 1 + 0.087 * Math.sin(angle * 3 + spin) + 0.051 * Math.cos(angle * 5 - spin)
      + (noise(x, z, 6, 2) - 0.5) * 0.15;
    const radial = Math.hypot(x / 21, z / 18) / coast;
    if (radial > 1) continue;
    const relief = noise(x, z, 7, 3);
    const top = radial > 0.85 ? 0 : relief > 0.7 ? 2 : relief > 0.44 ? 1 : 0;
    const bottom = -Math.round(2 + 15 * Math.pow(1 - radial, 0.58) + 3 * noise(x, z, 7, 4));
    columns.set(key(x, z), { x, z, top, bottom, radial, angle });
  }

  // Pick a coverage target by ranking a coherent field. The percentile leaves large bare and planted patches.
  const grassOrder = [...columns.values()].sort((a, b) => noise(b.x, b.z, 8, 5) - noise(a.x, a.z, 8, 5));
  const planted = new Set(grassOrder.slice(0, Math.round(grassOrder.length * 0.62)));
  for (const column of columns.values()) {
    const { x, z, top, bottom } = column;
    for (let y = bottom; y < top; y++) {
      const layer = Math.floor(-y + x * 0.12 + noise(x, z, 7, 6) * 3 + 10) % 10;
      put(x, y, z, y >= top - 2 ? m.earth : layer < 3 ? m.slate : layer === 7 ? m.limestone : m.shale);
    }
    put(x, top, z, planted.has(column) ? (noise(x, z, 4, 7) > 0.53 ? m.moss : m.grass)
      : noise(x, z, 6, 8) > 0.58 ? m.earth : m.shale);
  }

  // Use separate sectors for the long drips so adjacent shafts cannot inflate the count.
  const roots = [];
  const eligible = [...columns.values()].filter((c) => c.radial >= 0.58 && c.radial <= 0.91 && c.bottom >= -13);
  for (let i = 0; i < 12; i++) {
    const azimuth = i * Math.PI / 6 + spin;
    const candidates = eligible.filter((c) => Math.cos(c.angle - azimuth) > Math.cos(Math.PI / 12)
      && roots.every((root) => Math.hypot(c.x - root.x, c.z - root.z) >= 4));
    candidates.sort((a,b) => hash(b.x, b.z, 9) - hash(a.x, a.z, 9));
    const root = candidates[0];
    if (!root) continue;
    roots.push(root);
    const { x, z, bottom } = root;
    const length = Math.min(bottom + 23, 10 + Math.floor(hash(x, z, 10) * 6));
    for (let step = 1; step <= length; step++) {
      put(x, bottom - step, z, m.root);
      if (step < 4) {
        for (const [dx, dz] of neighbors) {
          if (hash(x + dx, z + dz, step + 12) > 0.46) putInAir(x + dx, bottom - step, z + dz, m.root);
        }
      }
    }
  }

  function waterfall(dx, dz, offset, length) {
    const xAt = (step) => dz * offset + dx * step;
    const zAt = (step) => dx * offset + dz * step;
    let edge = 25;
    while (edge >= 0 && !columns.has(key(xAt(edge), zAt(edge)))) edge--;
    if (edge < 0) throw new Error("No se encontró borde para el desborde");
    const rim = columns.get(key(xAt(edge), zAt(edge)));
    for (let step = edge - 7; step <= edge; step++) {
      for (let width = step <= edge - 3 ? -1 : 0; width <= (step <= edge - 3 ? 1 : 0); width++) {
        const deck = columns.get(key(xAt(step) + dz * width, zAt(step) + dx * width));
        if (deck) put(deck.x, deck.top, deck.z, m.water);
      }
    }
    for (let step = 0; step < length; step++) put(xAt(edge + 1), rim.top - step, zAt(edge + 1), m.water);
  }
  waterfall(0, 1, 6 + Math.floor(hash(0, 0, 19) * 4), 13);
  waterfall(1, 0, -6 - Math.floor(hash(0, 0, 20) * 4), 17);

  function tree(x, z, height, radius) {
    const { top } = columns.get(key(x, z));
    const crown = top + height;
    for (let y = top + 1; y <= crown; y++) putInAir(x, y, z, m.trunk);
    for (let dy = -3; dy <= 2; dy++) {
      for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) {
        const taper = radius - Math.abs(dy + 0.4) * 0.56;
        if (Math.hypot(dx, dz) < taper + hash(x + dx, z + dz, dy + 30) * 0.75) {
          putInAir(x + dx, crown + dy, z + dz, m.leaves);
        }
      }
    }
  }
  tree(-7, -5, 11, 4);
  tree(4, -8, 8, 3);
  tree(-11, 3, 7, 3);

  const edge = [...columns.values()].filter(({ x, z }) =>
    neighbors.some(([dx, dz]) => !columns.has(key(x + dx, z + dz))));
  edge.sort((a,b) => noise(b.x, b.z, 7, 21) - noise(a.x, a.z, 7, 21));
  let vines = 0;
  for (const { x, z, top } of edge) {
    if (vines >= Math.ceil(edge.length * 0.56)) break;
    const length = 5 + Math.floor(15 * hash(x, z, 22));
    for (const [dx, dz] of neighbors) {
      const tx = x + dx, tz = z + dz;
      if (columns.has(key(tx, tz))) continue;
      if (Array.from({ length }, (_, i) => cellAt(grid, tx, top - i, tz)).some(Boolean)) continue;
      for (let i = 0; i < length; i++) put(tx, top - i, tz, m.vine);
      vines++;
      break;
    }
  }
  return grid;
}

const grid = generate(seed);
const bytes = encodeGrid(grid);
const decoded = decodeGrid(bytes);
if (!isDeepStrictEqual(grid, decoded)) throw new Error("El RLE no reconstruye la grilla");
const report = measureGrid(decoded, bytes.length);
console.log(JSON.stringify(report));
if (seed === 1 && !(report.ratio >= 1.3 && report.ratio <= 2 && report.drips.length >= 8
  && report.vegetation.pct >= 50 && report.vegetation.pct <= 70 && report.vines.pct >= 40
  && report.spills.length >= 1 && report.bytes <= 150_000)) {
  throw new Error("La grilla de prueba no cumple los criterios de F4");
}

function writeGrid(file, bytes) {
  let current;
  try { current = readFileSync(file); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (current?.equals(bytes)) return;
  if (values.check) throw new Error(`Grilla ausente o desactualizada: ${fileURLToPath(file)}`);
  mkdirSync(new URL(".", file), { recursive: true });
  writeFileSync(file, bytes);
}

writeGrid(new URL(`test-${seed}.rle`, directory), bytes);
if (values.roles) {
  const profiles = [
    ["estudio", 48, 44, 223], ["taller", 56, 46, 277],
    ["banco", 48, 48, 331], ["radar", 40, 40, 397], ["archivo", 54, 48, 449],
    ["puesto", 44, 52, 503], ["refugio", 42, 40, 557],
  ];
  // F7: Main is composed at native size (citadel/), never scaled.
  const main = bakeMainIsland(171);
  const mainBytes = encodeGrid(main.grid);
  writeGrid(new URL("roles/observatorio.rle", directory), mainBytes);
  console.log(JSON.stringify({ role: "observatorio", width: main.grid.width, depth: main.grid.depth, bytes: mainBytes.length,
    ...summary(main) }));
  for (const [role, width, depth, roleSeed] of profiles) {
    // F8: composed roles are generated at native size by their own composer (islands/), never scaled.
    if (composedRoles.includes(role)) {
      const island = bakeRoleIsland(role, roleSeed);
      const composed = encodeGrid(island.grid);
      if (!isDeepStrictEqual(decodeGrid(composed), island.grid)) throw new Error(`El RLE no reconstruye ${role}`);
      writeGrid(new URL(`roles/${role}.rle`, directory), composed);
      console.log(JSON.stringify({ role, width, depth, bytes: composed.length, ...roleSummary(role, island) }));
      continue;
    }
    const source = generate(roleSeed);
    const occupied = occupiedCells(source);
    const bounds = occupied.reduce(([minX,maxX,minZ,maxZ],{x,z}) =>
      [Math.min(minX,x),Math.max(maxX,x),Math.min(minZ,z),Math.max(maxZ,z)],
      [Infinity,-Infinity,Infinity,-Infinity]);
    const scaled = { seed: roleSeed, width, depth, height: source.height, minX: -width / 2,
      minY: source.minY, minZ: -depth / 2, cells: new Uint8Array(width * depth * source.height) };
    const [minX,maxX,minZ,maxZ] = bounds;
    for (let y = 0; y < scaled.height; y++) for (let z = 0; z < depth; z++) for (let x = 0; x < width; x++) {
      const oldX = Math.round(minX + (maxX-minX) * x / (width-1));
      const oldZ = Math.round(minZ + (maxZ-minZ) * z / (depth-1));
      const value = cellAt(source, oldX, y + source.minY, oldZ);
      // The existing buildings and trees are layered on this base by the worker.
      if (value !== m.trunk && value !== m.leaves) scaled.cells[(y * depth + z) * width + x] = value;
    }
    const baked = encodeGrid(scaled);
    writeGrid(new URL(`roles/${role}.rle`, directory), baked);
    console.log(JSON.stringify({ role, width, depth, bytes: baked.length }));
  }
}
