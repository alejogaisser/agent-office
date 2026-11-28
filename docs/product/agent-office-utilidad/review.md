# Revisión del plan: Agent Office útil

Fecha: 2026-11-18. Quinta pasada: correcciones de la revisión visual (US17 a US19).

Verifiqué en `spec.md`:
- AC64, AC65, AC66, AC67, AC72 y AC73;
- en Constraints, «Visible», «Luz de la hora sin frames propios» y «Gráficos» (lista de reemplazos);
- A17, Out of scope 10, AC61, la enmienda de ADR del Build handoff y `## Revisions`.

En `ux/flows.md` verifiqué Dirección visual y su `## Revisions`. Los IDs anteriores se conservan.

## Verdict

**Cerrado.** No quedan hallazgos `blocking` ni `major`.
- F31 está resuelto: la luz de la hora ya no dibuja frames propios con `ambientFps` en 0 ni con los efectos de animación apagados, y el 0 frames de AC30, AC65, AC66 y v2-AC20 se puede probar.
- Los menores F32, F33, F34, F36 y F37 también quedaron resueltos.

La revisión gráfica es coherente con el resto del plan y con los ADR 0001 a 0006. La enmienda del ADR 0004, o un ADR nuevo, queda pedida al architect. Quedan 10 menores de pulido, ninguno frena el build.

## Findings

### Abiertos (solo minor)

| ID | Ruta | Dónde | Qué falta |
|---|---|---|---|
| F17 | spec | AC31; `README.md` | AC31 solo pide reescribir «Nothing is persisted». Faltan las frases del README sobre no hacer nada con la ventana oculta, no modificar nunca `~/.claude`, no usar plugins de Tauri, los archivos que escribe la app, el uso bajo de CPU y la vida en reposo. |
| F18 | spec | AC28 | El filtro de Process Monitor es solo `agent-office.exe`, aunque el criterio dice que incluye los helpers. |
| F19 | spec | Build handoff, fase 3 | La fase 3 no lista AC23 ni AC25. |
| F21 | spec | AC24, Success metrics | La rotación a 1 MB no garantiza 30 días de registro, y la métrica de choques se lee el día 30. |
| F23 | spec | AC17; `ux/flows.md` F4 | AC17 no dice que Main cuenta como agente, no distingue dos agentes con el mismo rol en una sesión, y F4 sigue con «+10 agentes». |
| F24 | spec | AC37, AC42, AC43 | No dice si «única diferencia» es textual o semántica, y falta el caso sin `settings.json`. |
| F25 | spec | Paso 0A | La prueba empieza por el `settings.json` del proyecto, pero el producto escribe en el del usuario. |
| F26 | spec | AC30, AC75 | Falta un tamaño de ventana lateral con el panel abierto, y AC75 mide la legibilidad solo a 1200x760, no a 900x600. |
| F30 | ux | `ux/prototype.html` > datos AG | En los datos de muestra, Main sigue sin «Arranque». |
| F35 | spec | AC65, AC72, AC73 | Siguen chequeos subjetivos: «se ve vida suave», «sin saltos visibles», «sin parpadeos ni bordes dentados visibles». Pesa menos ahora que A17 fija la técnica de sombras. |

### Resueltos

| ID | Severidad | Cómo quedó |
|---|---|---|
| F1–F16 | blocking / major | Resueltos en los ciclos 1 y 2 (ver Revisions del spec). |
| F20, F22, F27, F28, F29 | minor / major | Resueltos en los ciclos 1 y 2. |
| F31 | major | Constraints («Luz de la hora sin frames propios») y AC72: con `ambientFps` en 0 o con los efectos de animación apagados, la luz solo se aplica en el siguiente frame causado por un cambio real, o al mostrar o restaurar la ventana. Hay un chequeo nuevo que cuenta 0 frames al cambiar la hora. AC65 y AC66 lo aclaran, y la UX se alineó. |
| F32 | minor | La lista de reemplazos (Constraints y enmienda del ADR) suma el paso de 300 a 400 draw calls (v2-AC23 → AC67) y la vida ambiente también sin agentes trabajando. |
| F33 | minor | A17: sombras de contacto falsas por defecto. Un shadow map real es opcional, de 1024² como máximo y solo si pasan AC64 y AC67. AC67 dice qué pasadas cuentan. |
| F34 | minor | AC64: medición maximizada al 150 %, tope de 60 fps en monitores rápidos y un orden de recorte (resolución interna de 1,0 o más, sombras, detalle ambiente, densidad de decoración) sin bajar nunca la fluidez. |
| F36 | minor | «Visible» definido en Constraints. AC65 suma el caso de la ventana tapada, con sus dos resultados, y el architect deja escrito cuál aplica. |
| F37 | minor | La tarjeta «Gráficos» de solo lectura está en Out of scope 10 y en AC61, con sus tres estados. |

**Conteo de lo abierto:** 0 blocking, 0 major, 10 minor. Por ruta: spec 9, ux 1 (F30), user 0.

## Traceability

| Historia | Criterios | Pantallas | Flujos o secciones | Abiertos |
|---|---|---|---|---|
| US1 (must) | AC1–AC6, AC54, AC56–AC58, AC26–AC30, AC62, AC74, AC75 | S2, S3, S4, S5, S16 | F1 | F26 |
| US2 (must) | AC7–AC11, AC61 | S4, S11, S17 | F2 | — |
| US3 (must) | AC12–AC14, AC53, AC57 | S6, S16 | F3 | — |
| US4 (must) | AC15, AC16 | S6, S17 | F3 | — |
| US5 (must) | AC17, AC18 | S7 | F4 | F23 |
| US6 (must) | AC19–AC22 | S8, S11 | F5 | — |
| US7 (must) | AC23–AC25, AC61 | S11 | F2, F8 | F21 |
| US8 (must, Paso 0A) | AC37–AC42, AC51, AC52, AC63 | S6, S11, S12, S14, S15 | F9, F10 | F24, F25 |
| US9 (must) | AC32, AC33 | S9 | F6 | — |
| US10 (must) | AC34–AC36, AC53 | S7, S10 | F4, F7 | F30 |
| US13 (must, Paso 0B) | AC43–AC49, AC52, AC55, AC59, AC60, AC63 | S5, S11, S13, S14, S15 | F11–F14 | — |
| US15 (must) | AC50, AC58, AC59 | S5 | F15 | — |
| US17 (must) | AC64–AC67, AC29, AC30, AC61, AC75 | S3, S11 (Gráficos) | Dirección visual > Movimientos ambientes; Accessibility > Movimiento | F35 |
| US18 (must) | AC68–AC71, AC75 | S3 | Dirección visual > Pasillos, Zonas comunes, Detalle por cuarto | F26 |
| US19 (must) | AC71–AC75 | S3, S16 | Dirección visual > Exterior y ambiente, Luz y color por hora | F35 |

Todas las historias del MVP llegan a por lo menos un criterio y a su pantalla o sección, y el spec y la UX coinciden en todos los eslabones.

## Strengths

- La revisión gráfica respeta lo que eligió el usuario y deja un modo de bajo consumo (`ambientFps` en 0) que conserva los presupuestos de v1 y el 0 frames en reposo.
- AC64 fija un orden de recorte que protege la fluidez, y AC74 y AC75 protegen la lectura de los estados y del marcador a cualquier hora.
- Las garantías de v2 y de los ADR se mantienen: low poly hecho en código, sin assets, con el plano de cada piso validado en el core y con los reemplazos documentados para una enmienda de ADR.
