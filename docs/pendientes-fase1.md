# Pendientes de la Fase 1 voxel

Lista viva de lo que falta cambiar o revisar. Actualizada el 2026-12-16, sobre la rama `fase1-ui-limpia`.

## Visual: después de que Codex termine su refactor

1. ~~**Opciones (el panel donde se activa el control) con la tipografía vieja.**~~ HECHO en C7 (`0063d3d`, `c52e46e`); el tester lo dio PASS. Detalle menor: asoma algo de contenido en el hueco de 12 px debajo del encabezado.
   - Hoy toda la capa `#view` hereda `font-family: var(--sans)` del `body` (`styles.css:9`); solo las capas voxel usan Monocraft.
   - Hay que pasar Opciones al estilo voxel: Monocraft, cajas cuadriculadas, botones de bloque.
   - Dueño según el handoff: Codex (DOM y clases de `options.ts`). El usuario prefiere que lo haga Claude cuando Codex libere los archivos visuales. Acordarlo en la nota antes de tocarlo.
2. ~~**Consumo: mismo problema que Opciones.**~~ HECHO en C7.
   - Revisar `usage-panel.ts` y pasarlo al estilo voxel.
3. ~~**Unir el refactor visual de Codex.**~~ HECHO: `83da3a2` une b979d98. La QA final dio PASS.
   - Rama `codex/voxel-islas-castillo-cielo` en `agent-office-graphics`, con castillo con patio y cielo atmosférico (AC240–AC249 de Codex).
   - Se une cuando Codex lo commitee y lo verifique. Después se repite la QA conjunta (J-AC1 a J-AC3) y se rehacen las 4 capturas.
4. ~~**Revisar «recién» en los carteles.**~~ HECHO: sin superposiciones ni recortes.
   - Los carteles de islas, el casillero y la esquina dicen «recién» en vez de «<1 m» (commit `3949f04`). Es más ancho que antes.

## Datos y lógica (Claude)

5. ~~**Verificar los arreglos de `e31594f`**~~ HECHO: el tester los dio PASS en el ciclo 2. El cambio de Opciones tarda 117 ms.
   - Opciones pasa de «APAGADO» a «ACTIVO» sin reiniciar la app;
   - una delegación sin agente resuelto muestra un nombre de rol legible.
6. ~~**Aviso de «No se pudo dar por terminada».**~~ HECHO (`8df9210` y `5eb2e1b`): ahora sale en menos de 0,4 s.
   - Hoy aparece unos 7 s después del clic, porque queda en cola detrás de las líneas del chat.
   - Darle prioridad para que salga enseguida.
7. **Cierre inesperado sin explicar.**
   - En una medición de reposo con `ambientFps:0`, la app se cerró sola una vez: sin log y sin evento de Windows.
   - No se reprodujo. Si vuelve a pasar, investigarlo con el debugger.
8. ~~**Fixture: regrabar `ui/src/dev/islas.ndjson` desde el núcleo real (D2).**~~ HECHO en `4d0fdf9` con `scripts/record-fixture.mjs`. En `041c905`, una delegación sin id se resuelve por rol.
   - Hoy está escrito a mano. Coincide con los eventos reales, pero conviene regrabarlo.

## Sin probar todavía

9. **Expansión (V-AC15):**
   - que las islas terminadas se archiven al pasar `max_done_shown`;
   - la distancia de un subagente de otro subagente (se ve bien en las capturas, pero no se midió).
10. **Presupuestos con exactamente 12 islas.**
    - El simulador llegó a 10.
11. **Presupuestos con sesiones reales**, no simuladas.
12. **Aprobar o rechazar con el control activo pero Agent Office cerrado.**
13. **Contraste del HUD en vivo.**
    - Solo pasó el chequeo estático de tokens.

## Antes de llevar a `main`

14. ~~**Hacer QA conjunta final** con todo unido y aprobar las capturas.~~ HECHO: QA final PASS y capturas aprobadas por el usuario el 2026-12-16 (J-AC3 y F1-AC28).
15. **Escribir los registros de decisión** propuestos (0021–0025 y 0027) y las lecciones del plan.
16. ~~**Reinstalar la app y verificar que el exe instalado cambió.**~~ HECHO el 2026-12-16 desde 5dac9ec. El exe instalado tiene el bundle nuevo (`index-B8G466Z5.js`).
17. ~~**Push y PR a `main`**~~ HECHO: PR #7 abierto el 2026-12-16 con aprobación del usuario. Logo nuevo de islas (`scripts/make-logo.py`) sumado al PR.
