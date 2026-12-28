import { freeBuffer } from "./voxel-buffers";
import { isMeshBatch, buildRoleBatch, type MeshRequest } from "./voxel-mesh-batch";
import type { MeshedRecipe } from "./voxel-mesh";
import type { RecipeId } from "./voxel-recipes";

// ADR 0061: the mesh of a design is on the card and nowhere else. Whoever needs it again (an island of a design nobody was
// using, a graphics context that was lost) gets it from the baked grid, one design at a time, in a worker that lives as
// long as somebody waits. If the worker fails, the main thread does it, as the boot does (ADR 0031).

export const createMeshWorker = () => new Worker(new URL("./voxel-mesh.worker.ts", import.meta.url), { type: "module" });

/** The vertices of a recipe: every array of every level. */
export const meshArrays = ({ solid, liquid, detail }: MeshedRecipe): ArrayBufferView[] =>
  [{ solid, liquid }, ...detail].flatMap((level) => [level.solid, level.liquid])
    .flatMap(({ positions, normals, uvs, surfaces, occlusion, indices }) => [positions, normals, uvs, surfaces, occlusion, indices]);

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

/** The wait after nobody could mesh a design; it doubles up to the longest one. */
const RETRY_MS = 500;
const RETRY_MAX_MS = 8000;

export interface MeshSource {
  /** Meshes a design again and hands it to `deliver`; asking twice for one that is on its way does nothing. */
  ask(id: RecipeId): void;
  /** The worker already failed the boot: the main thread does them all, and nobody waits for it again. */
  skipWorker(): void;
  stats(): { asked: number; worker: number; main: number; waiting: number };
  dispose(): void;
}

export function createMeshSource(request: () => MeshRequest, timeoutMs: number, deliver: (recipe: MeshedRecipe) => void): MeshSource {
  const queue: RecipeId[] = [];
  const stats = { asked: 0, worker: 0, main: 0 };
  let worker: Worker | undefined, timer = 0, busy = false, broken = false, disposed = false, retryMs = RETRY_MS;

  function stop(): void {
    window.clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  }
  function done(recipe: MeshedRecipe | undefined, by: "worker" | "main"): void {
    if (!recipe || recipe.id !== queue[0]) throw new Error(`No llegó la malla de ${queue[0]}`);
    window.clearTimeout(timer);
    queue.shift();
    stats[by]++;
    retryMs = RETRY_MS;
    busy = false;
    deliver(recipe);
    next();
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
      if (queue.includes(id)) return;
      stats.asked++;
      queue.push(id);
      next();
    },
    skipWorker() { broken = true; },
    stats: () => ({ ...stats, waiting: queue.length }),
    dispose() {
      disposed = true;
      stop();
    },
  };
}
