// F9: the sky theme, a per-machine preference (localStorage, the Tauri WebView keeps it). No three here:
// options.ts reads it for its control and the scene subscribes to it.

export type AtmosphereId = "dia" | "atardecer";
export const ATMOSPHERE_IDS: readonly AtmosphereId[] = ["dia", "atardecer"];
const KEY = "ao.atmosphere";

/** Any unknown or missing value is the day theme. */
export function parseAtmosphere(raw: string | null | undefined): AtmosphereId {
  return (ATMOSPHERE_IDS as readonly string[]).includes(raw ?? "") ? raw as AtmosphereId : "dia";
}

function stored(): AtmosphereId {
  try {
    return parseAtmosphere(window.localStorage.getItem(KEY));
  } catch {
    return "dia";
  }
}

function fromQuery(): AtmosphereId | null {
  if (!import.meta.env.DEV) return null;
  const raw = new URLSearchParams(location.search).get("sky");
  if (raw === null) return null;
  if ((ATMOSPHERE_IDS as readonly string[]).includes(raw)) return raw as AtmosphereId;
  console.warn(`cielo desconocido: ${raw}`);
  return "dia";
}

let current: AtmosphereId = fromQuery() ?? stored();
const listeners = new Set<(id: AtmosphereId) => void>();

export function getAtmosphere(): AtmosphereId {
  return current;
}

/** Saves the theme (in memory when localStorage throws) and tells the listeners only when it changed. */
export function setAtmosphere(id: AtmosphereId): void {
  const next = parseAtmosphere(id);
  try {
    window.localStorage.setItem(KEY, next);
  } catch {
    // Without storage the theme lives until the window closes.
  }
  if (next === current) return;
  current = next;
  for (const cb of [...listeners]) cb(next);
}

export function onAtmosphere(cb: (id: AtmosphereId) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
