import { BoxGeometry } from "three";
import type { VoxelKind } from "./voxel-materials";
import { makeIsland, type Block, type RecipeId } from "./voxel-recipes";

export interface RecipeMesh {
  positions: Float32Array<ArrayBuffer>;
  normals: Int8Array<ArrayBuffer>;
  uvs: Uint8Array<ArrayBuffer>;
  surfaces: Float32Array<ArrayBuffer>;
  occlusion: Uint8Array<ArrayBuffer>;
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
    surfaces: [] as number[], occlusion: [] as number[], indices: [] as number[] };
}

function packMesh(mesh: ReturnType<typeof meshBuffer>): RecipeMesh {
  return {
    positions: new Float32Array(mesh.positions), normals: new Int8Array(mesh.normals),
    uvs: new Uint8Array(mesh.uvs), surfaces: new Float32Array(mesh.surfaces),
    occlusion: new Uint8Array(mesh.occlusion),
    indices: new Uint32Array(mesh.indices),
  };
}

export function meshBlocks(blocks: Block[], kinds: VoxelKind[], halfX: number, halfZ: number) {
  const layers = new Map(kinds.map((kind, layer) => [kind, layer]));
  // Padding keeps lookup coordinates collision-free when sampling a cell outside a face.
  const strideZ = 2 * Math.ceil(halfX) + 3;
  const strideY = strideZ * (2 * Math.ceil(halfZ) + 3);
  const key = (x: number, y: number, z: number) => x + y * strideY + z * strideZ;
  const full = new Map(blocks.filter(({ size }) => size === undefined).map(
    ({ x, y, z, kind }) => [key(x, y, z), kind],
  ));
  function occludes(cell: number): boolean {
    const kind = full.get(cell);
    return kind !== undefined && !isLiquid(kind);
  }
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
      const exposedCell = key(x + nx, y + ny, z + nz);
      const neighbor = size === undefined ? full.get(exposedCell) : undefined;
      // Water does not cast shadows. Keep adjacent solid faces for the depth pass.
      if (neighbor && !isMist(neighbor) && (flowing || !isLiquid(neighbor))) continue;
      const first = mesh.positions.length / 3;
      for (let vertex = face; vertex < face + 4; vertex++) {
        const px = positions.getX(vertex), py = positions.getY(vertex), pz = positions.getZ(vertex);
        mesh.positions.push(x + px * scale, y + py * scale, z + pz * scale);
        mesh.normals.push(nx, ny, nz);
        mesh.uvs.push(uvs.getX(vertex), uvs.getY(vertex));
        mesh.surfaces.push(layers.get(kind)!, shade ?? 1, py, scale);
        let light = 3;
        if (!flowing && size === undefined) {
          const tangentA = nx ? Math.sign(py) * strideY : Math.sign(px);
          const tangentB = nz ? Math.sign(py) * strideY : Math.sign(pz) * strideZ;
          const sideA = occludes(exposedCell + tangentA);
          const sideB = occludes(exposedCell + tangentB);
          light = sideA && sideB ? 0 : 3 - Number(sideA) - Number(sideB)
            - Number(occludes(exposedCell + tangentA + tangentB));
        }
        mesh.occlusion.push(light);
      }
      const light = mesh.occlusion;
      if (light[first] + light[first + 3] > light[first + 1] + light[first + 2]) {
        mesh.indices.push(first, first + 2, first + 3, first, first + 3, first + 1);
      } else {
        mesh.indices.push(first, first + 2, first + 1, first + 2, first + 3, first + 1);
      }
    }
  });
  return { blocks: packed, terraceStart: Math.max(0, terraceStart),
    terraceEnd: Math.max(0, terraceEnd), solid: packMesh(solid), liquid: packMesh(liquid) };
}

export function meshRecipe(id: RecipeId, kinds: VoxelKind[]): MeshedRecipe {
  return meshRecipeData(makeIsland(id), kinds);
}

export function meshRecipeData({ blocks, ...bounds }: ReturnType<typeof makeIsland>, kinds: VoxelKind[]): MeshedRecipe {
  return { ...bounds, ...meshBlocks(blocks, kinds, bounds.halfX, bounds.halfZ) };
}
