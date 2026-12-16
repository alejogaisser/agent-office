// STUB (Fase 1, Claude lane): just enough chat for main.ts to compile and for the data lane to be exercised by hand.
// The voxel lane (Codex) replaces this whole file with the Story Mode boxes, the history and the wait dialog.
import type { CreateChat } from "./world-api";

export const createChat: CreateChat = (root) => {
  let speaker: ((agentId: string) => void) | null = null;
  const passing = document.createElement("div");
  const history = document.createElement("ol");
  history.hidden = true;
  const dialog = document.createElement("div");
  root.append(passing, history, dialog);
  return {
    say(line) {
      const box = document.createElement("p");
      box.textContent = line.text;
      passing.append(box);
      speaker?.(line.speakerAgentId);
      window.setTimeout(() => box.remove(), 6000);
    },
    setHistory(lines) {
      history.replaceChildren(
        ...lines.map((l) => {
          const li = document.createElement("li");
          li.textContent = `${l.time} ${l.text}`;
          return li;
        }),
      );
    },
    toggleHistory(open) {
      history.hidden = open === undefined ? !history.hidden : !open;
    },
    setWait(d, choices) {
      dialog.replaceChildren();
      if (!d) return;
      const text = document.createElement("p");
      text.textContent = `${d.speaker}: ${d.text}`;
      const host = document.createElement("div");
      dialog.append(text, host);
      choices(host);
      speaker?.(d.speakerAgentId);
    },
    onSpeaker(cb) {
      speaker = cb;
    },
  };
};
