<!-- software-team plan -->
# F6 · Kit arquitectónico

Base `visual/f6` sobre `origin/visual/f5` (`82be7a7`). Fase F6 de [plan-visual-islas.md](../plan-visual-islas.md), y solo esa.

## Handoff

### Goal
Un kit de 10 piezas arquitectónicas voxel (muro, arco, columna, contrafuerte, chapitel, cúpula, techo a dos aguas, entramado, baranda y escalera) como funciones puras y deterministas que F7 y F8 van a poder usar al hornear. Cada pieza tiene pruebas en Node (`npm run test:kit`), y hay una vista de catálogo DEV `/?kit=1` que se puede capturar de forma determinista con `capture-web.mjs --kit 1`.

### Context
- `docs/plan-visual-islas.md` (F6, D7, D10): alcance y criterio de la fase: arcos de 5 bloques o más y chapiteles de 6:1 o más.
- `docs/visual-target.md`: paleta (piedra clara `#b8b8b0`, piedra oscura `#7d7f80`, techos `#3b3f4a`, cobre verde) y meta "chapiteles 6:1 a 10:1, arcos ≥5".
- `docs/decisions/0026-voxel-islands-visual.md` y `0028-islas-grandes-camara-libre.md`: solo cubos unitarios, texturas propias de 16×16, sin geometrías curvas.
- `docs/visual/f4-plan.md`, `f5-plan.md`: patrón del visor DEV (`?island=test`), del horneado y de las capturas. F5 quedó abierto por RAM y por 16,6 ms; el usuario decidió el 2026-12-17 ignorar los límites de RAM y CPU (V-AC12) por ahora.
- `ui/src/scene/baked/grid.mjs` + `grid.d.mts`: precedente de un módulo `.mjs` con tipos `.d.mts` que importan a la vez el script de horneado en Node y Vite.
- `scripts/bake-islands.mjs`: el consumidor futuro (F7/F8) que corre con `node` pelado en `prebuild`.
- `ui/src/scene/baked-island.ts`, `voxel-mesh.ts` (`meshRecipeData`), `voxel-recipes.ts` (`Block`, `recipeFromBlocks`): de bloques con `kind: VoxelKind` a la malla del worker.
- `ui/src/scene/voxel-mesh.worker.ts`: hoy carga la isla de prueba con `import()` solo en DEV; el catálogo usa el mismo camino.
- `ui/src/scene/index.ts:175-183, 388, 1194, 1257, 1273, 1282-1300`: `previewSeed`, el margen de la etiqueta, el error visible, la petición al worker y `__aoScene.stats()`.
- `ui/src/scene/voxel-materials.ts`: `palette`, `voxelKinds` (el orden define la capa y la semilla de cada textura), `texel()`.
- `ui/src/scene/TEXTURES.md`: registro de texturas originales (V-AC2).
- `ui/vite.config.ts`, `ui/src/dev/island-preview.ts`, `ui/island-preview.html`: ruta DEV `/?island=test` hacia el visor.
- `scripts/capture-web.mjs`: capturas deterministas (reloj falso de Playwright).
- `scripts/test-world.mjs`: estilo de las pruebas `CHECK <nombre> ok` / `FAIL <nombre>: <motivo>`, salida 1 si algo falla.
- `scripts/check-tokens.mjs`: hoy da `STYLE fail` por un problema que ya existía (`ui/src/scene/voxel-materials.ts:25 banned color`).

### Constraints
- No tocar `ui/src/main.ts`, `ui/src/view-models.ts`, `ui/src/world-api.ts` ni `crates/`.
- Solo cubos unitarios: el kit emite bloques enteros, sin `size` ni `shade`. Sin geometrías curvas ni `EffectComposer` (V-AC1).
- Texturas nuevas: originales, procedurales, de 16×16, documentadas en `TEXTURES.md`, sin material de terceros (V-AC2). Saturación HSV ≤0,65 en los colores nuevos y ningún color prohibido por `check-tokens.mjs`.
- Los tipos nuevos de `palette` se agregan **al final**, después de `cloud`, para que los tipos que ya existen conserven su índice, su capa y su semilla.
- El kit es determinista, sin `Math.random` ni reloj: los mismos parámetros dan los mismos bloques, en el mismo orden.
- El catálogo y su ruta son solo DEV (`import.meta.env.DEV` o páginas fuera del build), como `?island=test`.
- Toda regla CSS va en un archivo `.css` y usa solo `var(--…)` existentes. Nada de `createElement("style")`, colores hex ni `rgb()` en el CSS (lessons-learned 2026-12-11).
- RAM y CPU no limitan el diseño (decisión del usuario del 2026-12-17). Igual se informan `tris`, `calls` y `workerMs`.
- Las piezas validan sus parámetros y fallan con un `Error` cuyo mensaje empieza con `kit.<pieza>: <parámetro>`.

### Files to touch
- `ui/src/scene/kit/kit.mjs` (create): las 10 piezas, `transform`, `compose`, `bounds`, `archOpening`, `spireRatio`, `kitKinds` y `kitPieceNames`.
- `ui/src/scene/kit/kit.d.mts` (create): tipos públicos del kit, que importan solo el tipo `VoxelKind`.
- `scripts/test-kit.mjs` (create): pruebas en Node con `CHECK`/`FAIL`.
- `ui/package.json` (modify): script `"test:kit": "node ../scripts/test-kit.mjs"`.
- `ui/src/scene/voxel-materials.ts` (modify): tipos `plaster` y `roof` al final de `palette`, textura nueva para ellos y textura propia para `copper` (paneles con juntas alzadas).
- `ui/src/scene/TEXTURES.md` (modify): descripción de `plaster`, `roof` y el `copper` nuevo.
- `ui/src/dev/kit-catalog.ts` (create, solo DEV): arma el catálogo, lo malla y mide sus métricas.
- `ui/src/dev/kit-preview.css` (create, solo DEV): estilos de la leyenda del catálogo.
- `ui/src/dev/island-preview.ts` (modify): modelo y leyenda para `?kit=1`.
- `ui/vite.config.ts` (modify): `/?kit=1` sirve `island-preview.html`.
- `ui/src/scene/voxel-mesh.worker.ts` (modify): `previewKit` en `MeshRequest` y `kitMetrics` en `MeshBatch`.
- `ui/src/scene/index.ts` (modify): leer `kit=1`, tratarlo como vista previa y exponer `kit` en `__aoScene.stats()`.
- `scripts/capture-web.mjs` (modify): opción `--kit 1`.
- `docs/visual/f6-evidence.md` (create): evidencia de la fase, con el mismo formato de tabla que la de F4 y F5.

### Out of scope
- Usar el kit en Main (F7) o en las islas por rol (F8), y cambiar `makeIsland()` o las recetas actuales.
- Ampliar el enum `material` de `grid.mjs` o el formato AOI1 para los tipos del kit (F7).
- Arbotantes, rosetones, piezas en diagonal o rotaciones que no sean múltiplos de 90°.
- Atmósfera, cielo y niebla (F9), y animación (F10).
- Cumplir los límites de RAM y CPU de V-AC12 y cerrar lo que F5 dejó abierto.

### Acceptance criteria
- AC1: `test:kit` pasa con pruebas por pieza. Check: `cd ui && npm run test:kit; echo "exit=$?"`. Pass: `exit=0`, ninguna línea `FAIL`, y para cada una de las 10 piezas (`wall arch column buttress spire dome gableRoof timberFrame railing stairs`) hay líneas `CHECK <pieza>.count ok`, `CHECK <pieza>.bounds ok`, `CHECK <pieza>.symmetry ok`, `CHECK <pieza>.rotation ok` y `CHECK <pieza>.connected ok` (50 o más líneas `CHECK`).
- AC2: la cantidad de bloques coincide exactamente con la tabla "Cantidades exactas" de este plan, en todas sus filas. Check: `npm run test:kit | grep '\.count'`. Pass: las 10 líneas dicen `ok`, y cada una cubre todas las filas de su pieza.
- AC3: los arcos dejan un hueco de 5 bloques o más. Check: `npm run test:kit | grep -E 'arch\.opening|catalog\.arches'`. Pass: `CHECK arch.opening ok` (`archOpening` vale 5 para `span:5` y 7 para `span:7`, y la columna central queda vacía desde y=0 hasta el vértice) y `CHECK catalog.arches ok` (todos los arcos del catálogo dan 5 o más).
- AC4: los chapiteles miden 6:1 o más. Check: `npm run test:kit | grep -E 'spire\.ratio|catalog\.spires'`. Pass: `spireRatio` vale 6 para `{radius:2,height:30}` y 7 para `{radius:3,height:49}`, y `CHECK catalog.spires ok` (todos los chapiteles del catálogo dan 6 o más).
- AC5: el kit es determinista. Check: correr dos veces `npm run test:kit | grep '^kit sha256='`. Pass: las dos corridas imprimen el mismo hash, que es el SHA-256 del JSON de los bloques de todas las piezas con sus parámetros por defecto y con los del catálogo.
- AC6 (borde): los parámetros inválidos fallan con un error claro. Check: `npm run test:kit | grep errors`. Pass: `CHECK errors ok`. Cada caso de la tabla "Casos de error" lanza un `Error` cuyo mensaje empieza con `kit.<pieza>: <parámetro>`, y ninguno devuelve bloques.
- AC7: los tipos del kit existen en el render. Check: `npm run test:kit | grep -E 'kinds|palette'` y `cd ui && npx tsc --noEmit`. Pass: `CHECK kinds.exist ok` (todo `kitKinds` está en `palette` de `voxel-materials.ts`), `CHECK palette.order ok` (las claves que ya existían conservan su orden y `plaster` y `roof` van después de `cloud`), `CHECK palette.saturation ok` (S ≤0,65 en los 8 colores nuevos) y tsc sin errores (`kit-catalog.ts` asigna `kitKinds` a `readonly VoxelKind[]`).
- AC8: la captura del catálogo existe y muestra lo pedido. Check: `node scripts/capture-web.mjs --fase f6 --kit 1; echo "exit=$?"`. Pass: `exit=0`, existe `target/qa-visual/f6-kit-hero.png`, y la línea de salida tiene `islands=1`, `exhibits=11`, `arches=` con todos los valores ≥5 y `spires=` con todos los valores ≥6.
- AC9: la captura del catálogo es determinista. Check: correr dos veces el comando de AC8 y comparar `sha256=`. Pass: los dos hashes son iguales.
- AC10: el catálogo se ve bien. Check: abrir `target/qa-visual/f6-kit-hero.png`. Pass: (a) se ven las 11 exhibiciones y ninguna de la fila de adelante tapa más de la mitad de una de atrás, (b) se ve cielo a través de los huecos de los arcos que no tienen relleno, (c) las puntas de los chapiteles quedan dentro del cuadro, (d) la leyenda lista las 11 en el orden en que aparecen, de izquierda a derecha y por fila, (e) las texturas de `plaster`, `roof` y `copper` se distinguen de la piedra. El ingeniero lo registra en `docs/visual/f6-evidence.md`.
- AC11: las capturas de siempre siguen andando. Check: `node scripts/capture-web.mjs --fase f6; echo "exit=$?"` y `node scripts/capture-web.mjs --fase f6 --island-test 1; echo "exit=$?"`. Pass: los dos dan `exit=0`, el primero escribe las 4 poses (`hero`, `overview`, `main-close`, `island-close`) y el segundo `f6-test-hero.png`.
- AC12: typecheck, build y pruebas pasan. Check: `cd ui && npm run typecheck && npm run build && npm run test:world && npm run test:chat; echo "exit=$?"`. Pass: `exit=0`.
- AC13: el bundle de producción no lleva código del catálogo ni del kit. Check: después de `npm run build`, `grep -rlE 'Kit arquitect|kit\.arch:|kit-preview|buildKitCatalog' ui/dist; ls ui/dist/assets | grep -i kit`. Pass: ninguna salida.
- AC14: `check-tokens` no empeora. Check: `node scripts/check-tokens.mjs`. Pass: `TOKENS ok` y `CONTRAST ok`, y la lista `problems` de STYLE es exactamente `["ui/src/scene/voxel-materials.ts:25 banned color"]`, la que ya existía.
- AC15: las grillas horneadas no cambian y los archivos prohibidos no se tocan. Check: `node scripts/bake-islands.mjs --roles --check; echo "exit=$?"` y `git diff --stat origin/visual/f5 -- ui/src/main.ts ui/src/view-models.ts ui/src/world-api.ts crates ui/src/scene/baked`. Pass: `exit=0` y ninguna salida del diff.
- AC16: `capture-web.mjs` rechaza combinaciones inválidas. Check: `node scripts/capture-web.mjs --fase f6 --kit 1 --island-test 1; echo $?`, `node scripts/capture-web.mjs --fase f6 --kit 2; echo $?` y `node scripts/capture-web.mjs --fase f6 --kit 1 --pose island-close; echo $?`. Pass: los tres imprimen `2` sin abrir el navegador.

## Design decisions and trade-offs

1. **El kit es `.mjs` con tipos `.d.mts`, en `ui/src/scene/kit/`.** Es el mismo patrón que `baked/grid.mjs`, que ya comparten el horneado en Node y Vite. `bake-islands.mjs` corre con `node` pelado en `prebuild`, y así F7 importa el kit sin un paso de compilación. Lo descarté: TS empaquetado con esbuild en cada corrida, como `test-world.mjs`. Suma un directorio temporal y una dependencia de `node_modules` al horneado, y deja dos maneras de cargar código compartido. Node 22 todavía no quita los tipos sin una bandera. El tipado se cubre con el `.d.mts` y con una asignación en `kit-catalog.ts`, que tsc verifica.
2. **Las piezas devuelven bloques con nombre de tipo (`VoxelKind`), no códigos de la grilla.** `{x,y,z,kind}` es estructuralmente un `Block`, así que el catálogo va directo a `recipeFromBlocks` → `meshRecipeData`. En F7, el horneado traduce los nombres a códigos `material` cuando amplíe AOI1. Así F6 no toca el formato de la grilla.
3. **Coordenadas locales fijas.** `y` empieza en 0 y crece hacia arriba. En `x`, una pieza de ancho `w` va de `-floor((w-1)/2)` a `w-1-floor((w-1)/2)`. Las piezas radiales (columna, chapitel, cúpula) también se centran en `z`. Las piezas con frente (muro, arco, entramado, baranda) se centran en `z` según su espesor y miran hacia +z. El contrafuerte avanza hacia +z, desde z=0. La escalera sube hacia −z: el escalón k está en z=−k. La cámara de la pose general mira desde +x+z, así que la rotación 0 queda de frente a las capturas.
4. **Rotación.** Es alrededor del eje Y que pasa por el origen local, y se aplica antes de trasladar. Con 90°: `x' = -z, z' = x`. Con 180°: `x' = -x, z' = -z`. Con 270°: `x' = z, z' = -x`. Cualquier otro valor es un error.
5. **`compose` deja el último bloque cuando dos se superponen.** El resultado se ordena por `y`, después `z`, después `x`, y no repite posiciones. Esto deja que dos arcos compartan un pilar.
6. **Círculos voxel con una sola regla.** `disk(r)` = celdas con `dx²+dz² ≤ r(r+1)`, que da 1, 9, 21, 37, 69… celdas. La cúpula es la cáscara de la semiesfera maciza `x²+max(y,0)²+z² ≤ r(r+1)`: entran las celdas con y≥0 que tienen **alguno de sus 26 vecinos** afuera. Probé la regla de 6 vecinos y la de dos radios, y dejan celdas sueltas (unidas solo por aristas) con r=3, 5, 6 y 8. Con 26 vecinos, la cáscara queda unida por caras para todos los r de 2 a 10.
7. **Arco apuntado gótico, escalonado desde un círculo.** Sobre la altura de arranque `h`, la fila t tiene un retiro `inset(t) = Math.round(s - sqrt(s² - t²))` y un hueco de `s - 2·inset` celdas. Las filas siguen mientras `2·inset < s`. Con s=5 da huecos de 5,5,5,3,1; con s=7, 7,7,7,5,5,3,1. Encima va `crown` hileras macizas, y la dovela clave queda en la primera celda maciza sobre el vértice, en el centro (dos celdas si `s` es par). `fill` rellena el hueco con un tipo, por ejemplo `glazed` para un vitral.
8. **Techo de faldones macizos de dos celdas.** Una faldón de una sola celda escalonada queda unido solo por aristas, y entonces "sin bloques sueltos" falla. Con dos celdas por hilera, cada escalón apoya en el de abajo.
9. **El catálogo reutiliza el visor DEV de F4.** Usa la misma página (`island-preview.html`), el mismo worker y la misma pose `hero`, y entra como receta `observatorio`. Lo descarté: una página y una escena nuevas, que duplicarían la cámara, la luz y el mallado. Las piezas se nombran con una leyenda DOM ordenada, no con etiquetas 3D por pieza, que pedirían proyectar puntos desde `index.ts`.
10. **Texturas nuevas: `plaster` y `roof`, y una textura propia para `copper`.** Hoy `copper` comparte el dibujo de tablas de `oak`, y una cúpula de cobre tiene que leerse como chapa con juntas alzadas. `slate` ya viste los estratos del terreno, así que los techos necesitan un tipo propio para no confundirse con la roca. El costo: las 4 capturas habituales cambian donde las recetas actuales usan `copper` (8 usos). Ningún AC compara esas imágenes contra F5.

## Risks and edge cases
- Agregar tipos cambia `voxelKinds.length` y los arreglos uniformes del shader (`voxelParams[N]`). Se ajustan solos, pero los shaders se recompilan. AC11 y AC12 lo cubren.
- Agregar tipos en el medio de `palette` movería las semillas de las texturas que ya existen. AC7 (`palette.order`) lo impide.
- `Math.round` de .5 redondea hacia +∞ en JS. La tabla de cantidades sale de esa regla; no reemplazarlo por otra función de redondeo.
- El catálogo es más ancho que Main (unos 130×64). El encuadre de `hero` lo ajusta a la isla. Si la leyenda tapa piezas, se mueve a un costado (AC10).
- Una dovela clave con `fill`: el relleno va solo en el hueco, nunca sobre la dovela.
- Con `thickness > 1`, `fill` va solo en la capa central `z = 0` del frente.
- Para evitar asignaciones absurdas, toda dimensión tiene un máximo de 256, salvo que la tabla de parámetros diga otro.

## Ordered steps

1. **`kit.d.mts`.** Exportar:
   ```ts
   import type { VoxelKind } from "../voxel-materials";
   export type KitKind = "limestone"|"smoothstone"|"chiseled"|"cobble"|"cracked"|"mossy"|"shale"|"slate"|"copper"|"oak"|"gold"|"glazed"|"window"|"wire"|"lantern"|"plaster"|"roof";
   export type Rotation = 0 | 90 | 180 | 270;
   export interface KitBlock { readonly x: number; readonly y: number; readonly z: number; readonly kind: KitKind }
   export interface KitPiece { readonly name: string; readonly blocks: readonly KitBlock[] }
   export interface KitBounds { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; width: number; height: number; depth: number }
   export const kitKinds: readonly KitKind[];
   export const kitPieceNames: readonly ["wall","arch","column","buttress","spire","dome","gableRoof","timberFrame","railing","stairs"];
   export function transform(piece: KitPiece, at?: { x?: number; y?: number; z?: number; rotation?: Rotation }): KitPiece;
   export function compose(name: string, parts: readonly KitPiece[]): KitPiece;
   export function bounds(piece: KitPiece): KitBounds;
   export function archOpening(piece: KitPiece): number;  // la tira de aire más ancha en y=minY, entre bloques, en la capa z del frente
   export function spireRatio(piece: KitPiece): number;   // height / max(width, depth)
   ```
   Más una función por pieza, `wall(o?: WallOptions): KitPiece`, etc., con las opciones de la tabla de abajo. Las opciones son todas opcionales y tienen valor por defecto. Si no se usa `VoxelKind`, quitar el import; el chequeo de tipos vive en `kit-catalog.ts`.
2. **`kit.mjs`.** Implementar con un `Map` por clave `"x,y,z"` y devolver los bloques ordenados (y, z, x). Cada pieza valida todo antes de generar: enteros con `Number.isInteger`, rangos de la tabla, `kind ∈ kitKinds` y `rotation ∈ {0,90,180,270}`. El mensaje es `kit.<pieza>: <param> <regla> (recibido <valor>)`. Las piezas:

   | Pieza (`name`) | Opciones (por defecto) y rangos | Forma |
   | --- | --- | --- |
   | `wall` | `length` 9 (1–256), `height` 5 (1–256), `thickness` 1 (1–3), `kind` limestone, `cap` smoothstone, `crenels` false | Prisma L×H×T; la hilera y=H−1 es `cap`. Con almenas: merlones en y=H, en los índices pares de x (0, 2, …) y en todo el espesor. |
   | `arch` | `span` 5 (3–63), `height` 4 (1–256), `pier` 1 (1–3), `crown` 1 (1–8), `thickness` 1 (1–3), `kind` limestone, `keystone` chiseled, `fill` ninguno | Ancho `span+2·pier`. Las filas y<h son solo pilares. Arriba siguen las filas t del arco (decisión 7) y después `crown` hileras macizas. |
   | `column` | `height` 8 (3–256), `radius` 1 (0–4), `kind` smoothstone, `capital` chiseled | Basa `disk(r+1)` en y=0, fuste `disk(r)` de y=1 a H−2 y capitel `disk(r+1)` en y=H−1. La basa también usa el tipo `capital`. |
   | `buttress` | `height` 9 (2–256), `depth` 3 (1–height), `width` 1 (1–3), `kind` cobble, `cap` smoothstone | La celda (z, y) está llena si `z < depth − floor(y·depth/height)`, con z desde 0. La celda más alta de cada z es `cap`. |
   | `spire` | `radius` 2 (1–8), `height` 30 (2–256), `kind` roof, `tip` gold, `tipHeight` 2 (0–height) | La fila y es `disk(min(a, floor((a+1)(H−y)/H)))`. Las `tipHeight` filas más altas son `tip`. |
   | `dome` | `radius` 6 (2–24), `kind` copper, `finial` gold, `finialHeight` 2 (0–8) | Cáscara de 26 vecinos (decisión 6) y `finialHeight` celdas en (0, r+1…, 0). |
   | `gableRoof` | `span` 7 (impar, 5–63, a=(s−1)/2), `length` 8 (1–256), `overhang` 1 (0–2), `kind` roof, `ridge` roof, `gable` plaster | La cumbrera va sobre x. Las rebanadas van de x=−o a L−1+o. En la hilera k<a, las celdas con `a−k−1 ≤ |z| ≤ a−k`; en k=a, z=0, de tipo `ridge`. Los hastiales, en las rebanadas x=0 y x=L−1: `|z| < a−k−1`, de tipo `gable`. Las rebanadas van de `x0−o` a `x0+L−1+o`, con `x0 = −floor((L−1)/2)`. |
   | `timberFrame` | `length` 9 (4n+1, 5–257), `height` 7 (5–256), `beam` oak, `infill` plaster | Panel L×H×1. Es viga si y=0, y=H−1, y=floor(H/2) o x%4==0, con x local de 0 a L−1. Si no, la tornapunta del vano i=floor(x/4), con bx=x%4 y k=(y−1)%3: `bx−1==k` si i es par, `3−bx==k` si es impar. El resto es `infill`. |
   | `railing` | `length` 9 (2–256), `post` chiseled, `rail` smoothstone, `baluster` wire | P = {x%4==0} ∪ {L−1}. y=0: `post` si x∈P, `baluster` si x es par, aire en lo demás. y=1: `rail` en todo el largo. y=2: `post` si x∈P. |
   | `stairs` | `width` 3 (1–64), `rise` 6 (1–128), `kind` cobble, `tread` smoothstone | El escalón k (de 0 a rise−1) está en z=−k y ocupa y de 0 a k en todo el ancho; su celda más alta es `tread`. |

   `transform` y `compose` siguen las decisiones 4 y 5. `bounds` es inclusivo (`width = maxX−minX+1`).

   **Cantidades exactas** (también lo son `bounds` (ancho × alto × profundidad) y las cuentas por tipo que se indican):

   | Llamada | Bloques | bounds | Además |
   | --- | --- | --- | --- |
   | `wall({length:9,height:5,crenels:true})` | 50 | 9×6×1 | `wall({length:9,height:5,thickness:2})` = 90 |
   | `arch({span:5,height:4})` | 31 | 7×10×1 | `{span:7,height:6}` = 49 (9×14×1); `{span:5,height:4,thickness:2}` = 62; `{span:5,height:4,fill:"glazed"}` = 70 |
   | `column({height:8,radius:1})` | 96 | 5×8×5 | `{height:12,radius:2}` = 284; `{height:6,radius:0}` = 22 |
   | `buttress({height:9,depth:3,width:1})` | 18 | 1×9×3 | `{height:12,depth:4,width:2}` = 60 |
   | `spire({radius:2,height:30})` | 330 | 5×30×5 | `{radius:3,height:49}` = 853 (7×49×7) |
   | `dome({radius:4})` | 167 | 9×7×9 | `{radius:6}` = 363 (13×9×13); `finialHeight:0` resta 2 |
   | `gableRoof({span:7,length:8,overhang:1})` | 128 | 10×4×7 | `{span:9,length:10,overhang:1}` = 210 |
   | `timberFrame({length:9,height:7})` | 63 | 9×7×1 | oak 47 (39 vigas + 8 tornapuntas), plaster 16; `{length:13}` = 91 (oak 67, plaster 24) |
   | `railing({length:9})` | 17 | 9×3×1 | `{length:10}` = 20 |
   | `stairs({width:3,rise:6})` | 63 | 3×6×6 | n/a |

   **Casos de error** (AC6): `arch({span:2})`, `arch({span:4.5})`, `wall({thickness:4})`, `wall({height:-1})`, `column({kind:"stone"})`, `timberFrame({length:8})`, `gableRoof({span:6})`, `dome({radius:1})`, `spire({radius:0})`, `transform(wall(), {rotation:45})` (prefijo `kit.transform: rotation`) y `buttress({height:3,depth:4})`.
3. **`scripts/test-kit.mjs`.** Importa `../ui/src/scene/kit/kit.mjs` directamente. Usa los ayudantes `check/eq/ok` de `test-world.mjs`. Por pieza, con los parámetros por defecto y los de la tabla:
   - `.count`: todas las filas de la tabla.
   - `.bounds`: las medidas de la tabla.
   - `.symmetry`: espejo en x alrededor del centro del bbox (`x → minX+maxX−x`, mismo tipo) para las 10 piezas. `timberFrame` usa length 9 y `railing` length 9. Columna, chapitel, cúpula y techo también se reflejan en z; columna, chapitel y cúpula además dan el mismo conjunto al rotarlos 90°.
   - `.rotation`: 90, 180 y 270 conservan la cantidad, 90 y 270 intercambian ancho y profundidad, cuatro rotaciones de 90 dan el conjunto original, y 90 seguido de 270 también.
   - `.connected`: con BFS de 6 vecinos desde las celdas con y=minY, se alcanzan todos los bloques.
   - Además, sin posiciones repetidas y con el orden (y, z, x).
   - `arch.opening` y `spire.ratio` (AC3 y AC4), y `errors` (AC6).
   - `kinds.exist`, `palette.order` y `palette.saturation`: leer las claves y los hex de `palette` en `ui/src/scene/voxel-materials.ts` con una expresión regular sobre el bloque `const palette = {…}`.
   - `catalog.arches` y `catalog.spires`: reconstruir en Node las mismas llamadas del catálogo desde una lista exportada `catalogSpec` (ver el paso 5). Para no importar TS, la lista vive en `kit.mjs` como `export const catalogSpec`, solo datos.
   - Al final imprime `kit sha256=<hex>` del `JSON.stringify` de todas las piezas evaluadas y termina con código 1 si hubo algún `FAIL`.
4. **`voxel-materials.ts`.**
   - Agregar después de `cloud`: `plaster: ["#e6dfcc", "#f3eedf", "#c9c0a8", "#d8cfb8"]` (revoque) y `roof: ["#3b3f4a", "#4b505e", "#2a2e37", "#5b6272"]` (tejas).
   - Agregar ramas en `texel()`:
     - `roof`: hileras de 4 px, con la línea inferior de cada hilera oscura (2), juntas verticales cada 4 px desplazadas 2 px en hileras alternas, el píxel superior claro (1) y algunas motas (3).
     - `plaster`: fondo base con manchas suaves por `cluster` (1 y 2 escasos) y una grieta fina rara que depende de `variant`.
     - `copper`, separado de `oak`: juntas verticales alzadas cada 4 px (x%4==0 es 2, x%4==1 es 1) y vetas de pátina (3) por `fleck`.
   - `roof` entra en la lista `stone` de `voxelTile` (relieve); `plaster` no.
5. **`kit.mjs` `catalogSpec` y `ui/src/dev/kit-catalog.ts`.**
   - `catalogSpec` es una lista ordenada de 11 exhibiciones `{ id, label, row: "back"|"front", parts: [{ piece, options, at }] }` con estos rótulos en español:
     - Atrás, de izquierda a derecha: «Chapitel 7:1» (spire r3 h49 sobre un pedestal de 2 hileras de `disk(4)` en chiseled), «Chapitel 6:1» (r2 h30), «Cúpula» (r6 sobre un tambor de 3 hileras de limestone: `disk(6)` menos `disk(5)`), «Columnata» (3 `column` r1 h8 en x −5, 0 y 5, con un `wall` length 15, height 1, thickness 3, kind chiseled y cap chiseled en y=8), «Columna» (r2 h12), «Contrafuertes» (`wall` 9×10 y dos `buttress` 9/3/1 en x=±4, z=1) y «Arcada» (3 `arch` span 7, height 6, en x 0, 8 y 16; el del medio con `fill:"glazed"`).
     - Adelante: «Arco 5» (span 5, height 4), «Muro almenado» (9×5, crenels), «Entramado» (9×7), «Techo a dos aguas» (span 7, length 8), «Escalera y baranda» (stairs 3×6 y railing 9 a su lado, rotada 90°) y «Casa de entramado»: 4 `timberFrame` 9×7, con frente y fondo en z=±4 (rotación 0 y 180) y los lados en x=±4 (rotación 90 y 270), más `gableRoof` span 11, length 9, overhang 1 en y=7.
     - Las piezas sin rotación miran a +z.
   - Si la casa no entra en la fila de adelante, pasarla a la de atrás y actualizar la leyenda.
   - `buildKitCatalog()` arma cada exhibición con `compose`, las ubica de izquierda a derecha (x creciente) con 4 bloques entre bordes y centra cada fila. La fila de atrás va en z≈−14 y la de adelante en z≈+14. La plataforma tiene 3 bloques de margen y 3 hileras: y=−1 de smoothstone con borde de chiseled, y=−2 de limestone y y=−3 de cobble retirado 1. Cada exhibición tiene un marco de chiseled en y=−1, 1 bloque por fuera de su huella.
   - Devuelve `{ blocks: Block[]; exhibits: { id; label; row; x; z }[] }`.
   - `meshKitCatalog(kinds)` devuelve `{ recipe: meshRecipeData(recipeFromBlocks("observatorio", blocks), kinds), metrics }`, con `metrics: KitCatalogMetrics = { exhibits: 11, blocks, arches: number[], spires: number[], labels: string[] }`. Mide `arches` con `archOpening` en cada arco y `spires` con `spireRatio` en cada chapitel, antes de componer.
   - Agregar `const kitKindsAreVoxelKinds: readonly VoxelKind[] = kitKinds;` y usarla en la validación.
6. **Worker e `index.ts`.**
   - `MeshRequest` suma `previewKit?: boolean`, y `MeshBatch` suma `kitMetrics?: KitCatalogMetrics` (con `import type`).
   - En el worker: `if (import.meta.env.DEV && previewKit) { const { meshKitCatalog } = await import("../dev/kit-catalog"); … }`, antes de la rama de `previewSeed`.
   - En `index.ts`:
     - `const previewKit = import.meta.env.DEV && captureParams?.get("kit") === "1";` y `const preview = previewSeed !== undefined || previewKit`.
     - Usar `preview` en el margen de la etiqueta (línea 388) y en el error visible (línea 1194).
     - Mandar `previewKit` en la petición y guardar `kitMetrics`.
     - Sumar `kit: kitMetrics` a `stats()`.
7. **Vista DEV.**
   - `vite.config.ts`: sumar `url.searchParams.get("kit") === "1"` a la condición de la redirección.
   - `island-preview.ts`, con `kit=1`:
     - El modelo `main.name` es «Kit arquitectónico» y `elapsedText` es «11 piezas».
     - Agregar un `<aside class="kit-legend" aria-label="Piezas del kit">` con dos `<ol>` («Atrás» y «Adelante») cuyos ítems salen de `catalogSpec`, en orden.
     - Importar `./kit-preview.css`, con posición fija a la izquierda y abajo, fuente y colores por `var(--…)`.
     - Sin `kit=1` la página se comporta igual que hoy.
8. **`capture-web.mjs`.**
   - `--kit 1` (único valor válido). Rechazarlo junto con `--island-test` o `--fixture`.
   - Poses válidas: `hero` (por defecto) y `main-close`; las demás terminan con código 2.
   - La fuente es `kit=1`, y la escena está lista cuando `stats.kit?.exhibits > 0 && stats.islands === 1`.
   - El nombre es `${fase}-kit-${pose}.png`.
   - Sumar ` kit=exhibits=<n> arches=<a,b,…> spires=<r,…>` a la línea de métricas (ratios con 1 decimal).
   - Actualizar `USAGE` y el comentario del encabezado.
9. **`TEXTURES.md`.** Un párrafo para `plaster`, `roof` y el `copper` nuevo, en el estilo del archivo. Corregir de paso "sin mipmaps" → "con mipmaps al achicar (0028)" en la primera oración del párrafo 1.
10. **Verificar y registrar.** Correr AC1 a AC16. Escribir `docs/visual/f6-evidence.md`: la tabla de criterios y resultados, los hashes de AC5 y AC9, `tris`/`calls`/`workerMs` de la captura del kit, la inspección de AC10 y 5 líneas como máximo sobre qué se parece y qué no a la ref. 1. Commit en `visual/f6`.

## Open questions and assumptions
- Supongo que la leyenda DOM alcanza para "mostrar con etiquetas". Si el usuario quiere etiquetas 3D sobre cada pieza, eso va a una revisión con proyección desde `index.ts`.
- Supongo que cambiar la textura de `copper` en las recetas actuales es aceptable: F7 y F8 las reemplazan.
- Las proporciones del kit (arco apuntado equilátero y chapitel lineal) son mi lectura de la ref. 1. Los rangos admiten chapiteles de hasta 256 de alto.
- F5 sigue abierto por memoria y por 16,6 ms. Con la decisión del usuario del 2026-12-17, F6 avanza igual.

## Memory
- Decisión que merece registro (para el caller): "2026-12-17: los límites de RAM y CPU de V-AC12 (y 0004) quedan suspendidos durante las fases visuales; se informan, pero no bloquean". Es una decisión explícita del usuario. No la escribí: queda a pedido.
- Lección que conviene guardar: en un voxel, una cáscara o un faldón de una celda unidos solo por aristas fallan "sin bloques sueltos". Para la cúpula, usar la cáscara de 26 vecinos sobre el sólido; para los techos, faldones de dos celdas. Fuente: comprobación en Node durante este plan (las reglas de 6 vecinos y de dos radios dejaron entre 9 y 93 celdas sueltas).
