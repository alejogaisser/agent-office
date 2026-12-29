// AOI1 stores grid bounds and row-major (x, z, y) runs of a uint16 length and a byte material.
export const material = Object.freeze({
  air: 0, slate: 1, shale: 2, earth: 3, grass: 4, moss: 5, limestone: 6,
  root: 7, vine: 8, trunk: 9, leaves: 10, water: 11,
  // F7: Main's citadel. Architecture keeps its own codes even when it is painted like the rock (ashlar = limestone).
  ashlar: 12, smoothstone: 13, chiseled: 14, cobble: 15, cracked: 16, mossy: 17, copper: 18, oak: 19, gold: 20,
  glazed: 21, window: 22, wire: 23, lantern: 24, plaster: 25, roof: 26, pine: 27, cherry: 28,
  mistWater: 29, mistBlend: 30, mistTail: 31, foam: 32, slatework: 33, shalework: 34,
  // F8: one island per role. New codes go at the end with fixed numbers (F8a: 35-37, F8b: 38-45, F8c: 46-47).
  snow: 35, ice: 36, sandstone: 37,
  tile: 38, brick: 39, timber: 40, hay: 41, wheat: 42, flowers: 43, sail: 44, log: 45,
  books: 46, hedge: 47,
  // ADR 0057: the cherry blossom of the refuge.
  blossom: 48,
  // ADR 0059: for the islands to come. Red stays for the state: the leaves are orange and gold.
  orangeleaf: 49, goldleaf: 50, crystal: 51,
});
// Code -> VoxelKind, shared by the bake, the worker and the tests. The index is the AOI1 code.
export const materialKind = Object.freeze([
  null, "slate", "shale", "earth", "grass", "moss", "limestone", "earth", "leaves", "oak", "leaves", "water",
  "limestone", "smoothstone", "chiseled", "cobble", "cracked", "mossy", "copper", "oak", "gold", "glazed", "window",
  "wire", "lantern", "plaster", "roof", "pine", "cherry", "mistWater", "mistBlend", "mistTail", "foam", "slate", "shale",
  "snow", "ice", "sandstone",
  "terracotta", "brick", "timber", "hay", "wheat", "flowers", "sail", "log",
  "books", "hedge", "blossom",
  "orangeleaf", "goldleaf", "amethyst",
]);
export const architecture = new Set([12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 33, 34, 37, 38, 39, 40, 44, 45, 46]);
export const vegetation = new Set([material.grass, material.moss, material.vine, material.leaves, material.pine, material.cherry,
  material.wheat, material.flowers, material.hedge, material.blossom, material.orangeleaf, material.goldleaf]);
const headerBytes = 20;
const magic = 0x414f4931; // AOI1
/** ADR 0059: the most cells of a grid. The castle takes about 3.6 million. */
export const MAX_CELLS = 6_000_000;
export const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const terrain = new Set([material.slate, material.shale, material.earth, material.grass, material.moss, material.limestone]);

export function gridIndex(grid, x, y, z) {
  const ix = x - grid.minX, iy = y - grid.minY, iz = z - grid.minZ;
  if (ix < 0 || ix >= grid.width || iy < 0 || iy >= grid.height || iz < 0 || iz >= grid.depth) return -1;
  return (iy * grid.depth + iz) * grid.width + ix;
}

export function cellAt(grid, x, y, z) {
  return grid.cells[gridIndex(grid, x, y, z)] ?? material.air;
}

/** Stops a grid over the limit: when it is baked and read, before a role island is composed, and for the box of a list of blocks. Whoever meshes a grid does not look again. */
export function checkGridSize(width, height, depth) {
  const size = width * height * depth, count = (n) => n.toLocaleString("es-AR");
  if (size > MAX_CELLS) throw new Error(`La grilla de ${width}×${height}×${depth} tiene ${count(size)} celdas y el límite es ${count(MAX_CELLS)}`);
}

/** Stops what the numbers of the file cannot keep: it would come back as another grid, or not at all. The materials are looked at run by run. */
function checkFits({ seed, width, height, depth, minX, minY, minZ, cells }) {
  const whole = (n, low, high) => Number.isInteger(n) && n >= low && n <= high, size = `${width}×${height}×${depth}`;
  if (![width, height, depth].every((n) => whole(n, 1, 0xffff))) throw new Error(`La grilla es de ${size} y cada lado es un número entero de 1 a 65535`);
  checkGridSize(width, height, depth);
  if (cells.length !== width * height * depth) throw new Error(`La grilla de ${size} son ${width * height * depth} celdas y tiene ${cells.length}`);
  if (![minX, minY, minZ].every((n) => whole(n, -0x8000, 0x7fff))) throw new Error(`La grilla empieza en (${minX}, ${minY}, ${minZ}) y cada número es entero, de −32768 a 32767`);
  if (!whole(seed, 0, 0xffffffff)) throw new Error(`La semilla ${seed} no es un entero de 0 a 4294967295`);
}

export function encodeGrid(grid) {
  const { seed, width, height, depth, minX, minY, minZ, cells } = grid;
  checkFits(grid);
  const output = new Uint8Array(headerBytes + cells.length * 3);
  const view = new DataView(output.buffer);
  view.setUint32(0, magic);
  view.setUint32(4, seed, true);
  view.setUint16(8, width, true);
  view.setUint16(10, height, true);
  view.setUint16(12, depth, true);
  view.setInt16(14, minX, true);
  view.setInt16(16, minY, true);
  view.setInt16(18, minZ, true);
  let end = headerBytes;
  for (let first = 0; first < cells.length;) {
    const value = cells[first];
    if (!(value < materialKind.length)) {
      const at = [first % width + minX, Math.floor(first / (width * depth)) + minY, Math.floor(first / width) % depth + minZ];
      throw new Error(`La celda (${at.join(", ")}) tiene el material ${value} y no existe: van de 0 a ${materialKind.length - 1}`);
    }
    let next = first + 1;
    while (next < cells.length && next - first < 0xffff && cells[next] === value) next++;
    view.setUint16(end, next - first, true);
    output[end + 2] = value;
    end += 3;
    first = next;
  }
  return output.slice(0, end);
}

export function decodeGrid(bytes) {
  if (bytes.length < headerBytes || (bytes.length - headerBytes) % 3 !== 0) throw new Error("Grilla AOI1 truncada");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== magic) throw new Error("Firma de grilla inválida");
  const width = view.getUint16(8, true), height = view.getUint16(10, true), depth = view.getUint16(12, true);
  const size = width * height * depth;
  if (size === 0) throw new Error("Dimensiones de grilla inválidas");
  checkGridSize(width, height, depth);
  const cells = new Uint8Array(size);
  let written = 0;
  for (let i = headerBytes; i < bytes.length; i += 3) {
    const length = view.getUint16(i, true), value = bytes[i + 2];
    if (length === 0 || written + length > size || value >= materialKind.length) throw new Error("Tramo RLE inválido");
    cells.fill(value, written, written + length);
    written += length;
  }
  if (written !== size) throw new Error("La grilla RLE está incompleta");
  return {
    seed: view.getUint32(4, true), width, height, depth, cells,
    minX: view.getInt16(14, true), minY: view.getInt16(16, true), minZ: view.getInt16(18, true),
  };
}

export function occupiedCells(grid) {
  const blocks = [];
  for (let y = grid.minY; y < grid.minY + grid.height; y++) {
    for (let z = grid.minZ; z < grid.minZ + grid.depth; z++) {
      for (let x = grid.minX; x < grid.minX + grid.width; x++) {
        const value = cellAt(grid, x, y, z);
        if (value !== material.air) blocks.push({ x, y, z, value });
      }
    }
  }
  return blocks;
}

export function measureGrid(grid, bytes) {
  const columns = new Map();
  const key = (x, z) => `${x},${z}`;
  let minY = Infinity, maxY = -Infinity;
  for (const cell of occupiedCells(grid)) {
    minY = Math.min(minY, cell.y);
    maxY = Math.max(maxY, cell.y);
    if (terrain.has(cell.value)) columns.set(key(cell.x, cell.z), cell);
  }
  const drips = [], spills = [];
  let plant = 0, border = 0, vines = 0;
  const down = (x, y, z, value) => {
    let length = 0;
    while (cellAt(grid, x, y - length, z) === value) length++;
    return length;
  };
  for (const { x, y, z, value } of columns.values()) {
    if ((value === material.grass || value === material.moss) && cellAt(grid, x, y + 1, z) !== material.water) plant++;
    const exposed = neighbors.filter(([dx, dz]) => !columns.has(key(x + dx, z + dz)));
    if (exposed.length) {
      border++;
      if (exposed.some(([dx, dz]) => {
        const length = down(x + dx, y, z + dz, material.vine);
        return length >= 5 && length <= 20;
      })) vines++;
      if (cellAt(grid, x, y + 1, z) === material.water) {
        for (const [dx, dz] of exposed) {
          const length = down(x + dx, y + 1, z + dz, material.water);
          if (length >= 5) spills.push(length);
        }
      }
    }
    // Find the lowest terrain block, then count only roots attached to it.
    let bottom = y;
    while (terrain.has(cellAt(grid, x, bottom - 1, z))) bottom--;
    const length = down(x, bottom - 1, z, material.root);
    if (length >= 10) drips.push(length);
  }
  const above = maxY, below = 1 - minY;
  return {
    seed: grid.seed, grid: [grid.width, grid.height, grid.depth], bytes, above, below,
    ratio: below / above, drips, vegetation: { covered: plant, total: columns.size, pct: plant / columns.size * 100 },
    vines: { covered: vines, total: border, pct: vines / border * 100 }, spills,
  };
}
