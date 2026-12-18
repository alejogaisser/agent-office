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
