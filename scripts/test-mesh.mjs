#!/usr/bin/env node
// Fast Node tests of the cube mesher (ui/src/scene/voxel-mesh.ts), without a browser: faces, culling, liquids, the contact
// shadow and the shadow of the sun (ADR 0057), and the format and the limits of a mesh (ADR 0059), against the mesher of before
// (mesh-before.ts). Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-mesh.mjs        (or `npm run test:mesh` from ui/)
//   node scripts/test-mesh.mjs --parts=3        the same checks shared out among three runs at once
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { material as m, materialKind } from "../ui/src/scene/baked/grid.mjs";
import { changed, DAMAGE, meshBytes, SLOW, sumOf } from "./mesh-bytes.mjs";
import { check, checkLater, finish, inParts, loadGrid, loadScene, ok, random, rlePath, root, throwsWith } from "./scene-kit.mjs";

await inParts();

const scene = await loadScene({ "voxel-mesh.ts": "SUN, meshBlocks, meshGrid, meshIsland, meshRecipeData, packBlocks", "voxel-materials.ts": "voxelKinds",
  "voxel-mesh-batch.ts": "buildRoleBatch, isMeshBatch, meshTransferables", "voxel-recipes.ts": "recipeFromBlocks, recipeIds", "voxel-people.ts": "peoplePlaces, peopleZones, topAt",
  "voxel-agents.ts": "agentSpots, coarseRaise, walkableCells", "voxel-labels.ts": "outlineOf", "voxel-camera.ts": "hitIsland",
  "voxel-layout.ts": "covered, makeRoute", "voxel-buffers.ts": "freeBuffer, holdBuffer", "voxel-islands.ts": "DESIGN_KEEP_MS, islandMeshes",
  "voxel-mesh-source.ts": "createMeshSource, dropMeshes, hasMeshes, meshArrays", "voxel-columns.ts": "heightAt", "voxel-detail.ts": "drawnBox", "voxel-motion.ts": "WIND_AMPLITUDE",
  "voxel-vertex.ts": "CORNERS, FACES, FACE_WORDS, VERTEX_WORDS, VOXEL_VERTEX, facesOf, quadIndex, readCorners, readFace, trianglesOf",
  "../../../scripts/mesh-before.ts": "blocksOf, meshBlocks as blocksBefore, meshCoarse as coarseBefore, meshRecipeData as recipeBefore", three: "BoxGeometry, MeshBasicMaterial, Ray, Scene, Vector3" },
{ "import.meta.glob": "globalThis.roleAssets" });
const { SUN, voxelKinds } = scene;

const block = (x, y, z, kind = "slate") => ({ x, y, z, kind });
const faces = scene.facesOf;
/** Every face of a mesh, with its four vertices. */
const facesIn = (mesh) => Array.from({ length: faces(mesh) }, (_, i) => ({ ...scene.readFace(mesh, i), corners: scene.readCorners(mesh, i) }));
/** The light of every vertex: contact and missing sun. */
const lightsIn = (mesh) => facesIn(mesh).flatMap(({ corners }) => corners);

check("mesh.cube", () => {
  const { solid, liquid } = scene.meshBlocks([block(0, 0, 0)], voxelKinds);
  ok(faces(solid) === 6 && faces(liquid) === 0, `caras ${faces(solid)}/${faces(liquid)}`);
  ok(solid.vertices.length / scene.VERTEX_WORDS === 24, `vértices ${solid.vertices.length / scene.VERTEX_WORDS}`);
  ok(scene.trianglesOf(solid) === 12 && scene.quadIndex(faces(solid)).length === 36, `triángulos ${scene.trianglesOf(solid)}`);
  const lights = lightsIn(solid);
  ok(lights.length === 24 && lights.every(({ contact, dark }) => contact === 3 && dark === 0), `AO ${JSON.stringify(lights)}`);
});

// ADR 0057: an island gives up detail when its box is out of the frame, so nothing that is drawn of it, at any level, may stick out.
check("mesh.box", () => {
  const center = { x: 100, y: -3, z: -40 }, axes = ["x", "y", "z"];
  let least = Infinity, past = 0;
  for (const recipe of scene.buildRoleBatch(voxelKinds, loadGrid).recipes) {
    const [low, high] = scene.drawnBox({ center, recipe }), own = [recipe.halfX, recipe.top, recipe.halfZ], under = [-recipe.halfX, recipe.bottom, -recipe.halfZ];
    [recipe, ...recipe.detail].forEach((level, at) => {
      for (const { vertices } of [level.solid, level.liquid]) for (let i = 0; i < vertices.length; i++) {
        const k = i % scene.VERTEX_WORDS;
        if (k > 2) continue; // the first three numbers of a vertex are where it is, in half blocks (ADR 0059)
        const place = vertices[i] / 2, sway = k === 1 ? 0 : scene.WIND_AMPLITUDE, from = center[axes[k]] + place - sway, to = center[axes[k]] + place + sway;
        if (from < low[k] || to > high[k]) ok(false, `${recipe.id}, nivel ${at}: un vértice en ${axes[k]} = ${place} queda fuera de la caja`);
        least = Math.min(least, from - low[k], high[k] - to);
        past = Math.max(past, place - own[k], under[k] - place);
      }
    });
  }
  ok(past >= 3, `la prueba no aprieta: ningún nivel pasa el tamaño de su isla por más de ${past}`);
  return `los niveles pasan hasta ${past} bloques el tamaño de la isla; en la caja sobran ${least.toFixed(2)}`;
});

// ADR 0057: next to the same story without the trim, one island that has its detail back is whole at once and nobody else loses its fade; and the
// triangles never pass the budget, whatever it is and in the middle of the fades too.
check("mesh.fades", () => {
  const recipes = scene.buildRoleBatch(voxelKinds, loadGrid).recipes, next = random(577);
  let returns = 0, together = 0, cut = 0, tightest = 0, frames = 0;
  for (const tight of [false, true]) for (let story = 0; story < 30; story++) {
    const islands = new Map(Array.from({ length: 10 }, (_, i) => [`i${i}`, { model: { agentId: `i${i}` }, recipe: recipes[(i + story) % recipes.length], center: new scene.Vector3(i * 90, 0, 0) }]));
    const side = () => { const meshes = scene.islandMeshes(new scene.Scene(), { create: () => new scene.MeshBasicMaterial() }, () => {}); for (const recipe of recipes) meshes.describe(recipe); meshes.reconcile(islands); return meshes; };
    const mine = side(), plain = side(), trim = { limit: 460_000, out: new Set(), held: new Map() }, back = new Map();
    const sizes = [...islands].map(() => 0.7 + next() * 2);
    for (let k = 0, now = 1000; k < 200; k++, now += 17) {
      frames++;
      if (k % 11 === 0) sizes.forEach((_, i) => { if (next() < 0.4) sizes[i] = 0.7 + next() * 2; });
      if (k % 7 === 0) trim.out = new Set([...islands.keys()].filter(() => next() < 0.5));
      const budget = tight ? 200_000 + Math.floor(next() * 400_000) : 3_000_000, was = trim.held;
      const views = (more) => [...islands.keys()].map((id, i) => ({ id, hub: i === 1, shadow: i === 0, pixelsPerBlock: sizes[i], priority: i === 0 ? 2 : i === 2 ? 1 : 0, ...more }));
      mine.update(views({ trim }), now, true, budget);
      plain.update(views(), now, true, budget);
      for (const id of was.keys()) if (!trim.held.has(id)) { back.set(id, k); returns++; }
      const [a, b] = [mine.stats().details, plain.stats().details];
      if ([...back.values()].includes(k) && b.some(({ id, from }) => from && !back.has(id))) together++;
      // the triangles of what is up: both levels of a fade
      const up = a.reduce((sum, { id, level, from }) => { const { recipe } = islands.get(id), of = (step) => { const l = [recipe, ...recipe.detail][["near", "mid", "far"].indexOf(step)]; return scene.trianglesOf(l.solid) + scene.trianglesOf(l.liquid); }; return sum + of(level) + (from ? of(from) : 0); }, 0);
      ok(up === mine.triangles(), `historia ${story}, cuadro ${k}: dibuja ${up} y cuenta ${mine.triangles()}`);
      ok(up <= budget, `historia ${story}, cuadro ${k}: ${up} triángulos de ${budget}`);
      if (tight) { tightest = Math.max(tightest, up / budget); if (a.some(({ from }) => from)) cut++; continue; }
      a.forEach(({ id, level, from, blend }, i) => {
        const other = b[i];
        if (!trim.held.has(id)) ok(level === other.level, `historia ${story}, cuadro ${k}: ${id} en ${level}, sin el recorte ${other.level}`);
        if (back.get(id) === k) ok(from === null, `historia ${story}, cuadro ${k}: ${id} vuelve con un fundido desde ${from}`);
        // one that was never trimmed goes exactly as in the story without the trim
        if (!back.has(id) && !trim.held.has(id)) ok(from === other.from && blend === other.blend, `historia ${story}, cuadro ${k}: ${id} funde desde ${from} al ${blend.toFixed(2)}, sin el recorte desde ${other.from} al ${other.blend.toFixed(2)}`);
      });
    }
  }
  ok(returns > 200 && together > 50 && cut > 200 && tightest > 0.95, `la prueba no aprieta: ${returns} vueltas, ${together} con otra a medio fundir, ${cut} cuadros ajustados con fundido, hasta ${tightest.toFixed(2)} del presupuesto`);
  return `${frames} cuadros, ${returns} vueltas, ${together} con otra isla a medio fundir; con presupuestos ajustados, hasta el ${Math.round(tightest * 100)} %`;
});

check("mesh.cull", () => {
  const pair = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0)], voxelKinds).solid;
  ok(faces(pair) === 10, `2 vecinos: ${faces(pair)} caras`);
  const cube = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) cube.push(block(x, y, z));
  const solid = scene.meshBlocks(cube, voxelKinds).solid;
  ok(faces(solid) === 54, `3×3×3: ${faces(solid)} caras`);
  return "2 vecinos 10 caras, 3×3×3 54";
});

check("mesh.liquid", () => {
  const nextTo = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0, "water")], voxelKinds);
  ok(faces(nextTo.solid) === 6, `piedra junto al agua: ${faces(nextTo.solid)} caras (debe conservar la suya)`);
  ok(faces(nextTo.liquid) === 5, `agua junto a la piedra: ${faces(nextTo.liquid)} caras`);
  const pool = scene.meshBlocks([block(0, 0, 0, "water"), block(1, 0, 0, "water")], voxelKinds);
  ok(faces(pool.liquid) === 10, `agua con agua: ${faces(pool.liquid)} caras`);
  const facesOf = (mesh, kind) => facesIn(mesh).filter(({ layer }) => layer === voxelKinds.indexOf(kind)).length;
  for (const kind of ["slate", "water"]) {
    const mist = scene.meshBlocks([block(0, 0, 0, kind), block(1, 0, 0, "mistWater")], voxelKinds);
    const own = facesOf(kind === "water" ? mist.liquid : mist.solid, kind);
    ok(own === 6, `${kind} junto a mistWater: ${own} caras`);
  }
});

check("mesh.ao", () => {
  // The floor's top face: the 4 vertices of block (0,0,0) with normal +y at y = 0.5.
  const topLights = (blocks) => {
    const { solid } = scene.meshBlocks(blocks, voxelKinds);
    const lights = facesIn(solid).filter(({ x, y, z, ny }) => ny === 1 && x === 0 && y === 0.5 && z === 0)
      .flatMap(({ corners }) => corners.map(({ x, z, contact }) => ({ x, z, light: contact })));
    ok(lights.length === 4, `${lights.length} vértices en la cara superior`);
    return lights;
  };
  const wall = topLights([block(0, 0, 0), block(1, 1, 0)]);
  const count = (lights, value) => lights.filter(({ light }) => light === value).length;
  ok(count(wall, 2) === 2 && count(wall, 3) === 2, `pared: luces ${wall.map(({ light }) => light)}`);
  ok(wall.every(({ x, light }) => light === (x > 0 ? 2 : 3)), "la sombra no cae del lado de la pared");
  const corner = topLights([block(0, 0, 0), block(1, 1, 0), block(0, 1, 1)]);
  const inner = corner.find(({ x, z }) => x > 0 && z > 0);
  ok(inner.light === 0, `esquina: ${inner.light}`);
  return `pared ${wall.map(({ light }) => light).join(",")}, esquina 0`;
});

check("mesh.wind", () => {
  // Leaves sway away from what they touch: the block behind keeps the face they hide, and two leaves hide theirs.
  const against = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0, "leaves")], voxelKinds).solid;
  ok(faces(against) === 11, `piedra y hojas: ${faces(against)} caras`);
  const both = scene.meshBlocks([block(0, 0, 0, "leaves"), block(1, 0, 0, "blossom")], voxelKinds).solid;
  ok(faces(both) === 10, `hojas y flores: ${faces(both)} caras`);
});

/** Quarters of missing sun (0–4) at the vertices of the faces of one block that look to `normal`. */
const missing = ({ solid }, [bx, by, bz], normal) => {
  // The middle of a face is half a block from the middle of its block, along its normal.
  const out = facesIn(solid).filter(({ x, y, z, nx, ny, nz }) => nx === normal[0] && ny === normal[1] && nz === normal[2]
    && x - nx / 2 === bx && y - ny / 2 === by && z - nz / 2 === bz).flatMap(({ corners }) => corners.map(({ dark }) => dark));
  ok(out.length === 4, `${out.length} vértices en la cara`);
  return out;
};
check("mesh.sun", () => {
  const floor = [];
  for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) floor.push(block(x, 0, z));
  const roof = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) roof.push(block(x, 6, z));
  const top = [0, 1, 0], open = scene.meshBlocks(floor, voxelKinds);
  ok(lightsIn(open.solid).every(({ dark }) => dark === 0), "un piso solo tiene sombra");
  const covered = scene.meshBlocks([...floor, ...roof], voxelKinds);
  // The shadow falls away from the sun: 6 up is about 3.6 cells towards +x and 4.8 towards −z.
  const [dx, dz] = [-SUN.x / SUN.y * 6, -SUN.z / SUN.y * 6].map(Math.round);
  ok(missing(covered, [dx, 0, dz], top).every((v) => v === 4), `el centro de la sombra: ${missing(covered, [dx, 0, dz], top)}`);
  ok(missing(covered, [-dx - 2, 0, -dz - 2], top).every((v) => v === 0), "hay sombra del lado del sol");
  const levels = new Set(lightsIn(covered.solid).map(({ dark }) => dark));
  ok(levels.has(1) || levels.has(2) || levels.has(3), `borde sin degradé: ${[...levels]}`);
  // A step of one block gives shade too: the floor behind it misses the sun.
  const stepped = scene.meshBlocks([...floor, ...Array.from({ length: 9 }, (_, i) => block(i - 4, 1, 0))], voxelKinds);
  ok(missing(stepped, [0, 0, -1], top).every((v) => v >= 2), `detrás de un escalón: ${missing(stepped, [0, 0, -1], top)}`);
  ok(missing(stepped, [0, 0, 2], top).every((v) => v === 0), `delante de un escalón: ${missing(stepped, [0, 0, 2], top)}`);
  // Water lets the light through, and a face that looks away from the sun is not marked: its own angle darkens it.
  const wet = scene.meshBlocks([...floor, ...roof.map((b) => ({ ...b, kind: "water" }))], voxelKinds);
  ok(lightsIn(wet.solid).every(({ dark }) => dark === 0), "el agua da sombra");
  ok(missing(covered, [0, 6, 0], [0, -1, 0]).every((v) => v === 0), "la cara de abajo lleva sombra del sol");
  // The contact light does not change with it, and the same blocks give the same mesh.
  const contacts = (mesh) => facesIn(mesh).filter(({ x, y, z, ny }) => ny === 1 && y === 0.5 && Math.abs(x) < 12 && Math.abs(z) < 12).flatMap(({ corners }) => corners.map(({ contact }) => contact)).join();
  ok(contacts(covered.solid) === contacts(open.solid), "la sombra cambió la luz de contacto");
  const again = scene.meshBlocks([...floor, ...roof], voxelKinds);
  ok(Buffer.from(again.solid.vertices.buffer).equals(Buffer.from(covered.solid.vertices.buffer)), "dos mallas distintas");
  return `sombra corrida ${dx},${dz}; niveles ${[...levels].sort().join(",")}`;
});

check("mesh.pack", () => {
  // One byte each number while the island fits in −128 to 127, two in one that does not, and the last value of each side
  const narrow = [[-80, -80, -80], [79, 79, 79], [80, 80, 80], [-128, -128, -128], [127, 127, 127], [-1, 0, -127]];
  const edges = [[128, 0, 0], [0, 128, 0], [0, 0, 128], [-129, 0, 0], [0, -129, 0], [0, 0, -129], [256, 0, 0], [-16000, -16000, -16000], [16000, 16000, 16000]];
  const same = (packed, list) => packed.join() === list.map((at) => [...at, 1].join()).join();
  const packed = scene.packBlocks(narrow.map((at) => block(...at)));
  ok(packed.BYTES_PER_ELEMENT === 1 && same(packed, narrow), `guardado: ${packed.join()}`);
  for (const at of edges) {
    const wide = scene.packBlocks([...narrow, at].map((one) => block(...one)));
    ok(wide.BYTES_PER_ELEMENT === 2 && same(wide, [...narrow, at]), `guardado con (${at}): ${wide.join()}`);
  }
  const floor = [];
  for (let x = -80; x < 80; x++) for (let z = -80; z < 80; z++) floor.push(block(x, 0, z));
  const island = scene.meshRecipeData(scene.recipeFromBlocks("refugio", floor), voxelKinds);
  ok(island.blocks.length === 160 * 160 * 4 && island.blocks.BYTES_PER_ELEMENT === 1 && Math.min(...island.blocks) === -80 && island.halfX === 80.5, "la isla de 160 de lado");
  // the corners of the last blocks are where they have to be, on every side
  for (const at of [[16000, 0, 0], [0, 16000, 0], [0, 0, 16000], [-16000, 0, 0], [0, -16000, 0], [0, 0, -16000]]) {
    const { solid } = scene.meshBlocks([{ ...block(...at), size: 127 }], voxelKinds);
    for (let axis = 0; axis < 3; axis++) {
      const all = lightsIn(solid).map((c) => [c.x, c.y, c.z][axis]);
      ok(Math.min(...all) === at[axis] - 63.5 && Math.max(...all) === at[axis] + 63.5, `las esquinas de (${at}): ${Math.min(...all)} a ${Math.max(...all)}`);
    }
  }
  const wrong = [[16001, 0, 0], [0, 16001, 0], [0, 0, 16001], [-16001, 0, 0], [0, -16001, 0], [0, 0, -16001], [0.5, 0, 0], [0, -0.5, 0], [65536, 0, 0], [NaN, 0, 0], [Infinity, 0, 0]];
  const says = ({ x, y, z, kind, size = 1 }) => `El bloque (${x}, ${y}, ${z}) de ${kind}, de tamaño ${size}, no entra en los datos de la isla: son números enteros, de −16000 a 16000 y el tamaño de 1 a 127`;
  for (const at of wrong) {
    throwsWith(() => scene.packBlocks([block(0, 0, 0), block(...at)]), says(block(...at)));
    // and through the whole way of an island: nothing is cut on the way
    if (at.every(Number.isInteger)) throwsWith(() => scene.meshRecipeData(scene.recipeFromBlocks("refugio", [block(0, 0, 0), block(...at)]), voxelKinds), says(block(...at)));
  }
  const sizes = [0.5, 0, -1, 128];
  for (const size of sizes) throwsWith(() => scene.packBlocks([{ ...block(1, 2, 3), size }]), says({ ...block(1, 2, 3), size }));
  // and a baked grid, that is not a list of blocks
  const far = { seed: 1, width: 2, height: 1, depth: 1, minX: 16000, minY: 0, minZ: 0, cells: Uint8Array.of(1, 1) };
  throwsWith(() => scene.meshIsland("refugio", far, voxelKinds), "La grilla va de (16000, 0, 0) a (16001, 0, 0) y no entra en los datos de la isla: llegan de −16000 a 16000");
  const last = scene.meshIsland("refugio", { ...far, minX: 15999 }, voxelKinds);
  ok(last.blocks.join() === "15999,0,0,1,16000,0,0,1", `guardado: ${last.blocks.join()}`);
  return `1 byte de −128 a 127, 2 hasta ±16000, una isla de 160 de lado, ${wrong.length + sizes.length + 1} que no entran avisan`;
});

check("mesh.pack-same", () => {
  // Click, persons, floor, signs, bridges and what hides what, with the bytes and with the numbers of before (64 bits each)
  const { recipes } = scene.buildRoleBatch(voxelKinds, loadGrid), center = new scene.Vector3(), next = random(61);
  ok(recipes.length === 9, `${recipes.length} diseños`);
  let clicks = 0, hits = 0, bytes = 0;
  const seen = (recipe) => {
    const out = {}, places = scene.peoplePlaces(recipe);
    out.lugares = places;
    out.zonas = [6, 24].map((size) => scene.peopleZones(recipe, size).map((zone) => [...zone.keys()]));
    out.suelo = Array.from({ length: 161 * 161 }, (_, i) => scene.topAt(recipe, i % 161 - 80, Math.floor(i / 161) - 80));
    out.caminos = [[...scene.walkableCells(recipe)], scene.agentSpots(recipe)];
    const { points, parts } = scene.outlineOf(recipe.blocks);
    out.contorno = [points, ...parts].map((list) => [...list]);
    return out;
  };
  const route = (recipe, x, z) => scene.makeRoute({ model: { agentId: "a" }, center, recipe }, { model: { agentId: "b" }, center: new scene.Vector3(x, 0, z), recipe }).points;
  for (const recipe of recipes) {
    const wide = Float64Array.from(scene.recipeFromBlocks(recipe.id, scene.blocksOf(loadGrid(recipe.id))).blocks.flatMap(({ x, y, z, size = 1 }) => [x, y, z, size]));
    const before = { ...recipe, blocks: wide };
    ok(wide.length === recipe.blocks.length && wide.every((v, i) => v === recipe.blocks[i]), `${recipe.id}: cambió un bloque`);
    bytes += recipe.blocks.byteLength;
    const [a, b] = [seen(recipe), seen(before)];
    for (const key of Object.keys(a)) ok(JSON.stringify(a[key]) === JSON.stringify(b[key]), `${recipe.id}: cambió ${key}`);
    for (const [x, z] of [[150, 20], [-90, 130], [-40, -160]]) ok(JSON.stringify(route(recipe, x, z)) === JSON.stringify(route(before, x, z)), `${recipe.id}: cambió un puente`);
    const other = new scene.Vector3(30, 0, 40);
    ok(scene.covered({ center, recipe }, { center: other, recipe }) === scene.covered({ center, recipe: before }, { center: other, recipe: before }), `${recipe.id}: cambió lo que tapa`);
    for (let i = 0; i < 40; i++) {
      const from = new scene.Vector3((next() - 0.5) * 200, 60 + next() * 100, 120 + next() * 60), to = new scene.Vector3((next() - 0.5) * 2 * recipe.halfX, (next() - 0.5) * 30, (next() - 0.5) * 2 * recipe.halfZ);
      const ray = new scene.Ray(from, to.sub(from).normalize()), cut = i % 4 ? recipe.top : 0;
      const [now, was] = [recipe, before].map((r) => scene.hitIsland(ray, { center, recipe: r }, Infinity, cut));
      ok(now === was, `${recipe.id}: un clic dio ${now} y antes ${was}`);
      clicks++;
      if (now < Infinity) hits++;
    }
  }
  ok(hits > clicks / 3 && hits < clicks, `${hits} de ${clicks} clics dieron en una isla: no prueban nada`);
  return `9 diseños: personas, suelo, caminos, carteles, puentes y ${clicks} clics (${hits} en una isla) iguales; ${(bytes / 1048576).toFixed(1)} MB en vez de ${(bytes / 131072).toFixed(1)}`;
});

const bytesOf = (array) => Buffer.from(array.buffer, array.byteOffset, array.byteLength);
/**
 * A scene with a card of its own, that does what three does with the buffers: one goes up the first time it is drawn, with what the
 * page has then, and leaves with the first geometry that is disposed with it. `asked`: the designs it is waiting for.
 */
const world = (code = scene) => {
  const asked = [], surfaces = { create: () => new scene.MeshBasicMaterial(), dispose() {} }, stage = new code.Scene(), meshes = code.islandMeshes(stage, surfaces, (id) => asked.push(id));
  let card = new Map(), indexes = new Map(), seen = new Set();
  const parts = (geometry) => new Set(Object.values(geometry.attributes).map((attribute) => attribute.data ?? attribute));
  const up = (where, data) => {
    if (where.has(data)) return;
    ok(data.array.length, "se dibuja con un buffer que ya no está en ningún lado");
    where.set(data, Buffer.from(bytesOf(data.array)));
    data.onUploadCallback();
  };
  const render = (stage) => {
    const { geometry } = stage.children[0], { count } = geometry.drawRange;
    if (!seen.has(geometry)) {
      seen.add(geometry);
      const gone = () => {
        geometry.removeEventListener("dispose", gone);
        seen.delete(geometry);
        for (const data of parts(geometry)) card.delete(data);
        if (geometry.index) indexes.delete(geometry.index);
      };
      geometry.addEventListener("dispose", gone);
    }
    for (const data of parts(geometry)) up(card, data);
    if (geometry.index) up(indexes, geometry.index);
    ok(count === 3, `una subida dibuja ${count} vértices`);
  };
  const frame = (budget = 1) => meshes.stage(budget, { render, compile: () => null });
  return { asked, meshes, frame, scene: stage, give: (data) => up(data.isInterleavedBuffer ? card : indexes, data), sent: (data) => card.get(data), all() { while (meshes.stageStats().pending) frame(); },
    lose() { card = new Map(); indexes = new Map(); seen = new Set(); meshes.restore(() => {}); },
    card: () => [...card].filter(([data]) => data.isInterleavedBuffer).map(([, bytes]) => bytes), indexes: () => [...indexes.values()] };
};

// ADR 0061: the bytes of a mesh go at once and never before the last one that needs them. The card here is a list of what it
// was given; what it ends up with has to be the mesh, whatever happens on the way, with and without `ArrayBuffer.transfer`.
check("mesh.free", () => {
  const { transfer } = ArrayBuffer.prototype, notes = [];
  ok(transfer, "este Node no tiene ArrayBuffer.transfer: la prueba no prueba nada");
  const fresh = (id) => scene.buildRoleBatch(voxelKinds, loadGrid, [id]).recipes[0];
    const wanted = scene.meshArrays(fresh("refugio")).map((array) => Buffer.from(bytesOf(array)));
  const total = wanted.reduce((sum, { length }) => sum + length, 0), left = (list) => list.reduce((sum, { byteLength }) => sum + byteLength, 0);
  const island = (recipe) => new Map([["a", { model: { agentId: "a" }, recipe, center: new scene.Vector3() }]]);
  /** The card has every array of the mesh, whole, `times` times. */
  const whole = (given, where, times = 1) => {
    const count = (list) => list.filter(({ length }) => length).map((b) => b.toString("base64")).sort();
    ok(count(given).join() === count(Array(times).fill(wanted).flat()).join(), `${where}: en la placa hay ${given.length} bloques que no son los de la malla`);
  };
  const { solid } = fresh("refugio"), wantedIndex = Buffer.from(scene.quadIndex(scene.facesOf(solid)).buffer);
  /** And one index, whole, for all of them. */
  const indexed = (w, where) => ok(w.indexes().length === 1 && w.indexes()[0].equals(wantedIndex), `${where}: hay ${w.indexes().length} índices en la placa`);
  for (const engine of ["con transfer", "sin transfer"]) {
    const instant = engine === "con transfer";
    if (!instant) delete ArrayBuffer.prototype.transfer;
    try {
      const gone = (buffers, where) => ok(left(buffers) === (instant ? 0 : total), `${engine}, ${where}: quedan ${left(buffers)} bytes de ${total}`);
      const buffersOf = (recipe) => [...new Set(scene.meshArrays(recipe).map(({ buffer }) => buffer))];
      { // two designs with the same arrays: the first one is all up and the other one has not started
        const w = world(), one = fresh("refugio"), buffers = buffersOf(one), two = { ...one, id: "taller" };
        for (const recipe of [one, two]) { w.meshes.describe(recipe); w.meshes.load(recipe); }
        const half = w.meshes.stageStats().pending / 2;
        while (w.meshes.stageStats().pending > half) w.frame();
        ok(left(buffers) === total, `${engine}: a mitad de camino se soltaron ${total - left(buffers)} bytes que otra geometría necesitaba`);
        w.all();
        whole(w.card(), `${engine}, dos geometrías`, 2);
        indexed(w, `${engine}, dos geometrías`);
        gone(buffers, "dos geometrías");
      }
      { // two views of one buffer: the bytes go with the last one
        const buffer = new ArrayBuffer(16), [a, b] = [new Uint8Array(buffer, 0, 8), new Uint8Array(buffer, 8, 8).fill(7)];
        [a, b].forEach(scene.holdBuffer);
        scene.freeBuffer(a);
        ok(b.length === 8 && b[7] === 7, `${engine}: se soltó un bloque que otro usaba`);
        scene.freeBuffer(b);
        scene.freeBuffer(b);
        ok(buffer.byteLength === (instant ? 0 : 16), `${engine}: quedan ${buffer.byteLength} bytes del bloque compartido`);
      }
      { // the boot: the page still needs the vertices, the context goes with a part of them on the card, and only then they are dropped
        const w = world(), recipe = fresh("refugio"), buffers = buffersOf(recipe);
        scene.meshArrays(recipe).forEach(scene.holdBuffer);
        w.meshes.describe(recipe);
        w.meshes.reconcile(island(recipe));
        w.meshes.load(recipe);
        for (let i = 0; i < 6; i++) w.frame();
        ok(w.card().length > 1 && w.meshes.stageStats().pending > 1, "no se perdió a mitad de la carga");
        ok(left(buffers) === total, `${engine}: se soltaron vértices que el arranque todavía usa`);
        w.lose();
        ok(w.asked.at(-1) === "refugio" && scene.hasMeshes(recipe), `${engine}: no volvió a pedir el diseño`);
        w.meshes.load(recipe);
        w.frame();
        scene.dropMeshes(recipe); // in the middle of the second load
        w.all();
        whole(w.card(), `${engine}, contexto perdido`);
        indexed(w, `${engine}, contexto perdido`);
        gone(buffers, "contexto perdido");
        // nobody uses it for a minute, its bytes are gone, and the island comes back
        w.meshes.reconcile(new Map());
        w.meshes.sweep(1);
        w.meshes.sweep(2 + scene.DESIGN_KEEP_MS);
        ok(!w.meshes.stageStats().designs.length, `${engine}: el diseño sigue en la placa`);
        const asked = w.asked.length, again = fresh("refugio"), next = buffersOf(again);
        ok(!w.card().length, `${engine}: quedaron ${w.card().length} buffers del diseño que se fue`);
        w.meshes.reconcile(island(recipe));
        ok(w.asked.length === asked + 1 && !scene.hasMeshes(recipe), `${engine}: la isla volvió y nadie pidió su malla`);
        w.meshes.load(again);
        w.all();
        while (w.meshes.pending()) w.frame();
        whole(w.card(), `${engine}, la isla que vuelve`);
        indexed(w, `${engine}, la isla que vuelve`);
        gone(next, "la isla que vuelve");
        ok(w.meshes.ready("a"), `${engine}: la isla no volvió a la escena`);
      }
      for (const frames of [0, 1, 4, 8]) { // the context goes with that much on the card and the page keeps nothing of the rest: nobody will send it
        const w = world(), recipe = fresh("refugio"), buffers = buffersOf(recipe), where = `el contexto se va a los ${frames} cuadros`, native = ArrayBuffer.prototype.transfer;
        let freed = 0;
        if (instant) ArrayBuffer.prototype.transfer = function (...args) { freed += this.byteLength; return transfer.apply(this, args); };
        try {
          w.meshes.describe(recipe);
          w.meshes.reconcile(island(recipe));
          w.meshes.load(recipe);
          for (let i = 0; i < frames; i++) w.frame();
          w.lose();
          gone(buffers, where);
          ok(!instant || freed === total + wantedIndex.length, `${where}: se soltaron ${freed} bytes y son ${total} de la malla y ${wantedIndex.length} del índice`);
          const again = fresh("refugio");
          w.meshes.load(again);
          w.all();
          whole(w.card(), `${engine}, ${where}`);
          indexed(w, `${engine}, ${where}`);
          gone(buffersOf(again), `${where}, la que vuelve`);
        } finally {
          if (instant) ArrayBuffer.prototype.transfer = native;
        }
      }
      notes.push(`${engine}: quedan ${instant ? 0 : total} bytes`);
    } finally {
      if (!instant) Object.defineProperty(ArrayBuffer.prototype, "transfer", { value: transfer, writable: true, configurable: true });
    }
  }
  return `refugio, ${total} bytes; ${notes.join(", ")}; la placa recibe lo mismo`;
});

// --- ADR 0059: the format of a vertex, and the same picture as the mesher of before (mesh-before.ts) ---

/** `readVoxel` of the shader, run here: it is what the card does with the numbers of a vertex. */
const shaderReads = (() => {
  const js = scene.VOXEL_VERTEX.replace(/\/\/.*$/gm, "").replace("attribute vec4 voxelData;", "").replace(/^\s*vec[234] (\w+);/gm, "let $1;")
    .replace("vec3 localCubePoint(vec3 normal, vec2 uv)", "function localCubePoint(normal, uv)").replace("vec2 face = uv - 0.5;", "const face = vec2(uv.x - 0.5, uv.y - 0.5);")
    .replace("void readVoxel()", "function readVoxel(position, voxelData)").replace("position * 0.5", "vec3(position.x * 0.5, position.y * 0.5, position.z * 0.5)")
    .replace(/\b(?:int|float) (\w+) =/g, "const $1 =").replace(/\bint\(/g, "Math.trunc(").replace(/\bfloat\(/g, "Number(");
  ok(!/\b(?:float|int|void|vec[234] \w)/.test(js), `queda GLSL sin traducir: ${js}`);
  const vectors = ["vec2", "vec3", "vec4"].map((name, i) => `const ${name} = (...n) => { if (n.length !== ${i + 2}) throw new Error("${name}"); const [x, y, z, w] = n; return { x, y, z, w }; };`).join("\n");
  return new Function(`${vectors}\n${js}\nreturn (position, data) => { readVoxel(position, data); return { position: voxelPosition, normal: voxelNormal, uv: voxelCorner, surface: voxelSurface, light: voxelLight }; };`)();
})();
/** The vertex `v` of a mesh as the shader has it: `position` are the first numbers and `voxelData` the last four. */
const vertexOf = ({ vertices }, v) => {
  const [x, y, z, ...rest] = vertices.subarray(v * scene.VERTEX_WORDS, (v + 1) * scene.VERTEX_WORDS);
  return shaderReads({ x, y, z }, { x: z, y: rest[0], z: rest[1], w: rest[2] });
};

// per corner: x, y, z, u, v, layer, shade, height in the block, size, contact and missing sun; then the cut and the turn of the face, and
// for the corner only one of the triangles has, how high is the last vertex of that triangle: the card takes the tile from it
const NUMBERS = 14;
/** Each face of a mesh by its middle and where it looks → everything the picture depends on, corner by corner in the order of a BoxGeometry. */
function facesByPlace(count, vertex, triangles) {
  const out = new Map(), corners = new Float64Array(4 * NUMBERS);
  for (let i = 0; i < count; i++) {
    let x = 0, y = 0, z = 0, normal;
    const order = [];
    for (let k = 0; k < 4; k++) {
      const { position, normal: n, uv, surface, light } = vertex(4 * i + k), corner = uv.x + 2 * (1 - uv.y);
      order.push(corner);
      corners.set([position.x, position.y, position.z, uv.x, uv.y, surface.x, surface.y, surface.z, surface.w, light.x, light.y], corner * NUMBERS);
      x += position.x / 4; y += position.y / 4; z += position.z / 4;
      ok(!normal || (normal.x === n.x && normal.y === n.y && normal.z === n.z), "una cara con dos normales");
      normal = n;
    }
    ok([...order].sort().join() === "0,1,2,3", `una cara con las esquinas ${order}`);
    // The two corners both triangles have, and to which side each triangle turns: the card does not draw the one that turns its back.
    const [one, two] = [0, 3].map((from) => [0, 1, 2].map((k) => order[triangles(i, from + k)]));
    const cut = one.filter((corner) => two.includes(corner)).sort().join(""), turn = [one, two].map((triangle) => {
      const [a, b, c] = triangle.map((corner) => corners.subarray(corner * NUMBERS, corner * NUMBERS + 3)), u = b.map((v, k) => v - a[k]), w = c.map((v, k) => v - a[k]);
      return Math.sign((u[1] * w[2] - u[2] * w[1]) * normal.x + (u[2] * w[0] - u[0] * w[2]) * normal.y + (u[0] * w[1] - u[1] * w[0]) * normal.z);
    });
    corners[13] = corners[NUMBERS + 13] = corners[2 * NUMBERS + 13] = corners[3 * NUMBERS + 13] = 0;
    for (const triangle of [one, two]) corners[triangle.find((corner) => !cut.includes(corner)) * NUMBERS + 13] = triangle[2] < 2 ? 1 : 2;
    corners[11] = Number(cut);
    corners[12] = turn[0] + 2 * turn[1];
    const key = `${x},${y},${z},${normal.x},${normal.y},${normal.z}`;
    ok(!out.has(key), `dos caras en ${key}`);
    out.set(key, Float32Array.from(corners));
  }
  return out;
}
const index = scene.quadIndex(120_000);
const facesNow = (mesh) => facesByPlace(faces(mesh), (v) => vertexOf(mesh, v), (i, k) => index[6 * i + k] - 4 * i);
const facesBefore = ({ positions: p, normals: n, uvs, surfaces: s, occlusion, indices }) => facesByPlace(indices.length / 6, (v) => ({
  position: { x: p[v * 3], y: p[v * 3 + 1], z: p[v * 3 + 2] }, normal: { x: n[v * 3], y: n[v * 3 + 1], z: n[v * 3 + 2] }, uv: { x: uvs[v * 2], y: uvs[v * 2 + 1] },
  surface: { x: s[v * 4], y: s[v * 4 + 1], z: s[v * 4 + 2], w: s[v * 4 + 3] }, light: { x: occlusion[v] & 3, y: occlusion[v] >> 2 },
}), (i, k) => indices[6 * i + k] - 4 * i);
const WHAT = ["x", "y", "z", "u", "v", "material", "tono", "alto en el bloque", "tamaño", "luz de contacto", "sol", "diagonal", "vuelta", "último vértice"];
/** What differs between two meshes, face by face: the faces only one has, and the numbers that are not the same. */
function differences(now, before) {
  const out = [];
  for (const [key, was] of before) {
    const is = now.get(key);
    if (!is) { out.push(`falta la cara ${key}`); continue; }
    const at = was.findIndex((value, i) => value !== is[i]);
    if (at >= 0) out.push(`${WHAT[at % NUMBERS]} de ${key}: ${is[at]} y antes ${was[at]}`);
  }
  for (const key of now.keys()) if (!before.has(key)) out.push(`sobra la cara ${key}`);
  return out;
}
const levelsOf = ({ solid, liquid, detail }) => [{ solid, liquid }, ...detail].flatMap((level, i) => ["solid", "liquid"].map((part) => [`${["cerca", "medio", "lejos"][i]} ${part === "solid" ? "sólido" : "líquido"}`, level[part]]));
/** Compares an island with the one of before in the three levels, solid and liquid. The number of faces it has. */
function sameIsland(name, now, before) {
  let count = 0;
  const old = levelsOf(before);
  levelsOf(now).forEach(([level, mesh], i) => {
    const found = differences(facesNow(mesh), facesBefore(old[i][1]));
    ok(!found.length, `${name}, ${level}: ${found.length} diferencias; ${found.slice(0, 3).join("; ")}`);
    ok(scene.trianglesOf(mesh) === old[i][1].indices.length / 3, `${name}, ${level}: ${scene.trianglesOf(mesh)} triángulos y antes ${old[i][1].indices.length / 3}`);
    ok([...mesh.middle].join() === [...old[i][1].middle].join(), `${name}, ${level}: el medio es ${mesh.middle} y antes ${old[i][1].middle}`);
    count += faces(mesh);
  });
  for (const key of ["id", "radius", "top", "bottom", "halfX", "halfZ", "terraceStart", "terraceEnd"]) ok(now[key] === before[key], `${name}: ${key} es ${now[key]} y antes ${before[key]}`);
  ok(now.blocks.length === before.blocks.length && now.blocks.every((value, i) => value === before.blocks[i]), `${name}: cambió un bloque`);
  return count;
}
const beforeOf = (id, grid) => scene.recipeBefore(scene.recipeFromBlocks(id, scene.blocksOf(grid)), voxelKinds);
const bytesBefore = (recipe) => levelsOf(recipe).reduce((sum, [, mesh]) => sum + ["positions", "normals", "uvs", "surfaces", "occlusion", "indices"].reduce((n, name) => n + mesh[name].byteLength, 0), 0);
const baked = scene.recipeIds.map((id) => ({ id, grid: loadGrid(id) }));

check("mesh.format", () => {
  // The corners are the ones of three's cube, in its order, and the shader gets back every number that was written.
  const cube = new scene.BoxGeometry(1, 1, 1), at = (name, v) => [...cube.getAttribute(name).array.slice(v * cube.getAttribute(name).itemSize, (v + 1) * cube.getAttribute(name).itemSize)];
  const { solid } = scene.meshBlocks([{ ...block(0, 0, 0, "blossom"), shade: 0.85, size: 3 }], voxelKinds);
  ok(faces(solid) === 6, `${faces(solid)} caras`);
  for (let v = 0; v < 24; v++) {
    const { position: p, normal: n, uv, surface, light } = vertexOf(solid, v), from = 4 * (v >> 2) + uv.x + 2 * (1 - uv.y);
    ok([p.x, p.y, p.z].every((value, i) => value === 3 * at("position", from)[i]) && [n.x, n.y, n.z].every((value, i) => value === at("normal", from)[i]) && uv.x === at("uv", from)[0] && uv.y === at("uv", from)[1],
      `el vértice ${v} no es el ${from} del cubo`);
    ok(surface.x === voxelKinds.indexOf("blossom") && Math.abs(surface.y - 0.85) < 1e-6 && surface.z === at("position", from)[1] && surface.w === 3 && light.x === 3 && light.y === 0, `el vértice ${v}: ${JSON.stringify({ surface, light })}`);
  }
  ok(vertexOf(scene.meshBlocks([block(0, 0, 0)], voxelKinds).solid, 0).surface.y === 1, "el tono normal no es 1 exacto");
  throwsWith(() => scene.meshBlocks([{ ...block(0, 0, 0), shade: 9 }], voxelKinds), "El tono 9 no entra en los datos de la isla");
  return `${scene.VERTEX_WORDS * 2} bytes; el shader lee los 24 vértices del cubo de three`;
});

// What the nine designs weigh with this mesher and with the one of before. The first check that needs one works it out, so each check
// can be done without the others (`--parts`).
const weights = { now: new Map(), before: new Map() };
const weigh = (when, id, recipe) => { weights[when].set(id, when === "now" ? { bytes: levelsOf(recipe).reduce((sum, [, { vertices }]) => sum + vertices.byteLength, 0), vertices: levelsOf(recipe).reduce((sum, [, mesh]) => sum + 4 * faces(mesh), 0) } : { bytes: bytesBefore(recipe) }); };
const total = (when, what = "bytes") => baked.reduce((sum, { id, grid }) => {
  if (!weights[when].has(id)) weigh(when, id, when === "now" ? scene.meshIsland(id, grid, voxelKinds) : beforeOf(id, grid));
  return sum + weights[when].get(id)[what];
}, 0);
check("mesh.same", () => {
  let count = 0;
  for (const { id, grid } of baked) {
    const now = scene.meshIsland(id, grid, voxelKinds), before = beforeOf(id, grid);
    count += sameIsland(id, now, before);
    const { levels, tris, bytes } = scene.meshGrid(grid, voxelKinds);
    ok(levels.length === 3 && bytes === scene.meshArrays(now).reduce((sum, { byteLength }) => sum + byteLength, 0), `${id}: meshGrid dice ${bytes} bytes`);
    const was = [before, ...before.detail].map(({ solid, liquid }) => (solid.indices.length + liquid.indices.length) / 3);
    ok(tris.join() === was.join(), `${id}: triángulos por nivel ${tris} y antes ${was}`);
    weigh("now", id, now);
    weigh("before", id, before);
  }
  return `9 diseños, 3 niveles, sólido y líquido: ${count} caras iguales, con su material, luces, sol, tono, tamaño, diagonal y viento`;
});

check("mesh.same-list", () => {
  // Small grids of every material, air among them, crowded and sparse; and lists of blocks with sizes and shades of their own.
  const next = random(59), codes = materialKind.length, wet = [m.water, m.foam, m.mistWater, m.mistBlend, m.mistTail], leafy = [m.leaves, m.cherry, m.blossom, m.goldleaf, m.orangeleaf, m.wheat, m.flowers, m.hedge];
  const used = new Set();
  let count = 0;
  for (let round = 0; round < 240; round++) {
    const [width, height, depth] = [0, 0, 0].map(() => 1 + Math.floor(next() * 11)), min = () => -Math.floor(next() * 14) + 3, few = next(), some = round % 3;
    const cells = Uint8Array.from({ length: width * height * depth }, () => {
      if (next() < few) return 0;
      const pool = some === 1 ? wet : some === 2 && next() < 0.6 ? leafy : null;
      return pool ? pool[Math.floor(next() * pool.length)] : 1 + Math.floor(next() * (codes - 1));
    });
    if (!cells.some(Boolean)) cells[0] = 1;
    cells.forEach((code) => used.add(code));
    const grid = { seed: round, width, height, depth, minX: min(), minY: min(), minZ: min(), cells };
    count += sameIsland(`grilla ${round}`, scene.meshIsland("refugio", grid, voxelKinds), beforeOf("refugio", grid));
  }
  ok(used.size === codes, `solo ${used.size} de ${codes} materiales`);
  let sized = 0;
  for (let round = 0; round < 60; round++) {
    const cells = new Map();
    for (let i = 0; i < 60; i++) {
      const [x, y, z] = [0, 0, 0].map(() => Math.floor(next() * 7) - 3), kind = voxelKinds[Math.floor(next() * voxelKinds.length)];
      const one = { ...block(x, y, z, kind), ...next() < 0.3 && { shade: [0.78, 0.79, 0.85, 1][Math.floor(next() * 4)] }, ...next() < 0.2 && { size: 1 + Math.floor(next() * 4) } };
      sized += Number("size" in one);
      cells.set(`${x},${y},${z}`, one);
    }
    const list = () => scene.recipeFromBlocks("refugio", [...cells.values()].map((one) => ({ ...one })));
    // two blocks of a size of their own can have a face in the same place: only the ones of the grid are looked up by place
    const alone = new Map([...cells].filter(([, one]) => !("size" in one) || one.size === 1)), narrow = () => scene.recipeFromBlocks("refugio", [...alone.values()].map((one) => ({ ...one })));
    const [now, before] = [scene.meshRecipeData(list(), voxelKinds), scene.recipeBefore(list(), voxelKinds)];
    const all = (mesh, one) => Array.from({ length: one(mesh) }, (_, i) => i);
    const tell = (mesh) => all(mesh, faces).map((i) => { const f = scene.readFace(mesh, i); return [f.x, f.y, f.z, f.nx, f.ny, f.nz, f.layer, f.size, Math.fround(f.shade)].join(); }).sort().join(";");
    const told = ({ positions: p, normals: n, surfaces: s, indices }) => all(null, () => indices.length / 6).map((i) => [...[0, 1, 2].map((a) => (p[i * 12 + a] + p[i * 12 + 9 + a]) / 2), ...n.slice(i * 12, i * 12 + 3), s[i * 16], s[i * 16 + 3], s[i * 16 + 1]].join()).sort().join(";");
    for (const part of ["solid", "liquid"]) ok(tell(now[part]) === told(before[part]), `lista ${round}: ${part} distinto`);
    count += sameIsland(`lista ${round}`, scene.meshRecipeData(narrow(), voxelKinds), scene.recipeBefore(narrow(), voxelKinds));
  }
  return `240 grillas con los ${codes} códigos y 60 listas con ${sized} bloques de tamaño propio: ${count} caras iguales`;
});

check("mesh.same-breaks", () => {
  // The comparison finds each thing it looks at: one number of one vertex, or one face, and it says so.
  const { grid } = baked.find(({ id }) => id === "estudio"), now = scene.meshIsland("estudio", grid, voxelKinds), before = facesBefore(beforeOf("estudio", grid).solid);
  const found = (change) => {
    const vertices = now.solid.vertices.slice();
    return differences(facesNow({ vertices: change(vertices) ?? vertices, middle: now.solid.middle }), before);
  };
  ok(!found(() => {}).length, "sin tocar nada hay diferencias");
  const W = scene.VERTEX_WORDS, face = 1234 * scene.FACE_WORDS;
  const onAll = (word, change) => (v) => { for (let k = 0; k < 4; k++) v[face + k * W + word] = change(v[face + k * W + word]); };
  const swap = (v) => { const kept = v.slice(face, face + 4 * W); [1, 3, 0, 2].forEach((from, k) => v.set(kept.subarray(from * W, (from + 1) * W), face + k * W)); };
  const cases = {
    "falta la cara": (v) => Int16Array.from([...v.subarray(0, face), ...v.subarray(face + scene.FACE_WORDS)]),
    "sobra la cara": (v) => { v[face] += 0; return Int16Array.from([...v, ...v.subarray(face, face + scene.FACE_WORDS).map((value, i) => value + (i % W === 1 ? 400 : 0))]); },
    material: onAll(4, (value) => value + 1),
    "último vértice": (v) => { const kept = v.slice(face, face + 4 * W); [3, 2, 1, 0].forEach((from, k) => v.set(kept.subarray(from * W, (from + 1) * W), face + k * W)); },
    "luz de contacto": (v) => { v[face + 3] ^= 1 << 5; },
    sol: (v) => { v[face + 3] ^= 1 << 7; },
    diagonal: swap,
    tono: onAll(5, () => 1),
    tamaño: onAll(4, (value) => value + 256),
  };
  for (const [what, change] of Object.entries(cases)) {
    const list = found(change);
    ok(list.length === 1 && list[0].startsWith(what), `al cambiar «${what}» encontró ${list.length}: ${list.slice(0, 2)}`);
  }
  // and a block that changes in the grid, not in the mesh
  const cells = grid.cells.slice(), at = cells.findIndex((code) => code === m.grass);
  cells[at] = m.moss;
  const other = differences(facesNow(scene.meshIsland("estudio", { ...grid, cells }, voxelKinds).solid), before);
  ok(other.length > 0 && other.every((text) => text.startsWith("material")), `un bloque cambiado: ${other.slice(0, 2)}`);
  return `encuentra ${Object.keys(cases).join(", ")} de una sola cara`;
});

check("mesh.wind-same", () => {
  // What sways is said by the material and the size of the block: the shader asks for `voxelSurface.x` and `.w`, compared above.
  for (const kind of ["orangeleaf", "goldleaf", "leaves"]) {
    const beside = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0, kind)], voxelKinds).solid;
    ok(faces(beside) === 11, `piedra y ${kind}: ${faces(beside)} caras`);
  }
  ok(faces(scene.meshBlocks([block(0, 0, 0), block(1, 0, 0, "amethyst")], voxelKinds).solid) === 10, "el cristal se mece");
});

check("mesh.bytes", () => {
  // AC14, on the buffers the card is given: all the attributes of a mesh are one buffer.
  const w = world();
  const recipe = scene.meshIsland("refugio", loadGrid("refugio"), voxelKinds), vertices = levelsOf(recipe).reduce((sum, [, mesh]) => sum + 4 * faces(mesh), 0), shared = 6 * 4 * faces(recipe.solid);
  w.meshes.describe(recipe);
  w.meshes.load(recipe);
  w.all();
  const sent = w.card().reduce((sum, { length }) => sum + length, 0), { cardBytes, heldBytes, uploadedBytes } = w.meshes.stageStats();
  const each = sent / vertices;
  ok(each <= 16, `${each} bytes por vértice`);
  ok(cardBytes === sent + shared && uploadedBytes === cardBytes && heldBytes === 0, `la escena cuenta ${cardBytes} en la placa, ${uploadedBytes} subidos y ${heldBytes} en la página; fueron ${sent} y ${shared} del índice`);
  const now = total("now"), before = total("before"), corners = total("now", "vertices");
  ok(now / corners === each, `las 9 recetas: ${now / corners} bytes por vértice`);
  const biggest = Math.max(...baked.flatMap(({ grid }) => scene.meshGrid(grid, voxelKinds).levels.flatMap(({ solid, liquid }) => [faces(solid), faces(liquid)])));
  const all = now + 24 * biggest, mb = (n) => (n / 1048576).toFixed(1);
  return `${each} bytes por vértice; con el índice compartido ${(all / corners).toFixed(1)}, antes ${(before / corners).toFixed(1)}; las 9: ${mb(now)} MB + ${mb(24 * biggest)} de índice, antes ${mb(before)}`;
});

// The browser tests compare the card with what mesh-bytes.mjs says, and break the scene on purpose: here, without a browser, that it says
// what the meshes weigh and that each thing it breaks is seen. The code is a copy of ui/src with the same changes the page gets.
await checkLater("mesh.expected", async () => {
  const { of, index } = await meshBytes(), all = [...of.values()].flat(), sizes = [...all.map(({ bytes }) => bytes), index];
  ok([...of.keys()].join() === scene.recipeIds.join(), `son ${[...of.keys()]}`);
  ok(sumOf(all) === total("now"), `dice ${sumOf(all)} y las 9 recetas son ${total("now")}`);
  ok(new Set(sizes).size === sizes.length, "dos mallas pesan lo mismo: en la placa no se distinguen");
  const names = (meshes) => meshes.map(({ name }) => name).join(", "), dir = mkdtempSync(join(tmpdir(), "mesh-damage-")), { transfer } = ArrayBuffer.prototype;
  /** Loads the nine designs one frame at a time, drops them from the page, and an hour later has only Main: what the card had at each point. */
  async function run(changes) {
    cpSync(join(root, "ui/src"), join(dir, "ui/src"), { recursive: true });
    for (const file of new Set(changes.map((change) => change.file))) {
      const path = join(dir, "ui/src/scene", file);
      writeFileSync(path, changed(readFileSync(path, "utf8"), changes.filter((change) => change.file === file)));
    }
    const code = await loadScene({ "voxel-islands.ts": "DESIGN_KEEP_MS, STAGE_BYTES, islandMeshes", "voxel-mesh-source.ts": "dropMeshes, meshArrays", "voxel-buffers.ts": "holdBuffer",
      "voxel-mesh-batch.ts": "buildRoleBatch", "voxel-materials.ts": "voxelKinds", three: "MeshBasicMaterial, Scene, Vector3" }, {}, dir);
    let freed = 0;
    ArrayBuffer.prototype.transfer = function (...args) { freed += this.byteLength; return transfer.apply(this, args); };
    try {
      const w = world(code), { recipes } = code.buildRoleBatch(code.voxelKinds, loadGrid), island = (recipe) => [recipe.id, { model: { agentId: recipe.id }, recipe, center: new code.Vector3() }];
      const there = (id = "") => all.filter(({ name, bytes }) => name.startsWith(id) && w.card().filter(({ length }) => length === bytes).length === 1);
      for (const recipe of recipes) { code.meshArrays(recipe).forEach(code.holdBuffer); w.meshes.describe(recipe); }
      w.meshes.reconcile(new Map(recipes.map(island)));
      let half = 0;
      for (const recipe of recipes) {
        w.meshes.load(recipe);
        while (w.meshes.stageStats().pending) {
          w.frame(code.STAGE_BYTES);
          if (recipe.id === "refugio" && !half) half = there("refugio").length;
        }
      }
      while (w.meshes.pending()) w.frame(code.STAGE_BYTES);
      const over = [];
      w.scene.traverse(({ geometry }) => { if (geometry && geometry.drawRange.count > geometry.getAttribute("position").count / 4 * 6 && geometry.drawRange.count <= geometry.index.count) over.push(geometry); });
      const up = there(), { uploadedBytes, cardBytes } = w.meshes.stageStats(), [one] = w.indexes();
      for (const recipe of recipes) code.dropMeshes(recipe);
      w.meshes.reconcile(new Map([island(recipes[0])]));
      w.meshes.sweep(1);
      w.meshes.sweep(2 + code.DESIGN_KEEP_MS);
      return { half, over: over.length, uploadedBytes, cardBytes, freed, index: one.length, absent: names(all.filter((mesh) => !up.includes(mesh))), left: names(there().filter(({ name }) => !name.startsWith(recipes[0].id))) };
    } finally {
      ArrayBuffer.prototype.transfer = transfer;
    }
  }
  try {
    const whole = sumOf(all) + index, good = await run([]), n = of.get("refugio").length;
    ok(good.uploadedBytes === whole && good.cardBytes === whole && good.freed === whole && good.index === index && !good.over && !good.absent && !good.left, `sin romper nada: ${JSON.stringify(good)}, y son ${whole}`);
    ok(good.half === n, `sin frenar, refugio se ve a medias: ${good.half} de ${n}`);
    const slow = await run(SLOW), notes = [`refugio, frenado, se ve con ${slow.half} de ${n} mallas; sin frenar, con ${good.half}`];
    ok(slow.half > 0 && slow.half < n && slow.freed === whole && !slow.absent && !slow.left, `frenado: ${JSON.stringify(slow)}`);
    const load = await run(DAMAGE["no-carga"]), [plaza] = of.get("plaza").filter(({ name }) => name === "plaza far solid");
    ok(load.absent === plaza.name && load.uploadedBytes === whole - plaza.bytes, `no-carga: ${JSON.stringify(load)}`);
    notes.push(`no-carga: faltan ${whole - load.uploadedBytes} bytes, ${load.absent}`);
    const card = await run(DAMAGE["no-suelta-placa"]);
    ok(card.left.includes("refugio far solid") && !card.left.includes("near") && !card.absent, `no-suelta-placa: ${JSON.stringify(card)}`);
    notes.push(`no-suelta-placa: queda refugio far solid`);
    const page = await run(DAMAGE["no-suelta-pagina"]), [near] = of.get("refugio");
    ok(page.freed === whole - near.bytes, `no-suelta-pagina: ${JSON.stringify(page)}`);
    notes.push(`no-suelta-pagina: la página suelta ${whole - page.freed} bytes menos, ${near.name}`);
    const more = await run(DAMAGE["dibuja-de-mas"]);
    ok(more.over > 9 && more.uploadedBytes === whole && !more.absent && !more.left, `dibuja-de-mas: ${JSON.stringify(more)}`);
    notes.push(`dibuja-de-mas: ${more.over} mallas dibujan vértices que no tienen y al índice le alcanza`);
    return `${all.length} mallas, ${sumOf(all)} bytes, y ${index} de índice, como en la placa; ${notes.join("; ")}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check("mesh.index", () => {
  // The index is one for every design: it stays when one of them leaves, comes back with the context, and is counted once.
  const w = world(), recipes = ["refugio", "plaza", "estudio"].map((id) => scene.meshIsland(id, loadGrid(id), voxelKinds));
  const most = Math.max(...recipes.map(({ solid }) => faces(solid))), wanted = Buffer.from(scene.quadIndex(most).buffer), one = (where) => {
    ok(w.indexes().length === 1 && w.indexes()[0].equals(wanted), `${where}: ${w.indexes().length} índices, de ${w.indexes().map(({ length }) => length)} bytes`);
    const { cardBytes, heldBytes } = w.meshes.stageStats();
    ok(cardBytes === w.card().reduce((sum, { length }) => sum + length, wanted.length) && heldBytes === 0, `${where}: cuenta ${cardBytes} bytes en la placa y ${heldBytes} en la página`);
  };
  const island = (list) => new Map(list.map((recipe) => [recipe.id, { model: { agentId: recipe.id }, recipe, center: new scene.Vector3() }]));
  const again = (id) => scene.meshIsland(id, loadGrid(id), voxelKinds);
  recipes.forEach((recipe) => w.meshes.describe(recipe));
  w.meshes.reconcile(island(recipes));
  w.meshes.load(recipes[1]); // the smallest first: the index is the one of the biggest
  ok(w.meshes.stageStats().heldBytes === w.meshes.stageStats().cardBytes, "antes de subir no cuenta lo que hay en la página");
  const steps = [];
  while (w.meshes.stageStats().pending) steps.push(w.frame().bytes);
  ok(steps.includes(wanted.length), `el índice no tuvo su cuadro: ${steps}`);
  one("un diseño");
  w.meshes.load(recipes[0]);
  w.meshes.load(recipes[2]);
  w.all();
  one("tres diseños");
  // two of them leave the card, the biggest one too, and what stays is drawn with the index that is there
  w.meshes.reconcile(island([recipes[1]]));
  w.meshes.sweep(1);
  w.meshes.sweep(2 + scene.DESIGN_KEEP_MS);
  ok(w.meshes.stageStats().designs.join() === "plaza", `quedan ${w.meshes.stageStats().designs}`);
  one("sin los otros dos");
  w.meshes.reconcile(island(recipes));
  w.meshes.load(again("refugio"));
  w.all();
  one("uno que vuelve");
  // the context goes in the middle of a load, twice
  w.meshes.load(again("estudio"));
  for (let round = 0; round < 2; round++) {
    w.frame();
    w.lose();
    ok(!w.card().length && !w.indexes().length, "la placa nueva no está vacía");
    for (const id of ["refugio", "plaza", "estudio"]) w.meshes.load(again(id));
  }
  w.all();
  while (w.meshes.pending()) w.frame();
  one("contexto nuevo");
  ok(["refugio", "plaza", "estudio"].every((id) => w.meshes.ready(id)), "falta una isla");
  w.meshes.dispose();
  ok(!w.card().length && !w.indexes().length, `al cerrar quedan ${w.card().length} buffers y ${w.indexes().length} índices`);
  // one that is described late and does not fit says so, instead of drawing past the end
  const late = world(), [refugio, plaza] = recipes.map(({ id }) => again(id));
  late.meshes.describe(plaza);
  late.meshes.load(plaza);
  late.meshes.describe(refugio);
  throwsWith(() => late.meshes.load(refugio), "El índice de las mallas se hizo antes de describir refugio y no le alcanza");
  return `${wanted.length} bytes para 3 diseños, una sola vez en la placa y ninguna en la página`;
});

check("mesh.drawn", () => {
  // What an island draws after its buffers went up: every face, and each vertex as the shader has to get it. A mesh that stays with
  // the one triangle of its upload, or with another offset, is on the card and is not seen.
  const w = world(), ids = ["observatorio", "refugio", "plaza"], mesh = (id) => scene.meshIsland(id, loadGrid(id), voxelKinds), recipes = new Map(ids.map((id) => [id, mesh(id)]));
  const island = (list) => new Map(list.map((id) => [id, { model: { agentId: id }, recipe: recipes.get(id), center: new scene.Vector3() }]));
  const whole = (list, where) => {
    ok(w.scene.children.length === list.length, `${where}: ${w.scene.children.length} islas en la escena`);
    let faceCount = 0;
    for (const id of list) {
      const wanted = [recipes.get(id), ...recipes.get(id).detail], group = w.scene.children.find(({ name }) => name === `island:${id}`);
      group.children.forEach(({ children }, level) => {
        ok(children.length === ["solid", "liquid"].filter((part) => faces(wanted[level][part])).length, `${where}, ${id}: ${children.length} partes`);
        for (const { geometry, userData } of children) {
          const own = wanted[level][userData.liquid ? "liquid" : "solid"], name = `${where}, ${id} ${level} ${userData.liquid ? "líquido" : "sólido"}`, { start, count } = geometry.drawRange;
          ok(start === 0 && count === 6 * faces(own) && geometry.index.count >= count, `${name}: dibuja ${count} de ${6 * faces(own)}`);
          ok(geometry.boundingSphere.center.toArray().join() === [...own.middle].join(), `${name}: el medio es ${geometry.boundingSphere.center.toArray()}`);
          const read = (attribute, v) => {
            ok(!attribute.normalized && attribute.data.stride === scene.VERTEX_WORDS && w.sent(attribute.data), `${name}: un atributo normalizado, con otro paso o que no está`);
            const [x, y, z, last] = Array.from({ length: attribute.itemSize }, (_, k) => w.sent(attribute.data).readInt16LE(2 * (v * attribute.data.stride + attribute.offset + k)));
            return { x, y, z, w: last };
          };
          for (const v of [0, 1, 2, 3, 4 * faces(own) - 1]) {
            const got = JSON.stringify(shaderReads(read(geometry.getAttribute("position"), v), read(geometry.getAttribute("voxelData"), v)));
            ok(got === JSON.stringify(vertexOf(own, v)), `${name}: el vértice ${v} llega como ${got}`);
          }
          faceCount += faces(own);
        }
      });
    }
    return faceCount;
  };
  const settle = () => { w.all(); while (w.meshes.pending()) w.frame(); };
  recipes.forEach((recipe) => w.meshes.describe(recipe));
  w.meshes.prime(mesh("observatorio"), () => { // the renderer sends what is in the scene
    for (const part of w.scene.children[0].children) for (const data of [part.geometry.getAttribute("position").data, part.geometry.index]) if (data.array.length) w.give(data);
  });
  const { uploadedBytes, cardBytes } = w.meshes.stageStats();
  ok(uploadedBytes === cardBytes, `el arranque cuenta ${uploadedBytes} bytes subidos y ${cardBytes} en la placa`);
  w.meshes.reconcile(island(ids));
  for (const id of ids.slice(1)) w.meshes.load(mesh(id));
  settle();
  const count = whole(ids, "al arrancar");
  // one that leaves while it goes up is not let go by halves, and a minute is a minute
  w.meshes.reconcile(island(ids.slice(0, 1)));
  w.meshes.sweep(1);
  w.meshes.sweep(scene.DESIGN_KEEP_MS);
  ok(w.meshes.stageStats().designs.length === 3, "un diseño se fue antes del minuto");
  w.meshes.sweep(1 + scene.DESIGN_KEEP_MS);
  ok(w.meshes.stageStats().designs.join() === "observatorio", `al minuto quedan ${w.meshes.stageStats().designs}`);
  w.meshes.want(["refugio"]);
  w.meshes.load(mesh("refugio"));
  w.frame();
  w.meshes.sweep(2e6);
  w.meshes.sweep(3e6);
  ok(w.meshes.stageStats().designs.includes("refugio"), "se fue uno con la subida a medias");
  // Main comes back with the context even when nobody shows it
  w.meshes.reconcile(new Map());
  w.asked.length = 0;
  w.lose();
  ok(w.asked.join() === "observatorio", `con otro contexto pidió «${w.asked}»`);
  return `3 diseños, ${count} caras: todas se dibujan, con los atributos del shader; Main vuelve sola`;
});

check("mesh.edges", () => {
  // What stops, and what an island gives when it is somewhere else: the same, moved.
  const cells = new Uint8Array(27), small = { seed: 1, width: 3, height: 3, depth: 3, minX: 0, minY: 0, minZ: 0, cells };
  throwsWith(() => scene.meshIsland("refugio", small, voxelKinds), "La grilla no tiene bloques");
  throwsWith(() => scene.meshIsland("refugio", { ...small, minZ: -16001, cells: cells.slice().fill(1) }, voxelKinds), "La grilla va de (0, 0, -16001) a (2, 2, -15999) y no entra en los datos de la isla: llegan de −16000 a 16000");
  throwsWith(() => scene.meshBlocks([block(-1500, 0, -1500), block(1500, 0, 1500)], voxelKinds), "La grilla de 3001×1×3001 tiene 9.006.001 celdas y el límite es 6.000.000");
  const sent = scene.buildRoleBatch(voxelKinds, loadGrid, ["plaza"]), buffers = scene.meshTransferables(sent);
  ok([sent.recipes[0].blocks, ...scene.meshArrays(sent.recipes[0])].every(({ buffer }) => buffers.includes(buffer)), "el worker copia un bloque de datos en vez de entregarlo");
  /** Ground with walls a person may be hidden by, and leaves nobody stands on. */
  const walls = (minX, minZ, leaf = m.leaves) => {
    const next = random(5), width = 48, depth = 44, height = 24, all = new Uint8Array(width * height * depth);
    for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) {
      const wall = x % 9 === 4 && z % 11 > 2, bush = !wall && next() < 0.1, top = 8 + (wall ? 9 : bush ? 2 : 0);
      for (let y = 0; y <= top; y++) all[(y * depth + z) * width + x] = wall ? m.ashlar : bush && y > 8 ? leaf : m.grass;
    }
    return { seed: 1, width, height, depth, minX, minY: -8, minZ, cells: all };
  };
  const lives = (x, z, leaf) => {
    const recipe = scene.meshIsland("refugio", walls(x, z, leaf), voxelKinds), places = scene.peoplePlaces(recipe);
    return JSON.stringify([places.map((p) => ({ ...p, x: p.x - x, z: p.z - z })), [...scene.walkableCells(recipe).values()].map((c) => [c.x - x, c.z - z, c.y, c.open, c.sides].join()).sort(), places.map((p) => scene.coarseRaise(recipe, "mid", p))]);
  };
  const here = lives(-24, -20);
  for (const [x, z] of [[40, -20], [-24, 40], [80, 100], [-140, -160], [15000, -15000]]) ok(lives(x, z) === here, `corrida a ${x},${z}, la gente queda en otro lado`);
  for (const leaf of [m.orangeleaf, m.goldleaf]) ok(lives(-24, -20, leaf) === here, `alguien se para en ${materialKind[leaf]}`);
  // past the edge of a row of cubes there is no next row
  const recipe = scene.meshIsland("refugio", walls(-24, -20), voxelKinds);
  for (const [level, size] of [["mid", 2], ["far", 4]]) for (let past = 0; past < 48; past += size) for (const x of [24 + past, -25 - past]) for (const z of [-20, 0, 23]) for (const y of [0.5, 8.5]) {
    ok(scene.coarseRaise(recipe, level, { x, z, y }) === 0, `${level}: fuera de la isla, en ${x},${z}, sube a alguien`);
  }
  for (const odd of [NaN, Infinity, -Infinity]) ok(scene.topAt(recipe, odd, 0) === -Infinity && scene.topAt(recipe, 0, odd) === -Infinity && scene.coarseRaise(recipe, "mid", { x: odd, z: 0, y: 0 }) === 0, `en ${odd} hay suelo`);
  return "vacía, lejos y demasiado grande avisan; la misma isla en 6 lugares tiene la misma gente; nadie sobre hojas ni fuera del borde";
});

// --- AC15: islands wider than any of today, with a mark of its own height in each corner and in the middle of each side ---
const SIZE = 5;
/** A flat island of leaves, where nobody stands, and eight towers of grass: `lone` leaves only that one of grass. */
function marked({ width, depth, minX, minZ, minY = -40, heights }, lone = -1) {
  const height = Math.max(...heights) - minY + 1, cells = new Uint8Array(width * height * depth);
  const xs = [minX, minX + Math.floor(width / 8) * 4, minX + width - SIZE], zs = [minZ, minZ + Math.floor(depth / 8) * 4, minZ + depth - SIZE];
  const marks = [[0, 0], [2, 0], [0, 2], [2, 2], [1, 0], [0, 1], [2, 1], [1, 2]].map(([i, k], n) => ({ x: xs[i], z: zs[k], y: heights[n],
    corner: { x: i === 2 ? minX + width - 1 : xs[i], z: k === 2 ? minZ + depth - 1 : zs[k] }, sides: [i, k] }));
  const put = (x, y, z, code) => { cells[((y - minY) * depth + z - minZ) * width + x - minX] = code; };
  for (let x = minX; x < minX + width; x++) for (let z = minZ; z < minZ + depth; z++) for (let y = -2; y <= 0; y++) put(x, y, z, m.leaves);
  put(minX + (width >> 1), minY, minZ + (depth >> 1), m.slate); // down to the bottom, or the box would end before
  marks.forEach(({ x, z, y: top }, n) => {
    for (let dx = 0; dx < SIZE; dx++) for (let dz = 0; dz < SIZE; dz++) for (let y = -2; y <= top; y++) put(x + dx, y, z + dz, lone < 0 || lone === n ? m.grass : m.leaves);
  });
  return { grid: { seed: 1, width, height, depth, minX, minY, minZ, cells }, marks };
}
/** The island of before for one its blocks did not fit in: the mesh, that never had that limit, and the blocks as they are. */
const bigBefore = (grid) => {
  const { blocks, ...bounds } = scene.recipeFromBlocks("refugio", scene.blocksOf(grid)), near = scene.blocksBefore(blocks, voxelKinds, bounds.halfX, bounds.halfZ);
  return { ...bounds, ...near, detail: [2, 4].map((step) => scene.coarseBefore(blocks, voxelKinds, bounds, step)), blocks: blocks.flatMap(({ x, y, z }) => [x, y, z, 1]) };
};
const WIDE = {
  "160×160": { width: 160, depth: 160, minX: -80, minZ: -80, heights: [3, 8, 14, 21, 5, 11, 17, 30] },
  "152×128 y 184 de alto": { width: 152, depth: 128, minX: -76, minZ: -64, heights: [143, 4, 9, 88, 6, 13, 127, 40] },
  "descentrada, 152×128": { width: 152, depth: 128, minX: 8, minZ: -148, heights: [12, 3, 143, 7, 20, 5, 129, 34] },
};
for (const [name, plan] of Object.entries(WIDE)) check(`mesh.wide ${name}`, () => {
  const { grid, marks } = marked(plan), recipe = scene.meshIsland("refugio", grid, voxelKinds), center = new scene.Vector3(200, 0, -300);
  const { minX, minZ, width, depth } = plan, bottom = grid.minY - 0.5, roof = Math.max(...plan.heights) + 0.5;
  ok(recipe.top === roof && recipe.bottom === bottom && recipe.halfX === Math.max(-minX, minX + width - 1) + 0.5 && recipe.halfZ === Math.max(-minZ, minZ + depth - 1) + 0.5, `la caja: ${recipe.halfX}, ${recipe.halfZ}, ${recipe.bottom} a ${recipe.top}`);
  const wide = Math.max(recipe.halfX, recipe.halfZ, recipe.top) > 128;
  ok(recipe.blocks.BYTES_PER_ELEMENT === (wide ? 2 : 1), `${recipe.blocks.BYTES_PER_ELEMENT} bytes por número`);
  sameIsland(name, recipe, bigBefore(grid));
  const down = new scene.Vector3(0, -1, 0), places = scene.peoplePlaces(recipe), { points, parts } = scene.outlineOf(recipe.blocks);
  const columnTop = (x, z) => { for (let y = grid.height - 1; y >= 0; y--) if (grid.cells[(y * depth + z - minZ) * width + x - minX]) return y + grid.minY + 0.5; return -Infinity; };
  for (let x = minX - 2; x < minX + width + 2; x++) for (let z = minZ - 2; z < minZ + depth + 2; z++) {
    const inside = x >= minX && x < minX + width && z >= minZ && z < minZ + depth, wanted = inside ? columnTop(x, z) : -Infinity;
    ok(scene.topAt(recipe, x, z) === wanted && scene.heightAt(recipe, x, z) === wanted, `la columna ${x},${z}: ${scene.topAt(recipe, x, z)} y es ${wanted}`);
  }
  for (const [n, { corner: { x, z }, x: fromX, z: fromZ, y }] of marks.entries()) {
    const top = y + 0.5, where = `la marca ${n} en ${x},${z}`;
    // a click, straight down and from the side, on the last block of the island and past it
    const hit = (from, to) => scene.hitIsland(new scene.Ray(from.clone().add(center), to.clone().normalize()), { center, recipe }, Infinity, recipe.top);
    ok(Math.abs(hit(new scene.Vector3(x, 500, z), down) - (500 - top)) < 1e-9, `${where}: el clic dio a ${hit(new scene.Vector3(x, 500, z), down)}`);
    const outX = x === minX ? -1 : x === minX + width - 1 ? 1 : 0, outZ = z === minZ ? -1 : z === minZ + depth - 1 ? 1 : 0;
    ok(hit(new scene.Vector3(x + outX * 0.6, 500, z + outZ * 0.6), down) === Infinity, `${where}: un clic al lado dio en la isla`);
    const eye = new scene.Vector3(x + outX * 300, y, z + outZ * 300);
    ok(Math.abs(hit(eye, new scene.Vector3(-outX, 0, -outZ)) - (299.5) * Math.hypot(outX, outZ)) < 1e-6, `${where}: el clic de costado dio a ${hit(eye, new scene.Vector3(-outX, 0, -outZ))}`);
    // persons on it, at its height
    const own = places.filter((p) => p.x >= fromX && p.x < fromX + SIZE && p.z >= fromZ && p.z < fromZ + SIZE);
    ok(own.length > 0 && own.every((p) => p.y === top), `${where}: ${own.length} personas a ${own.map((p) => p.y)}`);
    // the ground one walks on, when it is the only one: all of the mark and nothing else
    const alone = scene.meshIsland("refugio", marked(plan, n).grid, voxelKinds), cells = [...scene.walkableCells(alone).values()];
    ok(cells.length === SIZE * SIZE && cells.every((c) => c.y === top && c.x >= fromX && c.x < fromX + SIZE && c.z >= fromZ && c.z < fromZ + SIZE), `${where}: ${cells.length} celdas para caminar`);
    // where its people stand at a coarser detail: on the cube of 2 or 4 that has the top of the mark
    for (const [level, size] of [["mid", 2], ["far", 4]]) {
      const wanted = (Math.floor(y / size) + 1) * size - 0.5 - top, raise = scene.coarseRaise(recipe, level, { x: fromX + 1, z: fromZ + 1, y: top });
      const last = scene.coarseRaise(recipe, level, { x: Math.floor(x / size) * size, z: Math.floor(z / size) * size, y: top });
      ok(raise === wanted, `${where}, ${level}: sube ${raise} y es ${wanted}`);
      ok(last === wanted || last === 0, `${where}, ${level}: en el borde sube ${last}`);
    }
    // the outline the sign goes by has the corners of the box
    if (outX && outZ) ok(Array.from({ length: points.length / 3 }, (_, i) => points.slice(i * 3, i * 3 + 3)).some(([px, , pz]) => px === x + outX * 0.5 && pz === z + outZ * 0.5), `${where}: el contorno no llega`);
  }
  ok(places.every((p) => p.y === scene.topAt(recipe, p.x, p.z) && marks.some((k) => p.x >= k.x && p.x < k.x + SIZE && p.z >= k.z && p.z < k.z + SIZE)), "alguien está fuera del suelo");
  const box = [[minX - 0.5, minX + width - 0.5], [bottom, roof], [minZ - 0.5, minZ + depth - 0.5]];
  ok(parts.length > 1 && [points, ...parts].every((part) => part.every((value, i) => value >= box[i % 3][0] && value <= box[i % 3][1])), "el contorno sale de la caja");
  for (const level of ["mid", "far"]) ok(scene.coarseRaise(recipe, level, { x: minX - 9, z: minZ - 9, y: 0 }) === 0 && scene.coarseRaise(recipe, level, { x: 9000, z: 0, y: 0 }) === 0, "fuera de la isla sube a alguien");
  return `${grid.width}×${grid.height}×${grid.depth}, ${places.length} lugares, ${recipe.blocks.BYTES_PER_ELEMENT} byte(s) por número; clic, suelo, personas, caminos, carteles y caras bien en las 8 marcas`;
});

check("mesh.sun-far", () => {
  // Taller than the 192 cells the rays of before went up: a roof 200 up still gives shade.
  const floor = [];
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) floor.push(block(x, 0, z));
  const up = 200, [dx, dz] = [SUN.x / SUN.y * up, SUN.z / SUN.y * up].map(Math.round), roof = [];
  for (let x = -8; x <= 8; x++) for (let z = -8; z <= 8; z++) roof.push(block(dx + x, up, dz + z));
  const covered = scene.meshBlocks([...floor, ...roof], voxelKinds);
  ok(missing(covered, [0, 0, 0], [0, 1, 0]).every((v) => v === 4), `la sombra de un techo a ${up}: ${missing(covered, [0, 0, 0], [0, 1, 0])}`);
});

// --- AC16: the worker and the main thread ---
/** What the page and its workers give, on a clock of the test, and the real code of the worker (`meshed`: request → answer). */
async function fakePage() {
  const ids = scene.recipeIds, timers = new Map();
  let clock = 0, next = 0;
  /** Time goes by only when the test says so. */
  const pass = (ms) => {
    clock += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= clock && timers.delete(id)) timer.run();
  };
  globalThis.window = { setTimeout: (run, ms) => { timers.set(++next, { run, at: clock + ms }); return next; }, clearTimeout: (id) => { timers.delete(id); } };
  globalThis.roleAssets = () => Object.fromEntries(ids.map((id) => [`./baked/roles/${id}.rle`, `data:application/octet-stream;base64,${readFileSync(rlePath(id)).toString("base64")}`]));
  // the real code of the worker, that answers here
  let answer;
  globalThis.self = { postMessage: (data, options) => { answer = structuredClone(data, options); } };
  await loadScene({ "voxel-mesh.worker.ts": "" }, { "import.meta.glob": "globalThis.roleAssets" });
  const work = globalThis.self.onmessage;
  return { timers, pass, meshed: async (request) => { await work({ data: structuredClone(request) }); return answer; } };
}

await checkLater("mesh.worker", async () => {
  const said = [console.warn, console.error], { timers, pass, meshed } = await fakePage();
  try {
    console.warn = console.error = () => {};
    const bytesIn = ({ blocks, ...recipe }) => [blocks, ...levelsOf(recipe).flatMap(([, { vertices, middle }]) => [vertices, middle])].map((array) => [array.constructor.name, bytesOf(array)]);
    const same = (now, wanted, where) => {
      ok(now?.id === wanted.id, `${where}: llegó ${now?.id}`);
      const [a, b] = [bytesIn(now), bytesIn(wanted)];
      b.forEach(([type, bytes], i) => ok(a[i][0] === type && a[i][1].equals(bytes), `${where}: el bloque de datos ${i} es distinto`));
      const rest = ({ blocks, solid, liquid, detail, ...plain }) => JSON.stringify(plain, Object.keys(plain).sort());
      ok(rest(now) === rest(wanted), `${where}: ${rest(now)} y es ${rest(wanted)}`);
    };
    const wanted = new Map(scene.buildRoleBatch(voxelKinds, loadGrid).recipes.map((recipe) => [recipe.id, recipe]));
    const boot = await meshed({ kinds: voxelKinds });
    ok(scene.isMeshBatch(boot) && boot.recipes.length === 9, "el worker no contestó un lote");
    for (const recipe of boot.recipes) same(recipe, wanted.get(recipe.id), `el arranque, ${recipe.id}`);
    const good = await meshed({ kinds: voxelKinds, only: ["plaza"] }), [plaza] = good.recipes;
    const batch = (change) => ({ ...good, recipes: [{ ...plaza, ...change }] }), solid = (change) => batch({ solid: { ...plaza.solid, ...change } });
    const bare = ({ solid, liquid }) => ({ solid: { ...solid, vertices: new Int16Array(0) }, liquid: { ...liquid, vertices: new Int16Array(0) } });
    const says = (data) => (worker) => worker.onmessage({ data });
    const faults = {
      "avisa un error": says({ error: "se rompió" }), "se cae": (worker) => worker.onerror({ preventDefault() {}, message: "se cayó" }), "manda algo ilegible": (worker) => worker.onmessageerror(),
      "no arranca": null,
      "contesta nada": says(null), "contesta un número": says(42), "contesta otra cosa": says({ nope: 1 }), "ninguna receta": says({ ...good, recipes: [] }), "una receta vacía": says({ ...good, recipes: [null] }),
      "otra receta": says(batch({ id: "taller" })), "sin niveles": says(batch({ detail: [] })), "un nivel vacío": says(batch({ detail: [plaza.detail[0], {}] })), "sin bloques": says(batch({ blocks: undefined })),
      "sin vértices": says(solid({ vertices: undefined })), "vértices en una lista": says(solid({ vertices: [...plaza.solid.vertices] })), "media cara": says(solid({ vertices: plaza.solid.vertices.slice(0, 30) })), "sin medio": says(solid({ middle: new Float32Array(2) })),
      "todas las mallas vacías": says(batch({ ...bare(plaza), detail: plaza.detail.map(bare) })), "sin nada de cerca": says(batch(bare(plaza))), "cero bloques": says(batch({ blocks: plaza.blocks.slice(0, 0) })),
      "sin techo": says(batch({ top: undefined })), "un ancho que no es un número": says(batch({ halfX: NaN })),
      "no contesta": "hang",
    };
    for (const [what, fault] of Object.entries(faults)) {
      let workers = 0, closed = 0;
      globalThis.Worker = class {
        constructor() { workers++; if (fault === null) throw new Error("no arranca"); }
        postMessage() { if (typeof fault === "function") fault(this); }
        terminate() { closed++; }
      };
      const got = [], arrivals = [], source = scene.createMeshSource(() => ({ kinds: voxelKinds }), 15_000, (recipe) => { got.push(recipe); arrivals.shift()?.(); });
      const arrives = () => new Promise((done, late) => { arrivals.push(done); setTimeout(() => late(new Error(`${what}: la isla no apareció`)), 20_000).unref(); });
      const first = arrives();
      source.ask("plaza");
      source.ask("plaza");
      if (fault === "hang") {
        pass(14_999);
        await new Promise((done) => setTimeout(done, 20));
        ok(!got.length && source.stats().waiting === 1 && !closed, "no esperó los 15 segundos");
        pass(1);
      }
      await first;
      same(got[0], wanted.get("plaza"), what);
      const second = arrives();
      source.ask("estudio"); // nobody waits for the worker again
      await second;
      same(got[1], wanted.get("estudio"), `${what}, el siguiente`);
      const { asked, worker, main, waiting } = source.stats();
      ok(asked === 2 && worker === 0 && main === 2 && waiting === 0 && got.length === 2 && workers === 1 && closed === (fault === null ? 0 : 1), `${what}: ${JSON.stringify({ asked, worker, main, waiting, got: got.length, workers, closed })}`);
      ok(!timers.size, `${what}: quedó un reloj andando`);
      source.dispose();
    }
    // and one that works: the main thread does nothing, and it gives the same
    globalThis.Worker = class { postMessage(request) { void meshed(request).then((data) => this.onmessage({ data })); } terminate() {} };
    let arrived;
    const done = new Promise((resolve) => { arrived = resolve; }), source = scene.createMeshSource(() => ({ kinds: voxelKinds }), 15_000, arrived);
    source.ask("refugio");
    same(await done, wanted.get("refugio"), "con el worker");
    ok(source.stats().worker === 1 && source.stats().main === 0, JSON.stringify(source.stats()));
    return `${Object.keys(faults).length} fallas: la isla aparece igual por el hilo principal; las 9 mallas del worker, byte a byte las mismas`;
  } finally {
    [console.warn, console.error] = said;
  }
});

await checkLater("mesh.deliver", async () => {
  // The scene fails when it takes a mesh: that design is tried again later, and the others and the worker go on.
  const said = [console.warn, console.error], { timers, pass, meshed } = await fakePage(), real = (ms) => new Promise((done) => setTimeout(done, ms));
  const problems = [], WAITS = [500, 1000, 2000, 4000, 8000, 8000];
  let cases = 0;
  async function one(by, always, designs, refused) {
    const asked = [], tries = [], got = [], told = [];
    console.warn = console.error = (...all) => { told.push(all.join(" ")); };
    globalThis.Worker = class {
      postMessage(request) { asked.push(...request.only); void meshed(request).then((data) => { if (!this.closed) this.onmessage({ data }); }); }
      terminate() { this.closed = true; }
    };
    const source = scene.createMeshSource(() => ({ kinds: voxelKinds }), 15_000, ({ id }) => {
      tries.push(id);
      if (id === refused && (always || tries.filter((other) => other === id).length === 1)) throw new Error("la escena no pudo");
      got.push(id);
    });
    const times = () => tries.filter((id) => id === refused).length, stats = () => JSON.stringify(source.stats());
    /** Everything there is to do now is done, the clock standing still: two looks 40 ms apart that see the same. */
    const settle = async () => { for (let before = "", i = 0; i < 100; i++) { const now = `${tries}|${told.length}|${stats()}`; if (now === before) return; before = now; await real(40); } throw new Error("no para, con el reloj quieto"); };
    const count = (done, waiting) => stats() === JSON.stringify({ asked: done + waiting, worker: by === "worker" ? done : 0, main: by === "main" ? done : 0, waiting });
    try {
      if (by === "main") source.skipWorker();
      for (const id of designs) source.ask(id);
      await settle();
      const others = designs.filter((id) => id !== refused);
      ok(others.every((id) => got.filter((other) => other === id).length === 1), `llegaron ${got} de ${designs}`);
      ok(times() === 1, `se intentó ${times()} veces sin esperar`);
      ok(count(others.length, 1), `cuenta ${stats()}`);
      source.ask(refused); // it is on its way
      source.ask("puesto"); // and another one does not wait for it
      await settle();
      ok(got.at(-1) === "puesto" && times() === 1 && count(others.length + 1, 1), `al pedir otra: llegaron ${got}, ${stats()}`);
      for (const [i, ms] of (always ? WAITS : WAITS.slice(0, 1)).entries()) {
        pass(ms - 1);
        await settle();
        ok(times() === i + 1, `el intento ${i + 2} no esperó ${ms} ms`);
        pass(1);
        await settle();
        ok(times() === i + 2, `el intento ${i + 2} no llegó a los ${ms} ms`);
      }
      ok(always ? count(others.length + 1, 1) : got.at(-1) === refused && count(others.length + 2, 0) && !timers.size, `al final llegaron ${got}, ${stats()}, ${timers.size} relojes`);
      source.dispose();
      pass(60_000);
      await settle();
      ok(!timers.size && tries.length === got.length + (always ? WAITS.length + 1 : 1), "siguió después de cerrarla");
      ok(told.length === (always ? WAITS.length + 1 : 1) && told.every((text) => text.includes(refused)), `avisó: ${told.join(" / ")}`);
    } catch (e) {
      problems.push(`${by}, ${always ? "siempre" : "una vez"}, ${refused} de ${designs}: ${e.message}`);
    } finally {
      source.dispose();
      timers.clear();
    }
    const strange = [...asked.filter((id) => !scene.recipeIds.includes(id)), ...told.filter((text) => text.includes("undefined"))];
    if (strange.length) problems.push(`${by}, ${always ? "siempre" : "una vez"}, ${refused} de ${designs}: pidió ${asked.map(String)} y dijo «${strange[0]}»`);
    cases++;
  }
  /** The scene asks for a design while it takes it: it is another request, and one if it could not take it either. `fails`: the times it cannot. */
  async function twice(by, fails, others) {
    const got = [], where = `${by}, plaza pedida desde adentro${others.length ? ` con ${others}` : ""}, falla ${fails} veces`;
    let tries = 0;
    console.warn = console.error = () => {};
    globalThis.Worker = class {
      postMessage(request) { void meshed(request).then((data) => { if (!this.closed) this.onmessage({ data }); }); }
      terminate() { this.closed = true; }
    };
    const source = scene.createMeshSource(() => ({ kinds: voxelKinds }), 15_000, ({ id }) => {
      if (id === "plaza") {
        tries++;
        if (tries <= Math.max(1, fails)) for (const one of [id, ...tries === 1 ? others : [], id]) source.ask(one);
        if (tries <= fails) throw new Error("la escena no pudo");
      }
      got.push(id);
    });
    const settle = async () => { for (let before = "", i = 0; i < 100; i++) { const now = `${tries}|${got}|${JSON.stringify(source.stats())}`; if (now === before) return; before = now; await real(40); } throw new Error("no para, con el reloj quieto"); };
    const is = (taken, asked, waiting) => {
      const stats = source.stats(), wanted = { asked, worker: by === "worker" ? asked - waiting : 0, main: by === "main" ? asked - waiting : 0, waiting };
      ok(JSON.stringify(got.toSorted()) === JSON.stringify(taken.toSorted()) && JSON.stringify(stats) === JSON.stringify(wanted), `llegaron ${got.length ? got : "0"} y son ${taken.length ? taken : "0"}; cuenta ${JSON.stringify(stats)}`);
    };
    try {
      if (by === "main") source.skipWorker();
      source.ask("plaza");
      await settle();
      if (fails) {
        for (let i = 0; i < fails; i++) {
          ok(tries === i + 1, `se intentó ${tries} veces y son ${i + 1}: no esperó`);
          ok(timers.size === 1, `${timers.size} relojes para un solo pedido`);
          is(others, others.length + 1, 1);
          pass(WAITS[i] - 1);
          await settle();
          ok(tries === i + 1, `el intento ${i + 2} no esperó ${WAITS[i]} ms`);
          pass(1);
          await settle();
        }
        is([...others, "plaza"], others.length + 1, 0);
      } else is(["plaza", ...others, "plaza"], others.length + 2, 0);
      ok(!timers.size, `quedan ${timers.size} relojes`);
    } catch (e) {
      problems.push(`${where}: ${e.message}`);
    } finally {
      source.dispose();
      timers.clear();
    }
    cases++;
  }
  try {
    for (const by of ["worker", "main"]) for (const fails of [0, 1, 3]) for (const others of [[], ["radar"]]) await twice(by, fails, others);
    for (const by of ["worker", "main"]) for (const always of [false, true]) for (const designs of [["plaza"], ["plaza", "radar", "estudio"]]) for (const refused of designs) await one(by, always, designs, refused);
  } finally {
    [console.warn, console.error] = said;
  }
  ok(!problems.length, `${problems.length} problemas en ${cases} casos:\n  ${problems.join("\n  ")}`);
  return `${cases} casos: la escena falla una vez o siempre, o pide el mismo mientras lo recibe, con el worker y sin él; los demás llegan, y se reintenta a los ${WAITS.join(", ")} ms`;
});

finish();
