import {
  DataTexture, MeshBasicMaterial, MeshStandardMaterial, NearestFilter, NoColorSpace, RGBAFormat, SRGBColorSpace,
} from "three";

const palette = {
  grass: ["#769a50", "#98ad61", "#4e713c", "#c6b971"],
  earth: ["#765841", "#956c4b", "#544234", "#aa815b"],
  shale: ["#5e646a", "#737980", "#454b58", "#969295"],
  slate: ["#3e4a5a", "#566471", "#303945", "#73818b"],
  limestone: ["#bcab85", "#e1cea4", "#8e8065", "#a99771"],
  sandstone: ["#c59464", "#e0b682", "#a87953", "#e7c096"],
  terracotta: ["#a05c45", "#ba7355", "#7b483b", "#d68c68"],
  snow: ["#bccdd4", "#e0e8e6", "#94acbb", "#f2f0dc"],
  copper: ["#598c7d", "#75ac90", "#396f6e", "#9db492"],
  oak: ["#8d6e46", "#b0905a", "#644b39", "#c1a66b"],
  pine: ["#39554a", "#476954", "#304739", "#64805a"],
  leaves: ["#456f42", "#6d8f48", "#2c5536", "#a4ad65"],
  goldleaf: ["#9e9054", "#b7a35e", "#807742", "#c2af6c"],
  window: ["#b08545", "#f8ce75", "#5a4836", "#ebaf58"],
  darkwindow: ["#40505b", "#576b74", "#313d49", "#67818b"],
  glazed: ["#366d6b", "#78b8a6", "#273c4b", "#b09d60"],
  lantern: ["#dbad62", "#ffdf96", "#846440", "#ffd076"],
  water: ["#4a8ea7", "#83c9d1", "#2f6d89", "#b3e0e3"],
  moss: ["#556743", "#758345", "#3b5139", "#a2a064"],
  foam: ["#7fbac5", "#b3dbe0", "#5291a7", "#dcece5"],
  mistWater: ["#4a8ea7", "#83c9d1", "#2f6d89", "#b3e0e3"],
  mistBlend: ["#4a8ea7", "#83c9d1", "#2f6d89", "#b3e0e3"],
  mistTail: ["#4a8ea7", "#83c9d1", "#2f6d89", "#b3e0e3"],
  wire: ["#5f848d", "#84adb2", "#415968", "#c0d2c5"],
  packet: ["#ffe285", "#fff7b1", "#eab85b", "#fff4cf"],
  work: ["#b32b38", "#e54855", "#831c29", "#ff6972"],
  cloud: ["#bbcacc", "#c9d1c9", "#a8bcc3", "#d3dad2"],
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
  if (kind === "glazed") {
    const arch = Math.abs(x - 7.5) + Math.abs(y - 7.5);
    if (arch > 9 || x === 7 || x === 8 || y === 8) return 2;
    return (x + Math.floor(y / 4)) % 5 < 2 ? 1 : arch < 4 ? 3 : 0;
  }
  if (kind === "window" || kind === "darkwindow" || kind === "lantern") {
    if (x < 2 || x > 13 || y < 2 || y > 13 || x === 8 || (kind !== "lantern" && y === 8)) return 2;
    return y < 5 || fleck > 90 ? 1 : 3;
  }
  if (kind === "oak" || kind === "copper") {
    if (y === 0 || y === 7 || y === 15 || x === (y < 7 ? 10 : 4)) return 2;
    return y === 1 || y === 8 ? 3 : cluster > 77 ? 1 : 0;
  }
  if (kind === "limestone" && (y === 0 || y === 8 || x === (y < 8 ? 5 : 12))) return 2;
  if (kind === "shale" || kind === "slate" || kind === "earth" || kind === "sandstone" || kind === "terracotta") {
    const seam = (y + Math.floor(x / 5)) % (kind === "earth" ? 6 : 5);
    if (seam === 0 && cluster > 35) return 2;
    if (seam === 1 && cluster > 72) return 1;
    if (cluster > 76 && random > 84) return 3;
    return fleck < 24 ? 2 : 0;
  }
  if (kind === "water" || kind === "foam") {
    const crest = (x + Math.floor(y / 3) * 5) % 15;
    if (crest < 6 && [3, 9, 14].includes(y)) return x % 3 ? 1 : 3;
    return cluster > 56 ? 0 : 2;
  }
  if (kind === "grass" || kind === "leaves" || kind === "goldleaf" || kind === "pine" || kind === "moss") {
    const vein = (x + (y % 4)) % 5;
    if (vein === 1 && fleck > 81 && cluster > 63) return 3;
    return cluster > 68 || (vein === 0 && cluster > 43) ? 1 : cluster < 23 ? 2 : 0;
  }
  return random > 93 && cluster > 79 ? 3 : cluster > 76 ? 1 : cluster < 22 ? 2 : 0;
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
  // Recess seams and lift only the alternating chips and raised faces.
  const heights = [0.52, 0.68, 0.18, 0.83];
  const at = (x: number, y: number): number => heights[indices[(y & 15) * 16 + (x & 15)]];
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 0.55;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 0.55;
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
  const stone = kind === "limestone" || kind === "shale" || kind === "slate" || kind === "sandstone" || kind === "terracotta";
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
  const intensity = kind === "packet" ? 2 : kind === "lantern" ? 0.55 : kind === "glazed" ? 0.32 : kind === "window" ? 0.26 : kind === "work" ? 0.65 : 0;
  const material = new MeshStandardMaterial({
    map,
    normalMap: stone ? stoneRelief(kind, indices) : null,
    roughness: flowing ? 0.24 : stone ? 0.82 : 0.89,
    emissiveMap: intensity ? map : null,
    emissive: 0xffffff,
    emissiveIntensity: intensity,
    fog: true,
  });
  if (flowing) {
    material.customProgramCacheKey = () => mistStart === undefined ? "ao-voxel-water-surface" : "ao-voxel-water-mist";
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
        waterTexel = mix(vec3(0.47, 0.61, 0.66), waterTexel, smoothstep(0.04, 0.92, voxelWaterCoverage));
      `;
      shader.fragmentShader = `uniform float voxelTime;
varying vec3 voxelWorld;
varying vec3 voxelFace;
${mistVarying}${mistStart === undefined ? "" : "uniform float voxelMistStart;\n"}` + shader.fragmentShader.replace(
        "#include <map_fragment>",
        `float waterStep = floor(voxelTime * 10.0) / 16.0;
         float waterTop = step(0.5, voxelFace.y);
         float waterSpan = mix(voxelWorld.x, voxelWorld.z, step(0.5, voxelFace.x));
         vec2 waterFall = vec2(waterSpan * 1.5, voxelWorld.y + waterStep);
         vec2 waterPool = voxelWorld.xz * 0.75 + vec2(waterStep * 0.25, -waterStep * 0.5);
         vec2 waterUv = fract((floor(mix(waterFall, waterPool, waterTop) * 16.0) + 0.5) / 16.0);
         vec3 waterTexel = texture2D(map, waterUv).rgb;
         ${mistFragment}
         diffuseColor.rgb *= waterTexel;`,
      ).replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        vec3 waterView = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
        float waterEdge = pow(1.0 - clamp(dot(normal, waterView), 0.0, 1.0), 2.0);
        float waterCrest = smoothstep(0.25, 0.68, waterTexel.g);
        float waterRill = sin(floor(waterSpan * 16.0) * 0.44 + floor(waterFall.y * 16.0) * 0.32);
        float waterGlint = smoothstep(0.62, 1.0, waterRill) * waterCrest;
        totalEmissiveRadiance += (waterTexel * (0.08 + 0.20 * waterEdge)
          + vec3(0.56, 0.82, 0.92) * (0.20 * waterGlint * (1.0 - 0.45 * waterTop)))
          ${mistStart === undefined ? "" : "* mix(0.24, 1.0, voxelWaterCoverage)"};`,
      );
    };
  } else if (kind === "work") {
    material.customProgramCacheKey = () => "ao-voxel-work";
    material.onBeforeCompile = (shader) => {
      shader.uniforms.voxelTime = phase;
      shader.fragmentShader = "uniform float voxelTime;\n" + shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\n totalEmissiveRadiance *= 0.75 + 0.25 * cos(voxelTime * 4.);",
      );
    };
  }
  return material;
}
