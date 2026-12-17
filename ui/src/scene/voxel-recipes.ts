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
  observatorio: { x: 18, z: 15, depth: 18, taperX: 0.79, taperZ: 0.66, lean: -1 },
  estudio: { x: 7, z: 6, depth: 7, taperX: 0.65, taperZ: 0.55, lean: -1 },
  taller: { x: 9, z: 5, depth: 6, taperX: 1, taperZ: 0.44, lean: 1 },
  banco: { x: 7, z: 8, depth: 6, taperX: 0.63, taperZ: 0.64, lean: 0 },
  radar: { x: 5, z: 6, depth: 12, taperX: 0.3, taperZ: 0.42, lean: -1 },
  archivo: { x: 9, z: 7, depth: 8, taperX: 0.81, taperZ: 0.61, lean: 1 },
  puesto: { x: 6, z: 9, depth: 10, taperX: 0.42, taperZ: 0.64, lean: 0 },
  refugio: { x: 6, z: 6, depth: 7, taperX: 0.54, taperZ: 0.6, lean: 1 },
} as const;

const biomes: Record<RecipeId, { cap: VoxelKind; soil: VoxelKind; strata: readonly VoxelKind[] }> = {
  observatorio: { cap: "grass", soil: "earth", strata: ["slate", "shale", "limestone"] },
  estudio: { cap: "sandstone", soil: "sandstone", strata: ["terracotta", "sandstone", "limestone"] },
  taller: { cap: "shale", soil: "slate", strata: ["slate", "shale", "limestone"] },
  banco: { cap: "terracotta", soil: "sandstone", strata: ["terracotta", "sandstone", "shale"] },
  radar: { cap: "snow", soil: "slate", strata: ["slate", "shale", "limestone"] },
  archivo: { cap: "grass", soil: "earth", strata: ["shale", "earth", "limestone"] },
  puesto: { cap: "moss", soil: "earth", strata: ["slate", "shale", "earth"] },
  refugio: { cap: "grass", soil: "earth", strata: ["shale", "limestone", "slate"] },
};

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
  const biome = biomes[id];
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
  const fir = (x: number, z: number, base: number, height: number, snowy = false) => {
    beam(x, z, base, base + height - 1, "oak");
    for (let y = 2; y < height; y++) {
      const spread = Math.floor((height - y) / 2);
      for (let dx = -spread; dx <= spread; dx++) for (let dz = -spread; dz <= spread; dz++) {
        if (Math.abs(dx) + Math.abs(dz) > spread || !rockFootprint(x + dx, z + dz, 0)) continue;
        put(x + dx, base + y, z + dz, snowy && (dx + dz + y) % 3 === 0 ? "snow" : "pine", y % 2 ? 1 : 0.78);
      }
    }
    put(x, base + height, z, snowy ? "snow" : "pine");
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
      const stone = biome.strata[seam < 3 ? 0 : seam < 7 ? 1 : 2];
      const kind = d === 0 ? biome.cap : d <= 2 ? biome.soil : stone;
      put(x, -d, z, kind, d > 2 && noise(x, z + d) < 5 ? 0.78 : undefined);
    }
  }

  // Only the castle and the woodland watchpost have exposed springs.
  if (main) spring(6, 15, 2, 16);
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
    slab(-2, 2, 0, 10, 15, "limestone");
    // Terraced gardens frame the entrance and leave the central stair open.
    for (const side of [-1, 1]) {
      for (let course = 0; course < 3; course++) {
        const inner = 4 + course, outer = 12 - course;
        const left = side < 0 ? -outer : inner;
        const right = side < 0 ? -inner : outer;
        const front = 10 - course;
        // Keep clear of the spring outlet on the east terrace.
        slab(left, right, course + 1, 7, front, course === 0 ? "shale" : "grass");
        for (let x = left; x <= right; x += 2) {
          put(x, course + 1, front, course === 1 ? "limestone" : "moss");
        }
      }
      broadTree(side * 13, 2, 1, -side, side < 0 ? "leaves" : "goldleaf");
      lamp(side * 3, 12, 1);
      slab(side < 0 ? -16 : 12, side < 0 ? -12 : 16, 1, -2, 0, "earth");
      slab(side < 0 ? -16 : 12, side < 0 ? -12 : 16, 2, -2, 0, "grass");
      trailVines(side * 16, 4, 10, -side);
    }

    for (let y = 2; y <= 7; y++) {
      for (let x = -9; x <= 9; x++) {
        const gateWidth = y < 5 ? 2 : y < 7 ? 1 : 0;
        if (Math.abs(x) > gateWidth) put(x, y, 7, y === 2 || y === 7 ? "shale" : "limestone");
      }
      for (let z = -7; z <= 6; z++) {
        put(9, y, z, y === 3 || y === 7 ? "shale" : "limestone", z % 4 === 0 && y === 5 ? 0.78 : undefined);
        put(-9, y, z, y === 2 ? "shale" : "limestone");
      }
      for (let x = -9; x <= 9; x++) put(x, y, -8, y === 7 ? "shale" : "limestone");
    }
    for (let x = -8; x <= 8; x += 2) {
      put(x, 8, 7, "limestone");
      put(x, 8, -8, "limestone");
    }
    for (let z = -6; z < 7; z += 2) {
      put(9, 8, z, "limestone");
      put(-9, 8, z, "limestone");
    }
    for (const side of [-1, 1]) {
      for (let y = 2; y <= 8; y++) {
        const x = side * (y < 5 ? 3 : y < 7 ? 2 : y < 8 ? 1 : 0);
        put(x, y, 8, "limestone");
        if (y < 7) put(x + side, y, 8, "shale");
      }
      put(side * 4, 4, 9, "lantern");
    }
    for (const z of [-4, -1, 2, 5]) {
      for (const side of [-1, 1]) {
        beam(side * 10, z, 2, 5, "limestone");
        put(side * 11, 2, z, "shale");
        put(side * 10, 6, z, "shale");
      }
    }

    // Asymmetric curtain towers leave the roofline stepped across the whole island.
    tower(-7, 6, 2, 12, 5, "slate");
    tower(8, 4, 2, 14, 8, "copper");
    tower(6, -6, 3, 21, 11, "slate");
    tower(-7, -6, 2, 24, 10, "slate");

    // Lower palace wings frame the keep instead of competing with its tallest spire.
    palaceWing(-12, 4, 7, "copper");
    palaceWing(12, 3, 5, "slate");
    for (let stage = 0; stage < 3; stage++) {
      const front = 14 - stage * 2;
      slab(-4 + stage, 4 - stage, stage, front - 1, front, "limestone");
      for (const side of [-1, 1]) {
        const edge = side > 0 && stage === 0 ? 4 : side * (5 - stage);
        put(edge, stage, front, "shale");
        put(edge, stage + 1, front, "sandstone");
      }
    }
    for (const x of [-12, -7, 10, 15]) {
      const front = Math.abs(x) === 15 ? 10 : 12;
      for (let y = -6; y <= -1; y++) {
        const retreat = Math.floor((-y - 1) / 2);
        const z = front - retreat;
        put(x, y, z, y % 3 === 0 ? "shale" : "limestone");
        if (y >= -3) put(x + 1, y, z, "sandstone");
      }
      trailVines(x - 1, front - 1, 7, x < 0 ? 1 : -1);
    }

    // A long nave, steep gable and tall window make the keep visible through the gate court.
    for (let y = 3; y <= 14; y++) {
      wall(-4, 4, -8, 1, y, y === 3 || y === 13 ? "shale" : "limestone");
      for (const side of [-1, 1]) for (const z of [-6, -3, 0]) {
        const glass = y >= 8 && y <= 11;
        if (glass) put(side * 4, y, z, y === 8 ? "darkwindow" : "glazed");
        if (y <= 8) put(side * (y < 6 ? 5 : 4), y, z + 1, "shale");
      }
    }
    for (let y = 9; y <= 17; y++) {
      const width = y < 14 ? 2 : y < 16 ? 1 : 0;
      for (let x = -width; x <= width; x++) put(x, y, 2, "glazed");
      put(-width - 1, y, 2, "shale");
      put(width + 1, y, 2, "shale");
    }
    for (let x = -5; x <= 5; x++) {
      const y = 24 - Math.abs(x) * 2;
      for (let z = -9; z <= 1; z++) {
        put(x, y, z, "slate");
        put(x, y - 1, z, z === 1 ? "limestone" : "slate");
        if (z === 1 || z === -8) beam(x, z, 15, y - 2, "limestone");
      }
    }
    for (let z = -9; z <= 1; z += 2) put(0, 25, z, "copper");
    tower(-1, -5, 3, 31, 12, "copper");
    slab(-1, 3, 28, -4, -2, "shale");
    for (const x of [-1, 3]) for (const z of [-4, -2]) put(x, 29, z, "limestone");
    beam(1, -3, 29, 31, "copper");
    for (let i = 0; i < 4; i++) put(1 + i, 31 + Math.floor(i / 2), -3, i === 3 ? "glazed" : "wire");
    detail(4.4, 32, -3, "copper", 0.61);

    broadTree(-5, 1, 3, -1, "leaves");
    tree(5, 3, 3, true);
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
    for (const [x, y, fromZ] of [[-6, -3, 14], [-4, -4, 12], [9, -4, 12], [5, -5, 12], [8, -6, 11]]) {
      for (let z = fromZ; z >= fromZ - 5; z--) {
        const cliff = blocks.get(`${x},${y},${z}`);
        if (cliff?.kind === "shale" || cliff?.kind === "slate" || cliff?.kind === "limestone") {
          detail(x + 0.12, y + 0.12, z + 0.5, "moss", 0.44);
          break;
        }
      }
    }

    function palaceWing(cx: number, cz: number, roofHeight: number, roof: VoxelKind): void {
      const left = cx - 4, right = cx + 4;
      const back = cz - 4, front = cz + 4;
      slab(left - 1, right + 1, 1, back - 1, front + 2, "shale");
      slab(left, right, 2, back, front + 1, "limestone");
      for (let y = 3; y < roofHeight; y++) {
        wall(left, right, back, front - 2, y, "sandstone");
        for (let x = left + 2; x < right; x += 2) {
          put(x, y, front - 2, y === 3 ? "shale" : "window");
        }
        for (let z = back + 1; z < front - 2; z += 2) {
          put(right, y, z, y === 3 ? "shale" : "window");
        }
      }
      // Columns stand in front of recessed glowing bays on both camera-facing sides.
      for (let x = left; x <= right; x += 2) {
        beam(x, front, 3, roofHeight - 1, "limestone");
        put(x, 3, front + 1, "sandstone");
        put(x, roofHeight, front, "limestone");
        if (x < right) {
          put(x + 1, roofHeight - 1, front, "sandstone");
          put(x + 1, roofHeight - 2, front - 1, "lantern");
        }
      }
      for (let z = back; z <= front; z += 2) {
        beam(right + 1, z, 3, roofHeight - 1, "limestone");
        if (z < front) put(right, roofHeight - 2, z + 1, "lantern");
      }
      slab(left - 1, right + 1, roofHeight, back - 1, front + 1, "limestone");
      for (let step = 0; step < 4; step++) {
        const inset = step === 3 ? 3 : step;
        const y = roofHeight + step + 1;
        wall(left + inset, right - inset, back + inset, front - inset, y, roof);
        for (const side of [-1, 1]) {
          put(cx + side * (4 - inset), y, cz, "copper");
          put(cx, y, cz + side * (4 - inset), "copper");
        }
      }
      put(cx, roofHeight + 5, cz, "lantern");
    }

    function tower(x: number, z: number, r: number, top: number, rise: number, roof: VoxelKind): void {
      for (let y = 2; y < top; y++) {
        for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r || Math.abs(dx) + Math.abs(dz) > r * 2 - 1) continue;
          const slot = y > 4 && (y % 5 === 2 || y % 5 === 3)
            && (dx === 0 || dz === 0) && (dx > 0 || dz > 0);
          const belt = y === 2 || y >= top - 3 || y % 5 === 0;
          put(x + dx, y, z + dz, slot ? (y % 5 === 2 ? "window" : "glazed") : belt ? "shale" : "limestone");
        }
      }
      slab(x - r, x + r, top - 2, z - r, z + r, "shale");
      for (const side of [-1, 1]) {
        for (const offset of [-r + 1, r - 1]) {
          beam(x + offset, z + side * (r + 1), 3, top - 4, "limestone");
          beam(x + side * (r + 1), z + offset, 3, top - 4, "limestone");
        }
      }
      for (let i = -r; i <= r; i += 2) {
        put(x + i, top, z - r, "limestone"); put(x + i, top, z + r, "limestone");
        put(x - r, top, z + i, "limestone"); put(x + r, top, z + i, "limestone");
      }
      for (let i = 0; i < rise; i++) {
        const width = Math.floor(r * (1 - i / rise));
        wall(x - width, x + width, z - width, z + width, top + i, roof);
        if (width > 0 && i % 3 === 0) {
          put(x, top + i, z + width + 1, "copper");
          put(x + width + 1, top + i, z, "copper");
        }
      }
      put(x, top + rise, z, "wire");
      put(x, top + rise + 1, z, roof === "copper" ? "lantern" : "wire");
    }
  } else {
    slab(-3, 3, 1, -3, 2, id === "banco" ? "slate" : "shale");
    switch (id) {
      case "estudio":
        // Open classical ruins on sandstone, with a surviving pediment and fractured side aisle.
        slab(-4, 4, 1, -4, 3, "sandstone");
        slab(-3, 3, 2, -3, 2, "limestone");
        for (const [x, z, top] of [[-3, 2, 7], [-1, 2, 7], [1, 2, 7], [3, 2, 7], [-3, -2, 7], [3, -2, 4]]) {
          put(x, 3, z, "sandstone");
          beam(x, z, 4, top, "limestone");
          detail(x, top + 0.4, z, "sandstone", 0.72);
        }
        slab(-4, 4, 8, 1, 2, "sandstone");
        for (let y = 9; y <= 12; y++) slab(y - 12, 12 - y, y, 1, 2, y % 2 ? "limestone" : "terracotta");
        slab(-4, -2, 8, -3, 0, "limestone");
        for (let x = -3; x <= -1; x++) for (let z = -3; z <= 1; z++) {
          if ((x + z) % 2 === 0) put(x, 2, z, "terracotta");
        }
        for (const [x, z] of [[-5, 2], [4, 3], [5, -2], [-5, -3]]) {
          put(x, 0, z, "moss");
          detail(x, 0.68, z, "limestone", 0.34);
        }
        tree(-5, -1, 1, true);
        fir(5, -3, 1, 5);
        trailVines(-4, -3, 4, 1);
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
        // The quarry is cut in steps, with exposed pale bands, ore and a timber crane.
        for (let step = 0; step < 4; step++) {
          slab(-8 + step, -7 + step, step, -2, 3 - step, step === 2 ? "limestone" : "slate");
        }
        for (const z of [-1, 1, 3]) detail(-7 + (z === 1 ? 1 : 0), 1.2, z, "copper", 0.48);
        beam(-5, -2, 2, 7, "oak");
        slab(-8, -4, 7, -2, -2, "oak");
        beam(-8, -2, 4, 6, "wire");
        put(-8, 3, -2, "limestone");
        slab(4, 8, 0, 3, 3, "sandstone");
        break;
      case "banco":
        // Pools sit below the boardwalk. Reeds and rocky banks frame the testing pavilion.
        for (const side of [-1, 1]) {
          const left = side < 0 ? -5 : 2;
          const right = side < 0 ? -2 : 5;
          slab(left, right, 0, -5, -2, "water");
          for (const x of [left, right]) {
            put(x, 0, -5, "moss");
            detail(x, 0.7, -4.8, "pine", 0.36);
            detail(x, 0.98, -4.8, "goldleaf", 0.22);
          }
        }
        slab(-1, 1, 1, -7, -3, "oak");
        for (const z of [-6, -4]) for (const x of [-1, 1]) put(x, 0, z, "oak");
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
        for (const side of [-1, 1]) {
          for (let course = 0; course < 3; course++) {
            slab(side < 0 ? -7 : 4 + course, side < 0 ? -4 - course : 7, course + 1, 1, 4 - course, course % 2 ? "sandstone" : "terracotta");
          }
          detail(side * 5, 1, 5, "pine", 0.42);
          detail(side * 5, 1.39, 5, "moss", 0.37);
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
        slab(-4, -3, 3, -2, 0, "snow");
        slab(2, 4, 1, 2, 3, "snow");
        fir(-3, 3, 1, 4, true);
        fir(3, -3, 1, 5, true);
        fir(-3, -4, 1, 3, true);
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
        broadTree(-5, 3, 1, 1, "goldleaf");
        for (const [x, z] of [[-5, 4], [-2, 4], [2, 4], [5, 1], [7, 1]]) {
          put(x, 0, z, "goldleaf", 0.79);
          detail(x, 0.57, z, "goldleaf", 0.26);
        }
        break;
      case "puesto":
        for (const x of [-2, 2]) for (const z of [-2, 1]) beam(x, z, 2, 6, "oak");
        slab(-2, 2, 5, -2, 1, "oak");
        for (let y = 6; y <= 7; y++) wall(-2, 2, -2, 1, y, "pine", y === 7);
        peak(8, 2, "pine");
        put(2, 6, 2, "lantern");
        fir(-4, 0, 1, 7);
        fir(-3, -5, 1, 6);
        fir(-2, 4, 1, 6);
        fir(3, 4, 1, 7);
        slab(2, 5, 1, -6, -3, "earth");
        slab(2, 5, 2, -6, -3, "grass");
        slab(3, 5, 3, -6, -4, "grass");
        fir(4, -5, 4, 6);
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
