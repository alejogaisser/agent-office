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
// Main (observatorio) is a monumental citadel; satellite islands sit well apart.
const terrainProfiles = {
  observatorio: { x: 27, z: 23, depth: 27, taperX: 0.78, taperZ: 0.68, lean: -1 },
  estudio: { x: 9, z: 8, depth: 9, taperX: 0.65, taperZ: 0.58, lean: -1 },
  taller: { x: 9, z: 7, depth: 8, taperX: 0.78, taperZ: 0.52, lean: 1 },
  banco: { x: 8, z: 8, depth: 7, taperX: 0.63, taperZ: 0.64, lean: 0 },
  radar: { x: 7, z: 7, depth: 12, taperX: 0.40, taperZ: 0.46, lean: -1 },
  archivo: { x: 9, z: 8, depth: 9, taperX: 0.72, taperZ: 0.60, lean: 1 },
  puesto: { x: 7, z: 9, depth: 10, taperX: 0.48, taperZ: 0.64, lean: 0 },
  refugio: { x: 7, z: 7, depth: 8, taperX: 0.54, taperZ: 0.60, lean: 1 },
} as const;

const biomes: Record<RecipeId, { cap: VoxelKind; soil: VoxelKind; strata: readonly VoxelKind[] }> = {
  observatorio: { cap: "grass", soil: "earth", strata: ["slate", "shale", "limestone"] },
  estudio: { cap: "grass", soil: "earth", strata: ["sandstone", "shale", "limestone"] },
  taller: { cap: "shale", soil: "slate", strata: ["slate", "shale", "limestone"] },
  banco: { cap: "grass", soil: "earth", strata: ["terracotta", "sandstone", "shale"] },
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
    // Monumental Gothic + Greco-Roman Citadel on a large floating island.
    // Front fountain terrace & two cascading waterfalls.
    slab(-12, -5, 1, 13, 19, "limestone");
    slab(-11, -6, 1, 14, 18, "water");
    beam(-9, 16, 1, 3, "limestone");
    put(-9, 4, 16, "foam");
    spring(-10, 21, 3, 21);
    spring(9, 20, 2, 19);

    // Grand central stair & plaza.
    for (let x = -2; x <= 2; x++) for (let z = 6; z <= 22; z++) put(x, 0, z, z % 2 ? "limestone" : "shale");
    for (let stage = 0; stage < 3; stage++) {
      const front = 19 - stage * 2;
      slab(-4 + stage, 4 - stage, stage, front - 1, front, "limestone");
    }
    lamp(-3, 20, 1); lamp(3, 20, 1);
    lamp(-4, 15, 2); lamp(4, 15, 2);

    // Retaining walls & hanging crimson/gold banners protruding from the front cliff edge.
    for (const [bx, bz] of [[-5, 22], [5, 22], [14, 18], [-15, 18]]) {
      put(bx, 1, bz - 1, "shale");
      banner(bx, 1, bz, 7);
    }

    // Outer cliff rim trees, lanterns & stone parapet accents so the large terrace feels lush.
    for (const [tx, tz, leaf] of [[-21, 4, "leaves"], [-19, 12, "pine"], [20, 4, "goldleaf"], [19, 12, "leaves"], [-12, 19, "cherry"], [12, 17, "leaves"], [0, -18, "pine"], [-18, -12, "leaves"], [18, -13, "goldleaf"]] as const) {
      if (rockFootprint(tx, tz, 0)) tree(tx, tz, 1, leaf);
    }
    for (const [lx, lz] of [[-14, 16], [14, 15], [-21, -2], [21, -2]]) {
      if (rockFootprint(lx, lz, 0)) lamp(lx, lz, 1);
    }

    // Main courtyard & stepped citadel base.
    slab(-12, 12, 1, -12, 10, "shale");
    slab(-11, 11, 2, -11, 9, "limestone");
    slab(-8, 8, 2, -6, 8, "grass");
    slab(-2, 2, 2, -9, 11, "limestone");

    // Gothic curtain wall & pointed gatehouse.
    for (let y = 3; y <= 8; y++) {
      for (let x = -11; x <= 11; x++) {
        const gateWidth = y < 6 ? 2 : y < 8 ? 1 : 0;
        if (Math.abs(x) > gateWidth) put(x, y, 9, y === 3 || y === 8 ? "shale" : "limestone");
      }
      for (let z = -10; z <= 8; z++) {
        put(11, y, z, y === 3 || y === 8 ? "shale" : "limestone");
        put(-11, y, z, y === 3 || y === 8 ? "shale" : "limestone");
      }
      for (let x = -11; x <= 11; x++) put(x, y, -11, y === 8 ? "shale" : "limestone");
    }
    for (let x = -10; x <= 10; x += 2) { put(x, 9, 9, "limestone"); put(x, 9, -11, "limestone"); }
    for (let z = -10; z <= 8; z += 2) { put(11, 9, z, "limestone"); put(-11, 9, z, "limestone"); }
    for (const side of [-1, 1]) {
      put(side * 4, 5, 10, "lantern");
      put(side * 8, 5, 10, "window");
    }

    // Roman Colosseum / Curved Colonnade Wing (left wing).
    colosseum(-17, 2, 6, 9);

    // Greek Temple Portico (front-right wing).
    greekTemple(15, 10, 4, 9);

    // Classical Quartz & Gold Monumental Statue (left-rear terrace).
    slab(-17, -13, 1, -12, -8, "shale");
    slab(-16, -14, 2, -11, -9, "limestone");
    slab(-16, -14, 3, -11, -9, "gold");
    beam(-15, -10, 4, 11, "limestone");
    slab(-16, -14, 9, -10, -10, "limestone");
    put(-16, 10, -10, "limestone");
    put(-14, 10, -10, "gold");
    put(-15, 12, -10, "gold");
    put(-14, 12, -9, "lantern");

    // Flanking gothic towers.
    tower(-10, 8, 2, 16, 7, "slate");
    tower(10, 6, 2, 17, 7, "copper");
    tower(-9, -9, 3, 27, 11, "slate");
    tower(9, -9, 3, 25, 10, "slate");

    // Central Gothic Cathedral Nave + Glowing Amethyst Rose Window + Tall Spire.
    for (let y = 3; y <= 18; y++) {
      wall(-6, 6, -11, 3, y, y === 3 || y === 17 ? "shale" : "limestone");
      for (const side of [-1, 1]) for (const z of [-9, -5, -1, 2]) {
        if (y >= 7 && y <= 14) put(side * 6, y, z, y === 7 ? "darkwindow" : "window");
        if (y <= 11) put(side * (y < 7 ? 7 : 6), y, z + 1, "shale"); // flying buttresses
      }
    }
    // Large glowing amethyst rose window on the front facade.
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const dist = Math.abs(dx) + Math.abs(dy);
      if (dist <= 4) put(dx, 13 + dy, 3, dist === 4 ? "shale" : "amethyst");
    }
    // Steep gothic roof.
    for (let x = -7; x <= 7; x++) {
      const y = 29 - Math.abs(x) * 2;
      if (y < 18) continue;
      for (let z = -12; z <= 3; z++) {
        put(x, y, z, "slate");
        put(x, y - 1, z, z === 3 ? "limestone" : "slate");
        if (z === 3 || z === -11) beam(x, z, 18, y - 2, "limestone");
      }
    }
    for (let z = -12; z <= 3; z += 2) put(0, 30, z, "gold");

    // Central towering spire & floating golden/amethyst voxel core.
    tower(0, -6, 4, 36, 13, "slate");
    put(0, 50, -6, "gold");
    for (const [dx, dy, dz] of [[1, 52, -6], [-1, 52, -6], [0, 52, -5], [0, 52, -7], [0, 53, -6], [0, 51, -6]]) {
      put(dx, dy, dz, "gold");
    }
    put(0, 52, -6, "amethyst");
    put(0, 54, -6, "lantern");

    // Trees & courtyard greenery.
    broadTree(-14, -3, 1, 1, "leaves");
    broadTree(16, -4, 1, -1, "goldleaf");
    tree(-6, 12, 1, "leaves");
    tree(6, 12, 1, "cherry");
    tree(17, 1, 1, "leaves");
    trailVines(-18, 12, 10, 1);
    trailVines(18, 9, 9, -1);
    trailVines(-4, 21, 9, 1);
    trailVines(12, 19, 8, -1);

    function colosseum(cx: number, cz: number, r: number, height: number): void {
      slab(cx - r - 1, cx + r + 1, 1, cz - r - 1, cz + r + 1, "shale");
      slab(cx - r, cx + r, 2, cz - r, cz + r, "sandstone");
      for (let y = 3; y <= height; y++) {
        for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
          const dist = Math.hypot(dx, dz);
          if (dist < r - 0.8 || dist > r + 0.6) continue;
          const arch = (Math.abs(dx) + Math.abs(dz)) % 2 === 1 && (y === 4 || y === 5 || y === 7 || y === 8);
          put(cx + dx, y, cz + dz, arch ? "lantern" : y === 6 || y === height ? "sandstone" : "limestone");
        }
      }
      slab(cx - 2, cx + 2, 2, cz - 2, cz + 2, "grass");
      put(cx, 3, cz, "lantern");
    }

    function greekTemple(cx: number, cz: number, halfW: number, topY: number): void {
      slab(cx - halfW - 1, cx + halfW + 1, 1, cz - 4, cz + 4, "shale");
      slab(cx - halfW, cx + halfW, 2, cz - 3, cz + 3, "limestone");
      // Inner sanctuary with warm glow
      for (let y = 3; y <= topY - 2; y++) {
        wall(cx - halfW + 1, cx + halfW - 1, cz - 2, cz + 1, y, "sandstone", y >= 4 && y <= 6);
      }
      // Front & side quartz columns
      for (let x = cx - halfW; x <= cx + halfW; x += 2) {
        beam(x, cz + 3, 3, topY - 1, "limestone");
        put(x, 3, cz + 3, "sandstone");
      }
      for (let z = cz - 3; z <= cz + 1; z += 2) {
        beam(cx - halfW, z, 3, topY - 1, "limestone");
        beam(cx + halfW, z, 3, topY - 1, "limestone");
      }
      // Entablature & triangular pediment
      slab(cx - halfW - 1, cx + halfW + 1, topY, cz - 4, cz + 4, "limestone");
      for (let step = 1; step <= halfW; step++) {
        slab(cx - halfW + step, cx + halfW - step, topY + step, cz - 3, cz + 3, step === halfW ? "gold" : "terracotta");
        put(cx - halfW + step, topY + step, cz + 3, "limestone");
        put(cx + halfW - step, topY + step, cz + 3, "limestone");
      }
      put(cx, topY + halfW + 1, cz + 3, "gold");
    }

    function tower(x: number, z: number, r: number, top: number, rise: number, roof: VoxelKind): void {
      for (let y = 2; y < top; y++) {
        for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r || Math.abs(dx) + Math.abs(dz) > r * 2 - 1) continue;
          const slot = y > 4 && (y % 5 === 2 || y % 5 === 3)
            && (dx === 0 || dz === 0) && (dx > 0 || dz > 0);
          const belt = y === 2 || y >= top - 3 || y % 5 === 0;
          put(x + dx, y, z + dz, slot ? (y % 5 === 2 ? "window" : "amethyst") : belt ? "shale" : "limestone");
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
          put(x, top + i, z + width + 1, "gold");
          put(x + width + 1, top + i, z, "gold");
        }
      }
      put(x, top + rise, z, "gold");
      put(x, top + rise + 1, z, roof === "copper" ? "lantern" : "gold");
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
