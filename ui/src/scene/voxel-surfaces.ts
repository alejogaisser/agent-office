import {
  Color, DataArrayTexture, FrontSide, MeshDepthMaterial, MeshStandardMaterial, NearestFilter, RGBADepthPacking,
  RGBAFormat, SRGBColorSpace, type DataTexture, type Texture,
} from "three";
import { mistStarts, voxelKinds, type VoxelKind } from "./voxel-materials";

export interface IslandUniforms {
  cut: { value: number };
  tint: { value: Color };
  dormant: { value: boolean };
}

const side = 16;
const layerBytes = side * side * 4;
const index = (kind: VoxelKind) => voxelKinds.indexOf(kind);

function textureArray(layers: (Texture | null)[]): DataArrayTexture {
  const data = new Uint8Array(layerBytes * layers.length);
  layers.forEach((layer, i) => {
    if (layer) data.set((layer as DataTexture).image.data, i * layerBytes);
  });
  const texture = new DataArrayTexture(data, side, side, layers.length);
  texture.format = RGBAFormat;
  texture.minFilter = texture.magFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

const declareCut = "varying float islandY;";
const applyCut = "if (islandY > islandCut) discard;";

export function islandDepthMaterial(state: IslandUniforms): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.islandCut = state.cut;
    const shadowVaryings = `${declareCut}
      varying vec3 cubePoint;
      flat varying float cubeHalf;
      flat varying float depthScale;
    `;
    shader.vertexShader = shadowVaryings + "attribute vec4 voxelSurface;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", `
        #include <begin_vertex>
        islandY = position.y;
        vec2 face = uv - 0.5;
        cubeHalf = 0.5 * voxelSurface.w;
        if (normal.x != 0.0) cubePoint = vec3(normal.x * 0.5, face.y, -normal.x * face.x);
        else if (normal.y != 0.0) cubePoint = vec3(face.x, normal.y * 0.5, -normal.y * face.y);
        else cubePoint = vec3(normal.z * face.x, face.y, normal.z * 0.5);
        cubePoint *= voxelSurface.w;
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

export function islandSurfaces(sources: Map<VoxelKind, MeshStandardMaterial>, time: { value: number }) {
  const materials = voxelKinds.map((kind) => sources.get(kind)!);
  const colors = textureArray(materials.map((material) => material.map));
  colors.colorSpace = SRGBColorSpace;
  const normals = textureArray(materials.map((material) => material.normalMap));
  const normalMap = sources.get("shale")!.normalMap;
  const params = new Float32Array(voxelKinds.length * 4);
  materials.forEach(({ roughness, metalness, emissiveIntensity }, i) =>
    params.set([roughness, metalness, emissiveIntensity, mistStarts.get(voxelKinds[i]) ?? -1], i * 4));
  const vertex = `
    attribute vec4 voxelSurface;
    flat varying vec2 voxelLayerShade;
    varying vec2 voxelUv;
    varying vec3 voxelWorld;
    flat varying vec3 voxelFace;
    varying float voxelLocalHeight;
    ${declareCut}
  `;
  const water = `
    float waterStep = floor(voxelTime * 12.0) / 16.0;
    float waterTop = step(0.5, voxelFace.y);
    float waterSpan = mix(voxelWorld.x, voxelWorld.z, step(0.5, voxelFace.x));
    vec2 waterFall = vec2(waterSpan * 1.35, voxelWorld.y + waterStep * 1.3);
    vec2 waterPool = voxelWorld.xz * 0.75 + vec2(waterStep * 0.35, -waterStep * 0.55);
    vec2 waterUv = fract((floor(mix(waterFall, waterPool, waterTop) * 16.0) + 0.5) / 16.0);
    vec3 texel = texture(voxelColors, vec3(waterUv, layer)).rgb;
    float coverage = 1.0;
    if (surface.w >= 0.0) {
      coverage = surface.w + clamp(voxelLocalHeight, 0.0, 1.0) / 3.0;
      vec3 cell = floor((voxelWorld + vec3(0.007)) * 32.0);
      float grain = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
      if (grain > coverage) discard;
      texel = mix(vec3(0.68, 0.84, 0.98), texel, smoothstep(0.04, 0.92, coverage));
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
    totalEmissiveRadiance += (texel * (0.12 + 0.26 * edge)
      + vec3(0.66, 0.88, 1.0) * (0.28 * glint * (1.0 - 0.35 * waterTop))
      + vec3(0.85, 0.95, 1.0) * (0.22 * streak)) * mistBrightness;
  `;
  return {
    create(state: IslandUniforms, liquid: boolean): MeshStandardMaterial {
      const material = new MeshStandardMaterial({
        normalMap: liquid ? null : normalMap, emissive: 0xffffff, emissiveIntensity: liquid ? 0 : 1,
        shadowSide: FrontSide,
      });
      material.customProgramCacheKey = () => liquid ? "voxel-island-liquid" : "voxel-island-solid";
      material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, { voxelTime: time, voxelColors: { value: colors },
          voxelNormals: { value: normals }, voxelParams: { value: params }, islandCut: state.cut,
          islandTint: state.tint, islandDormant: state.dormant });
        shader.vertexShader = vertex + shader.vertexShader.replace("#include <begin_vertex>", `
          #include <begin_vertex>
          islandY = position.y;
          voxelLayerShade = voxelSurface.xy;
          voxelUv = uv;
          voxelFace = abs(normal);
          voxelLocalHeight = voxelSurface.z + 0.5;
          voxelWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        `);
        shader.fragmentShader = `
          ${declareCut}
          flat varying vec2 voxelLayerShade;
          varying vec2 voxelUv;
          varying vec3 voxelWorld;
          flat varying vec3 voxelFace;
          varying float voxelLocalHeight;
          uniform highp sampler2DArray voxelColors;
          uniform highp sampler2DArray voxelNormals;
          uniform vec4 voxelParams[${voxelKinds.length}];
          uniform float voxelTime;
          uniform float islandCut;
          uniform vec3 islandTint;
          uniform bool islandDormant;
        ` + shader.fragmentShader.replace("#include <map_fragment>", `
          ${applyCut}
          float layer = voxelLayerShade.x;
          if (islandDormant && (layer == ${index("window")}.0 || layer == ${index("lantern")}.0)) layer = ${index("darkwindow")}.0;
          vec4 surface = voxelParams[int(layer)];
          ${liquid ? water : "vec3 texel = texture(voxelColors, vec3(voxelUv, layer)).rgb;"}
          diffuseColor.rgb *= texel * (islandTint * voxelLayerShade.y);
        `).replace("#include <roughnessmap_fragment>", "float roughnessFactor = surface.x;")
          .replace("#include <metalnessmap_fragment>", "float metalnessFactor = surface.y;")
          .replace("#include <normal_fragment_maps>", liquid ? "" : `
            vec4 relief = texture(voxelNormals, vec3(vNormalMapUv, layer));
            if (relief.a > 0.0) normal = normalize(tbn * (relief.xyz * 2.0 - 1.0));
          `)
          .replace("#include <emissivemap_fragment>", liquid ? waterEmission : `
            float glow = layer == ${index("amethyst")}.0 ? 0.88 + 0.16 * sin(voxelTime * 2.2) : 1.0;
            totalEmissiveRadiance *= texel * (surface.z * glow);
          `);
      };
      return material;
    },
    dispose() {
      colors.dispose();
      normals.dispose();
    },
  };
}
