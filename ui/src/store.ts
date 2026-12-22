import { providerOf } from "./session-presentation";
import type { AgentView, Delta, Handoff, SessionView, Snapshot } from "./types";

export interface Changes {
  /** Sessions whose header or agents changed. */
  sessions: Set<string>;
  /** Changed agent ids per session. */
  agents: Map<string, Set<string>>;
  removedAgents: Map<string, Set<string>>;
  removedSessions: Set<string>;
  /** True when sessions were added or removed (sidebar needs a rebuild). */
  structural: boolean;
}

export class Store {
  sessions = new Map<string, SessionView>();
  selectedId: string | null = null;
  /** Handoffs of the delta being processed; cleared when the window is hidden. */
  pendingHandoffs: Handoff[] = [];
  error: string | null = null;

  load(snap: Snapshot): void {
    this.sessions.clear();
    for (const s of snap.sessions) this.sessions.set(s.id, s);
    this.error = snap.error;
    if (!this.selectedId || !this.sessions.has(this.selectedId)) this.selectedId = this.defaultId();
  }

  select(id: string): void {
    if (this.sessions.has(id)) this.selectedId = id;
  }

  /** Sessions that wait on a question or a permission, longest wait first. Claude only (N8B-B2): there is nothing to answer in Codex. */
  waitingForUser(): SessionView[] {
    return [...this.sessions.values()]
      .filter((s) => s.wait && s.wait.reason !== "finished" && s.status !== "closed" && providerOf(s) !== "codex")
      .sort((a, b) => a.wait!.since - b.wait!.since || a.id.localeCompare(b.id));
  }

  /** «Pausa»: Main finished its turn and nothing runs (the selector's paused slot). */
  pausedOrDone(): SessionView[] {
    return [...this.sessions.values()]
      .filter((s) => s.wait?.reason === "finished" && s.status !== "closed" && !s.stale)
      .sort((a, b) => a.wait!.since - b.wait!.since || a.id.localeCompare(b.id));
  }

  /** What the session selector can show: working or waiting sessions, then the paused ones. Never old or closed. */
  listed(): SessionView[] {
    const live = this.sorted().filter(
      (s) => !s.stale && s.status !== "closed" && s.wait?.reason !== "finished" && (s.status === "working" || s.wait),
    );
    return [...live, ...this.pausedOrDone()];
  }

  /** The session the world shows by default: the one that works, then one that waits, else the latest. */
  private defaultId(): string | null {
    const all = [...this.sessions.values()].filter((s) => s.status !== "closed");
    const latest = (a: SessionView, b: SessionView): number => b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id);
    const pick = (f: (s: SessionView) => boolean): SessionView | undefined => all.filter(f).sort(latest)[0];
    const chosen =
      pick((s) => s.status === "working" && !s.stale) ??
      pick((s) => !!s.wait && s.wait.reason !== "finished") ??
      pick((s) => !s.stale) ??
      [...all].sort(latest)[0];
    return chosen?.id ?? null;
  }

  /** Newest first. */
  sorted(): SessionView[] {
    return [...this.sessions.values()].sort(
      (a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id),
    );
  }

  selected(): SessionView | null {
    return this.selectedId ? (this.sessions.get(this.selectedId) ?? null) : null;
  }

  apply(d: Delta): Changes {
    const ch: Changes = {
      sessions: new Set(),
      agents: new Map(),
      removedAgents: new Map(),
      removedSessions: new Set(),
      structural: false,
    };
    for (const id of d.sessionsRemoved) {
      if (this.sessions.delete(id)) {
        ch.removedSessions.add(id);
        ch.structural = true;
      }
    }
    for (const h of d.sessionsUpserted) {
      const prev = this.sessions.get(h.id);
      if (!prev) ch.structural = true;
      this.sessions.set(h.id, { ...h, agents: prev ? prev.agents : [] });
      ch.sessions.add(h.id);
    }
    for (const [sid, a] of d.agentsUpserted) {
      const s = this.sessions.get(sid);
      if (!s) continue;
      const i = s.agents.findIndex((x) => x.id === a.id);
      if (i >= 0) s.agents[i] = a;
      else s.agents.push(a);
      ch.sessions.add(sid);
      let set = ch.agents.get(sid);
      if (!set) ch.agents.set(sid, (set = new Set()));
      set.add(a.id);
    }
    for (const [sid, aid] of d.agentsRemoved) {
      const s = this.sessions.get(sid);
      if (!s) continue;
      s.agents = s.agents.filter((x) => x.id !== aid);
      ch.sessions.add(sid);
      let set = ch.removedAgents.get(sid);
      if (!set) ch.removedAgents.set(sid, (set = new Set()));
      set.add(aid);
    }
    if (!this.selectedId || !this.sessions.has(this.selectedId)) this.selectedId = this.defaultId();
    this.pendingHandoffs = d.handoffs ?? [];
    return ch;
  }

  agent(sid: string, aid: string): AgentView | undefined {
    return this.sessions.get(sid)?.agents.find((a) => a.id === aid);
  }
}
