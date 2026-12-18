import { BufferAttribute, BufferGeometry, Color, Group, Mesh, type Scene } from "three";
import type { Island } from "./voxel-layout";
import type { MeshLevel, RecipeMesh } from "./voxel-mesh";
import type { RecipeId } from "./voxel-recipes";
import { islandDepthMaterial, islandSurfaces, type IslandUniforms } from "./voxel-surfaces";

const steps = ["near", "mid", "far"] as const;
const blendMs = 190;
const working = new Color(1, 1, 1);
const dormant = new Color(0.43, 0.46, 0.53);
/** F10d: the tints a sink fades between, `#rrggbb` as `tint(id)` gives them. */
export const TINTS = { working: `#${working.getHexString()}`, dormant: `#${dormant.getHexString()}` };
type Part = Mesh<BufferGeometry, ReturnType<ReturnType<typeof islandSurfaces>["create"]>>;

function geometryFor(mesh: RecipeMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(mesh.positions, 3));
  geometry.setAttribute("normal", new BufferAttribute(mesh.normals, 3));
  geometry.setAttribute("uv", new BufferAttribute(mesh.uvs, 2));
  geometry.setAttribute("voxelSurface", new BufferAttribute(mesh.surfaces, 4));
  geometry.setAttribute("voxelOcclusion", new BufferAttribute(mesh.occlusion, 1));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  return geometry;
}

function levelShapes({ solid, liquid }: MeshLevel): BufferGeometry[] {
  return [geometryFor(solid), geometryFor(liquid)];
}

export function detailFor(pixels: number, previous: number | undefined): number {
  if (previous === 0 && pixels >= 280) return 0;
  if (pixels >= 325) return 0;
  if (previous === 2 && pixels < 140) return 2;
  if (pixels < 112) return 2;
  return 1;
}

/** The level `update()` draws: a close view (`shadow`, the shadow focus) spends full geometry, the rest never does. */
export function pickDetail(pixels: number, previous: number | undefined, shadow: boolean): number {
  return Math.max(shadow ? 0 : 1, detailFor(pixels, previous));
}

export function islandMeshes(scene: Scene, surfaces: ReturnType<typeof islandSurfaces>) {
  const geometry = new Map<RecipeId, BufferGeometry[][]>();
  const instances = new Map<string, ReturnType<typeof createInstance>>();
  let primer: ReturnType<typeof createParts> | undefined;

  function createParts(shapes: BufferGeometry[], top: number, flat: boolean) {
    const uniforms: IslandUniforms = {
      cut: { value: top }, tint: { value: working.clone() }, dormant: { value: false },
      flat: { value: flat }, fade: { value: 1 }, outgoing: { value: false }, islandLift: { value: 0 },
    };
    const group = new Group();
    shapes.forEach((shape, i) => {
      if (!shape.index?.count) return;
      const liquid = i === 1;
      const mesh = new Mesh(shape, surfaces.create(uniforms, liquid));
      mesh.userData.liquid = liquid;
      mesh.frustumCulled = false;
      if (!liquid) mesh.customDepthMaterial = islandDepthMaterial(uniforms);
      group.add(mesh);
    });
    return { group, uniforms };
  }

  function createInstance(recipe: Island["recipe"]) {
    let shapes = geometry.get(recipe.id);
    if (!shapes) {
      shapes = [recipe, ...recipe.detail].map(levelShapes);
      geometry.set(recipe.id, shapes);
    }
    const group = new Group();
    const levels = shapes.map((shape, i) => createParts(shape, recipe.top, i === 2));
    for (const level of levels) {
      level.group.visible = false;
      group.add(level.group);
    }
    return { id: recipe.id, group, levels, current: undefined as number | undefined, outgoing: null as number | null,
      started: 0, blend: 1, pixels: 0, lift: 0 };
  }

  function disposeGroup(group: Group): void {
    group.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      const part = object as Part;
      part.material.dispose();
      part.customDepthMaterial?.dispose();
    });
    scene.remove(group);
  }

  function remove(id: string): void {
    const instance = instances.get(id);
    if (!instance) return;
    disposeGroup(instance.group);
    instances.delete(id);
  }

  function attached(group: Group, run: () => void): void {
    scene.add(group);
    try {
      run();
    } finally {
      scene.remove(group);
    }
  }

  return {
    precompile(cube: BufferGeometry, compile: () => void) {
      primer ??= createParts([cube, cube], 0, false);
      attached(primer.group, compile);
    },
    prime(recipe: Island["recipe"], draw: () => void) {
      const shapes = [recipe, ...recipe.detail].map(levelShapes);
      geometry.set(recipe.id, shapes);
      primer ??= createParts(shapes[0], recipe.top, false);
      primer.uniforms.cut.value = recipe.top;
      for (const [index, child] of primer.group.children.entries()) {
        const part = child as Part;
        part.castShadow = index === 0;
        part.receiveShadow = true;
      }
      // Upload Main's three buffers during boot, drawing only one triangle of each.
      for (const level of shapes) {
        for (const shape of level) shape.setDrawRange(0, 3);
        primer.group.children.forEach((child, index) => { (child as Part).geometry = level[index]; });
        try {
          attached(primer.group, draw);
        } finally {
          for (const shape of level) shape.setDrawRange(0, Infinity);
        }
      }
    },
    reconcile(islands: Map<string, Island>) {
      for (const id of instances.keys()) if (!islands.has(id)) remove(id);
      for (const [id, island] of islands) {
        const previous = instances.get(id);
        if (previous?.id === island.recipe.id) {
          previous.group.position.copy(island.center);
          previous.group.position.y += previous.lift;
          continue;
        }
        remove(id);
        const instance = createInstance(island.recipe);
        instance.group.name = "island:" + id;
        instance.group.position.copy(island.center);
        scene.add(instance.group);
        instances.set(id, instance);
      }
    },
    /** F10d: `dim` 0..1 fades the tint from working to dormant (the sink); windows go dark from halfway. */
    apply(island: Island, cut: number, dim = island.model.mark === "done" ? 1 : 0) {
      const { levels } = instances.get(island.model.agentId)!;
      for (const { uniforms } of levels) {
        uniforms.cut.value = cut;
        uniforms.dormant.value = dim >= 0.5;
        uniforms.tint.value.copy(working).lerp(dormant, dim);
      }
    },
    /** F10b: floats the whole island (shadows, rays and picking follow); the uniform keeps its textures in place. */
    setLift(id: string, y: number, center: { y: number }) {
      const instance = instances.get(id);
      if (!instance || instance.lift === y) return;
      instance.lift = y;
      instance.group.position.y = center.y + y;
      for (const { uniforms } of instance.levels) uniforms.islandLift.value = y;
    },
    /** Current detail level of an island (near, mid or far); `undefined` before its first draw. */
    level(id: string): (typeof steps)[number] | undefined {
      const current = instances.get(id)?.current;
      return current === undefined ? undefined : steps[current];
    },
    update(id: string, pixels: number, now: number, animate: boolean, shadow: boolean) {
      const instance = instances.get(id)!;
      instance.pixels = pixels;
      const previous = instance.current;
      if (instance.outgoing !== null && (!animate || now - instance.started >= blendMs)) instance.outgoing = null;
      if (instance.outgoing === null) {
        // A close view spends full geometry on its focus island.
        const next = pickDetail(pixels, previous, shadow);
        instance.current = next;
        if (animate && previous !== undefined && previous !== next) {
          instance.outgoing = previous;
          instance.started = now;
        }
      }
      const outgoing = instance.outgoing;
      const blend = outgoing === null ? 1 : Math.max(0, Math.min(1, (now - instance.started) / blendMs));
      instance.blend = blend;
      // Keep one caster during the crossfade. Both visible levels may receive it.
      const shadowLevel = outgoing !== null && blend < 0.5 ? outgoing : instance.current;
      let changedShadow = false;
      instance.levels.forEach(({ group, uniforms }, index) => {
        group.visible = index === instance.current || index === outgoing;
        uniforms.fade.value = blend;
        uniforms.outgoing.value = index === outgoing;
        for (const child of group.children) {
          const part = child as Part;
          const cast = shadow && index === shadowLevel && !part.userData.liquid;
          changedShadow ||= part.castShadow !== cast;
          part.castShadow = cast;
          part.receiveShadow = shadow;
        }
      });
      return { blending: outgoing !== null, changedShadow };
    },
    stats() {
      const lod = { near: 0, mid: 0, far: 0 };
      const details = [];
      for (const [id, instance] of instances) {
        const level = steps[instance.current ?? 0];
        lod[level]++;
        details.push({ id, level, from: instance.outgoing === null ? null : steps[instance.outgoing],
          blend: instance.blend, pixels: instance.pixels });
      }
      return { lod, details };
    },
    builds: () => geometry.size,
    dormant: (id: string) => instances.get(id)?.levels[0].uniforms.dormant.value ?? false,
    /** F10d: the tint as drawn, `#rrggbb` (working white to dormant grey). */
    tint: (id: string) => `#${instances.get(id)?.levels[0].uniforms.tint.value.getHexString() ?? ""}`,
    dispose() {
      for (const id of instances.keys()) remove(id);
      if (primer) disposeGroup(primer.group);
      for (const levels of geometry.values()) for (const shapes of levels) for (const shape of shapes) shape.dispose();
      surfaces.dispose();
    },
  };
}
