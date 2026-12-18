# F8 · Evidencia

Rama `visual/f8`, base `c94b0f8`. RAM, CPU, triángulos, llamadas, ms y KB se informan y no bloquean (decisión 0029).

## F8a · base común, estudio y radar

Sin commit todavía (lo hace quien cierra la sesión).

| AC | Resultado |
| --- | --- |
| AC1 | `npm run test:roles` exit 0, 33 líneas `CHECK … ok`, ninguna `FAIL`; las 9 comunes de `estudio` y `radar` más AC13–AC14 |
| AC2 | `test:roles` y `test:citadel`: `vac4 main=125 others=59 ratio=2.12`, `CHECK vac4 ok` |
| AC3 | `observatorio.rle` `4c0ba373…b947`; diff vacío contra `c94b0f8` (citadel, kit, test-1, main, view-models, world-api, crates, .gitignore y los `.rle` de taller, banco, archivo, puesto, refugio); `kit sha256=7e3c373c…c754`; `citadel sha256=4c0ba373…b947` |
| AC4 | dos `bake-islands --roles`: los 8 hashes iguales; `--check` exit 0; `roles sha256=` igual en dos corridas |
| AC5 | `typecheck`, `build`, `test:world`, `test:chat`, `test:kit`, `test:citadel`, `test:roles`: exit 0 |
| AC6 | las 4 corridas exit 0; `hero` `labels=3 overlap=0`, `overview` `labels=4 overlap=0`, `vac4=125/59=2.12` |
| AC7 | dos corridas por rol, `islands=1 labels=0`: estudio `b073aebb61e2dff10f15bdf4c47814602b561d31cb97d5389ec23cc575c95416`, radar `405ffae2eb56ad1f55f37b0394f9bc92c4f8b053e376ef87ae46f279f37f4963` |
| AC8 | `roles-sheet --fase f8a` exit 0; `f8a-roles-sheet.png` (7 recuadros + clave de lectura) y `f8a-roles-key.json` (7 roles distintos); stdout solo rutas y `sha256=`; sin PNG ni JSON en `git status` |
| AC9 | radar adulterado: exit 1 con `Grilla ausente o desactualizada: …radar.rle`; restaurado: exit 0 |
| AC10 | `CHECK errors ok`; `capture-web --role nope`, `--role estudio --island-test 1`, `roles-sheet --fase f99`, `compare-ref --role nope`: los cuatro salen con 2 |
| AC11 | `CHECK textures ok` (`ice`, `snow`), `CHECK kinds ok`; `ice`, `snow` y `sandstone` en `TEXTURES.md` |
| AC12 | este documento |
| AC13 | `estudio.spire ok` (6,0, punta y=38 = celda más alta), `tower ok` (7×7, techo y=20), `silhouette ok` (38/16), `arches ok` (5 con vano 5), `waterfall ok` (17 con bruma), `vegetation ok` (52,8 %) |
| AC14 | `radar.snow ok` (75,5 %), `peak ok` (y=12, a ≤6 del centro), `mast ok` (3×3, 20 de alto, sobre el pico), `dish ok` (17), `pines ok` (10 nevadas) |

Resúmenes del horneado:
- `{"role":"estudio","width":48,"depth":44,"bytes":19361,"blocks":17973,"grid":[48,81,44],"top":38,"bottom":-20,"height":59,"rock":62.5,"drips":"15 4..17","windows":98,"vegetation":52.8,"terrace":85,"pruned":{"removed":0,"total":2424},"spire":"6.0@38","arches":5,"waterfalls":"17"}`
- `{"role":"radar","width":40,"depth":40,"bytes":14213,"blocks":11978,"grid":[40,77,40],"top":34,"bottom":-20,"height":55,"rock":57.9,"drips":"10 3..15","windows":16,"vegetation":5.8,"terrace":74.6,"pruned":{"removed":0,"total":1788},"snow":75.5,"peak":12,"mast":20,"dish":17,"pines":10}`

Hashes: `estudio.rle` `66619b438a348c37d5c7ff798cd916ddb288bc0024c0c00ccfee0021e678cdf1`, `radar.rle` `3402a84a505937ec5bec75ea49861b5d91e27e65c665a5b527511817bab61a83`.
Informados (0029): vista aislada estudio `tris=50115 calls=5 workerMs≈78`, radar `tris=31547 calls=4 workerMs≈54`; RLE 19 361 y 14 213 bytes (antes 12 530 y 11 120); horneado de los 9 archivos en ≈1 s.

### Qué se lee en las capturas aisladas

- **estudio**: una torre de revoque con campanario, cornisa con pináculos de oro y chapitel oscuro con punta de oro, atrás a la izquierda; a su lado un ala de dos pisos con loggia de arcos de arenisca y techo a dos aguas.
- Delante, patio de arenisca con fuente y canal que cae al borde este en una cascada larga con bruma; parterre de setos y cerezos, coníferas atrás.
- La panza baja en cono con estratos de arenisca y tierra y pocos goteos; ya no es una pared verde. El chapitel se lee algo corto y oscuro.
- **radar**: lo único blanco del archipiélago: repisa nevada con carámbanos de hielo en el borde, pico de pizarra con nieve, coníferas nevadas y una caseta de piedra con ventanas encendidas.
- El mástil reticulado 3×3 en bandas blancas y oscuras sube del pico y termina en el disco y la baliza; la panza es corta y oscura desde esta pose.

### Desvíos

- `scripts/test-citadel.mjs`: además de `vac4`, el `kinds` comparaba `materialKind.length` con `shalework + 1`; ahora usa el código más alto de `material` (cambio mecánico por los códigos 35–37).
- `snow` ya estaba en `palette` sin rama propia; F8a le da rama en `texel()` (no hay nieve en Main, su grilla no cambia).
- Radar: el mástil usa postes en bandas de `plaster` y `wire` con hiladas de `slatework` cada 4, en vez de `wire` liso: todo `wire`/`slatework` se leía como un palo negro.
- Radar: centro del pico movido de (−3, −4) a (−2, −3) para que quede a ≤6 del centro.
- Chapitel r1 y mástil 3×3 desaparecen en el LOD medio (`meshCoarse`), como anticipa el plan.
