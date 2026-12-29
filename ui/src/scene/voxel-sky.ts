import { BufferAttribute, BufferGeometry, Mesh, ShaderMaterial, Vector3 } from "three";
import type { SkyTheme } from "./voxel-atmosphere";

// F9: the sky is evaluated per pixel from the view direction, so it turns with the free camera (0028),
// its sun sits on the light's `sunDirection`, a sea of clouds lies under the islands and the clouds drift with
// `phase`. One full-screen triangle drawn first, without depth, fog or tone mapping.

const vertexShader = /* glsl */ `
  varying vec3 skyRay;

  void main() {
    vec2 ndc = position.xy;
    // View-space ray through this pixel (the [2][0/1] terms keep setViewOffset honest).
    vec3 view = vec3((ndc.x + projectionMatrix[2][0]) / projectionMatrix[0][0],
                     (ndc.y + projectionMatrix[2][1]) / projectionMatrix[1][1], -1.0);
    skyRay = transpose(mat3(viewMatrix)) * view;
    gl_Position = vec4(ndc, 1.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 sunDirection;
  uniform float skyTime;
  uniform vec3 zenith;
  uniform vec3 upper;
  uniform vec3 horizon;
  uniform vec3 halo;
  uniform float haloStrength;
  uniform vec3 sunColor;
  uniform vec3 cloudLight;
  uniform vec3 cloudShade;
  uniform float cloudCover;
  uniform vec3 sea;
  uniform vec3 seaShade;
  varying vec3 skyRay;

  // Theme colors arrive in sRGB to stay legible to an artist.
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

  // Cloud color and coverage: the side facing the sun lights up, with a bright rim on thin edges.
  vec4 cloudBand(vec2 p, vec2 sunward, float threshold, vec3 shade, vec3 light) {
    float body = cloudShape(p);
    float upstream = cloudShape(p + sunward);
    float depth = smoothstep(threshold, threshold + 0.22, body);
    float facing = smoothstep(-0.11, 0.12, body - upstream);
    float rim = facing * (1.0 - smoothstep(0.12, 0.56, depth));
    vec3 color = mix(shade, light, clamp(0.30 + facing * 0.42 + rim * 0.40 - depth * 0.18, 0.0, 1.0));
    return vec4(color, smoothstep(threshold - 0.025, threshold + 0.10, body));
  }

  void main() {
    vec3 dir = normalize(skyRay);
    // Clouds drift in the steps of the phase (12 per second, 10 at rest), like the water: a capture whose clock lands 1 ms off
    // still gets the same sky.
    float drift = floor(skyTime * 60.0 + 0.5) / 60.0;
    vec3 sun = normalize(sunDirection);
    float toSun = max(dot(dir, sun), 0.0);
    float elevation = dir.y;
    vec3 zenithColor = palette(zenith);
    vec3 upperColor = palette(upper);
    vec3 horizonColor = palette(horizon);
    vec3 haloColor = palette(halo);
    vec3 shadeColor = palette(cloudShade);
    vec3 lightColor = palette(cloudLight);
    vec3 sunward = normalize(vec3(sun.x, 0.0, sun.z) + vec3(0.0001));
    // Azimuthal closeness to the sun: warms the horizon on the sun's side.
    float sunSide = max(dot(normalize(vec3(dir.x, 0.0, dir.z) + vec3(0.0001)), sunward), 0.0);
    float horizonGlow = pow(sunSide, 3.0) * exp(-abs(elevation) * 5.0) * haloStrength;

    vec3 color;
    if (elevation >= 0.0) {
      color = mix(horizonColor, upperColor, smoothstep(0.0, 0.18, elevation));
      color = mix(color, zenithColor, smoothstep(0.16, 0.75, elevation));
      color = mix(color, haloColor, pow(toSun, 6.0) * haloStrength * 0.55);

      // High clouds on a flat ceiling, drifting slowly.
      float lift = elevation + 0.10;
      vec2 ceiling = dir.xz / lift * 1.6 + vec2(drift * 0.16, drift * 0.06);
      float threshold = mix(0.66, 0.40, cloudCover);
      vec4 high = cloudBand(ceiling, sunward.xz * 0.35, threshold, shadeColor,
                            mix(lightColor, haloColor, pow(toSun, 4.0) * haloStrength * 0.5));
      float envelope = smoothstep(0.02, 0.14, elevation) * (1.0 - smoothstep(0.75, 1.0, elevation) * 0.6);
      float distanceFade = exp(-0.45 / max(lift, 0.02) * 0.25);
      color = mix(color, high.rgb, high.a * envelope * 0.92 * distanceFade);
      // Soft wisps that thin out into the horizon haze.
      vec2 wispUv = ceiling * vec2(0.55, 2.2) + vec2(9.0, 3.0);
      float wisp = smoothstep(0.52, 0.80, cloudShape(wispUv)) * envelope * 0.35;
      color = mix(color, lightColor, wisp);
      color = mix(color, horizonColor, (1.0 - smoothstep(0.0, 0.06, elevation)) * 0.55);
    } else {
      // A sea of clouds far below the islands, at y = -140 in world space.
      float depthBelow = max(140.0 + cameraPosition.y, 40.0);
      float travel = depthBelow / max(-elevation, 0.0015);
      vec2 hit = cameraPosition.xz + dir.xz * travel;
      vec2 seaUv = hit * 0.0026 + vec2(drift * 0.6, drift * 0.25) * 0.0026;
      // Cumulus heights: broad puffs with finer lobes; the gradient gives each puff a sunlit and a shaded side.
      vec2 e = vec2(0.035, 0.0);
      float body = cloudShape(seaUv) * 0.75 + cloudShape(seaUv * 2.7 + vec2(4.7, 1.3)) * 0.25;
      float bx = cloudShape(seaUv + e.xy) * 0.75 + cloudShape((seaUv + e.xy) * 2.7 + vec2(4.7, 1.3)) * 0.25;
      float bz = cloudShape(seaUv + e.yx) * 0.75 + cloudShape((seaUv + e.yx) * 2.7 + vec2(4.7, 1.3)) * 0.25;
      float puff = smoothstep(0.34, 0.66, body);
      vec3 slope = normalize(vec3(-(bx - body) * 16.0 * puff, 1.0, -(bz - body) * 16.0 * puff));
      float lambert = clamp(dot(slope, sun) * 0.6 + 0.4, 0.0, 1.0);
      float billow = cloudShape(seaUv * 7.0 + vec2(2.3, 8.8));
      lambert = clamp(lambert + (billow - 0.5) * 0.35 * puff, 0.0, 1.0);
      vec3 seaLight = palette(sea);
      vec3 seaDark = palette(seaShade);
      // Gaps between puffs read as deeper, bluer air; tops catch the sun.
      vec3 gap = mix(seaDark, upperColor, 0.5);
      vec3 seaLit = mix(gap, mix(seaDark, seaLight, smoothstep(0.30, 1.0, lambert)), smoothstep(0.0, 0.55, puff));
      seaLit = mix(seaLit, seaLight, smoothstep(0.70, 1.0, puff) * 0.25);
      seaLit = mix(seaLit, haloColor, pow(toSun, 3.0) * haloStrength * 0.25);
      // Far away the sea melts into the horizon haze.
      float haze = 1.0 - exp(-travel * 0.0006);
      color = mix(seaLit, horizonColor, clamp(haze, 0.0, 1.0));
      color = mix(color, horizonColor, smoothstep(-0.05, 0.0, elevation));
    }

    // The warm band on the sun's side crosses the horizon line, so sky and sea of clouds meet without a seam.
    color = mix(color, haloColor, horizonGlow * 0.6);

    // Sun disc and glare, on the light's own direction.
    float glare = pow(toSun, 220.0) * 0.55 + pow(toSun, 1600.0) * 0.8;
    float disc = smoothstep(0.99955, 0.99975, toSun);
    vec3 sunTint = palette(sunColor);
    color = mix(color, sunTint, clamp(glare, 0.0, 1.0));
    color = mix(color, sunTint * 1.15, disc);

    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

export interface VoxelSky {
  mesh: Mesh;
  setTheme(theme: SkyTheme): void;
  dispose(): void;
}

const srgb = (hex: string) => {
  const value = Number.parseInt(hex.slice(1), 16);
  return new Vector3(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
};

export function createVoxelSky(sunDirection: Vector3, time: { value: number }): VoxelSky {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const color = () => ({ value: new Vector3(1, 1, 1) });
  const uniforms = {
    sunDirection: { value: sunDirection },
    skyTime: time,
    zenith: color(), upper: color(), horizon: color(), halo: color(), haloStrength: { value: 0.5 },
    sunColor: color(), cloudLight: color(), cloudShade: color(), cloudCover: { value: 0.5 },
    sea: color(), seaShade: color(),
  };
  const material = new ShaderMaterial({
    name: "voxel-atmosphere",
    vertexShader,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "voxel-sky";
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.castShadow = mesh.receiveShadow = false;

  return {
    mesh,
    setTheme(theme) {
      uniforms.zenith.value.copy(srgb(theme.zenith));
      uniforms.upper.value.copy(srgb(theme.upper));
      uniforms.horizon.value.copy(srgb(theme.horizon));
      uniforms.halo.value.copy(srgb(theme.halo));
      uniforms.haloStrength.value = theme.haloStrength;
      uniforms.sunColor.value.copy(srgb(theme.sun));
      uniforms.cloudLight.value.copy(srgb(theme.cloudLight));
      uniforms.cloudShade.value.copy(srgb(theme.cloudShade));
      uniforms.cloudCover.value = theme.cloudCover;
      uniforms.sea.value.copy(srgb(theme.sea));
      uniforms.seaShade.value.copy(srgb(theme.seaShade));
    },
    dispose() {
      material.dispose();
      geometry.dispose();
    },
  };
}
