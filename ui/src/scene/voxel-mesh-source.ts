import { freeBuffer } from "./voxel-buffers";
import { isMeshBatch, buildRoleBatch, type MeshRequest } from "./voxel-mesh-batch";
import type { MeshedRecipe } from "./voxel-mesh";
import type { RecipeId } from "./voxel-recipes";

// ADR 0061: the mesh of a design is on the card and nowhere else. Whoever needs it again (an island of a design nobody was
// using, a graphics context that was lost) gets it from the baked grid, one design at a time, in a worker that lives as
// long as somebody waits. If the worker fails, the main thread does it, as the boot does (ADR 0031).

export const createMeshWorker = () => new Worker(new URL("./voxel-mesh.worker.ts", import.meta.url), { type: "module" });

/** The vertices of a recipe: one array for each mesh of each level. */
export const meshArrays = ({ solid, liquid, detail }: MeshedRecipe): ArrayBufferView[] =>
  [{ solid, liquid }, ...detail].flatMap((level) => [level.solid.vertices, level.liquid.vertices]);

const dropped = new WeakSet<MeshedRecipe>();
/** Whether the recipe still has its vertices: they last until everything that reads them is worked out (`dropMeshes`). */
export const hasMeshes = (recipe: MeshedRecipe): boolean => !dropped.has(recipe);
/** Forgets the vertices of a recipe. Reading them later is an error, not an island without water: the message says so. */
export function dropMeshes(recipe: MeshedRecipe): void {
  if (dropped.has(recipe)) return;
  dropped.add(recipe);
  meshArrays(recipe).forEach(freeBuffer);
  for (const name of ["solid", "liquid", "detail"] as const) {
    Object.defineProperty(recipe, name, { get() { throw new Error(`La malla de ${recipe.id} ya no está en memoria (${name})`); } });
  }
}

/** The wait after nobody could mesh a design, or the scene could not take its mesh; it doubles up to the longest one. */
const RETRY_MS = 500;
const RETRY_MAX_MS = 8000;

export interface MeshSource {
  /** Meshes a design again and hands it to `deliver`; asking twice for one that is on its way does nothing. */
  ask(id: RecipeId): void;
  /** The worker already failed the boot: the main thread does them all, and nobody waits for it again. */
  skipWorker(): void;
  /** `worker` and `main`: the meshes the scene took, by who made them; with the ones on their way they are the ones asked for. */
  stats(): { asked: number; worker: number; main: number; waiting: number };
  dispose(): void;
}

export function createMeshSource(request: () => MeshRequest, timeoutMs: number, deliver: (recipe: MeshedRecipe) => void): MeshSource {
  const queue: RecipeId[] = [];
  const stats = { asked: 0, worker: 0, main: 0 };
  /** The designs the scene failed to take: how long the next wait is, and the clock of the ones that wait. */
  const waits = new Map<RecipeId, number>(), late = new Map<RecipeId, number>();
  let worker: Worker | undefined, timer = 0, busy = false, broken = false, disposed = false, retryMs = RETRY_MS;

  function stop(): void {
    window.clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  }
  function done(recipe: MeshedRecipe | undefined, by: "worker" | "main"): void {
    if (!recipe || recipe.id !== queue[0]) throw new Error(`No llegó la malla de ${queue[0]}`);
    window.clearTimeout(timer);
    retryMs = RETRY_MS;
    queue.shift(); // from here on, whoever asks for this design again wants another mesh: also the scene, while it takes this one
    try {
      deliver(recipe);
      stats[by]++;
      waits.delete(recipe.id);
    } catch (error) {
      // The mesh is right and whoever made it too: only this design waits, and the next ones go on as they were.
      console.error(`La escena no pudo recibir la malla de ${recipe.id}; la preparo de nuevo más tarde`, error);
      const again = queue.indexOf(recipe.id);
      if (again >= 0) { // the scene asked for it before it failed: it is the same request, and it waits too
        queue.splice(again, 1);
        stats.asked--;
      }
      askLater(recipe.id);
    }
    busy = false;
    next();
  }
  function askLater(id: RecipeId): void {
    if (disposed) return;
    const ms = waits.get(id) ?? RETRY_MS;
    waits.set(id, Math.min(RETRY_MAX_MS, ms * 2));
    late.set(id, window.setTimeout(() => {
      late.delete(id);
      queue.push(id);
      next();
    }, ms));
  }
  function next(): void {
    if (busy || disposed) return;
    if (!queue.length) {
      stop();
      return;
    }
    busy = true;
    if (broken) void onMain();
    else inWorker();
  }
  function inWorker(): void {
    const fail = (reason: string) => {
      if (disposed || broken) return;
      broken = true; // from here on nobody waits for it again
      stop();
      console.warn("El worker de mallas falló; preparo los diseños en el hilo principal", reason);
      void onMain();
    };
    try {
      worker ??= createMeshWorker();
      worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!isMeshBatch(data)) return fail("Respuesta del worker ilegible");
        if ("error" in data) return fail(data.error);
        try {
          done(data.recipes[0], "worker");
        } catch (error) {
          fail(String(error));
        }
      };
      worker.onerror = (event) => {
        event.preventDefault();
        fail(event.message || "Error del worker de mallas");
      };
      worker.onmessageerror = () => fail("Respuesta del worker ilegible");
      worker.postMessage({ ...request(), only: [queue[0]] } satisfies MeshRequest);
      timer = window.setTimeout(() => fail(`El worker no respondió en ${timeoutMs / 1000} s`), timeoutMs);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }
  async function onMain(): Promise<void> {
    try {
      const { loadRoleGrid } = await import("./baked-island");
      if (disposed) return;
      const batch = buildRoleBatch(request().kinds, loadRoleGrid, [queue[0]]);
      if ("error" in batch) throw new Error(batch.error);
      done(batch.recipes[0], "main");
    } catch (error) {
      if (disposed) return;
      console.error(`No se pudo preparar la malla de ${queue[0]}; lo vuelvo a intentar`, error);
      timer = window.setTimeout(() => { busy = false; next(); }, retryMs);
      retryMs = Math.min(RETRY_MAX_MS, retryMs * 2);
    }
  }

  return {
    ask(id) {
      if (queue.includes(id) || late.has(id)) return;
      stats.asked++;
      queue.push(id);
      next();
    },
    skipWorker() { broken = true; },
    stats: () => ({ ...stats, waiting: queue.length + late.size }),
    dispose() {
      disposed = true;
      stop();
      for (const clock of late.values()) window.clearTimeout(clock);
    },
  };
}
