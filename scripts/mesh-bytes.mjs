// What the mesh of each island weighs on the card, for the browser tests to compare with what they see there, and how they break it
// on purpose. The faces are the ones the mesher of before makes (mesh-before.ts) and the bytes the ones of the format (ADR 0059),
// written here again: nothing comes from the code that is tested.
import { loadGrid, loadScene } from "./scene-kit.mjs";

/** Four vertices of six numbers of two bytes, and six indices of four bytes. */
const FACE_BYTES = 4 * 6 * 2, INDEX_BYTES = 6 * 4;

let known;
/** `of`: island → its meshes `{ name, bytes }`, up close to far, solid and liquid, without the empty ones. `index`: the one they all share, as long as the biggest mesh. */
export const meshBytes = () => known ??= (async () => {
  const before = await loadScene({ "../../../scripts/mesh-before.ts": "blocksOf, meshRecipeData", "voxel-recipes.ts": "recipeFromBlocks, recipeIds", "voxel-materials.ts": "voxelKinds" });
  const of = new Map(before.recipeIds.map((id) => {
    const recipe = before.meshRecipeData(before.recipeFromBlocks(id, before.blocksOf(loadGrid(id))), before.voxelKinds);
    return [id, [recipe, ...recipe.detail].flatMap((level, l) => ["solid", "liquid"].map((part) => ({ name: `${id} ${["near", "mid", "far"][l]} ${part}`, faces: level[part].indices.length / 6 })))
      .filter(({ faces }) => faces).map(({ name, faces }) => ({ name, bytes: faces * FACE_BYTES, faces }))];
  }));
  return { of, index: Math.max(...[...of.values()].flat().map(({ faces }) => faces)) * INDEX_BYTES };
})();
export const sumOf = (meshes) => meshes.reduce((sum, { bytes }) => sum + bytes, 0);

// The changes are made to the code vite gives to the page of a test, never to the files.
const ISLANDS = "voxel-islands.ts", SOURCE = "voxel-mesh-source.ts";
/** One mesh goes up per frame, so a design is seen half loaded: today they all fit in one frame. */
export const SLOW = [{ file: ISLANDS, from: "STAGE_BYTES = 4 * 1024 * 1024", to: "STAGE_BYTES = 1" }];
/**
 * `MESH_DAMAGE=<name>` breaks one thing, for the case that has to notice it:
 *   no-carga           fixes.stage (test-ambient.mjs) and design.use (test-detail.mjs): a mesh never goes to the card
 *   no-suelta-placa    design.use: a mesh stays on the card when its design leaves
 *   no-suelta-pagina   design.free: a mesh stays in the page after the boot
 *   dibuja-de-mas      design.use: an island draws twice the vertices it has, and the index, that is long enough, does not tell
 *   sin-frenar         design.free: the uploads are as fast as in the app, and nothing is seen half loaded
 */
export const DAMAGE = {
  "no-carga": [{ file: ISLANDS, from: "if (!array.byteLength || uploaded(array)) return;", to: 'if (!array.byteLength || uploaded(array) || (recipe.id === "plaza" && l === 2 && p === 0)) return;' }],
  "no-suelta-placa": [{ file: ISLANDS, from: " shape.setIndex(null);", to: " if (shape === design.shapes[2][0]) continue; shape.setIndex(null);" }],
  "no-suelta-pagina": [{ file: SOURCE, from: "meshArrays(recipe).forEach(freeBuffer);", to: 'meshArrays(recipe).slice(recipe.id === "refugio" ? 1 : 0).forEach(freeBuffer);' }],
  "dibuja-de-mas": [{ file: ISLANDS, from: "shape.setDrawRange(0, indicesOf(shape));", to: "shape.setDrawRange(0, 2 * indicesOf(shape));" }],
  "sin-frenar": [], // `SLOW` is left out
};
const asked = process.env.MESH_DAMAGE || "";
if (asked && !DAMAGE[asked]) throw new Error(`MESH_DAMAGE=${asked}: es ${Object.keys(DAMAGE).join(", ")}`);
if (asked) console.log(`MESH_DAMAGE=${asked}: la prueba tiene que fallar`);
/** Changes in a text; each one is there once, or the test would look at code that is not changed. */
export const changed = (text, changes) => changes.reduce((now, { file, from, to }) => {
  if (now.split(from).length !== 2) throw new Error(`en ${file} no está una sola vez: ${from}`);
  return now.replace(from, () => to);
}, text);
/** For a page or a context, before it opens: it gets the code with `changes` and with what MESH_DAMAGE asks for. The answer throws if it did not. */
export async function serveChanged(target, changes = []) {
  const all = [...asked === "sin-frenar" ? [] : changes, ...asked ? DAMAGE[asked] : []], wrong = new Map();
  for (const file of new Set(all.map((change) => change.file))) {
    wrong.set(file, "la página no lo pidió");
    await target.route((url) => url.pathname.endsWith(`/scene/${file}`), async (route) => {
      const response = await route.fetch();
      let body = await response.text();
      try {
        body = changed(body, all.filter((change) => change.file === file));
        wrong.delete(file);
      } catch (e) {
        wrong.set(file, e.message);
      }
      await route.fulfill({ response, body });
    });
  }
  return () => { for (const [file, why] of wrong) throw new Error(`no se pudo cambiar ${file}: ${why}`); };
}
