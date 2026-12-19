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

## fixes-e · cierre en Windows: agua, alta por tramos, relevo con margen

Base `BASE_E` = HEAD de `visual/fixes` al empezar (commit «WIP handoff», se anota su SHA en la evidencia). Comunes AC1–AC6 con `<t>` = `fixese`. Un commit «fixes-e»; el PR único `visual/fixes` → `visual/f10` lo abre main.

### Handoff

#### Goal
Con «Mundo vivo» apagado el agua queda quieta, y lo prueba un test rápido y el release. Cuando aparece una isla, su subida a la GPU se reparte en varios cuadros y ningún cuadro del alta de Main pasa de 16 ms en release. El pájaro de un relevo a isla nueva aterriza antes de 1.450 ms con margen. Los puentes de Main y la cadena muerta se cierran con evidencia, sin rediseño.

#### Context
- El worktree `C:\dev\agent-office-fixes` no tiene `ui/node_modules`: hay que correr `cd ui && npm ci` primero. three es **r170** (`ui/node_modules/three/src/constants.js`).
- **Agua (revisado).** fixes-d cubre todos los relojes que mueven el agua: `voxelTime` de líquidos ← `flow` = `worldPhase` (`voxel-surfaces.ts` l.172, incluido el escalón `waterStep`), gotas `life.update(…, worldLive)`, flotación `islandLift(…, live)` (0 exacto), viento `wind.value` (solo `WIND_KINDS`, ninguno es líquido), nubes del cielo `skyTime` ← `worldPhase`, nubes bajas (`on ? t : 0`). Siguen el reloj del ambiente por diseño (F10, decisión 1 y D12): faroles, ventanas, amatista, el cubo `work` y el brillo del haz (con `strength` 0 no cambia). El recorte de F11 (`target/qa-visual/f11/bug-01-waterfall.png`, 135×435) incluye un farol arriba a la izquierda, así que no puede quedar idéntico píxel a píxel.
- **Hueco del test.** `f10b.water-off` (recorte 18×50 en 362,273) solo probó que discrimina con un recorte anterior (362,255 18×60). Además, la mitad `world:true` cambia también por la flotación de la isla, así que no prueba el flujo del agua.
- **Alta.** Hoy `prime()` (`voxel-islands.ts` l.113) sube a la GPU los 3 niveles de Main en el arranque, dibujando 1 triángulo por nivel en el tijeretazo 1×1 de `prepareGraphics`. Las otras 7 recetas suben en el primer cuadro que las dibuja, y sus niveles ocultos recién en el primer cambio de LOD. `reconcile()` agrega el grupo a la escena en el mismo `setWorld`. En r170 no existe una API pública para subir geometría:
  - Los `ARRAY_BUFFER` suben en `WebGLObjects.update` cuando se proyecta una malla visible (`WebGLRenderer.js` l.1373).
  - El índice sube en `WebGLBindingStates.setup`, solo si se dibuja (l.804). Sin `position` ni índice, el dibujo vuelve antes (l.800).
  - `geometry.dispose()` borra los buffers GL de **todos** sus atributos (`WebGLGeometries.js` l.15–21).
  - `compile(obj, camera, targetScene)` (l.938) prepara programas y no sube buffers. `compileAsync` (l.1034) es `compile` más una espera con `KHR_parallel_shader_compile`, o con `setTimeout(10)` si no lo hay.
  - `initTexture(tex)` (l.2797).
- **Medición.** `stats().adds` es solo DEV y mide un único cuadro (`measureBuild`). F3 (`voxel-debug.ts`) muestra solo el `buildMs` del último cuadro. `world-api.ts` no se toca: lo nuevo va por `Diagnostics` (`index.ts` l.76) y `LabelDiagnostics`.
- **Relevo.** `LAUNCH` = 250 (`index.ts` l.46) da 1.384 ms en headless. En F11, los relevos a islas existentes tardaron en release ~30 ms más que en headless (1.125–1.158 ms contra 1.128). Con 250, el margen en release quedaría en unos 35 ms.
- **Herramientas Windows.**
  - `scripts/capture-window.ps1` captura `-Crop x,y,w,h` en píxeles físicos del cliente y `-Size WxH` lógicos, e imprime JSON con `hash` = SHA-256 de los bytes BGRA del recorte.
  - `scripts/measure-resources.ps1` acepta `-ProcessId|-Name`, `-Seconds` y `-SampleMemory`, e imprime CPU % y RAM privada del árbol.
  - Procedimiento del release igual que F11 (`f11-report.md`, introducción, hallazgo 2 y «Repetición»): `npm --prefix ui run build`, Tauri `build --no-bundle`, perfil vacío y `node scripts/simulate.mjs --root <dir> --scenario islas --phase-seconds 10 --repeat`.

#### Constraints
- Las de fixes-a…d siguen vigentes (0026/0028, V-AC5 sin rojo, 0029 informativo, ganchos solo DEV, sin dependencias nuevas). Por pedido de F11, RAM y CPU se informan y no bloquean.
- No se rediseñan los puentes ni se toca `compose.mjs`/`.rle` (`roles sha256` igual). No se borran `debug.ts`, `tooltip.ts`, `renderer.ts`, `lighting.ts` ni `tweens.ts`.
- La subida por tramos no cambia el aspecto final ni los tiempos de la obra. El reloj de la obra arranca en `relay` como hoy.

#### Files to touch
- `ui/src/scene/voxel-motion.ts` (modify): `worldClocks()` puro.
- `ui/src/scene/voxel-islands.ts` (modify): cola de subida por tramos (`STAGE_BYTES`, `stageTasks`, `takeStage`, `prefetch`, `stage`, `ready`, `pending`, `stageStats`, `stageScene`).
- `ui/src/scene/voxel-surfaces.ts` (modify): `islandSurfaces(...).textures()`.
- `ui/src/scene/index.ts` (modify): relojes, subida y su gating, `initTexture`, registro por cuadro del alta, tiempos de relevo, `LAUNCH` = 150 y ganchos DEV `qa-stage` / `qa-prefetch`.
- `ui/src/scene/voxel-debug.ts` (modify): líneas F3 `alta`, `relevos` y `subida`.
- `scripts/test-scene.mjs` (modify): `water.*`, `stage.plan`, `stage.cost`.
- `scripts/test-ambient.mjs` (modify): `f10b.water-off` reforzado, `fixes.stage`, `fixes.stage-reduced`, `relayTimes` en `f10d.relay-new`.
- `scripts/measure-adds.mjs` (modify): salida por cuadro.
- `scripts/capture-web.mjs` (modify): `--stage all`.
- `scripts/capture-window.ps1` (modify): `-Compare <png>` y `-DiffOut <png>`.
- `docs/visual/fixes-evidence.md` (modify): § fixes-e.

#### Out of scope
- Parpadeo de faroles y ventanas con «Mundo vivo» apagado (es del ambiente; ver Open questions).
- Pérdida de contexto WebGL, cadencia en reposo (20 cuadros/s, 28 % de GPU), aviso de isla fuera de cuadro, borrar más código muerto y cable más claro para los puentes.

#### Acceptance criteria
Release = el ejecutable Tauri de este commit, ventana `-Size 1670x940` y evidencia en `target/qa-visual/fixes-e/`.
- AC27: Puentes en release (AC21). Check: en release, día y `atardecer`, poses `main-close` y `hero` armadas como en F11 (`main-close-dia.png`, `hero-dia.png`). Se toman con `pwsh scripts/capture-window.ps1 -Size 1670x940 -Out target/qa-visual/fixes-e/puentes-<pose>-<cielo>.png`. Pass: existen los 4 PNG, sus líneas JSON están en la evidencia y la tabla de AC21 suma una columna «release» con pilones, cables y tablero. Queda la aprobación de Alejo; no bloquea el PR.
- AC28: Test rápido de relojes. Check: `cd ui && time npm run -s test:scene`. Pass: `exit=0`, `real` < 10 s, y `CHECK water.clock ok`, `water.surfaces ok`, `water.sky ok` y `water.life ok` (paso 3), además de los 20 checks anteriores.
- AC29: Agua en navegador, filtrado. Check: `cd ui && time npm run -s test:ambient f10b.water-off`. Pass: `exit=0` y `real` < 120 s. Imprime `CHECK f10b.water-off ok`, con `clocks.world=0` en la mitad apagada e igualdad tras 3 s con cuadros entre medio. La mitad encendida, con `setMotionOverride({lift:0})`, sale distinta: solo el agua puede cambiar.
- AC30: El test discrimina. Check: dos mutaciones temporales, sin commit. (a) En `voxel-surfaces.ts`, `voxelTime: time` para los líquidos, y correr `test:scene`. (b) En `index.ts`, `worldPhase.value = clocks.phase`, y correr AC29. Pass: (a) `FAIL water.surfaces` y (b) `FAIL f10b.water-off: con world:false el agua cambió…` sobre el recorte **final** 362,273 18×50. Las dos líneas quedan en la evidencia; después, `git diff --stat` sin cambios en esos dos archivos.
- AC31: Agua quieta en release. Check: interruptores «Mundo vivo», «Personajes» y «Giro automático» apagados, cara frontal de Main como en `bug-01-waterfall.png`, cámara asentada.
  - Captura A: `capture-window.ps1 -Crop <F11>` con el recorte de 135×435 de F11 (coordenadas tomadas de la evidencia de F11 o reconstruidas sobre la misma pose; se anotan).
  - Captura B, 3 s después: igual, más `-Compare A.png -DiffOut diff.png`.
  - Lo mismo con el subrecorte `<agua>`: solo agua cayendo bajo el borde de Main, ≥20×150 px, sin farol, ventana ni haz; se anotan las coordenadas.
  - Controles: «Mundo vivo» encendido, y movimiento reducido de Windows.
  
  Pass:
  - `<agua>` apagado: `changedPx=0` (mismo `hash`).
  - `<agua>` con el mundo vivo: `changedPx>0`.
  - Recorte F11 con movimiento reducido: `changedPx=0`.
  - Recorte F11 apagado: `changedPx` se anota frente a 28.511 y el `diff.png` muestra solo bloques de farol o ventana (informativo).
  - `-Compare` de un PNG contra sí mismo da `changedPx=0`.
- AC32: Plan de subida (Node). Check: `npm run -s test:scene | grep -E "stage\."`. Pass: `CHECK stage.plan ok` (paso 7). `stage.cost` lista por receta MB y cuadros a `STAGE_BYTES`, y marca Main como «precargado: 0 tareas de subida» (informativo).
- AC33: Subida por tramos en navegador. Check: `test:ambient fixes.stage`. Pass:
  - Con `qa-prefetch=0`, la primera isla nueva que no es Main está ≥2 cuadros en `stats().staging.hidden`.
  - Cada cuadro sube `bytes ≤ STAGE_BYTES`, o una sola tarea.
  - Mientras está oculta no tiene personaje, gotas, etiqueta visible, cubo `work` ni anillo de pulso.
  - Queda `ready` ≥1 cuadro antes de que aterrice su pájaro.
  - Sin `qa-prefetch`, tras asentarse: `staging.pending=0`, `uploadedBytes` = la suma de `stage.cost`, y cada alta posterior queda oculta ≤2 cuadros.
  - 0 `pageerror`.
- AC34: Movimiento reducido. Check: `test:ambient fixes.stage-reduced` (`reducedMotion:"reduce"`, `qa-prefetch=0`). Pass: la isla nueva está en `hidden` hasta `ready`, y en **todo** cuadro con ella visible `cuts[id].cut ≥ top` (completa desde su primer cuadro visible). Ningún polvo ni corte.
- AC35: Alta por cuadro en web. Check: `node scripts/measure-adds.mjs 3`. Pass: `exit=0`; imprime una línea por cuadro de cada alta (`build`, `stage`, `submit`, `total`, `bytes`, `tasks`, `interval`). En las 3 corridas, `MAIN build max` ≤ 16 y `ALL build max` ≤ 16. `total` es informativo (SwiftShader).
- AC36: Alta de Main en release ≤16 ms por cuadro. Check: 3 arranques del release con perfil vacío y F3 abierto, `simulate.mjs … --scenario islas --phase-seconds 10 --repeat`. Se lee la línea F3 `alta main…` de la primera aparición de Main (captura con `capture-window.ps1`). En paralelo: `pwsh scripts/measure-resources.ps1 -ProcessId <pid> -Seconds 60 -SampleMemory` durante el escenario, y otra vez 60 s en reposo. Pass: en los 3 arranques, todos los cuadros del alta de Main tienen `build` ≤ 16,0 y `total` ≤ 16,0 ms. La tabla por cuadro, las altas de Architect/Coder/Tester y los recursos (frente a F11: 922,6 MB y 1,67 %) quedan en la evidencia, informativos.
- AC37: Mismo aspecto final. Check: AC3 con `--fase fixese`, dos veces, más una corrida con `--stage all`, y una con `--stage all` y `LAUNCH` puesto temporalmente en 250. Pass: mismos `sha256` entre las dos corridas. `--stage all` + `LAUNCH` 250 da los 4 hashes de fixes-d (`b930ef16…`, `2c792e78…`, `82bc826a…`, `35f10fe0…`). Toda diferencia entre las corridas default y `--stage all` se explica (`frames=` y fase del último cuadro, como en AC26). `--fixture lod` da los hashes de fixes-c/d.
- AC38: Cadena muerta cerrada. Check: el `rg` de V-AC1 y el de referencias de AC24; `ls ui/src/debug.ts ui/src/scene/{tooltip,renderer,lighting,tweens}.ts; echo ls=$?`; `git diff --name-status $BASE_E..HEAD | grep -c '^D'`. Pass: `rg=1` sin salida, `refs=1`, `ls=0` y `0` borrados en fixes-e.
- AC39: V-AC6 en headless con margen. Check: `test:ambient f10d.relay-new,f10d.relay-existing,f10d.messenger,f10d.end` y `grep -c "ms <= 1450" scripts/test-ambient.mjs`. Pass:
  - El grep da `1`: el umbral del check sigue en 1.450.
  - `f10d.relay-new ok` con `llega a <ms>` ≤ 1.350, `despega a <ms>` menor que `puente completo a <ms>`, y `stats().relayTimes.fresh` a ≤20 ms del valor muestreado.
  - `relay-existing` en [1.100, 1.150].
  - `messenger` y `end` ok.
- AC40: V-AC6 en release. Check: corrida de AC36; línea F3 `relevos nuevos …` tras la primera delegación a Architect, Coder y Tester. Pass: los 3 valores son ≤ 1.450 ms (alta a pulso, misma definición que F11) y se anotan junto a la tabla de F11. `existentes` es informativo.

### Design decisions and trade-offs
1. **Presupuesto en bytes, no en tiempo.** `STAGE_BYTES` = 4 MiB por cuadro, con al menos una tarea por cuadro. Es determinista: con el reloj falso, `performance.now()` no avanza dentro de un cuadro, y los hashes no pueden depender de la máquina. Se ajusta con AC36: si un cuadro pasa de 16 ms, se baja a 2 MiB y se vuelve a medir.
2. **Subida por atributo con una geometría de paso.** Una sola `BufferGeometry` de paso en una `stageScene` propia, sin luces ni niebla, con un `MeshBasicMaterial` precompilado. Lleva `position` de la parte más un atributo, o `position` más el índice. Se dibuja con `drawRange(0,3)` en el tijeretazo 1×1. Así sube un buffer por tarea: el mayor de Main es `voxelSurface` near, ~3 MB. Se rechazaron:
   - Subir por geometría como `prime`: el sólido near de Main supera los 10 MB de una vez.
   - Solo `compile`: no sube buffers.
   - Dibujar la escena real en 1×1: los vértices de todas las islas se procesan igual.
   - Un worker con OffscreenCanvas: otro contexto, sin buffers compartidos.
   
   **La geometría de paso nunca se `dispose()`:** borraría los buffers compartidos. Al vaciar la cola se le quitan los atributos.
3. **Oculta hasta estar arriba; la obra no espera.** El grupo entra a la escena cuando su programa está listo (`compileAsync`) y todos los arrays de sus 3 niveles están subidos. El reloj de la obra, el puente y el pájaro siguen arrancando en `relay`. Lo oculto son los primeros cuadros de la subida, cuando la isla está 18 bloques abajo con el corte en el fondo. Se rechazó demorar la obra: ataría V-AC6 a la GPU.
4. **Precarga tras el arranque.** `finishBoot` encola con baja prioridad las 8 recetas. Main ya está, por `prime`. Las altas posteriores y los cambios de LOD no suben nada, y un alta queda en «compilar» (≤2 cuadros). Cuesta la VRAM de todos los niveles (`uploadedBytes`, informativo) y unos cuadros después del arranque. Se rechazó precargar todo de una vez en el arranque: una tarea larga.
5. **Texturas y programas en el arranque:** `initTexture` para `textures()` de las superficies y los `map`/`normalMap`/`emissiveMap` de `materials`. El `compileAsync` del grupo hace que un programa no cacheado no bloquee. Con `qa-stage=all` se usa `compile` síncrono para reproducir fixes-d.
6. **Relojes puros.** `worldClocks()` concentra la regla de «Mundo vivo» y se prueba en Node. Los faroles siguen el ambiente; el veredicto binario en release usa el subrecorte de agua.
7. **`LAUNCH` = 150.** Llega a ~1.284 ms en headless y ~1.320 en release: ~130 ms de margen. Despega con el puente en 6/33 (`ceil(33·150/860)`) y nunca lo pasa: el puente avanza a 1/860 por ms y el pájaro a 1/1100, con un adelanto máximo del pájaro de 41,7 ms (3,8 %) por el redondeo, frente al 17 % del puente.
8. **Medición en producción.** Un registro chico del último alta y de los últimos relevos alimenta F3 (release sin DEV), sin tocar `world-api.ts`.

### Risks and edge cases
- `dispose()` de la geometría de paso o de un `BufferGeometry` compartido borra buffers en uso. Regla del paso 8; `dispose()` de `islandMeshes` primero vacía la geometría de paso.
- `compileAsync` sin `KHR_parallel_shader_compile` (SwiftShader) resuelve por `setTimeout(10)`. Con el reloj falso eso pasa en el cuadro siguiente: es determinista.
- Las consultas de islas ocultas tienen que filtrarse todas: personaje, gotas, etiqueta, `work`, anillo de pulso y picking. AC33 lo verifica.
- Hashes: `LAUNCH` y los cuadros de la subida pueden correr el último cuadro asentado. AC37 lo separa por bisección. La lámina `--frames` de F10d (AC34 de F10) puede cambiar en el primer cuadro: no es un criterio común, se anota.
- El primer cuadro visible en release puede seguir caro por algo no cubierto (pasada de sombra, VAO). Por eso `adds.frames` desglosa `stage`, `build` y `submit`. Si AC36 falla con 2 MiB, se frena y se informa con ese desglose (regla de 2 ciclos).
- Pérdida de contexto: el conjunto `uploaded` queda viejo y la primera pasada sube en un cuadro, como hoy. Fuera de alcance.
- Archivos que se editan mientras corre una suite: no tocar nada durante `test:ambient` (handoff).

### Ordered steps
**fixes-e**
1. `cd ui && npm ci`. Anotar `BASE_E`. Medir el «antes» con `node scripts/measure-adds.mjs 3` y con la línea `buildMs` de F3 en el release (procedimiento de AC36).
2. `voxel-motion.ts`: `export function worldClocks(now: number, animated: boolean, prefs: { world: boolean; agents: boolean }): { phase: number; world: number; wind: number; live: boolean; agents: boolean }`.
   - `phase = animated ? quantize(now/1000) : 0`.
   - `live = animated && prefs.world`.
   - `world = live ? phase : 0`.
   - `wind = live ? WIND_AMPLITUDE : 0`.
   - `agents = animated && prefs.agents`.
   
   En `draw()`, reemplaza `t`, `worldLive`, `wind.value` y `worldPhase.value` por sus campos, sin cambio de resultado. DEV `stats().clocks = { phase, world, wind }`.
3. `test-scene.mjs`: el bundle suma `islandSurfaces` y `voxelMaterial`, `createVoxelSky`, `createLife`, `worldClocks`/`islandLift`/`quantize`/`WIND_AMPLITUDE` y, de three, `ShaderLib`, `Scene` y `BoxGeometry`.
   - `water.clock`: `now` ∈ {1000, 4321, 9999} con `world:false` da `world=0`, `wind=0`, `live=false`, `phase` distinto en cada `now` e `islandLift("main", phase, live) === 0`. Con `world:true`, `world === phase`. Con `animated:false`, todo en 0.
   - `water.surfaces`: `create(state, true|false).onBeforeCompile(stub)`, donde `stub = { uniforms:{}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader }`. Para líquidos `uniforms.voxelTime === flow`; para sólidos, `=== time`. En el GLSL de líquidos, los `uniform float` cuyo nombre contiene `ime` son solo `voxelTime`.
   - `water.sky`: `sky.mesh.material.uniforms.skyTime === flow`.
   - `water.life`: Main en el origen, `update(1,…,"near",false)` y `update(7.5,…,false)` dan `spray.count` 0 y el mismo `puffs.meanX`. Con `on=true`: `spray.count > 0` y `meanX` distinto.
4. `f10b.water-off`: `setMotionOverride({lift:0})` antes de las dos mitades. Con `world:false` se exige `stats().clocks.world === 0`; con `world:true`, `clocks.world > 0`. Mismo recorte; el mensaje suma `clocks` y `lift fija`. Después se corren las mutaciones de AC30 y se revierten.
5. `capture-window.ps1`: `-Compare <png>` carga la referencia (tamaño distinto → `throw`) y cuenta los píxeles con algún canal B, G o R distinto. Suma `changedPx` y `compare` al JSON, solo si se pide. `-DiffOut <png>` escribe la máscara (cambiado en blanco, el resto en gris al 25 %).
6. `voxel-surfaces.ts`: el objeto que devuelve `islandSurfaces` suma `textures(): Texture[]` → `[colors, normals]`.
7. `voxel-islands.ts`, partes puras, exportadas:
   - `STAGE_BYTES = 4 * 1024 * 1024`.
   - `type StageTask = { kind: "compile"; id: string } | { kind: "upload"; recipe: RecipeId; level: 0|1|2; part: 0|1; name: "position"|"normal"|"uv"|"voxelSurface"|"voxelOcclusion"|"index"; array: ArrayBufferView; bytes: number }`.
   - `stageTasks(recipe, uploaded: (a: ArrayBufferView) => boolean): StageTask[]`: niveles near→mid→far, sólido→líquido; en cada parte `position` primero y después el resto en el orden de `name`. Salta partes con `indices.length` 0 y arrays ya subidos.
   - `takeStage(queue, budget): StageTask[]`: saca tareas mientras la suma de `bytes` no pase `budget` (las `compile` y las ya subidas cuestan 0) y saca al menos una.
   - Check `stage.plan` en `test-scene.mjs`, para las 8 recetas:
     - cada array no vacío de los 3 niveles aparece una sola vez;
     - en cada parte, `position` va antes que el resto;
     - la suma de `bytes` es el total de los arrays;
     - vaciar la cola con `takeStage(…, STAGE_BYTES)` da tandas de ≤ `STAGE_BYTES` bytes o de una sola tarea;
     - con todos los arrays de Main marcados, Main da 0 tareas.
   - `stage.cost` imprime por receta los MB y los cuadros que necesita.
8. `islandMeshes`, parte con estado:
   - `uploaded = new WeakSet<ArrayBufferView>()`; `prime()` marca los arrays de Main.
   - `reconcile()` crea la instancia como hoy pero **no** hace `scene.add`. La encola como `{compile,id}` seguida de las subidas de su receta, delante de la precarga y sin repetir arrays. Quitar una isla borra su `compile`.
   - `prefetch(recipes)` encola las subidas al final.
   - `stage(budget, io: { render(scene: Scene): void; compile(group: Group): Promise<unknown> | null }): { tasks; bytes }`:
     - una `compile` llama `io.compile` una sola vez (`null` = listo);
     - una `upload` arma la geometría de paso (`position` + atributo, o `position` + `setIndex`), `setDrawRange(0,3)`, `io.render(stageScene)` y marca `uploaded`;
     - al final del paso, toda instancia con el programa listo y su receta subida va a `scene.add` y a `ready`;
     - con la cola vacía, la geometría de paso suelta sus atributos.
   - Se suman `ready(id)`, `pending()`, `stageStats()` → `{ pending, hidden: string[], uploadedBytes, last: { tasks, bytes } }` y el getter `stageScene`.
9. `index.ts`:
   - `withPixel(run)`: el guardado y restaurado de tijera y `shadowMap.needsUpdate` sale de `prepareGraphics` a esta función.
   - En el arranque, `renderer.compile(meshes.stageScene, camera)` junto a `precompile`.
   - `finishBoot`: `initTexture` (paso 5 del diseño) y `meshes.prefetch(recipes.values())`, salvo DEV `qa-prefetch=0` o `qa-stage=all`; después `schedule()`.
   - `draw()`: después de `cameraFrame`, `meshes.stage(qaStageAll ? Infinity : STAGE_BYTES, { render: (s) => withPixel(() => renderer.render(s, camera)), compile: (g) => qaStageAll ? (renderer.compile(g, camera, scene), null) : renderer.compileAsync(g, camera, scene) })`, antes de `renderer.info.reset()`.
   - `shown(id) = meshes.ready(id)`. `shownLevel(id) = shown(id) ? meshes.level(id) : "far"` va a `life.update` y `agents.update`, que ya saltan las islas far. `placeLabels`, el cubo `work` de `assemble`, el anillo de `pulsesUntil` y el doble clic saltan las islas `!shown`.
   - Con `meshes.pending() > 0` se pide `schedule()` inmediato aunque no haya animación (también con movimiento reducido), y `settled` exige `pending() === 0`.
10. Registro del alta: `setWorld` abre o extiende `currentAdd = { ids, frames: [] }`.
    - Cada `draw()` con `currentAdd` mide `stageMs`, `buildMs` (el primero suma `layoutMs`), `submitMs`, `totalMs`, `bytes`, `tasks` e `intervalMs`.
    - Se cierra en el primer cuadro en que todos los `ids` estaban `shown` antes de dibujar.
    - Sale en DEV `stats().adds[i] = { ids, layoutMs, buildMs, submitMs, totalMs, frames }`, con las métricas de primer nivel como máximo sobre los cuadros, y en producción como `lastAdd`.
    - Relevos: `relay()` guarda `created = performance.now()` en el `Relay` y `fresh = expanding`. Al llegar se calcula `performance.now() - created` en `relayTimes.fresh` o `existing` (últimos 3). `Diagnostics` suma `adds: lastAdd`, `relays: relayTimes` y `staging: stageStats()`.
11. `voxel-debug.ts`: campos opcionales en `LabelDiagnostics` y estas líneas:
    - `alta <ids> · <n> cuadros · build máx <x> · total máx <y> ms`
    - `cuadros total <t1> <t2> … ms`
    - `relevos nuevos <a> <b> <c> ms · existentes …`
    - `subida <MB> MB · pendiente <k>`
12. `LAUNCH = 150` y comentario nuevo (1.284/1.450, puente a 6/33).
13. `measure-adds.mjs`: una línea por cuadro con sangría bajo cada alta, y al final `MAIN frames max=<n> build max=<ms> total max=<ms>` y `ALL build max=<ms>`. `capture-web.mjs`: `--stage all` → `&qa-stage=all`, con sufijo `-stageall` en el nombre.
14. `test-ambient.mjs`: casos `fixes.stage` y `fixes.stage-reduced` (AC33, AC34). Muestras por cuadro con `samples(page, ms, 16, …)` sobre `staging`, `agents`, `spray.islands`, etiquetas, `cuts`, `pulses` y `routes`. En `f10d.relay-new`, el cruce con `relayTimes`; el umbral de 1.450 no se toca. Actualizar la cabecera.
15. Correr AC1–AC6 y AC27–AC40, el release al final. Evidencia § fixes-e (antes y después por cuadro, recortes, F3, recursos). Commit «fixes-e».

### Open questions and assumptions
- Supuesto: «ningún cuadro >16 ms» se mide como CPU del cuadro (`build` + `submit`). `interval` entre cuadros se informa porque incluye esperas de GPU.
- Supuesto: el veredicto del agua en release es el subrecorte sin faroles. Si Alejo quiere que «Mundo vivo» apagado también quiete faroles y ventanas, es un cambio de F10 (decisión 1): `time` de sólidos ← `worldPhase`, con 2 AC.
- Supuesto: precargar las 8 recetas es aceptable en VRAM (0029, se informa `uploadedBytes`).
- Si las coordenadas del recorte de F11 no quedaron registradas, se reconstruyen sobre la misma pose y se anotan.

### Memory
- Decisión a registrar al cerrar: «Cuando aparece una isla, su geometría sube a la GPU por tramos con presupuesto en bytes por cuadro (4 MiB) y la isla entra a la escena cuando todo está arriba. La obra no espera. Tras el arranque se precargan todas las recetas».
- Lección propuesta: en three r170, `geometry.dispose()` borra los buffers GL de todos sus atributos aunque otra geometría los comparta. Una geometría de paso para subir buffers nunca se dispone: se vacía. Fuente: planificación de fixes-e.
- Lección propuesta: un test de «quieto» con una mitad de control tiene que aislar la causa: con la isla flotando, la mitad encendida cambiaba igual aunque el agua estuviera congelada. Fuente: revisión de `f10b.water-off`.
