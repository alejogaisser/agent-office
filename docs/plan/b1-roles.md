<!-- software-team plan -->
# B1-4 · Test de sincronía de roles (rama `plan/b1-roles` en los dos repos)

## Handoff

### Goal
`gaisser-agents` genera `dist/roles-manifest.json` (la lista de equipos y agentes) desde sus fuentes, y su CI falla si el archivo está desactualizado. `agent-office` guarda una copia fija en `crates/office-core/tests/fixtures/roles-manifest.json` y un test falla si `crates/office-core/src/roles.rs` no la cubre: cada agente del manifest tiene que caer en un rol conocido, y no puede quedar un rol de gaisser en `roles.rs` que falte en el manifest. Hoy coinciden los 25 agentes (software 11, product 4, content 5, game 5), pero nada lo garantiza.

### Context
- **gaisser-agents** (`C:\dev\Agents`, clon local 4 commits atrás de `origin/main` cf9e5d9; el plan usa el árbol local como referencia y el engineer trabaja sobre `origin/main`). Fuentes: `catalog.json` (`plugin.name` = `gaisser-agents`, `teams` en orden) + `teams/<team>/team.json` + `teams/<team>/agents/<agent>/`. `scripts/build.py`: `load_sources` deja `catalog["_teams"][team]["agents"]` (nombres ordenados); `render_outputs(catalog)` devuelve `{ruta: contenido}`; `check_outputs` compara cada salida con el disco (normaliza CRLF) y marca «missing» u «out of date»; `check_version_bumps` exige subir `plugin.version` si cambió cualquier cosa bajo `dist/`. CI (`.github/workflows/ci.yml`, ubuntu): `build.py --check`, `build.py --check --base-ref origin/<base>`, `python -m unittest discover -s scripts/tests`. `CONTRIBUTING.md` §4: MAJOR quitar/renombrar agente, MINOR agregar agente/skill/capacidad, PATCH redacción.
- **Nombre en los transcripts**: Claude Code nombra al subagente de un plugin como `<plugin>:<agente>` (p. ej. `gaisser-agents:software-architect`; así lo usan los tests actuales de `roles.rs`). `role_for` se queda con lo que va después del último `:` (`rsplit(':')`), así que la clave es el nombre plano del agente.
- **agent-office**: `office_core::roles::role_for(Option<&str>, bool) -> RoleInfo {key, label, color, team, room}` y `office_core::roles::catalog() -> Catalog` (equipos con `rooms`). Rol conocido hoy ⇔ `room == nombre del agente`: los de software salen de `TABLE` (`room = keys[0]`), los de product/content/game de `KNOWN_FAMILY_ROLES` (`room = key`). El camino de respaldo da `room = "<team>-other"` (familias desconocidas, `software-*` desconocido) o `general-other` con color de `PALETTE`. `serde_json` ya es dependencia de `office-core`. CI (B1-1) corre `cargo test --workspace --locked` en cada PR.

### Constraints
- **Punto de aprobación del usuario**: una regla vieja de coordinación decía «nada de escribir en `C:\dev\Agents`». Este ítem necesita una rama, cambios y un PR ahí (más un `git pull --ff-only` de `main` para ponerse al día). No se toca ese repo sin el OK explícito del usuario.
- El engineer no commitea ni mergea en ningún repo; los commits, push y PR los autoriza el usuario. Una rama y un PR por repo, `plan/b1-roles` en los dos.
- El test de agent-office no usa red, ni `~/.claude`, ni `C:\dev\Agents`: lee la copia fija con `include_str!`.
- No se desactiva ni se saltea ningún test (`#[ignore]`, `skip`, etc.). No se cambia `roles.rs`: hoy cubre los 25 agentes.
- `scripts/build.py` es solo ASCII (regla `ASCII_ONLY` del repo).

### Files to touch
gaisser-agents (`C:\dev\Agents`, rama `plan/b1-roles` desde `origin/main`):
1. `scripts/build.py`: constante `ROLES_MANIFEST_PATH`, función `render_roles_manifest(catalog)`, alta en `render_outputs`, docstring.
2. `scripts/tests/test_build.py`: sumar el archivo a los conjuntos esperados, excluirlo del test de archivos en disco, clase `RolesManifestTest` y un caso en `SyncTest`.
3. `catalog.json`: subir `plugin.version` un MINOR.
4. `dist/roles-manifest.json` (nuevo, generado) + los `plugin.json` regenerados por el bump (`dist/claude-code/gaisser-agents/.claude-plugin/plugin.json`, `dist/codex-plugin/gaisser-agents/plugin.json`).
5. `CONTRIBUTING.md` §2: el nuevo archivo generado en la lista, una línea sobre quién lo consume.

agent-office (`C:\dev\agent-office`, rama `plan/b1-roles`, ya activa):
6. `crates/office-core/tests/fixtures/roles-manifest.json` (nuevo: copia byte a byte del de gaisser).
7. `crates/office-core/tests/roles_manifest.rs` (nuevo).
8. `README.md`: párrafo «Role sync with gaisser-agents» en «Build and run».
9. `docs/plan/b1-roles.md` (este plan).

### Out of scope
- Cambiar `roles.rs`, colores, etiquetas, salas o la UI. `ui/src/view-models.ts` (`VOICE_KEYS`) tiene su propio mapa de roles: queda sin guarda (ítem futuro si se quiere).
- Descargar el manifest en tiempo de build/test, scripts de sincronización o un bot que abra PRs.
- Alias viejos de `TABLE` (`architect`, `coder`, `engineer`, `tester`) y roles generales (`Explore`, `Plan`, `general-purpose`): no se controlan contra el manifest.
- Nombres de Codex (`snake_case`): el manifest lista los nombres fuente, que son los de Claude Code.

### Acceptance criteria
gaisser-agents (desde `C:\dev\Agents`, en `plan/b1-roles`):
- **B1R-AC1** (formato). `dist/roles-manifest.json` existe; `python -c` que lo carga da: claves de primer nivel exactamente `["plugin","schema_version","teams"]`, `plugin == "gaisser-agents"`, `schema_version == 1`, sin ninguna clave `version` en ningún nivel; equipos ordenados por nombre (`content-team, game-team, product-team, software-team`), agentes ordenados por `name` dentro de cada equipo, 25 agentes en total (5/5/4/11). Los bytes no tienen `\r` y terminan en exactamente un `\n`.
- **B1R-AC2** (en sincronía). `py -3 scripts/build.py --check` sale con código 0 y termina en `0 error(s), 0 warning(s)`.
- **B1R-AC3** (desincronía detectada). Cambiar a mano un nombre en `dist/roles-manifest.json` hace que `build.py --check` salga con 1 y diga `ERROR dist/roles-manifest.json: generated file is out of date`; borrarlo da `generated file is missing`. Se restaura con `git checkout -- dist/roles-manifest.json` y AC2 vuelve a pasar.
- **B1R-AC4** (agente nuevo). `RolesManifestTest.test_new_team_appears` (repo temporal con `add_team("x-team", ...)`) verifica que el agente nuevo aparece en el manifest renderizado bajo `x-team`. Pasa.
- **B1R-AC5** (bump). `py -3 scripts/build.py --check --base-ref origin/main` sale con 0; `catalog.json` tiene `plugin.version` = la versión de `origin/main` con MINOR+1 y PATCH=0; sin el bump, el mismo comando da `dist/ changed but plugin.version was not bumped`.
- **B1R-AC6** (tests). `py -3 -m unittest discover -s scripts/tests -v` con 0 fallos (incluye los conjuntos de archivos actualizados y `RolesManifestTest`). En el PR, los jobs `build`, `claude-cli` e `install-scripts` en `pass`.

agent-office (desde `C:\dev\agent-office`, en `plan/b1-roles`):
- **B1R-AC7** (copia fiel). `git -C C:\dev\agent-office hash-object crates/office-core/tests/fixtures/roles-manifest.json` es igual a `git -C C:\dev\Agents rev-parse origin/main:dist/roles-manifest.json` (con `origin/main` ya incluyendo el merge del PR de gaisser).
- **B1R-AC8** (verde). `cargo test -p office-core --test roles_manifest` corre 3 tests y da `3 passed; 0 failed`; `cargo test --workspace --locked` sin fallos. En el PR, los jobs `rust` y `ui` en `pass`.
- **B1R-AC9** (rojo por agente sin rol). Cambio descartable: agregar `{"name": "software-fake-role"}` a `software-team` en la copia fija. `cargo test -p office-core --test roles_manifest` falla en `manifest_agents_have_known_roles` con un mensaje que contiene `software-fake-role` y `software-other`. Se revierte con `git checkout -- crates/office-core/tests/fixtures/roles-manifest.json`; AC8 vuelve a verde.
- **B1R-AC10** (rojo por rol viejo). Cambio descartable: quitar `software-devops` de la copia. Falla `no_stale_gaisser_rooms` con un mensaje que contiene `software-devops`. Revertir igual que AC9.
- **B1R-AC11** (rojo por renombre). Cambio descartable: renombrar `product-ux` a `product-ux-designer`. Fallan los dos tests (`product-ux-designer` cae en `product-other`; sobra la sala `product-ux`). Revertir igual que AC9.
- **B1R-AC12** (nada saltado ni externo). `Select-String -Pattern 'ignore|skip|\.claude|C:\\dev\\Agents|std::fs|http' crates/office-core/tests/roles_manifest.rs` no da coincidencias; `git diff main --stat` del PR solo lista los archivos 6 a 9.
- **B1R-AC13** (documentado). `README.md` tiene el párrafo «Role sync with gaisser-agents», que dice que gaisser-agents es la fuente de verdad y da el comando para refrescar la copia.

## Design decisions y trade-offs

- **Esquema mínimo** (`schema_version` 1):
  ```json
  {"plugin": "gaisser-agents", "schema_version": 1,
   "teams": [{"agents": [{"name": "content-brand"}, ...], "team": "content-team"}, ...]}
  ```
  Se serializa con `json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False) + "\n"` y se escribe en UTF-8 con LF (lo hace `write_outputs`; `.gitattributes` ya dice `eol=lf`). Equipos ordenados por `team` y agentes por `name`, no en el orden de `catalog.json`: reordenar el catálogo no cambia el archivo. Los agentes son objetos `{name}` y no strings: más adelante se pueden sumar campos sin romper al lector (serde ignora lo que no conoce). `team` es el nombre del equipo en gaisser (`software-team`); agent-office quita el sufijo `-team` para compararlo con su clave (`software`).
- **Sin `plugin.version`**. Cualquier bump, aunque sea de redacción (PATCH), cambiaría el archivo y dejaría la copia de agent-office «vieja» sin ningún cambio de roles: ruido y refrescos sin sentido. El manifest cambia solo cuando cambia el plantel. **Con `plugin`** (el nombre): es estable y es el prefijo que usan los transcripts (`gaisser-agents:<agente>`); el test prueba las dos formas, plana y con prefijo. Si el plugin se renombra (ya pasó: `renames`), la copia cambia y eso sí importa.
- **Todos los agentes de todos los equipos**, sin filtrar por `targets`: el manifest es neutral respecto de la herramienta, como `teams/`. Hoy los 4 equipos apuntan a `claude-code`.
- **Ubicación `dist/roles-manifest.json`** (pedido del usuario), fuera de `GENERATED_DIRS`, tratado como las dos `marketplace.json`: ruta única en `render_outputs`, controlado por `check_outputs`. Lo que se pierde: si algún día el build deja de generarlo, el archivo viejo no se marca como «extra». Se acepta. Alternativa descartada: meterlo en `dist/claude-code/gaisser-agents/`, porque lo empaquetaría dentro del plugin instalado y lo mezclaría con el validador de Claude.
- **Bump MINOR, obligatorio.** `check_version_bumps` falla ante cualquier cambio en `dist/`. Un archivo publicado nuevo, aditivo y compatible, en semver es MINOR (la regla de CONTRIBUTING habla de «capability»). PATCH sería «redacción», que no es el caso. Después de este PR, el manifest solo cambia cuando se agrega, renombra o quita un agente, y eso ya exige su propio bump: no hay bumps extra a futuro.
- **Test de agent-office: rol conocido ⇔ `room == nombre del agente`** y `team == team del manifest sin "-team"`. Es la condición exacta que separa `TABLE`/`KNOWN_FAMILY_ROLES` del camino de respaldo (`*-other`, `PALETTE`) sin tocar `roles.rs` ni exponer sus constantes. Además, la sala tiene que existir en `catalog()` para ese equipo.
- **También falla si sobran roles (recomendado: sí).** Se recorren las salas de `catalog()` de los equipos `software`, `product`, `content` y `game`, sin `*-other`; cada una tiene que ser un agente del manifest. Así se detectan renombres (la sala vieja queda vacía en el edificio para siempre y el nombre nuevo cae en `Other`) y agentes retirados. `general` queda fuera (Explore, Plan, general-purpose son de Claude Code, no de gaisser), y también los alias (`architect`, `coder`, …), que no son salas. Lo que cuesta: cuando gaisser retire un agente, refrescar la copia pone el test en rojo hasta sacar la sala. Es justo la señal que se busca, y llega solo cuando alguien refresca a propósito.
- **`include_str!("fixtures/roles-manifest.json")`**: el archivo queda embebido al compilar, sin IO en tiempo de test, y si falta, no compila. Se parsea con `serde_json::Value`, sin structs nuevos.
- **Refresco manual y documentado, sin script.** Es un `Copy-Item` (desde el clon) o un `Invoke-WebRequest` al raw de GitHub, más `cargo test`. Una herramienta nueva no se justifica para un archivo que cambia pocas veces al año. Dirección única: gaisser-agents → agent-office, y la copia nunca se edita a mano.
- **Orden entre repos: primero gaisser-agents, después agent-office.** El PR de agent-office copia el archivo de la rama de gaisser una vez que su CI está verde, y antes de mergear se confirma la igualdad con `origin/main` (AC7). Alternativa descartada: una copia hecha a mano que «debería» coincidir. Puede diferir en espacios u orden y nadie lo vería hasta el primer refresco. Además, la fuente de verdad tiene que existir antes que su copia.

## Risks y edge cases

- **Clon local atrasado** (4 commits): si el engineer arranca desde el `main` local, el bump y los conjuntos de archivos de los tests quedan mal. Primero va `git fetch` y la rama se crea desde `origin/main`. Los 4 commits pueden traer agentes o archivos nuevos: los conjuntos esperados se ajustan a lo que haya ahí.
- **Fórmula de cantidad en `test_t1_clean_repo_and_generated_set`** (`7 + 2*… `): pasa a `8 + …`.
- **`test_every_dist_file_comes_from_the_build`** compara los archivos en disco de `GENERATED_DIRS` con las salidas menos las dos marketplaces: hay que restar también `ROLES_MANIFEST_PATH`, o falla.
- **`claude plugin validate . --strict`** valida la marketplace de la raíz y `dist/claude-code/*/`. Un archivo suelto en `dist/` no debería afectarlo; se confirma en el job `claude-cli` (AC6).
- **CRLF en Windows** (agent-office no tiene `.gitattributes`): el test parsea JSON, no le importa. AC7 usa `hash-object`, que aplica la normalización de git.
- **Un equipo nuevo en gaisser** (p. ej. `data-team`): sus agentes caen en `general-other` y el test falla con un mensaje claro. Es lo correcto, porque agent-office necesitaría un piso nuevo (decisión 0006).
- **Transcripts viejos** con un agente retirado: después de sacar su sala caen en `<team>-other`. Se acepta.

## Ordered steps

**Fase A, gaisser-agents (solo con la aprobación del usuario):**
1. `git -C C:\dev\Agents fetch` y `git -C C:\dev\Agents switch -c plan/b1-roles origin/main`. Confirmar `git status` limpio.
2. `scripts/build.py`: `ROLES_MANIFEST_PATH = "dist/roles-manifest.json"` junto a las otras rutas; `ROLES_MANIFEST_SCHEMA = 1`.
3. `def render_roles_manifest(catalog) -> str`: arma `{"plugin": catalog["plugin"]["name"], "schema_version": ROLES_MANIFEST_SCHEMA, "teams": [{"team": t, "agents": [{"name": a} for a in sorted(catalog["_teams"][t]["agents"])]} for t in sorted(catalog["teams"])]}` y devuelve `json.dumps(..., indent=2, sort_keys=True, ensure_ascii=False) + "\n"`.
4. En `render_outputs`, antes del `return`: `out[ROLES_MANIFEST_PATH] = render_roles_manifest(catalog)`. Sumar la línea `dist/roles-manifest.json  Team and agent roster (consumed by agent-office)` al docstring del módulo.
5. `catalog.json`: MINOR+1 sobre la versión de `origin/main`, PATCH=0.
6. `py -3 scripts/build.py` (escribe el manifest y los `plugin.json`), después `py -3 scripts/build.py --check` y `--check --base-ref origin/main`.
7. `scripts/tests/test_build.py`:
   - `test_generated_file_set` y `test_t1_clean_repo_and_generated_set`: agregar `"dist/roles-manifest.json"`; en la fórmula, `7` → `8`.
   - `test_every_dist_file_comes_from_the_build`: restar también `build.ROLES_MANIFEST_PATH`.
   - `SyncTest.test_modified_roles_manifest`: editar el archivo en el repo temporal y esperar `has_error(..., "out of date", "dist/roles-manifest.json")`.
   - Nueva `class RolesManifestTest(TeamFixture)`: `test_matches_sources` (con el repo real: parsear `render_outputs(...)[ROLES_MANIFEST_PATH]`, comparar contra `catalog["teams"]`/`_teams` ordenados; los nombres `== AGENTS + CONTENT_AGENTS + PRODUCT_AGENTS + GAME_AGENTS` como conjunto; ninguna clave `version`), `test_bytes_are_canonical` (sin `\r`, termina en un solo `\n`, igual a `json.dumps(json.loads(x), indent=2, sort_keys=True, ensure_ascii=False) + "\n"`), `test_new_team_appears` (`add_team("x-team", ["claude-code"])` y el agente nuevo aparece bajo `x-team`), `test_catalog_order_does_not_matter` (invertir `catalog.json` `teams` en el repo temporal y comparar: mismo manifest).
8. `CONTRIBUTING.md` §2: viñeta `dist/roles-manifest.json (team and agent roster, read by agent-office's role sync test; changes only when an agent is added, renamed or removed)`.
9. Correr AC1–AC6 en local. El usuario autoriza commit, push y PR; se espera CI verde y el merge.

**Fase B, agent-office (después del merge de A, o con el archivo de la rama de A y AC7 revisado antes de mergear):**
10. Copiar `C:\dev\Agents\dist\roles-manifest.json` a `crates/office-core/tests/fixtures/roles-manifest.json` con `Copy-Item`, sin editarlo.
11. `crates/office-core/tests/roles_manifest.rs`, con `const MANIFEST: &str = include_str!("fixtures/roles-manifest.json");` y un helper `fn manifest() -> Vec<(String /*team sin -team*/, Vec<String>)>` (más el `plugin`) que use `serde_json::Value` y `expect` con mensaje claro:
    - `manifest_is_well_formed`: `schema_version == 1`, `plugin` no vacío, al menos un equipo, cada equipo termina en `-team` y tiene al menos un agente, nombres únicos.
    - `manifest_agents_have_known_roles`: para cada agente y para cada forma (`name` y `format!("{plugin}:{name}")`), `role_for(Some(form), false)` cumple `room == name`, `team.as_deref() == Some(team)`, `!label.trim().is_empty()`, `color.starts_with('#')`, y `room` está entre las salas de `catalog()` de ese equipo. Junta todas las fallas en un `Vec` y hace `assert!` al final con la lista `form -> room/team`, así un solo run muestra todo.
    - `no_stale_gaisser_rooms`: para `t in ["software","product","content","game"]`, las salas de `catalog()` de `t` sin `"{t}-other"` tienen que estar en el conjunto de agentes del manifest; el mensaje lista las que sobran.
12. `README.md`, en «Build and run» después del párrafo de CI, un párrafo «Role sync with gaisser-agents» que diga: la fuente de verdad es `dist/roles-manifest.json` de gaisser-agents; `crates/office-core/tests/roles_manifest.rs` falla si `roles.rs` no cubre un agente o conserva una sala de un agente que ya no existe; cómo refrescar: `Copy-Item <clon>\dist\roles-manifest.json crates\office-core\tests\fixtures\roles-manifest.json` (o `Invoke-WebRequest https://raw.githubusercontent.com/alejogaisser/gaisser-agents/main/dist/roles-manifest.json -OutFile ...`), después `cargo test -p office-core --test roles_manifest`, y si falla, se ajusta `roles.rs` (nunca la copia).
13. Correr AC7, AC8, AC12 y AC13; después AC9–AC11 uno por uno, revirtiendo cada vez con `git checkout -- <fixture>` y confirmando `git status` sin cambios en el fixture. Ningún cambio descartable se commitea.
14. El usuario autoriza commit, push y PR (`plan/b1-roles`) y revisa los jobs `rust` y `ui` en verde.

## Open questions y assumptions

- **Aprobación (cambia el alcance)**: ¿autoriza el usuario escribir en `C:\dev\Agents` (fetch, rama, cambios, PR) a pesar de la regla vieja? Sin eso, solo se puede hacer la fase B con una copia hecha a mano, que este plan descarta.
- Asumido: `origin/main` de gaisser sigue con 25 agentes en 4 equipos. Si los 4 commits nuevos agregaron alguno, AC1 y AC8 usan el número real, y si `roles.rs` no lo cubre, AC8 queda rojo con razón: hay que decidir aparte (fuera de este ítem) si se suma el rol.
- Asumido: bump MINOR. Si el usuario prefiere PATCH para un archivo que no cambia el comportamiento del plugin, solo cambia AC5.
- Recomendado y adoptado: fallar por salas sobrantes. Si el usuario no lo quiere, se borra `no_stale_gaisser_rooms` y AC10 (y la mitad de AC11).

## Memory

- Decisión con registro (al cerrar): «Sincronía de roles: gaisser-agents es la fuente de verdad (`dist/roles-manifest.json`, sin versión del plugin); agent-office guarda una copia fija y su test exige `room == agente` para cada agente y falla si sobran salas de gaisser; refresco manual documentado».
- Lección: en `roles.rs`, «rol conocido» equivale a `room == nombre del agente`. Es la forma de chequearlo sin exponer `TABLE` ni `KNOWN_FAMILY_ROLES`.
