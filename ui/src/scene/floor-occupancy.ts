import type { SessionView, TeamSpec } from "../types";

export function floorHasAgents(session: SessionView, team: TeamSpec): boolean {
  const rooms = team.plan.cells;
  const hasOther = rooms.some(({ key }) => key === team.key + "-other");
  return session.agents.some((agent) => {
    if (agent.id === "main") return session.activeTeams.includes(team.key);
    return agent.activity !== "done" && agent.role.team === team.key
      && (hasOther || rooms.some(({ key }) => key === agent.role.room));
  });
}
