import { materialKind, occupiedCells, type decodeGrid, type IslandMetrics } from "./baked/grid.mjs";
import { composedRoles } from "./baked/roles.mjs";
import type { VoxelKind } from "./voxel-materials";
import { meshRecipeData, type MeshedRecipe } from "./voxel-mesh";
import { recipeFromBlocks, recipeIds, type Block, type RecipeId } from "./voxel-recipes";
import type { KitCatalogMetrics } from "../dev/kit-catalog";

// Fixes-a: the role batch without `import.meta.glob`, shared by the worker, the main-thread fallback and test-scene.mjs.

export interface MeshRequest {
  kinds: VoxelKind[];
  previewSeed?: string;
  previewKit?: boolean;
  previewRole?: RecipeId;
  /** Only these designs (ADR 0061: the ones somebody needs again); all of them without it. */
  only?: RecipeId[];
  /** DEV: `"error"` throws inside the worker, `"garbage"` answers `{ nope: 1 }` and `"hang"` never does (fixes.worker-*). */
  qaFail?: "error" | "garbage" | "hang";
}

export type MeshBatch = { error: string } | {
  recipes: MeshedRecipe[];
  durationMs: number;
  elapsedMs: number;
  previewMetrics?: IslandMetrics;
  kitMetrics?: KitCatalogMetrics;
};

type Grid = ReturnType<typeof decodeGrid>;

// Recipes whose baked grid carries the architecture (F7 Main, F8 every role), never merged with the old recipes.
const bakedArchitecture: ReadonlySet<RecipeId> = new Set<RecipeId>(["observatorio", ...composedRoles]);

export const blocksOf = (grid: Grid): Block[] => occupiedCells(grid)
  .map(({ x, y, z, value }) => ({ x, y, z, kind: materialKind[value] as VoxelKind }));

export function meshRoleIsland(id: RecipeId, grid: Grid, layers: VoxelKind[]): MeshedRecipe {
  if (!bakedArchitecture.has(id)) throw new Error(`Falta la arquitectura horneada de ${id}`);
  const recipe = meshRecipeData(recipeFromBlocks(id, blocksOf(grid)), layers);
  recipe.footprint = [grid.width, grid.depth];
  return recipe;
}

/** The role recipes of `ids`, all of them in `recipeIds` order without it, or `{ error }` with the message of whatever threw. */
export function buildRoleBatch(kinds: VoxelKind[], loadGrid: (id: RecipeId) => Grid, ids: readonly RecipeId[] = recipeIds): MeshBatch {
  const start = performance.now();
  try {
    const recipes = ids.map((id) => meshRoleIsland(id, loadGrid(id), kinds));
    const end = performance.now();
    return { recipes, durationMs: end - start, elapsedMs: end - start };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** The batch's buffers, each once, for `postMessage(batch, { transfer })`. */
export function meshTransferables(batch: MeshBatch): ArrayBuffer[] {
  if ("error" in batch) return [];
  const buffers = new Set<ArrayBuffer>();
  for (const { blocks, solid, liquid, detail } of batch.recipes) {
    buffers.add(blocks.buffer);
    for (const level of [{ solid, liquid }, ...detail]) {
      for (const part of [level.solid, level.liquid]) {
        for (const attribute of Object.values(part)) buffers.add(attribute.buffer);
      }
    }
  }
  return [...buffers];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Guards the worker's answer: `{ error: string }` or recipes with `id`, `solid`, `liquid` and two `detail` levels. */
export function isMeshBatch(data: unknown): data is MeshBatch {
  if (!isObject(data)) return false;
  if (typeof data.error === "string") return true;
  return Array.isArray(data.recipes) && data.recipes.every((recipe) => isObject(recipe)
    && typeof recipe.id === "string" && isObject(recipe.solid) && isObject(recipe.liquid)
    && Array.isArray(recipe.detail) && recipe.detail.length === 2);
}
