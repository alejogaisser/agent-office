import * as THREE from "three";
import { buildFloorScene, type FloorScene, type Light } from "./floorplan";
import { Labels } from "./labels";
import { lighting } from "./lighting";
import { floorHasAgents, mainOccupiesFloor } from "./floor-occupancy";
import { PeopleShadows } from "./shadows";
import { WaitMarker } from "./marker";
import { animateTyping, buildPerson, disposePerson, setActivity, toolGesture, type Person } from "./person";
import { ambientEnabled, camera, fitToBox, isHidden, requestRender, runTween, scene, setFloorDimmed } from "./renderer";
import { hasTweens, killTween, type Tween } from "./tweens";
import { cancelAll, cancelWalk, canWalk, routeFor, seatOf, walk, walkers, type Spot } from "./walk";
import { sessionName } from "../session-name";
import type { Activity, AgentView, Catalog, Cell, Handoff, ReportEvent, RoleInfo, SessionView, Spawn, TeamSpec } from "../types";
import { WORKING } from "../types";

interface Entry {
  person: Person;
  room: string;
  slot: number;
  toolKey: string;
}

const DESK_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "Bash"]);
const REPORT_HISTORY_LIMIT = 32;
type SeenReport = ReportEvent & { animated: boolean };

/**
 * Pure desk assignment for one room. Agents keep their previous slot when it is still free;
 * new ones take the lowest free slot in `startedAt` order. Slots: desks first, then standing
 * spots, then the room center (overflow). Never throws, whatever the head count.
 */
export function assignDesks(agents: AgentView[], prev: Map<string, number> = new Map()): Map<string, number> {
  const sorted = [...agents].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  const out = new Map<string, number>();
  const used = new Set<number>();
  for (const a of sorted) {
    const s = prev.get(a.id);
    if (s !== undefined && !used.has(s)) {
      out.set(a.id, s);
      used.add(s);
    }
  }
  let next = 0;
  for (const a of sorted) {
    if (out.has(a.id)) continue;
    while (used.has(next)) next++;
    out.set(a.id, next);
    used.add(next);
  }
  return out;
}

interface Placement {
  x: number;
  z: number;
  yaw: number;
  atDesk: boolean;
}

function doorIsSouth(cell: Cell): boolean {
  return Math.abs(cell.door[1] - (cell.rect.z + cell.rect.d)) < 0.01;
}

function placement(cell: Cell, slot: number): Placement {
  const nd = cell.desks.length;
  const faceDoor = doorIsSouth(cell) ? 0 : Math.PI;
  if (slot < nd) {
    const s = seatOf(cell, slot);
    return { x: s.x, z: s.z, yaw: s.yaw, atDesk: true };
  }
  const k = slot - nd;
  if (k < cell.standing.length) {
    const [x, z] = cell.standing[k];
    return { x, z, yaw: faceDoor, atDesk: false };
  }
  const n = k - cell.standing.length;
  return {
    x: cell.rect.x + cell.rect.w / 2 + ((n % 3) - 1) * 0.7,
    z: cell.rect.z + cell.rect.d / 2 + Math.floor(n / 3) * 0.6,
    yaw: faceDoor,
    atDesk: false,
  };
}

function spotOf(cell: Cell, slot: number): Spot {
  const nd = cell.desks.length;
  if (slot < nd) return { desk: [cell.key, slot] };
  if (slot - nd < cell.standing.length) return { stand: [cell.key, slot - nd] };
  return { door: cell.key };
}

export class OfficeScene {
  sessionId: string | null = null;
  floorKey: string | null = null;
  private catalog: Catalog | null = null;
  private team: TeamSpec | null = null;
  private fs: FloorScene | null = null;
  private session: SessionView | null = null;
  private people = new Map<string, Entry>();
  private slots = new Map<string, number>();
  private couriers = new Set<Person>();
  private peopleShadows = new PeopleShadows();
  private lightRevision = -1;
  private pending = new Set<string>();
  private liveWalks = new Set<Person>();
  private toolTweens = new Map<Person, Tween>();
  private reportsSeen = new Map<string, SeenReport[]>();
  private motionEpoch = 0;
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private gen = 0;
  private labels: Labels;
  private marker: WaitMarker;
  private sign: HTMLElement;
  private overlay: HTMLElement;
  private tmp = new THREE.Vector3();
  private courierSeq = 0;
  private ambientWasEnabled = false;
  private bubblePositionsDirty = true;
  private activityNote: HTMLDivElement;
  private activityNoteId = 0;

  constructor(overlay: HTMLElement, sign: HTMLElement, onMarker: (sid: string) => void) {
    this.overlay = overlay;
    this.sign = sign;
    this.labels = new Labels(overlay);
    this.marker = new WaitMarker(overlay, onMarker);
    this.activityNote = document.createElement("div");
    this.activityNote.className = "scene-activity";
    this.activityNote.hidden = true;
    overlay.append(this.activityNote);
    this.reducedMotion.addEventListener("change", () => {
      if (this.reducedMotion.matches) this.cancelLiveMotion();
    });
  }

  setCatalog(c: Catalog): void {
    this.catalog = c;
  }

  teamSpec(key: string | null): TeamSpec | null {
    return this.catalog?.teams.find((t) => t.key === key) ?? null;
  }

  private clear(): void {
    this.peopleShadows.dispose();
    this.lightRevision = -1;
    this.gen++;
    this.cancelLiveMotion();
    cancelAll();
    for (const e of this.people.values()) disposePerson(e.person);
    for (const c of this.couriers) disposePerson(c);
    this.people.clear();
    this.couriers.clear();
    this.slots.clear();
    this.pending.clear();
    this.activityNote.hidden = true;
    this.labels.clear();
    this.marker.clear();
    this.fs?.dispose();
    this.fs = null;
  }

  /** Settle new cues on hide or reduced motion. Existing handoffs have their own lifecycle. */
  cancelLiveMotion(): void {
    this.motionEpoch++;
    for (const actor of this.liveWalks) cancelWalk(actor);
    this.liveWalks.clear();
    for (const [person, tween] of this.toolTweens) {
      killTween(tween);
      toolGesture(person, 1);
    }
    this.toolTweens.clear();
  }

  discardReports(sessionsRemoved: string[]): void {
    for (const id of sessionsRemoved) this.reportsSeen.delete(id);
  }

  private allowLiveMotion(): boolean {
    return !this.reducedMotion.matches && !isHidden();
  }

  private noteActivity(text: string): number {
    this.activityNote.textContent = text;
    this.activityNote.hidden = false;
    return ++this.activityNoteId;
  }

  private finishActivity(id: number, text: string): void {
    if (id === this.activityNoteId) this.noteActivity(text);
  }

  /** Full rebuild for a (newly selected) building and floor. */
  buildFloor(s: SessionView | null, floor: string | null): void {
    const changingFloor = this.sessionId !== null && this.sessionId === s?.id && this.floorKey !== floor;
    this.clear();
    this.session = s;
    this.sessionId = s?.id ?? null;
    this.floorKey = floor;
    this.team = this.teamSpec(floor);
    if (!s || !this.team) {
      this.marker.update(null, null);
      this.updateSign(null);
      requestRender();
      return;
    }
    this.fs = buildFloorScene(this.team);
    scene.add(this.fs.group);
    this.labels.build(this.team.plan.cells, this.team.label);
    fitToBox(this.fs.box, changingFloor);
    this.sync(s);
    this.updateSign(s);
    requestRender();
  }

  /** Applies a delta: handoffs first (they reserve spawn slots and busy walkers), then the diff. */
  applyDelta(s: SessionView, handoffs: Handoff[], spawns: Spawn[] = [], reports: ReportEvent[] = []): void {
    this.session = s;
    if (!this.team || !this.fs) return;
    const jobs: (() => Promise<void>)[] = [];
    const coordinated = new Set<string>();
    const newSpawns = spawns.filter((spawn) => spawn.sessionId === s.id
      && !this.people.has(spawn.agentId) && !this.pending.has(spawn.agentId));
    for (const h of handoffs) {
      if (h.sessionId !== s.id) continue;
      if (h.kind === "spawn") coordinated.add(h.toAgentId);
      const report = h.kind === "return" ? reports.find((candidate) => candidate.sessionId === h.sessionId
        && candidate.fromAgentId === h.fromAgentId && candidate.toAgentId === h.toAgentId) : undefined;
      const job = this.prepare(h, s, report);
      if (job) jobs.push(job);
    }
    this.sync(s, true);
    for (const j of jobs) void j();
    for (const spawn of newSpawns) {
      if (!coordinated.has(spawn.agentId)) void this.enter(spawn.agentId, "stairs");
    }
    for (const report of reports) {
      if (report.sessionId === s.id) this.acceptReport(report);
    }
    requestRender();
  }

  // ---- state sync ---------------------------------------------------------

  private roomCell(room: string): Cell | undefined {
    const cells = this.team!.plan.cells;
    return cells.find((c) => c.key === room) ?? cells.find((c) => c.key === `${this.team!.key}-other`);
  }

  private bossCell(): Cell {
    return this.team!.plan.cells.find((c) => c.kind === "boss")!;
  }

  /** Brings people, monitors, lights and labels in line with the session state. */
  private sync(s: SessionView, live = false): void {
    const team = this.team;
    const fs = this.fs;
    if (!team || !fs) return;
    const byRoom = new Map<string, AgentView[]>();
    const doneByRoom = new Map<string, number>();
    const occupants = new Map<string, { agent: AgentView; cell: Cell }>();
    for (const a of s.agents) {
      if (a.id === "main" || a.role.team !== team.key) continue;
      const cell = this.roomCell(a.role.room);
      if (!cell) continue;
      if (a.activity === "done") {
        doneByRoom.set(cell.key, (doneByRoom.get(cell.key) ?? 0) + 1);
        continue;
      }
      occupants.set(a.id, { agent: a, cell });
      let list = byRoom.get(cell.key);
      if (!list) byRoom.set(cell.key, (list = []));
      list.push(a);
    }
    const main = s.agents.find((a) => a.id === "main");
    const mainHere = !!main && mainOccupiesFloor(s, team.key);
    const boss = this.bossCell();
    if (main && mainHere) occupants.set("main", { agent: main, cell: boss });

    // desks
    for (const list of byRoom.values()) {
      const prev = new Map<string, number>();
      for (const a of list) {
        const p = this.slots.get(a.id);
        if (p !== undefined) prev.set(a.id, p);
      }
      for (const [id, slot] of assignDesks(list, prev)) this.slots.set(id, slot);
    }
    if (main && mainHere) this.slots.set("main", 0);

    // people
    for (const [id, e] of [...this.people]) {
      if (occupants.has(id) || e.person.busy) continue;
      this.stopTool(e.person);
      disposePerson(e.person);
      this.people.delete(id);
      this.slots.delete(id);
    }
    for (const [id, { agent, cell }] of occupants) {
      if (this.pending.has(id)) continue;
      const slot = this.slots.get(id) ?? 0;
      let e = this.people.get(id);
      if (!e) {
        const person = buildPerson(agent.role, id, this.overlay);
        scene.add(person.root);
        e = { person, room: cell.key, slot, toolKey: "" };
        this.people.set(id, e);
      } else {
        e.room = cell.key;
        e.slot = slot;
      }
      const pl = placement(cell, slot);
      if (!e.person.busy) {
        e.person.root.position.set(pl.x, 0, pl.z);
        e.person.root.rotation.y = pl.yaw;
      }
      setActivity(e.person, agent, pl.atDesk);
      if (id === "main" && s.wait && e.person.bubble) e.person.bubble.style.display = "none";
      const tool = pl.atDesk && agent.toolName && WORKING.has(agent.activity) && DESK_TOOLS.has(agent.toolName)
        ? agent.toolName : null;
      const toolKey = tool ? `${tool}:${agent.activitySince}` : "";
      if (toolKey !== e.toolKey) {
        e.toolKey = toolKey;
        this.stopTool(e.person);
        if (tool && live && !e.person.busy) this.playTool(e.person, agent.role.label, tool);
      }
    }

    const monitorActivities = new Map<number, Activity>();
    for (const [id, e] of this.people) {
      const monitor = fs.monitor(e.room, e.slot);
      const occ = occupants.get(id);
      if (monitor !== undefined && occ) monitorActivities.set(monitor, occ.agent.activity);
    }
    fs.setMonitorActivities(monitorActivities);

    // lights and tallies
    for (const o of fs.cells.values()) {
      const c = o.cell;
      if (c.kind !== "role" && c.kind !== "other" && c.kind !== "boss") continue;
      let light: Light = "dark";
      if (c.kind === "boss") {
        if (main && mainHere) light = WORKING.has(main.activity) ? "lit" : "dim";
      } else {
        const list = byRoom.get(c.key) ?? [];
        if (list.some((a) => WORKING.has(a.activity))) light = "lit";
        else if (list.length > 0) light = "dim";
      }
      fs.setRoomLight(c.key, light);
      this.labels.setTally(c.key, doneByRoom.get(c.key) ?? 0);
    }
    this.bubblePositionsDirty = true;
    this.updateSign(s); // also refreshes the head count after walks end
    this.marker.update(s, boss);
    this.marker.reposition(this.overlay.clientWidth, this.overlay.clientHeight);
  }

  private stopTool(person: Person): void {
    const tween = this.toolTweens.get(person);
    if (tween) killTween(tween);
    this.toolTweens.delete(person);
  }

  private playTool(person: Person, role: string, tool: string): void {
    const note = this.noteActivity(`${role} · ${tool}`);
    if (!this.allowLiveMotion()) return;
    const tween = runTween(tool === "Bash" ? 720 : 960, (t) => toolGesture(person, t), () => {
      this.toolTweens.delete(person);
      this.finishActivity(note, `Última acción · ${role} · ${tool}`);
    });
    this.toolTweens.set(person, tween);
  }

  private async enter(id: string, access: Spot): Promise<void> {
    const entry = this.people.get(id);
    const plan = this.team?.plan;
    if (!entry || !plan || entry.person.busy || this.liveWalks.has(entry.person)) return;
    const cell = this.roomCell(entry.room);
    if (!cell) return;
    const role = this.session?.agents.find((agent) => agent.id === id)?.role.label;
    if (!role) return;
    if (!this.allowLiveMotion() || !canWalk()) {
      this.noteActivity(`${role} · Llegó al puesto`);
      return;
    }
    const person = entry.person;
    const gen = this.gen;
    const route = routeFor(plan, access, spotOf(cell, entry.slot));
    const location = placement(cell, entry.slot);
    // Overflow uses the door in the routing graph, then settles at its assigned standing spot.
    if (entry.slot >= cell.desks.length + cell.standing.length) route.push(new THREE.Vector3(location.x, 0, location.z));
    const note = this.noteActivity(`${role} · Entrando al piso`);
    this.liveWalks.add(person);
    this.stopTool(person);
    if (person.bubble) person.bubble.style.display = "none";
    await walk(person, route, { smooth: true, endAction: location.atDesk ? "sit" : undefined, finalYaw: location.yaw });
    if (gen !== this.gen) return;
    this.liveWalks.delete(person);
    if (this.session) this.sync(this.session);
    this.finishActivity(note, `${role} · Llegó al puesto`);
    requestRender();
  }

  private rememberReport(report: ReportEvent, animated: boolean): boolean {
    let seen = this.reportsSeen.get(report.sessionId);
    if (!seen) {
      seen = [];
      this.reportsSeen.set(report.sessionId, seen);
      if (this.reportsSeen.size > REPORT_HISTORY_LIMIT) {
        this.reportsSeen.delete(this.reportsSeen.keys().next().value!);
      }
    }
    const alias = report.fromAgentId.startsWith("spawn:");
    if (seen.some((previous) => {
      if (previous.seq === report.seq && previous.atMs === report.atMs) return true;
      if (previous.toAgentId !== report.toAgentId) return false;
      if (previous.fromAgentId === report.fromAgentId && previous.atMs === report.atMs) return true;
      // The parser can emit the same report again once a transient spawn ID resolves.
      return previous.animated && (alias || previous.fromAgentId.startsWith("spawn:"))
        && Math.abs(previous.atMs - report.atMs) <= 160;
    })) return false;
    seen.push({ ...report, animated });
    if (seen.length > REPORT_HISTORY_LIMIT) seen.shift();
    return true;
  }

  private acceptReport(report: ReportEvent): void {
    const from = this.people.get(report.fromAgentId);
    const to = this.people.get(report.toAgentId);
    const sender = this.session?.agents.find((agent) => agent.id === report.fromAgentId);
    const plan = this.team?.plan;
    const animated = !!(from && to && from !== to && sender && plan && !from.person.busy && !to.person.busy
      && !this.liveWalks.has(from.person) && this.allowLiveMotion() && canWalk());
    if (!this.rememberReport(report, animated)) return;
    if (animated && from && to && plan && sender) void this.deliver(from, to, plan, sender.role.label);
    else if (sender) this.noteActivity(`${sender.role.label} · Informe entregado`);
  }

  private reportRoute(from: Entry, to: Entry, plan: TeamSpec["plan"]): THREE.Vector3[] | null {
    const source = this.roomCell(from.room);
    const target = this.roomCell(to.room);
    if (!source || !target) return null;
    const location = placement(target, to.slot);
    const route = routeFor(plan, spotOf(source, from.slot), spotOf(target, to.slot));
    if (route.length < 2) return null;
    route[0] = from.person.root.position.clone();
    if (location.atDesk) {
      route[route.length - 1] = new THREE.Vector3(location.x - Math.sin(location.yaw) * 0.54, 0, location.z - Math.cos(location.yaw) * 0.54);
    }
    return route;
  }

  private async deliver(from: Entry, to: Entry, plan: TeamSpec["plan"], role: string): Promise<void> {
    const route = this.reportRoute(from, to, plan);
    if (!route) return;
    const person = from.person;
    const gen = this.gen;
    const epoch = this.motionEpoch;
    const note = this.noteActivity(`${role} · Lleva un informe`);
    this.liveWalks.add(person);
    this.stopTool(person);
    if (person.bubble) person.bubble.style.display = "none";
    await walk(person, route, { smooth: true, carry: true, deliver: true });
    if (gen !== this.gen) return;
    this.finishActivity(note, `${role} · Informe entregado`);
    if (epoch === this.motionEpoch && this.liveWalks.has(person)) {
      await walk(person, route.reverse(), { smooth: true });
      if (gen !== this.gen) return;
    }
    this.liveWalks.delete(person);
    if (this.session) this.sync(this.session);
    requestRender();
  }

  // ---- handoff animations -----------------------------------------------

  /** Reserves what the handoff needs and returns the animation to run after the sync. */
  private prepare(h: Handoff, s: SessionView, report?: ReportEvent): (() => Promise<void>) | null {
    const team = this.team!;
    const plan = team.plan;
    const gen = this.gen;
    const alive = (): boolean => gen === this.gen;
    const boss = this.bossCell();

    if (h.kind === "spawn") {
      const agent = s.agents.find((a) => a.id === h.toAgentId);
      const relay = h.relayFromAgentId ? s.agents.find((a) => a.id === h.relayFromAgentId) : undefined;
      const relayTeam = relay?.role.team ?? null;
      const down = relayTeam && h.toTeam ? this.floorOf(h.toTeam) < this.floorOf(relayTeam) : false;

      if (relay && relayTeam === team.key && h.toTeam !== team.key) {
        // from-floor: a courier carries a box from the room to the stairs and leaves
        const from = this.roomCell(relay.role.room);
        if (!from || !canWalk()) return null;
        return async () => {
          const c = this.makeCourier(s);
          await walk(c, routeFor(plan, { desk: [from.key, 0] }, "stairs"), {
            carry: true,
            endAction: down ? "sink" : "vanish",
          });
          this.dropCourier(c);
        };
      }
      if (h.toTeam !== team.key || !agent || this.people.has(agent.id) || this.pending.has(agent.id)) return null;
      const room = this.roomCell(agent.role.room);
      if (!room) return null;
      this.pending.add(agent.id);
      const arrive = (): void => {
        if (!alive()) return;
        this.pending.delete(agent.id);
        if (this.session) this.sync(this.session);
        void this.enter(agent.id, { door: room.key });
        requestRender();
      };
      if (!canWalk()) {
        // over the walker cap: skip the walk and jump to the end state
        this.pending.delete(agent.id);
        return null;
      }
      if (relay) {
        // to-floor: a courier rises from the stairs and walks to the room door
        return async () => {
          const c = this.makeCourier(s);
          await walk(c, routeFor(plan, "stairs", { door: room.key }), { carry: true, endAction: "rise" });
          if (!alive()) return;
          arrive();
          this.dropCourier(c);
        };
      }
      // main walks to the room door, the new agent appears, main walks back
      const mainEntry = this.people.get("main");
      return async () => {
        const useMain = !!mainEntry && !mainEntry.person.busy;
        const actor = useMain ? mainEntry!.person : this.makeCourier(s);
        if (useMain) actor.busy = true;
        await walk(actor, routeFor(plan, "boss", { door: room.key }), { endAction: useMain ? undefined : "vanish" });
        if (!alive()) return;
        actor.busy = true; // keep the sync from seating main while it walks back
        arrive();
        if (useMain) {
          const seat = seatOf(boss, 0);
          await walk(actor, routeFor(plan, { door: room.key }, "boss"), { endAction: "sit", finalYaw: seat.yaw });
          if (!alive()) return;
          if (this.session) this.sync(this.session);
        } else {
          this.dropCourier(actor);
        }
        requestRender();
      };
    }

    // return: the agent walks to the boss door (or the stairs when the parent is on another floor)
    const e = this.people.get(h.fromAgentId);
    if (!e || h.fromTeam !== team.key) return null;
    if (this.liveWalks.delete(e.person)) cancelWalk(e.person);
    if (e.person.busy) return null;
    const cell = this.roomCell(e.room);
    if (!cell || !canWalk()) return null;
    const person = e.person;
    this.stopTool(person);
    person.busy = true;
    if (person.bubble) person.bubble.style.display = "none";
    const toStairs = h.toTeam !== null && h.toTeam !== team.key;
    // Handback can finish an agent in the same delta. Let its existing return deliver the report.
    const recipient = report && !toStairs && this.allowLiveMotion() ? this.people.get(report.toAgentId) : undefined;
    const deliveryRoute = recipient && recipient !== e && !recipient.person.busy ? this.reportRoute(e, recipient, plan) : null;
    const delivery = !!(report && deliveryRoute && this.rememberReport(report, true));
    const role = s.agents.find((a) => a.id === h.fromAgentId)?.role.label;
    return async () => {
      if (delivery && deliveryRoute) {
        const note = this.noteActivity(`${role ?? "Agente"} · Lleva un informe`);
        await walk(person, deliveryRoute, { smooth: true, deliver: true, carry: true, endAction: "vanish" });
        if (alive()) this.finishActivity(note, `${role ?? "Agente"} · Informe entregado`);
      } else {
        const route = routeFor(plan, spotOf(cell, e.slot), toStairs ? "stairs" : { door: "boss" });
        await walk(person, route, { endAction: toStairs ? "sink" : "vanish" });
      }
      if (!alive()) return;
      disposePerson(person);
      this.people.delete(h.fromAgentId);
      this.slots.delete(h.fromAgentId);
      if (this.session) this.sync(this.session);
      requestRender();
    };
  }

  private floorOf(team: string): number {
    return this.catalog?.teams.find((t) => t.key === team)?.floor ?? 0;
  }

  private makeCourier(s: SessionView): Person {
    const main = s.agents.find((a) => a.id === "main");
    const role: RoleInfo = main?.role ?? { key: "main", label: "Main", color: "#F2C14E", team: null, room: "boss" };
    const c = buildPerson(role, `courier-${this.courierSeq++}`, null);
    c.busy = true;
    for (const m of c.meshes) m.userData.agentId = "main";
    scene.add(c.root);
    this.couriers.add(c);
    return c;
  }

  private dropCourier(c: Person): void {
    this.couriers.delete(c);
    this.bubblePositionsDirty = true;
    disposePerson(c);
    requestRender();
  }

  // ---- queries and per-frame ---------------------------------------------

  private updateSign(s: SessionView | null): void {
    if (!s || !this.team) {
      setFloorDimmed(false);
      this.sign.replaceChildren();
      this.sign.hidden = true;
      return;
    }
    const occupied = floorHasAgents(s, this.team);
    setFloorDimmed(!occupied);
    this.sign.hidden = false;
    const name = sessionName(s);
    const session = name.detail ? `${name.title} · ${name.detail}` : name.title;
    const heading = this.team.label;
    const n = this.people.size;
    const extra = s.archivedDone > 0 ? ` · ${s.archivedDone} archivados` : "";
    const count = occupied ? `${n} ${n === 1 ? "agente" : "agentes"}${extra}` : "Sin agentes";
    const text = [`${session} · Piso ${this.team.floor}`, heading, count];
    if (!this.sign.firstElementChild) {
      for (const cls of ["sign-project", "sign-title", "sign-count"]) {
        const line = document.createElement("span");
        line.className = cls;
        this.sign.append(line);
      }
    }
    text.forEach((value, index) => {
      const line = this.sign.children[index];
      if (line.textContent !== value) line.textContent = value;
    });
  }


  pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const e of this.people.values()) out.push(...e.person.meshes);
    for (const c of this.couriers) out.push(...c.meshes);
    return out;
  }

  repositionLabels(width: number, height: number): void {
    this.bubblePositionsDirty = true;
    this.labels.reposition(width, height);
    this.marker.reposition(width, height);
  }

  debug(): { floor: string; lit: number; dim: number; dark: number; walkers: number; cells: number; decor: FloorScene["decor"] | null } {
    const n = this.fs?.lightCounts() ?? { lit: 0, dim: 0, dark: 0 };
    return { floor: this.floorKey ?? "-", ...n, walkers: walkers(), cells: this.labels.count(), decor: this.fs?.decor ?? null };
  }

  /** Per-frame: ambient motion and speech bubble positions. */
  frame(now: number, width: number, height: number): void {
    if (this.lightRevision !== lighting.revision) {
      this.fs?.applyLighting();
      this.lightRevision = lighting.revision;
    }
    const ambient = ambientEnabled();
    if (ambient || this.ambientWasEnabled) this.fs?.animateAmbient(now, ambient);
    const resetTyping = this.ambientWasEnabled && !ambient;
    this.ambientWasEnabled = ambient;
    const updateBubbles = this.bubblePositionsDirty || hasTweens();
    this.bubblePositionsDirty = false;
    if (this.fs && (updateBubbles || walkers() > 0)) {
      const roots = [...this.people.values()].map(({ person }) => person.root);
      for (const courier of this.couriers) roots.push(courier.root);
      this.peopleShadows.update(scene, roots);
    }
    for (const e of this.people.values()) {
      const p = e.person;
      if (!this.toolTweens.has(p) && (ambient || resetTyping)) animateTyping(p, ambient ? now : 0);
      if (!updateBubbles || !p.bubble || p.bubble.style.display === "none") continue;
      this.tmp.set(0, 1.98, 0);
      p.root.localToWorld(this.tmp);
      this.tmp.project(camera);
      p.bubble.style.transform = `translate(${((this.tmp.x + 1) / 2) * width}px, ${((1 - this.tmp.y) / 2) * height}px) translate(-50%, -100%)`;
    }
  }
}
