import type { MeshedRecipe } from "./voxel-mesh";
import type { IslandMetrics } from "./baked/grid.mjs";
import { loadRoleGrid } from "./baked-island";
import { buildRoleBatch, meshRoleIsland, meshTransferables, type MeshBatch, type MeshRequest } from "./voxel-mesh-batch";
import type { KitCatalogMetrics } from "../dev/kit-catalog";

export type { MeshBatch, MeshRequest } from "./voxel-mesh-batch";

self.onmessage = async ({ data }: MessageEvent<MeshRequest>) => {
  const { kinds, previewSeed, previewKit, previewRole } = data;
  const start = performance.now();
  try {
    // DEV only (the property is read inside the DEV guard so production keeps no trace of it).
    if (import.meta.env.DEV && data.qaFail === "error") throw new Error("Falla de prueba del worker (qa-worker)");
    if (import.meta.env.DEV && data.qaFail === "hang") return;
    if (import.meta.env.DEV && data.qaFail === "garbage") {
      self.postMessage({ nope: 1 });
      return;
    }
    let recipes: MeshedRecipe[];
    let previewMetrics: IslandMetrics | undefined;
    let kitMetrics: KitCatalogMetrics | undefined;
    if (import.meta.env.DEV && previewKit) {
      const { meshKitCatalog } = await import("../dev/kit-catalog");
      const catalog = meshKitCatalog(kinds);
      recipes = [catalog.recipe];
      kitMetrics = catalog.metrics;
    } else if (import.meta.env.DEV && previewRole !== undefined) {
      // Isolated role view: only that recipe, in Main's slot (as the test island).
      recipes = [{ ...meshRoleIsland(previewRole, loadRoleGrid(previewRole), kinds), id: "observatorio" }];
    } else if (import.meta.env.DEV && previewSeed !== undefined) {
      const { loadBakedIsland } = await import("./baked-island");
      const preview = await loadBakedIsland(previewSeed, kinds);
      recipes = [preview.recipe];
      previewMetrics = preview.metrics;
    } else {
      const batch = buildRoleBatch(kinds, loadRoleGrid, data.only);
      self.postMessage(batch, { transfer: meshTransferables(batch) });
      return;
    }
    const end = performance.now();
    const result: MeshBatch = { recipes, durationMs: end - start, elapsedMs: end - start, previewMetrics, kitMetrics };
    self.postMessage(result, { transfer: meshTransferables(result) });
  } catch (error) {
    const result: MeshBatch = { error: error instanceof Error ? error.message : String(error) };
    self.postMessage(result);
  }
};
