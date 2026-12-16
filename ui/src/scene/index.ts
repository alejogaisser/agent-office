import {
  ACESFilmicToneMapping, BoxGeometry, Color, DirectionalLight, DynamicDrawUsage, FogExp2,
  HemisphereLight, InstancedMesh, Matrix4, OrthographicCamera, Scene, SRGBColorSpace,
  Vector3, WebGLRenderer,
} from "three";
import type { IslandModel, WorldModel } from "../view-models";
import type { CreateWorld, RelayEvent, WorldApi } from "../world-api";
import { initVoxelDebug } from "./voxel-debug";
import { createIsland, makeRoute, routeKey, type Island, type Route } from "./voxel-layout";
import { voxelKinds, voxelMaterial, voxelTraceMaterial, type VoxelKind } from "./voxel-materials";
import type { Block } from "./voxel-recipes";

const BUILD = 860;
const TRAVEL = 540;
const PULSE = 530;
const LANTERN_SPACING = 2.5;
const LANTERN_HEIGHT = 0.95;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const direction = new Vector3(0.78, 0.67, 1).normalize();
const horizontal = new Vector3(0, 1, 0).cross(direction).normalize();
const vertical = direction.clone().cross(horizontal).normalize();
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
  recipes: { agentId: string; recipeId: string; height: number }[];
  overlap: number;
  accentPct: number;
  routes: {
    from: string;
    to: string;
    fixtureOnly: boolean;
    shown: number;
    total: number;
    lit: number;
    tone: "gold" | "violet" | null;
    firstLight: "from" | "to" | null;
  }[];
  relay: { from: string; to: string; progress: number } | null;
  pulse: string | null;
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
  renderer.toneMappingExposure = 1.14;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;

  const scene = new Scene();
  scene.fog = new FogExp2(0x9e9c99, 0.0062);
  scene.add(new HemisphereLight(0xcbe2ff, 0x4c5264, 1.24));
  const sunDirection = new Vector3(-74, 32, 46);
  const sunlight = new DirectionalLight(0xffcc96, 3.18);
  sunlight.position.copy(sunDirection);
  sunlight.castShadow = true;
  sunlight.shadow.camera.left = sunlight.shadow.camera.bottom = -56;
  sunlight.shadow.camera.right = sunlight.shadow.camera.top = 56;
  sunlight.shadow.camera.near = 2;
  sunlight.shadow.camera.far = 190;
  sunlight.shadow.mapSize.set(1536, 1536);
  sunlight.shadow.bias = -0.00026;
  sunlight.shadow.normalBias = 0.035;
  scene.add(sunlight, sunlight.target);

  const camera = new OrthographicCamera(-1, 1, 1, -1, 1, 300);
  const geometry = new BoxGeometry(1, 1, 1);
  const phase = { value: 0 };
  const materials = new Map(voxelKinds.map((kind) => [kind, voxelMaterial(kind, phase)]));
  const batch = new Map<VoxelKind, InstancedMesh>();
  const bucket = new Map<VoxelKind, { block: Block; x: number; y: number; z: number; color: Color }[]>();
  const working = new Color(1, 1, 1);
  const dormant = new Color(0.36, 0.41, 0.46);
  const idleLantern = new Color(0x76868c);
  const fixtureLantern = new Color(0x667b8b);
  const outboundLantern = new Color(0xffce61);
  const inboundLantern = new Color(0xbb91ff);
  const traceMaterial = voxelTraceMaterial();
  const tracePoints = new WeakMap<Route, Vector3[]>();
  const traceColor = new Color();
  const surfaceColor = new Color();
  let traceMesh: InstancedMesh | null = null;
  const matrix = new Matrix4();
  const project = new Vector3();
  const islands = new Map<string, Island>();
  const routes = new Map<string, Route>();
  const labels = new Map<string, Label>();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pulsesUntil = new Map<string, number>();
  const queued: Relay[] = [];

  let model: WorldModel | null = null;
  let focus: string | null = null;
  let width = 1, height = 1, lastDraw = 0, raf = 0, timer = 0;
  let fps = 12, ambient = true, minimized = false, labelsVisible = true;
  let worldDirty = true, treeDirty = true, labelsDirty = true;
  let zoom = 1, packets = 0, pulses = 0, expansions = 0, calls = 0, voxels = 0, frames = 0, buildMs = 0, overlap = 0;
  let layoutMs = 0;
  let measureBuild = false;
  let fit = { x: 0, y: 6, scale: 21 };
  let goal: Fit = fit;
  let activeRelay: Diagnostics["relay"] = null;
  let activePulse: string | null = null;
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
    if (islands.size <= 4 && zoom === 1) return [...islands.values()];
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
    const relevant = collectFit(focus);
    const points = relevant.flatMap((island) => islandBounds(island));
    if (!points.length) {
      goal = { x: 0, y: 8, scale: 22 };
    } else {
      const xs = points.map((p) => p.dot(horizontal));
      const ys = points.map((p) => p.dot(vertical));
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      const widthScale = (maxX - minX) * 0.57 / (width / height);
      const heightScale = (maxY - minY) * (height < 680 ? 0.66 : 0.62);
      const speaker = islands.get(focus ?? "")?.center;
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      goal = {
        x: centerX + (speaker ? (speaker.dot(horizontal) - centerX) * 0.09 : 0),
        y: centerY - Math.max(widthScale, heightScale) * 0.07 + (speaker ? (speaker.dot(vertical) - centerY) * 0.035 : 0),
        scale: Math.max(widthScale, heightScale, 19) / zoom,
      };
    }
    if (snap || reduced.matches || fps === 0 || !ambient) fit = goal;
    labelsDirty = true;
  }

  function islandBounds(island: Island): Vector3[] {
    const r = island.recipe.radius;
    const y = island.recipe;
    const c = island.center;
    return [-r, r].flatMap((x) => [-r, r].flatMap((z) => [y.bottom, y.top + 2].map((yy) => new Vector3(c.x + x, yy, c.z + z))));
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
    camera.position.copy(target).addScaledVector(direction, 105);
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
    overlap = 0;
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
      for (const [dx, dy] of [[0, -24], [0, 5], [45, 0], [-45, 0], [0, -52]]) {
        const left = Math.round(x - label.width / 2 + dx);
        const top = Math.round(y + dy);
        if (left < 6 || top < 6 || left + label.width > width - 6 || top + label.height > height - 6) continue;
        const box = new DOMRect(left - 3, top - 3, label.width + 6, label.height + 6);
        if (boxes.some((b) => box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top)) continue;
        root.style.left = `${left}px`;
        root.style.top = `${top}px`;
        root.style.visibility = "";
        boxes.push(box);
        break;
      }
    }
    labelsDirty = false;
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
        mesh.castShadow = !["packet", "work", "water", "cloud"].includes(kind);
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

  function lanternPositions(route: Route): Vector3[] {
    const cached = tracePoints.get(route);
    if (cached) return cached;
    const last = route.points.length - 1;
    const steps = Math.max(1, Math.round(last / LANTERN_SPACING));
    const positions = last < 0 ? [] : Array.from({ length: last === 0 ? 1 : steps + 1 }, (_, i) => {
      const point = i * last / steps;
      const p = route.points[Math.floor(point)].clone().lerp(route.points[Math.ceil(point)], point % 1);
      p.y += LANTERN_HEIGHT;
      return p;
    });
    tracePoints.set(route, positions);
    return positions;
  }

  function drawLanterns(now: number): void {
    const total = [...routes.values()].reduce((n, route) => n + lanternPositions(route).length, 0);
    if (total && (!traceMesh || traceMesh.instanceMatrix.count < total)) {
      if (traceMesh) {
        scene.remove(traceMesh);
        traceMesh.dispose();
      }
      traceMesh = new InstancedMesh(geometry, traceMaterial, Math.max(16, 2 ** Math.ceil(Math.log2(total))));
      traceMesh.name = "voxel-route-lanterns";
      traceMesh.instanceMatrix.setUsage(DynamicDrawUsage);
      traceMesh.frustumCulled = false;
      scene.add(traceMesh);
    }
    diagnosticRoutes = [];
    let instance = 0;
    for (const route of routes.values()) {
      const points = lanternPositions(route);
      const building = route.building;
      const progress = building === null ? 1 : clamp((now - building) / BUILD);
      const count = Math.ceil(points.length * progress);
      const transfer = queued.find((item) => item.path === route);
      const reverse = transfer !== undefined && transfer.from !== route.from;
      const accent = transfer?.outbound ? outboundLantern : inboundLantern;
      const idle = route.fixtureOnly ? fixtureLantern : idleLantern;
      const lead = transfer ? clamp((now - transfer.start) / TRAVEL * 1.19) : 0;
      let lit = 0;
      for (let i = 0; i < count; i++) {
        const point = points[i];
        const fraction = (reverse ? points.length - 1 - i : i) / Math.max(1, points.length - 1);
        const illuminated = transfer !== undefined && (building !== null || lead >= fraction);
        const intensity = illuminated ? 0.52 + 0.48 * clamp(1 - Math.abs(lead - fraction) * 2.8) : 0;
        const size = illuminated ? 0.35 : 0.26;
        if (illuminated) lit++;
        traceColor.copy(idle).lerp(accent, intensity);
        matrix.makeScale(size, size, size).setPosition(point);
        traceMesh!.setMatrixAt(instance, matrix);
        traceMesh!.setColorAt(instance++, traceColor);
      }
      if (progress === 1) route.building = null;
      diagnosticRoutes.push({
        from: route.from, to: route.to, fixtureOnly: route.fixtureOnly,
        shown: count, total: points.length, lit,
        tone: !transfer ? null : transfer.outbound ? "gold" : "violet",
        firstLight: !transfer ? null : reverse ? "to" : "from",
      });
    }
    if (traceMesh) {
      traceMesh.count = instance;
      traceMesh.instanceMatrix.needsUpdate = true;
      if (traceMesh.instanceColor) traceMesh.instanceColor.needsUpdate = true;
    }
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

    // Broad, offset cloud banks show three depths without an extra render pass.
    if (model) for (const [x, y, z, n, depth] of [
      [-54, -27, 10, 23, 7], [31, -36, 40, 22, 7], [8, -20, 47, 18, 5],
      [-45, -24, -26, 19, 5], [9, -19, -48, 21, 6], [41, -24, -54, 15, 5],
    ]) {
      for (let i = 0; i < n; i++) for (let j = 0; j < depth; j++) {
        const distance = Math.abs(i - (n - 1) / 2) / (n * 0.58) + Math.abs(j - (depth - 1) / 2) / depth;
        if (distance > 0.91 || (distance > 0.73 && (i + j) % 3 === 0)) continue;
        const lift = distance < 0.48 && (i + j * 2) % 5 !== 0 ? 1 : 0;
        push({ x: x + i, y, z: z + j, kind: "cloud" });
        if (lift) push({ x: x + i, y: y + lift, z: z + j, kind: "cloud" });
      }
    }
    upload(false);
    worldDirty = false;
  }

  function updateEffects(now: number): void {
    const existing = bucket.get("packet");
    if (existing) existing.length = 0;
    activeRelay = null;
    activePulse = null;
    for (const item of queued) {
      if (now < item.start) continue;
      const { from, to, path } = item;
      const travel = clamp((now - item.start) / TRAVEL);
      const origin = islands.get(from)?.center;
      const destination = islands.get(to)?.center;
      if (!origin || !destination) continue;
      if (!item.arrived) activeRelay = { from, to, progress: travel };
      if (travel < 1) {
        const cells = path.points;
        if (cells.length > 1) {
          const k = (from === path.from ? travel : 1 - travel) * (cells.length - 1);
          project.copy(cells[Math.floor(k)]).lerp(cells[Math.ceil(k)], k % 1);
        } else {
          project.copy(origin).lerp(destination, travel);
        }
        const offset = queued.indexOf(item) % 3 * 0.45;
        push({ x: project.x, y: 1.32 + offset, z: project.z, kind: "packet", size: 0.73 });
        push({ x: project.x, y: 2.05 + offset, z: project.z, kind: "packet", size: 0.24 });
      } else if (!item.arrived) {
        item.arrived = true;
        pulses++;
        pulsesUntil.set(to, now + PULSE);
        worldDirty = true;
      }
    }
    for (const [id, end] of pulsesUntil) {
      const island = islands.get(id);
      if (!island || (now >= end && end !== now)) {
        pulsesUntil.delete(id);
        continue;
      }
      activePulse = id;
      const r = island.recipe.radius - 2;
      const size = 0.24 + 0.36 * clamp((end - now) / PULSE);
      for (let side = -r; side <= r; side += 2) {
        for (const [x, z] of [[side, r], [side, -r], [r, side], [-r, side]]) {
          if (Math.abs(x) + Math.abs(z) > r * 1.55) continue;
          push({ x, y: 1.15, z, kind: "packet", size }, island.center.x, 0, island.center.z);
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
    if (reload || shouldAnimate) drawLanterns(now);
    if (measureBuild) {
      buildMs = layoutMs + performance.now() - started;
      measureBuild = false;
    }
    voxels = (traceMesh?.count ?? 0) + [...batch.values()].reduce((total, mesh) => total + mesh.count, 0);
    if (labelsDirty || building) placeLabels();
    phase.value = animated ? now / 1000 : 0;
    renderer.info.reset();
    renderer.render(scene, camera);
    calls = renderer.info.render.calls;
    frames++;
    treeDirty = false;
    lastDraw = now;
    const cadence = shouldAnimate || moving ? Math.max(12, fps) : fps;
    if (animated && (model || moving || shouldAnimate)) schedule(Math.max(4, 1000 / cadence - 3));
    else if (pulsesUntil.size) schedule(Math.max(4, Math.min(...pulsesUntil.values()) - now + 1));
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
      pulsesUntil.set(event.toAgentId, now + PULSE);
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
      recipes: [...islands.values()].map(({ model: agent, recipe }) => ({
        agentId: agent.agentId, recipeId: recipe.id, height: recipe.top - recipe.bottom,
      })),
      overlap,
      accentPct: voxels ? visibleWork / voxels * 100 : 0,
      routes: diagnosticRoutes,
      relay: activeRelay,
      pulse: activePulse,
    }),
    zoom(value) {
      if (!Number.isFinite(value)) return;
      zoom = Math.min(2.5, Math.max(0.66, value));
      aim(true);
      schedule();
    },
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
  return api;
};
