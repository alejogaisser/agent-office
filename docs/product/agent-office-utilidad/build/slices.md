<!-- product-to-build slices -->
# Slices: Agent Office útil

Run folder: `docs/product/agent-office-utilidad/`. Spec: `spec.md` (AC1–AC75). Review: `review.md` (cerrado, 10 menores abiertos).

## Prerrequisitos (Pasos 0 del spec, no son slices)

- **Paso 0C** (clic en la notificación, ~30 min, con build instalado): antes de S3. Lo puede hacer el architect/tester solo.
- **Paso 0A** (status line, ~15 min, con el usuario presente): antes de S12. Si falla, S12 queda `skipped` y AC37–AC41 quedan descubiertos con motivo.
- **Paso 0B** (hooks, 1–2 h, con el usuario presente): antes de S13. Las partes que fallen quedan cubiertas por US15 (S2) y sus AC se marcan.

## Slice table

| ID | Título | Historias | Spec ACs | Depende de | Estado |
|---|---|---|---|---|---|
| S1 | «Te esperan» de punta a punta | US1 | AC1, AC2, AC3, AC4, AC5 | - | done |
| S2 | Bordes de espera, píldoras y solo lectura | US1, US15 | AC6, AC50, AC54, AC56, AC58 | S1 | done |
| S3 | Notificaciones de Windows | US2 | AC7, AC8, AC9, AC10, AC11 | S1 (Paso 0C antes) | done |
| S4 | Línea de tiempo y log de uso | US6, US7 | AC19, AC20, AC21, AC22, AC24 | S1 | done |
| S4b | Qué hace cada persona, filtrar sesiones viejas, pisos vacíos | nuevo (pedido del usuario) | visual (Codex): AC208–AC211; funcional (Claude): AC124–AC137 | S4 | done (visual: Codex `740a657`; funcional: AC124–AC137 pass) |
| S5 | Ventana de 5 h y escaneo histórico | US3, US10 | AC12, AC13, AC14, AC53 | S1 | done (Codex `775944e`) |
| S6 | Alerta de umbral, quién consume y píldora | US4, US5, US1, US3 | AC15, AC16, AC17, AC18, AC57 | S5 | done (Codex `6ec1da9`; clic en el banner real de la alerta queda para prueba manual) |
| S7 | Flujo entre agentes y dónde se van los tokens | US9, US10 | AC32, AC33, AC34, AC35, AC36 | S5 | done (Codex `9d36da8`) |
| S8 | Métricas, Opciones de solo lectura e idioma | US7, US2, US17, US1–US15 | AC23, AC25, AC61, AC62 | S4 S6 | done (bloques A y B; `notify-click` de AC23 queda para el clic manual de AC8) |
| S9 | Fluidez y presupuestos | US17 | AC64, AC65, AC66, AC67 | - (puede ir en paralelo) | done (Codex, merged dbd431d) |
| S10 | Decoración de la oficina | US18, US19 | AC68, AC69, AC70, AC71 | S9 | done (Codex, merged dbd431d) |
| S11 | Luz según la hora, sombras y legibilidad | US19, US1, US17, US18 | AC72, AC73, AC74, AC75 | S10 S2 | done (Codex, merged dbd431d) |
| S12 | Mecanismo opt-in y % real | US8 | AC37, AC38, AC39, AC40, AC41 | S5 (Paso 0A antes; se saltea si falla) | skipped (Paso 0A falló el 2026-11-30, ver `paso-0a.md`; el mecanismo opt-in común pasa a S13) |
| S13 | Responder preguntas desde la app | US13 | AC43, AC44, AC46, AC47, AC55 | S2 S12 (Paso 0B antes; partes que fallen → US15) | done (2026-12-03): simulador AC42–AC63 y AC150–AC167 pass; E2E con Claude real pass (AC63 tras la revisión R1); AC46 permiso con la app cerrada sin confirmar en E2E |
| S14 | Aprobar permisos y deshacer el control | US13, US15 | AC45, AC48, AC49, AC59, AC60 | S13 | done (2026-12-12): simulador AC168–AC182 pass el 2026-12-03 (AC169 con un flake anotado de un test de S13) y AC184–AC187 pass el 2026-12-12; E2E con Claude real pass (2026-12-03, y revisión 2026-12-12: permisos de Main y de un subagente en segundo plano aprobados desde la app); F2 con dos sesiones reales sin E2E (cubierto por AC186 con el simulador); ver ADR 0017 |
| S15 | Dos opciones juntas, desinstalar y bordes | US8, US13 | AC42, AC51, AC52, AC63 | S12 S14 | skipped (con una sola opción solo quedaba AC52, que necesita las dos; ver S13-plan.md, Revisions) |
| S16 | Transversales A: red, solo lectura, *.key | US1–US15 | AC26, AC27, AC28 | todas las anteriores | pass final (S22, 2026-12-14, sobre `32917e7` con el control apagado y activo; AC28 en vivo sin verificar, aceptado por el usuario) |
| S17 | Transversales B: recursos, regresión y README | US1–US15 | AC29, AC30, AC31 | todas las anteriores | pass final (S22, 2026-12-14, sobre `32917e7` con el control apagado y activo; AC28 en vivo sin verificar, aceptado por el usuario) |
| S18 | Rediseño visual: vida, tipografía, futurismo y nombres de sesión | nuevo (pedido del usuario, 2026-12-01) | a definir por Codex (AC desde su serie) | S11 | approved (dirección visual y plan pasan por el usuario antes de construir) **Superada en lo visual por S19 / v3 (ADR 0018):** los nombres de sesión (`displayName`) y el movimiento (`enter`, `deliver`, `acceptReport`) se conservan |
| S19 | Rediseño v3: consola oscura, un acento rojo, oficina wireframe y fibras de partículas | nuevo (pedido del usuario, 2026-12-11) | AC1–AC29 locales de `docs/plan-v3-redesign.md` (citar como `v3-AC<n>`) | S18 (visual) | approved (plan aprobado 2026-12-11; pierde la luz por hora y las sombras de contacto de S11 AC72/AC73, reducidas a un brillo neutro; ver ADR 0018) |
| S20 | v4 Fase 1: datos para la interfaz y pendientes funcionales | US1, US3, US4 | v4-AC1–AC15, AC32–AC34 | S19 | done (2026-12-12): verificada en `d3e18df`, pasan v4-AC1–AC15 y AC32–AC34. Prueba manual de restauración con el usuario: 16 restauraciones reales, por evento o por toast, nunca por el vigilante; clic en toast 1 de 3 (aceptado por el usuario). La Fase 2 no está aprobada |
| S21 | v4 Fase 2: interfaz de referencia | US1, US3, US4, US6, US9, US13 | v4-AC16–AC31, AC35–AC37 | S20 | done; par AC16 aprobado por el usuario el 2026-12-14 («Sí, apruebo»), junto con el estilo por defecto de etapas terminadas (pregunta 9: círculo rojo con tilde blanca) (aprobada 2026-12-12; Claude: contrato de vistas, panel principal, lógica y `v4-demo`; Codex: estilo, tarjetas, escena, íconos y ADR 0020). P2-1…P2-10 hechos en `s21-phase2-interface` (`0b2f679` = Claude `c3ffa7d` + Codex P2-8 `40a522a`); los AC conjuntos de P2-10 pasan (ver `docs/plan-v4-interface.md` «Phase 2 (S21) joint results»). PR #3 sobre `functional` |
| S22 | Verificación final: confirmar que `main` sirve para el uso diario | US1–US15 | repite AC26–AC31 (S16, S17) con el control apagado y activo, y cierra los pendientes manuales de AC7, AC8, AC10 (c), AC11, AC15 y AC23; ACs `S22-AC<n>` en `S22-plan.md` | S21 | done (2026-12-14): automáticos S22-AC1–AC5 y AC7–AC13 pass sobre `e27639e` (= `main` `32917e7`), con el control apagado y activo; AC3 con el criterio de red reescrito («Sí, reescribilo»); AC6 sin verificar en vivo, aceptado por el usuario (revisión de código pass); arreglos de Codex `d2024cd` (S22-AC23/AC24) pass y aprobados («Sí, apruebo»); parte manual AC14–AC22 salteada por el usuario («Saltear todo lo manual»). Ver `S22-plan.md` |
| S23 | Logo nuevo: red de agentes | US1 | sin AC propios (pedido visual del usuario, 2026-12-14) | S22 | done (2026-12-14): el usuario eligió «la propuesta B · Red de agentes»; logo de la barra en `ui/src/icons.ts` e íconos de la app regenerados desde `src-tauri/icons/app-icon.svg`; build y check-tokens ok |

## Coverage table

| Spec AC | Historia | Slice | Resultado |
|---|---|---|---|
| AC1 | US1 | S1 | pass |
| AC2 | US1 | S1 | pass |
| AC3 | US1 | S1 | pass |
| AC4 | US1 | S1 | pass |
| AC5 | US1, borde | S1 | pass |
| AC6 | US1, borde | S2 | pass |
| AC7 | US2 | S3 | pass |
| AC8 | US2 | S3 | pass |
| AC9 | US2, borde | S3 | pass |
| AC10 | US2, borde | S3 (parcial: a, b) + S13 (c) | pass (a, b; S22-AC9); (c) no aplica (Paso 0B B1(b)) |
| AC11 | US2, borde | S3 | pass (camino real con la notificación apagada en Windows sin verificar, a pedido del usuario) |
| AC12 | US3 | S5 | pass (Codex) |
| AC13 | US3 | S5 | pass (Codex) |
| AC14 | US3, borde | S5 | pass (Codex) |
| AC15 | US4 | S6 | pass (Codex) |
| AC16 | US4, borde | S6 | pass (Codex) |
| AC17 | US5 | S6 | pass (Codex) |
| AC18 | US5, borde | S6 | pass (Codex) |
| AC19 | US6 | S4 | pass |
| AC20 | US6 | S4 | pass |
| AC21 | US6, borde | S4 | pass |
| AC22 | US6, borde | S4 | pass |
| AC23 | US7 | S8 | pass |
| AC24 | US7, borde | S4 | pass (tope de 2 MB, decisión del usuario) |
| AC25 | US7 | S8 | pass |
| AC26 | US1–US7, US9, US10, US15 | S16 | pass (S22, con el control apagado y activo) |
| AC27 | US1–US7, US9, US10, US15 | S16 | pass (S22, con el control apagado y activo) |
| AC28 | US1–US15 | S16 | pass adelantado (S16); en S22 revisión de código pass, prueba en vivo sin verificar (aceptado por el usuario) |
| AC29 | US1–US15 | S17 | pass (S22, con el control apagado y activo) |
| AC30 | US1–US7 | S17 | pass (S22, con el control apagado y activo) |
| AC31 | US1–US7 | S17 | pass (S22, con el control apagado y activo) |
| AC32 | US9 | S7 | pass (Codex) |
| AC33 | US9, borde | S7 | pass (Codex) |
| AC34 | US10 | S7 | pass (Codex) |
| AC35 | US10 | S7 | pass (Codex) |
| AC36 | US10, borde | S7 | pass (Codex) |
| AC37 | US8 | S12 | descubierto (Paso 0A falló) |
| AC38 | US8 | S12 | descubierto (Paso 0A falló) |
| AC39 | US8 | S12 | descubierto (Paso 0A falló) |
| AC40 | US8 | S12 | descubierto (Paso 0A falló) |
| AC41 | US8, borde | S12 | descubierto (Paso 0A falló) |
| AC42 | US8, borde | S13 | pass (S13, simulador y E2E 2026-12-03; ver `S13-plan.md`) |
| AC43 | US13 | S13 | pass (S13, simulador y E2E 2026-12-03; ver `S13-plan.md`) |
| AC44 | US13, responder | S13 | pass (S13, simulador y E2E 2026-12-03; ver `S13-plan.md`) |
| AC45 | US13, aprobar | S14 | pass (simulador 2026-12-03; E2E con Claude real 2026-12-03, aprobar y rechazar un comando de 300 caracteres; revisión 2026-12-12, aprobar desde la app con Claude Code 2.1.319) |
| AC46 | US13, borde | S13 | pass (pregunta, E2E); permiso con la app cerrada solo con simulador (S14 AC46 simulado) |
| AC47 | US13, borde | S13 | pass (S13, simulador y E2E 2026-12-03; ver `S13-plan.md`) |
| AC48 | US13 | S13 | pass (S13, simulador y E2E 2026-12-03; ver `S13-plan.md`) |
| AC49 | US13 | S13 (adelantado) + S14 | pass (simulador 2026-12-03: escucha solo en 127.0.0.1, `remoteConnections` 0, 13 mensajes mal formados cerrados sin respuesta; no se repitió con Claude real) |
| AC50 | US15 | S2 | pass |
| AC51 | US8, US13 | S13 (parte del control; la del % real queda descubierta) | pass (parte del control, tras el arreglo de `confirmEnable`; la del % real queda descubierta por S12) |
| AC52 | US8, US13 | S15 | descubierto (necesita las dos opciones; S15 skipped) |
| AC53 | US3, US10 | S5 | pass (Codex) |
| AC54 | US1 | S2 | pass |
| AC55 | US13 | S13 | pass (S13, simulador y E2E 2026-12-03; ver `S13-plan.md`) |
| AC56 | US1 | S2 | pass |
| AC57 | US1, US3 | S6 | pass (Codex) |
| AC58 | US1, US15 | S2 (parcial: «Ir a Claude») + S4 (completo) | pass |
| AC59 | US13, US15 | S13 (adelantado) + S14 | pass (simulador 2026-12-03, a, b y c; E2E con Claude real 2026-12-03: `before`, `closed` y el siguiente interactivo; no se re-corrió el 2026-12-12) |
| AC60 | US13 | S13 (adelantado) + S14 | pass (simulador 2026-12-03: aprobar de un toque, botones deshabilitados tras el clic, un solo `act approve` con doble clic, y responder en dos pasos de S13; E2E con Claude real: aprobar de un toque; no se re-corrió el 2026-12-12) |
| AC61 | US2, US7, US17 | S8 | pass |
| AC62 | US1–US15 | S8 | pass |
| AC63 | US8, US13 | S13 | pass (una opción; desinstalador tras la revisión R1) |
| AC64 | US17 | S9 | pass (Codex) |
| AC65 | US17 | S9 | pass (Codex) |
| AC66 | US17, borde | S9 | pass (Codex) |
| AC67 | US17 | S9 | pass (Codex) |
| AC68 | US18 | S10 | pass (Codex) |
| AC69 | US18 | S10 | pass (Codex) |
| AC70 | US18 | S10 | pass (Codex) |
| AC71 | US18, US19 | S10 | pass (Codex) |
| AC72 | US19 | S11 | pass (Codex) |
| AC73 | US19 | S11 | pass (Codex) |
| AC74 | US19, US1 | S11 | pass (Codex) |
| AC75 | US17, US18, US19 | S11 | pass (Codex) |

MVP ACs sin slice: ninguno.

## Common constraints (verbatim del spec, valen para todos los slices)

### Del Build handoff

**Restricciones:** todas las de Constraints. Además:
- Siguen valiendo los ADR 0001 a 0006 y los presupuestos de v1 y v2, salvo lo que reemplazan US17 a US19:
  - el `ambientFps` por defecto;
  - la vida ambiente solo con agentes trabajando (v1);
  - el presupuesto de CPU en reposo de v1-AC15, que queda para `ambientFps` en 0;
  - el tope de 300 draw calls de v2-AC23, que pasa a 400 (AC67);
  - las restricciones de v2 de sombras apagadas y sin ciclo de día y noche. El architect tiene que dejarlo escrito en una enmienda del ADR 0004 (presupuesto de CPU visible del 3 %) o en un ADR nuevo de fluidez y ambiente, con la decisión del usuario del 2026-11-18.
- Con las opciones opt-in apagadas, la app no escribe en `~/.claude`, no instala hooks y no abre canales locales.
- Usar una API de notificaciones de Windows (o el primer plugin de Tauri que haga falta) es una decisión del architect, siempre que no agregue red y quede en el README.
- Hay que enmendar el ADR 0002 («no hooks»): la decisión del usuario del 2026-11-18 permite hooks y status line solo como opt-in, con matcher limitado a esos eventos, aviso, backup y deshacer.
- Los hooks son de tipo `command` o `http`. Nunca `prompt` ni `agent`.

### De ## Constraints

- **Plataforma:** Windows 11, la app de escritorio de Claude Code y el stack actual, Tauri 2 + Three.js (ADR 0001). El core sigue sin depender del renderer (ADR 0003).
- **Tokens:** cero tokens de LLM. Nada de hooks `prompt` o `agent` ni de resúmenes con modelos.
- **Red:** la app no hace conexiones fuera de loopback. Un canal local (loopback, pipe o archivo), cuando exista para US8 o US13, va apagado por defecto y se explica en el README y dentro de la app antes de activarlo («siempre avisado»).
- **Configuración del usuario:** por defecto la app es de solo lectura sobre `~/.claude`. Escribir en `~/.claude/settings.json` solo ocurre con una de dos opciones independientes que el usuario activa: % real (US8) y control (US13). Reglas:
  1. **Aviso:** cada opción se explica antes de activarla, en el README y dentro de la app.
  2. **Backup por opción:** cada opción hace su propio backup, con un nombre distinto, justo antes de escribir. Una activación nunca pisa el backup de la otra.
  3. **Escritura mínima:**
     - El control solo agrega sus hooks y deja intactos los que el usuario ya tenía.
     - El % real agrega la clave `statusLine`. Si ya hay una `statusLine`, la reemplaza por el encadenador de la app, que llama al comando original y devuelve su salida tal cual, para que la barra del usuario siga funcionando. El comando original se guarda en la configuración propia de la app y en el backup de la opción. El aviso previo lo dice.
  4. **Deshacer:**
     - Si la otra opción está apagada y el archivo no cambió desde la activación, se restaura el backup propio byte a byte.
     - Si no, se quitan solo las claves propias. La `statusLine` original solo se restaura si la clave todavía tiene el encadenador; si el usuario la cambió, no se toca y se avisa.
     - Al deshacer la última opción activa, si el archivo queda equivalente al que había antes de cualquier opción, se restaura ese original byte a byte (AC40, AC48 y AC52).
  5. **Desinstalar:** el desinstalador corre el deshacer de las dos opciones (AC63).
  6. **Timeout del control:** mientras el hook espera una decisión de Agent Office, el timeout es de 120 s por defecto, configurable entre 15 y 600 s. Con la app cerrada o el canal caído, el hook se libera sin decidir en 2 s o menos (AC46 y AC55).
- **Secretos:** nunca abrir `*.key`.
- **Recursos:** memoria privada total de 500 MB o menos y del host de 40 MB o menos (ADR 0004). CPU visible de 3,0 % o menos con la vida ambiente por defecto, y de 0,3 % o menos minimizada mientras vigila (AC67). Con `ambientFps` en 0 sigue valiendo v1-AC15. Render bajo demanda, más la vida ambiente con tope (24 fps por defecto, configurable de 0 a 30) solo con la ventana visible. Animaciones a 60 fps, con tope de 60 fps aunque el monitor sea más rápido.
- **Visible:** la ventana no está minimizada y WebView2 o Windows no la informan como oculta. Si la oclusión total (tapada por otras ventanas) se informa de forma confiable, la vida ambiente también se pausa tapada. Si no, corre mientras no esté minimizada, y ese caso se mide dentro del 3 % (AC65). El architect verifica cuál aplica y lo deja escrito en el plan.
- **Luz de la hora sin frames propios:** con la vida ambiente activa, la luz se actualiza en sus frames. Con `ambientFps` en 0 o con los efectos de animación de Windows apagados, solo se aplica en el siguiente frame causado por un cambio real, o al mostrar o restaurar la ventana. Así se mantiene el «0 frames en 30 s» de AC30, AC65, AC66 y v2-AC20.
- **Gráficos:** low poly, con primitivas armadas en código y colores por vértice, sin texturas ni assets de terceros (v2-AC24). US17 a US19 reemplazan cinco cosas de v1 y v2:
  - el `ambientFps` por defecto de 2;
  - la regla de v1 de que la vida ambiente corre solo con un agente trabajando: ahora corre también sin ninguno (AC65);
  - el tope de v2 de 300 draw calls (v2-AC23, y su restricción): ahora es 400 (AC67);
  - el presupuesto de CPU en reposo de v1-AC15 (queda solo para `ambientFps` en 0);
  - las restricciones de v2 «sombras apagadas» y «sin ciclo de día y noche».
  Siguen sin luces dinámicas por cuarto, y el estado del cuarto se sigue mostrando con el material.
- **Historia:** sin historia propia de largo plazo. Solo los transcripts, más el log de uso sin contenido de US7 (que incluye la hora de la última vez que miraste la app, usada por «nuevo»).
- **Escaneo histórico:** calibrar el % (A1) exige leer los transcripts completos de hasta 30 días, de todos los proyectos y subagentes. Hoy el core lee como máximo los últimos 8 MiB de cada transcript y solo sigue las sesiones activas. Ese escaneo va aparte del seguimiento en vivo, se rehace en cada arranque (no se guarda) y tiene topes: el % sale en 30 s o menos y el host no pasa de 40 MB (AC53).
- **Ubicación de la información:** panel 2D al costado del 3D, más elementos dentro de la escena: el marcador sobre la oficina del jefe, las píldoras de las otras sesiones que esperan y la píldora del panel colapsado. Sin ícono en la bandeja: las notificaciones son de Windows (toast).
- **Cuándo notificar (confirmado por el usuario):** siempre que la ventana de Agent Office no tenga el foco: minimizada, visible al costado o tapada (AC9). Con el foco, no se notifica y alcanza con el panel.
- **Idioma:** todo texto nuevo va en castellano rioplatense, con voseo. Los rótulos que ya existen (Buildings, Fit, F3) quedan en inglés (AC62).
- **Accesibilidad:** ningún estado se transmite solo con color (siempre hay texto o un ícono con etiqueta). Las notificaciones son texto legible. El panel se puede colapsar para devolverle espacio al 3D. Si Windows tiene apagados los efectos de animación, la vida en reposo se detiene (AC66).
- **Legal y privacidad:** ningún dato sale de la máquina. Las notificaciones no llevan prompts, rutas ni comandos, porque Windows las guarda en su centro de notificaciones.
- **Plazo y presupuesto:** no se conocen.

- Conservar todos los IDs de AC y las etiquetas de historia.

## Common context

- `docs/product/agent-office-utilidad/spec.md`: historias, AC, supuestos A1–A17 y Build handoff.
- `docs/product/agent-office-utilidad/ux/flows.md` y `ux/prototype.html`: flujos, pantallas, microcopy y Dirección visual.
- `docs/product/agent-office-utilidad/brief.md`: evidencia y datos disponibles en los transcripts.
- `docs/product/agent-office-utilidad/review.md`: menores abiertos (F17–F19, F21, F23–F26, F30, F35) como notas.
- Código: `crates/office-core/` (core sin GUI), `src-tauri/` (host Tauri), `ui/src/` (panel y escena Three.js), `scripts/simulate.mjs`, `scripts/measure-resources.ps1`, `README.md`.
- Decisiones: `docs/decisions/0001`–`0006`; planes previos `docs/plan.md`, `docs/plan-v2.md`.

## S1: «Te esperan» de punta a punta

### Goal
Panel lateral con la sección «Te esperan» alimentada por el core (pregunta pendiente y fin de turno), marcador en la oficina del jefe y estado en la barra lateral; clic lleva a la sesión.

### Context
Ver Common context. Depende de: -.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC1 (US1): La sección «Te esperan» lista solo las sesiones que esperan al usuario, ordenadas de la que más espera a la que menos, con el motivo y el tiempo. Check: escenario `waiting` con 3 sesiones; en t0 la sesión B hace una pregunta (`AskUserQuestion` sin respuesta), en t0+60 s la sesión C termina su turno y la sesión A sigue trabajando. Mirar el panel en t0+90 s. Pass: primero B con «Pregunta» y unos 1:30, después C con «Terminó» y unos 0:30 (±5 s); A no aparece.
- AC2 (US1): Una sesión sale de la lista cuando el usuario le contesta. Check: en el escenario de AC1, el simulador escribe la respuesta del usuario en B. Pass: B desaparece de «Te esperan» en 2 s o menos; C sigue.
- AC3 (US1): El 3D y la barra lateral muestran la espera. Check: en el escenario de AC1, seleccionar el edificio B y después el C. Pass: sobre la oficina del jefe del piso seleccionado hay un marcador visible, distinto para «Pregunta» y para «Terminó», con texto y no solo color. En la barra lateral, B y C muestran «te espera» y el tiempo. A no tiene marcador.
- AC4 (US1): Un clic en la lista lleva a la sesión. Check: hacer clic en C dentro de «Te esperan». Pass: en 500 ms o menos, C queda seleccionado en la barra lateral y en el 3D.
- AC5 (US1, borde): Un fin de turno de Main mientras sus subagentes trabajan no cuenta como espera. Check: escenario `waiting-background`: Main termina su turno con un subagente en segundo plano trabajando; 60 s después el subagente termina y Main cierra su turno sin lanzar otro. Pass: durante los primeros 60 s la sesión no aparece en «Te esperan» y no hay notificación; aparece con «Terminó» solo después del cierre final de Main.

## S2: Bordes de espera, píldoras y solo lectura

### Goal
Sesiones que cierran, «Terminó» con vencimiento de 4 h, píldoras de otras sesiones en la escena, tarjeta de pregunta/permiso en solo lectura con «Ir a Claude».

### Context
Ver Common context. Depende de: S1.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC6 (US1, borde): Una sesión que se cierra mientras espera sale de la lista. Check: en el escenario de AC1, terminar el proceso simulado de C. Pass: C sale de «Te esperan» a más tardar `closedGraceSeconds` + 2 s después. Sin sesiones en espera, la sección muestra «Nadie te espera».
- AC50 (US15): Sin control activo, la pregunta se ve y se puede saltar a Claude. Check: con la opción de US13 apagada (o para la parte que falló en el Paso 0B), una sesión hace una pregunta con 3 opciones, otra hace una llamada con 2 preguntas (una `multiSelect`) y una tercera pide un permiso. Pass:
- AC54 (US1): Una espera «Terminó» dura lo que debe. Check: escenario `waiting-finished`. La sesión C termina su turno (AC5) y nadie le escribe durante 45 min, con `activeWindowMinutes` en 30. En otra corrida, con el tiempo máximo de «Terminó» en 1 h en la configuración, se espera 61 min. Pass:
- AC56 (US1): La escena muestra las otras sesiones que esperan. Check: escenario de AC1 con el edificio A seleccionado; después, tocar la píldora de C. Pass:
- AC58 (US1, US15): «Ir a Claude» también sirve en las esperas «Terminó». Check: en el escenario de AC1, abrir la tarjeta de C (Terminó). Pass: la tarjeta tiene «Ver qué pasó», que abre la línea de tiempo de C, e «Ir a Claude», que se comporta como en AC50.

## S3: Notificaciones de Windows

### Goal
Toasts cuando la ventana no tiene foco, por motivo configurable, agrupadas, con clic que restaura la app (según Paso 0C).

### Context
Ver Common context. Depende de: S1 (Paso 0C antes).

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC7 (US2): Una espera por permiso genera una notificación de Windows aunque la app esté minimizada. Check: minimizar Agent Office, correr el escenario `waiting-permission` (la sesión B queda con una herramienta pendiente de permiso, que no es `AskUserQuestion`, y el registro en `waiting`) y comparar la hora de escritura que imprime el simulador con la hora del aviso en el log de US7. Pass: aparece una notificación por B con el título de la sesión y el motivo («Permiso»), en 5 s o menos, sin el texto de la herramienta, rutas ni comandos. El panel lista B con el motivo «Permiso».
- AC8 (US2): Un clic en la notificación lleva a la sesión. Check: con la app instalada (no en `tauri dev`), hacer clic en la notificación de AC7. Pass: si pasó el Paso 0C, Agent Office se restaura al frente con B seleccionada y la pestaña Ahora abierta, en 1 s o menos. Si el Paso 0C falló, se restaura al frente con la pestaña Ahora abierta y B primera en «Te esperan», en 1 s o menos.
- AC9 (US2, borde): Se notifica salvo que la ventana tenga el foco, y sin repetir. Check: (a) con la ventana de Agent Office enfocada, correr el escenario de AC7; (b) minimizada, escenario `waiting-burst`, donde 3 sesiones entran en espera por permiso dentro de 5 s y se quedan esperando 5 min; (c) con la ventana visible al costado pero con el foco en otra app, correr el escenario de AC7; (d) con la ventana tapada por otra ventana maximizada, correr el escenario de AC7. Pass: (a) 0 notificaciones, y el panel se actualiza igual; (b) exactamente 1 notificación («3 sesiones te esperan») y ninguna más mientras sigan esperando; (c) y (d) 1 notificación cada una.
- AC10 (US2, borde): Los motivos que ya avisa la app de escritorio vienen apagados y se pueden prender. Check: (a) con la configuración por defecto, minimizar la app y correr el escenario de AC1; (b) prender en la configuración las notificaciones por «Pregunta», reiniciar y repetir; (c) solo si el Paso 0B (B1) mostró que Claude no avisa mientras el hook retiene la pregunta: con la configuración por defecto y el control activo, minimizar y provocar una pregunta. Pass: (a) 0 notificaciones, y B (Pregunta) y C (Terminó) aparecen igual en «Te esperan»; (b) 1 notificación por B y ninguna por C; (c) 1 notificación por la pregunta. Al deshacer el control, «Pregunta» vuelve a quedar apagada.
- AC11 (US2, borde): Si Windows bloquea las notificaciones, la app sigue funcionando. Check: desactivar las notificaciones de Agent Office en Configuración > Sistema > Notificaciones y correr el escenario de AC7 con la app minimizada. Pass: la app no se cierra ni muestra error, el panel lista B y el log tiene una sola advertencia de notificación no entregada.

## S4: Línea de tiempo y log de uso

### Goal
Línea de tiempo por sesión con lo nuevo desde la última vez que miraste, y log local sin contenido.

### Context
Ver Common context. Depende de: S1.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC19 (US6): La línea de tiempo muestra los eventos de la sesión. Check: escenario `timeline` con la secuencia: lanzamiento de software-architect, Edit de un archivo, comando Bash, informe del architect, error de API, rechazo `five_hour` y compactación. Seleccionar la sesión. Pass: hay 7 entradas, de la más nueva a la más vieja, cada una con hora HH:MM, agente y resumen. El informe muestra su primera línea (120 caracteres como máximo), el archivo su ruta relativa al proyecto y el comando sus primeros 60 caracteres.
- AC20 (US6): Lo nuevo se cuenta desde la última vez que miraste la app (A7). Check: (a) con la app enfocada y la sesión A en pantalla, minimizarla; el simulador escribe 2 eventos en A; restaurar la app y abrir A. (b) Cerrar la app; el simulador escribe 1 evento en A; volver a abrir la app y abrir A. (c) Apagar el log de uso, reiniciar y abrir A. Pass:
- AC21 (US6, borde): Un transcript más grande que la lectura inicial muestra que la historia es parcial. Check: escenario con un transcript de más de `maxInitialReadBytes`. Pass: la línea de tiempo empieza con «Historia parcial: desde HH:MM», sin error. Una línea con un tipo desconocido o JSON roto se ignora y los eventos siguientes aparecen.
- AC22 (US6, borde): La línea de tiempo no se guarda. Check: cerrar y volver a abrir la app sobre el mismo escenario y listar los archivos que escribió la app en `%APPDATA%\agent-office\` y `%LOCALAPPDATA%\agent-office\`. Pass: la línea de tiempo se reconstruye igual desde los transcripts. Solo existen la configuración y los logs, y ninguno contiene textos de informes, rutas ni comandos del escenario.
- AC24 (US7, borde): El log tiene un tamaño acotado y se puede apagar. Check: (a) escenario `soak` durante 10 min; (b) apagar el log de uso en la configuración y repetir AC7. Pass: (a) el log no pasa de 1 MB (rota); (b) no se escribe ninguna línea de uso y la notificación sale igual.

## S4b: Qué hace cada persona, filtrar sesiones viejas, pisos vacíos

Agregado durante el build, a pedido del usuario (relayado desde la sesión "Fase visualización 3D agentes"; respuesta textual del usuario: «Sí, sumalas»). Va después de S4. Antes de construirlo, frenar y mostrarle al usuario el plan del slice.

### Goal
1. Qué hace cada persona: al pasar el mouse (o con un rótulo), mostrar rol + acción actual, por ejemplo «Coder · editando panel.ts». Hoy solo se ve ✓N.
2. Filtrar u ocultar sesiones viejas o archivadas en la lista de edificios (hoy hay 8).
3. Pisos sin agentes atenuados o colapsados, en vez de mostrar siempre los 5.

### Context
Ver Common context. Depende de: S4.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia. Prioridad del usuario: funcionalidad básica antes que lo visual.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
A definir por el architect con IDs nuevos posteriores al último usado en el build (S1 usó hasta AC85; S2 arranca en AC86). Ninguno puede chocar con AC1–AC75.

## S5: Ventana de 5 h y escaneo histórico

### Goal
Bloque rodante de 5 h, tokens contados, % estimado calibrado con los choques en disco vía escaneo histórico acotado.

### Context
Ver Common context. Depende de: S1.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC12 (US3): Los tokens de la ventana actual y el % estimado salen de los transcripts de todos los proyectos, incluidas las sesiones ya cerradas, con la ventana y la calibración definidas en A1 y A3. Check: fixture `usage-basic` con 3 choques `five_hour` (con `resetsAt` conocido) cuyos tramos de calibración `[resetsAt − 5 h, hora del rechazo]` suman 1,0 M, 1,2 M y 1,4 M tokens contados, y 600 k tokens en la ventana actual, repartidos en 2 proyectos (uno con la sesión ya cerrada). El tramo del segundo choque arranca con tokens que pertenecen a una ventana anterior. Además, fixture `usage-old-hit`: el último choque fue hace 2 días y después hubo 3 bloques de actividad separados por más de 5 h. Correr `cargo test -p office-core usage_estimate` y abrir la app sobre cada fixture. Pass:
- AC13 (US3): Si hay un choque en la ventana actual, se usa la hora real de reset. Check: el simulador agrega un rechazo `five_hour` con `resetsAt` = 16:00 en la ventana actual. Pass: en 2 s o menos, el panel muestra «Límite alcanzado · se libera 16:00», sin la palabra «estimado».
- AC14 (US3, borde): Sin choques registrados no se inventa un %. Check: fixture `usage-no-hits`, con tokens en la ventana y ningún rechazo en disco. Pass: el panel muestra los tokens de la ventana y «Sin choques registrados para estimar el %». No muestra ningún %, y US4 no dispara alertas.
- AC53 (US3, US10): El escaneo histórico que calibra el % no traba la app. Check: fixture `history-30d` con 30 días de actividad: 100 transcripts de Main y 300 de subagentes en 6 proyectos, unos 500 MB en total. Abrir la app sobre el fixture y medir con `measure-resources.ps1` durante el escaneo y al terminar. Pass:

## S6: Alerta de umbral, quién consume y píldora

### Goal
Alerta única al pasar el umbral, top de sesiones y agentes, píldora del panel colapsado.

### Context
Ver Common context. Depende de: S5.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC15 (US4): Cruzar el umbral genera una sola alerta por ventana. Check: fixture `usage-climb`, que con la calibración de AC12 pasa del 70 % al 85 % estimado y se queda en 90 %, con la app minimizada. Pass: hay exactamente 1 notificación («Llevás ~80 % del límite de 5 h (estimado) · se libera ~HH:MM») y la sección del límite queda resaltada con texto. No hay otra notificación mientras siga arriba del umbral. En la ventana siguiente puede volver a avisar.
- AC16 (US4, borde): El umbral se puede configurar. Check: poner el umbral en 60 en la configuración, reiniciar y repetir AC15. Pass: la única alerta llega al cruzar el 60 %. Un valor inválido (por ejemplo, 150 o texto) usa 80 y deja una advertencia en el log.
- AC17 (US5): El panel ordena sesiones y agentes por consumo en la ventana actual. Check: fixture `usage-ranking` con 7 sesiones y 9 agentes con tokens conocidos. Pass: se ven las 5 sesiones y los 5 agentes que más consumieron (agente = rol + título de la sesión), en orden descendente, con los tokens y el % del total de la ventana, exactos según el fixture. Abajo dice «+2 sesiones» y «+4 agentes».
- AC18 (US5, borde): Solo se cuenta lo que cae dentro de la ventana. Check: en el mismo fixture, un agente con consumo solo antes del inicio de la ventana y otro con consumo antes y dentro. Pass: el primero no aparece; el segundo aparece solo con los tokens de dentro de la ventana.
- AC57 (US1, US3): El panel colapsado deja un resumen. Check: en el escenario de AC1 con `usage-basic`, tocar «Ocultar» en el panel; después, el simulador hace que B deje de esperar; por último, tocar la píldora. Pass:

## S7: Flujo entre agentes y dónde se van los tokens

### Goal
Vista de flujo con tamaños estimados y desglose exacto en cinco categorías.

### Context
Ver Common context. Depende de: S5.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC32 (US9): La sección «Flujo» muestra quién lanzó a quién y quién le informó a quién, con el tamaño de cada mensaje. Check: fixture `flow-basic`. Main lanza a1 (architect), a2 (coder) y a3 (tester) con prompts de 4.000, 8.000 y 2.000 caracteres; Main le manda 2 `SendMessage` a a2; a2 le manda 1 `SendMessage` a a3; cada subagente devuelve un informe de 6.000 caracteres. Seleccionar la sesión. Pass:
- AC33 (US9, borde): Casos sin subagentes, con anidamiento o con informe pendiente. Check: (a) una sesión solo con Main; (b) un fixture donde un subagente lanza a otro (profundidad 2); (c) un subagente que sigue trabajando. Pass: (a) muestra «Main no lanzó subagentes»; (b) el nieto cuelga de su padre, no de Main; (c) su informe aparece como «pendiente».
- AC34 (US10): El desglose por agente separa las causas con las fórmulas de A11. Check: fixture `tokens-causes` con un subagente de `usage` conocido llamada por llamada: una primera llamada con 12.000 tokens de caché escrita; el contexto crece hasta 314.000; una pausa de 3 h seguida de una llamada con `cache_read_input_tokens` 0 y `cache_creation_input_tokens` 313.639; y un último mensaje con 1.480 `output_tokens`. Pass:
- AC35 (US10): El resumen por sesión y por ventana suma bien. Check: fixture con una sesión de 4 subagentes repartidos en 2 modelos. Pass: la sesión muestra «4 subagentes lanzados», los tokens por modelo y el arranque total (la suma de los 4), iguales al fixture. La sección del límite muestra el mismo resumen para la ventana actual de 5 h, sumando todas las sesiones.
- AC36 (US10, borde): No hay reescrituras falsas ni errores sin datos. Check: (a) una pausa de 4 min en un subagente y una de 50 min en Main, cada una seguida de una llamada que lee de caché; (b) un agente sin líneas `usage`. Pass: (a) no se cuenta ninguna reescritura por pausa; (b) el agente muestra «sin datos de tokens», sin error.

## S8: Métricas, Opciones de solo lectura e idioma

### Goal
Comando de métricas, tarjetas de solo lectura en Opciones y textos nuevos en castellano.

### Context
Ver Common context. Depende de: S4 S6.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC23 (US7): El log registra solo marcas de eventos. Check: correr AC7, AC8, AC15, AC56 y AC50, cambiar de pestaña una vez y después buscar en el log de uso con `Select-String` las rutas, los comandos y los textos de informe y de pregunta del escenario. Pass:
- AC25 (US7): Las 3 métricas se calculan sin tokens. Check: un comando de `office-dump` (el architect define el flag) con un rango de fechas, corrido sobre un fixture con resultados conocidos. Pass: imprime en JSON, iguales a los esperados del fixture:
- AC61 (US2, US7, US17): Opciones informa sin cambiar nada. Check: abrir Opciones con la configuración por defecto; después, apagar en `config.json` el registro de uso, prender «Pregunta» y poner `ambientFps` en 0, reiniciar y volver a abrir Opciones; después, repetir AC11; por último, con `ambientFps` por defecto, apagar los efectos de animación de Windows (AC66) y volver a abrir Opciones. Pass:
- AC62 (US1–US15): Lo nuevo está en castellano y lo existente no cambia. Check: recorrer todas las pantallas nuevas (panel, pestañas, tarjetas, píldoras, diálogos, notificaciones) y las existentes (barra lateral, botones de cámara, overlay F3). Pass: todo texto nuevo está en castellano rioplatense con voseo. Los rótulos que ya existían (por ejemplo, Buildings, Fit y los campos de F3) siguen en inglés, sin cambios.

## S9: Fluidez y presupuestos

### Goal
60 fps en animaciones, vida ambiente con tope, pausa por efectos de Windows, presupuestos de CPU/RAM/draw calls.

### Context
Ver Common context. Depende de: - (puede ir en paralelo).

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC64 (US17): Las animaciones van a 60 fps, y nunca a más. Check: escenario `overflow` (12 personas) en el piso Software, primero a 1200x760 y después con la ventana maximizada con el escalado de Windows al 150 % (el DPI con que se midió el ADR 0004). En cada tamaño, medir por separado: 4 rotaciones de cámara, zoom con la rueda de punta a punta, el escenario `walk` con 6 caminantes a la vez y un cambio de piso. Repetir una rotación en un monitor de 120 Hz o más; si no hay ninguno disponible, revisar en el código que el bucle de animación limita a 60 fps. Pass:
- AC65 (US17): La vida en reposo respeta su tope y no corre minimizada. Check: con `ambientFps` por defecto (24, configurable de 0 a 30), la ventana visible sin foco y sin animaciones, contar `frames` durante 30 s con al menos un agente trabajando y otra vez sin ninguno. Después, minimizar 30 s. Después, restaurarla y taparla del todo con otra ventana maximizada durante 30 s, midiendo también con `measure-resources.ps1`. Por último, poner `ambientFps` en 0 y esperar 30 s visible. Pass:
- AC66 (US17, borde): Se respeta la preferencia de menos movimiento. Check: apagar en Windows Configuración > Accesibilidad > Efectos visuales > «Efectos de animación» y abrir la app. Pass: la vida en reposo se detiene (0 frames sin cambios, como con `ambientFps` en 0, también cuando cambia la luz de la hora). Las caminatas de traspaso y los movimientos de cámara siguen funcionando.
- AC67 (US17): Presupuestos con la oficina nueva. Check: `measure-resources.ps1` durante 60 s con el escenario `static` y un agente trabajando, ventana visible sin foco, vida ambiente por defecto. Después, 60 s minimizada mientras detecta esperas. Después, 5 min de `multi-team` visitando cada piso de cada edificio. Por último, contar `calls` en el piso más cargado de `overflow`. Pass:

## S10: Decoración de la oficina

### Goal
Pasillos, zonas comunes, detalle por cuarto, sin assets de terceros.

### Context
Ver Common context. Depende de: S9.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC68 (US18): Los pasillos tienen vida en todos los pisos. Check: recorrer los 5 pisos de un edificio y leer `decor` en F3 en cada uno. Pass: cada piso tiene alfombras de pasillo, carteles en la puerta de cada cuarto, luces de techo a lo largo de los pasillos, un cartel del equipo junto a la escalera y ventanas en las paredes exteriores, cada uno con un conteo de 1 o más.
- AC69 (US18): Cada piso tiene zonas comunes. Check: `cargo test -p office-core` (con `floor_plan_valid` de v2-AC4 extendido) y recorrer los 5 pisos. Pass:
- AC70 (US18): Cada cuarto tiene más detalle. Check: recorrer todos los cuartos de rol de los 5 pisos y revisar la tabla de temas en el código. Pass:
- AC71 (US18, US19): Todo sigue siendo low poly y hecho en código. Check: v2-AC24. Pass: no hay archivos `.glb`, `.gltf`, `.fbx`, `.obj`, `.png`, `.jpg` ni `.svg` en `ui` fuera de `node_modules`, y las dependencias de `ui/package.json` siguen siendo solo `@tauri-apps/api` y `three`. Toda la decoración se arma con primitivas y colores por vértice.

## S11: Luz según la hora, sombras y legibilidad

### Goal
Cielo y luz por hora sin frames propios, sombras de contacto, estados distinguibles y rótulos legibles.

### Context
Ver Common context. Depende de: S10 S2.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC72 (US19): La luz y el cielo siguen la hora. Check: con el ajuste de hora de prueba en 12:00, 19:30 y 00:30, sacar una captura del mismo piso en cada una. Después, sin ajuste, dejar la app abierta durante un cambio de hora real. Pass:
- AC73 (US19): Las sombras suaves no rompen nada. Check: escenario `overflow` en el piso Software; rotar la cámara 4 veces. Pass: personas y muebles tienen una sombra suave en el piso (con la técnica de A17), sin parpadeos ni bordes dentados visibles al rotar, y AC64 y AC67 siguen pasando con las sombras activas.
- AC74 (US19, US1): Los estados de los cuartos se distinguen a toda hora. Check: escenario `multi-team`, piso Software, con un cuarto trabajando (iluminado), uno esperando (atenuado) y uno vacío (oscuro), con la hora de prueba en 12:00, 19:30 y 00:30. Un script mide el brillo medio del piso de cada cuarto en cada captura. Pass:
- AC75 (US17, US18, US19): La escena se sigue leyendo bien. Check: a 1200x760, en el piso Software de `overflow`, con la hora de prueba en 12:00 y en 00:30, y el escenario de AC1 activo. Pass:

## S12: Mecanismo opt-in y % real

### Goal
Aviso, backup por opción, deshacer, encadenado de statusLine y % real del límite.

### Context
Ver Common context. Depende de: S5 (Paso 0A antes; se saltea si falla).

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC37 (US8): Activar avisa antes de escribir. Check: en una copia de prueba de la carpeta de Claude (`AGENT_OFFICE_CLAUDE_DIR`), con un `settings.json` sin `statusLine`, tocar «Activar % real». Pass:
- AC38 (US8): El % real reemplaza la estimación. Check: con la opción activa, pasarle al comando de status line instalado un JSON de ejemplo con `rate_limits.five_hour.used_percentage` 47, `resets_at` 16:00 y `seven_day` 22. Pass: en 2 s o menos, el panel muestra «47 % (real) · se libera 16:00» y «7 días: 22 %», y la alerta de US4 usa el % real. Durante la prueba, el comando no hace conexiones fuera de loopback.
- AC39 (US8): La status line existente sigue funcionando. Check: un `settings.json` con una `statusLine` propia cuyo comando imprime «MI BARRA». Activar la opción y pasarle al comando instalado el JSON de AC38. Pass:
- AC40 (US8): Deshacer restaura sin pisar cambios del usuario ni la otra opción. Check: con el control apagado, tocar «Deshacer % real» en tres casos: (a) sin cambios en el archivo desde la activación; (b) después de agregar otra clave a mano; (c) después de que el usuario reemplazó a mano la `statusLine` del encadenador por otra. Pass:
- AC41 (US8, borde): Sin dato real, se vuelve a la estimación. Check: pasarle al comando un JSON sin `rate_limits` (como antes de la primera respuesta o con API key), o no pasarle nada durante más de 10 min. Pass: el panel muestra el % con la etiqueta «estimado» y, si hubo un dato real antes, su antigüedad. No hay errores.

## S13: Responder preguntas desde la app

### Goal
Hooks opt-in, canal local, responder con dos pasos, timeout de 120 s con cuenta regresiva.

### Context
Ver Common context. Depende de: S2 S12 (Paso 0B antes; partes que fallen → US15).

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC43 (US13): Activar avisa y solo agrega lo necesario. Check: como AC37, tocando «Activar control desde Agent Office». Pass:
- AC44 (US13, responder): Una pregunta se contesta desde Agent Office. Check: en un proyecto de prueba con la opción activa, (a) Main hace una pregunta con 3 opciones; elegir la segunda y tocar «Enviar respuesta». (b) Main hace una llamada con 2 preguntas, una de elección única y otra `multiSelect`; elegir una opción en la primera y dos en la segunda, y enviar. Pass:
- AC46 (US13, borde): Con Agent Office cerrado, Claude funciona como sin hooks. Check: con la opción activa, cerrar Agent Office y provocar una pregunta y un permiso. Pass: el diálogo de la app de escritorio aparece y funciona, con 1 s o menos de demora extra frente a la misma prueba sin hooks.
- AC47 (US13, borde): Contestar en otro lado no deja nada colgado. Check: con la pregunta visible en Agent Office, (a) contestarla en la app de escritorio; (b) en otra corrida, tocar «Contestar en Claude» en Agent Office. Pass:
- AC55 (US13): Ni el timeout ni un canal caído traban la sesión. Check: con el control activo, (a) Main hace una pregunta y nadie contesta durante el timeout de control (120 s por defecto, configurable entre 15 y 600 s); (b) con Agent Office abierto, cortar el canal local y provocar una pregunta; (c) volver a habilitar el canal y tocar «Reintentar canal». Pass:

## S14: Aprobar permisos y deshacer el control

### Goal
Aprobar/rechazar de un toque, deshacer del control, canal solo loopback, preguntas previas en solo lectura.

### Context
Ver Common context. Depende de: S13.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC45 (US13, aprobar): Un permiso se aprueba o se rechaza desde Agent Office. Check: en modo `default`, una sesión pide permiso para un comando Bash. Usar un comando de 300 caracteres cuya parte final difiera de la inicial. Probar «Aprobar» en una corrida y «Rechazar» en otra. Pass:
- AC48 (US13): Deshacer saca los hooks. Check: con el % real apagado, tocar «Deshacer control» en los casos (a) y (b) de AC40. Pass: los hooks de la app desaparecen, los hooks propios del usuario quedan intactos, el resto del archivo queda como en AC40 (en (a), con el hash del backup del control) y, en las preguntas y permisos siguientes, no se lanza ningún proceso del hook (comprobado en la lista de procesos). Con el % real activo, el deshacer sigue la regla de AC52.
- AC49 (US13): El canal es solo local. Check: con la opción activa, correr AC44 y AC45 con `measure-resources.ps1 -Network` y listar los puertos en escucha de la app con `Get-NetTCPConnection -State Listen`. Además, mandar al canal un mensaje mal formado. Pass:
- AC59 (US13, US15): Una pregunta que llegó antes de poder contestarla queda en solo lectura. Check: (a) con el control apagado, Main hace una pregunta; activar el control con la pregunta todavía pendiente. (b) Con el control activo y Agent Office cerrado, Main hace una pregunta; abrir Agent Office. (c) En los dos casos, Main hace después otra pregunta. Pass:
- AC60 (US13): Responder es de dos pasos y aprobar, de uno. Check: con el control activo, Main hace una pregunta con 3 opciones; recorrer las opciones con el teclado, elegir una y no enviar durante 10 s; después tocar «Enviar respuesta». En otra corrida, pedir un permiso. Pass:

## S15: Dos opciones juntas, desinstalar y bordes

### Goal
Activar/deshacer en cualquier orden con hash final igual, desinstalador que deshace, aviso del README igual al de la app.

### Context
Ver Common context. Depende de: S12 S14.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC42 (US8, borde): No escribe sobre un archivo inválido o bloqueado. Check: `settings.json` con JSON roto, y en otro intento el archivo abierto en modo exclusivo por otro proceso. Pass: la app no escribe nada, explica por qué y el hash no cambia.
- AC51 (US8, US13): El aviso del README coincide con el de la app. Check: leer el README y el aviso que muestra la app antes de activar cada opción. Pass: el README tiene una sección de opciones opt-in que dice, para cada una, qué escribe en `settings.json`, dónde queda el backup, cómo se deshace, qué canal local usa y que con las opciones apagadas la app es de solo lectura. El aviso de la app dice lo mismo.
- AC52 (US8, US13): Las dos opciones conviven sin romperse. Check: en una copia de prueba con un `settings.json` que ya trae una `statusLine` y un hook propio del usuario, correr dos secuencias: (1) activar % real, activar control, deshacer % real, deshacer control; (2) activar control, activar % real, deshacer control, deshacer % real. Después de cada paso, pasarle al comando de status line el JSON de AC38 y provocar una pregunta. Pass:
- AC63 (US8, US13): Desinstalar no deja la configuración rota. Check: con las dos opciones activas, en una copia de prueba con una `statusLine` y un hook propios del usuario, desinstalar Agent Office con su desinstalador. Después, abrir una sesión, mandar un mensaje y provocar una pregunta. Pass:

## S16: Transversales A: red, solo lectura, *.key

### Goal
Verificaciones finales de privacidad; también corren como regresión al cierre de cada fase.

### Context
Ver Common context. Depende de: todas las anteriores.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC26 (US1–US7, US9, US10, US15): Sin red. Check: `pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 120 -Network` mientras corren AC7 y AC15. Pass: `remoteConnections` del proceso de la app es 0 (el método y la limitación conocida de WebView2 son los de v2-AC11). Los chequeos de v1-AC19 siguen pasando.
- AC27 (US1–US7, US9, US10, US15): Solo lectura sobre `~/.claude` con las opciones opt-in apagadas, que es el valor por defecto. Check: con el escenario `static` (sin escrituras), guardar `Get-FileHash` de todos los archivos de `<tmp>` y del `settings.json` real, usar la app 10 min (panel, notificaciones, línea de tiempo) y volver a calcular. Pass: los hashes son idénticos y no hay archivos nuevos.
- AC28 (US1–US15): Nunca abre `*.key`. Check: Process Monitor con el filtro «Process Name is agent-office.exe» y «Path ends with .key» durante AC1 a AC7 y AC37 a AC50 (incluidos los procesos de la status line y del hook). Pass: 0 eventos.

## S17: Transversales B: recursos, regresión y README

### Goal
Presupuestos, regresión de v1/v2 con el panel abierto y README actualizado.

### Context
Ver Common context. Depende de: todas las anteriores.

### Constraints
Common constraints (verbatim del spec) + conservar todos los IDs de AC y las etiquetas de historia.

### Files to touch (provisional; lo fija el plan del architect)
- `crates/office-core/src/*`, `src-tauri/src/*`, `ui/src/*` según corresponda.

### Out of scope
Los demás slices, Later (US11, US12, US14, US16) y el Out of scope del spec.

### Acceptance criteria
- AC29 (US1–US15): Presupuestos. Check: v1-AC15 con el panel abierto y con la app minimizada mientras detecta esperas, y v2-AC22 con el panel abierto, con las opciones opt-in apagadas y otra vez con las dos activas. Pass: con la vida ambiente por defecto, la CPU visible cumple AC67 (3,0 % o menos). Con `ambientFps` en 0 (modo de bajo consumo), sigue valiendo v1-AC15: 1,0 % o menos con agentes trabajando y 0,3 % o menos en reposo. Minimizada, 0,3 % o menos en los dos modos. Memoria privada total de 500 MB o menos y del host de 40 MB o menos.
- AC30 (US1–US7): Regresión de v2. Check: `cargo test -p office-core`, `npm --prefix ui run build` y los v2-AC de render bajo demanda (v2-AC20) y de cámara (v2-AC19), con el panel abierto a 1200x760 y colapsado a 900x600. Pass: todo pasa; el overlay F3 muestra `fit ok` en los dos tamaños, y con el panel abierto, `ambientFps` en 0 y sin cambios no se dibujan frames.
- AC31 (US1–US7): El README dice la verdad. Check: leer `## Data access and privacy`. Pass: menciona las notificaciones de Windows y qué muestran (título y motivo, sin contenido), que Windows puede guardarlas en su centro de notificaciones, el log de uso (qué guarda, dónde y cómo apagarlo) y que el % del límite es una estimación. Además, la frase «Nothing is persisted» se reescribe para que sea exacta.


## Decisiones del usuario durante el build

- 2026-11-18, plan de S1: aprobado tal cual.
- 2026-11-18, para S2: una sesión que espera por «Pregunta» o «Permiso» sigue visible aunque supere `activeWindowMinutes`, igual que «Terminó» (A12). Respuesta: «Sí, sigue visible».
- 2026-11-27, nuevo slice S4b (después de S4) con 3 ideas del usuario: qué hace cada persona, filtrar sesiones viejas/archivadas, pisos vacíos atenuados o colapsados. Respuesta: «Sí, sumalas». Frenar y mostrar el plan antes de construirlo.
- 2026-11-27, plan de S2: aprobado tal cual. AC58 queda parcial en S2 («Ir a Claude») y S4 lo vuelve a correr completo («Ver qué pasó» abre la línea de tiempo). Respuesta: «Sí, S2 parcial + S4».
- 2026-11-28, AC67 (S9, carril de Codex): el límite de CPU visible sube del 3 % al 4 %. Respuesta: «Subir límite a 4 %». S9 lo cerró Codex en la rama graphics (commit dfd1ee0) con 3,3 % en multi-team.
- 2026-11-28, el usuario pausó el build hasta mañana. Estado: S2 con el fix cycle 1 implementado, re-verificación del tester en pausa (retomar con el mismo tester). Pendiente del usuario: AC100 (a)(b), 10 restauraciones a mano.
- 2026-11-28, S2: AC100 (c) falló después de los 2 ciclos de arreglo (3 de 5 restauraciones desde otro proceso quedaron congeladas). El usuario aprobó un ciclo extra: «Un ciclo extra». Arreglo: mientras el host cree que la ventana está minimizada, chequear el estado real 1 vez por segundo.
- 2026-11-28, S2 terminado. El usuario hizo AC100 (a)(b) a mano: 5 restauraciones desde la barra de tareas y 5 con Win+D, todas bien. Respuesta: «All worked».
- 2026-11-28, plan de S3: aprobado («Aprobar»). AC10 (c) pasa a S13. Paso 0C: el usuario autorizó la instalación temporal aparte «Agent Office 0C» («Sí, autorizo») y pidió saltear C6, que no toca su configuración de Windows («Saltearlo»).
- 2026-11-28, Paso 0C: PASA (ver paso-0c.md). AC8 se exige en la rama con la sesión seleccionada. El clic desde el centro de notificaciones (banner vencido) y con la app cerrada no llega: queda fuera de alcance. La instalación temporal 0C se desinstaló y limpió por completo.
- 2026-11-28, merge del carril gráfico (S9–S11, Codex) en functional: commit dbd431d. Respuesta del usuario: «Yes, merge». Conflictos aditivos en config.rs, commands.rs, lib.rs e ipc.ts, resueltos conservando los dos lados. Pasan todos los tests y los builds.
- 2026-11-29, plan de S4: aprobado («Aprobar»). El tope del log de uso sube de 1 MB a 2 MB para garantizar 30 días (F21). Respuesta: «Subir a 2 MB». Esto cambia el límite de AC24 del spec, y queda anotado en el plan de S4.
- 2026-12-12, plan v4 (`docs/plan-v4-interface.md`): **Fase 1 aprobada** («Aprobá la fase 1»). Se construye como S20, repartida entre Claude (core, tests, simulador y tipos) y Codex (F3, conteo de pisos, nota de «Te esperan» y restauración de la ventana); el reparto está en `## Approval` del plan. La Fase 2 sigue sin aprobar.
- 2026-12-12, después de cerrar S20: Fase 2 del plan v4 → «Revisar el plan primero» (el architect la revisa y vuelve al usuario antes de construir). Puntos de estado sin verde: «Sin verde, solo rojo». «Inicio»/«Transcurrido» desde el comienzo de la sesión: «Desde el inicio de la sesión». PR de `functional` a `main`: «Abrir el PR, sin mergear».
- 2026-12-12, Fase 2 revisada (S21): **aprobada** («Sí, apruebo»). La pregunta 9 (cómo se ven las etapas terminadas) quedó sin responder: se construye la opción por defecto del plan (círculo rojo con tilde blanca, como la referencia); cambiarla es solo CSS.
- 2026-12-14, S21 cerrada: el par de capturas AC16 queda **aprobado** («Sí, apruebo»), junto con la respuesta a la pregunta 9: las etapas terminadas se quedan con el círculo rojo con tilde blanca.
- 2026-12-14, S22: el usuario aceptó dejar sin verificar en vivo el AC de `*.key` y saltear toda la parte manual («Saltear todo lo manual»); el criterio de red se reescribió para aceptar las conexiones del runtime de WebView2 ya documentadas («Sí, reescribilo»); los arreglos visuales de Codex quedaron aprobados («Sí, apruebo»).

## S18: Rediseño visual (pedido del usuario, 2026-12-01)

Respuesta textual del usuario: «Fijate que la oficina está medio aburrida. Hay poco movimiento de agentes, la tipografía y los recuadros son grotescos. Le falta un toque de futurismo y además, los nombres de las sesiones están feos. Fijate que Codex tenga eso en cuenta. Que use buen nivel de design.»

### Goal
1. **Más vida:** los agentes se mueven de forma creíble y ligada a eventos reales (lanzamientos, informes, herramientas), no solo con ✓.
2. **Tipografía y recuadros con buen nivel de diseño:** un sistema de tokens (escala tipográfica, espaciado, radios, color y elevación) que se aplica al panel, la barra lateral, los rótulos, Opciones y las tarjetas.
3. **Un toque de futurismo:** sobrio y legible, sin bajar la accesibilidad ni pasarse de los presupuestos.
4. **Nombres de sesión prolijos:** sin prompts cortados ni rutas crudas, con jerarquía (nombre y proyecto).

### Constraints
Common constraints, más: low poly sin texturas ni modelos de terceros (AC71); presupuestos de AC67 (4 % visible) y de AC29; AC74 y AC75 (legibilidad); ningún estado transmitido solo con color; castellano con voseo; sin red. Si se suma una tipografía, va local y con licencia abierta registrada, y es decisión del usuario.

### Proceso
Primero la **dirección visual** (auditoría con capturas y 2 o 3 direcciones con mockups), que aprueba el usuario. Después el **plan** (S18-plan.md), que también aprueba. Recién entonces se construye.
