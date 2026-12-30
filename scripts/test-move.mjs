#!/usr/bin/env node
// Fast Node tests of how the camera moves over the world (ui/src/scene/voxel-pan.ts, ADR 0058), without a browser: the drag, the
// two fingers, the keys, the glide, the limit and the preference. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-move.mjs        (or `npm run test:move` from ui/)
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, finish, loadGrid, loadScene, ok, random, root, worlds } from "./scene-kit.mjs";

const scene = await loadScene({
  "voxel-pan.ts": "DRAG_SLOP, dragShift, dragTurns, EDGE, glideStep, groundPoint, handTarget, heading, keepInSight, keepOwed, owedAt, KEY_STEP_MS, KEY_TAP_MS, keyDirection, keyDrag, keyTurn, lateralAxis, panArea, panExcess, panZone, readWheel, releaseSpeed, sightReach, trailOf",
  "voxel-camera.ts": "FIELD_OF_VIEW, fitPerspective, islandBounds, islandBox, keepCameraClear, OVERVIEW_DIRECTION",
  "voxel-layout.ts": "chooseOverview, createIsland, hubId, hubModels, isHub, legacyFitPoints, makeRoute",
  "voxel-preload.ts": "layoutSession",
  "voxel-offscreen.ts": "anyInSight, awayStates, holdsOverview, inTurn, LOOKS_MAX, mayUncover, noticeText, offscreenGroups, openShare, placeNotices, poseOver, SIGNS_MAX, uncover",
  "voxel-labels.ts": "convexHull, expandBox, outlineOf, placeSigns, projectPoints, SIGN_KEEP, SIGN_WORK",
  "voxel-mesh-batch.ts": "buildRoleBatch",
  "voxel-motion.ts": "floatLift",
  "voxel-recipes.ts": "recipeId, recipeIds",
  "voxel-materials.ts": "voxelKinds",
  three: "PerspectiveCamera, Vector3",
});
const { PerspectiveCamera, Vector3 } = scene;
const batch = scene.buildRoleBatch(scene.voxelKinds, loadGrid);
if ("error" in batch) throw new Error(batch.error);
const byId = new Map(batch.recipes.map((recipe) => [recipe.id, recipe]));
const { buildFixture, FIXTURES, model, randomSpec, SEEDS, routesOf } = worlds(scene, byId);

/** 24 agents in 5 teams, three of them under another: 25 islands with Main, and 5 hubs. */
const TEAMS = ["software", "general", "product", "content", "game"];
const CROWD = Array.from({ length: 24 }, (_, i) => [`a${i}`, i < 21 ? "main" : `a${i - 21}`, TEAMS[i % 5]]);
const WIDTH = 1670, HEIGHT = 940;

/** What part of each island is in the frame and under no panel: one of each eight of its blocks, looked at one by one. */
function shares(islands, eye, [width, height], boxes) {
  const lens = new PerspectiveCamera(scene.FIELD_OF_VIEW, width / height, 0.5, 5000);
  lens.position.copy(eye.position);
  lens.lookAt(eye.target);
  lens.updateMatrixWorld();
  const m = lens.projectionMatrix.clone().multiply(lens.matrixWorldInverse).elements;
  return new Map([...islands].map(([id, { center, recipe: { blocks } }]) => {
    let seen = 0, all = 0;
    for (let i = 0; i < blocks.length; i += 32, all++) {
      const x = blocks[i] + center.x, y = blocks[i + 1], z = blocks[i + 2] + center.z, w = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (w < 0.5) continue;
      const u = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * width / 2, v = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * height / 2;
      if (u > 0 && u < width && v > 0 && v < height && !boxes.some((b) => u > b.left && u < b.right && v > b.top && v < b.bottom)) seen++;
    }
    return [id, seen / all];
  }));
}

/** The camera of index.ts, with the same steps and in the same order, over the pure functions. */
function cameraOver(spec, width = WIDTH, height = HEIGHT) {
  const islands = buildFixture(spec), area = scene.panArea(islands.values()), aspect = width / height;
  const legacy = scene.legacyFitPoints(islands.get("main"), spec.map(([id, parent, team], i) => model(id, parent, team, i + 1)), () => byId.get("refugio"), { activeId: null, focusId: null });
  const { target, offset } = scene.chooseOverview({ islands, routes: routesOf(islands), legacy, activeId: null, focusId: null, view: scene.OVERVIEW_DIRECTION, aspect, tall: height >= 680, panels: [] }).pose;
  const eye = { target: target.clone(), position: target.clone().add(offset) }, lens = new PerspectiveCamera(scene.FIELD_OF_VIEW, aspect, 0.5, 2400);
  const aim = () => {
    lens.position.copy(eye.position);
    lens.lookAt(eye.target);
    lens.updateMatrixWorld();
    return lens;
  };
  const project = (p) => { const v = p.clone().project(aim()); return { x: (v.x + 1) * width / 2, y: (1 - v.y) * height / 2, z: v.z }; };
  const hold = (by) => {
    const { x, z } = scene.keepInSight(area, eye, aspect, by);
    for (const point of [eye.target, eye.position]) point.set(point.x + x, point.y, point.z + z);
    scene.keepCameraClear(eye.position, eye.target, islands.values());
    return Math.hypot(x, z);
  };
  const ground = () => {
    const to = scene.handTarget(eye, false);
    if (to) eye.target.set(to.x, 0, to.z);
  };
  const place = (azimuth, elevation, distance) => {
    eye.position.setFromSphericalCoords(distance, (90 - elevation) * Math.PI / 180, azimuth * Math.PI / 180).add(eye.target);
    hold();
  };
  const angles = () => {
    const v = eye.position.clone().sub(eye.target), d = v.length();
    return { azimuth: Math.atan2(v.x, v.z) * 180 / Math.PI, elevation: Math.asin(v.y / d) * 180 / Math.PI, distance: d };
  };
  /** The islands with some block in the frame, looking at one of each eight. */
  const seen = () => {
    const matrix = aim().projectionMatrix.clone().multiply(lens.matrixWorldInverse).elements, out = [];
    for (const [id, { center, recipe: { blocks } }] of islands) {
      for (let i = 0; i < blocks.length; i += 32) {
        const x = blocks[i] + center.x, y = blocks[i + 1], z = blocks[i + 2] + center.z, w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
        if (w > 0.5 && Math.abs(matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) < w && Math.abs(matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) < w) { out.push(id); break; }
      }
    }
    return out;
  };
  /** Nearer (under 1) or farther, as the wheel and the keys do: around the target. */
  const zoom = (times) => {
    const offset = eye.position.clone().sub(eye.target), distance = offset.length();
    eye.position.copy(eye.target).addScaledVector(offset, Math.min(600, Math.max(15, distance * times)) / distance);
    scene.keepCameraClear(eye.position, eye.target, islands.values());
    hold();
  };
  return { islands, area, aspect, eye, height, project, hold, ground, place, zoom, angles, seen, slide: (pixels) => { ground(); return hold(scene.dragShift(pixels, eye, height)); } };
}
const agentsOf = (islands) => [...islands.values()].filter((island) => island.hub === null);
const apart = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };

// AC6: 400 px carry the map in X and in Z, the pointer keeps the ground it took, and nothing turns.
check("move.drag", () => {
  let worst = 0, turned = 0;
  const cam = cameraOver(CROWD);
  for (const [x, y] of [[400, 0], [0, 400], [0, -400], [-280, 280], [283, 283]]) {
    const c = cameraOver(CROWD);
    c.ground();
    const before = c.eye.target.clone(), was = c.angles();
    c.slide({ x, y });
    const now = c.angles(), moved = c.eye.target.clone().sub(before);
    ok(Math.abs(moved.x) > 20 && Math.abs(moved.z) > 20 && moved.y === 0, `${x},${y}: el mapa fue ${moved.toArray().map((v) => v.toFixed(1))}`);
    turned = Math.max(turned, apart(now.azimuth, was.azimuth), Math.abs(now.elevation - was.elevation), Math.abs(now.distance - was.distance));
  }
  ok(turned < 1e-3, `giró o cambió la distancia: ${turned}`);
  // small ones, from any side and height: what was in the middle goes with the pointer
  for (let azimuth = 0; azimuth < 360; azimuth += 45) for (const elevation of [25, 45, 80]) for (const [x, y] of [[8, 0], [0, 8], [-6, 6]]) {
    cam.eye.target.set(0, 0, 0);
    cam.place(azimuth, elevation, 400);
    const at = cam.eye.target.clone();
    cam.slide({ x, y });
    const p = cam.project(at);
    worst = Math.max(worst, Math.hypot(p.x - WIDTH / 2 - x, p.y - HEIGHT / 2 - y));
  }
  ok(worst < 0.4, `el mapa se separa ${worst.toFixed(2)} px del puntero en 8 px`);
  return `400 px en cinco direcciones, giro, altura y distancia a menos de ${turned.toExponential(0)}; el punto del medio sigue al puntero a ${worst.toFixed(2)} px`;
});

// AC7: from the overview any island gets to the middle, with one way of moving only.
check("move.reach", () => {
  const CLOSE = HEIGHT * 0.05, notes = [];
  /** Drags of a hand (at most half the window), swipes of a touchpad event by event, and keys frame by frame. */
  const ways = {
    arrastre: (cam, off) => cam.slide({ x: -Math.max(-WIDTH / 2, Math.min(WIDTH / 2, off.x)), y: -Math.max(-HEIGHT / 2, Math.min(HEIGHT / 2, off.y)) }),
    "dos dedos": (cam, off) => {
      const steps = 12;
      let swipe = null;
      for (let i = 0; i < steps; i++) {
        const deltaX = Math.round(Math.max(-40, Math.min(40, off.x / steps))), deltaY = Math.round(Math.max(-40, Math.min(40, off.y / steps)));
        if (!deltaX && !deltaY) continue;
        swipe = scene.readWheel(swipe, { deltaX, deltaY, deltaMode: 0, ctrlKey: false, wheelDeltaY: -deltaY, at: i * 16 });
        ok(swipe.kind === "move", `${deltaX},${deltaY} acerca`);
        cam.slide({ x: -deltaX, y: -deltaY });
      }
    },
    teclado: (cam, off) => {
      const to = scene.heading([[Math.abs(off.x) > 30 ? Math.sign(off.x) : 0, 0], [0, Math.abs(off.y) > 30 ? -Math.sign(off.y) : 0]]);
      for (let ms = 0; to && ms < scene.KEY_TAP_MS; ms += 16) cam.slide(scene.keyDrag(to, 16, cam.height));
    },
  };
  for (const [name, go] of Object.entries(ways)) {
    let reached = 0, most = 0;
    const { islands } = cameraOver(CROWD), all = agentsOf(islands);
    for (const { model: { agentId } } of all) {
      const cam = cameraOver(CROWD), to = cam.islands.get(agentId).center;
      let times = 0, off;
      for (; times < 400; times++) {
        const p = cam.project(to);
        off = { x: p.x - WIDTH / 2, y: p.y - HEIGHT / 2 };
        if (Math.abs(off.x) <= CLOSE && Math.abs(off.y) <= CLOSE) break;
        go(cam, off);
      }
      ok(times < 400, `${name}: ${agentId} quedó a ${off.x.toFixed(0)},${off.y.toFixed(0)} px del medio`);
      reached++;
      most = Math.max(most, times);
    }
    ok(all.length === 25, `${all.length} islas`);
    notes.push(`${name} ${reached} de 25 (hasta ${most} veces)`);
  }
  return notes.join(", ");
});

// AC8: whatever is done to it, some island is in the frame. Not that the target is in the area: blocks on screen.
check("move.sight", () => {
  let views = 0, fewest = Infinity;
  const look = (cam, what) => {
    const seen = cam.seen();
    views++;
    fewest = Math.min(fewest, seen.length);
    const { azimuth, elevation, distance } = cam.angles();
    const { x, z } = scene.keepInSight(cam.area, cam.eye, cam.aspect);
    ok(Math.hypot(x, z) < 1e-6, `${what}: queda ${Math.hypot(x, z)} fuera del límite`);
    ok(seen.length > 0, `${what}: ninguna isla en cuadro (mira ${cam.eye.target.toArray().map((v) => v.toFixed(0))}, azimut ${azimuth.toFixed(0)}, altura ${elevation.toFixed(0)}, distancia ${distance.toFixed(0)})`);
  };
  const next = random(808);
  for (const [name, spec] of [["1", []], ["8", FIXTURES.equipos.slice(0, 7)], ["25", CROWD]]) for (const [w, h] of [[WIDTH, HEIGHT], [640, 400], [500, 900]]) {
    const cam = cameraOver(spec, w, h);
    look(cam, `${name} al abrir`);
    for (const [x, y] of [[400, 0], [-400, 0], [0, 400], [0, -400]]) {
      for (let i = 0; i < 200; i++) cam.slide({ x, y });
      look(cam, `${name}, 200 arrastres a ${x},${y}`);
    }
    for (const [x, y] of [[5000, 0], [-5000, 0], [0, 5000], [0, -5000], [5000, 5000], [-5000, 5000]]) {
      cam.slide({ x, y });
      look(cam, `${name}, salto de ${x},${y}`);
    }
    // pushed to an edge, turned and zoomed there: from the farthest to closer than anybody can read a sign
    for (let i = 0; i < 700; i++) {
      const way = next() * 2 * Math.PI;
      cam.slide({ x: Math.cos(way) * 5000, y: Math.sin(way) * 5000 });
      look(cam, `${name}, al borde`);
      for (let k = 0; k < 3; k++) {
        cam.place(next() * 360, 10 + next() * 70, [15, 30, 60, 120, 300, 600][Math.floor(next() * 6)]);
        look(cam, `${name}, al girar y acercar en el borde`);
        for (let n = 0; n < 6; n++) cam.slide({ x: Math.cos(way) * 80, y: Math.sin(way) * 80 });
        look(cam, `${name}, al seguir empujando`);
      }
    }
  }
  return `${views} vistas con 1, 8 y 25 islas en tres ventanas; siempre ${fewest} isla o más en cuadro`;
});

// At the nearest zoom, step by step to each side, ahead and back, from four headings and over every island: never inside of one.
check("move.clear", () => {
  let steps = 0, walked = 0;
  for (const [name, spec] of [["1", []], ["8", FIXTURES.equipos.slice(0, 7)], ["25", CROWD]]) for (const elevation of [10, 28, 65]) {
    const cam = cameraOver(spec, 640, 400), boxes = [...cam.islands].map(([id, island]) => [id, scene.islandBox(island)]);
    for (const { model: { agentId }, center } of cam.islands.values()) for (let azimuth = 38; azimuth < 398; azimuth += 90) {
      for (const [to, back] of [["ArrowLeft", "ArrowRight"], ["ArrowUp", "ArrowDown"]]) {
        cam.eye.target.set(center.x, 0, center.z);
        cam.place(azimuth, elevation, 15);
        for (const [key, times] of [[to, 40], [back, 80], [to, 40]]) for (let i = 1; i <= times; i++) {
          cam.zoom(0); // the nearest, also after getting out of the way of an island
          const from = cam.eye.target.clone();
          cam.slide(scene.keyDrag(scene.keyDirection({ key, code: key }), scene.KEY_STEP_MS, 400));
          walked += cam.eye.target.distanceTo(from);
          steps++;
          const inside = boxes.find(([, box]) => box.containsPoint(cam.eye.position));
          ok(!inside, `${name} islas, sobre ${agentId}, azimut ${azimuth}, altura ${elevation}: la cámara entró en ${inside?.[0]} con ${key} ${i}`);
        }
      }
    }
  }
  ok(walked / steps > 0.3, `casi no se movió (${(walked / steps).toFixed(2)} por paso): no prueba nada`);
  return `${steps} pasos con 1, 8 y 25 islas (${(walked / steps).toFixed(1)} bloques cada uno), siempre afuera`;
});

/** Pushes the map in small drags, the same way over the plan, until it stops or `there` says so. Gives how far it went that way. */
function push(cam, way, there = () => false) {
  const right = scene.lateralAxis(cam.eye.position, cam.eye.target), side = way.dot(right), ahead = way.x * right.z - way.z * right.x, pixels = cam.height * 0.03;
  let gone = 0;
  for (let i = 0; i < 2000; i++) {
    const from = cam.eye.target.clone(), depth = Math.min(3, 1 / scene.groundPoint(cam.eye).sine), long = Math.hypot(side, ahead / depth);
    cam.slide({ x: -side / long * pixels, y: ahead / depth / long * pixels });
    const step = cam.eye.target.clone().sub(from).dot(way);
    gone += step;
    if (step < 0.01 || there()) return gone;
  }
  ok(false, "no se frena nunca");
}

// Close to an island the map stops at its edge, and going farther away always lets it go on the same way: every step of the zoom
// gives room, until another island is there. With only one there is none to get to: it goes on until 40 blocks past its edge.
check("move.unstick", () => {
  const NOTCH = 1.12, notes = [];
  for (const [name, spec, size] of [["1", [], [WIDTH, HEIGHT]], ["1 en 640x400", [], [640, 400]], ["8", FIXTURES.equipos.slice(0, 7), [WIDTH, HEIGHT]], ["8 en 640x400", FIXTURES.equipos.slice(0, 7), [640, 400]], ["25", CROWD, [WIDTH, HEIGHT]]]) {
    const cam = cameraOver(spec, ...size), all = [...cam.islands.values()], { box, cores } = cam.area;
    const reach = () => { const { distance, sine } = scene.groundPoint(cam.eye); return scene.sightReach(distance, sine, cam.aspect); };
    const nearest = () => all[cores.map((c) => { // the island whose core is nearest to the middle of the view
      const x = cam.eye.target.x - c.x, z = cam.eye.target.z - c.z;
      return Math.hypot(x, z) * (1 - Math.min(1, 1 / Math.max(1e-9, Math.hypot(x / c.halfX, z / c.halfZ))));
    }).reduce((best, far, i, every) => (far < every[best] ? i : best), 0)];
    const trips = all.length === 1 ? Array.from({ length: 16 }, (_, k) => [all[0], null, new Vector3(Math.sin(k * Math.PI / 8), 0, Math.cos(k * Math.PI / 8))])
      : all.flatMap((a) => all.filter((b) => b !== a).map((b) => [a, b, b.center.clone().sub(a.center).setY(0)]));
    let stops = 0, trapped = 0, most = 0, farthest = 0;
    for (const [i, [a, b, line]] of trips.entries()) for (const elevation of all.length > 10 ? [[10, 28, 50, 80][i % 4]] : [10, 28, 50, 80]) {
      const way = line.clone().normalize(), azimuth = (i * 45 + elevation) % 360, where = `${name}, de ${a.model.agentId}${b ? ` a ${b.model.agentId}` : ""}, azimut ${azimuth}, altura ${elevation}`;
      cam.eye.target.set(a.center.x, 0, a.center.z);
      cam.place(azimuth, elevation, 15);
      const start = cam.eye.target.clone(), gone = () => cam.eye.target.clone().sub(start).dot(way);
      /** Level with the other island, or over any other on the way; with one, at the wall. */
      const wall = () => [cam.eye.target.x - box.minX, box.maxX - cam.eye.target.x, cam.eye.target.z - box.minZ, box.maxZ - cam.eye.target.z].some((left) => left < 0.02);
      const there = b ? () => gone() >= line.length() - 1 || cores.some((c, k) => all[k] !== a && Math.hypot((cam.eye.target.x - c.x) / c.halfX, (cam.eye.target.z - c.z) / c.halfZ) < 1) : wall;
      push(cam, way, there);
      let zooms = 0;
      for (; !there(); zooms++) {
        const { distance } = cam.angles(), had = reach();
        ok(distance < 599, `${where}: del todo lejos, quedó a ${gone().toFixed(0)} bloques y no sigue`);
        cam.zoom(NOTCH);
        const room = reach() - had, went = push(cam, way, there);
        stops++;
        ok(there() || went > room * 0.5, `${where}, a ${gone().toFixed(0)} bloques: alejar de ${distance.toFixed(0)} dio ${room.toFixed(2)} bloques más de vista y solo avanzó ${went.toFixed(2)}`);
      }
      trapped += zooms > 0;
      most = Math.max(most, zooms);
      farthest = Math.max(farthest, cam.angles().distance);
      ok(cam.seen().length > 0, `${where}: al llegar no hay ninguna isla en cuadro`);
      // and it has got there: coming near again stays on the other one
      while (cam.angles().distance > 15.01 && zooms-- > -60) cam.zoom(1 / NOTCH);
      ok((nearest() === a) === !b, `${where}: al acercar de nuevo queda en ${nearest().model.agentId}`);
    }
    ok(trapped > trips.length * 0.5, `${name}: solo se frenó en ${trapped} de ${trips.length} viajes, no prueba nada`);
    notes.push(`${name}: ${trapped} viajes frenados, ${stops} pasos de zoom y todos dieron lugar (${most} seguidos como mucho, hasta ${farthest.toFixed(0)} de distancia)`);
  }
  return notes.join("; ");
});

// The limit does not move a camera that is in its place: not the overviews, nor the flights to an island, nor twice.
check("move.still", () => {
  let count = 0, worst = 0;
  for (const [name, spec] of [...Object.entries(FIXTURES), ["25", CROWD], ...SEEDS.map((seed) => [`semilla ${seed}`, randomSpec(seed)])]) {
    const cam = cameraOver(spec);
    const still = (what) => {
      count++;
      const { x, z } = scene.keepInSight(cam.area, cam.eye, cam.aspect);
      worst = Math.max(worst, Math.hypot(x, z));
      ok(Math.hypot(x, z) === 0, `${name}, ${what}: el límite la corre ${Math.hypot(x, z)}`);
    };
    const before = cam.angles(), middle = cam.project(new Vector3(0, 0, 0));
    still("vista general");
    cam.ground();
    const after = cam.angles(), same = cam.project(new Vector3(0, 0, 0));
    still("vista general, con la mira en el suelo");
    ok(apart(before.azimuth, after.azimuth) < 1e-6 && Math.abs(before.elevation - after.elevation) < 1e-6 && Math.hypot(middle.x - same.x, middle.y - same.y) < 1e-6, `${name}: llevar la mira al suelo se ve`);
    if (count > 60) continue;
    for (const island of cam.islands.values()) {
      const pose = scene.fitPerspective(scene.islandBounds(island), scene.OVERVIEW_DIRECTION, cam.aspect, true, undefined, true);
      cam.eye.target.copy(pose.target);
      cam.eye.position.copy(pose.target).add(pose.offset);
      still(`vuelo a ${island.model.agentId}`);
      cam.slide({ x: 5000, y: 3000 });
      still("ya en el límite");
    }
  }
  return `${count} vistas sin correr`;
});

// Against the limit the map slides along it, and coming back answers at once: nothing is kept of what went past.
check("move.edge", () => {
  const cam = cameraOver(CROWD);
  let last = Infinity, pushes = 0;
  for (; last > 0.01 && pushes < 400; pushes++) last = cam.slide({ x: 60, y: 0 });
  ok(pushes < 400, `contra el límite sigue avanzando: ${last}`);
  const at = cam.eye.target.clone();
  for (let i = 0; i < 5; i++) cam.slide({ x: 5000, y: 0 }); // much farther than there is
  ok(Math.max(cam.slide({ x: 40, y: 60 }), cam.slide({ x: 40, y: -60 })) > 5, "contra el límite no se corre a lo largo");
  cam.eye.position.add(at.clone().sub(cam.eye.target));
  cam.eye.target.copy(at);
  ok(cam.slide({ x: -40, y: 0 }) > 5, "al volver no responde enseguida");
  // from a close view of Main the way to its hub is open, and from there to its islands
  const near = cameraOver(CROWD), hub = near.islands.get(scene.hubId("software")), main = near.islands.get("main");
  const crossing = (from, to, distance) => {
    near.eye.target.set(from.center.x, 0, from.center.z);
    near.place(40, 28, distance);
    for (let i = 0; i < 600; i++) {
      const p = near.project(to.center), x = p.x - WIDTH / 2, y = p.y - HEIGHT / 2, long = Math.hypot(x, y);
      if (long < 40) return true;
      near.slide({ x: -x / long * Math.min(30, long), y: -y / long * Math.min(30, long) });
    }
    return false;
  };
  const first = near.islands.get("a0"), from = (a, b) => [15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 200].find((distance) => crossing(a, b, distance));
  const toHub = from(main, hub), toIsland = from(hub, first);
  ok(toHub !== undefined && toHub <= 150 && toIsland !== undefined && toIsland <= 105, `Main → nudo desde ${toHub}, nudo → isla desde ${toIsland}`);
  return `se corre a lo largo y vuelve enseguida; se cruza de Main a su nudo desde ${toHub} bloques de distancia y del nudo a su isla desde ${toIsland}`;
});

check("move.sight-reach", () => {
  // the circle of ground is whole in the frame, and touches its border: by brute force, over the projection of a real camera
  let cases = 0;
  for (const elevation of [10, 20, 28, 45, 65, 80]) for (const aspect of [0.55, 1, 1.6, 1.78, 2.4]) for (const distance of [15, 120, 600]) {
    const lens = new PerspectiveCamera(scene.FIELD_OF_VIEW, aspect, 0.01, 5000), sine = Math.sin(elevation * Math.PI / 180);
    lens.position.set(0, distance * sine, distance * Math.cos(elevation * Math.PI / 180));
    lens.lookAt(0, 0, 0);
    lens.updateMatrixWorld();
    const reach = scene.sightReach(distance, sine, aspect);
    let most = 0;
    for (let a = 0; a < 360; a++) {
      const v = new Vector3(Math.sin(a * Math.PI / 180) * reach, 0, Math.cos(a * Math.PI / 180) * reach).project(lens);
      most = Math.max(most, Math.abs(v.x), Math.abs(v.y));
    }
    ok(most <= 1 + 1e-6 && most > 0.995, `altura ${elevation}, forma ${aspect}: el círculo llega a ${most} del borde`);
    cases++;
  }
  return `${cases} vistas`;
});

// What says that a drag is a throw, and how the glide ends.
check("move.glide", () => {
  const trail = (steps) => steps.reduce((all, [at, x, y = 0]) => scene.trailOf(all, { at, x, y }), []);
  const steady = trail(Array.from({ length: 20 }, (_, i) => [i * 16, 16]));
  const speed = scene.releaseSpeed(steady, 19 * 16);
  ok(Math.abs(speed.x - 1) < 0.02 && speed.y === 0, `16 px cada 16 ms: ${JSON.stringify(speed)}`);
  ok(scene.releaseSpeed(steady, 19 * 16 + 120) === null, "soltar después de quedarse quieto lo lanza");
  ok(scene.releaseSpeed([], 100) === null && scene.releaseSpeed(trail([[0, 5000]]), 1) === null, "un solo paso lo lanza");
  const wild = scene.releaseSpeed(trail([[0, 5000], [8, 5000], [16, -200, 5000]]), 16);
  ok(Math.hypot(wild.x, wild.y) <= 4 + 1e-9, `un salto lo lanza a ${Math.hypot(wild.x, wild.y)} px/ms`);
  let longest = 0;
  for (const ms of [4, 16, 33, 50]) {
    let left = { x: 4, y: 0 }, spent = 0, covered = 0;
    while (left && spent < 10000) {
      const step = scene.glideStep(left, ms);
      ok(step.by.x > 0 && (!step.speed || step.speed.x < left.x), "el envión no se frena");
      covered += step.by.x;
      left = step.speed;
      spent += ms;
    }
    ok(left === null && spent < 1500, `el envión más fuerte dura ${spent} ms`);
    ok(Math.abs(covered - 4 * 180) < 15, `a ${ms} ms por cuadro recorre ${covered.toFixed(0)} px`);
    longest = Math.max(longest, spent);
  }
  return `el más fuerte termina en ${longest} ms y recorre lo mismo a cualquier ritmo`;
});

check("move.keys", () => {
  const of = (key, code) => scene.keyDirection({ key, code });
  for (const [arrow, letter] of [["ArrowLeft", "a"], ["ArrowRight", "d"], ["ArrowUp", "w"], ["ArrowDown", "s"]]) {
    const code = `Key${letter.toUpperCase()}`;
    for (const key of [letter, letter.toUpperCase()]) ok(String(of(key, code)) === String(of(arrow, arrow)), `${key} no es ${arrow}`);
  }
  ok(String(of("ArrowLeft", "Numpad4")) === "-1,0", "la flecha del teclado numérico no anda");
  for (const [key, code] of [["Home", "Home"], ["+", "Equal"], ["q", "KeyQ"], ["Enter", "Enter"], ["4", "Numpad4"], ["F4", "F4"], ["Process", "KeyP"], ["Tab", "Tab"]]) ok(of(key, code) === null, `${key} mueve`);
  ok(scene.heading([]) === null && scene.heading([[-1, 0], [1, 0]]) === null, "dos opuestas no se anulan");
  ok(Math.abs(Math.hypot(...scene.heading([[1, 0], [0, 1]])) - 1) < 1e-9 && String(scene.heading([[1, 0], [1, 0]])) === "1,0", "en diagonal, o con las dos teclas de un lado, va más rápido");
  // each key takes the view where it says, and the same at any frame rate
  const cam = cameraOver(CROWD);
  cam.ground();
  cam.eye.target.set(0, 0, 0);
  cam.place(33, 35, 400);
  const from = cam.eye.target.clone(), right = scene.lateralAxis(cam.eye.position, cam.eye.target);
  const run = (key, ms, total) => {
    const back = cam.eye.position.clone().sub(cam.eye.target);
    for (let t = 0; t < total; t += ms) cam.slide(scene.keyDrag(of(key, key), ms, HEIGHT));
    const moved = cam.eye.target.clone().sub(from);
    cam.eye.target.copy(from);
    cam.eye.position.copy(from).add(back);
    return { side: moved.dot(right), ahead: moved.x * right.z - moved.z * right.x };
  };
  const steps = [];
  for (const [key, axis, sign] of [["ArrowRight", "side", 1], ["ArrowLeft", "side", -1], ["ArrowUp", "ahead", 1], ["ArrowDown", "ahead", -1]]) {
    const slow = run(key, 32, 320), fast = run(key, 8, 320), other = axis === "side" ? "ahead" : "side";
    ok(slow[axis] * sign > 20 && Math.abs(slow[other]) < 1e-6, `${key}: ${JSON.stringify(slow)}`);
    ok(Math.abs(slow[axis] - fast[axis]) < 1e-6, `${key} no recorre lo mismo a otro ritmo`);
    // the height of the window in a second, on the ground
    const want = 0.32 * 2 * Math.tan(scene.FIELD_OF_VIEW * Math.PI / 360) * 400 * (axis === "side" ? 1 : 1 / Math.sin(35 * Math.PI / 180));
    ok(Math.abs(Math.abs(slow[axis]) - want) < 1e-6, `${key} recorre ${slow[axis]} y no ${want}`);
    steps.push(Math.abs(slow[axis]).toFixed(0));
  }
  const left = scene.keyTurn([-1, 0], 1000), up = scene.keyTurn([0, 1], 1000);
  ok(Math.abs(left.theta - Math.PI / 2) < 1e-9 && left.phi === 0 && Math.abs(up.phi + Math.PI / 4) < 1e-9 && up.theta === 0, `con Mayús: ${JSON.stringify([left, up])}`);
  return `flechas y WASD; en 320 ms, ${steps.join("/")} bloques a 400 de distancia`;
});

// Each kind of device, as Windows sends it: what the browser gives for every event, in order.
check("move.wheel", () => {
  const run = (events, zooms = false) => {
    let swipe = null, at = 0;
    return events.map(([deltaX, deltaY, gap = 16, more = {}], i) => {
      const { option = zooms, ...rest } = more;
      at += i ? gap : 5000;
      swipe = scene.readWheel(swipe, { deltaX, deltaY, deltaMode: 0, ctrlKey: false, wheelDeltaY: -deltaY, at, ...rest }, option);
      return swipe.kind;
    });
  };
  const all = (name, events, kind, zooms = false) => {
    const got = run(events, zooms);
    ok(got.every((k) => k === kind), `${name}${zooms ? ", siempre acercar" : ""}: ${got.join(" ")}`);
  };
  const notch = (n, px, gap) => [0, n * px, gap, { wheelDeltaY: -120 * n }];
  // a wheel, at each scale of Windows and with other lines per notch; slow, fast (two and three notches in an event) and back
  for (const px of [100, 80, 66.6667, 57.142, 133.333, 33.333, 300, 1]) all(`rueda de ${px} px`, [notch(1, px), notch(1, px, 400), notch(1, px, 40), notch(2, px, 16), notch(3, px, 16), notch(-1, px, 90), notch(-1, px, 2000)], "zoom");
  all("rueda por líneas", [[0, 3, 0, { deltaMode: 1, wheelDeltaY: undefined }], [0, -3, 30, { deltaMode: 1, wheelDeltaY: undefined }]], "zoom");
  all("rueda sin wheelDeltaY", [[0, 100, 0, { wheelDeltaY: undefined }], [0, -100, 300, { wheelDeltaY: 0 }]], "zoom");
  // two fingers: they start slow, run, and coast to the end; straight, sideways and in diagonal
  const coast = [1, 2, 5, 11, 24, 46, 71, 92, 110, 120, 131, 120, 96, 74, 55, 38, 25, 16, 10, 6, 3, 2, 1, 1];
  all("dos dedos hacia abajo", coast.map((v) => [0, v]), "move");
  all("dos dedos hacia arriba, a otra escala", coast.map((v) => [0, -v / 1.5, 16, { wheelDeltaY: Math.trunc(v * 1.2) }]), "move");
  all("dos dedos de costado", coast.map((v) => [v, 0]), "move");
  all("dos dedos en diagonal", coast.map((v) => [-v, Math.round(v / 3)]), "move");
  all("dos dedos que paran y siguen", [[0, 4], [0, 9], [0, 6, 900], [0, 12]], "move");
  // the step in the middle of a swipe that is as long as a notch
  all("un paso de 120 en pleno gesto", [[0, 90], [0, 120], [0, 240], [0, 101]], "move");
  all("pellizco", [1, 3, 6.5, 9, -4, -120].map((v) => [0, v, 16, { ctrlKey: true, wheelDeltaY: Math.trunc(-v) }]), "zoom");
  ok(run([[0, 6], [0, 9], [0, 3, 30, { ctrlKey: true }], [0, 7, 400], [0, 8]]).join() === "move,move,zoom,move,move", "de mover a pellizcar y otra vez a mover");
  ok(run([[0, 6], [0, 9], notch(1, 100, 700), notch(1, 100, 60)]).join() === "move,move,zoom,zoom", "del touchpad al mouse");
  ok(run([notch(1, 100), notch(1, 100, 60), [0, 4, 700], [2, 9]]).join() === "zoom,zoom,move,move", "del mouse al touchpad");
  ok(run([[0, 6], [0, 0], [0, 7]]).join() === "move,move,move", "un evento vacío corta el gesto");
  all("rueda que se inclina", [[100, 0, 0, { wheelDeltaY: 0 }]], "move");
  // a wheel of high resolution: parts of a notch, at each scale of Windows, with other lines per notch, slow, fast and speeding up
  const fine = (units, gap, lines, scale) => [0, units * lines / 3.6 / scale, gap, { wheelDeltaY: -units, scale }];
  let wheels = 0;
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) for (const lines of [1, 2, 3]) for (const part of [8, 10, 12, 15, 20, 24, 30, 40, 60]) for (const gap of [8, 40, 300]) {
    all(`rueda fina de ${part}, ${lines} líneas, al ${scale * 100} %, cada ${gap} ms`, [1, 1, 2, 3, 5, 3, 2, 1, -1, -1].map((n) => fine(n * part, gap, lines, scale)), "zoom");
    wheels++;
  }
  // two fingers whatever they start with: Windows gives the same in pixels and in `wheelDeltaY`, before or after its scale
  const starts = new Set();
  let swipes = 0;
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) for (const scaled of [false, true]) for (const bit of [0, 0.89]) for (let first = 1 + bit; first <= 400; first++) {
    const step = (v, gap = 16) => [0, v / scale, gap, { wheelDeltaY: -Math.trunc(scaled ? v / scale : v), scale }];
    const got = run([step(first), step(first + 14), step(120), step(first / 2), step(3, 90), step(1, 140)]);
    ok(new Set(got).size === 1, `dos dedos desde ${first} al ${scale * 100} %: cambia a la mitad, ${got.join(" ")}`);
    if (got[0] === "zoom") starts.add(Math.trunc(scaled ? first / scale : first));
    swipes++;
  }
  ok([...starts].every((units) => units % 120 === 0), `dos dedos que acercan sin empezar en una muesca justa: ${[...starts].filter((units) => units % 120)}`);
  // one gesture right after another
  ok(run([[0, 6], [0, 9], [0, 3, 16, { ctrlKey: true }], [0, 4, 16, { ctrlKey: true }], [0, 7], [0, 8]]).join() === "move,move,zoom,zoom,move,move", "un pellizco en medio de dos dedos");
  ok(run([notch(1, 100), [0, 3, 16, { ctrlKey: true }], notch(1, 100, 16), [0, 5, 400]]).join() === "zoom,zoom,zoom,move", "un pellizco en medio de la rueda");
  ok(run([[0, 0], [0, 7], [0, 9]]).slice(1).join() === "move,move", "un evento vacío al empezar decide el gesto");
  ok(run([notch(1, 100), [100, 0, 60], [100, 0, 60], [100, 0, 60], [100, 0, 60]]).join() === "zoom,zoom,zoom,move,move", "la rueda que se inclina justo después de girar");
  // «Siempre acercar»: up and down, whatever it comes from; to a side, and the pinch, as always
  all("rueda", [notch(1, 100), notch(1, 100, 400), notch(-2, 100, 40)], "zoom", true);
  all("rueda fina", [15, 30, 45, 30].map((units) => fine(units, 16, 3, 1)), "zoom", true);
  all("mouse que da cualquier paso", [7, 13, 37, 41, 9].map((units) => fine(units, 16, 3, 1.25)), "zoom", true);
  all("dos dedos hacia abajo", coast.map((v) => [0, v]), "zoom", true);
  all("dos dedos hacia arriba, no del todo derechos", coast.map((v, i) => [i % 3 ? 0 : Math.round(v / 4), -v]), "zoom", true);
  all("dos dedos de costado", coast.map((v) => [v, 0]), "move", true);
  all("dos dedos de costado, no del todo derechos", coast.map((v, i) => [-v, i % 3 ? 0 : Math.round(v / 4)]), "move", true);
  all("rueda que se inclina", [[100, 0, 0, { wheelDeltaY: 0 }], [100, 0, 40, { wheelDeltaY: 0 }]], "move", true);
  all("pellizco", [1, 3, 6.5, -4].map((v) => [0, v, 16, { ctrlKey: true }]), "zoom", true);
  // it may lean to the other side in its first 4 px, that nobody sees; then never
  ok(run([[1, 0], [0, 3], [0, 9], [4, 2], [9, 1], [0, 12]], true).join() === "move,zoom,zoom,zoom,zoom,zoom", "hacia abajo, con el primer píxel de costado");
  ok(run([[0, 1], [3, 0], [9, 0], [2, 7], [0, 9], [12, 0]], true).join() === "zoom,move,move,move,move,move", "de costado, con el primer píxel hacia abajo");
  // choosing the other one: the gesture that is on ends as it began, and the next one is as it says
  const zooms = { option: true }, auto = { option: false };
  ok(run([[0, 6], [0, 9], [0, 12, 16, zooms], [0, 9, 16, zooms], [0, 9, 400, zooms]]).join() === "move,move,move,move,zoom", "al elegir «Siempre acercar» en pleno gesto");
  ok(run([[0, 6, 16, zooms], [0, 9, 16, zooms], [0, 12, 16, auto], [0, 9, 400, auto]]).join() === "zoom,zoom,zoom,move", "al volver a «Automático» en pleno gesto");
  // known limits (ADR 0058), here so that nobody finds them by surprise: what comes first is the same from both devices
  all("dos dedos que empiezan justo con 120", [[0, 120], [0, 134], [0, 60]], "zoom");
  all("touchpad sin controlador de precisión", [notch(1, 100), notch(1, 100, 30)], "zoom");
  all("rueda fina que da pasos que no son parte de una muesca", [7, 13, 37, 41].map((units) => fine(units, 16, 3, 1)), "move");
  all("rueda fina, con 5 líneas por muesca y Windows al 150 %", [fine(10, 16, 5, 1.5), fine(20, 16, 5, 1.5)], "move");
  all("rueda pegada a dos dedos", [[0, 9], [0, 6], notch(1, 100, 100), notch(1, 100, 100)], "move");
  all("dos dedos pegados a la rueda", [notch(1, 100), [0, 6, 100], [0, 9], [1, 12]], "zoom");
  return `rueda a ocho escalas, ${wheels} ruedas finas, ${swipes} comienzos de dos dedos, pellizco, uno pegado a otro, las dos opciones y los casos ambiguos conocidos`;
});

check("move.buttons", () => {
  const of = (drag) => [0, 1, 2].map((button) => [false, true].map((modified) => scene.dragTurns(button, modified, drag)));
  ok(JSON.stringify(of("move")) === "[[false,true],[null,null],[true,false]]", `mover: ${JSON.stringify(of("move"))}`);
  ok(JSON.stringify(of("turn")) === "[[true,false],[null,null],[false,true]]", `girar: ${JSON.stringify(of("turn"))}`);
  return "izquierdo mueve y derecho gira, o al revés; Mayús los cambia";
});

// ADR 0058: an island leaves and there is only sky. The camera owes what it takes to be at the limit again: no gesture pays it at once,
// and once it is paid some island is on screen, with 1, 8 and 25 islands and from any side.
check("move.gone", () => {
  let sky = 0, seen = 0, steps = 0, longest = 0, halfway = 0, stale = 0;
  for (const count of [1, 2, 4, 6, 8, 25]) for (const [width, height] of [[640, 400], [1280, 800]]) {
    const spec = CROWD.slice(0, count - 1), cam = cameraOver(spec, width, height), { eye, area, aspect } = cam;
    const outlines = new Map([...cam.islands.values()].map(({ recipe }) => [recipe.id, scene.outlineOf(recipe.blocks)]));
    const anySeen = () => {
      const lens = new PerspectiveCamera(scene.FIELD_OF_VIEW, aspect, 0.5, 2400);
      lens.position.copy(eye.position);
      lens.lookAt(eye.target);
      lens.updateMatrixWorld();
      const view = lens.projectionMatrix.clone().multiply(lens.matrixWorldInverse).elements;
      return scene.anyInSight([...cam.islands.values()].map(({ center: { x, z }, recipe }) => {
        const center = { x, y: 0, z };
        return { hull: scene.convexHull(scene.projectPoints(outlines.get(recipe.id).points, center, view, width, height)), blocks: recipe.blocks, center };
      }), view, { width, height, panels: [] });
    };
    const move = ({ x, z }) => { for (const point of [eye.target, eye.position]) point.set(point.x + x, point.y, point.z + z); };
    // where an island was, that is not any more: past the limit
    for (let azimuth = 10; azimuth < 360; azimuth += 50) for (const elevation of [15, 45, 80]) for (const distance of [40, 150]) for (const past of [60, 400]) {
      const out = azimuth * 7 * Math.PI / 180, place = () => {
        eye.target.set(Math.sin(out) * (area.box.maxX + past), 0, Math.cos(out) * (area.box.maxZ + past));
        eye.position.setFromSphericalCoords(distance, (90 - elevation) * Math.PI / 180, azimuth * Math.PI / 180).add(eye.target);
      };
      const what = `${count} islas, ${width}x${height}, azimut ${azimuth}, altura ${elevation}, a ${distance}, ${past} afuera`;
      place();
      const debt = scene.owedAt(area, eye, aspect, true), far = Math.hypot(debt.x, debt.z);
      ok(far > 1, `${what}: no quedó afuera`);
      if (anySeen()) seen++;
      else sky++;
      ok(!anySeen() || cam.seen().length > 0, `${what}: no hay ninguna isla en cuadro y dice que sí`);
      // a gesture of each kind: never farther than it asks for (but the hundredth that the edge itself slides), and what is owed only gets less
      for (const [name, act] of Object.entries({
        "un cuadro sin mover": () => undefined,
        ...Object.fromEntries([[6, 0], [-6, 3], [0, -6]].map(([x, y]) => [`arrastre ${x},${y}`, () => scene.dragShift({ x, y }, eye, height)])),
      })) {
        place();
        let owed = debt;
        for (let i = 0; i < 20; i++) {
          const asked = act(), was = Math.hypot(owed.x, owed.z), step = scene.keepOwed(area, eye, aspect, owed, asked), went = Math.hypot(step.by.x, step.by.z);
          ok(went <= (asked ? Math.hypot(asked.x, asked.z) : 0) + 0.01, `${what}, ${name}: salta ${went.toFixed(1)}`);
          move(step.by);
          owed = step.owed;
          steps++;
          if (!owed) break;
          ok(Math.hypot(owed.x, owed.z) <= was + 1e-6, `${what}, ${name}: debe más que antes`);
        }
      }
      // taken half way back: it owes what is left from there. The whole debt would throw it to the other side, that is what `stale` measures
      for (const part of [0.2, 0.5, 0.8, 0.95]) for (const [name, before, by] of [
        ["arrastre", () => {}, () => scene.dragShift({ x: 6, y: -3 }, eye, height)],
        ["giro", () => eye.position.sub(eye.target).applyAxisAngle(new Vector3(0, 1, 0), 0.03).add(eye.target), () => undefined],
        ["rueda", () => eye.position.sub(eye.target).multiplyScalar(0.95).add(eye.target), () => undefined],
        ["flecha", () => {}, () => scene.dragShift(scene.keyDrag([-1, 0], 16, height), eye, height)],
      ]) {
        place();
        move({ x: debt.x * part, z: debt.z * part });
        let owed = scene.owedAt(area, eye, aspect, true);
        for (let i = 0; i < 6; i++) {
          before();
          const asked = by(), step = scene.keepOwed(area, eye, aspect, owed, asked), went = Math.hypot(step.by.x, step.by.z);
          if (!i && !asked) stale = Math.max(stale, Math.hypot(...Object.values(scene.keepOwed(area, eye, aspect, debt, { x: 0, z: 0 }).by)));
          ok(went <= (asked ? Math.hypot(asked.x, asked.z) : 0) + 0.01, `${what}, a ${part} de la vuelta, ${name}: salta ${went.toFixed(1)}`);
          move(step.by);
          owed = step.owed;
          halfway++;
        }
      }
      place();
      move(debt);
      const rest = scene.keepInSight(area, eye, aspect);
      ok(Math.hypot(rest.x, rest.z) < 1e-6, `${what}: al volver le faltan ${Math.hypot(rest.x, rest.z)}`);
      ok(anySeen(), `${what}: volvió y sigue sin ver ninguna`);
      longest = Math.max(longest, far);
    }
  }
  ok(stale > 20, `con la deuda del comienzo saltaría ${stale.toFixed(1)}: no prueba nada`);
  ok(sky > 300, `solo ${sky} vistas de puro cielo: no prueba nada`);
  // owing nothing it is the limit of always
  const cam = cameraOver(CROWD);
  for (const by of [undefined, { x: 9, z: -4 }, { x: 5000, z: 0 }]) {
    const { by: got, owed } = scene.keepOwed(cam.area, cam.eye, cam.aspect, null, by);
    ok(owed === null && JSON.stringify(got) === JSON.stringify(scene.keepInSight(cam.area, cam.eye, cam.aspect, by)), "sin deber nada, el límite es otro");
  }
  return `${sky} vistas de puro cielo y ${seen} con algo, ${steps} pasos sin salto y ${halfway} con la vuelta a medio hacer (debiendo lo del comienzo saltaría ${stale.toFixed(0)}); vuelve hasta ${longest.toFixed(0)} bloques y siempre ve alguna`;
});

// Zooming in for ever once the world has changed: the same as if it had not, as long as what is owed is counted before the first step.
check("move.owed", () => {
  let runs = 0, inPlace = 0, grown = 0, worst = 0, blind = 0;
  for (const count of [2, 6, 25]) for (const [width, height] of [[640, 400], [1280, 800]]) {
    const cam = cameraOver(CROWD.slice(0, count - 1), width, height), { eye, area, aspect } = cam;
    const move = ({ x, z }) => { for (const point of [eye.target, eye.position]) point.set(point.x + x, point.y, point.z + z); };
    for (let rumbo = 0; rumbo < 360; rumbo += 15) for (const elevation of [20, 45, 80]) for (const turnFirst of [false, true]) for (const past of [0, 0.01, 5, 20]) {
      const what = `${count} islas, ${width}x${height}, rumbo ${rumbo}, altura ${elevation}${turnFirst ? ", girando antes" : ""}, ${past} afuera`;
      const angle = rumbo * Math.PI / 180, end = {}, usual = [];
      for (const mode of ["sin cambio", "a tiempo", "de un vuelo"]) {
        eye.target.set(Math.sin(angle) * 5000, 0, Math.cos(angle) * 5000);
        eye.position.setFromSphericalCoords(250, (90 - elevation) * Math.PI / 180, rumbo * 7 * Math.PI / 180).add(eye.target);
        move(scene.keepInSight(area, eye, aspect));
        if (mode !== "sin cambio") move({ x: Math.sin(angle) * past, z: Math.cos(angle) * past });
        if (!past && mode === "de un vuelo") continue;
        if (past && mode !== "sin cambio" && !cam.seen().length) { blind++; continue; } // only sky from the start: that is what the way back is for
        let owed = mode === "sin cambio" ? null : scene.owedAt(area, eye, aspect, mode === "de un vuelo"), steps = 0, zoomed = false;
        const gesture = (act, zooms) => {
          act();
          const step = scene.keepOwed(area, eye, aspect, owed), went = Math.hypot(step.by.x, step.by.z), was = owed ? Math.hypot(owed.x, owed.z) : 0;
          if (mode === "sin cambio") usual.push(went);
          // the first zoom moves it as it would at the limit, and a block more at the most; what is owed never grows
          if (mode === "a tiempo" && past && (!zoomed || !zooms)) {
            worst = Math.max(worst, went - usual[steps]);
            ok(went <= usual[steps] + 1 + 1e-6, `${what}: ${zooms ? "el primer zoom" : "un giro"} la corre ${went.toFixed(2)}, y sin deber nada ${usual[steps].toFixed(2)}`);
          }
          steps++;
          zoomed ||= zooms;
          move(step.by);
          owed = step.owed;
          if (mode === "a tiempo") ok((owed ? Math.hypot(owed.x, owed.z) : 0) <= was + 1e-6, `${what}: debe más que antes`);
        };
        if (turnFirst) for (let i = 0; i < 10; i++) gesture(() => eye.position.sub(eye.target).applyAxisAngle(new Vector3(0, 1, 0), 0.05).add(eye.target), false);
        for (let i = 0; i < 40; i++) {
          const nearer = Math.max(15, eye.position.distanceTo(eye.target) / 1.12);
          gesture(() => eye.position.sub(eye.target).setLength(nearer).add(eye.target), true);
        }
        ok(Math.abs(eye.position.distanceTo(eye.target) - 15) < 1e-6, `${what}, ${mode}: termina a ${eye.position.distanceTo(eye.target).toFixed(1)}, y no a 15`);
        if (mode === "de un vuelo") grown += cam.seen().length ? 0 : 1; // counted again at each step it has no limit, and there it is the way back that brings it
        else ok(cam.seen().length > 0, `${what}, ${mode}: termina en puro cielo`);
        end[mode] = { at: eye.target.clone(), astray: Math.hypot(...Object.values(scene.keepInSight(area, eye, aspect))) };
        if (mode === "sin cambio") ok(end[mode].astray < 1e-6, `${what}: sin ningún cambio termina a ${end[mode].astray}`);
      }
      runs++;
      if (past) continue;
      inPlace++;
      ok(end["a tiempo"].at.distanceTo(end["sin cambio"].at) < 1e-6, `${what}: termina a ${end["a tiempo"].at.distanceTo(end["sin cambio"].at).toFixed(1)} de donde sin cambio`);
    }
  }
  ok(grown > 300, `volviendo a contar en cada paso solo ${grown} terminan en cielo: no prueba nada`);
  return `${runs} zooms hasta el fondo, ${inPlace} desde el límite y todos iguales a sin cambio; debiendo 0,01, 5 y 20 siempre termina viendo alguna, y el primero la corre ${worst.toFixed(2)} de más (${blind} ya eran puro cielo; volviendo a contar en cada paso, ${grown} terminarían en cielo)`;
});

// AC12: the preference, with a storage that has whatever, breaks, or is not there. Each one is another opening of the app.
await (async () => {
  const opens = async (storage) => {
    globalThis.window = { get localStorage() { if (!storage) throw new Error("sin permiso"); return storage; } };
    return loadScene({ "../motion-prefs.ts": "dragKnown, getDrag, getMotion, getWheel, onDrag, parseDrag, setDrag, setMotion, setWheel" });
  };
  const box = (data) => ({ data, getItem: (key) => data[key] ?? null, setItem(key, value) { data[key] = String(value); } });
  const OLD = JSON.stringify({ world: false, agents: true, autoOrbit: true });
  const runs = [];
  for (const raw of [undefined, "", "neon", "{mal", "null", "true", "MOVE", "[object Object]", "turn ", "0", "x".repeat(100000)]) {
    const store = box({ "ao.motion": OLD, ...(raw !== undefined && { "ao.drag": raw }) });
    const prefs = await opens(store), start = [prefs.getDrag(), prefs.dragKnown(), JSON.stringify(prefs.getMotion())];
    prefs.setDrag("turn");
    const again = await opens(store);
    runs.push({ raw, start, kept: store.data["ao.motion"] === OLD, after: [again.getDrag(), again.dragKnown(), JSON.stringify(again.getMotion())] });
  }
  const swap = box({ "ao.drag": "turn", "ao.motion": "{mal" }), other = await opens(swap);
  const broken = [other.getDrag(), other.getMotion().world];
  other.setMotion({ world: false });
  const kept = swap.data["ao.drag"];
  const full = { getItem: () => null, setItem() { throw new Error("lleno"); } }, dead = [];
  for (const storage of [full, null]) {
    const prefs = await opens(storage);
    let told = 0;
    prefs.onDrag(() => told++);
    const first = [prefs.getDrag(), prefs.dragKnown()];
    prefs.setDrag("turn");
    prefs.setDrag("turn");
    dead.push([...first, prefs.getDrag(), prefs.dragKnown(), told]);
  }
  // the wheel, in a key of its own
  const wheels = [];
  for (const raw of [undefined, "", "neon", "{mal", "null", "ZOOM", "zoom ", "auto", "zoom"]) {
    const store = box({ "ao.motion": OLD, "ao.drag": "turn", ...(raw !== undefined && { "ao.wheel": raw }) });
    const prefs = await opens(store), start = prefs.getWheel(), others = [prefs.getDrag(), JSON.stringify(prefs.getMotion())];
    prefs.setWheel(start === "zoom" ? "auto" : "zoom");
    const again = await opens(store);
    wheels.push({ raw, start, others, next: prefs.getWheel(), kept: again.getWheel(), rest: [store.data["ao.drag"], store.data["ao.motion"]] });
  }
  for (const storage of [full, null]) {
    const prefs = await opens(storage), start = prefs.getWheel();
    prefs.setWheel("zoom");
    wheels.push({ raw: "sin dónde guardar", start, others: ["turn", OLD], next: prefs.getWheel(), kept: "zoom", rest: ["turn", OLD] });
  }
  delete globalThis.window;
  check("move.prefs", () => {
    for (const { raw, start, others, next, kept: again, rest } of wheels) {
      const want = raw === "zoom" ? "zoom" : "auto", other = want === "zoom" ? "auto" : "zoom";
      ok(start === want && next === other && again === other, `la rueda con «${raw}»: ${start}, ${next}, ${again}`);
      ok(String([...others, ...rest]) === String(["turn", OLD, "turn", OLD]), `la rueda con «${raw}» cambia los otros: ${[...others, ...rest]}`);
    }
    for (const { raw, start, kept: same, after } of runs) {
      ok(String(start) === `move,false,${OLD}`, `con «${String(raw).slice(0, 20)}» abre con ${start}`);
      ok(same && String(after) === `turn,true,${OLD}`, `con «${String(raw).slice(0, 20)}», al elegir y reabrir: ${after}`);
    }
    ok(String(broken) === "turn,true" && kept === "turn", `con los otros ajustes rotos: ${broken}, y al cambiarlos queda ${kept}`);
    for (const got of dead) ok(String(got) === "move,false,turn,true,1", `sin dónde guardar: ${got}`);
    return `${runs.length} valores guardados del arrastre y ${wheels.length} de la rueda, almacenamiento lleno y negado`;
  });
})();

// ADR 0063: the zone of N6, that the overview still weighs.
check("pan.zone", () => {
  const next = random(606), reach = 10;
  const segDist = (s, x, z) => {
    const dx = s.bx - s.ax, dz = s.bz - s.az, len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / len2)) : 0;
    return Math.hypot(x - (s.ax + dx * t), z - (s.az + dz * t));
  };
  let cases = 0, outside = 0;
  for (const [index, spec] of [...["a", "b", "c", "d", "equipos"].map((k) => FIXTURES[k]), ...SEEDS.map(randomSpec)].entries()) {
    const islands = buildFixture(spec), zone = scene.panZone(islands.values(), routesOf(islands));
    ok(zone.segments.length > 0 && zone.rects.length === islands.size, `caso ${index}: sin tramos de puente o sin islas`);
    for (let n = 0; n < 6; n++) {
      const x = (next() - 0.5) * 900, z = (next() - 0.5) * 900;
      const far = Math.min(...zone.rects.map((r) => Math.hypot(x - Math.min(Math.max(x, r.minX), r.maxX), z - Math.min(Math.max(z, r.minZ), r.maxZ))), ...zone.segments.map((seg) => segDist(seg, x, z)));
      ok(Math.abs(scene.panExcess(zone, { x, z }) - Math.max(0, far - reach)) < 1e-9, `caso ${index}: a ${far} da ${scene.panExcess(zone, { x, z })}`);
      cases++;
      if (far > reach) outside++;
    }
  }
  return `${cases} puntos (${outside} fuera)`;
});

// --- ADR 0066: the overview with a card or the history open, the card that would cover its island, and the notices of the islands out of sight ---

/** The sessions of the DEV fixtures `islas`, `&tarea=paralelo` and `&tarea=permisos`, as `taskWorld` lists them. */
const FX = [["software-architect", null], ["software-engineer", null], ["software-test-engineer", "software-engineer"]];
const role = (at, name, over, startedAt) => ({ ...model(`${at}role:${name}`, over ? `${at}role:${over}` : `${at}main`, name === "Explore" ? "general" : "software", startedAt), roleKey: name });
const joined = [{ ...model("@fx-islas/main", "main", "relevo", 30), roleKey: "session" }, ...FX.map(([name, over], i) => role("@fx-islas/", name, over, 31 + i))];
const SESSIONS = {
  islas: FX.map(([name, over], i) => role("", name, over, i + 1)),
  paralelo: [...joined, role("", "software-architect", null, 3), role("", "Explore", null, 2)],
  permisos: [...joined, role("", "software-engineer", null, 3)],
};
const mainModel = { ...model("main", null, null), roleKey: "" };
const recipeFor = ({ agentId, roleKey }) => byId.get(agentId === "main" ? "observatorio" : scene.isHub(agentId) ? "plaza" : scene.recipeId(roleKey, false));
const openWorld = (list) => scene.layoutSession({ sessionId: "x", main: mainModel, islands: list, activeAgentId: null }, recipeFor, 0).islands;

/** Where the page puts its panels, from styles.css and hud-chat.css; the heights that depend on what they say are the usual ones. */
function hud(width, height, { card = false, history = false, dialog = false, left = 0, right = 0, trail = false } = {}) {
  const inset = width <= 660 ? 8 : 16, at = (x, y, w, h) => ({ left: x, top: y, right: x + w, bottom: y + h });
  const cornerWide = width <= 660 ? width * 0.44 : width <= 1100 ? Math.min(198, width * 0.25) : 244, corner = 150 + (trail ? 40 : 0);
  const out = [at(inset, height - inset - corner, cornerWide, corner), at(width - inset - 151, height - inset - 34, 151, 34), at(width - inset - 82, height - inset - 34 - 8 - 62, 82, 62)];
  const wide = Math.min(360, width - 32), tallest = height - 200 - (trail ? 40 : 0);
  if (card) out.push(at(16, 16, wide, tallest));
  if (history) { const tall = Math.min(420, height * 0.58); out.push(at(width - inset - 360, height - 45 - inset - tall, 360, tall)); }
  if (dialog) {
    const w = width <= 660 ? Math.min(420, width - 2 * inset) : Math.min(520, width * (width <= 1100 ? 0.44 : 0.52)), h = height <= 650 ? height * 0.32 : Math.min(390, height * 0.5);
    out.push(at((width - w) / 2, height - (width <= 660 ? 118 : 0) - inset - h, w, h));
  }
  for (const [side, n] of [["left", left], ["right", right]]) {
    if (!n || (card && history && (width < 892 || (width <= 1100 && side === "right")))) continue;
    const w = width <= 660 || (card && history && width <= 1100) ? 132 : 208, tall = n * 48 + (n - 1) * 12;
    const x = side === "left" ? 16 + (card ? wide + 8 : 0) : width - 16 - w - (history ? 368 : 0);
    const y = height <= 743 ? Math.max(16, 16 + height - 279 - (trail ? 40 : 0) - tall) : (height - tall) / 2;
    for (let i = 0; i < n; i++) out.push(at(x, y + i * 60, w, 48));
  }
  return out;
}
const inFrame = (boxes, width, height) => boxes.map((b) => ({ left: b.left / width * 2 - 1, right: b.right / width * 2 - 1, top: 1 - b.top / height * 2, bottom: 1 - b.bottom / height * 2 }));
const eyeOf = ({ target, offset }) => ({ target, position: target.clone().add(offset) });
const overviewOf = (list, islands, [width, height], who, boxes) => scene.chooseOverview({ islands, routes: routesOf(islands),
  legacy: scene.legacyFitPoints(islands.get("main"), list, recipeFor, { activeId: who, focusId: who }), activeId: who, focusId: who, view: scene.OVERVIEW_DIRECTION,
  aspect: width / height, tall: height >= 680, speaker: islands.get(who)?.center, panels: inFrame(boxes, width, height) });

// With nothing open the overview is the one of 47b35de: where it looked and from how far, worked out with the code of that commit.
const OVERVIEW_WAS = [
  [-48.928, -20.668, 41.361, 446.467], [-35.684, -22.16, 40.966, 427.988], [-55.236, -20.668, 46.282, 452.221], [-54.608, -22.16, 55.727, 427.988],
  [-61.544, -20.668, 51.202, 496.949], [-60.916, -22.16, 60.647, 476.798], [-74.16, -28.668, 61.042, 498.496], [-79.84, -30.16, 75.408, 478.328],
  [-36.73, -37.127, -47.09, 525.78], [-25.909, -37.127, -55.531, 532.608], [-95.148, -3.299, -19.819, 568.676], [-13.188, -17.754, -7.643, 483.408],
  [-36.73, -5.127, -47.09, 581.236], [-32.217, -13.127, -50.611, 582.157], [-29.78, -1.906, 13.851, 518.428], [-29.56, -36.717, -55.926, 589.561],
  [-85.022, -6.853, -36.246, 595.114], [-97.34, -6.304, -26.307, 576.904], [-85.022, -6.853, -36.246, 595.114], [-116.265, -6.304, -11.546, 576.904],
  [-85.022, -22.853, -36.246, 659.271], [-147.805, -38.304, 13.055, 641.547], [-85.022, -38.853, -36.246, 662.529], [-97.34, -38.304, -26.307, 641.547],
];
check("overview.same", () => {
  let k = 0;
  for (const [name, list] of Object.entries(SESSIONS)) {
    const islands = openWorld(list);
    for (const size of [[1670, 940], [1280, 800], [900, 600], [640, 400]]) for (const who of [null, list.at(-1).agentId]) {
      const { pose } = overviewOf(list, islands, size, who, hud(...size, { left: 1, right: 1, trail: name !== "islas" })), was = OVERVIEW_WAS[k++];
      const got = [...pose.target.toArray(), pose.offset.length()];
      ok(got.every((v, i) => Math.abs(v - was[i]) < 1e-3), `${name} a ${size.join("x")}, habla ${who}: ${got.map((v) => v.toFixed(3))} (47b35de ${was})`);
    }
  }
  ok(k === OVERVIEW_WAS.length, `${k} vistas de ${OVERVIEW_WAS.length}`);
  return `${k} vistas iguales a las de 47b35de`;
});

// ADR 0058: whoever turns the overview turns it around what is in the middle, though its target is only a little over or under the ground.
check("move.turn", () => {
  let worst = 0, turns = 0, close = 0, kept = 0;
  const slip = (eye, to, degrees) => { // how far (px of 1000 of height) what was in the middle goes when it turns around `to`
    const middle = scene.groundPoint(eye), offset = eye.position.clone().sub(to).applyAxisAngle(new Vector3(0, 1, 0), degrees * Math.PI / 180), lens = new PerspectiveCamera(scene.FIELD_OF_VIEW, 1, 0.5, 5000);
    lens.position.copy(to).add(offset);
    lens.lookAt(to);
    lens.updateMatrixWorld();
    const { x, y } = new Vector3(middle.x, 0, middle.z).project(lens);
    return Math.hypot(x, y) * 500;
  };
  for (const [name, list] of Object.entries(SESSIONS)) for (const size of [[1670, 940], [1280, 800], [900, 600], [640, 400]]) for (const who of [null, list.at(-1).agentId]) {
    const eye = eyeOf(overviewOf(list, openWorld(list), size, who, hud(...size, { left: 1, right: 1, trail: name !== "islas" })).pose), to = scene.handTarget(eye, false);
    const at = to ? new Vector3(to.x, 0, to.z) : eye.target;
    if (Math.abs(eye.target.y) > 1 && Math.abs(eye.target.y) <= 10) close++;
    for (const degrees of [10, 90, 180]) {
      const px = slip(eye, at, degrees);
      ok(px < 0.01, `${name} a ${size.join("x")}, la mira a ${eye.target.y.toFixed(2)} del suelo: al girar ${degrees} grados lo del medio se corre ${px.toFixed(1)} px`);
      worst = Math.max(worst, px);
      turns++;
    }
  }
  ok(close > 3, `solo ${close} vistas con la mira a menos de 10 bloques del suelo: no prueba nada`);
  // after a flight to an island it turns around the island, and not around the ground that is behind it
  for (const island of openWorld(SESSIONS.paralelo).values()) {
    const eye = eyeOf(scene.fitPerspective(scene.islandBounds(island), scene.OVERVIEW_DIRECTION, WIDTH / HEIGHT, true, undefined, true));
    if (Math.abs(eye.target.y) > 10) continue;
    ok(scene.handTarget(eye, true) === null, `${island.model.agentId}: después del vuelo no gira alrededor de la isla`);
    kept++;
  }
  ok(kept > 0, "ningún vuelo termina cerca del suelo: no prueba nada");
  return `${turns} giros, ${close} vistas con la mira cerca del suelo; lo del medio se corre ${worst.toExponential(0)} px; ${kept} vuelos siguen girando sobre su isla`;
});

const outlines = new Map(batch.recipes.map((recipe) => [recipe.id, scene.outlineOf(recipe.blocks)]));
const subjectsOf = (islands) => [...islands].map(([id, { center, recipe }]) => ({ id, center, outline: outlines.get(recipe.id) }));
/** A sign as the page measures it: 12 px letters, 14 in Main, in one or two lines, and its data under the name when it is whole. */
function signOf({ agentId, parentId }, width, asks) {
  const main = !parentId, text = main ? 200 : 60 + agentId.split(/[:/]/).at(-1).length * 7.2, most = Math.min(main ? 336 : 240, width * (main ? 0.43 : 0.33));
  const wide = Math.min(text, most), lines = Math.ceil(text / most);
  return { id: agentId, group: main || asks ? scene.SIGN_KEEP : scene.SIGN_WORK, asks, x: 0, sizes: { short: { width: wide, height: 12 + 16 * lines }, full: { width: Math.min(most, Math.max(wide, 170)), height: 44 + 16 * lines } } };
}

/** The view of an eye as the scene gives it to the notices: the matrix, the outlines, and which islands have no block in sight. */
function awayOf(islands, eye, [width, height], panels, before) {
  const lens = new PerspectiveCamera(scene.FIELD_OF_VIEW, width / height, 0.5, 5000);
  lens.position.copy(eye.position);
  lens.lookAt(eye.target);
  lens.updateMatrixWorld();
  const matrix = lens.projectionMatrix.clone().multiply(lens.matrixWorldInverse).elements, screen = { width, height, panels };
  const list = subjectsOf(islands).map(({ id, center, outline }) => ({ id, center, state: "work", depth: lens.position.distanceTo(center),
    hull: scene.convexHull(scene.projectPoints(outline.points, center, matrix, width, height)), parts: () => outline.parts.map((part) => scene.convexHull(scene.projectPoints(part, center, matrix, width, height))) }));
  return { list, matrix, screen, groups: scene.offscreenGroups(list, matrix, screen, before) };
}
const noticeSize = (ids) => { const { text } = scene.noticeText({ side: "left", ids, names: ids, state: "work" }); return { full: { width: Math.min(180, 50 + text.length * 7.2), height: 28 }, short: { width: 44, height: 28 } }; };
const hits = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
/** From any side, height and distance, over any island, and the overview: where a hand can leave the camera. */
function* eyesOver(spec, size, next, count) {
  const cam = cameraOver(spec, ...size), all = [...cam.islands.values()];
  yield { islands: cam.islands, area: cam.area, eye: cam.eye };
  for (let i = 0; i < count; i++) {
    const at = all[Math.floor(next() * all.length)].center;
    cam.eye.target.set(at.x + (next() - 0.5) * 120, 0, at.z + (next() - 0.5) * 120);
    cam.place(next() * 360, 10 + next() * 70, 15 + next() ** 2 * 900);
    yield { islands: cam.islands, area: cam.area, eye: cam.eye };
  }
}

// AC9: an island with nothing in sight always has its notice, whatever the camera and the panels, also behind it.
check("away.all", () => {
  const next = random(909);
  let views = 0, gone = 0, behind = 0, extra = 0, under = 0;
  for (const spec of [FIXTURES.a, FIXTURES.d, CROWD]) for (const size of [[1670, 940], [900, 600], [640, 400]]) for (const open of [{}, { card: true }, { card: true, history: true, dialog: true, left: 2, right: 2 }]) {
    const panels = hud(...size, open);
    let before = [];
    for (const { islands, eye } of eyesOver(spec, size, next, 60)) {
      const { groups, list, matrix } = awayOf(islands, eye, size, panels, next() < 0.5 ? before : []), told = groups.flatMap(({ ids }) => ids), seen = shares(islands, eye, size, panels);
      ok(new Set(told).size === told.length && new Set(groups.map(({ side }) => side)).size === groups.length, `repetidas: ${told}`);
      for (const [id, share] of seen) {
        if (share > 0) { if (told.includes(id) && share > 0.2) extra++; continue; }
        gone++;
        const { center } = islands.get(id), w = matrix[3] * center.x + matrix[7] * center.y + matrix[11] * center.z + matrix[15];
        if (w < 0) behind++;
        else if (list.find((i) => i.id === id).hull.some(({ x, y }) => x > 0 && y > 0 && x < size[0] && y < size[1])) under++;
        ok(told.includes(id), `${size.join("x")}, ${JSON.stringify(open)}: ${id} no se ve y no tiene aviso (contorno a la vista ${scene.openShare(list.find((i) => i.id === id).hull, { width: size[0], height: size[1], panels }).toFixed(3)})`);
      }
      before = groups;
      views++;
    }
  }
  ok(behind > 100 && under > 100, `${behind} detrás y ${under} tapadas: no prueba nada`);
  return `${views} vistas con 4, 12 y 25 islas; ${gone} islas sin nada a la vista, ${behind} detrás de la cámara y ${under} tapadas por paneles, todas con aviso; ${extra} con aviso y más de un quinto a la vista`;
});

// AC9: the notices are never over a panel, an arrow or each other, and with 25 islands at 640x400 none is left without its place.
check("away.place", () => {
  const next = random(910), least = {};
  let views = 0, shorts = 0;
  for (const spec of [FIXTURES.a, CROWD]) for (const size of [[1670, 940], [1280, 800], [900, 600], [640, 400]]) for (let k = 0; k < 16; k++) {
    const open = { card: !!(k & 1), history: !!(k & 2), dialog: !!(k & 4), left: k & 8 ? 3 : 1, right: k & 8 ? 3 : 1, trail: true }, panels = hud(...size, open);
    let before = [];
    for (const { islands, eye } of eyesOver(spec, size, next, 6)) {
      const { groups, screen } = awayOf(islands, eye, size, panels), where = `${size.join("x")}, ${JSON.stringify(open)}`;
      const notices = ["left", "right", "top", "bottom"].map((side) => groups.find((g) => g.side === side)).filter(Boolean).map(({ side, ids }) => ({ side, sizes: noticeSize(ids) }));
      const places = scene.placeNotices(notices, screen, [], before, ["moving", "still", "settle"][Math.floor(next() * 3)]);
      views++;
      const missing = notices.filter(({ side }) => !places.some((p) => p.side === side)).map(({ side }) => side);
      if (missing.length) least[where] = missing.join();
      for (const [i, { box, level, side }] of places.entries()) {
        if (level === "short") shorts++;
        ok(box.left >= 0 && box.top >= 0 && box.right <= size[0] && box.bottom <= size[1], `${where}: el aviso de ${side} sale de la ventana`);
        ok(!panels.some((panel) => hits(box, panel)), `${where}: el aviso de ${side} pisa un panel`);
        ok(!places.slice(i + 1).some((other) => hits(box, other.box)), `${where}: el aviso de ${side} pisa otro`);
      }
      before = places;
    }
  }
  ok(!Object.keys(least).length, `sin lugar: ${JSON.stringify(least)}`);
  return `${views} vistas en cuatro ventanas, con todas las combinaciones de paneles; ${shorts} avisos cortos`;
});

/** What the scene asks to place the signs of a session, with nothing before. */
function signsInput(list, away, id, size, boxes, asking = [], previous = { signs: new Map(), hidden: new Set() }, mode = "settle") {
  const turn = (sign) => (sign.asks ? 0 : sign.id === "main" ? 1 : sign.id === id ? 2 : 3), at = new Map(away.list.map((s) => [s.id, s]));
  const all = [mainModel, ...list].map((agent) => signOf(agent, size[0], asking.includes(agent.agentId))).map((sign) => {
    const xs = at.get(sign.id).hull.map(({ x }) => x);
    return { ...sign, group: turn(sign) < 3 ? scene.SIGN_KEEP : sign.group, x: xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0 };
  }).sort((a, b) => turn(a) - turn(b));
  return { width: size[0], height: size[1], panels: boxes, islands: away.list, signs: all, previous, mode };
}
const signsOf = (list, islands, away, ...rest) => scene.placeSigns(signsInput(list, away, ...rest));
const noticesOf = (away, signs, before = [], mode = "settle") => scene.placeNotices(["left", "right", "top", "bottom"].flatMap((side) => away.groups.filter((g) => g.side === side))
  .map(({ side, ids }) => ({ side, sizes: noticeSize(ids) })), away.screen, [...signs.signs.values()].map(({ box }) => box), before, mode);

/** The signs that index.ts gives to `uncover`: the ones that choose before the island of the card, and its own, with only their names. */
function cardSigns(list, id, width, asking) {
  const all = [mainModel, ...list].map((agent) => signOf(agent, width, asking.includes(agent.agentId))).map((sign) => ({ ...sign, sizes: { short: sign.sizes.short, full: sign.sizes.short } }));
  return [...all.filter((sign) => sign.asks && sign.id !== id), ...all.filter((sign) => !sign.asks && sign.id === "main" && id !== "main"), { ...all.find((sign) => sign.id === id), group: scene.SIGN_KEEP }];
}
/** With no limit of work: the nearest pan of the camera (px) from where the island is in sight and its sign has a place, or null. */
function signSpot(cam, pose, [width, height], panels, area, signed, inSight) {
  const eye = eyeOf(pose), pans = [];
  for (let x = -0.7 * width; x <= 0.7 * width; x += 40) for (let y = -0.7 * height; y <= 0.7 * height; y += 40) pans.push([x, y]);
  for (const [x, y] of pans.sort((a, b) => Math.hypot(...a) - Math.hypot(...b))) {
    const by = scene.dragShift({ x, y }, eye, height), slip = scene.keepInSight(area, eye, width / height, by);
    if (Math.hypot(slip.x - by.x, slip.z - by.z) > 0.01) continue;
    const view = eyeOf({ target: pose.target.clone().add(new Vector3(by.x, 0, by.z)), offset: pose.offset });
    if (inSight(view) && signed(view)) return [x, y];
  }
  return null;
}

/** What the search did is under its limits; a try of the signs may be under way when it gets there. */
function spent({ looks, signs }, where) {
  ok(looks <= scene.LOOKS_MAX && signs <= scene.SIGNS_MAX + 400, `${where}: la búsqueda hizo ${looks} contornos y ${signs} de carteles (tope ${scene.LOOKS_MAX} y ${scene.SIGNS_MAX})`);
}

// AC30: the island whose card opens is in sight and with its sign, and the camera moves only when the card would hide it.
check("card.uncover", () => {
  const still = [], shifted = [], over = [], times = [];
  let looks = 0, tries = 0;
  for (const [name, list] of Object.entries(SESSIONS)) for (const size of [[1670, 940], [1280, 800], [900, 600], [640, 400]]) for (const arrows of [{}, { left: 1, right: 1 }]) {
    const islands = openWorld(list), subjects = subjectsOf(islands), [width, height] = size, trail = name !== "islas", dialog = name === "permisos";
    const { pose } = overviewOf(list, islands, size, null, hud(...size, { ...arrows, trail }));
    const panels = hud(...size, { ...arrows, trail, dialog, card: true });
    const asking = dialog ? ["main", "@fx-islas/main", "role:software-engineer"] : [];
    const signs = [mainModel, ...list].map((agent) => signOf(agent, width, asking.includes(agent.agentId)));
    for (const { agentId: id } of [mainModel, ...list]) {
      const before = [...signs.filter((sign) => sign.asks || sign.id === "main").filter((sign) => sign.id !== id), { ...signs.find((sign) => sign.id === id), group: scene.SIGN_KEEP }];
      const work = { looks: 0, signs: 0, tries: 0 }, started = performance.now();
      const to = scene.uncover({ pose, islands: subjects, id, screen: { width, height, panels }, area: scene.panArea(islands.values()), signs: before, others: [], byHand: false }, work) ?? pose;
      times.push(performance.now() - started);
      spent(work, `${id} en ${name} a ${size.join("x")}`);
      looks = Math.max(looks, work.looks);
      tries = Math.max(tries, work.signs);
      const where = `${id} en ${name} a ${size.join("x")}${arrows.left ? " con flechas" : ""}`, eye = { target: to.target, position: to.target.clone().add(to.offset) };
      const seen = shares(islands, eye, size, panels).get(id);
      ok(seen >= 0.25, `${where}: con la ficha se ve ${(100 * seen).toFixed(0)} %`);
      const away = awayOf(islands, eye, size, panels), placed = signsOf(list, islands, away, id, size, panels, asking), notices = noticesOf(away, placed);
      ok(notices.length === away.groups.length, `${where}: un aviso queda sin lugar`);
      for (const { box, side } of notices) for (const [sign, { box: other }] of placed.signs) if (hits(box, other)) over.push(`${side} sobre ${sign}, ${where}`);
      ok(placed.signs.has(id), `${where}: con la ficha queda sin cartel`);
      if (to === pose) { still.push(id); continue; }
      const step = to.target.distanceTo(pose.target), zoom = to.offset.length() / pose.offset.length();
      shifted.push([Math.round(step), where]);
      ok(zoom < (width < 900 ? 1.21 : 1.001), `${where}: se aleja ×${zoom.toFixed(2)}`); // only where the panels leave less than an island
      // the next gesture of the hand starts from there: its limit does not jump
      const { x, z } = scene.keepInSight(scene.panArea(islands.values()), eye, width / height);
      ok(Math.hypot(x, z) < 0.02, `${where}: el gesto siguiente salta ${Math.hypot(x, z).toFixed(1)} bloques`);
    }
  }
  ok(!over.length, `avisos sobre carteles: ${over.join("; ")}`);
  ok(still.length > 20 && shifted.length > 20, `quieta ${still.length} veces y corrida ${shifted.length}`);
  shifted.sort((a, b) => a[0] - b[0]);
  return `${still.length + shifted.length} fichas; la cámara no se mueve en ${still.length}; en las otras, ${shifted[shifted.length >> 1][0]} bloques en la del medio y ${shifted.at(-1)} en la peor; como mucho ${looks} contornos y ${tries} de carteles, ${Math.max(...times).toFixed(0)} ms`;
});

// From where the person put the camera, a card moves it only if the panels cover the island or take its sign, over the plan and no more
// than it takes. What each view shows is told by the blocks, one by one, and not by the outlines that the search looks at. The signs
// are placed as the scene does it: the ones on screen before the click keep their place with less than what a new one asks for.
check("card.near", () => {
  const next = random(913), times = [], lost = [], count = { quietas: 0, "de ellas a 100 bloques o menos": 0, "con un cartel que solo se queda porque ya estaba": 0, corridas: 0, "se ven tantos bloques como antes, y más del contorno": 0, "con la mitad alcanzaba": 0, "sin lugar para el cartel en ninguna parte": 0 };
  let looks = 0, tries = 0;
  const asking = ["a3", "a7", "a12", "a16"], big = [[1670, 940], [640, 400]];
  for (const [name, spec, sizes, asks] of [["4 islas", FIXTURES.a, [[1670, 940], [1280, 800], [900, 600], [640, 400]], []], ["25 islas", CROWD, big, []], ["25 islas, 4 que piden algo", CROWD, big, asking], ["12 islas, 5 que piden algo", FIXTURES.d, big, FIXTURES.d.slice(1, 6).map(([id]) => id)]]) for (const size of sizes) {
    const cam = cameraOver(spec, ...size), { islands, area, eye } = cam, subjects = subjectsOf(islands), [width, height] = size;
    const list = spec.map(([id, parent, team], i) => model(id, parent, team, i + 1)), others = hud(...size, { left: 1, right: 1, trail: true }), panels = hud(...size, { left: 1, right: 1, trail: true, card: true });
    for (const id of ["main", spec[0][0], spec.at(-1)[0]]) for (const distance of [15, 30, 60, 100, 170, 300]) for (const [azimuth, elevation] of [[38, 35], [200, 15], [290, 65]]) for (const aside of [0, 0.3]) {
      const own = new Map([[id, islands.get(id)]]), { center } = islands.get(id), way = next() * 2 * Math.PI, share = (view, boxes) => shares(own, view, size, boxes).get(id);
      eye.target.set(center.x + Math.sin(way) * aside * distance, 0, center.z + Math.cos(way) * aside * distance);
      cam.place(azimuth, elevation, distance);
      const pose = { target: eye.target.clone(), offset: eye.position.clone().sub(eye.target) }, bare = share(eye, []), seen = share(eye, panels);
      if (bare < 0.02) continue; // hardly in the frame: there is nothing to click on
      const where = `${name} a ${size.join("x")}, ${id} desde ${distance}, azimut ${azimuth}, altura ${elevation}, corrida ${aside}`;
      const signs = cardSigns(list, id, width, asks), work = { looks: 0, signs: 0, tries: 0 };
      const placed = (view, boxes, who = id, before) => signsOf(list, islands, awayOf(islands, view, size, boxes), who, size, boxes, asks, before), signed = (view, boxes) => placed(view, boxes).signs.has(id);
      const before = placed(eye, others, null), had = before.signs.has(id) || signed(eye, others), stays = placed(eye, panels, id, before).signs.has(id);
      const input = { pose, islands: subjects, id, screen: { width, height, panels }, area, signs, previous: before, others, byHand: true };
      const started = performance.now(), to = scene.uncover(input, work);
      times.push(performance.now() - started);
      spent(work, where);
      looks = Math.max(looks, work.looks);
      tries = Math.max(tries, work.signs);
      // the panels hide little of what the frame has of it, and its sign is there or was not there without the card either
      if (seen >= 0.85 * bare && (stays || !had)) {
        ok(!to, `${where}: se ve ${(100 * seen).toFixed(0)} de ${(100 * bare).toFixed(0)} %${stays ? " y su cartel" : ""} y la cámara se mueve ${to?.target.distanceTo(pose.target).toFixed(0)} bloques, ×${(to?.offset.length() / pose.offset.length()).toFixed(2)}`);
        count.quietas++;
        if (distance <= 100) count["de ellas a 100 bloques o menos"]++;
        if (stays && !signed(eye, panels)) count["con un cartel que solo se queda porque ya estaba"]++;
      }
      ok(to || bare < 0.97 || seen > 0.35, `${where}: se ve ${(100 * seen).toFixed(0)} de ${(100 * bare).toFixed(0)} % y la cámara no se mueve`);
      const end = to ? eyeOf(to) : eye;
      // the sign that was there is there after the click too, unless there is no place for it from anywhere near
      if (had && !(to ? signed(end, panels) || placed(end, panels, id, before).signs.has(id) : stays)) {
        const better = signSpot(cam, pose, size, panels, area, (view) => signed(view, panels), (view) => share(view, panels) >= Math.max(0.25, 0.6 * bare));
        if (better) lost.push(`${where}: había lugar a ${better.map((v) => v.toFixed(0))} px (${JSON.stringify(work)})`);
        else count["sin lugar para el cartel en ninguna parte"]++;
      }
      if (!to) continue;
      count.corridas++;
      const after = share(end, panels), { x, z } = scene.keepInSight(area, end, width / height);
      if (after <= seen * 1.05 && stays) count["se ven tantos bloques como antes, y más del contorno"]++;
      // with its sign staying where it is, the only reason to move is to see more of the island: a bigger part of it, and not the same from nearer
      const part = (view) => scene.openShare(awayOf(own, view, size, panels).list[0].hull, { width, height, panels });
      ok(!stays || part(end) > part(eye), `${where}: su cartel se queda y la cámara se mueve para ver menos de la isla: del ${(100 * part(eye)).toFixed(0)} al ${(100 * part(end)).toFixed(0)} % de su contorno`);
      ok(after > seen * 1.05 || (signed(end, panels) && !signed(eye, panels)), `${where}: se movió para nada: de ${(100 * seen).toFixed(0)} a ${(100 * after).toFixed(0)} %`);
      ok(to.offset.length() < pose.offset.length() * 1.001, `${where}: se aleja ×${(to.offset.length() / pose.offset.length()).toFixed(2)}`);
      ok(Math.hypot(x, z) < 0.02, `${where}: el gesto siguiente salta ${Math.hypot(x, z).toFixed(1)} bloques`);
      const half = eyeOf({ target: to.target.clone().lerp(pose.target, 0.5), offset: to.offset });
      if (share(half, panels) > after - 0.02 && (signed(half, panels) || !signed(end, panels))) count["con la mitad alcanzaba"]++;
    }
  }
  times.sort((a, b) => a - b);
  ok(!lost.length, `${lost.length} se quedan sin su cartel: ${lost.slice(0, 6).join("; ")}`);
  ok(count["de ellas a 100 bloques o menos"] > 60 && count.corridas > 60 && count["con un cartel que solo se queda porque ya estaba"] > 0, `${JSON.stringify(count)}: no prueba nada`);
  ok(count["con la mitad alcanzaba"] < count.corridas * 0.12, `se mueve de más: ${JSON.stringify(count)}`); // the outline and the blocks do not agree to the pixel
  return `${JSON.stringify(count)}; como mucho ${looks} contornos y ${tries} de carteles, ${times[times.length >> 1].toFixed(1)} ms la del medio y ${times.at(-1).toFixed(0)} la peor`;
});

// However many islands there are and though there is no place that serves, the search ends: it is all done in one frame.
check("card.cap", () => {
  const { islands, area, eye } = cameraOver(CROWD), subjects = subjectsOf(islands), pose = { target: eye.target, offset: eye.position.clone().sub(eye.target) }, notes = [];
  const signs = [...islands.keys()].filter((id) => !id.startsWith("hub:")).map((id) => signOf(model(id, id === "main" ? null : "main"), WIDTH, false));
  const all = [{ left: 0, top: 0, right: WIDTH, bottom: HEIGHT }], slits = (width, height, gap, panel) => Array.from({ length: Math.ceil(width / (gap + panel)) }, (_, i) => ({ left: i * (gap + panel), top: 0, right: i * (gap + panel) + panel, bottom: height }));
  for (const [what, panels] of [["todo tapado", all], ["rendijas de 4 px", slits(WIDTH, HEIGHT, 4, 24)], ["nada tapado y sin lugar para carteles", []]]) for (const byHand of [true, false]) {
    const work = { looks: 0, signs: 0, tries: 0 }, started = performance.now(), crowd = panels.length ? signs : signs.map((sign) => ({ ...sign, sizes: { short: { width: WIDTH, height: 400 }, full: { width: WIDTH, height: 400 } } }));
    scene.uncover({ pose, islands: subjects, id: "a5", screen: { width: WIDTH, height: HEIGHT, panels }, area, signs: crowd.slice(-3), others: [], byHand }, work);
    spent(work, `${what}, ${byHand ? "a mano" : "vista general"}`);
    notes.push(`${work.looks}/${work.signs} en ${(performance.now() - started).toFixed(0)} ms`);
  }
  const work = { looks: 0, signs: 0, tries: 0 }, started = performance.now();
  scene.poseOver({ pose, islands: subjects, show: [...islands.keys()], screen: { width: WIDTH, height: HEIGHT, panels: all }, area }, work);
  spent(work, "aviso de 30 islas");
  ok(notes.some((note) => note.startsWith(`${scene.LOOKS_MAX}/`)), `ninguna llega al tope (${notes}): no prueba nada`);
  return `contornos y carteles: ${notes.join(", ")}; aviso de ${islands.size} islas, ${work.looks} en ${(performance.now() - started).toFixed(0)} ms`;
});

// However many signs choose first, the limit is the same and some tries are left for the search: 31 islands, and up to 12 that ask for
// something. The time is the best of three, since this computer does other things too: no frame may take 50 ms.
check("card.crowd", () => {
  const MANY = [...CROWD, ["a24", "main", "software"]], list = MANY.map(([id, parent, team], i) => model(id, parent, team, i + 1)), notes = [];
  for (const size of [[1670, 940], [2560, 1440]]) {
    const [width, height] = size, cam = cameraOver(MANY, ...size), { islands, area, eye } = cam, subjects = subjectsOf(islands), far = { target: eye.target.clone(), offset: eye.position.clone().sub(eye.target) };
    ok(islands.size === 31, `${islands.size} islas`);
    let worst = 0, most = 0, fewest = Infinity, searched = 0, slowest = "";
    // the card, and panels that leave to see enough of the islands and no place for any sign: every try takes all it can
    const bars = Array.from({ length: Math.ceil(width / 28) }, (_, i) => ({ left: i * 28, top: 0, right: i * 28 + 8, bottom: height }));
    for (const n of [0, 4, 12]) for (const [what, panels] of [["la ficha", hud(...size, { card: true, left: 2, right: 2, dialog: true })], ["rendijas de 20 px", bars]]) for (const id of ["main", "a0", "a24"]) for (const distance of [0, 100, 300]) {
      const { center } = islands.get(id), asks = MANY.map(([other]) => other).filter((other) => other !== id).slice(0, n);
      if (distance) { eye.target.set(center.x, 0, center.z); cam.place(38, 35, distance); }
      const pose = distance ? { target: eye.target.clone(), offset: eye.position.clone().sub(eye.target) } : far, signs = cardSigns(list, id, width, asks), others = hud(...size, { left: 2, right: 2, dialog: true });
      const where = `${size.join("x")}, ${n} que piden, ${what}, ${id} desde ${distance || "la vista general"}`;
      let ms = Infinity, work;
      for (let i = 0; i < 3; i++) {
        work = { looks: 0, signs: 0, tries: 0 };
        const started = performance.now();
        scene.uncover({ pose, islands: subjects, id, screen: { width, height, panels }, area, signs, others, byHand: distance > 0 }, work);
        ms = Math.min(ms, performance.now() - started);
      }
      spent(work, where);
      if (what !== "la ficha" && work.tries) { fewest = Math.min(fewest, work.tries); searched++; }
      most = Math.max(most, work.signs);
      if (ms > worst) [worst, slowest] = [ms, `${where}: ${JSON.stringify(work)}`];
    }
    ok(worst < 50, `${worst.toFixed(0)} ms con ${slowest}`);
    ok(searched > 5 && fewest >= 2, `${size.join("x")}: en ${searched} búsquedas quedó lugar para ${fewest} intentos`);
    notes.push(`${size.join("x")}: ${worst.toFixed(1)} ms la peor (${slowest}), ${most} de carteles como mucho, ${fewest} intentos como poco`);
  }
  return notes.join("; ");
});

// The notices take no sign away: once the camera stops the signs are the ones there would be without them, and no notice is over one.
check("away.signs", () => {
  let views = 0, notices = 0, signs = 0;
  const rosters = Array.from({ length: 16 }, (_, k) => {
    const next = random(700 + k), roles = ["software-architect", "software-engineer", "software-debugger", "Explore", "general-purpose", "product-spec", "content-writer", "software-docs-writer", "product-discovery", "content-editor", "software-security-reviewer", "game-programmer"];
    return [`azar ${k}`, roles.sort(() => next() - 0.5).slice(0, 3 + Math.floor(next() * 9)).map((key, i) => ({ ...model(`role:${key}`, "main", key === "Explore" ? "general" : key.split("-")[0], i + 1), roleKey: key }))];
  });
  for (const [name, list] of [...Object.entries(SESSIONS), ...rosters]) for (const size of [[1670, 940], [1280, 800], [900, 600], [640, 400]]) for (const arrows of [{}, { left: 2, right: 2 }]) {
    const islands = openWorld(list), panels = hud(...size, { ...arrows, trail: name !== "islas", dialog: name === "permisos" }), asking = name === "permisos" ? ["main", "@fx-islas/main", "role:software-engineer"] : [];
    const { pose } = overviewOf(list, islands, size, null, hud(...size, { ...arrows, trail: name !== "islas" })), away = awayOf(islands, eyeOf(pose), size, panels);
    const placed = signsOf(list, islands, away, null, size, panels, asking), places = noticesOf(away, placed), where = `${name} a ${size.join("x")}${arrows.left ? " con flechas" : ""}`;
    views++; notices += places.length; signs += placed.signs.size;
    ok(places.length === away.groups.length, `${where}: un aviso queda sin lugar`);
    for (const { box, side } of places) for (const [id, { box: sign }] of placed.signs) ok(!hits(box, sign), `${where}: el aviso de ${side} tapa el cartel de ${id}`);
  }
  // near and far, with 25 islands: the most signs and notices at once
  const next = random(912), list = CROWD.map(([id, parent, team], i) => model(id, parent, team, i + 1));
  let crowded = 0;
  for (const size of [[1670, 940], [900, 600], [640, 400]]) for (const open of [{}, { card: true, left: 1, right: 1 }]) for (const { islands, eye } of eyesOver(CROWD, size, next, 40)) {
    const panels = hud(...size, open), away = awayOf(islands, eye, size, panels), placed = signsOf(list, islands, away, null, size, panels), places = noticesOf(away, placed);
    ok(places.length === away.groups.length, `${size.join("x")}: un aviso queda sin lugar`);
    crowded++; notices += places.length; signs += placed.signs.size;
    for (const { box, side } of places) for (const [id, { box: sign }] of placed.signs) ok(!hits(box, sign), `${size.join("x")}, ${JSON.stringify(open)}: el aviso de ${side} tapa el cartel de ${id}`);
  }
  return `${views} vistas generales y ${crowded} con 25 islas: ${notices} avisos sin pisar ninguno de ${signs} carteles`;
});

// The signs look for their place from near to far, and not over the whole screen at once: that may change nothing. Every sign, its level, its
// line and the ones without room are compared with what the code of 47b35de gives, kept as it was in voxel-labels-47b35de.ts.
const REFERENCE = "voxel-labels-47b35de.ts";
const was = await loadScene({ [`../../../scripts/${REFERENCE}`]: "areaOf, boundsOf, clipTo, placeSigns" });
check("signs.same", () => {
  const sum = createHash("sha256").update(readFileSync(join(root, "scripts", REFERENCE), "utf8").replaceAll("\r\n", "\n")).digest("hex");
  ok(sum === "a60bcfcf394d3f620d719cc74d2dce71f0b631902073ea1c06055a10e8cd0fbf", `${REFERENCE} ya no es el de 47b35de: ${sum}`);
  const count = { cuadros: 0, carteles: 0, settle: 0, moving: 0, still: 0, "con ficha": 0, "con avisos": 0, "piden tres o más": 0, "en cualquier parte (lookAround)": 0, "sobre islas (lookOver)": 0, "sin lugar": 0, "con un empate": 0 };
  const text = ({ signs, hidden }) => JSON.stringify([[...signs], [...hidden]]);
  /** What both give for the same input, that has to be the same; and what was put to the test. */
  const same = (input, where) => {
    const before = was.placeSigns(input), now = scene.placeSigns(input);
    if (text(before) !== text(now)) {
      const id = input.signs.map((sign) => sign.id).find((name) => JSON.stringify(before.signs.get(name)) !== JSON.stringify(now.signs.get(name))) ?? "los ocultos o el orden";
      ok(false, `${where}: ${id}: ${JSON.stringify(before.signs.get(id) ?? [...before.hidden])} en 47b35de y ${JSON.stringify(now.signs.get(id) ?? [...now.hidden])} ahora`);
    }
    count.cuadros++; count[input.mode]++; count.carteles += now.signs.size; count["sin lugar"] += now.hidden.size;
    if (input.signs.filter((sign) => sign.asks).length > 2) count["piden tres o más"]++;
    for (const [id, { slot, box, dx, dy }] of now.signs) {
      const old = input.previous.signs.get(id);
      if (slot >= 0 || (old?.slot === slot && old.dx === dx && old.dy === dy)) continue; // only the ones that looked all over the screen for it now
      const view = { left: 0, top: 0, right: input.width, bottom: input.height };
      const covers = (island, most) => { const seen = was.clipTo(island.hull, view), all = was.areaOf(seen); return all > 0 && was.areaOf(was.clipTo(seen, box)) / all > most; };
      count[input.islands.some((island) => covers(island, island.id === id ? 0.075 : 0.008)) ? "sobre islas (lookOver)" : "en cualquier parte (lookAround)"]++;
    }
    return now;
  };
  // the worlds of the scene, as a camera goes over them: it settles, moves, stops and the islands float, each frame from the one before
  const next = random(47), sessions = { 1: [], 8: FIXTURES.equipos.slice(0, 7), 12: FIXTURES.d, 25: CROWD };
  for (const [name, spec] of Object.entries(sessions)) for (const size of [[640, 400], [900, 600], [1280, 800], [1670, 940]]) for (const card of [false, true]) for (const some of [0, 0.4, 0.9]) {
    const list = spec.map(([id, parent, team], i) => model(id, parent, team, i + 1)), panels = hud(...size, { card, left: 1, right: 1, dialog: some > 0, history: some > 0.5 && size[0] > 900 });
    for (const { islands, eye } of eyesOver(spec, size, next, 2)) {
      const asks = [mainModel, ...list].map(({ agentId }) => agentId).filter(() => next() < some), side = (next() - 0.5) * 12;
      let previous = { signs: new Map(), hidden: new Set() }, places = [], away;
      for (const [i, mode] of ["settle", "moving", "moving", "moving", "settle", "still", "still", "settle"].entries()) {
        const step = Math.min(i, 3) * side, view = { target: eye.target.clone().setX(eye.target.x + step), position: eye.position.clone().setX(eye.position.x + step) };
        const world = new Map([...islands].map(([id, island]) => [id, { ...island, center: island.center.clone().setY(island.center.y + scene.floatLift(id, i / 4)) }]));
        away = awayOf(world, view, size, panels, away?.groups);
        scene.inTurn(mode, (taken) => {
          const input = signsInput(list, away, null, size, [...panels, ...taken], asks, previous, mode);
          previous = same(input, `${name} islas a ${size.join("x")}${card ? " con ficha" : ""}, ${asks.length} piden, ${mode} (cuadro ${i})`);
          if (card) count["con ficha"]++;
          if (taken.length) count["con avisos"]++;
        }, () => { places = noticesOf(away, previous, places, mode); return places.map(({ box }) => box); }, () => {});
      }
    }
  }
  // ties: an island just between the places that are tried all over the screen has two or four as near as each other. The ones close to it are
  // taken, by panels or by islands alike at both sides, so the sign has to go to one of those
  const square = (id, x, y, r, depth) => { const hull = [{ x: x - r, y: y - r }, { x: x + r, y: y - r }, { x: x + r, y: y + r }, { x: x - r, y: y + r }]; return { id, depth, hull, parts: () => [] }; };
  for (let k = 0; k < 400; k++) {
    const width = 900 + Math.floor(next() * 40) * 20, height = 600 + Math.floor(next() * 30) * 14, w = 40 + Math.floor(next() * 6) * 20, h = 28, asks = k % 2 === 1;
    // the places are at 6 + 20 n and 6 + 14 n: in the middle of two of them, across, down or both
    const x = 6 + w / 2 + 20 * Math.round((width / 2 - w / 2) / 20) + (k % 4 < 2 ? 10 : 0), y = 6 + h / 2 + 14 * Math.round((height / 2 - h / 2) / 14) + 7, r = 15 + Math.floor(next() * 5);
    const far = 170 + Math.floor(next() * 40), near = r + 1, ring = [{ left: x - far, right: x + far, top: y - far, bottom: y - near }, { left: x - far, right: x + far, top: y + near, bottom: y + far },
      { left: x - far, right: x - near, top: y - near, bottom: y + near }, { left: x + near, right: x + far, top: y - near, bottom: y + near }];
    // for the one that asks, islands all around, so that it has to go over one of them
    const around = asks ? [-3, -2, -1, 0, 1, 2, 3].flatMap((i) => [-3, -2, -1, 0, 1, 2, 3].map((j) => square(`${i},${j}`, x + i * 150, y + j * 150, 75, 2))) : [];
    const sign = { id: "a", group: scene.SIGN_KEEP, asks, x, sizes: { short: { width: w, height: h }, full: { width: w + 60, height: h + 16 } } };
    const input = { width, height, panels: ring, islands: [square("a", x, y, r, 1), ...around], signs: [sign], previous: { signs: new Map(), hidden: new Set() }, mode: "settle" };
    const { signs } = same(input, `empate ${k}, ${width}x${height}, ${asks ? "pide algo" : "no pide"}`), at = signs.get("a");
    if (at?.slot === -1 && (at.dx !== 0 || at.dy !== 0)) count["con un empate"]++;
  }
  const least = { cuadros: 1500, carteles: 5000, settle: 700, moving: 700, still: 400, "con ficha": 700, "con avisos": 300, "piden tres o más": 500, "en cualquier parte (lookAround)": 100, "sobre islas (lookOver)": 100, "sin lugar": 200, "con un empate": 300 };
  for (const [what, n] of Object.entries(least)) ok(count[what] >= n, `${what}: ${count[what]} y se piden ${n}: ${JSON.stringify(count)}`);
  return `0 diferencias: ${JSON.stringify(count)}`;
});

// Once it all settles, no sign leaves its place because of a notice, though the islands float: three seconds of it, step by step, as the
// scene does it (`inTurn`), and the camera arriving from the side, that is when the notices are left next to a sign.
check("away.float", () => {
  const next = random(914), seen = { vistas: 0, carteles: 0, avisos: 0, "avisos que se corrieron": 0, "saltos sin avisos de por medio": 0, "carteles que se abren": 0, "de ellos, uno taparía un aviso si no lo esquivara": 0 }, jumped = [], over = [];
  let nearest = Infinity;
  for (const [spec, size, views] of [[FIXTURES.d, [1280, 800], 14], [CROWD, [900, 600], 10], [CROWD, [640, 400], 14]]) {
    const list = spec.map(([id, parent, team], i) => model(id, parent, team, i + 1)), panels = hud(...size, { left: 1, right: 1 });
    for (const { islands, eye } of eyesOver(spec, size, next, views)) {
      const floating = (t) => new Map([...islands].map(([id, island]) => [id, { ...island, center: island.center.clone().setY(island.center.y + scene.floatLift(id, t)) }]));
      let signs = { signs: new Map(), hidden: new Set() }, places = [], away;
      const frame = (t, mode, view = eye) => {
        const world = floating(t);
        away = awayOf(world, view, size, panels, away?.groups);
        scene.inTurn(mode, (taken) => { signs = signsOf(list, world, away, null, size, [...panels, ...taken], [], signs, mode); }, () => {
          places = noticesOf(away, signs, places, mode);
          return places.map(({ box }) => box);
        }, (taken) => {
          if (mode === "moving") return;
          // the sign that opens under the pointer (`draw` of voxel-signs.ts), each one in turn
          for (const [id, { level, box }] of signs.signs) {
            if (level === "full") continue;
            const { sizes: { full } } = signOf(id === "main" ? mainModel : list.find((agent) => agent.agentId === id), size[0], false), rest = [...signs.signs].filter(([other]) => other !== id).map(([, p]) => p.box), at = { width: size[0], height: size[1] };
            const open = scene.expandBox(box, full, [...panels, ...taken], rest, at), blind = scene.expandBox(box, full, panels, rest, at);
            if (open) seen["carteles que se abren"]++;
            if (blind && places.some((place) => hits(place.box, blind))) seen["de ellos, uno taparía un aviso si no lo esquivara"]++;
            for (const { side, box: notice } of places) if (open && hits(notice, open)) over.push(`${id} a ${size.join("x")}, vista ${seen.vistas}: se abre debajo del aviso de ${side}`);
          }
        });
      };
      for (let k = 6; k > 0; k--) frame(0, "moving", { target: eye.target.clone().setX(eye.target.x + k * 4), position: eye.position.clone().setX(eye.position.x + k * 4) });
      frame(0, "settle");
      seen.vistas++; seen.carteles += signs.signs.size; seen.avisos += places.length;
      for (let i = 1; i <= 24; i++) {
        const { signs: was, hidden } = signs, notices = places;
        frame(i / 8, "still");
        for (const [id, { slot, level, box }] of signs.signs) {
          const old = was.get(id), step = old ? Math.hypot(box.left - old.box.left, box.top - old.box.top) : Infinity;
          if (old && old.slot === slot && old.level === level && step <= 12) continue;
          // an island may take the place of a sign as it floats (ADR 0044): then it would leave it with no notices either
          const alone = signsOf(list, floating(i / 8), away, null, size, panels, [], { signs: was, hidden }, "still").signs.get(id);
          if (alone && Math.hypot(box.left - alone.box.left, box.top - alone.box.top) < 1) seen["saltos sin avisos de por medio"]++;
          else jumped.push(`${id} a ${size.join("x")}, vista ${seen.vistas}, ${i / 8} s: ${step.toFixed(0)} px`);
        }
        for (const { box } of signs.signs.values()) for (const { side, box: other } of places) if (hits(box, other)) over.push(`el aviso de ${side} a ${size.join("x")}, vista ${seen.vistas}, ${i / 8} s: pisa un cartel`); else nearest = Math.min(nearest, Math.max(other.left - box.right, box.left - other.right, other.top - box.bottom, box.top - other.bottom));
        for (const { side, box } of places) { const old = notices.find((n) => n.side === side); if (old && Math.hypot(old.box.left - box.left, old.box.top - box.top) > 1) seen["avisos que se corrieron"]++; }
      }
    }
  }
  ok(seen.carteles > 60 && seen.avisos > 60 && seen["de ellos, uno taparía un aviso si no lo esquivara"] > 0, `${JSON.stringify(seen)}: no prueba nada`);
  ok(!over.length, `${over.length} avisos con un cartel debajo: ${over.slice(0, 5).join("; ")}`);
  ok(!jumped.length, `${jumped.length} saltos de cartel: ${jumped.slice(0, 5).join("; ")}`);
  ok(nearest >= 4, `un aviso queda a ${nearest} px de un cartel`);
  return `${JSON.stringify(seen)}; el aviso más cercano a un cartel, a ${nearest} px`;
});

// The notice of a hub says the most urgent of the islands that hang from it, also from another island, and nothing of the others.
check("away.states", () => {
  const states = (...list) => Object.fromEntries(scene.awayStates(list.map(([id, anchor, state]) => ({ id, anchor, state, hub: id.startsWith("hub:") }))));
  const all = states(["main", null, "ask"], ["hub:a", "main", "wait"], ["a1", "hub:a", "done"], ["a2", "hub:a", "wait"], ["a3", "a2", "work"], ["hub:b", "main", "wait"], ["b1", "hub:b", "done"], ["hub:c", "main", "wait"], ["c1", "hub:c", "ask"], ["c2", "c1", "work"]);
  ok(all["hub:a"] === "work" && all["hub:b"] === "done" && all["hub:c"] === "ask", `nudos: ${JSON.stringify(all)}`);
  ok(all.main === "ask" && all.a1 === "done" && all.a2 === "wait" && all.a3 === "work" && all.c2 === "work", `islas: ${JSON.stringify(all)}`);
  // with the worlds of the scene, where the hubs come with their own mark
  for (const mark of ["work", "wait", "done"]) {
    const islands = buildFixture(FIXTURES.equipos), told = scene.awayStates([...islands].map(([id, { anchor, hub }]) => ({ id, anchor, hub: hub !== null, state: hub !== null ? "wait" : mark })));
    for (const [id, { hub }] of islands) if (hub !== null) ok(told.get(id) === mark, `${id}, con todas en ${mark}: ${told.get(id)}`);
  }
  ok(scene.noticeText({ side: "left", ids: ["hub:a"], names: ["Nudo a"], state: all["hub:a"] }).label.endsWith("trabaja"), "el aviso del nudo no dice que trabajan");
  return "nudos con islas propias y de más abajo";
});

// When the camera may move by itself: not the one that was put by hand, and not over the empty place of an island that left.
check("card.rules", () => {
  const holds = (card, history, changed, ids = ["a", "b"]) => scene.holdsOverview({ card, islands: new Set(ids), history, changed });
  ok(holds("a", false, true) && holds("a", false, false), "con la ficha abierta la vista general se corre");
  ok(!holds("c", false, true) && !holds("c", true, true), "se fue la isla de la ficha y la vista general no se reencuadra");
  ok(holds(null, true, false) && holds("c", true, false) && !holds(null, true, true) && !holds(null, false, false), "el historial no hace lo que dice 0066");
  ok(["overview", "manual", "island"].map((mode) => +scene.mayUncover("resize", mode)).join() === "1,0,1", "cambiar el tamaño mueve la cámara puesta a mano, o deja tapada la isla de la vista general");
  ok(["overview", "manual", "island"].every((mode) => scene.mayUncover("click", mode)), "un clic no puede mover la cámara");
  return "ficha, historial y cambio de tamaño";
});

// AC9: following the notices gets to any island, whatever the group it is in, and one click is always enough (ADR 0066), also with the
// card open and when the notice is of three islands or more, that all have to come out from under the panels.
check("away.reach", () => {
  const notes = [], many = { "sin ficha": 0, "con ficha": 0 };
  for (const [name, spec] of Object.entries({ "4 islas": FIXTURES.a, "12 islas": FIXTURES.d, "25 islas": CROWD })) for (const size of [[1670, 940], [900, 600], [640, 400]]) for (const open of [{}, { card: true, dialog: size[0] > 900 }]) {
    const panels = hud(...size, { ...open, left: 1, right: 1 }), start = cameraOver(spec, ...size), clicks = [], next = random(911);
    // from the overview, and from near an island looking anywhere
    const starts = [0, 1, 2, 3].map((k) => {
      const cam = cameraOver(spec, ...size), at = [...cam.islands.values()][Math.floor(next() * cam.islands.size)].center;
      if (k) { cam.eye.target.set(at.x, 0, at.z); cam.place(next() * 360, 15 + next() * 50, 60 + next() * 120); }
      return cam.eye;
    });
    for (const from of starts) for (const id of start.islands.keys()) {
      let eye = { target: from.target.clone(), position: from.position.clone() }, n = 0;
      for (; n < 6; n++) {
        const { groups, screen } = awayOf(start.islands, eye, size, panels), group = groups.find(({ ids }) => ids.includes(id));
        if (!group) break;
        if (group.ids.length > 2) many[open.card ? "con ficha" : "sin ficha"]++;
        const own = group.ids.map((other) => start.islands.get(other)), offset = eye.position.clone().sub(eye.target);
        const pose = scene.fitPerspective(own.flatMap(scene.islandBounds), offset.normalize(), size[0] / size[1], size[1] >= 680, undefined, own.length === 1);
        eye = eyeOf(scene.poseOver({ pose, islands: subjectsOf(start.islands), show: group.ids, screen, area: start.area }));
      }
      const where = `${name} a ${size.join("x")}${open.card ? " con la ficha" : ""}: ${id}`;
      ok(n < 6 && shares(start.islands, eye, size, panels).get(id) > (n ? 0.1 : 0), `${where} no se alcanza con ${n} clics`);
      clicks.push(n);
    }
    const most = Math.max(...clicks);
    ok(most <= 1, `${name} a ${size.join("x")}${open.card ? " con la ficha" : ""}: hacen falta ${most} clics`);
    notes.push(`${name} a ${size.join("x")}${open.card ? " con la ficha" : ""}: ${clicks.filter((n) => n).length} fuera`);
  }
  ok(many["con ficha"] > 60, `${JSON.stringify(many)} avisos de tres islas o más: no prueba nada`);
  return `siempre un clic; avisos de tres islas o más, ${JSON.stringify(many)}; ${notes.join("; ")}`;
});

finish();
