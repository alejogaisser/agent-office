import * as THREE from "three";
import { camera } from "./renderer";
import type { Cell, SessionView } from "../types";
import { REASON_ICON, REASON_LABEL, timeEl } from "../waits";
import { sessionName } from "../session-name";

/** Same world point as the boss cell label (see labels.ts); the marker floats above it. */
const ANCHOR_Y = 1.0;
const LIFT_PX = 14;
const EDGE_PX = 70;

/** HTML marker over the boss office of the selected floor. Moves only with the camera or an update. */
export class WaitMarker {
  private el: HTMLButtonElement | null = null;
  private key = "";
  private world = new THREE.Vector3();
  private tmp = new THREE.Vector3();

  constructor(
    private parent: HTMLElement,
    private onClick: (sid: string) => void,
  ) {}

  update(s: SessionView | null, boss: Cell | null): void {
    if (!s || !s.wait || !boss || s.status === "closed") {
      this.clear();
      return;
    }
    this.world.set(boss.rect.x + boss.rect.w / 2, ANCHOR_Y, boss.rect.z + 0.6);
    const accessibleLabel = `${REASON_LABEL[s.wait.reason]}: ${sessionName(s).title} te espera`;
    const key = `${s.id}|${s.wait.reason}|${s.wait.since}`;
    if (this.el && key === this.key) {
      if (this.el.getAttribute("aria-label") !== accessibleLabel) this.el.setAttribute("aria-label", accessibleLabel);
      return;
    }
    this.clear();
    this.key = key;
    const label = REASON_LABEL[s.wait.reason];
    const b = document.createElement("button");
    b.type = "button";
    b.className = `wait-marker ${s.wait.reason}`;
    b.setAttribute("aria-label", accessibleLabel);
    b.append(document.createTextNode(`${REASON_ICON[s.wait.reason]} ${label} · `), timeEl(s.wait.since));
    const sid = s.id;
    b.addEventListener("click", () => this.onClick(sid));
    this.parent.appendChild(b);
    this.el = b;
  }

  reposition(width: number, height: number): void {
    const el = this.el;
    if (!el) return;
    this.tmp.copy(this.world).project(camera);
    const visible = Math.abs(this.tmp.x) <= 1.05 && Math.abs(this.tmp.y) <= 1.05;
    el.style.display = visible ? "block" : "none";
    if (!visible) return;
    const x = Math.min(Math.max(((this.tmp.x + 1) / 2) * width, EDGE_PX), Math.max(EDGE_PX, width - EDGE_PX));
    const y = Math.min(Math.max(((1 - this.tmp.y) / 2) * height, EDGE_PX), Math.max(EDGE_PX, height - EDGE_PX));
    el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%) translate(0, -${LIFT_PX}px)`;
  }

  clear(): void {
    this.el?.remove();
    this.el = null;
    this.key = "";
  }
}
