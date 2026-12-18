import { decodeGrid, measureGrid } from "./baked/grid.mjs";
import type { VoxelKind } from "./voxel-materials";
import { meshRecipeData } from "./voxel-mesh";
import { blocksOf } from "./voxel-mesh-batch";
import { recipeFromBlocks, type RecipeId } from "./voxel-recipes";

export { meshRoleIsland } from "./voxel-mesh-batch";

// Inline the compressed grids in the worker module for the packaged app's CSP.
const roleAssets = import.meta.glob<string>("./baked/roles/*.rle", { eager: true, query: "?url&inline", import: "default" });

async function readGrid(url: string) {
  const response = await fetch(url, { headers: { Accept: "application/octet-stream" } });
  if (!response.ok) throw new Error(`No se pudo cargar la grilla ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { grid: decodeGrid(bytes), bytes: bytes.length };
}

export function loadRoleGrid(id: RecipeId) {
  const asset = roleAssets[`./baked/roles/${id}.rle`];
  const header = asset?.indexOf(";base64,") ?? -1;
  if (!asset?.startsWith("data:") || header < 0) throw new Error(`Falta la receta horneada ${id}`);
  const binary = atob(asset.slice(header + 8));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return decodeGrid(bytes);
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
