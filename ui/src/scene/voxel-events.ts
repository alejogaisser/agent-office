import {
  type BufferGeometry, Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial,
  Quaternion, type Scene, Vector3,
} from "three";
import type { MeshedRecipe } from "./voxel-mesh";
import {
  DUST_MS, eventProgress, eventStep, hash01, RISE_MS, riseLift, SPARKLE_MS, TRAVEL_MS,
} from "./voxel-motion";

// F10d · Events. Short, fixed-length moments drawn with unit cubes (V-AC1): dust when a new island rises out of the
// clouds, a five-cube messenger bird carrying the packet along the bridge, sparkles where a returned packet lands. Each
// is a pure function of the time since it started (snapped to 1/12 s), and each ends with nothing left on screen. No
// colour here is red (V-AC5): the gold and violet of the packets, dust browns, bird whites and greys.

/** Crumbs falling off the underside while an island rises, and cubes in the ring that puffs out when it arrives. */
export const DUST_CRUMBS = 30;
export const DUST_RING = 22;
/** The arrival ring starts when the rise is this far along (the island is all but in place). */
const RING_AT = 0.9;
/** Sparkles in one burst. */
export const SPARKLES = 22;
/** Wing beats on one trip (a function of the progress, under 6 per second so the 12 steps per second catch them). */
const FLAPS = 3;
/** Height of the bird over the bridge (blocks, plus a small arc), and the packet hanging under it. */
const BIRD_HEIGHT = 1;
const BIRD_ARC = 0.2;
/** The bird is drawn this many times its model size, so it reads at ~4 px per block (as the characters). */
const BIRD_SCALE = 2;

const dustTones = [0x8f7d66, 0xa48f74, 0x75695b, 0xbba98c].map((hex) => new Color(hex));
const birdTones = { body: new Color(0xf6f3ec), wing: new Color(0x93a9c6), tip: new Color(0x6f86a8), beak: new Color(0xf2b33d) };
const packetTones = { outbound: new Color(0xffce61), inbound: new Color(0xbb91ff) };
/** ADR 0043: the dotted line of a deduced relay: how long it lasts, and the blocks between its dots. */
export const DOTTED_MS = 2200;
const DOT_GAP = 5;
/** The part of its time the line takes to get there, and the part each dot stays. */
const DOT_TRAVEL = 0.62;
const DOT_STAY = 1 - DOT_TRAVEL;
const dotTone = new Color(0x1d4fb4);
const sparkTones = [0xffc94a, 0xa67cff, 0xffffff, 0x5cc8ff].map((hex) => new Color(hex));

export interface EventIsland {
  center: { x: number; y: number; z: number };
  recipe: Pick<MeshedRecipe, "radius" | "top" | "bottom">;
}

export interface Messenger {
  from: string;
  to: string;
  /** The bridge's points (lifted in place as the islands float), walked from the end the packet leaves. */
  points: Vector3[];
  reverse: boolean;
  start: number;
  outbound: boolean;
  /** The last stretch, over the island it goes to: it floats with it. */
  tail?: Floating[];
}
/** A point over an island, and its height with the island at rest. */
export interface Floating { id: string; point: Vector3; rest: number }

/** ADR 0043: a dotted line along `points`, without a bird. */
export interface Dotted { from: string; to: string; points: Vector3[]; start: number; ends: Floating[] }

interface Burst { id: string; start: number; at: Vector3; outbound: boolean }

/** Position along a polyline at progress `p` (0..1), and the heading there on the ground plane. */
function along(points: Vector3[], reverse: boolean, p: number, out: Vector3): number {
  const n = points.length;
  if (n < 2) {
    out.copy(points[0] ?? out);
    return 0;
  }
  const k = (reverse ? 1 - p : p) * (n - 1);
  const i = Math.min(n - 2, Math.floor(k));
  const a = points[i], b = points[i + 1];
  out.copy(a).lerp(b, k - i);
  const dx = (b.x - a.x) * (reverse ? -1 : 1), dz = (b.z - a.z) * (reverse ? -1 : 1);
  return Math.atan2(-dz, dx);
}

function instanced(scene: Scene, geometry: BufferGeometry, material: MeshStandardMaterial | MeshBasicMaterial,
  capacity: number, name: string): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  scene.add(mesh);
  return mesh;
}

export function createEvents(scene: Scene, geometry: BufferGeometry, islandOf: (id: string) => EventIsland | undefined) {
  const solidMaterial = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  const glowMaterial = new MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  let solid = instanced(scene, geometry, solidMaterial, 256, "voxel-events-solid");
  let glow = instanced(scene, geometry, glowMaterial, 64, "voxel-events-glow");
  const rises = new Map<string, number>();
  const birds: Messenger[] = [];
  const bursts: Burst[] = [];
  const lines: Dotted[] = [];
  const total = { rise: 0, messenger: 0, sparkle: 0, dotted: 0 };
  const matrix = new Matrix4(), local = new Matrix4(), turn = new Matrix4();
  const spin = new Quaternion(), axis = new Vector3(), scale = new Vector3(), position = new Vector3();
  const point = new Vector3();
  let counts = { dust: 0, messengers: 0, sparkles: 0, dots: 0, active: 0 };
  let birdStats: { from: string; to: string; progress: number; position: number[]; nearest: number; land: number[] }[] = [];
  let solidCount = 0, glowCount = 0;

  function grow(mesh: InstancedMesh, needed: number, material: MeshStandardMaterial | MeshBasicMaterial): InstancedMesh {
    if (needed <= mesh.instanceMatrix.count) return mesh;
    scene.remove(mesh);
    mesh.dispose();
    return instanced(scene, geometry, material, 2 ** Math.ceil(Math.log2(needed)), mesh.name);
  }

  function cube(target: "solid" | "glow", m: Matrix4, color: Color): void {
    if (target === "solid") {
      solid.setMatrixAt(solidCount, m);
      solid.setColorAt(solidCount++, color);
    } else {
      glow.setMatrixAt(glowCount, m);
      glow.setColorAt(glowCount++, color);
    }
  }

  function box(target: "solid" | "glow", x: number, y: number, z: number, sx: number, sy: number, sz: number, color: Color): void {
    matrix.makeScale(sx, sy, sz).setPosition(x, y, z);
    cube(target, matrix, color);
  }

  /** Crumbs off the underside during the rise, then a ring puffing out at the terrace as the island settles. */
  function dust(id: string, start: number, now: number, lift: number): number {
    const island = islandOf(id);
    if (!island) return 0;
    const { center, recipe } = island;
    const e = eventStep((now - start) / 1000) * 1000;
    let n = 0;
    for (let k = 0; k < DUST_CRUMBS; k++) {
      const born = (k / DUST_CRUMBS) * RISE_MS * 0.82;
      const age = e - born;
      if (age < 0 || age >= DUST_MS) continue;
      const a = 2 * Math.PI * hash01(`${id}:crumb:${k}:a`);
      const reach = recipe.radius * (0.3 + 0.45 * hash01(`${id}:crumb:${k}:r`));
      const s = age / 1000;
      // The crumb leaves the underside where the island was when it fell, then drops and drifts out.
      const y0 = center.y + riseLift(start, start + born) + recipe.bottom * (0.25 + 0.35 * hash01(`${id}:crumb:${k}:y`));
      const size = 0.75 * (1 - age / DUST_MS) + 0.15;
      box("solid", center.x + Math.cos(a) * (reach + 1.8 * s), y0 - 9 * s * s, center.z + Math.sin(a) * (reach + 1.8 * s),
        size, size, size, dustTones[k % dustTones.length]);
      n++;
    }
    const ringStart = RISE_MS * RING_AT;
    const age = e - ringStart;
    if (age >= 0 && age < DUST_MS) {
      const u = age / DUST_MS;
      const out = 1 - (1 - u) ** 2;
      for (let k = 0; k < DUST_RING; k++) {
        const a = 2 * Math.PI * (k + 0.5 * hash01(`${id}:ring:${k}`)) / DUST_RING;
        const reach = recipe.radius * 0.85 + 5 * out;
        const size = (1.1 + 0.5 * hash01(`${id}:ring:${k}:s`)) * (1 - u) + 0.1;
        box("solid", center.x + Math.cos(a) * reach, center.y + lift + 0.6 + 1.4 * out, center.z + Math.sin(a) * reach,
          size, size * 0.8, size, dustTones[(k + 1) % dustTones.length]);
        n++;
      }
    }
    return n;
  }

  /** Five cubes (body, head, beak, two wings) and the glowing packet under them. */
  function bird(item: Messenger, p: number): void {
    const heading = along(item.points, item.reverse, p, point);
    point.y += BIRD_HEIGHT + BIRD_ARC * Math.sin(Math.PI * p);
    const flap = Math.sin(2 * Math.PI * FLAPS * p);
    // The body dips a little on the down stroke.
    position.copy(point).setY(point.y - 0.12 * flap);
    turn.makeRotationY(heading).setPosition(position);
    const part = (x: number, y: number, z: number, sx: number, sy: number, sz: number, color: Color, roll = 0) => {
      spin.setFromAxisAngle(axis.set(1, 0, 0), roll);
      const k = BIRD_SCALE;
      local.compose(position.set(x * k, y * k, z * k), spin, scale.set(sx * k, sy * k, sz * k));
      cube("solid", matrix.multiplyMatrices(turn, local), color);
    };
    part(0, 0, 0, 1.8, 0.8, 0.9, birdTones.body);
    part(1.05, 0.35, 0, 0.8, 0.8, 0.8, birdTones.body);
    part(1.6, 0.28, 0, 0.5, 0.24, 0.3, birdTones.beak);
    for (const side of [1, -1]) {
      const angle = side * 0.75 * flap;
      // Wing hinged at the body's side: its middle swings on a circle around the hinge.
      const reach = 0.85;
      part(-0.1, 0.2 - side * Math.sin(angle) * reach, side * (0.45 + Math.cos(angle) * reach), 1.0, 0.18, 1.7,
        flap > 0.3 ? birdTones.tip : birdTones.wing, angle);
    }
    matrix.makeScale(1, 1, 1).setPosition(point.x, point.y - 0.12 * flap - 1.15, point.z);
    cube("glow", matrix, item.outbound ? packetTones.outbound : packetTones.inbound);
    let nearest = Infinity;
    const center = new Vector3(point.x, point.y - 0.12 * flap, point.z);
    for (const q of item.points) nearest = Math.min(nearest, q.distanceTo(center));
    birdStats.push({ from: item.from, to: item.to, progress: p, position: center.toArray(), nearest, land: item.points[item.reverse ? 0 : item.points.length - 1].toArray() });
  }

  /** Stars bursting up and out of the point where a returned packet landed, twinkling as they shrink. */
  function sparkle(item: Burst, now: number): number {
    const e = eventStep((now - item.start) / 1000) * 1000;
    let n = 0;
    for (let k = 0; k < SPARKLES; k++) {
      const born = 140 * hash01(`${item.id}:spark:${k}:b`);
      const age = e - born;
      const life = SPARKLE_MS - born;
      if (age < 0 || age >= life) continue;
      const u = age / life;
      const a = 2 * Math.PI * (k / SPARKLES + 0.3 * hash01(`${item.id}:spark:${k}:a`));
      const reach = (2.5 + 6 * hash01(`${item.id}:spark:${k}:r`)) * (1 - (1 - u) ** 2);
      const up = 1 + (5 + 4 * hash01(`${item.id}:spark:${k}:u`)) * u - 2.5 * u * u;
      // A star of two crossed bars that twinkles (one step in three it flares) as it shrinks.
      const twinkle = (Math.floor(e / 83) + k) % 3 === 0 ? 1.4 : 1;
      const size = (2.6 * (1 - u) ** 0.7 + 0.3) * twinkle;
      const x = item.at.x + Math.cos(a) * reach, y = item.at.y + up, z = item.at.z + Math.sin(a) * reach;
      const tone = sparkTones[k % sparkTones.length];
      const thin = Math.max(0.12, size * 0.26);
      if (k % 2) {
        box("glow", x, y, z, size, thin, thin, tone);
        box("glow", x, y, z, thin, size, thin, tone);
      } else {
        box("glow", x, y, z, thin, thin, size, tone);
        box("glow", x, y, z, thin, size, thin, tone);
      }
      n++;
    }
    return n;
  }

  /** The dots light up one after the other from the start of the line and go out the same way. */
  function dotted({ points, start }: Dotted, now: number): number {
    const p = eventProgress(start, now, DOTTED_MS), count = dotsOf(points);
    let n = 0;
    for (let k = 0; k < count; k++) {
      const f = k / Math.max(1, count - 1), u = (p - f * DOT_TRAVEL) / DOT_STAY;
      if (u < 0 || u >= 1) continue;
      along(points, false, f, point);
      const size = 1.6 * Math.min(1, 5 * u + 0.4, 3 * (1 - u));
      box("glow", point.x, point.y + BIRD_HEIGHT, point.z, size, size, size, dotTone);
      n++;
    }
    return n;
  }
  const dotsOf = (points: Vector3[]): number => {
    let length = 0;
    for (let i = 1; i < points.length; i++) length += points[i].distanceTo(points[i - 1]);
    return Math.max(3, Math.round(length / DOT_GAP) + 1);
  };
  const float = (points: Floating[], lifts: ReadonlyMap<string, number>) => {
    for (const { id, point: at, rest } of points) at.y = rest + (lifts.get(id) ?? 0);
  };

  return {
    /** A new island starts rising from RISE_DEPTH below its place (with dust). */
    rise(id: string, now: number) {
      rises.set(id, now);
      total.rise++;
    },
    /** The rise part of an island's lift at `now` (0 with no rise or once it ended). */
    lift(id: string, now: number): number {
      const start = rises.get(id);
      return start === undefined ? 0 : riseLift(start, now);
    },
    /** A bird carries a packet along a bridge from `start` for TRAVEL_MS. */
    messenger(item: Messenger) {
      birds.push(item);
      total.messenger++;
    },
    /** A dotted line runs from one end to the other over DOTTED_MS. */
    dotted(item: Dotted) {
      lines.push(item);
      total.dotted++;
    },
    /** Sparkles at `at` (a bridge end, lifted with its island) where a returned packet landed. */
    sparkle(id: string, now: number, at: Vector3, outbound = false) {
      bursts.push({ id: `${id}:${total.sparkle}`, start: now, at, outbound });
      total.sparkle++;
    },
    /** True while any event is registered and not yet over (before `update` draws it). */
    busy: () => rises.size + birds.length + bursts.length + lines.length > 0,
    /** Draws every event at `now`; returns how many are still running (waiting birds included). */
    update(now: number, lifts: Map<string, number>): number {
      solidCount = glowCount = 0;
      birdStats = [];
      const needSolid = rises.size * (DUST_CRUMBS + DUST_RING) + birds.length * 5;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!islandOf(lines[i].from) || !islandOf(lines[i].to) || eventProgress(lines[i].start, now, DOTTED_MS) >= 1) lines.splice(i, 1);
      }
      const needGlow = birds.length + bursts.length * SPARKLES * 2 + lines.reduce((sum, { points }) => sum + dotsOf(points), 0);
      solid = grow(solid, needSolid, solidMaterial);
      glow = grow(glow, needGlow, glowMaterial);
      let dustCount = 0, flying = 0, sparks = 0;
      for (const [id, start] of rises) {
        if (!islandOf(id) || eventProgress(start, now, RISE_MS + DUST_MS) >= 1) {
          rises.delete(id);
          continue;
        }
        dustCount += dust(id, start, now, lifts.get(id) ?? 0);
      }
      for (let i = birds.length - 1; i >= 0; i--) {
        const item = birds[i];
        if (!islandOf(item.from) || !islandOf(item.to) || eventProgress(item.start, now, TRAVEL_MS) >= 1) birds.splice(i, 1);
      }
      for (const item of birds) {
        if (now < item.start) continue;
        if (item.tail) float(item.tail, lifts);
        bird(item, eventProgress(item.start, now, TRAVEL_MS));
        flying++;
      }
      for (let i = bursts.length - 1; i >= 0; i--) {
        if (eventProgress(bursts[i].start, now, SPARKLE_MS) >= 1) bursts.splice(i, 1);
      }
      for (const item of bursts) sparks += sparkle(item, now);
      let dots = 0;
      for (const item of lines) {
        float(item.ends, lifts);
        dots += dotted(item, now);
      }
      solid.count = solidCount;
      glow.count = glowCount;
      for (const mesh of [solid, glow]) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
      counts = { dust: dustCount, messengers: flying, sparkles: sparks, dots, active: rises.size + birds.length + bursts.length + lines.length };
      return counts.active;
    },
    /** Jumps every event to its end (reduced motion, ambient off): nothing left to draw. */
    clear() {
      rises.clear();
      birds.length = 0;
      bursts.length = 0;
      lines.length = 0;
      solid.count = glow.count = 0;
      counts = { dust: 0, messengers: 0, sparkles: 0, dots: 0, active: 0 };
      birdStats = [];
    },
    stats() {
      return { ...counts, total: { ...total }, birds: birdStats, lines: lines.map(({ from, to, points }) => ({ from, to, ends: [points[0].toArray(), points.at(-1)!.toArray()] })), rising: [...rises.keys()] };
    },
    dispose() {
      for (const mesh of [solid, glow]) {
        scene.remove(mesh);
        mesh.dispose();
      }
      solidMaterial.dispose();
      glowMaterial.dispose();
    },
  };
}
