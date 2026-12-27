import { icon, type IconName } from "./icons";
import { el } from "./ui-kit";
import { contextTitle, type HotbarSlot, type TaskListModel, type TaskRowModel } from "./view-models";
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

/** A row of «Tareas» or «Esperan», with the classes of an entry of «Pausa». */
function listRow(fid: string, row: Omit<TaskRowModel, "taskId" | "blink">): HTMLButtonElement {
  const button = control("voxel-paused__select", fid);
  button.dataset.state = row.state;
  if (row.selected) button.setAttribute("aria-current", "true");
  button.setAttribute("aria-label", row.aria);
  button.title = row.hint;
  const head = el("span", "voxel-tasks__head");
  const mark = el("span", "voxel-tasks__mark", row.mark);
  mark.setAttribute("aria-hidden", "true");
  head.append(mark, el("span", "voxel-tasks__name", row.name));
  if (row.suffix) head.append(el("span", "voxel-tasks__suffix", `\u00B7 ${row.suffix}`));
  button.append(head, el("small", undefined, row.meta));
  return button;
}

/** ADR 0038: one task of the project on screen. */
function taskRow(row: TaskRowModel): HTMLButtonElement {
  const button = listRow(`voxel-task:${row.taskId}`, row);
  button.dataset.blink = String(row.blink);
  return button;
}

/** «+N»: the tasks that do not fit; it shows them all in the same list. */
function moreRow(more: NonNullable<TaskListModel["more"]>): HTMLButtonElement {
  const button = control("voxel-paused__select voxel-tasks__more", "voxel-task-more");
  button.dataset.blink = String(more.blink);
  const label = `${more.count} ${more.count === 1 ? "tarea" : "tareas"} m\u00E1s${more.blink ? ", una pide permiso" : ""}`;
  button.title = label;
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-label", `Mostrar ${label}`);
  button.append(el("span", undefined, `+${more.count}`));
  return button;
}

function entryOf(...children: HTMLElement[]): HTMLElement {
  const entry = el("div", "voxel-paused__entry");
  entry.append(...children);
  return entry;
}

/** A window this low starts with the list of tasks closed. */
const LOW_WINDOW = "(max-height: 743px)";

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
  /** The list open over the tasks. Only the person opens it. */
  let over: "waits" | "pause" | null = null;
  /** Whether the user left the list of tasks open or closed; null: open, unless the window is low. */
  let tasksChoice: boolean | null = null;
  /** The project whose list shows every task, after «+N»; closing the list ends it. */
  let expanded: string | null = null;
  const low = window.matchMedia(LOW_WINDOW);
  /** Without a choice of the person: decided at the start and when the height of the window changes, never by new data. */
  let startsOpen = !low.matches;
  /** Shows the list that is open, of what was drawn last. */
  let reveal = (): void => {};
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
  const tasks = el("div", "voxel-paused voxel-tasks");
  tasks.id = "voxel-tasks";
  tasks.setAttribute("role", "group");
  tasks.setAttribute("aria-label", "Tareas del proyecto");
  tasks.hidden = true;
  const waits = el("div", "voxel-paused voxel-tasks");
  waits.id = "voxel-waits";
  waits.setAttribute("role", "group");
  waits.setAttribute("aria-label", "Sesiones que te esperan");
  waits.hidden = true;
  sessions.append(tasks, paused, waits, rail);
  root.append(corner, tools);

  const slots = (): HTMLButtonElement[] => Array.from(rail.querySelectorAll("button"));
  const prefer = (button: HTMLButtonElement): void => {
    for (const item of slots()) item.tabIndex = item === button ? 0 : -1;
  };
  rail.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLButtonElement) prefer(event.target);
  });
  rail.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return; // Ctrl+arrows change of project, also from the bar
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
  for (const list of [tasks, waits]) list.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return; // Ctrl+arrows change of project, or of wait
    const buttons = Array.from(list.querySelectorAll("button"));
    const index = buttons.findIndex((button) => button === event.target);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = (index + 1) % buttons.length; break;
      case "ArrowUp": next = (index + buttons.length - 1) % buttons.length; break;
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next].focus();
  });
  low.addEventListener("change", () => {
    if (tasks.contains(document.activeElement)) return; // the list with the focus does not close by itself
    startsOpen = !low.matches;
    reveal();
  });
  // Escape closes the list that is open, from inside it or from its button
  sessions.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const target = event.target as HTMLElement;
    const own = !tasks.hidden && (tasks.contains(target) || target.dataset.fid === "voxel-tasks");
    const open = over ? `voxel-${over}` : own ? "voxel-tasks" : null;
    if (open === null) return;
    event.stopPropagation();
    rail.querySelector<HTMLButtonElement>(`[data-fid="${open}"]`)?.click();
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
      const scrolledTasks = tasks.scrollTop;
      const scrolledWaits = waits.scrollTop;
      if (!bar.visible) {
        over = null;
        sessions.remove();
        if (hadFocus) corner.focus();
        return;
      }
      const toggleable = bar.paused.length > 0;
      const waiting = bar.waiting ?? null;
      if (!(over === "waits" ? waiting : toggleable)) over = null;
      for (const child of [rail, paused, waits]) child.replaceChildren();
      const list = bar.tasks ?? null;
      let pause: HTMLButtonElement | null = null;
      let waitsButton: HTMLButtonElement | null = null;
      let tasksButton: HTMLButtonElement | null = null;
      // no two lists are open at once: «Esperan» and «Pausa» cover the tasks, which come back when they close
      reveal = (): void => {
        waits.hidden = over !== "waits";
        waitsButton?.setAttribute("aria-expanded", String(over === "waits"));
        paused.hidden = over !== "pause";
        pause?.setAttribute("aria-expanded", String(over === "pause"));
        tasks.hidden = !list || over !== null || !(tasksChoice ?? startsOpen);
        tasksButton?.setAttribute("aria-expanded", String(!tasks.hidden));
      };
      const fillTasks = (): void => {
        tasks.replaceChildren();
        if (!list) return;
        const all = expanded === list.projectId ? list.more?.all : undefined;
        for (const row of all ?? list.rows) {
          const select = taskRow(row);
          select.addEventListener("click", () => handlers.onSelect(row.taskId));
          tasks.append(entryOf(select));
        }
        const more = list.more;
        if (!more || all) return;
        const next = moreRow(more);
        next.addEventListener("click", () => {
          expanded = list.projectId;
          fillTasks();
          // the focus goes to the first one that appeared
          const first = more.all.find((row) => !list.rows.includes(row));
          tasks.querySelector<HTMLElement>(`[data-fid="${CSS.escape(`voxel-task:${first?.taskId}`)}"]`)?.focus();
        });
        tasks.append(entryOf(next));
      };
      /** A closed list starts again with its four rows. */
      const collapse = (): void => {
        expanded = null;
        fillTasks();
      };
      /** `button` opens and closes `own` over the tasks. */
      const covers = (button: HTMLButtonElement, name: "waits" | "pause", own: HTMLElement): void => {
        button.setAttribute("aria-controls", own.id);
        button.addEventListener("click", () => {
          over = over === name ? null : name;
          if (over) collapse();
          reveal();
          if (over) (own.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? own.querySelector("button"))?.focus();
          else button.focus();
        });
      };
      if (waiting) {
        const count = waiting.rows.length;
        const button = control("voxel-slot voxel-slot--waits", "voxel-waits");
        button.dataset.blink = String(waiting.blink);
        button.setAttribute("aria-label", `${count === 1 ? "Te espera" : "Te esperan"} ${count}`);
        button.append(el("span", "voxel-slot__title", "Esperan"), el("span", "voxel-slot__time", String(count)));
        covers(button, "waits", waits);
        waitsButton = button;
        rail.append(button);
        for (const row of waiting.rows) {
          const select = listRow(`voxel-wait:${row.sessionId}`, row);
          select.addEventListener("click", () => handlers.onWait(row.sessionId));
          waits.append(entryOf(select));
        }
        if (waiting.silent) waits.append(el("p", "voxel-waits__silent", waiting.silent));
      }
      let selected: HTMLButtonElement | undefined;
      for (const slot of bar.active) {
        const button = slotButton(slot);
        if (slot.selected) selected = button;
        button.addEventListener("click", () => handlers.onSelect(slot.sessionId));
        rail.append(button);
      }
      if (list) {
        const button = control("voxel-slot voxel-slot--tasks", "voxel-tasks");
        // also with the list open: the row that asks may be out of its scroll
        const asks = list.asks === null ? "" : list.asks === "permission" ? ", una pide permiso" : ", una pregunta";
        button.dataset.blink = String(list.asks !== null);
        button.setAttribute("aria-label", `Tareas del proyecto (${list.count})${asks}`);
        button.setAttribute("aria-controls", tasks.id);
        button.append(el("span", "voxel-slot__title", "Tareas"), el("span", "voxel-slot__time", String(list.count)));
        button.addEventListener("click", () => {
          tasksChoice = tasks.hidden;
          if (tasksChoice) over = null;
          else collapse();
          reveal();
          if (tasksChoice) (tasks.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? tasks.querySelector("button"))?.focus();
          else button.focus();
        });
        tasksButton = button;
        rail.append(button);
      }
      if (expanded !== list?.projectId) expanded = null;
      fillTasks();
      if (toggleable) {
        const button = control("voxel-slot voxel-slot--pause", "voxel-pause");
        button.setAttribute("aria-label", `Sesiones en pausa (${bar.paused.length})`);
        button.append(el("span", "voxel-slot__title", "Pausa"), el("span", "voxel-slot__time", String(bar.paused.length)));
        covers(button, "pause", paused);
        pause = button;
        rail.append(button);
        for (const item of bar.paused) {
          const select = control("voxel-paused__select", `voxel-paused-select:${item.sessionId}`);
          select.append(el("span", undefined, item.title), el("small", undefined, item.meta));
          select.addEventListener("click", () => handlers.onSelect(item.sessionId));
          const dismiss = control("voxel-paused__dismiss", `voxel-dismiss:${item.sessionId}`, "Dar por terminada");
          dismiss.setAttribute("aria-label", `Dar por terminada: ${item.title}`);
          dismiss.addEventListener("click", () => handlers.onDismiss(item.sessionId));
          paused.append(entryOf(select, dismiss));
        }
      }
      reveal();
      const fallback = selected ?? slots()[0];
      if (fallback) prefer(fallback);
      if (!sessions.isConnected) root.append(sessions);
      rail.scrollLeft = scrolled;
      tasks.scrollTop = scrolledTasks;
      if (hadFocus) {
        const match = fid ? sessions.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`) : null;
        // a row that left the list: the focus stays in it, on the task on screen
        const row = fid?.startsWith("voxel-task") ? tasks.querySelector<HTMLElement>('[aria-current="true"]')
          : fid?.startsWith("voxel-wait:") ? waitsButton : null;
        // one that is hidden does not take it: the next one, so that it never ends on <body>
        for (const next of [match, row, fallback, corner]) {
          next?.focus();
          if (next && document.activeElement === next) break;
        }
      }
      waits.scrollTop = scrolledWaits; // after the focus, which may have moved it
    },
  };
};
