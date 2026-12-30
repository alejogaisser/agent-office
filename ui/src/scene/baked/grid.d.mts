export const material: Readonly<{
  air: 0; slate: 1; shale: 2; earth: 3; grass: 4; moss: 5; limestone: 6;
  root: 7; vine: 8; trunk: 9; leaves: 10; water: 11;
  ashlar: 12; smoothstone: 13; chiseled: 14; cobble: 15; cracked: 16; mossy: 17; copper: 18; oak: 19; gold: 20;
  glazed: 21; window: 22; wire: 23; lantern: 24; plaster: 25; roof: 26; pine: 27; cherry: 28;
  mistWater: 29; mistBlend: 30; mistTail: 31; foam: 32; slatework: 33; shalework: 34;
  snow: 35; ice: 36; sandstone: 37;
  tile: 38; brick: 39; timber: 40; hay: 41; wheat: 42; flowers: 43; sail: 44; log: 45;
  books: 46; hedge: 47; blossom: 48;
  orangeleaf: 49; goldleaf: 50; crystal: 51;
}>;
export const materialKind: readonly (string | null)[];
export const architecture: ReadonlySet<number>;
export const vegetation: ReadonlySet<number>;

export interface IslandGrid {
  seed: number;
  width: number;
  height: number;
  depth: number;
  minX: number;
  minY: number;
  minZ: number;
  cells: Uint8Array;
}

export interface IslandMetrics {
  seed: number;
  grid: number[];
  bytes: number;
  above: number;
  below: number;
  ratio: number;
  drips: number[];
  vegetation: { covered: number; total: number; pct: number };
  vines: { covered: number; total: number; pct: number };
  spills: number[];
}

export const MAX_CELLS: number;
export const neighbors: number[][];
export function gridIndex(grid: IslandGrid, x: number, y: number, z: number): number;
export function cellAt(grid: IslandGrid, x: number, y: number, z: number): number;
export function checkGridSize(width: number, height: number, depth: number): void;
export function encodeGrid(grid: IslandGrid): Uint8Array;
export function decodeGrid(bytes: Uint8Array): IslandGrid;
export function occupiedCells(grid: IslandGrid): { x: number; y: number; z: number; value: number }[];
export function measureGrid(grid: IslandGrid, bytes: number): IslandMetrics;
