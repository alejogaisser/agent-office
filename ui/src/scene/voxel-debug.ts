import type { WorldApi } from "../world-api";

interface LabelDiagnostics {
  overlap: number;
  accentPct: number;
  recipes: { agentId: string; recipeId: string; height: number }[];
  lod: { near: number; mid: number; far: number };
  tris: number;
  workerMs: number;
  /** fixes-e: the last island add, the last relays and the staged upload (all optional: the F3 box adapts). */
  adds?: { ids: string[]; frames: { totalMs: number }[]; buildMs: number; totalMs: number } | null;
  relays?: { fresh: number[]; existing: number[] };
  staging?: { pending: number; uploadedBytes: number };
}

const ms = (values: number[]) => values.length ? values.map((v) => v.toFixed(0)).join(" ") : "–";

const mounted = new WeakSet<HTMLElement>();

export function initVoxelDebug(el: HTMLElement, world: WorldApi, diagnostics: () => LabelDiagnostics | undefined): void {
  if (mounted.has(el)) return;
  mounted.add(el);
  let timer: number | undefined;
  const draw = (): void => {
    if (document.hidden) return;
    const d = world.debug();
    const extra = diagnostics();
    el.textContent = [
      `voxels ${d.voxels} islands ${d.islands}`,
      `calls ${d.calls} · buildMs ${d.buildMs.toFixed(1)} · frames ${d.frames}`,
      ...(extra ? [`lod near=${extra.lod.near} mid=${extra.lod.mid} far=${extra.lod.far} · tris ${extra.tris}`,
        `workerMs ${extra.workerMs.toFixed(1)}`] : []),
      ...(extra?.adds ? [
        `alta ${extra.adds.ids.join(",")} · ${extra.adds.frames.length} cuadros · build máx ${extra.adds.buildMs.toFixed(1)} · total máx ${extra.adds.totalMs.toFixed(1)} ms`,
        `cuadros total ${extra.adds.frames.map((f) => f.totalMs.toFixed(1)).join(" ")} ms`] : []),
      ...(extra?.relays ? [`relevos nuevos ${ms(extra.relays.fresh)} ms · existentes ${ms(extra.relays.existing)} ms`] : []),
      ...(extra?.staging ? [`subida ${(extra.staging.uploadedBytes / 1048576).toFixed(1)} MB · pendiente ${extra.staging.pending}`] : []),
      `packets ${d.packets} · pulses ${d.pulses} · expansions ${d.expansions}`,
      `fit ${d.fit}`,
      `labels overlap=${extra?.overlap ?? 0}`,
      `accentPct ${extra?.accentPct.toFixed(2) ?? "0.00"}`,
      ...(extra?.recipes ?? []).map((r) => `${r.agentId} recipeId=${r.recipeId} height=${r.height}`),
    ].join("\n");
  };
  window.addEventListener("keydown", (event) => {
    if (event.key !== "F3" || event.altKey || event.repeat) return;
    event.preventDefault();
    el.hidden = !el.hidden;
    if (el.hidden) {
      window.clearInterval(timer);
      timer = undefined;
    } else {
      draw();
      timer = window.setInterval(draw, 400);
    }
  });
}
