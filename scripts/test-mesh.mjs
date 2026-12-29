#!/usr/bin/env node
// Fast Node tests of the cube mesher (ui/src/scene/voxel-mesh.ts), without a browser: faces, culling, liquids, the contact
// shadow and the shadow of the sun (ADR 0057). Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-mesh.mjs        (or `npm run test:mesh` from ui/)
import { check, finish, loadGrid, loadScene, ok, random, throwsWith } from "./scene-kit.mjs";

const scene = await loadScene({ "voxel-mesh.ts": "SUN, meshBlocks, meshRecipeData, packBlocks", "voxel-materials.ts": "voxelKinds",
  "voxel-mesh-batch.ts": "blocksOf, buildRoleBatch", "voxel-recipes.ts": "recipeFromBlocks", "voxel-people.ts": "peoplePlaces, peopleZones, topAt",
  "voxel-agents.ts": "agentSpots, walkableCells", "voxel-labels.ts": "outlineOf", "voxel-camera.ts": "hitIsland",
  "voxel-layout.ts": "covered, makeRoute", "voxel-buffers.ts": "freeBuffer, holdBuffer", "voxel-islands.ts": "DESIGN_KEEP_MS, islandMeshes",
  "voxel-detail.ts": "drawnBox", "voxel-motion.ts": "WIND_AMPLITUDE", "voxel-mesh-source.ts": "dropMeshes, hasMeshes, meshArrays", three: "MeshBasicMaterial, Ray, Scene, Vector3" });
const { SUN, voxelKinds } = scene;

const block = (x, y, z, kind = "slate") => ({ x, y, z, kind });
const faces = (mesh) => mesh.indices.length / 6;

check("mesh.cube", () => {
  const { solid, liquid } = scene.meshBlocks([block(0, 0, 0)], voxelKinds, 1, 1);
  ok(faces(solid) === 6 && faces(liquid) === 0, `caras ${faces(solid)}/${faces(liquid)}`);
  ok(solid.positions.length / 3 === 24, `vértices ${solid.positions.length / 3}`);
  ok(solid.indices.length === 36, `índices ${solid.indices.length}`);
  ok(solid.occlusion.length === 24 && solid.occlusion.every((light) => light === 3), `AO ${[...solid.occlusion]}`);
});

// ADR 0057: an island gives up detail when its box is out of the frame, so nothing that is drawn of it, at any level, may stick out.
check("mesh.box", () => {
  const center = { x: 100, y: -3, z: -40 }, axes = ["x", "y", "z"];
  let least = Infinity, past = 0;
  for (const recipe of scene.buildRoleBatch(voxelKinds, loadGrid).recipes) {
    const [low, high] = scene.drawnBox({ center, recipe }), own = [recipe.halfX, recipe.top, recipe.halfZ], under = [-recipe.halfX, recipe.bottom, -recipe.halfZ];
    [recipe, ...recipe.detail].forEach((level, at) => {
      for (const { positions } of [level.solid, level.liquid]) for (let i = 0; i < positions.length; i++) {
        const k = i % 3, sway = k === 1 ? 0 : scene.WIND_AMPLITUDE, from = center[axes[k]] + positions[i] - sway, to = center[axes[k]] + positions[i] + sway;
        if (from < low[k] || to > high[k]) ok(false, `${recipe.id}, nivel ${at}: un vértice en ${axes[k]} = ${positions[i]} queda fuera de la caja`);
        least = Math.min(least, from - low[k], high[k] - to);
        past = Math.max(past, positions[i] - own[k], under[k] - positions[i]);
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
      const up = a.reduce((sum, { id, level, from }) => { const { recipe } = islands.get(id), of = (step) => { const l = [recipe, ...recipe.detail][["near", "mid", "far"].indexOf(step)]; return (l.solid.indices.length + l.liquid.indices.length) / 3; }; return sum + of(level) + (from ? of(from) : 0); }, 0);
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
  const pair = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0)], voxelKinds, 2, 2).solid;
  ok(faces(pair) === 10, `2 vecinos: ${faces(pair)} caras`);
  const cube = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) cube.push(block(x, y, z));
  const solid = scene.meshBlocks(cube, voxelKinds, 2, 2).solid;
  ok(faces(solid) === 54, `3×3×3: ${faces(solid)} caras`);
  return "2 vecinos 10 caras, 3×3×3 54";
});

check("mesh.liquid", () => {
  const nextTo = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0, "water")], voxelKinds, 2, 2);
  ok(faces(nextTo.solid) === 6, `piedra junto al agua: ${faces(nextTo.solid)} caras (debe conservar la suya)`);
  ok(faces(nextTo.liquid) === 5, `agua junto a la piedra: ${faces(nextTo.liquid)} caras`);
  const pool = scene.meshBlocks([block(0, 0, 0, "water"), block(1, 0, 0, "water")], voxelKinds, 2, 2);
  ok(faces(pool.liquid) === 10, `agua con agua: ${faces(pool.liquid)} caras`);
  // Faces of one kind: every face has 4 vertices whose first `voxelSurface` value is the kind's layer.
  const facesOf = (mesh, kind) => mesh.surfaces.filter((value, i) => i % 4 === 0 && value === voxelKinds.indexOf(kind)).length / 4;
  for (const kind of ["slate", "water"]) {
    const mist = scene.meshBlocks([block(0, 0, 0, kind), block(1, 0, 0, "mistWater")], voxelKinds, 2, 2);
    const own = facesOf(kind === "water" ? mist.liquid : mist.solid, kind);
    ok(own === 6, `${kind} junto a mistWater: ${own} caras`);
  }
});

check("mesh.ao", () => {
  // The floor's top face: the 4 vertices of block (0,0,0) with normal +y at y = 0.5.
  const topLights = (blocks) => {
    const { solid } = scene.meshBlocks(blocks, voxelKinds, 3, 3);
    const lights = [];
    for (let v = 0; v < solid.positions.length / 3; v++) {
      const [x, y, z] = solid.positions.slice(v * 3, v * 3 + 3);
      if (solid.normals[v * 3 + 1] === 1 && y === 0.5 && Math.abs(x) <= 0.5 && Math.abs(z) <= 0.5) {
        lights.push({ x, z, light: solid.occlusion[v] & 3 }); // the contact light; above it goes the sun (mesh.sun)
      }
    }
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
  const against = scene.meshBlocks([block(0, 0, 0), block(1, 0, 0, "leaves")], voxelKinds, 2, 2).solid;
  ok(faces(against) === 11, `piedra y hojas: ${faces(against)} caras`);
  const both = scene.meshBlocks([block(0, 0, 0, "leaves"), block(1, 0, 0, "blossom")], voxelKinds, 2, 2).solid;
  ok(faces(both) === 10, `hojas y flores: ${faces(both)} caras`);
});

/** Quarters of missing sun (0–4) at the vertices of the faces of one block that look to `normal`. */
const missing = ({ solid }, [bx, by, bz], normal) => {
  const out = [];
  const { positions, normals, occlusion } = solid;
  for (let first = 0; first < positions.length / 3; first += 4) {
    // The middle of a face is half a block from the middle of its block, along its normal.
    const middle = [0, 1, 2].map((i) => (positions[first * 3 + i] + positions[first * 3 + 9 + i]) / 2 - normal[i] / 2);
    if (!normal.every((c, i) => normals[first * 3 + i] === c) || ![bx, by, bz].every((c, i) => Math.abs(middle[i] - c) < 1e-6)) continue;
    for (let v = first; v < first + 4; v++) out.push(occlusion[v] >> 2);
  }
  ok(out.length === 4, `${out.length} vértices en la cara`);
  return out;
};
check("mesh.sun", () => {
  const floor = [];
  for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) floor.push(block(x, 0, z));
  const roof = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) roof.push(block(x, 6, z));
  const top = [0, 1, 0], open = scene.meshBlocks(floor, voxelKinds, 13, 13);
  ok(open.solid.occlusion.every((v) => v >> 2 === 0), "un piso solo tiene sombra");
  const covered = scene.meshBlocks([...floor, ...roof], voxelKinds, 13, 13);
  // The shadow falls away from the sun: 6 up is about 3.6 cells towards +x and 4.8 towards −z.
  const [dx, dz] = [-SUN.x / SUN.y * 6, -SUN.z / SUN.y * 6].map(Math.round);
  ok(missing(covered, [dx, 0, dz], top).every((v) => v === 4), `el centro de la sombra: ${missing(covered, [dx, 0, dz], top)}`);
  ok(missing(covered, [-dx - 2, 0, -dz - 2], top).every((v) => v === 0), "hay sombra del lado del sol");
  const levels = new Set();
  for (let v = 0; v < covered.solid.occlusion.length; v++) levels.add(covered.solid.occlusion[v] >> 2);
  ok(levels.has(1) || levels.has(2) || levels.has(3), `borde sin degradé: ${[...levels]}`);
  // A step of one block gives shade too: the floor behind it misses the sun.
  const stepped = scene.meshBlocks([...floor, ...Array.from({ length: 9 }, (_, i) => block(i - 4, 1, 0))], voxelKinds, 13, 13);
  ok(missing(stepped, [0, 0, -1], top).every((v) => v >= 2), `detrás de un escalón: ${missing(stepped, [0, 0, -1], top)}`);
  ok(missing(stepped, [0, 0, 2], top).every((v) => v === 0), `delante de un escalón: ${missing(stepped, [0, 0, 2], top)}`);
  // Water lets the light through, and a face that looks away from the sun is not marked: its own angle darkens it.
  const wet = scene.meshBlocks([...floor, ...roof.map((b) => ({ ...b, kind: "water" }))], voxelKinds, 13, 13);
  ok(wet.solid.occlusion.every((v) => v >> 2 === 0), "el agua da sombra");
  ok(missing(covered, [0, 6, 0], [0, -1, 0]).every((v) => v === 0), "la cara de abajo lleva sombra del sol");
  // The contact light does not change with it: the two lowest bits are what they were.
  const again = scene.meshBlocks([...floor, ...roof], voxelKinds, 13, 13);
  ok(Buffer.from(again.solid.occlusion).equals(Buffer.from(covered.solid.occlusion)), "dos mallas distintas");
  return `sombra corrida ${dx},${dz}; niveles ${[...levels].sort().join(",")}`;
});

check("mesh.pack", () => {
  // 160 a side around the middle, and the last value of each side that fits
  const edges = [[-80, -80, -80], [79, 79, 79], [80, 80, 80], [-128, -128, -128], [127, 127, 127], [-1, 0, -127]];
  const packed = scene.packBlocks(edges.map((at) => block(...at)));
  ok(packed.BYTES_PER_ELEMENT === 1 && packed.join() === edges.map((at) => [...at, 1].join()).join(), `guardado: ${packed.join()}`);
  const wide = [];
  for (let x = -80; x < 80; x++) for (let z = -80; z < 80; z++) wide.push(block(x, 0, z));
  const island = scene.meshRecipeData(scene.recipeFromBlocks("refugio", wide), voxelKinds);
  ok(island.blocks.length === 160 * 160 * 4 && Math.min(...island.blocks) === -80 && island.halfX === 80.5, "la isla de 160 de lado");
  const wrong = [[128, 0, 0], [0, 128, 0], [0, 0, 128], [-129, 0, 0], [0, -129, 0], [0, 0, -129], [0.5, 0, 0], [0, -0.5, 0], [256, 0, 0], [NaN, 0, 0], [Infinity, 0, 0]];
  const says = ({ x, y, z, kind, size = 1 }) => `El bloque (${x}, ${y}, ${z}) de ${kind}, de tamaño ${size}, no entra en los datos de la isla: cada número es un entero de −128 a 127`;
  for (const at of wrong) {
    throwsWith(() => scene.packBlocks([block(0, 0, 0), block(...at)]), says(block(...at)));
    // and through the whole way of an island: nothing is cut on the way
    if (at.every(Number.isInteger)) throwsWith(() => scene.meshRecipeData(scene.recipeFromBlocks("refugio", [block(0, 0, 0), block(...at)]), voxelKinds), says(block(...at)));
  }
  for (const size of [0.5, 128]) throwsWith(() => scene.packBlocks([{ ...block(1, 2, 3), size }]), says({ ...block(1, 2, 3), size }));
  return `de −128 a 127, una isla de 160 de lado, ${wrong.length + 2} que no entran avisan`;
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

// ADR 0061: the bytes of a mesh go at once and never before the last one that needs them. The card here is a list of what it
// was given; what it ends up with has to be the mesh, whatever happens on the way, with and without `ArrayBuffer.transfer`.
check("mesh.free", () => {
  const { transfer } = ArrayBuffer.prototype, notes = [];
  ok(transfer, "este Node no tiene ArrayBuffer.transfer: la prueba no prueba nada");
  const fresh = (id) => scene.buildRoleBatch(voxelKinds, loadGrid, [id]).recipes[0];
  const bytesOf = (array) => Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  const wanted = scene.meshArrays(fresh("refugio")).map((array) => Buffer.from(bytesOf(array)));
  const total = wanted.reduce((sum, { length }) => sum + length, 0), left = (list) => list.reduce((sum, { byteLength }) => sum + byteLength, 0);
  /** A scene with a card of its own. `asked`: the designs it is waiting for. */
  const world = () => {
    const asked = [], surfaces = { create: () => new scene.MeshBasicMaterial() }, meshes = scene.islandMeshes(new scene.Scene(), surfaces, (id) => asked.push(id));
    let card = new Map();
    const render = (stage) => {
      const { geometry } = stage.children[0];
      for (const attribute of [...Object.values(geometry.attributes), geometry.index]) {
        if (!attribute || card.has(attribute)) continue;
        card.set(attribute, Buffer.from(bytesOf(attribute.array)));
        attribute.onUploadCallback();
      }
    };
    const frame = (budget = 1) => meshes.stage(budget, { render, compile: () => null });
    return { asked, meshes, frame, all() { while (meshes.stageStats().pending) frame(); }, lose() { card = new Map(); meshes.restore(() => {}); }, card: () => [...card.values()] };
  };
  const island = (recipe) => new Map([["a", { model: { agentId: "a" }, recipe, center: new scene.Vector3() }]]);
  /** The card has every array of the mesh, whole, `times` times. */
  const whole = (given, where, times = 1) => {
    const count = (list) => list.filter(({ length }) => length).map((b) => b.toString("base64")).sort();
    ok(count(given).join() === count(Array(times).fill(wanted).flat()).join(), `${where}: en la placa hay ${given.length} bloques que no son los de la malla`);
  };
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
        // nobody uses it for a minute, its bytes are gone, and the island comes back
        w.meshes.reconcile(new Map());
        w.meshes.sweep(1);
        w.meshes.sweep(2 + scene.DESIGN_KEEP_MS);
        ok(!w.meshes.stageStats().designs.length, `${engine}: el diseño sigue en la placa`);
        const asked = w.asked.length, again = fresh("refugio"), next = buffersOf(again), before = w.card().length;
        w.meshes.reconcile(island(recipe));
        ok(w.asked.length === asked + 1 && !scene.hasMeshes(recipe), `${engine}: la isla volvió y nadie pidió su malla`);
        w.meshes.load(again);
        w.all();
        while (w.meshes.pending()) w.frame();
        whole(w.card().slice(before), `${engine}, la isla que vuelve`);
        gone(next, "la isla que vuelve");
        ok(w.meshes.ready("a"), `${engine}: la isla no volvió a la escena`);
      }
      notes.push(`${engine}: quedan ${instant ? 0 : total} bytes`);
    } finally {
      if (!instant) Object.defineProperty(ArrayBuffer.prototype, "transfer", { value: transfer, writable: true, configurable: true });
    }
  }
  return `refugio, ${total} bytes; ${notes.join(", ")}; la placa recibe lo mismo`;
});

finish();
