import * as THREE from "three";
import { lighting, stepLighting } from "./lighting";
import { sceneColor } from "../theme";
import { addTween, hasTweens, killTween, stepTweens, type Tween } from "./tweens";

/** `frames` is shown in the F3 overlay and used to verify render-on-demand. */
export const stats = { frames: 0 };

export const scene = new THREE.Scene();
// v3: white lights for the grey people only; their intensity follows the neutral hour `level`.
const HEMISPHERE_BASE = 1.1;
const SUN_BASE = 1.2;
const hemisphere = new THREE.HemisphereLight(0xffffff, 0x808080, HEMISPHERE_BASE);
const sun = new THREE.DirectionalLight(0xffffff, SUN_BASE);
/** Pixel ratio cap (0008: the first thing to trim if a budget fails is this, down to 1). */
const MAX_PIXEL_RATIO = 1.5;
export const camera = new THREE.OrthographicCamera(-10, 10, 7, -7, 0.1, 400);

let renderer: THREE.WebGLRenderer | null = null;
let host: HTMLElement;
let scheduled = false;
let onFrame: ((now: number) => void) | null = null;
let ambientTimer: number | null = null;
let minimized = false;
let ambientFps = 0;
let ambientRequested = false;
let reducedMotion: MediaQueryList | null = null;

const FRAME_INTERVAL = 1000 / 60;
const FRAME_JITTER = 0.75;
const MAX_LATE_FRAME = FRAME_INTERVAL;
let nextFrameAt = 0;
let lastFrameAt: number | null = null;
const FRAME_SAMPLES = 180;
const ambientIntervals: number[] = [];
const motionIntervals: number[] = [];
let lastFrameMode: "motion" | "ambient" | null = null;

export function clearFrameTiming(): void {
  ambientIntervals.length = 0;
  motionIntervals.length = 0;
  lastFrameAt = null;
}

export function frameTiming(motion: boolean): { fps: number; p95: number; slow: number; samples: number } {
  const intervals = motion ? motionIntervals : ambientIntervals;
  const samples = intervals.length;
  if (!samples) return { fps: 0, p95: 0, slow: 0, samples: 0 };
  const sorted = [...intervals].sort((a, b) => a - b);
  return {
    fps: 1000 * samples / intervals.reduce((sum, interval) => sum + interval, 0),
    p95: sorted[Math.ceil(samples * 0.95) - 1],
    slow: sorted.filter((interval) => interval > 33).length,
    samples,
  };
}

const ZOOM_MIN = 0.6;
const ZOOM_MAX = 2.5;
const ELEVATION = (36 * Math.PI) / 180;
const MARGIN = 1.05;
const INITIAL_AZIMUTH = Math.PI / 4;

let zoom = 1;
let zoomTarget = 1;
let zoomTween: Tween | null = null;
let azimuth = INITIAL_AZIMUTH;
let azTarget = INITIAL_AZIMUTH;
let azTween: Tween | null = null;
const floorBox = new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 2, 5));
const cameraListeners: (() => void)[] = [];

/** `fit ok` for the F3 overlay: every bbox corner projects inside the canvas and fills the view. */
export const fit = { ok: true, fill: 1 };

/** Hidden = page not visible OR window minimized (WebView2 never flips document.hidden on minimize). */
export function isHidden(): boolean {
  return document.hidden || minimized;
}

export function setMinimized(v: boolean): void {
  minimized = v;
  syncAmbient();
  if (!v) requestRender();
}

/** Called after every camera change (fit, rotate, zoom, resize). */
export function onCameraChange(cb: () => void): void {
  cameraListeners.push(cb);
}

const corners: THREE.Vector3[] = Array.from({ length: 8 }, () => new THREE.Vector3());
const tmp = new THREE.Vector3();

function boxCorners(): THREE.Vector3[] {
  const { min, max } = floorBox;
  let i = 0;
  for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) corners[i++].set(x, y, z);
  return corners;
}

function applyCamera(): void {
  const w = Math.max(1, host.clientWidth);
  const h = Math.max(1, host.clientHeight);
  const aspect = w / h;
  const c = floorBox.getCenter(new THREE.Vector3());
  const dir = new THREE.Vector3(
    Math.cos(ELEVATION) * Math.sin(azimuth),
    Math.sin(ELEVATION),
    Math.cos(ELEVATION) * Math.cos(azimuth),
  );
  camera.position.copy(c).addScaledVector(dir, 120);
  camera.lookAt(c);
  camera.updateMatrixWorld();
  // extents of the box in view space
  const inv = camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of boxCorners()) {
    tmp.copy(p).applyMatrix4(inv);
    minX = Math.min(minX, tmp.x);
    maxX = Math.max(maxX, tmp.x);
    minY = Math.min(minY, tmp.y);
    maxY = Math.max(maxY, tmp.y);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const halfH = Math.max(((maxX - minX) / 2) * MARGIN / aspect, ((maxY - minY) / 2) * MARGIN) / zoom;
  const halfW = halfH * aspect;
  camera.left = cx - halfW;
  camera.right = cx + halfW;
  camera.top = cy + halfH;
  camera.bottom = cy - halfH;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  checkFit();
  for (const cb of cameraListeners) cb();
}

function checkFit(): void {
  if (zoom !== 1) return; // `fit` describes the fitted view only
  let ok = true;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of boxCorners()) {
    tmp.copy(p).project(camera);
    if (Math.abs(tmp.x) > 1.0001 || Math.abs(tmp.y) > 1.0001) ok = false;
    minX = Math.min(minX, tmp.x);
    maxX = Math.max(maxX, tmp.x);
    minY = Math.min(minY, tmp.y);
    maxY = Math.max(maxY, tmp.y);
  }
  const fill = Math.max((maxX - minX) / 2, (maxY - minY) / 2);
  fit.fill = fill;
  fit.ok = ok && fill >= 0.7;
}

function animateZoom(target: number, duration: number): void {
  if (zoomTween) killTween(zoomTween);
  zoomTarget = target;
  const from = zoom;
  zoomTween = runTween(duration, (t) => {
    zoom = t === 1 ? target : from + (target - from) * (1 - (1 - t) ** 3);
    applyCamera();
  }, () => {
    zoomTween = null;
  });
}

/** Frames the new floor. Between floors, settle into the fitted zoom. */
export function fitToBox(box: THREE.Box3, changingFloor = false): void {
  floorBox.copy(box);
  if (changingFloor && !reducedMotion?.matches) {
    zoom = 0.96;
    animateZoom(1, 200);
    applyCamera();
  } else {
    resetZoom();
  }
}

/** Restores the fit zoom (the azimuth stays). */
export function resetZoom(): void {
  if (zoomTween) killTween(zoomTween);
  zoomTween = null;
  zoom = zoomTarget = 1;
  if (host) applyCamera();
  requestRender();
}

/** Turns the view by 90 degrees in 300 ms. Rapid clicks accumulate on the target angle. */
export function rotate(dir: 1 | -1): void {
  if (azTween) killTween(azTween);
  azTarget += dir * (Math.PI / 2);
  const from = azimuth;
  const to = azTarget;
  azTween = runTween(
    300,
    (t) => {
      azimuth = from + (to - from) * t;
      applyCamera();
    },
    () => {
      azimuth = to;
      azTween = null;
      applyCamera();
    },
  );
}

/** Composites only the canvas; HTML overlays and render cadence are unaffected. */
export function setFloorDimmed(dimmed: boolean): void {
  if (!renderer) return;
  const style = renderer.domElement.style;
  const filter = dimmed ? "brightness(0.82)" : "";
  if (style.filter !== filter) style.filter = filter;
}

/** The ratio the canvas renders at (the particles scale their size with it). */
export function pixelRatio(): number {
  return renderer ? renderer.getPixelRatio() : 1;
}

export function renderInfo(): { calls: number; geometries: number } {
  return renderer
    ? { calls: renderer.info.render.calls, geometries: renderer.info.memory.geometries }
    : { calls: 0, geometries: 0 };
}

export function initRenderer(canvas: HTMLCanvasElement, stage: HTMLElement, frameHook: (now: number) => void): void {
  host = stage;
  onFrame = frameHook;
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotion.addEventListener("change", syncAmbient);
  document.addEventListener("visibilitychange", syncAmbient);
  // v3: hairlines need MSAA; GPU memory scales with canvas pixels, so the ratio is capped.
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
  renderer.shadowMap.enabled = false;
  renderer.setClearColor(sceneColor("clear"), 1);

  scene.add(hemisphere);
  sun.position.set(6, 12, 4);
  scene.add(sun);

  const resize = (): void => {
    renderer?.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer?.setSize(Math.max(1, host.clientWidth), Math.max(1, host.clientHeight), false);
    applyCamera();
    requestRender();
  };
  new ResizeObserver(resize).observe(host);
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (e.deltaY === 0) return;
      const target = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoomTarget * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
      if (target !== zoomTarget) animateZoom(target, 160);
    },
    { passive: false },
  );
  resize();
}

function frame(now: number): void {
  scheduled = false;
  if (isHidden() || !renderer || host.clientWidth === 0 || host.clientHeight === 0) return;
  if (now + FRAME_JITTER < nextFrameAt) {
    requestRender();
    return;
  }

  // Carry the deadline across normal refresh jitter. Reset it after a missed
  // frame or idle period so there is no burst of catch-up renders.
  nextFrameAt = (now > nextFrameAt + MAX_LATE_FRAME ? now : nextFrameAt) + FRAME_INTERVAL;
  const mode = hasTweens() ? "motion" : ambientEnabled() ? "ambient" : null;
  if (mode && mode === lastFrameMode && lastFrameAt !== null) {
    const intervals = mode === "motion" ? motionIntervals : ambientIntervals;
    if (intervals.length === FRAME_SAMPLES) intervals.shift();
    intervals.push(now - lastFrameAt);
  }
  lastFrameAt = now;
  lastFrameMode = mode;

  const more = stepTweens(now);
  if (stepLighting(new Date())) {
    hemisphere.intensity = HEMISPHERE_BASE * lighting.level;
    sun.intensity = SUN_BASE * lighting.level;
  }
  onFrame?.(now);
  renderer.render(scene, camera);
  stats.frames++;
  if (more) requestRender();
}

/** Coalesces any number of requests into one animation frame. */
export function requestRender(): void {
  if (scheduled || isHidden()) return;
  scheduled = true;
  requestAnimationFrame(frame);
}

/** Runs a tween; rAF stays active only while tweens are running. */
export function runTween(ms: number, update: (t: number) => void, done?: () => void): Tween {
  const tw = addTween(ms, update, done);
  requestRender();
  return tw;
}

/** Whether idle motion is currently allowed by the app, Windows and visibility. */
export function ambientEnabled(): boolean {
  return ambientRequested && ambientFps > 0 && !reducedMotion?.matches && !isHidden();
}

function syncAmbient(): void {
  if (lastFrameMode === "ambient") lastFrameAt = null;
  if (ambientTimer !== null) {
    window.clearInterval(ambientTimer);
    ambientTimer = null;
  }
  if (!ambientEnabled()) return;
  ambientTimer = window.setInterval(requestRender, Math.ceil(1000 / ambientFps));
}

/** Keep the configured rate while hidden, so restoring can restart the timer. */
export function setAmbient(fps: number, active: boolean): void {
  const rate = Math.min(30, Math.max(0, Number.isFinite(fps) ? fps : 0));
  if (ambientFps === rate && ambientRequested === active) return;
  ambientFps = rate;
  ambientRequested = active;
  syncAmbient();
}
