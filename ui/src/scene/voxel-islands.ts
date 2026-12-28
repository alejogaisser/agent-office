import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshBasicMaterial, Scene } from "three";
import { chooseLevels, type DetailItem, type Level } from "./voxel-detail";
import type { Island } from "./voxel-layout";
import type { MeshLevel, MeshedRecipe, RecipeMesh } from "./voxel-mesh";
import type { RecipeId } from "./voxel-recipes";
import { islandDepthMaterial, islandSurfaces, type IslandUniforms } from "./voxel-surfaces";

const steps = ["near", "mid", "far"] as const;
const blendMs = 190;
const working = new Color(1, 1, 1);
const dormant = new Color(0.43, 0.46, 0.53);
/** F10d: the tints a sink fades between, `#rrggbb` as `tint(id)` gives them. */
export const TINTS = { working: `#${working.getHexString()}`, dormant: `#${dormant.getHexString()}` };
interface StageIo {
  render(scene: Scene): void;
  /** Compiles the group's programs; `null` means they are ready now. */
  compile(group: Group): Promise<unknown> | null;
}
type Part = Mesh<BufferGeometry, ReturnType<ReturnType<typeof islandSurfaces>["create"]>>;

// fixes-e · Staged upload. In three r170 a buffer goes to the GPU when a visible mesh that owns its BufferAttribute is
// projected (ARRAY_BUFFER) or drawn (the index). A new island would upload ~10 MB in its first frame, so its arrays are
// queued and sent a few MB per frame through one step geometry that borrows the attributes of the real ones.

/** Bytes of buffers sent to the GPU per frame (at least one task per frame). */
export const STAGE_BYTES = 4 * 1024 * 1024;
const stageNames = ["position", "normal", "uv", "voxelSurface", "voxelOcclusion", "index"] as const;
export type StageName = (typeof stageNames)[number];
const stageFields = {
  position: "positions", normal: "normals", uv: "uvs", voxelSurface: "surfaces", voxelOcclusion: "occlusion",
  index: "indices",
} as const satisfies Record<StageName, keyof RecipeMesh>;

export type StageTask =
  | { kind: "compile"; id: string }
  | { kind: "upload"; recipe: RecipeId; level: 0 | 1 | 2; part: 0 | 1; name: StageName; array: ArrayBufferView; bytes: number };

type Meshed = Pick<MeshedRecipe, "id" | "solid" | "liquid" | "detail">;
const levelsOf = (recipe: Meshed): MeshLevel[] => [recipe, ...recipe.detail];

/**
 * The uploads a recipe needs, near → mid → far, solid → liquid, `position` first in each part. Skips parts with no
 * triangles, empty arrays and arrays `uploaded` already reports (Main's, sent at boot by `prime`).
 */
export function stageTasks(recipe: Meshed, uploaded: (array: ArrayBufferView) => boolean): StageTask[] {
  const tasks: StageTask[] = [];
  const seen = new Set<ArrayBufferView>();
  levelsOf(recipe).forEach((level, l) => {
    [level.solid, level.liquid].forEach((mesh, p) => {
      if (!mesh.indices.length) return;
      for (const name of stageNames) {
        const array: ArrayBufferView = mesh[stageFields[name]];
        if (!array.byteLength || seen.has(array) || uploaded(array)) continue;
        seen.add(array);
        tasks.push({ kind: "upload", recipe: recipe.id, level: l as 0 | 1 | 2, part: p as 0 | 1, name, array,
          bytes: array.byteLength });
      }
    });
  });
  return tasks;
}

/**
 * Takes tasks off the front of `queue` while their bytes stay within `budget`, and at least one. `compile` tasks and
 * the uploads `done` reports cost nothing (the done ones are dropped, not returned). N7: `maxCompiles` stops at the
 * compile task that would be one past that many (a trip spreads the compiles over frames, under the clouds).
 */
export function takeStage(queue: StageTask[], budget: number, done: (task: StageTask) => boolean = () => false,
  maxCompiles = Infinity): StageTask[] {
  const taken: StageTask[] = [];
  let bytes = 0, compiles = 0;
  while (queue.length) {
    const task = queue[0];
    if (task.kind === "upload" && done(task)) {
      queue.shift();
      continue;
    }
    if (task.kind === "compile" && compiles >= maxCompiles) break;
    const cost = task.kind === "upload" ? task.bytes : 0;
    if (taken.length && bytes + cost > budget) break;
    queue.shift();
    taken.push(task);
    bytes += cost;
    if (task.kind === "compile") compiles++;
  }
  return taken;
}

const attributeSizes: Record<StageName, number> = { position: 3, normal: 3, uv: 2, voxelSurface: 4, voxelOcclusion: 1, index: 1 };

function arraysOf(mesh: RecipeMesh): ArrayBufferView[] {
  return stageNames.map((name) => mesh[stageFields[name]]);
}

function geometryFor(mesh: RecipeMesh, attributeOf: WeakMap<ArrayBufferView, BufferAttribute>): BufferGeometry {
  const geometry = new BufferGeometry();
  for (const name of stageNames) {
    const array = mesh[stageFields[name]];
    const attribute = new BufferAttribute(array, attributeSizes[name]);
    attributeOf.set(array, attribute);
    if (name === "index") geometry.setIndex(attribute);
    else geometry.setAttribute(name, attribute);
  }
  return geometry;
}

function levelShapes({ solid, liquid }: MeshLevel, attributeOf: WeakMap<ArrayBufferView, BufferAttribute>): BufferGeometry[] {
  return [geometryFor(solid, attributeOf), geometryFor(liquid, attributeOf)];
}

/** The coarsest level of a team hub: in 4-block cubes the plaza is a plain box, and its mid costs few triangles. */
export const HUB_COARSEST: Level = 1;

/** What an island needs to choose its level this frame. */
export interface IslandView {
  id: string;
  /** Size of a block on screen, in physical pixels. */
  pixelsPerBlock: number;
  priority: number;
  /** The island up close: it casts and takes the shadows of the shadow map; the rest use the ones baked in their mesh. */
  shadow: boolean;
  hub: boolean;
}

export interface StageStats {
  pending: number;
  hidden: string[];
  uploadedBytes: number;
  last: { tasks: number; bytes: number };
}

export function islandMeshes(scene: Scene, surfaces: ReturnType<typeof islandSurfaces>) {
  const geometry = new Map<RecipeId, BufferGeometry[][]>();
  const instances = new Map<string, ReturnType<typeof createInstance>>();
  let primer: ReturnType<typeof createParts> | undefined;
  // fixes-e: the staged upload. `attributeOf` maps each mesh array to the BufferAttribute three keys its GPU buffer on.
  const attributeOf = new WeakMap<ArrayBufferView, BufferAttribute>();
  const uploaded = new WeakSet<ArrayBufferView>();
  const known = new Map<RecipeId, Meshed>();
  const urgent: StageTask[] = [];
  const background: StageTask[] = [];
  const prefetched = new Set<RecipeId>();
  const shown = new Set<string>();
  const stageScene = new Scene();
  const stageGeometry = new BufferGeometry();
  const stageMaterial = new MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false });
  const stageMesh = new Mesh(stageGeometry, stageMaterial);
  stageMesh.frustumCulled = false;
  stageGeometry.setDrawRange(0, 3);
  stageScene.add(stageMesh);
  let stageLoaded = false;
  let uploadedBytes = 0;
  let last = { tasks: 0, bytes: 0 };
  let triangles = 0;

  const isUploaded = (array: ArrayBufferView) => uploaded.has(array);
  function markUploaded(array: ArrayBufferView): void {
    if (uploaded.has(array)) return;
    uploaded.add(array);
    uploadedBytes += array.byteLength;
  }
  const taskDone = (task: StageTask) => task.kind === "upload" && uploaded.has(task.array);
  const recipeUp = (recipe: Meshed) => stageTasks(recipe, isUploaded).length === 0;
  const shapesOf = (recipe: Meshed): BufferGeometry[][] => {
    let shapes = geometry.get(recipe.id);
    if (!shapes) {
      shapes = levelsOf(recipe).map((level) => levelShapes(level, attributeOf));
      geometry.set(recipe.id, shapes);
    }
    return shapes;
  };

  function createParts(shapes: BufferGeometry[], top: number, flat: boolean) {
    const uniforms: IslandUniforms = {
      cut: { value: top }, tint: { value: working.clone() }, dormant: { value: false },
      flat: { value: flat }, fade: { value: 1 }, outgoing: { value: false }, islandLift: { value: 0 },
      bakedSun: { value: 1 },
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
    const shapes = shapesOf(recipe);
    const group = new Group();
    const levels = shapes.map((shape, i) => createParts(shape, recipe.top, i === 2));
    for (const level of levels) {
      level.group.visible = false;
      group.add(level.group);
    }
    const tris = shapes.map((parts) => parts.reduce((sum, shape) => sum + (shape.index?.count ?? 0) / 3, 0)) as [number, number, number];
    return { id: recipe.id, recipe: recipe as Meshed, group, levels, tris, current: undefined as Level | undefined,
      outgoing: null as Level | null, started: 0, blend: 1, pixels: 0, lift: 0, compiled: false, waited: 0 };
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
    shown.delete(id);
    for (let i = urgent.length - 1; i >= 0; i--) {
      const task = urgent[i];
      if (task.kind === "compile" && task.id === id) urgent.splice(i, 1);
    }
  }

  /** Sends one array to the GPU: the step geometry borrows it (plus `position`, or the index) and draws 3 vertices. */
  function upload(task: Extract<StageTask, { kind: "upload" }>, io: StageIo): void {
    const recipe = known.get(task.recipe);
    if (!recipe) return;
    const shapes = shapesOf(recipe);
    const part = shapes[task.level][task.part];
    const attribute = attributeOf.get(task.array)!;
    for (const name of stageNames) if (name !== "index") stageGeometry.deleteAttribute(name);
    stageGeometry.setIndex(null);
    stageGeometry.setAttribute("position", part.getAttribute("position"));
    if (task.name === "index") stageGeometry.setIndex(attribute);
    else if (task.name !== "position") stageGeometry.setAttribute(task.name, attribute);
    stageLoaded = true;
    io.render(stageScene);
    markUploaded(task.array);
  }

  function releaseStage(): void {
    if (!stageLoaded) return;
    // Never `dispose()` the step geometry: that would delete the GPU buffers of every attribute it borrowed.
    for (const name of stageNames) if (name !== "index") stageGeometry.deleteAttribute(name);
    stageGeometry.setIndex(null);
    stageLoaded = false;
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
      const shapes = levelsOf(recipe).map((level) => levelShapes(level, attributeOf));
      geometry.set(recipe.id, shapes);
      known.set(recipe.id, recipe);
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
      for (const level of levelsOf(recipe)) for (const mesh of [level.solid, level.liquid]) {
        if (mesh.indices.length) for (const array of arraysOf(mesh)) markUploaded(array);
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
        // fixes-e: the group joins the scene when its program and buffers are ready (`stage`), not here.
        known.set(island.recipe.id, island.recipe);
        instances.set(id, instance);
        urgent.push({ kind: "compile", id }, ...stageTasks(island.recipe, isUploaded));
      }
    },
    /** Queues the uploads of these recipes behind everything an island is waiting for (the boot preload). */
    prefetch(recipes: Iterable<Island["recipe"]>) {
      for (const recipe of recipes) {
        if (prefetched.has(recipe.id)) continue;
        prefetched.add(recipe.id);
        known.set(recipe.id, recipe);
        background.push(...stageTasks(recipe, isUploaded));
      }
    },
    /**
     * One frame of the staged upload: takes up to `budget` bytes (and at least one task) off the queue, urgent first,
     * then adds to the scene every island whose program is compiled and whose recipe is up.
     */
    stage(budget: number, io: StageIo, maxCompiles = Infinity): { tasks: number; bytes: number; promoted: number } {
      let bytes = 0, count = 0, promoted = 0;
      for (const task of takeStage(urgent.length ? urgent : background, budget, taskDone, maxCompiles)) {
        count++;
        if (task.kind === "compile") {
          const instance = instances.get(task.id);
          if (!instance) continue;
          const wait = io.compile(instance.group);
          if (wait === null) instance.compiled = true;
          else void wait.then(() => { instance.compiled = true; }, () => { instance.compiled = true; });
        } else {
          upload(task, io);
          bytes += task.bytes;
        }
      }
      for (const [id, instance] of instances) {
        if (shown.has(id) || !instance.compiled || !recipeUp(instance.recipe)) continue;
        // One frame of grace after the last upload or compile (the driver may still be copying); not with `budget` ∞.
        if (budget !== Infinity && instance.waited++ < 1) continue;
        scene.add(instance.group);
        shown.add(id);
        promoted++;
      }
      if (!urgent.length && !background.length) releaseStage();
      last = { tasks: count, bytes };
      return { tasks: count, bytes, promoted };
    },
    /** True once the island is in the scene (program compiled, every buffer up). */
    ready: (id: string) => shown.has(id),
    /** Queued tasks plus islands still waiting to be shown: more frames are needed while it is above 0. */
    pending: () => urgent.length + background.length + instances.size - shown.size,
    stageStats(): StageStats {
      return { pending: urgent.length + background.length, hidden: [...instances.keys()].filter((id) => !shown.has(id)),
        uploadedBytes, last };
    },
    get stageScene() { return stageScene; },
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
    /**
     * Chooses the level of every island (voxel-detail.ts) and sets up what is drawn. The islands never pass `budget`
     * triangles, not even while they fade from one level to the other, when both are drawn: a fade that does not fit is a
     * cut. `fresh` (N7, under the clouds): picks the levels as a first draw would, without the hysteresis of the ones they had.
     */
    update(views: readonly IslandView[], now: number, animate: boolean, budget: number, fresh = false) {
      const previous = new Map<string, Level>();
      const items = views.map((view): DetailItem => {
        const { current, tris } = instances.get(view.id)!;
        if (current !== undefined && !fresh) previous.set(view.id, current);
        const [near, mid, far] = tris;
        return { ...view, tris: [near, mid, view.hub ? mid : far] };
      });
      const chosen = chooseLevels(items, previous, budget);
      triangles = 0;
      for (const { id, pixelsPerBlock, hub } of views) {
        const instance = instances.get(id)!, next = Math.min(hub ? HUB_COARSEST : 2, chosen.get(id)!) as Level;
        instance.pixels = pixelsPerBlock;
        if (instance.outgoing !== null && (!animate || now - instance.started >= blendMs)) instance.outgoing = null;
        if (animate && instance.current !== undefined && instance.current !== next) {
          // Back to the level that was fading out: the fade runs backwards from where it is.
          const left = instance.outgoing === next ? blendMs - (now - instance.started) : 0;
          instance.outgoing = instance.current;
          instance.started = now - left;
        }
        instance.current = next;
        triangles += instance.tris[next];
      }
      // The fades take what is left of the budget, the most important island first.
      let blending = false;
      for (const { id } of [...views].sort((a, b) => b.priority - a.priority || b.pixelsPerBlock - a.pixelsPerBlock)) {
        const instance = instances.get(id)!;
        if (instance.outgoing === null) continue;
        const extra = instance.tris[instance.outgoing];
        if (triangles + extra > budget) instance.outgoing = null;
        else {
          triangles += extra;
          blending = true;
        }
      }
      let changedShadow = false;
      for (const { id, shadow } of views) {
        const instance = instances.get(id)!, { outgoing } = instance;
        const blend = outgoing === null ? 1 : Math.max(0, Math.min(1, (now - instance.started) / blendMs));
        instance.blend = blend;
        // Keep one caster during the crossfade. Both visible levels may receive it.
        const shadowLevel = outgoing !== null && blend < 0.5 ? outgoing : instance.current;
        instance.levels.forEach(({ group, uniforms }, index) => {
          group.visible = index === instance.current || index === outgoing;
          uniforms.fade.value = blend;
          uniforms.outgoing.value = index === outgoing;
          uniforms.bakedSun.value = shadow ? 0 : 1;
          for (const child of group.children) {
            const part = child as Part;
            const cast = shadow && index === shadowLevel && !part.userData.liquid;
            changedShadow ||= part.castShadow !== cast;
            part.castShadow = cast;
            part.receiveShadow = shadow;
          }
        });
      }
      return { blending, changedShadow };
    },
    /** Triangles of the islands in the last `update`, without the shadow pass. */
    triangles: () => triangles,
    stats() {
      const lod = { near: 0, mid: 0, far: 0 };
      const details = [];
      for (const [id, instance] of instances) {
        const level = steps[instance.current ?? 0];
        lod[level]++;
        details.push({ id, level, from: instance.outgoing === null ? null : steps[instance.outgoing],
          blend: instance.blend, pixels: instance.pixels, x: instance.group.position.x, z: instance.group.position.z });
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
      releaseStage();
      stageMaterial.dispose();
      for (const levels of geometry.values()) for (const shapes of levels) for (const shape of shapes) shape.dispose();
      surfaces.dispose();
    },
  };
}
