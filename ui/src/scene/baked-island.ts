import { decodeGrid, materialKind, measureGrid, occupiedCells } from "./baked/grid.mjs";
import { composedRoles } from "./baked/roles.mjs";
import type { VoxelKind } from "./voxel-materials";
import { meshRecipeData } from "./voxel-mesh";
import { makeIsland, recipeFromBlocks, type Block, type RecipeId } from "./voxel-recipes";

// Recipes whose baked grid already carries the architecture (F7 Main, F8 composed roles): not merged with makeIsland.
const bakedArchitecture: ReadonlySet<RecipeId> = new Set<RecipeId>(["observatorio", ...composedRoles]);

// Inline the compressed grids in the worker module for the packaged app's CSP.
const roleAssets = import.meta.glob<string>("./baked/roles/*.rle", { eager: true, query: "?url&inline", import: "default" });

async function readGrid(url: string) {
  const response = await fetch(url, { headers: { Accept: "application/octet-stream" } });
  if (!response.ok) throw new Error(`No se pudo cargar la grilla ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { grid: decodeGrid(bytes), bytes: bytes.length };
}

const blocksOf = (grid: ReturnType<typeof decodeGrid>): Block[] => occupiedCells(grid)
  .map(({ x, y, z, value }) => ({ x, y, z, kind: materialKind[value] as VoxelKind }));

export function loadRoleGrid(id: RecipeId) {
  const asset = roleAssets[`./baked/roles/${id}.rle`];
  const header = asset?.indexOf(";base64,") ?? -1;
  if (!asset?.startsWith("data:") || header < 0) throw new Error(`Falta la receta horneada ${id}`);
  const binary = atob(asset.slice(header + 8));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return decodeGrid(bytes);
}

export function meshRoleIsland(id: RecipeId, grid: ReturnType<typeof loadRoleGrid>, layers: VoxelKind[]) {
  if (bakedArchitecture.has(id)) {
    const recipe = meshRecipeData(recipeFromBlocks(id, blocksOf(grid)), layers);
    recipe.footprint = [grid.width, grid.depth];
    return recipe;
  }
  const original = makeIsland(id);
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const blocks = new Map<string, Block>();
  for (const block of blocksOf(grid)) {
    if (block.y < 1 || Math.abs(block.x) >= original.halfX || Math.abs(block.z) >= original.halfZ) {
      blocks.set(key(block.x, block.y, block.z), block);
    }
  }
  for (const block of original.blocks) {
    if (block.y > 0) blocks.set(key(block.x, block.y, block.z), block);
  }
  const recipe = meshRecipeData(recipeFromBlocks(id, [...blocks.values()]), layers);
  recipe.footprint = [grid.width, grid.depth];
  return recipe;
}

export async function loadBakedIsland(seed: string, layers: VoxelKind[]) {
  const numericSeed = Number(seed);
  if (!/^[1-9]\d*$/.test(seed) || !Number.isInteger(numericSeed) || numericSeed > 0xffffffff) {
    throw new Error("Semilla inválida");
  }
  const { grid, bytes } = await readGrid(`/src/scene/baked/test-${seed}.rle`);
  if (grid.seed !== numericSeed) throw new Error("La grilla corresponde a otra semilla");
  return {
    recipe: meshRecipeData(recipeFromBlocks("observatorio", blocksOf(grid)), layers),
    metrics: measureGrid(grid, bytes),
  };
}
