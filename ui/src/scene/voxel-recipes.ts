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
  halfX: number;
  halfZ: number;
}

// Each district has a different footprint, taper, and direction of its cliff face.
const terrainProfiles = {
  observatorio: { x: 14, z: 12, depth: 16, taperX: 0.67, taperZ: 0.59, lean: -1 },
  estudio: { x: 7, z: 6, depth: 7, taperX: 0.65, taperZ: 0.55, lean: -1 },
  taller: { x: 9, z: 5, depth: 6, taperX: 1, taperZ: 0.44, lean: 1 },
  banco: { x: 7, z: 8, depth: 6, taperX: 0.63, taperZ: 0.64, lean: 0 },
  radar: { x: 5, z: 6, depth: 12, taperX: 0.3, taperZ: 0.42, lean: -1 },
  archivo: { x: 9, z: 7, depth: 8, taperX: 0.81, taperZ: 0.61, lean: 1 },
  puesto: { x: 6, z: 9, depth: 10, taperX: 0.42, taperZ: 0.64, lean: 0 },
  refugio: { x: 6, z: 6, depth: 7, taperX: 0.54, taperZ: 0.6, lean: 1 },
} as const;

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
  const profile = terrainProfiles[id];
  const radius = Math.max(profile.x, profile.z);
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

  function rockFootprint(x: number, z: number, depth: number): boolean {
    const rx = profile.x - Math.floor(depth * profile.taperX);
    const rz = profile.z - Math.floor(depth * profile.taperZ);
    const lean = Math.floor(depth / 5) * profile.lean;
    const ax = Math.abs(x - lean), az = Math.abs(z + Math.floor(depth / 8));
    const edge = ax / rx + az / rz;
    return ax <= rx && az <= rz && edge <= 1.52 + (noise(x, z) % 3 - 1) * 0.045;
  }

  for (let d = 0; d <= profile.depth; d++) {
    for (let x = -profile.x; x <= profile.x; x++) for (let z = -profile.z; z <= profile.z; z++) {
      if (!rockFootprint(x, z, d)) continue;
      const inside = rockFootprint(x - 1, z, d) && rockFootprint(x + 1, z, d)
        && rockFootprint(x, z - 1, d) && rockFootprint(x, z + 1, d);
      if (d > 2 && d < profile.depth && inside && rockFootprint(x, z, d - 1) && rockFootprint(x, z, d + 1)) continue;
      const seam = (d + noise(Math.floor(x / 3), Math.floor(z / 3)) % 3) % 10;
      const kind = d === 0 ? "grass" : d <= 2 ? "earth" : seam < 3 ? "slate" : seam < 7 ? "shale" : "limestone";
      put(x, -d, z, kind, d > 2 && noise(x, z + d) < 5 ? 0.78 : undefined);
    }
  }

  // Only the castle and the woodland watchpost have exposed springs.
  if (main) spring(6, 12, 2, 13);
  else if (id === "puesto") spring(0, 9, 1, 8);

  function spring(x: number, edge: number, width: number, depth: number): void {
    slab(x - 1, x + width, 0, edge - 3, edge - 1, "water");
    slab(x, x + width - 1, 0, edge, edge, "water");
    for (let w = 0; w < width; w++) {
      for (let d = 1; d <= depth; d++) {
        const kind = d === depth ? "mistTail" : d === depth - 1 ? "mistBlend" : d === depth - 2 ? "mistWater" : "water";
        put(x + w, -d, edge, kind);
      }
      detail(x + w, 0.47, edge - 0.1, "foam", 0.32);
    }
    for (const bank of [x - 2, x + width + 1]) {
      put(bank, 0, edge - 2, "shale");
      put(bank, 1, edge - 3, "moss");
    }
  }

  for (let x = -1; x <= 1; x++) for (let z = 2; z <= profile.z; z++) put(x, 0, z, z % 2 ? "limestone" : "shale");
  lamp(-3, profile.z - 2, 1); lamp(2, profile.z - 3, 1);
  if (main) {
    // The gate and east curtain face the fixed camera. Interior roofs stay below the keep.
    slab(-9, 9, 1, -8, 7, "shale");
    slab(-8, 8, 2, -7, 6, "limestone");
    slab(-6, 6, 2, -3, 6, "grass");
    slab(-1, 1, 2, -6, 7, "shale");
    slab(-1, 1, 1, 8, 9, "shale");
    slab(-1, 1, 0, 10, 11, "limestone");

    for (let y = 2; y <= 6; y++) {
      for (let x = -9; x <= 9; x++) {
        const gate = Math.abs(x) <= 1 && y <= 5 || x === 0 && y === 6;
        if (!gate) put(x, y, 7, y === 2 || y === 6 ? "shale" : "limestone");
      }
      for (let z = -7; z <= 6; z++) {
        put(9, y, z, y === 3 || y === 6 ? "shale" : "limestone", z % 4 === 0 && y === 5 ? 0.78 : undefined);
        put(-9, y, z, y === 2 ? "shale" : "limestone");
      }
      for (let x = -9; x <= 9; x++) put(x, y, -8, y === 6 ? "shale" : "limestone");
    }
    for (let x = -8; x <= 8; x += 2) {
      put(x, 7, 7, "limestone");
      put(x, 7, -8, "limestone");
    }
    for (let z = -6; z < 7; z += 2) {
      put(9, 7, z, "limestone");
      put(-9, 7, z, "limestone");
    }
    for (const x of [-2, 2]) {
      for (let y = 2; y <= 5; y++) put(x, y, 8, "shale");
      put(x, 4, 9, "lantern");
      put(x / 2, 5, 8, "shale");
    }
    put(0, 6, 8, "shale");
    for (const z of [-2, 2, 5]) {
      put(10, 2, z, "shale");
      beam(10, z, 3, 5, "limestone");
      put(10, 5, z, "shale");
    }

    // Asymmetric curtain towers leave the roofline stepped across the whole island.
    tower(-7, 6, 2, 11, "copper");
    tower(8, 4, 2, 15, "slate");
    tower(6, -6, 2, 13, "copper");
    tower(-7, -6, 2, 13, "slate");
    tower(-1, -5, 3, 21, "copper");

    // The keep's smaller observation platform and instrument can be read above the roofs.
    slab(-3, 1, 22, -7, -3, "slate");
    for (let y = 23; y <= 25; y++) wall(-2, 0, -6, -4, y, "copper", y === 24);
    slab(-3, 1, 26, -7, -3, "copper");
    slab(-2, 0, 27, -6, -4, "slate");
    for (let x = -1; x <= 2; x++) put(x, 27 + Math.ceil((x + 1) / 2), -4, x === 2 ? "window" : "wire");
    beam(-1, -6, 28, 30, "copper");
    put(-1, 31, -6, "lantern");

    broadTree(-5, 1, 3, -1, "leaves");
    tree(5, -1, 3, true);
    tree(-9, 2, 1);
    broadTree(8, -9, 1, 1, "goldleaf");
    for (const [x, z] of [[-4, 4], [3, 4], [4, 0], [7, -2], [-4, -2]]) {
      put(x, 2, z, "moss");
      detail(x - 0.24, 2.65, z + 0.2, "pine", 0.29);
      detail(x - 0.24, 2.88, z + 0.2, noise(x, z) % 2 ? "goldleaf" : "limestone", 0.2);
    }
    lamp(-2, 4, 3); lamp(2, -2, 3); lamp(4, 8, 1);
    trailVines(-9, 9, 8, 1);
    trailVines(12, 3, 9, -1);
    trailVines(9, 8, 6, -1);
    trailVines(11, -6, 6, -1);
    for (const [x, y, fromZ] of [[-6, -3, 11], [-4, -4, 9], [9, -4, 9], [5, -5, 9], [8, -6, 8]]) {
      for (let z = fromZ; z >= fromZ - 5; z--) {
        const cliff = blocks.get(`${x},${y},${z}`);
        if (cliff?.kind === "shale" || cliff?.kind === "slate" || cliff?.kind === "limestone") {
          detail(x + 0.12, y + 0.12, z + 0.5, "moss", 0.44);
          break;
        }
      }
    }

    function tower(x: number, z: number, r: number, top: number, roof: VoxelKind): void {
      for (let y = 2; y < top; y++) {
        for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r || Math.abs(dx) + Math.abs(dz) > r * 2 - 1) continue;
          const slot = y > 4 && (y % 5 === 2 || y % 5 === 3)
            && (dx === 0 || dz === 0) && (dx > 0 || dz > 0);
          const belt = y === 2 || y === top - 2 || y % 5 === 0;
          put(x + dx, y, z + dz, slot ? (y % 5 === 2 ? "window" : "darkwindow") : belt ? "shale" : "limestone");
        }
      }
      slab(x - r, x + r, top - 1, z - r, z + r, "slate");
      for (let i = -r; i <= r; i += 2) {
        put(x + i, top, z - r, "limestone"); put(x + i, top, z + r, "limestone");
        put(x - r, top, z + i, "limestone"); put(x + r, top, z + i, "limestone");
      }
      for (let i = 0; i < r; i++) {
        const inset = r - i - 1;
        slab(x - inset, x + inset, top + i, z - inset, z + inset, roof);
      }
      if (r === 2) put(x, top + 2, z, "wire");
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
        slab(-6, -3, 1, 2, 4, "earth");
        slab(-6, -4, 2, 2, 3, "grass");
        slab(-6, -5, 3, 2, 2, "grass");
        put(-4, 2, 4, "limestone");
        lamp(1, 4, 1);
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
        slab(4, 7, 1, -1, 2, "shale");
        slab(5, 8, 1, 0, 1, "oak");
        for (const x of [5, 7]) {
          beam(x, 1, 2, 3, "oak");
          put(x, 2, 2, "oak");
        }
        slab(-7, -4, 1, -2, 1, "slate");
        slab(-6, -4, 2, -1, 0, "shale");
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
        slab(-4, 4, 1, 3, 4, "limestone");
        slab(-2, 2, 1, 5, 6, "slate");
        for (const x of [-4, 4]) {
          beam(x, 4, 2, 3, "copper");
          put(x, 4, 4, "lantern");
        }
        break;
      case "radar":
        slab(-2, 2, 2, -2, 2, "slate");
        for (let y = 3; y <= 6; y++) wall(-1, 1, -1, 1, y, "limestone", y === 4);
        slab(-2, 2, 7, -1, 1, "slate");
        for (let x = -3; x <= 3; x++) put(x, 8 + Math.abs(x), -1, "wire");
        put(0, 9, 0, "lantern");
        slab(-4, -3, 1, -3, 1, "slate");
        slab(-4, -3, 2, -2, 0, "shale");
        slab(-3, -3, 3, -1, -1, "slate");
        slab(3, 4, 1, 0, 2, "shale");
        beam(4, 1, 2, 3, "slate");
        break;
      case "archivo":
        for (let y = 2; y <= 5; y++) wall(-3, 3, -2, 1, y, "oak", y === 4);
        for (let x = -3; x <= 3; x += 2) beam(x, 2, 2, 5, "limestone");
        slab(-4, 4, 6, -3, 2, "limestone");
        slab(-3, 3, 7, -2, 1, "oak");
        slab(-2, 2, 8, -1, 0, "goldleaf");
        tree(-3, 3, 1, true);
        slab(4, 7, 1, -4, 3, "grass");
        slab(5, 7, 2, -3, 1, "grass");
        broadTree(6, -2, 3, 1, "goldleaf");
        tree(5, 3, 2, true);
        tree(-6, -3, 1, true);
        break;
      case "puesto":
        for (const x of [-2, 2]) for (const z of [-2, 1]) beam(x, z, 2, 6, "oak");
        slab(-2, 2, 5, -2, 1, "oak");
        for (let y = 6; y <= 7; y++) wall(-2, 2, -2, 1, y, "pine", y === 7);
        peak(8, 2, "pine");
        put(2, 6, 2, "lantern");
        tree(-4, 0, 1);
        slab(2, 5, 1, -6, -3, "earth");
        slab(2, 5, 2, -6, -3, "grass");
        slab(3, 5, 3, -6, -4, "grass");
        tree(4, -5, 4);
        trailVines(4, 6, 5, -1);
        break;
      case "refugio":
        for (let y = 2; y <= 4; y++) wall(-2, 2, -2, 1, y, "limestone", y === 3);
        peak(5, 2, "oak");
        tree(-3, 2, 1);
        tree(3, -3, 1, true);
        break;
    }
  }
  const ordered = [...blocks.values()].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
  let halfX = 0, halfZ = 0, bottom = Infinity, top = -Infinity;
  for (const { x, y, z, size = 1 } of ordered) {
    const half = size / 2;
    halfX = Math.max(halfX, Math.abs(x) + half);
    halfZ = Math.max(halfZ, Math.abs(z) + half);
    bottom = Math.min(bottom, y - half);
    top = Math.max(top, y + half);
  }
  return { id, blocks: ordered, radius: Math.max(halfX, halfZ), bottom, top, halfX, halfZ };
}
