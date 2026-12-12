import { icon } from "../icons";
import { card, el } from "../ui-kit";
import type { SummaryModel } from "../view-models";

export function renderSummary(host: HTMLElement, m: SummaryModel): void {
  const body = card(host, { title: "Resumen", icon: "file-text" });
  const list = el("ul", "summary-lines");
  if (m.empty) body.append(el("p", "card__empty", m.empty));
  for (const line of m.lines) {
    const row = el("li", "summary-line");
    const symbol = icon(line.mark === "done" ? "circle-check" : line.mark === "work" ? "play" : "circle");
    row.dataset.mark = line.mark;
    row.append(symbol, line.text);
    list.append(row);
  }
  if (m.lines.length > 0) body.append(list);

  const elapsed = el("div", "summary-elapsed");
  elapsed.append(el("span", "summary-elapsed__label", "Tiempo transcurrido"), el("strong", "num", m.elapsed));
  body.append(elapsed);
}
