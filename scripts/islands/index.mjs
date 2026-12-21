// F8: registro de las islas de rol. `bakeRoleIsland(role, seed)` valida el rol y la semilla, llama al compositor del rol
// y recorta la grilla al bloque más alto + 2. Puro y determinista; los errores empiezan con `island: `.
import { compose as estudio } from "./roles/estudio.mjs";
import { compose as radar } from "./roles/radar.mjs";
import { compose as taller } from "./roles/taller.mjs";
import { compose as banco } from "./roles/banco.mjs";
import { compose as puesto } from "./roles/puesto.mjs";
import { compose as archivo } from "./roles/archivo.mjs";
import { compose as refugio } from "./roles/refugio.mjs";
import { compose as plaza } from "./roles/plaza.mjs";

// Plant and seed of each role (the old `profiles` of bake-islands.mjs) and its compositor.
export const ROLE_PROFILES = Object.freeze({
  estudio: Object.freeze({ width: 48, depth: 44, seed: 223, compose: estudio }),
  taller: Object.freeze({ width: 56, depth: 46, seed: 277, compose: taller }),
  banco: Object.freeze({ width: 48, depth: 48, seed: 331, compose: banco }),
  radar: Object.freeze({ width: 40, depth: 40, seed: 397, compose: radar }),
  archivo: Object.freeze({ width: 54, depth: 48, seed: 449, compose: archivo }),
  puesto: Object.freeze({ width: 44, depth: 52, seed: 503, compose: puesto }),
  refugio: Object.freeze({ width: 42, depth: 40, seed: 557, compose: refugio }),
  plaza: Object.freeze({ width: 30, depth: 30, seed: 613, compose: plaza }),
});

export function bakeRoleIsland(role, seed = ROLE_PROFILES[role]?.seed) {
  if (!Object.hasOwn(ROLE_PROFILES, role)) throw new Error(`island: rol desconocido ${String(role)}`);
  if (!Number.isInteger(seed) || seed < 1 || seed > 0xffffffff) {
    throw new Error(`island: seed debe ser un entero entre 1 y 4294967295 (recibido ${String(seed)})`);
  }
  const profile = ROLE_PROFILES[role];
  if (!profile.compose) throw new Error(`island: ${role} todavía no tiene compositor`);
  const { grid, features } = profile.compose(seed, profile);
  if (grid.width !== profile.width || grid.depth !== profile.depth) {
    throw new Error(`island.${role}: planta ${grid.width}×${grid.depth} distinta de ${profile.width}×${profile.depth}`);
  }
  // Crop to the highest block + 2.
  const plane = grid.width * grid.depth;
  let top = grid.minY;
  for (let y = grid.minY + grid.height - 1; y >= grid.minY; y--) {
    const start = (y - grid.minY) * plane;
    if (grid.cells.subarray(start, start + plane).some((v) => v)) { top = y; break; }
  }
  const height = Math.min(grid.height, top + 2 - grid.minY + 1);
  return { grid: { ...grid, height, cells: grid.cells.slice(0, height * plane) }, features };
}
