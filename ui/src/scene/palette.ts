import type { Activity } from "../types";
import { sceneColor } from "../theme";

/** Monitor screen color per activity: working glows the accent, waiting and done are grey, sleeping is off, error is the bright accent. */
export const MONITOR_COLOR: Record<Activity, number> = {
  thinking: sceneColor("screenWork"),
  writing: sceneColor("screenWork"),
  reading: sceneColor("screenWork"),
  running: sceneColor("screenWork"),
  browsing: sceneColor("screenWork"),
  delegating: sceneColor("screenWork"),
  planning: sceneColor("screenWork"),
  tool: sceneColor("screenWork"),
  waiting: sceneColor("screenIdle"),
  sleeping: sceneColor("screenOff"),
  done: sceneColor("screenIdle"),
  error: sceneColor("particle"),
};

/** DOM bubble text per activity (empty string = no bubble). */
export const BUBBLE: Record<Activity, string> = {
  thinking: "...",
  writing: "",
  reading: "",
  running: "",
  browsing: "",
  delegating: "",
  planning: "",
  tool: "",
  waiting: "En espera",
  sleeping: "zZ",
  done: "✓",
  error: "!",
};
