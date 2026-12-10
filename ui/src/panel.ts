import { usagePanel } from "./usage-panel"; // codex: mount in Ahora.
import type { Store } from "./store";
import type { FocusResult } from "./ipc";
import type { SessionView, WaitDetail } from "./types";
import { REASON_ICON, REASON_LABEL, timeEl } from "./waits";
import { bindFullSessionName, sessionName, sessionNames, type SessionName } from "./session-name"; // codex: shared presentation.

export type TabKey = "ahora" | "consumo" | "sesion" | "opciones";

export interface PanelHandlers {
  onSelect: (id: string) => void;
  onGoClaude: (id: string) => void;
  onTimeline: (id: string) => void;
  /** The user switched to another tab by clicking its button (not by code). */
  onTab?: (key: TabKey) => void;
}

const TAB_ORDER: TabKey[] = ["ahora", "consumo", "sesion", "opciones"];

const CMD_HINT_CHARS = 120;

interface Banner {
  id: string;
  result: Exclude<FocusResult, "focused">;
}

/** "a 1 min", "a los N min", "a la 1 h" or "a las N h" (hours when N is a multiple of 60). */
function limitPhrase(min: number): string {
  if (min === 1) return "a 1 min";
  if (min === 60) return "a la 1 h";
  if (min % 60 === 0) return `a las ${min / 60} h`;
  return `a los ${min} min`;
}

export interface PanelTab {
  key: TabKey;
  label: string;
  render: (body: HTMLElement) => void;
  /** Extra state of the tab: when it changes, the panel renders again. */
  signature?: () => string;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Right-hand panel: registrable tabs, a collapse button, a read-only footer and a pill when collapsed. */
export class Panel {
  collapsed = false;
  private tab: TabKey = "ahora";
  private tabs: PanelTab[];
  private body: HTMLElement;
  private tablist: HTMLElement;
  private live: HTMLElement;
  private hideBtn: HTMLButtonElement;
  private signature = "";
  private announced = new Map<string, string>();
  private firstRender = true;
  private finishedLimit = 240;
  private banner: Banner | null = null;

  constructor(
    private root: HTMLElement,
    private pill: HTMLButtonElement,
    private store: Store,
    private h: PanelHandlers,
  ) {
    // S4 to S8 register their tabs with registerTab.
    this.tabs = [{ key: "ahora", label: "Ahora", render: (b) => this.renderAhora(b) }];
    root.lang = "es-AR";
    const head = el("header", "phead");
    head.append(el("h1", undefined, "Actividad")); // codex: Control de misión heading.
    this.hideBtn = el("button", "phide btn", "Ocultar ›"); // codex: unified controls.
    this.hideBtn.type = "button";
    this.hideBtn.title = "Ocultar el panel y devolverle espacio al 3D";
    this.hideBtn.addEventListener("click", () => this.setCollapsed(true));
    head.append(this.hideBtn);
    this.tablist = el("div", "ptabs");
    this.tablist.setAttribute("role", "tablist");
    this.tablist.setAttribute("aria-label", "Secciones del panel");
    this.body = el("div", "pbody");
    this.body.setAttribute("role", "tabpanel");
    this.live = el("div", "sr-only");
    this.live.setAttribute("aria-live", "polite");
    const foot = el("footer", "pfoot", "Solo lectura. Sin red, sin tokens, sin escribir en ~/.claude.");
    root.replaceChildren(head, this.tablist, this.body, this.live, foot);
    pill.addEventListener("click", () => this.setCollapsed(false));
    this.render();
  }

  openTab(key: TabKey): void {
    if (!this.tabs.some((t) => t.key === key)) return;
    this.tab = key;
    this.signature = "";
    this.render();
  }

  /** Adds (or replaces) a tab, keeping the order Ahora, Consumo, Sesión, Opciones. */
  registerTab(t: PanelTab): void {
    this.tabs = this.tabs.filter((x) => x.key !== t.key);
    this.tabs.push(t);
    this.tabs.sort((a, b) => TAB_ORDER.indexOf(a.key) - TAB_ORDER.indexOf(b.key));
    this.signature = "";
    this.render();
  }

  /** Draws again even if nothing the panel tracks changed (a tab's data arrived). */
  invalidate(key?: TabKey): void {
    if (key !== undefined && key !== this.tab) return;
    this.signature = "";
    this.render();
  }

  get activeTab(): TabKey {
    return this.tab;
  }

  hasTab(key: TabKey): boolean {
    return this.tabs.some((t) => t.key === key);
  }

  setFinishedLimit(min: number): void {
    this.finishedLimit = min;
    this.signature = "";
    this.render();
  }

  /** Shows the «Abrí Claude» notice when the window could not be brought forward. */
  showBanner(id: string, result: FocusResult): void {
    if (result === "focused") return;
    this.banner = { id, result };
    this.signature = "";
    this.render();
    this.body.querySelector<HTMLElement>('[data-fid="banner-ok"]')?.focus();
  }

  /** The card that shows its body: the selected session if it waits, else the first question or permission. */
  private expandedId(waiting: SessionView[]): string | null {
    const sel = waiting.find((s) => s.id === this.store.selectedId);
    if (sel) return sel.id;
    return waiting.find((s) => s.wait!.reason !== "finished")?.id ?? null;
  }

  setCollapsed(c: boolean): void {
    this.collapsed = c;
    this.root.hidden = c;
    this.pill.hidden = !c;
    if (c) this.pill.focus();
    else this.hideBtn.focus();
  }

  /** Opens the panel on Ahora and puts focus on the card of `id`. */
  focusWait(id: string): void {
    if (this.collapsed) this.setCollapsed(false);
    this.openTab("ahora");
    const card = this.body.querySelector<HTMLElement>(`.whead[data-id="${CSS.escape(id)}"]`);
    if (card) {
      card.scrollIntoView({ block: "nearest" });
      card.focus();
    }
  }

  render(): void {
    const waiting = this.store.waiting();
    const n = waiting.length;
    this.pill.textContent = n === 0 ? "Panel · nadie te espera" : n === 1 ? "Panel · 1 te espera" : `Panel · ${n} te esperan`;
    // codex: include the quota in the existing visual and accessible summary.
    const quotaSummary = usagePanel.pillSummary();
    if (quotaSummary) this.pill.textContent += " · " + quotaSummary;
    this.pill.setAttribute("aria-label", quotaSummary ? "Abrir el panel. " + this.pill.textContent : "Abrir el panel");
    this.pill.hidden = !this.collapsed;
    this.root.hidden = this.collapsed;
    this.announce(waiting);
    if (this.banner && !waiting.some((s) => s.id === this.banner!.id)) this.banner = null;
    const expanded = this.expandedId(waiting);
    const detail = JSON.stringify(waiting.find((s) => s.id === expanded)?.waitDetail ?? null);
    const sig = [
      this.tab,
      this.store.selectedId ?? "",
      `${expanded}|${detail}|${this.banner ? this.banner.id + this.banner.result : ""}|${this.finishedLimit}`,
      ...waiting.map((s) => `${s.id}|${s.wait!.reason}|${s.wait!.since}|${s.displayName}|${s.project}|${s.startedAt}`), // codex: presentation changes invalidate the panel.
      this.tabs.find((t) => t.key === this.tab)?.signature?.() ?? "",
    ].join("\n");
    if (sig === this.signature) return;
    this.signature = sig;
    const active = document.activeElement as HTMLElement | null;
    const focusId =
      active && this.body.contains(active) ? (active.closest("[data-fid]")?.getAttribute("data-fid") ?? null) : null;
    this.renderTabs(n);
    this.body.replaceChildren();
    this.tabs.find((t) => t.key === this.tab)?.render(this.body);
    if (this.tab === "ahora") this.body.append(usagePanel.element); // codex: consumption section.
    if (focusId) this.body.querySelector<HTMLElement>(`[data-fid="${CSS.escape(focusId)}"]`)?.focus();
  }

  private renderTabs(n: number): void {
    this.tablist.replaceChildren();
    for (const t of this.tabs) {
      const b = el("button", "ptab", t.label);
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(t.key === this.tab));
      if (t.key === "ahora" && n > 0) b.append(el("span", "pcount", String(n)));
      b.addEventListener("click", () => {
        const changed = t.key !== this.tab;
        this.openTab(t.key);
        if (changed) this.h.onTab?.(t.key);
      });
      this.tablist.append(b);
    }
  }

  private renderAhora(body: HTMLElement): void {
    const waiting = this.store.waiting();
    const head = el("h2", "psec", "Te esperan");
    head.append(el("span", "pcount", String(waiting.length)));
    body.append(head);
    if (this.banner) body.append(this.bannerEl(this.banner));
    if (waiting.length === 0) {
      body.append(
        el("p", "pempty", "Nadie te espera"),
        el("p", "phelp", "Cuando una sesión necesite algo tuyo, aparece acá y como marcador en el 3D."),
      );
      return;
    }
    const ul = el("ul", "wlist");
    const expanded = this.expandedId(waiting);
    const names = sessionNames(waiting); // codex: disambiguate the project fallback.
    for (const s of waiting) ul.append(this.card(s, s.id === expanded, names.get(s.id)!));
    body.append(ul);
  }

  private card(s: SessionView, expanded: boolean, name: SessionName): HTMLElement {
    const w = s.wait!;
    const li = el("li", "wcard card" + (s.id === this.store.selectedId ? " sel" : "")); // codex: shared card surface.
    const b = el("button", "whead");
    b.type = "button";
    b.dataset.id = s.id;
    b.dataset.fid = `head:${s.id}`;
    b.setAttribute("aria-expanded", String(expanded));
    const badge = el("span", `wbadge chip ${w.reason}`); // codex: chip retains the textual reason.
    badge.dataset.tone = w.reason === "finished" ? "done" : "waiting";
    const icon = el("span", "wicon", REASON_ICON[w.reason]);
    icon.setAttribute("aria-hidden", "true");
    badge.append(icon, document.createTextNode(REASON_LABEL[w.reason]));
    const text = el("span", "wtext");
    const title = el("span", "wtitle", name.title); // codex: full name remains keyboard-accessible.
    text.append(title);
    if (name.detail) text.append(el("span", "wproj card__meta", name.detail));
    b.append(badge, text, timeEl(w.since));
    bindFullSessionName(b, title, name);
    b.addEventListener("click", () => this.h.onSelect(s.id));
    li.append(b);
    if (expanded) li.append(this.cardBody(s));
    return li;
  }

  private button(label: string, fid: string, onClick: () => void, primary = false): HTMLButtonElement {
    const b = el("button", "wbtn btn" + (primary ? " primary btn--primary" : ""), label); // codex: unified controls.
    b.type = "button";
    b.dataset.fid = fid;
    b.addEventListener("click", onClick);
    return b;
  }

  /** Read-only body of an expanded card (S2: no controls to answer or decide). */
  private cardBody(s: SessionView): HTMLElement {
    const w = s.wait!;
    const body = el("div", "wbody");
    const goClaude = this.button("Ir a Claude", `claude:${s.id}`, () => this.h.onGoClaude(s.id), true);
    if (w.reason === "finished") {
      body.append(
        el("p", "whint", "Main terminó su turno y no hay subagentes trabajando. Cuando le escribas, la sesión sale de esta lista."),
        el(
          "p",
          "whint",
          `Sale de esta lista cuando le escribas o ${limitPhrase(this.finishedLimit)} (se cambia en config.json); después queda «inactiva».`,
        ),
      );
      const row = el("div", "wrow");
      if (this.hasTab("sesion")) row.append(this.button("Ver qué pasó", `timeline:${s.id}`, () => this.h.onTimeline(s.id)));
      row.append(goClaude);
      body.append(row);
      return body;
    }
    if (w.reason === "question") this.questionBody(body, s.waitDetail);
    else this.permissionBody(body, s);
    const row = el("div", "wrow");
    row.append(el("span", "wtag", "Solo lectura"), goClaude);
    body.append(
      row,
      el(
        "p",
        "wreason",
        `Solo lectura: Agent Office no está habilitado para ${w.reason === "permission" ? "decidir" : "contestar"}.`,
      ),
    );
    return body;
  }

  private questionBody(body: HTMLElement, d: WaitDetail | null): void {
    if (!d || d.kind !== "questions" || d.questions.length === 0) {
      body.append(el("p", "whint", "No pude leer esta pregunta desde acá: mirala en Claude."));
      return;
    }
    for (const q of d.questions) {
      const p = el("p", "wq");
      if (q.header) p.append(el("span", "whdr", `${q.header} · `));
      p.append(document.createTextNode(q.question));
      if (q.multiSelect) p.append(" ", el("span", "wmulti", "selección múltiple"));
      body.append(p);
      const ol = el("ol", "wopts");
      for (const o of q.options) {
        const li = el("li", undefined, o.label);
        if (o.description) li.append(" — " + o.description);
        ol.append(li);
      }
      body.append(ol);
    }
  }

  private permissionBody(body: HTMLElement, s: SessionView): void {
    const d = s.waitDetail;
    if (!d || d.kind !== "tool") {
      body.append(el("p", "whint", "Pide permiso para usar una herramienta. El detalle lo ves en Claude."));
      return;
    }
    const intro = el("p", "whint", "Pide permiso para usar ");
    intro.append(el("strong", undefined, d.tool), ":");
    const text = d.command ?? d.target ?? "";
    const pre = el("pre", "wcmd", text);
    pre.tabIndex = 0;
    pre.setAttribute("aria-label", "Comando completo");
    pre.dataset.fid = `cmd:${s.id}`;
    body.append(intro, pre);
    if (d.truncated) {
      const what = d.tool === "Bash" || d.tool === "PowerShell" ? "el comando" : "el detalle";
      body.append(el("p", "whint", `Recorté ${what} a ${text.length} caracteres: el resto lo ves en Claude.`));
    } else if (text.length > CMD_HINT_CHARS) {
      body.append(
        el("p", "whint", `Ves el comando completo (${text.length} caracteres). Recorrelo hasta el final antes de decidir.`),
      );
    }
  }

  private bannerEl(b: Banner): HTMLElement {
    const session = this.store.sessions.get(b.id); // codex: distinguish session labels from prompts.
    const title = session ? sessionName(session).title : "la sesión";
    const box = el("div", "pbanner");
    box.setAttribute("role", "status");
    const note =
      b.result === "refused"
        ? "Windows no me dejó traer la ventana al frente. No es un error: buscala en la barra de tareas."
        : "No encontré la ventana de la app de Claude. No es un error: abrila desde el menú Inicio.";
    box.append(el("strong", undefined, `Abrí Claude: ${title} te espera.`), el("p", "whint", note));
    box.append(
      this.button("Entendido", "banner-ok", () => {
        this.banner = null;
        this.signature = "";
        this.render();
      }),
    );
    return box;
  }

  /** Screen-reader messages for additions and removals only, never for the running clock. */
  private announce(waiting: SessionView[]): void {
    const now = new Map(waiting.map((s) => [s.id, sessionName(s).title])); // codex: announce the same name as the card.
    if (this.firstRender) {
      this.firstRender = false;
      this.announced = now;
      return;
    }
    const msgs: string[] = [];
    for (const s of waiting) {
      if (!this.announced.has(s.id)) msgs.push(`${now.get(s.id)} te espera · ${REASON_LABEL[s.wait!.reason]}`);
    }
    for (const [id, v] of this.announced) {
      if (!now.has(id)) msgs.push(`${v} ya no te espera`);
    }
    this.announced = now;
    if (msgs.length) this.live.textContent = msgs.join(". ");
  }
}
