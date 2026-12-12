import { card, el, segBar } from "../ui-kit";
import type { ProgressModel } from "../view-models";

export function renderProgress(host: HTMLElement, m: ProgressModel): void {
  const meta = m.meta ? el("span", "note", m.meta) : undefined;
  if (meta && m.metaTitle) meta.title = m.metaTitle;
  const body = card(host, { title: "Progreso global", icon: "target", meta });
  if (m.empty) {
    body.append(el("p", "card__empty", m.empty));
    return;
  }
  const value = el("div", "progress__value");
  value.append(el("strong", "progress__percent num", m.percentText ?? ""), el("span", undefined, m.countText ?? ""));
  const cells = segBar({ cells: 20, filled: m.filled, tone: "accent", label: m.aria });
  body.append(value, cells);
}
