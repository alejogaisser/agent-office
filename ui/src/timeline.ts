import { getTimeline } from "./ipc";
import type { Store } from "./store";
import type { TimelineEntry, TimelineKind, TimelineView } from "./types";
import { sessionNames } from "./session-name"; // codex: presentation name and secondary project.
import { el, mod } from "./ui-kit"; // v3: run-log module.

const MIN_GAP_MS = 500;
/** S21: `latest()` asks the core at most this often per session. */
const LATEST_GAP_MS = 2000;
const LATEST_MAX_SESSIONS = 32;

export const KIND_LABEL: Record<TimelineKind, string> = {
  spawn: "Lanzó",
  report: "Informe",
  file: "Archivo",
  command: "Comando",
  error: "Error",
  limit: "Límite",
  compact: "Compactó",
};

/** Local HH:MM, padded by hand so the shape never depends on the locale. */
export function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** One line for an entry: its summary, plus when a limit frees up (shared by the log and the trace card). */
export function entrySentence(e: TimelineEntry): string {
  let summary = e.summary;
  if (e.kind === "limit" && e.resetsAt != null) {
    summary += ` · ${e.resetsAt > Date.now() ? "se libera" : "se liberaba"} ${hhmm(e.resetsAt)}`;
  }
  return summary;
}

/** Pestaña «Sesión» > «Qué pasó». The core builds the timeline in memory; this only draws it. */
export class TimelineTab {
  private view: TimelineView | null = null;
  /** Which session and revision `view` answers (null before the first answer). */
  private loaded: { sid: string; rev: number } | null = null;
  private stamp = 0;
  private stale = true;
  private inflight = false;
  private lastStart = 0;
  private timer: number | null = null;
  private failed = false;
  /** S21: the newest entries per session for the Trazabilidad card (its own cache, not the full view). */
  private recent = new Map<string, { rev: number; at: number; entries: TimelineEntry[] | null; inflight: boolean; timer: number | null }>();

  constructor(
    private store: Store,
    private invalidate: () => void,
    private usageOn: () => boolean,
  ) {}

  /** The window came back or the snapshot was reloaded: ask again next time it is drawn. */
  markStale(): void {
    this.stale = true;
    for (const c of this.recent.values()) c.rev = -1;
    this.invalidate();
  }

  /**
   * S21: the newest `n` entries of a session (newest first), or null until the first answer.
   * It asks the core only when the session's `timelineRev` changed, and at most once every 2 s per
   * session; an arrival calls the invalidate callback.
   */
  latest(sessionId: string, n: number): TimelineEntry[] | null {
    const rev = this.store.sessions.get(sessionId)?.timelineRev ?? 0;
    let c = this.recent.get(sessionId);
    if (!c) {
      if (this.recent.size >= LATEST_MAX_SESSIONS) {
        const oldest = this.recent.keys().next().value;
        if (oldest !== undefined) this.recent.delete(oldest);
      }
      c = { rev: -1, at: 0, entries: null, inflight: false, timer: null };
      this.recent.set(sessionId, c);
    }
    if (c.rev !== rev && !c.inflight) {
      const wait = c.at + LATEST_GAP_MS - Date.now();
      if (wait > 0) {
        if (c.timer === null) {
          const slot = c;
          slot.timer = window.setTimeout(() => {
            slot.timer = null;
            this.invalidate();
          }, wait);
        }
      } else {
        const slot = c;
        slot.inflight = true;
        slot.rev = rev;
        slot.at = Date.now();
        getTimeline(sessionId)
          .then((v) => {
            slot.entries = v ? v.entries : null;
          })
          .catch(() => {
            slot.entries = null;
          })
          .finally(() => {
            slot.inflight = false;
            this.invalidate();
          });
      }
    }
    return c.entries ? c.entries.slice(0, n) : null;
  }

  signature(): string {
    const s = this.store.selected();
    const name = s ? this.name(s.id) : undefined; // codex: react to rename and project disambiguation.
    return [s?.id ?? "", s?.timelineRev ?? 0, this.stamp, this.stale ? 1 : 0, this.usageOn() ? 1 : 0, name?.title, name?.detail].join("|");
  }

  private name(id: string) {
    return sessionNames(this.store.sessions.values()).get(id)!;
  }

  render(body: HTMLElement): void {
    const s = this.store.selected();
    if (!s) {
      body.append(el("p", "pempty", "Elegí una sesión en la vista Sesiones."));
      return;
    }
    this.fetchIfNeeded(s.id, s.timelineRev ?? 0);
    const name = this.name(s.id); // codex: wrap the heading so flow still mounts after it.
    const header = el("header", "session-heading");
    header.append(el("h2", "tlhead", name.title));
    if (name.detail) header.append(el("p", "card__meta", name.detail));
    const log = mod("Qué pasó", { level: 3 });
    body.append(header, log.root);
    const out = log.body;
    const ready = this.loaded?.sid === s.id;
    if (!ready) {
      out.append(el("p", "phelp", "Cargando…"));
      return;
    }
    if (this.failed) {
      out.append(el("p", "phelp", "No pude armar la línea de tiempo ahora. Se reintenta apenas haya novedades."));
      return;
    }
    const v = this.view?.sessionId === s.id ? this.view : null;
    if (v?.partialSince != null) {
      out.append(
        el(
          "p",
          "tlpartial",
          `Historia parcial: desde ${hhmm(v.partialSince)}. El transcript es más grande que lo que leo de entrada; lo anterior no se muestra.`,
        ),
      );
    }
    if (!v || v.entries.length === 0) {
      log.meta.textContent = "0 eventos";
      out.append(
        el("p", "pempty", "Todavía no pasó nada en esta sesión"),
        el("p", "phelp", "Los eventos aparecen apenas Claude haga algo."),
      );
      return;
    }
    log.meta.textContent = `${v.entries.length} ${v.entries.length === 1 ? "evento" : "eventos"}`;
    out.append(el("p", "tlref", this.refText(v)));
    const ol = el("ol", "tl");
    ol.setAttribute("aria-label", "Línea de tiempo, de lo más nuevo a lo más viejo");
    for (const e of v.entries) ol.append(this.item(e));
    out.append(ol, el("p", "tlfoot", "Se arma en vivo desde los transcripts. Nada de esto se guarda en disco."));
  }

  private refText(v: TimelineView): string {
    if (!this.usageOn()) {
      return "«Nuevo» marca todo lo que hay: el registro de uso está apagado y no sé cuándo miraste por última vez.";
    }
    if (v.newSince == null) {
      return "«Nuevo» marca todo lo que hay: todavía no sé cuándo miraste por última vez.";
    }
    return `«Nuevo» = desde la última vez que miraste la app (${hhmm(v.newSince)}).`;
  }

  private item(e: TimelineEntry): HTMLElement {
    const li = el("li", "tlitem");
    li.dataset.kind = e.kind;
    const t = el("time", "tltime", hhmm(e.ts));
    t.dateTime = new Date(e.ts).toISOString();
    li.append(t, el("span", "tlkind", KIND_LABEL[e.kind]), el("span", "tlagent", e.agent), el("span", "tlsum", entrySentence(e)));
    if (e.isNew) li.append(el("span", "tlnew", "nuevo"));
    return li;
  }

  /** One request at a time, at most one every 500 ms, and only while the tab is drawn. */
  private fetchIfNeeded(sid: string, rev: number): void {
    const fresh = this.loaded && this.loaded.sid === sid && this.loaded.rev === rev && !this.stale;
    if (fresh || this.inflight) return;
    const wait = this.lastStart + MIN_GAP_MS - Date.now();
    if (wait > 0) {
      if (this.timer === null) {
        this.timer = window.setTimeout(() => {
          this.timer = null;
          this.invalidate();
        }, wait);
      }
      return;
    }
    this.inflight = true;
    this.stale = false;
    this.lastStart = Date.now();
    getTimeline(sid)
      .then((v) => {
        this.view = v;
        this.failed = false;
      })
      .catch(() => {
        this.view = null;
        this.failed = true;
      })
      .finally(() => {
        this.loaded = { sid, rev };
        this.inflight = false;
        this.stamp++;
        this.invalidate();
      });
  }
}
