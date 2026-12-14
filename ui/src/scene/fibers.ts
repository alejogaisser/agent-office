// v3 (ADR 0018): fibers are the glowing lines between rooms that hand work to each other.
// One instanced LineSegments2 for the curves and one Points for the particles.
// Nothing here runs a timer: particles move only on ambient frames, bursts are finite tweens.
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { sceneColor } from "../theme";
import { isHidden, pixelRatio, runTween } from "./renderer";
import { killTween, type Tween } from "./tweens";
import { WORKING } from "../types";
import type { AgentView, SessionView } from "../types";

export interface FiberLink {
  from: string;
  to: string;
  working: boolean;
  particles: number;
}

const MAX_LINKS = 24;
const MAX_LINK_PARTICLES = 192;
const MAX_PER_LINK = 8;
const SEGMENTS = 24;
const WORK_DASH_PX = 2;
const IDLE_DASH_PX = 0.8;
const BURST_SLOTS = 6;
const BURST_PARTICLES = 12;
const RESERVED = BURST_SLOTS * BURST_PARTICLES; // 72
const TOTAL_PARTICLES = MAX_LINK_PARTICLES + RESERVED;
const BURST_MS = 1200;
const SPEED = 0.25; // curve lengths per second
const POINT_SIZE = 7;
const HIDDEN_Y = -1000;
const FIBER_Y = 0.9;

/**
 * The links of one floor: every present subagent of this floor hangs from its parent's room
 * (the boss when Main is the parent and is here, the stairs otherwise). Pure: no scene, no clock.
 */
export function fiberLinks(
  s: SessionView,
  team: string,
  cellOf: (agent: AgentView) => string | null,
  bossKey: string | null,
  stairsKey: string | null,
): FiberLink[] {
  const byId = new Map(s.agents.map((a) => [a.id, a]));
  const merged = new Map<string, { link: FiberLink; weight: number }>();
  for (const a of s.agents) {
    if (a.id === "main" || a.activity === "done" || a.role.team !== team) continue;
    const to = cellOf(a);
    if (!to) continue;
    const parent = a.parentId ? byId.get(a.parentId) : undefined;
    let from: string | null;
    if (parent && parent.id !== "main" && parent.activity !== "done" && parent.role.team === team) from = cellOf(parent);
    else if ((!parent || parent.id === "main") && bossKey) from = bossKey;
    else from = stairsKey;
    if (!from || from === to) continue;
    const key = `${from}>${to}`;
    const weight = 1 + Math.floor(Math.log2(1 + a.tokens.output / 2000));
    const found = merged.get(key);
    if (found) {
      found.weight += weight;
      found.link.working ||= WORKING.has(a.activity);
    } else if (merged.size < MAX_LINKS) {
      merged.set(key, { link: { from, to, working: WORKING.has(a.activity), particles: 0 }, weight });
    }
  }
  const out: FiberLink[] = [];
  let left = MAX_LINK_PARTICLES;
  for (const { link, weight } of merged.values()) {
    link.particles = Math.max(1, Math.min(MAX_PER_LINK, weight, left));
    left -= link.particles;
    out.push(link);
  }
  return out;
}

interface Placed {
  link: FiberLink;
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  first: number;
}

const VERTEX = `
attribute vec3 color;
varying vec3 vColor;
uniform float uSize;
void main() {
  vColor = color;
  gl_PointSize = uSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAGMENT = `
varying vec3 vColor;
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  float alpha = 1.0 - smoothstep(0.0, 1.0, d);
  gl_FragColor = vec4(vColor, alpha);
  #include <colorspace_fragment>
}`;

function curvePoint(p: Placed | { a: THREE.Vector3; b: THREE.Vector3; c: THREE.Vector3 }, t: number, out: THREE.Vector3): THREE.Vector3 {
  const u = 1 - t;
  return out.set(
    u * u * p.a.x + 2 * u * t * p.c.x + t * t * p.b.x,
    u * u * p.a.y + 2 * u * t * p.c.y + t * t * p.b.y,
    u * u * p.a.z + 2 * u * t * p.c.z + t * t * p.b.z,
  );
}

export class Fibers {
  private lines: LineSegments2;
  private points: THREE.Points;
  private linePos: THREE.InstancedInterleavedBuffer;
  private lineColor: THREE.InstancedInterleavedBuffer;
  private lineDistanceAndWidth: THREE.InstancedInterleavedBuffer;
  private pointPos: THREE.BufferAttribute;
  private pointColor: THREE.BufferAttribute;
  private material: THREE.ShaderMaterial;
  private placed: Placed[] = [];
  private particleCount = 0;
  private burstCount = 0;
  private busy: (Tween | null)[] = Array.from({ length: BURST_SLOTS }, () => null);
  private moving = false;
  private tmp = new THREE.Vector3();
  private colors = {
    idle: new THREE.Color(sceneColor("fiberIdle")),
    particle: new THREE.Color(sceneColor("particle")),
  };
  private reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  /** `centerOf` gives a room's center on the floor (y 0), or null. */
  constructor(
    private group: THREE.Group,
    private centerOf: (key: string) => THREE.Vector3 | null,
  ) {
    const lineGeo = new LineSegmentsGeometry();
    const capacity = MAX_LINKS * SEGMENTS;
    this.linePos = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * 6), 6);
    this.lineColor = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * 6), 6);
    this.lineDistanceAndWidth = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * 3), 3);
    this.linePos.setUsage(THREE.DynamicDrawUsage);
    this.lineColor.setUsage(THREE.DynamicDrawUsage);
    this.lineDistanceAndWidth.setUsage(THREE.DynamicDrawUsage);
    lineGeo.setAttribute("instanceStart", new THREE.InterleavedBufferAttribute(this.linePos, 3, 0));
    lineGeo.setAttribute("instanceEnd", new THREE.InterleavedBufferAttribute(this.linePos, 3, 3));
    lineGeo.setAttribute("instanceColorStart", new THREE.InterleavedBufferAttribute(this.lineColor, 3, 0));
    lineGeo.setAttribute("instanceColorEnd", new THREE.InterleavedBufferAttribute(this.lineColor, 3, 3));
    lineGeo.setAttribute("instanceDistanceStart", new THREE.InterleavedBufferAttribute(this.lineDistanceAndWidth, 1, 0));
    lineGeo.setAttribute("instanceDistanceEnd", new THREE.InterleavedBufferAttribute(this.lineDistanceAndWidth, 1, 1));
    lineGeo.setAttribute("instanceWidth", new THREE.InterleavedBufferAttribute(this.lineDistanceAndWidth, 1, 2));
    lineGeo.instanceCount = 0;
    const lineMat = new LineMaterial({ vertexColors: true, dashed: true, dashSize: 0.24, gapSize: 0.22 });
    // Batch both widths together. LineSegments2 supplies viewport resolution when it draws.
    lineMat.vertexShader = lineMat.vertexShader
      .replace("uniform vec2 resolution;", "uniform vec2 resolution;\nattribute float instanceWidth;")
      .replace("offset *= linewidth;", "offset *= instanceWidth;");
    this.lines = new LineSegments2(lineGeo, lineMat);
    this.lines.frustumCulled = false;

    const pointGeo = new THREE.BufferGeometry();
    this.pointPos = new THREE.BufferAttribute(new Float32Array(TOTAL_PARTICLES * 3), 3);
    this.pointColor = new THREE.BufferAttribute(new Float32Array(TOTAL_PARTICLES * 3), 3);
    this.pointPos.setUsage(THREE.DynamicDrawUsage);
    this.pointColor.setUsage(THREE.DynamicDrawUsage);
    pointGeo.setAttribute("position", this.pointPos);
    pointGeo.setAttribute("color", this.pointColor);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uSize: { value: POINT_SIZE } },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(pointGeo, this.material);
    this.points.frustumCulled = false;
    for (let i = 0; i < TOTAL_PARTICLES; i++) this.hide(i);
    // The burst particles always use the bright particle color.
    for (let i = MAX_LINK_PARTICLES; i < TOTAL_PARTICLES; i++) this.setColor(i, this.colors.particle);
    group.add(this.lines, this.points);
  }

  private hide(i: number): void {
    this.pointPos.setXYZ(i, 0, HIDDEN_Y, 0);
  }

  private setColor(i: number, c: THREE.Color): void {
    this.pointColor.setXYZ(i, c.r, c.g, c.b);
  }

  /** Replaces the links: curves, particle colors and static particle positions. */
  setLinks(links: FiberLink[]): void {
    const same = links.length === this.placed.length
      && links.every((l, i) => {
        const p = this.placed[i].link;
        return p.from === l.from && p.to === l.to && p.working === l.working && p.particles === l.particles;
      });
    if (same) return;
    this.placed = [];
    for (let i = 0; i < MAX_LINK_PARTICLES; i++) this.hide(i);
    let first = 0;
    let segment = 0;
    for (const link of links.slice(0, MAX_LINKS)) {
      const a = this.centerOf(link.from);
      const b = this.centerOf(link.to);
      if (!a || !b) continue;
      a.y = b.y = FIBER_Y;
      const c = a.clone().add(b).multiplyScalar(0.5);
      c.y = 1.6 + 0.08 * a.distanceTo(b);
      const placed: Placed = { link, a, b, c, first };
      // Use the brighter red shared with the particles so the dash separates from the lit floor.
      const color = link.working ? this.colors.particle : this.colors.idle;
      const width = link.working ? WORK_DASH_PX : IDLE_DASH_PX;
      let distance = 0;
      const prev = curvePoint(placed, 0, new THREE.Vector3());
      for (let s = 1; s <= SEGMENTS; s++) {
        const next = curvePoint(placed, s / SEGMENTS, this.tmp);
        const stats = segment * 3;
        this.lineDistanceAndWidth.array[stats] = distance;
        distance += prev.distanceTo(next);
        this.lineDistanceAndWidth.array[stats + 1] = distance;
        this.lineDistanceAndWidth.array[stats + 2] = width;
        const pair = segment * 6;
        const positions = this.linePos.array;
        positions[pair] = prev.x;
        positions[pair + 1] = prev.y;
        positions[pair + 2] = prev.z;
        positions[pair + 3] = next.x;
        positions[pair + 4] = next.y;
        positions[pair + 5] = next.z;
        const colors = this.lineColor.array;
        colors[pair] = colors[pair + 3] = color.r;
        colors[pair + 1] = colors[pair + 4] = color.g;
        colors[pair + 2] = colors[pair + 5] = color.b;
        segment++;
        prev.copy(next);
      }
      for (let j = 0; j < link.particles; j++) this.setColor(first + j, link.working ? this.colors.particle : this.colors.idle);
      first += link.particles;
      this.placed.push(placed);
    }
    this.particleCount = first;
    this.lines.geometry.instanceCount = segment;
    this.linePos.needsUpdate = true;
    this.lineColor.needsUpdate = true;
    this.lineDistanceAndWidth.needsUpdate = true;
    this.pointColor.needsUpdate = true;
    this.placeStatic();
  }

  /** Particles at rest: evenly spaced along each curve. */
  private placeStatic(): void {
    for (const p of this.placed) {
      for (let j = 0; j < p.link.particles; j++) {
        curvePoint(p, (j + 0.5) / p.link.particles, this.tmp);
        this.pointPos.setXYZ(p.first + j, this.tmp.x, this.tmp.y, this.tmp.z);
      }
    }
    this.pointPos.needsUpdate = true;
  }

  /** Particles of the working links flow along their curves, on ambient frames only. */
  frame(now: number, ambient: boolean): void {
    this.material.uniforms.uSize.value = POINT_SIZE * pixelRatio();
    if (!ambient) {
      if (this.moving) {
        this.moving = false;
        this.placeStatic();
      }
      return;
    }
    this.moving = true;
    const shift = (now / 1000) * SPEED;
    for (const p of this.placed) {
      if (!p.link.working) continue;
      for (let j = 0; j < p.link.particles; j++) {
        const t = (((j + 0.5) / p.link.particles + shift) % 1 + 1) % 1;
        curvePoint(p, t, this.tmp);
        this.pointPos.setXYZ(p.first + j, this.tmp.x, this.tmp.y, this.tmp.z);
      }
    }
    this.pointPos.needsUpdate = true;
  }

  /** A short stream of particles from one room to another. Refused when motion is off or too busy. */
  burst(fromKey: string, toKey: string): boolean {
    if (this.reduced.matches || isHidden() || fromKey === toKey) return false;
    const slot = this.busy.findIndex((b) => b === null);
    if (slot < 0) return false;
    const a = this.centerOf(fromKey);
    const b = this.centerOf(toKey);
    if (!a || !b) return false;
    a.y = b.y = FIBER_Y;
    const c = a.clone().add(b).multiplyScalar(0.5);
    c.y = 1.6 + 0.08 * a.distanceTo(b);
    const path = { a, b, c };
    const base = MAX_LINK_PARTICLES + slot * BURST_PARTICLES;
    const point = new THREE.Vector3();
    this.busy[slot] = runTween(
      BURST_MS,
      (t) => {
        for (let i = 0; i < BURST_PARTICLES; i++) {
          const along = t * (1 + BURST_PARTICLES * 0.04) - i * 0.04;
          if (along < 0 || along > 1) this.hide(base + i);
          else {
            curvePoint(path, along, point);
            this.pointPos.setXYZ(base + i, point.x, point.y, point.z);
          }
        }
        this.pointPos.needsUpdate = true;
      },
      () => {
        for (let i = 0; i < BURST_PARTICLES; i++) this.hide(base + i);
        this.pointPos.needsUpdate = true;
        this.busy[slot] = null;
      },
    );
    this.burstCount++;
    return true;
  }

  /** Stops the bursts and puts every particle at rest. */
  settle(): void {
    this.busy.forEach((tween, slot) => {
      if (tween) killTween(tween);
      this.busy[slot] = null;
    });
    for (let i = MAX_LINK_PARTICLES; i < TOTAL_PARTICLES; i++) this.hide(i);
    this.moving = false;
    this.placeStatic();
  }

  /** Links and static particles in use, and the cumulative number of bursts (F3 `fibers`). */
  stats(): { links: number; particles: number; bursts: number } {
    return { links: this.placed.length, particles: this.particleCount, bursts: this.burstCount };
  }

  dispose(): void {
    for (const tween of this.busy) if (tween) killTween(tween);
    this.busy.fill(null);
    this.group.remove(this.lines, this.points);
    this.lines.geometry.dispose();
    this.lines.material.dispose();
    this.points.geometry.dispose();
    this.material.dispose();
  }
}
