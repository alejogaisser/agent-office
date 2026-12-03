<!-- software-team plan -->
# S13: Mecanismo opt-in común y responder preguntas desde la app

## Handoff
### Goal
1. **Mecanismo opt-in común, con una sola opción (control):** aviso previo, backup propio justo antes de escribir, escritura textual mínima en `settings.json`, deshacer (byte a byte si el archivo no cambió) y deshacer en el desinstalador. Esto absorbe lo que estaba en S12.
2. **Responder preguntas desde Agent Office (US13):** hooks `command` en `PreToolUse/AskUserQuestion` (y `PermissionRequest`, que en S13 solo deja pasar), canal local en loopback y una tarjeta interactiva de dos pasos con cuenta regresiva (120 s por defecto, 15 a 600). «Contestar en Claude», el vencimiento, el canal caído y la app cerrada **sueltan el hook sin decidir**.
### Context
- Rama `functional`, HEAD `19df947`. Fuentes: `build/paso-0b.md`, `build/paso-0a.md`, `build/slices.md` (S12 a S15 y Common constraints, reglas 1 a 6 de «Configuración del usuario» y «Red»), `spec.md` (US13, US15, US16, A8, A13, A14, R7, R9, R11, AC10, AC37–AC63 y Build handoff fases 4 y 5), `ux/flows.md` (F11 a F15 y Microcopy) y `ux/prototype.html` (líneas 495 a 557, 799 a 818, 959 a 972 y 1038 a 1061).
- **Paso 0B:** el hook retiene la pregunta y **el diálogo de Claude queda trabado** hasta que el hook sale. Salir con 0 sin salida = sin decisión. La respuesta es `permissionDecision: "allow"` + `updatedInput` (input completo + `answers` {texto → label}; `multiSelect` unido por ", "). AC10 (c) no aplica. AC44 (b) se puede hacer.
- **Lo que hay:** el core deriva la espera «Pregunta» de `main.pending` (`office.rs:489`) y su detalle (`WaitDetail::Questions`). El id de sesión del core es el `session_id` del hook y `pending.id` es su `tool_use_id`. La tarjeta de solo lectura está en `panel.ts:263-317`, «Ir a Claude» en `focus.rs` y `main.ts:65`, y Opciones (S8, solo lectura, `[data-card]`) en `options.ts`. El log de uso ya acepta `act answer`. `config.json` nunca se escribe.
- **ADR:** existen 0001–0011 (0012–0014 están reservadas y sin archivo). **La enmienda de 0002 («no hooks») que pide el spec no está escrita**, así que S13 la propone como 0016. El canal va en 0015.
- **Hooks (docs oficiales):** la forma exec (`command` + `args`, sin shell) existe desde Claude Code 2.1.139. El `timeout` de `command` es de 600 s por defecto. Un hook que vence se cancela y la llamada sigue el flujo normal. Con varios hooks `PreToolUse`, gana `deny` > `defer` > `ask` > `allow`.
- **Lecciones:** un valor que se acota llega a la UI por la misma función. La lógica de Win32 va detrás de código puro con tests. La ventana se busca por la clase «Tauri Window». Los builds instalados de prueba llevan otro `productName` y otro `identifier`. Se usa un `CARGO_TARGET_DIR` propio.
### Constraints
- Common constraints de `slices.md` (verbatim del spec) y ADR 0001–0011. Cero tokens de LLM y nada de hooks `prompt` ni `agent`. Sin red fuera de loopback. Nunca abrir `*.key`. Textos nuevos en castellano rioplatense con voseo, y ningún estado transmitido solo con color.
- **Con el control apagado** (por defecto): no se escribe en `~/.claude`, no hay archivo de puerto, no hay socket escuchando y no se lanzan hooks.
- **Escritura en `settings.json`:** solo al confirmar el aviso; backup propio `settings.json.agent-office-control.bak` justo antes; inserción textual (sin reformatear ni reordenar nada del usuario); deshacer según la regla 4. Las pruebas nunca escriben el `~/.claude/settings.json` real. Usan `AGENT_OFFICE_CLAUDE_DIR` sintético o, solo en el E2E con el usuario, `AGENT_OFFICE_SETTINGS_PATH` apuntado a un proyecto descartable.
- **Carril de Codex (S18):** no se tocan `ui/src/styles.css`, `sidebar.ts`, `tooltip.ts`, `usage-panel.ts`, `flow-panel.ts`, `ui/src/scene/**` ni los tokens. En los compartidos (`src-tauri/src/lib.rs`, `worker.rs`, `ui/src/{ipc,types,main}.ts`, `scripts/simulate.mjs`) solo entran agregados. El markup nuevo usa clases semánticas genéricas que Codex mapea después (dependencia blanda, ver Risks).
- No se agregan crates, plugins ni paquetes npm. `Cargo.lock`, los `Cargo.toml`, `package.json` y `capabilities/` no cambian. `tauri.conf.json` solo suma `bundle.windows.nsis.installerHooks`.
- AC propios desde **AC150**. ADR 0015 y 0016. Los tests existentes no se modifican: los nuevos van en archivos nuevos o en módulos `#[cfg(test)]` nuevos.
### Files to touch
- `crates/office-core/src/control.rs` (create): protocolo, validación y armado de la respuesta, cliente del hook.
- `crates/office-core/src/optin.rs` (create): rutas, splice textual, backup, activar, deshacer, estado y vista previa.
- `crates/office-core/src/{lib,config,model,office}.rs` (modify): módulos, `controlTimeoutSeconds`, `SessionView.wait_tool_use_id` y `Office::pending_questions()`.
- `crates/office-core/tests/control.rs`, `crates/office-core/tests/optin.rs` (create).
- `src-tauri/src/control.rs` (create): `ControlHost`, servidor loopback, retenciones, comandos y evento.
- `src-tauri/src/lib.rs` (modify): `mod control`, `manage`, comandos, `cli_mode()` y apagado en `RunEvent::Exit`.
- `src-tauri/src/main.rs` (modify): `cli_mode()` antes de `run()`.
- `src-tauri/src/worker.rs` (modify): una llamada a `reconcile` por vuelta.
- `src-tauri/tauri.conf.json` (modify) y `src-tauri/windows/installer-hooks.nsh` (create): limpieza al desinstalar.
- `ui/src/control.ts` (create): estado del control, motivo de cada tarjeta y tarjeta interactiva.
- `ui/src/optin-dialog.ts` (create): diálogos de aviso, deshacer y «No escribí nada» con `<dialog>` nativo.
- `ui/src/{panel,options,waits,types,ipc,main}.ts` (modify).
- `scripts/simulate.mjs` (modify): escenario `control` y modo `settings-diff`.
- `README.md` (modify): sección del control y variables de prueba.
### Out of scope
- Decidir permisos desde la app (AC45, S14): en S13 el hook `PermissionRequest` sale enseguida sin decidir. La opción % real (US8: AC37–AC41 descubiertos). Las dos opciones juntas (AC52). Texto libre (US16). Estilos y tokens (S18). Re-correr AC26–AC31 con el control (S16 y S17).
### Acceptance criteria
Preparación (vale para todos):
- **P/R:** como en S8, con `$env:CARGO_TARGET_DIR="$env:TEMP\ao-s13-target"`, `$tmp` como `AGENT_OFFICE_CLAUDE_DIR` sintético, y `APPDATA`/`LOCALAPPDATA` temporales (`$ad`, `$la`). R es el build de release `--no-bundle`. `$port = "$la\agent-office\control.port"`, `$dlog` el log de depuración y `$ulog` el log de uso.
- **Hook simulado:** `node scripts/simulate.mjs --root $tmp --scenario control --step a|b [--perm] [--then-answer N] [--kill-hook]`. Lee los `args` del hook instalado en `settings.json`, lo lanza con el stdin de `PreToolUse` que mandaría Claude (mismo `session_id` y `tool_use_id` que escribe en el transcript) e imprime `WRITE ask <x> <ms>`, `HOOK-END <x> exit=<n> ms=<dur> out=<json|"">` y `EXPECT answers-<x> <json>`.
- **E2E con el usuario:** en el proyecto descartable `C:\dev\ao-s13` (con `.claude\settings.json` propio), R con `AGENT_OFFICE_SETTINGS_PATH=C:\dev\ao-s13\.claude\settings.json`, sin `AGENT_OFFICE_CLAUDE_DIR`: lee los transcripts reales en solo lectura, como en AC146. El hash de `~\.claude\settings.json` real es igual antes y después.
- **Procesos del hook:** `Get-CimInstance Win32_Process -Filter "Name='agent-office.exe'" | ? CommandLine -match '--ao-control-hook'`. **DOM:** por CDP en loopback, como en S8.

**Spec (de S13)**
- AC43 (US13): Activar avisa y solo agrega lo necesario. Check: como AC37, tocando «Activar control desde Agent Office». Pass: antes de escribir, la app explica qué hooks instala, en qué eventos, qué canal local usa y que nunca gasta tokens, y pide confirmar. Queda el backup propio del control (con un nombre distinto del backup del % real), idéntico al archivo antes de esta activación. Los hooks que el usuario ya tenía para esos eventos quedan intactos. La única diferencia en `settings.json` son los hooks con matcher para `AskUserQuestion` (en `PreToolUse`) y para `PermissionRequest`, según las partes que pasaron el Paso 0B. Son de tipo `command` o `http`, nunca `prompt` ni `agent`.
  - Concreto: `$tmp\settings.json` = fixture F1 (CRLF, sangría de 4, `model`, `env` con «ñ» y un grupo `PreToolUse` del usuario para `Bash`). En Opciones, «Activar control…»: `dialog.odialog[open]` con el foco en «Cancelar» muestra el JSON exacto de los 2 grupos, la ruta de `settings.json`, la del backup, el canal (127.0.0.1 y el archivo de puerto), el timeout, que el diálogo de Claude queda trabado mientras se retiene y «No gasta tokens.». Cancelar: el hash no cambia y no hay backup ni `control-state.json`. Confirmar: el hash del backup es igual al del original, y `simulate.mjs --scenario settings-diff --orig <copia> --new $tmp\settings.json` imprime `added=2 userHooksIntact=true outsideIdentical=true types=command`.
- AC44 (US13, responder): Una pregunta se contesta desde Agent Office. Check: en un proyecto de prueba con la opción activa, (a) Main hace una pregunta con 3 opciones; elegir la segunda y tocar «Enviar respuesta». (b) Main hace una llamada con 2 preguntas, una de elección única y otra `multiSelect`; elegir una opción en la primera y dos en la segunda, y enviar. Pass: las preguntas y sus opciones aparecen en el panel en 2 s o menos. Después de enviar, Main sigue con esas respuestas en 2 s o menos (en (b), las dos en la misma respuesta), y el transcript las muestra. La sesión sale de «Te esperan» y no queda en la app de escritorio ningún diálogo que pida acción. Si el Paso 0B mostró que el hook no puede contestar varias preguntas o `multiSelect`, en (b) la tarjeta queda en solo lectura con el motivo «Esta pregunta tiene un formato que no puedo contestar desde acá: contestala en Claude», y (a) sigue funcionando. (Esta última cláusula no aplica: el 0B pasó con (b). El motivo `format` queda solo para los casos de AC157.)
  - Concreto: con el hook simulado, `form.wform[data-control=ask]` aparece 2 s o menos después de `WRITE ask`. Al enviar, `HOOK-END` llega 2 s o menos después del clic, con `exit=0` y `out` igual a `EXPECT answers-a` (en (b), «X» y «Y, Z»). La tarjeta sale 2 s o menos después de que el simulador escribe el `tool_result`, y `$ulog` tiene `act answer s=…`. En el E2E, lo mismo con Claude real: Main sigue y el transcript tiene `answers`.
- AC46 (US13, borde): Con Agent Office cerrado, Claude funciona como sin hooks. Check: con la opción activa, cerrar Agent Office y provocar una pregunta y un permiso. Pass: el diálogo de la app de escritorio aparece y funciona, con 1 s o menos de demora extra frente a la misma prueba sin hooks.
  - Concreto: con la app cerrada (sin `$port`), `--step a` y `--perm` dan `exit=0 out=""`, con `ms` de 500 o menos y de 300 o menos. En el E2E, el usuario ve los dos diálogos al instante y los contesta.
- AC47 (US13, borde): Contestar en otro lado no deja nada colgado. Check: con la pregunta visible en Agent Office, (a) contestarla en la app de escritorio; (b) en otra corrida, tocar «Contestar en Claude» en Agent Office. Pass: (a) la pregunta desaparece de Agent Office en 2 s o menos, y 5 s después no queda vivo ningún proceso del hook. (b) El hook se libera sin decidir y la app de escritorio muestra su propio diálogo en 2 s o menos.
  - Concreto (a): mientras se retiene, en Claude no se puede contestar (Paso 0B B3), así que (a) se corre en dos variantes. (a1) Soltar con «Contestar en Claude» y `--then-answer 3`. (a2) `--kill-hook`, que cierra el proceso como una interrupción y escribe un `tool_result` interrumpido. En los dos casos la tarjeta sale en 2 s o menos y a los 5 s hay 0 procesos del hook. (b) `HOOK-END exit=0 out=""` 2 s o menos después del clic, la tarjeta pasa a «la mandaste a Claude sin decidir», hay `act goto-claude s=…` y, si no hay ventana, aparece el banner de S2. En el E2E, el diálogo de Claude se destraba.
- AC55 (US13): Ni el timeout ni un canal caído traban la sesión. Check: con el control activo, (a) Main hace una pregunta y nadie contesta durante el timeout de control (120 s por defecto, configurable entre 15 y 600 s); (b) con Agent Office abierto, cortar el canal local y provocar una pregunta; (c) volver a habilitar el canal y tocar «Reintentar canal». Pass: (a) mientras espera, la tarjeta muestra una cuenta regresiva visible, en texto, que baja hasta 0. A más tardar 2 s después del timeout, el hook se libera sin decidir, la app de escritorio muestra su diálogo y la tarjeta pasa a solo lectura con «Se venció el tiempo: contestá en Claude». (b) En 2 s o menos el hook se libera sin decidir, la app de escritorio muestra su diálogo y la tarjeta pasa a solo lectura con «El canal con Claude no responde. Contestá en Claude: tu sesión no queda trabada.» y el botón «Reintentar canal». (c) Opciones vuelve a «Activo», y la pregunta siguiente se puede contestar desde la app.
  - Concreto: (a) con `controlTimeoutSeconds: 15`, `time[data-count-until]` baja hasta «0:00» y `HOOK-END` da entre 15.000 y 17.000 ms, sin salida. En el E2E, con 120. (b) Cortar es borrar `$port`; `--step a` da `exit=0 out=""` en 500 ms o menos, la tarjeta pasa a `p.wreason[data-reason=down]` 2 s o menos después de `WRITE`, y Opciones dice «Sin respuesta». (c) «Reintentar canal» vuelve a crear `$port`, Opciones dice «Activo» y `--step b` sale interactiva.

**Spec absorbidos (con una sola opción: control)**
- AC42 (US8, borde, ahora con el control): No escribe sobre un archivo inválido o bloqueado. Check: `settings.json` con JSON roto, y en otro intento el archivo abierto en modo exclusivo por otro proceso. Pass: la app no escribe nada, explica por qué y el hash no cambia.
  - Concreto: (1) `{"a": 1,}`: el diálogo «No escribí nada» dice la línea y la columna. (2) `[IO.File]::Open($p,'Open','ReadWrite','None')` abierto durante «Activar»: «Otro programa tiene abierto settings.json…». En los dos casos el hash no cambia, no hay backup, `.tmp` ni estado, y «Reintentar» vuelve a la vista previa. Lo mismo vale para «Deshacer» (AC155).
- AC48 (US13; pasa de S14 a S13, porque deshacer es del mecanismo común): Deshacer saca los hooks. Check: con el % real apagado, tocar «Deshacer control» en los casos (a) y (b) de AC40. Pass: los hooks de la app desaparecen, los hooks propios del usuario quedan intactos, el resto del archivo queda como en AC40 (en (a), con el hash del backup del control) y, en las preguntas y permisos siguientes, no se lanza ningún proceso del hook (comprobado en la lista de procesos). Con el % real activo, el deshacer sigue la regla de AC52.
  - Concreto: (a) sin cambios: el hash es igual al del backup. (b) Con `"x": 1` agregado a mano: se quitan solo los 2 grupos, `x` queda, el grupo `Bash` del usuario queda byte a byte y la nota dice «No restauré el archivo entero». `--step a` imprime `NO-HOOK`. En el E2E, durante 10 s después de una pregunta y un permiso hay 0 procesos del hook. La cláusula «con el % real activo» no aplica (US8 descartada).
- AC51 (US8, US13; solo la parte del control): El aviso del README coincide con el de la app. Check: leer el README y el aviso que muestra la app antes de activar cada opción. Pass: el README tiene una sección de opciones opt-in que dice, para cada una, qué escribe en `settings.json`, dónde queda el backup, cómo se deshace, qué canal local usa y que con las opciones apagadas la app es de solo lectura. El aviso de la app dice lo mismo.
  - Concreto: una tabla de 5 filas (qué escribe, backup, deshacer, canal y solo lectura) con la frase del README y la del diálogo, que tienen que coincidir en los hechos (rutas, eventos, timeout, 127.0.0.1). La parte del % real queda descubierta.
- AC63 (US8, US13; con una sola opción, como prevé la fase 4 del spec): Desinstalar no deja la configuración rota. Check: con las dos opciones activas, en una copia de prueba con una `statusLine` y un hook propios del usuario, desinstalar Agent Office con su desinstalador. Después, abrir una sesión, mandar un mensaje y provocar una pregunta. Pass: el desinstalador corre el deshacer de las dos opciones con la regla de AC52. Si el archivo no cambió por fuera, el hash final es igual al original. La `statusLine` del usuario funciona. No queda ningún hook ni ninguna `statusLine` que apunte a un ejecutable de Agent Office. La pregunta aparece en la app de escritorio como sin hooks.
  - Concreto: instalación de prueba «Agent Office S13» (`identifier` `dev.agent-office.s13`, `/S`), con el control activo sobre `C:\dev\ao-s13\.claude\settings.json`, que trae una `statusLine` y un hook propios. Se desinstala con `/S` desde la misma consola (el mismo `LOCALAPPDATA`). Pass: el hash es igual al original, no queda `--ao-control-hook` en el archivo y la `statusLine` y el hook quedan byte a byte. En otra corrida con `"x":1` agregado antes, se quitan solo los grupos. En el E2E, la pregunta sale normal y hay 0 procesos del hook.

**Adelantados de S14** (S14 los repite con permisos)
- AC49 (parte del canal): mientras corre AC44, `Get-NetTCPConnection -State Listen -OwningProcess <pid>` muestra solo `127.0.0.1` y `measure-resources.ps1 -Network` da `remoteConnections` 0. Un `TcpClient` que manda `hola` y otro que manda un `ask` con un `nonce` equivocado no crean ninguna tarjeta ni retención, dejan una línea `control: bad request` cada uno en `$dlog`, y una retención de otra sesión sigue intacta.
- AC59 (preguntas): (a) con el control apagado, `--step a` y después activar: «Solo lectura: llegó antes de activar el control…». (b) Con la app cerrada, `--step a` (sale sin decidir) y después abrir: «…llegó con Agent Office cerrado…». (c) `--step b`: interactiva.
- AC60 (preguntas): las opciones de cada pregunta son un grupo de radios con el mismo `name` (o casillas si es `multiSelect`); con CDP, `ArrowDown` mueve la elección. «Enviar respuesta» está deshabilitado y la ayuda dice «Elegí…» hasta que cada pregunta tenga al menos una. Durante 10 s después de elegir, el hook sigue vivo y el hash del transcript no cambia. Al tocar, el botón dice «Enviando…».

**Propios**
- AC150: `cargo test -p office-core` sale con 0: pasan todos los existentes sin cambios y los nuevos de `tests/control.rs` y `tests/optin.rs` (paso 4).
- AC151: `cargo test -p agent-office --lib` sale con 0, con los nuevos `control_*` del paso 8.
- AC152: `npm --prefix ui run build`, `cargo build -p agent-office` y R salen con 0. `git diff 19df947 --stat` (solo los commits de S13) sobre `Cargo.lock`, los `Cargo.toml`, `ui/package.json`, `capabilities`, `styles.css`, `sidebar.ts`, `tooltip.ts`, `usage-panel.ts`, `flow-panel.ts` y `ui/src/scene` da vacío. El diff de `tauri.conf.json` es solo `installerHooks`.
- AC153: Apagado es de solo lectura. Con R, la configuración por defecto, `--scenario waiting` y 2 min de uso (incluido abrir Opciones y cancelar el aviso): el hash de todo `$tmp` es el mismo, no hay `$port` ni `control-state.json`, no hay sockets en escucha de la app y hay 0 procesos del hook. Las tarjetas de Pregunta y Permiso son las de S2, con el motivo «no habilitado» y el botón «Ir a Opciones».
- AC154: La escritura es textual y mínima. Tests de `optin` sobre 7 fixtures (sin `hooks`; `hooks` sin `PreToolUse`; `PreToolUse` con un grupo del usuario; `{}`; sin archivo; CRLF y sangría de 4; BOM UTF-8). Pass: el resultado se parsea igual que el original más los 2 grupos; los bytes de fuera de los tramos insertados quedan idénticos; se conservan el BOM y el fin de línea; y `remove_ours(install(x))` devuelve `x` byte a byte. Una raíz que no es objeto, `hooks` que no es objeto o `PreToolUse` que no es arreglo dan `Shape` sin escribir.
- AC155: Variantes de deshacer. Test y app: (a) archivo sin cambios → `Exact`, igual al backup; (b) clave agregada → `Edited`; (c) archivo reformateado como `JSON.stringify(…, null, 2)` → `Edited`, sin los grupos; (d) grupos quitados a mano → `Missing`, sin escribir, el estado borrado y la nota «Ya no estaban…»; (e) clave agregada y después quitada → `Equivalent`, con los bytes del backup (regla 4, último punto); (f) activación sin archivo previo → `Exact` borra `settings.json`; (g) archivo bloqueado → «No escribí nada» y el hash no cambia. En todos, el backup queda.
- AC156: El hook nunca traba sin la app. Midiendo con `--step a` (R): sin `$port` → 500 ms o menos; un `$port` con un puerto cerrado → 800 ms o menos; un servidor de prueba que acepta y no contesta → 1.800 ms o menos. Siempre `exit=0` y salida vacía. Un `agent_id` en el stdin (subagente) → sale enseguida sin conectar.
- AC157: La respuesta es exacta. Test: `hook_output` conserva todos los campos de `tool_input`, pisa `answers` y une `multiSelect` con ", " en el orden de las opciones. `answers_for` rechaza índices fuera de rango, 0 o 2 elegidas en elección única, y 0 en múltiple. `check_answerable` da `Format` con preguntas de texto repetido, una pregunta sin opciones o un label con coma en una `multiSelect`. En la app, esos casos dan `p.wreason[data-reason=format]` y el hook sale sin decidir en 1 s o menos.
- AC158: Las retenciones no quedan colgadas. (a) Con una retención abierta, cerrar la ventana: `HOOK-END exit=0 out=""` en 1 s o menos y `$port` borrado. (b) Una retención cuya pregunta no aparece en el core en 5 s se suelta y deja `control: hold without wait` en `$dlog`. (c) Una segunda conexión con el mismo `tool_use_id` se suelta enseguida.
- AC159: Timeout configurable con la misma regla en todos lados. `controlTimeoutSeconds` en 5, 900, `"abc"` y sin la clave da 15, 600, 120 y 120; los inválidos dejan una advertencia en `$dlog`. Opciones y el `ms` de `Hold` muestran el mismo valor (test `control_timeout_clamped`).
- AC160: Sin contenido en los logs. Después de AC44, AC47 y AC55, `Select-String -SimpleMatch` de los textos de pregunta y opción del escenario en `$ulog`, `$dlog` y `control-state.json` da 0. El 100 % de las líneas de `$ulog` cumple la `$re` de S8.
- AC161: Opciones y el pie dicen el estado. Apagado: `[data-optin=control] .otag` «Apagado» con «Activar control…». Activo: «Activo», la ruta del hook, el backup, el timeout efectivo y «Deshacer control…»; el pie dice «Opciones activas: control. Escribe en settings.json (con backup y deshacer).». Canal caído: «Sin respuesta» con «Reintentar canal». `#panel [data-card] :is(input,select,textarea,button)` sigue en 0 (la regresión de AC61 y AC143 de S8).
- AC162: El hook de permisos solo deja pasar. Con R abierto y el control activo, `--perm` da `exit=0 out=""` en 300 ms o menos, sin conectar al canal (sin línea `control:` en `$dlog`). La tarjeta de Permiso sigue en solo lectura con «…aprobar o rechazar desde acá llega en la próxima versión. Decidí en Claude.».
- AC163: La limpieza por línea de comandos es idempotente. `agent-office.exe --ao-control-cleanup` con el control activo deshace con la regla de AC155 y sale con 0. Sin nada para deshacer, sale con 0 sin escribir. Con el archivo bloqueado o roto, sale con 1 sin escribir. Nunca abre una ventana.
- AC164: S2 y S8 no cambian. `cargo test -p office-core --test waiting_s2 --test qa_s2`, AC50 con el control apagado y AC143 y AC145 de S8 pasan como antes.
- AC165 (prerrequisito del E2E): la versión de Claude Code que aparece en un transcript reciente (campo `version`, leído en solo lectura) es 2.1.139 o más, lo que garantiza la forma exec con `args`. Si no, frenar antes de activar el control en `ao-s13`.

## Design decisions and trade-offs
- **Canal: TCP en loopback (`127.0.0.1:0`), con un archivo de puerto (ADR 0015).**
  - Solo usa `std::net`: sin crates y sin código `unsafe`. Lectura y escritura simultáneas con `try_clone`, así que el host se entera al instante si el hook murió (EOF) y el hook se entera si la app se cerró.
  - El archivo de puerto (`%LOCALAPPDATA%\agent-office\control.port`, con `{v,port,pid,nonce}`) existe solo con el control activo y la app abierta. Si falta, el hook sale enseguida (AC46). La conexión tiene un tope de 300 ms porque en Windows conectar a un puerto loopback cerrado puede tardar 1 s o más.
  - El `nonce` (aleatorio de 64 bits, de `RandomState`) descarta clientes de otros usuarios. No es un token de LLM: interpreto «sin tokens» como cero tokens de modelo.
  - Descartadas:
    - **pipe con nombre:** con handles sincrónicos, Windows serializa la lectura y la escritura, así que hace falta I/O overlapped de Win32 (más `unsafe` y features nuevas de `windows-sys`);
    - **archivo con sondeo:** suma latencia, escrituras en disco y limpieza;
    - **hook `http`:** necesita un puerto fijo en `settings.json`, una conexión rechazada tarda en Windows y habría que escribir un servidor HTTP a mano;
    - **puerto fijo:** puede chocar con otro programa.
- **El hook es el mismo `agent-office.exe` en modo CLI** (`--ao-control-hook ask|perm --port-file <ruta>`), escrito en forma exec (`command` + `args`, sin shell). No depende de node ni de PowerShell, no hay comillas ni ExecutionPolicy, arranca en decenas de ms y en release, al ser de subsistema GUI, no abre consola. `main.rs` lo desvía antes de Tauri.
  - Descartados:
    - un `.ps1` de PowerShell 5.1, porque su arranque en frío (0,3 a 1,5 s) pone en riesgo AC46 y además hay que escribir el script y lidiar con la codificación;
    - un binario aparte (sidecar), porque obliga a tocar `externalBin` y el empaquetado.
- **Protocolo:** JSON por línea (tope de 256 KiB).
  - El hook manda `{"kind":"ask","v":1,"nonce","sessionId","toolUseId","questions"}`.
  - El host contesta `{"t":"hold","ms"}` enseguida y después `{"t":"answer","answers"}` o `{"t":"release"}`. También existe `ping` → `pong` para la autoprueba.
  - El hook se queda con `tool_input` y arma `updatedInput` él mismo. Valida de nuevo los labels, y cualquier error termina en salir con 0 sin salida (nunca exit 2).
  - Esperas máximas: 1.000 ms para el `hold`, el `ms` del hold + 1.500 como respaldo, y 5 s para leer el stdin.
- **Timeout:**
  - Lo impone el host, con `recv_timeout` por conexión, así que no hay sondeo.
  - El valor es `controlTimeoutSeconds` (Value tolerante, como `quotaAlertThreshold`), acotado a 15..600 por una sola función que también usa la UI.
  - En `settings.json` el `timeout` es una constante de 610 s, como red de último recurso. Así el texto insertado no depende de la configuración y cambiar el timeout no obliga a reescribir el archivo.
- **Se instalan los dos hooks ya en S13:** `PreToolUse` con matcher `AskUserQuestion`, y `PermissionRequest` con matcher `*`. Lo pide AC43 al pie de la letra (pasaron las dos partes del 0B), y así S14 no tiene que migrar `settings.json`: solo cambia el exe, porque el hook es la app. En S13, `perm` sale con 0 sin conectar. Descartado: instalar solo la pregunta, porque obligaría a desactivar y reactivar en S14 (ver Open questions).
- **Escritura textual mínima (ADR 0016):** `serde_json` aquí no tiene `preserve_order` (no hay `indexmap` en sus dependencias en `Cargo.lock`), así que reescribir un `Value` reordenaría y reformatearía todo el archivo. Por eso:
  - se inserta texto en el lugar justo (al final de `PreToolUse` y `PermissionRequest`, o creando `hooks` y el evento si no están), con el fin de línea y la sangría del archivo y el BOM intacto;
  - se valida que el resultado parseado sea el original más los 2 grupos. Si no, «No escribí nada».
  - Un grupo es propio si `args[0] == "--ao-control-hook"`, aunque cambie la ruta del exe.
- **Orden al escribir:**
  1. leer con prueba de bloqueo (`share_mode` sin exclusividad; el error 32 es `Locked`);
  2. validar y armar el resultado;
  3. backup a `…control.bak.tmp` con flush;
  4. `.tmp` de `settings.json` y `rename` (3 intentos de 100 ms);
  5. renombrar el backup a su nombre final;
  6. escribir el estado.

  Si falla el paso 4, se borran los `.tmp` y no cambió nada.
- **Estado:** `%LOCALAPPDATA%\agent-office\control-state.json` guarda la ruta de `settings.json`, la del backup, `originalAbsent`, `activatedAt`, `writtenLen` y `writtenFnv64` (FNV-1a de 64 bits, sin crates). «Activo» significa que `settings.json` tiene grupos propios. Si hay estado pero no grupos, el control queda apagado y se avisa. Si hay grupos pero no estado, el deshacer solo puede quitar.
- **Deshacer (regla 4, con una sola opción):**
  - `Exact` (la longitud y el FNV coinciden): se restauran los bytes del backup, o se borra el archivo si no existía antes.
  - Si no, `remove_ours` por tramos. Si el resultado parseado es igual al backup parseado, es `Equivalent` y se escriben los bytes del backup. Si no, es `Edited`, con la nota «No restauré el archivo entero».
  - `Missing` no escribe nada.
  - El backup nunca se borra solo; la próxima activación lo pisa justo antes de escribir.
- **Retenciones y conciliación:**
  - El worker llama a `ControlHost::reconcile(&office.pending_questions())` en cada vuelta. Así se guarda la última lista de preguntas pendientes, y si una retención vista en el core deja de estar pendiente (interrupción en Claude), se suelta enseguida.
  - Si una retención no aparece en el core en 5 s, se suelta: nunca se traba un diálogo que el usuario no ve en el panel.
  - Las preguntas de subagentes (`agent_id`) no se retienen.
- **Motivo de cada tarjeta (UI pura, `cardMode`), en este orden:**
  1. control apagado → `off`;
  2. motivo guardado por el host para ese `toolUseId` (`timeout`, `released`, `format`, `down` o `gone`);
  3. hay una retención con ese `toolUseId` → interactiva;
  4. `since < activatedAt` → `before`;
  5. `since < appStartedAt` → `closed`;
  6. visto hace menos de 1 s → `pending` («Conectando con Claude…», sin botones);
  7. el host en `down` → `down`;
  8. si no, `nohook`.

  Si pasa 1 s sin retención, la UI llama a `control_check`, que revisa el archivo de puerto y hace un ping propio, como mucho una vez cada 2 s. Así se detecta un canal cortado sin sondear en reposo.
- **«Contestar en Claude»:** `control_release` y después el `onGoClaude` existente (marca `goto-claude`, `focus_claude` y banner). Responder lo valida el host por índices (`picks: number[][]`) sobre las preguntas del hook. La tarjeta interactiva se arma con esas preguntas, que son las que valen.
- **Desinstalar:** el hook `NSIS_HOOK_PREUNINSTALL` corre `"$INSTDIR\${MAINBINARYNAME}.exe" --ao-control-cleanup` salvo en `$UpdateMode`. Si sale con un código distinto de 0, muestra un MessageBox con `/SD IDOK`.
- **Variables de prueba:** `AGENT_OFFICE_SETTINGS_PATH` reemplaza solo el `settings.json` de la opción (para el E2E en un proyecto descartable). Va en el README como «solo pruebas».
- **Clases (dependencia blanda de S18):** se reusan `wcard`, `wbody`, `wbtn`, `primary`, `whint`, `wtag`, `wreason`, `ocard`, `otag`, `ohelp` y `opath`. Las nuevas son `form.wform`, `fieldset.wqset`, `label.wopt`, `p.wcountdown`, `div.wnote`, `section.ocard[data-optin]`, `div.orow`, `button.obtn`, `dialog.odialog`, `dl.odl`, `ul.ochecks`, `div.oactions`, `footer.pfoot.on` y `button.plink`. El `<dialog>` nativo da modal, fondo y Esc sin CSS.

## Risks and edge cases
- **PEDIDO a Codex** (por la nota): estilizar las clases nuevas con los tokens de S18 sin cambiar el markup ni los `data-*` que usan los AC. Si publica nombres de componentes antes del build, el coder agrega esas clases junto a las genéricas.
- **Forma exec:** AC165 lo verifica antes del E2E. Sin `args`, Claude lanzaría la app sin argumentos (una segunda ventana).
- **Recarga de hooks:** la doc dice que el watcher toma los cambios. Si la app de escritorio los congela al abrir la sesión, en el E2E se abre una sesión nueva y el aviso suma «en sesiones ya abiertas puede hacer falta abrir una nueva».
- **Claude reescribe `settings.json`** (por ejemplo, al guardar el modelo): pasa por `Edited`, quitando por tramos, lo que no depende del formato. Si la validación falla, no se escribe y la nota explica cómo quitar a mano los grupos con `--ao-control-hook`.
- **Firewall:** escuchar solo en 127.0.0.1 no debería abrir el diálogo de Windows. El tester lo anota en AC49.
- **Varias instancias:** la última escribe el puerto. Al salir, una instancia borra `$port` solo si tiene su `pid`. Un `$port` viejo después de un crash cuesta 300 ms.
- **Servidor intruso con un `$port` viejo:** en S13 solo podría elegir labels. Para S14 (allow), se recomienda que el hook verifique el `pid` dueño del puerto (anotado para el architect de S14).
- **Subsistema GUI y stdout:** se verifica con R en AC44 y AC156. En debug (consola) puede parpadear una ventana: las pruebas usan R.
- **NSIS:** los nombres `$UpdateMode` y `MAINBINARYNAME` se confirman leyendo el `installer.nsi` generado en el target. Si el bundler no tiene `installerHooks`, se avisa antes de seguir.
- **Bordes:** pregunta sin detalle legible (se usan las del hook igual); dos sesiones con retención (cada tarjeta con su cuenta); deshacer con retenciones abiertas (se sueltan con el motivo `off`); el exe borrado sin desinstalar (R11, README).

## Ordered steps
1. **`config.rs`:** `control_timeout_seconds: serde_json::Value` (default 120, `#[serde(default)]`) y `pub fn control_timeout_s(&self) -> (u32, bool)`, acotado a 15..600 (un no número da 120 y `true`).
2. **`model.rs` y `office.rs`:** `SessionView.wait_tool_use_id: Option<String>` (`#[serde(default, skip_serializing_if = "Option::is_none")]`), con el `pending.id` de la pregunta más vieja. `pub fn pending_questions(&self) -> Vec<(String, String)>` (sesión, `tool_use_id`) de las sesiones no cerradas.
3. **`control.rs` (core):**
   - las constantes del diseño;
   - `AskQuestion` y `AskOption` (camelCase y tolerantes);
   - `PortFile`, `Request` (`kind`) y `Reply` (`t`);
   - `questions_from_input(&Value) -> Option<Vec<AskQuestion>>`, `check_answerable(&[AskQuestion]) -> Result<(), FormatError>`;
   - `answers_for(&[AskQuestion], &[Vec<usize>]) -> Result<BTreeMap<String,String>, PickError>` y `hook_output(&Value, &BTreeMap<String,String>) -> Value`;
   - `read_line_bounded`;
   - `pub fn run_hook(args: &[String], stdin: impl Read + Send + 'static, out: &mut impl Write) -> i32`, con los pasos del diseño (siempre 0).
4. **`optin.rs` (core):**
   - `OptinPaths::resolve(claude_dir, settings_override, local_app_data, exe)`;
   - `OptinError { Broken{line,column} | Locked | Shape{what} | Io{what} }` (serializable, `kind`);
   - `ControlState`, `fnv64`, `is_ours(&Value)`, `install(&[u8], exe, port_file) -> Result<Vec<u8>, OptinError>` y `remove_ours(&[u8]) -> Result<Option<Vec<u8>>, OptinError>`, con un escáner de tramos mínimo que solo corre sobre JSON ya validado;
   - `Preview { settings_path, backup_path, port_file, snippet, user_hooks, timeout_s, exists }` y `preview`, `enable(paths, now) -> Result<ControlState, _>`, `UndoVariant { Exact, Edited, Equivalent, Missing }`, `undo_preview`, `undo` e `installed(paths) -> Installed { active, state, hook_exe, stale_note }`.
   - `lib.rs`: `pub mod control; pub mod optin;`.
   - Tests: `tests/optin.rs` (AC154 y AC155, con `tempfile`) y `tests/control.rs` (AC157, `run_hook` contra un `TcpListener` del test para hold, answer, release, EOF, sin puerto, puerto cerrado y sin ack, AC156, y el parseo del stdin real del 0B).
5. **`src-tauri/src/control.rs`:**
   - `ControlHost::start(app, &Config)`: resuelve las rutas con `current_exe` y lee `installed`. Si está activo, arranca el listener y escribe `$port` (`.tmp` + `rename`). Si el estado quedó viejo, lo borra y deja una nota.
   - El listener se detiene con una bandera y una autoconexión que destraba el `accept`. Hay un hilo por conexión, con 64 KiB de pila.
   - `reconcile(&[(String,String)])`, `shutdown()` y `status() -> ControlStatus { state: off|active|down, timeoutSec, activatedAt, appStartedAt, settingsPath, backupPath, hookExe, hookExeMissing, holds[{sessionId, toolUseId, deadline, questions, sending}], readOnly[{sessionId, toolUseId, reason}], note, rev }`.
   - Comandos: `get_control_status`, `control_preview`, `control_enable`, `control_undo_preview`, `control_undo`, `control_answer(session_id, tool_use_id, picks) -> Result<(), String>` (marca `act answer` al confirmar), `control_release`, `control_check` y `control_retry`. Evento `office://control`.
   - `pub fn cleanup_cli() -> i32` (AC163). Los logs dicen solo estados y conteos.
6. **`lib.rs` y `main.rs`:**
   - `pub fn cli_mode() -> Option<i32>`: con `HOOK_FLAG`, `run_hook`; con `CLEANUP_FLAG`, `cleanup_cli`. `main` hace `if let Some(c) = cli_mode() { std::process::exit(c) }`.
   - `mod control;`, `ControlHost::start` en `setup` y los comandos al final de `generate_handler!`.
   - `.build(..)?.run(|h, e| if let RunEvent::Exit = e { control.shutdown() })`.
7. **`worker.rs`:** al final de cada vuelta del bucle, `if let Some(c) = app.try_state::<crate::control::ControlHost>() { c.reconcile(&office.pending_questions()) }` (con un comentario `// S13:`).
8. **Tests del host** (`#[cfg(test)]` en `control.rs`): `control_timeout_clamped`, `control_hold_release_on_timeout`, `control_duplicate_tool_use_released`, `control_unmatched_hold_released`, `control_bad_request_logged`, `control_nonce_mismatch_ignored` y `control_shutdown_releases_all`, con el servidor real en un puerto efímero.
9. **`installer-hooks.nsh` y `tauri.conf.json`:** la macro del diseño y `"bundle": {"windows": {"nsis": {"installerHooks": "windows/installer-hooks.nsh"}}}`.
10. **`types.ts` e `ipc.ts`:** `waitToolUseId?`, `ControlStatus`, `ControlHold`, `RoReason`, `OptinPreview`, `OptinError`, `UndoVariant`, las 9 funciones de comando y `onControl(cb)`.
11. **`waits.ts`:** `tickWaitClock` también reescribe `[data-count-until]` con `formatElapsed(until - now)`, sin bajar de 0.
12. **`control.ts`:**
    - `RO_TEXT`, con el microcopy de flows y estos textos nuevos:
      - `nohook`: «Solo lectura: esta pregunta no pasó por Agent Office (la sesión puede haber arrancado antes de activar el control). Contestala en Claude.»;
      - `gone`: «Solo lectura: Claude ya no espera la respuesta acá. Contestala en Claude.»;
      - `pending`: «Conectando con Claude…»;
    - `cardMode(s, st, firstSeen, now)`;
    - `class ControlUi` con `start()`, `signature()`, `questionBody(body, s): boolean` y `scheduleCheck(waiting)`;
    - las elecciones se guardan en un `Map<toolUseId, number[][]>` y el `change` solo actualiza el botón y la ayuda en el lugar. Los `data-fid` son `pick:<tu>:<q>:<o>`, `send:<id>` y `release:<id>`;
    - la ayuda dice: «Elegí al menos una opción en cada pregunta para poder enviar. Si ninguna sirve, «Otra» se contesta en Claude. Mientras no contestes, el diálogo de Claude queda trabado: tenés <time data-count-until> para contestar acá y después pasa a Claude. «Contestar en Claude» la libera ya.»
13. **`optin-dialog.ts`:** `confirmEnable(p: OptinPreview): Promise<boolean>` (las secciones de flows F11 más la de «trabado»), `confirmUndo(v: UndoVariant)` (las variantes de F14) y `showWriteError(e: OptinError): Promise<"retry"|"close">` (los textos de flows, con línea y columna). El foco inicial va en Cancelar y Esc cancela.
14. **`panel.ts`:**
    - el constructor recibe `ControlUi`. `render` suma `control.signature()` a la firma;
    - en las preguntas, `cardBody` prueba `control.questionBody` y, si no dibuja la interactiva, usa la de solo lectura con `p.wreason[data-reason]` (con `role=alert` en `down`, `timeout` y `format`), «Ir a Opciones» si el motivo es `off` y «Reintentar canal» si es `down`;
    - el Permiso con el control activo usa el texto de AC162;
    - `note(text)`: `div.wnote[role=status]` arriba de «Te esperan», 10 s;
    - `setOptIn(on)`: el texto del pie, `pfoot on` y `button.plink` «Opciones».
15. **`options.ts`:** el constructor recibe `ControlUi`. Antes de las tarjetas de S8 va `section.ocard[data-optin=control]`, con el contenido del prototipo (959–971), las dos partes (preguntas disponible; permisos «llega en la próxima versión») y los botones según el estado. La intro sigue a flows y dice que la opción es una. Las tarjetas `[data-card]` no cambian.
16. **`main.ts`:** crear `ControlUi`, pasarlo a `Panel` y `OptionsTab`, `onControl` → `panel.setOptIn` + `invalidate`, y en cada `refreshWaits`, `control.scheduleCheck(store.waiting())`.
17. **`simulate.mjs`:** el escenario `control` de Preparación (la sesión con `--hold` implícito; `a` con 3 opciones; `b` con 2 preguntas, una `multiSelect` con «Pera» y «Uva»; `--then-answer`, `--kill-hook`, `--perm` y `--no-app`) y `--scenario settings-diff`, que imprime `SETTINGS-DIFF added= userHooksIntact= outsideIdentical= types=`.
18. **`README.md`:** sección «Opt-in: control from Agent Office», con los 5 hechos de AC51, la retención y el diálogo trabado, el timeout, R11 («deshacé antes de borrar») y las variables `AGENT_OFFICE_SETTINGS_PATH` y `controlTimeoutSeconds`.
19. **Verificación:**
    - tests, builds y AC150–AC164 con lo simulado;
    - el instalador de prueba para AC63;
    - con el usuario: AC165 y después el E2E (AC44, AC46, AC47, AC48, AC55 y AC63).

## Open questions and assumptions
1. **Para el usuario:** S13 instala también el hook `PermissionRequest` (matcher `*`), que hasta S14 deja pasar en menos de 0,3 s. Así lo pide AC43 y S14 no tiene que reactivar. La alternativa es instalar solo la pregunta y pedir desactivar y reactivar en S14.
2. **Para el usuario:** el E2E con Claude real lee los transcripts reales en solo lectura (como AC146) y escribe solo en `C:\dev\ao-s13\.claude\settings.json`. El `~/.claude` sintético no sirve ahí, porque Claude real no lo lee.
3. **Para el usuario y el orquestador:** AC48 pasa a S13 y AC49, AC59 y AC60 se adelantan (S14 los repite con permisos). AC42, AC51 (control) y AC63 (una opción) pasan a S13. S15 queda solo con AC52, que se descubre, así que S15 pasaría a `skipped`. `slices.md` se actualiza aparte.
4. **Supuesto:** el backup queda después de deshacer y lo pisa la próxima activación. La alternativa es borrarlo después de un `Exact`.
5. **Supuesto:** «sin tokens» = cero tokens de LLM. El `nonce` del canal no es una credencial de servicio.
6. **Supuesto:** cambiar `tauri.conf.json` (`installerHooks`) es aceptable para AC63.
7. **Cobertura:**
   - AC10 (c) no aplica (Paso 0B B1: Claude avisa mientras se retiene).
   - AC37, AC38, AC39, AC40 y AC41 siguen descubiertos (Paso 0A). Su mecánica (aviso, backup con el mismo hash, cancelar sin cambios y deshacer) queda cubierta para el control por AC43, AC48, AC154 y AC155.
   - AC52 queda descubierto (necesita las dos opciones); su regla de «equivalente al original» la cubre AC155 (e).

## Memory
- **ADR 0015 (al cerrar), «Canal local del control: TCP loopback con archivo de puerto»:** 127.0.0.1:0 y `%LOCALAPPDATA%\agent-office\control.port` con `{port,pid,nonce}`, solo con el control activo y la app abierta; JSON por línea; el hook es `agent-office.exe --ao-control-hook` en forma exec. Motivo: solo `std`, detección de EOF en los dos sentidos y salida en 2 s o menos sin la app. Descartados: pipe con nombre (I/O overlapped), archivo con sondeo, hook `http`, PowerShell y sidecar.
- **ADR 0016 (al cerrar; enmienda 0002, cuyo Status pasa a `superseded by 0016`):** se mantiene la fuente de datos de 0002. Los hooks se permiten solo con la opción de control: tipo `command`, matchers `AskUserQuestion` y `PermissionRequest`, aviso previo, backup propio, inserción textual validada, deshacer exacto o por tramos y limpieza en el desinstalador.
- Lección: `serde_json` sin `preserve_order` reordena las claves al serializar. Para editar archivos del usuario, conviene insertar texto y validar el resultado parseado, no reescribir un `Value`. Fuente: planificación de S13.
- Lección: mientras un hook `PreToolUse` retiene `AskUserQuestion`, el diálogo de Claude queda trabado. Todo camino que no conteste (ir a Claude, vencimiento, canal caído, deshacer o cerrar) tiene que soltar el hook sin decisión. Fuente: Paso 0B B3 y planificación de S13.
- Lección: la enmienda de ADR que pedía el spec (0002) no se había escrito al cerrar los slices de solo lectura. Al planificar un slice que la necesita, hay que revisar que exista. Fuente: planificación de S13.

Fuentes externas: [Hooks reference](https://code.claude.com/docs/en/hooks) (forma exec, `timeout`, `updatedInput`, precedencia), [issue #58119 sobre `args`](https://claudeissues.com/issue/58119-docs-hooks-command-hook-args-field-exec-form-not-documented-in-hooks-reference) (2.1.139), [Tauri NSIS installer hooks](https://v2.tauri.app/release/tauri-bundler/v2.0.1-beta.15) y [NsisConfig](https://docs.rs/tauri-utils/2.9.3/tauri_utils/config/struct.NsisConfig.html).

## Revisions (decisiones del usuario, 2026-12-01)

Respuestas textuales del usuario:
- **Plan:** «Aprobado, con los 2 hooks (Recommended)». Se instalan `PreToolUse/AskUserQuestion` y `PermissionRequest`. El de permisos suelta sin decidir en 0,3 s o menos hasta S14.
- **E2E con Claude real:** «Sí, autorizo (Recommended)». Se leen los transcripts reales en solo lectura y los hooks se escriben **solo** en `C:\dev\ao-s13\.claude\settings.json`, con `AGENT_OFFICE_SETTINGS_PATH` (solo para pruebas). Nunca en `~/.claude`. Se hace al final, con el usuario presente.
- **Alcance:** «Confirmado (Recommended)».
  - Pasan a S13: AC48, AC42, AC51 (control) y AC63.
  - Se adelantan: AC49, AC59 y AC60 (S14 los repite con permisos).
  - S15 queda solo con AC52 y pasa a `skipped`.
  - Se agrega `installerHooks` en `tauri.conf.json` para que el desinstalador deshaga el control.
- **Backup:** «Conservarlo (Recommended)». Después de una restauración exacta, el `.bak` queda y lo pisa la próxima activación.

## E2E con Claude real: pasos exactos (los corre el orquestador con el usuario presente, después del tester)

Reglas: los hooks se escriben **solo** en `C:\dev\ao-s13\.claude\settings.json`. Nunca se toca `~\.claude\settings.json`; se anota su hash antes y después. Nunca se abre un `*.key`. R es el exe de release: `$env:CARGO_TARGET_DIR="$env:TEMP\ao-claude-target"; npx --prefix ui tauri build --no-bundle`.

1. **AC165 (frenar si falla).** En solo lectura, leer el campo `version` del transcript más reciente de `~\.claude\projects\**\*.jsonl` (por ejemplo, `Get-ChildItem ~\.claude\projects -Recurse -Filter *.jsonl | sort LastWriteTime | select -Last 1 | % { Select-String -Path $_ -Pattern '"version":"([^"]+)"' -List } | % { $_.Matches[0].Groups[1].Value }`). Tiene que ser 2.1.139 o más. Anotar `Get-FileHash ~\.claude\settings.json` (H_real).
2. **Proyecto descartable.** Crear `C:\dev\ao-s13\.claude\settings.json` con una `statusLine` y un hook propios del usuario, por ejemplo `{"statusLine":{"type":"command","command":"echo ao-s13"},"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"echo hook-propio"}]}]}}`. Anotar su hash (H_orig) y copiarlo a `C:\dev\ao-s13\settings.orig.json`.
3. **Lanzar R** con `AGENT_OFFICE_SETTINGS_PATH=C:\dev\ao-s13\.claude\settings.json`, sin `AGENT_OFFICE_CLAUDE_DIR` (lee los transcripts reales en solo lectura), `AGENT_OFFICE_LOG=debug` y `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<p>` para leer el DOM por CDP (loopback). `LOCALAPPDATA` y `APPDATA` temporales (`$la`, `$ad`) para no mezclar logs ni el archivo de puerto. Con el control apagado: no hay `$la\agent-office\control.port` ni `control-state.json`, 0 procesos del hook (AC153).
4. **Activar (AC43).** Opciones > «Activar control…»: el diálogo muestra los 2 grupos, la ruta de `settings.json`, la del backup, el canal (127.0.0.1 y el archivo de puerto), el timeout, que el diálogo de Claude queda trabado y «No gasta tokens.»; foco en «Cancelar». Cancelar una vez (hash = H_orig, sin backup ni estado). Activar: `Get-FileHash` del `.agent-office-control.bak` = H_orig y `node scripts/simulate.mjs --scenario settings-diff --orig C:\dev\ao-s13\settings.orig.json --new C:\dev\ao-s13\.claude\settings.json` imprime `added=2 userHooksIntact=true outsideIdentical=true types=command`.
5. **Sesión nueva.** Abrir en la app de escritorio de Claude el proyecto `C:\dev\ao-s13` en una sesión **nueva** (los hooks pueden no recargarse en las abiertas).
6. **AC44 (a).** Pedirle a Main: «hacé una pregunta con AskUserQuestion con 3 opciones (Rojo, Verde, Azul)». Verificar en 2 s o menos las opciones en el panel (`form.wform[data-control=ask]`), elegir la segunda y «Enviar respuesta»: Main sigue en 2 s o menos con «Verde», el transcript tiene `answers`, la tarjeta sale, no queda diálogo en Claude, `$ulog` tiene `act answer s=…`, 0 procesos del hook a los 5 s.
7. **AC44 (b).** Pedir una llamada con 2 preguntas, una de elección única y otra `multiSelect`; elegir 1 y 2 opciones y enviar. Las dos respuestas llegan juntas (la segunda unida con «, »).
8. **AC47 (a).** Con la pregunta retenida, el diálogo de Claude queda trabado (B3): contestar ahí no se puede. Variante a1: tocar «Contestar en Claude» en Agent Office; el diálogo de Claude se destraba, se contesta ahí y la tarjeta sale en 2 s o menos. Variante a2: interrumpir la pregunta en Claude (Esc o detener) y comprobar que la tarjeta sale en 2 s o menos y que a los 5 s hay 0 procesos del hook.
9. **AC47 (b) y AC55 (a).** Otra pregunta: «Contestar en Claude» (con `act goto-claude`, y si Windows no deja traer la ventana, el banner de S2). Otra más sin tocar nada con `controlTimeoutSeconds` en 120 (por defecto): la cuenta regresiva baja en texto hasta 0:00 y a los 120 a 122 s el hook se libera, Claude muestra su diálogo y la tarjeta dice «Se venció el tiempo: contestá en Claude».
10. **AC46.** Cerrar Agent Office y provocar una pregunta y un permiso: los dos diálogos de Claude salen al instante y se contestan; `Get-CimInstance Win32_Process -Filter "Name='agent-office.exe'" | ? CommandLine -match '--ao-control-hook'` da 0 a los 5 s. Reabrir R: la pregunta que llegó con la app cerrada, si sigue sin contestar, dice «llegó con Agent Office cerrado…» y la siguiente se contesta acá (AC59).
11. **AC55 (b) y (c).** Con R abierto, borrar `$la\agent-office\control.port` y provocar una pregunta: en 2 s o menos Claude muestra su diálogo, la tarjeta dice «El canal con Claude no responde…» con «Reintentar canal» y Opciones dice «Sin respuesta». Tocar «Reintentar canal»: vuelve `control.port`, Opciones dice «Activo» y la pregunta siguiente se contesta acá.
12. **AC162 y AC49.** Provocar un permiso con el control activo: sale el diálogo de Claude sin demora, la tarjeta de Permiso dice «…aprobar o rechazar desde acá llega en la próxima versión. Decidí en Claude.» y no hay línea `control:` en `$dlog` por el permiso. Mientras corre una pregunta: `Get-NetTCPConnection -State Listen -OwningProcess <pid de R>` muestra solo 127.0.0.1 y `scripts\measure-resources.ps1 -Network` da `remoteConnections` 0.
13. **AC48.** Con el archivo sin cambios: «Deshacer control…» deja el hash igual a H_orig (variante exacta); en las preguntas y permisos siguientes, 0 procesos del hook durante 10 s. Repetir activando de nuevo y agregando `"x":1` a mano: «Deshacer» quita solo los 2 grupos, deja `x`, la `statusLine` y el hook propio byte a byte, y la nota dice «No restauré el archivo entero». El `.bak` queda en los dos casos.
14. **AC63 (instalador de prueba).** Construir con otro `productName` e `identifier`, y sin pisar la instalación real: `npx --prefix ui tauri build --bundles nsis --config '{"productName":"Agent Office S13","identifier":"dev.agent-office.s13"}'` (con `CARGO_TARGET_DIR` propio). Instalar con `/S` en una carpeta propia, abrir esa instalación con `AGENT_OFFICE_SETTINGS_PATH` apuntando al proyecto descartable, activar el control y desinstalar con `/S` desde la **misma consola** (mismo `LOCALAPPDATA`). Esperado: hash = H_orig, no queda `--ao-control-hook` en el archivo y la `statusLine` y el hook propio quedan byte a byte. En otra corrida con `"x":1` agregado antes, se quitan solo los grupos. Abrir una sesión, mandar un mensaje y provocar una pregunta: sale normal y hay 0 procesos del hook. Verificar al final que `Get-FileHash ~\.claude\settings.json` sigue igual a H_real.

## Revisión tras la implementación (2026-12-01, decisiones de Claude)
- **AC155, regla de `Equivalent`:** se adopta la del coder. `Equivalent` solo cuando, al quitar los grupos propios, los **bytes** son idénticos al backup. Si no, `Edited` (se quitan solo las claves propias y no se pisa el formato del usuario). Es la regla más conservadora con el archivo del usuario. El Check de AC155 (c) da `Edited`, y (e) tiene que dejar bytes idénticos para dar `Equivalent`.
- **`remove_ours` y arreglos vacíos previos:** si el usuario ya tenía un `"PreToolUse": []` vacío, se borra junto con lo propio. No cambia el comportamiento de Claude. Queda como riesgo conocido.
- **ADR 0015 (canal) y 0016 (enmienda de 0002):** se escriben antes de cerrar el slice.

## Verification (2026-12-01)

Tester: Claude (QA S13), rama `functional`, HEAD `72bd897` con S13 sin commitear. R = `release` de `$TEMP\ao-claude-target` (con `--no-bundle`; al final se recompiló con `--bundles nsis` y otro `productName` e `identifier`, sin cambiar el código). Evidencia en `target/qa-s13/` (salidas `ac*.txt`, arneses en `harness/`, corridas en `run/`). Todo con `AGENT_OFFICE_CLAUDE_DIR`, `APPDATA` y `LOCALAPPDATA` temporales; nunca se leyó ni escribió el `~/.claude` real ni se abrió un `*.key`. Hash de `~\.claude\settings.json` real al empezar y al final: `7412AD1041378F60F2ED3C562BC0473155027EA14E6FE9B56406BF16DDB1C862` (igual).

| AC | Resultado | Evidencia |
|---|---|---|
| AC42 | pass | `{"a": 1,}`: «No escribí nada» con línea 1, columna 9; archivo abierto con `FileShare.None`: «Otro programa tiene abierto settings.json…». En los dos, hash igual, sin `.tmp` ni estado, «Reintentar» vuelve a mostrar el error. Archivo de solo lectura: «No pude escribir (PermissionDenied)», igual. `ac43.txt`, `extra.txt`. |
| AC43 | pass | F1 (CRLF, 4 espacios, «ñ»): `dialog.odialog[open]`, foco en «Cancelar», muestra el JSON de los 2 grupos, la ruta de `settings.json`, la del backup, 127.0.0.1 y el archivo de puerto, el timeout, «el diálogo de Claude queda trabado» y «No gasta tokens.». Cancelar y Esc: hash igual, sin backup ni estado. Confirmar: hash del `.bak` = original; `settings-diff` imprime `added=2 userHooksIntact=true outsideIdentical=true types=command`; el archivo queda solo con CRLF y sin BOM. |
| AC44 | pass | (a) la tarjeta aparece 144 ms después de `WRITE`; elegir la 2.ª y enviar: `HOOK-END` 17 ms después del clic, `exit=0`, `MATCH answers-a true`; la tarjeta sale 146 ms después del `tool_result`; `act answer s=…` en `$ulog`; 0 procesos del hook a los 5 s. (b) 2 preguntas (una `multiSelect`): `MATCH answers-b true` («Verde», «Pera, Uva»), 9 ms después del clic. `ac44.txt`. |
| AC46 | pass | Sin `$port`: `--step a` 20 a 29 ms, `--perm` 16 a 20 ms (`exit=0 out=""`). Con `$port` viejo de una app matada: 332 ms. La parte del usuario: E2E con usuario. `ac156.txt`, `ac59.txt`. |
| AC47 | pass (a1, a2, b); banner no observado | (a1) «Contestar en Claude» + `--then-answer 3`: `HOOK-END exit=0 out=""` 11 ms después del clic, motivo `released`, la tarjeta sale tras el resultado, `act goto-claude s=…`, 0 procesos a los 5 s. (a2) `--kill-hook`: hook muerto a los 3 s, retención liberada (`gone`), 0 procesos. Además, un `tool_result` escrito por otro mientras el hook vive suelta la retención en 145 ms. El banner de S2 no se vio porque la ventana de Claude existe (el clic la trajo al frente). |
| AC48 | pass | (a) sin cambios: hash = original = backup, se borran estado y puerto, el backup queda. (b) `"x": 1` agregado: se quitan solo los 2 grupos, `x` y el grupo `Bash` quedan byte a byte, nota «No restauré el archivo entero». Después, `NO-HOOK` y 0 procesos del hook. Deshacer con una retención abierta: el hook sale sin decidir 176 ms después de confirmar y la tarjeta pasa a `off`. |
| AC49 | pass | `Get-NetTCPConnection -State Listen` del PID de la app: solo `127.0.0.1:<puerto>`. `measure-resources.ps1 -Network`: `remoteConnections` 0. `hola` y un `ask` con `nonce` equivocado: cierre sin respuesta, sin tarjeta ni retención nuevas, 2 líneas `control: bad request` en `$dlog`; la retención de otra sesión sigue (1 a 1). El diálogo del firewall no se pudo observar (sin pantalla). |
| AC51 (control) | **fail, menor** | El README tiene la tabla de 5 filas y coincide con el aviso en rutas, eventos, timeout, 127.0.0.1, «2 s o menos» y deshacer. Pero el aviso (`confirmEnable`) no dice que con la opción apagada la app es de solo lectura (la 5.ª fila). Ver Failures. |
| AC55 | pass | (a) con `controlTimeoutSeconds: 15`: cuenta `0:14 … 0:00` en texto, `HOOK-END` a los 15.044 ms sin salida, tarjeta `timeout` («Se venció el tiempo: contestá en Claude…», `role=alert`). Con 120: no corrido (E2E con usuario). (b) borrar `$port`: `HOOK-END` 28 ms; `p.wreason[data-reason=down]` a 1.190 ms de `WRITE`; Opciones «Sin respuesta» con «Reintentar canal». (c) reintentar: vuelve `$port`, Opciones «Activo», `--step b` interactiva a 187 ms. |
| AC59 | pass | (a) control apagado y luego activado: `before`. (b) app cerrada (`HOOK-END` 329 ms, sin salida) y luego abierta: `closed`. (c) `--step b`: interactiva. |
| AC60 | pass | Radios con el mismo `name`; `ArrowDown` por CDP pasa de `100` a `010`; casillas en `multiSelect`; «Enviar respuesta» deshabilitado con «Elegí…» hasta que cada pregunta tiene una (con solo la 1.ª de 2 sigue deshabilitado); 10 s después de elegir: 1 proceso del hook, sin `HOOK-END`, hash del transcript igual; al tocar, «Enviando…». |
| AC63 | pass (con el instalador de prueba) | Instalador «Agent Office S13» (`dev.agent-office.s13`, `/S`, `/D=` en `target\qa-s13\run\ac63\inst`), con `LOCALAPPDATA`, `APPDATA` y `AGENT_OFFICE_SETTINGS_PATH` temporales y un archivo con `statusLine` y hook propios. Control activo, `uninstall.exe /S _?=<dir>` en la misma consola: hash = original, sin `--ao-control-hook`, bytes iguales al original; luego `NO-HOOK`, 0 procesos. Con `"x":1` agregado: se quitan solo los grupos, `statusLine` y hook byte a byte. Con el archivo roto: el desinstalador sigue (el MessageBox es `/SD IDOK`) y el hash no cambia. Sin accesos directos ni clave `Uninstall\Agent Office S13` residuales. La instalación del usuario («Agent Office», `%LOCALAPPDATA%\Agent Office`): archivos con tamaño y fecha y clave de registro idénticos antes y después. El `installer.nsi` generado usa `CheckIfAppIsRunning "$INSTDIR\agent-office.exe"` (por archivo, no por nombre), así que no toca otra instancia. La parte «sesión real, mensaje y pregunta»: E2E con usuario. |
| AC150 | pass | `cargo test -p office-core` exit 0: todos los existentes más `tests/control.rs` y `tests/optin.rs`. |
| AC151 | pass | `cargo test -p agent-office --lib`: 37 ok, 1 ignored, con los 14 `control_*`. |
| AC152 | pass | `npm --prefix ui run build`, `cargo build -p agent-office` y R: exit 0. `git diff HEAD --stat` sobre `Cargo.lock`, los `Cargo.toml`, `ui/package.json`, `capabilities`, `styles.css`, `sidebar.ts`, `tooltip.ts`, `usage-panel.ts`, `flow-panel.ts` y `ui/src/scene`: vacío. `tauri.conf.json`: solo `bundle.windows.nsis.installerHooks`. El instalador de prueba compila con el hook. (El Check dice `git diff 19df947`; con el árbol sin commitear se usó `HEAD`.) |
| AC153 | pass | R, configuración por defecto, `waiting`, 2 min con Opciones abierta y aviso cancelado: sin `$port` ni `control-state.json`, sin sockets en escucha, 0 procesos del hook, sin `settings.json`. El hash de `$tmp` cambia solo en los transcripts y el registro que escribe el simulador (3 archivos, ninguno de la app). Tarjetas con motivo `off` y «Ir a Opciones». |
| AC154 | pass | `tests/optin.rs` pasa (8 fixtures, ida y vuelta byte a byte, `Shape` sin escribir). Casos extra en `crates/office-core/tests/qa_s13_optin.rs` (12 tests ok): cadenas con `]`, `}` y comillas, claves `hooks` dentro de valores, BOM con CRLF y tabuladores, profundidad 40, 20.000 claves, llaves duplicadas, `install` doble rechazado, raíces inválidas rechazadas. |
| AC155 | pass | App: (a) `Exact`; (b) `Edited`; (c) reformateado `Edited`; (d) `Missing` sin escribir y nota «Ya no estaban…»; (e) con el `timeout` 610 a 611 editado a mano, quitar los grupos deja los bytes del backup y da `Equivalent` (clave agregada y vuelta a los mismos bytes da `Exact`); (f) sin archivo previo: `Exact` borra `settings.json` y el backup (0 bytes) queda; (g) bloqueado: «No escribí nada», hash igual. En todos el backup queda. |
| AC156 | pass | Sin `$port`: 20 a 29 ms. Puerto cerrado: 331 a 347 ms. Servidor que acepta y no contesta: 1.040 a 1.047 ms. Siempre `exit=0` y salida vacía. `agent_id`, otra herramienta y `perm`: salen en 13 a 27 ms sin conectar (0 conexiones). stdin que no cierra: 5.042 ms. |
| AC157 | pass | Tests de `control.rs` pasan. En la app: texto de pregunta repetido, pregunta sin opciones y etiqueta con coma en `multiSelect` dan `p.wreason[data-reason=format]` (`role=alert`) y el hook sale sin salida en 33 a 46 ms. Una etiqueta con coma en elección única se retiene (permitido). |
| AC158 | pass | (a) cerrar la ventana con una retención: `HOOK-END exit=0 out=""`, 565 a 914 ms medidos desde el `PostMessage` e incluyendo el arranque de PowerShell (5 corridas), `$port` borrado. (b) sin espera en el core: se suelta a los 5.043 ms con `control: hold without wait`. (c) segunda conexión con el mismo `tool_use_id`: suelta a los 39 ms, la primera sigue. Con dos instancias, la que sale no borra el puerto de la otra. |
| AC159 | pass | 5 da 15, 900 da 600, `"abc"` da 120, sin clave da 120 (también -3 da 15, `null` da 120, `"30"` da 120, 45,7 da 46). Opciones, `timeoutSec` y el vencimiento de la retención muestran el mismo valor; los inválidos dejan `config: invalid controlTimeoutSeconds…` en `$dlog`. |
| AC160 | pass | Después de todas las corridas: 0 coincidencias de textos de preguntas y opciones en `$ulog`, `$dlog` y `control-state.json`. Las 112 líneas de `$ulog` cumplen `$re`. |
| AC161 | pass | Apagado: «Apagado» y «Activar control…»; activo: «Activo», ruta del hook, backup, timeout efectivo y «Deshacer control…»; pie «Opciones activas: control. Escribe en settings.json (con backup y deshacer).» con `pfoot on`; caído: «Sin respuesta» y «Reintentar canal». `#panel [data-card] :is(input,select,textarea,button)` da 0. |
| AC162 | pass | `--perm` con R abierto y el control activo: `exit=0 out=""` en 19 ms, sin línea `control:` en `$dlog`, tarjeta de Permiso en solo lectura con «…aprobar o rechazar desde acá llega en la próxima versión. Decidí en Claude.». |
| AC163 | pass | Exacto: exit 0, hash = original. Segunda corrida: exit 0 sin escribir. Editado: exit 0, quita solo lo propio. Bloqueado y roto: exit 1, hash sin cambios, sin `.tmp`. Sin archivo ni estado: exit 0. Grupos sin estado: exit 0. Sale en 37 a 57 ms (`cli_mode()` corre antes de Tauri; sin ventana por lectura de `main.rs`). |
| AC164 | pass | `waiting_s2` (14) y `qa_s2` (9) ok. AC50 con el control apagado (`waiting-readonly`): una sola `.wreason` por tarjeta, 0 controles, `CMD_LEN` 320. AC143 (+7 líneas `act tab`, 0 controles, hashes iguales) y AC145 (prellenado y vacío) como antes. |
| AC165 | E2E con usuario | Se lee con el usuario antes de activar el control en `ao-s13`. |

Pantalla: una línea fechada en «## Pantalla» (21:12). El único efecto en pantalla fue «Contestar en Claude», que llama a «Ir a Claude» y trajo al frente la ventana de Claude. Sin mouse ni teclado reales; solo CDP en loopback y `PostMessage`/`ShowWindow` sobre mis ventanas. Sin procesos míos vivos al terminar.

### Failures
1. **AC51 (control), implementación, menor.** `ui/src/optin-dialog.ts:104-167` (`confirmEnable`): el aviso no dice que con la opción apagada la app es de solo lectura, que es la 5.ª fila de la tabla del README y lo que pide el Pass («el aviso de la app dice lo mismo»). Arreglo: una frase en «Cómo funciona» o en la lista `ochecks`.
2. **Informativo, implementación, bajo.** `optin::install` acepta un archivo con la clave `hooks` duplicada (`{"hooks":{"Stop":[]},"hooks":{"PreToolUse":[]}}`) y después `remove_ours` da `Shape{validation}`: el deshacer `Exact` anda (usa el backup), pero uno `Edited` en ese archivo no podría quitar los grupos. Conviene que `install` rechace claves duplicadas en `hooks`. `crates/office-core/src/optin.rs` (escáner de tramos).
3. **Informativo, ya aceptado en la revisión.** `remove_ours` también borra un `"hooks": {}` o `"PreToolUse": []` vacío del usuario (la revisión solo menciona el arreglo vacío), y un `{   }` vuelve como `{}`. No cambia el comportamiento de Claude; el `Exact` restaura los bytes.
4. **Pendiente de cierre (no es AC).** Los ADR 0015 y 0016 todavía no existen en `docs/decisions/` (hay hasta el 0011).

### E2E con usuario (no probado por el tester)
- AC165 (versión de Claude Code 2.1.139 o más en un transcript real) y que Claude real lance el hook en forma exec con `args`.
- AC44, AC47, AC55 (con 120 s), AC46 y AC48 con Claude real en `C:\dev\ao-s13`: el diálogo de Claude trabado mientras se retiene, destrabado al liberar, y 0 procesos del hook durante 10 s tras deshacer.
- Que la app de escritorio recargue los hooks en una sesión nueva.
- AC63 con sesión real: abrir una sesión, mandar un mensaje y provocar una pregunta tras desinstalar.
- AC47 (b) con el banner de S2 cuando Windows no deja traer la ventana (aquí la ventana de Claude existe).
- AC49: el diálogo del firewall de Windows no se observó (sin pantalla).

### Arreglos después de la verificación (2026-12-03, orquestador)
- **AC51 → pass.** `confirmEnable` suma a `ochecks`: «Con el control apagado, Agent Office es de solo lectura: no escribe nada en ~/.claude, no abre ningún canal y no lanza hooks.», que es la 5.ª fila de la tabla del README.
- **Claves duplicadas.** `optin::install` rechaza con `Shape{duplicate key}` un `hooks` repetido o un `PreToolUse`/`PermissionRequest` repetido dentro de `hooks`, sin escribir. Test nuevo `qa_install_refuses_duplicate_hooks_or_event_keys` en `tests/qa_s13_optin.rs`.
- **ADR 0015 y 0016 escritos**; 0002 queda marcada como enmendada por 0016.
- Re-corridos: `cargo test -p office-core` y `cargo test -p agent-office --lib` (37 ok, 1 ignored) en 0, `npm --prefix ui run build` y `cargo build -p agent-office` en 0, y el diff sobre los archivos prohibidos de AC152 vacío.
- Queda el E2E con el usuario (sección «E2E con Claude real»), que empieza por AC165.

## Revisión tras el E2E con Claude real (2026-12-03, orquestador; aprobada por el usuario: «Sí, arrancá»)

El E2E pasó AC165, AC43, AC153, AC44 (a, b), AC46 (pregunta), AC47 (a1, a2, b), AC55 (a, b, c), AC162 y AC48 (a, b). Quedan dos arreglos. Es el ciclo 1 de 2.

### R1. Deshacer usa las rutas guardadas en el estado (AC63 falló)
- **Falla:** con el control activado con `AGENT_OFFICE_SETTINGS_PATH=C:\dev\ao-s13\.claude\settings.json`, el desinstalador corrió `--ao-control-cleanup` sin esa variable. `cleanup_cli` resolvió `~/.claude/settings.json` con `OptinPaths::from_env`, no encontró grupos propios (`Missing`), no escribió y **borró `control-state.json`**. Los hooks quedaron en `ao-s13` apuntando a un exe borrado. Lo mismo pasaría si la carpeta de Claude que ve la app difiere de la que ve el desinstalador.
- **Arreglo (en `crates/office-core/src/optin.rs`):** `plan_undo` (y por lo tanto `undo_preview` y `undo`) trabaja sobre las **rutas efectivas**: si `control-state.json` existe y su `settingsPath` no está vacío, `settings` y `backup` salen del estado (`settingsPath`, `backupPath`); si no, de `paths` como hoy. `undo` escribe y borra sobre esas mismas rutas. Agregar `pub fn effective(&self) -> OptinPaths` (o equivalente) en `OptinPaths` y usarlo en `plan_undo` y `undo`. `state`, `port_file` y `exe` no cambian. `cleanup_cli` y los comandos `control_undo_preview`/`control_undo` del host quedan como están (ya llaman a `undo`/`undo_preview`).
- **Nunca borrar el estado por mirar otro archivo:** con el arreglo, el estado solo se borra después de deshacer sobre su propio `settingsPath`. Si ese archivo no existe o no tiene grupos propios, la variante es `Missing` (como hoy) y el estado se borra (el control ya no está en ningún lado).
- **AC166 (nuevo):** test en un archivo nuevo `crates/office-core/tests/optin_state_paths.rs`: activar con `resolve(dir_a, Some(settings_b), la, exe)`; deshacer con `resolve(dir_a, None, la, exe)` (sin override) da `Exact` sobre `settings_b`, deja `settings_b` con los bytes originales, no crea ni toca `dir_a/settings.json` y borra el estado. Lo mismo con `"x":1` agregado a `settings_b` da `Edited` sobre `settings_b`. Sin estado y sin override, el comportamiento no cambia (sobre `dir_a/settings.json`).

### R2. Texto de la pregunta que ya quedó en Claude después de «Reintentar canal»
- **Falla de UX:** con el canal caído, el hook suelta la pregunta y la tarjeta muestra `down`. Si el usuario toca «Reintentar canal» antes de contestar en Claude, el canal vuelve y la misma tarjeta cae a `nohook` («…la sesión puede haber arrancado antes de activar el control»), que es falso. Que esa pregunta no vuelva a ser interactiva es correcto (el hook ya salió); solo cambia el texto.
- **Arreglo (en `ui/src/types.ts` y `ui/src/control.ts`):** nuevo `RoReason` `"retried"` con el texto «El canal volvió. Esta pregunta ya quedó en Claude: contestala ahí. La próxima se contesta acá.» (sin `role=alert`). `ControlUi` recuerda en un `Set` los `toolUseId` cuyo `cardMode` dio `down`. `cardMode` recibe ese conjunto como parámetro opcional (sigue siendo pura) y, justo antes de devolver `down`/`nohook`, si el `toolUseId` está en el conjunto y el estado no es `down`, devuelve `retried`. El botón es solo «Ir a Claude» (como `nohook`). El conjunto se limpia de los `toolUseId` que ya no esperan.
- **AC167 (nuevo):** con el simulador (`--scenario control`, R): borrar `$port`, `--step a` (sale sin decidir), la tarjeta pasa a `p.wreason[data-reason=down]`; tocar «Reintentar canal» con la tarjeta todavía abierta: en 2 s o menos pasa a `p.wreason[data-reason=retried]` con el texto de arriba y solo «Ir a Claude»; `--step b` después sale interactiva. AC50 y AC164 siguen pasando.

### Archivos a tocar
- `crates/office-core/src/optin.rs` (modify), `crates/office-core/tests/optin_state_paths.rs` (create), `ui/src/types.ts` (modify, solo el agregado de `"retried"`), `ui/src/control.ts` (modify). Nada más. Las constraints de S13 siguen (sin crates ni paquetes, carril de Codex intacto, tests existentes sin modificar).

### Verificación de la revisión (2026-12-03)

Tester: Claude (QA S13, ciclo 1 de 2). R = `release` nuevo de `$TEMP\ao-claude-target` (`tauri build --no-bundle`, exit 0). Evidencia en `target/qa-s13/rev1/`, arneses nuevos `harness/t167.mjs` y `harness/t_r1.mjs`. Todo con `AGENT_OFFICE_CLAUDE_DIR`, `APPDATA` y `LOCALAPPDATA` sintéticos; hash de `~\.claude\settings.json` real antes y después: `7412AD10…1C862` (igual). Sin `*.key`. Sin procesos míos vivos.

| AC | Resultado | Evidencia |
|---|---|---|
| AC166 | pass | `cargo test -p office-core --test optin_state_paths`: 3 ok (`ac166.txt`). Los tests hacen lo que dice el plan: activar con override en `settings_b`, deshacer sin override da `Exact`, bytes originales en `settings_b`, `dir_a/settings.json` no existe, estado borrado; con `"x":1` da `Edited`; sin estado ni override, `effective()` es igual a las rutas y todo sigue sobre `dir_a/settings.json`. |
| R1 (CLI real) | pass | `t_r1.mjs`, `r1-cli.txt`. Activado por la app con `AGENT_OFFICE_SETTINGS_PATH` a un archivo descartable (el estado guarda su `settingsPath`); `--ao-control-cleanup` sin la variable: exit 0 en 77 ms, «cleanup Exact», hash del descartable = original, la carpeta de Claude sintética queda vacía (sin `settings.json`), estado borrado. Con `"x":1`: exit 0, «cleanup Edited», solo se quitan los grupos propios, `x` y el hook propio quedan. |
| AC167 | pass | `t167.mjs`, `ac167.txt`. Sin `$port`, `--step a`: `HOOK-END` 49 ms, tarjeta `down` (`alert`). «Reintentar canal» de la tarjeta: `p.wreason[data-reason=retried]` a 37 ms, sin `role`, texto exacto «El canal volvió. Esta pregunta ya quedó en Claude: contestala ahí. La próxima se contesta acá.», botones de la tarjeta: solo «Ir a Claude» (el de Reintentar desaparece); sigue `retried` 1,5 s después; `--step b`: formulario interactivo a 181 ms. |
| AC155 | pass | `t43.txt`: (a) Exact, (b) Edited, (c) Edited, (d) Missing sin escribir, (e) Equivalent con bytes del backup, (e2) Exact, (f) Exact con backup de 0 bytes, (g) bloqueado sin escribir. |
| AC163 | pass | `t163.txt`: V1 a V7 como antes (exit 0/1 según el caso, hash sin cambios en bloqueado y roto), 44 a 199 ms. |
| AC164 | pass | `cargo test -p office-core` completo: 28 binarios ok (incluye `waiting_s2` y `qa_s2`); AC50 con control apagado (`t50.txt`): una `.wreason` por tarjeta, 0 controles, `CMD_LEN` 320. |
| AC48 | pass | `t43.txt`: (a) hash = original, (b) `x` conservado, solo se quitan los grupos propios. |
| Build y lib | pass | `npm --prefix ui run build` ok; `cargo test -p agent-office --lib`: 37 ok, 1 ignored en 3 de 4 corridas. En una corrida (justo después de `cargo test -p office-core`) falló `control_hook_death_frees_the_hold` (flaky bajo carga, `src-tauri/src/control.rs:1036`, archivo no tocado); 3 re-corridas siguientes ok (`lib.txt`, `lib-rerun.txt`). |
| Alcance del diff | pass | `git status`: solo `optin.rs`, `ui/src/types.ts`, `ui/src/control.ts`, el test nuevo y este plan. |

## E2E con Claude real (2026-12-03, orquestador con el usuario)

Proyecto descartable `C:\dev\ao-s13` (H_orig `C1BB220A…`), R de release con `AGENT_OFFICE_SETTINGS_PATH` al proyecto, transcripts reales en solo lectura, `APPDATA`/`LOCALAPPDATA` temporales y CDP en loopback. Los clics de activar, contestar, soltar, reintentar y deshacer los hizo el usuario; en las instalaciones de prueba de AC63 la activación fue por CDP. Hash de `~\.claude\settings.json` real: `7412AD10…` al empezar y al terminar. No se abrió ningún `*.key`.

| AC | Resultado | Evidencia |
|---|---|---|
| AC165 | pass | Transcript más reciente: Claude Code 2.1.334. |
| AC153 | pass | Apagado: sin puerto, estado, sockets ni procesos del hook; `ao-s13` sin cambios. |
| AC43 | pass | Aviso con los 2 grupos, rutas, canal, 120 s, «trabado» y «No gasta tokens.», foco en Cancelar; cancelar no escribe. Con el clic del usuario: hash del `.bak` = H_orig, `settings-diff` `added=2 userHooksIntact=true outsideIdentical=true types=command`, escucha solo en 127.0.0.1. |
| AC44 (a) | pass | «Verde»: `answers` en el transcript, `act answer`, hook terminado 115 ms después del clic, tarjeta afuera en 0,46 s, 0 procesos. (La aparición no se midió: la ventana estaba minimizada y el monitor se trababa.) |
| AC44 (b) | pass | `{"¿Qué color?":"Rojo","¿Qué frutas?":"Pera, Uva"}` en una sola respuesta. La tarjeta apareció 0,29 s después de la tool_use (0,45 s en otra corrida). Hook 33 ms después del clic. (Una primera corrida mandó una sola fruta porque el usuario marcó una.) |
| AC47 (a1, b) | pass | «Contestar en Claude»: `released`, `focus_claude Focused`, `act goto-claude`; el diálogo de Claude se destrabó y se contestó ahí; la tarjeta salió 0,24 s después del resultado; 0 procesos. El banner de S2 no hizo falta (había ventana). |
| AC47 (a2) | pass | Interrumpir en Claude: `hold ended by the hook`, tarjeta `gone` y afuera en 0,2 s, 0 procesos. |
| AC55 (a) | pass | Con 120 s: el hook se soltó a los 120,007 s (`Timeout`) y la tarjeta pasó a `timeout`; el usuario contestó en Claude. La cuenta regresiva no se registró en esta corrida (la verificó el tester con 15 s). |
| AC55 (b) | pass | Puerto borrado: Claude preguntó al instante; la tarjeta pasó a `down` 1,7 s después de la tool_use. |
| AC55 (c) | pass | «Reintentar canal»: `channel restarted`; la pregunta siguiente se contestó desde la app. La pregunta abierta caía a `nohook`, con un texto falso: arreglado en la revisión R2 (AC167). |
| AC162 | pass | Permiso con el control activo: tarjeta en 0,25 s con «…llega en la próxima versión. Decidí en Claude.», sin líneas `control:`. |
| AC46 | pass (pregunta); permiso no confirmado | Con la app cerrada (puerto borrado al salir), la pregunta salió al instante en Claude y hubo 0 procesos. El permiso se resolvió en 0,15 s, así que probablemente ya estaba aprobado para la sesión y no mostró diálogo. El caso con simulador lo cubre AC156. |
| AC48 (a) | pass | `undone Exact`: hash = H_orig, el backup queda, sin estado ni puerto, la pregunta siguiente sin hook (0 procesos). |
| AC48 (b) | pass | `"x": 1` agregado: `undone Edited`, bytes = original + `"x": 1`, sin `--ao-control-hook`. |
| AC63 | fail → pass | Primera corrida (desinstalador sin `AGENT_OFFICE_SETTINGS_PATH`): los hooks quedaron y se borró el estado. Esto llevó a la revisión R1. Con R1, instalador «Agent Office S13» recompilado, activado y desinstalado con `/S` sin la variable: hash = H_orig, sin `--ao-control-hook`, sin estado, sin exe ni clave de desinstalación; la instalación real queda igual. Después, la pregunta en `ao-s13` salió normal y hubo 0 procesos del hook. |

Observación sin arreglar: en una corrida con el canal caído apareció durante 0,4 s una tarjeta de «Permiso» (`noperm`) antes de la de «Pregunta» para la misma `AskUserQuestion`. Revisar en el core la derivación de la espera cuando no hay retención.
