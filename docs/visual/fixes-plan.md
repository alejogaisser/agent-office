<!-- software-team plan -->
# Fixes · arranque robusto del worker, pruebas de `scene/`, LOD fino, cascada al atardecer y puentes de Main

Base `visual/fixes` sobre F10 QA (`6af51ad`). Cierra lo que la revisión encontró y el plan visual no cubría. Tres tandas, cada una con sus AC más los comunes (AC1–AC6), commit propio en orden a→b→c: **fixes-a** (worker, pruebas, limpieza), **fixes-b** (LOD y agua), **fixes-c** (puentes, con nuevo horneado de Main). Por 0029, triángulos, llamadas y tiempos se informan y nunca bloquean.

## Handoff

### Goal
Si el worker de mallas falla o se cuelga, la app no queda en blanco: avisa con un mensaje sobrio, arma el mundo en el hilo principal y, si eso también falla, ofrece «Reintentar». `ui/src/scene/` tiene pruebas Node rápidas de sus partes puras. A distancia las islas conservan agujas, mástiles y aspas; la cascada de Main sigue turquesa al atardecer; y los dos puentes de Main se leen desde `main-close` y `hero`. Se borra la rama muerta de `vac4`.

### Context
- `ui/src/scene/index.ts`: estado de arranque (l.229 `meshReady`, `meshError`, `pending`), `failedMesh()` (l.1349: el mensaje solo se ve en DEV con `preview`; vacía `pending`), arranque del worker (l.1403–1443: `onmessage`, `onerror`, `onmessageerror`; **sin timeout**), `aim()` y `islandBounds()` (l.333–372), `stats()` (l.1470+, `camera.position/target`).
- `ui/src/scene/voxel-mesh.worker.ts`: arma todas las recetas con `meshRoleIsland(id, loadRoleGrid(id), kinds)`; `loadRoleGrid` usa `import.meta.glob` (solo Vite).
- `ui/src/scene/voxel-mesh.ts`: `meshBlocks` (caras y AO), `meshCoarse(step)`: paso 2 (mid) descarta bins con <2 bloques, paso 4 (far) con <5.
- `ui/src/scene/voxel-islands.ts`: `detailFor(pixels, previous)` (325/280/140/112) y `Math.max(shadow ? 0 : 1, …)` en `update()`.
- `ui/src/scene/voxel-layout.ts` (`createIsland`, `makeRoute`, `terraceGapRatio`), `voxel-camera.ts` (`fitPerspective`, `keepCameraClear`, `hitIsland`), `baked/grid.mjs` (`encodeGrid`/`decodeGrid`).
- `ui/src/scene/voxel-atmosphere.ts` (`ATMOSPHERES`, niebla `FogExp2` violeta `#76598a` densidad 0,002 al atardecer) y `voxel-surfaces.ts` (shader de líquidos, uniforms globales `voxelGlow`, `voxelWind`, cache key `-f10`).
- `scripts/citadel/compose.mjs` l.269–422: puente de piedra (tablero en y=−5, escalera, arco) y colgante del peñón (tablero de roble con comba 2,6, cuerda `wire`); `scripts/test-citadel.mjs` (`bridge.stone`, `bridge.rope`, `baked.matches`); horneado `node scripts/bake-islands.mjs --roles` (Main con semilla 171).
- Evidencia: `f7-evidence.md` (AC18 (d): «el puente de piedra casi no se ve desde `main-close`; el colgante tampoco»), `f9-evidence.md` AC13 (cascada, recorte `(738,520)–(750,620)` de `main-close`: día 186,2°, atardecer **200,9°**), `f8-evidence.md` l.47/157 y la lección 2026-12-18 sobre piezas finas.
- Medición de planificación (script temporal, recetas reales): silueta frontal+lateral (celdas con y≥1, tolerancia ±1 en horizontal) perdida por nivel. **Mid** ya conserva casi todo (Main 10/2033 = 0,49 %); **far** pierde Main 47/2365 (2,0 %), estudio 27/597 (4,5 %), puesto 19/644 (3,0 %). Con la regla de la decisión 4 queda Main 6/2365 (0,25 %) y el resto ≤ 3 celdas, con +2–4 % de triángulos (Main mid 35 496→36 160, far 7 540→7 712).
- `scripts/test-roles.mjs` l.263–280: los 7 `recipeIds` no-Main están en `composedRoles`, así que la rama `makeIsland` nunca corre. Hoy imprime `vac4 main=125 others=59 ratio=2.12` y `roles sha256=f47f4835…cc24`.

### Constraints
- 0026/0028: solo cubos, sin postproceso; V-AC5: nada nuevo en rojo (el aviso, los pilones y los cables tampoco). 0029: costos informativos.
- CSS solo en `styles.css` con tokens; textos en castellano, sin mayúsculas forzadas (lección 2026-12-16: `.btn` trae `text-transform: uppercase`, hay que anularlo).
- Ganchos de prueba solo con `import.meta.env.DEV`; el aviso y el fallback **sí** van a producción.
- No se tocan `main.ts`, `view-models.ts`, `world-api.ts` ni `crates/`.
- Playwright por `createRequire`; esbuild de Vite para pruebas Node (como `test-motion.mjs`); sin dependencias nuevas.
- Las islas de rol no cambian (`roles sha256` igual); solo se rehornea `observatorio.rle` en fixes-c.

### Files to touch
- `ui/src/scene/voxel-mesh-batch.ts` (create, a): sin `import.meta.glob`. `meshRoleIsland` (se mueve desde `baked-island.ts`), `buildRoleBatch(kinds, loadGrid): MeshBatch`, `meshTransferables(batch): ArrayBuffer[]`, `isMeshBatch(data: unknown): data is MeshBatch`; los tipos `MeshRequest`/`MeshBatch` pasan acá.
- `ui/src/scene/baked-island.ts` (modify, a): importa `meshRoleIsland` del módulo nuevo; conserva `loadRoleGrid`, `loadBakedIsland`.
- `ui/src/scene/voxel-mesh.worker.ts` (modify, a): envoltorio fino de `buildRoleBatch` (las ramas DEV quedan); DEV `qaFail: "error" | "garbage"` en el pedido.
- `ui/src/scene/index.ts` (modify, a/b): arranque con timeout, fallback, reintento, aviso; `stats().boot`, `stats().waterFog`; usa `islandBounds` exportado.
- `ui/src/scene/voxel-camera.ts` (modify, a): exporta `islandBounds(island)` (se mueve desde `index.ts`, misma lógica).
- `ui/src/scene/voxel-islands.ts` (modify, a): exporta `detailFor` y `pickDetail(pixels, previous, shadow)` (lo que hoy hace `update()` en línea).
- `ui/src/scene/voxel-mesh.ts` (modify, b): `meshCoarse` conserva piezas finas (decisión 4).
- `ui/src/scene/voxel-atmosphere.ts`, `voxel-surfaces.ts` (modify, b): `waterFog` por atmósfera y uniform `voxelWaterFog` en líquidos.
- `ui/src/styles.css` (modify, a): `.voxel-empty[data-boot]` y su botón.
- `scripts/test-scene.mjs` (create, a; casos de LOD en b) + `ui/package.json` (modify, a): `test:scene`.
- `scripts/test-ambient.mjs` (modify, a): casos `fixes.worker-*`; `open()` con `waitReady: false`.
- `scripts/capture-web.mjs` (modify, a/c): acepta `--fase fixes[a-z]?`; la línea de métricas suma `boot=<source>`, `cam=x,y,z` y (b) `waterFog=`.
- `scripts/test-roles.mjs` (modify, a): `vac4` sin rama muerta.
- `scripts/citadel/compose.mjs` (modify, c): puentes colgantes con pilones; `ui/src/scene/baked/roles/observatorio.rle` (rehorneado, c).
- `scripts/test-citadel.mjs` (modify, c): `bridge.suspension`, `bridge.visible`.
- `docs/visual/fixes-evidence.md` (create, a; una sección por tanda).

### Out of scope
- **Aviso de isla nueva fuera de cuadro (diferido).** Propuesta para una fase siguiente: si `mode === "manual"` y una isla nueva cae fuera del frustum, un chip `«nueva isla →»` en el borde del overlay, con la dirección proyectada, sin rojo, que vuela a la isla al hacer clic y se va a los 6 s o cuando entra en cuadro (3 AC: aparece, apunta bien, se va). Se difiere porque suma estado de cámara, CSS y casos de navegador a una tanda que ya cierra seis puntos; las etiquetas y el chat ya nombran al nuevo agente.
- Medición en Windows (F11), presupuestos (0029), cambios de terreno o de poses de cámara.

### Acceptance criteria
«Comunes» se corren al cerrar **cada** tanda con `<t>` = `fixesa`, `fixesb`, `fixesc`.

Comunes:
- AC1: Tipos y build. Check: `cd ui && npm run typecheck && npm run build; echo "exit=$?"`. Pass: `exit=0`.
- AC2: Suites. Check: `cd ui && for s in test:world test:chat test:kit test:citadel test:roles test:ambient test:motion test:scene; do npm run -s $s || echo "SUITE_FAIL $s"; done`. Pass: ninguna línea `FAIL` ni `SUITE_FAIL`.
- AC3: Capturas deterministas sin fallback. Check: `node scripts/capture-web.mjs --fase <t>` dos veces. Pass: `exit=0`, `overlap=0` y `boot=worker` en las 4 poses, mismos `sha256` en las dos corridas.
- AC4: Ganchos solo DEV, aviso en producción. Check: `cd ui && npm run build && grep -lE "qa-worker|qaFail|__aoScene|qa-ambient" dist/assets/*.js; echo n=$?` y `grep -l "No se pudo preparar el mundo" dist/assets/*.js | wc -l`. Pass: `n=1`; el segundo da ≥1.
- AC5: Tokens. Check: `node scripts/check-tokens.mjs`. Pass: `TOKENS ok`, `STYLE ok`, `CONTRAST ok`.
- AC6: Medición informativa (0029). Check: `node scripts/capture-web.mjs --fase <t> --fixture lod --pose overview,hero`. Pass: `exit=0`; `tris`, `calls`, `workerMs` anotados en `fixes-evidence.md` junto a F10; no bloquea.

fixes-a · Worker:
- AC7: Error del worker → fallback. Check: `cd ui && npm run test:ambient fixes.worker-error` (`?qa-worker=error`, `open({ waitReady:false })`). Pass: antes de avanzar el reloj hay un `.voxel-empty[data-boot="fallback"]`; tras `runFor(3000)` `stats().boot` = `{ state:"ready", source:"main", attempts:1 }`, `meshReady=true`, el aviso ya no está y `stats().lod` suma tantas islas como el caso normal; 0 `pageerror`.
- AC8: Worker colgado → timeout. Check: `fixes.worker-hang` (`?qa-worker=hang`: el pedido nunca se envía). Pass: `boot.timeoutMs=15000`; a `runFor(14900)` `state="loading"` y sin aviso; a `runFor(200)` más aparece `data-boot="fallback"` y tras `runFor(3000)` `state="ready"`, `source="main"`.
- AC9: Respuesta ilegible → fallback. Check: `fixes.worker-garbage` (el worker responde `{ nope: 1 }`). Pass: igual que AC7 (`source="main"`), sin `pageerror`.
- AC10: Falla total, aviso y reintento. Check: `fixes.worker-retry` (`?qa-worker=fail-once`: falla worker y fallback en el intento 1). Pass: `.voxel-empty[data-boot="failed"]` con `role="alert"`, el texto «No se pudo preparar el mundo.» y un `button` «Reintentar»; `color`, `border-color` y `background-color` calculados del aviso y del botón no tienen tono en [330°, 20°] con saturación ≥0,35; Tab llega al botón y Enter lo activa; luego `boot` = `{ state:"ready", source:"worker", attempts:2 }`, el aviso se quita y las islas del guion están (mismo `stats().lod` que el caso normal).
- AC11: `test:scene`. Check: `cd ui && time npm run -s test:scene`. Pass: `exit=0`, `real` < 10 s, y estas líneas `CHECK … ok`: `lod.detail`, `lod.pick`, `mesh.cube`, `mesh.cull`, `mesh.liquid`, `mesh.ao`, `rle.roundtrip`, `rle.errors`, `layout.spacing`, `layout.stable`, `route.ends`, `batch.roles`, `batch.transfer`, `batch.error`, `batch.guard`, `camera.fit`, `camera.clear`, `camera.hit` (lo que verifica cada una, en el paso 5).
- AC12: `vac4` sin rama muerta. Check: `grep -nE "makeIsland|occupiedCells" scripts/test-roles.mjs; echo n=$?` y `cd ui && npm run -s test:roles | grep -E "^vac4|roles sha256"`. Pass: `n=1`; `vac4 main=125 others=59 ratio=2.12` y `roles sha256=f47f4835c599c8cf2fe294674156cd58aac7e96ee233db8e7eaae9f21f91cc24`.

fixes-b · LOD y agua:
- AC13: Silueta en LOD. Check: `cd ui && npm run -s test:scene | grep -E "lod\.(silhouette|cost)"`. Pass: `CHECK lod.silhouette ok`: en las 8 recetas, mid y far pierden ≤0,5 % de las celdas de silueta (definición en el paso 9) y el tope de cada nivel es ≥ tope cercano − paso; la línea `lod.cost` lista los triángulos mid/far por receta (informativo, a la evidencia).
- AC14: Silueta a la vista. Check: `node scripts/capture-web.mjs --fase fixesb --fixture lod --pose overview` (y la misma captura del commit base como `before`). Pass: en `fixes-evidence.md` el engineer anota, isla por isla, si se ven la aguja central de Main, la aguja de estudio, el mástil de radar y las aspas de banco antes y después; queda para la aprobación de Alejo.
- AC15: Cascada al atardecer. Check: `node scripts/capture-web.mjs --fase fixesb --pose main-close` y `--sky atardecer --pose main-close`; tono con `python3 -c "from PIL import Image;import colorsys,sys;p=list(Image.open(sys.argv[1]).convert('RGB').crop((738,520,750,620)).getdata());r,g,b=[sum(c[i] for c in p)/len(p)/255 for i in range(3)];print('hue=%.1f'%(colorsys.rgb_to_hsv(r,g,b)[0]*360))" target/qa-visual/<archivo>.png`. Pass: atardecer `hue` ∈ [172, 193]; día ∈ [172, 193]; `stats().waterFog` (en la métrica de la captura) 1 de día y <1 al atardecer. Si el recorte ya no cae sobre la cascada, se corrige y se anotan las coordenadas nuevas.
- AC16: El día no cambia. Check: las 4 poses de día con `--fase fixesb` justo antes y justo después del paso 8 (antes del paso 9). Pass: mismos `sha256` en las 4.

fixes-c · Puentes:
- AC17: Estructura colgante. Check: `cd ui && npm run -s test:citadel | grep -E "bridge|floating|spires|baked"`. Pass: `bridge.stone`, `bridge.rope`, `floating`, `spires`, `baked.matches` ok y `CHECK bridge.suspension ok`: cada puente tiene 2 pilones que suben ≥10 celdas sobre su tablero con farol arriba, 2 cables que unen las puntas con comba ≥2 y péndolas hasta el tablero cada ≤3 celdas; ningún material nuevo fuera de los de la ciudadela (sin rojo).
- AC18: Visibles desde la cámara. Check: `npm run -s test:citadel | grep "bridge.visible"`. Pass: imprime `bridge.visible stone main-close=<n> hero=<n> bbox=<w>x<h> rope …` y `CHECK bridge.visible ok`: por puente, celdas visibles ≥ max(60, 2× la línea base anotada en el paso 11) en `main-close` y ≥ max(40, 2× base) en `hero`, con caja proyectada ≥ 40×24 px a 1280×800 en `main-close`.
- AC19: La pose de la prueba es la de la captura. Check: `node scripts/capture-web.mjs --fase fixesc --pose main-close,hero` y la pose que imprime `bridge.visible`. Pass: `cam=` de la métrica y la posición de la prueba difieren ≤0,5 en cada eje.
- AC20: Horneado reproducible. Check: `node scripts/bake-islands.mjs --roles --check; echo exit=$?` y `npm run -s test:roles | grep "roles sha256"`. Pass: `exit=0`; el sha de los roles igual al de AC12.
- AC21: Lectura humana. Check: `capture-web --fase fixesc --pose main-close,hero` de día y `--sky atardecer`. Pass: en `fixes-evidence.md` el engineer anota si se ven pilones, cables y tablero de los dos puentes (cierra F7 AC18 (d)); Alejo aprueba.

## Design decisions and trade-offs
1. **Fallback en el hilo principal, no solo un aviso.** El armado tarda ~0,5–1 s en Node (Main 471 ms); bloquear el hilo una vez es mejor que una pantalla vacía. El módulo se carga con `import()` (chunk aparte: las grillas no se duplican en el bundle inicial). Rechazado: reintentar el worker N veces (si falla por CSP o por memoria, vuelve a fallar) y `location.reload()` (pierde el estado de la sesión en pantalla).
2. **Timeout de 15 s** desde `postMessage` (F10 mide `workerMs` ≈1 s; margen de ×15 para equipos lentos). Al vencer: `terminate()`, contador de intento `attempt` para ignorar respuestas tardías, fallback. Con el reloj falso pausado de las capturas no vence: `capture-web` y `test-ambient` esperan `meshReady` en tiempo real antes de mover el reloj; AC3 lo vigila con `boot=worker`.
3. **Aviso con el estilo existente** `.voxel-empty` (superficie, `--line-strong`, `--text`, mono): `data-boot="fallback"` con `role="status"` («El mundo tarda más de lo normal; lo preparo de otra forma…») y `data-boot="failed"` con `role="alert"` y botón «Reintentar». Sin rojo: el rojo es solo «trabaja».
4. **LOD fino por tramos rectos.** En `meshCoarse`, un bin con menos bloques que el umbral se conserva igual si tiene, entre sus celdas con y≥1, un tramo recto de ≥⌈paso/2⌉ celdas en x, y o z dentro del bin (mid: cualquier celda; far: tramo de 2). Sobre la terraza agujas, mástiles y aspas sobreviven; la panza y los goteos no cambian. Costo medido +2–4 % de triángulos. Rechazado: bajar el umbral para todo (engorda la panza) y un nivel extra de LOD (más geometría y más cambios de nivel).
5. **Niebla parcial en el agua.** `Atmosphere.waterFog` (día 1, atardecer arranca en 0,35 y se ajusta) escala `fogFactor` solo en el shader de líquidos. Con 1 el resultado es idéntico (AC16). Si con 0 el tono sigue >193°, se suma `waterTint` por atmósfera que multiplica el color del agua (desvío anotado). Rechazado: cambiar la niebla violeta de toda la escena (aprobada en F9).
6. **Puentes colgantes con pilones en vez de mover la cámara.** Las poses son de todas las fases; desde +x+z los tableros quedan bajo el borde de Main. Pilones de ≥10 celdas sobre el tablero, con farol, y cables con comba asoman por encima del borde y se leen por silueta. Materiales claros de la ciudadela (`smoothstone`/`chiseled`/`plaster` en bandas, cable `wire` con péndolas), no `wire` solo (lección de radar en F8).
7. **Visibilidad medida en Node.** `bridge.visible` usa la misma `fitPerspective` + `islandBounds` que `aim()` (por eso se exporta) y un recorrido de grilla (Amanatides–Woo) contra el `grid` horneado; AC19 ata esa pose a la captura real.

## Risks and edge cases
- Un worker que contesta justo después del timeout: se ignora por `attempt`; nunca se aplican dos lotes.
- `pending` crece mientras se espera: durante el arranque se guarda solo el último `setWorld` (`latestWorld`) y el último `focus`; los `relay` previos al arranque se descartan como hoy con el ambiente apagado.
- Ventana minimizada al arrancar: WebView2 puede frenar los timers; si el timeout vence tarde, el fallback igual llega al mismo resultado.
- El fallback congela la UI ~1 s: aceptable en un caso de error; se muestra el aviso **antes** (`setTimeout(0)` para que se pinte).
- La regla del paso 4 puede engordar plantas finas (lianas) en mid: AC14 lo mira; la panza (y<1) no se toca.
- Rehornear Main cambia píxeles de `main-close`/`hero`: el recorte de AC15 se vuelve a verificar en fixes-c.
- Los pilones pueden sumar chapiteles que `spires` cuenta: si alteran `spires`, los pilones no se registran en `features.spires`.

## Ordered steps
**fixes-a**
1. `voxel-mesh-batch.ts`: mover `bakedArchitecture`, `blocksOf`, `meshRoleIsland`; `buildRoleBatch(kinds, loadGrid)` devuelve `{ recipes, durationMs, elapsedMs }` con `recipeIds` en orden, o `{ error }` si algo lanza; `meshTransferables` devuelve buffers **sin repetir**; `isMeshBatch` acepta `{error: string}` o `recipes` array cuyas entradas tienen `id`, `solid`, `liquid` y `detail` de largo 2.
2. Worker: `buildRoleBatch(kinds, loadRoleGrid)` para producción; DEV `qaFail` `"error"` lanza, `"garbage"` responde `{ nope: 1 }`.
3. `index.ts`: `BOOT_TIMEOUT_MS = 15000`; `boot()` (reentrante) crea el worker, guarda `attempt`, arma el timeout y en `onmessage` valida con `isMeshBatch`. `fallBackToMain(reason)`: muestra el aviso, `setTimeout(0)`, `await import("./voxel-mesh-batch")` + `loadRoleGrid` de `baked-island`, sigue por el mismo camino que el worker (`prepareGraphics`, `meshReady`, `pending`). Si falla: `failedMesh` muestra el aviso `failed` siempre (no solo DEV) y conserva `latestWorld`; «Reintentar» llama `boot()`. `stats().boot = { state: "loading"|"fallback"|"ready"|"failed", source: "worker"|"main"|null, attempts, timeoutMs, error }`. DEV `?qa-worker=error|hang|garbage|fail-once` (`fail-once`: el intento 1 falla también en el fallback).
4. `styles.css`: `#stage:has(.voxel-canvas) .voxel-empty[data-boot]` con `display:grid; gap: var(--gap)` y el botón `.btn` con `font-family: var(--mono); text-transform: none; letter-spacing: 0`.
5. `scripts/test-scene.mjs` (formato de `test-motion.mjs`; bundle de `voxel-mesh.ts`, `voxel-mesh-batch.ts`, `voxel-islands.ts`, `voxel-layout.ts`, `voxel-camera.ts`, `voxel-recipes.ts`, `voxel-materials.ts` con `nodePaths` a `ui/node_modules`; `grid.mjs` directo; loader de disco `decodeGrid(readFileSync(baked/roles/<id>.rle))`):
   - `lod.detail`: (325,∅)→0, (324,∅)→1, (280,0)→0, (279,0)→1, (112,∅)→1, (111,∅)→2, (139,2)→2, (140,2)→1. `lod.pick`: sin sombra nunca 0.
   - `mesh.cube`: 1 bloque → 6 caras, 24 vértices, 36 índices, AO 3 en todos. `mesh.cull`: 2 vecinos → 10 caras; 3×3×3 macizo → 54. `mesh.liquid`: agua junto a piedra → la piedra conserva su cara, el agua la pierde; agua con agua se culla; `mistWater` vecino nunca culla.
   - `mesh.ao`: piso (0,0,0) con pared (1,1,0): la cara superior del piso tiene 2 vértices con luz 2 y 2 con 3; con (0,1,1) también, el vértice de la esquina vale 0.
   - `rle.roundtrip`: grilla con semilla y un tramo >65 535 → `decodeGrid(encodeGrid(g))` igual; las 8 `.rle` reales re-codifican byte a byte. `rle.errors`: truncada, firma mala, tramo 0 y material fuera de rango lanzan los mensajes de `grid.mjs`.
   - `layout.spacing`: Main + 7 hijos directos + 4 nietos con recetas reales: todo par cumple `distancia ≥ r1 + r2 + min(16, 0,42·anchoMain)`. `layout.stable`: misma entrada → mismos centros; una isla existente conserva centro. `route.ends`: `makeRoute` da ≥12 puntos, extremos en y=1,25 y dentro de `half+1` de cada isla.
   - `batch.roles`: 8 recetas en orden de `recipeIds`. `batch.transfer`: `structuredClone(batch, { transfer: meshTransferables(batch) })` no lanza y los buffers originales quedan con `byteLength 0`. `batch.error`: loader que lanza → `{ error }` con su mensaje. `batch.guard`: `isMeshBatch` acepta los dos casos y rechaza `null`, `{}`, `{recipes:"x"}` y una receta sin `detail`.
   - `camera.fit`: para 20 cajas con semilla, todos los puntos proyectan dentro de NDC ±0,94 (`close`) con `PerspectiveCamera(FIELD_OF_VIEW, 1.6)`; sin puntos → pose por defecto. `camera.clear`: una cámara dentro de una caja sale de ella. `camera.hit`: rayo que no toca → `limit`; que toca → menor; `cut` bajo el bloque → `limit`.
6. `ui/package.json`: `"test:scene": "node ../scripts/test-scene.mjs"`.
7. `test-roles.mjs`: `vac4` = `measure.heights(decodeGrid(rleOf(id))).height` para cada id no-Main, con `ok(composedRoles.includes(id))`; quitar `makeIsland` del bundle y `occupiedCells` del import. `capture-web.mjs`: fase `^(f\d+[a-z]?|fixes[a-z]?)$`, `boot=` y `cam=` en la métrica. Casos `fixes.worker-*` en `test-ambient.mjs`. Evidencia y commit «fixes-a».

**fixes-b**
8. Agua: `waterFog` en `Atmosphere`; uniform global `voxelWaterFog` en `islandSurfaces` (como `voxelWind`), en líquidos `#include <fog_fragment>` se reemplaza por la mezcla con `fogFactor * voxelWaterFog`; cache key `-fixes`; `applyAtmosphere` lo fija; `stats().waterFog` y `waterFog=` en la métrica de `capture-web`. Ajustar el valor hasta AC15; correr AC16.
9. `meshCoarse` con la regla de la decisión 4. `lod.silhouette` en `test-scene.mjs`: celdas no líquidas con y≥1 proyectadas a (x,y) y a (z,y); una celda cercana se conserva si el nivel tiene alguna de (u−1..u+1, y); las del nivel salen de reconstruir los cubos desde los quads (centro de cara − normal·escala/2, escala = `surfaces[3]`). `lod.cost` imprime triángulos. Evidencia (AC13, AC14), commit «fixes-b».

**fixes-c**
10. `test-citadel.mjs`: bundle suma `voxel-camera.ts`; `bridge.visible` con pose `fitPerspective(islandBounds({center:(0,0,0), recipe}), OVERVIEW_DIRECTION, 1.6, true, undefined, close)` (`close` en `main-close`, no en `hero`) + `keepCameraClear`; por celda del puente: dentro del frustum y el primer bloque que cruza el rayo cámara→centro es del mismo puente. Imprime pose, conteos y caja proyectada.
11. Correr y anotar la **línea base** en la evidencia antes de tocar `compose.mjs` (si ya pasa los mínimos absolutos, los umbrales quedan en 2× base).
12. `compose.mjs`: pilones en las dos cabeceras de cada puente (sobre roca, fuera de `claimed`), cables con comba y péndolas, faroles; `features.bridges.*.pylons` y `cables`; `bridge.suspension`. Rehornear con `node scripts/bake-islands.mjs --roles`, verificar AC15 otra vez, evidencia (AC17–AC21), commit «fixes-c».

## Open questions and assumptions
- Supuesto: «puentes colgantes» = los dos de Main (piedra al satélite y colgante al peñón); ambos pasan a colgantes con pilones. Si Alejo prefiere conservar el de piedra como arco, solo se le agregan pilones con faroles.
- Supuesto: 15 s de timeout; con datos de Windows (F11) se puede bajar.
- El aviso de isla fuera de cuadro queda diferido (Out of scope); decidir si entra en F11.
- El LOD medio ya conservaba la silueta en geometría: la pérdida visible está en far (y en el sombreado plano de far). Si Alejo sigue viendo islas mid sin agujas tras fixes-b, el siguiente paso es el color (media plana), no la geometría.

## Memory
- Decisión a registrar al cerrar: «Si el worker de mallas falla o no contesta en 15 s, el mundo se arma en el hilo principal con aviso visible; si eso falla, aviso con Reintentar. Nunca pantalla vacía».
- Lección propuesta: un timeout de arranque con reloj falso de Playwright solo es seguro si el arnés espera la condición de listo en tiempo real antes de mover el reloj; marcar en la métrica qué camino se usó (`boot=worker`) para que un fallback silencioso no pase por bueno. Fuente: planificación de fixes-a.
- Lección propuesta: medir antes de culpar a un nivel de LOD: la silueta perdida estaba en far (bins 4³ con <5), no en mid (≤0,5 %). Fuente: medición de planificación de fixes-b.

## fixes-d · hallazgos de F11 (Windows)

Base `visual/fixes` en `c58cb53` (fixes-c). Cuatro hallazgos reales del QA de release en Windows (`origin/qa/f11:docs/visual/f11-report.md`, hallazgos 1–3 y V-AC6). Mismos comunes (AC1–AC6, con `<t>` = `fixesd`), sin commit en esta tanda.

1. **Cascada con «Mundo vivo» apagado** (hallazgo 1). El uniform `voxelTime` de los líquidos y `skyTime` del cielo siguen el reloj del ambiente (`phase`). La decisión 1 de `f10-plan.md` pone cascadas y nubes bajo «Mundo vivo». Arreglo: un reloj `worldPhase` (`phase` con el mundo vivo, 0 sin él: la misma pose quieta que ya usan las nubes bajas a t = 0) para el agua de las islas y el cielo; los sólidos (faroles, amatista) siguen con `phase`.
2. **Primera alta de Main: 71,7 ms** (hallazgo 2; en headless 103–118 ms de `buildMs`). Medido por tramos en `draw()`: ~100 ms son `agents.update` → `agentSpots(Main)` (3 092 celdas caminables con claves de texto, JIT frío). Arreglo: el paseo de cada isla (pura función de id y receta) se guarda por receta y el de Main se calcula en el arranque, junto a `prepareGraphics` (`warmupMs` lo incluye). Sin cambio de resultado: mismas celdas, puntos y vueltas.
3. **Cilindros y conos en `props.ts`** (hallazgo 3). `props.ts` es de la escena de edificio anterior: `themes`/`floorplan`/`decor`/`office`/`walk` y sus dependencias exclusivas (`person`, `fibers`, `marker`, `labels`, `floor-occupancy`, `palette`). Nadie los importa salvo `debug.ts`, que solo usa el tipo `OfficeScene` (y a `debug.ts` tampoco lo importa nadie). Se borra la cadena y `debug.ts` describe la forma que usa con una interfaz local.
4. **Relevo a isla nueva en ~2,0 s** (V-AC6). El pájaro espera el puente entero (`BUILD` 860 ms) y vuela `TRAVEL` 1 100 ms. Arreglo: sobre un puente en construcción despega `LAUNCH` = 250 ms después de empezar la obra: llega a 1 350 ms (+ el escalón de 1/12 s). El puente crece a 1/860 por ms y el pájaro avanza a 1/1100, así que nunca pasa la punta y el puente está completo (860 ms) antes de la llegada. La obra se sigue viendo (no se acelera). Los relevos a islas existentes no cambian.

Archivos: `ui/src/scene/index.ts` (reloj `worldPhase`, `LAUNCH`, `agents.prepare` en el arranque), `voxel-surfaces.ts` (`flow` para los líquidos), `voxel-agents.ts` (paseos por receta, `prepare`), `ui/src/debug.ts` (tipo local), borrar los 12 archivos de la cadena, `scripts/test-ambient.mjs` (`f10b.water-off`, `f10d.relay-new`, `f10d.relay-existing`), `scripts/measure-adds.mjs` (nuevo, medición con reloj real), evidencia y lección.

Criterios:
- AC22: Agua quieta sin mundo vivo. Check: `cd ui && npm run -s test:ambient f10b.water-off,ambient.on`. Pass: `CHECK f10b.water-off ok`: en `main-close` (640×400, recorte de la cascada frontal 362,273 18×50, bajo la caja del chat) dos capturas a 3 s con `world:false` (y `agents:false`) son idénticas con cuadros dibujados entre ellas, y con `world:true` distintas; `CHECK ambient.on ok` con +312 cuadros como antes.
- AC23: Primera alta de Main ≤16 ms. Check: `node scripts/measure-adds.mjs 3` (reloj real, headless, `?fixture=islas&speed=3`). Pass: `exit=0` y `MAIN build max` ≤ 16 en las 3 corridas (el `build` de F3); se anotan `total`, las otras altas y `warmup` antes/después (informativo, 0029).
- AC24: Sin geometría prohibida ni cadena muerta. Check: `rg -n "SphereGeometry|CylinderGeometry|ConeGeometry|TorusGeometry|CapsuleGeometry|ExtrudeGeometry|bevel|EffectComposer|RenderPixelatedPass" ui/src/scene; echo rg=$?` y `rg -n "scene/(office|floorplan|themes|decor|props|walk|person|fibers|marker|labels|floor-occupancy|palette)\b|from \"\./(office|floorplan|themes|decor|props|walk|person|fibers|marker|labels|floor-occupancy|palette)\"" ui scripts -g '!node_modules' -g '!dist'; echo refs=$?`. Pass: `rg=1` sin salida y `refs=1`; AC1 y AC2 pasan.
- AC25: Relevo a isla nueva ≤1,45 s. Check: `npm run -s test:ambient f10d.relay-new,f10d.relay-existing,f10d.messenger,f10d.end`. Pass: `f10d.relay-new`: paquete creado → llegada ≤1 450 ms (muestras cada 8 ms), puente visto a medio construir con el pájaro en vuelo, el pájaro nunca por delante de la punta (`progress ≤ shown/total`) y el puente completo antes o en la llegada; `f10d.relay-existing`: llegada en [1 100, 1 150] ms; `f10d.messenger` y `f10d.end` ok.
- AC26: Capturas iguales. Check: AC3 con `--fase fixesd`. Pass: los 4 `sha256` iguales entre corridas e iguales a los de fixes-c (con el mundo vivo encendido `worldPhase` = `phase`, el paseo es el mismo y el relevo no está en la pose asentada); cualquier diferencia se explica.
