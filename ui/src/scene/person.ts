import * as THREE from "three";
import { BUBBLE } from "./palette";
import { sceneColor } from "../theme";
import type { Activity, AgentView } from "../types";
import { WORKING } from "../types";

// Seven shared geometries: head, hair cap, torso, arm (x2), leg (x2).
const headGeo = new THREE.IcosahedronGeometry(0.17, 0);
const hairGeo = new THREE.BoxGeometry(0.3, 0.1, 0.3);
const torsoGeo = new THREE.BoxGeometry(0.4, 0.5, 0.22);
const armGeo = new THREE.BoxGeometry(0.1, 0.45, 0.1).translate(0, -0.2, 0);
const legGeo = new THREE.BoxGeometry(0.14, 0.5, 0.14).translate(0, -0.25, 0);
const parcelGeo = new THREE.BoxGeometry(0.34, 0.26, 0.26);

// v3 (ADR 0018): people are grey, and only the torso and arms glow the accent while working.
// Five shared materials for everybody: no role, skin or hair colors.
const lambert = (color: number): THREE.MeshLambertMaterial => new THREE.MeshLambertMaterial({ color, flatShading: true });
const headMat = lambert(sceneColor("personHead"));
const bodyMat = lambert(sceneColor("personBody"));
const workMat = lambert(sceneColor("personWork"));
const sleepMat = lambert(sceneColor("personSleep"));
const legsMat = lambert(sceneColor("personLegs"));

export type Pose = "sit" | "stand" | "walk" | "sleep" | "done" | "hold";

export interface Person {
  id: string;
  root: THREE.Group;
  rig: THREE.Group;
  head: THREE.Mesh;
  torso: THREE.Mesh;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  parcel: THREE.Mesh;
  meshes: THREE.Mesh[];
  bubble: HTMLDivElement | null;
  pose: Pose;
  working: boolean;
  activity: Activity;
  /** Monitor mesh of the desk this person sits at (activity color), if any. */
  monitor: THREE.Mesh | null;
  /** True while a walk owns the person's transform. */
  busy: boolean;
  /** True while the person is seated at a desk. */
  seated: boolean;
}

/**
 * Low-poly person: head, hair, torso, two arms, two legs (7 meshes) plus a hidden parcel.
 * Torso and arms swap between shared grey materials by activity (see `setActivity`).
 */
export function buildPerson(seed: string, overlay: HTMLElement | null): Person {
  const shirt = bodyMat;
  const root = new THREE.Group();
  const rig = new THREE.Group();
  rig.scale.y = 1.16;
  root.add(rig);

  const torso = new THREE.Mesh(torsoGeo, shirt);
  torso.position.y = 0.75;
  const head = new THREE.Mesh(headGeo, headMat);
  head.position.y = 1.2;
  const hair = new THREE.Mesh(hairGeo, headMat);
  hair.position.set(0, 0.15, -0.01);
  head.add(hair);

  const limb = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number): [THREE.Group, THREE.Mesh] => {
    const g = new THREE.Group();
    g.position.set(x, y, 0);
    const m = new THREE.Mesh(geo, mat);
    g.add(m);
    return [g, m];
  };
  const [armL, armLm] = limb(armGeo, shirt, -0.26, 0.98);
  const [armR, armRm] = limb(armGeo, shirt, 0.26, 0.98);
  const [legL, legLm] = limb(legGeo, legsMat, -0.1, 0.5);
  const [legR, legRm] = limb(legGeo, legsMat, 0.1, 0.5);
  const parcel = new THREE.Mesh(parcelGeo, headMat);
  parcel.position.set(0, 0.85, 0.3);
  parcel.visible = false;
  rig.add(torso, head, armL, armR, legL, legR, parcel);

  const meshes = [torso, head, hair, armLm, armRm, legLm, legRm];
  for (const m of meshes) m.userData.agentId = seed;

  let bubble: HTMLDivElement | null = null;
  if (overlay) {
    bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.style.display = "none";
    overlay.appendChild(bubble);
  }
  const p: Person = {
    id: seed,
    root,
    rig,
    head,
    torso,
    armL,
    armR,
    legL,
    legR,
    parcel,
    meshes,
    bubble,
    pose: "stand",
    working: false,
    activity: "waiting",
    monitor: null,
    busy: false,
    seated: false,
  };
  setPose(p, "stand");
  return p;
}

export function setPose(p: Person, pose: Pose): void {
  p.pose = pose;
  p.head.rotation.set(0, 0, 0);
  p.head.position.set(0, 1.2, 0);
  p.armL.rotation.set(0, 0, 0);
  p.armR.rotation.set(0, 0, 0);
  p.legL.rotation.set(0, 0, 0);
  p.legR.rotation.set(0, 0, 0);
  p.rig.position.y = 0;
  if (pose === "sit" || pose === "sleep" || pose === "hold") {
    p.legL.rotation.x = -Math.PI / 2;
    p.legR.rotation.x = -Math.PI / 2;
    p.armL.rotation.x = -1.0;
    p.armR.rotation.x = -1.0;
    p.rig.position.y = -0.02;
  }
  if (pose === "sleep") {
    p.head.rotation.x = 0.9;
    p.head.position.set(0, 1.12, 0.1);
    p.armL.rotation.x = -0.2;
    p.armR.rotation.x = -0.2;
  }
  if (pose === "hold") {
    p.head.rotation.x = -0.15;
    p.armL.rotation.x = -0.25;
    p.armR.rotation.x = -0.4;
  }
}

/** Walk cycle: legs and arms swing with a sine of the traveled distance. */
export function swing(p: Person, phase: number): void {
  const s = Math.sin(phase) * 0.7;
  p.legL.rotation.x = s;
  p.legR.rotation.x = -s;
  p.armL.rotation.x = p.parcel.visible ? -1.2 : -s;
  p.armR.rotation.x = p.parcel.visible ? -1.2 : s;
}

/** Bubble, working flag and pose for the agent's current activity. */
export function setActivity(p: Person, a: AgentView, atDesk: boolean): void {
  p.activity = a.activity;
  p.working = WORKING.has(a.activity);
  const shirt = p.working ? workMat : a.activity === "sleeping" ? sleepMat : bodyMat;
  for (const mesh of [p.torso, p.armL.children[0], p.armR.children[0]] as THREE.Mesh[]) mesh.material = shirt;
  if (!p.busy) {
    p.seated = atDesk;
    const seatPose = a.activity === "sleeping" ? "sleep" : a.activity === "waiting" ? "hold" : "sit";
    setPose(p, !atDesk ? "stand" : seatPose);
    if (atDesk && a.activity === "delegating") p.armR.rotation.x = -2.6;
  }
  if (p.bubble) {
    const text = BUBBLE[a.activity];
    p.bubble.dataset.activity = a.activity;
    p.bubble.textContent = text;
    p.bubble.style.display = text && !p.busy ? "block" : "none";
  }
}

/** Arm typing at the keyboard while seated and working. */
export function animateTyping(p: Person, now: number): void {
  if (p.busy || p.pose !== "sit" || !p.working || p.activity === "delegating") return;
  const s = Math.sin(now * Math.PI / 250) * 0.12;
  p.armL.rotation.x = -1.0 + s;
  p.armR.rotation.x = -1.0 - s;
}

/** Short tool feedback that settles at the resting keyboard pose. */
export function toolGesture(p: Person, progress: number): void {
  if (p.busy || p.pose !== "sit" || !p.working) return;
  const amplitude = Math.sin(progress * Math.PI) * 0.19;
  const step = Math.sin(progress * Math.PI * 10) * amplitude;
  p.armL.rotation.x = -1 + step;
  p.armR.rotation.x = -1 - step;
}

export function disposePerson(p: Person): void {
  p.root.removeFromParent();
  p.bubble?.remove();
}
