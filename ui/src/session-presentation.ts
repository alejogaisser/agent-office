// N8B-B2: which tool a session belongs to. `provider` is the only thing the UI asks (never the id's prefix);
// without it, or with an unknown value, the session is Claude's.
export type Provider = "claude" | "codex";

export const providerOf = (s: { provider?: string }): Provider => (s.provider === "codex" ? "codex" : "claude");

export const providerLabel = (p: Provider): string => (p === "codex" ? "Codex" : "Claude");
