import type { Task } from "./task-place";
import type { ProjectView, SessionView } from "./types";

export interface SessionName {
  title: string;
  detail: string;
}

const startTime = new Intl.DateTimeFormat("es-AR", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function clean(value: string | null | undefined): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (!/^(?:file:\/\/|[a-z]:[/\\]|[/\\]{1,2}|\.\.?[/\\])/i.test(text)) return text;
  return text.replace(/[/\\]+$/, "").split(/[/\\]/).pop()?.replace(/^[a-z]:$/i, "") ?? "";
}

// codex: The legacy title can contain a prompt. Use the explicit name or the project.
export function sessionName(s: SessionView): SessionName {
  const name = clean(s.displayName);
  const project = clean(s.project);
  return {
    title: name || project || "Sesión sin nombre",
    detail: name && project && name.toLocaleLowerCase() !== project.toLocaleLowerCase() ? project : "",
  };
}

export function sessionNames(sessions: Iterable<SessionView>): Map<string, SessionName> {
  const names = new Map<string, SessionName>();
  const unnamed = new Map<string, SessionView[]>();
  for (const session of sessions) {
    const name = sessionName(session);
    names.set(session.id, name);
    if (clean(session.displayName)) continue;
    const key = name.title.toLocaleLowerCase();
    const group = unnamed.get(key);
    if (group) group.push(session);
    else unnamed.set(key, [session]);
  }
  for (const group of unnamed.values()) {
    if (group.length < 2) continue;
    const times = new Map<string, SessionView[]>();
    for (const session of group) {
      const at = Number.isFinite(new Date(session.startedAt).getTime()) ? startTime.format(session.startedAt) : "sin hora";
      const peers = times.get(at);
      if (peers) peers.push(session);
      else times.set(at, [session]);
    }
    for (const [at, peers] of times) {
      peers.sort((a, b) => a.id.localeCompare(b.id));
      peers.forEach((session, index) => {
        const suffix = peers.length > 1 ? ` · ${index + 1}` : "";
        names.get(session.id)!.detail = `Inicio ${at}${suffix}`;
      });
    }
  }
  return names;
}

/** ADR 0038: a task is named after the folder of its worktree; without one, after its session, as always. */
export function taskNames(tasks: Iterable<Task>): Map<string, SessionName> {
  const names = new Map<string, SessionName>();
  const bySession = new Map<string, string>();
  const alone: SessionView[] = [];
  for (const t of tasks) {
    const title = clean(t.place.name);
    if (title) {
      const project = clean(t.place.project?.name);
      names.set(t.id, { title, detail: project.toLocaleLowerCase() === title.toLocaleLowerCase() ? "" : project });
    } else {
      alone.push(t.center);
      bySession.set(t.center.id, t.id);
    }
  }
  for (const [session, name] of sessionNames(alone)) names.set(bySession.get(session)!, name);
  return names;
}

export interface ProjectName {
  name: string;
  /** «orca-prueba», «dev · 2»: what tells it apart from another one with its name; `""` when none has it. */
  suffix: string;
}

/**
 * Two projects with one name take the folder above; if that repeats too, «· 2» for the later ones. In the order given:
 * the first one seen keeps the shorter name.
 */
export function projectNames(projects: Iterable<{ id: string; info: ProjectView }>): Map<string, ProjectName> {
  const list = [...projects].map(({ id, info }) => ({ id, name: clean(info.name) || "Proyecto sin nombre", hint: clean(info.hint) }));
  const count = new Map<string, number>();
  for (const p of list) count.set(p.name.toLocaleLowerCase(), (count.get(p.name.toLocaleLowerCase()) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(list.map((p) => {
    if (count.get(p.name.toLocaleLowerCase())! < 2) return [p.id, { name: p.name, suffix: "" }];
    const key = `${p.name}\n${p.hint}`.toLocaleLowerCase();
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    return [p.id, { name: p.name, suffix: [p.hint, nth > 1 ? String(nth) : ""].filter(Boolean).join(" · ") }];
  }));
}
