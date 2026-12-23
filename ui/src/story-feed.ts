// Fase 1: the chat's source. It joins what arrives live (`Delta.story`) with what the core remembers
// (`get_story`) per session, without repeating an event (same `seq`). Live events are spoken in a passing box;
// the history goes behind the history button. Every text is a template from `view-models.chatLine`: nothing
// here ever holds text copied from a transcript. The permission line is local: the transcript has no line for
// a permission, so the UI adds it while it runs and does not keep it.
import { getStory } from "./ipc";
import { informs, toolLabel } from "./session-presentation";
import { isShared, type Task } from "./task-place";
import type { SessionView, StoryEvent, StoryView } from "./types";
import { chatLine, hhmm, permissionText, type ChatLine } from "./view-models";

const MAX_LOCAL = 50;

const past = (entries: Local[]): ChatLine[] => entries.map((x) => ({ ...x.line, live: false }));

interface Local {
  atMs: number;
  line: ChatLine;
}

/** What an event says, whatever session tells it: a copied session brings the ones of its original at the same hours. */
const saying = (ev: StoryEvent): string =>
  [ev.kind, ev.atMs, "fromAgentId" in ev ? ev.fromAgentId : "agentId" in ev ? ev.agentId : "", "toRole" in ev ? ev.toRole : ""].join("|");

export class StoryFeed {
  private events = new Map<string, Map<number, StoryEvent>>();
  /** Launches completed so far: `load` tells by it that the history reads differently. */
  private completed = 0;
  private local = new Map<string, Local[]>();
  /** `storyRev` of each session when its history was last fetched; a bigger one means a refetch. */
  private fetched = new Map<string, number>();

  constructor(private fetch: (sessionId: string) => Promise<StoryView | null> = getStory) {}

  /**
   * Live events from a delta; returns the ones not seen before, oldest first. A launch already seen without its agent
   * is completed in place when it comes again naming it: the history then calls it by its title.
   */
  push(events: StoryEvent[] | undefined): StoryEvent[] {
    const fresh: StoryEvent[] = [];
    for (const ev of events ?? []) {
      let bySeq = this.events.get(ev.sessionId);
      if (!bySeq) this.events.set(ev.sessionId, (bySeq = new Map()));
      const seen = bySeq.get(ev.seq);
      if (seen) {
        if (seen.kind === "delegated" && !seen.toAgentId && ev.kind === "delegated" && ev.toAgentId) {
          bySeq.set(ev.seq, ev);
          this.completed++;
        }
        continue;
      }
      bySeq.set(ev.seq, ev);
      fresh.push(ev);
    }
    return fresh.sort((a, b) => a.seq - b.seq);
  }

  /** The live line of an event (it is spoken). */
  say(ev: StoryEvent, s: SessionView): ChatLine {
    return chatLine(ev, s);
  }

  /** Fetches the core's history when the session has a newer `storyRev` than the last fetch. True if it changed. */
  async load(s: SessionView, force = false): Promise<boolean> {
    const rev = s.storyRev ?? 0;
    if (!force && this.fetched.has(s.id) && (this.fetched.get(s.id) ?? 0) >= rev) return false;
    let view: StoryView | null = null;
    try {
      view = await this.fetch(s.id);
    } catch {
      return false;
    }
    this.fetched.set(s.id, rev);
    if (!view) return false;
    const before = this.events.get(s.id)?.size ?? 0;
    const completed = this.completed;
    this.push(view.entries);
    return (this.events.get(s.id)?.size ?? 0) !== before || this.completed !== completed;
  }

  /** Forget what was fetched (the window came back after being hidden: deltas were dropped meanwhile). */
  invalidate(): void {
    this.fetched.clear();
  }

  /** A line that only this window knows (permission asked, dismiss refused). Kept in memory for the history. */
  addLocal(sessionId: string, line: ChatLine): ChatLine {
    const list = this.local.get(sessionId) ?? [];
    if (list.some((l) => l.line.key === line.key)) return line;
    list.push({ atMs: Date.now(), line });
    while (list.length > MAX_LOCAL) list.shift();
    this.local.set(sessionId, list);
    return line;
  }

  /** «Claude pidió permiso»: the local line for a permission wait (key is stable per wait). */
  permissionLine(s: SessionView, speakerAgentId: string, speaker: string, roleKey: string): ChatLine {
    const tool = s.waitDetail?.kind === "tool" ? s.waitDetail.tool : null;
    const text = `${speaker}: ${permissionText(`${s.id}:${s.wait?.since ?? 0}`, tool)}`;
    return {
      key: `local:perm:${s.id}:${s.wait?.since ?? 0}`,
      sessionId: s.id,
      speakerAgentId,
      roleKey,
      speaker,
      text,
      time: hhmm(Date.now()),
      live: true,
    };
  }

  /** Oldest first; at the same millisecond, in the order they were said. Without the events in `told`. */
  private entries(s: SessionView, told?: ReadonlySet<string>): Local[] {
    const story = [...(this.events.get(s.id)?.values() ?? [])].filter((ev) => !told?.has(saying(ev))).map((ev) => ({ atMs: ev.atMs, seq: ev.seq, line: chatLine(ev, s) }));
    const local = (this.local.get(s.id) ?? []).map((l) => ({ atMs: l.atMs, seq: Number.MAX_SAFE_INTEGER, line: l.line }));
    return [...story, ...local].sort((a, b) => a.atMs - b.atMs || a.seq - b.seq);
  }

  /** The history of a session, oldest first, as lines that are not live. */
  lines(s: SessionView): ChatLine[] {
    return past(this.entries(s));
  }

  /**
   * ADR 0038: the history of all the sessions of a task in one, by hour. Where a stretch has none, a line at its hour
   * says why. A task of one session gives exactly its `lines`.
   */
  taskLines(t: Task): ChatLine[] {
    const several = t.sessions.length > 1;
    const all = several || isShared(t) ? gaps(t) : [];
    const told = new Set<string>();
    for (const s of t.sessions) {
      all.push(...this.entries(s, told));
      if (several) for (const ev of this.events.get(s.id)?.values() ?? []) told.add(saying(ev));
    }
    return past(all.sort((a, b) => a.atMs - b.atMs)); // stable: the ones of a session at the same millisecond keep their order
  }

  /** Drops what is kept for sessions that left. */
  forget(ids: string[]): void {
    for (const id of ids) {
      this.events.delete(id);
      this.local.delete(id);
      this.fetched.delete(id);
    }
  }
}

/** What the history of a task cannot tell: the legs of a tool without story, and of a session that is not here any more. */
function gaps(t: Task): Local[] {
  const here = new Map(t.sessions.map((s) => [s.id, s]));
  const line = (sessionId: string, speaker: string, atMs: number, text: string): Local => ({
    atMs,
    line: { key: `gap:${sessionId}:${atMs}`, sessionId, speakerAgentId: "main", roleKey: "main", speaker, text, time: hhmm(atMs), live: false },
  });
  const legs = t.place.legs.flatMap((l) => {
    const s = here.get(l.sessionId);
    if (s && informs(s, "story")) return [];
    const tool = toolLabel({ tool: { ...l.tool, informs: [] } });
    return [line(l.sessionId, tool, l.startedAt, s ? `${tool} no informa historial` : `Sin historial de ${tool}: esa sesión ya no está`)];
  });
  // one without legs: launched by another, or no model answered yet
  const rest = t.sessions.filter((s) => !informs(s, "story") && !t.place.legs.some((l) => l.sessionId === s.id));
  return [...legs, ...rest.map((s) => line(s.id, toolLabel(s), s.startedAt, `${toolLabel(s)} no informa historial`))];
}
