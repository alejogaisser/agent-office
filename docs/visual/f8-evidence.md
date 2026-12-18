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

## F8b · taller, banco y puesto

Sin commit todavía (lo hace quien cierra la sesión).

| AC | Resultado |
| --- | --- |
| AC1 | `npm run test:roles` exit 0, ninguna `FAIL`; las 9 comunes de `estudio`, `radar`, `taller`, `banco` y `puesto` más AC13–AC17 |
| AC2 | `test:roles` y `test:citadel`: `vac4 main=125 others=59 ratio=2.12`, `CHECK vac4 ok` (taller mide 58, banco 55, puesto 56; el máximo sigue siendo estudio) |
| AC3 | `observatorio.rle` `4c0ba373…b947`; diff vacío contra `c94b0f8` (citadel, kit, test-1, main, view-models, world-api, crates, .gitignore, `archivo.rle`, `refugio.rle`); `estudio.rle` y `radar.rle` iguales a F8a; `kit sha256=7e3c373c…c754`; `citadel sha256=4c0ba373…b947` |
| AC4 | dos `bake-islands --roles`: los 8 hashes iguales; `--check` exit 0; `roles sha256=a27a48d7308669028a39d4b6363199b7208700da5a71968ae726cddeda92a9da` igual en dos corridas |
| AC5 | `typecheck`, `build`, `test:world`, `test:chat`, `test:kit`, `test:citadel`, `test:roles`: exit 0 |
| AC6 | las 4 corridas exit 0; `hero` `labels=3 overlap=0`, `overview` `labels=4 overlap=0`, `vac4=125/59=2.12` |
| AC7 | dos corridas por rol, `islands=1 labels=0`, mismo `sha256=`: estudio `b073aebb…5416` y radar `405ffae2…4963` (iguales a F8a), taller `cce2980c55cec5209c407bf5488ba90cf86f694f83a455eb49515c283fd4c898`, banco `366c945d1f2bcf2690a176341134ed9b08885c2f873bac9d246eb1d3678cce75`, puesto `8a1f008f3d9b043883de576ce97c40b0f354978374432075b52e5a0429bccf20` |
| AC8 | `roles-sheet --fase f8b` exit 0, `sha256=7eff94f8fa7c219d2980a448223d8d791b8c435841e86972ce2760b4d54f7c9f`; `f8b-roles-key.json` con 7 roles distintos; stdout solo rutas y `sha256=`; sin PNG ni JSON en `git status` |
| AC9 | taller adulterado: exit 1 con `Grilla ausente o desactualizada: …taller.rle`; restaurado: exit 0 |
| AC10 | `CHECK errors ok`; `capture-web --role nope`, `--role estudio --island-test 1`, `roles-sheet --fase f99`, `compare-ref --role nope`: los cuatro salen con 2 |
| AC11 | `CHECK textures ok` (`ice`, `snow`, `brick`, `timber`, `hay`, `wheat`, `flowers`, `sail`, `log`), `CHECK kinds ok`; los 7 tipos nuevos en `TEXTURES.md` |
| AC12 | este documento |
| AC15 | `taller.houses ok` (5 casas, 4 caras de `timberFrame` cada una, `gableRoof`), `chimneys ok` (5 de ladrillo, el ladrillo más alto 2 sobre la cumbrera, corona de pizarra arriba), `roofs ok` (1269 `tile`), `streets ok` (6/6 puertas, forja incluida, por el empedrado; `walkPath` entre todas), `forge ok` (20 `window`/`lantern`) |
| AC16 | `banco.flowers ok` (43,5 %), `windmill ok` (torre hasta y=28), `blades ok` (4 aspas en «+» en el plano z del cubo, alcance 15, 132 `sail`, 6-conexas con la torre), `field ok` (134 `wheat` en surcos), `bales ok` (7 fardos 2×2×2, uno apilado) |
| AC17 | `puesto.trees ok` (52 árboles, 42 coníferas = 81 %), `canopy ok` (80,9 %), `watchtower ok` (alto 29, plataforma 7×7, techo; árbol más alto 18, cociente 1,61) |

Resúmenes del horneado:
- `{"role":"taller","width":56,"depth":46,"bytes":42671,"blocks":36883,"grid":[56,68,46],"top":25,"bottom":-32,"height":58,"rock":65.9,"drips":"20 3..22","windows":198,"vegetation":42.1,"terrace":89.3,"pruned":{"removed":0,"total":4140},"houses":5,"chimneys":"2,2,2,2,2","tiles":1269,"streets":"6/6","forge":20}`
- `{"role":"banco","width":48,"depth":48,"bytes":22355,"blocks":23148,"grid":[48,73,48],"top":30,"bottom":-24,"height":55,"rock":62.4,"drips":"13 5..20","windows":39,"vegetation":15.8,"terrace":78.1,"pruned":{"removed":0,"total":2365},"flowers":43.5,"windmill":28,"sails":132,"reach":"15,15,15,15","wheat":134,"bales":7}`
- `{"role":"puesto","width":44,"depth":52,"bytes":35753,"blocks":29468,"grid":[44,72,52],"top":29,"bottom":-26,"height":56,"rock":62.5,"drips":"12 5..21","windows":26,"vegetation":92.5,"terrace":72.3,"pruned":{"removed":0,"total":8660},"trees":"52/42","canopy":80.9,"watchtower":"29/18"}`

Hashes: `taller.rle` `d049735fae0ff4bb00ae9ea194ea563bb03abd38bc7f6a8b488fd7da60425f5c`, `banco.rle` `9a2f703454beacd076a89644ff06f01c27d34123896ba16d71532761cca9a262`, `puesto.rle` `f29c0960d6d6a07251f335bccea5692bd0e23a3760e4418163dc8d2b50094e12`.
Informados (0029): vista aislada taller `tris=90525 calls=5 workerMs≈140`, banco `tris=50335 calls=5 workerMs≈100`, puesto `tris=83043 calls=4 workerMs≈135`; RLE 42 671, 22 355 y 35 753 bytes (antes 13 340, 12 905 y 15 317).

### Qué se lee en las capturas aisladas

- **taller**: un caserío apretado de cinco casas de piso bajo de piedra y altos de entramado oscuro con ventanas encendidas; las dos de atrás tienen dos pisos de entramado y suben la silueta hacia el fondo.
- Techos a dos aguas de tejas de terracota con cumbrera oscura y chimeneas de ladrillo con corona de pizarra: lo único rojo-naranja del archipiélago. Las calles y la plaza con el pozo quedan casi tapadas por las casas desde esta pose.
- La panza es un cono rocoso con estratos, musgo, raíces y goteos largos (ya no un plato). El entramado se lee más marrón que blanco y negro: las caras que mira la cámara están en sombra.
- **banco**: el molino domina: torre de revoque 7×7 con galería y techo cónico, y la cruz de cuatro aspas de lona con travesaños se lee de lejos; al lado un galpón de tablas con techo de pizarra.
- Delante, el trigal en surcos amarillos cercado, fardos de paja y frutales; la pradera tiene flores en manchas blancas, rojas y amarillas, pero desde lejos se ve más ocre que verde. Panza con estratos de terracota y arenisca.
- **puesto**: un bosque denso de coníferas oscuras de alturas variadas, con algunos robles más claros, y la atalaya de troncos con riostras, garita de ventanas encendidas y techo a cuatro aguas con baliza, que asoma por encima del dosel.
- Debajo, musgo, lianas y raíces largas. El claro con la fogata y el cobertizo quedan bajo los árboles desde esta pose.

### Desvíos

- Taller: las casas son de piso bajo de piedra (con puerta y ventanas) más uno o dos pisos de `timberFrame` de alto 6 con voladizo de una celda sobre las caras largas; el plan decía «9×7 con `timberFrame` en 2 pisos». Una casa tiene 13 de largo. En dos casas el relleno del entramado se remapea a `sandstone` en vez de `plaster`.
- Taller: la calle mide su recorrido sobre `cobble` con alguna celda `mossy` (91 % `cobble` en lo recorrido; `streets` exige ≥60 %). La punta de cada chimenea es el ladrillo más alto (cumbrera + 2); encima va una corona de `slatework`.
- Banco: la torre del molino es de 7×7 (plan: 5×5) y las aspas miden 12 con lona de ancho 3 (plan: 9 y 2), porque con las medidas del plan la cruz se perdía en la captura. El plano de las aspas mira a +z: con cubos no hay plano diagonal. El trigal es un rectángulo recortado por el borde de la isla.
- Banco: los estratos de la panza usan el código 38 (`tile`, textura `terracotta`), que es de arquitectura, igual que estudio usa `sandstone`.
- `flowers`: las variantes 0–2 tienen un color dominante (blanco, rojo, amarillo) y la 3 los mezcla. Con un solo verde en la paleta de 4 tonos, la pradera se lee ocre desde lejos.
- `log`: el mosaico es el mismo en las 6 caras, así que el anillo del corte se reemplaza por un nudo anillado en la corteza.
- `timber` se aclaró después de la primera captura (se leía negro). `wheat` y `flowers` entran a `vegetation`, así que la poda los trata como plantas.
- `bake-islands.mjs` y `baked-island.ts` no cambian en F8b: ya leen `composedRoles`.
- Taller mide 58 de alto, justo el presupuesto de diseño (panza más honda para que no sea un plato).

## F8c · archivo, refugio y cierre

Sin commit todavía (lo hace quien cierra la sesión).

| AC | Resultado |
| --- | --- |
| AC1 | `npm run test:roles` exit 0, ninguna `FAIL`; las 9 comunes de los 7 roles más AC13–AC19 |
| AC2 | `test:roles` y `test:citadel`: `vac4 main=125 others=59 ratio=2.12`, `CHECK vac4 ok` (archivo mide 51, refugio 45) |
| AC3 | `observatorio.rle` `4c0ba373…b947`; diff vacío contra `c94b0f8` (citadel, kit, test-1, main, view-models, world-api, crates, .gitignore); contra `ddd10d0` solo cambian `archivo.rle` y `refugio.rle`; `kit sha256=7e3c373c…c754`; `citadel sha256=4c0ba373…b947` |
| AC4 | dos `bake-islands --roles`: los 8 hashes iguales; `--check` exit 0; `roles sha256=f47f4835c599c8cf2fe294674156cd58aac7e96ee233db8e7eaae9f21f91cc24` igual en dos corridas |
| AC5 | `typecheck`, `build`, `test:world`, `test:chat`, `test:kit`, `test:citadel`, `test:roles`: exit 0 |
| AC6 | las 4 corridas exit 0; `hero` `labels=3 overlap=0`, `overview` `labels=4 overlap=0`, `vac4=125/59=2.12`; `--fixture lod`: `labels=11 overlap=0` en `hero` y `overview` |
| AC7 | dos corridas por rol, `islands=1 labels=0`, mismo `sha256=`: estudio `b073aebb…5416`, radar `405ffae2…4963`, taller `cce2980c…c898`, banco `366c945d…ce75`, puesto `8a1f008f…cf20` (los cinco iguales a F8b), archivo `1d4a6dbe562a45e523ac5bb40114e7a2545ff2d0c9e2be823a423c23d5a0a8b9`, refugio `6f7813184f787d94f9471497195f6d9d22199ae83ab5f9a6d0bdd101807efede` |
| AC8 | `roles-sheet --fase f8c` exit 0, `sha256=145ab0de8529ab95dd1ba19db6dd32cf5358927fac69c5c72ff6cc45bb29dda8`; `f8c-roles-key.json` (`030168996e92…5345`) con 7 roles distintos; stdout solo rutas y `sha256=`; sin PNG ni JSON en `git status` |
| AC9 | archivo adulterado: exit 1 con `Grilla ausente o desactualizada: …archivo.rle`; restaurado: exit 0 |
| AC10 | `CHECK errors ok`; `capture-web --role nope`, `--role estudio --island-test 1`, `roles-sheet --fase f99`, `compare-ref --role nope`: los cuatro salen con 2 y nombran el argumento o el archivo |
| AC11 | `CHECK textures ok` (los 9 de F8a/F8b más `books` y `hedge`), `CHECK kinds ok`; `books` y `hedge` en `TEXTURES.md` |
| AC12 | este documento |
| AC18 | `archivo.arches ok` (8 con vano 5), `ring ok` (8 centros a R=12,0±0,6), `books ok` (170), `ruin ok` (5 columnas cortadas a <70 % de 14; 101 bloques caídos apoyados), `weathering ok` (47,8 %), `vines ok` (51,2 % del borde) |
| AC19 | `refugio.ring ok` (17 coníferas, hueco máximo 37°), `cabin ok` (98 % `log`, techo, chimenea hasta y=11 sobre cumbrera 9, puerta en y=1), `hedges ok` (165), `fountain ok` (21), `rim ok` (100 %), `bowl ok` (94,6 %) |
| AC20 | los dos `grep` sin salida; `composedRoles.length` = 7 |
| AC21 | `CHECK distinct ok`, `distinct min=0.98 pair=estudio/refugio` |
| AC22 | los tres exit 0: `f8c-estudio-vs-ref2.png` `93f3ac45…4c71`, `f8c-archivo-vs-ref4.png` `381f3c8d…b9c5`, `f8c-refugio-vs-ref3.png` `ae719e7d…1a95` |
| AC23 | **pendiente de Alejo**: mirar `f8c-roles-sheet.png` (copiada a `/mnt/project-files/visual/f8-roles-sheet.png`, sin la clave) y anotar número → rol. F8 no se da por cerrada sin esa respuesta |
| AC24 | dos lecciones nuevas al final de `docs/lessons-learned.md` (LOD de piezas finas; lámina numerada con clave aparte) |

Resúmenes del horneado:
- `{"role":"archivo","width":54,"depth":48,"bytes":34502,"blocks":32194,"grid":[54,63,48],"top":20,"bottom":-30,"height":51,"rock":60.6,"drips":"14 4..22","windows":15,"vegetation":40.8,"terrace":92.1,"pruned":{"removed":0,"total":3388},"arches":8,"ring":"12.0±0.6","books":170,"ruin":"5/14 101","weathering":47.8,"vines":51.2}`
- `{"role":"refugio","width":42,"depth":40,"bytes":12869,"blocks":15686,"grid":[42,58,40],"top":15,"bottom":-29,"height":45,"rock":59.9,"drips":"6 4..16","windows":24,"vegetation":58.3,"terrace":100,"pruned":{"removed":0,"total":2903},"ring":"17/37","cabin":"98%/9/11","hedges":165,"fountain":21,"rim":100,"bowl":94.6}`

Hashes: `archivo.rle` `c9fbf58858e3881a30f83b08e1599b04bc87a92e885011543833953f96e1c96f`, `refugio.rle` `73202af81a105b68bb7f681a4b58f5e042a9d54eeecd28f56dc12dd65f7e262a`.
Informados (0029): vista aislada archivo `tris=65259 calls=4 workerMs≈135–157`, refugio `tris=34059 calls=5 workerMs≈72–80`; RLE 34 502 y 12 869 bytes (antes 14 600 y 11 603). Clave de la lámina f8c (no mostrar a Alejo antes de su respuesta): en `target/qa-visual/f8c-roles-key.json`.

### Qué se lee en las capturas aisladas

- **archivo**: un anillo de arcos de piedra clara con musgo y grietas, más alto atrás que adelante; arriba un arquitrabe con almenas rotas y matas de hojas que cuelgan, y lianas en tiras sobre las pilas.
- Por los vanos se ven los estantes de libros del fondo con nichos encendidos; adelante la columna de la esquina está quebrada y hay tambores, bloques de arquitrabe y cascotes por el piso empedrado. A la derecha asoma el pórtico suelto.
- La panza es honda y lobulada, con estratos grises y una banda de tierra, cortinas de musgo y goteos largos. Se lee más verde y menos «columnata alta» que la ref. 4: el fuego central y la plaza casi no se ven desde esta pose.
- **refugio**: un disco con borde y pared de caliza blanca que baja en cuenco liso hasta una punta, con pocos goteos. Arriba un anillo ordenado de coníferas frondosas, más bajas adelante y más altas atrás.
- En el centro, la cabaña de troncos con techo oscuro a dos aguas, chimenea y ventanas encendidas, y delante la fuente con faroles; por el hueco del frente entra un sendero con flores y setos bajos. Los setos y canteros interiores quedan tapados por los árboles desde esta pose.

### Lámina de los 7 roles

`f8c-roles-sheet.png`: los siete se separan por silueta y color de un vistazo: radar blanco con mástil, refugio con pared blanca en cuenco y cabaña entre árboles, estudio con aguja oscura y cascada, archivo con anillo de ruinas grises cubierto de verde, banco con la cruz del molino y el trigal, puesto con bosque oscuro y atalaya, taller con techos rojos. El par más cercano a la máquina es estudio/refugio (0,98). Los que más podrían confundirse a ojo son puesto y refugio (los dos con coníferas), aunque refugio se separa por la pared blanca y la cabaña.

### Desvíos

- Archivo: arcos del kit de span 5 con pilas de 2 y espesor 2, dos por lado de un octógono (pilas compartidas). Los arcos del frente (+x, +z) tienen pilas de 5 y los de atrás de 8, para que el patio se vea desde `main-close`; el arquitrabe sigue esa altura.
- Archivo: los arcos y las 3 columnas sanas son del kit con `limestone` (código `ashlar`, piedra clara); la piedra gris de la ref. 4 solo está en la hilada interior del arquitrabe (`shalework`) y en el desgaste `mossy`/`cracked`. Con `shalework` en todo el anillo la ruina se leía malva y sin volumen bajo la luz del atardecer.
- Archivo: las 5 columnas cortadas (la de la esquina del frente y 4 en el patio) se arman con `box`, no con el kit (una columna del kit cortada quedaría por debajo del 90 % de `pieces`). `ruin` mide el alto contiguo en el eje desde la base contra el alto de la columna sana del kit (14). Se suma un pórtico suelto afuera, a la derecha, como la ref. 4.
- Archivo: estantes en los 4 vanos de atrás (5×6), tres estanterías en el patio y una volcada con libros por el piso; los nichos `window` dan las 15 ventanas que pide la constante de satélites.
- Refugio: la cabaña mide 7×6 de paredes con techo `gableRoof` de span 9 girado (cumbrera a lo largo de z), gables de `oak` por `remap`; la chimenea de `cobble` atraviesa el techo (pierde 2 celdas del techo, `pieces` sigue ≥90 %). Está atrás a la izquierda, dentro del anillo; la conífera de atrás se corre 1,2 hacia afuera.
- Refugio: las coníferas usan una función de cono propia del compositor (copa de `leaves` con algo de `pine` en el borde), no `builder.conifer`, para que se lean más claras que las de puesto; 17 con hueco de 36° hacia +x+z. Las del frente son más bajas (6–9) que las de atrás (hasta 15).
- Refugio: la panza tiene 6 goteos (el plan dice «pocos»; la común `drips` pide ≥5 largos distintos y máximo ≥14). `bowl` cuenta caras expuestas bajo y=0 de `limestone`/`ashlar`; `rim` cuenta columnas del borde con piedra clara en y=−1..1.
- `bake-islands.mjs`: se borran `profiles` y el escalado; planta y semilla salen de `ROLE_PROFILES` y el orden de la salida es el de `composedRoles`. `generate()` queda porque hace `test-1.rle`.
- `baked-island.ts`: sin la mezcla con `makeIsland`; `meshRoleIsland` lanza si una receta no tiene grilla compuesta. `test-roles.mjs` conserva en `vac4` la rama vieja para recetas no compuestas, que ya no se usa.
- LOD medio: las copas en cono de refugio y las lianas finas de archivo se vuelven bultos en `--fixture lod` (`meshCoarse`), como anticipaba el plan para piezas finas; V-AC3 se juzga sobre la lámina de capturas cercanas.
