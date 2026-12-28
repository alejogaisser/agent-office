#!/usr/bin/env node
// Fast Node tests of the cube mesher (ui/src/scene/voxel-mesh.ts), without a browser: faces, culling, liquids, the contact
// shadow and the shadow of the sun (ADR 0057). Output: `CHECK <name> ok` or `FAIL <name>: <why>`; exit 1 if any fails.
//
//   node scripts/test-mesh.mjs        (or `npm run test:mesh` from ui/)
import { check, finish, loadGrid, loadScene, ok, random, throwsWith } from "./scene-kit.mjs";

const scene = await loadScene({ "voxel-mesh.ts": "SUN, meshBlocks, meshRecipeData, packBlocks", "voxel-materials.ts": "voxelKinds",
  "voxel-mesh-batch.ts": "blocksOf, buildRoleBatch", "voxel-recipes.ts": "recipeFromBlocks", "voxel-people.ts": "peoplePlaces, peopleZones, topAt",
  "voxel-agents.ts": "agentSpots, walkableCells", "voxel-labels.ts": "outlineOf", "voxel-camera.ts": "hitIsland",
  "voxel-layout.ts": "covered, makeRoute", three: "Ray, Vector3" });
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

finish();
