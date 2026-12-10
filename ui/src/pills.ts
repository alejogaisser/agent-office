import type { SessionView } from "./types";
import { REASON_ICON, REASON_LABEL, timeEl } from "./waits";
import { bindFullSessionName, sessionNames } from "./session-name"; // codex: use the display name.

/** Buttons over the scene for every other session that waits. DOM only: never asks for a 3D render. */
export class WaitPills {
  private signature = "";

  constructor(
    private root: HTMLElement,
    private onClick: (id: string) => void,
  ) {}

  update(waiting: SessionView[], selectedId: string | null): void {
    const list = waiting.filter((s) => s.id !== selectedId);
    const names = sessionNames(waiting); // codex: disambiguate project fallbacks.
    const sig = JSON.stringify(list.map(s => [s.id, s.wait!.reason, s.wait!.since, names.get(s.id)]));
    if (sig === this.signature) return;
    this.signature = sig;
    const active = document.activeElement as HTMLElement | null;
    const fid = active && this.root.contains(active) ? active.dataset.fid : undefined;
    this.root.replaceChildren();
    this.root.hidden = list.length === 0;
    for (const s of list) {
      const name = names.get(s.id)!; // codex: same display label as in Ahora.
      const w = s.wait!;
      const label = REASON_LABEL[w.reason];
      const b = document.createElement("button");
      b.type = "button";
      b.className = `wait-pill ${w.reason}`;
      b.dataset.id = s.id;
      b.dataset.fid = `pill:${s.id}`;
      const identity = name.detail ? `${name.title} · ${name.detail}` : name.title;
      b.setAttribute("aria-label", `${label}: ${identity} te espera`);
      const icon = document.createElement("span");
      icon.className = "wp-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = REASON_ICON[w.reason];
      const title = document.createElement("span");
      title.className = "wp-title";
      title.textContent = name.title;
      b.append(icon, document.createTextNode(` ${label} · `), title);
      if (name.detail) {
        const detail = document.createElement("span"); // codex: secondary identity stays distinct from the title.
        detail.className = "wp-detail";
        detail.textContent = ` · ${name.detail}`;
        b.append(detail);
      }
      b.append(document.createTextNode(" · "), timeEl(w.since));
      bindFullSessionName(b, title, name);
      const id = s.id;
      b.addEventListener("click", () => this.onClick(id));
      this.root.append(b);
    }
    if (fid) this.root.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`)?.focus();
  }
}
