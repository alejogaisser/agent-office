<!-- software-team plan -->
# Tramo 3: ver las conversaciones de Antigravity

Estado: **aprobado por Alejo** (24/12/2026). El lector está hecho sin estado; falta la prueba en vivo, y no se publica hasta completar la tabla «Resultado». Plan general: [mas-ias.md](mas-ias.md). Decisión: [ADR 0054](../decisions/0054-antigravity-tres-fuentes.md).

## Resumen para Alejo
**Recomiendo hacerlo, empezando por una prueba tuya de unos 10 minutos antes de escribir código.** Los datos alcanzan para ver cada conversación en su proyecto, con modelo y tokens. Lo que no pude comprobar es qué escribe Antigravity *mientras* trabaja o espera un permiso, porque hoy tus 5 conversaciones están en reposo.

| Qué | ¿Se va a ver? | Base |
| --- | --- | --- |
| Conversación en su proyecto y su tarea | Sí | Comprobado: las 5 tienen carpeta |
| Cuándo empezó y su última actividad | Sí | Comprobado |
| Modelo | Sí en las nuevas. En las viejas, «sin dato» | Comprobado: se guarda desde la actualización del 17/12. Hay 1 conversación posterior |
| Tokens | Sí en las de diciembre. En las viejas, «sin dato» | Comprobado en 2 conversaciones |
| Terminó, o se cortó por un error | Sí | Comprobado en reposo: 4 terminadas y 1 con error |
| Está trabajando, y con qué herramienta | Probablemente | **Supuesto.** Los estados existen; falta ver si se escriben en el momento |
| Espera un permiso o una respuesta | Quizás. OpenCode no lo permite | **Supuesto.** El estado «esperando» existe; nunca lo vi guardado |
| Subagentes | Quizás | **Supuesto.** Hay un campo para eso, vacío en las 5 |
| Título y texto de la charla | No, a propósito | Es contenido privado |
| Límite de contexto, cuota, etapas | No | No se buscó una fuente segura |
| Antigravity de terminal o el IDE | No por ahora | No hay carpetas de ellos en esta PC |

Lo que la prueba no confirme no se muestra: la app dirá «sin dato» en vez de adivinar.

**Riesgo principal:** el formato es interno y cambió 3 veces en 4 meses, siempre agregando cosas. Si una actualización lo rompe, Antigravity pierde el estado o deja de aparecer; Claude, Codex y OpenCode siguen igual.

## Handoff

### Goal
Que cada conversación de la app de escritorio de Antigravity aparezca como una sesión más, en su tarea y su proyecto, con estado, modelo y tokens cuando se sepan, sin afectar a las otras herramientas.

### Why
Es, según Alejo, la IA que más usa después de Claude y Codex, y hoy Agent Office no la muestra.

### Context
Todo se miró en solo lectura, sin sacar contenido. Datos de 5 conversaciones y 387 pasos.

**Dónde guarda** (`~/.gemini/antigravity`)

| Fuente | Para qué se usa | Qué se sabe |
| --- | --- | --- |
| `conversation_summaries.db`, tabla `conversation_summaries` | Lista, carpeta, estado general, padre | Una fila por conversación. Horas en texto UTC con `+00:00` y fracción variable |
| `brain/<uuid>/.system_generated/logs/transcript.jsonl` | Horas, turnos, modelo, tokens, nombre de herramienta | Una línea por paso, solo se agregan. De 26 a 246 KB; línea más larga, 6,5 KB. La ruta está en la [documentación oficial](https://antigravity.google/docs/hooks); el formato de las líneas, no |
| `conversations/<uuid>.db`, tabla `steps` | Estado real de cada paso | Columnas de números `idx`, `step_type`, `status`. Leer las últimas 64 filas tarda unos 2 ms |

**Lo comprobado que decide el diseño**
- **El transcript no sirve para el estado.** De 16 pasos que ahí figuran `RUNNING`, en la base 11 están terminados, 4 cancelados y 1 sigue en `RUNNING` meses después, con la conversación en `IDLE`. Además omite pasos, sobre todo errores.
- **Un error se reconoce por el tipo del paso, no por su estado.** La conversación que terminó mal cierra con `step_type` 17 (`ERROR_MESSAGE`) y `status` 3 (hecho).
- `steps.status`: 1 pendiente, 2 `RUNNING`, 3 hecho, 4 inválido, 5 borrado, 6 cancelado, 7 error, 8 generando, 9 `WAITING`, 11 en cola, 12 interrumpido. Sale de las definiciones del propio programa. En los datos hay 2, 3, 4, 6 y 7. El 4 y el 7 aparecen a mitad de conversaciones que terminaron bien: un error en el medio no la corta, cuenta el último paso real.
- `status` del resumen: `CASCADE_RUN_STATUS_` más `IDLE`, `RUNNING`, `CANCELING` o `BUSY`. En los datos, solo `IDLE`.
- Tipos que importan: 14 `USER_INPUT`, 15 `PLANNER_RESPONSE`, 17 `ERROR_MESSAGE`, 127 `INVOKE_SUBAGENT`, 138 `ASK_QUESTION`. Hay más de 100 y se suman nuevos.
- Donde hay tokens, los tiene cada `PLANNER_RESPONSE` (72 de 72 y 8 de 8) y ningún otro tipo. `input_tokens` no incluye el caché: es menor que `cache_read_tokens` en 73 de 80.
- **Un `-wal` presente no prueba que la app esté abierta:** quedan vacíos con la app cerrada.

**Correcciones al plan general** (aplicadas el 24/12)
- «Los tokens están en una parte de los pasos y el total sería falso»: era incorrecto.
- «Nunca `conversations/*.db`»: demasiado estricto. Se leen tres columnas de números.
- «4 líneas que no son JSON»: eran cortes entre archivos parciales. El `transcript.jsonl` entero no tiene líneas malas.

**Se reutiliza:** `Reader`, `Sieve`, `newest`, `agent` y `session` (`readers.rs`); la puerta `readers/sqlite.rs`; `TailReader` con `LastBytes` (`tail.rs`); `Turns` (`place.rs`); `Apart`. El modelo a imitar es `readers/opencode.rs`, ya con los arreglos en curso.

### Diseño

**Qué se lee en cada vuelta** (cada 2 s, y solo lo que cambió)
1. El resumen: hasta 512 filas por hora, de las que quedan hasta 64 conversaciones recientes. Columnas permitidas: `conversation_id`, `last_modified_time`, `workspace_uris`, `status`, `not_fully_idle`, `killed`, `parent_conversation_id`, `nesting_depth`, `last_user_input_time`. Nunca `title`, `preview`, `raw_summary` ni las tablas de búsqueda.
2. De cada una, los últimos 64 pasos: `idx`, `step_type`, `status`.
3. De cada una, su `transcript.jsonl`. Se toman solo `type`, `source`, `created_at`, `model`, los tres contadores y `tool_calls[].name`.

**Estado. Se aplica la primera fila que coincide**

| Situación | Se muestra |
| --- | --- |
| `killed`, o el resumen en `CANCELING` | Cortada: `Sleeping` |
| `IDLE` y el último paso real es una respuesta (15) hecha | Terminó. Main `Waiting`, y `Sleeping` a los 5 min |
| `IDLE` y el último paso real es otra cosa: error, cancelado, interrumpido, sin respuesta | Cortada: `Sleeping` |
| No `IDLE`, con un paso del último turno en 9 `WAITING`, hasta 4 h | Espera respuesta si es 138; permiso si es otro. **Solo si la prueba lo confirma** |
| `RUNNING` o `BUSY`, con una señal en los últimos 10 min | Trabajando |
| Cualquier otro caso | Cortada: `Sleeping` |

- «Paso real» deja afuera los internos: 23, 90, 98 y 101.
- «Señal» es la hora más nueva escrita en el transcript o en el resumen. No se usa la fecha de los archivos.
- Una conversación cortada cierra su turno con `turns.cut()`, para no retener la tarea.
- El tope de 4 h es `finished_max_ms()`, el mismo de «terminó». Una espera no puede depender de los 10 min: un permiso olvidado no da señales. El costo es que, si la app se cierra mientras espera, el aviso puede quedar hasta 4 h.
- `not_fully_idle` no alcanza para decir que trabaja.
- `status` nunca se quita dejando `waits`: la pantalla inventaría el encabezado.

**Tokens y modelo.** Los tokens son la suma de las respuestas. Si no hay ninguno contado, van con `partial` y la pantalla dice «sin dato»; si falta una parte, «al menos». El modelo es el de la última respuesta, por `clean_model`.

**La misma base da siempre lo mismo.** El resultado depende solo del contenido, de `now` y de topes por tamaño, nunca del reloj de lectura ni de lo leído antes. Lo guardado por archivo es solo un atajo. Una excepción: si la base de una conversación está ocupada, se usan sus últimos pasos leídos por hasta 60 s.

**`Ok(None)` como «todavía no terminé»: no hace falta acá.** Cada transcript se lee entero, hasta sus últimos 4 MB, 16 veces el más grande que hay. Así el lector no guarda posiciones y uno rehecho da todo en la primera vuelta. El cambio de contrato queda para Copilot, si lo necesita.

**Formato desconocido, sobre el conjunto**
- Falta una columna o una tabla del resumen: `Unknown` para toda la lectura.
- Hay filas y ninguna tiene estado y hora conocidos, o hay transcripts y ninguno tiene una línea conocida: `Unknown`.
- Solo algunas son raras: se saltean esas. Una columna o un tipo de paso nuevos no son un error.
- La base de pasos de una conversación falta, está dañada o no se entiende: esa conversación sigue, sin decir «terminó» ni «espera».

**Si una actualización cambia el formato:** `Apart` conserva lo último, a los 60 s borra el estado y el registro dice `source antigravity Failed(Unknown)`. Si pasa al abrir Agent Office, Antigravity no aparece.

**Topes y datos hostiles**
- 64 conversaciones, 64 pasos, 4 MB por transcript, 64 MB por vuelta (primero las más nuevas), 1 MB por línea. Lo que no entra marca `partial`.
- El identificador tiene que ser un UUID con su forma exacta antes de armar una ruta. Nunca se recorre `brain/`: tiene carpetas que no son conversaciones.
- Toda ruta pasa por el control de `sqlite.rs`: disco local, sin enlaces.
- La carpeta se acepta solo como `file:///<letra>:/…`. Se decodifican los `%XX`; se rechazan servidores, `..`, caracteres de control y UTF-8 inválido. Con varias carpetas, vale la primera.
- `parse_ts` ignora el huso: solo se aceptan horas con `Z` o `+00:00`.
- Se controla `until` entre archivos. Si no alcanza, `Slow`.
- Una sesión sin mensaje del usuario no se muestra, salvo que el transcript esté recortado.

**Subagentes.** Si la prueba confirma `parent_conversation_id`, se agrupan bajo su conversación como en OpenCode. Si no, una conversación con padre y `nesting_depth` mayor que 0 no se muestra, y `subagents` no figura en `informs`.

### Constraints
- Solo lectura. Sin abrir Antigravity, sin escribir su configuración, sin red.
- Nada de títulos, textos, argumentos ni rutas en la pantalla, los registros ni las pruebas.
- No abrir bases reales con `mode=ro` solo: ADR 0051, también en guiones.
- `worker.rs` no tiene dueño: avisar antes, una rama a la vez. No se tocan `model.rs`, `types.ts`, `lib.rs`, `view-models.ts`, `office.rs`, `reducer.rs`, `scan.rs` ni `ui/src/scene/`. Las lecciones van en el reporte.
- Suites completas, navegador y compilación completa piden turno a la coordinación.
- No empezar hasta que estén integrados los arreglos en curso de `opencode.rs` y `view-models.ts`.

### Files to touch

| Archivo | Cambio |
| --- | --- |
| `crates/office-core/src/readers/antigravity.rs` (nuevo) | El lector |
| `crates/office-core/tests/antigravity.rs` (nuevo) | Pruebas con datos inventados |
| `crates/office-core/src/readers.rs` | `pub mod` y los nombres de herramienta en `TOOLS` |
| `crates/office-core/src/readers/sqlite.rs` | Solo visibilidad de `local`, para usar el mismo control de rutas |
| `src-tauri/src/worker.rs` (**avisar**) | Registrar el lector: parámetro de `tools`, una línea y su prueba |
| `ui/src/main.ts` y `scripts/test-codex-view.mjs` (**avisar**) | Nombrar Antigravity en la pantalla vacía |

Nombres vistos para `TOOLS`: `ask_question`, `search_web`, `write_to_file`, `generate_image`, `run_command`, `list_dir`, `view_file`, `manage_task`, `replace_file_content`, `read_file`, `write_file`, `edit_file`, `update_focus`.

### Out of scope
Responder permisos desde Agent Office, Antigravity de terminal y el IDE, conversaciones viejas en el recorrido, cuota, títulos, campos binarios y modo de comparación entre modelos.

### Acceptance criteria
Los datos inventados se arman en una carpeta temporal con las mismas tablas y campos. Los del plan general para este tramo (AC6 a AC10, AC20 a AC22) quedan cubiertos por estos.

| ID | Condición | Cómo se comprueba | Resultado esperado |
| --- | --- | --- | --- |
| AC24 | La prueba en vivo se hizo antes de escribir el estado | Tabla «Resultado» de este plan | Completa. `informs` tiene solo lo confirmado |
| AC25 | Leer no deja rastro ni traba al dueño | Archivos, tamaño y SHA-256 antes y después, con las bases cerradas y con otra conexión escribiendo | Idénticos sin escritor. Ninguna escritura falla |
| AC26 | Ningún contenido sale | Marca `PRIV_` distinta en cada campo no permitido de las tres fuentes. Se busca en `Snapshot`, `Delta`, `Debug` y registros. Se pide `title` y `step_payload` por la puerta | 0 apariciones. Error de autorización |
| AC27 | Un `RUNNING` viejo no es trabajo | Tres casos: en el transcript, en `steps` con `IDLE`, y en el resumen sin señales por más de 10 min | `Sleeping` y turno cortado en los tres |
| AC28 | Un error no se ve como terminado | `IDLE`, último paso 17 con estado 3, ausente del transcript. Otro caso con estado 6 | `Sleeping`, sin espera «terminó» |
| AC29 | Terminada sigue la regla de Main | Respuesta hecha hace 1 min y hace 6 min | `Waiting` y `Sleeping`. La hora de fin no cambia |
| AC30 | La espera se distingue | Paso 9 de tipo 138, de otro tipo, hace 30 min y hace 5 h | Pregunta, permiso, sigue esperando, `Sleeping`. Si la prueba no lo confirma: `waits` ausente y nunca una espera |
| AC31 | Los tokens no mienten | Todos con datos, ninguno, y una parte | Suma exacta, «sin dato» y «al menos» |
| AC32 | El modelo es el de la última respuesta | Cambio de modelo a mitad, conversación sin modelo, y uno con forma inválida | El último, «sin dato», «sin dato» |
| AC33 | La misma base da lo mismo | Un lector que siguió los archivos mientras crecían, contra uno nuevo sobre el final | `Found` iguales. Sin cambios, `Ok(None)` |
| AC34 | El formato se juzga sobre el conjunto | Todas las filas raras; una rara entre buenas; una columna y un tipo nuevos | `Unknown`; las buenas se ven; se lee normal |
| AC35 | Un archivo malo no arrastra a los demás | Transcript ausente, última línea a medias, UTF-8 inválido, línea de 2 MB, archivo de 6 MB, base de pasos dañada, ausente y ocupada | Sin `panic`. Las demás conversaciones, completas. Lo recortado, `partial` |
| AC36 | No se abre nada fuera de su carpeta | Identificadores con `..`, ruta absoluta o `:`; `brain/<uuid>` como enlace; carpeta con servidor o `%2e%2e` | Se descartan. No se abre ningún archivo de afuera |
| AC37 | Respeta el tiempo | 64 conversaciones de 4 MB, y los datos reales | Vuelve antes de `until`. Reales: menos de 100 ms |
| AC38 | Las demás no cambian | Antigravity ausente, desconocido y dañado, junto a Claude, Codex y OpenCode. `git diff --stat` | Las otras, idénticas. Solo los archivos de la lista |
| AC39 | Funciona con Antigravity real | Repetir la prueba en vivo con Agent Office abierto. Capturas | Aparece en su proyecto y tarea. Cada estado confirmado se ve en menos de 10 s. Carpeta sin archivos nuevos por la lectura |

## La prueba en vivo
**Parte de Alejo, unos 10 minutos.** En una carpeta nueva con `git init` y mensajes inventados. Gasta unos pocos mensajes de su cuota.
1. Pedir una respuesta corta.
2. Pedir un comando que necesite permiso y **no contestar por un minuto**. Después aceptar.
3. Pedir un comando que tarde unos 2 minutos.
4. Pedir que haga una pregunta con opciones. Esperar un minuto y contestar.
5. Cambiar de modelo y pedir algo largo. Cancelarlo a mitad.
6. Pedir que use un subagente, si lo ofrece.
7. Pedir otro comando con permiso y cerrar la app sin contestar.
8. Esperar un minuto, volver a abrir la app sin contestar, abrir una conversación vieja sin escribir y cerrar. Dice si la espera se corrige sola y si abrir una charla la marca como reciente.

**Parte del coder.** Un guion temporal, fuera del repo, mira cada segundo las columnas y campos permitidos y anota solo estados, tipos y horas. Cumple el ADR 0051: con `-wal` pendiente usa `mode=ro&readonly_shm=1` y mantiene tomados `-wal` y `-shm`. Se borra al terminar.

**Resultado** (lo completa la coordinación)

| Pregunta | Si es sí | Si es no | Resultado |
| --- | --- | --- | --- |
| ¿El resumen cambia de `IDLE` mientras trabaja? | Regla de arriba | Manda `steps`: trabaja si hay un paso en 1, 2, 8 u 11 y una señal reciente | |
| ¿`steps` cambia mientras trabaja? | Muestra la herramienta | Solo «trabajando», según el resumen | |
| ¿Ninguno de los dos cambia? | Sin `status` ni `waits`: «sin dato de estado» | | |
| ¿Aparece el 9 al esperar permiso y al preguntar? | Se informa `waits` | No se informa; se ve trabajando hasta 10 min | |
| ¿Qué queda al cerrar la app esperando? | Si se corrige, el tope de 4 h alcanza | Si queda en 9, Alejo decide si acepta un aviso viejo | |
| ¿Se llena el padre en un subagente? | Se informa `subagents` | No se muestran | |
| ¿Con cuánto atraso se escribe el transcript? | Hasta 10 s, está bien | Más: revisar el plan antes de seguir | |

## Slices
Un solo coder, en orden. No hay partes en paralelo.

| Parte | Qué | Dificultad y modelo |
| --- | --- | --- |
| A | Guion de observación, prueba con Alejo y tabla de resultados | Chica. El mismo coder |
| B | Lector, pruebas y registro | Media-alta. **Opus** |
| C | Tester y reviewer a la vez, con **security reviewer**. Después, AC39 con Alejo | Obligatoria: datos de afuera y contenido privado |

Subo el modelo de Sonnet a Opus: el código es corto y tiene un ejemplo, pero cruza tres fuentes que pueden contradecirse, y un estado equivocado parece correcto.

Verificación de B: `cargo test -p office-core --test antigravity`, `cargo test -p office-core readers::` y `cargo test -p agent-office worker::`.

## Lo hecho sin la prueba (24/12)
- El lector muestra proyecto, tarea, modelo y tokens. `informs` lleva `tokens` y `model`; la pantalla dice «Sin dato de estado».
- El estado se decide solo en `state()`, que hoy responde «no se sabe». No se lee `conversations/<uuid>.db` ni se muestra la herramienta en uso.
- `workspace_uris` es una lista JSON con la forma `file:///c%3A/…`, en las 5.
- El registro dice cuántas conversaciones recientes no tienen transcript: `source antigravity unread=N`.
- AC24, AC27 a AC30 y AC39 quedan para después de la prueba.

**Límites aceptados**
- Una conversación lanzada por otra no se muestra: sus tokens no se suman ni se avisa que faltan.
- La isla cuenta el tiempo desde que empezó la conversación, aunque diga «Sin dato de estado».
- Un transcript que cambia de contenido con el mismo tamaño y la misma hora no se relee: Antigravity solo agrega líneas.
- De cada transcript se guardan como máximo sus 8.192 líneas más nuevas; lo recortado queda parcial. El real más grande tiene 184.
- Un transcript tomado por otro programa conserva lo último leído hasta 60 s. Después, o si nunca se pudo leer, la conversación no se muestra y suma a `unread`.
- Si `USER_INPUT` cambia de nombre en una conversación que ya tiene respuestas, esa conversación no se muestra y el registro no lo dice.
- AC38 se prueba con Codex. Con OpenCode y Claude vale por diseño: cada lector tiene su hilo.

## Alternativas descartadas

| Opción | Por qué no |
| --- | --- |
| No hacerlo | Es la tercera IA que más usa Alejo y el riesgo queda aislado en su lector |
| Solo el transcript | Lo más simple y con la ruta documentada, pero miente en el estado y no ve esperas. Queda como respaldo si las bases cambian |
| Hooks de Antigravity | Son oficiales y avisarían en el momento, pero hay que escribir en la configuración de Alejo y ejecutar un programa en cada paso. Es la mejor salida si el formato se rompe seguido |
| Decodificar los campos binarios | Es contenido privado y lo más frágil. No hace falta para lo pedido |
| Leer los transcripts por partes | Más estado y un cambio de contrato para archivos de 246 KB |

## Riesgos
- **Pocos datos:** 5 conversaciones, y solo 1 de la versión actual.
- **Cambio de formato:** probable. Queda en el registro, no en pantalla.
- **Comando de más de 10 minutos sin señales:** se verá en reposo, como en OpenCode.
- **Cierre abrupto:** hay un [reporte público](https://discuss.ai.google.dev/t/antigravity-feature-proposal-automated-transcript-resilience/171215) de un transcript dañado tras una caída del sistema. Cubierto por AC35.

## Preguntas para Alejo
1. **¿Hacés la prueba de 10 minutos antes del código?** *Recomiendo que sí.* Sin ella se puede hacer igual, pero sin estado ni permisos.
2. **Si cerrás Antigravity con un permiso pendiente, ¿aceptás que el aviso pueda quedar hasta 4 horas?** *Recomiendo que sí:* peor es que un permiso real desaparezca a los 10 minutos.
3. **¿Alcanza con la app de escritorio?** *Recomiendo que sí:* de la terminal y el IDE no hay datos en esta PC.

## Revisions
- 2026-12-23: primera versión.
- 2026-12-24: aprobado. La parte B se adelanta sin estado, por decisión de la coordinación con delegación de Alejo. La prueba suma un paso: volver a abrir la app sin contestar.
