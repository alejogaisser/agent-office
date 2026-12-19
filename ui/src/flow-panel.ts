import type { FlowCosts } from "./types";

const tokens = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function labelTenths(tenths: number): string {
  return tokens.format(tenths / 10) + " tokens";
}

function modelRows(models: FlowCosts["byModel"]): HTMLUListElement {
  const list = el("ul");
  for (const [model, counted] of Object.entries(models)) {
    list.append(el("li", model + " · " + labelTenths(counted)));
  }
  return list;
}

export function renderCostSummary(root: HTMLElement, summary: FlowCosts): void {
  root.replaceChildren(
    el("p", summary.launched === 1 ? "1 subagente lanzado" : summary.launched + " subagentes lanzados"),
    el("p", "Arranque de subagentes · " + labelTenths(summary.startupTenths)),
    modelRows(summary.byModel),
  );
}
