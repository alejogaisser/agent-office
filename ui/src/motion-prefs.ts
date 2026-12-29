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

// ADR 0058: what dragging with the left button does, also kept on this computer. Apart from the switches, so that a broken value
// of one never touches the other.

export type DragAction = "move" | "turn";
const DRAG_KEY = "ao.drag";

/** Null when nothing was kept, or it cannot be read: then it moves, and nobody has used the camera here yet. */
export function parseDrag(raw: string | null | undefined): DragAction | null {
  return raw === "move" || raw === "turn" ? raw : null;
}

function storedDrag(): DragAction | null {
  try {
    return parseDrag(window.localStorage.getItem(DRAG_KEY));
  } catch {
    return null;
  }
}

let drag = storedDrag();
const dragListeners = new Set<() => void>();

export const getDrag = (): DragAction => drag ?? "move";

/** Whether it was chosen, or used once: the hint of the gestures is for who has done neither. */
export const dragKnown = (): boolean => drag !== null;

/** Saves it (in memory when localStorage throws) and tells the listeners on change. */
export function setDrag(next: DragAction): void {
  if (next === drag) return;
  drag = next;
  try {
    window.localStorage.setItem(DRAG_KEY, next);
  } catch {
    // Without storage it lives until the window closes.
  }
  for (const cb of [...dragListeners]) cb();
}

export function onDrag(cb: () => void): () => void {
  dragListeners.add(cb);
  return () => dragListeners.delete(cb);
}

// ADR 0058: what the wheel and the two fingers do, for the mouse whose wheel is taken for a touchpad. In a key of its own too; it is
// read with every event, so nobody has to be told.

export type WheelAction = "auto" | "zoom";
const WHEEL_KEY = "ao.wheel";

export const parseWheel = (raw: string | null | undefined): WheelAction => raw === "zoom" ? "zoom" : "auto";

function storedWheel(): WheelAction {
  try {
    return parseWheel(window.localStorage.getItem(WHEEL_KEY));
  } catch {
    return "auto";
  }
}

let wheel = storedWheel();

export const getWheel = (): WheelAction => wheel;

/** Saves it (in memory when localStorage throws). */
export function setWheel(next: WheelAction): void {
  if (next === wheel) return;
  wheel = next;
  try {
    window.localStorage.setItem(WHEEL_KEY, next);
  } catch {
    // Without storage it lives until the window closes.
  }
}
