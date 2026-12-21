import type { Delta, SessionView, Snapshot } from "./types";

// B1 carries Codex to the client. B2 enables its presentation.
const isCodexId = (id: string): boolean => id.startsWith("codex:");
const isCodex = (session: SessionView): boolean => session.provider === "codex" || isCodexId(session.id);

export function visibleSnapshot(snapshot: Snapshot): Snapshot {
  return { ...snapshot, sessions: snapshot.sessions.filter((session) => !isCodex(session)) };
}

export function visibleDelta(delta: Delta): Delta | null {
  const sessionsUpserted = delta.sessionsUpserted.filter((session) => !isCodex(session));
  const sessionsRemoved = delta.sessionsRemoved.filter((id) => !isCodexId(id));
  const agentsUpserted = delta.agentsUpserted.filter(([id]) => !isCodexId(id));
  const agentsRemoved = delta.agentsRemoved.filter(([id]) => !isCodexId(id));
  if (!sessionsUpserted.length && !sessionsRemoved.length && !agentsUpserted.length &&
      !agentsRemoved.length && !delta.spawned.length && !delta.handoffs?.length &&
      !delta.reports?.length && !delta.story?.length) {
    return null;
  }
  return { ...delta, sessionsUpserted, sessionsRemoved, agentsUpserted, agentsRemoved };
}
