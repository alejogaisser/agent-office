import { SRGBColorSpace, WebGLRenderTarget, type WebGLRenderer } from "three";

/** Of three's own, and not in its types. */
type OwnBuffer = { setRenderTargetFramebuffer(target: WebGLRenderTarget, buffer: WebGLFramebuffer | null): void };

/** ADR 0064: how many samples smooth the edges. The canvas only takes `antialias`, and the browser answers it with 4. */
export const EDGE_SAMPLES = 2;

/** Of the samples the card offers for the color and for the depth, the closest to `wanted`; 0 (no smoothing) when it offers none. One smooths nothing. */
export function closestSamples(color: Iterable<number>, depth: Iterable<number>, wanted = EDGE_SAMPLES): number {
  const both = new Set(depth);
  return [...color].filter((n) => n > 1 && both.has(n)).sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted) || a - b)[0] ?? 0;
}

/**
 * ADR 0064: the frame is drawn in a buffer of its own and copied to the canvas, which has neither samples nor depth.
 * three takes it as the screen (`isXRRenderTarget`, what it does with the buffer of a headset), so the tones, the color and
 * the programs are the ones of the canvas. Made right after the renderer, so that a new context finds it before anybody draws.
 */
export function createFrame(renderer: WebGLRenderer) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const target = Object.assign(new WebGLRenderTarget(1, 1, { colorSpace: SRGBColorSpace }), { isXRRenderTarget: true });
  let buffer: WebGLFramebuffer | null = null, color: WebGLRenderbuffer | null = null, depth: WebGLRenderbuffer | null = null;
  let samples = 0;

  function reserve(): void {
    const { width, height } = target;
    for (const [part, format] of [[color, gl.RGBA8], [depth, gl.DEPTH_COMPONENT24]] as const) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, part);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
    }
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  function create(): void {
    // null while the context is lost: the next one makes it again
    const offered = (format: number) => (gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) ?? []) as Iterable<number>;
    samples = closestSamples(offered(gl.RGBA8), offered(gl.DEPTH_COMPONENT24));
    buffer = gl.createFramebuffer();
    color = gl.createRenderbuffer();
    depth = gl.createRenderbuffer();
    reserve();
    (renderer as unknown as OwnBuffer).setRenderTargetFramebuffer(target, buffer);
    renderer.setRenderTarget(target);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  }

  create();
  renderer.domElement.addEventListener("webglcontextrestored", create);
  return {
    /** The size of the canvas, which the renderer has already set. */
    resize(): void {
      const { width, height } = renderer.domElement;
      if (width === target.width && height === target.height) return;
      target.setSize(width, height);
      reserve();
      renderer.setRenderTarget(target); // the new viewport
    },
    /** Everything draws here again (an error in the pass of the shadows leaves its map). */
    use(): void { renderer.setRenderTarget(target); },
    /** Only the first pixel is drawn, or everything. */
    clip(one: boolean): void {
      target.scissorTest = one;
      target.scissor.set(0, 0, one ? 1 : target.width, one ? 1 : target.height);
      renderer.setRenderTarget(target);
    },
    /** Puts the frame on the canvas. */
    present(): void {
      const { state } = renderer, { width, height } = target;
      state.bindFramebuffer(gl.READ_FRAMEBUFFER, buffer);
      state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      state.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    },
  };
}
