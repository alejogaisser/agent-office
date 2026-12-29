import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshBasicMaterial, Scene, Sphere, Vector3 } from "three";
import { freeBuffer, holdBuffer } from "./voxel-buffers";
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
//
// ADR 0061 · The card has the designs in use and nobody else has their vertices: an array is let go as soon as it is on the
// card. A design nobody uses for a while leaves the card too. Whoever needs one that is not there asks for its mesh again
// (`need`), and until all of it is on the card the island is not in the scene: never empty, never by halves.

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

/** Runs when the array is on the card: from there on only the card has it. The renderer never reads it again. */
function letGo(this: BufferAttribute): void {
  const spent = this.array;
  this.array = new (this.array.constructor as new (length: number) => BufferAttribute["array"])(0);
  freeBuffer(spent);
}

function geometryFor(mesh: RecipeMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  for (const name of stageNames) {
    holdBuffer(mesh[stageFields[name]]);
    const attribute = new BufferAttribute(mesh[stageFields[name]], attributeSizes[name]).onUpload(letGo);
    if (name === "index") geometry.setIndex(attribute);
    else geometry.setAttribute(name, attribute);
  }
  // Without it the renderer looks for it in vertices that are gone. It sorts by the middle; the radius is not used.
  geometry.boundingSphere = new Sphere(new Vector3(...mesh.middle), 1);
  return geometry;
}

const levelShapes = ({ solid, liquid }: MeshLevel): BufferGeometry[] => [geometryFor(solid), geometryFor(liquid)];
const attributesOf = (shape: BufferGeometry): BufferAttribute[] => stageNames.map((name) => (name === "index" ? shape.index : shape.getAttribute(name)) as BufferAttribute);

/** How long a design nobody uses stays on the card: an agent that leaves and comes back, or a trip there and back, finds it. */
export const DESIGN_KEEP_MS = 60_000;

/** A design: how much it draws, known since the boot, and its buffers while it is on the card. */
interface Design {
  /** Triangles of each level and part. */
  parts: [solid: number, liquid: number][];
  bytes: number;
  shapes: BufferGeometry[][] | null;
  /** Its mesh was asked for and did not arrive. */
  asked: boolean;
  /** Arrays still to go up. */
  left: number;
  /** Since when nobody uses it. */
  idleSince: number | null;
  /** Main: it is always there. */
  pinned: boolean;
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
  /** The designs whose buffers are on the card, all or some, and what they take there and in memory. */
  designs: RecipeId[];
  cardBytes: number;
  heldBytes: number;
  last: { tasks: number; bytes: number };
}

/** `need`: somebody uses a design that is not on the card; its mesh goes to `load`, now or later. */
export function islandMeshes(scene: Scene, surfaces: ReturnType<typeof islandSurfaces>, need: (id: RecipeId) => void) {
  const designs = new Map<RecipeId, Design>();
  /** What the parts of an island have until the buffers of its design arrive; it is never drawn. */
  const blank = new BufferGeometry();
  const instances = new Map<string, ReturnType<typeof createInstance>>();
  let primer: ReturnType<typeof createParts> | undefined;
  // fixes-e: the staged upload, in order.
  const queue: StageTask[] = [];
  /** Goes up with each graphics context: what an earlier one was compiling says nothing about this one. */
  let contexts = 0;
  const shown = new Set<string>();
  const stageScene = new Scene();
  const stageGeometry = new BufferGeometry();
  const stageMaterial = new MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false });
  const stageMesh = new Mesh(stageGeometry, stageMaterial);
  stageMesh.frustumCulled = false;
  stageGeometry.setDrawRange(0, 3);
  stageGeometry.boundingSphere = new Sphere(); // or it would be looked for in vertices that are gone
  stageScene.add(stageMesh);
  let stageLoaded = false;
  let uploadedBytes = 0;
  let last = { tasks: 0, bytes: 0 };
  let triangles = 0;

  function designOf(id: RecipeId): Design {
    const design = designs.get(id);
    if (!design) throw new Error(`Falta describir el diseño ${id}`);
    return design;
  }
  const isUp = ({ shapes, left }: Design) => shapes !== null && left === 0;
  /** Asks for the mesh of a design, unless its buffers are there or on their way. */
  function call(id: RecipeId): void {
    const design = designOf(id);
    if (design.shapes || design.asked) return;
    design.asked = true;
    need(id);
  }

  function createParts(shapes: (BufferGeometry | null)[], top: number, flat: boolean) {
    const uniforms: IslandUniforms = {
      cut: { value: top }, tint: { value: working.clone() }, dormant: { value: false },
      flat: { value: flat }, fade: { value: 1 }, outgoing: { value: false }, islandLift: { value: 0 },
      bakedSun: { value: 1 },
    };
    const group = new Group();
    shapes.forEach((shape, i) => {
      if (!shape) return;
      const liquid = i === 1;
      const mesh = new Mesh(shape, surfaces.create(uniforms, liquid));
      mesh.userData.liquid = liquid;
      mesh.frustumCulled = false;
      if (!liquid) mesh.customDepthMaterial = islandDepthMaterial(uniforms);
      group.add(mesh);
    });
    return { group, uniforms };
  }

  function createInstance({ id, top }: Pick<Island["recipe"], "id" | "top">) {
    const { parts } = designOf(id);
    const group = new Group();
    const levels = parts.map((counts, i) => createParts(counts.map((count) => (count ? blank : null)), top, i === 2));
    for (const level of levels) {
      level.group.visible = false;
      group.add(level.group);
    }
    const tris = parts.map(([solid, liquid]) => solid + liquid) as [number, number, number];
    const instance = { id, group, levels, tris, current: undefined as Level | undefined,
      outgoing: null as Level | null, started: 0, blend: 1, pixels: 0, lift: 0, compiled: false, waited: 0 };
    dress(instance);
    return instance;
  }

  /** Gives the parts of an island the buffers of its design, or takes them away. */
  function dress({ id, levels }: { id: RecipeId; levels: { group: Group }[] }): void {
    const { shapes } = designOf(id);
    levels.forEach(({ group }, level) => {
      for (const child of group.children) (child as Part).geometry = shapes?.[level][child.userData.liquid ? 1 : 0] ?? blank;
    });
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
    for (let i = queue.length - 1; i >= 0; i--) {
      const task = queue[i];
      if (task.kind === "compile" && task.id === id) queue.splice(i, 1);
    }
  }

  /** Sends one array to the GPU: the step geometry borrows it, plus `position`, and draws 3 vertices. */
  function upload(task: Extract<StageTask, { kind: "upload" }>, io: StageIo): void {
    const design = designOf(task.recipe), part = design.shapes![task.level][task.part];
    const attribute = part.getAttribute(task.name);
    for (const name of stageNames) if (name !== "index") stageGeometry.deleteAttribute(name);
    stageGeometry.setIndex(null);
    if (task.name === "index") {
      // The last one of its part, with the real geometry: the renderer only frees the buffers of the ones it has drawn, and a
      // level nobody gets to see would stay on the card for good.
      part.setDrawRange(0, 3);
      stageMesh.geometry = part;
    } else {
      stageGeometry.setAttribute("position", part.getAttribute("position"));
      if (task.name !== "position") stageGeometry.setAttribute(task.name, attribute);
    }
    stageLoaded = true;
    try {
      io.render(stageScene);
    } finally {
      stageMesh.geometry = stageGeometry;
      part.setDrawRange(0, Infinity);
    }
    uploadedBytes += task.bytes;
    design.left--;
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
    /** What each design draws, known for good: the triangles are counted before its buffers are there. */
    describe(recipe: Meshed) {
      const parts = levelsOf(recipe).map(({ solid, liquid }): [number, number] => [solid.indices.length / 3, liquid.indices.length / 3]);
      designs.set(recipe.id, { parts, bytes: stageTasks(recipe, () => false).reduce((sum, task) => sum + (task.kind === "upload" ? task.bytes : 0), 0),
        shapes: null, asked: false, left: 0, idleSince: null, pinned: false });
    },
    prime(recipe: Island["recipe"], draw: () => void) {
      const design = designOf(recipe.id), shapes = levelsOf(recipe).map(levelShapes);
      design.shapes = shapes;
      design.pinned = true;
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
      uploadedBytes += design.bytes;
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
        instances.set(id, instance);
        queue.push({ kind: "compile", id });
        call(island.recipe.id);
      }
    },
    /** Designs that will be used soon (a trip that starts): their buffers go up ahead. */
    want(ids: Iterable<RecipeId>) {
      for (const id of ids) call(id);
    },
    /** The mesh of a design arrived: its islands take it, and it goes up a few MB per frame. */
    load(recipe: Meshed) {
      const design = designOf(recipe.id);
      design.asked = false;
      if (design.shapes) return;
      design.shapes = levelsOf(recipe).map(levelShapes);
      design.idleSince = null;
      const tasks = stageTasks(recipe, () => false);
      design.left = tasks.length;
      queue.push(...tasks);
      for (const instance of instances.values()) if (instance.id === recipe.id) dress(instance);
    },
    /** Takes off the card the designs nobody has used for DESIGN_KEEP_MS. The answer: in how long the next one is due, or Infinity. */
    sweep(now: number): number {
      const used = new Set([...instances.values()].map(({ id }) => id));
      let next = Infinity;
      for (const [id, design] of designs) {
        if (!design.shapes || design.pinned || used.has(id)) design.idleSince = null;
        else if (now - (design.idleSince ??= now) < DESIGN_KEEP_MS || design.left) next = Math.min(next, Math.max(1000, DESIGN_KEEP_MS - (now - design.idleSince)));
        else {
          for (const shape of design.shapes.flat()) shape.dispose();
          design.shapes = design.idleSince = null;
        }
      }
      return next;
    },
    /**
     * The graphics context was lost and there is another one, with nothing in it: the islands leave the scene and every
     * design in use is asked for again. The buffers of the old one went with it, so there is nothing to free.
     */
    restore(compile: (group: Group) => void) {
      contexts++;
      queue.length = 0;
      releaseStage();
      for (const design of designs.values()) {
        design.shapes = design.idleSince = null;
        design.left = 0;
      }
      for (const [id, instance] of instances) {
        scene.remove(instance.group);
        dress(instance);
        // The one that was compiling waits for its program in a timer of the renderer: it has to find it in this context too.
        if (!instance.compiled) compile(instance.group);
        instance.compiled = false;
        instance.waited = 0;
        queue.push({ kind: "compile", id });
      }
      shown.clear();
      for (const [id, design] of designs) if (design.pinned) call(id);
      for (const { id } of instances.values()) call(id);
    },
    /**
     * One frame of the staged upload: takes up to `budget` bytes (and at least one task) off the queue,
     * then adds to the scene every island whose program is compiled and whose recipe is up.
     */
    stage(budget: number, io: StageIo, maxCompiles = Infinity): { tasks: number; bytes: number; promoted: number } {
      let bytes = 0, count = 0, promoted = 0;
      for (const task of takeStage(queue, budget, () => false, maxCompiles)) {
        count++;
        if (task.kind === "compile") {
          const instance = instances.get(task.id);
          if (!instance) continue;
          const wait = io.compile(instance.group), context = contexts;
          const compiled = () => { if (context === contexts) instance.compiled = true; };
          if (wait === null) compiled();
          else void wait.then(compiled, compiled);
        } else {
          upload(task, io);
          bytes += task.bytes;
        }
      }
      for (const [id, instance] of instances) {
        if (shown.has(id) || !instance.compiled || !isUp(designOf(instance.id))) continue;
        // One frame of grace after the last upload or compile (the driver may still be copying); not with `budget` ∞.
        if (budget !== Infinity && instance.waited++ < 1) continue;
        scene.add(instance.group);
        shown.add(id);
        promoted++;
      }
      if (!queue.length) releaseStage();
      last = { tasks: count, bytes };
      return { tasks: count, bytes, promoted };
    },
    /** Triangles of a design up close. */
    cost: (id: RecipeId) => designOf(id).parts[0].reduce((sum, count) => sum + count, 0),
    /** True once the island is in the scene (program compiled, every buffer up). */
    ready: (id: string) => shown.has(id),
    /**
     * Queued tasks plus the hidden islands whose design is here: more frames are needed while it is above 0. One that waits for
     * its mesh needs none, and may wait for long: whoever delivers it asks for the next frame.
     */
    pending: () => queue.length + [...instances].filter(([id, instance]) => !shown.has(id) && designOf(instance.id).shapes).length,
    /** Whether every island is in the scene. */
    complete: () => shown.size === instances.size,
    stageStats(): StageStats {
      const there = [...designs].filter(([, { shapes }]) => shapes), held = there.flatMap(([, { shapes }]) => shapes!.flat().flatMap(attributesOf));
      return { pending: queue.length, hidden: [...instances.keys()].filter((id) => !shown.has(id)),
        uploadedBytes, designs: there.map(([id]) => id), cardBytes: there.reduce((sum, [, { bytes }]) => sum + bytes, 0),
        heldBytes: held.reduce((sum, { array }) => sum + array.byteLength, 0), last };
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
      const trim = items[0]?.trim, held = trim?.held;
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
        // One that has back what the trim took may be coming into the frame right now: it alone is whole at once.
        if (held?.has(id) && !trim!.held.has(id)) instance.outgoing = null;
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
    builds: () => [...designs.values()].filter(({ shapes }) => shapes).length,
    dormant: (id: string) => instances.get(id)?.levels[0].uniforms.dormant.value ?? false,
    /** F10d: the tint as drawn, `#rrggbb` (working white to dormant grey). */
    tint: (id: string) => `#${instances.get(id)?.levels[0].uniforms.tint.value.getHexString() ?? ""}`,
    dispose() {
      for (const id of instances.keys()) remove(id);
      if (primer) disposeGroup(primer.group);
      releaseStage();
      stageMaterial.dispose();
      for (const { shapes } of designs.values()) for (const shape of shapes?.flat() ?? []) shape.dispose();
      surfaces.dispose();
    },
  };
}
