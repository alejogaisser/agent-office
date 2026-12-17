# Texturas del archipiélago

Agent Office genera estas texturas originales en `voxel-materials.ts`. Cada material produce un mosaico de 16 × 16 píxeles con patrones y paletas propios. Las seis caras de cada bloque se muestrean con vecino más cercano y sin mipmaps. La roca y la tierra usan vetas escalonadas. Los mapas de normales de la piedra derivan la dirección del relieve de las juntas y fragmentos del mismo mosaico, de modo que la luz lateral revela los bordes. El follaje y el musgo combinan manchas amplias con detalles de un píxel.

El shader de agua y espuma muestrea la posición de cada bloque en el mundo en pasos de 1/16 de bloque. Las caras horizontales muestran ondas que recorren el remanso y las verticales muestran vetas descendentes con destellos sobre las crestas. El brillo también depende del ángulo de la vista. La fase cero fija el patrón cuando el movimiento está reducido o el ambiente está apagado.

Los tres estratos de bruma al pie de la cascada son `mistWater`, `mistBlend` y `mistTail`. Comparten el patrón de agua y atenúan su color y cobertura progresivamente hasta cero. Una trama de recorte fija en coordenadas del mundo mantiene la profundidad de los bloques sin ordenar superficies transparentes.

Los faroles de las rutas usan un vidrio neutro de 16 × 16 píxeles con un marco fino. El tinte por instancia conserva la dirección de cada relevo sin cambiar la textura.

El cielo de `voxel-sky.ts` es un fondo procedural original. Su textura precalculada representa la atmósfera y las nubes. Los bloques del archipiélago conservan sus mosaicos de 16 × 16.
