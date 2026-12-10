import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MONITOR_COLOR } from "./palette";
import { Mesher, P, chair, desk, foliage, stairs } from "./props";
import { COMMON_LABELS, buildCommon, buildFloorDecor, type DecorCounts } from "./decor";
import { GENERIC_OFFICE, THEMES } from "./themes";
import { lighting } from "./lighting";
import { furnitureShadows } from "./shadows";
import { WORKING } from "../types";
import type { Activity, Cell, Rect, TeamSpec } from "../types";

export type Light = "lit" | "dim" | "dark";

const LOCAL_DESK_X = [1.2, 3.0, 4.8];
const WALL_H = 0.7;
const WALL_T = 0.15;
const DOOR_W = 1.4;
const TOP = 2.4;

// Three shared materials: the room light state is a material swap (no per-room lights).
function lightMat(factor: number): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  m.color.setScalar(factor);
  return m;
}
const roomLightFactor: Record<Light, number> = { lit: 1, dim: 0.6, dark: 0.28 };
const litMat = lightMat(roomLightFactor.lit);
const dimMat = lightMat(roomLightFactor.dim);

const screenGeo = new THREE.BoxGeometry(0.6, 0.38, 0.04);
const bulbGeo = new THREE.IcosahedronGeometry(0.13, 0);
const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe08a });
const screenPanelMat = new THREE.MeshBasicMaterial();
const screenOff = 0x20242c;

function mix(a: number, b: number, t: number): number {
  return new THREE.Color(a).lerp(new THREE.Color(b), t).getHex();
}

function doorSouth(c: Cell): boolean {
  return Math.abs(c.door[1] - (c.rect.z + c.rect.d)) < 0.01;
}

/** Cell-local (door on +z) to world. */
export function localToWorld(c: Cell, lx: number, lz: number): [number, number] {
  return doorSouth(c) ? [c.rect.x + lx, c.rect.z + lz] : [c.rect.x + c.rect.w - lx, c.rect.z + c.rect.d - lz];
}

export interface CellObj {
  cell: Cell;
  colorOffset: number;
  baseColors: Float32Array;
  floorColorLength: number;
  light: Light;
  bulb: THREE.Mesh | null;
  monitors: number[];
}

export interface FloorScene {
  team: TeamSpec;
  group: THREE.Group;
  box: THREE.Box3;
  cells: Map<string, CellObj>;
  corridors: THREE.Mesh;
  decor: DecorCounts;
  setRoomLight(key: string, light: Light): void;
  /** Index of this desk's instance in the floor-wide screen batch. */
  monitor(cellKey: string, i: number): number | undefined;
  setMonitorActivities(activities: ReadonlyMap<number, Activity>): void;
  /** Counts of lit/dim/dark among the boss and role rooms. */
  lightCounts(): { lit: number; dim: number; dark: number };
  animateAmbient(now: number, enabled: boolean): void;
  applyLighting(): void;
  dispose(): void;
}

function walls(m: Mesher, w: number, d: number, color: number): void {
  const h = WALL_H;
  m.box(WALL_T / 2, 0, d / 2, WALL_T, h, d, color);
  m.box(w - WALL_T / 2, 0, d / 2, WALL_T, h, d, color);
  m.box(w / 2, 0, WALL_T / 2, w, h, WALL_T, color);
  const gap = DOOR_W / 2;
  const left = w / 2 - gap;
  m.box(left / 2, 0, d - WALL_T / 2, left, h, WALL_T, color);
  m.box(w - left / 2, 0, d - WALL_T / 2, left, h, WALL_T, color);
  // door frame posts
  m.box(w / 2 - gap, 0, d - WALL_T / 2, 0.1, 1.2, 0.2, P.darkWood);
  m.box(w / 2 + gap, 0, d - WALL_T / 2, 0.1, 1.2, 0.2, P.darkWood);
}

function buildCell(c: Cell, color: number, floor: number, counts: DecorCounts, contacts: THREE.Box3[]) {
  const south = doorSouth(c);
  const { w, d } = c.rect;
  const m = new Mesher();
  m.setCellFrame(c.rect, south);
  m.push(0, 0);
  const common = COMMON_LABELS.has(c.key);
  const theme = c.kind === "other" ? GENERIC_OFFICE : THEMES[c.key] ?? THEMES[c.kind];
  const tint = theme?.tint ?? (common ? 0xe9dcc8 : mix(color, 0xffffff, 0.8));
  m.box(w / 2, -0.1, d / 2, w, 0.1, d, tint);
  const floorColorLength = m.colorLength;
  walls(m, w, d, mix(color, 0xb8c0cc, 0.45));
  const contact = (draw: () => void) => {
    const box = m.measure(draw);
    if (!box.isEmpty() && box.min.y < 0.2 && box.max.y > 0.3) contacts.push(box);
  };
  if (common) buildCommon(m, c.key, contact);
  else for (const prop of theme?.objects ?? []) contact(() => prop(m));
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
      contact(() => desk(m, x, 2.3, 0, c.kind === "boss" ? P.darkWood : P.wood));
      contact(() => chair(m, x, 1.45, 0, c.kind === "boss" ? 0x5a3a2a : P.navy));
      counts.equippedDesks++;
    }
    // floor lamp in the near-left corner; its bulb is a separate mesh toggled by the light state
    m.push(0, 0);
    m.cyl(0.4, 0, 0.45, 0.14, 0.04, P.dark);
    m.cyl(0.4, 0.04, 0.45, 0.025, 1.3, P.metal);
  }
  return { geometry: m.build(), floorColorLength };
}

/** Merged room geometry and an instanced batch for all the desk screens. */
export function buildFloorScene(team: TeamSpec): FloorScene {
  const plan = team.plan;
  const group = new THREE.Group();
  const cells = new Map<string, CellObj>();
  const colorOf = new Map(team.rooms.map((r) => [r.key, parseInt(r.color.replace("#", ""), 16)]));
  const floorDecor = buildFloorDecor(plan, colorOf.values().next().value ?? 0x6a9ba0);
  group.add(floorDecor.group);
  const screenCount = plan.cells.reduce((count, cell) => count + cell.desks.length, 0);
  const screens = new THREE.InstancedMesh(screenGeo, screenPanelMat, screenCount);
  const screenTransform = new THREE.Object3D();
  const screenColor = new THREE.Color();
  const screenActivities: (Activity | "off")[] = Array.from({ length: screenCount }, () => "off");
  const activeScreens = new Map<number, Activity>();
  let screenIndex = 0;
  let colorOffset = 0;
  const roomGeometries: THREE.BufferGeometry[] = [];
  const contacts: THREE.Box3[] = [];

  for (const c of plan.cells) {
    const color = colorOf.get(c.key) ?? (c.kind === "boss" ? 0xf2c14e : c.kind === "stairs" ? 0x9aa3b0 : 0x7a8a7a);
    const { geometry, floorColorLength } = buildCell(c, color, team.floor, floorDecor.counts, contacts);
    const baseColors = geometry.getAttribute("color").array as Float32Array;
    const light = c.kind === "lounge" || c.kind === "stairs" ? "dim" : "dark";
    const obj: CellObj = { cell: c, colorOffset, baseColors, floorColorLength, light, bulb: null, monitors: [] };
    colorOffset += baseColors.length;
    roomGeometries.push(geometry);
    if (c.kind === "role" || c.kind === "other" || c.kind === "boss") {
      const [bx, bz] = localToWorld(c, 0.4, 0.45);
      obj.bulb = new THREE.Mesh(bulbGeo, bulbMat);
      obj.bulb.position.set(bx, 1.42, bz);
      obj.bulb.visible = false;
      group.add(obj.bulb);
      for (const [x, z, r] of c.desks) {
        screenTransform.position.set(x - Math.sin(r) * 0.2, 1.08, z - Math.cos(r) * 0.2);
        screenTransform.rotation.y = r;
        screenTransform.updateMatrix();
        screens.setMatrixAt(screenIndex, screenTransform.matrix);
        screens.setColorAt(screenIndex, screenColor.setHex(screenOff));
        obj.monitors.push(screenIndex);
        screenIndex++;
      }
    }
    cells.set(c.key, obj);
  }

  const roomGeometry = mergeGeometries(roomGeometries);
  if (!roomGeometry) throw new Error("Cannot merge office room geometry");
  for (const geometry of roomGeometries) geometry.dispose();
  roomGeometries.length = 0;
  const roomColors = roomGeometry.getAttribute("color") as THREE.BufferAttribute;
  roomColors.setUsage(THREE.DynamicDrawUsage);
  const rooms = new THREE.Mesh(roomGeometry, litMat);
  rooms.matrixAutoUpdate = false;
  group.add(rooms);
  const contactBatch = furnitureShadows(contacts);
  group.add(contactBatch);
  for (const room of cells.values()) setLight(room, room.light);

  screens.count = screenIndex;
  if (screens.instanceColor) screens.instanceColor.setUsage(THREE.DynamicDrawUsage);
  if (screenIndex > 0) group.add(screens);

  // corridors, lane marks and the slab under the building
  const cm = new Mesher();
  cm.setOrigin(0, 0, 0);
  cm.push(0, 0);
  cm.box(plan.width / 2, -0.6, plan.depth / 2, plan.width + 0.4, 0.5, plan.depth + 0.4, 0x20394b);
  for (const r of plan.corridors) {
    cm.box(r.x + r.w / 2, -0.1, r.z + r.d / 2, r.w, 0.1, r.d, 0x7998b0);
    const horizontal = r.w >= r.d;
    const length = horizontal ? r.w : r.d;
    const width = horizontal ? r.d : r.w;
    if (length < 3 || width < 0.8) continue;
    // Route marks share the corridor mesh, including its existing draw call.
    for (let along = 1.12; along < length - 0.85; along += 2.6) {
      const inset = Math.min(width * 0.14, 0.32);
      const x = r.x + (horizontal ? along : inset);
      const z = r.z + (horizontal ? inset : along);
      cm.box(x, 0.007, z, horizontal ? 0.48 : 0.06, 0.012, horizontal ? 0.06 : 0.48, 0x9ce0ee);
    }
  }
  const corridors = new THREE.Mesh(cm.build(), litMat);
  group.add(corridors);

  const lounge = plan.cells.find((cell) => cell.kind === "lounge" && !COMMON_LABELS.has(cell.key));
  let ambientPlant: THREE.Mesh | null = null;
  if (lounge) {
    const leaves = new Mesher();
    foliage(leaves, 0);
    ambientPlant = new THREE.Mesh(leaves.build(), dimMat);
    const [x, z] = localToWorld(lounge, 0.5, lounge.rect.d / 2);
    ambientPlant.position.set(x, 0.3, z);
    group.add(ambientPlant);
  }

  const box = new THREE.Box3(new THREE.Vector3(0, -0.5, 0), new THREE.Vector3(plan.width, TOP, plan.depth));

  function setLight(o: CellObj, l: Light): void {
    o.light = l;
    const factor = roomLightFactor[l];
    const colors = roomColors.array as Float32Array;
    for (let i = o.floorColorLength; i < o.baseColors.length; i++) {
      colors[o.colorOffset + i] = o.baseColors[i] * factor;
    }
    roomColors.needsUpdate = true;
    paintFloor(o);
    if (o.bulb) o.bulb.visible = l === "lit";
  }

  function paintFloor(o: CellObj): void {
    const colors = roomColors.array as Float32Array;
    const tone = lighting[o.light];
    for (let i = o.colorOffset; i < o.colorOffset + o.floorColorLength; i += 3) {
      colors[i] = tone.r; colors[i + 1] = tone.g; colors[i + 2] = tone.b;
    }
  }

  return {
    team,
    group,
    box,
    cells,
    corridors,
    decor: floorDecor.counts,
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
        screens.setColorAt(i, screenColor.setHex(activity === "off" ? screenOff : MONITOR_COLOR[activity]));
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
    applyLighting() {
      for (const room of cells.values()) paintFloor(room);
      roomColors.needsUpdate = true;
    },
    animateAmbient(now, enabled) {
      floorDecor.pulse(now, enabled);
      if (ambientPlant) ambientPlant.rotation.z = enabled ? Math.sin(now * Math.PI / 2000) * 0.085 : 0;
      if (activeScreens.size === 0) return;
      const fade = enabled ? 0.775 + 0.225 * Math.cos(now * Math.PI / 850) : 1;
      for (const [index, activity] of activeScreens) {
        screens.setColorAt(index, screenColor.setHex(MONITOR_COLOR[activity]).multiplyScalar(fade));
      }
      if (screens.instanceColor) screens.instanceColor.needsUpdate = true;
    },
    dispose() {
      contactBatch.dispose();
      floorDecor.dispose();
      screens.dispose();
      ambientPlant?.geometry.dispose();
      roomGeometry.dispose();
      corridors.geometry.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}

export function rectCenter(r: Rect): [number, number] {
  return [r.x + r.w / 2, r.z + r.d / 2];
}
