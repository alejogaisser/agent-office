// v3 (ADR 0018): the hour of the day only changes a neutral brightness `level`.
// The background stays the clear color token; lit colors and fills are never scaled.

/** [minute of the day, level]: night 0.82, morning and sunset 0.92, day 1.0. */
const stops: [number, number][] = [
  [0, 0.82], [30, 0.82], [330, 0.82],
  [420, 0.92], [540, 1.0], [1080, 1.0],
  [1170, 0.92], [1320, 0.82], [1440, 0.82],
];

let override: number | null = null;
let last = -1;
export const lighting = { level: 1, time: "-", source: "local", revision: 0 };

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
  const end = stops.findIndex((stop) => minute < stop[0]);
  const a = stops[end - 1];
  const b = stops[end];
  const blend = (minute - a[0]) / (b[0] - a[0]);
  lighting.level = a[1] + (b[1] - a[1]) * blend;
  lighting.time = String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(Math.floor(minute) % 60).padStart(2, "0");
  lighting.source = override === null ? "local" : "prueba";
  lighting.revision++;
  return true;
}
