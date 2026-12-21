import {
  type BufferGeometry, Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshStandardMaterial, type Scene,
} from "three";
import type { MeshedRecipe } from "./voxel-mesh";
import { hash01 } from "./voxel-motion";

// F10b · Living world: waterfall spray falling into the void and low cube clouds drifting under the islands, two
// instanced meshes of unit cubes (V-AC1). Everything is a pure function of the quantized phase `t`, so two captures on
// the same fake clock match. Neither uses red (V-AC5): spray is foam and water, clouds are the sky's whites.

/** Most spray emitters per island, drops per emitter, how far a drop falls (blocks) and how long it takes (s). */
export const SPRAY_EMITTERS = 6;
export const SPRAY_DROPS = 12;
export const SPRAY_FALL = 14;
export const SPRAY_SECONDS = 2.4;
/** Cloud groups, and how far under the lowest island their ceiling stays at least. */
export const PUFF_GROUPS = 8;
export const PUFF_CLEARANCE = 4;

const sprayTones = [0xe2fbf8, 0xb8f2ee, 0x9fe8e4, 0xffffff].map((hex) => new Color(hex));
const puffTones = [0xf4f7fb, 0xeef1f8, 0xe1e7f1, 0xd4d9e6].map((hex) => new Color(hex));
/** Wind heading on the ground plane, shared with the leaves' sway (voxel-surfaces.ts). */
const windX = 0.8, windZ = 0.6;

export interface LifeIsland {
  id: string;
  recipe: MeshedRecipe;
  center: { x: number; y: number; z: number };
}

type Level = "near" | "mid" | "far" | undefined;
interface Emitter { x: number; y: number; z: number }
interface Puff { x: number; z: number; y: number; speed: number; cubes: { dx: number; dy: number; dz: number; size: number; tone: number }[] }

/**
 * Bottom faces of water, foam and mist blocks with nothing under them: where a waterfall leaves the island. Up to
 * SPRAY_EMITTERS, lowest first and at least 3 blocks apart, in the recipe's local coordinates.
 */
export function sprayEmitters(recipe: Pick<MeshedRecipe, "liquid">): Emitter[] {
  const { positions, normals, surfaces } = recipe.liquid;
  const cells = new Set<string>();
  const bottoms: Emitter[] = [];
  const key = (x: number, y: number, z: number) => `${Math.round(x * 2)},${Math.round(y * 2)},${Math.round(z * 2)}`;
  for (let v = 0; v + 3 < positions.length / 3; v += 4) {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) {
      x += positions[(v + k) * 3] / 4;
      y += positions[(v + k) * 3 + 1] / 4;
      z += positions[(v + k) * 3 + 2] / 4;
    }
    const half = surfaces[v * 4 + 3] / 2;
    const [nx, ny, nz] = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]];
    cells.add(key(x - nx * half, y - ny * half, z - nz * half));
    if (ny === -1 && half === 0.5) bottoms.push({ x, y, z });
  }
  const open = bottoms.filter(({ x, y, z }) => !cells.has(key(x, y - 0.5, z)))
    .sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
  const chosen: Emitter[] = [];
  for (const emitter of open) {
    if (chosen.length >= SPRAY_EMITTERS) break;
    if (chosen.every((other) => Math.hypot(other.x - emitter.x, other.z - emitter.z) >= 3)) chosen.push(emitter);
  }
  return chosen;
}

/** Drop `k` of an emitter at `t`: offset from the emitter and size. `seed` spreads the emitters' beats apart. */
export function sprayDrop(k: number, seed: number, t: number) {
  const a = hash01(`${seed}:${k}:a`), b = hash01(`${seed}:${k}:b`), c = hash01(`${seed}:${k}:c`);
  const u = (t / SPRAY_SECONDS + k / SPRAY_DROPS + a * 0.37) % 1;
  const fall = SPRAY_FALL * u ** 1.6;
  const drift = 1.6 * u;
  return {
    dx: (b - 0.5) * 0.9 + windX * drift + (b - 0.5) * 2.8 * u,
    dy: -0.3 - fall,
    dz: (c - 0.5) * 0.9 + windZ * drift + (c - 0.5) * 2.8 * u,
    size: 0.56 * (1 - 0.6 * u),
    tone: Math.floor(c * sprayTones.length),
  };
}

function puffShape(group: number): Puff["cubes"] {
  const count = 16 + Math.floor(hash01(`puff:${group}:n`) * 9);
  const radius = 6 + 5 * hash01(`puff:${group}:r`);
  const cubes: Puff["cubes"] = [];
  for (let j = 0; j < count; j++) {
    const angle = 2 * Math.PI * hash01(`puff:${group}:${j}:a`);
    const reach = radius * Math.sqrt(hash01(`puff:${group}:${j}:d`));
    const size = 3.5 + 1.5 * hash01(`puff:${group}:${j}:s`);
    // The middle of the cloud piles up a second layer: a flat-bottomed cube cloud.
    const raised = reach < radius * 0.5 ? size * 0.55 : 0;
    cubes.push({ dx: Math.cos(angle) * reach * 1.4, dy: raised, dz: Math.sin(angle) * reach * 0.8, size,
      tone: Math.floor(hash01(`puff:${group}:${j}:t`) * puffTones.length) });
  }
  return cubes;
}

function instanced(scene: Scene, geometry: BufferGeometry, material: MeshStandardMaterial, capacity: number,
  name: string): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  scene.add(mesh);
  return mesh;
}

export function createLife(scene: Scene, geometry: BufferGeometry) {
  const sprayMaterial = new MeshStandardMaterial({ color: 0xffffff, emissive: 0x9fe8e4, emissiveIntensity: 0.45,
    roughness: 0.25 });
  const puffMaterial = new MeshStandardMaterial({ color: 0xffffff, emissive: 0xc8d4e8, emissiveIntensity: 0.32,
    roughness: 1 });
  const matrix = new Matrix4();
  const emitters = new Map<string, Emitter[]>();
  let spray = instanced(scene, geometry, sprayMaterial, 64, "voxel-life-spray");
  const puffCubes = Array.from({ length: PUFF_GROUPS }, (_, g) => puffShape(g));
  const puffMesh = instanced(scene, geometry, puffMaterial, puffCubes.reduce((n, cubes) => n + cubes.length, 0),
    "voxel-life-puffs");
  let list: LifeIsland[] = [];
  let bounds = { minX: 0, maxX: 0, minZ: 0, maxZ: 0, minBottom: 0 };
  let sprayStats: { id: string; emitters: number; drops: number; emitterY: number; above: number }[] = [];
  let puffStats = { count: 0, cubes: 0, meanX: 0, top: 0, minBottom: 0 };

  return {
    /** Finds the emitters of a recipe ahead of its first island (boot warm-up). */
    warm(recipe: LifeIsland["recipe"]) {
      if (!emitters.has(recipe.id)) emitters.set(recipe.id, sprayEmitters(recipe));
    },
    /** The islands on screen; emitters are found once per recipe. */
    setRecipes(islands: LifeIsland[]) {
      list = islands;
      for (const { recipe } of islands) if (!emitters.has(recipe.id)) emitters.set(recipe.id, sprayEmitters(recipe));
      const needed = islands.reduce((n, { recipe }) => n + emitters.get(recipe.id)!.length * SPRAY_DROPS, 0);
      if (needed > spray.instanceMatrix.count) {
        scene.remove(spray);
        spray.dispose();
        spray = instanced(scene, geometry, sprayMaterial, 2 ** Math.ceil(Math.log2(needed)), "voxel-life-spray");
      }
      bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, minBottom: Infinity };
      for (const { center, recipe } of islands) {
        bounds.minX = Math.min(bounds.minX, center.x - recipe.halfX);
        bounds.maxX = Math.max(bounds.maxX, center.x + recipe.halfX);
        bounds.minZ = Math.min(bounds.minZ, center.z - recipe.halfZ);
        bounds.maxZ = Math.max(bounds.maxZ, center.z + recipe.halfZ);
        bounds.minBottom = Math.min(bounds.minBottom, center.y + recipe.bottom);
      }
      if (!islands.length) bounds = { minX: 0, maxX: 0, minZ: 0, maxZ: 0, minBottom: 0 };
    },
    /**
     * Places spray and clouds at `t` (quantized seconds). `on` false («Mundo vivo» off, no ambient, reduced motion):
     * no spray and the clouds hold their place at t = 0, still visible. Spray skips islands at far detail.
     */
    update(t: number, lifts: Map<string, number>, level: (id: string) => Level, on: boolean) {
      let n = 0;
      sprayStats = [];
      if (on) {
        for (const { id, recipe, center } of list) {
          if (level(id) === "far") continue;
          const lift = lifts.get(id) ?? 0;
          const sources = emitters.get(recipe.id) ?? [];
          let above = 0;
          sources.forEach((emitter, e) => {
            const seed = Math.floor(hash01(`${id}:${e}`) * 1e6);
            for (let k = 0; k < SPRAY_DROPS; k++) {
              const drop = sprayDrop(k, seed, t);
              const y = center.y + lift + emitter.y + drop.dy;
              if (y + drop.size / 2 > center.y + lift + emitter.y) above++;
              matrix.makeScale(drop.size, drop.size, drop.size)
                .setPosition(center.x + emitter.x + drop.dx, y, center.z + emitter.z + drop.dz);
              spray.setMatrixAt(n, matrix);
              spray.setColorAt(n, sprayTones[drop.tone]);
              n++;
            }
          });
          if (sources.length) {
            sprayStats.push({ id, emitters: sources.length, drops: sources.length * SPRAY_DROPS,
              emitterY: center.y + lift + Math.min(...sources.map((s) => s.y)), above });
          }
        }
      }
      spray.count = n;
      spray.instanceMatrix.needsUpdate = true;
      if (spray.instanceColor) spray.instanceColor.needsUpdate = true;

      const time = on ? t : 0;
      const margin = 60;
      const minX = bounds.minX - margin, span = bounds.maxX - bounds.minX + 2 * margin;
      const ceiling = bounds.minBottom - PUFF_CLEARANCE;
      let m = 0, sumX = 0, top = -Infinity;
      for (let g = 0; g < PUFF_GROUPS; g++) {
        const speed = 0.55 + 0.4 * hash01(`puff:${g}:v`);
        const x = minX + ((span * hash01(`puff:${g}:x`) + speed * time) % span + span) % span;
        const z = bounds.minZ - 20 + (bounds.maxZ - bounds.minZ + 40) * hash01(`puff:${g}:z`);
        const y = bounds.minBottom - 10 - 6 * hash01(`puff:${g}:y`);
        sumX += x;
        for (const cube of puffCubes[g]) {
          const tall = cube.size * 0.7;
          const cy = Math.min(y + cube.dy, ceiling - tall / 2);
          top = Math.max(top, cy + tall / 2);
          matrix.makeScale(cube.size, tall, cube.size).setPosition(x + cube.dx, cy, z + cube.dz);
          puffMesh.setMatrixAt(m, matrix);
          puffMesh.setColorAt(m, puffTones[cube.tone]);
          m++;
        }
      }
      puffMesh.count = list.length ? m : 0;
      puffMesh.instanceMatrix.needsUpdate = true;
      if (puffMesh.instanceColor) puffMesh.instanceColor.needsUpdate = true;
      puffStats = { count: list.length ? PUFF_GROUPS : 0, cubes: puffMesh.count, meanX: sumX / PUFF_GROUPS, top,
        minBottom: bounds.minBottom };
    },
    stats() {
      return {
        spray: { count: spray.count, islands: sprayStats },
        puffs: puffStats,
      };
    },
    dispose() {
      for (const mesh of [spray, puffMesh]) {
        scene.remove(mesh);
        mesh.dispose();
      }
      sprayMaterial.dispose();
      puffMaterial.dispose();
    },
  };
}
