import { usagePanel } from "./usage-panel"; // codex: mount in Ahora.
import type { Store } from "./store";
import type { FocusResult } from "./ipc";
import type { SessionView, WaitDetail } from "./types";
import { ALERT_REASONS, RO_PERM_TEXT, RO_TEXT, withHeldPerms, type ControlUi } from "./control"; // S13, S14
import { REASON_ICON, REASON_LABEL, timeEl } from "./waits";
import { bindFullSessionName, sessionName, sessionNames, type SessionName } from "./session-name"; // codex: shared presentation.
import { el, mod } from "./ui-kit"; // v3: modules and the shared DOM helper.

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
  /** S14 (revision): sessions whose card was interactive; their card stays open next to the others. */
  private pinned = new Set<string>();
  // S13: the footer, the confirmation note and whether an opt-in option is on.
  private foot: HTMLElement;
  private optIn = false;
  private noteText: string | null = null;
  private noteTimer: number | null = null;

  constructor(
    private root: HTMLElement,
    private pill: HTMLButtonElement,
    private store: Store,
    private h: PanelHandlers,
    private control: ControlUi,
  ) {
    control.goClaude = (id) => this.h.onGoClaude(id);
    // S14: the label of the subagent that asks for a permission
    control.agentLabel = (sid, aid) => this.store.agent(sid, aid)?.role.label ?? null;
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
    const foot = el("footer", "pfoot");
    this.foot = foot;
    this.drawFoot();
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

  /** S13: the footer says which mode the app is in, with a link to Opciones when an option is on. */
  setOptIn(on: boolean): void {
    if (on === this.optIn) return;
    this.optIn = on;
    this.drawFoot();
  }

  private drawFoot(): void {
    this.foot.classList.toggle("on", this.optIn);
    if (!this.optIn) {
      this.foot.replaceChildren("Solo lectura. Sin red, sin tokens, sin escribir en ~/.claude.");
      return;
    }
    const link = el("button", "plink", "Opciones");
    link.type = "button";
    link.addEventListener("click", () => {
      this.openTab("opciones");
      this.h.onTab?.("opciones");
    });
    this.foot.replaceChildren("Opciones activas: control. Escribe en settings.json (con backup y deshacer).", link);
  }

  /** S13: a confirmation above «Te esperan» for 10 s (`role=status`). */
  note(text: string): void {
    this.noteText = text;
    if (this.noteTimer !== null) clearTimeout(this.noteTimer);
    this.noteTimer = window.setTimeout(() => {
      this.noteTimer = null;
      this.noteText = null;
      this.invalidate("ahora");
    }, 10_000);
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

  /** S14 (revision): «Te esperan» plus the permission holds the core does not see as a wait. */
  cards(): SessionView[] {
    return withHeldPerms(this.store.waiting(), this.store.sessions.values(), this.control.status);
  }

  /** The base card plus every card that was interactive: an interactive card never closes another. */
  private expandedIds(cards: SessionView[]): Set<string> {
    const ids = new Set<string>();
    const base = this.expandedId(cards);
    if (base) ids.add(base);
    for (const s of cards) if (this.pinned.has(s.id)) ids.add(s.id);
    return ids;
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
    const waiting = this.cards();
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
    for (const s of waiting) {
      if ((s.wait!.reason === "question" || s.wait!.reason === "permission") && this.control.isInteractive(s)) {
        this.pinned.add(s.id);
      }
    }
    for (const id of [...this.pinned]) if (!waiting.some((s) => s.id === id)) this.pinned.delete(id);
    const expanded = this.expandedIds(waiting);
    const open = waiting.filter((s) => expanded.has(s.id));
    const detail = JSON.stringify(open.map((s) => s.waitDetail ?? null));
    const sig = [
      this.tab,
      this.store.selectedId ?? "",
      `${open.map((s) => s.id).join(",")}|${detail}|${this.banner ? this.banner.id + this.banner.result : ""}|${this.finishedLimit}`,
      // S13: the control's state and the confirmation note
      `${this.control.signature()}|${this.noteText ?? ""}`,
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
    this.control.restoreScroll(this.body); // S14: keep the scroll of a permission's blocks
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
    const waiting = this.cards();
    if (this.noteText) {
      const note = el("div", "wnote", this.noteText);
      note.setAttribute("role", "status");
      body.append(note);
    }
    // v3: the module meta is «<n> · <m:ss>» with the oldest wait as a live clock.
    const m = mod("Te esperan", { meta: String(waiting.length) });
    if (waiting.length > 0) {
      const oldest = Math.min(...waiting.map((s) => s.wait!.since));
      m.meta.replaceChildren(String(waiting.length), " · ", timeEl(oldest));
    }
    body.append(m.root);
    if (this.banner) m.body.append(this.bannerEl(this.banner));
    if (waiting.length === 0) {
      m.body.append(
        el("p", "pempty", "Nadie te espera"),
        el("p", "phelp", "Cuando una sesión necesite algo tuyo, aparece acá y como marcador en el 3D."),
      );
      return;
    }
    const ul = el("ul", "wlist");
    const expanded = this.expandedIds(waiting);
    const names = sessionNames(waiting); // codex: disambiguate the project fallback.
    for (const s of waiting) ul.append(this.card(s, expanded.has(s.id), names.get(s.id)!));
    m.body.append(ul);
  }

  private card(s: SessionView, expanded: boolean, name: SessionName): HTMLElement {
    const w = s.wait!;
    const alert = w.reason !== "finished"; // v3: question and permission are the accent cards, «Terminó» stays grey.
    const li = el("li", "wcard card" + (alert ? " wcard--alert" : "") + (s.id === this.store.selectedId ? " sel" : ""));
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
    const timer = timeEl(w.since);
    timer.className = "wtimer";
    b.append(badge, text, timer);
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
    if (w.reason === "question") {
      // S13: with the control on and the question held, the card is the interactive one
      if (this.control.questionBody(body, s)) return body;
      this.questionBody(body, s.waitDetail);
      const reason = this.control.reasonFor(s);
      if (reason === "pending") {
        body.append(this.reasonEl(reason, RO_TEXT[reason]));
        return body;
      }
      body.append(this.roRow(s, goClaude, reason), this.reasonEl(reason, RO_TEXT[reason]));
      return body;
    }
    // S14: with the control on and the permission held, the card is the interactive one
    if (this.control.permissionBody(body, s)) return body;
    this.permissionBody(body, s);
    const reason = this.control.permReasonFor(s);
    if (reason === "pending") {
      body.append(this.reasonEl(reason, RO_PERM_TEXT[reason]));
      return body;
    }
    body.append(this.roRow(s, goClaude, reason), this.reasonEl(reason, RO_PERM_TEXT[reason]));
    return body;
  }

  /** S13: «Solo lectura», «Ir a Claude» and, by reason, «Ir a Opciones» or «Reintentar canal». */
  private roRow(s: SessionView, goClaude: HTMLButtonElement, reason: string): HTMLElement {
    const row = el("div", "wrow");
    row.append(el("span", "wtag chip", "Solo lectura"), goClaude);
    if (reason === "off") {
      row.append(
        this.button("Ir a Opciones", `opts:${s.id}`, () => {
          this.openTab("opciones");
          this.h.onTab?.("opciones");
        }),
      );
    }
    if (reason === "down") row.append(this.button("Reintentar canal", `retry:${s.id}`, () => void this.control.retry()));
    return row;
  }

  /** The single sentence of the read-only reason, `role=alert` when it needs attention. */
  private reasonEl(reason: string, text: string): HTMLElement {
    const p = el("p", "wreason", text);
    p.dataset.reason = reason;
    if (ALERT_REASONS.has(reason as never)) p.setAttribute("role", "alert");
    return p;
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
