// ADR 0039: what the UI knows about the tool of a session comes from `SessionView.tool`: the name to show and the list
// of what it informs. Nothing here asks which tool it is (never the id's prefix, never the name).
import type { Capability, SessionView } from "./types";

/** A session without `tool`: nobody is assumed. */
const UNKNOWN_TOOL = "Herramienta sin identificar";

export const toolLabel = (s: Partial<Pick<SessionView, "tool">>): string => s.tool?.label.trim() || UNKNOWN_TOOL;

/**
 * Whether the session's tool informs `what`. Without `tool` (a core that does not send it yet) nothing is known, so
 * nothing the core does send is hidden: a pending permission must never disappear.
 */
export const informs = (s: Partial<Pick<SessionView, "tool">>, what: Capability): boolean =>
  s.tool ? s.tool.informs.includes(what) : true;

/** «trabajando» is only said of a tool that informs its state. */
export const isWorking = (s: Partial<Pick<SessionView, "tool">> & Pick<SessionView, "status">): boolean =>
  s.status === "working" && informs(s, "status");
