// v3 (ADR 0018): the 28 px live counter strip. It is redrawn only when a delta, a quota update or the
// control changes a number (there is no clock timer here), and only when the text would differ.
import { el } from "./ui-kit";

export interface TopBarCounts {
  sessions: number;
  working: number;
  waiting: number;
  waitingHidden: number;
  /** The quota text of the panel pill («~62 % (est.)», «calculando el %…»), or "" when there is none. */
  quota: string;
}

export class TopBar {
  private signature = "";
  private values: HTMLElement[] = [];
  private urgent: HTMLElement | null = null;
  private waitingNote = el("span", "tb__note");

  constructor(root: HTMLElement) {
    const brand = el("span", "tb__brand", "Agent Office");
    const items: [string, string][] = [
      ["Sesiones", "sessions"],
      ["Trabajando", "working"],
      ["Te esperan", "waiting"],
      ["Límite 5 h", "quota"],
    ];
    root.replaceChildren(brand);
    for (const [label, key] of items) {
      const item = el("span", "tb__item");
      item.dataset.key = key;
      const value = el("span", "tb__val");
      item.append(el("span", "tb__label", label), value);
      this.values.push(value);
      root.append(item);
      if (key === "waiting") this.urgent = item;
    }
  }

  update(c: TopBarCounts): void {
    const sig = `${c.sessions}|${c.working}|${c.waiting}|${c.waitingHidden}|${c.quota}`;
    if (sig === this.signature) return;
    this.signature = sig;
    const text = [String(c.sessions), String(c.working), String(c.waiting), c.quota || "—"];
    this.values.forEach((v, i) => {
      if (v.textContent !== text[i]) v.textContent = text[i];
    });
    if (this.urgent) {
      this.urgent.dataset.on = c.waiting > 0 ? "1" : "0";
      if (c.waitingHidden > 0) {
        this.waitingNote.textContent = `· ${c.waitingHidden} en viejas`;
        if (!this.waitingNote.parentElement) this.urgent.append(this.waitingNote);
        this.urgent.title = `${c.waitingHidden} son de sesiones viejas ocultas`;
      } else {
        this.waitingNote.remove();
        this.urgent.removeAttribute("title");
      }
    }
  }
}
