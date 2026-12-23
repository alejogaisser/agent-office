// S14: the detail of a held permission, drawn safely. Only `textContent` and text nodes are used,
// never HTML: what the hook sent is shown literally, and the characters that hide things (control,
// bidirectional and zero-width) show as ⟨U+XXXX⟩ so what the user reads is what runs.
import type { ControlPermHold } from "./types";
import { UNSEEN } from "./view-models";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** More characters than this and the card asks to scroll to the end before deciding. */
export const LONG_CHARS = 120;

// what a title drops, a command spells out; a tab and a line feed are drawn as they are
const HIDDEN = new RegExp(`(?![\\t\\n])${UNSEEN.source}`, "gu");

/** `s` with the hidden characters spelled out, and how many there were. */
export function visible(s: string): { text: string; hidden: number } {
  let hidden = 0;
  const text = s.replace(HIDDEN, (c) => {
    hidden++;
    return `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
  });
  return { text, hidden };
}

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

/** A focusable, scrollable block of text. `fid` lets a redraw keep the focus and the scroll. */
function block(cls: string, label: string, fid: string, raw: string, flag: { hidden: number }): HTMLPreElement {
  const v = visible(raw);
  flag.hidden += v.hidden;
  const pre = el("pre", cls, v.text);
  pre.tabIndex = 0;
  pre.setAttribute("aria-label", label);
  pre.dataset.fid = fid;
  return pre;
}

function bigHint(len: number, what: string): HTMLElement | null {
  return len > LONG_CHARS
    ? el("p", "whint", `Ves ${what} completo (${len} caracteres). Recorrelo hasta el final antes de decidir.`)
    : null;
}

/** `mcp__<server>__<tool>` -> the server, else null. */
export function mcpServer(tool: string): string | null {
  const m = /^mcp__(.+?)__.+$/.exec(tool);
  return m ? m[1] : null;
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
  const note = mcpServer(h.toolName) === null ? str(input?.description) : null;
  return note ? { note, said: ["command", "description"] } : { note: null, said: ["command"] };
}

/** One line that is read at a glance: short, without a line break and without a hidden character. */
function oneLine(s: string): boolean {
  return s.length <= LONG_CHARS && !/[\r\n]/.test(s) && visible(s).hidden === 0;
}

/**
 * S21: the one line a compact decision card shows for a permission. `complete` is true only when the
 * whole request is in sight: a command of one line (`oneLine`), with a description of one line or none, and
 * nothing else sent. Anything else (files, URLs, another parameter, long or invisible text) opens the full card.
 */
export function permSummary(h: ControlPermHold): { text: string; complete: boolean } {
  const input = rec(h.toolInput);
  const command = str(input?.command);
  if (command !== null) {
    const { note, said } = commandNote(h, input);
    return { text: visible(command).text, complete: oneLine(command) && oneLine(note ?? "") && others(input, said) === null };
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
  const flag = { hidden: 0 };
  const input = rec(h.toolInput);
  const tool = h.toolName;
  const server = mcpServer(tool);
  // first of all, so that it is not left under a long command
  if (input && "dangerouslyDisableSandbox" in input && input.dangerouslyDisableSandbox !== false) {
    out.push(el("p", "wdanger", "Pide correr sin sandbox, o sea, sin los límites que protegen tus archivos y la red."));
  }
  if (server !== null) out.push(el("p", "wlabel", `servidor ${server}`));

  const command = str(input?.command);
  const pathKey = ["file_path", "path", "notebook_path"].find((k) => str(input?.[k]) !== null) ?? "";
  const filePath = pathKey ? str(input?.[pathKey]) : null;
  const path = (p: string): HTMLElement => {
    const c = el("code", "wpath", visible(p).text);
    flag.hidden += visible(p).hidden;
    return c;
  };
  const rest = (o: Rec | null, said: readonly string[], label = "Otros parámetros", fid = `params:${id}`): void => {
    const text = others(o, said);
    if (text === null) return;
    out.push(el("p", "wlabel", label), block("wparams", label, fid, text, flag));
    const hint = bigHint(text.length, "el resto");
    if (hint) out.push(hint);
  };
  /** Says `replace_all`, and gives back the fields of an edit that the card draws. */
  const replaces = (o: Rec): string[] => {
    if (typeof o.replace_all !== "boolean") return ["old_string", "new_string"];
    out.push(el("p", "whint", o.replace_all ? "Reemplaza todas las apariciones." : "Reemplaza una sola aparición."));
    return ["old_string", "new_string", "replace_all"];
  };
  const edits = Array.isArray(input?.edits) ? input.edits.map(rec) : [];
  if (command !== null) {
    out.push(block("wcmd", "Comando completo", `cmd:${id}`, command, flag));
    const hint = bigHint(command.length, "el comando");
    if (hint) out.push(hint);
    const { note, said } = commandNote(h, input);
    if (note) {
      const v = visible(note);
      flag.hidden += v.hidden;
      out.push(el("p", "whint", v.text));
    }
    rest(input, said);
  } else if (tool === "Write" && filePath !== null && typeof input?.content === "string") {
    out.push(path(filePath));
    out.push(el("p", "wlabel", "Contenido"));
    out.push(block("wcontent", "Contenido completo", `content:${id}`, input.content as string, flag));
    const hint = bigHint((input.content as string).length, "el contenido");
    if (hint) out.push(hint);
    rest(input, [pathKey, "content"]);
  } else if (tool === "Edit" && filePath !== null && typeof input?.old_string === "string" && typeof input?.new_string === "string") {
    out.push(path(filePath));
    out.push(el("p", "wlabel", "Antes"));
    out.push(block("wold", "Texto que se reemplaza", `old:${id}:0`, input.old_string as string, flag));
    out.push(el("p", "wlabel", "Después"));
    out.push(block("wnew", "Texto nuevo", `new:${id}:0`, input.new_string as string, flag));
    rest(input, [pathKey, ...replaces(input)]);
  } else if (tool === "MultiEdit" && filePath !== null && edits.length > 0 && edits.every((e) => typeof e?.old_string === "string" && typeof e.new_string === "string")) {
    out.push(path(filePath));
    edits.forEach((e, i) => {
      const one = `Cambio ${i + 1} de ${edits.length}`;
      out.push(el("p", "wlabel", `${one}: antes`));
      out.push(block("wold", "Texto que se reemplaza", `old:${id}:${i}`, e!.old_string as string, flag));
      out.push(el("p", "wlabel", `${one}: después`));
      out.push(block("wnew", "Texto nuevo", `new:${id}:${i}`, e!.new_string as string, flag));
      rest(e, replaces(e!), `${one}: otros parámetros`, `params:${id}:${i}`);
    });
    rest(input, [pathKey, "edits"]);
  } else {
    const all = json(h.toolInput ?? null);
    out.push(block("wparams", "Parámetros completos", `params:${id}`, all, flag));
    const hint = bigHint(all.length, "el detalle");
    if (hint) out.push(hint);
  }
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
