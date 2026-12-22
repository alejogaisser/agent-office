import { BufferAttribute, BufferGeometry, Mesh, ShaderMaterial, type IUniform } from "three";
import type { TravelDir } from "../world-api";
import type { VoxelSky } from "./voxel-sky";

// N7: the bank of clouds of a trip between sessions. The sky is drawn first and cannot cover the islands, so the veil is
// its own full-screen triangle, drawn last, with the sky's own noise (AC10 ties `hash`, `noise` and `cloudShape` to the
// sky's text) and the sky's color uniforms *by reference*: the theme (day or dusk) paints it like the high clouds.

const vertexShader = /* glsl */ `
  varying vec2 veilUv;

  void main() {
    veilUv = position.xy;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 sunDirection;
  uniform vec3 upper;
  uniform vec3 halo;
  uniform float haloStrength;
  uniform vec3 cloudLight;
  uniform vec3 cloudShade;
  uniform float veilCover;
  uniform float veilDir;
  uniform float veilAspect;
  uniform float veilTime;
  varying vec2 veilUv;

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

  // Two octaves, broad puffs with finer lobes (as the sea of clouds of the sky).
  float bank(vec2 p) {
    return cloudShape(p) * 0.75 + cloudShape(p * 2.7 + vec2(4.7, 1.3)) * 0.25;
  }

  void main() {
    // The pattern drifts in steps of 1/12 s like the sky's clouds, and does not follow the camera: the world is swapped
    // under it, and the clouds must not jump.
    vec2 p = veilUv * vec2(veilAspect, 1.0) * 1.35 + vec2(veilTime * 0.16, veilTime * 0.06) + vec2(7.3, 2.1);
    vec3 sun = normalize(sunDirection);
    vec2 sunward = normalize(sun.xz + vec2(0.0001)) * 0.35;
    float body = bank(p);
    float upstream = bank(p + sunward);
    // The bank comes in from the side of the arrow: the dense puffs first, then the whole front.
    float side = veilUv.x * veilDir * 0.5 + 0.5;
    float reach = veilCover * 1.6 - (1.0 - side) * 0.6;
    float alpha = smoothstep(0.0, 0.5, reach - (1.0 - body) * 0.5);
    if (veilCover >= 0.999) alpha = 1.0;
    // The side facing the sun lights up, with a bright rim on the thin edges, as in the high clouds.
    float depth = smoothstep(0.30, 0.70, body);
    float facing = smoothstep(-0.11, 0.12, body - upstream);
    float rim = facing * (1.0 - smoothstep(0.12, 0.56, depth));
    vec3 haloColor = palette(halo);
    vec3 lightColor = mix(palette(cloudLight), haloColor, haloStrength * 0.20);
    vec3 color = mix(palette(cloudShade), lightColor, clamp(0.30 + facing * 0.42 + rim * 0.40 + (1.0 - depth) * 0.12, 0.0, 1.0));
    color = mix(color, palette(upper), (1.0 - depth) * 0.08);

    gl_FragColor = vec4(color, alpha);
    #include <colorspace_fragment>
  }
`;

export interface CloudVeil {
  mesh: Mesh;
  /** `cover` 0..1; `dir` the side the bank enters from; `aspect` width / height; `time` seconds (steps of 1/12). */
  set(cover: number, slide: number, rise: number, dir: TravelDir, aspect: number, time?: number): void;
  dispose(): void;
}

export function createCloudVeil(sky: Pick<VoxelSky, "mesh">): CloudVeil {
  const skyUniforms = (sky.mesh.material as ShaderMaterial).uniforms;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const own = (value: number): IUniform<number> => ({ value });
  const uniforms = {
    sunDirection: skyUniforms.sunDirection, upper: skyUniforms.upper, halo: skyUniforms.halo,
    haloStrength: skyUniforms.haloStrength, cloudLight: skyUniforms.cloudLight, cloudShade: skyUniforms.cloudShade,
    veilCover: own(0), veilDir: own(1), veilAspect: own(1), veilTime: own(0),
  };
  const material = new ShaderMaterial({
    name: "voxel-veil",
    vertexShader,
    fragmentShader,
    uniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "voxel-veil";
  mesh.frustumCulled = false;
  mesh.renderOrder = 1000;
  mesh.castShadow = mesh.receiveShadow = false;
  // Rest draws exactly what it drew before the veil existed.
  mesh.visible = false;

  return {
    mesh,
    set(cover, _slide, _rise, dir, aspect, time = 0) {
      uniforms.veilCover.value = cover;
      uniforms.veilDir.value = dir;
      uniforms.veilAspect.value = aspect;
      uniforms.veilTime.value = time;
      mesh.visible = cover > 0;
    },
    dispose() {
      material.dispose();
      geometry.dispose();
    },
  };
}
