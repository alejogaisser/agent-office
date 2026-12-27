// N2: the island card. A plate (same look as the corner block and the island signs) with the agents of a role and
// their titles and who launched them (ADR 0040), what an agent does, its model, the skills it used and its prompt, folded. The description, the model and the prompt come from
// the agent's definition in the installed plugin (`get_agent_card`, read once per opening, never per delta);
// the state, the used model and the skill names come from the session model. Only `textContent`: nothing here
// is ever parsed as markup, and no path reaches the screen.
import type { TrailRow } from "./task-place";
import type { AgentCard } from "./types";
import { el } from "./ui-kit";
import type { CardAgent, CardPlace, IslandCardModel, RetiredInto } from "./view-models";

const MARKS = { work: "●", wait: "○", done: "✓" } as const;

const TEXT = {
  loading: "Leyendo el plugin…",
  main: "El agente principal de la sesión. No tiene definición en un plugin.",
  nodefMain: "El agente principal de la sesión.",
  builtin: "No viene de un plugin: es un agente integrado de Claude Code o uno de usuario o de proyecto.",
  unknownBuiltin: "No viene de un plugin: es un agente integrado o uno de usuario o de proyecto.",
  missing: "No encontré su definición en los plugins instalados.",
  unreadable: "No pude leer su definición.",
  notInstalled: "Su plugin no está instalado.",
  outside: "Su plugin está fuera de ~/.claude/plugins: no lo leo.",
  noDescription: "Su definición no trae descripción.",
  noSkills: "Ninguna por ahora",
  partial: "Puede faltar alguna: la sesión se leyó en parte.",
  truncated: "Recortado a 32 KB.",
  noMessages: "no informa los mensajes entre agentes.",
  noWaits: "no informa si espera un permiso o una respuesta.",
  noLegs: "sin dato",
  partialLeg: "Parcial: no leí ese tramo entero, puede faltar algún cambio.",
} as const;

const RETIRED_TEXT: Record<RetiredInto, string> = {
  skill: "Este agente se retiró del equipo. Ahora es una skill.",
  codeReviewer: "Este agente se retiró del equipo. Ahora lo cubre Code reviewer.",
  gameTeam: "Este agente se retiró del equipo. Ahora es parte de la skill game-team.",
};

export interface CardTimings {
  openMs: number[];
  updateMs: number[];
  promptMs: number[];
  /** The definition arriving and painting (the answer of `get_agent_card`). */
  arriveMs: number[];
}

type Fetcher = (plugin: string | null, name: string) => Promise<AgentCard>;
type Def = AgentCard | "loading";

/**
 * One agent: its mark, then its title (when it has one) over the time, state and model, and under them the launcher
 * only when the note does not cover it. The spaces are not drawn (grid and flex), they keep the text readable when it
 * is copied or read aloud. The dot stays with the state, so that a model that wraps leaves none loose.
 */
function agentRow(a: CardAgent): HTMLElement {
  const mark = el("span", "voxel-card__mark", MARKS[a.mark]);
  mark.setAttribute("aria-hidden", "true");
  const body = el("span", "voxel-card__agent-body");
  if (a.task !== null) body.append(el("span", "voxel-card__agent-title", a.task), " ");
  const line = el("span", "voxel-card__agent-line");
  line.append(el("span", "voxel-card__agent-head", a.head), "\u00a0· ", el("span", a.warnModel ? "voxel-card__agent-model voxel-card__warn" : "voxel-card__agent-model", a.model));
  body.append(line);
  if (a.launcher !== null) body.append(" ", el("span", `voxel-card__launcher ${a.warnLauncher ? "voxel-card__warn" : "voxel-card__none"}`, a.launcher));
  const row = el("li", "voxel-card__agent");
  row.setAttribute("role", "option");
  row.dataset.mark = a.mark;
  row.append(mark, " ", body);
  return row;
}

/** One leg of the task (ADR 0038): tool and model over its hours, and what it is to the others. */
function legRow(r: TrailRow): HTMLElement {
  const row = el("li", "voxel-card__leg");
  if (r.mark) row.dataset.mark = r.mark;
  const line = el("span", "voxel-card__agent-line");
  line.append(el("span", "voxel-card__agent-head", r.hours));
  for (const tag of [r.mark, r.partial ? "parcial" : null]) if (tag) line.append(" ", el("span", "voxel-card__leg-tag", tag));
  row.append(el("span", "voxel-card__leg-who", `${r.tool} · ${r.model}`), " ", line);
  return row;
}

const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1).replace(".", ",")} KB`;

/** Writes only what changed: setting the same text again still dirties the layout of the whole card. */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export class IslandCard {
  private model: IslandCardModel | null = null;
  private def: Def | null = null;
  private sig = "";
  private token = 0;
  private closers: Array<(hadFocus: boolean) => void> = [];
  private promptOpen = false;
  private promptFilled = false;
  /** ADR 0041: the person that is marked (`CardAgent.id`), while it is in the list. */
  private person: string | null = null;
  /** The row of each agent and what it shows: only the ones that change are built again. */
  private rows = new Map<string, { sig: string; row: HTMLElement }>();
  private rowsSig = "";
  private readonly t: CardTimings = { openMs: [], updateMs: [], promptMs: [], arriveMs: [] };

  private box: HTMLElement | null = null;
  private parts!: {
    mark: HTMLElement; title: HTMLElement; meta: HTMLElement; what: HTMLElement; model: HTMLElement;
    skills: HTMLElement; skillsNote: HTMLElement; prompt: HTMLElement; foot: HTMLElement;
    placeSec: HTMLElement; agentsSec: HTMLElement; agentsNote: HTMLElement; agents: HTMLElement; more: HTMLElement; noMessages: HTMLElement; noWaits: HTMLElement;
  };

  constructor(private readonly root: HTMLElement, private readonly fetchDef: Fetcher) {}

  get openId(): string | null {
    return this.model?.islandId ?? null;
  }

  /** `hadFocus`: the focus was inside of the card, and it is lost with it. */
  onClose(cb: (hadFocus: boolean) => void): void {
    this.closers.push(cb);
  }

  /** DEV only: the cost of each opening, update and prompt unfolding, in ms (`performance.now`, layout forced). */
  timings(): CardTimings {
    return { openMs: [...this.t.openMs], updateMs: [...this.t.updateMs], promptMs: [...this.t.promptMs], arriveMs: [...this.t.arriveMs] };
  }

  /** With `personId`, that agent is marked and brought into sight; without it, none is. */
  open(m: IslandCardModel, personId: string | null = null): void {
    if (this.model?.islandId === m.islandId) {
      this.update(m);
      this.pick(personId);
      return;
    }
    const started = performance.now();
    const token = ++this.token;
    this.model = m;
    this.sig = JSON.stringify(m);
    this.build();
    this.load(m, token);
    this.paint();
    this.pick(personId);
    this.measure(this.t.openMs, started);
  }

  update(m: IslandCardModel | null): void {
    if (!m) {
      this.close();
      return;
    }
    if (!this.model || m.islandId !== this.model.islandId) return;
    const sig = JSON.stringify(m);
    if (sig === this.sig) return;
    // the same delta repaints the HUD and the signs: their pending layout is not the card's cost
    if (import.meta.env.DEV) this.box?.getBoundingClientRect();
    const started = performance.now();
    this.sig = sig;
    // N8B-B2: the selected session closed and the open card now shows one of another tool: drop or ask again
    const otherDefs = (m.kind === "nodef") !== (this.model.kind === "nodef");
    this.model = m;
    if (otherDefs) this.load(m, ++this.token);
    this.paint();
    this.measure(this.t.updateMs, started);
  }

  close(): void {
    if (!this.model) return;
    const hadFocus = this.root.contains(document.activeElement);
    this.token++;
    this.model = null;
    this.def = null;
    this.sig = "";
    this.box = null;
    this.person = null;
    this.rows.clear();
    this.root.replaceChildren();
    for (const cb of this.closers) cb(hadFocus);
  }

  /** The definition of the island shown: asked for once, never for Main nor for a tool that does not inform them. */
  private load(m: IslandCardModel, token: number): void {
    this.promptOpen = false;
    this.promptFilled = false;
    if (m.kind === "main" || m.kind === "nodef") {
      this.def = null;
      return;
    }
    this.def = "loading";
    this.fetchDef(m.plugin, m.agentName!).then(
      (card) => this.arrive(token, card),
      () => this.arrive(token, { status: "unreadable", description: null, model: null, prompt: null, promptBytes: 0, promptTruncated: false, plugin: null, version: null }),
    );
  }

  private measure(into: number[], started: number): void {
    if (!import.meta.env.DEV) return;
    this.box?.getBoundingClientRect(); // layout and text shaping count: that is what the user waits for
    into.push(performance.now() - started);
  }

  private arrive(token: number, card: AgentCard): void {
    if (token !== this.token || !this.model) return; // the card moved on to another island, or closed
    const started = performance.now();
    this.def = card;
    this.paint();
    this.measure(this.t.arriveMs, started);
  }

  /** Marks one agent of the list, or none, and leaves it in sight. */
  private pick(personId: string | null): void {
    this.person = personId;
    this.syncPerson();
    if (personId !== null) this.rows.get(personId)?.row.scrollIntoView({ block: "nearest" });
  }

  /** Says which row is the marked one; the one of an agent that left marks nobody. */
  private syncPerson(): void {
    const list = this.parts.agents;
    let marked: string | null = null;
    for (const [id, { row }] of this.rows) {
      const on = id === this.person;
      if (row.getAttribute("aria-selected") !== String(on)) row.setAttribute("aria-selected", String(on));
      if (on) marked = row.id;
    }
    if (marked === null) list.removeAttribute("aria-activedescendant");
    else list.setAttribute("aria-activedescendant", marked);
  }

  /** The list with the keyboard: the arrows go from one agent to the next. */
  private step(e: KeyboardEvent): void {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const ids = this.model?.agents.map((a) => a.id) ?? [];
    const at = this.person === null ? -1 : ids.indexOf(this.person);
    const last = ids.length - 1;
    const to = { ArrowDown: Math.min(at + 1, last), ArrowUp: at < 0 ? last : Math.max(at - 1, 0), Home: 0, End: last }[e.key];
    if (to === undefined || last < 0) return;
    e.preventDefault();
    this.pick(ids[to]!);
  }

  private build(): void {
    this.rows.clear();
    this.rowsSig = "";
    const mark = el("span", "voxel-card__mark");
    mark.setAttribute("aria-hidden", "true");
    const title = el("h2", "voxel-card__title");
    title.id = "voxel-card-title";
    const close = el("button", "voxel-card__close", "Cerrar");
    close.type = "button";
    close.setAttribute("aria-label", "Cerrar la ficha");
    close.addEventListener("click", () => this.close());
    const head = el("header", "voxel-card__head");
    head.append(mark, title, close);
    const meta = el("p", "voxel-card__meta");
    const what = el("p", "voxel-card__text");
    const model = el("p", "voxel-card__text");
    const skills = el("div", "voxel-card__skills");
    const skillsNote = el("p", "voxel-card__note");
    const prompt = el("div", "voxel-card__sec");
    const placeSec = el("div", "voxel-card__sec");
    const agentsNote = el("p", "voxel-card__note");
    const agents = el("ul", "voxel-card__agents voxel-card__persons");
    agents.tabIndex = 0;
    agents.setAttribute("role", "listbox");
    agents.setAttribute("aria-label", "Agentes");
    agents.addEventListener("keydown", (e) => this.step(e));
    agents.addEventListener("click", (e) => {
      const row = (e.target as HTMLElement).closest(".voxel-card__agent");
      for (const [id, r] of this.rows) if (r.row === row) this.pick(id);
    });
    const more = el("p", "voxel-card__note");
    const noMessages = el("p", "voxel-card__note");
    const agentsSec = this.section("Agentes", agentsNote, agents, more, noMessages);
    const foot = el("div", "voxel-card__foot");
    foot.hidden = true;
    // it goes with the state, which can say «En ejecución» meanwhile
    const noWaits = el("p", "voxel-card__note");
    // the head, the meta line and the footnotes stay put; only the body scrolls
    const body = el("div", "voxel-card__body");
    body.append(
      noWaits,
      agentsSec,
      this.section("Qué hace", what),
      this.section("Modelo", model),
      this.section("Skills usadas", skills, skillsNote),
      prompt,
    );
    const box = el("section", "voxel-card");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "false");
    box.setAttribute("aria-labelledby", "voxel-card-title");
    box.append(
      head, meta, body, foot,
    );
    this.box = box;
    this.parts = { mark, title, meta, what, model, skills, skillsNote, prompt, foot, placeSec, agentsSec, agentsNote, agents, more, noMessages, noWaits };
    this.root.replaceChildren(box);
  }

  private section(label: string, ...body: HTMLElement[]): HTMLElement {
    const sec = el("div", "voxel-card__sec");
    sec.append(el("h3", "voxel-card__label", label), ...body);
    return sec;
  }

  private paint(): void {
    const m = this.model;
    const box = this.box;
    if (!m || !box) return;
    const p = this.parts;
    if (box.dataset.mark !== m.mark) box.dataset.mark = m.mark;
    setText(p.mark, MARKS[m.mark]);
    setText(p.title, m.title);
    setText(p.meta, `${m.statusText} · ${m.timeText} · ${m.tokensText}`);
    setText(p.noWaits, m.waitsInformed ? "" : `${m.toolLabel} ${TEXT.noWaits}`);
    p.noWaits.hidden = m.waitsInformed;
    this.paintPlace(m.place);
    this.paintAgents(m);
    const def = this.def;
    const card = def && def !== "loading" ? def : null;
    const nodefWhat = m.islandId === "main" ? TEXT.nodefMain : `${m.toolLabel} no trae la definición de sus agentes.`;
    setText(p.what, m.kind === "nodef" ? nodefWhat : m.kind === "main" ? TEXT.main : this.whatText(def, m));
    const models = [card?.model ? `${card.model} en el plugin` : null, m.usedModel ? `${m.usedModel} en uso` : null, m.usedModel ? m.served : null].filter(Boolean);
    setText(p.model, models.length ? models.join(" · ") : "Sin dato todavía");
    const noSkills = m.skillsInformed ? TEXT.noSkills : `${m.toolLabel} no informa skills`;
    const skills = JSON.stringify([noSkills, m.skills]);
    if (p.skills.dataset.sig !== skills) {
      p.skills.dataset.sig = skills;
      p.skills.replaceChildren(...(m.skills.length ? m.skills.map((s) => el("span", "voxel-card__skill", s)) : [el("span", "voxel-card__none", noSkills)]));
    }
    setText(p.skillsNote, m.skillsPartial ? TEXT.partial : "");
    p.skillsNote.hidden = !m.skillsPartial;
    this.paintPrompt(card);
  }

  /** The way of the task, or who launched the session; a session alone has no such section. Rebuilt only when it changes. */
  private paintPlace(place: CardPlace | undefined): void {
    const sec = this.parts.placeSec;
    const sig = JSON.stringify(place ?? null);
    if (sec.dataset.sig === sig) return;
    sec.dataset.sig = sig;
    if (!place) {
      sec.remove();
      return;
    }
    sec.replaceChildren();
    if (!sec.isConnected) this.parts.agentsSec.before(sec);
    if (place.launched !== null) {
      sec.append(el("h3", "voxel-card__label", "Origen"), el("p", "voxel-card__text", place.launched));
      return;
    }
    const list = el("ol", "voxel-card__agents");
    list.append(...place.legs.map(legRow));
    sec.append(el("h3", "voxel-card__label", "Recorrido"), place.legs.length > 0 ? list : el("p", "voxel-card__note", TEXT.noLegs));
    if (place.moreLegs > 0) sec.append(el("p", "voxel-card__note", `y ${place.moreLegs} más, de antes`));
    if (place.legs.some((l) => l.partial)) sec.append(el("p", "voxel-card__note", TEXT.partialLeg));
  }

  /** Main has no list: it is not one of the agents. A row is built again only when it changes, and keeps its mark. */
  private paintAgents(m: IslandCardModel): void {
    const p = this.parts;
    p.agentsSec.hidden = m.agents.length === 0;
    setText(p.agentsNote, m.agentsNote);
    const sig = JSON.stringify(m.agents);
    if (this.rowsSig !== sig) {
      this.rowsSig = sig;
      const before = this.rows;
      this.rows = new Map(m.agents.map((a, i) => {
        const sig = JSON.stringify(a);
        const was = before.get(a.id);
        const row = was?.sig === sig ? was.row : agentRow(a);
        row.id = `voxel-card-agent-${i}`; // by its place: the id of an agent does not reach the page
        return [a.id, { sig, row }];
      }));
      p.agents.replaceChildren(...[...this.rows.values()].map((r) => r.row));
      this.syncPerson();
    }
    setText(p.more, m.moreAgents > 0 ? `y ${m.moreAgents} más` : "");
    p.more.hidden = m.moreAgents <= 0;
    setText(p.noMessages, m.messagesInformed ? "" : `${m.toolLabel} ${TEXT.noMessages}`);
    p.noMessages.hidden = m.messagesInformed;
  }

  private whatText(def: Def | null, m: IslandCardModel): string {
    if (!def || def === "loading") return TEXT.loading;
    switch (def.status) {
      case "ok": return def.description || TEXT.noDescription;
      case "builtin": return m.toolDeclared ? TEXT.builtin : TEXT.unknownBuiltin;
      case "missing": return m.retired ? RETIRED_TEXT[m.retired] : TEXT.missing;
      case "unreadable": return TEXT.unreadable;
      case "notInstalled": return TEXT.notInstalled;
      case "outside": return TEXT.outside;
    }
  }

  /** The prompt block exists only for a definition that came back with a prompt; its text is set on first unfolding. */
  private paintPrompt(card: AgentCard | null): void {
    const host = this.parts.prompt;
    const foot = this.parts.foot;
    if (!card || card.status !== "ok" || card.prompt === null) {
      host.replaceChildren();
      host.hidden = true;
      foot.replaceChildren();
      foot.hidden = true;
      return;
    }
    if (!host.hidden && host.firstChild && host.dataset.bytes === String(card.promptBytes)) return;
    host.hidden = false;
    host.dataset.bytes = String(card.promptBytes);
    const details = el("details", "voxel-card__details");
    const summary = el("summary", "voxel-card__summary", `Ver prompt · ${kb(card.promptBytes)}`);
    const pre = el("pre", "voxel-card__prompt");
    details.open = this.promptOpen;
    details.append(summary, pre);
    const fill = (): void => {
      if (this.promptFilled) return;
      const started = performance.now();
      pre.textContent = card.prompt;
      this.promptFilled = true;
      this.measure(this.t.promptMs, started);
    };
    details.addEventListener("toggle", () => {
      this.promptOpen = details.open;
      if (details.open) fill();
    });
    const notes = [card.plugin ? `De ${card.plugin}${card.version ? ` ${card.version}` : ""}, solo lectura.` : null, card.promptTruncated ? TEXT.truncated : null]
      .filter((x): x is string => x !== null);
    host.replaceChildren(details);
    foot.replaceChildren(...notes.map((n) => el("p", "voxel-card__note", n)));
    foot.hidden = notes.length === 0;
  }
}
