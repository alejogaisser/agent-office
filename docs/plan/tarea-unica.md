<!-- software-team plan -->
# Proyectos, tareas y sesiones de cualquier IA en el mismo mundo

Estado: **aprobado por Alejo, con dos PR** (22/12/2026). Base: `main` en `c1c1d5a`.
Decisiones: [0038](../decisions/0038-una-tarea-es-un-worktree.md), [0039](../decisions/0039-herramienta-y-modelo-separados.md) y [0040](../decisions/0040-agentes-de-cualquier-origen.md), aceptadas con ese OK.

> **Resumen**
>
> **Proyecto → tareas → sesiones → agentes.** Una flecha es un proyecto. Al entrar ves el mundo de la tarea activa. Un cartel lista las tareas del proyecto y te deja cambiar entre ellas.
>
> | Nivel | Qué es | Dónde se ve |
> | --- | --- | --- |
> | Proyecto | El repositorio de git. Dos copias con el mismo nombre son dos proyectos | La flecha. Si se repite el nombre: «agent-office · orca-prueba» |
> | Tarea | Una rama en su propia carpeta (worktree) | Una fila del cartel: rama, recorrido, modelo y estado |
> | Sesión | Claude, Codex u otra IA trabajando en la tarea | Una isla. La primera está en el centro |
> | Agente | Cada agente que lanzó una sesión, sea de los tuyos o no | Su isla de siempre, con el modelo en el cartel |
>
> - **La estética no cambia.** Mismas islas, despliegues, puentes, nudos, tema y tipografía. La carpeta de la escena no se toca, y un criterio lo comprueba. Lo nuevo son textos de carteles y una lista con los estilos de la barra.
> - **Tu prueba en Orca** (una rama con Codex y otra con Claude) pasa a ser una flecha con dos tareas. En 7 días hubo 50 sesiones: 37 caen en 6 proyectos y 13 quedan sueltas, porque son de Home o de carpetas sin git.
> - **Un agente lanzado por Orca** se une a la tarea que lo lanzó cuando hay prueba. La prueba de hoy dejó una marca exacta, así que ese tramo entra en el plan.
> - **Si otra tarea pide permiso**, su fila o su flecha parpadea. Si la app no tiene el foco, llega además el aviso de Windows, como hoy. La app nunca te cambia de lugar sola.
> - **Son nueve tramos en dos carriles.** Tenés que mirar la app dos veces: con los carteles nuevos y al final, con todo junto.
> - **Queda abierto** solo si más adelante se lee la lista de Orca para herramientas sin lector.

## Handoff

### Goal
Cada proyecto ocupa una flecha y cada tarea, un solo lugar: un mundo, una fila en el cartel de su proyecto y una entrada en «Pausa». Adentro se ve el flujo: por qué herramientas y modelos pasó, quién la tiene ahora, qué agentes trabajaron, quién lanzó a cada uno y con qué modelo. Vale para cualquier agente, no solo los de gaisser-agents. Sumar otra herramienta es escribir un lector y registrarlo, sin cambiar la interfaz ni los lectores que ya existen.

### Why
Alejo coordina con Orca, donde una tarea es un worktree y la trabajan varias IA. Hoy la app muestra cada sesión suelta: no se ve que Codex empezó algo que siguió Claude, dos ramas del mismo proyecto parecen cosas distintas, y la app «se te llena de sesiones». Quiere cerrar el proyecto con una base que sirva para «cualquier IA» y ver «bien el flujo de todas»: qué agente desplegó Main, con qué herramienta y con qué modelo.

### Context

**Cómo es hoy**
- Claude lo lee `Office` (`crates/office-core/src/office.rs`). Codex lo lee `IncrementalReader` (`codex/incremental.rs`), y `CodexHost` (`src-tauri/src/worker/codex.rs`) calcula sus deltas. `worker.rs` maneja los dos en un solo hilo.
- La UI guarda sesiones en `ui/src/store.ts`, dibuja la elegida con `worldModel` (`view-models.ts`) y pone una flecha por sesión (`session-edges.ts`). La escena viaja cuando cambia `WorldModel.sessionId`.
- `providerOf` (`session-presentation.ts`) convierte en Claude cualquier valor que no sea `codex`. `scripts/test-codex-presentation.mjs` l.11 exige ese comportamiento.
- El modelo se filtra con una expresión por herramienta (`modelLabel`, `codexModelLabel`). Claude Code con DeepSeek hoy dice «Sin dato todavía».
- El árbol de lanzamientos ya se calcula y se dibuja con puentes. Lo que falta: el modelo está solo en la ficha y es el de un agente por rol, y quién lanzó a cada uno no se dice en ningún lado.
- Un agente cuyo lanzamiento no se encuentra figura como lanzado por Main (`AgentTracker::new`), sin prueba.
- Un agente de otro plugin llamado `tester` o `architect` se muestra como el de gaisser-agents, porque `role_for` descarta el prefijo. En Codex, un rol fuera del catálogo se pierde y queda «Subagent» (`safe_role`).
- La escena admite islas con cualquier `parentId`: las hijas del centro cuelgan de un nudo por equipo y las demás van junto a su padre. Una isla ubicada no se mueve.

**Cuánto vive una sesión en la app (define el diseño)**

| Caso | Sale de la app |
| --- | --- |
| Claude, se cierra su proceso | a los 30 s (`closed_grace_seconds`) |
| Claude, quieta y sin espera | a los 30 min (`active_window_minutes`) |
| Claude, terminó su turno | a las 4 h (`finished_max_minutes`) |
| Codex, sin actividad | a los 90 min (`retention_ms`) |

**Comprobado el 22/12 con datos reales, solo metadatos** (scripts descartables fuera del repo)

| Pregunta | Resultado |
| --- | --- |
| ¿La carpeta alcanza para juntar el relevo? | Sí. `quota-relevo-prueba` da «Codex `gpt-6.2-sol` 19:32:33 → Claude `claude-opus-5-5` 19:32:56» |
| ¿Se distinguen Home y el checkout principal? | Sí. De 48 sesiones de 7 días: 6 en un worktree enlazado, 30 en un checkout principal y 12 sin git (Home entre ellas) |
| ¿Juntar por carpeta a secas serviría? | No. En `C:\dev\agents` hay 12 sesiones de temas distintos |
| ¿La carpeta cambia durante la sesión? | Sí: hay sesiones de Claude con hasta 7 `cwd`. Una cambió de raíz. Vale la primera |
| ¿Cuánto cuesta clasificar carpetas? | 48 sesiones, dos veces cada una: 32 ms en Python |
| ¿Cuánto cuesta buscar tramos viejos? | 107 encabezados de Codex: 7 MB, 30 ms. 38 sesiones de Claude, principio y final: 21 ms |
| ¿Codex informa quién sirve el modelo? | Sí, `session_meta.model_provider` (107 de 107: `openai`) |
| ¿El botón «Hand off to agent» deja una marca? | Sin comprobar. El código de Orca arma un texto (`prepareSessionHandoffPrompt`), así que parece un pedido común. El diseño no lo necesita |
| ¿Agregar la isla de otra sesión hace viajar a la cámara? | No. `setWorld` solo mira `sessionId`. El encuadre se abre, como con cualquier isla nueva |
| ¿El modelo pedido y el usado difieren alguna vez? | En esta PC, no. 81 de 479 lanzamientos de Claude nombran un modelo, siempre con alias; 80 usaron esa familia y uno no llegó a responder |
| ¿`model` del `.meta.json` es el modelo pedido? | **No.** Suele ser el ya resuelto: 194 de 479 traen un id sin que la llamada nombrara modelo. Lo pedido es solo `input.model` de la llamada `Agent` o `Task` |
| ¿Se une un agente de Codex con su lanzamiento? | Sí, 35 de 35: el final de `agent_path` es el `task_name` de una sola llamada `spawn_agent` del hilo padre |
| ¿Se sabe quién lanzó a cada agente de Claude? | En 14 días, 140 de 146. Los otros 6 no traen tipo ni llamada |
| ¿Hay agentes que lanzan agentes? | Ninguno en esta PC (479 de Claude y 35 de Codex, todos de profundidad 1). Se prueba con datos sintéticos |
| ¿Se identifica el proyecto leyendo solo `.git`? | Sí. 50 sesiones de 7 días en 9 ms: 6 proyectos, con los dos `agent-office` separados y 13 sesiones sin proyecto. El archivo `.git` de un worktree mide menos de 100 bytes y ya nombra la carpeta común |
| ¿Queda marca de un lanzamiento por Orca? (P1, hecha) | Sí. El `messageId` del resultado es igual al `client_id` del primer mensaje del rollout, en los dos casos |
| ¿Esa marca se confunde al inspeccionarla después? | No, si se mira la hora. El id empieza con milisegundos: los dos caen dentro de los 3,8 s que duró la llamada. El mismo valor aparece después en otra llamada y en un texto |
| ¿`orca worktree list` dice quién lanzó a quién? | No. `orca worktree list --json` da el worktree padre, pero no si lo creó una persona o un agente. Era nulo en los tres worktrees de ese momento |

### Constraints
- Solo lectura y sin red nueva. ADR 0002, 0003, 0005, 0016, 0033, 0035, 0036 y 0037 siguen iguales, salvo las enmiendas de 0038, 0039 y 0040.
- Ni prompts, ni rutas completas, ni ids en pantalla o logs. De una carpeta sale solo su nombre. Si dos proyectos se llaman igual, se suma el nombre de la carpeta de arriba, nunca el de la carpeta del usuario.
- Lo que una fuente no informa se dice («Codex no informa historial») o se omite. Nunca se completa. Vale también para quién lanzó a un agente.
- Una respuesta a un permiso o a una pregunta va siempre a la sesión que lo pidió, con su id real. Nunca a «la tarea» ni a la sesión actual.
- Las sesiones abiertas fuera de Orca siguen las mismas reglas. Las que no tienen proyecto se ven como hoy, con el modelo en los carteles.
- 0 px de diferencia en islas, agua, cielo y luz. **Requisito duro de Alejo: la estética se mantiene.** No se toca nada de `ui/src/scene/`, tampoco su CSS, ni `ui/src/theme.ts`. Lo nuevo es lógica, texto en los carteles y una lista con las clases, colores y tipografía que ya existen.
- Sin dependencias nuevas. Sin temporizadores ni cuadros nuevos en reposo.
- Textos en español rioplatense, solo con `textContent`.

### Files to touch
Cada tramo tiene sus archivos en [Slices](#slices). En total: `crates/office-core/`, `src-tauri/src/`, `ui/src/` (menos `scene/`), `scripts/`, `.github/workflows/ci.yml`, `README.md`.

### Out of scope
- Lectores de OpenCode, Copilot u otra herramienta. Acá se demuestra que entran.
- Lanzar, frenar o coordinar agentes; escribir en Orca; leer su base interna.
- El proyecto entero dibujado con todas sus islas juntas. Una isla por cada tramo, una línea de tiempo en el mundo, puentes con otro aspecto o un nudo por plugin.
- «Dar por terminado» un proyecto entero de una vez.
- F3, F4, F5 y F6.
- Juntar o separar sesiones a mano.
- Las opciones de [Para elegir aparte](#para-elegir-aparte).

### Acceptance criteria

**Tramo 1 · herramienta y modelo en el core**
- AC1: toda sesión trae `tool` con `id`, `label` e `informs`, y Claude ya no va sin herramienta. Check: `cargo test -p office-core --test tool`. Pass: Claude y Codex con los valores de la tabla del contrato.
- AC2: el nombre de modelo se limpia en el core con una sola regla. Check: mismo test, con `claude-opus-5-5-20261201`, `gpt-6.2-sol`, `deepseek-chat`, `qwen3:8b`, `qwen/qwen3-coder`, `<synthetic>`, `C:\m\x.gguf`, `/m/x.gguf`, un texto con espacios y uno de 200 caracteres. Pass: los cinco primeros pasan; los demás dan nulo.
- AC3: una tercera fuente de prueba, que vive solo en los tests, pasa por el worker: sale en el snapshot, emite deltas y se puede dar por terminada. Check: `cargo test --workspace --locked host`. Pass: ok, y el diff que la agrega no toca `office.rs` ni el lector de Codex.
- AC4: un id que llega de la interfaz con otra forma se rechaza. Check: test con `../x`, `codex:`, `:x`, `a b:1`, 300 caracteres y un salto de línea. Pass: `false` en todos, sin mensaje al worker.

**Tramo 2 · interfaz sin nombres de herramienta fijos**
- AC5: una herramienta desconocida se muestra con su `label`; sin `tool` dice «Herramienta sin identificar». En ningún caso dice «Claude». Check: `npm --prefix ui run test:codex-presentation` y el caso `tool.unknown` de `test:codex-view` (esquina, flecha, «Pausa», isla central, ficha, historial). Pass: ok.
- AC6: ningún archivo de `ui/src` decide por el nombre de la herramienta. Check: `test:codex-presentation` busca comparaciones con `"claude"` y `"codex"` fuera de `dev/`, de los límites (N4) y de los recursos (N5). Pass: 0.
- AC7: con Claude y Codex nada cambia a la vista. Check: `test:codex-view`, `test:edges`, `test:card`, `test:world` y `test:chat`. Pass: ok; en los tests solo cambia cómo se arma el dato de entrada (`provider` pasa a `tool`).
- AC8: una sesión cuya herramienta no informa estado, con actividad reciente, tiene flecha y dice «sin dato de estado». Check: `test:world`. Pass: ok, nunca «trabajando».

**Tramo 3 · los agentes en el core**
- AC29: un agente de otro plugin conserva su identidad. `otro-plugin:tester` no toma nombre, color ni equipo del Tester de gaisser-agents, ni comparte su isla. `gaisser-agents:*`, `dev-team:*` y los nombres sin prefijo siguen como hoy. Check: `cargo test -p office-core --lib roles`. Pass: ok.
- AC30: en Codex, un rol fuera del catálogo con nombre válido (`[A-Za-z0-9_-]{1,64}`) se muestra con ese nombre y en el equipo general. Uno inválido (espacios, ruta, 65 caracteres, salto de línea) sigue siendo «Subagent». Las revisiones automáticas (`guardian`) siguen ocultas. Check: `cargo test -p office-core --test codex`. Pass: ok.
- AC31: quién lanzó a cada agente sale de la llamada encontrada, de la profundidad 1 (Main) o del `parent_thread_id` de Codex. Sin nada de eso, `parentKnown` es `false`. Check: `cargo test -p office-core --test agents`, con tres niveles sintéticos en cada herramienta. Pass: ok.
- AC32: `askedModel` sale solo de la llamada que lanzó al agente. El modelo de `.meta.json` y el de la definición no cuentan; si la llamada no nombra modelo, o el enlace de Codex no es único, es nulo. Check: mismo test. Pass: ok.
- AC33: `modelDiffers` sigue la [regla](#modelo-pedido-y-usado). Check: mismo test, con la tabla de la regla. Pass: ok.
- AC34: ni el pedido, ni la descripción, ni `task_name` aparecen en campos nuevos del JSON, en logs ni en `Debug`. `AgentView.description` ya existía: trae el título que la sesión le puso al agente, y en Codex el último tramo de `agent_path` si es un nombre simple, nunca la ruta. Check: centinela `PRIV-` en cada uno. Pass: 0 apariciones.

**Tramo 4 · los agentes en la interfaz**
- AC35: el cartel de cada isla de agente dice el modelo usado; con varios distintos, «2 modelos»; sin dato, queda como hoy. El de la isla central dice herramienta y modelo. Check: `npm --prefix ui run test:world`. Pass: ok.
- AC36: la ficha de una isla lista sus agentes, del más nuevo al más viejo y hasta 8, con quién lo lanzó, herramienta, modelo usado y modelo pedido si lo hubo. Dice cuántos faltan. Con `parentKnown: false` dice «No sé quién lo lanzó». Check: `test:card`. Pass: ok.
- AC37: hay aviso solo si `modelDiffers`: «Pidió opus, usó sonnet-5-5» en la ficha y una marca en el cartel. Check: `test:card` y `test:world`, con alias resuelto, sin pedido, sin modelo usado y con diferencia real. Pass: aviso solo en el último.
- AC38: la ficha de un agente de otro plugin busca su definición con el nombre sin prefijo y su plugin. Si no está, lo dice sin llamarlo retirado. Check: `test:card`. Pass: ok.
- AC39: los carteles no tapan nada nuevo a 900×600, tampoco con nombre y modelo de 64 caracteres. Check: capturas del fixture `equipos` antes y después, y `scripts/compare-ref.mjs` sin carteles. Pass: sin solapes nuevos y 0 px.

**Tramo 5 · la tarea en el core**
- AC9: dos sesiones de herramientas distintas en un worktree enlazado dan una tarea, también si una arrancó en una subcarpeta. En un checkout principal, una carpeta sin git, un submódulo o una carpeta que no existe, cada sesión es su propia tarea. Check: `cargo test -p office-core --test place`, con carpetas temporales. Pass: ok.
- AC10: una ruta de red, de dispositivo o de una unidad que no es un disco local no se consulta. Check: el mismo test con un acceso a disco falso que cuenta llamadas. Pass: 0 llamadas.
- AC11: el recorrido respeta los seis casos de la [regla de tramos](#regla-de-tramos). Check: mismo test, una tabla. Pass: ok.
- AC12: quien tiene la tarea sale de la regla «[quién la tiene ahora](#regla-de-tramos)»: una sesión que arranca mientras otra trabaja no se la quita, salvo que la primera esté frenada por un límite o lleve 10 minutos sin señales. `/model` u otra línea sin respuesta del modelo no la cambia. Check: mismo test. Pass: ok.
- AC13: al cerrarse una sesión de una tarea con otra viva, su tramo y sus agentes quedan como cerrados, sin espera ni detalle de comando. Si vuelve, no hay agentes repetidos ni sobrantes. Check: mismo test. Pass: ok.
- AC14: «Dar por terminada» sobre una tarea oculta todas sus sesiones. Si una trabaja, pregunta o pide permiso, no oculta ninguna. Una sesión nueva en esa carpeta empieza un recorrido limpio, también después de reiniciar. `dismissed.json` sigue en `v: 1` y un archivo anterior se lee igual. Check: mismo test. Pass: ok.
- AC15: ninguna ruta aparece en el JSON, los logs ni el `Debug`, y la de Codex tampoco en `SessionView.cwd`. Check: centinela `PRIV-` en cada carpeta de prueba. Pass: solo aparece el nombre de la última carpeta y, para distinguir proyectos, el de la carpeta de arriba (AC48).
- AC16: con los datos reales de esta PC, `quota-relevo-prueba` es una tarea con dos tramos mientras sus sesiones estén en la ventana de lectura. Check: `office-dump` antes y después, con un relevo nuevo hecho por Alejo en Orca. Pass: una tarea, dos herramientas, en orden.
- AC46: el proyecto es el repositorio. Dos worktrees y el checkout principal del mismo clon dan el mismo `project.id`; dos clones con el mismo nombre, dos distintos. Un repositorio `bare` con worktrees es un proyecto. Un submódulo es su propio proyecto. Sin git, `project` es nulo. Check: `cargo test -p office-core --test place`, con repos temporales. Pass: ok.
- AC47: identificar el proyecto no lee nada más que el `.git` de la tarea. Con un `.git` que apunta a `\\servidor\x\.git\worktrees\y` no se consulta esa ruta. Check: el acceso a disco falso de AC10. Pass: 0 accesos fuera de la carpeta de la sesión y sus superiores.
- AC48: `project.hint` es el nombre de la carpeta de arriba, y es nulo si esa carpeta es la del usuario o la raíz del disco. Check: mismo test, con centinela en la carpeta del usuario. Pass: no aparece.
- AC49: si se borra el worktree con la app abierta, sus sesiones siguen en su tarea y su proyecto. Si se reinicia después, cada una queda suelta, salvo que una carpeta superior sea un repositorio. Check: mismo test. Pass: ok.
- AC50: `branch` es la última rama que informó la sesión que tiene la tarea, validada: hasta 100 caracteres, sin caracteres de control ni invisibles. `HEAD` o sin dato es nulo. Check: mismo test. Pass: ok.
- AC51: el aviso de Windows dice «proyecto · tarea» en un worktree enlazado y lo mismo que hoy en el resto. El clic lleva el id de la sesión que espera. Check: `cargo test -p office-core --lib notify`. Pass: ok.

**Tramo 6 · el lugar único**
- AC17: una tarea con dos sesiones es un mundo, una entrada en «Pausa» y una sola flecha. Check: `npm --prefix ui run test:place`, caso `place.one`. Pass: ok.
- AC18: cuando la tarea pasa de Codex a Claude no hay viaje y las islas que estaban no se mueven. Aparece la isla «Claude», marcada «ahora», y la esquina dice «Recorrido: Codex → Claude». Check: `place.handoff`. Pass: 0 viajes y mismas posiciones.
- AC19: la ficha de la isla central lista los tramos con herramienta, modelo y horas, y marca «ahora» o «a la vez». Un dato ausente dice «sin dato». Check: `place.trail`. Pass: ok.
- AC20: con dos sesiones vivas que piden permiso o preguntan se ve un diálogo por vez, con el nombre de su herramienta. Va primero lo que se puede contestar desde la app, lo más viejo antes; después lo de solo lectura, igual. El que está en pantalla se queda mientras se pueda contestar; si pasa a solo lectura y hay otro contestable, pasa a ese. Aprobar manda el id de esa sesión y no el de la otra. Check: `place.perms`, mirando el argumento del comando, y `place.answerable-first`. Pass: ok en los dos órdenes.
- AC21: los agentes de cada sesión cuelgan de la isla de su sesión: una isla por rol y por sesión. Un rol que trabajó en dos sesiones son dos islas, sin mezclar tiempos ni tokens. Check: `test:world`. Pass: ok.
- AC22: una sesión que no comparte tarea se ve igual que antes. Check: `test:edges`, `test:card` y `test:codex-view` sin editar sus casos. Pass: ok.
- AC23: 0 px de diferencia en el mundo y nada tapado a 900×600. Check: `scripts/compare-ref.mjs` contra la base de una sesión sola, y capturas de `place.*`. Pass: 0 px y sin solapes.
- AC24: repintar un delta no cuesta más que antes. Check: el caso de costo de `test:codex-view`, tres corridas alternadas por rama. Pass: mediana hasta 1 ms sobre la base.
- AC40: volver a una sesión anterior o cambiar de modelo no crea islas. Check: `test:place`, caso `place.stable`. Pass: mismas islas y posiciones.
- AC41: una sesión que corre a la vez y sin vínculo probado dice «a la vez». Ningún texto dice que otra la lanzó. Check: `place.parallel`. Pass: ok.
- AC42: con 2 sesiones de 8 agentes y con 3 de 5 no hay puentes que crucen islas, usando el layout real. Check: `place.layout`. Pass: 0 cruces.
- AC45: una sesión con `launchedBy` se dibuja como un agente que cuelga de su lanzador: sin flecha, entrada en «Pausa», «ahora» ni «a la vez». Si su herramienta informa esperas, el diálogo sale en la tarea que la lanzó y la respuesta va a su id real. Si el agente de `launchedBy.agentId` ya no está en pantalla, cuelga de `main`. Check: `test:place`, caso `place.launched`, con una fuente que las informa y con un `agentId` que no está. Pass: ok.

**Tramo 7 · el recorrido después de reiniciar**
- AC25: al abrir la app, una tarea con una sesión viva recupera los tramos de sus sesiones cerradas de los últimos 7 días, marcados como «parcial». Check: `cargo test -p office-core --test place_history`. Pass: ok.
- AC26: no revive lo que Alejo dio por terminado ni toma subagentes de Codex como tramos. Check: mismo test. Pass: ok.
- AC27: de un rollout de Codex de otra carpeta la búsqueda lee solo la primera línea; de uno de un worktree buscado, como mucho 256 KiB, y deja de avanzar en el primer mensaje, salvo el final. De una sesión de Claude, el principio hasta la primera línea completa con `cwd` (hasta 256 KiB) y los últimos 64 KiB. Hasta 1 MiB por ciclo del worker, y un ciclo no toma otro archivo pasados 30 ms ni 64 archivos, al listar y al leer. Check: contadores del test y un reloj inyectado. Pass: dentro del tope.

**Tramo 8 · agentes lanzados por Orca**
- AC43: antes de escribir código, P1 está hecha y el plan dice qué marca une a las dos sesiones. Check: `## Revisions`. Pass: **cumplido el 22/12**, con lanzamiento en el mismo worktree y en uno hijo.
- AC44: con la marca, la sesión lanzada es un agente de la tarea que la lanzó, también desde un worktree hijo: sin tarea propia, sin tramo y sin quedarse con la tarea. Un solo resultado con dos lanzamientos une a los dos. Check: `cargo test -p office-core --test launched`, con datos inventados que copian la forma de P1. Pass: ok.
- AC52: no se une en ninguno de estos casos: la llamada no es un lanzamiento; el valor aparece en un texto o en otra llamada; la hora del id cae fuera de la llamada; el resultado está cortado, dio error o no es JSON; el `client_id` es del segundo mensaje; dos sesiones traen el mismo id; dos llamadas reclaman el mismo id, aunque después quede una sola; la sesión que reclama es una copia de la que lanzó, esté o no la original, también después de reiniciar; una sesión se nombra a sí misma o se arma un círculo. Check: mismo test, una tabla. Pass: 0 uniones.
- AC53: funciona con un lanzamiento real. Check: durante la segunda revisión visual, uno en el mismo worktree y otro en uno hijo; `office-dump`. Pass: una tarea, dos agentes, ninguna fila ni flecha de más.

**Tramo 9 · el proyecto en la interfaz**
- AC54: un proyecto con varias tareas es una flecha, con el estado más urgente de todas y «3 tareas» donde va la herramienta. Con una sola tarea dice la herramienta, como hoy. Una sesión sin git conserva su flecha. Check: `npm --prefix ui run test:project`, caso `project.arrow`. Pass: ok.
- AC55: las flechas no cambian de orden mientras la app está abierta, aunque se vaya la sesión más vieja del proyecto. Check: `project.order`. Pass: mismo orden.
- AC56: al entrar a un proyecto se abre la tarea que indica [la regla](#proyecto-en-pantalla). Check: `project.enter`, una tabla. Pass: ok.
- AC57: mientras mirás una tarea y otra pide permiso, no hay viaje ni diálogo. Parpadean su fila y el botón «Tareas» (con la lista abierta o cerrada, y su etiqueta accesible lo dice), o la flecha si es de otro proyecto. Al entrar aparece su diálogo. Check: `project.perms`. Pass: 0 viajes y el id correcto.
- AC58: con dos o más tareas hay una lista en la barra: rama, recorrido, modelo y estado, hasta 4 filas y «+N». Se usa con teclado, y cambiar de tarea es el viaje que ya existe. Con una sola tarea no aparece. Check: `project.list`. Pass: ok.
- AC59: «Pausa» y «Dar por terminada» son por tarea. Terminar una no toca a las demás, y si era la que mirabas se abre otra del mismo proyecto. Check: `project.dismiss`. Pass: ok.
- AC60: dos proyectos con el mismo nombre se distinguen por la carpeta de arriba; si también se repite, por «· 2». Sin repetidos no se muestra. Dos sesiones del checkout principal son dos filas y ningún texto dice que sean la misma tarea. Check: `project.names`. Pass: ok.
- AC61: nada tapado a 900×600, 1280×800 y 1670×940 con la lista llena, con «Pausa» llena, tres flechas por lado y el diálogo de permiso abierto. Check: capturas de `project.full`. Pass: sin solapes.

**Todos los tramos**
- AC28: nada más se rompe. Check: `cargo test --workspace --locked`; en `ui/`: `typecheck`, `build`, las suites que corre CI, y además `test:edges`, `test:card` y `test:codex-view`, que CI no corre. Pass: 0 fallos.
- AC62: la estética no cambia. Check: `git diff --stat <base> -- ui/src/scene ui/src/theme.ts`, y buscar en las líneas nuevas de CSS colores fijos, `font-family`, `@font-face` y `@keyframes`. Pass: diff vacío y 0 coincidencias.

## El diseño

```mermaid
flowchart LR
  C[Office: Claude] --> W
  X[Lector de Codex] --> W
  N[Lector futuro] -.-> W
  W[worker: deltas de sesiones] --> P[libro de tareas: place.rs]
  P -->|sesiones + tareas + proyecto| S[Store]
  S --> F[Flechas: una por proyecto]
  S --> T[Cartel de tareas y Pausa]
  S --> V[Vista unida de la tarea]
  V --> M[Mundo, esquina, ficha]
  S -->|sesión real| D[Permisos y preguntas]
```

Las sesiones siguen siendo la verdad y conservan su id. La tarea es una capa encima que calcula el core. La UI arma una «vista unida» solo para dibujar. Permisos, preguntas e «Ir a Claude» usan la sesión real.

### Qué es un proyecto
Es la **carpeta común de git**: la de `.git` en un checkout principal, o la que está arriba de `worktrees/` en el texto del archivo `.git` de un worktree. Se calcula con lo mismo que ya se lee para saber la tarea. Esa ruta se compara como texto y no se abre.

| Caso | Proyecto |
| --- | --- |
| Dos ramas en dos worktrees del mismo repo | El mismo |
| Checkout principal y un worktree suyo | El mismo. Cada sesión del checkout principal es una fila aparte: comparten proyecto, no se afirma que sean la misma tarea |
| Dos copias de `agent-office` en carpetas distintas | Dos. En pantalla, «agent-office · dev» y «agent-office · orca-prueba» |
| Home u otra carpeta sin git | Ninguno: cada sesión, su flecha, como hoy |
| Worktree borrado con la app abierta | Sigue igual: la app recuerda lo que ya clasificó |
| Worktree borrado y app reiniciada | La sesión queda suelta, con el nombre de su carpeta, hasta que sale de la app (como mucho 4 h). Si la carpeta estaba dentro del repo, conserva el proyecto |

No guardo en disco qué carpeta era de qué proyecto. Serviría solo para ese último caso, dura horas y sería otro archivo con rutas que cuidar.

La rama sale de lo que informan los transcripts (`gitBranch` en Claude, `git.branch` en Codex), sin leer nada de más. Codex la anota al empezar, así que puede quedar vieja si cambiás de rama a mitad de la sesión.

### Proyecto en pantalla

| Tema | Decisión |
| --- | --- |
| Flecha | Una por proyecto. Nombre, estado más urgente y «N tareas» |
| Orden de flechas | Por el primer inicio que la app vio de ese proyecto (de cada tarea, en la lista). Queda fijo mientras la app está abierta: no cambia cuando una sesión se va ni cuando el core encuentra después una más vieja, así no saltan |
| Qué se abre al entrar | 1) La tarea que espera hace más tiempo un permiso o una respuesta. 2) La última que miraste, si trabaja. 3) La que trabaja con actividad más reciente. 4) La de actividad más reciente. Vale también al abrir la app |
| Viaje | El de hoy, entre dos mundos cualesquiera. Entre proyectos va hacia el lado de la flecha; entre tareas, según el orden de la lista |
| Ctrl+izquierda y Ctrl+derecha | Cambian de proyecto |
| Otra tarea pide permiso | No te mueve y no abre su diálogo. Parpadean su fila y el botón «Tareas», con la lista abierta o cerrada: la fila puede quedar fuera de la vista. Si es de otro proyecto, su flecha, como hoy |
| Aparece una tarea nueva | Se suma una fila. No te mueve |
| Se va la tarea que mirás | Se abre otra del mismo proyecto. Si no queda ninguna, la regla de «qué se abre» sobre todos |
| Avisos de Windows | Uno por espera, agrupados como hoy: «agent-office · Test-Orca». El clic abre esa tarea con su diálogo |
| «Pausa» | Una entrada por tarea, de todos los proyectos. La flecha dice «en pausa» solo si todas las tareas lo están |
| «Dar por terminada» | Por tarea. No hay botón para el proyecto: ocultaría de una vez trabajo que no estás mirando. El proyecto se va con su última tarea |

**El cartel de tareas** usa la barra que ya está abajo a la derecha. Hoy, cuando hay flechas, esa barra queda solo con «Pausa». Se suma un botón «Tareas 3» con una lista igual a la de «Pausa»: mismas clases, tipografía y colores. Cada fila dice:

```text
● Test-Orca
  Codex → Claude · opus-5-5 · 4 agentes
```

La marca va primero para que el estado se lea aunque el texto se corte: `●` trabaja, `!` pide permiso, `?` pregunta, `○` en pausa. La lista arranca abierta y se puede cerrar; en ventanas bajas arranca cerrada. Tareas y «Pausa» no se abren a la vez. Es también el flujo del proyecto en su primera versión.

### Qué es una tarea
La identidad es la **raíz del worktree enlazado** donde arrancó la sesión. En un worktree enlazado `.git` es un archivo que apunta a `.git/worktrees/…`; en un checkout principal es una carpeta. Orca, Claude Desktop y `git worktree add` lo dejan igual.

| Caso | Qué pasa |
| --- | --- |
| Codex y después Claude en un worktree | Una tarea, dos tramos, dos islas de sesión |
| Dos sesiones a la vez en un worktree | Una tarea. La tiene la que ya trabajaba; la otra figura «a la vez» |
| Vuelve a la primera herramienta | Tramo nuevo: «Codex → Claude → Codex» |
| Cambia el modelo en la misma sesión | Tramo nuevo con la misma herramienta |
| Home, otra carpeta sin git, checkout principal | Cada sesión es su propia tarea. Las del checkout principal comparten proyecto |
| Fuera de Orca, en un worktree | Se juntan igual |
| Fuera de Orca, en un repo normal | Una tarea por sesión, juntas en la flecha del proyecto |
| Worktree reutilizado | Sigue siendo el mismo lugar hasta «Dar por terminada». Lo que arranque después empieza limpio |
| Sesión vieja en la misma carpeta | Figura en el recorrido si es de los últimos 7 días y no se dio por terminada |
| Worktree borrado con la app abierta | Sigue junto: la clave no se recalcula |
| Worktree borrado y app reiniciada | Las sesiones que queden se ven sueltas: ya no hay carpeta que mirar |
| Agente lanzado por Orca | Ver [Agentes lanzados por Orca](#agentes-lanzados-por-orca) |

No uso las marcas `entrypoint: orca` y `orca_desktop`: dicen quién abrió la sesión, no a qué tarea pertenece. Con ellas, Home quedaría mal junto y lo de afuera de Orca, mal separado.

### Regla de tramos
Un turno es un pedido con respuesta de un modelo: guarda inicio, última actividad y modelo. Los turnos de todas las sesiones de la tarea se ordenan por inicio. Uno nuevo **extiende** el último tramo de su sesión, salvo que cambie el modelo, o que otra sesión haya empezado un turno mientras esta estaba quieta. Probada en un script con estos casos:

| Caso | Recorrido |
| --- | --- |
| Relevo | Codex → Claude |
| Vuelve a la primera | Codex → Claude → Codex |
| En paralelo | Codex, con Claude a la vez (dos tramos, sin zigzag) |
| Cambia de modelo | Claude opus → Claude sonnet |
| Varios turnos seguidos | un solo tramo |
| Dos sesiones de Claude seguidas | Claude → Claude |

La tabla describe los tramos que arma el core. **En pantalla** (2026-12-23) el recorrido aparece solo si cambió la IA, con los pasos seguidos de la misma IA en uno: «Claude opus → Claude sonnet» y «Claude → Claude» no se muestran. Límite: el core manda los últimos 12 tramos; un cambio de IA anterior a esos no se ve.

**Quién la tiene ahora**: de las sesiones que trabajan o esperan, la que empezó antes su turno. Si ninguna trabaja, la del turno más reciente, aunque se haya cerrado. Así, un agente que arranca en el mismo worktree no le quita la tarea a quien lo lanzó. Una sesión frenada por un límite, o sin señales por 10 minutos, no cuenta si otra trabaja: si no, un relevo por falta de cuota seguiría a nombre de la anterior.

### Cómo se dibuja
```mermaid
flowchart LR
  M["Centro: primera sesión<br/>Codex · gpt-6.2-sol"] --- S((nudo software))
  S --- A1[Architect · gpt-6.2-sol]
  M --- R((nudo relevo))
  R --- C["Claude · opus-5-5 · ahora"]
  C --- E["Engineer x2 · 2 modelos"]
  C --- X["Revisor de otro plugin · sonnet-5-5"]
```

- **El centro es la primera sesión de la tarea** y no cambia mientras el mundo está abierto. Cada sesión posterior es una isla con el nombre de su herramienta, y todas cuelgan de un nudo `relevo`. Sus agentes van junto a ella.
- **Un puente al nudo `relevo` significa «la tarea siguió acá»**, no «la lanzó». El cartel dice «ahora», «a la vez» o la hora del relevo.
- Sale solo de `WorldModel`: la isla de sesión lleva `team: "relevo"` y `parentId: "main"`. El layout ya le da un nudo propio a un equipo que no conoce.
- Después de reiniciar, el centro es la sesión más vieja que siga en la app. Las anteriores quedan en el texto del recorrido.

**No agrega nada a la escena.** La isla de una sesión posterior usa la receta `refugio` y la figura genérica, el nudo `relevo` usa la `plaza` de siempre, y los puentes y despliegues son los mismos que corren cuando aparece un agente. Lo comprobé leyendo cómo la escena elige receta, nudo y figura: decide por textos de `WorldModel`, y uno desconocido ya tiene su caso.

Lo probé con el código real del layout, fuera del repo:

| Prueba | Cruces de puentes | Qué más pasa |
| --- | --- | --- |
| Centro fijo, 2 sesiones de 3, 5 y 8 agentes | 0, 0, 0 | Nada se mueve |
| Centro fijo, 3 sesiones de 3, 5 y 8 agentes | 0, 0, 3 | Con 24 agentes ya se amontona |
| El centro pasa a quien la tiene, 3, 5 y 8 agentes | 1, 1, 4 | Todos los puentes cambian de dueño en cada relevo |

El costo: el mundo es más grande. Con dos sesiones de 3 agentes, la isla central pasa de 484 a 332 px de alto en 1280×800, comparado con juntar a todos los agentes en los mismos nudos.

### Agentes de cualquier origen
- **Nombre propio.** Un agente de otro plugin usa `<plugin>:<nombre>` como clave, así no se confunde con uno tuyo. Los integrados (`Explore`, `general-purpose`, `web-fetch`) y los tuyos sin plugin siguen con su nombre. En Codex se conserva el rol que informa.
- **Equipo.** Van al nudo general, que no tiene cartel, así que no se los llama «General». Un nudo por plugin llenaría el mundo de nudos con un solo agente.
- **Quién lo lanzó.** El puente sale de quien lanzó al agente que representa a la isla. Si a los agentes de una isla los lanzaron distintos, la ficha lo dice uno por uno. Sin dato, la isla cuelga de su sesión, porque la escena no admite islas sueltas, y la ficha dice «No sé quién lo lanzó».
- **Límite conocido.** Un agente tuyo sin plugin que se llame `tester` se sigue viendo como el Tester de gaisser-agents. Las sesiones viejas y Codex usan esos nombres sin prefijo.

### Modelo pedido y usado
Son dos datos. El usado es el último que respondió. El pedido existe solo si la llamada lo nombró. Se comparan así:

| Pedido | Usado | Resultado |
| --- | --- | --- |
| `sonnet` | `claude-sonnet-5-5` | Igual: el alias es de esa familia |
| `opus` | `claude-sonnet-5-5` | **Difiere** |
| `claude-opus-5-5` | `claude-opus-5-5-20261201` | Igual: solo cambia la fecha |
| `gpt-6.1-sol` | `gpt-6.2-sol` | **Difiere** |
| nada, `inherit` u otra palabra que no sea una familia conocida | cualquiera | No se compara |
| `haiku` | sin dato | No se compara |

Las familias conocidas (`opus`, `sonnet`, `haiku`, `fable`) son una lista corta en `tool.rs`. Ante la duda no hay aviso.

### Agentes lanzados por Orca
Cuando Main, en Claude, lanza un agente de Codex por Orca, ese agente es **otra sesión**, no un subagente. Pertenece a la tarea que lo lanzó, pero la app lo dice solo con pruebas.

| Situación | Qué se ve |
| --- | --- |
| Con prueba, en el mismo worktree o en uno hijo | Un agente más, que cuelga de quien lo lanzó: «Codex · gpt-6.2-sol». Sin flecha, fila ni entrada en «Pausa» |
| Sin prueba, mismo worktree | Ya está en la tarea: isla «Codex · gpt-6.2-sol · a la vez». No le quita la tarea a Claude. No dice quién lo lanzó |
| Sin prueba, worktree hijo | Otra tarea del mismo proyecto: una fila, no una flecha |

Un worktree hijo que solo tiene agentes enlazados no es una tarea del proyecto. Si después abrís ahí una sesión tuya, esa sí lo es.

**La marca.** P1 mostró que el `messageId` que Orca devuelve al lanzar es igual al `client_id` del primer mensaje del rollout de Codex. Se unen solo si se cumple todo:
1. La llamada es de `Bash` o `PowerShell` y su comando contiene `agent launch` o `worktree create`. No alcanza con buscar `orca`: en P1 el programa se llamó por una variable.
2. El resultado, sin error, trae un objeto JSON con `ok: true` y el id en `result.prompt.messageId` o en `result.launch.prompt.messageId`. Puede haber varios objetos.
3. El id tiene la forma `<13 dígitos>-<32 hexadecimales>` y su hora cae entre la llamada y su resultado, con 2 s de margen.
4. Es el `client_id` del **primer** mensaje de una sola sesión, que no es subagente, y una sola llamada lo reclama. Si alguna vez tuvo dos sesiones o dos llamadas, no une más hasta reiniciar.
5. La llamada no es anterior a la creación del transcript que la contiene. Una sesión copiada trae las líneas de la original con sus horas, y su archivo es posterior: esas llamadas no son suyas. Si no se sabe la creación, no se une.

La tercera condición es la que descarta a quien mira el id después. Del resultado se guarda solo el id. El prompt, la ruta y los demás ids se descartan ahí mismo.

**Lo que no cubre.** Está probado con Claude → Codex en modo chat, con `--prompt` y `--json`, en Orca 1.4.319. Sin comprobar: Codex → Claude, modo terminal, salida sin `--json`, `orchestration`, y `codex exec` o `claude -p` desde una terminal. Todos caen en las filas «sin prueba». Tampoco se informa el modelo pedido.
- El agente puede verse como otra tarea unos segundos, hasta que Orca devuelve el resultado (3,8 s en P1).
- Después de reiniciar, el vínculo se pierde si la sesión que lo lanzó ya no está o si el lanzamiento quedó lejos del final de su transcript.
- Si el perfil se restauró de una copia que no conserva la hora de creación, todo parece copiado y los lanzamientos de antes quedan sin vínculo.
- Si el mismo comando imprime antes del JSON de Orca una línea que termina en `{`, `[` o `,`, el resultado no se lee y el agente queda sin vínculo.

### Qué significa cada cosa con varias sesiones

| Pieza | Con varias sesiones |
| --- | --- |
| Flecha | Una por proyecto; ver [Proyecto en pantalla](#proyecto-en-pantalla). Entre tareas y sesiones manda el estado más urgente: permiso, pregunta, trabajando, pausa |
| Isla central | La primera sesión de la tarea. Apagada si ya se cerró |
| Islas de sesión | Las demás sesiones, con su herramienta y modelo. «Ahora» marca a quien la tiene |
| Demás islas | Los agentes, una por rol y por sesión. Los de sesiones cerradas quedan apagados: «Terminó» si la fuente lo dijo; si no, «Sesión cerrada» |
| Nudos por equipo | Igual que hoy (ADR 0033) para la sesión central, más el nudo `relevo` |
| Viaje | Al cambiar de tarea o de proyecto. Un relevo no viaja: suma una isla y el encuadre se abre. El chat dice «Ahora sigue Claude.» |
| Esquina | Tiempo, tokens, contexto y etapas de la sesión actual, más «Recorrido: …». No suma tokens de herramientas distintas |
| Permisos y preguntas | Los de cualquier sesión de la tarea que mirás, uno por vez |
| «Pausa» | La sesión actual terminó y ninguna otra trabaja ni espera |
| «Dar por terminada» | Oculta la tarea entera, con los agentes que lanzó por Orca, o nada. Si una de sus sesiones vuelve a trabajar, reaparece con lo nuevo |
| Historial | Junta en orden el de sus sesiones y dice qué tramo no lo informa |
| Ficha | La central suma el recorrido entero. La de una sesión, sus tramos. La de un rol, sus agentes uno por uno |
| Consumo | Sin cambios: sigue por sesión |

### Alternativas descartadas

| Opción | Por qué no |
| --- | --- |
| Leer la base de Orca (`agent-session-domain.db`) | No está documentada, guarda charlas y tokens, y solo cubre lo abierto desde Orca |
| Orca como fuente principal (`agent list` o su sistema de plugins) | No da el id de Claude o Codex, y su JSON trae el último mensaje de la charla. Sirve como respaldo: ver opción O |
| Juntar por carpeta y cercanía en el tiempo | Mezcla temas en Home y en los checkouts principales, y se equivoca en silencio |
| Calcular la tarea en la UI | No sabe qué carpeta es un worktree ni recuerda las sesiones que ya salieron. Además va contra la ADR 0003 |
| Guardar el recorrido en un archivo propio | Otro dato que cuidar, y no vería lo que pasó con la app cerrada. Los transcripts ya lo tienen |
| Mantener vivas más tiempo todas las sesiones | Toca el ciclo de vida de `Office`, la parte más delicada, y llena la app de sesiones viejas |
| Sistema de plugins para fuentes | Un solo usuario y lectores en el mismo repo. Alcanza una interfaz interna de Rust |
| Solo mostrar «viene de Codex» en la flecha | Lo más barato, pero siguen siendo dos lugares |
| Recorrido solo en texto (primera versión de este plan) | No deja ver el flujo. Mezclaba en una isla agentes de dos herramientas |
| Poner en el centro a quien la tiene ahora | Cambia todos los puentes en cada relevo, y con dos sesiones a la vez iría y vendría |
| Unir por cercanía en el tiempo un agente lanzado por Orca | Afirma algo que no se sabe. Dos tareas lanzadas juntas quedarían mezcladas |
| Una flecha por tarea (versión anterior de este plan) | Tres ramas de un proyecto ocupan tres flechas: la app se sigue llenando |
| Un mundo por proyecto, con todas las tareas dibujadas | Con 24 agentes el mundo ya se amontona. Alejo lo dejó para más adelante |
| Identificar el proyecto por el remoto de git | Une clones distintos, falta en repos sin remoto y puede traer credenciales en la URL |
| Distinguir proyectos iguales con un número o con la ruta | El número no dice cuál es cuál, y la ruta no se muestra |

## Contrato

### Herramienta y modelo
- **Herramienta**: quién ejecuta y guarda la sesión (Claude Code, Codex, OpenCode, OpenClaw, Qwen Code). Define el lector y qué se puede informar.
- **Modelo**: qué LLM respondió (`claude-opus-5-5`, `deepseek-chat`, `qwen3:8b`). Es un texto validado, por agente y por tramo.
- **Servidor del modelo** (`modelVia`, opcional): quién lo sirve, si la fuente lo dice (`openai`, `ollama`). Así se reconoce una IA local.

```jsonc
// SessionView, campos nuevos. `provider` queda hasta el tramo 5, que lo borra.
"tool": { "id": "codex", "label": "Codex", "informs": ["status", "subagents", "tokens", "model"] },
"placeId": "task:1f0c9a5be2d47733",  // o el id de la sesión si no comparte tarea
"launchedBy": { "sessionId": "207bc342-…", "agentId": "main" },   // solo con prueba; `placeId` es el de quien la lanzó

// AgentView, campos nuevos opcionales. `model` sigue siendo el usado.
"modelVia": "openai",
"askedModel": "opus",      // solo si la llamada lo nombró, validado igual que `model`
"modelDiffers": true,      // solo si difieren de verdad
"parentKnown": false       // solo si no se sabe quién lo lanzó; `parentId` sigue siendo "main"

// RoleRef.key de un agente de otro plugin: "<plugin>:<nombre>". `plugin` no cambia.

// Snapshot.places, Delta.placesUpserted (la tarea completa), Delta.placesRemoved (ids)
{
  "id": "task:1f0c9a5be2d47733",
  "name": "quota-relevo-prueba",     // null: la UI usa sessionName()
  "branch": "alejo/quota",           // null si no se sabe
  "project": { "id": "proj:8a1e…", "name": "agent-office", "hint": "orca-prueba" },   // null sin git; `hint` puede ser null
  "startedAt": 1797978753000,
  "holderId": "207bc342-…",
  "sessionIds": ["codex:01a29fe2-…", "207bc342-…"],   // las que están en el snapshot
  "legs": [
    { "sessionId": "codex:01a29fe2-…", "tool": { "id": "codex", "label": "Codex" },
      "model": "gpt-6.2-sol", "startedAt": 1797978753000, "endedAt": 1797978769000, "partial": false },
    { "sessionId": "207bc342-…", "tool": { "id": "claude", "label": "Claude" },
      "model": "claude-opus-5-5", "startedAt": 1797978776000, "endedAt": null, "partial": false }
  ],
  "moreLegs": 0                      // como mucho 12 en `legs`, los más nuevos
}
```

Reglas:
- `endedAt: null` solo si la sesión trabaja o espera. Así un tramo vivo no genera un delta por línea.
- Toda sesión pertenece a una tarea, y las dos llegan en el mismo delta. Si falta la tarea, la UI trata a la sesión como tarea propia.
- `task:` + FNV-1a de 64 bits, en 16 hexadecimales, de la raíz en minúsculas, con `\` y sin barra final. La forma queda fija porque se guarda en `dismissed.json`.
- `proj:` se arma igual, con la carpeta común de git. `name` es el nombre de la carpeta que contiene a `.git`, o el del repositorio `bare` sin `.git`. No se guarda en disco.
- El core dice a qué proyecto pertenece cada tarea. Agrupar, ordenar y elegir qué se abre es de la UI.
- Una sesión con `launchedBy` está en `sessionIds` de quien la lanzó, pero no tiene tramos ni puede ser `holderId`.
- `dismiss_task(placeId)` devuelve `true` solo si ocultó todo. Guarda cada sesión como hoy y además `"<placeId>": { at, mark }`; los turnos anteriores a `at` no cuentan.
- Id de sesión: Claude va sin prefijo; el resto es `<tool>:<id nativo>`, con `tool` = `[a-z0-9-]{1,32}` e id nativo = `[A-Za-z0-9_-]{1,96}`. `safe_id` no se afloja.
- Modelo válido: hasta 64 caracteres `[A-Za-z0-9._:@+-]`, con una sola `/` permitida en el medio. Fuera de eso es nulo.

### Qué pide una fuente nueva

| | Dato | Si falta |
| --- | --- | --- |
| Obligatorio | id, herramienta, inicio, última actividad | La sesión no se muestra |
| Muy recomendado | Carpeta de trabajo | Es su propia tarea y se llama como la herramienta |
| Opcional | `status` | «sin dato de estado» |
| Opcional | `model` y turnos con hora | Un solo tramo, modelo «sin dato» |
| Opcional | `subagents` | Solo la isla de su sesión |
| Opcional | Quién lanzó a cada agente y modelo pedido | «No sé quién lo lanzó», sin comparación |
| Opcional | `tokens`, `contextLimit` | Se omite la línea o el porcentaje |
| Opcional | `steps`, `waits`, `story`, `skills`, `agentDefs` | Se omite, o «X no informa …» donde hay un botón o una sección |
| Opcional | `answers` (contestar desde la app) | No se ofrecen botones. Hoy solo Claude, con el control activado |

Claude informa todo. Codex: `status`, `subagents`, `tokens` y `model`.

En código: el worker recorre una lista de fuentes con una interfaz chica: avanzar y devolver el delta, dar el snapshot, decir cuándo quiere volver a correr, ocultar una sesión, y dar carpeta y turnos de una sesión. No supone JSONL ni archivos. Codex es el primero que la usa. `Office` conserva su camino: solo da carpeta y turnos. Pasarlo entero sería mucho riesgo sin mejora visible. Las sesiones viejas se buscan con otra interfaz, aparte (`Shelf`: listar archivos, leer el principio y leer el final), que cada herramienta registra en el worker.

### Prueba en papel con datos de esta PC

Se miraron tablas, columnas y campos, sin contenido.

| Dato | OpenCode (`opencode.db`, SQLite: 1 sesión, 7 mensajes, 15 partes) | Copilot (`session-state/<id>/workspace.yaml`: 6 sesiones) |
| --- | --- | --- |
| Id, fechas | `session.id`, `time_created`, `time_updated` | `id`, `created_at`, `updated_at` |
| Carpeta | `session.directory` | `cwd` |
| Modelo y servidor | `modelID` y `providerID` en cada mensaje: justo la separación del contrato | Sin dato en estos archivos |
| Turnos | `time.created` y `time.completed` por mensaje | Sin dato |
| Estado | Mensaje sin `time.completed` o herramienta con `state.status` abierto | Sin dato: «sin dato de estado» |
| Subagentes | `session.parent_id` y `agent` | Sin dato |
| Tokens | `tokens.*` por mensaje | Sin dato |
| Etapas | Tabla `todo` | Sin dato |
| Permisos | La tabla `permission` guarda reglas, no pedidos: no lo informa | Sin dato |
| **Entra** | Sí, casi completo | Sí, con el mínimo: carpeta y horas |

**Antigravity, de Google** (`~/.gemini/antigravity`, 5 conversaciones) también entra. `conversation_summaries.db` tiene id, carpeta, estado, última actividad, nombre del agente, conversación padre y profundidad, o sea, el flujo. Falta el modelo: está en un campo binario, así que diría «sin dato». La hora de inicio no la encontré en esa tabla y habría que sacarla de otro lado. De Gemini CLI no hay sesiones en esta PC.

- OpenCode pedirá una dependencia de SQLite y leer solo columnas elegidas: la misma base tiene tablas de cuentas y credenciales.
- Copilot tiene además `data.db`, con columnas de modelo, tokens y `is_running`, pero acá esas tablas están vacías. No pude comprobar que se llenen.
- **DeepSeek, Qwen o un modelo local** dentro de Claude Code, Codex u OpenCode son modelos, no fuentes. **OpenClaw y Qwen Code** son herramientas: cada una necesita su lector. No hay datos suyos en esta PC para probar.

## Slices

| Tramo | Carril | Depende de | Dificultad | Coder | Security reviewer |
| --- | --- | --- | --- | --- | --- |
| 1 · Herramienta y modelo en el core | Rust | — | difícil: fija la interfaz de todas las fuentes | opus-5.6 | **Sí**: valida ids y textos externos |
| 2 · Interfaz sin herramientas fijas | UI | contrato (se mergea después del 1) | clara | sonnet-5.6 | No |
| 3 · Los agentes en el core | Rust | 1 | clara | sonnet-5.6 | **Sí**: acepta nombres externos que hoy se descartan |
| 4 · Los agentes en la interfaz | UI | 2 (se mergea después del 3) | clara | sonnet-5.6 | No |
| 5 · La tarea y el proyecto en el core | Rust | 2 y 3 | **difícil** | opus-5.6 | **Sí**: usa rutas de transcripts para mirar el disco y cambia qué se guarda al ocultar |
| 6 · El lugar único, dibujado | UI | 4 (se mergea después del 5) | **difícil** | opus-5.6 | **Sí**: decide a qué sesión va un permiso |
| 8 · Agentes lanzados por Orca | Rust | 5 | **difícil** | opus-5.6 | **Sí**: une sesiones con datos externos |
| 9 · El proyecto en la interfaz | UI | 6 | clara | sonnet-5.6 | **Sí**, corto: qué permiso se muestra al cambiar de tarea |
| 7 · Recorrido después de reiniciar | Rust | 6 y 8 | clara | sonnet-5.6 | **Sí**: abre más archivos |

**Carriles.** Rust: 1 → 3 → 5 → 8 → 7. Interfaz: 2 → 4 → 6 → 9. Van a la par, con un coder por carril en su worktree, y no comparten archivos. El 7 va último en Rust porque es el que menos cambia lo que ves. La UI se desarrolla contra el fixture con el JSON de arriba. Ningún tramo agrega hilos.

**Integración (decisión de Alejo, 22/12): dos PR.** Los tramos se juntan con commits locales en `alejogaisser/Conexión-con-Orca`. El primer PR lleva 1 a 4, después de la primera revisión visual; el segundo, 5 a 9, después de la segunda. Donde este plan dice «se mergea», es a esa rama. Push, PR y merge a `main` se le preguntan siempre.

**El proyecto no suma un tramo en Rust**: sale de la misma lectura de `.git` que la tarea, en el 5. En la interfaz sí, porque el 6 ya es el más grande. Tampoco el agente lanzado por Orca suma uno en la UI: el contrato ya se conoce, así que el 6 lo dibuja.

**Pruebas por tramo**: el coder corre las suites del tramo; el tester busca cómo romperlo sin repetirlas. Rust y las suites de la UI corren a la vez; dos compilaciones de Rust, no. GPU, consumo y rendimiento van una sola vez, antes de la segunda revisión visual.

**Segunda opinión de Codex: solo el diff del tramo 5**, después de los arreglos del tester y del reviewer y antes de mergear. Junta lo más difícil de deshacer: rutas externas, qué se guarda al ocultar y la copia de una sesión cerrada. Una sola pasada. Si no queda cuota, se sigue sin ella y se dice en el PR.

**Cuándo mira Alejo la app: dos veces.**
1. **Después del 4**, unos minutos: carteles con el modelo y ficha con quién lanzó a cada agente. Antes de mergear el 4.
2. **Al final**, con 6, 7, 8 y 9 juntos: un relevo real de Codex a Claude (AC16), un lanzamiento por Orca (AC53), dos ramas de un proyecto, cambiar de tarea, y reiniciar. El 6 y el 9 esperan ese OK en su rama; el 7 se prueba junto con ellos y se mergea último.

Los tramos 3 y 4 van antes que la tarea única porque sirven solos: con una sesión de hoy ya se ve quién lanzó a cada agente y con qué modelo.

**Tramo 1**: `crates/office-core/src/{tool.rs (nuevo), model.rs, lib.rs, office.rs, reducer.rs, codex.rs, codex/line.rs}`, `crates/office-core/tests/{tool.rs (nuevo), codex.rs}`, `src-tauri/src/{worker.rs, worker/codex.rs, worker/host.rs (nuevo), commands.rs}`.
- `host.rs` saca de `CodexHost` lo que no es de Codex: comparar, emitir y ocultar. La UI sigue andando porque `provider` se conserva.

**Tramo 2**: `ui/src/{session-presentation, types, store, session-edges, edge-arrows, view-models, island-card, main}.ts`, `ui/src/dev/fixture.ts`, `scripts/{test-codex-presentation, test-codex-view, test-edges, test-world}.mjs`.
- `test-codex-presentation.mjs` se reescribe: hoy exige que lo desconocido sea Claude.

**Tramo 3**: `crates/office-core/src/{roles.rs, line.rs, office.rs, reducer.rs, model.rs, tool.rs, codex.rs, codex/line.rs}`, `crates/office-core/tests/{agents.rs (nuevo), codex.rs}`.
- Codex: unir al hijo con su `spawn_agent` por el final de `agent_path` y `task_name`, en memoria. `task_name` lo escribe el modelo: no se muestra ni se registra.
- Cambia el AC4 de `roles-5-0.md`, que pedía «Subagent» para un nombre inventado. Se actualiza ese test y se dice en el PR.

**Tramo 4**: `ui/src/{types, view-models, island-card, main}.ts`, `ui/src/styles.css`, `ui/src/dev/fixture.ts`, `scripts/{test-world, test-card, test-codex-view}.mjs`.
- El modelo entra al cartel por los textos que `IslandModel` ya tiene.

**Tramo 5**: `crates/office-core/src/{place.rs (nuevo), model.rs, lib.rs, notify.rs, office.rs, codex.rs, codex/line.rs, codex/incremental.rs, bin/office-dump.rs}`, `crates/office-core/tests/place.rs` (nuevo), `src-tauri/src/{worker.rs, worker/codex.rs, worker/host.rs, commands.rs, lib.rs}`.
- Carpeta de arranque: la del registro de Claude; si no está, el primer `cwd` del archivo; en Codex, `session_meta.cwd`. No alcanza con el primer `cwd` leído: de un archivo grande solo se lee el final.
- La ruta queda en un tipo propio sin `Debug` ni `Serialize`, dentro del core.
- Buscar `.git` hacia arriba, hasta 32 niveles, una vez por sesión, y leer como mucho 1 KiB. **Antes de tocar el disco** se descartan rutas de red, de dispositivo y unidades que no sean fijas: consultar `\\servidor\…` haría que Windows se conecte y mande credenciales. No se abre la ruta que `.git` menciona.
- Sesión que sale con otra viva en su tarea: el libro cambia la baja por una copia cerrada, sin espera ni detalle. Hasta 6 copias por tarea, y la primera sesión no se descarta; de las demás queda solo el tramo. La tarea se va cuando no queda ninguna sesión viva.
- El proyecto se guarda junto a la tarea, en la misma lectura: la carpeta común se saca del texto de `.git`, resolviendo `..` sin tocar el disco.
- `provider` se borra recién cuando el 2 ya está mergeado. `dismiss_session` convive con `dismiss_task` hasta el 7.

**Tramo 6**: `ui/src/{task-place.ts (nuevo), store, types, session-edges, edge-arrows, session-name, view-models, island-card, story-feed, hud, panel, main, ipc}.ts`, `ui/src/styles.css`, `ui/src/dev/fixture.ts`, `ui/package.json`, `scripts/{test-place.mjs (nuevo), test-world.mjs}`, `.github/workflows/ci.yml`.
- `task-place.ts` es puro: arma el `WorldModel` de la tarea con el de cada sesión. Las islas de la sesión central conservan su id de hoy; las demás llevan el de su sesión adelante para no chocar. Una sesión con `launchedBy` es una isla que cuelga de su lanzador, en el equipo general, y sus subagentes cuelgan de ella.
- `Store` guarda la tarea elegida. `usageMark` sigue usando el id de la sesión actual.

**Tramo 7**: `crates/office-core/src/{place.rs, discovery.rs, office.rs, codex/incremental.rs}`, `crates/office-core/tests/place_history.rs` (nuevo), `src-tauri/src/{worker.rs, commands.rs, lib.rs}`.
- Claude: la carpeta de `projects/` que corresponde a la raíz (`slug_for`), con el principio hasta la primera línea con `cwd` (hasta 256 KiB) y 64 KiB del final. Codex: la primera línea de cada rollout de 7 días, una vez; si su carpeta es de un worktree buscado, hasta 256 KiB: sigue hasta el primer mensaje, que trae la marca, y lee los últimos 32 KiB.
- `dismiss_session` se conserva: la interfaz lo usa si una sesión llega sin tarea.

**Tramo 8**: `crates/office-core/src/{launch.rs (nuevo), line.rs, office.rs, model.rs, lib.rs, place.rs, codex.rs, codex/line.rs, codex/incremental.rs}`, `crates/office-core/tests/{launched.rs, fixtures/launched/} (nuevos)`, `src-tauri/src/worker.rs`.
- `launch.rs` es puro: recibe comando, resultado y horas, y devuelve ids. Mira hasta 256 KiB del resultado y hasta 16 lanzamientos por llamada. Hoy del resultado se guarda solo la primera línea; esto lee la salida entera y la descarta.
- Codex: el `client_id` está en `item_completed`, en el primer `UserMessage`. Un rollout grande se abre por el final (`COLD_TAIL`), así que hace falta leer también el principio, una vez y hasta 256 KiB. El más lejano que vi estaba a 203 KB.
- La marca puede llegar antes o después que la sesión. El libro une cuando tiene las dos partes y saca la tarea que sobra en el mismo delta.
- Los datos de prueba son inventados. No se copia nada de los transcripts de P1.

**Tramo 9**: `ui/src/{project-view.ts (nuevo), store, session-edges, edge-arrows, session-name, view-models, hud, main}.ts`, `ui/src/styles.css`, `ui/src/dev/fixture.ts`, `ui/package.json`, `scripts/{test-project.mjs (nuevo), test-edges, test-place}.mjs`, `.github/workflows/ci.yml`, `README.md`.
- `project-view.ts` es puro: agrupa, ordena y elige qué se abre. `edgeModel` ya recibe entradas sin saber qué son; cambia quién las arma.
- La lista reutiliza las clases de «Pausa» (`voxel-paused__*`) y del botón (`voxel-slot`). El parpadeo es el de las flechas.

## Risks and edge cases
- **La baja que se convierte en copia cerrada** es lo más frágil. Si la sesión vuelve, el host manda todos sus agentes y el libro tiene que quitar los sobrantes. Lo cubre AC13.
- **Permiso a la sesión equivocada** es el daño más serio. El diálogo recibe la sesión real y nunca la vista unida. Lo cubren AC20, AC45 y la revisión de seguridad.
- **Dos temas en un worktree** quedan juntos. Es la regla que pidió Alejo; «Dar por terminada» corta.
- **Más islas por mundo**: hasta 8 agentes terminados por sesión, unidos por rol. Con tres sesiones de 8 agentes hay 3 cruces de puentes. Si AC24 o AC42 fallan, se baja el tope de copias.
- **Unir a un agente con la tarea equivocada**: escondería una tarea de verdad. Por eso hacen falta las cuatro condiciones, y ante la duda no se une (AC52).
- **Un proyecto con muchas tareas**: en esta PC, un solo checkout principal juntó 11 sesiones en una semana, aunque no todas a la vez. La lista muestra 4 y «+N», que parpadea si una escondida pide permiso.
- **La marca depende de Orca**: no está documentada. Si cambia, el agente vuelve a verse «sin prueba»; nada más se rompe.
- **Leer un relevo como un lanzamiento**: el puente se parece al de un agente. Lo evitan el nudo propio y el cartel (AC41).
- **Carteles más largos**: el modelo suma texto donde ya hay poco lugar. Lo cubre AC39.
- **Tramo parcial**: un tramo recuperado del disco no muestra idas y vueltas internas. Dice «parcial».
- **Límite conocido: sesión restaurada.** Una sesión restaurada de una copia que conserva solo la fecha de modificación puede no recuperarse si se vuelve a abrir.
- **Volver atrás**: hasta el 4, revertir el PR alcanza. Después, una versión anterior ignora la entrada `task:` de `dismissed.json`.

## Para elegir aparte

**Funciones, en una sola lista.** F1 y F2 están aprobadas y son parte de la base. Las demás quedan fuera de este plan.

| | Función | Estado | De dónde sale |
| --- | --- | --- | --- |
| F1 | **Flujo completo de la tarea**: quién lanzó a quién, en qué herramienta | **Aprobada**: tramos 3, 4, 6 y 8 | Lo que ya se lee |
| F2 | **IA por agente**, con pedido contra usado | **Aprobada**: tramos 3 y 4 | La llamada que lo lanzó y su respuesta |
| F4 | **Choques y contexto perdido**: mismo archivo editado por dos agentes, compactaciones y límites | Después, primera | Eventos `File`, `Compact` y `Limit` de Claude; `Compacted` de Codex |
| F3 | **Qué se rehízo**: lecturas que otro agente ya había hecho | Después, segunda | Eventos `Read` de Claude. Codex no informa el archivo |
| F5 | **Agente trabado**: «sin novedades hace 9 min» | Al final, por las falsas alarmas | `lastActivityAt` |
| F6 | **Reparto y tiempo muerto** | Afuera | — |

F4 va antes que F3 porque releer muchas veces está bien, y un choque siempre pide hacer algo. En 13 sesiones de 7 días conté 670 de 2.278 lecturas repetidas entre agentes, 4 archivos editados por más de uno y 21 compactaciones.

**Opción O · Orca como respaldo para herramientas sin lector.** `orca agent list --json` está documentado y da herramienta, estado (`working`, `blocked`, `waiting`, `done`), worktree y hora de cada agente. Con el contrato del tramo 1 sería una fuente más, solo para herramientas que la app no lee. OpenCode o Copilot abiertos desde Orca aparecerían con lo básico sin escribir su lector.
- A favor: es lo más cercano a «si lo vinculo con Orca cubrimos todo».
- En contra: ejecuta otro programa cada tanto (tardó 0,8 s), solo ve lo abierto en Orca, y su respuesta incluye título y último mensaje, que habría que descartar sin guardar. No lo probé con una herramienta distinta de Claude.
- Recomendación: decidirlo al terminar este plan, con una prueba corta.

## Coincidencia con lo que pidió Alejo

| Frase | Cómo queda |
| --- | --- |
| «reflejar en la app estas sesiones que pueden pasar de claude a codex y otros modelos» | Recorrido por tarea, con herramienta y modelo (tramos 5 y 6) |
| «vincular la app con esto [Orca]» | Se cumple por el worktree, sin conectarse a Orca. La conexión directa es la opción O |
| «un solo lugar por tarea» | Un mundo, una fila y una entrada en «Pausa» |
| «interpretar cuando es una sesion nueva y cuando esta todo bajo el mismo proyecto» | El proyecto es el repositorio (tramo 5). Una sesión nueva en la misma carpeta suma una isla; en otra rama, una fila; en otro repo, una flecha |
| «se te llena de sesiones» | Una flecha por proyecto (tramo 9) |
| «ver un flujo del proyecto entero» | Primera versión, como lista de tareas con su recorrido. Todas las islas juntas queda afuera |
| «manteniendo la estetica obviamente. Esto suma logica nomas» | La escena no se toca (AC62). Se agregan textos y una lista con los estilos que ya hay |
| «OpenCode y Copilot después» | No se implementan; el contrato se probó con sus archivos |
| «reestructurar para que puedas meter cualquier IA» | Modelo nuevo: aparece solo. Herramienta nueva: un lector |
| «que no tenga conflicto» | Una fuente nueva no toca a Claude, Codex ni la interfaz (AC3, AC6) |
| «openclaw, opencode, qwen, deepseek, IA local» | DeepSeek, Qwen e IA local como modelos. OpenClaw, OpenCode y Qwen Code como herramientas |
| «caracteristicas que no se ven a simple vista» | F1 y F2 en la base; F4, F3 y F5 después |
| «ver bien el flujo de todas» | Dibujado: una isla por sesión, con sus agentes alrededor (tramo 6) |
| «cuando main despliega un agente con claude o codex o google» | Subagentes de Claude y Codex: sí. Codex lanzado por Orca desde Claude: también, con la marca de P1 (tramo 8). Google: el contrato lo admite, falta su lector |
| «que modelo usa ese agente» | En el cartel y en la ficha, con el pedido al lado (tramos 3 y 4) |
| «pueden ser otros» | Cualquier agente conserva su nombre y su isla |
| «la podemos dar por finalizada» | Con los nueve tramos la base queda cerrada. Cada herramienta nueva sigue siendo un trabajo chico, no cero |

## Desvíos frente a lo que pidió Alejo
Los 1, 2 y 3 ya los aprobó. Los demás se aprueban con el plan.

1. **En el checkout principal y en Home, cada sesión es una tarea aparte**, aunque sea la misma. En el checkout principal comparten la flecha.
2. **El flujo del proyecto entero es un cartel**, no un dibujo con todas las islas.
3. **El flujo de la tarea se dibuja en su versión mínima.** El orden exacto, con idas y vueltas y cambios de modelo, se lee en texto.
4. **«Cualquier IA» no es automático para herramientas nuevas.** Cada una necesita su lector. Los agentes de Google, OpenCode y Copilot todavía no aparecen.
5. **No todos los agentes lanzados por Orca se unen**: por ahora, los de Claude → Codex en modo chat. Los demás se ven, sin decir quién los lanzó.
6. **Las islas de sesiones cerradas no vuelven al reiniciar la app.** El recorrido en texto sí. Recuperarlas obligaría a releer transcripts enteros.
7. **Los carteles cambian de texto en todas las sesiones**, también en las que no comparten tarea: suman el modelo.
8. **Terminar un proyecto entero lleva un clic por tarea.**

## Open questions y assumptions
1. Supuesto: un relevo con «Hand off to agent» abre la otra sesión en el mismo worktree. Se comprueba en AC16.
2. Supuesto: `prepareSessionHandoffPrompt` no deja un vínculo entre sesiones. Si lo dejara, no haría falta.
3. Supuesto: el `cwd` del registro de Claude es la carpeta de arranque. El tramo 5 lo comprueba antes de apoyarse en él.
4. Supuesto: 7 días de recorrido y 12 tramos a la vista alcanzan. Son constantes fáciles de cambiar.
5. **Sin probar**: los lanzamientos por Orca que no son Claude → Codex en modo chat con `--json`. También supongo que cada sesión tiene un solo primer mensaje con `client_id`: vale en los 12 rollouts que lo traen, de 109.
6. **Prueba real pendiente**: un agente que lanza a otro. Los tests usan datos sintéticos con el formato de profundidad 1; conviene mirar el primer caso real.
7. **Prueba real pendiente**: un modelo pedido que no se respeta. Nunca pasó acá.
8. Supuesto: la misma carpeta llega escrita igual en todas las sesiones, salvo mayúsculas y barras. Un acceso por enlace simbólico o por nombre corto de Windows daría otro proyecto.
9. Supuesto: la lista entra en la barra a 900×600, donde el ancho baja a 225 px. No lo probé en pantalla; lo cubre AC61.
10. No corrí las suites del proyecto para este plan.

## Decisiones

| | Decisión | Estado |
| --- | --- | --- |
| D1 | Checkout principal y Home: cada sesión aparte; las del checkout principal comparten proyecto | Aprobada |
| D2 | Flujo de la tarea dibujado, sin tocar la escena | Aprobada con el requisito de estética |
| D3 | F1 y F2 en la base; después F4, F3 y F5; F6 afuera | Aprobada |
| D5 | Dos carriles y reparto de agentes y modelos por el coordinador | Aprobado el reparto. Aprobado con dos PR: tramos 1 a 4 y tramos 5 a 9. Los commits locales van con este plan; push, PR y merge se piden siempre |
| D6 | Prueba P1 | Hecha |
| D7 | Una flecha por proyecto y cartel de tareas | Aprobada |
| **D4** | **Opción O**: leer la lista de Orca para herramientas sin lector | **Abierta.** Recomiendo decidirla al terminar; no frena nada |

## Memory
- Al aprobar: 0038, 0039 y 0040 pasan a `accepted`.
- **Lección**: antes de diseñar sobre «las sesiones que hay», mirar cuánto vive cada una en el snapshot. Una sesión de Claude cerrada sale a los 30 s, así que un relevo no se puede contar solo con lo visible.
- **Lección**: el `cwd` de una sesión de Claude cambia durante la sesión, y el primero que lee la app no siempre es el de arranque.
- **Lección**: consultar una ruta que viene de un transcript puede abrir una conexión de red si es `\\servidor\…`. Se filtra antes de tocar el disco.
- **Lección**: `model` en el `.meta.json` de un subagente suele ser el modelo ya resuelto. Compararlo con el usado da siempre igual; lo pedido está solo en la llamada que lo lanzó.
- **Lección**: un id que prueba un vínculo aparece también donde alguien lo inspecciona. Si el id trae la hora, exigir que caiga dentro de la llamada que lo creó separa el original de las copias.

## Revisions
- 22/12: primera versión.
- 22/12, segunda versión, por el pedido de Alejo de ver el flujo de todas las IA:
  - El recorrido pasa de texto a islas (D2). Cambian AC18, AC21 (una isla por rol y sesión, antes una por rol) y AC23 (compara una sesión sola).
  - AC12: una sesión que arranca mientras otra trabaja ya no le quita la tarea, con dos excepciones.
  - Nuevos: agentes de cualquier origen, modelo pedido y usado, agentes lanzados por Orca, AC29 a AC45, ADR 0040 y D6.
  - Tramos renumerados: el 3 pasa a 5, el 4 a 6 y el 5 a 7. Son nuevos el 3, el 4 y el 8. Los AC conservan su número.
  - E1–E5 se reemplazan por F1–F6.
- 22/12, versión final, con el nivel proyecto, P1 y las decisiones de Alejo:
  - Una flecha por proyecto y un cartel de tareas. Se resuelven con esto el orden, el viaje, «Pausa», los avisos, «Dar por terminada» y qué se abre al entrar.
  - P1 hecha el 22/12 a las 20:02: el `messageId` del lanzamiento es el `client_id` del primer mensaje de Codex, en el mismo worktree y en uno hijo. AC43 cumplido. El tramo 8 deja de ser condicional y queda solo en Rust.
  - Cambian AC15 (nombre de la carpeta de arriba), AC17 (una sola flecha), AC44 y AC45. Nuevos: AC46 a AC62.
  - Tramo nuevo: el 9. El 8 va antes que el 7. `README.md` pasa al 9.
  - La estética es requisito duro, con su criterio (AC62).
- 23/12, tras la revisión del tramo 8: una sesión copiada podía quedarse con el agente que lanzó la original. «La marca» suma la hora de creación del transcript y la memoria de las marcas repetidas; AC52, el caso de la copia; AC45, el agente que ya no está en pantalla.
- 23/12, por pedido de Alejo al ver los carteles:
  - Los agentes se llaman como en el plugin: «Engineer» y «Test engineer», antes «Coder» y «Tester».
  - El título que la sesión le pone a un agente se ve en el cartel, la ficha y el chat si no tiene nombre propio, y en la ficha en todos los casos. No va a flechas, avisos ni logs: lo escribe la IA y puede nombrar un proyecto. Cambian AC34 y AC36.
  - AC36: la ficha es corta. Un renglón por agente, quién los lanzó una sola vez arriba y aparte las excepciones.
- 23/12, al cerrar el tramo 7: con 64 KiB la marca de un Codex lanzado por Orca no se leía nunca (su primer mensaje termina hasta los 208 KB) y después de reiniciar se veía como un tramo, un relevo que no existió. AC27 sube a 256 KiB solo para los rollouts de un worktree buscado.
- 23/12, tras las revisiones del tramo 7: un ciclo de la búsqueda se corta también a los 30 ms o a los 64 archivos, y el listado va por ciclos, con los 512 archivos más nuevos de cada herramienta. El principio de una sesión de Claude llega hasta su `cwd`, con tope de 256 KiB. Lo recuperado no pasa de la última modificación de su archivo ni, en Claude, empieza antes de su creación. Si el final de una sesión de Claude no deja ver trabajo, el tramo termina en el último trabajo leído: estirarlo hasta la modificación del archivo revivía lo dado por terminado.
- 23/12, tras la revisión del tramo 9: el orden de las flechas y de la lista se fija con el primer inicio visto y no cambia aunque el core encuentre después una sesión más vieja («Orden de flechas», AC55). «+N» despliega todas las filas en la misma lista y vuelve a 4 al cerrarla.
- 23/12, tras probar el tramo 9: «Tareas» parpadea siempre que otra tarea del proyecto pida permiso o pregunte, también con la lista abierta, porque su fila puede quedar fuera de la vista; cambia AC57. Las filas que se llamarían igual dicen primero lo que cambia entre ellas (la hora de inicio, con fecha si no es de hoy), y el tooltip también. La lista arranca según el alto de la ventana, y eso se vuelve a decidir al cambiar el tamaño, nunca con un dato nuevo ni con el foco adentro.
- 23/12, tras las pruebas del tramo 6: un pedido de solo lectura tapaba los que sí se podían contestar de otras sesiones de la tarea. Cambia AC20: primero lo que se puede contestar desde la app. Vale también al entrar desde un aviso.
- 23/12, al cerrar el tramo 9: `dismiss_session` no se borra. La interfaz lo usa si una sesión llega sin tarea.
