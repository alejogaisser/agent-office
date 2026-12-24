<!-- software-team plan -->
# Etapa 3: las IA nuevas en las islas, empezando por OpenCode

Fecha: 24/12/2026 · Estado: aprobado por la coordinación el 24/12, con lo que Alejo delegó esa noche · Rama: `alejogaisser/etapa3`

## Resumen para Alejo

**Falta menos de lo que parecía.** OpenCode ya tiene su isla, sus personas, la ficha, los tokens, el modelo y su lugar en la tarea junto a Claude y Codex. No hay que dibujar nada nuevo. Faltan unas conexiones y corregir dos textos que engañan.

```
ANTES                                      DESPUÉS
[OpenCode]            [Explore]            [OpenCode] ~~~ ave ~~~> [Explore]
 En ejecución          aparece de golpe     En ejecución            se construye al llegar el ave
 Contexto: nada                             Contexto 84k   <~~ paquete ~~  Terminó

Ficha: qwen3:8b en uso                     Ficha: qwen3:8b en uso · lo sirve ollama
Agente propio: «General (rol externo)»     Agente propio: «General»
Subagente cortado: «Terminó»               Subagente cortado: «Inactivo», sin paquete
```

**Qué ves hoy:** quién trabaja, con qué modelo, cuántos tokens lleva, quién lanzó a cada uno y si terminó.

**Qué vas a ver además:** el ave cuando OpenCode lanza un subagente y el paquete cuando vuelve; quién sirve el modelo, para distinguir uno de tu PC de uno de afuera; y cuánto contexto lleva la charla.

**Qué no se va a ver, y por qué:**

| No se ve | Por qué |
|---|---|
| Que OpenCode espera un permiso o una respuesta | Lo guarda solo en su memoria. Mientras espera dice «En ejecución» y a los 10 minutos «Inactivo» (pregunta 2) |
| Mensajes entre agentes | No los informa |
| Porcentaje de contexto | No guarda el límite del modelo. Se ve el número, sin barra |
| Título de cada subagente | Está en un campo con texto privado que la app tiene prohibido leer |
| Skills, etapas e historial | Skills: no las informa. Etapas e historial: quedan para después (ver «Fuera de alcance») |

**Antigravity** entra con las mismas piezas. Al principio va a decir «Sin dato de estado» y no va a tener aves ni subagentes, porque todavía no se comprobó cómo escribe mientras trabaja.

### Preguntas para Alejo

1. **¿Ponemos también las aves y los paquetes en Codex?** Hoy tampoco los tiene. Recomiendo que sí, después de que los veas en OpenCode: es quitar una línea. Si decís que no, Codex queda igual que hoy.
2. **¿Sumamos en la ficha «OpenCode no informa si espera un permiso o una respuesta»?** Recomiendo que sí: hoy «En ejecución» puede engañar. Codex tampoco lo informa, así que su ficha también cambiaría. Si decís que no, el límite queda solo en este documento.
3. **¿Autorizás otra charla inventada con OpenCode real?** Sería con un modelo de tu PC, en una carpeta de prueba: dos subagentes a la vez, uno cortado y uno que termina. Recomiendo que sí. Si decís que no, las aves y los paquetes quedan probados solo con datos inventados, y según la decisión 0053 no se aprueban.

## Handoff

### Goal

Que una sesión de OpenCode muestre en la isla todo lo que sus datos permiten, con las piezas que ya existen, y que Antigravity reciba lo mismo sin código propio en la pantalla.

### Why

El lector y la pantalla se hicieron en ramas distintas. Parte de lo que el lector ya sabe se pierde en el camino, y algunos textos afirman cosas que no son.

### Context

**Dónde se pierde cada dato** (código en `3a31c58`)

| Hallazgo | Causa | Dónde |
|---|---|---|
| Sin aves ni paquetes. **A Codex le pasa lo mismo** | `diff` nunca llena `handoffs`. Claude sí, con la misma clase de evidencia | `src-tauri/src/worker/host.rs:305-346`; `crates/office-core/src/office.rs:1690-1756` |
| La isla nueva aparece hecha, sin construirse | La escena la construye solo con un `spawn` | `ui/src/scene/index.ts:1849` |
| No dice quién sirve el modelo | `modelVia` llega a la pantalla y nadie lo usa | `readers/opencode.rs:601`; `ui/src/types.ts:51` |
| No hay «Contexto» en la esquina | El lector lo calcula por agente y no lo publica por sesión | `readers/opencode.rs:550-558`; `readers.rs:134` |
| «General (rol externo)» | `general` es un agente propio de OpenCode, pero el nombre coincide con uno nuestro | `roles.rs:150-175` |
| Un subagente cortado o con error dice «Terminó» | `finished()` acepta cualquier final | `readers/opencode.rs:587-613` |
| Si falta la sesión principal, Main dice «En espera» con «!» | El Main de relleno nace en `Waiting` | `readers.rs:346-348`. **Ya está corregido, sin commit, en la rama LLMs:** no se hace acá |

Ya funciona y no se planifica: isla propia en su tarea, personas, cartel con herramienta y modelo, estados, tokens y sus faltantes, quién lanzó a cada uno, recorrido entre IA y «Dar por terminada».

**Dato por dato.** Prueba: **real** = visto con OpenCode de verdad; **esquema** = solo en su código o en una base inventada; **no existe** = no lo informa.

| Dato | Claude | Codex | OpenCode hoy | OpenCode después | Prueba en OpenCode | Antigravity (lugar) |
|---|---|---|---|---|---|---|
| Isla y personas | Sí | Sí | Sí | Igual | Real | Main solo; subagentes cuando los informe |
| Estado | Sí | Sí | Sí | Igual | Real: trabajando, con `bash`, terminada, cortada de golpe a los 601 s | «Sin dato de estado» |
| Quién lanzó a cada uno | Sí | Sí | Sí | Igual | Real | Cuando informe `subagents` |
| Ave de lanzamiento | Sí | No | No | **Sí** | El vínculo es real; el momento, esquema | Sola, cuando informe estado y subagentes |
| Paquete de regreso | Sí | No | No | **Sí** | Que la charla termina es real; que el subagente quede en «Terminó» no está anotado | Igual que arriba |
| Subagente cortado o con error | No cambia | No cambia | Dice «Terminó» | **«Inactivo»** | Esquema (`error.name`) | No aplica todavía |
| Tokens | Sí | Sí | Sí | Igual | Real | Sí |
| Contexto de la charla | Con límite y barra | Número | No | **Número** | Real (`tokens.*` del último mensaje) | El lector decide si lo publica |
| Modelo | Sí | Sí | Sí | Igual | Real, con cambio en la misma charla | Sí |
| Quién sirve el modelo | No aplica | Llega, no se muestra | Llega, no se muestra | **En la ficha** | Real (`providerID`) | Si informa `modelVia` |
| Nombre del subagente `general` | «General» | No aplica | «General (rol externo)» | **«General»** | Esquema | No aplica |
| Título del subagente | Sí | Sí | No | No | Existe, pero es texto privado | No |
| Etapas | Sí | No | No | No | Esquema: la tabla `todo` real está vacía | No |
| Historial y mensajes | Sí | No | «OpenCode no informa historial» | Igual | Mensajes: no existe. Historial: se podría deducir de las horas | No |
| Permisos y preguntas | Sí | No | No | No (nota si la pregunta 2 es sí) | No existe en disco | No |
| Skills y definición de agentes | Sí | No | Lo dice | Igual | No existe | Lo dice |

**Estado × lo que se lee en pantalla.** Los textos de hoy se comprobaron con `worldModel` e `islandCard` sobre sesiones con la forma del lector, salvo «Pausa» y el cierre de una charla cortada, que se leyeron en el código. **Negrita** = cambia.

| Situación | Signo | Estado | Tokens en el cartel | Ficha |
|---|---|---|---|---|
| Trabajando | ● | En ejecución | 2k tokens | «qwen3:8b en uso **· lo sirve ollama**» |
| Main recién terminado | ○ | En espera; la sesión, «Pausa» | 2k tokens | Igual |
| Main terminado hace más de 5 min, o cortado de golpe | ○ | Inactivo | 2k tokens | Igual |
| Subagente terminado | ✓ | Terminó | 2k tokens | «Lo lanzó Main» |
| Subagente cortado o con error | **○** | **Inactivo** (hoy ✓ «Terminó») | 2k tokens | Igual. En un grupo se cuenta «en espera», como en Claude |
| Leído en parte | El suyo | El suyo | «al menos 2k tokens»; el tiempo dice «leído en parte» (Main) o «empezó HH:MM» | Igual |
| Sin subagentes | El de Main | El de Main | El de Main | Sin sección «Agentes» |
| Padre desconocido | El suyo | El suyo | 2k tokens | «No sé quién lo lanzó». Main de relleno: **«Inactivo»**, «sin dato de tokens» |
| **Sin dato de tokens** | El suyo | El suyo | «sin dato de tokens», nunca 0 | Igual |
| **Sin dato de modelo** | El suyo | El suyo | Se omite el modelo | Sección Modelo: «Sin dato todavía», **sin «lo sirve»**. Fila: «sin dato de modelo» |
| **Sin dato de estado** | ○ | Sin dato de estado | Los últimos leídos | Igual en cada fila |

**Estado × suceso** (regla de paquetes, ADR 0048). Siempre con la sesión ya publicada e informando `status` y `subagents`.

| Antes ↓ / Se lee ahora → | Trabaja | Terminó | Cortado o con error | Sin estado |
|---|---|---|---|---|
| La sesión no estaba publicada | Nada: es historia | Nada | Nada | Nada |
| El agente no estaba, empezó hace 60 s o menos | **Ave** | **Ave**, sin paquete de regreso | **Ave** | Nada |
| El agente no estaba, empezó antes | Nada | Nada | Nada | Nada |
| Trabaja o Inactivo | Nada | **Paquete**, si terminó hace 60 s o menos | Nada | Nada |
| Terminó | Nada: lo retomaron y no se sabe quién | Nada | Nada | Nada |
| Sin estado (falló la lectura) | Nada | **Paquete**, si terminó hace 60 s o menos y no figuraba terminado | Nada | Nada |
| Padre desconocido, en cualquier caso | Nada | Nada | Nada | Nada |

### Constraints

- Lo que una IA no informa se dice; no se inventan vínculos, mensajes ni estados.
- La UI pregunta por `informs`, nunca por el nombre de la herramienta (ADR 0039). Cada lector sigue en su hilo (ADR 0050).
- Claude y Codex no cambian: ni sus datos ni un pixel.
- **No se agregan tablas ni columnas** a la lista cerrada de `opencode.rs:52-63` (ADR 0051).
- Nada real de sesiones en pruebas, registros o capturas.
- Suites completas, compilación y navegador: con turno de la sesión de coordinación.

**Decisiones de diseño que hay que respetar**

1. **Paquetes:** la regla vive en `host.rs`, junto a `diff`, y la usan `publish` y `dismiss`. `Source` gana `fn packets(&self) -> bool`, que por defecto da `true`; `CodexSource` responde `false`. Así Antigravity lo hereda y no se toca `apart.rs`. `at_ms` es `started_at` o `activity_since`, como en Claude; `relay_from_agent_id` va vacío. No se llena `reports`, `spawned` ni `story`.
2. **Quién sirve el modelo:** capacidad nueva `Informs::ModelVia` (`modelVia`), que declara OpenCode. Codex ya manda el dato, pero no la declara para no cambiar su ficha. No reusar el nombre `provider`: en `SessionView` ya significa otra cosa (`model.rs:237`). Va solo en la ficha; el cartel no tiene lugar. Si los agentes de una isla usan proveedores distintos, la sección no elige uno: lo dice cada fila.
3. **`general`:** se traduce a `general-purpose` dentro de `opencode.rs`. No se toca `roles.rs`: en Codex ese nombre sigue siendo externo.
4. **Subagente con `error`:** `Sleeping`, tanto cortado como fallado. «Con error» existe en la pantalla, pero `error.name` no se vio con datos reales. El Main conserva el comportamiento de AC13 de `mas-ias.md`.
5. **Pruebas en cadena**, para que la pantalla no se pruebe con sesiones escritas a mano:
   - una prueba de `office-core` arma la base inventada, la pasa por `OpenCode` y `Sieve`, y compara con `steps.json`;
   - una de `src-tauri` pasa esos pasos por `Host` y compara con `deltas.json`;
   - los guiones de `scripts/` y el caso de demostración leen `deltas.json`.
   - Se compara el JSON ya interpretado, no los bytes (CRLF). Se regeneran solo a pedido, con una variable de entorno. No entran en el programa instalado.

### Files to touch

| Tramo | Archivos | Depende de | Dificultad |
|---|---|---|---|
| 1. Lector: contexto, `general`, cortados, `modelVia` | `crates/office-core/src/readers/opencode.rs`, `crates/office-core/src/tool.rs`, `crates/office-core/tests/opencode.rs`, `tests/opencode_qa.rs` | Nada | Baja |
| 2. Paquetes | `src-tauri/src/worker/host.rs`, `src-tauri/src/worker/codex.rs` | Nada | Media: los bordes de la tabla |
| 3. Ficha | `ui/src/types.ts`, `ui/src/view-models.ts`, `ui/src/island-card.ts`, `scripts/test-world.mjs` | 1 | Baja |
| 4. Cadena de pruebas y capturas | `crates/office-core/tests/opencode_contract.rs` (nuevo), `crates/office-core/tests/fixtures/opencode/*.json` (nuevos), pruebas de `host.rs`, `scripts/test-world.mjs`, `scripts/test-place.mjs`, `ui/src/dev/fixture.ts` | 1, 2, 3 y el arreglo de Main de la rama LLMs | Media |
| 5. Charla real | Ninguno; se anota el resultado en este plan | 4 y pregunta 3 | Baja |
| 6. Solo si Alejo dice que sí | Pregunta 1: `src-tauri/src/worker/codex.rs`. Pregunta 2: `ui/src/view-models.ts`, `ui/src/island-card.ts` | 5 | Baja |

**Un solo coder y en orden** (sonnet alcanza; opus si el tramo 2 se complica). No conviene repartirlo: son pocos cambios y el tramo 4 los une.

**Con la rama LLMs.** Hoy tiene sin commit `readers.rs`, `readers/sqlite.rs`, `src-tauri/src/worker.rs`, `worker/apart.rs` y el lector de Antigravity. Este plan **no toca ninguno**.

- Compartidos posibles: `crates/office-core/tests/opencode.rs` y, si Antigravity suma una capacidad, `tool.rs` y `types.ts`. Su plan también prevé `ui/src/main.ts` y `scripts/test-codex-view.mjs`, que acá no se tocan.
- Orden: los tramos 1 a 3 pueden ir ya. **Antigravity entra a `main` antes del tramo 4**, porque trae el arreglo de Main ausente que AC10 comprueba. Si se demora, ese arreglo puede ir solo.

### Out of scope

| Qué | Por qué, y qué haría falta |
|---|---|
| Historial de OpenCode | Se podría deducir «lanzó» y «terminó» de las horas, pero cambia el contrato de todos los lectores. Además `story` hoy decide otras dos cosas en la pantalla (`view-models.ts:431` y `:855`): declararla mostraría textos falsos. Merece su propio plan |
| Títulos de subagentes | Hay que abrir `session.title`, que es texto privado. Varios `Explore` se distinguen por hora y modelo |
| Etapas | Hay que sumar `todo` a la lista cerrada y tener datos reales: hoy está vacía |
| Tiempo por ronda de un subagente retomado | Sin datos reales. El tiempo incluye el hueco |
| Aviso de Windows «Terminó» | Hoy es solo de Claude (`worker.rs:313`); tampoco lo tiene Codex |
| CPU, RAM y consumo por IA | Solo Claude y Codex; no son parte de la isla |
| OpenCode 2 y el lector de Antigravity | Están en `mas-ias.md` y `mas-ias-antigravity.md` |

### Acceptance criteria

Salvo que diga otra cosa, los datos vienen de la cadena de pruebas del punto 5.

| ID | Condición | Cómo se comprueba | Resultado esperado |
|---|---|---|---|
| AC1 | Un subagente nuevo de OpenCode manda un ave | Pasos: Main trabaja; aparece un hijo | Un `spawn` de Main al hijo con la hora en que empezó. En la escena, la isla se construye |
| AC2 | Al terminar, vuelve un paquete, una sola vez | Pasos: hijo trabaja; termina; otra lectura igual | Un `return` y después ninguno |
| AC3 | Dos hijos a la vez, y un nieto, salen de quien los lanzó | Dos hijos de Main y uno de un hijo | Tres `spawn`, cada uno desde su padre |
| AC4 | Lo que ya estaba no se dibuja como nuevo | Abrir la app con la sesión en curso; un agente de hace 10 min que aparece; la fuente falla y vuelve con un hijo que terminó hace más de 60 s | Ningún paquete |
| AC5 | Sin evidencia no hay paquete | Padre desconocido, ciclo, cortado, con error, sin `status`, sin `subagents` | Ningún `return`; con padre desconocido, ciclo o sin capacidad, tampoco `spawn` |
| AC6 | Claude y Codex no cambian | Una sesión de Codex con un hijo que nace y termina, por `Host`; suites existentes; comparación de imágenes contra `main` | Codex: `handoffs` vacío. Suites sin cambiar lo esperado. 0 px de diferencia |
| AC7 | La ficha dice quién sirve el modelo | Un proveedor; dos en la misma isla; sin proveedor; sin modelo; sin la capacidad | «· lo sirve ollama»; cada fila el suyo; nada; «Sin dato todavía»; nada |
| AC8 | La esquina dice el contexto de Main | Main con 84.000 usados en su último mensaje; Main sin tokens | «Contexto 84k» sin barra ni porcentaje; la línea no aparece |
| AC9 | `general` de OpenCode se llama «General» | `general`, `explore` y un agente propio, en OpenCode; `general` en Codex | «General», «Explore» y su nombre; en Codex sigue «General (rol externo)» |
| AC10 | Padre desconocido y Main ausente se dicen | Un hijo cuyo padre no está en la base | «No sé quién lo lanzó». Main «Inactivo», sin «!», «sin dato de tokens» |
| AC11 | Un subagente cortado o con error no dice «Terminó» | `MessageAbortedError` y otro error, en un hijo y en Main | Hijo: ○ «Inactivo». Main: igual que hoy |
| AC12 | Sin tokens no es cero | Respuesta abierta sin cuenta; una leída en parte | «sin dato de tokens»; «al menos N tokens» |
| AC13 | Sin modelo se dice o se omite | Sesión sin modelo | Lo de la tabla, sin nombre ni proveedor inventado |
| AC14 | Sin estado no se muestra trabajando ni terminado | La fuente falla más de 60 s, con un hijo trabajando y otro terminado | «Sin dato de estado» en Main y en los dos; se conservan tokens y modelo |
| AC15 | Con y sin subagentes | Una sesión de cada una | Sin: solo Main, sin sección «Agentes» ni paquetes. Con: lo de AC1 a AC3 |
| AC16 | La pantalla se prueba con lo que arma el lector | Cambiar a propósito un campo del lector sin regenerar | La cadena falla. Los casos nuevos no arman sesiones a mano |
| AC17 | No se lee ni se guarda texto privado | Marcas `PRIV_` en `title`, mensajes, `todo` y `credential`; revisar la lista cerrada | La lista no cambió. Ninguna marca en los JSON ni en el registro |
| AC18 | Una IA que solo informa tokens y modelo se ve bien | Una sesión con `informs: tokens, model`, como Antigravity hoy, por `Host` | Isla con «Sin dato de estado», tokens y modelo; ningún paquete ni error |
| AC19 | Con OpenCode real pasa lo mismo | Pregunta 3. Charla inventada con dos subagentes a la vez, uno cortado. Se anotan solo campos, estados, horas y modelos | Dos aves, un paquete, «Inactivo» en el cortado, proveedor y contexto correctos |
| AC20 | Alejo lo vio | Capturas a 1280×800 y 900×600 de isla, ficha y esquina, y un video corto del ave | Su OK antes del PR |

### Riesgos

| Riesgo | Qué se hace |
|---|---|
| Una lectura lenta de más de 60 s hace perder un ave | Aceptado: es peor mostrar algo viejo como nuevo. La isla y el estado quedan bien |
| Un subagente nace y termina entre dos lecturas | Sale el ave y no el paquete, igual que en Claude. La isla dice «Terminó» |
| Quien lanza y el lanzado comparten isla (un `explore` que lanza otro), o la isla del rol cuelga de otro agente | La escena no dibuja el ave, igual que en Claude (`scene/index.ts:1834-1837`). El dato sale igual; AC3 se comprueba en el delta |
| OpenCode marca los cortes de otra manera | El caso aparece en AC19. Hasta entonces se dice «Inactivo», que afirma menos |
| Un proveedor con nombre raro | Ya pasa por `clean_model_via` (32 caracteres, letras, números, `.`, `_`, `-`) y se dibuja como texto |
| Alguien define su propio agente `general` en OpenCode | Se ve «General», que es el nombre que le puso |

**Seguridad y privacidad:** no se lee ningún dato nuevo ni cambia cómo se valida; el proveedor ya llegaba a la pantalla. No hace falta el security reviewer. Sí haría falta si se abre `session.title` o `todo`. Tester en nivel corto, con foco en AC4 a AC6.

## Revisions

- 2026-12-24: primera versión.
- 2026-12-24: plan aprobado por la sesión de coordinación, por delegación de Alejo («Segui con la coordinacion de todo, aprobando y tomando las decisiones recomendadas»). Pregunta 1: por ahora no; Codex queda apagado, a una línea, hasta que Alejo vea las aves en OpenCode. Pregunta 2: sí, también en Codex; entra en el tramo 3. Por eso la ficha de Codex cambia en ese texto y en nada más (AC6). Pregunta 3: sí, con un modelo ya instalado, carpeta de prueba nueva y sin tocar la configuración ni las charlas de OpenCode.
- 2026-12-24: el arreglo de Main ausente (`e93227e`) se juntó en esta rama; el tramo 4 no espera a Antigravity.
- 2026-12-24: **hora del corte (`cutAt`), campo nuevo y opcional del agente.** El tiempo de un subagente cortado o con error seguía corriendo en «Inactivo». Ahora el lector de OpenCode manda la hora en que se cortó y la pantalla detiene ahí el reloj. No se manda cuando está vacío, así que Claude y Codex no cambian. Si el agente se retoma, desaparece.
- 2026-12-24: **resultados, sobre `35ad6f5`.** AC1 a AC18 pasan. Reviewer: pass en las dos pasadas. Rust completo sobre `3f93191`: 1040 pasan, 0 fallan, 13 ignoradas; después solo cambiaron dos líneas de pruebas, repetidas en verde. AC6: Claude 0 px contra `38eab12`; Codex, solo la frase nueva y lo que ella corre. AC20 espera a Alejo.
- 2026-12-24: **AC19 pasa con un matiz.** OpenCode 1.19.6 real con `gemma4:12b` en Ollama, contenido inventado y carpetas de datos propias. Dos aves (0,6 y 1,1 s después de empezar cada agente; 1,4 s en un intento anterior), un paquete de vuelta (1,4 s), el cortado en «Inactivo» con `cutAt` y sin paquete, `ollama` como proveedor y 3.428 tokens de contexto. Con OpenCode cerrado, la app leyó 50 s y no cambió ninguno de los 27 archivos. **Matiz:** el modelo lanzó los dos subagentes uno tras otro (56 s), no a la vez; ese caso queda comprobado solo con la cadena de pruebas. Tampoco se vio un error distinto del corte.
- 2026-12-24: **límites aceptados.**
  - Si un agente sale de la lista y vuelve antes de 60 s de haber empezado, puede salir una segunda ave.
  - Un huérfano no tiene ave. Si su padre se conoce después, sí tiene paquete de vuelta.
  - Una hora imposible del origen se corrige antes de llegar a la regla, y el paquete sale con la corregida.
  - El ave entre un subagente y el que él lanzó puede quedar tapada por una isla según la cámara. Pasa igual en Claude: vuela, pero no se ve.
  - El tiempo de un agente retomado incluye la pausa.
  - Si OpenCode guarda un error sin hora de fin, el agente queda «Inactivo» a los 10 min y su tiempo sigue corriendo. No se vio con datos reales.
