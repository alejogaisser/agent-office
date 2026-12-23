// S14: the detail of a held permission, drawn safely. Only `textContent` and text nodes are used,
// never HTML: what the hook sent is shown literally, and the characters that hide things (control,
// bidirectional and zero-width) show as ⟨U+XXXX⟩ so what the user reads is what runs.
import type { ControlPermHold } from "./types";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** More characters than this and the card asks to scroll to the end before deciding. */
export const LONG_CHARS = 120;

// C0 except tab and line feed (plus DEL), C1, zero-width and direction marks, line and paragraph separators,
// embeddings and isolates, invisible operators, the BOM and the tags and variation selectors of plane 14.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E0FFF}]/gu;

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
 * S21: the one line a compact decision card shows for a permission. `complete` is true only when the
 * whole action is that one visible line: a command of at most `LONG_CHARS` characters with no line
 * break and no hidden character. Anything else (files, URLs, long or invisible text) opens the full card.
 */
export function permSummary(h: ControlPermHold): { text: string; complete: boolean } {
  const input = rec(h.toolInput);
  const command = str(input?.command);
  if (command !== null) {
    const v = visible(command);
    return { text: v.text, complete: v.hidden === 0 && !/[\r\n]/.test(command) && command.length <= LONG_CHARS };
  }
  const target = str(input?.file_path) ?? str(input?.path) ?? str(input?.notebook_path) ?? str(input?.url);
  return { text: target !== null ? visible(target).text : h.toolName, complete: false };
}

/**
 * The detail of the permission, in full. `sid` makes the `data-fid`s of this card
 * (`cmd:`, `content:`, `old:`, `new:` and `params:`).
 */
export function permDetail(h: ControlPermHold, sid: string): HTMLElement[] {
  const out: HTMLElement[] = [];
  const flag = { hidden: 0 };
  const input = rec(h.toolInput);
  const tool = h.toolName;
  const server = mcpServer(tool);
  if (server !== null) out.push(el("p", "wlabel", `servidor ${server}`));

  const command = str(input?.command);
  const filePath = str(input?.file_path) ?? str(input?.path) ?? str(input?.notebook_path);
  const path = (p: string): HTMLElement => {
    const c = el("code", "wpath", visible(p).text);
    flag.hidden += visible(p).hidden;
    return c;
  };
  if (command !== null) {
    out.push(block("wcmd", "Comando completo", `cmd:${sid}`, command, flag));
    const hint = bigHint(command.length, "el comando");
    if (hint) out.push(hint);
    const desc = str(input?.description);
    if (desc) {
      const v = visible(desc);
      flag.hidden += v.hidden;
      out.push(el("p", "whint", v.text));
    }
  } else if (tool === "Write" && filePath !== null && typeof input?.content === "string") {
    out.push(path(filePath));
    out.push(el("p", "wlabel", "Contenido"));
    out.push(block("wcontent", "Contenido completo", `content:${sid}`, input.content as string, flag));
    const hint = bigHint((input.content as string).length, "el contenido");
    if (hint) out.push(hint);
  } else if (tool === "Edit" && filePath !== null && typeof input?.old_string === "string" && typeof input?.new_string === "string") {
    out.push(path(filePath));
    out.push(el("p", "wlabel", "Antes"));
    out.push(block("wold", "Texto que se reemplaza", `old:${sid}:0`, input.old_string as string, flag));
    out.push(el("p", "wlabel", "Después"));
    out.push(block("wnew", "Texto nuevo", `new:${sid}:0`, input.new_string as string, flag));
    if (input.replace_all === true) out.push(el("p", "whint", "Reemplaza todas las apariciones."));
  } else if (tool === "MultiEdit" && filePath !== null && Array.isArray(input?.edits)) {
    out.push(path(filePath));
    const edits = input.edits as unknown[];
    edits.forEach((e, i) => {
      const r = rec(e);
      out.push(el("p", "wlabel", `Cambio ${i + 1} de ${edits.length}: antes`));
      out.push(block("wold", "Texto que se reemplaza", `old:${sid}:${i}`, str(r?.old_string) ?? "", flag));
      out.push(el("p", "wlabel", `Cambio ${i + 1} de ${edits.length}: después`));
      out.push(block("wnew", "Texto nuevo", `new:${sid}:${i}`, str(r?.new_string) ?? "", flag));
      if (r?.replace_all === true) out.push(el("p", "whint", "Reemplaza todas las apariciones."));
    });
  } else {
    const json = JSON.stringify(h.toolInput ?? null, null, 2) ?? "null";
    out.push(block("wparams", "Parámetros completos", `params:${sid}`, json, flag));
    const hint = bigHint(json.length, "el detalle");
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
