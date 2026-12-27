// ADR 0055: the list of «Esperan», with every session that waits for the user, of all the projects, and which one is the
// next. Pure: no state, no DOM, no IPC. The waits come as `Panel.cards()` gives them: one per session, oldest first, the
// permissions that the hook holds included.
//
// A row is made only of names of session-name.ts, the tool, the kind of wait and hours: never the title of a session, what
// it asks, a command nor a path.
import { projectKey, type Project } from "./project-view";
import { STATE_MARK, STATE_TEXT } from "./session-edges";
import { projectNames, taskNames } from "./session-name";
import { informs, toolLabel } from "./session-presentation";
import { sessionState, type Task } from "./task-place";
import type { SessionView } from "./types";
import { clock, when, type WaitListModel, type WaitRowModel } from "./view-models";

const same = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** «Codex y OpenCode no avisan si esperan.»: the tools at work whose waits nobody knows of; null without any. */
function silentTools(tasks: readonly Task[]): string | null {
  const silent = tasks.flatMap((t) => t.sessions).filter((s) => sessionState(s) === "working" && !informs(s, "waits"));
  const names = [...new Set(silent.map(toolLabel))].sort((a, b) => a.localeCompare(b));
  if (names.length === 0) return null;
  return `${new Intl.ListFormat("es", { type: "conjunction" }).format(names)} ${names.length === 1 ? "no avisa si espera" : "no avisan si esperan"}.`;
}

/** The rows, one per session; null when nobody waits. `onScreen`: the session whose request the dialog shows. */
export function waitList(projects: readonly Project[], waits: readonly SessionView[], onScreen: string | null, now: number): WaitListModel | null {
  const all = projects.flatMap((p) => p.tasks);
  const names = taskNames(all);
  const called = projectNames(projects.flatMap((p) => (p.info ? [{ id: p.id, info: p.info }] : []))); // as the arrows do
  const found = waits.flatMap((s) => {
    const t = all.find((x) => x.sessions.some((y) => y.id === s.id));
    const state = s.wait?.reason;
    if (!t || (state !== "permission" && state !== "question")) return [];
    const { title, detail } = names.get(t.id)!;
    const project = called.get(projectKey(t));
    // «proyecto · tarea», or the name of the session without a project
    const suffix = project
      ? [project.suffix, ...[title, detail].filter((x) => !same(x, project.name))]
      : [detail];
    return [{ s, state, name: project?.name ?? title, suffix: suffix.filter(Boolean).join(" · "), tool: toolLabel(s) }];
  });
  // the ones that read the same (two sessions of a task) say when each one started; and if that is the same too, a number
  const twins = (): (typeof found)[] => {
    const groups = new Map<string, typeof found>();
    for (const r of found) {
      const said = `${r.name}\n${r.suffix}\n${r.tool}`.toLocaleLowerCase();
      groups.set(said, [...(groups.get(said) ?? []), r]);
    }
    return [...groups.values()].filter((group) => group.length > 1);
  };
  const add = (r: (typeof found)[number], what: string): void => { r.suffix = [r.suffix, what].filter(Boolean).join(" · "); };
  for (const group of twins()) {
    if (new Set(group.map((r) => when(r.s.startedAt, now))).size > 1) for (const r of group) add(r, `inicio ${when(r.s.startedAt, now)}`);
  }
  for (const group of twins()) {
    group.sort((a, b) => a.s.startedAt - b.s.startedAt || a.s.id.localeCompare(b.s.id)).forEach((r, i) => add(r, String(i + 1)));
  }
  if (found.length === 0) return null;
  const rows = found.map(({ s, state, name, suffix, tool }): WaitRowModel => {
    const waited = now - s.wait!.since;
    const time = clock(waited).replaceAll(" ", "\u00A0"); // «12 m» stays in one line
    const hint = [name, suffix].filter(Boolean).join(" · ");
    return {
      sessionId: s.id, state, mark: STATE_MARK[state], name, suffix, hint, selected: s.id === onScreen,
      meta: `${STATE_TEXT[state]} · ${tool} · ${time}`,
      aria: `${hint}: ${STATE_TEXT[state]}, ${tool}, ${waited < 60_000 ? "recién" : `hace ${time}`}`,
    };
  });
  return { rows, blink: rows.some((r) => !r.selected), silent: silentTools(all) };
}

/**
 * The session after the one the user is at, around the list; the oldest when that one does not wait. `went` is the last
 * one gone to, while what came on screen for it is still there: it may be another request of its task (`waitOf`), and
 * counting from that one would never get past the two.
 */
export function nextWait(waits: readonly SessionView[], went: string | null, onScreen: string | null): string | null {
  const at = waits.findIndex((s) => s.id === went);
  const from = at >= 0 ? at : waits.findIndex((s) => s.id === onScreen);
  return waits[(from + 1) % waits.length]?.id ?? null;
}
