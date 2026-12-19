# Fixes · handoff a la sesión local (Windows)

Rama `visual/fixes`, apilada sobre `visual/f10` (PR #18). Último commit de la nube: el de este archivo. Todo lo que figura abajo está **commiteado**: no queda nada a medias en el árbol de trabajo. Todavía no hay PR para esta rama.

- **Plan y criterios:** `docs/visual/fixes-plan.md`, con AC1 a AC26.
- **Evidencia por bloque:** `docs/visual/fixes-evidence.md`.
- **Capturas:** están en la carpeta del proyecto (`visual/fixes/`), no en el repo.

## Hecho (verificado en Chromium headless con SwiftShader, sin GPU)

| Bloque | Commit | Qué | Criterios |
| --- | --- | --- | --- |
| fixes-a | 519e16c | Timeout de arranque de 15 s, respaldo en el hilo principal (`voxel-mesh-batch.ts`), aviso «No se pudo preparar el mundo.» + «Reintentar», `stats().boot`, ganchos DEV `?qa-worker=error\|hang\|garbage\|fail-once`, `npm run test:scene` (18→20 checks), limpieza de `vac4` en test-roles | AC1–AC12 pasan |
| fixes-b | 5872b68 | El LOD conserva las piezas finas (chapiteles, mástiles, aspas): `lod.silhouette` pierde 0 celdas. `waterFog` por atmósfera | AC13 y AC15–AC16 pasan. **AC14** (comparación visual) espera a Alejo |
| fixes-c | c58cb53 | Puentes de Main colgantes: pilonos, faroles, cables con flecha y péndolas. Se volvió a hornear solo `observatorio.rle`. `waterTint` al atardecer: la cascada pasa a 186,5° | AC17–AC20 pasan. **AC21** (lectura humana de los puentes) espera a Alejo |
| fixes-d | 58efec9 | Los 4 bugs de la QA F11: (1) el agua y las nubes quedan quietas con «Mundo vivo» apagado (`worldPhase`); (2) el primer alta de Main baja de 108 a 8 ms, porque la caminata se cachea y se precalcula en el arranque; (3) se borra la escena vieja (`props.ts` y 11 archivos más) y el grep de V-AC1 queda vacío; (4) el pájaro sale 250 ms después de empezar el puente y aterriza a 1.384 ms (≤1,5 s, V-AC6) | AC22–AC26 pasan |

Al cierre de fixes-d también pasan los criterios comunes. Typecheck y build dan exit 0. Pasan todas las suites: world, chat, kit, citadel 27, roles 104, motion 17, scene 20 y ambient 39/39. Los hashes son estables en dos corridas. TOKENS, STYLE y CONTRAST dan ok.

## Lo que falta (para hacer en Windows con GPU)

1. **Re-medir en release lo que la nube solo pudo medir en SwiftShader.**
   - **Alta de Main (hallazgo 2 de F11):** cuánto tarda la primera alta en F3; antes daba 71,7 ms. Para la parte de JS está `node scripts/measure-adds.mjs`. Ojo: `warmupMs` subió entre 100 y 150 ms en el arranque, antes de que se muestre el mundo.
   - **Agua quieta con los 3 interruptores apagados (hallazgo 1):** repetir el recorte de 135×435 que usó la QA de F11.
   - **Tiempos de relevo a islas nuevas (V-AC6):** tienen que dar ≤1.500 ms desde el alta del paquete hasta el pulso.
2. **Aprobaciones visuales de Alejo:**
   - AC14: siluetas en el LOD. Antes y después en `fixesb-*`.
   - AC21: puentes de Main. Antes y después en `fixesc-*`.
3. **Márgenes finos que hay que vigilar si se toca Main:**
   - La caja de pantalla del puente de piedra mide 43 px y el mínimo es 40.
   - `y0` está en 12 y el máximo es 12.
   - Los cables de material `wire` se leen como un enrejado oscuro. Si Alejo lo pide, se puede usar un cable más claro.
4. **Más código muerto que no se tocó:** `debug.ts`, `tooltip.ts`, `renderer.ts`, `lighting.ts` y `tweens.ts`. No tienen geometría prohibida. Conviene borrarlos en un commit aparte.
5. **Para después, fuera de este bloque:**
   - En reposo se dibujan 20 cuadros/s con el 28 % de la GPU (dato de la QA F11). Conviene evaluar bajar la cadencia por defecto.
   - La RAM llega a 922 MB. Es solo informativo, por la decisión 0029.
   - Un aviso cuando aparece una isla nueva fuera de cuadro. Está diferido en el plan.
6. **Cuando esté todo listo,** abrir el PR de `visual/fixes` con base `visual/f10`.

## Notas del arnés

- `node scripts/capture-web.mjs --fase fixes<letra>` imprime `boot=` y `cam=`. Una captura sin `boot=worker` no vale.
- La suite completa de `test:ambient` tarda unos 25 minutos en la nube. En Windows debería tardar bastante menos.
- No hay que editar archivos mientras corre una suite: vite recarga la página y la corrida se rompe.
- La carpeta del proyecto vuelve a codificar los PNG, así que hay que comparar píxeles, no sha256.
