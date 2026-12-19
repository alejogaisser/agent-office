# F7 · Evidencia

Rama `visual/f7`. Sin commit todavía. RAM, CPU, triángulos, llamadas, ms y KB se informan y no bloquean (decisión 0029).

| AC | Resultado |
| --- | --- |
| AC1 | `npm run test:citadel` exit 0, 25 líneas `CHECK … ok`, ninguna `FAIL` |
| AC2 | `arches ok` (43 arcos, todos con hueco 5), `terraces ok` (T0 y=0, T1 y=4, azotea A y=14; escaleras transitables), `pieces ok` |
| AC3 | `dome ok`: radio 11 sobre tambor con ventanas, cobre más alto en y=41, centro en el palacio |
| AC4 | `satellite ok` (3 componentes sin puentes; hueco 4, euclídeo), `colonnade ok` (10 columnas a R=6), `bridge.stone ok` |
| AC5 | `spires ok` (9 chapiteles de 6,0 a 6,7; punta más alta en y=56), `waterfalls ok` (37 y 39), `bridge.rope ok` |
| AC6 | `drips ok` (28, 6..31, sd 7,9), `roots ok` (22), `legs ok` (0), `vines ok` (57,9 %), `moss ok`, `underside ok` (fondo −61) |
| AC7 | `coverage ok` (67,8 %; cuadrantes 80/73/69/51), `vegetation ok` (28,4 %), `floating ok` (1 componente; poda 6 de 18 844, 0 sueltas) |
| AC8 | `vac4 main=125 others=40 ratio=3.13` |
| AC9 | `hero` y `main-close`: `vac4=125/40=3.13` |
| AC10 | dos horneados: `4c0ba373811ca2447b58456deeffe626886493138e206d5b81204b821959b947`; `--check` exit 0; `citadel sha256` igual |
| AC11 | diff vacío; `kit sha256=7e3c373c553a99419e0b43ad87068d39845ad047ed9eb8077eceee7e8f29c754` |
| AC12 | `typecheck`, `build`, `test:world`, `test:chat`, `test:kit`, `test:citadel`: exit 0 |
| AC13 | las 4 corridas exit 0 (4 poses; `--island-test 1`; `--kit 1`; `--fixture lod`) |
| AC14 | dos corridas de `main-close`: `sha256=c44cf81ec5767ed43fbde8d6062437e5b7073b50481ad14c041dd0cb2bd3d387` |
| AC15 | `main-close` `mainScreen=0.279,0.111,0.718,0.967` (alto 0,856); `hero` `0.315,0.165,0.683,0.893` |
| AC16 | `windows ok` (337); `hero` asentado (corte = `top`), `labels=3`, como `f6-hero` |
| AC17 | `target/qa-visual/f7-vs-ref1.png`, exit 0; sin PNG en `git status` |
| AC18 | ver abajo |
| AC19 | adulterada: exit 1 con `Grilla ausente o desactualizada: …observatorio.rle`; restaurada: exit 0 |
| AC20 | `errors ok`; `--ref 9` y `--fase f99` terminan con 2 y nombran el archivo que falta |
| AC21 | 0029 creado; dos lecciones al final de `lessons-learned.md` |

Resumen de Main del horneado:
`{"blocks":172551,"grid":[96,130,80],"top":63,"bottom":-61,"height":125,"arches":43,"waterfalls":"37,39","drips":"28 6..31 sd=7.9","roots":22,"coverage":67.8,"vegetation":28.4,"vines":57.9,"windows":337,"copper":2868}`.
Informados (0029): RLE de Main 151 277 bytes (antes 22 907), horneado de los 9 archivos en unos 570 ms, `tris=172322 mainTris=155634 calls=14 workerMs≈640–840`.

## AC18, inspección de `f7-vs-ref1.png` y `f7-hero.png`

- Se ven (a) la loggia de arcadas sobre la terraza T1, con el salón vidriado arriba; (b) la cúpula de cobre, que queda como centro una vez bajada la torre del frente; (c) la columnata abierta sobre el satélite, a la izquierda; (e) cortinas de lianas de largos variados; y (f) goteos de largo y ancho variados, sin patas de mesa.
- (d) El puente de piedra al satélite casi no se ve desde `main-close` (queda detrás del borde); el colgante del peñón, a la derecha, tampoco.
- Los chapiteles no quedan cortados y la etiqueta va sobre la aguja central, sin tapar la cúpula.
- En `overview` con `--fixture lod`, Main en el nivel medio se lee como una masa: las etiquetas la tapan en buena parte y la cúpula y los chapiteles casi no se distinguen. No pasa esa parte.

## Diferencias con la ref. 1

Se parece en la composición (palacio con cúpula verde en el centro, rotonda de columnas en una roca satélite, panza verde con goteos, cascada).
No se parece en la vista: la cámara es alta y la panza se ve poco. Tampoco en la luz (cielo violeta, F9), en la densidad de follaje de la ref. ni en la ligereza: la arquitectura es más maciza y los chapiteles son más numerosos.

## Desvíos del plan

- Medidas: A de 45×33 y B de 31×25 (arcadas enteras de vano 5), torres de 7×7, cúpula de radio 11, peñón con mordida de 13, satélite de radio 8 y columnata de 10 columnas a R=6 y alto 11. La torre de la esquina +x+z es baja (chapitel de radio 1) para no tapar la cúpula.
- El borde de Main es una cornisa en y=−1, para que las lianas empiecen debajo de y=0 (`vines` y `y0` piden cosas opuestas sobre el borde). Los puentes bajan desde y=−1.
- `y0` cuenta los bloques en y=0 fuera de las tres rocas (12). Fuera de la máscara de Main hay 39: la columnata y la atalaya que pide el plan cruzan y=0.
- El hueco Main–satélite se mide con distancia euclídea horizontal: con Chebyshev da 3 por un par en diagonal.
- `pieces` toma como iguales `ashlar`, `mossy` y `cracked` (el desgaste del plan cambia celdas de las piezas).
- T1 tiene dos muescas a nivel T0 en las cabeceras de los puentes, para las galerías. Entra la galería del satélite (2 arcos por lado); la del peñón no entra.
- No se cambió `aim()`.
