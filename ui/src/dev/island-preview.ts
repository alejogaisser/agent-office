import "../theme";
import "../styles.css";
import "./kit-preview.css";
import { createWorld } from "../scene";
import { catalogSpec } from "../scene/kit/kit.mjs";
import { FAILED_TEXT, type IslandModel, type WorldModel } from "../view-models";
import type { TravelDir } from "../world-api";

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
    mark: "wait", statusText: "Vista de prueba", timeText: "", tokensText: "", startedAt: 0, team: null, people: [],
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
} else if (query.get("fixture") === "equipos") {
  // N1: four teams and ten islands with Main (four hubs): software 3, general 2, product 3 (all done) and a content writer.
  const agents: [string, string, boolean][] = [
    ["software-architect", "software", false], ["software-engineer", "software", false], ["software-test-engineer", "software", false],
    ["Explore", "general", false], ["general-purpose", "general", false],
    ["product-discovery", "product", true], ["product-spec", "product", true], ["product-ux", "product", true],
    ["content-writer", "content", false],
  ];
  const model: WorldModel = {
    ...preview, sessionId: "visual-equipos", title: "Equipos · 4 nudos", elapsedText: "",
    main: { ...preview.main, name: "Main" },
    islands: agents.map(([roleKey, team, done], index) => ({
      ...preview.main, roleKey, agentId: `role:${roleKey}`, parentId: "main", name: roleKey, timeText: "0 min", team,
      mark: done ? "done" as const : "wait" as const, startedAt: index + 1,
    })),
    activeAgentId: "role:software-engineer",
  };
  (window as unknown as { __ao: { world: () => WorldModel } }).__ao = { world: () => model };
  world.setWorld(model);
} else if (query.get("fixture") === "viaje") {
  // N7: four sessions of the scene alone (no HUD) to travel between: 0 only Main, 1 = lod, 2 = equipos, 3 a large one
  // (24 agents in 5 teams: Main, 5 hubs and 24 islands = 30). `?session=k` loads session k; `__ao.travel(k, dir)` flies to it.
  const teamOf = (key: string) => key.startsWith("software-") ? "software" : key.startsWith("product-") ? "product"
    : key.startsWith("game-") ? "game" : key.startsWith("content-") ? "content" : "general";
  const agent = (roleKey: string, agentId: string, parentId: string, team: string, startedAt: number): IslandModel => ({
    ...preview.main, roleKey, agentId, parentId, name: roleKey, timeText: "0 min", team, startedAt,
  });
  const lodRoles = [
    "software-architect", "software-engineer", "software-test-engineer", "software-debugger",
    "software-docs-writer", "Explore", "general-purpose", "product-spec",
    "game-programmer", "software-security-reviewer", "content-writer",
  ];
  const lod: WorldModel = {
    ...preview, sessionId: "viaje-lod", title: "Archipiélago · 12 islas", elapsedText: "",
    main: { ...preview.main, name: "Main" },
    islands: lodRoles.map((roleKey, index) => agent(roleKey, `role:${roleKey}`, index < 8 ? "main" : `role:${lodRoles[index - 8]}`, teamOf(roleKey), index + 1)),
    activeAgentId: "role:software-engineer",
  };
  const teams: [string, string][] = [
    ["software-architect", "software"], ["software-engineer", "software"], ["software-test-engineer", "software"],
    ["Explore", "general"], ["general-purpose", "general"],
    ["product-discovery", "product"], ["product-spec", "product"], ["product-ux", "product"],
    ["content-writer", "content"],
  ];
  const equipos: WorldModel = {
    ...preview, sessionId: "viaje-equipos", title: "Equipos · 4 nudos", elapsedText: "",
    main: { ...preview.main, name: "Main" },
    islands: teams.map(([roleKey, team], index) => ({
      ...agent(roleKey, `role:${roleKey}`, "main", team, index + 1), mark: team === "product" ? "done" as const : "wait" as const,
    })),
    activeAgentId: "role:software-engineer",
  };
  const bigRoles: [string, string][] = [
    ...["software-architect", "software-engineer", "software-test-engineer", "software-debugger", "software-docs-writer",
      "software-security-reviewer"].map((r): [string, string] => [r, "software"]),
    ...["product-discovery", "product-spec", "product-ux", "product-research", "product-docs"].map((r): [string, string] => [r, "product"]),
    ...["game-programmer", "game-designer", "game-tester", "game-artist", "game-docs"].map((r): [string, string] => [r, "game"]),
    ...["content-writer", "content-editor", "content-scout", "content-docs"].map((r): [string, string] => [r, "content"]),
    ...["Explore", "general-purpose", "plan-helper", "general-memory"].map((r): [string, string] => [r, "general"]),
  ];
  const big: WorldModel = {
    ...preview, sessionId: "viaje-grande", title: "Grande · 30 islas", elapsedText: "",
    main: { ...preview.main, name: "Main" },
    islands: bigRoles.map(([roleKey, team], index) => agent(roleKey, `big:${index}`, "main", team, index + 1)),
    activeAgentId: "big:0",
  };
  const one: WorldModel = { ...preview, sessionId: "viaje-uno", title: "Uno", elapsedText: "", main: { ...preview.main, name: "Main" } };
  const models = [one, lod, equipos, big];
  let current = Math.min(3, Math.max(0, Number(query.get("session") ?? "1") || 0));
  let grown = 0;
  const picks: string[] = [];
  world.onPick((id) => picks.push(id));
  const fixture = {
    world: () => models[current],
    /** Flies to session `k` (right when `k` is later than the current one, unless `dir` says otherwise). */
    travel(k: number, dir?: TravelDir) {
      const travel: TravelDir = dir ?? (k > current ? 1 : -1);
      current = k;
      world.setWorld(models[k], travel);
    },
    preload(ks: number[]) { world.preload(ks.map((k) => models[k])); },
    /** The islands picked by a click so far (the trip tests check that none is picked while it lasts). */
    picks: () => picks,
    clear() { world.setWorld(null); },
    /** An agent of a team the session lacks, with its hub: the combined add of the worst case. */
    grow(k: number) {
      const model = models[k];
      const team = ["finance", "design", "legal", "ops"].find((t) => !model.islands.some((i) => i.team === t))!;
      const added = agent("Explore", `grow:${k}:${grown++}`, "main", team, 1000 + grown);
      models[k] = { ...model, islands: [...model.islands, added] };
      if (k === current) world.setWorld(models[k]);
    },
    /** A role of the session is archived: its island leaves. */
    archive(k: number, agentId: string) {
      models[k] = { ...models[k], islands: models[k].islands.filter((i) => i.agentId !== agentId) };
      if (k === current) world.setWorld(models[k]);
    },
  };
  (window as unknown as { __ao: typeof fixture }).__ao = fixture;
  world.setWorld(models[current]);
} else if (query.get("fixture") === "mundo") {
  // ADR 0057: the world is whatever the test asks for (test-detail.mjs). It starts with Main alone; `__ao.show(agents)` puts
  // these islands, each [role, team, persons (1), mark (wait; `error` is a wait that says so)], with the role as its id. A role without a design of its own is a `refugio`.
  let model: WorldModel = { ...preview, sessionId: "mundo", title: "Mundo", elapsedText: "", main: { ...preview.main, name: "Main" } };
  const fixture = {
    world: () => model,
    /** The islands picked by a click so far. */
    picks: [] as string[],
    show(agents: [role: string, team: string, people?: number, mark?: IslandModel["mark"] | "error"][]) {
      model = {
        ...model,
        islands: agents.map(([roleKey, team, people = 1, state], index) => ({
          ...preview.main, roleKey, agentId: `role:${roleKey}`, parentId: "main", name: roleKey, timeText: "0 min", team, startedAt: index + 1,
          ...(state && { mark: state === "error" ? "wait" as const : state, statusText: state === "error" ? FAILED_TEXT : "" }),
          people: Array.from({ length: people }, (_, i) => ({ id: `${roleKey}:${i}`, mark: state === "error" ? "wait" as const : state ?? "work" as const, statusText: state === "error" ? FAILED_TEXT : "", name: `${roleKey} ${i}`,
            title: null, model: null, startedAt: index + 1 + i / 100 })),
        })),
      };
      world.setWorld(model);
    },
  };
  world.onPick((id) => fixture.picks.push(id));
  (window as unknown as { __ao: typeof fixture }).__ao = fixture;
  world.setWorld(model);
} else world.setWorld(preview);
