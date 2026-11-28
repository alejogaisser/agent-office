import { Color } from "three";

const night = [0x151d30, 0x345087, 0xaec4fa, 0x7294d0, 0xb2c3d1, 0x65707c, 0x333943];
const morning = [0x283543, 0xd49b83, 0xffddbd, 0xe9ba98, 0xc9c1aa, 0x746c62, 0x423a38];
const day = [0x263340, 0xa0d4f8, 0xf7faff, 0xffedd8, 0xc8d2b9, 0x767e73, 0x3e4540];
const sunset = [0x302639, 0xe7ac8e, 0xffd1ba, 0xffba87, 0xd6bda8, 0x796960, 0x423738];
const stops = [
  [0, night, 1.08, 0.41], [30, night, 1.06, 0.39], [330, night, 1.16, 0.45],
  [420, morning, 1.16, 0.85], [540, day, 1.13, 1.14], [1080, day, 1.13, 1.14],
  [1170, sunset, 1.07, 0.9], [1320, night, 1.09, 0.43], [1440, night, 1.08, 0.41],
].map(([time, colors, sky, sun]) => ({
  time: time as number, colors: (colors as number[]).map((color) => new Color(color)),
  sky: sky as number, sun: sun as number,
}));

let override: number | null = null;
let last = -1;
export const lighting = {
  background: new Color(), sky: new Color(), ambientColor: new Color(), sunColor: new Color(),
  lit: new Color(), dim: new Color(), dark: new Color(), ambient: 1, sun: 1,
  time: "-", source: "local", revision: 0,
};
const colors = [lighting.background, lighting.sky, lighting.ambientColor, lighting.sunColor,
  lighting.lit, lighting.dim, lighting.dark];

export function setTestHour(value: string | null): void {
  const parts = /^(\d{2}):(\d{2})$/.exec(value ?? "");
  const hour = parts ? Number(parts[1]) : 24;
  const minute = parts ? Number(parts[2]) : 60;
  const next = hour < 24 && minute < 60 ? hour * 60 + minute : null;
  if (next !== override) last = -1;
  override = next;
}

export function stepLighting(date: Date): boolean {
  const minute = override ?? (date.getHours() * 60 + date.getMinutes() + Math.floor(date.getSeconds() / 2) / 30);
  if (minute === last) return false;
  last = minute;
  const end = stops.findIndex((stop) => minute < stop.time);
  const a = stops[end - 1];
  const b = stops[end];
  const blend = (minute - a.time) / (b.time - a.time);
  colors.forEach((color, i) => color.copy(a.colors[i]).lerp(b.colors[i], blend));
  lighting.ambient = a.sky + (b.sky - a.sky) * blend;
  lighting.sun = a.sun + (b.sun - a.sun) * blend;
  lighting.time = String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(Math.floor(minute) % 60).padStart(2, "0");
  lighting.source = override === null ? "local" : "prueba";
  lighting.revision++;
  return true;
}
