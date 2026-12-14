import * as THREE from "three";
import { camera } from "./renderer";
import type { Cell } from "../types";
import type { Mark } from "../view-models";

/** One DOM label per cell. Positions change only when the camera changes, not every frame. */
export class Labels {
  private items = new Map<string, { el: HTMLDivElement; world: THREE.Vector3; base: string }>();
  private tmp = new THREE.Vector3();

  constructor(private parent: HTMLElement) {}

  build(cells: Cell[], team: string): void {
    this.clear();
    for (const c of cells) {
      const el = document.createElement("div");
      el.className = "cell-label cell-" + c.kind;
      const label = c.kind === "stairs" ? c.label + " · " + team : c.label;
      el.textContent = label;
      this.parent.appendChild(el);
      this.items.set(c.key, {
        el,
        world: new THREE.Vector3(c.rect.x + c.rect.w / 2, 1.0, c.rect.z + 0.6),
        base: label,
      });
    }
  }

  /** Keep the room name and its completed tally; the individuals show their own state. */
  set(key: string, state: { done: number; light: "lit" | "dim" | "dark" }): void {
    const it = this.items.get(key);
    if (!it) return;
    const text = state.done > 0 ? `${it.base} ✓${state.done}` : it.base;
    if (it.el.textContent !== text) it.el.textContent = text;
    if (it.el.dataset.light !== state.light) it.el.dataset.light = state.light;
  }

  count(): number {
    return this.items.size;
  }

  reposition(width: number, height: number): void {
    for (const it of this.items.values()) {
      this.tmp.copy(it.world).project(camera);
      const visible = Math.abs(this.tmp.x) <= 1.05 && Math.abs(this.tmp.y) <= 1.05;
      it.el.style.display = visible ? "block" : "none";
      if (visible) {
        it.el.style.transform = `translate(${((this.tmp.x + 1) / 2) * width}px, ${((1 - this.tmp.y) / 2) * height}px) translate(-50%, -50%)`;
      }
    }
  }

  clear(): void {
    for (const it of this.items.values()) it.el.remove();
    this.items.clear();
  }
}

interface Callout {
  plate: HTMLDivElement;
  name: HTMLElement;
  mark: HTMLElement;
  status: HTMLElement;
  world: THREE.Vector3;
}

/** A plate per assigned place. Its leader points to the desk, even while the agent walks. */
export class Callouts {
  private items = new Map<string, Callout>();
  private projected = new THREE.Vector3();

  constructor(private parent: HTMLElement) {}

  build<T>(occupants: ReadonlyMap<string, T>, anchor: (occupant: T, id: string, out: THREE.Vector3) => void): void {
    for (const [id, callout] of this.items) {
      if (occupants.has(id)) continue;
      callout.plate.remove();
      this.items.delete(id);
    }

    for (const [id, occupant] of occupants) {
      let callout = this.items.get(id);
      if (!callout) {
        const plate = document.createElement("div");
        plate.className = "scene-callout";
        plate.dataset.agentId = id;

        const name = document.createElement("strong");
        name.className = "scene-callout__name";
        const statusRow = document.createElement("span");
        statusRow.className = "scene-callout__status";
        const mark = document.createElement("span");
        mark.className = "scene-callout__mark";
        mark.setAttribute("aria-hidden", "true");
        const status = document.createElement("span");
        status.className = "scene-callout__text";

        statusRow.append(mark, status);
        plate.append(name, statusRow);
        this.parent.append(plate);

        callout = { plate, name, mark, status, world: new THREE.Vector3() };
        this.items.set(id, callout);
      }
      anchor(occupant, id, callout.world);
    }
  }

  set(agentId: string, state: { name: string; mark: Mark; text: string }): void {
    const callout = this.items.get(agentId);
    if (!callout) return;
    if (callout.name.textContent !== state.name) callout.name.textContent = state.name;
    if (callout.status.textContent !== state.text) callout.status.textContent = state.text;
    if (callout.plate.dataset.mark !== state.mark) {
      callout.plate.dataset.mark = state.mark;
      callout.mark.textContent = state.mark === "done" ? "✓" : "";
    }
  }

  reposition(width: number, height: number): void {
    if (width === 0 || height === 0) return;
    for (const { plate, world } of this.items.values()) {
      const { x, y } = this.projected.copy(world).project(camera);
      const visible = Math.abs(x) <= 1.05 && Math.abs(y) <= 1.05;
      if (plate.hidden === visible) plate.hidden = !visible;
      if (!visible) continue;
      const transform = `translate(${((x + 1) / 2) * width}px, ${((1 - y) / 2) * height}px)`;
      if (plate.style.transform !== transform) plate.style.transform = transform;
    }
  }

  /** Place the notice clear of Claude's plate, without moving the desk anchor. */
  separateMarker(marker: HTMLElement): void {
    const main = this.items.get("main")?.plate;
    if (!main || main.hidden || marker.style.display === "none") return;
    const plate = main.getBoundingClientRect();
    const notice = marker.getBoundingClientRect();
    if (plate.width === 0 || notice.width === 0 || plate.right <= notice.left || plate.left >= notice.right
        || plate.bottom <= notice.top || plate.top >= notice.bottom) return;

    const gap = 8;
    const bounds = this.parent.getBoundingClientRect();
    const offsets = [
      { x: 0, y: plate.top - notice.bottom - gap },
      { x: 0, y: plate.bottom - notice.top + gap },
      { x: plate.left - notice.right - gap, y: 0 },
      { x: plate.right - notice.left + gap, y: 0 },
    ];
    offsets.sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - Math.abs(b.x) - Math.abs(b.y));
    const offset = offsets.find(({ x, y }) => notice.left + x >= bounds.left && notice.right + x <= bounds.right
      && notice.top + y >= bounds.top && notice.bottom + y <= bounds.bottom);
    if (offset) marker.style.transform += ` translate(${offset.x}px, ${offset.y}px)`;
  }

  clear(): void {
    for (const { plate } of this.items.values()) plate.remove();
    this.items.clear();
  }
}
