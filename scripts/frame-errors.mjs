// What the browser suites share: how they notice a frame of the world that failed, and how their fake clock waits for the meshes.
//
// A frame of the world that throws does not reach the page as an error: the scene catches it, says it on the console and tries
// again (ui/src/scene/draw-guard.ts). The browser suites count it as a failure of the case all the same.
const SAID = "Falló un cuadro del mundo";
/** The fake time that goes by in one go, and how long (real) a mesh is waited for between two of them. */
const STEP_MS = 2000;
const MESH_MS = 30000;

/** What the pages of `browser` say of frames that failed, from now on; empty it between cases that share the browser. */
export function watchFrames(browser) {
  const failed = [];
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...options) => {
    const context = await newContext(...options);
    context.on("console", (msg) => { if (msg.type() === "error" && msg.text().startsWith(SAID)) failed.push(msg.text()); });
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      waitForMeshes(page);
      return page;
    };
    return context;
  };
  return failed;
}

/**
 * The worker that brings back the mesh of a design (ADR 0061) lives in real time, and the 15 s it is given are of the page, whose
 * clock is fake: a wait of the suite went through them in half a second, and the main thread did all the meshes, or a check
 * looked at a scene without them. So the clock of the page stops while a mesh is on its way. Not with `qa-remesh` or `qa-worker`:
 * there the worker fails on purpose.
 */
function waitForMeshes(page) {
  const { clock } = page, runFor = clock.runFor.bind(clock), fastForward = clock.fastForward.bind(clock);
  const waiting = () => page.evaluate(() => (/[?&]qa-(remesh|worker)=/.test(location.search) ? 0 : window.__aoScene?.stats().meshing?.waiting ?? 0)).catch(() => 0);
  const meshes = async () => {
    for (const until = Date.now() + MESH_MS; (await waiting()) > 0;) {
      // going on would look at a scene without its islands, or make the page mesh them all by itself
      if (Date.now() >= until) throw new Error(`una malla no llegó en ${MESH_MS / 1000} s`);
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  clock.runFor = async (ms) => {
    if (typeof ms !== "number") return runFor(ms);
    let left = ms;
    do {
      await meshes();
      const step = Math.min(left, STEP_MS);
      await runFor(step);
      left -= step;
    } while (left > 0);
  };
  clock.fastForward = async (ms) => {
    await meshes();
    return fastForward(ms);
  };
}
