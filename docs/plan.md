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
- **Voz de juego (C6):** los mensajes del chat tienen voz propia por rol, son textos fijos con datos reales, nunca dicen «<1 m» y no afirman resultados del trabajo. El contrato `ChatLine` y `clock()` no cambian.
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
- **Otros (4):** `scripts/simulate.mjs` (escenario `islas`), `README.md`, `scripts/test-chat.mjs` (nuevo, paso C6.8) y `ui/package.json` (solo el script `test:chat`).
- La voz de juego (C6) toca `ui/src/view-models.ts` y `ui/src/story-feed.ts` (`permissionLine`), que ya están en la lista de UI.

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
  - Comprobar: la app durante R (el historial del chat); `office-dump --follow` solo para unicidad, porque no tiene watcher y un subagente nuevo puede tardar hasta `RESCAN_MS` (15 s) en aparecer ahí.
  - Pasa: cada evento de AC8 aparece una sola vez en `Delta.story` y llega a la app a ≤3 s de su `EXPECT`. El primer vistazo de una sesión (snapshot) no emite historia.
- **F1-AC10 Fixture reproducible**
  - Comprobar: F.
  - Pasa:
    - reproduce el mismo guion que R, incluidos el segundo plano, sub→sub y los tramos hermanos `fixtureOnly`, en ≤120 s;
    - con `&loop=1` se repite en bucle;
    - en el build de producción no queda: `rg -c "islas.ndjson|fx-islas|Sim Islas" ui/dist` da 0. La propiedad `fixtureOnly` sí puede aparecer, porque es parte del contrato que lee la escena (revisión 5).
- **F1-AC11 Contrato estable**
  - Comprobar: `npm --prefix ui run build` con el stub `ui/src/scene/index.ts` del paso C0.
  - Pasa: `world-api.ts` y `view-models.ts` exportan exactamente las firmas de la sección «Contrato» y `tsc` pasa. Cualquier cambio posterior lleva hash nuevo y una entrada en la nota.
- **F1-AC12 Privacidad**
  - Comprobar: R, 3 min de uso y una «Dar por terminada»; `Get-FileHash` recursivo de `$tmp` antes y después; `rg "SUBJ-|Sim " $u`.
  - Pasa: los hashes no cambian, no hay archivos nuevos en `$tmp` y hay 0 resultados en `$u`.
- **F1-AC13 Docs**
  - Comprobar: `rg -n "Dar por terminada|dismissed.json|islas|chat" README.md`.
  - Pasa: hay ≥4 resultados, y las secciones Interface, Data access y Config están al día.
- **F1-AC14 Duraciones legibles** (C6.1)
  - Comprobar: `node scripts/test-chat.mjs` (o `npm --prefix ui run test:chat`); imprime una línea `CHECK <nombre> ok` o `FAIL`.
  - Pasa: `CHECK humanDur ok`, con estos casos exactos: 0, 59 999 y `NaN` → «menos de un minuto»; 60 000 → «1 minuto»; 17 min → «17 minutos»; 60 min → «1 h»; 72 min → «1 h 12 min»; 232 min → «3 h 52 min»; 25 h → «1 d 1 h»; 48 h → «2 d». Además, `clock(30_000)` devuelve «recién» (revisión 6: el usuario tampoco quiere «<1 m» en los carteles) y ninguna línea de chat contiene «<1» ni «un rato».
- **F1-AC15 Cobertura de eventos y roles** (C6.3-C6.5)
  - Comprobar: el script genera, para cada una de las 8 clases de evento, cada voz de C6.3 (12) y cada variante, la línea de `chatLine`; con `resetsAt` y sin `resetsAt`; con `workedMs` y con `null`; con `toAgentId` y con `null`.
  - Pasa: `CHECK coverage ok`: no falta ninguna combinación, y se usan las 12 voces en `handback` y `milestone` (ninguna línea es igual a la de otra voz, salvo las compartidas de la tabla). No sale ninguna cadena con `{` o `}` sin resolver, ni `undefined`, ni `NaN`.
- **F1-AC16 Claves de `roles.rs`** (C6.3)
  - Comprobar: el script lee `crates/office-core/src/roles.rs`, extrae todos los alias de `TABLE` y todas las claves de `KNOWN_FAMILY_ROLES` (`<familia>-<rol>`), y suma `main`, `subagent` y una clave inventada (`zzz`).
  - Pasa: `CHECK roles ok`: `voiceOf` devuelve una voz definida para cada una; las únicas claves que dan `general` son `general-purpose`, `subagent`, `product-ux`, `content-designer`, `game-designer` y `zzz`. Si se agrega un rol a `roles.rs` sin mapearlo, el chequeo falla y lo dice.
- **F1-AC17 Prefijo, largo y tipografía** (C6.5, C6.7)
  - Comprobar: sobre todas las líneas de AC15, con el peor caso de datos (`humanDur` de 11 h 59 min y de 2 d 23 h, `1,2M` tokens, `23:59`, un `role.label` de 16 caracteres, como «Network Engineer», y el nombre «Claude»).
  - Pasa: `CHECK format ok`:
    - `line.text` empieza con `` `${line.speaker}: ` `` y `line.text.slice(speaker.length + 2)` no repite el prefijo;
    - el cuerpo mide ≤90 caracteres y es no vacío, y no termina en espacio;
    - solo tiene caracteres de `[\x20-\x7E áéíóúñ¿¡]`, y ninguno de `▸ — … « »` ni emoji;
    - los campos de `ChatLine` son los mismos de hoy (`key`, `sessionId`, `speakerAgentId`, `roleKey`, `speaker`, `text`, `time`, `live`) y `key` sigue siendo `<sessionId>:<seq>`.
- **F1-AC18 Variantes deterministas** (C6.2)
  - Comprobar: el script llama dos veces a `chatLine` con el mismo evento, y arma 12 eventos consecutivos de un mismo `kind` (`seq` 1 a 12).
  - Pasa: `CHECK determinism ok`:
    - las dos llamadas dan el mismo `text`, aunque el reloj (`Date.now`) haya cambiado entre una y otra;
    - en los 12 eventos aparecen todas las variantes del `kind` (3 para `delegated`, `turnEnded`, `question`, `limit`, `error` y `compact`; 3 de `handback`; 2 de `milestone`);
    - no hay dos seguidas iguales dentro de un mismo `kind` y sesión;
    - cambiar `sessionId` cambia el orden de al menos un caso;
    - el script no usa `Math.random` (`rg -n "Math.random" ui/src/view-models.ts` da 0 resultados).
- **F1-AC19 Hechos reales y sin transcripts** (C6, constraint de privacidad)
  - Comprobar: el script arma eventos con números marcadores (`workedMs` = 1 023 000, `countedTokens` = 183 000, `sessionElapsedMs` = 13 920 000, `resetsAt` = una hora local conocida) y una sesión con un `role.label` y un `agentId` con texto reconocible (`SUBJ-123`, `Plan the change`).
  - Pasa: `CHECK facts ok`:
    - cada número del texto (17 minutos, 183k, 3 h 52 min, la hora) sale de esos datos, y si el dato falta no queda ningún número en su lugar;
    - ninguna línea contiene `SUBJ-`, `Plan the change`, `simulated` ni el `title` de la sesión;
    - las líneas de `handback` no contienen `arregl`, `resuelt`, `pasaron`, `aprob`, `encontr`, `atrap` ni `éxito`;
    - `permissionText` y `waitDialog` incluyen el nombre de la herramienta solo si `waitDetail.kind === "tool"`, y para `kind: "questions"` el texto sigue siendo la pregunta real o el respaldo «Antes de seguir necesito tu palabra.».
- **F1-AC20 Se ve en la app** (C6 en el fixture)
  - Comprobar: F con `&loop=1`; abrir el historial al terminar la vuelta, seleccionar todo su texto (Ctrl+A) y guardarlo en `$tmp/hist.txt`; `rg -c "<1 m|un rato|Trabajé|Terminé mi turno|Choqué con" $tmp/hist.txt`.
  - Pasa: da 0 resultados, y el historial tiene las 9 líneas de F1-AC8 en el mismo orden, cada una con la voz de su rol (por ejemplo, la del Architect en `handback` termina con «…en N minutos.», «Me llevó N minutos.» o «Fueron N minutos de dibujo.»). Con movimiento reducido, la caja pasajera muestra el texto entero. Se repite F1-AC1 (`npm --prefix ui run build` y `check-tokens`) después de C6.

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
**Plantillas de `chatLine` (voz de juego, paso C6).** El contrato `ChatLine` no cambia: `text` sigue siendo `"<speaker>: <cuerpo>"`, con `speaker` = «Claude» para Main o el `role.label`. Lo de abajo es solo el cuerpo (≤90 caracteres). Cada evento tiene 2 o 3 variantes y se elige una con `pick` (C6.2). Los cuerpos propios de cada rol (`handback`, `milestone`) y sus datos (`ask`, `inst`) están en C6.4; acá van las plantillas compartidas. `{To}` = nombre del destino, `{d}` = `humanDur(ms)`, `{t}` = `tokensShort`, `{hh}` = `hhmm(resetsAt)`, `{inst}` = el `inst` de la voz de quien habla, `{ask}` = el `ask` de la voz del destino.

| Evento | Variantes (cuerpo, tras el prefijo) |
|---|---|
| `delegated` | 1 «{To}, te paso el mapa: {ask}.» · 2 «{To}, cruzá el puente: {ask}.» · 3 «Va un paquete para {To}: {ask}.» |
| `handback` | por voz, 3 variantes «cabeza \| cola»; la cola lleva `{d}` y se omite si `workedMs` es `null` (C6.4) |
| `milestone` | por voz, 2 variantes con `{t}` y `{d}` (C6.4) |
| `turnEnded` (voz de Main) | 1 «Cierro la torre por ahora: {d} de sesión.» · 2 «Fin del turno. El observatorio acumula {d} de sesión.» · 3 «Apago los lentes por ahora: {d} de guardia.» |
| `question` (voz de Main) | 1 «Antes de seguir necesito tu palabra.» · 2 «Subí a la torre: te dejé una pregunta.» · 3 «Hay una decisión que es tuya.» |
| `limit`, con `resetsAt` | 1 «Se apagaron {inst}: límite de 5 h. Vuelven a las {hh}.» · 2 «Sin luz: llegué al límite de 5 h. Reanudo a las {hh}.» · 3 «Límite de 5 h alcanzado. Descanso hasta las {hh}.» |
| `limit`, sin `resetsAt` | 1 «Se apagaron {inst}: límite de 5 h. Espero que se libere.» · 2 «Sin luz: llegué al límite de 5 h.» · 3 «Límite de 5 h alcanzado. Descanso hasta que se libere.» |
| `error` | 1 «Parpadearon {inst}: error de API.» · 2 «Se cortó el puente un instante: error de API.» · 3 «Tropecé con un bloque suelto: error de API.» |
| `compact` | 1 «Ordené la mochila: compacté el contexto.» · 2 «Guardé lo que pesa en el cofre: contexto compactado.» · 3 «Limpié el inventario: contexto compactado.» |
| permiso (`waitDialog` y línea local) | 1 «Necesito tu sello para usar {tool}.» · 2 «{tool} está tras la puerta: ¿me das la llave?» · 3 «Pido paso para usar {tool}.» Sin herramienta: «Necesito tu sello para continuar.» · «¿Me das la llave para seguir?» · «Pido paso para continuar.» |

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
- **Voz de juego (C6).**
  - Un `role.label` desconocido puede ser largo (sale de `title_case` de la clave). F1-AC17 prueba con 16 caracteres; si un rol real pasa de 90 en `delegated`, se recorta `{To}` a 16 con un «.» y se agrega el caso al test.
  - Monocraft puede no tener algún glifo: por eso solo se usa ASCII y `áéíóúñ¿¡`, ya verificados. Si Codex descubre uno ausente, se cambia el texto y no la fuente.
  - `esbuild` es una dependencia transitiva de Vite. Si una versión de Vite deja de traerlo, el script falla con un mensaje claro y se cambia a `vite build --ssr`; no se agrega ninguna dependencia.
  - Un `delegated` con `toAgentId` nulo muestra la clave cruda (`software-architect`) en `{To}`. Se acepta (es el comportamiento de hoy) y no se inventa un nombre; si molesta en el fixture, se resuelve en el core con `toAgentId`.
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
- **C6. Voz de juego del chat** (solo Claude; no toca la escena ni a Codex). Reemplaza «Listo, lo entregué. Trabajé <1 m.» por líneas con voz propia y duraciones legibles. El texto es fijo, así que nunca se inventa un dato del trabajo ni se copia un transcript.
  - **C6.1 `humanDur(ms: number | null): string`** en `view-models.ts`, exportada y aparte de `clock()` (que no se toca: la usan el bloque de esquina, las islas y el casillero). Devuelve el tramo sin preposición, con los mismos pisos que `clock`: `NaN`, negativo o `<60 s` → «menos de un minuto»; 1 min → «1 minuto»; `<60` → «N minutos»; `h` exactas → «N h»; si no, «N h M min» (M sin cero a la izquierda); desde 24 h → «D d H h» (o «D d» si H es 0). Las plantillas ponen «en» donde corresponde («en 17 minutos», «en 1 h 12 min»). `null` no llega a `humanDur`: la cola de `handback` se omite.
  - **C6.2 Elección de la variante.** `pick<T>(variants: readonly T[], ev: { sessionId: string; seq: number }): T` devuelve `variants[(fnv1a(ev.sessionId) + ev.seq) % variants.length]`, con `fnv1a` igual al de `roles.rs` (`Math.imul(h, 0x01000193) >>> 0`, base `0x811c9dc5`). No hay `Math.random` ni reloj: la misma historia da las mismas líneas, y dos eventos seguidos de una sesión no repiten la variante. Para el permiso, la clave es `${s.id}:${s.wait?.since ?? 0}` con el mismo hash.
  - **C6.3 `voiceOf(roleKey: string): VoiceKey`.** Pasa la clave a minúsculas, le saca el prefijo `software-` y busca en este mapa; lo que no esté da `general`.

| Voz | Claves (después de normalizar) | `ask` (a quien recibe) | `inst` (plural, con artículo) |
|---|---|---|---|
| `main` | `main` | te toca | los lentes del observatorio |
| `architect` | `architect`, `plan`, `product-spec` | traeme los planos | las lámparas de dibujo |
| `forge` | `coder`, `engineer`, `game-programmer`, `game-network-engineer`, `game-technical-artist` | la forja es tuya | las brasas de la forja |
| `lab` | `tester`, `test-engineer`, `qa`, `content-qa`, `game-qa` | encendé los faroles | los faroles del laboratorio |
| `debugger` | `debugger` | rastreá el bicho | las lupas |
| `review` | `code-reviewer`, `security-reviewer`, `performance-reviewer`, `product-reviewer` | la mesa de revisión te espera | las velas del escritorio |
| `docs` | `docs-writer`, `content-writer`, `content-brand` | ponelo por escrito | las velas de la biblioteca |
| `explore` | `explore`, `product-discovery`, `content-scout` | salí a explorar | las antorchas de la expedición |
| `devops` | `devops` | preparame el puerto | las luces del puerto |
| `db` | `db-engineer` | abrí el archivo | las luces del archivo |
| `diagrammer` | `diagrammer` | trazame el diagrama | las lámparas del mapa |
| `general` | todo lo demás: `general-purpose`, `subagent`, `product-ux`, `content-designer`, `game-designer`, familias desconocidas | te toca | las antorchas |

  - **C6.4 Cuerpos por voz.** `{t}` = `tokensShort(countedTokens)`, `{d}` = `humanDur(...)`. En `handback`, «cabeza \| cola»: el texto es `cabeza` y, si `workedMs != null`, ` cola`. Ninguna cabeza afirma que algo anduvo bien (nada de «arreglé», «pasó», «encontré»): solo que se entregó. Los `handback` de Main usan la voz `general`.

| Voz | `handback` (3) | `milestone` (2) |
|---|---|---|
| `main` | (usa `general`) | 1 «La torre registra {t} tokens y {d} de guardia.» · 2 «Desde el observatorio: {t} tokens, {d} de sesión.» |
| `architect` | 1 «Planos sellados. \| Los tracé en {d}.» · 2 «El plano quedó firmado. \| Me llevó {d}.» · 3 «Dejo el mapa trazado sobre la mesa. \| Fueron {d} de dibujo.» | 1 «Ya gasté {t} tokens en estos planos; {d} sobre la mesa.» · 2 «{t} tokens de tinta y {d} de trazo.» |
| `forge` | 1 «Pieza forjada y enfriada. \| La batí en {d}.» · 2 «Salió del yunque. \| Fueron {d} de forja.» · 3 «El horno quedó apagado y la pieza lista. \| Tardé {d}.» | 1 «Ya fundí {t} tokens en esta pieza; {d} de forja.» · 2 «El horno marca {t} tokens y {d} de fuego.» |
| `lab` | 1 «Ronda de pruebas cerrada. \| Recorrí los faroles en {d}.» · 2 «Faroles encendidos, informe listo. \| Tomó {d}.» · 3 «Muestra analizada y archivada. \| Fueron {d} de laboratorio.» | 1 «{t} tokens de reactivo y {d} de ensayo.» · 2 «El laboratorio lleva {t} tokens y {d} de pruebas.» |
| `debugger` | 1 «Vuelvo de la cacería con mi informe. \| Fueron {d} de rastreo.» · 2 «Dejo el rastro anotado en la bitácora. \| Seguí la pista durante {d}.» · 3 «Informe del bicho entregado. \| Cacería de {d}.» | 1 «{t} tokens de rastreo y {d} siguiendo la pista.» · 2 «Sigo la cacería: {t} tokens, {d}.» |
| `review` | 1 «Revisión sellada. \| La mesa me llevó {d}.» · 2 «Dejé mis notas en el tablero. \| Revisé durante {d}.» · 3 «Mi ronda de revisión terminó. \| Fueron {d} de mesa.» | 1 «Revisión en marcha: {t} tokens y {d} de ronda.» · 2 «Llevo {t} tokens leyendo con atención; {d} de mesa.» |
| `docs` | 1 «Capítulo cerrado en el libro. \| Escribí durante {d}.» · 2 «Tinta seca y página entregada. \| Fueron {d} de pluma.» · 3 «Dejé todo anotado en la biblioteca. \| Me llevó {d}.» | 1 «El libro lleva {t} tokens y {d} de escritura.» · 2 «Pluma en mano: {t} tokens, {d}.» |
| `explore` | 1 «Vuelvo de la expedición con el mapa. \| La expedición duró {d}.» · 2 «Regreso con el cuaderno de campo. \| Exploré durante {d}.» · 3 «Terreno recorrido y brújula guardada. \| Fueron {d} de camino.» | 1 «{t} tokens de camino y {d} de expedición.» · 2 «Sigo explorando: {t} tokens, {d} a pie.» |
| `devops` | 1 «Muelle despejado y carga entregada. \| Fueron {d} de puerto.» · 2 «Terminé mi guardia en el puerto. \| Duró {d}.» · 3 «Dejo el reporte en la baliza. \| Tardé {d}.» | 1 «{t} tokens de carga y {d} de guardia.» · 2 «El puerto lleva {t} tokens y {d} de turno.» |
| `db` | 1 «Cofre del archivo cerrado. \| Fueron {d} entre estantes.» · 2 «Dejo mi informe en el archivo. \| Tardé {d}.» · 3 «Terminé de recorrer los estantes. \| Duró {d}.» | 1 «{t} tokens entre estantes y {d} de archivo.» · 2 «El archivo lleva {t} tokens y {d} de consulta.» |
| `diagrammer` | 1 «Diagrama trazado, bloque por bloque. \| Tardé {d}.» · 2 «Dejo el mapa colgado en la pared. \| Fueron {d} de trazo.» · 3 «Líneas tendidas y mapa entregado. \| Me llevó {d}.» | 1 «El diagrama lleva {t} tokens y {d} de dibujo.» · 2 «Tendiendo líneas: {t} tokens, {d}.» |
| `general` | 1 «Listo, entregado. \| Me llevó {d}.» · 2 «Dejo el paquete en el puente. \| Fueron {d} de viaje.» · 3 «Misión entregada, vuelvo a la isla. \| Tardé {d}.» | 1 «Llevo {t} tokens y {d} en esta isla.» · 2 «{t} tokens gastados; {d} de camino.» |

  - **C6.5 Cómo se arma.** En `chatLine`, cada `case` calcula el cuerpo con `pick` y la voz de quien habla (`voiceOf(agentOf(s, speakerAgentId)?.role.key ?? "subagent")`; en `delegated`, `{ask}` sale de la voz del destino: `toAgentId`, o `toRole` si todavía es `null`). `text` sigue siendo `` `${name(speakerAgentId)}: ${cuerpo}` ``. Se quita `dur()` y su «un rato». Con `toAgentId` nulo, `{To}` es `ev.toRole` como hoy.
  - **C6.6 Permisos.** Una función `permissionText(key: string, tool: string | null): string` en `view-models.ts`, con las variantes de la tabla. `waitDialog` la usa para la espera de permiso (`key` = `${s.id}:${s.wait?.since ?? 0}`) y `story-feed.ts` en `permissionLine`, en lugar de «Pedí permiso…». El texto de las preguntas sigue siendo el de hoy (la pregunta real); solo cambia el respaldo sin detalle: «Antes de seguir necesito tu palabra.». `localLine` de `main.ts` («No se pudo dar por terminada: volvió a trabajar.») no cambia, porque F1-AC5 lo exige textual.
  - **C6.7 Tipografía.** Solo ASCII imprimible más `áéíóúñ¿¡`. Sin emoji, sin «▸», sin «—» ni «…», sin mayúsculas con tilde, sin `ü`.
  - **C6.8 Prueba.** `ui/` no tiene corredor de TS ni se agregan dependencias (ADR 0001). Se escribe `scripts/test-chat.mjs`: arma `ui/src/view-models.ts` con el `esbuild` que ya trae Vite (`ui/node_modules/esbuild`, dependencia transitiva, sin tocar `dependencies`) a un archivo temporal `.mjs` en `os.tmpdir()`, lo importa y corre los chequeos de F1-AC14 a F1-AC19. Se agrega a `ui/package.json` solo el script `"test:chat": "node ../scripts/test-chat.mjs"`.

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
  - **0027**: el chat usa voz de juego por rol con textos fijos y variante determinista (`fnv1a(sessionId) + seq`); `clock()` queda para el HUD y `humanDur` para el chat.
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
- 2026-12-16 (4): voz de juego del chat. El usuario pidió mensajes estéticos y más elaborados «como un juego», y rechazó «Trabajé <1 m». Cambios:
  - la tabla de plantillas de `chatLine` se reescribió en su lugar (2 o 3 variantes por evento, con las de `handback` y `milestone` por rol en C6.4);
  - paso nuevo C6 (C6.1 a C6.8): `humanDur`, `pick` determinista, `voiceOf` con 12 voces, `permissionText` y `scripts/test-chat.mjs`;
  - F1-AC14 a F1-AC20 nuevos (no cambia ningún ID existente);
  - Files to touch: «Otros» pasa de 2 a 4 (`scripts/test-chat.mjs` y el script `test:chat` en `ui/package.json`); `story-feed.ts` suma el cambio de `permissionLine`;
  - el contrato `ChatLine`, `clock()` y los V-AC de Codex no cambian; una línea nueva en el Anexo A le avisa que los textos ya vienen con voz;
  - el respaldo de la pregunta y el texto del permiso cambian; «No se pudo dar por terminada: volvió a trabajar.» se mantiene por F1-AC5.

---

## Revisions (5)
- 2026-12-16 · QA conjunta sobre 459560a: F1-AC9 se mide en la app (no en `office-dump --follow`, que redescubre subagentes cada 15 s) y F1-AC10 busca los datos del fixture, no la propiedad `fixtureOnly` del contrato. Arreglos: Opciones se redibuja cuando cambia el control, y un `delegated` sin agente resuelto muestra la clave del rol legible.

## Revisions (6)
- 2026-12-16: a pedido del usuario, `clock()` ya no devuelve «<1 m» sino «recién» (carteles de islas, casillero y esquina). Casos especiales: «en pausa recién» y «Sesión recién iniciada». Solo cambia el texto que produce Claude; la escena no se toca.

## Revisions (7)
- 2026-12-16: `ChatLine.urgent?: boolean` (opcional, compatible). Lo pone solo la línea local de main.ts (por ejemplo, «No se pudo dar por terminada»). `ChatApi.say` la muestra enseguida, adelante de la cola, y corta la caja que está en pantalla. Las líneas de historia nunca lo llevan. La implementación del lado de `chat.ts` le toca a Codex.

## Revisions (8)
- 2026-12-16 · **Paso C7: Opciones y Consumo en estilo voxel.** El usuario ve las capas de Opciones (`options.ts`, panel del control) y Consumo (`usage-panel.ts`) y el diálogo de activar el control (`optin-dialog.ts`) con el estilo de tablero viejo y «la tipografía vieja horrible». Codex se quedó sin cupo y el usuario autorizó a Claude a tomar este paso (los archivos visuales eran de Codex; se avisa en la nota). Rama `fase1-ui-limpia`, sobre 5eb2e1b. No cambia el contrato ni la lógica.
- **Causa (leída en el código).**
  - `body` fija `font-family: var(--sans)` (`styles.css:9`). `#view` y `dialog.odialog` (que se agrega al `body`) la heredan. Solo los overlays `.voxel-*` y `.layer-back` ponen `var(--mono)` (Monocraft).
  - Los módulos (`.mod`), botones (`.btn`, `.wbtn`, `.obtn`), chips (`.chip`, `.otag`), la lista (`.olist`) y los números (`.bignum`) siguen con el estilo anterior: radio 8 px o 999 px, `text-transform: uppercase` con `letter-spacing: .08em`, texto de 11 px y módulos pegados con solo una línea abajo.
  - Ya existe y se conserva: capa `main#view` a pantalla completa (`styles.css:708`), con columna de 710 px, `overflow:auto` y encabezado pegajoso.
- **Decisión.** Solo CSS, acotado con `body:has(.voxel-canvas)`, en `ui/src/styles.css`, al final del bloque voxel (después de la línea ~760). Sin clases nuevas: se usan `#view[data-view="consumo"|"opciones"]` y las clases que ya dibujan los tres archivos TS. Rechazado: (a) usar las clases `.voxel-dialog`/`.voxel-slot` en el DOM de las capas (obliga a tocar `options.ts` y `usage-panel.ts`, y esas clases son cajas fijas de la escena); (b) cambiar `--sans` o los tokens (rompe `check-tokens` y la vista sin mundo); (c) un archivo CSS nuevo (no hace falta).
- **Files to touch (1 + 1 opcional).**
  - `ui/src/styles.css`: reglas nuevas y ajuste de las de las líneas 708-760.
  - `ui/src/optin-dialog.ts`: una línea en `run()`, `dialog.scrollTop = 0` después de `initial.focus()`, para que el diálogo largo abra mostrando el título y no el final. Sin cambios de lógica.
  - No se tocan `main.ts`, `chat.ts`, `hud.ts`, `scene/**`, `view-models.ts`, `options.ts`, `usage-panel.ts`, `tokens.json`, `scripts/check-tokens.mjs`. No hay inputs ni toggles en estas capas: solo botones, chips, `details/summary`, listas y barras.
- **Reglas visuales (todo con tokens existentes; sin hex, sin `rgb()`, sin `box-shadow`, sin `filter`, sin `text-shadow`, sin animaciones).** Prefijo `S` = `body:has(.voxel-canvas)`.
  1. **Fuente.** `S { font-family: var(--mono); }` (arregla capas, diálogo y avisos de una vez). `S .view, S dialog.odialog { font: 13px/1.4 var(--mono); }`, igual que `.voxel-hud`. Texto secundario 12 px, nunca menos. Peso 400 en todo (Monocraft no tiene otro). `letter-spacing: normal` y `text-transform: none` en todo lo de la capa y el diálogo: no hay mayúsculas con tilde verificadas en Monocraft (C6.7), y «Límite» o «Sesión» en mayúsculas las usarían. Tamaños en px enteros; el número grande (`.bignum__v`) pasa de `--fs-hero` a `32px` fijo (múltiplo de 8). Sin filtros ni suavizado: el texto sale nítido del renderizado normal.
  2. **Cajas duras.** Todo con `border-radius: 0`. Módulo `S .view .mod`: `border: 1px solid var(--line-strong)`, `background: var(--surface)`, `margin: 0 0 var(--gap)`. Encabezado `.mod__head`: `min-height: 32px`, padding 0 12px, `border-bottom: 1px solid var(--line-strong)`, título 13 px `--text`, meta 12 px `--text-2`. Cuerpo `.mod__body`: padding 12 px. La tarjeta del control (`.ocard[data-optin="control"]`) lleva `border-color: var(--muted)`, como el diálogo del chat. `.mod--alert` y `.quota-panel.quota-warning` pasan el borde entero a `--accent` (rojo solo de estado).
  3. **Botones como bloques** (`.btn`, `.wbtn`, `.obtn`, `.layer-back`, también dentro del diálogo). Alto mínimo 32 px, padding 0 12 px, `border: 1px solid var(--line-strong)` con `border-bottom-width: 3px` (grosor de bloque, sin sombra), fondo `--surface`, texto `--text`. Hover: fondo `--surface-2`, borde `--text-2`. `:active`: borde inferior 1 px y `padding-top: 2px` (se hunde sin cambiar el alto). Primario: fondo `--text`, texto `--bg`. Peligro: texto `--accent-strong`, borde `--accent`. `:disabled`: `opacity: .5` como hoy. Las variantes hover/primario/peligro se escriben a mano: `S .view .btn` tiene mayor especificidad que `.btn--primary:hover:not(:disabled)`, así que hay que revisar que ninguna regla vieja gane.
  4. **Chips** (`.chip`, `.otag`): caja de 1 px, radio 0, padding 0 8 px, 12 px, sin mayúsculas. `data-tone="working|alert"` mantienen el rojo (es estado).
  5. **Texto.** `.ointro` pasa a una nota con caja: `background: var(--surface)`, borde 1 px `--line-strong`, padding 8 px 12 px, color `--text-2` (así usa pares ya medidos). `.onote` pasa su fondo a `--surface-2`. `.ohelp`, `.oref`, `.ofrom`, `.phelp`, `.quota-threshold`: 12 px, `--muted` sobre `--surface` (dentro de un módulo). `code.opath`: borde 1 px `--line-strong`, fondo `--bg`, padding 0 4 px. `pre` (`.omarks pre`, el del diálogo): fondo `--bg`, borde 1 px `--line-strong`, 12 px.
  6. **Listas y secciones (Opciones).** `.olist`: sin viñeta, `padding: 0`; cada `li` con `padding: 4px 0` y `border-bottom: 1px solid var(--line-strong)` (el último sin borde), para que las filas «Permiso: prendido» se lean como tabla. `.ostate` en `--text`. `details`/`summary`: `summary` de 32 px de alto, sin triángulo nativo (`list-style: none`), con `::before { content: "+" / ""; }` y `"-"` cuando está abierto (el texto alternativo vacío evita que el lector de pantalla lo lea).
  7. **Consumo.** `.quota-hero` y `.bignum`: `.bignum__v` 32 px, 400; `.bignum__l` 12 px `--muted`, sin mayúsculas. `.seg`: celdas cuadradas de 16 px de alto, `gap: 2px`, con marco `border: 1px solid var(--line-strong)`, `padding: 2px` y fondo `--bg`; rellenas en `--text-2`, y en `--accent` solo si hay alerta (ya lo hace `data-tone`). `.rank`: `grid-template-columns: 24px minmax(0,1fr) 56px max-content`, `padding: 6px 0`, `border-bottom: 1px solid var(--line-strong)`; el nombre sigue con puntos suspensivos y `title`. `.minibar`: 8 px de alto, fondo `--line`, relleno `--text-2`. `.quota-rank-title`: 13 px, `--text`, `border-bottom: 1px solid var(--line-strong)`, sin mayúsculas. `.quota-alert`: se mantiene (caja roja de estado).
  8. **Capa y scroll.** `S .view` conserva `position: fixed; inset: 0`, y suma `overscroll-behavior: contain`. El que hace scroll es `#view`, nunca el `body` ni el canvas. `.layer-head`: pegajoso arriba, fondo `--bg`, `border-bottom: 1px solid var(--line-strong)`, `padding-block: 8px`. La columna sigue en 710 px y, abajo de eso, ocupa todo el ancho menos 16 px por lado.
  9. **Foco.** Sin cambios: el anillo global de 2 px `--focus` con `outline-offset: 2px`; en `.mod` y `.quota-ranks-wrap` se mantiene `-2px` (ya está en la línea 18). Ninguna regla nueva puede poner `outline: none`.
  10. **Diálogo del control** (`S dialog.odialog`). Ancho `min(600px, calc(100vw - 32px))`, `max-height: calc(100vh - 32px)`, `overflow: auto`, padding 16 px, `border: 1px solid var(--muted)`, fondo `--surface`, radio 0 (igual que `.voxel-dialog`). `h2`: 14 px, `border-bottom: 1px solid var(--line-strong)`, `padding-bottom: 8px`, sin mayúsculas. `dt` 12 px `--muted` sin mayúsculas; `dd` `--text-2`. `.ochecks`: sin viñeta nativa, cada ítem con `+` generado como en `summary`. `.oactions`: `position: sticky; bottom: 0`, fondo `--surface`, `border-top: 1px solid var(--line-strong)`, `padding-top: 8px`; si queda pisando el padding, usar `bottom: calc(-1 * var(--space-5))`. `::backdrop` queda como está (`--bg-plate`).
- **Con 900x600.**
  - La columna es de 710 px con 95 px por lado; el alto de 600 px da unas 18 filas por pantalla, y el resto se desplaza dentro de `#view` con el encabezado pegado.
  - El diálogo de activar el control tiene mucho texto: por eso lleva el tope de alto, el scroll propio y las acciones pegajosas, y abre en `scrollTop = 0`.
  - Monocraft es ancho (unos 8 px por carácter a 13 px): las filas de `.rank` (`NN · nombre · barra · «1,2 k tokens · 12 %»`) se apoyan en el nombre con puntos suspensivos, y `.quota-hero` y `.orow` ya hacen wrap.
- **Riesgos.**
  - Monocraft puede verse borroso en tamaños que no sean múltiplos de su grilla: se decide mirando las capturas (13 px y 12 px ya se usan en el HUD; 32 px es el único tamaño nuevo y se baja a 24 px si sale borroso).
  - Se cambia el padding de módulos y filas: el alto del contenido sube. El scroll lo absorbe.
  - Si Codex vuelve y toca `styles.css`, hay conflicto: se anota el paso C7 en la nota de coordinación antes de empezar.
- **Pasos.**
  - C7.1 Anotar en la nota de Obsidian que Claude toma C7 y que se toca `styles.css`.
  - C7.2 Escribir las reglas 1-10 en `styles.css` y revisar con `node scripts/check-tokens.mjs` después de cada bloque.
  - C7.3 Agregar el `dialog.scrollTop = 0` en `optin-dialog.ts`.
  - C7.4 Pasar F1-AC21 a F1-AC28 y sacar las capturas.
- **Criterios.** Se usa **F** (fixture) para las capas y la app real (con `AGENT_OFFICE_SETTINGS_PATH` temporal, como J-AC1) para el flujo del control. Las abreviaturas son `S` = `body:has(.voxel-canvas)`.
  - **F1-AC21 Todo en Monocraft.**
    - Comprobar: abrir Consumo (tocar el bloque de esquina) y Opciones (engranaje), y abrir el diálogo «Activar control…». En DevTools, para cada uno: `[...document.querySelectorAll('#view *, dialog[open] *')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && !/^"?Monocraft/.test(getComputedStyle(e).fontFamily))`, y `document.fonts.check('13px Monocraft')`.
    - Pasa: la lista sale vacía en las tres vistas y `check` da `true` (la fuente cargó de verdad, no es el respaldo `Consolas`).
  - **F1-AC22 Cajas duras y sin estilo viejo.**
    - Comprobar: sobre los mismos elementos, buscar los que tengan `borderTopLeftRadius !== '0px'`, `textTransform !== 'none'`, `letterSpacing` distinto de `normal` y `0px`, `boxShadow !== 'none'`, `fontSize < 12`, `fontWeight !== '400'`, o `filter`/`textShadow` distinto de `none`. Además `git diff 5eb2e1b -- ui/src/styles.css | rg "^\+.*(filter|text-shadow|box-shadow|outline: none|infinite)"`.
    - Pasa: 0 elementos y 0 líneas en las dos capas y en el diálogo.
  - **F1-AC23 Tokens, estilo y contraste.**
    - Comprobar: `node scripts/check-tokens.mjs`; `npm --prefix ui run build`; `git diff --name-only 5eb2e1b`.
    - Pasa: salen `TOKENS ok`, `STYLE ok` y `CONTRAST ok`, con código 0; el build termina bien; el diff lista solo `ui/src/styles.css`, `ui/src/optin-dialog.ts` y `docs/plan.md` (y `docs/` de la nota si se actualiza). Los pares nuevos de texto sobre fondo (por ejemplo `--text` sobre `--surface-2` en el hover) dan ≥4,5 en la cuenta del reporte.
  - **F1-AC24 Rojo solo de estado.**
    - Comprobar: con el control «Apagado» y el consumo bajo el umbral, recorrer `#view *` y contar los que tengan `color`, `backgroundColor` o `borderTopColor` iguales a los valores de `--accent`, `--accent-strong`, `--accent-dim` o `--accent-fill`; después con el control «Activo» y con el consumo sobre el umbral.
    - Pasa: 0 elementos rojos en el primer caso. Incluye el chip «Prendido» del registro de uso: es una opción pasiva, no un estado que pida atención, así que va con un tono neutro existente (revisión 9). En el segundo, rojos solo `.chip[data-tone]` del control, `.btn--danger`, `.mod--alert`, `.quota-warning` (incluido su `.bignum__v` sobre el umbral), `.quota-alert` y las celdas llenas de `.seg[data-tone="accent"]`.
  - **F1-AC25 Teclado, Volver y Escape (camino feliz y borde).**
    - Comprobar: abrir cada capa con teclado (Enter en el engranaje y en el bloque de esquina). Mirar `document.activeElement.dataset.fid`, recorrer con Tab y Shift+Tab, y apretar Escape. Después, con el diálogo del control abierto, apretar Escape una vez y otra vez. Con el foco en `quota-rank-link` o en `optin:enable`, esperar un redibujo (un delta del fixture o un cambio del control) y volver a mirar `data-fid`.
    - Pasa:
      - al abrir, el foco está en `layer:back`;
      - Tab pasa por todos los botones y `summary` en el orden del DOM y ninguno queda con `outlineWidth` distinto de `2px` ni con `outlineStyle: none` al enfocarse con teclado;
      - Escape cierra la capa y el foco vuelve al engranaje o al bloque de esquina;
      - con el diálogo abierto, el primer Escape cierra solo el diálogo y la capa sigue abierta;
      - tras el redibujo, `data-fid` es el mismo y el `scrollTop` de `#view` no cambia.
  - **F1-AC26 El flujo del control sigue andando.**
    - Comprobar: app real con `AGENT_OFFICE_SETTINGS_PATH` temporal y un `settings.json` de prueba. Opciones, «Activar control…», «Cancelar»; otra vez, «Escribir en settings.json y activar»; «Deshacer control…», «Deshacer». Después, con un `settings.json` de JSON roto, «Activar control…» y «Escribir…». `Get-FileHash` del archivo en cada paso.
    - Pasa:
      - con «Cancelar», el hash no cambia y la tarjeta dice «Apagado»;
      - con «Escribir…», la tarjeta dice «Activo», el archivo contiene `--ao-control-hook` y existe el backup propio;
      - con «Deshacer», la tarjeta vuelve a «Apagado» y el hash es el del original;
      - con el JSON roto, aparece «No escribí nada» con `role="alert"` y los botones «Cerrar» y «Reintentar», y el hash no cambia.
  - **F1-AC27 Se sostiene a 900x600.**
    - Comprobar: ventana de 900x600 (y otra de 1670x940). Abrir Consumo, Opciones y el diálogo; en DevTools, `v.scrollWidth <= v.clientWidth` para `#view`, el `getBoundingClientRect()` del diálogo, `dialog.scrollTop` al abrir, el rectángulo de `.oactions` y `document.documentElement.scrollTop`. Desplazar `#view` hasta el final con el fixture del ranking.
    - Pasa:
      - no hay scroll horizontal en ninguna capa ni en el diálogo;
      - el diálogo cabe en la ventana (`top >= 0`, `bottom <= innerHeight`), abre con `scrollTop === 0` y sus botones se ven sin desplazarlo;
      - al desplazar, `.layer-head` queda pegado con `top <= 0`, el `body` no se desplaza (`scrollTop === 0`) y no se ve el mundo por detrás.
  - **F1-AC28 Capturas para el usuario.**
    - Comprobar: guardar en `target/qa-voxel/capas/`: `consumo-1670x940.png`, `consumo-900x600.png`, `opciones-1670x940.png`, `opciones-900x600.png`, `activar-control-900x600.png`; con `scripts/capture-window.ps1` o desde Edge a ese tamaño.
    - Pasa: están los 5 archivos, en cada uno el texto se ve nítido y en Monocraft, sin recortes, y el usuario las aprueba (como J-AC3).
- **Memoria (para cuando termine el run).** Lección: la fuente pixel y el `text-transform: uppercase` no se llevan en español, porque las mayúsculas con tilde no están verificadas en Monocraft; las capas voxel van en minúsculas y mayúsculas normales. Sin ADR nuevo: no cambia la arquitectura (0026 ya cubre lo visual).

## Revisions (9)
- 2026-12-16 · QA final sobre 0562c77. F1-AC24: el chip «Prendido» del registro de uso pasa a un tono neutro y el número grande sobre el umbral queda permitido en rojo. Arreglos de implementación para el ciclo 2:
  - el radio del diálogo;
  - el `.layer-head` fijo con 16 px de hueco;
  - el `.oactions` fijo que deja ver contenido debajo;
  - la base de tiempos del fixture regrabado: tiene que ir relativa al inicio del guion, porque `fixture.ts` suma solo `base`.

## Revisions (10)
- 2026-12-16: el usuario aprobó las capturas de la escena (castillo y cielo), de Opciones, de Consumo y del diálogo de activación en `target/qa-final/captures/`. Con esto pasan J-AC3 y F1-AC28.

## Revisions (11)
- 2026-12-16: se escribieron los ADR propuestos en `docs/decisions/`: 0021 (dar por terminada en el core), 0022 (última señal de vida con hora), 0023 (etapas cierran con el turno), 0024 (segundo plano), 0025 (eventos de historia) y 0027 (voz de juego del chat, con `ChatLine.urgent` de la revisión 7). El 0026 es el de Codex y no se tocó. Las 5 lecciones del run están en `docs/lessons-learned.md`. Solo documentación.

## Revisions (12)
- 2026-12-16: se agrega la sección **Fase 1.1** (abajo), con dos arreglos que salieron con datos reales sobre 664369c: los subagentes terminados con «recién · 0 tokens» y una isla por rol. Los IDs son `F11-AC<n>`. No cambia ningún AC anterior.

## Fase 1.1 · Subagentes terminados con datos reales + una isla por rol

> Rama `fase1-ui-limpia` (PR #7), sobre 664369c. Carril Claude. **La escena no cambia** (`ui/src/scene/**`, `hud.ts`, `chat.ts`, `styles.css` y `world-api.ts` quedan como están).

### Handoff (Fase 1.1)

#### Goal
1. Los subagentes terminados que se muestran tienen inicio, fin y tokens reales, nunca «recién · 0 tokens».
2. El mundo muestra **una isla por rol**. Cada isla tiene el estado de su instancia más relevante, un contador de llamadas («Tester x4») y el tiempo y los tokens sumados de todas las llamadas.

#### Context
- **Causa del bug 1** (`office.rs`, `add_sub`, ~530):
  - el transcript solo se parsea si `sf.mtime_ms >= cutoff` (`now − active_window_minutes`, 30 min por defecto);
  - si no, el tracker nace con `started_at = now` (`AgentTracker::new`, `reducer.rs:80-93`), se llama a `mark_done(now)` (`activity_since = now`) y los tokens quedan en 0 con `partial = true`;
  - la isla muestra `clock(lastActivityAt − startedAt)` (`view-models.ts:160-168`), donde `lastActivityAt = mtime` es menor que `startedAt = now`. El resultado negativo da «recién».
- **Evidencia** (`office-dump` sobre una sesión real): 7 de los 8 subagentes mostrados tienen `startedAt` igual a la hora del dump y los tokens en 0. Los archivos pesan de 0,35 a 7,4 MB, y `max_initial_read_bytes` es de 8 MiB.
- **Archivado hoy, en el core** (`views`, `office.rs:872-889`): los Done se ordenan por `last_activity_at` y quedan los `max_done_shown` (8) más recientes. El resto se cuenta en `archived_done`, a nivel de instancia. Tres tests existentes lo fijan (`qa_extra.rs:301`, `tasks.rs:475`, `tasks.rs:696`).
- **Por qué no alcanza con agregar solo en la vista:** la UI recibe como mucho 8 instancias terminadas por sesión. Con eso no puede contar «x12» ni sumar el tiempo y los tokens de las instancias archivadas. Por eso el core suma **totales por rol** (un campo aditivo) y sigue siendo por agente. La vista arma las islas por rol.
- **Escena** (`scene/index.ts`):
  - usa `IslandModel.agentId` como clave opaca (islas, etiquetas, rutas);
  - valida `relay` con `to.parentId === from.agentId` para `spawn` y `from.parentId === to.agentId` para la vuelta (697-698);
  - no vuelve a expandir una isla que ya existe (704);
  - conserva el centro de una isla que ya existe (`voxel-layout.ts:55`);
  - la etiqueta es `name` más `timeText · tokensText` (192-195).
  
  Con ids de rol estables y relevos traducidos, no hace falta tocarla.
- **Lecciones aplicadas:**
  - un fixture regrabado usa offsets desde el inicio del guion;
  - el core emite `delegated` antes de que exista el archivo del sub;
  - no se usan mayúsculas con tilde ni glifos sin verificar en Monocraft.

#### Constraints
- Solo lectura sobre `~/.claude`. No se agregan dependencias (ADR 0001). Los campos nuevos del core son aditivos y los tests existentes no se modifican.
- ADR 0004/0008: ≤500 MB privados y ≤40 MB de host, render a demanda. Las sesiones que se descartan (`add_if_alive` rechazada o `try_add_waiting` sin espera) **no leen ningún subagente de más**.
- Lectura al arrancar, por sesión que se queda:
  - se parsean como mucho `max_done_shown` subagentes viejos;
  - cada uno lee como mucho `max_initial_read_bytes`;
  - entre todos suman como mucho `4 × max_initial_read_bytes` (32 MiB con los valores por defecto): los cortos toman lo que necesitan y los largos se dividen el resto en partes iguales;
  - se leen de a uno.
- Ningún subagente sin parsear tiene `started_at = now`.
- El contrato `WorldModel` / `IslandModel` / `RelayEvent` / `WorldApi` no cambia de forma. `ChatLine` sigue siendo por instancia.
- La escena, `hud.ts`, `chat.ts` y `styles.css` no se tocan (carril Codex).

#### Files to touch
- **Core (5):**
  - `crates/office-core/src/office.rs`
  - `crates/office-core/src/reducer.rs`
  - `crates/office-core/src/discovery.rs`
  - `crates/office-core/src/model.rs`
  - crear `crates/office-core/tests/fase11.rs`
- **UI (5):**
  - `ui/src/types.ts`
  - `ui/src/view-models.ts`
  - `ui/src/main.ts`
  - `ui/src/dev/fixture.ts`
  - crear `ui/src/dev/islas-roles.ndjson`
- **Otros (4):**
  - `scripts/simulate.mjs`
  - crear `scripts/test-world.mjs`
  - `ui/package.json` (solo el script `test:world`)
  - `README.md` (un párrafo)
- **Carril Codex:** nada obligatorio. Queda un pedido opcional en «Open questions» (el glifo «×»).

#### Out of scope
- Cambiar `archived_done` del core o los defaults de `max_done_shown` y `active_window_minutes`.
- Parsear las instancias archivadas para sumar sus tokens (ver «Open questions» 1).
- Cambiar la escena o el contrato.
- Agrupar por rol en el chat o en la historia.
- Merge a `main` o push.

#### Acceptance criteria
**Preparación:**
- **R2** = `node scripts/simulate.mjs --root $tmp --scenario islas --with-history --hold`.
- **R3** = `node scripts/simulate.mjs --root $tmp --scenario islas --answer --repeat --hold`.
- **D** y **F**, como en Fase 1. **FR** = F con `&roles=1`.
- Nunca se usa el `~/.claude` real.

- **F11-AC1 Build y regresión**
  - Comprobar: `cargo test -p office-core`; `cargo test -p agent-office --lib`; `npm --prefix ui run build`; `node scripts/check-tokens.mjs`; `npm --prefix ui run test:chat`; `git diff --name-only --diff-filter=MD 664369c -- crates/office-core/tests`.
  - Pasa: todos salen con código 0 y el diff no imprime nada.
- **F11-AC2 Tests nuevos**
  - Comprobar: `cargo test -p office-core --test fase11 -- --list`, y después correrlos.
  - Pasa: están los 7 tests de K5 y todos pasan.
- **F11-AC3 Terminados con datos reales**
  - Comprobar: R2 y D.
  - Pasa, en «Sim Historia»:
    - hay exactamente 8 agentes `done`, y su `archivedDone` es 2;
    - cada uno tiene `startedAt` y `lastActivityAt` iguales a `EXPECT hist <id> start=… end=…` (±1 s) y `countedTenths` igual a `tokens × 10`;
    - ningún agente de la salida tiene `startedAt` a menos de 60 s de la hora del dump ni `startedAt > lastActivityAt`;
    - `roleTotals` suma `calls` = 10.
- **F11-AC4 Tope de bytes y respaldo**
  - Comprobar: los tests `done_parse_respects_byte_budget` y `unparsed_start_falls_back_never_now`.
  - Pasa:
    - con `max_initial_read_bytes = 4096` se leen todos los subagentes que se muestran, y entre todos no pasan de 16 KiB: el corto entero y los largos en partes iguales, con `tokensPartial`;
    - uno cuya última línea no entra en su parte queda sin leer: tokens en 0, `tokensPartial` y `startedAt` igual a su primera marca de tiempo;
    - un archivo sin una línea completa en los primeros 16 KiB nunca da `startedAt > mtime` ni `now`.
- **F11-AC5 Costo de arranque**
  - Comprobar:
    - R2 con `--history-mb 3` (10 archivos de unos 3 MB);
    - `cargo build --release -p office-core --bin office-dump`;
    - tres veces `Measure-Command { target\release\office-dump --once --claude-dir $tmp --usage-dir $u }`;
    - la app release apuntando a `$tmp` y `scripts/measure-resources.ps1 -Seconds 60`.
  - Pasa: la mediana es ≤2,0 s, `privateMB` ≤500 y el host ≤40 MB.
- **F11-AC6 Isla por rol (lógica)**
  - Comprobar: `node scripts/test-world.mjs` (o `npm --prefix ui run test:world`).
  - Pasa: imprime `CHECK merge ok`, `CHECK id ok`, `CHECK mark ok`, `CHECK totals ok`, `CHECK parent ok`, `CHECK cycle ok`, `CHECK archived ok`, `CHECK relay ok` y `CHECK shape ok`, ninguna línea `FAIL`, y sale con código 0. Los casos están en U4.
- **F11-AC7 Core sigue por agente**
  - Comprobar: R3 hasta `DONE islas`; D; `office-dump --story <sid>`.
  - Pasa:
    - `agents` tiene 2 instancias de cada rol (architect, engineer, test-engineer), con ids distintos;
    - `roleTotals` tiene `calls: 2` para esos 3 roles;
    - la historia tiene 2 `delegated` hacia cada rol, y el segundo coder→tester va de `EXPECT repeat coder2` a `EXPECT repeat tester2`.
- **F11-AC8 Se ve una isla por rol**
  - Comprobar: la app durante R3, y después FR (una vuelta). En DevTools: `__ao.world()` y `world.debug()` (F3) antes y después del tramo repetido.
  - Pasa:
    - al final hay exactamente 3 islas de subagente, con `agentId` `role:<key>` y `name` terminado en ` x2`;
    - la isla del tester tiene `parentId` = la isla del coder;
    - `islands` = 4 en F3;
    - durante el tramo repetido, `expansions` no sube y `packets` sube exactamente en la cantidad de relevos del tramo (FR: 6).
- **F11-AC9 Estado activo y totales**
  - Comprobar: FR, en el paso donde el tester #2 trabaja y el #1 ya terminó; después, al final.
  - Pasa:
    - en el primero, la isla del tester tiene `mark: "work"` y su `timeText` es igual a `clock(trabajado #1 + (now − startedAt #2))`;
    - al final tiene `mark: "done"` y `tokensText` igual a la suma de las dos instancias.
- **F11-AC10 Chat por instancia**
  - Comprobar: FR; `__ao.story()` al final.
  - Pasa:
    - las líneas del tramo tienen `speakerAgentId` = el id de la instancia (`fx-arch-2`, …), no `role:…`;
    - al tocar una caja, la cámara va a la isla del rol (`islandIdOf`, cubierto en `CHECK relay`).
- **F11-AC11 La escena no se tocó**
  - Comprobar: `git diff --name-only 664369c -- ui/src/scene ui/src/hud.ts ui/src/chat.ts ui/src/styles.css ui/src/world-api.ts`.
  - Pasa: no imprime nada.
- **F11-AC12 Sin regresión de Fase 1**
  - Comprobar: F sin `roles`, y R sin `--repeat` ni `--with-history`.
  - Pasa:
    - F1-AC8, F1-AC10 y F1-AC20 siguen pasando;
    - los nombres de las islas no llevan contador, porque cada rol se llama una vez;
    - `rg -c "islas-roles|fx-arch-2" ui/dist` da 0.
- **F11-AC13 Docs**
  - Comprobar: `rg -n "isla por rol|x2|roleTotals" README.md`.
  - Pasa: hay ≥2 resultados.

### Design decisions and trade-offs (Fase 1.1)
- **Hidratar después de decidir, no al leer.** `add_session` crea los subagentes viejos sin parsear (`Skip`), con tiempos provisorios iguales al `mtime`. Solo cuando la sesión se queda (`add_if_alive` o `try_add_waiting` con `keep == true`), `hydrate_finished` parsea los `max_done_shown` más recientes por `mtime`. Así una sesión que se descarta no lee nada de más.
  - El tope se reparte entre todos ellos: los cortos toman lo que necesitan y los largos se dividen el resto en partes iguales. Antes se gastaba del más nuevo al más viejo, y el que no entraba se mostraba con 0 tokens.
  - Si ya hay terminados recientes leídos, ocupan lugares: el tope va primero a los viejos que entran en los lugares libres, y lo que sobra a los que quedan archivados.
  - `views()` muestra con el mismo orden con que se lee (`finished_order`): primero los leídos, después por `mtime` descendente y por id. Un agente que se retomó cuenta por su último `mtime`, no por su primer cierre.
  - Rechazado: parsear dentro de `add_sub`. Leería hasta 64 MiB por cada sesión sondeada y descartada en el escaneo de 240 min.
- **Modo explícito** `enum SubRead { Live, Finished, Skip }` en lugar del `cutoff`:
  - `Live` es lo de hoy cuando `parse = true`;
  - `Finished` parsea y después termina el sub en su último evento (`finish_at(last_activity_at)`), aunque el resultado del spawn haya quedado antes de la cola de Main;
  - `Skip` no lee, y deja el sub terminado en su `mtime`.
- **Inicio barato para los no parseados:** se usa la primera marca `timestamp` de los primeros 16 KiB; si no hay, la fecha de creación del archivo; si no, el `mtime`. Siempre es `≤ mtime` y nunca `now`. Se calcula en la hidratación (sesiones que se quedan) y en el reescaneo de `poll`.
  - Rechazado: usar siempre la fecha de creación. Copiar el archivo la cambia.
- **Totales por rol en el core, islas en la vista.** `SessionView.role_totals` cubre **todos** los subs, incluidos los archivados. La vista usa `s.agents` para el estado y `roleTotals` para el contador y las sumas. Se mantiene el core por agente, porque la historia, las esperas y los permisos usan ids de agente, y no cambia `archived_done`.
  - Rechazado: que el core mande todas las instancias. Rompe 3 tests y agranda cada snapshot.
  - Rechazado: agrupar solo con lo visible. El contador mentiría con más de 8 terminados.
- **Id de isla** = `role:<role.key>`. `main` sigue siendo `main`. Un sub sin meta todavía (`subagent`) va a la isla `role:subagent` hasta que llega su rol.
- **Relevos y foco** se traducen en `main.ts` con funciones puras de `view-models.ts`. La escena sigue recibiendo ids opacos.
- **Contador en ASCII:** `"<label> x<n>"`, solo si `n > 1`. «×» no está verificado en Monocraft (ver «Open questions» 2).

**Contrato nuevo** (aditivo; `world-api.ts` no cambia):
```rust
// model.rs
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleTotal { pub key: String, pub calls: u32, pub done_worked_ms: i64, pub counted_tenths: u64, pub tokens_partial: bool }
// SessionView: #[serde(default, skip_serializing_if = "Vec::is_empty")] pub role_totals: Vec<RoleTotal>,  // ordenado por key
```
```ts
// types.ts
export interface RoleTotal { key: string; calls: number; doneWorkedMs: number; countedTenths: number; tokensPartial: boolean }
// SessionView: roleTotals?: RoleTotal[]
// view-models.ts
export function islandIdOf(s: SessionView | null, agentId: string): string          // "main" → "main"; instancia conocida → `role:${role.key}`; si no, agentId
export function islandRelay(s: SessionView, ev: RelayEvent): RelayEvent | null      // traduce from/to; null si caen en la misma isla
```

### Risks and edge cases (Fase 1.1)
- **Tokens de instancias archivadas sin parsear.** Si al arrancar hay más de 8 terminados viejos, la suma de tokens del rol no los incluye. `tokensPartial` lo marca. El contador y el tiempo sí son completos, porque el tiempo usa el inicio barato y el `mtime`. Mientras la app corre, todo sub nuevo se parsea (`Live`).
- **Costo:** como mucho 32 MiB por sesión que se queda, de a un archivo por vez. Con más de 4 transcripts largos, cada uno lee menos de 8 MiB (con 8, 4 MiB): sus tokens y su tiempo son los de esa parte y `tokensPartial` lo marca. El pico transitorio es de unos 8 MiB más el parseo. Lo mide F11-AC5. Si se pasa, se baja el factor de 4 a 2.
- **El padre de una isla cambia entre llamadas** (tester lanzado por Main y después por el coder). La ruta se rearma y el centro queda donde estaba. Una vuelta de una instancia vieja cuyo padre ya no es el de la isla se descarta en la escena, así que no sale ese paquete. Se acepta.
- **Ciclos:** coder→tester→coder entre representantes, o coder→coder. La vista rompe el ciclo (U2) y un relevo que cae en la misma isla se descarta (`null`).
- **Padre archivado:** si la instancia padre no está en `s.agents`, la isla cuelga de `main`.
- **Isla `role:subagent` pasajera:** si el meta llega tarde, aparece y se va. Ya pasaba algo parecido por agente.
- **`WorldModel.archived` pasa a contar islas**, no instancias. El cartel «+N archivadas» de Main cuenta islas. Sin `roleTotals` (fixture viejo), se usa `archivedDone` como hoy.
- **Tests existentes:** si alguno asume subs viejos sin parsear o con inicio `now`, hay que avisar y no editarlo.
- **Fixture:** el tramo nuevo va en un archivo aparte, detrás de `roles=1`, para no mover F1-AC10 (≤120 s) ni F1-AC20 (9 líneas).

### Ordered steps (Fase 1.1)
**K. Core**
- K1. `reducer.rs`: agregar `pub fn finish_at(&mut self, t: i64)`. Limpia `pending`, pone `activity = Done` y `activity_since = t`, aunque ya esté Done. `mark_done` no cambia.
- K2. `discovery.rs`:
  - `pub fn first_ts(path: &Path, max_bytes: usize) -> Option<i64>`: lee como mucho `max_bytes` desde el inicio; para cada línea completa (como mucho 8), hace `serde_json::from_slice` a una struct local `{ timestamp: Option<String> }` y llama `line::parse_ts`; devuelve la primera mayor que 0;
  - `pub fn created_ms(path: &Path) -> Option<i64>` (`metadata().created()`).
- K3. `office.rs`:
  - `enum SubRead { Live, Finished, Skip }`; `const DONE_PARSE_BUDGET_FACTOR: u64 = 4;` y `const HEAD_TS_BYTES: usize = 16 * 1024;`; `Sub` suma `skipped: bool`.
  - `add_sub(&mut self, sf: SubFiles, mode: SubRead, now: i64, max_initial: u64, announced: bool)`:
    - `Live`: igual que hoy con `parse = true`.
    - `Finished` y `Skip`: antes de leer, `started_at`, `last_activity_at` y `activity_since` = `sf.mtime_ms`.
    - `Finished`: `LastBytes(max_initial)`, `read_agent` y después `finish_at(last_activity_at)`. `tokens.partial` = `truncated_start`.
    - `Skip`: `StartAt::End`, `finish_at(sf.mtime_ms)`, `partial = true`, `skipped = true` y `resolve(now)`.
  - `fn cheap_start(&mut self, id: &str)`: `started_at = first_ts(path, HEAD_TS_BYTES).or_else(|| created_ms(path)).filter(|t| *t > 0 && *t <= mtime).unwrap_or(mtime)`.
  - `fn hydrate_finished(&mut self, keep: usize, max_initial: u64, now: i64)`:
    - toma los subs con `skipped`, ordenados por `mtime` descendente y después por id (`finished_order`, el mismo orden de `views()`);
    - elige los primeros `keep` que se pueden abrir. Cada uno necesita `min(len del archivo, max_initial)`, y `split_bytes` reparte el presupuesto (`max_initial × DONE_PARSE_BUDGET_FACTOR`): los cortos toman lo que necesitan y los largos se dividen el resto en partes iguales. Se reparte primero entre los que entran en los lugares que dejan los terminados ya leídos, y lo que sobra entre los demás;
    - de a uno, saca el `Sub`, arma su `SubFiles` (`agent_id`, `tail.path`, `meta_path`, `mtime`) y llama `add_sub(…, Finished, …)` con su parte como tope. Si en su parte no hay ninguna línea completa, vuelve a quedar `skipped`;
    - a todos los que quedan con `skipped`, les aplica `cheap_start`.
  - Llamadas:
    - `add_session`: `Live` si `mtime >= cutoff` y `Skip` si no;
    - `add_if_alive` y `try_add_waiting`: después de `keep == true`, `hydrate_finished(cfg.max_done_shown, cfg.max_initial_read_bytes, now)`;
    - reescaneo de `poll` (~1699): `Live` o `Skip` con el mismo criterio, y a `Skip` le aplica `cheap_start` enseguida;
    - `Class::Sub`: `Live`.
- K4. `model.rs` y `office.rs`:
  - `RoleTotal` y `SessionView.role_totals` (contrato de arriba);
  - en `views()`, se arma un `BTreeMap<key, RoleTotal>` sobre **todos** los `self.subs`: `calls += 1`, `counted_tenths += tokens.counted_tenths()` y `tokens_partial |= tokens.partial`; si es Done, `done_worked_ms += max(0, last_activity_at − started_at)`.
- K5. `tests/fase11.rs` (con los helpers de `fase1.rs` copiados; `filetime` ya es dev-dependency):
  - `finished_sub_shown_gets_real_times_and_tokens`
  - `finished_sub_done_at_last_event` (`activity_since == last_activity_at`)
  - `finished_subs_parse_capped_by_max_done_shown` (10 viejos: 8 con tokens, `archived_done == 2`, `calls == 10`)
  - `unparsed_start_is_first_timestamp` (con `max_done_shown = 1`, el `done_worked_ms` del rol incluye `mtime − primer ts` del no parseado)
  - `done_parse_respects_byte_budget`
  - `unparsed_start_falls_back_never_now` (primera línea de 20 KiB)
  - `role_totals_count_all_instances` (3 testers, 2 viejos y 1 vivo, más 1 coder; ordenado por key; serializa `roleTotals` y no aparece sin subs)

**U. UI (Claude)**
- U1. `types.ts`: agregar `RoleTotal` y `roleTotals?`.
- U2. `view-models.ts`:
  - `islandIdOf` e `islandRelay` (firmas de arriba; `import type { RelayEvent } from "./world-api"`).
  - `worldModel` agrupa `s.agents` sin Main por `role.key`. Por grupo:
    - **rep** = el que trabaja con `activitySince` más reciente; si no hay, el no terminado con `startedAt` más reciente; si no, el de `startedAt` más reciente (empate por id);
    - **mark** = `work` si alguno trabaja, `wait` si alguno no terminó, y si no `done`; `statusText = agentStatus(rep.activity)`;
    - **calls** = `max(rt.calls, n)`, donde `rt` es el `roleTotals` de esa clave, o `n` si no hay;
    - **tenths** = `max(rt.countedTenths, Σ visibles)`, o `Σ visibles` si no hay `rt`;
    - **trabajado** = `rt.doneWorkedMs` (o `Σ` de los terminados visibles de `lastActivityAt − startedAt`) más `Σ` de los no terminados de `now − startedAt` (pisos en 0);
    - **IslandModel**: `agentId: role:<key>`, `roleKey: key`, `name: calls > 1 ? \`${agentName(rep)} x${calls}\` : agentName(rep)`, `timeText: clock(trabajado)`, `tokensText: \`${tokensShort(tenths / 10)} tokens\``, `startedAt: min(startedAt)`;
    - **parentId** = `islandIdOf(s, rep.parentId ?? "main")`, o `main` si el padre no es una isla del modelo.
  - Ciclos: en orden de `startedAt`, se sigue la cadena de padres de cada isla con un `Set`; si vuelve a ella misma, su `parentId` pasa a `main`.
  - Las islas se ordenan por `startedAt` y después por `agentId`.
  - `activeAgentId` = `islandIdOf(s, activeAgent(s)?.id)`, o `null`.
  - `archived` = cuántas claves de `roleTotals` no tienen isla; sin `roleTotals`, `s.archivedDone`.
  - `islandOf`, `cornerModel` y `chatLine` no cambian.
- U3. `main.ts`:
  - en `relays()`, cada `world.relay(x)` pasa a `const r = islandRelay(sel, x); if (r) world.relay(r);`;
  - `chat.onSpeaker((id) => world.focus(islandIdOf(store.selected(), id)))`;
  - en `syncWorld`, se guarda el último modelo, y en DEV `__ao.world = () => lastWorld`.
- U4. `scripts/test-world.mjs`: mismo armado que `test-chat.mjs` (esbuild de `ui/node_modules`). Arma `SessionView` sintéticas. Checks:
  - `merge`: 2 testers dan 1 isla con id estable antes y después del segundo;
  - `id`: `islandIdOf` para main, una instancia y un id desconocido;
  - `mark`: work si uno trabaja, wait si uno espera y el otro terminó, done si todos terminaron;
  - `totals`: con y sin `roleTotals`, `calls` 12 con 2 visibles, el tiempo con uno vivo y `x` solo si `n > 1`;
  - `parent`: un tester anidado cuelga de `role:<coder>`, y con el padre archivado cuelga de `main`;
  - `cycle`: coder↔tester y coder→coder terminan en `main`, sin bucle;
  - `archived`: 3 claves y 2 islas dan 1; sin `roleTotals`, da `archivedDone`;
  - `relay`: spawn coder#2→tester#2 da `role:coder→role:tester`, handback al revés, y mismo rol da `null`;
  - `shape`: las claves de `IslandModel` son exactamente las 9 de hoy y las de `WorldModel` las 8.
  
  En `ui/package.json` se agrega solo `"test:world": "node ../scripts/test-world.mjs"`.

**S. Simulador, fixture y docs**
- S1. `simulate.mjs`, escenario `islas`:
  - `--with-history [--history-mb n]`: sesión «Sim Historia» con un Main reciente (una línea con hora `now`) y 10 subagentes (roles alternados entre architect, engineer y test-engineer):
    - cada uno tiene `start_i = now − 2 h + i·5 min`, un `usageLine` de `(i+1)·1000` de entrada y 500 de salida, y `endTurn` en `start_i + 3 min`;
    - el `toolUse` y el `toolResult` correspondientes van en Main;
    - `fs.utimesSync` pone el `mtime` = el fin;
    - `--history-mb` rellena con líneas `user` sin `usage` hasta n MB;
    - imprime `EXPECT hist <agentId> start=<ms> end=<ms> tokens=<contados>` para los 8 más nuevos y `EXPECT hist-archived 2`.
  - `--repeat` (implica `--answer`): P7, prompt nuevo y Main lanza al architect #2; P8, el #2 vuelve y Main lanza al coder #2 en primer plano, que lanza al tester #2; P9, el tester #2 vuelve al coder #2, el coder #2 vuelve a Main y `end_turn`. Imprime `EXPECT repeat arch2|coder2|tester2 <agentId>`.
  - Actualizar el comentario de uso (línea 60).
- S2. `ui/src/dev/islas-roles.ndjson`:
  - se escribe a mano con la misma forma de mensaje que `islas.ndjson`, con `t` posteriores a su último `t` (cada 2-3 s) y offsets relativos al guion;
  - agentes `fx-arch-2`, `fx-coder-2` y `fx-tester-2`, con el mismo `role` que sus pares;
  - lleva 6 relevos (spawn Main→arch2, report arch2→Main, spawn Main→coder2, spawn coder2→tester2, report tester2→coder2, report coder2→Main), con su `story` (`seq` siguiendo el último) y `turnEnded`;
  - un paso donde el tester #2 trabaja mientras el #1 está `done`.
  
  En `fixture.ts`, se agrega `import rolesRaw from "./islas-roles.ndjson?raw"`, y se concatena al guion solo si `query.get("roles") === "1"`. Se documenta en la cabecera.
- S3. `README.md` (Interface): un párrafo sobre la isla por rol, el contador «x2», los totales sumados y `roleTotals`.
- V. Correr F11-AC1 a F11-AC13 y anotar en la nota de coordinación «Fase 1.1 <hash>»: la escena no se tocó y el contrato no cambió.

### Open questions and assumptions (Fase 1.1)
1. **Supuesto, para confirmar:** los tokens de las instancias archivadas sin parsear no se suman a la isla de su rol (`tokensPartial`). Si el usuario quiere sumas exactas desde el arranque, `hydrate_finished` puede parsear todos los terminados de los roles visibles dentro del mismo tope de 32 MiB.
2. El contador usa «x2» en ASCII. Si Codex (o una captura) confirma que Monocraft tiene «×» (U+00D7), se cambia solo la cadena en `worldModel`.
3. **Supuesto:** el estado y el padre de la isla salen del representante (el que trabaja, si no el último). El tiempo es la suma de duraciones, no el tiempo de reloj desde la primera llamada.
4. Control opcional del usuario, solo lectura: `office-dump --once` sobre su sesión real, para confirmar que ya no aparece «recién · 0 tokens». No es un AC, por la regla de no usar el `~/.claude` real.

### Memory (Fase 1.1)
- Records para cuando termine el run:
  - **0028**: una isla por rol. El core suma `role_totals` sobre todos los subs y sigue por agente; la vista arma las islas (`role:<key>`) y traduce relevos y foco.
  - **0029**: los subagentes terminados se hidratan después de decidir que la sesión se queda: los `max_done_shown` más nuevos, con un tope de `4 × max_initial_read_bytes`. Un sub sin leer nunca tiene inicio `now`.
- Lecciones:
  - (1) Un valor por defecto `now` para datos que no se leyeron se ve como «recién»: el respaldo tiene que ser un dato del archivo (`mtime` o primera marca).
  - (2) Si el core recorta una lista, la UI no puede agregar sobre ella: los totales van en el core.

## Revisions (13)
- 2026-12-16 · QA Fase 1.1: en transcripts reales, la primera hora de los primeros 16 KiB puede ser horas anterior al inicio real del subagente, porque el archivo arrastra contexto previo. Con eso las islas por rol inflaban el tiempo de los archivados («Coder x7 · 15 h 45 m»). Decisión del orquestador: el inicio barato es el **más tardío** entre la primera hora y la creación del archivo, nunca después del mtime. Si la creación no está disponible, vale la primera hora. Test nuevo en `tests/fase11.rs` con una primera hora antigua en un archivo recién creado.

## Revisions (14)
- 2026-12-16 · Con la revisión 13, los testers de la sesión real seguían en 732 min. Hay un archivado que fue retomado horas después: entre la creación del archivo y su última escritura pasaron 521 min, casi todos en espera. Las horas de archivo de una instancia sin leer no dicen cuánto trabajó. Decisión del orquestador: una instancia archivada sin leer suma una llamada pero **no suma tiempo**, igual que ya pasaba con los tokens, y el total queda parcial. El tiempo de la isla es la suma de las instancias leídas. Resultado en la sesión real: architect 10,7 min, engineer 19,8 min y tester 130,3 min. `unparsed_start_is_first_timestamp` ahora espera 3 min (solo la instancia leída).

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
   - Los textos ya llegan en voz de juego (por rol, ≤90 caracteres después del prefijo `"<speaker>: "`, solo ASCII y `áéíóúñ¿¡`). Seguí sacando el prefijo y escribiendo el resto; no los reescribas ni les agregues símbolos.
   - **No hay panel de chat fijo.** El historial va detrás del botón chico, oculto por defecto (`toggleHistory`), y reemplaza a la timeline.
   - Las esperas son diálogos que **no** se desvanecen hasta que se decide. Muestran las opciones que dibuja Claude.
7. **Ventana baja.** Con tamaños chicos, Main, el agente activo y su ruta siguen siendo legibles.

**Criterios (V-AC).**
- Los criterios marcados «(enmendado por 0028)» siguen la [decisión 0028](decisions/0028-islas-grandes-camara-libre.md) y se verifican a medida que llegan las fases de [docs/plan-visual-islas.md](plan-visual-islas.md); F11 los verifica todos.
- **V-AC1 Solo voxels.** (enmendado por 0028)
  - Comprobar: `rg -n "SphereGeometry|CylinderGeometry|ConeGeometry|TorusGeometry|CapsuleGeometry|ExtrudeGeometry|bevel|EffectComposer|RenderPixelatedPass" ui/src/scene`, y abrir F3.
  - Pasa: 0 resultados, y F3 muestra `voxels <n> islands <m>`. Toda la geometría sale de caras de cubo unitario, en mallas o `BoxGeometry(1,1,1)` instanciada.
- **V-AC2 Texturas propias.** (enmendado por 0028)
  - Comprobar: el código y DevTools.
  - Pasa:
    - cada textura es de 16x16 en `DataArrayTexture`, con `NearestFilter` al ampliar y `NearestMipmapLinearFilter` al achicar;
    - existe `ui/src/scene/TEXTURES.md` con la autoría;
    - no hay archivos de Minecraft.
- **V-AC3 Identidad de las islas.**
  - Comprobar: una captura por rol (≥6), con las etiquetas ocultas (F4).
  - Pasa: F3 muestra un `recipeId` distinto por rol, y el usuario las distingue sin leer.
- **V-AC4 Main.**
  - Pasa:
    - Main mide ≥2× la altura de cualquier otra isla;
    - el título y el tiempo de su cartel son iguales a los de `WorldModel`.
- **V-AC5 Luz y paleta.** (enmendado por 0028)
  - Comprobar: `node scripts/capture-web.mjs` en la pose `hero`, sin trabajo y con trabajo.
  - Pasa:
    - sol con sombra en la isla en foco, niebla clara y AO visible en los rincones;
    - `accentPct` ≤0,3 sin trabajo y >0 con trabajo (el latido).
- **V-AC6 Relevos.**
  - Comprobar: F con F3 (`packets` y `pulses` son acumulativos).
  - Pasa:
    - cada `relay` crea 1 paquete en el sentido correcto, que llega en ≤1,5 s, y 1 latido en el destino;
    - las otras rutas quedan tenues;
    - el tramo entre hermanos aparece solo con `fixtureOnly`.
- **V-AC7 Etiquetas.** (enmendado por 0028)
  - Pasa:
    - las etiquetas son DOM, con la fuente pixel y en px enteros;
    - F3 muestra `labels overlap=0`;
    - ninguna etiqueta visible para una isla detrás de la cámara o tapada por otra.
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
- **V-AC11 Ventana baja.** (enmendado por 0028)
  - Comprobar: tamaños 1200x600, 900x600 y 1670x940.
  - Pasa:
    - F3 muestra `fit main=ok active=ok route=ok`;
    - el bloque de esquina, el selector y las cajas de chat no tapan a Main ni al agente activo;
    - vale en la pose general (tecla Inicio) y cuando la cámara vuelve sola; si el usuario movió la cámara, la app no se la saca.
- **V-AC12 Presupuestos.** (enmendado por 0028)
  - Comprobar: build release y `measure-resources.ps1 -ProcessId <pid> -Seconds 60`.
  - Pasa:
    - CPU ≤3,0 % con el ambient por defecto, ≤1,0 % trabajando con `ambientFps:0`, ≤0,3 % en reposo con `ambientFps:0` y ≤0,3 % minimizada;
    - `privateMB` ≤500;
    - F3 `calls` ≤150, sombra incluida;
    - ≤16 ms en el hilo principal por isla nueva;
    - mallado de las 8 recetas en el worker ≤1.500 ms;
    - ≤1,5 millones de triángulos en la pose general con 12 islas;
    - los límites de CPU se miden sin tocar la cámara (mientras se mueve, sin límite);
    - `frames` quieto durante 30 s de reposo.
- **V-AC13 Capturas** (enmendado por 0028), en `target/qa-voxel/`:
  1. vista general, a 1670x940;
  2. un acercamiento donde se vean los bloques y los píxeles;
  3. una secuencia de 5 frames de un relevo: lanzar, paquete, latido, informe, vuelta;
  4. la ventana baja, a 900x600;
  5. `hero`, `main-close` e `island-close` en `target/qa-visual/`, con `scripts/capture-web.mjs`.
- **V-AC14 Accesibilidad.** (enmendado por 0028)
  - Pasa:
    - `CONTRAST ok` para el HUD y el chat;
    - el texto siempre va sobre una placa, nunca directo sobre una textura;
    - el anillo de foco es de 2 px y se ve;
    - la cámara se maneja con teclado (flechas giran, + y − el zoom, Inicio vuelve);
    - con movimiento reducido no hay inercia, ni vuelos de cámara, ni viento.
- **V-AC15 Expansión.** (enmendado por 0028)
  - Comprobar: F con F3 (`expansions` es acumulativo) y una captura de 5 frames del lanzamiento del Tester desde el Coder.
  - Pasa:
    - cada isla nueva suma 1 a `expansions`;
    - la isla sube con un corte en altura en 0,6 a 2 s, mientras el puente crece desde su padre (en los frames se ve un puente parcial);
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

- **V-AC17 Cámara.** (nuevo, 0028)
  - Pasa:
    - giro de 360° e inclinación entre 10° y 80°;
    - la cámara nunca entra en una isla;
    - doble clic acerca a la isla en 0,8 s, e Inicio vuelve a la pose general;
    - si el usuario no tocó la cámara en 8 s, la cámara puede ir sola a quien habla.
- **V-AC18 Detalle según la distancia.** (nuevo, 0028)
  - Pasa:
    - hay tres niveles por receta;
    - F3 muestra `lod near/mid/far` y `tris`;
    - el cambio de nivel no se nota en una secuencia de 5 cuadros de acercamiento.

**Conservar:**
- las aprobaciones, por `choices(host)`;
- el historial, en el chat;
- el detalle de consumo, con `usagePanel` en la capa de Consumo y sin anillos;
- Opciones.

**Cierre.** Tu carril termina cuando V-AC1 a V-AC18 pasan en tu rama, con el fixture y con el simulador, y publicás «V listo <hash>» en la nota.
