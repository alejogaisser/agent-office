import type { IslandGrid, IslandMetrics } from "./baked/grid.mjs";
import { composedRoles } from "./baked/roles.mjs";
import type { VoxelKind } from "./voxel-materials";
import { meshIsland, type BlockData, type MeshedRecipe } from "./voxel-mesh";
import { recipeIds, type RecipeId } from "./voxel-recipes";
import { FACE_WORDS, type RecipeMesh } from "./voxel-vertex";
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

// Recipes whose baked grid carries the architecture (F7 Main, F8 every role), never merged with the old recipes.
const bakedArchitecture: ReadonlySet<RecipeId> = new Set<RecipeId>(["observatorio", ...composedRoles]);

export function meshRoleIsland(id: RecipeId, grid: IslandGrid, layers: VoxelKind[]): MeshedRecipe {
  if (!bakedArchitecture.has(id)) throw new Error(`Falta la arquitectura horneada de ${id}`);
  const recipe = meshIsland(id, grid, layers);
  recipe.footprint = [grid.width, grid.depth];
  return recipe;
}

/** The role recipes of `ids`, all of them in `recipeIds` order without it, or `{ error }` with the message of whatever threw. */
export function buildRoleBatch(kinds: VoxelKind[], loadGrid: (id: RecipeId) => IslandGrid, ids: readonly RecipeId[] = recipeIds): MeshBatch {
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

/** An array that was sent somewhere else is as long as one of a mesh without faces: only its buffer tells them apart. */
const isHere = ({ buffer }: ArrayBufferView) => (buffer as { detached?: boolean }).detached !== true;
const isMesh = (value: unknown) => isObject(value) && value.vertices instanceof Int16Array && value.vertices.length % FACE_WORDS === 0 && isHere(value.vertices)
  && value.middle instanceof Float32Array && value.middle.length === 3 && value.middle.every(Number.isFinite);
const isLevel = (value: unknown) => isObject(value) && isMesh(value.solid) && isMesh(value.liquid);

/** Any block shows some face up close. The other levels may be empty, and so may the solid or the liquid. */
const hasFaces = ({ solid, liquid }: Record<string, unknown>) => (solid as RecipeMesh).vertices.length + (liquid as RecipeMesh).vertices.length > 0;
const isBlocks = (value: unknown): value is BlockData => (value instanceof Int8Array || value instanceof Int16Array) && value.length > 0 && value.length % 4 === 0;
/** What the camera, the signs and the persons go by. */
const isPlaced = ({ blocks, radius, top, bottom, halfX, halfZ, footprint, terraceStart, terraceEnd }: Record<string, unknown>) =>
  [radius, top, bottom, halfX, halfZ].every(Number.isFinite) && (top as number) > (bottom as number) && Math.min(radius as number, halfX as number, halfZ as number) > 0
  && Array.isArray(footprint) && footprint.length === 2 && footprint.every(Number.isFinite)
  && Number.isInteger(terraceStart) && Number.isInteger(terraceEnd) && 0 <= (terraceStart as number)
  && (terraceStart as number) <= (terraceEnd as number) && (terraceEnd as number) <= (blocks as BlockData).length;

/**
 * Guards the worker's answer: `{ error: string }`, or recipes with `id`, `blocks`, where the island is and the meshes of the three levels,
 * whole faces each. It does not go over the vertices or the blocks: what it cannot tell is in ADR 0059.
 */
export function isMeshBatch(data: unknown): data is MeshBatch {
  if (!isObject(data)) return false;
  if (typeof data.error === "string") return true;
  return Array.isArray(data.recipes) && data.recipes.every((recipe) => isObject(recipe)
    && typeof recipe.id === "string" && isBlocks(recipe.blocks) && isPlaced(recipe) && isLevel(recipe) && hasFaces(recipe)
    && Array.isArray(recipe.detail) && recipe.detail.length === 2 && recipe.detail.every(isLevel));
}
