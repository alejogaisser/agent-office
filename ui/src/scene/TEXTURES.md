# Texturas del archipiélago

Agent Office genera estas texturas originales en `voxel-materials.ts`. Cada material produce un mosaico de 16 × 16 píxeles con patrones y paletas propios. Las seis caras de cada bloque se muestrean con vecino más cercano y sin mipmaps. La roca y la tierra usan vetas escalonadas, y el follaje y el musgo combinan manchas amplias con detalles de un píxel.

El shader de agua y espuma muestrea la posición de cada bloque en el mundo en pasos de 1/16 de bloque. Las caras horizontales muestran ondas que recorren el remanso, mientras las caras verticales muestran un flujo descendente continuo. El brillo depende del ángulo de la vista y de las crestas de la textura. La fase cero fija el patrón cuando el movimiento está reducido o el ambiente está apagado.

Los faroles de las rutas usan un vidrio neutro de 16 × 16 píxeles con un marco fino. El tinte por instancia conserva la dirección de cada relevo sin cambiar la textura.
