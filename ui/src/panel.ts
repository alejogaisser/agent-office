import type { Store } from "./store";
import type { FocusResult } from "./ipc";
import type { SessionView, WaitDetail } from "./types";
import { ALERT_REASONS, RO_PERM_TEXT, RO_TEXT, withHeldPerms, type ControlUi } from "./control"; // S13, S14
import { permSummary, visible } from "./perm-card"; // S21: a one-line command shows the compact card
import { REASON_LABEL } from "./waits";
import { sessionName } from "./session-name"; // codex: shared presentation.
import { informs } from "./session-presentation";
import { askedBy, type Asked } from "./task-place";
import { el } from "./ui-kit"; // v3: the shared DOM helper.

export interface PanelHandlers {
  onGoClaude: (id: string) => void;
  /** «Ir a Opciones». */
  onOptions?: () => void;
  /** The options of a wait changed on their own (the «Ver detalle» toggle): the dialog must draw them again. */
  onInvalidate?: () => void;
}

const CMD_HINT_CHARS = 120;

/** One line of a command, in px. */
const LINE = 18;

/**
 * A step of the wheel over a permission never goes further than what is in sight but for a line: in a low window it would
 * skip text (ADR 0046). The browser makes the ones that fit, and the ones it does not let go of (a gesture that it began):
 * a step is either ours or its own, never both. Over the foot, which is out of what scrolls, all of them are ours.
 */
function wheelSteps(dialog: HTMLElement): void {
  dialog.addEventListener("wheel", (e) => {
    if (e.ctrlKey || !e.deltaY || dialog.dataset.kind !== "permission") return;
    const by = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? dialog.clientHeight : e.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE : 1);
    const most = Math.max(LINE, dialog.clientHeight - LINE);
    if ((Math.abs(by) <= most || !e.cancelable) && !(e.target as Element).closest(".wfoot")) return;
    e.preventDefault();
    dialog.scrollTop += Math.max(-most, Math.min(most, by));
  }, { passive: false });
}

/** The foot of a permission is out of what scrolls: the keys on its buttons go on to `dialog`. */
function keysFrom(foot: HTMLElement, dialog: HTMLElement): void {
  foot.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const page = dialog.clientHeight * 0.875; // as the browser does
    const by = { ArrowDown: 40, ArrowUp: -40, PageDown: page, PageUp: -page, Home: -dialog.scrollHeight, End: dialog.scrollHeight }[e.key];
    if (by === undefined) return;
    e.preventDefault();
    dialog.scrollTop += by;
  });
}

interface Banner {
  id: string;
  result: Exclude<FocusResult, "focused">;
}

/**
 * Fase 1: what is left of «Decisiones pendientes». The cards are gone (the chat dialog is the surface now);
 * the panel keeps every S13/S14 rule for what waits on the user: `cards()` (the waits, held permissions
 * included), the pinned set, the screen-reader announcements, the «Abrí Claude» banner and the confirmation
 * note, and draws only the OPTIONS of a wait into the host the chat gives it (`renderChoices`). `root` holds
 * the live region and the banner and note.
 */
export class Panel {
  private body: HTMLElement;
  private live: HTMLElement;
  private signature = "";
  private announced = new Map<string, string>();
  private firstRender = true;
  private banner: Banner | null = null;
  /** S14 (revision): sessions whose permission or question was interactive; kept for the dialog's lifetime. */
  private pinned = new Set<string>();
  /** S21: sessions whose compact permission card shows its full detail («Ver detalle»). */
  private detail = new Set<string>();
  private noteText: string | null = null;
  private noteTimer: number | null = null;
  /** The host of the dialog's options, to focus its first control. */
  private choicesHost: HTMLElement | null = null;
  /** The dialog around them, which is what scrolls. */
  private dialog: HTMLElement | null = null;
  /** How many waits the last render saw. */
  count = 0;

  constructor(
    root: HTMLElement,
    private store: Store,
    private h: PanelHandlers,
    private control: ControlUi,
  ) {
    control.goClaude = (id) => this.h.onGoClaude(id);
    // S14: the label of the subagent that asks for a permission
    control.agentLabel = (sid, aid) => this.store.agent(sid, aid)?.role.label ?? null;
    root.lang = "es-AR";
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

  /** What the session asks: with a permission held, that one is what gets the answer. */
  asked(s: SessionView): Asked {
    const held = s.wait?.reason === "permission" ? this.control.permModeFor(s) : null;
    return askedBy(s, held?.kind === "interactive" ? held.hold.holdId : null);
  }

  /** Whether it can be answered here now: held, and not only to be read. */
  answers(s: SessionView): boolean {
    return informs(s, "answers") && this.control.isInteractive(s);
  }

  /** Tells apart what the dialog asks: another session, another wait, or another permission of the same session. */
  requestKey(s: SessionView): string {
    const a = this.asked(s);
    return `${a.sessionId}:${a.holdId ?? a.toolUseId ?? a.since}`;
  }

  /** What the dialog's options depend on besides the session: the control's state and the open details. */
  choicesSignature(): string {
    return `${this.control.signature()}|${[...this.detail].join(",")}`;
  }

  /** S13: a confirmation for 10 s (`role=status`). */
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

  /** S14 (revision): «Te esperan» plus the permission holds the core does not see as a wait. */
  cards(): SessionView[] {
    return withHeldPerms(this.store.waitingForUser(), this.store.sessions.values(), this.control.status);
  }

  /**
   * The app took the user to a request: the focus goes to the dialog, to read it. Never to one of its controls: an Enter
   * out of habit would send the answers already chosen (ADR 0055).
   */
  focusChoices(): void {
    // a request that is not answered here draws no options: `dialog` is not that one
    const dialog = this.dialog?.isConnected ? this.dialog : document.querySelector<HTMLElement>(".voxel-dialog--wait");
    dialog?.focus({ preventScroll: true });
  }

  render(): void {
    const waiting = this.cards();
    this.count = waiting.length;
    this.announce(waiting);
    if (this.banner && !waiting.some((s) => s.id === this.banner!.id)) this.banner = null;
    for (const s of waiting) {
      if ((s.wait!.reason === "question" || s.wait!.reason === "permission") && this.control.isInteractive(s)) {
        this.pinned.add(s.id);
      }
    }
    for (const id of [...this.pinned]) if (!waiting.some((s) => s.id === id)) this.pinned.delete(id);
    for (const id of [...this.detail]) if (!waiting.some((s) => s.id === id)) this.detail.delete(id);
    const sig = [
      `${this.banner ? this.banner.id + this.banner.result : ""}|${this.noteText ?? ""}`,
      ...waiting.map((s) => `${s.id}|${s.wait!.reason}|${s.wait!.since}|${s.displayName}|${s.project}|${s.startedAt}`), // codex: presentation changes invalidate the panel.
    ].join("\n");
    if (sig === this.signature) return;
    this.signature = sig;
    const active = document.activeElement as HTMLElement | null;
    const focusId =
      active && this.body.contains(active) ? (active.closest("[data-fid]")?.getAttribute("data-fid") ?? null) : null;
    this.body.replaceChildren();
    if (this.noteText) {
      const note = el("div", "wnote", this.noteText);
      note.setAttribute("role", "status");
      this.body.append(note);
    }
    if (this.banner) this.body.append(this.bannerEl(this.banner));
    if (focusId) this.body.querySelector<HTMLElement>(`[data-fid="${CSS.escape(focusId)}"]`)?.focus();
  }

  /**
   * The options of the wait of `sessionId`, drawn into `host` (the chat's dialog). The question's answers, the
   * permission's «Aprobar» and «Rechazar» and the read-only reasons all come from control.ts and perm-card.ts,
   * unchanged. Safe to call again: it redraws and keeps the focused control by `data-fid`.
   */
  renderChoices(host: HTMLElement, sessionId: string): void {
    this.choicesHost = host;
    const s = this.cards().find((x) => x.id === sessionId);
    const active = document.activeElement as HTMLElement | null;
    const focusId = active && host.contains(active) ? (active.closest("[data-fid]")?.getAttribute("data-fid") ?? null) : null;
    host.replaceChildren();
    if (!s?.wait || s.wait.reason === "finished") return;
    const body = el("div", "wbody dcard__body");
    this.choicesBody(body, s);
    host.append(body);
    const dialog = host.closest<HTMLElement>(".voxel-dialog--wait");
    if (dialog !== this.dialog) {
      this.dialog = dialog;
      dialog?.addEventListener("scroll", () => this.fitHints(), { passive: true });
      if (dialog) wheelSteps(dialog);
    }
    const foot = host.querySelector<HTMLElement>(".wfoot");
    if (dialog && foot) keysFrom(foot, dialog);
    this.fitHints();
    if (focusId) host.querySelector<HTMLElement>(`[data-fid="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true });
  }

  /** They were drawn or scrolled, or the window has another size: whether the end of a permission is in sight (ADR 0046). */
  fitHints(): void {
    if (this.choicesHost) this.control.syncRead(this.choicesHost);
  }

  private button(label: string, fid: string, onClick: () => void, primary = false): HTMLButtonElement {
    const b = el("button", "wbtn btn" + (primary ? " primary btn--primary" : ""), label); // codex: unified controls.
    b.type = "button";
    b.dataset.fid = fid;
    b.addEventListener("click", onClick);
    return b;
  }

  /** An interactive permission whose command is one complete line shows the compact form. */
  private compactPerm(s: SessionView): boolean {
    if (s.wait?.reason !== "permission" || this.detail.has(s.id)) return false;
    const m = this.control.permModeFor(s);
    return m.kind === "interactive" && permSummary(m.hold).complete;
  }

  /** The options of a question or a permission (the «finished» wait has none: it is not a dialog). */
  private choicesBody(body: HTMLElement, s: SessionView): void {
    const w = s.wait!;
    const goClaude = this.button("Ir a Claude", `claude:${s.id}`, () => this.h.onGoClaude(s.id), true);
    if (w.reason === "question") {
      // S13: with the control on and the question held, the options are the interactive ones
      if (this.control.questionBody(body, s)) return;
      this.questionBody(body, s.waitDetail);
      const reason = this.control.reasonFor(s);
      if (reason === "pending") {
        body.append(this.reasonEl(reason, RO_TEXT[reason]));
        return;
      }
      body.append(this.roRow(s, goClaude, reason), this.reasonEl(reason, RO_TEXT[reason]));
      return;
    }
    // S14: with the control on and the permission held, the options are the interactive ones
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
            this.h.onInvalidate?.();
          }),
        );
        body.querySelector(".wperm")!.append(row); // with the rest: it scrolls under the buttons
      }
      return;
    }
    this.permissionBody(body, s);
    const reason = this.control.permReasonFor(s);
    if (reason === "pending") {
      body.append(this.reasonEl(reason, RO_PERM_TEXT[reason]));
      return;
    }
    const row = this.roRow(s, goClaude, reason);
    row.classList.add("wfoot");
    body.append(row, this.reasonEl(reason, RO_PERM_TEXT[reason]));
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
    intro.append(el("strong", undefined, visible(d.tool, true).text), ":");
    const text = d.command ?? d.target ?? "";
    const pre = el("pre", "wcmd", text);
    pre.setAttribute("role", "group");
    pre.setAttribute("aria-label", "Comando completo");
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
