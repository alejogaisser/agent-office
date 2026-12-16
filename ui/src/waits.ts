import type { WaitReason } from "./types";

let minimized = false;

/** Fase 1: the window is minimized (the host says so; WebView2 never flips `document.hidden` on minimize). */
export function setMinimized(v: boolean): void {
  minimized = v;
}

/** Hidden = page not visible OR window minimized. */
export function isHidden(): boolean {
  return document.hidden || minimized;
}

export const REASON_LABEL: Record<WaitReason, string> = {
  question: "Pregunta",
  permission: "Permiso",
  finished: "Terminó",
};

export const REASON_ICON: Record<WaitReason, string> = {
  question: "?",
  permission: "!",
  finished: "✓",
};

/** m:ss below one hour, h:mm:ss from there on. Negative values read as 0:00. */
export function formatElapsed(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** A `<time>` whose text the wait clock keeps current. */
export function timeEl(since: number): HTMLTimeElement {
  const el = document.createElement("time");
  el.dataset.waitSince = String(since);
  el.textContent = formatElapsed(Date.now() - since);
  return el;
}

/** Rewrites the text of every `[data-wait-since]` (and S13's `[data-count-until]`) under `root`. Touches only the DOM. */
export function tickWaitClock(root: ParentNode = document): void {
  const now = Date.now();
  root.querySelectorAll<HTMLElement>("[data-wait-since]").forEach((el) => {
    const text = formatElapsed(now - Number(el.dataset.waitSince));
    if (el.textContent !== text) el.textContent = text;
  });
  // S13: the control's countdown goes down to 0:00 and never below.
  root.querySelectorAll<HTMLElement>("[data-count-until]").forEach((el) => {
    const text = formatElapsed(Number(el.dataset.countUntil) - now);
    if (el.textContent !== text) el.textContent = text;
  });
}

let timer: number | null = null;

/** Runs one 1 Hz interval while `active`. Never requests a 3D render. */
export function syncWaitClock(active: boolean): void {
  if (active) {
    if (timer === null) {
      timer = window.setInterval(() => {
        if (isHidden()) return;
        tickWaitClock();
      }, 1000);
    }
    tickWaitClock();
  } else if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}
