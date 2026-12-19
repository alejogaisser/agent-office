<!-- software-team plan -->
# F10 · Animación: cámara (F10a), mundo vivo (F10b), agentes (F10c) y eventos (F10d)

Base `visual/f10` sobre F9 (`f5a9001`). Fase F10 de [plan-visual-islas.md](../plan-visual-islas.md) en 4 sesiones; cada una se construye, se verifica con sus AC más los comunes (AC1–AC9) y se commitea sola, en orden a→b→c→d. Alejo pidió **mucha más animación**: por 0029 RAM, CPU, triángulos y llamadas se miden e informan, nunca bloquean (el «CPU ≤3 %» de D12/F10 queda informativo).

## Handoff

### Goal
El archipiélago se siente vivo: la cámara se desliza con inercia y vuelos suaves (y, si el usuario quiere, gira sola), las islas flotan con sus puentes, las hojas se mecen, las cascadas caen al vacío y pasan nubes por debajo; cada agente es un personaje de cubos que camina si trabaja, se sienta con un «!» si espera respuesta y duerme si terminó; delegar, llevar un paquete, devolver y terminar son eventos cortos que se ven y terminan. Todo se apaga con movimiento reducido y cada animación continua tiene su interruptor en Opciones.

### Context
- `docs/plan-visual-islas.md`: F10 («Animación: qué falta», l.136–153), D12, V-AC1, V-AC5, V-AC12, V-AC14, V-AC17.
- `docs/decisions/0028-*` (caras de cubo, sin postproceso, aparición con corte), `0029-*` (presupuestos solo se informan).
- `docs/visual/f9-plan.md` y `f9-evidence.md`: bucle de ambiente en reposo (`ambientLive`), `test-ambient.mjs` (11 CHECK), `capture-web.mjs` (`--ambient 1`, `qa-ambient=0`), tiempo cuantizado a 12 pasos/s para determinismo.
- `ui/src/scene/index.ts`: `MANUAL_MS`/`FLIGHT_MS` (l.33–35), `aim()` (l.299; vuelo anulado con `!ambient`), `cameraFrame()` (l.369), `followSpeaker()`/`manualInput()` (l.471–487), `dblclick` (l.533), `assemble()` (l.753), `updateDetail()` (l.775, sombra en foco), `updateEffects()` (l.821, paquete y pulso), `draw()` (l.894, `phase`, `ambientLive`, esperas), `relay()` (l.1023), `__aoScene` (l.1314).
- `ui/src/scene/voxel-islands.ts`: `reconcile()` (posición del grupo), `apply()` (tinte y `dormant` instantáneos), `update()` (LOD near/mid/far).
- `ui/src/scene/voxel-surfaces.ts`: `voxelHash` y agua usan `voxelWorld` (coordenada de mundo): **si el grupo se mueve medio bloque, cambian las texturas**.
- `ui/src/scene/person.ts`/`walk.ts`: escena vieja (Object3D, lambert, cabeza icosaedro, promesas con tweens). Se toman ideas (tabla de poses, `swing`, `easeWalk`, BFS), no el código.
- `ui/src/view-models.ts` (solo lectura): `IslandModel.mark` work/wait/done; `statusText` «En espera» = actividad `waiting` (pregunta o fin de turno de Main, `ASK_TOOL` en el core), «Inactivo»/«Con error» = otras esperas.
- `ui/src/atmosphere.ts` + `options.ts` `graficos()` (l.360): patrón de preferencia local con suscripción y botones `aria-pressed`.
- Guion `ui/src/dev/islas.ndjson`: spawn 10009, return+done 20298, spawns 30057/33057/40068, done+return 50232, pregunta 60105.
- Capturas de referencia: `/mnt/project-files/visual/f9-hero-dia.png`, `f9-main-close-dia.png` (Main ocupa ~400 px para ~96 celdas: ~4 px por celda).

### Constraints
- V-AC1/0028: todo cubo (`BoxGeometry(1,1,1)` instanciada o caras de cubo), sin `EffectComposer`, bloom ni geometrías curvas; cabezas cúbicas.
- D12: 60 fps solo con cámara en movimiento o evento con fin; lo continuo (flotación, viento, cascadas, nubes, personajes, giro automático) va a la cadencia de `ambientFps` dentro del `ambientLive` existente, sin bucles nuevos; minimizada 0 cuadros.
- V-AC14: con `prefers-reduced-motion: reduce` no hay inercia, vuelos, viento, flotación, personajes que se mueven ni giro automático; los eventos saltan a su estado final.
- Nada tapa el estado: el rojo es solo para «trabaja» (`work`); personajes, partículas y nubes no usan rojo ni entran en `visibleWork`; las etiquetas siguen a las islas.
- Determinismo: todo lo animado es función pura de `phase` (o de `now` en eventos) cuantizada como en F9 (`floor(t*12)/12`); sin `Math.random`.
- No se tocan `main.ts`, `view-models.ts`, `world-api.ts` ni `crates/`: las preferencias viajan por `ui/src/motion-prefs.ts` (como `atmosphere.ts`), los ganchos de prueba son `import.meta.env.DEV`.
- CSS solo en `styles.css` con tokens (lección 2026-12-11); textos en castellano sin mayúsculas forzadas (lección 2026-12-16).
- Contadores de diagnóstico acumulativos entre reconstrucciones (lección 2026-12-11).
- Playwright por `createRequire`, nunca `playwright install`; parar solo los vite que arranca cada script.

### Files to touch
- `ui/src/motion-prefs.ts` (create, F10a): `MotionPrefs = { world: boolean; agents: boolean; autoOrbit: boolean }`, defaults `{true, true, false}`, `localStorage["ao.motion"]` JSON (inválido → defaults por clave), `getMotion()`, `setMotion(partial)`, `onMotion(cb)`; DEV `?motion=world0,agents0,orbit1` manda sin guardar.
- `ui/src/scene/voxel-motion.ts` (create, F10a/b/d): funciones puras sin three: `autoOrbitAngle`, `floatPeriod`, `floatLift`, `riseLift`, `sinkLift`, `islandLift`, `routeLift`, `quantize`.
- `ui/src/scene/voxel-life.ts` (create, F10b): rocío de cascadas y nubes bajas con dos `InstancedMesh`.
- `ui/src/scene/voxel-agents.ts` (create, F10c): puestos caminables, lazo de caminata, poses y un `InstancedMesh` de personajes.
- `ui/src/scene/voxel-events.ts` (create, F10d): polvo, mensajero y chispas con duración fija.
- `ui/src/scene/index.ts` (modify, todas): cámara, elevación por isla, cableado de los módulos nuevos, `stats()` y ganchos DEV.
- `ui/src/scene/voxel-islands.ts` (modify, F10b/d): `setLift(id, y)`, `level(id)`, tinte apagado con fundido.
- `ui/src/scene/voxel-surfaces.ts` (modify, F10b): uniform `islandLift` por isla (texturas estables) y `voxelWind` global.
- `ui/src/options.ts` + `ui/src/styles.css` (modify, F10a; textos en b/c): fila «Animación» con 3 botones.
- `scripts/capture-web.mjs` (modify, F10a): `--frames N --step ms` con lámina, `--motion`.
- `scripts/test-ambient.mjs` (modify, todas): casos de navegador `f10a.*`…`f10d.*`.
- `scripts/test-motion.mjs` (create, F10a) + `ui/package.json` (modify): `test:motion`, pruebas puras con esbuild (como `test-roles.mjs`).
- `docs/visual/f10-evidence.md` (create en F10a, una sección por sesión): AC, hashes, láminas y mediciones.

### Out of scope
- Cambios en el core, IPC, `config.json`, `main.ts`, `view-models.ts`, `world-api.ts` (un campo `waiting` propio en `IslandModel` queda como pregunta abierta).
- Medición de CPU en Windows (F11); límites numéricos de V-AC12 (0029).
- Ciclo día-noche, humo, fuego nuevo, bloques nuevos, sonido.
- Reescribir el corte de aparición de 0028 (se conserva y se suma la subida).

### Acceptance criteria
Todos los `test-ambient` usan el arnés existente (640×400, reloj falso). «Comunes» se corren al cerrar **cada** sesión con `--fase f10a|f10b|f10c|f10d`.

Comunes:
- AC1: Tipos y build. Check: `cd ui && npm run typecheck && npm run build; echo "exit=$?"`. Pass: `exit=0`.
- AC2: Suites. Check: `cd ui && for s in test:world test:chat test:kit test:citadel test:roles test:ambient test:motion; do npm run -s $s || echo "SUITE_FAIL $s"; done`. Pass: ninguna línea `FAIL` ni `SUITE_FAIL` (los 11 CHECK de F9 siguen, `ambient.on` entre 180 y 432 cuadros/30 s).
- AC3: 4 poses deterministas. Check: `node scripts/capture-web.mjs --fase <f10x>` dos veces. Pass: `exit=0` ambas, `overlap=0` en las 4 poses, mismos `sha256`.
- AC4: Movimiento reducido. Check: `cd ui && npm run test:ambient ambient.reduced,f10.reduced`. Pass: +0 cuadros en 30 s; con `motion` todo en true y `autoOrbit` true, `stats().motion.live` = `{world:false, agents:false, autoOrbit:false}`, `lifts` todos 0 salvo el hundido final de islas `done`, `wind=0`, posiciones de personajes idénticas en t y t+10 s, y un `relay` de prueba deja `events.active=0` en el mismo cuadro.
- AC5: Sin postproceso y ganchos solo DEV. Check: `grep -rnE "EffectComposer|UnrealBloom|postprocessing" ui/src; echo n=$?` y `cd ui && npm run build && grep -lE "qa-ambient|__aoScene|qa-motion|setMotionOverride" dist/assets/*.js; echo n=$?`. Pass: `n=1` las dos.
- AC6: Tokens. Check: `node scripts/check-tokens.mjs`. Pass: `TOKENS ok`, `STYLE ok`, `CONTRAST ok`.
- AC7: Solo cubos (V-AC1). Check: `grep -nE "new [A-Za-z]+Geometry\(" ui/src/scene/voxel-{life,agents,events}.ts ui/src/scene/index.ts | grep -v "BoxGeometry(1, 1, 1)"; echo n=$?`. Pass: `n=1`.
- AC8: Rojo solo para trabajo (V-AC5). Check: `capture-web --fase <f10x> --pose hero --at 80000` y `--at 45000`; `npm run test:motion` (`palette.nored`). Pass: `accentPct=0.000` sin trabajo y >0 y ≤0,3 con trabajo; ningún color de `voxel-agents`/`voxel-events`/`voxel-life` tiene tono en [330°, 20°] con saturación ≥0,35.
- AC9: Medición (informativa, 0029). Check: `capture-web --fase <f10x> --fixture lod --pose overview,hero` y la nota de `ambient.on`. Pass: `exit=0`; `tris`, `calls`, `frames/30 s` y `workerMs` anotados en la sección de la sesión de `f10-evidence.md` junto a F9 (`tris=121857/383953 calls=21`); ningún número bloquea.

F10a · Cámara:
- AC10: Inercia. Check: `npm run test:ambient f10a.inertia` (`?qa-ambient=0`; arrastre de 200 px en 5 pasos de 16 ms y soltar en movimiento). Pass: el azimut cambia ≥2° entre soltar y +300 ms; a +4 000 ms `camera.coasting=false` y `settled=true`; luego +0 cuadros en 30 s. Con `reducedMotion: "reduce"` el cambio tras soltar es ≤0,01°.
- AC11: Vuelo por doble clic. Check: `f10a.flight` (doble clic en el centro de `mainBox`). Pass: muestras cada 100 ms: `flying=true` a +400 ms, `distance` no creciente de 100 a 800 ms, `flying=false` a +900 ms con `mode="island"`, `selectedIsland=main` y `colliding=0` en todas; con `setAmbient(12,false)` el doble clic también vuela (`flying=true` a +400 ms); con movimiento reducido `flying` nunca es true.
- AC12: Seguir a quien habla solo tras 8 s. Check: `f10a.follow`: arrastre en T; `__aoScene.focus(<id de Coder>)` en T+2 s. Pass: `flying=false` y `target` sin cambios hasta T+7 900 ms; `flying=true` o `target` más cerca de Coder a T+8 500 ms. Con una tecla de flecha cada 3 s durante 15 s no hay vuelo.
- AC13: Giro automático. Check: `f10a.autoorbit`. Pass: por defecto `getMotion().autoOrbit=false` y el azimut no cambia en 25 s; con `setMotion({autoOrbit:true})`, a 15 s de inactividad + 10 s el azimut avanzó 30° ± 3°; una tecla lo frena (azimut quieto los 5 s siguientes); con `setAmbient(12,false)` o movimiento reducido no gira; tras recargar `localStorage["ao.motion"]` conserva `autoOrbit:true`.
- AC14: Opciones y preferencia inválida. Check: `f10a.options` y `f10a.invalid`. Pass: Gráficos muestra «Animación:» con «Mundo vivo», «Personajes», «Giro automático» (`aria-pressed` true/true/false); clic y Enter alternan y persisten al recargar; con movimiento reducido los tres tienen `aria-disabled="true"` y el texto dice que Windows los apaga; con `localStorage["ao.motion"]="{mal"` carga con defaults y sin errores de página.
- AC15: Láminas de movimiento. Check: `node scripts/capture-web.mjs --fase f10a --pose hero --frames 6 --step 250` dos veces; `--frames 0` y `--frames 6 --pose hero,overview`. Pass: escribe `f10a-hero-seq-00..05.png` y `f10a-hero-seq.png` (grilla 3×2 de 426×266) con el mismo `sha256` en ambas corridas; `--frames 0`, `--frames 61`, `--step 0` o varias poses con `--frames` dan `exit=2`.

F10b · Mundo vivo:
- AC16: Flotación. Check: `f10b.float` + `test:motion` (`float.*`). Pass: en 10 s cada `|lift|` ≤ 0,3 + 1e-6 y `max−min` ≥ 0,2 por isla; con 7 islas al menos dos con signo distinto en el mismo instante; `floatPeriod` ∈ [6, 10] s y fases distintas para los 12 ids de `--fixture lod`; con `setMotion({world:false})` todos los `lift` quedan en 0.
- AC17: Puentes y paquetes siguen a las islas. Check: `f10b.bridges` + `test:motion` (`route.lift`). Pass: para cada ruta, `routes[i].ends` = y del primer/último punto + `lift` de su isla (±1e-3), y los puntos intermedios interpolan linealmente.
- AC18: Texturas estables al flotar. Check: `f10b.texture` (`labels=0`, `motion=world0`, pose `island-close`): captura; `__aoScene.setMotionOverride({lift:0.25})` y mover cámara y objetivo +0,25 en y; captura. Pass: ≤0,5 % de píxeles con diferencia de canal >8 (comparado en la página con `createImageBitmap`).
- AC19: Viento. Check: `f10b.wind`. Pass: `stats().wind>0` con mundo vivo y ambiente; `0` con `world:false`, ambiente apagado o reducido; `test:motion` `wind.kinds` = `leaves, cherry, goldleaf, moss, hedge, flowers, wheat`.
- AC20: Cascadas al vacío. Check: `f10b.spray` en `hero`. Pass: `stats().spray.count>0` con gotas debajo del emisor de Main; 0 con `world:false` y en islas `far`.
- AC21: Nubes bajas. Check: `f10b.puffs`. Pass: `puffs.count ≥ 6`; la x media cambia en 10 s con mundo vivo y no cambia sin él; el techo de todas queda ≥4 por debajo del fondo más bajo de las islas.
- AC22: Lámina. Check: `capture-web --fase f10b --pose island-close --frames 8 --step 250` dos veces. Pass: mismo hash; se copia a `/mnt/project-files/visual/f10b-seq.png`.

F10c · Agentes:
- AC23: Uno por isla visible. Check: `f10c.count` y `--fixture lod --pose overview`. Pass: `stats().agents.length` = islas con LOD near/mid sin `building`; 0 personajes en islas `far`.
- AC24: Estado → pose. Check: `f10c.states` (página parada en `--at` 45 000 y en 65 000). Pass: a 45 000 cada isla `work` tiene `state="walk"`, se mueve ≥1 unidad en 5 s y su celda está en `spots`; a 65 000 Main tiene `state="sit"`, `bang=true` y la y del «!» toma ≥2 valores en 2 s; Architect (`done`) tiene `state="sleep"`; una isla `wait` con «Inactivo» tiene `sit` sin «!».
- AC25: Legible. Check: `capture-web --fase f10c --pose main-close`. Pass: `agents[main].screenPx ≥ 12` (alto en píxeles en la métrica) y en la imagen se ve el personaje sobre Main.
- AC26: Isla sin puestos (camino de borde). Check: `test:motion` `spots.edge`. Pass: receta sintética sin celdas caminables → 1 puesto en el tope central, sin excepción; con 1 puesto el personaje queda quieto parado.
- AC27: Interruptor. Check: `f10c.toggle`. Pass: con `agents:false` los personajes siguen dibujados en pose estática (posición igual en t y t+5 s); el «!» sigue visible.
- AC28: Lámina. Check: `capture-web --fase f10c --pose main-close --at 45000 --frames 8 --step 250` dos veces. Pass: mismo hash; copia a `/mnt/project-files/visual/f10c-seq.png`.

F10d · Eventos:
- AC29: Delegar. Check: `f10d.rise` (página en 10 009 ms, muestras cada 100 ms). Pass: la isla nueva arranca con `lift ≤ −0,9·RISE_DEPTH`, llega a su flotación en `RISE_MS` ±50 ms, `events.dust>0` durante y 0 a `RISE_MS+DUST_MS`; `events.total.rise` sube 1.
- AC30: Mensajero. Check: `f10d.messenger` (30 057 ms). Pass: `events.messengers=1` durante `TRAVEL`, a ≤1,5 del punto elevado más cercano de su ruta, 0 después.
- AC31: Devolución. Check: `f10d.sparkle` (20 298 ms). Pass: `events.sparkles>0` en `(0, SPARKLE_MS)` desde la llegada y 0 después.
- AC32: Terminar. Check: `f10d.sink`. Pass: Architect pasa de su flotación a `−SINK` en `SINK_MS` ±50 ms y su tinte final = `dormant`; `test:motion` `sink.preloaded`: isla ya `done` al aparecer → hundida sin animación; `sink.revive`: `done → work` vuelve a 0 en `REVIVE_MS`.
- AC33: Sin cuadros colgados. Check: `f10d.end` con `?qa-ambient=0` tras cada evento. Pass: `settled=true` y `events.active=0` a fin de evento +500 ms; luego +0 cuadros en 30 s.
- AC34: Lámina. Check: `capture-web --fase f10d --pose hero --at 10009 --frames 12 --step 150` dos veces. Pass: mismo hash; copia a `/mnt/project-files/visual/f10d-seq.png`.

## Design decisions and trade-offs
1. **Tres interruptores, no uno por animación.** «Mundo vivo» (flotación, viento, cascadas, nubes), «Personajes» (caminar, «!», dormir) y «Giro automático» (apagado). La inercia y los vuelos no llevan interruptor (V-AC14 los ata a movimiento reducido) y los eventos tampoco (tienen fin; D12). Siete botones confunden más de lo que ayudan; si Alejo quiere apagar solo el viento, se agrega. Apagar un interruptor **quieta** la animación, no oculta el contenido: los personajes quedan en pose estática para no esconder el estado.
2. **Elevación por grupo + uniform para texturas.** `island.group.position.y = center.y + lift` mueve sombras, rayos, etiquetas y LOD sin reescribir nada; el uniform `islandLift` resta la elevación en `voxelWorld` antes de `hashCell` y del agua, así las texturas no cambian. Rechazado: desplazar solo en el vértice (sombras, picking y etiquetas quedarían atrás).
3. **Puentes en CPU.** `drawLinks` se reconstruye a la cadencia del ambiente con `routeLift(i) = lerp(liftFrom, liftTo, i/(n−1))`; costo informado (0029). Rechazado: arrays de uniforms por ruta en el shader del haz.
4. **Sombra en foco.** Se marca `shadowMap.needsUpdate` cuando el `lift` de la isla en foco cambia ≥1/64; durante subida/hundido se recalcula la cámara de sombra con el centro elevado.
5. **Viento en el vértice, por celda.** Desplazamiento xz = `0.06 * sin(2π t/2.6 + 0.35(x+z))` con la celda de `worldCenter` (todas las caras de un bloque se mueven igual), solo `voxelSurface.w==1` (near/mid), sin tocar la sombra. Amplitud por uniform `voxelWind` (0 apaga).
6. **Cascadas y nubes con cubos propios.** Emisores = celdas `water`/`mist*` sin bloque debajo (≤6 por isla, ≤12 gotas, caída de 14). Nubes: 8 grupos de 12–20 cubos `cloud` opacos a `minBottom − 10`, derivando con el viento y dando la vuelta al archipiélago; el mar de F9 (y −140) queda como fondo y da paralaje. Rechazado: solo el mar de F9 (está demasiado lejos para «pasar por debajo»).
7. **Personajes nuevos, no `person.ts`.** `person.ts` usa Object3D y lambert por persona y `walk.ts` promesas con tweens (no deterministas con capturas). Se rehace como función pura `pose(state, t, seed) → cubos` en un solo `InstancedMesh` (~10 cubos por personaje: cabeza cúbica, pelo, torso, brazos, piernas, «!» de 2 cubos, «z» de 3), escala `AGENT_SCALE = 2` (≈3,6 celdas de alto) para que se lea a ~4 px por celda. Puestos: mapa de alturas de la receta, celdas con tope en tierra/piedra/madera y 2 de aire encima, componente 4-vecina (|Δh|≤1) más cercana al centro, hasta 4 puestos por muestreo del más lejano con semilla, caminos BFS; caminata = lazo con período fijo (velocidad 1,2 celdas/s, pausas de 2–4 s).
8. **Estado del personaje sin tocar view-models.** `work → walk`; `wait` con `statusText === "En espera"` → `sit` + «!»; otro `wait` → `sit`; `done → sleep`. La cadena se centraliza en `agentState(model)` con un test; un campo propio queda como pregunta abierta.
9. **Eventos con duración fija:** `RISE_MS 1400` (`RISE_DEPTH 18`, más el corte de 0028), `DUST_MS 600`, `TRAVEL` de 630 → **1100 ms** (a 630 ms un pájaro es un borrón), `SPARKLE_MS 700`, `SINK_MS 900` (`SINK 1.2`, tinte con fundido), `REVIVE_MS 600`. Mensajero: pájaro de 5 cubos con aleteo función del avance. Los eventos dibujan a 60 fps hasta su fin (entran en `shouldAnimate`).
10. **Láminas de movimiento.** `--frames N --step ms` saca N cuadros desde `--at` sin esperar el asentado (para ver eventos), con el ambiente encendido (quita `qa-ambient=0`), y arma la grilla en el mismo Chromium con `page.setContent` (sin dependencias nuevas).

## Risks and edge cases
- Etiquetas: con flotación se recolocan a 12 fps; `overlap` podría variar entre poses: AC3 lo vigila.
- La reconstrucción de puentes y sombra por cuadro de ambiente sube el costo por cuadro (se informa; F11 decide).
- `phase` es 0 sin ambiente: `lift` debe valer 0 explícitamente (no `floatLift(0)`), si no la isla queda corrida.
- Cambio de LOD durante la caminata: el personaje se oculta en `far` y reaparece en la posición del lazo, sin estado acumulado.
- Isla que se va (`reconcile` la quita) en medio de un evento: el evento se descarta sin error.
- `relay` con ambiente apagado: hoy no se encola; los eventos siguen esa regla (estado final directo).
- El reloj falso cae con ±3 ms entre corridas: todo se cuantiza a pasos de 1/12 s (lección de F9) también en eventos.
- Movimiento reducido cambiando en vivo: se cancela el giro automático y se recalculan `lift` y poses al estado estático.

## Ordered steps
**F10a**
1. `ui/src/motion-prefs.ts` según Files to touch (copiar el patrón de `atmosphere.ts`; `parseMotion(raw)` exportada).
2. `voxel-motion.ts`: `quantize(t) = floor(t*12)/12`; `autoOrbitAngle(startDeg, elapsedMs) = startDeg + 3 * elapsedMs/1000`.
3. `index.ts`: `orbit.dampingFactor` 0,15 → 0,06; exponer `camera.coasting = orbitMoving`. En `aim(snap, keepHeading, user = false)`: `!ambient` anula solo vuelos no pedidos por el usuario (doble clic e Inicio pasan `user=true`). Giro automático: `AUTO_IDLE_MS = 15000`; si `motion.autoOrbit && ambientLive && !flight && !dragging && mode !== "island"` y pasó el tiempo, `cameraFrame` aplica `autoOrbitAngle` desde el azimut guardado al empezar; `manualInput()` lo corta. Ganchos DEV: `focus` (= `api.focus`), `relay` (= `api.relay`), `setMotion`, `setMotionOverride({ lift? })`; `stats().motion = { prefs, live }`.
4. `options.ts` + `styles.css`: fila `li.omotion` «Animación:» con `button.obtn.btn[data-motion]` y `aria-pressed`; `aria-disabled` y texto con movimiento reducido; `getMotion()` en `signature()`; badge «Cuatro ajustes»; ayuda con lo que hace cada botón.
5. `capture-web.mjs`: `--frames 1..60`, `--step 1..5000`, una sola pose; `--motion world=0,agents=0,orbit=1` → `&motion=`. Salida `<fase>-<pose>-seq-NN.png`, `<fase>-<pose>-seq.png` y una línea `seq sha256=…`.
6. `test-motion.mjs` + `test:motion`; casos `f10a.*` y `f10.reduced` en `test-ambient.mjs`; `open()` acepta `at` para parar en un tiempo del guion.
7. Evidencia F10a, commit.

**F10b**
8. `voxel-motion.ts`: `floatPeriod(id) = 6 + 4*hash01(id)`, `floatLift(id, t) = 0.3*sin(2π(t/period + hash01(id+"φ")))`, `routeLift`.
9. `voxel-islands.ts`: `islandLift` en `IslandUniforms`, `setLift(id, y)` (grupo + uniform), `level(id)`. `voxel-surfaces.ts`: restar `islandLift` antes de `hashCell` y en el agua; viento (decisión 5); cambiar `customProgramCacheKey` a `-f10`.
10. `voxel-life.ts`: `createLife(scene, geometry)` → `{ setRecipes(islands), update(t, lifts, levels, on), stats(), dispose() }`.
11. `index.ts`: en `draw()` calcular `lifts` una vez por cuadro (0 si no `animated && motion.world`), aplicarlos, `labelsDirty`, `drawLinks(now, true)` si cambió algo, sombra (decisión 4); `islandBox`/`hitIsland` con centro elevado; `stats()`: `lifts`, `wind`, `spray`, `puffs`, `routes[i].ends`.
12. Casos `f10b.*`, lámina, evidencia, commit.

**F10c**
13. `voxel-agents.ts`: `agentSpots(recipe)`, `walkLoop(spots, seed)`, `agentState(model)`, `agentPose(state, loop, t, seed)`, `createAgents(scene, geometry)` → `{ update(islands, lifts, levels, t, live), stats(camera, height), dispose() }`; paleta por `roleKey` sin rojo.
14. `index.ts`: cablear después de `updateDetail`; `stats().agents = [{ id, state, bang, visible, position, screenPx }]`.
15. Casos `f10c.*`, lámina, evidencia, commit.

**F10d**
16. `voxel-motion.ts`: `riseLift`, `sinkLift(doneAt, now)` (`-Infinity` → hundida), `islandLift = float + rise + sink`.
17. `voxel-events.ts`: `createEvents(scene, geometry)` → `{ rise(id, now), messenger(relay), sparkle(id, now), update(now, lifts) → active, stats() }`.
18. `index.ts`: `doneAt` por isla al pasar a `done` en `setWorld` (no al aparecer ya `done`); subida con `island.building`; `TRAVEL = 1100`; el paquete pasa a mensajero; chispas en la llegada de `return/report`; tinte con fundido en `apply`; eventos en `shouldAnimate`; con movimiento reducido o sin ambiente, estado final directo.
19. Casos `f10d.*`, lámina, evidencia, commit.

## Open questions and assumptions
- Supuesto: «esperando respuesta» = `statusText` «En espera» (incluye a Main al terminar el turno). Pregunta para Alejo: ¿agregar `waiting: boolean` a `IslandModel` (toca `view-models.ts`) para distinguir pregunta de fin de turno?
- Supuesto: `TRAVEL` sube a 1100 ms; si el chat se siente atrasado, volver a 630 con el pájaro más chico.
- Supuesto: los interruptores apagan el movimiento, no el contenido; «Personajes» apagado deja figuras quietas.
- Pregunta: ¿el giro automático debe correr también con una capa abierta? Hoy `main.ts` apaga el ambiente con capa abierta, y con él el giro.
- Aprobación visual de las láminas (Alejo).

## Memory
- Decisión a registrar al cerrar F10: «Animación del mundo con tres interruptores locales (Mundo vivo, Personajes, Giro automático) que quietan sin ocultar; elevación de islas por grupo con uniform que mantiene las texturas; eventos con duración fija».
- Lección propuesta: un hash de textura basado en coordenadas de mundo se rompe en cuanto el objeto se mueve; antes de animar posición, pasar el hash a coordenadas locales o restar el desplazamiento. Fuente: planificación de F10b (`voxelHash` usa `voxelWorld`).
