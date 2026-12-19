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
  geometry.setAttribute("voxelOcclusion", new BufferAttribute(mesh.occlusion, 1));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  return geometry;
}

const working = new Color(1, 1, 1);
const dormant = new Color(0.43, 0.46, 0.53);

export function islandMeshes(scene: Scene, surfaces: ReturnType<typeof islandSurfaces>) {
  const geometry = new Map<RecipeId, BufferGeometry[]>();
  const instances = new Map<string, { id: RecipeId; group: Group; uniforms: IslandUniforms }>();
  let primer: ReturnType<typeof createParts> | undefined;

  function disposeGroup(group: Group): void {
    for (const mesh of group.children as Mesh<BufferGeometry, ReturnType<typeof surfaces.create>>[]) {
      mesh.material.dispose();
      mesh.customDepthMaterial?.dispose();
    }
    scene.remove(group);
  }

  function remove(id: string): void {
    const instance = instances.get(id);
    if (!instance) return;
    disposeGroup(instance.group);
    instances.delete(id);
  }

  function shapesFor(recipe: Island["recipe"]): BufferGeometry[] {
    let shapes = geometry.get(recipe.id);
    if (!shapes) {
      shapes = [geometryFor(recipe.solid), geometryFor(recipe.liquid)];
      geometry.set(recipe.id, shapes);
    }
    return shapes;
  }

  function createParts(shapes: BufferGeometry[], top: number) {
    const uniforms: IslandUniforms = {
      cut: { value: top }, tint: { value: working }, dormant: { value: false },
    };
    const group = new Group();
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
    return { group, uniforms };
  }

  function whileAttached(group: Group, run: () => void): void {
    scene.add(group);
    try {
      run();
    } finally {
      scene.remove(group);
    }
  }

  return {
    precompile(cube: BufferGeometry, compile: () => void) {
      primer ??= createParts([cube, cube], 0);
      whileAttached(primer.group, compile);
    },
    prime(recipe: Island["recipe"], draw: () => void) {
      // The retained materials keep the shared programs alive across session switches.
      const shapes = shapesFor(recipe);
      primer ??= createParts(shapes, recipe.top);
      primer.uniforms.cut.value = recipe.top;
      primer.group.children.forEach((child, index) => {
        (child as Mesh).geometry = shapes[index];
      });
      for (const shape of shapes) shape.setDrawRange(0, 3);
      try {
        whileAttached(primer.group, draw);
      } finally {
        for (const shape of shapes) shape.setDrawRange(0, Infinity);
      }
    },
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
        const instance = { id: recipe.id, ...createParts(shapesFor(recipe), recipe.top) };
        const { group } = instance;
        group.name = `island:${id}`;
        group.position.copy(island.center);
        scene.add(group);
        instances.set(id, instance);
      }
    },
    apply(island: Island, cut: number) {
      const { uniforms } = instances.get(island.model.agentId)!;
      const off = island.model.mark === "done";
      uniforms.cut.value = cut;
      uniforms.dormant.value = off;
      uniforms.tint.value = off ? dormant : working;
    },
    builds: () => geometry.size,
    dormant: (id: string) => instances.get(id)?.uniforms.dormant.value ?? false,
    dispose() {
      for (const id of instances.keys()) remove(id);
      if (primer) disposeGroup(primer.group);
      for (const shapes of geometry.values()) for (const shape of shapes) shape.dispose();
      surfaces.dispose();
    },
  };
}
