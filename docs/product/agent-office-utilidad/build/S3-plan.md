<!-- software-team plan -->
# S3: Notificaciones de Windows

## Handoff
### Goal
Cuando una sesión pasa a esperarte por un motivo prendido y la ventana de Agent Office no tiene el foco (minimizada, al costado o tapada), Windows muestra una notificación con el título de la sesión y el motivo, sin contenido. Una ráfaga se agrupa en una sola, y un aviso nunca se repite mientras la espera sigue. Un clic restaura la app en la pestaña Ahora, con la sesión seleccionada si el Paso 0C pasa. Si Windows bloquea los avisos, la app sigue igual y deja una advertencia. Prioridad del usuario: que funcione, sin pulido visual.
### Context
- `build/slices.md`: S3, Common constraints, Common context y Decisiones del usuario. `spec.md`: US2, A4, A5, R2, R5, R10, Constraints («Cuándo notificar», Legal y privacidad, Ubicación), Out of scope 1, 2 y 11, y el Paso 0C del Build handoff.
- `ux/flows.md`: F2 (pasos 1 a 3, E1, E1b, E2, E3, E4 y E5) y Microcopy («Notificaciones de Windows»). `ux/prototype.html`: `ask`, `wantNotify`, `flush` y `deliver` (líneas 497 a 523).
- S1 y S2 (done): `SessionView.wait {reason, since}`, `Session::wait(now, fm)` y `Office::last_now` en `office.rs`; panel con `focusWait`, `openTab` y `setCollapsed`; `apply_minimized` y el vigía de restauración en `src-tauri/src/lib.rs`; `focus.rs` con su trait y su falso. ADR 0001 (sin plugins de Tauri), 0003, 0007, 0009 y 0010.
- `src-tauri/src/worker.rs`: computa deltas aunque la ventana esté oculta (solo deja de emitirlos), así que la detección sigue funcionando minimizada. `logging.rs`: log de depuración solo con `AGENT_OFFICE_LOG=debug`.
- `Session::title()` cae al último prompt (40 caracteres) cuando no hay nombre del registro, título propio ni nombre de agente. Ese texto no puede ir en un aviso (A5, Legal y privacidad).
- Externo:
  - el instalador NSIS de Tauri crea el acceso directo del menú Inicio con AppUserModelID = `identifier` ([shortcuts.nsh](https://raw.githubusercontent.com/tauri-apps/tauri/dev/crates/tauri-bundler/src/bundle/windows/nsis/includes/shortcuts.nsh), [shell.nsh](https://raw.githubusercontent.com/tauri-apps/tauri/dev/crates/tauri-bundler/src/bundle/windows/nsis/includes/shell.nsh));
  - la carpeta de instalación por usuario es `$LOCALAPPDATA\${PRODUCTNAME}` y la clave de desinstalación se nombra por `productName`; el Restart Manager solo cierra procesos que tienen abierto el exe de esa ruta ([installer.nsi](https://raw.githubusercontent.com/tauri-apps/tauri/dev/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi), [process.nsh](https://raw.githubusercontent.com/tauri-apps/tauri/dev/crates/tauri-bundler/src/bundle/windows/nsis/includes/process.nsh));
  - una app de escritorio sin activador COM tiene que suscribirse a `ToastNotification.Activated` para recibir el clic, y Microsoft no garantiza la activación desde el centro de notificaciones ([quickstart](https://learn.microsoft.com/en-ie/windows/win32/shell/quickstart-sending-desktop-toast), [activación desde apps de escritorio](https://learn.microsoft.com/pl-pl/windows/uwp/design/shell/tiles-and-notifications/toast-desktop-apps));
  - `tauri-plugin-notification` 2.6.0 (oct. 2026) suma el clic en escritorio y dice que en Windows solo funciona con la app instalada ([changelog](https://v2.tauri.app/release/notification/all-versions/), [plugin](https://v2.tauri.app/es/plugin/notification/)).
### Constraints
- Las Common constraints de `slices.md` (verbatim del spec), sobre todo estas: ADR 0001 a 0010, cero tokens, cero red, solo lectura sobre `~/.claude` y texto nuevo en castellano rioplatense con voseo.
- Avisos: «se notifica siempre que la ventana no tenga el foco»; «Pregunta» y «Terminó» apagados por defecto, «Permiso» prendido (A4); solo título y motivo, nunca preguntas, rutas, comandos ni prompts (A5).
- ADR 0003: la política (qué espera avisar, agrupar, no repetir y los textos) vive en `office-core`, pura y testeable. El host solo pregunta el foco y muestra el toast.
- Sin plugins de Tauri (ADR 0001) y sin crates nuevos en `Cargo.lock`. `src-tauri` suma `windows` 0.62, que ya está en el lock (lo usan tao y wry), solo con features. `ui/package.json`, `crates/office-core/Cargo.toml`, `tauri.conf.json` y `capabilities/default.json` no cambian.
- Archivos compartidos con Codex (`config.rs`, `src-tauri/src/lib.rs`, `ui/src/ipc.ts`, `ui/src/main.ts`): solo cambios aditivos y mínimos (un campo, una línea `mod`, una función nueva y un handler). `commands.rs` no cambia.
- Las pruebas con build instalado nunca desinstalan ni pisan el Agent Office del usuario (`%LOCALAPPDATA%\Agent Office`, `dev.agent-office.app`) ni cierran sus procesos. Se usan instalaciones paralelas con otro `productName` e `identifier`, otro `CARGO_TARGET_DIR`, y se desinstalan al final.
- Hay que conservar los IDs AC7 a AC11 con sus etiquetas. Los criterios propios van desde AC101. Los tests existentes no se modifican.
### Files to touch
- `crates/office-core/src/config.rs` (modify): agrega `NotifyConfig` y el campo `notify` (aditivo, al final).
- `crates/office-core/src/notify.rs` (create): `WaitEntry`, `ToastText`, `Notifier` (agrupar, no repetir, foco) y los textos.
- `crates/office-core/src/lib.rs` (modify): `pub mod notify;`.
- `crates/office-core/src/office.rs` (modify): `Office::current_waits()` y `Session::notify_title()`.
- `crates/office-core/tests/notify.rs` (create): tests del notificador y de `current_waits`.
- `src-tauri/Cargo.toml` (modify): `windows` 0.62 para Windows, con features de WinRT.
- `src-tauri/src/toast.rs` (create): hilo de toasts WinRT, `ToastApi` con su falso, foco de la ventana y clic.
- `src-tauri/src/worker.rs` (modify): conecta `Notifier` y `Toasts` al bucle.
- `src-tauri/src/lib.rs` (modify): solo `mod toast;`.
- `ui/src/ipc.ts` (modify): `onNotifyClick()`.
- `ui/src/main.ts` (modify): handler del clic (recargar, abrir Ahora y seleccionar).
- `scripts/simulate.mjs` (modify): escenarios `waiting-permission` y `waiting-burst`.
- `README.md` (modify): privacidad, configuración `notify`, build instalado y escenarios.
### Out of scope
- S4: las líneas del log de uso («notificación emitida», clic). En S3 la marca es la línea `notify shown` del log de depuración.
- S6: alerta de umbral. S8: tarjeta «Avisos de Windows» en Opciones y la nota «Windows no entregó el último aviso».
- S13: AC10 (c), porque el control todavía no existe.
- Activador COM (clic con la app cerrada), instancia única, sacar del centro de notificaciones los avisos de esperas ya resueltas, reemplazar un aviso ya mostrado, sonido propio (Out of scope 11) y el texto «sin foco» de la barra de título.
- Bandeja y arranque con Windows (Out of scope 1). Las historias de Later y el Out of scope del spec.
### Acceptance criteria
Preparación:
- **P (dev):** desde `C:\dev\agent-office`, `$tmp = New-Item -ItemType Directory (Join-Path $env:TEMP "ao-s3-$([guid]::NewGuid())")`, `$env:AGENT_OFFICE_CLAUDE_DIR = $tmp`, `$env:AGENT_OFFICE_LOG = "debug"` y `npm --prefix ui run tauri dev`. Cada corrida, en un `$tmp` nuevo. En dev, los toasts salen a nombre de «Windows PowerShell».
- **I (instalada en paralelo, «Agent Office S3»):**
  - Escribir `$conf = "$env:TEMP\ao-s3.conf.json"` con `{"productName":"Agent Office S3","identifier":"dev.agent-office.s3test"}`.
  - Con `$env:CARGO_TARGET_DIR = "$env:TEMP\ao-s3-target"`, correr `npx --prefix ui tauri build --config $conf` y después `& "$env:TEMP\ao-s3-target\release\bundle\nsis\Agent Office S3_0.1.0_x64-setup.exe" /S`.
  - Arrancar con las variables de P: `Start-Process (Get-ChildItem "$env:LOCALAPPDATA\Agent Office S3\*.exe" | ? Name -ne 'uninstall.exe').FullName`.
  - El `CARGO_TARGET_DIR` aparte evita pisar el exe del repo que está corriendo.
- **Config:** antes de escribir `%APPDATA%\agent-office\config.json`, copiarlo a `$tmp\config.bak`, y restaurarlo al final. La instalación del usuario lo lee solo al arrancar.
- **Log:** `$log = "$env:LOCALAPPDATA\agent-office\agent-office.log"`. Anotar `$off = (Get-Item $log).Length` al empezar y leer solo lo que sigue. «N avisos» = N líneas `notify shown` nuevas.
- **Historial** (Windows PowerShell 5.1), solo como verificación extra; si falla, alcanza con el log y la vista del centro de notificaciones:

  ```powershell
  powershell.exe -NoProfile -Command "[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]; [Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('dev.agent-office.s3test') | % { $_.Content.GetXml() }"
  ```

- **Ventana de prueba:** se busca por clase «Tauri Window» **y** por el PID de la instancia de prueba, porque hay otros Agent Office abiertos (lección de S2). Minimizar es `ShowWindow(h, 6)` y enfocar es `SetForegroundWindow(h)`, desde PowerShell con `Add-Type` sobre `user32`.
- AC7 (US2): Una espera por permiso genera una notificación de Windows aunque la app esté minimizada. Check: minimizar Agent Office, correr el escenario `waiting-permission` (la sesión B queda con una herramienta pendiente de permiso, que no es `AskUserQuestion`, y el registro en `waiting`) y comparar la hora de escritura que imprime el simulador con la hora del aviso en el log de US7. Pass: aparece una notificación por B con el título de la sesión y el motivo («Permiso»), en 5 s o menos, sin el texto de la herramienta, rutas ni comandos. El panel lista B con el motivo «Permiso». Concreto: con I, minimizar y correr `node scripts/simulate.mjs --root $tmp --scenario waiting-permission`. Hasta S4 no existe el log de US7, así que se compara el `WRITE … registry B waiting` con la hora de la línea `notify shown n=1 reason=permission sessions=<id de B>` del log de depuración (S4 lo repite con el log de uso, en AC24 (b)). El toast dice «Sim B» y «Te espera · Permiso». El Historial no contiene `SECRET-CMD-AC7`, `C:\sim`, `Bash` ni `simulated prompt`. Al restaurar, B figura con «Permiso».
- AC8 (US2): Un clic en la notificación lleva a la sesión. Check: con la app instalada (no en `tauri dev`), hacer clic en la notificación de AC7. Pass: si pasó el Paso 0C, Agent Office se restaura al frente con B seleccionada y la pestaña Ahora abierta, en 1 s o menos. Si el Paso 0C falló, se restaura al frente con la pestaña Ahora abierta y B primera en «Te esperan», en 1 s o menos. Concreto:
  - Con I, en el escenario de AC7, seleccionar A antes de minimizar (el escenario la crea para eso) y hacer clic en el banner mientras se graba a 60 fps.
  - Si la automatización no puede hacer el clic, lo hace el usuario a mano una vez, como en S2 AC100.
  - «Al frente» quiere decir que `GetForegroundWindow` es la ventana de prueba. «Seleccionada» quiere decir que `#sign` dice «Sim B» y la fila está resaltada. «Ahora» quiere decir que su pestaña tiene `aria-selected="true"`.
  - El log tiene `notify click session=<id de B>`; en la rama B del Paso 0C, `session=none`.
- AC9 (US2, borde): Se notifica salvo que la ventana tenga el foco, y sin repetir. Check: (a) con la ventana de Agent Office enfocada, correr el escenario de AC7; (b) minimizada, escenario `waiting-burst`, donde 3 sesiones entran en espera por permiso dentro de 5 s y se quedan esperando 5 min; (c) con la ventana visible al costado pero con el foco en otra app, correr el escenario de AC7; (d) con la ventana tapada por otra ventana maximizada, correr el escenario de AC7. Pass: (a) 0 notificaciones, y el panel se actualiza igual; (b) exactamente 1 notificación («3 sesiones te esperan») y ninguna más mientras sigan esperando; (c) y (d) 1 notificación cada una. Concreto, con P o con I:
  - (a) Arrancar el simulador con `Start-Process node … -NoNewWindow`, enfocar la ventana de prueba (no las DevTools) y verificar al final que `GetForegroundWindow` sigue siendo ella. Pass extra: el log tiene `notify suppressed focused n=1`.
  - (b) `--scenario waiting-burst`, con P1 a P3 a t0, t0+1,25 s y t0+2,5 s, y A trabajando con un delta cada 1,5 s durante los 5 min. Pass extra: una sola línea `notify shown n=3`, el toast dice «Agent Office» y «3 sesiones te esperan», y en el `CHECK AC9b end` sigue habiendo una sola.
  - (c) La ventana restaurada en la mitad izquierda, con el Bloc de notas enfocado al lado.
  - (d) El Bloc de notas maximizado encima, con la ventana de prueba sin minimizar (`IsIconic` 0).
- AC10 (US2, borde): Los motivos que ya avisa la app de escritorio vienen apagados y se pueden prender. Check: (a) con la configuración por defecto, minimizar la app y correr el escenario de AC1; (b) prender en la configuración las notificaciones por «Pregunta», reiniciar y repetir; (c) solo si el Paso 0B (B1) mostró que Claude no avisa mientras el hook retiene la pregunta: con la configuración por defecto y el control activo, minimizar y provocar una pregunta. Pass: (a) 0 notificaciones, y B (Pregunta) y C (Terminó) aparecen igual en «Te esperan»; (b) 1 notificación por B y ninguna por C; (c) 1 notificación por la pregunta. Al deshacer el control, «Pregunta» vuelve a quedar apagada. Concreto:
  - (a) Sin la clave `notify`, P y `--scenario waiting`, minimizado hasta el `WRITE … B answered`.
  - (b) Config `{"notify":{"question":true}}`, con el mismo escenario. Pass: una línea `notify shown n=1 reason=question sessions=<B>` y ninguna con C.
  - (c) Se corre en S13. **Estado esperado al cerrar S3: parcial** ((a) y (b)).
- AC11 (US2, borde): Si Windows bloquea las notificaciones, la app sigue funcionando. Check: desactivar las notificaciones de Agent Office en Configuración > Sistema > Notificaciones y correr el escenario de AC7 con la app minimizada. Pass: la app no se cierra ni muestra error, el panel lista B y el log tiene una sola advertencia de notificación no entregada. Concreto: con I y después de AC7 (así existe la entrada «Agent Office S3»), apagar solo esa entrada y correr AC7 en un `$tmp` nuevo. A los 30 s, el proceso sigue vivo (`Get-Process -Id`). El log nuevo tiene exactamente 1 `notify not delivered: disabled …` y 0 `notify shown`. Al restaurar, B figura con «Permiso». Al final, volver a prender la entrada.
- AC101: Los tests del core pasan. Check: `cargo test -p office-core`. Pass: sale con código 0. Pasan los tests nuevos de `tests/notify.rs` (paso 5) y, sin modificar, todos los existentes.
- AC102: El build pasa sin crates ni plugins nuevos. Check: `npm --prefix ui run build`, `cargo build -p agent-office`, `git diff Cargo.lock | Select-String '^\+name = '` y `git diff --stat -- ui/package.json crates/office-core/Cargo.toml src-tauri/tauri.conf.json src-tauri/capabilities src-tauri/src/commands.rs`. Pass: los builds salen con 0, sin `+name =` y con el diff vacío. `src-tauri/Cargo.toml` solo suma la línea de `windows` 0.62.
- AC103: La entrega se decide bien sin Windows real. Check: `npm --prefix ui run build` y `cargo test -p agent-office --lib toast`. Pass: pasan los tests del paso 7:
  - bloqueado: no llama a `show` y da `NotDelivered("disabled …")`, con una sola línea de log;
  - `show` con error: `NotDelivered("show error …")`;
  - bien: `Shown`;
  - `parse_launch` acepta `ao-session=00000000-0000-4000-8000-000000001001` y rechaza `""`, `ao-session=`, `x=1`, ids con `"`, `<`, espacio o más de 128 caracteres;
  - el XML escapa un título `<b>&"x"` (aparece como `&lt;b&gt;&amp;`).
- AC104: Los avisos y el log no llevan contenido. Check: después de AC7 y AC9, `Select-String -Path $log -Pattern 'SECRET|C:\\sim|simulated prompt|Sim B|Sim P'` sobre las líneas `notify`, y `cargo test -p office-core --test notify title_never_from_prompt`. Pass: 0 coincidencias. El test pasa: una sesión sin registro ni título, con el prompt `SECRET PROMPT XYZ`, da un `WaitEntry.title` igual al nombre del proyecto.
- AC105 (US1, US2, re-verificación de AC5): Un fin de turno con subagentes trabajando no avisa. Check: config `{"notify":{"finished":true}}`, P minimizada y `--scenario waiting-background`. Pass: 0 `notify shown` entre `main end of turn` y `main final close`, y exactamente 1 `notify shown n=1 reason=finished` en los 5 s que siguen a `main final close`.
- AC106 (borde): Las esperas que ya existían al abrir no avisan. Check: `--scenario waiting-readonly` hasta `READY`, después arrancar P o I y enseguida enfocar el Bloc de notas. Esperar 20 s. Pass: 0 `notify shown`, y Q1, Q2 y P aparecen en «Te esperan».
- AC107: El clic abre lo que corresponde en la UI. Check: con P y `--scenario waiting`, en `CHECK AC1`, seleccionar A y tocar «Ocultar». En DevTools, `await window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'office://notify-click', payload: { sessionId: X } })` con X = `'00000000-0000-4000-8000-000000001001'` (B). Después seleccionar C y repetir con `null`, y después con `'nope'`. Pass:
  - con B, en 1 s o menos el panel está abierto en Ahora, `#sign` dice «Sim B» y el foco está en la tarjeta de B;
  - con `null` y con `'nope'`, el panel está en Ahora, C sigue seleccionada y B es la primera tarjeta;
  - no hay ningún `Uncaught` en la consola.
- AC108: Avisar no gasta CPU de más. Check: en AC9 (b), después del aviso, `pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 60` con la ventana minimizada, y `cargo test -p office-core --test notify deadline_none_when_idle`. Pass: `cpuPercent` da 0,3 % o menos y el test pasa: sin lote pendiente, `deadline()` es `None`, y nunca es menor o igual al `now` de la última llamada.
- AC109: Las instalaciones de prueba no tocan la del usuario. Check: antes de I y del Paso 0C, guardar `Get-Process agent-office | select Id,Path`, el `Get-FileHash` de los `.exe` de `%LOCALAPPDATA%\Agent Office\` y el de `config.json`. Al final, desinstalar con `& "$env:LOCALAPPDATA\Agent Office S3\uninstall.exe" /S` y borrar `%LOCALAPPDATA%\dev.agent-office.s3test`, `$env:TEMP\ao-s3-target` y `$conf`. Pass:
  - los PID y hashes del usuario son los mismos;
  - el `config.json` es igual al original;
  - no existen `%LOCALAPPDATA%\Agent Office S3`, `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Agent Office S3` ni los accesos directos `Agent Office S3.lnk` del menú Inicio y del escritorio.
- AC110: El README dice la verdad sobre los avisos. Check: leer `README.md`. Pass:
  - `## Data access and privacy` dice qué muestran (título y motivo, o el proyecto si la sesión no tiene título; nunca preguntas, rutas, comandos ni prompts), cuándo (sin foco: minimizada, al costado o tapada), que Windows los guarda en su centro de notificaciones, que usan la API de Windows sin plugin y sin red, que con la ventana cerrada no hay avisos (R2) y que No molestar puede silenciarlos (R5);
  - la tabla de config tiene la fila `notify` con sus tres motivos y sus valores por defecto;
  - Build and run dice que los avisos necesitan la app instalada;
  - la lista de escenarios suma `waiting-permission|waiting-burst`.

## Design decisions and trade-offs
- **Vía: toasts WinRT directos desde el host** (`windows` 0.62: `ToastNotificationManager::CreateToastNotifierWithId`, `ToastNotification`, `Activated`, `Failed` y `ToastNotifier::Setting`). Descartados:
  - `tauri-plugin-notification`: contradice ADR 0001 (sin plugins), suma crates y no expone si Windows bloqueó el aviso (AC11).
  - Activador COM: exige registrar un CLSID en el instalador y un servidor COM. Solo sirve para el clic con la app cerrada, que queda fuera de alcance.
  - PowerShell o BurntToast: lanzan procesos y no devuelven el clic.
- **AUMID:** en release, `app.config().identifier`, que es el que el instalador pone en el acceso directo (`dev.agent-office.app`; en las pruebas, el de la instalación paralela). En debug (`tauri dev`), el AUMID de Windows PowerShell, `{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe`, que es lo mismo que hace el plugin oficial, para que en desarrollo se vean. Un exe de release sin instalar puede no mostrar nada: lo dice el README.
- **Clic:** el toast lleva `launch="ao-session=<id>"`. `Activated` corre en un hilo del pool y hace esto: loguea, `unminimize` + `show` + `set_focus` de la ventana `main`, `apply_minimized(false)` (sin esperar al vigía de 1 Hz) y emite `office://notify-click {sessionId}`. La UI recarga el snapshot y después selecciona y enfoca la tarjeta, o solo abre Ahora. El plan B del Paso 0C es el mismo código con `sessionId = null`, así que el resultado del Paso 0C no cambia el diseño, solo qué rama de AC8 se exige.
- **Política en el core (`Notifier`), con el foco como entrada:**
  - **Agrupación:** la primera espera nueva y avisable abre un lote de `BATCH_MS = 3500` ms. Al vencer, si sigue alguna en espera, sale un solo toast:
    - 1 sesión: título = `WaitEntry.title` (como mucho 80 caracteres, con «…») y cuerpo «Te espera · {Pregunta|Permiso|Terminó}»;
    - 2 o más: «Agent Office» y «{n} sesiones te esperan», con `launch` = la que más espera (F2 E2).
  - **Trade-off de 3,5 s:** con la detección (unos 100 ms) queda en unos 3,6 s, dentro de los 5 s de AC7, y agrupa ráfagas de hasta unos 3,4 s. Una ráfaga más larga da 2 avisos (ver Risks).
  - **Sin repetir:** `seen: id → (reason, gone_at)`. Una espera ya vista no vuelve a avisar mientras siga con el mismo motivo. Si desaparece menos de `SEEN_GRACE_MS = 10000` y vuelve, es un parpadeo y no avisa. Si vuelve después de ese tiempo, o con otro motivo, es nueva.
    - Cambio del 27/12/2026: dentro de esos 10 s, una espera por otra llamada pendiente (`WaitEntry.calls`: no queda pendiente ninguna de las que había al avisar; en «Terminó», otro final de turno) también es nueva. No avisa al instante: avisa si sigue esperando cuando se cumplen los 10 s de la anterior, para no mandar un aviso por cada permiso que se aprueba seguido en la terminal. Un id que aparece después en la misma espera no la convierte en otra.
  - **Foco:** se consulta al vencer el lote. Si la ventana tiene el foco, el lote se descarta (`notify suppressed focused n=k`) y queda como visto: con el foco alcanza con el panel. Se descartó consultarlo al detectar, porque el usuario puede minimizar dentro del lote.
  - **Arranque:** `seed` marca como vistas las esperas de `initial_scan`, para que no salga una ráfaga al abrir (AC106).
  - **Motivos:** `NotifyConfig {permission: true, question: false, finished: false}` (A4). Las vistas se registran con cualquier motivo, así que prender uno no avisa esperas viejas. S13 agrega la excepción de AC10 (c) con un `set_reasons`.
- **Foco = `GetForegroundWindow() == hwnd de main` y `IsIconic == 0`.** Es más confiable que los eventos `Focused` de tao. Las DevTools enfocadas cuentan como «sin foco», y los checks lo aclaran.
- **Título seguro:** `Session::notify_title()` usa nombre del registro > título propio > nombre del agente > proyecto, y nunca `last_prompt`. Viaja en `WaitEntry`, sin tocar `SessionView`.
- **Bloqueo y fallas (AC11):** antes de `Show`, si `Setting()` no es `Enabled`, no se muestra y se loguea `notify not delivered: disabled <Setting>`. Si `Show` falla, `show error <hr>`. Si `Failed` llega después de un `Show` bien hecho, `failed <hr>`. Hay una sola línea por toast, en cualquier camino. Si `Setting()` da error, se intenta mostrar igual.
- **Hilo propio de toasts:** `CoInitializeEx(MTA)`, dueño del `ToastNotifier` y de los últimos 16 `ToastNotification`, para que `Activated` siga vivo. Recibe `ToastText` por `mpsc`. El worker nunca bloquea en WinRT.
- **Sin comando nuevo:** el clic llega a la UI como evento, ya permitido por `core:event:default`. `commands.rs` y las capabilities no cambian.

## Risks and edge cases
- **Paso 0C:** sin activador COM, el clic desde el centro de notificaciones puede no llegar, o Windows puede abrir una segunda instancia desde el acceso directo. El Paso 0C lo mide (C5 y C7). Si el banner del caso C3 no llega, o abre otra instancia, se frena (paso 0).
- **Al frente:** Windows puede no darle el primer plano a la app al hacer clic (ADR 0009). AC8 lo mide. Si se restaura pero no queda al frente, se consulta al usuario.
- **Ráfaga de más de 3,4 s:** sale un segundo aviso para las que llegan tarde. Subir `BATCH_MS` choca con AC7. La alternativa (reemplazar el toast por Tag y Group con `SuppressPopup`) queda como Open question.
- **`Setting()` en apps sin paquete:** si no refleja el interruptor de Configuración, AC11 no puede detectar el bloqueo. El Paso 0C (C6) lo verifica antes de construir.
- **Avisos viejos:** quedan en el centro de notificaciones aunque la espera ya se resolvió (fuera de alcance). Con la app cerrada, el clic no hace nada o abre la app (C7).
- **Varias instancias:** la del usuario y el exe del repo no tienen código de avisos ni log (salvo que tengan `AGENT_OFFICE_LOG`). Por eso los checks leen el log desde `$off`.
- **No molestar (R5):** silencia el banner, pero el aviso queda en el historial, `Setting()` sigue `Enabled` y no es una falla.
- **Permiso con `since` que cambia** (respaldo `reg.updated_at`): no avisa de nuevo, porque la clave es `(id, motivo)` continuo.
- **Worker:** `deadline()` es `None` sin lote y se limpia en `flush`, así que no hay giro de 1 ms (lección de S1). `observe` es O(sesiones) y se llama solo cuando el worker ya trabaja.
- **Merge con Codex:** el campo nuevo de `Config` va al final del struct y del `Default`. Si S11 también agrega campos ahí, el conflicto es de líneas vecinas.

## Ordered steps
0. **Paso 0C (tester, antes de cualquier paso del engineer; unos 45 min con el build).** Es un probe descartable en un worktree temporal que nunca se commitea. Lo que se instala:
   - `%LOCALAPPDATA%\Agent Office 0C\` (exe y `uninstall.exe`);
   - los accesos directos `Agent Office 0C.lnk` del menú Inicio (AUMID `dev.agent-office.paso0c`) y del escritorio;
   - la clave `HKCU\…\Uninstall\Agent Office 0C`;
   - y, al usarlo, `%LOCALAPPDATA%\dev.agent-office.paso0c\` (WebView2) y `HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\dev.agent-office.paso0c`.

   Pasos:
   - **C0, seguridad:** igual que la primera parte de AC109 (PIDs y hashes del usuario). Verificar que `%LOCALAPPDATA%\Agent Office 0C` no existe.
   - **C1, probe:**
     - `git -C C:\dev\agent-office worktree add --detach "$env:TEMP\ao-0c" HEAD` y `npm ci --prefix "$env:TEMP\ao-0c\ui"`.
     - En el worktree, la dependencia `windows` del paso 6 y `src-tauri/src/probe0c.rs`. Si `AO_PASO0C=1`, un hilo hace `CoInitializeEx(MTA)` y elige el AUMID con la regla de Design decisions. Después, 6 veces, cada 45 s desde los 20 s, crea un toast con `launch="ao-session=probe-0c-<i>"` y los textos «Paso 0C» y «Aviso <i>: tocalo».
     - El hilo loguea con `logging::log`: `probe0c setting=<Setting>`, `probe0c shown <i>` y `probe0c failed <hr>`. En `Activated`, loguea `probe0c activated args=<Arguments>`, hace `unminimize`, `show` y `set_focus`, y 300 ms después loguea `probe0c foreground=<bool> iconic=<bool>`. Guarda los toasts en un `Vec`.
     - En `lib.rs`, `mod probe0c;` y `probe0c::start(app.handle().clone())` en `setup`.
   - **C2, build e instalación:** `$env:CARGO_TARGET_DIR = "$env:TEMP\ao-0c-target"`. Con un conf `{"productName":"Agent Office 0C","identifier":"dev.agent-office.paso0c"}`, correr `npx --prefix ui tauri build --config <conf>` dentro del worktree y después el `…\bundle\nsis\Agent Office 0C_0.1.0_x64-setup.exe /S`. Arrancarlo con `AGENT_OFFICE_LOG=debug`, `AO_PASO0C=1` y `AGENT_OFFICE_CLAUDE_DIR` apuntando a una carpeta vacía de `%TEMP%`.
   - **C3:** minimizarla y tocar el banner del aviso 1.
   - **C4:** restaurarla detrás del Bloc de notas, sin minimizar, y tocar el aviso 2.
   - **C5:** dejar vencer el banner del aviso 3 y tocarlo desde el centro (Win+N).
   - **C6:** antes del aviso 4, apagar «Agent Office 0C» en Configuración > Sistema > Notificaciones. Anotar `setting=` y verificar que no aparece ningún banner. Después, volver a prenderla.
   - **C7 (informativo):** cerrar la app y tocar un aviso que quede en el centro.
   - En cada caso, anotar la hora del clic, las líneas del log y `Get-Process agent-office | select Id,Path`, para ver si apareció una segunda instancia.

   **Pasa** si en C3 llega `args=ao-session=probe-0c-1`, `iconic=false` y `foreground=true` en 1 s o menos, sin segunda instancia. Entonces AC8 exige la rama con B seleccionada.

   **Falla (plan B del spec)** si en C3 la app se restaura al frente pero `args` llega vacío o distinto. Entonces AC8 exige la rama «Ahora abierta, B primera» y el código es el mismo.

   **Frenar y consultar al usuario** si en C3 no pasa nada, si aparece una segunda instancia o si se restaura con `foreground=false`.

   C5, C6 y C7 son informativos. Si C6 da `Enabled` con la app apagada, hay que avisar, porque AC11 queda en riesgo.

   **Limpieza:** `& "$env:LOCALAPPDATA\Agent Office 0C\uninstall.exe" /S`. Después, `Remove-Item -Recurse` de `%LOCALAPPDATA%\dev.agent-office.paso0c`, de la clave de Notifications\Settings, de `$env:TEMP\ao-0c-target` y del conf, y `git worktree remove --force "$env:TEMP\ao-0c"`. Repetir los chequeos de C0 (como AC109).

   El resultado (Pasa, Falla o Frenar, con C3 a C7) se anota en `docs/product/agent-office-utilidad/build/paso-0c.md`. Es un artefacto del tester.
1. **`config.rs`:** `#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)] #[serde(rename_all = "camelCase", default)] pub struct NotifyConfig { pub permission: bool, pub question: bool, pub finished: bool }`, con un `Default` manual (`true`, `false`, `false`) y el método `pub fn allows(&self, r: WaitReason) -> bool`. En `Config`, al final, `#[serde(default)] pub notify: NotifyConfig`, y en `Default`, `notify: NotifyConfig::default()`. Un tipo inválido invalida el archivo entero, como hoy (defaults y una advertencia).
2. **`notify.rs`:**
   - `pub struct WaitEntry { pub session_id: String, pub title: String, pub reason: WaitReason, pub since: i64 }` y `pub struct ToastText { pub title: String, pub body: String, pub launch_session: String, pub sessions: Vec<String>, pub reason: Option<WaitReason> }`. `reason` es `None` si los motivos son mixtos. Los dos derivan `Debug, Clone, PartialEq, Eq`.
   - `pub const BATCH_MS: i64 = 3_500; pub const SEEN_GRACE_MS: i64 = 10_000; pub const TITLE_MAX: usize = 80;` y `pub fn reason_label(r) -> &'static str` («Pregunta», «Permiso», «Terminó»).
   - `pub struct Notifier` con estos métodos:
     - `new(NotifyConfig)` y `seed(&mut self, &[WaitEntry])`;
     - `observe(&mut self, waits: &[WaitEntry], now: i64)`: actualiza `seen` según Design decisions, suma al lote las nuevas avisables, abre `deadline = now + BATCH_MS` si no hay una, saca del lote las que ya no esperan o dejaron de ser avisables, y si el lote queda vacío, `deadline = None`;
     - `deadline(&self) -> Option<i64>`;
     - `flush(&mut self, waits: &[WaitEntry], now: i64, focused: bool) -> Flush`, con `pub enum Flush { NotDue, Suppressed(usize), Empty, Toast(ToastText) }`: vacía el lote y la `deadline`, ordena por `since` y después por `id`, y arma el texto.
3. **`office.rs`:**
   - `fn notify_title(&self) -> String`, como `title()` pero sin la rama de `last_prompt`, que cae a `project()`.
   - `pub fn current_waits(&self) -> Vec<WaitEntry>`: recorre las sesiones con `s.wait(self.last_now, self.cfg.finished_max_ms())` en `Some`, igual que `views`.
4. **`lib.rs` del core:** `pub mod notify;`.
5. **`tests/notify.rs`:** los tests del notificador son puros, con tiempos sintéticos. Los de `current_waits` copian los helpers de `waiting.rs` (archivos en un tempdir y una `Probe` falsa).
   - `single_permission_after_batch`
   - `burst_three_one_toast` (llegadas a +0, +1250 y +2500, con `launch` = la más vieja)
   - `focused_suppresses_and_marks_seen`
   - `no_repeat_while_waiting` (200 `observe`)
   - `default_reasons_question_finished_off` y `question_enabled_notifies_only_question`
   - `answered_before_flush_drops`
   - `flicker_within_grace_no_repeat` y `rewait_after_grace_notifies`
   - `reason_change_notifies`
   - `seed_suppresses_startup`
   - `deadline_none_when_idle`
   - `title_truncated_80`
   - `title_never_from_prompt`
   - `current_waits_matches_snapshot` (los mismos ids y motivos que `snapshot()`)
   - `notify_config_defaults_and_partial` (`{"notify":{"question":true}}` da `true`, `true`, `false`, y sin la clave salen los defaults)
6. **`src-tauri/Cargo.toml`:** en `[target.'cfg(windows)'.dependencies]`, `windows = { version = "0.62", features = ["Foundation", "Data_Xml_Dom", "UI_Notifications", "Win32_System_Com"] }`. Si falta alguna feature para compilar, se suma solo esa y se anota.
7. **`toast.rs`:**
   - `pub struct Toasts`, con `start(app: AppHandle) -> Toasts`, que crea el hilo «toasts» (en otras plataformas, uno nulo), y `show(&self, t: ToastText)`.
   - `pub fn app_has_focus(app: &AppHandle) -> bool`, con la regla de Design decisions. Ante cualquier error da `false`.
   - `pub(crate) fn parse_launch(&str) -> Option<String>`: prefijo `ao-session=` y de 1 a 128 caracteres de `[A-Za-z0-9_-]`. También `launch_arg(id)`.
   - `pub(crate) trait ToastApi { fn blocked(&mut self) -> Option<String>; fn show(&mut self, t: &ToastText, launch: &str) -> Result<(), String>; }`, `pub(crate) enum Delivery { Shown, NotDelivered(String) }` y `pub(crate) fn deliver_with(api: &mut impl ToastApi, t: &ToastText) -> Delivery`.
   - Log, con líneas exactas: `notify aumid=<aumid>` al arrancar; `notify shown n=<k> reason=<permission|question|finished|mixed> sessions=<id,…>` o `notify not delivered: <motivo>`; y `notify click session=<id|none>`. Nunca títulos ni textos.
   - `imp::WinRtApi`: un `XmlDocument` con una plantilla fija (`<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>`). El `launch` va con `SetAttribute` y los textos con `CreateTextNode` + `AppendChild`, nunca concatenando. Registra `Activated` (que llama a `on_click(app, parse_launch(args))`) y `Failed`, y guarda la cola de 16 toasts.
   - `on_click`: hace lo descrito en Design decisions y emite `#[serde(rename_all = "camelCase")] struct NotifyClick { session_id: Option<String> }`.
   - Tests: un falso `FakeApi { blocked: Option<String>, fail: bool, calls: Vec<&'static str> }` con los casos de AC103, más `xml_escapes_text` (solo en Windows, sobre el armador real del XML).
8. **`worker.rs`:**
   - Después de `initial_scan`: `let mut notifier = Notifier::new(office.config().notify); notifier.seed(&office.current_waits()); let toasts = toast::Toasts::start(app.clone());`.
   - Después de cada `on_paths_changed`, `poll` y `tick`: `notifier.observe(&office.current_waits(), now)`. En el cálculo de `wake`, sumar `notifier.deadline()`.
   - Al final de cada vuelta, si `deadline <= now`, hacer `match notifier.flush(&office.current_waits(), now, toast::app_has_focus(&app))`: `Toast(t)` va a `toasts.show(t)` y `Suppressed(k)` loguea `notify suppressed focused n=k`.
   - Todo esto corre aunque `visible` sea `false`.
9. **`src-tauri/src/lib.rs`:** solo la línea `mod toast;`, junto a los otros `mod`.
10. **UI:**
    - `ipc.ts`: al final, `export function onNotifyClick(cb: (sessionId: string | null) => void): Promise<UnlistenFn>`, que escucha `office://notify-click`.
    - `main.ts`: una función nueva, `handleNotifyClick(id)`. Primero `await reloadSnapshot().catch(() => {})`. Después, si `id` está en `store.sessions`, `selectBuilding(id)` y `panel.focusWait(id)`. Si no, abre el panel si está colapsado y llama a `panel.openTab("ahora")`.
    - En `start()`, después de `onMinimized`: `await onNotifyClick((id) => void handleNotifyClick(id));`.
11. **`simulate.mjs`:**
    - `waiting-permission`: A = `makeSession(0, "A")`, que queda con el registro en `busy` y un `Read` pendiente, para tener otra sesión que seleccionar; no espera. B = `makeSession(1, "B")`. A los 3 s, B escribe `toolUse(…, "Bash", { command: "echo SECRET-CMD-AC7 > C:\\sim\\secret\\out.txt" })` y después `setRegistry(b, "waiting")`, e imprime `CHECK AC7`. Acepta `--answer-after <s>` (un `toolResult` y el registro a `busy`) y `--seconds` (600).
    - `waiting-burst`: A (índice 0) trabaja como en `waiting`. P1, P2 y P3 (índices 1 a 3) entran en permiso a t0 + k·`spread`/2 (`--spread`, 2.5 s por defecto). Imprime `T0` y espera `--seconds` (300). Después imprime `CHECK AC9b end` y sale.
    - Actualizar el texto de uso.
12. **`README.md`:** lo que pide AC110. Además, en la línea 15, «shown on screen only and never put in notifications; the app persists none of them».
13. **Verificar:** `cargo test -p office-core`, `npm --prefix ui run build`, `cargo build -p agent-office` y `cargo test -p agent-office --lib toast`. Después, AC9, AC10, AC105 a AC107 con P, y AC7, AC8, AC11, AC104, AC108 y AC109 con I.

## Open questions and assumptions
- **AC10 (c) queda para S13:** recomiendo marcar AC10 en `slices.md` como «S3 (parcial: a, b) + S13 (c)», como se hizo con AC58.
- **Ráfagas largas:** con `BATCH_MS` en 3,5 s, una ráfaga de más de unos 3,4 s da 2 avisos. Si el usuario quiere «1 aviso para cualquier ráfaga de 5 s», hace falta reemplazar el toast ya mostrado (Tag y Group con `SuppressPopup`). Sería un cambio chico en `toast.rs`, que hoy no está verificado.
- **Si el Paso 0C frena** (sin clic o con segunda instancia), las opciones son: instancia única con un mutex propio y Win32, sin plugin (recomendado); `tauri-plugin-single-instance` (choca con ADR 0001); o aceptar que el clic no restaura.
- Supuesto: las esperas que ya existen al abrir la app no avisan (AC106).
- Supuesto: sin un título seguro, el aviso usa el nombre de la carpeta del proyecto, que no es una ruta.
- Supuesto: los avisos de esperas resueltas quedan en el centro de notificaciones. Sacarlos queda para más adelante.
- Microcopy nuevo: ninguno fuera de `flows.md` («Te espera · Permiso», «Agent Office», «N sesiones te esperan»).

## Memory
- Decisión para registrar al cerrar la corrida (ADR 0011): avisos de Windows con toasts WinRT directos desde el host (`windows` 0.62, sin plugin, sin red), con AUMID = `identifier` del instalador (PowerShell en debug). La política (lote de 3,5 s, sin repetir, foco al vencer, motivos de `notify`) va en `office-core::notify`. El clic emite `office://notify-click`. Incluye el resultado del Paso 0C.
- Lección: el instalador NSIS de Tauri nombra la carpeta y la clave de desinstalación por `productName` y pone `identifier` como AUMID del acceso directo, y el Restart Manager cierra solo los procesos de su propia ruta. Con otro `productName` e `identifier` y otro `CARGO_TARGET_DIR`, se puede probar un build instalado sin tocar el del usuario. Fuente: planificación de S3 y Paso 0C.
- Lección: `Session::title()` cae al texto del último prompt, así que todo lo que sale de la ventana (avisos, logs) tiene que usar un título seguro. Fuente: planificación de S3, AC104.
