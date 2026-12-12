import type { Store } from "./store";
import type { FocusResult } from "./ipc";
import type { ControlPermHold, SessionView, WaitDetail } from "./types";
import { ALERT_REASONS, RO_PERM_TEXT, RO_TEXT, withHeldPerms, type ControlUi } from "./control"; // S13, S14
import { permSummary } from "./perm-card"; // S21: a one-line command shows the compact card
import { REASON_ICON, REASON_LABEL, timeEl } from "./waits";
import { bindFullSessionName, sessionName, sessionNames, type SessionName } from "./session-name"; // codex: shared presentation.
import { card, el } from "./ui-kit"; // v3: the shared DOM helper; S21: the shared card shell.

export interface PanelHandlers {
  onSelect: (id: string) => void;
  onGoClaude: (id: string) => void;
  /** «Ver qué pasó»: the Trazabilidad view of that session. */
  onTimeline: (id: string) => void;
  /** «Ir a Opciones». */
  onOptions?: () => void;
  /** The dashboard shows the Centro de control view (the cards live there). */
  onShowControl?: () => void;
}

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

/**
 * «Decisiones pendientes» (S21): the cards of what waits for the user, drawn into `#decisions`.
 * It keeps every S13/S14 rule (cards(), pinned, announce, banner, note, control flows); only the
 * shell changed: no tabs, header, collapse pill or footer.
 */
export class Panel {
  private body: HTMLElement;
  private live: HTMLElement;
  private signature = "";
  private announced = new Map<string, string>();
  private firstRender = true;
  private finishedLimit = 240;
  private banner: Banner | null = null;
  /** S14 (revision): sessions whose card was interactive; their card stays open next to the others. */
  private pinned = new Set<string>();
  /** S21: sessions whose compact permission card shows its full detail («Ver detalle»). */
  private detail = new Set<string>();
  private noteText: string | null = null;
  private noteTimer: number | null = null;
  /** How many cards the last render drew (the badge). */
  count = 0;

  constructor(
    private root: HTMLElement,
    private store: Store,
    private h: PanelHandlers,
    private control: ControlUi,
  ) {
    control.goClaude = (id) => this.h.onGoClaude(id);
    // S14: the label of the subagent that asks for a permission
    control.agentLabel = (sid, aid) => this.store.agent(sid, aid)?.role.label ?? null;
    root.lang = "es-AR";
    root.tabIndex = -1;
    this.body = el("div", "dec");
    this.live = el("div", "sr-only");
    this.live.setAttribute("aria-live", "polite");
    root.replaceChildren(this.body, this.live);
    this.render();
  }

  /** Draws again even if nothing the panel tracks changed (control or presentation data arrived). */
  invalidate(): void {
    this.signature = "";
    this.render();
  }

  setFinishedLimit(min: number): void {
    this.finishedLimit = min;
    this.signature = "";
    this.render();
  }

  /** S13: a confirmation above the cards for 10 s (`role=status`). */
  note(text: string): void {
    this.noteText = text;
    if (this.noteTimer !== null) clearTimeout(this.noteTimer);
    this.noteTimer = window.setTimeout(() => {
      this.noteTimer = null;
      this.noteText = null;
      this.invalidate();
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

  /** The bell: puts focus on the first card head (or on the card itself when nobody waits). */
  focusFirst(): void {
    this.root.scrollIntoView({ block: "nearest" });
    const first = this.body.querySelector<HTMLElement>(".whead");
    (first ?? this.root).focus();
  }

  /** Asks for the control view, then puts focus on the card of `id`. */
  focusWait(id: string): void {
    this.h.onShowControl?.();
    const card = this.body.querySelector<HTMLElement>(`.whead[data-id="${CSS.escape(id)}"]`);
    if (card) {
      card.scrollIntoView({ block: "nearest" });
      card.focus();
    }
  }

  render(): void {
    const waiting = this.cards();
    const n = waiting.length;
    this.count = n;
    this.announce(waiting);
    if (this.banner && !waiting.some((s) => s.id === this.banner!.id)) this.banner = null;
    for (const s of waiting) {
      if ((s.wait!.reason === "question" || s.wait!.reason === "permission") && this.control.isInteractive(s)) {
        this.pinned.add(s.id);
      }
    }
    for (const id of [...this.pinned]) if (!waiting.some((s) => s.id === id)) this.pinned.delete(id);
    for (const id of [...this.detail]) if (!waiting.some((s) => s.id === id)) this.detail.delete(id);
    const expanded = this.expandedIds(waiting);
    const open = waiting.filter((s) => expanded.has(s.id));
    const detail = JSON.stringify(open.map((s) => s.waitDetail ?? null));
    const listed = this.hiddenCount(waiting);
    const sig = [
      this.store.selectedId ?? "",
      `${open.map((s) => s.id).join(",")}|${detail}|${this.banner ? this.banner.id + this.banner.result : ""}|${this.finishedLimit}`,
      // S13: the control's state and the confirmation note
      `${this.control.signature()}|${this.noteText ?? ""}|${[...this.detail].join(",")}|${listed}`,
      ...waiting.map((s) => `${s.id}|${s.wait!.reason}|${s.wait!.since}|${s.displayName}|${s.project}|${s.startedAt}`), // codex: presentation changes invalidate the panel.
    ].join("\n");
    if (sig === this.signature) return;
    this.signature = sig;
    const active = document.activeElement as HTMLElement | null;
    const focusId =
      active && this.body.contains(active) ? (active.closest("[data-fid]")?.getAttribute("data-fid") ?? null) : null;
    const scrollTop = this.body.scrollTop;
    this.renderCards(waiting, listed);
    this.body.scrollTop = scrollTop;
    this.control.restoreScroll(this.body); // S14: keep the scroll of a permission's blocks
    if (focusId) this.body.querySelector<HTMLElement>(`[data-fid="${CSS.escape(focusId)}"]`)?.focus();
  }

  /** Cards whose session is not in the list the Sesiones view shows (old sessions hidden). */
  private hiddenCount(waiting: SessionView[]): number {
    const listed = new Set(this.store.listed().map((s) => s.id));
    return waiting.filter((s) => !listed.has(s.id)).length;
  }

  private renderCards(waiting: SessionView[], hidden: number): void {
    const count = el("span", "dec__count");
    const badge = el("span", "badge", String(waiting.length));
    count.append(badge);
    if (hidden > 0) {
      count.append(" ", el("span", "note", `· ${hidden} en viejas`));
      count.title = `${hidden} son de sesiones viejas ocultas`;
    }
    // The shared card shell (title, gavel icon, badge as meta); the live region stays outside the body.
    this.body = card(this.root, { title: "Decisiones pendientes", icon: "gavel", meta: count });
    this.body.classList.add("dec");
    this.root.append(this.live);
    if (this.noteText) {
      const note = el("div", "wnote", this.noteText);
      note.setAttribute("role", "status");
      this.body.append(note);
    }
    if (this.banner) this.body.append(this.bannerEl(this.banner));
    if (waiting.length === 0) {
      this.body.append(
        el("p", "pempty", "Nadie te espera"),
        el("p", "phelp", "Cuando una sesión necesite algo tuyo, aparece acá y como marcador en el 3D."),
      );
      return;
    }
    const ul = el("ul", "wlist dlist");
    const expanded = this.expandedIds(waiting);
    const names = sessionNames(waiting); // codex: disambiguate the project fallback.
    for (const s of waiting) ul.append(this.card(s, expanded.has(s.id), names.get(s.id)!));
    this.body.append(ul);
  }

  /** Who asks: «Main» or the subagent of the held permission; null when the core does not say. */
  private who(s: SessionView): string | null {
    if (s.wait?.reason === "question") return "Main";
    const h: ControlPermHold | undefined = this.control.status?.permHolds.find((x) => x.sessionId === s.id);
    if (!h) return null;
    if (h.agentId) return this.store.agent(s.id, h.agentId)?.role.label ?? h.agentType ?? "Subagente";
    return h.agentType ?? "Main";
  }

  /** The meta line of a card: «<tool> · <rol>», «Pregunta · <rol>» or «Terminó su turno». */
  private metaText(s: SessionView): string {
    const w = s.wait!;
    if (w.reason === "finished") return "Terminó su turno";
    const who = this.who(s);
    if (w.reason === "question") return who ? `Pregunta · ${who}` : "Pregunta";
    // The held permission names the tool actually asked for; waitDetail can say «Agent» while a subagent asks.
    const hold = this.control.status?.permHolds.find((x) => x.sessionId === s.id);
    const tool = hold?.toolName ?? (s.waitDetail?.kind === "tool" ? s.waitDetail.tool : "Permiso");
    return who ? `${tool} · ${who}` : tool;
  }

  /** An interactive permission whose command is one complete line shows the compact card. */
  private compactPerm(s: SessionView): boolean {
    if (s.wait?.reason !== "permission" || this.detail.has(s.id)) return false;
    const m = this.control.permModeFor(s);
    return m.kind === "interactive" && permSummary(m.hold).complete;
  }

  private card(s: SessionView, expanded: boolean, name: SessionName): HTMLElement {
    const w = s.wait!;
    const alert = w.reason !== "finished"; // v3: question and permission are the accent cards, «Terminó» stays grey.
    const compact = w.reason === "finished" || this.compactPerm(s);
    const li = el(
      "li",
      "dcard wcard card" + (alert ? " dcard--alert wcard--alert" : "") + (compact ? " dcard--compact" : "") + (s.id === this.store.selectedId ? " sel dcard--sel" : ""),
    );
    const b = el("button", "whead dcard__head");
    b.type = "button";
    b.dataset.id = s.id;
    b.dataset.fid = `head:${s.id}`;
    b.setAttribute("aria-expanded", String(expanded));
    const icon = el("span", "wicon dcard__icon", REASON_ICON[w.reason]);
    icon.setAttribute("aria-hidden", "true");
    icon.dataset.reason = w.reason;
    const text = el("span", "wtext dcard__text");
    const title = el("span", "wtitle dcard__title", name.title); // codex: full name remains keyboard-accessible.
    text.append(title);
    if (name.detail) text.append(el("span", "wproj card__meta", name.detail));
    // The reason is text (never color or glyph alone): a hidden label, then the meta line.
    const meta = el("span", "dcard__meta card__meta");
    meta.append(el("span", "sr-only", `${REASON_LABEL[w.reason]}: `), this.metaText(s));
    text.append(meta);
    const timer = timeEl(w.since);
    timer.className = "wtimer dcard__timer";
    b.append(icon, text, timer);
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
    const body = el("div", "wbody dcard__body");
    const goClaude = this.button("Ir a Claude", `claude:${s.id}`, () => this.h.onGoClaude(s.id), true);
    if (w.reason === "finished") {
      body.append(
        el(
          "p",
          "whint",
          `Main terminó su turno y no hay subagentes trabajando. Sale de esta lista cuando le escribas o ${limitPhrase(this.finishedLimit)} (se cambia en config.json); después queda «inactiva».`,
        ),
      );
      const row = el("div", "wrow");
      row.append(this.button("Ver qué pasó", `timeline:${s.id}`, () => this.h.onTimeline(s.id)));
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
    const compact = this.compactPerm(s);
    if (this.control.permissionBody(body, s, compact)) {
      const m = this.control.permModeFor(s);
      if (m.kind === "interactive" && permSummary(m.hold).complete) {
        const open = this.detail.has(s.id);
        const row = el("div", "wrow wdetail");
        row.append(
          this.button(open ? "Ocultar detalle" : "Ver detalle", `detail:${s.id}`, () => {
            if (open) this.detail.delete(s.id);
            else this.detail.add(s.id);
            this.signature = "";
            this.render();
          }),
        );
        body.append(row);
      }
      return body;
    }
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
        this.button("Ir a Opciones", `opts:${s.id}`, () => this.h.onOptions?.()),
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
