<!-- software-team plan -->
# S4: Línea de tiempo y log de uso

## Handoff
### Goal
La pestaña «Sesión» del panel muestra «Qué pasó» de la sesión seleccionada: lanzamientos, informes, archivos editados, comandos, errores de API, choques con el límite y compactaciones, de lo más nuevo a lo más viejo. Marca «nuevo» lo que pasó desde la última vez que la ventana perdió el foco, se minimizó o se cerró. La app anota en su propio log de uso, sin contenido, el foco, los avisos y las acciones con intención. Ese log está prendido por defecto, se puede apagar, tiene un tope de 2 MB (decisión del usuario del 2026-11-29, ver Revisions) y sobrevive al reinicio. «Ver qué pasó» de la tarjeta «Terminó» abre la línea de tiempo (AC58 completo). Prioridad del usuario: que funcione, sin pulido visual.
### Context
- Rama `functional`, HEAD `5ee3550`: S1 a S3 hechos y el carril gráfico S9 a S11 mergeado en `dbd431d`. Fuentes: `build/slices.md` (S4, Common constraints, Common context y Decisiones del usuario) y `spec.md` (US6, US7, A6, A7, Out of scope 3 y 10, Success metrics).
- UX: `ux/flows.md` F5 y F8 y su Microcopy («Línea de tiempo», «Nuevo», «Registro de uso»). `ux/prototype.html`: `EV0`, `KIND`, `tabSesion()` y `timeline()` (líneas 393 a 412 y 874 a 893).
- Lo que ya existe:
  - `LineEvent` con `ToolUse{target, spawn}`, `ToolResult`, `ApiError` y `ToolDetail` en `line.rs`. El `target` de Edit es `file_path` y el de Bash es `command`, los dos de 200 caracteres como máximo.
  - `Session.spawns` y `results`, `on_event(agent, ev)` y `views()` en `office.rs`. `TailReader.truncated_start`.
  - `panel.ts` con un registro de pestañas que hoy tiene solo «Ahora». El botón «Ver qué pasó» aparece cuando `hasTab("sesion")`, y `onTimeline` ya está conectado en `main.ts`.
  - `toast.rs`: `log_delivery` y `on_click`. `lib.rs`: `apply_minimized`, `on_window_event` y el vigía de restauración. `worker.rs`: `WorkerMsg`.
  - ADR 0003, 0004 (host de 40 MB o menos), 0007, 0010 y 0011.
- Formato de los transcripts, verificado con `grep` de claves en `~/.claude/projects` el 2026-11-28. No se copió contenido:
  - compactación: `{"type":"system","subtype":"compact_boundary",…}`;
  - rechazo por límite: una línea `assistant` con `"error":"rate_limit"`, `"isApiErrorMessage":true` y, en el nivel de arriba, `"quotaLimits":{"status":"rejected","rateLimitType":"five_hour","resetsAt":<epoch s>,…}`;
  - error de API: `system/api_error`;
  - el resultado de `Agent` en Main es un `tool_result` cuyo `content` es un string o `[{type:"text",text}]`.
- Lecciones aplicadas:
  - la ventana se busca por la clase «Tauri Window» y el PID;
  - Win32 va detrás de una lógica pura con tests;
  - los escenarios que terminan necesitan `--hold`;
  - los banners no se ven por UIA;
  - un valor de config llega a la UI por la misma función que usa el core.
### Constraints
- Las Common constraints de `slices.md` (verbatim del spec), sobre todo estas: cero tokens, cero red, solo lectura sobre `~/.claude`, «Historia» (sin historia propia salvo el log de uso sin contenido), «Legal y privacidad» y texto nuevo en castellano rioplatense con voseo. Siguen valiendo los ADR 0001 a 0011.
- El log de uso:
  - lleva solo hora, tipo, ids de sesión, motivo y cantidad, sin títulos, rutas, comandos, prompts ni textos;
  - vive en la carpeta propia de la app, nunca dentro de `~/.claude` ni del `claudeDir` configurado;
  - viene prendido (A6) y se apaga con `usageLog: false`;
  - nunca pasa de 2 MiB entre todos sus archivos (AC24 con el tope que subió el usuario el 2026-11-29; ver Revisions).
- La línea de tiempo se arma en memoria desde los transcripts y nunca se escribe en disco. El log de depuración nunca lleva resúmenes de la línea de tiempo.
- No se tocan `ui/src/scene/**`, `ui/src/tooltip.ts` ni `ui/src/sidebar.ts` (carril de Codex).
- En los archivos compartidos (`config.rs`, `src-tauri/src/{commands,lib}.rs`, `ui/src/{ipc,main}.ts` y `styles.css`) solo entran cambios aditivos y mínimos.
- No se agregan crates, plugins ni dependencias npm. No cambian los `Cargo.toml`, `Cargo.lock`, `ui/package.json`, `tauri.conf.json` ni `capabilities/`.
- Cada campo nuevo de serde en `line.rs` es tolerante (`Option<Value>`, `Lenient<…>` o un visitor que nunca falla), porque un tipo inesperado no puede invalidar la línea entera.
- Las pruebas nunca escriben en el log de uso real (`AGENT_OFFICE_USAGE_DIR`), salvo en AC22, que hace backup y restaura.
- Hay que conservar AC19 a AC22, AC24 y AC58 con sus etiquetas. Los criterios propios van desde AC111. Los tests existentes no se modifican.
### Files to touch
- `crates/office-core/src/config.rs` (modify): campo `usage_log` (aditivo, al final).
- `crates/office-core/src/line.rs` (modify): 4 variantes nuevas de `LineEvent` y extractores de la primera línea.
- `crates/office-core/src/model.rs` (modify): `TimelineKind`, `TimelineEntry`, `TimelineView` y `SessionView.timeline_rev`.
- `crates/office-core/src/timeline.rs` (create): anillo acotado por sesión, armado de la vista y rutas relativas.
- `crates/office-core/src/usage.rs` (create): formato del log de uso, `UsageLog` con rotación y `last_look_away`.
- `crates/office-core/src/office.rs` (modify): alimenta el anillo y suma `Office::timeline()`.
- `crates/office-core/src/lib.rs` (modify): `pub mod timeline; pub mod usage;`.
- `crates/office-core/src/bin/office-dump.rs` (modify): `--timeline <sid>` y `--usage-dir <dir>`.
- `crates/office-core/tests/timeline.rs` y `crates/office-core/tests/usage.rs` (create).
- `src-tauri/src/usage.rs` (create): `UsageHost`, eventos de ventana y los comandos `usage_mark` y `get_usage_status`.
- `src-tauri/src/lib.rs` (modify): `mod usage;`, un `manage`, una línea en `on_window_event` y otra en `apply_minimized`, y 3 nombres en `generate_handler!`.
- `src-tauri/src/commands.rs` (modify): `get_timeline` (una función nueva).
- `src-tauri/src/worker.rs` (modify): `WorkerMsg::Timeline`.
- `src-tauri/src/toast.rs` (modify): marcas de uso `notify` y `notify-click`.
- `ui/src/types.ts`, `ui/src/ipc.ts` (modify): tipos y 3 llamadas.
- `ui/src/panel.ts` (modify): `registerTab`, `invalidate`, `onTab` y la firma por pestaña.
- `ui/src/timeline.ts` (create): pestaña «Sesión» > «Qué pasó».
- `ui/src/main.ts` (modify): registra la pestaña, conecta las marcas de uso y los refrescos.
- `ui/src/styles.css` (modify): unas pocas reglas al final.
- `scripts/simulate.mjs` (modify): escenarios `timeline`, `timeline-new` y `timeline-big`.
- `README.md` (modify): privacidad, log de uso, config, variable de entorno, escenarios y `office-dump`.
### Out of scope
- S8:
  - la tarjeta «Registro de uso» de Opciones (AC61), con «Ver las últimas marcas». S4 deja `get_usage_status` listo para usarla;
  - AC23 (la búsqueda completa) y AC25 (métricas en `office-dump`).
- S6: la línea `alert` de la alerta de umbral (el nombre queda reservado). S13 y S14: las líneas `act answer|approve|reject` (el validador ya las acepta).
- S7: las subpestañas Flujo y Tokens. S4 muestra solo «Qué pasó», sin barra de subpestañas.
- Errores de API escritos como texto del asistente sin `quotaLimits`, el `<task-notification>` como informe, buscar dentro de la línea de tiempo y poder abrir entradas.
- S4b (lo hace Codex en su rama), las historias de Later y el Out of scope del spec.
### Acceptance criteria
Preparación:
- **P (dev):**
  - Desde `C:\dev\agent-office`: `$tmp = New-Item -ItemType Directory (Join-Path $env:TEMP "ao-s4-$([guid]::NewGuid())")`, `$usage = New-Item -ItemType Directory "$($tmp.FullName)-usage"`, `$env:AGENT_OFFICE_CLAUDE_DIR = $tmp`, `$env:AGENT_OFFICE_USAGE_DIR = $usage`, `$env:AGENT_OFFICE_LOG = "debug"` y `npm --prefix ui run tauri dev`, a 1200x760.
  - En cada corrida se usan un `$tmp` y un `$usage` nuevos.
- **R (exe de release sin instalar, para reiniciar sin dev server):**
  - `$env:CARGO_TARGET_DIR = "$env:TEMP\ao-s4-target"` y `npx --prefix ui tauri build --no-bundle`.
  - Se arranca con `Start-Process "$env:TEMP\ao-s4-target\release\agent-office.exe"`, con las variables de P.
- **Config:** antes de escribir `%APPDATA%\agent-office\config.json`, copiarlo a `$tmp\config.bak`, y restaurarlo al final.
- **Ventana de prueba:** se busca por la clase «Tauri Window» **y** por el PID de la instancia de prueba (lección de S2), con `user32` desde `Add-Type`:
  - minimizar: `ShowWindow(h,6)`;
  - restaurar: `ShowWindow(h,9)` + `SetForegroundWindow(h)`;
  - cerrar: `PostMessage(h,0x0010,0,0)` (WM_CLOSE).
- **Logs:** `$ulog = Join-Path $usage usage.log` es el log de uso y `$dlog = "$env:LOCALAPPDATA\agent-office\agent-office.log"` el de depuración (leerlo desde el tamaño que tenía al empezar). «Sesión» es la pestaña del panel y «WRITE», «CHECK» y «EXPECT» son líneas que imprime el simulador. Los ids de sesión del simulador son `00000000-0000-4000-8000-00000000100<n>`.
- AC19 (US6): La línea de tiempo muestra los eventos de la sesión. Check: escenario `timeline` con la secuencia: lanzamiento de software-architect, Edit de un archivo, comando Bash, informe del architect, error de API, rechazo `five_hour` y compactación. Seleccionar la sesión. Pass: hay 7 entradas, de la más nueva a la más vieja, cada una con hora HH:MM, agente y resumen. El informe muestra su primera línea (120 caracteres como máximo), el archivo su ruta relativa al proyecto y el comando sus primeros 60 caracteres. Concreto:
  - P y `node scripts/simulate.mjs --root $tmp --scenario timeline`. En `CHECK AC19`, con «Sim TL» seleccionada, tocar «Sesión».
  - En DevTools, `[...document.querySelectorAll('.tl .tlitem')].map(li=>li.dataset.kind)` da `["compact","limit","error","report","command","file","spawn"]`.
  - Los `.tlagent` son, en orden, `Main, Main, Main, Architect, Architect, Architect, Main`, y cada `.tltime` cumple `/^\d{2}:\d{2}$/`.
  - El `.tlsum` del informe es igual a `EXPECT report120` y tiene 120 caracteres o menos; el del comando es igual a `EXPECT cmd60`, y el del archivo es `src\app.ts`.
  - El de «Límite» empieza con «Choque con el límite de 5 h · se libera » + `EXPECT resets`, y el de «Lanzó» es «software-architect · Plan the change».
- AC20 (US6): Lo nuevo se cuenta desde la última vez que miraste la app (A7). Check: (a) con la app enfocada y la sesión A en pantalla, minimizarla; el simulador escribe 2 eventos en A; restaurar la app y abrir A. (b) Cerrar la app; el simulador escribe 1 evento en A; volver a abrir la app y abrir A. (c) Apagar el log de uso, reiniciar y abrir A. Pass:
  - (a) Exactamente esos 2 eventos llevan la marca «nuevo».
  - (b) Solo el evento escrito con la app cerrada lleva la marca, porque la hora de referencia sale del log de uso y sobrevive al reinicio.
  - (c) Todos los eventos que hay al abrir llevan la marca, sin error.

  Concreto:
  - Con R y `--scenario timeline-new --step-file $tmp\step`, que crea solo la sesión «Sim A» (queda seleccionada sola). Fase 0: `echo fase0-1`, `echo fase0-2` y `echo fase0-3`. Fase 1: `echo fase1-1` más una compactación. Fase 2: `echo fase2-1`. Cada fase espera a que exista `$tmp\step`.
  - Durante AC20 no se abren DevTools ni se enfoca otra ventana a propósito. Los clics se hacen dentro de la app (clic real o UIA Invoke). Las marcas se leen por UIA (el texto «nuevo» de cada ítem) o con una captura, y se cruzan con AC121 usando `--usage-dir $usage`.
  - (a) Tocar «Sesión», minimizar y `New-Item $tmp\step`. Después de `PHASE 1 done`, restaurar. Pass extra: `.tlref` dice ««Nuevo» = desde la última vez que miraste la app (HH:MM).», con la hora de la última línea `minimize` o `blur` de `$ulog`.
  - (b) Cerrar con WM_CLOSE y esperar a que el proceso termine. `$ulog` termina con una línea `close`. Después, `New-Item $tmp\step` y, en `PHASE 2 done`, arrancar R y tocar «Sesión».
  - (c) Cerrar. Config `{"usageLog":false}`, arrancar R y tocar «Sesión». Pass extra: `.tlref` dice el texto de «registro apagado» de flows. `$ulog` tiene el mismo hash que antes de (c), y en `$usage` no aparecen archivos nuevos.
- AC21 (US6, borde): Un transcript más grande que la lectura inicial muestra que la historia es parcial. Check: escenario con un transcript de más de `maxInitialReadBytes`. Pass: la línea de tiempo empieza con «Historia parcial: desde HH:MM», sin error. Una línea con un tipo desconocido o JSON roto se ignora y los eventos siguientes aparecen. Concreto:
  - P y `--scenario timeline-big`, que escribe unos 9 MiB e imprime `EXPECT partial HH:MM` y `READY`. Seleccionar «Sim Big» y tocar «Sesión».
  - Pass:
    - el primer elemento después de los títulos es `p.tlpartial`, que empieza con «Historia parcial: desde» + `EXPECT partial` (±1 min);
    - están `echo despues-1`, `echo despues-2` y el Edit `src\big.ts`, y no está `echo antes-del-corte`;
    - no hay ningún `Uncaught` en la consola;
    - además, pasan `timeline_partial_when_truncated` y `timeline_ignores_unknown_and_broken`.
- AC22 (US6, borde): La línea de tiempo no se guarda. Check: cerrar y volver a abrir la app sobre el mismo escenario y listar los archivos que escribió la app en `%APPDATA%\agent-office\` y `%LOCALAPPDATA%\agent-office\`. Pass: la línea de tiempo se reconstruye igual desde los transcripts. Solo existen la configuración y los logs, y ninguno contiene textos de informes, rutas ni comandos del escenario. Concreto:
  - Sin `AGENT_OFFICE_USAGE_DIR`. Antes, mover los `usage*.log` reales a `$tmp\usage-real\`, y al final borrar los de la prueba y devolverlos.
  - Correr R con `--scenario timeline --seconds 900`. Guardar `office-dump --claude-dir $tmp --timeline <sid TL>` (sin `isNew`) y las 7 filas de la UI. Cerrar con WM_CLOSE, volver a abrir y repetir.
  - Pass:
    - las entradas son iguales en el JSON y en la UI;
    - `Get-ChildItem -Recurse -File` de las dos carpetas da solo `config.json`, `agent-office.log`, `usage.log` y, si rotó, `usage.1.log`;
    - `Select-String -SimpleMatch` de `SECRET-TL`, `C:\sim\TL`, `src\app.ts`, `npm --prefix` y `EXPECT report120` sobre esos archivos da 0 coincidencias.
- AC24 (US7, borde): El log tiene un tamaño acotado y se puede apagar. Check: (a) escenario `soak` durante 10 min; (b) apagar el log de uso en la configuración y repetir AC7. Pass: (a) el log no pasa de 1 MB (rota); (b) no se escribe ninguna línea de uso y la notificación sale igual. **Revisión del 2026-11-29:** por decisión del usuario («Subir a 2 MB»), el tope de (a) pasa a 2 MB entre los dos archivos, para garantizar 30 días (F21). Concreto:
  - (a) Llenar antes `$ulog` con 1.040.000 bytes de líneas `blur` válidas. Con R y `--scenario soak`, alternar minimizar y restaurar cada 2 s durante los 10 min.
    - Pass: existe `usage.1.log`; cada archivo tiene 1.048.576 bytes o menos y la suma es de 2.097.152 o menos; las últimas líneas `focus` están en `usage.log`.
    - Además pasa `usage_log_rotates_bounded`.
  - (b) Config `{"usageLog":false}`, P minimizada y `--scenario waiting-permission`. Pass: en `$dlog` hay 1 `notify shown n=1 reason=permission`, `$usage` sigue vacío y los `usage*.log` de `%LOCALAPPDATA%\agent-office` tienen el mismo hash que antes.
- AC58 (US1, US15): «Ir a Claude» también sirve en las esperas «Terminó». Check: en el escenario de AC1, abrir la tarjeta de C (Terminó). Pass: la tarjeta tiene «Ver qué pasó», que abre la línea de tiempo de C, e «Ir a Claude», que se comporta como en AC50. Concreto:
  - P con la app de escritorio de Claude abierta detrás y `--scenario waiting`. En `CHECK AC1`, tocar el encabezado de C y después «Ver qué pasó».
  - Pass: en 1 s o menos, la pestaña «Sesión» tiene `aria-selected="true"`, `.tlhead` dice «Sim C», `#sign` dice «Sim C» y hay un `.tlitem[data-kind=command]` con agente «Main» y resumen «npm test».
  - Volver a «Ahora» y tocar «Ir a Claude» en C. Pass: igual que en S2 AC50, la ventana de Claude queda al frente en 1 s o menos, o aparece «Abrí Claude: Sim C te espera». Si la automatización no puede hacer el clic real, lo hace el usuario una vez.
  - `$ulog` tiene `act card s=<C>` dos veces y `act goto-claude s=<C>`.
- AC111: Los tests del core pasan. Check: `cargo test -p office-core`. Pass: sale con 0. Pasan los tests nuevos del paso 9 y, sin modificar, todos los existentes.
- AC112: Los builds pasan sin dependencias nuevas y sin tocar el carril de Codex. Check:
  - `npm --prefix ui run build`, `cargo build -p agent-office` y `git diff Cargo.lock | Select-String '^\+name = '`;
  - `git diff --stat -- ui/package.json crates/office-core/Cargo.toml src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/capabilities ui/src/scene ui/src/tooltip.ts ui/src/sidebar.ts`.

  Pass: los builds salen con 0, sin `+name =` y con el diff vacío.
- AC113 (US2, US7): El aviso queda en el log de uso a tiempo (es el AC7 «con el log de US7» que S3 dejó para S4). Check: P minimizada y `--scenario waiting-permission`. Pass: `$ulog` tiene exactamente una línea `<ms> notify reason=permission n=1 s=00000000-0000-4000-8000-000000001001`, con `<ms>` menos la hora del `WRITE … registry B waiting` de 5000 ms o menos, y sin «Sim B» ni `SECRET`.
- AC114 (US7): El log de uso solo tiene marcas. Check: después de AC19, AC58, AC113 y AC115, revisar cada línea de `$ulog` con la expresión de abajo, buscar los marcadores del escenario y correr `cargo test -p office-core --test usage`. Pass:
  - el 100 % de las líneas cumple `^\d{13} (focus( start)?|blur|minimize|close|notify reason=(permission|question|finished|mixed) n=\d+ s=[A-Za-z0-9_,-]+|notify-click( s=[A-Za-z0-9_-]+)?|act (card|pill|marker|tab|goto-claude|answer|approve|reject)( s=[A-Za-z0-9_-]+)?( tab=(ahora|consumo|sesion|opciones))?)$`;
  - `Select-String` de `SECRET`, `Sim `, `C:\sim`, `npm`, `echo` y `Which option` da 0;
  - pasan `usage_encode_decode_roundtrip` y `usage_rejects_unsafe_ids_and_actions`.
- AC115 (US7): Las acciones con intención quedan anotadas, y las automáticas no. Check: P y `--scenario waiting`; en `CHECK AC1`:
  1. tocar el encabezado de C;
  2. seleccionar A en la barra lateral y tocar la píldora de B;
  3. con B seleccionada, tocar el marcador;
  4. tocar «Sesión» y después «Ahora»;
  5. en C, «Ver qué pasó»;
  6. después, en DevTools, `__TAURI_INTERNALS__.invoke('usage_mark',{what:'card',sessionId:'..\\x'})` y `invoke('usage_mark',{what:'rm -rf'})`.

  Pass:
  - en este orden aparecen `act card s=<C>`, `act pill s=<B>`, `act marker s=<B>`, `act tab tab=sesion`, `act tab tab=ahora` y `act card s=<C>`, sin ningún `act tab` por «Ver qué pasó»;
  - la primera llamada de DevTools da `act card` sin `s=`;
  - la segunda no escribe ninguna línea y deja `usage mark rejected` en `$dlog`;
  - elegir en la barra lateral no deja línea.
- AC116 (US7): La lógica de foco y referencia del host se verifica sin Windows. Check: `cargo test -p agent-office --lib usage`. Pass: pasan los tests del paso 10:
  - `focus_dedupe_and_start`: Focus, Focus, Blur y Blur dan 2 líneas, y solo el primer foco, dentro de los 10 s del arranque, lleva `start`;
  - `look_away_sets_new_since`: Blur, Minimize y Close mueven `new_since` al mayor tiempo, también con Blur atrasado;
  - `disabled_writes_nothing`: no se crea la carpeta y `new_since` es `None`;
  - `reference_survives_restart`: un host nuevo sobre la misma carpeta lee la última `close`.
- AC117 (US7, borde): El log de uso nunca cae dentro de la carpeta de Claude. Check: con P y `AGENT_OFFICE_USAGE_DIR = "$tmp\projects\u"`, arrancar, minimizar y restaurar. Pass: `$tmp\projects\u` no existe, `$dlog` tiene `usage dir inside claude dir; usage log off` y los `usage*.log` de `%LOCALAPPDATA%\agent-office` mantienen su hash. Además pasa el test `usage_dir_inside_claude_rejected`.
- AC118 (US6): La línea de tiempo se actualiza en vivo, aunque el evento no cambie a ningún agente. Check: R enfocada en «Sesión» con `--scenario timeline-new --step-file $tmp\step`, después `New-Item $tmp\step`, y `cargo test -p office-core --test timeline timeline_rev_bumps_on_compact`. Pass: en 2 s o menos después de `PHASE 1 done` aparecen `echo fase1-1` y «Compactó el contexto», los dos con «nuevo». El test pasa: una línea `compact_boundary` sola produce un delta con la cabecera de la sesión y `timelineRev` + 1.
- AC119 (US6, borde): Los estados vacíos se explican. Check:
  - (a) P sin escenario, tocar «Sesión»;
  - (b) `--scenario static` (solo `Read`), seleccionar una sesión y tocar «Sesión»;
  - (c) R con un `$usage` nuevo y `--scenario timeline`; tocar «Sesión» antes de que la ventana pierda el foco.

  Pass:
  - (a) «Elegí una sesión en la barra lateral.»;
  - (b) «Todavía no pasó nada en esta sesión» y «Los eventos aparecen apenas Claude haga algo.»;
  - (c) las 7 entradas llevan «nuevo» y `.tlref` dice ««Nuevo» marca todo lo que hay: todavía no sé cuándo miraste por última vez.».

  En ningún caso hay error.
- AC120 (US6): La línea de tiempo no hace crecer la memoria. Check:
  - R con `--scenario soak` durante 10 min, con «Sesión» abierta en «Sim soak»;
  - al final, `pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 60`;
  - `cargo test -p office-core --test timeline timeline_bounded`.

  Pass:
  - `hostPrivateMB` da 40 o menos (ADR 0004);
  - la UI muestra 300 entradas o menos y «Historia parcial: desde HH:MM»;
  - el test pasa: con 1000 comandos quedan 300 entradas, todos los textos tienen 200 caracteres o menos y `partial_since` es la más vieja que queda.
- AC121 (US6): `office-dump` arma la misma línea de tiempo. Check: sobre el `$tmp` de AC19, con `$u` que contiene una sola línea `<T> blur` (T = la hora del Edit + 1 ms):
  - `cargo run -p office-core --bin office-dump -- --claude-dir $tmp --timeline <sid TL> --usage-dir $u`;
  - lo mismo sin `--usage-dir`;
  - y con `--timeline nope`.

  Pass:
  - un JSON `TimelineView` con 7 `entries`, `newSince` = T e `isNew` verdadero solo en las 5 más nuevas (de «Compactó» a «Comando»);
  - sin `--usage-dir`: `newSince` null y las 7 en `true`;
  - con `nope`: `null` y código 0.
- AC122: El README dice la verdad. Check: leer `README.md`. Pass:
  - `## Data access and privacy` dice que la app escribe el log de uso en `%LOCALAPPDATA%\agent-office\usage.log` (y `usage.1.log`), qué guarda y qué nunca guarda, que pesa 2 MB como máximo entre los dos archivos (30 días de marcas o más), que viene prendido y que se apaga con `usageLog: false`;
  - dice que la línea de tiempo se arma desde los transcripts y no se guarda;
  - la tabla de config tiene `usageLog`, Environment variables tiene `AGENT_OFFICE_USAGE_DIR`, y están los escenarios nuevos y los flags de `office-dump`.
- AC123 (US6): Leer la línea de tiempo no escribe en la carpeta de Claude. Check: R con `--scenario static`. Guardar `Get-FileHash` de todos los archivos de `$tmp`, abrir «Sesión» en cada sesión durante 2 min y volver a calcular. Pass: los hashes son idénticos y no hay archivos nuevos en `$tmp`.

## Design decisions and trade-offs
- **Línea de tiempo en el core, a pedido.**
  - Cada `Session` tiene un anillo `Timeline` de 300 entradas como máximo, que se llena en `on_event` mientras se leen los transcripts, incluida la lectura inicial.
  - La UI la pide con `get_timeline(sessionId)` cuando la pestaña está abierta. La cabecera `SessionView` solo lleva `timelineRev`, un contador que sube con cada entrada, para que la UI sepa cuándo volver a pedirla, aunque el evento no cambie a ningún agente (la compactación).
  - Alternativas descartadas:
    - mandar las entradas dentro de `SessionView`: reenviaría 300 entradas en cada delta;
    - parsear en la UI: va contra ADR 0003.
- **Qué entra, por agente (Main o subagente):**
  - `Agent`/`Task` → Lanzó: tipo sin prefijo de plugin · descripción;
  - `Write`/`Edit`/`MultiEdit`/`NotebookEdit` → Archivo: la ruta relativa al `cwd` de la sesión, sin importar mayúsculas ni el tipo de barra; si queda afuera, la ruta tal cual;
  - `Bash`/`PowerShell` → Comando: los primeros 60 caracteres, con los saltos de línea pasados a espacios;
  - `system/api_error` → Error: «Error de API»;
  - `quotaLimits.status == "rejected"` → Límite: «Choque con el límite de 5 h», u otro rótulo para otro tipo de límite, más `resetsAt` en ms. La UI agrega « · se libera HH:MM» (o «se liberaba» si ya pasó);
  - `compact_boundary` → Compactó: «Compactó el contexto».
- **Informe, uno por lanzamiento:**
  - en un lanzamiento en primer plano, es la primera línea no vacía del `tool_result` de ese `tool_use_id` en el transcript del dueño;
  - en uno en segundo plano, o con el lanzamiento desconocido, es la primera línea del `input.message` de `SubagentHandback` en el transcript del subagente;
  - el set `reported`, con tope de 2048, evita duplicados. El acuse «Async agent launched» se ignora porque es un lanzamiento en segundo plano.
- **«Historia parcial»:** `partial_since` es el máximo de tres valores: el primer evento leído de cada transcript que se recortó al leerlo (con la marca tomada al crearlo), y la entrada más vieja que quedó si el anillo descartó otras. Así es honesto en los dos casos.
- **«nuevo» = `ts > new_since`.** `new_since` es la hora más alta entre las líneas `blur`, `minimize` y `close` del log de uso: se lee al arrancar y se actualiza en memoria. Sin log o con el log vacío, es `None` y todo es nuevo (A7).
  - Se suma `close` a lo que pide A7 porque, sin él, AC20 (b) marcaría también los eventos de (a).
  - Con el log apagado, no se lleva una referencia en memoria, porque el microcopy de flows lo dice así.
- **Log de uso, en texto compacto:** `<epoch_ms> <tipo> [clave=valor…]`, en ASCII y con un vocabulario cerrado. El formato exacto está en el paso 6.
  - En lugar de JSON: ocupa la mitad, y eso estira la retención (F21).
  - Vive en `%LOCALAPPDATA%\agent-office\`, como el log de depuración del README, porque son datos locales y no roaming.
  - Rota con dos archivos de 1 MiB: cuando la línea no entra, `usage.log` pasa a ser `usage.1.log`. El total nunca pasa de 2 MiB (AC24, con el tope revisado). Si la rotación falla, no se escribe.
  - Los tipos desconocidos se ignoran al leer, así S6 puede sumar `alert`.
- **Foco en el host:**
  - `Focused(true)` → `focus`;
  - `Focused(false)` → `blur`, después de verificar a los 150 ms con `toast::app_has_focus`, con la hora del evento. Evita los falsos blur de WebView2;
  - `apply_minimized(true)` → `minimize`, y `CloseRequested` → `close`, que se escribe en el momento;
  - una pequeña máquina de estados evita repetir `focus` o `blur`.
- **Acciones con intención:** la UI llama a `usage_mark(what, sessionId?, tab?)`. Rust valida contra una lista cerrada: los ids tienen que ser `[A-Za-z0-9_-]{1,128}` (si no, se omiten) y un `what` desconocido se rechaza. Nunca viaja texto libre. Los cambios de pestaña hechos por código (`openTab`) no se anotan.
- **`AGENT_OFFICE_USAGE_DIR`:** sirve para que las pruebas no ensucien las métricas reales de 14 a 30 días. Si cae dentro del `claudeDir` (o de `%USERPROFILE%\.claude`), el log se apaga en esa corrida.

## Risks and edge cases
- **Formatos sin documentar** (`quotaLimits`, `compact_boundary`, la forma del `content`): se verificaron con datos locales, y el parseo tolerante evita romper líneas. Si cambian, la entrada falta, pero no hay error.
- **Un subagente en segundo plano que no llama a `SubagentHandback`** no deja Informe. Queda anotado.
- **F21:** con 1 MiB como mínimo, unas 50 B por línea y unas 300 líneas por día, la retención es de unos 60 a 70 días, y 30 días aguantan hasta unas 700 líneas por día. S8 tiene que leer los dos archivos e informar desde qué fecha hay datos.
- **Varias instancias** (la del usuario y la de dev) escriben el mismo `usage.log`. La escritura en modo append es atómica, y una carrera de rotación pierde como mucho una línea. Las pruebas usan `AGENT_OFFICE_USAGE_DIR`.
- **Si se mata el proceso no queda `close`,** así que la referencia es el último `blur`. Es lo esperable.
- **Mirar sin interactuar:** con la app enfocada, lo que llega se marca «nuevo» hasta el próximo blur. Coincide con A7.
- **Rendimiento:** re-renderizar 300 `li` cada vez que se pide. Se pide como mucho cada 500 ms, y solo con «Sesión» abierta.
- **El parseo de `tool_result`** ahora recorre su texto, aunque solo hasta el primer salto de línea. Es transitorio y sin copias grandes.
- **Merge con Codex:** la línea de `generate_handler!` y el final de `Config` y de `styles.css` pueden chocar con líneas vecinas. Se resuelve conservando los dos lados, como en `dbd431d`.

## Ordered steps
1. **`config.rs`:** al final de `Config`, `#[serde(default = "d_true")] pub usage_log: bool`, y en `Default`, `usage_log: true`.
2. **`line.rs`:**
   - `pub const REPORT_MAX: usize = 120;`.
   - `struct FirstLine(Option<String>)`: un `Deserialize` que nunca falla. Si es un string, da la primera línea no vacía, recortada a `REPORT_MAX` caracteres; si es otra cosa, `None`, consumida con `IgnoredAny`.
   - `struct ResultFirst(Option<String>)`: si es un string, `FirstLine`; si es un arreglo, el primer `{type:"text",text}` con texto, usando `Lenient`.
   - `Block` suma `content: Option<ResultFirst>`, e `Input` suma `message: Option<FirstLine>`. `Raw` suma `#[serde(rename="quotaLimits")] quota_limits: Option<Lenient<QuotaRaw>>`, con `QuotaRaw{status, rate_limit_type, resets_at}` como `Option<Value>`.
   - Variantes nuevas, al final del enum:
     - `ResultText{tool_use_id: String, first_line: String, ts: i64}`, después de cada `ToolResult` con texto;
     - `Handback{first_line: String, ts: i64}`, después del `ToolUse` de `SubagentHandback` con mensaje;
     - `QuotaRejected{limit_type: String, resets_at: Option<i64>, ts: i64}`, en `assistant` con `status == "rejected"` (`limit_type` de 40 caracteres como máximo; `resetsAt` en segundos × 1000);
     - `Compact{ts: i64}`, para `system/compact_boundary`.
   - Las variantes existentes no cambian.
3. **`model.rs`:**
   - `#[serde(rename_all="lowercase")] pub enum TimelineKind { Spawn, Report, File, Command, Error, Limit, Compact }`.
   - `#[serde(rename_all="camelCase")] pub struct TimelineEntry { pub ts: i64, pub kind: TimelineKind, pub agent_id: String, pub agent: String, pub summary: String, pub resets_at: Option<i64>, pub is_new: bool }`.
   - `pub struct TimelineView { pub session_id: String, pub entries: Vec<TimelineEntry>, pub partial_since: Option<i64>, pub new_since: Option<i64> }`, con camelCase.
   - En `SessionView`, al final: `#[serde(default)] pub timeline_rev: u64`.
   - Todos derivan `Debug, Clone, PartialEq, Eq, Serialize, Deserialize`.
4. **`timeline.rs`:**
   - `pub const TIMELINE_CAP: usize = 300; pub const COMMAND_SHOWN: usize = 60;`.
   - `pub struct Timeline { recs: VecDeque<Rec>, seq: u64, pub rev: u64, dropped: bool, reported: HashSet<String> }`, con `Rec{seq, ts, kind, agent_id, agent_label, summary, resets_at}` y textos de 200 caracteres como máximo.
   - `push(...)`: suma 1 a `rev` y, al pasar el tope, saca la más vieja y marca `dropped`. `mark_reported(key) -> bool`: `false` si ya estaba.
   - `view(&self, session_id, cwd, label_of: &dyn Fn(&str) -> Option<String>, partial_from: Option<i64>, new_since) -> TimelineView`: ordena por `ts` y después por `seq`, de mayor a menor; relativiza las de tipo File; resuelve las etiquetas; calcula `partial_since` (paso 5) e `is_new`.
   - `pub fn relative_to(cwd: &str, path: &str) -> String` y `pub fn strip_plugin(t: &str) -> &str` (lo que sigue al último `:`).
5. **`office.rs`:**
   - `Session` suma `timeline: Timeline` y `tl_truncated: bool`, que es `main_tail.truncated_start` al crearla. `Sub` suma `tl_truncated`, que es el `truncated_start` de su tail en `add_sub`.
   - `on_event(agent, ev, now)` recibe `now` para acotar `ts` igual que `clamp_ts`, y suma las reglas de Design decisions. La etiqueta al insertar es «Main» o `tracker.role.label`.
   - Para un Informe de `ResultText`, el agente es el sub cuyo `tool_use_id` coincide; si no hay, `spawn:<id>`, con la etiqueta `role_for(Some(tipo), false).label`. Para un `Handback`, se ignora si el `tool_use_id` del sub es un lanzamiento en primer plano.
   - `views()` pone `timeline_rev: self.timeline.rev`.
   - `pub fn timeline(&self, id: &str, new_since: Option<i64>) -> Option<TimelineView>`. Su `partial_from` es el máximo de `main.started_at` si `tl_truncated` y del `started_at` de cada sub con `tl_truncated`; `view` suma la más vieja que queda si `dropped`.
6. **`usage.rs` del core:**
   - Constantes: `USAGE_FILE = "usage.log"`, `USAGE_ROTATED = "usage.1.log"`, `ROTATE_BYTES = 1_048_576`, `MAX_TOTAL_BYTES = 2_097_152` y `ENV_USAGE_DIR = "AGENT_OFFICE_USAGE_DIR"`.
   - `pub enum UsageEvent { Focus{startup: bool}, Blur, Minimize, Close, Notify{reason: Option<WaitReason>, sessions: Vec<String>}, NotifyClick{session: Option<String>}, Action{what: Action, session: Option<String>, tab: Option<String>} }`.
   - `pub enum Action { Card, Pill, Marker, Tab, GotoClaude, Answer, Approve, Reject }`, con `parse` y `as_str` (`goto-claude`).
   - `pub fn safe_id(&str) -> bool`.
   - `pub fn encode(at_ms, &UsageEvent) -> String`, con la forma exacta de la expresión de AC114 y como mucho 8 ids en `notify`. Los ids y pestañas inválidos se omiten.
   - `pub fn decode(&str) -> Option<(i64, UsageEvent)>` y `pub fn is_look_away(&UsageEvent) -> bool`.
   - `pub struct UsageLog`:
     - `new(dir)`;
     - `append(&mut self, at_ms, &UsageEvent) -> io::Result<()>`: crea la carpeta en la primera escritura, abre en modo append y no usa buffer;
     - rota si `size + len > ROTATE_BYTES`: borra `.1`, renombra y reabre.
   - `pub fn last_look_away(dir: &Path) -> Option<i64>`: el máximo de los `ts` de look-away en los últimos 64 KiB de `usage.log` y, si no hay, de `usage.1.log`. Saltea las líneas rotas.
   - `pub fn dir_allowed(dir: &Path, claude_dir: &Path) -> bool`: compara el prefijo sin importar mayúsculas, contra `claude_dir` y contra `%USERPROFILE%\.claude`.
7. **`lib.rs` del core:** `pub mod timeline; pub mod usage;`.
8. **`office-dump`:** `--timeline <sid>` imprime `office.timeline(sid, ns)` en JSON (`null` si no existe) y termina. `--usage-dir <dir>` da `ns = usage::last_look_away(dir)`. Actualizar `--help`.
9. **Tests**, con fixtures sintéticos en tempdir y con helpers copiados de `waiting.rs`:
   - `tests/timeline.rs`:
     - `timeline_seven_kinds`
     - `timeline_report_once_per_spawn` (primer plano con handback más resultado da 1; segundo plano con handback da 1; el acuse se ignora)
     - `timeline_new_since`
     - `timeline_partial_when_truncated` (`max_initial_read_bytes` 4096)
     - `timeline_ignores_unknown_and_broken`
     - `timeline_bounded`
     - `timeline_rev_bumps_on_compact`
     - `timeline_relative_paths`
     - `timeline_rebuilds_identically`
     - `timeline_unknown_session_none`
     - `parse_new_events` (`resetsAt` como string no rompe la línea; `content` como string y como arreglo; `Handback`)
   - `tests/usage.rs`:
     - `usage_encode_decode_roundtrip`
     - `usage_rejects_unsafe_ids_and_actions`
     - `usage_log_rotates_bounded` (100.000 eventos; los dos archivos y el total, siempre bajo el tope)
     - `usage_last_look_away_max_ts_across_files`
     - `usage_dir_inside_claude_rejected`
10. **`src-tauri/src/usage.rs`:**
    - `pub fn usage_dir(claude_dir) -> Option<PathBuf>`: la variable de entorno si no está vacía; si no, `%LOCALAPPDATA%\agent-office`. Si no pasa `dir_allowed`, da `None` y deja la línea de depuración de AC117.
    - `pub struct UsageHost { enabled, path, launched_at, inner: Mutex<Inner{log: Option<UsageLog>, last: Option<i64>, focused: Option<bool>}> }`.
    - `open(cfg: &Config)`: lee `last_look_away` si está prendido.
    - `record_at(now, ev)`: deduplica `focus` y `blur`; marca `startup` si es el primer foco y llegó dentro de los 10 s; una espera de look-away actualiza `last`; un error de escritura deja una sola línea `usage write failed`.
    - `new_since()` y `status() -> UsageStatus{enabled, new_since, path}`, en camelCase.
    - `pub fn mark(app, ev)` (con `try_state`) y `pub fn on_window_event(window, ev)`: solo para la etiqueta `main`; con `Focused(false)`, un hilo verifica a los 150 ms.
    - Comandos: `#[tauri::command] pub fn usage_mark(app: AppHandle, what: String, session_id: Option<String>, tab: Option<String>)` y `#[tauri::command] pub fn get_usage_status(state: State<UsageHost>) -> UsageStatus`.
    - Tests de AC116 y AC117 sobre `record_at` y `usage_dir`.
11. **`src-tauri/src/lib.rs`:**
    - `mod usage;`.
    - La primera línea del cierre de `on_window_event`: `usage::on_window_event(window, &event);`.
    - En `apply_minimized`, dentro de `if min`: `usage::mark(window.app_handle(), UsageEvent::Minimize)`.
    - En `setup`, antes del worker: `app.manage(usage::UsageHost::open(&cfg));`.
    - Sumar `commands::get_timeline, usage::usage_mark, usage::get_usage_status` a `generate_handler!`.
12. **`toast.rs`:** en el bucle de `imp::spawn`, si se entrega `Shown`, `crate::usage::mark(&api.app, Notify{reason: t.reason, sessions: t.sessions.clone()})`. En `on_click`: `mark(app, NotifyClick{session})`.
13. **Worker y comando:**
    - `WorkerMsg::Timeline{session_id: String, new_since: Option<i64>, reply: Sender<Option<TimelineView>>}` responde con `office.timeline(..)`.
    - `#[tauri::command] pub async fn get_timeline(state: State<'_, AppState>, usage: State<'_, UsageHost>, session_id: String) -> Result<Option<TimelineView>, String>`: si el id no pasa `safe_id`, da `Ok(None)`; espera 5 s como máximo.
14. **UI:**
    - `types.ts`: los tipos del paso 3, `UsageStatus` y `timelineRev?: number` en `SessionView`.
    - `ipc.ts`: `getTimeline(id)`, `usageMark(what, sessionId?, tab?)`, que nunca rechaza (`.catch(() => {})`), y `getUsageStatus()`.
    - `panel.ts`:
      - exportar `PanelTab {key, label, render, signature?: () => string}`;
      - `registerTab(t)`, que inserta según el orden Ahora, Consumo, Sesión, Opciones;
      - `invalidate()`;
      - `get activeTab()`;
      - `PanelHandlers.onTab?: (k) => void`, que se llama solo al tocar un botón de pestaña distinto de la actual;
      - la firma de `render()` suma `tab.signature?.()` de la pestaña activa.
    - `timeline.ts`, `class TimelineTab(store, invalidate, usageOn: () => boolean)`:
      - `markStale()` y `signature()`;
      - `render(body)`, que si hace falta pide con un vuelo a la vez y como mucho cada 500 ms;
      - el DOM, en este orden: `h2.tlhead` (título de la sesión), `h3` «Qué pasó», `p.tlpartial` (texto de flows), `p.tlref` (las 3 variantes de AC20 y AC119), `ol.tl` > `li.tlitem[data-kind]` con `time.tltime` (HH:MM local, rellenado a mano), `span.tlagent`, `span.tlkind` (Lanzó, Informe, Archivo, Comando, Error, Límite, Compactó), `span.tlsum` y `span.tlnew` «nuevo», y `p.tlfoot` «Se arma en vivo desde los transcripts. Nada de esto se guarda en disco.»;
      - los vacíos de AC119 usan `.pempty` y `.phelp`.
    - `main.ts`:
      - crear `TimelineTab` y `panel.registerTab({key:"sesion", label:"Sesión", …})`;
      - `getUsageStatus()` en `start()`;
      - `usageMark`: `card` en `onSelect` y `onTimeline`, `goto-claude` en `onGoClaude`, `pill` en el callback de las píldoras, `marker` envolviendo el callback de `OfficeScene` y `tab` en `onTab`;
      - `timeline.markStale()` en `reloadSnapshot()` y en `window` `focus`.
    - `styles.css`: al final, unas 6 reglas mínimas (`.tl`, `.tlitem`, `.tlnew` con texto visible, `.tlpartial`, `.tlref`, `.tlfoot`).
15. **`simulate.mjs`:**
    - `timeline`: la sesión «TL» y el sub architect en primer plano, con unos 1,2 s entre pasos.
      - El Edit `C:\sim\TL\src\app.ts` y el Bash `echo SECRET-TL-CMD && npm --prefix ui run build -- --mode production --emptyOutDir`.
      - El `tool_result` con `[{type:"text", text: <línea de 150 caracteres que empieza con «SECRET-TL-REPORT»> + "\nsegunda"}]`, después `api_error`, el rechazo `quotaLimits` (resetsAt = ahora + 2 h) y `compact_boundary`.
      - Imprime `CHECK AC19`, `EXPECT report120`, `EXPECT cmd60`, `EXPECT resets HH:MM` y mantiene el proceso `--seconds` (600).
    - `timeline-new`: `--step-file` (o `--gap 30`), con las fases de AC20; imprime `PHASE n done` y mantiene `--seconds` (1800).
    - `timeline-big`:
      - `echo antes-del-corte`, unos 150 rellenos de 60 KB con un segundo entre cada uno, `echo despues-1`, una línea `{"type":"mystery"}` y otra rota, después `echo despues-2` y el Edit `src\big.ts`;
      - calcula y escribe `EXPECT partial` con la hora de la primera línea completa después de `size − 8.388.608`.
    - Actualizar el texto de uso.
16. **`README.md`:** lo que pide AC122. Además, cambiar la frase «the only files it writes» para que liste el log de uso.
17. **Verificar:** `cargo test -p office-core`, `cargo test -p agent-office --lib usage`, `npm --prefix ui run build` y `cargo build -p agent-office`. Después:
    - con P: AC19, AC21, AC24 (b), AC58, AC113 a AC115, AC117 y AC119 (a) y (b);
    - con R: AC20, AC22, AC24 (a), AC118, AC119 (c), AC120 y AC123;
    - AC111, AC112, AC114, AC116, AC121 y AC122.

## Open questions and assumptions
- **F21, resuelto (2026-11-29):** el usuario subió el tope a 2 MB («Subir a 2 MB»), así que los 30 días quedan garantizados con un uso normal.
- **Aceptado con la aprobación del plan (2026-11-29):** cerrar la app cuenta como «dejar de mirar» (referencia `close`), además del blur y el minimizado de A7.
- **Aceptado con la aprobación del plan (2026-11-29):** con el log de uso apagado no hay referencia, ni siquiera en memoria: todo es «nuevo» toda la corrida.
- **Aceptado con la aprobación del plan (2026-11-29):** «Ver qué pasó» se anota como `act card`, porque es un clic en la tarjeta.
- **Microcopy nuevo**, fuera de flows (en castellano, para revisar): ««Nuevo» marca todo lo que hay: todavía no sé cuándo miraste por última vez.» (log prendido, sin referencia todavía), «Choque con el límite de 5 h · se libera HH:MM» (presente, cuando todavía no se liberó) y «Error de API».
- **Recomendación:** al cerrar S4, marcar AC58 en `slices.md` según el resultado de este slice.

## Memory
- Decisión para registrar al cerrar la corrida (ADR 0012): la línea de tiempo vive en `office-core`, en un anillo de 300 entradas por sesión, se pide con `get_timeline` y la cabecera lleva `timelineRev`. El log de uso va en texto compacto en `%LOCALAPPDATA%\agent-office\usage.log`, con dos archivos de 1 MiB (2 MiB en total, decisión del usuario del 2026-11-29), está prendido por defecto (`usageLog`) y tiene un vocabulario cerrado. «nuevo» = después del último `blur`, `minimize` o `close`. `AGENT_OFFICE_USAGE_DIR` es para pruebas y nunca puede caer dentro de la carpeta de Claude.
- Lección: en los transcripts, el choque con el límite es una línea `assistant` con `quotaLimits{status:"rejected", rateLimitType, resetsAt (epoch s)}` en el nivel de arriba, y la compactación es `system/compact_boundary`. Fuente: planificación de S4 (`grep` de claves, sin copiar contenido). S5 lo reutiliza.
- Lección: cada campo nuevo de serde en `line.rs` tiene que ser tolerante (`Value`, `Lenient` o un visitor que no falle), porque un tipo inesperado descarta la línea entera y con ella eventos que ya funcionaban. Fuente: planificación de S4 (`quotaLimits.resetsAt` y `tool_result.content`).

## Revisions
- 2026-11-29, aprobación del usuario («Aprobar») y decisión sobre F21 («Subir a 2 MB»):
  - El tope del log de uso pasa de 1 MB a 2 MB: dos archivos de 1 MiB (`ROTATE_BYTES = 1_048_576`, `MAX_TOTAL_BYTES = 2_097_152`), para garantizar los 30 días de la métrica de choques. Esta decisión reemplaza el «1 MB» del Pass de AC24 (a). No debilita la condición: la sube, porque el objetivo es la retención, y el log sigue acotado y rotando.
  - Se ajustaron el Goal, Constraints, AC24 (a) (relleno de 1.040.000 bytes y topes de 1.048.576 y 2.097.152), AC122 (README), Design decisions, Risks (F21), los pasos 6 y 9 (`usage_log_rotates_bounded` con 100.000 eventos) y Memory.
  - Los tres supuestos (`close` como «dejar de mirar», log apagado sin referencia en memoria, «Ver qué pasó» como `act card`) quedan aceptados con la aprobación. No cambia ningún ID de AC.

## Verification (2026-11-30)

Verificación del tester (reintento; no se usó nada del tester anterior). Evidencia en `target/qa-s4/` (JSON del DOM, capturas por HWND, copias de los `usage*.log` y de los logs de depuración).

Entorno y desvíos del plan, para que se pueda repetir:
- Todo lo vivo corrió con el exe de release (R): `CARGO_TARGET_DIR=$env:TEMP\ao-s4-target`, `npx --prefix ui tauri build --no-bundle` (exit 0, `release-build.txt`). No se usó `tauri dev` (P): donde el plan pide P (AC19, AC21, AC24 b, AC58, AC113 a AC115, AC117, AC119 a y b) se usó el mismo exe con las mismas variables.
- Cada corrida con `AGENT_OFFICE_CLAUDE_DIR`, `APPDATA` y `LOCALAPPDATA` temporales (`%TEMP%\ao-s4qa-<x>`). No se leyó `~/.claude` real ni se tocaron `%APPDATA%` o `%LOCALAPPDATA%` reales, así que no hizo falta el backup de `config.json` ni mover `usage*.log` reales. Donde el plan dice «`%LOCALAPPDATA%\agent-office`» se midió la carpeta equivalente del `LOCALAPPDATA` temporal.
- Las lecturas del DOM y los clics (pestañas, tarjetas, píldoras, marcador, `invoke`) fueron JS en la página, vía `--remote-debugging-port` de WebView2 (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, solo loopback, solo de prueba). No se abrió DevTools ni se usó mouse o teclado reales. Minimizar y restaurar fue `ShowWindow` sobre la ventana propia (clase «Tauri Window» y PID); el restaurar se hizo con `AttachThreadInput` y `SetForegroundWindow`.
- Nota de harness (no es falla del producto): con `ShowWindow(9)` y `SetForegroundWindow` a secas, Windows a veces no le devuelve el foco a la ventana (foco y blur en el mismo ms). Eso arruinó un primer intento de AC20 (a) y una primera corrida de AC24 (a) (solo 6.310 bytes escritos, sin rotación). Se repitieron con el restaurar robusto, y los intentos fallidos no cuentan como evidencia.

| AC | Resultado | Evidencia y comando |
|---|---|---|
| AC19 | pass | `simulate.mjs --scenario timeline` y exe R, «Sim TL», tocar «Sesión». `.tlitem[data-kind]` = `compact,limit,error,report,command,file,spawn`. `.tlagent` = `Main,Main,Main,Architect,Architect,Architect,Main`. Los 7 `.tltime` cumplen `^\d{2}:\d{2}$`. `.tlsum` del informe igual a `EXPECT report120` (120 caracteres), el del comando igual a `EXPECT cmd60`, el del archivo `src\app.ts`, el de «Límite» empieza con «Choque con el límite de 5 h · se libera » + `EXPECT resets`, y el de «Lanzó» es «software-architect · Plan the change». `ac19-ac119c-dom.json`, `ac19-timeline.png`. |
| AC20 (a) | pass | `--scenario timeline-new --step-file`, «Sesión», minimizar, `New-Item step`, `PHASE 1 done`, restaurar. `news` = `[true,true,false,false,false]`: solo `echo fase1-1` y «Compactó el contexto». `.tlref` = ««Nuevo» = desde la última vez que miraste la app (18:43).», la hora de la última `minimize`/`blur` del log (`1796075027155`). `ac20a-dom.json`, `ac20a.png`. |
| AC20 (b) | pass | WM_CLOSE: el proceso termina y `usage.log` termina en `close`. Con la app cerrada el simulador escribe `echo fase2-1`; al reabrir, `news` = `[true,false,false,false,false,false]` y `.tlref` trae la hora de la línea `close` (18:44). `ac20b-dom.json`. |
| AC20 (c) | pass | Config `{"usageLog":false}`: los 6 eventos llevan «nuevo» y `.tlref` = ««Nuevo» marca todo lo que hay: el registro de uso está apagado y no sé cuándo miraste por última vez.» (texto de flows E0). Incluso con un minimizar y restaurar en el medio, `usage.log` conserva el mismo SHA256 (`A3B50935…D307`) y `$usage` no tiene archivos nuevos. `ac20c-dom.json`. |
| AC21 | pass | `--scenario timeline-big` (9.237.791 bytes, `EXPECT partial 18:38`), «Sim Big», «Sesión». Orden del DOM `H2.tlhead > H3 > P.tlpartial > P.tlref > OL.tl > P.tlfoot`. `.tlpartial` = «Historia parcial: desde 18:38…». Están `echo despues-1`, `echo despues-2` y `src\big.ts`, y no está `echo antes-del-corte`. Sin excepciones ni mensajes de consola (se enganchó `Runtime.enable` y `Log.enable`: el buffer vino vacío). Pasan `timeline_partial_when_truncated` y `timeline_ignores_unknown_and_broken`. `ac21-dom.json`. |
| AC22 | pass | Sin `AGENT_OFFICE_USAGE_DIR`, `--scenario timeline --seconds 900`. UI y `office-dump --timeline <sid>` (sin `isNew`) idénticos antes y después de WM_CLOSE y reabrir (`ac22-ui1.json`, `ac22-dump1.json`; la UI coincide con el JSON en tipo, agente y resumen). `Get-ChildItem -Recurse -File` de `APPDATA` y `LOCALAPPDATA` temporales: solo `agent-office.log` y `usage.log` (no hay `config.json` porque no se escribió). `Select-String -SimpleMatch` de `SECRET-TL`, `C:\sim\TL`, `src\app.ts`, `npm --prefix` y `EXPECT report120`: 0 coincidencias. |
| AC24 (a) | pass | `usage.log` relleno con 1.040.003 bytes de líneas `blur` (54.737) y `--scenario soak` (10 min), minimizar y restaurar cada ~2 s durante 10 min (325 cambios, 0 fallas de foco). Resultado: `usage.1.log` = 1.048.565 bytes y `usage.log` = 1.570 bytes (suma 1.050.135 ≤ 2.097.152, cada uno ≤ 1.048.576), 26 líneas `focus` en `usage.log` (las últimas son `focus`), 0 líneas fuera de formato. Pasa `usage_log_rotates_bounded`. `ac24a-run2-usage/`, `ac24a-run2-toggle.txt`. Ver la nota de margen en «Hallazgos». |
| AC24 (b) | pass | Config `{"usageLog":false}`, ventana minimizada, `--scenario waiting-permission`. `$dlog` tiene `notify shown n=1 reason=permission sessions=...1001`, `$usage` queda vacío (0 elementos) y no hay `usage*.log` en la carpeta propia. `ac24b-dlog.txt`. |
| AC58 | pass | `--scenario waiting --answer-after 900`; en `CHECK AC1` se tocó el encabezado de C y «Ver qué pasó». A los 28 ms: «Sesión» con `aria-selected="true"`, `.tlhead` = «Sim C», `#sign` = «Sim C · C · floor 1 General…» y un `.tlitem[data-kind=command]` con agente «Main» y resumen «npm test». Volver a «Ahora» y tocar «Ir a Claude» en C: la ventana de Claude quedó al frente en menos de 1,3 s (el primer plano pasó al proceso `claude` y `$dlog` dice `focus_claude Focused`), sin banner. `$ulog` tiene `act card s=<C>` dos veces y `act goto-claude s=<C>`. El clic fue un `click()` por JS (un solo «Ir a Claude» real). `ac58-verquepaso.json`, `ac58.png`, `ac58-usage/`. |
| AC111 | pass | `cargo test -p office-core`: exit 0 (`ac111-core.txt`). Pasan los 11 de `timeline`, los 5 de `usage` y todos los existentes. `git diff --stat -- crates/office-core/tests` vacío: ningún test existente modificado. |
| AC112 | pass | `npm --prefix ui run build` exit 0. `cargo build -p agent-office` exit 0. `git diff Cargo.lock` con `Select-String '^\+name = '` vacío. `git diff --stat` de `ui/package.json`, los dos `Cargo.toml`, `tauri.conf.json`, `capabilities`, `ui/src/scene`, `ui/src/tooltip.ts` y `ui/src/sidebar.ts` vacío. |
| AC113 | pass | P minimizada y `--scenario waiting-permission`: `usage.log` tiene exactamente `1796076519521 notify reason=permission n=1 s=00000000-0000-4000-8000-000000001001`, 3.624 ms después de `WRITE … registry B waiting` (22:08:35.897Z), y sin «Sim B» ni `SECRET`. `ac113-usage/`, `ac113-dlog.txt`. |
| AC114 | pass | 59 líneas de las corridas de AC19, AC58, AC113, AC115 y las demás, más las 110.262 de las dos corridas de AC24 (a): 0 fuera de la expresión. `Select-String` de `SECRET`, `Sim `, `C:\sim`, `npm`, `echo` y `Which option`: 0. Pasan `usage_encode_decode_roundtrip` y `usage_rejects_unsafe_ids_and_actions`. |
| AC115 | pass | `--scenario waiting --answer-after 900`. El log tiene en este orden `act card s=<C>`, `act pill s=<B>`, `act marker s=<B>`, `act tab tab=sesion`, `act tab tab=ahora` y `act card s=<C>` (de «Ver qué pasó», sin `act tab`). `invoke('usage_mark',{what:'card',sessionId:'..\\x'})` dio `act card` sin `s=`. `{what:'rm -rf'}` no escribió línea y dejó `usage mark rejected` en `$dlog`. Elegir en la barra lateral no dejó línea. Para el paso 5 se expandió C eligiéndola en la barra lateral, así «Ver qué pasó» deja una sola línea `act card`. `ac115-usage/`, `ac115-dlog.txt`. |
| AC116 | pass | `cargo test -p agent-office --lib usage`: 5 de 5 (`focus_dedupe_and_start`, `look_away_sets_new_since`, `disabled_writes_nothing`, `reference_survives_restart`, `usage_dir_inside_claude_rejected`). `ac116-host.txt`. |
| AC117 | pass | `AGENT_OFFICE_USAGE_DIR=$tmp\projects\u`, arrancar, minimizar y restaurar: `$tmp\projects\u` no existe (`projects` sí), `$dlog` tiene `usage dir inside claude dir; usage log off` y no hay `usage*.log` en la carpeta propia. Pasa `usage_dir_inside_claude_rejected`. `ac117-dlog.txt`. |
| AC118 | pass | Exe R enfocado en «Sesión», `--scenario timeline-new --step-file`, `New-Item step`: `echo fase1-1` y «Compactó el contexto» aparecen en el DOM con «nuevo» 374 ms después de `PHASE 1 done` (límite 2 s). Pasa `timeline_rev_bumps_on_compact`. |
| AC119 | (a) pass, (b) fail por diseño, (c) pass | (a) sin escenario: «Elegí una sesión en la barra lateral.» (`ac119a.png`). (c) `$usage` nuevo y `--scenario timeline`, «Sesión» sin perder el foco: 7 de 7 con «nuevo» y `.tlref` = ««Nuevo» marca todo lo que hay: todavía no sé cuándo miraste por última vez.» (`ac19-ac119c-dom.json`). (b) **No se puede cumplir como está escrito**: `--scenario static` no es «solo `Read`». La sesión tiene un Bash `npm test` y 4 lanzamientos de subagentes, y «Sesión» muestra 5 entradas, no el vacío. Con `--scenario static --sessions 1 --subs 0 --idle` sí aparecen «Todavía no pasó nada en esta sesión» y «Los eventos aparecen apenas Claude haga algo.», sin error (`ac119b-empty.png`). En ningún caso hubo error. |
| AC120 | pass | `--scenario soak --minutes 12`, «Sesión» abierta en «Sim soak». A los 10 min, `measure-resources` 60 s (copia con `-RootPid`, para medir solo mi árbol): `hostPrivateMB` 7,3 (≤ 40), `privateMB` 340,1, `cpuPercent` 1,65 (carga total del sistema 19 % al empezar y 62 % al terminar, por procesos ajenos) y `processCount` 7. La UI muestra 300 `.tlitem` y «Historia parcial: desde 19:26…». Pasa `timeline_bounded`. `ac120-resources.json`, `ac120-ui.json`, `ac120.png`. |
| AC121 | pass | `office-dump --claude-dir $tmp --timeline 00000000-0000-4000-8000-000000001000 --usage-dir $u` con `$u\usage.log` = `<ts del Edit + 1> blur`: 7 `entries`, `newSince` = 1796074453656 (= T) e `isNew` verdadero en las 5 más nuevas (de «Compactó» a «Comando») y falso en archivo y lanzamiento. Sin `--usage-dir`: `newSince` null y 7 de 7 `true`. Con `--timeline nope`: `null` y código 0. `ac121-*.json`. |
| AC122 | pass | `README.md`: `## Data access and privacy` dice que escribe `usage.log` (y `usage.1.log`) en `%LOCALAPPDATA%\agent-office`, qué guarda y qué nunca guarda, 2 MB como máximo entre los dos archivos (30 días o más), que viene prendido y que se apaga con `usageLog: false`. La subsección «Session timeline» dice que se arma desde los transcripts y no se guarda. La tabla de config tiene `usageLog`, Environment variables tiene `AGENT_OFFICE_USAGE_DIR`, y están `timeline`, `timeline-new`, `timeline-big`, `--timeline` y `--usage-dir`. La frase «the only files it writes» ya lista el log de uso. |
| AC123 | pass | `--scenario static` (5 sesiones). SHA256 de los 50 archivos de `$tmp` antes y después de abrir «Sesión» en cada sesión durante 125 s (45 vueltas): idénticos y sin archivos nuevos. `ac123-before.txt`, `ac123-after.txt`. |

### Hallazgos
- **AC119 (b), diseño:** el Check describe `static` como «solo `Read`», pero ese escenario genera Bash y lanzamientos, así que nunca da el estado vacío. Hace falta un escenario o flags que den una sesión sin eventos (por ejemplo `static --sessions 1 --subs 0 --idle`, que anda) o cambiar el Check. Sin cambios de código.
- **AC24 (a), diseño (el criterio pasa, pero con poco margen):** con el relleno de 1.040.000 bytes hacen falta 8.573 bytes más para rotar. Cada ciclo minimizar y restaurar escribe unos 62 bytes (`minimize` 23, `blur` 19 y `focus` 20) cada 4 s, o sea 9,3 KB como máximo en 10 min: el margen es del 6 %. Si fallan unas pocas restauraciones de foco no hay `usage.1.log` aunque el producto ande bien (la primera corrida escribió 6.310 bytes y no rotó). Conviene subir el relleno (por ejemplo a 1.045.000) o dejar la rotación a `usage_log_rotates_bounded` y pedir en vivo solo el tope.
- **Informe duplicado con `meta` sin `toolUseId`, diseño (borde, no visto en datos reales: 327 de 327 metas lo tienen):** un lanzamiento en primer plano cuyo subagente no tiene `toolUseId` en su `meta` y llama a `SubagentHandback` da 2 «Informe» (uno por el `tool_result` de Main y otro por el handback). Reproducido con `cargo test -p office-core --test qa_s4 -- --ignored` (`qa_foreground_with_handback_and_no_meta_link_reports_once`, test ya presente y marcado `#[ignore]`). El plan no define cómo deduplicar sin ese vínculo. Código: `crates/office-core/src/office.rs`, ramas `ResultText` y `Handback` de `timeline_event`.

### No probado
- P (`tauri dev`) no se usó: se verificó el exe de release equivalente.
- Los banners de Windows no se ven por UIA, así que AC113 y AC24 (b) se comprobaron por el log de uso y el de depuración (`notify shown`), no por el banner. El clic en el banner (`notify-click`) no se ejercitó (lo cubre S3).
- El «sin `Uncaught`» de AC21 se comprobó con un enganche tardío a `Runtime.enable` y `Log.enable` (lo que el navegador tenía en buffer), no con DevTools abierto desde el arranque.
- «Ir a Claude» de AC58 se probó con un `click()` por JS (invoca el comando real), no con un clic de mouse real. La comparación con S2 AC50 queda en «Claude al frente en menos de 1,3 s».

## Revisión de cierre (2026-11-30)

Decisión de Claude (orquestador) sobre los hallazgos de diseño de la verificación. No cambia ningún ID de AC ni debilita ninguna condición.
- **AC119 (b):** el Check apuntaba a un escenario equivocado. `--scenario static` tiene un Bash y 4 lanzamientos, así que nunca muestra el vacío. El Check correcto es `--scenario static --sessions 1 --subs 0 --idle`, y con él el estado vacío pasa: muestra «Todavía no pasó nada en esta sesión» y «Los eventos aparecen apenas Claude haga algo.», sin error. Se corrige el Check, no el código. AC119 queda en pass.
- **«Informe» duplicado sin `toolUseId`:** es un borde fuera del plan. Un lanzamiento en primer plano cuyo `meta` no trae `toolUseId` y que además llama a `SubagentHandback` genera 2 informes. No aparece en datos reales: los 327 metas que se revisaron tienen el id. Queda como riesgo conocido, reproducido por el test ignorado de `crates/office-core/tests/qa_s4.rs`. Se arregla en un slice posterior si aparece en datos reales (código: `crates/office-core/src/office.rs`, ramas `ResultText` y `Handback` de `timeline_event`).
- **AC24 (a):** pasa con un margen del 6 %. Si se repite, conviene rellenar con unos 1.045.000 bytes.

Resultado: **S4 cerrado.** Pasan AC19–AC22, AC24, AC58 y AC111–AC123.
