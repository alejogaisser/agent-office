// Which tool a session belongs to (ADR 0039, AC5 and AC6): `tool` from the contract decides, never the id nor a
// name. Without it the label is «Herramienta sin identificar», never «Claude», and nothing the core sends is hidden.
// Also: no file of ui/src (dev/ aside) decides by the name of a tool.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as presentation from "../ui/src/session-presentation.ts";

const { informs, isWorking, toolLabel } = presentation;
const CAPABILITIES = ["status", "model", "subagents", "tokens", "contextLimit", "steps", "waits", "story", "skills", "agentDefs", "answers"];
const tool = (label, can = []) => ({ tool: { id: label.toLowerCase(), label, informs: can } });

assert.equal(toolLabel(tool("Claude")), "Claude");
assert.equal(toolLabel(tool("Codex")), "Codex");
assert.equal(toolLabel(tool("OpenCode")), "OpenCode", "an unknown tool shows its own label");
for (const s of [{}, { tool: null }, tool("   "), { provider: "claude" }, { id: "codex:11111111-1111-4111-8111-111111111111" }]) {
  assert.equal(toolLabel(s), "Herramienta sin identificar", JSON.stringify(s));
}

for (const cap of CAPABILITIES) {
  assert.equal(informs(tool("OpenCode"), cap), false, cap);
  assert.equal(informs(tool("OpenCode", [cap]), cap), true, cap);
  assert.equal(informs({}, cap), true, `without tool nothing is hidden: ${cap}`);
}
assert.equal(informs(tool("Claude", ["story"]), "skills"), false, "the list decides, not the name");

assert.equal(isWorking({ status: "working", ...tool("Codex", ["status"]) }), true);
assert.equal(isWorking({ status: "working", ...tool("OpenCode") }), false, "no status: never «trabajando»");
assert.equal(isWorking({ status: "idle", ...tool("Codex", ["status"]) }), false);

assert.deepEqual(Object.keys(presentation).sort(), ["informs", "isWorking", "toolLabel"], "nothing filters sessions or deltas");

// ---- AC6: nobody compares against the name or the id of a tool ----
const NAME = String.raw`["'\x60](?:claude|codex):?["'\x60]`;
const WORD = String.raw`(?:claude|codex)`;
const PATH = String.raw`[\w$.?!]*`; // `s.`, `s?.`, `sel!.`
const TOOL_FIELD = String.raw`\btool[?!]*\.(?:id|label)\b`; // `s.tool.id`, `tool?.label`
const REGEX_WITH_NAME = String.raw`\/(?:\\.|[^/\\\n])*${WORD}(?:\\.|[^/\\\n])*\/[dgimsuvy]*`;
const DECIDES = new RegExp(
  [
    String.raw`[=!]==?\s*${NAME}`, // x === "codex"
    String.raw`${NAME}\s*[=!]==?`, // "codex" === x
    String.raw`\bcase\s+${NAME}`,
    String.raw`\.(?:startsWith|endsWith|includes|indexOf|has)\(\s*${NAME}`,
    String.raw`\.provider\b`, // the field the core sends until tramo 5: the UI reads `tool`
    // the name kept aside: a constant, a list or a set of tools, a table keyed by tool
    String.raw`\b(?:const|let|var)\s+[\w$]+[^=;]*=\s*${NAME}`,
    String.raw`\[[^\[\]]*${NAME}[^\[\]]*\]\s*(?:as\s+const\s*)?\)?\.(?:includes|indexOf|some|find|findIndex)\b`,
    String.raw`\bnew\s+(?:Set|Map)\b[^(]*\([^;]*${NAME}`,
    String.raw`\{[^{}]*\b${WORD}["']?\s*:[^{}]*\}\s*\)?\s*\[`,
    // a regular expression with the name in it
    String.raw`${REGEX_WITH_NAME}\s*\.(?:test|exec)\(`,
    String.raw`\.(?:match|matchAll|search|split)\(\s*${REGEX_WITH_NAME}`,
    String.raw`\bRegExp\(\s*["'\x60/][^)]*${WORD}`,
    // the id or the label of the tool used to decide, whatever it is compared with
    String.raw`${TOOL_FIELD}\s*[=!]==?`,
    String.raw`[=!]==?\s*${PATH}${TOOL_FIELD}`,
    String.raw`(?:\.(?:includes|indexOf|has|get|test)|\bswitch)\s*\(\s*${PATH}${TOOL_FIELD}`,
    String.raw`${TOOL_FIELD}[?!]*\.(?:startsWith|endsWith|includes|indexOf|match|localeCompare)\(`,
    String.raw`\[\s*${PATH}${TOOL_FIELD}\s*\]`,
    String.raw`(?<![=!<>])=\s*${PATH}\btool[?!]*\.id\b`,
    String.raw`\btoolLabel\([^)]*\)\s*[=!]==?`,
    String.raw`[=!]==?\s*toolLabel\(`,
  ].join("|"),
  "i",
);
for (const planted of [
  'if (p === "codex") x', "s.id.startsWith('codex:')", 'case "claude":', 'return "Claude" !== t', "s.provider",
  '["codex"].includes(s.tool.id)', "({codex:false})[s.tool.id]", "/^codex/.test(s.id)", "s.tool.id === CODEX_ID",
  "CODEX_ID !== s.tool?.id", 'const CODEX_ID = "codex";', 'new Set(["claude", "gemini"]).has(x)', '["claude", "x"].indexOf(id)',
  "s.id.match(/^codex:/)", 'new RegExp("^codex").test(s.id)', "switch (s.tool?.id) {", "TABLE[s.tool.id]",
  "OTHERS.includes(s.tool!.id)", "s.tool.id.startsWith(prefix)", "const kind = s.tool?.id;", "if (toolLabel(s) === other) x",
]) {
  assert.ok(DECIDES.test(planted), `the scan misses: ${planted}`);
}
for (const fine of [
  '"goto-claude": "Ir a Claude"', "r.codex.processes", "`Codex ${name}: sin dato`", 'focusClaude("focus_claude")',
  'source: s.tool?.id ?? ""', "claude: GroupUsage;", "codex?: CodexLimits | null;", 'id.replace(/^claude-/, "")',
  "s.tool?.label.trim() || UNKNOWN_TOOL", "s.tool ? s.tool.informs.includes(what) : true", 'out.push(line("Codex", r.codex));',
]) {
  assert.ok(!DECIDES.test(fine), `the scan flags: ${fine}`);
}

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "src");
const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const path = join(dir, e.name);
  if (e.isDirectory()) return e.name === "dev" ? [] : sources(path);
  return path.endsWith(".ts") ? [path] : [];
});
const found = sources(src).flatMap((file) => readFileSync(file, "utf8").split("\n")
  .flatMap((line, i) => (DECIDES.test(line) ? [`${relative(src, file)}:${i + 1}: ${line.trim()}`] : [])));
assert.deepEqual(found, [], "decides by the name of a tool");
console.log("Tool presentation checks passed");
