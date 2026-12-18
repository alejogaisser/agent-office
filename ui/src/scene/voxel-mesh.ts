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
export interface MeshLevel {
  solid: RecipeMesh;
  liquid: RecipeMesh;
}

export interface MeshedRecipe extends Bounds, MeshLevel {
  blocks: Float64Array<ArrayBuffer>;
  terraceStart: number;
  terraceEnd: number;
  detail: [MeshLevel, MeshLevel];
  footprint: [number, number];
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

export function meshBlocks(blocks: Block[], kinds: VoxelKind[], halfX: number, halfZ: number, step = 1) {
  const layers = new Map(kinds.map((kind, layer) => [kind, layer]));
  // Padding keeps lookup coordinates collision-free when sampling a cell outside a face.
  const strideZ = 2 * Math.ceil(halfX / step) + 3;
  const strideY = strideZ * (2 * Math.ceil(halfZ / step) + 3);
  const key = (x: number, y: number, z: number) =>
    Math.round(x / step) + Math.round(y / step) * strideY + Math.round(z / step) * strideZ;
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
    const scale = size ?? step;
    if (y === 0) {
      if (terraceStart < 0) terraceStart = index * 4;
      terraceEnd = (index + 1) * 4;
    }
    packed.set([x, y, z, scale], index * 4);
    const flowing = isLiquid(kind);
    const mesh = flowing ? liquid : solid;
    for (let face = 0; face < 24; face += 4) {
      const nx = normals.getX(face), ny = normals.getY(face), nz = normals.getZ(face);
      const exposedCell = key(x, y, z) + nx + ny * strideY + nz * strideZ;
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
  const near = meshBlocks(blocks, kinds, bounds.halfX, bounds.halfZ);
  return {
    ...bounds, ...near,
    detail: [meshCoarse(blocks, kinds, bounds, 2), meshCoarse(blocks, kinds, bounds, 4)],
    footprint: [2 * bounds.halfX, 2 * bounds.halfZ],
  };
}

function meshCoarse(blocks: Block[], kinds: VoxelKind[], bounds: Bounds, step: number): MeshLevel {
  const minX = Math.floor(-bounds.halfX / step);
  const minY = Math.floor(bounds.bottom / step);
  const minZ = Math.floor(-bounds.halfZ / step);
  const width = Math.ceil(bounds.halfX / step) - minX + 1;
  const height = Math.ceil(bounds.top / step) - minY + 1;
  const depth = Math.ceil(bounds.halfZ / step) - minZ + 1;
  const bins = width * height * depth;
  const count = new Uint8Array(bins);
  const weighted = new Uint8Array(bins * kinds.length);
  const kindIndex = new Map(kinds.map((kind, i) => [kind, i]));
  for (const { x, y, z, kind } of blocks) {
    const ix = Math.floor(x / step) - minX, iy = Math.floor(y / step) - minY, iz = Math.floor(z / step) - minZ;
    const bin = (iy * depth + iz) * width + ix;
    count[bin]++;
    weighted[bin * kinds.length + kindIndex.get(kind)!]++;
  }
  const thin = thinBins(blocks, bounds, step, (x, y, z) => (y * depth + z) * width + x, minX, minY, minZ);
  const coarse: Block[] = [];
  const half = (step - 1) * 0.5;
  for (let bin = 0; bin < count.length; bin++) {
    if (count[bin] < (step === 2 ? 2 : 5) && !thin.has(bin)) continue;
    const start = bin * kinds.length;
    let winner = 0;
    for (let i = 1; i < kinds.length; i++) if (weighted[start + i] > weighted[start + winner]) winner = i;
    const ix = bin % width, iz = Math.floor(bin / width) % depth, iy = Math.floor(bin / (width * depth));
    coarse.push({
      x: (ix + minX) * step + half, y: (iy + minY) * step + half, z: (iz + minZ) * step + half,
      kind: kinds[winner],
    });
  }
  const { solid, liquid } = meshBlocks(coarse, kinds, bounds.halfX + step, bounds.halfZ + step, step);
  return { solid, liquid };
}

/**
 * fixes-b (decision 4): sparse bins that still hold a thin piece above the terrace, kept by meshCoarse below its
 * threshold. A bin qualifies when, among its cells with y ≥ 1, a straight run of ⌈step/2⌉ cells in x, y or z starts
 * in it (mid: any cell; far: two in a row). Runs in x and z stay inside the bin; a vertical run may cross into the bin
 * above or below. Spires, masts and blades survive; the belly (y < 1) does not change.
 */
function thinBins(blocks: Block[], bounds: Bounds, step: number,
  binOf: (x: number, y: number, z: number) => number, minX: number, minY: number, minZ: number): Set<number> {
  const run = Math.ceil(step / 2);
  const offsetX = Math.ceil(bounds.halfX) + 1, offsetZ = Math.ceil(bounds.halfZ) + 1;
  const spanX = 2 * offsetX + 1, spanZ = 2 * offsetZ + 1;
  const cell = (x: number, y: number, z: number) => ((y * spanZ) + z + offsetZ) * spanX + x + offsetX;
  const raised = new Set<number>();
  for (const { x, y, z } of blocks) if (y >= 1) raised.add(cell(x, y, z));
  const thin = new Set<number>();
  // Vertical runs cross bins: a spire or tree tip cut by a bin boundary keeps its top (radar lost 4/665 otherwise).
  const axes: [number, number, number][] = [[1, 0, 0], [0, 0, 1], [0, 1, 0], [0, -1, 0]];
  for (const { x, y, z } of blocks) {
    if (y < 1) continue;
    const ix = Math.floor(x / step), iy = Math.floor(y / step), iz = Math.floor(z / step);
    const bin = binOf(ix - minX, iy - minY, iz - minZ);
    if (thin.has(bin)) continue;
    const straight = axes.some(([dx, dy, dz]) => {
      for (let i = 1; i < run; i++) {
        const nx = x + dx * i, ny = y + dy * i, nz = z + dz * i;
        if (Math.floor(nx / step) !== ix || (!dy && Math.floor(ny / step) !== iy) || Math.floor(nz / step) !== iz) return false;
        if (!raised.has(cell(nx, ny, nz))) return false;
      }
      return true;
    });
    if (straight) thin.add(bin);
  }
  return thin;
}
