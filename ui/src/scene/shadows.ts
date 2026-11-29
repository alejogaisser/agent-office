import * as THREE from "three";

function disk(): THREE.BufferGeometry {
  const pos = [0, 0, 0], rgba = [0, 0, 0, 0.27], index: number[] = [];
  const sides = 16;
  for (const [radius, alpha] of [[0.55, 0.22], [1, 0]]) {
    for (let i = 0; i < sides; i++) {
      const angle = i * Math.PI * 2 / sides;
      pos.push(radius * Math.cos(angle), 0, radius * Math.sin(angle));
      rgba.push(0, 0, 0, alpha);
    }
  }
  for (let i = 0; i < sides; i++) {
    const a = i + 1, b = (i + 1) % sides + 1;
    index.push(0, b, a, a, b, b + sides, a, b + sides, a + sides);
  }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pos, 3))
    .setAttribute("color", new THREE.Float32BufferAttribute(rgba, 4)).setIndex(index);
}

const geo = disk();
const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
const tmp = new THREE.Object3D();

function put(mesh: THREE.InstancedMesh, index: number, x: number, y: number, z: number, w: number, d: number): void {
  tmp.position.set(x, y, z);
  tmp.scale.set(w, 1, d);
  tmp.updateMatrix();
  mesh.setMatrixAt(index, tmp.matrix);
}

export function furnitureShadows(bounds: THREE.Box3[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, bounds.length);
  const c = new THREE.Vector3(), s = new THREE.Vector3();
  bounds.forEach((b, i) => {
    b.getCenter(c); b.getSize(s);
    put(mesh, i, c.x, 0.038, c.z, s.x / 2 + 0.16, s.z / 2 + 0.16);
  });
  return mesh;
}

export class PeopleShadows {
  private mesh: THREE.InstancedMesh | null = null;

  update(scene: THREE.Scene, roots: THREE.Object3D[]): void {
    if (!this.mesh || roots.length > this.mesh.instanceMatrix.count) {
      this.dispose();
      this.mesh = new THREE.InstancedMesh(geo, mat, Math.max(16, roots.length));
      this.mesh.frustumCulled = false;
      this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(this.mesh);
    }
    const mesh = this.mesh;
    mesh.count = roots.length;
    roots.forEach(({ position, scale }, i) =>
      put(mesh, i, position.x, 0.047, position.z, 0.42 * scale.x, 0.33 * scale.z));
    mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh?.removeFromParent();
    this.mesh?.dispose();
    this.mesh = null;
  }
}
