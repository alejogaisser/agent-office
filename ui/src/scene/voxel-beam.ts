import {
  BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial, Vector2,
  type Color, type Vector3,
} from "three";

export interface VoxelBeamStrip {
  points: readonly Vector3[];
  shown: number;
  colors: readonly Color[];
  strength: readonly number[];
}

const vertexShader = /* glsl */ `
  uniform vec2 viewport;
  attribute vec3 tangent;
  attribute vec3 tint;
  attribute vec3 profile;
  varying vec3 vTint;
  varying vec3 vProfile;

  void main() {
    vec4 center = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vec2 direction = (projectionMatrix * modelViewMatrix * vec4(tangent, 0.0)).xy * viewport;
    vec2 normal = vec2(-direction.y, direction.x) * inversesqrt(max(dot(direction, direction), 0.000001));
    float haloRadius = mix(3.6, 5.0, profile.z);
    center.xy += normal * profile.x * haloRadius * 2.0 / viewport * center.w;
    gl_Position = center;
    vTint = tint;
    vProfile = profile;
  }
`;

const fragmentShader = /* glsl */ `
  uniform float phase;
  varying vec3 vTint;
  varying vec3 vProfile;

  void main() {
    float edge = abs(vProfile.x);
    float distance = vProfile.y;
    float strength = vProfile.z;
    float feather = clamp(fwidth(edge), 0.006, 0.20);
    float coreWidth = mix(0.23, 0.30, strength);
    float core = 1.0 - smoothstep(coreWidth - feather, coreWidth + feather, edge);
    float halo = (1.0 - smoothstep(0.05, 1.0, edge)) * mix(0.23, 0.51, strength);
    // Glints flicker in place. The travelling crest is what shows direction.
    float stripe = 1.0 - smoothstep(0.06, 0.20, abs(vProfile.x - 0.56));
    float spacing = abs(fract(distance * 0.51) - 0.5);
    float studs = stripe * (1.0 - smoothstep(0.07, 0.19, spacing));
    float glint = studs * mix(0.06, 0.42 + 0.17 * sin(distance * 1.4 + phase * 7.0), strength);
    float opacity = max(max(halo, glint), core * mix(0.82, 1.0, strength));
    vec3 color = mix(vTint * 0.74, vTint, max(core, glint));
    color = mix(color, vec3(1.0), max(core * mix(0.11, 0.25, strength), glint * 0.32));
    gl_FragColor = vec4(color, opacity);
    #include <colorspace_fragment>
  }
`;

function dynamicAttribute(length: number): BufferAttribute {
  return new BufferAttribute(new Float32Array(length * 3), 3).setUsage(DynamicDrawUsage);
}

export function createVoxelBeam() {
  const viewport = new Vector2(1, 1);
  const material = new ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: { phase: { value: 0 }, viewport: { value: viewport } },
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    forceSinglePass: true,
  });
  const mesh = new Mesh(new BufferGeometry(), material);
  mesh.name = "voxel-route-beams";
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.onBeforeRender = (renderer) => {
    renderer.getSize(viewport);
    viewport.set(Math.max(1, viewport.x), Math.max(1, viewport.y));
    material.uniformsNeedUpdate = true;
  };
  let capacity = 0;

  function update(strips: readonly VoxelBeamStrip[]): void {
    let pointCount = 0;
    for (const { points, shown } of strips) {
      const count = Math.min(shown, points.length);
      if (count > 1) pointCount += count;
    }
    mesh.visible = pointCount > 0;
    if (pointCount === 0) return;
    if (pointCount > capacity) {
      capacity = Math.max(64, 2 ** Math.ceil(Math.log2(pointCount)));
      const geometry = new BufferGeometry();
      for (const key of ["position", "tangent", "tint", "profile"]) {
        geometry.setAttribute(key, dynamicAttribute(capacity * 2));
      }
      geometry.setIndex(new BufferAttribute(new Uint32Array(capacity * 6), 1).setUsage(DynamicDrawUsage));
      mesh.geometry.dispose();
      mesh.geometry = geometry;
    }

    const geometry = mesh.geometry;
    const position = geometry.getAttribute("position") as BufferAttribute;
    const tangent = geometry.getAttribute("tangent") as BufferAttribute;
    const tint = geometry.getAttribute("tint") as BufferAttribute;
    const profile = geometry.getAttribute("profile") as BufferAttribute;
    const indices = geometry.getIndex()!;
    let vertex = 0, index = 0;
    for (const { points, shown, colors, strength } of strips) {
      const count = Math.min(shown, points.length);
      if (count < 2) continue;
      let distance = 0;
      for (let i = 0; i < count; i++) {
        const point = points[i];
        const before = points[Math.max(0, i - 1)];
        const after = points[Math.min(points.length - 1, i + 1)];
        const color = colors[i];
        if (i > 0) distance += point.distanceTo(before);
        if (i > 0) {
          indices.setX(index++, vertex - 2);
          indices.setX(index++, vertex - 1);
          indices.setX(index++, vertex);
          indices.setX(index++, vertex - 1);
          indices.setX(index++, vertex + 1);
          indices.setX(index++, vertex);
        }
        for (let side = -1; side <= 1; side += 2) {
          position.setXYZ(vertex, point.x, point.y, point.z);
          tangent.setXYZ(vertex, after.x - before.x, after.y - before.y, after.z - before.z);
          tint.setXYZ(vertex, color.r, color.g, color.b);
          profile.setXYZ(vertex, side, distance, strength[i]);
          vertex++;
        }
      }
    }
    geometry.setDrawRange(0, index);
    for (const attribute of [position, tangent, tint, profile]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, vertex * 3);
      attribute.needsUpdate = true;
    }
    indices.clearUpdateRanges();
    indices.addUpdateRange(0, index);
    indices.needsUpdate = true;
  }

  return {
    mesh,
    update,
    setTime(seconds: number): void {
      material.uniforms.phase.value = seconds;
    },
  };
}
