// Fase 1: the chat's source. It joins what arrives live (`Delta.story`) with what the core remembers
// (`get_story`) per session, without repeating an event (same `seq`). Live events are spoken in a passing box;
// the history goes behind the history button. Every text is a template from `view-models.chatLine`: nothing
// here ever holds text copied from a transcript. The permission line is local: the transcript has no line for
// a permission, so the UI adds it while it runs and does not keep it.
import { getStory } from "./ipc";
import type { SessionView, StoryEvent, StoryView } from "./types";
import { chatLine, hhmm, permissionText, type ChatLine } from "./view-models";

const MAX_LOCAL = 50;

interface Local {
  atMs: number;
  line: ChatLine;
}

export class StoryFeed {
  private events = new Map<string, Map<number, StoryEvent>>();
  private local = new Map<string, Local[]>();
  /** `storyRev` of each session when its history was last fetched; a bigger one means a refetch. */
  private fetched = new Map<string, number>();

  constructor(private fetch: (sessionId: string) => Promise<StoryView | null> = getStory) {}

  /** Live events from a delta; returns the ones not seen before, oldest first. */
  push(events: StoryEvent[] | undefined): StoryEvent[] {
    const fresh: StoryEvent[] = [];
    for (const ev of events ?? []) {
      let bySeq = this.events.get(ev.sessionId);
      if (!bySeq) this.events.set(ev.sessionId, (bySeq = new Map()));
      if (bySeq.has(ev.seq)) continue;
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
    this.push(view.entries);
    return (this.events.get(s.id)?.size ?? 0) !== before;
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

  /** The history of a session, oldest first, as lines that are not live. */
  lines(s: SessionView): ChatLine[] {
    const story = [...(this.events.get(s.id)?.values() ?? [])].map((ev) => ({ atMs: ev.atMs, seq: ev.seq, line: chatLine(ev, s) }));
    const local = (this.local.get(s.id) ?? []).map((l) => ({ atMs: l.atMs, seq: Number.MAX_SAFE_INTEGER, line: l.line }));
    return [...story, ...local]
      .sort((a, b) => a.atMs - b.atMs || a.seq - b.seq)
      .map((x) => ({ ...x.line, live: false }));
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
