import type { VoxelKind } from "./voxel-materials";
import { meshRecipe, type MeshedRecipe } from "./voxel-mesh";
import { recipeIds } from "./voxel-recipes";

export interface MeshBatch {
  recipes: MeshedRecipe[];
  durationMs: number;
}

self.onmessage = ({ data: kinds }: MessageEvent<VoxelKind[]>) => {
  const start = performance.now();
  const recipes = recipeIds.map((id) => meshRecipe(id, kinds));
  const buffers = recipes.flatMap(({ blocks, solid, liquid }) => [
    blocks.buffer, ...Object.values(solid).map((attribute) => attribute.buffer as ArrayBuffer),
    ...Object.values(liquid).map((attribute) => attribute.buffer as ArrayBuffer),
  ]);
  const result: MeshBatch = { recipes, durationMs: performance.now() - start };
  self.postMessage(result, { transfer: buffers });
};
