#!/usr/bin/env node
// Fast Node tests of how the camera moves over the world (ui/src/scene/voxel-pan.ts, ADR 0058), without a browser: the drag, the
// two fingers, the keys, the glide, the limit and the preference. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-move.mjs        (or `npm run test:move` from ui/)
import { check, finish, loadGrid, loadScene, ok, random, worlds } from "./scene-kit.mjs";

const scene = await loadScene({
  "voxel-pan.ts": "DRAG_SLOP, dragShift, dragTurns, EDGE, glideStep, groundPoint, heading, keepInSight, KEY_STEP_MS, KEY_TAP_MS, keyDirection, keyDrag, keyTurn, lateralAxis, panArea, panExcess, panZone, readWheel, releaseSpeed, sightReach, trailOf",
  "voxel-camera.ts": "FIELD_OF_VIEW, fitPerspective, islandBounds, islandBox, keepCameraClear, OVERVIEW_DIRECTION",
  "voxel-layout.ts": "chooseOverview, createIsland, hubId, hubModels, isHub, legacyFitPoints, makeRoute",
  "voxel-preload.ts": "layoutSession",
  "voxel-offscreen.ts": "noticeText, offscreenGroups, openShare, placeNotices, poseOver, uncover",
  "voxel-labels.ts": "convexHull, outlineOf, placeSigns, projectPoints, SIGN_KEEP, SIGN_WORK",
  "voxel-mesh-batch.ts": "buildRoleBatch",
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
    if (Math.abs(eye.target.y) <= 10) return;
    const { x, z } = scene.groundPoint(eye);
    eye.target.set(x, 0, z);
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
  const run = (events) => {
    let swipe = null;
    return events.map(([deltaX, deltaY, gap = 16, more = {}], i) => {
      swipe = scene.readWheel(swipe, { deltaX, deltaY, deltaMode: 0, ctrlKey: false, wheelDeltaY: -deltaY, at: (swipe?.at ?? 0) + (i ? gap : 5000), ...more });
      return swipe.kind;
    });
  };
  const all = (name, events, kind) => {
    const got = run(events);
    ok(got.every((k) => k === kind), `${name}: ${got.join(" ")}`);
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
  // known limits (ADR 0058), here so that nobody finds them by surprise
  ok(run([[0, 120], [0, 134]]).join() === "zoom,move", "dos dedos que empiezan justo con 120: un paso acerca");
  all("mouse de rueda fina", [[0, 12.5, 16, { wheelDeltaY: -15 }], [0, 25, 16, { wheelDeltaY: -30 }]], "move");
  all("touchpad sin controlador de precisión", [notch(1, 100), notch(1, 100, 30)], "zoom");
  return "rueda a ocho escalas, dos dedos, pellizco, cambios de uno a otro y los casos ambiguos conocidos";
});

check("move.buttons", () => {
  const of = (drag) => [0, 1, 2].map((button) => [false, true].map((modified) => scene.dragTurns(button, modified, drag)));
  ok(JSON.stringify(of("move")) === "[[false,true],[null,null],[true,false]]", `mover: ${JSON.stringify(of("move"))}`);
  ok(JSON.stringify(of("turn")) === "[[true,false],[null,null],[false,true]]", `girar: ${JSON.stringify(of("turn"))}`);
  return "izquierdo mueve y derecho gira, o al revés; Mayús los cambia";
});

// AC12: the preference, with a storage that has whatever, breaks, or is not there. Each one is another opening of the app.
await (async () => {
  const opens = async (storage) => {
    globalThis.window = { get localStorage() { if (!storage) throw new Error("sin permiso"); return storage; } };
    return loadScene({ "../motion-prefs.ts": "dragKnown, getDrag, getMotion, onDrag, parseDrag, setDrag, setMotion" });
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
  delete globalThis.window;
  check("move.prefs", () => {
    for (const { raw, start, kept: same, after } of runs) {
      ok(String(start) === `move,false,${OLD}`, `con «${String(raw).slice(0, 20)}» abre con ${start}`);
      ok(same && String(after) === `turn,true,${OLD}`, `con «${String(raw).slice(0, 20)}», al elegir y reabrir: ${after}`);
    }
    ok(String(broken) === "turn,true" && kept === "turn", `con los otros ajustes rotos: ${broken}, y al cambiarlos queda ${kept}`);
    for (const got of dead) ok(String(got) === "move,false,turn,true,1", `sin dónde guardar: ${got}`);
    return `${runs.length} valores guardados, almacenamiento lleno y negado`;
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
const overviewOf = (list, islands, [width, height], who, boxes, held) => scene.chooseOverview({ islands, routes: routesOf(islands), held,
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

// A frame that nobody asked for does not move the look for next to nothing; when it is worth it, it does, and it never costs an island.
check("overview.hold", () => {
  let held = 0, moved = 0, worst = 0;
  for (const [name, list] of [...Object.entries(SESSIONS), ...Array.from({ length: 24 }, (_, k) => {
    const next = random(900 + k), roles = ["software-architect", "software-engineer", "software-debugger", "Explore", "general-purpose", "product-spec", "content-writer", "software-docs-writer"];
    return [`azar ${k}`, roles.slice(0, 4 + Math.floor(next() * 5)).map((key, i) => ({ ...model(`role:${key}`, "main", key === "Explore" ? "general" : key.split("-")[0], i + 1), roleKey: key }))];
  })]) {
    const islands = openWorld(list);
    for (const size of [[1670, 940], [1280, 800], [900, 600]]) {
      const plain = overviewOf(list, islands, size, null, hud(...size));
      if (!plain.aim) continue;
      for (const boxes of [hud(...size, { left: 1 }), hud(...size, { left: 3, right: 3 }), hud(...size, { left: 1, right: 1, card: true }), hud(...size, { dialog: true, history: true })]) {
        const fresh = overviewOf(list, islands, size, null, boxes), kept = overviewOf(list, islands, size, null, boxes, plain.aim);
        const same = kept.aim.x === plain.aim.x && kept.aim.y === plain.aim.y, free = kept.aim.x === fresh.aim.x && kept.aim.y === fresh.aim.y;
        ok(same || free, `${name}: ni se queda ni va a la mejor`);
        if (free) moved += !same; else held++;
        const [a, b] = [fresh, kept].map(({ pose }) => shares(islands, { target: pose.target, position: pose.target.clone().add(pose.offset) }, size, boxes));
        for (const [id, share] of a) {
          worst = Math.max(worst, share - b.get(id));
          ok(b.get(id) >= Math.min(0.3, share) - 0.05, `${name} a ${size.join("x")}: por quedarse, de ${id} se ve ${b.get(id).toFixed(2)} y no ${share.toFixed(2)}`);
        }
      }
    }
  }
  ok(held > 5 && moved > 5, `se quedó ${held} veces y se movió ${moved}: no prueba nada`);
  return `se quedó ${held} veces y se movió ${moved}; por quedarse ninguna isla baja del 25 % a la vista (la que más pierde, ${(100 * worst).toFixed(0)} %)`;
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
const eyeOf = ({ target, offset }) => ({ target, position: target.clone().add(offset) });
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

/** The signs of a session as the scene places them, with nothing before. */
function signsOf(list, islands, away, id, size, boxes, asking = [], previous = { signs: new Map(), hidden: new Set() }, mode = "settle") {
  const turn = (sign) => (sign.asks ? 0 : sign.id === "main" ? 1 : sign.id === id ? 2 : 3), at = new Map(away.list.map((s) => [s.id, s]));
  const all = [mainModel, ...list].map((agent) => signOf(agent, size[0], asking.includes(agent.agentId))).map((sign) => {
    const xs = at.get(sign.id).hull.map(({ x }) => x);
    return { ...sign, group: turn(sign) < 3 ? scene.SIGN_KEEP : sign.group, x: xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0 };
  }).sort((a, b) => turn(a) - turn(b));
  return scene.placeSigns({ width: size[0], height: size[1], panels: boxes, islands: away.list, signs: all, previous, mode });
}
const noticesOf = (away, signs, before = []) => scene.placeNotices(["left", "right", "top", "bottom"].flatMap((side) => away.groups.filter((g) => g.side === side))
  .map(({ side, ids }) => ({ side, sizes: noticeSize(ids) })), away.screen, [...signs.signs.values()].map(({ box }) => box), before);

// AC30: the island whose card opens is in sight and with its sign, and the camera moves only when the card would hide it.
check("card.uncover", () => {
  const still = [], shifted = [], over = [];
  for (const [name, list] of Object.entries(SESSIONS)) for (const size of [[1670, 940], [1280, 800], [900, 600], [640, 400]]) for (const arrows of [{}, { left: 1, right: 1 }]) {
    const islands = openWorld(list), subjects = subjectsOf(islands), [width, height] = size, trail = name !== "islas", dialog = name === "permisos";
    const { pose } = overviewOf(list, islands, size, null, hud(...size, { ...arrows, trail }));
    const panels = hud(...size, { ...arrows, trail, dialog, card: true });
    const asking = dialog ? ["main", "@fx-islas/main", "role:software-engineer"] : [];
    const signs = [mainModel, ...list].map((agent) => signOf(agent, width, asking.includes(agent.agentId)));
    for (const { agentId: id } of [mainModel, ...list]) {
      const before = [...signs.filter((sign) => sign.asks || sign.id === "main").filter((sign) => sign.id !== id), { ...signs.find((sign) => sign.id === id), group: scene.SIGN_KEEP }];
      const to = scene.uncover(pose, subjects, id, { width, height, panels }, scene.panArea(islands.values()), before) ?? pose;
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
  return `${still.length + shifted.length} fichas; la cámara no se mueve en ${still.length}; en las otras, ${shifted[shifted.length >> 1][0]} bloques en la del medio y ${shifted.at(-1)} en la peor`;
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

// AC9: following the notices gets to any island, whatever the group it is in, and one click is nearly always enough.
check("away.reach", () => {
  const notes = [];
  for (const [name, spec] of Object.entries({ "4 islas": FIXTURES.a, "12 islas": FIXTURES.d, "25 islas": CROWD })) for (const size of [[1670, 940], [640, 400]]) for (const open of [{}, { card: true, dialog: size[0] > 900 }]) {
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
        const own = group.ids.map((other) => start.islands.get(other)), offset = eye.position.clone().sub(eye.target);
        const pose = scene.fitPerspective(own.flatMap(scene.islandBounds), offset.normalize(), size[0] / size[1], size[1] >= 680, undefined, own.length === 1);
        eye = eyeOf(scene.poseOver({ pose, islands: subjectsOf(start.islands), show: group.ids, screen, area: start.area }));
      }
      const where = `${name} a ${size.join("x")}${open.card ? " con la ficha" : ""}: ${id}`;
      ok(n < 6 && shares(start.islands, eye, size, panels).get(id) > (n ? 0.1 : 0), `${where} no se alcanza con ${n} clics`);
      clicks.push(n);
    }
    const most = Math.max(...clicks);
    ok(most <= 2, `${name} a ${size.join("x")}${open.card ? " con la ficha" : ""}: hacen falta ${most} clics`);
    notes.push(`${name} a ${size.join("x")}${open.card ? " con la ficha" : ""}: ${clicks.filter((n) => n).length} fuera, ${clicks.filter((n) => n > 1).length} con dos clics`);
  }
  return notes.join("; ");
});

finish();
