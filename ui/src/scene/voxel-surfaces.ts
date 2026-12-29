import {
  Color, DataArrayTexture, FrontSide, MeshDepthMaterial, MeshStandardMaterial, NearestFilter, RGBADepthPacking,
  NearestMipmapLinearFilter, RGBAFormat, SRGBColorSpace, Vector3, type Texture,
} from "three";
import { mistStarts, tileVariants, voxelKinds, voxelTile, type VoxelKind } from "./voxel-materials";
import { WIND_KINDS, WIND_PERIOD } from "./voxel-motion";

export interface IslandUniforms {
  cut: { value: number };
  tint: { value: Color };
  dormant: { value: boolean };
  flat: { value: boolean };
  fade: { value: number };
  outgoing: { value: boolean };
  /** F10b: the island group's float (its y offset), subtracted from world coordinates so textures stay put. */
  islandLift: { value: number };
  /** ADR 0057: 1 takes the sun's shadow from the mesh; 0 on the island up close, where the shadow map casts it. */
  bakedSun: { value: number };
}

const side = 16;
const layerBytes = side * side * 4;
const index = (kind: VoxelKind) => voxelKinds.indexOf(kind);

function textureArray(layers: (Uint8Array | null)[]): DataArrayTexture {
  const data = new Uint8Array(layerBytes * layers.length);
  layers.forEach((layer, i) => {
    if (layer) data.set(layer, i * layerBytes);
  });
  const texture = new DataArrayTexture(data, side, side, layers.length);
  texture.format = RGBAFormat;
  texture.minFilter = NearestMipmapLinearFilter;
  texture.magFilter = NearestFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

const declareCut = "varying float islandY;";
const applyCut = "if (islandY > islandCut) discard;";
const cubeCoordinates = `
  vec3 localCubePoint(vec3 normal, vec2 uv) {
    vec2 face = uv - 0.5;
    if (normal.x != 0.0) return vec3(normal.x * 0.5, face.y, -normal.x * face.x);
    if (normal.y != 0.0) return vec3(face.x, normal.y * 0.5, -normal.y * face.y);
    return vec3(normal.z * face.x, face.y, normal.z * 0.5);
  }
`;

export function islandDepthMaterial(state: IslandUniforms): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.islandCut = state.cut;
    const shadowVaryings = `${declareCut}
      varying vec3 cubePoint;
      flat varying float cubeHalf;
      flat varying float depthScale;
    `;
    shader.vertexShader = shadowVaryings + cubeCoordinates + "attribute vec4 voxelSurface;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", `
        #include <begin_vertex>
        islandY = position.y;
        cubeHalf = 0.5 * voxelSurface.w;
        cubePoint = localCubePoint(normal, uv) * voxelSurface.w;
        depthScale = -0.5 * projectionMatrix[2][2];
      `);
    // F1 rendered each closed cube's back faces into the directional shadow map.
    // Recover the first cube's exit depth from the exposed entry face of the merged shell.
    shader.fragmentShader = shadowVaryings + "uniform float islandCut;\n" +
      shader.fragmentShader.replace("#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>\n${applyCut}`)
        .replace("#if DEPTH_PACKING == 3200\n\t\tgl_FragColor", `
          vec3 ray = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
          vec3 exitAt = (cubeHalf - sign(ray) * cubePoint) / max(abs(ray), vec3(0.000001));
          float travel = max(0.0, min(exitAt.x, min(exitAt.y, exitAt.z)));
          fragCoordZ += travel * depthScale;
          gl_FragDepth = fragCoordZ;
          #if DEPTH_PACKING == 3200
            gl_FragColor`);
  };
  return material;
}

export function islandSurfaces(sources: Map<VoxelKind, MeshStandardMaterial>, time: { value: number }, aoStrength = 1,
  glow: { value: number } = { value: 1 }, wind: { value: number } = { value: 0 },
  waterFog: { value: number } = { value: 1 }, waterTint: { value: Vector3 } = { value: new Vector3(1, 1, 1) },
  flow: { value: number } = time) {
  // F10b: leaves and crops sway, near and mid detail only. ADR 0057: by vertex and not by cell, so two blocks that touch
  // move their shared edge alike and no crack opens between them.
  const windy = WIND_KINDS.map((kind) => `abs(voxelSurface.x - ${index(kind)}.0) < 0.5`).join(" || ");
  const materials = voxelKinds.map((kind) => sources.get(kind)!);
  const tiles = voxelKinds.flatMap((kind) => Array.from({ length: tileVariants }, (_, variant) => voxelTile(kind, variant)));
  const colors = textureArray(tiles.map((tile) => tile.color));
  colors.colorSpace = SRGBColorSpace;
  const normals = textureArray(tiles.map((tile) => tile.relief));
  const normalMap = sources.get("shale")!.normalMap;
  const params = new Float32Array(voxelKinds.length * 4);
  const mean = new Float32Array(voxelKinds.length * 3);
  for (const [i, tile] of tiles.entries()) {
    const first = Math.floor(i / tileVariants) * 3;
    for (let offset = 0; offset < tile.color.length; offset += 4) {
      for (let channel = 0; channel < 3; channel++) {
        const srgb = tile.color[offset + channel] / 255;
        const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
        mean[first + channel] += linear / (side * side * tileVariants);
      }
    }
  }
  materials.forEach(({ roughness, metalness, emissiveIntensity }, i) =>
    params.set([roughness, metalness, emissiveIntensity, mistStarts.get(voxelKinds[i]) ?? -1], i * 4));
  const vertex = `
    attribute vec4 voxelSurface;
    attribute float voxelOcclusion;
    flat varying vec2 voxelLayerShade;
    flat varying highp uint voxelHash;
    varying float voxelAO;
    varying float voxelSun;
    varying vec2 voxelUv;
    varying vec3 voxelWorld;
    flat varying vec3 voxelFace;
    varying float voxelLocalHeight;
    uniform float islandLift;
    uniform float voxelWind;
    uniform float voxelTime;
    ${declareCut}
    ${cubeCoordinates}
    uint hashCell(ivec3 cell) {
      uvec3 p = uvec3(cell);
      uint h = (p.x * 0x8da6b343u) ^ (p.y * 0xd8163841u) ^ (p.z * 0xcb1ab31fu);
      h = (h ^ (h >> 16u)) * 0x7feb352du;
      h = (h ^ (h >> 15u)) * 0x846ca68bu;
      return h ^ (h >> 16u);
    }
  `;
  const water = `
    float waterStep = floor(voxelTime * 60.0 + 0.5) / 80.0; // 60: the steps of 12 and of 10 per second (ADR 0065)
    float waterTop = step(0.5, voxelFace.y);
    float waterSpan = mix(voxelWorld.x, voxelWorld.z, step(0.5, voxelFace.x));
    vec2 waterFall = vec2(waterSpan * 1.35, voxelWorld.y + waterStep * 1.3);
    vec2 waterPool = voxelWorld.xz * 0.75 + vec2(waterStep * 0.35, -waterStep * 0.55);
    vec2 waterCoords = mix(waterFall, waterPool, waterTop);
    vec2 waterUv = fract((floor(waterCoords * 16.0) + 0.5) / 16.0);
    vec3 texel = islandFlat ? voxelMean[int(layer)]
      : textureGrad(voxelColors, vec3(waterUv, tileLayer), dFdx(waterCoords), dFdy(waterCoords)).rgb;
    // ADR 0057: deep and shallow patches in the pools, and lumps that go down the falls: tones wider than one block.
    float waterLump = sin(floor(waterSpan * 2.0) * 1.9 + floor(waterFall.y * 0.6) * 1.7) * 0.5
      + sin(floor(waterSpan) * 2.7 - floor(waterFall.y * 0.25) * 2.3) * 0.5;
    float waterDepth = sin(floor(voxelWorld.x) * 0.55 + sin(floor(voxelWorld.z) * 0.4) * 1.6) * cos(floor(voxelWorld.z) * 0.62);
    if (!islandFlat) texel *= 1.0 + mix(0.16 * waterLump, 0.18 * waterDepth, waterTop);
    float coverage = 1.0;
    if (!islandFlat && surface.w >= 0.0) {
      coverage = surface.w + clamp(voxelLocalHeight, 0.0, 1.0) / 3.0;
      vec3 cell = floor((voxelWorld + vec3(0.007)) * 32.0);
      float grain = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
      if (grain > coverage) discard;
      texel = mix(vec3(0.72, 0.95, 0.94), texel, smoothstep(0.04, 0.92, coverage));
    }
  `;
  const waterEmission = `
    vec3 waterView = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
    float edge = pow(1.0 - clamp(dot(normal, waterView), 0.0, 1.0), 2.0);
    float crest = smoothstep(0.32, 0.85, texel.b);
    float rill = sin(floor(waterSpan * 16.0) * 0.52 + floor(waterFall.y * 16.0) * 0.38);
    float glint = smoothstep(0.58, 1.0, rill) * crest;
    float streak = (1.0 - waterTop) * smoothstep(0.75, 1.0, sin(floor(waterSpan * 16.0) * 0.9 + floor(waterFall.y * 16.0) * 0.25));
    float mistBrightness = surface.w < 0.0 ? 1.0 : mix(0.35, 1.0, coverage);
    totalEmissiveRadiance += islandFlat ? texel * 0.12 : (texel * (0.12 + 0.26 * edge)
      + vec3(0.70, 1.0, 0.95) * (0.28 * glint * (1.0 - 0.35 * waterTop))
      + vec3(0.86, 1.0, 0.97) * (0.22 * streak)) * mistBrightness;
  `;
  return {
    /** fixes-e: the two texture arrays, so the boot can upload them (`initTexture`) before any island needs them. */
    textures(): Texture[] {
      return [colors, normals];
    },
    create(state: IslandUniforms, liquid: boolean): MeshStandardMaterial {
      const material = new MeshStandardMaterial({
        normalMap: liquid ? null : normalMap, emissive: 0xffffff, emissiveIntensity: liquid ? 0 : 1,
        shadowSide: FrontSide,
      });
      material.customProgramCacheKey = () => liquid ? "voxel-island-liquid-t1" : "voxel-island-solid-t1";
      material.onBeforeCompile = (shader) => {
        // fixes-d: liquids read `voxelTime` from `flow` («Mundo vivo»: still at 0 with it off); nothing else in them
        // depends on the time (no lantern or wind in water), so the solids keep the ambient clock.
        Object.assign(shader.uniforms, { voxelTime: liquid ? flow : time, voxelColors: { value: colors },
          voxelNormals: { value: normals }, voxelParams: { value: params }, islandCut: state.cut,
          islandTint: state.tint, islandDormant: state.dormant, voxelAoStrength: { value: aoStrength },
          islandFlat: state.flat, islandFade: state.fade, islandOutgoing: state.outgoing, voxelMean: { value: mean },
          voxelGlow: glow, islandLift: state.islandLift, islandBakedSun: state.bakedSun, voxelWind: wind, voxelWaterFog: waterFog,
          voxelWaterTint: waterTint });
        shader.vertexShader = vertex + shader.vertexShader.replace("#include <begin_vertex>", `
          #include <begin_vertex>
          islandY = position.y;
          voxelLayerShade = voxelSurface.xy;
          voxelUv = uv;
          voxelFace = abs(normal);
          voxelLocalHeight = voxelSurface.z + 0.5;
          // F10b: world coordinates at rest height, so the float never changes a tile, a tone or the water.
          voxelWorld = (modelMatrix * vec4(position, 1.0)).xyz - vec3(0.0, islandLift, 0.0);
          vec3 worldCenter = voxelWorld - mat3(modelMatrix) * localCubePoint(normal, uv) * voxelSurface.w;
          voxelHash = hashCell(ivec3(floor(worldCenter + 0.5)));
          if (voxelWind > 0.0 && voxelSurface.w < 3.0 && (${windy})) {
            float sway = voxelWind * sin(6.2831853 * voxelTime / ${WIND_PERIOD.toFixed(2)} + 0.35 * (voxelWorld.x + voxelWorld.z));
            transformed.xz += sway * vec2(0.8, 0.6);
          }
          // Two numbers in one attribute (voxel-mesh.ts): contact light 0–3, plus 4 for each quarter of the sun it misses.
          float sunMissing = floor(voxelOcclusion / 4.0);
          voxelAO = 0.58 + 0.14 * (voxelOcclusion - 4.0 * sunMissing);
          voxelSun = 1.0 - 0.25 * sunMissing;
        `);
        shader.fragmentShader = `
          ${declareCut}
          flat varying vec2 voxelLayerShade;
          flat varying highp uint voxelHash;
          varying float voxelAO;
          varying float voxelSun;
          varying vec2 voxelUv;
          varying vec3 voxelWorld;
          flat varying vec3 voxelFace;
          varying float voxelLocalHeight;
          uniform highp sampler2DArray voxelColors;
          uniform highp sampler2DArray voxelNormals;
          uniform vec4 voxelParams[${voxelKinds.length}];
          uniform vec3 voxelMean[${voxelKinds.length}];
          uniform float voxelTime;
          uniform float islandCut;
          uniform vec3 islandTint;
          uniform bool islandDormant;
          uniform bool islandFlat;
          uniform float islandFade;
          uniform bool islandOutgoing;
          uniform float voxelAoStrength;
          uniform float islandBakedSun;
          uniform float voxelGlow;
          uniform float voxelWaterFog;
          uniform vec3 voxelWaterTint;
        ` + shader.fragmentShader.replace("#include <map_fragment>", `
          ${applyCut}
          if (islandFade < 1.0) {
            const int bayer[16] = int[16](0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5);
            ivec2 pixel = ivec2(gl_FragCoord.xy) % 4;
            float threshold = (float(bayer[pixel.y * 4 + pixel.x]) + 0.5) / 16.0;
            if (islandOutgoing ? threshold < islandFade : threshold >= islandFade) discard;
          }
          float layer = voxelLayerShade.x;
          if (islandDormant && (layer == ${index("window")}.0 || layer == ${index("lantern")}.0)) layer = ${index("darkwindow")}.0;
          vec4 surface = voxelParams[int(layer)];
          float tileLayer = layer * ${tileVariants}.0 + float(voxelHash % ${tileVariants}u);
          float tone = 1.0 + (float((voxelHash >> 8u) & 255u) / 255.0 - 0.5) * 0.08;
          ${liquid ? water : `vec3 texel = islandFlat ? voxelMean[int(layer)]
            : texture(voxelColors, vec3(voxelUv, tileLayer)).rgb;`}
          diffuseColor.rgb *= texel * (islandTint * voxelLayerShade.y * tone);
        `).replace("#include <roughnessmap_fragment>", "float roughnessFactor = surface.x;")
          .replace("#include <metalnessmap_fragment>", "float metalnessFactor = surface.y;")
          .replace("#include <normal_fragment_maps>", liquid ? "" : `
            if (!islandFlat) {
              vec4 relief = texture(voxelNormals, vec3(vNormalMapUv, tileLayer));
              if (relief.a > 0.0) normal = normalize(tbn * (relief.xyz * 2.0 - 1.0));
            }
          `)
          .replace("#include <emissivemap_fragment>", liquid ? waterEmission : `
            // Stepped at 12 per second like the water, so a capture clock 1 ms off draws the same pixels.
            float glow = layer == ${index("amethyst")}.0 ? 0.88 + 0.16 * sin(floor(voxelTime * 60.0 + 0.5) / 60.0 * 2.2) : 1.0;
            // F9: lanterns and windows flicker in steps, each block on its own beat; still at voxelTime 0.
            float flicker = float((voxelHash >> 3u) % 97u) / 97.0;
            float beat = fract(sin(floor(voxelTime * 6.0) * 12.9898 + flicker * 78.233) * 43758.5453);
            float lit = voxelTime == 0.0 ? 1.0 : beat;
            if (layer == ${index("lantern")}.0) glow = 0.90 + 0.10 * lit;
            else if (layer == ${index("window")}.0) glow = 0.96 + 0.04 * lit;
            totalEmissiveRadiance *= texel * (surface.z * glow * voxelGlow);
          `).replace("#include <aomap_fragment>", `
            #include <aomap_fragment>
            float contact = mix(1.0, voxelAO, voxelAoStrength);
            float sunlight = contact * mix(1.0, voxelSun, islandBakedSun);
            reflectedLight.directDiffuse *= sunlight;
            reflectedLight.indirectDiffuse *= contact;
            reflectedLight.directSpecular *= sunlight;
            reflectedLight.indirectSpecular *= contact;
          `);
        // fixes-b: the water takes only part of the fog (Atmosphere.waterFog), so the falls keep their hue at dusk.
        // At 1 it is three's fog_fragment unchanged (fogFactor * 1.0 is exact): the day theme draws the same pixels.
        // fixes-c: before the fog, Atmosphere.waterTint multiplies the lit color (x * 1.0 is exact too).
        if (liquid) {
          shader.fragmentShader = shader.fragmentShader.replace("#include <fog_fragment>", `
            gl_FragColor.rgb *= voxelWaterTint;
            #ifdef USE_FOG
              #ifdef FOG_EXP2
                float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
              #else
                float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
              #endif
              gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor * voxelWaterFog );
            #endif
          `);
        }
      };
      return material;
    },
    dispose() {
      colors.dispose();
      normals.dispose();
    },
  };
}
