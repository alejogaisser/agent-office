# S17 · Recursos, regresión de v2 y README

## Handoff

### Goal

Comprobar los presupuestos del release actual, la cámara y el render bajo demanda, y ajustar la documentación pública a lo que hace la app.

### Context

Base integrada `5f35a61` de S1–S11, con S12 salteado. Verificación adelantada posterior a S16. Repetir las pruebas aplicables cuando estén S13–S15 y sus opciones. El usuario aprobó el 4 % de CPU visible por defecto para AC67, según la entrada de Claude del 28/11 y las decisiones de `build/slices.md`.

### Constraints

- Usar el release de Windows y perfiles sintéticos. Medir el árbol propio por PID y anotar la carga total del sistema. Coordinar cualquier interferencia de foco o pantalla por Obsidian.
- Mantener los límites aprobados: 4 % visible por defecto, 0,3 % minimizada, 500 MB de memoria privada total y 40 MB de host. En `ambientFps: 0` valen 1,0 % trabajando y 0,3 % en reposo. En el piso cargado se conservan 400 draw calls y la cámara fluida.
- La parte de AC29 con ambas opciones activas se documenta `NOT VERIFIED` hasta que existan. Registrar por separado una medición fuera de presupuesto o una pasada inválida por interferencia.
- Registrar cualquier fallo de código de otro carril en Obsidian para que lo tome Claude.

### Files to touch

- `docs/product/agent-office-utilidad/build/S17-plan.md` y scripts o datos descartables en `target/qa-s17/`.
- `scripts/measure-resources.ps1` con el permiso de Claude del 01/12, para aceptar PID explícito con argumentos nombrados y mantener el modo existente. Si corresponde, mostrar los conteos de red por host y WebView2 con campos adicionales.
- `README.md` con el permiso de Claude del 01/12, solo las afirmaciones de privacidad, persistencia y consumo que se comprueben en el código y el release actual.

### Out of scope

Implementar opciones opt-in, editar el simulador canónico o cambiar cámara, escena, notificaciones o políticas de privacidad.

### Acceptance criteria

- AC29 (US1–US15): Presupuestos. Check: v1-AC15 con el panel abierto y con la app minimizada mientras detecta esperas, y v2-AC22 con el panel abierto, con las opciones opt-in apagadas y otra vez con las dos activas. Pass: con la vida ambiente por defecto, la CPU visible cumple AC67 (3,0 % o menos). Con `ambientFps` en 0 (modo de bajo consumo), sigue valiendo v1-AC15: 1,0 % o menos con agentes trabajando y 0,3 % o menos en reposo. Minimizada, 0,3 % o menos en los dos modos. Memoria privada total de 500 MB o menos y del host de 40 MB o menos.
- AC30 (US1–US7): Regresión de v2. Check: `cargo test -p office-core`, `npm --prefix ui run build` y los v2-AC de render bajo demanda (v2-AC20) y de cámara (v2-AC19), con el panel abierto a 1200x760 y colapsado a 900x600. Pass: todo pasa; el overlay F3 muestra `fit ok` en los dos tamaños, y con el panel abierto, `ambientFps` en 0 y sin cambios no se dibujan frames.
- AC31 (US1–US7): El README dice la verdad. Check: leer `## Data access and privacy`. Pass: menciona las notificaciones de Windows y qué muestran (título y motivo, sin contenido), que Windows puede guardarlas en su centro de notificaciones, el log de uso (qué guarda, dónde y cómo apagarlo) y que el % del límite es una estimación. Además, la frase «Nothing is persisted» se reescribe para que sea exacta.
- AC221: Medición por PID sin ambigüedad. Check: correr `scripts/measure-resources.ps1 -ProcessId <PID propio> -Seconds 60` con otra instancia abierta, y repetir el modo previo con el nombre único de otra copia de QA. Pass: cada muestra corresponde al árbol esperado, el formato existente sigue siendo válido y un PID inválido falla en vez de elegir otro proceso.
- AC222: Registrar qué umbral y configuración se aplicaron a cada corrida. Check: guardar el commit, hora, PID, DPI, `ambientFps`, estado del panel, escenario, duración y carga total de Windows junto a cada JSON. Pass: las mediciones con 24 y 0, visibles y minimizadas, se pueden comparar sin deducir su configuración del nombre de la carpeta.

## Diseño y verificación

1. AC29 conserva el literal del spec. Para evaluar la corrida visible por defecto aplicar el 4 % vigente de AC67. Medir 60 s por estado con la ventana visible sin foco y panel abierto: 24 fps por defecto en `static`, y `ambientFps: 0` con un agente trabajando y con todo en reposo. Medir minimizada 60 s en ambos modos mientras entra una espera sintética. Confirmar la espera al restaurar y que el minimizado no se revirtió durante la medición.
2. Para memoria, visitar cada piso de cada edificio de `multi-team` durante 5 min con el panel abierto. Anotar el pico de memoria y la diferencia de geometrías entre dos recorridos completos. Comprobar el piso de `overflow` con F3 y el límite vigente de 400 draw calls. Reportar la pasada con opt-in apagadas y la parte pendiente con ambas activas.
3. Para AC30 ejecutar core, workspace offline, build de UI y release. Hacer la cámara y render bajo demanda a 1200x760 y 900x600 con estados de panel correspondientes. Revisar cuatro giros, vuelta a la vista inicial, zoom y restauración con Fit. En el piso Software de `multi-team`, comparar F3 antes y después de 30 s sin cambios con `ambientFps: 0` y otros 30 s minimizada, usando el contador del renderer y una captura propia.
4. Para AC31 comprobar fuentes de título y texto de notificaciones, almacenamiento de Windows, ruta y opción `usageLog`, logs de la app y caché del runtime. Contrastar el texto del límite con su fuente estimada y explicar la alerta de cuota y el carácter en memoria del flujo. Ajustar únicamente las secciones afectadas y repetir la lectura de principio a fin.
5. Guardar los resultados por criterio, incluyendo estado de la parte adelantada y evidencia para repetirla sobre los opt-in.

## Verificación adelantada

Release de `dea00d2`, perfiles sintéticos y DPI 144. Los JSON de cada pasada están bajo `target/qa-s4b-visual/s17-*/`. Los logs de compilación y la comprobación del selector están en `target/qa-s17/`.

### AC29 y AC222

Cada muestra midió 60 s el árbol de su propio PID. Las dos instancias minimizadas siguieron ocultas durante la medición y mostraron la pregunta sintética al restaurar.

| Pasada | CPU propia | RAM privada del árbol | RAM privada del host | CPU del sistema inicio → fin |
| --- | ---: | ---: | ---: | ---: |
| Visible con vida ambiente por defecto | 1,55 % | 233 MB | 6,8 MB | 11 → 15 % |
| Visible, trabajando, `ambientFps: 0` | 0,31 % | 216,1 MB | 6,1 MB | 24 → 9 % |
| Visible, en reposo, `ambientFps: 0` | 0,16 % | 238,3 MB | 6,3 MB | 35 → 7 % |
| Minimizada con vida ambiente por defecto | 0,10 % | 232,9 MB | 6,1 MB | 16 → 23 % |
| Minimizada con `ambientFps: 0` | 0,09 % | 223,8 MB | 7,0 MB | 20 → 19 % |

En cinco minutos de `multi-team` se hicieron 30 visitas a 15 combinaciones de edificio y piso. CPU propia 1,57 %, con carga total de 22 → 11 %. Pico muestreado de 270,2 MB privados en el árbol y 6,9 MB en el host. Las 14 geometrías se conservaron en las dos vueltas. Evidencia en `s17-multi/resources.json` y `f3.json`.

En Software de `overflow` se vieron 109 draw calls y `fit ok` en los tres encuadres de `s17-overflow/f3.json`. **AC29 PASS para la base disponible**. La pasada con ambas opciones activas se repetirá cuando existan. **AC222 PASS** con `runtime-s17.json`, `measure-start.json`, `resources.json` y `system-cpu.json` por corrida, que registran identificador, configuración, FPS, pantalla y carga.

### AC30 · PASS

- `s17-camera-open-direct/` a 1200×760 con el panel abierto y `s17-camera-closed/` a 900×600 con el panel colapsado. En ambas, `camera-start.png` y `rotation-4.png` muestran la misma orientación inicial. Los cuatro giros conservaron `fit ok`, las capturas de zoom muestran los dos extremos y el botón Fit recompuso el encuadre. `renderer.ts` fija giros de 90° en 300 ms y un zoom de 0,6× a 2,5×.
- Cada `renderer-summary.json` registra 0 frames en 31 s de reposo visible y 0 durante otros 31 s con la ventana minimizada, medidos antes de restaurar. Al restaurar se dibujaron dos frames.
- Pasaron el build de UI y el release sin bundle. La batería de core del mismo código pasó completa en S16. La repetición de S17 omite el test heredado que crea un archivo ficticio con extensión `.key`. En `workspace-summary.json` constan 191 pruebas verdes, dos ignoradas y una filtrada. `core.log` y `workspace.log` tienen la ejecución completa.

### AC31 y AC221

- AC31 PASS. `README.md` documenta los distintos textos de aviso, su posible almacenamiento por Windows, la ruta y el interruptor del log de uso y la estimación ponderada de la ventana de 5 h. Describe las escrituras locales de logs y el caché de WebView2. La configuración se lee desde APPDATA.
- AC221 PASS. `process-selector.json` muestra dos procesos propios simultáneos. El PID explícito coincide, el modo por nombre conserva los cuatro campos previos y un PID inexistente falla. El conteo incluye el descendiente de consola de cada proceso de prueba. `s17-visible-default/name-compatibility.json` confirma el modo por nombre sobre la app y `pid-network.json` muestra el PID de esa app, siete procesos y los tres contadores de red en cero.

## Memory

- El presupuesto visible de AC29 hereda el 4 % aprobado de AC67. Los límites de bajo consumo no cambian.
- Los 0 frames se comprueban con el contador. Una captura solo prueba la vista en ese instante.
