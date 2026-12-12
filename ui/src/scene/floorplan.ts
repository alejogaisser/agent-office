import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MONITOR_COLOR } from "./palette";
import { Mesher, P, chair, desk, stairs } from "./props";
import { COMMON_LABELS, buildCommon, buildFloorDecor, type DecorCounts } from "./decor";
import { GENERIC_OFFICE, THEMES } from "./themes";
import { lighting } from "./lighting";
import { sceneColor, type SceneColorName } from "../theme";
import { WORKING } from "../types";
import type { Activity, Cell, Rect, TeamSpec } from "../types";

export type Light = "lit" | "dim" | "dark";

const LOCAL_DESK_X = [1.2, 3.0, 4.8];
const WALL_H = 0.7;
const WALL_T = 0.15;
const DOOR_W = 1.4;
const TOP = 2.4;
const EDGE_ANGLE = 30; // degrees: faces flatter than this draw no line
const HALO_SIDES = 24;
const HALO_Y = 0.02;

// v3 (ADR 0018): a hidden-line wireframe. The fill is near-black and writes depth, the edges are
// 1 px lines and the room state is a vertex-color write (no per-room lights, no material swaps).
const rgb = (name: SceneColorName): THREE.Color => new THREE.Color(sceneColor(name));
const FILL = rgb("fill");
const FLOOR: Record<Light, THREE.Color> = { dark: rgb("floorDark"), dim: rgb("floorDim"), lit: rgb("floorLit") };
const STRUCT_EDGE: Record<Light, THREE.Color> = { dark: rgb("edgeDark"), dim: rgb("edgeDim"), lit: rgb("edgeLit") };
const PROP_EDGE: Record<Light, THREE.Color> = { dark: rgb("propDark"), dim: rgb("propDim"), lit: rgb("propLit") };
const NEUTRAL_EDGE = rgb("edgeNeutral");
const HALO_CORE = rgb("haloCore");
const BLACK = new THREE.Color(0x000000);
const SCREEN_OFF = sceneColor("screenOff");

const fillMat = new THREE.MeshBasicMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
const edgeMat = new THREE.LineBasicMaterial({ vertexColors: true });
const haloMat = new THREE.MeshBasicMaterial({
  vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
});

const screenGeo = new THREE.BoxGeometry(0.6, 0.38, 0.04);
const screenPanelMat = new THREE.MeshBasicMaterial();

function doorSouth(c: Cell): boolean {
  return Math.abs(c.door[1] - (c.rect.z + c.rect.d)) < 0.01;
}

/** Cell-local (door on +z) to world. */
export function localToWorld(c: Cell, lx: number, lz: number): [number, number] {
  return doorSouth(c) ? [c.rect.x + lx, c.rect.z + lz] : [c.rect.x + c.rect.w - lx, c.rect.z + c.rect.d - lz];
}

/** A slice of a merged vertex buffer: first vertex and vertex count. */
type Range = [number, number];

export interface CellObj {
  cell: Cell;
  light: Light;
  /** Floor vertices in the fill geometry. */
  floor: Range;
  /** Structure (floor, walls, door posts) and props edges in the edge geometry. */
  structEdges: Range;
  propEdges: Range;
  /** Index of the halo's center vertex, or -1 when the room has no halo. */
  halo: number;
  monitors: number[];
}

export interface FloorScene {
  team: TeamSpec;
  group: THREE.Group;
  box: THREE.Box3;
  cells: Map<string, CellObj>;
  decor: DecorCounts;
  /** Milliseconds this floor took to build (F3 `build`). */
  buildMs: number;
  setRoomLight(key: string, light: Light): void;
  /** Index of this desk's instance in the floor-wide screen batch. */
  monitor(cellKey: string, i: number): number | undefined;
  setMonitorActivities(activities: ReadonlyMap<number, Activity>): void;
  /** Counts of lit/dim/dark among the boss and role rooms. */
  lightCounts(): { lit: number; dim: number; dark: number };
  /** World position of the room's center on the floor (a new vector), or null for an unknown key. */
  cellCenter(key: string): THREE.Vector3 | null;
  /** Line segments drawn for this floor. */
  edgeCount(): number;
  animateAmbient(now: number, enabled: boolean): void;
  applyLighting(): void;
  dispose(): void;
}

function walls(m: Mesher, w: number, d: number): void {
  const h = WALL_H;
  const color = P.dark; // inert: every vertex color is rewritten from the tokens
  m.box(WALL_T / 2, 0, d / 2, WALL_T, h, d, color);
  m.box(w - WALL_T / 2, 0, d / 2, WALL_T, h, d, color);
  m.box(w / 2, 0, WALL_T / 2, w, h, WALL_T, color);
  const gap = DOOR_W / 2;
  const left = w / 2 - gap;
  m.box(left / 2, 0, d - WALL_T / 2, left, h, WALL_T, color);
  m.box(w - left / 2, 0, d - WALL_T / 2, left, h, WALL_T, color);
  // door frame posts
  m.box(w / 2 - gap, 0, d - WALL_T / 2, 0.1, 1.2, 0.2, color);
  m.box(w / 2 + gap, 0, d - WALL_T / 2, 0.1, 1.2, 0.2, color);
}

/** Two meshers per cell: `struct` (floor, walls, door posts) and `props` (everything else). */
function buildCell(c: Cell, floor: number, counts: DecorCounts): { struct: THREE.BufferGeometry; props: THREE.BufferGeometry | null; floorVertices: number } {
  const south = doorSouth(c);
  const { w, d } = c.rect;
  const struct = new Mesher();
  struct.setCellFrame(c.rect, south);
  struct.push(0, 0);
  struct.box(w / 2, -0.1, d / 2, w, 0.1, d, P.dark);
  const floorVertices = struct.colorLength / 3;
  walls(struct, w, d);

  const m = new Mesher();
  m.setCellFrame(c.rect, south);
  m.push(0, 0);
  const common = COMMON_LABELS.has(c.key);
  const theme = c.kind === "other" ? GENERIC_OFFICE : THEMES[c.key] ?? THEMES[c.kind];
  if (common) buildCommon(m, c.key);
  else for (const prop of theme?.objects ?? []) prop(m);
  if (c.kind === "role") {
    counts.roleRooms++;
    counts.themed += theme?.objects.length ?? 0;
  }
  if (c.kind === "lounge" && !common) {
    m.push(0, 0);
    m.cyl(0.5, 0, d / 2, 0.22, 0.3, P.pot);
  }
  if (c.kind === "stairs") stairs(m, floor < 5, floor > 1);
  if (c.kind === "role" || c.kind === "other" || c.kind === "boss") {
    const xs = c.kind === "boss" ? [6] : LOCAL_DESK_X;
    for (const x of xs) {
      desk(m, x, 2.3, 0, c.kind === "boss" ? P.darkWood : P.wood);
      chair(m, x, 1.45, 0, c.kind === "boss" ? P.darkWood : P.navy);
      counts.equippedDesks++;
    }
    // floor lamp in the near-left corner
    m.push(0, 0);
    m.cyl(0.4, 0, 0.45, 0.14, 0.04, P.dark);
    m.cyl(0.4, 0.04, 0.45, 0.025, 1.3, P.metal);
  }
  const hasProps = m.colorLength > 0;
  return { struct: struct.build(), props: hasProps ? m.build() : null, floorVertices };
}

function paint(colors: Float32Array, [start, count]: Range, color: THREE.Color, scale = 1): void {
  for (let i = start * 3; i < (start + count) * 3; i += 3) {
    colors[i] = color.r * scale;
    colors[i + 1] = color.g * scale;
    colors[i + 2] = color.b * scale;
  }
}

/** Merged room geometry (fill, edges, halos) and an instanced batch for all the desk screens. */
export function buildFloorScene(team: TeamSpec): FloorScene {
  const t0 = performance.now();
  const plan = team.plan;
  const group = new THREE.Group();
  const cells = new Map<string, CellObj>();
  const floorDecor = buildFloorDecor(plan);
  const screenCount = plan.cells.reduce((count, cell) => count + cell.desks.length, 0);
  const screens = new THREE.InstancedMesh(screenGeo, screenPanelMat, screenCount);
  const screenTransform = new THREE.Object3D();
  const screenColor = new THREE.Color();
  const screenActivities: (Activity | "off")[] = Array.from({ length: screenCount }, () => "off");
  const activeScreens = new Map<number, Activity>();
  let screenIndex = 0;

  const fillParts: THREE.BufferGeometry[] = [];
  let fillVertices = 0;
  const addFill = (g: THREE.BufferGeometry): number => {
    const start = fillVertices;
    fillParts.push(g);
    fillVertices += g.getAttribute("position").count;
    return start;
  };
  const edgeParts: THREE.BufferGeometry[] = [];
  let edgeVertices = 0;
  const addEdges = (g: THREE.BufferGeometry): Range => {
    const e = new THREE.EdgesGeometry(g, EDGE_ANGLE);
    const count = e.getAttribute("position").count;
    if (count === 0) {
      e.dispose();
      return [edgeVertices, 0];
    }
    e.setAttribute("color", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    edgeParts.push(e);
    const range: Range = [edgeVertices, count];
    edgeVertices += count;
    return range;
  };
  const haloPos: number[] = [];
  const haloIndex: number[] = [];

  for (const c of plan.cells) {
    const { struct, props, floorVertices } = buildCell(c, team.floor, floorDecor.counts);
    const floorStart = addFill(struct);
    const structEdges = addEdges(struct);
    let propEdges: Range = [edgeVertices, 0];
    if (props) {
      addFill(props);
      propEdges = addEdges(props);
    }
    const light: Light = c.kind === "lounge" || c.kind === "stairs" ? "dim" : "dark";
    const obj: CellObj = { cell: c, light, floor: [floorStart, floorVertices], structEdges, propEdges, halo: -1, monitors: [] };
    if (c.kind === "role" || c.kind === "other" || c.kind === "boss") {
      const [cx, cz] = rectCenter(c.rect);
      const r = 0.55 * Math.min(c.rect.w, c.rect.d);
      const base = haloPos.length / 3;
      obj.halo = base;
      haloPos.push(cx, HALO_Y, cz);
      for (let i = 0; i < HALO_SIDES; i++) {
        const a = (i * Math.PI * 2) / HALO_SIDES;
        haloPos.push(cx + r * Math.cos(a), HALO_Y, cz + r * Math.sin(a));
        haloIndex.push(base, base + 1 + i, base + 1 + ((i + 1) % HALO_SIDES));
      }
      for (const [x, z, rot] of c.desks) {
        screenTransform.position.set(x - Math.sin(rot) * 0.2, 1.08, z - Math.cos(rot) * 0.2);
        screenTransform.rotation.y = rot;
        screenTransform.updateMatrix();
        screens.setMatrixAt(screenIndex, screenTransform.matrix);
        screens.setColorAt(screenIndex, screenColor.setHex(SCREEN_OFF));
        obj.monitors.push(screenIndex);
        screenIndex++;
      }
    }
    cells.set(c.key, obj);
  }

  // Everything below is neutral: decor detail, corridors and the slab under the building.
  const neutralStart = edgeVertices;
  addFill(floorDecor.detail);
  addEdges(floorDecor.detail);
  const cm = new Mesher();
  cm.setOrigin(0, 0, 0);
  cm.push(0, 0);
  cm.box(plan.width / 2, -0.6, plan.depth / 2, plan.width + 0.4, 0.5, plan.depth + 0.4, P.dark);
  for (const r of plan.corridors) cm.box(r.x + r.w / 2, -0.1, r.z + r.d / 2, r.w, 0.1, r.d, P.dark);
  const corridorGeo = cm.build();
  addFill(corridorGeo);
  addEdges(corridorGeo);
  const neutral: Range = [neutralStart, edgeVertices - neutralStart];

  const fillGeo = mergeGeometries(fillParts);
  const edgeGeo = mergeGeometries(edgeParts);
  if (!fillGeo || !edgeGeo) throw new Error("Cannot merge office room geometry");
  for (const g of fillParts) g.dispose();
  for (const g of edgeParts) g.dispose();
  floorDecor.dispose();
  fillParts.length = 0;
  edgeParts.length = 0;
  fillGeo.deleteAttribute("normal");

  const fillColors = fillGeo.getAttribute("color") as THREE.BufferAttribute;
  fillColors.setUsage(THREE.DynamicDrawUsage);
  paint(fillColors.array as Float32Array, [0, fillVertices], FILL);
  const edgeColors = edgeGeo.getAttribute("color") as THREE.BufferAttribute;
  edgeColors.setUsage(THREE.DynamicDrawUsage);

  const haloGeo = new THREE.BufferGeometry();
  haloGeo.setAttribute("position", new THREE.Float32BufferAttribute(haloPos, 3));
  const haloColors = new THREE.BufferAttribute(new Float32Array(haloPos.length), 3);
  haloColors.setUsage(THREE.DynamicDrawUsage);
  haloGeo.setAttribute("color", haloColors);
  haloGeo.setIndex(haloIndex);

  const fill = new THREE.Mesh(fillGeo, fillMat);
  fill.matrixAutoUpdate = false;
  const edges = new THREE.LineSegments(edgeGeo, edgeMat);
  edges.matrixAutoUpdate = false;
  const halos = new THREE.Mesh(haloGeo, haloMat);
  halos.matrixAutoUpdate = false;
  group.add(fill, edges, halos);

  /** Non-lit edges follow the neutral brightness of the hour; lit colors are never scaled. */
  function paintEdges(o: CellObj): void {
    const colors = edgeColors.array as Float32Array;
    const scale = o.light === "lit" ? 1 : lighting.level;
    paint(colors, o.structEdges, STRUCT_EDGE[o.light], scale);
    paint(colors, o.propEdges, PROP_EDGE[o.light], scale);
  }

  function setLight(o: CellObj, l: Light): void {
    o.light = l;
    paint(fillColors.array as Float32Array, o.floor, FLOOR[l]);
    paintEdges(o);
    if (o.halo >= 0) {
      const c = l === "lit" ? HALO_CORE : BLACK;
      const colors = haloColors.array as Float32Array;
      colors[o.halo * 3] = c.r;
      colors[o.halo * 3 + 1] = c.g;
      colors[o.halo * 3 + 2] = c.b;
    }
    fillColors.needsUpdate = true;
    edgeColors.needsUpdate = true;
    haloColors.needsUpdate = true;
  }

  function paintNeutral(): void {
    paint(edgeColors.array as Float32Array, neutral, NEUTRAL_EDGE, lighting.level);
  }

  for (const room of cells.values()) setLight(room, room.light);
  paintNeutral();

  screens.count = screenIndex;
  if (screens.instanceColor) screens.instanceColor.setUsage(THREE.DynamicDrawUsage);
  if (screenIndex > 0) group.add(screens);

  const box = new THREE.Box3(new THREE.Vector3(0, -0.5, 0), new THREE.Vector3(plan.width, TOP, plan.depth));

  return {
    team,
    group,
    box,
    cells,
    decor: floorDecor.counts,
    buildMs: performance.now() - t0,
    setRoomLight(key, l) {
      const o = cells.get(key);
      if (o && o.light !== l) setLight(o, l);
    },
    monitor(key, i) {
      return cells.get(key)?.monitors[i];
    },
    setMonitorActivities(activities) {
      activeScreens.clear();
      let changed = false;
      for (let i = 0; i < screenIndex; i++) {
        const activity = activities.get(i) ?? "off";
        if (activity !== "off" && WORKING.has(activity)) activeScreens.set(i, activity);
        if (screenActivities[i] === activity) continue;
        screenActivities[i] = activity;
        screens.setColorAt(i, screenColor.setHex(activity === "off" ? SCREEN_OFF : MONITOR_COLOR[activity]));
        changed = true;
      }
      if (changed && screens.instanceColor) screens.instanceColor.needsUpdate = true;
    },
    lightCounts() {
      const n = { lit: 0, dim: 0, dark: 0 };
      for (const o of cells.values()) {
        if (o.cell.kind === "role" || o.cell.kind === "other" || o.cell.kind === "boss") n[o.light]++;
      }
      return n;
    },
    cellCenter(key) {
      const o = cells.get(key);
      if (!o) return null;
      const [x, z] = rectCenter(o.cell.rect);
      return new THREE.Vector3(x, 0, z);
    },
    edgeCount() {
      return edgeVertices / 2;
    },
    applyLighting() {
      for (const room of cells.values()) paintEdges(room);
      paintNeutral();
      edgeColors.needsUpdate = true;
    },
    animateAmbient(now, enabled) {
      if (activeScreens.size === 0) return;
      const fade = enabled ? 0.775 + 0.225 * Math.cos(now * Math.PI / 850) : 1;
      for (const [index, activity] of activeScreens) {
        screens.setColorAt(index, screenColor.setHex(MONITOR_COLOR[activity]).multiplyScalar(fade));
      }
      if (screens.instanceColor) screens.instanceColor.needsUpdate = true;
    },
    dispose() {
      screens.dispose();
      fillGeo.dispose();
      edgeGeo.dispose();
      haloGeo.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}

export function rectCenter(r: Rect): [number, number] {
  return [r.x + r.w / 2, r.z + r.d / 2];
}
