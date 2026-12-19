import type { VoxelKind } from "../voxel-materials";

export type KitKind = "limestone" | "smoothstone" | "chiseled" | "cobble" | "cracked" | "mossy" | "shale" | "slate"
  | "copper" | "oak" | "gold" | "glazed" | "window" | "wire" | "lantern" | "plaster" | "roof";
export type Rotation = 0 | 90 | 180 | 270;
export interface KitBlock { readonly x: number; readonly y: number; readonly z: number; readonly kind: KitKind }
export interface KitPiece { readonly name: string; readonly blocks: readonly KitBlock[] }
export interface KitBounds {
  minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number;
  width: number; height: number; depth: number;
}
export interface KitPlacement { x?: number; y?: number; z?: number; rotation?: Rotation }

export interface WallOptions { length?: number; height?: number; thickness?: number; kind?: KitKind; cap?: KitKind; crenels?: boolean }
export interface ArchOptions {
  span?: number; height?: number; pier?: number; crown?: number; thickness?: number;
  kind?: KitKind; keystone?: KitKind; fill?: KitKind | null;
}
export interface ColumnOptions { height?: number; radius?: number; kind?: KitKind; capital?: KitKind }
export interface ButtressOptions { height?: number; depth?: number; width?: number; kind?: KitKind; cap?: KitKind }
export interface SpireOptions { radius?: number; height?: number; kind?: KitKind; tip?: KitKind; tipHeight?: number }
export interface DomeOptions { radius?: number; kind?: KitKind; finial?: KitKind; finialHeight?: number }
export interface GableRoofOptions { span?: number; length?: number; overhang?: number; kind?: KitKind; ridge?: KitKind; gable?: KitKind }
export interface TimberFrameOptions { length?: number; height?: number; beam?: KitKind; infill?: KitKind }
export interface RailingOptions { length?: number; post?: KitKind; rail?: KitKind; baluster?: KitKind }
export interface StairsOptions { width?: number; rise?: number; kind?: KitKind; tread?: KitKind }

export interface CatalogPart {
  readonly piece: string;
  readonly options: Readonly<Record<string, unknown>>;
  readonly at: Required<KitPlacement>;
}
export interface CatalogExhibit {
  readonly id: string;
  readonly label: string;
  readonly row: "back" | "front";
  readonly parts: readonly CatalogPart[];
}

export const kitKinds: readonly KitKind[];
export const kitPieceNames: readonly ["wall", "arch", "column", "buttress", "spire", "dome", "gableRoof", "timberFrame", "railing", "stairs"];
export const catalogSpec: readonly CatalogExhibit[];

export function wall(o?: WallOptions): KitPiece;
export function arch(o?: ArchOptions): KitPiece;
export function column(o?: ColumnOptions): KitPiece;
export function buttress(o?: ButtressOptions): KitPiece;
export function spire(o?: SpireOptions): KitPiece;
export function dome(o?: DomeOptions): KitPiece;
export function gableRoof(o?: GableRoofOptions): KitPiece;
export function timberFrame(o?: TimberFrameOptions): KitPiece;
export function railing(o?: RailingOptions): KitPiece;
export function stairs(o?: StairsOptions): KitPiece;

export function transform(piece: KitPiece, at?: KitPlacement): KitPiece;
export function compose(name: string, parts: readonly KitPiece[]): KitPiece;
export function bounds(piece: KitPiece): KitBounds;
/** La tira de aire más ancha en y=minY, entre bloques, en la capa z del frente. */
export function archOpening(piece: KitPiece): number;
/** height / max(width, depth). */
export function spireRatio(piece: KitPiece): number;
export function buildPart(part: CatalogPart): KitPiece;
export function buildExhibit(spec: CatalogExhibit): KitPiece;
