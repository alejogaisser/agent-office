<!-- software-team plan -->
## Handoff

### Goal

Reducir la GPU 3D media de Agent Office en reposo frente a la línea de base de la misma sesión en release. Tras 15 s sin input ni eventos, presentar en reposo un cuadro por paso de `worldClocks`, a 12 cuadros/s con la configuración predeterminada. La cámara manual, las teclas y la inercia conservan la cadencia actual, con al menos 55 cuadros/s durante el movimiento sostenido en pantalla de 60 Hz. El giro automático, la actividad reciente y los eventos fuera de F10d usan 24 cuadros/s. Los eventos F10d siguen a 60.

### Context

- `ui/src/scene/index.ts` contiene el programador de cuadros, `AUTO_IDLE_MS`, la cámara, los cambios de mundo y los relevos.
- `ui/src/main.ts` instala el valor de `get_ambient_fps` y señala visibilidad. `crates/office-core/src/config.rs` fija 24 por defecto. Ambos archivos sirven de referencia.
- `docs/decisions/0008-graphics-cadence.md` establece visibilidad y configuración. `0029-presupuestos-ram-cpu-suspendidos.md` documenta la suspensión durante las fases visuales. `0030-animacion-interruptores-elevacion-eventos.md` fija las opciones y duraciones F10d.
- `scripts/test-ambient.mjs` cubre inercia, cámara, opciones, fin de los eventos, subida de mallas y reposo. `scripts/test-motion.mjs` cubre reglas puras de movimiento.

### Constraints

- Alejo aprobó la opción B y sus criterios de reposo y estética, que rigen esta revisión. Trabajar en `plan/b1-gpu-reposo` con `CARGO_TARGET_DIR` propio. Máximo dos ciclos engineer ↔ test engineer.
- Mantener estados visuales, efectos y relojes de animación. Preservar las configuraciones del usuario, el render bajo demanda y la carga de mallas.
- Medir la instancia propia con datos sintéticos. Automatizar controles de su ventana y capturar con `PrintWindow`. Cerrar por PID. Las trazas contienen tiempos y métricas sin texto de sesiones.

### Files to touch

- `ui/src/scene/index.ts` (modificar) para clasificar actividad y adaptar cuándo se presenta el próximo cuadro.
- `scripts/test-ambient.mjs` (modificar) para verificar las cadencias de reposo y actividad, el despertar y las preferencias.
- `README.md` (modificar) únicamente en la frase «about 24 frames per second by default» de la introducción y en la fila `ambientFps` de Config para describir el nuevo reposo y el límite configurado.
- `docs/decisions/0032-cadencia-adaptativa.md` (crear tras verificar) para registrar la política que complementa ADR 0008 y conserva las duraciones de ADR 0030.
- `docs/lessons-learned.md` (agregar una entrada si se confirma la lección) para registrar el efecto de encadenar temporizador y refresco.

### Out of scope

HUD, islas, calidad gráfica, opciones nuevas, lógica de Tauri o del core y CI. Pedir permiso en la nota antes de ampliar el carril. Rebasar y repetir la verificación cuando Claude confirme B1-1 en `main`. El merge y la casilla del planning quedan para el usuario y Claude.

### Acceptance criteria

- **B1G-AC1** — GPU 3D media en reposo medida y reportada contra la base en la misma sesión. Tiene que ser menor que la base. Meta orientativa ≤15 %, no bloqueante.
- **B1G-AC2** — En reposo, 11,5–12,5 cuadros presentados/s y cada cuadro presentado es un paso nuevo del mundo. Repetidos ≤2 %, pasos salteados = 0.
- **B1G-AC3** — Un movimiento de cámara, una tecla de cámara o un evento válido desde reposo produce su primer cuadro en el siguiente refresco disponible. Correlacionar input o recepción del evento con la marca del primer rAF que dibuja, con el período de refresco medido como plazo. Medir al menos 55 cuadros/s a 60 Hz durante cinco segundos o más de cámara manual sostenida, incluida la entrada de teclado repetida a ritmo de refresco. Verificar que la inercia mantiene la cadencia de rAF hasta asentarse. En giro automático, actividad reciente y eventos fuera de F10d, medir 22–26 cuadros/s en un tramo estable con `ambientFps=24`. Repetir el mismo gesto en ambas versiones y guardar la pose por tiempo. En un tramo unidireccional, el azimut avanza en el sentido del arrastre, con diferencia final ≤1° frente a la base y fin de inercia dentro de dos refrescos de simulación de la base. La traza carece de pausas de cadencia de reposo durante el arrastre. Revisar la misma secuencia en la ventana para detectar saltos al retomar.
- **B1G-AC4** — Puente, subida, trayecto, llegada, hundimiento y reactivación conservan su tiempo efectivo frente a `d077d41`, dentro de un cuadro de evento al observar transiciones. Medir del comienzo al fin en el fixture F10d y usar una traza con reloj monotónico durante eventos en release para comprobar la cadencia de esa rama. Verificar además que las marcas de espera aparecen y se mantienen hasta el cambio de estado. Con movimiento reducido o `ambientFps=0` aplicar las transiciones inmediatas que ya cubren las pruebas.
- **B1G-AC5** — Minimizada y oculta, cero cuadros de escena tras asentarse. En 60 s minimizada, GPU y CPU del árbol sin alza sostenida respecto de la línea de base. Registrar RAM privada final y pico. Repetir ambas versiones si la carga general o la variación de las muestras impiden comparar. Verificar que restaurar dibuja al siguiente refresco.
- **B1G-AC6** — Pasan `npm --prefix ui run build`, `npm --prefix ui run test:scene`, `npm --prefix ui run test:world`, `npm --prefix ui run test:ambient`, `npm --prefix ui run test:motion` y `cargo test`. Ejecutar las suites completas y conservar sus salidas. Correr `test:ambient` completo en local y adjuntar su log al PR. B1-1 excluye `test:ambient` de GitHub Actions.
- **B1G-AC7** — Pasan las opciones y los bordes de la transición. En el fixture con `ambientFps=24`, comprobar que los 15 s se cuentan desde la última entrada o evento recibido y que un refresco de reloj/etiquetas no los reinicia. Probar 0 FPS, movimiento reducido, valor bajo de 6 FPS, los tres interruptores, giro automático elegible y su cancelación al interactuar. Mantener las comprobaciones existentes de agua, personajes y estado asentado.
- **B1G-AC8a** — Estética intacta. Capturar un cuadro quieto de la base y del release candidato con seis islas, misma pose, misma ventana y el reloj congelado en el mismo instante. Usar `scripts/capture-window.ps1` sobre cada ventana propia, comparar el área cliente píxel a píxel y reportar el porcentaje de píxeles que difieren en algún canal RGB. La meta es 0 %.
- **B1G-AC8b** — Actualizaciones distintas/s y delta medio por paso en agua, cascadas y haces iguales a la base (±10 %) con el método de `motion-quant.json` del tester. Adjuntar clips lado a lado.
- **B1G-AC8c** — La secuencia se mantiene libre de entrecortado visible y conserva agua, haces, luz, balizas, personajes y eventos. Adjuntar capturas, porcentaje y tiras o clips al PR para revisión visual de Alejo. Si un ajuste de reposo altera lo visible, rechazarlo y registrar BLOQUEO.

## Diagnóstico y línea de base

El valor inicial `fps=12` se reemplaza por 24 al cargar la configuración. Con la cámara quieta, el lazo `ambientLive` de `draw()` rearma un temporizador de 38,67 ms y solicita un rAF cuando vence. A 60 Hz ese patrón cae habitualmente en el tercer refresco, unos 50 ms. Los 12 pasos/s de `worldClocks` cuantizan el tiempo visual de agua y efectos. Se presenta un cuadro en cada ejecución de `draw()` aunque se repita ese paso. Los haces, el agua y el giro automático comparten el lazo. El giro automático está apagado por defecto. Los cambios de geometría, cámara, eventos y mallas pendientes pueden pedir cuadros adicionales. La actualización de etiquetas y HUD del minuto tiene su propia ruta.

Línea de base de `d077d41` registrada en Obsidian el 19/12. Release Tauri con `index-CrWyVTOA.js`, Intel Arc 140T, 1670×940 lógicos, 2505×1410 físicos y movimiento reducido desactivado. Perfil sintético con Main y los primeros cinco roles del escenario `lod`. El informe histórico F11 midió 12 islas. Esta comparación usa seis en ambas versiones.

| Estado | GPU 3D media / pico | CPU árbol | RAM privada final / pico | Cuadros/s | Intervalo p50 / p95 | Dibujo CPU p50 / p95 |
| --- | --- | --- | --- | --- | --- | --- |
| Reposo, 60 s tras 19 s quieta | 22,65 / 26 % | 1,58 % | 709 / 727,7 MB | 19,38 (1.163 cuadros) | 50,0 / 66,6 ms | 4,8 / 11,3 ms |
| Órbita continua, 60 s | 75,48 / 78 % | 5,10 % | 715,9 / 756,7 MB | 59,98 (3.599 cuadros) | 16,7 / 16,8 ms | 5,2 / 6,6 ms |
| Minimizada, 60 s | 0 / 0 % | 0,02 % | 674,1 / 675,2 MB | 0 | — | — |

Evidencia local en `target/qa-b1-gpu/baseline-20261219-191325/`. El resumen `summary-rest.json` incluye 26 muestras GPU y CPU del sistema de 12,50 % de media. Usar `frames-rest.json`, `gpu-rest.jsonl` y `resources-rest.json` para replicar el cálculo. `baseline-window.png` se obtuvo con `scripts/capture-window.ps1`. En `summary-orbit.json` figuran 31 muestras GPU y CPU del sistema de 21,97 % de media. En `summary-minimized.json` figuran 29 muestras GPU y CPU del sistema de 12,48 % de media. En esa captura, el host verificó la ventana minimizada y WebView2 comunicó `document.hidden=false`. Medir la minimización por el estado de la ventana y comprobar la política de ocultación por separado. Los controladores locales están en `target/qa-b1-gpu/tools/`.
Medir AC1 y AC2 en sendas ventanas de 60 s tras 15 s de inactividad, con el mismo equipo, preset, viewport de 1670×940, seis islas sintéticas y ambas builds Tauri release en la misma sesión de medición. Registrar GPU 3D del árbol, carga general, CPU, RAM privada, p50/p95 de cuadros y trazas de presentaciones WebGL2 con el paso de fase correspondiente. Contar repetidos y huecos por identificador del paso, además de cuadros/s. Aplicar AC2 con `ambientFps=24`; la prueba de configuración baja de AC7 sigue siendo separada.

El tester guardó `target/qa-b1-gpu/claude-ac8/quant.py` y `motion-quant.json`. En su muestra de reposo, la base presentó 19,52 cuadros/s con 12,2 actualizaciones distintas/s. La variante de seis presentó 5,97 cuadros/s con 6,0 actualizaciones distintas/s y aumentó el delta RGB por actualización, por ejemplo de 2,168 a 2,967 en la cascada principal. Para AC8b repetir sus recortes y métricas con base y candidato. Comparar `distinct_updates_per_s` y `mean_delta_per_changed_step` para cada recorte de agua, cascadas y haces. El margen del 10 % aplica a cada resultado.

## Diseño

1. Separar el reloj de actividad de `lastInput`, que ya controla el seguimiento y la elegibilidad del giro automático. Iniciar el plazo al abrir la escena y actualizarlo al aceptar una acción de cámara, un relevo válido o un cambio efectivo de geometría, foco o estado. Mantenerlo al recibir el mismo estado o refrescar etiquetas. Cuando termina la actividad animada, reevaluar el plazo contra el último input o evento aceptado.
2. Resolver primero visibilidad y dibujos por demanda. La cámara manual, sus teclas e inercia usan el camino actual de rAF consecutivos. Mantener la ruta de 60 de F10d, los vuelos de cámara existentes, el cierre de pulsos y la prioridad de carga de mallas. Con ambiente habilitado, usar `fps` (24 por defecto) para giro automático elegible, actividad reciente y eventos fuera de F10d. En reposo aplicar la opción B del punto 5. Preservar `worldClocks` y los tres interruptores, incluido el reloj global que sigue animando los haces con los interruptores apagados.
3. Programar la cadencia de ambiente activo desde un plazo absoluto de presentación. Despertar en el siguiente rAF ante el primer input o evento válido. Ante un atraso, avanzar al próximo plazo futuro y dejar una sola solicitud pendiente. El plazo de ambiente no limita las presentaciones de cámara manual, teclas o inercia. En esas rutas se conservan `OrbitControls.update()` por rAF y el cuadro final. Los vuelos y los eventos siguen leyendo el tiempo monotónico.
4. Cancelar temporizador y rAF al ocultar o minimizar. Volver a decidir el régimen al restaurar y pedir un cuadro inmediato. Preservar cámara explícita y los dibujos por demanda con movimiento reducido, 0 FPS o ambiente apagado.
5. Opción B. Con ambiente habilitado y sin actividad durante 15 s, alinear el temporizador de reposo con el próximo paso de la fase de `worldClocks` (12 Hz). Recordar el último paso efectivamente presentado. Si el rAF se ejecuta antes del cambio de paso, esperar al siguiente refresco y mantener la solicitud de ese paso. Presentar una vez por paso nuevo y no encolar cuadros antiguos. Registrar el paso al completar la presentación final, también cuando se renderiza por demanda. Un dibujo inmediato por input, evento, invalidación o restauración conserva prioridad y actualiza o reinicia el estado del paso según corresponda. Al entrar o volver a reposo, alinear con la fase vigente. Con una preferencia positiva inferior a 12, respetar su tope y usar el reloj vigente, por ejemplo 6 FPS. Con 0, movimiento reducido o ambiente apagado se mantiene el dibujo por demanda.

## Riesgos y casos borde

- El amortiguamiento de `OrbitControls` se aplica por llamada. Preservar la frecuencia de actualización y presentación manual y comparar dos arrastres reproducibles.
- La cámara manual con `orbit.change` solicita un cuadro al refresco siguiente. Probar entrada frecuente durante AC3 y comprobar que esa ruta no introduce cuadros a 60 en el giro automático.
- Un temporizador relativo a cada rAF acumula la cuantización del monitor. Los plazos absolutos mantienen el promedio aun cuando se alternan intervalos de dos y tres refrescos a 24 cuadros/s en un monitor de 60 Hz.
- En reposo, un plazo absoluto de 12 FPS con un origen independiente puede repetir o saltear pasos por desfase. Comparar el paso real que entrega `worldClocks` con el último presentado. La carga puede retrasar un refresco. Medir y reportar los huecos de la traza de reposo y la mejora de GPU frente a la base.

## Orden de implementación

1. En `ui/src/scene/index.ts`, centralizar el registro de actividad en los puntos de input de cámara, `relay()` y `setWorld()`/foco cuando cambian de verdad. Reutilizar `AUTO_IDLE_MS`.
2. En `schedule()` y `draw()`, separar el despertar inmediato de las solicitudes con plazo. Retener una sola solicitud pendiente y evaluar la elegibilidad del giro automático con el mismo predicado que actualiza la cámara. Preservar la presentación y el paso de cámara manual por rAF. Aplicar el plazo absoluto a giro automático, actividad reciente y eventos fuera de F10d. Separar el reposo alineado a `worldClocks` y su registro del último paso. Dividir los casos de prueba por ritmo para cubrir demanda, un rAF temprano y restauración. Conservar el camino F10d, la prioridad de subida de mallas y el último cuadro de transiciones.
3. En `setAmbient()`, `setMinimized()` y `visibilitychange`, invalidar solicitudes al dejar de ver la escena, detectar cambios de preferencias y reprogramar al quedar visible.
4. En `scripts/test-ambient.mjs`, fijar 24 explícitamente en los nuevos casos, porque el IPC DEV entrega 12. Usar el reloj y los contadores actuales para probar límites, retorno a actividad tras al menos 15 s y casos de AC7. Ejecutar AC6 y comparar en Tauri CPU/RAM con `scripts/measure-resources.ps1 -ProcessId <PID> -Seconds 60 -SampleMemory`, GPU 3D en el mismo árbol, cuadros WebGL2 y captura por ventana. Guardar los datos antes y después con sus hashes y el veredicto por AC. Ejecutar la comparación AC8b con `quant.py` y documentar las dos ubicaciones autorizadas del README. Adjuntar al PR el log de la suite local completa de ambiente y la evidencia de AC8 para revisión de Alejo. Los instrumentos de AC8 se preparan en QA local. Cualquier corrección en producción por un hallazgo de AC8 requiere un ciclo autorizado.

## Preguntas y supuestos

La cámara manual de la base solicita rAF consecutivos y alcanzó 59,98 cuadros/s. AC3 usa esa medición junto con la traza del gesto y la revisión visual. La aprobación de Alejo habilita la implementación de la opción B sobre `4d7e79b`.

## Memory

Registrar la política en ADR 0032 después de verificarla. La lección candidata es medir presentaciones reales cuando un temporizador se encadena con rAF, porque el valor configurado y la cadencia observada difieren en Windows.

## Revisions

- 2026-12-19 · Alejo aprobó conservar la cadencia actual de cámara manual, teclas e inercia, con ≥55 cuadros/s a 60 Hz. Fijó 24 cuadros/s para giro automático, actividad reciente y eventos fuera de F10d, y mantuvo 60 para F10d y 8 como primer objetivo de reposo.
- Si AC1 falla, medir primero a 6 cuadros/s en reposo. Ante otra falla, probar la omisión de presentaciones demostrablemente idénticas y medir de nuevo. Si la meta sigue sin cumplirse, registrar BLOQUEO.
- Ejecutar `test:ambient` completo en local y adjuntar el log al PR. GitHub Actions lo excluye.
- Confirmar estética intacta con AC8. La comparación usa un cuadro quieto idéntico al píxel y una secuencia de agua y haces con revisión visual de Alejo. Un ajuste que altere lo visible termina en BLOQUEO.
- Opción B aprobada sobre `4d7e79b`. Reemplaza la meta anterior de GPU y la secuencia de ajustes a 8/6 FPS por un cuadro por paso de `worldClocks`, AC1 y AC2 revisados y verificación cuantitativa AC8b. AC3–7, AC8a y AC8c mantienen sus condiciones. README autorizado en dos ubicaciones.
