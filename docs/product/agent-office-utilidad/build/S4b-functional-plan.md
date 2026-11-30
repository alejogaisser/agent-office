<!-- software-team plan -->
# S4b funcional: ocultar las sesiones viejas o archivadas en la lista de edificios

## Handoff
### Goal
La lista «Buildings» muestra por defecto solo las sesiones que importan ahora. Las sesiones «viejas» se ocultan detrás de un botón «Mostrar sesiones viejas (N)» al final de la lista. Una sesión es vieja si no tuvo actividad en `staleAfterMinutes` (60 por defecto) o si Claude ya no tiene un proceso abierto para ella (cerrada o archivada). El core la clasifica, y la UI solo filtra. Las esperas no cambian: las sesiones viejas siguen en «Te esperan», en las píldoras y en las notificaciones. Las que esperan una «Pregunta» o un «Permiso» nunca son viejas. Prioridad del usuario: que funcione, sin pulido visual.
### Context
- Rama `functional`, con S4 implementado sin commitear y en verificación. Este plan se apoya en el árbol de trabajo actual. Fuentes: `build/slices.md` (S4b, Common constraints, Common context y Decisiones), `build/S4-plan.md`, `S4b-visual-plan.md` de Codex (rama `graphics`, `ace5d47`), ADR 0002, 0003, 0006, 0007 y 0010, `docs/lessons-learned.md` y la nota de coordinación (carriles desde el 2026-11-30).
- **Por qué hoy se ven unas 8:** el core ya oculta las sesiones sin actividad en `activeWindowMinutes` (30). Pero la ADR 0010 y A12 mantienen visible cualquier espera: «Terminó» hasta `finishedMaxMinutes` (240) y «Pregunta» y «Permiso» sin vencimiento. Además, una sesión cuyo proceso terminó (cerrada o archivada en la app de escritorio, sin `<pid>.json`) vuelve como fuente `mtime` si su «Terminó» tiene menos de 4 h. Y una sesión con el registro en `busy` se muestra a cualquier edad (`reg_in_use`). Supuesto, no verificado con datos reales (no se leyó `~/.claude`): la mayoría de las 8 son «Terminó» de las últimas 4 h, algunas sin proceso.
- **Señales que la app ya puede leer** (`discovery.rs`, `office.rs`):
  - registro `<claudeDir>/sessions/<pid>.json`: `pid`, `sessionId`, `cwd`, `name`, `status` (`busy`, `idle` o `waiting`), `startedAt`, `updatedAt` y `procStart`. No hay ningún campo de «archivada»;
  - proceso vivo con `ProcessProbe::is_alive(pid, procStart)`;
  - fuente de la sesión (`Registry` o `Mtime`), `newest_mtime` de los transcripts, `last_activity_at` de los agentes y la espera (`wait`).
- **No existe una señal confiable de «archivada».** Los transcripts no la tienen y el registro tampoco. El estado de archivo vive en los datos propios de la app de escritorio, fuera de lo que la app puede leer (README «Data access», ADR 0002). La señal que más se acerca es «sin proceso»: una sesión `mtime` mientras el registro está en uso. Se valida con el usuario en AC137.
- Lecciones aplicadas:
  - un `next_deadline_ms` nunca puede estar en el pasado;
  - el foco del teclado se devuelve por `data-id` al redibujar;
  - un valor de config acotado llega a la UI por la misma función que usa el core;
  - los escenarios necesitan `--seconds` o `--hold`;
  - la ventana de prueba se busca por la clase «Tauri Window» y el PID.
### Constraints
- Las Common constraints de `slices.md` (verbatim del spec): cero tokens, cero red, solo lectura sobre `~/.claude`, nunca abrir `*.key` y texto nuevo en castellano rioplatense con voseo («Buildings» queda en inglés). Siguen valiendo los ADR 0001 a 0011.
- La clasificación va en `office-core` (ADR 0003). La UI no calcula edades ni mira procesos.
- La sesión no se borra del core: «Te esperan», las píldoras, las notificaciones y la línea de tiempo siguen igual. No cambian `wait()`, `lifecycle()` ni los tiempos de AC54.
- `ui/src/sidebar.ts` está prestado a Codex (filas de piso). Solo entran 5 cambios aditivos, todos fuera del bloque `for (const t of [...catalog.teams]…)`:
  - un import;
  - un campo opcional en `SidebarHandlers`;
  - el origen del bucle de edificios;
  - el sufijo «vieja»;
  - la llamada al botón.
- No se tocan `ui/src/scene/**`, `ui/src/tooltip.ts` ni `ui/src/debug.ts`. En los archivos compartidos (`config.rs`, `commands.rs`, `lib.rs`, `ipc.ts`, `main.ts` y `styles.css`) solo entran agregados.
- No se agregan crates, plugins ni paquetes npm. No cambian los `Cargo.toml`, `Cargo.lock`, `package.json`, `tauri.conf.json` ni `capabilities/`.
- El estado del botón no se guarda: no se escribe la config, no se usa `localStorage` y no entra en el log de uso. Al reiniciar vuelve a «oculto».
- Los AC propios van de AC124 a AC199. Si hace falta un ADR, va en 0013, porque S4 reservó el 0012. Los tests existentes no se modifican.
- Mientras el tester verifica S4, nadie compila sobre `target/`: las pruebas de S4b usan `CARGO_TARGET_DIR` propio.
### Files to touch
- `crates/office-core/src/config.rs` (modify): `stale_after_minutes` al final y `stale_after_ms()`.
- `crates/office-core/src/model.rs` (modify): `StaleReason` y `SessionView.stale` al final.
- `crates/office-core/src/office.rs` (modify): `registry_ok`, `Session::last_seen`, `Session::stale`, `views` y `diff` con el contexto, y el plazo nuevo en `next_deadline_ms`.
- `crates/office-core/src/bin/office-dump.rs` (modify): `--stale-minutes N`.
- `crates/office-core/tests/stale.rs` (create).
- `src-tauri/src/commands.rs` (modify): el campo `AppState.stale_after_minutes` y el comando `get_stale_after_minutes`.
- `src-tauri/src/lib.rs` (modify): el valor en `AppState` y un nombre más en `generate_handler!`.
- `ui/src/types.ts`, `ui/src/ipc.ts` (modify): `stale?` en `SessionView` y `getStaleAfterMinutes()`.
- `ui/src/store.ts` (modify): `showStale`, `staleAfterMinutes`, `listed()`, `hiddenStale()` y la elección por defecto.
- `ui/src/stale.ts` (create): el botón, los textos y el formato de minutos.
- `ui/src/sidebar.ts` (modify, **prestado a Codex**): solo los 5 cambios de Constraints.
- `ui/src/main.ts` (modify): el handler del botón y la lectura del umbral en `start()`.
- `ui/src/styles.css` (modify): 2 reglas al final.
- `scripts/simulate.mjs` (modify): el escenario `stale`.
- `README.md` (modify): la config, la lista de edificios, el escenario y `office-dump`.
### Out of scope
- Las otras dos ideas de S4b, que hizo Codex: qué hace cada persona y los pisos vacíos atenuados.
- Leer los datos propios de la app de escritorio para saber si una sesión está archivada.
- Sacar las sesiones viejas de «Te esperan», de las píldoras o de las notificaciones (pregunta abierta 2).
- Guardar el botón entre reinicios, agregar una acción al log de uso (`act`) y una tarjeta en Opciones (S8).
- Agrupar o reordenar la lista con más que el botón, las historias de Later y el Out of scope del spec.
### Acceptance criteria
Preparación:
- **P (dev):** desde `C:\dev\agent-office`:
  - `$tmp` y `$usage` nuevos, como en S4;
  - `$env:AGENT_OFFICE_CLAUDE_DIR=$tmp`, `$env:AGENT_OFFICE_USAGE_DIR=$usage` y `$env:CARGO_TARGET_DIR="$env:TEMP\ao-s4b-target"`;
  - `npm --prefix ui run tauri dev`, a 1200x760.
- **R:** con las mismas variables, `npx --prefix ui tauri build --no-bundle`; se arranca `$env:TEMP\ao-s4b-target\release\agent-office.exe`.
- **Config:** copiar `%APPDATA%\agent-office\config.json` a `$tmp\config.bak` antes de escribirlo, y restaurarlo al final.
- **Escenario:** `node scripts/simulate.mjs --root $tmp --scenario stale` (paso 10).
  - Por defecto: `Sim F` trabaja, `Sim Q` lleva 2 h con una pregunta, `Sim T` terminó hace 25 min, `Sim V` cambia a vieja a los `--flip` s, `Sim O` terminó hace 90 min, `Sim P` está en `busy` y quieta hace 150 min, y `X` terminó hace 10 min sin registro.
  - `$names = { [...document.querySelectorAll('#sidebar .building .floor-title')].map(e => e.textContent) }`.
- AC124: Los tests del core pasan. Check: `cargo test -p office-core`. Pass: sale con 0. Pasan, sin modificar, todos los tests que ya existen, y los nuevos de `tests/stale.rs` (paso 5).
- AC125: El core clasifica cada sesión. Check: con el escenario corriendo (antes de `CHECK flip`), `cargo run -q -p office-core --bin office-dump -- --claude-dir $tmp --once`. Pass:
  - el JSON tiene `"stale":null` en Sim F, Q, T y V, `"stale":"quiet"` en Sim O y Sim P, y `"stale":"noProcess"` en X;
  - O y X conservan `"reason":"finished"`, y Q conserva `"reason":"question"`.
- AC126: Por defecto, la lista oculta las viejas. Check: P con el escenario, después de `READY stale`. Pass:
  - `$names()` es `["Sim F","Sim Q","Sim T","Sim V"]` y Sim F está seleccionada;
  - `#sidebar .stale-toggle` dice «Mostrar sesiones viejas (3)» con `aria-expanded="false"`;
  - `document.querySelectorAll('.wait-pill').length` es 5 (Q, T, V, O y X): las esperas no cambian.
- AC127: El botón muestra y oculta, también con teclado. Check:
  - tocar el botón;
  - volver a tocarlo;
  - llegar con Tab al botón, apretar Enter y esperar 10 s sin tocar nada, mientras F escribe cada 1,5 s.

  Pass:
  - (1) `$names()` es `["Sim F","Sim Q","Sim T","Sim V","Sim O","Sim P","X"]`. Las filas de O, P y X tienen la clase `stale`, su `.floor-status` termina en «· vieja» y su `title` explica el motivo («Sin actividad hace más de 1 h» o «Claude ya no la tiene abierta (cerrada o archivada)»). El botón dice «Ocultar sesiones viejas (3)» con `aria-expanded="true"`.
  - (2) Vuelve a lo de AC126.
  - (3) Después de los 10 s, `document.activeElement.dataset.id` es `stale-toggle`.
- AC128: Una sesión pasa a vieja sola, sin hacer girar al worker. Check: P con el escenario; en `CHECK flip`, mirar la lista. Después, con R minimizada y el mismo escenario, `pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 60` desde `CHECK flip`. Pass:
  - Sim V sale de la lista en 3 s o menos y el botón pasa a «(4)»;
  - `cpuPercent` da 0,3 % o menos;
  - pasa `stale_deadline_never_past`.
- AC129: La sesión elegida nunca se oculta. Check: con la lista en «oculto», tocar el encabezado de O en «Te esperan»; después, la píldora de X; después, Sim F en la lista. Pass:
  - con O elegida, O está en la lista, al final, con «· vieja», y `#sign` dice «Sim O»;
  - con X elegida, está X y no está O;
  - con Sim F elegida, la lista vuelve a la de AC126.
  - En ningún caso la fila elegida desaparece mientras está elegida.
- AC130: Una vieja que vuelve a tener actividad vuelve a la lista. Check: P con `--scenario stale --revive 20`. En `CHECK revive`, el simulador escribe un mensaje en O y en X y crea el registro de X (`busy`, con un proceso vivo). Pass: en 3 s o menos, Sim O y Sim X aparecen en la lista sin «vieja» y el botón dice «Mostrar sesiones viejas (1)», por Sim P. `office-dump --once` da `"stale":null` en las dos.
- AC131 (borde): Si todas son viejas, hay una elegida y nada queda vacío. Check: P con `--scenario stale --only-stale`, que crea solo O, P y X. Pass:
  - `$names()` es `["Sim O"]` (elegida, con «· vieja»), y el botón dice «Mostrar sesiones viejas (2)»;
  - `#empty` está oculto y la escena muestra a Sim O;
  - no hay ningún `Uncaught` en la consola.
- AC132: El umbral se configura, y la UI usa el valor acotado del core. Check:
  - (a) config `{"staleAfterMinutes":120}`, reiniciar P con el escenario;
  - (b) config `{"staleAfterMinutes":0}`, reiniciar;
  - (c) `office-dump --claude-dir $tmp --once --stale-minutes 120`.

  Pass:
  - (a) la lista es Sim F, Q, T, V y O; están ocultas P y X; el `title` del botón dice «más de 2 h»;
  - (b) `__TAURI_INTERNALS__.invoke('get_stale_after_minutes')` da 1, el `title` dice «más de 1 min» y en la lista quedan solo Sim F y Sim Q;
  - (c) el JSON coincide con (a): O `null`, P `quiet` y X `noProcess`.
- AC133: Las esperas y la lista de S1 y S2 no cambian (regresión). Check: con la config por defecto, volver a correr AC3 (`--scenario waiting`), AC54 corridas 1 y 2, AC86 (las 3 corridas) y AC90, con los Check y Pass de `S2-plan.md`. Pass: todo pasa como en S2.
  - En AC86, la tercera corrida (`--no-registry`, pregunta) sigue en la lista porque una pregunta nunca es vieja.
  - En AC54 corrida 2, a los 61 min C sigue en la lista porque está elegida, con «inactiva · vieja».
- AC134: Los builds pasan sin dependencias nuevas y el carril de Codex queda intacto. Check:
  - `npm --prefix ui run build`, `cargo build -p agent-office` y `cargo test -p agent-office --lib`;
  - `git diff Cargo.lock | Select-String '^\+name = '`;
  - `git diff --stat -- ui/package.json crates/office-core/Cargo.toml src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/capabilities ui/src/scene ui/src/tooltip.ts ui/src/debug.ts`;
  - `git diff -U0 -- ui/src/sidebar.ts`.

  Pass:
  - los builds y tests salen con 0, sin `+name =`, y el `--stat` está vacío;
  - el diff de `sidebar.ts` tiene 12 líneas cambiadas o menos, y ningún hunk cae dentro del bloque `for (const t of [...catalog.teams]`.
- AC135: Ocultar no escribe nada ni se guarda. Check: R con el escenario. Guardar `Get-FileHash` de todo `$tmp` y de `%APPDATA%\agent-office\config.json`, y contar las líneas `act` de `$usage\usage.log`. Tocar el botón 6 veces, cerrar con WM_CLOSE y volver a arrancar R. Pass:
  - los hashes son iguales, y en `$tmp` y `%APPDATA%\agent-office` no hay archivos nuevos;
  - no hay líneas `act` nuevas;
  - después de reiniciar, el botón dice «Mostrar sesiones viejas (3)».
- AC136: El README dice la verdad. Check: leer `README.md`. Pass:
  - la tabla de Config tiene `staleAfterMinutes` (`60`, de 1 a 10080, con su significado);
  - «Floors and teams» explica qué es una sesión vieja (sin actividad o sin proceso de Claude), que «Pregunta» y «Permiso» nunca lo son, que las viejas siguen en «Te esperan», que el botón no se recuerda al reiniciar y que no hay señal de «archivada»;
  - están el escenario `stale` y `--stale-minutes`.
- AC137 (con el usuario, valida la señal «sin proceso»): Check: el usuario archiva una sesión de prueba ya terminada en la app de escritorio y, 20 s después, corre `office-dump --once` sobre su carpeta real (solo lectura) y busca esa sesión. Pass: la sesión tiene `"stale":"noProcess"`, o no aparece. Si en cambio sigue con `"stale":null`, la señal no cubre el archivo: se anota en Revisions y en Memory, y la edad queda como única señal.

## Design decisions and trade-offs
- **Una clasificación en el core y un filtro en la UI.**
  - El core calcula `SessionView.stale: Option<StaleReason>` (`quiet` o `noProcess`) en cada `views()`.
  - El cambio por edad lo dispara un plazo de `next_deadline_ms`, así que el delta llega sin esperar al poll de 15 s.
  - La UI solo decide qué filas dibuja. Cumple ADR 0003 y `office-dump` muestra lo mismo.
- **La regla, en este orden:**
  1. Si la sesión está cerrada (gracia de 30 s), no es vieja: se ve «cerrada».
  2. Si espera una «Pregunta» o un «Permiso», no es vieja (decisión del usuario del 2026-11-18).
  3. Es `noProcess` si `registry_ok`, la fuente es `Mtime` y la sesión no está trabajando.
  4. Es `quiet` si `now − last_seen ≥ stale_after_ms`.
  5. Si no, no es vieja.
- **Detalles de la regla:**
  - `last_seen` es el mayor entre `newest_mtime` y el `last_activity_at` de todos los agentes.
  - `registry_ok` vale `useSessionRegistry && <claudeDir>/sessions` existe. Sin registro, la señal `noProcess` se apaga, porque si no todo sería viejo.
  - `quiet` también alcanza a una sesión «trabajando» sin escrituras durante 60 min, como un proceso colgado o un `busy` estacionado.
- **Umbral `staleAfterMinutes` = 60** (de 1 a 10080, con el mismo clamp en `stale_after_ms()` y en el comando):
  - es mayor que los 45 min de AC54 y E5 de flows, así que no rompe A12 en la ventana que el usuario pidió;
  - es menor que las 4 h de «Terminó», que es lo que hoy llena la lista.
- **La elegida siempre se ve.** `listed()` = las no viejas, ordenadas, seguidas de las viejas: todas si `showStale`, o solo la elegida si no.
  - Así un clic en «Te esperan» o en una píldora nunca selecciona algo invisible.
  - La elección por defecto prefiere la primera no vieja.
- **El botón va en la lista y no se guarda.**
  - Es un `button.stale-toggle[data-id="stale-toggle"]` al final, con `aria-expanded`. Aparece solo si hay viejas ocultables.
  - El texto lleva el número, así que nada depende solo del color. El `title` explica la regla con el umbral.
  - No se guarda porque el spec no tiene pantalla de ajustes y AC22 fija los archivos que escribe la app.
- **Alternativas descartadas:**
  - leer el estado de archivo de la app de escritorio: datos fuera del alcance de lectura, sin documentar y con más superficie de privacidad;
  - bajar `finishedMaxMinutes` o `activeWindowMinutes`: sacaría las esperas de «Te esperan» y contradice A12 y la ADR 0010;
  - filtrar en la UI por `lastActivityAt`: duplica la lógica del core, no conoce `registry_ok` y necesita su propio reloj;
  - un grupo «Viejas» con su encabezado en medio de la lista: más DOM en un archivo prestado a Codex.

## Risks and edge cases
- **«Sin proceso» no es «archivada».** Si la app de escritorio detiene procesos de sesiones no archivadas, esas también figuran viejas (y al revés). Lo valida AC137. La edad funciona igual.
- **Merge con Codex en `sidebar.ts`.** Los 5 cambios caen fuera de los hunks de `ace5d47` (imports de las líneas 2 y 3, y filas de piso). Si hay conflicto, se conservan los dos lados, como en `dbd431d`. También puede chocar la línea única de `generate_handler!` (Codex suma comandos en S5): misma regla.
- **Una sesión nueva sin registro todavía** figura `Mtime` por unos segundos, pero está trabajando, así que no es `noProcess`.
- **Tras archivar**, la sesión sale como «cerrada» (30 s) y vuelve como `Mtime`, oculta. Hoy vuelve visible.
- **Una herramienta larga sin escrituras** (más de 60 min) se oculta aunque esté «trabajando». Es aceptable y queda documentado.
- **Las mediciones largas con `static` o `multi-team`** (Codex en S5 a S7): pasada 1 h sin escrituras, las sesiones se ocultan. Hay que avisarle a Codex en la nota.
- **Al elegir otra sesión, la vieja que estaba elegida desaparece** y la lista se corre: es esperable.
- **Un mtime en el futuro** (reloj desfasado) da un plazo futuro, y no hay giro.

## Ordered steps
1. **`config.rs`:** `fn d_stale() -> u32 { 60 }`. Al final de `Config`: `#[serde(default = "d_stale")] pub stale_after_minutes: u32`, con un doc comment. En `Default`: `stale_after_minutes: d_stale()`. Agregar `pub fn stale_after_ms(&self) -> i64` con `clamp(1, 10_080) * 60_000`.
2. **`model.rs`:**
   - `#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)] #[serde(rename_all = "camelCase")] pub enum StaleReason { Quiet, NoProcess }`.
   - Al final de `SessionView`: `/// «Vieja»: hidden from the building list by default (S4b).` y `#[serde(default)] pub stale: Option<StaleReason>`.
3. **`office.rs`:**
   - `Office` suma `registry_ok: bool` (en `new`, `false`). `reload_registry` lo pone en `cfg.use_session_registry && sessions_dir().is_dir()` antes del `return` temprano.
   - `Session::last_seen(&self) -> i64` y `Session::stale(&self, now, wait: &Option<WaitInfo>, status: SessionStatus, stale_ms: i64, registry_ok: bool) -> Option<StaleReason>`, con la regla de Design decisions.
   - Cambiar las firmas a `views(&self, cfg, now, registry_ok)` y `diff(&mut self, cfg, now, registry_ok, delta)`, y actualizar sus 3 llamadas (`initial_scan`, `finish` y `snapshot_at`). `views` llena `stale` con el `wait` y el `status` que ya calcula.
   - En `next_deadline_ms`, por sesión: si su `stale` actual es `None` y no está cerrada ni espera una «Pregunta» o un «Permiso», `upd(Some(s.last_seen() + stale_ms + 1).filter(|d| *d > self.last_now))`.
4. **`office-dump.rs`:** `--stale-minutes N` pone `cfg.stale_after_minutes = N`. Actualizar `--help`.
5. **`tests/stale.rs`**, con los helpers copiados de `waiting.rs` (tempdir, `Probe` falsa, `iso` y los constructores de líneas):
   - `stale_quiet_after_threshold`: «Terminó» con 59 min da `None`, y con 61 min da `Quiet`.
   - `stale_no_process_for_mtime_session`: sin `<pid>.json` y con `sessions/` presente da `NoProcess`; con Main corriendo un Bash reciente da `None`.
   - `stale_never_for_question_or_permission`: una pregunta de 3 h sin registro y un permiso de 2 h con el registro en `waiting` dan `None`.
   - `stale_registry_off_disables_no_process`: con `use_session_registry: false`, o sin la carpeta `sessions`, un «Terminó» de 10 min da `None`.
   - `stale_clears_on_activity`: agregar un mensaje del usuario a una sesión `Quiet` da un delta con su cabecera y `stale: None`.
   - `stale_reopened_registry_clears`: aparece un registro vivo, y después de `on_paths_changed` da `None`.
   - `stale_flip_emits_delta`: el plazo vale `last_seen + 60 min + 1`, y `tick` en ese momento da un delta con `Quiet`.
   - `stale_deadline_never_past`: después del `tick`, `next_deadline_ms()` es mayor que `now` o `None`.
   - `stale_closed_is_none`.
   - `stale_after_ms_clamps`: 0 da 60.000 y 99.999 da 604.800.000.
6. **Host:** en `commands.rs`, `AppState` suma `pub stale_after_minutes: u32` y `#[tauri::command] pub fn get_stale_after_minutes(state: State<'_, AppState>) -> u32`. En `lib.rs`, `stale_after_minutes: (cfg.stale_after_ms() / 60_000) as u32` en `AppState` y `commands::get_stale_after_minutes` al final de `generate_handler!`.
7. **UI, tipos y estado:**
   - `types.ts`: `export type StaleReason = "quiet" | "noProcess";` y `stale?: StaleReason | null` en `SessionView`.
   - `ipc.ts`: `getStaleAfterMinutes(): Promise<number>`.
   - `store.ts`:
     - `showStale = false` y `staleAfterMinutes = 60`;
     - `listed(): SessionView[]` según Design decisions;
     - `hiddenStale(): SessionView[]`, las viejas que no están elegidas;
     - `private defaultId()`: la primera no vieja de `sorted()`, o la primera de `sorted()`; reemplaza las 3 llamadas a `sorted()[0]` de `load` y `apply`.
8. **`ui/src/stale.ts`:**
   - `export const STALE_TOGGLE_ID = "stale-toggle"`;
   - `export function formatMinutes(m: number): string`: «N h» si `m % 60 === 0`, y si no «N min»;
   - `export function staleRowTitle(s, minutes)`: «Sin actividad hace más de X» o «Claude ya no la tiene abierta (cerrada o archivada)»;
   - `export function appendStaleToggle(el, store, onToggle?: () => void, refocus = false): void`. Si `hiddenStale()` está vacío o no hay `onToggle`, no hace nada. Si no:
     - crea el botón con «Mostrar sesiones viejas (N)» u «Ocultar sesiones viejas (N)», `aria-expanded` y `title`;
     - el `title` dice «Viejas: sin actividad hace más de X, o que Claude ya no tiene abiertas. Las que esperan una pregunta o un permiso nunca se ocultan, y todas siguen en «Te esperan».»;
     - en el clic llama a `onToggle`, y con `refocus` llama a `focus({preventScroll:true})`.
9. **`sidebar.ts`** (los 5 cambios):
   - `import { appendStaleToggle, STALE_TOGGLE_ID, staleRowTitle } from "./stale";` después del import de `./waits`;
   - `onToggleStale?: () => void;` en `SidebarHandlers`;
   - `store.listed()` en lugar de `store.sorted()` en el bucle de edificios;
   - después del `if/else` del estado: `if (s.stale) { status.append(" · vieja"); row.classList.add("stale"); row.title = staleRowTitle(s, store.staleAfterMinutes); }`;
   - antes de `el.scrollTop = scrollTop;`: `appendStaleToggle(el, store, h.onToggleStale, focused?.id === STALE_TOGGLE_ID);`.
10. **`main.ts`:** en `drawSidebar`, `onToggleStale: () => { store.showStale = !store.showStale; drawSidebar(); }`. En `start()`, `try { store.staleAfterMinutes = await getStaleAfterMinutes(); } catch {}`. Las marcas de uso no cambian.
11. **`styles.css`, al final:**
    - `.stale-toggle`: ancho completo, borde punteado, fuente de 12 px, texto `#aeb8c8` y `margin-top: 8px`;
    - `.building.stale .floor-title`: color `#aeb8c8`.
12. **`simulate.mjs`:** escenario `stale`, con `--flip <s>` (120), `--stale-minutes <m>` (60), `--revive <s>`, `--only-stale` y `--seconds` (1800).
    - Índices y nombres: 0 F (`busy`, un Edit y su resultado cada 1,5 s), 1 Q (`waiting`, `askQuestions` con 7200 s de antigüedad), 2 T (`idle`, terminó hace 25 min), 3 V (`idle`, terminó hace `m·60 − flip` s), 4 O (`idle`, hace 90 min), 5 P (`busy`: prompt, Read y su resultado hace 150 min) y 6 X (sin registro, terminó hace 10 min).
    - Las líneas llevan la hora atrasada y el mtime se fija con `utimesSync`, como en `waiting-finished`.
    - Imprime `READY stale`, `EXPECT listed …`, `EXPECT stale …` y `CHECK flip <iso>`. Con `--revive`, escribe un prompt en O y en X, pone O en `busy`, crea el registro de X e imprime `CHECK revive <iso>`.
    - Actualizar el comentario de uso y el mensaje de error.
13. **`README.md`:** lo que pide AC136.
14. **Verificar:**
    - `cargo test -p office-core`, `cargo test -p agent-office --lib`, `npm --prefix ui run build` y `cargo build -p agent-office`, siempre con `CARGO_TARGET_DIR` propio;
    - con P: AC125 a AC127 y AC129 a AC133;
    - con R: AC128 y AC135;
    - después, AC134 y AC136. AC137 lo hace el usuario.

## Open questions and assumptions
1. **Para el usuario: ¿60 min está bien?** La alternativa es 30 (igual a `activeWindowMinutes`), pero haría fallar AC54 a los 45 min, o 120.
2. **Para el usuario: ¿las viejas siguen en «Te esperan» y en las píldoras?** Se asumió que sí, para no tocar A12 ni la ADR 0010. Si prefiere sacarlas, se agrega un filtro en `store.waiting()` y cambian AC126 y AC133.
3. **Para el usuario: ¿una pregunta en una sesión sin proceso debería ser vieja?** Se asumió que no, por su decisión del 2026-11-18.
4. **Para el usuario:** que el botón no se recuerde al reiniciar. Si lo quiere recordar, hace falta escribir la config desde la UI, que hoy está fuera del spec (Out of scope 10).
5. **Supuesto:** las 8 sesiones de hoy son sobre todo «Terminó» de menos de 4 h. No se verificó con datos reales.
6. **Supuesto:** archivar en la app de escritorio termina el proceso y borra su `<pid>.json` (AC137).

## Memory
- Decisión para registrar al cerrar la corrida (ADR 0013, porque S4 usa la 0012; amplía la 0010):
  - el core marca `SessionView.stale` (`quiet` después de `staleAfterMinutes`, 60 por defecto, o `noProcess` si la sesión es `Mtime` con el registro en uso) y nunca marca una «Pregunta» o un «Permiso»;
  - la lista de edificios oculta las viejas detrás de un botón que no se guarda, y la elegida siempre se ve;
  - las esperas siguen en «Te esperan»;
  - no hay ninguna señal de «archivada» en los datos que la app lee.
- Lección: el registro `<pid>.json` no tiene ningún campo de archivo; «archivada» solo se puede aproximar con «sin proceso vivo» (sesión `Mtime` con el registro presente). Fuente: planificación de S4b (lectura de `discovery.rs` y `office.rs`).

## Revisions

- 2026-11-30 · Decisiones del usuario sobre las preguntas abiertas (respuestas textuales):
  - Umbral de «vieja»: «60 minutos (Recommended)». `staleAfterMinutes` queda en 60 por defecto.
  - Las viejas que esperan: «Sí, sigue apareciendo (Recommended)». Siguen en «Te esperan», en las píldoras y en las notificaciones; solo salen de la lista de edificios.
  - Plan: «Aprobado (Recommended)». El botón no se recuerda al reiniciar. Se construye después de commitear S4.
  - Pregunta 3 (una pregunta sin contestar en una sesión cerrada no cuenta como vieja): sin objeción del usuario, queda como estaba asumido.
  - AC137 queda para una prueba manual del usuario al final del slice.
