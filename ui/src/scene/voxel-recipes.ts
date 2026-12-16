import type { VoxelKind } from "./voxel-materials";

export interface Block {
  x: number;
  y: number;
  z: number;
  kind: VoxelKind;
  size?: number;
}

export type RecipeId = "observatorio" | "estudio" | "taller" | "banco" | "radar" | "archivo" | "puesto" | "refugio";
interface Recipe {
  id: RecipeId;
  blocks: Block[];
  radius: number;
  top: number;
  bottom: number;
}

export function recipeId(role: string, main: boolean): RecipeId {
  if (main) return "observatorio";
  const key = role.toLowerCase();
  if (/architect|^plan$/.test(key)) return "estudio";
  if (/tester|test-|qa/.test(key)) return "banco";
  if (/engineer|programmer|coder/.test(key)) return "taller";
  if (/debug|security/.test(key)) return "radar";
  if (/docs|writer/.test(key)) return "archivo";
  if (/explore|scout|discovery/.test(key)) return "puesto";
  return "refugio";
}

function noise(x: number, z: number): number {
  return (Math.imul(x, 37) ^ Math.imul(z, 71) ^ Math.imul(x * z, 23)) & 15;
}

export function makeIsland(id: RecipeId): Recipe {
  const main = id === "observatorio";
  const radius = main ? 10 : 6;
  const blocks = new Map<string, Block>();
  const put = (x: number, y: number, z: number, kind: VoxelKind) => blocks.set(`${x},${y},${z}`, { x, y, z, kind });
  const slab = (l: number, r: number, y: number, n: number, s: number, kind: VoxelKind) => {
    for (let x = l; x <= r; x++) for (let z = n; z <= s; z++) put(x, y, z, kind);
  };
  const beam = (x: number, z: number, bottom: number, top: number, kind: VoxelKind) => {
    for (let y = bottom; y <= top; y++) put(x, y, z, kind);
  };
  const wall = (l: number, r: number, n: number, s: number, y: number, kind: VoxelKind, window = false) => {
    for (let x = l; x <= r; x++) for (let z = n; z <= s; z++) {
      if (x !== l && x !== r && z !== n && z !== s) continue;
      const corner = (x === l || x === r) && (z === n || z === s);
      put(x, y, z, window && !corner && ((x + z) % 3 !== 0) ? "window" : kind);
    }
  };
  const tree = (x: number, z: number, y: number, autumn = false) => {
    beam(x, z, y, y + 2, "oak");
    const leaf = autumn ? "goldleaf" : "leaves";
    slab(x - 1, x + 1, y + 3, z - 1, z + 1, leaf);
    slab(x - 1, x + 1, y + 2, z - 1, z + 1, "pine");
    slab(x, x, y + 4, z - 1, z + 1, leaf);
  };
  const lamp = (x: number, z: number, y: number) => {
    put(x, y, z, "oak");
    put(x, y + 1, z, "lantern");
  };
  const peak = (n: number, outer: number, kind: VoxelKind, offset = 0) => {
    for (let i = 0; i <= outer; i++) slab(-outer + i, outer - i, n + i, -outer + i + offset, outer - i + offset, kind);
  };

  // Stair-step land mass. Only the visible shell is stored beneath the terrace.
  const bottomDepth = main ? 12 : 5;
  for (let d = 0; d <= bottomDepth; d++) {
    const layer = radius - Math.floor(d * (main ? 0.65 : 0.79));
    const next = radius - Math.floor((d + 1) * (main ? 0.65 : 0.79));
    for (let x = -layer; x <= layer; x++) for (let z = -layer; z <= layer; z++) {
      const edge = Math.max(Math.abs(x), Math.abs(z));
      if (Math.abs(x) + Math.abs(z) > layer * 1.55 + (noise(x, z) % 3) - 1) continue;
      if (d > 0 && d < bottomDepth && edge < next - 1 && Math.abs(x) + Math.abs(z) < next * 1.44 - 2) continue;
      const band = noise(x, z + d);
      const kind = d === 0 ? "grass" : d <= 2 ? "earth" : band < 3 ? "slate" : "shale";
      put(x, -d, z, kind);
    }
  }
  // A natural spring crossing two edges. The fall breaks into discrete blue blocks.
  const fallX = main ? 5 : 3;
  slab(fallX, fallX + 1, 0, radius - 4, radius - 1, "water");
  for (let d = 0; d <= (main ? 10 : 5); d++) {
    const z = radius - (d === 0 ? 0 : d > 3 ? 1 : 0);
    put(fallX, -d, z, "water");
    if (d < 4) put(fallX + 1, -d, z, "water");
  }
  put(fallX - 1, main ? -12 : -6, radius - 1, "water");
  put(fallX, main ? -14 : -7, radius - 1, "water");

  for (let x = -1; x <= 1; x++) for (let z = 2; z <= radius; z++) put(x, 0, z, z % 2 ? "limestone" : "shale");
  lamp(-3, radius - 2, 1); lamp(2, radius - 3, 1);
  if (main) {
    for (let step = 0; step < 3; step++) {
      slab(-6 + step, 6 - step, 1 + step, -6 + step, 5 - step, step === 2 ? "limestone" : "shale");
    }
    for (let y = 4; y <= 10; y++) wall(-3, 3, -4, 2, y, "limestone", y === 6 || y === 9);
    slab(-4, 4, 11, -5, 3, "slate");
    for (let y = 12; y <= 14; y++) wall(-3, 3, -4, 2, y, "copper", y !== 13);
    peak(15, 4, "copper", -1);
    beam(0, -1, 19, 22, "oak"); put(0, 23, -1, "lantern");
    // Sloped profile of the rooftop instrument, stepped in whole blocks.
    for (let x = 1; x <= 5; x++) {
      slab(x, x, 16 + x, -4, -3, "slate");
      slab(x, x, 17 + x, -4, -3, "wire");
    }
    slab(6, 6, 22, -4, -3, "window");
    for (let x = -1; x <= 1; x++) beam(x, 2, 4, 5, "slate");
    for (let i = 0; i <= 3; i++) slab(-2, 2, i, 7 - i, 7 - i, "limestone");
    tree(-7, 2, 1); tree(7, -3, 1, true); tree(-4, -7, 1);
    lamp(-4, 4, 2); lamp(4, 4, 2);
    slab(-8, -6, 1, -2, 2, "earth"); slab(-8, -6, 2, -2, 1, "grass");
  } else {
    slab(-3, 3, 1, -3, 2, id === "banco" ? "slate" : "shale");
    switch (id) {
      case "estudio":
        for (let y = 2; y < 5; y++) wall(-3, 2, -3, 1, y, "limestone", y === 3);
        peak(5, 3, "copper", -1);
        slab(2, 4, 2, -1, 2, "oak");
        for (const x of [2, 4]) beam(x, 2, 3, 4, "limestone");
        slab(2, 4, 5, -1, 2, "copper");
        tree(-4, 1, 1, true);
        break;
      case "taller":
        for (let y = 2; y <= 4; y++) wall(-3, 3, -3, 1, y, "oak", y === 3);
        for (let i = 0; i <= 3; i++) slab(-3 + i, 3 - i, 5 + i, -4, 2, "slate");
        slab(-2, 1, 3, 1, 1, "slate");
        slab(-1, 1, 2, 2, 3, "limestone");
        beam(3, -2, 4, 8, "limestone");
        beam(4, -2, 4, 8, "limestone");
        slab(3, 4, 8, -3, -2, "slate");
        put(3, 6, 1, "lantern");
        break;
      case "banco":
        for (const x of [-3, 3]) for (const z of [-2, 2]) {
          slab(x - 1, x, 2, z - 1, z, "copper");
          beam(x, z, 3, 5, "limestone");
          put(x, 6, z, "lantern");
        }
        for (let x = -3; x <= 3; x++) slab(x, x, 5, -2, -1, "copper");
        slab(-1, 1, 2, -1, 2, "wire");
        slab(-1, 1, 3, -2, -2, "window");
        break;
      case "radar":
        slab(-2, 2, 2, -2, 2, "slate");
        for (let y = 3; y <= 6; y++) wall(-1, 1, -1, 1, y, "limestone", y === 4);
        slab(-2, 2, 7, -1, 1, "slate");
        for (let x = -3; x <= 3; x++) put(x, 8 + Math.abs(x), -1, "wire");
        put(0, 9, 0, "lantern");
        break;
      case "archivo":
        for (let y = 2; y <= 5; y++) wall(-3, 3, -2, 1, y, "oak", y === 4);
        for (let x = -3; x <= 3; x += 2) beam(x, 2, 2, 5, "limestone");
        slab(-4, 4, 6, -3, 2, "limestone");
        slab(-3, 3, 7, -2, 1, "oak");
        slab(-2, 2, 8, -1, 0, "goldleaf");
        tree(-3, 3, 1, true);
        break;
      case "puesto":
        for (const x of [-2, 2]) for (const z of [-2, 1]) beam(x, z, 2, 6, "oak");
        slab(-2, 2, 5, -2, 1, "oak");
        for (let y = 6; y <= 7; y++) wall(-2, 2, -2, 1, y, "pine", y === 7);
        peak(8, 2, "pine");
        put(2, 6, 2, "lantern");
        tree(-4, 0, 1);
        break;
      case "refugio":
        for (let y = 2; y <= 4; y++) wall(-2, 2, -2, 1, y, "limestone", y === 3);
        peak(5, 2, "oak");
        tree(-3, 2, 1);
        tree(3, -3, 1, true);
        break;
    }
    slab(-5, -4, 1, -1, 2, "grass");
  }
  const ordered = [...blocks.values()].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
  return { id, blocks: ordered, radius, bottom: ordered[0].y - 0.5, top: ordered[ordered.length - 1].y + 0.5 };
}
