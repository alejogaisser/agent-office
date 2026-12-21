import type { VoxelKind } from "./voxel-materials";

export interface Block {
  x: number;
  y: number;
  z: number;
  kind: VoxelKind;
  size?: number;
  shade?: number;
}

export type RecipeId = "observatorio" | "estudio" | "taller" | "banco" | "radar" | "archivo" | "puesto" | "refugio" | "plaza";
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
// Main (observatorio) is a monumental citadel; satellite islands sit well apart.
const terrainProfiles = {
  observatorio: { x: 35, z: 30, depth: 36, taperX: 0.78, taperZ: 0.68, lean: -1 },
  estudio: { x: 9, z: 8, depth: 9, taperX: 0.65, taperZ: 0.58, lean: -1 },
  taller: { x: 9, z: 7, depth: 8, taperX: 0.78, taperZ: 0.52, lean: 1 },
  banco: { x: 8, z: 8, depth: 7, taperX: 0.63, taperZ: 0.64, lean: 0 },
  radar: { x: 7, z: 7, depth: 12, taperX: 0.40, taperZ: 0.46, lean: -1 },
  archivo: { x: 9, z: 8, depth: 9, taperX: 0.72, taperZ: 0.60, lean: 1 },
  puesto: { x: 7, z: 9, depth: 10, taperX: 0.48, taperZ: 0.64, lean: 0 },
  refugio: { x: 7, z: 7, depth: 8, taperX: 0.54, taperZ: 0.60, lean: 1 },
  plaza: { x: 6, z: 6, depth: 6, taperX: 0.55, taperZ: 0.55, lean: 0 },
} as const;

/** The team hub ("nudo"): a baked plaza island, never picked by `recipeId` (the scene assigns it to hub islands). */
export const HUB_RECIPE: RecipeId = "plaza";

export const recipeIds = Object.keys(terrainProfiles) as RecipeId[];

const biomes: Record<RecipeId, { cap: VoxelKind; soil: VoxelKind; strata: readonly VoxelKind[] }> = {
  observatorio: { cap: "grass", soil: "earth", strata: ["slate", "shale", "limestone"] },
  estudio: { cap: "grass", soil: "earth", strata: ["sandstone", "shale", "limestone"] },
  taller: { cap: "shale", soil: "slate", strata: ["slate", "shale", "limestone"] },
  banco: { cap: "grass", soil: "earth", strata: ["terracotta", "sandstone", "shale"] },
  radar: { cap: "snow", soil: "slate", strata: ["slate", "shale", "limestone"] },
  archivo: { cap: "grass", soil: "earth", strata: ["shale", "earth", "limestone"] },
  puesto: { cap: "moss", soil: "earth", strata: ["slate", "shale", "earth"] },
  refugio: { cap: "grass", soil: "earth", strata: ["shale", "limestone", "slate"] },
  plaza: { cap: "grass", soil: "earth", strata: ["limestone", "shale", "limestone"] },
};

export function recipeId(role: string, main: boolean): RecipeId {
  if (main) return "observatorio";
  const key = role.toLowerCase();
  if (/architect|^plan$/.test(key)) return "estudio";
  if (/tester|test-|qa/.test(key)) return "banco";
  if (/engineer|programmer|coder/.test(key)) return "taller";
  if (/debug|security/.test(key)) return "radar";
  if (/docs|writer|memory/.test(key)) return "archivo";
  if (/explore|scout|discovery|research/.test(key)) return "puesto";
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
  const tree = (x: number, z: number, y: number, leaf: VoxelKind = "leaves") => {
    beam(x, z, y, y + 2, "oak");
    slab(x - 1, x + 1, y + 3, z - 1, z + 1, leaf);
    slab(x - 1, x + 1, y + 2, z - 1, z + 1, leaf === "leaves" ? "pine" : leaf);
    slab(x, x, y + 4, z - 1, z + 1, leaf);
  };
  const lamp = (x: number, z: number, y: number) => {
    put(x, y, z, "oak");
    put(x, y + 1, z, "lantern");
  };
  const peak = (n: number, outer: number, kind: VoxelKind, offset = 0) => {
    for (let i = 0; i <= outer; i++) slab(-outer + i, outer - i, n + i, -outer + i + offset, outer - i + offset, kind);
  };
  const banner = (x: number, topY: number, z: number, height: number) => {
    put(x, topY, z, "gold");
    for (let i = 1; i <= height; i++) {
      put(x, topY - i, z, i === height ? "gold" : "crimson");
    }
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
          put(cx + dx, cy - 1, cz + dz, leaf === "cherry" ? "cherry" : "pine", 0.85);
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
    if (rx <= 0 || rz <= 0) return false;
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

  function spring(x: number, edge: number, width: number, depth: number): void {
    slab(x - 1, x + width, 0, edge - 4, edge - 1, "water");
    slab(x, x + width - 1, 0, edge, edge, "water");
    for (let w = 0; w < width; w++) {
      for (let d = 1; d <= depth; d++) {
        const kind = d === depth ? "mistTail" : d === depth - 1 ? "mistBlend" : d === depth - 2 ? "mistWater" : "water";
        put(x + w, -d, edge, kind);
      }
      detail(x + w, 0.47, edge - 0.1, "foam", 0.36);
    }
    for (const bank of [x - 2, x + width + 1]) {
      put(bank, 0, edge - 2, "shale");
      put(bank, 1, edge - 3, "moss");
    }
  }

  if (main) {
    // Helper for authentic Minecraft Stone Brick family weathering:
    // mossy near base/water, occasional cracked stone bricks, clean stone bricks elsewhere.
    const masonry = (x: number, y: number, z: number): VoxelKind => {
      const h = noise(x + y * 3, z - y * 2);
      if (y <= 5 && h < 4) return "mossy";
      if (h === 7 || h === 13) return "cracked";
      return "shale";
    };

    // Front fountain terrace & two wide cascading waterfalls.
    slab(-15, -6, 1, 16, 25, "smoothstone");
    slab(-14, -7, 1, 17, 24, "water");
    beam(-11, 20, 1, 4, "chiseled");
    put(-11, 5, 20, "foam");
    spring(-12, 27, 4, 30);
    spring(11, 25, 3, 28);

    // Arched cobblestone & stone-brick undercroft / vaults carved into the upper front cliff face.
    for (let x = -18; x <= 18; x += 4) {
      if (Math.abs(x) < 4) continue;
      for (let y = -6; y <= -1; y++) {
        put(x - 1, y, 25, y === -1 ? "chiseled" : "cobble");
        put(x + 1, y, 25, y === -1 ? "chiseled" : "cobble");
        put(x, y, 25, y >= -3 ? "lantern" : "slate");
      }
    }

    // Grand central stair & multi-tiered plaza.
    for (let x = -3; x <= 3; x++) for (let z = 8; z <= 28; z++) put(x, 0, z, z % 2 ? "smoothstone" : "shale");
    for (let stage = 0; stage < 4; stage++) {
      const front = 25 - stage * 2;
      slab(-5 + stage, 5 - stage, stage, front - 1, front, stage === 3 ? "chiseled" : "smoothstone");
    }
    lamp(-4, 26, 1); lamp(4, 26, 1);
    lamp(-5, 21, 2); lamp(5, 21, 2);
    lamp(-5, 16, 3); lamp(5, 16, 3);

    // Hanging crimson & gold banners protruding from the front cliff edge.
    for (const [bx, bz] of [[-6, 28], [6, 28], [17, 23], [-18, 22], [24, 15], [-25, 15]]) {
      put(bx, 1, bz - 1, "chiseled");
      banner(bx, 1, bz, 9);
    }

    // Massive stepped citadel base & outer curtain wall in Stone Brick family.
    slab(-18, 18, 1, -18, 15, "cobble");
    slab(-17, 17, 2, -17, 14, "shale");
    slab(-14, 14, 2, -12, 12, "grass");
    slab(-3, 3, 2, -14, 16, "smoothstone");
    slab(-14, 14, 3, -14, 12, "shale");
    slab(-13, 13, 4, -13, 11, "smoothstone");

    // Outer gothic curtain wall & grand pointed gatehouse.
    for (let y = 3; y <= 11; y++) {
      const trim = y === 3 || y === 11;
      for (let x = -16; x <= 16; x++) {
        const gateWidth = y < 7 ? 3 : y < 10 ? 2 : 0;
        if (Math.abs(x) > gateWidth) put(x, y, 13, trim ? "chiseled" : masonry(x, y, 13));
      }
      for (let z = -15; z <= 12; z++) {
        put(16, y, z, trim ? "chiseled" : masonry(16, y, z));
        put(-16, y, z, trim ? "chiseled" : masonry(-16, y, z));
      }
      for (let x = -16; x <= 16; x++) put(x, y, -16, y === 11 ? "chiseled" : masonry(x, y, -16));
    }
    for (let x = -15; x <= 15; x += 2) { put(x, 12, 13, "smoothstone"); put(x, 12, -16, "smoothstone"); }
    for (let z = -15; z <= 12; z += 2) { put(16, 12, z, "smoothstone"); put(-16, 12, z, "smoothstone"); }
    for (const side of [-1, 1]) {
      put(side * 5, 7, 14, "lantern");
      put(side * 9, 7, 14, "window");
      put(side * 13, 7, 14, "window");
    }

    // Grand Multi-Tier Stone Brick Roman Colosseum (left wing, much larger r=11, height=16).
    colosseum(-21, 3, 11, 16);

    // Greek Temple Portico (front-right wing) in Quartz/Limestone + Smooth Stone.
    greekTemple(20, 13, 6, 13);

    // Rear-right Domed Palace / Rotunda Wing in Stone Brick + Copper Dome.
    rotunda(20, -10, 6, 15);

    // Classical Stone & Gold Monumental Statue (left-rear terrace).
    slab(-24, -18, 1, -16, -10, "cobble");
    slab(-23, -19, 2, -15, -11, "chiseled");
    slab(-23, -19, 3, -15, -11, "smoothstone");
    slab(-22, -20, 4, -14, -12, "chiseled");
    beam(-21, -13, 5, 16, "limestone");
    slab(-23, -19, 13, -13, -13, "limestone");
    put(-23, 14, -13, "limestone");
    put(-19, 14, -13, "gold");
    put(-21, 17, -13, "gold");
    put(-19, 17, -12, "lantern");

    // Staggered gothic towers & spires framing the cathedral.
    tower(-14, 11, 3, 22, 10, "slate");
    tower(14, 8, 3, 24, 10, "copper");
    tower(-13, -12, 4, 38, 14, "slate");
    tower(13, -12, 4, 36, 13, "slate");
    tower(-7, 4, 2, 28, 11, "slate");
    tower(7, 4, 2, 28, 11, "copper");

    // Grand Central Gothic Cathedral Nave + Glowing Amethyst Rose Window + Towering Spire.
    for (let y = 4; y <= 26; y++) {
      for (let x = -8; x <= 8; x++) for (let z = -15; z <= 5; z++) {
        if (x !== -8 && x !== 8 && z !== -15 && z !== 5) continue;
        const corner = (x === -8 || x === 8) && (z === -15 || z === 5);
        const belt = y === 4 || y === 12 || y === 20 || y === 25;
        put(x, y, z, corner ? "chiseled" : belt ? "smoothstone" : masonry(x, y, z));
      }
      for (const side of [-1, 1]) for (const z of [-13, -9, -5, -1, 3]) {
        if (y >= 9 && y <= 20) put(side * 8, y, z, y === 9 ? "darkwindow" : "window");
        if (y <= 16) put(side * (y < 9 ? 9 : 8), y, z + 1, y === 16 ? "chiseled" : "cobble");
      }
    }
    // Large glowing amethyst rose window on the front cathedral facade.
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const dist = Math.abs(dx) + Math.abs(dy);
      if (dist <= 5) put(dx, 19 + dy, 5, dist === 5 ? "chiseled" : "amethyst");
    }
    // Steep gothic cathedral roof in Deepslate Tiles with Smooth Stone gable trim.
    for (let x = -9; x <= 9; x++) {
      const y = 40 - Math.abs(x) * 2;
      if (y < 26) continue;
      for (let z = -16; z <= 5; z++) {
        put(x, y, z, "slate");
        put(x, y - 1, z, z === 5 || z === -16 ? "smoothstone" : "slate");
        if (z === 5 || z === -15) beam(x, z, 26, y - 2, masonry(x, y, z));
      }
    }
    for (let z = -16; z <= 5; z += 2) put(0, 41, z, "chiseled");

    // Central towering spire & floating golden/amethyst voxel core.
    tower(0, -7, 5, 50, 18, "slate");
    put(0, 69, -7, "gold");
    for (const [dx, dy, dz] of [[1, 71, -7], [-1, 71, -7], [0, 71, -6], [0, 71, -8], [0, 72, -7], [0, 70, -7]]) {
      put(dx, dy, dz, "gold");
    }
    put(0, 71, -7, "amethyst");
    put(0, 73, -7, "lantern");

    // Trees, gardens, outer cliff rim trees, lanterns & trailing vines.
    broadTree(-19, -12, 1, 1, "leaves");
    broadTree(21, -2, 1, -1, "goldleaf");
    tree(-8, 17, 1, "leaves");
    tree(8, 17, 1, "cherry");
    tree(23, 5, 1, "leaves");
    for (const [tx, tz, leaf] of [[-28, 6, "leaves"], [-26, 14, "pine"], [27, 4, "goldleaf"], [25, 15, "leaves"], [-16, 24, "cherry"], [16, 22, "leaves"], [0, -24, "pine"], [-25, -16, "leaves"], [24, -17, "goldleaf"]] as const) {
      if (rockFootprint(tx, tz, 0)) tree(tx, tz, 1, leaf);
    }
    for (const [lx, lz] of [[-19, 20], [19, 19], [-27, -2], [27, -2], [0, 27]]) {
      if (rockFootprint(lx, lz, 0)) lamp(lx, lz, 1);
    }
    trailVines(-24, 15, 14, 1);
    trailVines(24, 12, 13, -1);
    trailVines(-5, 27, 12, 1);
    trailVines(16, 24, 11, -1);

    function colosseum(cx: number, cz: number, r: number, height: number): void {
      slab(cx - r - 1, cx + r + 1, 1, cz - r - 1, cz + r + 1, "cobble");
      slab(cx - r, cx + r, 2, cz - r, cz + r, "shale");
      // Stepped inner arena seating
      for (let tier = 0; tier < 3; tier++) {
        const ir = r - 2 - tier * 2;
        if (ir <= 2) continue;
        for (let dx = -ir; dx <= ir; dx++) for (let dz = -ir; dz <= ir; dz++) {
          const dist = Math.hypot(dx, dz);
          if (dist >= ir - 1 && dist <= ir + 0.5) put(cx + dx, 3 + tier * 2, cz + dz, tier === 0 ? "chiseled" : "smoothstone");
        }
      }
      // 3-tier arched outer Stone Brick facade
      for (let y = 3; y <= height; y++) {
        for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
          const dist = Math.hypot(dx, dz);
          if (dist < r - 0.9 || dist > r + 0.65) continue;
          const arch = (Math.abs(dx) + Math.abs(dz)) % 2 === 1
            && ((y >= 4 && y <= 6) || (y >= 9 && y <= 11) || (y >= 14 && y <= 15));
          const cornice = y === 7 || y === 12 || y === height;
          put(cx + dx, y, cz + dz, arch ? "lantern" : cornice ? "smoothstone" : y === 3 ? "chiseled" : masonry(cx + dx, y, cz + dz));
        }
      }
      slab(cx - 3, cx + 3, 2, cz - 3, cz + 3, "sandstone");
      put(cx, 3, cz, "lantern");
    }

    function rotunda(cx: number, cz: number, r: number, drumTop: number): void {
      slab(cx - r - 1, cx + r + 1, 1, cz - r - 1, cz + r + 1, "cobble");
      slab(cx - r, cx + r, 2, cz - r, cz + r, "shale");
      for (let y = 3; y <= drumTop; y++) {
        for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
          const dist = Math.hypot(dx, dz);
          if (dist < r - 0.8 || dist > r + 0.6) continue;
          const win = y >= 5 && y <= 10 && (Math.abs(dx) + Math.abs(dz)) % 2 === 0;
          put(cx + dx, y, cz + dz, win ? "window" : y === drumTop ? "chiseled" : masonry(cx + dx, y, cz + dz));
        }
      }
      for (let step = 1; step <= r; step++) {
        const rr = r - step;
        for (let dx = -rr; dx <= rr; dx++) for (let dz = -rr; dz <= rr; dz++) {
          if (Math.hypot(dx, dz) <= rr + 0.4) put(cx + dx, drumTop + step, cz + dz, step === r ? "chiseled" : "copper");
        }
      }
      put(cx, drumTop + r + 1, cz, "lantern");
    }

    function greekTemple(cx: number, cz: number, halfW: number, topY: number): void {
      slab(cx - halfW - 1, cx + halfW + 1, 1, cz - 5, cz + 5, "cobble");
      slab(cx - halfW, cx + halfW, 2, cz - 4, cz + 4, "smoothstone");
      for (let y = 3; y <= topY - 2; y++) {
        wall(cx - halfW + 1, cx + halfW - 1, cz - 3, cz + 2, y, "shale", y >= 5 && y <= 9);
      }
      for (let x = cx - halfW; x <= cx + halfW; x += 2) {
        beam(x, cz + 4, 3, topY - 1, "limestone");
        put(x, 3, cz + 4, "chiseled");
      }
      for (let z = cz - 4; z <= cz + 2; z += 2) {
        beam(cx - halfW, z, 3, topY - 1, "limestone");
        beam(cx + halfW, z, 3, topY - 1, "limestone");
      }
      slab(cx - halfW - 1, cx + halfW + 1, topY, cz - 5, cz + 5, "smoothstone");
      for (let step = 1; step <= halfW; step++) {
        slab(cx - halfW + step, cx + halfW - step, topY + step, cz - 4, cz + 4, step === halfW ? "chiseled" : "terracotta");
        put(cx - halfW + step, topY + step, cz + 4, "smoothstone");
        put(cx + halfW - step, topY + step, cz + 4, "smoothstone");
      }
      put(cx, topY + halfW + 1, cz + 4, "lantern");
    }

    function tower(x: number, z: number, r: number, top: number, rise: number, roof: VoxelKind): void {
      for (let y = 2; y < top; y++) {
        for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r || Math.abs(dx) + Math.abs(dz) > r * 2 - 1) continue;
          const slot = y > 4 && (y % 5 === 2 || y % 5 === 3)
            && (dx === 0 || dz === 0) && (dx > 0 || dz > 0);
          const belt = y === 2 || y >= top - 3 || y % 5 === 0;
          const corner = Math.abs(dx) === r && Math.abs(dz) === r;
          put(x + dx, y, z + dz, slot ? (y % 5 === 2 ? "window" : "amethyst")
            : belt ? "smoothstone"
            : corner ? "chiseled"
            : masonry(x + dx, y, z + dz));
        }
      }
      slab(x - r, x + r, top - 2, z - r, z + r, "chiseled");
      for (const side of [-1, 1]) {
        for (const offset of [-r + 1, r - 1]) {
          beam(x + offset, z + side * (r + 1), 3, top - 4, "shale");
          beam(x + side * (r + 1), z + offset, 3, top - 4, "shale");
        }
      }
      for (let i = -r; i <= r; i += 2) {
        put(x + i, top, z - r, "chiseled"); put(x + i, top, z + r, "chiseled");
        put(x - r, top, z + i, "chiseled"); put(x + r, top, z + i, "chiseled");
      }
      for (let i = 0; i < rise; i++) {
        const width = Math.floor(r * (1 - i / rise));
        wall(x - width, x + width, z - width, z + width, top + i, roof);
        if (width > 0 && i % 3 === 0) {
          put(x, top + i, z + width + 1, "smoothstone");
          put(x + width + 1, top + i, z, "smoothstone");
        }
      }
      put(x, top + rise, z, "chiseled");
      put(x, top + rise + 1, z, roof === "copper" ? "lantern" : "smoothstone");
    }
  } else {
    slab(-4, 4, 1, -4, 3, id === "banco" ? "slate" : "shale");
    switch (id) {
      case "estudio":
        // Greek / Roman Temple (Planner / Architect) with glowing arcane tablet & waterfall.
        slab(-5, 5, 1, -4, 4, "sandstone");
        slab(-4, 4, 2, -3, 3, "limestone");
        for (const [x, z] of [[-4, 3], [-2, 3], [0, 3], [2, 3], [4, 3], [-4, -3], [4, -3], [-4, 0], [4, 0]]) {
          put(x, 3, z, "sandstone");
          beam(x, z, 4, 8, "limestone");
        }
        // Glowing golden map/plan tablet inside the temple
        slab(-2, 2, 4, -2, -2, "window");
        slab(-2, 2, 6, -2, -2, "window");
        put(0, 5, -2, "gold");
        slab(-5, 5, 9, -4, 4, "limestone");
        for (let step = 1; step <= 4; step++) {
          slab(-5 + step, 5 - step, 9 + step, -3, 3, step % 2 ? "terracotta" : "limestone");
        }
        put(0, 14, 3, "gold");
        spring(0, 7, 1, 8);
        fir(-6, -2, 1, 6);
        fir(6, -2, 1, 6);
        trailVines(-5, 4, 6, 1);
        break;
      case "taller":
        // Gothic Forge & Spire (Coder) with slate roofs, warm forge glow, banner & dish.
        slab(-5, 5, 1, -4, 4, "slate");
        for (let y = 2; y <= 6; y++) wall(-4, 4, -3, 2, y, "shale", y >= 3 && y <= 5);
        for (let i = 0; i <= 4; i++) slab(-4 + i, 4 - i, 7 + i, -4, 3, "slate");
        // Tall gothic corner spire
        for (let y = 2; y <= 11; y++) wall(2, 5, -4, -1, y, "limestone", y === 5 || y === 8);
        for (let i = 0; i <= 3; i++) slab(2 + Math.floor(i / 2), 5 - Math.floor(i / 2), 12 + i, -4 + Math.floor(i / 2), -1 - Math.floor(i / 2), "slate");
        put(3, 16, -2, "gold");
        // Iron crane & glowing lantern
        beam(-6, -1, 2, 8, "oak");
        slab(-6, -3, 8, -1, -1, "oak");
        beam(-3, -1, 6, 7, "wire");
        put(-3, 5, -1, "lantern");
        banner(0, 3, 4, 4);
        break;
      case "banco":
        // Roman/Aquatic Testing Pavilion with water pools, quartz columns & copper dome.
        for (const side of [-1, 1]) {
          const left = side < 0 ? -6 : 2;
          const right = side < 0 ? -2 : 6;
          slab(left, right, 0, -5, -2, "water");
        }
        slab(-1, 1, 1, -6, 3, "oak");
        for (const x of [-3, 3]) for (const z of [-2, 2]) {
          slab(x - 1, x + 1, 2, z - 1, z + 1, "copper");
          beam(x, z, 3, 6, "limestone");
          put(x, 7, z, "lantern");
        }
        slab(-4, 4, 6, -3, 3, "copper");
        slab(-2, 2, 7, -1, 1, "copper");
        put(0, 8, 0, "gold");
        slab(-2, 2, 3, -1, 1, "window");
        break;
      case "radar":
        // Mountain Observatory (Debugger) with slate tower, snow caps & iron dish.
        slab(-3, 3, 2, -3, 3, "slate");
        for (let y = 3; y <= 8; y++) wall(-2, 2, -2, 2, y, "limestone", y === 5 || y === 6);
        slab(-3, 3, 9, -2, 2, "slate");
        for (let x = -3; x <= 3; x++) put(x, 10 + Math.abs(x), -1, "wire");
        put(0, 11, 0, "lantern");
        slab(-5, -3, 2, -3, 1, "snow");
        slab(3, 5, 1, 1, 4, "snow");
        fir(-4, 3, 1, 5, true);
        fir(4, -3, 1, 5, true);
        break;
      case "archivo":
        // Glass & Quartz Conservatory (Memory / Docs) surrounded by Cherry Blossom trees.
        slab(-4, 4, 1, -3, 3, "limestone");
        for (let y = 2; y <= 5; y++) wall(-3, 3, -2, 2, y, "glazed", y === 3 || y === 4);
        for (const x of [-3, 3]) for (const z of [-2, 2]) beam(x, z, 2, 6, "limestone");
        slab(-3, 3, 6, -2, 2, "limestone");
        slab(-2, 2, 7, -1, 1, "glazed");
        slab(-1, 1, 8, 0, 0, "limestone");
        put(0, 4, 0, "lantern");
        broadTree(-6, 1, 1, 1, "cherry");
        broadTree(6, -1, 1, -1, "cherry");
        tree(-4, -4, 1, "cherry");
        tree(4, 4, 1, "cherry");
        break;
      case "puesto":
        // Woodland Watchtower (Researcher / Explorer) with telescope/lantern & waterfall.
        slab(-4, 4, 1, -4, 3, "shale");
        for (const x of [-2, 2]) for (const z of [-2, 2]) beam(x, z, 2, 6, "limestone");
        slab(-3, 3, 5, -3, 3, "oak");
        for (let y = 6; y <= 8; y++) wall(-2, 2, -2, 2, y, "sandstone", y === 7);
        peak(9, 2, "copper");
        put(2, 8, 2, "gold");
        put(3, 9, 3, "gold");
        spring(0, 8, 1, 9);
        fir(-5, 0, 1, 7);
        fir(5, -3, 1, 6);
        trailVines(4, 6, 5, -1);
        break;
      case "refugio":
        for (let y = 2; y <= 5; y++) wall(-2, 2, -2, 2, y, "limestone", y === 3);
        peak(6, 2, "oak");
        tree(-4, 2, 1);
        tree(4, -3, 1, "cherry");
        break;
    }
  }
  return recipeFromBlocks(id, [...blocks.values()]);
}

export function recipeFromBlocks(id: RecipeId, blocks: Block[]): Recipe {
  const ordered = blocks.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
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
