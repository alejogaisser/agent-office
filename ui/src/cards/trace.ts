import { icon } from "../icons";
import { card, el } from "../ui-kit";
import type { TraceModel } from "../view-models";

export interface TraceHandlers {
  onAll(): void;
}

export function renderTrace(host: HTMLElement, m: TraceModel, h?: TraceHandlers): void {
  const open = el("button", "card__link", "Ver todo");
  open.type = "button";
  open.dataset.fid = "trace-all";
  if (h) open.addEventListener("click", () => h.onAll());
  const body = card(host, { title: "Trazabilidad del progreso", icon: "git-commit-vertical", meta: open });

  if (m.items.length === 0) {
    body.append(el("p", "card__empty", "Todavía no hay actividad registrada"));
    return;
  }
  const list = el("ol", "trace-items");
  for (const item of m.items) {
    const row = el("li", "trace-item");
    row.dataset.mark = item.mark;
    const time = el("time", "trace-item__time num", item.time);
    const marker = el("span", "trace-item__mark");
    marker.setAttribute("aria-hidden", "true");
    if (item.mark === "done") marker.append(icon("check"));
    if (item.mark === "alert") marker.append(icon("shield-alert"));
    const content = el("div", "trace-item__content");
    const title = el("strong", "trace-item__title", item.title);
    const detail = el("p", "trace-item__detail", [item.agent, item.detail].filter(Boolean).join(" · "));
    detail.title = detail.textContent ?? "";
    content.append(title, detail);
    row.append(time, marker, content);
    list.append(row);
  }
  body.append(list);
}
