<!-- software-team plan -->
# N8B-B2 · Vista Codex: sesiones de Codex junto a las de Claude

Va en dos tramos, cada uno con su PR:
- **B2-core** (Rust: nombre del proyecto y «Dar por terminada»), rama propuesta `plan/n8b-b2-core`, desde `main`. No depende de N7 y no cambia nada a la vista: la UI sigue filtrando Codex.
- **B2-ui** (vista, distintivo y ficha), rama propuesta `plan/n8b-b2-ui`, desde `plan/n7-viaje` o `main` con N7.

## Handoff

### Goal
Las sesiones de Codex aparecen junto a las de Claude y se dibuja una por vez:
- una sesión Codex se elige igual que una de Claude: con las flechas de borde, Ctrl+←/→ y «Pausa»;
- el texto «Claude» o «Codex» acompaña a la sesión activa, a cada flecha y a cada sesión en pausa, legible sin color y accesible;
- una sesión Codex se llama como la carpeta de su proyecto, igual que una de Claude;
- «Dar por terminada» la oculta con la misma regla que en Claude, también después de reiniciar;
- lo que solo existe en Claude no se ofrece en Codex;
- la ficha de isla tolera los campos que Codex no trae.

Concreta N8B-B2-AC1 y AC2 de `docs/plan/n8b.md`. Con N7, «el selector» de ese plan son las flechas y «Pausa».

### Context
- **Hoy están filtradas**: B1 ya manda las sesiones Codex en el snapshot y los deltas. `ui/src/session-presentation.ts` las saca (`visibleSnapshot`, `visibleDelta`), y `main.ts` lo usa en l.424 y l.449. `scripts/test-codex-presentation.mjs` afirma ese filtro.
- **Qué trae una sesión Codex** (`crates/office-core/src/codex.rs` l.830–935): `id` `codex:<uuid>`, `provider: "codex"`, `project: "Codex"`, `cwd` vacío, `displayName` nulo, `storyRev` 0, `skills` siempre vacío, contexto con solo `usedTokens`, y la única espera es `finished`. Los agentes traen rol verificado o el genérico «Subagente», y modelo si se conoce. No emite `story`, `handoffs` ni `reports`.
- **Nombres**: `session()` escribe `project: "Codex"` fijo (`codex.rs` l.907), así que todas se llamarían igual. `session-name.ts` ya hace lo pedido con `project`: lo usa como título y, si se repite, suma «Inicio hh:mm:ss» en `detail` (en la flecha, `title` y `aria-label`). **No hay que tocarlo.**
- **De dónde sale la carpeta**: `payload.cwd` de `session_meta` (156 encabezados en 118 rollouts locales; solo conteo). Hoy `Meta` (`codex/line.rs` l.88) no lo lee. Claude usa `project_name` (`discovery.rs` l.52): el último tramo del primer `cwd`; con `C:\` da «C:».
- **Regla de B1**: N8B-B1-AC6 pide «cero rutas» en contratos y logs. El fixture `root.jsonl` l.1 tiene `cwd` `C:/inventado/PRIV-RUTA-A`, y `privacy_discards_transcript_values_and_preserves_input_bytes` (`tests/codex.rs` l.611) exige que `PRIV-` no aparezca.
- **«Dar por terminada»**: `Dismissals` (`dismiss.rs`) guarda `dismissed.json` y tiene **un solo dueño**, `Office` (`office.rs` l.1255). La sesión sigue oculta mientras `last_seen ≤ mark` (l.1282); si hay actividad nueva, `finish` borra la entrada (l.1885), y solo mira sesiones de Claude. `dismiss_session` (`commands.rs` l.50) rechaza `codex:<uuid>` porque `safe_id` (`usage.rs` l.99) no admite `:`. El worker manda todo a `office.dismiss` (`worker.rs` l.149). `Office` y `CodexHost` viven en el mismo hilo.
- **Flechas**: `EdgeInput.source` ya existe, fijo en `"claude"` (`session-edges.ts` l.75), y no llega a `EdgeArrow`.
- **Nombre de Main**: `agentName` (`view-models.ts` l.185) y el respaldo de `worldModel` (l.280) escriben «Claude».
- **Modelo**: `modelLabel` (l.343) acepta solo `claude-*`; `test-world.mjs` exige `modelLabel("gpt-x") === null`.
- **Ficha**: `island-card.ts` l.87–95 pide `get_agent_card` para todo lo que no es Main, y sin plugin dice «agente integrado de Claude Code» (l.15).
- **Deltas**: `onDeltaMsg` llama a `loadHistory()` si `storyRev !== undefined` (`main.ts` l.445): en una sesión Codex sería un `get_story` inútil por delta. El host emite como mucho uno cada 100 ms (`worker/codex.rs` l.164).

**Acciones exclusivas de Claude (relevadas)**

| Acción | Dónde | En Codex |
| --- | --- | --- |
| «Ir a Claude» y su aviso | `panel.ts` l.179 y l.285 | no se ofrece |
| Contestar preguntas, aprobar o rechazar permisos | `control.ts` (l.168 `withHeldPerms`), `waitDialog` | no se ofrece |
| Historial | `main.ts` l.249; `get_story` devuelve nulo | texto fijo |
| Definición del plugin y prompt en la ficha | `get_agent_card` | no se pide |
| Skills usadas | ficha | texto fijo |
| Contexto en % y su `title` de autocompactación | `contextLine` | solo tokens, sin % ni ese `title` |
| Avisos de Windows, límite estimado y rankings | worker y quota | ya son solo de Claude, sin cambio |
| Retomar | no existe en la UI (búsqueda de `retomar`, `reanudar` y `resume` en `ui/src`: 0) | nada que ocultar |

### Constraints
- 0 px en islas, agua, cielo y luz contra la base. No se toca `ui/src/scene/*.ts`. Cambia solo el HUD: textos de esquina, flechas, «Pausa», ficha, historial y pantalla vacía. Tokens y Monocraft, sin rojo nuevo, sin mayúsculas forzadas.
- Privacidad: los nombres salen de `sessionNames()`/`sessionName()`; nunca `title`, `waitDetail`, `cwd` ni ids en pantalla.
- **Regla «cero rutas» de B1, versión nueva** (reemplaza esa parte de N8B-B1-AC6): del `cwd` de Codex sale **solo el nombre de la última carpeta**, en `SessionView.project`. La ruta se recorta al parsear la línea y no se guarda en ninguna estructura. `SessionView.cwd` sigue vacío. Ni la ruta, ni otra carpeta, ni el servidor de una ruta UNC aparecen en el JSON, los logs o la pantalla. El nombre tampoco va a logs.
- `safe_id` no se afloja: lo usan `usage.log` y el control. `dismissed.json` no cambia de formato (`v: 1`).
- `types.ts` no se toca (`provider?` ya está en l.141). El JSON de las sesiones de Claude no cambia, y sin `provider` es Claude.
- ADR 0032, 0034 y 0035: sin cuadros ni temporizadores nuevos en reposo, una sesión por vez, nunca viaja sola.
- Las líneas existentes de `test-world.mjs`, `test-edges.mjs`, `test-card.mjs` y `test-ambient.mjs` no se editan. Un PR por tramo, sin mergear sin el OK de Alejo.

### Files to touch
**B2-core (10)**
1. `crates/office-core/src/codex/project.rs` (nuevo, puro)
2. `crates/office-core/src/codex.rs` (`mod project`, `session()` y `session_uuid`)
3. `crates/office-core/src/codex/line.rs` (solo la rama `session_meta` e `Identity`)
4. `crates/office-core/src/office.rs` (solo `config_and_dismissals`)
5. `crates/office-core/tests/codex.rs`
6. `crates/office-core/tests/fixtures/codex/root.jsonl` (solo el `cwd` de l.1)
7. `src-tauri/src/worker/codex.rs` (`advance`, `dismiss` y tests)
8. `src-tauri/src/worker.rs` (la llamada a `advance` y el mensaje `Dismiss`)
9. `src-tauri/src/commands.rs` (solo `dismiss_session`)
10. `docs/plan/n8b.md` (una línea en N8B-B1-AC6 que apunte a la regla nueva)

**B2-ui (16)**
11. `ui/src/session-presentation.ts` (pasa de filtro a ayudante de herramienta)
12. `ui/src/session-edges.ts`
13. `ui/src/edge-arrows.ts`
14. `ui/src/view-models.ts` (nombre de Main, ficha, «Pausa» y `sessionText`)
15. `ui/src/hud.ts` (solo el `title` del contexto)
16. `ui/src/island-card.ts`
17. `ui/src/chat.ts` (texto del historial vacío)
18. `ui/src/store.ts` (`waitingForUser`)
19. `ui/src/main.ts`
20. `ui/src/styles.css` (un bloque `/* N8B-B2 */` al final)
21. `ui/src/dev/fixture.ts` (`&codex=1`)
22. `scripts/test-codex-presentation.mjs`
23. `scripts/test-world.mjs` (un bloque `b2-*` al final)
24. `scripts/test-codex-view.mjs` (nuevo)
25. `ui/package.json` (`test:codex-view`)
26. `README.md` (l.5, flechas, «Pausa», l.17, y en privacidad el nombre de carpeta de Codex y `dismissed.json`)

### Out of scope
- Límites de Codex (N4), alertas, avisos de Windows para Codex.
- Historia, paquetes, skills, etapas o preguntas de Codex (el core no las emite).
- Filtro por herramienta, y mostrar la hora de inicio dentro de la flecha cuando dos nombres se repiten (hoy tampoco pasa en Claude).
- Registrar ids `codex:` en `usage.log`.

### Acceptance criteria
Base: el commit del que sale la rama, en otro worktree. Fixture: `?fixture=islas&codex=1`. **B2-core**: AC15–AC19. **B2-ui**: AC1–AC14.

- **N8B-B2-AC1** (alternar). `npm --prefix ui run test:codex-view` imprime `ok` en `b2.switch`: Claude → Codex → Claude por flecha, y otra vez con Ctrl+←/→:
  - `__ao.world().sessionId` y los `agentId` son los de la sesión elegida, sin ningún agente de la otra;
  - en Codex están `main`, dos islas de equipos distintos y el rol desconocido; se eligen Main, un `hub:<equipo>` y una isla;
  - la isla de Main se llama «Codex», y al volver «Claude».
- **N8B-B2-AC2** (distintivo). `b2.badge`:
  - la esquina empieza con `Claude · ` o `Codex · ` según la sesión, y sin sesión dice «Sin sesión»;
  - cada `.voxel-edge` de sesión tiene un `.voxel-edge__tool` con el texto exacto, y su `aria-label` lo incluye;
  - cada entrada de «Pausa» lo dice en su línea chica;
  - con `forcedColors: "active"` el texto sigue visible, y ninguna regla del bloque CSS distingue herramientas por color;
  - con la cámara en movimiento (arrastre derecho y viaje), el texto y la caja de los distintivos no cambian.
- **N8B-B2-AC3** (ficha). `b2.card`: isla Codex con rol conocido, con rol desconocido y Main:
  - `__aoCard.fetches()` no sube;
  - «Qué hace» dice «Codex no trae la definición de sus agentes.»; el modelo sale si se conoce y si no «Sin dato todavía»; skills dice «Codex no informa skills»;
  - no hay «Ver prompt» ni las palabras «Claude Code» o «plugin»;
  - después de panear y elegir la isla de nuevo, la ficha muestra lo mismo.
- **N8B-B2-AC4** (acciones). `b2.actions`, con una sesión Codex elegida y otra en pausa:
  - no existe ningún botón «Ir a Claude», «Aprobar» ni «Rechazar» para Codex;
  - «Dar por terminada» está en las dos en pausa; en la de Codex llama a `dismiss_session` con su id y la sesión sale de «Pausa», de las flechas y del mundo;
  - si el host responde `false`, el chat dice «No se pudo dar por terminada: volvió a trabajar.» con «Codex» como quien habla;
  - Historial abre y dice «Codex no informa historial»; durante 5 deltas de Codex, `get_story` se llama 0 veces;
  - un delta Codex con una espera `permission` inventada no abre diálogo ni suma a «Te esperan».
- **N8B-B2-AC5** (nombres y privacidad). `test:world` imprime `CHECK b2-names ok` y `CHECK b2-privacy ok`:
  - una sesión Codex se llama como su `project`; con el respaldo, «Codex»;
  - dos Codex de la misma carpeta, o una Codex y una Claude, suman `Inicio hh:mm:ss` en `detail`, y su `aria-label` es distinto;
  - si ninguna Codex comparte nombre con una de Claude, los nombres de Claude son idénticos a los de la base;
  - `git diff <base> -- ui/src/session-name.ts` está vacío;
  - con `title`, `cwd`, `waitDetail` y descripciones `SECRET-*`, `edgeModel`, `worldModel`, `islandCard` y `hotbarModel` no contienen `SECRET` ni el uuid como texto visible. En `test:codex-view`, tampoco el `textContent`, `title` ni `aria-label` de `body`.
- **N8B-B2-AC6** (campos ausentes). `CHECK b2-optional ok`: sin `model`, `roleTotals`, `tasks`, `context` ni `skills`, y sin agente `main`, `worldModel`, `islandCard` y `cornerModel` no lanzan ni escriben `undefined`, `null` o `NaN`. `codexModelLabel` acepta `gpt-*`, `codex-*` y `o<n>*`, y da `null` a rutas, espacios y textos de más de 40 caracteres.
- **N8B-B2-AC7** (Claude intacto). `test:codex-presentation` (reescrito) en 0: sin `provider`, o con un valor desconocido, `providerOf` da `claude`. Sin `&codex=1`, el fixture emite los mismos mensajes que la base.
- **N8B-B2-AC8** (bordes). `b2.edges`:
  - la sesión Codex elegida desaparece por delta → se elige otra con la regla de hoy y no quedan islas de Codex;
  - solo hay sesiones Codex → el mundo se dibuja;
  - no hay ninguna → «No hay sesiones abiertas. Abrí Claude Code o Codex en un proyecto y aparece acá.»;
  - sesión `stale` → sin flecha.
- **N8B-B2-AC9** (tamaño). `b2.layout`, a 1280×800 y 900×600, con 3 flechas por lado, «+N» y la ficha o el historial abiertos: ninguna flecha corta al resto del HUD ni a otra flecha, y «Claude»/«Codex» se leen enteros. Salen capturas con sesión Claude y Codex elegidas, ficha Codex y «Pausa», de día y de atardecer.
- **N8B-B2-AC10** (0 px). `capture-web --fase n8` da sha256 idénticos a la base en: `--fixture lod`, `equipos` y `viaje --session 0..3` (`overview,hero,main-close,island-close`), y `--fixture islas --at 45000 --pose overview,hero --canvas 1`; todo de día y `--sky atardecer`.
- **N8B-B2-AC11** (reposo). `b2.rest`: con Codex elegida, `qa-ambient=0` y sin deltas, `__aoScene.stats().frames` suma 0 en 30 s. `git diff <base> -- ui/src | Select-String '^\+.*(setInterval|setTimeout|requestAnimationFrame)'` da 0 líneas.
- **N8B-B2-AC12** (costo, reloj real, sin `page.clock`, máquina quieta, **máximo** de 3 corridas alternadas de 100 deltas). `b2.cost` lee `__ao.deltaMs()` (solo DEV): con 6 sesiones, el delta más lento de una sesión Codex ≤ el más lento de una de Claude con los mismos agentes + 1 ms, y ≤ 8 ms.
- **N8B-B2-AC13** (suites). `typecheck`, `test:world`, `test:chat`, `test:card`, `test:edges`, `test:ambient`, `test:scene`, `test:codex-presentation`, `test:codex-view` y `check-tokens.mjs` en 0. `git diff <base> --numstat` da 0 líneas quitadas en los `scripts/test-*.mjs` existentes, salvo `test-codex-presentation.mjs`. En el PR, `rust` y `ui` en `pass`, y `--name-only` ⊆ los archivos de B2-ui + este plan.
- **N8B-B2-AC14** (OK de Alejo, manual). Aprueba las capturas de AC9 y prueba el release con una sesión real de cada herramienta: nombre de carpeta, «Dar por terminada», reinicio de la app y vuelta al escribir de nuevo.
- **N8B-B2-AC15** (nombre de carpeta). `cargo test -p office-core codex::project` en 0, con esta tabla:

  | `cwd` | Nombre |
  | --- | --- |
  | `C:\PRIV-U\trabajo\demo`, `C:/PRIV-U/demo/`, `/home/PRIV-U/demo`, `\\?\C:\PRIV-U\demo` | `demo` |
  | `\\PRIV-SRV\compartido\demo`, `\\?\UNC\PRIV-SRV\compartido\demo` | `demo` |
  | `\\PRIV-SRV\compartido` | `compartido` |
  | `\\PRIV-SRV`, `C:\`, `C:`, `/`, `\\?\C:\` | ninguno |
  | vacío, espacios, `.`, `..`, o con caracteres de control | ninguno |
  | nombre de más de 80 caracteres | los primeros 80, sin partir un carácter |

  «Ninguno» deja `project: "Codex"`.
- **N8B-B2-AC16** (la ruta no sale). `cargo test -p office-core --test codex` en 0:
  - `root.jsonl` l.1 pasa a `C:/PRIV-DISCO/PRIV-RUTA-A/proyecto-inventado`; el test de privacidad conserva todas sus aserciones, incluida `!output.contains("PRIV-")`, y suma `project == "proyecto-inventado"` y `cwd == ""`;
  - test nuevo `project_never_carries_a_path`: con una carpeta `PRIV-` en cada nivel salvo el último, para disco, UNC y `/`, ni el JSON, ni el `Debug` de las estadísticas, ni `project` traen `PRIV-`, `/` o `\`;
  - `cwd` ausente, nulo o de otro tipo → la sesión existe, se llama «Codex», y `malformed` es el de la base;
  - fork: usa el `cwd` de su propio encabezado, aunque después llegue el del padre; un subagente no cambia el nombre de la sesión; un segundo encabezado del mismo id y el `cwd` de `turn_context` se ignoran;
  - `git diff <base> -- crates src-tauri | Select-String '^\+.*(log\(|println|eprintln).*(project|cwd)'` da 0 líneas.
- **N8B-B2-AC17** (ocultar y volver). `cargo test -p agent-office codex` en 0:
  - una sesión en pausa → `Dismissed`, un delta con su id en `sessionsRemoved`, y no está en `append_to`;
  - trabajando → `Busy`; desconocida o ya oculta → `NotFound`; en los tres casos `dismissed.json` no cambia;
  - una línea sin actividad (tipo desconocido) no la trae de vuelta; un `task_started` posterior sí, y su entrada se borra;
  - con el mismo UUID en Claude y en Codex, ocultar una no oculta la otra.
- **N8B-B2-AC18** (ids y reinicio). En el mismo comando:
  - la validación acepta `codex:<uuid>` y los ids de Claude, y rechaza `codex:`, `codex:..\x`, `codex:<uuid>x`, un UUID en mayúsculas y `otro:<uuid>`;
  - con un `CodexHost` y un `Dismissals::load` nuevos sobre el mismo archivo, la sesión no aparece en ningún delta ni en `append_to`;
  - ocultar una de Codex y después una de Claude deja las dos entradas en el archivo.
- **N8B-B2-AC19** (Claude intacto, B2-core). `cargo test --workspace --locked` en 0, con `tests/fase1.rs` y `tests/usage.rs` sin editar. `git diff <base> --name-only` ⊆ los archivos de B2-core + este plan. En el PR, `rust` y `ui` en `pass`.

## Diseño y trade-offs
- **Un solo `Store`**: las sesiones Codex entran como `SessionView`, así que flechas, viaje, precarga y nudos funcionan sin tocar la escena. *Descartado*: un `Store` o un selector aparte por herramienta.
- **`providerOf(s)` es la única pregunta por la herramienta**: nadie mira el prefijo `codex:` del id.
- **Distintivo como texto**: en la flecha es una línea propia; en la esquina y en «Pausa», un prefijo del texto que ya existe. Nada depende del color ni de un ícono. *Descartado*: logos (marca, licencia y dibujo nuevo) y un chip de color.
- **`EdgeArrow.aria` no cambia**: `edge-arrows.ts` le suma ` · Codex` al armar el botón. Así las aserciones de N7 sobre el modelo siguen valiendo.
- **«+N» no lleva herramienta**: puede agrupar sesiones de las dos. No es una flecha de sesión.
- **El nombre se recorta en el parser**: `Identity` guarda `project`, nunca `cwd`. Así ninguna estructura, `Debug` ni error puede filtrar la ruta. Se decodifica aparte y con tolerancia: un `cwd` raro no invalida el encabezado.
- **No se reusa `project_name` de Claude tal cual**: con `C:\` devuelve «C:» y con `\\servidor`, el nombre del servidor. Para Codex eso es «sin nombre». La regla de Claude no cambia.
- **Un solo dueño de `dismissed.json`**: `Office` presta sus `Dismissals` al host de Codex. *Descartado*: una segunda instancia (cada una pisaría el archivo de la otra) y un archivo aparte (dos listas para lo mismo).
- **Ruta por id en el host**: `codex::session_uuid(id)` valida `codex:` + UUID y decide quién atiende. En la UI, la herramienta se sigue leyendo de `provider`.
- **`last_activity_at` es el `last_seen` de Codex**: sale de los eventos, no del `mtime`, así que cerrar o tocar el archivo no trae la sesión de vuelta.
- **Dos tramos**: B2-core no depende de N7 y es seguro solo, porque la UI sigue filtrando. Separarlo deja al Rust de N4 y de B2 convivir poco tiempo.
- **Guardas en el origen**: `waitingForUser` excluye Codex, y con eso caen «Ir a Claude», permisos, preguntas y diálogo sin tocar `panel.ts` ni `control.ts`.
- **`kind: "codex"` en la ficha**: evita pedir la definición y elige los textos. `IslandModel` y `WorldModel` no ganan campos (`test-world.mjs` fija sus claves).

## Riesgos y edge cases
- **Más deltas en pantalla**: una sesión Codex activa ahora repinta HUD y mundo. `hudSig` y `worldSig` ya cortan lo repetido; lo mide AC12.
- **La app abre en una sesión Codex** si es la que trabaja (`defaultId` no distingue): es lo decidido en D3.
- **Flechas más altas** por la línea nueva: a 900×600 entran 3 + «+N». Si AC9 falla, la herramienta pasa a la línea del estado; no se baja el tope de 3.
- **Codex recién iniciado sin rol**: cae en «Subagente»; al conocerse el rol, la isla cambia de id y la ficha abierta se cierra, igual que hoy en Claude.
- **`usage.log`**: `usageMark` con id `codex:` lo rechaza `safe_id`: la acción no se registra. Se deja así.
- **Dos sesiones en la misma carpeta**: el texto de las flechas es igual y la hora va en `title` y `aria-label`, como hoy en Claude. Entre herramientas las separa el distintivo.
- **Codex abierto en la carpeta del usuario**: la última carpeta es el nombre de usuario. Pasa igual en Claude; se acepta.
- **Ocultar mientras un subagente todavía se está leyendo** (primeros segundos de la app): su actividad puede ser posterior a la marca y la sesión vuelve. Se oculta de nuevo.
- **La sesión oculta sale de la vigencia** (90 min): su entrada queda hasta 30 días, y si se reanuda con actividad nueva, vuelve. Es la regla de Claude.

## Ordered steps
**B2-core**
1. `codex/project.rs`: `pub(super) fn project_leaf(cwd: &str) -> Option<String>` con la tabla de AC15.
2. `codex/line.rs`: en `session_meta`, una segunda decodificación tolerante que lee solo `cwd` (si falla, nada), y `Identity.project: Option<String>` = `project_leaf(...)`. No tocar la rama `TokenCount`, `UsageEvent` ni `Record` (N4).
3. `codex.rs`: `session()` usa `root.identity.project` o «Codex»; `pub fn session_uuid(id: &str) -> Option<&str>`. No tocar `Rollout` ni `Replay` (N4).
4. `office.rs`: `pub fn config_and_dismissals(&mut self) -> (&Config, &mut Dismissals)`, para prestar los dos a la vez.
5. `worker/codex.rs`:
   - `advance(&mut self, now, cfg, dismissals: &mut Dismissals)`: en `refresh`, con el snapshot completo primero `prune` y `next_deadline`; después borra las entradas de las sesiones con `last_activity_at > mark` y saca las que siguen ocultas, antes de comparar y publicar;
   - `pub(super) fn dismiss(&mut self, id: &str, now: i64, dismissals: &mut Dismissals) -> (DismissResult, Option<Delta>)`: mismas reglas que `Office::dismiss`; guarda `mark = last_activity_at`, saca la sesión del snapshot y devuelve el `diff`, actualizando `published`.
6. `worker.rs`: `advance` recibe los dos préstamos; en `WorkerMsg::Dismiss`, si `session_uuid(&id)` da algo atiende el host de Codex (sin host, `NotFound`), y si no `office.dismiss`. El log sigue diciendo solo el resultado.
7. `commands.rs`: `dismiss_session` acepta `safe_id(id) || codex::session_uuid(id).is_some()`, en una función privada con test. `get_story` no cambia.
8. Tests de AC15–AC19, fixture y la línea en `docs/plan/n8b.md`.

**B2-ui** (la numeración sigue por tramo)
1. `session-presentation.ts`: quitar `visibleSnapshot` y `visibleDelta`; exportar `type Provider = "claude" | "codex"`, `providerOf(s: { provider?: string }): Provider` y `providerLabel(p: Provider): string`. Imports solo de tipos (el test lo carga con node).
2. `session-name.ts` no se toca: con `project` real ya nombra y desambigua.
3. `session-edges.ts`: `source: providerOf(s)`; `EdgeArrow` suma `source: string`. `edge-arrows.ts`: `span.voxel-edge__tool` después del estado, y `aria-label` = `${a.aria} · ${providerLabel}`.
4. `view-models.ts`:
   - `agentName(a, provider: Provider = "claude")`; lo pasan `islandOf`, `roleIsland`, el respaldo de `worldModel` y `activeText` de `cornerModel`;
   - `sessionText` con prefijo `${providerLabel} · `, salvo «Sin sesión»;
   - `meta` de `HotbarModel.paused[]` lleva el mismo prefijo;
   - `IslandCardModel.kind` suma `"codex"` (también para Main: título «Codex»), con `plugin` nulo;
   - `export function codexModelLabel(id): string | null` aparte; `modelLabel` queda igual.
5. `hud.ts`: `ctxBox.title` solo si `ctx.level !== null`. «Pausa» y «Dar por terminada» no cambian.
6. `island-card.ts`: `kind === "codex"` no llama a `fetchDef`; textos de AC3 (Main usa «El agente principal de la sesión.»).
7. `chat.ts`: `setHistory(entries, emptyText = "Todavía no hay mensajes")`.
8. `store.ts`: `waitingForUser` excluye `providerOf(s) === "codex"`.
9. `main.ts`: aplicar el snapshot y los deltas sin filtro; `loadHistory` sale antes con `chat.setHistory([], "Codex no informa historial")`; texto nuevo en `updateEmpty`; `localLine` usa `providerLabel` de la sesión en `speaker` y en el texto; en DEV, `__ao.deltaMs()` con la duración de cada `refreshAll` de un delta. **No** tocar `acceptQuota` ni la llamada a `cornerModel` (N4).
10. `styles.css`: `.voxel-edge__tool` con `--fs-label` y `--text-2`, sin elipsis.
11. `fixture.ts`: `&codex=1` suma una sesión Codex trabajando (Main, dos hijos de equipos distintos con rol conocido, uno con rol desconocido y sin modelo) y otra en pausa, con ids `codex:`, `project` inventado (una comparte carpeta con una de Claude) y textos inventados. `dismiss_session` responde `false` si el id está en `window.__aoRefuse`. Compatible con `&sessions=N`. Con `&codex=1` quedan `window.__aoDelta(delta)` (emite por `emit`) y `window.__aoCalls()` (cuenta de comandos por nombre) para `b2.actions`, `b2.edges` y `b2.cost`.
12. Tests, `test:codex-view` (arranque y reloj de `test-edges.mjs`; `b2.cost` sin reloj falso), README.

**Estimación**: B2-core ≈ 1 d (nombre 0,4; ocultar 0,6). B2-ui ≈ 1,5 d (modelos y textos 0,5; HUD, ficha y `main.ts` 0,35; fixture, tests, medición y capturas 0,65). **Total ≈ 2,5 d.**

## Reparto con N4 y orden de merge
**Rust: N4 y B2-core**

| Archivo común | N4 | B2-core |
| --- | --- | --- |
| `codex/line.rs` | rama `TokenCount`, `UsageEvent`, `Record`, `limits_of` | rama `session_meta`, lectura de `cwd`, `Identity` |
| `codex.rs` | `mod limits`, `Rollout`, `Replay` | `mod project`, `session()`, `session_uuid` |
| `worker/codex.rs` | campos de límites, `deadline`, `take_limits` | `advance`, `dismiss` |
| `worker.rs` | bloque nuevo **después** de la llamada a `advance` | la línea de la llamada a `advance` y `WorkerMsg::Dismiss` |
| `commands.rs` | `QuotaUpdate`, `QuotaHost` | `dismiss_session` |

- Solo N4: `codex/limits.rs`, `codex/incremental.rs`, `tests/codex_limits.rs`. Solo B2-core: `codex/project.rs`, `office.rs`, `tests/codex.rs`, `root.jsonl`, `docs/plan/n8b.md`.
- Los tests nuevos de `worker/codex.rs` van en un módulo propio de cada uno: `mod limits_tests` y `mod dismiss_tests`.

**UI: N4 y B2-ui**

| Archivo común | N4 | B2-ui |
| --- | --- | --- |
| `view-models.ts` | `CornerModel.codexLines`, `windowText`, firma de `cornerModel` | `agentName`, `worldModel`, ficha, «Pausa», `sessionText` y `activeText` |
| `hud.ts` | caja `voxel-corner__codex` | `ctxBox.title` |
| `main.ts` | `acceptQuota`, llamada a `cornerModel`, Consumo en `drawLayer` | filtro, `loadHistory`, `updateEmpty`, `localLine`, `deltaMs` |
| `styles.css` | bloque `/* N4 */` al final | bloque `/* N8B-B2 */` al final |
| `fixture.ts` | `quota()` y `fixtureListen` | sesiones Codex, `__aoDelta`, `__aoCalls`, `__aoRefuse` |
| `test-world.mjs`, `package.json` | bloque `n4-*`, `test:limits` | bloque `b2-*`, `test:codex-view` |
| `README.md` | l.12 y viñeta de límites | l.5, flechas, «Pausa», l.17, viñetas de carpeta y `dismissed.json` |

- Solo N4: `types.ts`, `usage-panel.ts`, `test-limits.mjs`. Solo B2-ui: los demás archivos de su lista.

**Orden y personas**
- Merge: **N4 → N7 → B2**, confirmado. Dentro de B2, core antes que ui. B2-core no depende de N7: si N7 se demora, puede entrar apenas entre N4.
- Un engineer hace N4 (core, host y UI). El otro hace B2-core desde `main` y después B2-ui sobre N7. B2-ui se desarrolla contra el fixture, sin esperar a B2-core.
- Antes de cada tester se mergea `main`. Conflictos esperables, todos de líneas vecinas y sin decisión: `cornerModel`, la llamada a `advance` en `worker.rs`, las líneas `mod` de `codex.rs` y los finales de `styles.css` y `test-world.mjs`. Se conservan los dos lados.

## Desvíos respecto de lo pedido
1. **Se reescribe `test-codex-presentation.mjs`**: hoy afirma que Codex no se ve, que es justo lo que B2 cambia.
2. **Historial** se suma a las acciones que no se ofrecen: el core no lo soporta en Codex.
3. **Disco raíz y servidor UNC solo** se llaman «Codex»: Claude mostraría «C:» o el servidor. Es la única diferencia de nombres con Claude.
4. **«Retomar»** no existe hoy en la UI: no hay nada que ocultar.
5. **«+N»** no lleva distintivo, porque agrupa sesiones de las dos herramientas.

## Open questions y assumptions
1. Supuesto: `SessionView.provider` sigue siendo opcional y ausente en Claude.
2. Supuesto: si una línea existente de `test-edges.mjs` fija el `aria-label` completo del botón, se reporta como `design`; no se edita.
3. CI no corre `test:edges`, `test:card` ni `test:ambient`: el engineer los corre en local y pega el resultado en el PR.

## Memory
- **ADR para registrar al cerrar** («Dos herramientas, un cielo», enmienda 0035): Claude y Codex comparten `Store`, flechas y viaje; la herramienta se lee siempre como texto; lo exclusivo de Claude no se ofrece en Codex; la UI lee la herramienta de `provider`, nunca del id; de la ruta de Codex sale solo la última carpeta; `dismissed.json` tiene un solo dueño para las dos.
- **Lección**: al sumar una fuente, revisar qué consulta dispara cada delta (`storyRev` 0 pedía la historia en cada uno). Fuente: planificación de B2.

## Decisiones de Alejo, 22/12
- **D1 · Nombre de una sesión Codex: B.** La carpeta del proyecto, igual que Claude; solo la última carpeta, nunca la ruta.
- **D2 · «Dar por terminada» en Codex: B.** Funciona como en Claude, con la misma regla para volver y sobrevive al reinicio.
- **D3 · Qué sesión se abre al arrancar o cuando se cierra la elegida: A** (recomendación, sin objeción). La regla de hoy para las dos herramientas.
- **D4 · Historial en Codex: A** (recomendación, sin objeción). El botón queda y dice «Codex no informa historial».

## Revisions
- 22/12: decisiones D1–D4. B2 se parte en B2-core (Rust, AC15–AC19) y B2-ui (AC1–AC14). Cambian AC4 (se puede ocultar) y AC5 (nombre por carpeta). La regla «cero rutas» de N8B-B1-AC6 pasa a «solo la última carpeta». Reparto con N4 rehecho por función.
