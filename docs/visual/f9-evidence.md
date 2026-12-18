# F9 · Evidencia: cielo de día, atardecer opcional y ambiente en reposo

Rama `visual/f9` sobre F8c (`d3f59f9`), sin commit. Plan: [f9-plan.md](f9-plan.md). Capturas en `target/qa-visual/` (no entran al repo); copias para Alejo en `/mnt/project-files/visual/f9-hero-dia.png`, `f9-hero-atardecer.png` y `f9-main-close-dia.png`.

## Criterios

| AC | Resultado |
|----|-----------|
| AC1 | `npm run typecheck && npm run build` → `exit=0` |
| AC2 | `test:world`, `test:chat`, `test:kit`, `test:citadel`, `test:roles`: ninguna línea `FAIL` ni `SUITE_FAIL` |
| AC3 | `CHECK ambient.on ok`: **+312 cuadros en 30 000 ms** con `ambientFps` 12 (≈10,4 fps con el rAF falso), `ambientLive=true`, `settled=true` |
| AC4 | `CHECK ambient.off ok` y `CHECK ambient.fps0 ok`: +0 y `ambientLive=false` |
| AC5 | `CHECK ambient.reduced ok`: +0 |
| AC6 | `CHECK ambient.minimized ok`: +0 minimizada, +53 en los 5 000 ms siguientes al restaurar |
| AC7 | `CHECK rest.inertia ok` (arrastre de 200 px que gira la cámara 180°, +0, `flying=false`, `settled=true`) y `CHECK rest.flight ok` (Inicio arranca un vuelo; +0 después) |
| AC8 | `CHECK atmosphere.invalid ok` (`"neon"` → `dia`, sin errores de página); `capture-web --sky neon` → `exit=2` |
| AC9 | `CHECK atmosphere.switch ok`: `atmosphere=atardecer`, `fog=#76598a` = `ATMOSPHERES.atardecer.fog.color`, `localStorage` guardado, +1 cuadro con `?qa-ambient=0`, `glow` 1 → 1,8 |
| AC10 | dos corridas `--fase f9`: `exit=0`, `atmosphere=dia overlap=0` y hashes iguales (tabla abajo) |
| AC11 | dos corridas `--sky atardecer`: `exit=0`, `atmosphere=atardecer overlap=0` y hashes iguales |
| AC12 | `--at 80000` (sin trabajo, fin del guion): `accentPct=0.000`; `--at 45000` (con trabajo, el de F8): `accentPct=0.001` (>0 y ≤0,3). Imagen: ver «Lo que muestran las capturas». Aprobación contra `ref1`: pendiente de Alejo |
| AC13 | `glow` 1 en día y 1,8 en atardecer (AC9). Tono de la cascada de Main, recorte `(738,520)–(750,620)` de `main-close`: día `rgb=(57,129,138)` **186,2°**; atardecer `rgb=(61,107,132)` **200,9°** (la niebla violeta lo corre al azul; ver brechas) |
| AC14 | `CHECK sky.rotates ok`: el píxel más brillante de la franja superior pasa de x=225 a x=387 al girar la órbita 90°; dos capturas en el mismo azimut dan el mismo hash |
| AC15 | `--fixture lod --pose overview,hero`: `exit=0` (tabla V-AC12) |
| AC16 | `grep EffectComposer|UnrealBloom|postprocessing ui/src` → `n=1` |
| AC17 | `grep -l "qa-ambient|__aoScene" dist/assets/*.js` → `n=1` |
| AC18 | `TOKENS ok`, `STYLE ok`, `CONTRAST ok` |
| AC19 | `CHECK options.sky ok`: clic en «Atardecer» cambia el tema y `aria-pressed`; foco + Enter en «Día» y en «Atardecer»; el tema se mantiene al recargar |

Comando de las comprobaciones de escena: `cd ui && npm run test:ambient` (11 `CHECK … ok`, `exit=0`).

## Capturas (1280×800, reloj falso, `--at 45000`)

| Captura | sha256 | métricas |
|---------|--------|----------|
| `f9-hero.png` | `81ba2902a81aba04…` | `tris=179023 calls=13 islands=4 labels=3 overlap=0 accentPct=0.001 frames=26` |
| `f9-overview.png` | `83b6d64f68f820de…` | `tris=59267 calls=13 labels=4 overlap=0 frames=68` |
| `f9-main-close.png` | `ee3855dc4d128615…` | `tris=179023 calls=13 labels=3 overlap=0` |
| `f9-island-close.png` | `a32900f2ee079b56…` | `tris=78499 calls=13 labels=1 overlap=0` |
| `f9-atardecer-hero.png` | `1aeaf95dad76fdb6…` | igual geometría que día |
| `f9-atardecer-overview.png` | `64c493bd214649bb…` | |
| `f9-atardecer-main-close.png` | `da4673798d27396a…` | |
| `f9-atardecer-island-close.png` | `decb637d59a7812e…` | |

Láminas: `target/qa-visual/f9-vs-ref1.png` (`compare-ref.mjs --ref 1 --pose hero`) y `f9-atardecer-vs-ref2.png` (armada a mano con PIL: `compare-ref.mjs` no conoce `--sky`).

## V-AC12 con 12 islas (informativo, 0029)

| | F8 (`d3f59f9`, mismo equipo) | F9 |
|---|---|---|
| overview | `tris=121859 calls=22 workerMs=896 frames=1 lod=0/6/6` | `tris=121857 calls=21 workerMs=1068 frames=1 lod=0/6/6` |
| hero | `tris=383955 calls=22 workerMs=855 frames=1 lod=1/11/0` | `tris=383953 calls=21 workerMs=953 frames=1 lod=1/11/0` |

El cielo pasa de fondo horneado a un triángulo por cuadro: una llamada menos y 2 triángulos menos; el costo nuevo es de GPU por píxel (≈20 evaluaciones de ruido debajo del horizonte), no medido en Windows (F11). `workerMs` varía ±150 ms entre corridas.

## Lo que muestran las capturas

- **Día (`f9-hero`, `f9-main-close`)**: debajo de las islas hay un mar de nubes blanco con huecos celestes, más difuso hacia arriba de la imagen. La luz es clara y cálida: sombras del sol nítidas en Main (torres sobre el patio) y en Architect (`island-close`), AO visible en rincones y bajo cornisas, verde fresco, agua turquesa en las cascadas, faroles dorados en las puntas de las agujas y ventanas amarillas en Coder. La isla más lejana (Tester, a la derecha) se aclara un poco hacia el blanco. Contra `ref1`: la paleta coincide (blanco y celeste, sin violeta); la diferencia más grande es que la pose `hero` mira hacia abajo y no entra el horizonte ni la franja de cielo azul que `ref1` tiene arriba, así que el cuadro es casi todo mar de nubes. Las islas se ven más nítidas y saturadas que en `ref1`, con menos perspectiva aérea.
- **Atardecer (`f9-atardecer-hero`)**: el mar de nubes es durazno con huecos violetas, las islas quedan teñidas de lila y los emisivos brillan más (`glow` 1,8). Con la cámara baja mirando al sol aparece un cielo naranja y rosa con nubes altas iluminadas, más cerca de `ref2` que el violeta de F8, aunque sin rayos de sol ni el dorado intenso de `ref2`. En `hero` tampoco entra el horizonte.
- Aprobación visual: pendiente de Alejo (AC12).

## Iteraciones visuales

1. Primer cielo por dirección: mar de nubes casi uniforme, se leía como niebla blanca.
2. Mar de nubes con escala mayor, relieve por gradiente (lado al sol y lado en sombra) y huecos celestes: aparece profundidad, parecido a la mitad inferior de `ref1`.
3. Más contraste en el relieve y textura fina; huecos más azules; neblina un poco más densa a lo lejos.
4. Atardecer: del rosa-violeta al durazno (mar `#ffc596`, halo `#ff9a52`, horizonte y niebla `#76598a`).
5. Vista baja (fuera de las poses): el cielo sobre el horizonte se veía lavado y había un corte en el horizonte del atardecer; el degradado llega antes al azul, la banda cálida del lado del sol se aplica sobre cielo y nubes por igual (sin corte) y bajó la cobertura de nubes altas. Hemisferio de día 1,0 → 1,2 para levantar las caras en sombra sin perder AO.
6. Determinismo: la deriva de las nubes, el pulso de la amatista y el latido de trabajo pasan a 12 pasos por segundo (como el agua), porque el reloj falso de Playwright cae con ±3 ms de diferencia entre corridas y el atardecer cambiaba 1 LSB en algunas corridas.

## Notas

- El ambiente en reposo de la app real lo enciende `main.ts` (sin cambios): con sesión elegida, ventana visible y sin capa abierta. En el fixture el chat sigue leyendo las líneas del guion y cada orador mueve la cámara; `test:ambient` espera a que termine antes de medir.
- `AMBIENT_DEBUG=1 node scripts/test-ambient.mjs <caso>` imprime los cuadros segundo a segundo.
