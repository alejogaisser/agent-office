import { getOptionsStatus, onOptionsChanged } from "./ipc";
import type { ControlUi } from "./control"; // S13
import type { OptionsStatus } from "./types";
import { el, mod, type Mod } from "./ui-kit"; // v3: every card is a module.
import { ATMOSPHERE_IDS, getAtmosphere, setAtmosphere, type AtmosphereId } from "./atmosphere"; // F9
import { getDrag, getMotion, getWheel, setDrag, setMotion, setWheel, type DragAction, type MotionPrefs, type WheelAction } from "./motion-prefs"; // F10a, ADR 0058

/** A fetch younger than this is reused when the tab is drawn again. */
const FRESH_MS = 2000;
const FOLLOW_UP_MS = 250;
const DEFAULT_LOG_PATH = "%LOCALAPPDATA%\\agent-office\\usage.log";

const pad = (n: number): string => String(n).padStart(2, "0");

/** Local HH:MM:SS, padded by hand so the shape never depends on the locale. */
export function hhmmss(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Local DD/MM/AAAA HH:MM. */
export function dayTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const TAB_LABEL: Record<string, string> = { ahora: "Ahora", consumo: "Consumo", sesion: "Sesión", opciones: "Opciones" };
const REASON_WORD: Record<string, string> = { permission: "Permiso", question: "Pregunta", finished: "Terminó" };
const ACT_LABEL: Record<string, string> = {
  card: "tarjeta",
  pill: "píldora",
  marker: "marcador",
  "goto-claude": "Ir a Claude",
  answer: "respuesta",
  approve: "aprobación",
  reject: "rechazo",
};

/** Last 4 letters or digits of a session id: enough to tell sessions apart, no more. */
function shortId(id: string | undefined): string | null {
  if (!id || id === "-") return null;
  const t = id.replace(/[^A-Za-z0-9]/g, "").slice(-4);
  return t === "" ? null : `s-${t}`;
}

/**
 * One mark of the usage log (`<ms> <kind> [key=value ...]`, already without content) as
 * «HH:MM:SS · tipo · s-xxxx». A line that does not parse gives null.
 */
export function formatMark(line: string): string | null {
  const parts = line.trim().split(" ");
  const at = Number(parts[0]);
  const kind = parts[1];
  if (!Number.isFinite(at) || !kind) return null;
  const rest = parts.slice(2);
  const kv = (key: string): string | undefined => rest.find((p) => p.startsWith(`${key}=`))?.slice(key.length + 1);
  let what: string;
  let sid: string | null = shortId(kv("s"));
  switch (kind) {
    case "focus":
      what = rest[0] === "start" ? "foco al abrir" : "foco";
      break;
    case "blur":
      what = "perdió el foco";
      break;
    case "minimize":
      what = "minimizada";
      break;
    case "close":
      what = "cerrada";
      break;
    case "notify": {
      const n = Number(kv("n") ?? "0");
      const reason = kv("reason") ?? "";
      what = reason === "mixed" ? `aviso de ${n} sesiones` : `aviso de ${REASON_WORD[reason] ?? "sesión"}`;
      // one id only: with several there is no single session to name
      if (n !== 1) sid = null;
      break;
    }
    case "notify-click":
      what = "clic en un aviso";
      break;
    case "act": {
      const a = rest[0] ?? "";
      if (a === "tab") {
        what = `pestaña ${TAB_LABEL[kv("tab") ?? ""] ?? ""}`.trim();
      } else if (ACT_LABEL[a]) {
        what = ACT_LABEL[a];
      } else {
        return null;
      }
      break;
    }
    case "alert":
      what = kv("via") === "panel" ? "alerta de límite (panel)" : "alerta de límite (aviso)";
      break;
    default:
      return null;
  }
  return `${hhmmss(at)} · ${what}${sid ? ` · ${sid}` : ""}`;
}

type Life = "active" | "low" | "stopped";

/** First Windows (the effects are off), then `ambientFps` 0, else active up to N fps. */
export function lifeState(reduced: boolean, fps: number): { life: Life; text: string } {
  if (reduced) return { life: "stopped", text: "detenida: Windows tiene apagados los efectos de animación" };
  if (fps <= 0) return { life: "low", text: "en bajo consumo (ambientFps en 0)" };
  return { life: "active", text: `activa, hasta ${fps} fps` };
}

/** Pestaña «Opciones»: read-only cards, plus the opt-in control and the sky theme (F9). */
export class OptionsTab {
  private status: OptionsStatus | null = null;
  private stamp = 0;
  private stale = true;
  private inflight = false;
  private failed = false;
  private fetchedAt = 0;
  private marksOpen = false;
  private reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  constructor(
    private invalidate: () => void,
    private control: ControlUi,
  ) {
    this.reduced.addEventListener("change", () => this.markStale());
    void onOptionsChanged(() => this.markStale()).catch(() => {});
  }

  /** The window came back, Windows changed or a notice was (not) delivered: ask again. */
  markStale(): void {
    this.stale = true;
    this.invalidate();
  }

  signature(): string {
    return [this.stamp, this.stale ? 1 : 0, this.reduced.matches ? 1 : 0, this.control.signature(), getAtmosphere(),
      JSON.stringify(getMotion()), getDrag(), getWheel()].join("|");
  }

  render(body: HTMLElement): void {
    this.fetchIfNeeded();
    body.append(
      el(
        "p",
        "ointro",
        "Por defecto Agent Office no escribe nada en tu configuración de Claude. Hay una opción, apagada por defecto, que te muestra qué hace antes de activarse. Las demás tarjetas solo informan, salvo el cielo, la animación, el arrastre y la rueda de Gráficos: los ajustes se cambian en config.json.",
      ),
      // S13: the one opt-in option; it does not depend on the S8 fetch.
      this.controlCard(),
    );
    const s = this.status;
    if (!s) {
      body.append(el("p", "phelp", this.failed ? "No pude leer el estado ahora. Se reintenta apenas vuelvas a la ventana." : "Cargando…"));
      return;
    }
    body.append(this.avisos(s), this.registro(s), this.graficos(s));
  }

  /** One request at a time; a fresh answer is reused, so drawing again never loops. */
  private fetchIfNeeded(): void {
    if (this.inflight) return;
    if (!this.stale && Date.now() - this.fetchedAt < FRESH_MS) return;
    this.load();
    // The tab mark is written right after the tab opens, so this first answer can be one mark
    // behind: ask once more shortly after. The follow-up never schedules another one.
    window.setTimeout(() => this.followUp(), FOLLOW_UP_MS);
  }

  private followUp(): void {
    if (this.inflight) {
      window.setTimeout(() => this.followUp(), FOLLOW_UP_MS);
      return;
    }
    this.load();
  }

  private load(): void {
    this.inflight = true;
    this.stale = false;
    getOptionsStatus()
      .then((s) => {
        this.status = s;
        this.failed = false;
      })
      .catch(() => {
        this.failed = true;
      })
      .finally(() => {
        this.fetchedAt = Date.now();
        this.inflight = false;
        this.stamp++;
        this.invalidate();
      });
  }

  /** S13: «Control desde Agent Office», with its state and the buttons to turn it on or off. */
  private controlCard(): HTMLElement {
    const st = this.control.status;
    const m = mod("Control desde Agent Office", { level: 3 });
    m.root.classList.add("ocard");
    m.root.dataset.optin = "control";
    const c = m.body;
    const parts = el("ul", "olist");
    parts.append(el("li", undefined, "Responder preguntas: disponible"), el("li", undefined, "Aprobar o rechazar permisos: disponible"));
    c.append(parts);
    const btn = (label: string, kind: "primary" | "danger" | "plain", fid: string, on: () => void): HTMLButtonElement => {
      const b = el("button", `obtn btn${kind === "primary" ? " btn--primary primary" : kind === "danger" ? " btn--danger danger" : ""}`, label);
      b.type = "button";
      b.dataset.fid = fid;
      b.addEventListener("click", on);
      return b;
    };
    const row = el("div", "orow");
    if (!st || st.state === "off") {
      const p = el("p");
      p.append("Contestás en Claude.");
      m.meta.replaceChildren(el("span", "otag chip", "Apagado"));
      c.append(p);
      if (st?.note === "state-without-hooks") {
        const n = el("p", "onote", "Los hooks de Agent Office ya no estaban en settings.json: el control quedó apagado.");
        n.setAttribute("role", "status");
        c.append(n);
      }
      row.append(btn("Activar control…", "primary", "optin:enable", () => void this.control.enableFlow()));
    } else {
      const down = st.state === "down";
      const p = el("p");
      const chip = el("span", "otag chip", down ? "Sin respuesta" : "Activo");
      chip.dataset.tone = down ? "alert" : "working";
      m.meta.replaceChildren(chip);
      p.append("Hooks en ", el("code", "opath", st.settingsPath), " y un canal local solo en esta PC (127.0.0.1).");
      c.append(p);
      if (down) {
        const w = el("p", "onote", "El canal con Claude no responde. Las preguntas se ven en solo lectura: contestá en Claude. Tu sesión no queda trabada.");
        w.setAttribute("role", "alert");
        c.append(w);
        row.append(btn("Reintentar canal", "plain", "optin:retry", () => void this.control.retry()));
      } else {
        c.append(
          el(
            "p",
            "ohelp",
            `Canal: funcionando. Si no contestás en ${st.timeoutSec} s, el hook se libera y Claude pregunta él (se cambia con controlTimeoutSeconds en config.json, entre 15 y 600 s). Con Agent Office cerrado, Claude pregunta como siempre.`,
          ),
        );
      }
      const info = el("p", "ohelp");
      if (st.hookExe) info.append("Hook: ", el("code", "opath", st.hookExe), ". ");
      info.append("Backup propio: ", el("code", "opath", st.backupPath), ".");
      c.append(info);
      if (st.hookExeMissing) {
        const m = el("p", "onote", "El ejecutable del hook ya no existe en esa ruta: deshacé el control o volvé a instalar Agent Office.");
        m.setAttribute("role", "alert");
        c.append(m);
      }
      row.append(btn("Deshacer control…", "danger", "optin:undo", () => void this.control.undoFlow()));
    }
    if (this.control.opNote) {
      const n = el("p", "onote", this.control.opNote);
      n.dataset.note = "control";
      n.setAttribute("role", "status");
      c.append(n);
    }
    c.append(row);
    return m.root;
  }

  private card(key: string, title: string, meta: string): Mod {
    const m = mod(title, { level: 3, meta });
    m.root.classList.add("ocard");
    m.root.dataset.card = key;
    return m;
  }

  private avisos(s: OptionsStatus): HTMLElement {
    const m = this.card("avisos", "Avisos de Windows", "Solo informa");
    const c = m.body;
    const on = (v: boolean): string => (v ? "prendido" : "apagado");
    const rows: { key: string; label: string; state: string; note?: string }[] = [
      { key: "permission", label: "Permiso", state: on(s.notify.permission) },
      { key: "question", label: "Pregunta", state: on(s.notify.question), note: "Claude ya avisa" },
      { key: "finished", label: "Terminó", state: on(s.notify.finished), note: "Claude ya avisa" },
      {
        key: "limit",
        label: "Límite de 5 h",
        state: s.alertThresholdPct === null ? "todavía no disponible en esta versión" : `prendido (umbral ${s.alertThresholdPct} %)`,
      },
    ];
    const ul = el("ul", "olist");
    for (const r of rows) {
      const li = el("li");
      li.dataset.motive = r.key;
      li.append(`${r.label}: `, el("b", "ostate", r.state));
      if (r.note) li.append(` (${r.note})`);
      ul.append(li);
    }
    c.append(
      ul,
      el(
        "p",
        "ohelp",
        "Los avisos solo muestran el título de la sesión y el motivo, nunca preguntas, rutas ni comandos. Windows puede guardarlos en su centro de notificaciones. Avisan siempre que la ventana no tenga el foco (minimizada, visible al costado o tapada); con el foco alcanza con el panel. Si la cerrás, Agent Office se cierra y no avisa. Se cambian en config.json. Esta tarjeta solo informa.",
      ),
    );
    if (s.lastDelivery && !s.lastDelivery.ok) {
      const note = el(
        "p",
        "onote",
        "Windows no entregó el último aviso (revisá Configuración > Sistema > Notificaciones). Igual lo ves en «Te esperan».",
      );
      note.dataset.note = "undelivered";
      note.setAttribute("role", "status");
      c.append(note);
    }
    return m.root;
  }

  private registro(s: OptionsStatus): HTMLElement {
    const m = this.card("registro", "Registro de uso (para medir si te sirve)", "");
    const c = m.body;
    const on = s.usage.enabled;
    const head = el("p");
    const state = el("span", "otag chip", on ? "Prendido" : "Apagado"); // codex: state keeps its text label.
    state.dataset.tone = on ? "done" : "quiet";
    m.meta.replaceChildren(state);
    head.append(
      on
        ? "Guarda solo hora, tipo y id de sesión: cuándo te avisó, cuándo tocaste un aviso, cuándo perdió o recuperó el foco la ventana y tus acciones (clics en tarjetas, píldoras o marcadores, cambio de pestaña, «Ir a Claude», respuestas). Nunca textos, rutas ni comandos. Pesa 2 MB como máximo."
        : "No se anota nada. Las notificaciones salen igual. Como no sé cuándo miraste por última vez, «nuevo» marca todo lo que hay.",
    );
    c.append(head);
    if (on) {
      const ref = el(
        "p",
        "oref",
        s.usage.newSince == null
          ? "Todavía no sé cuándo miraste por última vez: «nuevo» marca todo lo que hay."
          : `Referencia de «nuevo»: la última vez que miraste la app, a las ${hhmmss(s.usage.newSince)}. Se guarda en este registro y sobrevive al reinicio.`,
      );
      c.append(ref);
      if (s.usageFirstAt != null) c.append(el("p", "ofrom", `Hay marcas desde el ${dayTime(s.usageFirstAt)}.`));
    }
    const where = el("p", "ohelp");
    where.append("Archivo: ", el("code", "opath", s.usage.path ?? DEFAULT_LOG_PATH), ". Se apaga con ");
    where.append(el("code", undefined, "usageLog: false"), " en ", el("code", undefined, "config.json"), ".");
    c.append(where);
    if (on) {
      const d = el("details", "omarks");
      d.open = this.marksOpen;
      d.addEventListener("toggle", () => {
        this.marksOpen = d.open;
      });
      const marks = s.usageRecent.map(formatMark).filter((m): m is string => m !== null);
      d.append(el("summary", undefined, "Ver las últimas marcas"), el("pre", "mono", marks.join("\n") || "(todavía sin marcas)"));
      c.append(d);
    }
    return m.root;
  }

  private graficos(s: OptionsStatus): HTMLElement {
    const m = this.card("graficos", "Gráficos", "Seis ajustes");
    const c = m.body;
    const { life, text } = lifeState(this.reduced.matches, s.ambientFps);
    const ul = el("ul", "olist");
    const li = el("li");
    li.dataset.life = life;
    li.append("Vida en reposo: ", el("b", "ostate", text));
    // F9: the one setting here, kept on this computer (localStorage), never in config.json.
    const sky = el("li", "osky");
    sky.append("Cielo: ");
    const names: Record<AtmosphereId, string> = { dia: "Día", atardecer: "Atardecer" };
    const current = getAtmosphere();
    for (const id of ATMOSPHERE_IDS) {
      const b = el("button", "obtn btn", names[id]);
      b.type = "button";
      b.dataset.sky = id;
      b.dataset.fid = `sky:${id}`; // main.ts gives the focus back by it when the page is drawn again
      b.setAttribute("aria-pressed", String(id === current));
      b.addEventListener("click", () => {
        setAtmosphere(id);
        this.invalidate();
      });
      sky.append(b);
    }
    // F10a: three animation switches, also kept on this computer. Off stills the motion, never hides content.
    const motion = el("li", "omotion");
    motion.append("Animación: ");
    const reduced = this.reduced.matches;
    const prefs = getMotion();
    const switches: [keyof MotionPrefs, string][] = [["world", "Mundo vivo"], ["agents", "Personajes"], ["autoOrbit", "Giro automático"]];
    for (const [key, name] of switches) {
      const b = el("button", "obtn btn", name);
      b.type = "button";
      b.dataset.motion = key;
      b.dataset.fid = `motion:${key}`;
      b.setAttribute("aria-pressed", String(prefs[key]));
      if (reduced) b.setAttribute("aria-disabled", "true");
      b.addEventListener("click", () => {
        if (this.reduced.matches) return;
        setMotion({ [key]: !getMotion()[key] });
        this.invalidate();
      });
      motion.append(b);
    }
    if (reduced) motion.append(el("span", "omotion-note", "Windows tiene apagados los efectos de animación: los tres quedan quietos."));
    // ADR 0058: what dragging with the left button does; the right one does the other.
    const drag = el("li", "odrag");
    drag.append("Arrastrar: ");
    const actions: [DragAction, string][] = [["move", "Mover"], ["turn", "Girar"]];
    for (const [action, name] of actions) {
      const b = el("button", "obtn btn", name);
      b.type = "button";
      b.dataset.drag = action;
      b.dataset.fid = `drag:${action}`;
      b.setAttribute("aria-pressed", String(action === getDrag()));
      b.addEventListener("click", () => {
        setDrag(action);
        this.invalidate();
      });
      drag.append(b);
    }
    // for the mouse whose wheel looks like a touchpad
    const wheel = el("li", "owheel");
    wheel.append("Rueda y dos dedos: ");
    const readings: [WheelAction, string][] = [["auto", "Automático"], ["zoom", "Siempre acercar"]];
    for (const [action, name] of readings) {
      const b = el("button", "obtn btn", name);
      b.type = "button";
      b.dataset.wheel = action;
      b.dataset.fid = `wheel:${action}`;
      b.setAttribute("aria-pressed", String(action === getWheel()));
      b.addEventListener("click", () => {
        setWheel(action);
        this.invalidate();
      });
      wheel.append(b);
    }
    const turns = getDrag() === "turn", zooms = getWheel() === "zoom";
    ul.append(li, sky, motion, drag, wheel);
    c.append(
      ul,
      el(
        "p",
        "ohelp",
        "La vida en reposo (el agua que corre, las nubes que pasan, los faroles que titilan) solo corre con la ventana visible; minimizada no dibuja nada. Los traspasos y la cámara siguen a 60 fps. Con ambientFps: 0 la app vuelve al modo de bajo consumo. El cielo se cambia acá y se guarda en esta computadora; lo demás se cambia en config.json.",
      ),
      el(
        "p",
        "ohelp",
        "Mundo vivo: las islas flotan, las hojas se mecen, las cascadas caen y pasan nubes por debajo. Personajes: cada agente camina si trabaja, se sienta si espera y duerme si terminó. Giro automático: la cámara gira despacio sola tras 15 segundos sin tocarla; cualquier tecla o arrastre la frena. Apagados, todo queda quieto pero a la vista. Se guardan en esta computadora.",
      ),
      el(
        "p",
        "ohelp",
        `Cómo moverte por el mundo. Con el mouse: arrastrar ${turns ? "gira" : "mueve el mapa"}, arrastrar con el botón derecho (o con Mayús) ${turns ? "mueve el mapa" : "gira"} y la rueda acerca. En el touchpad: ${zooms ? "dos dedos hacia arriba o abajo acercan, de costado mueven," : "dos dedos mueven"} y pellizcar acerca. Si la rueda de tu mouse mueve el mapa en vez de acercar, elegí «Siempre acercar». Con el teclado, después de tocar el mundo: flechas o WASD mueven, Mayús y flechas giran, + y - acercan y alejan. Doble clic en una isla vuela hasta ella. Inicio, o doble clic en el cielo, vuelve a la vista general: después de moverla a mano, la cámara no vuelve sola. Arrastrar y la rueda se guardan en esta computadora.`,
      ),
    );
    return m.root;
  }
}
