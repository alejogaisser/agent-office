import type { VoxelKind } from "./voxel-materials";
import { meshRecipe, type MeshedRecipe } from "./voxel-mesh";
import { recipeIds } from "./voxel-recipes";
import type { IslandMetrics } from "./baked/grid.mjs";

export interface MeshRequest {
  kinds: VoxelKind[];
  previewSeed?: string;
}

export type MeshBatch = { error: string } | {
  recipes: MeshedRecipe[];
  durationMs: number;
  previewMetrics?: IslandMetrics;
};

self.onmessage = async ({ data: { kinds, previewSeed } }: MessageEvent<MeshRequest>) => {
  const start = performance.now();
  try {
    let recipes: MeshedRecipe[];
    let previewMetrics: IslandMetrics | undefined;
    if (import.meta.env.DEV && previewSeed !== undefined) {
      const { loadBakedIsland } = await import("./baked-island");
      const preview = await loadBakedIsland(previewSeed, kinds);
      recipes = [preview.recipe];
      previewMetrics = preview.metrics;
    } else {
      recipes = recipeIds.map((id) => meshRecipe(id, kinds));
    }
    const buffers = recipes.flatMap(({ blocks, solid, liquid }) => [
      blocks.buffer, ...Object.values(solid).map((attribute) => attribute.buffer),
      ...Object.values(liquid).map((attribute) => attribute.buffer),
    ]);
    const result: MeshBatch = { recipes, durationMs: performance.now() - start, previewMetrics };
    self.postMessage(result, { transfer: buffers });
  } catch (error) {
    const result: MeshBatch = { error: error instanceof Error ? error.message : String(error) };
    self.postMessage(result);
  }
};
