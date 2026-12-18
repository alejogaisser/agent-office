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
