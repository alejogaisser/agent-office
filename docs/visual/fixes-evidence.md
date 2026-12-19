# Fixes · Evidencia

Rama `visual/fixes` sobre F10 QA (`6af51ad`), plan del arquitecto en `1d6050c`. Plan: [fixes-plan.md](fixes-plan.md). Una sección por tanda. Capturas en `target/qa-visual/` (no entran al repo). Por 0029, triángulos, llamadas y tiempos se informan y no bloquean.

## fixes-a · Worker, pruebas de `scene/`, limpieza

Sin commit al escribir esto. Cambios:
- `ui/src/scene/voxel-mesh-batch.ts` (nuevo, sin `import.meta.glob`): `meshRoleIsland` y `blocksOf` (movidos desde `baked-island.ts`), `buildRoleBatch(kinds, loadGrid)`, `meshTransferables` (buffers sin repetir), `isMeshBatch` y los tipos `MeshRequest`/`MeshBatch`.
- `voxel-mesh.worker.ts`: envoltorio fino de `buildRoleBatch` (las vistas DEV siguen igual); DEV `qaFail: "error" | "garbage"`, leído dentro del guard DEV para que producción no guarde rastro.
- `index.ts`: `BOOT_TIMEOUT_MS = 15000`; `boot()` reentrante con contador `attempts` (las respuestas tardías se ignoran); `onmessage` valida con `isMeshBatch`; error, respuesta ilegible o timeout → `fallBackToMain` (aviso `data-boot="fallback"`, `role="status"`, `setTimeout(0)`, `import("./baked-island")` y el mismo camino que el worker: `finishBoot` → `prepareGraphics`, `meshReady`, `pending`). Si falla también: `failedMesh` muestra siempre (no solo en DEV) `data-boot="failed"`, `role="alert"`, «No se pudo preparar el mundo.» y el botón «Reintentar», que reencola el último `setWorld` y el último `focus` y llama a `boot()`. `stats().boot = { state, source, attempts, timeoutMs, error }` (`error` conserva por qué se dejó el worker). DEV `?qa-worker=error|hang|garbage|fail-once`.
- `voxel-camera.ts` exporta `islandBounds` (movido de `index.ts`, misma lógica); `voxel-islands.ts` exporta `detailFor` y `pickDetail` (lo que `update()` hacía en línea).
- `styles.css`: `.voxel-empty[data-boot]` (grilla con `--gap`, `pointer-events: auto` porque `#overlay` no recibe clics) y su `.btn` en `--mono` sin mayúsculas ni espaciado.
- `scripts/test-scene.mjs` + `npm run test:scene` (18 casos); `test-ambient.mjs`: `open({ waitReady: false })`, `until()`/`finish()` y los casos `fixes.worker-*`; `capture-web.mjs`: `--fase fixes[a-z]?` y `boot=`/`cam=` en la métrica; `test-roles.mjs`: `vac4` sin la rama muerta.

### Criterios

| AC | Resultado |
|----|-----------|
| AC1 | `cd ui && npm run typecheck && npm run build; echo "exit=$?"` → **PASS** `exit=0` (chunks: `index` 690,29 kB, `baked-island` 445,62 kB aparte con las grillas, solo se pide en el fallback; `voxel-mesh.worker` 526,89 kB) |
| AC2 | **PASS**. `test:world` 9, `test:chat` 6, `test:kit` 60, `test:citadel` 25, `test:roles` 104, `test:motion` 17, `test:scene` 18 `CHECK … ok`; `test:ambient` completa en una corrida: **36/36** `CHECK … ok` (32 previos + 4 `fixes.worker-*`), `exit=0`, `ambient.on` +312 cuadros/30 s (igual a F10). Ninguna línea `FAIL` ni `SUITE_FAIL` |
| AC3 | `node scripts/capture-web.mjs --fase fixesa` ×2 → **PASS**: `exit=0` las dos, `overlap=0` y `boot=worker` en las 4 poses, mismos hashes entre corridas **e iguales a F10d** (tabla abajo) |
| AC4 | **PASS**: `grep -lE "qa-worker\|qaFail\|__aoScene\|qa-ambient" dist/assets/*.js` → `n=1`; `grep -l "No se pudo preparar el mundo" dist/assets/*.js \| wc -l` → `1` |
| AC5 | **PASS**: `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC6 | `--fase fixesa --fixture lod --pose overview,hero` → `exit=0`; tabla de medición abajo |
| AC7 | **PASS** `CHECK fixes.worker-error ok`: aviso `data-boot="fallback"` (`role="status"`) antes de mover el reloj; tras `runFor(3000)` `boot = {state:"ready", source:"main", attempts:1}` (`error` «Falla de prueba del worker (qa-worker)»), `meshReady=true`, aviso fuera, `lod {near:0, mid:1, far:3}` = caso normal, 0 `pageerror` |
| AC8 | **PASS** `CHECK fixes.worker-hang ok`: `timeoutMs=15000`; a `runFor(14900)` `state="loading"` y sin aviso; a `runFor(200)` más aparece `data-boot="fallback"`; tras `runFor(3000)` `ready`/`main`/1 (`error` «El worker no respondió en 15 s»), lod = normal, 0 `pageerror` |
| AC9 | **PASS** `CHECK fixes.worker-garbage ok`: `{ nope: 1 }` → fallback igual que AC7 (`error` «Respuesta del worker ilegible»), `source="main"`, 0 `pageerror` |
| AC10 | **PASS** `CHECK fixes.worker-retry ok`: `data-boot="failed"`, `role="alert"`, «No se pudo preparar el mundo.» y `button` «Reintentar»; colores calculados del aviso y del botón `rgb(230,230,230)` / `rgb(58,58,58)` / `rgb(15,15,15)` (grises, saturación 0: nada en [330°, 20°]); 3 Tab llegan al botón y Enter lo activa; luego `boot = {state:"ready", source:"worker", attempts:2}`, aviso fuera, `lod` idéntico al normal `{near:0, mid:1, far:3}` |
| AC11 | **PASS** `cd ui && time npm run -s test:scene` → `exit=0`, `real 0m1.240s`; `CHECK … ok` en los 18: `lod.detail` (8 casos), `lod.pick`, `mesh.cube`, `mesh.cull` (10 y 54 caras), `mesh.liquid`, `mesh.ao` (pared 3,2,3,2; esquina 0), `rle.roundtrip` (tramo de 90 000 celdas, 8 `.rle` byte a byte), `rle.errors`, `layout.spacing` (66 pares, holgura mínima 0,62), `layout.stable`, `route.ends`, `batch.roles` (8 recetas en ~1 s), `batch.transfer` (296 buffers), `batch.error`, `batch.guard`, `camera.fit` (20 cajas, NDC máx. 0,931), `camera.clear`, `camera.hit` |
| AC12 | **PASS**: `grep -nE "makeIsland\|occupiedCells" scripts/test-roles.mjs` → `n=1`; `vac4 main=125 others=59 ratio=2.12` y `roles sha256=f47f4835c599c8cf2fe294674156cd58aac7e96ee233db8e7eaae9f21f91cc24` |

### Capturas deterministas (AC3: 1280×800, reloj falso, `--at 45000`)

| Pose | sha256 (corridas 1 y 2) | F10d | overlap | boot | cam |
|------|-------------------------|------|---------|------|-----|
| hero | `0dd4f83a4bce6e8e6f0b2f651024fc5589474041b34e3cedc945d04134ed097f` | `0dd4f83a4bce…` | 0 | worker | 200.22,173.99,256.69 |
| overview | `41758fd01b7359ae113ca73adebff0d0bfbcf4a0bd2ce586e996167a563017fc` | `41758fd01b73…` | 0 | worker | 272.67,213.54,299.93 |
| main-close | `3c74752894fbbf42b716ee6d7dfd9555d79360c9f0edb3b5462cd01292d87152` | `3c74752894fb…` | 0 | worker | 170.61,148.55,218.73 |
| island-close | `16427cf8bc03747b933bc0dfe114b7bca2af937938736909f602137cec8ac8cb` | `16427cf8bc03…` | 0 | worker | -27.86,80.56,110.31 |

### Medición (AC6, informativa, 0029)

| Pose (`--fixture lod`) | F10d | fixes-a |
|------------------------|------|---------|
| overview | `tris=125769 calls=24 workerMs=724 lod=0/6/6` | `tris=125769 calls=24 workerMs=685.0 lod=0/6/6 boot=worker` (sha256 `62640baf1045…`) |
| hero | `tris=389389 calls=24 workerMs=672 lod=1/11/0` | `tris=389389 calls=24 workerMs=711.7 lod=1/11/0 boot=worker` (sha256 `d9e8a121262d…`) |

`workerMs` en las capturas de AC3: 652–815 ms. `batch.roles` en Node arma las 8 recetas en 911–996 ms (equipo de 4 núcleos), referencia de lo que congela el fallback en el hilo principal.

### Notas y desvíos
- `index.ts` importa `buildRoleBatch`/`isMeshBatch` de `voxel-mesh-batch.ts` de forma estática (el validador hace falta en el arranque normal) y solo `baked-island` con `import()`. El plan pedía `import("./voxel-mesh-batch")`; así las grillas igual quedan en un chunk aparte (`baked-island`, 445 kB) que solo se pide en el fallback, y el bundle inicial suma solo el mallador.
- `baked-island.ts` reexporta `meshRoleIsland` desde el módulo nuevo para no romper importadores.
- Se conserva la cola `pending` durante el arranque (relays incluidos) como hasta ahora; además se guardan `latestWorld` y `latestFocus`, que son lo único que «Reintentar» vuelve a encolar tras una falla total.
- Las vistas DEV de vista previa (`island=test`, `kit=1`, `island=role`) no usan el fallback (arman una receta especial): si el worker falla van directo al aviso `failed`, con el detalle del error en una segunda línea (antes era un `<p role="alert">` solo en DEV).
- `test-ambient`: los casos de fallback esperan en tiempo real tras `runFor(3000)` a que termine el `import()` del chunk (es asíncrono de verdad, no del reloj falso). La línea base de `lod` sale de un `open()` normal, medido una vez y compartido por los cuatro casos.
- Pendiente: nada de fixes-a para Alejo (el aviso no se ve en las capturas normales).

## fixes-b · LOD fino y cascada al atardecer

Sin commit al escribir esto (base `519e16c`, fixes-a). Cambios:
- `voxel-atmosphere.ts`: `Atmosphere.waterFog` (día `1`, atardecer `0.15`) y `applyAtmosphere` lo fija en el uniform compartido.
- `voxel-surfaces.ts`: uniform global `voxelWaterFog` (como `voxelWind`); en los líquidos `#include <fog_fragment>` se reemplaza por la misma mezcla de three con `fogFactor * voxelWaterFog` (con 1 es exacto: día idéntico); cache key `-fixes`.
- `index.ts`: `waterFog` compartido entre `islandSurfaces` y `applyAtmosphere`; `stats().waterFog`. `capture-web.mjs`: `waterFog=` en la métrica.
- `voxel-mesh.ts`: `meshCoarse` conserva bajo el umbral los bins con una pieza fina sobre la terraza (`thinBins`, decisión 4): entre sus celdas con y≥1, un tramo recto de ⌈paso/2⌉ celdas (mid: cualquier celda; far: 2 seguidas). La panza (y<1) no cambia.
- `scripts/test-scene.mjs`: `lod.silhouette` y `lod.cost` (20 casos en total).

### Criterios

| AC | Resultado |
|----|-----------|
| AC1 | `cd ui && npm run typecheck && npm run build; echo "exit=$?"` → **PASS** `exit=0` (`index` 691,55 kB, `baked-island` 445,62 kB, `voxel-mesh.worker` 527,53 kB) |
| AC2 | **PASS** (con una repetición). `test:world` 9, `test:chat` 6, `test:kit` 60, `test:citadel` 25, `test:roles` 104, `test:motion` 17, `test:scene` 20 `CHECK … ok`; `test:ambient` 35/36 en la corrida completa: `ambient.on` falló con «Execution context was destroyed… navigation» porque edité un comentario de `voxel-mesh.ts` con la corrida en marcha y Vite recargó la página; repetido solo (`npm run test:ambient ambient.on`): `CHECK ambient.on ok (frames +312 en 30 s)`, igual a F10/fixes-a. Los otros 35 (incluidos los 4 `fixes.worker-*`) ok en la corrida completa. AC1 y `test:scene` se repitieron tras ese cambio de comentario: `exit=0`, 20 ok |
| AC3 | `node scripts/capture-web.mjs --fase fixesb` ×2 → **PASS**: `exit=0` las dos, `overlap=0` y `boot=worker` en las 4 poses, mismos hashes entre corridas (tabla abajo). Cambian respecto de fixes-a por el LOD medio (ver AC16) |
| AC4 | **PASS**: `grep -lE "qa-worker\|qaFail\|__aoScene\|qa-ambient" dist/assets/*.js` → `n=1`; `grep -l "No se pudo preparar el mundo" dist/assets/*.js \| wc -l` → `1` |
| AC5 | **PASS**: `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC6 | `--fase fixesb --fixture lod --pose overview,hero` → `exit=0`; tabla de medición abajo |
| AC13 | **PASS** `CHECK lod.silhouette ok`: pérdida mid/far **0/0** en las 8 recetas (Main de 4398 celdas de silueta, estudio 1003, taller 1379, banco 834, radar 665, archivo 1035, puesto 1215, refugio 670); topes ≥ tope cercano − paso. En la base la misma prueba da `FAIL`: far pierde Main 90/4398 (2,0 %), estudio 34/1003 (3,4 %), taller 18, banco 6, radar 11, archivo 6, puesto 35 (2,9 %), refugio 8; y mid también pasa el 0,5 % en las islas chicas (radar 11/665, archivo 10, puesto 9, refugio 5). `lod.cost` en la tabla abajo |
| AC14 | Capturas `--fixture lod --pose overview` antes/después: anotación isla por isla abajo; **queda para la aprobación de Alejo** |
| AC15 | **PASS**: recorte `(738,520)–(750,620)` de `main-close` (sigue sobre la cascada, verificado a ojo): día `hue=186.2` (`waterFog=1`), atardecer **`hue=192.8`** (`waterFog=0.15`; base 200,8°) |
| AC16 | **PASS**: las 4 poses de día con `--fase fixesb` justo después del paso 8 (antes del paso 9) dan los mismos `sha256` que antes del paso 8 (= fixes-a / F10d): `0dd4f83a…`, `41758fd0…`, `3c747528…`, `16427cf8…` |

### Agua (paso 8)

Barrido de `waterFog` al atardecer, `main-close`, mismo recorte:

| waterFog | hue | sha256 |
|----------|-----|--------|
| 1 (base) | 200,8 | `902f0cd3061f…` |
| 0,35 (valor inicial del plan) | 194,4 | `8b57a2f90af1…` |
| **0,15** (elegido) | **192,8** | `dbce5f81e0f4…` (antes del paso 9), `274d2073d1aa…` (con el paso 9) |
| 0 | 191,7 | `00e6c261fc30…` |

Con 0 el tono ya queda bajo 193°, así que no hizo falta `waterTint` (decisión 5). Ojo: la niebla explica solo ~9° del corrimiento; el resto (~5,5° sobre el día) viene de la luz del atardecer (sol `#ffbc7a`, hemisferio), y 192,8° deja apenas 0,2° de margen al tope del AC. Si el rehorneado de Main en fixes-c mueve el recorte, bajar `waterFog` da como mucho ~1°; para más margen haría falta el `waterTint` de la decisión 5.

### LOD (paso 9) y desvío de la regla

La regla tal cual la decisión 4 («tramo dentro del bin») dejaba `FAIL` a radar: far perdía 4/665 (0,6 %). Las 4 celdas son puntas de pino nevado (`snow` en y=8 e y=12, sobre `pine` en y=7/11): el tramo vertical de 2 cruza el borde de bin de far (y=8 e y=12 son múltiplos de 4), así que la punta queda sola en su bin. **Desvío:** el tramo en y puede cruzar al bin de arriba o de abajo (en x y z sigue dentro del bin). Con eso las 8 recetas pierden 0 celdas en mid y en far, a costo casi igual que la regla estricta (Main far 7860 → 7884).

`lod.cost` (triángulos near/mid/far, informativo):

| Receta | base mid/far | fixes-b mid/far | Δ mid / far |
|--------|--------------|-----------------|-------------|
| observatorio (Main) | 35878 / 7664 | 36554 / 7884 | +1,9 % / +2,9 % |
| estudio | 5992 / 1278 | 6168 / 1348 | +2,9 % / +5,5 % |
| taller | 9996 / 1976 | 10020 / 2068 | +0,2 % / +4,7 % |
| banco | 5832 / 1346 | 6060 / 1326 | +3,9 % / −1,5 % |
| radar | 3788 / 916 | 3844 / 952 | +1,5 % / +3,9 % |
| archivo | 7432 / 1712 | 7652 / 1764 | +3,0 % / +3,0 % |
| puesto | 8380 / 1532 | 8376 / 1692 | −0,0 % / +10,4 % |
| refugio | 3936 / 936 | 3860 / 996 | −1,9 % / +6,4 % |

(near sin cambios: Main 155634. Algunos niveles bajan porque un bin nuevo culla caras de sus vecinos.)

### Capturas deterministas (AC3: 1280×800, reloj falso, `--at 45000`)

| Pose | sha256 fixes-b (corridas 1 y 2) | fixes-a | tris fixes-a → fixes-b | overlap | boot | cam |
|------|----------------------------------|---------|------------------------|---------|------|-----|
| hero | `c28001894c00621ff08300d21bb678fd657b3e0607740494e9c44edcc43b0304` | `0dd4f83a4bce…` | 336987 → 337415 | 0 | worker | 200.22,173.99,256.69 |
| overview | `4226a8d6a276d4b1ac61ba15de505c89a8f561842d03f3f4da0fc746e7f53996` | `41758fd01b73…` | 98555 → 100323 | 0 | worker | 272.67,213.54,299.93 |
| main-close | `33e25f933a2be106e623a59e08ec1edcb50943c1ab12b7d9fa8290ec378d8fd6` | `3c74752894fb…` | 336987 → 337415 | 0 | worker | 170.61,148.55,218.73 |
| island-close | `5609b582d6f44122ede0f5e7b504ebce323dd094c8d106b3c8df58f87d19629c` | `16427cf8bc03…` | 82291 → 83219 | 0 | worker | -27.86,80.56,110.31 |

Por qué cambian los cuatro hashes de día: el agua no los toca (AC16), pero las 3 islas hijas de la escena de día se dibujan en LOD medio (`lod=1/3/0`) y el paso 9 suma en mid los bins con alguna celda sobre la terraza; los `tris` de cada pose suben en lo mismo que sumaron sus islas mid. Ninguna pose de día usa far. `waterFog=1` en las cuatro. Atardecer `main-close`: `274d2073d1aa9f9fac5c0658fb2570e381a6526806f1c74e636e9c8cda060baa` (`waterFog=0.15`).

### Medición (AC6, informativa, 0029)

| Pose (`--fixture lod`) | F10d | fixes-a | fixes-b |
|------------------------|------|---------|---------|
| overview | `tris=125769 calls=24 workerMs=724 lod=0/6/6` | `tris=125769 calls=24 workerMs=685.0` | `tris=127531 calls=24 workerMs=758.3 lod=0/6/6 boot=worker waterFog=1` (sha256 `609014aff86c…`) |
| hero | `tris=389389 calls=24 workerMs=672 lod=1/11/0` | `tris=389389 calls=24 workerMs=711.7` | `tris=390237 calls=24 workerMs=722.2 lod=1/11/0 boot=worker waterFog=1` (sha256 `d8f186b0576b…`) |

+1,4 % de triángulos en overview y +0,2 % en hero; las llamadas no cambian. `batch.roles` en Node: 1108 ms (antes 911–996; mismo equipo de 4 núcleos, dentro del ruido de la corrida con otras pruebas).

### Silueta a la vista (AC14, para Alejo)

`--fase fixesb --fixture lod --pose overview`, antes (`62640baf1045…`, base) y después (`609014aff86c…`). Roles → receta: architect → estudio, test-engineer → banco, debugger y security-reviewer → radar.

| Isla | Antes | Después |
|------|-------|---------|
| Main (aguja central y agujas de las torres) | agujas turquesa visibles, una sola con remate dorado | mismas agujas y ahora con los remates dorados de 6+ torres |
| estudio (aguja) | torre gris rematada en plano, sin aguja | torre con la punta dorada encima |
| radar ×2 (mástil) | mástil visible, horquilla del plato incompleta | mástil y horquilla de dos puntas completa; las puntas nevadas de los pinos suman bloques blancos (la isla se ve algo más blanca y cúbica: el «engorde» de plantas finas que anticipaba el plan) |
| banco (aspas) | aspas blancas visibles en cruz | aspas iguales y el eje con su remate dorado |

Capturas en `/mnt/project-files/visual/fixes/`: `fixesb-before-*.png` y `fixesb-after-*.png` (las 4 poses de día, `atardecer-main-close`, `lod-overview`, `lod-hero`), `fixesb-lod-overview-before-after.png` (antes arriba, después abajo), `fixesb-lod-overview-zoom-{main,left,center,right,bottom,banco}.png` (antes a la izquierda, después a la derecha, ×2–×3) y `fixesb-step8-waterfog015-atardecer-main-close.png` (agua sola, antes del paso 9).

### Notas y desvíos
- Desvío de la regla de la decisión 4: el tramo vertical cruza bins (ver arriba). Sin él, `lod.silhouette` falla en radar far.
- `lod.silhouette` cuenta las celdas de silueta cercanas desde los quads de la malla sólida near (las mismas celdas no líquidas con y≥1, reconstruidas como pide el paso 9) y las del nivel desde sus quads sólidos y líquidos. El denominador es frente + lado (Main 4398); difiere del 2365 de la medición de planificación, que no dejó la definición exacta.
- `waterFog` quedó en 0,15 y no en 0,35 (ver tabla del paso 8).

## fixes-c · Puentes colgantes de Main y tinte del agua al atardecer

Sin commit al escribir esto (base `5872b68`, fixes-b). Cambios:
- `scripts/test-citadel.mjs`: el bundle suma `voxel-camera.ts`, `recipeFromBlocks` y `PerspectiveCamera`/`Vector3`. `bridge.visible` (paso 10): pose `fitPerspective(islandBounds(Main sola en el origen), OVERVIEW_DIRECTION, 1280/800, alto ≥ 680, sin orador, close)` + `keepCameraClear`, como `aim()`; una celda del puente cuenta si su centro cae en el frustum y el primer bloque que cruza el rayo cámara→centro (recorrido de grilla Amanatides–Woo sobre la grilla horneada) es del mismo puente. Imprime conteos, caja proyectada (centros visibles, en px a 1280×800) y la pose. `bridge.suspension` (paso 12): 2 pilones por puente que suben ≥10 sobre su tablero en piedra clara (`smoothstone`/`chiseled`/`plaster`) con farol en cada pierna, 2 cables que unen las puntas de las piernas (conexos por caras, comba ≥2 bajo la cuerda), péndolas cada ≤3 celdas por cable cuyo pie es una celda de tablero, escalón, baranda o pasamanos del mismo puente, y ningún código fuera de los que la ciudadela ya usa o de su paleta de kit (`citadelKitCodes`, sin rojo).
- `scripts/citadel/compose.mjs`: `suspend()` arma en cada cabecera un pilón portal (dos piernas en las filas exteriores del tablero, bandas de `smoothstone`/`plaster`/`chiseled`, tapa `chiseled`, farol arriba, viga `chiseled` dos celdas bajo la tapa), dos cables `wire` con comba 3 entre las tapas y péndolas `wire` hasta el tablero; todo conexo por caras (cada escalón del cable lleva su celda de relleno, como el pasamanos del colgante). `backstay()` ata el pilón de Main del puente de piedra al techo de la galería que tiene detrás (corre en +x y baja una celda cada tres hasta apoyarse; si no se ancla en 10 celdas, la composición falla). Puente de piedra: piernas en el borde de Main (`x=−26`, filas 28 y 32, sube 17: tapa en y=16, sobre el techo de la galería en 13/14) y en la última celda del tablero junto al satélite (`x=−32`, sube 12: tapa en y=7), péndola en `x=−29`; el tramo alto de la baranda escalonada (las dos piezas que tocaban y≥0) se quita y lo reemplazan cable y péndolas. Colgante: los postes de anclaje (roble, 3 de alto) pasan a ser las piernas de los pilones (Main `x=27/28`, peñón `x=37/39`, filas −32 y −29, sube 12), péndolas en `x=30, 33, 36` sobre el pasamanos. `features.bridges.*` suma `pylons`, `cables`, `hangers`, `backstays`. Exporta `citadelKitCodes`.
- `ui/src/scene/baked/roles/observatorio.rle`: rehorneado con `node scripts/bake-islands.mjs --roles` (único `.rle` que cambia; 172 551 → 172 783 bloques, grilla igual 96×130×80; `citadel sha256` `4c0ba373…` → `78ea3e96…`).
- Agua (desvío previsto en la decisión 5): `Atmosphere.waterTint` (día `[1, 1, 1]`, atardecer `[1, 1.03, 0.94]`), uniform global `voxelWaterTint` en `voxel-surfaces.ts` que multiplica el color iluminado del agua justo antes de su niebla (`x * 1.0` es exacto: el día no cambia), `applyAtmosphere` lo fija e `index.ts` lo comparte como `waterFog`.

### Línea base (paso 11, antes de tocar `compose.mjs`)

`bridge.visible stone main-close=15 hero=12 bbox=26x19 rope main-close=63 hero=65 bbox=38x33 pose main-close=170.61,148.55,218.73 hero=200.22,173.99,256.69`. El colgante ya pasaba los mínimos absolutos (60/40), así que sus umbrales quedan en 2× base: **126** en `main-close` y **130** en `hero`; el de piedra queda en los absolutos **60** y **40**. Caja ≥ 40×24 para los dos.

### Criterios

| AC | Resultado |
|----|-----------|
| AC1 | `cd ui && npm run typecheck && npm run build; echo "exit=$?"` → **PASS** `exit=0` (`index` 691,80 kB, `baked-island` 447,09 kB, `voxel-mesh.worker` 528,99 kB) |
| AC2 | **PASS** en una sola corrida completa del bucle del plan: `test:world` 9, `test:chat` 6, `test:kit` 60, `test:citadel` 27 (25 + `bridge.suspension` + `bridge.visible`), `test:roles` 104, `test:ambient` 36/36 (`ambient.on` +312 cuadros/30 s, igual que antes), `test:motion` 17, `test:scene` 20 `CHECK … ok`; ninguna línea `FAIL` ni `SUITE_FAIL` |
| AC3 | `node scripts/capture-web.mjs --fase fixesc` ×2 → **PASS**: `exit=0` las dos, `overlap=0` y `boot=worker` en las 4 poses, mismos hashes entre corridas (tabla abajo) |
| AC4 | **PASS**: `grep -lE "qa-worker\|qaFail\|__aoScene\|qa-ambient" dist/assets/*.js` → `n=1`; `grep -l "No se pudo preparar el mundo" dist/assets/*.js \| wc -l` → `1` |
| AC5 | **PASS**: `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC6 | `--fase fixesc --fixture lod --pose overview,hero` → `exit=0`; tabla de medición abajo |
| AC15 (re-medido tras el rehorneado) | **PASS**: recorte `(738,520)–(750,620)` de `main-close`, sigue sobre la cascada (verificado a ojo; la pose no cambia, `cam=` igual): día **`hue=186.2`** (`waterFog=1`, igual que fixes-b), atardecer **`hue=186.5`** (`waterFog=0.15`, `waterTint=[1,1.03,0.94]`; con el rehorneado y sin tinte daba 192,8°). Margen al tope de 193°: 6,5° |
| AC17 | **PASS** `npm run -s test:citadel \| grep -E "bridge\|floating\|spires\|baked"`: `baked.matches`, `bridge.stone`, `bridge.rope`, `bridge.suspension`, `bridge.visible`, `spires`, `floating` ok. Los pilones no se registran en `features.spires` (`spires` igual que antes) |
| AC18 | **PASS** `bridge.visible stone main-close=107 hero=106 bbox=43x74 rope main-close=187 hero=189 bbox=43x69` y `CHECK bridge.visible ok`. Piedra: 107 ≥ 60, 106 ≥ 40 (base 15/12, ×7 y ×9); colgante: 187 ≥ 126, 189 ≥ 130 (base 63/65, ×3); cajas 43×74 y 43×69 ≥ 40×24 |
| AC19 | **PASS**: `capture-web --fase fixesc --pose main-close,hero` da `cam=170.61,148.55,218.73` y `cam=200.22,173.99,256.69`; `bridge.visible` imprime `pose main-close=170.61,148.55,218.73 hero=200.22,173.99,256.69`: diferencia 0,00 en cada eje |
| AC20 | **PASS**: `node scripts/bake-islands.mjs --roles --check; echo exit=$?` → `exit=0`; `roles sha256=f47f4835c599c8cf2fe294674156cd58aac7e96ee233db8e7eaae9f21f91cc24` (= AC12) |
| AC21 | Anotación abajo; **queda para la aprobación de Alejo** |

### Capturas deterministas (AC3: 1280×800, reloj falso, `--at 45000`)

| Pose | sha256 fixes-c (corridas 1 y 2) | fixes-b | tris fixes-b → fixes-c | overlap | boot | cam |
|------|----------------------------------|---------|------------------------|---------|------|-----|
| hero | `d3a14c542079f85fc3b4e5a16d74b9aaf412d7a12975eb79b27ab324650986d4` | `c28001894c00…` | 337415 → 340759 | 0 | worker | 200.22,173.99,256.69 |
| overview | `7f429fed96139d9901ed9f411f945fab47a3deeea5883da00db6d0aa8946b1ee` | `4226a8d6a276…` | 100323 → 101091 | 0 | worker | 272.67,213.54,299.93 |
| main-close | `006e7d5fbd2ab72e5386dfc6179f95dcc9331ab5d2d10d8084e24768a2a4786c` | `33e25f933a2b…` | 337415 → 340759 | 0 | worker | 170.61,148.55,218.73 |
| island-close | `5609b582d6f44122ede0f5e7b504ebce323dd094c8d106b3c8df58f87d19629c` | `5609b582d6f4…` (igual) | 83219 → 83603 | 0 | worker | -27.86,80.56,110.31 |

Atardecer: `main-close` `7e9beef1280c35895d5307e22d4e1a158c2aa0d8d33bb8cf772c0c9ef335fbed`, `hero` `405ea38d80d128381dec2616815712d3d021ac1c9b6b362295b2a5f9d037eff7` (`waterFog=0.15`).

Qué hashes cambian y por qué:
- `hero`, `overview` y `main-close` de día cambian **solo por el rehorneado de Main** (pilones, cables, péndolas, tirantes; +232 bloques, `mainTris` 157 306). El tinte del agua no los toca: las 4 poses de día capturadas con el `.rle` nuevo justo antes y justo después de agregar `waterTint` dan los mismos cuatro hashes de la tabla (misma comprobación que AC16, ahora para el tinte).
- `island-close` no cambia de imagen (`5609b582…`, igual a fixes-b): Main no entra en cuadro. Sus `tris` suben 384 porque cuentan la malla de Main aunque no se vea.
- Atardecer: `main-close` cambia por el rehorneado (`8adeafdaaea8…` con el `.rle` nuevo sin tinte) y luego por el tinte (`7e9beef1280c…`).
- Las copias en `/mnt/project-files/visual/fixes/` tienen otros bytes porque ese almacenamiento vuelve a codificar los PNG; los píxeles son idénticos (comparado con PIL).

### Medición (AC6, informativa, 0029)

| Pose (`--fixture lod`) | F10d | fixes-b | fixes-c |
|------------------------|------|---------|---------|
| overview | `tris=125769 calls=24 workerMs=724 lod=0/6/6` | `tris=127531 calls=24 workerMs=758.3` | `tris=128299 calls=24 workerMs=747.1 lod=0/6/6 boot=worker waterFog=1` (sha256 `ba7017e5c766…`) |
| hero | `tris=389389 calls=24 workerMs=672 lod=1/11/0` | `tris=390237 calls=24 workerMs=722.2` | `tris=393581 calls=24 workerMs=746.5 lod=1/11/0 boot=worker waterFog=1` (sha256 `58f666c4b285…`) |

+0,6 % de triángulos en overview y +0,9 % en hero (Main near pasa de 155 634 a ~157 300); las llamadas no cambian. `workerMs` en las capturas de AC3: 804–953 ms.

### Lectura humana (AC21, para Alejo)

`capture-web --fase fixesc --pose main-close,hero`, de día y `--sky atardecer`, antes (fixes-b) y después. Puente de piedra a la izquierda de Main (entre la columnata del satélite y la galería), colgante a la derecha (hacia la atalaya del peñón).

| Puente · pose | Antes | Después |
|---------------|-------|---------|
| Piedra · `main-close` | casi nada: el borde de la escalera asoma entre la columnata y la galería | se ven los dos pilones claros con sus faroles (el de Main por encima del techo de la galería, el del satélite junto a la columnata), el cable oscuro con su comba entre ellos y el tirante sobre la galería; el tablero (la escalera) sigue tapado por el borde de Main, como anticipaba la decisión 6 |
| Piedra · `hero` | igual que arriba, más chico | pilones, faroles y cable legibles; tablero tapado |
| Colgante · `main-close` | un trozo de tablero de roble y la cuerda, oscuros, al pie de la atalaya | portal de piedra clara con dos faroles en cada cabecera, cables con comba y péndolas verticales: se lee como puente colgante; se ve un tramo del tablero bajo las péndolas |
| Colgante · `hero` | apenas una mancha oscura | igual que en `main-close`, el portal del peñón se recorta contra la atalaya |
| Atardecer (las dos poses) | — | igual de legible: los faroles brillan (`glow` 1,8) y la piedra clara toma el tono cálido; el `wire` queda oscuro contra el cielo violeta |

Observación: el `wire` de cables y péndolas es oscuro (`#6f7885`) y, visto en diagonal, las dos filas de cables con sus péndolas se leen como una celosía más que como dos líneas; la lectura la sostienen los pilones claros y los faroles. Si Alejo lo quiere más liviano, el siguiente paso es un cable más claro (otro material de la paleta) o péndolas cada 3 solo en una fila.

Capturas en `/mnt/project-files/visual/fixes/`: `fixesc-before-*.png` y `fixesc-after-*.png` (4 poses de día, `atardecer-main-close`, `atardecer-hero`), `fixesc-{main-close,hero,atardecer-main-close,atardecer-hero}-before-after.png` (antes arriba, después abajo), `fixesc-zoom-[atardecer-]{main-close,hero}-{stone,rope}.png` (×4, antes a la izquierda, después a la derecha) y `fixesc-step-pretint-atardecer-main-close.png` (rehorneado, sin tinte: 192,8°).

### Agua (desvío de la decisión 5)

Con el rehorneado el recorte seguía en 192,8° al atardecer (0,2° de margen) y fixes-b ya había medido 191,7° con `waterFog=0`: la luz del atardecer, no la niebla, es la que corre el tono. Se aplicó el respaldo de la decisión 5: `waterTint` por atmósfera. Con el promedio RGB del recorte `(0.178, 0.448, 0.522)` se buscó un tinte que bajara a ~185° sin oscurecer: `[1, 1.03, 0.94]` (predicho 185,5°, medido **186,5°**). La cascada sigue turquesa, apenas más verde (`fixesc-zoom-atardecer-main-close-*.png` y `fixesc-step-pretint-…` para comparar). De día el uniform vale `(1,1,1)` y la multiplicación es exacta: hashes de día iguales antes y después del tinte.

### Notas y desvíos
- `y0` (≤12 bloques en y=0 fuera de las rocas) ya estaba en 12, todos de los puentes (pasamanos de alambre del colgante y la baranda alta de la escalera de piedra). Una péndola que baja a un tablero bajo y=0 cruza ese plano, así que: las péndolas del colgante van en `x=30, 33, 36` (30 y 36 ya contaban), la baranda escalonada de piedra se conserva solo donde queda bajo y=0 y la pierna del satélite queda sobre la última celda del tablero. Resultado: `y0 outsideRocks=12`, sin cambiar la prueba.
- Pierna del satélite fuera de la roca (desvío del paso 12, «sobre roca»): en la fila 32 el borde del satélite (`x=−33`) tiene la base, el capitel y el anillo de una columna de la columnata; la pierna va en `x=−32`, la celda del tablero pegada a la roca. La del lado de Main va en el borde (`x=−26`), sobre roca.
- `backstay` solo en el puente de piedra: en ese lado la caja proyectada de piedra quedaba en 31–34 px (el puente entero ocupa ~7 celdas en el eje horizontal de pantalla) y el tirante sobre la galería la lleva a 43 px. Detrás del pilón del colgante no hay galería y el suelo queda demasiado abajo para anclarlo.
- El pilón de Main del puente de piedra sube 17 en vez de 12 para que su tapa pase el techo de la galería (y=13, almenas en 14) que lo tapaba desde +x+z.
- `bridge.visible` y `bridge.suspension` quedaron como los dejó la corrida anterior para `bridge.visible` (revisado: pose idéntica a la de la captura, AC19); `bridge.suspension` es nuevo.

## fixes-d · hallazgos de F11

Base `c58cb53` (fixes-c), sin commit. Criterios en `fixes-plan.md` § fixes-d (AC22–AC26).

| AC | Resultado |
|----|-----------|
| AC1 | **PASS** `npm run typecheck && npm run build` → `exit=0` (también tras el último cambio, un comentario en `debug.ts`) |
| AC2 | **PASS** `test:world` (9), `test:chat` (6), `test:kit`, `test:citadel`, `test:roles` (`roles sha256=f47f4835…cc24`, `vac4 main=125 others=59 ratio=2.12`), `test:motion`, `test:scene` y `test:ambient` completo (39 casos, `exit=0`): ninguna línea `FAIL` ni `SUITE_FAIL` |
| AC3 | **PASS** dos corridas de `capture-web --fase fixesd`: `exit=0`, `overlap=0`, `boot=worker` en las 4 poses, mismos `sha256` (tabla abajo). Cambian respecto de fixes-c: explicado abajo |
| AC4 | **PASS** `n=1` (ningún gancho DEV en `dist/`) y `No se pudo preparar el mundo` en 1 archivo |
| AC5 | **PASS** `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC6 | `--fixture lod --pose overview,hero` → `exit=0`: overview `tris=128299 calls=24 workerMs=773.6 lod=0/6/6`, hero `tris=393581 calls=24 workerMs=935.1 lod=1/11/0`; **mismos sha256 que fixes-c** (`ba7017e5c766…`, `58f666c4b285…`) |
| AC22 | **PASS** `CHECK f10b.water-off ok (world:false igual tras 3 s (+31 cuadros); world:true distinto (+31 cuadros))`; `CHECK ambient.on ok (frames +312 en 30 s)`. Con el código anterior (`worldPhase = phase`) el caso da `FAIL f10b.water-off: con world:false el agua cambió en 3 s (31 cuadros)` (corrido con el primer recorte, 362,255 18×60, que tocaba el borde de la caja del chat): la prueba discrimina |
| AC23 | **PASS** `node scripts/measure-adds.mjs 3` → `MAIN build max=10.5 total max=18.7` (`build` 8,4 / 10,5 / 6,2 ms). Antes, mismo método: 108,3 / 118,3 / 116,6 ms (tabla abajo) |
| AC24 | **PASS** el `rg` de V-AC1 sobre `ui/src/scene` → sin salida, `rg=1`; referencias a la cadena borrada en `ui` y `scripts` → `refs=1` |
| AC25 | **PASS** `CHECK f10d.relay-new ok (role:software-architect: despega a 264 ms con el puente a 11/33, puente completo a 840 ms, llega a 1384 ms)`; `CHECK f10d.relay-existing ok (role:software-architect→main: llega a 1128 ms)`; `f10d.messenger ok (1 mensajero 275–1375 ms tras el spawn (≈1100 ms), a ≤1.37 del puente)`; `f10d.end ok` |
| AC26 | **Cambian los 4 hashes, explicado** (abajo): con `LAUNCH` vuelto a `BUILD` y el resto de fixes-d puesto, `overview` da `7f429fed…` = fixes-c |

### 1 · Cascada y «Mundo vivo»

`worldPhase` (`index.ts`) vale `phase` con el mundo vivo y 0 sin él; lo leen los líquidos (`voxel-surfaces.ts`, `flow` → `voxelTime` solo en el shader de líquidos) y el cielo (`skyTime`: la deriva de las nubes del cielo también es «Mundo vivo» por la decisión 1 de F10; desvío menor, la tarea nombraba el agua). Pose quieta a t = 0, la misma que ya usan las nubes bajas y la que dibujaba el agua con el ambiente apagado. Faroles, ventanas y amatista siguen el reloj del ambiente (no son «Mundo vivo»). `fixesd-water-off-on.png`: recorte de la cascada frontal de Main en `main-close` (640×400), de izquierda a derecha `world:false` t y t+3 s (idénticos), `world:true` t y t+3 s (la isla flota, el agua corre y caen gotas).

### 2 · Primera alta de Main

Medición por tramos de `draw()` (instrumentación temporal, ya quitada): de los ~100 ms de `buildMs`, ~98 ms eran `agents.update` → `walker()` → `agentSpots(Main)` (`walkableCells` 3 092 celdas con claves de texto + BFS, JIT frío). Geometría, shaders y sombras ya estaban precalentados por `prepareGraphics` (F2). Arreglo: `voxel-agents.ts` guarda el paseo por receta e id (`WeakMap`, mismo resultado) y `finishBoot` llama `agents.prepare("main", observatorio)` dentro del precalentamiento.

`scripts/measure-adds.mjs` (nuevo; reloj real, Chromium headless 1280×800, `?fixture=islas&speed=3`, `stats().adds`):

| Corrida | Main build antes | Main build después | total después | otras altas (build) después | warmup antes → después |
|---------|-----------------:|-------------------:|--------------:|-----------------------------|------------------------|
| 1 | 108,3 | 8,4 | 10,7 | 5,1 / 3,7 / 4,3 | 76 → 222 ms |
| 2 | 118,3 | 10,5 | 18,7 (submit 8,2) | 5,5 / 3,8 / 6,6 | 183 → 359 ms |
| 3 | 116,6 | 6,2 | 7,9 | 5,7 / 4,5 / 1,3 | 197 → 267 ms |

El costo se mueve al arranque (`warmupMs` +~100–150 ms, antes de que se vea el mundo, detrás del arranque del worker); `total` incluye `renderer.render` en SwiftShader, que en una corrida llegó a 8,2 ms (informativo, 0029). El «antes» es la misma medición sobre `c58cb53` con el script temporal que dio origen a `measure-adds.mjs`.

### 3 · Cadena muerta

Borrados (12): `props.ts`, `themes.ts`, `floorplan.ts`, `decor.ts`, `office.ts`, `walk.ts` y sus dependencias exclusivas `person.ts`, `fibers.ts`, `marker.ts`, `labels.ts`, `floor-occupancy.ts`, `palette.ts`. Comprobado antes de borrar: ningún módulo los importa fuera de la cadena salvo `debug.ts` (`import type { OfficeScene }`), los scripts no los empaquetan (`rg "scene/…"` en `scripts/` solo da `voxel-*`, `baked`, `kit`, `hud-chat`) y `index.html`/`island-preview.html` entran por `main.ts` y `dev/island-preview.ts`. `debug.ts` ahora describe con una interfaz local la forma que usa. Quedan sin importador (fuera de alcance, sin geometría prohibida): `debug.ts`, `tooltip.ts`, `renderer.ts`, `lighting.ts`, `tweens.ts`.

### 4 · Relevo a isla nueva

`LAUNCH = 250` ms (`index.ts`): sobre un puente en construcción el pájaro despega 250 ms después de empezar la obra (antes esperaba `BUILD` = 860). Llega a 250 + 1 100 + el escalón de 1/12 s: **1 384 ms** medidos (antes ~1 985). El puente (sin acelerar, 860 ms) está completo a 840 ms, antes de la llegada; el pájaro despega con el puente en 11/33 y en ninguna muestra pasa la punta. Los relevos a islas existentes siguen en 1 128 ms.

### Capturas (AC3/AC26: 1280×800, reloj falso, `--at 45000`)

| Pose | sha256 fixes-d (corridas 1 y 2) | fixes-c | frames | cam |
|------|----------------------------------|---------|--------|-----|
| hero | `b930ef16454f73da8d77bacbb942b7000bbde9c880865335ab5f8af146a0647e` | `d3a14c542079…` | 170 → 132 | 200.22,173.99,256.69 |
| overview | `2c792e780b56ca1f86b37eeb89f33587af38bbe5a2a24fd68100e56ffef75eed` | `7f429fed9613…` | 170 → 132 | 272.67,213.54,299.93 |
| main-close | `82bc826ae4f1e32780d238e03da5281b408ed66ee91c1e1630ce9acb6fa2932c` | `006e7d5fbd2a…` | 170 → 132 | 170.61,148.55,218.73 |
| island-close | `35f10fe0121ccd351fc96ac1770ec690814ef88fb1b3dc2b2539e8d19a9c6fc5` | `5609b582d6f4…` | 170 → 132 | -27.86,80.56,110.31 |

Atardecer `main-close`: `5ab09cb1fc17…` (`waterFog=0.15`); AC15 re-medido: día `hue=186.2`, atardecer `hue=186.5` (iguales a fixes-c).

Por qué cambian: con `qa-ambient=0` la captura asentada es el **último cuadro que pidió alguna animación**. El guion tiene relevos a islas nuevas; con `LAUNCH` cada uno termina 610 ms antes, así que el último cuadro cae ~610 ms antes en el reloj falso (`frames` 170 → 132: 38 cuadros ≈ 633 ms a 60 fps) y con él cambia la fase del ambiente (flotación de las islas, escalón del agua, deriva de las nubes): diferencias en toda la imagen (en `overview` el 80 % de los píxeles igual y la mayoría del resto ±1). Bisección: el estado de trabajo completo con `LAUNCH` → `2c792e78…`; con `createVoxelSky(…, phase)` en vez de `worldPhase` → el mismo `2c792e78…` (el reloj del mundo no cambia nada con el mundo vivo); con el despegue vuelto a `route.building + BUILD` → `7f429fed…`, **el hash de fixes-c**: la cadena borrada, el reloj del mundo y el paseo precalculado no cambian ningún píxel. Las capturas de `--fixture lod` (sin relevos) dan los hashes de fixes-c.

Capturas en `/mnt/project-files/visual/fixes/`: `fixesd-{hero,overview,main-close,island-close,atardecer-main-close}.png` y `fixesd-water-off-on.png`.

## fixes-e · cierre en Windows: agua, alta por tramos, relevo con margen

`BASE_E` = `050fd20` («WIP handoff»). Entorno web: Chromium headless (SwiftShader), reloj falso salvo `measure-adds`. Playwright 1.65.1 (el worktree no lo traía: copiado a `ui/node_modules`, ignorado por git, sin tocar `package.json`). RAM y CPU solo informativos; «Mundo vivo» apagado **no** quieta faroles ni ventanas (decisión 1 de F10, confirmada); la precarga de las 8 recetas en GPU se acepta (VRAM informada, sin límite).

### Cambios

- `voxel-motion.ts`: `worldClocks()` puro (fase, reloj del mundo, viento, `live`, personajes). `index.ts` lo usa en `draw()`; DEV `stats().clocks`.
- `voxel-islands.ts`: cola de subida por tramos (`STAGE_BYTES` 4 MiB, `stageTasks`, `takeStage`, `prefetch`, `stage`, `ready`, `pending`, `stageStats`, `stageScene`). Una geometría de paso nunca se `dispose()`; los `BufferAttribute` reales se prestan y three sube cada buffer una sola vez. La isla entra a la escena con el programa compilado (`compileAsync`) y todos los buffers arriba, **más un cuadro de gracia** (desvío: sin él la isla quedaba oculta 1 cuadro en SwiftShader y AC33 pide ≥2; con `--stage all` no hay gracia).
- `index.ts`: `withPixel`, `initTexture` de las texturas, precarga tras el arranque (`qa-prefetch=0` la apaga; `qa-stage=all` sube todo en un cuadro, comportamiento de fixes-d), ocultas = sin personaje, gotas, etiqueta, cubo `work`, anillo de pulso, picking ni oclusión de etiquetas; `settled` exige `pending()===0`; registro por cuadro del alta (`stats().adds`, `lastAdd`), `relayTimes`, `LAUNCH` = 150.
- `voxel-surfaces.ts`: `textures()`. `voxel-debug.ts`: líneas F3 `alta`, `cuadros total`, `relevos` y `subida`.
- Scripts: `test-scene.mjs` (`water.*`, `stage.*`), `test-ambient.mjs` (`f10b.water-off` reforzado, `fixes.stage`, `fixes.stage-reduced`, `relayTimes`), `measure-adds.mjs` (por cuadro), `capture-web.mjs` (`--stage all`), `capture-window.ps1` (`-Compare`, `-DiffOut`).

### AC28 · `test:scene` (2,9 s)

`CHECK water.clock ok`, `water.surfaces ok`, `water.sky ok`, `water.life ok`, `stage.plan ok` y los 20 anteriores. `stage.cost`: observatorio 15,4 MB (precargado: 0 tareas de subida), estudio 2,5 MB/1 cuadro, taller 4,4 MB/2, banco 2,5 MB/1, radar 1,6 MB/1, archivo 3,2 MB/1, puesto 3,9 MB/1, refugio 1,7 MB/1.

### AC29/AC30 · agua en navegador y mutaciones

`f10b.water-off ok`: `world:false` igual tras 3 s (+31 cuadros, `clocks.world=0`), `world:true` distinto (+31 cuadros, `clocks.world=144,92`), `lift` fija en 0 (`setMotionOverride`); 101 s reales.

Mutaciones (revertidas; `git diff` sin rastro en esas líneas):
- (a) `voxelTime: time` para líquidos → `FAIL water.surfaces: líquido: voxelTime no sigue flow`.
- (b) `worldPhase.value = clocks.phase` → `FAIL f10b.water-off: con world:false el agua cambió en 3 s (31 cuadros, clocks={"phase":140.9…,"world":0,"wind":0}, lift fija)` sobre el recorte 362,273 18×50.

### AC35 · alta por cuadro (`measure-adds.mjs 3`, reloj real, headless, 1280×800)

Antes (BASE_E, una línea por alta, 3 corridas): MAIN `build` máx 6,1 ms, `total` máx 7,2 ms; warmup 175–192 ms. Después (3 corridas): `MAIN frames max=3 build max=6.3 total max=11.4`, `ALL build max=7.0`, warmup 112–184 ms (incluye texturas), subido 35,2 MB.

Alta de Main (corrida 1): f1 build 3,6 stage 2,2 submit 0,6 total 6,4 (solo `compile`); f2 build 0,5 stage 3,7 submit 0,4 total 4,6 (4,16 MB de la precarga en 39 tareas); f3 build 2,2 stage 3,2 submit 0,8 total 6,2. Las otras altas: 2–3 cuadros, `build` máx 7,0, `total` máx 10,3, 0 bytes (ya subidos por la precarga). El headless no mide el costo de la GPU real: el veredicto de AC36 es del release.

### AC32/AC33/AC34 · subida por tramos

`fixes.stage ok (alta oculta 2 cuadros, subido 35.2 MB, pendiente 0)`; `fixes.stage-reduced ok (2 islas pasaron por oculta, completas desde su primer cuadro visible)`.

### AC37 · mismo aspecto final (1280×800, `--at 45000`, 2 corridas iguales)

| Pose | `--fase fixese` (2 corridas) | `--stage all` | `--stage all` + `LAUNCH` 250 | fixes-d re-medido aquí (BASE_E) | frames |
|------|------|------|------|------|------|
| hero | `05b52194…` | `05b52194…` | `2baa195b…` | `2baa195b…` | 126 / 126 / 132 / 132 |
| overview | `0907e6f5…` | `0907e6f5…` | `3460519e…` | `3460519e…` | idem |
| main-close | `9f937c6c…` | `9f937c6c…` | `3c1e491d…` | `3c1e491d…` | idem |
| island-close | `962fd196…` | `962fd196…` | `5f856996…` | `5f856996…` | idem |

`overlap=0` y `boot=worker` en las 4 poses. **Desvío:** los hashes de fixes-d anotados en el plan (`b930ef16…`, …) **no** se reproducen en esta máquina/Chromium ni siquiera con el código de BASE_E (worktree temporal de `050fd20`, `--fase fixesd`: `2baa195b…`, …). Con `--stage all` + `LAUNCH` 250 el código nuevo da **exactamente** los hashes del código de BASE_E medidos hoy, así que la subida por tramos no cambia ningún píxel. La diferencia entre la corrida normal y `--stage all` + 250 es solo `LAUNCH` (frames 126 contra 132: el último cuadro que pide animación cae 150 ms antes; fase del agua, flotación y nubes).

### AC38 · cadena muerta

`rg` de geometrías prohibidas: `rg=1` sin salida; referencias: `refs=1`; `git diff --name-status HEAD | grep -c '^D'` = 0. `ls`: existen `ui/src/debug.ts`, `ui/src/scene/{lighting,renderer,tweens}.ts` y `ui/src/tooltip.ts`; el plan escribe `ui/src/scene/tooltip.ts`, que nunca existió (ruta mal escrita, no es un borrado).

### AC39 · relevo en headless

`f10d.relay-new ok`: llega a 1280–1288 ms (umbral 1450 intacto; `grep -c "ms <= 1450"` = 1), despega a 160–168 ms con el puente a 7/33, puente completo a 832–840 ms, `relayTimes.fresh` 1283–1284 ms (a ≤20 ms del muestreado). `f10d.relay-existing`: 1128 ms. `f10d.messenger` y `f10d.end` ok.

### Para el tester en release (AC27, AC31, AC36, AC40)

Pendiente: AC27 (4 PNG de puentes), AC31 (`capture-window.ps1 -Compare/-DiffOut` con el recorte F11 135×435 y el subrecorte de agua), AC36 (3 arranques, línea F3 `alta main…` por cuadro, `measure-resources.ps1`) y AC40 (línea F3 `relevos nuevos`). Si un cuadro del alta de Main pasa de 16 ms: bajar `STAGE_BYTES` a 2 MiB y repetir (regla de 2 ciclos).

### AC37 · `--fixture lod` y AC6 (informativo, 0029)

`--fase fixese --fixture lod --pose overview,hero`: `tris=91755 calls=23` / `tris=237737 calls=23`, `df4ac282…` / `ae449968…`. Con `--stage all` (sin subida por tramos): `e67b1ba7…` / `7e8e8846…`, `tris=128299`/`393581`, `calls=24`, **idénticos** al código de BASE_E medido hoy (`--fase fixesd`: `e67b1ba7…` / `7e8e8846…`). La diferencia del modo normal es solo el último cuadro asentado (`frames` 9 contra 1: los cuadros de la precarga mueven el reloj falso; el cuadro final ya no lleva el pase de sombra, de ahí `tris` y `calls` menores); no cambia ninguna regla de dibujo.

### AC2 · suites

`test:world`, `test:chat`, `test:kit`, `test:citadel`, `test:roles`, `test:motion`, `test:scene`: sin `FAIL`. `test:ambient` completo (~75 min): todos `CHECK … ok` salvo un `FAIL f10b.spray: page.evaluate: TypeError: Cannot read properties of undefined (reading 'stats')` (`__aoScene` indefinido a mitad de la segunda parte, fixture `lod`); el caso suelto da `CHECK f10b.spray ok (Main 5 emisores, 60 gotas; 12 islas far sin gotas)`. Se anota como intermitente, sin causa encontrada (no se repitió en el segundo intento).

### AC1, AC4, AC5

`npm run typecheck && npm run build` → `exit=0`; ganchos DEV (`qa-worker|qaFail|__aoScene|qa-ambient|qa-stage|qa-prefetch`) en `dist`: `n=1` (ninguno); «No se pudo preparar el mundo» en 1 archivo; `check-tokens`: `TOKENS ok`, `STYLE ok`, `CONTRAST ok`.

## fixes-e · QA en release (Windows, Intel Arc 140T)

Commit probado `2352635`. Release: `npm.cmd --prefix ui run build` y CLI local de Tauri `build --no-bundle` (config con `beforeBuildCommand` vacío), 6 min 49 s de compilación. SHA-256 de `target/release/agent-office.exe`: `18fefe1873898ab9b5ad93dd0703454dbd37d9e45ec7e4ce37ae481bd275960b`. Ventana 1670×940 lógicos al 150 % (2505×1410 px), WebView2 por `--remote-debugging-port` (Playwright `connectOverCDP`, igual que F11) solo para abrir Opciones, mover la cámara, F3/F4 y leer el texto de F3. Las capturas son `scripts/capture-window.ps1 -PrintWindow` (Windows PowerShell 5.1: en esta máquina no hay `pwsh`). Evidencia local en `target/qa-visual/fixes-e/` (no está en el repo): `driver.cjs`, `boot.ps1`, `run-islas.sh`, `captures.jsonl`, `islas{1,2,3}-adds.json`.

### Re-chequeo barato (web/Node)

`npm run typecheck` sin errores; `npm run build` ok; `test:scene` 4,3 s con los 25 `CHECK` (`water.*`, `stage.plan`, `stage.cost` incluidos); `rg` de V-AC1 sin salida (`rg=1`); `test:ambient f10b.water-off,f10d.relay-new` ok en 97 s (`relay-new`: llega a 1280 ms, despega a 160 ms con el puente a 7/33, completo a 832 ms, `relayTimes` 1283 ms). `f10b.spray` suelto, 3 veces: `CHECK f10b.spray ok` las 3 (el FAIL intermitente de la suite completa no se reprodujo; sin causa).

**AC35 falla en esta máquina:** `node scripts/measure-adds.mjs 3` da `exit=1` en dos ejecuciones seguidas (`measure-adds.log`, `measure-adds-2.log`). `MAIN build max` 8,5 y 7,7 ms (ok), pero `ALL build max` 51,3 y 44,8 ms: el **cuarto cuadro** del alta de Architect (29–30 ms) y de Engineer (40–51 ms) en las 3 corridas; el de Tester no (≤4,3). Con `qa-stage=all` (alta en 1 cuadro) `ALL build max`=9,9 y no hay cuarto cuadro; con `speed=1` el pico se repite (29,9 ms). El pico es del último cuadro del alta por tramos (cuando la isla ya está completa y se dibuja), con `bytes=0 tasks=0`. En el release no se vio: el alta de Architect tuvo 3 cuadros y `build` máx 10,6–12,7 ms.

### AC27 · puentes en release

Los 4 PNG: `puentes-{hero,main-close}-{dia,atardecer}.png` (2505×1410), más `zoom-piedra-*.png` y `zoom-colgante-*.png`. Fixture `lod` de F11 (12 islas), pose armada como `native.cjs` de F11 (`Home`; hero: `ArrowLeft`×2 y `=`×2; main-close: doble clic bajo la etiqueta de Main y `=`×3).

| Captura | `hash` (inicio) | nearBlack / accent / otherHue / cyan (%) |
|---|---|---|
| hero día | `b639487d58f2…` | 6,023 / 0,061 / 2,059 / 0,090 |
| main-close día | `d1ac75d21726…` | 4,585 / 0,147 / 12,384 / 0,366 |
| hero atardecer | `c599aa96310e…` | 6,023 / 0,289 / 8,668 / 0,035 |
| main-close atardecer | `373b8bbec59b…` | 4,582 / 2,658 / 17,984 / 0,194 |

Columna «release» de la tabla de AC21 (lectura del tester, para Alejo):

| Puente · pose | release |
|---|---|
| Piedra · `main-close` | pilones claros con sus faroles y el cable oscuro entre ellos se leen; el tablero (escalera) sigue tapado por el borde de Main |
| Piedra · `hero` | demasiado chico: se adivina el pilón con farol, el cable no se distingue; tablero tapado |
| Colgante · `main-close` | se lee el portal de piedra con sus faroles en la cabecera de la atalaya; los cables con comba y las péndolas **no** se distinguen a este zoom y no se ve tablero |
| Colgante · `hero` | solo una mancha oscura del portal |
| Atardecer | igual que de día; los faroles brillan, la piedra toma el tono cálido |

Pasa el criterio (4 PNG, líneas JSON, columna). Queda la aprobación de Alejo.

### AC31 · agua quieta en release

Recorte F11 `1450,900,135,435` (el de `animation-diff.py`, píxeles físicos sobre 2505×1410). Subrecorte `<agua>` **`1516,1060,20,180`**: solo cascada bajo el borde de Main, sin farol, ventana ni haz (`zoom-watercrop.png`). Pose: `Home`, doble clic bajo la etiqueta de Main, `=`×3, F4 (etiquetas ocultas), 2,5 s de asentado; los tres interruptores apagados (`aria-pressed=false` los tres). B a 3 s de A.

| Condición | Recorte F11 `changedPx` | `<agua>` `changedPx` |
|---|---:|---:|
| 3 interruptores apagados | **193** (frente a 28.511 en F11) | **0** (`347cc28f…` las dos) |
| «Mundo vivo» encendido | 57.161 | 3.568 |
| Movimiento reducido (WebView2 `prefers-reduced-motion`), interruptores apagados | **0** | **0** |
| Movimiento reducido con «Mundo vivo» encendido | **0** | **0** |
| `-Compare` de un PNG contra sí mismo (`-Out` = `-Compare`) | **0** | — |

El `diff` del recorte F11 apagado (`ac31-diff-off-B-f11.png`): los 193 px son un solo bloque de 12×18 px en la esquina superior izquierda del recorte, donde está el farol; la cascada no aparece. Observación: el «contra sí mismo» es vacuo (el script guarda el PNG antes de compararlo); el control con la ventana quieta (reducido) da 0 sobre capturas independientes. Pasa.

### AC36 · alta de Main en release (3 arranques, perfil vacío)

Cada arranque con `AGENT_OFFICE_CLAUDE_DIR`, `APPDATA`, `LOCALAPPDATA` y carpeta de WebView2 nuevos, F3 abierto antes del simulador y `scripts/simulate.mjs --scenario islas --phase-seconds 10 --repeat`. La línea F3 se leyó cada 120 ms por CDP (ventana 1200×760 lógicos, como F11) y se capturó `islasN-alta-main.png` con `capture-window.ps1` en cuanto apareció `alta main…`.

| Alta (3 cuadros cada una) | `build` por alta, máx (ms) | `total` por cuadro (ms) |
|---|---|---|
| Main, arranque 1 | 6,1 | 8,7 · 1,3 · 5,9 |
| Main, arranque 2 | 6,3 | 8,9 · 1,1 · 6,8 |
| Main, arranque 3 | 7,1 | 10,0 · 0,9 · 6,2 |
| Architect (1/2/3) | 12,0 / 12,7 / 10,6 | 16,3 · 2,6 · 4,5 / 17,1 · 2,0 · 3,9 / 13,9 · 2,0 · 5,1 |
| Coder (1/2/3) | 5,4 / 7,4 / 4,5 | 7,3 · 1,8 · 3,4 / 9,2 · 1,9 · 3,9 / 5,8 · 1,6 · 4,8 |
| Tester (1/2/3) | 3,9 / 5,5 / 4,1 | 5,4 · 5,3 · 2,8 / 7,6 · 1,4 · 3,1 / 6,0 · 3,1 · 3,2 |

Main: todos los cuadros con `build` ≤ 16,0 y `total` ≤ 16,0 (peor 10,0 ms; F11: 71,7 ms). **Pasa.** Informativo: el primer cuadro de Architect pasó de 16,0 ms de `total` en 2 de 3 arranques (16,3 y 17,1; `build` ≤ 12,7), no es parte del criterio. Con el fixture `lod` (las 12 islas en una sola alta al arrancar) el alta única dio `build` máx 24,1 y `total` máx 29,5 ms en 8 cuadros (informativo).

Recursos (`measure-resources.ps1 -ProcessId <pid> -Seconds 60 -SampleMemory`, informativos; la instancia de F11 de otro agente seguía abierta durante la medición):

| Condición · 60 s | CPU | RAM privada final / pico |
|---|---:|---:|
| Escenario `islas`, arranque 1 | 2,66 % | 746,7 / 816,1 MB |
| Escenario `islas`, arranque 2 (con screencast CDP) | 5,52 % | 812,8 / 855,8 MB |
| Escenario `islas`, arranque 3 | 2,67 % | 776,5 / 859,9 MB |
| Reposo (arranque 3, tras 100 s de escenario) | 0,18 % | 742,0 / 786,8 MB |

F11 (12 islas `lod`): 922,6 MB y 1,67 % en reposo (otra escena). VRAM en reposo (contadores `GPU Process Memory` del árbol, 20 s): memoria compartida 263,7 MB, comprometida total 493,8 MB; la dedicada marca 0 en esta GPU integrada.

### AC40 · relevos en release

Línea F3 `relevos nuevos` tras la primera delegación a Architect, Coder y Tester (alta del paquete a pulso, misma definición que F11):

| Arranque | Architect | Coder | Tester | `existentes` (info) |
|---|---:|---:|---:|---|
| 1 | 1.276 | 1.290 | 1.285 | 1.129 · 1.138 · 1.138 |
| 2 | 1.292 | 1.292 | 1.288 | 1.138 · 1.138 · 1.138 |
| 3 | 1.282 | 1.286 | 1.285 | 1.136 · 1.136 · 1.136 |
| F11 (`Main → Architect/Coder`, `Coder → Tester`) | 1.998,1 | 2.026,3 | 2.013,6 | 1.100–1.158 |

Los 9 valores son ≤ 1.450 ms (máx 1.292). **Pasa.** «Pájaro despega antes de que el puente esté completo»: en release no hay `relayTimes` por cuadro; se registró un screencast CDP del primer relevo (arranque 2, `islas2-sc/`, `sc-zoom.png`): la isla aparece, el puente se ve a medias y el mensajero ya está sobre él (cuadros `f045`–`f081`), antes de completarse. Es cualitativo; la medición numérica (despega a 160 ms, puente completo a 832 ms) sigue siendo la de headless (AC39).

## fixes-e · ciclo 1: AC35 (cuarto cuadro del alta de Architect y Engineer)

**Causa (medida).** Instrumentación temporal por tramos de `draw()` (ya quitada): el cuadro caro gasta 25,7 / 44,9 / 13,8 ms en `agents.update`, no en programas, sombras ni subida (bytes=0, tasks=0). Es el primer cuadro en que la isla deja de ser `far`: el personaje calcula su paseo. Con la isla oculta (`far` forzado) ese trabajo antes no corría en su primer cuadro de alta; con la subida por tramos pasó a ese cuadro. Desglose del paseo: `walkableCells(recipe)` 21,8–26,7 ms por receta de rol (135,7 ms Main, ya cubierto en el arranque por fixes-d), y `agentSpots`+`walkLoop`+`restSpot` por isla 3,8–5,4 ms (más el resto de `agentSpots`). El primer paso es independiente de la isla; el segundo depende del id.

**Arreglo (dentro del diseño: preparar durante los cuadros ocultos y en el arranque).**
- `voxel-agents.ts`: las celdas caminables se guardan por receta (`cachedCells`, sin cambiar resultados) y `agents.warm(recipe)` las calcula; `finishBoot` lo hace para las 8 recetas (arranque +~150 ms en `warmupMs`, informativo).
- `agents.prepareStep(id, recipe)` parte el paseo de la isla en dos pasos (puntos de paseo, luego recorrido y descanso); `draw()` da un paso por cuadro a partir del segundo cuadro oculto de cada isla. La isla sale de oculta como pronto en el tercer cuadro (cuadro de gracia), con el paseo ya hecho. Sin cambio de aspecto: mismas celdas, puntos y vueltas.

**Números** (`measure-adds.mjs 3`, headless): antes `ALL build max` 51,3 / 44,8 (cuadro 4: 29–30 Architect, 40–51 Engineer). Después, tres ejecuciones seguidas con `exit=0`: `ALL build max` 14,3 / 13,3 / 11,6; `MAIN build max` 10,3 / 8,9 / 9,0; `MAIN frames max=4`. El mayor `build` restante es el cuadro con la subida de Architect (suma ~10–15 ms de la subida a SwiftShader más el paso del paseo); queda poco margen bajo 16 ms en esta máquina (una corrida de calentamiento con la app cargada dio 17,2 antes del segundo paso; con los dos pasos no se repitió en 3 ejecuciones).

**Verificación:** `test:scene` (26 CHECK, 0 FAIL), `test:motion` sin FAIL, typecheck ok; `test:ambient` `f10b.water-off`, `f10d.relay-new` (llega a 1288 ms), `fixes.stage`, `fixes.stage-reduced`, `f10c.count`, `f10c.states` ok. `capture-web --fase fixese`: hashes **sin cambio** (`05b52194…`, `0907e6f5…`, `9f937c6c…`, `962fd196…`, frames=126).

## fixes-e · QA ciclo 2 (commit `f6f044c`)

Antes de medir había una instancia ajena abierta (`agent-office-f11.exe`, PID 12868, del otro agente): no se cerró; compite por CPU y GPU en todo lo de abajo. Mis instancias se cerraron entre corridas. Evidencia local en `target/qa-visual/fixes-e/c2/`.

### Web / Node

- `typecheck` sin errores; `test:scene` 3,5 s, 26 `CHECK`, 0 `FAIL`.
- **AC35 pasa**: `measure-adds.mjs 3` dos veces, `exit=0` las dos: `MAIN build max` 7,3 / 7,2 (`total` 12,1 / 12,6, 4 cuadros) y `ALL build max` **7,3 / 7,2** (antes 51,3 / 44,8). Warmup headless 274–406 ms (en el ciclo 1: 260–466).
- `test:ambient f10b.water-off,f10d.relay-new,fixes.stage,fixes.stage-reduced,f10c.count,f10c.states`: los 6 `ok`, `exit=0` (`relay-new`: despega a 168 ms con el puente a 7/33, completo a 840 ms, llega a 1288 ms). Observación: `f10c.count` imprime «1 personajes en 4 islas» y pasa.

### Release regenerado

`npm.cmd --prefix ui run build` y Tauri `build --no-bundle`: 4 min 11 s. SHA-256 del exe: `314cf5f7138ba11a803955137c129dff03edc18bf34e5b7b44cce690037997d2`. Mismo procedimiento que el ciclo 1.

### AC36 · alta de Main (3 arranques válidos con perfil vacío)

El primer arranque de esta tanda (`c2islas1`) quedó inválido: una carga anómala de F3 por mi script de arranque dejó el registro vacío; se repitió como `c2islas4`. Los 3 válidos son `c2islas2`, `c2islas3` y `c2islas4`. Las tablas muestran `build` máx del alta y `total` por cuadro (3 cuadros).

| Alta | Arranque A | Arranque B | Arranque C |
|---|---|---|---|
| Main | 4,3 · 6,2 · 0,7 · 3,9 | 6,3 · 8,9 · 0,9 · 4,6 | 3,9 · 6,1 · 1,2 · 3,7 |
| Architect | 9,7 · 13,7 · 7,9 · 3,5 | 8,1 · 11,7 · 8,1 · 4,4 | 8,9 · 11,6 · 7,2 · 5,5 |
| Coder | 6,9 · 6,1 · 7,7 · 2,1 | 8,8 · 6,3 · 9,7 · 2,2 | 7,1 · 7,9 · 8,2 · 2,8 |
| Tester | 4,4 · 6,6 · 4,5 · 3,8 | 4,8 · 6,7 · 2,5 · 2,1 | 5,4 · 7,2 · 2,6 · 3,3 |

(cada celda: `build` máx · `total` cuadro 1 · 2 · 3). Main: todos los cuadros con `build` ≤ 16 y `total` ≤ 16 (peor 8,9). **Pasa.** Altas de Architect/Coder/Tester: peor `total` 13,7 ms (en el ciclo 1: 17,1), todas ≤ 16.

Arranque visible (informativo, desde que se crea el proceso hasta que el canvas existe / F3 responde): 0,93–0,98 s y 1,00–1,06 s (3 arranques; una primera medición con carga ajena dio 0,57/0,64 s con un contador de cuadros inválido). `warmupMs` es dato DEV: en release no se puede leer; el headless da +~0–30 ms de media frente al ciclo 1, sin cambio perceptible.

Recursos (60 s, escenario `islas`, informativos): CPU 2,33 / 2,26 / 2,31 %; RAM privada final 746,4 / 693,7 / 736,0 MB (pico 807,2 / 771,1 / 801,6). En el ciclo 1: 2,66–5,52 % y 747–813 MB.

### AC40 · relevos nuevos

Architect / Coder / Tester: **1.280 / 1.291 / 1.282**, **1.283 / 1.278 / 1.291** y **1.309 / 1.308 / 1.277** ms (máx 1.309, ≤ 1.450). `existentes` 1.136–1.156 (informativo). **Pasa.**

### AC31 rápido en release

Mismos recortes (F11 `1450,900,135,435`, agua `1516,1060,20,180`), 3 interruptores apagados, B a 3 s de A: agua `changedPx=0`; recorte F11 `201` (farol, antes 193); «Mundo vivo» encendido: agua 3.592, F11 54.896; movimiento reducido: F11 0, agua 0. Sin regresión. (Las capturas del ciclo 1 se movieron a `ac31-c1/`.)
