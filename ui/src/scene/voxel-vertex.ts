// ADR 0059: a vertex of an island in 12 bytes. The format is only here: the mesher (voxel-mesh.ts) writes it, the shader
// (voxel-surfaces.ts) and whoever needs the faces of an island (persons, spray, tests) read it.
//
// One buffer per mesh, of six whole numbers of two bytes per vertex:
//   0–2  where it is, in half blocks from the middle of the island
//   3    the face of its block (3 bits), the corner of the face (2), the contact light (2) and the quarters of the sun it misses (3)
//   4    the layer of its material (8 bits) and the size of its block (7)
//   5    how much darker than its material it is, in ten-thousandths: 0 on every baked island
//
// Four vertices per face, and the same index for every mesh (`quadIndex`): it cuts each face from its first vertex to its
// last one, so a face that has to be cut the other way starts at another corner. Those two are always opposite corners.

export const VERTEX_WORDS = 6;
export const FACE_WORDS = 4 * VERTEX_WORDS;
/** A block goes from −REACH to REACH in each direction, and is up to SIZE_MAX wide: its corners always fit in two bytes. */
export const REACH = 16_000;
export const SIZE_MAX = 127;
const DARKEST = 10_000;

export interface RecipeMesh {
  vertices: Int16Array<ArrayBuffer>;
  /** The middle of its box: the renderer sorts by it, and the main thread does not go over every vertex to find it. */
  middle: Float32Array<ArrayBuffer>;
}

/** The faces of a block, in the order of three's BoxGeometry: +x, −x, +y, −y, +z, −z. */
export const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
/** The four corners of each face, x, y and z from the middle of its block (−1 or 1): `localCubePoint` of the shader, and the order of BoxGeometry too. */
export const CORNERS = Int8Array.from(FACES.flatMap(([x, y, z]) => [0, 1, 2, 3].flatMap((corner) => {
  const u = corner & 1 ? 1 : -1, v = corner < 2 ? 1 : -1;
  return x ? [x, v, -x * u] : y ? [u, y, -y * v] : [z * u, v, z];
})));
/**
 * The corner of each vertex of a face: cut from corner 0 to 3, and from 1 to 2. The card takes what is one for a whole triangle (its
 * tile, its tone) from its last vertex, and at a floating island the rounding of that depends on how high the vertex is: from 2 to 1
 * and not from 1 to 2, it is as high as with an index of its own for each cut.
 */
const CUTS = [[0, 1, 2, 3], [2, 0, 3, 1]] as const;

export const facesOf = ({ vertices }: RecipeMesh): number => vertices.length / FACE_WORDS;
export const trianglesOf = (mesh: RecipeMesh): number => 2 * facesOf(mesh);

/** The two triangles of each of the first `faces` faces of any mesh. */
export function quadIndex(faces: number): Uint32Array<ArrayBuffer> {
  const index = new Uint32Array(6 * faces);
  for (let at = 0, first = 0; at < index.length; at += 6, first += 4) {
    index[at] = index[at + 3] = first;
    index[at + 1] = first + 2;
    index[at + 2] = index[at + 4] = first + 3;
    index[at + 5] = first + 1;
  }
  return index;
}

/** The number of a material for `putFace`. */
export const materialWord = (layer: number, size: number): number => layer | size << 8;
export const shadeWord = (shade = 1): number => {
  const word = Math.round((1 - shade) * DARKEST);
  if (word !== word << 16 >> 16) throw new Error(`El tono ${shade} no entra en los datos de la isla`);
  return word;
};

/**
 * Writes a face at `at`: the middle of its block in half blocks, and for each corner its light, contact + 4 × quarters of missing sun.
 * It is cut along the brightest contact, or if there is none, along the most sun.
 */
export function putFace(out: Int16Array, at: number, x: number, y: number, z: number, size: number, face: number,
  material: number, shade: number, light: ArrayLike<number>): void {
  const contact = (light[0] & 3) + (light[3] & 3) - (light[1] & 3) - (light[2] & 3);
  const straight = contact > 0 || (contact === 0 && (light[0] >> 2) + (light[3] >> 2) < (light[1] >> 2) + (light[2] >> 2));
  const cut = CUTS[straight ? 0 : 1];
  for (let k = 0; k < 4; k++, at += VERTEX_WORDS) {
    const corner = cut[k], from = 3 * (4 * face + corner);
    out[at] = x + size * CORNERS[from];
    out[at + 1] = y + size * CORNERS[from + 1];
    out[at + 2] = z + size * CORNERS[from + 2];
    out[at + 3] = face | corner << 3 | light[corner] << 5;
    out[at + 4] = material;
    out[at + 5] = shade;
  }
}

/** A face: its middle, where it looks, and its material. */
export interface Face { x: number; y: number; z: number; nx: number; ny: number; nz: number; layer: number; size: number; shade: number }

/** Reads face `index` into `face`, that is given back: whoever goes over all of them uses the same one. */
export function readFace({ vertices }: RecipeMesh, index: number, face = {} as Face): Face {
  const at = index * FACE_WORDS, last = at + 3 * VERTEX_WORDS;
  face.x = (vertices[at] + vertices[last]) / 4;
  face.y = (vertices[at + 1] + vertices[last + 1]) / 4;
  face.z = (vertices[at + 2] + vertices[last + 2]) / 4;
  [face.nx, face.ny, face.nz] = FACES[vertices[at + 3] & 7];
  face.layer = vertices[at + 4] & 255;
  face.size = vertices[at + 4] >> 8;
  face.shade = (DARKEST - vertices[at + 5]) / DARKEST;
  return face;
}

/** The four corners of a face in their order, however it is cut: where each one is, its contact light (0–3) and the quarters of the sun it misses. */
export function readCorners({ vertices }: RecipeMesh, index: number): { x: number; y: number; z: number; contact: number; dark: number }[] {
  const out = [];
  for (let k = 0; k < 4; k++) {
    const [x, y, z, bits] = vertices.subarray(index * FACE_WORDS + k * VERTEX_WORDS);
    out[bits >> 3 & 3] = { x: x / 2, y: y / 2, z: z / 2, contact: bits >> 5 & 3, dark: bits >> 7 };
  }
  return out;
}

/**
 * The same, for the shaders. `voxelData` is numbers 2 to 5: the card wants attributes of two or four numbers that start every four
 * bytes, so it brings z again. After `readVoxel()` everything has the value the attributes of before had.
 */
export const VOXEL_VERTEX = `
  attribute vec4 voxelData;
  vec3 voxelPosition;
  vec3 voxelNormal;
  vec2 voxelCorner; // the uv of the vertex in its face
  vec4 voxelSurface; // layer, shade, height in its block (-0.5 or 0.5) and size of the block
  vec2 voxelLight; // contact light 0-3 and quarters of the sun it misses
  vec3 localCubePoint(vec3 normal, vec2 uv) {
    vec2 face = uv - 0.5;
    if (normal.x != 0.0) return vec3(normal.x * 0.5, face.y, -normal.x * face.x);
    if (normal.y != 0.0) return vec3(face.x, normal.y * 0.5, -normal.y * face.y);
    return vec3(normal.z * face.x, face.y, normal.z * 0.5);
  }
  void readVoxel() {
    int bits = int(voxelData.y);
    int material = int(voxelData.z);
    int face = bits & 7;
    int corner = (bits >> 3) & 3;
    float side = (face & 1) == 0 ? 1.0 : -1.0;
    voxelPosition = position * 0.5;
    voxelNormal = vec3(face < 2 ? side : 0.0, (face >> 1) == 1 ? side : 0.0, face > 3 ? side : 0.0);
    voxelCorner = vec2(float(corner & 1), float(1 - (corner >> 1)));
    voxelSurface = vec4(float(material & 255), 1.0 - voxelData.w * ${1 / DARKEST}, localCubePoint(voxelNormal, voxelCorner).y, float(material >> 8));
    voxelLight = vec2(float((bits >> 5) & 3), float(bits >> 7));
  }
`;
