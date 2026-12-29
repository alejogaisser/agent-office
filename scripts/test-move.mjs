#!/usr/bin/env node
// Fast Node tests of how the camera moves over the world (ui/src/scene/voxel-pan.ts, ADR 0058), without a browser: the drag, the
// two fingers, the keys, the glide, the limit and the preference. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-move.mjs        (or `npm run test:move` from ui/)
import { check, finish, loadGrid, loadScene, ok, random, worlds } from "./scene-kit.mjs";

const scene = await loadScene({
  "voxel-pan.ts": "DRAG_SLOP, dragShift, dragTurns, EDGE, glideStep, groundPoint, heading, keepInSight, KEY_STEP_MS, KEY_TAP_MS, keyDirection, keyDrag, keyTurn, lateralAxis, panArea, panExcess, panZone, readWheel, releaseSpeed, sightReach, trailOf",
  "voxel-camera.ts": "FIELD_OF_VIEW, fitPerspective, islandBounds, islandBox, keepCameraClear, OVERVIEW_DIRECTION",
  "voxel-layout.ts": "chooseOverview, createIsland, hubId, hubModels, legacyFitPoints, makeRoute",
  "voxel-mesh-batch.ts": "buildRoleBatch",
  "voxel-recipes.ts": "recipeIds",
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
  return { islands, area, aspect, eye, height, project, hold, ground, place, angles, seen, slide: (pixels) => { ground(); return hold(scene.dragShift(pixels, eye, height)); } };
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
    turned = Math.max(turned, apart(now.azimuth, was.azimuth), Math.abs(now.elevation - was.elevation));
  }
  ok(turned < 0.5, `giró ${turned}°`);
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
  return `400 px en cinco direcciones, giro ${turned.toFixed(6)}°; el punto del medio sigue al puntero a ${worst.toFixed(2)} px`;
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
    steps.push(Math.abs(slow[axis]).toFixed(0));
  }
  const left = scene.keyTurn([-1, 0], 1000), up = scene.keyTurn([0, 1], 1000);
  ok(left.theta > 0 && left.phi === 0 && up.phi < 0 && up.theta === 0, `con Mayús: ${JSON.stringify([left, up])}`);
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

finish();
