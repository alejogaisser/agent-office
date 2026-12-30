import { FogExp2, type DirectionalLight, type Vector3, type HemisphereLight, type MeshStandardMaterial, type Scene, type WebGLRenderer } from "three";
import type { AtmosphereId } from "../atmosphere";
import type { VoxelKind } from "./voxel-materials";
import type { VoxelSky } from "./voxel-sky";

/** Sky colors are sRGB hex strings; the shader converts them to linear. */
export interface SkyTheme {
  zenith: string;
  upper: string;
  horizon: string;
  /** Warm glow around the sun, strongest near the horizon below it. */
  halo: string;
  haloStrength: number;
  sun: string;
  cloudLight: string;
  cloudShade: string;
  /** How much of the upper sky the high clouds cover (0 to 1). */
  cloudCover: number;
  sea: string;
  seaShade: string;
}

export interface Atmosphere {
  sky: SkyTheme;
  fog: { color: string; density: number };
  hemisphere: { sky: string; ground: string; intensity: number };
  sun: { color: string; intensity: number };
  exposure: number;
  /** Multiplies the emissive blocks (lanterns, windows, glazed, amethyst, gold), not the work beat nor packets. */
  glow: number;
  /** fixes-b: share of the fog the water takes (1 = all of it, as the rest of the scene). */
  waterFog: number;
  /** fixes-c: multiplies the lit water color, per channel, before its fog (1,1,1 = unchanged: the day theme). */
  waterTint: [number, number, number];
}

// The fog is the horizon by construction, so far islands melt into the sky line.
const DAY_HORIZON = "#d3e6f3";
const DUSK_HORIZON = "#76598a";

export const ATMOSPHERES: Record<AtmosphereId, Atmosphere> = {
  dia: {
    sky: {
      zenith: "#3f86de",
      upper: "#6aaae8",
      horizon: DAY_HORIZON,
      halo: "#fff1d6",
      haloStrength: 0.55,
      sun: "#fffbea",
      cloudLight: "#ffffff",
      cloudShade: "#a6bad3",
      cloudCover: 0.45,
      sea: "#f4f8fd",
      seaShade: "#98b1cf",
    },
    fog: { color: DAY_HORIZON, density: 0.0012 },
    hemisphere: { sky: "#cfe6ff", ground: "#8c7a5e", intensity: 1.2 },
    sun: { color: "#fff0d8", intensity: 3.4 },
    exposure: 1.0,
    glow: 1.0,
    waterFog: 1,
    waterTint: [1, 1, 1],
  },
  atardecer: {
    sky: {
      zenith: "#1f2b5e",
      upper: "#4a4a85",
      horizon: DUSK_HORIZON,
      halo: "#ff9a52",
      haloStrength: 1.0,
      sun: "#fff2bf",
      cloudLight: "#ffc58a",
      cloudShade: "#3a3566",
      cloudCover: 0.62,
      sea: "#ffc596",
      seaShade: "#6a4d86",
    },
    fog: { color: DUSK_HORIZON, density: 0.0020 },
    hemisphere: { sky: "#c2d2ff", ground: "#615585", intensity: 1.05 },
    sun: { color: "#ffbc7a", intensity: 4.3 },
    exposure: 1.16,
    glow: 1.8,
    waterFog: 0.15,
    // fixes-c (decision 5 fallback): the dusk light alone turns the falls bluer (191.7° with waterFog 0); a touch
    // less blue and a hair more green brings them back to the day's turquoise (~185°) at the same brightness.
    waterTint: [1, 1.03, 0.94],
  },
};

/** How far from Main (blocks) a world reaches before its fog starts to thin. */
const FOG_REACH = 150;

/**
 * ADR 0057: the fog melts the far islands into the horizon; it is not there to wash out the ones one is looking at. The
 * overview steps back as the world grows, so the fog thins with it. `reach`: from Main to the far edge of the farthest island.
 */
export function fogDensity(id: AtmosphereId, reach: number): number {
  return ATMOSPHERES[id].fog.density * Math.min(1, FOG_REACH / Math.max(1, reach));
}

const unthemed = new Set<VoxelKind>(["work", "packet"]);

export function applyAtmosphere(id: AtmosphereId, t: {
  scene: Scene;
  hemisphere: HemisphereLight;
  sun: DirectionalLight;
  renderer: WebGLRenderer;
  sky: VoxelSky;
  glow: { value: number };
  waterFog: { value: number };
  waterTint: { value: Vector3 };
  materials: Map<VoxelKind, MeshStandardMaterial>;
  baseEmissive: Map<VoxelKind, number>;
}): void {
  const a = ATMOSPHERES[id];
  if (t.scene.fog instanceof FogExp2) {
    t.scene.fog.color.set(a.fog.color);
    t.scene.fog.density = a.fog.density;
  } else {
    t.scene.fog = new FogExp2(a.fog.color, a.fog.density);
  }
  t.hemisphere.color.set(a.hemisphere.sky);
  t.hemisphere.groundColor.set(a.hemisphere.ground);
  t.hemisphere.intensity = a.hemisphere.intensity;
  t.sun.color.set(a.sun.color);
  t.sun.intensity = a.sun.intensity;
  t.renderer.toneMappingExposure = a.exposure;
  t.sky.setTheme(a.sky);
  t.glow.value = a.glow;
  t.waterFog.value = a.waterFog;
  t.waterTint.value.set(...a.waterTint);
  for (const [kind, material] of t.materials) {
    if (unthemed.has(kind)) continue;
    material.emissiveIntensity = (t.baseEmissive.get(kind) ?? 0) * a.glow;
  }
}
