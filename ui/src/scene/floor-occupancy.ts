import type { AgentView, SessionView, TeamSpec } from "../types";

function isPresentSubagent(agent: AgentView): boolean {
  return agent.id !== "main" && agent.activity !== "done" && agent.role.team !== null;
}

export function mainOccupiesFloor(session: SessionView, teamKey: string): boolean {
  return session.agents.some((agent) => isPresentSubagent(agent) && agent.role.team === teamKey)
    || (teamKey === "general" && !session.agents.some(isPresentSubagent));
}

export function floorHasAgents(session: SessionView, team: TeamSpec): boolean {
  const rooms = team.plan.cells;
  const hasOther = rooms.some(({ key }) => key === team.key + "-other");
  return session.agents.some((agent) => {
    if (agent.id === "main") return mainOccupiesFloor(session, team.key);
    return isPresentSubagent(agent) && agent.role.team === team.key
      && (hasOther || rooms.some(({ key }) => key === agent.role.room));
  });
}
