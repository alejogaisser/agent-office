// A frame of the world that throws does not reach the page as an error: the scene catches it, says it on the console and tries
// again (ui/src/scene/draw-guard.ts). The browser suites count it as a failure of the case all the same.
const SAID = "Falló un cuadro del mundo";

/** What the pages of `browser` say of frames that failed, from now on; empty it between cases that share the browser. */
export function watchFrames(browser) {
  const failed = [];
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...options) => {
    const context = await newContext(...options);
    context.on("console", (msg) => { if (msg.type() === "error" && msg.text().startsWith(SAID)) failed.push(msg.text()); });
    return context;
  };
  return failed;
}
