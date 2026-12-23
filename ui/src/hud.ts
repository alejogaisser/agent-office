import { icon, type IconName } from "./icons";
import { el } from "./ui-kit";
import { contextTitle, type HotbarSlot } from "./view-models";
import type { CreateHud, HudHandlers } from "./world-api";
import "./scene/hud-chat.css";

function control(className: string, fid: string, text?: string): HTMLButtonElement {
  const button = el("button", className, text);
  button.type = "button";
  button.dataset.fid = fid;
  return button;
}

function tool(name: IconName, label: string, fid: string): HTMLButtonElement {
  const button = control("voxel-tool", fid);
  button.append(icon(name));
  button.title = label;
  button.setAttribute("aria-label", label);
  return button;
}

function slotButton(slot: HotbarSlot): HTMLButtonElement {
  const button = control("voxel-slot", `voxel-select:${slot.sessionId}`);
  button.dataset.working = String(slot.working);
  button.dataset.waiting = String(slot.waiting);
  button.setAttribute("aria-pressed", String(slot.selected));
  const state = slot.waiting ? "en espera" : slot.working ? "trabajando" : "inactiva";
  const elapsed = slot.elapsedText.replace(/\bm\b/g, "min");
  button.setAttribute("aria-label", `${slot.title}: ${state}, lleva ${elapsed}`);
  button.title = slot.title;
  const mark = el("span", "voxel-slot__mark", slot.waiting ? "!" : "");
  mark.setAttribute("aria-hidden", "true");
  button.append(mark, el("span", "voxel-slot__title", slot.title), el("span", "voxel-slot__time", slot.elapsedText));
  return button;
}

function keepLayerTabFocus(event: KeyboardEvent): void {
  if (event.key !== "Tab" || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
  const view = document.querySelector<HTMLElement>('#view:is([data-view="opciones"], [data-view="consumo"]):not([hidden])');
  if (!view || document.querySelector("dialog:modal")) return;

  const controls = [...view.querySelectorAll<HTMLElement>("button, summary, a[href], input, select, textarea, [tabindex]")]
    .filter((element) => {
      const implicitSummary = element.matches("details > summary:first-of-type:not([tabindex])");
      return (element.tabIndex >= 0 || implicitSummary)
        && !element.matches(":disabled")
        && !element.closest("[inert]")
        && element.getClientRects().length > 0
        && getComputedStyle(element).visibility === "visible";
    })
    .sort((a, b) => {
      const order = (element: HTMLElement): number => element.tabIndex > 0 ? element.tabIndex : Number.MAX_SAFE_INTEGER;
      return order(a) - order(b);
    });
  const first = controls[0];
  const last = controls.at(-1);
  if (!first || !last) return;

  const active = document.activeElement;
  if (active && view.contains(active)) {
    const index = controls.findIndex((element) => element === active);
    if (index >= 0) {
      if (event.shiftKey ? index > 0 : index < controls.length - 1) return;
    } else {
      // Consumo can focus its rankings section for reading without adding it to the tab order.
      const direction = event.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
      if (controls.some((element) => active.compareDocumentPosition(element) & direction)) return;
    }
  }

  event.preventDefault();
  (event.shiftKey ? last : first).focus();
}

export const createHud: CreateHud = (root) => {
  root.classList.add("voxel-hud");
  document.addEventListener("keydown", keepLayerTabFocus);
  let handlers: HudHandlers;
  let pauseOpen = false;
  let sessionsSignature = "";
  const corner = control("voxel-corner", "voxel-consumo");
  corner.title = "Ver Consumo";
  corner.addEventListener("click", () => handlers.onConsumo());
  const cornerLabels = ["session", "active", "trail", "tokens", "window"]
    .map((name) => el("span", `voxel-corner__${name}`));
  const ctxBox = el("span", "voxel-corner__ctx");
  ctxBox.hidden = true;
  const ctxText = el("span", "voxel-corner__ctxtext");
  const ctxBar = el("span", "voxel-corner__ctxbar");
  ctxBar.setAttribute("aria-hidden", "true");
  const ctxFill = el("span", "voxel-corner__ctxfill");
  ctxBar.append(ctxFill);
  ctxBox.append(ctxText, ctxBar);
  const codexBox = el("span", "voxel-corner__codex");
  codexBox.hidden = true;
  const codexSpans = [0, 1].map(() => el("span", "voxel-corner__codexline"));
  codexBox.append(...codexSpans);
  const resBox = el("span", "voxel-corner__res");
  resBox.hidden = true;
  const resLines = [0, 1, 2].map(() => el("span", "voxel-corner__resline"));
  resBox.append(...resLines);
  corner.append(...cornerLabels, codexBox, ctxBox, resBox);
  const history = tool("file-text", "Historial", "voxel-history-toggle");
  history.id = "voxel-history-toggle";
  history.setAttribute("aria-expanded", "false");
  history.setAttribute("aria-controls", "voxel-history");
  history.addEventListener("click", () => handlers.onHistory());
  const gear = tool("settings", "Opciones", "voxel-options");
  gear.addEventListener("click", () => handlers.onOptions());
  const tools = el("div", "voxel-tools");
  tools.append(history, gear);
  const sessions = el("div", "voxel-sessions");
  const rail = el("div", "voxel-toolbar");
  rail.setAttribute("role", "toolbar");
  rail.setAttribute("aria-label", "Sesiones");
  const paused = el("div", "voxel-paused");
  paused.id = "voxel-paused";
  paused.setAttribute("role", "group");
  paused.setAttribute("aria-label", "Sesiones en pausa");
  paused.hidden = true;
  sessions.append(paused, rail);
  root.append(corner, tools);

  const slots = (): HTMLButtonElement[] => Array.from(rail.querySelectorAll("button"));
  const prefer = (button: HTMLButtonElement): void => {
    for (const item of slots()) item.tabIndex = item === button ? 0 : -1;
  };
  rail.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLButtonElement) prefer(event.target);
  });
  rail.addEventListener("keydown", (event) => {
    const buttons = slots();
    const index = buttons.findIndex((button) => button === event.target);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown": next = (index + 1) % buttons.length; break;
      case "ArrowLeft":
      case "ArrowUp": next = (index + buttons.length - 1) % buttons.length; break;
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next].focus();
  });
  sessions.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !pauseOpen) return;
    event.stopPropagation();
    rail.querySelector<HTMLButtonElement>('[data-fid="voxel-pause"]')?.click();
  });

  return {
    render(model, bar, nextHandlers) {
      handlers = nextHandlers;
      const lines = [model.sessionText, model.activeText, model.trailText, model.tokensText, model.windowText];
      lines.forEach((line, index) => {
        const label = cornerLabels[index];
        if (label.textContent !== (line ?? "")) label.textContent = line;
        label.hidden = line === null;
      });

      const ctx = model.context;
      if (ctxBox.hidden !== (ctx === null)) ctxBox.hidden = ctx === null;
      if (ctx) {
        // N8B-B2: the title explains the percentage; without one (Codex, unknown model) there is nothing to explain
        const title = ctx.level === null ? null : contextTitle;
        if (ctxBox.getAttribute("title") !== title) {
          if (title === null) ctxBox.removeAttribute("title");
          else ctxBox.title = title;
        }
        if (ctxText.textContent !== ctx.text) ctxText.textContent = ctx.text;
        const level = ctx.level ?? "none";
        if (ctxBox.dataset.level !== level) ctxBox.dataset.level = level;
        const width = `${ctx.fill}%`;
        if (ctxFill.style.width !== width) ctxFill.style.width = width;
        if (ctxBar.hidden !== (ctx.level === null)) ctxBar.hidden = ctx.level === null;
      }

      codexSpans.forEach((label, index) => {
        const line = model.codexLines[index] ?? "";
        if (label.textContent !== line) label.textContent = line;
      });
      const hasCodex = model.codexLines.length > 0;
      if (codexBox.hidden === hasCodex) codexBox.hidden = !hasCodex;

      resLines.forEach((label, index) => {
        const line = model.resourceLines[index] ?? null;
        if (label.textContent !== (line ?? "")) label.textContent = line ?? "";
        if (label.hidden !== (line === null)) label.hidden = line === null;
      });
      const hasRes = model.resourceLines.length > 0;
      if (resBox.hidden === hasRes) resBox.hidden = !hasRes;

      const signature = JSON.stringify(bar);
      if (signature === sessionsSignature) return;
      sessionsSignature = signature;
      const focused = document.activeElement;
      const hadFocus = focused instanceof HTMLElement && sessions.contains(focused);
      const fid = hadFocus ? focused.dataset.fid : null;
      const scrolled = rail.scrollLeft;
      if (!bar.visible) {
        pauseOpen = false;
        sessions.remove();
        if (hadFocus) corner.focus();
        return;
      }
      const toggleable = bar.paused.length > 0;
      pauseOpen = toggleable && pauseOpen;
      for (const child of [rail, paused]) child.replaceChildren();
      let selected: HTMLButtonElement | undefined;
      for (const slot of bar.active) {
        const button = slotButton(slot);
        if (slot.selected) selected = button;
        button.addEventListener("click", () => handlers.onSelect(slot.sessionId));
        rail.append(button);
      }
      if (toggleable) {
        const pause = control("voxel-slot voxel-slot--pause", "voxel-pause");
        pause.setAttribute("aria-label", `Sesiones en pausa (${bar.paused.length})`);
        pause.setAttribute("aria-controls", paused.id);
        pause.append(el("span", "voxel-slot__title", "Pausa"), el("span", "voxel-slot__time", String(bar.paused.length)));
        const reveal = (): void => {
          paused.hidden = !pauseOpen;
          pause.setAttribute("aria-expanded", String(pauseOpen));
        };
        pause.addEventListener("click", () => {
          pauseOpen = !pauseOpen;
          reveal();
          if (pauseOpen) paused.querySelector<HTMLButtonElement>("button")?.focus();
          else pause.focus();
        });
        reveal();
        rail.append(pause);
        for (const item of bar.paused) {
          const entry = el("div", "voxel-paused__entry");
          const select = control("voxel-paused__select", `voxel-paused-select:${item.sessionId}`);
          select.append(el("span", undefined, item.title), el("small", undefined, item.meta));
          select.addEventListener("click", () => handlers.onSelect(item.sessionId));
          const dismiss = control("voxel-paused__dismiss", `voxel-dismiss:${item.sessionId}`, "Dar por terminada");
          dismiss.setAttribute("aria-label", `Dar por terminada: ${item.title}`);
          dismiss.addEventListener("click", () => handlers.onDismiss(item.sessionId));
          entry.append(select, dismiss);
          paused.append(entry);
        }
      } else {
        paused.hidden = true;
      }
      const fallback = selected ?? slots()[0];
      if (fallback) prefer(fallback);
      if (!sessions.isConnected) root.append(sessions);
      rail.scrollLeft = scrolled;
      if (hadFocus) {
        const match = fid ? sessions.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`) : null;
        (match ?? fallback ?? corner).focus();
      }
    },
  };
};
