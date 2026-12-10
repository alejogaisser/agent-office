import { getSessionFlow } from "./ipc";
import type { FlowCosts, SessionFlow } from "./types";

const tokens = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 });
const time = new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const MAX_DRAWN_EDGES = 200;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function labelTenths(tenths: number): string {
  return tokens.format(tenths / 10) + " tokens";
}

function estimate(quarters: number): string {
  const amount = quarters / 4;
  return "~" + (amount >= 500 ? tokens.format(amount / 1_000) + " k" : tokens.format(amount)) + " tokens";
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

type Request = { id: string; revision: number };

function matches(a: Request | null, b: Request): boolean {
  return a?.id === b.id && a.revision === b.revision;
}

export class FlowPanel {
  private requested: Request | null = null;
  private loaded: Request | null = null;
  private inflight = false;
  private lastStart = 0;
  private timer: number | undefined;
  private view: SessionFlow | null = null;
  private failed = false;
  private stamp = 0;
  private section = el("section");
  private rendered = "";

  constructor(private readonly invalidate: () => void) {
    this.section.className = "flow-panel";
    this.section.setAttribute("aria-labelledby", "flow-heading");
  }

  signature(): number {
    return this.stamp;
  }

  render(id: string, revision: number): HTMLElement {
    const request = { id, revision };
    this.requested = request;
    this.fetchIfNeeded(request);
    const key = id + ":" + this.stamp;
    if (key === this.rendered) return this.section;
    this.rendered = key;

    const heading = el("h3", "Flujo");
    heading.id = "flow-heading";
    heading.className = "psec";
    this.section.replaceChildren(heading);
    if (this.loaded?.id !== id) {
      const loading = el("p", "Cargando el flujo…");
      loading.setAttribute("role", "status");
      this.section.append(loading);
    } else if (this.failed || !this.view) {
      const empty = el("p", this.failed ? "No se pudo leer el flujo de la sesión." : "Todavía no hay un transcript para esta sesión.");
      empty.setAttribute("role", "status");
      this.section.append(empty);
    } else {
      this.renderFlow(this.view);
    }
    return this.section;
  }

  private fetchIfNeeded(request: Request): void {
    if (matches(this.loaded, request) || this.inflight) return;
    const wait = this.lastStart + 500 - performance.now();
    if (wait > 0) {
      this.timer ??= window.setTimeout(() => {
        this.timer = undefined;
        this.invalidate();
      }, wait);
      return;
    }
    this.inflight = true;
    this.lastStart = performance.now();
    void getSessionFlow(request.id).then(
      (view) => this.accept(request, view, false),
      () => this.accept(request, null, true),
    ).finally(() => {
      this.inflight = false;
      this.invalidate();
    });
  }

  private accept(request: Request, view: SessionFlow | null, failed: boolean): void {
    if (this.requested?.id !== request.id) return;
    this.loaded = request;
    this.view = view;
    this.failed = failed;
    this.stamp++;
  }

  private renderFlow(view: SessionFlow): void {
    if (view.partial) this.section.append(el("p", "Flujo parcial. La sesión supera el límite de lectura."));
    const messageTokens = view.messageQuarters / 4;
    const percent = view.countedTenths > 0
      ? ", " + tokens.format(messageTokens * 1000 / view.countedTenths) + " % de los tokens de la sesión"
      : "";
    this.section.append(el("p", "Mensajes entre agentes: ~" + tokens.format(messageTokens) + " tokens" + percent));
    const roleCounts = new Map<string, number>();
    const names = view.agents.map(({ role }) => {
      const count = (roleCounts.get(role) ?? 0) + 1;
      roleCounts.set(role, count);
      return count === 1 ? role : role + " " + count;
    });
    const visibleEdges = view.edges.slice(0, MAX_DRAWN_EDGES);
    if (visibleEdges.length < view.edges.length) {
      this.section.append(el("p", "Se muestran " + visibleEdges.length + " de " + view.edges.length + " eventos."));
    }
    const launches = visibleEdges.filter(({ kind }) => kind === "launch");
    if (view.summary.launched === 0) {
      this.section.append(el("p", "Main no lanzó subagentes"));
    } else {
      const seen = new Set<number>();
      const tree = el("ul");
      tree.className = "flow-tree";
      const branch = (agent: number, text: string): HTMLLIElement => {
        const item = el("li", text);
        if (seen.has(agent)) return item;
        seen.add(agent);
        const children = launches.filter(({ from }) => from === agent);
        if (children.length) {
          const list = el("ul");
          for (const { to, tokenQuarters } of children) {
            if (to === null) continue;
            list.append(branch(to, "→ " + names[to] + " · lanzamiento" +
              (tokenQuarters === null ? "" : " · " + estimate(tokenQuarters))));
          }
          item.append(list);
        }
        return item;
      };
      const main = branch(0, "Main");
      main.className = "flow-main";
      tree.append(main);
      for (const { from } of launches) {
        if (!seen.has(from)) tree.append(branch(from, names[from]));
      }
      this.section.append(tree);
    }

    const events = el("ul");
    events.className = "flow-events";
    for (const edge of visibleEdges) {
      if (edge.kind === "launch") continue;
      const target = edge.to === null ? "destino sin identificar" : names[edge.to];
      const peer = edge.kind === "message" && edge.from > 0 && edge.to !== null && edge.to > 0;
      const size = edge.pending ? " · pendiente" : edge.tokenQuarters === null ? " · sin datos de tokens"
        : " · " + estimate(edge.tokenQuarters);
      const kind = edge.kind === "report" ? "Informe" : peer ? "Mensaje de subagente a subagente" : "Mensaje";
      const item = el("li", kind + " · " + names[edge.from] + " → " + target + size);
      if (peer) item.className = "flow-peer";
      events.append(item);
    }
    if (events.children.length) this.section.append(events);

    this.section.append(el("h4", "Consumo de la sesión"));
    const summary = el("div");
    renderCostSummary(summary, view.summary);
    this.section.append(summary);
    this.section.append(el("h4", "Causas por agente"));
    const reports = new Map(view.edges.filter(({ kind }) => kind === "report").map((edge) => [edge.from, edge]));
    for (const [index, { causes }] of view.agents.slice(0, 128).entries()) {
      const card = el("section");
      card.className = "flow-agent card";
      const title = el("h5", names[index]);
      title.className = "card__title";
      card.append(title);
      if (!causes) {
        card.append(el("p", "Sin datos de tokens"));
      } else {
        card.append(el("p", "Total · " + labelTenths(causes.countedTenths)), modelRows(causes.byModel));
        const list = el("dl");
        for (const [name, value] of [
          ["Arranque", causes.startupTenths],
          ["Reescritura de caché tras pausa", causes.rewriteTenths],
          ["Crecimiento del contexto", causes.growthTenths],
          ["Caché leída ponderada", causes.cacheReadTenths],
          ["Salida", causes.outputTenths],
        ] as const) {
          list.append(el("dt", name), el("dd", labelTenths(value)));
        }
        for (const rewrite of causes.rewrites.slice(0, 10)) {
          const minutes = Math.round(rewrite.pauseMs / 60_000);
          const duration = minutes >= 60 ? Math.floor(minutes / 60) + " h " + (minutes % 60) + " min" : minutes + " min";
          list.append(el("dt", "Reescritura a las " + time.format(rewrite.at) + " · pausa de " + duration),
            el("dd", labelTenths(rewrite.tokens * 10)));
        }
        if (causes.rewrites.length > 10) {
          list.append(el("dt", "Reescrituras adicionales"), el("dd", String(causes.rewrites.length - 10)));
        }
        const report = reports.get(index);
        if (report?.tokenQuarters != null) {
          list.append(el("dt", "Informe devuelto, incluido en la salida"),
            el("dd", labelTenths(report.tokenQuarters / 4 * 10)));
        }
        card.append(list);
      }
      this.section.append(card);
    }
    if (view.agents.length > 128) {
      this.section.append(el("p", "Se muestran 128 de " + view.agents.length + " agentes."));
    }
  }
}
