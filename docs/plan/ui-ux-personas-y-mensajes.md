# Encargo UI/UX: arreglos, personas en las islas y mensajes entre agentes

Escrito el 2026-12-23. Lo pidió Alejo. Rama `alejogaisser/UI/UX`. Contexto anterior: `docs/plan/tarea-unica.md` y ADR 0038 a 0040.

## Punto de partida
- `main` (c1c1d5a) no tiene el trabajo de «tarea única». Está en local y sin subir: PR 1 (tramos 1-4) termina en `c443602`; PR 2 (tramos 5-9) termina en `78e5c3e`.
- La app instalada en la PC de Alejo es `78e5c3e`. Respaldo de la anterior: `%LOCALAPPDATA%\Agent Office\agent-office.main-22dic.exe` y sus datos en `%LOCALAPPDATA%\agent-office-respaldo-2026-12-23`.
- `tarea-unica/consumo` = `78e5c3e` + estos encargos + 5 pruebas que hoy fallan a propósito, por los errores de la etapa 1.

## Etapa 1: arreglos (aprobada al pegar el prompt)
1. **«Ver quién consume» vacío.** `scan.rs:427` y `:480` vacían el ranking y los costos por modelo cuando la estimación es `Unavailable`, aunque el total exista. Excluir solo `Scanning`. `usage-panel.ts:175` no puede decir «no hay consumo» con un total mayor que 0. Prueba: `the_ranking_explains_the_total_when_the_percentage_is_unavailable`.
2. **«recién · 0 tokens».** `office.rs:790-798` (`hydrate_finished`) reparte 32 MiB del más nuevo al más viejo y saltea al que no entra, pero lo muestra. Repartir el mismo tope: los cortos toman lo que necesitan y los largos se dividen el resto. Mostrar (`office.rs:1127`) con el mismo orden con que se lee. Pruebas: `tests/shown_agents_read.rs` (2). Cambia una regla de `docs/plan.md` y dos pruebas de `tests/fase11.rs` (307 y 344): actualizarlas a la regla nueva, no borrarlas.
3. **Dato que falta.** Si un agente no se leyó, el cartel dice «sin leer», no «0 tokens · recién» (`view-models.ts:437-459`, marca `tokensPartial`).
4. **Recorrido.** Aparece solo si cambia la IA («Codex → Claude»); «Claude → Claude» no se muestra.
5. **Límite de Claude: no arreglar solo la estimación.** `scan.rs:139` y `:325` dan el historial por incompleto por líneas de más de 2 MiB sin consumo. Corregirlo daría un % engañoso: el techo sale de dos choques, y 26 de las últimas 56 ventanas lo superaron. Queda «no se puede estimar» hasta la prueba 6. Las 2 pruebas de `tests/quota_history.rs` sobre esto se marcan `#[ignore]` con el motivo.
6. **Prueba, sin implementar:** Claude Code le pasa a su status line `rate_limits.five_hour` y `seven_day` (`used_percentage`, `resets_at`). Comprobar en una carpeta de prueba si se ejecuta en los chats de Orca. No tocar el `~/.claude/settings.json` real; ya tiene una `statusLine`, que habría que conservar. Si sirve, mostrarle a Alejo el cambio y esperar su OK.

Cierre: tester y reviewer; security reviewer sobre lo que no volvió a mirar (`92134a3` y `d81a054`). Después, preguntarle a Alejo por push, PR y merge de PR 1 y PR 2, uno por uno.

Falta con Alejo en la app real antes del PR 2: relevo de Codex a Claude, lanzamiento por Orca, revisión visual, GPU y consumo.

## Etapa 2: personas y mensajes (el architect planifica; OK de Alejo antes de tocar la escena)
**Problema, en palabras de Alejo:** «que aparezca x5, x8 es malisimo, en un flujo 2d plano aparecen todos y esa es la gracia», sin «un quilombo de islas». «Tambien siento que falta intercomunicacion entre los agentes.»

**Decidido por Alejo:** personas en la isla, tantas como agentes desplegados. Una isla por rol, sin «xN».
- Propuesto: la que trabaja se mueve; la que terminó, se sienta.
- Propuesto: de lejos, un cartel por isla; de cerca, cada persona con su nombre, estado y modelo.
- A resolver: hoy el core solo lee los 8 terminados más nuevos por sesión. Cada persona necesita sus datos, también las anteriores.
- A resolver: qué pasa con muchas personas (20 o más) y su costo de dibujo.

**Mensajes.** Conteo real en dos chats: 38 lanzamientos, 26 mensajes de Main a agentes ya lanzados (`SendMessage`) y 0 de agente a agente. Hoy se dibujan el lanzamiento y el reporte; `SendMessage` solo cambia la actividad de Main (`reducer.rs:70`).
1. Paquete de Main a la persona cada vez que le vuelve a escribir.
2. Relevo «Test engineer → Engineer» cuando Main le escribe a uno después del reporte de otro. Es una deducción: va con otro trazo.
3. Más adelante: archivos compartidos (uno lee lo que otro escribió) y mensajes directos, si existen.
4. Nunca mostrar el texto de los mensajes ni inventar vínculos.

**Después, aparte:** un botón con un mapa 2D de todos los agentes.

## Preguntas abiertas para Alejo
1. Guardar en disco quién lanzó a cada agente, solo ids (recomendado: sí).
2. «Security» pasa a «Security reviewer» (recomendado: sí).
3. En 900×600, pasar la frase del permiso debajo de los botones (recomendado: sí).
4. Lugar propio para la isla de quien releva; hoy usa el del equipo de juegos.
5. Si el pedido avisado no se puede contestar en la app, hoy se abre otro de la misma tarea que sí.
6. Con una sola tarea, la flecha del proyecto muestra la rama o la carpeta.

## Reparto con la rama de IAs
Esta rama es dueña de `ui/src/scene/`, `view-models.ts`, `island-card.ts`, `task-place.ts`, `usage-panel.ts`, `office.rs`, `reducer.rs`, `story.rs` y `scan.rs`. ADR nuevos: 0041 a 0049.

## Entorno
- Navegador: `NODE_PATH=C:/dev/agent-office-b1-gpu/target/qa-b1-gpu/test-deps/node_modules` (carpeta de otro worktree: solo leer), con `TEST_CARD_GPU=1` y `TEST_EDGES_GPU=1`. Máximo dos grupos a la vez en toda la PC.
- Durante el arreglo, solo los casos tocados; la suite entera, una vez al final.
- `b2.cost` falla de forma intermitente, también en la versión anterior.
- Privacidad: nunca imprimir ni guardar en pruebas contenido real de transcripts.

<!-- software-team plan -->
# Desarrollo de la etapa 2: personas y mensajes

Plan del 2026-12-23. **Estado: aprobado por Alejo el 23/12** («sí a todo, y dejamos los carteles para esa etapa»). Falta su OK a [0046](../decisions/0046-permiso-a-la-vista.md). Decisiones: [0041](../decisions/0041-personas-en-las-islas.md) a [0047](../decisions/0047-nudo-propio-del-relevo.md). Parte de la etapa 1 integrada (`bbddd06`) y cuenta como hechos los tres arreglos de permisos en curso (`click-guard.ts`, `perm-card.ts`, `control.ts`, `chat.ts`).

**Respuestas de Alejo a las preguntas del encargo:** 1, guardar quién lanzó a cada agente: sí. 2, «Security reviewer»: sí. 3, la frase del permiso debajo de los botones: no, otra solución. 4, lugar propio para el relevo: sí. 5, se sigue abriendo otro pedido, y la pantalla lo aclara. 6, la flecha del proyecto con una sola tarea queda como está.

## Cómo se ve

**De lejos.** Una isla por rol y un cartel por isla, con una figurita por persona (`P` trabaja, `!` espera, `p` terminó):

```text
                                       +----------------------+
  +------------------+                 | Main                 |
  | Engineer         |                 | Claude · opus-5-5    |
  | P P p p p        |                 +----------------------+
  | 1 h 12 m · 412k  |                          /^\
  +------------------+      nudo            ___/___\___
      .-^^^^-.       ====== (  ) ========= |  ciudadela |
      '._||_.'            //                '-._____.-'
                         //
  +------------------+  //
  | Test engineer    | //
  | P p p            |//
  +------------------+
      .-^^^^-.
      '._||_.'
```

**De cerca** (la isla enfocada). Cada persona en su lugar; las etiquetas no se pisan y las que no entran salen al pasar el mouse:

```text
        +----------------------+
        | Arreglar la flecha   |
        | En ejecución · sonnet|        +-------------------+
        +----------------------+        | Revisar el cartel |
              \o/  <- se mueve          | Terminó · haiku   |
          ____/|_____                   +-------------------+
     ____|    casa   |____      _o     <- sentada, siempre en el mismo lugar
    /   _o    _o          \____|_\___
    \________________________________/
```

**Mensajes:**

```text
1. Lanza       Main ==ave, paquete dorado==> persona nueva       (hoy)
2. Reporta     persona ==ave, paquete violeta==> Main            (hoy; ahora también en la 2.ª ronda y las siguientes)
3. Reescribe   Main ==ave, paquete dorado==> esa persona, que se levanta y trabaja        (nuevo)
4. Relevo      Test engineer . . . . . . > Engineer              (nuevo; punteado, sin ave, «deducido»)
               solo si lo que Main escribió nombra datos del reporte del Test engineer
```

## Handoff

### Goal
Que en la isla de cada rol se vea una persona por agente lanzado, con su estado real, y que se vea cuándo Main le vuelve a escribir a una y cuándo el trabajo de una le llegó a otra.

### Why
Alejo: «que aparezca x5, x8 es malisimo, en un flujo 2d plano aparecen todos y esa es la gracia», sin «un quilombo de islas», y «siento que falta intercomunicacion entre los agentes».

### Context
Medido en los datos reales de esta PC, contando solo cantidades y nombres de campos.

| Dato | Resultado |
| --- | --- |
| Personas por isla | 224 islas de rol: 86 con más de 1, 15 con más de 6, 1 con más de 12 (tiene 44). Máximo 60 por sesión |
| Islas por sesión | Máximo 8 roles. Sin el tope aparecen 1 o 2 islas que hoy faltan, en 9 de 61 sesiones |
| Suelo caminable de hoy | Entran 3 a 12 personas según la receta: `walkableCells` elige una sola zona. **No alcanza** |
| Cualquier suelo o techo firme a la vista, cada 2 bloques | Entran 29 a 39. **Alcanza**, sin tocar la isla |
| Tamaño en pantalla a 1280×800 | Vista general: isla ≈ 110 px, persona ≈ 10×20 px. Isla enfocada: isla ≈ 350 px |
| Prototipo con 5, 12 y 30 personas | De cerca se distinguen. En la vista general casi no se ven: las tapan los árboles |
| Cálculo de 60 poses | 0,25 ms por cuadro, 18 cubos por persona (Node, sin las matrices). Estimado: 13 mil triángulos y ningún draw call más |
| Transcripts de agentes | p50 845 KB, máximo 54 MB, 1,3 GB en total: no se pueden leer todos enteros |
| Últimos 64 KB de 60 agentes | 3,8 MB, 72 ms (Python). Dan el modelo en 58 de 60 |
| Agentes que volvieron a trabajar | 168 de 525 (32 %), hasta 8 veces |
| `SendMessage` | 445 de Main y 6 de un agente a Main (el encargo contaba 0). Ninguno entre agentes. En 441 de 445, `to` es el id exacto. Ningún lanzamiento usa nombre: no hay nombres que resolver |

Lo que hoy lo impide:
- `Session::views` tiene a todos en `subs` y corta los terminados a `max_done_shown` (8). `codex.rs` hace lo mismo con `retain_agents`.
- `Done` es fijo en `reducer.rs::apply`. La etapa 1 lo corrigió solo para los «sin leer» (`resume_unread`). A uno leído le vuelven a escribir y sigue «Terminó», sin mover `last_activity_at`.
- `timeline_event` marca el reporte por lanzamiento (`mark_reported`): el segundo reporte no se dibuja ni se cuenta.
- `voxel-agents.ts` dibuja un personaje por isla, y ninguno en el detalle `far`.
- `placeLabels` compara cada cartel con los otros y con los paneles, nunca con las islas. Reproducido con Claude y dos Codex lanzados: a 900×600 un cartel cubre la isla vecina; a 1920×1080 otro se oculta con más de media isla a la vista.
- Las islas lanzadas por Orca van al nudo general, una al lado de la otra: unos 100 px por isla contra 171 px por cartel.
- El diálogo de permiso a 900×600 mide 168 px y necesita 344.
- Al abrir se leen los últimos 8 MiB del transcript principal: 1 de los 4 lanzamientos reales por Orca ya quedó afuera.

### Constraints
- Nunca el texto de un mensaje, en ningún lado. El campo `summary` de `SendMessage` también es texto del mensaje.
- Ningún vínculo inventado: sin destinatario comprobado no hay paquete; sin evidencia no hay relevo.
- La UI pregunta a la lista `informs`, nunca por el nombre de la herramienta (ADR 0039).
- La cadencia no cambia (ADR 0032): las personas no piden cuadros propios en reposo.
- Sin dependencias nuevas. Pruebas solo con datos inventados.
- **Archivos compartidos con la rama LLMs.** Solo los toca el tramo 1, con aviso previo:
  - `crates/office-core/src/codex.rs`: **hoy lo tiene tomado la rama LLMs; hace falta un turno corto.** Son dos líneas: `round_started_at: None` donde arma `AgentView`, y `PEOPLE_MAX` en vez de `cfg.max_done_shown` en `retain_agents`.
  - `crates/office-core/src/model.rs`: `AgentView.round_started_at: Option<i64>`, omitido si es `None`.
  - `ui/src/types.ts`: `roundStartedAt?: number` en `AgentView` y el caso `messaged` en `StoryKind`.
  - `crates/office-core/src/lib.rs`, `codex/project.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/worker.rs` y `docs/lessons-learned.md`: **no se tocan**. Los módulos nuevos van como submódulos de `story.rs` y `office.rs`, y la carpeta de `launches.json` sale de la ruta que `set_dismissals` ya recibe.
- El tramo 2 toca `line.rs`, sin dueño en el reparto, y agrega a `launch.rs`, de la rama LLMs, solo cómo escribir y volver a leer una marca. Los dos con aviso.

### Files to touch
Los de «Slices», más sus pruebas.

### Out of scope
- El botón con el mapa 2D, los archivos compartidos entre agentes y los mensajes directos entre agentes.
- Mensajes de Codex y de Orca: sus lectores no los informan.
- Relevos en lanzamientos (ADR 0043).
- La flecha del proyecto con una sola tarea: queda como está.
- Los paneles y las flechas de los bordes que tapan islas: 0044 es sobre los carteles.
- Recordar los lugares al cerrar la app: se recalculan en el mismo orden.

### Acceptance criteria
| ID | Condición | Cómo se comprueba | Resultado esperado |
| --- | --- | --- | --- |
| AC1 | Todo agente de la sesión llega a la UI, hasta 200 | Prueba nueva con 60 agentes inventados, 44 de un rol | 60 `AgentView` más Main; `archivedDone` 0. Con 201 llegan 200, todos los activos incluidos, y `archivedDone` 1 |
| AC2 | Abrir una sesión no lee más transcripts enteros que hoy | La misma prueba, contando bytes leídos | A lo sumo el tope de la etapa 1, más 80 KB por cada «sin leer» |
| AC3 | Un «sin leer» tiene rol, título, estado, inicio y modelo si está en sus últimos 64 KB; sus tokens siguen parciales | `shown_agents_read.rs` | Modelo presente, `tokens.partial` verdadero, y «sin leer» en la ficha |
| AC4 | Un agente terminado, leído o no, que recibe un mensaje y responde pasa a trabajando; al terminar vuelve a «Terminó» | Prueba con dos rondas, en vivo y al abrir | `activity` deja `done` con la primera línea de respuesta; `last_activity_at` avanza; `started_at` no cambia; `round_started_at` es la hora del mensaje |
| AC5 | Ni una línea final suelta, ni el resultado del primer lanzamiento, ni un mensaje sin respuesta cambian el estado | Tres pruebas | Un terminado sigue `done`; uno retomado no se corta por el resultado viejo |
| AC6 | Cada ronda da un solo reporte | Prueba de tres rondas, lanzada en primer plano y otra en segundo plano | 3 `handback` y 3 `ReportEvent` por agente; `workedMs` de cada ronda sin el hueco |
| AC7 | El tiempo del rol suma las rondas y no los huecos | Prueba: 10 min, hueco de 3 h, 5 min | 15 min al terminar; durante la 2.ª ronda, 10 min más lo que lleva |
| AC8 | «Terminó» no avisa mientras trabaja un retomado, y avisa una vez cuando vuelve | Casos nuevos en `waiting.rs` y `notify.rs`; pasan `waiting_s2.rs` y `wait_grace_s14.rs` | Ningún aviso durante la ronda; uno al final. Un retomado que quedó «pensando» pasa a «Inactivo» a los 5 min, como hoy, y deja de frenar el aviso |
| AC9 | Un `SendMessage` sin error da un `messaged` con el destinatario comprobado | Pruebas: `to` válido; `to` ajeno con `resumedAgentId`; `to` ajeno solo; con error; de agente a Main | 1, 1, 0, 0 y 1 eventos |
| AC10 | Abrir la app no repite paquetes viejos; quedan en la historia | Prueba del core y caso de `test-scene.mjs` | 0 `messaged` en el primer delta; están en `get_story`; 0 aves al cargar |
| AC11 | El relevo sigue la regla de 0043 | Pruebas: 3 datos; 2 datos; reporte de un turno anterior; datos que B ya tenía; dos reporteros | 1, 0, 0, 0 y 2 orígenes |
| AC12 | Ningún texto de mensajes o reportes, ni sus huellas, sale por los datos nuevos | Prueba con una frase centinela en `message`, `summary` y el reporte, buscada en el snapshot, los deltas, la historia y el registro de uso | En los campos y eventos nuevos, 0 apariciones; en el resto, las mismas que antes del cambio |
| AC13 | Ningún cartel ni ficha dice «xN» | `test-world.mjs` y `test-card.mjs` con 1, 2 y 44 agentes | El título es el nombre; el cartel lleva una figurita por persona hasta 24, y después «y N más» |
| AC14 | Una persona no cambia de lugar | Prueba pura y caso de navegador: llegan 5, termina una, se retoma otra, llegan 3 | El lugar de cada id es el mismo. Al recargar con los mismos agentes, también |
| AC15 | Dos personas no se superponen | Prueba pura en las 7 recetas de rol, con todos los lugares llenos y 60 s simulados | Distancia mínima de 1 bloque entre centros; toda posición tiene suelo firme |
| AC16 | La que trabaja se mueve; la que termina llega a su lugar sin saltar y se sienta; la que espera muestra «!» | `test-motion.mjs` y `test-ambient.mjs` | Se desplaza 1 bloque o más en 5 s si su zona lo permite; ningún salto mayor de 1 bloque entre pasos de reloj |
| AC17 | Con 30 personas, se ven todas en la isla y en la ficha | Caso de navegador con 30 en un rol | 30 cuerpos, 24 figuritas y «y 6 más», 30 filas con desplazamiento |
| AC18 | Las personas no mueven las islas | Comparar la distribución con 1 y con 30 personas | Mismos centros y puentes; ninguna distribución recalculada |
| AC19 | Clic en una persona abre la ficha con ella marcada; de lejos, clic en la isla como hoy | `test-card.mjs` | `onPick(isla, persona)` si mide 24 px o más de alto; si no, `onPick(isla, null)`. Todo se puede hacer también con teclado desde la ficha |
| AC20 | El paquete de un mensaje llega a esa persona, y el relevo se distingue | Caso de navegador con los datos de prueba | El ave termina en el lugar de la persona; el relevo es punteado, sin ave, y el chat dice «deducido» |
| AC21 | Codex, sin mensajes informados, muestra sus personas y ningún paquete inventado | `codex.rs` y `test-codex-view.mjs` | Una persona por agente; 0 paquetes `message`; la ficha dice «Codex no informa los mensajes entre agentes» |
| AC22 | El costo en reposo casi no cambia | Una vez, al final, con la PC libre: 6 islas con 1 y con 10 personas cada una, contra la versión anterior | Hasta 3 puntos más de GPU que la anterior (Alejo, 23/12; el plan original decía 1,5), la misma cadencia y ningún draw call más. Medido el 23/12, `705f442` contra `5dc92b7`, medianas de tres corridas en reposo, con la app instalada abierta: con 1 persona, de 11,6 % a 13,4 % (+1,8); con 10, de 10,7 % a 13,3 % (+2,5); 12 cuadros/s y los mismos draw calls. Cumple. El 24/12 se buscó la causa alternando condiciones en una misma ejecución, con 10 por isla (medianas): normal 12 %, sin la línea del cartel 12 %, sin carteles 13 %, sin personas 12 %. Nada la baja, y la misma versión varió sola entre 8,5 y 14 %: la diferencia puede ser variación de la placa, sin demostrar (el método no distingue menos de 1 o 2 puntos). No se tocó código |
| AC23 | Alejo aprobó capturas reales de lejos y de cerca, a 900×600, 1280×800 y 1920×1080, de día y al atardecer, con 5, 12 y 30 personas y con su caso de tres carteles | Capturas del tramo 5 | OK de Alejo antes del PR |
| AC24 | Los carteles no se tapan entre sí ni tapan islas ni paneles | Datos de prueba `&tarea=lanzados` (Claude y dos Codex lanzados por Orca) y `equipos`, a 900×600 y 1920×1080, en la vista general y girando 360° cada 15° | 0 px entre carteles y con paneles; cada cartel cubre hasta 2 % de la silueta de otra isla y hasta 10 % de la propia. En `lanzados`, vista general, los tres carteles se ven, al menos en corto |
| AC25 | Cuando no hay lugar, ceden en el orden de 0044 | Prueba pura con 12 islas en 900×600 | Completo → corto → marca → oculto; ninguna terminada conserva más que una que trabaja y compite por el mismo lugar; Main, la elegida y la que pide algo no bajan de corto |
| AC26 | Una isla con el 30 % o más de su silueta a la vista tiene cartel o marca, y el cartel no salta sin motivo | Prueba pura y caso de navegador al girar | Cambia de lado solo si su lugar anterior dejó de servir. Ubicar 12 islas y 12 etiquetas: hasta 1 ms más que hoy en p95, en la misma PC |
| AC27 | Un lanzamiento guardado sobrevive a cerrar la app aunque ya no se lea en el transcript | Pruebas: lanzamiento por Orca antes de los últimos 8 MiB, y agente lanzado por otro agente que no se leyó | Al reabrir, cada uno cuelga de quien lo lanzó. Sin el archivo, como hoy |
| AC28 | `launches.json` tiene solo ids y horas, respeta sus límites y nunca rompe la app | Pruebas: archivo cortado, de otra versión, de 2 MiB, con ids inválidos, con un ciclo, enlace simbólico, sin permiso de escritura; 201 sesiones; 31 días; centinela en títulos y rutas | Se lee como vacío o sin la entrada mala; la app abre igual; 200 sesiones; 0 entradas viejas; 0 apariciones |
| AC29 | Un archivo tocado a mano no puede meter una sesión en una tarea ajena | Prueba: lanzamiento inventado con una marca que ningún primer mensaje trae, y otro que contradice al transcript | Ningún vínculo nuevo; gana el transcript |
| AC30 | `software-security-reviewer` se llama «Security reviewer» en toda la app | `tests/roles.rs` y `test-world.mjs` | Mismo nombre en core y UI; color, equipo e isla sin cambios |
| AC31 | A 900×600, con un comando de una línea y otro permiso en espera, se ven sin desplazar la frase, el comando, el aviso y los tres botones, en ese orden | Navegador, `&tarea=permisos` | Todos dentro de la caja del diálogo; el orden del DOM y del teclado no cambia |
| AC32 | No se puede aprobar lo que no se mostró | Navegador a 900×600 y 1280×800: comando de 40 líneas y edición larga, con mouse y con teclado; un pedido nuevo que reemplaza a otro | «Aprobar» inactivo hasta llegar al final; «Rechazar» y «Decidir en Claude» activos; el pedido nuevo empieza sin leer; un redibujo del mismo pedido conserva lo leído |
| AC33 | Al tocar un aviso que no se contesta en la app, se abre otro de la misma tarea y se aclara | Navegador, con uno solo de lectura y otro contestable | Primera línea: «Este es otro pedido de la misma tarea. El del aviso se contesta en Claude.» Desaparece con ese pedido. Si no hay otro, se muestra el del aviso, sin esa línea |
| AC34 | Quien releva tiene su nudo | `test-place.mjs` y `test-scene.mjs`, con y sin agentes de juegos | Sin juegos: mismas posiciones que hoy. Con juegos: dos nudos, ningún agente de juegos en el del relevo, 0 puentes cruzados al abrir |

## Diseño

### Una persona retomada (el dato central)
Hoy «Terminó» es el fin del agente. Pasa a ser el fin de una **ronda** (ADR 0042).

1. Al agente terminado le llega un mensaje (`UserPrompt` en su transcript). Se anota la hora, sin cambiar nada más.
2. Con su primera línea de respuesta empieza la ronda: `round_started_at` = hora del mensaje, estado «pensando», y sigue la lectura normal.
3. Al cerrar, su tiempo se suma a `worked_ms` y se emite el reporte de esa ronda.

La etapa 1 ya hace esto para los «sin leer» (`resume_unread`, `shows_work`, `Sub.since`). Se extiende a los leídos y queda una sola vía. Con un leído hay una condición más: que haya llegado un mensaje después del final. Sin ella lo despertaría la cola del cierre, que son 81 líneas reales. Los tiempos «leído en parte» de la etapa 1 no cambian: lo no leído sigue sin contar.

| Qué | Hoy | Queda |
| --- | --- | --- |
| Aviso de «Terminó» | Puede salir mientras el retomado trabaja | Espera a que vuelva (`subs_blocking` ya lo hace si el estado es correcto) |
| Paquete y chat de regreso | Solo el primero | Uno por ronda. La clave de `mark_reported` es lanzamiento + ronda. Desde la 2.ª, el `Handback` vale aunque el lanzamiento haya sido en primer plano |
| `workedMs` del reporte | Desde el inicio del agente | Desde el inicio de la ronda |
| Tiempo del rol | `last_activity_at − started_at`, solo la primera ronda | Suma de rondas. **Los tiempos de roles retomados suben**; es la corrección, y va en el reporte final |
| Tiempo abierto en la UI | `now − startedAt` | `now − (roundStartedAt ?? startedAt)` en `view-models.ts`; sin esto contaría el hueco |
| Lista de pasos por agentes | El paso queda hecho | Vuelve a abrirse mientras trabaja |
| Orden y lugar | `resume_at` mueve `started_at` | `started_at` no se mueve |

Trampas que el engineer tiene que cuidar:
- `resolve` vuelve a marcar `done` mientras el lanzamiento esté en `results`: al empezar la 2.ª ronda, sacarlo.
- `started_at` decide el lugar. Si la lectura empezó a mitad del archivo, usar el inicio barato (`cheap_start`), no el primer evento leído.
- En `diff`, el `Handoff::Return` y el `ReportEvent` de una misma ronda siguen unidos por `REPORT_DEDUPE_MS` en la UI.

### Datos de cada persona
| Dato | De dónde | Costo |
| --- | --- | --- |
| Rol, título, quién lo lanzó | `.meta.json`, ya en memoria | Ninguno |
| Estado e inicio | Fecha del archivo y primera línea, ya en memoria | Ninguno |
| Modelo | Últimos 64 KB, solo para los «sin leer» y solo en sesiones que quedan | Bajo |
| Tokens y skills | Transcript entero, con el tope y el reparto de la etapa 1 | Alto: solo los 8 más nuevos |

### Contratos (tramo 1)
```rust
// story.rs — ids solamente
Messaged { from_agent_id: String, to_agent_id: String, after_agent_ids: Vec<String> } // 0 a 3, deducidos
// model.rs — inicio de la ronda en curso o de la última; None si es la primera
pub round_started_at: Option<i64>,
```
```ts
// view-models.ts
export interface PersonModel {
  id: string;            // id del agente, con el prefijo de sesión de task-place.ts; nunca se muestra
  mark: Mark; statusText: string;
  name: string;          // calledName, ya saneado
  title: string | null;  // el título que le dio su sesión, lo que distingue a dos del mismo rol
  model: string | null;  // null: «sin dato de modelo»
  startedAt: number;
}
// IslandModel.people: PersonModel[] — por (startedAt, id). Main: una. Nudo: ninguna.
// WaitDialog suma notice?: string — la primera línea del diálogo (0046); la pone main.ts
// world-api.ts
// RelayEvent.kind suma "message" | "relay"; suma fromPersonId?, toPersonId?: string
onPick(cb: (islandId: string, personId: string | null) => void): void;
// island-card.ts: abrir la ficha acepta personId | null y marca esa fila
```
`people` queda fuera de `worldSignature`.

### Escena
- **Lugares.** Una lista ordenada por receta, calculada una vez al arrancar: primero suelo abierto cerca del frente, después el resto, repartidos (separación 4, luego 3, luego 2). Los que caen en `walkableCells` van antes, así las primeras personas pueden caminar. Una persona nueva toma el primer lugar libre. El que deja un agente borrado no se reusa.
- **Más personas que lugares** (1 isla de 224): se usa cualquier tope libre de la isla (41 a 63). Si tampoco alcanza, la persona está en el cartel y en la ficha, y la ficha dice cuántas no entraron.
- **Movimiento.** Cada lugar tiene una zona propia que no toca la de otro; la que trabaja va y viene ahí. Si su zona es de un bloque (un techo), trabaja en el lugar, con los brazos. Si está sola en la isla, hace el recorrido de hoy, y vuelve a su lugar caminando cuando llega otra.
- **Sentada, no dormida.** Acostada ocupa 4 bloques. La terminada se sienta quieta, sin «!» ni «z».
- **Dibujo.** Se conserva el `InstancedMesh` único, ahora en todos los niveles de detalle. Guardar matrices no hace falta: la isla flota y el cálculo es barato.
- **Carteles y etiquetas.** Un solo repartidor, puro y aparte (`voxel-labels.ts`), en este orden: paneles, carteles, etiquetas. Recibe la silueta de cada isla (de unos pocos puntos extremos por receta, calculados al arrancar) y devuelve lugar y nivel. Reglas en 0044. Las figuritas van en el renglón del nombre si entran; si no, en uno propio. Las etiquetas salen solo en la isla enfocada y hasta 12: la elegida o bajo el mouse, las que trabajan, las que esperan y las últimas en terminar.
- **Relevo.** `RELAY_TEAM` pasa a `"relevo"` (tramo 3) y `voxel-layout.ts` le da dirección (tramo 4). Cuidado: `reservedSpots` y `rivals` miran las direcciones conocidas; sumar una más movería agentes en mundos sin relevo, y ahí no puede cambiar nada.
- **Mensajes.** `message` reusa el ave y la cola de `spawn`, sin construir isla, y termina en la persona. `relay` son cubos chicos que recorren los puentes por los nudos; entre dos personas de la misma isla, un arco corto. Nunca se dibuja un puente nuevo.

### Ficha y chat
- La ficha lista a todas, con desplazamiento: trabajando, esperando, terminadas (más nuevas primero). Encabezado en palabras: «12 agentes: 2 trabajan, 10 terminaron».
- Chat: «Main le volvió a escribir a Engineer (Arreglar la flecha).» y, si hay relevo, «Le llegó el reporte de Test engineer (deducido).».

### Permiso
Prototipo a 900×600: con los botones fijos al pie (`position: sticky`), sin retrato y con 32 % del alto, entra todo lo de AC31.

```text
+--------------------------------------------------+
| Claude · ahora · Engineer                        |
| Pido paso para usar Bash.                        |  <- la frase, antes que nada
| [ npm run build                                ] |
| Hay 1 permiso más esperando en esta sesión: ...  |
|--------------------------------------------------|
| [Aprobar] [Rechazar] [Decidir en Claude]         |  <- fijos
+--------------------------------------------------+
   Si queda texto debajo: [Aprobar] inactivo + «Bajá hasta el final para aprobar»
```

- «Ver detalle» usa la misma clase `.wrow` que los botones: si se fija también, tapa a «Aprobar». Pasó en el prototipo.
- En el diálogo, los bloques de texto no tienen desplazamiento propio: hay uno solo, y «el final» es uno.
- Lo leído se recuerda por `holdId`. La cuenta regresiva y «Ver detalle» no cuentan como texto por leer.
- La línea «Este es otro pedido…» va arriba de quién pide y forma parte de lo que lee un lector de pantalla. `main.ts` la pone si el pedido abierto no es el del aviso.

### Lanzamientos en disco
```json
{"v":1,"sessions":{"<id de sesión>":{"at":1766500000000,
  "orca":[["<marca>","<agente que lanzó>","<id de llamada>"]],
  "parents":{"<agente>":"<agente que lo lanzó>"}}}}
```
- Dueño: `office.rs`, con el submódulo `office/launchers.rs`. Al sumar una sesión se cargan sus lanzamientos antes de leer el transcript; releerlos no los duplica.
- Se escribe solo si hubo un lanzamiento nuevo, una vez por lectura, con archivo temporal y renombre, como `dismissed.json`. `office-dump` nunca escribe.
- Se guarda solo lo comprobado: nunca un `parent_known` falso ni uno ambiguo. Los agentes de profundidad 1 no hacen falta: su `.meta.json` ya dice que los lanzó Main.
- Borrado: 30 días desde el último cambio de la sesión, y las más viejas al pasar de 200. Se puede borrar a mano sin romper nada. «Dar por terminada» no lo borra, porque la tarea puede volver.
- Al leer: hasta 1 MiB, sin seguir enlaces, e ids de hasta 200 letras, números y `-_.:`. Una versión más nueva se lee como vacía y no se pisa.

### Otras herramientas
| Fuente | Personas | Mensajes |
| --- | --- | --- |
| Claude | Todas | Lanzamiento, reporte, mensaje y relevo |
| Codex | Todas (cambia el mismo tope en `codex.rs`) | Ninguno; la ficha lo dice |
| Sesión lanzada por Orca | Sigue siendo su propia isla, con su persona principal | Ninguno; no se deduce |
| Una IA futura | Si informa `subagents` | Si informa `story` y emite `messaged`. La rama LLMs no necesita nada más |

## Slices
| Tramo | Archivos propios | Depende de | Dificultad |
| --- | --- | --- | --- |
| 1. Contrato | **`model.rs`, `types.ts` y dos líneas de `codex.rs` (compartidos)**; el caso nuevo en `story.rs`; `AgentView` en `reducer.rs`; `PEOPLE_MAX` en `config.rs`; `roles.rs` y el nombre «Security reviewer» en los dos lados; `world-api.ts`; tipos y texto de chat en `view-models.ts`; las reglas `.voxel-label*` pasan de `styles.css` a `scene/labels.css`; `dev/fixture.ts` con `&personas=N`, `&mensajes=1`, `&tarea=lanzados` y un permiso solo de lectura | Turno de `codex.rs` y arreglos de permisos integrados | Normal, corto |
| 2. Core | `office.rs`, `office/launchers.rs` (nuevo), `reducer.rs`, `story.rs`, `story/relay.rs` (nuevo), `line.rs`, `launch.rs` (con aviso), `dismiss.rs`, `timeline.rs`, `config.rs` y `crates/office-core/tests/` | 1 | **Difícil**: estados, avisos, datos externos y un archivo nuevo |
| 3. Cartel, ficha y permiso | `view-models.ts`, `island-card.ts`, `task-place.ts`, `story-feed.ts`, `styles.css`; `chat.ts`, `control.ts`, `perm-card.ts`, `panel.ts`, `scene/hud-chat.css`; `test-world.mjs`, `test-card.mjs`, `test-place.mjs`, `test-chat.mjs` | 1 | Normal |
| 4. Escena | `ui/src/scene/` salvo `hud-chat.css` (con `voxel-people.ts` y `voxel-labels.ts` nuevos), `test-motion.mjs`, `test-ambient.mjs`, `test-scene.mjs` | 1 | **Difícil**: movimiento, carteles y costo |
| 5. Unión | `ui/src/main.ts` (historia → paquetes, clic → ficha, línea de «otro pedido»), `test-codex-view.mjs`, capturas y lo que falle al juntar | 2, 3 y 4 | Normal |

Dónde va cada punto nuevo: carteles, tramo 4 (datos en el 1); lanzamientos en disco, tramo 2; «Security reviewer», tramo 1; permiso, tramo 3; «otro pedido», tramo 3 lo dibuja y el 5 lo pone; relevo, tramo 3 el nombre y tramo 4 el lugar. AC33 y AC34 se cierran en el 5, con todo junto.

Los tramos 2, 3 y 4 van en paralelo, cada uno en su worktree: no comparten archivos. El 1 se integra antes, y con él se liberan los archivos compartidos. En el 4, primero los carteles, después las personas y al final los mensajes. En el 3, primero el permiso, que se puede mostrar solo. Si hay que mostrar algo antes, 1 + 2 + 3 ya sacan el «xN» y corrigen a los retomados.

Pruebas que cambian de regla (actualizarlas, no borrarlas): las que esperan `max_done_shown` como tope de lo visible en `fase11.rs`, `qa_s20_edge.rs`, `shown_agents_read.rs` y `tasks.rs`; las que esperan «x2» o «x4» en `test-world.mjs`; las que esperan que no haya personajes de lejos y que la terminada duerma en `test-ambient.mjs`; el nudo compartido con juegos en `test-place.mjs`; «Security» en `tests/roles.rs` y `test-world.mjs`.

Cierre: tester nivel completo, reviewer y **security reviewer** sobre el tramo 2 (lee más datos externos, compara texto en memoria y guarda un archivo) y sobre el permiso del tramo 3.

Turnos de PC: una compilación completa al cerrar el tramo 2; los grupos `test-ambient`, `test-card`, `test-place` y `test-scene` al cerrar el 3, el 4 y el 5; y la medición de AC22, una vez.

## Riesgos
| Riesgo | Qué se hace |
| --- | --- |
| Un retomado que nunca cierra frena «Terminó» | Se despierta solo si responde, y «pensando» pasa a «Inactivo» a los 5 min (AC8). Si se corta en medio de una herramienta, sigue «trabajando» sin plazo: es el límite que ya tiene un agente en su primera ronda (`tick`), ahora en más casos. El `.meta.json` trae `stoppedByUser` (8 de 525): el tramo 2 lo usa para cerrar la ronda |
| Con muchas personas, los cuerpos se pierden entre árboles | El cartel las muestra siempre. Si las capturas de AC23 no convencen, primero se cambia el orden de los lugares, no el tamaño |
| Relevo equivocado: hasta cerca de 1 de cada 10 candidatos falsos pasaría la regla | Punteado y «deducido». No hay forma de comprobarlo contra una verdad: 0043 mide indicios |
| Con muchas islas en 900×600, varias quedan solo con la marca | Es lo que cede (0044); el dato sigue al pasar el mouse y en la ficha. Se mira en AC23 |
| «Aprobar» inactivo molesta en pedidos largos | Pasa solo si el texto no entra, y hoy también hay que bajar para llegar al botón |
| Con relevo y juegos a la vez, uno queda en parte detrás de la ciudadela | Solo cuando coinciden; el cartel lo señala |
| Cambia la forma de `SendMessage` en una versión futura | Sin destinatario comprobado no se dibuja; nada más depende de eso |
| Más datos por sesión hacia la UI | Estimado: unos 40 KB con 60 agentes, solo al abrir; después viaja lo que cambia. Se mide en el tramo 2 |

## Falta medir
GPU en reposo con muchas personas (AC22), costo real de las matrices en el navegador, tamaño del snapshot con 60 agentes y lectura de 64 KB en Rust. Las cifras marcadas «estimado» son cálculo, no medición.

## Revisions
- 2026-12-23: primera versión. Incluye el aviso del coder de Rust sobre `Done` fijo en `reducer.rs`, confirmado con una sesión inventada.
- 2026-12-23 (2): Alejo aprobó el plan. 0041 a 0043 pasan a aceptados. Se suman AC24 a AC34 y los ADR 0044 a 0047: carteles que no tapan, lanzamientos en disco, «Security reviewer», permiso con botones a la vista, «otro pedido» y nudo del relevo. Cambia AC23 (1920×1080 y el caso de tres carteles). El tramo 1 suma dos líneas de `codex.rs`, que salen del tramo 2; el 3 suma el permiso; el 2, `launch.rs` y `dismiss.rs`. La regla de despertar se apoya en la que ya integró la etapa 1. AC1 a AC22 no cambian.
