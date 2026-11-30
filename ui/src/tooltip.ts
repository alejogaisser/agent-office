import * as THREE from "three";
import { camera, isHidden } from "./scene/renderer";
import type { AgentView } from "./types";

const FILE_TOOLS = new Set(["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"]);

export function basename(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

export function targetLabel(a: AgentView): string {
  if (!a.target) return "";
  if (a.toolName && FILE_TOOLS.has(a.toolName)) return basename(a.target);
  return a.target.slice(0, 60);
}

export function mmss(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function fmt(n: number): string {
  return n >= 10_000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

export function tokensLabel(a: AgentView): string {
  const p = a.tokens.partial ? ">=" : "";
  return `${p}${fmt(a.tokens.output)} / ${p}${fmt(a.tokens.context)}`;
}

interface Deps {
  canvas: HTMLCanvasElement;
  el: HTMLElement;
  pickables: () => THREE.Object3D[];
  agentFor: (id: string) => AgentView | undefined;
}

const ACTIVITIES: Record<AgentView["activity"], string> = {
  thinking: "pensando",
  writing: "escribiendo",
  reading: "leyendo",
  running: "ejecutando",
  browsing: "navegando",
  delegating: "delegando",
  planning: "planificando",
  tool: "usando una herramienta",
  waiting: "en espera",
  sleeping: "en reposo",
  done: "terminó",
  error: "con un error",
};

function currentAction(agent: AgentView): string {
  const activity = agent.activity;
  const verb = activity === "writing" && (agent.toolName === "Edit" || agent.toolName === "MultiEdit"
    || agent.toolName === "NotebookEdit") ? "editando" : ACTIVITIES[activity];
  if (activity === "waiting" || activity === "sleeping" || activity === "done" || activity === "error") {
    return verb;
  }
  const detail = targetLabel(agent) || (activity === "tool" ? agent.toolName?.slice(0, 60) : "");
  return detail ? verb + " " + detail : verb;
}

/** Raycasts only against people, at most 30 times a second during pointer movement. */
export function initTooltip(d: Deps): void {
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const stage = d.el.parentElement!;
  const title = document.createElement("div");
  const duration = document.createElement("div");
  const tokens = document.createElement("div");
  title.className = "tt-title";
  d.el.replaceChildren(title, duration, tokens);
  d.el.setAttribute("role", "tooltip");
  Object.assign(d.el.style, {
    backgroundColor: "#11141a",
    boxSizing: "border-box",
    whiteSpace: "normal",
    overflowWrap: "anywhere",
  });

  let last = -Infinity;
  let timer: number | null = null;
  let trackedMesh: THREE.Object3D | null = null;
  let clientX = 0;
  let clientY = 0;

  function hide(): void {
    trackedMesh = null;
    d.el.hidden = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function place(r: DOMRect): boolean {
    const margin = 4;
    const gap = 14;
    const x = clientX - r.left;
    const y = clientY - r.top;
    d.el.style.maxWidth = Math.max(0, Math.min(300, r.width - margin * 2)) + "px";
    d.el.hidden = false;
    const width = d.el.offsetWidth;
    const height = d.el.offsetHeight;
    const rightLimit = r.width - width - margin;
    const bottomLimit = r.height - height - margin;
    if (rightLimit < margin || bottomLimit < margin) return false;
    const clamp = (value: number, max: number): number => Math.max(margin, Math.min(value, max));
    const centeredX = clamp(x - width / 2, rightLimit);
    const centeredY = clamp(y - height / 2, bottomLimit);
    const occupied = [...stage.querySelectorAll("#sign, .wait-marker, .wait-pill, #panel-pill, #viewctl")]
      .flatMap((el) => el.getClientRects().length ? [el.getBoundingClientRect()] : []);
    const candidates = [
      [x + gap, centeredY],
      [x - width - gap, centeredY],
      [centeredX, y + gap],
      [centeredX, y - height - gap],
    ];
    for (const [left, top] of candidates) {
      if (left < margin || top < margin || left > rightLimit || top > bottomLimit) continue;
      const screenX = r.left + left;
      const screenY = r.top + top;
      const overlaps = occupied.some((box) => screenX < box.right + margin
        && screenX + width > box.left - margin
        && screenY < box.bottom + margin
        && screenY + height > box.top - margin);
      if (overlaps) continue;
      d.el.style.transform = "translate(" + left + "px, " + top + "px)";
      return true;
    }
    return false;
  }

  function refresh(fromPointer: boolean): void {
    if (isHidden()) return hide();
    const r = d.canvas.getBoundingClientRect();
    if (!r.width || !r.height || clientX < r.left || clientY < r.top
      || clientX >= r.right || clientY >= r.bottom) return hide();

    const meshes = d.pickables();
    if (!fromPointer && (!trackedMesh || !meshes.includes(trackedMesh))) return hide();
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, 1 - ((clientY - r.top) / r.height) * 2);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(meshes, false)[0]?.object;
    const id = hit?.userData.agentId as string | undefined;
    const agent = id ? d.agentFor(id) : undefined;
    if (!agent || !hit || (!fromPointer && id !== trackedMesh?.userData.agentId)) return hide();

    trackedMesh = hit;
    title.textContent = agent.role.label + " · " + currentAction(agent);
    duration.textContent = "Activo " + mmss(Date.now() - agent.activitySince);
    tokens.textContent = "Tokens " + tokensLabel(agent);
    if (!place(r)) return hide();
    if (timer === null) timer = window.setInterval(() => refresh(false), 1000);
  }

  d.canvas.addEventListener("pointermove", (event) => {
    clientX = event.clientX;
    clientY = event.clientY;
    const now = performance.now();
    if (now - last < 1000 / 30) return;
    last = now;
    refresh(true);
  });
  d.canvas.addEventListener("pointerleave", hide);
  d.canvas.addEventListener("pointercancel", hide);
  document.addEventListener("visibilitychange", () => {
    if (isHidden()) hide();
  });
}
