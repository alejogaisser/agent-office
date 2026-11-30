import type { QuotaSnapshot, QuotaUpdate } from "./types";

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

    this.element.append(heading, this.tokens, this.status, this.caption, method);
  }

  apply({ revision, snapshot }: QuotaUpdate): void {
    if (revision <= this.revision) return;
    this.revision = revision;
    const { input, cacheWrite, cacheRead, output } = snapshot.usage;
    this.tokens.textContent = shortTokens(snapshot.countedTenths / 10) + " tokens en esta ventana";
    this.caption.textContent = snapshot.status === "scanning"
      ? "«Te esperan» y la escena funcionan mientras se calcula."
      : `Entrada ${digits.format(input)} · caché escrita ${digits.format(cacheWrite)} · caché leída ${digits.format(cacheRead)} · salida ${digits.format(output)}`;
    const next = statusText(snapshot);
    if (this.status.textContent !== next) this.status.textContent = next;
  }
}

export const usagePanel = new UsagePanel();
