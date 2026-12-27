import { icon } from "./icons";
import { portrait } from "./portraits";
import { el } from "./ui-kit";
import type { ChatLine, WaitDialog } from "./view-models";
import type { CreateChat } from "./world-api";
import "./scene/hud-chat.css";

const LIVE_MS = 5800;
const FADE_MS = 180;
const MAX_TYPING_MS = 1280;
/** The lines that wait for their turn: older ones would be told as if they had just happened, and are read in the history. */
const MAX_WAITING = 5;

function speech(roleKey: string, speaker: string): {
  box: HTMLElement;
  body: HTMLElement;
  name: HTMLElement;
} {
  const box = el("section", "voxel-dialog");
  const body = el("div", "voxel-dialog__body");
  const name = el("h2", "voxel-dialog__name", speaker);
  body.append(name);
  box.append(portrait(roleKey), body);
  return { box, body, name };
}

function historyLine(line: ChatLine): HTMLElement {
  const item = el("li", "voxel-history__line");
  item.append(el("time", undefined, line.time), el("p", undefined, line.text));
  return item;
}

/** The top on screen of the first row of buttons of `box`; null when it has none or it is out of the scroll. */
function inSight(box: HTMLElement): number | null {
  const row = box.querySelector(".wrow")?.getBoundingClientRect();
  const frame = box.getBoundingClientRect();
  return row && row.bottom > frame.top && row.top < frame.bottom ? row.top : null;
}

function historyButton(): HTMLElement | null {
  return document.getElementById("voxel-history-toggle");
}

export const createChat: CreateChat = (root) => {
  root.classList.add("voxel-chat");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const queue: ChatLine[] = [];
  let lines = new Map<string, ChatLine>();
  let noLines = "";
  let current: HTMLElement | null = null;
  let currentUrgent = false;
  let waiting: HTMLElement | null = null;
  let waitingKey = "";
  let waitingRequest: string | null = null;
  let waitingChoices: HTMLElement | null = null;
  let typingTimer = 0;
  let closeTimer = 0;
  let speakerChanged: ((agentId: string) => void) | undefined;

  const history = el("section", "voxel-history");
  history.id = "voxel-history";
  history.hidden = true;
  history.setAttribute("aria-labelledby", "voxel-history-title");
  const header = el("div", "voxel-history__head");
  const heading = el("h2", undefined, "Historial");
  heading.id = "voxel-history-title";
  const close = el("button", "voxel-tool");
  close.type = "button";
  close.setAttribute("aria-label", "Cerrar historial");
  close.append(icon("x"));
  header.append(heading, close);
  const list = el("ol", "voxel-history__list");
  history.append(header, list);
  root.append(history);

  function drawHistory(): void {
    const scroll = history.scrollTop;
    const items = Array.from(lines.values(), historyLine);
    list.replaceChildren(...items);
    if (items.length === 0) list.append(el("li", "voxel-history__empty", noLines || "Todavía no hay mensajes"));
    history.scrollTop = scroll;
  }

  function toggleHistory(open = history.hidden): void {
    if (open === !history.hidden) return;
    history.hidden = !open;
    historyButton()?.setAttribute("aria-expanded", String(open));
    if (open) {
      drawHistory();
      close.focus({ preventScroll: true });
    } else if (history.contains(document.activeElement) || document.activeElement === document.body) {
      historyButton()?.focus({ preventScroll: true });
    }
  }
  close.addEventListener("click", () => toggleHistory(false));
  history.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    toggleHistory(false);
  });

  const status = el("div", "voxel-chat__status");
  status.setAttribute("role", "status");
  root.append(status);

  function removeCurrent(): void {
    clearInterval(typingTimer);
    clearTimeout(closeTimer);
    current?.remove();
    current = null;
  }

  /** Leaves the last lines of the queue; what asks for something and what answers the user are never dropped. */
  function dropOld(): void {
    while (queue.length > MAX_WAITING) {
      const oldest = queue.findIndex((line) => !line.asks && !line.urgent);
      if (oldest < 0) return;
      queue.splice(oldest, 1);
    }
  }

  function nextSpeech(): void {
    if (current || waiting) return;
    const line = queue.shift();
    if (!line) return;
    const { box, body } = speech(line.roleKey, line.speaker);
    box.classList.add("voxel-dialog--live");
    box.setAttribute("aria-hidden", "true");
    const prefix = `${line.speaker}: `;
    const text = line.text.startsWith(prefix) ? line.text.slice(prefix.length) : line.text;
    const copy = el("div", "voxel-dialog__copy");
    const placeholder = el("p", "voxel-dialog__measure", text);
    const output = el("p", "voxel-dialog__output");
    copy.append(placeholder, output);
    body.append(copy);
    current = box;
    currentUrgent = line.urgent === true;
    root.append(box);
    status.textContent = line.text.startsWith(prefix) ? line.text : prefix + line.text;
    speakerChanged?.(line.speakerAgentId);

    const finishWriting = (): void => {
      clearInterval(typingTimer);
      output.textContent = text;
      closeTimer = window.setTimeout(() => {
        if (reduce.matches) {
          removeCurrent();
          nextSpeech();
          return;
        }
        box.classList.add("voxel-dialog--fading");
        closeTimer = window.setTimeout(() => {
          removeCurrent();
          nextSpeech();
        }, FADE_MS);
      }, LIVE_MS);
    };
    if (reduce.matches || text.length === 0) {
      finishWriting();
      return;
    }
    const glyphs = Array.from(text);
    const duration = Math.min(MAX_TYPING_MS, glyphs.length * 25);
    const start = performance.now();
    typingTimer = window.setInterval(() => {
      const progress = (performance.now() - start) / duration;
      if (progress >= 1 || reduce.matches) finishWriting();
      else output.textContent = glyphs.slice(0, Math.max(1, Math.floor(glyphs.length * progress))).join("");
    }, 26);
  }

  return {
    say(line) {
      lines.set(line.key, line);
      if (!history.hidden) drawHistory();
      if (line.urgent) {
        // a reply to something the user just did: show it now, ahead of the queue, cutting the box on screen
        queue.unshift(line);
        if (current) removeCurrent();
      } else {
        queue.push(line);
      }
      nextSpeech();
      dropOld();
    },
    hush() {
      // the answer to something the user just did is still theirs to read
      const urgent = queue.filter((line) => line.urgent);
      queue.length = 0;
      queue.push(...urgent);
      if (!currentUrgent) removeCurrent();
      nextSpeech();
    },
    setHistory(entries, emptyText = "Todavía no hay mensajes") {
      noLines = emptyText;
      lines = new Map(entries.map((line) => [line.key, line]));
      if (!history.hidden) drawHistory();
    },
    toggleHistory,
    setWait(dialog: WaitDialog | null, choices, request, news) {
      if (!dialog) {
        waiting?.remove();
        waiting = waitingChoices = null;
        waitingKey = "";
        waitingRequest = null;
        nextSpeech();
        return;
      }
      // who asks may be told in other words while the request is the same: the box stays, with its focus
      const key = JSON.stringify([request, { ...dialog, speaker: null }]);
      // read before anything leaves the page: the focus and the scroll are only for the same request drawn again
      const same = waiting !== null && request === waitingRequest;
      const another = news && waiting !== null && !same;
      // where the buttons are, if they are in sight: what grows above them must not move them under the pointer
      const row = same ? inSight(waiting!) : null;
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && waiting?.contains(active) === true;
      const fid = same && inside ? active.dataset.fid : undefined;
      const scroll = same ? (waiting?.scrollTop ?? 0) : 0;
      waitingRequest = request;
      if (key !== waitingKey) {
        waiting?.remove();
        waitingKey = key;
        removeCurrent();
        const { box, body, name } = speech(dialog.roleKey, dialog.speaker);
        name.id = "voxel-wait-speaker";
        name.classList.toggle("voxel-dialog__name--session", dialog.several === true);
        if (dialog.notice) {
          const notice = el("p", "voxel-dialog__notice", dialog.notice);
          notice.id = "voxel-wait-notice";
          body.replaceChildren(notice, name);
        }
        const question = el("p", "voxel-dialog__question", dialog.text);
        question.id = "voxel-wait-question";
        waitingChoices = el("div", "voxel-dialog__choices");
        body.append(question, waitingChoices);
        box.classList.add("voxel-dialog--wait");
        box.dataset.kind = dialog.kind;
        box.setAttribute("role", "dialog");
        // a permission is read in the dialog, its one stop before the buttons: Tab never scrolls what is to be read (ADR 0046)
        box.tabIndex = dialog.kind === "permission" ? 0 : -1;
        box.setAttribute("aria-labelledby", name.id);
        box.setAttribute("aria-describedby", dialog.notice ? `voxel-wait-notice ${question.id}` : question.id);
        waiting = box;
        root.append(box);
        speakerChanged?.(dialog.speakerAgentId);
      }
      const name = waiting?.querySelector<HTMLElement>("#voxel-wait-speaker");
      if (name && name.textContent !== dialog.speaker) name.textContent = dialog.speaker;
      if (waitingChoices) {
        waitingChoices.replaceChildren();
        choices(waitingChoices);
        const question = waiting?.querySelector<HTMLElement>(".voxel-dialog__question");
        if (question) {
          const prompt = dialog.text.trim();
          question.hidden = dialog.kind === "question"
            && [...waitingChoices.querySelectorAll("p, legend")].some((label) => {
              const text = label.textContent?.trim();
              return text === prompt || text?.endsWith(` · ${prompt}`);
            });
        }
        if (fid) waitingChoices.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`)?.focus({ preventScroll: true });
        if (waiting) {
          // on the box no key presses anything, Tab goes on to its first control, and a screen reader reads who asks and what
          if (inside && !waiting.contains(document.activeElement)) waiting.focus({ preventScroll: true });
          waiting.scrollTop = scroll;
          const now = row === null ? undefined : waiting.querySelector(".wrow")?.getBoundingClientRect().top;
          if (row !== null && now !== undefined) waiting.scrollTop += now - row;
        }
        if (another && !inside) status.textContent = `${dialog.notice ?? "Otro pedido."} ${dialog.speaker}: ${dialog.text}`;
      }
    },
    onSpeaker(callback) {
      speakerChanged = callback;
    },
  };
};
