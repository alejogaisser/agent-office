import type { VoxelKind } from "./voxel-materials";
import type { MeshedRecipe } from "./voxel-mesh";
import { recipeIds } from "./voxel-recipes";
import type { IslandMetrics } from "./baked/grid.mjs";
import { loadRoleGrid, meshRoleIsland } from "./baked-island";
import type { KitCatalogMetrics } from "../dev/kit-catalog";

export interface MeshRequest {
  kinds: VoxelKind[];
  previewSeed?: string;
  previewKit?: boolean;
}

export type MeshBatch = { error: string } | {
  recipes: MeshedRecipe[];
  durationMs: number;
  elapsedMs: number;
  previewMetrics?: IslandMetrics;
  kitMetrics?: KitCatalogMetrics;
};

self.onmessage = async ({ data: { kinds, previewSeed, previewKit } }: MessageEvent<MeshRequest>) => {
  const start = performance.now();
  try {
    let recipes: MeshedRecipe[];
    let previewMetrics: IslandMetrics | undefined;
    let kitMetrics: KitCatalogMetrics | undefined;
    if (import.meta.env.DEV && previewKit) {
      const { meshKitCatalog } = await import("../dev/kit-catalog");
      const catalog = meshKitCatalog(kinds);
      recipes = [catalog.recipe];
      kitMetrics = catalog.metrics;
    } else if (import.meta.env.DEV && previewSeed !== undefined) {
      const { loadBakedIsland } = await import("./baked-island");
      const preview = await loadBakedIsland(previewSeed, kinds);
      recipes = [preview.recipe];
      previewMetrics = preview.metrics;
    } else {
      recipes = recipeIds.map((id) => meshRoleIsland(id, loadRoleGrid(id), kinds));
    }
    const buffers = recipes.flatMap(({ blocks, solid, liquid, detail }) => [
      blocks.buffer, ...[{ solid, liquid }, ...detail].flatMap((level) =>
        [level.solid, level.liquid].flatMap((part) => Object.values(part).map((attribute) => attribute.buffer))),
    ]);
    const end = performance.now();
    const result: MeshBatch = { recipes, durationMs: end - start, elapsedMs: end - start, previewMetrics, kitMetrics };
    self.postMessage(result, { transfer: buffers });
  } catch (error) {
    const result: MeshBatch = { error: error instanceof Error ? error.message : String(error) };
    self.postMessage(result);
  }
};
