# F2 · Mallas por receta y aparición por altura

Base `visual/f1` en `1c953d7`. Alcance D3, D4 sin variantes ni mipmaps, D5, D6 y el worker de D7 del [plan visual](../plan-visual-islas.md).

| Criterio | Aceptación y medición |
| --- | --- |
| Hero | Diferencia exacta en RGB menor al 2 % de los 1.024.000 píxeles de la captura F1 a 1280×800. Usar Edge y el mismo fixture, reloj y pose. Informar también los cambios que se ven en la imagen. |
| Malla de Main | Máximo 110.000 triángulos y reducción ≥3,5× frente a los 428.000 del plan. Contar índices de las geometrías de la receta. |
| V-AC15 | Un aumento de `expansions` por alta. En 5 cuadros, mostrar el corte ascendente y el puente parcial durante 0,6 a 2 s. Mantener la salida del paquete después del puente, la distancia creciente para hijos y la isla completa con movimiento reducido. |
| Tiempo | ≤16 ms de trabajo de alta de cada isla en el hilo principal, con reloj real. Registrar los tramos de incorporación en el core visual, transferencia del worker y actualización de la escena. |
| Estado | Apagado de una isla terminada con el tinte y el cambio de capa de sus ventanas. Cero mallas regeneradas por un cambio de estado. |

Generar las recetas actuales y sus mallas en un worker de módulo, con transferencia de arreglos tipados. Compartir geometrías por receta. Omitir caras internas de cubos completos y conservar detalles de tamaño fraccionario y caras necesarias donde la niebla descarta fragmentos. Separar las superficies que proyectan sombra para mantener la iluminación de F1.

Usar texturas de 16×16 por capa y conservar el muestreo, el relieve y los parámetros de material existentes para comparar la imagen renderizada. El tinte, la capa de ventana y la altura de corte son estado de cada isla. Aplicar el corte también al pase de profundidad para que la sombra acompañe la aparición. El puente y el paquete conservan sus instancias y su secuencia.

Cambios de código en `ui/src/scene/` y en el script de captura para esperar la preparación. Guardar `target/qa-visual/f2.png` y las cuatro poses. Verificar el build y los criterios antes de cerrar la fase.

## Evidencia inicial en Edge en Windows

| Medición | Resultado |
| --- | --- |
| Hero | 262 de 1.024.000 píxeles difieren en RGB, un **0,025586 %**. `f2.png` es copia de la captura hero. |
| Geometría | Main tiene **108.996** triángulos, 3,93× menos frente a los 428.000 del plan. Las cuatro poses dieron 123.712 triángulos y 13 llamadas de dibujo en el fixture de 4 islas. |
| Worker | Las ocho recetas demoraron 429,1 ms en la corrida de reloj real. El handler de transferencia quedó por debajo de la resolución de esa medición. |
| V-AC15 | Tester sumó una expansión. En cinco capturas, el corte pasó de −6,44 a 6,58 y el tramo visible de 4 a 41 sobre 47 puntos. El paquete apareció con los 47 puntos visibles, tras el corte de 860 ms. El reparto conserva el mínimo de 14 unidades de distancia radial adicional para un hijo. Con movimiento reducido, la isla y el puente aparecieron completos. |
| Apagado | Tester pasó a `done` con el tinte de apagado activo. Siguieron visibles cuatro islas y el contador de geometrías quedó en cuatro. |
| Alta | La preparación y actualización de escena dieron 7,6 ms para Main, 9,8 ms para Architect, 5,3 ms para Coder y 3,2 ms para Tester. El envío síncrono de esos cuadros a WebGL tomó 478,6, 31,7, 2,4 y 2,3 ms respectivamente en Edge headless. |
| Presupuesto de 16 ms | **Falla al incluir el envío a WebGL**. Architect tomó 41,5 ms y Main tomó 486,2 ms en frío. Queda pendiente el primer cuadro de alta. |
| Build | Pasaron typecheck, build de Vite, `test:world` y `test:chat`. El build produce un archivo dedicado para el worker. |

El shader de sombras calcula la salida del rayo del primer cubo a partir de su cara exterior. Así conserva la profundidad que escribían las caras traseras de los cubos individuales de F1, con el mismo corte que usa el pase de color. Las capturas y registros de esta fase quedaron en `target/qa-visual/`.

## Revisión del primer envío a WebGL

Instrumentar el contexto WebGL2 de Edge con reloj real. Comparar la preparación más el envío síncrono del primer cuadro de **cada** alta, con el mismo límite de 16 ms. Registrar por separado la latencia de arranque, el trabajo de preparación gráfica y cualquier espera de compilación. Repetir con procesos nuevos y verificar de nuevo el límite visual de 2 % y la secuencia de aparición.

El perfil inicial registró esperas en `getProgramInfoLog` de 105,7, 125,2 y 175,3 ms durante el primer dibujo de Main. Las cargas grandes de buffers costaron entre 1,8 y 3,2 ms cada una. Preparar de forma anticipada los programas que usan las islas, sus sombras, el indicador de trabajo y las rutas. Mantenerlos en el mismo contexto y probarlos con las mismas variantes de materiales para evitar una compilación durante el alta.

El enlace de los programas de color empieza en paralelo con el worker. Cuando llegan las recetas, una prueba recortada a un píxel en el framebuffer real termina de preparar texturas, buffers de Main y sombras. Un destino de render aparte usaría otra variante de espacio de color y tone mapping. Las normales de los cubos y las coordenadas UV se transfieren como bytes porque solo guardan valores −1, 0 y 1. Los valores de posición y sombreado conservan su precisión.

### Presupuesto después de la optimización

Tres procesos nuevos de Edge headless en Windows con ANGLE sobre Intel Arc 140T / D3D11. El fixture corrió a velocidad 3 con reloj real. Cada valor suma la actualización de escena y del relevo, la preparación del primer cuadro y la llamada síncrona a `renderer.render`.

| Alta (ms) | Corrida 1 | Corrida 2 | Corrida 3 |
| --- | ---: | ---: | ---: |
| Main | 7,8 | 8,8 | 11,8 |
| Architect | 9,8 | 13,0 | 13,1 |
| Coder | 7,7 | 7,4 | 6,8 |
| Tester | 6,9 | 6,1 | 5,9 |

**Pasa con un máximo de 13,1 ms en 12 altas** frente al límite de 16 ms. La llamada síncrona a WebGL llegó a un máximo de 4,2 ms. La preparación gráfica se mide aparte. El inicio del enlace tomó 22,1–25,7 ms y la prueba gráfica 125,3–139,1 ms. Desde el lanzamiento del worker hasta disponer de la escena pasaron 1,32–1,43 s. La medición de alta observa el hilo principal y el envío de comandos, mientras la GPU ejecuta los comandos de forma asíncrona.

Para repetir la medición, cargar `/?fixture=islas&speed=3` con Vite dev y reloj real. Consultar `window.__aoScene.stats().adds` después de cuatro altas y tomar el mayor `totalMs`. Los registros locales están en `target/qa-visual/f2-full-budget.log` y `target/qa-visual/f2-profile-before.log`.

Se repitieron las cuatro poses. Hero difiere de F1 en 98 de 1.024.000 píxeles (0,009570 %) y Main conserva 108.996 triángulos. V-AC15, el apagado, movimiento reducido, build, `test:world` y `test:chat` volvieron a pasar.
