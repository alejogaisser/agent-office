<!-- software-team plan -->
# S2: Bordes de espera, píldoras y solo lectura

## Handoff
### Goal
Las esperas de S1 se vuelven útiles de punta a punta, en versión funcional y sin pulido visual («primero hagamos lo básico y después la ponemos linda»):
- una sesión que se cierra sale de «Te esperan»;
- «Terminó» vence a las 4 h (configurable) y la sesión pasa a «inactiva»;
- toda espera (Pregunta, Permiso, Terminó) sigue visible aunque supere `activeWindowMinutes`;
- la escena muestra píldoras de las otras sesiones que esperan;
- la tarjeta expandida muestra en solo lectura la pregunta con sus opciones o el comando completo del permiso, con «Ir a Claude», que trae al frente la app de escritorio.
### Context
- `build/slices.md`: S2, Common constraints, Common context y «Decisiones del usuario durante el build» (2026-11-18: «Pregunta» y «Permiso» siguen visibles más allá de `activeWindowMinutes`, «Sí, sigue visible»).
- `build/S1-plan.md` (S1 done, 15 AC pass) y `docs/decisions/0007-wait-state-in-core.md`: `SessionView.wait {reason, since}`, precedencia Pregunta > Terminó > Permiso, `panel.ts`, `waits.ts` (reloj de 1 Hz que solo toca el DOM), `scene/marker.ts` y los escenarios `waiting`/`waiting-background`.
- `spec.md`: US1, US15, A4, A12, Out of scope 2 (sin deep link) y Constraints.
- `ux/flows.md`: F1 (paso 3, E2, E5, E6), F15 (y E1), Microcopy y Accessibility. `ux/prototype.html`: `waitCard`, `questionBody`, `permissionBody`, `roActions`, `goClaude` y `#scenechips`.
- Código: `crates/office-core/src/{office.rs,line.rs,model.rs,config.rs}` (`lifecycle` saca por mtime; `next_deadline_ms`; el `target` se trunca a 200 caracteres), `src-tauri/src/{lib.rs,commands.rs}`, `ui/src/{panel.ts,main.ts,store.ts,waits.ts,types.ts,ipc.ts}` y `scripts/simulate.mjs` (las 3 sesiones de `waiting` comparten un solo pid).
- Lecciones: plazos ya vencidos hacen girar al worker; los redibujos tienen que devolver el foco por id; los escenarios que salen cierran la sesión en el mismo delta.
- Win32: SetForegroundWindow solo funciona si el proceso que llama está en primer plano o recibió el último input; si no, Windows hace titilar el botón de la barra de tareas ([learn.microsoft.com](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow)). La app de escritorio corre como `Claude.exe`, ya sea en MSIX (`WindowsApps\Claude_…\app\Claude.exe`) o en la instalación clásica; también `claude.exe` es el nombre del CLI ([issue 26073](https://github.com/anthropics/claude-code/issues/26073), [issue 62116](https://github.com/anthropics/claude-code/issues/62116)). Formato de `AskUserQuestion`: `questions[]` con `question`, `header`, `options[] {label, description}` y `multiSelect` ([Agent SDK, user input](https://code.claude.com/docs/en/agent-sdk/user-input)).
### Constraints
- Las Common constraints de `slices.md` (verbatim del spec), sobre todo estas: ADR 0001 a 0007, cero tokens, cero red, solo lectura sobre `~/.claude`, texto nuevo en castellano rioplatense con voseo (los rótulos existentes quedan en inglés), ningún estado transmitido solo con color y render bajo demanda (v2-AC20).
- ADR 0003: el detalle de la espera (preguntas, comando) se extrae en `office-core` y viaja en `SessionView`. La UI no lee transcripts.
- «Ir a Claude» no usa deep link ni protocolo (Out of scope 2), no lanza procesos, no abre archivos y no usa red. Solo enumera ventanas y activa una que ya existe.
- Sin crates nuevos ni plugins de Tauri. `src-tauri` suma `windows-sys` 0.59, que ya está en `Cargo.lock` (lo usa `office-core`), solo con features. `ui/package.json` y `crates/office-core/Cargo.toml` no cambian.
- El texto de las preguntas y los comandos se muestra solo en pantalla: nunca va al log de depuración ni (en S3) a las notificaciones.
- Hay que conservar los IDs AC6, AC50, AC54, AC56 y AC58 con sus etiquetas. Los criterios propios del slice van desde AC86. Los tests existentes no se modifican.
- Las píldoras, las tarjetas y el aviso son DOM, sin `requestRender()` y sin animación.
### Files to touch
- `crates/office-core/src/config.rs` (modify): agrega `finishedMaxMinutes` (240) y `finished_max_ms()`.
- `crates/office-core/src/model.rs` (modify): agrega `OptionView`, `QuestionView`, `WaitDetail` y `SessionView.wait_detail`.
- `crates/office-core/src/line.rs` (modify): agrega `Input.questions`, `LineEvent::ToolDetail` y la extracción con topes.
- `crates/office-core/src/office.rs` (modify): agrega el mapa de detalles, el vencimiento de «Terminó», `wait_detail`, la excepción de visibilidad en `lifecycle`, los plazos y el descubrimiento de candidatas en espera con memo.
- `crates/office-core/tests/waiting_s2.rs` (create): tests del core de S2.
- `src-tauri/Cargo.toml` (modify): `windows-sys` 0.59 solo para Windows.
- `src-tauri/src/focus.rs` (create): `focus_claude()`, que activa la ventana de la app de escritorio por Win32.
- `src-tauri/src/commands.rs` (modify): comandos `focus_claude` y `get_finished_max_minutes`, y un campo nuevo en `AppState`.
- `src-tauri/src/lib.rs` (modify): `mod focus`, registro de los comandos y `AppState`.
- `ui/index.html` (modify): agrega `#wait-pills`.
- `ui/src/types.ts` (modify): agrega `WaitDetail` y `SessionView.waitDetail`.
- `ui/src/ipc.ts` (modify): agrega `focusClaude()` y `getFinishedMaxMinutes()`.
- `ui/src/panel.ts` (modify): tarjeta expandida (Pregunta, Permiso y Terminó en solo lectura), aviso «Abrí Claude», nuevos handlers y foco por `data-fid`.
- `ui/src/pills.ts` (create): píldoras de las otras sesiones que esperan.
- `ui/src/main.ts` (modify): conecta las píldoras, «Ir a Claude» y el límite de «Terminó».
- `ui/src/styles.css` (modify): estilos mínimos de las píldoras, el cuerpo de la tarjeta y el aviso.
- `scripts/simulate.mjs` (modify): C con un proceso propio en `waiting`, y los escenarios nuevos `waiting-finished` y `waiting-readonly`.
- `README.md` (modify): lista de escenarios, filas de config y una línea de privacidad sobre «Ir a Claude».
### Out of scope
- S3 (notificaciones), S4 (línea de tiempo, a la que apunta «Ver qué pasó», y el log de uso de los clics), S6 (% en la píldora), S8 (Opciones), S9 a S11 (animación, legibilidad de noche y AC75) y S13/S14 (contestar y aprobar desde la app, cuenta regresiva y los motivos de solo lectura propios del control).
- Pulido visual más allá de lo que piden los AC: sin animaciones, sin «Ir a Opciones» y sin hoja inferior.
- Lanzar Claude si está cerrado, o mostrar una ventana suya oculta en la bandeja.
- Las historias de Later y el Out of scope del spec.
### Acceptance criteria
Preparación común (P), en PowerShell desde `C:\dev\agent-office`: `$tmp = New-Item -ItemType Directory (Join-Path $env:TEMP "ao-s2-$([guid]::NewGuid())")`, `$env:AGENT_OFFICE_CLAUDE_DIR = $tmp` y `npm --prefix ui run tauri dev`, con una ventana de 1200x760. Cuando un check pide una config, se escribe en `%APPDATA%\agent-office\config.json` antes de abrir la app, y al final se restaura la del usuario. «WRITE» y «CHECK» son líneas con hora que imprime el simulador.
- AC6 (US1, borde): Una sesión que se cierra mientras espera sale de la lista. Check: en el escenario de AC1, terminar el proceso simulado de C. Concreto: P y `node scripts/simulate.mjs --root $tmp --scenario waiting`, que imprime `C_PID <pid>`. Después del WRITE `B answered`, correr `Stop-Process -Id <pid>` y anotar la hora. Pass: C sale de «Te esperan» a más tardar `closedGraceSeconds` + 2 s después. Sin sesiones en espera, la sección muestra «Nadie te espera». Además, durante la gracia la barra lateral muestra C como «cerrada», no hay marcador ni píldora de C, y la píldora del panel dice «Panel · nadie te espera».
- AC50 (US15): Sin control activo, la pregunta se ve y se puede saltar a Claude. Check: con la opción de US13 apagada (o para la parte que falló en el Paso 0B), una sesión hace una pregunta con 3 opciones, otra hace una llamada con 2 preguntas (una `multiSelect`) y una tercera pide un permiso. Concreto: antes de empezar, `Get-Process | ? MainWindowTitle -like '*Claude*' | select ProcessName,Path`, para anotar el nombre real del proceso. Con la app de escritorio abierta detrás, P y `--scenario waiting-readonly`, que imprime `CMD_LEN <n>`. Seleccionar Q1, Q2 y P (al seleccionar una sesión, su tarjeta se expande). En la tarjeta de P, tocar «Ir a Claude» mientras se graba la pantalla a 60 fps. Fallback: en DevTools de Agent Office, `setTimeout(() => document.querySelector('[data-fid^="claude:"]').click(), 4000)` y, antes de que pasen los 4 s, hacer clic en el Bloc de notas. Pass:
  - El panel muestra, leídas del transcript, las preguntas con sus opciones (indicando cuál es de selección múltiple) y la herramienta con el comando completo, en solo lectura y sin controles para contestar. Concreto: Q1 muestra 3 opciones; Q2 muestra 2 preguntas y la segunda lleva «selección múltiple»; en P, el `textContent.length` de `[data-fid="cmd:<id de P>"]` es igual a `CMD_LEN`; y `document.querySelectorAll('.wcard input, .wcard select, .wcard textarea').length` da 0.
  - Cada tarjeta lleva la etiqueta «Solo lectura» y una sola frase con el motivo: exactamente un `.wreason` por tarjeta.
  - «Ir a Claude» trae al frente la ventana de la app de escritorio en 1 s o menos.
  - Si Windows no deja traerla al frente, la app muestra «Abrí Claude: <sesión> te espera», sin error. Concreto: después del fallback, Agent Office muestra el aviso con «Entendido», sin errores en la consola.
- AC54 (US1): Una espera «Terminó» dura lo que debe. Check: escenario `waiting-finished`. La sesión C termina su turno (AC5) y nadie le escribe durante 45 min, con `activeWindowMinutes` en 30. En otra corrida, con el tiempo máximo de «Terminó» en 1 h en la configuración, se espera 61 min. Concreto:
  - Corrida 1: config `{"activeWindowMinutes":30}`, P y `--scenario waiting-finished`. Mirar en `CHECK AC54 45min`.
  - Corrida 2: config `{"activeWindowMinutes":90,"finishedMaxMinutes":60}`, mirar en `CHECK AC54 61min`.
  - Corrida 2b: config `{"activeWindowMinutes":30,"finishedMaxMinutes":60}` y `--age 3540`; mirar cuando el reloj pasa de 1:00:00.
  - Corrida 3: `--reply-after 120`.

  Al menos las corridas 1 y 2 se hacen en tiempo real. Pass:
  - A los 45 min, C sigue visible en la barra lateral y en «Te esperan», con unos 45:00.
  - Pasado el tiempo máximo de «Terminó» (4 h por defecto, configurable), C sale de «Te esperan» y queda «inactiva». Desde ahí vale `activeWindowMinutes` para mostrarla o no. Concreto: en la corrida 2, «inactiva» en la barra lateral y `office-dump --once` da `"wait":null,"status":"idle"`. En la 2b, la fila sale de la barra lateral en 2 s o menos después de salir de la lista.
  - Si el usuario le escribe antes, sale de la lista como en AC2. Concreto: en la corrida 3, en 2 s o menos después del WRITE `C replied`.
- AC56 (US1): La escena muestra las otras sesiones que esperan. Check: escenario de AC1 con el edificio A seleccionado; después, tocar la píldora de C. Concreto: en `CHECK AC1`, con traza de DevTools Performance o grabación a 60 fps. Después del WRITE `B answered`, con C seleccionado, contar `document.querySelectorAll('.wait-pill').length`. Pass:
  - Arriba de la escena hay una píldora por cada otra sesión que espera (B y C), con el título, el motivo en texto y el tiempo: «? Pregunta · Sim B · 1:3x» y «✓ Terminó · Sim C · 0:3x».
  - Tocar la píldora de C selecciona C en la barra lateral y en el 3D en 500 ms o menos: la fila queda resaltada y `#sign` dice el título de C.
  - Sin esperas en otras sesiones, no hay píldoras: el conteo da 0.
- AC58 (US1, US15): «Ir a Claude» también sirve en las esperas «Terminó». Check: en el escenario de AC1, abrir la tarjeta de C (Terminó). Pass: la tarjeta tiene «Ver qué pasó», que abre la línea de tiempo de C, e «Ir a Claude», que se comporta como en AC50. **Estado esperado al cerrar S2: parcial.** S2 verifica «Ir a Claude» (igual que en AC50) y deja «Ver qué pasó» conectado. El botón aparece recién cuando exista la pestaña Sesión (S4), y S4 tiene que volver a correr AC58 completo.
- AC86 (US1, decisión del usuario del 2026-11-18): «Pregunta» y «Permiso» siguen visibles aunque superen `activeWindowMinutes`, y no vencen con el tiempo de «Terminó». Check: config `{"activeWindowMinutes":30,"finishedMaxMinutes":60}`, con la app abierta antes del simulador. Correr `--scenario waiting-finished --reason question --age 3700 --reply-after 240`, después `--reason permission --age 2700 --reply-after 240` y después `--reason question --age 2700 --no-registry --reply-after 240`, cada una en un `$tmp` nuevo. Pass: en cada corrida, C aparece en «Te esperan» y en la barra lateral con el motivo correcto y unos 1:01:4x o 45:0x, y sigue visible sin cortes hasta el WRITE `C replied`. Después sale en 2 s o menos.
- AC87: Los tests del core pasan. Check: `cargo test -p office-core`. Pass: sale con código 0. Pasan los tests nuevos de `tests/waiting_s2.rs` (paso 6) y, sin modificar, todos los existentes, incluidos `waiting.rs`, `qa_s1.rs` y `qa_extra.rs`.
- AC88: El build pasa y no hay crates nuevos. Check: `npm --prefix ui run build`, `cargo build -p agent-office`, `git diff --stat -- ui/package.json crates/office-core/Cargo.toml` y `git diff Cargo.lock | Select-String '^\+name = '`. Pass: los dos builds salen con código 0, el diff está vacío y no hay `+name =` nuevo en `Cargo.lock`. `src-tauri/Cargo.toml` solo suma la línea de `windows-sys` 0.59.
- AC89: «Ir a Claude» es local y de solo lectura. Check: (a) `Select-String -Path src-tauri\src\focus.rs -Pattern 'std::fs|std::net|Command::new|ShellExecute|CreateProcess|http'`; (b) con la app de escritorio cerrada, tocar «Ir a Claude» 3 veces y después correr `Get-Process claude -ErrorAction SilentlyContinue`; (c) `pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 60 -Network` mientras se toca «Ir a Claude» 5 veces con Claude abierto. Pass: (a) 0 coincidencias; (b) no aparece ningún proceso nuevo y se ve el aviso «Abrí Claude: … te espera.» con «No encontré la ventana de la app de Claude…»; (c) `remoteConnections` del proceso de la app es 0.
- AC90 (borde): Las esperas se ven al abrir la app, aunque superen la ventana. Check: config `{"activeWindowMinutes":30}`. Primero el simulador (`--scenario waiting-finished --age 2700 --distractors`, que espera a `READY`), después P y además `cargo run -q -p office-core --bin office-dump -- --claude-dir $tmp --once`. Pass: la barra lateral aparece en 3 s o menos (v2-AC12), con C «Terminó» y unos 45:0x. D (terminó hace 5 h) y E (sin espera, quieta hace 45 min) no aparecen. El JSON tiene C con `"reason":"finished"` y no tiene D ni E.
- AC91 (borde): Una sesión que se conserva por su espera no hace girar al worker. Check: `cargo test -p office-core --test waiting_s2 kept_beyond_window_has_no_past_deadline`, y además `measure-resources.ps1 -Seconds 60` con la corrida 1 de AC54 pasados los 31 min, con la ventana minimizada. Pass: el test pasa (después de un `tick`, ningún plazo de `next_deadline_ms()` es menor o igual a `now`) y `cpuPercent` da 0,3 % o menos.
- AC92: La tarjeta «Terminó» dice la verdad sobre su vencimiento. Check: abrir la tarjeta de C del escenario de AC1, con la config por defecto y otra vez con `{"finishedMaxMinutes":60}`. Pass: dice «Main terminó su turno y no hay subagentes trabajando. Cuando le escribas, la sesión sale de esta lista.» y «Sale de esta lista cuando le escribas o a las 4 h (se cambia en config.json); después queda «inactiva».». Con 60 dice «a la 1 h». Tiene «Ir a Claude» y, mientras no exista la pestaña Sesión, no tiene ningún botón «Ver qué pasó» que no haga nada.
- AC93: Todo se usa con teclado y nada depende solo del color. Check: escenario de AC1 en `CHECK AC1`, con A trabajando (un delta cada 1,5 s), con A seleccionado. Llegar con Tab a la píldora de C y apretar Enter. Después, con Tab hasta «Ir a Claude» de una tarjeta expandida, esperar 10 s sin tocar nada. En `waiting-readonly`, llevar el foco con Tab al comando de P y recorrerlo con las flechas. Pass: las píldoras son botones con ícono, motivo y título en texto, y Enter selecciona C como en AC56. Después de 10 s el foco sigue en «Ir a Claude» (`document.activeElement.dataset.fid` empieza con `claude:`). El comando se desplaza con el teclado. El aviso tiene `role="status"`.
- AC94: Las píldoras y las tarjetas no dibujan frames (regresión de v2-AC20). Check: config `{"ambientFps":0}`, escenario de AC1 con `--quiet`. Desde `CHECK AC1`, con A seleccionado (2 píldoras) y la tarjeta de B expandida, abrir F3, anotar `frames` y esperar 30 s. Pass: `frames` no crece, mientras los tiempos de las píldoras, las tarjetas y el marcador avanzan unos 30 s.
- AC95 (borde): Contenido largo o raro no rompe la tarjeta. Check: `--scenario waiting-readonly --command-length 20000 --malformed`, y después `--command-length 40000`. Pass: con 20000, el comando de P tiene `textContent.length` igual a 20000 y se desplaza dentro de su caja; Q3 (con `questions` mal formado) aparece como «Pregunta» con «No pude leer esta pregunta desde acá: mirala en Claude.» y «Ir a Claude», sin errores en la consola. Con 40000, el comando muestra 32768 caracteres y «Recorté el comando a 32768 caracteres: el resto lo ves en Claude.».

## Design decisions and trade-offs
- **El detalle de la espera va en `SessionView.wait_detail: Option<WaitDetail>`**, al lado de `wait`. Se descartó agregar el campo a `WaitInfo`, porque los tests de S1 la construyen literal (`WaitInfo { reason, since }`) y es `Copy`. También se descartó un comando a pedido, porque suma IPC y un estado aparte. Viaja en el header, así que `diff` lo emite solo cuando cambia.
- **`LineEvent::ToolDetail { id, detail }` nuevo**, emitido justo después del `ToolUse` de `AskUserQuestion`, `Bash` y `PowerShell`. Se descartó un campo nuevo en `ToolUse`, porque `qa_extra.rs` construye esa variante literal. Topes: 8 preguntas, 12 opciones, 1000 caracteres por pregunta, 60 por header, 300 por etiqueta, 600 por descripción y 32768 por comando (con `truncated`). El mapa de detalles de Session guarda solo los de Main, solo los ids que siguen en `pending` y como mucho 16.
- **Permiso:** se usa el tool_use pendiente más viejo de Main (el mismo del `since`). Si es Bash o PowerShell, lleva el comando completo. Si no, el `target` existente (ruta o URL, hasta 200 caracteres). Si no hay ningún pendiente, `wait_detail` es `None`.
- **Visibilidad:** en `lifecycle`, una sesión con `wait` no se saca por mtime (en las dos ramas, Registry y Mtime). La gracia de cierre no cambia. «Terminó» vence cuando `now - since >= finished_max_ms`: ahí `wait` pasa a `None` sin caer a Permiso, `status` queda Idle («inactiva») y vuelve a valer la ventana. Pregunta y Permiso no vencen (decisión del usuario). Se descartó subir `activeWindowMinutes`, porque también mostraría sesiones quietas sin espera.
- **Plazos:** se agrega `since + finished_max_ms` como plazo de «Terminó» (filtrado con `> last_now`). El plazo de ventana de las sesiones Mtime se omite mientras la sesión tenga `wait`. Así no hay plazos vencidos y el worker no gira cada 1 ms (lección de S1).
- **Descubrimiento de candidatas:** al arrancar y en cada rescaneo, una sesión fuera de la ventana pero con mtime dentro de `finished_max_ms` (con registro vivo, o por mtime) se lee con un tail de 1 MiB (`STALE_PROBE_BYTES`). Se queda solo si `wait` no es `None`. Si no, se descarta sin emitir nada y entra en un memo `rejected: id → mtime más nuevo`, para no volver a leerla hasta que cambie. Sin esto, con el `activeWindowMinutes` del usuario en 10, un «Terminó» de hace 20 min no se vería al abrir la app. Se descartó leer 8 MiB por el costo al arrancar (v2-AC12) y también no hacer nada. Límite: una Pregunta más vieja que `finished_max_ms` no se redescubre al reiniciar.
- **«Ir a Claude» = activación Win32 desde el host:**
  - `EnumWindows` sobre las ventanas de nivel superior, con estos filtros: visible, sin dueño, no `WS_EX_TOOLWINDOW`, título no vacío, clase `Chrome_WidgetWin_1` (Electron), proceso distinto del propio, y `QueryFullProcessImageNameW` con nombre de archivo `claude.exe` (sin distinguir mayúsculas).
  - Toma la primera en orden Z. Si está minimizada (`IsIconic`), hace `ShowWindow(SW_RESTORE)`.
  - Después llama a `SetForegroundWindow` y verifica con `GetForegroundWindow` hasta 5 veces cada 20 ms.
  - Devuelve `focused`, `refused` o `notFound`.
  - El filtro de clase separa a la app de escritorio del CLI `claude.exe`, cuya ventana es de la terminal.
  - Se descartaron: el deep link o protocolo (Out of scope 2); lanzar `Claude.exe` o `shell:AppsFolder` (puede abrir otra instancia y no es «traer al frente»); los trucos de `AttachThreadInput` y ALT simulado (inyectan input y son frágiles); un plugin de Tauri (no hay uno para ventanas de otras apps, y la app no usa plugins).
  - Es un comando sync, que corre en el hilo principal y bloquea 100 ms como mucho.
- **Píldoras como botones DOM** en `#wait-pills`, arriba a la izquierda, debajo de `#sign`. Igual que el marcador: placa opaca, reloj por `data-wait-since`, sin WebGL. Muestran todas las sesiones que esperan salvo la seleccionada, en el orden de `store.waiting()`.
- **Expansión simple:** se expande la tarjeta de la sesión seleccionada si espera. Si no, la primera Pregunta o Permiso. Tocar el encabezado, una píldora o el marcador selecciona la sesión, y por eso la expande (F1, pasos 3 y 4).
- **Motivo de solo lectura en S2:** como el control no existe hasta S13, se usa la primera oración del microcopy «control apagado»: «Solo lectura: Agent Office no está habilitado para contestar.» (o «… para decidir.» en un permiso). La segunda oración, la de Opciones, la agrega S13 cuando exista el control.
- **Límite de «Terminó» en la UI:** el comando `get_finished_max_minutes`, igual que `get_ambient_fps`. El formato es «a la 1 h», «a las N h» o «a los N min».

## Risks and edge cases
- **Foco de Windows:** Microsoft avisa que una llamada permitida a `SetForegroundWindow` igual puede ser rechazada. Se asume que, con el clic en el WebView2, el proceso en primer plano es `agent-office.exe`, dueño de la ventana de nivel superior; AC50 lo verifica. Si falla, sale el aviso (AC50) y no un error.
- **Identidad de Claude:** si una versión futura cambia el nombre del exe o la clase de ventana, el resultado es `notFound` y el aviso. Si Claude está cerrada a la bandeja (ventana oculta), también da `notFound`. Agent Office nunca la muestra ni la lanza.
- **Privacidad:** comandos y preguntas solo en pantalla. `focus_claude` loguea solo el resultado. S3 no debe usar `waitDetail` en los toasts.
- **Tamaño:** un comando de hasta 32 KiB por sesión viaja en el header. Mientras la sesión espera un permiso, Main está pausado y el header casi no cambia.
- **Arranque:** el descubrimiento lee 1 MiB por candidata, una sola vez por mtime. AC90 vuelve a medir v2-AC12.
- **Sesiones solo por mtime:** sin registro no hay forma de saber si el proceso vive. Una Pregunta pendiente en un transcript abandonado se ve mientras la app corra. Es coherente con la decisión del usuario y queda anotado.
- **Carrera de `--age`:** el simulador escribe y retrasa el mtime de forma sincrónica, antes del debounce de 100 ms del worker. Si la app llega a leer antes, la sesión se ve igual (el reloj sale del timestamp del transcript), pero ese check no pasaría por la excepción. Por eso AC90 arranca la app después del simulador.
- **AC6:** si el proceso muere de golpe, el archivo del registro queda. El cierre lo detecta `lifecycle` con el probe, en el poll de 3 s (con A trabajando) o de 15 s, dentro de los 32 s.
- **Registro `idle` con una Pregunta pendiente** (`--reason question`): es sintético. Sirve para ejercitar la excepción sin depender de que el registro diga `waiting`.

## Ordered steps
1. **`config.rs`:** agregar `#[serde(default = "d_finished")] pub finished_max_minutes: u32` (240) en `Default`, y `pub fn finished_max_ms(&self) -> i64`, que limita el valor a 1..=10080 y lo multiplica por 60000.
2. **`model.rs`:** agregar los tipos nuevos:
   ```rust
   #[serde(rename_all = "camelCase")] pub struct OptionView { pub label: String, pub description: Option<String> }
   #[serde(rename_all = "camelCase")] pub struct QuestionView { pub question: String, pub header: Option<String>, pub multi_select: bool, pub options: Vec<OptionView> }
   #[serde(tag = "kind", rename_all = "lowercase")]
   pub enum WaitDetail { Questions { questions: Vec<QuestionView> }, Tool { tool: String, command: Option<String>, target: Option<String>, truncated: bool } }
   ```
   (Todos con `Debug, Clone, PartialEq, Eq, Serialize, Deserialize`). En `SessionView`, después de `wait`, agregar `#[serde(default)] pub wait_detail: Option<WaitDetail>`.
3. **`line.rs`:**
   - Agregar `questions: Option<Value>` a `Input`.
   - Agregar `pub enum ToolDetail { Questions(Vec<QuestionView>), Command { text: String, truncated: bool } }` y la variante `LineEvent::ToolDetail { id: String, detail: ToolDetail }`, que se empuja justo después del `ToolUse` cuando `name` es `AskUserQuestion` (con `parse_questions(&Value)`) o `Bash`/`PowerShell` con `command` string.
   - Constantes de tope según Design decisions. Los ítems mal formados se saltean.
   - Si `questions` no es un arreglo o no queda ninguna pregunta válida, no se emite `ToolDetail`.
4. **`office.rs`, detalle:**
   - Agregar `details: HashMap<String, ToolDetail>` en `Session`. En `on_event`, con `agent == "main"`, guardar `ToolDetail` con la clave truncada a `MAX_STR`.
   - Al final de `ingest`, `retain` solo los ids presentes en `main.pending`, y como mucho 16.
   - Agregar `fn wait_detail(&self, wait: &Option<WaitInfo>) -> Option<WaitDetail>` con las reglas de Design decisions. Para una Pregunta, usar el `AskUserQuestion` pendiente más viejo.
   - `views` llena `wait_detail`.
5. **`office.rs`, visibilidad:**
   - `wait(&self, now, finished_max_ms)`: en la rama de «Terminó», si `now - since >= finished_max_ms`, devuelve `None`.
   - Agregar `fn finished_deadline(&self, now, fm) -> Option<i64>`.
   - En `lifecycle`, en las dos ramas, sacar por mtime solo si `s.wait(now, fm).is_none()`.
   - En `next_deadline_ms`, sumar `finished_deadline(...).filter(> last_now)` y omitir el plazo Mtime si hay `wait`.
   - En `add_session`, agregar el parámetro `initial_bytes: u64`.
   - Agregar `rejected: HashMap<String, i64>`, `const STALE_PROBE_BYTES: u64 = 1 << 20`, `fn newest(&SessionFiles) -> i64` y `fn try_add_waiting(&mut self, files, now)`: memo, alta con 1 MiB, se queda solo con `wait`. Si no, `sessions.remove` (nunca se emitió), memo, y si pasa de 1024 entradas se vacía.
   - Agregar el helper `add_registry_candidates(now)`, usado en `scan` y en `apply_registry`: con `reg_in_use`, `add_session`; si no, y con `newest >= now - fm`, `try_add_waiting`.
   - En `scan`, usar `scan_recent` con el cutoff `now - max(window, fm)`. Dentro de la ventana, `add_session`; fuera, `try_add_waiting`.
   - `ensure_session` no cambia.
6. **`tests/waiting_s2.rs`:** usar los helpers de `waiting.rs` (copiarlos), `filetime` para retrasar mtimes y `tick(now + X)` para el tiempo sintético. Tests:
   - `finished_kept_beyond_window`: ventana 30, `tick(+45 min)` y sigue «Terminó».
   - `finished_expires_to_idle`: `finishedMaxMinutes` 60 y ventana 120. Con `tick(+59 min)`, «Terminó»; con `tick(+61 min)`, `wait` `None` y Idle.
   - `expired_finished_then_window_hides`: ventana 30, `tick(+61 min)` y `sessions_removed` la incluye.
   - `question_never_expires_beyond_window`: Mtime, `tick(+5 h)` con `fm` de 60 y sigue Pregunta.
   - `permission_kept_with_registry_waiting`.
   - `kept_beyond_window_has_no_past_deadline`: Mtime y Registry. Después de `tick`, todo plazo es mayor que `now`, y el de «Terminó» es igual a `since + fm`.
   - `detail_questions_parsed`: 2 preguntas, una `multiSelect`, con la forma JSON del paso 2.
   - `detail_full_command_and_truncation`: 300 caracteres exactos, y 40000 que da 32768 con `truncated`.
   - `detail_malformed_questions_is_none`: «Pregunta» con `wait_detail` `None` y sin pánico.
   - `detail_cleared_on_answer`.
   - `stale_waiting_discovered_on_start`: mtime de 45 min, Mtime y Registry `idle`, con `initial_scan` mostrando «Terminó». Una sesión quieta sin espera y una de 5 h no aparecen. Un `poll(+16 s)` no da delta.
7. **`src-tauri`:**
   - En `Cargo.toml`, agregar `[target.'cfg(windows)'.dependencies] windows-sys = { version = "0.59", features = ["Win32_Foundation", "Win32_UI_WindowsAndMessaging", "Win32_System_Threading"] }`.
   - `focus.rs`: `#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)] #[serde(rename_all = "camelCase")] pub enum FocusResult { Focused, Refused, NotFound }` y `pub fn focus_claude() -> FocusResult`, con el algoritmo de Design decisions. En otras plataformas devuelve `NotFound`. Nunca toca archivos ni red.
   - `commands.rs`: `#[tauri::command] pub fn focus_claude() -> FocusResult`, que loguea `focus_claude <result>` sin títulos, y `get_finished_max_minutes(state) -> u32`. `AppState` suma `finished_max_minutes`.
   - `lib.rs`: `mod focus;`, agregar los dos comandos al `generate_handler!` e inicializar `AppState` con `cfg.finished_max_minutes`.
8. **`types.ts` e `ipc.ts`:**
   - `types.ts`: agregar `OptionView`, `QuestionView`, `WaitDetail = {kind:"questions"; questions: QuestionView[]} | {kind:"tool"; tool: string; command: string|null; target: string|null; truncated: boolean}` y `waitDetail: WaitDetail | null` en `SessionView`.
   - `ipc.ts`: `focusClaude(): Promise<"focused"|"refused"|"notFound">` y `getFinishedMaxMinutes(): Promise<number>`.
9. **`panel.ts`:**
   - `PanelHandlers` suma `onGoClaude(id)` y `onTimeline(id)`. Agregar `hasTab(key)`, `setFinishedLimit(min)` y `showBanner(id, result)`.
   - La firma incluye el id expandido, `JSON.stringify(waitDetail)`, el aviso y el límite.
   - El foco se restaura por `[data-fid]`: `head:<id>` en el encabezado (que conserva `data-id`), `claude:<id>`, `timeline:<id>`, `cmd:<id>` y `banner-ok`.
   - El encabezado lleva `aria-expanded`. El cuerpo `div.wbody` sigue Design decisions y Microcopy:
     - **Pregunta:** por cada pregunta, `p.wq` y la etiqueta «selección múltiple» si corresponde, y `ol.wopts` con «label — description». Si no hay detalle: «No pude leer esta pregunta desde acá: mirala en Claude.».
     - **Permiso:** «Pide permiso para usar **{tool}**:» y `pre.wcmd[tabindex=0][aria-label="Comando completo"]` con el `command` o el `target`. Si tiene más de 120 caracteres, «Ves el comando completo (N caracteres). Recorrelo hasta el final antes de decidir.». Si `truncated`, el texto de AC95. Si no hay detalle: «Pide permiso para usar una herramienta. El detalle lo ves en Claude.».
     - **Pregunta y Permiso:** `span.wtag` «Solo lectura», un `p.wreason` con la frase de Design decisions y el botón «Ir a Claude».
     - **Terminó:** los textos de AC92, «Ver qué pasó» solo si `hasTab("sesion")`, e «Ir a Claude».
   - Aviso: `div.pbanner[role=status]` arriba de «Te esperan», con «Abrí Claude: {título} te espera.». Si es `refused`: «Windows no me dejó traer la ventana al frente. No es un error: buscala en la barra de tareas.». Si es `notFound`: «No encontré la ventana de la app de Claude. No es un error: abrila desde el menú Inicio.». Lleva el botón «Entendido», que se lleva el foco y se cierra al tocarlo o cuando la sesión deja de esperar.
10. **`pills.ts`:** una clase `WaitPills(root, onClick)` con `update(waiting, selectedId)`.
    - Botones `button.wait-pill.<reason>[data-id][data-fid="pill:<id>"]`, con aria-label «{Motivo}: {título} te espera» y el contenido: ícono con `aria-hidden`, «{Motivo} · {título} · » y `timeEl`.
    - `root.hidden` cuando no hay píldoras.
    - Se saltea el redibujo si la firma no cambió, y el foco se restaura por `data-fid`.
11. **`index.html` y `styles.css`:**
    - `index.html`: dentro de `#stage`, después de `#sign`, `<div id="wait-pills" role="group" aria-label="Otras sesiones que te esperan" hidden></div>`.
    - `styles.css`, `#wait-pills`: `position:absolute`, `left:12px`, `top:44px`, `right:200px`, flex con wrap, `gap:6px`, `z-index:4` y `pointer-events:none`.
    - `.wait-pill`: placa opaca como `.wait-marker` (fondo `#fff`, texto `#1b1f27`, `box-shadow 0 0 0 2px #11141a`), `pointer-events:auto`, 28 px de alto como mínimo, `max-width:320px` y elipsis.
    - Además: `.wbody`, `.wq`, `.wopts`, `.wtag`, `.wcmd` (`max-height:160px`, `overflow:auto`, `pre-wrap`, `break-all` y monoespaciada), `.wreason`, `.whint`, `.wrow`, `.wbtn` (32 px como mínimo, más `.primary`) y `.pbanner` (borde `#f2c94c`). Sin animaciones.
12. **`main.ts`:**
    - `const pills = new WaitPills($("wait-pills"), (id) => { selectBuilding(id); panel.render(); if (!panel.collapsed) panel.focusWait(id); })`.
    - `refreshWaits()` suma `pills.update(store.waiting(), store.selectedId)`.
    - Handlers del panel: `onGoClaude: async (id) => { const r = await focusClaude().catch(() => "refused"); if (r !== "focused") panel.showBanner(id, r); }` y `onTimeline: (id) => { selectBuilding(id); panel.openTab("sesion"); }`.
    - En `start()`, `panel.setFinishedLimit(await getFinishedMaxMinutes().catch(() => 240))`.
13. **`simulate.mjs`:**
    - Los builders aceptan `at` (ms) opcional; por defecto es ahora, así que los escenarios existentes no cambian.
    - `makeSession` acepta `{ pid, registry: status|false }` y guarda `s.pid`. `setRegistry` usa `s.pid`.
    - `askQuestions(id, questions, ageSec)` generaliza `askQuestion`, que queda igual.
    - En `waiting`, C usa un hijo `spawn(process.execPath, ["-e", "setInterval(()=>{},1<<30)"], {stdio:"ignore"})` como pid del registro. Imprime `C_PID <pid>`, y el `exit` mata al hijo. Después de `B answered`, imprime `CHECK AC6 Stop-Process -Id <pid>`.
    - Escenario nuevo `waiting-finished`, con opciones `--reason finished|question|permission` (`finished` por defecto), `--age <s>` (0), `--reply-after <s>`, `--no-registry`, `--distractors` y `--seconds` (4000).
      - C se escribe de una vez, con horas de `now - age`. Después se hace `fs.utimesSync` del transcript si `age > 0`, y recién después el registro: `idle`, o `waiting` en `permission`.
      - Imprime `READY`, `T0` (el inicio de la espera) y `CHECK AC54 45min` y `61min` cuando el reloj de la espera llega a 2700 y 3660 s (o enseguida, si ya pasó).
      - `--reply-after` resuelve según el motivo: un `userPrompt` para `finished`, `answer` para `question` y `toolResult` para `permission`. El registro pasa a `busy` y se imprime `WRITE … C replied`.
      - `--distractors` agrega D (fin de turno y mtime de hace 5 h) y E (último `userPrompt` y mtime de hace 45 min), los dos con el registro en `idle`.
    - Escenario nuevo `waiting-readonly`:
      - Q1 con la pregunta de 3 opciones.
      - Q2 con 2 preguntas: una única de 3 opciones y una `multiSelect` de 4.
      - P con un Bash pendiente de `--command-length` (320 por defecto), con un principio y un final distintos (`echo START …` y `… echo END-<n>`).
      - Con `--malformed`, Q3 con `questions: "oops"`.
      - Todos con el registro en `waiting`. Imprime `CMD_LEN <n>` y espera `--seconds` (600).
    - Actualizar el texto de uso.
14. **`README.md`:**
    - Línea 55: agregar `waiting-finished|waiting-readonly`.
    - Tabla de config: agregar la fila `finishedMaxMinutes` (`240`; una espera «Terminó» sale de la lista después de este tiempo) y sumar a `activeWindowMinutes` que una sesión que espera se muestra aunque supere la ventana.
    - Data access: una viñeta sobre «Ir a Claude» (activa la ventana existente de la app de escritorio con APIs de ventanas de Windows; no lanza nada, no lee ni escribe archivos y no usa red).
15. **Verificar:** correr `cargo test -p office-core`, `npm --prefix ui run build` y `cargo build -p agent-office`. Después, AC6, AC50, AC54, AC56, AC58 y AC86 a AC95 con P.

## Open questions and assumptions
- **AC58 depende de S4:** «Ver qué pasó» necesita la línea de tiempo. Recomiendo marcar AC58 en `slices.md` como S2 (parcial) + S4. S2 deja el handler conectado.
- **Microcopy nuevo** (no está en `flows.md`): el motivo de solo lectura sin la oración de Opciones, el aviso de `notFound`, el de una pregunta ilegible, el del permiso sin detalle y el del comando recortado. Se pueden ajustar sin cambiar el diseño.
- Supuesto: la app de escritorio es un proceso `Claude.exe` con una ventana Electron (`Chrome_WidgetWin_1`). AC50 lo confirma en la máquina del usuario con `Get-Process`.
- Supuesto: una Pregunta más vieja que `finishedMaxMinutes` no se redescubre al reiniciar la app (las que ya están a la vista siguen sin límite).
- Supuesto: `finishedMaxMinutes` es una clave nueva de `config.json` (1 a 10080 min) y no se muestra en Opciones hasta S8.

## Memory
- Decisión para registrar al cerrar la corrida: «Ir a Claude» activa la ventana existente de Claude por Win32 (`EnumWindows` filtrando `Claude.exe` y `Chrome_WidgetWin_1`, más `SetForegroundWindow`), sin deep link, sin lanzar procesos y sin red. Si falla, el aviso «Abrí Claude».
- Decisión para registrar (podría ir como ADR nuevo que extienda 0007): toda espera mantiene la sesión visible más allá de `activeWindowMinutes`. «Terminó» vence a los `finishedMaxMinutes` (240). Las candidatas fuera de la ventana se descubren con un tail de 1 MiB y un memo por mtime. El detalle viaja en `SessionView.waitDetail`.
- Lección vista al planificar: en este repo, los tests construyen literal `WaitInfo` y `LineEvent::ToolUse`. Para no tocar tests existentes, lo nuevo va en campos o variantes aparte.
