# Meta visual de las islas

Fuente: plan v1 y v2 aprobado, 2026-12-17 (`docs/plan-visual-islas.md`). Los colores son aproximados, leídos de capturas de las referencias (`docs/refs/README.md`).

## Medidas

| Rasgo | En las referencias | Meta | Se verifica en |
| --- | --- | --- | --- |
| Escala | La isla de la ref. 1 mide unos 200 bloques de ancho; una ventana gótica, 3 a 5 | Main 96 × 80 de planta; satélites de 40 a 56 de lado | F5 |
| Altura de Main | Una isla principal que domina | Main ≥2× la altura de cualquier otra isla | V-AC4 |
| Silueta | Arriba casi plana; abajo un cono irregular con goteos largos de tierra y raíces | La parte de abajo mide 1,3 a 2 veces el alto de la de arriba; ≥8 goteos de ≥10 bloques | F4 |
| Vegetación | Musgo y hojas cubren casi todo y cuelgan por los bordes como cortinas | 50 a 70 % de la superficie; lianas de 5 a 20 bloques en ≥40 % del borde | F4 |
| Arquitectura | Piedra gris clara, arcadas, columnatas, contrafuertes, chapiteles finos, cúpula verde cobre, entramado (ref. 3) | Chapiteles de 6:1 a 10:1; arcos de ≥5 bloques | F6, F7 |
| Paleta | Ver tabla de abajo | Saturación moderada (HSV S ≤0,65, la de los colores de la tabla) | F3, F9 |
| Luz | Sol cálido de día, sombra suave en los rincones, niebla blanca azulada, brillo en lo claro | AO por vértice de 4 niveles, sol a ≈45°, niebla clara, sin bloom (faroles y agua emisivos) | F3, F9, V-AC5 |
| Cámara | Perspectiva desde 20 a 35° de altura | Perspectiva de ≈35° de campo, inclinación de 10° a 80°, giro de 360°. En F0 las poses usan la ortográfica actual | F1, V-AC17 |
| Presupuestos | n/a | ≤1,5 millones de triángulos en `overview` con 12 islas; `calls` ≤150; ≤16 ms por isla nueva; mallado ≤1.500 ms; `privateMB` ≤500; grilla comprimida ≤150 KB | F2, F4, F5, V-AC12 |

## Paleta

| Uso | Hex |
| --- | --- |
| Piedra clara | `#b8b8b0` |
| Piedra oscura | `#7d7f80` |
| Musgo oscuro | `#4f7a2e` |
| Musgo claro | `#8fb04a` |
| Tierra | `#8a5a3c` |
| Techos | `#3b3f4a` |
| Flores lilas | `#c9a8d8` |
| Agua turquesa | `#3fa6b0` |
| Niebla | blanco azulado, se mide en F9 (hoy `#4a4878`, violeta) |

## Poses

| Pose | Qué encuadra | Comparar con |
| --- | --- | --- |
| `hero` | Main sola (en F0, con la cámara ortográfica actual) | ref1 |
| `overview` | Encuadre automático, todas las islas | ref2, como clima |
| `main-close`, `island-close` | Llegan en F1 | n/a |

Capturar: `node scripts/capture-web.mjs --fase f<n>` (deja los PNG en `target/qa-visual/`).
