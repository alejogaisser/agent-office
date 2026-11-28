import type { SessionView } from "./types";
import { REASON_ICON, REASON_LABEL, timeEl } from "./waits";

/** Buttons over the scene for every other session that waits. DOM only: never asks for a 3D render. */
export class WaitPills {
  private signature = "";

  constructor(
    private root: HTMLElement,
    private onClick: (id: string) => void,
  ) {}

  update(waiting: SessionView[], selectedId: string | null): void {
    const list = waiting.filter((s) => s.id !== selectedId);
    const sig = list.map((s) => `${s.id}|${s.wait!.reason}|${s.wait!.since}|${s.title}`).join("\n");
    if (sig === this.signature) return;
    this.signature = sig;
    const active = document.activeElement as HTMLElement | null;
    const fid = active && this.root.contains(active) ? active.dataset.fid : undefined;
    this.root.replaceChildren();
    this.root.hidden = list.length === 0;
    for (const s of list) {
      const w = s.wait!;
      const label = REASON_LABEL[w.reason];
      const b = document.createElement("button");
      b.type = "button";
      b.className = `wait-pill ${w.reason}`;
      b.dataset.id = s.id;
      b.dataset.fid = `pill:${s.id}`;
      b.setAttribute("aria-label", `${label}: ${s.title} te espera`);
      const icon = document.createElement("span");
      icon.className = "wp-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = REASON_ICON[w.reason];
      const title = document.createElement("span");
      title.className = "wp-title";
      title.textContent = s.title;
      b.append(icon, document.createTextNode(` ${label} · `), title, document.createTextNode(" · "), timeEl(w.since));
      const id = s.id;
      b.addEventListener("click", () => this.onClick(id));
      this.root.append(b);
    }
    if (fid) this.root.querySelector<HTMLElement>(`[data-fid="${CSS.escape(fid)}"]`)?.focus();
  }
}
