import {
  ACESFilmicToneMapping, BoxGeometry, Color, DirectionalLight, DynamicDrawUsage, FogExp2,
  HemisphereLight, InstancedMesh, Matrix4, MeshBasicMaterial, OrthographicCamera, Scene, SRGBColorSpace,
  Vector3, WebGLRenderer,
} from "three";
import type { IslandModel, WorldModel } from "../view-models";
import type { CreateWorld, RelayEvent, WorldApi } from "../world-api";
import { createVoxelBeam, type VoxelBeamStrip } from "./voxel-beam";
import { initVoxelDebug } from "./voxel-debug";
import {
  createIsland, makeRoute, projectedTerraceGapRatio, routeKey,
  voxelViewDirection as direction, voxelViewHorizontal as horizontal, voxelViewVertical as vertical,
  type Island, type Route,
} from "./voxel-layout";
import { voxelKinds, voxelMaterial, voxelTraceMaterial, type VoxelKind } from "./voxel-materials";
import type { Block } from "./voxel-recipes";
import { createVoxelSky } from "./voxel-sky";

const BUILD = 860;
const TRAVEL = 630;
const PULSE = 610;
const CAMERA_MIN_DISTANCE = 105;
const CAMERA_MIN_FAR = 300;
const CAMERA_DEPTH_MARGIN = 20;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const statusSymbol = { work: "●", wait: "○", done: "✓" } as const;

interface Relay {
  from: string;
  to: string;
  path: Route;
  start: number;
  outbound: boolean;
  arrived: boolean;
}

interface Diagnostics {
  recipes: { agentId: string; recipeId: string; height: number; x: number; z: number; radius: number }[];
  overlap: number;
  hiddenLabels: number;
  accentPct: number;
  skyBuilds: number;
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
}

const controls = new WeakMap<WorldApi, { diagnostics(): Diagnostics; zoom(value: number): void }>();

export function voxelDiagnostics(world: WorldApi): Diagnostics | undefined {
  return controls.get(world)?.diagnostics();
}

export function setVoxelDetail(world: WorldApi, zoom: number): void {
  controls.get(world)?.zoom(zoom);
}

interface Label {
  root: HTMLElement;
  title: HTMLElement;
  meta: HTMLElement;
  mark: HTMLElement;
  width: number;
  height: number;
}

interface Fit {
  x: number;
  y: number;
  scale: number;
}

function fallBack(): WorldApi {
  return {
    setWorld() {}, relay() {}, focus() {}, setAmbient() {}, setMinimized() {}, requestRender() {}, resize() {},
    debug: () => ({ calls: 0, voxels: 0, islands: 0, packets: 0, pulses: 0, expansions: 0, frames: 0, fit: "WebGL no disponible", buildMs: 0 }),
  };
}

export const createWorld: CreateWorld = (canvas, overlay) => {
  canvas.classList.add("voxel-canvas");
  const debug = overlay.parentElement?.querySelector<HTMLElement>("#debug");
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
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
  renderer.toneMappingExposure = 1.16;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;

  const scene = new Scene();
  const sky = createVoxelSky(renderer);
  let skyDirty = true;
  scene.fog = new FogExp2(0x4a4878, 0.0020);
  scene.add(new HemisphereLight(0xc2d2ff, 0x615585, 1.05));
  const sunDirection = new Vector3(-55, 36, 73);
  const sunlight = new DirectionalLight(0xffbc7a, 4.3);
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

  const camera = new OrthographicCamera(-1, 1, 1, -1, 1, 300);
  const geometry = new BoxGeometry(1, 1, 1);
  const phase = { value: 0 };
  const traceMaterial = voxelTraceMaterial();
  const materials = new Map(voxelKinds.map((kind) => [kind, kind === "packet" ? traceMaterial : voxelMaterial(kind, phase)]));
  const batch = new Map<VoxelKind, InstancedMesh>();
  const bucket = new Map<VoxelKind, { block: Block; x: number; y: number; z: number; color: Color }[]>();
  const working = new Color(1, 1, 1);
  const dormant = new Color(0.43, 0.46, 0.53);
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
  const routes = new Map<string, Route>();
  const labels = new Map<string, Label>();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pulsesUntil = new Map<string, { end: number; outbound: boolean }>();
  const queued: Relay[] = [];

  let model: WorldModel | null = null;
  let focus: string | null = null;
  let width = 1, height = 1, lastDraw = 0, raf = 0, timer = 0;
  let fps = 12, ambient = true, minimized = false, labelsVisible = true;
  let worldDirty = true, treeDirty = true, labelsDirty = true;
  let zoom = 1, packets = 0, pulses = 0, expansions = 0, calls = 0, voxels = 0, frames = 0, buildMs = 0, overlap = 0;
  let layoutMs = 0, hiddenLabels = 0;
  let measureBuild = false;
  let fit = { x: 0, y: 6, scale: 21 };
  let goal: Fit = fit;
  const heroPose = import.meta.env.DEV && new URLSearchParams(location.search).get("pose") === "hero";
  let activeRelay: Diagnostics["relay"] = null;
  let activePulse: string | null = null;
  let activePulseTone: Diagnostics["pulseTone"] = null;
  let diagnosticRoutes: Diagnostics["routes"] = [];
  let visibleWork = 0;

  function showLabel(agent: IslandModel): void {
    let label = labels.get(agent.agentId);
    const main = agent.agentId === model?.main.agentId;
    if (!label) {
      const root = document.createElement("div");
      root.className = "voxel-label";
      root.dataset.agentId = agent.agentId;
      root.dataset.main = String(main);
      const title = document.createElement("span");
      title.className = "voxel-label-title";
      const meta = document.createElement("span");
      meta.className = "voxel-label-meta";
      const mark = document.createElement("span");
      mark.className = "voxel-label-mark";
      mark.setAttribute("aria-hidden", "true");
      root.append(mark, title, meta);
      overlay.append(root);
      label = { root, title, meta, mark, width: 0, height: 0 };
      labels.set(agent.agentId, label);
    }
    const title = main ? model!.title : agent.name;
    const meta = main
      ? [model!.elapsedText, model!.stage, model!.archived ? `+${model!.archived} archivadas` : null].filter(Boolean).join(" · ")
      : `${agent.timeText} · ${agent.tokensText}`;
    if (title !== label.title.textContent || meta !== label.meta.textContent || label.root.dataset.mark !== agent.mark) {
      label.title.textContent = title;
      label.meta.textContent = meta;
      label.mark.textContent = statusSymbol[agent.mark];
      label.root.dataset.mark = agent.mark;
      label.root.setAttribute("aria-label", `${title}, ${agent.statusText}, ${meta}`);
      label.width = 0;
      labelsDirty = true;
    }
  }

  function collectFit(id: string | null): Island[] {
    if (!model) return [];
    const first = islands.get(model.main.agentId);
    if (!first) return [];
    if (islands.size <= 6 && zoom === 1) return [...islands.values()];
    const result = new Set<Island>([first]);
    for (const target of [model.activeAgentId, id]) {
      let island = islands.get(target ?? "");
      while (island && !result.has(island)) {
        result.add(island);
        island = islands.get(island.model.parentId ?? "");
      }
    }
    return [...result];
  }

  function aim(snap = false): void {
    const hero = heroPose ? islands.get(model?.main.agentId ?? "") : undefined;
    const relevant = hero ? [hero] : collectFit(focus);
    const points = relevant.flatMap((island) => islandBounds(island));
    const ids = new Set(relevant.map((island) => island.model.agentId));
    for (const route of routes.values()) {
      if (ids.has(route.from) && ids.has(route.to)) points.push(...route.points);
    }
    if (!points.length) {
      goal = { x: 0, y: 8, scale: 22 };
    } else {
      const xs = points.map((p) => p.dot(horizontal));
      const ys = points.map((p) => p.dot(vertical));
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      const widthScale = (maxX - minX) * 0.56 / (width / height);
      const heightScale = (maxY - minY) * (height < 680 ? 0.62 : 0.58);
      const speaker = hero ? undefined : islands.get(focus ?? "")?.center;
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      goal = {
        x: centerX + (speaker ? (speaker.dot(horizontal) - centerX) * 0.09 : 0),
        y: centerY - Math.max(widthScale, heightScale) * 0.035 + (speaker ? (speaker.dot(vertical) - centerY) * 0.025 : 0),
        scale: Math.max(widthScale, heightScale, 19) / zoom,
      };
    }
    if (snap || reduced.matches || fps === 0 || !ambient) fit = goal;
    labelsDirty = true;
  }

  function depthRange(): [number, number] {
    let nearest = 0, farthest = 0;
    for (const island of islands.values()) {
      for (const point of islandBounds(island)) {
        const depth = point.dot(direction);
        nearest = Math.min(nearest, depth);
        farthest = Math.max(farthest, depth);
      }
    }
    for (const route of routes.values()) {
      for (const point of route.points) {
        const depth = point.dot(direction);
        nearest = Math.min(nearest, depth);
        farthest = Math.max(farthest, depth);
      }
    }
    return [nearest, farthest];
  }

  function islandBounds(island: Island): Vector3[] {
    const y = island.recipe;
    const c = island.center;
    return [-y.halfX, y.halfX].flatMap((x) => [-y.halfZ, y.halfZ].flatMap((z) =>
      [y.bottom, y.top + 2].map((yy) => new Vector3(c.x + x, yy, c.z + z))));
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

  function cameraFrame(now: number): boolean {
    const distance = Math.abs(goal.x - fit.x) + Math.abs(goal.y - fit.y) + Math.abs(goal.scale - fit.scale);
    if (distance > 0.015 && !reduced.matches && ambient && fps > 0) {
      const step = 1 - Math.exp(-Math.min(110, Math.max(16, now - lastDraw)) / 133);
      fit = {
        x: fit.x + (goal.x - fit.x) * step,
        y: fit.y + (goal.y - fit.y) * step,
        scale: fit.scale + (goal.scale - fit.scale) * step,
      };
      labelsDirty = true;
    } else if (goal !== fit) {
      fit = goal;
      labelsDirty = true;
    }
    const target = new Vector3().addScaledVector(horizontal, fit.x).addScaledVector(vertical, fit.y);
    // The world grows with Main and with island spacing, so place the camera in front
    // of everything along the view axis instead of at a fixed distance that clips near islands.
    const [nearest, farthest] = depthRange();
    const back = Math.max(CAMERA_MIN_DISTANCE, farthest + CAMERA_DEPTH_MARGIN);
    camera.position.copy(target).addScaledVector(direction, back);
    camera.near = 1;
    camera.far = Math.max(CAMERA_MIN_FAR, back - nearest + CAMERA_DEPTH_MARGIN);
    camera.lookAt(target);
    camera.left = -fit.scale * (width / height);
    camera.right = -camera.left;
    camera.top = fit.scale;
    camera.bottom = -fit.scale;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return distance > 0.015;
  }

  function placeLabels(): void {
    const boxes: DOMRect[] = [];
    const offset = canvas.getBoundingClientRect();
    const reserved = Array.from(overlay.parentElement?.querySelectorAll(".voxel-corner, .voxel-tools, .voxel-sessions") ?? [])
      .map((box) => box.getBoundingClientRect())
      .filter(({ width, height }) => width > 0 && height > 0)
      .map(({ left, top, width, height }) => new DOMRect(left - offset.left, top - offset.top, width, height));
    overlap = 0;
    hiddenLabels = 0;
    const ordered = [...islands.values()].sort((a, b) => labelPriority(a) - labelPriority(b));
    function labelPriority(island: Island): number {
      const id = island.model.agentId;
      return id === model?.main.agentId ? 0 : id === model?.activeAgentId ? 1 : id === focus ? 2 : island.model.mark === "done" ? 4 : 3;
    }
    for (const island of ordered) {
      const label = labels.get(island.model.agentId)!;
      const { root } = label;
      root.style.visibility = "hidden";
      if (!labelsVisible || (island.building !== null && performance.now() - island.building < BUILD * 0.6)) continue;
      project.set(island.center.x, island.recipe.top + 1.15, island.center.z).project(camera);
      if (Math.abs(project.x) > 0.96 || Math.abs(project.y) > 0.95) continue;
      const x = (project.x + 1) * width / 2;
      const y = (1 - project.y) * height / 2;
      if (!label.width) {
        label.width = root.offsetWidth;
        label.height = root.offsetHeight;
      }
      const above = -label.height - 6;
      const stagger = Math.max(32, Math.round(label.width * 0.42));
      const row = label.height + 8;
      const candidates = [[0, above], [stagger, above], [-stagger, above], [0, 6],
        [stagger, 6], [-stagger, 6], [0, above - row], [0, 6 + row]];
      let placed = false;
      for (const [dx, dy] of candidates) {
        const left = Math.round(Math.min(width - label.width - 6, Math.max(6, x - label.width / 2 + dx)));
        const top = Math.round(Math.min(height - label.height - 6, Math.max(6, y + dy)));
        if (left < 6 || top < 6) continue;
        const box = new DOMRect(left - 3, top - 3, label.width + 6, label.height + 6);
        if ([...boxes, ...reserved].some((b) => intersects(box, b))) continue;
        root.style.left = `${left}px`;
        root.style.top = `${top}px`;
        root.style.visibility = "";
        boxes.push(box);
        placed = true;
        break;
      }
      if (!placed) hiddenLabels++;
    }
    overlap = boxes.reduce((pairs, a, i) => pairs + boxes.slice(i + 1).filter((b) => intersects(a, b)).length, 0);
    labelsDirty = false;
  }

  function intersects(a: DOMRect, b: DOMRect): boolean {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function push(block: Block, x = 0, y = 0, z = 0, color = working): void {
    const group = bucket.get(block.kind) ?? [];
    if (!bucket.has(block.kind)) bucket.set(block.kind, group);
    group.push({ block, x, y, z, color });
  }

  function upload(effect: boolean): void {
    for (const [kind, material] of materials) {
      if ((kind === "packet") !== effect) continue;
      const entries = bucket.get(kind) ?? [];
      let mesh = batch.get(kind);
      if (!entries.length) {
        if (mesh) mesh.count = 0;
        continue;
      }
      if (!mesh || mesh.instanceMatrix.count < entries.length) {
        if (mesh) {
          scene.remove(mesh);
          mesh.dispose();
        }
        mesh = new InstancedMesh(geometry, material, Math.max(16, 2 ** Math.ceil(Math.log2(entries.length))));
        mesh.name = `voxels:${kind}`;
        mesh.instanceMatrix.setUsage(DynamicDrawUsage);
        mesh.castShadow = !["packet", "work", "water", "mistWater", "mistBlend", "mistTail", "cloud"].includes(kind);
        mesh.receiveShadow = kind !== "packet";
        mesh.frustumCulled = false;
        batch.set(kind, mesh);
        scene.add(mesh);
      }
      mesh.count = entries.length;
      entries.forEach(({ block, x, y, z, color }, i) => {
        const size = block.size ?? 1;
        matrix.makeScale(size, size, size).setPosition(x + block.x, y + block.y, z + block.z);
        mesh!.setMatrixAt(i, matrix);
        mesh!.setColorAt(i, block.shade === undefined ? color : surfaceColor.copy(color).multiplyScalar(block.shade));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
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
      gapRatio: from && to && main ? projectedTerraceGapRatio(from, to, main) : null,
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

  function drawLinks(now: number, rebuild: boolean): void {
    const total = [...routes.values()].reduce((n, route) => n + routeLighting(route).beacons.length, 0);
    const needed = total + movingLamps.length;
    if (needed && (!trace || trace.core.instanceMatrix.count < needed)) {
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
      rebuild = true;
    }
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
      const progress = building === null ? 1 : clamp((now - building) / BUILD);
      const count = Math.ceil(points.length * progress);
      const transfers = queued.filter((item) => item.path === route).map((item) => ({
        outbound: item.outbound,
        reverse: item.from !== route.from,
        travel: clamp((now - item.start) / TRAVEL),
      }));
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
      if (progress === 1) route.building = null;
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
    for (const [kind, group] of bucket) if (kind !== "packet") group.length = 0;
    visibleWork = 0;
    const nearestLight = [...islands.values()].find((island) => island.model.agentId === model?.activeAgentId);
    const lightCenter = nearestLight?.center.clone().multiplyScalar(0.46) ?? new Vector3();
    sunlight.target.position.copy(lightCenter);
    sunlight.position.copy(lightCenter).add(sunDirection);
    for (const island of islands.values()) {
      const { blocks, top } = island.recipe;
      const progress = island.building === null ? 1 : clamp((now - island.building) / BUILD);
      const color = island.model.mark === "done" ? dormant : working;
      for (let i = 0; i < Math.ceil(blocks.length * progress); i++) {
        const block = blocks[i];
        const kind = color === dormant && (block.kind === "window" || block.kind === "lantern") ? "darkwindow" : block.kind;
        push(kind === block.kind ? block : { ...block, kind }, island.center.x, 0, island.center.z, color);
      }
      if (progress === 1 && island.building !== null) {
        island.building = null;
        labelsDirty = true;
      }
      if (island.model.mark === "work" && progress > 0.76) {
        push({ x: 0, y: top + 0.14, z: 0, kind: "work", size: 0.54 }, island.center.x, 0, island.center.z);
        visibleWork++;
      }
    }

    upload(false);
    worldDirty = false;
  }

  function updateEffects(now: number): void {
    const existing = bucket.get("packet");
    if (existing) existing.length = 0;
    movingLamps.length = 0;
    activeRelay = null;
    activePulse = null;
    activePulseTone = null;
    for (const item of queued) {
      if (now < item.start) continue;
      const { from, to, path } = item;
      const travel = clamp((now - item.start) / TRAVEL);
      const origin = islands.get(from)?.center;
      const destination = islands.get(to)?.center;
      if (!origin || !destination) continue;
      const tone = item.outbound ? "gold" : "violet";
      if (!item.arrived) activeRelay = { from, to, progress: travel, tone };
      if (travel < 1) {
        const cells = path.points;
        if (cells.length > 1) {
          const k = (from === path.from ? travel : 1 - travel) * (cells.length - 1);
          project.copy(cells[Math.floor(k)]).lerp(cells[Math.ceil(k)], k % 1);
        } else {
          project.copy(origin).lerp(destination, travel);
        }
        const offset = queued.indexOf(item) % 3 * 0.45;
        const y = project.y + 0.12 + offset;
        const color = item.outbound ? outboundLantern : inboundLantern;
        push({ x: project.x, y, z: project.z, kind: "packet", size: 0.97 }, 0, 0, 0, color);
        movingLamps.push({ x: project.x, y, z: project.z });
      } else if (!item.arrived) {
        item.arrived = true;
        pulses++;
        pulsesUntil.set(to, { end: now + PULSE, outbound: item.outbound });
        worldDirty = true;
      }
    }
    for (const [id, { end, outbound }] of pulsesUntil) {
      const island = islands.get(id);
      if (!island || (now >= end && end !== now)) {
        pulsesUntil.delete(id);
        continue;
      }
      activePulse = id;
      activePulseTone = outbound ? "gold" : "violet";
      const r = island.recipe.radius - 2;
      const size = 0.24 + 0.36 * clamp((end - now) / PULSE);
      const color = outbound ? outboundLantern : inboundLantern;
      for (let side = -r; side <= r; side += 2) {
        for (const [x, z] of [[side, r], [side, -r], [r, side], [-r, side]]) {
          if (Math.abs(x) + Math.abs(z) > r * 1.55) continue;
          push({ x, y: 1.15, z, kind: "packet", size }, island.center.x, 0, island.center.z, color);
        }
      }
    }
    for (let i = queued.length - 1; i >= 0; i--) if (queued[i].arrived) queued.splice(i, 1);

    upload(true);
  }

  function schedule(delay = 0): void {
    if (minimized || document.hidden || raf) return;
    if (timer) {
      if (delay) return;
      window.clearTimeout(timer);
      timer = 0;
    }
    if (delay > 0) {
      timer = window.setTimeout(() => { timer = 0; schedule(); }, delay);
    } else {
      raf = window.requestAnimationFrame(draw);
    }
  }

  function draw(now: number): void {
    raf = 0;
    if (minimized || document.hidden) return;
    const animated = ambient && fps > 0 && !reduced.matches;
    const moving = cameraFrame(now);
    const building = [...islands.values()].some((island) => island.building !== null);
    if (treeDirty || building) renderer.shadowMap.needsUpdate = true;
    const shouldAnimate = queued.length > 0 || pulsesUntil.size > 0 || building;
    const reload = worldDirty || building;
    const started = measureBuild ? performance.now() : 0;
    if (reload) assemble(now);
    if (shouldAnimate || batch.get("packet")?.count) updateEffects(now);
    if (reload || shouldAnimate) drawLinks(now, reload);
    if (measureBuild) {
      buildMs = layoutMs + performance.now() - started;
      measureBuild = false;
    }
    voxels = (trace ? trace.core.count + trace.plate.count + trace.leaf.count : 0)
      + [...batch.values()].reduce((total, mesh) => total + mesh.count, 0);
    if (labelsDirty || building) placeLabels();
    phase.value = animated ? now / 1000 : 0;
    beam.setTime(phase.value);
    renderer.info.reset();
    if (skyDirty) {
      scene.background = sky.resize(width, height);
      skyDirty = false;
    }
    renderer.render(scene, camera);
    calls = renderer.info.render.calls;
    frames++;
    treeDirty = false;
    lastDraw = now;
    const cadence = shouldAnimate || moving ? Math.max(12, fps) : fps;
    if (animated && (model || moving || shouldAnimate)) schedule(Math.max(4, 1000 / cadence - 3));
    else if (pulsesUntil.size) schedule(Math.max(4, Math.min(...Array.from(pulsesUntil.values(), ({ end }) => end)) - now + 1));
  }

  function rebuildRoutes(): void {
    const expected = new Set<string>();
    for (const island of islands.values()) {
      const parent = islands.get(island.model.parentId ?? "");
      if (!parent) continue;
      const key = routeKey(parent.model.agentId, island.model.agentId);
      expected.add(key);
      if (!routes.has(key)) routes.set(key, makeRoute(parent, island));
    }
    for (const [key, route] of routes) {
      if (!islands.has(route.from) || !islands.has(route.to) || (!expected.has(key) && !route.fixtureOnly)) routes.delete(key);
    }
  }

  function setWorld(next: WorldModel | null): void {
    const started = performance.now();
    const same = next?.sessionId === model?.sessionId;
    const previousFocus = model?.activeAgentId;
    if (!same) {
      islands.clear();
      routes.clear();
      queued.length = 0;
      pulsesUntil.clear();
      focus = null;
    }
    model = next;
    let geometryChanged = !same;
    let marksChanged = false;
    const desired = next ? [next.main, ...next.islands] : [];
    const desiredIds = new Set(desired.map((agent) => agent.agentId));
    for (const [id, island] of islands) {
      if (desiredIds.has(id)) continue;
      islands.delete(id);
      if (island) geometryChanged = true;
    }
    for (const [id, label] of labels) {
      if (desiredIds.has(id)) continue;
      label.root.remove();
      labels.delete(id);
    }
    const remaining = [...desired];
    // Place first-time descendants after their known parents, even when the backend sends them out of order.
    while (remaining.length) {
      const index = remaining.findIndex((agent) => !agent.parentId || islands.has(agent.parentId) || !desiredIds.has(agent.parentId));
      const [agent] = remaining.splice(Math.max(0, index), 1);
      const prior = islands.get(agent.agentId);
      const island = createIsland(islands, agent, started);
      islands.set(agent.agentId, island);
      geometryChanged ||= !prior || prior.recipe !== island.recipe || prior.model.parentId !== agent.parentId;
      marksChanged ||= prior?.model.mark !== agent.mark;
      showLabel(agent);
    }
    if (geometryChanged) {
      rebuildRoutes();
      worldDirty = treeDirty = true;
      layoutMs = performance.now() - started;
      measureBuild = true;
    }
    if (marksChanged) worldDirty = true;
    const cameraChanged = geometryChanged || previousFocus !== next?.activeAgentId;
    if (cameraChanged) aim(!same);
    if (cameraChanged || marksChanged) schedule();
    else if (labelsDirty && !raf && !minimized && !document.hidden) placeLabels();
  }

  function relay(event: RelayEvent): void {
    const from = islands.get(event.fromAgentId);
    const to = islands.get(event.toAgentId);
    if (!from || !to || from === to) return;
    const spawn = event.kind === "spawn";
    const real = spawn ? to.model.parentId === from.model.agentId : from.model.parentId === to.model.agentId;
    if (!real && !(import.meta.env.DEV && event.fixtureOnly && to.model.parentId && to.model.parentId === from.model.parentId)) return;
    const key = routeKey(event.fromAgentId, event.toAgentId);
    const route = routes.get(key) ?? makeRoute(from, to, !real);
    routes.set(key, route);
    const now = performance.now();
    const animated = ambient && fps > 0 && !reduced.matches && !minimized;
    const expanding = spawn && real && to.building === null && now - to.born < 1550 && route.points.length > 0;
    packets++;
    if (expanding) {
      expansions++;
      // Once consumed, a repeated event cannot restart the same island during the birth window.
      to.born = -Infinity;
      if (animated) route.building = to.building = now;
    }
    if (animated) {
      queued.push({
        from: event.fromAgentId, to: event.toAgentId, path: route,
        outbound: spawn,
        start: Math.max(now, route.building === null ? now : route.building + BUILD), arrived: false,
      });
    } else {
      pulses++;
      pulsesUntil.set(event.toAgentId, { end: now + PULSE, outbound: spawn });
    }
    worldDirty = true;
    schedule();
  }

  function resize(): void {
    const metrics = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(metrics.width || window.innerWidth));
    const h = Math.max(1, Math.round(metrics.height || window.innerHeight));
    if (w === width && h === height) return;
    width = w;
    height = h;
    for (const label of labels.values()) label.width = 0;
    skyDirty = true;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
    renderer.setSize(width, height, false);
    aim(true);
    schedule();
  }

  function fitStatus(): string {
    const first = islands.get(model?.main.agentId ?? "");
    const active = islands.get(model?.activeAgentId ?? "") ?? first;
    const inside = (point: Vector3) => {
      project.copy(point).project(camera);
      return Math.abs(project.x) < 0.99 && Math.abs(project.y) < 0.99;
    };
    const islandFit = (island: Island | undefined) => !island || islandBounds(island).every(inside);
    const links: Route[] = [];
    const seen = new Set<string>();
    let node = active;
    while (node?.model.parentId && !seen.has(node.model.agentId)) {
      seen.add(node.model.agentId);
      const link = routes.get(routeKey(node.model.agentId, node.model.parentId));
      if (link) links.push(link);
      node = islands.get(node.model.parentId);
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
    aim(true);
    worldDirty = treeDirty = true;
  }

  const api: WorldApi = {
    setWorld,
    relay,
    focus(id) {
      if (focus === id) return;
      focus = id;
      aim();
      schedule();
    },
    setAmbient(next, on) {
      const rate = Math.min(60, Math.max(0, next));
      if (rate === fps && ambient === on) return;
      fps = rate;
      ambient = on;
      if (!fps || !ambient) completeMotion();
      schedule();
    },
    setMinimized(value) {
      if (minimized === value) return;
      minimized = value;
      if (value) {
        if (raf) window.cancelAnimationFrame(raf);
        if (timer) window.clearTimeout(timer);
        raf = timer = 0;
      } else schedule();
    },
    requestRender() { schedule(); },
    resize,
    debug() { return { calls, voxels, islands: islands.size, packets, pulses, expansions, frames, fit: fitStatus(), buildMs }; },
  };

  controls.set(api, {
    diagnostics: () => ({
      recipes: [...islands.values()].map(({ model: agent, recipe, center }) => ({
        agentId: agent.agentId, recipeId: recipe.id, height: recipe.top - recipe.bottom,
        x: center.x, z: center.z, radius: recipe.radius,
      })),
      overlap,
      hiddenLabels,
      accentPct: voxels ? visibleWork / voxels * 100 : 0,
      skyBuilds: sky.builds(),
      terraceGapPx: terraceGap(),
      routes: diagnosticRoutes,
      relay: activeRelay,
      pulse: activePulse,
      pulseTone: activePulseTone,
    }),
    zoom(value) {
      if (!Number.isFinite(value)) return;
      zoom = Math.min(2.5, Math.max(0.66, value));
      aim(true);
      schedule();
    },
  });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) sky.dispose();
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
    if (!document.hidden) schedule();
  });
  reduced.addEventListener("change", () => {
    if (reduced.matches) completeMotion();
    schedule();
  });
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  void document.fonts.ready.then(() => {
    for (const label of labels.values()) label.width = 0;
    labelsDirty = true;
    schedule();
  });
  resize();
  if (import.meta.env.DEV) {
    const pose = new URLSearchParams(location.search).get("pose");
    if (pose !== null && pose !== "hero" && pose !== "overview") console.warn(`pose desconocida: ${pose}`);
    (window as unknown as { __aoScene?: unknown }).__aoScene = {
      pose: heroPose ? "hero" : "overview",
      stats: () => ({
        ...api.debug(),
        tris: renderer.info.render.triangles,
        accentPct: voxels ? visibleWork / voxels * 100 : 0,
        overlap,
        settled: fit === goal && queued.length === 0 && pulsesUntil.size === 0
          && ![...islands.values()].some((island) => island.building !== null)
          && ![...routes.values()].some((route) => route.building !== null),
      }),
    };
  }
  return api;
};
