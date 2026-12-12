import { card, el, ring } from "../ui-kit";
import type { RingModel } from "../view-models";

export interface ResourcesHandlers {
  onConsumo(): void;
}

export function renderResources(host: HTMLElement, m: RingModel[], h?: ResourcesHandlers): void {
  const open = el("button", "card__link", "Ver consumo");
  open.type = "button";
  open.dataset.fid = "res-open";
  if (h) open.addEventListener("click", () => h.onConsumo());
  const body = card(host, { title: "Consumo", icon: "chart-column", meta: open });
  const rings = el("ul", "resources-rings");
  for (const entry of m) {
    const item = el("li", "resources-ring");
    item.dataset.key = entry.key;
    const label = el("span", "resources-ring__label", entry.label);
    label.setAttribute("aria-hidden", "true");
    item.append(ring(entry.percent, entry.text, entry.aria), label);
    rings.append(item);
  }
  body.append(rings);
}
