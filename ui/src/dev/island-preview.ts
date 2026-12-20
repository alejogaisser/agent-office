import "../theme";
import "../styles.css";
import "./kit-preview.css";
import { createWorld } from "../scene";
import { catalogSpec } from "../scene/kit/kit.mjs";
import type { WorldModel } from "../view-models";

const query = new URLSearchParams(location.search);
const seed = query.get("seed") ?? "1";
const world = createWorld(document.querySelector<HTMLCanvasElement>("#scene")!, document.querySelector<HTMLElement>("#overlay")!);
const preview: WorldModel = {
  sessionId: "island-preview",
  title: "Isla de prueba",
  elapsedText: `Semilla ${seed}`,
  stage: null,
  main: {
    agentId: "main", parentId: null, roleKey: "", name: "Isla de prueba",
    mark: "wait", statusText: "Vista de prueba", timeText: "", tokensText: "", startedAt: 0, team: null,
  },
  islands: [],
  archived: 0,
  activeAgentId: null,
};
if (query.get("island") === "role") {
  // F8: neutral model for the isolated role view, so no text names the role (V-AC3 sheet).
  world.setWorld({
    ...preview, sessionId: "role-preview", title: "Isla", elapsedText: "",
    main: { ...preview.main, name: "Isla", statusText: "" },
  });
} else if (query.get("kit") === "1") {
  const kitModel: WorldModel = {
    ...preview, sessionId: "kit-catalog", title: "Kit arquitectónico", elapsedText: `${catalogSpec.length} piezas`,
    main: { ...preview.main, name: "Kit arquitectónico", statusText: "Catálogo del kit" },
  };
  const legend = document.createElement("aside");
  legend.className = "kit-legend";
  legend.setAttribute("aria-label", "Piezas del kit");
  for (const [row, title] of [["back", "Atrás"], ["front", "Adelante"]] as const) {
    const heading = document.createElement("h2");
    heading.textContent = title;
    const list = document.createElement("ol");
    for (const spec of catalogSpec.filter((item) => item.row === row)) {
      const item = document.createElement("li");
      item.textContent = spec.label;
      list.append(item);
    }
    legend.append(heading, list);
  }
  document.querySelector("#stage")!.append(legend);
  world.setWorld(kitModel);
} else if (query.get("fixture") === "lod") {
  const roles = [
    "software-architect", "software-engineer", "software-test-engineer", "software-debugger",
    "software-docs-writer", "Explore", "general-purpose", "product-spec",
    "game-programmer", "software-security-reviewer", "content-writer",
  ];
  // N1: the fixture has no core, so the team of each role is spelled out here.
  const teamOf = (key: string) => key.startsWith("software-") ? "software" : key.startsWith("product-") ? "product"
    : key.startsWith("game-") ? "game" : key.startsWith("content-") ? "content" : "general";
  const model: WorldModel = {
    ...preview, sessionId: "visual-lod", title: "Archipiélago · 12 islas", elapsedText: "",
    main: { ...preview.main, name: "Main" },
    islands: roles.map((roleKey, index) => ({
      ...preview.main, roleKey, agentId: `role:${roleKey}`,
      parentId: index < 8 ? "main" : `role:${roles[index - 8]}`,
      name: roleKey, timeText: "0 min", team: teamOf(roleKey),
    })),
    activeAgentId: "role:software-engineer",
  };
  const fixture = {
    world: () => model,
    setCount(count: number) {
      const islands = model.islands.slice(0, Math.max(0, count - 1));
      world.setWorld({ ...model, islands, activeAgentId: islands.at(-1)?.agentId ?? null });
    },
  };
  (window as unknown as { __ao: typeof fixture }).__ao = fixture;
  if (query.get("staged") === "1") fixture.setCount(1);
  else world.setWorld(model);
} else world.setWorld(preview);
