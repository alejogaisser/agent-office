# Encargo UI/UX: arreglos, personas en las islas y mensajes entre agentes

Escrito el 2026-12-23. Lo pidió Alejo. Rama `alejogaisser/UI/UX`. Contexto anterior: `docs/plan/tarea-unica.md` y ADR 0038 a 0040.

## Punto de partida
- `main` (c1c1d5a) no tiene el trabajo de «tarea única». Está en local y sin subir: PR 1 (tramos 1-4) termina en `c443602`; PR 2 (tramos 5-9) termina en `78e5c3e`.
- La app instalada en la PC de Alejo es `78e5c3e`. Respaldo de la anterior: `%LOCALAPPDATA%\Agent Office\agent-office.main-22dic.exe` y sus datos en `%LOCALAPPDATA%\agent-office-respaldo-2026-12-23`.
- `tarea-unica/consumo` = `78e5c3e` + estos encargos + 5 pruebas que hoy fallan a propósito, por los errores de la etapa 1.

## Etapa 1: arreglos (aprobada al pegar el prompt)
1. **«Ver quién consume» vacío.** `scan.rs:427` y `:480` vacían el ranking y los costos por modelo cuando la estimación es `Unavailable`, aunque el total exista. Excluir solo `Scanning`. `usage-panel.ts:175` no puede decir «no hay consumo» con un total mayor que 0. Prueba: `the_ranking_explains_the_total_when_the_percentage_is_unavailable`.
2. **«recién · 0 tokens».** `office.rs:790-798` (`hydrate_finished`) reparte 32 MiB del más nuevo al más viejo y saltea al que no entra, pero lo muestra. Repartir el mismo tope: los cortos toman lo que necesitan y los largos se dividen el resto. Mostrar (`office.rs:1127`) con el mismo orden con que se lee. Pruebas: `tests/shown_agents_read.rs` (2). Cambia una regla de `docs/plan.md` y dos pruebas de `tests/fase11.rs` (307 y 344): actualizarlas a la regla nueva, no borrarlas.
3. **Dato que falta.** Si un agente no se leyó, el cartel dice «sin leer», no «0 tokens · recién» (`view-models.ts:437-459`, marca `tokensPartial`).
4. **Recorrido.** Aparece solo si cambia la IA («Codex → Claude»); «Claude → Claude» no se muestra.
5. **Límite de Claude: no arreglar solo la estimación.** `scan.rs:139` y `:325` dan el historial por incompleto por líneas de más de 2 MiB sin consumo. Corregirlo daría un % engañoso: el techo sale de dos choques, y 26 de las últimas 56 ventanas lo superaron. Queda «no se puede estimar» hasta la prueba 6. Las 2 pruebas de `tests/quota_history.rs` sobre esto se marcan `#[ignore]` con el motivo.
6. **Prueba, sin implementar:** Claude Code le pasa a su status line `rate_limits.five_hour` y `seven_day` (`used_percentage`, `resets_at`). Comprobar en una carpeta de prueba si se ejecuta en los chats de Orca. No tocar el `~/.claude/settings.json` real; ya tiene una `statusLine`, que habría que conservar. Si sirve, mostrarle a Alejo el cambio y esperar su OK.

Cierre: tester y reviewer; security reviewer sobre lo que no volvió a mirar (`92134a3` y `d81a054`). Después, preguntarle a Alejo por push, PR y merge de PR 1 y PR 2, uno por uno.

Falta con Alejo en la app real antes del PR 2: relevo de Codex a Claude, lanzamiento por Orca, revisión visual, GPU y consumo.

## Etapa 2: personas y mensajes (el architect planifica; OK de Alejo antes de tocar la escena)
**Problema, en palabras de Alejo:** «que aparezca x5, x8 es malisimo, en un flujo 2d plano aparecen todos y esa es la gracia», sin «un quilombo de islas». «Tambien siento que falta intercomunicacion entre los agentes.»

**Decidido por Alejo:** personas en la isla, tantas como agentes desplegados. Una isla por rol, sin «xN».
- Propuesto: la que trabaja se mueve; la que terminó, se sienta.
- Propuesto: de lejos, un cartel por isla; de cerca, cada persona con su nombre, estado y modelo.
- A resolver: hoy el core solo lee los 8 terminados más nuevos por sesión. Cada persona necesita sus datos, también las anteriores.
- A resolver: qué pasa con muchas personas (20 o más) y su costo de dibujo.

**Mensajes.** Conteo real en dos chats: 38 lanzamientos, 26 mensajes de Main a agentes ya lanzados (`SendMessage`) y 0 de agente a agente. Hoy se dibujan el lanzamiento y el reporte; `SendMessage` solo cambia la actividad de Main (`reducer.rs:70`).
1. Paquete de Main a la persona cada vez que le vuelve a escribir.
2. Relevo «Test engineer → Engineer» cuando Main le escribe a uno después del reporte de otro. Es una deducción: va con otro trazo.
3. Más adelante: archivos compartidos (uno lee lo que otro escribió) y mensajes directos, si existen.
4. Nunca mostrar el texto de los mensajes ni inventar vínculos.

**Después, aparte:** un botón con un mapa 2D de todos los agentes.

## Preguntas abiertas para Alejo
1. Guardar en disco quién lanzó a cada agente, solo ids (recomendado: sí).
2. «Security» pasa a «Security reviewer» (recomendado: sí).
3. En 900×600, pasar la frase del permiso debajo de los botones (recomendado: sí).
4. Lugar propio para la isla de quien releva; hoy usa el del equipo de juegos.
5. Si el pedido avisado no se puede contestar en la app, hoy se abre otro de la misma tarea que sí.
6. Con una sola tarea, la flecha del proyecto muestra la rama o la carpeta.

## Reparto con la rama de IAs
Esta rama es dueña de `ui/src/scene/`, `view-models.ts`, `island-card.ts`, `task-place.ts`, `usage-panel.ts`, `office.rs`, `reducer.rs`, `story.rs` y `scan.rs`. ADR nuevos: 0041 a 0049.

## Entorno
- Navegador: `NODE_PATH=C:/dev/agent-office-b1-gpu/target/qa-b1-gpu/test-deps/node_modules` (carpeta de otro worktree: solo leer), con `TEST_CARD_GPU=1` y `TEST_EDGES_GPU=1`. Máximo dos grupos a la vez en toda la PC.
- Durante el arreglo, solo los casos tocados; la suite entera, una vez al final.
- `b2.cost` falla de forma intermitente, también en la versión anterior.
- Privacidad: nunca imprimir ni guardar en pruebas contenido real de transcripts.
