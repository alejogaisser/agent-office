// v3 (ADR 0018): a static node graph of the session flow, drawn as inline SVG through the DOM (CSP-safe).
// Colors and strokes come from the `.fg-*` rules in styles.css; nothing is animated.
import type { SessionFlow } from "./types";

const NS = "http://www.w3.org/2000/svg";
const NODE = 8;
const LABEL_CHARS = 14;
const TITLE_ID = "flow-graph-title";

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

function clip(text: string): string {
  return text.length > LABEL_CHARS ? text.slice(0, LABEL_CHARS - 1) + "…" : text;
}

/** Depth of every agent in launch order: Main is 0, what it launches is 1, and so on. Unreached agents sit at 1. */
function depths(view: SessionFlow): number[] {
  const out: number[] = view.agents.map(() => -1);
  const launches = view.edges.filter((e) => e.kind === "launch" && e.to !== null);
  const queue: number[] = [];
  const visit = (root: number, depth: number): void => {
    if (out[root] >= 0) return;
    out[root] = depth;
    queue.push(root);
    while (queue.length) {
      const from = queue.shift()!;
      for (const e of launches) {
        if (e.from === from && e.to !== null && out[e.to] < 0) {
          out[e.to] = out[from] + 1;
          queue.push(e.to);
        }
      }
    }
  };
  visit(0, 0);
  for (const e of launches) if (out[e.from] < 0) visit(e.from, 1);
  return out.map((d) => (d < 0 ? 1 : d));
}

/** `null` when Main launched nobody: the list below already says so. */
export function flowGraph(view: SessionFlow, names: string[], maxNodes = 24): SVGSVGElement | null {
  if (view.summary.launched === 0 || view.agents.length === 0) return null;
  const total = view.agents.length;
  const shown = total > maxNodes ? maxNodes - 1 : total; // the last slot becomes the «+N» node
  const hidden = total - shown;
  const depth = depths(view);
  const maxDepth = Math.max(1, ...depth.slice(0, shown));
  const step = Math.min(70, 80 / maxDepth);

  // Positions: depth rings around Main, agents of one ring spread evenly.
  const rings = new Map<number, number[]>();
  for (let i = 0; i < shown; i++) {
    const list = rings.get(depth[i]) ?? [];
    list.push(i);
    rings.set(depth[i], list);
  }
  const pos: [number, number][] = [];
  for (const [d, members] of rings) {
    members.forEach((agent, k) => {
      if (d === 0) {
        pos[agent] = [0, 0];
        return;
      }
      const angle = -Math.PI / 2 + (2 * Math.PI * (k + 0.5)) / members.length + 0.35;
      pos[agent] = [Math.round(d * step * 1.5 * Math.cos(angle)), Math.round(d * step * Math.sin(angle))];
    });
  }
  const spot = (agent: number): [number, number] | null => (agent < shown ? pos[agent] : null);

  const launched = view.summary.launched;
  const root = svg("svg", { viewBox: "-180 -110 360 220", role: "img", "aria-labelledby": TITLE_ID, class: "fg" });
  const title = svg("title", { id: TITLE_ID });
  title.textContent = `Flujo: Main lanzó ${launched} ${launched === 1 ? "subagente" : "subagentes"}`;
  root.append(title);

  const drawn = view.edges.slice(0, 200);
  for (const e of drawn) {
    if (e.to === null) continue;
    const a = spot(e.from);
    const b = spot(e.to);
    if (!a || !b || e.from === e.to) continue;
    if (e.kind === "launch") {
      root.append(svg("line", { class: "fg-edge", x1: a[0], y1: a[1], x2: b[0], y2: b[1] }));
    } else {
      // Messages and reports are curved so they never hide a launch line.
      const mx = (a[0] + b[0]) / 2 + (b[1] - a[1]) * 0.25;
      const my = (a[1] + b[1]) / 2 - (b[0] - a[0]) * 0.25;
      const cls = "fg-edge fg-edge--msg" + (e.pending ? " fg-edge--pending" : "");
      root.append(svg("path", { class: cls, d: `M${a[0]} ${a[1]} Q${mx} ${my} ${b[0]} ${b[1]}` }));
    }
  }

  for (let i = 0; i < shown; i++) {
    const [x, y] = pos[i];
    const g = svg("g", { class: "fg-node" + (i === 0 ? " fg-node--main" : ""), "data-agent": i });
    g.append(
      svg("rect", { x: x - NODE / 2, y: y - NODE / 2, width: NODE, height: NODE }),
      Object.assign(svg("text", { class: "fg-label", x, y: y + NODE / 2 + 10, "text-anchor": "middle" }), {
        textContent: clip(names[i] ?? String(i)),
      }),
    );
    root.append(g);
  }
  if (hidden > 0) {
    const x = 150;
    const y = 90;
    const g = svg("g", { class: "fg-node fg-node--more" });
    g.append(
      svg("rect", { x: x - NODE / 2, y: y - NODE / 2, width: NODE, height: NODE }),
      Object.assign(svg("text", { class: "fg-label", x, y: y + NODE / 2 + 10, "text-anchor": "middle" }), { textContent: `+${hidden}` }),
    );
    root.append(g);
  }
  return root;
}
