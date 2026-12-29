#!/usr/bin/env node
// What lives on the islands is where it was before the mesh of ADR 0059: the persons (where they sit, their ground, where they walk
// and how they are drawn), the drops of the waterfalls, the clouds under the islands, and the birds and the dust that go by the
// bridges and the edge. On the nine recipes, against what the code of 986e61a gave, that is kept as fingerprints in
// life-before.json: one per recipe and function, so a failure says which one changed. No git is needed. Output: `CHECK <name> ok` or
// `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-life.mjs
//   node scripts/test-life.mjs --before=<folder>            against that code itself, number by number: it says the first that changed
//   node scripts/test-life.mjs --before=<folder> --write    and keeps the fingerprints of what that code gives
//
// The folder with the code of before (`three` comes from this one): git archive 986e61a ui/src | tar -x -C <folder>
// The islands are always the ones of baked/roles/. When one is drawn again on purpose its fingerprints are written again with that
// same code, that knows the materials up to 48 and islands up to 125 blocks wide; one it does not know needs a newer commit here (COMMIT, CODE).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gridIndex } from "../ui/src/scene/baked/grid.mjs";
import { check, finish, loadGrid, loadScene, ok, rlePath, root } from "./scene-kit.mjs";

const COMMIT = "986e61a", CODE = "c94cdba8124d1ce8", KEPT = join(root, "scripts/life-before.json");
const option = (name) => process.argv.slice(2).find((arg) => arg.startsWith(`--${name}`));
const folder = option("before")?.split("=")[1], write = Boolean(option("write"));
/** The code of before, so the fingerprints are not taken from another one by mistake. */
const codeOf = (from) => ["agents", "people", "life", "events", "layout", "mesh", "mesh-batch"].reduce((hash, name) =>
  hash.update(readFileSync(join(from, `ui/src/scene/voxel-${name}.ts`), "utf8").replaceAll("\r\n", "\n")), createHash("sha256")).digest("hex").slice(0, 16);
const load = (from) => loadScene({
  "voxel-people.ts": "CREW_SIZES, createCrews, peoplePlaces, peopleZones, topAt",
  "voxel-agents.ts": "agentSpots, coarseRaise, createAgents, loopSample, walkableCells, walkLoop",
  "voxel-life.ts": "createLife, sprayEmitters",
  "voxel-events.ts": "createEvents",
  "voxel-layout.ts": "makeRoute",
  "voxel-mesh-batch.ts": "meshRoleIsland",
  "voxel-materials.ts": "voxelKinds",
  "voxel-recipes.ts": "recipeIds",
  three: "BoxGeometry, Scene, Vector3",
}, {}, from);

const CENTER = { x: 12, y: 0, z: -7 };
const TIMES = [0, 0.7, 3.1, 8.4, 21.9, 60.3];
/** What a scene draws with cubes: where each one is, its size and its color. */
const cubesOf = (three) => three.children.map(({ name, count, instanceMatrix, instanceColor }) =>
  [name, count, [...instanceMatrix.array.subarray(0, 16 * count)], [...(instanceColor?.array.subarray(0, 3 * count) ?? [])]]);
const person = (i, mark, more = {}) => ({ id: `p${i}`, mark, statusText: "", name: `p${i}`, title: null, model: null, startedAt: i, ...more });

/** Each function on a recipe → what it gives. `s`: the code; `recipe`: what it meshed. */
const LOOKS = {
  peoplePlaces: (s, recipe) => s.peoplePlaces(recipe),
  peopleZones: (s, recipe) => s.CREW_SIZES.map((size) => s.peopleZones(recipe, size).map((zone) => [...zone.values()])),
  // every column of the plan, four past its edge, and between columns too: a flight asks there
  topAt(s, recipe) {
    const out = [], wide = Math.ceil(recipe.halfX) + 4, deep = Math.ceil(recipe.halfZ) + 4;
    for (let x = -wide; x <= wide; x++) for (let z = -deep; z <= deep; z++) for (const by of [0, 0.3, -0.45]) out.push(String(s.topAt(recipe, x + by, z - by)));
    return out;
  },
  walkableCells: (s, recipe) => [...s.walkableCells(recipe)],
  agentSpots: (s, recipe) => [0, 7, 421337].map((seed) => { const { cells, spots } = s.agentSpots(recipe, seed); return [[...cells], spots]; }),
  /** For every cell somebody may walk on or sit at. */
  coarseRaise(s, recipe) {
    const cells = [...s.walkableCells(recipe).values(), ...s.peoplePlaces(recipe), ...s.peopleZones(recipe, 24).flatMap((zone) => [...zone.values()])];
    return ["mid", "far"].map((level) => cells.map((cell) => s.coarseRaise(recipe, level, cell)));
  },
  sprayEmitters: (s, recipe) => s.sprayEmitters(recipe),
  walkLoop: (s, recipe) => [0, 7, 421337].map((seed) => { const { cells, spots } = s.agentSpots(recipe, seed); return s.walkLoop(cells, spots, seed); }),
  loopSample: (s, recipe) => [0, 7, 421337].map((seed) => {
    const { cells, spots } = s.agentSpots(recipe, seed), loop = s.walkLoop(cells, spots, seed);
    return Array.from({ length: 80 }, (_, i) => s.loopSample(loop, i * 0.77, i % 20 !== 19));
  }),
  /** Persons alone and together, on their rounds, called back to their places and out again. */
  createCrews: (s, recipe) => ["main", "isla"].flatMap((id) => [1, 5, 20].map((count) => crowds(s, recipe, id, count).map((all) => all.map(({ person: { id: who }, place, state, sample, seat, spots, cells, roam }) => [who, place, state, sample, seat, spots, cells.size, roam])))),
  /** The persons cube by cube, at each detail of the island. */
  createAgents(s, recipe) {
    const out = [], islands = new Map([["isla", { recipe, center: CENTER }]]);
    for (const level of ["near", "mid", "far"]) {
      const three = new s.Scene(), agents = s.createAgents(three, new s.BoxGeometry(1, 1, 1));
      crowds(s, recipe, "isla", 5).forEach((people, i) => {
        agents.update(people, islands, new Map([["isla", 0.4]]), () => level, () => 30 - 5 * i, TIMES[i % TIMES.length], true);
        out.push(cubesOf(three), agents.drawn());
      });
    }
    return out;
  },
  /** Drops of the waterfalls and clouds under the island. */
  createLife(s, recipe) {
    const three = new s.Scene(), life = s.createLife(three, new s.BoxGeometry(1, 1, 1));
    life.setRecipes([{ id: "isla", recipe, center: CENTER }]);
    return TIMES.map((t) => { life.update(t, new Map([["isla", 0.4]]), () => "near", true); return [cubesOf(three), life.stats()]; });
  },
  /** A bird over the bridge from this island to another one, and the dust of an island that rises. */
  createEvents(s, recipe) {
    const island = (agentId, x, z) => ({ model: { agentId }, center: new s.Vector3(x, 0, z), recipe }), here = island("isla", 0, 0);
    return [[150, 20], [-90, 130], [-40, -160]].map(([x, z]) => {
      const there = island("otra", x, z), islands = new Map([["isla", here], ["otra", there]]), { points } = s.makeRoute(here, there);
      const three = new s.Scene(), events = s.createEvents(three, new s.BoxGeometry(1, 1, 1), (id) => islands.get(id));
      events.messenger({ from: "isla", to: "otra", points, reverse: false, start: 1000, outbound: true });
      events.rise("otra", 1000);
      return [points.map((p) => p.toArray()), [1100, 1500, 1900, 2050, 2500].map((now) => { events.update(now, new Map()); return [cubesOf(three), events.stats().birds]; })];
    });
  },
};
/** The persons of an island at a run of moments: first they all work, then some stop, then all work again. */
function crowds(s, recipe, id, count) {
  const crews = s.createCrews(), out = [];
  const at = (t, marks) => {
    const people = Array.from({ length: count }, (_, i) => person(i, marks(i), i % 7 === 3 ? { asks: true } : {}));
    out.push(crews.update([{ id, recipe, building: null, model: { agentId: id, people } }], t, true));
  };
  for (const t of [0, 2.5, 9.75, 33]) at(t, () => "work");
  for (const t of [33.1, 34.5, 39]) at(t, (i) => (i % 2 ? "work" : "done"));
  for (const t of [50, 51.3, 55.6]) at(t, () => "work");
  return out;
}

/** Without what a machine may change in the last bits, and without −0. */
const round = (key, value) => (typeof value === "number" ? Math.round(value * 1e6) / 1e6 || 0 : value);
const print = (value) => createHash("sha256").update(JSON.stringify(value, round)).digest("hex").slice(0, 16);
/** Function → what it gives on a recipe, with other functions instead of the ones in `other`. */
const lookAt = (s, recipe, other = {}) => Object.fromEntries(Object.entries({ ...LOOKS, ...other }).map(([name, look]) => [name, look(s, recipe)]));
const printsOf = (look) => Object.fromEntries(Object.entries(look).map(([name, value]) => [name, print(value)]));
const islandHash = (id) => createHash("sha256").update(readFileSync(rlePath(id))).digest("hex").slice(0, 16);
const changed = (id, now, before) => {
  const names = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((name) => now[name] !== before[name]);
  return names.length ? [`${id}: cambió ${names.join(", ")}`] : [];
};
/** Where two values part, as `[3].x: 5 en vez de 4`; empty if they are the same to the last bit. */
function firstDifference(now, before, at = "") {
  if (Object.is(now, before) || (now === 0 && before === 0)) return "";
  if (typeof now !== "object" || typeof before !== "object" || !now || !before) return `${at}: ${now} en vez de ${before}`;
  for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
    const found = firstDifference(now[key], before[key], `${at}${Array.isArray(now) ? `[${key}]` : `.${key}`}`);
    if (found) return found;
  }
  return "";
}

if (write && !folder || folder && codeOf(folder) !== CODE) {
  console.error(folder ? `FAIL ${folder} no tiene el código de ${COMMIT}: ${codeOf(folder)}` : "FAIL --write va con --before=<carpeta>");
  process.exit(1);
}
const scene = await load(root), old = folder && await load(folder);
const mesh = (s, id) => s.meshRoleIsland(id, loadGrid(id), s.voxelKinds);
const recipes = new Map(scene.recipeIds.map((id) => [id, mesh(scene, id)]));
const looks = new Map([...recipes].map(([id, recipe]) => [id, lookAt(scene, recipe)]));

if (old) check("life.before", () => {
  const problems = [], prints = {};
  for (const id of old.recipeIds) {
    const before = lookAt(old, mesh(old, id));
    for (const [name, value] of Object.entries(before)) {
      const found = firstDifference(looks.get(id)[name], value);
      if (found) problems.push(`${id}: cambió ${name}, ${found}`);
    }
    prints[id] = { island: islandHash(id), ...printsOf(before) };
  }
  if (write) writeFileSync(KEPT, `${JSON.stringify({ commit: COMMIT, recipes: prints }, null, 2)}\n`);
  ok(!problems.length, problems.join("; "));
  return `${old.recipeIds.length} recetas iguales al código de ${folder}, sin redondear${write ? "; huellas guardadas" : ""}`;
});

const kept = JSON.parse(readFileSync(KEPT, "utf8"));
check("life.same", () => {
  const problems = [], ids = Object.keys(kept.recipes);
  ok(ids.join() === scene.recipeIds.join() && ids.length === 9, `las huellas son de ${ids}`);
  for (const id of ids) {
    const { island, ...before } = kept.recipes[id];
    if (island !== islandHash(id)) problems.push(`${id}: sus huellas son de otro ${id}.rle`);
    else problems.push(...changed(id, printsOf(looks.get(id)), before));
  }
  ok(!problems.length, `${problems.join("; ")} (contra ${kept.commit})`);
  const count = (name) => [...looks.values()].reduce((sum, look) => sum + look[name].length, 0);
  return `9 recetas y ${Object.keys(LOOKS).length} funciones como en ${kept.commit}: ${count("peoplePlaces")} lugares, ${count("topAt")} alturas, ${count("walkableCells")} celdas, ${count("sprayEmitters")} emisores`;
});

check("life.breaks", () => {
  // A place, a height and an emitter that move: in what the function gives, and then in the island itself.
  const id = "refugio", recipe = recipes.get(id), { island: _, ...before } = kept.recipes[id], notes = [];
  const says = (what, now, names) => {
    const [found = "nada"] = changed(id, printsOf(now), before);
    ok(found === `${id}: cambió ${names}`, `${what}: dice «${found}»`);
    notes.push(`${what} → ${names}`);
  };
  const nudge = (name, change) => lookAt(scene, recipe, { [name]: (s, r) => { const value = structuredClone(LOOKS[name](s, r)); change(value); return value; } });
  says("un lugar un bloque al costado", nudge("peoplePlaces", (places) => { places.at(-1).x++; }), "peoplePlaces");
  says("un lugar que mira a otro lado", nudge("peoplePlaces", (places) => { places[0].heading += 0.01; }), "peoplePlaces");
  says("una altura", nudge("topAt", (tops) => { const at = tops.findIndex((top) => top !== "-Infinity"); tops[at] = String(Number(tops[at]) + 1); }), "topAt");
  says("un emisor", nudge("sprayEmitters", (emitters) => { emitters[0].z += 0.5; }), "sprayEmitters");
  says("dos lugares en otro orden", nudge("peoplePlaces", (places) => { places.unshift(...places.splice(1, 1)); }), "peoplePlaces");
  says("un emisor de menos", nudge("sprayEmitters", (emitters) => { emitters.pop(); }), "sprayEmitters");

  const damaged = (change) => {
    const grid = loadGrid(id);
    change(grid, (x, y, z) => gridIndex(grid, x, y, z));
    return changed(id, printsOf(lookAt(scene, scene.meshRoleIsland(id, grid, scene.voxelKinds))), before)[0] ?? "nada";
  };
  const seat = scene.peoplePlaces(recipe)[0], [drip] = scene.sprayEmitters(recipe);
  const block = damaged((grid, at) => { grid.cells[at(seat.x, seat.y + 0.5, seat.z)] = grid.cells[at(seat.x, seat.y - 0.5, seat.z)]; });
  for (const name of ["peoplePlaces", "topAt", "createCrews", "createAgents"]) ok(block.includes(name), `un bloque sobre el primer lugar: ${block}`);
  const dry = damaged((grid, at) => { grid.cells[at(drip.x, drip.y + 0.5, drip.z)] = 0; });
  for (const name of ["sprayEmitters", "createLife"]) ok(dry.includes(name), `sin el agua del primer emisor: ${dry}`);
  notes.push(`un bloque sobre el primer lugar → ${block.split("cambió ")[1]}`, `sin el agua del primer emisor → ${dry.split("cambió ")[1]}`);
  return notes.join("; ");
});

finish();
