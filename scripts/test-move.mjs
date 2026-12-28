#!/usr/bin/env node
// Fast Node tests of how the camera moves over the world (ui/src/scene/voxel-pan.ts), without a browser: the pan limit, the
// connected zone and the keyboard step. Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-move.mjs        (or `npm run test:move` from ui/)
import { check, finish, loadGrid, loadScene, ok, random, worlds } from "./scene-kit.mjs";

const scene = await loadScene({
  "voxel-pan.ts": "PAN_KEY_STEP, PAN_REACH, keyPanDelta, lateralAxis, lateralOnly, limitTarget, panExcess, panRects, panSegments, panZone",
  "voxel-layout.ts": "createIsland, hubId, hubModels, makeRoute",
  "voxel-mesh-batch.ts": "buildRoleBatch",
  "voxel-recipes.ts": "recipeIds",
  "voxel-materials.ts": "voxelKinds",
  three: "PerspectiveCamera, Vector3",
});
const { PerspectiveCamera, Vector3 } = scene;
const batch = scene.buildRoleBatch(scene.voxelKinds, loadGrid);
if ("error" in batch) throw new Error(batch.error);
const { buildFixture, FIXTURES, randomSpec, SEEDS, routesOf } = worlds(scene, new Map(batch.recipes.map((recipe) => [recipe.id, recipe])));

// N6: the pan limit (islands and bridges) and the keyboard step (voxel-pan.ts), pure.
const panFixtures = () => [
  ...["a", "b", "c", "d"].map((k) => buildFixture(FIXTURES[k])),
  buildFixture(FIXTURES.equipos),
  ...SEEDS.map((seed) => buildFixture(randomSpec(seed))),
];
check("pan.limit", () => {
  const next = random(606), reach = scene.PAN_REACH;
  const segDist = (s, x, z) => {
    const dx = s.bx - s.ax, dz = s.bz - s.az, len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / len2)) : 0;
    return Math.hypot(x - (s.ax + dx * t), z - (s.az + dz * t));
  };
  const zoneDist = (zone, x, z) => Math.min(
    ...zone.rects.map((r) => Math.hypot(x - Math.min(Math.max(x, r.minX), r.maxX), z - Math.min(Math.max(z, r.minZ), r.maxZ))),
    ...zone.segments.map((seg) => segDist(seg, x, z)));
  let cases = 0, outside = 0;
  const empty = scene.panZone([]);
  for (let i = 0; i < 200; i++) {
    const p = new Vector3((next() - 0.5) * 200, 1 + next(), (next() - 0.5) * 200);
    const q = scene.limitTarget(empty, new Vector3(), p);
    ok(Math.abs(Math.hypot(q.x, q.z) - Math.min(reach, Math.hypot(p.x, p.z))) < 1e-6 && q.y === p.y, "sin islas el límite no es el disco de PAN_REACH");
  }
  panFixtures().forEach((islands, index) => {
    const rects = scene.panZone(islands.values(), routesOf(islands)), start0 = new Vector3(rects.rects[0].minX, 0, rects.rects[0].minZ);
    ok(rects.segments.length > 0 || islands.size < 2, "caso " + index + ": sin tramos de puente");
    const xs = rects.rects.flatMap((r) => [r.minX, r.maxX]).concat(rects.segments.flatMap((q) => [q.ax, q.bx]));
    const zs = rects.rects.flatMap((r) => [r.minZ, r.maxZ]).concat(rects.segments.flatMap((q) => [q.az, q.bz]));
    const x0 = Math.min(...xs) - reach, x1 = Math.max(...xs) + reach, z0 = Math.min(...zs) - reach, z1 = Math.max(...zs) + reach;
    const grid = [];
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) {
      const x = x0 + (x1 - x0) * i / 40, z = z0 + (z1 - z0) * j / 40;
      if (zoneDist(rects, x, z) <= reach) grid.push([x, z]);
    }
    const cell = Math.hypot((x1 - x0) / 40, (z1 - z0) / 40);
    const point = () => new Vector3(x0 - 40 + next() * (x1 - x0 + 80), next() * 10, z0 - 40 + next() * (z1 - z0 + 80));
    for (let n = 0; n < 6; n++) {
      const p = point(), start = point(), at = (v) => scene.panExcess(rects, v);
      cases++;
      const got = scene.limitTarget(rects, start0, p);
      ok(got.y === p.y, "y cambió");
      if (at(p) === 0) {
        ok(got === p || (got.x === p.x && got.z === p.z), `caso ${index}: un punto dentro cambió`);
      } else {
        outside++;
        ok(Math.abs(zoneDist(rects, got.x, got.z) - reach) < 1e-6, `caso ${index}: sale a ${zoneDist(rects, got.x, got.z)} y no a ${reach}`);
        const d = Math.hypot(got.x - p.x, got.z - p.z), best = Math.min(...grid.map(([x, z]) => Math.hypot(x - p.x, z - p.z)));
        ok(best >= d - 1e-6 && best <= d + cell, `caso ${index}: fuerza bruta ${best} contra ${d}`);
      }
      const again = scene.limitTarget(rects, start0, got);
      ok(Math.hypot(again.x - got.x, again.z - got.z) < 1e-6, "aplicarlo dos veces da otra cosa");
      const e = at(start), moved = scene.limitTarget(rects, start, p);
      ok(at(moved) <= e + 1e-6, `caso ${index}: el exceso subió de ${e} a ${at(moved)}`);
      const twice = scene.limitTarget(rects, start, moved);
      ok(Math.hypot(twice.x - moved.x, twice.z - moved.z) < 1e-6 && moved.y === p.y, "con prev afuera: no es idempotente");
    }
  });
  return `${cases} puntos (${outside} fuera) sobre F-a…F-d, equipos y ${SEEDS.length} semillas, y el disco sin islas`;
});

// N6: the zone stays connected: from Main, steps of limitTarget towards the centre of each island along its chain of anchors reach it.
check("pan.connected", () => {
  const STEP = 10;
  let islandsChecked = 0, worst = 0, worstId = "";
  panFixtures().forEach((islands, index) => {
    const zone = scene.panZone(islands.values(), routesOf(islands)), main = islands.get("main");
    if (!main) return;
    for (const island of islands.values()) {
      if (island === main) continue;
      const chain = [];
      for (let at = island; at; at = islands.get(at.anchor ?? "")) chain.unshift(at);
      ok(chain[0] === main, `caso ${index}: ${island.model.agentId} no cuelga de Main`);
      let cur = new Vector3(main.center.x, 0, main.center.z), steps = 0, path = 0, last = main;
      for (const hop of chain.slice(1)) {
        path += Math.hypot(hop.center.x - last.center.x, hop.center.z - last.center.z);
        last = hop;
      }
      const limit = Math.ceil(path / STEP) + 2 * chain.length;
      for (const hop of chain.slice(1)) {
        const goal = new Vector3(hop.center.x, 0, hop.center.z);
        for (let guard = 0; guard < 400 && cur.distanceTo(goal) > 1e-6 && steps <= limit; guard++) {
          const toward = goal.clone().sub(cur), len = toward.length();
          const next = cur.clone().addScaledVector(toward, Math.min(STEP, len) / len);
          const moved = scene.limitTarget(zone, cur, next);
          ok(scene.panExcess(zone, moved) <= 1e-6, `caso ${index}: sale de la zona`);
          cur = moved;
          steps++;
        }
      }
      ok(cur.distanceTo(new Vector3(island.center.x, 0, island.center.z)) < 1e-6 && steps <= limit,
        `caso ${index}: ${island.model.agentId} sin llegar en ${limit} pasos (${steps}, a ${cur.x.toFixed(1)},${cur.z.toFixed(1)})`);
      if (steps / limit > worst) { worst = steps / limit; worstId = `${island.model.agentId} ${steps}/${limit}`; }
      islandsChecked++;
    }
  });
  return `${islandsChecked} islas alcanzadas desde Main en pasos de ${STEP} celdas; peor ${worstId}`;
});

check("pan.keys", () => {
  let cases = 0;
  for (let a = 0; a < 8; a++) for (const d of [12, 70, 300]) {
    const target = new Vector3(5, 2, -7), az = a * Math.PI / 4, el = 0.6;
    const position = target.clone().add(new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(d));
    const left = scene.keyPanDelta("ArrowLeft", position, target), right = scene.keyPanDelta("ArrowRight", position, target);
    const cam = new PerspectiveCamera();
    cam.position.copy(position);
    cam.lookAt(target);
    cam.updateMatrixWorld();
    const screenRight = new Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    ok(Math.abs(right.length() - scene.PAN_KEY_STEP * d) < 1e-9 && Math.abs(left.length() - scene.PAN_KEY_STEP * d) < 1e-9, "paso distinto de PAN_KEY_STEP · distancia");
    ok(right.clone().add(left).length() < 1e-9, "izquierda y derecha no se anulan");
    ok(Math.abs(right.y) < 1e-12 && Math.abs(left.y) < 1e-12, "el paso no es horizontal");
    ok(right.clone().normalize().dot(screenRight.clone().setY(0).normalize()) > 1 - 1e-9, "Derecha no apunta a la derecha de pantalla");
    for (const key of ["ArrowUp", "ArrowDown", "Home", "+", "a"]) ok(scene.keyPanDelta(key, position, target).length() === 0, `${key} da un paso`);
    cases++;
  }
  return `${cases} combinaciones de azimut y distancia`;
});

finish();
