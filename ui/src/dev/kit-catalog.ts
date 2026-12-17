// Catálogo DEV del kit arquitectónico (F6): arma las exhibiciones, las malla y mide sus métricas.
import { archOpening, bounds, buildExhibit, buildPart, catalogSpec, kitKinds, spireRatio, transform, type KitPiece } from "../scene/kit/kit.mjs";
import type { VoxelKind } from "../scene/voxel-materials";
import { meshRecipeData } from "../scene/voxel-mesh";
import { recipeFromBlocks, type Block } from "../scene/voxel-recipes";

const kitKindsAreVoxelKinds: readonly VoxelKind[] = kitKinds;

export interface KitCatalogMetrics {
  exhibits: number;
  blocks: number;
  arches: number[];
  spires: number[];
  labels: string[];
}

export interface KitExhibit { id: string; label: string; row: "back" | "front"; x: number; z: number }

const GAP = 4;
const MARGIN = 3;
const ROW_Z = { back: -12, front: 12 } as const;

export function buildKitCatalog(): { blocks: Block[]; exhibits: KitExhibit[] } {
  const blocks = new Map<string, Block>();
  const put = (x: number, y: number, z: number, kind: VoxelKind) => blocks.set(`${x},${y},${z}`, { x, y, z, kind });
  const pieces = catalogSpec.map((spec) => ({ spec, piece: buildExhibit(spec) }));
  const placed: (KitExhibit & { piece: KitPiece; minX: number; maxX: number; minZ: number; maxZ: number })[] = [];
  for (const row of ["back", "front"] as const) {
    const items = pieces.filter(({ spec }) => spec.row === row);
    const total = items.reduce((sum, { piece }) => sum + bounds(piece).width, 0) + GAP * (items.length - 1);
    let cursor = -Math.floor(total / 2);
    for (const { spec, piece } of items) {
      const b = bounds(piece);
      const dx = cursor - b.minX;
      const dz = ROW_Z[row] - Math.round((b.minZ + b.maxZ) / 2);
      placed.push({
        id: spec.id, label: spec.label, row, x: cursor + Math.floor(b.width / 2), z: ROW_Z[row],
        piece: transform(piece, { x: dx, z: dz }),
        minX: b.minX + dx, maxX: b.maxX + dx, minZ: b.minZ + dz, maxZ: b.maxZ + dz,
      });
      cursor += b.width + GAP;
    }
  }
  const minX = Math.min(...placed.map((p) => p.minX)) - 1 - MARGIN;
  const maxX = Math.max(...placed.map((p) => p.maxX)) + 1 + MARGIN;
  const minZ = Math.min(...placed.map((p) => p.minZ)) - 1 - MARGIN;
  const maxZ = Math.max(...placed.map((p) => p.maxZ)) + 1 + MARGIN;
  for (let z = minZ; z <= maxZ; z++) {
    for (let x = minX; x <= maxX; x++) {
      const border = x === minX || x === maxX || z === minZ || z === maxZ;
      put(x, -1, z, border ? "chiseled" : "smoothstone");
      put(x, -2, z, "limestone");
      if (x > minX && x < maxX && z > minZ && z < maxZ) put(x, -3, z, "cobble");
    }
  }
  for (const p of placed) {
    for (let x = p.minX - 1; x <= p.maxX + 1; x++) {
      for (const z of [p.minZ - 1, p.maxZ + 1]) put(x, -1, z, "chiseled");
    }
    for (let z = p.minZ - 1; z <= p.maxZ + 1; z++) {
      for (const x of [p.minX - 1, p.maxX + 1]) put(x, -1, z, "chiseled");
    }
  }
  for (const { piece } of placed) for (const b of piece.blocks) put(b.x, b.y, b.z, b.kind);
  return {
    blocks: [...blocks.values()],
    exhibits: placed.map(({ id, label, row, x, z }) => ({ id, label, row, x, z })),
  };
}

export function meshKitCatalog(kinds: VoxelKind[]) {
  for (const kind of kitKindsAreVoxelKinds) if (!kinds.includes(kind)) throw new Error(`El kit usa un tipo sin textura: ${kind}`);
  const { blocks, exhibits } = buildKitCatalog();
  const origin = { x: 0, y: 0, z: 0, rotation: 0 } as const;
  const parts = catalogSpec.flatMap(({ parts: list }) => list);
  const metrics: KitCatalogMetrics = {
    exhibits: exhibits.length,
    blocks: blocks.length,
    // Un arco con relleno se mide sin él: lo que importa es el hueco que deja la pieza.
    arches: parts.filter((part) => part.piece === "arch")
      .map((part) => archOpening(buildPart({ ...part, options: { ...part.options, fill: null }, at: origin }))),
    spires: parts.filter((part) => part.piece === "spire")
      .map((part) => Math.round(spireRatio(buildPart({ ...part, at: origin })) * 10) / 10),
    labels: exhibits.map(({ label }) => label),
  };
  return { recipe: meshRecipeData(recipeFromBlocks("observatorio", blocks), kinds), metrics };
}
