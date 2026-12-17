import { BufferAttribute, BufferGeometry, Color, Group, Mesh, type Scene } from "three";
import type { Island } from "./voxel-layout";
import type { RecipeMesh } from "./voxel-mesh";
import type { RecipeId } from "./voxel-recipes";
import { islandDepthMaterial, islandSurfaces, type IslandUniforms } from "./voxel-surfaces";

function geometryFor(mesh: RecipeMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(mesh.positions, 3));
  geometry.setAttribute("normal", new BufferAttribute(mesh.normals, 3));
  geometry.setAttribute("uv", new BufferAttribute(mesh.uvs, 2));
  geometry.setAttribute("voxelSurface", new BufferAttribute(mesh.surfaces, 4));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  return geometry;
}

const working = new Color(1, 1, 1);
const dormant = new Color(0.43, 0.46, 0.53);

export function islandMeshes(scene: Scene, surfaces: ReturnType<typeof islandSurfaces>) {
  const geometry = new Map<RecipeId, BufferGeometry[]>();
  const instances = new Map<string, { id: RecipeId; group: Group; uniforms: IslandUniforms }>();
  let compiledRecipes = 0;

  function remove(id: string): void {
    const instance = instances.get(id);
    if (!instance) return;
    for (const mesh of instance.group.children as Mesh<BufferGeometry, ReturnType<typeof surfaces.create>>[]) {
      mesh.material.dispose();
      mesh.customDepthMaterial?.dispose();
    }
    scene.remove(instance.group);
    instances.delete(id);
  }

  return {
    reconcile(islands: Map<string, Island>) {
      for (const id of instances.keys()) if (!islands.has(id)) remove(id);
      for (const [id, island] of islands) {
        const recipe = island.recipe;
        const previous = instances.get(id);
        if (previous?.id === recipe.id) {
          previous.group.position.copy(island.center);
          continue;
        }
        remove(id);
        let shapes = geometry.get(recipe.id);
        if (!shapes) {
          shapes = [geometryFor(recipe.solid), geometryFor(recipe.liquid)];
          geometry.set(recipe.id, shapes);
          compiledRecipes++;
        }
        const uniforms: IslandUniforms = {
          cut: { value: recipe.top }, tint: { value: working }, dormant: { value: false },
        };
        const group = new Group();
        group.name = `island:${id}`;
        group.position.copy(island.center);
        shapes.forEach((shape, i) => {
          if (!shape.index?.count) return;
          const liquid = i === 1;
          const mesh = new Mesh(shape, surfaces.create(uniforms, liquid));
          mesh.castShadow = !liquid;
          mesh.receiveShadow = true;
          mesh.frustumCulled = false;
          if (!liquid) mesh.customDepthMaterial = islandDepthMaterial(uniforms);
          group.add(mesh);
        });
        scene.add(group);
        instances.set(id, { id: recipe.id, group, uniforms });
      }
    },
    apply(island: Island, cut: number) {
      const { uniforms } = instances.get(island.model.agentId)!;
      const off = island.model.mark === "done";
      uniforms.cut.value = cut;
      uniforms.dormant.value = off;
      uniforms.tint.value = off ? dormant : working;
    },
    builds: () => compiledRecipes,
    dormant: (id: string) => instances.get(id)?.uniforms.dormant.value ?? false,
    dispose() {
      for (const id of instances.keys()) remove(id);
      for (const shapes of geometry.values()) for (const shape of shapes) shape.dispose();
      surfaces.dispose();
    },
  };
}
