# S4b visual · Acción de cada persona y pisos sin agentes

## Handoff

### Goal

Mostrar el rol y la acción actual al pasar el mouse por una persona. Atenuar los pisos sin agentes en la barra lateral y al abrirlos en la escena.

### Context

S4b visual parte de `graphics` en `5ee3550` y depende de S4 según `build/slices.md`. El plan queda sujeto a aprobación del usuario antes de implementar. La UI ya tiene un tooltip con selección de personas por raycast y datos de Snapshot/Delta. Las filas de piso hoy se atenúan según `activeTeams`, que puede incluir un piso con solo agentes terminados. La escena muestra un solo piso a la vez y los cuartos ya tienen iluminación por estado.

### Constraints

- Usar `AgentView.role.label`, `activity`, `toolName` y `target`. La actividad se expresa en castellano. El nombre del rol y los controles existentes conservan sus etiquetas.
- Conservar el estado «te espera» en texto, las flechas de traspaso, la selección y el foco por `data-id` y `data-team`. El piso vacío sigue disponible con mouse y teclado.
- El tooltip usa una placa de alto contraste y deja libres el marcador, las píldoras y el rótulo de la escena. La atenuación de piso se aplica solo al canvas, con el mismo encuadre y sin alterar las placas HTML.
- Mantener la escena procedural low poly, el renderer bajo demanda y los presupuestos acordados en Obsidian. CPU visible hasta 4 %, minimizada hasta 0,3 %, memoria privada total hasta 500 MB y host hasta 40 MB, hasta 400 draw calls, tope de 60 fps en animaciones y reposo de 24 fps por defecto solo visible. Con ambiente apagado o minimizada, el tooltip y la atenuación no solicitan frames 3D propios.
- Implementar solo después de la aprobación textual registrada en Obsidian y de verificar la dependencia de S4.

### Files to touch

- `ui/src/tooltip.ts` para texto, posición y ciclo de vida del tooltip existente.
- `ui/src/scene/floor-occupancy.ts` para compartir la regla de ocupación entre escena y barra lateral.
- `ui/src/scene/office.ts` y `ui/src/scene/renderer.ts` para indicar el estado y atenuar el canvas del piso seleccionado.
- `ui/src/sidebar.ts` solo en filas de piso, con el permiso específico de Claude. Usar la clase `dim` existente y texto «Sin agentes». Identificar el agregado con `// graphics:`.
- Este plan y pruebas temporales bajo `target/qa-s4b-visual/`.

### Out of scope

Filtrado de sesiones viejas o archivadas, cambios de core, tipos o IPC, notificaciones, marcador, panel y píldoras. Rediseño de la barra lateral, cambios del catálogo y colapso o reordenamiento de pisos. La versión propuesta usa atenuación porque mantiene cada piso accesible sin introducir otro control.

### Acceptance criteria

- AC208: El tooltip muestra rol y acción actual. Check: en Software, pasar el mouse por un Coder que edita `src/panel.ts`, uno que lee una ruta Windows y un agente sin target. Mantener el puntero sobre el Coder mientras un delta cambia su acción. Pass: se ve «Coder · editando panel.ts», «leyendo» con el nombre del archivo y una acción comprensible para el agente sin target. El contenido refleja el delta en el siguiente refresco del tooltip, dentro de 1 s. Las rutas de archivos se reducen al nombre, los demás targets quedan acotados a 60 caracteres y los textos se insertan como texto plano.
- AC209: El tooltip funciona como parte de la escena. Check: con el panel abierto y colapsado, probar el borde del canvas y una persona cerca del marcador o una píldora. Luego mover el puntero fuera, cambiar de piso, quitar al agente por delta y minimizar. Pass: el rótulo cabe y se recoloca fuera de los controles protegidos, o se oculta si no hay espacio libre. El marcador y las píldoras se leen y conservan sus clics. El tooltip se cierra al salir del objetivo y, a más tardar en el siguiente refresco, cuando el agente deja de estar en la escena o la ventana pasa a estar oculta. El temporizador existente solo corre mientras hay un tooltip visible.
- AC210: La barra y la escena distinguen piso vacío de piso ocupado. Check: en `multi-team` o una copia temporal equivalente, comparar un piso vacío, uno con un agente esperando, uno con solo un ✓ de trabajo terminado y General en una sesión con Main solo. Abrir el vacío y, sin cambiar de selección, agregar y retirar un agente por delta. Pass: vacío y solo ✓ quedan atenuados y se identifican con «Sin agentes». Un agente en espera cuenta como presente y Main cuenta donde la escena lo dibuja. Ambas superficies reflejan los deltas y mantienen selección, rótulos y encuadre.
- AC211: Los cambios visuales preservan navegación y reposo. Check: enfocar un piso vacío con Tab, abrirlo con Enter, provocar un delta y un traspaso y comprobar el foco y la flecha. Repetir puntero sobre una persona y piso vacío con `ambientFps: 0`, sin deltas, y medir F3 durante 30 s. Pass: el foco conserva sesión y piso, la flecha aparece y expira con la lógica existente, el edificio sigue mostrando la espera en texto y el contador de frames no crece durante el tramo estable.

- AC75 (US17, US18, US19): La escena se sigue leyendo bien. Check: a 1200x760, en el piso Software de `overflow`, con la hora de prueba en 12:00 y en 00:30, y el escenario de AC1 activo. Pass:
  - Una persona sentada mide 16 px de alto o más en pantalla.
  - Los rótulos de los cuartos tienen 12 px o más y ninguna decoración los tapa.
  - El marcador de espera (AC3) y las píldoras (AC56) se ven enteros, sin quedar tapados por la decoración ni perderse con la luz de la noche.
  - v2-AC19 (`fit ok` a 1200x760 y 900x600) sigue pasando con los pisos nuevos.

## Diseño y pasos

1. Reusar el raycast y el refresco que ya existen. Traducir `activity` y discriminar por herramienta solo cuando aporte precisión. Mantener tiempo activo y tokens en líneas secundarias. Acotar el tamaño a la escena y buscar posición a un lado del puntero que no intersecte el marcador, las píldoras ni el rótulo. Revalidar el objetivo y la posición con el refresco existente para evitar datos obsoletos cuando cambia el edificio, el piso, la cámara o el tamaño. Usar hit real de persona, incluido el caso de dos personas próximas.
2. Compartir una regla de ocupación que siga a las personas representadas en el piso. Una persona de equipo con actividad distinta de `done` ocupa el piso si tiene cuarto o el alojamiento alternativo que usa la escena. Main usa la regla actual de presencia por piso. Un ✓ conserva su función de recuento. Los traspasos temporales conservan su animación y sus flechas.
3. Mantener las cinco filas en su orden y añadir la indicación solo a las vacías. Aplicar un brillo inicial de 82 % al canvas del piso vacío a través del renderer, actualizarlo solo cuando cambia ese estado y restaurarlo al seleccionar un piso ocupado o limpiar la escena. Añadir «Sin agentes» al rótulo del piso vacío. Ajustar el valor visual durante la implementación si AC74 o AC75 lo requiere.
4. Verificar el release en Windows PowerShell 5.1 con directorio Cargo propio, simulador copiado, perfiles temporales de Claude, APPDATA y WebView2. Enviar interacciones a la ventana propia, capturar por HWND y guardar F3, capturas y salida de `measure-resources.ps1` con CPU total del sistema. Repetir AC64–AC67, conteos de decoración de S10 y las regresiones de S11 que afectan luz y legibilidad (AC72, AC74 y AC75). Correr `cargo test -p office-core` y el build de UI. Registrar resultado y evidencia por criterio después de implementar.

## Revisions

- El usuario indicó «ponete a trabajar» después del PEDIDO del plan. Se registró el comienzo en Obsidian. La UI de la base integrada ya tiene el contrato de datos que necesitan ambas funciones. Se adelanta esa implementación independiente y queda pendiente la verificación con S4 integrado.

- Ciclo 1. En el release a 1200×760 y DPI 144, el texto «Sin agentes» en la línea del nombre se cortó en Content, Product y General. Usar una segunda línea y mantener legible el contraste de las filas atenuadas.

- Ciclo de integración 1. Con maxDoneShown en 24, el historial mantiene Game en activeTeams. La escena dibujaba allí a Main aunque el único agente de Game ya había terminado. Compartir la presencia de Main entre la atenuación y el dibujo: Main aparece donde hay un subagente presente, o en General si no hay ninguno. Conservar el tally y el marcador del piso seleccionado.

## Resultados de la verificación independiente

Release offline de Tauri sobre Windows a 150 % (DPI 144). Se usaron instancias propias con Claude, APPDATA y WebView2 temporales. Las rutas de evidencia son relativas a `target/qa-s4b-visual/`. La verificación conjunta con S4 queda pendiente hasta que esté disponible en `graphics`.

| Criterio | Resultado | Evidencia |
| --- | --- | --- |
| AC208 | PASS | `s4b-final-night/hover-labels.txt` y capturas muestran «Coder · editando panel.ts», «Tester · leyendo spec.md» y el cambio a «Coder · leyendo changed.md» con el puntero inmóvil, dentro del primer segundo de la nueva actividad. `pure-checks.txt` cubre acción sin target, basename de Windows, estado de espera sin target obsoleto y tope de 60 caracteres. |
| AC209 | PASS | `lifecycle-removal-and-click/lifecycle.json` y capturas verifican hover con panel abierto y colapsado, desaparición al salir, minimizar y retirar al agente por delta. El marcador abre el panel y la píldora selecciona el edificio de la espera. `hover-clean.png` y `collapsed-hover.png` muestran las placas sin solapamiento y los rótulos legibles. |
| AC210 | PASS | `s4b-final-night/` y `s4b-reverse/` muestran Game vacío, ocupado y vacío nuevamente después de un delta de finalización. F3 mantuvo `fit ok (95%)`. La escena y las filas indican «Sin agentes». El estado de solo recuento ✓ sin residente se comprobó en el predicado con datos sintéticos y Main solo se comprobó en General con `static-final/static-visible.png`. |
| AC211 | PASS | `keyboard-final-r4/keyboard-relay.json` confirma Tab, Enter, foco en Game y flecha de Product que expira. `s4b-final-night/f3.json` registró 18 → 18 frames en 31 s con `ambientFps: 0`. La espera del edificio sigue en texto en las capturas del escenario. |
| AC75 | PASS | `visual-ac1-{day,night}/software-clean.png` muestra personas, rótulos, marcador y píldora. Se conservan el ajuste visual del avatar y los rótulos de S11. F3 dio `fit ok (95%)` a 1200×760 y 900×600. |

### Regresiones

- AC64. Rotación, zoom, seis caminantes y cambio de piso alrededor de 60 fps en ambos tamaños. p95 final ≤17,9 ms y 0 % de frames lentos en las pasadas finales. Evidencia en `rotation-final-{normal,max}/`, `zoom-final-{normal,max}/`, `walk-final-normal/`, `walk-max/` y `floor-{normal,max}/`. El recorrido normal inicial de caminantes registró un frame lento (1,3 %), y la repetición pasó con el mismo release. La compuerta de 60 Hz de S11 se conserva.
- AC65–AC66. En reposo visible F3 registró alrededor de 24 fps. La prueba con ambiente apagado mantuvo su contador. En minimizada se recibió una espera sintética que se reflejó al restaurar. La prueba nativa de accesibilidad y oclusión completa queda en S9.
- AC67. Las tres mediciones respetaron el presupuesto. Software en `overflow` llegó a 109 draw calls en esta prueba. La recorrida registró 30 visitas y 14 geometrías tanto en la primera como en la segunda vuelta. Se conservaron los conteos de decoración de los cinco pisos.
- AC72 y AC74. Las capturas a las tres horas conservan las relaciones de brillo de S11. La menor relación iluminado/atenuado fue 1,68× y la menor atenuado/oscuro fue 2,51×. El contraste de rótulos fue 10,27:1 (`luminance.json`). En `no-frame-clock/` el cambio de hora con ambiente apagado dio 3 → 3 frames durante 31 s. El siguiente delta causó el frame 4 y aplicó 19:30.
- Pasaron `cargo test --offline -p office-core`, `npm.cmd --prefix ui run build` y el release offline en el target propio.

| Pasada | CPU propia | RAM privada | Host | CPU total inicial/final |
| --- | ---: | ---: | ---: | ---: |
| `static-final/`, 60 s visible sin foco | 1,14 % | 234,7 MB | 6,1 MB | 18 % / 36 % |
| `minimized-final/`, 60 s minimizada con espera simulada | 0,05 % | 226,1 MB | 6,2 MB | 26 % / 16 % |
| `multi-final/`, 5 min | 1,34 % | 264,1 MB | 6,7 MB | 14 % / 16 % |


## Verificación conjunta con S4

Base integrada 650d820, que contiene S4 c463082 y S4b visual ace5d47. Release Windows con el ajuste de presencia de Main en esta rama. DPI 144. Pruebas con raíz de transcripts, APPDATA y WebView2 aislados. Evidencia relativa a `target/qa-s4b-visual/`.

| Criterio | Resultado | Evidencia |
| --- | --- | --- |
| AC208 | PASS | En `joint-final-occupancy/hover-labels.txt` se ven Coder editando panel.ts, Tester leyendo spec.md y luego Coder leyendo changed.md con el puntero quieto. El cambio se observó en 841 ms desde el disparo sintético. Las pruebas puras de la pasada anterior cubren el agente sin target y el truncado. |
| AC209 | PASS | `joint-r2-lifecycle-removal/lifecycle.json` confirma hover con panel abierto y cerrado, salida de puntero, limpieza al minimizar y al retirar el agente, y clics del marcador y la píldora. Las capturas muestran la placa fuera de los controles. |
| AC210 | PASS | `joint-final-occupancy/game-empty-labels.txt` contiene simultáneamente «5 Game Sin agentes», «Programmer ✓1» y «floor 5 Game · 0 people · Sin agentes», con `maxDoneShown` en 24. Las capturas y F3 muestran Game vacío, ocupado y vacío después del retorno. Una comprobación de la función cubrió Main solo en General, un agente en espera y el piso que conserva solo un ✓. |
| AC211 | PASS | `joint-r2-keyboard/keyboard-relay.json` confirma Tab y Enter, foco en Game y flecha Product que aparece y expira. `joint-final-occupancy/f3.json` registra 19 → 19 frames en 31 s con ambiente apagado. |
| AC75 | PASS | `joint-r2-ac1-day/` y `joint-r2-ac1-night/` muestran la sesión trabajando, el marcador de Pregunta y la píldora Terminó completos. Se conserva la altura del avatar y los rótulos de 12 px CSS. F3 registró `fit ok (95%)` a 1200×760 y 900×600 en ambas fases. |

Pasaron el build de UI, las 128 pruebas activas del core y el release offline. El test de S4 del informe duplicado cuando falta `toolUseId` sigue ignorado en la base integrada. F3 registró 60,0 fps en el cambio de piso de la prueba de ocupación y 109 draw calls en Software. En el recorrido de 30 visitas se guardó texto F3 en 26, todas con 14 geometrías y ajuste correcto.

| Pasada | CPU del árbol propio | RAM privada total | Host | CPU del sistema inicio / fin |
| --- | ---: | ---: | ---: | ---: |
| `joint-final-static/`, 60 s visible sin foco | 1,37 % | 233,2 MB | 6,1 MB | 21 % / 29 % |
| `joint-final-minimized/`, 60 s | 0,06 % | 225,2 MB | 6,0 MB | 17 % / 9 % |
| `joint-final-multi/`, 5 min | 1,73 % | 259,3 MB | 6,6 MB | 18 % / 18 % |

La primera ronda detectó el error de ocupación de Game. Se corrigió en el primer ciclo de código. Los reintentos de QA aislaron las limitaciones de F3, la entrega de Tab y el tiempo de espera del delta con el mismo release corregido.


## Memory

- El tooltip y el cableado de datos ya existen. El trabajo parte de esa interacción.
- `activeTeams` determina dónde aparece Main e incluye equipos con agentes terminados. Por eso la ocupación visual necesita además la regla de personas efectivamente representadas.
- En la escena se ve un piso por vez. Atenuar el canvas permite indicar que está vacío y conservar el acceso a sus cuartos, rótulos y señales de espera.
