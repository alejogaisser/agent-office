// S4b: the «sesiones viejas» button and texts. The core decides what is stale; this only draws.
import type { Store } from "./store";
import type { SessionView } from "./types";

export const STALE_TOGGLE_ID = "stale-toggle";

/** «N h» for whole hours, else «N min». */
export function formatMinutes(m: number): string {
  return m % 60 === 0 ? `${m / 60} h` : `${m} min`;
}

export function staleRowTitle(s: SessionView, minutes: number): string {
  return s.stale === "noProcess"
    ? "Claude ya no la tiene abierta (cerrada o archivada)"
    : `Sin actividad hace más de ${formatMinutes(minutes)}`;
}

/** Appends the show/hide button when there are stale sessions the list could hide. */
export function appendStaleToggle(
  el: HTMLElement,
  store: Store,
  onToggle?: () => void,
  refocus = false,
): void {
  const n = store.hiddenStale().length;
  if (n === 0 || !onToggle) return;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "stale-toggle";
  b.dataset.id = STALE_TOGGLE_ID;
  b.setAttribute("aria-expanded", String(store.showStale));
  b.textContent = `${store.showStale ? "Ocultar" : "Mostrar"} sesiones viejas (${n})`;
  b.title = `Viejas: sin actividad hace más de ${formatMinutes(store.staleAfterMinutes)}, o que Claude ya no tiene abiertas. Las que esperan una pregunta o un permiso nunca se ocultan, y todas siguen en «Te esperan».`;
  b.addEventListener("click", () => onToggle());
  el.appendChild(b);
  if (refocus) b.focus({ preventScroll: true });
}
