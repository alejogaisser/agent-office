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

## Evidencia en Edge en Windows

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
