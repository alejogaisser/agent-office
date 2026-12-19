export const material: Readonly<{
  air: 0; slate: 1; shale: 2; earth: 3; grass: 4; moss: 5; limestone: 6;
  root: 7; vine: 8; trunk: 9; leaves: 10; water: 11;
}>;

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

export const neighbors: number[][];
export function gridIndex(grid: IslandGrid, x: number, y: number, z: number): number;
export function cellAt(grid: IslandGrid, x: number, y: number, z: number): number;
export function encodeGrid(grid: IslandGrid): Uint8Array;
export function decodeGrid(bytes: Uint8Array): IslandGrid;
export function occupiedCells(grid: IslandGrid): { x: number; y: number; z: number; value: number }[];
export function measureGrid(grid: IslandGrid, bytes: number): IslandMetrics;
