import { WORKING, type AgentView, type SessionView, type TeamSpec } from "../types";

function isPresentSubagent(agent: AgentView): boolean {
  return agent.id !== "main" && agent.activity !== "done" && agent.role.team !== null;
}

export function mainOccupiesFloor(session: SessionView, teamKey: string): boolean {
  return session.agents.some((agent) => isPresentSubagent(agent) && agent.role.team === teamKey)
    || (teamKey === "general" && !session.agents.some(isPresentSubagent));
}

export function floorCounts(session: SessionView, team: TeamSpec): { working: number; present: number } {
  const rooms = team.plan.cells;
  const hasOther = rooms.some(({ key }) => key === team.key + "-other");
  const mainHere = mainOccupiesFloor(session, team.key);
  let present = 0;
  let working = 0;
  for (const agent of session.agents) {
    const occupiesFloor = agent.id === "main" ? mainHere
      : isPresentSubagent(agent) && agent.role.team === team.key
        && (hasOther || rooms.some(({ key }) => key === agent.role.room));
    if (!occupiesFloor) continue;
    present++;
    if (WORKING.has(agent.activity)) working++;
  }
  return { working, present };
}
