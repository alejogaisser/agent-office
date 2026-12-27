// Fase 1 (C0): the contract between the data lane and the scene lane. Types only: Codex implements
// `createWorld` (scene/index.ts), `createHud` (hud.ts) and `createChat` (chat.ts) against these shapes.
// Changing any signature here needs a new hash and an entry in the coordination note.
import type { ChatLine, CornerModel, HotbarModel, WaitDialog, WorldModel } from "./view-models";

export interface RelayEvent {
  /** `message`: whoever wrote -> the one written to. `relay` (ADR 0043): from the one whose report was carried, deduced. */
  kind: "spawn" | "return" | "report" | "message" | "relay";
  fromAgentId: string;
  toAgentId: string;
  /** `message` and `relay`: the person at each end (`PersonModel.id`); absent when an end is not a person. */
  fromPersonId?: string;
  toPersonId?: string;
  atMs: number;
  /** A sibling leg that only exists in the dev fixture; never invented for real sessions. */
  fixtureOnly?: boolean;
}

export interface WorldDebug {
  calls: number;
  voxels: number;
  islands: number;
  packets: number;
  pulses: number;
  expansions: number;
  frames: number;
  fit: string;
  buildMs: number;
}

/** N7: side of the edge arrow that triggered a session change: -1 = left (older), 1 = right (newer). */
export type TravelDir = -1 | 1;

export interface WorldApi {
  /**
   * N7: when `travel` is given and `sessionId` changes between two non-null models, the scene flies through the
   * clouds toward that side before swapping the world. Without `travel` (or with the same session) it acts as always.
   */
  setWorld(m: WorldModel | null, travel?: TravelDir): void;
  /**
   * N7: neighbour sessions, nearest first. The scene prepares their layout in idle time (at most 6 kept, LRU)
   * and never draws them. Cheap to call repeatedly; stale jobs are dropped.
   */
  preload(models: WorldModel[]): void;
  /**
   * `spawn` goes parent -> island; `return` and `report` go island -> parent and the destination pulses.
   * A `spawn` toward an island that just arrived in `setWorld` triggers the expansion: the island builds
   * itself block by block and the bridge grows from the parent.
   */
  relay(ev: RelayEvent): void;
  focus(agentId: string | null): void;
  setAmbient(fps: number, on: boolean): void;
  setMinimized(m: boolean): void;
  requestRender(): void;
  /**
   * N2: a click on an island or on its sign (left button, no modifiers, no drag) reports the island id (`main` or
   * `role:<key>`) and the person clicked (`PersonModel.id`), null when it was not one. A team hub reports nothing. A
   * double click still flies to the island.
   */
  onPick(cb: (islandId: string, personId: string | null) => void): void;
  resize(): void;
  debug(): WorldDebug;
}

/** The scene factory: `canvas` for WebGL, `overlay` for the sharp DOM labels. */
export type CreateWorld = (canvas: HTMLCanvasElement, overlay: HTMLElement) => WorldApi;

export interface HudHandlers {
  onSelect(id: string): void;
  /** ADR 0055: a row of «Esperan»: the task of that session, with what it asks. */
  onWait(sessionId: string): void;
  onDismiss(id: string): void;
  onConsumo(): void;
  onOptions(): void;
  onHistory(): void;
}

/** Corner block + minimal session selector + gear + history button. */
export interface HudApi {
  render(corner: CornerModel, bar: HotbarModel, h: HudHandlers): void;
}
export type CreateHud = (root: HTMLElement) => HudApi;

/** `say` is a passing box (it fades); a wait stays until decided; the history is hidden by default. */
export interface ChatApi {
  /** At most the last 5 lines wait for their turn, besides the ones that ask for something; all of them stay in the history. */
  say(line: ChatLine): void;
  /** N8B-B2: `emptyText` is what an empty history says (a tool without history says so). */
  setHistory(lines: ChatLine[], emptyText?: string): void;
  /** Another session is on screen: drops the box and the lines still queued from the previous one, except the urgent ones. */
  hush(): void;
  toggleHistory(open?: boolean): void;
  /**
   * `request` tells apart what is asked: drawn again it keeps the focus and the scroll, and another one takes neither.
   * `news`: it is another one for the user too, and not the same that can be answered no more.
   */
  setWait(d: WaitDialog | null, choices: (host: HTMLElement) => void, request: string | null, news: boolean): void;
  onSpeaker(cb: (agentId: string) => void): void;
}
export type CreateChat = (root: HTMLElement) => ChatApi;
