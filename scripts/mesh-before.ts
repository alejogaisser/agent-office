// ADR 0059: the mesher of 986e61a as it was, the reference test-mesh.mjs compares the one of the app with, face by face. It is
// only for the tests: the app does not import it. Nothing in it changes but the imports, that `meshCoarse` is
// exported too, and `blocksOf`, that came from the batch.
import { BoxGeometry } from "three";
import type { VoxelKind } from "../ui/src/scene/voxel-materials";
import { WIND_KINDS } from "../ui/src/scene/voxel-motion";
import { materialKind, occupiedCells, type IslandGrid } from "../ui/src/scene/baked/grid.mjs";
import type { Block, recipeFromBlocks } from "../ui/src/scene/voxel-recipes";

export interface RecipeMesh {
  positions: Float32Array<ArrayBuffer>;
  normals: Int8Array<ArrayBuffer>;
  uvs: Uint8Array<ArrayBuffer>;
  surfaces: Float32Array<ArrayBuffer>;
  /** Per vertex: contact light 0–3 in the two low bits, and the share of the sun it misses, in quarters, above them. */
  occlusion: Uint8Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** The middle of its box: the renderer sorts by it, and the main thread does not go over every vertex to find it. */
  middle: Float32Array<ArrayBuffer>;
}

type Bounds = Omit<ReturnType<typeof recipeFromBlocks>, "blocks">;
export interface MeshLevel {
  solid: RecipeMesh;
  liquid: RecipeMesh;
}

export interface MeshedRecipe extends Bounds, MeshLevel {
  /** x, y, z and size of each block, whole numbers of one byte: all the page keeps of an island (`packBlocks`). */
  blocks: Int8Array<ArrayBuffer>;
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
const windy: ReadonlySet<VoxelKind> = new Set<VoxelKind>(WIND_KINDS);
const isLiquid = (kind: VoxelKind) => kind === "water" || kind === "foam" || isMist(kind);

/**
 * ADR 0057: towards the sun, in cells. The scene never moves it (index.ts places the light here), so the shadow it casts
 * inside each island is worked out once, with the mesh.
 */
export const SUN = { x: -55, y: Math.hypot(55, 73), z: 73 } as const;

/**
 * The cells a ray to the sun goes through, in order, from the middle of each of the faces that see it (along x, y and z):
 * the same steps from every cell. From the face and not from the middle of its cell, or a step one block high gives no shade.
 */
const sunPaths = [0, 1, 2].map((face) => {
  const { x, y, z } = SUN;
  const axes = [Math.abs(1 / x), Math.abs(1 / y), Math.abs(1 / z)], next = axes.map((step, axis) => step * (axis === face ? 0.95 : 0.5));
  const at = [0, 0, 0], signs = [Math.sign(x), Math.sign(y), Math.sign(z)], path: number[] = [];
  while (at[1] < 192) {
    const axis = next[1] <= next[0] && next[1] <= next[2] ? 1 : next[0] <= next[2] ? 0 : 2;
    at[axis] += signs[axis];
    next[axis] += axes[axis];
    path.push(at[0], at[1], at[2]);
  }
  return Int16Array.from(path);
});

function meshBuffer() {
  return { positions: [] as number[], normals: [] as number[], uvs: [] as number[],
    surfaces: [] as number[], occlusion: [] as number[], indices: [] as number[] };
}

function packMesh(mesh: ReturnType<typeof meshBuffer>): RecipeMesh {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  mesh.positions.forEach((at, i) => {
    if (at < low[i % 3]) low[i % 3] = at;
    if (at > high[i % 3]) high[i % 3] = at;
  });
  return {
    positions: new Float32Array(mesh.positions), normals: new Int8Array(mesh.normals),
    uvs: new Uint8Array(mesh.uvs), surfaces: new Float32Array(mesh.surfaces),
    occlusion: new Uint8Array(mesh.occlusion),
    indices: new Uint32Array(mesh.indices),
    middle: Float32Array.from(low, (at, axis) => (mesh.positions.length ? (at + high[axis]) / 2 : 0)),
  };
}

/**
 * The blocks of an island in 4 bytes each. Enough for one of 160 a side around its middle; a block that does not fit stops the
 * mesh instead of ending up somewhere else.
 */
export function packBlocks(blocks: Block[]): Int8Array<ArrayBuffer> {
  const packed = new Int8Array(blocks.length * 4);
  blocks.forEach(({ x, y, z, size = 1, kind }, index) => {
    const values = [x, y, z, size];
    packed.set(values, index * 4);
    if (values.some((value, i) => packed[index * 4 + i] !== value)) {
      throw new Error(`El bloque (${x}, ${y}, ${z}) de ${kind}, de tamaño ${size}, no entra en los datos de la isla: cada número es un entero de −128 a 127`);
    }
  });
  return packed;
}

export function meshBlocks(blocks: Block[], kinds: VoxelKind[], halfX: number, halfZ: number, step = 1) {
  const layers = new Map(kinds.map((kind, layer) => [kind, layer]));
  let low = 0, high = 0;
  for (const { y } of blocks) {
    if (y < low) low = y;
    if (y > high) high = y;
  }
  // Padding keeps lookup coordinates collision-free when sampling a cell outside a face.
  const padX = Math.ceil(halfX / step) + 2, padZ = Math.ceil(halfZ / step) + 2, padY = 2 - Math.floor(low / step);
  const sizeX = 2 * padX + 1, sizeZ = 2 * padZ + 1, sizeY = Math.ceil(high / step) + padY + 3;
  const strideZ = sizeX, strideY = sizeX * sizeZ;
  const key = (x: number, y: number, z: number) =>
    (Math.round(x / step) + padX) + (Math.round(y / step) + padY) * strideY + (Math.round(z / step) + padZ) * strideZ;
  // Layer + 1 of the block of each cell (0: air), and which cells stop the light (liquids do not).
  const cells = new Uint8Array(strideY * sizeY), solidCells = new Uint8Array(cells.length);
  for (const { x, y, z, size, kind } of blocks) {
    if (size !== undefined) continue;
    const at = key(x, y, z);
    cells[at] = layers.get(kind)! + 1;
    if (!isLiquid(kind)) solidCells[at] = 1;
  }
  const occludes = (cell: number): boolean => solidCells[cell] === 1;
  // Whether the sun reaches the face along each axis at the back of a cell: 0 not looked at yet, 1 yes, 2 no.
  const suns = sunPaths.map(() => new Uint8Array(cells.length));
  function shaded(cell: number, axis: number): boolean {
    const sun = suns[axis], sunPath = sunPaths[axis];
    if (sun[cell] === 0) {
      const x = cell % sizeX, z = Math.floor(cell / strideZ) % sizeZ, y = Math.floor(cell / strideY);
      sun[cell] = 1;
      for (let i = 0; i < sunPath.length; i += 3) {
        const rx = x + sunPath[i], ry = y + sunPath[i + 1], rz = z + sunPath[i + 2];
        if (rx < 0 || rx >= sizeX || rz < 0 || rz >= sizeZ || ry >= sizeY) break;
        if (solidCells[ry * strideY + rz * strideZ + rx]) {
          sun[cell] = 2;
          break;
        }
      }
    }
    return sun[cell] === 2;
  }
  const solid = meshBuffer(), liquid = meshBuffer();
  let terraceStart = -1, terraceEnd = -1;
  blocks.forEach(({ x, y, z, size, kind, shade }, index) => {
    const scale = size ?? step;
    if (y === 0) {
      if (terraceStart < 0) terraceStart = index * 4;
      terraceEnd = (index + 1) * 4;
    }
    const flowing = isLiquid(kind);
    const mesh = flowing ? liquid : solid;
    for (let face = 0; face < 24; face += 4) {
      const nx = normals.getX(face), ny = normals.getY(face), nz = normals.getZ(face);
      const exposedCell = key(x, y, z) + nx + ny * strideY + nz * strideZ;
      const beside = size === undefined ? cells[exposedCell] : 0;
      const neighbor = beside ? kinds[beside - 1] : undefined;
      // Water does not cast shadows. Keep adjacent solid faces for the depth pass.
      // Leaves sway away from what they touch: the block behind keeps its face, or the sky would show through the crack.
      if (neighbor && !isMist(neighbor) && (flowing || !isLiquid(neighbor)) && !(windy.has(neighbor) && !windy.has(kind))) continue;
      const first = mesh.positions.length / 3;
      const sunny = nx * SUN.x + ny * SUN.y + nz * SUN.z > 0;
      for (let vertex = face; vertex < face + 4; vertex++) {
        const px = positions.getX(vertex), py = positions.getY(vertex), pz = positions.getZ(vertex);
        mesh.positions.push(x + px * scale, y + py * scale, z + pz * scale);
        mesh.normals.push(nx, ny, nz);
        mesh.uvs.push(uvs.getX(vertex), uvs.getY(vertex));
        mesh.surfaces.push(layers.get(kind)!, shade ?? 1, py, scale);
        let light = 3, missing = 0;
        if (size === undefined) {
          const tangentA = nx ? Math.sign(py) * strideY : Math.sign(px);
          const tangentB = nz ? Math.sign(py) * strideY : Math.sign(pz) * strideZ;
          const cellA = exposedCell + tangentA, cellB = exposedCell + tangentB, corner = cellA + tangentB;
          const sideA = occludes(cellA), sideB = occludes(cellB), hidden = occludes(corner);
          if (!flowing) light = sideA && sideB ? 0 : 3 - Number(sideA) - Number(sideB) - Number(hidden);
          if (sunny) {
            // The free cells around the vertex: their mean gives the shadow an edge one block wide instead of a saw.
            const axis = nx ? 0 : ny ? 1 : 2;
            let open = 1, dark = Number(shaded(exposedCell, axis));
            if (!sideA) { open++; dark += Number(shaded(cellA, axis)); }
            if (!sideB) { open++; dark += Number(shaded(cellB, axis)); }
            if (!hidden && !(sideA && sideB)) { open++; dark += Number(shaded(corner, axis)); }
            missing = Math.round(dark / open * 4);
          }
        }
        mesh.occlusion.push(light + 4 * missing);
      }
      const at = (corner: number) => mesh.occlusion[first + corner] & 3, dark = (corner: number) => mesh.occlusion[first + corner] >> 2;
      const contact = at(0) + at(3) - at(1) - at(2);
      if (contact > 0 || (contact === 0 && dark(0) + dark(3) < dark(1) + dark(2))) {
        mesh.indices.push(first, first + 2, first + 3, first, first + 3, first + 1);
      } else {
        mesh.indices.push(first, first + 2, first + 1, first + 2, first + 3, first + 1);
      }
    }
  });
  return { terraceStart: Math.max(0, terraceStart),
    terraceEnd: Math.max(0, terraceEnd), solid: packMesh(solid), liquid: packMesh(liquid) };
}

export function meshRecipeData({ blocks, ...bounds }: ReturnType<typeof recipeFromBlocks>, kinds: VoxelKind[]): MeshedRecipe {
  const near = meshBlocks(blocks, kinds, bounds.halfX, bounds.halfZ);
  return {
    ...bounds, ...near, blocks: packBlocks(blocks),
    detail: [meshCoarse(blocks, kinds, bounds, 2), meshCoarse(blocks, kinds, bounds, 4)],
    footprint: [2 * bounds.halfX, 2 * bounds.halfZ],
  };
}

export function meshCoarse(blocks: Block[], kinds: VoxelKind[], bounds: Bounds, step: number): MeshLevel {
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

export const blocksOf = (grid: IslandGrid): Block[] => occupiedCells(grid)
  .map(({ x, y, z, value }) => ({ x, y, z, kind: materialKind[value] as VoxelKind }));
