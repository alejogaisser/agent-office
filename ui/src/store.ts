import { groupProjects, pickTask, projectKey, type Project } from "./project-view";
import { informs, isWorking } from "./session-presentation";
import { groupTasks, type Task } from "./task-place";
import type { AgentView, Delta, Handoff, PlaceView, SessionView, Snapshot } from "./types";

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
  /** ADR 0038: the tasks as the core sent them; empty with a core that has none. */
  private places = new Map<string, PlaceView>();
  /** The task on screen (`Task.id`). */
  selectedTaskId: string | null = null;
  private grouped: Map<string, Task> | null = null;
  /** The session in the middle of the world on screen: it stays there while that world is open. */
  private middle: { taskId: string; sessionId: string } | null = null;
  /** The start seen first of each project and task: the order of the arrows and of the list stays while the app is open. */
  private readonly firstSeen = new Map<string, number>();
  /** The tasks looked at, the last one at the end. */
  private readonly viewed: string[] = [];
  private loaded = false;
  /** The person picked a task. Until then, the first snapshot picks again: a delta may arrive before it. */
  private picked = false;
  /** Who waits for the user, oldest first. main.ts puts the panel's, which also has what the hook holds. */
  waits: () => SessionView[] = () => this.waitingForUser();
  /** Handoffs of the delta being processed; cleared when the window is hidden. */
  pendingHandoffs: Handoff[] = [];
  error: string | null = null;

  load(snap: Snapshot): void {
    const was = this.selectedTask();
    this.sessions.clear();
    for (const s of snap.sessions) this.sessions.set(s.id, s);
    this.places = new Map((snap.places ?? []).map((p) => [p.id, p]));
    this.error = snap.error;
    if (!this.loaded) {
      this.loaded = true;
      // what a delta showed before was only a part of the sessions
      this.firstSeen.clear();
      if (!this.picked) {
        this.viewed.length = 0;
        this.selectedTaskId = null;
        this.middle = null;
        this.grouped = null;
        this.regroup(null);
        return;
      }
    }
    this.regroup(was);
  }

  /** Every task with a session, by id. A session without one is its own. */
  tasks(): ReadonlyMap<string, Task> {
    return (this.grouped ??= groupTasks(this.sessions.values(), this.places, this.middle));
  }

  selectedTask(): Task | null {
    return this.tasks().get(this.selectedTaskId ?? "") ?? null;
  }

  /** The task a session is in, launched ones included. */
  taskOf(sessionId: string): Task | undefined {
    return [...this.tasks().values()].find((t) => t.sessions.some((s) => s.id === sessionId));
  }

  /** The tasks by project, oldest first. */
  projects(): Project[] {
    const list = groupProjects(this.tasks().values(), this.firstSeen);
    for (const p of list) {
      this.firstSeen.set(p.id, p.startedAt);
      for (const t of p.tasks) if (!this.firstSeen.has(t.id)) this.firstSeen.set(t.id, t.place.startedAt);
    }
    return list;
  }

  /** The task that a project opens on; without one, the one to open among all of them. */
  openIn(projectId: string | null = null): string | null {
    const projects = this.projects();
    const tasks = projectId === null ? projects.flatMap((p) => p.tasks) : (projects.find((p) => p.id === projectId)?.tasks ?? []);
    return pickTask(tasks, this.waits(), this.lastViewed(tasks))?.id ?? null;
  }

  /** Of `among`, the one looked at last. */
  private lastViewed(among: readonly Task[]): string | undefined {
    for (let i = this.viewed.length - 1; i >= 0; i--) if (among.some((t) => t.id === this.viewed[i])) return this.viewed[i];
    return undefined;
  }

  select(taskId: string): void {
    if (!this.tasks().has(taskId)) return;
    this.picked = true;
    if (taskId === this.selectedTaskId) return;
    this.selectedTaskId = taskId;
    this.keepMiddle();
  }

  private keepMiddle(): void {
    const t = this.selectedTask();
    this.middle = t && { taskId: t.id, sessionId: t.center.id };
    if (!t || this.viewed.at(-1) === t.id) return;
    const at = this.viewed.indexOf(t.id);
    if (at >= 0) this.viewed.splice(at, 1);
    this.viewed.push(t.id);
  }

  /**
   * After the data changed: the screen stays in its task. If that one is gone, it follows its sessions to another; if
   * they are gone too, another of its project opens, and with none left, one of any.
   */
  private regroup(was: Task | null): void {
    this.grouped = null;
    if (!this.selectedTask()) {
      const moved = was ? [was.holder, ...was.sessions].map((s) => this.taskOf(s.id)).find((t) => t !== undefined) : undefined;
      this.selectedTaskId = moved?.id ?? (was && this.openIn(projectKey(was))) ?? this.openIn();
    }
    this.keepMiddle();
    this.projects(); // the starts are seen before a session leaves
  }

  /** Sessions that wait on a question or a permission, longest wait first; only of tools that inform waits. */
  waitingForUser(): SessionView[] {
    return [...this.sessions.values()]
      .filter((s) => s.wait && s.wait.reason !== "finished" && s.status !== "closed" && informs(s, "waits"))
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
      (s) => !s.stale && s.status !== "closed" && s.wait?.reason !== "finished" && (isWorking(s) || s.wait),
    );
    return [...live, ...this.pausedOrDone()];
  }

  /** Newest first. */
  sorted(): SessionView[] {
    return [...this.sessions.values()].sort(
      (a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id),
    );
  }

  /** The session that has the task on screen now. Not who asked for a permission: see `waitOf`. */
  selected(): SessionView | null {
    return this.selectedTask()?.holder ?? null;
  }

  apply(d: Delta): Changes {
    const ch: Changes = {
      sessions: new Set(),
      agents: new Map(),
      removedAgents: new Map(),
      removedSessions: new Set(),
      structural: false,
    };
    const was = this.selectedTask();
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
    // what goes away first: the same delta may bring another task in its place
    for (const id of d.placesRemoved ?? []) this.places.delete(id);
    for (const p of d.placesUpserted ?? []) this.places.set(p.id, p);
    this.regroup(was);
    this.pendingHandoffs = d.handoffs ?? [];
    return ch;
  }

  agent(sid: string, aid: string): AgentView | undefined {
    return this.sessions.get(sid)?.agents.find((a) => a.id === aid);
  }
}
