// S13: the dialogs of the opt-in control, on the native <dialog> (modal, backdrop and Esc for free).
// Texts follow ux/flows.md (F11, F14) and its Microcopy; nothing here is sent anywhere.
import type { OptinError, OptinPreview, UndoVariant } from "./types";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** `<code>` inside a paragraph. */
function code(text: string): HTMLElement {
  return el("code", undefined, text);
}

interface Built {
  dialog: HTMLDialogElement;
  /** Appends a button to the actions row. `value` is what the dialog resolves with. */
  actions: HTMLElement;
}

function build(title: string): Built {
  const dialog = el("dialog", "odialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "optin-title");
  const h = el("h2", undefined, title);
  h.id = "optin-title";
  dialog.append(h);
  return { dialog, actions: el("div", "oactions") };
}

function button(label: string, value: string, kind: "plain" | "primary" | "danger", first = false): HTMLButtonElement {
  const cls = kind === "plain" ? "obtn btn" : kind === "primary" ? "obtn btn btn--primary primary" : "obtn btn btn--danger danger";
  const b = el("button", cls, label);
  b.type = "button";
  b.value = value;
  b.dataset.dlg = value;
  if (first) b.autofocus = true;
  return b;
}

/** Shows the dialog and resolves with the value of the pressed button; Esc resolves `escValue`. */
function run(dialog: HTMLDialogElement, escValue: string, initial: HTMLButtonElement): Promise<string> {
  const opener = document.activeElement as HTMLElement | null;
  return new Promise((resolve) => {
    let result = escValue;
    dialog.addEventListener("click", (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-dlg]");
      if (!b) return;
      result = b.value;
      dialog.close();
    });
    dialog.addEventListener("cancel", () => {
      result = escValue;
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      // the focus goes back to where it came from
      if (opener && document.contains(opener)) opener.focus();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    initial.focus();
    dialog.scrollTop = 0;
  });
}

function dt(dl: HTMLElement, term: string, ...desc: (string | Node)[]): void {
  const d = el("dd");
  d.append(...desc);
  dl.append(el("dt", undefined, term), d);
}

/** F11: the notice before writing. Resolves true only on «Escribir en settings.json y activar». */
export async function confirmEnable(p: OptinPreview): Promise<boolean> {
  const { dialog, actions } = build("Activar el control desde Agent Office");
  dialog.append(el("p", undefined, "Con esto contestás las preguntas y decidís los permisos de Main y de los subagentes desde Agent Office, sin cambiar de ventana."));
  const dl = el("dl", "odl");
  const what = el("pre");
  what.textContent = p.snippet;
  what.tabIndex = 0;
  what.setAttribute("aria-label", "Texto que se agrega a settings.json");
  dt(
    dl,
    "Qué voy a escribir",
    what,
    "Dos hooks de tipo ",
    code("command"),
    ": ",
    code("PreToolUse"),
    " con matcher ",
    code("AskUserQuestion"),
    " (responder preguntas) y ",
    code("PermissionRequest"),
    " con matcher ",
    code("*"),
    " (aprobar o rechazar permisos: el hook retiene el permiso hasta que decidís en Agent Office, y el diálogo de Claude sigue usable: gana lo primero. Las preguntas y los planes no pasan por ahí). Nunca son ",
    code("prompt"),
    " ni ",
    code("agent"),
    ", así que nunca gastan tokens.",
  );
  if (p.userHooks.length > 0) {
    const names = p.userHooks.map((h) => `${h.event}${h.matcher ? " › " + h.matcher : ""}`).join(", ");
    dt(dl, "Tus hooks", `Ya tenés ${p.userHooks.length === 1 ? "un grupo" : p.userHooks.length + " grupos"} para estos eventos (${names}): quedan intactos.`);
  }
  dt(dl, "En qué archivo", code(p.settingsPath), p.exists ? "" : " (todavía no existe: lo creo)");
  dt(dl, "Backup de esta opción", code(p.backupPath), ". Es una copia exacta del archivo justo antes de escribir.");
  dt(
    dl,
    "Canal local",
    "Un canal solo en esta PC (127.0.0.1, no sale a internet) conecta el hook con Agent Office. Se anota en ",
    code(p.portFile),
    " solo mientras el control está activo y Agent Office abierto.",
  );
  dt(
    dl,
    "Cómo funciona",
    `Cuando Claude hace una pregunta, el hook espera tu respuesta en Agent Office hasta ${p.timeoutS} s (se cambia con controlTimeoutSeconds en config.json, entre 15 y 600 s). Mientras la retiene, el diálogo de Claude queda trabado: contestás desde acá o con «Contestar en Claude», que lo libera antes. Pasado el tiempo se libera y Claude pregunta él. Si Agent Office está cerrado o el canal se cae, el hook se libera enseguida (2 s o menos) y Claude pregunta como siempre. Un permiso se retiene igual y con el mismo tiempo, pero el diálogo de Claude no queda trabado: si lo decidís allá, gana lo primero y el hook termina. «Decidir en Claude» lo libera ya. Cada pregunta o permiso lanza un proceso corto de Windows. La opción «Otra» se contesta en Claude. En sesiones ya abiertas puede hacer falta abrir una nueva.`,
  );
  dt(
    dl,
    "Cómo deshacer",
    "Opciones > Deshacer control. Saca solo mis hooks; los tuyos y el resto del archivo quedan como están. Al desinstalar Agent Office también se deshace.",
  );
  dialog.append(dl);
  const checks = el("ul", "ochecks");
  for (const t of [
    "No gasta tokens.",
    "Solo agrega los hooks de arriba; tus hooks y las demás claves quedan intactos.",
    "Decidís vos cada pregunta y cada permiso, de a uno.",
    "Con el control apagado, Agent Office es de solo lectura: no escribe nada en ~/.claude, no abre ningún canal y no lanza hooks.",
  ]) {
    checks.append(el("li", undefined, t));
  }
  const cancel = button("Cancelar", "cancel", "plain", true);
  actions.append(cancel, button("Escribir en settings.json y activar", "ok", "primary"));
  dialog.append(checks, el("p", "ohelp", "Si cancelás, no cambio nada."), actions);
  return (await run(dialog, "cancel", cancel)) === "ok";
}

const UNDO_TEXT: Record<UndoVariant, string> = {
  exact: "Voy a restaurar settings.json exacto desde el backup de esta opción. Tu archivo vuelve a como estaba antes de activar.",
  equivalent:
    "Cambiaste settings.json después de activar esta opción, pero sacando mis hooks queda igual que el backup. Voy a restaurar el backup de esta opción.",
  edited:
    "Cambiaste settings.json después de activar esta opción. Voy a quitar solo lo que agregó Agent Office (mis hooks). Tus cambios nuevos se conservan y no restauro el archivo entero.",
  missing:
    "Los hooks de Agent Office ya no están en settings.json. No voy a escribir nada: solo dejo el control apagado.",
};

/** F14: undo, with the variant the host found. Resolves true on «Deshacer». */
export async function confirmUndo(v: UndoVariant): Promise<boolean> {
  const { dialog, actions } = build("Deshacer el control");
  dialog.append(el("p", undefined, UNDO_TEXT[v]));
  dialog.append(
    el("p", "ohelp", "Dejan de lanzarse procesos de hook. Lo que esté pendiente se contesta en Claude. El backup queda donde está."),
  );
  const cancel = button("Cancelar", "cancel", "plain", true);
  actions.append(cancel, button("Deshacer", "ok", "danger"));
  dialog.append(actions);
  return (await run(dialog, "cancel", cancel)) === "ok";
}

function shapeText(what: string): string {
  switch (what) {
    case "root":
      return "settings.json no es un objeto JSON.";
    case "hooks":
      return "La clave «hooks» de settings.json no es un objeto.";
    case "PreToolUse":
    case "PermissionRequest":
      return `«${what}» dentro de «hooks» no es una lista.`;
    case "already installed":
      return "settings.json ya tiene hooks de Agent Office.";
    default:
      return "No pude armar un resultado que pueda comprobar.";
  }
}

/** F9 E2 and E3: why nothing was written. `Cerrar` or `Reintentar`. */
export async function showWriteError(e: OptinError, op: "enable" | "undo" = "enable"): Promise<"retry" | "close"> {
  // The activation stopped half way and the file could not be put back (`NOT_PUT_BACK` in optin.rs).
  const half = e.kind === "io" && e.what === "not put back";
  const { dialog, actions } = build(half ? "Quedó a medias" : "No escribí nada");
  const cause = el("p");
  cause.setAttribute("role", "alert");
  let fix = "";
  switch (e.kind) {
    case "broken":
      cause.append(
        el("b", undefined, "settings.json tiene un error de formato"),
        ` (línea ${e.line}, columna ${e.column}). Por eso no lo toqué.`,
      );
      fix = "Corregilo (o restauralo desde tu último backup) y volvé a intentar.";
      break;
    case "locked":
      cause.append(el("b", undefined, "Otro programa tiene abierto settings.json"), " y no me deja escribir.");
      fix = "Cerrá ese programa y volvé a intentar.";
      break;
    case "shape":
      cause.append(el("b", undefined, shapeText(e.what)), " Por eso no lo toqué.");
      fix = "Si hace falta, quitá a mano los grupos de hooks que usan --ao-control-hook y volvé a intentar.";
      break;
    default:
      if (half) {
        cause.append(el("b", undefined, "No pude terminar de activar ni volver settings.json a como estaba."));
        fix = "Quitá a mano los grupos de hooks que usan --ao-control-hook y volvé a intentar.";
        break;
      }
      // `KEEPS_CHANGING` in optin.rs.
      if (e.what === "keeps changing") {
        cause.append(el("b", undefined, "Otro programa está cambiando settings.json"), " y no quise pisar lo que escribe.");
        fix = "Esperá a que termine y volvé a intentar.";
        break;
      }
      cause.append(el("b", undefined, "No pude escribir en settings.json"), ` (${e.what}).`);
      fix = "Revisá que el archivo y su carpeta se puedan escribir y volvé a intentar.";
  }
  dialog.append(
    cause,
    el(
      "p",
      undefined,
      half
        ? "El archivo todavía tiene los hooks de Agent Office."
        : e.kind === "io" && e.what === "keeps changing"
        ? "Tu archivo quedó como lo dejó el otro programa."
        : op === "enable"
        ? "Tu archivo quedó exactamente igual que antes y no se creó ningún backup."
        : "Tu archivo quedó exactamente igual que antes.",
    ),
    el("p", undefined, fix),
  );
  const close = button("Cerrar", "close", "plain", true);
  actions.append(close, button("Reintentar", "retry", "primary"));
  dialog.append(actions);
  return (await run(dialog, "close", close)) === "retry" ? "retry" : "close";
}
