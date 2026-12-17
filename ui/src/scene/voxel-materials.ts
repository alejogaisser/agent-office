import {
  DataTexture, MeshBasicMaterial, MeshStandardMaterial, NearestFilter, NoColorSpace, RGBAFormat, SRGBColorSpace,
} from "three";

// Authentic Minecraft-inspired block palette (4 shades per 16x16 texture: base, highlight, shadow, accent).
const palette = {
  grass: ["#5d9c39", "#79c05a", "#447629", "#8fd46a"],
  earth: ["#866043", "#9c7250", "#654730", "#765339"],
  shale: ["#7c7c7c", "#969696", "#565656", "#ababab"], // Minecraft Stone Bricks
  cracked: ["#767676", "#8f8f8f", "#404040", "#a1a1a1"], // Cracked Stone Bricks
  mossy: ["#6c7a62", "#839674", "#435238", "#588c3a"], // Mossy Stone Bricks
  chiseled: ["#7e7e82", "#9e9ea3", "#4c4c52", "#b8b8be"], // Chiseled Stone Bricks
  smoothstone: ["#98989c", "#b2b2b8", "#6d6d73", "#c8c8cf"], // Smooth Stone / Polished Andesite
  cobble: ["#6e6e72", "#8a8a8f", "#48484d", "#a0a0a6"], // Cobblestone
  slate: ["#3c3c46", "#50505c", "#26262e", "#636372"], // Deepslate Bricks / Tiles
  limestone: ["#ebe7df", "#faf8f2", "#c8c2b6", "#dcd7cb"], // Quartz / Calcite
  sandstone: ["#d8cb9a", "#ebe0b8", "#b5a676", "#f4ebd0"],
  terracotta: ["#9b5b45", "#b56c52", "#784231", "#cc8266"],
  snow: ["#eef6f8", "#ffffff", "#cde2ea", "#dceef2"],
  copper: ["#4e9f87", "#6cc2a4", "#357865", "#8fd9bd"], // Oxidized Copper / Prismarine
  oak: ["#9c7b4c", "#b8945f", "#735833", "#caa874"],
  pine: ["#3a5c42", "#4d7754", "#294230", "#63916a"],
  leaves: ["#4e8a35", "#68ab46", "#356623", "#85c75d"],
  cherry: ["#eb9ec2", "#f9c4dd", "#c7749c", "#ffdbe9"], // Cherry Blossom Leaves
  goldleaf: ["#d49b2a", "#f2c14e", "#9e6e18", "#ffdc73"],
  gold: ["#f6d038", "#fff078", "#c49419", "#ffe252"], // Gold Block
  crimson: ["#a12722", "#c4362f", "#731916", "#e04f46"], // Red Wool / Banners
  amethyst: ["#8f4cf5", "#bc8cff", "#5c27b0", "#dcbfff"], // Amethyst / Arcane Glass
  window: ["#ffbe55", "#ffe799", "#c47d2b", "#fff6cc"], // Warm Glowstone / Lit Window
  darkwindow: ["#3a4459", "#4f5e78", "#272f40", "#667896"],
  glazed: ["#44858c", "#6ec2c4", "#2c545e", "#9ce0dc"],
  lantern: ["#ffd060", "#fff4b8", "#d4882a", "#ffe680"],
  water: ["#3f76e4", "#66a0ff", "#2952b3", "#b3d9ff"], // Minecraft Water
  moss: ["#547a38", "#719e49", "#3c5927", "#8dbd5e"],
  foam: ["#8cc4ff", "#d4ecff", "#5b96e6", "#ffffff"],
  mistWater: ["#3f76e4", "#66a0ff", "#2952b3", "#b3d9ff"],
  mistBlend: ["#3f76e4", "#66a0ff", "#2952b3", "#b3d9ff"],
  mistTail: ["#3f76e4", "#66a0ff", "#2952b3", "#b3d9ff"],
  wire: ["#6f7885", "#96a0ad", "#49505c", "#c3ccd6"], // Iron Bars / Chains
  packet: ["#ffe285", "#fff7b1", "#eab85b", "#fff4cf"],
  work: ["#b32b38", "#e54855", "#831c29", "#ff6972"],
  cloud: ["#d4d9e6", "#eef1f8", "#aeb6cc", "#ffffff"],
} as const;

export const voxelKinds = Object.keys(palette) as (keyof typeof palette)[];
export type VoxelKind = (typeof voxelKinds)[number];
const mistStarts = new Map<VoxelKind, number>([["mistWater", 2 / 3], ["mistBlend", 1 / 3], ["mistTail", 0]]);

function grain(x: number, y: number, seed: number): number {
  const n = Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263) + Math.imul(seed, 1274126177);
  return ((n ^ (n >>> 13)) >>> 0) % 101;
}

function texel(kind: VoxelKind, x: number, y: number, seed: number): number {
  const random = grain(x, y, seed);
  const cluster = grain(Math.floor(x / 3), Math.floor((y + Math.floor(x / 4) % 2) / 3), seed);
  const fleck = grain(Math.floor(x / 2), Math.floor(y / 2), seed + 11);
  if (kind === "glazed" || kind === "amethyst") {
    const edge = x === 0 || x === 15 || y === 0 || y === 15;
    const arch = Math.abs(x - 7.5) + Math.abs(y - 7.5);
    if (edge || x === 7 || x === 8 || y === 8) return 2;
    if (arch < 3.5) return 3;
    return (x + y) % 4 === 0 ? 1 : 0;
  }
  if (kind === "window" || kind === "darkwindow" || kind === "lantern") {
    if (x < 2 || x > 13 || y < 2 || y > 13 || x === 8 || (kind !== "lantern" && y === 8)) return 2;
    return y < 5 || fleck > 88 ? 1 : 3;
  }
  if (kind === "gold") {
    const border = Math.min(x, y, 15 - x, 15 - y);
    if (border === 0) return 2;
    if (border === 1 && (x < 12 || y < 12)) return 1;
    return (x + y) % 7 === 0 ? 3 : 0;
  }
  if (kind === "crimson") {
    if (x === 0 || x === 15) return 3;
    return (x + y) % 2 === 0 ? (cluster > 60 ? 1 : 0) : (cluster < 30 ? 2 : 0);
  }
  if (kind === "oak" || kind === "copper") {
    if (y === 0 || y === 7 || y === 15 || x === (y < 7 ? 10 : 4)) return 2;
    return y === 1 || y === 8 ? 3 : cluster > 75 ? 1 : 0;
  }
  if (kind === "limestone") {
    // Classic quartz / stone brick mortar lines
    if (y === 0 || y === 8 || x === (y < 8 ? 5 : 13)) return 2;
    return y === 1 || y === 9 ? 1 : random > 88 ? 3 : 0;
  }
  if (kind === "shale" || kind === "slate" || kind === "cracked" || kind === "mossy") {
    // Crisp Minecraft stone brick / deepslate brick / cracked / mossy pattern
    const row = Math.floor(y / 4);
    const mortarY = y % 4 === 0;
    const mortarX = (x + row * 4) % 8 === 0;
    if (kind === "cracked" && ((x + y === 10 && x >= 3 && x <= 7) || (x - y === 3 && x >= 9 && x <= 13))) return 2;
    if (kind === "mossy" && (cluster > 62 || (mortarY && fleck > 35) || (mortarX && random > 45))) return 3;
    if (mortarY || mortarX) return 2;
    if (y % 4 === 1 && random > 45) return 1;
    return fleck > 82 ? 3 : 0;
  }
  if (kind === "chiseled") {
    // Concentric Minecraft chiseled stone brick squares
    const ring = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
    if (ring > 6.6 || (ring > 3.6 && ring < 4.6) || ring < 1.6) return 2;
    if (ring > 5.6 || (ring > 2.6 && ring < 3.6)) return 1;
    return 0;
  }
  if (kind === "smoothstone") {
    if (x === 0 || y === 0 || x === 15 || y === 15) return 2;
    if (x === 1 || y === 1) return 1;
    return random > 86 ? 3 : 0;
  }
  if (kind === "cobble") {
    const cellX = (x + (y >> 2) * 3) % 5;
    const cellY = (y + (x >> 2) * 2) % 4;
    if (cellX === 0 || cellY === 0) return 2;
    return cluster > 68 ? 1 : fleck > 80 ? 3 : 0;
  }
  if (kind === "earth" || kind === "sandstone" || kind === "terracotta") {
    const seam = (y + Math.floor(x / 5)) % (kind === "earth" ? 6 : 5);
    if (seam === 0 && cluster > 35) return 2;
    if (seam === 1 && cluster > 72) return 1;
    if (cluster > 76 && random > 84) return 3;
    return fleck < 24 ? 2 : 0;
  }
  if (kind === "water" || kind === "foam") {
    const crest = (x + Math.floor(y / 3) * 5) % 14;
    if (crest < 5 && [2, 8, 13].includes(y)) return x % 3 ? 1 : 3;
    return cluster > 52 ? 0 : 2;
  }
  if (kind === "grass" || kind === "leaves" || kind === "cherry" || kind === "goldleaf" || kind === "pine" || kind === "moss") {
    const vein = (x + (y % 4)) % 5;
    if (vein === 1 && fleck > 78 && cluster > 60) return 3;
    return cluster > 66 || (vein === 0 && cluster > 40) ? 1 : cluster < 24 ? 2 : 0;
  }
  return random > 92 && cluster > 78 ? 3 : cluster > 74 ? 1 : cluster < 22 ? 2 : 0;
}

function voxelTexture(name: string, data: Uint8Array<ArrayBuffer>): DataTexture {
  const map = new DataTexture(data, 16, 16, RGBAFormat);
  map.name = `ao-voxel-${name}-16`;
  map.colorSpace = SRGBColorSpace;
  map.magFilter = map.minFilter = NearestFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  return map;
}

function stoneRelief(kind: VoxelKind, indices: Uint8Array): DataTexture {
  const data = new Uint8Array(16 * 16 * 4);
  const heights = [0.52, 0.72, 0.14, 0.86];
  const at = (x: number, y: number): number => heights[indices[(y & 15) * 16 + (x & 15)]];
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 0.62;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 0.62;
      const inv = 127.5 / Math.hypot(dx, dy, 1);
      data.set([127.5 - dx * inv, 127.5 - dy * inv, 127.5 + inv, 255], (y * 16 + x) * 4);
    }
  }
  const map = voxelTexture(`${kind}-relief`, data);
  map.colorSpace = NoColorSpace;
  return map;
}

export function voxelTraceMaterial(): MeshBasicMaterial {
  const data = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const edge = Math.min(x, y, 15 - x, 15 - y);
      const value = edge === 0 ? 164 : edge === 1 ? 218 : y < 6 ? 255 : 236;
      data.set([value, value, value, 255], (y * 16 + x) * 4);
    }
  }
  return new MeshBasicMaterial({
    map: voxelTexture("trace", data),
    toneMapped: false,
  });
}

export function voxelMaterial(kind: VoxelKind, phase: { value: number }): MeshStandardMaterial {
  const mistStart = mistStarts.get(kind);
  const flowing = kind === "water" || kind === "foam" || mistStart !== undefined;
  const textureKind = mistStart === undefined ? kind : "water";
  const colors = palette[kind].map((value) => Number.parseInt(value.slice(1), 16));
  const stone = kind === "limestone" || kind === "shale" || kind === "cracked" || kind === "mossy"
    || kind === "chiseled" || kind === "smoothstone" || kind === "cobble" || kind === "slate"
    || kind === "sandstone" || kind === "terracotta";
  const data = new Uint8Array(16 * 16 * 4);
  const indices = new Uint8Array(16 * 16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const index = texel(textureKind, x, y, voxelKinds.indexOf(textureKind) + 1);
      indices[y * 16 + x] = index;
      const rgb = colors[index];
      data.set([(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, 255], (y * 16 + x) * 4);
    }
  }
  const map = voxelTexture(kind, data);
  const intensity = kind === "packet" ? 2
    : kind === "amethyst" ? 0.95
    : kind === "lantern" ? 0.85
    : kind === "window" ? 0.55
    : kind === "glazed" ? 0.42
    : kind === "work" ? 0.72
    : kind === "gold" ? 0.14
    : 0;
  const material = new MeshStandardMaterial({
    map,
    normalMap: stone ? stoneRelief(kind, indices) : null,
    roughness: flowing ? 0.16 : kind === "gold" ? 0.28 : stone ? 0.84 : 0.90,
    metalness: kind === "gold" ? 0.55 : kind === "wire" ? 0.35 : 0,
    emissiveMap: intensity ? map : null,
    emissive: 0xffffff,
    emissiveIntensity: intensity,
    fog: true,
  });
  if (flowing) {
    material.customProgramCacheKey = () => mistStart === undefined ? "ao-voxel-water-surface-v2" : "ao-voxel-water-mist-v2";
    material.onBeforeCompile = (shader) => {
      shader.uniforms.voxelTime = phase;
      if (mistStart !== undefined) shader.uniforms.voxelMistStart = { value: mistStart };
      const mistVarying = mistStart === undefined ? "" : "varying float voxelMistHeight;\n";
      shader.vertexShader = `varying vec3 voxelWorld;
varying vec3 voxelFace;
${mistVarying}` + shader.vertexShader.replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
        vec4 voxelPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          voxelPosition = instanceMatrix * voxelPosition;
        #endif
        voxelWorld = (modelMatrix * voxelPosition).xyz;
        voxelFace = abs(normal);
        ${mistStart === undefined ? "" : "voxelMistHeight = transformed.y + 0.5;"}`,
      );
      const mistFragment = mistStart === undefined ? "" : `
        float voxelWaterCoverage = voxelMistStart + clamp(voxelMistHeight, 0.0, 1.0) / 3.0;
        vec3 mistCell = floor((voxelWorld + vec3(0.007)) * 32.0);
        float mistGrain = fract(sin(dot(mistCell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        if (mistGrain > voxelWaterCoverage) discard;
        waterTexel = mix(vec3(0.68, 0.84, 0.98), waterTexel, smoothstep(0.04, 0.92, voxelWaterCoverage));
      `;
      shader.fragmentShader = `uniform float voxelTime;
varying vec3 voxelWorld;
varying vec3 voxelFace;
${mistVarying}${mistStart === undefined ? "" : "uniform float voxelMistStart;\n"}` + shader.fragmentShader.replace(
        "#include <map_fragment>",
        `float waterStep = floor(voxelTime * 12.0) / 16.0;
         float waterTop = step(0.5, voxelFace.y);
         float waterSpan = mix(voxelWorld.x, voxelWorld.z, step(0.5, voxelFace.x));
         vec2 waterFall = vec2(waterSpan * 1.35, voxelWorld.y + waterStep * 1.3);
         vec2 waterPool = voxelWorld.xz * 0.75 + vec2(waterStep * 0.35, -waterStep * 0.55);
         vec2 waterUv = fract((floor(mix(waterFall, waterPool, waterTop) * 16.0) + 0.5) / 16.0);
         vec3 waterTexel = texture2D(map, waterUv).rgb;
         ${mistFragment}
         diffuseColor.rgb *= waterTexel;`,
      ).replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        vec3 waterView = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
        float waterEdge = pow(1.0 - clamp(dot(normal, waterView), 0.0, 1.0), 2.0);
        float waterCrest = smoothstep(0.32, 0.85, waterTexel.b);
        float waterRill = sin(floor(waterSpan * 16.0) * 0.52 + floor(waterFall.y * 16.0) * 0.38);
        float waterGlint = smoothstep(0.58, 1.0, waterRill) * waterCrest;
        float fallStreak = (1.0 - waterTop) * smoothstep(0.75, 1.0, sin(floor(waterSpan * 16.0) * 0.9 + floor(waterFall.y * 16.0) * 0.25));
        totalEmissiveRadiance += (waterTexel * (0.12 + 0.26 * waterEdge)
          + vec3(0.66, 0.88, 1.0) * (0.28 * waterGlint * (1.0 - 0.35 * waterTop))
          + vec3(0.85, 0.95, 1.0) * (0.22 * fallStreak))
          ${mistStart === undefined ? "" : "* mix(0.35, 1.0, voxelWaterCoverage)"};`,
      );
    };
  } else if (kind === "work" || kind === "amethyst") {
    const isWork = kind === "work";
    material.customProgramCacheKey = () => isWork ? "ao-voxel-work" : "ao-voxel-amethyst";
    material.onBeforeCompile = (shader) => {
      shader.uniforms.voxelTime = phase;
      shader.fragmentShader = "uniform float voxelTime;\n" + shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        isWork
          ? "#include <emissivemap_fragment>\n totalEmissiveRadiance *= 0.75 + 0.25 * cos(voxelTime * 4.);"
          : "#include <emissivemap_fragment>\n totalEmissiveRadiance *= 0.88 + 0.16 * sin(voxelTime * 2.2);",
      );
    };
  }
  return material;
}
