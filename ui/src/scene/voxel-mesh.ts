import { checkGridSize, materialKind, type IslandGrid } from "./baked/grid.mjs";
import type { VoxelKind } from "./voxel-materials";
import { WIND_KINDS } from "./voxel-motion";
import type { Block, RecipeId, recipeFromBlocks } from "./voxel-recipes";
import { CORNERS, FACE_WORDS, FACES, materialWord, putFace, REACH, shadeWord, SIZE_MAX, trianglesOf, VERTEX_WORDS, type RecipeMesh } from "./voxel-vertex";

export type { RecipeMesh } from "./voxel-vertex";

type Bounds = Omit<ReturnType<typeof recipeFromBlocks>, "blocks">;
export interface MeshLevel {
  solid: RecipeMesh;
  liquid: RecipeMesh;
}

/** x, y, z and size of each block: one byte each, and two in an island with a block past −128 or 127. */
export type BlockData = Int8Array<ArrayBuffer> | Int16Array<ArrayBuffer>;

export interface MeshedRecipe extends Bounds, MeshLevel {
  /** All the page keeps of an island. */
  blocks: BlockData;
  terraceStart: number;
  terraceEnd: number;
  detail: [MeshLevel, MeshLevel];
  footprint: [number, number];
}

/** The three levels of an island, near to far: its cubes are 1, 2 and 4 blocks wide. */
export interface GridMesh {
  levels: [near: MeshLevel, mid: MeshLevel, far: MeshLevel];
  /** Triangles of each level. */
  tris: [near: number, mid: number, far: number];
  /** What the vertices of the three take. The index is the same for every island (`quadIndex`). */
  bytes: number;
}

const isMist = (kind: VoxelKind) => kind === "mistWater" || kind === "mistBlend" || kind === "mistTail";
const windy: ReadonlySet<VoxelKind> = new Set<VoxelKind>(WIND_KINDS);
const isLiquid = (kind: VoxelKind) => kind === "water" || kind === "foam" || isMist(kind);

/**
 * ADR 0057: towards the sun, in cells. The scene never moves it (index.ts places the light here), so the shadow it casts
 * inside each island is worked out once, with the mesh.
 */
export const SUN = { x: -55, y: Math.hypot(55, 73), z: 73 } as const;
const facesSun = FACES.map(([x, y, z]) => x * SUN.x + y * SUN.y + z * SUN.z > 0);

/**
 * The cells a ray to the sun goes through, in order, from the middle of a face that looks along an axis (0 x, 1 y, 2 z) and sees
 * it, until it is `height` cells up: the same steps from every cell. From the face and not from the middle of its cell, or a
 * step one block high gives no shade.
 */
function sunPath(face: number, height: number): Int32Array {
  const { x, y, z } = SUN;
  const axes = [Math.abs(1 / x), Math.abs(1 / y), Math.abs(1 / z)], next = axes.map((step, axis) => step * (axis === face ? 0.95 : 0.5));
  const at = [0, 0, 0], signs = [Math.sign(x), Math.sign(y), Math.sign(z)], path: number[] = [];
  while (at[1] < height) {
    const axis = next[1] <= next[0] && next[1] <= next[2] ? 1 : next[0] <= next[2] ? 0 : 2;
    at[axis] += signs[axis];
    next[axis] += axes[axis];
    path.push(at[0], at[1], at[2]);
  }
  return Int32Array.from(path);
}

/** What the mesher asks of a material, by the value of its cell: 1 + its layer, and 0 is air. */
interface Materials {
  valueOf: Map<VoxelKind, number>;
  liquid: Uint8Array;
  /** Stops the light: liquids do not. */
  opaque: Uint8Array;
  /** `hides[value * 256 + beside]`: a block does not show the face it has against that other one. */
  hides: Uint8Array;
}

function materialsOf(kinds: VoxelKind[]): Materials {
  if (kinds.length > 255) throw new Error(`Hay ${kinds.length} materiales y entran 255`);
  const liquid = new Uint8Array(256), opaque = new Uint8Array(256), hides = new Uint8Array(256 * 256);
  kinds.forEach((kind, layer) => {
    const flowing = isLiquid(kind);
    liquid[layer + 1] = Number(flowing);
    opaque[layer + 1] = Number(!flowing);
    // Water does not cast shadows. Keep adjacent solid faces for the depth pass.
    // Leaves sway away from what they touch: the block behind keeps its face, or the sky would show through the crack.
    kinds.forEach((beside, other) => {
      hides[(layer + 1) * 256 + other + 1] = Number(!isMist(beside) && (flowing || !isLiquid(beside)) && !(windy.has(beside) && !windy.has(kind)));
    });
  });
  return { valueOf: new Map(kinds.map((kind, layer) => [kind, layer + 1])), liquid, opaque, hides };
}

/** The first and the last cell with a block along each axis, and how many blocks there are. */
interface Extent { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; count: number }

function extentOf({ cells, width, height, depth, minX, minY, minZ }: IslandGrid): Extent {
  const out: Extent = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity, count: 0 };
  for (let y = 0, i = 0; y < height; y++) for (let z = 0; z < depth; z++) {
    let first = -1, last = -1;
    for (let x = 0; x < width; x++, i++) {
      if (cells[i] === 0) continue;
      if (first < 0) first = x;
      last = x;
      out.count++;
    }
    if (first < 0) continue;
    out.minX = Math.min(out.minX, minX + first);
    out.maxX = Math.max(out.maxX, minX + last);
    out.minY = Math.min(out.minY, minY + y);
    out.maxY = minY + y;
    out.minZ = Math.min(out.minZ, minZ + z);
    out.maxZ = Math.max(out.maxZ, minZ + z);
  }
  if (!out.count) throw new Error("La grilla no tiene bloques");
  if (Math.min(out.minX, out.minY, out.minZ) < -REACH || Math.max(out.maxX, out.maxY, out.maxZ) > REACH) {
    throw new Error(`La grilla va de (${out.minX}, ${out.minY}, ${out.minZ}) a (${out.maxX}, ${out.maxY}, ${out.maxZ}) y no entra en los datos de la isla: llegan de −${REACH} a ${REACH}`);
  }
  return out;
}

/** The blocks of a level, as the values of their materials, with a border of air: whoever looks beside a block needs no check. */
interface Box {
  cells: Uint8Array;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  /** Where the first cell is, the one of the border, in cubes of the level. */
  minX: number;
  minY: number;
  minZ: number;
  /** `shadeWord` of the blocks that have a shade of their own. */
  shades?: Map<number, number>;
}

function emptyBox({ minX, maxX, minY, maxY, minZ, maxZ }: Omit<Extent, "count">): Box {
  const sizeX = maxX - minX + 3, sizeY = maxY - minY + 3, sizeZ = maxZ - minZ + 3;
  return { cells: new Uint8Array(sizeX * sizeY * sizeZ), sizeX, sizeY, sizeZ, minX: minX - 1, minY: minY - 1, minZ: minZ - 1 };
}

function boxOfGrid(grid: IslandGrid, extent: Extent, { valueOf }: Materials): Box {
  const values = Uint8Array.from(materialKind, (kind) => {
    const value = kind === null ? 0 : valueOf.get(kind as VoxelKind);
    if (value === undefined) throw new Error(`Falta el material ${kind}`);
    return value;
  });
  const box = emptyBox(extent), width = box.sizeX - 2;
  for (let y = 1; y < box.sizeY - 1; y++) for (let z = 1; z < box.sizeZ - 1; z++) {
    let to = (y * box.sizeZ + z) * box.sizeX + 1;
    let from = ((box.minY + y - grid.minY) * grid.depth + box.minZ + z - grid.minZ) * grid.width + extent.minX - grid.minX;
    for (const end = to + width; to < end; to++, from++) box.cells[to] = values[grid.cells[from]];
  }
  return box;
}

/** The same from a list of blocks: the last one of a cell stays. */
function boxOfBlocks(blocks: Block[], { valueOf }: Materials): Box {
  const extent = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const { x, y, z } of blocks) {
    extent.minX = Math.min(extent.minX, x);
    extent.maxX = Math.max(extent.maxX, x);
    extent.minY = Math.min(extent.minY, y);
    extent.maxY = Math.max(extent.maxY, y);
    extent.minZ = Math.min(extent.minZ, z);
    extent.maxZ = Math.max(extent.maxZ, z);
  }
  checkGridSize(extent.maxX - extent.minX + 1, extent.maxY - extent.minY + 1, extent.maxZ - extent.minZ + 1);
  const box = emptyBox(extent), shades = new Map<number, number>();
  for (const { x, y, z, kind, shade } of blocks) {
    const at = ((y - box.minY) * box.sizeZ + z - box.minZ) * box.sizeX + x - box.minX, value = valueOf.get(kind);
    if (value === undefined) throw new Error(`Falta el material ${kind}`);
    box.cells[at] = value;
    if (shade === undefined) shades.delete(at);
    else shades.set(at, shadeWord(shade));
  }
  if (shades.size) box.shades = shades;
  return box;
}

function meshOf(vertices: Int16Array<ArrayBuffer>): RecipeMesh {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < vertices.length; at += VERTEX_WORDS) {
    for (let axis = 0; axis < 3; axis++) {
      const value = vertices[at + axis];
      if (value < low[axis]) low[axis] = value;
      if (value > high[axis]) high[axis] = value;
    }
  }
  return { vertices, middle: Float32Array.from(low, (value, axis) => (vertices.length ? (value + high[axis]) / 4 : 0)) };
}

/** The faces of a level that show, with their light, in the order of the cells. */
function meshBox(box: Box, { liquid, opaque, hides }: Materials, step: number): MeshLevel {
  const { cells, sizeX, sizeY, sizeZ, shades } = box, strideZ = sizeX, strideY = sizeX * sizeZ;
  const beside = FACES.map(([x, y, z]) => x + z * strideZ + y * strideY);
  // Which faces of each cell show, a bit each, and how many there are in all: solid and liquid.
  const shown = new Uint8Array(cells.length), counts = [0, 0];
  for (let i = strideY; i < cells.length - strideY; i++) {
    const value = cells[i];
    if (value === 0) continue;
    let faces = 0, count = 0;
    for (let face = 0; face < 6; face++) {
      if (hides[value * 256 + cells[i + beside[face]]]) continue;
      faces |= 1 << face;
      count++;
    }
    shown[i] = faces;
    counts[liquid[value]] += count;
  }

  // The two cells beside each corner of a face, from the cell in front of it.
  const sideA = new Int32Array(24), sideB = new Int32Array(24);
  for (let i = 0; i < 24; i++) {
    const [nx, , nz] = FACES[i >> 2], x = CORNERS[i * 3], y = CORNERS[i * 3 + 1], z = CORNERS[i * 3 + 2];
    sideA[i] = nx ? y * strideY : x;
    sideB[i] = nz ? y * strideY : z * strideZ;
  }

  /** Whether the sun reaches the middle of the face that looks along an axis from the back of a cell. */
  const suns = [0, 1, 2].map((axis) => {
    const path = sunPath(axis, sizeY), length = path.length / 3;
    const offsets = Int32Array.from({ length }, (_, i) => path[i * 3] + path[i * 3 + 2] * strideZ + path[i * 3 + 1] * strideY);
    // From each row of cells, the step in which the ray leaves the box: past it there is nothing.
    const leaves = (size: number, along: number) => Int32Array.from({ length: size }, (_, from) => {
      let i = 0;
      while (i < length && from + path[i * 3 + along] >= 0 && from + path[i * 3 + along] < size) i++;
      return i;
    });
    const leavesX = leaves(sizeX, 0), leavesY = leaves(sizeY, 1), leavesZ = leaves(sizeZ, 2);
    const known = new Uint8Array(cells.length); // 0 not looked at yet, 1 it does, 2 it does not
    return (cell: number): number => {
      if (known[cell] === 0) {
        const row = Math.floor(cell / sizeX), end = Math.min(leavesX[cell - row * sizeX], leavesY[Math.floor(cell / strideY)], leavesZ[row % sizeZ]);
        let i = 0;
        while (i < end && opaque[cells[cell + offsets[i]]] === 0) i++;
        known[cell] = i < end ? 2 : 1;
      }
      return known[cell] - 1;
    };
  });

  const out = counts.map((count) => new Int16Array(count * FACE_WORDS)), at = [0, 0], light = [0, 0, 0, 0];
  // The middle of the first cube, in half blocks.
  const middle = (min: number) => 2 * min * step + step - 1;
  const startX = middle(box.minX), startY = middle(box.minY), startZ = middle(box.minZ);
  for (let y = 1, i = strideY; y < sizeY - 1; y++) for (let z = 0; z < sizeZ; z++) for (let x = 0; x < sizeX; x++, i++) {
    const faces = shown[i];
    if (faces === 0) continue;
    const value = cells[i], flowing = liquid[value], material = materialWord(value - 1, step), shade = shades?.get(i) ?? 0;
    for (let face = 0; face < 6; face++) {
      if (!(faces & 1 << face)) continue;
      const front = i + beside[face], sun = facesSun[face] ? suns[face >> 1] : null;
      for (let corner = 0; corner < 4; corner++) {
        const cellA = front + sideA[face * 4 + corner], cellB = front + sideB[face * 4 + corner], cellC = cellA + cellB - front;
        const a = opaque[cells[cellA]], b = opaque[cells[cellB]], c = opaque[cells[cellC]];
        light[corner] = flowing ? 3 : a & b ? 0 : 3 - a - b - c;
        if (!sun) continue;
        // The free cells around the vertex: their mean gives the shadow an edge one block wide instead of a saw.
        let open = 1, dark = sun(front);
        if (!a) { open++; dark += sun(cellA); }
        if (!b) { open++; dark += sun(cellB); }
        if (!c && !(a & b)) { open++; dark += sun(cellC); }
        light[corner] += 4 * Math.round(dark / open * 4);
      }
      putFace(out[flowing], at[flowing], startX + 2 * step * x, startY + 2 * step * y, startZ + 2 * step * z, step, face, material, shade, light);
      at[flowing] += FACE_WORDS;
    }
  }
  return { solid: meshOf(out[0]), liquid: meshOf(out[1]) };
}

/** The level in cubes of `step` blocks: each one of what there is most in it (the first layer if there is a tie), if there is enough. */
function coarsen(box: Box, step: number): Box {
  const { cells, sizeX, sizeY, sizeZ, minX, minY, minZ } = box, strideY = sizeX * sizeZ;
  const cube = (at: number) => Math.floor(at / step);
  const out = emptyBox({ minX: cube(minX + 1), maxX: cube(minX + sizeX - 2), minY: cube(minY + 1), maxY: cube(minY + sizeY - 2),
    minZ: cube(minZ + 1), maxZ: cube(minZ + sizeZ - 2) });
  const enough = step === 2 ? 2 : 5, counts = new Uint8Array(256), values: number[] = [];
  /** The cells of the box each cube takes along an axis, from the first one up to and without the second. */
  const spans = (cubes: number, first: number, size: number) => Array.from({ length: cubes }, (_, index) =>
    [Math.max(1, first + index * step), Math.min(size - 1, first + (index + 1) * step)]);
  const spansX = spans(out.sizeX, out.minX * step - minX, sizeX), spansY = spans(out.sizeY, out.minY * step - minY, sizeY), spansZ = spans(out.sizeZ, out.minZ * step - minZ, sizeZ);
  for (let oy = 1; oy < out.sizeY - 1; oy++) for (let oz = 1; oz < out.sizeZ - 1; oz++) for (let ox = 1; ox < out.sizeX - 1; ox++) {
    const [x0, x1] = spansX[ox], [y0, y1] = spansY[oy], [z0, z1] = spansZ[oz];
    let count = 0, thin = false;
    for (let y = y0; y < y1; y++) for (let z = z0; z < z1; z++) for (let x = x0, i = y * strideY + z * sizeX + x0; x < x1; x++, i++) {
      const value = cells[i];
      if (value === 0) continue;
      count++;
      if (counts[value]++ === 0) values.push(value);
      thin ||= y + minY >= 1 && (step === 2 || (x + 1 < x1 && cells[i + 1] !== 0) || (z + 1 < z1 && cells[i + sizeX] !== 0)
        || cells[i + strideY] !== 0 || (y + minY > 1 && cells[i - strideY] !== 0));
    }
    // fixes-b (decision 4): a cube with few blocks stays if it has a thin piece above the terrace: one block in the cubes of 2, and in
    // the ones of 4 two in a row, in x or z inside the cube, or in y also with the cube above or below. Spires, masts and
    // blades survive, tip and all (radar lost 4/665 otherwise); the belly (y < 1) does not change.
    if (count >= enough || thin) {
      let winner = values[0];
      for (const value of values) if (counts[value] > counts[winner] || (counts[value] === counts[winner] && value < winner)) winner = value;
      out.cells[(oy * out.sizeZ + oz) * out.sizeX + ox] = winner;
    }
    for (const value of values) counts[value] = 0;
    values.length = 0;
  }
  return out;
}

const coarseLevels = (box: Box, materials: Materials): [MeshLevel, MeshLevel] =>
  [meshBox(coarsen(box, 2), materials, 2), meshBox(coarsen(box, 4), materials, 4)];

/** The mesh of a baked grid, straight from its cells and of any width (ADR 0059). `kinds`: the layer of each material. */
export function meshGrid(grid: IslandGrid, kinds: VoxelKind[], extent = extentOf(grid)): GridMesh {
  const materials = materialsOf(kinds), box = boxOfGrid(grid, extent, materials);
  const levels: GridMesh["levels"] = [meshBox(box, materials, 1), ...coarseLevels(box, materials)];
  return {
    levels, tris: levels.map(({ solid, liquid }) => trianglesOf(solid) + trianglesOf(liquid)) as GridMesh["tris"],
    bytes: levels.reduce((sum, { solid, liquid }) => sum + solid.vertices.byteLength + liquid.vertices.byteLength, 0),
  };
}

const newBlocks = (count: number, low: number, high: number): BlockData => (low >= -128 && high <= 127 ? new Int8Array(count * 4) : new Int16Array(count * 4));

/** A baked island: its mesh, and what the page keeps of it. */
export function meshIsland(id: RecipeId, grid: IslandGrid, kinds: VoxelKind[]): MeshedRecipe {
  const extent = extentOf(grid), { minX, maxX, minY, maxY, minZ, maxZ, count } = extent;
  const { levels: [near, mid, far] } = meshGrid(grid, kinds, extent);
  const blocks = newBlocks(count, Math.min(minX, minY, minZ), Math.max(maxX, maxY, maxZ));
  let at = 0, terraceStart = 0, terraceEnd = 0;
  for (let y = 0, i = 0; y < grid.height; y++) {
    const start = at;
    for (let z = 0; z < grid.depth; z++) for (let x = 0; x < grid.width; x++, i++) {
      if (grid.cells[i] === 0) continue;
      blocks[at] = grid.minX + x;
      blocks[at + 1] = grid.minY + y;
      blocks[at + 2] = grid.minZ + z;
      blocks[at + 3] = 1;
      at += 4;
    }
    if (grid.minY + y === 0 && at > start) [terraceStart, terraceEnd] = [start, at];
  }
  const halfX = Math.max(-minX, maxX) + 0.5, halfZ = Math.max(-minZ, maxZ) + 0.5;
  return { id, blocks, radius: Math.max(halfX, halfZ), bottom: minY - 0.5, top: maxY + 0.5, halfX, halfZ,
    ...near, detail: [mid, far], terraceStart, terraceEnd, footprint: [2 * halfX, 2 * halfZ] };
}

/** The blocks of a list, 4 numbers each. One that does not fit stops the mesh instead of ending up somewhere else. */
export function packBlocks(blocks: Block[]): BlockData {
  let low = 0, high = 0;
  for (const { x, y, z, size = 1, kind } of blocks) {
    const least = Math.min(x, y, z), most = Math.max(x, y, z);
    if (!(least >= -REACH && most <= REACH && size >= 1 && size <= SIZE_MAX && [x, y, z, size].every(Number.isInteger))) {
      throw new Error(`El bloque (${x}, ${y}, ${z}) de ${kind}, de tamaño ${size}, no entra en los datos de la isla: son números enteros, de −${REACH} a ${REACH} y el tamaño de 1 a ${SIZE_MAX}`);
    }
    if (least < low) low = least;
    if (most > high) high = most;
  }
  const packed = newBlocks(blocks.length, low, high);
  blocks.forEach(({ x, y, z, size = 1 }, index) => packed.set([x, y, z, size], index * 4));
  return packed;
}

/** The mesh up close of a list of blocks. The ones with a size of their own show all their faces, and nobody shades them. */
export function meshBlocks(blocks: Block[], kinds: VoxelKind[]): MeshLevel {
  packBlocks(blocks); // or it says which one does not fit
  const materials = materialsOf(kinds), whole = blocks.filter(({ size }) => size === undefined), sized = blocks.filter(({ size }) => size !== undefined);
  const none = () => meshOf(new Int16Array(0));
  const level = whole.length ? meshBox(boxOfBlocks(whole, materials), materials, 1) : { solid: none(), liquid: none() };
  if (!sized.length) return level;
  const withSized = ({ vertices }: RecipeMesh, flowing: number): RecipeMesh => {
    const own = sized.filter(({ kind }) => materials.liquid[materials.valueOf.get(kind)!] === flowing);
    const out = new Int16Array(vertices.length + own.length * 6 * FACE_WORDS);
    out.set(vertices);
    own.forEach(({ x, y, z, kind, size, shade }, index) => {
      for (let face = 0; face < 6; face++) {
        putFace(out, vertices.length + (index * 6 + face) * FACE_WORDS, 2 * x, 2 * y, 2 * z, size!, face,
          materialWord(materials.valueOf.get(kind)! - 1, size!), shadeWord(shade), [3, 3, 3, 3]);
      }
    });
    return meshOf(out);
  };
  return { solid: withSized(level.solid, 0), liquid: withSized(level.liquid, 1) };
}

/** An island from a list of blocks (the kit catalog and the tests): the baked ones go by `meshIsland`. */
export function meshRecipeData({ blocks, ...bounds }: ReturnType<typeof recipeFromBlocks>, kinds: VoxelKind[]): MeshedRecipe {
  const packed = packBlocks(blocks), materials = materialsOf(kinds);
  let terraceStart = -1, terraceEnd = 0;
  blocks.forEach(({ y }, index) => {
    if (y !== 0) return;
    if (terraceStart < 0) terraceStart = index * 4;
    terraceEnd = (index + 1) * 4;
  });
  return {
    ...bounds, ...meshBlocks(blocks, kinds), blocks: packed, detail: coarseLevels(boxOfBlocks(blocks, materials), materials),
    terraceStart: Math.max(0, terraceStart), terraceEnd, footprint: [2 * bounds.halfX, 2 * bounds.halfZ],
  };
}
