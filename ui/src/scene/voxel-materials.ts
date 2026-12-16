import {
  DataTexture, MeshStandardMaterial, NearestFilter, RGBAFormat, SRGBColorSpace,
} from "three";

const palette = {
  grass: ["#6e9d54", "#8bab60", "#517942", "#b3bc73"],
  earth: ["#655044", "#826653", "#50413d", "#9b7859"],
  shale: ["#53616b", "#667682", "#434e5b", "#7c8992"],
  slate: ["#344956", "#45606e", "#273b4a", "#6a8590"],
  limestone: ["#bcab85", "#e1cea4", "#8e8065", "#a99771"],
  copper: ["#598c7d", "#75ac90", "#396f6e", "#9db492"],
  oak: ["#8d6e46", "#b0905a", "#644b39", "#c1a66b"],
  pine: ["#39554a", "#476954", "#304739", "#64805a"],
  leaves: ["#427258", "#5d8b63", "#345945", "#789b6b"],
  goldleaf: ["#9e9054", "#b7a35e", "#807742", "#c2af6c"],
  window: ["#b08545", "#f8ce75", "#5a4836", "#ebaf58"],
  darkwindow: ["#40505b", "#576b74", "#313d49", "#67818b"],
  lantern: ["#dbad62", "#ffdf96", "#846440", "#ffd076"],
  water: ["#458caa", "#7bbfc9", "#33748e", "#aad9d5"],
  wire: ["#5f848d", "#84adb2", "#415968", "#c0d2c5"],
  packet: ["#ffe285", "#fff7b1", "#eab85b", "#fff4cf"],
  work: ["#b32b38", "#e54855", "#831c29", "#ff6972"],
  cloud: ["#bbcacc", "#c9d1c9", "#a8bcc3", "#d3dad2"],
} as const;

export const voxelKinds = Object.keys(palette) as (keyof typeof palette)[];
export type VoxelKind = (typeof voxelKinds)[number];

function grain(x: number, y: number, seed: number): number {
  const n = Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263) + Math.imul(seed, 1274126177);
  return ((n ^ (n >>> 13)) >>> 0) % 101;
}

function texel(kind: VoxelKind, x: number, y: number, seed: number): number {
  const random = grain(x, y, seed);
  const cluster = grain(Math.floor(x / 3), Math.floor((y + Math.floor(x / 4) % 2) / 3), seed);
  const fleck = grain(Math.floor(x / 2), Math.floor(y / 2), seed + 11);
  if (kind === "window" || kind === "darkwindow" || kind === "lantern") {
    if (x < 2 || x > 13 || y < 2 || y > 13 || x === 8 || (kind !== "lantern" && y === 8)) return 2;
    return y < 5 || fleck > 90 ? 1 : 3;
  }
  if (kind === "oak" || kind === "copper") {
    if (y === 0 || y === 7 || y === 15 || x === (y < 7 ? 10 : 4)) return 2;
    return y === 1 || y === 8 ? 3 : cluster > 77 ? 1 : 0;
  }
  if (kind === "limestone" && (y === 0 || y === 8 || x === (y < 8 ? 5 : 12))) return 2;
  if (kind === "water") {
    if ((x + Math.floor(y / 3) * 5) % 15 < 6 && [3, 9, 14].includes(y)) return x % 3 ? 1 : 3;
    return cluster > 53 ? 0 : 2;
  }
  if (kind === "grass" || kind === "leaves" || kind === "goldleaf" || kind === "pine") {
    if (fleck > 95 && cluster > 78) return 3;
    return cluster > 70 ? 1 : cluster < 22 ? 2 : 0;
  }
  return random > 93 && cluster > 79 ? 3 : cluster > 76 ? 1 : cluster < 22 ? 2 : 0;
}

export function voxelMaterial(kind: VoxelKind, phase: { value: number }): MeshStandardMaterial {
  const colors = palette[kind].map((value) => Number.parseInt(value.slice(1), 16));
  const data = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const rgb = colors[texel(kind, x, y, voxelKinds.indexOf(kind) + 1)];
      data.set([(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, 255], (y * 16 + x) * 4);
    }
  }
  const map = new DataTexture(data, 16, 16, RGBAFormat);
  map.name = `ao-voxel-${kind}-16`;
  map.colorSpace = SRGBColorSpace;
  map.magFilter = map.minFilter = NearestFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  const intensity = kind === "packet" ? 2 : kind === "lantern" ? 0.55 : kind === "window" ? 0.26 : kind === "work" ? 0.65 : 0;
  const material = new MeshStandardMaterial({
    map,
    roughness: kind === "water" ? 0.32 : 0.89,
    emissiveMap: intensity ? map : null,
    emissive: 0xffffff,
    emissiveIntensity: intensity,
    fog: true,
  });
  if (kind === "water") {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.voxelTime = phase;
      shader.fragmentShader = "uniform float voxelTime;\n" + shader.fragmentShader.replace(
        "#include <map_fragment>",
        `vec2 waterUv = fract(vMapUv + vec2(0., floor(voxelTime * 9.) / 16.));
         vec4 waterTexel = texture2D(map, waterUv);
         diffuseColor *= waterTexel;`,
      ).replace("#include <emissivemap_fragment>", `totalEmissiveRadiance += waterTexel.rgb * 0.18;`);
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
