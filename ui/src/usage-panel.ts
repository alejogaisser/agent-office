import type { CodexLimits, CodexWindow, QuotaRankingRow, QuotaRankings, QuotaSnapshot, QuotaStatus, QuotaUpdate } from "./types";
import { renderCostSummary } from "./flow-panel";
import { bigNum, el, miniBar, mod, segBar, type Mod } from "./ui-kit"; // v3: modules, hero numerals and bars.
import { codexWindow } from "./view-models";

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

/** Module meta: when the window frees up (estimated while the % is an estimate). */
function metaText(snapshot: QuotaSnapshot): string {
  if (snapshot.resetsAt === null) return "";
  const reset = clock.format(new Date(snapshot.resetsAt));
  if (snapshot.status === "estimated") return `se libera ~${reset}`;
  if (snapshot.status === "reached") return `se libera ${reset}`;
  return "";
}

const CELLS = 20; // v3: the 5-hour meter has 20 cells of 5 % each.

// N4: Codex's observed windows.
const CODEX_WINDOWS = [["fiveHour", "5 h"], ["week", "7 d"]] as const;
const day = new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "2-digit" });

/** «14:20», with the date in front when it is not today. */
function moment(at: number, now: number): string {
  const date = new Date(at);
  const time = clock.format(date);
  return date.toDateString() === new Date(now).toDateString() ? time : `${day.format(date)} ${time}`;
}

/** One window: its numbers and bar, or «sin dato». The bar is never in the accent. */
function codexRow(key: string, name: string, window: CodexWindow | null, now: number): HTMLElement {
  const row = el("div", "codex-row");
  row.dataset.window = key;
  if (!window) {
    row.append(el("p", undefined, `${name}: sin dato`));
    return row;
  }
  const percent = digits.format(window.usedTenths / 10);
  const shown = Math.min(window.usedTenths / 10, 100);
  row.append(
    el("p", undefined, `${name}: ${percent} % · se libera ${moment(window.resetsAt, now)} · muestra de ${moment(window.sampledAt, now)}`),
    segBar({
      cells: CELLS,
      filled: shown / (100 / CELLS),
      tone: "neutral",
      meter: { now: shown, max: 100, text: `Codex, ventana de ${name}: ${percent} % observado` },
      label: `Límite de ${name} de Codex`,
    }),
  );
  return row;
}

class UsagePanel {
  readonly element: HTMLElement;
  private readonly module: Mod;
  private readonly hero = el("div", "quota-hero");
  private tokensText = "";
  private readonly status = el("p", "quota-status");
  private readonly caption = el("p", "phelp");
  private readonly gauge = el("div", "quota-gauge");
  private readonly alert = el("p", "quota-alert");
  private readonly costs = el("div", "flow-window-costs");
  private readonly rankElement = el("div", "quota-ranks-wrap");
  private rankings: QuotaRankings | null = null;
  private latestStatus: QuotaStatus = "scanning";
  private latestPercent: number | null = null;
  private openRankings: (() => void) | null = null;
  private sessionInfo: SessionLookup = () => undefined;
  private revision = -1;
  /** N4: Codex's module, beside Claude's in Consumo. */
  readonly codexElement: HTMLElement;
  private readonly codexModule: Mod;
  private codexLimits: CodexLimits | null = null;

  constructor() {
    // The module structure is built once: this element is persistent and only its parts change.
    this.module = mod("Claude · límite de 5 h", { id: "quota-heading" });
    this.element = this.module.root;
    this.element.classList.add("quota-panel");

    this.status.className = "quota-status";
    this.status.setAttribute("role", "status");
    this.status.textContent = "Calculando el % (leyendo el historial)…";
    this.caption.textContent = "«Te esperan» y la escena funcionan mientras se calcula.";

    const method = document.createElement("details");
    const summary = document.createElement("summary");
    summary.dataset.fid = "quota-method";
    summary.textContent = "¿Cómo se calcula?";
    const description = el("p", "phelp");
    description.textContent = "El techo es la mediana del consumo previo al rechazo en cada ventana registrada. Se cuenta la entrada, la caché escrita, la salida y el 10 % de la caché leída. El uso de claude.ai u otros dispositivos queda fuera de la estimación.";
    method.append(summary, description);

    this.element.tabIndex = -1;
    this.gauge.hidden = true;
    this.alert.hidden = true;

    const view = el("button", "btn wbtn quota-rank-link", "Ver quién consume");
    view.type = "button";
    view.dataset.fid = "quota-rank-link";
    view.addEventListener("click", () => this.openRankings?.());

    this.costs.hidden = true;
    this.module.body.append(this.hero, this.status, this.gauge, this.alert, this.caption, this.costs, method, view);

    this.codexModule = mod("Límites de Codex", { id: "codex-limits-heading", meta: "observado" });
    this.codexElement = this.codexModule.root;
    this.codexElement.classList.add("codex-limits");
    this.refreshCodex();
  }

  /** N4: checked against `now` again, in case the app is back from a suspension. */
  refreshCodex(now = Date.now()): void {
    const rows = CODEX_WINDOWS.map(([key, name]) => codexRow(key, name, codexWindow(this.codexLimits, key, now), now));
    const note = el("p", "phelp", "Lo informa Codex en sus archivos locales. Vale a la hora de la muestra.");
    this.codexModule.body.replaceChildren(...rows, note);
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
    const ranks = this.rankings;
    const m = mod("Quién consume en esta ventana", { id: "quota-rank-heading", meta: this.tokensText ? shortTokens(this.countedTokens) + " tokens" : "" });
    const total = el("p", "quota-total", this.tokensText);
    m.body.append(total);
    this.rankElement.replaceChildren(m.root);
    if (!ranks || ranks.sessions.length === 0) {
      const none = this.countedTokens > 0
        ? "Hay consumo, pero todavía falta el detalle de quién lo usó."
        : "Todavía no hay consumo para mostrar en esta ventana.";
      m.body.append(el("p", "phelp", none));
      return;
    }
    m.body.append(
      this.rankingList("Sesiones", ranks.sessions, ranks.moreSessions, "sesiones"),
      this.rankingList("Agentes", ranks.agents, ranks.moreAgents, "agentes"),
    );
  }

  private rankingList(label: string, rows: QuotaRankingRow[], more: number, unit: string): HTMLElement {
    const section = el("section", "quota-rank-group");
    section.append(el("h3", "quota-rank-title", label));
    const list = el("ol", "quota-ranks");
    rows.forEach((row, index) => {
      const known = this.sessionInfo(row.sessionId);
      const title = known?.title || row.sessionTitle;
      const name = (row.role === null ? title : `${row.role} · ${title}`)
        + (known && !known.closed ? "" : " (cerrada)");
      const item = el("li", "rank");
      const rank = el("span", "rank__n", String(index + 1).padStart(2, "0"));
      rank.setAttribute("aria-hidden", "true");
      const givenName = el("strong", "rank__name", name);
      givenName.title = name;
      const counts = el("span", "rank__v", `${digits.format(row.countedTenths / 10)} tokens · ${digits.format(row.percentTenths / 10)} %`);
      const bar = miniBar(row.percentTenths / 1000, `Proporción del consumo de ${name}: ${digits.format(row.percentTenths / 10)} %`);
      item.append(rank, givenName, bar, counts);
      list.append(item);
    });
    section.append(list);
    if (more > 0) section.append(el("p", "phelp", `+${more} ${unit}`));
    return section;
  }

  private countedTokens = 0;
  private lastUpdate: QuotaUpdate | null = null;

  /** S21: the last accepted update (null before the first), for the rings of the dashboard. */
  latest(): QuotaUpdate | null {
    return this.lastUpdate;
  }

  apply(update: QuotaUpdate): void {
    const { revision, snapshot, rankings, threshold, costs } = update;
    if (revision <= this.revision) return;
    this.revision = revision;
    this.lastUpdate = update;
    this.codexLimits = update.codex ?? null;
    this.refreshCodex();
    this.latestStatus = snapshot.status;
    this.latestPercent = snapshot.estimatedPercent;
    this.rankings = rankings;
    this.costs.hidden = !costs;
    if (costs) renderCostSummary(this.costs, costs);

    const percent = snapshot.estimatedPercent;
    const warned = percent !== null && percent >= threshold;
    this.gauge.hidden = percent === null;
    if (percent === null) {
      this.gauge.replaceChildren();
    } else {
      const shown = Math.min(percent, 100);
      this.gauge.replaceChildren(
        segBar({
          cells: CELLS,
          filled: shown / (100 / CELLS),
          marker: Math.round(threshold / (100 / CELLS)),
          tone: warned ? "accent" : "neutral",
          meter: { now: shown, max: 100, text: `~${percent} % (estimado)` },
          label: "Porcentaje estimado del límite de 5 h",
        }),
        el("span", "quota-threshold", `Umbral ${threshold} %`),
      );
    }
    this.element.classList.toggle("quota-warning", warned);
    this.alert.hidden = !warned;
    this.alert.textContent = warned ? `Alerta: pasaste el ${threshold} %. Pausá, compactá o cerrá sesiones antes de chocar.` : "";

    const { input, cacheWrite, cacheRead, output } = snapshot.usage;
    this.countedTokens = snapshot.countedTenths / 10;
    this.tokensText = shortTokens(this.countedTokens) + " tokens en esta ventana";
    // Hero numerals: the window's tokens and the estimated percentage.
    this.hero.replaceChildren(bigNum(shortTokens(this.countedTokens), "tokens en esta ventana", warned ? "accent" : "neutral"));
    if (percent !== null) this.hero.append(bigNum(`~${percent} %`, "estimado", warned ? "accent" : "neutral"));
    this.module.meta.textContent = metaText(snapshot);
    this.caption.textContent = snapshot.status === "scanning"
      ? "«Te esperan» y la escena funcionan mientras se calcula."
      : `Entrada ${digits.format(input)} · caché escrita ${digits.format(cacheWrite)} · caché leída ${digits.format(cacheRead)} · salida ${digits.format(output)}`;
    const next = statusText(snapshot);
    if (this.status.textContent !== next) this.status.textContent = next;
    if (this.rankElement.isConnected) this.renderRankings();
  }
}

export const usagePanel = new UsagePanel();
