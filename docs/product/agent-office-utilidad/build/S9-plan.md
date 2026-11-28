# Handoff de S9 · Fluidez y presupuestos

## Objetivo

Mantener la cámara y las caminatas a 60 fps. Darle vida a la oficina a 24 fps de forma predeterminada y medir el costo en un build release.

## Contexto

Worktree `C:/dev/agent-office-graphics`, rama `graphics`, base `dd5b5d9`. El renderer ya dibuja bajo demanda y limita el pixel ratio a 1. El host informa la minimización y el WebView informa `document.hidden`. La oclusión total se clasifica con la prueba de AC65. La configuración actual entrega 2 fps por defecto y el frontend requiere un agente trabajando para iniciar el ambiente.

## Restricciones

Aplican Common constraints de slices.md, US17, A15 y R12 del spec y la Dirección visual. Si falla el rendimiento maximizado, seguir el orden de AC64 y medir entre cambios. Usar PowerShell 5.1, dependencias locales, un target de Cargo propio y directorios temporales para Claude y APPDATA. Cerrar solo procesos iniciados para la prueba. Cualquier edición de archivos fuera de escena requiere coordinación previa en Obsidian.

## Archivos

- `ui/src/scene/renderer.ts`, `ui/src/scene/office.ts`, `ui/src/scene/person.ts`, `ui/src/scene/floorplan.ts` y `ui/src/scene/props.ts` para la cadencia y los objetos ambientes.
- `ui/src/debug.ts` para las métricas, `ui/src/main.ts` para activar el ambiente en cualquier piso visible y `crates/office-core/src/config.rs` para el valor predeterminado. Sujetos a coordinación.
- El ADR `docs/decisions/0008-graphics-cadence.md`, con la decisión del usuario del 2026-11-18 y su alcance sobre ADR 0004. Coordinar la numeración antes de escribirlo. El ADR 0007 existente documenta las esperas.
- `scripts/simulate.mjs` y `scripts/measure-resources.ps1` como entradas de prueba. La base solo ejecuta un caminante a la vez en `walk`. Preparar una variante en temporal para seis caminantes conservando el simulador versionado.
- `docs/product/agent-office-utilidad/build/S9-plan.md` y evidencias de S9 en el directorio de prueba.

## Fuera de alcance

S10, S11, el marcador, las píldoras, el procesamiento de sesiones y las opciones de red. Repetir los presupuestos con decoración y sombras al cerrar sus slices.

## Criterios de aceptación

- AC64 (US17): Las animaciones van a 60 fps, y nunca a más. Check: escenario `overflow` (12 personas) en el piso Software, primero a 1200x760 y después con la ventana maximizada con el escalado de Windows al 150 % (el DPI con que se midió el ADR 0004). En cada tamaño, medir por separado: 4 rotaciones de cámara, zoom con la rueda de punta a punta, el escenario `walk` con 6 caminantes a la vez y un cambio de piso. Repetir una rotación en un monitor de 120 Hz o más; si no hay ninguno disponible, revisar en el código que el bucle de animación limita a 60 fps. Pass:
  - En cada animación, `fps` medio de 58 o más, `frameMs p95` de 20 ms o menos y `slowFrames` del 1 % o menos de los frames.
  - En el monitor de 120 Hz o más, `fps` no pasa de 61.
  - Si falla con la ventana maximizada, se recorta en este orden, midiendo después de cada paso y sin bajar nunca el objetivo de fluidez: (1) un tope a la resolución interna de render (pixel ratio, sin bajar de 1,0); (2) sombras más simples (si se usa un shadow map, se pasa a sombras de contacto, A17); (3) menos detalle en la vida ambiente (menos objetos animados); (4) menos densidad de decoración.
- AC65 (US17): La vida en reposo respeta su tope y no corre minimizada. Check: con `ambientFps` por defecto (24, configurable de 0 a 30), la ventana visible sin foco y sin animaciones, contar `frames` durante 30 s con al menos un agente trabajando y otra vez sin ninguno. Después, minimizar 30 s. Después, restaurarla y taparla del todo con otra ventana maximizada durante 30 s, midiendo también con `measure-resources.ps1`. Por último, poner `ambientFps` en 0 y esperar 30 s visible. Pass:
  - Visible: se ve vida suave (personas tecleando, pantallas que titilan, plantas que se mueven) y `frames` crece entre 684 y 756 (24 × 30 ± 5 %), sin pasar nunca de 30 por segundo.
  - Minimizada: `frames` no crece (0).
  - Tapada (regla de «visible» en Constraints): si WebView2 o Windows informan la oclusión, `frames` no crece (0). Si el architect comprobó que la oclusión no se informa de forma confiable, la vida sigue y `cpuPercent` queda en 3,0 % o menos. El plan dice cuál de los dos casos aplica.
  - Con `ambientFps` en 0: 0 frames sin cambios, como v2-AC20, también cuando cambia la luz de la hora (AC72).
- AC66 (US17, borde): Se respeta la preferencia de menos movimiento. Check: apagar en Windows Configuración > Accesibilidad > Efectos visuales > «Efectos de animación» y abrir la app. Pass: la vida en reposo se detiene (0 frames sin cambios, como con `ambientFps` en 0, también cuando cambia la luz de la hora). Las caminatas de traspaso y los movimientos de cámara siguen funcionando.
- AC67 (US17): Presupuestos con la oficina nueva. Check: `measure-resources.ps1` durante 60 s con el escenario `static` y un agente trabajando, ventana visible sin foco, vida ambiente por defecto. Después, 60 s minimizada mientras detecta esperas. Después, 5 min de `multi-team` visitando cada piso de cada edificio. Por último, contar `calls` en el piso más cargado de `overflow`. Pass:
  - `cpuPercent` de 3,0 % o menos visible y de 0,3 % o menos minimizada.
  - `privateMB` de 500 o menos y `hostPrivateMB` de 40 o menos (ADR 0004).
  - `calls` de 400 o menos por frame, contando todas las pasadas: también la del shadow map, si se usa uno (A17). Con sombras de contacto, sus mallas cuentan como cualquier otra. Para lograrlo, la decoración repetida usa instancias o geometría combinada.
  - Después de visitar los 5 pisos dos veces, `geometries` es como mucho el valor de la primera vuelta + 10 (sin fugas, como v2-AC22).

- AC200. Con `ambientFps` omitido, el host entrega 24. La configuración mantiene el valor explícito 0 y el renderer limita los valores mayores al máximo de 30.
- AC201. F3 muestra fps, frameMs p95 y slowFrames a partir de muestras de frames renderizados. Abrirlo y refrescar sus métricas no solicita render 3D.
- AC202. Compilan la UI y el release de Tauri. Pasa `cargo test -p office-core` usando el target propio.

## Implementación y verificación

1. Separar invalidaciones, animaciones y ambiente. Cubrir el zoom de rueda y el cambio de piso con transiciones breves en el mismo bucle que la rotación y las caminatas. Usar el reloj de rAF para limitar las animaciones en pantallas rápidas sin descartar un refresco normal de 60 Hz por redondeo. Mantener la pausa al ocultarse y reanudar con el estado actualizado.
2. Respetar `prefers-reduced-motion` en ambiente. Aprovechar la geometría y los materiales existentes para el tecleo, el titileo y una planta animada por piso.
3. Registrar intervalos reales de frames en F3, distinguir animaciones de reposo y reiniciar la muestra con Mayús+F3 y realizar las mediciones de AC64 a AC67 con una instancia release y las sesiones simuladas. Guardar capturas y JSON con el contexto de cada toma. Usar un nombre de ejecutable de prueba exclusivo si hay otra instancia de Agent Office, porque el script elige por nombre.
4. Si AC67 excede el límite, agrupar las pantallas de los escritorios en un InstancedMesh por piso, preservar sus colores por actividad y actualizar solo las que titilan. Reproyectar las burbujas cuando hay movimiento, cambios de estado o cambios de cámara. El pixel ratio ya está en 1 y S9 no agrega sombras. Si el primer ajuste queda fuera del presupuesto, conservar las primitivas con índices y combinar los cuartos estáticos en una malla con colores por vértice actualizados al cambiar de estado. Repetir AC67 en la ventana real. Registrar resultados por criterio y evidencia, con hasta dos ciclos de arreglo antes de detener el avance.

## Verificación del 28 de noviembre de 2026

Windows al 150 % (DPI 144). El controlador activo informó 60 Hz como frecuencia actual y máxima. Release de Tauri con protocolo local y directorios independientes para Cargo, APPDATA, Claude y WebView2. Los datos son sintéticos. Las pruebas prolongadas de `overflow`, `static` y `multi-team` conservaron los transcripts mediante descubrimiento por archivo. Las caminatas y la espera minimizada usaron el registro sintético.

- **AC64.** En Software, cuatro rotaciones, recorrido de zoom, seis caminantes simultáneos y cambio de piso dieron 60,0 fps, p95 de 16,8 ms y 0 % de frames lentos tanto a 1200 × 760 como maximizada. `overflow` mostró 12 subagentes y Main. Para la alternativa de alta frecuencia se revisó el límite del bucle y se probó el reloj con 120, 144 y 240 Hz simulados (600 frames en 10 s por caso).
- **AC65.** Visible sin foco, F3 registró 726 frames en 30,3 s con Main trabajando y otros 726 en 30,3 s con un cuarto atenuado por espera. Los efectos de tecleo y pantallas se verificaron con agente activo. La planta siguió animada en el piso sin actividad. La captura inmediatamente posterior a 60 s minimizada solo sumó los frames previos a minimizar y los de restauración. Con `ambientFps: 0`, F3 quedó en 3 frames durante 30,2 s.
- **AC65, oclusión total.** La ventana auxiliar maximizada cubrió la escena. Al restaurarla, el contador había avanzado durante la oclusión. En esta máquina no se recibe una señal de oclusión total confiable. Aplica la alternativa del spec. El script midió 1,18 % de CPU durante 30 s tapada.
- **AC66.** Con «Efectos de animación» desactivado al iniciar, F3 quedó en 4 frames durante 30,2 s. La cámara rotó a 60,0 fps y hubo seis caminantes simultáneos. Se restauró la preferencia original de Windows.
- **AC65 y AC66, luz de la hora.** Las pruebas que cambian la luz se ejecutan junto con AC72 en S11.
- **AC200.** La configuración sin `ambientFps` arrancó aproximadamente a 24 fps. La configuración explícita de 0 conservó 0 frames sin cambios. La revisión del renderer verificó el tope de 30.
- **AC201.** F3 mostró el ritmo, p95, frames lentos y cantidad de muestras. El contador quedó inmóvil mientras el overlay estaba abierto con `ambientFps: 0`. Mayús+F3 reinició la muestra de cada maniobra.
- **AC202.** Pasaron los 76 tests de `cargo test --offline -p office-core`, el build de la UI y el release con `cargo build --offline --release -p agent-office --bin agent-office --features tauri/custom-protocol`.

Las capturas de F3 y el registro de visitas están en `target/qa-s9/f3-evidence/`. Las muestras JSON del script de recursos están en los directorios de cada ejecución bajo `target/qa-s9/`.


### AC67 · Resultado tras dos ciclos de arreglo

| Prueba | CPU | Memoria privada | Host |
|---|---:|---:|---:|
| `static`, 60 s visible sin foco | 1,33 % | 232,1 MB | 6,1 MB |
| Espera sintética, 60 s minimizada | 0,04 % | 205,1 MB | 6,0 MB |
| `multi-team`, 5 min con capturas por piso | 3,37 % | 251,2 MB | 6,0 MB |
| `multi-team`, repetición con menos capturas | 3,39 % | 253,7 MB | 5,9 MB |
| `multi-team`, ciclo 1, pantallas instanciadas | 3,29 % | 231,5 MB | 6,0 MB |
| `multi-team`, ciclo 2, cuartos combinados e índices | 3,34 % | 242,1 MB | 6,0 MB |

**AC67 no pasa.** El último recorrido quedó 0,34 puntos por encima del límite del 3,0 % en CPU. Las corridas estática y minimizada se hicieron con el release de integración, antes de los dos ajustes de geometría. La captura al restaurar la ventana muestra la pregunta escrita por el simulador durante la minimización.

En `overflow` se midieron 155 draw calls antes de combinar mallas. En `multi-team`, Software con agentes pasó de 85 a 49 y a 35 draw calls. Las primeras dos vueltas por los cinco pisos de los tres edificios registraron 30 observaciones de F3 y cero crecimiento de geometrías por piso. En el último recorrido los cinco pisos reportaron 10 geometrías cada uno. Se conservó la resolución y la cadencia.

La última captura está en `target/qa-s9/f3-evidence/multi-final-software.jpg`. El recorrido está en `target/qa-s9/f3-evidence/multi-team-final-visits.json` y el JSON de recursos en `target/qa-s9/multi-team-default-31b21974/resources-multi-team-final-5min.json`.

Se agotaron los dos ciclos de arreglo de AC67. La rama conserva la implementación y el resultado de S9 para revisión. S10 y S11 quedan pendientes.

## Memory

- El proceso de medición selecciona por nombre. Se usó la copia local `agent-office-graphics-qa.exe` para distinguirla del carril funcional.
- El árbol de accesibilidad puede conservar un valor anterior del texto F3 sin foco. Para contar esos frames se compararon las cifras visibles de las capturas.
- El perfil release se compiló con `tauri/custom-protocol` para incluir la UI local. Los reintentos reutilizaron el mismo target aislado.

## Decisión del 28 de noviembre de 2026

En la nota de coordinación quedó registrada la decisión del usuario de subir el límite de CPU visible de AC67 de 3,0 % a 4,0 %. Se aplica al conjunto de pruebas de CPU visible y conserva los restantes límites. El texto literal del spec queda arriba como referencia histórica. La última medición de cinco minutos de S9, 3,34 %, cumple el límite vigente de 4,0 %. AC67 pasa con esta decisión. Continúan S10 y S11.
