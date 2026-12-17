import "../theme";
import "../styles.css";
import { createWorld } from "../scene";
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
    mark: "wait", statusText: "Vista de prueba", timeText: "", tokensText: "", startedAt: 0,
  },
  islands: [],
  archived: 0,
  activeAgentId: null,
};
if (query.get("fixture") === "lod") {
  const roles = [
    "software-architect", "software-engineer", "software-test-engineer", "software-debugger",
    "software-docs-writer", "Explore", "general-purpose", "product-spec",
    "game-programmer", "software-security-reviewer", "content-writer",
  ];
  const model: WorldModel = {
    ...preview, sessionId: "visual-lod", title: "Archipiélago · 12 islas", elapsedText: "",
    main: { ...preview.main, name: "Main" },
    islands: roles.map((roleKey, index) => ({
      ...preview.main, roleKey, agentId: `role:${roleKey}`,
      parentId: index < 8 ? "main" : `role:${roles[index - 8]}`,
      name: roleKey, timeText: "0 min",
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
