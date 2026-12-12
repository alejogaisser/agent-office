import { icon, type IconName } from "../icons";
import { card, el } from "../ui-kit";
import type { WorkflowModel } from "../view-models";

export interface WorkflowHandlers {
  onSession(id: string): void;
}

export function renderWorkflow(host: HTMLElement, m: WorkflowModel, h?: WorkflowHandlers): void {
  const body = card(host, { title: "Workflow activo", icon: "activity" });
  const status = el("span", "workflow__status", m.statusText);
  status.dataset.status = m.status;
  const title = el("h3", "workflow__name", m.title);
  title.title = m.title;
  const project = el("p", "workflow__project", m.project);
  project.title = m.project;
  body.append(title, project, status);
  if (m.description) {
    const description = el("p", "workflow__description", m.description);
    description.title = m.description;
    body.append(description);
  }

  const details = el("dl", "workflow__details");
  const appendDetail = (symbol: IconName, label: string, value: string): void => {
    const row = el("div", "workflow__detail");
    const term = el("dt");
    term.append(icon(symbol), label);
    row.append(term, el("dd", "num", value));
    details.append(row);
  };
  if (m.steps && m.stepsLabel) appendDetail("list-checks", m.stepsLabel, m.steps.completed + " / " + m.steps.total);
  appendDetail("bot", "Agentes", String(m.agents));
  appendDetail("clock", "Inicio", m.start);
  appendDetail("timer", "Transcurrido", m.elapsed);
  body.append(details);

  const switcher = el("select", "workflow__switch");
  switcher.dataset.fid = "wf-switch";
  switcher.setAttribute("aria-label", "Cambiar sesión");
  for (const session of m.sessions) {
    const option = el("option", undefined, session.label);
    option.value = session.id;
    switcher.append(option);
  }
  switcher.value = m.sessionId;
  switcher.disabled = m.sessions.length === 0;
  if (h) switcher.addEventListener("change", () => h.onSession(switcher.value));
  body.append(switcher);
}
