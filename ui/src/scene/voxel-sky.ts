import {
  BufferAttribute, BufferGeometry, Camera, LinearFilter, Mesh, Scene, ShaderMaterial,
  SRGBColorSpace, WebGLRenderTarget, type Texture, type WebGLRenderer,
} from "three";

const MAX_WIDTH = 768;
const MAX_HEIGHT = 432;

const vertexShader = /* glsl */ `
  varying vec2 skyUv;

  void main() {
    skyUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform float aspect;
  varying vec2 skyUv;

  // Colors are expressed in sRGB to make the palette legible to an artist.
  vec3 palette(vec3 value) {
    return pow(value, vec3(2.2));
  }

  float hash(vec2 p) {
    vec3 h = fract(vec3(p.xyx) * 0.1031);
    h += dot(h, h.yzx + 33.33);
    return fract((h.x + h.y) * h.z);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 w = fract(p);
    w = w * w * (3.0 - 2.0 * w);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), w.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0)), w.x), w.y);
  }

  float cloudShape(vec2 p) {
    const mat2 rotation = mat2(0.80, -0.60, 0.60, 0.80);
    float broad = noise(p);
    p = rotation * p * 2.08 + vec2(3.1, 9.2);
    float lobes = noise(p);
    p = rotation * p * 2.12 + vec2(1.8, 4.6);
    float edges = noise(p);
    p = rotation * p * 2.20 + vec2(5.4, 8.1);
    return broad * 0.53 + lobes * 0.26 + edges * 0.14 + noise(p) * 0.07;
  }

  vec4 cloudBand(vec2 p, vec2 sunward, float threshold, float warmth) {
    float body = cloudShape(p);
    float upstream = cloudShape(p + sunward);
    float depth = smoothstep(threshold, threshold + 0.22, body);
    float facing = smoothstep(-0.11, 0.12, body - upstream);
    float rim = facing * (1.0 - smoothstep(0.12, 0.56, depth));
    vec3 coldShade = mix(palette(vec3(0.15, 0.20, 0.39)),
                         palette(vec3(0.41, 0.23, 0.43)), warmth);
    vec3 coolLight = palette(vec3(0.58, 0.52, 0.77));
    vec3 goldLight = palette(vec3(1.0, 0.72, 0.48));
    vec3 light = mix(coolLight, goldLight, warmth);
    vec3 color = mix(coldShade, light, clamp(0.12 + facing * 0.48 + rim * 0.56, 0.0, 1.0));
    return vec4(color, smoothstep(threshold - 0.025, threshold + 0.10, body));
  }

  void main() {
    vec2 p = vec2((skyUv.x - 0.5) * aspect, skyUv.y);
    vec2 sun = vec2(-0.34 * aspect, 0.88);
    float distanceToSun = length(p - sun);
    float sunHalo = exp(-3.8 * distanceToSun);
    vec3 zenith = palette(vec3(0.12, 0.17, 0.37));
    vec3 twilight = palette(vec3(0.33, 0.29, 0.52));
    vec3 lowerAir = palette(vec3(0.23, 0.28, 0.49));
    vec3 warmHorizon = palette(vec3(0.99, 0.55, 0.31));
    vec3 roseHorizon = palette(vec3(0.57, 0.34, 0.56));
    vec3 horizon = mix(roseHorizon, warmHorizon, sunHalo);
    vec3 sky = mix(lowerAir, twilight, smoothstep(0.08, 0.60, p.y));
    sky = mix(sky, zenith, smoothstep(0.46, 1.0, p.y));
    sky = mix(sky, horizon, exp(-abs(p.y - 0.72) * 2.8 - abs(p.x - sun.x) * 4.7) * 0.64);

    // Perspective-compressed high wisps and broader foreground cumulus banks.
    float wispEnvelope = smoothstep(0.56, 0.89, p.y);
    vec2 wispUv = p * vec2(9.2, 15.0) + vec2(0.3, 6.6 + p.x * 1.8);
    vec4 wisps = cloudBand(wispUv, vec2(-0.20, 0.30), 0.47, 0.20 + sunHalo * 0.78);
    sky = mix(sky, wisps.rgb, wisps.a * wispEnvelope * 0.86);

    float sunDisc = 1.0 - smoothstep(0.026, 0.029, distanceToSun);
    vec3 whiteGold = palette(vec3(1.0, 0.95, 0.75));
    vec2 sunOffset = p - sun;
    float rayAngle = atan(sunOffset.x, max(0.001, -sunOffset.y));
    vec3 rayDelta = (vec3(rayAngle) - vec3(-0.35, 0.20, 0.59)) * vec3(14.0, 8.0, 19.0);
    float rayProfile = dot(exp(-rayDelta * rayDelta), vec3(0.37, 0.52, 0.26));
    float rays = rayProfile * exp(-4.8 * distanceToSun) * smoothstep(0.015, 0.095, -sunOffset.y);
    sky = mix(sky, whiteGold, sunHalo * 0.07 + exp(-17.0 * distanceToSun) * 0.60 + rays * 0.28);
    sky = mix(sky, whiteGold, sunDisc);

    float horizonBank = pow(max(0.0, 1.0 - abs(p.y - 0.49) * 7.3), 1.6);
    vec2 bankUv = p * vec2(8.8, 18.0) + vec2(17.0, 3.2 + p.x * 0.8);
    vec4 bank = cloudBand(bankUv, vec2(-0.25, 0.25), 0.47, 0.15 + sunHalo * 0.66);
    sky = mix(sky, bank.rgb, bank.a * horizonBank * 0.56);

    // Shape broad lobes, with separate sunlit cloud crests and shaded hollows.
    vec2 billowUv = p * vec2(4.8, 8.7) + vec2(20.0, 1.4 - p.x * 0.65);
    billowUv += vec2(noise(billowUv * 0.58 + 7.3) - 0.5,
                     noise(billowUv * 0.69 + 3.4) - 0.5) * 0.75;
    float bankTop = 0.21 + noise(vec2(p.x * 3.0 + 9.1, 6.3)) * 0.15;
    float bankDepth = 1.0 - smoothstep(bankTop - 0.12, bankTop, p.y);
    vec4 billows = cloudBand(billowUv, vec2(-0.30, 0.33), 0.43, 0.19 + sunHalo * 0.65);
    sky = mix(sky, billows.rgb, billows.a * bankDepth * 0.93);

    gl_FragColor = vec4(sky, 1.0);
  }
`;

/** The atmosphere is baked on viewport-class changes and sampled as a regular scene background. */
export function createVoxelSky(renderer: WebGLRenderer): {
  resize(width: number, height: number): Texture;
  builds(): number;
  dispose(): void;
} {
  const scene = new Scene();
  const camera = new Camera();
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const material = new ShaderMaterial({
    name: "voxel-atmosphere",
    vertexShader,
    fragmentShader,
    uniforms: { aspect: { value: 1.75 } },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const screen = new Mesh(geometry, material);
  screen.frustumCulled = false;
  scene.add(screen);

  const target = new WebGLRenderTarget(1, 1, {
    colorSpace: SRGBColorSpace,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    generateMipmaps: false,
    depthBuffer: false,
  });
  target.texture.name = "voxel-atmosphere-bake";
  let aspectClass = 0;
  let count = 0;

  return {
    resize(width, height) {
      const aspect = Math.max(0.5, Math.min(3, width / Math.max(1, height)));
      const nextClass = Math.round(aspect * 8) / 8;
      if (nextClass === aspectClass) return target.texture;

      const bakeHeight = Math.min(MAX_HEIGHT, Math.round(MAX_WIDTH / nextClass));
      const bakeWidth = Math.min(MAX_WIDTH, Math.round(bakeHeight * nextClass));
      target.setSize(bakeWidth, bakeHeight);
      material.uniforms.aspect.value = nextClass;

      // Three switches and restores the viewport and scissor with each render target.
      const previous = renderer.getRenderTarget();
      const cubeFace = renderer.getActiveCubeFace();
      const mipmap = renderer.getActiveMipmapLevel();
      const autoReset = renderer.info.autoReset;
      try {
        renderer.info.autoReset = false;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        aspectClass = nextClass;
        count++;
      } finally {
        renderer.setRenderTarget(previous, cubeFace, mipmap);
        renderer.info.autoReset = autoReset;
      }
      return target.texture;
    },
    builds: () => count,
    dispose() {
      target.dispose();
      material.dispose();
      geometry.dispose();
    },
  };
}
