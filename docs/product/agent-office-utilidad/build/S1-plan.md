<!-- software-team plan -->
# S1: «Te esperan» de punta a punta

## Handoff
### Goal
Cuando una sesión espera al usuario (una pregunta de Main sin contestar o un fin de turno sin subagentes trabajando), el usuario la ve en un panel lateral nuevo, en la sección «Te esperan» de la pestaña Ahora, ordenada por tiempo de espera y con el motivo. También la ve como marcador sobre la oficina del jefe y como texto en la barra lateral. Un clic en la lista selecciona esa sesión.
### Context
- `docs/product/agent-office-utilidad/build/slices.md`: S1, Common constraints y Common context. Los AC1 a AC5 están copiados de ahí.
- `docs/product/agent-office-utilidad/spec.md`: US1, A4, A12 y R3 (el registro tiene un bug que deja `busy` pegado, así que la espera sale del transcript).
- `docs/product/agent-office-utilidad/ux/flows.md`: F1 (pasos 1, 2 y 4, y los casos E1, E3 y E4), las pantallas S1 a S4 y S16, Microcopy, Dirección visual (placas opacas) y Accessibility.
- `docs/product/agent-office-utilidad/ux/prototype.html`: `renderPanel`, `tabAhora`, `waitCard` y `placeMarker` (estructura del panel y del marcador).
- `crates/office-core/src/reducer.rs`: `classify` y `AgentTracker::apply`/`tick`. Hoy `AskUserQuestion` cuenta como `Tool`, o sea «trabajando», y `Waiting` pasa a `Sleeping` a los 300 s.
- `crates/office-core/src/office.rs`: `Session::status`, `views`, `diff`, `lifecycle`, `next_deadline_ms` y `reg_in_use`. El cambio de hoy oculta las sesiones del registro sin `busy`/`waiting` ni actividad dentro de `activeWindowMinutes` (el usuario lo tiene en 10).
- `src-tauri/src/worker.rs`: despierta en `next_deadline_ms()`. Si un plazo ya vencido sigue apareciendo, el worker gira cada 1 ms.
- `ui/src/main.ts`, `store.ts`, `sidebar.ts`, `scene/office.ts`, `scene/labels.ts` y `scene/renderer.ts`: render bajo demanda y rótulos HTML que se reposicionan solo cuando cambia la cámara.
- `scripts/simulate.mjs`: los escenarios `waiting` y `waiting-background` no existen todavía.
- `docs/decisions/0002`, `0003`, `0006`: solo transcripts más el registro como pista, un core sin renderer y el contrato Snapshot/Delta.
### Constraints
- Valen las Common constraints de `slices.md` (copiadas del spec), sobre todo estas:
  - ADR 0001 a 0006;
  - cero tokens y cero red;
  - solo lectura sobre `~/.claude`;
  - texto nuevo en castellano rioplatense con voseo, y los rótulos existentes (Buildings, Fit, F3) en inglés;
  - ningún estado transmitido solo con color;
  - panel colapsable;
  - render bajo demanda (v2-AC20).
- ADR 0003: la espera y su motivo se calculan en `office-core` y viajan en `Snapshot`/`Delta`. La UI no deduce esperas.
- Hay que conservar los IDs AC1 a AC5 y sus etiquetas de historia. Los criterios propios del slice van desde AC76.
- No se agregan dependencias: `ui/package.json`, `Cargo.toml` y `src-tauri` quedan sin cambios. Tampoco hay comandos ni plugins de Tauri nuevos.
- El reloj de espera actualiza solo texto del DOM. Nunca llama a `requestRender()` y se detiene con la ventana oculta o minimizada.
### Files to touch
- `crates/office-core/src/model.rs` (modify): agrega `WaitReason`, `WaitInfo` y `SessionView.wait`.
- `crates/office-core/src/reducer.rs` (modify): `AskUserQuestion` pasa a ser `Waiting`, y se agrega `AgentTracker.turn_ended_at`, que no se borra al pasar a `Sleeping`.
- `crates/office-core/src/office.rs` (modify): `Session::wait(now)`, `status` derivado de la espera, `views`/`diff` con `now` y el plazo de asentamiento de subagentes en segundo plano.
- `crates/office-core/tests/waiting.rs` (create): tests de las reglas de espera.
- `ui/index.html` (modify): agrega `#panel` y `#panel-pill`.
- `ui/src/styles.css` (modify): estilos del panel, las tarjetas, el marcador, la píldora y el estado en la barra lateral. Ciclo 1: la píldora queda por encima de `#debug` y `#debug` deja de capturar clics (AC79).
- `ui/src/types.ts` (modify): agrega `WaitReason`, `WaitInfo` y `SessionView.wait`.
- `ui/src/store.ts` (modify): agrega `waiting()`, ordenado de la espera más vieja a la más nueva.
- `ui/src/waits.ts` (create): formato del tiempo, rótulos e íconos de los motivos y el reloj de 1 Hz que solo toca el DOM.
- `ui/src/panel.ts` (create): estructura del panel (pestañas registrables, Ocultar, pie y píldora) y la sección «Te esperan».
- `ui/src/sidebar.ts` (modify): agrega una línea de estado en texto por edificio. Ciclo 1: conserva el foco del teclado entre redibujos, por `data-id`/`data-team` (AC80).
- `ui/src/scene/marker.ts` (create): marcador HTML sobre la oficina del jefe. Ciclo 1: se ancla al punto del rótulo del jefe y se dibuja encima de él, sin taparlo (AC85).
- `ui/src/scene/office.ts` (modify): crea, actualiza y reposiciona el marcador.
- `ui/src/main.ts` (modify): conecta el panel, el reloj, la selección desde el panel y el marcador.
- `scripts/simulate.mjs` (modify): agrega los escenarios `waiting` y `waiting-background`, sus opciones y un helper de estado del registro. Ciclo 1: agrega `--hold <s>` al escenario `basic`, para que siga vivo después del fin de turno (AC81).
- `README.md` (modify): solo la línea 55, con la lista de escenarios.
### Out of scope
- Los demás slices:
  - S2: «Terminó» que vence a las 4 h (AC54), cierre con gracia (AC6, aunque S1 ya deja `wait = None` en las sesiones cerradas), píldoras de otras sesiones (AC56), cuerpo de tarjeta, solo lectura e «Ir a Claude» (AC50, AC58).
  - S3: notificaciones.
  - S4: línea de tiempo y log de uso.
  - S5 y S6: «Límite de 5 h» y píldora con %.
  - S8: Opciones.
  - S9 a S11: animación del marcador, vida ambiente, oclusión y luz.
- El contenido de las pestañas Consumo, Sesión y Opciones.
- La hoja inferior para ventanas angostas y guardar el estado colapsado del panel.
- Cambios en `src-tauri` y en `lifecycle`/`activeWindowMinutes`.
- Enmiendas de ADR: la de 0002 llega con S12/S13 y la de 0004 o el ADR nuevo, con S9.
- Las historias de Later (US11, US12, US14, US16) y el Out of scope del spec.
### Acceptance criteria
Preparación común (P), en PowerShell desde `C:\dev\agent-office`:

```powershell
$tmp = New-Item -ItemType Directory (Join-Path $env:TEMP "ao-s1-$([guid]::NewGuid())")
$env:AGENT_OFFICE_CLAUDE_DIR = $tmp
npm --prefix ui run tauri dev
```

Usar una ventana de 1200x760. Hacer cada corrida en un `$tmp` nuevo y en menos de 10 min, por el `activeWindowMinutes` del usuario. En los Pass, «WRITE» es la línea con hora que imprime el simulador.
- AC1 (US1): La sección «Te esperan» lista solo las sesiones que esperan al usuario, ordenadas de la que más espera a la que menos, con el motivo y el tiempo. Check: escenario `waiting` con 3 sesiones; en t0 la sesión B hace una pregunta (`AskUserQuestion` sin respuesta), en t0+60 s la sesión C termina su turno y la sesión A sigue trabajando. Mirar el panel en t0+90 s. Concreto: P y `node scripts/simulate.mjs --root $tmp --scenario waiting`. El simulador imprime `T0 <iso>` y, en t0+90 s, `CHECK AC1`. En ese momento, mirar la pestaña Ahora y correr `cargo run -q -p office-core --bin office-dump -- --claude-dir $tmp --once`. Pass: primero B con «Pregunta» y unos 1:30, después C con «Terminó» y unos 0:30 (±5 s); A no aparece. En el JSON, B tiene `"wait":{"reason":"question",…}`, C tiene `"reason":"finished"` y A tiene `"wait":null`.
- AC2 (US1): Una sesión sale de la lista cuando el usuario le contesta. Check: en el escenario de AC1, el simulador escribe la respuesta del usuario en B (en t0+180 s imprime `WRITE <iso> B answered`). Pass: B desaparece de «Te esperan» en 2 s o menos; C sigue. Se mide contra la hora del WRITE, con una grabación de pantalla o con `last delta` del overlay F3.
- AC3 (US1): El 3D y la barra lateral muestran la espera. Check: en el escenario de AC1, entre `CHECK AC1` y t0+180 s, seleccionar el edificio B y después el C. Por último, seleccionar A. Pass: sobre la oficina del jefe del piso seleccionado hay un marcador visible, distinto para «Pregunta» y para «Terminó», con texto y no solo color: «? Pregunta · m:ss» y «✓ Terminó · m:ss». En la barra lateral, B y C muestran «te espera» y el tiempo («te espera m:ss · Pregunta» y «te espera m:ss · Terminó»). A no tiene marcador.
- AC4 (US1): Un clic en la lista lleva a la sesión. Check: con A seleccionado, hacer clic en C dentro de «Te esperan» (con una traza de DevTools Performance o una grabación de 60 fps). Pass: en 500 ms o menos, C queda seleccionado en la barra lateral (fila resaltada) y en el 3D (el cartel `#sign` dice el título de C).
- AC5 (US1, borde): Un fin de turno de Main mientras sus subagentes trabajan no cuenta como espera. Check: escenario `waiting-background`: Main termina su turno con un subagente en segundo plano trabajando; 60 s después el subagente termina y Main cierra su turno sin lanzar otro. Concreto: P y `node scripts/simulate.mjs --root $tmp --scenario waiting-background`. El simulador imprime estas tres líneas:
  - `WRITE … main end of turn (background sub working)`;
  - `WRITE … subagent done`;
  - `WRITE … main final close`.

  Pass: durante los primeros 60 s la sesión no aparece en «Te esperan» y no hay notificación (S1 no emite ninguna; S3 la vuelve a verificar); aparece con «Terminó» solo después del cierre final de Main. Mientras tanto, la barra lateral dice «trabajando» y `office-dump --once` da `"wait":null`. Después del cierre final, aparece en 2 s o menos con un tiempo de unos 0:0x, contado desde el cierre final.
- AC76: Los tests del core pasan. Check: `cargo test -p office-core`. Pass: sale con código 0. Pasan los tests nuevos de `tests/waiting.rs` del paso 4 y los 7 de `tests/qa_s1.rs` que agregó el tester, y sin modificar, todos los existentes, incluido `qa_extra::dead_registry_session_hidden_and_waiting_status_mapped`.
- AC77: El build pasa y no hay dependencias nuevas. Check: `npm --prefix ui run build` y `git diff --stat -- ui/package.json Cargo.toml crates/office-core/Cargo.toml src-tauri`. Pass: el build sale con código 0 y el diff está vacío.
- AC78: El reloj de espera no dibuja frames (regresión de v2-AC20). Check: con `"ambientFps": 0` en `%APPDATA%\agent-office\config.json` (restaurarlo al final), P y `--scenario waiting --quiet`. Desde t0+70 s, abrir F3, anotar `frames` y esperar 30 s sin tocar nada. Después, minimizar 30 s y restaurar. Pass: `frames` no crece en los 30 s visibles, mientras el tiempo de B y C avanza unos 30 s en el panel, la barra lateral y el marcador. Minimizada tampoco crece, y al restaurar los tiempos son correctos (±2 s).
- AC79: El panel se colapsa sin romper el encuadre. Check: escenario de AC1, entre 90 s y 180 s, con F3 abierto. Tocar «Ocultar», achicar la ventana a 900x600, hacer un clic real con el mouse sobre la píldora (con F3 todavía abierto) y volver a 1200x760. Pass: abierto a 1200x760, F3 dice `fit ok`. Colapsado, el panel no se ve y en la escena hay una píldora «Panel · 2 te esperan», con `fit ok` a 1200x760 y a 900x600. Al tocar la píldora, el panel vuelve, el foco queda en «Ocultar» y sigue `fit ok`.
- AC80: Ningún estado depende solo del color y todo se usa con teclado. Check: escenario de AC1 en t0+90 s, con A trabajando, o sea con un delta cada 1,5 s.
  - Llevar el foco con Tab a la fila del edificio B en la barra lateral y esperar 10 s sin tocar nada.
  - Después, seguir con Tab desde ahí hasta el panel y apretar Enter en la tarjeta de C.

  Pass:
  - La barra lateral muestra «trabajando» en A y «te espera m:ss · Motivo» en B y C.
  - Después de los 10 s, que son 5 deltas o más, el foco sigue en la fila de B: se ve el anillo de foco y, en DevTools, `document.activeElement.dataset.id` es el id de B. El siguiente Tab avanza desde B, no desde el principio de la página.
  - Cada tarjeta lleva ícono (?, ✓), motivo en texto, título, proyecto y tiempo.
  - Las tarjetas son botones alcanzables con Tab, y Enter selecciona C como en AC4.
  - El panel tiene `lang="es-AR"`.
- AC81 (borde): Sin esperas no hay marcador. Check: P y `node scripts/simulate.mjs --root $tmp --scenario basic --seconds 40 --hold 120`, mirando durante los primeros 30 s. El simulador queda vivo, con su archivo de registro, 120 s después del fin de turno. Después, tocar «Ocultar» y esperar el fin de turno. Pass: mientras trabaja, «Te esperan» muestra «Nadie te espera» y «Cuando una sesión necesite algo tuyo, aparece acá y como marcador en el 3D.», no hay marcador y la píldora dice «Panel · nadie te espera». Después del WRITE `main end of turn`, la píldora pasa a «Panel · 1 te espera» en 2 s o menos.
- AC82 (borde): Las esperas de más de 1 h se muestran bien. Check: P y `--scenario waiting --question-age 3700`, en `CHECK AC1`. Pass: B sigue primera y su tiempo tiene formato h:mm:ss (unos 1:03:10) en la tarjeta, la barra lateral y el marcador. C sigue en m:ss.
- AC83 (borde): Si Main no retoma después de un subagente en segundo plano, igual aparece «Terminó». Check: P y `--scenario waiting-background --no-resume`. Pass: la sesión no aparece en los 10 s que siguen al WRITE `subagent done`, y aparece con «Terminó» entre 15 y 17 s después de ese WRITE.
- AC84: La escena de v2 no cambia. Check: P y `--scenario walk`, y en otra corrida `--scenario multi-team`, visitando los pisos de cada edificio. Pass:
  - Siguen las caminatas de lanzamiento y de vuelta, las flechas de piso y las luces de los cuartos.
  - La barra lateral aparece en 3 s o menos (v2-AC12) y ahora suma el estado en texto.
  - En `multi-team`, B (Main con el turno cerrado) aparece en «Te esperan» como «Terminó», que es el comportamiento nuevo esperado.
  - No hay errores en la consola de DevTools.
- AC85: El marcador no tapa el rótulo de la oficina del jefe. Check: escenario de AC1 en t0+90 s, con B seleccionado, en la vista inicial y después de cada una de 4 rotaciones (⟳). En DevTools, correr:

  ```js
  const a = document.querySelector('.wait-marker').getBoundingClientRect();
  const b = document.querySelector('.cell-boss').getBoundingClientRect();
  a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left || a.left >= b.right
  ```

  Pass: da `true` en las 5 posiciones, y el marcador queda encima del rótulo.

## Design decisions and trade-offs
- **La espera vive en el header de la sesión:** `SessionView.wait: Option<WaitInfo>`, con `{reason, since}`. Viaja sola en `Snapshot.sessions` y en `Delta.sessions_upserted`, porque `diff` ya compara headers, y `office-dump` la muestra sin cambios. Se descartó un arreglo `waits` aparte en Snapshot/Delta porque duplica estado. Se descartó calcularla en la UI porque viola ADR 0003 y no ve el registro ni los mtimes.
- **Reglas, en este orden (`Session::wait`):**
  1. Si la sesión está cerrada: `None`.
  2. **Pregunta:** Main tiene un `AskUserQuestion` pendiente. `since` = hora del tool_use pendiente más viejo.
  3. **Terminó:** Main tiene `turn_ended_at` y ningún subagente está trabajando (`is_working()` o `Error`). Si algún subagente terminado (`Done`) tiene un mtime posterior a `turn_ended_at` + 1000 ms, hay un asentamiento: no hay espera hasta que pasan `BG_SETTLE_MS` (15 s) desde ese mtime. Después vale «Terminó» con `since` = ese mtime. Si no hay subagentes así, `since` = `turn_ended_at`.
  4. **Permiso:** el registro dice `waiting` y Main no cerró el turno. `since` = el tool_use pendiente más viejo de Main, o `reg.updated_at` si es mayor que 0, o `main.last_activity_at`.
  5. Si no, `None`.

  «Pregunta» va primero porque es evidencia directa. «Terminó» va antes que «Permiso» para que un `waiting` del registro al final del turno no se lea como permiso. «Permiso» conserva el comportamiento de v2 (registro `waiting` = la sesión espera) y deja el contrato listo para S3.
- **`status` sale de la espera:** `Closed` si está cerrada; `Waiting` si y solo si hay `wait`; `Working` si algún agente trabaja; si no, `Idle`. Así un fin de turno con un subagente en segundo plano trabajando queda «trabajando» (AC5, F1 E3).
- **La espera no depende de `Activity`:** `turn_ended_at` es un campo propio que se pone al cerrar el turno y se borra con un `ToolUse`, un `UserPrompt` o un `AssistantMsg` que no sea `end_turn`. Por eso «Terminó» sobrevive al pase de `Waiting` a `Sleeping` de los 300 s, y no se diseña en contra de A12 ni de AC54.
- **`AskUserQuestion` pasa a `Activity::Waiting`:** antes era `Tool`, o sea «trabajando», y la sesión nunca se veía esperando. Con el cambio, el cuarto del jefe queda atenuado.
- **Asentamiento de subagentes en segundo plano con mtime:** el `activity_since` de los subagentes que se marcan terminados al arrancar es la hora del arranque, no la real. El mtime del archivo del subagente sí refleja su última escritura. Los 15 s cubren el hueco entre el fin del subagente y el turno de aviso de Main, sin parpadeo. Si Main no retoma, igual aparece «Terminó» (AC83).
- **Plazos nunca vencidos:** el plazo de asentamiento entra en `next_deadline_ms` solo si es mayor que `last_now`. Así se evita que el worker gire cada 1 ms.
- **Marcador como HTML sobre la escena:** un botón con texto, igual que los rótulos, y no una malla 3D. Una malla con texto exigiría texturas (v2-AC24) y frames por segundo. Se reposiciona solo con los cambios de cámara y con las actualizaciones. No tiene animación en S1: el rebote queda para S9/S11, por CPU y AC66.
- **Reloj único de 1 Hz:** actualiza todos los `[data-wait-since]` (tarjetas, barra lateral y marcador) sin reconstruir el DOM ni dibujar con WebGL. Corre solo si hay esperas y la ventana no está oculta. El orden de la lista cambia solo con un delta.
- **Estructura del panel:** un panel derecho de 390 px con encabezado («Panel» y «Ocultar ›»), lista de pestañas registrables, cuerpo, región `aria-live` aparte y pie fijo. En S1 se registra solo «Ahora», con un contador. Las demás pestañas las suman S4 a S8 agregando una entrada a `TABS`. Se descartó mostrar las cuatro con contenido vacío, porque obligaba a inventar textos fuera del spec. El estado colapsado deja la píldora «Panel · N te esperan», y S6 le agrega el %.
- **Anuncios a lectores de pantalla:** van en una región `aria-live="polite"` separada de la lista, solo con altas y bajas, y no con el tiempo que corre (flows, Accessibility).

## Risks and edge cases
- **Semántica del registro (R3):** no se sabe qué estados escribe la app de escritorio. Si escribe `waiting` a mitad de turno por otra cosa que un permiso, el motivo «Permiso» puede ser falso. S3 lo verifica con AC7. La precedencia evita confundirlo con «Pregunta» o «Terminó».
- **`activeWindowMinutes` = 10:** una Pregunta en una sesión de mtime, o del registro sin `busy`/`waiting`, se oculta a los 10 min sin escrituras. S1 no toca `lifecycle`. `Session::wait` queda reutilizable para que S2 extienda la excepción de A12 (ver Open questions).
- **Subagente en `Sleeping`:** un subagente que pasa más de 300 s pensando sin escribir no bloquea «Terminó», así que puede aparecer un «Terminó» falso. Se acepta: es raro, y cuando el subagente escribe se corrige solo.
- **Relojes:** el mtime del sistema de archivos se compara con las horas ISO del transcript. La tolerancia de 1000 ms evita falsos asentamientos cuando el aviso y el cierre de Main llegan en el mismo milisegundo.
- **Lectura inicial parcial:** si el `AskUserQuestion` quedó antes de los últimos 8 MiB, no se detecta. Es el mismo límite de v1 (AC21 en S4).
- **CPU del reloj:** el reloj de 1 Hz solo cambia texto, con un costo de pintura mínimo. Los presupuestos se miden en S9/S17 y AC78 asegura que no dibuja frames con WebGL.
- **Ventana angosta:** a 900 px de ancho, con el panel abierto, la escena queda en unos 270 px. «Ocultar» lo resuelve. La hoja inferior queda fuera de S1.
- **Foco al redibujar:** el panel salta la reconstrucción si la firma de la lista no cambió. Si la reconstruye, devuelve el foco a la tarjeta con el mismo `data-id`. La barra lateral, que se reconstruye en cada delta, hace lo mismo con `data-id`/`data-team` (AC80). Si el elemento enfocado desapareció, no se fuerza el foco a otro lado.
- **Simulador `basic`:** al terminar, el proceso sale y borra su archivo de registro, así que la sesión pasa a «cerrada» en el mismo delta que el fin de turno. Por eso AC81 usa `--hold`. La opción vale 0 por defecto, así que el comportamiento de antes no cambia para los criterios de v1 y v2.

## Ordered steps
1. **`model.rs`:** agregar los dos tipos nuevos:
   ```rust
   #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
   #[serde(rename_all = "lowercase")]
   pub enum WaitReason { Question, Permission, Finished }

   #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
   #[serde(rename_all = "camelCase")]
   pub struct WaitInfo { pub reason: WaitReason, /** epoch ms */ pub since: i64 }
   ```
   En `SessionView`, después de `status`, agregar `#[serde(default)] pub wait: Option<WaitInfo>,`. Se serializa como `null` cuando no hay espera.
2. **`reducer.rs`:**
   - Agregar `pub const ASK_TOOL: &str = "AskUserQuestion";` y, en `classify`, `ASK_TOOL => Activity::Waiting`.
   - Agregar `pub turn_ended_at: Option<i64>` a `AgentTracker`, con `None` en `new`.
   - En `apply`, solo con `is_main`:
     - en un `AssistantMsg` con `stop_reason == "end_turn"` y `pending` vacío, o en un `TurnEnd`: `turn_ended_at.get_or_insert(t)`;
     - en un `ToolUse`, un `UserPrompt` o un `AssistantMsg` con otro `stop_reason` (incluido `None`): `turn_ended_at = None`.
   - `tick` no toca el campo.
3. **`office.rs`:**
   - Agregar `const BG_SETTLE_MS: i64 = 15_000;` y `const BG_EPS_MS: i64 = 1_000;`.
   - Agregar `fn Session::last_bg_done(&self) -> Option<i64>`: el mtime más alto entre los subagentes en `Done` con `mtime > turn_ended_at + BG_EPS_MS`.
   - Agregar `fn Session::wait(&self, now: i64) -> Option<WaitInfo>`, con las reglas de la sección anterior.
   - Agregar `fn Session::settle_deadline(&self) -> Option<i64>`: `last_bg_done + BG_SETTLE_MS` cuando aplica la regla 3 y no hay subagentes bloqueando.
   - Cambiar a `status(&self, wait: &Option<WaitInfo>)`, `views(&self, cfg: &Config, now: i64)` (llena `header.wait`) y `diff(&mut self, cfg, now, delta)`.
   - Pasar `now` desde `finish` (sacar `let _ = now`), `initial_scan` (`now_ms`) y `snapshot_at` (`generated_at`).
   - En `next_deadline_ms`, agregar `s.settle_deadline().filter(|d| *d > self.last_now)`.
   - No tocar `lifecycle`, `reg_in_use` ni `scan`.
4. **`tests/waiting.rs`:** escribir JSONL en un tempdir, como `write_session` de `qa_extra.rs`, con horas reales (`now_ms()` y un helper `iso(ms)` en el test) y `Office` con una `Probe` falsa. Tests:
   - `question_pending_is_wait_and_answer_clears`: wait Pregunta con `since` = la hora del tool_use, `status` Waiting y `main` en Waiting. Al agregar el tool_result: `None` y Working.
   - `finished_after_turn_end`: `end_turn` más `stop_hook_summary` en t−30 s da Terminó con `since` = t−30 s.
   - `finished_survives_sleeping`: `tick(now + 301_000)` deja `main` en Sleeping y la espera sigue igual.
   - `background_subagent_blocks_finished`: no hay espera mientras el subagente trabaja, y `status` es Working. Después, el subagente hace `end_turn`, Main recibe el aviso como `UserPrompt` y cierra con `end_turn`. Resultado: Terminó con `since` = el cierre final.
   - `background_done_without_resume_settles`: justo después del fin del subagente, `None`. `next_deadline_ms()` es menor o igual al mtime + 15 000. Con `tick` en ese plazo, Terminó. Después del tick, el plazo ya no aparece.
   - `registry_waiting_mid_turn_is_permission`: da Permiso. Con el registro en `waiting` y el turno cerrado, da Terminó.
   - `stuck_busy_registry_question_still_detected`: con el registro en `busy` y una pregunta pendiente, da Pregunta.
   - `closed_session_has_no_wait`: cuando muere el proceso del registro, da `Closed` y `wait` `None`.
   - `wait_serializes_camel_case`: `{"reason":"question","since":N}`, y `null` sin espera.
5. **`types.ts`:** agregar `export type WaitReason = "question" | "permission" | "finished"`, `export interface WaitInfo { reason: WaitReason; since: number }` y `wait: WaitInfo | null` en `SessionView`.
6. **`store.ts`:** agregar `waiting(): SessionView[]`, que devuelve las sesiones con `wait` y `status !== "closed"`, ordenadas por `wait.since` ascendente y después por `id`.
7. **`waits.ts`:**
   - `formatElapsed(ms: number): string`: un valor negativo da 0. Debajo de 3 600 000 ms da `m:ss`; desde ahí, `h:mm:ss`.
   - `REASON_LABEL = {question:"Pregunta", permission:"Permiso", finished:"Terminó"}` y `REASON_ICON = {question:"?", permission:"!", finished:"✓"}`.
   - `timeEl(since): HTMLTimeElement`, con `data-wait-since`.
   - `tickWaitClock(root: ParentNode = document)`.
   - `syncWaitClock(active: boolean)`: maneja un solo `setInterval` de 1000 ms. El callback sale si `isHidden()`, y nunca llama a `requestRender`.
8. **`panel.ts`:** `export type TabKey = "ahora"|"consumo"|"sesion"|"opciones"`. Una clase `Panel(root, pill, store, { onSelect(id) })` con `render()`, `setCollapsed(c)`, `collapsed`, `openTab(key)` y `focusWait(id)`.
   - El arreglo `TABS: {key, label, render(body)}[]` en S1 tiene solo `ahora`.
   - Estructura: `root.lang = "es-AR"`, `header.phead` con el h1 «Panel» y el botón «Ocultar ›» (title «Ocultar el panel y devolverle espacio al 3D»), `div[role=tablist][aria-label="Secciones del panel"]` con botones `role=tab` y `aria-selected` (el de «Ahora» lleva un contador cuando N > 0), `div.pbody[role=tabpanel]`, `div.sr-only[aria-live=polite]` y el pie «Solo lectura. Sin red, sin tokens, sin escribir en `~/.claude`.».
   - Ahora: el h2 «Te esperan» con el contador N.
     - Con N = 0: «Nadie te espera» y la ayuda de E1.
     - Si no: `ul.wlist` con un `li.wcard` por sesión (`.sel` si está seleccionada), con un `button.whead[data-id]` que tiene un badge (ícono con `aria-hidden` y el motivo), el título, el proyecto y `timeEl`. Al hacer clic se llama a `onSelect(id)`.
   - Se saltea la reconstrucción si la firma (id, motivo, since, título y selección) no cambió.
   - Anuncia «{título} te espera · {Motivo}» y «{título} ya no te espera».
   - Píldora: «Panel · nadie te espera», «Panel · 1 te espera» o «Panel · N te esperan», con aria-label «Abrir el panel».
   - `setCollapsed` alterna `root.hidden` y `pill.hidden`, y mueve el foco a la píldora o a «Ocultar».
   - `focusWait(id)`: abre el panel en Ahora y hace `scrollIntoView` y `focus` sobre la tarjeta.
9. **`sidebar.ts`:** en cada fila de edificio, agregar `span.floor-status` debajo del proyecto, con este texto:
   - con espera: «te espera » + `timeEl` + « · Motivo»;
   - si no: «trabajando», «inactiva» o «cerrada», según `status`.
   - **Ciclo 1, foco:** al principio de `renderSidebar`, si `document.activeElement` está dentro de `el`, guardar su `dataset.id` (fila de edificio) o su `dataset.id` del edificio más su `dataset.team` (fila de piso). Al final, buscar el botón equivalente y llamar a `focus({ preventScroll: true })`. Conservar también `el.scrollTop`.
10. **`scene/marker.ts`:** una clase `WaitMarker(overlay, onClick: (sid) => void)` con `update(s: SessionView | null, boss: Cell | null)`, `reposition(w, h)` y `clear()`.
    - Elemento: `button.wait-marker.<reason>`, con aria-label «{Motivo}: {título} te espera» y el contenido «{ícono} {Motivo} · <time>».
    - Anclaje (corregido en el ciclo 1): el mismo punto del mundo que usa `Labels.build` para el rótulo del jefe, `(rect.x + rect.w/2, 1.0, rect.z + 0.6)`, con `transform: translate(x, y) translate(-50%, calc(-100% - 14px))`. Así el borde inferior del marcador queda siempre unos 6 px o más por encima del rótulo, en cualquier rotación.
    - Se oculta si sale de la pantalla, como en `Labels.reposition`, y se limita a 70 px de cada borde.
    - Se reconstruye solo si cambian la sesión, el motivo o el `since`.
11. **`scene/office.ts`:**
    - El constructor pasa a `(overlay, sign, onMarker: (sid: string) => void)` y crea `WaitMarker`.
    - En `clear()`: `marker.clear()`.
    - Al final de `sync()`: `marker.update(s, this.bossCell())` y `marker.reposition(overlay.clientWidth, overlay.clientHeight)`.
    - En la rama de `buildFloor` sin equipo: `marker.update(null, null)`.
    - `repositionLabels` también reposiciona el marcador.
12. **`main.ts`:**
    - Crear `Panel` con `onSelect: (id) => { selectBuilding(id); panel.render(); }` y `OfficeScene` con `(id) => panel.focusWait(id)`.
    - Agregar `refreshWaits()`: hace `panel.render()` y llama a `syncWaitClock(store.waiting().length > 0 && !isHidden())`.
    - Llamar a `refreshWaits()` desde `rebuildAll`, en `onDeltaMsg` justo después de `drawSidebar()` (antes de los `return` tempranos) y desde `selectBuilding`/`selectFloor`.
    - En `visibilitychange` (oculto) y en `onMinimized(true)`: `syncWaitClock(false)`. Al restaurar, `reloadSnapshot` lo vuelve a prender.
13. **`index.html`:**
    - Dentro de `#stage`: `<button id="panel-pill" type="button" hidden aria-label="Abrir el panel"></button>`.
    - Después de `</main>`: `<aside id="panel" aria-label="Panel de Agent Office"></aside>`.
14. **`styles.css`:**
    - `#panel`: 390 px fijo, flex en columna, fondo `#232833` y borde izquierdo `#333b4a`. `.pbody` con scroll.
    - Pestañas, tarjetas y botones de 32 px de alto como mínimo.
    - Badges: Pregunta `#f2c94c`, Permiso `#f0a06a` y Terminó `#6fcf97` sobre `#232833`.
    - `.wait-marker`: placa opaca `#ffffff`, texto `#1b1f27`, borde claro, `box-shadow: 0 0 0 2px #11141a`, `pointer-events: auto` y sin animación.
    - `#panel-pill`: arriba a la derecha de `#stage`, fondo `#232833`, texto `#e6e9ef` y borde `#cfd6e2`.
    - **Ciclo 1:** `#panel-pill { z-index: 7; }`, por encima de `#debug` (6), y `#debug { pointer-events: none; }`, porque el overlay F3 es solo lectura.
    - `.floor-status`: 11 px, `#8d97a8`.
    - `.sr-only`.
15. **`simulate.mjs`:**
    - `makeSession` guarda el payload del registro. Se agrega `setRegistry(s, status)`, que reescribe el archivo con `status` y `updatedAt`.
    - Builders nuevos: `askQuestion(id)`, un tool_use `AskUserQuestion` con `input.questions[0]` = una pregunta de 3 opciones, header y `multiSelect:false` (S2 la reutiliza), con una opción de antigüedad para la hora; `answer(id)`, el tool_result con el texto de la respuesta.
    - Escenario `waiting`: sesiones `A`, `B` y `C`.
      - A trabaja en bucle (Edit y resultado cada 1,5 s, registro `busy`). Con `--quiet`, A solo deja un `Bash` pendiente.
      - C trabaja hasta t0+60 s, después hace `endTurn` más `stopHook` y pasa a registro `idle`.
      - B, en t0, hace `askQuestion` y pasa a registro `waiting`. Con `--question-age N`, la hora de la pregunta es t0−N s. Imprime `T0 <iso>`.
      - En t0+90 s imprime `CHECK AC1`.
      - En t0 + `--answer-after` (180 por defecto) escribe `answer` y B pasa a `busy`. Con `--quiet` no responde.
      - Después espera `--seconds` (600 por defecto).
    - Escenario `waiting-background`: una sesión con `spawnSub(...,{background:true})`, el tool_result «Async agent launched» en Main, y `endTurn` más `stopHook`, que imprime `main end of turn (background sub working)`.
      - El subagente escribe un Read y su resultado cada 5 s.
      - En t0 + `--bg-seconds` (60 por defecto), el subagente hace `endTurn` y se imprime `subagent done`.
      - 2 s después, Main recibe el aviso de la tarea (un `userPrompt` con «<task-notification>») y, 1 s después, hace `endTurn` más `stopHook`, que imprime `main final close`.
      - Con `--no-resume`, Main no escribe nada más.
      - Después espera.
    - **Ciclo 1:** `basic` acepta `--hold <s>` (0 por defecto): después del fin de turno, espera `s` segundos con `hold(s)` antes de salir.
    - Actualizar el texto de uso.
16. **`README.md`:** en la línea 55, agregar `waiting|waiting-background` (y `multi-team|walk|relay|overflow`, que faltan) a la lista de escenarios.
17. **Verificar:** correr `cargo test -p office-core` y `npm --prefix ui run build`, y después AC1 a AC5 y AC78 a AC85 con la preparación común.

## Open questions and assumptions
- Supuesto: `waiting` en el registro a mitad de turno significa un permiso pendiente. S3 lo confirma con datos reales (AC7).
- Pregunta para S2: ¿la excepción de A12 a `activeWindowMinutes` también vale para las esperas «Pregunta» y «Permiso»? Recomiendo que sí. Hoy, con 10 min, una pregunta sin escrituras puede desaparecer.
- Supuesto: en S1 la barra de pestañas muestra solo «Ahora». Las otras tres aparecen con su slice.
- Supuesto: `BG_SETTLE_MS` = 15 s es una constante y no una clave de configuración.
- Supuesto: el panel arranca abierto en cada inicio. Guardar el estado colapsado o pasar a una hoja inferior en ventanas angostas queda para más adelante.
- Supuesto: la app de escritorio escribe el tool_use de `AskUserQuestion` en el transcript antes de que el usuario conteste (brief, Opportunity 1).

## Memory
- Decisión para registrar al cerrar la corrida: «La espera se deriva en office-core como `SessionView.wait {reason, since}`, con la precedencia Pregunta > Terminó > Permiso (registro `waiting` a mitad de turno) e independiente de `Activity`. El marcador es HTML sobre la escena y el reloj de 1 Hz solo actualiza el DOM.»
- Lección: el paso de `Waiting` a `Sleeping` a los 300 s haría vencer cualquier estado que dependa de `Activity`. Los estados de larga duración necesitan su propio campo.
- Lección: `Office::next_deadline_ms` nunca debe devolver un plazo ya vencido, porque el worker giraría cada 1 ms. Hay que filtrar con `last_now`.
- Lección (ciclo 1): las vistas HTML que se reconstruyen en cada delta (`replaceChildren`) pierden el foco del teclado. Cada redibujo tiene que devolver el foco por `data-id`.
- Lección (ciclo 1): un escenario del simulador que sale al terminar borra su registro y cierra la sesión en el mismo delta. Los checks que miran el estado final necesitan `--hold`.
- Nota: el tester agregó `crates/office-core/tests/qa_s1.rs`, con 7 tests, que forman parte de AC76 desde ahora.

## Revisions
- 2026-11-18, ciclo de correcciones 1 (verificación del tester):
  - **AC81 (diseño):** el check usa `--hold 120`, y `basic` suma `--hold <s>` (paso 15). La condición no cambia.
  - **AC80 (diseño):** suma el check de foco con deltas continuos en la barra lateral, y `sidebar.ts` devuelve el foco por `data-id`/`data-team` (paso 9). El criterio se endurece, no se debilita.
  - **AC79:** pasa a pedir un clic real con F3 abierto. El fix en `styles.css` pone `#panel-pill` en z-index 7 y `#debug` con `pointer-events: none` (paso 14).
  - **AC85 (nuevo):** el marcador ya no tapa el rótulo del jefe. Se ancla al punto del rótulo y se desplaza hacia arriba (paso 10).
  - Files to touch: los mismos 16 archivos, con notas del ciclo 1. AC76 incluye `tests/qa_s1.rs`.
