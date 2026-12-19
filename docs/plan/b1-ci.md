<!-- software-team plan -->
# B1-1 · CI en GitHub Actions (rama `plan/b1-ci`)

## Handoff

### Goal
Que cada PR a `main` y cada push a `main` corra en `windows-latest` los tests de Rust, el typecheck, el build de la UI y los tests de Node baratos, y que quede rojo si algo falla. Motivo: se mergearon muchos PRs en un día sin guarda y Claude y Codex trabajan en paralelo en el mismo repo.

### Context
- Hoy no existe `.github/`. Repo público `alejogaisser/agent-office`; no hay secretos ni hacen falta.
- Workspace Rust: `crates/office-core` (29 archivos de tests de integración, fixtures sintéticos en tempdir) y `src-tauri` (10 módulos con `#[cfg(test)]`). Hay `Cargo.lock` y no hay `rust-toolchain`.
- UI en `ui/` con `package-lock.json` (usar `npm ci`). Scripts que corren en segundos: `typecheck`, `test:kit|chat|world|citadel|roles|motion|scene`. Los tests usan `esbuild` vía `createRequire` desde `ui/`: llega como dependencia transitiva de `vite`, así que `npm ci` alcanza.
- `npm run build` ejecuta antes `prebuild` = `node ../scripts/bake-islands.mjs --roles`. Ese script es determinista (semilla fija 1, 171 para Main, perfiles fijos por rol) y solo escribe `ui/src/scene/baked/test-1.rle` y `roles/*.rle` (archivos TRACKEADOS) si los bytes difieren; con `--check` lanza error en vez de escribir. Por eso CI puede detectar bakes desactualizados.
- `src-tauri/tauri.conf.json` tiene `frontendDist: ../ui/dist` (carpeta ignorada por git). `tauri::generate_context!` falla en compilación si esa carpeta no existe, y `cargo test --workspace` compila `src-tauri`. Hay que crearla antes (ver Diseño).
- `test:ambient` necesita Playwright (no está en `ui/package.json`, el script dice «nunca correr `playwright install`»): fuera de alcance.

### Constraints
- Reglas del README: sin subir transcripts ni artefactos; no se usan secretos; el test de privacidad no se toca.
- Prohibido desactivar o saltear tests; no `continue-on-error`, no `#[ignore]` nuevos.
- Acciones fijadas como mínimo por versión mayor.
- Objetivo: ≤ 10 min de reloj por job con caché caliente.
- No se edita código del proyecto (solo el workflow, este plan y, opcionalmente, README).

### Files to touch
1. `.github/workflows/ci.yml` (nuevo).
2. `docs/plan/b1-ci.md` (este plan).
3. `README.md` (opcional): badge de CI y una línea en «Build and run».
4. `.gitattributes` (condicional, solo si el chequeo de bake sale rojo en Windows por conversión de fin de línea): `*.rle binary`.

### Out of scope
- `test:ambient` (Playwright + Chromium): ítem futuro, requiere decidir cómo instalar el navegador en CI (agregar `playwright` como devDependency y cachear `ms-playwright`), contradice hoy la regla del script.
- `cargo clippy` y `cargo fmt --check`: no se midió si pasan; ítem futuro, no se agregan gates que fallen.
- Bundle NSIS / `tauri build` / workflow de release.
- Protección de rama (checks requeridos): ajuste de GitHub que hace el usuario (ver Recomendaciones).
- Firma, notificaciones de CI, matrices de versiones, dependabot.

### Acceptance criteria
- **B1C-AC1** (estructura). `.github/workflows/ci.yml` existe y cumple: `on` = `pull_request` (branches `main`) + `push` (branches `main`); `permissions: contents: read`; todos los jobs con `runs-on: windows-latest` y `timeout-minutes`; ningún `secrets.`, `upload-artifact`, `continue-on-error` ni `paths`/`paths-ignore`. Comprobación: `Select-String` de esas cadenas sobre el archivo (las tres últimas dan 0 coincidencias) y `actionlint` sin errores si está disponible.
- **B1C-AC2** (verde). En el PR de `plan/b1-ci`, `gh pr checks` muestra los jobs `rust` y `ui` en `pass`.
- **B1C-AC3** (qué corre). En los logs de ese run aparecen ejecutados y en verde: `cargo test --workspace --locked` con `0 failed` en cada binario de tests; `npm ci`; `typecheck`; el chequeo de bake; `npm run build`; y los siete `test:kit`, `test:chat`, `test:world`, `test:citadel`, `test:roles`, `test:motion`, `test:scene`; más el paso «árbol limpio».
- **B1C-AC4** (rojo real, Rust). En una rama descartable `ci-red-rust` (desde `plan/b1-ci`) se cambia una aserción de un test de `crates/office-core/tests/` para que falle (sin `#[ignore]`): el job `rust` queda `fail` y el job `ui` sigue `pass`. Se borra la rama y no se mergea.
- **B1C-AC5** (rojo real, UI). En `ci-red-ui` se rompe una expectativa en `scripts/test-world.mjs`: el job `ui` queda `fail` en el paso `test:world` y los demás tests de Node igualmente se ejecutan (se ven en el log). Rama borrada.
- **B1C-AC6** (bake desactualizado). En `ci-red-bake` se cambia un byte de `ui/src/scene/baked/roles/taller.rle`: falla el paso de chequeo de bake (antes del build), no un paso posterior. Rama borrada.
- **B1C-AC7** (concurrencia). Dos pushes seguidos a `ci-red-rust` dejan el primer run en `cancelled` (`gh run list --branch ci-red-rust`); un push a `main` nunca se cancela por otro (la expresión `cancel-in-progress` es `github.event_name == 'pull_request'`).
- **B1C-AC8** (sin artefactos ni secretos). `gh api repos/alejogaisser/agent-office/actions/runs/<id>/artifacts` devuelve `total_count: 0` para el run del PR.
- **B1C-AC9** (tiempo). Se anota en el PR el tiempo de reloj de cada job: corrida fría (informativa, sin límite) y, tras el primer push a `main` que siembra la caché, una corrida caliente con `rust` ≤ 10 min y `ui` ≤ 5 min (`gh run view <id> --json jobs`). Esta AC queda pendiente hasta el merge.
- **B1C-AC10** (trigger de push). Tras el merge, aparece un run con `event: push` sobre `main` (`gh run list --branch main --event push`). Pendiente hasta el merge.
- **B1C-AC11** (nada saltado). `git diff main -- scripts crates src-tauri ui/src` del PR no muestra cambios a tests ni a código; `Select-String 'ignore|skip|continue-on-error' ci.yml` sin coincidencias.

## Design decisions y trade-offs

- **Dos jobs en paralelo (`rust`, `ui`)**, no uno. No dependen entre sí (se resuelve el `frontendDist` abajo), así el tiempo es el del más lento y un rojo indica de qué lado. Costo: dos instalaciones/checkouts; mínimo.
- **Orden y `frontendDist`.** El job `rust` crea `ui/dist` con un `index.html` mínimo antes de `cargo test` (la carpeta está en `.gitignore`, no ensucia el árbol). Alternativa descartada: hacer que `rust` espere a `ui` y descargue `dist` como artefacto: serializa y rompe la regla de «sin artefactos». El build real de la UI lo valida el job `ui`. Si Tauri rechazara un `dist` casi vacío, plan B: `needs: ui` y reconstruir `dist` con `npm ci && npm run build` dentro del job `rust` (sin artefactos).
- **Triggers.** `pull_request` a `main` y `push` a `main`. Se usa `pull_request` y no `pull_request_target`: en un repo público los PRs de forks corren sin secretos y con token de solo lectura. Sin filtros de rutas: con checks requeridos, un workflow omitido por filtro deja el PR «pendiente» para siempre.
- **Concurrencia.** `group: ci-${{ github.ref }}`, `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. Cancelar solo en PRs: si dos merges seguidos cancelaran el run de `main`, se perdería la corrida que siembra la caché y el registro de qué commit de `main` quedó verde. Es una desviación leve de «cancelar por ref» pedida por el usuario; el usuario puede revertirla.
- **Permisos.** `permissions: contents: read` a nivel de workflow; nada más.
- **Acciones fijadas por versión mayor:** `actions/checkout`, `actions/setup-node`, `Swatinem/rust-cache@v2`, `dtolnay/rust-toolchain@stable` (esta se referencia por rama a propósito: `stable` es su canal). El engineer confirma al escribir el archivo cuál es la última versión mayor de cada una (mínimo: checkout v4, setup-node v4). Fijar por SHA queda como endurecimiento futuro.
- **Node 24.** Es la versión con la que se midió todo en local (typecheck y los 7 tests en verde) y es LTS activa; el README pide «Node 20+», así que no se contradice. Se usa `node-version: 24` (no `latest`) para que un salto de mayor no rompa CI sin aviso.
- **Rust stable**, sin `rust-toolchain` en el repo. Si más adelante se fija un toolchain, CI debe leerlo.
- **`cargo test --workspace --locked`.** `--locked` falla si `Cargo.lock` está desactualizado (detecta PRs que tocaron `Cargo.toml` sin el lock). `--workspace` compila y prueba también `src-tauri`; por eso no se agrega `cargo build` aparte.
- **No se empaqueta Tauri en CI.** `tauri build` compila en release (`lto = true`, `codegen-units = 1`: lento) y descarga herramientas NSIS; el bundle no aporta señal que `cargo test` + `npm run build` no den. Se hará, si se quiere, en un workflow de release aparte.
- **Caché.** `setup-node` con `cache: npm` y `cache-dependency-path: ui/package-lock.json`; `Swatinem/rust-cache@v2` con `save-if: ${{ github.ref == 'refs/heads/main' }}`. Reservar el guardado a `main` evita que muchas ramas paralelas de Claude y Codex llenen los 10 GB del repo y desalojen la caché de `main`. Costo: los PRs nunca guardan caché de Rust, solo la restauran de `main`; el primer run (frío) tarda más.
- **Tests de Node: todos los baratos, no solo `test:scene`.** Cada uno tarda 1–7 s, no usan red ni navegador, y juntos cubren kit, chat, mundo, ciudadela, roles y movimiento; omitirlos dejaría regresiones sin guarda a casi costo cero. Cada test es un paso propio con `if: success() || failure()` para que un rojo no oculte a los demás (esto no saltea nada: los pasos se ejecutan todos).
- **Bake.** Paso explícito `node scripts/bake-islands.mjs --roles --check` desde la raíz, antes del build: falla si los `.rle` trackeados no coinciden con lo que genera el script. Hace falta porque `prebuild` regenera y sobrescribe en silencio, de modo que `npm run build` pasaría aunque el commit tuviera un bake viejo. Al final, un paso «árbol limpio»: `git status --porcelain` debe ser vacío (cubre `.rle` y cualquier test que escriba archivos trackeados; `tsc` corre con `noEmit` y no deja `tsbuildinfo`).
- **Privacidad.** Sin `upload-artifact`, sin `actions/cache` de datos propios más allá de npm y cargo. Los tests usan fixtures sintéticos en tempdir; el runner no tiene `~/.claude`. Los logs de un repo público son públicos: ningún paso imprime variables de entorno ni rutas de usuario.

### Recomendaciones para el usuario (no son pasos del engineer)
- Tras el primer run verde, en GitHub: Settings → Branches → regla para `main` → «Require status checks» con `rust` y `ui`, y «Require branches to be up to date» si se quiere. Sin esto, la CI avisa pero no bloquea.
- Después de mergear, revisar Settings → Actions → «Fork pull request workflows» (aprobación de primeros colaboradores).

## Risks y edge cases

- **`frontendDist` casi vacío** podría no gustarle a `generate_context!` (plan B arriba). Se detecta en el primer run.
- **Tests con timing o red en loopback** (`control*.rs`, `notify`, watchers) pueden ser más lentos o flaky en runners compartidos. Si algo falla, se informa como hallazgo; no se saltea ni se reintenta a ciegas. Un `rerun` manual para confirmar flakiness es válido, pero se anota.
- **Tests WinRT de `src-tauri/src/toast.rs`** corren en una sesión de servidor sin Centro de notificaciones; si fallan, es un hallazgo de diseño (necesitaría una abstracción), no un motivo para saltearlo.
- **Fin de línea en `.rle`.** Sin `.gitattributes`, `core.autocrlf` del runner podría convertir un binario sin bytes NUL y hacer fallar `--check`. Los `.rle` tienen ceros de aire, así que git los detecta como binarios; si igual sale rojo, se agrega `.gitattributes` con `*.rle binary`.
- **Primera corrida fría** de Rust (tauri, `windows`, `notify`) puede pasar de 10 min; el objetivo de 10 min aplica a caché caliente (AC9).
- **Caché solo en `main`:** hasta el primer merge no hay caché de Rust; la medición caliente depende del merge, que decide el usuario.
- **`esbuild` transitivo:** si `vite` cambia de dependencia, los `test:*` fallarían con «esbuild no resuelto»; es una señal válida, no un falso rojo.
- **Acciones de terceros** (`Swatinem`, `dtolnay`) corren con token de solo lectura; riesgo aceptado, mitigado por permisos mínimos.

## Ordered steps

1. Con `plan/b1-ci` ya activa, crear `.github/workflows/ci.yml` con `name: CI`, `env: CARGO_TERM_COLOR: always`, los triggers, `permissions`, `concurrency` y dos jobs, cada uno con `runs-on: windows-latest`, `timeout-minutes: 25`.
2. Job `rust`: `actions/checkout`; `dtolnay/rust-toolchain@stable`; `Swatinem/rust-cache@v2` (`save-if` solo `main`); paso «frontendDist de relleno»: crear `ui/dist` y `ui/dist/index.html` con un HTML mínimo (PowerShell); `cargo test --workspace --locked`.
3. Job `ui`: `actions/checkout`; `actions/setup-node` (`node-version: 24`, `cache: npm`, `cache-dependency-path: ui/package-lock.json`); `npm ci` (`working-directory: ui`); `npm run typecheck`; `node scripts/bake-islands.mjs --roles --check` (raíz); `npm run build`; luego `npm run test:kit`, `test:chat`, `test:world`, `test:citadel`, `test:roles`, `test:motion`, `test:scene` (cada uno su paso, con `if: success() || failure()` y `working-directory: ui`); último paso «árbol limpio»: falla si `git status --porcelain` no está vacío, con `if: success() || failure()`.
4. Validar sintaxis localmente con `actionlint` si está disponible; revisar el YAML contra AC1.
5. Opcional: badge en `README.md` (`https://github.com/alejogaisser/agent-office/actions/workflows/ci.yml/badge.svg`) y una línea en «Build and run» que diga qué corre CI y que `test:ambient` queda fuera.
6. El usuario autoriza el commit y el push de `plan/b1-ci` y abre el PR (el engineer no mergea). Revisar AC2, AC3 y AC8 con `gh`.
7. Ramas descartables `ci-red-rust`, `ci-red-ui`, `ci-red-bake` desde `plan/b1-ci`: un commit roto cada una, verificar AC4–AC7, anotar los links de los runs en el PR y borrar las ramas (sin PR o con PR cerrado sin merge).
8. Si apareciera un rojo legítimo en el primer run (test que falla en CI), no se saltea: se informa y se decide (arreglo del test, o diseño si es del entorno Windows Server).
9. Tras el merge (decide el usuario): registrar AC9 y AC10, marcar la casilla de B1-1 en la nota «Agent Office · Planning (dic 2026)» y anotar la rama en «Coordinación Claude-Codex».

## Open questions y assumptions

- Asumido: `cargo test --workspace` está verde en local (lo informará el usuario). Si no, B1-1 no puede cerrar con checks verdes y hay que decidir antes qué hacer con el test rojo.
- Asumido: crear la carpeta `ui/dist` de relleno basta para compilar `src-tauri` (se confirma en el primer run).
- Pregunta para el usuario (no cambia el diseño): ¿querés que `cancel-in-progress` también cancele runs de `main`? El plan lo deja apagado para `main`.
- Pregunta para el usuario: ¿se agrega Playwright como devDependency en un ítem futuro para cubrir `test:ambient` en CI?
- Al escribir el archivo, verificar las últimas versiones mayores de las acciones (no se consultó la web en este plan).

## Memory

- Decisión con registro: «CI en GitHub Actions: `windows-latest`, dos jobs `rust` y `ui`, sin bundle NSIS, sin `test:ambient`; caché de Rust guardada solo desde `main`».
- Lección candidata (confirmar en el primer run): `src-tauri` exige que exista `ui/dist` al compilar (`frontendDist`), así que cualquier job que compile Rust sin construir la UI necesita una carpeta de relleno.
