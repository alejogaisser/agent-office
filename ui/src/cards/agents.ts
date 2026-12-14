import { icon } from "../icons";
import { card, el, miniBar } from "../ui-kit";
import type { AgentRowModel } from "../view-models";

interface AgentsModel {
  rows: AgentRowModel[];
  more: number;
  archived: number;
}

export function renderAgents(host: HTMLElement, m: AgentsModel): void {
  const body = card(host, { title: "Agentes y consumo", icon: "bot" });
  if (m.rows.length > 0) {
    const rows = el("ul", "agent-rows");
    for (const agent of m.rows) {
      const row = el("li", "agent-row");
      const name = el("span", "agent-row__name", agent.name);
      name.title = agent.name;
      const identity = el("div", "agent-row__identity");
      identity.append(icon(agent.id === "main" ? "user" : "bot"), name);

      const badge = el("span", "dashboard-mark");
      badge.dataset.mark = agent.mark;
      badge.setAttribute("aria-hidden", "true");
      if (agent.mark === "done") badge.append(icon("check"));
      const state = el("div", "agent-row__state");
      state.append(badge, agent.statusText);
      row.append(
        identity,
        state,
        miniBar(agent.share, agent.name + ": " + agent.percentText + " del consumo de la sesión"),
        el("span", "agent-row__share num", agent.percentText),
        el("span", "agent-row__tokens num", agent.tokensText),
      );
      rows.append(row);
    }
    body.append(rows);
  }
  if (m.more > 0) body.append(el("p", "note", "+" + m.more + " más"));
  if (m.archived > 0) {
    body.append(el("p", "note", m.archived + (m.archived === 1 ? " terminado archivado" : " terminados archivados")));
  }
}
