// S14: the detail of a held permission, drawn safely. Only `textContent` and text nodes are used,
// never HTML: what the hook sent is shown literally, and the characters that hide things (control,
// bidirectional and zero-width) show as ⟨U+XXXX⟩ so what the user reads is what runs.
import type { ControlPermHold } from "./types";
import { visible } from "./view-models";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** More characters than this do not fit in the line of the compact card. */
export const LONG_CHARS = 120;

/** More empty lines in a row than this are told by their number: they would push the rest out of sight. */
const BLANKS = 3;

export { visible };

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/**
 * The fields of `o`, all of them. The host sends a hold as a literal of code, where one called `__proto__` is the
 * prototype and no list of fields has it.
 */
function fields(o: object): [string, unknown][] {
  const proto: unknown = Object.getPrototypeOf(o);
  return proto === Object.prototype ? Object.entries(o) : [["__proto__", proto], ...Object.entries(o)];
}

const ESCAPED: Record<string, string> = { b: "\b", f: "\f", r: "\r" };

/** `v` as JSON, with the characters it would write its own way (`\u001b`) left as they are: `visible` spells them out. */
function json(v: unknown): string {
  const whole = (_: string, x: unknown): unknown => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(fields(x)) : x);
  const text = JSON.stringify(v, whole, 2) ?? "null";
  return text.replace(/\\(?:u([0-9a-f]{4})|([bfr\\]))/g, (all: string, code?: string, c?: string) =>
    code ? String.fromCharCode(parseInt(code, 16)) : (ESCAPED[c ?? ""] ?? all),
  );
}

/** The fields that are not in `said`, one after the other, or null without any. */
function others(o: Rec | null, said: readonly string[]): string | null {
  const rest = o ? fields(o).filter(([k]) => !said.includes(k)) : [];
  return rest.length > 0 ? rest.map(([k, v]) => `${/^[\w.-]+$/.test(k) ? k : json(k)}: ${json(v)}`).join("\n") : null;
}

/** `text` with every long run of empty lines told in one. */
function folded(text: string): string {
  const out: string[] = [];
  let run: string[] = [];
  const close = (): void => {
    if (run.length > BLANKS) out.push(`⟨${run.length} líneas vacías${run.some((l) => l !== "") ? " o con solo espacios" : ""}⟩`);
    else out.push(...run);
    run = [];
  };
  for (const line of text.split("\n")) {
    if (/^[ \t]*$/.test(line)) run.push(line);
    else {
      close();
      out.push(line);
    }
  }
  close();
  return out.join("\n");
}

/** Whether `v` holds a number that may not be the one that was sent: the page has no exact ones that big. */
function rounded(v: unknown): boolean {
  if (typeof v === "number") return !Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v));
  if (!v || typeof v !== "object") return false;
  return (Array.isArray(v) ? v : fields(v).map(([, x]) => x)).some(rounded);
}

/** Whether the names of who asks are read as they are. */
function plainNames(h: ControlPermHold): boolean {
  return visible(h.toolName, true).hidden + visible(h.agentType ?? "", true).hidden === 0;
}

/** A focusable, scrollable block of text. `fid` lets a redraw keep the focus and the scroll. */
function block(cls: string, label: string, fid: string, raw: string, flag: { hidden: number }): HTMLPreElement {
  const v = visible(raw);
  flag.hidden += v.hidden;
  const pre = el("pre", cls, folded(v.text));
  pre.tabIndex = 0;
  pre.setAttribute("aria-label", label);
  pre.dataset.fid = fid;
  return pre;
}

/** What says that a block is longer than what is in sight. It goes right after it, and `fitHints` takes it away. */
function bigHint(raw: string, what: string): HTMLElement {
  const lines = raw.split("\n").length;
  const size = `${raw.length} caracteres${lines > 1 ? ` en ${lines} líneas` : ""}`;
  return el("p", "whint wlong", `${what} no entra entero a la vista (${size}). Recorrelo hasta el final antes de decidir.`);
}

/** With the card on the page: only the blocks that do have something out of sight keep their warning. */
export function fitHints(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>("p.wlong").forEach((hint) => {
    const pre = hint.previousElementSibling as HTMLElement;
    const frame = pre.closest<HTMLElement>(".voxel-dialog--wait");
    hint.hidden = pre.scrollHeight <= pre.clientHeight + 1 && pre.offsetHeight <= (frame?.clientHeight ?? Infinity);
  });
}

const OLD = "El texto que se reemplaza", NEW = "El texto nuevo";
const isMcp = (tool: string): boolean => tool.startsWith("mcp__");

/** `mcp__<server>__<tool>` -> the server; null for any other, and when the name can be cut in more than one place. */
export function mcpServer(tool: string): string | null {
  if (!isMcp(tool)) return null;
  const name = tool.slice(5);
  const cuts = [...name.matchAll(/(?=__)/g)].map((m) => m.index);
  return cuts.length === 1 && cuts[0] > 0 && cuts[0] + 2 < name.length ? name.slice(0, cuts[0]) : null;
}

/** Whether the tool carries its action as a command (Bash, PowerShell and any other with that field). */
export function isCommandTool(h: ControlPermHold): boolean {
  return typeof rec(h.toolInput)?.command === "string";
}

/**
 * What a command says of itself, and the fields the card draws with it. Only of a tool of Claude: there it changes
 * nothing of what runs. To the one of a server it is a parameter like any other.
 */
function commandNote(h: ControlPermHold, input: Rec | null): { note: string | null; said: string[] } {
  const note = !isMcp(h.toolName) ? str(input?.description) : null;
  return note ? { note, said: ["command", "description"] } : { note: null, said: ["command"] };
}

/** One line that is read at a glance: short, without a line break and without a hidden character. */
function oneLine(s: string): boolean {
  return s.length <= LONG_CHARS && !/[\r\n]/.test(s) && visible(s).hidden === 0;
}

/**
 * S21: the one line a compact decision card shows for a permission. `complete` is true only when the
 * whole request is in sight: a command of one line (`oneLine`), with a description of one line or none, and
 * nothing else sent. Anything else (files, URLs, another parameter, long or invisible text, also in the names) opens
 * the full card.
 */
export function permSummary(h: ControlPermHold): { text: string; complete: boolean } {
  const input = rec(h.toolInput);
  const command = str(input?.command);
  if (command !== null) {
    const { note, said } = commandNote(h, input);
    return {
      text: visible(command).text,
      complete: oneLine(command) && oneLine(note ?? "") && others(input, said) === null && plainNames(h) && !rounded(input),
    };
  }
  const target = str(input?.file_path) ?? str(input?.path) ?? str(input?.notebook_path) ?? str(input?.url);
  return { text: target !== null ? visible(target).text : h.toolName, complete: false };
}

/**
 * The detail of the permission, in full: what a card does not draw in its own way goes as it was sent, so nothing is
 * approved unseen. `id` is of this request and no other: it makes the `data-fid`s of its blocks (`cmd:`, `content:`,
 * `old:`, `new:` and `params:`), which keep the focus and the scroll.
 */
export function permDetail(h: ControlPermHold, id: string): HTMLElement[] {
  const out: HTMLElement[] = [];
  const flag = { hidden: visible(h.toolName, true).hidden + visible(h.agentType ?? "", true).hidden };
  const input = rec(h.toolInput);
  const tool = h.toolName;
  const server = mcpServer(tool);
  // first of all, so that it is not left under a long command
  if (input && "dangerouslyDisableSandbox" in input && input.dangerouslyDisableSandbox !== false) {
    out.push(el("p", "wdanger", "Pide correr sin sandbox, o sea, sin los límites que protegen tus archivos y la red."));
  }
  if (isMcp(tool)) out.push(el("p", "wlabel", server !== null ? `servidor ${visible(server, true).text}` : "servidor sin identificar"));

  const command = str(input?.command);
  const pathKey = ["file_path", "path", "notebook_path"].find((k) => str(input?.[k]) !== null) ?? "";
  const filePath = pathKey ? str(input?.[pathKey]) : null;
  const path = (p: string): HTMLElement => {
    const v = visible(p, true); // no path has a line feed that is not worth a look
    flag.hidden += v.hidden;
    return el("code", "wpath", v.text);
  };
  const rest = (o: Rec | null, said: readonly string[], label = "Otros parámetros", fid = `params:${id}`): void => {
    const text = others(o, said);
    if (text === null) return;
    out.push(el("p", "wlabel", label), block("wparams", label, fid, text, flag), bigHint(text, "El resto"));
  };
  /** Says `replace_all`, and gives back the fields of an edit that the card draws. */
  const replaces = (o: Rec): string[] => {
    if (typeof o.replace_all !== "boolean") return ["old_string", "new_string"];
    out.push(el("p", "whint", o.replace_all ? "Reemplaza todas las apariciones." : "Reemplaza una sola aparición."));
    return ["old_string", "new_string", "replace_all"];
  };
  const edits = Array.isArray(input?.edits) ? input.edits.map(rec) : [];
  if (command !== null) {
    out.push(block("wcmd", "Comando completo", `cmd:${id}`, command, flag), bigHint(command, "El comando"));
    const { note, said } = commandNote(h, input);
    if (note) {
      const v = visible(note);
      flag.hidden += v.hidden;
      const said = el("p", "wsaid");
      // in one paragraph: one of its own would look like the app talking
      said.append(el("span", "wsaid__who", "Según el agente:"), ` ${v.text.replace(/\s+/g, " ").trim()}`);
      out.push(said);
    }
    rest(input, said);
  } else if (tool === "Write" && filePath !== null && typeof input?.content === "string") {
    out.push(path(filePath));
    out.push(el("p", "wlabel", "Contenido"));
    out.push(block("wcontent", "Contenido completo", `content:${id}`, input.content, flag), bigHint(input.content, "El contenido"));
    rest(input, [pathKey, "content"]);
  } else if (tool === "Edit" && filePath !== null && typeof input?.old_string === "string" && typeof input?.new_string === "string") {
    out.push(path(filePath));
    out.push(el("p", "wlabel", "Antes"));
    out.push(block("wold", "Texto que se reemplaza", `old:${id}:0`, input.old_string, flag), bigHint(input.old_string, OLD));
    out.push(el("p", "wlabel", "Después"));
    out.push(block("wnew", "Texto nuevo", `new:${id}:0`, input.new_string, flag), bigHint(input.new_string, NEW));
    rest(input, [pathKey, ...replaces(input)]);
  } else if (tool === "MultiEdit" && filePath !== null && edits.length > 0 && edits.every((e) => typeof e?.old_string === "string" && typeof e.new_string === "string")) {
    out.push(path(filePath));
    edits.forEach((e, i) => {
      const one = `Cambio ${i + 1} de ${edits.length}`;
      out.push(el("p", "wlabel", `${one}: antes`));
      out.push(block("wold", "Texto que se reemplaza", `old:${id}:${i}`, e!.old_string as string, flag), bigHint(e!.old_string as string, OLD));
      out.push(el("p", "wlabel", `${one}: después`));
      out.push(block("wnew", "Texto nuevo", `new:${id}:${i}`, e!.new_string as string, flag), bigHint(e!.new_string as string, NEW));
      rest(e, replaces(e!), `${one}: otros parámetros`, `params:${id}:${i}`);
    });
    rest(input, [pathKey, "edits"]);
  } else {
    const all = json(h.toolInput ?? null);
    out.push(block("wparams", "Parámetros completos", `params:${id}`, all, flag), bigHint(all, "El detalle"));
  }
  if (rounded(h.toolInput)) out.push(el("p", "whint", "Hay un número tan grande que acá puede verse redondeado."));
  if (flag.hidden > 0) {
    out.push(
      el(
        "p",
        "whint winvis",
        `Hay ${flag.hidden} ${flag.hidden === 1 ? "carácter invisible o de control" : "caracteres invisibles o de control"} en el texto: los muestro como ⟨U+XXXX⟩ para que veas lo que se ejecuta.`,
      ),
    );
  }
  return out;
}
