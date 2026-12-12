<!-- software-team plan -->
# S14: Aprobar o rechazar permisos desde la app

## Handoff
### Goal
1. **Decidir permisos desde Agent Office (US13, AC45):** el hook `PermissionRequest` (matcher `*`, ya instalado por S13) deja de salir enseguida: retiene el pedido, Agent Office muestra el detalle completo y «Aprobar» o «Rechazar» actúan de un toque (A14) y se aplican en 2 s o menos. Vale para **todas las herramientas** («Todos, con detalle») y para **Main y subagentes** («Main y subagentes»).
2. **Mismas reglas de liberación que las preguntas:** el timeout del control, «Decidir en Claude», el canal caído, la app cerrada, deshacer y cerrar la ventana sueltan el hook **sin decidir**. Si el usuario decide en Claude mientras se retiene, gana su decisión y el hook termina sin quedar colgado (Paso 0B, B3).
3. **Un permitir solo vale si viene de Agent Office:** el hook comprueba que el que escucha es el proceso de Agent Office del archivo de puerto antes de imprimir una decisión.
### Context
- Rama `functional`, HEAD `e173258` (S13 cerrado). Fuentes: `build/S13-plan.md` (diseño, revisiones R1 y R2, Verification y E2E), `build/paso-0b.md`, `build/slices.md` (S14, Common constraints, «Configuración del usuario» y «Red»), `spec.md` (US13, US15, A14, AC10, AC45, AC48, AC49, AC50, AC59, AC60, fase 5), `ux/flows.md` (F11 a F15 y Microcopy), `ux/prototype.html:817-818` y ADR 0015 y 0016.
- **Paso 0B:** la salida es `hookSpecificOutput.decision.behavior: "allow" | "deny"` (+ `message` en deny); salir con 0 sin salida = sin decisión. Mientras el hook retiene un permiso, el diálogo de Claude **no** queda trabado: si el usuario decide ahí, gana y el hook termina (B3).
- **Docs oficiales de hooks:** el stdin de `PermissionRequest` trae `session_id`, `tool_name`, `tool_input`, `permission_mode`, `permission_suggestions`, `mcp_server` (MCP) y, dentro de un subagente, `agent_id` y `agent_type`, pero **no trae `tool_use_id`**. Exit 2 no es una decisión. `updatedInput` es opcional en `allow` y lo necesitan `AskUserQuestion` y `ExitPlanMode` (o sea que `PermissionRequest` también se dispara para ellos).
- **Lo que hay:**
  - el hook `perm` sale en `crates/office-core/src/control.rs:262`;
  - el host solo conoce `ask` (`src-tauri/src/control.rs:344-357`);
  - la tarjeta de Permiso es de solo lectura con el motivo `noperm` (`ui/src/panel.ts:347-358`);
  - los textos «llega en la próxima versión» están en `options.ts:208`, `optin-dialog.ts:126` y la fila 1 de la tabla del README.
- **Cómo modela el core las esperas de permiso:**
  - «Permiso» sale **solo del registro** (`status: "waiting"`, `office.rs:541-551`) y su detalle es la llamada pendiente más vieja de Main (`office.rs:575-590`). Para un subagente, ese detalle es la llamada `Agent`, no la herramienta que pide permiso.
  - Las preguntas salen del transcript (`main.pending`).
  - **El destello de 0,4 s de S13:** si el registro pasa a `waiting` antes de que se lea la línea `AskUserQuestion`, `wait()` cae en la rama del registro con `main.pending` vacío y deriva un «Permiso» sin detalle hasta que llega la línea (y puede disparar un aviso de Windows de Permiso).
- **`windows-sys` 0.59:** el core tiene `Win32_Foundation` y `Win32_System_Threading` (alcanza para `OpenProcess` y `QueryFullProcessImageNameW`). `GetExtendedTcpTable`, que dice qué pid es dueño de un puerto, necesita `Win32_NetworkManagement_IpHelper`, que no está (pregunta 1).
- **Lecciones:**
  - la lógica de Win32 va detrás de funciones puras con tests;
  - cada redibujo restaura el foco por `data-fid`;
  - un valor que se acota llega a la UI por la misma función;
  - los literales de struct de los tests existentes congelan los tipos del protocolo: se agregan variantes y tipos nuevos, no campos.
### Constraints
- Common constraints de `slices.md` y ADR 0001 a 0016. Cero tokens de LLM. Sin red fuera de loopback. Nunca abrir `*.key`. Texto nuevo en castellano rioplatense con voseo y ningún estado transmitido solo con color.
- No se migra `settings.json`: el hook es el exe, así que solo cambia el exe. Con el control apagado, nada cambia (AC153).
- Las pruebas nunca escriben el `~/.claude` real: usan `AGENT_OFFICE_CLAUDE_DIR` sintético o, en el E2E, `AGENT_OFFICE_SETTINGS_PATH` apuntado a `C:\dev\ao-s13`.
- **Sin crates ni paquetes npm.** `Cargo.lock`, `package.json`, `capabilities/` y `tauri.conf.json` no cambian. Los `Cargo.toml` no cambian, salvo la feature de la pregunta 1 si el usuario la aprueba (una línea en `crates/office-core/Cargo.toml`, sin crate nuevo).
- Tests existentes sin modificar; los nuevos van en archivos o módulos `#[cfg(test)]` nuevos. Única excepción, sujeta a la pregunta 3: el presupuesto de espera de dos helpers de `src-tauri/src/control.rs`.
- **Carril de Codex (S18):** no se tocan `styles.css`, `sidebar.ts`, `tooltip.ts`, `usage-panel.ts`, `flow-panel.ts`, `ui/src/scene/**` ni los tokens. En `lib.rs`, `worker.rs`, `ipc.ts`, `types.ts`, `main.ts` y `simulate.mjs` solo se agregan líneas. El markup nuevo usa clases semánticas genéricas.
- AC propios desde **AC168**. ADR nueva: **0017**.
### Files to touch
- `crates/office-core/src/control.rs` (modify): `Request::Perm`, `Reply::Held`, `Reply::Decide`, `Behavior`, `PortFileExt`, `perm_output` y el camino `perm` del hook.
- `crates/office-core/src/peer.rs` (create) y `crates/office-core/src/lib.rs` (modify, `pub mod peer;`): la identidad del proceso que escucha.
- `crates/office-core/src/office.rs` (modify): la gracia del registro (el destello) y `Office::waiting_for_user()`.
- `crates/office-core/tests/control_perm.rs` y `crates/office-core/tests/wait_grace_s14.rs` (create).
- `src-tauri/src/control.rs` (modify): retenciones de permisos, `snonce`, `decide`, `release_perm`, `reconcile_perms`, los 2 comandos y el módulo de tests nuevo `perm_tests`.
- `src-tauri/src/lib.rs` y `src-tauri/src/worker.rs` (modify, solo agregados): 2 comandos y 1 llamada.
- `ui/src/perm-card.ts` (create): dibuja el detalle de forma segura.
- `ui/src/control.ts` (modify): `permMode`, `RO_PERM_TEXT`, la tarjeta interactiva y las reglas mínimas de estilo.
- `ui/src/{panel,options,optin-dialog,types,ipc}.ts` (modify).
- `scripts/simulate.mjs` (modify, agregado): escenario `perm`.
- `README.md` (modify).
- `crates/office-core/Cargo.toml` (modify, **solo si** la pregunta 1 es sí).
### Out of scope
- Las reglas «permitir siempre» (`permission_suggestions`, `updatedPermissions`), aprobar en lote y editar el input (`updatedInput`).
- Decidir `ExitPlanMode` (pregunta 2).
- Retener preguntas de subagentes.
- Que el detalle de solo lectura de un permiso de subagente salga del transcript del subagente (sigue mostrando la llamada `Agent`).
- US8 (% real), AC52 y los estilos de S18.
### Acceptance criteria
Preparación (vale para todos):
- **P/R:** como en S13, con `$env:CARGO_TARGET_DIR="$env:TEMP\ao-s14-target"`, `$tmp` como `AGENT_OFFICE_CLAUDE_DIR` sintético y `APPDATA`/`LOCALAPPDATA` temporales (`$ad`, `$la`). R es el release `--no-bundle`. `$port`, `$dlog`, `$ulog` y la `$re` de S8 son los de S13. El control se activa por CDP antes de cada AC (AC43 de S13).
- **Permiso simulado:** `node scripts/simulate.mjs --root $tmp --scenario perm --tool bash|bash300|write|edit|multiedit|webfetch|mcp|inject|huge|ask|plan [--sub] [--count 2] [--registry-first] [--decide-in-claude <s>] [--kill-hook] [--no-app] [--index N]`.
  - Escribe la llamada en el transcript (con `--sub`: la llamada `Agent` en Main y la herramienta en el transcript del subagente) y el registro en `waiting`.
  - Lanza el hook `PermissionRequest` instalado, con el stdin de las docs (sin `tool_use_id`; con `--sub`, con `agent_id` y `agent_type`).
  - Imprime `WRITE perm <x> <ms>`, `CMD <x> <len>`, `EXPECT allow-<x> <json>`, `EXPECT deny-<x> <json>`, `HOOK-END <x> exit=<n> ms=<dur> out=<json|"">` y `MATCH <x> allow|deny|none`.
  - Después escribe en el transcript lo que haría Claude: el resultado, el rechazo o, con `--decide-in-claude`, mata el hook y escribe la decisión.
- **DOM** por CDP en loopback. **Procesos del hook** como en S13.

**Spec (S14)**
- AC45 (US13, aprobar): Un permiso se aprueba o se rechaza desde Agent Office. Check: en modo `default`, una sesión pide permiso para un comando Bash. Usar un comando de 300 caracteres cuya parte final difiera de la inicial. Probar «Aprobar» en una corrida y «Rechazar» en otra. Pass: la tarjeta muestra la herramienta y el comando completo, con scroll si no entra. El recorte a 60 caracteres queda solo en la línea de tiempo. «Aprobar» y «Rechazar» actúan con un solo toque, sin confirmación extra. Aprobar ejecuta el comando; Rechazar hace que no se ejecute y que Main lo vea como rechazado. Cada decisión se aplica en 2 s o menos.
  - Concreto, con `--tool bash300`:
    - 2 s o menos después de `WRITE`, `div.wperm[data-control=perm]` muestra `strong` «Bash», y el `textContent` de `pre.wcmd` es igual al comando de 300 caracteres. Tiene `tabindex=0` y, con `scrollTop = scrollHeight`, los últimos 20 caracteres del comando quedan dentro del recuadro.
    - La línea de tiempo muestra 60 caracteres o menos.
    - Un solo clic en «Aprobar» da `HOOK-END exit=0` 2 s o menos después del clic, con `out` igual a `EXPECT allow` y sin ningún `dialog[open]` entre medio. En otra corrida, «Rechazar» da `EXPECT deny`.
    - E2E: con «Aprobar» se crea `aprobado.txt`; con «Rechazar», `rechazado.txt` no existe y Main dice que se lo rechazaron.
- AC49 (US13, con permisos): Check: con la opción activa, correr AC44 y AC45 con `measure-resources.ps1 -Network`, listar los puertos en escucha con `Get-NetTCPConnection -State Listen` y mandar al canal mensajes mal formados. Pass: 0 conexiones remotas, la escucha es solo en 127.0.0.1, y el mensaje inválido se ignora, no aprueba ni contesta nada y deja una advertencia.
  - Concreto: mientras corre AC45, la escucha es solo en `127.0.0.1` y `remoteConnections` da 0. Cada `TcpClient` que manda (1) `hola`, (2) un `perm` con el `nonce` equivocado, (3) un `perm` sin `toolName` o (4) un `perm` con un `sessionId` de 300 caracteres no crea ninguna retención ni tarjeta interactiva y deja una línea `control: bad request` en `$dlog`. Una retención de permiso de otra sesión sigue intacta.
- AC59 (US13, US15, con permisos): Check: (a) con el control apagado, se pide un permiso y se activa con el permiso todavía pendiente; (b) con el control activo y la app cerrada, se pide un permiso y se abre la app; (c) en los dos casos se pide después otro permiso. Pass: (a) y (b) quedan en solo lectura con su motivo, y (c) se decide desde la app.
  - Concreto: (a) `--tool bash` con el control apagado (`NO-HOOK`) y después activar: `p.wreason[data-reason=before]` con el texto de permisos. (b) Con la app cerrada sale sin decidir; al abrir: `closed`. (c) El siguiente `--tool bash` es interactivo.
- AC60 (US13, cláusula del permiso): Pass: los permisos se deciden con un solo toque, como en AC45.
  - Concreto:
    - El primer clic deshabilita los 3 botones y «Aprobar» pasa a «Enviando…».
    - Un doble clic deja una sola línea `control: perm decided` en `$dlog` y un solo `act approve` en `$ulog`.
    - «Rechazar» lleva el texto y la clase `danger`, no solo un color.
- AC46 (cláusula del permiso, pendiente desde el E2E de S13): con la app cerrada, `--tool bash` da `exit=0 out=""` en 300 ms o menos. En el E2E, con un comando nuevo, el diálogo de Claude sale al instante y a los 5 s hay 0 procesos del hook.

**Propios**
- AC168: `cargo test -p office-core` sale con 0. Pasan sin cambios todos los existentes (incluido `control_hook_subagent_and_other_tools_do_not_connect`, que sigue pasando porque el camino `perm` termina antes de conectar si falta `session_id`) y los nuevos de `tests/control_perm.rs` y `tests/wait_grace_s14.rs`.
- AC169: `cargo test -p agent-office --lib` sale con 0, con los nuevos `perm_*`. Endurecimiento del test inestable (pregunta 3): 20 corridas seguidas de `cargo test -p agent-office --lib control_`, con `cargo test -p office-core` corriendo en paralelo, pasan 20 de 20.
- AC170: `npm --prefix ui run build`, `cargo build -p agent-office` y R salen con 0. `git diff e173258 --stat` sobre `Cargo.lock`, `ui/package.json`, `capabilities`, `tauri.conf.json`, `styles.css`, `sidebar.ts`, `tooltip.ts`, `usage-panel.ts`, `flow-panel.ts` y `ui/src/scene` da vacío; sobre los `Cargo.toml`, a lo sumo la línea de la pregunta 1. `git diff e173258 -- src-tauri/src/lib.rs src-tauri/src/worker.rs ui/src/ipc.ts ui/src/types.ts ui/src/main.ts scripts/simulate.mjs` no tiene líneas `-` de contenido.
- AC171: La decisión es exacta. Test: `perm_output(Allow)` es `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`, sin `updatedInput` ni `updatedPermissions`. `perm_output(Deny)` agrega `"message":"El usuario lo rechazó desde Agent Office."`, sin `interrupt`. Es una sola línea, y el exit siempre es 0.
- AC172: Un impostor nunca hace decidir al hook. Tests en `control_perm.rs` contra servidores falsos, todos con `out` vacío y `exit=0`:
  - (a) `held` con `proof` equivocada y después `decide allow`;
  - (b) `hold` de S13 (sin `proof`) y después `decide`;
  - (c) `decide` sin `held` antes;
  - (d) el `pid` del archivo de puerto es un proceso que terminó: no conecta (`accept` vacío) y sale en 300 ms o menos;
  - (e) el `pid` es otro exe vivo (un `cmd.exe` con el stdin abierto): no conecta;
  - (f) con la pregunta 1 aprobada, el dueño del puerto no es ese `pid`.

  En R: un `TcpListener` de PowerShell en el puerto de un `$port` viejo, con el `pid` de la app ya cerrada, no hace decidir a `--tool bash` (`out=""`).
- AC173: El detalle se ve completo y es seguro.
  - Con `bash`: `pre.wcmd`, y además `p.whint` con la `description`.
  - Con `write`: `code.wpath` y `pre.wcontent`, con 2.000 líneas: `scrollHeight > clientHeight` y `tabindex=0`.
  - Con `edit`: la ruta, `pre.wold` y `pre.wnew`, y «Reemplaza todas las apariciones» si `replace_all`.
  - Con `multiedit`: un par `wold`/`wnew` por cambio.
  - Con `webfetch` y `mcp`: el nombre de la herramienta (MCP con «servidor …») y `pre.wparams` con el JSON del input con sangría de 2.
  - Con `inject` (`<img src=x onerror=…></pre><script>…</script>` y U+202E en el comando): `#panel img` y `#panel script` dan 0, el texto aparece literal, U+202E se ve como `⟨U+202E⟩` y aparece `p.winvis`.
  - `Select-String 'innerHTML|outerHTML|insertAdjacentHTML' ui/src/perm-card.ts,ui/src/control.ts` da 0.
- AC174: Lo que no se puede mostrar entero no se decide acá. Con `huge` (un `tool_input` de más de 192 KiB): `HOOK-END exit=0 out=""` en 1 s o menos, `p.wreason[data-reason=toolong]` con «Es demasiado largo para mostrártelo entero acá: decidí en Claude.» y sin botones de decisión.
- AC175: Las herramientas que no son permisos pasan de largo. Con `ask` y `plan` (`PermissionRequest` para `AskUserQuestion` y `ExitPlanMode`): `exit=0 out=""` en 300 ms o menos, sin conectar (sin línea `control:` en `$dlog`). La tarjeta de un `ExitPlanMode` pendiente muestra `data-reason=plan`. El flujo de preguntas de S13 no cambia (AC182).
- AC176: Permisos de subagentes. Con `--sub --tool bash`, la tarjeta de la sesión muestra `p.wagent` con «Lo pide <rótulo del subagente> (subagente)» (el rótulo del `AgentView` con ese id; si no hay, `agent_type`; si no, «un subagente»), y aprobar da `EXPECT allow`. `--scenario control --step a` con `agent_id` sigue saliendo sin conectar (AC156).
- AC177: Varios permisos en una sesión. Con `--count 2`:
  - Se ve el más viejo, interactivo, con `p.wmore` «Hay 1 permiso más esperando en esta sesión: aparece cuando decidas este.».
  - «Aprobar» decide solo ese (`data-hold-id`); el segundo aparece en 2 s o menos y se rechaza aparte (los dos `MATCH` son correctos).
  - `control_decide` con un `holdId` ya decidido da error y no manda nada.
- AC178: No hay destello de Permiso. Tests de `wait_grace_s14.rs`:
  - (a) registro en `waiting` con `updatedAt` reciente y `main.pending` vacío: sin espera hasta `updatedAt + 1500`, y `next_deadline_ms()` es menor o igual a ese valor; a partir de ahí, Permiso.
  - (b) La línea `AskUserQuestion` llega dentro de la gracia: Pregunta directa, sin Permiso en ningún delta.
  - (c) Con una llamada pendiente, Permiso al instante, como hoy.
  - (d) `updatedAt` 0 o en el futuro: sin gracia.

  En R, con `--tool ask --registry-first` y el canal caído, muestreando `.wbadge.permission` cada 50 ms durante 3 s: 0 apariciones.
- AC179: Las retenciones de permisos no quedan colgadas. Todas con `exit=0 out=""`:
  - (a) Cerrar la ventana: en 1 s o menos, y se borra `$port`.
  - (b) «Deshacer control…» con una retención abierta: en 1 s o menos, y la tarjeta pasa a `off`.
  - (c) `--decide-in-claude 3`: el hook muere, la tarjeta sale en 2 s o menos y a los 5 s hay 0 procesos.
  - (d) Una retención cuya sesión el core no muestra esperando en 5 s se suelta con `control: hold without wait`.
  - (e) Si la sesión deja de esperar (registro en `busy` y resultado escrito) con el hook vivo: se suelta entre 1,5 y 3 s después.
  - (f) Con `controlTimeoutSeconds: 15`: `time[data-count-until]` baja a «0:00», `HOOK-END` llega entre 15.000 y 17.000 ms y aparece `p.wreason[data-reason=timeout]` con el texto de permisos.
  - (g) «Decidir en Claude»: `HOOK-END` 2 s o menos después del clic, `released`, `act goto-claude`.
  - (h) Borrar `$port`: `down` con «Reintentar canal»; al reintentar, `retried`, y el siguiente permiso es interactivo.
- AC180: Sin contenido en los logs. Después de AC45, AC173 y AC177, `Select-String -SimpleMatch` de los comandos, rutas, contenidos y nombres de herramientas del escenario en `$ulog`, `$dlog` y `control-state.json` da 0. `$ulog` tiene `act approve s=…` y `act reject s=…`, y el 100 % de sus líneas cumple `$re`.
- AC181: Los textos dicen lo mismo en todos lados.
  - Opciones dice «Aprobar o rechazar permisos: disponible».
  - El aviso de activación dice que `PermissionRequest` retiene el permiso hasta que decidís (y que el diálogo de Claude sigue usable), y suma «Decidís vos cada pregunta y cada permiso, de a uno.».
  - El README dice lo mismo en la fila «What it writes» y en «Local channel» (regresión de AC51).
  - No queda «próxima versión» en `ui/src` ni en el README.
  - Todo texto nuevo está en castellano con voseo (AC62).
- AC182: Regresiones.
  - `cargo test -p office-core --test waiting_s2 --test qa_s2` pasa.
  - AC50 y AC153 con el control apagado pasan; la tarjeta de Permiso dice «Solo lectura: Agent Office no está habilitado para decidir. Podés activar el control en Opciones.» con «Ir a Opciones».
  - AC44 (a, b), AC47 (a1, b), AC55 (a, b, c), AC59, AC60 y AC167 de preguntas pasan con `--scenario control`.
  - AC48 sigue pasando.
  - AC162 de S13 queda reemplazado por AC45: `--perm` ahora retiene.

## Design decisions and trade-offs
- **El hook `perm`** (en `run_hook`, despacho por el valor de `--ao-control-hook`; el camino `ask` no cambia). El orden:
  1. leer el stdin (5 s, 1 MiB);
  2. si `hook_event_name` no es `PermissionRequest`, si `tool_name` está en `PERM_SKIP = ["AskUserQuestion", "ExitPlanMode"]` o si falta `session_id`, salir sin conectar;
  3. leer `PortFileExt` (sin `snonce`, salir);
  4. comprobar la identidad (ver abajo);
  5. conectar en 300 ms y mandar `perm`;
  6. esperar `held` en 1 s y comprobar su `proof`;
  7. esperar `decide` durante `ms + 1500`;
  8. imprimir `perm_output`.

  Cualquier otra cosa es salir con 0 sin salida. `allow` va **sin `updatedInput`**: Claude ejecuta su propio input, que es el que se mostró (B2 pasó así). Ponerlo haría que Claude volviera a evaluar las reglas.
- **Protocolo (aditivo, `v` 1):**
  - `Request::Perm { v, nonce, sessionId, agentId?, agentType?, toolName, toolInput, tooLong }`;
  - `Reply::Held { ms, proof }` y `Reply::Decide { behavior: "allow"|"deny" }`;
  - `PortFileExt { v, port, pid, nonce, snonce }`. El host lo escribe y el `PortFile` de S13 lo sigue leyendo, porque ignora `snonce`.

  No se agregan campos a `Hold`, `PortFile` ni `RoView`: los tests de S13 los construyen como literales. Con versiones mezcladas, todo termina en «sin decisión»: un host de S13 rechaza `perm` como pedido inválido y un hook de S13 sale enseguida.
- **Identidad del que escucha (pedido de S13 para el allow)**, en capas y sin crates:
  - (a) `peer::same_exe_alive(pid)`: `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` + `QueryFullProcessImageNameW`, con el nombre de archivo igual al de `current_exe()` (sin distinguir mayúsculas). Descarta un `$port` viejo de una app que se colgó, o un pid reusado, **antes de conectar**.
  - (b) `snonce`: un segundo valor aleatorio que solo está en el archivo de puerto (ACL de `%LOCALAPPDATA%`). El host lo devuelve en `held.proof` solo después de recibir el `nonce` correcto. Un servidor intruso recibe el `nonce` del hook pero no conoce el `snonce`, así que no puede probar quién es.
  - (c) Con la pregunta 1 aprobada: `peer::tcp_owner_pid(local, remote)` con `GetExtendedTcpTable(TCP_TABLE_OWNER_PID_CONNECTIONS)` tiene que dar el `pid` del archivo.

  Descartado: un MAC con un hash hecho a mano (cripto casera) y `DefaultHasher` (no es una función criptográfica).
- **El detalle que vale es el del hook, no el del transcript.** `PermissionRequest` no trae `tool_use_id`, y para un subagente el core solo ve la llamada `Agent`. La tarjeta interactiva se arma con `toolName`/`toolInput` de la retención, que es exactamente lo que Claude va a ejecutar (como S13 hace con las preguntas). Si el `toolInput` serializado pasa los 192 KiB (`MAX_PERM_INPUT`), el hook manda `tooLong: true` con `toolInput: null` y el host suelta con el motivo `toolong`, porque no se aprueba lo que no se puede ver entero.
- **Cómo se dibuja (`perm-card.ts`, solo `textContent` y `createTextNode`, nunca HTML):**
  - `command` en un string (Bash, PowerShell y cualquier otra con ese campo): `pre.wcmd` completo, más la `description` como ayuda.
  - `Write`: `code.wpath` + `pre.wcontent`.
  - `Edit`: ruta + `pre.wold`/`pre.wnew` (+ `replace_all`). `MultiEdit`: un par por cambio.
  - Cualquier otra: el nombre (para MCP, `mcp__<srv>__<tool>` con «servidor <srv>») + `pre.wparams` con `JSON.stringify(input, null, 2)`.
  - `visible(s)` muestra los caracteres de control y los invisibles como `⟨U+XXXX⟩`: C0 menos `\t` y `\n`, C1, U+200B–200F, U+202A–202E, U+2060–2064, U+2066–2069 y U+FEFF. Así lo que se ve es lo que corre.
  - Cada `pre` es enfocable (`tabindex=0`, `aria-label`), con alto máximo y scroll. La ayuda «Ves … completo (N caracteres). Recorrelo hasta el final antes de decidir.» sale con más de 120 caracteres.
  - Los redibujos conservan el `scrollTop` de cada `pre` por `data-fid`, para no perder el lugar al recorrer.
- **La tarjeta se asocia por sesión** (no hay `tool_use_id`):
  - El host numera cada retención (`holdId` = `perm-<n>`).
  - La más vieja de la sesión es la interactiva y las demás se cuentan en `p.wmore`. Los botones llevan su `holdId`, y `decide` solo actúa sobre esa retención.
  - Tope de 8 retenciones de permiso por host: las que pasan el tope se sueltan enseguida.
- **Visto y suelto (reconcile):** el worker pasa `office.waiting_for_user()` (sesiones no cerradas con espera Pregunta o Permiso). Una retención está «vista» cuando su sesión aparece en esa lista. Si no la ve en 5 s, se suelta (como S13). Si la vio y la sesión deja de esperar durante 1,5 s seguidos (`PERM_GONE_MS`, contra parpadeos del registro), se suelta con `gone`. Lo normal en B3 es que Claude mate el hook (EOF → `gone`); el reconcile cubre el caso en que no lo hace.
- **Motivo de una tarjeta de Permiso (`permMode`, puro), en este orden:**
  1. control apagado → `off`;
  2. retención viva de la sesión → interactiva;
  3. motivo guardado para la sesión (`timeout`, `released`, `gone`, `toolong`) → ese;
  4. `waitDetail.tool == "ExitPlanMode"` → `plan`;
  5. `since < activatedAt` → `before`;
  6. `since < appStartedAt` → `closed`;
  7. visto hace menos de 1 s → `pending`;
  8. `retried` (como R2);
  9. `down`;
  10. si no, `nohook`.

  Los motivos guardados se borran cuando la sesión lleva más de 5 s sin esperar.
- **Textos (`RO_PERM_TEXT`, de flows con «decidir»):**
  - `off`: «Solo lectura: Agent Office no está habilitado para decidir. Podés activar el control en Opciones.»
  - `before`: «Solo lectura: llegó antes de activar el control. Decidí en Claude; los próximos los decidís acá.»
  - `closed`: «Solo lectura: llegó con Agent Office cerrado y Claude lo pidió solo. Decidí en Claude.»
  - `timeout`: «Se venció el tiempo: decidí en Claude. El hook se liberó y Claude te muestra su propio diálogo (se cambia en config.json, entre 15 y 600 s).»
  - `released`: «Solo lectura: lo mandaste a Claude sin decidir. Decidí allá.»
  - `down`: «El canal con Claude no responde. Decidí en Claude: tu sesión no queda trabada.»
  - `retried`: «El canal volvió. Este permiso ya quedó en Claude: decidí ahí. El próximo se decide acá.»
  - `gone`: «Solo lectura: Claude ya no espera la decisión acá. Decidí en Claude.»
  - `nohook`: «Solo lectura: este pedido no pasó por Agent Office (la sesión puede haber arrancado antes de activar el control). Decidí en Claude.»
  - `toolong`: el texto de AC174.
  - `plan`: «Aprobar un plan se hace en Claude: tiene más opciones que aprobar o rechazar.»
  - `pending`: «Conectando con Claude…».
- **Tarjeta interactiva (F13 y prototipo):**
  - «Pide permiso para usar **<tool>**:» y, si es de un subagente, `p.wagent`;
  - el detalle;
  - `div.wrow` con «Aprobar» (`primary`), «Rechazar» (`danger`) y «Decidir en Claude»;
  - `p.wcountdown`: «Tenés <time data-count-until> para decidir acá y después pasa a Claude. Mientras tanto también podés decidir en Claude: gana lo primero.»;
  - las notas de flows: «Aprobaste el comando en {sesión}. Se ejecuta ahora.» y «Rechazaste el comando en {sesión}. {Main | <rótulo>} lo ve como rechazado.». Si la herramienta no es de comando, dicen «Aprobaste {tool}» y «Rechazaste {tool}».
  - «Decidir en Claude» = `control_release_perm` + el `goClaude` existente + «Liberé la sesión sin decidir: Claude te muestra su propio diálogo.».
- **Subagentes:**
  - Los permisos se retienen y se deciden. El rótulo sale de `store.agent(sid, agentId)?.role.label`, después de `agentType` y, si no hay, «un subagente».
  - **Las preguntas de subagentes siguen sin retenerse (como S13), a propósito:** retener una pregunta traba el diálogo de Claude (B3), y el core no las muestra como Pregunta (no lee el `pending` del subagente): la tarjeta sería un «Permiso» con la llamada `Agent`. No hay una razón fuerte para cambiarlo.
- **El destello de 0,4 s (core):** en la rama del registro de `wait()`, si `main.pending` está vacío y `0 <= now - reg.updated_at < PERM_GRACE_MS` (1.500), no hay espera todavía. Ese vencimiento entra en `next_deadline_ms()`. No cambia ningún test existente (los que usan el registro en `waiting` tienen una llamada pendiente o `updatedAt` 0). Sin arreglarlo no habría riesgo de decidir mal, porque la tarjeta solo es interactiva con una retención de permiso, que nunca se crea para `AskUserQuestion`. Pero se arregla porque es barato y evita un aviso de Windows de «Permiso» falso.
- **Test inestable `control_hook_death_frees_the_hold`:** el único fallo fue justo después de `cargo test -p office-core`, y las dos asserts que pueden fallar dependen del reloj (`wait_for` y la lectura de `ask()`, 3 s). Decisión:
  - subir esos dos presupuestos a 10 s (es más tolerante y no hace más lento a un test que pasa; pregunta 3);
  - en producción, si no se puede lanzar el hilo que vigila el EOF, soltar la retención enseguida con `gone`.

  Antes de tocarlos, el coder reproduce el fallo para confirmar cuál es la assert.
- **Descartados:**
  - asociar la decisión a la `tool_use` del transcript (no hay id y no sirve para subagentes);
  - que el core tome las retenciones como fuente de espera (cambia ADR 0007; solo si el E2E muestra que el registro no pasa a `waiting` mientras se retiene);
  - confirmar antes de aprobar (A14 lo prohíbe).
- **Clases (dependencia blanda de S18):** se reusan `wbody`, `wrow`, `wbtn`, `primary`, `whint`, `wcmd`, `wreason` y `wcountdown`. Las nuevas son `div.wperm`, `p.wagent`, `p.wmore`, `code.wpath`, `pre.wcontent`, `pre.wold`, `pre.wnew`, `pre.wparams`, `p.wlabel`, `p.winvis` y `wbtn.danger`. Las reglas mínimas (`div.wperm pre { max-height: 16em; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere }`) van en el `STYLE` de `control.ts` con `TODO(S18)`, como en S13.

## Risks and edge cases
- **Que el registro no pase a `waiting` mientras el hook retiene:** cada permiso se soltaría a los 5 s sin decidir (seguro, pero inútil). En el 0B el diálogo se vio durante la retención, así que se espera que sí. Es el primer chequeo del E2E (paso 3). Si falla, hay revisión: el core toma las retenciones como fuente de espera (ADR 0017).
- **Decidir en los dos lados a la vez:** gana lo primero que llega a Claude, y la salida tardía se ignora. La tarjeta sale cuando el core deja de ver la espera.
- **`Monitor`:** las docs dicen que `allow` no tiene efecto sobre sus comandos. En ese caso Claude sigue preguntando él, que es seguro.
- **Payloads grandes:** el estado viaja por IPC con cada cambio (hasta 8 × 192 KiB). Si se nota lento en el E2E, se pasa a pedir el detalle por comando.
- **Hook elevado o no:** `OpenProcess` con `QUERY_LIMITED` alcanza entre niveles de integridad del mismo usuario. Si falla, no hay decisión (seguro).
- **`since` de un permiso de subagente:** es el de la llamada `Agent`, así que el reloj de la tarjeta puede mostrar más tiempo del real. Es conocido y queda fuera de alcance.
- **PEDIDO a Codex:** estilizar las clases nuevas y `danger` sin cambiar el markup ni los `data-*`.

## Ordered steps
1. **`peer.rs` (core, `#[cfg(windows)]`, con un stub que da `false`):**
   - `pub fn same_exe_alive(pid: u32) -> bool` y `fn exe_name_matches(image: &str, own: &Path) -> bool` (pura, con tests);
   - con la pregunta 1: `pub fn tcp_owner_pid(local: SocketAddrV4, remote: SocketAddrV4) -> Option<u32>`.
   - `lib.rs`: `pub mod peer;`.
2. **`control.rs` (core):**
   - las constantes `PERM_SKIP`, `MAX_PERM_INPUT = 192 * 1024` y `DENY_MESSAGE`;
   - `Behavior { Allow, Deny }` (en minúsculas), las variantes del diseño y `PortFileExt` + `read_port_file_ext` (pide un `snonce` de 16 hex);
   - `pub fn perm_output(b: Behavior) -> Value` y `fn perm_hook(...) -> Option<()>` con el orden del diseño. `run_hook` despacha por `"perm"`.
   - Tests en `tests/control_perm.rs`: AC171, AC172 (a a e, y f con la pregunta 1), AC174, AC175, el stdin de las docs, `agent_id`, MCP y el ida y vuelta de las líneas nuevas.
3. **`office.rs`:**
   - `const PERM_GRACE_MS: i64 = 1500`, la gracia en `wait()` y `fn perm_grace_deadline(&self) -> Option<i64>` sumada en `next_deadline_ms` (filtrada con `last_now`);
   - `pub fn waiting_for_user(&self) -> Vec<String>`, ordenada.
   - Tests en `tests/wait_grace_s14.rs` (AC178 a a d).
4. **`src-tauri/src/control.rs`:**
   - `Inner.snonce` (de `new_nonce()`); `write_port_file` escribe `PortFileExt`.
   - `St`: `perm_holds: Vec<PermHold>`, `perm_ro: Vec<PermRo>`, `asking: Vec<String>` y `perm_seq: u64`.
   - `Ctl::Decide(Behavior)`.
   - En `handle`, el brazo `Perm`: valida `v`, `nonce`, `safe_id(sessionId)`, que `toolName` no esté vacío y tenga 200 caracteres o menos, y los ids de agente; si no, `bad_request`.
   - `hold_perm`:
     - con el control apagado, `Release`;
     - con `tooLong`, `toolong` + `Release`;
     - con el tope, `Release`;
     - si no, crea la retención, contesta `Held { ms, proof: snonce }` y usa el mismo bucle de espera que `hold`: se extrae a un helper privado sin cambiar el comportamiento de `ask`, y lo cuidan los 14 tests de S13.
   - `pub fn decide(&self, session_id: &str, hold_id: &str, b: Behavior) -> Result<(), String>` (`gone` o `sending`), `pub fn release_perm(&self, session_id: &str, hold_id: &str)` y `pub fn reconcile_perms(&self, asking: &[String])` con las reglas del diseño. `release_all`, `shutdown` y `undo` también cubren los permisos.
   - `ControlStatus` suma `perm_holds: Vec<PermHoldView>` (`sessionId, holdId, agentId, agentType, toolName, toolInput, createdAt, deadline, sending`) y `perm_read_only: Vec<PermRoView>` (`sessionId, holdId, reason, at`).
   - Comandos: `control_decide(app, host, session_id, hold_id, allow: bool)`, que marca `Action::Approve` o `Action::Reject`, y `control_release_perm`.
   - Logs, sin contenido: `control: perm hold started`, `control: perm decided allow|deny`, `control: perm released <Why>` y `control: perm too long released`.
   - Si falla el `spawn` del hilo EOF, `Why::Gone` enseguida (en los dos tipos de retención).
5. **Tests del host:** módulo nuevo `#[cfg(test)] mod perm_tests`, con sus propios helpers: `perm_hold_allow_and_deny`, `perm_held_carries_the_proof`, `perm_release_timeout_and_reasons`, `perm_unseen_released`, `perm_gone_is_debounced`, `perm_too_long_released_with_reason`, `perm_bad_requests_logged`, `perm_many_holds_and_double_decide`, `perm_shutdown_and_undo_release` y `perm_port_file_has_snonce`. Con la pregunta 3: en `mod tests`, `wait_for` y `ask()` pasan de 3 a 10 s.
6. **`lib.rs`:** una línea nueva `control::control_decide, control::control_release_perm,` insertada antes de la línea `control::control_release, …])` (solo agregado). **`worker.rs`:** después del `reconcile` de S13, `c.reconcile_perms(&office.waiting_for_user());` con `// S14:`.
7. **`types.ts` e `ipc.ts`:**
   - `ControlPermHold`, `ControlPermReadOnly` y `PermRoReason`; `ControlStatus.permHolds` y `ControlStatus.permReadOnly`;
   - `controlDecide(sessionId, holdId, allow): Promise<void>` y `controlReleasePerm(sessionId, holdId): Promise<void>`.
8. **`perm-card.ts`:** `export function visible(s: string): { text: string; hidden: number }` y `export function permDetail(h: ControlPermHold, sid: string): HTMLElement[]` (las reglas de dibujo del diseño, con los `data-fid` `cmd:<sid>`, `content:<sid>`, `old:<sid>:<i>`, `new:<sid>:<i>` y `params:<sid>`).
9. **`control.ts`:**
   - `RO_PERM_TEXT`, `export function permMode(...)` y `ALERT` para `down`, `timeout` y `toolong`;
   - en `ControlUi`: `permissionBody(body, s): boolean`, `permReasonFor(s)`, `decide`, `releasePerm`, un `sentPerm` por sesión (10 s de «Enviando…», salvo que aparezca otra retención) y `scrollPos: Map<string, number>`, que se reaplica en `restoreScroll(root)`;
   - `scheduleCheck` también cuenta las esperas de Permiso (clave `perm:<sid>`);
   - las reglas de `STYLE`.
10. **`panel.ts`:** en la rama de Permiso, `if (this.control.permissionBody(body, s)) return body;`; si no, el `permissionBody` de solo lectura actual + `permReasonFor` + `RO_PERM_TEXT` (con `pending` sin botones, «Ir a Opciones» en `off` y «Reintentar canal» en `down`). Después de `render`, `control.restoreScroll(this.body)`.
11. **`options.ts` (línea 208), `optin-dialog.ts` (líneas 106, 126 y 160) y `README.md` (fila «What it writes», «Local channel» y el párrafo siguiente):** los textos de AC181. Los permisos quedan retenidos hasta decidir, con el mismo timeout. El diálogo de Claude sigue usable y gana lo primero. Se aclaran los subagentes y las herramientas que pasan de largo.
12. **`simulate.mjs`:** el escenario `perm` de Preparación. `bash300` es `echo INICIO-AO-S14; echo <relleno>; echo FINAL-DISTINTO-<n>`, de 300 caracteres exactos. `huge` es un `Write` de 300 KiB. `--registry-first` escribe el registro 400 ms antes de la línea `AskUserQuestion`.
13. **Verificación:** tests, builds y AC168 a AC182 con lo simulado. Después, con el usuario, el E2E de abajo (AC45, AC46, AC49, AC59, AC60, AC176 y AC179 con Claude real). Al cerrar, ADR 0017.

## Open questions and assumptions
1. **Para el usuario:** ¿sumamos la feature `Win32_NetworkManagement_IpHelper` a `windows-sys` en `crates/office-core/Cargo.toml` (una línea, sin crate nuevo, `Cargo.lock` igual) para que el hook compruebe además que el `pid` del archivo es el **dueño del puerto**? Sin ella quedan las capas (a) y (b), que ya descartan el `$port` viejo y el servidor intruso. Recomendado: sí.
2. **Para el usuario:** `ExitPlanMode` (aprobar un plan) queda en Claude, con el motivo `plan`: su diálogo tiene más opciones que aprobar o rechazar, y `allow` necesitaría `updatedInput`. `AskUserQuestion` pasa por el hook de preguntas de S13. Recomendado: dejarlos así.
3. **Para el usuario:** para endurecer `control_hook_death_frees_the_hold`, se cambian dos helpers de un test existente (`wait_for` y `ask()`, de 3 a 10 s). Es la única excepción a «los tests existentes no se modifican». Recomendado: sí. Si no, el test queda igual y el tester re-corre hasta 3 veces.
4. **Para el usuario:** el E2E se repite como en S13, en `C:\dev\ao-s13`, con los transcripts reales en solo lectura y los hooks solo en ese proyecto. Además, se le pide a Claude ejecutar comandos inofensivos que crean archivos en `C:\dev\ao-s13`, y un `WebFetch` a `https://example.com` que se **rechaza**.
5. **Supuestos:**
   - el `agent_id` del hook es el mismo id de archivo de subagente que usa el core (si no, se ve `agent_type`);
   - el mensaje de `deny` lo lee el modelo, no el usuario;
   - AC10 no cambia: «Pregunta» sigue apagada y «Permiso» sigue avisando por AC7, y con la gracia del core ya no hay aviso falso.

## Memory
- **ADR 0017 (al cerrar), «Decidir permisos desde la app»:**
  - protocolo `perm`/`held`/`decide`, con `allow` sin `updatedInput`;
  - el detalle autoritativo es el del hook;
  - la asociación es por sesión, con `holdId`;
  - la identidad del que escucha va en capas (exe vivo, `snonce` y, si se aprueba, dueño del puerto);
  - `AskUserQuestion` y `ExitPlanMode` pasan de largo;
  - gracia de 1,5 s del registro en el core.

  Actualiza la nota «para S14» de ADR 0015.
- Lección: el stdin de `PermissionRequest` no trae `tool_use_id`. Para asociar una decisión a lo que se ve, se usa el input del propio hook y no el transcript. Fuente: planificación de S14 (docs de hooks).
- Lección: los literales de struct en tests existentes congelan los tipos del protocolo. Para extenderlo sin tocar tests, se agregan variantes y tipos nuevos, no campos. Fuente: planificación de S14 (`PortFile`, `Reply::Hold` y `RoView` en tests de S13).

Fuentes externas: [Hooks reference](https://code.claude.com/docs/en/hooks) (entrada y salida de `PermissionRequest`, sin `tool_use_id`, `agent_id`, `updatedInput` para `AskUserQuestion`/`ExitPlanMode` y `Monitor`), [QueryFullProcessImageNameW en windows-sys 0.59](https://docs.rs/windows-sys/0.59.0/windows_sys/Win32/System/Threading/fn.QueryFullProcessImageNameW.html) y [GetExtendedTcpTable](https://docs.rs/windows-sys/0.59.0/windows_sys/Win32/NetworkManagement/IpHelper/fn.GetExtendedTcpTable.html).

## E2E con Claude real: pasos exactos (los corre el orquestador con el usuario presente, después del tester)

Reglas (como en S13):
- Los hooks se escriben **solo** en `C:\dev\ao-s13\.claude\settings.json`. Se anota el hash de `~\.claude\settings.json` (H_real) al empezar y al terminar, y nunca se abre un `*.key`.
- R es el release `--no-bundle` de `$env:TEMP\ao-claude-target`, con `AGENT_OFFICE_SETTINGS_PATH=C:\dev\ao-s13\.claude\settings.json`, sin `AGENT_OFFICE_CLAUDE_DIR`, con `AGENT_OFFICE_LOG=debug`, `APPDATA` y `LOCALAPPDATA` temporales y CDP en loopback.
- `$cmd300` es un comando bash de 300 caracteres que empieza con `echo INICIO-AO-S14;` y termina con `; echo FINAL-DISTINTO > C:/dev/ao-s13/aprobado.txt`. Su versión de rechazo termina en `rechazado.txt`.

1. **Preparar.** AC165 otra vez (versión 2.1.139 o más) y H_real. Comprobar que `C:\dev\ao-s13\.claude\settings.json` tiene el hash H_orig y que no hay reglas `allow` para Bash, Write, Edit ni WebFetch (tampoco en `settings.local.json`). Borrar `hola.txt`, `aprobado.txt`, `rechazado.txt`, `nota.txt` y `sub.txt`.
2. **Activar** el control en R (el aviso de AC181 dice que los permisos se deciden acá) y abrir una sesión **nueva** de `C:\dev\ao-s13` en modo `default`.
3. **El registro durante la retención (frenar si falla).** Pedir «ejecutá con Bash: `echo hola-s14 > C:/dev/ao-s13/hola.txt`» (un `echo` solo lo autoriza Claude Code por ser de solo lectura y nunca pasa por `PermissionRequest`; hace falta un comando que escriba un archivo). Comprobar que el diálogo de Claude aparece, que la tarjeta queda interactiva y **sigue así más de 6 s** (sin `control: hold without wait` en `$dlog`), y que el diálogo de Claude sigue usable. Aprobar desde la app. Si la tarjeta se suelta a los 5 s, frenar y pasar a revisión (Risks, primer punto).
4. **AC45, aprobar.** Pedir «ejecutá exactamente este comando con Bash: `$cmd300`».
   - La tarjeta muestra los 300 caracteres (recorrer con el teclado hasta el final) y la línea de tiempo muestra 60 o menos.
   - Un toque en «Aprobar»: el diálogo de Claude se cierra solo, `aprobado.txt` existe 2 s o menos después del clic, el transcript tiene el resultado y hay `act approve` en `$ulog`.
   - A los 5 s, 0 procesos del hook.
5. **AC45, rechazar.** Lo mismo con la variante de rechazo y «Rechazar»: `rechazado.txt` no existe, Main dice que lo rechazaron y sigue, y hay `act reject`.
6. **AC173 con Claude real.**
   - «Creá `C:\dev\ao-s13\nota.txt` con 3 líneas que digan uno, dos, tres»: la tarjeta muestra la ruta y el contenido. Aprobar: el archivo existe.
   - «En nota.txt cambiá dos por DOS»: la tarjeta muestra «Antes» y «Después». Rechazar: el archivo queda igual.
   - «Traé https://example.com con WebFetch»: la tarjeta muestra WebFetch y los parámetros. Rechazar.
7. **AC176.** «Lanzá un subagente general-purpose que ejecute con Bash `echo sub > C:/dev/ao-s13/sub.txt`». La tarjeta dice «Lo pide … (subagente)». Aprobar: `sub.txt` existe.
8. **B3 y AC179 (c).** Pedir otro comando; con la tarjeta interactiva, decidir «No» en el diálogo de Claude. La tarjeta sale en 2 s o menos, gana la decisión de Claude, y a los 5 s hay 0 procesos del hook.
9. **AC179 (g) y (f).** Otro permiso: «Decidir en Claude» (`released`, Claude al frente, se decide ahí). Reiniciar R con `controlTimeoutSeconds: 15` en `$ad\agent-office\config.json`. Otro permiso sin tocar nada: la cuenta llega a 0:00, la tarjeta pasa a `timeout` y el diálogo de Claude se usa para decidir.
10. **AC46 y AC59 (b, c).** Cerrar R y pedir un comando nuevo: el diálogo de Claude sale al instante y hay 0 procesos del hook a los 5 s. Sin contestar, abrir R: la tarjeta dice `closed`. Decidir en Claude. El permiso siguiente es interactivo.
11. **AC179 (h).** Borrar `$la\agent-office\control.port` y pedir un permiso: Claude pregunta al instante y la tarjeta muestra `down` con «Reintentar canal». Reintentar: `retried`. El siguiente es interactivo.
12. **AC59 (a).** «Deshacer control…» (variante exacta: hash = H_orig). Pedir un permiso sin contestar, activar y mirar: `before`. Decidir en Claude. El siguiente, en una sesión **nueva** si los hooks no se recargan, es interactivo.
13. **AC49 y AC178.** Durante los pasos 4 a 7, `Get-NetTCPConnection -State Listen -OwningProcess <pid de R>` muestra solo 127.0.0.1 y `measure-resources.ps1 -Network` da `remoteConnections` 0. Hacer una pregunta con AskUserQuestion y contestarla desde la app (regresión de AC44). Mientras tanto, la tarjeta nunca pasa por «Permiso».
14. **Cierre.** «Deshacer control…»: hash = H_orig, el `.bak` queda y hay 0 procesos del hook. `Get-FileHash ~\.claude\settings.json` = H_real.

## Aprobación (2026-12-03)
Respuesta textual del usuario: «Sí, aprobado», con las 4 recomendaciones de Open questions en «sí»:
1. Se suma la feature `Win32_NetworkManagement_IpHelper` a `windows-sys` en `crates/office-core/Cargo.toml` (una línea, sin crate nuevo, `Cargo.lock` igual) para comprobar que el pid es dueño del puerto.
2. `ExitPlanMode` se decide solo en Claude.
3. Excepción aceptada: las dos esperas de 3 s de `control_hook_death_frees_the_hold` (y su par) en el módulo de tests de `src-tauri/src/control.rs` pasan a 10 s.
4. E2E autorizado en `C:\dev\ao-s13`, con comandos inofensivos que crean archivos ahí y un `WebFetch` a `https://example.com` que se rechaza.
- 2026-12-03, segunda excepción aprobada por el usuario («Sí, cambiala»): en `control_hook_death_frees_the_hold`, `w.shutdown(...).unwrap()` pasa a `let _ = w.shutdown(...)`. La causa del flake no era el tiempo: tras `drop(r)` la conexión puede estar cerrada y `shutdown` da `NotConnected` (os error 10057); fallaba también en e173258 (5 de 30).

## Verification (2026-12-03)

Tester: Claude (QA S14), rama `functional`, HEAD `e173258` con S14 sin commitear. R = `release` nuevo de `$TEMP\ao-claude-target` (`npx --prefix ui tauri build --no-bundle`, exit 0). Evidencia en `target/qa-s14/` (salidas `*.txt`, arneses en `harness/`, corridas en `run/`; los arneses `s13_*.mjs` son los de S13 sin cambios). Todo con `AGENT_OFFICE_CLAUDE_DIR`, `APPDATA` y `LOCALAPPDATA` sintéticos y CDP en loopback; nunca se leyó ni escribió el `~/.claude` real ni se abrió un `*.key`. Hash de `~\.claude\settings.json` real al empezar y al final: `7412AD1041378F60F2ED3C562BC0473155027EA14E6FE9B56406BF16DDB1C862` (igual). Sin procesos míos vivos al terminar. Tests nuevos del tester: `crates/office-core/tests/qa_s14_perm.rs` (4 tests + 1 helper).

| AC | Resultado | Evidencia |
|---|---|---|
| AC45 | pass (E2E queda para el orquestador) | `tmain.txt`. `--tool bash300`: la tarjeta aparece 145 a 237 ms después de `WRITE`. `div.wperm[data-control=perm]` con `strong` «Bash», `pre.wcmd` de 300 caracteres igual al comando del transcript (termina en `FINAL-DISTINTO-1`), `tabindex=0`, `aria-label` «Comando completo»; con `scrollTop = scrollHeight` los últimos 20 caracteres quedan dentro del recuadro (el comando entra sin scroll en el panel: 109 de 109 px). `p.whint` con la `description`. Línea de tiempo (pestaña Sesión): 60 caracteres. «Aprobar»: `HOOK-END exit=0` 15 ms después del clic, `out` igual a `EXPECT allow`, 0 `dialog[open]` durante la espera, nota «Aprobaste el comando en Sim Perm0. Se ejecuta ahora.». «Rechazar»: 15 ms, `out` igual a `EXPECT deny`, nota «…Main lo ve como rechazado.». Sin controles `input/select/textarea` en la tarjeta. |
| AC46 (simulado) | pass | `ac59.txt`. App cerrada (matada, `$port` viejo con pid muerto): `HOOK-END exit=0 out=""` 32 a 53 ms (8 corridas, máx. 53 ms), 38 y 33 ms con y sin archivo de puerto. La parte «diálogo de Claude sale al instante / 0 procesos a los 5 s» es del E2E (con el simulador: 0 procesos del hook al final). |
| AC49 | pass | `ac49.txt`. `Get-NetTCPConnection -State Listen -OwningProcess <pid>`: solo `127.0.0.1:<puerto>` (en el árbol, el único otro es mi CDP en 127.0.0.1). `measure-resources.ps1 -Network` durante AC45 y AC44: `remoteConnections` 0, `remotes` []. Con una retención de la sesión 0 abierta: `hola`, `perm` con nonce equivocado, `perm` sin `toolName`, `perm` con `sessionId` de 300 caracteres y 9 casos más (toolName vacío y de 201, `v:2`, id con espacio, `agentId` `../../x`, bytes binarios, línea de 300 KiB, `decide` y `kind` ajenos): cierre sin una sola respuesta, una línea `control: bad request` cada uno (13 de 13), sin retención ni tarjeta nuevas, la retención de la sesión 0 intacta y después aprobada en 15 ms. |
| AC59 | pass | `ac59.txt`. (a) control apagado: `--tool bash` da `NO-HOOK`, tarjeta `off` con el texto exacto y «Ir a Opciones»; al activar con el permiso pendiente: `p.wreason[data-reason=before]` («Solo lectura: llegó antes de activar el control. Decidí en Claude; los próximos los decidís acá.»), sin tarjeta interactiva. (b) app cerrada: sale sin decidir; al abrir: `closed`. (c) el siguiente `--tool bash` es interactivo y se decide (aprobar 14 ms, rechazar 14 ms). Nota: con varias sesiones esperando, la tarjeta de la segunda está colapsada hasta abrir su cabecera (acordeón de S13). |
| AC60 | pass | `tmain.txt`. Tras el primer clic, a los 120 ms los 3 botones están `disabled` y «Aprobar» dice «Enviando…». Doble clic: 1 línea `control: perm decided` y 1 `act approve`. «Rechazar» tiene el texto y las clases `btn--danger danger`. Con S13: flechas en radios y «Enviando…» siguen (`s13-t44.txt`). |
| AC168 | pass | `ac168.txt`: `cargo test -p office-core` exit 0 (258 tests ok); `control_perm` (17), `wait_grace_s14` (8) y `control_hook_subagent_and_other_tools_do_not_connect` pasan. |
| AC169 | **fail parcial** (ver Failures 1) | `ac169-lib.txt`: `cargo test -p agent-office --lib` exit 0, 48 ok y 1 ignored, con los 10 `perm_*`. 60 corridas de `cargo test -p agent-office --lib control_` con `cargo test -p office-core` en paralelo (3 lotes de 20, `ac169-runs-batch*.txt`): 59 ok. `control_hook_death_frees_the_hold` (el endurecido): 0 fallos de 60. Una corrida (lote 1, corrida 9) falló otro test: `control_shutdown_releases_all` (`src-tauri/src/control.rs:1514`, «nobody listens any more»). Sin carga no se reproduce (80 corridas aisladas y 100 de `control_` con 8 y 12 quemadores de CPU: 0 fallos). |
| AC170 | pass | `ac170.txt`, `release.txt`. `npm --prefix ui run build`, `cargo build -p agent-office` y R: exit 0. `git diff e173258 --stat` sobre `Cargo.lock`, `ui/package.json`, `capabilities`, `tauri.conf.json`, `styles.css`, `sidebar.ts`, `tooltip.ts`, `usage-panel.ts`, `flow-panel.ts` y `ui/src/scene`: vacío. `Cargo.toml`: solo `crates/office-core/Cargo.toml`, 1 línea (la feature `Win32_NetworkManagement_IpHelper`). Líneas `-` de contenido en `lib.rs`, `worker.rs`, `ipc.ts`, `types.ts`, `main.ts` y `simulate.mjs`: 0. `grep innerHTML|outerHTML|insertAdjacentHTML` en `perm-card.ts` y `control.ts`: 0. |
| AC171 | pass | `perm_output_is_exact` (control_perm.rs). En R: `out` de aprobar y rechazar es igual, byte a byte (canon), a `EXPECT allow`/`EXPECT deny` y es una sola línea con exit 0 (`tmain.txt`). |
| AC172 | pass | Tests (a) a (f) de `control_perm.rs` ok (`ac168.txt`). Extras en `qa_s14_perm.rs` (`qa_s14_perm.txt`): 14 respuestas mal formadas (basura, `{}`, `held` con prueba numérica, vacía o con otra capitalización, `decide` con `behavior` desconocido, en mayúsculas o ausente, `answer`, `pong`, línea de 300 KiB sola o después de un `held` válido, línea vacía antes del `decide`); un oyente en **otro proceso** del mismo exe que conoce `nonce` y `snonce` y dice `allow`, con el pid del archivo de puerto de este proceso: sin salida (y con su propio pid, el mismo oyente sí pasa: el arnés vale); stdin de 2 MiB, vacío, `[[[`, arreglo, `tool_name` numérico: sin salida en menos de 1,5 s y sin conectar. En R (`ac172-R.txt`): (d) `$port` viejo de la app matada + oyente Node que conoce nonce y snonce y dice `allow`: `exit=0 out=""` 33 ms, 0 conexiones; (e) pid de un `cmd.exe` vivo: 22 ms, 0 conexiones; (f) pid de la app viva pero puerto de mi proceso Node (con nonce y snonce): `out=""`, se conecta 1 vez pero no recibe ni una línea (el nonce no se filtra); (g) app real con `snonce` equivocado en el archivo: `out=""`, la retención se suelta (`hook ended by the hook`); (h) `nonce` equivocado: `out=""` y `control: bad request`. Un `Decide` «de otra sesión o pedido» no existe en el protocolo: el hook solo lee la respuesta de su propia conexión. |
| AC173 | pass (con una nota) | `tmain.txt`. `bash`: `pre.wcmd` y `p.whint` con la `description`. `write` (2.000 líneas): `code.wpath` `C:\sim\proyecto\nota.txt`, `pre.wcontent` con `scrollHeight` 35.083 > `clientHeight` 208 y `tabindex=0`. `edit`: ruta, `wold` «dos», `wnew` «DOS» y «Reemplaza todas las apariciones.». `multiedit`: 2 pares (`uno`/`UNO`, `tres`/`TRES`). `webfetch`: `strong` «WebFetch» y `pre.wparams` con sangría de 2. `mcp`: `strong` `mcp__demo__lookup`, `p.wlabel` «servidor demo», `pre.wparams` con sangría de 2. `inject`: `#panel img` 0, `#panel script` 0, `<b>` 0, el texto literal (`<img src=x onerror=alert(1)></pre><script>alert(2)</script> echo ⟨U+202E⟩evil`), sin el U+202E crudo, y `p.winvis` presente. **Nota:** `pre.wparams` conserva el JSON pero con las claves en orden alfabético (`{"prompt","url"}` en vez de `{"url","prompt"}`), porque el `Value` del hook no conserva el orden de inserción; el contenido es el mismo. |
| AC174 | pass | `tmain.txt`. `huge` (300 KiB): `HOOK-END exit=0 out=""` ms=79 (84 ms desde `WRITE`); `p.wreason[data-reason=toolong]` con «Es demasiado largo para mostrártelo entero acá: decidí en Claude.» (`role=alert`) y solo «Ir a Claude», sin Aprobar/Rechazar. Test del core `perm_input_too_long_is_sent_as_such` ok. |
| AC175 | pass | `tmain.txt`. `ask` y `plan`: `exit=0 out=""` en 52 y 49 ms, 0 líneas `control:` nuevas en `$dlog`. La tarjeta de `ExitPlanMode` muestra `data-reason=plan` con su texto. |
| AC176 | pass (con una nota) | `tmain.txt`. `--sub --tool bash`: `p.wagent` «Lo pide Coder (subagente).» (el rótulo del `AgentView`), aprobar 13 ms con `MATCH allow`. `--scenario control --step a` con `agent_id`: sale sin conectar, 28 a 33 ms y 0 conexiones (`s13-t156.txt`). **Nota:** el texto lleva un punto final que el plan no pide. |
| AC177 | pass | `tmain.txt`. `--count 2`: se ve el más viejo (`perm-12`), interactivo, con `p.wmore` «Hay 1 permiso más esperando en esta sesión: aparece cuando decidas este.»; «Aprobar» decide solo ese (HOOK-END 12 ms), el segundo (`perm-13`, otro comando) aparece 58 ms después y se rechaza aparte; los dos `MATCH` correctos (allow, deny). `control_decide` con un `holdId` ya decidido: error `"gone"` y 0 procesos del hook. Extra (`cap8.txt`): con 10 permisos, 8 retenidos («Hay 7 permisos más…») y 2 soltados al instante con `control: perm hold cap reached; released`; los 8 se rechazan, sin colgados; el estado pesa 186 KB y la UI responde en 3 ms. |
| AC178 | pass | Tests de `wait_grace_s14.rs` (a, b, c, d) ok. En R (`ac178-R.txt`): `--tool ask --registry-first` con el canal caído (y también con el canal arriba), muestreo de `.wbadge` cada 50 ms durante 3 s: 66 muestras, `.wbadge.permission` 0 (se ve `-` mientras la espera no existe y después `question`), sin líneas `notify` en `$ulog`. |
| AC179 | pass | `ac179.txt`, `ac179a.txt`. (a) cerrar la ventana: 80 a 91 ms desde el `PostMessage` hasta `HOOK-END exit=0 out=""` (511 a 580 ms incluyendo la compilación `Add-Type` de PowerShell, 3 corridas), `$port` borrado, 0 procesos. (b) «Deshacer control…» con retención: 315 ms después de confirmar (42 ms en otra corrida), tarjeta `off`, 0 procesos. (c) `--decide-in-claude 3`: hook muerto a los 3.037 ms, la tarjeta interactiva sale 9 a 63 ms después del `tool_result` (queda la de solo lectura `gone` mientras el registro sigue esperando), 0 procesos a los 5 s. (d) retención sin espera: suelta a los 5.065 y 5.073 ms con `control: hold without wait` y sin contenido. (e) registro `busy` y resultado con el hook vivo: suelta 1.627 y 1.665 ms después (rango pedido 1,5 a 3 s). (f) `controlTimeoutSeconds: 15`: `time[data-count-until]` de 0:14 a 0:00, `HOOK-END` a 15.080 y 15.087 ms, `p.wreason[data-reason=timeout]` (`role=alert`) con el texto de permisos y sin cuenta. (g) «Decidir en Claude»: `HOOK-END` 35 a 47 ms después del clic, `released`, `act goto-claude`, nota «Liberé la sesión sin decidir…». (h) sin `$port`: `HOOK-END` 39 ms, `down` con «Reintentar canal»; al reintentar `retried`, y el siguiente permiso es interactivo (aprobado). |
| AC180 | pass | `tmain.txt`. Después de AC45, AC173, AC174, AC175, AC176 y AC177 en la misma app: `$ulog`, `$dlog` y `control-state.json` no contienen ninguno de los 25 textos buscados (comandos, `echo control-s14`, `INICIO-AO-S14`, `FINAL-DISTINTO`, rutas, `nota.txt`, `Bash`, `Write`, `Edit`, `MultiEdit`, `WebFetch`, `mcp__demo__lookup`, `example.com`, `onerror`, etc.). `$ulog`: 17 líneas, 17 cumplen `$re`, con `act approve s=…` (4) y `act reject s=…` (8). `$dlog`: solo `control: perm hold started`, `perm decided allow|deny`, `perm released <Why>` y `perm too long released`. En AC172 también: solo `bad request`/`hold started`/`ended by the hook`. |
| AC181 | pass | Fuente y DOM. Opciones (`s13-t153.txt`, `s13-t43.txt`): «Aprobar o rechazar permisos: disponible». El aviso (`optin-dialog.ts`): el hook retiene el permiso hasta que decidís en Agent Office, el diálogo de Claude sigue usable («gana lo primero»), y «Decidís vos cada pregunta y cada permiso, de a uno.». README: la fila «What it writes» y «Local channel» dicen lo mismo (retención, `ExitPlanMode`/`AskUserQuestion` fuera, identidad del que escucha). `grep "próxima versión"` en `ui/src` y README: 0. Voseo en todo el texto nuevo. |
| AC182 | pass | `cargo test -p office-core --test waiting_s2 --test qa_s2`: 14 y 9 ok. Con R y los arneses de S13: AC50 y AC153 con el control apagado (`s13-t50.txt`, `s13-t153.txt`: sin puerto, estado ni procesos, 0 controles, tarjetas `off` con «Ir a Opciones»; la de Permiso dice el texto exacto, `ac59.txt`); AC44 (a, b) y AC47 (a1, a2, b) (`s13-t44.txt`: 19 ms hasta `HOOK-END`, `MATCH answers-a/b true`); AC55 (a, b, c) (`s13-t55.txt`: 15.067 ms, `down` a 1.234 ms, interactiva a 152 ms); AC59 y AC167 de preguntas (`s13-t59.txt`, `s13-t167.txt`); AC156 (`s13-t156.txt`); AC158 (`s13-t158.txt`, cerrar ventana 1.076 ms con el arranque de PowerShell incluido); AC43, AC48 y AC155 (`s13-t43.txt`). `--perm` de S13 ahora retiene (AC162 reemplazado por AC45). |

### Failures
1. **AC169, design (el criterio no cubre todo el flake), menor.** Sobre 60 corridas del comando del criterio, 59 pasan; una (lote 1, corrida 9) falló `control::tests::control_shutdown_releases_all`: `src-tauri/src/control.rs:1514`, «nobody listens any more» (`control::connect(pf.port).is_err()` justo después de `shutdown()`). Es un test de S13, sin tocar en S14 (`git diff` sin líneas `-` sobre él), y `shutdown`/`stop_listener` (`control.rs:420-432`) son idénticos a `e173258`: `stop_listener` marca `stop`, hace una conexión para despertar el `accept` y vuelve antes de que el hilo del `accept` suelte el `TcpListener`, así que bajo carga el puerto puede seguir aceptando un instante. El test endurecido (`control_hook_death_frees_the_hold`) dio 0 fallos de 60. El plan decide solo ese test (pregunta 3 y segunda excepción) y no dice qué hacer con este: hace falta decidir si se endurece también (por ejemplo, esperar con `wait_for` a que `connect` falle, que es otra excepción a «tests existentes sin modificar») o si «20 de 20» se acota a `control_hook_death_frees_the_hold`. No toca producción: afecta solo a la confiabilidad del test.
2. **Informativo, design, bajo (AC173).** `pre.wparams` muestra las claves en orden alfabético y no en el de Claude (`serde_json::Value` sin `preserve_order`). No cambia el contenido; si el orden importa para «lo que se ve es lo que corre», habría que pedirle a la UI el orden original o activar esa feature (otra línea de `Cargo.toml`).
3. **Informativo, design, bajo (AC176).** `p.wagent` termina en «(subagente).» con punto; el plan escribe «Lo pide <rótulo> (subagente)» sin punto.
4. **Informativo.** Un `decide` completo sin el `\n` final, de un oyente que ya pasó las tres capas (exe vivo, dueño del puerto y prueba `snonce`), se acepta (el lector toma la línea al EOF). No abre ninguna puerta a un impostor; solo queda anotado.
5. **Informativo (pre-existente, S13).** Con varias sesiones esperando, la tarjeta interactiva de la segunda está colapsada hasta abrir su cabecera, así que decidir ese permiso exige un toque más para expandirla. Es el acordeón de S13 y vale igual para preguntas.

### Fuera de lo verificado (E2E con Claude real, del orquestador)
`aprobado.txt`/`rechazado.txt` creados o no, Main viendo el rechazo, B3 con el diálogo de Claude real, el hook exec de Claude real y el `permission_suggestions`/`Monitor`, el comportamiento de `PermissionRequest` para subagentes con un `agent_id` real, que el registro pase a `waiting` mientras el hook retiene (riesgo 1), los avisos de Windows (toast) y el diálogo del firewall. No se probó AC63 (desinstalador) en este corte: S14 no toca el instalador.

## Revisión tras el E2E con Claude real (2026-12-03)

El E2E con Claude real pasó: el riesgo 1 (el registro marca `waiting` mientras el hook retiene un permiso de Main: la tarjeta siguió interactiva 17 s), AC45 aprobar y rechazar con 300 caracteres, tarjetas de Write y Edit, WebFetch de un subagente en **primer plano** (retenido y rechazado desde la app), B3 (rechazar en Claude), «Decidir en Claude», el timeout de 15 s, app cerrada (`closed`), canal caído y reintento (`down`, `retried`, y el siguiente interactivo), antes de activar (`before`) y deshacer `Exact`. Quedan dos arreglos. Es el ciclo 1 de 2.

**Corrección del paso 3 del E2E (ya editado arriba):** un `echo` solo lo autoriza Claude Code por ser de solo lectura y nunca llega a `PermissionRequest`. El paso usa `echo hola-s14 > C:/dev/ao-s13/hola.txt` (y el paso 1 borra `hola.txt`).

### F1. Permiso de un subagente en segundo plano (design)
- **Falla:** Main lanzó un `general-purpose` **en segundo plano** (`Async agent launched successfully`) y terminó su turno. El permiso de Bash del subagente llegó al hook y se retuvo (`control: perm hold started`), pero a los 5 s el host registró `control: hold without wait` y lo soltó como `Gone`; Claude mostró su propio diálogo. Causa: con el turno de Main cerrado y un subagente trabajando, `Session::wait()` devuelve `None` (`subs_blocking`), así que `waiting_for_user()` no incluye la sesión, `reconcile_perms` nunca marca la retención como vista y `wait_for_end` aplica `unseen_ms` (5 s). Tampoco hay tarjeta: `store.waiting()` solo lista sesiones con `wait`.
- **Por qué la regla de 5 s no vale para permisos:** nació para preguntas, cuyo diálogo de Claude **sí queda trabado** mientras el hook retiene (una retención huérfana atraparía al usuario). El diálogo de un permiso **no se traba** (B3): una retención sin tarjeta cuesta, como mucho, una espera de `controlTimeoutSeconds` en la que el usuario decide en Claude y Claude mata el hook (EOF). Las retenciones de permiso se liberan por: decisión, timeout, EOF del hook, «Decidir en Claude», deshacer, apagar o cerrar la app, el tope de 8, y, solo si la sesión **sí fue vista** esperando, que deje de esperar 1,5 s (`PERM_GONE_MS`, sin cambios: es el caso de Main).
- **Decisión (el cambio más chico):** la tarjeta la maneja la retención misma, sin tocar el core ni `worker.rs`.
  1. **Host (`src-tauri/src/control.rs`):** `Inner` suma `perm_unseen_ms: Option<u64>`. `wait_for_end` recibe un parámetro `unseen_ms: Option<u64>` (la pregunta pasa `Some(inner.unseen_ms)`, igual que hoy; `hold_perm` pasa `inner.perm_unseen_ms`); con `None` no hay vencimiento por «no vista». Se extrae el cuerpo de `with` a `fn with_perm(paths, timeout_s, invalid, hold_ms, unseen_ms, perm_unseen_ms: Option<u64>, notify)` y `with(...)` delega con `Some(unseen_ms)`: **la firma de `with` y su comportamiento no cambian**, así que los tests existentes (incluido `perm_unseen_released`) pasan sin tocarse. `ControlHost::start` llama a `with_perm(..., HOLD_UNSEEN_MS, None, notify)`. La línea `control: hold without wait` queda solo para preguntas. `reconcile_perms` no cambia.
  2. **UI, qué se muestra (`ui/src/control.ts`):** función pura `export function withHeldPerms(waiting: SessionView[], all: Iterable<SessionView>, st: ControlStatus | null): SessionView[]`. Con el control encendido (`st.state !== "off"`), para cada sesión de `all` con `status !== "closed"` y al menos un `st.permHolds` con su `sessionId` **cuyo `wait` sea `null` o `finished`**, devuelve una copia con `wait = { reason: "permission", since: <createdAt de la retención más vieja> }` y `waitDetail = { kind: "tool", tool: <toolName de esa retención>, command: null, target: null, truncated: false }`; reemplaza a la de `waiting` si ya estaba (la de «Terminó» deja paso al permiso) y reordena por `since` y `id`, como `store.waiting()`. Las sesiones con espera `question` o `permission` del core **no se tocan**: las preguntas y los permisos de Main siguen exactamente igual. Una retención cuya sesión no está en el store, o está cerrada, no genera tarjeta (nadie puede verla; Claude sigue con su diálogo y el EOF la libera).
  3. **UI, cómo se dibuja (`ui/src/panel.ts`):** método nuevo `cards(): SessionView[]` (público) = `withHeldPerms(this.store.waiting(), this.store.sessions.values(), this.control.status)`. `render()` y `renderAhora()` usan `this.cards()` donde hoy usan `this.store.waiting()` (el contador de la píldora, `announce`, la firma y la lista). La tarjeta es la de «Permiso» de siempre, en la lista «Te esperan» de la pestaña Ahora, ordenada por `since`: cabecera con el título y el proyecto **de la sesión** (`s.title`, `s.project`) y la insignia «Permiso»; el cuerpo es `control.permissionBody`, es decir la tarjeta interactiva de S14 (herramienta, detalle del hook, `p.wagent` «Lo pide <rótulo> (subagente).», Aprobar, Rechazar, «Decidir en Claude» y la cuenta). La tarjeta existe solo mientras exista la retención: al decidir, soltar, morir el hook, vencer el timeout, deshacer o cerrar, la retención sale del estado y la tarjeta se va en el mismo redibujo (no queda tarjeta de solo lectura, porque el core no tiene espera que explicar; el diálogo de Claude sigue ahí).
  4. **Reloj y limpieza (`ui/src/main.ts`):** `refreshWaits` usa `panel.cards()` para `syncWaitClock` y para `control.scheduleCheck` (si no, la cuenta regresiva no corre y `scheduleCheck` borraría el scroll y los «Enviando…» de la tarjeta). El callback de `new ControlUi(...)` suma `syncWaitClock(panel.cards().length > 0 && !isHidden())` (una retención nueva llega sin delta del core). `pills.update(store.waiting(), ...)` y los marcadores del 3D **no cambian**: una espera que el core no ve no pone marcador en el 3D (fuera de alcance).
- **Preguntas:** sin cambios (5 s, `hold without wait`, el diálogo queda trabado). **Permisos de Main:** sin cambios (se ven en `asking`, 1,5 s de `gone`, tarjeta del core). **Preguntas de subagentes:** siguen sin retenerse.
- **Descartado:** (a) que el core derive una espera desde las retenciones (cambia ADR 0007 y exige `office.rs` y `worker.rs`); (b) un `known_sessions` que el worker le pase al host para mantener los 5 s solo con sesiones desconocidas (suma `office.rs` y `worker.rs` por una protección que el EOF y el timeout ya dan); (c) alargar los 5 s a un valor fijo (una retención sin tarjeta no tiene por qué soltarse a ningún plazo).
- **Riesgos nuevos:** (1) una retención de una sesión desconocida dura hasta `controlTimeoutSeconds` o EOF, sin tarjeta: el diálogo de Claude sigue usable (B3). (2) Si Main pasa a esperar (la sesión se ve) y deja de esperar mientras hay una retención de un subagente, esa retención también se suelta a los 1,5 s (la asociación es por sesión, como AC177): es seguro (Claude muestra su diálogo). (3) Sin aviso de Windows ni marcador 3D para esta espera, porque el core no la ve. (4) `since` es la hora de la retención, no la de la llamada del subagente. (5) Con permisos de Main y de un subagente en la misma sesión se ve el más viejo primero (`p.wmore`).
- **AC183 (nuevo, host):** módulo nuevo `#[cfg(test)] mod perm_bg_tests` en `src-tauri/src/control.rs` (con sus propios helpers, construido con `with_perm(..., unseen_ms = 200, None, ...)`; `cargo test -p agent-office --lib perm_bg`), con estos tests:
  - `perm_bg_unseen_stays_held`: una retención de una sesión que nunca aparece en `reconcile_perms` sigue en `perm_holds` 1.500 ms después (más de 7 veces `unseen_ms`), sin `Reply::Release` ni motivo guardado; `decide(Allow)` responde `Decide { Allow }` y la saca.
  - `perm_bg_ends_by_eof_timeout_release_and_shutdown`: cerrar el cliente da `gone` (el hold sale de `perm_holds`); con `hold_ms` 300 llega `Release` entre 250 y 1.500 ms y el motivo es `timeout`; `release_perm` da `released`; `shutdown()` suelta con la retención abierta y no deja el puerto aceptando.
  - `perm_bg_seen_main_still_goes_gone`: con `reconcile_perms(&[s])` y después `reconcile_perms(&[])`, `Release` entre 1.400 y 3.000 ms y motivo `gone` (el comportamiento de Main no cambia).
  - `cargo test -p agent-office --lib` pasa entero, con `perm_unseen_released` y el test existente de preguntas que se sueltan sin espera (`mod tests`, cerca de la línea 1423) **sin modificar**.
- **AC184 (nuevo, UI con el core, ver nota del arnés):** una retención de permiso de una sesión sin espera en el core muestra tarjeta interactiva y no se suelta a los 5 s. Setup: R con el escenario `waiting-background` (Main cerró el turno y un subagente trabaja: `.wbadge` de esa sesión ausente en «Te esperan»; si el escenario deja una de «Terminó», la tarjeta se reemplaza por la de Permiso) y el hook `perm` lanzado a mano con su `session_id`, `agent_id` y `agent_type` (arnés propio del tester en `target/qa-s14b/`, sin tocar `simulate.mjs`). Pass:
  - en 1 s o menos hay una sola `li.wcard` de esa sesión con `.wbadge.permission` («Permiso»), el título y el proyecto de la sesión, `div.wperm[data-control=perm]`, `p.wagent` y los 3 botones; la píldora del panel dice «1 te espera»;
  - a los 12 s sigue ahí, interactiva, y `$dlog` no tiene `control: hold without wait`;
  - `time[data-count-until]` baja con el tiempo (de 2:00 a 1:57 o menos a los 3 s) sin ningún cambio del core de por medio;
  - «Aprobar»: `HOOK-END exit=0` con `EXPECT allow` en 300 ms o menos del clic, la tarjeta sale en 1 s o menos, `act approve` en `$ulog`; «Rechazar» da `EXPECT deny`.
- **AC185 (nuevo, el seguro sigue):** con la misma preparación de AC184, la retención y la tarjeta terminan juntas, y nunca hay tarjeta sin retención:
  - (a) el hook muere (`--kill-hook` equivalente): la tarjeta sale en 2 s o menos y a los 5 s hay 0 procesos del hook;
  - (b) «Decidir en Claude»: `HOOK-END` en 2 s o menos, `act goto-claude`, tarjeta fuera;
  - (c) `controlTimeoutSeconds: 15`: `HOOK-END` entre 15.000 y 17.000 ms y tarjeta fuera;
  - (d) «Deshacer control…» y cerrar la ventana: en 1 s o menos, `$port` borrado en el cierre, 0 procesos;
  - (e) un `session_id` que el core no conoce: 0 tarjetas nuevas y 0 `div.wperm`, el hook sigue vivo hasta que se lo mata, y entonces 0 procesos;
  - (f) un permiso de Main con `--scenario perm` (AC45, AC176, AC177, AC179 e) pasa como antes, con la tarjeta del core y el `gone` de 1,5 s; una **pregunta** con el canal arriba y sin que el core la vea sigue soltándose a los 5 s (`hold without wait`).

### F2. La tarjeta interactiva se abre sola (UX)
- **Falla:** con la tarjeta de otra sesión abierta (por ejemplo una de «Terminó» que el usuario eligió), la tarjeta de un permiso nuevo apareció **colapsada**, sin botones, hasta que el usuario abrió su cabecera (unos 9 s). El tester ya lo había visto con preguntas de varias sesiones. Causa: `Panel.expandedId` devuelve **una sola** tarjeta (la elegida si espera, si no la primera de pregunta o permiso), y `selectedId` gana siempre.
- **Regla nueva (`ui/src/panel.ts`):** `expandedId` no cambia y sigue dando la tarjeta «base». Además, el panel lleva `private pinned = new Set<string>()` con los `id` de sesión de toda tarjeta que **fue interactiva** (pregunta o permiso retenido por el control). Un método privado `expandedIds(cards): Set<string>` = `{ expandedId(cards) } ∪ (pinned ∩ ids de cards)`. `render()` hace, antes de calcular la firma: para cada tarjeta con `wait.reason` `question` o `permission`, si `control.isInteractive(s)` entonces `pinned.add(s.id)`; y quita de `pinned` los `id` que ya no están en `cards()`. `renderAhora` abre `card(s, expanded.has(s.id))`; la firma de `render()` usa los ids abiertos y el `waitDetail` de **todas** las abiertas.
- **Qué garantiza:** una tarjeta interactiva se expande sola al aparecer y **nunca colapsa otra** (se agrega al conjunto; no se reemplaza), así que el usuario no pierde la tarjeta con la que está trabajando (sus `picks`, el foco y el scroll de cada `pre` viven en `ControlUi` y se conservan). Una tarjeta que dejó de ser interactiva (venció el timeout, la soltaste) sigue abierta mientras la sesión esté en la lista, para que se lea el motivo. Sin tarjetas interactivas, el comportamiento es el de hoy: una sola abierta. Nadie roba el foco: el redibujo ya restaura el foco por `data-fid`, y no se llama a `focus()` ni a `scrollIntoView`.
- **`ui/src/control.ts`:** método nuevo `isInteractive(s: SessionView): boolean`: con `s.wait?.reason === "question"` es `this.modeFor(s).kind === "interactive"`; con `"permission"`, `this.permModeFor(s).kind === "interactive"`; si no, `false`.
- **AC186 (nuevo):** con R y dos sesiones: A en «Terminó» elegida por el usuario (`aria-expanded=true`, foco en `head:A`) y B con `--scenario perm --tool bash`:
  - 500 ms o menos después de aparecer la tarjeta de B, su `.whead` tiene `aria-expanded=true` y su `.wperm` con Aprobar, Rechazar y «Decidir en Claude» a la vista;
  - la de A sigue con `aria-expanded=true` y su cuerpo, y `document.activeElement` sigue siendo `head:A`;
  - con dos sesiones con una pregunta cada una (`--scenario control`), las dos muestran `form.wform`; con una opción marcada en la primera, llega la segunda y la marca sigue (`input:checked`);
  - al vencer el timeout (15 s) de B, la tarjeta de B sigue abierta con `p.wreason[data-reason=timeout]`;
  - sin ninguna interactiva (control apagado, AC50) hay una sola `.wbody` abierta, como hoy.
- **AC187 (nuevo, regresión):** `cargo test -p office-core` y `cargo test -p agent-office --lib` pasan (tests existentes sin modificar); `npm --prefix ui run build` y `cargo build -p agent-office` en 0; AC44 (a, b), AC47, AC55, AC59, AC60, AC167, AC176, AC177 y AC179 (a, b, c, e, f, g, h) pasan; `git diff` de los archivos prohibidos de AC170 (`Cargo.lock`, `Cargo.toml` de cualquier crate, `package.json`, `capabilities`, `tauri.conf.json`, `styles.css`, `sidebar.ts`, `tooltip.ts`, `usage-panel.ts`, `flow-panel.ts`, `ui/src/scene`, `office.rs`, `worker.rs`, `lib.rs`) vacío; sin líneas `-` de contenido en `panel.ts` y `main.ts` más allá de las llamadas a `store.waiting()` reemplazadas por `cards()`; `Select-String 'innerHTML|outerHTML|insertAdjacentHTML'` sobre `control.ts` y `perm-card.ts` da 0; los `data-*` y las clases existentes no cambian.

### Archivos a tocar
- `src-tauri/src/control.rs` (modify: `Inner.perm_unseen_ms`, parámetro de `wait_for_end`, `with_perm`, `start`; módulo de tests nuevo `perm_bg_tests`).
- `ui/src/control.ts` (modify, solo agregados: `withHeldPerms` e `isInteractive`).
- `ui/src/panel.ts` (modify: `cards()`, `pinned`, `expandedIds`; las dos llamadas a `store.waiting()` pasan a `cards()`).
- `ui/src/main.ts` (modify: `refreshWaits` y el callback de `ControlUi`).
- Nada más: ni core, ni `worker.rs`, ni `simulate.mjs`, ni carril de Codex (S18). Constraints de S14 siguen: sin crates ni paquetes, tests existentes sin modificar, archivos compartidos solo con agregados (las llamadas reemplazadas de `panel.ts` y `main.ts` son el mínimo para que el arreglo exista).

### E2E para el orquestador (con el usuario, en `C:\dev\ao-s13`, después del tester)
1. **Permiso de un subagente en segundo plano (AC184 y AC185 con Claude real).** Pedir «lanzá un subagente general-purpose **en segundo plano** que ejecute con Bash `echo bg > C:/dev/ao-s13/bg.txt`, y terminá tu turno» (borrar `bg.txt` antes). Esperar que Main termine y que aparezca la tarjeta de **Permiso** con `p.wagent`, que siga interactiva más de 10 s (sin `hold without wait` en `$dlog`) y con el diálogo de Claude usable. **Aprobar desde la app**: `bg.txt` existe, el hook termina en menos de 300 ms, la tarjeta sale y hay 0 procesos del hook a los 5 s. Repetir y decidir en Claude: la tarjeta sale en 2 s o menos.
2. **Tarjeta expandida mientras hay otra abierta (AC186).** Dejar abierta una tarjeta «Terminó» de otra sesión (clic en su cabecera), pedir en una sesión nueva un comando que escriba un archivo y comprobar que la tarjeta del permiso aparece **expandida sola**, con los tres botones, sin cerrar la de «Terminó» y sin mover el foco. Hacerlo también con una `AskUserQuestion` y otra sesión esperando.
3. Con estos dos, rehacer el paso 3 corregido (`echo … > hola.txt`) y verificar de nuevo que AC45, AC59 y AC179 siguen como en el primer E2E.

### Memoria (al cerrar)
- Actualizar ADR 0017: las retenciones de permiso no se sueltan por «no vistas»; la tarjeta puede salir de la retención misma para sesiones sin espera en el core (subagentes en segundo plano).
- Lección: la regla de «no visto en 5 s» se pensó para preguntas (diálogo trabado) y no vale para permisos (diálogo libre); antes de copiar una salvaguarda entre dos tipos de retención, revisar qué la justifica. Fuente: E2E de S14 con un subagente en segundo plano.
- Lección: un acordeón de una sola tarjeta abierta esconde lo accionable; las tarjetas que piden algo se abren solas y no cierran otras. Fuente: E2E de S14 (tarjeta de permiso colapsada ~9 s).

### Aprobación de la revisión (2026-12-03)
Respuesta textual del usuario: «Sí, aprobada». Incluye la excepción a «solo agregados» en `ui/src/main.ts` (reemplazar `store.waiting()` por `panel.cards()` en `refreshWaits` y en el callback de `ControlUi`), que se avisa a Codex en la nota de coordinación.

## Verification of the revision (2026-12-12)

Tester: release build, directorios sintéticos (`AGENT_OFFICE_CLAUDE_DIR`, `APPDATA` y `LOCALAPPDATA` temporales) y CDP en loopback, en la rama `v3-redesign` (con el restyle v3 de ADR 0018 encima de S14).

| AC | Resultado | Evidencia |
|---|---|---|
| AC183 | sin resultado propio | Sus tests `perm_bg_*` están en la suite `cargo test -p agent-office --lib`, que pasó entera en AC187 (51 ok, 0 fallos, 1 ignored). |
| AC184 | pass | La tarjeta de la retención de un subagente en segundo plano aparece a los 74 ms con «Lo pide Coder (subagente).». Sigue interactiva a los 12 s, sin `control: hold without wait` en `$dlog`. «Aprobar» da `allow` en 10 ms y «Rechazar» da `deny`. |
| AC185 | pass | (a) Hook matado: la tarjeta sale en 43 ms. (b) «Decidir en Claude»: 8 ms. (c) Timeout de 15 s: 15.054 ms. (d) Deshacer: 14 ms; cerrar la ventana: 460 ms. (e) Sesión desconocida: sin tarjeta. (f) El permiso de Main no cambia, lo que cubre la regresión de AC45, AC176, AC177 y AC179 (e). La mitad de (f) sobre preguntas (se sueltan a los 5 s) no figura en el informe. |
| AC186 | pass | La tarjeta del permiso nuevo queda expandida 210 ms después de aparecer, y la de «Terminó» sigue expandida y con el foco. Con dos preguntas, las dos quedan expandidas y la opción marcada se conserva. Al vencer el timeout, la tarjeta sigue abierta con el motivo. Con el control apagado hay un solo cuerpo abierto. |
| AC187 | pass, con una cláusula reemplazada | `cargo test -p office-core`: todo ok. `cargo test -p agent-office --lib`: 51 ok, 0 fallos, 1 ignored. `tsc`, `vite build` y `cargo build`: ok. Los archivos propios de S14 no cambian respecto de `6ab5`. La cláusula «sin diff en los archivos de UI» queda reemplazada por el rediseño v3 (ADR 0018). El restyle v3 deja la tarjeta de permiso legible y con sus tres botones funcionando. |

No se re-corrieron uno por uno en esta pasada: AC44, AC47, AC55, AC59, AC60, AC167 y AC179. Pasaron en la verificación del 2026-12-03 y en el primer E2E.

## E2E con Claude real, revisión (2026-12-12)

**Preparación:**
- Claude Code 2.1.319, sesión de la app de escritorio en `C:\dev\ao-s13`, modo de permisos `default`.
- R release con `AGENT_OFFICE_SETTINGS_PATH=C:\dev\ao-s13\.claude\settings.json` y `APPDATA`/`LOCALAPPDATA` temporales.

**Decisión del usuario:** el E2E se corrió desde una sesión de Claude Code de escritorio y no desde la terminal. El CLI de la terminal no tenía sesión iniciada y estaba en modo `auto`, que nunca lanza `PermissionRequest`.

**Resultados:**
- **Paso 3 (permiso de Main, `echo hola-s14 > hola.txt`): pass.** Retención a las 04:05:02. Siguió interactiva y se aprobó desde la app a las 04:05:25 (23 s, sin `hold without wait`). Hubo `act approve` y se creó `hola.txt`.
- **F1 (subagente `general-purpose` en segundo plano, con el turno de Main terminado): pass.** Retención a las 04:05:58. Se aprobó desde la app a las 04:06:18 (20 s, no se soltó a los 5 s). Hubo `act approve` y se creó `bg.txt`.
- **Hash de `~\.claude\settings.json` real:** `423BBC3B…A896` al empezar y al terminar (igual).

**No se corrió o no se midió en este E2E:**
- F2 con Claude real (dos sesiones reales). Lo cubre AC186 con el simulador.
- La repetición de F1 decidiendo en Claude, y el tiempo del hook y la cuenta de procesos a los 5 s de F1.
- La revalidación de AC45, AC59 y AC179 del punto 3 del E2E de la revisión.
- La lista completa de 14 pasos. La cubrió el E2E del 2026-12-03.

**Memoria aplicada:**
- ADR 0017 (`docs/decisions/0017-perm-decisions-from-the-app.md`), con la enmienda de esta revisión incluida.
- Status de ADR 0015 actualizado.
- Tres lecciones en `docs/lessons-learned.md`.
