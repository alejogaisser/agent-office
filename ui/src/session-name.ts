import type { SessionView } from "./types";

export interface SessionName {
  title: string;
  detail: string;
}

const startTime = new Intl.DateTimeFormat("es-AR", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function clean(value: string | null | undefined): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (!/^(?:file:\/\/|[a-z]:[/\\]|[/\\]{1,2}|\.\.?[/\\])/i.test(text)) return text;
  return text.replace(/[/\\]+$/, "").split(/[/\\]/).pop()?.replace(/^[a-z]:$/i, "") ?? "";
}

// codex: The legacy title can contain a prompt. Use the explicit name or the project.
export function sessionName(s: SessionView): SessionName {
  const name = clean(s.displayName);
  const project = clean(s.project);
  return {
    title: name || project || "Sesión sin nombre",
    detail: name && project && name.toLocaleLowerCase() !== project.toLocaleLowerCase() ? project : "",
  };
}

export function sessionNames(sessions: Iterable<SessionView>): Map<string, SessionName> {
  const names = new Map<string, SessionName>();
  const unnamed = new Map<string, SessionView[]>();
  for (const session of sessions) {
    const name = sessionName(session);
    names.set(session.id, name);
    if (clean(session.displayName)) continue;
    const key = name.title.toLocaleLowerCase();
    const group = unnamed.get(key);
    if (group) group.push(session);
    else unnamed.set(key, [session]);
  }
  for (const group of unnamed.values()) {
    if (group.length < 2) continue;
    const times = new Map<string, SessionView[]>();
    for (const session of group) {
      const at = Number.isFinite(new Date(session.startedAt).getTime()) ? startTime.format(session.startedAt) : "sin hora";
      const peers = times.get(at);
      if (peers) peers.push(session);
      else times.set(at, [session]);
    }
    for (const [at, peers] of times) {
      peers.sort((a, b) => a.id.localeCompare(b.id));
      peers.forEach((session, index) => {
        const suffix = peers.length > 1 ? ` · ${index + 1}` : "";
        names.get(session.id)!.detail = `Inicio ${at}${suffix}`;
      });
    }
  }
  return names;
}

let popup: HTMLDivElement | null = null;
let anchor: HTMLElement | null = null;
let observer: MutationObserver | null = null;

function closeName(): void {
  observer?.disconnect();
  if (popup) popup.hidden = true;
  anchor = null;
}

function showName(control: HTMLElement, label: HTMLElement, name: SessionName): void {
  if (!control.isConnected || label.scrollWidth <= label.clientWidth + 1) return;
  if (!popup) {
    popup = document.createElement("div");
    popup.className = "session-name-tip";
    popup.setAttribute("aria-hidden", "true"); // The complete name is already in the control.
    document.body.append(popup);
    observer = new MutationObserver(() => {
      if (!anchor?.isConnected) closeName();
    });
    window.addEventListener("resize", closeName);
    document.addEventListener("scroll", closeName, { capture: true, passive: true });
  }
  anchor = control;
  popup.textContent = name.detail ? `${name.title} · ${name.detail}` : name.title;
  popup.hidden = false;
  const bounds = control.getBoundingClientRect();
  const maxLeft = Math.max(8, document.documentElement.clientWidth - popup.offsetWidth - 8);
  popup.style.left = `${Math.min(Math.max(8, bounds.left), maxLeft)}px`;
  const below = bounds.bottom + 5;
  const top = below + popup.offsetHeight <= document.documentElement.clientHeight - 8
    ? below
    : Math.max(8, bounds.top - popup.offsetHeight - 5);
  popup.style.top = `${top}px`;
  observer?.observe(document.body, { childList: true, subtree: true });
}

// codex: Keep the full name reachable at the same control by pointer and keyboard.
export function bindFullSessionName(control: HTMLElement, label: HTMLElement, name: SessionName): void {
  const show = () => showName(control, label, name);
  const close = () => { if (anchor === control) closeName(); };
  control.addEventListener("pointerenter", show);
  control.addEventListener("pointerleave", () => { if (!control.matches(":focus-visible")) close(); });
  control.addEventListener("focus", () => { if (control.matches(":focus-visible")) show(); });
  control.addEventListener("blur", close);
  control.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
}
