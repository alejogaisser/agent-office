import type { VoxelKind } from "./voxel-materials";

export interface Block {
  x: number;
  y: number;
  z: number;
  kind: VoxelKind;
  size?: number;
  shade?: number;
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
  const put = (x: number, y: number, z: number, kind: VoxelKind, shade?: number) => {
    blocks.set(`${x},${y},${z}`, shade === undefined ? { x, y, z, kind } : { x, y, z, kind, shade });
  };
  const detail = (x: number, y: number, z: number, kind: VoxelKind, size: number) => {
    blocks.set(`detail:${x},${y},${z}`, { x, y, z, kind, size });
  };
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
  const broadTree = (x: number, z: number, base: number, side: number, leaf: VoxelKind) => {
    beam(x, z, base, base + 4, "oak");
    put(x + side, base, z, "oak");
    put(x, base, z + 1, "oak");
    put(x + side, base + 2, z, "oak");
    put(x + side * 2, base + 3, z, "oak");
    put(x, base + 3, z - 1, "oak");
    canopy(x, base + 5, z, 2, 2);
    canopy(x + side * 2, base + 4, z, 2, 1);
    canopy(x - side, base + 6, z - 1, 1, 1);

    function canopy(cx: number, cy: number, cz: number, rx: number, rz: number): void {
      for (let dx = -rx; dx <= rx; dx++) for (let dz = -rz; dz <= rz; dz++) {
        const distance = Math.abs(dx) + Math.abs(dz);
        if (distance === rx + rz || Math.abs(cx + dx) > radius || Math.abs(cz + dz) > radius) continue;
        put(cx + dx, cy, cz + dz, leaf);
        if (distance < 2) put(cx + dx, cy + 1, cz + dz, leaf);
        if (distance > 1 && noise(cx + dx, cz + dz) % 4 === 0) {
          put(cx + dx, cy - 1, cz + dz, "pine", 0.8);
        }
      }
    }
  };
  const trailVines = (x: number, z: number, length: number, direction: number) => {
    for (let i = 0; i < length; i++) {
      put(x + direction * Math.floor(i / 4), -i, z, i % 3 ? "leaves" : "pine", i > 1 ? 0.79 : 1);
      if (i % 3 === 1) put(x + direction * (Math.floor(i / 4) + 1), -i, z, "leaves", 0.85);
    }
  };

  // Main's overlapping rock shelves need a solid core. The smaller islands keep their shells.
  const bottomDepth = main ? 12 : 5;
  for (let d = 0; d <= bottomDepth; d++) {
    const layer = radius - Math.floor(d * (main ? 0.65 : 0.79));
    const next = radius - Math.floor((d + 1) * (main ? 0.65 : 0.79));
    for (let x = -layer; x <= layer; x++) for (let z = -layer; z <= layer; z++) {
      const edge = Math.max(Math.abs(x), Math.abs(z));
      if (Math.abs(x) + Math.abs(z) > layer * 1.55 + (noise(x, z) % 3) - 1) continue;
      if (!main && d > 0 && d < bottomDepth && edge < next - 1 && Math.abs(x) + Math.abs(z) < next * 1.44 - 2) continue;
      const band = noise(x, z + d);
      if (main && d > 2) {
        const shiftX = d >= 8 ? -2 : d >= 5 ? -1 : 0;
        const shiftZ = d >= 9 ? -2 : d >= 5 ? -1 : 0;
        const exposed = edge >= next - 1 || Math.abs(x) + Math.abs(z) >= next * 1.44 - 2;
        const seam = d + (noise(Math.floor(x / 3), Math.floor(z / 3)) % 3);
        const kind = seam <= 5 ? "shale" : seam <= 8 ? "limestone" : seam <= 10 || band < 4 ? "slate" : "shale";
        put(x + shiftX, -d, z + shiftZ, kind, exposed && band < 6 && d > 3 ? 0.79 : undefined);
      } else {
        const kind = d === 0 ? "grass" : d <= 2 ? "earth" : band < 3 ? "slate" : "shale";
        put(x, -d, z, kind);
      }
    }
  }
  // A natural spring crossing two edges. The fall breaks into discrete blue blocks.
  const fallX = main ? 5 : 3;
  if (main) {
    slab(4, 7, 0, 6, 8, "water");
    slab(5, 6, 0, 9, 9, "water");
    put(4, 0, 9, "limestone"); put(7, 0, 9, "limestone");
    put(3, 1, 7, "shale"); put(3, 1, 8, "grass");
    put(8, 1, 6, "shale"); put(8, 1, 8, "grass");
  } else {
    slab(fallX, fallX + 1, 0, radius - 4, radius - 1, "water");
  }
  for (let d = 0; d <= (main ? 12 : 5); d++) {
    const z = radius - (d === 0 ? 0 : d > 3 ? 1 : 0);
    put(fallX, -d, z, "water");
    if (d < 4 || (main && d < 9)) put(fallX + 1, -d, z, "water");
  }
  put(fallX - 1, main ? -12 : -6, radius - 1, "water");
  put(fallX, main ? -14 : -7, radius - 1, "water");
  if (main) {
    for (const [x, y, z, size] of [[4.7, 0.48, 9.9, 0.26], [5.1, 0.49, 10, 0.32],
      [5.48, 0.47, 9.96, 0.28], [6.08, 0.48, 10.04, 0.33], [6.33, 0.47, 9.83, 0.22],
      [4.73, -8.9, 9.38, 0.23], [5.28, -10.22, 9.46, 0.28], [4.11, -12.03, 9.52, 0.22]]) {
      detail(x, y, z, "foam", size);
    }
  }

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
    // The front trail follows the retaining walls between the shore, garden and observatory.
    const steps = [0, 1, 2, 2, 2, 3, 3];
    for (let i = 0; i < steps.length; i++) {
      const z = 9 - i, level = steps[i], x = i < 2 ? -2 : -1;
      for (let y = 0; y < level; y++) slab(x, x + 2, y, z, z, y === 0 ? "earth" : "shale");
      slab(x, x + 2, level, z, z, i % 3 === 2 ? "shale" : "limestone");
    }
    slab(-8, -5, 1, 1, 5, "earth");
    slab(-8, -5, 2, 1, 4, "grass");
    slab(-7, -5, 2, 5, 5, "grass");
    slab(-8, -6, 3, 1, 2, "grass");
    slab(-6, -6, 2, 5, 6, "limestone");
    slab(-5, -4, 3, 4, 4, "limestone");
    slab(6, 8, 1, -5, 1, "earth");
    slab(6, 8, 2, -5, 0, "grass");
    slab(7, 8, 2, 1, 1, "grass");
    slab(7, 8, 3, -3, -1, "grass");
    slab(6, 8, 1, 2, 4, "grass");
    slab(6, 7, 2, 2, 3, "grass");
    slab(6, 7, 1, 4, 5, "limestone");
    broadTree(-7, 3, 3, -1, "leaves");
    broadTree(7, -2, 4, 1, "goldleaf");
    broadTree(-4, -7, 1, -1, "leaves");
    trailVines(-6, 9, 8, 1);
    trailVines(9, 4, 7, -1);
    trailVines(7, 7, 7, -1);
    trailVines(9, -4, 5, -1);
    for (const [x, y, fromZ] of [[-5, -3, 9], [-4, -4, 8], [6, -5, 8], [4, -6, 7], [8, -3, 5], [7, -5, 4]]) {
      for (let z = fromZ; z >= fromZ - 4; z--) {
        const cliff = blocks.get(`${x},${y},${z}`);
        if (cliff?.kind === "shale" || cliff?.kind === "slate" || cliff?.kind === "limestone") {
          detail(x + 0.13, y + 0.1, z + 0.51, "moss", 0.42);
          break;
        }
      }
    }
    detail(8.12, 1.43, 6.08, "moss", 0.42);
    detail(7.16, 0.43, 9.08, "moss", 0.42);
    lamp(-4, 4, 2); lamp(4, 4, 2);
    lamp(-3, 7, 1); lamp(7, 3, 3);
    for (const [x, y, z] of [[-8, 3, 4], [-5, 3, 5], [-4, 1, 7], [-3, 1, 6],
      [7, 2, 4], [8, 1, 7], [3, 1, 9], [5, 1, 5], [8, 3, -4]]) {
      detail(x + 0.18, y - 0.33, z - 0.15, "pine", 0.27);
      detail(x + 0.18, y - 0.13, z - 0.15, noise(x, z) % 3 ? "goldleaf" : "limestone", 0.2);
    }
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
