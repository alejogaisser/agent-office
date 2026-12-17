import {
  BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial,
  type Color, type Vector3,
} from "three";

export interface VoxelBeamStrip {
  points: readonly Vector3[];
  shown: number;
  colors: readonly Color[];
  strength: readonly number[];
}

const vertexShader = /* glsl */ `
  attribute vec3 tangent;
  attribute vec3 tint;
  attribute vec3 profile;
  varying vec3 vTint;
  varying vec3 vProfile;

  void main() {
    vec3 center = (modelViewMatrix * vec4(position, 1.0)).xyz;
    vec2 direction = (modelViewMatrix * vec4(tangent, 0.0)).xy;
    vec2 normal = vec2(-direction.y, direction.x) * inversesqrt(max(dot(direction, direction), 0.000001));
    center.xy += normal * profile.x * mix(0.50, 0.72, profile.z);
    gl_Position = projectionMatrix * vec4(center, 1.0);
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
    float coreWidth = mix(0.15, 0.22, strength);
    float core = 1.0 - smoothstep(coreWidth - feather, coreWidth + feather, edge);
    float haze = (1.0 - smoothstep(0.02, 1.0, edge)) * (0.13 + strength * 0.34);
    float sparkle = smoothstep(0.68, 1.0, sin(distance * 4.1 - phase * 8.0)) * strength;
    vec3 color = mix(vTint, vec3(1.0), core * strength * (0.12 + sparkle * 0.22));
    float opacity = max(haze, core * (0.60 + strength * 0.36));
    gl_FragColor = vec4(color, opacity);
    #include <colorspace_fragment>
  }
`;

function dynamicAttribute(length: number): BufferAttribute {
  return new BufferAttribute(new Float32Array(length * 3), 3).setUsage(DynamicDrawUsage);
}

export function createVoxelBeam() {
  const material = new ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: { phase: { value: 0 } },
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
