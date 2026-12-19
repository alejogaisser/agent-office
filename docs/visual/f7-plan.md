<!-- software-team plan -->
# F7 · Main como ciudadela flotante

Base `visual/f7` sobre F6 (`588f9d8`). Fase F7 de [plan-visual-islas.md](../plan-visual-islas.md), y solo esa.

## Handoff

### Goal
Main deja de ser «una casita sobre un plato de barro»: al hornear, un compositor arma con el kit de F6 una ciudadela que llena la planta de 96×80. Tiene terrazas escalonadas, palacio de arcadas, cúpula de cobre verde, chapiteles finos, jardines, cascadas largas, una roca satélite con columnata circular unida por un puente de piedra y un peñón con atalaya unido por un puente colgante de madera. Debajo, una panza profunda y despareja con goteos que se afinan, raíces y cortinas de musgo. Todo es determinista, tiene pruebas en Node y una lámina `f7-vs-ref1.png` para que el humano compare con la ref. 1.

### Context
- `docs/plan-visual-islas.md` (F7, D7, V-AC4), `docs/visual-target.md` (escala, silueta, paleta, chapiteles de 6:1 a 10:1, arcos de 5 o más), `docs/refs/README.md` y `docs/refs/ref1.png`…`ref4.png` (dirección, no material; en `.gitignore`).
- `docs/visual/f4-plan.md`, `f5-plan.md`, `f6-plan.md`, `f6-evidence.md`: generador, escala, kit y formato de evidencia.
- `docs/decisions/0026`, `0028` (solo cubos unitarios, AOI1 al compilar), `0004` (RAM), `docs/lessons-learned.md`.
- `scripts/bake-islands.mjs`: hoy Main sale de `generate(171)` (55×47×51) **escalada por vecino más cercano** a 96×80 **sin escalar la altura**. Por eso la panza tiene 24 de alto, las raíces de 1 celda pasan a prismas rectos de 2×2 (las «patas de mesa») y el borde es un plato.
- `ui/src/scene/baked/grid.mjs` + `grid.d.mts`: enum `material` (0–11), AOI1. El decodificador rechaza códigos `> material.water`. `measureGrid` trata limestone como terreno.
- `ui/src/scene/baked-island.ts`: `meshRoleIsland` mezcla la grilla con `makeIsland(id)` en y>0; tabla `kinds` de código a `VoxelKind`.
- `ui/src/scene/kit/kit.mjs`: piezas puras (`wall arch column buttress spire dome gableRoof timberFrame railing stairs`, `transform`, `compose`, `bounds`, `archOpening`, `spireRatio`).
- `ui/src/scene/voxel-layout.ts`: el reparto usa `hypot(halfX, halfZ)`; las rutas salen de los bloques con **y = 0** (`terraceStart/End` de `voxel-mesh.ts`).
- `ui/src/scene/voxel-mesh.ts` (`meshCoarse`: un bin de 4³ necesita ≥5 bloques), `voxel-islands.ts` (corte, tinte apagado, LOD), `index.ts` (`aim` y poses, `islandBounds`, etiqueta en `recipe.top`, pulso en `recipe.radius − 2`, `__aoScene.stats()`).
- `ui/src/scene/voxel-materials.ts`: `window` es la capa que se apaga; `mistWater/mistBlend/mistTail` desvanecen la cola de una cascada.
- `scripts/test-kit.mjs`, `scripts/test-world.mjs`: estilo `CHECK/FAIL` y empaquetado de TS con el esbuild de Vite. `scripts/capture-web.mjs`: poses deterministas.

### Constraints
- No tocar `ui/src/main.ts`, `ui/src/view-models.ts`, `ui/src/world-api.ts` ni `crates/`. No cambiar `.gitignore`; las referencias nunca entran a un commit ni a `docs/` versionado. La lámina queda en `target/`.
- Solo cubos unitarios, texturas existentes (V-AC1, V-AC2, 0028). Sin tipos nuevos en `palette`: alcanzan los que hay.
- Determinista: sin `Math.random`, sin reloj, con orden de iteración fijo. Semilla de Main **171**.
- Las otras 7 recetas y `test-1.rle` quedan **byte a byte** iguales, y `kit.mjs` no cambia (mismo `kit sha256` de F6). Los códigos 0–11 de AOI1 no cambian; los nuevos van al final.
- Las piezas del kit se usan como están. El compositor puede tener ayudantes propios (anillo, torre, arcada en serie, puente), hechos con piezas del kit o con discos.
- Lección de F6: nada unido solo por aristas. Cúpulas con cáscara de 26 vecinos (la del kit) y pendientes o catenarias con escalones de dos celdas, o con una celda de apoyo en cada bajada.
- RAM, CPU, triángulos, llamadas, ms y KB **se informan y no bloquean** (decisión del usuario del 2026-12-17, que se registra como 0029).
- El texto de código, comentarios y mensajes de error sigue el estilo del repo (comentarios en inglés o español como en el archivo, errores en español). Los errores del compositor empiezan con `citadel: `.

### Files to touch
- `scripts/citadel/terrain.mjs` (create): rocas de Main, del satélite y del peñón a tamaño nativo; panza, goteos, raíces, musgo y lianas.
- `scripts/citadel/compose.mjs` (create): `bakeMainIsland(seed)`, que compone la arquitectura con el kit sobre el terreno y devuelve `{ grid, features }`.
- `scripts/citadel/measure.mjs` (create): mediciones puras sobre `{ grid, features }`, que usan las pruebas y el resumen del horneado.
- `scripts/bake-islands.mjs` (modify): `observatorio` sale de `bakeMainIsland(171)` y deja de usar el escalado; imprime el resumen de Main.
- `ui/src/scene/baked/grid.mjs`, `grid.d.mts` (modify): códigos 12+, `materialKind`, `architecture`, `vegetation` y un decodificador que acepta hasta el último código.
- `ui/src/scene/baked/roles/observatorio.rle` (regenerate).
- `ui/src/scene/baked-island.ts` (modify): `kinds` sale de `materialKind`; las recetas de `bakedArchitecture` (`observatorio`) no se mezclan con `makeIsland`.
- `scripts/test-citadel.mjs` (create) y `ui/package.json` (modify: `"test:citadel": "node ../scripts/test-citadel.mjs"`).
- `ui/src/scene/index.ts` (modify, solo en el bloque DEV de `stats()`): `heights` y `mainScreen`.
- `scripts/capture-web.mjs` (modify): ` vac4=` y ` mainScreen=` en la línea de métricas.
- `scripts/compare-ref.mjs` (create): genera la lámina `target/qa-visual/<fase>-vs-ref<n>.png`.
- `docs/decisions/0029-presupuestos-ram-cpu-suspendidos.md` (create), `docs/lessons-learned.md` (modify), `docs/visual/f7-evidence.md` (create).

### Out of scope
- Islas por rol (F8): las otras 7 recetas conservan `makeIsland` y sus grillas. No borrar `makeIsland('observatorio')`.
- Atmósfera, niebla y luz (F9). Animación del agua, flotación y aves (F10).
- Cambios al kit, a `palette`, al mallador, al LOD, al reparto o a la cámara de producción.
- Cerrar lo que quedó abierto de F5 (RAM y 16 ms).

### Acceptance criteria
- AC1: `test:citadel` pasa. Check: `cd ui && npm run test:citadel; echo "exit=$?"`. Pass: `exit=0`, ninguna línea `FAIL` y presentes todas las líneas `CHECK <nombre> ok` de la tabla «Pruebas» (paso 6).
- AC2: arcadas en terrazas. Check: `npm run test:citadel | grep -E 'arches|terraces|pieces'`. Pass: `arches ok` (≥40 arcos colocados, todos con `archOpening` ≥5), `terraces ok` (≥3 niveles de piso con ≥200 columnas cada uno, separados por ≥4 bloques y unidos por escaleras transitables) y `pieces ok` (cada pieza colocada conserva ≥90 % de sus celdas con su material).
- AC3: cúpula de cobre. Check: `grep dome`. Pass: `dome ok`: una cúpula de radio ≥8 sobre un tambor con ventanas, ≥600 celdas de cobre, la celda de cobre más alta en y ≥36 y el centro a ≤12 del centro del palacio.
- AC4: satélite, columnata y puente. Check: `grep -E 'satellite|colonnade|bridge'`. Pass: `satellite ok` (sin las celdas de los puentes, la grilla tiene exactamente 3 componentes 6-conexas: Main, satélite y peñón; el hueco de aire entre Main y el satélite mide de 4 a 10), `colonnade ok` (≥8 columnas a radio R±1 del centro del satélite, todas apoyadas en su piso y unidas arriba por un anillo continuo) y `bridge.stone ok` (camino transitable desde la terraza y=0 de Main hasta el piso del satélite, con ≥4 celdas fuera de las dos rocas y un arco del kit debajo).
- AC5: rasgos de la ref. 2. Check: `grep -E 'spires|waterfalls|bridge.rope'`. Pass: `spires ok` (≥8 chapiteles con `spireRatio` entre 6 y 10, y el más alto con la punta en y ≥55), `waterfalls ok` (≥2 caídas de agua de ≥25 celdas que nacen en agua de una terraza con y ≥0 y terminan en `mistTail`) y `bridge.rope ok` (tablero de `oak` transitable entre Main y el peñón, con una comba de ≥2 bajo la recta entre sus extremos y cuerdas unidas al tablero por postes).
- AC6: panza orgánica, sin patas de mesa. Check: `grep -E 'drips|roots|legs|vines|moss|underside'`. Pass: `drips ok` (≥20 goteos; largos con mínimo ≤8 y máximo ≥28, ≥8 valores distintos y desvío estándar ≥5; cada uno con sección arriba ≥3× la de sus 3 celdas de punta), `roots ok` (≥16 raíces de 1 celda, de 8 a 24, con ≥2 desvíos laterales cada una), `legs ok` (0 prismas de 2×2 o más, iguales durante ≥8 niveles y aislados), `vines ok` (`measureGrid(...).vines.pct` ≥45), `moss ok` (≥30 % de las celdas expuestas de la franja y ∈ [−10, −1] son `moss`) y `underside ok` (fondo y ≤ −50 y ≥3 lóbulos con mínimo local propio).
- AC7: la ciudadela llena la planta. Check: `grep -E 'coverage|vegetation|floating'`. Pass: `coverage ok` (vista desde arriba, la arquitectura y el empedrado cubren del 45 al 80 % de las columnas de la roca de Main, y ≥30 % en cada cuadrante), `vegetation ok` (≥15 % de columnas con césped, musgo, hojas, pino o flores arriba) y `floating ok` (una sola componente 6-conexa con todas las celdas, y la poda de vegetación suelta ≤1 % de la vegetación, con 0 celdas podadas de arquitectura o terreno).
- AC8: V-AC4 en Node. Check: `grep vac4`. Pass: `CHECK vac4 ok` y la línea `vac4 main=<h> others=<max> ratio=<r>` con r ≥2,00, medida con `top − bottom + 1` de bloques reales (para las otras recetas, la grilla más `makeIsland` con y>0).
- AC9: V-AC4 en el render. Check: `node scripts/capture-web.mjs --fase f7 --pose hero,main-close`. Pass: `exit=0` y las dos líneas tienen ` vac4=` con un cociente ≥2,00.
- AC10: el horneado es determinista y está al día. Check: `node scripts/bake-islands.mjs --roles` dos veces, `sha256sum ui/src/scene/baked/roles/observatorio.rle` después de cada una y `node scripts/bake-islands.mjs --roles --check; echo "exit=$?"`. Pass: los dos hashes son iguales y `exit=0`. `test:citadel` imprime `citadel sha256=<hex>` igual en dos corridas.
- AC11: nada más cambia. Check: `git diff --stat 588f9d8 -- ui/src/scene/baked/roles/{estudio,taller,banco,radar,archivo,puesto,refugio}.rle ui/src/scene/baked/test-1.rle ui/src/scene/kit ui/src/main.ts ui/src/view-models.ts ui/src/world-api.ts crates .gitignore`, y `cd ui && npm run test:kit | grep '^kit sha256='`. Pass: ninguna salida del diff y `kit sha256=7e3c373c553a99419e0b43ad87068d39845ad047ed9eb8077eceee7e8f29c754`.
- AC12: typecheck, build y pruebas. Check: `cd ui && npm run typecheck && npm run build && npm run test:world && npm run test:chat && npm run test:kit && npm run test:citadel; echo "exit=$?"`. Pass: `exit=0`.
- AC13: las 4 poses y las vistas DEV siguen andando. Check: `node scripts/capture-web.mjs --fase f7`, `node scripts/capture-web.mjs --fase f7 --island-test 1`, `node scripts/capture-web.mjs --fase f7 --kit 1` y `node scripts/capture-web.mjs --fase f7 --fixture lod`. Pass: los cuatro dan `exit=0`; el primero y el último escriben `hero`, `overview`, `main-close` e `island-close`.
- AC14: las capturas son deterministas. Check: correr dos veces `node scripts/capture-web.mjs --fase f7 --pose main-close`. Pass: el mismo `sha256=`.
- AC15: encuadre. Check: la línea de `main-close` y la de `hero` de AC13. Pass: ` mainScreen=x0,y0,x1,y1` con los cuatro valores en [0, 1] en las dos poses, y `y1 − y0 ≥ 0,60` en `main-close`.
- AC16: estado de Main. Check: `npm run test:citadel | grep windows` y, en la corrida de AC13, `window.__aoScene.stats().cuts` de Main (la línea ` vac4=` usa los mismos datos). Pass: `windows ok` (≥60 celdas `window`, para que el apagado tenga qué cambiar). En `hero`, el corte de Main es ≥ `top` (aparición completa), y la etiqueta de Main es visible (`labels=` no baja respecto de `f6-hero`).
- AC17: la lámina de comparación. Check: `node scripts/compare-ref.mjs --fase f7 --ref 1 --pose main-close; echo "exit=$?"`. Pass: `exit=0`, existe `target/qa-visual/f7-vs-ref1.png` con la ref. 1 a la izquierda, la captura a la derecha, a la misma altura, con rótulos y la lista de los 6 rasgos; `git status --porcelain` no muestra ningún PNG.
- AC18: inspección humana de la lámina (la hace el ingeniero y la registra; el humano decide). Check: abrir `f7-vs-ref1.png` y `f7-hero.png`. Pass: se ven (a) el edificio de arcadas en terrazas, (b) la cúpula verde cobre, (c) la columnata circular sobre la roca satélite, (d) el puente que las une, (e) vegetación colgante y (f) goteos de largo y ancho variados, sin patas de mesa. También: los chapiteles no quedan cortados, la etiqueta no tapa la cúpula y en `overview` con `--fixture lod` Main conserva la cúpula y los chapiteles principales en el nivel medio. Se registra en `docs/visual/f7-evidence.md`, con 5 líneas como máximo sobre en qué se parece y en qué no a la ref. 1.
- AC19 (borde): una grilla de Main adulterada se detecta. Check: `cp ui/src/scene/baked/roles/observatorio.rle /tmp/obs.rle && printf '\xff' | dd of=ui/src/scene/baked/roles/observatorio.rle bs=1 seek=40 conv=notrunc && node scripts/bake-islands.mjs --roles --check; echo "exit=$?"; cp /tmp/obs.rle ui/src/scene/baked/roles/observatorio.rle && node scripts/bake-islands.mjs --roles --check; echo "exit=$?"`. Pass: primero `exit=1` con `Grilla ausente o desactualizada: …observatorio.rle`, y después `exit=0`.
- AC20 (borde): entradas inválidas. Check: `npm run test:citadel | grep errors`, `node scripts/compare-ref.mjs --fase f7 --ref 9; echo $?` y `node scripts/compare-ref.mjs --fase f99 --ref 1; echo $?` (sin la captura `f99-main-close.png`). Pass: `CHECK errors ok` (`bakeMainIsland(0)`, `bakeMainIsland(1.5)` y `bakeMainIsland(2**32)` lanzan `citadel: seed …`; `decodeGrid` rechaza un código igual a `materialKind.length` con «Tramo RLE inválido»), y los dos comandos imprimen `2` sin abrir el navegador, con un mensaje que nombra el archivo que falta.
- AC21: memoria. Check: `head -5 docs/decisions/0029-presupuestos-ram-cpu-suspendidos.md` y `tail -3 docs/lessons-learned.md`. Pass: el registro tiene el texto del paso 11, y las dos lecciones del paso 11 están al final, con el formato `- 2026-12-17: … Source: ….`

## Design decisions and trade-offs

1. **La ciudadela se compone al hornear y se guarda en la grilla de Main.** Sigue D7: el worker no compone nada, solo malla. Lo descarté: componer en el worker con el kit. Duplicaría el costo en cada arranque y dejaría a Main sin las pruebas de grilla (cobertura, conectividad, goteos).
2. **El satélite y el peñón son parte de la grilla de Main, dentro de los 96×80.** Con una receta hay una malla, un corte, un tinte, un LOD, una sombra y una etiqueta. `halfX/halfZ` no cambian, así que el reparto, las rutas y el anillo del pulso (`radius − 2`) quedan donde están. Una isla aparte pediría un `RecipeId` y un `IslandModel` que vienen del mundo (`view-models.ts` y `world-api.ts`, prohibidos), o un caso especial en `index.ts` con su propio corte y LOD, y su propia etiqueta oculta. El costo: el satélite no flota por separado. Si F10 lo pide, se separa ahí. También descarté agrandar la grilla para que la roca de Main conserve los 96×80 completos: correría todas las islas y el pulso quedaría en el aire.
3. **Terreno de Main a tamaño nativo, sin escalar.** Las patas de mesa vienen del escalado. `terrain.mjs` genera las tres rocas con su propio ruido (copia de `hash`/`noise` de `bake-islands.mjs`, unas 12 líneas). Así no se toca `generate()` y las otras 7 recetas siguen idénticas (AC11). Lo descarté: refactorizar `generate()` con parámetros, porque cualquier cambio de orden mueve bytes de las otras grillas.
4. **Códigos de arquitectura separados de los de terreno**, aunque se pinten igual (`ashlar` se ve como `limestone`). `measureGrid` y las pruebas distinguen la piedra de la roca de la de los muros, y la cobertura se mide sin heurísticas. Una sola tabla `materialKind` (código → `VoxelKind`) en `grid.mjs`, usada por el horneado, el worker y las pruebas.
5. **Composición de frente a la cámara.** La pose general mira desde +x+z (`OVERVIEW_DIRECTION`): el frente es +x+z, la izquierda de pantalla es −x+z y la derecha es +x−z. Lo alto (palacio, cúpula, torres) va atrás del centro, y las terrazas bajan hacia la cámara, como en la ref. 1. El satélite va a la izquierda (esquina −x+z) y el peñón a la derecha (esquina +x−z), y la diagonal larga de la roca queda hacia la cámara.
6. **Ningún bloque nuevo en y = 0 fuera de la roca de Main** (salvo la primera celda de cada puente). Las rutas salen de los bloques con y = 0. El satélite (piso en y = −5) y el peñón (y = −2) quedan más abajo, y los puentes bajan.
7. **Poda solo de vegetación.** Una pasada final borra las hojas y lianas que no tocan la componente principal. La arquitectura o el terreno suelto es un error de composición que la prueba tiene que ver, no tapar.
8. **Medición en el render por `stats()`.** `heights` y `mainScreen` van solo al bloque DEV de `index.ts`, así V-AC4 y el encuadre salen de lo que se dibuja de verdad, no de una copia. La lámina se arma con Playwright, que ya existe; no se agregan dependencias de imágenes.

## Risks and edge cases
- Muchos bloques más en Main: sube el tiempo del worker, `hitIsland` (recorre bloques) y el RLE (que puede pasar de 150 KB). Se informa y no bloquea (0029). Mantener huecos los interiores de los edificios: solo cáscaras.
- `meshCoarse` en paso 4 descarta bins con menos de 5 bloques: las agujas de radio 1 desaparecen de lejos. Los chapiteles principales van con radio ≥2 (AC18 lo revisa en `overview`).
- Catenarias, puentes en bajada y goteos con desvío pueden quedar unidos por aristas: siempre agregar la celda de apoyo (lección de F6). `floating` lo atrapa.
- Las cascadas a la vista desde `hero` pueden tapar el satélite: ubicarlas en el frente derecho y en el fondo izquierdo.
- La etiqueta va en `recipe.top + clearance`, sobre la aguja central: si tapa la cúpula, el remedio es bajar la aguja, no tocar las etiquetas.
- Un punto suelto en el ruido puede dejar la roca del satélite a menos de 4 del borde: la mordida alrededor del satélite (paso 2) garantiza el hueco y `satellite` lo prueba.

## Ordered steps

1. **`grid.mjs` / `grid.d.mts`.** Sumar, después de `water: 11`: `ashlar 12, smoothstone 13, chiseled 14, cobble 15, cracked 16, mossy 17, copper 18, oak 19, gold 20, glazed 21, window 22, wire 23, lantern 24, plaster 25, roof 26, pine 27, cherry 28, mistWater 29, mistBlend 30, mistTail 31, foam 32, slatework 33, shalework 34`. Exportar `materialKind` (arreglo congelado, índice = código: `[null,"slate","shale","earth","grass","moss","limestone","earth","leaves","oak","leaves","water","limestone","smoothstone",…,"slate","shale"]`), `architecture` (Set 12–26, 33, 34) y `vegetation` (Set grass, moss, vine, leaves, pine, cherry). En `decodeGrid`, el rechazo pasa a `value >= materialKind.length`. Tipos en `.d.mts`: `materialKind: readonly (string | null)[]`.
2. **`scripts/citadel/terrain.mjs`.** `export function mainTerrain(seed)` devuelve `{ grid, masks, features }`. Grilla con `minX −48, width 96, minZ −40, depth 80, minY −64`, de alto suficiente hasta la punta más alta + 2.
   - Máscaras: `main` es una superelipse `|x/46|^2.6 + |z/39|^2.6 ≤ 1 ± 6 %` de ruido costero, menos una mordida de radio 14 alrededor del satélite `S = (−40, 31)` y otra de radio 11 alrededor del peñón `P = (41, −33)`. `satellite` es un disco con ruido de radio 7 en S. `pinnacle` es uno de radio 5 en P. Recortar todo a la grilla.
   - Superficie: la roca de Main con tope en y = 0, el satélite en y = −5 y el peñón en y = −2.
   - Panza: profundidad `6 + 44·(1−r)^0.7 + 8·noise(escala 9)`, más 3 o 4 lóbulos gaussianos de +10 a +18 en puntos con semilla (r < 0,6). Fondo de Main ≤ −50. Satélite hasta unos −30 y peñón como aguja hasta unos −36. Estratos como en F4 (slate/shale/limestone y earth en las 2 de arriba).
   - Goteos (≥20 en Main y ≥4 en cada roca chica): orígenes con separación mínima de 6 en la cara inferior; largo `6 + floor(hash²·26)`; radio de arranque 1 a 3 según el largo y sección `disk(round(R0·(1−t)^0.8))`. Desvío lateral de ±1 cada 4 celdas, con una celda de solape para seguir 6-conexo. Material: los estratos, después `earth` y en la punta 1 a 3 de `root` o `moss`.
   - Raíces: ≥16 raíces de 1 celda, de 8 a 24, cerca del borde (r de 0,6 a 1), con un desvío cada 3 celdas y apoyo en cada desvío.
   - Musgo: el 35 % de las celdas expuestas de la franja y ∈ [−10, −1] pasan a `moss`, por ruido coherente.
   - Lianas: desde el borde, `vine` de 3 a 22, agrupadas por ruido, en ≥45 % de las columnas del borde. Hiedra de 2 a 6 en los bordes de las rocas chicas.
   - `features.drips`, `.roots` y `.lobes` guardan origen, largo y sección por nivel.
3. **`scripts/citadel/compose.mjs`.** `export function bakeMainIsland(seed)` valida que la semilla sea un entero entre 1 y 2³²−1 (`citadel: seed …`), llama a `mainTerrain` y coloca cada pieza con `place(piece, at, { allowOverlap })`, que traduce `kind → código` (los `limestone/slate/shale` del kit van a `ashlar/slatework/shalework`) y anota `features.pieces.push({ name, origin, cells, codes })`. Zonas, con el centro del palacio en `C = (−4, −6)`:

   | Zona | Contenido |
   | --- | --- |
   | T0, borde (y = 0) | Césped y musgo, caminos de `cobble`/`smoothstone`, parapeto `wall` de alto 2 con almenas en ≥35 % del borde, faroles cada unas 8 celdas, árboles redondos y pinos, canteros de `cherry`. |
   | T1 (tope y = 4) | Máscara de Main con un retiro de 7: muro de contención con `buttress` cada 7 y relleno de tierra con césped o empedrado arriba. Dos escalinatas `stairs` de ancho 5 en los ejes +z y +x por C. Jardín delantero con fuente y canal que alimenta 2 cascadas (frente derecho y fondo izquierdo) de 30 a 45 celdas, de ancho 2 a 3, con las 3 últimas en `mistWater → mistBlend → mistTail`. |
   | Palacio A (y 4–14) | Caja de 44×36 en C. Loggia: fachada de `arch` span 5 en serie (pilares compartidos) en las 4 caras, y a 2 celdas hacia adentro un muro con `window` en vanos alternos. Azotea en y = 14 con parapeto almenado. |
   | Palacio B (y 14–24) | Caja de 30×24 en C, con arcos span 5 rellenos de `glazed` y `buttress` entre arcos. |
   | Cúpula | Tambor: anillo de radio 9, 5 hileras desde y = 24, con `window` cada 3 celdas. `dome` de radio 9 (cobre). Linterna: 6 columnas de radio 0 y alto 5 a radio 2, una `dome` de radio 2 y un `spire` de radio 1, alto 12 y punta de oro (sin exigencia de 6:1, es remate). |
   | Torres | 4 torres de 6×6 en las esquinas de A, de y = 4 a 30, con ranuras `window`, y `spire` de radio 2 y alto 30 (6:1). 4 pináculos `spire` de radio 1 y alto 18 en las esquinas de B. |
   | Galerías | Hacia el satélite y hacia el peñón: galería de `arch` span 7, alto 6, profundidad 5, con azotea y `railing`. Termina en una torre-portal en la cabecera de cada puente. |
   | Fondo (−x−z) | Bastión con un jardín circular: anillo de pinos y fuente (guiño a la ref. 3). |
   | Satélite | Piso de `smoothstone` con dibujo de `chiseled`. 10 `column` de radio 0 y alto 9 a radio 5, cada 36°. Anillo superior: `disk(6) − disk(4)`, 2 hileras, con parches de `mossy`. Farol central. |
   | Puente de piedra | De la cabecera (y = 0) al piso del satélite (y = −4): tablero de ancho 3 con bajadas de un escalón por celda como máximo, `railing` a los dos lados y un `arch` span 5 a 7 debajo, apoyado en las dos rocas. |
   | Peñón y puente colgante | Atalaya de 5×5 y alto 16, con `spire` de radio 1 y alto 20. Tablero de `oak` de ancho 2: `y(t) = lerp(y0, y1, t) − 3·4t(1−t)`, redondeado, con una celda de apoyo en cada bajada. Postes de `oak` cada 3 y cuerda de `wire` a +2 del tablero, con la misma regla. |
   | Desgaste | El 8 % de los muros de `ashlar` a menos de 3 del suelo de su terraza pasa a `mossy` o `cracked`, por ruido. Hiedra (`vine`) de 2 a 6 colgando de la azotea de A y del muro de T1. |

   Al final: poda de vegetación (decisión 7), y `features` con `pieces`, `terraces`, `waterfalls`, `bridges` (corredores y extremos), `colonnade` (centro, radio y columnas), `dome` y `pruned`.
4. **`scripts/citadel/measure.mjs`.** Funciones puras sobre `{ grid, features }`: `components(grid, exclude?)`, `walkPath(grid, from, to)` (celda de aire con sólido debajo y aire arriba; pasos en 4 vecinos con |dy| ≤1), `coverage`, `legs` (detector de prismas: un cuadrado de 2×2 ocupado con sus 12 vecinos de anillo vacíos, igual durante ≥8 niveles seguidos), `dripStats`, `waterfalls`, `spires`, `heights` y `summary()`. Esta última es la línea JSON que imprime el horneado.
5. **`bake-islands.mjs`.** En el bucle de `--roles`, si `role === "observatorio"`, usar `bakeMainIsland(roleSeed).grid` y no generar ni escalar nada. Sacar `observatorio` del arreglo de escalado, sin tocar el orden de las demás. Imprimir `JSON.stringify({ role, width, depth, bytes, ...summary })`. `writeGrid` y `--check` quedan igual.
6. **`scripts/test-citadel.mjs`.** Importa `compose.mjs` y `measure.mjs`, y empaqueta `ui/src/scene/voxel-recipes.ts` con el esbuild de Vite, como `test-world.mjs`, para V-AC4. Hornea una vez y compara contra `observatorio.rle` (`baked.matches`). Pruebas (todas `CHECK <nombre> ok`): `errors`, `kinds` (cada `materialKind` no nulo está en `palette`), `baked.matches`, `terraces`, `arches`, `pieces`, `dome`, `windows`, `satellite`, `colonnade`, `bridge.stone`, `bridge.rope`, `spires`, `waterfalls`, `drips`, `roots`, `legs`, `vines`, `moss`, `underside`, `coverage`, `vegetation`, `floating`, `y0` (≤12 bloques con y = 0 fuera de la máscara de Main) y `vac4`, con los umbrales de AC2 a AC8. Imprime `vac4 main=… others=… ratio=…` y `citadel sha256=<hex>` de los bytes RLE. Sale con 1 si algo falla.
7. **`baked-island.ts`.** `kinds` se reemplaza por `materialKind[value] as VoxelKind` (el chequeo vive en `kinds`). `const bakedArchitecture: ReadonlySet<RecipeId> = new Set(["observatorio"])`. En `meshRoleIsland`, si el id está en el conjunto, usar solo `blocksOf(grid)`. `footprint` queda en `[grid.width, grid.depth]`.
8. **`index.ts` (bloque DEV de `stats()`).** `heights: [...islands].map(([id, i]) => ({ id, recipeId: i.recipe.id, height: i.recipe.top - i.recipe.bottom }))` y `mainScreen`: proyectar las 8 esquinas de `islandBox(main)` con `camera`, pasar a [0, 1] (y hacia abajo) y redondear a 3 decimales.
9. **`capture-web.mjs`.** Si hay `s.heights`: ` vac4=<main>/<maxOtro>=<r con 2 decimales>`, donde Main es el `recipeId` `observatorio`. Con una sola isla, omitirlo. Si hay `s.mainScreen`: ` mainScreen=x0,y0,x1,y1`. Si después de mirar las capturas `main-close` necesita otro rumbo para que el satélite no quede detrás de las torres, se permite en `aim()` solo para `pose === "main-close"` (DEV) una vista `(0.62, 0.55, 1)` normalizada. Registrar el cambio en la evidencia.
10. **`scripts/compare-ref.mjs`.** Argumentos `--fase f<n>` (obligatorio), `--ref 1..4` (por defecto 1) y `--pose` (por defecto `main-close`). Valida todo y que existan `docs/refs/ref<n>.png` y `target/qa-visual/<fase>-<pose>.png` **antes** de abrir el navegador: si falla, código 2 y el archivo en el mensaje. Con Playwright (resuelto como en `capture-web.mjs`), `setContent` de una página de 1600×900 con las dos imágenes en data URL, a 640 px de alto, con rótulos «ref. <n> (dirección, no material)» y «<fase> · <pose>», y la lista «arcadas en terrazas · cúpula cobre · columnata en roca satélite · puente · vegetación colgante · goteos» con casillas vacías. Guarda `target/qa-visual/<fase>-vs-ref<n>.png` e imprime la ruta y `sha256=`.
11. **Memoria (texto exacto).** Crear `docs/decisions/0029-presupuestos-ram-cpu-suspendidos.md`:
    ```markdown
    # 0029. Presupuestos de RAM y CPU suspendidos en las fases visuales
    - Date: 2026-12-17
    - Status: accepted
    - Decision: durante las fases visuales (F5 a F10 de `docs/plan-visual-islas.md`) los límites numéricos de V-AC12 (`privateMB`, CPU, ms por alta, ms de mallado, triángulos, llamadas, KB de grilla) y el presupuesto de RAM de la decisión 0004 no bloquean ninguna fase. Cada fase los mide y los informa en su evidencia.
    - Reason: decisión de Alejo del 2026-12-17: los límites estaban recortando la calidad visual. Se vuelven a evaluar al terminar la fase visual. No reemplaza 0004: la suspende mientras dure la fase visual.
    ```
    Agregar al final de `docs/lessons-learned.md`:
    - `- 2026-12-17: In a voxel kit, single-cell shells and one-cell stepped slopes touch only at edges and fail the 6-neighbour no-floating-blocks check, so domes use 26-neighbour shells and roofs or slopes use two-cell steps (or a support cell at each drop). Source: F6, where the 6-neighbour and two-radius dome rules left loose cells at r = 3, 5, 6 and 8 and a one-cell gable roof was edge-connected only.`
    - `- 2026-12-17: Scaling a small baked island to a larger footprint by nearest neighbour (without scaling height) turns 1-cell roots into straight 2×2 prisms and leaves a flat, shallow underside, so large islands must be generated at native size. Source: F7 planning, where Main's 96×80 plate read as "a house on a mud plate" with "table legs".`
12. **Verificar y registrar.** Correr de AC1 a AC21. En `docs/visual/f7-evidence.md`, con el formato de `f6-evidence.md`, registrar: la tabla AC → resultado, el resumen JSON de Main del horneado, los hashes, `tris`/`mainTris`/`workerMs`/`calls`/bytes del RLE, y el tiempo del horneado (informados, 0029), V-AC4 en Node y en el render, la inspección de AC18 y los desvíos. Commit en `visual/f7`, sin PNG.

## Open questions and assumptions
- Supongo que «Main 96×80 de planta» es la caja de la grilla, con el satélite y el peñón adentro, y no la roca de Main sola (decisión 2). Si Alejo quiere la roca entera en 96×80, se agranda la grilla y se acepta que el resto del archipiélago se corra.
- Supongo que 0029 suspende todos los límites numéricos de V-AC12, no solo RAM y CPU, porque el usuario dijo «implementá y no te fijes si se pasa».
- El peñón con puente colgante es mi lectura de la ref. 2 («donde encajen»). Si recarga la composición en AC18, se puede quitar sin tocar los AC1 a AC4. En ese caso, `bridge.rope` y el componente 3 de `satellite` pasan a estar sobre el satélite.
- AC18 es juicio humano: el ingeniero registra lo que ve y Alejo decide si F7 pasa.

## Memory
- Decisión a registrar (paso 11, la escribe el ingeniero): 0029, presupuestos de RAM y CPU suspendidos en las fases visuales.
- Lecciones (paso 11): conectividad de cáscaras y pendientes del kit (F6), y escalado por vecino más cercano → patas de mesa (F7).
