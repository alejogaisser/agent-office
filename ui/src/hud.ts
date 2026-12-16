// STUB (Fase 1, Claude lane): just enough HUD for main.ts to compile and for the data lane to be exercised by hand.
// The voxel lane (Codex) replaces this whole file with the real corner block, selector, gear and history button.
import type { CreateHud } from "./world-api";

export const createHud: CreateHud = (root) => {
  root.classList.add("hud-stub");
  return {
    render(corner, bar, h) {
      const lines = [corner.sessionText, corner.activeText, corner.tokensText, corner.windowText].filter((x): x is string => !!x);
      const block = document.createElement("button");
      block.type = "button";
      block.dataset.fid = "hud:corner";
      block.textContent = lines.join(" · ");
      block.addEventListener("click", () => h.onConsumo());
      const tools = document.createElement("span");
      for (const [label, fid, fn] of [["Opciones", "hud:gear", h.onOptions], ["Historial", "hud:history", h.onHistory]] as const) {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.fid = fid;
        b.textContent = label;
        b.addEventListener("click", () => fn());
        tools.append(b);
      }
      const nodes: Node[] = [block, tools];
      if (bar.visible) {
        const row = document.createElement("div");
        row.setAttribute("role", "toolbar");
        for (const s of bar.active) {
          const b = document.createElement("button");
          b.type = "button";
          b.dataset.fid = `slot:${s.sessionId}`;
          b.setAttribute("aria-pressed", String(s.selected));
          b.textContent = `${s.title}${s.waiting ? " !" : ""} · ${s.elapsedText}`;
          b.addEventListener("click", () => h.onSelect(s.sessionId));
          row.append(b);
        }
        for (const p of bar.paused) {
          const b = document.createElement("button");
          b.type = "button";
          b.dataset.fid = `paused:${p.sessionId}`;
          b.textContent = `${p.title} (${p.meta}) · Dar por terminada`;
          b.addEventListener("click", () => h.onDismiss(p.sessionId));
          row.append(b);
        }
        nodes.push(row);
      }
      const active = document.activeElement as HTMLElement | null;
      const fid = active && root.contains(active) ? active.closest("[data-fid]")?.getAttribute("data-fid") : null;
      root.replaceChildren(...nodes);
      if (fid) root.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`)?.focus();
    },
  };
};
