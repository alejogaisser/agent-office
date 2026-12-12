import { icon } from "../icons";
import { card, el } from "../ui-kit";
import type { FlowModel } from "../view-models";

export function renderStepper(host: HTMLElement, m: FlowModel): void {
  const body = card(host, { title: m.title, icon: "layers" });
  if (m.empty) {
    body.append(el("p", "card__empty", m.empty));
    return;
  }

  const list = el("ol", "stepper");
  list.setAttribute("aria-label", m.aria);
  for (const [index, step] of m.steps.entries()) {
    const previous = m.steps[index - 1];
    const item = el("li", "stepper__item");
    item.dataset.state = step.state;
    item.title = step.title;
    if (step.state === "current") item.setAttribute("aria-current", "step");
    if (previous && step.state !== "pending" && (
      previous.state === "done" || (previous.state === "more" && previous.label.startsWith("✓"))
    ) && step.state !== "more") {
      item.dataset.connected = "done";
    }
    const number = el("span", "stepper__circle num");
    number.setAttribute("aria-hidden", "true");
    if (step.state === "done") number.append(icon("check"));
    else number.textContent = step.n === null ? "…" : String(step.n);

    const label = el("span", "stepper__label", step.label);
    if (step.state !== "more") {
      const status = { done: "Completada", current: "En ejecución", pending: "Pendiente" }[step.state];
      item.append(el("span", "sr-only", status + ": "));
    } else {
      label.setAttribute("aria-hidden", "true");
      item.append(el("span", "sr-only", step.title));
    }
    item.append(number, label);
    list.append(item);
  }
  body.append(list);
}
