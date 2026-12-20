# B1-5 · README sin promesas falsas de consumo

## Handoff

- **Objetivo:** que el README (repo público) diga lo que la app consume de verdad, con números medidos, en vez de «keeps RAM and CPU use low».
- **Archivos:** `README.md` (líneas 5 y 150 como máximo, más un párrafo corto de «Resource use») y este plan. Nada de código ni de tests.
- **Fuera de alcance:**
  - La frase de cadencia («about 24 frames per second…») y la fila de `ambientFps`: las cambia B1-2 (GPU en reposo, carril de Codex) cuando se mergee. Si B1-2 no las actualiza, las ajusto en un PR aparte después de su merge, con sus números.
  - Reabrir los presupuestos de RAM y CPU (ADR 0004 y 0029). Eso lo decide Alejo; acá solo se informa.

## Números a usar (medidos, release Tauri, 1670×940 lógicos al 150 %, Intel Arc 140T)

| Escena | Condición | RAM privada (proceso + WebView2) | CPU del árbol | Fuente |
|---|---|---|---|---|
| 6 islas | reposo | 709 MB final / 728 MB pico | 1,6 % | línea de base B1-2 de Codex, `d077d41` |
| 6 islas | moviendo la cámara | 716 / 757 MB | 5,1 % | ídem |
| 6 islas | minimizada | 674 MB | 0,02 % | ídem |
| 12 islas | reposo | 923 / 926 MB | 1,7 % | informe F11 |
| 12 islas | moviendo la cámara | 916 / 919 MB | 5,4 % | ídem |

Casi toda la RAM es del proceso GPU de WebView2; el host en Rust es una parte mínima (ADR 0004).

## Texto propuesto

- **Línea 5:** «…It only reads local files, never calls a model, and keeps RAM and CPU use low.» → «…It only reads local files and never calls a model. It is not a lightweight app: see [Resource use](#resource-use).»
- **Sección nueva «Resource use»** (después de «Build and run»): la tabla de arriba resumida en 3 líneas (rango 700–930 MB según cantidad de islas, CPU 1,5–5,5 %, minimizada sin dibujar), en qué máquina y condiciones, que casi todo es WebView2, y cómo medirlo uno mismo con `scripts/measure-resources.ps1`.

## Criterios de aceptación

- **B1D-AC1:** `grep -niE "keeps? (RAM|memory|CPU)|low (RAM|memory)|lightweight" README.md` no devuelve ninguna promesa de bajo consumo (solo la frase que lo niega).
- **B1D-AC2:** cada número de consumo del README coincide con la tabla de arriba y nombra la condición (islas, reposo o cámara, máquina). Ningún número sin fuente.
- **B1D-AC3:** la sección dice cómo medir (`measure-resources.ps1` con `-SampleMemory`) y el comando funciona tal como está escrito (lo corro contra un release).
- **B1D-AC4:** el diff toca solo `README.md` y `docs/plan/b1-docs.md`; la CI (`rust` y `ui`) queda en verde.
- **B1D-AC5:** el ancla `#resource-use` funciona en GitHub (lo veo en la vista del PR).

## Riesgos

- Los números cambian con la GPU, la resolución y las islas: por eso van como «medido en», no como garantía.
- Si B1-2 baja la GPU pero no la RAM, la tabla sigue valiendo; si cambia la RAM, se actualiza con su CIERRE.
- `README.md` también lo toca #26 (sección de roles): son líneas distintas, sin conflicto esperado; si hay conflicto al mergear, se rebasea.
