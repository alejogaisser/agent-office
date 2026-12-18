# F10 · Evidencia: animación

Rama `visual/f10` sobre F9 (`f5a9001`). Plan: [f10-plan.md](f10-plan.md). Una sección por sesión. Capturas en `target/qa-visual/` (no entran al repo); copias para Alejo en `/mnt/project-files/visual/`.

## F10a · Cámara

Sin commit al escribir esto. Cambios: inercia más larga (`dampingFactor` 0,15 → 0,06) con `camera.coasting`; los vuelos pedidos por la persona (doble clic, Inicio) corren también con el ambiente apagado; giro automático opcional (`AUTO_IDLE_MS` 15 000, 3°/s, a la cadencia del ambiente, nunca a 60 fps); preferencias en `ui/src/motion-prefs.ts` (`localStorage["ao.motion"]`, DEV `?motion=world0,agents0,orbit1`); fila «Animación:» en Gráficos; `capture-web --frames N --step ms` con lámina y `--motion`; `test:motion`; casos `f10a.*` y `f10.reduced`. `phase` pasa a 12 pasos/s (`quantize`): el plan lo daba por hecho desde F9, pero F9 usaba `now/1000` sin cuantizar y las láminas salían distintas entre corridas (los 4 hashes estáticos no cambian).

### Criterios

| AC | Resultado |
|----|-----------|
| AC1 | `npm run typecheck && npm run build` → `exit=0` |
| AC2 | `test:world`, `test:chat`, `test:kit`, `test:citadel`, `test:roles`, `test:motion` (6 `CHECK`): sin `FAIL` ni `SUITE_FAIL`. `test:ambient`: 18 `CHECK … ok` (11 de F9 + 7 de F10a), `ambient.on` **+312** cuadros/30 s. La suite completa pasa los 10 min del límite del entorno: se corrió en dos tandas (F9 y F10a), `exit=0` ambas |
| AC3 | dos corridas `--fase f10a`: `exit=0`, `overlap=0` en las 4 poses y hashes iguales entre sí **e iguales a F9** (tabla abajo) |
| AC4 | `CHECK ambient.reduced ok` (+0) y `CHECK f10.reduced ok`: con `ao.motion` todo en true y `autoOrbit` true, +0 cuadros en 30 s y `motion.live = {world:false, agents:false, autoOrbit:false}`. `lifts`, `wind`, personajes y `relay`/`events.active` llegan con F10b–d y se agregan a este caso entonces |
| AC5 | `grep EffectComposer|UnrealBloom|postprocessing ui/src` → `n=1`; `grep -l "qa-ambient|__aoScene|qa-motion|setMotionOverride" dist/assets/*.js` → `n=1` |
| AC6 | `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC7 | `grep "new …Geometry("` en `index.ts` (los módulos de F10b–d no existen todavía) sin otra cosa que `BoxGeometry(1, 1, 1)` → `n=1` |
| AC8 | `--pose hero --at 80000` → `accentPct=0.000`; `--at 45000` → `accentPct=0.001`; `CHECK palette.nored ok` (0/3 módulos: aún no hay colores de F10b–d) |
| AC9 | `--fixture lod --pose overview,hero` → `exit=0`; tabla abajo |
| AC10 | `CHECK f10a.inertia ok`: arrastre de 200 px en 5 pasos de 16 ms, **87,2°** entre soltar y +300 ms; a +4 000 ms `coasting=false`, `settled=true`; luego +0 en 30 s. Con `reducedMotion: "reduce"`: **0,000°** |
| AC11 | `CHECK f10a.flight ok`: `flying=true` a +400 ms, distancia no creciente **432,4 → 313,7**, a +900 ms `flying=false`, `mode=island`, `selectedIsland=main`, `colliding=0` en las 10 muestras; con `setAmbient(12,false)` vuela; con movimiento reducido nunca `flying` y salta a la isla |
| AC12 | `CHECK f10a.follow ok`: arrastre en T, `focus("coder1")` en T+2 s, sin vuelo y objetivo quieto hasta T+7 900 ms, volando a T+8 500 ms; con una flecha cada 3 s durante 15 s (y `focus("tester1")`) no hay vuelo |
| AC13 | `CHECK f10a.autoorbit ok`: por defecto `autoOrbit=false` y el azimut quieto 25 s; con `setMotion({autoOrbit:true})` gira **29,5°** a 15 s + 10 s; una flecha lo frena (quieto 5 s); con el ambiente apagado y con movimiento reducido no gira; tras recargar `ao.motion` conserva `autoOrbit:true` |
| AC14 | `CHECK f10a.options ok`: «Animación:» con «Mundo vivo», «Personajes», «Giro automático» (`aria-pressed` true/true/false), badge «Cuatro ajustes»; clic y Enter alternan, la escena recibe el cambio y persiste al recargar; con movimiento reducido los tres `aria-disabled="true"`, el texto nombra a Windows y el clic no cambia nada. `CHECK f10a.invalid ok`: `"{mal"` → defaults, sin errores de página |
| AC15 | dos corridas `--fase f10a --pose hero --frames 6 --step 250`: `exit=0`, `f10a-hero-seq-00..05.png` y `f10a-hero-seq.png` (3×2 de 426×266 = 1278×532), mismo hash; `--frames 0`, `--frames 61`, `--step 0`, `--frames 6 --pose hero,overview` y `--step` sin `--frames` → `exit=2` |

### Capturas (1280×800, reloj falso, `--at 45000`)

| Pose | sha256 (dos corridas, = F9) | overlap |
|------|------------------------------|---------|
| hero | `81ba2902a81a…` | 0 |
| overview | `83b6d64f68f8…` | 0 |
| main-close | `ee3855dc4d12…` | 0 |
| island-close | `a32900f2ee07…` | 0 |

Láminas:
- `f10a-hero-seq.png` (`--frames 6 --step 250`, ambiente encendido): `sha256=a942f9cf6e38da1b9ef2c4e8dbf6791eafdf656f977f6df72642cc01b41cf36f`, igual en dos corridas. En F10a solo se mueven el agua, los faroles y las nubes del cielo.
- Vuelo por doble clic sobre Main, `/mnt/project-files/visual/f10a-flight-sheet.png` (3×2: antes, +150, +300, +450, +600, +900 ms; distancia 383,1 → 346,4 → 325,7 → 315,8 → 313,7): `sha256=1195fe5c987f…`, igual en dos corridas. Se armó con un script temporal fuera del repo (mismo método que `--frames`: reloj falso, `page.setContent`), porque `capture-web` no hace doble clic.

### Medición (informativa, 0029)

| Pose (`--fixture lod`) | F9 | F10a |
|------------------------|----|------|
| overview | `tris=121857 calls=21` | `tris=121857 calls=21 workerMs=792 frames=1 lod=0/6/6` |
| hero | `tris=383953 calls=21` | `tris=383953 calls=21 workerMs=707 frames=1 lod=1/11/0` |

`ambient.on`: +312 cuadros en 30 s (igual que F9). El giro automático no suma cuadros: redibuja dentro del bucle del ambiente.

### Notas
- Respuestas de Alejo a las preguntas del plan: «esperando respuesta» se sigue infiriendo de `statusText` (sin tocar `view-models.ts`); `TRAVEL` 1100 ms queda para F10d; el giro automático se apaga cuando `main.ts` apaga el ambiente (capa abierta).
- «Mundo vivo» y «Personajes» ya se guardan y llegan a la escena (`stats().motion`), pero no tienen efecto visible hasta F10b y F10c. `setMotionOverride({lift})` (DEV) solo se guarda; lo lee F10b.
- El seguimiento de 8 s ya existía (`MANUAL_MS`); F10a lo cubre con `f10a.follow`. Una tecla corta el seguimiento pendiente y no lo vuelve a armar hasta el siguiente cambio de foco.
- Pendiente: aprobación visual de las láminas (Alejo).

## F10b · Mundo vivo

Sin commit al escribir esto. Cambios: las islas flotan como grupo (`floatLift`: ±0,3, período 6–10 s y fase propios por id, cuantizado a 12 pasos/s; `islandLift` da 0 exacto sin ambiente, con movimiento reducido o con «Mundo vivo» apagado); el uniform `islandLift` resta la elevación de `voxelWorld` antes de `hashCell`, del agua y del grano de la neblina, así las texturas no cambian al flotar; puentes, faroles, paquetes, pulso, cubo rojo de trabajo, etiquetas, picking y cámara de sombra (pasos de 1/64) siguen a su isla (`routeLift` lineal entre los dos extremos, reconstruido a la cadencia del ambiente); viento en el vértice para `leaves, cherry, goldleaf, moss, hedge, flowers, wheat` por celda entera (`voxelWind` 0,08, período 2,6 s, sin tocar la sombra); `ui/src/scene/voxel-life.ts`: rocío de cascadas (emisores = caras inferiores de agua/espuma/neblina sin nada debajo, ≤6 por isla, 12 gotas, caída de 14 en 2,4 s, sin rocío en islas `far`) y 8 nubes bajas de 16–24 cubos que derivan con el viento con el techo ≥4 bajo el fondo más bajo. Todo cuelga de `phase` en el `ambientLive` existente: ningún bucle nuevo. Con «Mundo vivo» apagado las nubes quedan quietas pero a la vista y el rocío se apaga.

### Criterios

| AC | Resultado |
|----|-----------|
| AC1 | `npm run typecheck && npm run build` → `exit=0` |
| AC2 | `test:world`, `test:chat`, `test:kit`, `test:citadel`, `test:roles`, `test:motion` (10 `CHECK`): sin `FAIL` ni `SUITE_FAIL`. `test:ambient` en tres tandas (F9, F10a, F10b): 24 `CHECK … ok` (11 + 7 + 6), `ambient.on` **+312** cuadros/30 s (igual que F9/F10a) |
| AC3 | dos corridas `--fase f10b`: `exit=0`, `overlap=0` en las 4 poses, hashes iguales entre sí (distintos de F10a: las islas flotan en la captura estática) |
| AC4 | `CHECK ambient.reduced ok` (+0) y `CHECK f10.reduced ok`: +0 cuadros en 30 s, `live` todo en false, `lifts` todos 0 (no hay hundidos hasta F10d), `wind=0`, `spray.count=0`. Personajes y `relay` llegan con F10c/d |
| AC5 | `grep EffectComposer…` → `n=1`; `grep -l "qa-ambient|__aoScene|qa-motion|setMotionOverride" dist/assets/*.js` → `n=1` |
| AC6 | `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC7 | `voxel-life.ts` e `index.ts` sin otra geometría que `BoxGeometry(1, 1, 1)` (la vida usa la del índice) → `n=1` |
| AC8 | `--pose hero --at 80000` → `accentPct=0.000`; `--at 45000` → `accentPct=0.001`; `CHECK palette.nored ok (1/3 módulos)`: los colores de `voxel-life` son blancos y cian |
| AC9 | `--fixture lod --pose overview,hero` → `exit=0`; tabla abajo |
| AC16 | `CHECK f10b.float ok` (`--fixture lod`, 12 islas: el guion de islas termina con 4): en 10 s cada `|lift|` ≤ 0,3, recorrido **0,59–0,60** por isla, signos mezclados; `world:false` → todos 0. `test:motion` `float.period` (6,02–9,67 s, 12 fases y períodos distintos) y `float.lift` |
| AC17 | `CHECK f10b.bridges ok`: 12 rutas en 3 instantes, `ends` = reposo + `lift` de su isla (±1e-3) y `offsets` lineales; `test:motion` `route.lift` |
| AC18 | `CHECK f10b.texture ok`: `island-close`, `labels=0`, `motion=world0`, ambiente quieto; `setMotionOverride({lift:0.25})` + `nudge(0.25)` → **0,030 %** de píxeles con diferencia >8 |
| AC19 | `CHECK f10b.wind ok`: `wind` 0,08 → 0 (`world:false`) → 0 (ambiente apagado); reducido 0 en `f10.reduced`; `test:motion` `wind.kinds` = `leaves, cherry, goldleaf, moss, hedge, flowers, wheat` |
| AC20 | `CHECK f10b.spray ok`: `hero`, Main 5 emisores y 60 gotas, ninguna por encima de su emisor; `world:false` → 0; `--fixture lod --pose overview`: 12 islas `far` sin gotas |
| AC21 | `CHECK f10b.puffs ok`: 8 grupos, la x media deriva **7,8** en 10 s con mundo vivo y 0 sin él; techo **6,5** bajo el fondo más bajo |
| AC22 | dos corridas `--fase f10b --pose island-close --frames 8 --step 250`: mismo hash `6de6788025d3…`; copia en `/mnt/project-files/visual/f10b-seq.png` |

### Capturas (1280×800, reloj falso, `--at 45000`)

| Pose | sha256 (dos corridas) | overlap |
|------|------------------------|---------|
| hero | `55e101a3240a…` | 0 |
| overview | `6da9c9949508…` | 0 |
| main-close | `69534d199708…` | 0 |
| island-close | `115892cc20ae…` | 0 |

Láminas:
- `f10b-island-close-seq.png` (AC22): `sha256=6de6788025d362fd…`, igual en dos corridas.
- Lámina del mundo para Alejo, `/mnt/project-files/visual/f10b-world-sheet.png`: `--pose main-close --at 120000 --frames 9 --step 400`, `sha256=f7f4aa42972c3659…`, igual en dos corridas. Se ve la flotación (1–2 px por segundo a esta distancia, sin saltos), el rocío bajo las cascadas de Main y de Architect y las nubes bajas pasando por debajo; el viento solo se nota de cerca (0,08 de bloque, a propósito suave).

### Medición (informativa, 0029)

| Pose (`--fixture lod`) | F9 | F10a | F10b |
|------------------------|----|------|------|
| overview | `tris=121857 calls=21` | `tris=121857 calls=21` | `tris=124449 calls=23 workerMs=854 frames=1 lod=0/6/6` |
| hero | `tris=383953 calls=21` | `tris=383953 calls=21` | `tris=386833 calls=23 workerMs=795 frames=1 lod=1/11/0` |

`ambient.on`: +312 cuadros en 30 s (igual que F9 y F10a): la flotación, el viento, el rocío y las nubes dibujan dentro del bucle del ambiente. Las dos llamadas nuevas son las dos `InstancedMesh` de `voxel-life`; los puentes y el cubo de trabajo se reconstruyen en cada cuadro del ambiente (costo informado, decisión 3).

### Notas y desvíos
- Viento en `voxelSurface.w < 3` (near y mid): el plan dice `w==1 (near/mid)`, pero mid tiene cubos de 2; se siguió la intención (near/mid). Amplitud 0,08 en vez de 0,06: a 0,06 no se ve ni en `island-close`.
- Gancho DEV nuevo `__aoScene.nudge(dy)` (mueve cámara y objetivo sin salir de la pose de captura), necesario para AC18. `stats().routes[i]` suma `rest` y `offsets`; `stats().spray.islands[i].above` cuenta gotas por encima de su emisor.
- `islandBox`/`hitIsland` no cambiaron (`voxel-camera.ts` fuera de la lista): `index.ts` les pasa la isla con el centro elevado.
- `f10b.float` corre sobre `--fixture lod` porque el guion de islas termina con 4 islas y el criterio pide 7.
- Previo a F10b: con `--frames` los primeros cuadros tras el salto (sin asentar: vuelo o construcción) no siempre son deterministas; `--pose main-close --at 45000 --frames 3` también difiere entre corridas en `4b19d50` (1 de 3). Por eso la lámina del mundo se tomó a `--at 120000`.
- Pendiente: aprobación visual de las láminas (Alejo).

## F10c · Agentes

Sin commit al escribir esto. Cambios: `ui/src/scene/voxel-agents.ts`, un personaje de cubos por isla visible en **una sola** `InstancedMesh` de `BoxGeometry(1, 1, 1)` (~22 cubos por personaje: piernas con zapatos, torso con franja, brazos con manos, cabeza cúbica con ojos, pelo, sombrero o herramienta por rol, «!» de 2 cubos, «z» de 3), `AGENT_SCALE = 2` (≈3,6 bloques con sombrero). La pose es función pura de `phase` (12 pasos/s): `agentState(model)` → `agentSpots(recipe)` → `walkLoop` → `loopSample(t)` → `agentPose(...)`. Estados: `work` → camina entre puestos (1,2 bloques/s, paso visible: piernas ±0,6 rad por zancada de 0,55, brazos opuestos, rebote) y en cada puesto «trabaja» 2–4 s (brazo que martilla); «En espera» → sentado con «!» amarillo que rebota y saluda con el brazo; otra espera («Inactivo», «Con error») → sentado y respirando; `done` → duerme boca arriba con tres «z» que suben. Sin personaje en islas `far`, antes del primer dibujo ni mientras se construyen. Siguen la flotación de F10b (`lifts`) y, en detalle `mid`, se paran sobre los cubos de 2 (`coarseRaise`). «Personajes» apagado, ambiente apagado o movimiento reducido: pose quieta (el caminante de pie en su primer puesto, el «!» y las «z» quietos) pero dibujada. Todo dentro del `ambientLive` existente: ningún bucle nuevo.

Aspecto por rol (receta de la isla), sin rojo: Main corona dorada y túnica violeta; Architect casco amarillo, camisa azul y plano enrollado; Coder gorra azul, camisa naranja y llave; Tester gorra verde y tablilla; Debugger gorro cian con auriculares; Docs boina y libro; Explore sombrero de explorador y catalejo; el resto capucha gris. Piel y pelo por semilla del id (4 tonos cada uno).

Puestos (decisión 7, con dos ajustes para que se vean): celdas con tope de tierra, piedra o madera, 4 de aire encima y 3 bloques debajo (suelo, no techo), la más alta por columna, componente 4-vecina con |Δh| ≤ 1. De las componentes de ≥8 celdas gana la que tiene **más celdas abiertas** (nada sube por encima de ~37° en 7–8 de 8 direcciones hasta 6 celdas; si ninguna isla tiene 8, se baja a 7, 6, 5), no la más cercana al centro: en Main la más cercana era una terraza entre torres y en Coder un callejón, y el personaje no se veía. El primer puesto es la celda abierta más cercana al centro, los demás (hasta 4, a ≤12 pasos) por muestreo del más lejano con semilla, sólo celdas abiertas mientras haya; caminos BFS. El que duerme se acuesta en el primer puesto (o la celda más central) con lugar para el cuerpo a lo largo de un eje.

### Criterios

| AC | Resultado |
|----|-----------|
| AC1 | `npm run typecheck && npm run build` → `exit=0` |
| AC2 | `test:world` (9), `test:chat` (6), `test:kit` (60), `test:citadel` (25), `test:roles` (104), `test:motion` (13 `CHECK`, +3 de F10c): sin `FAIL` ni `SUITE_FAIL`. `test:ambient` en cuatro tandas (F9, F10a, F10b, F10c + `f10.reduced`), `exit=0` las cuatro: 27 `CHECK … ok` (11 + 7 + 6 + 3), `ambient.on` **+312** cuadros/30 s (igual que F9–F10b) |
| AC3 | dos corridas `--fase f10c`: `exit=0`, `overlap=0` en las 4 poses, hashes iguales (tabla abajo) |
| AC4 | `CHECK ambient.reduced ok` (+0) y `CHECK f10.reduced ok`: +0 cuadros, `live` todo en false, `lifts` 0, `wind` 0, rocío 0 y **los personajes en la misma posición (y el «!») en t y t+10 s**. `relay`/`events.active` llegan con F10d |
| AC5 | `grep EffectComposer…` → `n=1`; `grep -l "qa-ambient|__aoScene|qa-motion|setMotionOverride" dist/assets/*.js` → `n=1` |
| AC6 | `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC7 | `voxel-life.ts`, `voxel-agents.ts`, `index.ts`: ninguna geometría salvo `BoxGeometry(1, 1, 1)` (los personajes usan la del índice) → `n=1` |
| AC8 | `--pose hero --at 80000` → `accentPct=0.000`; `--at 45000` → `accentPct=0.001` (los personajes no cuentan en `visibleWork`); `CHECK palette.nored ok (2/3 módulos, 52 tonos de personajes)`: además de los hex del archivo, el caso recorre `AGENT_TONES` (todos los estilos, pieles y pelos) |
| AC9 | `--fixture lod --pose overview,hero` → `exit=0`; tabla abajo |
| AC23 | `CHECK f10c.count ok`: guion de islas asentado (640×400) 1 personaje = 1 isla near/mid de 4; `--fixture lod --pose overview`: 12 islas `far`, 0 personajes. `stats().agents` lista sólo los dibujados (`visible` siempre true) |
| AC24 | `CHECK f10c.states ok`: `main-close`, de 45 000 a 50 000 las 2 islas `work` a la vista (en 640×400 las demás son `far`) tienen `walk`, recorren **3,0–5,8** bloques y en cada muestra su celda es de su componente caminable (`walkable`; los puestos están en `spots`); a 65 000 (`island-close`) Main `sit` con `bang=true` y la y del «!» toma **20** valores en 2 s, Architect `sleep`; eligiendo en la barra la sesión en pausa (su Main dice «Inactivo») queda `sit` sin «!» |
| AC25 | `capture-web --fase f10c --pose main-close`: `agents=main:walk:13.6` (≥12 px; alto pies→sombrero) y el personaje se ve sobre Main (lámina de personajes, fila 1). La métrica `agents=` es nueva en la línea de `capture-web` |
| AC26 | `CHECK spots.edge ok`: receta sintética de hojas (sin celdas caminables) → 1 puesto en el tope central sin excepción; con 1 puesto el personaje queda parado (misma posición y misma pose en t = 0; 3,5; 11; 47,25). `CHECK spots.walk ok`: plataforma de pasto 9×9 → 4 puestos, el lazo nunca sale de las celdas, **1,19** bloques/s. `CHECK agents.state ok`: work/«En espera»/«Inactivo»/«Con error»/done → walk/sit!/sit/sit/sleep |
| AC27 | `CHECK f10c.toggle ok`: con `agents:false`, 2 personajes con x y z idénticas en t y t+5 s y `moving=false`; a 65 000 el «!» sigue dibujado y quieto respecto del personaje |
| AC28 | `--fase f10c --pose main-close --at 45000 --frames 8 --step 250`: tres variantes entre corridas: `sha256=3d22af512520859d0c9496330cc7fe4e732de495bc4afeac0fed189cb81c9e01` (≥5 veces), `bcf3b07feac5…` (≥4) y `b93d0b621846…` (1); hubo pares seguidos iguales y distintos. Sólo difieren los cuadros 00–04 (las islas todavía se construyen tras el salto); 05–07 iguales siempre. Es el defecto previo anotado en F10b (`--at 45000 --frames 3` ya difería en `4b19d50`); no viene de los personajes, que dependen sólo de `phase`. Copia (variante `3d22…`) en `/mnt/project-files/visual/f10c-seq.png`. **Parcial** |

### Capturas (1280×800, reloj falso, `--at 45000`)

| Pose | sha256 (dos corridas) | overlap | personajes (`agents=`) |
|------|------------------------|---------|------------------------|
| hero | `bdc89043ec2a…` | 0 | main walk 11,5 px, architect sleep 3,6, coder walk 12,9, tester walk 12,8 |
| overview | `83a35067b27b…` | 0 | 9,2 / 3,0 / 10,1 / 10,1 |
| main-close | `8c447e32bbe5…` | 0 | 13,6 / 4,2 / 15,6 / 15,5 |
| island-close | `662bceff89d8…` | 0 | 36,9 / 10,5 / 155,7 / 116,6 |

(El que duerme mide poco en alto porque está acostado.)

Láminas:
- Pedidas para revisar: `--pose island-close --at 120000 --frames 9 --step 250` (`3129e5b81ffa…`, igual en dos corridas) y `--pose main-close --at 120000 …`: a 120 000 sólo Main espera (sentado con «!») y los demás duermen; a la escala de la lámina (426×266) los personajes miden 4–5 px, así que se revisaron recortados a tamaño real.
- Lámina de personajes para Alejo, `/mnt/project-files/visual/f10c-agents-sheet.png` (recortes de 56×56 px de capturas a 1280×800, ampliados ×5, 6 cuadros por fila): Main caminando (45 000, cada 250 ms, se ve el paso alternado), Coder en su puesto martillando (41 000, cada 400 ms; asoma tras un farol), Main sentado con «!» que rebota (65 000) y Architect dormido con las «z» subiendo (65 000, `island-close`). Armada con un script temporal fuera del repo (mismo método que `--frames`).

### Medición (informativa, 0029)

| Pose (`--fixture lod`) | F9 | F10b | F10c |
|------------------------|----|------|------|
| overview | `tris=121857 calls=21` | `tris=124449 calls=23` | `tris=125769 calls=24 workerMs=788 frames=1 lod=0/6/6` |
| hero | `tris=383953 calls=21` | `tris=386833 calls=23` | `tris=389389 calls=24 workerMs=976 frames=1 lod=1/11/0` |

Una llamada más (la `InstancedMesh` de personajes) y ~12 triángulos por cubo. `ambient.on`: +312 cuadros en 30 s, igual que antes: los personajes se mueven dentro del bucle del ambiente. Los puestos se calculan una vez por isla y receta (Main, la más grande, recorre sus bloques una vez).

### Notas y desvíos
- «Esperando respuesta» sigue saliendo de `statusText === "En espera"` (`WAITING_TEXT`), sin tocar `view-models.ts` (respuesta de Alejo).
- Elección de la componente por celdas abiertas en vez de «la más cercana al centro» (ver arriba) y los 3 bloques de suelo y 4 de aire (el plan pedía 2 de aire): con 2 de aire y sin «abierto» los personajes caían en techos, chimeneas, terrazas entre torres y bajo copas de árboles. `pine` (hojas de pino) y `terracotta`/`brick` (techos) no son caminables.
- Islas muy construidas (Coder): sólo tienen calles entre casas; el personaje se ve en su jardín pero a ratos camina detrás de los techos según el ángulo. La isla de Explore es un bosque: sus únicas celdas abiertas son un saliente de 8 celdas en el borde.
- Una isla `work` con un solo puesto queda parada sin el gesto de martillar (AC26 «quieto parado»).
- `stats().agents[i]` suma `cell`, `walkable`, `spots`, `bangY`, `moving` y `screen` (caja en pantalla) a lo que pedía el plan; `capture-web` imprime `agents=<id>:<estado>[!]:<px>` (AC25 «en la métrica»).
- `f10c.states` y `f10c.toggle` usan las poses `main-close`/`island-close` porque en el overview de 640×400 las islas satélite son `far` (sin personaje, AC23).
- Pendiente: aprobación visual de las láminas (Alejo).

## F10d · Eventos

Sin commit al escribir esto. Cambios: `ui/src/scene/voxel-events.ts` (nuevo), dos `InstancedMesh` de `BoxGeometry(1, 1, 1)` (sólida y brillante, `count=0` sin eventos): **polvo** al subir una isla (30 migas que caen del fondo durante la subida y un anillo de 22 cubos que se abre al llegar), **mensajero** (pájaro de 5 cubos —cuerpo, cabeza, pico, dos alas con aleteo función del avance— a escala 2, con el paquete dorado o violeta colgando, sobre los puntos elevados del puente) y **chispas** (22 estrellas de dos barras, oro/violeta/blanco/celeste, que suben, se abren y titilan) donde aterriza un paquete devuelto. `voxel-motion.ts`: `RISE_MS 1400`, `RISE_DEPTH 18`, `DUST_MS 600`, `TRAVEL_MS 1100`, `SPARKLE_MS 700`, `SINK_MS 900`, `SINK 1.2`, `REVIVE_MS 600`; `eventStep`/`eventProgress` (avance desde el inicio, redondeado a pasos de 1/12 s: termina a ±42 ms de su largo), `riseLift`, `sinkLift`, `markEvent`/`markLift`/`markDim`/`markMoving` (estado `done` por isla) e `islandLift = flotación + subida + hundido`. `voxel-islands.ts`: `apply(island, cut, dim)` funde el tinte de trabajo a `dormant` (las ventanas se apagan desde la mitad), `tint(id)`, `TINTS`. `index.ts`: `TRAVEL = TRAVEL_MS`, la subida arranca con `island.building` (el corte de 0028 sigue encima), el paquete viaja en el pájaro (el cubo suelto del paquete ya no se dibuja; el haz dorado/violeta del puente sigue), chispas en la llegada de cada `return`/`report`, `doneAt` al pasar a `done` en `setWorld` (ya `done` al aparecer → hundida sin animación; `done → work` sube en `REVIVE_MS`), eventos y hundidos en `shouldAnimate` y **a 60 fps** mientras duran (`EVENT_WAIT`, decisión 9; antes iban a la cadencia del ambiente y el hundido terminaba ~75 ms tarde), `settled` exige `events.active=0`. Con movimiento reducido o sin ambiente no se registra ningún evento (el `relay` ya no encola) y los hundidos/subidas en curso saltan a su final. `stats().events = { dust, messengers, sparkles, active, total, birds, rising }`, `stats().marks`, `cuts[i].tint/dim`, `tints`.

### Criterios

| AC | Resultado |
|----|-----------|
| AC1 | `npm run typecheck && npm run build` → `exit=0` |
| AC2 | `test:world` (9), `test:chat` (6), `test:kit` (60), `test:citadel` (25), `test:roles` (104), `test:motion` (17 `CHECK`, +4 de F10d: `events.lengths`, `rise.lift`, `sink.preloaded`, `sink.revive`): sin `FAIL` ni `SUITE_FAIL`. `test:ambient` en tres tandas (F9 + F10a, 16 casos; F10a–F10c, 10; F10d + reducidos, 7, repetida tras los últimos cambios): 32 `CHECK … ok`, `ambient.on` **+312** cuadros/30 s (igual que F9–F10c: los eventos del guion caen fuera de esa ventana). `f10b.texture` falló al principio (8,23 %): las islas `done` ahora están hundidas (−1,2) y el override las movía 1,45; el caso fija primero `setMotionOverride({lift:0})` → `0.030 %` |
| AC3 | dos corridas `--fase f10d`: `exit=0`, `overlap=0` en las 4 poses, hashes iguales (tabla abajo) |
| AC4 | `CHECK ambient.reduced ok` (+0); `CHECK f10.reduced ok`: +0 cuadros, `live` todo en false, `lifts` 0 salvo las **3** islas `done` a −1,2 (hundido final, sin animación), `wind` 0, personajes quietos, y un `relay` de prueba deja `events.active=0`, `messengers=0`, `sparkles=0` en el mismo cuadro sin sumar a `total` |
| AC5 | `grep EffectComposer…` → `n=1`; `grep -l "qa-ambient|__aoScene|qa-motion|setMotionOverride" dist/assets/*.js` → `n=1` |
| AC6 | `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC7 | `voxel-{life,agents,events}.ts`, `index.ts`: ninguna geometría salvo `BoxGeometry(1, 1, 1)` → `n=1` |
| AC8 | `--pose hero --at 80000` → `accentPct=0.000`; `--at 45000` → `accentPct=0.001`; `CHECK palette.nored ok (3/3 módulos, 52 tonos de personajes)` (ahora incluye `voxel-events.ts`: polvo marrón, pájaro blanco/gris-azul con pico dorado, paquetes oro/violeta, chispas oro/violeta/blanco/celeste) |
| AC9 | `--fixture lod --pose overview,hero` → `exit=0`; tabla abajo |
| AC29 | `CHECK f10d.rise ok`: Architect (spawn 10 009) arranca en **−18,0** (≤ −16,2) con corte de aparición, llega a su flotación a **1 396 ms** (±50 de 1 400), subida monótona, `dust>0` en todas las muestras hasta 1 400 ms (máx. 32 cubos) y 0 desde 2 000 ms, `total.rise` +1 |
| AC30 | `CHECK f10d.messenger ok` (spawn 30 057): `messengers=1` sin cortes de 875 a 1 975 ms tras el spawn (≈1 100 ms con muestras cada 25 ms; el pájaro sale al terminar la construcción del puente, 860 ms), a ≤**1,37** del punto elevado más cercano de su ruta, 0 después, `total.messenger` +1 |
| AC31 | `CHECK f10d.sparkle ok` (vuelta 20 298): llegada a 1 150 ms, chispas de 1 175 a 1 800 ms (máx. 22), 0 desde llegada + 700 ms |
| AC32 | `CHECK f10d.sink ok`: Architect 0 → −1,2 a **900 ms** (±50), monótono, tinte `#ffffff` → `#e4e5e9` a mitad → `#afb5c0` = `dormant`, `dormant=true`, `dim=1`. `CHECK sink.preloaded ok` (ya `done` al aparecer → −1,2 y tinte apagado sin animación; sin animación también salta) y `CHECK sink.revive ok` (−1,2 → 0 en 625 ms ≤ 600 + 42; desde la mitad del hundido arranca de su profundidad) |
| AC33 | `CHECK f10d.end ok` (`qa-ambient=0`): subida + mensajero + pulso, y vuelta + chispas + hundido: `settled=true` y `events.active=0` a fin + 500 ms, luego +0 cuadros en 7,1 s y 7,3 s (hasta el siguiente evento del guion); `relay` a mano después del guion: +0 en 30 s |
| AC34 | `--pose hero --at 10009 --frames 12 --step 150` dos corridas (y cuatro más antes de aclarar las chispas, que no caen en esa ventana): `sha256=c5e21115b3c9…` todas. Copia en `/mnt/project-files/visual/f10d-seq.png` |

### Capturas (1280×800, reloj falso, `--at 45000`)

| Pose | sha256 (dos corridas) | overlap |
|------|------------------------|---------|
| hero | `0dd4f83a4bce…` | 0 |
| overview | `41758fd01b73…` | 0 |
| main-close | `3c74752894fb…` | 0 |
| island-close | `16427cf8bc03…` | 0 |

A 45 000 no hay eventos en curso; Architect (`done`) se ve hundido 1,2 y apagado como antes (el tinte final es el mismo `dormant` de F9).

Láminas:
- `--pose main-close --at 10009 --frames 9 --step 150` y `--at 20200 --frames 12 --step 150`, revisadas recortadas a tamaño real: la isla sube con el corte por capas y migas que caen; el pájaro se lee (alas arriba/abajo, cuerpo blanco) a ~4 px por bloque; las chispas primero eran pálidas sobre las nubes y casi no se veían: se pasaron a oro/violeta/blanco/celeste más saturados, tamaño 2,6 y alcance 2,5–8,5, y ahora se leen como un estallido en la punta del puente de Main.
- Lámina de eventos para Alejo, `/mnt/project-files/visual/f10d-events-sheet.png` (recortes de 500×320 de `main-close` a 0,6): fila 1, subida de Architect (10 159 → 11 509 ms: corte, subida, polvo, pájaro saliendo de Main); fila 2, hundido y apagado de Architect y vuelta con mensajero violeta y chispas (20 350 → 21 850 ms). Armada con un script temporal fuera del repo.

### Láminas deterministas (`--frames`)

Las láminas tenían cuadros distintos entre corridas desde F10b (cuadros 00–04 con islas a medio construir; ver AC28 de F10c). Causa encontrada: con el reloj falso de Playwright, `performance.now` y la grilla de `requestAnimationFrame` quedan desfasados 1–2 ms entre corridas según los tiempos de carga (dibujos en …9902, 9998… en una corrida y …9996, 10012… en otra), y un corte de construcción o una subida tomados 1 ms aparte son otra imagen. Pasar el reloj en pasos fijos de 16 ms no alcanzaba (lo empeoraba). Arreglo, sólo en `capture-web.mjs` con `--frames`: un `addInitScript` que cuenta `performance.now` desde el `Date.now` falso y pone `requestAnimationFrame` en una grilla fija de 16 ms con temporizadores falsos; además los últimos 12 s antes de `--at` se reproducen con `runFor` (sin salto). Resultado: 5/5 corridas iguales del cuadro 0 a 10 159 ms (antes 3 variantes en 6) y 6/6 de la lámina AC34. Los hashes de láminas de F10a–F10c anotados arriba cambian con este arreglo (la grilla de cuadros es otra); las capturas asentadas (AC3) no usan el gancho y no cambian.

### Medición (informativa, 0029)

| Pose (`--fixture lod`) | F9 | F10c | F10d |
|------------------------|----|------|------|
| overview | `tris=121857 calls=21` | `tris=125769 calls=24` | `tris=125769 calls=24 workerMs=724 lod=0/6/6` |
| hero | `tris=383953 calls=21` | `tris=389389 calls=24` | `tris=389389 calls=24 workerMs=672 lod=1/11/0` |

Sin eventos en curso las mallas de eventos tienen `count=0` y no suman llamadas ni triángulos. `ambient.on`: +312 cuadros/30 s. Durante un evento la escena dibuja a ~60 fps (lámina: ~9 cuadros por 150 ms) y vuelve a la cadencia del ambiente (o a 0 con el reposo) al terminar (AC33).

### Notas y desvíos
- Eventos a 60 fps con `EVENT_WAIT = 1000/60 − 3` (decisión 9); los paquetes y construcciones siguen con la espera previa.
- El cubo suelto del paquete se quitó de `updateEffects`: lo lleva el pájaro. La llegada (pulso, `arrived`) sigue en `index.ts`.
- `test-ambient.mjs`: `f10.reduced` ahora espera las islas `done` en −1,2 (AC4 «salvo el hundido final») y prueba el `relay`; `f10b.texture` fija `lift:0` antes de la primera captura (ver AC2).
- Memoria: decisión registrada en `docs/decisions/0030-animacion-interruptores-elevacion-eventos.md`; lecciones (hash de textura en coordenadas de mundo; desfase de `performance.now`/rAF con el reloj falso) en `docs/lessons-learned.md`.
- Pendiente: aprobación visual de las láminas (Alejo).
