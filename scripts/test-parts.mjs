#!/usr/bin/env node
// `--parts=N` of scene-kit.mjs, on a small invented suite: the runs together do every check once, their lines are the ones of the
// suite without options and in its order, and whatever goes wrong in one of them ends in exit code 1.
//
//   node scripts/test-parts.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, finish, ok, root } from "./scene-kit.mjs";

const dir = mkdtempSync(join(tmpdir(), "test-parts-suite-")), suite = join(dir, "suite.mjs"), log = join(dir, "log.txt");
writeFileSync(suite, `
import { appendFileSync } from "node:fs";
import { check, checkEach, checkLater, finish, inParts, ok } from ${JSON.stringify(pathToFileURL(join(root, "scripts/scene-kit.mjs")).href)};
await inParts([["spoils", "reads"]]);
const { WRONG, CHECK_PART, LOG } = process.env, done = (name) => appendFileSync(LOG, name + "\\n");
const busy = (ms) => { const until = performance.now() + ms; while (performance.now() < until); };
let spoiled = false;
for (let i = 0; i < 8; i++) check("short " + i, () => { done("short " + i); busy(20); ok(WRONG !== "check" || i !== 5, "falla a propósito"); return i % 2 ? "nota " + i : ""; });
await checkLater("later", async () => { done("later"); await null; ok(WRONG !== "later", "falla a propósito"); return "tarde"; });
checkEach("long", "tres: ", ["a", "b", "c"], (item) => { done("long " + item); busy(60); ok(WRONG !== "piece" || item === "a", "falla en " + item); return item; });
if (WRONG === "dies") check("dies", () => process.exit(0));
if (WRONG === "list" && CHECK_PART === "1") check("only here", () => {});
check("same name", () => done("same name 1"));
check("same name", () => done("same name 2"));
check("spoils", () => { done("spoils"); spoiled = true; });
check("reads", () => { done("reads"); ok(!process.env.CHECK_PARTS || !spoiled, "la misma parte hizo las dos"); });
finish();
`);
const run = (wrong, ...options) => {
  writeFileSync(log, "");
  const { status, stdout, stderr } = spawnSync(process.execPath, [suite, ...options], { encoding: "utf8", env: { ...process.env, WRONG: wrong, LOG: log } });
  return { status, lines: stdout.trimEnd().split("\n"), stderr, done: readFileSync(log, "utf8").trimEnd().split("\n").sort() };
};
const whole = run("");

check("parts.same", () => {
  ok(whole.status === 0 && whole.lines.length === 14 && whole.done.length === 16, `sin opciones: salida ${whole.status}, ${whole.lines.length} líneas y ${whole.done.length} hechas`);
  for (const count of [2, 3, 3, 3]) {
    const parts = run("", `--parts=${count}`), last = parts.lines.pop();
    ok(parts.status === 0, `${count} partes: salida ${parts.status}: ${parts.lines.join(" / ")} ${last}`);
    ok(parts.done.join() === whole.done.join(), `${count} partes hicieron ${parts.done}`);
    ok(parts.lines.join("\n") === whole.lines.join("\n"), `${count} partes dicen ${parts.lines.join(" / ")}`);
    ok(last.startsWith("PARTS 14 comprobaciones, cada una una vez"), last);
  }
  return "2 y 3 partes: las 14 comprobaciones, una vez cada una, con las mismas líneas";
});

check("parts.fail", () => {
  for (const wrong of ["check", "later", "piece"]) {
    const alone = run(wrong), parts = run(wrong, "--parts=3"), fails = ({ lines }) => lines.filter((line) => line.startsWith("FAIL"));
    ok(alone.status === 1 && parts.status === 1, `${wrong}: salida ${alone.status} y, por partes, ${parts.status}`);
    ok(fails(alone).length === 1 && fails(parts).join() === fails(alone).join(), `${wrong}: ${fails(alone)} y, por partes, ${fails(parts)}`);
    ok(parts.lines.length === 14, `${wrong}: ${parts.lines.length} líneas`);
  }
  return "una falla en una parte da salida 1 y la misma línea";
});

check("parts.broken", () => {
  for (const [wrong, says] of [["dies", "no terminó"], ["list", "no pasó por las mismas"]]) {
    const { status, lines } = run(wrong, "--parts=3");
    ok(status === 1 && lines.some((line) => line.startsWith("FAIL parts:") && line.includes(says)), `${wrong}: salida ${status}: ${lines.join(" / ")}`);
  }
  for (const option of ["--parts", "--parts=1", "--parts=x", "--parts=2.5", "--parts=9"]) ok(run("", option).status === 1, `acepta ${option}`);
  return "una parte que se corta, aunque salga con 0, o que comprueba otra cosa da salida 1";
});

rmSync(dir, { recursive: true, force: true });
finish();
