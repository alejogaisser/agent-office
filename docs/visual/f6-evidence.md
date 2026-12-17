# F6 · Evidencia

Rama `visual/f6`. Sin commit todavía. RAM y CPU no bloquean (decisión del usuario, 2026-12-17).

| AC | Resultado |
| --- | --- |
| AC1 | `npm run test:kit` exit 0, 60 líneas `CHECK`, ninguna `FAIL`; las 10 piezas tienen `count`, `bounds`, `symmetry`, `rotation` y `connected` |
| AC2 | 10 líneas `.count ok` con todas las filas de la tabla |
| AC3 | `arch.opening ok` (5 y 7), `catalog.arches ok` (hueco 5, 7, 7, 7; el arco con vitral se mide sin relleno) |
| AC4 | `spire.ratio ok` (6 y 7), `catalog.spires ok` (7,0 y 6,0) |
| AC5 | `kit sha256=7e3c373c553a99419e0b43ad87068d39845ad047ed9eb8077eceee7e8f29c754` en dos corridas |
| AC6 | `errors ok` (11 casos) |
| AC7 | `kinds.exist`, `palette.order`, `palette.saturation` ok; `tsc --noEmit` sin errores |
| AC8 | `target/qa-visual/f6-kit-hero.png`, `islands=1 exhibits=11 arches=5,7,7,7 spires=7.0,6.0` |
| AC9 | dos corridas: `sha256=e63dac340aef3184345341399cf0afab5d1c23ad29f0a3306495901bd942900a` |
| AC10 | ver abajo |
| AC11 | capturas de siempre (4 poses y `f6-test-hero.png`) con exit 0 |
| AC12 | `typecheck`, `build`, `test:world` y `test:chat` con exit 0 |
| AC13 | sin coincidencias en `ui/dist` |
| AC14 | `TOKENS ok`, `CONTRAST ok`, STYLE con solo `voxel-materials.ts:25 banned color` |
| AC15 | `bake-islands --roles --check` exit 0, diff vacío en los archivos prohibidos |
| AC16 | los tres casos inválidos terminan con 2 sin abrir el navegador |

Métricas de la captura del kit: `tris=52675 calls=4 voxels=14216 workerMs=109.9 a 197.7` (según la corrida).

## AC10, inspección de `f6-kit-hero.png`

- (a) Se ven las 11 exhibiciones; ninguna de la fila de adelante tapa más de la mitad de una de atrás. La fila de adelante quedó ordenada con el entramado a la derecha (el más cercano a la cámara).
- (b) Se ve cielo a través de los arcos sin relleno de la arcada y del arco de 5; el del medio de la arcada lleva el vitral.
- (c) Las puntas de los dos chapiteles (con remate dorado) quedan dentro del cuadro.
- (d) La leyenda lista las 6 de atrás y las 5 de adelante en el orden en que aparecen.
- (e) El revoque (casa), el techo de tejas oscuro (chapiteles y casa) y el cobre de la cúpula se distinguen de la piedra. A esta distancia el techo se lee casi negro y casi no muestra las hileras.

## Diferencias con la ref. 1

Se parece en las agujas altas y en la cúpula verde sobre un tambor. No se parece en la escala (aquí son piezas sueltas sobre una plataforma) ni en la densidad, que llega con F7 y F8.

## Desvíos del plan

El plan lista 13 exhibiciones y pide 11. Se dejaron 11 y se eliminaron «Entramado» y «Techo a dos aguas» sueltos, porque la casa los muestra a los dos. Se rebalancearon las filas (6 atrás, 5 adelante) y las filas quedaron en z = ±12.
