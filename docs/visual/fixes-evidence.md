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
