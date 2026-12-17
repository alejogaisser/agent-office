import { BoxGeometry } from "three";
import type { VoxelKind } from "./voxel-materials";
import { makeIsland, type RecipeId } from "./voxel-recipes";

export interface RecipeMesh {
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  uvs: Float32Array<ArrayBuffer>;
  surfaces: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
}

type Bounds = Omit<ReturnType<typeof makeIsland>, "blocks">;
export interface MeshedRecipe extends Bounds {
  blocks: Float64Array<ArrayBuffer>;
  terraceStart: number;
  terraceEnd: number;
  solid: RecipeMesh;
  liquid: RecipeMesh;
}

const cube = new BoxGeometry(1, 1, 1);
const positions = cube.getAttribute("position");
const normals = cube.getAttribute("normal");
const uvs = cube.getAttribute("uv");
const isMist = (kind: VoxelKind) => kind === "mistWater" || kind === "mistBlend" || kind === "mistTail";
const isLiquid = (kind: VoxelKind) => kind === "water" || kind === "foam" || isMist(kind);

function meshBuffer() {
  return { positions: [] as number[], normals: [] as number[], uvs: [] as number[],
    surfaces: [] as number[], indices: [] as number[] };
}

function packMesh(mesh: ReturnType<typeof meshBuffer>): RecipeMesh {
  return {
    positions: new Float32Array(mesh.positions), normals: new Float32Array(mesh.normals),
    uvs: new Float32Array(mesh.uvs), surfaces: new Float32Array(mesh.surfaces),
    indices: new Uint32Array(mesh.indices),
  };
}

export function meshRecipe(id: RecipeId, kinds: VoxelKind[]): MeshedRecipe {
  const { blocks, ...bounds } = makeIsland(id);
  const layers = new Map(kinds.map((kind, layer) => [kind, layer]));
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const full = new Map(blocks.filter(({ size }) => size === undefined).map(
    ({ x, y, z, kind }) => [key(x, y, z), kind],
  ));
  const solid = meshBuffer(), liquid = meshBuffer();
  const packed = new Float64Array(blocks.length * 4);
  let terraceStart = -1, terraceEnd = -1;
  blocks.forEach(({ x, y, z, size, kind, shade }, index) => {
    const scale = size ?? 1;
    if (y === 0) {
      if (terraceStart < 0) terraceStart = index * 4;
      terraceEnd = (index + 1) * 4;
    }
    packed.set([x, y, z, scale], index * 4);
    const flowing = isLiquid(kind);
    const mesh = flowing ? liquid : solid;
    for (let face = 0; face < 24; face += 4) {
      const nx = normals.getX(face), ny = normals.getY(face), nz = normals.getZ(face);
      const neighbor = size === undefined ? full.get(key(x + nx, y + ny, z + nz)) : undefined;
      // Water does not cast shadows. Keep adjacent solid faces for the depth pass.
      if (neighbor && !isMist(neighbor) && (flowing || !isLiquid(neighbor))) continue;
      const first = mesh.positions.length / 3;
      for (let vertex = face; vertex < face + 4; vertex++) {
        mesh.positions.push(x + positions.getX(vertex) * scale,
          y + positions.getY(vertex) * scale, z + positions.getZ(vertex) * scale);
        mesh.normals.push(nx, ny, nz);
        mesh.uvs.push(uvs.getX(vertex), uvs.getY(vertex));
        mesh.surfaces.push(layers.get(kind)!, shade ?? 1, positions.getY(vertex), scale);
      }
      mesh.indices.push(first, first + 2, first + 1, first + 2, first + 3, first + 1);
    }
  });
  return { ...bounds, blocks: packed, terraceStart: Math.max(0, terraceStart),
    terraceEnd: Math.max(0, terraceEnd), solid: packMesh(solid), liquid: packMesh(liquid) };
}
