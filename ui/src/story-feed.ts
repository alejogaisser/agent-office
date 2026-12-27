// Fase 1: the chat's source. It joins what arrives live (`Delta.story`) with what the core remembers
// (`get_story`) per session, without repeating an event (same `seq`). Live events are spoken in a passing box;
// the history goes behind the history button. Every text is a template from `view-models.chatLine`: nothing
// here ever holds text copied from a transcript. The permission line is local: the transcript has no line for
// a permission, so the UI adds it while it runs and does not keep it.
import { getStory } from "./ipc";
import { informs, toolLabel } from "./session-presentation";
import { isShared, type Task } from "./task-place";
import type { SessionView, StoryEvent, StoryView } from "./types";
import { chatLine, hhmm, when, type ChatLine, type WaitDialog } from "./view-models";

const MAX_LOCAL = 50;

/** An hour that is not of today says its day. */
const past = (entries: Local[], now: number): ChatLine[] => entries.map((x) => ({ ...x.line, time: when(x.atMs, now), live: false }));

/** How many events the core keeps of a session (`MAX_ENTRIES` in its story.rs). */
const CORE_KEEPS = 200;

interface Local {
  atMs: number;
  line: ChatLine;
}

/** What an event says, whatever session tells it: a copied session brings the ones of its original at the same hours. */
const saying = (ev: StoryEvent): string =>
  [ev.kind, ev.atMs, "fromAgentId" in ev ? ev.fromAgentId : "agentId" in ev ? ev.agentId : "", "toRole" in ev ? ev.toRole : ev.kind === "messaged" ? ev.toAgentId : ""].join("|");

export class StoryFeed {
  private events = new Map<string, Map<number, StoryEvent>>();
  /** Launches completed so far: `load` tells by it that the history reads differently. */
  private completed = 0;
  private local = new Map<string, Local[]>();
  /** `storyRev` of each session when its history was last fetched; a bigger one means a refetch. */
  private fetched = new Map<string, number>();
  /** Sessions whose history the core did not have when it was asked: it keeps none of one that left while its task goes on. */
  private refused = new Set<string>();
  /** How each session was last seen, to know when it is told again from the start. */
  private seen = new Map<string, { closed: boolean; rev: number }>();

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

  /**
   * Before `push`, the sessions of a delta or a snapshot. The core reads again one that comes back, and numbers its
   * events anew: with the old numbers kept, the new ones would pass for known. What only this window knows stays.
   */
  meet(sessions: Iterable<SessionView>): void {
    for (const s of sessions) {
      const was = this.seen.get(s.id);
      const now = { closed: s.status === "closed", rev: s.storyRev ?? 0 };
      this.seen.set(s.id, now);
      if (was && ((was.closed && !now.closed) || now.rev < was.rev)) this.restart(s.id);
    }
  }

  private restart(id: string): void {
    this.events.delete(id);
    this.fetched.delete(id);
    this.refused.delete(id);
  }

  /** The live line of an event (it is spoken). `tools`: the names of the other tools at hand. */
  say(ev: StoryEvent, s: SessionView, tools: readonly string[] = []): ChatLine {
    return chatLine(ev, s, tools);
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
    if (!view) {
      const news = !this.refused.has(s.id);
      this.refused.add(s.id);
      return news;
    }
    const back = this.refused.delete(s.id);
    // numbered anew while the window was hidden, so no delta told that it came back
    const known = this.events.get(s.id);
    if (view.entries.some((ev) => (known?.get(ev.seq)?.atMs ?? ev.atMs) !== ev.atMs)) this.events.set(s.id, new Map());
    const before = this.events.get(s.id)?.size ?? 0;
    const completed = this.completed;
    this.push(view.entries);
    return (this.events.get(s.id)?.size ?? 0) !== before || this.completed !== completed || back;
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

  /** «Claude pidió permiso»: the local line for a permission wait (one key per permission: a wait may hold several). */
  permissionLine(s: SessionView, d: WaitDialog, holdId: string | null): ChatLine {
    return {
      key: `local:perm:${s.id}:${s.wait?.since ?? 0}:${holdId ?? ""}`,
      sessionId: s.id,
      speakerAgentId: d.speakerAgentId,
      roleKey: d.roleKey,
      speaker: d.speaker,
      text: `${d.speaker}: ${d.text}`,
      time: hhmm(Date.now()),
      live: true,
      asks: true,
    };
  }

  /**
   * What is missing of the history of a closed session: the core has it no more, and this window did not hear it all.
   * Null when nothing is, which is the usual thing for one that worked while the window was open.
   */
  private lost(s: SessionView): "all" | "some" | null {
    const rev = s.storyRev ?? 0;
    if (s.status !== "closed" || !this.refused.has(s.id) || rev === 0) return null;
    const known = this.events.get(s.id);
    if (!known?.size) return "all";
    for (let seq = Math.max(1, rev - CORE_KEEPS + 1); seq <= rev; seq++) if (!known.has(seq)) return "some";
    return null;
  }

  /** Oldest first; at the same millisecond, in the order they were said. Without the events in `told`. */
  private entries(s: SessionView, tools: readonly string[], told?: ReadonlySet<string>): Local[] {
    const story = [...(this.events.get(s.id)?.values() ?? [])].filter((ev) => !told?.has(saying(ev))).map((ev) => ({ atMs: ev.atMs, seq: ev.seq, line: chatLine(ev, s, tools) }));
    const local = (this.local.get(s.id) ?? []).map((l) => ({ atMs: l.atMs, seq: Number.MAX_SAFE_INTEGER, line: l.line }));
    return [...story, ...local].sort((a, b) => a.atMs - b.atMs || a.seq - b.seq);
  }

  /** The history of a session, oldest first, as lines that are not live. */
  lines(s: SessionView, now = Date.now(), tools: readonly string[] = []): ChatLine[] {
    return past(this.entries(s, tools), now);
  }

  /**
   * ADR 0038: the history of all the sessions of a task in one, by hour. Where a stretch has none, a line at its hour
   * says why. A task of one session gives exactly its `lines`.
   */
  taskLines(t: Task, now = Date.now()): ChatLine[] {
    const several = t.sessions.length > 1;
    const all = several || isShared(t) ? gaps(t, (s) => this.lost(s)) : [];
    const told = new Set<string>();
    for (const s of t.sessions) {
      all.push(...this.entries(s, t.toolNames, told));
      if (several) for (const ev of this.events.get(s.id)?.values() ?? []) told.add(saying(ev));
    }
    return past(all.sort((a, b) => a.atMs - b.atMs), now); // stable: the ones of a session at the same millisecond keep their order
  }

  /** Drops what is kept for sessions that left. */
  forget(ids: string[]): void {
    for (const id of ids) {
      this.restart(id);
      this.local.delete(id);
      this.seen.delete(id);
    }
  }
}

/** What the history of a task cannot tell: the legs of a tool without story or of a session that is gone, and what one that closed left untold. */
function gaps(t: Task, lost: (s: SessionView) => "all" | "some" | null): Local[] {
  const here = new Map(t.sessions.map((s) => [s.id, s]));
  const line = (sessionId: string, speaker: string, atMs: number, text: string): Local => ({
    atMs,
    line: { key: `gap:${sessionId}:${atMs}`, sessionId, speakerAgentId: "main", roleKey: "main", speaker, text, time: hhmm(atMs), live: false },
  });
  const legs = t.place.legs.flatMap((l) => {
    const s = here.get(l.sessionId);
    if (s && informs(s, "story")) return [];
    const tool = toolLabel({ tool: { ...l.tool, informs: [] } });
    return [line(l.sessionId, tool, l.startedAt, s ? `${tool} no informa historial` : `${tool} trabajó acá; el detalle no está disponible`)];
  });
  // one without legs: launched by another, or no model answered yet
  const rest = t.sessions.filter((s) => !informs(s, "story") && !t.place.legs.some((l) => l.sessionId === s.id));
  const cut = t.sessions.flatMap((s) => {
    const what = informs(s, "story") ? lost(s) : null;
    if (what === null) return [];
    const text = `${what === "all" ? `Sin historial de ${toolLabel(s)}` : `Historial incompleto de ${toolLabel(s)}`}: esa sesión ya se cerró`;
    return [line(s.id, toolLabel(s), t.place.legs.find((l) => l.sessionId === s.id)?.startedAt ?? s.startedAt, text)];
  });
  return [...legs, ...rest.map((s) => line(s.id, toolLabel(s), s.startedAt, `${toolLabel(s)} no informa historial`)), ...cut];
}
