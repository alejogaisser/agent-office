# S5 · Ventana de 5 h y escaneo histórico

## Handoff

### Goal

Mostrar en Ahora el consumo registrado en la ventana de 5 horas, las cuatro categorías crudas de tokens y, cuando haya evidencia, el porcentaje estimado o la hora real de reset.

### Context

US3 y US10, decisiones A1–A3 del spec y flujo F3. S4b visual se verifica con S4 integrado. Este plan requiere aprobación textual y su implementación comienza con S4 ya integrado en graphics. El seguimiento de la escena, las esperas y la línea de tiempo tiene su propio ciclo. La ventana de consumo incluye sesiones cerradas y subagentes aunque no se vean en la oficina.

### Constraints

Solo lectura de transcripts. Sin red, credenciales, contenido de mensajes en IPC o log, ni almacenamiento persistente de la calibración. QA con raíz sintética y APPDATA temporal. Un escaneo inicial por arranque de hasta 30 días, fuera del hilo de la UI y del seguimiento de esperas. Respetar 40 MB de memoria privada del host, 500 MB del árbol, CPU del 4 % visible y del 0,3 % minimizada, 400 draw calls y 60 fps de animación con tope de 60. Solo rama graphics, sin push. Las adiciones compartidas se avisan antes en Obsidian y se identifican en su punto de entrada con la marca codex.

### Files to touch

- Nuevos: crates/office-core/src/quota.rs y scan.rs con pruebas del módulo, fixtures sintéticos pequeños en crates/office-core/tests/fixtures/ y ui/src/usage-panel.ts.
- Compartidos: crates/office-core/src/lib.rs y line.rs para declarar módulos y añadir la proyección acotada de actividad, uso y rechazo. src-tauri/src/lib.rs, commands.rs y worker.rs para iniciar el escaneo en su propio hilo, publicar el estado de consumo y consultar su último valor. ui/src/{ipc,main,types}.ts para enganchar el evento y la consulta inicial. ui/src/panel.ts solo para montar la sección Ahora y ui/src/styles.css para esa sección.
- Este plan registra resultados. Generador de history-30d, escenario de AC13 y evidencia en carpetas temporales o de QA fuera del commit. Para incorporar escenarios al simulador canónico se envía PEDIDO a Claude.

### Out of scope

Alertas, umbral configurable, ranking y píldora del panel colapsado de S6, árbol de flujo y fórmulas de S7, porcentaje real de US8 y cualquier edición en los módulos de S4, el simulador canónico, README, slices.md o lessons-learned.md.

### Acceptance criteria


- AC12 (US3): Los tokens de la ventana actual y el % estimado salen de los transcripts de todos los proyectos, incluidas las sesiones ya cerradas, con la ventana y la calibración definidas en A1 y A3. Check: fixture `usage-basic` con 3 choques `five_hour` (con `resetsAt` conocido) cuyos tramos de calibración `[resetsAt − 5 h, hora del rechazo]` suman 1,0 M, 1,2 M y 1,4 M tokens contados, y 600 k tokens en la ventana actual, repartidos en 2 proyectos (uno con la sesión ya cerrada). El tramo del segundo choque arranca con tokens que pertenecen a una ventana anterior. Además, fixture `usage-old-hit`: el último choque fue hace 2 días y después hubo 3 bloques de actividad separados por más de 5 h. Correr `cargo test -p office-core usage_estimate` y abrir la app sobre cada fixture. Pass:
  - El test pasa.
  - En `usage-basic`, el panel muestra «600 k tokens», «~50 % (estimado)» (techo = mediana de los choques, 1,2 M) y «se libera ~HH:MM (estimado)», con la hora igual al inicio del bloque actual + 5 h. Los tokens de la ventana anterior no entran en la calibración del segundo choque.
  - En `usage-old-hit`, la ventana actual empieza con la primera actividad del tercer bloque, no con el reset del último choque, y los tokens y la hora de reset salen de ese bloque.
- AC13 (US3): Si hay un choque en la ventana actual, se usa la hora real de reset. Check: el simulador agrega un rechazo `five_hour` con `resetsAt` = 16:00 en la ventana actual. Pass: en 2 s o menos, el panel muestra «Límite alcanzado · se libera 16:00», sin la palabra «estimado».
- AC14 (US3, borde): Sin choques registrados no se inventa un %. Check: fixture `usage-no-hits`, con tokens en la ventana y ningún rechazo en disco. Pass: el panel muestra los tokens de la ventana y «Sin choques registrados para estimar el %». No muestra ningún %, y US4 no dispara alertas.
- AC53 (US3, US10): El escaneo histórico que calibra el % no traba la app. Check: fixture `history-30d` con 30 días de actividad: 100 transcripts de Main y 300 de subagentes en 6 proyectos, unos 500 MB en total. Abrir la app sobre el fixture y medir con `measure-resources.ps1` durante el escaneo y al terminar. Pass:
  - «Te esperan» y la escena aparecen en el tiempo normal (v2-AC12), sin esperar al escaneo.
  - Mientras escanea, la sección del límite dice «Calculando el % (leyendo el historial)…». El % aparece en 30 s o menos.
  - La memoria privada del host es de 40 MB o menos durante y después del escaneo. Al terminar, la CPU vuelve a los valores de AC29.

- AC212: El escaneo y el seguimiento incremental cuentan cada llamada una vez; una línea incompleta se completa al recibir su terminador y los cambios de proyecto o de identidad del archivo se reflejan en consumo. Check: en `cargo test --offline -p office-core usage_estimate`, reproducir registros repetidos con el mismo ID de llamada, varios fragmentos, la misma entrada antes y después del corte entre escaneo y seguimiento en vivo, un archivo nuevo, truncado y reemplazado. Pass: los totales crudos y ponderados coinciden con el oráculo y la siguiente llamada se incorpora una sola vez.
- AC213: Los rechazos ajenos a five_hour no fijan una ventana. Check: fixture sintético con rechazo semanal, error genérico, duplicados del mismo reset, reset inválido y un choque válido seguido de actividad en el límite de expiración. Pass: solo cambia el estado de límite el rechazo válido, el reset duplicado aporta una única muestra y el estado se limpia al expirar la ventana.
- AC214: El estado de cuota llega al panel abierto inicialmente o recreado y conserva el orden entre lectura inicial y eventos. Check: en release, abrir con el escaneo en curso, cerrar y reabrir Ahora, y comprobar la secuencia de escaneo a estimación y a límite real; repetir con un arranque rápido. Pass: el panel siempre refleja la revisión más reciente, con texto accesible y sin pérdida de foco.

## Diseño

1. **Cálculo puro.** Reproducir cronológicamente la actividad de asistente desde el horizonte histórico. El primer mensaje después de que expire el bloque abre otro de 5 h. Un choque five_hour válido fija la ventana real por su reset. El límite inferior entra en la suma y el instante de expiración queda disponible para el siguiente bloque. Para la calibración usar la hora de rechazo inclusive, excluyendo eventos identificados como parte de la ventana real anterior. Un choque vencido puede aportar al techo, y los nuevos mensajes siguen abriendo bloques completos tras el vencimiento. Si ahora cae en un hueco sin actividad, el total es cero y la hora estimada queda vacía.
2. **Fórmula A2 propuesta.** Entrada + escritura de caché + salida + 10 % de la lectura de caché. Es una convención de esta estimación, sujeta a aprobación del plan. Mantener enteros en décimas y redondear para mostrar, conservando aparte las cuatro cifras crudas. Usar la misma fórmula en el total y en el techo, con mediana de las muestras positivas de ventanas que tengan un tramo observable. Consolidar rechazos del mismo reset usando el primer rechazo. Preparar un resumen con inicio, reset, totales, número de muestras y estado. El % queda ausente durante el escaneo o si faltan muestras válidas. Un choque vigente prevalece sobre la estimación.
3. **Ingesta.** Enumerar los JSONL de Main y subagentes debajo de projects, incluidos los que la lista viva considera inactivos. Tomar un corte inicial por archivo y hacer una primera pasada sobre los últimos 5 h para que el panel pueda mostrar tokens mientras se calibra. Leer los transcripts elegibles desde el principio en el escaneo histórico, con búfer reutilizable, selección por timestamp y una proyección de serde que omita contenido. Retener metadatos y uso compactos para ordenar la actividad y computar intervalos, liberar la parte histórica al publicar y conservar en memoria solo la información necesaria para la ventana viva. Diseñar y medir el límite de memoria antes de habilitar la publicación. Si datos incompletos o un límite de recursos impiden estimar con fidelidad, mostrar indisponibilidad sin publicar un porcentaje parcial.
4. **Continuidad.** Usar offsets por archivo y una frontera de líneas completas para aplicar altas y escrituras ocurridas durante el escaneo. Detectar reducción o reemplazo de archivos y reconstruir su contribución de forma acotada. Deduplicar conforme a la identidad de llamada del parser, preservando los totales de la representación más reciente de los fragmentos de una misma llamada. Reconocer el formato del rechazo con el fixture sintético de S4 antes de fijar el extractor. El trabajador de cuota se actualiza en segundo plano, incluso minimizado, con cadencia que permita el máximo de 2 s de AC13. Publicar solo si cambia el resumen. Una revisión monotónica evita que la respuesta a la consulta inicial pise un evento más reciente.
5. **Panel.** Montar una sección «Límite de 5 h» en Ahora, con un estado textual de escaneo, sin choques, estimado o alcanzado, y la hora local cuando se conozca. Mostrar el detalle de categorías y un desplegable «¿Cómo se calcula?» que explique que quedan fuera las actividades de otros dispositivos o de claude.ai. Mantener el foco al cambiar de estado. Las sesiones, agentes, orden y alertas se incorporan en sus slices.

## Verificación

- Revisar los formatos de S4 ya integrado y su fixture sintético. Correr `cargo test --offline -p office-core usage_estimate`, `cargo test --offline -p office-core` y `npm --prefix ui run build`. Generar el release offline con CARGO_TARGET_DIR propio.
- Ejecutar los tres fixtures pequeños y el rechazo que se agrega en vivo contra el release con AGENT_OFFICE_CLAUDE_DIR y APPDATA sintéticos. Registrar la escritura y el primer estado visible con reloj monotónico. Repetir AC13 con la ventana minimizada y recuperar el estado al restaurar la ventana.
- Generar el fixture history-30d con 100 Main y 300 subagentes en seis proyectos. Sembrar una espera y un rechazo calibrable conocido. Registrar primer estado utilizable de «Te esperan» y escena junto a un arranque de control, inicio/fin de calibración y primer porcentaje visible. Usar `scripts/measure-resources.ps1` junto a muestreo del host desde su PID que cubra también el arranque. Medir carga total, memoria particular del host y del árbol, CPU visible/minimizada y CPU de seguimiento estable según AC29. Repetir con el recorrido de regresión de escena y F3, y capturar solo el HWND propio.
- Registrar evidencia y PASS, FAIL o NOT VERIFIED por criterio. Si queda una falla tras dos ciclos, registrar BLOQUEO y esperar decisión.

## Revisions

- Plan inicial para aprobación. Los umbrales y resultados literales de AC12 y AC53 se completan desde spec.md, donde están los cuatro AC con sus resultados.

- Ciclo 1. El fixture de 496 MB dio 0,47 % de CPU minimizada con el redescubrimiento del árbol cada 850 ms. Usar el watcher existente para rutas nuevas o modificadas y revisar archivos activos cada 850 ms. Mantener redescubrimiento completo cada 15 s como respaldo. La memoria histórica se libera después de calcular la mediana.

## Resultados

Windows, release offline, base local 740a657. Evidencia en `target/qa-usage-prep/runs/`. Se usaron perfiles propios y datos sintéticos.

| Criterio | Resultado | Evidencia |
| --- | --- | --- |
| AC12 | PASS | Las pruebas de los fixtures y `office-s5-qa-basic-r3/quota.png` muestran 600 k tokens, 3 choques, mediana de 1,2 M y ~50 %. `office-s5-qa-old-hit-r3/quota.png` muestra 400 k tokens y ~33 %. El inicio y el reset corresponden al tercer bloque posterior al choque vencido. |
| AC13 | PASS | `office-s5-qa-basic-r3/live.json` registra el reset proporcionado por el fixture, 21:27, en 701 ms. `live-minimized.json` registra la hora de un segundo rechazo escrito en un transcript nuevo durante la minimización, visible 194 ms después de restaurar. El formateador real pasó la comparación literal «Límite alcanzado · se libera 16:00» con hora fija en Buenos Aires. |
| AC14 | PASS | `office-s5-qa-no-hits-r3/quota.png` muestra 600 k tokens y «Sin choques registrados para estimar el %». El resumen por IPC carece de porcentaje en la prueba del core. S5 todavía carece de emisión de alertas de umbral. |
| AC53 | PASS | 496.378.867 bytes, 100 Main, 300 subagentes, 6 proyectos. R1 mostró espera y escena en 835 ms y la estimación en 5.771 ms. La comparación con el release anterior usando el mismo fixture mostró escena y espera en 934 ms. En R3 se observó «Calculando el %» a 623 ms, escena a 801 ms y ~10 % a 1.042 ms. Pico de host observado en ambos arranques: 9,16 MB. |
| AC212 | PASS | `usage_estimate_reads_closed_projects_and_incremental_complete_lines` cubre duplicados, una línea pendiente, un subagente en una ruta recién reportada, truncado y recreación. La segunda llegada de AC13 también abrió una ruta nueva. |
| AC213 | PASS | Pruebas de tipos de rechazo, resets inválidos y duplicados, calibración tras el choque y borde de expiración. |
| AC214 | PASS | La verificación del release reabre Ahora con el valor estimado y conserva el foco en «¿Cómo se calcula?» al llegar el choque. Un ensayo del módulo TypeScript conserva la revisión más nueva si una consulta anterior llega después. |

El ciclo 1 bajó de 0,47 % a 0,09 % de CPU minimizada en el mismo historial. De los 496 MB del fixture, el host mantuvo 8,35 MB privados de pico en la repetición optimizada.

| Pasada R3 | CPU del árbol | RAM privada | Host |
| --- | ---: | ---: | ---: |
| Visible tras escaneo, 45 s | 1,53 % | 239,4 MB | 7,9 MB |
| Minimizada tras escaneo, 45 s | 0,09 % | 235,9 MB | 7,9 MB |

Pasaron `cargo test --offline -p office-core usage_estimate`, la suite del core con 135 pruebas activas, la compilación de UI y el release offline. El caso de informe duplicado de S4 continúa ignorado. La regresión nocturna del escenario AC1 mantuvo fit ok a 1200×760 y 900×600, con 109 draw calls y 14 geometrías en Software. Evidencia en target/qa-s4b-visual/s5-regression-ac1-night/. La calibración conserva solo las muestras y el intervalo reciente después del arranque. El escáner usa límites de 4.096 archivos elegibles, 50.000 registros retenidos y 2 MiB por línea. Si faltan datos por estos topes o por errores de lectura, el panel muestra la estimación como indisponible.


## Memory

- La estimación comparte una unidad fija con la calibración y conserva las categorías crudas para S7.
- Mantener el escaneo de cuota separado del ciclo de esperas sirve también para las actualizaciones de S6.
