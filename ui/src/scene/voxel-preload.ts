import type { IslandModel, WorldModel } from "../view-models";
import type { MeshedRecipe } from "./voxel-mesh";
import { createIsland, hubModels, makeRoute, routeKey, type Island, type Route } from "./voxel-layout";

// N7: the layout of a session (where every island and hub goes, and its bridges) worked out ahead of time, in small
// slices, so a trip between sessions never lays out a whole archipelago in one frame. Pure: no scene, no three objects
// besides the layout's own. The GPU meshes of every recipe are already up since boot; this is what each session adds.

export interface PreparedWorld {
  sessionId: string;
  sig: string;
  islands: Map<string, Island>;
  routes: Map<string, Route>;
}

/** The models the layout is a function of, in the order the scene places them: Main, one hub per team, the agents. */
const desiredOf = (m: WorldModel): IslandModel[] => [m.main, ...hubModels(m.main, m.islands), ...m.islands];

/**
 * What decides the layout: ids, parents, teams and recipes (`roleKey`), in placement order. Texts, marks and times do
 * not move an island, so a delta that only changes them keeps the prepared layout valid.
 */
export function worldSignature(m: WorldModel): string {
  return desiredOf(m).map((agent) => `${agent.agentId}|${agent.parentId ?? ""}|${agent.team ?? ""}|${agent.roleKey}`).join("\n");
}

export interface LayoutJob {
  sig: string;
  /** Places islands (and the bridge of each) until `budgetMs` has passed, at least one; true once everything is placed. */
  step(budgetMs: number): boolean;
  result(): PreparedWorld;
}

/**
 * The placement loop of `setWorld`, step by step: parents first, even when the backend sends them out of order, each
 * island through `createIsland` and its bridge through `makeRoute` from its anchor. Any budget gives the same result.
 */
export function layoutJob(m: WorldModel, recipeOf: (agent: IslandModel) => MeshedRecipe, started: number): LayoutJob {
  const desired = desiredOf(m);
  const desiredIds = new Set(desired.map((agent) => agent.agentId));
  const remaining = [...desired];
  const islands = new Map<string, Island>();
  const routes = new Map<string, Route>();
  const sig = worldSignature(m);
  function placeOne(): void {
    const index = remaining.findIndex((agent) => !agent.parentId || islands.has(agent.parentId) || !desiredIds.has(agent.parentId));
    const [agent] = remaining.splice(Math.max(0, index), 1);
    const island = createIsland(islands, agent, recipeOf(agent), started);
    islands.set(agent.agentId, island);
    const parent = islands.get(island.anchor ?? "");
    if (parent) routes.set(routeKey(parent.model.agentId, agent.agentId), makeRoute(parent, island));
  }
  return {
    sig,
    step(budgetMs) {
      const begin = performance.now();
      while (remaining.length) {
        placeOne();
        if (performance.now() - begin >= budgetMs) break;
      }
      return remaining.length === 0;
    },
    result() {
      if (remaining.length) throw new Error("layoutJob: el layout no terminó");
      return { sessionId: m.sessionId, sig, islands, routes };
    },
  };
}

/** The whole layout at once. */
export function layoutSession(m: WorldModel, recipeOf: (agent: IslandModel) => MeshedRecipe, started: number): PreparedWorld {
  const job = layoutJob(m, recipeOf, started);
  job.step(Infinity);
  return job.result();
}

/** Sessions whose prepared layout is kept (least recently used out). */
export const PRELOAD_KEEP = 6;

export interface Preloader {
  stats: { hits: number; misses: number; slices: number; sliceMaxMs: number };
  /** The prepared layout of `m`, if it is cached and still valid (same signature). */
  get(m: WorldModel): PreparedWorld | undefined;
  /** It leaves the cache: the scene takes the layout over and mutates its bridges. */
  take(sessionId: string): void;
  size(): number;
  /** Steps of work still to do: layouts to place and walks to work out. */
  pending(): number;
  /** The neighbours, nearest first: the cached ones stay fresh, the rest get an idle job; older jobs are dropped. */
  request(models: WorldModel[]): void;
  clear(): void;
}

/**
 * The layouts of the neighbour sessions, worked out in slices of `sliceMs` whenever `later` says there is idle time (it
 * calls `run` with the time it has). Never asks for a frame: nothing here touches the scene. A layout is cached as soon as
 * it is placed; then `walkStep` works out the walk of each island's character, one step per slice (true once it is done).
 */
export function createPreloader(recipeOf: (agent: IslandModel) => MeshedRecipe, later: (run: (idleMs: number) => void) => void,
  sliceMs = 4, walkStep: (island: Island) => boolean = () => true): Preloader {
  const cache = new Map<string, PreparedWorld>();
  const stats = { hits: 0, misses: 0, slices: 0, sliceMaxMs: 0 };
  let jobs: { id: string; job: LayoutJob }[] = [];
  let walks: Island[] = [];
  let queued = false;
  const queue = () => {
    if (queued || (!jobs.length && !walks.length)) return;
    queued = true;
    later(run);
  };
  function run(idleMs: number): void {
    queued = false;
    const next = jobs[0];
    if (!next && !walks.length) return;
    const began = performance.now();
    const done = next ? next.job.step(Math.min(sliceMs, Math.max(1, idleMs))) : false;
    if (!next && walkStep(walks[0])) walks.shift();
    stats.slices++;
    stats.sliceMaxMs = Math.max(stats.sliceMaxMs, performance.now() - began);
    if (done) {
      jobs.shift();
      cache.delete(next.id);
      const world = next.job.result();
      cache.set(next.id, world);
      walks.push(...[...world.islands.values()].filter((island) => island.hub === null));
      while (cache.size > PRELOAD_KEEP) cache.delete(cache.keys().next().value!);
    }
    queue();
  }
  return {
    stats,
    get: (m) => (cache.get(m.sessionId)?.sig === worldSignature(m) ? cache.get(m.sessionId) : undefined),
    take: (id) => { cache.delete(id); },
    size: () => cache.size,
    pending: () => jobs.length + walks.length,
    request(models) {
      // the nearest is touched last, so it is the last to leave the cache
      for (const m of [...models].reverse()) {
        const hit = cache.get(m.sessionId);
        if (hit?.sig !== worldSignature(m)) continue;
        cache.delete(m.sessionId);
        cache.set(m.sessionId, hit);
      }
      const old = jobs;
      jobs = models.filter((m) => cache.get(m.sessionId)?.sig !== worldSignature(m)).map((m) => ({
        id: m.sessionId,
        job: old.find((j) => j.id === m.sessionId && j.job.sig === worldSignature(m))?.job ?? layoutJob(m, recipeOf, performance.now()),
      }));
      queue();
    },
    clear() { jobs = []; walks = []; },
  };
}
