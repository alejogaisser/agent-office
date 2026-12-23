#!/usr/bin/env node
// ADR 0041: the persons of an island without a browser (ui/src/scene/voxel-people.ts) on the 7 role recipes as they ship:
// who gets which place, that nobody walks into anybody nor off the ground, and that nobody jumps when its agent stops, works
// again or more agents arrive. AC14, AC15 and AC16 of docs/plan/ui-ux-personas-y-mensajes.md. Output: `CHECK <name> ok` or
// `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-crew.mjs
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeGrid } from "../ui/src/scene/baked/grid.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = false;
const check = (name, fn) => {
  try {
    const note = fn();
    console.log(`CHECK ${name} ok${note ? ` (${note})` : ""}`);
  } catch (e) {
    failed = true;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const ok = (c, msg) => { if (!c) throw new Error(msg); };

const esbuild = createRequire(join(root, "ui", "package.json"))("esbuild");
const dir = mkdtempSync(join(tmpdir(), "test-crew-"));
const src = (file) => JSON.stringify(join(root, "ui/src/scene", file));
writeFileSync(join(dir, "entry.ts"), [
  `export * from ${src("voxel-people.ts")};`,
  `export { walkableCells, agentSpots, coarseRaise, AGENT_SPEED } from ${src("voxel-agents.ts")};`,
  `export { buildRoleBatch } from ${src("voxel-mesh-batch.ts")};`,
  `export { voxelKinds } from ${src("voxel-materials.ts")};`,
].join("\n"));
await esbuild.build({ entryPoints: [join(dir, "entry.ts")], bundle: true, format: "esm", platform: "neutral", outfile: join(dir, "crew.mjs"),
  logLevel: "error", nodePaths: [join(root, "ui/node_modules")], define: { "import.meta.env.DEV": "false" } });
const P = await import(pathToFileURL(join(dir, "crew.mjs")).href);
rmSync(dir, { recursive: true, force: true });

const batch = P.buildRoleBatch(P.voxelKinds, (id) => decodeGrid(readFileSync(join(root, `ui/src/scene/baked/roles/${id}.rle`))));
const MAIN = batch.recipes.find((r) => r.id === "observatorio");
const ROLES = batch.recipes.filter((r) => r.id !== "observatorio" && r.id !== "plaza");
const STEP = 1 / 12;
const STATUS = { work: "En ejecución", wait: "En espera", done: "Terminó" };

const person = (id, mark = "work") => ({ id, mark, statusText: STATUS[mark], name: "Engineer", title: null, model: null, startedAt: 0 });
const crowd = (n, mark) => Array.from({ length: n }, (_, i) => person(`a${i}`, mark));
const island = (recipe, people, id = "role:x") => ({ id, recipe, building: null, model: { agentId: id, mark: "work", statusText: STATUS.work, name: "Engineer", startedAt: 0, people } });
const far = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const seats = (list) => new Map(list.map((s) => [s.person.id, `${s.seat.x},${s.seat.z}`]));

/** The top of every column, from the blocks: what there is to stand on. */
const topsOf = (recipe) => {
  const tops = new Map();
  for (let i = 0; i < recipe.blocks.length; i += 4) {
    const key = `${Math.round(recipe.blocks[i])},${Math.round(recipe.blocks[i + 2])}`, top = recipe.blocks[i + 1] + recipe.blocks[i + 3] / 2;
    tops.set(key, [...(tops.get(key) ?? []), top]);
  }
  return tops;
};
/** Firm ground under a person: the cell it is on, or the two it is between, have a block top at its height. */
const firm = (tops, { x, y, z }) => {
  const at = (cx, cz, h) => (tops.get(`${cx},${cz}`) ?? []).some((top) => Math.abs(top - h) < 1e-6);
  const cells = [[Math.floor(x), Math.floor(z)], [Math.ceil(x), Math.ceil(z)]];
  if (cells[0].join() === cells[1].join()) return at(...cells[0], y);
  const heights = cells.map(([cx, cz]) => (tops.get(`${cx},${cz}`) ?? []).filter((top) => Math.abs(top - y) <= 1 + 1e-6));
  return heights.every((list) => list.length > 0);
};

/** Looks at every pair and every step while `act` changes the island; returns the nearest anybody was to anybody. */
function watch(recipe, people, seconds, act = () => {}, crews = P.createCrews()) {
  const tops = topsOf(recipe), isle = island(recipe, people);
  let nearest = Infinity, last = new Map(), standing = [];
  const paths = new Map();
  for (let k = 0; k <= seconds * 12; k++) {
    const t = 100 + k * STEP;
    act(isle, k * STEP);
    standing = crews.update([isle], t, true);
    const now = new Map(standing.map((s) => [s.person.id, s.sample]));
    for (let i = 0; i < standing.length; i++) {
      const { person: { id }, sample } = standing[i];
      ok(firm(tops, sample), `${recipe.id}: ${id} sin suelo firme en ${sample.x.toFixed(2)},${sample.y},${sample.z.toFixed(2)}`);
      const before = last.get(id);
      if (before) ok(Math.hypot(far(before, sample), before.y - sample.y) <= 1, `${recipe.id}: ${id} saltó ${far(before, sample).toFixed(2)} bloques a los ${(k * STEP).toFixed(1)} s`);
      for (let j = 0; j < i; j++) {
        const d = far(sample, standing[j].sample);
        nearest = Math.min(nearest, d);
        ok(d >= 1 - 1e-6, `${recipe.id}: ${id} y ${standing[j].person.id} a ${d.toFixed(2)} bloques a los ${(k * STEP).toFixed(1)} s`);
      }
      if (!paths.has(id)) paths.set(id, []);
      paths.get(id).push(sample);
    }
    last = now;
  }
  return { nearest, standing, paths, crews };
}

check("crew.places", () => {
  const notes = [];
  for (const recipe of ROLES) {
    const places = P.peoplePlaces(recipe), tops = topsOf(recipe);
    ok(places.length >= 48, `${recipe.id}: ${places.length} lugares`);
    places.forEach((a, i) => {
      ok(firm(tops, a), `${recipe.id}: el lugar ${i} no tiene suelo`);
      for (const b of places.slice(i + 1)) ok(far(a, b) >= 2 - 1e-6, `${recipe.id}: dos lugares a ${far(a, b)}`);
    });
    // the first ones show from the front: nothing of the island on the way to the camera of the overview, over the waist
    for (const [i, { x, y, z }] of places.slice(0, 12).entries()) for (let d = 1; d < 40; d += 0.5) {
      const [top = -Infinity] = [...(tops.get(`${Math.round(x + d * 0.615)},${Math.round(z + d * 0.788)}`) ?? [])].sort((a, b) => b - a);
      ok(top <= y + 3.2 + d * 0.528 + 1e-6, `${recipe.id}: al lugar ${i} lo tapa la isla`);
    }
    // an island at one side of the overview is seen turned: most of them show from there too
    for (const turn of [-0.35, 0.35]) {
      const x = 0.615 * Math.cos(turn) - 0.788 * Math.sin(turn), z = 0.615 * Math.sin(turn) + 0.788 * Math.cos(turn);
      const shown = places.slice(0, 12).filter((p) => [2, 3.2].every((h) => {
        for (let d = 1; d < 40; d += 0.5) if (P.topAt(recipe, p.x + d * x, p.z + d * z) > p.y + h + d * 0.528 + 1e-6) return false;
        return true;
      })).length;
      ok(shown >= 8, `${recipe.id}: de costado se ven ${shown} de 12`);
    }
    // nobody up on a building while there is ground left, and there is for 30 on every island
    const up = places.findIndex((p) => p.roof), ground = up < 0 ? places.length : up;
    ok(ground >= 30, `${recipe.id}: en el suelo entran ${ground}`);
    ok(places.slice(ground).every((p) => p.roof), `${recipe.id}: hay suelo después de un techo`);
    // the hill of the radar is ground: one walks up to it
    const high = places.slice(0, 30).find((p) => p.y > 3 && !(recipe.id === "radar" && P.walkableCells(recipe).has(`${p.x},${p.z}`)));
    ok(!high, `${recipe.id}: uno de los primeros 30 está a ${high?.y} de alto`);
    // in depth, not in a row along the edge of the front
    const spread = (n, of) => { const all = places.slice(0, n).map(of); return Math.max(...all) - Math.min(...all); };
    const depth = spread(5, (p) => p.x * 0.615 + p.z * 0.788);
    ok(depth >= 9, `${recipe.id}: los primeros 5 ocupan ${depth.toFixed(1)} bloques de profundidad`);
    ok(spread(12, (p) => p.x * 0.615 + p.z * 0.788) >= 18, `${recipe.id}: los primeros 12 están en fila`);
    notes.push(`${recipe.id} ${places.length}, ${ground} en el suelo`);
  }
  return notes.join(", ");
});

// AC15: everybody working for a minute, at every crew size and with every place taken.
check("crew.apart", () => {
  let nearest = Infinity;
  for (const recipe of ROLES) for (const n of [2, 6, 7, 12, 24, 44, P.peoplePlaces(recipe).length]) {
    nearest = Math.min(nearest, watch(recipe, crowd(n), n > 60 ? 2 : 60).nearest);
  }
  ok(nearest >= 2 - 1e-6, `sin llegadas, dos personas a ${nearest.toFixed(2)} bloques: las zonas se tocan`);
  return `7 recetas, de 2 personas a todos los lugares llenos, 60 s: nunca a menos de ${nearest.toFixed(2)} bloques`;
});

// AC16: whoever has ground to walk on moves a block or more in any 5 s.
check("crew.moves", () => {
  const notes = [];
  for (const recipe of ROLES) for (const n of [1, 5, 12, 30]) {
    const { paths, standing } = watch(recipe, crowd(n), 40);
    let movers = 0;
    for (const { person: { id }, spots } of standing) {
      if (spots.length < 2) continue;
      movers++;
      const path = paths.get(id);
      for (let k = 0; k + 60 < path.length; k += 12) {
        const part = path.slice(k, k + 61);
        ok(part.some((p) => part.some((q) => far(p, q) >= 1 - 1e-6)), `${recipe.id} con ${n}: ${id} quieto 5 s`);
      }
    }
    ok(n > 12 || movers >= Math.ceil(n / 2), `${recipe.id} con ${n}: solo ${movers} caminan`);
    if (n === 12) notes.push(`${recipe.id} ${movers}/12`);
  }
  return `caminan ${notes.join(", ")}`;
});

// AC16: stopping is walking back to the place and sitting there, wherever it was.
check("crew.stops", () => {
  for (const recipe of ROLES) for (const n of [1, 5]) for (const at of [0.5, 3.1, 7.7, 13.3, 21.9]) for (const mark of ["done", "wait"]) {
    const { standing } = watch(recipe, crowd(n), 60, (isle, t) => {
      if (t >= at && isle.model.people[0].mark === "work") isle.model.people = [person("a0", mark), ...isle.model.people.slice(1)];
    });
    const who = standing.find((s) => s.person.id === "a0");
    ok(who.state === "sit" && !who.sample.moving && far(who.sample, who.seat) === 0 && who.sample.y === who.seat.y, `${recipe.id}: a0 no se sentó en su lugar`);
    ok(who.bang === (mark === "wait"), `«!» = ${who.bang} con ${mark}`);
  }
  return "140 paradas, a mitad de cualquier vuelta";
});

// AC14 and AC15 together: 5 arrive, one stops, another works again, 3 more arrive, then up to 30, in any order.
check("crew.same", () => {
  let nearest = Infinity;
  for (const recipe of ROLES) {
    const crews = P.createCrews(), steps = [
      [5, (p) => { p[1] = person("a1", "done"); }],
      [14, (p) => { p[3] = person("a3", "wait"); }],
      [20, (p) => { p[1] = person("a1"); }],
      [27.3, (p) => { p.push(...crowd(8).slice(5)); }],
      [31, (p) => { p.push(...crowd(13).slice(8)); }], // before everybody is back from the change of size
      [48, (p) => { p.push(...crowd(30).slice(13)); }],
      [80, (p) => { p.splice(6, 1); }],
      [82, (p) => { p.push(person("nueva")); }],
    ];
    const known = new Map();
    const { nearest: d, standing } = watch(recipe, crowd(5), 110, (isle, t) => {
      while (steps.length && t >= steps[0][0]) {
        const people = [...isle.model.people];
        steps.shift()[1](people);
        isle.model.people = people;
      }
      for (const [id, seat] of seats(crews.update([isle], 100 + t, true))) {
        ok((known.get(id) ?? seat) === seat, `${recipe.id}: ${id} cambió de ${known.get(id)} a ${seat}`);
        known.set(id, seat);
      }
    }, crews);
    nearest = Math.min(nearest, d);
    ok(standing.length === 30 && known.get("nueva") !== known.get("a6"), `${recipe.id}: la nueva tomó el lugar de una que se fue`);
    // the same agents, opened again
    const again = seats(P.createCrews().update([island(recipe, crowd(30))], 0, true));
    for (const [id, seat] of again) if (id !== "a6") ok(known.get(id) === seat, `${recipe.id}: al recargar, ${id} cambió de lugar`);
  }
  return `7 recetas, 31 llegadas; nunca a menos de ${nearest.toFixed(2)} bloques`;
});

check("crew.still", () => {
  const [recipe] = ROLES, crews = P.createCrews(), isle = island(recipe, crowd(8));
  crews.update([isle], 10, true);
  const still = [20, 21, 50].map((t) => JSON.stringify(crews.update([isle], t, false).map((s) => s.sample)));
  ok(new Set(still).size === 1, "sin animación se mueven");
  ok(crews.update([isle], 60, false).every((s) => far(s.sample, s.seat) === 0), "sin animación no están en su lugar");
  // opening the world twice at the same time shows the same
  const open = () => JSON.stringify(P.createCrews().update([island(recipe, crowd(8))], 45, true).map((s) => s.sample));
  ok(open() === open(), "al abrir a la misma hora, otra vista");
});

check("crew.main", () => {
  const crews = P.createCrews(), main = { ...island(MAIN, [person("main")], "main") };
  const spot = P.agentSpots(MAIN, 0).spots[0];
  const [one] = crews.update([main], 5, false);
  ok(one.sample.x === spot.x && one.sample.z === spot.z, "Main no está en su primer puesto");
  // the previews bring islands without persons: one stands there
  ok(crews.update([island(ROLES[0], [])], 5, true).length === 1, "una isla sin lista no muestra a nadie");
});

// AC15 with a crowd that lands at once on whoever is walking, alone or with a few.
check("crew.burst", () => {
  let nearest = Infinity, late = 0;
  for (const recipe of ROLES) for (const [first, then] of [[1, 30], [1, 45], [3, 40], [6, 49], [1, 100]]) for (const at of [2.5, 9, 17.3]) {
    const crews = P.createCrews();
    const { nearest: d, standing } = watch(recipe, crowd(first), 45, (isle, t) => {
      if (t < at) return;
      isle.model.people = crowd(then);
      if (crews.update([isle], 100 + t, true).length < Math.min(then, P.peoplePlaces(recipe).length)) late = Math.max(late, t - at);
    }, crews);
    nearest = Math.min(nearest, d);
    ok(standing.length === then, `${recipe.id}: de ${then} se ven ${standing.length}`);
  }
  ok(nearest >= 1 - 1e-6, `dos personas a ${nearest.toFixed(2)}`);
  return `nunca a menos de ${nearest.toFixed(2)} bloques; todas en la isla a los ${late.toFixed(1)} s`;
});

// More agents than places: who works or asks goes before who finished, and nobody that has a place loses it.
check("crew.full", () => {
  const [recipe, room] = ROLES.map((r) => [r, P.peoplePlaces(r).length]).sort((a, b) => a[1] - b[1])[0];
  const crews = P.createCrews(), look = (people) => seats(crews.update([island(recipe, people)], 10, true));
  const done = crowd(room + 10, "done"), all = [...done, person("obra"), person("pide", "wait")];
  const first = look(all);
  ok(first.size === room && first.has("obra") && first.has("pide"), `${first.size} de ${room}; trabaja ${first.has("obra")}, pide ${first.has("pide")}`);
  ok(crews.without("role:x", recipe, all.length) === 12 && crews.without("role:x", recipe, room) === 0, `${crews.without("role:x", recipe, all.length)} sin lugar`);
  const more = look([...all, person("otra")]);
  for (const [id, seat] of first) ok(more.get(id) === seat, `${id} perdió su lugar`);
  ok(!more.has("otra"), "la que llega le sacó el lugar a otra");
  // somebody leaves: the one that works takes it, before the ones that finished
  const after = look([...all.filter(({ id }) => id !== "a3"), person("otra")]);
  ok(after.get("otra") === first.get("a3") && after.size === room, `el lugar libre quedó para ${[...after].find(([, seat]) => seat === first.get("a3"))?.[0]}`);
  return `${recipe.id}: ${room} lugares para ${all.length}`;
});

// The places of an island in steps: no frame pays for all of them, and they are the same as worked out at once.
check("crew.steps", () => {
  const notes = [];
  for (const recipe of ROLES) {
    const twin = { ...recipe }, crews = P.createCrews(), isle = island(twin, crowd(5));
    P.agentSpots(twin); // at boot
    let steps = 0, longest = 0;
    for (;;) {
      const started = performance.now(), list = crews.update([isle], 10, true, 0);
      longest = Math.max(longest, performance.now() - started);
      ok(crews.pending() === (list.length === 0), `${recipe.id}: ${list.length} personas y pendiente ${crews.pending()}`);
      if (list.length) break;
      ok(crews.without("role:x", twin, 300) === null, "ya sabe cuántas entran");
      ok(++steps < 5000, `${recipe.id}: no termina`);
    }
    ok(steps >= 20, `${recipe.id}: ${steps} pasos`);
    ok(JSON.stringify(P.peoplePlaces(twin)) === JSON.stringify(P.peoplePlaces(recipe)), `${recipe.id}: otros lugares`);
    notes.push(`${recipe.id} ${steps}, hasta ${longest.toFixed(0)} ms`);
  }
  return notes.join("; ");
});

check("crew.overflow", () => {
  const [recipe] = ROLES.map((r) => [r, P.peoplePlaces(r).length]).sort((a, b) => a[1] - b[1])[0];
  const max = P.peoplePlaces(recipe).length;
  ok(P.createCrews().update([island(recipe, crowd(max + 20))], 5, true).length === max, "se dibujan más personas que lugares");
  return `${recipe.id}: ${max} cuerpos con ${max + 20} agentes`;
});

check("crew.ground", () => {
  // At coarser detail a person stands on what is drawn: over its cell, by less than a cube.
  for (const recipe of ROLES) for (const place of P.peoplePlaces(recipe)) {
    ok(P.coarseRaise(recipe, "near", place) === 0, "de cerca no pisa el suelo");
    for (const [level, size] of [["mid", 2], ["far", 4]]) {
      const raise = P.coarseRaise(recipe, level, place);
      ok(raise >= 0 && raise < size, `${recipe.id} ${level}: ${raise}`);
    }
  }
});

process.exit(failed ? 1 : 0);
