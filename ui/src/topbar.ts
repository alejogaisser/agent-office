// v4 (S21, ADR 0020): the 52 px top navigation. Brand, the five view tabs (a tablist with a roving
// tabindex and automatic activation), the control chip, the bell and the gear. It redraws only when
// the view, a count or the control state changes (there is no clock timer here).
import type { ControlRunState } from "./types";
import { el } from "./ui-kit";

export type ViewKey = "control" | "sesiones" | "agentes" | "trazabilidad" | "consumo" | "opciones";

/** The tabs, in order. «Opciones» is the gear, not a tab. */
const TABS: { key: Exclude<ViewKey, "opciones">; label: string }[] = [
  { key: "control", label: "Centro de control" },
  { key: "sesiones", label: "Sesiones" },
  { key: "agentes", label: "Agentes" },
  { key: "trazabilidad", label: "Trazabilidad" },
  { key: "consumo", label: "Consumo" },
];

export interface TopNavHandlers {
  onView: (v: ViewKey) => void;
  onBell: () => void;
  /** The «Control activo» chip: opens Opciones. */
  onControl: () => void;
}

export interface TopNavState {
  view: ViewKey;
  /** Sessions the Sesiones view lists (the count beside its tab). */
  sessions: number;
  /** Cards in «Decisiones pendientes» (the bell). */
  waiting: number;
  control: ControlRunState;
}

export class TopNav {
  private signature = "";
  /** The tab that holds `tabindex=0`: the active tab, or the last one while Opciones is open. */
  private roving: Exclude<ViewKey, "opciones"> = "control";

  constructor(
    private root: HTMLElement,
    private h: TopNavHandlers,
  ) {
    root.setAttribute("aria-label", "Navegación");
  }

  update(st: TopNavState): void {
    const sig = `${st.view}|${st.sessions}|${st.waiting}|${st.control}`;
    if (sig === this.signature) return;
    this.signature = sig;
    if (st.view !== "opciones") this.roving = st.view;
    this.draw(st);
  }

  private draw(st: TopNavState): void {
    const active = document.activeElement as HTMLElement | null;
    const focusId = active && this.root.contains(active) ? (active.closest("[data-fid]")?.getAttribute("data-fid") ?? null) : null;

    const brand = el("span", "nav__brand", "Agent Office");
    const tabs = el("div", "nav__tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Secciones");
    for (const t of TABS) {
      const b = el("button", "nav__tab", t.label);
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(st.view === t.key));
      b.tabIndex = t.key === this.roving ? 0 : -1;
      b.dataset.fid = `nav:${t.key}`;
      b.dataset.key = t.key;
      if (t.key === "sesiones") b.append(" ", el("span", "nav__count", String(st.sessions)));
      b.addEventListener("click", () => this.h.onView(t.key));
      b.addEventListener("keydown", (ev) => this.onKey(ev, t.key));
      tabs.append(b);
    }

    const end = el("div", "nav__end");
    if (st.control !== "off") {
      const chip = el("button", "nav__chip", st.control === "down" ? "Control sin respuesta" : "Control activo");
      chip.type = "button";
      chip.dataset.fid = "nav:chip";
      chip.dataset.state = st.control;
      chip.title = "Abrir Opciones";
      chip.addEventListener("click", () => this.h.onControl());
      end.append(chip);
    }
    const bell = el("button", "nav__bell");
    bell.type = "button";
    bell.dataset.fid = "nav:bell";
    // «1 te espera» for one; the card reads «N te esperan» otherwise
    bell.setAttribute("aria-label", st.waiting === 0 ? "Nadie te espera" : st.waiting === 1 ? "1 te espera" : `${st.waiting} te esperan`);
    bell.append(el("span", "nav__bell-icon", "\u{1F514}"));
    bell.firstElementChild?.setAttribute("aria-hidden", "true");
    if (st.waiting > 0) {
      const dot = el("span", "nav__dot");
      dot.setAttribute("aria-hidden", "true");
      bell.append(dot);
    }
    bell.addEventListener("click", () => this.h.onBell());
    const gear = el("button", "nav__gear");
    gear.type = "button";
    gear.dataset.fid = "nav:gear";
    gear.setAttribute("aria-label", "Opciones");
    gear.setAttribute("aria-pressed", String(st.view === "opciones"));
    gear.append(el("span", "nav__gear-icon", "⚙"));
    gear.firstElementChild?.setAttribute("aria-hidden", "true");
    gear.addEventListener("click", () => this.h.onView("opciones"));
    end.append(bell, gear);

    this.root.replaceChildren(brand, tabs, end);
    if (focusId) this.root.querySelector<HTMLElement>(`[data-fid="${CSS.escape(focusId)}"]`)?.focus();
  }

  /** Arrows, Home and End move and activate; focus follows. */
  private onKey(ev: KeyboardEvent, from: Exclude<ViewKey, "opciones">): void {
    const i = TABS.findIndex((t) => t.key === from);
    let j: number;
    switch (ev.key) {
      case "ArrowRight":
        j = (i + 1) % TABS.length;
        break;
      case "ArrowLeft":
        j = (i - 1 + TABS.length) % TABS.length;
        break;
      case "Home":
        j = 0;
        break;
      case "End":
        j = TABS.length - 1;
        break;
      default:
        return;
    }
    ev.preventDefault();
    const next = TABS[j].key;
    this.roving = next;
    this.root.querySelectorAll<HTMLElement>(".nav__tab").forEach((b) => {
      b.tabIndex = b.dataset.key === next ? 0 : -1;
    });
    this.root.querySelector<HTMLElement>(`[data-fid="nav:${next}"]`)?.focus();
    this.h.onView(next);
  }
}
