// F10: the animation switches, a per-machine preference (localStorage, the Tauri WebView keeps it). No three here:
// options.ts reads it for its row and the scene subscribes to it. Turning a switch off stills the animation; it never
// hides content. Inertia, flights and events have no switch: reduced motion governs them.

export interface MotionPrefs {
  /** Floating islands, wind, waterfalls and low clouds. */
  world: boolean;
  /** Walking, the «!» and sleeping agents. */
  agents: boolean;
  /** The camera turns by itself after a while without input. */
  autoOrbit: boolean;
}

export const MOTION_DEFAULTS: Readonly<MotionPrefs> = { world: true, agents: true, autoOrbit: false };
const KEYS = ["world", "agents", "autoOrbit"] as const;
const KEY = "ao.motion";

/** JSON from storage; anything unreadable falls back to the defaults, key by key. */
export function parseMotion(raw: string | null | undefined): MotionPrefs {
  let data: unknown = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  const source = data && typeof data === "object" ? data as Record<string, unknown> : {};
  const prefs = { ...MOTION_DEFAULTS };
  for (const key of KEYS) {
    if (typeof source[key] === "boolean") prefs[key] = source[key] as boolean;
  }
  return prefs;
}

/** DEV `?motion=world0,agents0,orbit1`: the named switches, over the defaults, without saving. */
export function parseMotionQuery(raw: string): MotionPrefs {
  const prefs = { ...MOTION_DEFAULTS };
  const names: Record<string, keyof MotionPrefs> = { world: "world", agents: "agents", orbit: "autoOrbit" };
  for (const part of raw.split(",")) {
    const match = /^(world|agents|orbit)([01])$/.exec(part.trim());
    if (match) prefs[names[match[1]]] = match[2] === "1";
    else if (part.trim()) console.warn(`movimiento desconocido: ${part}`);
  }
  return prefs;
}

function stored(): MotionPrefs {
  try {
    return parseMotion(window.localStorage.getItem(KEY));
  } catch {
    return { ...MOTION_DEFAULTS };
  }
}

function fromQuery(): MotionPrefs | null {
  if (!import.meta.env.DEV) return null;
  const raw = new URLSearchParams(location.search).get("motion");
  return raw === null ? null : parseMotionQuery(raw);
}

const query = fromQuery();
let current: MotionPrefs = query ?? stored();
const listeners = new Set<(prefs: MotionPrefs) => void>();

export function getMotion(): MotionPrefs {
  return { ...current };
}

/** Saves the switches (in memory when localStorage throws, never with the DEV query) and tells the listeners on change. */
export function setMotion(partial: Partial<MotionPrefs>): void {
  const next = parseMotion(JSON.stringify({ ...current, ...partial }));
  if (!query) {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Without storage the switches live until the window closes.
    }
  }
  if (KEYS.every((key) => next[key] === current[key])) return;
  current = next;
  for (const cb of [...listeners]) cb(getMotion());
}

export function onMotion(cb: (prefs: MotionPrefs) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
