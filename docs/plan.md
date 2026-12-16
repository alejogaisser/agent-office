<!-- software-team plan -->
# Agent Office · Fase 1 (v2): mundo voxel de islas flotantes + datos confiables

> **Resumen para leer primero**
> 1. La pantalla es solo el **mundo voxel**. Main es la isla central, con una torre-observatorio. Cada subagente real tiene su isla: aparece cuando lo lanzan y se apaga cuando termina. Todo está hecho de cubos con texturas propias de 16x16 píxeles, sin suavizado, con sol cálido, sombras duras, niebla y agua que brilla.
> 2. **Sin GUI arriba:** no hay barra, navegación, marca ni paneles. El mundo ocupa toda la ventana y la estrella es **la expansión**: cada agente que se lanza hace aparecer su isla bloque por bloque, y el puente se construye desde su padre. Solo hay un **bloque fijo en una esquina**, en letra Minecraft, con los timers (sesión y agente activo) y el uso (tokens y ventana de 5 h si se conoce). Hay además un engranaje chico para Opciones y un botón chico de historial.
> 3. **Selector de sesiones mínimo**, en una esquina y con el mismo estilo cuadriculado. Aparece solo si hay más de una sesión trabajando, o si hay alguna en **«pausa»**, cada una con **«Dar por terminada»**.
> 4. **Chat Story Mode dentro del mundo:** son cajas pasajeras que aparecen cuando un agente reporta y después se desvanecen. Muestran la cara voxel, el nombre y el texto que se escribe solo, y la cámara va a su isla. Los mensajes se arman con plantillas y números reales. Las preguntas y los permisos son diálogos con [Aprobar]/[Rechazar], que se quedan hasta que se decide. No hay panel de chat fijo.
> 5. Siguen todos los arreglos de datos de la versión anterior:
>    - las sesiones terminadas que parecían activas;
>    - «Dar por terminada», que se guarda entre reinicios;
>    - los subagentes en segundo plano, que se daban por terminados al arrancar;
>    - las etapas, que se cierran con el turno;
>    - el «Inicio» real.
> 6. Hay dos carriles. **Claude** hace los datos, el contrato de eventos, el simulador y el fixture. **Codex** hace la escena voxel, la barra, el chat y las capturas. Codex empieza enseguida contra un fixture, sin esperar al core. No se hace merge a `main`.

Los IDs de AC son `F1-AC<n>` (carril Claude), `V-AC<n>` (carril Codex) y `J-AC<n>` (conjuntos). La UI va en español rioplatense. El handoff para Codex está en el **Anexo A**, al final.

## Handoff

### Goal
Reemplazar el centro de control por un único visor voxel de islas flotantes a pantalla completa, sin GUI arriba. Lo protagoniza la expansión del archipiélago a medida que se lanzan agentes. Lleva un bloque en una esquina con timers y uso, un selector de sesiones mínimo y cajas de chat Story Mode pasajeras. Todo se alimenta solo por datos reales y confiables. Se conservan las aprobaciones (control S13/S14), el historial (como chat), el detalle de consumo y Opciones.

### Context
**Lo que se conserva de la versión anterior.** La evidencia se leyó en solo lectura el 2026-12-16.
- **Sesiones falsamente activas.**
  - La app de escritorio mantiene vivo un proceso por cada sesión reciente: hay 5 entradas `claude-desktop` en `~/.claude/sessions/`, con `startedAt` dentro de 11 min. Por eso el cierre por proceso de `lifecycle` (`office.rs:1401-1411`) nunca se dispara.
  - Al reabrir una sesión, la app agrega 7 líneas sin `timestamp` después del último `end_turn` (`b02e05e5…jsonl:403-409`). Eso sube el mtime, y el mtime se toma como actividad: `reg_in_use` (`office.rs:1018`), `last_seen` (`687-693`) y `next_deadline_ms` (`1521`).
  - «Terminó» mantiene la sesión hasta 240 min y la redescubre en cada escaneo (`557-569`, `1073`, `1097`).
  - «Inicio» usa el arranque en caliente (`744-747`).
- **Etapas que nunca terminan.** `mcp__ccd_turn__update_plan` vive dentro de un turno y nada reacciona cuando el turno termina (`tasks.rs:145-184`). En `b02e05e5`, el `end_turn` (línea 400) llega con la etapa 7 todavía en curso.
- **Subagente en segundo plano que figura «terminado» al nacer.**
  - Claude Code puede pasar un agente a segundo plano sin poner `run_in_background`. Hay evidencia en la sesión `4980a1b9`, agente `ac9c3096…`: el meta dice `"requestShape":"background"` y el resultado dice «Async agent launched successfully…».
  - El core solo mira el input (`line.rs:743`). Mete el resultado en `results` (`office.rs:371-374`) y `resolve` lo marca Done. Done es pegajoso (`393-394`, `reducer.rs:145-162`).
  - Además, `timeline_event` toma ese resultado como un informe (`office.rs:226-245`). En el mundo nuevo, eso sería un paquete de vuelta falso.

**Qué eventos reales mueven cada tramo.** Ya existen en `Delta` (`model.rs:253-319`).
- **Delegar (padre → isla):**
  - `Delta.handoffs[kind="spawn"]` (`office.rs:887-896`), que se emite cuando aparece el transcript del sub;
  - `Delta.spawned`.
  - El padre es `parent_id`: o `main`, o un subagente si fue él quien lanzó al otro. Eso se ve en `rec.owner` en `resolve` (`office.rs:386-389`) y en `spawnDepth` del meta. **El tramo sub→sub es real cuando un subagente usa `Agent`.**
- **Devolver (isla → padre):**
  - `Delta.reports` (`ReportEvent`, `office.rs:910-919`) cuando llega el informe: el resultado en primer plano (`226-245`) o el `SubagentHandback` en segundo plano (`246-270`);
  - `Delta.handoffs[kind="return"]` (`847-859`) cuando el agente pasa a Done.
- **Segundo plano:** el «Async agent launched» **no** es una devolución. Lo corrige el paso A8.
- **No existe en los datos reales:** los relevos entre hermanos (como el Builder→Review del lab) ni los «mensajes» entre agentes. Solo están en el fixture, con `fixtureOnly`.

**UI de hoy.**
- `dashboard.ts`, `topbar.ts`, `cards/*`, `sidebar.ts` y `timeline.ts` (UI) arman el tablero de tarjetas y salen.
- `panel.ts`, `control.ts` y `perm-card.ts` tienen la lógica de esperas y aprobaciones (S13/S14), que se conserva.
- `usage-panel.ts` (5 h, ranking) usa `renderCostSummary` de `flow-panel.ts`.
- `scene/**` es la oficina wireframe, que Codex reemplaza.

**Coordinación.**
- Se coordina por la nota de Obsidian `C:\Users\ASUS\OneDrive\Desktop\Alejo Gaisser\Proyectos\Agent Office\Coordinación Claude-Codex.md`: entradas fechadas, sin borrar nada, reglas 9-11.
- Codex trabaja en `C:\dev\agent-office-graphics`.
- Los merges locales están autorizados. Push y `main`, no.

**Memoria.**
- ADR 0002/0003: el core calcula a partir de transcripts.
- ADR 0004/0008: presupuestos y render a demanda.
- ADR 0005: sin red.
- ADR 0007/0010: la espera vive en el core.
- ADR 0015-0017: control.
- ADR 0019: fuentes de etapas.
- ADR 0020 y la regla «sin texturas» quedan **reemplazadas en lo visual** por decisión del usuario (texturas pixel propias). Lo registra el ADR de Codex.
- Lecciones: foco por `data-fid`, contadores de debug acumulativos, `--hold`, la clase «Tauri Window».

### Constraints
- Solo lectura sobre `~/.claude`. Sin red, sin `*.key`. Solo se escribe `dismissed.json`, en la carpeta del usage log, con ids y números.
- El chat **nunca** muestra texto copiado de transcripts. La única excepción es lo que ya se muestra hoy para decidir una espera (`waitDetail`: la pregunta, las opciones, el comando). Los mensajes son plantillas con números reales. Nada de eso va a logs, avisos ni `usage.log`.
- ADR 0001: sin frameworks ni dependencias npm o cargo nuevas. Three.js ya está. La fuente y las texturas van guardadas en el repo, sin CDN.
- Los campos nuevos del core son aditivos (`serde(default)`, `skip_serializing_if`). Los tests existentes no se modifican.
- Presupuestos:
  - CPU ≤3,0 % visible con el ambient por defecto, ≤1,0 % trabajando y ≤0,3 % en reposo con `ambientFps:0`, ≤0,3 % minimizada;
  - ≤500 MB privados y ≤40 MB de host;
  - **≤150 draw calls por frame, contando la pasada de sombras**;
  - armar el mundo en ≤150 ms con 12 islas;
  - render a demanda (método S17, `scripts/measure-resources.ps1`).
- Accesibilidad: todo se usa con teclado, con foco visible, ARIA en la barra y el chat, restauración de foco por `data-fid`, y con movimiento reducido no hay animaciones ni texto que se escribe solo. `check-tokens` sigue en verde, actualizado para la fuente pixel y la paleta del mundo.

### Files to touch
**Carril Claude** (rama `fase1-ui-limpia`, `C:\dev\agent-office`):
- **Core (9):**
  - modificar `crates/office-core/src/{model,tasks,office,lib}.rs`;
  - crear `src/dismiss.rs` y `src/story.rs`;
  - modificar `src/bin/office-dump.rs`: agregar `--story`, y que `--usage-dir` lea `dismissed.json`;
  - crear `tests/fase1.rs` y `tests/story.rs`.
- **Host (3):** `src-tauri/src/{worker,commands,lib}.rs`, con `dismiss_session` y `get_story`.
- **UI (10):**
  - modificar `ui/src/{types,ipc,store,view-models,main,panel}.ts`;
  - crear `ui/src/world-api.ts`, la interfaz que implementa Codex;
  - crear `ui/src/story-feed.ts`;
  - crear `ui/src/dev/fixture.ts` y `ui/src/dev/islas.ndjson`.
- **UI que se borra (12):** `ui/src/{dashboard,topbar,sidebar,stale,timeline}.ts` y `ui/src/cards/*.ts` (7).
- **Otros (2):** `scripts/simulate.mjs` (escenario `islas`) y `README.md`.

**Carril Codex** (rama nueva `voxel-islas`, sacada de `fase1-ui-limpia` en el hash del paso C0, en `C:\dev\agent-office-graphics`):
- `ui/index.html`, `ui/src/styles.css`, `ui/src/tokens.json`, `ui/src/theme.ts`;
- `ui/src/scene/**`: se reemplaza y se borra lo que no se use;
- crear `ui/src/{hud,chat,portraits}.ts`;
- `ui/src/fonts/`: la fuente y `OFL.txt`;
- `ui/src/debug.ts`, y `ui/src/usage-panel.ts` y `ui/src/options.ts` solo en DOM y clases;
- `scripts/check-tokens.mjs` y, si hace falta, `scripts/capture-window.ps1`;
- crear `docs/decisions/0026-voxel-islands-visual.md`, y cambiar la línea Status de 0020.

**No se comparte ningún archivo.** `main.ts`, `view-models.ts`, `world-api.ts`, `types.ts`, `ipc.ts`, `panel.ts`, `control.ts` y `perm-card.ts` son de Claude. Si un carril necesita un cambio en un archivo del otro, lo pide en la nota.

### Out of scope
- Merge a `main` o push.
- Tramos entre hermanos en sesiones reales.
- Texto libre en el chat (resúmenes de informes, prompts).
- Cambiar `finishedMaxMinutes`.
- Borrar `get_session_flow` y `flow-panel.ts`, que se siguen usando para los costos del consumo.
- Assets de Minecraft o con licencia dudosa.
- Postproceso pixelado.
- Sonido.
- Inicio por turno de Main.
- Lo que se haya construido del diseño de tarjetas anterior se descarta.

### Acceptance criteria
**Preparación:**
- **R** = `node scripts/simulate.mjs --root $tmp --scenario islas --hold`. Imprime `PHASE n` y `EXPECT …`.
- La app corre con `AGENT_OFFICE_CLAUDE_DIR=$tmp` y `AGENT_OFFICE_USAGE_DIR=$u`.
- **D** = `cargo run -p office-core --bin office-dump -- --once --claude-dir $tmp --usage-dir $u`.
- **F** = `npm --prefix ui run dev`, y abrir `http://localhost:5173/?fixture=islas` en Edge.
- Nunca se usa el `~/.claude` real.

**Carril Claude**
- **F1-AC1 Build y tests**
  - Comprobar: `cargo test -p office-core`; `cargo test -p agent-office --lib`; `npm --prefix ui run build`; `node scripts/check-tokens.mjs`; `git diff --name-only --diff-filter=MD main -- crates/office-core/tests`.
  - Pasa: todos salen con código 0 y el diff no imprime nada.
- **F1-AC2 Tests nuevos**
  - Comprobar: `cargo test -p office-core --test fase1 --test story -- --list`, y después correrlos.
  - Pasa: están todos los de A7 y A10 (≥34) y todos pasan.
- **F1-AC3 Reabrir no revive**
  - Comprobar: R con `--with-resume`, y D.
  - Pasa: «Sim Reanudada» tiene `lastActivityAt` = `EXPECT resume-end` (±1 s) y `stale:"quiet"`, y `startedAt` ≤ su primer evento (distinto del `startedAt` del registro).
- **F1-AC4 «Dar por terminada» persiste**
  - Comprobar, en orden: en la app, «Dar por terminada» sobre «Sim Pausa»; D; leer `$u/dismissed.json`; reiniciar la app; después correr `--revive 60` y `--revive-meta 60`.
  - Pasa:
    - desaparece de la barra y del mundo en ≤1 s;
    - D no la lista;
    - el JSON tiene solo `v`, `sessions`, `<id>`, `at` y `mark`, y todos son números;
    - después del reinicio sigue oculta;
    - con `CHECK revive` vuelve en ≤5 s y su entrada se borra;
    - con `--revive-meta` (solo líneas sin hora) sigue oculta.
- **F1-AC5 Camino de error**
  - Comprobar: los tests `dismiss_refuses_working_question_permission` y `dismiss_unknown_id_not_found`; en la UI, «Dar por terminada» mientras `--revive` escribe.
  - Pasa: devuelve `Busy` o `NotFound` sin escribir el archivo; la sesión vuelve a la barra; el chat dice «No se pudo dar por terminada: volvió a trabajar.».
- **F1-AC6 Segundo plano automático**
  - Comprobar: R; D a los 5 s de `EXPECT bg-start` y a los 5 s de `EXPECT bg-end`; `office-dump --story <sid>`.
  - Pasa:
    - el Coder trabaja en el primer D (nunca `done`) y está `done` en el segundo;
    - la sesión no muestra «Terminó» mientras el Coder trabaja;
    - no hay `handback` ni `report` en `bg-start`;
    - hay exactamente 1 `handback` del Coder en `bg-end`.
- **F1-AC7 Etapas cerradas por el turno**
  - Comprobar: R y D en `PHASE 6`.
  - Pasa:
    - `tasks.closedAt` = `EXPECT turn-end`;
    - la etapa 4 sigue `in_progress` (sin inventar);
    - los ítems 1-3 tienen `startedAt` y `completedAt` = `EXPECT step<i>` (±1 s);
    - `worldModel(...).stage` = «Sin cerrar · 3 de 4».
- **F1-AC8 Historia de eventos**
  - Comprobar: R hasta `PHASE 6`; `office-dump --story <sid>` dos veces, en procesos distintos; reiniciar la app y abrir Historial.
  - Pasa:
    - aparecen en este orden: `delegated` Main→architect; `handback` architect con `workedMs` = `EXPECT arch-worked` (±1 s); `delegated` Main→coder; `delegated` coder→tester; `milestone` coder con `countedTokens` 100000; `handback` tester→coder; `handback` coder→main; `question`; `turnEnded` con `sessionElapsedMs` = `EXPECT session-elapsed` (±1 s);
    - los `seq` son crecientes;
    - las dos salidas son idénticas;
    - después del reinicio, el Historial muestra las mismas líneas;
    - `rg "SUBJ-|Plan the change|simulated"` sobre la salida da 0 resultados.
- **F1-AC9 Eventos en vivo**
  - Comprobar: `office-dump --follow` durante R.
  - Pasa: cada evento de AC8 aparece una sola vez en `Delta.story`, a ≤3 s de su `EXPECT`. El primer vistazo de una sesión (snapshot) no emite historia.
- **F1-AC10 Fixture reproducible**
  - Comprobar: F.
  - Pasa:
    - reproduce el mismo guion que R, incluidos el segundo plano, sub→sub y los tramos hermanos `fixtureOnly`, en ≤120 s;
    - con `&loop=1` se repite en bucle;
    - en el build de producción no queda: `rg -c "islas.ndjson|fixtureOnly" ui/dist` da 0.
- **F1-AC11 Contrato estable**
  - Comprobar: `npm --prefix ui run build` con el stub `ui/src/scene/index.ts` del paso C0.
  - Pasa: `world-api.ts` y `view-models.ts` exportan exactamente las firmas de la sección «Contrato» y `tsc` pasa. Cualquier cambio posterior lleva hash nuevo y una entrada en la nota.
- **F1-AC12 Privacidad**
  - Comprobar: R, 3 min de uso y una «Dar por terminada»; `Get-FileHash` recursivo de `$tmp` antes y después; `rg "SUBJ-|Sim " $u`.
  - Pasa: los hashes no cambian, no hay archivos nuevos en `$tmp` y hay 0 resultados en `$u`.
- **F1-AC13 Docs**
  - Comprobar: `rg -n "Dar por terminada|dismissed.json|islas|chat" README.md`.
  - Pasa: hay ≥4 resultados, y las secciones Interface, Data access y Config están al día.

**Carril Codex:** V-AC1 a V-AC16, en el Anexo A.

**Conjuntos** (después del merge local de `voxel-islas` en `fase1-ui-limpia`):
- **J-AC1 Aprobaciones desde el chat**
  - Comprobar: control activado con un `AGENT_OFFICE_SETTINGS_PATH` temporal; `perm --tool bash` (Aprobar y Rechazar), `perm --tool bash --sub`, `control --step a`, `perm --tool huge`.
  - Pasa:
    - `MATCH allow|deny`, `HOOK-END exit=0` y `MATCH answers-a true`;
    - `huge` queda en solo lectura con «Ir a Claude»;
    - «Decidir en Claude» y la cuenta regresiva funcionan;
    - el diálogo de la pregunta se abre solo.
- **J-AC2 Presupuestos y build:** V-AC12 y F1-AC1 se repiten sobre la rama unida.
- **J-AC3 Capturas:** el usuario aprueba las 4 capturas de V-AC13.

## Design decisions and trade-offs
**Arquitectura.**
- El core produce `SessionView`, los agentes y `Delta`, como hoy.
- Además, el core lleva un registro de **eventos de historia** por sesión (`StoryLog`, un anillo de 200).
  - Se arma desde `on_event`, así que después de un reinicio se reconstruye igual desde los transcripts, como la timeline.
  - Va en vivo en `Delta.story` y como historia en `get_story`.
- Claude convierte eso en modelos (`view-models.ts`) y en textos de chat con plantillas.
- Codex dibuja `WorldModel`, los relevos, la barra y el chat. La escena no parsea nada.
- Rechazado: armar la historia en la UI (no hay tests de TS y se pierde al reiniciar) y reusar la timeline (trae texto de transcripts y comandos).

**Hitos de consumo.** Se miden por agente sobre los tokens contados (`countedTenths/10`): 50 k, 100 k, 250 k, 500 k, 1 M y después cada 1 M. Se detectan en `ingest` comparando antes y después de cada `AssistantMsg`, con el ts de ese mensaje.

**Permisos.** No tienen línea en el transcript: vienen del registro. El diálogo sale de `SessionView.wait` + `ControlUi` (`control.ts:204`), como hoy. La línea «Claude pidió permiso» la agrega la UI en vivo y no se guarda.

**Lo que sobrevive de la versión anterior (core):**
- `content_at` como última señal de vida;
- el rechazo después de leer, con la nota en `rejected`;
- `startedAt` = el menor entre el registro y el primer evento;
- `Dismissals` (oculta mientras `last_seen ≤ mark`, fuera de snapshot, deltas, `current_waits`, `waiting_for_user`, `pending_questions` y `any_working`);
- las épocas de la lista de etapas y su cierre con el turno;
- el segundo plano detectado por el input, el texto del resultado o `requestShape`.

**Límite de la escena.**
- Codex implementa `createWorld(canvas, overlay): WorldApi` en `ui/src/scene/index.ts`, `createHud` en `hud.ts` y `createChat` en `chat.ts`. `main.ts` solo usa esas interfaces.
- `panel.ts` (de Claude) deja de dibujar tarjetas. Pasa a dibujar **solo las opciones** de una espera dentro del host que le da el chat (`renderChoices(host, sessionId)`), reutilizando `control.ts` y `perm-card.ts` sin tocar su lógica.
- Rechazado: portar el control a `chat.ts`, porque pone en riesgo S13/S14.

**Fixture antes del core.**
- En C0, Claude escribe a mano `islas.ndjson`, siguiendo el contrato: una línea por mensaje (`{"t":ms_relativo,"snapshot"|"delta":…}`).
- `ipc.ts` usa un backend falso con import dinámico solo cuando están `import.meta.env.DEV` y `?fixture=`.
- Cuando el core está listo, se regraba desde `office-dump --follow` sobre R, y los tramos `fixtureOnly` se agregan a mano.

**Fuente.**
- Monocraft (OFL 1.1, © 2022 Idrees Hassan) es la recomendada. Press Start 2P (OFL 1.1, nombre reservado «Press Start 2P») queda de alternativa.
- Se guarda el woff2 junto con `OFL.txt`, y hay que comprobar que tenga `áéíóúñ¿¡«»·`.
- Fuentes: [OFL de Monocraft](https://www.gameserverkings.com/fonts/monocraft/OFL.txt), [itch.io de Monocraft](https://idreesinc.itch.io/monocraft), [Press Start 2P en Fontsource](https://fontsource.org/fonts/press-start-2p/about), [Google Fonts](https://fonts.google.com/specimen/Press+Start+2P/about), [OFL](https://openfontlicense.org/why-use-the-ofl/).
- La versión y el nombre reservado se verifican en el `OFL.txt` que se descargue: las fuentes de terceros no coinciden.

**Texturas.** Las dibuja Codex, en 16x16, como datos (`DataTexture`) o como un atlas PNG propio, con la nota «original, sin derivar de Minecraft».

**Sesión por defecto.** Primero la que trabaja, después la que espera, y si no, la de `lastActivityAt` más reciente. No cambia sola: el casillero late.

### Contrato (los dos carriles programan contra esto)
```ts
// types.ts (espejo de crates/office-core/src/story.rs)
export type StoryKind =
  | { kind: "delegated"; fromAgentId: string; toAgentId: string | null; toRole: string }   // ts del tool_use Agent/Task
  | { kind: "handback"; fromAgentId: string; toAgentId: string; workedMs: number | null }  // informe recibido (resultado 1er plano o SubagentHandback)
  | { kind: "milestone"; agentId: string; countedTokens: number; elapsedMs: number }
  | { kind: "turnEnded"; sessionElapsedMs: number }                                        // fin de turno de Main
  | { kind: "question"; agentId: string }                                                  // tool_use AskUserQuestion
  | { kind: "limit"; agentId: string; resetsAt: number | null }
  | { kind: "error"; agentId: string }
  | { kind: "compact"; agentId: string };
export type StoryEvent = { sessionId: string; seq: number; atMs: number; fixtureOnly?: boolean } & StoryKind;
export interface StoryView { entries: StoryEvent[]; partial: boolean }
// Delta suma story?: StoryEvent[] (solo en vivo; nunca en el primer vistazo). SessionView suma storyRev?: number.
// Sin cambios: Delta.handoffs (spawn|return), Delta.reports, Delta.spawned, AgentView.parentId/spawnDepth/role.key.

// view-models.ts
export type Mark = "work" | "wait" | "done";
export interface IslandModel { agentId: string; parentId: string | null; roleKey: string; name: string; mark: Mark;
  statusText: string; timeText: string; tokensText: string; startedAt: number }
export interface WorldModel { sessionId: string; title: string; elapsedText: string; stage: string | null;
  main: IslandModel; islands: IslandModel[]; archived: number; activeAgentId: string | null }
export interface HotbarSlot { sessionId: string; title: string; working: boolean; waiting: boolean; elapsedText: string; selected: boolean }
export interface HotbarModel { visible: boolean; active: HotbarSlot[]; paused: { sessionId: string; title: string; meta: string }[] } // visible = active.length > 1 || paused.length > 0
export interface CornerModel { sessionText: string; activeText: string | null; tokensText: string; windowText: string | null } // «Sesión 1 h 12 m» · «Coder 17 m» · «412k tokens» · «5 h: 38 % · se libera 18:40» (null si la cuota no se conoce)
export interface ChatLine { key: string; sessionId: string; speakerAgentId: string; roleKey: string; speaker: string; text: string; time: string; live: boolean }
export interface WaitDialog { sessionId: string; speakerAgentId: string; roleKey: string; speaker: string; kind: "question" | "permission"; text: string }
export function worldModel(s: SessionView, now: number): WorldModel
export function hotbarModel(all: SessionView[], selectedId: string | null, now: number): HotbarModel
export function chatLine(ev: StoryEvent, s: SessionView): ChatLine
export function cornerModel(s: SessionView | null, quota: QuotaSnapshot | null, now: number): CornerModel
export function waitDialog(s: SessionView, control: ControlUi): WaitDialog | null

// world-api.ts (lo implementa Codex en scene/index.ts, hud.ts y chat.ts)
export interface WorldApi {
  setWorld(m: WorldModel | null): void;
  relay(ev: { kind: "spawn" | "return" | "report"; fromAgentId: string; toAgentId: string; atMs: number; fixtureOnly?: boolean }): void;
  focus(agentId: string | null): void;
  setAmbient(fps: number, on: boolean): void; setMinimized(m: boolean): void; requestRender(): void; resize(): void;
  debug(): { calls: number; voxels: number; islands: number; packets: number; pulses: number; expansions: number; frames: number; fit: string; buildMs: number };
}
// relay("spawn") hacia una isla recién llegada en setWorld dispara la expansión: la isla se arma bloque por bloque y el puente crece desde el padre.
export interface HudApi { render(corner: CornerModel, bar: HotbarModel, h: { onSelect(id: string): void; onDismiss(id: string): void; onConsumo(): void; onOptions(): void; onHistory(): void }): void } // bloque de esquina + selector mínimo + engranaje + botón de historial
export interface ChatApi { say(line: ChatLine): void; setHistory(lines: ChatLine[]): void; toggleHistory(open?: boolean): void; setWait(d: WaitDialog | null, choices: (host: HTMLElement) => void): void; onSpeaker(cb: (agentId: string) => void): void } // say = caja pasajera (se desvanece); la espera se queda; historial oculto por defecto
```
**Plantillas de `chatLine`.** El nombre de Main se muestra como «Claude». El de cualquier otro agente es su `role.label`.

| Evento | Texto |
|---|---|
| `delegated` | «{from}: {to}, te toca.» |
| `handback` | «{from}: Listo, lo entregué. Trabajé {dur}.» |
| `milestone` | «{agent}: Llevo {k} tokens y {dur}.» |
| `turnEnded` | «Claude: Terminé mi turno. La sesión lleva {dur}.» |
| `question` | «Claude: Tengo una pregunta.» |
| `limit` | «{agent}: Choqué con el límite de 5 h. Se libera {hh:mm}.» |
| `error` | «{agent}: Tuve un error de API.» |
| `compact` | «{agent}: Compacté el contexto.» |

## Risks and edge cases
- **Draw calls con sombras.**
  - Usar un `InstancedMesh` por material de atlas (1 o 2 en total, no por isla).
  - Usar sombra direccional con `shadowMap.autoUpdate=false` y `needsUpdate` solo al rearmar.
  - Si se pasa de 150, fusionar todo en una sola malla instanciada.
- **CPU.** El agua y los paquetes se mueven solo en los frames de ambient. Con `ambientFps:0` o movimiento reducido, todo queda quieto y los paquetes saltan al destino con un solo render.
- **Licencias.**
  - La OFL obliga a distribuir la licencia junto a la fuente. Un derivado no puede usar el nombre reservado.
  - Las texturas tienen que ser propias. Riesgo: que se parezcan píxel a píxel a las de Minecraft; no hay que copiar.
  - `check-tokens` hoy no contempla `@font-face`. Codex agrega una regla que lo permite solo con una `url()` a `ui/src/fonts/`.
- **Paleta.** El pasto verde y los faroles cálidos no pueden confundirse con los estados. El rojo de acento queda solo para estados: el latido y el «!» de espera.
- **Etiquetas.** Son DOM encima del canvas, en px enteros. Se reposicionan al mover la cámara y con cada delta, nunca por frame.
- **Rol desconocido.** Un sub sin `.meta.json` todavía (`role.key` desconocido) muestra una isla genérica, que se rearma cuando llega su rol.
- **Muchos terminados.** Los que pasan `max_done_shown` (`config.rs:103`) quedan como `archived` en el cartel de Main.
- **Fixture desactualizado.** Si el contrato cambia, F1-AC10 y F1-AC11 lo detectan y Claude lo regraba.
- **Segundo plano.** El arreglo también tiene que saltear el falso informe en `timeline_event` (`office.rs:226-245`); si no, aparece un `handback` al nacer. Lo cubre F1-AC6.
- **`last_seen` nuevo.** Puede sacar antes una sesión callada, por ejemplo durante un Bash largo; el registro `busy` la protege. Si falla un test viejo, hay que avisar, no editarlo.

## Ordered steps
**C0 (Claude, va primero y desbloquea a Codex).**
- Agregar a `types.ts` `StoryEvent`, `storyRev` y los campos de tareas.
- En `view-models.ts`, el contrato implementado sobre los campos que ya existen. Agregar `world-api.ts`.
- Un stub de `scene/index.ts` cuyo `createWorld` no hace nada, para que el contrato compile.
- `dev/fixture.ts` y `dev/islas.ndjson` escritos a mano con el guion de D1, más el cambio en `ipc.ts`.
- `view-models.ts` deja de importar de `scene/`.
- Hacer commit y publicar «C0 contrato <hash>» en la nota.

**A. Core (Claude, en paralelo con Codex)**
- A1. `model.rs`:
  - `TaskItemView.started_at/completed_at` y `TaskListView.started_at/closed_at` (`Option<i64>`);
  - `SessionView.story_rev: u64`;
  - `Delta.story: Vec<StoryEvent>` (`serde(default, skip_serializing_if = "Vec::is_empty")`).
- A2. `tasks.rs`:
  - `turn_ended(ts)`, épocas, tiempos por transición, copia de tiempos por `subject` al reemplazar la lista, y `closed_at` en `view()`;
  - `SubStep` suma `started_at` y `done_at`;
  - la firma de `view(&[SubStep])` no cambia.
- A3. `office.rs`, actividad:
  - `content_at` e `ingest(…, file_mtime)`: si la última línea tiene hora, se usa el mtime; si no, el ts del último evento;
  - `last_seen()` = el mtime si no hubo ningún evento con hora; si no, el máximo entre `content_at` y el `last_activity_at` de los agentes;
  - `last_seen()` se usa en `lifecycle` y en `next_deadline_ms`;
  - `keep_after_read` + `rejected` en `scan()` y en `add_registry_candidates`;
  - `started` = el mínimo de los dos.
- A4. `office.rs`:
  - después de leer el transcript de Main, llamar `tasks.turn_ended(te)`;
  - calcular `closed_at` también para los subagentes;
  - mientras `subs_blocking()`, `closed_at` es `None`.
- A5. `dismiss.rs`:
  - `Dismissals::load(path, now, writable)`, con `get`, `insert` y `remove`;
  - formato `{"v":1,"sessions":{"<id>":{"at":ms,"mark":ms}}}`;
  - escritura atómica, tope de 500 entradas y poda a los 30 días;
  - un archivo corrupto se lee como vacío.
- A6. `office.rs`:
  - `set_dismissals` y `dismiss(id, now) -> (DismissResult{Dismissed, Busy, NotFound}, Option<Delta>)`;
  - `hidden()` se aplica en `diff` (baja o alta completa), `snapshot_at`, `current_waits`, `waiting_for_user`, `pending_questions` y `any_working`;
  - las entradas de sesiones que volvieron se borran en `finish`;
  - `office-dump` carga con `writable=false`.
- A7. `tests/fase1.rs` (26 tests):

| Tema | Tests |
|---|---|
| Reabrir | `resume_metadata_lines_do_not_refresh_activity`, `resume_old_finished_is_stale_quiet`, `resume_old_without_wait_dropped_after_read`, `rejected_resume_not_reread_on_rescan`, `last_line_timestamped_keeps_mtime`, `started_at_earliest_of_registry_and_first_event` |
| Dar por terminada | `dismiss_hides_session_and_waits`, `dismiss_refuses_working_question_permission`, `dismiss_unknown_id_not_found`, `dismissed_returns_on_new_activity_entry_removed`, `dismissed_stays_hidden_after_metadata_only_growth`, `dismissals_persist_and_reload`, `dismissed_hidden_after_new_office`, `dismissals_prune_and_cap`, `dismissals_corrupt_file_empty` |
| Etapas | `plan_closes_at_turn_end`, `plan_reopens_on_new_update`, `plan_closed_stays_closed_next_turn`, `plan_new_list_after_close_new_epoch`, `plan_step_times_advance_and_mark`, `plan_replace_carries_times_by_subject`, `todo_closes_at_turn_end`, `subagents_times_and_closure` |
| Segundo plano | `auto_background_ack_keeps_sub_working`, `meta_request_shape_background_keeps_sub_working`, `foreground_result_still_completes` |

- A8. Segundo plano:
  - `Meta.request_shape` pasa a `Sub.bg_shape`, y `resolve` no da por terminado a un sub con `bg_shape`;
  - en `on_event`, si el `ResultText` empieza con «Async agent launched», poner `rec.info.background = true` y sacarlo de `results`;
  - ni `timeline_event` ni `StoryLog` lo cuentan como informe;
  - el test cubre `content` como arreglo de bloques `text`.
- A9. `story.rs`:
  - `StoryLog { entries: VecDeque<StoryEvent>, seq, emitted }`, con `push(kind, at)` y `view() -> StoryView`.
  - Lo alimenta `on_event`:
    - un `ToolUse` de spawn genera `delegated`, con `toRole` = `role_for(subagent_type).key`. `toAgentId` se resuelve cuando el sub se asocia a ese `tool_use_id`; si no, queda `null`;
    - `queue_report` genera `handback`, con `workedMs` = at − el `started_at` del sub;
    - el fin de turno de Main genera `turnEnded`;
    - `ASK_TOOL` genera `question`;
    - `ApiError`, `QuotaRejected` y `Compact` generan `error`, `limit` y `compact`.
  - Los hitos se detectan en `ingest`.
  - `diff` copia a `Delta.story` las entradas con `seq` mayor que `emitted`, salvo en el primer vistazo, y sube `story_rev`.
  - `Office::story(id) -> Option<StoryView>` y `office-dump --story <sid>`.
- A10. `tests/story.rs` (≥8): `story_order_and_seq`, `story_rebuilt_after_restart`, `story_no_text_fields`, `story_first_look_not_live`, `story_bg_ack_not_handback`, `story_sub_spawns_sub`, `story_milestones_thresholds`, `story_turn_ended_elapsed`.

**B. Host (Claude)**
- B1. `worker.rs`: agregar `WorkerMsg::Dismiss` y `WorkerMsg::Story`, y llamar `Dismissals::load(usage_dir/dismissed.json, …)` antes de `initial_scan`.
- B2. `commands.rs`:
  - `dismiss_session(session_id) -> bool`;
  - `get_story(session_id) -> Option<StoryView>`;
  - los dos validan con `safe_id`, esperan como máximo 5 s y se registran en `lib.rs`.

**C. UI (Claude)**
- C1. `ipc.ts` y `story-feed.ts`:
  - en `ipc.ts`, agregar `dismissSession` y `getStory`;
  - `story-feed.ts` junta `Delta.story` y `getStory` por sesión, sin duplicar por `seq`;
  - las líneas en vivo se dicen; la historia va al historial;
  - suma la línea local de permiso.
- C2. `store.ts`: agregar `waitingForUser()`, `pausedOrDone()`, `listed()` y el nuevo `defaultId`. Se va `showStale`.
- C3. `main.ts`:
  - arma `createWorld`, `createHud` y `createChat`;
  - en cada delta:
    - `world.setWorld(worldModel(sel))`;
    - `world.relay` por cada `handoffs` y `reports` de la sesión elegida;
    - `hud.render(cornerModel(sel, quota), hotbarModel)`, también cuando llega un `QuotaUpdate` y una vez por minuto para los timers;
    - `chat.say` por cada línea en vivo;
    - `chat.setWait(waitDialog, host => panel.renderChoices(host, id))`;
  - `chat.onSpeaker(id => world.focus(id))`;
  - ambient y minimizado, como hoy;
  - Consumo y Opciones son capas `#view`, con «Volver» y Escape;
  - el click en un aviso de Windows selecciona su sesión;
  - en DEV, `window.__ao = { fixture, story, corner }`, donde `corner()` devuelve el último `CornerModel`.
- C4. `panel.ts`:
  - se quedan `cards()`, pinned, announce, banner y note;
  - se agrega `renderChoices(host, sessionId)`;
  - se borran el contenedor de tarjetas y las ramas de «finished».
- C5. Borrar los 12 archivos listados y correr `npm --prefix ui run build`.

**D. Simulador y docs (Claude)**
- D1. `simulate.mjs`: escenario `islas [--hold] [--speed n] [--with-resume] [--revive s] [--revive-meta s] [--answer]`. Arma «Sim Islas» (`busy`), con un plan de 4 etapas, en 6 fases:
  - P1: Main lanza al architect en primer plano;
  - P2: el architect vuelve con su resultado;
  - P3 (`bg-start`): Main lanza al coder **sin** `run_in_background`; el resultado es «Async agent launched» y el meta tiene `requestShape:"background"`;
  - P4: el coder lanza al tester (`spawnDepth:2`), y el coder pasa los 100 k contados;
  - P5 (`bg-end`): el tester vuelve al coder y el coder hace `SubagentHandback`;
  - P6 (`turn-end`): `AskUserQuestion`; con `--answer`, el resultado y después `end_turn`.
  - Además: «Sim Pausa», terminada hace 20 min.
  - Con `--with-resume`: «Sim Reanudada», terminada hace 3 h y con 7 líneas sin hora.
  - Imprime cada `EXPECT` que usan los AC.
- D2. Regrabar `ui/src/dev/islas.ndjson` desde `office-dump --follow` sobre R, y volver a agregar a mano los tramos `fixtureOnly`.
- D3. `README.md`:
  - Interface: mundo, barra, chat y capas;
  - Data access: `dismissed.json`, y que el chat solo usa plantillas;
  - Config: `finishedMaxMinutes` pasa a «pausa»;
  - la timeline pasa al historial del chat y a `office-dump --story`.

**E. Unión y verificación.**
- Codex publica «V listo <hash>».
- Claude une `voxel-islas` en `fase1-ui-limpia` (merge local) y corre F1-AC*, J-AC* y la segunda pasada de V-AC12.
- El tester escribe `## Verification`.
- El usuario aprueba las capturas.
- Sin push ni `main`.

## Open questions and assumptions
1. Supuesto: los timers (bloque de esquina y casillero) cuentan desde el `startedAt` corregido de la sesión.
2. Aceptado por el usuario: no hay campana. Las esperas se ven como un «!» y como diálogo. Los avisos de Windows siguen. Un engranaje chico en una esquina lleva a Opciones.
3. Aceptado por el usuario: las islas de los subagentes terminados se apagan y las que pasan `max_done_shown` se archivan.
4. Aceptado por el usuario: el cartel de Main muestra la etapa («Etapa 3 de 4» / «Sin cerrar · 3 de 4»).
5. Aceptado por el usuario: la fuente es Monocraft (falta confirmar su `OFL.txt` al descargarla).
6. Supuesto: Consumo se abre tocando el bloque de esquina (no tiene botón propio), como una capa con «Volver».
7. Límite de mis permisos: no puedo crear `docs/handoff-codex-voxel.md`. El Anexo A es el archivo completo; el coordinador lo copia tal cual.

## Memory
- Records para cuando termine el run:
  - **0021**: «Dar por terminada» vive en el core (`dismissed.json`).
  - **0022**: la última señal de vida es el contenido con hora.
  - **0023**: las etapas se cierran con el turno y tienen tiempos.
  - **0024**: el segundo plano se detecta por el input, el resultado o `requestShape`.
  - **0025**: los eventos de historia van en el core (`StoryEvent`, sin texto).
  - **0026** (Codex): el mundo voxel de islas reemplaza a 0020 en lo visual.
- Lecciones:
  - (1) La app de escritorio mantiene vivos los procesos y escribe líneas sin hora al reabrir: ni el pid ni el mtime prueban que haya actividad.
  - (2) `update_plan` dura un solo turno.
  - (3) El segundo plano se ve en el meta y en el resultado, no en el input.

## Revisions
- 2026-12-16 (1): efecto en vivo del agente que trabaja (segundo plano, latido, seguir el trabajo).
- 2026-12-16 (2), **nuevo plan**: el usuario cambió la dirección visual a un mundo voxel de islas flotantes (estilo Minecraft, no low-poly) con barra de sesiones y chat Story Mode.
  - Salen: las tarjetas, las columnas, la tira de pisos y la oficina 3D.
  - Queda: todo el core (A1-A8).
  - Se agregan: `StoryEvent` (A9-A10), el contrato, el carril Codex, el fixture y el Anexo A.
  - El set nuevo de F1-AC reemplaza a los F1-AC1-25 anteriores, contra los que no se construyó nada.
- 2026-12-16 (3): el usuario aprobó el plan con una aclaración: sin GUI arriba. Cambios:
  - mundo a pantalla completa, con la expansión como protagonista;
  - bloque de esquina con timers y uso (`CornerModel`, `cornerModel`, nuevo parámetro de `HudApi.render`);
  - el selector de sesiones es mínimo y solo aparece si hay más de una sesión trabajando o alguna en pausa (`HotbarModel.visible`);
  - el chat son cajas pasajeras, y el historial queda oculto detrás de un botón (`ChatApi.toggleHistory`);
  - engranaje en una esquina, sin campana;
  - se agrega `debug().expansions`;
  - V-AC8 y V-AC9 se reescriben y se agregan V-AC15 (expansión) y V-AC16 (bloque de esquina);
  - los supuestos 2 a 5 pasan a aceptados.

---

## Anexo A · Handoff para Codex (copiar tal cual a `docs/handoff-codex-voxel.md`)

# Agent Office · Mundo voxel de islas flotantes · Handoff para Codex

**Qué es.** El usuario eligió «Islas flotantes» (y descartó «Onda neural»), pero **no en low-poly**: tiene que ser voxel o pixel, estilo Minecraft. La pantalla nueva es **una sola visualización grande de las islas, a pantalla completa y con shaders**. **No hay GUI arriba**: ni barra superior, ni navegación, ni fila de marca, ni paneles, ni pestañas, ni tarjetas, ni slides. La protagonista es **la expansión**: a medida que se lanzan agentes, el archipiélago crece hacia afuera y se ven las uniones entre las islas. Lo único fijo es:
- un bloque chico en una esquina, con letra Minecraft, que muestra los timers y el uso;
- un engranaje chico;
- un botón chico de historial;
- un selector de sesiones mínimo, que solo aparece cuando hace falta.

El chat Story Mode son cajas pasajeras dentro del mundo. No es otro lab ni una reescritura de la app: es la app actual con otra capa visual.

**Rama.**
- Trabajás en `C:\dev\agent-office-graphics`, en la rama nueva `voxel-islas`. La sacás de `fase1-ui-limpia` en el hash que Claude publique como «C0 contrato <hash>».
- La nota de coordinación es `C:\Users\ASUS\OneDrive\Desktop\Alejo Gaisser\Proyectos\Agent Office\Coordinación Claude-Codex.md`: entradas fechadas, sin borrar nada, reglas 9-11.
- No hagas merge a `main` ni push. Claude une tu rama de forma local.

**Tus archivos** (Claude no los toca):
- `ui/index.html`, `ui/src/styles.css`, `ui/src/tokens.json`, `ui/src/theme.ts`;
- `ui/src/scene/**`: lo reemplazás; la entrada es `ui/src/scene/index.ts` con `createWorld(canvas, overlay): WorldApi`;
- `ui/src/hud.ts` (`createHud(root): HudApi`), `ui/src/chat.ts` (`createChat(root): ChatApi`) y `ui/src/portraits.ts`;
- `ui/src/fonts/*`: la fuente y `OFL.txt`;
- `ui/src/debug.ts`, y el DOM y las clases de `usage-panel.ts` y `options.ts`;
- `scripts/check-tokens.mjs` y `scripts/capture-window.ps1`;
- `docs/decisions/0026-voxel-islands-visual.md`, que reemplaza a 0020 en lo visual y a la regla «sin texturas», y la línea Status de 0020.

**No toques** `main.ts`, `view-models.ts`, `world-api.ts`, `types.ts`, `ipc.ts`, `panel.ts`, `control.ts`, `perm-card.ts`, `crates/` ni `src-tauri/`. Si necesitás un cambio ahí, pedilo en la nota con la firma.

**Contrato.** Está en `ui/src/world-api.ts` y `ui/src/view-models.ts` (los tipos `WorldModel`, `IslandModel`, `HotbarModel`, `ChatLine` y `WaitDialog`, y las interfaces `WorldApi`, `HudApi` y `ChatApi`). El detalle está en la sección «Contrato» de `docs/plan.md`.
- `relay("spawn")`: el paquete va del padre a la isla.
- `relay("report")` o `relay("return")`: el paquete va de la isla al padre, y el destino late al recibirlo.
- `fixtureOnly:true`: un tramo entre hermanos que solo existe en el fixture. Dibujalo, pero nunca lo inventes para datos reales.
- Las opciones de una espera las dibuja Claude. Llamá a `choices(host)` dentro de la caja del diálogo y no reimplementes Aprobar ni Rechazar.

**Caso reproducible.**
- Sin el core: `npm --prefix ui run dev`, y abrir `http://localhost:5173/?fixture=islas&loop=1`. En ≤120 s pasa todo esto:
  - Main lanza al Architect y el Architect vuelve;
  - Main lanza al Coder en segundo plano;
  - el Coder lanza al Tester y pasa los 100 k tokens;
  - el Tester vuelve al Coder y el Coder vuelve a Main;
  - hay un tramo `fixtureOnly` entre hermanos;
  - hay una pregunta y el fin del turno.
- Con el core: `node scripts/simulate.mjs --root $tmp --scenario islas --hold`, y la app con `AGENT_OFFICE_CLAUDE_DIR=$tmp`.
- Para medir presupuestos: los escenarios `static`, `multi-team` y `overflow` del mismo simulador.

**Lo que tiene que verse.**
1. **Islas.**
   - Main es la isla central y la más grande, con una torre u observatorio que se reconozca de un vistazo. Su cartel muestra el título y cuánto lleva (`title` y `elapsedText`).
   - Cada subagente real tiene su isla, según `roleKey` (architect, engineer, tester, debugger, docs, explore…). Aparece al lanzarlo, con una animación corta de bloques, y se apaga cuando termina.
   - Las islas se distinguen sin leer: terrazas, árboles cúbicos, una construcción propia de cada rol, faroles y cascadas de bloques.
2. **Reglas voxel.**
   - El cubo es la unidad del mundo: nada de curvas, superficies suaves ni biseles. Los bordes son escalonados.
   - Las texturas son **propias**, de 16x16 por cara (pasto, tierra, piedra, madera, agua, farol, ventana…). Nada de assets de Minecraft.
   - `NearestFilter` en mag y min, y `generateMipmaps=false`.
   - **Sin** postproceso pixelado sobre geometría lisa.
   - Las rutas son puentes o rieles de bloques. El paquete es un cubo que brilla.
3. **Luz tipo shaders.**
   - Sol cálido, bajo y lateral (≤30°), sombras duras entre los bloques, niebla por profundidad, un brillo tenue en las ventanas y agua que se mueve y brilla.
   - La paleta del paisaje no se confunde con los estados: el rojo de acento es solo para «trabaja», el gris para «espera» y la tilde blanca para «terminado».
   - Las etiquetas y los números son **nítidos**: van en DOM encima del canvas, no en el pixel art.
4. **Expansión y relevos.**
   - Cuando Main delega (con `relay("spawn")` hacia una isla nueva), la isla nueva aparece de forma visible: sube o se arma bloque por bloque. Al mismo tiempo, su puente o ruta se construye desde la isla padre. Después viaja el paquete.
   - Las islas nuevas se ubican hacia afuera, en anillos alrededor de su padre: un sub de un sub queda más lejos.
   - En el handback, el paquete vuelve por el puente y el destino late.
   - Las islas terminadas se apagan. Las demás rutas quedan tenues.
   - Con movimiento reducido, la isla y el puente aparecen completos en un solo render.
5. **HUD mínimo** (nada arriba, nada que tape el centro).
   - **Bloque de esquina**, fijo, cuadriculado y con la fuente pixel. Lo arma `CornerModel`:
     - el timer de la sesión;
     - el agente activo y cuánto lleva;
     - los tokens;
     - la ventana de 5 h, solo si se conoce.
     - Tocarlo abre la capa de Consumo.
   - **Selector de sesiones**: casilleros chicos tipo inventario, en otra esquina, que aparecen solo si `HotbarModel.visible`. Cada casillero late si trabaja, muestra cuánto lleva y un «!» si espera algo. Un click cambia de mundo. Tiene un casillero «pausa» con las sesiones terminadas, cada una con «Dar por terminada».
   - Un **engranaje** chico (Opciones) y un **botón de historial** chico. Sin campana.
   - La fuente pixel tiene que ser libre y estar guardada en el repo. El usuario aceptó **Monocraft** (OFL 1.1). Press Start 2P (OFL 1.1) queda solo si a Monocraft le faltan glifos. Comprobá que tenga `áéíóúñ¿¡«»·` y guardá su `OFL.txt` original.
6. **Chat estilo Story Mode, dentro del mundo.**
   - `say()` muestra una caja **pasajera**: el diálogo cuadriculado, el retrato voxel de la cara (según `roleKey`), la etiqueta con el nombre y el texto que se escribe solo (instantáneo con movimiento reducido).
   - La caja se desvanece sola unos 6 s después de terminar de escribirse. Si llegan varias, se encolan.
   - La cámara va suavemente a la isla de quien habla.
   - **No hay panel de chat fijo.** El historial va detrás del botón chico, oculto por defecto (`toggleHistory`), y reemplaza a la timeline.
   - Las esperas son diálogos que **no** se desvanecen hasta que se decide. Muestran las opciones que dibuja Claude.
7. **Ventana baja.** Con tamaños chicos, Main, el agente activo y su ruta siguen siendo legibles.

**Criterios (V-AC).**
- **V-AC1 Solo voxels.**
  - Comprobar: `rg -n "SphereGeometry|CylinderGeometry|ConeGeometry|TorusGeometry|CapsuleGeometry|ExtrudeGeometry|bevel|EffectComposer|RenderPixelatedPass" ui/src/scene`, y abrir F3.
  - Pasa: 0 resultados, y F3 muestra `voxels <n> islands <m>`. Toda la geometría del mundo sale de `BoxGeometry(1,1,1)` instanciada.
- **V-AC2 Texturas propias.**
  - Comprobar: el código y DevTools.
  - Pasa:
    - cada textura es de 16x16, con `NearestFilter` y `generateMipmaps` false;
    - existe `ui/src/scene/TEXTURES.md` con la autoría;
    - no hay archivos de Minecraft.
- **V-AC3 Identidad de las islas.**
  - Comprobar: una captura por rol (≥6), con las etiquetas ocultas (F4).
  - Pasa: F3 muestra un `recipeId` distinto por rol, y el usuario las distingue sin leer.
- **V-AC4 Main.**
  - Pasa:
    - Main mide ≥2× la altura de cualquier otra isla;
    - el título y el tiempo de su cartel son iguales a los de `WorldModel`.
- **V-AC5 Luz y paleta.**
  - Comprobar: `capture-window.ps1` sin trabajo y con trabajo.
  - Pasa:
    - hay sol con sombras y niebla;
    - `accentPct` ≤0,3 sin trabajo y >0 con trabajo (el latido).
- **V-AC6 Relevos.**
  - Comprobar: F con F3 (`packets` y `pulses` son acumulativos).
  - Pasa:
    - cada `relay` crea 1 paquete en el sentido correcto, que llega en ≤1,5 s, y 1 latido en el destino;
    - las otras rutas quedan tenues;
    - el tramo entre hermanos aparece solo con `fixtureOnly`.
- **V-AC7 Etiquetas.**
  - Pasa:
    - las etiquetas son DOM, con la fuente pixel y en px enteros;
    - F3 muestra `labels overlap=0`.
- **V-AC8 Sin GUI arriba y selector mínimo.**
  - Comprobar: F con una sesión, después con 2 sesiones trabajando, después con una en pausa; usarlo con teclado y con click.
  - Pasa:
    - no hay ningún elemento fijo en la franja superior central, ni barra, ni nav, ni marca; el canvas ocupa el 100 % de la ventana;
    - con una sola sesión trabajando y ninguna en pausa, el selector no está en el DOM;
    - con ≥2 sesiones trabajando o alguna en pausa, aparece en una esquina y ocupa ≤12 % del área de la ventana;
    - tiene `role="toolbar"` con flechas, y cada casillero un `aria-label` como «<título>: trabajando, lleva 12 min»;
    - el click cambia de mundo en ≤1 s;
    - «Dar por terminada» llama a `onDismiss`;
    - el foco se restaura por `data-fid`;
    - el engranaje abre Opciones y no hay campana.
- **V-AC9 Chat pasajero.**
  - Comprobar: F.
  - Pasa:
    - cada `say()` muestra una caja que se escribe sola, llama a `focus` y desaparece del DOM ≤8 s después de terminar de escribirse;
    - si no hay cajas, no queda ningún panel de chat visible;
    - el historial está oculto al arrancar, se abre con el botón (`aria-expanded`) y tiene todas las líneas;
    - la espera muestra las opciones de `choices(host)` y no se va hasta que se decide;
    - con movimiento reducido, el texto aparece entero y no hay animaciones.
- **V-AC10 Fuente local.**
  - Comprobar: que exista `ui/src/fonts/OFL.txt`; `rg -n "https?://" ui/src --glob "!**/OFL.txt"` (salvo el namespace SVG); `node scripts/check-tokens.mjs`.
  - Pasa:
    - `@font-face` aparece solo para ese archivo;
    - no hay URLs externas;
    - salen 3 líneas `ok`.
- **V-AC11 Ventana baja.**
  - Comprobar: tamaños 1200x600, 900x600 y 1670x940.
  - Pasa:
    - F3 muestra `fit main=ok active=ok route=ok`;
    - el bloque de esquina, el selector y las cajas de chat no tapan a Main ni al agente activo.
- **V-AC12 Presupuestos.**
  - Comprobar: build release y `measure-resources.ps1 -ProcessId <pid> -Seconds 60`.
  - Pasa:
    - CPU ≤3,0 % con el ambient por defecto, ≤1,0 % trabajando con `ambientFps:0`, ≤0,3 % en reposo con `ambientFps:0` y ≤0,3 % minimizada;
    - `privateMB` ≤500;
    - F3 `calls` ≤150, sombra incluida;
    - `buildMs` ≤150 con 12 islas;
    - `frames` quieto durante 30 s de reposo.
- **V-AC13 Capturas**, en `target/qa-voxel/`:
  1. vista general, a 1670x940;
  2. un acercamiento donde se vean los bloques y los píxeles;
  3. una secuencia de 5 frames de un relevo: lanzar, paquete, latido, informe, vuelta;
  4. la ventana baja, a 900x600.
- **V-AC14 Accesibilidad.**
  - Pasa:
    - `CONTRAST ok` para el HUD y el chat;
    - el texto siempre va sobre una placa, nunca directo sobre una textura;
    - el anillo de foco es de 2 px y se ve.
- **V-AC15 Expansión.**
  - Comprobar: F con F3 (`expansions` es acumulativo) y una captura de 5 frames del lanzamiento del Tester desde el Coder.
  - Pasa:
    - cada isla nueva suma 1 a `expansions`;
    - se ve armarse o subir bloque por bloque en 0,6 a 2 s, mientras el puente crece desde su padre (en los frames se ve un puente parcial);
    - el paquete sale cuando el puente está completo;
    - el sub de un sub queda más lejos de Main que su padre;
    - al terminar, la isla se apaga y no desaparece;
    - las islas que pasan `max_done_shown` se archivan;
    - con movimiento reducido, la isla y el puente aparecen completos en 1 render.
- **V-AC16 Bloque de esquina.**
  - Comprobar: F, y comparar con `cornerModel` (DevTools: `window.__ao`).
  - Pasa:
    - usa la fuente pixel, en una esquina y con un tamaño ≤8 % del área de la ventana;
    - el texto coincide con `CornerModel` (sesión, activo, tokens y 5 h; esta última línea falta si `windowText` es `null`);
    - los timers se actualizan al menos una vez por minuto sin forzar frames de la escena;
    - tocarlo abre la capa de Consumo, que tiene «Volver» y responde a Escape.

**Conservar:**
- las aprobaciones, por `choices(host)`;
- el historial, en el chat;
- el detalle de consumo, con `usagePanel` en la capa de Consumo y sin anillos;
- Opciones.

**Cierre.** Tu carril termina cuando V-AC1 a V-AC16 pasan en tu rama, con el fixture y con el simulador, y publicás «V listo <hash>» en la nota.
