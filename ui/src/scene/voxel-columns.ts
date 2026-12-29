import type { BlockData } from "./voxel-mesh";

// ADR 0059: how high an island is over each cell of its floor. The box is the one of its blocks, so there is no widest island.

interface Blocks { blocks: ArrayLike<number> }

/** The highest block top of each column of an island, row by row. */
export interface Columns { minX: number; minZ: number; width: number; depth: number; tops: Float32Array }

/** The box of the cells of a list of blocks (x, y, z and size of each one): the first one of each axis, and how many. */
function boxOf(blocks: ArrayLike<number>): { min: number[]; size: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < blocks.length; i += 4) for (let axis = 0; axis < 3; axis++) {
    const at = Math.round(blocks[i + axis]);
    if (at < min[axis]) min[axis] = at;
    if (at > max[axis]) max[axis] = at;
  }
  return { min, size: min.map((at, axis) => Math.max(0, max[axis] - at + 1)) };
}

const known = new WeakMap<object, Columns>();
export function columnsOf(recipe: Blocks): Columns {
  const found = known.get(recipe);
  if (found) return found;
  const { blocks } = recipe, { min: [minX, , minZ], size: [width, , depth] } = boxOf(blocks);
  const tops = new Float32Array(width * depth).fill(-Infinity), columns = { minX, minZ, width, depth, tops };
  for (let i = 0; i < blocks.length; i += 4) {
    const at = slotOf(columns, Math.round(blocks[i]), Math.round(blocks[i + 2])), top = blocks[i + 1] + blocks[i + 3] / 2;
    if (top > tops[at]) tops[at] = top;
  }
  known.set(recipe, columns);
  return columns;
}

/** The place of a cell in `tops`, or −1 off the island. */
export function slotOf({ minX, minZ, width, depth }: Columns, x: number, z: number): number {
  const column = x - minX, row = z - minZ;
  return column >= 0 && column < width && row >= 0 && row < depth ? row * width + column : -1;
}

/** The highest block of a column of an island (recipe-local), or -Infinity off it. */
export function heightAt(recipe: Blocks, x: number, z: number): number {
  const columns = columnsOf(recipe), at = slotOf(columns, Math.round(x), Math.round(z));
  return at < 0 ? -Infinity : columns.tops[at];
}

/** Tells whether there is a block in a cell. It takes a byte per cell of the island: for one piece of work, not to keep. */
export function filledCells(blocks: BlockData): (x: number, y: number, z: number) => boolean {
  const { min: [minX, minY, minZ], size: [width, height, depth] } = boxOf(blocks), cells = new Uint8Array(width * height * depth);
  const at = (x: number, y: number, z: number) => ((y - minY) * depth + z - minZ) * width + x - minX;
  for (let i = 0; i < blocks.length; i += 4) cells[at(Math.round(blocks[i]), Math.round(blocks[i + 1]), Math.round(blocks[i + 2]))] = 1;
  return (x, y, z) => x >= minX && x < minX + width && y >= minY && y < minY + height && z >= minZ && z < minZ + depth && cells[at(x, y, z)] === 1;
}
