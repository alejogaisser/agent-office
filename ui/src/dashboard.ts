// v4 (S21): the dashboard. It owns the two surfaces under the top navigation: `#dash` (Centro de
// control: the cards, the scene and the decisions) and `#view` (Sesiones, Agentes, Trazabilidad,
// Consumo and Opciones). Each card region redraws only when its model's JSON signature changes, and
// focus is restored by `data-fid`. One 60 s timer keeps «Transcurrido» current while the dash is shown.
import { renderAgents } from "./cards/agents";
import { renderProgress } from "./cards/progress";
import { renderResources } from "./cards/resources";
import { renderStepper } from "./cards/stepper";
import { renderSummary } from "./cards/summary";
import { renderTrace } from "./cards/trace";
import { renderWorkflow } from "./cards/workflow";
import type { FlowPanel } from "./flow-panel";
import type { OptionsTab } from "./options";
import { isHidden } from "./scene/renderer";
import { sessionNames } from "./session-name";
import type { Store } from "./store";
import type { TimelineTab } from "./timeline";
import type { ViewKey } from "./topbar";
import type { Catalog, SessionView } from "./types";
import { card, el } from "./ui-kit";
import { usagePanel } from "./usage-panel";
import {
  agentRows,
  flowModel,
  progressModel,
  ringsModel,
  summaryModel,
  traceModel,
  workflowModel,
  type FlowModel,
  type ProgressModel,
  type SummaryModel,
} from "./view-models";

export type { ViewKey } from "./topbar";

export interface DashboardParts {
  store: Store;
  timeline: TimelineTab;
  flow: FlowPanel;
  options: OptionsTab;
  catalog: () => Catalog | null;
  /** The persistent `#sidebar` element: the Sesiones view moves it in and out. */
  sidebar: HTMLElement;
}

export interface DashboardHandlers {
  /** The switcher of «Workflow activo». */
  onSession: (id: string) => void;
  /** «Ver todo» in the trace: the Trazabilidad view. */
  onTraceAll: () => void;
  /** «Ver consumo»: the Consumo view. */
  onConsumo: () => void;
}

const NO_SESSIONS = "No hay sesiones abiertas";
const MINUTE_MS = 60_000;
const TRACE_MAX = 6;

function focusId(host: HTMLElement): string | null {
  const active = document.activeElement as HTMLElement | null;
  return active && host.contains(active) ? (active.closest("[data-fid]")?.getAttribute("data-fid") ?? null) : null;
}

function restoreFocus(host: HTMLElement, fid: string | null): void {
  if (fid) host.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`)?.focus();
}

export class Dashboard {
  private view: ViewKey = "control";
  private dash: HTMLElement;
  private viewEl: HTMLElement;
  private regions = new Map<string, string>();
  private viewSig = "";
  private timer: number | null = null;

  constructor(
    private parts: DashboardParts,
    private h: DashboardHandlers,
  ) {
    this.dash = document.getElementById("dash")!;
    this.viewEl = document.getElementById("view")!;
    this.apply();
  }

  current(): ViewKey {
    return this.view;
  }

  /** Only Centro de control shows the 3D scene: with any other view the ambient clock is off. */
  sceneVisible(): boolean {
    return this.view === "control";
  }

  setView(v: ViewKey): void {
    if (v === this.view) return;
    this.view = v;
    this.viewSig = "";
    this.apply();
    this.render();
  }

  private apply(): void {
    const control = this.view === "control";
    this.dash.hidden = !control;
    this.viewEl.hidden = control;
    this.viewEl.dataset.view = this.view;
    // The «Transcurrido» clock only runs while the dash is on screen.
    if (control && this.timer === null) {
      this.timer = window.setInterval(() => {
        if (!isHidden()) this.render();
      }, MINUTE_MS);
    } else if (!control && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  render(): void {
    if (this.view === "control") this.renderDash();
    else this.renderView();
  }

  // ---- Centro de control -------------------------------------------------------------------

  private region(id: string, model: unknown, draw: (host: HTMLElement) => void): void {
    const sig = JSON.stringify(model);
    if (this.regions.get(id) === sig) return;
    this.regions.set(id, sig);
    const host = document.getElementById(id);
    if (!host) return;
    const fid = focusId(host);
    draw(host);
    restoreFocus(host, fid);
  }

  private renderDash(): void {
    const { store, timeline } = this.parts;
    const s = store.selected();
    const now = Date.now();
    const rings = ringsModel(usagePanel.latest(), s?.id ?? null);
    this.region("resources", rings, (host) => renderResources(host, rings, { onConsumo: () => this.h.onConsumo() }));

    if (!s) {
      this.renderEmpty();
      return;
    }
    const teams = this.parts.catalog()?.teams ?? [];
    const flow = flowModel(s.tasks);
    const progress = progressModel(s.tasks, now);
    const summary = summaryModel(s.tasks, s.startedAt, now);
    const agents = agentRows(s);
    const trace = traceModel(timeline.latest(s.id, TRACE_MAX + 1), TRACE_MAX, s.status === "working");
    const workflow = workflowModel(s, store.listed(), teams, now);

    this.region("wf-active", workflow, (host) => drawWorkflowKeepingSwitch(host, (h) => renderWorkflow(h, workflow, { onSession: (id) => this.h.onSession(id) })));
    this.region("wf-agents", agents, (host) => renderAgents(host, agents));
    this.region("wf-flow", flow, (host) => renderStepper(host, flow));
    this.region("trace", trace, (host) => renderTrace(host, trace, { onAll: () => this.h.onTraceAll() }));
    this.region("progress", progress, (host) => renderProgress(host, progress));
    this.region("summary", summary, (host) => renderSummary(host, summary));
  }

  /** No session at all: every card keeps its title and says so. */
  private renderEmpty(): void {
    const flow: FlowModel = { title: "Flujo del workflow", steps: [], empty: NO_SESSIONS, aria: NO_SESSIONS };
    const progress: ProgressModel = { percentText: null, countText: null, filled: 0, meta: null, metaTitle: null, aria: NO_SESSIONS, empty: NO_SESSIONS };
    const summary: SummaryModel = { lines: [], elapsed: "-", empty: NO_SESSIONS };
    this.region("wf-active", "none", (host) => {
      const body = card(host, { title: "Workflow activo", icon: "activity" });
      body.append(el("p", "card__empty", NO_SESSIONS), el("p", "note", "Abrí Claude Code en un proyecto y aparece acá."));
    });
    this.region("wf-agents", "none", (host) => {
      const body = card(host, { title: "Agentes y consumo", icon: "bot" });
      body.append(el("p", "card__empty", NO_SESSIONS));
    });
    this.region("wf-flow", "none", (host) => renderStepper(host, flow));
    this.region("progress", "none", (host) => renderProgress(host, progress));
    this.region("summary", "none", (host) => renderSummary(host, summary));
    const trace = traceModel(null, TRACE_MAX, false);
    this.region("trace", "none", (host) => renderTrace(host, trace, { onAll: () => this.h.onTraceAll() }));
  }

  // ---- The other views ---------------------------------------------------------------------

  private renderView(): void {
    const { store, timeline, flow, options, sidebar } = this.parts;
    const v = this.viewEl;
    const s: SessionView | null = store.selected();
    let sig: string;
    let draw: () => void;
    switch (this.view) {
      case "sesiones":
        sig = "sesiones";
        draw = () => v.replaceChildren(sidebar);
        break;
      case "consumo":
        sig = "consumo";
        draw = () => {
          v.replaceChildren(usagePanel.element);
          usagePanel.mountRankings(v);
        };
        break;
      case "agentes": {
        // flow.render asks for the data on every call and returns its persistent section.
        const node = s ? flow.render(s.id, s.timelineRev ?? 0) : null;
        sig = s ? `agentes|${s.id}|${flow.signature()}` : "agentes|none";
        draw = () => {
          if (!s || !node) return v.replaceChildren(el("p", "pempty", "Elegí una sesión en la vista Sesiones."));
          v.replaceChildren(this.heading(s), node);
        };
        break;
      }
      case "trazabilidad":
        sig = `trazabilidad|${timeline.signature()}`;
        draw = () => {
          const page = el("div");
          timeline.render(page);
          v.replaceChildren(page);
        };
        break;
      default:
        sig = `opciones|${options.signature()}`;
        draw = () => {
          const page = el("div");
          options.render(page);
          v.replaceChildren(page);
        };
    }
    if (sig === this.viewSig) return;
    this.viewSig = sig;
    const fid = focusId(v);
    const scrollTop = v.scrollTop;
    draw();
    v.scrollTop = scrollTop;
    restoreFocus(v, fid);
  }

  private heading(s: SessionView): HTMLElement {
    const name = sessionNames(this.parts.store.sessions.values()).get(s.id)!;
    const header = el("header", "session-heading");
    header.append(el("h2", "tlhead", name.title));
    if (name.detail) header.append(el("p", "card__meta", name.detail));
    return header;
  }
}

/**
 * Redraws «Workflow activo» without detaching its session switcher: a detached <select> closes its open
 * menu, so a delta or the 60 s tick would close it. The card is drawn off-DOM and everything but the
 * switcher is swapped in; the live switcher only gets its options rebuilt when the session list changed.
 */
function drawWorkflowKeepingSwitch(host: HTMLElement, draw: (h: HTMLElement) => void): void {
  const SEL = 'select[data-fid="wf-switch"]';
  const old = host.querySelector<HTMLSelectElement>(SEL);
  const oldBody = old?.parentElement;
  const oldHead = host.querySelector(":scope > .card__head");
  if (!old || !oldBody || !oldHead) return draw(host);
  const scratch = document.createElement("section");
  scratch.id = host.id;
  draw(scratch);
  const fresh = scratch.querySelector<HTMLSelectElement>(SEL);
  const newHead = scratch.querySelector(":scope > .card__head");
  const newBody = fresh?.parentElement;
  if (!fresh || !newHead || !newBody) return draw(host);
  oldHead.replaceWith(newHead);
  for (const child of [...oldBody.childNodes]) if (child !== old) child.remove();
  fresh.remove();
  old.before(...newBody.childNodes);
  const sig = (sel: HTMLSelectElement): string => [...sel.options].map((o) => o.value + "\u0000" + o.text).join("\u0001");
  const value = fresh.value;
  const disabled = fresh.disabled;
  if (sig(old) !== sig(fresh)) old.replaceChildren(...fresh.options);
  if (old.value !== value) old.value = value;
  old.disabled = disabled;
}
