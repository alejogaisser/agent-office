// S13: the opt-in control on the UI side: its state, the reason a card is read-only and the
// interactive question card. All the decisions (what is held, the timeout, the answer
// validation) are the host's; this file only draws them and sends the user's choice.
import {
  controlAnswer,
  controlCheck,
  controlDecide,
  controlEnable,
  controlPreview,
  controlRelease,
  controlReleasePerm,
  controlRetry,
  controlUndo,
  controlUndoPreview,
  getControlStatus,
  onControl,
} from "./ipc";
import { confirmEnable, confirmUndo, showWriteError } from "./optin-dialog";
import { isCommandTool, permDetail, visible } from "./perm-card"; // S14
import { quoted } from "./view-models";
import { sessionName } from "./session-name";
import type {
  ControlHold,
  ControlPermHold,
  ControlStatus,
  OptinError,
  OptinPreview,
  PermRoReason,
  RoReason,
  SessionView,
  UndoOutcome,
  UndoVariant,
} from "./types";
import { formatElapsed } from "./waits";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** A subagent without a name nor a type. */
const SOMEBODY = "un subagente";
/** A question seen for less than this long has no hold yet: «Conectando con Claude…». */
export const PENDING_MS = 1000;
/** `control_check` runs at most this often. */
const CHECK_EVERY_MS = 2000;
/** An answer already sent keeps showing «Enviando…» for this long while the transcript catches up. */
const SENT_KEEP_MS = 10_000;

/** ADR 0046: why «Aprobar» is off while some of the request was not in sight. */
const READ_HINT = "Bajá hasta el final para aprobar";
/** The same in a window with no room for the text: going to the end there shows nothing. */
const TINY_HINT = "Agrandá la ventana para leerlo y aprobar";
/** Three lines of a command, in px: with less of the request in sight at once, nothing counts as read. */
const READ_MIN = 54;

/** The border that the foot of `dialog` lies on gets its height, with the reason over it: what scrolls ends where they begin. */
function fitFoot(dialog: HTMLElement, foot: HTMLElement): void {
  const tall = foot.offsetHeight + (foot.querySelector<HTMLElement>(".wread:not([hidden])")?.offsetHeight ?? 0);
  if (dialog.style.getPropertyValue("--foot") !== `${tall}px`) dialog.style.setProperty("--foot", `${tall}px`);
}

/** The one sentence a read-only card shows. The first four of the second block come from the host. */
export const RO_TEXT: Record<RoReason, string> = {
  off: "Solo lectura: Agent Office no está habilitado para contestar. Podés activar el control en Opciones.",
  before: "Solo lectura: llegó antes de activar el control. Contestala en Claude; las próximas las contestás acá.",
  closed: "Solo lectura: llegó con Agent Office cerrado y Claude la preguntó solo. Contestala en Claude.",
  timeout:
    "Se venció el tiempo: contestá en Claude. El hook se liberó y Claude te muestra su propio diálogo (se cambia en config.json, entre 15 y 600 s).",
  released: "Solo lectura: la mandaste a Claude sin decidir. Contestala allá.",
  format: "Esta pregunta tiene un formato que no puedo contestar desde acá: contestala en Claude.",
  down: "El canal con Claude no responde. Contestá en Claude: tu sesión no queda trabada.",
  nohook:
    "Solo lectura: esta pregunta no pasó por Agent Office (la sesión puede haber arrancado antes de activar el control). Contestala en Claude.",
  retried: "El canal volvió. Esta pregunta ya quedó en Claude: contestala ahí. La próxima se contesta acá.",
  gone: "Solo lectura: Claude ya no espera la respuesta acá. Contestala en Claude.",
  pending: "Conectando con Claude…",
};

/**
 * S14: the one sentence a read-only card of a permission shows (the reasons the control gives
 * to a question, said for deciding).
 */
export const RO_PERM_TEXT: Record<PermRoReason, string> = {
  off: "Solo lectura: Agent Office no está habilitado para decidir. Podés activar el control en Opciones.",
  before: "Solo lectura: llegó antes de activar el control. Decidí en Claude; los próximos los decidís acá.",
  closed: "Solo lectura: llegó con Agent Office cerrado y Claude lo pidió solo. Decidí en Claude.",
  timeout:
    "Se venció el tiempo: decidí en Claude. El hook se liberó y Claude te muestra su propio diálogo (se cambia en config.json, entre 15 y 600 s).",
  released: "Solo lectura: lo mandaste a Claude sin decidir. Decidí allá.",
  down: "El canal con Claude no responde. Decidí en Claude: tu sesión no queda trabada.",
  retried: "El canal volvió. Este permiso ya quedó en Claude: decidí ahí. El próximo se decide acá.",
  gone: "Solo lectura: Claude ya no espera la decisión acá. Decidí en Claude.",
  nohook:
    "Solo lectura: este pedido no pasó por Agent Office (la sesión puede haber arrancado antes de activar el control). Decidí en Claude.",
  toolong: "Es demasiado largo para mostrártelo entero acá: decidí en Claude.",
  plan: "Aprobar un plan se hace en Claude: tiene más opciones que aprobar o rechazar.",
  pending: "Conectando con Claude…",
};

/** Shown while the host waits to read `settings.json`, which it could not do when the app opened. */
export const UNREADABLE_NOTE = "No pude leer settings.json: el control queda en pausa y vuelvo a intentar solo.";

/** Reasons that need attention, so the text carries `role="alert"`. */
export const ALERT_REASONS: ReadonlySet<RoReason | PermRoReason> = new Set<RoReason | PermRoReason>([
  "down",
  "timeout",
  "format",
  "toolong",
]);

export type CardMode = { kind: "interactive"; hold: ControlHold } | { kind: "ro"; reason: RoReason };

const ro = (reason: RoReason): CardMode => ({ kind: "ro", reason });

/**
 * Why a question card is interactive or read-only, in this order: control off; the reason the
 * host stored for that `toolUseId`; a live hold; it arrived before the control was activated;
 * before the app started; just seen (no hold yet); the channel is down; else the hook never
 * came. A question that already showed «down» and now finds the channel back is «retried»
 * (the hook left; the question is in Claude). Pure: no DOM, no clock.
 */
export function cardMode(
  s: SessionView,
  st: ControlStatus | null,
  firstSeen: number | undefined,
  now: number,
  wasDown?: ReadonlySet<string>,
): CardMode {
  if (!st || st.state === "off") return ro("off");
  const tu = s.waitToolUseId;
  if (tu) {
    const stored = st.readOnly.find((r) => r.toolUseId === tu);
    if (stored) return ro(stored.reason);
    const hold = st.holds.find((h) => h.toolUseId === tu && h.sessionId === s.id);
    if (hold) return { kind: "interactive", hold };
  }
  const since = s.wait?.since ?? 0;
  if (since < st.activatedAt) return ro("before");
  if (since < st.appStartedAt) return ro("closed");
  if (firstSeen !== undefined && now - firstSeen < PENDING_MS) return ro("pending");
  if (tu && st.state !== "down" && wasDown?.has(tu)) return ro("retried");
  if (st.state === "down") return ro("down");
  return ro("nohook");
}

export type PermCardMode = { kind: "interactive"; hold: ControlPermHold } | { kind: "ro"; reason: PermRoReason };

const permRo = (reason: PermRoReason): PermCardMode => ({ kind: "ro", reason });

/**
 * S14: why a permission card is interactive or read-only, in this order: control off; a live
 * hold of the session (the oldest); the reason the host stored for the session; a plan (decided
 * in Claude); it arrived before the control was activated; before the app started; just seen;
 * the channel came back after showing «down»; the channel is down; else the hook never came.
 * Pure: no DOM, no clock.
 */
export function permMode(
  s: SessionView,
  st: ControlStatus | null,
  firstSeen: number | undefined,
  now: number,
  wasDown?: boolean,
): PermCardMode {
  if (!st || st.state === "off") return permRo("off");
  const hold = st.permHolds.filter((h) => h.sessionId === s.id).sort((a, b) => a.createdAt - b.createdAt)[0];
  if (hold) return { kind: "interactive", hold };
  const stored = st.permReadOnly.filter((r) => r.sessionId === s.id).sort((a, b) => b.at - a.at)[0];
  if (stored) return permRo(stored.reason);
  if (s.waitDetail?.kind === "tool" && s.waitDetail.tool === "ExitPlanMode") return permRo("plan");
  const since = s.wait?.since ?? 0;
  if (since < st.activatedAt) return permRo("before");
  if (since < st.appStartedAt) return permRo("closed");
  if (firstSeen !== undefined && now - firstSeen < PENDING_MS) return permRo("pending");
  if (st.state !== "down" && wasDown) return permRo("retried");
  if (st.state === "down") return permRo("down");
  return permRo("nohook");
}

/**
 * S14 (revision): the cards of «Te esperan» plus one per session that has a permission hold but
 * no wait of its own in the core (or only «Terminó»): a background subagent asking while Main's
 * turn is closed. The card is built from the oldest hold of the session. Sessions whose core
 * wait is a question or a permission are left as they are. Pure: no DOM, no clock.
 */
export function withHeldPerms(
  waiting: SessionView[],
  all: Iterable<SessionView>,
  st: ControlStatus | null,
): SessionView[] {
  if (!st || st.state === "off" || st.permHolds.length === 0) return waiting;
  const built = new Map<string, SessionView>();
  for (const s of all) {
    if (s.status === "closed") continue;
    if (s.wait && s.wait.reason !== "finished") continue;
    const oldest = st.permHolds.filter((h) => h.sessionId === s.id).sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!oldest) continue;
    built.set(s.id, {
      ...s,
      wait: { reason: "permission", since: oldest.createdAt },
      waitDetail: { kind: "tool", tool: oldest.toolName, command: null, target: null, truncated: false },
    });
  }
  if (built.size === 0) return waiting;
  return [...waiting.filter((s) => !built.has(s.id)), ...built.values()].sort(
    (a, b) => a.wait!.since - b.wait!.since || a.id.localeCompare(b.id),
  );
}

/** A held permission, for what is remembered of it. */
const holdKey = (h: ControlPermHold): string => `${h.sessionId}:${h.holdId}`;

/** What the user answered, as «A» y «B, C» (labels only). */
export function answeredText(h: ControlHold, picks: number[][]): string {
  const parts = h.questions.map((q, i) => `«${(picks[i] ?? []).slice().sort((a, b) => a - b).map((o) => q.options[o]?.label ?? "").join(", ")}»`);
  return parts.length === 1 ? parts[0] : parts.slice(0, -1).join(", ") + " y " + parts[parts.length - 1];
}

function asError(e: unknown): OptinError {
  if (e && typeof e === "object" && "kind" in e) return e as OptinError;
  return { kind: "io", what: "error inesperado" };
}

/** State of the control, the interactive card and the enable/undo flows. */
export class ControlUi {
  status: ControlStatus | null = null;
  /** What the last enable or undo did. */
  private done: string | null = null;
  /** The panel's note («Contestaste…»): set by main once the panel exists. */
  onNote: (text: string) => void = () => {};
  private firstSeen = new Map<string, number>();
  private picks = new Map<string, number[][]>();
  /** `toolUseId` -> when the answer went out, with the hold as it was. */
  private sent = new Map<string, { at: number; hold: ControlHold }>();
  /** `toolUseId`s whose card showed «down»: if the channel comes back they read «retried». */
  private wasDown = new Set<string>();
  /** S14: session -> when the decision went out, with the hold as it was. */
  private sentPerm = new Map<string, { at: number; hold: ControlPermHold }>();
  /**
   * ADR 0046: the held permissions that were in sight to their end, and in which size of the window: in another one they
   * are measured again. Null for one that was gone through to its end: that one stays read.
   */
  private read = new Map<string, string | null>();
  /** S14: set by the panel: the label of a subagent of a session, if the store knows it. */
  agentLabel: (sessionId: string, agentId: string) => string | null = () => null;
  private timer: number | null = null;
  private lastCheck = 0;

  /** `onChange` redraws what depends on the control (the panel and the options card). */
  constructor(private onChange: () => void) {}

  /** Subscribes first, then reads, so no change is lost between the two. */
  async start(): Promise<void> {
    await onControl((s) => this.apply(s)).catch(() => {});
    try {
      this.apply(await getControlStatus());
    } catch {
      // stays «apagado»: every card is read-only with its usual reason
    }
  }

  /** Shown inside the options card: what the last enable or undo did, until the next one, or why the control waits. */
  get opNote(): string | null {
    return this.done ?? (this.status?.note === "unreadable" ? UNREADABLE_NOTE : null);
  }

  isOn(): boolean {
    return this.status !== null && this.status.state !== "off";
  }

  /** Changes when something the cards depend on changes (not on every click of a radio). */
  signature(): string {
    const s = this.status;
    return s ? `${s.rev}|${s.state}|${this.opNote ?? ""}` : "none";
  }

  private apply(s: ControlStatus): void {
    if (this.status && s.rev < this.status.rev) return;
    this.status = s;
    for (const key of [...this.read.keys()]) if (!s.permHolds.some((h) => holdKey(h) === key)) this.read.delete(key);
    this.onChange();
  }

  /** The mode of a question card now. The first look at a question starts its «pending» second. */
  modeFor(s: SessionView): CardMode {
    const key = s.waitToolUseId ?? s.id;
    const now = Date.now();
    if (!this.firstSeen.has(key)) this.firstSeen.set(key, now);
    const m = cardMode(s, this.status, this.firstSeen.get(key), now, this.wasDown);
    const tu = s.waitToolUseId;
    if (tu && m.kind === "ro" && m.reason === "down") this.wasDown.add(tu);
    const sent = tu ? this.sent.get(tu) : undefined;
    if (sent && now - sent.at < SENT_KEEP_MS) {
      if (m.kind === "interactive") return { kind: "interactive", hold: { ...m.hold, sending: true } };
      if (m.reason === "nohook" || m.reason === "down" || m.reason === "pending") {
        // the hold ended because the answer went out: keep «Enviando…» until the transcript shows it
        return { kind: "interactive", hold: { ...sent.hold, sending: true } };
      }
    }
    return m;
  }

  reasonFor(s: SessionView): RoReason {
    const m = this.modeFor(s);
    return m.kind === "ro" ? m.reason : "off";
  }

  /** S14: the mode of a permission card now. The first look starts its «pending» second. */
  permModeFor(s: SessionView): PermCardMode {
    const key = `perm:${s.id}`;
    const now = Date.now();
    if (!this.firstSeen.has(key)) this.firstSeen.set(key, now);
    const m = permMode(s, this.status, this.firstSeen.get(key), now, this.wasDown.has(key));
    if (m.kind === "ro" && m.reason === "down") this.wasDown.add(key);
    const sent = this.sentPerm.get(s.id);
    if (sent && now - sent.at < SENT_KEEP_MS) {
      if (m.kind === "interactive") {
        // another hold of the session shows as it is; the decided one keeps «Enviando…»
        return m.hold.holdId === sent.hold.holdId ? { kind: "interactive", hold: { ...m.hold, sending: true } } : m;
      }
      if (m.reason === "nohook" || m.reason === "down" || m.reason === "pending") {
        return { kind: "interactive", hold: { ...sent.hold, sending: true } };
      }
    }
    return m;
  }

  permReasonFor(s: SessionView): PermRoReason {
    const m = this.permModeFor(s);
    return m.kind === "ro" ? m.reason : "off";
  }

  /** S14 (revision): true when the card of `s` is the interactive one (its question or permission is held). */
  isInteractive(s: SessionView): boolean {
    if (s.wait?.reason === "question") return this.modeFor(s).kind === "interactive";
    if (s.wait?.reason === "permission") return this.permModeFor(s).kind === "interactive";
    return false;
  }

  /** S14: draws the interactive permission card into `body`. False when the card is read-only. */
  permissionBody(body: HTMLElement, s: SessionView, compact = false): boolean {
    const m = this.permModeFor(s);
    if (m.kind !== "interactive") return false;
    body.append(this.permCard(s, m.hold, compact));
    return true;
  }

  /**
   * ADR 0046: with the permission of `root` on the page, whether it was in sight to its end; until then «Aprobar» is off,
   * and says why. What goes after its text (the countdown and «Ver detalle») does not count, and takes no focus until then:
   * Tab would scroll down to it, and a scroll made by the focus is not reading.
   */
  syncRead(root: ParentNode): void {
    const foot = root.querySelector<HTMLElement>(".wfoot");
    const dialog = foot?.closest<HTMLElement>(".voxel-dialog--wait");
    if (!foot || !dialog) return;
    const card = foot.closest<HTMLElement>("div.wperm");
    if (!card) return fitFoot(dialog, foot); // one that can only be read here
    const approve = foot.querySelector<HTMLButtonElement>(".btn--primary")!;
    const hint = foot.querySelector<HTMLElement>(".wread")!;
    const sending = card.dataset.sending === "true";
    const key = card.dataset.read!;
    const size = `${window.innerWidth}x${window.innerHeight}`;
    const was = this.read.get(key);
    if (was === undefined || (was !== null && was !== size)) {
      hint.hidden = sending;
      fitFoot(dialog, foot);
      const tiny = dialog.clientHeight < READ_MIN;
      if (!tiny && hint.textContent === TINY_HINT) dialog.scrollTop = 0; // what went by with no room is still to be read
      const end = foot.previousElementSibling!.getBoundingClientRect().bottom;
      if (tiny || end > foot.getBoundingClientRect().top + 1) this.read.delete(key);
      else this.read.set(key, dialog.scrollTop > 0 ? null : size);
      const why = tiny ? TINY_HINT : READ_HINT;
      if (hint.textContent !== why) hint.textContent = why;
    }
    const read = this.read.has(key);
    hint.hidden = read || sending;
    fitFoot(dialog, foot);
    const off = !read || sending;
    const detail = card.querySelector<HTMLElement>(".wdetail");
    // a button that is off drops the focus: in the dialog, the keys go on with the text
    const active = document.activeElement;
    if ((off && !approve.disabled && active === approve) || (!read && active && detail?.contains(active))) dialog.focus({ preventScroll: true });
    approve.disabled = off;
    if (detail) detail.inert = !read;
  }

  private permCard(s: SessionView, h: ControlPermHold, compact: boolean): HTMLElement {
    const sending = h.sending;
    const box = el("div", compact ? "wperm wperm--compact" : "wperm");
    box.dataset.control = "perm";
    box.dataset.holdId = h.holdId;
    box.dataset.read = holdKey(h);
    box.dataset.sending = String(sending);
    const intro = el("p", "whint wintro", "Pide permiso para usar ");
    intro.append(el("strong", undefined, visible(h.toolName, true).text), ":");
    box.append(intro);
    if (h.agentId || h.agentType) {
      // the compact card leaves it to the name above, which knows only the ones of the session
      const known = h.agentId !== null && this.agentLabel(s.id, h.agentId) !== null;
      const who = this.who(s, h);
      box.append(el("p", known ? "wagent wintro" : "wagent", who === SOMEBODY || !h.agentId ? `Lo pide ${who}.` : `Lo pide ${who} (subagente).`));
    }
    box.append(...permDetail(h));
    const more = (this.status?.permHolds ?? []).filter((x) => x.sessionId === s.id).length - 1;
    if (more > 0) {
      box.append(
        el(
          "p",
          "whint wmore",
          more === 1
            ? "Hay 1 permiso más esperando en esta sesión: aparece cuando decidas este."
            : `Hay ${more} permisos más esperando en esta sesión: aparecen cuando decidas este.`,
        ),
      );
    }
    const approve = el("button", "wbtn btn btn--primary primary", sending ? "Enviando…" : "Aprobar");
    approve.type = "button";
    approve.dataset.fid = `perm-approve:${s.id}:${h.holdId}`;
    approve.dataset.holdId = h.holdId;
    approve.disabled = true; // `syncRead` turns it on
    approve.setAttribute("aria-describedby", "perm-read");
    /** Whether the last press began with the request already read. */
    let knew = false;
    approve.addEventListener("click", (e) => {
      const unread = e.detail > 0 && !knew; // by keyboard there is no press
      knew = false;
      if (!unread) void this.decide(s, h, true);
    });
    const reject = el("button", "wbtn btn btn--danger danger", "Rechazar");
    reject.type = "button";
    reject.dataset.fid = `perm-reject:${s.id}:${h.holdId}`;
    reject.dataset.holdId = h.holdId;
    reject.disabled = sending;
    reject.addEventListener("click", () => void this.decide(s, h, false));
    const release = el("button", "wbtn btn", "Decidir en Claude");
    release.type = "button";
    release.dataset.fid = `perm-release:${s.id}:${h.holdId}`;
    release.dataset.holdId = h.holdId;
    release.disabled = sending;
    release.addEventListener("click", () => void this.releasePerm(s, h));
    const hint = el("p", "wread", READ_HINT);
    hint.id = "perm-read";
    hint.hidden = true;
    const row = el("div", "wrow wfoot");
    row.append(approve, reject, release, hint);
    row.addEventListener("pointerdown", () => void (knew = this.read.has(holdKey(h))), { capture: true, passive: true });
    const help = el("p", "whint wcountdown");
    const time = document.createElement("time");
    time.dataset.countUntil = String(h.deadline);
    time.textContent = formatElapsed(h.deadline - Date.now());
    help.append(
      "Tenés ",
      time,
      " para decidir acá y después pasa a Claude. Mientras tanto también podés decidir en Claude: gana lo primero.",
    );
    box.append(row, help);
    return box;
  }

  /** The label of the subagent that asks, or the type it says it is, between quotes. */
  private who(s: SessionView, h: ControlPermHold): string {
    if (h.agentId) {
      const label = this.agentLabel(s.id, h.agentId);
      if (label) return quoted(label);
    }
    return h.agentType ? quoted(h.agentType) : SOMEBODY;
  }

  /** One tap on «Aprobar» or «Rechazar»: no confirmation (A14). A second tap does nothing. */
  private async decide(s: SessionView, h: ControlPermHold, allow: boolean): Promise<void> {
    const prev = this.sentPerm.get(s.id);
    if (prev && prev.hold.holdId === h.holdId && Date.now() - prev.at < SENT_KEEP_MS) return;
    this.sentPerm.set(s.id, { at: Date.now(), hold: h });
    this.onChange();
    try {
      await controlDecide(s.id, h.holdId, allow);
      const what = isCommandTool(h) ? "el comando" : visible(h.toolName, true).text;
      this.onNote(
        allow
          ? `Aprobaste ${what} en ${sessionName(s).title}.${isCommandTool(h) ? " Se ejecuta ahora." : ""}`
          : `Rechazaste ${what} en ${sessionName(s).title}. ${h.agentId || h.agentType ? this.who(s, h) : "Main"} lo ve como rechazado.`,
      );
    } catch {
      this.sentPerm.delete(s.id);
      this.onNote("No pude mandar la decisión: el permiso ya no está retenido. Mirá Claude.");
      this.onChange();
    }
  }

  /** S14: «Decidir en Claude»: frees the hook without deciding, then brings Claude forward. */
  private async releasePerm(s: SessionView, h: ControlPermHold): Promise<void> {
    await controlReleasePerm(s.id, h.holdId).catch(() => {});
    this.onNote("Liberé la sesión sin decidir: Claude te muestra su propio diálogo.");
    this.goClaude(s.id);
  }

  /** Draws the interactive card into `body`. False when the card is read-only. */
  questionBody(body: HTMLElement, s: SessionView): boolean {
    const m = this.modeFor(s);
    if (m.kind !== "interactive") return false;
    body.append(this.form(s, m.hold));
    return true;
  }

  private form(s: SessionView, h: ControlHold): HTMLFormElement {
    const tu = h.toolUseId;
    const sending = h.sending;
    let picks = this.picks.get(tu);
    if (!picks || picks.length !== h.questions.length) {
      picks = h.questions.map(() => []);
      this.picks.set(tu, picks);
    }
    const form = el("form", "wform card");
    form.dataset.control = "ask";
    form.dataset.toolUseId = tu;
    form.noValidate = true;
    h.questions.forEach((q, qi) => {
      const fs = el("fieldset", "wqset");
      fs.disabled = sending;
      const lg = el("legend");
      if (q.header) lg.append(el("span", "whdr", `${q.header} · `));
      lg.append(document.createTextNode(q.question));
      if (q.multiSelect) lg.append(" ", el("span", "wmulti", "(elegí una o más)"));
      fs.append(lg);
      q.options.forEach((o, oi) => {
        const label = el("label", "wopt");
        const input = el("input");
        input.type = q.multiSelect ? "checkbox" : "radio";
        input.name = `q-${tu}-${qi}`;
        input.value = String(oi);
        input.checked = (picks![qi] ?? []).includes(oi);
        input.dataset.fid = `pick:${tu}:${qi}:${oi}`;
        input.dataset.q = String(qi);
        label.append(input, el("span", undefined, o.description ? `${o.label} — ${o.description}` : o.label));
        fs.append(label);
      });
      form.append(fs);
    });

    const send = el("button", "wbtn btn btn--primary primary", sending ? "Enviando…" : "Enviar respuesta");
    send.type = "submit";
    send.dataset.fid = `send:${tu}`;
    const release = el("button", "wbtn btn", "Contestar en Claude");
    release.type = "button";
    release.dataset.fid = `release:${tu}`;
    release.disabled = sending;
    release.addEventListener("click", () => void this.release(s));
    const row = el("div", "wrow");
    row.append(send, release);

    const help = el("p", "whint wcountdown");
    const need = el("span", "wneed");
    const time = document.createElement("time");
    time.dataset.countUntil = String(h.deadline);
    time.textContent = formatElapsed(h.deadline - Date.now());
    help.append(
      need,
      "Si ninguna sirve, «Otra» se contesta en Claude. Mientras no contestes, el diálogo de Claude queda trabado: tenés ",
      time,
      " para contestar acá y después pasa a Claude. «Contestar en Claude» la libera ya.",
    );
    const refresh = (): void => {
      const done = picks!.every((p) => p.length > 0);
      send.disabled = !done || sending;
      need.textContent = done
        ? ""
        : h.questions.length > 1
          ? "Elegí al menos una opción en cada pregunta para poder enviar. "
          : "Elegí una opción para poder enviar. ";
    };
    refresh();
    form.addEventListener("change", (ev) => {
      const input = ev.target as HTMLInputElement;
      const qi = Number(input.dataset.q);
      if (!Number.isInteger(qi) || !picks![qi]) return;
      const oi = Number(input.value);
      if (input.type === "radio") picks![qi] = [oi];
      else picks![qi] = input.checked ? [...picks![qi].filter((x) => x !== oi), oi].sort((a, b) => a - b) : picks![qi].filter((x) => x !== oi);
      refresh();
    });
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (!send.disabled) void this.send(s, h, picks!);
    });
    form.append(row, help);
    return form;
  }

  private async send(s: SessionView, h: ControlHold, picks: number[][]): Promise<void> {
    const tu = h.toolUseId;
    this.sent.set(tu, { at: Date.now(), hold: h });
    this.onChange();
    try {
      await controlAnswer(s.id, tu, picks);
      this.picks.delete(tu);
      const many = h.questions.length > 1;
      this.onNote(`Contestaste ${answeredText(h, picks)} en ${sessionName(s).title}. Main sigue con ${many ? "esas respuestas" : "esa respuesta"}.`);
    } catch {
      this.sent.delete(tu);
      this.onNote("No pude mandar la respuesta: la pregunta ya no está retenida. Mirala en Claude.");
      this.onChange();
    }
  }

  /** «Contestar en Claude»: frees the hook without deciding, then brings Claude forward. */
  private async release(s: SessionView): Promise<void> {
    const tu = s.waitToolUseId;
    if (tu) await controlRelease(s.id, tu).catch(() => {});
    this.onNote("Liberé la sesión sin decidir: Claude te muestra su propio diálogo.");
    this.goClaude(s.id);
  }

  /** Set by the panel: what «Ir a Claude» does for a session. */
  goClaude: (id: string) => void = () => {};

  /** «Reintentar canal». */
  async retry(): Promise<void> {
    try {
      this.apply(await controlRetry());
    } catch {
      // the next status event tells
    }
  }

  /**
   * Called on every refresh of the waits: arms the one timer that ends the «pending» second
   * and asks the host whether the channel is alive when a question has no hold after it.
   */
  scheduleCheck(waiting: SessionView[]): void {
    const live = new Set<string>();
    let nextAt: number | null = null;
    let needCheck = false;
    for (const s of waiting) {
      // S14: a permission wait is counted too (key `perm:<sid>`)
      if (s.wait?.reason !== "question" && s.wait?.reason !== "permission") continue;
      const isPerm = s.wait.reason === "permission";
      const key = isPerm ? `perm:${s.id}` : (s.waitToolUseId ?? s.id);
      live.add(key);
      const m = isPerm ? this.permModeFor(s) : this.modeFor(s);
      if (m.kind !== "ro") continue;
      if (m.reason === "pending") {
        const at = (this.firstSeen.get(key) ?? Date.now()) + PENDING_MS;
        nextAt = nextAt === null ? at : Math.min(nextAt, at);
      } else if (m.reason === "nohook") {
        needCheck = true;
      }
    }
    for (const k of [...this.firstSeen.keys()]) if (!live.has(k)) this.firstSeen.delete(k);
    for (const k of [...this.sent.keys()]) if (!live.has(k)) this.sent.delete(k);
    for (const k of [...this.picks.keys()]) if (!live.has(k)) this.picks.delete(k);
    for (const k of [...this.wasDown]) if (!live.has(k)) this.wasDown.delete(k);
    for (const k of [...this.sentPerm.keys()]) if (!live.has(`perm:${k}`)) this.sentPerm.delete(k);
    if (nextAt !== null && this.timer === null) {
      this.timer = window.setTimeout(
        () => {
          this.timer = null;
          this.onChange();
          this.check();
        },
        Math.max(0, nextAt - Date.now()) + 20,
      );
    } else if (needCheck) {
      this.check();
    }
  }

  private check(): void {
    const now = Date.now();
    if (!this.isOn() || now - this.lastCheck < CHECK_EVERY_MS) return;
    this.lastCheck = now;
    controlCheck()
      .then((s) => this.apply(s))
      .catch(() => {});
  }

  // ---- Opciones: enable and undo (F11, F14) ------------------------------------------

  /** The notice, then the write. Any error shows «No escribí nada»; «Reintentar» starts again. */
  async enableFlow(): Promise<void> {
    for (;;) {
      let preview: OptinPreview;
      try {
        preview = await controlPreview();
      } catch (e) {
        if ((await showWriteError(asError(e), "enable")) === "retry") continue;
        return;
      }
      if (!(await confirmEnable(preview))) return;
      try {
        const st = await controlEnable();
        this.done = `Listo: control activado. Backup propio en ${st.backupPath}. Desde la próxima pregunta o permiso podés contestar acá.`;
        this.apply(st);
        return;
      } catch (e) {
        if ((await showWriteError(asError(e), "enable")) === "retry") continue;
        return;
      }
    }
  }

  async undoFlow(): Promise<void> {
    for (;;) {
      let variant: UndoVariant;
      try {
        variant = await controlUndoPreview();
      } catch (e) {
        if ((await showWriteError(asError(e), "undo")) === "retry") continue;
        return;
      }
      if (!(await confirmUndo(variant))) return;
      try {
        const out = await controlUndo();
        this.done = undoNote(out);
        this.onChange();
        // the host sends the new status too; read it in case that event was missed
        this.apply(await getControlStatus());
        return;
      } catch (e) {
        if ((await showWriteError(asError(e), "undo")) === "retry") continue;
        return;
      }
    }
  }
}

/** What undo did, in one sentence (F10, F14). */
export function undoNote(o: UndoOutcome): string {
  switch (o.variant) {
    case "exact":
      return "Restauré settings.json exacto desde el backup de esta opción. El backup queda donde está.";
    case "equivalent":
      return "Restauré settings.json con los bytes del backup: sacando los hooks de Agent Office quedaba igual. El backup queda donde está.";
    case "edited":
      return "Quité solo lo que había agregado Agent Office y conservé tus cambios. No restauré el archivo entero.";
    default:
      return "Ya no estaban los hooks de Agent Office en settings.json: no escribí nada y dejé el control apagado.";
  }
}
