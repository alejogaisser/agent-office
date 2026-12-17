<!-- software-team plan -->
# Visual islas · F0: preparar el terreno

## Handoff

### Goal
El agente puede ver la escena desde Linux: `node scripts/capture-web.mjs --fase f0` guarda `target/qa-visual/f0-hero.png` y `f0-overview.png`, y dos corridas seguidas dan el mismo sha256. Además, el repo tiene la meta visual escrita (`docs/visual-target.md`, `docs/refs/`), la decisión 0028 y los V-AC enmendados.

### Context
- `docs/plan-visual-islas.md`: plan maestro aprobado. Fase F0, sección "Enmienda 0028 y cambios a V-AC" (texto de 0028 y tabla de V-AC) y los números de F4/F5/F6.
- `/tmp/plan-v1.md`, sección "Qué tienen las referencias": tabla de rasgos, medidas y paleta de las 4 refs. Fuente de `docs/visual-target.md` y `docs/refs/README.md`. (No está en el repo; los datos que hacen falta están en Steps 1–2.)
- `docs/decisions/0026-voxel-islands-visual.md`: la decisión que 0028 enmienda. No se toca.
- `docs/handoff-codex-voxel.md` (líneas 83–187) y `docs/plan.md` desde la línea 974 (Anexo A): los V-AC a enmendar. Hoy difieren en 1 sola línea (plan.md tiene «Los textos ya llegan en voz de juego…», línea 79 del Anexo).
- `ui/src/scene/index.ts`: `aim()` (~l.233), `collectFit()` (~l.219), `cameraFrame()` (~l.303), `let goal`/`fit` (~l.175), `draw()` (~l.696), `api.debug()` (~l.907), `controls.set(...diagnostics)` (~l.910). Leer con `rg -n`, no entero (960 líneas).
- `ui/src/main.ts:457`: bloque DEV `window.__ao` con `world()` (el `WorldModel`; no nulo cuando el fixture ya cargó). Solo se lee, no se toca.
- `ui/src/dev/fixture.ts`: guion de 70 s con `setTimeout` relativo a `base = Date.now()`; `?fixture=islas`.
- `ui/vite.config.ts`: puerto 5173, `strictPort`.
- `.gitignore:1`: `target` ya está ignorado; los PNG no se versionan.

### Constraints
- Sin cambios en `ui/src/main.ts`, `view-models.ts`, `world-api.ts`, `fixture.ts`, `tweens.ts` ni `crates/`.
- Todo lo nuevo en la UI es solo DEV: dentro de `import.meta.env.DEV` de modo que el build de producción no contenga `"hero"`, `"pose"` ni `__aoScene`.
- La cámara sigue siendo la ortográfica actual (F0 no adelanta F1). Sin `?pose`, la escena se comporta igual que hoy.
- 0026 es append-only: queda intacta (Status sigue `accepted`). 0028 la enmienda.
- El Anexo A de `docs/plan.md` y `docs/handoff-codex-voxel.md` quedan con el mismo texto que hoy salvo la diferencia de 1 línea que ya existe. En `docs/plan.md` no cambia nada antes de la línea 974.
- `capture-web.mjs` corre con Node ≥18 en Linux y en Windows: nada de shell, rutas con `path`, vite lanzado con `process.execPath`.
- Playwright no está en `ui/package.json` y no se agrega: se resuelve con `createRequire` (el `import` ESM falla aquí porque Playwright viene de `NODE_PATH`). Nunca correr `playwright install`.
- Documentos en castellano rioplatense, como el plan maestro.

### Files to touch
- `docs/refs/README.md` (create): qué es cada referencia y su nombre de archivo esperado (`ref1.png`…`ref4.png`), para que Alejo las suelte ahí.
- `docs/visual-target.md` (create): tabla de medidas (v1 actualizada con v2), paleta, presupuestos y qué pose se compara con qué ref.
- `docs/decisions/0028-islas-grandes-camara-libre.md` (create): texto propuesto del plan maestro, con fecha 2026-12-17.
- `docs/handoff-codex-voxel.md` (modify): V-AC1, 2, 5, 7, 11, 12, 13, 14, 15 enmendados y marcados; V-AC17 y V-AC18 nuevos; cierre a V-AC18.
- `docs/plan.md` (modify): las mismas ediciones, solo en el Anexo A (desde la línea 974).
- `scripts/capture-web.mjs` (create): captura determinista con Playwright sobre `vite dev`.
- `ui/src/scene/index.ts` (modify): gancho DEV `?pose=hero` en `aim()` y `window.__aoScene.stats()` para el script. ≤30 líneas agregadas.

### Out of scope
- F1 en adelante: cámara en perspectiva, poses `main-close` e `island-close`, malla, LOD, paleta nueva en el código.
- Las imágenes de referencia en sí (las tiene Alejo; F0 no se bloquea por ellas).
- Cambiar `capture-window.ps1`, `measure-resources.ps1` o el fixture.
- Escribir `docs/lessons-learned.md`.
- Medir rendimiento: SwiftShader no sirve para eso y `buildMs` da 0 con el reloj congelado.

### Acceptance criteria
- AC1: La captura `hero` existe. Check: sin nada escuchando en 5173, `node scripts/capture-web.mjs --fase f0; echo exit=$?; ls -l target/qa-visual/f0-hero.png target/qa-visual/f0-overview.png`. Pass: `exit=0` y los dos PNG existen, 1280×800 (`python3 -c "from PIL import Image;print(Image.open('target/qa-visual/f0-hero.png').size)"` da `(1280, 800)`).
- AC2: Dos corridas seguidas dan el mismo hash. Check: `node scripts/capture-web.mjs --fase f0 && sha256sum target/qa-visual/f0-*.png > /tmp/f0a.txt && node scripts/capture-web.mjs --fase f0 && sha256sum target/qa-visual/f0-*.png | diff - /tmp/f0a.txt && echo SAME`. Pass: imprime `SAME`.
- AC3: El script arranca vite si no está y lo apaga al terminar; si ya estaba, lo reutiliza y lo deja. Check: (a) sin vite: correr el script, luego `curl -s -o /dev/null -w "%{http_code}" http://localhost:5173/`; (b) con `cd ui && npx vite &` ya escuchando: correr el script, luego el mismo `curl`, y comparar el sha256 con `/tmp/f0a.txt`. Pass: (a) stdout tiene `vite: iniciado` y curl da `000`; (b) stdout tiene `vite: reutilizado`, curl da `200` y los hashes coinciden con AC2.
- AC4: `hero` es un encuadre más cercano de Main que `overview`. Check: la salida de AC1. Pass: los `sha256=` de `f0-hero` y `f0-overview` difieren, y `labels=` de hero es menor que `labels=` de overview (overview muestra 4).
- AC5: El script imprime las métricas. Check: la salida de AC1. Pass: hay exactamente una línea por pose que empieza con `f0-hero ` y `f0-overview `, cada una con `sha256=<64 hex>`, `tris=<n>` con n>0, `calls=<n>` con 1≤n≤150, `islands=4`, `labels=<n>`, `frames=<n>` y `buildMs=`.
- AC6: Pose desconocida falla claro y rápido. Check: `time node scripts/capture-web.mjs --fase f0 --pose hero,nope; echo exit=$?; ls target/qa-visual/f0-nope.png`. Pass: `exit=2`, stderr contiene `pose desconocida: nope (válidas: hero, overview)`, el PNG no existe y tarda <3 s (no abre navegador ni vite).
- AC7: Argumentos inválidos fallan con 2. Check: `node scripts/capture-web.mjs; echo $?` y `node scripts/capture-web.mjs --fase F 0; echo $?` y `node scripts/capture-web.mjs --fase f0 --at -5; echo $?`. Pass: los tres imprimen el uso en stderr y salen con `2`.
- AC8: El gancho es solo DEV. Check: `cd ui && npm run build && grep -c -e '__aoScene' -e '"hero"' -e '"pose"' dist/assets/*.js`. Pass: el build sale con 0 y cada archivo da `0`.
- AC9: Typecheck. Check: `cd ui && npm run typecheck`. Pass: exit 0.
- AC10: Sin `?pose` la escena no cambia. Check: `git diff -U0 ui/src/scene/index.ts` y leer cada hunk. Pass: toda línea agregada está dentro de un `import.meta.env.DEV` o depende solo de `heroPose` (que es `false` fuera de DEV o sin `pose=hero`); `git diff --numstat ui/src/scene/index.ts` da ≤30 agregadas.
- AC11: Refs descriptas. Check: `for i in 1 2 3 4; do grep -q "ref$i.png" docs/refs/README.md || echo FALTA $i; done`. Pass: sin salida.
- AC12: Meta visual escrita. Check: `for s in "96 × 80" "40 a 56" "#b8b8b0" "#7d7f80" "#4f7a2e" "#8fb04a" "#8a5a3c" "#3b3f4a" "#c9a8d8" "#3fa6b0" "6:1" "1,5 millones" "1,3 a 2" "50 a 70 %" "hero" "overview"; do grep -qF "$s" docs/visual-target.md || echo FALTA "$s"; done`. Pass: sin salida.
- AC13: Decisión 0028. Check: `f=docs/decisions/0028-islas-grandes-camara-libre.md; head -1 $f; for s in "- Date: 2026-12-17" "- Status: accepted" "- Decision:" "- Render:" "- Reason:" "- Replaces:"; do grep -qF -- "$s" $f || echo FALTA "$s"; done; wc -l < $f; git diff --quiet -- docs/decisions/0026-voxel-islands-visual.md && echo 0026-OK`. Pass: primera línea `# 0028. Islas grandes con cámara libre (enmienda 0026)`, sin `FALTA`, ≤10 líneas, `0026-OK`.
- AC14: Handoff enmendado. Check: `h=docs/handoff-codex-voxel.md; grep -c '^- \*\*V-AC[0-9]*.*(enmendado por 0028)' $h; grep -c -e "V-AC17 Cámara" -e "V-AC18 Detalle según la distancia" $h; grep -c "V-AC1 a V-AC18" $h; grep -c "target/qa-visual/" $h`. Pass: `9`, `2`, `1`, ≥1.
- AC15: Los V-AC que no cambian quedan iguales. Check: `blk(){ awk -v n="$1" 'index($0,"- **V-AC" n " ")==1{p=1;print;next} p&&(/^- \*\*V-AC/||/^\*\*/){p=0} p'; }; for n in 3 4 6 8 9 10 16; do diff <(git show HEAD:docs/handoff-codex-voxel.md | blk $n) <(blk $n < docs/handoff-codex-voxel.md) >/dev/null || echo CAMBIO $n; done`. Pass: sin salida.
- AC16: El Anexo A sigue igual al handoff y el resto de `plan.md` no cambia. Check: `diff <(sed -n '/^# Agent Office · Mundo voxel de islas flotantes · Handoff para Codex/,$p' docs/plan.md) docs/handoff-codex-voxel.md | grep -c '^[<>]'` y `git diff -U0 docs/plan.md | awk '/^@@/{split($2,a,",");if(-a[1]<976)print "MAL",$0}'`. Pass: `1` (la línea de voz de juego que ya difería) y sin `MAL`.
- AC17: Solo cambian los archivos de la lista. Check: `git status --porcelain`. Pass: aparecen solo los 7 de Files to touch, más `docs/plan-visual-islas.md` y `docs/visual/f0-plan.md`; nada bajo `target/`, y `git diff --quiet -- ui/src/main.ts ui/src/view-models.ts ui/src/world-api.ts ui/src/dev crates` sale 0.

## Design decisions and trade-offs

**Determinismo: reloj falso de Playwright (`page.clock`), sin tocar la app.** Toda la página mide el tiempo con `Date.now`, `performance.now`, `setTimeout`/`setInterval` y `requestAnimationFrame`: el guion del fixture, las apariciones de islas (`island.building`), el deslizamiento de cámara, el agua (`phase = now/1000`), los tweens, el chat que se escribe solo y los relojes del HUD. `page.clock.install()` reemplaza todos esos relojes antes de que cargue la página; `pauseAt` lo detiene; `fastForward(at)` salta al momento del guion disparando los timers vencidos, y `runFor(ms)` avanza cuadro a cuadro. Así el mismo cuadro sale siempre igual. Probado en esta máquina (Playwright 1.63, Chromium con SwiftShader por Vulkan): 7 corridas en procesos separados dieron el mismo sha256 cuando se cumplen las tres condiciones de abajo.

Tres fuentes de variación que no controla el reloj, encontradas al probar:
1. **Carrera de carga.** Vite transforma `dev/fixture.ts` a pedido; si el salto de reloj ocurre antes de que cargue, el guion arranca tarde (1 de 3 corridas mostró solo Main, «Etapa 1 de 4»). Remedio: esperar en tiempo real (sondeo desde Node cada 50 ms, no `waitForFunction`, que usa rAF falso) hasta que `window.__ao.world()?.sessionId` y `window.__aoScene` existan, y `document.fonts.ready` (el ancho de las etiquetas depende de la fuente).
2. **Animaciones CSS** (el punto que titila en el selector): 25 píxeles distintos. Remedio: `page.screenshot({ animations: "disabled" })`.
3. **Zona horaria e idioma** («se libera 14:00» sale en hora local). Remedio: contexto con `timezoneId: "UTC"`, `locale: "es-AR"` y `T0 = 2026-12-17T12:00:00Z` fijo.

Alternativas descartadas: un gancho DEV `?freeze=` habría que meterlo en `fixture.ts`, `tweens.ts`, `chat.ts`, `main.ts` y la escena, archivos que esta fase no debe tocar, y aun así no cubre timers de terceros. `reducedMotion: "reduce"` congela el agua y la cámara pero cambia el aspecto, y no frena el guion ni el chat.

**Pose `overview`:** el encuadre automático de hoy, sin cambios (`collectFit`: con ≤6 islas y zoom 1 entran todas, más el leve corrimiento hacia quien habla). **Pose `hero`:** el mismo `aim()` pero con una sola isla, Main: sin rutas ni corrimiento al que habla, con la fórmula de escala actual (`alto proyectado × 0,58`, piso 19). Main ocupa así cerca del 86 % del alto de la vista. Se descartó usar el zoom 0,66–2,5: con zoom ≠1 `collectFit` encuadra Main más la cadena del agente activo (a los 45 s: Coder y Tester), no Main sola; además `setVoxelDetail` no tiene ningún llamador y alcanzarlo desde la página exigía exponer el `WorldApi` en `main.ts`. Cuando F1 traiga la cámara nueva, `hero` se redefine allí.

**Momento capturado:** `--at 45000` ms del guion por defecto: las 4 islas ya aparecieron (Tester a los 40,07 s + 860 ms), hay trabajo activo y Main dice «Etapa 4 de 4». Luego `runFor(3000)` y hasta 20 × `runFor(500)` hasta `settled`. Todo en tiempo falso, así que la espera no cambia el resultado.

**Métricas:** `window.__aoScene.stats()` (solo DEV, en `index.ts`) devuelve `api.debug()` más `tris` (`renderer.info.render.triangles` del último cuadro, incluye el pase de sombra si se actualizó), `accentPct`, `overlap` y `settled`. Se descartó leer el texto de F3: es frágil y no tiene `tris`. `buildMs` se imprime pero vale 0 con el reloj congelado, porque `performance.now` también es falso; el script lo marca.

**Vite:** reutiliza uno que ya responda en `http://localhost:5173/` con `/src/main.ts` en el HTML; si el puerto responde otra cosa, falla. Si no hay nada, lo lanza (`process.execPath ui/node_modules/vite/bin/vite.js --port 5173 --strictPort`, cwd `ui/`) y lo mata al salir, también con Ctrl+C.

## Risks and edge cases
- Los hashes valen por máquina y versión de Chromium: en Windows con GPU, o con otro Playwright, el PNG puede diferir. El criterio compara corridas en la misma máquina, no contra un hash guardado.
- Si `hero` deja visible la etiqueta de alguna isla vecina, AC4 igual pasa mientras se vean menos que en `overview`. Si da igual, es una revisión de diseño (bajar el piso 19 para `hero`).
- `fastForward` dispara cada timer vencido una sola vez. Los del fixture son de una vez, así que el guion queda completo. Si un fixture futuro usa `setInterval`, conviene `runFor`.
- SwiftShader tarda unos 10 s por pose. El script hace las poses en serie y con un solo navegador.
- WebGL ausente: `stats().fit === "WebGL no disponible"` → salida 4, para no guardar una captura negra.

## Ordered steps
1. **`docs/refs/README.md`.** Título «Referencias visuales». Párrafo: las 4 son dirección, no material; no copiar builds ni texturas (V-AC2, `TEXTURES.md`); `docs/` no entra al build de la app. Tabla `Archivo | Qué es | Para qué se usa`: `ref1.png`: build de Minecraft con shaders, isla de unos 200 bloques de ancho sola sobre fondo limpio, ciudadela con arcadas en terrazas, cúpula verde cobre, columnata circular sobre una roca satélite y puente; ventana gótica de 3 a 5 bloques; meta de Main (F7) y de la pose `hero`. `ref2.png`: build de Minecraft con shaders; meta de islas y luz. `ref3.png`: render o imagen generada (el pin decía «ai»), casas de entramado; solo clima (Taller, F8). `ref4.png`: render o imagen generada; solo clima. Sección «Cómo guardarlas»: PNG recortado sin interfaz ni marcas del sitio, lado mayor ≤1600 px, con estos nombres exactos, y la URL de origen en una columna `Origen` que Alejo completa. Indicar que ref2 y ref4 están descriptas en forma genérica hasta que estén los archivos.
2. **`docs/visual-target.md`.** Encabezado con fuente (plan v1 + v2 aprobado, 2026-12-17) y aclaración: colores aproximados, leídos de capturas. Tabla `Rasgo | En las referencias | Meta | Se verifica en`:
   - Escala: isla de la ref. 1 ≈200 bloques; ventana gótica 3 a 5 → Main 96 × 80 de planta, satélites 40 a 56 de lado → F5.
   - Altura de Main: ≥2× cualquier isla → V-AC4.
   - Silueta: arriba casi plana, abajo cono irregular → parte de abajo 1,3 a 2 veces el alto de la de arriba; ≥8 goteos de ≥10 bloques → F4.
   - Vegetación: musgo y hojas cubren casi todo y cuelgan → 50 a 70 % de la superficie; lianas de 5 a 20 bloques en ≥40 % del borde → F4.
   - Arquitectura: piedra gris clara, arcadas, columnatas, contrafuertes, chapiteles finos, cúpula verde cobre, entramado (ref. 3) → chapiteles de 6:1 a 10:1, arcos de ≥5 bloques → F6/F7.
   - Paleta: ver tabla → saturación moderada (HSV S ≤0,65, la de los colores de la tabla) → F3/F9.
   - Luz: sol cálido de día, sombra suave en rincones, niebla blanca azulada, brillo en lo claro → AO por vértice de 4 niveles, sol a ≈45°, niebla clara, sin bloom (faroles y agua emisivos) → F3/F9, V-AC5.
   - Cámara: perspectiva desde 20 a 35° de altura → perspectiva de ≈35° de campo, inclinación 10° a 80°, giro 360° → F1, V-AC17. En F0 las poses usan la ortográfica actual.
   - Presupuestos: ≤1,5 millones de triángulos en `overview` con 12 islas, `calls` ≤150, ≤16 ms por isla nueva, mallado ≤1.500 ms, `privateMB` ≤500, grilla comprimida ≤150 KB → F2/F4/F5, V-AC12.

   Tabla de paleta `Uso | Hex`: piedra clara `#b8b8b0`, piedra oscura `#7d7f80`, musgo oscuro `#4f7a2e`, musgo claro `#8fb04a`, tierra `#8a5a3c`, techos `#3b3f4a`, flores lilas `#c9a8d8`, agua turquesa `#3fa6b0`, niebla «blanco azulado, se mide en F9» (hoy `#4a4878`, violeta). Tabla de poses `Pose | Qué encuadra | Comparar con`: `hero` (Main sola; F0 en ortográfica) ↔ ref1; `overview` (encuadre automático, todas las islas) ↔ ref2 como clima; `main-close` e `island-close` «llegan en F1». Línea final: cómo capturar (`node scripts/capture-web.mjs --fase f<n>`).
3. **`docs/decisions/0028-islas-grandes-camara-libre.md`.** El bloque del plan maestro tal cual, con `- Date: 2026-12-17`. Siete líneas; nada más.
4. **`docs/handoff-codex-voxel.md`.** Justo después de `**Criterios (V-AC).**`, agregar: `- Los criterios marcados «(enmendado por 0028)» siguen la [decisión 0028](decisions/0028-islas-grandes-camara-libre.md) y se verifican a medida que llegan las fases de [docs/plan-visual-islas.md](plan-visual-islas.md); F11 los verifica todos.` En cada uno de V-AC1, 2, 5, 7, 11, 12, 13, 14, 15, agregar ` (enmendado por 0028)` al final del título en negrita (dentro de la línea, por ejemplo `- **V-AC1 Solo voxels.** (enmendado por 0028)`) y reemplazar solo las viñetas que cambian por el texto de la columna «Con 0028» de la tabla del plan maestro, con el formato `Comprobar:`/`Pasa:` del archivo:
   - V-AC1: el `rg` queda igual; la última frase pasa a «Toda la geometría sale de caras de cubo unitario, en mallas o `BoxGeometry(1,1,1)` instanciada.»
   - V-AC2: «16x16 en `DataArrayTexture`, `NearestFilter` al ampliar y `NearestMipmapLinearFilter` al achicar»; TEXTURES.md y «no hay archivos de Minecraft» quedan.
   - V-AC5: Comprobar: `node scripts/capture-web.mjs` en la pose `hero`, sin trabajo y con trabajo. Pasa: sol con sombra en la isla en foco, niebla clara y AO visible en los rincones; `accentPct` ≤0,3 sin trabajo y >0 con trabajo.
   - V-AC7: agregar «ninguna etiqueta visible para una isla detrás de la cámara o tapada por otra».
   - V-AC11: agregar «en la pose general (tecla Inicio) y cuando la cámara vuelve sola; si el usuario movió la cámara, la app no se la saca».
   - V-AC12: Pasa: `calls` ≤150; ≤16 ms en el hilo principal por isla nueva; mallado de las 8 recetas en el worker ≤1.500 ms; ≤1,5 millones de triángulos en la pose general con 12 islas; `privateMB` ≤500; los límites de CPU se miden sin tocar la cámara (mientras se mueve, sin límite) y `frames` quieto 30 s en reposo. Se quita `buildMs ≤150`.
   - V-AC13: las 4 de `target/qa-voxel/` quedan y se agrega «5. `hero`, `main-close` e `island-close` en `target/qa-visual/`, con `scripts/capture-web.mjs`».
   - V-AC14: agregar la cámara por teclado (flechas giran, + y − zoom, Inicio vuelve) y «con movimiento reducido no hay inercia, ni vuelos de cámara, ni viento».
   - V-AC15: «se ve armarse o subir bloque por bloque» pasa a «la isla sube con un corte en altura en 0,6 a 2 s»; el resto igual.
   
   Después de V-AC16, agregar `- **V-AC17 Cámara.** (nuevo, 0028)` y `- **V-AC18 Detalle según la distancia.** (nuevo, 0028)` con el texto de la tabla, en formato `Pasa:`. En **Cierre**, `V-AC1 a V-AC16` → `V-AC1 a V-AC18`. No tocar V-AC3, 4, 6, 8, 9, 10, 16.
5. **`docs/plan.md`.** Aplicar exactamente las mismas ediciones del paso 4 al Anexo A (desde `# Agent Office · Mundo voxel de islas flotantes · Handoff para Codex`, ~l.976). El enlace del paso 4 es relativo a `docs/`, igual en los dos archivos. Nada antes de la línea 974.
6. **`ui/src/scene/index.ts`.** (a) Junto a `let goal: Fit = fit;` (~l.176): `const heroPose = import.meta.env.DEV && new URLSearchParams(location.search).get("pose") === "hero";` (escrito así para que el build lo reduzca a `false` y elimine el texto `"hero"`). (b) En `aim()`: si `heroPose` y existe la isla de `model.main.agentId`, `relevant = [esa isla]` y `speaker = undefined`; si no, igual que hoy. (c) Antes de `return api` o junto a `controls.set(...)`, un bloque `if (import.meta.env.DEV) { ... }` que: avisa con `console.warn` si `pose` no es `hero`, `overview` ni nulo; y asigna `(window as unknown as { __aoScene?: unknown }).__aoScene = { pose: heroPose ? "hero" : "overview", stats: () => ({ ...api.debug(), tris: renderer.info.render.triangles, accentPct, overlap, settled }) }`, con `accentPct` calculado como en `diagnostics` y `settled = fit === goal && ninguna isla ni ruta con building !== null && queued.length === 0 && pulsesUntil.size === 0`. Sin otros cambios.
7. **`scripts/capture-web.mjs`.** ESM, comentario de cabecera con uso, métodos y códigos de salida, como `record-fixture.mjs`.
   - CLI: `--fase <f\d+[a-z]?>` (obligatorio), `--pose <lista>` (por defecto `hero,overview`; válidas `["hero","overview"]`), `--at <ms ≥0 entero>` (por defecto `45000`). Validar todo antes de abrir nada. Error de uso → uso en stderr, salida 2. Pose desconocida → `pose desconocida: <x> (válidas: hero, overview)`, salida 2.
   - Playwright: `createRequire(import.meta.url)`; probar `require("playwright")`, si falla `createRequire(path.join(repo,"ui","package.json"))("playwright")`; si falla, mensaje «Playwright no está instalado» y salida 6.
   - Vite: como en Design. Imprimir `vite: reutilizado` o `vite: iniciado`. Si no responde en 30 s o el puerto da otro sitio → salida 7. Matar el hijo en `finally` y en `SIGINT`.
   - Por pose, en serie, con un solo `chromium.launch()` y un contexto nuevo cada vez: `{ viewport: {width:1280,height:800}, deviceScaleFactor: 1, timezoneId: "UTC", locale: "es-AR" }`. Juntar `pageerror`. `clock.install({ time: T0 })`, `clock.pauseAt(T0 + 1000)`, `goto(`${base}/?fixture=islas&pose=${pose}`)`, espera de preparación (≤30 s reales, si no salida 3), `fonts.ready`, `fastForward(at)`, `runFor(3000)`, hasta 20 × `runFor(500)` mientras `!stats().settled` (si no, salida 3 «escena sin asentar»). `stats().fit === "WebGL no disponible"` → salida 4. Errores de página → listarlos y salida 5.
   - `labels` = cantidad de `.voxel-label` con `getComputedStyle(el).visibility === "visible"`.
   - `page.screenshot({ animations: "disabled" })` a buffer; `mkdir -p target/qa-visual`; escribir `<fase>-<pose>.png`; sha256 con `node:crypto`.
   - Imprimir una línea por pose: `f0-hero target/qa-visual/f0-hero.png sha256=<hex> tris=<n> calls=<n> voxels=<n> islands=<n> labels=<n> frames=<n> buildMs=0.0(reloj congelado)`. Salida 0.
8. Correr AC1–AC17 y dejar los PNG en `target/qa-visual/` (no se versionan).

## Open questions and assumptions
- Asumido: las 4 refs no están en este entorno. F0 deja `docs/refs/README.md` con los nombres esperados; las imágenes las agrega Alejo. Las descripciones de ref2 y ref4 son genéricas porque el plan v1 casi no las describe. Pregunta: ¿cuál es cuál y de dónde salió cada una?
- Asumido: `hero` en F0 = Main sola con el encuadre actual (ortográfica). F1 la redefine con la cámara en perspectiva.
- Asumido: 1280×800 a DPR 1 como tamaño único de F0. V-AC13 (1670×940, 900×600) queda para cuando haga falta, con un `--size` futuro.
- Asumido: el hash de AC2 vale para la misma máquina y la misma versión de Chromium; no se guarda un hash de referencia en el repo.
- Asumido: en el handoff se reemplaza el texto enmendado en lugar de tacharlo; el texto anterior queda en git, en 0028 y en la tabla del plan maestro.

## Memory
- Decisión: 0028 la escribe el paso 3 del build, con el texto aprobado del plan maestro; no hace falta otro registro.
- Lección: las capturas WebGL con Playwright salen idénticas byte a byte con `page.clock` (install + pauseAt + fastForward/runFor), `animations: "disabled"`, `timezoneId` fijo y una espera real a que cargue el fixture antes de saltar el reloj. Sin esa espera, 1 de 3 corridas arrancó el guion tarde. Fuente: sondeo de F0, 2026-12-17.
- Lección: con el reloj falso, `performance.now` también es falso, así que `buildMs` y cualquier medición de tiempo dan 0. El rendimiento se mide solo en Windows con el reloj real. Fuente: sondeo de F0.
- Lección: aquí Playwright viene de `NODE_PATH`, que el `import` ESM ignora; en scripts `.mjs` hay que usar `createRequire(import.meta.url)("playwright")`. Fuente: sondeo de F0.
