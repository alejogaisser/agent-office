import { decodeGrid, material, measureGrid, occupiedCells } from "./baked/grid.mjs";
import type { VoxelKind } from "./voxel-materials";
import { meshRecipeData } from "./voxel-mesh";
import { recipeFromBlocks } from "./voxel-recipes";

const kinds: Record<Exclude<(typeof material)[keyof typeof material], 0>, VoxelKind> = {
  [material.slate]: "slate",
  [material.shale]: "shale",
  [material.earth]: "earth",
  [material.grass]: "grass",
  [material.moss]: "moss",
  [material.limestone]: "limestone",
  [material.root]: "earth",
  [material.vine]: "leaves",
  [material.trunk]: "oak",
  [material.leaves]: "leaves",
  [material.water]: "water",
};

export async function loadBakedIsland(seed: string, layers: VoxelKind[]) {
  const numericSeed = Number(seed);
  if (!/^[1-9]\d*$/.test(seed) || !Number.isInteger(numericSeed) || numericSeed > 0xffffffff) {
    throw new Error("Semilla inválida");
  }
  const response = await fetch(`/src/scene/baked/test-${seed}.rle`, {
    headers: { Accept: "application/octet-stream" },
  });
  if (!response.ok) throw new Error(`Falta la grilla de prueba para la semilla ${seed}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const grid = decodeGrid(bytes);
  if (grid.seed !== numericSeed) throw new Error("La grilla corresponde a otra semilla");
  const blocks = occupiedCells(grid).map(({ x, y, z, value }) => ({
    x, y, z, kind: kinds[value as keyof typeof kinds],
  }));
  return {
    recipe: meshRecipeData(recipeFromBlocks("observatorio", blocks), layers),
    metrics: measureGrid(grid, bytes.length),
  };
}
