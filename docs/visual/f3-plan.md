# F3 · Oclusión ambiental, paleta y mipmaps

Base `visual/f2` en `ac65402`. Alcance de D4 y D10 según el [plan visual](../plan-visual-islas.md). Usar la paleta documentada y elevar el sol cálido a 45°. El cielo y la niebla de atardecer siguen en esta fase. La atmósfera de día corresponde a F9.

| Criterio | Aceptación y medición |
| --- | --- |
| Rincones | AO por vértice con 4 niveles. Verificar las configuraciones de 0 a 3 vecinos y que toda esquina interior expuesta se oscurezca. Comparar `main-close` con AO activo y neutro, con encuadre, reloj y luces fijos, y revisar los rincones visibles. |
| Pared 10×10 | Capturar 100 bloques iguales con el material real. Verificar 4 variantes y modulación de tono de ±4 %. Ningún desplazamiento horizontal o vertical de 1 a 5 bloques puede repetir más del 40 % de las variantes comparables. |
| Estabilidad | `DataArrayTexture` de 16×16 con `NearestFilter` al ampliar y `NearestMipmapLinearFilter` al reducir. En dos cuadros congelados de `overview` separados por un desplazamiento de proyección de 1 px, compensar ese píxel antes de comparar la región de Main. Diferencia RGB absoluta media ≤1,5 de 255 y percentil 95 del mayor delta por píxel ≤6 de 255. Inspeccionar ambos cuadros. |
| Acento | `hero` sin trabajo con `accentPct ≤0,3 %`. Con trabajo, `accentPct >0`. |
| Evidencia y regresión | Capturar las 4 poses y guardar `target/qa-visual/f3.png` como copia de `f3-hero.png`. Mantener 108.996 triángulos de Main y comprobar compilación y suites de UI. |

El mallado calcula la oclusión con los dos vecinos laterales y el vecino diagonal de la cara expuesta. Transfiere un byte por vértice y lo interpola en el pase de color. Las capas de color y relieve comparten variante para que los detalles coincidan. La variante y el tono salen de un hash estable de la celda en el shader. El agua conserva sus coordenadas animadas y usa las derivadas de las coordenadas continuas para seleccionar el mip.

Cambios acotados a `ui/src/scene/` y a las capturas de QA. La comparación usa las metas de color de [visual-target.md](../visual-target.md), ya que las cuatro imágenes de `docs/refs/` todavía están pendientes.

## Resultados en Edge en Windows

| Comprobación | Resultado |
| --- | --- |
| Rincones | La referencia geométrica independiente coincidió en los 215.400 vértices sólidos de Main. Se detectaron los 4 niveles y 79.474 vértices con oclusión. En la región de Main de `main-close`, el AO oscureció 24.142 píxeles en al menos 2 niveles de luminancia y aclaró 0 con ese umbral. |
| Pared 10×10 | Las cuatro variantes aparecen en 22, 24, 30 y 24 bloques. El mayor solapamiento axial fue 30/90 (33,3 %), frente al 40 % permitido. Los tonos de la muestra van de 0,9600× a 1,0384× y la comprobación del canal rojo difirió hasta 1 nivel de 255 del valor esperado. |
| Estabilidad | En la región de Main de `overview`, después de compensar 1 px, el delta medio fue 0,15805/255 y el percentil 95 fue 1/255. Límites de 1,5 y 6 respectivamente. |
| Acento | 0 % sin trabajo y 0,00752 % con trabajo. |
| Captura y regresión | Se verificaron las 4 poses y la copia `f3.png`. Main conserva 108.996 triángulos. El fixture dio 123.712 triángulos y 13 llamadas. Pasaron build, `test:world` y `test:chat`. |
| Alta de islas | Una corrida de control con reloj real dio un máximo de 14,2 ms en 4 altas. La preparación gráfica inicial de esa corrida tomó 1,76 s. |

En Vite dev, `?fixture=islas&pose=main-close&qa-ao=0` permite comparar el AO con el original y `?fixture=islas&pose=overview&qa-shift=1` desplaza la proyección 1 px para la prueba. Las opciones de QA quedan fuera del bundle de producción. Capturas y registros locales en `target/qa-visual/`.
