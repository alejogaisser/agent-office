# Texturas del archipiélago

Agent Office genera estas texturas originales en `voxel-materials.ts`. Cada material produce un mosaico de 16 × 16 píxeles con patrones y paletas propios. Las seis caras de cada bloque se muestrean con vecino más cercano y con mipmaps al achicar (0028). La roca y la tierra usan vetas escalonadas. Los mapas de normales de la piedra derivan la dirección del relieve de las juntas y fragmentos del mismo mosaico, de modo que la luz lateral revela los bordes. El follaje y el musgo combinan manchas amplias con detalles de un píxel.

El kit arquitectónico (F6) suma tres texturas originales de 16 × 16. `plaster` es un revoque claro con manchas suaves y, según la variante, una grieta fina. `roof` son hileras de tejas de 4 píxeles con la línea inferior oscura y juntas verticales desplazadas 2 píxeles en las hileras alternas; lleva mapa de normales como la piedra. `copper` ya no comparte el dibujo de tablas de `oak`: es chapa con juntas alzadas cada 4 píxeles y vetas de pátina. `plaster` y `roof` se agregan al final de la paleta para que el resto conserve su capa y su semilla.

El shader de agua y espuma muestrea la posición de cada bloque en el mundo en pasos de 1/16 de bloque. Las caras horizontales muestran ondas que recorren el remanso y las verticales muestran vetas descendentes con destellos sobre las crestas. El brillo también depende del ángulo de la vista. La fase cero fija el patrón cuando el movimiento está reducido o el ambiente está apagado.

Los tres estratos de bruma al pie de la cascada son `mistWater`, `mistBlend` y `mistTail`. Comparten el patrón de agua y atenúan su color y cobertura progresivamente hasta cero. Una trama de recorte fija en coordenadas del mundo mantiene la profundidad de los bloques sin ordenar superficies transparentes.

Los faroles de las rutas usan un vidrio neutro de 16 × 16 píxeles con un marco fino. El tinte por instancia conserva la dirección de cada relevo sin cambiar la textura.

El cielo de `voxel-sky.ts` es un fondo procedural original. Su textura precalculada representa la atmósfera y las nubes. Los bloques del archipiélago conservan sus mosaicos de 16 × 16.

Las islas de rol (F8a) suman dos ramas originales de 16 × 16. `snow` es nieve en ventisqueros: bandas suaves que ondulan en diagonal con una sombra azulada y algún destello de un píxel, y cada variante corre la onda. `ice` es hielo translúcido celeste con grietas claras en zigzag que cruzan el mosaico y burbujas oscuras sueltas; las cuatro variantes desplazan las grietas. `sandstone` pasa a tener código de grilla (37) y conserva su rama de estratos.
