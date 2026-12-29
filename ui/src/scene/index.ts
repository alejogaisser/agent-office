import {
  ACESFilmicToneMapping, BoxGeometry, type BufferGeometry, Color, DirectionalLight, DynamicDrawUsage, FogExp2,
  HemisphereLight, InstancedMesh, Matrix4, MathUtils, Mesh, MeshBasicMaterial, MOUSE, PerspectiveCamera, Raycaster, Scene, Spherical, SRGBColorSpace,
  TOUCH, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  FIELD_OF_VIEW, fitPerspective, hitIsland, islandBounds, islandBox, keepCameraClear, MAX_DISTANCE, MAX_ELEVATION,
  MIN_DISTANCE, MIN_ELEVATION, OVERVIEW_DIRECTION, type CameraPose,
} from "./voxel-camera";
import "./labels.css";
import type { IslandModel, PersonModel, WorldModel } from "../view-models";
import type { CreateWorld, RelayEvent, TravelDir, WorldApi } from "../world-api";
import { createDrawGuard } from "./draw-guard";
import { createVoxelBeam, type VoxelBeamStrip } from "./voxel-beam";
import { holdBuffer } from "./voxel-buffers";
import { initVoxelDebug } from "./voxel-debug";
import { createFrame } from "./voxel-frame";
import { islandMeshes, STAGE_BYTES, TINTS, type StageStats } from "./voxel-islands";
import { SUN, type MeshedRecipe } from "./voxel-mesh";
import { buildRoleBatch, isMeshBatch, type MeshBatch, type MeshRequest } from "./voxel-mesh-batch";
import { createMeshSource, createMeshWorker, dropMeshes, hasMeshes, meshArrays } from "./voxel-mesh-source";
import type { IslandMetrics } from "./baked/grid.mjs";
import type { KitCatalogMetrics } from "../dev/kit-catalog";
import {
  chooseOverview, createIsland, hubModels, isHub, legacyFitPoints, makeRoute, pathLegs, routeKey, terraceGapRatio, warmTerraceOrder,
  type Island, type LegacyFit, type OverviewChoice, type Route,
} from "./voxel-layout";
import { voxelKinds, voxelMaterial, voxelTraceMaterial, type VoxelKind } from "./voxel-materials";
import { HUB_RECIPE, recipeId, recipeIds, type Block, type RecipeId } from "./voxel-recipes";
import {
  DRAG_SLOP, dragShift, dragTurns, glideStep, handTarget, heading, keepInSight, keepOwed, owedAt, type Owed, KEY_STEP_MS, KEY_TAP_MS, keyDirection, keyDrag, keyTurn, panArea,
  readWheel, releaseSpeed, SWIPE_MS, trailOf, type DragStep, type PanArea, type Pixels, type Shift, type WheelSwipe,
} from "./voxel-pan";
import { createVoxelSky } from "./voxel-sky";
import { createCloudVeil } from "./voxel-veil";
import {
  TRAVEL_COMPILES_PER_FRAME, TRAVEL_HOLD_MAX_MS, TRAVEL_LABELS_PER_FRAME, TRAVEL_PREP_SLICE_MS, tripHoldStart,
  tripOffset, tripPhase, type Trip, type TripState,
} from "./voxel-travel";
import { createPreloader, layoutJob, worldSignature, type LayoutJob, type PreparedWorld } from "./voxel-preload";
import { applyAtmosphere, fogDensity } from "./voxel-atmosphere";
import { getAtmosphere, onAtmosphere, setAtmosphere, type AtmosphereId } from "../atmosphere";
import { drawnBox, outOfFrame, type Trim } from "./voxel-detail";
import { islandSurfaces } from "./voxel-surfaces";
import { dragKnown, getDrag, getMotion, getWheel, onDrag, onMotion, setDrag, setMotion, type MotionPrefs } from "../motion-prefs";
import {
  autoOrbitAngle, eventProgress, islandLift, markDim, markEvent, markLift, markMoving, nextStep, PHASE_HZ, quantize, REST_HZ, routeLift, TRAVEL_MS,
  worldClocks, type MarkState,
} from "./voxel-motion";
import {
  contains, convexHull, outlineOf, overlaps, projectPoints, SIGN_DONE, SIGN_IDLE, SIGN_KEEP, SIGN_WORK, tagsMax, type IslandShape, type Outline, type Rect, type Size,
} from "./voxel-labels";
import { anyInSight, awayStates, createNotices, holdsOverview, inTurn, mayUncover, offscreenGroups, poseOver, uncover, type AwayGroup, type Subject } from "./voxel-offscreen";
import { createSigns, createTags, figureOf, type SignOrder, type TagText } from "./voxel-signs";
import { createLife } from "./voxel-life";
import { AGENT_SCALE, agentState, createAgents, FIGURE_TOP, warmCoarse } from "./voxel-agents";
import { createCrews, LAYOUT_STEP_MS, peopleOf, topAt } from "./voxel-people";
import { createEvents, type Floating } from "./voxel-events";

const BUILD = 860;
// F10d: a messenger bird carries the packet (630 ms was a blur for a bird).
const TRAVEL = TRAVEL_MS;
// fixes-d: on a bridge still being built the bird takes off this long after the build starts (V-AC6: ≤1.45 s; F11
// measured ~2.0 s waiting for the whole BUILD). It flies at 1/TRAVEL of the bridge per ms and the build grows at
// 1/BUILD, faster, so the bird never passes the bridge's tip, and the bridge is whole (BUILD) before the landing.
// fixes-e: 150 (was 250). It lands LAUNCH + TRAVEL = 1250 ms after the packet plus the 1/12 s step (≈1.284 s in headless,
// ≈1.32 s in release, F11 measured ~30 ms more there): ~130 ms under 1.45 s. It takes off with the bridge at 6/33.
const LAUNCH = 150;
const PULSE = 610;
/** Without moving for this long, the camera stopped: the signs settle. */
const SIGNS_SETTLE_MS = 180;
/** ADR 0066: the size of the window that has not changed for this long is the one it stays with. */
const RESIZE_SETTLE_MS = 180;
/** F10d: frame wait while an event runs (60 fps). */
const EVENT_WAIT = 1000 / 60 - 3;
const FLIGHT_MS = 800;
const MANUAL_MS = 8000;
// F10a: the automatic turn starts after this long without input (when «Giro automático» is on).
const AUTO_IDLE_MS = 15000;
// Let rAF pick the closest upcoming refresh. The deadline stays on the original cadence grid.
const FRAME_LEAD_MS = 8;
/** ADR 0057: the most triangles a frame draws, the shadow map aside, and what is kept free for what moves between two frames. */
const FRAME_TRIANGLES = 1_000_000;
const SPARE_TRIANGLES = 60_000;
/**
 * ADR 0057: with this many islands or fewer, counting Main and the hubs of the teams (`stats().details`), the ones out of the frame
 * give up detail so that the frame has at most `FEW_TRIANGLES`. 10 is the world that was measured: `fixture=lod` with `setCount(8)`.
 */
const FEW_ISLANDS = 10;
const FEW_TRIANGLES = 540_000;
/** How far out of the frame an island has to be to give up detail, and how near to have it back, in shares of half the frame. */
const OUT_MARGIN = 0.03, BACK_MARGIN = 0.01;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
// fixes-a: a worker that does not answer by then is dropped and the world is built on the main thread.
const BOOT_TIMEOUT_MS = 15000;
/** ADR 0058: a double click counts only this long after the last drag: two quick drags from the same place come with one. */
const AFTER_DRAG_MS = 600;
/** The longest step of a held key or of a glide: a frame that took long does not make the camera jump. */
const TRAVEL_STEP_MS = 50;
/** How long the hint of the gestures stays, unless the camera is used before. */
const HINT_MS = 12000;
/** ADR 0041: a person this tall on screen (px) can be clicked; from TAG_PX on, close to its island, it has its name on it. */
const PERSON_PX = 24;
const TAG_PX = 14;

interface BootStatus {
  state: "loading" | "fallback" | "ready" | "failed";
  source: "worker" | "main" | null;
  attempts: number;
  timeoutMs: number;
  error: string;
}

/** One bridge of a relay, walked from the island it leaves (N1: Main to an agent goes over the team hub: two legs). */
interface Leg {
  route: Route;
  reverse: boolean;
}

interface Relay {
  from: string;
  to: string;
  legs: Leg[];
  /** Points flown past the bridge, up to the person a message is for; the last one is where it lands. */
  tail: Floating[];
  start: number;
  outbound: boolean;
  arrived: boolean;
  /** fixes-e: `performance.now()` when the packet was created, and whether it goes to a new island. */
  created: number;
  fresh: boolean;
}

/** fixes-e: the cost of one island add, frame by frame; the top-level numbers are the maximum over the frames. */
interface AddFrame {
  stageMs: number; buildMs: number; submitMs: number; totalMs: number; bytes: number; tasks: number; intervalMs: number;
}
interface AddRecord {
  ids: string[]; layoutMs: number; stageMs: number; buildMs: number; submitMs: number; totalMs: number; frames: AddFrame[];
}

interface Diagnostics {
  recipes: { agentId: string; recipeId: string; height: number; x: number; z: number; radius: number }[];
  overlap: number;
  hiddenLabels: number;
  accentPct: number;
  atmosphere: AtmosphereId;
  terraceGapPx: number | null;
  routes: {
    from: string;
    to: string;
    fixtureOnly: boolean;
    shown: number;
    total: number;
    beacons: number;
    gapRatio: number | null;
    lit: number;
    pulse: number;
    tone: "gold" | "violet" | null;
    firstLight: "from" | "to" | null;
  }[];
  relay: { from: string; to: string; progress: number; tone: "gold" | "violet" } | null;
  pulse: string | null;
  pulseTone: "gold" | "violet" | null;
  tris: number;
  lod: { near: number; mid: number; far: number };
  workerMs: number;
  /** fixes-e: the last island add, the last three relays to a new and to an existing island, and the staged upload. */
  adds: AddRecord | null;
  relays: { fresh: number[]; existing: number[] };
  staging: StageStats;
}

const controls = new WeakMap<WorldApi, { diagnostics(): Diagnostics }>();

export function voxelDiagnostics(world: WorldApi): Diagnostics | undefined {
  return controls.get(world)?.diagnostics();
}

/** HUD zones the DOM labels dodge. N7: `button.voxel-edge` are the edge arrows (tramo A). */
const RESERVED = ".voxel-corner, .voxel-tools, .voxel-sessions, .voxel-dialog, .voxel-history, .voxel-card, button.voxel-edge";
/** The ones that are there without the card. */
const BESIDES = ".voxel-corner, .voxel-tools, .voxel-sessions, .voxel-dialog, .voxel-history, button.voxel-edge";
/** ADR 0063: the ones the overview is framed around. Not the dialog, the history nor a card: they come and go, and the camera would follow them. */
const FIXED_ZONES = ".voxel-corner, .voxel-tools, button.voxel-edge";
/** What the notices of the islands out of sight dodge besides: what comes over the world for a while. */
const PASSING = ".voxel-hint, #notices > *";

function fallBack(): WorldApi {
  return {
    setWorld() {}, preload() {}, relay() {}, focus() {}, setAmbient() {}, setMinimized() {}, requestRender() {}, resize() {}, onPick() {},
    debug: () => ({ calls: 0, voxels: 0, islands: 0, packets: 0, pulses: 0, expansions: 0, frames: 0, fit: "WebGL no disponible", buildMs: 0 }),
  };
}

export const createWorld: CreateWorld = (canvas, overlay) => {
  canvas.classList.add("voxel-canvas");
  const debug = overlay.parentElement?.querySelector<HTMLElement>("#debug");
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, depth: false, powerPreference: "low-power" }); // the edges: `frame`
  } catch {
    const unavailable = fallBack();
    const message = document.createElement("p");
    message.className = "voxel-empty";
    message.textContent = "El mundo requiere WebGL 2.";
    overlay.append(message);
    if (debug) initVoxelDebug(debug, unavailable, () => undefined);
    return unavailable;
  }
  renderer.setClearColor(0x192c3d, 0);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;
  const graphics = renderer.getContext();
  const frame = createFrame(renderer);

  const scene = new Scene();
  // F9: fog, lights, exposure and sky come from the theme (voxel-atmosphere.ts), applied below.
  scene.fog = new FogExp2(0xd3e6f3, 0.0012);
  const hemisphere = new HemisphereLight(0xcfe6ff, 0x8c7a5e, 1);
  scene.add(hemisphere);
  const sunDirection = new Vector3(SUN.x, SUN.y, SUN.z);
  const sunlight = new DirectionalLight(0xfff0d8, 3.4);
  sunlight.position.copy(sunDirection);
  sunlight.castShadow = true;
  sunlight.shadow.camera.left = sunlight.shadow.camera.bottom = -105;
  sunlight.shadow.camera.right = sunlight.shadow.camera.top = 105;
  sunlight.shadow.camera.near = 2;
  sunlight.shadow.camera.far = 260;
  sunlight.shadow.mapSize.set(2048, 2048);
  sunlight.shadow.bias = -0.00026;
  sunlight.shadow.normalBias = 0.035;
  scene.add(sunlight, sunlight.target);

  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.5, 2400);
  camera.position.copy(OVERVIEW_DIRECTION).multiplyScalar(70);
  const orbit = new OrbitControls(camera, canvas);
  // ADR 0058: it turns and zooms; the moves over the map are of `slide`, with the limit of voxel-pan.ts.
  orbit.enablePan = false;
  orbit.minDistance = MIN_DISTANCE;
  orbit.maxDistance = MAX_DISTANCE;
  orbit.minPolarAngle = Math.PI / 2 - MAX_ELEVATION;
  orbit.maxPolarAngle = Math.PI / 2 - MIN_ELEVATION;
  // F10a: a longer glide after letting go (0.15 stopped in a few frames).
  orbit.dampingFactor = 0.06;
  canvas.tabIndex = 0;
  const describeCamera = (): void => {
    const turns = getDrag() === "turn";
    canvas.setAttribute("aria-label", "Cámara de las islas. Flechas o WASD para mover, Mayús+flechas para girar, más y menos para acercar o alejar, "
      + `Inicio para volver a la vista general. Arrastrar ${turns ? "gira" : "mueve"} y con el botón derecho ${turns ? "mueve" : "gira"}.`);
  };
  describeCamera();
  const geometry = new BoxGeometry(1, 1, 1);
  const phase = { value: 0 };
  const traceMaterial = voxelTraceMaterial();
  const materials = new Map(voxelKinds.map((kind) => [kind, voxelMaterial(kind, phase)]));
  const baseEmissive = new Map(voxelKinds.map((kind) => [kind, materials.get(kind)!.emissiveIntensity]));
  const glow = { value: 1 };
  // fixes-d: the clock of «Mundo vivo» (water, waterfalls and the sky's clouds): `phase` while it is live, 0 when not,
  // so the falls stand still in one pose (like the low clouds at t = 0) with the switch off. F11 found them flowing.
  const worldPhase = { value: 0 };
  const sky = createVoxelSky(sunDirection, worldPhase);
  scene.add(sky.mesh);
  // N7: the cloud bank of a trip between sessions, drawn last and hidden at rest (voxel-veil.ts).
  const veil = createCloudVeil(sky);
  scene.add(veil.mesh);
  const batch = new Map<VoxelKind, InstancedMesh>();
  const bucket = new Map<VoxelKind, { block: Block; x: number; y: number; z: number; color: Color }[]>();
  const working = new Color(1, 1, 1);
  const idleLantern = new Color(0x9993cf);
  const fixtureLantern = new Color(0x7b83b5);
  const outboundLantern = new Color(0xffce61);
  const inboundLantern = new Color(0xbb91ff);
  const tracePlate = new MeshBasicMaterial({ color: 0xeab175, map: materials.get("oak")?.map, toneMapped: false });
  const traceLeaf = new MeshBasicMaterial({ color: 0x95be7e, map: materials.get("leaves")?.map, toneMapped: false });
  const beam = createVoxelBeam();
  scene.add(beam.mesh);
  const routeLights = new WeakMap<Route, {
    colors: Color[]; strength: number[]; beacons: number[]; gapRatio: number | null;
  }>();
  const surfaceColor = new Color();
  let trace: { core: InstancedMesh; plate: InstancedMesh; leaf: InstancedMesh } | null = null;
  const movingLamps: { x: number; y: number; z: number }[] = [];
  const matrix = new Matrix4();
  const project = new Vector3();
  const islands = new Map<string, Island>();
  const captureParams = import.meta.env.DEV ? new URLSearchParams(location.search) : null;
  const previewSeed = import.meta.env.DEV && captureParams?.get("island") === "test"
    ? captureParams.get("seed") ?? "1" : undefined;
  const previewKit = import.meta.env.DEV && captureParams?.get("kit") === "1";
  // F8: isolated role view (`?island=role&role=<id>`), the base of the unlabelled roles sheet.
  const roleParam = import.meta.env.DEV && captureParams?.get("island") === "role" ? captureParams.get("role") : null;
  const previewRole = roleParam && roleParam !== "observatorio" && (recipeIds as string[]).includes(roleParam)
    ? roleParam as RecipeId : undefined;
  const preview = previewSeed !== undefined || previewKit || previewRole !== undefined;
  const aoStrength = import.meta.env.DEV && captureParams?.get("qa-ao") === "0" ? 0 : 1;
  // F10b: the leaves' sway amplitude (0 stills them), set every frame from «Mundo vivo» and the ambient.
  const wind = { value: 0 };
  const waterFog = { value: 1 };
  const waterTint = { value: new Vector3(1, 1, 1) };
  const surfaces = islandSurfaces(materials, phase, aoStrength, glow, wind, waterFog, waterTint, worldPhase);
  // ADR 0061: a design that is not on the card comes from the vertices of the boot while they last, or is meshed again.
  const meshes = islandMeshes(scene, surfaces, (id) => {
    const recipe = recipes.get(id)!;
    if (hasMeshes(recipe)) meshes.load(recipe);
    else source.ask(id);
  });
  let sweepTimer = 0;
  /** Frees the designs nobody uses when their time comes. By a timer and not by the frames: at rest there may be none. */
  function sweepDesigns(): void {
    window.clearTimeout(sweepTimer);
    const next = meshes.sweep(performance.now());
    if (next < Infinity) sweepTimer = window.setTimeout(sweepDesigns, next);
  }
  const life = createLife(scene, geometry);
  // F10c, ADR 0041: one cube character per agent: where each one is (voxel-people.ts) and drawing them (voxel-agents.ts).
  const agents = createAgents(scene, geometry);
  const crews = createCrews();
  // F10d: fixed-length events (rise dust, messenger birds, sparkles) and each island's done state (sink, revive).
  const events = createEvents(scene, geometry, (id) => islands.get(id));
  const marks = new Map<string, MarkState>();
  let eventsActive = 0;
  // After islandSurfaces read the base emissive intensities: the theme scales the shared materials.
  let atmosphere = getAtmosphere();
  const atmosphereTargets = { scene, hemisphere, sun: sunlight, renderer, sky, glow, waterFog, waterTint, materials,
    baseEmissive };
  /** ADR 0057: the fog thins as the world grows; it depends on the islands and never on the camera, so moving changes no color. */
  const clearFog = (): void => {
    const reach = Math.max(0, ...[...islands.values()].map(({ center, recipe }) => Math.hypot(center.x, center.z) + recipe.radius));
    (scene.fog as FogExp2).density = fogDensity(atmosphere, reach);
  };
  applyAtmosphere(atmosphere, atmosphereTargets);
  onAtmosphere((id) => {
    atmosphere = id;
    applyAtmosphere(id, atmosphereTargets);
    clearFog();
    schedule();
  });
  // DEV: `?qa-ambient=0` keeps the rest loop off, so captures and the F1 rest check stay frame-exact.
  const restAmbient = !(import.meta.env.DEV && captureParams?.get("qa-ambient") === "0");
  let ambientLive = false;
  const recipes = new Map<RecipeId, MeshedRecipe>();
  const pending: (() => void)[] = [];
  let meshReady = false, meshError = "", workerMs = 0, workerElapsedMs = 0, handoffMs = 0;
  let previewMetrics: IslandMetrics | undefined;
  let kitMetrics: KitCatalogMetrics | undefined;
  let precompileMs = 0, warmupMs = 0;
  let graphicsReadyMs = 0;
  let worker: Worker | undefined;
  // fixes-a: the mesh boot. `attempts` tags each try so a late answer from an older worker is ignored.
  const bootStatus: BootStatus = {
    state: "loading", source: null, attempts: 0, timeoutMs: BOOT_TIMEOUT_MS, error: "",
  };
  let bootTimer = 0;
  let bootNotice: HTMLElement | null = null;
  // While the meshes are not ready, the last world and focus survive a failure for «Reintentar».
  let latestWorld: WorldModel | null | undefined;
  let latestFocus: string | null | undefined;
  // DEV: `?qa-worker=error|hang|garbage|fail-once` breaks the boot on purpose (fixes.worker-* in test-ambient).
  const qaWorker = import.meta.env.DEV ? captureParams?.get("qa-worker") ?? null : null;
  // fixes-e: DEV `?qa-stage=all` uploads everything in one frame (the fixes-d behavior, for the hash bisection).
  // ADR 0061 DEV: `?qa-remesh=error|hang|garbage` breaks the worker that meshes a design again.
  // N7 DEV: `?qa-preload=0` ignores the layouts prepared ahead (every trip lays out under the clouds, the cold worst case).
  const qaPreload = !(import.meta.env.DEV && captureParams?.get("qa-preload") === "0");
  const qaStageAll = import.meta.env.DEV && captureParams?.get("qa-stage") === "all";
  const qaRemesh = import.meta.env.DEV ? captureParams?.get("qa-remesh") ?? null : null;
  const source = createMeshSource(() => ({ kinds: voxelKinds, previewSeed, previewKit, previewRole,
    ...(import.meta.env.DEV && (qaRemesh === "error" || qaRemesh === "garbage" || qaRemesh === "hang") && { qaFail: qaRemesh }) }),
  BOOT_TIMEOUT_MS, (recipe) => {
    meshes.load(recipe);
    sweepDesigns(); // whoever asked for it may be gone
    schedule();
  });
  const measuredAdds: AddRecord[] = [];
  // fixes-e: the add being measured (production too, for F3): its ids, and one entry per frame until all are shown.
  let currentAdd: { ids: string[]; layoutMs: number; frames: AddFrame[] } | null = null;
  let lastAdd: AddRecord | null = null;
  let lastDrawAt = 0;
  const hiddenSeen = new Set<string>(), walkReady = new Set<string>();
  let crewsWaiting = false;
  const relayTimes: { fresh: number[]; existing: number[] } = { fresh: [], existing: [] };
  let clocks = worldClocks(0, false, { world: true, agents: true });
  const routes = new Map<string, Route>();
  const signs = createSigns(overlay);
  const tags = createTags(overlay);
  const notices = createNotices(overlay, goToIslands, () => canvas.focus({ preventScroll: true }));
  /** The islands out of sight of the last frame, by side (voxel-offscreen.ts). */
  let away: AwayGroup[] = [];
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pulsesUntil = new Map<string, { end: number; outbound: boolean }>();
  const queued: Relay[] = [];

  let model: WorldModel | null = null;
  let focus: string | null = null;
  let width = 1, height = 1, raf = 0, timer = 0;
  let fps = 12, ambient = true, minimized = false;
  let lastSceneActivityAt = performance.now();
  let cadence = 0, nextFrameAt = 0;
  let presentedPhase = 0;
  /** ADR 0065: the steps per second of the next frame of the rest. */
  let idleHz = PHASE_HZ;
  let scheduledSlot: number | "idle" | undefined;
  const guard = createDrawGuard((error) => console.error("Falló un cuadro del mundo; lo vuelvo a intentar", error));
  let labelsVisible = !(import.meta.env.DEV && captureParams?.get("labels") === "0");
  let worldDirty = true, treeDirty = true, labelsDirty = true;
  let packets = 0, pulses = 0, expansions = 0, calls = 0, voxels = 0, frames = 0, buildMs = 0;
  let layoutMs = 0;
  // The signs (voxel-labels.ts): the outline of each recipe, where the islands are on screen, and what the pointer is over.
  // `signsSettle`: what they say or the room for them changed, or the camera stopped, so they may look for a better place.
  const outlines = new Map<RecipeId, Outline>();
  const screenMatrix = new Matrix4();
  let signShapes = new Map<string, IslandShape>();
  let signView: number[] = [];
  let signsSettle = true, settleTimer = 0;
  let hovered: string | null = null, pickedIsland: string | null = null;
  let hoveredPerson: string | null = null, pickedPerson: string | null = null;
  /** The island up close (updateDetail). */
  let nearIsland: string | null = null;
  let measureBuild = false;
  let mode: "overview" | "manual" | "island" = "overview";
  let selectedIsland: string | null = null;
  let flight: { from: CameraPose; to: CameraPose; start: number } | null = null;
  // N7: a trip between sessions. `tripBase` is the pose its offsets apply to: the camera as it left, then the overview of the
  // new session (aim() keeps it up to date); `tripWorld` is where it goes; `tripFocus` a focus that arrived before the swap.
  let trip: Trip | null = null, tripWorld: WorldModel | null = null, tripLayout: LayoutJob | null = null;
  let tripBase: CameraPose = { target: new Vector3(), offset: new Vector3() };
  let tripSwapped = false, tripJustSwapped = false, tripSkipDraw = false, tripPrepMs = 0, tripSwapMs = 0;
  let tripFocus: { id: string | null } | null = null;
  /** Where the flight that the trip cut was going: if the person turns back, the clouds open there. */
  let tripLands: CameraPose | null = null;
  const tripStats = { phase: "idle" as TripState["phase"] | "idle", cover: 0, dir: 0, swaps: 0, swapCover: -1, lastHoldMs: 0, frames: 0,
    swapSections: {} as Record<string, number>, log: [] as Record<string, number | string>[] };
  const recipeOf = (agent: IslandModel) => recipes.get(isHub(agent.agentId) ? HUB_RECIPE : recipeId(agent.roleKey, agent.agentId === "main"))!;
  /** The designs a world draws, hubs included. */
  const designsOf = (m: WorldModel): Set<RecipeId> => new Set([m.main, ...hubModels(m.main, m.islands), ...m.islands].map((agent) => recipeOf(agent).id));
  // N7: the layouts of the neighbour sessions, prepared ahead in idle time (voxel-preload.ts); it never asks for a frame.
  const whenIdle = (run: (budgetMs: number) => void): void => {
    const idle = window.requestIdleCallback as typeof window.requestIdleCallback | undefined;
    if (idle) idle.call(window, (deadline) => run(deadline.timeRemaining()), { timeout: 1000 });
    else window.setTimeout(() => run(TRAVEL_PREP_SLICE_MS), 200);
  };
  const preloader = createPreloader(recipeOf, whenIdle, TRAVEL_PREP_SLICE_MS, (island) => crews.prepareStep(island.model.agentId, island.recipe));
  let lastInput = -Infinity, dragging = false, updatingOrbit = false, orbitMoving = false, followTimer = 0;
  let areaAt = -1, area: PanArea = panArea([]);
  const areaNow = (): PanArea => {
    if (areaAt !== layoutVersion) {
      area = panArea(islands.values());
      areaAt = layoutVersion;
    }
    return area;
  };
  // ADR 0058: the pointers on the canvas, whether they carry the map or turn the camera, and where the first one was pressed.
  const pointers = new Map<number, Pixels>();
  let carrying = false, turning = false, dragEnd = -Infinity;
  let pressed: Pixels & { button: number; far: boolean } | null = null;
  let trail: DragStep[] = [], glide: Pixels | null = null, swipe: WheelSwipe | null = null;
  // The keys that move the camera, or turn it, by `code`; `until`: let go too soon to be seen, it goes on until then.
  const held = new Map<string, { to: readonly [number, number]; turns: boolean; at: number; until: number }>();
  /** «+» and «-» held down, by `code`: each repeat zooms, and in between nothing moves. */
  const zooming = new Set<string>();
  let travelAt = 0;
  /** What the camera has to move to be at the limit again, where no gesture put it (`countOwed`, `keepOwed`). */
  let owed: Owed | null = null;
  /** The camera placed by hand may be left with only sky (an island left, or it is past the limit): to be looked at (`due`), or on its way `back`. */
  let homing: "due" | "back" | null = null, homingTimer = 0;
  // F10a: the animation switches (motion-prefs.ts); the automatic turn counts its idle time from `orbitArmed`.
  let motion: MotionPrefs = getMotion();
  let orbitArmed = performance.now();
  let autoOrbit: { start: number; azimuth: number } | null = null;
  let motionOverride: { lift?: number } = {};
  const pose = captureParams?.get("pose") ?? null;
  let useCapturePose = import.meta.env.DEV && pose !== null
    && ["hero", "overview", "main-close", "island-close"].includes(pose);
  orbit.enableDamping = !reduced.matches;
  let activeRelay: Diagnostics["relay"] = null;
  /** DEV: the bridges the active relay flies, in order, each as [from, to, walked backwards]. */
  let activeLegs: [string, string, boolean][] = [];
  let activePulse: string | null = null;
  let activePulseTone: Diagnostics["pulseTone"] = null;
  let diagnosticRoutes: Diagnostics["routes"] = [];
  let visibleWork = 0;
  let shadowFocus: Island | undefined;
  let shadowRadius = 0;
  let lodMoving = false;
  /** `sceneryTriangles` when the detail was last decided. */
  let detailScenery = 0;
  /** ADR 0057: the cap of the last frame, and what the islands out of it give up when there are few. */
  let frameLimit = FRAME_TRIANGLES;
  const trim: Trim = { limit: Infinity, out: new Set(), held: new Map() };
  // F10b: each island's float this frame, the lift the shadow camera was placed with, and the bridges' rest heights.
  const lifts = new Map<string, number>();
  let shadowLift = 0;
  const routeRest = new WeakMap<Route, number[]>();
  const liftOf = (id: string) => lifts.get(id) ?? 0;
  /** The island as drawn: its center raised by its float (picking, labels, boxes). */
  const raised = (island: Island): Island => ({ ...island, center: island.center.clone().setY(island.center.y + liftOf(island.model.agentId)) });
  const liftedBox = (island: Island) => islandBox(island).translate(new Vector3(0, liftOf(island.model.agentId), 0));
  // fixes-e: an island is shown once its buffers are up and its program compiled; until then it has no character,
  // spray, label, work cube, pulse ring or picking, and it does not hide anything.
  const shown = (island: Island) => meshes.ready(island.model.agentId);
  const shownLevel = (id: string): "near" | "mid" | "far" | undefined => meshes.ready(id) ? meshes.level(id) : "far";

  function showLabel(agent: IslandModel): void {
    const main = agent.agentId === model?.main.agentId;
    const title = main ? model!.title : agent.name;
    const meta = main
      ? [model!.elapsedText, model!.stage, model!.archived ? `+${model!.archived} archivadas` : null].filter(Boolean).join(" · ")
      : `${agent.timeText} · ${agent.tokensText}`;
    if (signs.show(agent.agentId, { title, meta, mark: agent.mark, statusText: agent.statusText, main, people: agent.people.filter((person) => !main || person.asks).map(figureOf),
      without: main ? 0 : crews.without(agent.agentId, recipeOf(agent), agent.people.length) ?? 0 })) labelsDirty = true;
  }

  /** The points a44cc42 would have framed for this session: the budget of the overview (voxel-layout.ts, chooseOverview). */
  let legacyFit: { key: string; fit: LegacyFit } | undefined;
  let layoutVersion = 0;
  let framing: (Omit<OverviewChoice, "pose" | "ids"> & { ids: number }) | null = null;
  function legacyBudget(): LegacyFit {
    const main = islands.get(model?.main.agentId ?? "");
    if (!model || !main) return Object.assign([], {}) as LegacyFit;
    const key = `${layoutVersion}|${model.activeAgentId}|${focus}`;
    if (legacyFit?.key !== key) {
      const recipeOf = (agent: IslandModel) => recipes.get(recipeId(agent.roleKey, false))!;
      legacyFit = { key, fit: legacyFitPoints(main, model.islands, recipeOf, { activeId: model.activeAgentId, focusId: focus }) };
    }
    return legacyFit.fit;
  }

  /**
   * The fixed zones of the HUD in the coordinates of the frame, and the pixels they come from. ADR 0066: the notices of the edge
   * as they are with no card and no history (`data-rest`, styles.css), which move them: the frame does not depend on what is open.
   */
  function fixedPanels() {
    document.body.dataset.rest = "";
    const boxes = hudBoxes(FIXED_ZONES);
    delete document.body.dataset.rest;
    return { key: JSON.stringify(boxes), list: boxes.map(({ left, top, right, bottom }) => ({ left: left / width * 2 - 1, right: right / width * 2 - 1, top: 1 - top / height * 2, bottom: 1 - bottom / height * 2 })) };
  }
  /** The zones the overview was framed around; `panelsLate`: the world that framed it came before its own HUD, so the next frame looks again. */
  let framedPanels = "", panelsLate = false;

  /** `user`: a flight the person asked for (double click, Home) also runs with the ambient off. */
  function aim(snap = false, keepHeading = false, user = false): void {
    if (mode === "manual") return;
    let featured = mode === "island" ? islands.get(selectedIsland ?? "") : undefined;
    let close = mode === "island";
    if (import.meta.env.DEV && useCapturePose) {
      const main = islands.get(model?.main.agentId ?? "");
      if (pose === "hero" || pose === "main-close") featured = main;
      if (pose === "island-close") featured = [...islands.values()].find((island) => island !== main && !isHub(island.model.agentId));
      close ||= pose === "main-close" || pose === "island-close";
    }
    const view = mode === "island" || keepHeading
      ? (trip ? tripBase.offset.clone() : camera.position.clone().sub(orbit.target)).normalize() : OVERVIEW_DIRECTION;
    const speaker = featured ? undefined : islands.get(focus ?? "")?.center;
    let to: CameraPose;
    if (featured) {
      to = fitPerspective(islandBounds(featured), view, camera.aspect, height >= 680, speaker, close);
      framing = null;
    } else {
      // N1: the overview keeps Main as big as the old layout did; whatever does not fit stays out of the frame.
      const panels = fixedPanels();
      framedPanels = panels.key;
      const choice = chooseOverview({ islands, routes: routes.values(), legacy: legacyBudget(), activeId: model?.activeAgentId ?? null,
        focusId: focus, view, aspect: camera.aspect, tall: height >= 680, speaker, panels: panels.list });
      to = choice.pose;
      framing = { rule: choice.rule, overBudget: choice.overBudget, used: choice.used, budget: choice.budget,
        everything: choice.everything, ids: choice.ids.length };
    }
    orbit.maxDistance = Math.max(MAX_DISTANCE, to.offset.length(), camera.position.distanceTo(orbit.target));
    if (trip) {
      // N7: the trip owns the camera; it will end on this pose.
      tripBase = to;
      tripLands = null; // this one is of the window and the islands there are now
      return;
    }
    flyTo(to, snap || (!ambient && !user));
  }

  const poseNow = (): CameraPose => ({ target: orbit.target.clone(), offset: camera.position.clone().sub(orbit.target) });

  function flyTo(to: CameraPose, snap: boolean): void {
    const from = poseNow();
    const same = from.target.distanceToSquared(to.target) + from.offset.distanceToSquared(to.offset) < 1e-5;
    if (same) return;
    owed = null;
    flight = snap || reduced.matches ? null : { from, to, start: performance.now() };
    if (!flight) {
      applyPose(to);
      countOwed();
    }
    schedule();
  }

  /** The islands as voxel-offscreen.ts looks at them. */
  const subjects = (): Subject[] => [...islands.values()].filter(shown).map(({ model: { agentId: id }, recipe, center }) =>
    ({ id, outline: outlinesOf(recipe), center: { x: center.x, y: center.y + liftOf(id), z: center.z } }));

  /**
   * ADR 0066: a card opened, or the window changed with one open: its island comes out from under the panels, if they cover it. Only
   * then, and never by itself. The card counts as tall as it can be: it grows as its texts arrive. After a change of the window it is
   * looked at once, when the size is the last one (`cardTimer`), and only if it was not the person who put the camera there.
   */
  let cardDue: "click" | "resize" | null = null, cardTimer = 0;
  function showPicked(): void {
    const why = cardDue, card = overlay.parentElement?.querySelector<HTMLElement>(".voxel-card");
    cardDue = null;
    if (!why || !mayUncover(why, mode) || !card || !cardOpen() || pickedIsland === null || trip || (import.meta.env.DEV && useCapturePose)) return;
    const tall = card.getBoundingClientRect(), { left, top } = canvas.getBoundingClientRect();
    const panels = [...hudBoxes(), { left: tall.left - left, right: tall.right - left, top: tall.top - top,
      bottom: Math.max(tall.bottom, tall.top + (parseFloat(getComputedStyle(card).maxHeight) || 0)) - top }];
    const order = signOrder(signShapes), at = order.findIndex(({ id }) => id === pickedIsland);
    const own = order[at] ?? { id: pickedIsland, group: SIGN_KEEP, x: 0 };
    const chosen = [...order.slice(0, Math.max(0, at)), own].map((sign) => { const short = shortSize(sign.id); return { ...sign, sizes: { full: short, short } }; });
    const { placed, noRoom } = signs.stats();
    const to = uncover({ pose: flight?.to ?? poseNow(), islands: subjects(), id: pickedIsland, screen: { width, height, panels }, area: areaNow(), signs: chosen,
      previous: { signs: placed, hidden: noRoom }, others: hudBoxes(BESIDES), byHand: mode !== "overview" });
    if (!to) return;
    orbit.maxDistance = Math.max(orbit.maxDistance, to.offset.length());
    flyTo(to, false);
  }

  /** What the sign of an island takes with only its name, from the one on screen. */
  function shortSize(id: string): Size {
    const el = [...overlay.querySelectorAll<HTMLElement>(".voxel-label")].find((sign) => sign.dataset.agentId === id);
    if (el?.offsetWidth && el.dataset.level !== "mark") {
      return { width: el.offsetWidth, height: el.offsetHeight - (el.querySelector<HTMLElement>(".voxel-label-meta")?.offsetHeight ?? 0) };
    }
    return id === model?.main.agentId ? { width: Math.min(336, width * 0.43), height: 28 } : { width: Math.min(240, width * 0.33), height: 28 };
  }

  function terraceGap(): number | null {
    const main = islands.get(model?.main.agentId ?? "");
    const active = islands.get(model?.activeAgentId ?? "");
    if (!main || !active || main === active) return null;
    const screen = (p: Vector3) => p.project(camera).multiply(new Vector3(width / 2, height / 2, 0));
    const axis = screen(active.center.clone()).sub(screen(main.center.clone())).normalize();
    const edges = (island: Island) => {
      const { halfX, halfZ } = island.recipe;
      return [-halfX, halfX].flatMap((x) => [-halfZ, halfZ].map((z) =>
        screen(island.center.clone().add(new Vector3(x, 0, z))).dot(axis)));
    };
    return Math.max(0, Math.round(Math.min(...edges(active)) - Math.max(...edges(main))));
  }

  function applyPose({ target, offset }: CameraPose): void {
    updatingOrbit = true;
    orbit.enableDamping = false;
    orbit.update();
    orbit.target.copy(target);
    camera.position.copy(target).add(offset);
    syncCamera();
    orbit.enableDamping = !reduced.matches;
    updatingOrbit = false;
    orbitMoving = false;
    labelsDirty = true;
  }

  function syncCamera(): void {
    keepCameraClear(camera.position, orbit.target, islands.values());
    camera.lookAt(orbit.target);
    camera.updateMatrixWorld();
  }

  function cameraFrame(now: number): boolean {
    if (trip) return tripFrame(now);
    if (flight) {
      const t = reduced.matches ? 1 : clamp((now - flight.start) / FLIGHT_MS);
      const step = 1 - (1 - t) ** 3;
      const { from, to } = flight;
      const a = new Spherical().setFromVector3(from.offset);
      const b = new Spherical().setFromVector3(to.offset);
      // Take the shortest angular path without interpolating through the orbit center.
      const turn = MathUtils.euclideanModulo(b.theta - a.theta + Math.PI, 2 * Math.PI) - Math.PI;
      a.theta += turn * step;
      a.phi = MathUtils.lerp(a.phi, b.phi, step);
      a.radius = MathUtils.lerp(a.radius, b.radius, step);
      applyPose({ target: from.target.clone().lerp(to.target, step), offset: new Vector3().setFromSpherical(a) });
      if (t === 1) {
        flight = null;
        countOwed();
        if (homing === "back") homing = null;
      }
    } else if (orbitMoving) {
      updatingOrbit = true;
      const was = camera.position.clone(), around = orbit.target.clone();
      // At the farthest zoom the rounding of the distance makes `update` say that it moved in every frame, for ever.
      orbitMoving = orbit.update() && camera.position.distanceToSquared(was) + orbit.target.distanceToSquared(around) > 1e-12;
      updatingOrbit = false;
      holdView();
      syncCamera();
      labelsDirty = true;
    }
    const travelling = travel(now);
    comeBack(); // once the glide and the turn of this frame are over
    turnByItself(now);
    // The automatic turn is continuous: it draws at the ambient cadence, never at 60 fps.
    return !!flight || orbitMoving || travelling;
  }

  function autoOrbitLive(): boolean {
    return motion.autoOrbit && ambient && fps > 0 && !reduced.matches && restAmbient;
  }

  function autoOrbitEligible(now: number): boolean {
    return autoOrbitLive() && ambientLive && !trip && !flight && !dragging && !orbitMoving && !glide && !held.size && mode !== "island"
      && !(import.meta.env.DEV && useCapturePose) && now - Math.max(lastInput, orbitArmed) >= AUTO_IDLE_MS
      && !cardOpen(); // it would take the island of the card behind it
  }

  function turnByItself(now: number): void {
    if (!autoOrbitEligible(now)) {
      autoOrbit = null;
      return;
    }
    const offset = new Spherical().setFromVector3(camera.position.clone().sub(orbit.target));
    autoOrbit ??= { start: now, azimuth: MathUtils.radToDeg(offset.theta) };
    offset.theta = MathUtils.degToRad(autoOrbitAngle(autoOrbit.azimuth, quantize((now - autoOrbit.start) / 1000) * 1000));
    applyPose({ target: orbit.target.clone(), offset: new Vector3().setFromSpherical(offset) });
  }

  const outlinesOf = (recipe: MeshedRecipe): Outline => outlines.get(recipe.id) ?? outlines.set(recipe.id, outlineOf(recipe.blocks)).get(recipe.id)!;

  /** What the signs see of an island: its outline on screen, from the few points worked out at boot. */
  function shapeOf(island: Island, view: ArrayLike<number>): IslandShape {
    const { recipe, center, model: { agentId } } = island;
    const at = { x: center.x, y: center.y + liftOf(agentId), z: center.z };
    const outline = outlinesOf(recipe);
    return {
      id: agentId, depth: camera.position.distanceTo(center),
      hull: convexHull(projectPoints(outline.points, at, view, width, height)),
      parts: () => outline.parts.map((part) => convexHull(projectPoints(part, at, view, width, height))),
    };
  }

  /** Whether an island asks the user for something: it, or one of its persons. */
  const asks = (agent: IslandModel): boolean => agentState(agent).bang || agent.people.some((person) => agentState(person).bang);

  /** An island as the person knows it: a hub has no name of its own. */
  function nameOf(id: string): string {
    const island = islands.get(id)!;
    return id === model?.main.agentId ? model.title : island.hub !== null ? `Nudo ${island.hub}` : island.model.name;
  }

  const cardOpen = () => (overlay.parentElement?.querySelector<HTMLElement>(".voxel-card")?.offsetWidth ?? 0) > 0;
  const historyOpen = () => overlay.parentElement?.querySelector(".voxel-history:not([hidden])") != null;

  /** How much a sign holds its place (voxel-labels.ts) and its turn to choose. */
  function signOrder(shapes: ReadonlyMap<string, IslandShape>): SignOrder[] {
    const chosen = new Set([focus, mode === "island" ? selectedIsland : null, cardOpen() ? pickedIsland : null]);
    const out: (SignOrder & { turn: number })[] = [];
    for (const [id, island] of islands) {
      const shape = shapes.get(id);
      // N1: a hub has no sign (the others dodge it as an island). An island that arrives has its own from its first block.
      if (island.hub !== null || !shape) continue;
      const { mark } = island.model, asking = asks(island.model);
      const turn = asking ? 0 : id === model?.main.agentId ? 1 : chosen.has(id) ? 2 : id === model?.activeAgentId && mark === "work" ? 3
        : mark === "work" ? 4 : mark === "wait" ? 5 : 6;
      const group = turn < 3 ? SIGN_KEEP : mark === "work" ? SIGN_WORK : mark === "wait" ? SIGN_IDLE : SIGN_DONE;
      project.set(island.center.x, island.recipe.top + liftOf(id), island.center.z).project(camera);
      out.push({ id, group, asks: asking, turn, x: (project.x + 1) * width / 2 });
    }
    return out.sort((a, b) => a.turn - b.turn);
  }

  /** The HUD zones that the signs dodge, in pixels of the canvas. */
  function hudBoxes(zones = RESERVED): Rect[] {
    const offset = canvas.getBoundingClientRect();
    return Array.from(overlay.parentElement?.querySelectorAll(zones) ?? [], (el) => el.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .map((box) => ({ left: box.left - offset.left, top: box.top - offset.top, right: box.right - offset.left, bottom: box.bottom - offset.top }));
  }

  function placeLabels(): void {
    labelsDirty = false;
    signShapes = new Map();
    if (!labelsVisible) {
      signs.hideAll();
      tags.clear();
      away = [];
      notices.show([], { width, height, panels: [] }, [], "still");
      return;
    }
    const view = screenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    const moving = view.some((value, i) => value !== signView[i]);
    if (moving) signView = [...view];
    for (const [id, island] of islands) if (shown(island)) signShapes.set(id, shapeOf(island, view));
    const panels = hudBoxes(), passing = hudBoxes(PASSING), mode = signsSettle ? "settle" : moving ? "moving" : "still";
    // ADR 0066: which islands are out of sight does not depend on the notices themselves: one would call the next
    const states = awayStates([...islands].map(([id, { model: agent, anchor, hub }]) => ({ id, anchor, hub: hub !== null, state: asks(agent) ? "ask" : agent.mark })));
    away = offscreenGroups([...signShapes.values()].map(({ id, hull }) => ({ id, state: states.get(id)!, center: islands.get(id)!.center, hull })),
      view, { width, height, panels }, away);
    const placeSigns = (taken: readonly Rect[]) => signs.place({
      width, height, panels: [...panels, ...taken], islands: [...signShapes.values()], order: signOrder(signShapes), mode,
    });
    const placeNotices = () => notices.show(away.map(({ side, ids, state }) => ({ side, ids, state, names: ids.map(nameOf) })),
      { width, height, panels: [...panels, ...passing] }, signs.places(), mode);
    const taken = inTurn(mode, placeSigns, placeNotices, (notices) => signs.draw({ opened: hovered, panels: [...panels, ...notices], width, height }));
    signsSettle = false;
    const texts = tagTexts();
    tags.place(texts, { width, height, max: tagsMax(width, height), bodies: texts.length ? personBoxes(0).map((box) => box.ground) : [], blocked: [...panels, ...taken, ...signs.boxes()],
      own: signShapes.get(nearIsland ?? ""), others: [...signShapes.values()].filter(({ id }) => id !== nearIsland) });
    // Once the camera stops, the signs settle: with no frame of its own.
    if (moving) {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        signsSettle = labelsDirty = true;
        if (!raf && !minimized && !document.hidden && !trip) placeLabels();
      }, SIGNS_SETTLE_MS);
    }
  }

  /** `ground`: the box of all it walks over, which does not change with every step; the same box for one that stays. */
  interface PersonBox extends Rect { island: string; person: string; depth: number; ground: Rect }
  /** Where the persons are on screen, for the ones that standing are `least` px tall (at their size up close). */
  function personBoxes(least: number, island?: string): PersonBox[] {
    const out: PersonBox[] = [];
    for (const { id, person, feet, head, state, grow, roam } of agents.drawn()) {
      if (island !== undefined && id !== island) continue;
      const depth = project.set(...feet).distanceTo(camera.position);
      project.project(camera);
      if (project.z > 1) continue;
      const x = (project.x + 1) * width / 2, bottom = (1 - project.y) * height / 2;
      const top = (1 - project.set(...head).project(camera).y) * height / 2, tall = bottom - top;
      if (tall < least * grow * (state === "sit" ? 0.7 : 1)) continue; // sitting is about 70 % as tall
      const half = tall * (state === "sit" ? 0.42 : 0.3), box: Rect = { left: x - half, right: x + half, top, bottom };
      const ground = { ...box };
      for (const cell of roam) {
        project.set(...cell).project(camera);
        const cx = (project.x + 1) * width / 2, cy = (1 - project.y) * height / 2;
        ground.left = Math.min(ground.left, cx - tall * 0.35);
        ground.right = Math.max(ground.right, cx + tall * 0.35);
        ground.top = Math.min(ground.top, cy - tall * 1.05);
        ground.bottom = Math.max(ground.bottom, cy);
      }
      out.push({ island: id, person, depth, ground, ...box });
    }
    return out;
  }

  /**
   * The tags of the island up close, never in the overview nor on the way (Main has its sign): the person under the pointer
   * and the chosen one, who asks for something, who works, who waits. One that finished shows its own only when asked for.
   */
  function tagTexts(): TagText[] {
    const island = islands.get(nearIsland ?? "");
    if (!island || island.hub !== null || nearIsland === model?.main.agentId || flight || mode === "overview") return [];
    const boxes = new Map(personBoxes(TAG_PX, nearIsland!).filter((box) => box.right > 0 && box.left < width && box.bottom > 0 && box.top < height).map((box) => [box.person, box]));
    const chosen = cardOpen() ? pickedPerson : null;
    const group = (person: PersonModel) => person.id === hoveredPerson || person.id === chosen ? 0 : agentState(person).bang ? 1 : person.mark === "work" ? 2 : 3;
    return peopleOf(island.model).filter((person) => boxes.has(person.id) && (person.mark !== "done" || group(person) < 2))
      .map((person) => ({ id: person.id, name: person.title ?? person.name, detail: `${person.statusText} · ${person.model ?? "sin dato de modelo"}`,
        mark: person.mark, group: group(person), person: boxes.get(person.id)!.ground, now: boxes.get(person.id)! }))
      .sort((a, b) => a.group - b.group);
  }

  /** The person under a point that is `least` px tall: its tag, or its body when nothing of the islands is in front of it. */
  function personAt(clientX: number, clientY: number, least: number): { island: string; person: string } | null {
    const rect = canvas.getBoundingClientRect(), x = clientX - rect.left, y = clientY - rect.top;
    const tag = tags.at(x, y);
    if (tag !== null && nearIsland !== null) return { island: nearIsland, person: tag };
    const box = personBoxes(least).filter((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom).sort((a, b) => a.depth - b.depth)[0];
    if (!box) return null;
    pickRay.setFromCamera(new Vector2(2 * x / rect.width - 1, 1 - 2 * y / rect.height), camera);
    // two blocks: the ray goes by the side of the feet, and the ground under them is not in front of the person
    for (const island of islands.values()) if (shown(island) && hitIsland(pickRay.ray, raised(island), box.depth - 2, islandCut(island, performance.now())) < box.depth - 2) return null;
    return { island: box.island, person: box.person };
  }

  /** How many pairs of signs overlap: none, or it is a bug. */
  function signOverlap(): number {
    const boxes = [...signs.stats().placed.values()].map(({ box }) => box);
    return boxes.reduce((pairs, a, i) => pairs + boxes.slice(i + 1).filter((b) => overlaps(a, b)).length, 0);
  }

  function islandCut({ building, recipe }: Island, now: number): number {
    if (building === null || now >= building + BUILD) return recipe.top + 0.001;
    return MathUtils.lerp(recipe.bottom - 0.001, recipe.top, clamp((now - building) / BUILD));
  }

  // N2: a click without drag on an island or on its sign reports the island (the island card opens). Left button only,
  // no modifiers. A pointer that went farther than DRAG_SLOP dragged, also when it came back to where it was pressed.
  const pickListeners: Array<(islandId: string, personId: string | null) => void> = [];
  const pickRay = new Raycaster();
  /** What the last click opened, and the island that was under it when it opened it by its sign. */
  let firstClick: { id: string; person: string | null; under: string | null } | null = null;

  /** The nearest island (a team hub too) under a point. */
  function islandAt(clientX: number, clientY: number): Island | undefined {
    const rect = canvas.getBoundingClientRect();
    pickRay.setFromCamera(new Vector2(2 * (clientX - rect.left) / rect.width - 1, 1 - 2 * (clientY - rect.top) / rect.height), camera);
    let nearest = Infinity;
    let picked: Island | undefined;
    for (const island of islands.values()) {
      if (!shown(island)) continue;
      const hit = hitIsland(pickRay.ray, raised(island), nearest, islandCut(island, performance.now()));
      if (hit < nearest) {
        nearest = hit;
        picked = island;
      }
    }
    return picked;
  }

  /** The island under a point: a visible sign first, then the nearest island hit; a team hub gives null. */
  function pickIslandAt(clientX: number, clientY: number): string | null {
    const sign = signs.at(clientX, clientY);
    if (sign !== null) return sign;
    const picked = islandAt(clientX, clientY);
    return picked && picked.hub === null ? picked.model.agentId : null;
  }

  canvas.addEventListener("click", (event) => {
    const down = pressed;
    pressed = null;
    if (event.detail <= 1) firstClick = null;
    if (!down || down.button !== 0 || down.far || trip || pickListeners.length === 0 || event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return;
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > DRAG_SLOP) return;
    // the second click of a double one is for the island of the first, that the camera may be taking out from under the card
    const first = event.detail > 1 ? firstClick : null;
    // a sign covers what is under it
    const person = !first && signs.at(event.clientX, event.clientY) === null ? personAt(event.clientX, event.clientY, PERSON_PX) : null;
    const id = first?.id ?? person?.island ?? pickIslandAt(event.clientX, event.clientY);
    firstClick = id === null ? null : first ?? { id, person: person?.person ?? null, under: islandAt(event.clientX, event.clientY)?.model.agentId ?? null };
    if (id === null) return;
    pickedIsland = id;
    pickedPerson = firstClick!.person;
    signsSettle = labelsDirty = true;
    for (const cb of pickListeners) cb(id, pickedPerson);
    if (!cardOpen()) return;
    cardDue = "click";
    schedule();
  });

  // ADR 0044: what a sign left out shows under the pointer, over the sign or over its island. Only the DOM changes: no frame.
  function hover(id: string | null, person: string | null = null): void {
    if (hovered === id && hoveredPerson === person) return;
    hovered = id;
    hoveredPerson = person;
    labelsDirty = true;
    if (!raf && meshReady && !minimized && !document.hidden && !trip) placeLabels();
  }
  canvas.addEventListener("pointermove", (event) => {
    if (event.buttons !== 0 || trip) return;
    const sign = signs.at(event.clientX, event.clientY);
    if (sign !== null) return hover(sign);
    const rect = canvas.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
    const under = [...signShapes.values()].filter((shape) => contains(shape.hull, x, y)).sort((a, b) => a.depth - b.depth)[0];
    hover(under && !isHub(under.id) ? under.id : null, personAt(event.clientX, event.clientY, TAG_PX)?.person ?? null);
  });
  canvas.addEventListener("pointerleave", () => hover(null));

  function cancelFollow(): void {
    window.clearTimeout(followTimer);
    followTimer = 0;
  }

  function followSpeaker(): void {
    cancelFollow();
    // ADR 0058: after moving it by hand, only the person takes the camera back to the overview
    if (dragging || !focus || mode !== "overview" || (import.meta.env.DEV && useCapturePose)) return;
    // ADR 0066: while the person reads a card or the history the camera stays, whoever speaks
    if (cardOpen() || historyOpen()) return;
    const wait = lastInput + MANUAL_MS - performance.now();
    if (wait > 0) {
      followTimer = window.setTimeout(followSpeaker, wait);
      return;
    }
    aim(false, true);
  }

  function manualInput(): void {
    lastSceneActivityAt = lastInput = performance.now();
    mode = "manual";
    pauseReturn();
    cutFlight();
    glide = autoOrbit = null;
    useCapturePose = false;
    cancelFollow();
    window.clearTimeout(cardTimer);
  }

  /** The last place the camera flew to was one island (`handTarget`). */
  let aroundIsland = false;
  /** The person took the camera: the target goes to the ground in the middle of the view, that does not change, and it all goes around it. */
  function byHand(): void {
    if (mode !== "manual") aroundIsland = mode === "island";
    manualInput();
    if (owed?.cut) homing = "due"; // half way of a flight: it may be left with only sky
    const to = handTarget({ position: camera.position, target: orbit.target }, aroundIsland);
    if (to) {
      orbit.target.set(to.x, 0, to.z);
      orbit.maxDistance = Math.max(orbit.maxDistance, to.distance);
    }
    if (!dragKnown()) setDrag(getDrag());
  }

  /**
   * The camera was left where no gesture put it: by a flight, the world or the window. Always before the next gesture moves it: what a
   * zoom or a turn takes it past the limit is not owed.
   */
  function countOwed(cut = false): void {
    owed = owedAt(areaNow(), { position: camera.position, target: orbit.target }, camera.aspect, cut);
  }

  /** A hand ends the flight where the camera is. */
  function cutFlight(): void {
    if (!flight) return;
    flight = null;
    countOwed(true);
  }

  /** Moves the camera and its target over the plan, as far as the islands stay in sight. Without `by`, only what that asks for. */
  function holdView(by?: Shift): void {
    if (flight) return; // a click that shakes does not cut it
    const step = keepOwed(areaNow(), { position: camera.position, target: orbit.target }, camera.aspect, owed, by), { x, z } = step.by;
    owed = step.owed;
    for (const point of [orbit.target, camera.position]) point.set(point.x + x, point.y, point.z + z);
  }

  /** Carries the map some pixels, as if it was held. */
  function slide(pixels: Pixels): void {
    holdView(dragShift(pixels, { position: camera.position, target: orbit.target }, height));
    syncCamera();
    labelsDirty = true;
  }

  /** ADR 0058: once the hand is still, if no island is left in sight the camera goes back to the limit, over the plan and only once. */
  function comeBack(): void {
    if (homing !== "due") return;
    if (mode !== "manual") {
      homing = null;
      return;
    }
    if (flight || dragging || pointers.size || held.size || zooming.size || glide || orbitMoving) return; // each of them asks for a frame when it ends
    const wait = SWIPE_MS - (performance.now() - (swipe?.at ?? -Infinity));
    window.clearTimeout(homingTimer);
    if (wait > 0) {
      homingTimer = window.setTimeout(schedule, wait);
      return;
    }
    homing = null;
    camera.updateMatrixWorld();
    const view = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).elements;
    const left = [...islands.values()].filter(shown).map((island) => {
      const { model: { agentId }, recipe: { blocks }, center: { x, y, z } } = island;
      return { hull: shapeOf(island, view).hull, blocks, center: { x, y: y + liftOf(agentId), z } };
    });
    if (!anyInSight(left, view, { width, height, panels: hudBoxes() })) goBack();
  }

  /** Over the plan, from where the camera is to the limit. */
  function goBack(): void {
    homing = flight = null;
    countOwed();
    if (!owed) return;
    const from = poseNow();
    flyTo({ target: from.target.clone().add(new Vector3(owed.x, 0, owed.z)), offset: from.offset }, false);
    if (flight) homing = "back";
  }

  /** The hand came down with the camera on its way back: it stays there, and goes on when the hand lets go. */
  function pauseReturn(): void {
    if (homing !== "back") return;
    homing = "due";
    cutFlight();
  }

  /** Nothing holds the camera any more. */
  const freed = (): void => { if (homing === "due") schedule(); };

  function turnBy({ theta, phi }: { theta: number; phi: number }): void {
    const offset = new Spherical().setFromVector3(camera.position.clone().sub(orbit.target));
    offset.theta += theta;
    offset.phi = MathUtils.clamp(offset.phi + phi, orbit.minPolarAngle, orbit.maxPolarAngle);
    applyPose({ target: orbit.target.clone(), offset: new Vector3().setFromSpherical(offset) });
    holdView();
    syncCamera();
  }

  /** The keys held and the glide of a drag, until nothing moves: then no frame is asked for. */
  function travel(now: number): boolean {
    const ms = MathUtils.clamp(now - travelAt, 1, TRAVEL_STEP_MS);
    travelAt = now;
    if (mode !== "manual" || flight) { // another session came, or the camera flies
      stopTravel();
      return false;
    }
    if (held.size) {
      const towards = (turns: boolean) => heading([...held.values()].filter((key) => key.turns === turns).map((key) => key.to));
      const turn = towards(true), move = towards(false);
      if (turn) turnBy(keyTurn(turn, ms));
      if (move) slide(keyDrag(move, ms, height));
      for (const [code, { until }] of held) if (until <= now) held.delete(code);
      return (turn !== null || move !== null) && held.size > 0;
    }
    if (!glide) return false;
    const { by, speed } = glideStep(glide, ms);
    slide(by);
    glide = speed;
    return speed !== null;
  }

  function stopTravel(): void {
    held.clear();
    zooming.clear();
    glide = null;
    freed();
  }

  /** Ends the glide of a turn where it is: in OrbitControls it goes on for a second, also while the map is carried. */
  function stopTurning(): void {
    if (orbitMoving) applyPose(poseNow());
  }

  /** Lets go of everything the person holds: the window lost the focus or is not seen, a trip starts. */
  function letGo(): void {
    stopTravel();
    stopTurning();
    if (pointers.size && pressed) pressed.far = true; // letting go of the button now is no click
    // OrbitControls has its own hold of them, and lets go of one, and of its capture, only when the page says that it was cancelled
    for (const pointerId of [...pointers.keys()]) canvas.dispatchEvent(new PointerEvent("pointercancel", { pointerId }));
    pointers.clear();
    carrying = turning = dragging = false;
  }

  // ADR 0058: before OrbitControls sees them. Its own buttons only turn; what carries the map is done here.
  canvas.addEventListener("pointerdown", (event) => {
    glide = null; // the hand that comes down stops the map
    pauseReturn();
    stopTurning();
    if (event.pointerType !== "touch") pointers.clear();
    if (!pointers.size) pressed = { x: event.clientX, y: event.clientY, button: event.button, far: false };
    else if (pressed) pressed.far = true; // two fingers are no click
    if (trip) return; // N7: the trip owns the camera
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    trail = [];
    const modified = event.shiftKey || event.ctrlKey || event.metaKey, turns = dragTurns(event.button, modified, getDrag());
    carrying = pointers.size > 1 || turns === false;
    turning = !carrying && turns === true;
    // OrbitControls swaps the two with a modifier, and does not pan
    orbit.mouseButtons.LEFT = orbit.mouseButtons.RIGHT = turning ? (modified ? MOUSE.PAN : MOUSE.ROTATE) : null;
    orbit.touches.ONE = getDrag() === "turn" ? TOUCH.ROTATE : null;
    if (!carrying) return;
    dragging = true;
    lastSceneActivityAt = lastInput = performance.now();
    if (ambientLive) schedule();
  }, true);

  canvas.addEventListener("pointermove", (event) => {
    const was = pointers.get(event.pointerId);
    if (!was || !pressed) return;
    if (event.pointerType === "mouse" && event.buttons === 0) return dropPointer(event.pointerId, false); // it was let go out of sight
    const now = performance.now(), at = { x: event.clientX, y: event.clientY };
    let x = at.x - was.x, y = at.y - was.y;
    if (!pressed.far) {
      const far = Math.hypot(at.x - pressed.x, at.y - pressed.y);
      if (far <= DRAG_SLOP) return;
      pressed.far = true;
      // from the edge of what is a click, so that the map does not jump
      [x, y] = [(at.x - pressed.x) * (1 - DRAG_SLOP / far), (at.y - pressed.y) * (1 - DRAG_SLOP / far)];
    }
    pointers.set(event.pointerId, at);
    if (trip) return;
    // before OrbitControls turns it: around what is in the middle of the view, and not around a target that is over or under the ground
    if (turning) byHand();
    if (!carrying) return;
    // two fingers carry it with the point between them
    const by = { x: x / pointers.size, y: y / pointers.size };
    byHand();
    trail = trailOf(trail, { ...by, at: now });
    slide(by);
    schedule();
  }, true);

  function dropPointer(id: number, thrown: boolean): void {
    if (!pointers.delete(id)) return;
    const now = performance.now();
    lastSceneActivityAt = lastInput = now;
    if (pressed?.far) dragEnd = now;
    if (pointers.size) { // one finger stays: it does what one finger does
      carrying = getDrag() === "move";
      turning = !carrying;
      trail = [];
      return;
    }
    if (thrown && carrying && pressed?.far && !trip && !reduced.matches) {
      glide = releaseSpeed(trail, now);
      travelAt = now;
      if (glide) schedule();
    }
    carrying = turning = dragging = false;
    freed();
  }
  canvas.addEventListener("pointerup", (event) => dropPointer(event.pointerId, true), true);
  canvas.addEventListener("pointercancel", (event) => dropPointer(event.pointerId, false), true);

  canvas.addEventListener("wheel", (event) => {
    if (trip) return;
    const { deltaX, deltaY, deltaMode, ctrlKey } = event, { wheelDeltaY } = event as WheelEvent & { wheelDeltaY?: number };
    swipe = readWheel(swipe, { deltaX, deltaY, deltaMode, ctrlKey, wheelDeltaY, scale: window.devicePixelRatio, at: performance.now() }, getWheel() === "zoom");
    if (swipe.kind === "zoom") {
      if (flight) byHand(); // OrbitControls tells of it once it has moved the camera
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    byHand();
    slide({ x: -deltaX, y: -deltaY });
    schedule();
  }, { capture: true, passive: false });

  orbit.addEventListener("start", () => {
    glide = null;
    dragging = true;
    lastSceneActivityAt = lastInput = performance.now();
    if (ambientLive) schedule();
  });
  orbit.addEventListener("end", () => {
    dragging = carrying && pointers.size > 0; // a wheel may turn while the map is held
    lastSceneActivityAt = lastInput = performance.now();
  });
  orbit.addEventListener("change", () => {
    if (updatingOrbit) return;
    // a click that shakes turns it a hair, and does not take the camera from who speaks
    if (!(turning && pressed && !pressed.far)) byHand();
    holdView();
    syncCamera();
    orbitMoving = !reduced.matches;
    labelsDirty = true;
    schedule();
  });

  function goToOverview(): void {
    manualInput();
    stopTravel();
    mode = "overview";
    cardDue = null; // Home is always the same place, also with a card open
    aim(false, false, true);
  }

  /** ADR 0066: a notice was pressed. One island is seen as with a double click on it; many, all of them and no nearer. */
  function goToIslands(ids: readonly string[]): void {
    const wanted = ids.flatMap((id) => islands.get(id) ?? []);
    if (trip || !wanted.length) return; // N7: the trip owns the camera
    manualInput();
    stopTravel();
    cardDue = null;
    const alone = aroundIsland = wanted.length === 1;
    if (alone) {
      mode = "island";
      selectedIsland = wanted[0].model.agentId;
    }
    const pose = fitPerspective(wanted.flatMap(islandBounds), camera.position.clone().sub(orbit.target).normalize(), camera.aspect, height >= 680, undefined, alone);
    const to = poseOver({ pose, islands: subjects(), show: ids, screen: { width, height, panels: hudBoxes() }, area: areaNow() });
    orbit.maxDistance = Math.max(orbit.maxDistance, to.offset.length());
    flyTo(to, false);
  }

  /** Shift pressed or let go with an arrow down: from now on it turns, or moves. */
  const shiftKeys = (turns: boolean): void => { for (const key of held.values()) if (key.until === Infinity) key.turns = turns; };

  canvas.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return stopTravel(); // Ctrl+arrows change of project
    shiftKeys(event.shiftKey);
    const to = keyDirection(event);
    if (!to && !["Home", "+", "=", "-", "−"].includes(event.key)) return;
    event.preventDefault();
    if (trip) return; // N7: the trip owns the camera
    if (event.key === "Home") return goToOverview();
    if (to) {
      if (!reduced.matches) {
        // it repeats while it is held; one that was down from before the camera let go of it does not count
        if (event.repeat) return;
        byHand();
        const now = performance.now();
        if (!held.size) travelAt = now;
        held.set(event.code, { to, turns: event.shiftKey, at: now, until: Infinity });
      } else {
        byHand();
        if (event.shiftKey) turnBy(keyTurn(to, KEY_STEP_MS));
        else slide(keyDrag(to, KEY_STEP_MS, height));
      }
      schedule();
      return;
    }
    byHand();
    zooming.add(event.code);
    const offset = new Spherical().setFromVector3(camera.position.clone().sub(orbit.target));
    offset.radius = MathUtils.clamp(["+", "="].includes(event.key) ? offset.radius / 1.12 : offset.radius * 1.12, MIN_DISTANCE, orbit.maxDistance);
    applyPose({ target: orbit.target.clone(), offset: new Vector3().setFromSpherical(offset) });
    holdView();
    syncCamera();
    schedule();
  });
  window.addEventListener("keyup", (event) => {
    if (zooming.delete(event.code)) freed();
    const key = held.get(event.code);
    if (!key) return shiftKeys(event.shiftKey);
    const now = performance.now();
    lastSceneActivityAt = lastInput = now;
    if (now - key.at >= KEY_TAP_MS) held.delete(event.code);
    else key.until = key.at + KEY_TAP_MS;
    schedule();
  });
  canvas.addEventListener("blur", () => {
    held.clear();
    zooming.clear();
    freed();
  });
  window.addEventListener("blur", letGo);

  canvas.addEventListener("dblclick", (event) => {
    if (trip || performance.now() - dragEnd < AFTER_DRAG_MS) return; // N7: the trip owns the camera
    const picked = firstClick ? islands.get(firstClick.under ?? "") : islandAt(event.clientX, event.clientY);
    if (!picked) {
      const rect = canvas.getBoundingClientRect();
      // a sign or a name is not the sky
      if (!firstClick && signs.at(event.clientX, event.clientY) === null && tags.at(event.clientX - rect.left, event.clientY - rect.top) === null) goToOverview();
      return;
    }
    manualInput();
    stopTravel();
    mode = "island";
    selectedIsland = picked.model.agentId;
    aim(false, false, true);
  });

  // The gestures, told once. There is nothing kept for it: whoever chose what a drag does, or used the camera, knows them (byHand).
  let hint: HTMLElement | null = null, hintTimer = 0;
  let hintDue = !dragKnown() && !preview && pose === null && labelsVisible;
  function showHint(): void {
    hintDue = false;
    hint = document.createElement("p");
    hint.className = "voxel-hint";
    hint.setAttribute("aria-hidden", "true"); // the canvas says it, and more
    hint.textContent = "Arrastrá para moverte y con el botón derecho girá. Con la rueda, o pellizcando, te acercás. Doble clic en el cielo: vista general.";
    overlay.append(hint);
    hintTimer = window.setTimeout(hideHint, HINT_MS);
  }
  function hideHint(): void {
    window.clearTimeout(hintTimer);
    hint?.remove();
    hint = null;
    hintDue = false;
  }
  onDrag(() => {
    describeCamera();
    hideHint();
  });

  function push(block: Block, x = 0, y = 0, z = 0, color = working): void {
    const group = bucket.get(block.kind) ?? [];
    if (!bucket.has(block.kind)) bucket.set(block.kind, group);
    group.push({ block, x, y, z, color });
  }

  function upload(kind: "work" | "packet"): void {
    const material = kind === "packet" ? traceMaterial : materials.get(kind)!;
    const entries = bucket.get(kind) ?? [];
    let mesh = batch.get(kind);
    if (!entries.length) {
      if (mesh) mesh.count = 0;
      return;
    }
    if (!mesh || mesh.instanceMatrix.count < entries.length) {
      if (mesh) {
        scene.remove(mesh);
        mesh.dispose();
      }
      mesh = new InstancedMesh(geometry, material, Math.max(16, 2 ** Math.ceil(Math.log2(entries.length))));
      mesh.name = `voxels:${kind}`;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.receiveShadow = kind !== "packet";
      mesh.frustumCulled = false;
      batch.set(kind, mesh);
      scene.add(mesh);
    }
    mesh.count = entries.length;
    for (const [i, { block, x, y, z, color }] of entries.entries()) {
      const size = block.size ?? 1;
      matrix.makeScale(size, size, size).setPosition(x + block.x, y + block.y, z + block.z);
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, block.shade === undefined ? color : surfaceColor.copy(color).multiplyScalar(block.shade));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  function routeLighting(route: Route) {
    const cached = routeLights.get(route);
    if (cached) return cached;
    const last = route.points.length - 1;
    const middle = Math.floor(last / 2);
    const color = route.fixtureOnly ? fixtureLantern : idleLantern;
    const from = islands.get(route.from), to = islands.get(route.to);
    const main = islands.get(model?.main.agentId ?? "");
    const step = last >= 22 ? 5 : last >= 10 ? 3 : 1;
    const beacons: number[] = [];
    if (last >= 0) {
      if (step === 1) {
        beacons.push(middle);
      } else {
        for (let k = 1; k <= step; k++) {
          beacons.push(Math.max(1, Math.min(last - 1, Math.round((last * k) / (step + 1)))));
        }
      }
    }
    const lighting = {
      colors: route.points.map(() => color.clone()),
      strength: route.points.map(() => 0),
      beacons: [...new Set(beacons)],
      gapRatio: from && to && main ? terraceGapRatio(from, to, main) : null,
    };
    routeLights.set(route, lighting);
    return lighting;
  }

  function traceGroup(material: MeshBasicMaterial, capacity: number, name: string): InstancedMesh {
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.name = name;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  }

  function reserveTrace(needed: number): boolean {
    if (!needed || (trace && trace.core.instanceMatrix.count >= needed)) return false;
    if (trace) {
      for (const mesh of Object.values(trace)) {
        scene.remove(mesh);
        mesh.dispose();
      }
    }
    const capacity = Math.max(16, 2 ** Math.ceil(Math.log2(needed)));
    trace = {
      core: traceGroup(traceMaterial, capacity, "voxel-route-lamps"),
      plate: traceGroup(tracePlate, capacity * 3, "voxel-route-caps"),
      leaf: traceGroup(traceLeaf, capacity * 2, "voxel-route-leaves"),
    };
    return true;
  }

  function drawLinks(now: number, rebuild: boolean): void {
    const total = [...routes.values()].reduce((n, route) => n + routeLighting(route).beacons.length, 0);
    rebuild = reserveTrace(total + movingLamps.length) || rebuild;
    if (!trace) {
      beam.update([]);
      diagnosticRoutes = [];
      return;
    }
    const { core, plate, leaf } = trace;
    const strips: VoxelBeamStrip[] = [];
    diagnosticRoutes = [];
    let instance = 0, leafCount = 0;
    function cap(at: number, x: number, y: number, z: number, size: number): void {
      matrix.makeScale(size, size * 0.23, size).setPosition(x, y, z);
      plate.setMatrixAt(at, matrix);
    }
    for (const route of routes.values()) {
      const points = route.points;
      const { colors, strength, beacons, gapRatio } = routeLighting(route);
      const building = route.building;
      const progress = building === null ? 1 : clamp((now - building) / (route.buildSpan ?? BUILD));
      const count = Math.ceil(points.length * progress);
      const transfers = queued.flatMap((item) => {
        const at = item.legs.findIndex((leg) => leg.route === route);
        if (at < 0) return [];
        const global = eventProgress(item.start, now, TRAVEL);
        if (item.legs.length === 1 && !item.tail.length) return [{ outbound: item.outbound, reverse: item.legs[0].reverse, travel: global }];
        // N1: the packet flies the legs one after the other; each leg's lights follow its own share of the flight
        const total = item.legs.reduce((n, leg) => n + leg.route.points.length, item.tail.length);
        const before = item.legs.slice(0, at).reduce((n, leg) => n + leg.route.points.length, 0);
        const local = clamp((global * total - before) / points.length);
        if ((local >= 1 && at < item.legs.length - 1) || (local <= 0 && at > 0)) return [];
        return [{ outbound: item.outbound, reverse: item.legs[at].reverse, travel: local }];
      });
      const first = transfers[0];
      const idle = route.fixtureOnly ? fixtureLantern : idleLantern;
      let lit = 0, pulsing = 0;
      for (let i = 0; i < count; i++) {
        let intensity = 0;
        let accent = idle;
        for (const { travel, reverse, outbound } of transfers) {
          const order = reverse ? points.length - 1 - i : i;
          const fraction = order / Math.max(1, points.length - 1);
          const nearest = Math.round(travel * (points.length - 1));
          if (building === null && fraction > travel * 1.19 && order !== nearest) continue;
          // Keep the brightest light with the packet. If two packets cross,
          // the stronger crest supplies its color without blending the tones.
          const crest = building !== null ? Number(i === count - 1) : Math.max(
            order === nearest ? 0.70 : 0,
            clamp(1 - Math.abs(travel + 0.025 - fraction) * 6),
          );
          const light = 0.48 + 0.52 * crest;
          if (light <= intensity) continue;
          intensity = light;
          accent = outbound ? outboundLantern : inboundLantern;
        }
        if (intensity > 0) lit++;
        if (intensity >= 0.66) pulsing++;
        colors[i].copy(idle).lerp(accent, intensity > 0 ? 0.7 + 0.3 * intensity : 0);
        strength[i] = intensity;
      }
      strips.push({ points, shown: count, colors, strength });
      let visibleBeacons = 0;
      for (const i of beacons) {
        if (i >= count) break;
        const point = points[i];
        core.setColorAt(instance, colors[i]);
        const leafy = i === beacons[Math.floor(beacons.length / 2)];
        if (rebuild) {
          const scale = leafy ? 1.65 : 1;
          matrix.makeScale(0.61 * scale, 0.65 * scale, 0.61 * scale).setPosition(point);
          core.setMatrixAt(instance, matrix);
          cap(instance * 3, point.x, point.y - 0.36 * scale, point.z, 0.94 * scale);
          cap(instance * 3 + 1, point.x, point.y + 0.36 * scale, point.z, 0.88 * scale);
          cap(instance * 3 + 2, point.x, point.y + 0.50 * scale, point.z, 0.51 * scale);
          if (leafy) {
            matrix.makeScale(0.53, 0.17, 0.36).setPosition(point.x + 0.51, point.y + 0.63, point.z + 0.14);
            leaf.setMatrixAt(leafCount, matrix);
            matrix.makeScale(0.34, 0.17, 0.28).setPosition(point.x - 0.51, point.y + 0.58, point.z - 0.21);
            leaf.setMatrixAt(leafCount + 1, matrix);
          }
        }
        if (leafy) leafCount += 2;
        instance++;
        visibleBeacons++;
      }
      if (progress === 1) {
        route.building = null;
        route.buildSpan = undefined;
      }
      diagnosticRoutes.push({
        from: route.from, to: route.to, fixtureOnly: route.fixtureOnly,
        shown: count, total: points.length, beacons: visibleBeacons, gapRatio, lit, pulse: pulsing,
        tone: !first ? null : first.outbound ? "gold" : "violet",
        firstLight: !first ? null : first.reverse ? "to" : "from",
      });
    }
    beam.update(strips);
    let plateCount = instance * 3;
    for (const { x, y, z } of movingLamps) {
      cap(plateCount++, x, y - 0.43, z, 0.91);
      cap(plateCount++, x, y + 0.43, z, 0.83);
      cap(plateCount++, x, y + 0.58, z, 0.46);
      matrix.makeScale(0.37, 0.13, 0.25).setPosition(x + 0.25, y + 0.51, z + 0.12);
      leaf.setMatrixAt(leafCount++, matrix);
    }
    core.count = instance;
    plate.count = plateCount;
    leaf.count = leafCount;
    if (rebuild) core.instanceMatrix.needsUpdate = true;
    if (rebuild || movingLamps.length) {
      plate.instanceMatrix.needsUpdate = true;
      leaf.instanceMatrix.needsUpdate = true;
    }
    if (core.instanceColor) core.instanceColor.needsUpdate = true;
  }

  function assemble(now: number): void {
    const work = bucket.get("work");
    if (work) work.length = 0;
    visibleWork = 0;
    for (const island of islands.values()) {
      const { top } = island.recipe;
      const progress = island.building === null ? 1 : clamp((now - island.building) / BUILD);
      meshes.apply(island, islandCut(island, now), markDim(marks.get(island.model.agentId), now));
      if (progress === 1 && island.building !== null) {
        island.building = null;
        labelsDirty = true;
      }
      if (island.model.mark === "work" && progress > 0.76 && shown(island)) {
        push({ x: 0, y: top + 0.14, z: 0, kind: "work", size: 0.54 }, island.center.x, liftOf(island.model.agentId), island.center.z);
        visibleWork++;
      }
    }

    upload("work");
    worldDirty = false;
  }

  function updateDetail(now: number): void {
    const main = islands.get(model?.main.agentId ?? "");
    let focused = (mode === "island" ? islands.get(selectedIsland ?? "") : undefined)
      ?? islands.get(focus ?? "") ?? main;
    if (import.meta.env.DEV && useCapturePose) {
      focused = pose === "island-close" ? [...islands.values()].find((island) => island !== main && island.hub === null) ?? main : main;
    }
    if (mode === "manual") {
      let nearest = Infinity;
      for (const island of islands.values()) {
        const distance = island.center.distanceToSquared(orbit.target);
        if (distance < nearest) {
          nearest = distance;
          focused = island;
        }
      }
    }
    nearIsland = focused?.model.agentId ?? null;
    // F10b (decision 4): the shadow camera follows the focus island's float in steps of 1/64 block.
    const focusLift = focused ? liftOf(focused.model.agentId) : 0;
    if (focused !== shadowFocus || Math.abs(focusLift - shadowLift) >= 1 / 64) {
      shadowFocus = focused;
      shadowLift = focusLift;
      if (focused) {
        const { halfX, halfZ, top, bottom } = focused.recipe;
        const center = focused.center.clone().setY((top + bottom) * 0.5 + focusLift);
        const extent = Math.hypot(halfX, (top - bottom) * 0.5, halfZ);
        shadowRadius = extent * 1.2;
        const distance = extent * 2 + 10;
        sunlight.position.copy(sunDirection).setLength(distance).add(center);
        sunlight.target.position.copy(center);
        const shadow = sunlight.shadow.camera;
        shadow.left = shadow.bottom = -shadowRadius;
        shadow.right = shadow.top = shadowRadius;
        shadow.near = distance - shadowRadius;
        shadow.far = distance + shadowRadius;
        shadow.updateProjectionMatrix();
      } else shadowRadius = 0;
      renderer.shadowMap.needsUpdate = true;
    }
    const focalPixels = height * renderer.getPixelRatio() / (2 * Math.tan(MathUtils.degToRad(camera.fov / 2)));
    // N7: during a trip the detail follows the pose it ends on (or leaves from), so it neither pops while the camera moves nor
    // depends on the path (a session after a trip draws what the same session loaded directly draws).
    const eye = trip ? tripBase.target.clone().add(tripBase.offset) : camera.position;
    const views = [...islands].map(([id, island]) => ({
      id, hub: island.hub !== null, shadow: island === focused,
      pixelsPerBlock: focalPixels / Math.max(1, island.center.distanceTo(eye)),
      priority: island === focused ? 2 : island === main ? 1 : 0, trim,
    }));
    detailScenery = sceneryTriangles();
    const budget = FRAME_TRIANGLES - SPARE_TRIANGLES - detailScenery;
    // Not during a trip: the frame that is seen is not the one the detail follows.
    const few = !trip && islands.size <= FEW_ISLANDS;
    trim.limit = few ? FEW_TRIANGLES - SPARE_TRIANGLES - detailScenery : Infinity;
    trim.out = few ? islandsOut(trim.out) : new Set();
    const state = meshes.update(views, now, !reduced.matches && !trip, budget, trip !== null);
    frameLimit = few && meshes.triangles() + detailScenery <= FEW_TRIANGLES ? FEW_TRIANGLES : FRAME_TRIANGLES;
    lodMoving = state.blending;
    if (state.changedShadow) renderer.shadowMap.needsUpdate = true;
  }

  /** The islands that do not touch the frame. `was`: the ones that did not in the last one, which have to come nearer to count. */
  function islandsOut(was: ReadonlySet<string>): Set<string> {
    camera.updateMatrixWorld();
    const { elements } = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), out = new Set<string>();
    for (const [id, island] of islands) {
      if (outOfFrame(elements, ...drawnBox(raised(island)), was.has(id) ? BACK_MARGIN : OUT_MARGIN)) out.add(id);
    }
    return out;
  }

  /** What a frame draws besides the islands (sky, bridges, persons, birds, water drops), rounded up so the detail does not follow every drop. */
  function sceneryTriangles(): number {
    let total = 0;
    for (const object of scene.children) {
      if (!(object instanceof Mesh) || !object.visible) continue;
      const { index, attributes } = object.geometry as BufferGeometry;
      total += (index?.count ?? attributes.position?.count ?? 0) / 3 * (object instanceof InstancedMesh ? object.count : 1);
    }
    return Math.ceil(total / 20_000) * 20_000;
  }

  function updateEffects(now: number): void {
    const existing = bucket.get("packet");
    if (existing) existing.length = 0;
    movingLamps.length = 0;
    activeRelay = null;
    activeLegs = [];
    activePulse = null;
    activePulseTone = null;
    for (const item of queued) {
      if (now < item.start) continue;
      const { from, to, legs } = item;
      const travel = eventProgress(item.start, now, TRAVEL);
      const origin = islands.get(from)?.center;
      const destination = islands.get(to)?.center;
      if (!origin || !destination) {
        item.arrived = true; // its island left: nobody waits for it, and the scene goes back to rest
        continue;
      }
      const tone = item.outbound ? "gold" : "violet";
      if (!item.arrived) {
        activeRelay = { from, to, progress: travel, tone };
        activeLegs = legs.map((leg): [string, string, boolean] => [leg.route.from, leg.route.to, leg.reverse]);
      }
      // F10d: the packet rides a messenger bird (voxel-events.ts); here only its arrival.
      if (travel >= 1 && !item.arrived) {
        item.arrived = true;
        const times = item.fresh ? relayTimes.fresh : relayTimes.existing;
        times.push(performance.now() - item.created);
        if (times.length > 3) times.shift();
        pulses++;
        pulsesUntil.set(to, { end: now + PULSE, outbound: item.outbound });
        // A returned packet lands with sparkles at the bridge's end, on the exact arrival time.
        const last = legs.at(-1);
        const end = item.tail.at(-1)?.point ?? (last?.reverse ? last.route.points[0] : last?.route.points.at(-1));
        if (!item.outbound && end) events.sparkle(to, item.start + TRAVEL, end);
        worldDirty = true;
      }
    }
    for (const [id, { end, outbound }] of pulsesUntil) {
      const island = islands.get(id);
      if (!island || (now >= end && end !== now)) {
        pulsesUntil.delete(id);
        continue;
      }
      if (!shown(island)) continue;
      activePulse = id;
      activePulseTone = outbound ? "gold" : "violet";
      const r = island.recipe.radius - 2;
      const size = 0.24 + 0.36 * clamp((end - now) / PULSE);
      const color = outbound ? outboundLantern : inboundLantern;
      for (let side = -r; side <= r; side += 2) {
        for (const [x, z] of [[side, r], [side, -r], [r, side], [-r, side]]) {
          if (Math.abs(x) + Math.abs(z) > r * 1.55) continue;
          push({ x, y: 1.15, z, kind: "packet", size }, island.center.x, liftOf(id), island.center.z, color);
        }
      }
    }
    for (let i = queued.length - 1; i >= 0; i--) if (queued[i].arrived) queued.splice(i, 1);

    upload("packet");
  }

  /** Adds one frame to the add being measured; closes it (last frame = the first with every island drawn). */
  function recordAddFrame(frame: AddFrame, layout: number, complete: boolean): void {
    const add = currentAdd!;
    add.layoutMs += layout;
    add.frames.push(frame);
    if (add.frames.length > 120) add.frames.shift();
    if (!complete) return;
    const most = (pick: (frame: AddFrame) => number) => Math.max(...add.frames.map(pick));
    lastAdd = { ids: add.ids, layoutMs: add.layoutMs, stageMs: most((f) => f.stageMs), buildMs: most((f) => f.buildMs),
      submitMs: most((f) => f.submitMs), totalMs: most((f) => f.totalMs), frames: add.frames };
    if (import.meta.env.DEV) {
      measuredAdds.push(lastAdd);
      if (measuredAdds.length > 128) measuredAdds.shift();
    }
    currentAdd = null;
  }

  function cancelFrame(): void {
    if (raf) window.cancelAnimationFrame(raf);
    if (timer) window.clearTimeout(timer);
    raf = timer = cadence = 0;
    scheduledSlot = undefined;
  }

  function scheduleCadence(rate: number, pulseWait: number): void {
    const now = performance.now();
    const period = 1000 / rate;
    if (cadence !== rate) {
      cadence = rate;
      nextFrameAt = now + period;
    } else if (nextFrameAt <= now) {
      nextFrameAt += period * (Math.floor((now - nextFrameAt) / period) + 1);
    }
    const delay = Math.max(0, nextFrameAt - now - FRAME_LEAD_MS);
    if (pulseWait < delay) schedule(pulseWait);
    else schedule(delay, nextFrameAt);
  }

  function scheduleIdlePhase(hz: number): void {
    cadence = 0;
    idleHz = hz;
    const boundary = nextStep(presentedPhase, hz) * 1000;
    schedule(Math.max(0, boundary - performance.now() - FRAME_LEAD_MS), "idle");
  }

  function schedule(delay = 0, slot?: number | "idle"): void {
    if (minimized || document.hidden) return;
    const held = guard.wait(performance.now());
    if (held > delay) [delay, slot] = [held, undefined];
    if (raf) {
      // An immediate request can use an already queued refresh even before the idle phase changes.
      if (!delay && slot === undefined && scheduledSlot === "idle") scheduledSlot = undefined;
      return;
    }
    if (timer) {
      if (delay) return;
      window.clearTimeout(timer);
      timer = 0;
    }
    if (delay > 0) {
      timer = window.setTimeout(() => { timer = 0; schedule(0, slot); }, delay);
    } else {
      scheduledSlot = slot;
      raf = window.requestAnimationFrame(draw);
    }
  }

  /** An error in a frame would leave the world still for good: nobody else asks for the next one. */
  function draw(now: number): void {
    try {
      drawFrame(now);
      guard.drawn();
    } catch (error) {
      guard.failed(error, performance.now());
      cancelFrame();
      worldDirty = treeDirty = labelsDirty = true; // what the frame took as done may not be on screen
      schedule();
      frame.use(); // the pass of the shadows draws in its map, and does not come back from it if it breaks
    }
  }

  function drawFrame(now: number): void {
    const slot = scheduledSlot;
    scheduledSlot = undefined;
    raf = 0;
    if (minimized || document.hidden) return;
    if (hintDue && meshReady && model && !trip) showHint();
    if (graphics.isContextLost()) { // nothing would reach the card; `webglcontextrestored` asks for the next frame
      cadence = 0;
      return;
    }
    const animated = ambient && fps > 0 && !reduced.matches;
    const nextClocks = worldClocks(now, animated, motion, slot === "idle" ? idleHz : PHASE_HZ, presentedPhase);
    if (slot === "idle" && animated && nextClocks.phase <= presentedPhase) {
      schedule(0, "idle");
      return;
    }
    // A cadence timer owns one slot even if rAF stamps the callback before its deadline.
    if (cadence && slot === nextFrameAt) nextFrameAt += 1000 / cadence;
    const measuring = measureBuild || currentAdd !== null || trip !== null;
    const started = performance.now();
    const interval = lastDrawAt ? started - lastDrawAt : 0;
    lastDrawAt = started;
    if (panelsLate) {
      panelsLate = false;
      if (mode === "overview" && !trip && framing?.rule === "subset" && fixedPanels().key !== framedPanels) aim(true);
    }
    if (cardDue) showPicked();
    const moving = cameraFrame(now);
    if (tripSkipDraw) {
      // N7: the frame of the swap only takes the new world in; the clouds on screen stay, and the next frame builds it.
      tripSkipDraw = false;
      logTripFrame(performance.now() - started, 0, 0, interval);
      schedule();
      return;
    }
    // fixes-e: a slice of the staged upload (buffers and programs of the islands still hidden), before anything draws.
    // N7: under the clouds the compiles are spread (none in the frame that builds the new world, 6 in each of the next).
    const compiles = trip ? (tripJustSwapped ? 0 : TRAVEL_COMPILES_PER_FRAME) : Infinity;
    tripJustSwapped = false;
    const staged = meshes.stage(qaStageAll ? Infinity : STAGE_BYTES, {
      render: (stageScene) => withPixel(() => renderer.render(stageScene, camera)),
      compile: (group) => qaStageAll ? (renderer.compile(group, camera, scene), null) : renderer.compileAsync(group, camera, scene),
    }, compiles);
    const stageMs = measuring ? performance.now() - started : 0;
    // treeDirty: the shadow map was drawn without it, and at rest nobody would draw it again
    if (staged.promoted) worldDirty = treeDirty = labelsDirty = true;
    // fixes-e: an island's walk (its spots and loop, 4–16 ms) is worked out from its second hidden frame, one step per frame,
    // so its first visible frame does not pay for it.
    let walksLeft = false;
    for (const [id, island] of islands) {
      if (island.hub !== null || meshes.ready(id) || walkReady.has(id)) continue;
      walksLeft = true;
      if (!hiddenSeen.has(id)) hiddenSeen.add(id);
      else {
        if (crews.prepareStep(id, island.recipe)) walkReady.add(id);
        break;
      }
    }
    // The sign of an island is measured from its first hidden frame, which has no walk: it costs 2-4 ms the first time.
    if (!trip && labelsVisible) {
      const waiting = signs.unmeasured().filter((id) => !meshes.ready(id));
      if (waiting.length) signs.measure(waiting.slice(0, TRAVEL_LABELS_PER_FRAME));
    }
    // N7: under the clouds, the walks of the islands already up close: one step per frame, and their characters wait for it.
    const walking = trip && tripSwapped ? pendingWalks()[0] : undefined;
    if (walking) crews.prepareStep(walking.model.agentId, walking.recipe);
    const addShown = currentAdd?.ids.every((id) => !islands.has(id) || meshes.ready(id)) ?? false;
    // F10b: the living world hangs off the same phase as the water (12 steps per second, 0 without the ambient).
    // fixes-e: worldClocks() says what each switch stops.
    clocks = nextClocks;
    const t = clocks.phase;
    const worldLive = clocks.live;
    if (floatIslands(t, worldLive, now)) {
      worldDirty = labelsDirty = true;
    }
    wind.value = clocks.wind;
    updateDetail(now);
    const building = [...islands.values()].some((island) => island.building !== null);
    if (treeDirty || building) renderer.shadowMap.needsUpdate = true;
    // F10d: events and sinks draw until they end, then nothing (D12).
    const marksBusy = [...marks.values()].some((state) => markMoving(state, now));
    if (marksBusy) worldDirty = true;
    const shouldAnimate = queued.length > 0 || pulsesUntil.size > 0 || building || events.busy() || marksBusy;
    const reload = worldDirty || building;
    if (reload) liftRoutes();
    if (reload) assemble(now);
    if (shouldAnimate || batch.get("packet")?.count) updateEffects(now);
    if (reload || shouldAnimate) drawLinks(now, reload);
    eventsActive = events.update(now, lifts) + [...marks.values()].filter((state) => markMoving(state, now)).length;
    voxels = (trace ? trace.core.count + trace.plate.count + trace.leaf.count : 0)
      + [...batch.values()].reduce((total, mesh) => total + mesh.count, 0)
      + [...islands.values()].reduce((total, island) => total + island.recipe.blocks.length / 4, 0);
    life.update(t, lifts, shownLevel, worldLive);
    const crowd = crews.update([...islands].filter(([, island]) => island.hub === null && !(trip && walkPending(island)))
      .map(([id, { model: agent, recipe, building }]) => ({ id, model: agent, recipe, building })), t, clocks.agents, LAYOUT_STEP_MS);
    // the places of an island are worked out over a few frames, and only then its sign knows who has none
    if (crews.pending()) crewsWaiting = true;
    else if (crewsWaiting) {
      crewsWaiting = false;
      for (const island of islands.values()) if (island.hub === null) showLabel(island.model);
    }
    // how tall a person stands on screen, before it is drawn bigger from afar
    const stand = AGENT_SCALE * FIGURE_TOP * height / (2 * Math.tan(MathUtils.degToRad(camera.fov / 2)));
    const upright = Math.hypot(camera.position.x - orbit.target.x, camera.position.z - orbit.target.z) / Math.max(1, camera.position.distanceTo(orbit.target));
    const drawPersons = () => agents.update(crowd, islands, lifts, (id) => meshes.ready(id) ? meshes.level(id) : undefined,
      (id) => stand * upright / Math.max(1, islands.get(id)!.center.distanceTo(camera.position)), t, clocks.agents);
    drawPersons();
    // ADR 0063: the detail of this frame was decided with the persons of the last one. When many arrive at once and they do not
    // fit, it is decided again with them, and they stand on the ground of the detail that is drawn.
    if (sceneryTriangles() > detailScenery && meshes.triangles() + sceneryTriangles() > frameLimit) {
      updateDetail(now);
      drawPersons();
    }
    if ((labelsDirty || building) && !(trip && tripStats.cover >= 1)) placeLabels();
    // F10a: 12 steps per second, so the fake clock's ±3 ms between runs lands on the same frame (motion sheets).
    phase.value = t;
    worldPhase.value = clocks.world;
    beam.setTime(phase.value);
    renderer.info.reset();
    const beforeSubmit = measuring ? performance.now() : 0;
    renderer.render(scene, camera);
    frame.present();
    presentedPhase = t;
    if (measuring) {
      const submitMs = performance.now() - beforeSubmit;
      const layout = layoutMs;
      const build = layout + beforeSubmit - started - stageMs;
      layoutMs = 0;
      if (measureBuild) {
        buildMs = build;
        measureBuild = false;
      }
      if (currentAdd) recordAddFrame({ stageMs, buildMs: build, submitMs, totalMs: stageMs + build + submitMs,
        bytes: staged.bytes, tasks: staged.tasks, intervalMs: interval }, layout, addShown);
      if (trip) logTripFrame(stageMs, build, submitMs, interval);
    }
    calls = renderer.info.render.calls;
    frames++;
    treeDirty = false;
    // The persons and bridges of this frame came after its detail was decided: if they changed what is left for the islands,
    // and nothing else would draw again, one more frame decides it, so the same session always ends with the same detail.
    if (!animated && sceneryTriangles() !== detailScenery) lodMoving = true;
    ambientLive = animated && restAmbient && meshReady && islands.size > 0;
    // Preserve the refresh-by-refresh camera and the staged upload, even when ambient motion is off.
    if (moving || (dragging && ambientLive) || lodMoving || meshes.pending() > 0 || walksLeft || crews.pending()) {
      cadence = 0;
      schedule();
    } else {
      const pulseWait = pulsesUntil.size
        ? Math.max(4, Math.min(...Array.from(pulsesUntil.values(), ({ end }) => end)) - now + 1)
        : Infinity;
      if (animated && eventsActive > 0) {
        // F10d keeps its 60 fps path and absolute animation times.
        cadence = 0;
        schedule(Math.min(EVENT_WAIT, pulseWait));
      } else if (ambientLive || (animated && shouldAnimate)) {
        const active = shouldAnimate || autoOrbitEligible(now) || started - lastSceneActivityAt < AUTO_IDLE_MS;
        const idle = clocks.agents && crowd.some(({ state }) => state === "walk") ? PHASE_HZ : REST_HZ;
        if (!active && fps >= idle) scheduleIdlePhase(idle);
        else scheduleCadence(fps, pulseWait);
      } else {
        cadence = 0;
        if (pulseWait !== Infinity) schedule(pulseWait);
      }
    }
  }

  /**
   * Sets every island's lift for `t` (float) and `now` (F10d rise and sink); true if any moved. DEV
   * `setMotionOverride({lift})` holds them all at one value.
   */
  function floatIslands(t: number, live: boolean, now: number): boolean {
    let changed = false;
    for (const id of lifts.keys()) if (!islands.has(id)) lifts.delete(id);
    for (const [id, island] of islands) {
      const y = (import.meta.env.DEV ? motionOverride.lift : undefined)
        ?? islandLift(id, t, live, events.lift(id, now) + markLift(marks.get(id), now));
      if (lifts.get(id) === y) continue;
      lifts.set(id, y);
      meshes.setLift(id, y, island.center);
      changed = true;
    }
    return changed;
  }

  /** Bridges bend with their two islands: each point rises by `routeLift` over its rest height. */
  function liftRoutes(): void {
    for (const route of routes.values()) {
      let rest = routeRest.get(route);
      if (!rest) {
        rest = route.points.map((point) => point.y);
        routeRest.set(route, rest);
      }
      const from = liftOf(route.from), to = liftOf(route.to), n = route.points.length;
      route.points.forEach((point, i) => { point.y = rest[i] + routeLift(i, n, from, to); });
    }
  }

  function rebuildRoutes(): void {
    const expected = new Set<string>();
    for (const island of islands.values()) {
      // N1: a bridge starts at the island's anchor: Main for a hub, the team hub for a direct child, the parent below
      const parent = islands.get(island.anchor ?? "");
      if (!parent) continue;
      const key = routeKey(parent.model.agentId, island.model.agentId);
      expected.add(key);
      if (!routes.has(key)) routes.set(key, makeRoute(parent, island));
    }
    for (const [key, route] of routes) {
      if (!islands.has(route.from) || !islands.has(route.to) || (!expected.has(key) && !route.fixtureOnly)) routes.delete(key);
    }
  }

  /** What the scene shows of the persons of an island. */
  const peopleKey = (agent: IslandModel): string => JSON.stringify(agent.people.map(({ id, mark, statusText, name, title, model: used, asks: held }) => [id, mark, statusText, name, title, used, held]));

  /** N7: `adopted` is a layout worked out ahead (the cache or the trip's job): the same islands, order and bridges as placing them here. */
  function applyWorld(next: WorldModel | null, adopted: PreparedWorld | null = null): void {
    const started = performance.now();
    const laps: Record<string, number> = {};
    let lapAt = started;
    const lap = (name: string) => { // N7: the sections of the swap frame, for adopted layouts only
      if (adopted) laps[name] = (laps[name] ?? 0) + performance.now() - lapAt;
      lapAt = performance.now();
    };
    const same = next?.sessionId === model?.sessionId;
    const previousFocus = model?.activeAgentId;
    if (!same) {
      letGo(); // with reduced motion there is no trip
      islands.clear();
      signs.reset();
      tags.clear();
      crews.clear();
      pickedIsland = hovered = pickedPerson = hoveredPerson = nearIsland = null;
      routes.clear();
      queued.length = 0;
      pulsesUntil.clear();
      events.clear();
      marks.clear();
      focus = null;
      mode = "overview";
      selectedIsland = null;
      cancelFollow();
    }
    model = next;
    let geometryChanged = !same, gone = false;
    let marksChanged = false, peopleChanged = false, asksChanged = false;
    // N1: one hub island per team with a direct child of Main, placed before the agents
    const desired = next ? [next.main, ...hubModels(next.main, next.islands), ...next.islands] : [];
    const desiredIds = new Set(desired.map((agent) => agent.agentId));
    for (const [id, island] of islands) {
      if (desiredIds.has(id)) continue;
      islands.delete(id);
      marks.delete(id);
      if (island) geometryChanged = gone = true;
    }
    signs.keep(desiredIds);
    const animatedNow = ambient && fps > 0 && !reduced.matches && !minimized;
    const remaining = [...desired];
    if (adopted) {
      const current = new Map(desired.map((agent) => [agent.agentId, agent]));
      for (const [id, placed] of adopted.islands) {
        const agent = current.get(id)!;
        marks.set(id, markEvent(undefined, undefined, agent.mark === "done", started, animatedNow));
        islands.set(id, { ...placed, model: agent, born: started });
        (currentAdd ??= { ids: [], layoutMs: 0, frames: [] }).ids.push(id);
        marksChanged = true;
        lap("adopt");
        if (placed.hub === null) showLabel(agent);
        lap("labels");
      }
      for (const [key, route] of adopted.routes) routes.set(key, route);
      remaining.length = 0;
      lap("adopt");
    }
    // Place first-time descendants after their known parents, even when the backend sends them out of order.
    while (remaining.length) {
      const index = remaining.findIndex((agent) => !agent.parentId || islands.has(agent.parentId) || !desiredIds.has(agent.parentId));
      const [agent] = remaining.splice(Math.max(0, index), 1);
      const prior = islands.get(agent.agentId);
      // F10d: done → sinks (already done when first seen: sunk, no animation); done → work again: rises back.
      marks.set(agent.agentId, markEvent(marks.get(agent.agentId), prior ? prior.model.mark === "done" : undefined,
        agent.mark === "done", started, animatedNow));
      const recipe = recipes.get(isHub(agent.agentId) ? HUB_RECIPE : recipeId(agent.roleKey, agent.agentId === "main"))!;
      const island = createIsland(islands, agent, recipe, started);
      islands.set(agent.agentId, island);
      if (!prior) (currentAdd ??= { ids: [], layoutMs: 0, frames: [] }).ids.push(agent.agentId);
      geometryChanged ||= !prior || prior.recipe !== island.recipe || prior.model.parentId !== agent.parentId
        || prior.anchor !== island.anchor;
      marksChanged ||= prior?.model.mark !== agent.mark;
      peopleChanged ||= !prior || peopleKey(prior.model) !== peopleKey(agent);
      asksChanged ||= !!prior && asks(prior.model) !== asks(agent);
      if (island.hub === null) showLabel(agent);
    }
    if (geometryChanged) {
      layoutVersion++;
      rebuildRoutes();
      clearFog();
      meshes.reconcile(islands);
      sweepDesigns();
      lap("reconcile");
      life.setRecipes([...islands].map(([id, { recipe, center }]) => ({ id, recipe, center })));
      lap("life");
      worldDirty = treeDirty = true;
      measureBuild = true;
    }
    if (marksChanged) worldDirty = labelsDirty = signsSettle = true;
    const cameraChanged = geometryChanged || previousFocus !== next?.activeAgentId;
    if (mode === "island" && !islands.has(selectedIsland ?? "")) mode = "overview";
    if (geometryChanged) {
      pauseReturn(); // from here it goes to where the limit is now
      if (!same) homing = null;
      if (gone && same && mode === "manual") homing = "due";
    }
    // ADR 0066: with a card open nothing takes the camera from its island, and with the history only the islands that come or go. The
    // card of an island that left is still on the page here
    const reading = same && holdsOverview({ card: cardOpen() ? pickedIsland : null, islands, history: historyOpen(), changed: geometryChanged });
    if (cameraChanged && !reading && (mode === "overview" || (import.meta.env.DEV && useCapturePose))) {
      aim(!same, same);
      panelsLate ||= !same;
    }
    lap("aim");
    if (adopted) tripStats.swapSections = laps;
    if (geometryChanged) {
      syncCamera();
      if (!trip) countOwed(); // the clouds carry it: `stopTrip`
      labelsDirty = signsSettle = true;
      layoutMs += performance.now() - started;
    }
    if (peopleChanged) labelsDirty = true;
    if (asksChanged) signsSettle = true; // ADR 0044: who asks for something has its sign now, not when the camera moves
    if (cameraChanged || marksChanged) {
      lastSceneActivityAt = started;
      schedule();
    } else if (peopleChanged) schedule(); // one frame; the ones that walk go with the frames at rest
    else if (labelsDirty && !raf && !minimized && !document.hidden) placeLabels();
  }

  // --- N7: the trip between sessions (voxel-travel.ts) and the layouts prepared ahead (voxel-preload.ts) ---

  /** The layout of `world` when it is ready: the cache, or the trip's own job stepped `budgetMs`; null while it is not. */
  const canTravel = () => !reduced.matches && !document.hidden && !minimized && model !== null;

  function layoutFor(world: WorldModel, budgetMs: number): PreparedWorld | null {
    const sig = worldSignature(world);
    const hit = preloader.get(world);
    if (hit) return hit;
    if (tripLayout?.sig !== sig) tripLayout = layoutJob(world, recipeOf, performance.now());
    return tripLayout.step(budgetMs) ? tripLayout.result() : null;
  }

  function startTrip(next: WorldModel, dir: TravelDir, from?: TripState): void {
    const now = performance.now();
    if (!trip) {
      tripBase = { target: orbit.target.clone(), offset: camera.position.clone().sub(orbit.target) };
      orbit.enabled = false;
      pauseReturn();
      tripLands = flight?.to ?? null;
      flight = autoOrbit = null;
      orbitMoving = false;
      letGo();
      cancelFollow();
    }
    trip = { dir, outStart: now, outFrom: from?.cover ?? 0, outSlide: from?.slide, outRise: from?.rise, swapAt: null, inStart: null };
    tripWorld = next;
    tripSwapped = false;
    tripLayout = tripFocus = null;
    tripStats.dir = dir;
    tripStats.phase = "out";
    meshes.want(designsOf(next));
    preloader.stats[preloader.get(next) ? "hits" : "misses"]++;
    lastSceneActivityAt = now;
    schedule();
  }

  /** Ends the trip. `swap`: finish it first (a hidden window, reduced motion), so the destination is what is shown. */
  function stopTrip(swap: boolean): void {
    if (!trip) return;
    if (swap && !tripSwapped && tripWorld) swapWorld(turnedBack() ? null : layoutFor(tripWorld, Infinity)!, performance.now());
    trip = tripWorld = tripLayout = null;
    tripSwapped = tripSkipDraw = false;
    tripStats.phase = "idle";
    tripStats.cover = 0;
    veil.set(0, 0, 0, 1, camera.aspect);
    overlay.style.opacity = "";
    orbit.enabled = true;
    applyPose(tripBase);
    countOwed();
    worldDirty = treeDirty = labelsDirty = true;
    schedule();
  }

  /** One record per frame of the trip, as the adds (the last 240). */
  function logTripFrame(stageMs: number, buildMs: number, submitMs: number, intervalMs: number): void {
    tripStats.frames++;
    tripStats.log.push({ phase: tripStats.phase, cover: tripStats.cover, stageMs, buildMs, submitMs,
      totalMs: stageMs + buildMs + submitMs, prepMs: tripPrepMs, intervalMs });
    if (tripStats.log.length > 240) tripStats.log.shift();
  }

  /** An island with one person that walks all over it, and that walk is not worked out yet (4–16 ms each, in two steps). */
  function walkPending({ hub, model: agent, recipe }: Island): boolean {
    const people = peopleOf(agent);
    return hub === null && people.length === 1 && people[0].mark === "work" && !crews.prepared(agent.agentId, recipe);
  }
  const pendingWalks = (): Island[] => [...islands.values()].filter(walkPending);

  /** The person went back before the swap: the trip ends on the world that is still under the clouds. */
  const turnedBack = (): boolean => tripWorld !== null && tripWorld.sessionId === model?.sessionId;

  /**
   * The frame of the swap (H0): adopts the layout; the next one builds the instances, and compiles, walks and signs follow under
   * the clouds. Without a layout (`turnedBack`) the world takes what changed as any delta, and what stays does not move.
   */
  function swapWorld(layout: PreparedWorld | null, now: number): void {
    const next = tripWorld!, began = performance.now();
    tripSwapped = tripJustSwapped = tripSkipDraw = true;
    trip!.swapAt = now;
    tripStats.swaps++;
    tripStats.swapCover = 1;
    if (layout) preloader.take(next.sessionId);
    else if (tripLands) tripBase = tripLands;
    tripLands = null;
    tripLayout = null;
    applyWorld(next, layout);
    if (tripFocus) api.focus(tripFocus.id);
    tripFocus = null;
    if (import.meta.env.DEV) (window as unknown as { __aoScene?: { onSwap?: () => void } }).__aoScene?.onSwap?.();
    tripSwapMs = performance.now() - began;
  }

  function tripFrame(now: number): boolean {
    const t = trip!, holdStart = tripHoldStart(t), prep = performance.now();
    tripSwapMs = 0;
    if (!tripSwapped && turnedBack()) {
      if (now >= holdStart) swapWorld(null, now);
    } else if (!tripSwapped) {
      // Cold: the layout is worked out in slices of 4 ms during out and hold; late in the hold it is finished at once.
      const layout = layoutFor(tripWorld!, now - holdStart > TRAVEL_HOLD_MAX_MS - 300 ? Infinity : TRAVEL_PREP_SLICE_MS);
      if (layout && now >= holdStart) swapWorld(layout, now);
    } else signs.measure(signs.unmeasured().slice(0, TRAVEL_LABELS_PER_FRAME)); // so the first visible frame does not pay for their text
    tripPrepMs = performance.now() - prep - tripSwapMs;
    const ready = tripSwapped && meshes.stageStats().hidden.length === 0 && pendingWalks().length === 0 && signs.unmeasured().length === 0;
    const state = tripPhase(t, now, ready);
    if (state.phase === "in" && tripStats.phase !== "in") tripStats.lastHoldMs = now - holdStart;
    tripStats.phase = state.phase;
    tripStats.cover = state.cover;
    if (state.phase === "done") {
      stopTrip(false);
      return false;
    }
    veil.set(state.cover, state.slide, state.rise, t.dir, camera.aspect, quantize(now / 1000));
    // the signs fade out before the clouds are thick, and come back once they thin out
    const fade = Math.min(1, Math.max(0, (state.cover - 0.3) / 0.65));
    overlay.style.opacity = state.cover > 0 ? String(1 - fade * fade * (3 - 2 * fade)) : "";
    applyPose(tripOffset(tripBase, state.slide, state.rise));
    return true;
  }

  function setWorld(next: WorldModel | null, travel?: TravelDir): void {
    if (!meshReady) {
      latestWorld = next;
      if (!meshError) pending.push(() => setWorld(next));
      return;
    }
    if (trip) {
      if (!next) stopTrip(false); // the world is gone: the trip is cancelled
      else if (!tripSwapped) {
        // Not swapped yet: only the destination changes (a new arrow, or a delta of the destination), one swap in all.
        tripWorld = next;
        meshes.want(designsOf(next));
        return;
      } else if (next.sessionId !== model?.sessionId) {
        // Another session while it was coming down: chain from the cover and the camera it is at.
        const state = tripPhase(trip, performance.now(), true);
        if (travel && canTravel()) startTrip(next, travel, state);
        else stopTrip(false);
        if (trip) return;
      }
    } else if (travel && next && model && next.sessionId !== model.sessionId && canTravel()) {
      startTrip(next, travel);
      return;
    }
    applyWorld(next);
  }

  function preload(models: WorldModel[]): void {
    if (!qaPreload) return;
    if (!meshReady) {
      if (!meshError) pending.push(() => preload(models));
      return;
    }
    preloader.request(models.filter((m) => m.sessionId !== model?.sessionId));
  }

  /** The legs as one line, in the direction of the flight; a short straight run joins them over a hub. */
  function flightOf(legs: readonly Leg[]): Vector3[] {
    const flight: Vector3[] = [];
    for (const { route, reverse } of legs) {
      const part = reverse ? [...route.points].reverse() : route.points;
      const last = flight.at(-1);
      if (last) {
        const gap = last.distanceTo(part[0]);
        for (let k = 1; k < Math.floor(gap / 1.5); k++) flight.push(last.clone().lerp(part[0], k / Math.floor(gap / 1.5)));
      }
      flight.push(...part);
    }
    return flight;
  }

  /** A little over the head of a person sitting at its place: where a packet is handed over. Null without a body. */
  function handOf(island: Island, personId: string | undefined): Vector3 | null {
    const id = island.model.agentId, seat = personId === undefined ? null : crews.seat(id, personId);
    return seat && new Vector3(island.center.x + seat.x, island.center.y + seat.y + 3.4, island.center.z + seat.z);
  }

  /** From a point to another over one island, clear of what is on the way. The heights are with the island at rest. */
  function overIsland(island: Island, from: Vector3, to: Vector3, arc: number): Floating[] {
    const { recipe, center } = island, count = Math.max(4, Math.round(Math.hypot(to.x - from.x, to.z - from.z) / 1.5));
    const over = Array.from({ length: count + 1 }, (_, k) => topAt(recipe, from.x + (to.x - from.x) * k / count - center.x, from.z + (to.z - from.z) * k / count - center.z));
    return over.map((_, k) => {
      const at = from.clone().lerp(to, k / count);
      at.y += arc * Math.sin(Math.PI * k / count);
      // the ends stay; between them it rises over the highest thing within two points
      const top = Math.max(...over.slice(Math.max(0, k - 2), k + 3)) + center.y + 2;
      const ease = Math.min(1, 2 * k / count, 2 * (1 - k / count));
      if (top > at.y) at.y += (top - at.y) * Math.min(1, 1.6 * ease);
      return { id: island.model.agentId, point: at, rest: at.y };
    });
  }

  /**
   * ADR 0042 and 0043: whoever wrote to whom, up to the very person. A message is a packet with its bird, in any direction; a
   * deduced relay is a dotted line without one. Both go along the bridges there are (or over their island, between two of
   * its persons), and neither draws a new one: without a way, only the pulse of the message shows.
   */
  function write(event: RelayEvent, from: Island, to: Island): void {
    const message = event.kind === "message", now = performance.now();
    const start = handOf(from, event.fromPersonId), end = handOf(to, event.toPersonId);
    if (from === to && event.fromPersonId === event.toPersonId) return;
    const steps = from === to ? [] : pathLegs(islands, event.fromAgentId, event.toAgentId);
    const legs = steps.flatMap(([a, b]): Leg[] => {
      const route = routes.get(routeKey(a, b));
      return route?.points.length ? [{ route, reverse: a !== route.from }] : [];
    });
    const way = from === to ? start !== null && end !== null : legs.length === steps.length;
    const animated = ambient && fps > 0 && !reduced.matches && !minimized;
    // all the way up, to the one it depends on, a message is violet as a report is
    const outbound = !legs.length || legs.some((leg) => !leg.reverse);
    lastSceneActivityAt = now;
    if (message) packets++;
    if (animated && way) {
      const flight = flightOf(legs);
      const atRest = (id: string, point: Vector3) => point.clone().setY(point.y - liftOf(id));
      const tail = !end ? [] : from === to ? overIsland(to, start!, end, 5) : overIsland(to, atRest(event.toAgentId, flight.at(-1)!), end, 0);
      const building = legs.find((leg) => leg.route.building !== null)?.route.building ?? null;
      const at = Math.max(now, building === null ? now : building + LAUNCH);
      if (message) {
        queued.push({ from: event.fromAgentId, to: event.toAgentId, legs, tail, outbound, start: at, arrived: false, created: now, fresh: false });
        events.messenger({ from: event.fromAgentId, to: event.toAgentId, points: [...flight, ...tail.map(({ point }) => point)], reverse: false, start: at, outbound, tail });
      } else {
        const head = from === to || !start ? [] : overIsland(from, start, atRest(event.fromAgentId, flight[0]), 0);
        events.dotted({ from: event.fromAgentId, to: event.toAgentId, points: [...head.map(({ point }) => point), ...flight, ...tail.map(({ point }) => point)], start: at, ends: [...head, ...tail] });
      }
    } else if (message) {
      pulses++;
      pulsesUntil.set(event.toAgentId, { end: now + PULSE, outbound });
    } else return;
    worldDirty = true;
    schedule();
  }

  function relay(event: RelayEvent): void {
    if (!meshReady) {
      if (!meshError) pending.push(() => relay(event));
      return;
    }
    if (trip && !tripSwapped) return; // N7: the destination's events do not animate the world that is leaving
    const started = measureBuild ? performance.now() : 0;
    const from = islands.get(event.fromAgentId);
    const to = islands.get(event.toAgentId);
    if (!from || !to || from.hub !== null || to.hub !== null) return;
    if (event.kind === "message" || event.kind === "relay") {
      write(event, from, to);
      return;
    }
    if (from === to) return;
    const spawn = event.kind === "spawn";
    const real = spawn ? to.model.parentId === from.model.agentId : from.model.parentId === to.model.agentId;
    if (!real && !(import.meta.env.DEV && event.fixtureOnly && to.model.parentId && to.model.parentId === from.model.parentId)) return;
    // N1: a real relay between Main and an agent flies over the team hub: one bridge per leg (pathLegs)
    const legs: Leg[] = (real ? pathLegs(islands, event.fromAgentId, event.toAgentId) : [[event.fromAgentId, event.toAgentId] as [string, string]])
      .map(([a, b]) => {
        const key = routeKey(a, b);
        const route = routes.get(key) ?? makeRoute(islands.get(a)!, islands.get(b)!, !real);
        routes.set(key, route);
        return { route, reverse: a !== route.from };
      });
    const now = performance.now();
    lastSceneActivityAt = now;
    const animated = ambient && fps > 0 && !reduced.matches && !minimized;
    const expanding = spawn && real && to.building === null && now - to.born < 1550 && legs.every((leg) => leg.route.points.length > 0);
    packets++;
    if (expanding) {
      expansions++;
      // The islands of the path born with this relay rise with it: the team hub (first agent of a team) and the agent.
      const ends = legs.map((leg) => leg.reverse ? leg.route.from : leg.route.to);
      const fresh = legs.map((_, i) => {
        const island = islands.get(ends[i]);
        return !!island && i === legs.length - 1 ? true : !!island && island.building === null && now - island.born < 1550;
      });
      // Once consumed, a repeated event cannot restart the same island during the birth window.
      for (const [i, id] of ends.entries()) if (fresh[i]) islands.get(id)!.born = -Infinity;
      if (animated) {
        // the new legs are built one after the other over BUILD in all, split by their points, so the tip moves evenly
        const newLegs = legs.filter((_, i) => fresh[i]);
        const total = newLegs.reduce((n, leg) => n + leg.route.points.length, 0);
        let at = now;
        for (const leg of newLegs) {
          const span = newLegs.length === 1 ? BUILD : BUILD * leg.route.points.length / total;
          leg.route.building = at;
          leg.route.buildSpan = newLegs.length === 1 ? undefined : span;
          at += span;
        }
        for (const [i, id] of ends.entries()) {
          if (!fresh[i]) continue;
          islands.get(id)!.building = now;
          events.rise(id, now);
        }
      }
    }
    if (animated) {
      const building = legs.find((leg) => leg.route.building !== null)?.route.building ?? null;
      const start = Math.max(now, building === null ? now : building + LAUNCH);
      queued.push({
        from: event.fromAgentId, to: event.toAgentId, legs, tail: [],
        outbound: spawn,
        start, arrived: false, created: now, fresh: expanding,
      });
      events.messenger({ from: event.fromAgentId, to: event.toAgentId, points: flightOf(legs), reverse: false, start, outbound: spawn });
    } else {
      pulses++;
      pulsesUntil.set(event.toAgentId, { end: now + PULSE, outbound: spawn });
    }
    worldDirty = true;
    schedule();
    if (measureBuild) layoutMs += performance.now() - started;
  }

  function resize(): void {
    const metrics = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(metrics.width || window.innerWidth));
    const h = Math.max(1, Math.round(metrics.height || window.innerHeight));
    const ratio = Math.min(window.devicePixelRatio || 1, 1.25), sized = w !== width || h !== height;
    if (!sized && ratio === renderer.getPixelRatio()) return;
    width = w;
    height = h;
    signs.forgetSizes();
    tags.forgetSizes();
    notices.forgetSizes();
    signsSettle = true;
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    frame.resize();
    if (!sized) { // only sharper or less sharp: the camera stays
      schedule();
      return;
    }
    camera.aspect = width / height;
    if (import.meta.env.DEV && pose === "overview" && captureParams?.get("qa-shift") === "1") {
      camera.setViewOffset(width, height, 1, 0, width, height);
    }
    camera.updateProjectionMatrix();
    aim(true, true);
    if (homing === "back") goBack(); // the limit is another one
    else countOwed();
    window.clearTimeout(cardTimer);
    if (cardOpen() && mayUncover("resize", mode)) cardTimer = window.setTimeout(() => {
      cardDue ??= "resize";
      schedule();
    }, RESIZE_SETTLE_MS);
    schedule();
  }

  function fitStatus(): string {
    const first = islands.get(model?.main.agentId ?? "");
    const active = islands.get(model?.activeAgentId ?? "") ?? first;
    const inside = (point: Vector3) => {
      project.copy(point).project(camera);
      return Math.abs(project.x) < 0.99 && Math.abs(project.y) < 0.99 && Math.abs(project.z) <= 1;
    };
    const islandFit = (island: Island | undefined) => !island || islandBounds(island).every(inside);
    const links: Route[] = [];
    const seen = new Set<string>();
    let node = active;
    while (node?.anchor && !seen.has(node.model.agentId)) {
      seen.add(node.model.agentId);
      const link = routes.get(routeKey(node.model.agentId, node.anchor));
      if (link) links.push(link);
      node = islands.get(node.anchor);
    }
    const status = (ok: boolean) => ok ? "ok" : "clip";
    return `main=${status(islandFit(first))} active=${status(islandFit(active))} route=${status(links.every((route) => route.points.every(inside)))}`;
  }

  function completeMotion(): void {
    for (const island of islands.values()) island.building = null;
    for (const route of routes.values()) route.building = null;
    for (const item of queued) {
      if (!item.arrived) pulses++;
    }
    queued.length = 0;
    pulsesUntil.clear();
    // F10d: every event jumps to its end: no dust, birds or sparkles; sinks and revives at their final depth.
    events.clear();
    eventsActive = 0;
    for (const state of marks.values()) {
      if (state.doneAt !== null) state.doneAt = -Infinity;
      if (state.reviveAt !== null) state.reviveAt = -Infinity;
    }
    worldDirty = treeDirty = true;
  }

  const api: WorldApi = {
    setWorld,
    preload,
    relay,
    focus(id) {
      if (!meshReady) {
        latestFocus = id;
        if (!meshError) pending.push(() => api.focus(id));
        return;
      }
      if (trip && !tripSwapped) {
        tripFocus = { id }; // N7: it belongs to the destination; applied right after the swap
        return;
      }
      if (focus === id) return;
      focus = id;
      signsSettle = true;
      lastSceneActivityAt = performance.now();
      labelsDirty = true;
      followSpeaker();
      schedule();
    },
    setAmbient(next, on) {
      const rate = Math.min(60, Math.max(0, next));
      if (rate === fps && ambient === on) return;
      fps = rate;
      ambient = on;
      if (!fps || !ambient) completeMotion();
      if (!fps || !ambient) ambientLive = false;
      schedule();
    },
    setMinimized(value) {
      if (minimized === value) return;
      minimized = value;
      if (value) {
        letGo();
        cancelFrame();
      } else schedule();
    },
    requestRender() {
      labelsDirty = signsSettle = true; // N2: the signs dodge the island card, so one frame must place them again
      schedule();
    },
    onPick(cb) { pickListeners.push(cb); },
    resize,
    debug() { return { calls, voxels, islands: [...islands.values()].filter((island) => island.hub === null).length, packets, pulses, expansions, frames, fit: fitStatus(), buildMs }; },
  };

  controls.set(api, {
    diagnostics: () => ({
      recipes: [...islands.values()].map(({ model: agent, recipe, center }) => ({
        agentId: agent.agentId, recipeId: recipe.id, height: recipe.top - recipe.bottom,
        x: center.x, z: center.z, radius: recipe.radius,
      })),
      overlap: signOverlap(),
      hiddenLabels: signs.stats().noRoom.size,
      accentPct: voxels ? visibleWork / voxels * 100 : 0,
      atmosphere,
      terraceGapPx: terraceGap(),
      routes: diagnosticRoutes,
      relay: activeRelay,
      pulse: activePulse,
      pulseTone: activePulseTone,
      tris: renderer.info.render.triangles,
      workerMs,
      lod: meshes.stats().lod,
      adds: lastAdd,
      relays: relayTimes,
      staging: meshes.stageStats(),
    }),
  });
  // ADR 0061: the card lost everything (the driver restarted, the notebook changed card) and there is a new context. The renderer
  // puts back what it has in memory; the islands are not there, so they are meshed again and come back whole, one by one.
  canvas.addEventListener("webglcontextrestored", () => {
    if (meshReady) meshes.restore((group) => { renderer.compile(group, camera, scene); });
    worldDirty = treeDirty = labelsDirty = signsSettle = true;
    renderer.shadowMap.needsUpdate = true;
    schedule();
  });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) {
      preloader.clear();
      veil.dispose();
      cancelFollow();
      cancelFrame();
      orbit.dispose();
      sky.dispose();
      worker?.terminate();
      source.dispose();
      window.clearTimeout(sweepTimer);
      meshes.dispose();
      life.dispose();
      agents.dispose();
      events.dispose();
      window.clearTimeout(settleTimer);
      window.clearTimeout(cardTimer);
      hideHint();
    }
  });
  if (debug) initVoxelDebug(debug, api, () => voxelDiagnostics(api));
  window.addEventListener("keydown", (event) => {
    if (event.key !== "F4") return;
    event.preventDefault();
    labelsVisible = !labelsVisible;
    labelsDirty = true;
    schedule();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopTrip(true);
      letGo();
      cancelFrame();
    }
    else schedule();
  });
  onMotion((prefs) => {
    if (prefs.autoOrbit && !motion.autoOrbit) orbitArmed = performance.now();
    motion = prefs;
    if (!motion.autoOrbit) autoOrbit = null;
    schedule();
  });
  reduced.addEventListener("change", () => {
    if (reduced.matches) stopTrip(true);
    stopTravel();
    autoOrbit = null;
    if (reduced.matches) {
      completeMotion();
      applyPose(flight?.to ?? { target: orbit.target.clone(), offset: camera.position.clone().sub(orbit.target) });
      if (homing === "back") homing = null;
      flight = null;
      countOwed();
    }
    orbit.enableDamping = !reduced.matches;
    schedule();
  });
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  /** Another scale of Windows, or a monitor with another one: with the same size in CSS pixels, nothing else tells it. */
  const watchScale = (): void => window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", () => {
    resize();
    watchScale();
  }, { once: true });
  watchScale();
  // N1: labels are born hidden (display:none), which does not request the web font, so ask for Monocraft
  // explicitly; widths measured with the fallback font are reset once it has loaded
  void Promise.all([document.fonts.ready, document.fonts.load('1em "Monocraft"').catch(() => [])]).then(() => {
    signs.forgetSizes();
    tags.forgetSizes();
    notices.forgetSizes();
    labelsDirty = signsSettle = true;
    schedule();
  });
  resize();
  function failedMesh(error: string): void {
    meshError = error;
    pending.length = 0;
    window.clearTimeout(bootTimer);
    worker?.terminate();
    worker = undefined;
    bootStatus.state = "failed";
    bootStatus.error = error;
    showBootNotice("failed", import.meta.env.DEV && preview ? error : undefined);
    console.error("No se pudieron preparar las mallas de las islas", error);
  }

  /** The boot notice, in the `.voxel-empty` style: `fallback` is a status, `failed` an alert with «Reintentar». */
  function showBootNotice(kind: "fallback" | "failed", detail?: string): void {
    bootNotice?.remove();
    const notice = document.createElement("div");
    notice.className = "voxel-empty";
    notice.dataset.boot = kind;
    notice.setAttribute("role", kind === "failed" ? "alert" : "status");
    const text = document.createElement("p");
    text.textContent = kind === "failed" ? "No se pudo preparar el mundo."
      : "El mundo tarda más de lo normal; lo preparo de otra forma…";
    notice.append(text);
    if (detail) {
      const extra = document.createElement("p");
      extra.textContent = detail;
      notice.append(extra);
    }
    if (kind === "failed") {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn";
      retry.textContent = "Reintentar";
      retry.addEventListener("click", () => {
        if (bootStatus.state !== "failed") return;
        // The relays of the failed boot are gone; the last world and focus come back.
        if (latestWorld !== undefined) {
          const world = latestWorld;
          pending.push(() => setWorld(world));
        }
        if (latestFocus !== undefined) {
          const id = latestFocus;
          pending.push(() => api.focus(id));
        }
        boot();
      });
      notice.append(retry);
    }
    overlay.append(notice);
    bootNotice = notice;
  }

  function hideBootNotice(): void {
    bootNotice?.remove();
    bootNotice = null;
  }

  /** Hands a batch (from the worker or the main thread) to the scene, the same way for both. */
  function finishBoot(data: Exclude<MeshBatch, { error: string }>, source: "worker" | "main", bootStart: number): void {
    const started = performance.now();
    for (const recipe of data.recipes) {
      recipes.set(recipe.id, recipe);
      meshArrays(recipe).forEach(holdBuffer); // until `dropMeshes`
    }
    handoffMs = performance.now() - started;
    workerMs = data.durationMs;
    workerElapsedMs = data.elapsedMs;
    if (import.meta.env.DEV) {
      previewMetrics = data.previewMetrics;
      kitMetrics = data.kitMetrics;
    }
    try {
      const beforeWarmup = performance.now();
      for (const recipe of recipes.values()) meshes.describe(recipe);
      prepareGraphics(recipes.get("observatorio")!);
      // fixes-d: Main's walk (~100 ms) is worked out here, not on its first add (F11 measured a 71.7 ms hitch).
      crews.prepare("main", recipes.get("observatorio")!);
      // fixes-e: the other recipes' walkable cells (~25 ms each) here too, not on the first frame of an add.
      for (const recipe of recipes.values()) if (recipe.id !== HUB_RECIPE) crews.warm(recipe);
      // N1 ciclo 2: the terrace order of every recipe (bridges) here too, not on the add that brings a hub and its first agent.
      for (const recipe of recipes.values()) { warmTerraceOrder(recipe); life.warm(recipe); outlines.set(recipe.id, outlineOf(recipe.blocks)); }
      uploadTextures();
      warmupMs = performance.now() - beforeWarmup;
    } catch (error) {
      failedMesh(String(error));
      return;
    }
    graphicsReadyMs = performance.now() - bootStart;
    // `error` keeps why the worker was dropped when the main thread built the world.
    bootStatus.state = "ready";
    bootStatus.source = source;
    hideBootNotice();
    meshReady = true;
    for (const run of pending.splice(0)) run();
    schedule();
    // ADR 0041: the places of the persons, a few ms per idle moment; an island that opens before goes on from there (draw).
    const steps = [...recipes.values()].filter(({ id }) => id !== HUB_RECIPE && id !== "observatorio").flatMap(crews.placeSteps);
    // ADR 0061: after that nobody reads the vertices of a recipe: what is left of them is worked out here, and they go.
    steps.push(...[...recipes.values()].map((recipe) => () => {
      warmCoarse(recipe);
      dropMeshes(recipe);
      return true;
    }));
    const next = (budgetMs: number) => {
      if (steps[0]?.(MathUtils.clamp(budgetMs, TRAVEL_PREP_SLICE_MS, 12))) steps.shift();
      if (steps.length) whenIdle(next);
    };
    whenIdle(next);
  }

  /** The worker failed, answered garbage or timed out: show the notice, let it paint, then mesh here. */
  async function fallBackToMain(reason: string, attempt: number, bootStart: number): Promise<void> {
    window.clearTimeout(bootTimer);
    worker?.terminate();
    worker = undefined;
    console.warn("El worker de mallas falló; armo el mundo en el hilo principal", reason);
    // The DEV previews mesh one special recipe the fallback does not know.
    if (import.meta.env.DEV && preview) {
      failedMesh(reason);
      return;
    }
    bootStatus.state = "fallback";
    bootStatus.error = reason;
    showBootNotice("fallback");
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    if (attempt !== bootStatus.attempts) return;
    try {
      if (import.meta.env.DEV && qaWorker === "fail-once" && attempt === 1) {
        throw new Error("Falla de prueba del fallback (qa-worker)");
      }
      const { loadRoleGrid } = await import("./baked-island");
      if (attempt !== bootStatus.attempts) return;
      const batch = buildRoleBatch(voxelKinds, loadRoleGrid);
      if ("error" in batch) throw new Error(batch.error);
      finishBoot(batch, "main", bootStart);
      if (meshReady) source.skipWorker(); // if this failed too, «Reintentar» gives the worker another chance
    } catch (error) {
      failedMesh(error instanceof Error ? error.message : String(error));
    }
  }

  /** Starts (or restarts, from «Reintentar») the mesh boot: worker first, with a timeout, then the main thread. */
  function boot(): void {
    const attempt = ++bootStatus.attempts;
    bootStatus.state = "loading";
    bootStatus.source = null;
    bootStatus.error = "";
    meshError = "";
    hideBootNotice();
    window.clearTimeout(bootTimer);
    worker?.terminate();
    const bootStart = performance.now();
    const fail = (reason: string) => {
      if (attempt !== bootStatus.attempts || bootStatus.state !== "loading") return;
      void fallBackToMain(reason, attempt, bootStart);
    };
    try {
      const current = createMeshWorker();
      worker = current;
      current.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (attempt !== bootStatus.attempts || bootStatus.state !== "loading") return;
        if (!isMeshBatch(data)) {
          fail("Respuesta del worker ilegible");
          return;
        }
        if ("error" in data) {
          fail(data.error);
          return;
        }
        window.clearTimeout(bootTimer);
        current.terminate();
        worker = undefined;
        finishBoot(data, "worker", bootStart);
      };
      current.onerror = (event) => {
        event.preventDefault();
        fail(event.message || "Error del worker de mallas");
      };
      current.onmessageerror = () => fail("Respuesta del worker ilegible");
      const request: MeshRequest = { kinds: voxelKinds, previewSeed, previewKit, previewRole };
      if (import.meta.env.DEV && (qaWorker === "error" || (qaWorker === "fail-once" && attempt === 1))) {
        request.qaFail = "error";
      }
      if (import.meta.env.DEV && qaWorker === "garbage") request.qaFail = "garbage";
      // DEV `hang`: the request is never sent, so only the timeout can end the wait.
      if (!(import.meta.env.DEV && qaWorker === "hang")) current.postMessage(request);
      bootTimer = window.setTimeout(() => fail(`El worker no respondió en ${BOOT_TIMEOUT_MS / 1000} s`), BOOT_TIMEOUT_MS);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  function withGraphicsSamples(run: () => void): void {
    reserveTrace(1);
    const { core, plate, leaf } = trace!;
    core.setColorAt(0, idleLantern);
    for (const part of [core, plate, leaf]) part.count = 1;
    for (const kind of ["work", "packet"] as const) {
      push({ x: 0, y: 0, z: 0, kind });
      upload(kind);
    }
    beam.update([{ points: [new Vector3(), new Vector3(1, 0, 0)], shown: 2,
      colors: [idleLantern, idleLantern], strength: [0, 0] }]);

    try {
      run();
    } finally {
      for (const part of [core, plate, leaf]) part.count = 0;
      bucket.clear();
      for (const part of batch.values()) part.count = 0;
      beam.update([]);
    }
  }

  /**
   * Runs `run` with the frame cut down to one pixel, so the production program variants and the buffers can be exercised
   * without painting. Another render target would use a different color-space/tone-mapping variant.
   */
  function withPixel(run: () => void): void {
    const oldShadowUpdate = renderer.shadowMap.needsUpdate;
    try {
      frame.clip(true);
      renderer.shadowMap.needsUpdate = true;
      run();
    } finally {
      frame.clip(false);
      renderer.shadowMap.needsUpdate = oldShadowUpdate;
    }
  }

  function prepareGraphics(main: MeshedRecipe): void {
    withPixel(() => withGraphicsSamples(() => meshes.prime(main, () => renderer.render(scene, camera))));
  }

  /** fixes-e: uploads the textures the islands and the cubes read, so no first draw pays for them. */
  function uploadTextures(): void {
    const textures = [...surfaces.textures()];
    for (const material of materials.values()) {
      for (const texture of [material.map, material.normalMap, material.emissiveMap]) if (texture) textures.push(texture);
    }
    for (const texture of new Set(textures)) renderer.initTexture(texture);
  }

  boot();
  try {
    // Start the links while the worker generates recipes, before any draw waits for them.
    const beforeCompile = performance.now();
    withGraphicsSamples(() => meshes.precompile(geometry, () => {
      veil.mesh.visible = true; // N7: the cloud bank's program is linked here too, not on the first trip
      try { renderer.compile(scene, camera); } finally { veil.mesh.visible = false; }
    }));
    // fixes-e: the step scene's one program, so the first staged upload does not compile.
    renderer.compile(meshes.stageScene, camera);
    precompileMs = performance.now() - beforeCompile;
  } catch (error) {
    failedMesh(String(error));
  }
  if (import.meta.env.DEV) {
    /** The corners of the first and the last block of each column of a recipe: every other one is between them. */
    const ends = new WeakMap<MeshedRecipe, Float64Array>();
    const columnEnds = (recipe: MeshedRecipe): Float64Array => {
      const known = ends.get(recipe);
      if (known) return known;
      const columns = new Map<string, [number, number]>();
      const { blocks } = recipe;
      for (let i = 0; i < blocks.length; i += 4) {
        const key = `${blocks[i]},${blocks[i + 2]}`, low = blocks[i + 1] - blocks[i + 3] / 2, high = blocks[i + 1] + blocks[i + 3] / 2;
        const at = columns.get(key);
        columns.set(key, at ? [Math.min(at[0], low), Math.max(at[1], high)] : [low, high]);
      }
      const all = [...columns].flatMap(([key, tops]) => {
        const [x, z] = key.split(",").map(Number);
        return tops.flatMap((y) => [-0.5, 0.5].flatMap((dx) => [-0.5, 0.5].flatMap((dz) => [x + dx, y, z + dz])));
      });
      return ends.set(recipe, Float64Array.from(all)).get(recipe)!;
    };
    /** Bytes of the vertices of the recipes that were not dropped yet. */
    const heldVertices = () => [...recipes.values()].filter(hasMeshes).reduce((sum, { solid, liquid, detail }) =>
      sum + [{ solid, liquid }, ...detail].flatMap((level) => [level.solid, level.liquid]).reduce((n, mesh) =>
        n + Object.values(mesh).reduce((bytes, array: ArrayBufferView) => bytes + array.byteLength, 0), 0), 0);
    if (pose !== null && !useCapturePose) console.warn(`pose desconocida: ${pose}`);
    (window as unknown as { __aoScene?: unknown }).__aoScene = {
      pose: pose ?? "overview",
      setAmbient: api.setAmbient,
      setMinimized: api.setMinimized,
      islandAt: (x: number, y: number) => islandAt(x, y)?.model.agentId ?? null, // N2: the tests find a team hub on screen
      setAtmosphere,
      /** The convex outline on screen of each island, from its blocks and not from the few points of `outlines`: the tests measure the signs against it. */
      silhouettes() {
        const view = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
        return [...islands].filter(([, island]) => shown(island)).map(([id, { recipe, center, hub }]) => {
          const points = projectPoints(columnEnds(recipe), { x: center.x, y: center.y + liftOf(id), z: center.z }, view, width, height);
          return { id, hub: hub !== null, depth: camera.position.distanceTo(center), hull: convexHull(points) };
        });
      },
      focus: api.focus,
      relay: api.relay,
      setMotion,
      /** N7: draws once more with everything marked dirty, so two routes to the same state end on the same frame. */
      redraw() {
        worldDirty = treeDirty = labelsDirty = true;
        schedule();
      },
      // F10b: `lift` holds every island at that elevation, whatever the switches say (texture check).
      setMotionOverride(next: { lift?: number }) {
        motionOverride = { ...next };
        schedule();
      },
      /** Moves the camera and its target `dy` up without leaving the capture pose. */
      nudge(dy: number) {
        applyPose({ target: orbit.target.clone().setY(orbit.target.y + dy),
          offset: camera.position.clone().sub(orbit.target) });
        schedule();
      },
      orbit(deg: number) {
        const offset = camera.position.clone().sub(orbit.target);
        offset.applyAxisAngle(new Vector3(0, 1, 0), MathUtils.degToRad(deg));
        manualInput();
        applyPose({ target: orbit.target.clone(), offset });
        schedule();
      },
      /** Puts the camera anywhere (degrees, blocks): the capture and stress scripts aim with it. */
      look(view: { target: [number, number, number]; azimuth: number; elevation: number; distance: number }) {
        manualInput();
        owed = null;
        const polar = MathUtils.degToRad(90 - view.elevation);
        applyPose({ target: new Vector3(...view.target),
          offset: new Vector3().setFromSphericalCoords(view.distance, polar, MathUtils.degToRad(view.azimuth)) });
        schedule();
      },
      /** Moves the target to (x, z), with the limit of a drag; for tests to reach an edge. */
      panTo(x: number, z: number) {
        manualInput();
        owed = null;
        applyPose({ target: orbit.target.clone(), offset: camera.position.clone().sub(orbit.target) });
        holdView({ x: x - orbit.target.x, z: z - orbit.target.z });
        syncCamera();
        schedule();
      },
      stats: () => ({
        ...api.debug(),
        ambientLive,
        motion: {
          prefs: motion,
          live: {
            world: motion.world && ambient && fps > 0 && !reduced.matches,
            agents: motion.agents && ambient && fps > 0 && !reduced.matches,
            autoOrbit: autoOrbitLive(),
          },
          override: motionOverride,
          orbiting: autoOrbit !== null,
        },
        atmosphere,
        fog: `#${(scene.fog as FogExp2).color.getHexString()}`,
        glow: glow.value,
        waterFog: waterFog.value,
        tris: renderer.info.render.triangles,
        /** ADR 0057: what the last frame drew without the shadow map: islands and everything else (rounded up). */
        drawn: { islands: meshes.triangles(), scenery: sceneryTriangles(), limit: frameLimit },
        fogDensity: (scene.fog as FogExp2).density,
        reach: Math.max(0, ...[...islands.values()].map(({ center, recipe }) => Math.hypot(center.x, center.z) + recipe.radius)),
        meshReady,
        meshError,
        boot: { ...bootStatus },
        previewMetrics,
        previewRole,
        kit: kitMetrics,
        workerMs,
        workerElapsedMs,
        ...meshes.stats(),
        footprints: [...recipes.values()].map(({ id, footprint }) => ({ id, footprint })),
        shadow: { id: shadowFocus?.model.agentId, radius: shadowRadius, size: sunlight.shadow.mapSize.x,
          texel: shadowRadius * 2 / sunlight.shadow.mapSize.x },
        handoffMs,
        precompileMs,
        warmupMs,
        graphicsReadyMs,
        meshBuilds: meshes.builds(),
        mainTriangles: (() => {
          const main = islands.get(model?.main.agentId ?? "")?.recipe;
          return main ? meshes.cost(main.id) : 0;
        })(),
        adds: measuredAdds,
        relayTimes,
        staging: meshes.stageStats(),
        /** ADR 0061: the vertices the page still holds, and who meshed what again. */
        meshing: { ...source.stats(), heldBytes: heldVertices() + meshes.stageStats().heldBytes },
        clocks: { phase: clocks.phase, world: clocks.world, wind: clocks.wind },
        recipes: [...islands].map(([id, { recipe, center }]) => ({ agentId: id, recipeId: recipe.id, x: center.x, z: center.z })),
        heights: [...islands].map(([id, i]) => ({ id, recipeId: i.recipe.id, height: i.recipe.top - i.recipe.bottom })),
        mainScreen: (() => {
          const main = islands.get(model?.main.agentId ?? "");
          if (!main) return undefined;
          const b = liftedBox(main);
          const xs: number[] = [], ys: number[] = [];
          for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
            const p = new Vector3(x, y, z).project(camera);
            xs.push((p.x + 1) / 2);
            ys.push((1 - p.y) / 2);
          }
          const r = (v: number) => Math.round(v * 1000) / 1000;
          return [r(Math.min(...xs)), r(Math.min(...ys)), r(Math.max(...xs)), r(Math.max(...ys))];
        })(),
        cuts: [...islands].map(([id, island]) => ({
          id, mark: island.model.mark, dormant: meshes.dormant(id), tint: meshes.tint(id),
          dim: markDim(marks.get(id), performance.now()), cut: islandCut(island, performance.now()),
          bottom: island.recipe.bottom, top: island.recipe.top,
        })),
        activeRelay,
        // N1: the overview rule that was applied, the bridges the active relay flies, and where each island lands on screen
        framing,
        legs: activeLegs,
        hiddenLabels: signs.stats().noRoom.size,
        unmeasured: signs.unmeasured(),
        signs: [...signs.stats().placed].map(([id, { level, slot, box, line }]) => ({ id, level, slot, box, line })),
        screens: [...islands.values()].filter((island) => island.hub === null).map((island) => {
          const xs: number[] = [], ys: number[] = [];
          for (const point of islandBounds(raised(island))) {
            const p = point.clone().project(camera);
            xs.push((p.x + 1) / 2);
            ys.push((1 - p.y) / 2);
          }
          const r = (v: number) => Math.round(v * 1000) / 1000;
          const box = [r(Math.min(...xs)), r(Math.min(...ys)), r(Math.max(...xs)), r(Math.max(...ys))];
          return { id: island.model.agentId, box, cropped: box[0] < 0 || box[1] < 0 || box[2] > 1 || box[3] > 1 };
        }),
        routes: diagnosticRoutes.map((diagnostic) => {
          const route = routes.get(routeKey(diagnostic.from, diagnostic.to));
          const rest = route && routeRest.get(route);
          return !route ? diagnostic : { ...diagnostic, ends: [route.points[0].y, route.points.at(-1)!.y],
            rest: rest ? [rest[0], rest.at(-1)!] : null, offsets: rest ? route.points.map((p, i) => p.y - rest[i]) : null };
        }),
        lifts: Object.fromEntries(lifts),
        // N7: the trip (phase `idle` at rest) and the layouts prepared ahead.
        travel: { ...tripStats, target: tripWorld?.sessionId ?? null, session: model?.sessionId ?? null, veilVisible: veil.mesh.visible },
        preload: { cached: preloader.size(), pending: preloader.pending(), ...preloader.stats },
        wind: wind.value,
        ...life.stats(),
        agents: agents.stats(camera, height),
        tags: tags.stats(),
        /** The islands out of sight and their notices, as they are on the page. */
        away: { groups: away, notices: notices.stats() },
        /** What the last click chose, as `onPick` told it. */
        picked: [pickedIsland, pickedPerson],
        events: { ...events.stats(), active: eventsActive },
        tints: TINTS,
        marks: Object.fromEntries([...marks].map(([id, state]) => [id, { ...state }])),
        accentPct: voxels ? visibleWork / voxels * 100 : 0,
        overlap: signOverlap(),
        camera: {
          mode, selectedIsland, focus,
          position: camera.position.toArray(), target: orbit.target.toArray(),
          fov: camera.fov,
          elevation: MathUtils.radToDeg(Math.asin((camera.position.y - orbit.target.y) / orbit.getDistance())),
          azimuth: MathUtils.radToDeg(Math.atan2(camera.position.x - orbit.target.x, camera.position.z - orbit.target.z)),
          distance: orbit.getDistance(),
          colliding: [...islands.values()].filter((island) => liftedBox(island).containsPoint(camera.position)).length,
          flying: !!flight,
          coasting: orbitMoving || !!glide,
          keys: held.size,
          /** What the limit would move it now: nothing, unless the world changed under it. */
          astray: (() => {
            const { x, z } = keepInSight(areaNow(), { position: camera.position, target: orbit.target }, camera.aspect);
            return Math.hypot(x, z);
          })(),
          area: areaNow().box,
        },
        settled: meshReady && meshes.pending() === 0 && meshes.complete() && !trip && !flight && !orbitMoving && !glide && !held.size && !lodMoving && queued.length === 0 && pulsesUntil.size === 0
          && eventsActive === 0 && !events.busy()
          && ![...islands.values()].some((island) => island.building !== null)
          && ![...routes.values()].some((route) => route.building !== null),
      }),
    };
  }
  return api;
};
