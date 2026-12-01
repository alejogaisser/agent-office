<!-- software-team plan -->
# S8: Métricas, Opciones de solo lectura e idioma

## Handoff
### Goal
Tres cosas, sin tokens, sin red y sin escribir en `~/.claude`:
1. `office-dump --metrics --from --to` calcula las 3 métricas de Success metrics y las imprime en JSON: esperas largas (P75 y % de más de 5 min, por separado para preguntas y fin de turno), choques con el límite sin aviso y % de días de actividad con 3 o más acciones con intención.
2. Una pestaña «Opciones» con tres tarjetas de solo lectura: «Avisos de Windows» (cada motivo, la alerta de límite y la nota de «no entregado»), «Registro de uso» (prendido o apagado, ruta, referencia de «nuevo», desde cuándo hay marcas y las últimas marcas) y «Gráficos» (vida en reposo activa, en bajo consumo o detenida por Windows). Ninguna cambia un ajuste.
3. El log de uso suma la línea `alert` de la alerta de umbral, y todo texto nuevo queda en castellano rioplatense con voseo. Los rótulos que ya existían quedan en inglés.

Prioridad del usuario: que funcione, sin pulido visual.
### Context
- Rama `functional`, HEAD `052d55c`, con S1–S4b y S9–S11 cerrados. Fuentes: `build/slices.md` (S8, Common constraints, Common context y Decisiones del usuario), `spec.md` (US2, US7, US17, AC23, AC25, AC61, AC62, Success metrics, A4, A6, A7 y A12), `ux/flows.md` (F8, E3, E4, Microcopy «Avisos de Windows», «Registro de uso» y «Pie permanente») y `ux/prototype.html` (`tabOpciones`, líneas 973 a 983).
- **Lo que ya existe (S4):**
  - core `usage.rs`: `UsageEvent`, `encode` y `decode`, `UsageLog` con dos archivos de 1 MiB, `last_look_away` y `dir_allowed`. El nombre `alert` quedó reservado para S6;
  - host `usage.rs`: `UsageHost` (`status()` y `new_since()`), `usage_mark` y `get_usage_status`;
  - `toast.rs`: `deliver_with` → `Delivery::{Shown, NotDelivered}` y la marca `notify` solo si se mostró;
  - `panel.ts`: `registerTab`, `invalidate`, `onTab` y la clave `opciones` en `TabKey` y `safe_tab`.
- **Gráficos (S9):** la vida en reposo se detiene con `prefers-reduced-motion: reduce`, que WebView2 toma de «Efectos de animación» de Windows (AC66, verificado por Codex). `setAmbient` acota `ambientFps` a 0..30 (`scene/renderer.ts:325`). `get_ambient_fps` devuelve el valor crudo.
- **Contratos de S6 (Codex, rama `graphics`, plan aprobado y sin código todavía):**
  - S6 decide la alerta una vez por bloque de 5 h y la entrega por el sistema de toasts que ya existe (`toast.rs`, con permiso para agregados `// codex:`);
  - el umbral es 80 por defecto y se valida al cargar `config.json` (AC16). El plan no fija el nombre de la clave ni de la función;
  - los textos van en `ui/src/usage-panel.ts`.
  - En el worktree de Codex, S5 en curso expone `office://quota`, `get_quota` y `QuotaSnapshot` (observado el 2026-11-30; puede cambiar). S8 no los usa.
  - Cada punto de S8 que depende de S6 lleva la marca **[S6]**.
- **ADR:** 0012 (S4) y 0013 (S4b) están reservados y todavía no tienen archivo en `docs/decisions/`, así que S8 usa la **0014**.
- Lecciones aplicadas:
  - un valor que se acota llega a la UI por la misma regla;
  - la lógica de Win32 va detrás de código puro con tests;
  - la ventana de prueba se busca por la clase «Tauri Window» y el PID;
  - los banners no se ven por UIA;
  - se usa un `CARGO_TARGET_DIR` propio;
  - cada campo de serde nuevo es tolerante.
### Constraints
- Las Common constraints de `slices.md` (verbatim del spec): cero tokens, cero red, solo lectura sobre `~/.claude`, nunca abrir `*.key`, «Historia», «Legal y privacidad», «Idioma» y «Accesibilidad» (ningún estado se transmite solo con color). Siguen valiendo los ADR 0001 a 0011.
- Out of scope 10 del spec: Opciones no tiene ningún control que cambie un ajuste. No se agregan claves de config ni se escribe `config.json`.
- **El log de uso sigue con vocabulario cerrado.** Solo se suma `alert via=(toast|panel)`, sin porcentajes, títulos ni textos. Las líneas existentes no cambian, así que AC113, AC114 y AC24 (b) siguen pasando.
- **Las métricas se calculan offline** en `office-core`, desde los transcripts y el log de uso, sin guardar nada. El JSON de salida lleva solo fechas, números y `null`: nunca títulos, rutas ni textos.
- **Carril de Codex:** no se tocan `ui/src/scene/**`, `ui/src/tooltip.ts`, `ui/src/sidebar.ts`, `ui/src/usage-panel.ts`, `crates/office-core/src/{quota,scan,flow,line}.rs` ni `notify.rs`. En los compartidos (`src-tauri/src/{lib,toast}.rs`, `ui/src/{ipc,types,main}.ts`, `styles.css` y `scripts/simulate.mjs`) solo entran agregados. Si S8 necesita algo de Codex, va como PEDIDO (ver Risks).
- No se agregan crates, plugins ni paquetes npm. No cambian los `Cargo.toml`, `Cargo.lock`, `package.json`, `tauri.conf.json` ni `capabilities/`.
- Los AC propios van de AC138 a AC199 y el ADR es el 0014. Los tests existentes no se modifican: los nuevos van en archivos nuevos.
- Las pruebas usan `AGENT_OFFICE_CLAUDE_DIR`, `AGENT_OFFICE_USAGE_DIR` y `CARGO_TARGET_DIR` propios. Nunca se compila en `target/`.
### Files to touch
Bloque A (se construye antes de S6):
- `crates/office-core/src/usage.rs` (modify): `AlertVia`, `UsageEvent::Alert`, `read_all`, `recent`, `first_at`, `is_intentional` y `default_dir`.
- `crates/office-core/src/metrics.rs` (create): rango local, repaso de Main, choques, uso diario e informe.
- `crates/office-core/src/lib.rs` (modify): `pub mod metrics;`.
- `crates/office-core/src/bin/office-dump.rs` (modify): `--metrics`, `--from`, `--to` y `--utc-offset`.
- `crates/office-core/tests/metrics.rs` y `crates/office-core/tests/usage_s8.rs` (create).
- `src-tauri/src/options.rs` (create): `OptionsState`, el estado de entrega de los avisos, `get_options_status` y el evento `office://options-changed`.
- `src-tauri/src/usage.rs` (modify): `UsageHost::dir()`.
- `src-tauri/src/toast.rs` (modify): `options::note_delivery` en los 3 caminos de entrega, y `AGENT_OFFICE_TOAST_BLOCKED` para pruebas.
- `src-tauri/src/lib.rs` (modify): `mod options;`, un `manage` y un nombre al final de `generate_handler!`.
- `ui/src/types.ts`, `ui/src/ipc.ts` (modify): `OptionsStatus`, `getOptionsStatus()` y `onOptionsChanged()`.
- `ui/src/options.ts` (create): pestaña «Opciones».
- `ui/src/main.ts` (modify): registra la pestaña.
- `ui/src/styles.css` (modify): unas pocas reglas al final.
- `scripts/simulate.mjs` (modify): escenario `metrics`.
- `README.md` (modify): métricas, Opciones, `alert` y la variable de prueba.

Bloque B (después de que S6 llegue a `functional`):
- `src-tauri/src/options.rs` (modify): el umbral real **[S6]**.
- `src-tauri/src/worker.rs` y/o `toast.rs` (modify, solo si Codex no cumplió los PEDIDOS 1 y 3): las marcas `alert` y la guarda de `notify` **[S6]**.
### Out of scope
- Las tarjetas opt-in de Opciones (% real y control, S12 a S15), «Pregunta: prendido solo» (AC10 c, S13), el pie ámbar y el enlace del pie a Opciones.
- Cambiar ajustes desde la app, guardar las métricas, mostrarlas en la UI y leer `config.json` en `office-dump`.
- Re-auditar el idioma de las pantallas de S12 a S17, que todavía no existen: AC62 se vuelve a correr en S17.
- El texto y la lógica de la alerta, del ranking y de la píldora (S6), y las historias de Later y el Out of scope del spec.
### Acceptance criteria
Preparación:
- **P/R:** desde `C:\dev\agent-office`, con `$tmp` y `$usage` nuevos en cada corrida, `$env:AGENT_OFFICE_CLAUDE_DIR=$tmp`, `$env:AGENT_OFFICE_USAGE_DIR=$usage` y `$env:CARGO_TARGET_DIR="$env:TEMP\ao-s8-target"`.
  - P es `npm --prefix ui run tauri dev`.
  - R es `npx --prefix ui tauri build --no-bundle` y se arranca `$env:TEMP\ao-s8-target\release\agent-office.exe`.
  - Si se usa `APPDATA` temporal, el config va ahí. Si no, se copia `%APPDATA%\agent-office\config.json` a `$tmp\config.bak` y se restaura al final.
- **DOM:** se lee por CDP en loopback (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`), como en S4 y S4b. La ventana se maneja con `ShowWindow` sobre la clase «Tauri Window» y el PID propio, sin mouse ni teclado reales.
- **Logs:** `$ulog = "$usage\usage.log"`. `$dlog` es el log de depuración.
- **Expresión del log de uso** (`$re`): la de AC114, con `|alert via=(toast|panel)` agregado a la alternancia de tipos.

**Spec**
- AC23 (US7): El log registra solo marcas de eventos. Check: correr AC7, AC8, AC15, AC56 y AC50, cambiar de pestaña una vez y después buscar en el log de uso con `Select-String` las rutas, los comandos y los textos de informe y de pregunta del escenario. Pass:
  - Hay una línea por cada uno de estos eventos: notificación emitida, alerta de umbral, foco de la ventana (marcando si fue al arrancar), pérdida de foco o minimizado, y cada acción con intención de la métrica de uso (clic en una tarjeta, una píldora, el marcador o una notificación; cambio de pestaña; «Ir a Claude»; respuesta, aprobación o rechazo).
  - Cada línea tiene hora, tipo y, si corresponde, el id de la sesión.
  - La búsqueda da 0 coincidencias.

  Concreto, **[S6], bloque B**:
  - R con `$usage` nuevo; arrancar y enfocar.
  - Minimizada: `--scenario waiting-permission` (AC7). AC8: el clic en el banner, con la instalación temporal de la lección del 2026-11-28, que se desinstala al final, o un clic del usuario.
  - Minimizada: `--scenario usage-climb` (AC15, el escenario lo agrega Codex).
  - `--scenario waiting`: tocar la píldora de C (AC56), la tarjeta de B e «Ir a Claude» (AC50), y tocar «Sesión».
  - Pass:
    - el 100 % de las líneas cumple `$re`;
    - hay `focus start`, `blur` o `minimize`, `notify reason=permission n=1 s=<B>`, `notify-click s=<B>`, exactamente un `alert via=toast` y ningún `notify reason=mixed n=0`, además de `act pill s=<C>`, `act card s=<B>`, `act goto-claude s=<B>` y `act tab tab=sesion`;
    - `Select-String -SimpleMatch` de `SECRET`, `Sim `, `C:\sim`, `npm`, `echo`, `Which option` y los textos de pregunta de `waiting` da 0.
    - Las líneas `answer`, `approve` y `reject` quedan para S13 y S14 (el vocabulario ya las acepta).
- AC25 (US7): Las 3 métricas se calculan sin tokens. Check: un comando de `office-dump` (el architect define el flag) con un rango de fechas, corrido sobre un fixture con resultados conocidos. Pass: imprime en JSON, iguales a los esperados del fixture:
  - el P75 y el % de esperas de más de 5 min, por separado para preguntas y para fin de turno;
  - los choques sin aviso;
  - el % de días de actividad con 3 o más acciones con intención, sin contar el foco al arrancar.

  Concreto, **bloque A**:
  - `node scripts/simulate.mjs --root $tmp --scenario metrics --usage-out $u` (paso 12) imprime `EXPECT metrics <json>` y `EXPECT metrics-utc <json>`.
  - Correr `cargo run -q -p office-core --bin office-dump -- --metrics --claude-dir $tmp --usage-dir $u --from 2026-11-02 --to 2026-11-04 --utc-offset -03:00`.
  - Pass:
    - `($out | ConvertFrom-Json | ConvertTo-Json -Depth 5 -Compress)` es igual a lo mismo aplicado a `EXPECT metrics`, que es `waits.question {count 4, p75Ms 360000, over5MinPct 50.0, open 1}`, `waits.finished {count 4, p75Ms 480000, over5MinPct 75.0, expired 1}`, `hits {total 3, withoutAlert 2, uncovered 0}` y `dailyUse {activeDays 3, daysWith3Actions 2, pct 66.7}`;
    - con `--utc-offset +00:00`, la salida es igual a `EXPECT metrics-utc` (`question.count` 3 y `dailyUse.pct` 33.3), lo que prueba que el día local cuenta.
- AC61 (US2, US7, US17): Opciones informa sin cambiar nada. Check: abrir Opciones con la configuración por defecto; después, apagar en `config.json` el registro de uso, prender «Pregunta» y poner `ambientFps` en 0, reiniciar y volver a abrir Opciones; después, repetir AC11; por último, con `ambientFps` por defecto, apagar los efectos de animación de Windows (AC66) y volver a abrir Opciones. Pass:
  - Hay tarjetas de solo lectura que muestran el estado de cada motivo de aviso (Pregunta, Terminó, Permiso, alerta de límite) y del registro de uso (prendido o apagado, dónde está y sus últimas marcas, sin contenido).
  - Hay una tarjeta «Gráficos» de solo lectura que dice, en texto, en cuál de tres estados está la vida en reposo: activa (con su tope de fps), en bajo consumo (`ambientFps` en 0) o detenida porque Windows tiene apagados los efectos de animación.
  - Reflejan los cambios de `config.json` después del reinicio.
  - Después de AC11 aparece la nota neutra «Windows no entregó el último aviso (revisá Configuración > Sistema > Notificaciones)».
  - Ninguna de esas tarjetas tiene controles que cambien un ajuste.

  Concreto (bloque A en todo, salvo la fila «Límite de 5 h», que es **[S6]**):
  - (1) R sin config y con `--scenario static --sessions 1 --subs 0 --idle`; tocar «Opciones».
    - `[data-card=avisos] li[data-motive]` da `question` «apagado», `finished` «apagado», `permission` «prendido» y `limit`: «prendido (umbral 80 %)» **[S6]**. Antes de S6 dice «todavía no disponible en esta versión».
    - `[data-card=registro] .otag` dice «Prendido», `code.opath` es `$ulog` y `details.omarks pre` tiene marcas.
    - `[data-card=graficos] [data-life]` es `active`, con el texto «activa, hasta 24 fps».
  - (2) Config `{"usageLog":false,"notify":{"question":true},"ambientFps":0}` y reiniciar R. Pregunta «prendido», registro «Apagado», sin `details.omarks`, y `data-life` `low`, con el texto «en bajo consumo (ambientFps en 0)».
  - (3) AC11: R con `$env:AGENT_OFFICE_TOAST_BLOCKED="1"`, minimizada, y `--scenario waiting-permission`; restaurar y abrir «Opciones».
    - `p.onote[data-note=undelivered]` dice el texto de flows E4, y `$dlog` tiene una sola línea `notify not delivered: disabled forced`.
    - El camino real (apagar las notificaciones en Windows) queda opcional, con el usuario.
  - (4) Config por defecto y efectos de animación apagados: `SPI_SETCLIENTAREAANIMATION` en 0, que se restaura al final, o, si no hay permiso para tocar Windows, `--force-prefers-reduced-motion` en `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, como en S11. `data-life` es `stopped`, con el texto «detenida: Windows tiene apagados los efectos de animación».
  - En cada paso, `document.querySelectorAll('#panel [data-card] :is(input,select,textarea,button)').length === 0`.
- AC62 (US1–US15): Lo nuevo está en castellano y lo existente no cambia. Check: recorrer todas las pantallas nuevas (panel, pestañas, tarjetas, píldoras, diálogos, notificaciones) y las existentes (barra lateral, botones de cámara, overlay F3). Pass: todo texto nuevo está en castellano rioplatense con voseo. Los rótulos que ya existían (por ejemplo, Buildings, Fit y los campos de F3) siguen en inglés, sin cambios.

  Concreto (bloque A para lo de Claude; **[S6]** para «Límite de 5 h», el ranking, la píldora y la alerta):
  - Recorrer y anotar en una tabla de Verification, pantalla por pantalla:
    - Ahora («Te esperan», tarjetas de Pregunta, Permiso y Terminó, el banner «Abrí Claude»);
    - Sesión (Qué pasó);
    - Opciones;
    - las píldoras de espera y del panel colapsado;
    - el botón de sesiones viejas y el «· vieja»;
    - los textos de `notify.rs` («Te espera · Permiso», «N sesiones te esperan»);
    - la sección de Codex `usage-panel.ts` y la notificación de la alerta.
  - Pass: ningún texto nuevo en inglés ni con «tú» o «usted». `git diff 052d55c -- ui/index.html` no toca «Rotate left», «Fit to view» ni «Fit». «Buildings», «No open Claude Code sessions found.», «catalog unavailable» y los campos de F3 siguen iguales.
  - Lo que falle en archivos de Codex se le pide por PEDIDO 4.

**Propios**
- AC138: Los tests del core pasan. Check: `cargo test -p office-core`. Pass: sale con 0. Pasan, sin modificar, todos los existentes, y los nuevos de `tests/metrics.rs` y `tests/usage_s8.rs` (paso 4).
- AC139: Builds sin dependencias nuevas y carril de Codex intacto. Check:
  - `npm --prefix ui run build` y `cargo build -p agent-office`;
  - `git diff 052d55c --stat -- Cargo.lock ui/package.json crates/office-core/Cargo.toml src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/capabilities ui/src/scene ui/src/tooltip.ts ui/src/sidebar.ts ui/src/usage-panel.ts crates/office-core/src/line.rs crates/office-core/src/notify.rs`, contando solo los commits de S8.

  Pass: los builds salen con 0 y el diff de S8 sobre esos paths está vacío.
- AC140: Tests del host. Check: `cargo test -p agent-office --lib`. Pass: pasan los existentes y los nuevos `options_note_delivery_flips`, `options_status_ambient_clamped`, `options_threshold_none_before_s6` y `toast_forced_block`.
- AC141 (US7): La línea `alert` respeta el vocabulario. Check: `cargo test -p office-core --test usage_s8`. Pass:
  - `usage_alert_roundtrip`: `encode(…, Alert{via:Toast})` da `<ms> alert via=toast`, y `decode` lo devuelve igual;
  - `decode` da `None` con `alert via=sms` y con `alert` sin `via`. `alert via=toast x=1` da `Alert{via:Toast}`, porque las claves desconocidas se ignoran igual que en las otras líneas;
  - las líneas de S4 se codifican byte a byte igual que antes.
- AC142 (US7, borde): El comando falla bien y no inventa datos. Check: `office-dump --metrics` (a) sin `--from`; (b) con `--from 2026-11-05 --to 2026-11-02`; (c) con `--from 2026-13-01`; (d) con `--utc-offset 3`; (e) sobre un `$tmp` vacío y un `--usage-dir` inexistente. Pass:
  - de (a) a (d), código 2, una línea en stderr y nada en stdout;
  - (e) código 0, con `count` 0, `p75Ms` `null`, `over5MinPct` `null`, `hits.total` 0, `dailyUse.activeDays` 0, `pct` `null` y `usageLogFrom` `null`.
- AC143 (US2, US7, US17): Opciones no escribe nada. Check: R con `--scenario static`. Guardar `Get-FileHash` de `$tmp\**`, del `config.json` y de `$ulog`, y contar sus líneas. Abrir «Opciones», abrir «Ver las últimas marcas», alternar 3 veces entre «Ahora» y «Opciones» y esperar 30 s. Pass:
  - los hashes de `$tmp` y de `config.json` son iguales y no hay archivos nuevos en `$tmp`, en `%APPDATA%\agent-office` ni en `$usage`;
  - `$ulog` solo ganó líneas `act tab tab=(opciones|ahora)`;
  - `localStorage.length` es 0.
- AC144 (US2): La nota de «no entregado» llega sola y se va sola. Check: R con `AGENT_OFFICE_TOAST_BLOCKED=1` y «Opciones» abierta. (a) Con el foco en una ventana propia de prueba (`notepad` lanzado por el tester), con Agent Office visible, `--scenario waiting-permission`. (b) Reiniciar sin la variable y repetir minimizada. Pass:
  - (a) `[data-note=undelivered]` aparece en 2 s o menos después de `WRITE … registry B waiting`, sin tocar la app;
  - (b) después de un `notify shown` en `$dlog`, la nota ya no está.
- AC145 (US7): «Registro de uso» muestra marcas sin contenido y desde cuándo. Check: con `$usage\usage.1.log` prellenado con `1793502000000 focus start` (desde el 01/11/2026), R y `--scenario waiting`: tocar la píldora de C, la tarjeta de B y «Opciones», y abrir «Ver las últimas marcas». Después, con `$usage` vacío, repetir. Pass:
  - como mucho 10 líneas, de la más nueva a la más vieja, cada una con la forma `^\d{2}:\d{2}:\d{2} · [^·]+( · s-[A-Za-z0-9]{4})?$`;
  - la primera es «pestaña Opciones»; están «píldora · s-…» y «tarjeta · s-…»;
  - `p.ofrom` dice «Hay marcas desde el 01/11/2026 HH:MM», con la hora local de ese ms, y `p.oref` trae la hora de `newSince` en HH:MM:SS;
  - `Select-String` de `Sim `, `SECRET` y `C:\sim` en el `innerText` del panel da 0;
  - con `$usage` vacío, el `pre` dice «(todavía sin marcas)» y no hay `p.ofrom`.
- AC146 (US7): Línea base real, solo lectura y solo números. Check: con el OK del usuario, sin `AGENT_OFFICE_CLAUDE_DIR` ni `--usage-dir`: `office-dump --metrics --from <hoy−14> --to <hoy−1> --utc-offset -03:00`. Antes y después: `Get-FileHash ~\.claude\settings.json` y `(Get-ChildItem ~\.claude -Recurse -File).Count`. Pass:
  - sale con 0 en 180 s o menos;
  - el JSON solo tiene las claves del paso 2, con valores numéricos, `null` o las fechas `YYYY-MM-DD`;
  - el hash y el conteo de archivos no cambian (salvo transcripts que escriba Claude mientras corre, que se anotan).
  - El resultado queda en Verification como línea base de Success metrics.
- AC147: El README dice la verdad. Check: leer `README.md`. Pass:
  - «Usage log» lista la línea `alert` y dice desde cuándo hay datos;
  - una sección «Metrics» explica `--metrics`, `--from`, `--to`, `--utc-offset` y `--usage-dir`, las 3 métricas con sus reglas (las de Design decisions) y que el JSON solo lleva números;
  - «Windows notifications» menciona la tarjeta de Opciones y la nota;
  - Environment variables tiene `AGENT_OFFICE_TOAST_BLOCKED` (solo para pruebas).
- AC148 (US4, US7, **[S6], bloque B**): La integración con S6 cumple el contrato. Check:
  - (a) R minimizada con `--scenario usage-climb`;
  - (b) R enfocada con el mismo escenario;
  - (c) config con el umbral de S6 en 60, reiniciar y abrir «Opciones»;
  - (d) el umbral en 150.

  Pass:
  - (a) exactamente 1 `alert via=toast` y 0 `notify` con `n=0`;
  - (b) exactamente 1 `alert via=panel` y ninguna notificación;
  - (c) «prendido (umbral 60 %)»;
  - (d) «prendido (umbral 80 %)», igual a lo que usa la alerta (AC16).
- AC149: S4 no cambia (regresión). Check: `cargo test -p office-core --test usage --test timeline`, `cargo test -p agent-office --lib usage` y de nuevo AC113 y AC24 (b) con los Check de `S4-plan.md`. Pass: todo pasa como en S4.

## Design decisions and trade-offs
- **Métricas offline en el core, no en la app.** `metrics.rs` lee los transcripts completos de las sesiones cuyo Main tiene un mtime posterior a `--from` (con `discovery::scan_recent`), línea por línea con `BufRead::read_until` y `line::parse_line`, más el log de uso con `usage::read_all`. No guarda nada.
  - Descartadas:
    - calcularlas en la app, porque suma CPU y memoria al host de 40 MB para algo que se lee a los 14 o 30 días;
    - reusar `scan.rs` de S5, porque es de Codex, todavía no está en `functional` y ataría S8 a S6.
- **Esperas (Success metrics, fila 1).** Se repasa solo el transcript de Main, en orden:
  - **Pregunta:** va desde el `ToolUse` de `AskUserQuestion` hasta su `ToolResult`, o hasta el próximo mensaje real del usuario. Sin fin, cuenta en `open`.
  - **Terminó:** va desde el primer cierre de turno (`end_turn` sin herramientas pendientes, o `stop_hook_summary`) hasta el próximo mensaje real del usuario. Un `<task-notification>` cancela la espera, porque Main sigue trabajando (la regla de AC5 sin mirar los subagentes). `isMeta` e `isCompactSummary` se ignoran. Una espera de más de `finished_max_ms` (4 h, A12) no entra en el P75 y cuenta en `expired`.
  - Una espera entra si su inicio cae en el rango. El P75 se calcula por rango más cercano (`ceil(0,75·n)`). «Más de 5 min» significa `> 300.000 ms`. Los % llevan 1 decimal.
  - `parse_line` no distingue un prompt escrito de uno automático, así que `metrics::auto_kind(bytes)` hace una segunda proyección tolerante (`Option<Value>`), solo sobre las líneas que dieron `UserPrompt`. Así no se toca `line.rs` (que es de Codex en S5) ni el reductor en vivo.
- **Choques sin aviso (fila 2).**
  - Un choque es un `QuotaRejected` con `limit_type == "five_hour"` dentro del rango, deduplicado por `resets_at` (o por su `ts` si no tiene) y en cualquier transcript, Main o subagente.
  - Tuvo aviso si hay una línea `alert` dentro de `[resets_at − 5 h, rechazo − 15 min]`.
  - Si el log de uso empieza después del inicio de esa ventana, o no existe, el choque cuenta en `uncovered` y no en `withoutAlert`: sin datos no se puede afirmar que no hubo aviso.
- **Uso diario (fila 3).** Un día de actividad es un día local con algún `AssistantMsg` o `UserPrompt` en cualquier transcript. Cuenta si tiene 3 o más acciones con intención (`act *` o `notify-click`). `focus`, incluido `focus start`, nunca cuenta.
- **Día local sin crates.** El core no tiene zona horaria y no puede sumar dependencias, así que el flag es `--utc-offset ±HH:MM` (por defecto `+00:00`, que se repite en el JSON). El README muestra `-03:00`.
- **`alert via=toast|panel`, una por bloque.** Se escribe cuando la política de S6 marca el bloque como avisado:
  - `toast`, si mandó la notificación de Windows;
  - `panel`, si solo resaltó (con foco, o al arrancar ya arriba del umbral).

  La notificación del límite no escribe `notify`, porque su formato exige motivo y sesiones. La línea `alert` es su marca de «notificación emitida».
- **Opciones = una consulta y un evento.**
  - `get_options_status` devuelve todo de una vez: `notify` (de la config del arranque), `alertThresholdPct` (`null` hasta S6), `lastDelivery` (en memoria), `usage` (el `UsageStatus` de S4 más `firstAt` y `recent`, hasta 10 líneas ya recodificadas y por eso sin contenido) y `ambientFps` (acotado a 0..30, la misma regla de `setAmbient`).
  - La UI vuelve a consultar al abrir la pestaña, en el `focus` de la ventana y con `office://options-changed`, que emite el hilo de toasts cuando cambia la entrega.
  - El estado de Windows sale de `matchMedia("(prefers-reduced-motion: reduce)")`, igual que en la escena, sin tocar `scene/`.
  - Descartados:
    - sumar campos a `AppState`, porque choca con cada merge de Codex;
    - comandos sueltos por tarjeta, porque son más superficie para lo mismo.
- **Precedencia de «Gráficos»:** primero Windows (detenida), después `ambientFps` 0 (bajo consumo) y si no, activa hasta N fps (el orden del prototipo).
- **`AGENT_OFFICE_TOAST_BLOCKED=1`:** hace que `blocked()` responda «forced». Sirve para probar AC11 y AC61 sin tocar la configuración de Windows del usuario (S3 dejó el camino real sin verificar a pedido suyo). No agrega red ni escrituras.
- **Microcopy:** se usa el de flows, con dos cambios: «Pesa 2 MB como máximo» (decisión del 2026-11-29) y, en el registro, «Hay marcas desde el DD/MM/AAAA HH:MM» (riesgo F21 de S4).

## Risks and edge cases
- **PEDIDOS a Codex** (los pasa el orquestador a la nota de coordinación):
  1. **Marca `alert` [S6]:** cuando la política de S6 marque el bloque como avisado, llamar una vez a `crate::usage::mark(&app, UsageEvent::Alert { via: AlertVia::Toast | AlertVia::Panel })`. Para eso, Codex mergea `functional` con el bloque A antes de cerrar S6. Si S6 llega sin la marca, S8 la agrega en el paso 17, en su carril (`worker.rs` o `toast.rs`).
  2. **Umbral efectivo [S6]:** exponer `impl Config { pub fn quota_alert_threshold_pct(&self) -> u8 }`, la misma función que usa la alerta (un valor inválido da 80), y avisar el nombre de la clave en `config.json`. Sin eso, AC61 y AC148 no pueden mostrar el umbral real.
  3. **Toast del límite sin `notify` [S6]:** si la notificación del límite pasa por el bucle de `imp::spawn`, no tiene que escribir `UsageEvent::Notify` (con una guarda `!t.sessions.is_empty()` o su propio camino). Su clic escribe `notify-click` sin `s=`, como hoy con un `launch` vacío.
  4. **Idioma [S6]:** los textos de `usage-panel.ts` y de la alerta van en castellano rioplatense con voseo. Lo que AC62 marque se corrige en el carril de Codex.
  5. **`toast.rs` compartido:** S8 suma 3 llamadas y la variable de prueba, y S6 suma el destino del límite. Los dos cambios son aditivos y se resuelven conservando los dos lados, como en `dbd431d`.
- **Si S6 cambia el plan:** el bloque A no depende de S6. Con otro mecanismo de alerta, solo cambian los pasos 16 y 17 y AC148.
- **Formato de `<task-notification>` sin verificar:** se detecta en un string o en el primer bloque de texto. Antes de cerrar, contar las coincidencias en los datos reales, solo lectura y sin copiar contenido: `Select-String -SimpleMatch '<task-notification>' -List`. Si no aparece, AC5 en las métricas se apoya solo en `isMeta`, y se anota.
- **Una respuesta del usuario con un subagente en segundo plano trabajando y sin notificación todavía:** cuenta como «Terminó» desde el `end_turn`, aunque la app en vivo no la mostraba. Es un borde que se documenta.
- **Rendimiento:** 30 días son unos 500 MB, y `parse_line` salta el contenido. Se estima entre 10 y 60 s offline. El filtro por mtime descarta los archivos viejos. No toca el presupuesto de la app.
- **Cobertura del log:** con el log apagado, rotado (2 MB) o escrito por varias instancias, las métricas salen sesgadas. `usageLogFrom` y `uncovered` lo hacen visible. Las pruebas usan `AGENT_OFFICE_USAGE_DIR`.
- **`office-dump` no lee `config.json`** (observación de S4b): usa `finished_max_ms` por defecto (240 min). Se documenta.
- **`simulate.mjs`:** Codex tiene permiso para agregar bloques `// codex:`. Antes de editarlo, el orquestador avisa en la nota (regla 2) y el bloque `metrics` va aparte.

## Ordered steps
**Bloque A: se construye ya, sin esperar a S6.**
1. **`usage.rs` del core:**
   - `#[derive(Debug, Clone, Copy, PartialEq, Eq)] pub enum AlertVia { Toast, Panel }`, con `as_str` y `parse`;
   - `UsageEvent::Alert { via: AlertVia }` al final del enum. `encode` da `alert via=<v>`. `decode` exige `via` válido y, como las otras líneas, ignora claves desconocidas;
   - `pub fn is_intentional(ev) -> bool` (`Action` o `NotifyClick`);
   - `pub fn read_all(dir) -> Vec<(i64, UsageEvent)>`: `usage.1.log` y después `usage.log`, cada uno leído hasta `ROTATE_BYTES`, salteando las líneas rotas y en orden de archivo;
   - `pub fn recent(dir, n) -> Vec<(i64, UsageEvent)>`: de la más nueva a la más vieja, con los últimos 64 KiB de `usage.log` y, si faltan, de `usage.1.log`;
   - `pub fn first_at(dir) -> Option<i64>`: la primera línea válida de `usage.1.log`, o si no de `usage.log` (los primeros 4 KiB);
   - `pub fn default_dir(env: Option<OsString>, local: Option<OsString>) -> Option<PathBuf>`, con la misma regla que `resolve_dir` del host, sin el chequeo de la carpeta de Claude.
2. **`metrics.rs`:**
   - Constantes: `OVER_MS = 300_000`, `ALERT_LEAD_MS = 900_000` y `WINDOW_MS = 18_000_000`.
   - `pub struct Range { pub from_ms: i64, pub to_ms: i64, pub offset_ms: i64, from: String, to: String, offset: String }`, con `Range::new(from, to, offset) -> Result<Range, String>` (fechas `YYYY-MM-DD` válidas, `from <= to` y offset `^[+-]\d{2}:\d{2}$`), `contains(ts)` (`[from 00:00 local, to+1 00:00 local)`) y `day_of(ts) -> i64`.
   - `pub enum AutoKind { Typed, TaskNotification, Meta }` y `pub fn auto_kind(bytes: &[u8]) -> AutoKind`.
   - `#[derive(Default)] pub struct WaitSamples { pub question: Vec<i64>, pub finished: Vec<i64>, pub open: u32, pub expired: u32 }`.
   - `#[derive(Default)] pub struct MainReplay { pending_q: HashMap<String, i64>, pending_tools: HashSet<String>, finished_at: Option<i64> }`, con `feed(&mut self, evs: &[LineEvent], auto: AutoKind, r: &Range, finished_max_ms: i64, out: &mut WaitSamples)` y `finish(self, r, out)`, según Design decisions.
   - `pub struct Hit { pub at: i64, pub resets_at: Option<i64> }`. `pub fn hit_stats(hits: &[Hit], alerts: &[i64], usage_from: Option<i64>) -> HitStats`.
   - `pub fn daily_use(days: &BTreeSet<i64>, usage: &[(i64, UsageEvent)], r: &Range) -> DailyUse`.
   - `pub fn p75(v: &mut [i64]) -> Option<i64>` y `pub fn pct1(num: u32, den: u32) -> Option<f64>`.
   - Las salidas son serializables en camelCase, con `rename` explícito en `over5MinPct` y `daysWith3Actions`:
     - `QuestionStats { count, p75_ms, over5_min_pct, open }`;
     - `FinishedStats { count, p75_ms, over5_min_pct, expired }`;
     - `HitStats { total, without_alert, uncovered }`;
     - `DailyUse { active_days, days_with3_actions, pct }`;
     - `MetricsReport { from, to, utc_offset, waits: { question, finished }, hits, daily_use, usage_log_from }`.
   - `pub fn compute(claude_dir: &Path, usage_dir: Option<&Path>, r: &Range, finished_max_ms: i64) -> MetricsReport`: lee `projects`, con un `MainReplay` por Main; cada línea de Main o de un subagente suma choques y días; la última línea sin `\n` también cuenta.
3. **`lib.rs` y `office-dump`:**
   - `pub mod metrics;`.
   - Flags `--metrics`, `--from`, `--to` y `--utc-offset` (y se reusa `--usage-dir`; si no viene, `usage::default_dir` con las variables de entorno).
   - Si hay error, `eprintln!` y `exit(2)`. Si no, imprime el JSON del informe con `Config::default().finished_max_ms()`.
   - Actualizar `--help`.
4. **Tests:**
   - `tests/metrics.rs`:
     - `metrics_p75_nearest_rank`
     - `metrics_range_parse`
     - `metrics_auto_kind` (string, bloques, `isMeta`, `isCompactSummary` y tipo raro sin error)
     - `metrics_question_waits` (respondida, cortada por un prompt, abierta y fuera de rango)
     - `metrics_finished_ac5` (la notificación cancela, `isMeta` se ignora y más de 4 h va a `expired`)
     - `metrics_hits_dedupe_and_window` (`resetsAt` repetido, aviso 10 min antes, aviso fuera de la ventana, `seven_day` ignorado y `uncovered`)
     - `metrics_daily_use_local_day` (23:30 a −03:00 y `focus start` que no cuenta)
     - `metrics_compute_tempdir`
   - `tests/usage_s8.rs`:
     - `usage_alert_roundtrip`
     - `usage_alert_rejects_bad_via`
     - `usage_s4_lines_unchanged`
     - `usage_read_all_order`
     - `usage_recent_newest_first`
     - `usage_first_at`
     - `usage_default_dir`
5. **`src-tauri/src/usage.rs`:** `pub fn dir(&self) -> Option<&Path>` (solo si está prendido).
6. **`src-tauri/src/options.rs`:**
   - `pub struct OptionsState { notify: NotifyConfig, ambient_fps: u32, alert_threshold_pct: Option<u8>, last: Mutex<Option<(bool, i64)>> }`, con `new(&Config)` (`ambient_fps.min(30)` y el umbral en `None`) y `pub(crate) fn note(&self, ok: bool, at: i64) -> bool`, que da `true` si cambió el estado mostrado.
   - `pub fn note_delivery(app: &AppHandle, ok: bool)`: emite `office://options-changed` si cambió.
   - `#[tauri::command] pub fn get_options_status(state: State<OptionsState>, usage: State<UsageHost>) -> OptionsStatus` (camelCase): `{ notify, alertThresholdPct, lastDelivery: {ok, at} | null, usage: UsageStatus, usageFirstAt, usageRecent: Vec<String> (hasta 10, con usage::encode), ambientFps }`.
   - Los tests de AC140.
7. **`toast.rs`:**
   - después de `deliver_with`: `crate::options::note_delivery(&api.app, matches!(d, Delivery::Shown))`;
   - en la rama de error del notifier y en el handler `Failed` (con un clon de `app`): `note_delivery(…, false)`;
   - `WinRtApi` suma `forced: bool`, que se lee una vez de `AGENT_OFFICE_TOAST_BLOCKED == "1"`; `blocked()` devuelve `Some("forced")` primero. El test `toast_forced_block` usa `FakeApi`. No cambian las firmas ni las líneas `notify`.
8. **`src-tauri/src/lib.rs`:** `mod options;`, `app.manage(options::OptionsState::new(&cfg))` antes del worker y `options::get_options_status` al final de `generate_handler!`.
9. **`types.ts` e `ipc.ts`:** `OptionsStatus`, `getOptionsStatus()` y `onOptionsChanged(cb)` (`listen("office://options-changed")`).
10. **`ui/src/options.ts`, `class OptionsTab(invalidate)`:**
    - `markStale()`, `signature()` y `render(body)`, con un pedido a la vez (como `TimelineTab`);
    - escucha `matchMedia(...).change` y `onOptionsChanged`, y llama a `markStale()`;
    - el DOM:
      - `p.ointro` «Por defecto Agent Office no escribe nada en tu configuración de Claude. Estas tarjetas solo informan: los ajustes se cambian en config.json.»;
      - `section.ocard[data-card=avisos]`, con `ul` > `li[data-motive=permission|question|finished|limit]`, el rótulo, `b.ostate` y la aclaración de flows, el `p.ohelp` de flows y `p.onote[data-note=undelivered][role=status]` si `lastDelivery.ok === false`;
      - `[data-card=registro]`, con `span.otag`, el texto de flows (con «2 MB»), `p.oref`, `p.ofrom`, `code.opath`, «Se apaga con usageLog: false en config.json.» y `details.omarks` > `summary` «Ver las últimas marcas» > `pre`. El estado abierto de `details` se conserva al redibujar;
      - `[data-card=graficos]`, con `li[data-life=active|low|stopped]` y la ayuda del prototipo;
    - `formatMark(line)`: «HH:MM:SS · tipo · s-xxxx», con estos tipos:
      - `focus start` → «foco al abrir», `focus` → «foco», `blur` → «perdió el foco», `minimize` → «minimizada» y `close` → «cerrada»;
      - `notify` → «aviso · Permiso» (o «aviso · N sesiones»), `notify-click` → «clic en un aviso»;
      - `card` → «tarjeta», `pill` → «píldora», `marker` → «marcador», `tab` → «pestaña X» y `goto-claude` → «Ir a Claude»;
      - `answer`, `approve` y `reject` → «respuesta», «aprobación» y «rechazo»;
      - `alert` → «alerta de límite (aviso)» o «alerta de límite (panel)».
11. **`main.ts` y `styles.css`:**
    - `panel.registerTab({key:"opciones", label:"Opciones", render, signature})`;
    - `options.markStale()` en `window` `focus`;
    - al final de `styles.css`, 4 o 5 reglas (`.ocard`, `.ostate`, `.onote` con texto visible y `.omarks pre`).
12. **`simulate.mjs`, escenario `metrics` (estático, sin `--hold`):**
    - `--usage-out <dir>` y las horas fijas a −03:00:
      - M1 (p1) tiene las preguntas de 120, 600 y 30 s, la de las 22:00 del 04/11 respondida en 360 s, una abierta y una del 01/11;
      - M3 (p1) tiene los fines de turno de 400, 600 (después de un `<task-notification>`), 240 y 480 s (después de un `isMeta`), y uno de 5 h;
      - M2 (p2) y su subagente tienen los choques H1 (con aviso 30 min antes y duplicado en el subagente), H2 (aviso 10 min antes) y H3 (aviso fuera de la ventana), además de un `seven_day` y uno del 31/10;
      - `usage.1.log` empieza el 01/11 a las 08:00. Las acciones son 3 el 02/11, 3 el 03/11 (una a las 23:30) y 1 el 04/11, más un `focus start` por día;
    - fija los mtimes con `utimesSync` e imprime `EXPECT metrics`, `EXPECT metrics-utc` y el comando.
13. **`README.md`:** lo que pide AC147.
14. **Verificar el bloque A:**
    - `cargo test -p office-core`, `cargo test -p agent-office --lib`, `npm --prefix ui run build` y el build R;
    - AC25, AC61 (salvo la fila del límite), AC62 (parte de Claude), AC138 a AC147 y AC149;
    - commit en `functional` y aviso a Codex con el hash (PEDIDO 1).

**Bloque B: espera a que S6 esté en `functional`.**

15. Mergear `graphics` con S6 cerrado (sin conflictos no aditivos), con `cargo test -p office-core`, `npm --prefix ui run build` y R.
16. **`options.rs`:** `alert_threshold_pct: Some(cfg.quota_alert_threshold_pct())` (PEDIDO 2). En la UI, `limit` muestra «prendido (umbral N %)».
17. **Verificar o completar el PEDIDO 1 y el 3:** buscar `UsageEvent::Alert` en el código de S6. Si no está, agregarlo en el punto donde S6 marca el bloque, y la guarda de `notify` en `toast.rs`.
18. Correr AC23, AC61 completo, AC62 completo y AC148. Volver a correr AC149.

## Open questions and assumptions
1. **Para el usuario:** las esperas de fin de turno de más de 4 h (`finishedMaxMinutes`) no entran en el P75 y se cuentan aparte (`expired`), porque A12 ya las da por vencidas. La alternativa es contarlas todas, pero una noche sin contestar infla el P75.
2. **Para el usuario:** un choque «tuvo aviso» solo si la alerta cayó en la misma ventana de 5 h y 15 min o más antes. Los choques de antes de que existiera el log se informan aparte (`uncovered`), no como «sin aviso».
3. **Para el usuario:** cuenta como aviso también la alerta que solo se vio en el panel (con foco, o al arrancar arriba del umbral, `alert via=panel`). La alternativa es contar solo las notificaciones de Windows.
4. **Para el usuario:** el día local se pasa con `--utc-offset` (por defecto `+00:00`), porque el core no tiene zona horaria y no se pueden sumar crates. El README muestra `-03:00`.
5. **Supuesto:** `AGENT_OFFICE_TOAST_BLOCKED` es aceptable como gancho de prueba en el build de release (solo local, sin red y documentado).
6. **Supuesto:** S6 entrega su toast por el hilo de `toast.rs`, así que la nota de «no entregado» cubre también la alerta. Si usa otro camino, la nota cubre solo las esperas, y se anota.

## Memory
- Decisión para registrar al cerrar la corrida (ADR 0014; la 0012 y la 0013 están reservadas para S4 y S4b):
  - las métricas se calculan offline con `office-dump --metrics` en `office-core/metrics.rs`, desde los transcripts y el log de uso, y no se guardan;
  - el log de uso suma `alert via=toast|panel`, una por bloque;
  - Opciones es de solo lectura, con `get_options_status` y `office://options-changed`, y el estado de entrega de los avisos vive solo en memoria;
  - `AGENT_OFFICE_TOAST_BLOCKED` es solo para pruebas.
- Lección: `UserPrompt` no distingue un mensaje escrito de uno automático (`<task-notification>`, `isMeta`). Para métricas alcanza una proyección por línea, sin tocar `line.rs` ni el reductor en vivo. Fuente: planificación de S8.
- Lección: un plan aprobado de otro carril sin nombres concretos (clave de config, función, punto de enganche) obliga al slice que depende a fijarlos por PEDIDO y a separar los pasos en «antes» y «después». Fuente: planificación de S8 contra el plan de S6.

## Revisions (decisiones del usuario)

- 2026-11-30 · Respuestas textuales del usuario:
  - Plan: «Aprobado (Recommended)». El bloque A se construye ya y el bloque B después de que S6 llegue a `functional`.
  - Esperas de fin de turno de más de 4 h: «Sí, aparte (Recommended)». Quedan fuera del P75 y del % de más de 5 min, y se informan en una cifra aparte.
  - Alerta vista solo en el panel: «Sí, panel cuenta (Recommended)». Cuenta como aviso, con `via=panel` o `via=toast` para poder separarlas.
  - Sin objeción a los supuestos de la ventana de aviso (la misma ventana de 5 h y 15 min o más antes del choque; los choques previos al log se informan aparte) ni a `--utc-offset`.
  - AC146 (línea base con datos reales, en solo lectura) sigue necesitando el OK del usuario antes de correrlo.
- 2026-11-30 · Codex confirmó en la nota: la clave de config es `quotaAlertThreshold`, con 80 por defecto, y expone `Config::quota_alert_threshold_pct()`. Deja un `TODO(S8)` donde va `UsageEvent::Alert`.

## Verification (2026-11-30, bloque A)

Tester: Claude. HEAD `9ca946b` con el bloque A sin commitear. Binario R: `$env:TEMP\ao-claude-target\release\agent-office.exe` (build 21:15). Evidencia y scripts de CDP en `target/qa-s8a/` (`harness/`). Todo con `AGENT_OFFICE_CLAUDE_DIR`, `AGENT_OFFICE_USAGE_DIR`, `APPDATA` y `LOCALAPPDATA` temporales; CDP en loopback; ventana manejada con `ShowWindow` sobre la clase «Tauri Window» y el PID propio. No se corrió AC146 (falta el OK del usuario). AC23, AC148 y el resto de AC61 y AC62 son del bloque B.

| AC | Resultado | Evidencia |
|---|---|---|
| AC25 | pass | `simulate.mjs --scenario metrics` imprime `EXPECT metrics` y `EXPECT metrics-utc`. `office-dump --metrics … --utc-offset -03:00` da el mismo JSON que `EXPECT metrics` (`ConvertFrom-Json \| ConvertTo-Json -Depth 5 -Compress` igual) y con `+00:00` el mismo que `EXPECT metrics-utc` (question.count 3, dailyUse.pct 33.3). Los números del fixture se recalcularon a mano (preguntas 30/120/360/600 s, fines de turno 240/400/480/600 s, 3 choques con 2 sin aviso, 3 días con 2 de 3 acciones) y coinciden. `target/qa-s8a/ac25-sim.txt`. |
| AC61 (1) | pass | R, `static --sessions 1 --subs 0 --idle`, pestaña Opciones: permission «prendido», question «apagado», finished «apagado»; limit «todavía no disponible en esta versión» (fila del límite, [S6]); `.otag` «Prendido», `code.opath` = `$usage\usage.log`, `details.omarks pre` con marcas; `data-life` `active` «activa, hasta 24 fps»; 0 controles. `ac61-1/dom.json`. |
| AC61 (2) | pass | Config `{"usageLog":false,"notify":{"question":true},"ambientFps":0}`: Pregunta «prendido», `.otag` «Apagado», sin `details.omarks`, sin `usage.log`, `data-life` `low` «en bajo consumo (ambientFps en 0)», 0 controles. `ac61-2/dom.json`. |
| AC61 (3) | pass | `AGENT_OFFICE_TOAST_BLOCKED=1`, minimizada, `waiting-permission`, restaurada: `p.onote[data-note=undelivered][role=status]` con el texto de flows E4 (más «Igual lo ves en «Te esperan».», como el microcopy de flows); `$dlog` con una sola línea `notify not delivered: disabled forced`; sin línea `notify` en el log de uso. `ac144-min/dlog.txt`. |
| AC61 (4) | pass (con `--force-prefers-reduced-motion`) | Config por defecto y `--force-prefers-reduced-motion` en `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` (no se tocó `SPI_SETCLIENTAREAANIMATION`): `data-life` `stopped`, «detenida: Windows tiene apagados los efectos de animación». `ac61-4/dom.json`. |
| AC61 (fila «Límite de 5 h») | bloque B, no aplica todavía | Hoy dice «todavía no disponible en esta versión», como pide el plan. |
| AC61 (0 controles) | pass | En cada paso `#panel [data-card] :is(input,select,textarea,button)` = 0. La parte de «repetir AC11» y la del reinicio con config quedaron cubiertas por (2) y (3). |
| AC62 (Claude) | pass | Revisión estática de `panel.ts`, `pills.ts`, `timeline.ts`, `options.ts`, `sidebar.ts`, `notify.rs` y `toast.rs`: Ahora, Sesión, Opciones, píldoras, «· vieja», «Te espera · Permiso» y «N sesiones te esperan» en castellano rioplatense con voseo (elegí, mirala, abrila, recorrelo, revisá); sin «tú» ni «usted». `git diff 052d55c -- ui/index.html` vacío; «Rotate left», «Fit to view», «Fit» y «No open Claude Code sessions found.» intactos. Codex (`usage-panel.ts`, alerta) y el resto de AC62: bloque B. |
| AC138 | pass | `cargo test -p office-core`: exit 0; `tests/metrics.rs` 10 tests y `tests/usage_s8.rs` 8 tests ok, existentes sin modificar. `ac138b.txt`. |
| AC139 | pass | `npm --prefix ui run build` exit 0 y `cargo build -p agent-office` exit 0. El diff de S8 (working tree contra `9ca946b`) sobre `Cargo.lock`, `package.json`, `Cargo.toml`, `tauri.conf.json`, `capabilities`, `scene`, `tooltip.ts`, `sidebar.ts`, `usage-panel.ts`, `line.rs` y `notify.rs` está vacío. (Contra `052d55c` aparecen `line.rs` y `usage-panel.ts`, pero vienen del merge de S5 `6d590b3`, no de S8.) |
| AC140 | pass | `cargo test -p agent-office --lib`: 22 ok, 1 ignored; están `options_note_delivery_flips`, `options_status_ambient_clamped`, `options_threshold_none_before_s6` y `toast_forced_block`. `ac140.txt`. |
| AC141 | pass | `usage_s8`: `usage_alert_roundtrip`, `usage_alert_rejects_bad_via` y `usage_s4_lines_unchanged` ok. |
| AC142 | pass | (a) sin `--from`, (b) `--from` posterior a `--to`, (c) `--from 2026-13-01` (con y sin `--to`), (d) `--utc-offset 3`: exit 2, 1 línea en stderr, stdout vacío. También `2026-02-30`, `+25:00` y `-03:60`: exit 2. (e) `$tmp` vacío y `--usage-dir` inexistente: exit 0, count 0, `p75Ms` null, `over5MinPct` null, `hits.total` 0, `activeDays` 0, `pct` null, `usageLogFrom` null. Observación: un `--claude-dir` inexistente también da exit 0 con ceros (el plan no define ese caso). |
| AC143 | pass | R con `static`, `config.json` `{}`: hashes de `$tmp` (50 archivos), de `config.json` y de `%APPDATA%\agent-office` iguales; sin archivos nuevos; `$ulog` ganó 7 líneas, todas `act tab tab=(opciones\|ahora)`; el `details` abierto se conservó; `localStorage.length` y `sessionStorage.length` 0; 0 controles. |
| AC144 | **fail (diseño)** en (a); pass en (b) | (a) Con notepad propio con el foco y la app visible, `waiting-permission` con `AGENT_OFFICE_TOAST_BLOCKED=1`: la nota aparece a los 3,6 s del `WRITE … registry B waiting` (2 corridas: 3625 y 3644 ms), sin tocar la app. Es el lote de `BATCH_MS = 3500` de S3 (el AC7 de S3 pide «5 s o menos»): el aviso, y por lo tanto la nota, no existe antes. El «2 s o menos» del plan contradice el lote de S3. (b) Sin la variable y minimizada: `notify shown` en `$dlog` y la nota no está. «Se va sola» dentro del mismo proceso solo se probó con `options_note_delivery_flips` (la variable se lee una vez; no hay forma de desbloquear en vivo). |
| AC145 | **fail (implementación)**, más dos puntos de diseño | Con `usage.1.log` prellenado `1793502000000 focus start`, `waiting`, píldora de C, tarjeta de B y Opciones: 5 líneas, todas con la forma del AC, de la más nueva a la más vieja; `p.ofrom` «Hay marcas desde el 01/11/2026 00:00» (hora local -03:00 de ese ms); `p.oref` con HH:MM:SS tras un minimizar y restaurar (21:25:28); `SECRET` y `C:\sim` en las tarjetas: 0. Fallas: (1) la primera línea no es siempre «pestaña Opciones» (ver Failures 1). (2) `innerText` de todo `#panel` contiene «Sim C te espera · Terminó» (tira de espera de S2, fuera de Opciones); en `#panel [data-card]` da 0. (3) con `$usage` vacío el `pre` no puede decir «(todavía sin marcas)» en la app real (el `focus start` y el `act tab` ya dejan marcas); con un `usage.log` ilegible sí lo dice y no hay `p.ofrom`. |
| AC146 | no corrido | Necesita el OK del usuario. |
| AC147 | pass | README: «Usage log» lista `alert via=toast\|panel` y «Since when there is data»; sección «Metrics» con `--metrics`, `--from`, `--to`, `--utc-offset`, `--usage-dir`, las 3 métricas, sus reglas y que el JSON solo lleva números; «Windows notifications» menciona la tarjeta de Opciones y la nota; Environment variables tiene `AGENT_OFFICE_TOAST_BLOCKED` (solo pruebas). Nota menor: la frase de `hits` no dice que una alerta dentro de la ventana cuenta como aviso aunque el log empiece después (desvío 8). |
| AC149 | pass | `cargo test -p office-core --test usage --test timeline` (5 y 11 ok), `cargo test -p agent-office --lib usage` (5 ok). AC113 (R minimizada, `waiting-permission`): una línea `notify reason=permission n=1 s=…1001`, 3,6 s después del `WRITE`, sin «Sim B» ni `SECRET`. AC24 (b) (`usageLog:false`): `notify shown` en `$dlog` y la carpeta de uso sin archivos. Todas las líneas de todos los logs de la corrida cumplen `$re`. |
| AC23, AC148, resto de AC61 y AC62 | bloque B, no aplica todavía | Dependen de S6. |

### Desvíos declarados por el coder
| # | Desvío | Veredicto |
|---|---|---|
| 1 | `formatMark` dice «aviso de Permiso» | Aceptado. El plan se contradice (paso 10 «aviso · Permiso» contra la regex de AC145 `[^·]+`); la regex manda. Conviene corregir el plan. |
| 2 | `s-xxxx` = últimos 4 alfanuméricos | Aceptado (cumple `s-[A-Za-z0-9]{4}`). |
| 3 | M4 aparte en `metrics` | Aceptado. Los resultados esperados son los del plan y se recalcularon a mano. |
| 4 | Porcentajes como `50.0` | Aceptado; la comparación por `ConvertFrom-Json` es numérica. |
| 5 | Texto exacto en `b.ostate` | Aceptado. |
| 6 | Reconsulta a los 2 s | Aceptado, pero no alcanza para AC145 (ver Failures 1). |
| 7 | `usageLogFrom` en epoch ms | Aceptado (el plan solo fija `null` y AC145 habla de ms). |
| 8 | Alerta dentro de la ventana cuenta como aviso | Aceptado: es la evidencia más fuerte; el plan es ambiguo y conviene precisarlo. |
| 9 | Espera de «Terminó» sin mensaje siguiente no se cuenta | Aceptado, con una laguna de diseño: una espera de más de 4 h sin respuesta ni siquiera cuenta en `expired`. |
| 10 | `get_options_status` en línea propia | Aceptado. |

### Failures
1. **AC145 (implementación):** `ui/src/options.ts:158-176` (`fetchIfNeeded`) consulta durante `openTab`, y `ui/src/panel.ts:204-205` escribe la marca `act tab` después (`openTab` y luego `onTab`). El `pre` queda una marca atrasado (`target/qa-s8a/ac145-race`: cinco aperturas seguidas dan «pestaña Ahora» arriba, nunca «pestaña Opciones»). Arreglo posible dentro de `options.ts`: volver a consultar un momento después de abrir la pestaña.
2. **AC144 (diseño):** «2 s o menos» es inalcanzable con el lote de 3,5 s de S3 (`toast.rs`). Medido: 3,6 s. Pedir «5 s o menos».
3. **AC145 (diseño):** el `innerText` de todo `#panel` incluye la tira de espera de S2 («Sim C te espera · Terminó»), así que la búsqueda de `Sim ` no puede dar 0; acotarla a `#panel [data-card]`. Y el caso `$usage` vacío con «(todavía sin marcas)» no se alcanza con la app real.

### No se pudo probar
- AC146 (a la espera del OK del usuario).
- «Se va sola» de la nota de AC144 dentro de un mismo proceso (solo por test unitario).
- El camino real de Windows con las notificaciones apagadas y `SPI_SETCLIENTAREAANIMATION` (se usó el flag de WebView2, que el plan permite).
- La alerta, el límite real y todo lo de S6 (bloque B).

### Re-verificación ciclo 1

Tester: Claude. Mismo working tree sin commitear con el cambio de `options.ts` (`FOLLOW_UP_MS`) y el README; R reconstruido (`ui` build y `tauri build --no-bundle` exit 0). Evidencia en `target/qa-s8a/` (`r1-*.txt`, `ac145-race2`, `ac61-*`, `ac143`, `ac144-*`, `ac145-*`).

| AC | Resultado | Evidencia |
|---|---|---|
| AC145 (carrera) | pass | `ac145-race2`: 12 aperturas seguidas de Opciones (con Ahora entre medio y 3 s de espera). La primera marca del `pre` fue «pestaña Opciones» en las 12 (1,2 s después de abrir) y se mantuvo igual 3 s más tarde (12 de 12). `r1-race.txt`. Antes, 0 de 5. |
| AC145 (completo) | pass | Con `usage.1.log` prellenado, `waiting`, píldora de C, tarjeta de B y Opciones: 5 líneas con la forma `^\d{2}:\d{2}:\d{2} · [^·]+( · s-[A-Za-z0-9]{4})?$`, la primera «pestaña Opciones», están «píldora · s-1002» y «tarjeta · s-1001»; `p.ofrom` «Hay marcas desde el 01/11/2026 00:00»; `p.oref` con HH:MM:SS (21:39:16) tras minimizar y restaurar; `Sim `, `SECRET` y `C:\sim` en `#panel [data-card]`: 0. Estado vacío con un `usage.log` ilegible: `pre` «(todavía sin marcas)» y sin `p.ofrom`. |
| AC144 | pass | (a) notepad propio con el foco, app visible, `AGENT_OFFICE_TOAST_BLOCKED=1`, `waiting-permission`: la nota `[data-note=undelivered]` aparece a los 3583 ms del `WRITE … registry B waiting` (criterio nuevo: 5 s o menos), sin tocar la app; `$dlog` con una línea `notify not delivered: disabled forced`; 0 controles. (b) Sin la variable y minimizada: `notify shown` en `$dlog` (3588 ms) y la nota no está. «Se va sola» en el mismo proceso: solo `options_note_delivery_flips`, igual que antes. |
| AC61 (1) a (4) | pass | (1) `active` «activa, hasta 24 fps», Permiso «prendido», Pregunta y Terminó «apagado», límite «todavía no disponible en esta versión», `.otag` «Prendido», `opath` = `$ulog`, `omarks` con marcas (la primera ahora es «pestaña Opciones»). (2) Pregunta «prendido», «Apagado», sin `omarks`, `low` «en bajo consumo (ambientFps en 0)». (4) `stopped` «detenida: Windows tiene apagados los efectos de animación» (con `--force-prefers-reduced-motion`). (3) ya cubierto por la nota de AC144 (a) en el mismo build. 0 controles en todos. |
| AC143 | pass | Hashes de `$tmp` (50 archivos) y `config.json` iguales, sin archivos nuevos; `$ulog` +7 líneas, todas `act tab tab=(opciones\|ahora)`; `localStorage` y `sessionStorage` 0; 0 controles. La consulta diferida de 250 ms no escribe nada. |
| AC149 | pass | `cargo test -p office-core --test usage --test timeline` (5 y 11 ok) y `cargo test -p agent-office --lib usage` (5 ok). |
| Builds y tests | pass | `npm --prefix ui run build` 0; `cargo test -p office-core` 0; `cargo test -p agent-office --lib` 22 ok y 1 ignored; sin cambios en `Cargo.lock`, `package.json`, `Cargo.toml`, `tauri.conf.json`, `scene` ni `panel.ts`. |

Veredicto del ciclo 1: **pass**. Las fallas 1 (implementación), 2 y 3 (diseño) quedan cerradas. Sin cambios en lo no probado: AC146 (falta el OK del usuario), el camino real de Windows y todo lo de S6 (bloque B).

## Revisión tras la verificación del bloque A (2026-11-30, ciclo 1)

Decisiones de Claude (orquestador) sobre las fallas de diseño. Ninguna toca un AC del spec.
- **AC144 (a):** «2 s o menos» no se puede cumplir, porque los avisos salen en lotes de 3,5 s (`BATCH_MS` de S3) y la nota apareció a los 3,6 s. Pasa a **«5 s o menos» desde el `WRITE … registry B waiting`**, el mismo margen que AC7. Es un criterio propio del plan.
- **AC145, alcance del chequeo de contenido:** la búsqueda de textos prohibidos se hace sobre el `innerText` de `#panel [data-card]` (las tarjetas de Opciones), no de todo `#panel`. La tira de espera de S2 («Sim C te espera · Terminó») está fuera de Opciones y es legítima.
- **AC145, estado vacío:** «(todavía sin marcas)» se verifica con el log de uso **apagado o ilegible**, no con `$usage` vacío. Con el log prendido, la app siempre deja `focus start` y `act tab` antes de abrir Opciones.
- **Paso 10, formato de los avisos:** gana la regex de AC145, así que la marca dice «aviso de Permiso» y no «aviso · Permiso» (desvío 1 del coder, aceptado).
- **AC145, falla de implementación (para el coder):** la primera marca tiene que ser «pestaña Opciones». Hoy `fetchIfNeeded` (`ui/src/options.ts:158-176`) consulta durante `openTab`, y el `act tab` se escribe después (`ui/src/panel.ts:204-205`), así que el `pre` queda una marca atrasado. Arreglo dentro de `options.ts`, sin tocar `panel.ts`: volver a consultar cuando el `act tab` ya está escrito (por ejemplo, después de abrir la pestaña).
- **Laguna anotada (sin cambio):** una espera de «Terminó» de más de 4 h que nunca recibió respuesta no cuenta ni en el P75 ni en `expired`. Se documenta en el README y queda como posible mejora.

### AC146: línea base real (2026-11-30, con el OK del usuario: «Dale, arranquemos»)

**Pass.** Lo corrió Claude sin `AGENT_OFFICE_CLAUDE_DIR` ni `--usage-dir`, con `office-dump --metrics --from 2026-11-16 --to 2026-11-29 --utc-offset -03:00`.
- **Ejecución:** exit 0 en 27,7 s (el tope es 180 s).
- **Solo lectura:** el hash de `~\.claude\settings.json` es el mismo antes y después, y el conteo de archivos de `~\.claude` también (4030 → 4030).
- **Contenido:** el JSON solo tiene fechas, números y `null`. Está en `target/qa-s8a/ac146-baseline.json`.

**Línea base de Success metrics (14 días previos):**
| Métrica | Valor |
|---|---|
| Esperas por pregunta | 31 esperas, P75 8,3 min (500.224 ms), 32,3 % de más de 5 min, 0 abiertas |
| Esperas por fin de turno | 170 esperas, P75 7,9 min (474.616 ms), 35,3 % de más de 5 min, 7 de más de 4 h contadas aparte |
| Choques con el límite de 5 h | 8. Los 8 quedan `uncovered` porque todavía no había log de uso. `withoutAlert` = 0 |
| Uso diario | 13 días activos. `daysWith3Actions` = 0 y `usageLogFrom` = `null`: esta corrida no tiene log de uso de la app nueva |

Objetivos del spec contra esta base: P75 de preguntas un 50 % menor (unos 4,2 min) si «responder» pasa el Paso 0B, o un 25 % menor (unos 6,3 min) si no; P75 de fin de turno un 25 % menor (unos 5,9 min).

### Verificación bloque B (2026-12-01)

Tester: Claude. HEAD `6113f14` (S6 integrado) con el cambio de `src-tauri/src/options.rs` sin commitear. R reconstruido (17:01). Evidencia y scripts en `target/qa-s8b/` (`ac148-*`, `ac23-*`, `harness/`). Aislamiento igual que en el bloque A (carpetas temporales, CDP en loopback, `ShowWindow` sobre mi ventana; para el caso con foco usé `SetForegroundWindow` sobre mi HWND, sin mouse ni teclado reales).

`--scenario usage-climb` no existe en `scripts/simulate.mjs` y la fixture de Codex no está en este repo (quedó en su worktree, `office-s6-qa-*`). Armé un fixture propio (`harness/t148.mjs`): 3 choques `five_hour` viejos con 1,0 M tokens contados cada uno (techo 1,0 M) y un bloque actual de 700 k tokens (~70 %), al que se le agregan en vivo +150 k (~85 %) y +50 k (~90 %). Lo que se mide es el log de uso y el log de depuración.

| AC | Resultado | Evidencia |
|---|---|---|
| AC148 (a) | pass | App minimizada: arranca en «~70 % (estimado)», al agregar +150 k sale exactamente 1 `alert via=toast` (0,5 a 0,8 s después), 0 líneas `notify` (ninguna con `n=0`), `$dlog` «quota notify shown»; al subir a ~90 % no hay segunda alerta. `ac148-min/`. |
| AC148 (b) | pass | App enfocada (`foreground=True` verificado): 1 `alert via=panel`, `$dlog` «quota notify suppressed focused», ningún toast ni `notify`. `ac148-focus/`. |
| AC148 (c) | pass | `quotaAlertThreshold: 65` y reinicio: «Límite de 5 h: prendido (umbral 65 %)». Con el bloque arrancando en ~70 % no hay alerta, porque la política exige haber visto el % por debajo del umbral antes de cruzarlo (comportamiento de S6, no una falla). `ac148-min-65/`. |
| AC148 (d) | pass | `quotaAlertThreshold: 150`: «prendido (umbral 80 %)», `$dlog` «config: invalid quotaAlertThreshold; using 80», y la alerta sale al cruzar 80 %. `ac148-min-150/`. |
| AC148 (extra) | pass | Bloque siguiente: con un bloque que vence en ~100 s, 1 alerta en el primero, nada al subir a 90 %, y al abrir el bloque siguiente (700 k y después +150 k) una segunda `alert via=toast`: 2 en total. `ac148-next/`. Con `AGENT_OFFICE_TOAST_BLOCKED=1` la alerta escribe `alert via=toast`, `$dlog` «quota notify not delivered: disabled forced» y aparece `[data-note=undelivered]` en Opciones (la nota cubre la alerta, supuesto 6). `ac148-blocked/`. |
| AC61 (límite) | pass | Por defecto «Límite de 5 h: prendido (umbral 80 %)»; con 65 dice 65 %; con 150 dice 80 %. Las filas de Permiso, Pregunta, Terminó, el registro y Gráficos quedaron como en el bloque A (regresión AC143 y AC145 abajo, `options_status_*` en los tests). |
| AC62 (completo) | pass | Recorrí además `usage-panel.ts` y el texto de la alerta: «Límite de 5 h», «Calculando el % (leyendo el historial)…», «Sin choques registrados para estimar el %», «Límite alcanzado · se libera HH:MM», «¿Cómo se calcula?», «Ver quién consume», «Alerta: pasaste el N %. Pausá, compactá o cerrá sesiones antes de chocar.», toast «Llevás ~N % del límite de 5 h (estimado) · se libera ~HH:MM». Todo en castellano rioplatense con voseo; sin «tú» ni «usted». `git diff 052d55c -- ui/index.html` vacío; los rótulos viejos en inglés no cambiaron. |
| AC23 | pass, salvo `notify-click` | R con `$usage` nuevo, dos corridas. (1) Minimizada: `waiting-permission` da `notify reason=permission n=1 s=…1001` y `usage-climb` (fixture propio) da exactamente un `alert via=toast`, con `focus start`, `minimize`/`blur`, `focus` y `act tab tab=sesion`. (2) `waiting`: `act pill s=…1002`, `act card s=…1001`, `act goto-claude s=…1001` y `focus start`. El 100 % de las líneas (13) cumple `$re`; no hay `notify reason=mixed n=0`; `SECRET`, `Sim `, `C:\sim`, `npm`, `echo`, `Which option` y `Option A` dan 0. **No probado:** `notify-click` (AC8 exige un clic real en el banner). |
| AC149 | pass | `cargo test -p office-core --test usage --test timeline` (5 y 11 ok) y `cargo test -p agent-office --lib usage` (5 ok). |
| AC143 | pass | Hashes de `$tmp` y `config.json` iguales, sin archivos nuevos, `$ulog` +7 líneas `act tab`, `localStorage` 0, 0 controles. |
| AC145 | pass | 5 líneas con la forma del AC, la primera «pestaña Opciones», «píldora · s-1002» y «tarjeta · s-1001», «Hay marcas desde el 01/11/2026 00:00», `Sim `, `SECRET` y `C:\sim` en las tarjetas 0. |
| Builds y tests | pass | `npm --prefix ui run build` 0; `cargo build -p agent-office` 0; `cargo test -p office-core` 0 (todas las suites ok); `cargo test -p agent-office --lib` 0 con 23 ok y 1 ignored, incluido `options_threshold_from_config`; `tauri build --no-bundle` 0. |

Veredicto: **pass**. Fallas: ninguna. No probado: `notify-click` de AC23 (clic real en el banner, queda con el usuario) y el camino real de Windows con las notificaciones apagadas. Observación de diseño, no falla: la alerta de la marca `alert` la escribe S6 en `worker.rs:93-97` antes de decidir el toast, así que con el toast bloqueado igual queda `alert via=toast` (es la marca de «notificación emitida» del plan).
