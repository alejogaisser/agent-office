<!-- software-team plan -->
# Agent Office al día con gaisser-agents 5.0.0 (rama `plan/roles-5-0`)

Aprobado por Alejo el 2026-12-22. Ruta: brief, un engineer, tester (nivel short) y code reviewer a la vez.

## Handoff

### Goal
Agent Office muestra el equipo de gaisser-agents 5.0.0: sin salas de agentes que ya no existen, sin perder la identidad de esos agentes en sesiones viejas, y con todas las skills que se usaron a la vista en la ficha.

### Why
La 5.0.0 pasó de 25 agentes a 13: varios roles ahora son skills. Alejo mira en la app qué hace su equipo. Hoy la app reserva lugar para agentes que no van a volver, su ficha dice «No encontré su definición» (parece un error) y las skills, que ahora cargan parte del trabajo, a veces no se ven. El test de sincronía no avisó porque compara contra una copia vieja del manifest.

### Context
- `crates/office-core/src/roles.rs`: `TABLE`, `KNOWN_FAMILY_ROLES`, `role_for`, `catalog`.
- `crates/office-core/src/codex.rs`, `safe_role`: valida roles contra las salas del catálogo. Al sacar salas, los retirados caerían en «Subagent». `~/.codex/agents` todavía tiene agentes retirados.
- `crates/office-core/tests/{roles_manifest,roles,layout,codex,skills}.rs`: tests de sincronía, roles, plano, Codex y skills.
- `C:\dev\Agents\dist\roles-manifest.json`: la lista nueva (solo lectura; igual a `origin/main` de ese repo).
- `crates/office-core/src/line.rs`: `parse_line` emite `SkillUsed` solo para la herramienta `Skill`; `skill_name` valida. `Content::Text` descarta el texto del usuario a propósito, por privacidad.
- `ui/src/island-card.ts` (`TEXT`, `whatText`) y `ui/src/view-models.ts` (`islandCard`, `skillNames`, que deduplica por lo que va después del último `:`).
- `ui/src/dev/fixture.ts` y `scripts/test-card.mjs`: el stub de `get_agent_card` y los tests de la ficha.
- Forma real de los transcripts: una skill o un comando propio llamado con `/` es una línea `user` con contenido de texto que empieza con `<command-message>…</command-message>` y sigue con `<command-name>/nombre</command-name>` (y a veces `<command-args>`). Los integrados locales (`/model`, `/reload-plugins`) empiezan directamente con `<command-name>`. Los integrados que son un prompt (`/init`, `/security-review`) usan la misma forma que una skill: cuentan como skill, porque Claude Code también los ofrece así y una lista de excepciones envejecería.
- `docs/decisions/0034-ficha-de-isla-definiciones-de-agentes.md`, `0036-dos-herramientas-un-cielo.md`, `docs/lessons-learned.md`.

Los 12 retirados: `software-performance-reviewer`, `software-db-engineer`, `software-devops`, `software-diagrammer`, `software-docs-writer`, `product-spec`, `content-brand`, `content-writer`, `game-designer`, `game-network-engineer`, `game-programmer`, `game-technical-artist`.

### Constraints
- Los retirados conservan exactamente su `key`, `label`, `color` y `team` de hoy. Solo cambia `room`, que pasa a `<team>-other`.
- Privacidad: del texto del usuario solo puede salir el nombre validado por `skill_name`. Ni argumentos ni texto en eventos, logs o estado. Leer un transcript no puede retener textos grandes en memoria.
- El manifest se copia byte a byte, nunca se edita a mano. No se debilita ni saltea ningún test; cambian solo las expectativas que dependen de las salas retiradas.
- `C:\dev\Agents`, `~/.codex` y `~/.claude` no se tocan. Sin dependencias nuevas.
- Textos de la UI en español rioplatense, solo con `textContent`.
- La nota de retirado sale solo si el plugin es `gaisser-agents` y la definición no está (`missing`). Si el plugin instalado todavía la trae, se muestra la definición.

### Files to touch
- `crates/office-core/src/roles.rs` (modify): los retirados, sin sala propia.
- `crates/office-core/src/codex.rs` (modify): `safe_role` acepta a los retirados.
- `crates/office-core/src/line.rs` (modify): `SkillUsed` por `/` y por lectura de `SKILL.md`.
- `crates/office-core/tests/fixtures/roles-manifest.json` (modify): copia nueva.
- `crates/office-core/tests/*.rs` (modify): casos nuevos y expectativas de salas.
- `ui/src/island-card.ts`, `ui/src/view-models.ts` (modify): la nota de retirado.
- `ui/src/dev/fixture.ts`, `scripts/test-card.mjs` (modify, si hace falta): caso de la ficha.

### Out of scope
- Una isla por coder cuando hay varios en paralelo.
- Los nombres anteriores `dev-*`; voces, retratos y recetas de islas.
- Skills en sesiones de Codex.

### Acceptance criteria
- AC1: la copia del manifest es la de la 5.0.0. Check: `git hash-object crates/office-core/tests/fixtures/roles-manifest.json` contra `git -C C:/dev/Agents rev-parse origin/main:dist/roles-manifest.json`. Pass: iguales.
- AC2: no hay salas de retirados y los 13 activos conservan la suya. Check: `cargo test -p office-core --test roles_manifest`. Pass: 0 fallos sin tocar la lógica de sus tests.
- AC3: los 12 retirados conservan `key`, `label`, `color` y `team`, con `room` = `<team>-other`, en forma plana y con prefijo `gaisser-agents:`. Check: test con los 12 valores escritos a mano. Pass: ok.
- AC4: en Codex, los 12 se reconocen en forma plana, con prefijo y con guiones bajos; un nombre inventado sigue siendo «Subagent». Check: `cargo test -p office-core --test codex`. Pass: ok.
- AC5: `/gaisser-agents:content-team` y `/carrusel` con la forma real cuentan como skill; `/init` también (revisado tras el tester, 2026-12-22); `/model` no, tampoco un mensaje que cita esas etiquetas en el medio, y la línea sigue contando como pedido del usuario. Check: `cargo test -p office-core --test skills`. Pass: ok.
- AC6: ningún argumento ni texto del pedido llega a los eventos ni al estado serializado. Check: centinela en `<command-args>` y en el texto, en el mismo test. Pass: no aparece.
- AC7: una lectura (`Read`) de `…/skills/<nombre>/SKILL.md`, con `/` o `\`, cuenta como `<nombre>` para el agente que la hizo; `…/skills/SKILL.md`, `…/otra/x/SKILL.md`, `…/skills/x/references/y.md` y un nombre inválido no. Check: mismo test. Pass: ok.
- AC8: la ficha de un retirado de `gaisser-agents` sin definición dice «Este agente se retiró del equipo. Ahora es una skill.»; para performance, «Este agente se retiró del equipo. Ahora lo cubre Code reviewer.»; para los cuatro de game, «Este agente se retiró del equipo. Ahora es parte de la skill game-team.». Otro agente sin definición conserva «No encontré su definición en los plugins instalados.». Check: caso en `test-card.mjs`. Pass: `CHECK … ok`.
- AC9: nada más se rompe. Check: `cargo test --workspace --locked`, y en `ui/`: `npm run typecheck`, `npm run build`, `test:kit`, `test:chat`, `test:world`, `test:citadel`, `test:roles`, `test:motion`, `test:scene`, `test:codex-presentation`. Pass: 0 fallos y árbol limpio salvo los archivos de la rama.
- AC10: `test:chat` cubre la voz de los 12 retirados. Check: quitar una de sus entradas de `VOICE_KEYS` en una copia descartable. Pass: el check `roles` falla, y vuelve a verde al restaurarla.
