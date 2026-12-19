# Agent Office · Plan visual de las islas v2

Dec 17, 2026 · @Alejo Gaisser

## Resumen

El plan es viable con islas grandes. La condición es dejar la cámara fija y pasar a una cámara libre en perspectiva, con zoom, órbita de 360° y detalle según la distancia. Así el tamaño de las islas deja de depender de la vista general: lo que importa es lo que se ve cuando te acercás a una isla.

Cambios respecto de la v1:

- **La cámara va primero (F1).** Hoy es ortográfica, con una dirección fija y sin control del usuario. El reparto de islas, las etiquetas y el encuadre dependen de esa dirección, así que todo lo demás se juzga desde la cámara nueva.
- **El corte en altura (D9) entra con la malla (F2).** Si no, la aparición de islas (V-AC15) queda rota durante 8 fases.
- **Criterios con números medidos:** quitar las caras ocultas reduce los triángulos entre 3,7 y 4 veces, no entre 10 y 30. Con la escala nueva, la escena suma unos 2,5 millones de triángulos sin detalle por distancia, no 500.000.
- **Las islas se generan al compilar, la malla se arma en un Web Worker.** Así el arranque no traba la app y el tamaño de la app no crece.
- **Las sombras siguen a la cámara** en vez de cubrir un cuadro fijo de ±105.
- **Sin bloom:** la luz de faroles y agua sale de bloques emisivos y de la niebla. Así V-AC1 queda como está.
- **Capturas con Playwright** sobre `vite dev`, para que el agente pueda ver el resultado desde cualquier sesión, no solo en Windows.
- **Una fase de animación nueva (F10)** para la cámara, las islas y los agentes.

Las fases F0 a F5 dan la base técnica. F6 a F10 son las más largas y se pueden hacer de a una isla o de a una animación.

## Números medidos en el repo

Medido en `main` (commit 8dbae22), corriendo `makeIsland()` de `ui/src/scene/voxel-recipes.ts` en Node. “Caras visibles” cuenta solo las caras de cubo que no tocan a otro cubo.

| Receta | Bloques | Triángulos hoy (instanciado) | Triángulos con caras visibles | Reducción | Generación |
| --- | --- | --- | --- | --- | --- |
| observatorio (Main, 35×30×36) | 35.663 | 427.956 | 108.288 | 3,95× | 71 ms |
| estudio (9×8) | 1.594 | 19.128 | 5.028 | 3,8× | 3,9 ms |
| taller (9×7) | 1.454 | 17.448 | 4.220 | 4,1× | 2,1 ms |
| archivo (9×8) | 1.363 | 16.356 | 4.460 | 3,7× | 0,8 ms |
| puesto (7×9) | 1.266 | 15.192 | 4.296 | 3,5× | 0,9 ms |
| radar (7×7) | 1.143 | 13.716 | 3.772 | 3,6× | 0,7 ms |
| banco (8×8) | 1.108 | 13.296 | 3.444 | 3,9× | 0,6 ms |
| refugio (7×7) | 912 | 10.944 | 2.932 | 3,7× | 0,5 ms |

Qué sale de esta tabla:

- **La reducción real es de unas 4 veces.** Las recetas son cáscaras finas, no bloques macizos. Con islas generadas y macizas la reducción va a ser mayor, pero el criterio de F2 se fija sobre lo que existe: 3,5× o más.
- **Proyección a la escala nueva.** La superficie crece con el cuadrado del lado. Main a 96×80 da unos 800.000 triángulos. Un satélite de 48 de lado da unos 150.000. Con 11 satélites, la escena suma **unos 2,5 millones de triángulos**, más el pase de sombra. Por eso el detalle según la distancia es obligatorio, no opcional.
- **Generar en el arranque no entra en 150 ms.** Main ya tarda 71 ms hoy, con claves de texto en un `Map`. A 5 veces la escala, una grilla de unos 96×110×96 tiene 1 millón de celdas.

Otros hechos del código que el plan tiene que respetar:

- Hoy hay un `InstancedMesh` por tipo de bloque, compartido entre todas las islas (`ui/src/scene/index.ts:140`). Durante cada aparición, `assemble()` recorre y vuelve a subir todos los bloques de todas las islas en cada cuadro (`index.ts:592`).
- El apagado de islas terminadas usa el color de cada instancia (`dormant`) y cambia `window` por `darkwindow` (`index.ts:602`).
- La cámara es ortográfica, con una dirección fija y sin control del mouse (`index.ts:135`, `cameraFrame` en `index.ts:303`). El zoom solo va de 0,66 a 2,5 desde Opciones.
- El reparto de islas usa la proyección sobre esa vista fija (`voxelViewHorizontal`, `projectedTerraceGap` en `ui/src/scene/voxel-layout.ts:49`).
- La sombra cubre un cuadro fijo de ±105 unidades con un mapa de 2048 (`index.ts:126`).
- La niebla es `FogExp2(0x4a4878, 0.002)`, violeta de atardecer (`index.ts:120`).
- Los materiales son `MeshStandardMaterial`, uno por tipo de bloque, con textura de 16×16 (`ui/src/scene/voxel-materials.ts:179`).
- `scripts/capture-window.ps1` captura la ventana de Tauri y solo corre en Windows. El fixture también corre en `vite dev` (`window.__ao`), y eso permite capturar desde Linux.
- La CSP de Tauri (`src-tauri/tauri.conf.json:22`) permite un worker en un archivo propio (`script-src 'self'`), pero no uno armado con `blob:`.

## Decisiones técnicas

La base pasa de “cubos instanciados colocados a mano y vistos desde una cámara fija” a “grillas generadas al compilar, dibujadas como malla y vistas con cámara libre”. Todo sigue siendo cubos, así que el espíritu de la decisión 0026 se mantiene.

| Decisión | Qué es | Por qué |
| --- | --- | --- |
| **D1. Cámara orbital en perspectiva** | `PerspectiveCamera` con campo de unos 35°, más `OrbitControls` de three con amortiguación. Giro de 360°, inclinación limitada entre 10° y 80°, zoom por distancia (de unos 15 a 600 unidades). Doble clic acerca la cámara a una isla. La tecla Inicio vuelve a la pose general. | Alejo quiere acercarse a las islas importantes y girar alrededor. Con perspectiva, lo lejano se ve más chico, y eso habilita el detalle según la distancia. |
| **D2. Reparto y etiquetas en 3D** | El reparto en anillos usa la distancia real entre islas, no la proyección sobre una vista fija. Las etiquetas DOM se ocultan si la isla queda detrás de la cámara o tapada por otra isla. | El reparto actual (`projectedTerraceGap`) solo tiene sentido con la vista fija. |
| **D3. Una malla por receta, solo caras visibles** | Un nuevo `voxel-mesh.ts` arma la malla. Cada isla es un `Mesh` que comparte la geometría de su receta, así que 3 islas “taller” usan una sola geometría. Hay 2 o 3 mallas por receta: sólida, recortada (hojas) y agua. | Baja los triángulos unas 4 veces, deja 2 o 3 llamadas de dibujo por isla y habilita la AO por vértice. |
| **D4. Texturas en `DataArrayTexture` con mipmaps** | Cada tipo de bloque, y cada variante, es una capa de 16×16. Se amplián con `NearestFilter` y se achican con mipmaps. | Con un atlas, los mipmaps mezclan texturas vecinas en los bordes. De lejos, 16 texels en 2 px parpadean sin mipmaps. |
| **D5. Estado de la isla por uniform** | Cada `Mesh` de isla tiene su tinte (trabaja o apagada), su altura de corte y la capa que reemplaza a las ventanas cuando está apagada. | Reemplaza lo que hoy hace el color por instancia, sin volver a armar la malla. |
| **D6. Aparición con corte en altura** | La isla sube con un corte en el shader, de abajo hacia arriba, mientras el puente crece. Con movimiento reducido aparece entera. | Cuesta casi nada y evita recorrer bloques en cada cuadro. Entra en la misma fase que la malla. |
| **D7. Generar al compilar, mallar en un Web Worker** | Un `scripts/bake-islands.mjs` corre los generadores con una semilla fija por rol y guarda cada grilla comprimida (RLE) en `ui/src/scene/baked/`. Al arrancar, un worker arma las mallas de las 8 recetas y sus versiones de detalle bajo. | Una grilla de 1 MB comprimida pesa unos 50 a 150 KB. Una malla ya armada pesaría unos 25 MB por Main, y la app no tiene por qué cargar eso. |
| **D8. Detalle según la distancia** | Tres niveles por receta: completo (1 bloque), medio (grilla de 2×2×2, unas 4 veces menos triángulos) y lejano (4×4×4, sin textura, color promedio). Se cambia según el tamaño de la isla en pantalla, con un margen para que no salte. | Sin esto la escena dibuja unos 2,5 millones de triángulos. Con esto, la pose general queda por debajo de 1,5 millones y una isla vista de cerca dibuja completa solo esa isla. |
| **D9. Sombras que siguen a la cámara** | Una sola luz direccional cuya cámara de sombra se ajusta a la isla en foco (un radio de 1,2 veces su tamaño), con un mapa de 2048. Las demás islas reciben solo la AO. | Con un mundo 3 a 5 veces más grande, el cuadro fijo de ±105 queda borroso o cortado. Las sombras en cascada (CSM) multiplican las llamadas de dibujo. |
| **D10. Luz y paleta** | AO por vértice con 4 niveles, sol de día cálido a unos 45°, cielo celeste, niebla clara, paleta de las referencias, 2 a 4 variantes por tipo y un tono que varía ±4 % según la posición del bloque, calculado en el shader. Sin bloom: los faroles y el agua usan bloques emisivos. | Lograr el “look shader” sin `EffectComposer`. Calcular el tono en el shader permite mallado greedy más adelante si hace falta. |
| **D11. Capturas desde cualquier sesión** | Un `scripts/capture-web.mjs` abre `vite dev` con Playwright, carga `?fixture=islas&pose=<pose>`, congela el reloj de la escena y guarda `target/qa-visual/<fase>-<pose>.png`. Hay poses fijas: `hero`, `main-close`, `island-close`, `overview`. `capture-window.ps1` queda para la medición final en Windows. | Hoy el agente itera a ciegas, y la única captura que existe solo corre en Windows. |
| **D12. Presupuesto de animación** | La escena dibuja a 60 cuadros por segundo solo mientras el usuario mueve la cámara o mientras una animación tiene un fin. El ambiente (agua, viento, flotación) va a la cadencia de Opciones. Minimizada, cero cuadros. | Más animación choca contra V-AC12 (CPU ≤3 % con el ambiente por defecto). La cadencia tiene que estar escrita antes de animar, no después. |

## Enmienda 0028 y cambios a V-AC

La decisión 0028 enmienda la 0026 y los criterios V-AC del handoff (`docs/handoff-codex-voxel.md` y el Anexo A de `docs/plan.md`). Este es el texto propuesto:

```markdown
# 0028. Islas grandes con cámara libre (enmienda 0026)
- Date: <fecha de F0>
- Status: accepted
- Decision: el archipiélago se ve con una cámara en perspectiva que el usuario gira 360°, inclina y acerca. Las islas salen de generadores con semilla fija por rol, se generan al compilar y se dibujan como una malla por receta con solo las caras visibles, AO por vértice y tres niveles de detalle según la distancia. Las islas aparecen subiendo con un corte en altura. La sombra sigue a la isla en foco.
- Render: caras de cubo unitario (mallas) y BoxGeometry(1,1,1) instanciada para puentes y paquetes. Texturas propias de 16 × 16 en un DataArrayTexture: NearestFilter al ampliar, mipmaps al achicar. Sin EffectComposer, bloom ni pixelado.
- Reason: el detalle de las referencias pide islas 5 a 6 veces más grandes, y eso solo se aprovecha si el usuario puede acercarse. La vista fija y las recetas a mano tienen techo.
- Replaces: la regla de BoxGeometry instanciada de V-AC1, la prohibición de mipmaps de V-AC2 y la aparición bloque por bloque de V-AC15.
```

| Criterio | Hoy | Con 0028 |
| --- | --- | --- |
| V-AC1 Solo voxels | Toda la geometría sale de `BoxGeometry(1,1,1)` instanciada. | Toda la geometría sale de caras de cubo unitario, en mallas o instanciada. El comando `rg` no cambia: sigue sin aceptar `EffectComposer` ni geometrías curvas. |
| V-AC2 Texturas propias | 16×16, `NearestFilter`, `generateMipmaps` false. | 16×16 en `DataArrayTexture`, `NearestFilter` al ampliar y `NearestMipmapLinearFilter` al achicar. `TEXTURES.md` sigue igual. |
| V-AC4 Main | Main mide al menos 2 veces la altura de las demás islas. | No cambia. |
| V-AC5 Luz y paleta | Sol con sombras y niebla. `accentPct` ≤0,3 sin trabajo. | Sol con sombra en la isla en foco, niebla clara y AO visible en los rincones. `accentPct` se mide en la pose `hero` con `capture-web.mjs`. |
| V-AC7 Etiquetas | `labels overlap=0`. | `labels overlap=0`, y ninguna etiqueta visible para una isla detrás de la cámara o tapada por otra. |
| V-AC11 Ventana baja | Con 1200×600, 900×600 y 1670×940, siempre se ven Main, el agente activo y su ruta. | Lo mismo, pero en la pose general (tecla Inicio) y cuando la cámara vuelve sola. Si el usuario movió la cámara, la app no se la saca. |
| V-AC12 Presupuestos | `calls` ≤150, `buildMs` ≤150 con 12 islas, CPU ≤3 % con ambiente. | `calls` ≤150. Tiempo en el hilo principal por isla nueva ≤16 ms. Mallado de las 8 recetas en el worker ≤1.500 ms. Triángulos dibujados ≤1,5 millones en la pose general con 12 islas. `privateMB` ≤500. Los límites de CPU se miden sin tocar la cámara; mientras se la mueve, sin límite. |
| V-AC13 Capturas | 4 capturas en `target/qa-voxel/`. | Las mismas 4, más `hero`, `main-close` e `island-close` en `target/qa-visual/`. |
| V-AC14 Accesibilidad | Contraste, placas y foco. | Más: la cámara se maneja con teclado (flechas para girar, + y − para el zoom, Inicio para volver). Con movimiento reducido no hay inercia, ni vuelos de cámara, ni viento. |
| V-AC15 Expansión | La isla se arma bloque por bloque en 0,6 a 2 s. | La isla sube con el corte en altura en 0,6 a 2 s. El resto no cambia. |
| **V-AC17 Cámara (nuevo)** | No existe. | Giro de 360°, inclinación entre 10° y 80°, la cámara nunca entra en una isla, doble clic acerca a la isla en 0,8 s, Inicio vuelve a la pose general. Si el usuario no tocó la cámara en 8 s, la cámara puede ir sola a quien habla. |
| **V-AC18 Detalle según la distancia (nuevo)** | No existe. | Tres niveles por receta. F3 muestra `lod near/mid/far` y `tris`. El cambio de nivel no se nota en una secuencia de 5 cuadros de acercamiento. |

V-AC3, V-AC6, V-AC8, V-AC9, V-AC10 y V-AC16 no cambian.

## Fases

Son 12 fases, de F0 a F11, en orden estricto: ninguna empieza sin que la anterior pase sus criterios. Cada una termina con capturas de `capture-web.mjs` en `target/qa-visual/`. El rendimiento se mide en F2, F5, F9 y F10, no al final. “Sesiones” es mi estimación de cuántas sesiones de Claude Code lleva cada una.

1. **F0. Preparar el terreno (1 sesión).** Guardar las 4 referencias recortadas en `docs/refs/`. Escribir `docs/visual-target.md` con la tabla de medidas y la paleta. Escribir la decisión 0028 y enmendar el handoff. Crear `scripts/capture-web.mjs` con un reloj congelado y las poses `hero` y `overview` sobre la cámara actual.
   - Pasa si `target/qa-visual/f0-hero.png` existe, y dos corridas seguidas dan el mismo hash de imagen.
2. **F1. Cámara orbital en perspectiva (1 a 2 sesiones).** D1 y D2 sobre las islas de hoy. Cambiar la cámara ortográfica por perspectiva con `OrbitControls`. Rehacer el encuadre (`fit`), el reparto en 3D y las etiquetas que se ocultan. Agregar las poses `main-close` e `island-close`.
   - Pasa V-AC17 y V-AC11 con su texto nuevo. `calls` no sube. 30 s después de soltar la cámara, `frames` queda quieto. V-AC7 da `labels overlap=0` en las 4 poses.
3. **F2. Malla por receta y aparición por corte (2 sesiones).** D3, D4 sin variantes, D5, D6 y el worker de D7, todavía con las recetas actuales. Las islas dejan de usar `InstancedMesh`. Puentes y paquetes siguen instanciados.
   - Pasa si la captura `hero` difiere de F1 en menos de 2 % de los píxeles, Main baja de 428.000 a 110.000 triángulos o menos (3,5× o más), V-AC15 pasa con el corte, cada isla nueva cuesta 16 ms o menos en el hilo principal y una isla terminada se apaga sin volver a armar su malla.
4. **F3. AO, paleta, variantes y mipmaps (1 sesión).** D10 sin cambiar el cielo, más los mipmaps de D4.
   - Pasa si en `main-close` cada rincón interior muestra sombra, una pared de 10×10 no muestra un patrón repetido, la pose `overview` no parpadea entre dos cuadros con la cámara corrida 1 px y `accentPct` ≤0,3 sin trabajo.
5. **F4. Generador de isla flotante al compilar (2 sesiones).** `scripts/bake-islands.mjs` y las capas de silueta, estratos, musgo, desborde y lianas, primero en la isla de prueba `?island=test&seed=1`.
   - Pasa si la parte de abajo mide entre 1,3 y 2 veces la de arriba, hay al menos 8 goteos de 10 bloques o más, la vegetación cubre entre 50 y 70 % de la superficie, cuelgan lianas en al menos 40 % del borde y la grilla comprimida pesa 150 KB o menos. El script imprime esas cuentas.
6. **F5. Escala, detalle según la distancia y sombras (2 sesiones).** Main a 96×80, satélites de 40 a 56, el reparto en anillos ajustado, D8 y D9.
   - Pasa V-AC12 con su texto nuevo y 12 islas: 1,5 millones de triángulos o menos en `overview`, `calls` ≤150, mallado en el worker ≤1.500 ms y `privateMB` ≤500. Pasa V-AC18. La sombra de `island-close` muestra bordes de bloque nítidos.
7. **F6. Kit arquitectónico (2 sesiones).** Muro, arco, columna, contrafuerte, chapitel, cúpula, techo a dos aguas, entramado, baranda y escalera, cada pieza con pruebas de cantidad de bloques y simetría, más una vista de catálogo `?kit=1`.
   - Pasa si las pruebas salen bien y el catálogo muestra arcos de 5 bloques o más y chapiteles con proporción 6:1 o más.
8. **F7. Main como ciudadela flotante (2 a 3 sesiones).** Siguiendo la ref. 1: edificio de arcadas en terrazas, cúpula verde cobre, columnata circular sobre una roca satélite y un puente.
   - Pasa si `main-close` junto a la ref. 1 muestra esos 4 rasgos, más vegetación colgante y goteos, y V-AC4 sigue pasando.
9. **F8. Una isla por rol (3 sesiones, de a 2 o 3 roles).** Estudio con torre y chapitel. Taller con casas de entramado y chimeneas. Banco con campo de flores y molino. Radar con torre fina sobre roca nevada. Archivo con biblioteca de arcos. Puesto con atalaya y bosque. Refugio con cabaña.
   - Pasa V-AC3: Alejo distingue al menos 6 roles en capturas sin etiquetas.
10. **F9. Atmósfera (1 sesión).** Cielo de día, niebla clara, agua turquesa, bloques emisivos y el atardecer actual como tema opcional en Opciones.
    - Pasa V-AC5 con su texto nuevo, y V-AC12 se mide otra vez con 12 islas.
11. **F10. Animación (4 sesiones).** La propuesta está en la sección siguiente.
    - Pasa si cada animación respeta D12, V-AC12 se mide otra vez y con movimiento reducido no queda ninguna animación continua.
12. **F11. QA final (1 sesión).** V-AC1 a V-AC18 en la app real con `capture-window.ps1` y `measure-resources.ps1` en Windows.
    - Pasa si todos los criterios dan bien y Alejo aprueba las capturas de V-AC13.

Por qué este orden: la cámara decide cómo se ve todo lo demás, así que va primero. La malla va antes que la escala porque con instanciado la escala nueva no anda. El generador va antes que la escala para que la escala sea solo un parámetro. Si hay que recortar, F0 a F5 más F9 dan la base completa, y F6 a F8 y F10 se pueden hacer de a una isla o de a una animación.

## F10 · Animación: qué falta

Hoy el mundo tiene 4 animaciones: la aparición de islas (860 ms), el paquete que viaja (630 ms), el latido del destino (610 ms) y el agua. No hay agentes visibles en las islas, ni viento, ni movimiento propio de las islas, y la cámara solo se desliza hacia quien habla. F10 se divide en 4 sesiones, ordenadas de más barata a más cara.

| Sesión | Animación | Cómo se hace | Costo |
| --- | --- | --- | --- |
| F10a Cámara | Inercia al soltar el giro, vuelo suave a una isla con doble clic, vuelo a quien habla solo si el usuario no tocó la cámara en 8 s, giro lento automático opcional (apagado por defecto). | Interpolación de posición y objetivo con curva de salida suave, como el `cameraFrame` actual. | Solo dibuja mientras dura el movimiento. |
| F10b Mundo vivo | Las islas flotan (±0,3 unidades, ciclo de 6 a 10 s, cada una desfasada), viento en hojas y lianas, cascadas que caen al vacío desde los bordes, nubes que pasan por debajo de las islas, faroles que titilan. | Flotación por uniform de cada `Mesh`. Viento y titileo en el shader de vértice. Cascadas y nubes con cubos instanciados. Los extremos de cada puente siguen a sus islas. | Va a la cadencia de ambiente de Opciones. Es lo que más pesa contra el límite de CPU ≤3 %. |
| F10c Agentes | Cada agente es un personaje voxel en su isla. Camina entre puestos mientras trabaja, se sienta y muestra un “!” que rebota cuando espera una respuesta, y duerme cuando terminó. | Personajes con cubos instanciados y poses por rol. Se puede reutilizar la lógica de pasos y poses de `ui/src/scene/person.ts` y `walk.ts`, cambiando la cabeza de icosaedro por un cubo para cumplir V-AC1. | Un personaje por isla visible. Detalle bajo: de lejos no se dibujan. |
| F10d Eventos | Delegar: la isla sube entre las nubes y suelta cubos de tierra. Paquete: lo lleva un mensajero voxel (pájaro o dron) por el puente. Devolución: chispas al llegar. Terminar: la isla baja un poco y se apaga. | Partículas con cubos instanciados y una duración fija. Cada evento tiene un fin, así que no deja cuadros corriendo. | Bajo: solo dura lo que dura el evento. |

Tres reglas para todas:

- **Cada animación continua tiene un interruptor** en Opciones, y todas quedan apagadas con movimiento reducido.
- **Nada tapa el estado.** El rojo sigue siendo solo para “trabaja”. Las partículas y los personajes no usan rojo, y `accentPct` se revisa en cada captura.
- **Se mide después de cada sesión,** no al final. Si F10b pasa el límite de CPU, la flotación y el viento bajan a la mitad de la cadencia antes de seguir con F10c.

Una verdad incómoda: “mucha animación” y “CPU ≤3 % con el ambiente por defecto” no entran juntos con 12 islas grandes. Si F10b no entra, Alejo decide entre subir el límite de V-AC12 (como ya pasó con la RAM en la decisión 0004) o dejar el ambiente más quieto por defecto.

## Cómo pedírselo a Claude Code

Un buen pedido nombra una sola fase, los archivos que puede tocar, los números que tiene que cumplir y las capturas con las que termina. Antes de F0, copiá este plan al repo como `docs/plan-visual-islas.md`, así cada sesión lo lee sin gastar contexto.

- **Una fase por sesión**, y `/clear` entre fases. F2, F4, F5, F6, F7, F8 y F10 se dividen en las sesiones que indica cada fase.
- **Lista cerrada de archivos.** `ui/src/scene/index.ts` tiene 960 líneas: que busque con `rg` en vez de leerlo entero.
- **Siempre con imagen:** la referencia de `docs/refs/` y la captura de la fase anterior.
- **Sirve en la nube y en tu PC.** `capture-web.mjs` corre en Linux con el Chromium que trae el contenedor. La medición de CPU y memoria (V-AC12) solo vale en tu Windows, con `measure-resources.ps1`.

Plantilla para pegar al empezar cada fase:

```text
Ejecutá la fase F<n> de docs/plan-visual-islas.md, y solo esa.
Podés tocar: <archivos de la fase>. No toques main.ts, view-models.ts, world-api.ts ni crates/.
Referencia: docs/refs/<ref>.png. Captura anterior: target/qa-visual/f<n-1>-hero.png.
Criterios: <copiar los de la fase>.
Al terminar: corré node scripts/capture-web.mjs --fase f<n> (poses hero, main-close, island-close, overview),
escribí en 5 líneas como máximo qué se parece y qué no a la referencia, e imprimí tris, calls y buildMs.
Hacé commit en la rama visual/f<n>.
Si un criterio no pasa, decilo y pará; no sigas con la fase siguiente.
```

## Riesgos

El riesgo mayor sigue siendo el rendimiento en una placa de video integrada. Lo segundo es la CPU que consume la animación continua.

| Riesgo | Qué hacer |
| --- | --- |
| La escena pasa los 1,5 millones de triángulos o el límite de memoria de 500 MB | Medir en F2 y F5. Si no entra, sumar mallado greedy en las caras sin AO, o bajar los satélites a 32 a 40 de lado. Liberar los arreglos de la malla en JS después de subirlos a la GPU. |
| La animación continua pasa el límite de CPU de V-AC12 | Interruptor por animación, cadencia baja por defecto y medición después de cada sesión de F10. Si no entra, decide Alejo (ver F10). |
| El cambio de nivel de detalle se nota | Margen entre niveles y transición con difuminado por patrón (dither) en el shader. V-AC18 lo controla. |
| La cámara libre rompe el encuadre automático y las etiquetas | F1 entero está dedicado a eso, y V-AC11 cambia para medir en la pose general. |
| Las capturas con Playwright no coinciden con la app real en Windows | Chromium en Linux dibuja con SwiftShader, sin placa de video: sirve para comparar formas y colores, no para medir rendimiento. F11 repite todo en Windows. |
| Las refs. 3 y 4 muestran un detalle que quizás nadie construyó | Tomar como meta las refs. 1 y 2, que son builds reales con shaders, y usar la 3 y la 4 solo como clima. |
| Derechos de autor | No copiar builds ni texturas de Minecraft ni de terceros. Las referencias son dirección, no material. Mantener `TEXTURES.md` (V-AC2). |
| Un generador da islas feas con ciertas semillas | Fijar una semilla por rol en `bake-islands.mjs` y probar semillas en la isla de prueba antes de fijarla. |
| Fases grandes que no entran en una sesión | Ya están divididas. Si una sesión no termina, cierra con commit y una nota de qué falta, y la siguiente sigue desde ahí. |
