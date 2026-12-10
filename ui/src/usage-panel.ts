import type { QuotaRankingRow, QuotaRankings, QuotaSnapshot, QuotaStatus, QuotaUpdate } from "./types";
import { renderCostSummary } from "./flow-panel";

type SessionLookup = (id: string) => { title: string; closed: boolean } | undefined;

const digits = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function shortTokens(count: number): string {
  if (count >= 1_000_000) return digits.format(count / 1_000_000) + " M";
  if (count >= 1_000) return digits.format(count / 1_000) + " k";
  return digits.format(count);
}

function statusText(snapshot: QuotaSnapshot): string {
  const reset = snapshot.resetsAt === null ? "" : clock.format(new Date(snapshot.resetsAt));
  switch (snapshot.status) {
    case "scanning": return "Calculando el % (leyendo el historial)…";
    case "unavailable": return "No se pudo estimar el % con el historial disponible.";
    case "noHits": return "Sin choques registrados para estimar el %";
    case "noActivity": return "Esperando actividad para iniciar una ventana.";
    case "estimated": return `~${snapshot.estimatedPercent} % (estimado) · se libera ~${reset} (estimado)`;
    case "reached": return `Límite alcanzado · se libera ${reset}`;
  }
}

class UsagePanel {
  readonly element = document.createElement("section");
  private readonly tokens = document.createElement("p");
  private readonly status = document.createElement("p");
  private readonly caption = document.createElement("p");
  private readonly meter = document.createElement("progress");
  private readonly gauge = document.createElement("div");
  private readonly thresholdText = document.createElement("span");
  private readonly alert = document.createElement("p");
  private readonly costs = document.createElement("div");
  private readonly rankElement = document.createElement("section");
  private rankings: QuotaRankings | null = null;
  private latestStatus: QuotaStatus = "scanning";
  private latestPercent: number | null = null;
  private openRankings: (() => void) | null = null;
  private sessionInfo: SessionLookup = () => undefined;
  private revision = -1;

  constructor() {
    this.element.className = "quota-panel";
    this.element.setAttribute("aria-labelledby", "quota-heading");
    const heading = document.createElement("h2");
    heading.className = "psec";
    heading.id = "quota-heading";
    heading.textContent = "Límite de 5 h";

    this.tokens.className = "quota-tokens";
    this.status.className = "quota-status";
    this.status.setAttribute("role", "status");
    this.status.textContent = "Calculando el % (leyendo el historial)…";
    this.caption.className = "phelp";
    this.caption.textContent = "«Te esperan» y la escena funcionan mientras se calcula.";

    const method = document.createElement("details");
    const summary = document.createElement("summary");
    summary.dataset.fid = "quota-method";
    summary.textContent = "¿Cómo se calcula?";
    const description = document.createElement("p");
    description.className = "phelp";
    description.textContent = "El techo es la mediana del consumo previo al rechazo en cada ventana registrada. Se cuenta la entrada, la caché escrita, la salida y el 10 % de la caché leída. El uso de claude.ai u otros dispositivos queda fuera de la estimación.";
    method.append(summary, description);

    this.element.tabIndex = -1;
    this.gauge.className = "quota-gauge";
    this.meter.max = 100;
    this.meter.setAttribute("aria-label", "Porcentaje estimado del límite de 5 h");
    this.thresholdText.className = "quota-threshold";
    this.gauge.append(this.meter, this.thresholdText);
    this.gauge.hidden = true;
    this.alert.className = "quota-alert";
    this.alert.hidden = true;

    const view = document.createElement("button");
    view.type = "button";
    view.className = "btn wbtn quota-rank-link";
    view.dataset.fid = "quota-rank-link";
    view.textContent = "Ver quién consume";
    view.addEventListener("click", () => this.openRankings?.());

    this.costs.className = "flow-window-costs";
    this.costs.hidden = true;
    this.element.append(heading, this.tokens, this.status, this.gauge, this.alert, this.caption, this.costs, method, view);
  }

  setNavigation(open: () => void, lookup: SessionLookup): void {
    this.openRankings = open;
    this.sessionInfo = lookup;
  }

  focus(): void {
    this.element.scrollIntoView({ block: "nearest" });
    this.element.focus({ preventScroll: true });
  }

  pillSummary(): string {
    if (this.latestStatus === "scanning") return "calculando el %…";
    if (this.latestStatus === "reached") return "Límite alcanzado";
    return this.latestPercent === null ? "" : `~${this.latestPercent} % (est.)`;
  }

  focusRankings(): void {
    this.rankElement.scrollIntoView({ block: "start" });
    this.rankElement.focus({ preventScroll: true });
  }

  mountRankings(body: HTMLElement): void {
    this.rankElement.tabIndex = -1;
    this.rankElement.setAttribute("aria-labelledby", "quota-rank-heading");
    this.renderRankings();
    body.append(this.rankElement);
  }

  private renderRankings(): void {
    const heading = document.createElement("h2");
    heading.className = "psec";
    heading.id = "quota-rank-heading";
    heading.textContent = "Quién consume en esta ventana";
    const total = document.createElement("p");
    total.textContent = this.tokens.textContent;
    const ranks = this.rankings;
    this.rankElement.replaceChildren(heading, total);
    if (!ranks || ranks.sessions.length === 0) {
      const empty = document.createElement("p");
      empty.className = "phelp";
      empty.textContent = "Todavía no hay consumo para mostrar en esta ventana.";
      this.rankElement.append(empty);
      return;
    }
    this.rankElement.append(
      this.rankingList("Sesiones", ranks.sessions, ranks.moreSessions, "sesiones"),
      this.rankingList("Agentes", ranks.agents, ranks.moreAgents, "agentes"),
    );
  }

  private rankingList(label: string, rows: QuotaRankingRow[], more: number, unit: string): HTMLElement {
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = label;
    const list = document.createElement("ol");
    list.className = "quota-ranks";
    for (const row of rows) {
      const known = this.sessionInfo(row.sessionId);
      const title = known?.title || row.sessionTitle;
      const name = (row.role === null ? title : `${row.role} · ${title}`)
        + (known && !known.closed ? "" : " (cerrada)");
      const item = document.createElement("li");
      const givenName = document.createElement("strong");
      givenName.textContent = name;
      const counts = document.createElement("span");
      counts.textContent = `${digits.format(row.countedTenths / 10)} tokens · ${digits.format(row.percentTenths / 10)} %`;
      const bar = document.createElement("progress");
      bar.max = 1000;
      bar.value = row.percentTenths;
      bar.setAttribute("aria-label", `Proporción del consumo de ${name}`);
      item.append(givenName, counts, bar);
      list.append(item);
    }
    section.append(heading, list);
    if (more > 0) {
      const remainder = document.createElement("p");
      remainder.className = "phelp";
      remainder.textContent = `+${more} ${unit}`;
      section.append(remainder);
    }
    return section;
  }


  apply({ revision, snapshot, rankings, threshold, costs }: QuotaUpdate): void {
    if (revision <= this.revision) return;
    this.revision = revision;
    this.latestStatus = snapshot.status;
    this.latestPercent = snapshot.estimatedPercent;
    this.rankings = rankings;
    this.costs.hidden = !costs;
    if (costs) renderCostSummary(this.costs, costs);

    const percent = snapshot.estimatedPercent;
    const warned = percent !== null && percent >= threshold;
    this.gauge.hidden = percent === null;
    this.meter.value = percent === null ? 0 : Math.min(percent, 100);
    this.gauge.style.setProperty("--threshold", `${threshold}%`);
    this.thresholdText.textContent = `Umbral ${threshold} %`;
    this.element.classList.toggle("quota-warning", warned);
    this.alert.hidden = !warned;
    this.alert.textContent = warned ? `Alerta: pasaste el ${threshold} %. Pausá, compactá o cerrá sesiones antes de chocar.` : "";

    const { input, cacheWrite, cacheRead, output } = snapshot.usage;
    this.tokens.textContent = shortTokens(snapshot.countedTenths / 10) + " tokens en esta ventana";
    this.caption.textContent = snapshot.status === "scanning"
      ? "«Te esperan» y la escena funcionan mientras se calcula."
      : `Entrada ${digits.format(input)} · caché escrita ${digits.format(cacheWrite)} · caché leída ${digits.format(cacheRead)} · salida ${digits.format(output)}`;
    const next = statusText(snapshot);
    if (this.status.textContent !== next) this.status.textContent = next;
    if (this.rankElement.isConnected) this.renderRankings();
  }
}

export const usagePanel = new UsagePanel();
