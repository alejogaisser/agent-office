# F4 · Generador de isla flotante al compilar

Base `visual/f3` en `dc5c7a1`. Implementar la isla experimental del [plan visual](../plan-visual-islas.md) en `/?island=test&seed=1`. El archipiélago habitual conserva sus recetas. F5 aplicará el generador a esa escala.

| Criterio | Aceptación y medición desde la grilla decodificada |
| --- | --- |
| Silueta | Altura inferior / superior entre **1,3 y 2,0**. Usar la cara superior de la terraza de referencia (y = 0,5) y los extremos ocupados, incluyendo vegetación y goteos. |
| Goteos | **≥8** columnas de raíz separadas, conectadas a la roca y con **≥10** vóxeles verticales consecutivos. |
| Vegetación | **50–70 %** de las columnas de la planta con césped o musgo en su cara superior expuesta. Contar una vez cada columna y descontar la superficie cubierta por agua. |
| Lianas | **≥40 %** de las columnas del borde con una liana adjunta de **5–20** vóxeles. El borde se mide por contacto ortogonal con el vacío en planta. |
| Desborde | **≥1** vertido conectado a agua en terraza con caída visible. |
| Grilla | **≤150.000 bytes** con RLE. La semilla 1 da bytes idénticos en dos horneados y el decodificador reconstruye todas las celdas. |
| Capturas | Generar `f4.png` y `f4-hero.png` del fixture habitual y una captura `f4-test-hero.png` de la semilla 1. Verificar 1 isla en la vista de prueba y 4 en hero habitual, con los recuentos de geometría de F3 en el fixture habitual. |

El generador usa ruido coherente con semilla para el contorno, los estratos y la distribución de musgo. Separa roca, raíces y lianas en la grilla para poder auditar su forma y cobertura después de comprimirla. El horneado corre desde `scripts/bake-islands.mjs` y antes del build de UI. El visor de desarrollo usa el archivo horneado y el mallador actual en el worker. Generador y visor experimental quedan fuera del bundle de producción.

Alcance en el generador, el formato RLE, su integración con Vite y el visor de desarrollo, y el script de captura. Las referencias originales siguen pendientes, así que la inspección visual usa las medidas del plan y la meta escrita.

## Evidencia de la semilla 1

| Medición | Resultado |
| --- | --- |
| Silueta | 24 bloques debajo y 13 encima de la terraza. Relación **1,846×**. |
| Goteos | **12** raíces conectadas de **10–15** bloques. La separación mínima entre raíces largas fue 4,47 bloques. |
| Vegetación | **724/1.214** columnas, **59,64 %**. |
| Lianas | **73/111** columnas del borde, **65,77 %**. |
| Desbordes | Dos caídas conectadas, de **17 y 13** bloques. |
| RLE | **12.320 bytes** para una grilla de 55×47×51 con 16.931 vóxeles ocupados. Los dos horneados reprodujeron el SHA-256 `f908b1fb612ebd15d4fee7a264d5153e1aac8152c713ef4f4b3fd0071d10901d`. La lectura independiente de los tramos confirmó las métricas. |
| Capturas | En Edge headless, la vista de prueba mostró una isla y repitió el SHA-256 de la imagen en dos procesos. El fixture habitual conservó cuatro islas, 108.996 triángulos de Main y 13 llamadas. Tres poses coincidieron píxel a píxel con F3 y `hero` difirió en 310 de 1.024.000 píxeles (**0,0303 %**). |
| Build | Pasaron build, `test:world` y `test:chat`. El build de producción no incluye el visor ni la grilla experimental. El decodificador rechazó un archivo truncado y un tramo RLE vacío. |

`node scripts/bake-islands.mjs --check` valida el archivo versionado. Con Vite dev, `/?island=test&seed=1` muestra la isla y `node scripts/capture-web.mjs --fase f4 --island-test 1` guarda `f4-test-hero.png`. La captura habitual se guarda con `node scripts/capture-web.mjs --fase f4`. Las imágenes y registros están en `target/qa-visual/`.
