// Fase 1 (C0): stub so the contract compiles. The voxel scene lane replaces this file.
import type { CreateWorld, WorldApi } from "../world-api";

export const createWorld: CreateWorld = (): WorldApi => ({
  setWorld() {},
  relay() {},
  focus() {},
  setAmbient() {},
  setMinimized() {},
  requestRender() {},
  resize() {},
  debug: () => ({ calls: 0, voxels: 0, islands: 0, packets: 0, pulses: 0, expansions: 0, frames: 0, fit: "", buildMs: 0 }),
});
