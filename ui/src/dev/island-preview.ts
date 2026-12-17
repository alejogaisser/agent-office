import "../theme";
import "../styles.css";
import { createWorld } from "../scene";
import type { WorldModel } from "../view-models";

const seed = new URLSearchParams(location.search).get("seed") ?? "1";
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
world.setWorld(preview);
