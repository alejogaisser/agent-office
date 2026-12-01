# S7 · Flujo entre agentes y causas de consumo

## Handoff

### Goal

Mostrar el árbol de lanzamientos, los mensajes, los informes y las cinco causas del consumo, con totales por modelo y sesión dentro de la ventana de 5 h.

### Context

US9 y US10. Depende de S5 para A2 y sus fronteras. Es el siguiente slice después de S6. La implementación empieza con S6 cerrado. Antes de tocar código, confirmar que los contratos de S5 y S6 correspondan a los puntos de integración previstos y anotar las revisiones necesarias.

### Constraints

Datos de transcripts locales de solo lectura. Conservar texto únicamente el tiempo necesario para extraer longitudes de mensajes. Sin volcar texto de mensajes, rutas ni comandos a UI de flujo, IPC o logs. Sin red, historial persistido, cambios en módulos de S4 ni cambios que invadan el presupuesto de host o bloqueen la escena.

### Files to touch

- flow.rs y pruebas propias, con proyección acotada del parser en line.rs si hiciera falta y declaración en lib.rs del core. Fixtures sintéticos pequeños.
- quota.rs y scan.rs para compartir llamadas deduplicadas y, si hace falta, resumir arranque y modelos dentro del bloque.
- commands.rs, lib.rs y worker.rs del host con adiciones para consulta acotada por sesión. ui/src/flow-panel.ts, usage-panel.ts, ipc.ts, main.ts, types.ts y styles.css. ui/src/panel.ts solo en el montaje acordado para la sección. Pedir anticipadamente cualquier ajuste que quede fuera de ese montaje.

### Out of scope

Contenido de conversaciones, responder mensajes, cambios en la fuente de datos de S4 y nuevos contadores de uso real.

### Acceptance criteria

- AC32 (US9): La sección «Flujo» muestra quién lanzó a quién y quién le informó a quién, con el tamaño de cada mensaje. Check: fixture `flow-basic`. Main lanza a1 (architect), a2 (coder) y a3 (tester) con prompts de 4.000, 8.000 y 2.000 caracteres; Main le manda 2 `SendMessage` a a2; a2 le manda 1 `SendMessage` a a3; cada subagente devuelve un informe de 6.000 caracteres. Seleccionar la sesión. Pass:
  - Main aparece en el centro con 3 flechas de lanzamiento: ~1 k, ~2 k y ~0,5 k tokens (estimados a 4 caracteres por token y marcados con «~»).
  - Hay 2 mensajes de Main a a2 y 3 informes de ~1,5 k.
  - La flecha de a2 a a3 está resaltada como «subagente a subagente».
  - Un total dice «Mensajes entre agentes: ~X tokens, Y % de los tokens de la sesión», igual al esperado del fixture. X es la suma de los tamaños estimados de todos los mensajes (A9) e Y = X dividido por los tokens contados de la sesión con la fórmula de A2.
- AC33 (US9, borde): Casos sin subagentes, con anidamiento o con informe pendiente. Check: (a) una sesión solo con Main; (b) un fixture donde un subagente lanza a otro (profundidad 2); (c) un subagente que sigue trabajando. Pass: (a) muestra «Main no lanzó subagentes»; (b) el nieto cuelga de su padre, no de Main; (c) su informe aparece como «pendiente».
- AC34 (US10): El desglose por agente separa las causas con las fórmulas de A11. Check: fixture `tokens-causes` con un subagente de `usage` conocido llamada por llamada: una primera llamada con 12.000 tokens de caché escrita; el contexto crece hasta 314.000; una pausa de 3 h seguida de una llamada con `cache_read_input_tokens` 0 y `cache_creation_input_tokens` 313.639; y un último mensaje con 1.480 `output_tokens`. Pass:
  - Cada categoría es igual al valor calculado a mano en el fixture: arranque 12.000; reescritura de caché tras pausa 313.639 (con la hora y la duración de la pausa); crecimiento del contexto; caché leída; salida; e informe devuelto 1.480 (dentro de la salida, sin sumarse dos veces).
  - Se muestran el modelo y el total del agente, que es la suma de los tokens contados (A2) de todas sus llamadas.
- AC35 (US10): El resumen por sesión y por ventana suma bien. Check: fixture con una sesión de 4 subagentes repartidos en 2 modelos. Pass: la sesión muestra «4 subagentes lanzados», los tokens por modelo y el arranque total (la suma de los 4), iguales al fixture. La sección del límite muestra el mismo resumen para la ventana actual de 5 h, sumando todas las sesiones.
- AC36 (US10, borde): No hay reescrituras falsas ni errores sin datos. Check: (a) una pausa de 4 min en un subagente y una de 50 min en Main, cada una seguida de una llamada que lee de caché; (b) un agente sin líneas `usage`. Pass: (a) no se cuenta ninguna reescritura por pausa; (b) el agente muestra «sin datos de tokens», sin error.

- AC217: Las cinco categorías de cada agente y de la sesión cuadran con la misma fórmula de S5. Check: correr `cargo test --offline -p office-core flow` con caché leída, cambio de modelo, duplicados de llamada y una reescritura posterior al TTL. Pass: la suma en décimas de cada categoría coincide con el total A2 del agente, los totales por modelo coinciden con el total de sesión y el informe queda incluido en la salida.
- AC218: El detalle conserva la sesión seleccionada ante una respuesta tardía. Check: alternar A → B → A durante la carga con una sesión sin usage y otra con anidamiento. Pass: siempre corresponde a la última selección, la escena y «Te esperan» siguen disponibles y el panel muestra un estado accesible mientras carga.

## Diseño

- Reusar IDs de llamada, sesión y subagente y las relaciones que pueda probar cada registro. Asociar lanzamiento, SendMessage e informe con el productor y destino del evento, incluyendo agentes hijos de profundidad 2. Mantener los mensajes de subagente a subagente distinguibles con texto y no inferir padres con el título. Si falta un informe mientras el agente sigue activo, indicar «pendiente».
- Contar caracteres Unicode para tamaños de prompts y SendMessage, dividir por 4 y marcar estimación. Usar output_tokens de la última llamada como tamaño del informe conforme a A9. El total de mensajes de AC32 usa A2 como denominador. Si faltan los datos del denominador, conservar el total de mensajes y omitir el porcentaje.
- Procesar llamadas cronológicas por agente. La primera aporta entrada y escritura al arranque. Una posterior con pausa estrictamente superior al TTL, lectura cero y escritura positiva aporta su escritura a reescritura y su entrada a crecimiento. El resto de entrada y escritura van a crecimiento. Sumar lectura ponderada y salida en sus columnas. El informe se etiqueta como parte de la salida. Verificar que las cinco causas sumen el total A2, con aritmética en décimas.
- Agrupar por modelo de cada llamada y sumar arranques de subagentes en sesión y bloque. Conservar el contexto anterior al inicio de bloque necesario para clasificar una llamada que cae dentro de ese bloque. Verificar un agente con datos faltantes, uno que cambie de modelo y un bloque que cruza el primer mensaje de un subagente.
- Cargar el detalle de sesión seleccionada fuera del seguimiento de escena, acotando solicitudes y descartando respuestas antiguas al cambiar selección. Mantener visible estado de carga y ausencia de datos, obtener captura de la sección en el release y repetir el chequeo de memoria y arranque de S5.

## Verificación

- Ejecutar `cargo test --offline -p office-core flow`, toda la suite del core, el build de UI y el release offline en un target propio.
- Abrir el release con los fixtures sintéticos. Guardar capturas del detalle en Windows y totales esperados escritos antes de ejecutar. Comparar por mensaje, agente, modelo, sesión y ventana. Verificar la última selección con UI Automation de la ventana propia y repetir AC53, AC57 y AC75.
- Registrar los AC con evidencia y, si hiciera falta, hasta dos ciclos de arreglo.

## Revisions

- El generador temporal incluye `flow-basic`, `flow-nested`, `flow-main-only` y `tokens-causes`. En `flow-basic`, los lanzamientos suman 3.500 tokens estimados, los tres mensajes 550 y los tres informes 4.500. El total de 8.550 equivale al 21,375 % de los 40.000 tokens A2.
- `tokens-causes` fija 12.000 de arranque, 313.639 de reescritura, 302.000 de crecimiento, 32.563,9 de caché leída ponderada y 1.480 de salida. El informe forma parte de la salida. Los cuatro subagentes suman 18.000 de arranque.
- En `tokens-causes`, el modelo A suma 663.712,9 y el modelo B suma 4.000. Las cuatro sesiones de prueba reunidas en una ventana suman 708.012,9 tokens A2, 9 lanzamientos y 22.100 tokens de arranque de subagentes.
- El fixture vincula el lanzamiento al subagente por `toolUseId` de su metadato y por el resultado del tool, cuando lo hay. El archivo que contiene el lanzamiento determina el padre. Se va a usar esa relación también para el caso anidado con informe pendiente.
- El detalle de Sesión se lee en segundo plano con topes de 64 MiB, 128 archivos de subagentes y 16.000 registros proyectados. La UI indica si la lectura quedó parcial. El resumen de ventana sale del escáner incremental de S5 y viaja con la misma revisión que la cuota.
- La interfaz dibuja hasta 200 eventos y 128 agentes para acotar el panel. Los totales incluyen todos los registros leídos dentro de los topes del host.
- La primera captura mostró Main alineado al inicio del árbol. El ajuste de AC32 centra el nodo de Main y conserva las flechas anidadas debajo.

## Resultados

Release de Windows con perfiles y transcripts sintéticos. Las rutas de esta tabla son relativas a `target/qa-usage-prep/`.

| Criterio | Resultado | Evidencia |
| --- | --- | --- |
| AC32 | PASS | `runs/office-s7-qa-r3/flow-basic.png` y `flow-basic-labels.txt` muestran Main centrado, tres lanzamientos de ~1 k, ~2 k y ~0,5 k, dos mensajes de Main a Coder, el mensaje Coder → Tester resaltado y tres informes de ~1,5 k. El total de 8.550 sobre 40.000 se ve como 21,38 %. |
| AC33 | PASS | La ventana mostró «Main no lanzó subagentes» en sesión 14. `flow-nested-labels.txt` muestra Main → Architect → Coder y «Informe · Coder → Architect · pendiente». |
| AC34 | PASS | `tokens-causes-labels.txt` confirma arranque, crecimiento, reescritura tras 3 h, caché leída ponderada y salida. El informe de 1.480 está incluido en los 661.682,9 tokens A2 del agente. |
| AC35 | PASS | La sesión muestra 4 subagentes, 18.000 tokens de arranque y dos modelos. `window-cost.png` y `window-cost-labels.txt` muestran 9 subagentes, 22.100 tokens de arranque y 708.012,9 tokens A2 entre los dos modelos del bloque. |
| AC36 | PASS | El fixture muestra una sola reescritura pese a las pausas cortas. El agente sin líneas de uso conserva «Sin datos de tokens». |
| AC217 | PASS | `cargo test --offline -p office-core flow` verificó duplicados, cambio de modelo, fronteras del bloque, las cinco causas y la salida final. |
| AC218 | PASS | Windows conservó la última sesión al alternar A → B → A. `s7-flow-selection.json` confirma con promesas controladas un estado de carga accesible y el descarte de una respuesta tardía de B. |
| AC57 | PASS | `runs/office-s6-qa-pill-s7-r1/pill.json` muestra 2 → 1 espera en 285 ms y `fit ok` al abrir, plegar y volver a abrir. |
| AC53 | PASS | `runs/office-s5-qa-history-s7-r1/` registra 496 MB, escena en 1.171 ms, aviso de escaneo en 905 ms y estimación en 3.941 ms. Pico privado del host de 9,26 MB. CPU del árbol propio de 1,13 % visible y 0,08 % minimizada. Carga total del sistema de 9→38 % visible y 6→18 % minimizada. Memoria privada visible de 244,5 MB. |
| AC75 | PASS | `../qa-s4b-visual/s7-night-clean/software-no-debug.png` muestra el piso Software a la 01:00, con 13 personas, rótulos, marcador y píldora legibles. `labels.txt` confirma los dos avisos. La corrida con F3 registró 109 draw calls y `fit ok`. |

Pasaron 192 pruebas activas de Rust con dos casos ignorados, el build de UI y el release de Tauri sin bundle. Durante la segunda pasada, UI Automation buscó el botón Sesión 12 mientras se volvía a dibujar la barra lateral. La pasada final volvió a consultar el árbol accesible por hasta 900 ms y completó todas las verificaciones. La prueba con promesas controladas confirmó el orden de respuestas independientemente de esa espera.

## Memory

- El mismo costo A2 alimenta el denominador de flujo y el total por causas. El informe no incrementa la salida.
- Validar los IDs de los eventos con evidencia sintética antes de elegir una unión.
