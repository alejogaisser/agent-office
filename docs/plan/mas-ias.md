# Encargo LLMs: cualquier IA en Agent Office

Escrito el 2026-12-23. Lo pidió Alejo. Rama `alejogaisser/LLMs-implementation`. Contexto: `docs/plan/tarea-unica.md` (secciones «Contrato», «Qué pide una fuente nueva» y «Prueba en papel con datos de esta PC») y ADR 0038 a 0040.

## Problema
Alejo pasa tareas entre Claude, Codex y otras IA. Hoy la app solo lee Claude y Codex. Quiere «que puedas meter cualqueir IA»: «openclaw, opencode, qwen, deepseek, IA local, etc.», que un LLM nuevo no traiga conflictos, y ver «que modelo usa ese agente».

`main` no tiene la base. Está en local y sin subir, en `tarea-unica/ui-proyecto`.

## Una distinción que ordena todo
- **Herramienta:** el programa que corre la sesión (Claude Code, Codex, OpenCode, Copilot). Cada una guarda sus datos a su manera y necesita su lector.
- **Modelo:** el que responde (DeepSeek, Qwen, uno local con Ollama). No necesita lector: se ve a través de la herramienta que lo usa.

## Etapa 1: investigar y planificar (sin código de producto)
Vistos en esta PC, solo por nombre: OpenCode (`~/.local/share/opencode/opencode.db`), Copilot CLI (`~/.copilot/session-state/` y bases), Antigravity (`~/.gemini/antigravity/`) y Ollama. No se comprobó su formato ni si tienen sesiones útiles. OpenClaw no apareció en las carpetas revisadas.

Por herramienta: dónde guarda las sesiones, si el formato está documentado y es estable, y si trae carpeta de trabajo, modelo, agentes, quién lanzó a quién, estado, tokens y permisos. Decir qué no se puede saber.

El architect entrega un plan con: orden recomendado (OpenCode y Copilot primero, como pidió Alejo), un contrato que permita sumar una herramienta sin tocar las demás, qué se muestra de una IA sin lector (evaluar la lista de agentes de Orca, `orca agent list`, sin usar su base interna) y criterios de aceptación. Alejo lo aprueba antes de implementar.

## Etapa 2: lectores
Uno por herramienta, cada uno en su módulo y con su PR. La sesión entra en su tarea y su proyecto como las de Claude y Codex, con herramienta y modelo por separado.

## Etapa 3: islas, interacciones y mensajes de las IA nuevas
Empieza cuando la rama UI/UX (personas en las islas y mensajes entre agentes) esté en `main`. Reusa ese sistema. Misma estética: islas nuevas con las piezas existentes y capturas para Alejo antes de cada PR.

## Límites
- Todo en solo lectura. Las bases SQLite se abren sin escribir ni bloquear a su programa.
- Nunca abrir credenciales (`auth.json`, `config.json` con tokens, `*.key`, `id_*`), ni mandar datos afuera.
- Nunca imprimir ni guardar en pruebas contenido real de sesiones: solo nombres de campos, tipos, conteos, horas y modelos. Pruebas con datos inventados.
- No usar modelos gratuitos de terceros con código o datos privados.
- Lo que una herramienta no informa se dice; no se inventa.

## Reparto con la rama UI/UX
Esta rama es dueña de los lectores nuevos, `tool.rs`, `launch.rs`, `place.rs` y `src-tauri/src/worker/host.rs`. No toca `ui/src/scene/`, `view-models.ts`, `office.rs`, `reducer.rs` ni `scan.rs` hasta la etapa 3; si hace falta, avisarle a Alejo. ADR nuevos: desde el 0050.

## Entorno
Máximo dos grupos de pruebas de navegador a la vez en toda la PC. Durante el trabajo, solo los casos tocados; la suite entera, una vez al final.

---

<!-- software-team plan -->
# Plan: lectores para cualquier IA

Estado: **aprobado por Alejo** (23/12/2026), con Antigravity en segundo lugar. Lo de arriba es el encargo y no cambió. Datos: [investigación](mas-ias-investigacion.md), con mis correcciones al final. Decisiones: ADR [0050](../decisions/0050-cada-lector-nuevo-aparte.md), [0051](../decisions/0051-leer-sqlite-ajeno.md), [0052](../decisions/0052-una-ia-sin-lector-no-aparece.md) y [0053](../decisions/0053-un-lector-se-aprueba-con-datos-reales.md).

## Resumen para Alejo

- **Empezamos por OpenCode, y con eso entra casi todo.** DeepSeek, Qwen, Gemma o un modelo de tu PC corren adentro de OpenCode: un solo lector los muestra a todos, con el modelo y quién lo sirve.
- **Cada IA nueva va por su cuenta.** Si una se rompe, se traba o cambia su formato, Claude, Codex y las demás siguen igual. La rota dice «Sin dato de estado» en vez de mentir.
- **Copilot va después de Antigravity y necesita algo tuyo.** En tu PC no hay ni una conversación de Copilot. Las 8 carpetas que se ven las creó sola la app de GitHub. Hace falta una charla corta de prueba, inventada, antes de darlo por bueno.
- **Antigravity es el que más usaste de los tres** (17 de diciembre). Va segundo, después de OpenCode.
- **OpenCode está cambiando.** Tenés la versión 1.19.6. Ya existe la 2, que guarda todo distinto. El plan cubre las dos, en dos pasos.
- **No recomiendo usar la lista de agentes de Orca.** Hoy solo repetiría los que ya ves, y no dice el modelo.
- **No se ve** cuándo OpenCode espera un permiso: no lo guarda en ningún lado. Puede decir «trabajando» cuando te está esperando.

### Qué se ve de cada IA

**Sí**: comprobado con datos de esta PC. **Esquema**: lo dice su esquema o su código público, sin datos para comprobarlo. **No**: no se puede.

| | Claude | Codex | OpenCode 1 | OpenCode 2 | Copilot | Antigravity | IA sin lector |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Carpeta y tarea | Sí | Sí | Sí | Esquema | Sí | Sí | No |
| Modelo | Sí | Sí | Sí, y quién lo sirve | Esquema | Esquema | Sí, en las creadas desde el 17/12 | No |
| Terminó | Sí | Sí | Sí | Esquema | Esquema, con una duda (abajo) | Sí; un comando largo figura hecho enseguida | No |
| Trabajando | Sí | Sí | Sí | Esquema, lo anota mejor que la 1 | Esquema | Sí | No |
| Subagentes | Sí | Sí | Sí | Esquema | Esquema | Sí | No |
| Quién lanzó a cada subagente | Sí | Sí | Sí | Esquema | Esquema | Sí | No |
| Quién la lanzó por Orca | Lanza: sí | Lanzado por Claude: sí | No hay prueba | No hay prueba | No hay prueba | No | No |
| Tokens | Sí | Sí | Sí | Esquema | Solo al cerrar (esquema) | Sí, en las de diciembre | No |
| Etapas | Sí | No | Esquema, queda para después | Sin mirar | No, no las guarda | No | No |
| Permisos en espera | Sí, y se contestan | No | No, no los guarda | Sin mirar | Esquema, puede no guardarlos | No se vio ninguno; las preguntas, sí | No |

**Modelos por Ollama** (DeepSeek, Qwen, Gemma): no son otra columna. Se ven con lo que informe la herramienta que los usa. Ollama solo no tiene carpeta ni agentes. Que diga «ollama» no prueba que sea local: tu única charla de OpenCode usó `gemma4:31b-cloud`, que corre en la nube.

## Handoff

### Goal
Que las sesiones de OpenCode, Copilot y Antigravity entren en su tarea y su proyecto como las de Claude y Codex, con herramienta y modelo por separado, y que sumar otra IA sea un módulo nuevo y una línea de registro.

### Why
Alejo reparte tareas entre varias IA y hoy solo ve dos. Quiere «que puedas meter cualqueir IA», sin que una nueva traiga conflictos con las demás, y ver «que modelo usa ese agente».

### Context
- Base: `c8ab0bd`. Depende del trabajo de «tarea única», que no está en `main`. Los PR de esta rama se abren después de esos dos.
- Una herramienta se suma hoy con un `Source` (`src-tauri/src/worker/host.rs`) registrado en `worker.rs::sources`. La UI ya pregunta por `tool.informs` y no por el nombre: una tercera herramienta no necesita cambios de interfaz.
- **El hueco:** todos los `Source` corren en el mismo hilo que Claude (`worker.rs::run`). Una lectura de 2 s de otra IA frena a Claude 2 s, y un `panic` mata el worker entero.
- `Change` y `CodexLimits` tienen nombre de Codex, y `Shelf` supone un archivo por sesión.
- `release` no fija `panic = "abort"`, así que un `panic` se puede contener.

### Constraints
- Solo lectura en los datos ajenos. No se crea, borra ni modifica ningún archivo de otra herramienta, tampoco los `-wal` y `-shm`.
- Nunca se abren `auth.json`, `config.json`, `*.key`, `id_*`, las tablas `account`, `account_state`, `control_account`, `credential`, `session_share` y `env_secret`, ni la base de Orca.
- Ningún texto de sesión sale de un lector: ni títulos, mensajes, comandos, resultados, rutas completas o ids crudos en logs. Pruebas solo con datos inventados.
- Sin puertos, sin red y sin ejecutar los programas de otras IA.
- **Suites completas, navegador y compilaciones completas piden turno a la sesión de coordinación.** En cada tramo, el coder y el tester corren solo las pruebas que nombra el criterio.
- Archivos sin dueño: una rama por vez, con aviso previo. Están en la tabla de tramos.

### Files to touch
Los de la tabla de [Slices](#slices). Ninguno de `ui/src/scene/`, `view-models.ts`, `office.rs`, `reducer.rs` ni `scan.rs`. No hace falta pedirle nada a la otra rama hasta la etapa 3.

### Out of scope
- Contestar permisos o preguntas de otra IA, y lanzarla desde la app.
- Límites de consumo de otra IA. El panel de consumo sigue con Claude y Codex.
- Pasar a Claude o Codex al mecanismo nuevo.
- Islas con estética propia, mensajes entre agentes y etapas de OpenCode: etapa 3.
- OpenClaw, Qwen Code y Grok Bot: no hay datos suyos en esta PC. Entran con el mismo contrato cuando se usen.

### Acceptance criteria
«Datos inventados» = base o archivo creado por la prueba en una carpeta temporal.

| ID | Condición | Cómo se comprueba | Resultado esperado |
| --- | --- | --- | --- |
| AC1 | Claude y Codex no cambian | `git diff <base> -- crates/office-core/src/office.rs crates/office-core/src/reducer.rs crates/office-core/src/line.rs crates/office-core/src/scan.rs crates/office-core/src/codex.rs crates/office-core/src/codex src-tauri/src/worker/codex.rs`, y `cargo test -p office-core --test codex --test office --test place --test tool` | Del diff, solo la visibilidad de `project_leaf` y `safe_role` y el nombre del aviso. Pruebas en verde, sin editar lo que esperan |
| AC2 | Un lector roto no afecta a los demás | Prueba en `worker/apart.rs` con tres lectores falsos: uno devuelve error, uno hace `panic`, uno anda | El sano publica sus cambios. El worker sigue y los otros dos se reintentan |
| AC3 | Un lector lento no frena a los demás | Un lector falso trabado hasta que la prueba lo suelte, y otro sano | `Sources::advance` vuelve sin esperar al trabado, cinco veces seguidas. Hay un solo hilo por herramienta, no uno por intento |
| AC4 | Una IA que no se puede leer no miente | Reloj falso: 59 s y 61 s de fallos seguidos con una sesión trabajando | A los 59 s, sin cambios. A los 61 s, sin `status` en `informs`, sesión en `idle` y ningún agente trabajando. Cuando vuelve a leer, se recupera |
| AC5 | Si el lector no se recupera, sus sesiones salen de la app en el mismo plazo que las demás | Reloj falso pasado el plazo de Codex (`stale_after_ms` más `active_window_minutes`) | La sesión figura en `sessionsRemoved` |
| AC6 | Leer SQLite no deja rastro | Por cada caso (cerrada, abierta por otra conexión, `-wal` vacío, dueño caído), sin que nadie escriba mientras tanto: lista de archivos, tamaño y SHA-256 antes y después | Idénticos |
| AC7 | Leer SQLite no traba al dueño | Otra conexión escribe 200 filas mientras el lector lee en bucle | Ninguna escritura falla ni devuelve `SQLITE_BUSY`. Sin lectura en curso, `wal_checkpoint(TRUNCATE)` devuelve `busy = 0` |
| AC8 | No se puede leer una tabla o columna fuera de la lista | Se intentan `credential`, `account`, `session.title`, `select *`, `pragma`, `attach`, `insert` y `delete` por la misma puerta | Todas dan error de autorización |
| AC9 | Ningún contenido sale del lector | Base y archivos con la marca `PRIV_` en cada campo de texto que no se usa. Se busca en el JSON de `Snapshot` y `Delta`, en `Debug` y en los logs | 0 apariciones |
| AC10 | Base bloqueada, dañada, cortada, desconocida o ausente | Un caso por cada una, más una fila con JSON inválido y otra de 5 MB | Error clasificado, sin `panic`. La fila mala se saltea y las demás se leen. Una base ausente no se crea y no cuenta como fallo |
| AC11 | Una consulta larga se corta | Consulta sin fin por la misma puerta | Vuelve con «lento» en menos de 1 s (el tope es 250 ms) |
| AC12 | Una sesión de OpenCode 1 entra en su tarea | Datos inventados: sesión en un worktree con otra de Claude, dos modelos y dos servidores | Una sola tarea. Modelo y `modelVia` por separado y un tramo por modelo |
| AC13 | El estado de OpenCode 1 es correcto | Casos: último mensaje del usuario; respuesta abierta; `finish` `tool-calls`; `stop`; cortada con error; abierta y sin señales por 10 min; sin archivo `-wal` | Trabaja, trabaja, trabaja, terminó, terminó, en reposo, en reposo |
| AC14 | Los subagentes de OpenCode cuelgan de quien los lanzó | Datos inventados con hija y nieta, un padre ausente y un ciclo | Cada uno bajo su padre. Con el padre ausente, `parentKnown: false`. El ciclo no cuelga la app |
| AC15 | Tokens de OpenCode 1 | Suma por mensaje contra las columnas `tokens_*` de la sesión | Iguales |
| AC16 | OpenCode 1 real | Con el OK de la pregunta 1: una charla inventada en una carpeta de prueba, con un modelo local, un comando y un subagente. Se anotan solo campos, estados, horas y modelos | Se ve trabajando y después terminada, en su tarea y con su modelo, sin reiniciar la app. Con OpenCode cerrado, la lista de archivos de su carpeta, con tamaño y hora, es igual antes y después de que la app la lea |
| AC17 | OpenCode 2 y 1 en la misma base | Datos inventados con las dos formas y una sesión repetida | Cada sesión una sola vez, la de actividad más nueva |
| AC18 | Copilot solo muestra conversaciones | Una carpeta con `workspace.yaml` sola, otra con `events.jsonl` sin mensaje del usuario y otra con uno | Se muestra solo la tercera |
| AC19 | Copilot no se da por bueno sin datos reales | [Lista de Copilot](#copilot-qué-falta-para-darlo-por-bueno) completa en el PR | Cada punto con sí o no y cómo se vio. Lo que dio no, no figura en `informs` |
| AC20 | Antigravity: un paso viejo en `RUNNING` no es trabajo | Datos inventados con un `RUNNING` de hace meses y la conversación en `IDLE` | En reposo |
| AC21 | Sumar una herramienta no toca las demás | `git diff --stat` de cada PR desde el tramo 3 | Solo archivos propios, una línea en `readers.rs` y otra en `worker.rs` |
| AC22 | En pantalla no cambia nada más | Capturas antes y después de cada PR visible, con el turno de navegador pedido | Con solo Claude y Codex, iguales. Con la nueva, su isla usa las piezas de siempre |
| AC23 | Un turno con hora equivocada no cambia el orden del recorrido | Datos inventados: un turno en `NOW-1s`, otro en `NOW+1 día` y la sesión en `NOW-9s`. `a_wrong_turn_does_not_go_before_an_earlier_one`, sin `ignore` | El segundo queda después del primero, y ninguna hora correcta se mueve |

## Orden recomendado
1. **Base.** Aislar los lectores. No se ve nada nuevo.
2. **OpenCode 1.** Es el único de los pedidos con una conversación real en esta PC, trae casi todos los datos y abre la puerta a cualquier modelo.
3. **Antigravity.** Probablemente es la que más usa Alejo. Su formato no está documentado y es para uso interno del programa: es el que más se puede romper.
4. **Copilot**, cuando esté la charla de prueba. Si no está al cerrar el 3, pasa OpenCode 2 y Copilot espera sin frenar a nadie.
5. **OpenCode 2.** Antes si Alejo actualiza. Hasta entonces, si solo hay datos de la 2, no se muestran y queda en el log.
6. **Sesiones viejas** en el recorrido de la tarea.

## Contrato: sumar una IA sin tocar las demás

### Qué ya alcanza
`Source`, `Host` y `Sources` quedan: ids con prefijo, deltas, «Dar por terminada», modelos validados y una herramienta por id. `Trace`, `Turns` y `Folder` también. `place.rs`, `tool.rs` y `launch.rs` no cambian.

### Qué se agrega
```mermaid
flowchart LR
  A[Hilo de OpenCode] -->|último resultado| B[Casillero]
  C[Hilo de Copilot] -->|último resultado| D[Casillero]
  B --> E[Worker: un solo hilo]
  D --> E
  F[Claude y Codex, como hoy] --> E
  E --> G[Tareas y ventana]
```

Cada IA nueva implementa `Reader`, en el core y sin hilos. `Apart` (`src-tauri/src/worker/apart.rs`) la corre en su propio hilo y es el `Source` que ve el worker.

```rust
// crates/office-core/src/readers.rs
pub struct Found {
    pub sessions: Vec<SessionView>,
    pub folders: HashMap<String, Folder>,   // por id de sesión, con prefijo
    pub traces: HashMap<String, Trace>,
}
pub enum Failure { Absent, Busy, Slow, Unknown, Damaged, Io }   // sin texto: va al log tal cual
pub trait Reader: Send {
    fn tool(&self) -> &'static str;
    /// Nada si no cambió desde la última vez. La primera lectura y la que sigue a un fallo devuelven siempre algo.
    /// El paso del tiempo también cambia el resultado (10 min sin señales): se recalcula sin volver a leer.
    fn read(&mut self, now: i64, cfg: &Config) -> Result<Option<Found>, Failure>;
    /// Cada cuánto mirar, según lo que encontró.
    fn pause_ms(&self) -> i64;
}
// worker.rs: una línea por herramienta
list.add(Apart::start(|| OpenCode::local(), cfg.clone(), wake), now);
```

- El casillero guarda solo el último resultado, así un lector rápido no llena la memoria. Al dejarlo, el hilo despierta al worker con `WorkerMsg::Source`. El aviso pasa a ser `Hint::Files(Change)` para Codex y `Hint::Ready` para los nuevos.
- `Apart::start` recibe cómo crear el lector, para rehacerlo limpio después de un `panic`.
- Los ayudantes para armar una `SessionView` mínima van en `readers.rs`. Los roles usan `safe_role` y el proyecto `project_leaf`, que hoy son privados de Codex: solo cambia su visibilidad.
- `title` es siempre el nombre de la herramienta y `cwd` va vacío, como en Codex.
- Un lector pone en `informs` solo lo comprobado con datos o cubierto por un criterio.

### Cómo se aísla cada fallo

| Fallo | Qué pasa |
| --- | --- |
| No está instalada | No es un fallo. No se muestra nada y se vuelve a mirar cada 60 s |
| Base bloqueada | Espera 50 ms, deja el resultado anterior y reintenta en 1, 2, 4… hasta 60 s |
| Cambió el formato | `Unknown`. Se comprueban tablas y columnas antes de leer. Nada se adivina |
| Archivo enorme | Topes por lectura: 64 sesiones, 256 turnos por sesión, 1 MB por fila, 250 ms por consulta (la primera, que recorre el `-wal`, y la lista de sesiones tienen los 5 s de la lectura) y 1 MB nuevo por vuelta en JSONL. Lo que no entra marca `partial` |
| Archivo dañado | `Damaged`. La fila o línea mala se saltea; si no se abre, como «cambió el formato» |
| `panic` | Se contiene y se rehace el lector. Cuenta como fallo |
| Lento o trabado | Ocupa su hilo y nada más. A los 30 s sin respuesta cuenta como fallo. No se lanza otro hilo |

Con 60 s seguidos de fallo, sus sesiones pasan a «Sin dato de estado» y salen de la app en el plazo normal. Una línea de log al cambiar de situación, no por intento. **Límite:** no se protege de un error de memoria en la biblioteca de SQLite, que está en C. Otro proceso lo cubriría, pero sería una pieza más para instalar y cuidar: no lo justifica un riesgo tan bajo.

### Descartado
- **Todo en el hilo del worker, con topes de tiempo.** Más simple, pero un disco lento o un `panic` llega a Claude.
- **Un proceso o plugin por herramienta.** Ya descartado en 0039: hay un solo usuario.
- **Pasar Codex a este mecanismo.** Funciona y está muy probado. Riesgo sin mejora visible.
- **Consultar el servidor de OpenCode.** Daría el estado exacto y los permisos, pero hay que encontrar su puerto y su clave, y rompe «solo archivos locales».

## Leer SQLite sin escribir ni bloquear

Lo probé con `rusqlite` 0.44 sobre bases inventadas, en Windows. Abrir «en solo lectura» no alcanza:

| Forma de abrir | Resultado medido |
| --- | --- |
| `mode=ro`, base cerrada | Lee bien, pero **crea `-shm` y `-wal` y los deja ahí** |
| `mode=ro&readonly_shm=1`, base cerrada | También los crea, vacíos |
| `immutable=1`, base cerrada | Lee bien y no toca nada |
| `immutable=1`, con cambios en `-wal` | **Datos viejos o «base dañada»** |
| `mode=ro&readonly_shm=1`, con `-wal` y `-shm` | Lee bien, también si el dueño se cayó, y no modifica `-shm` |
| Conexión que queda abierta | No frena las escrituras, pero el dueño **no puede vaciar su `-wal`** ni limpiarlo al cerrar |

**Regla**, toda en `crates/office-core/src/readers/sqlite.rs`, la única puerta a SQLite:
1. Mirar los archivos sin abrirlos. Ruta local, archivo común, sin enlaces. `Folder` y `LocalDisk` de `place.rs` muestran el criterio.
2. Sin `-wal`, o con `-wal` de 0 bytes: `immutable=1`. Al terminar se vuelven a mirar tamaño y hora de los dos; si cambiaron, se descarta y se reintenta.
3. Con `-wal` y `-shm`: `mode=ro&readonly_shm=1`.
4. Con `-wal` y sin `-shm`: `Busy`. Lo arregla el dueño al abrir.
5. Abrir, leer y cerrar en cada vuelta. Nunca una conexión ni una transacción entre vueltas. Todas las consultas de una vuelta van en una transacción de lectura.
6. Mirar cada 2 s tamaño y hora (medido: cambiaron en 20 de 20 escrituras) y leer solo si cambiaron, como mucho una vez por segundo. Aunque no cambien, cada 15 s. No se usa el vigilante de carpetas: OpenCode reescribe sus partes cientos de veces por comando.

**Costo medido** con 431 MB inventados (2.000 sesiones, 60.000 mensajes, 240.000 partes): 92 ms recorrer las sesiones, 14 ms los mensajes de 64 y 7 ms las partes de sus últimos mensajes. Abrir y cerrar, 1,2 ms. No hay índice por `time_updated`, por eso conviene que no corra junto a Claude.

**Garantía de no leer lo privado**, en cuatro capas:
1. Autorizador de SQLite con lista cerrada de tabla y columna. Todo lo demás se rechaza al preparar la consulta, también dentro de un `WHERE`. Medido: `title`, `select *`, `credential`, `pragma`, `attach` y `delete`, rechazados. Funciones permitidas: `json_extract`, `json_valid` y `octet_length`, que mide sin cargar la fila. **No alcanza solo:** una columna generada se resuelve al cargar el esquema, sin pasar por el autorizador. Por eso antes se comprueba que `session`, `message` y `part` sean tablas comunes, sin columnas generadas ni ocultas; si no, `Unknown`.
2. Consultas fijas en el código, sin texto armado. Nunca sale una columna `data` entera: solo campos con nombre, como `$.modelID`.
3. Filtro `octet_length(data) <= 1048576 AND json_valid(data)` antes de extraer. Sin él, una fila mala tira toda la consulta. Los demás textos (ids, carpeta, agente, modelo, herramienta) también llevan tope: sin memoria, Rust cierra la app entera y ningún aislamiento lo contiene.
4. AC8 y AC9.

**Lo que esto no evita:** para sacar `$.modelID`, SQLite carga la fila entera en memoria, con su texto. No sale de ahí, pero pasa por el proceso.

**Dependencia:** `rusqlite` 0.44, sin opciones por defecto, con `bundled` y `hooks`, en `office-core`. Una sola medición, en un programa vacío, con 2 tareas y la PC en uso: el ejecutable suma 1,1 MB (hoy pesa 8,8 MB) y la compilación limpia, unos 35 s. Se compila una vez y queda en caché. Pide Rust 1.89; acá hay 1.98.
- **SQLite de Windows** (`winsqlite3.dll`, 3.53.4 en esta PC): suma solo 41 KB, pero `rusqlite` ya no lo soporta en la 0.44. Obliga a una versión vieja o a escribir las llamadas a mano.
- **Leer el formato a mano o ejecutar `opencode db`:** más código frágil, o correr un programa que puede cambiar su propia base.

## Cómo se lee cada una

### OpenCode 1
- Ruta: `OPENCODE_DB` si es absoluta; si no, `XDG_DATA_HOME` o `~/.local/share`, más `opencode/opencode.db`. Comprobado en el código público de la 1.19.6. Las variables son las que ve la app.
- Columnas permitidas: `session` (`id`, `parent_id`, `directory`, `agent`, `model`, `tokens_*`, `time_created`, `time_updated`, `time_archived`), `message` (`id`, `session_id`, `time_created`, `time_updated`, `data`), `part` (`id`, `message_id`, `time_created`, `time_updated`, `data`) y `sqlite_master` para reconocer la forma.
- De `message.data`: `role`, `modelID`, `providerID`, `agent`, `finish`, `time.*`, `tokens.*` y solo el tipo de `error`. De `part.data`, únicamente del último mensaje: `type`, `tool`, `state.status` y `state.time.*`.
- Sesiones con actividad dentro del plazo de Codex, no archivadas, más sus padres hasta 8 niveles.
- **Trabaja** si el turno está abierto, hubo una señal en los últimos 10 min y existe `-wal`. Turno abierto: el último mensaje es del usuario, la última respuesta no tiene `time.completed`, o su `finish` es `tool-calls` o `unknown` y no tiene error. Es la regla de salida del propio programa (`prompt.ts`, 1.19.6). Los 10 min cubren a un OpenCode que se cayó. Si un comando pasa más de 10 min sin escribir nada, se ve en reposo hasta la próxima señal.
- Sin `-wal`, nadie tiene la base abierta: nada trabaja.
- Una sesión hija es un subagente. Su tipo sale de `agent`. `modelVia` sale de `providerID`.
- **Tokens:** `input` no incluye lo que salió de caché. Medido en la sesión real: la suma de sus 4 respuestas coincide con los totales de la sesión. `reasoning` se suma a la salida.
- **Cuándo no se adivina:** `Unknown` si hay mensajes y no se reconoce ninguno, o si las horas no son enteros en milisegundos. Una fila mala entre otras buenas se saltea.
- **Una sesión pesada no apaga a las demás, y la misma base da siempre lo mismo:** cuánto se lee de cada una se decide por tamaño y cantidad, nunca por el reloj. Lo que no entra queda parcial. Si el tiempo corta una lectura, vale la anterior entera.
- **Modelo con un nombre que no pasa las reglas:** «sin dato», no el anterior.
- **OpenCode cerrado a mitad de una respuesta:** sus turnos se cortan, para que no retenga la tarea.
- **Reposo sin aviso** (pedido de Alejo tras ver la prueba real): un turno cortado, sin señales, queda «Inactivo», en Main y en subagentes. Un Main que terminó pasa a «Inactivo» a los `sleep_after_seconds` (5 min), como en Claude; conserva la espera y la hora de fin. El «!» queda para quien espera a la persona.
- **Sin ningún token contado no es cero:** la cuenta va con `partial` y la pantalla dice «sin dato de tokens», también en el total de la esquina. OpenCode escribe los tokens al cerrar cada respuesta. Alcanza también a Codex antes de su primera cuenta; Claude no cambia.
- **Límites aceptados del tramo 2:**
  - Un `-wal` de más de 256 MiB no se lee: sin dato hasta que OpenCode lo achique o se cierre. Lo normal son unos 4 MB.
  - Si las últimas filas de todas las sesiones pasan 64 MB, algún subagente no se ve. Con más de 16.384 filas viejas en el plazo, puede faltar el nombre de la herramienta.
  - Con OpenCode escribiendo sin pausa puede haber rachas cortas de `Busy`: el dato se atrasa unos segundos.
  - De las sesiones con hora vieja se miran 64, y de un mensaje, sus 64 partes más nuevas.
  - Un permiso sin contestar se ve trabajando y, a los 10 min, «Inactivo»: OpenCode no guarda esa espera.
  - Si falta en la base la sesión principal de un subagente, el Main que la reemplaza se ve «Inactivo», sin «!» (`readers.rs`, corregido el 24/12).
  - El tiempo de un subagente cortado seguía corriendo en pantalla; desde el PR 50 se frena a la hora del corte. La ficha de un rol cuenta a los inactivos aparte, como «inactivo» (PR 51).
- **AC16, con OpenCode 1.19.6 real (23/12/2026):** pasa. Exe debug con carpetas propias; charla inventada con `deepseek-r1:8b` y `gemma4:12b`.
  - Se vio trabajando, con `bash` en curso, terminada, con cambio de modelo en la misma charla y con un subagente bajo quien lo lanzó, sin reiniciar la app. Lecturas de 49 ms como máximo.
  - Las tablas reales no tienen columnas generadas. Un OpenCode cortado de golpe dejó de verse trabajando a los 601 s.
  - Leer no cambió ningún archivo: 0 cambios de bytes u hora en 130 s. **Otro programa sí los toca:** sin nada nuestro abierto, cada 60 s aparecían o cambiaban `-wal` y `-shm`. Puede ser Orca; no se comprobó. Por eso un `-wal` puede existir con OpenCode cerrado: un turno que quedó abierto se ve trabajando hasta 10 min.
  - `deepseek-r1:8b` anuncia herramientas, pero en Ollama el pedido llega sin ellas: sirve para charla simple.
  - Sin comprobar: que un comando que escribe durante más de 10 min actualice su parte, y el orden de los `id` de las partes.
- `informs`: `status`, `subagents`, `tokens`, `model`. **No** `waits`: permisos y preguntas pendientes viven solo en su memoria (código público, 1.19.6).

### OpenCode 2
Todo sale del código público de la 2.6.7, sin datos. Usa **el mismo archivo** y deja las tablas viejas.
- Sesiones en `session_v2`, mensajes en `session_message` (`type` es columna) y partes en `session_part`.
- Trabaja si `time_busy > coalesce(time_idle, -1)`: lo anota el programa. Se conserva el tope de 10 min sin señales.
- Si hay tablas de las dos versiones, se leen ambas. Una sesión importada queda con el mismo id; `Host::admit` ya deja la más nueva.
- Antes de aprobarlo hace falta una base real de la 2. No hay que actualizar la PC de Alejo para eso: alcanza con otra carpeta de datos (`XDG_DATA_HOME`), con su OK.

### Copilot
- `COPILOT_HOME` o `~/.copilot`, y solo `session-state/<uuid>/events.jsonl` y `workspace.yaml`. Nunca `data.db`, `config.json` ni `session-store.db`.
- Una sesión existe si su `events.jsonl` tiene un `user.message`. Las 8 carpetas de hoy no lo tienen.
- Se leen solo los bytes nuevos. De cada línea, solo los campos de la investigación. Un tipo desconocido se ignora.
- `agentId` del sobre separa a los subagentes; `subagent.started` trae nombre, modelo y padre.
- `informs` arranca con `model`. Lo demás se suma cuando la lista de abajo lo confirme.

### Antigravity
- `conversation_summaries.db` para carpeta, estado y padre; `brain/<uuid>/…/transcript/*.jsonl` para horas, modelo y tokens. De `conversations/<uuid>.db`, solo tres columnas de números, y recién con el estado ([ADR 0054](../decisions/0054-antigravity-tres-fuentes.md)).
- Trabaja solo si el resumen no está en `IDLE` y hubo una señal en los últimos 10 min. Falta ver qué dice mientras trabaja: hoy las 5 están en `IDLE`.
- El modelo aparece solo en la conversación más nueva. En las otras, «sin dato».
- `informs`: `status`, `subagents`, `tokens`, `model` y `waits` (solo preguntas), confirmados en la prueba en vivo del 24/12. Donde hay tokens, los tiene cada respuesta. Detalle en el [plan de Antigravity](mas-ias-antigravity.md).

## Una IA sin lector
**No aparece, y no se inventa una isla para ella.** Si corre dentro de una herramienta con lector, se ve como modelo.

Evalué `orca agent list --json`. **No conviene ahora.**

| | Medido hoy |
| --- | --- |
| Valor | 8 agentes, todos Claude o Codex. Aportaría 0 nuevos |
| Qué dice | Herramienta, estado, carpeta de trabajo. No el modelo, el inicio, los subagentes ni los tokens |
| Duplicados | Ninguno de los 8 ids coincide con un archivo de Claude o Codex: no se puede unir por id |
| Costo | 0,73 a 0,80 s y un proceso nuevo por consulta |
| Privacidad | Devuelve títulos y el último mensaje de **todos** los agentes. No se puede pedir sin eso |

Si algún día usás en Orca una IA sin lector, se puede sumar bien: mostrar solo las herramientas que no tienen lector, lo que elimina los duplicados, y consultar cada 60 s solo mientras haya alguna. Es otro `Reader`, sin cambiar nada más.

## Copilot: qué falta para darlo por bueno
Una charla inventada en una carpeta de prueba con git, hecha por Alejo o con su OK. Un guion temporal, fuera del repo, muestra solo tipos, campos, conteos, horas y modelos.

| | Qué hay que ver | Si da que no |
| --- | --- | --- |
| C1 | Se crea `events.jsonl` y crece **durante** la charla, no solo al cerrar | Sin estado: solo sesiones terminadas |
| C2 | Qué evento marca el final. `assistant.turn_end` puede ser de cada paso y `session.idle` nunca se guarda | Sin `status` |
| C3 | El modelo real en `assistant.message.model`, también al cambiarlo a mitad | Se usa el elegido al empezar |
| C4 | Un subagente: `subagent.started`, `agentId` y quién lo lanzó | Sin `subagents` |
| C5 | Un permiso sin contestar: si `permission.requested` queda guardado | Sin `waits` |
| C6 | Cerrar la ventana de golpe: qué queda | Tope de 10 min, como en OpenCode |
| C7 | La app de GitHub crea carpetas sin charla | Ya visto: se ocultan por AC18 |

Mientras tanto se puede escribir y probar con datos inventados según el esquema, pero **no se mergea** hasta completar la lista.

## Slices
Un solo coder y en orden. **No recomiendo varios a la vez:** todos registran su lector en `readers.rs` y `worker.rs`, y compilan en la misma PC. En paralelo sí van las charlas de prueba y todo el trabajo de la otra rama.

| # | PR | Archivos propios | Sin dueño: avisar antes, y para qué | Dificultad | Depende de | Security reviewer |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Base: lectores aparte | `worker/apart.rs` (nuevo), `worker/host.rs`, `readers.rs` (nuevo), visibilidad en `codex.rs` y `codex/project.rs` | `office-core/src/lib.rs`: `pub mod readers`. `worker.rs`: `mod apart`, el tipo del aviso | Alta: hilos. Opus | PR de tarea única | **Sí**, concurrencia |
| 2 | OpenCode 1 | `readers/sqlite.rs`, `readers/opencode.rs`, `tests/opencode.rs` (nuevos), `office-core/Cargo.toml`, `Cargo.lock` | `worker.rs`: una línea | Alta: SQLite ajeno. Opus | 1 | **Sí**, base con credenciales |
| 3 | Antigravity | `readers/antigravity.rs`, `tests/antigravity.rs` (nuevos) | `worker.rs`: una línea | Media. Sonnet | 2 | **Sí**, datos de afuera |
| 4 | Copilot | `readers/copilot.rs`, `tests/copilot.rs` (nuevos) | `worker.rs`: una línea | Media. Sonnet | 1 y la charla de prueba | **Sí**, datos de afuera |
| 5 | OpenCode 2 | `readers/opencode.rs`, `tests/opencode.rs` | Ninguno | Media. Sonnet | 2 y una base de prueba | **Sí**, columnas nuevas |
| 6 | Sesiones viejas en el recorrido. **Hecho** | `readers.rs`, `readers/opencode.rs`, `readers/antigravity.rs`, `worker/apart.rs`, `place.rs`, `tests/past_readers.rs` (nuevo) | `worker.rs`: registrar un `Shelf` | Media. Opus | 2 | **Sí**: `Past` no pasa por el filtro común |

- `readers.rs` recibe una línea `pub mod` por herramienta. Los archivos del core están en `crates/office-core/`, los del worker en `src-tauri/src/worker/`.
- `model.rs`, `types.ts` y `src-tauri/src/lib.rs` **no se tocan** en ningún tramo. `docs/lessons-learned.md` lo edita la coordinación.
- El texto «Abrí Claude Code o Codex…» de `ui/src/main.ts` se actualiza en el tramo 2. Ese archivo no figura en el reparto: avisar antes.
- **Tramo 1:** AC1 a AC5. **2:** AC6 a AC16, AC22 y AC23. **3:** AC6 a AC10, AC20 y AC22. **4:** AC9, AC18, AC19 y AC22. **5:** AC9 y AC17. **AC21**, del 3 al 5.
- **Tramo 6 (hecho el 26/12, OpenCode y Antigravity):** una sesión cerrada antes de abrir la app aparece en el recorrido de su tarea, hasta 7 días atrás.
  - **Corrección:** este plan decía que el lector ya conocía las sesiones de 7 días. No era así: solo leía los mensajes de los últimos 90 minutos. OpenCode suma una lectura chica y aparte de las viejas. Antigravity ya las tenía en memoria.
  - El lector las ofrece desde su hilo, filtradas por el `Sieve`. La búsqueda las toma de memoria con un `Shelf`; su «ruta» es una clave y nunca se abre.
  - Cada tarea busca una vez en cada lugar. Lo que un lector sabe recién después se busca al llegar, sin volver a recorrer las carpetas de Claude y Codex.
  - En OpenCode, primero se entregan las sesiones actuales. Las viejas van en la vuelta siguiente, con tope propio de tiempo y tamaño, y no se releen si no cambiaron.
  - Una búsqueda usa hasta el final lo que listó al empezar, aunque el lector cambie o falle en el medio.
  - **Límites aceptados:**
    - OpenCode: las 128 viejas más nuevas, entre las 512 sesiones más nuevas contando subagentes. De cada una se miran los últimos 16 mensajes.
    - Antigravity: las 64 conversaciones más nuevas, contando subagentes. Si otro programa tiene tomado un transcript justo al abrir la app, esa conversación puede faltar hasta que la tarea vuelva a empezar.
    - Si abrir la base de OpenCode lleva más de unos 2 segundos (un `-wal` enorme de una caída), las viejas no aparecen hasta que eso se resuelva.
    - Si la base tiene también las tablas de OpenCode 2 y ninguna sesión reciente de la 1, no se lee, como antes: tampoco aparecen las viejas.
    - En OpenCode, solo la primera entrega va antes que las viejas. Después, mientras falten viejas, lo actual puede esperar hasta unos 500 ms más lo que tardó la lectura anterior.
    - Una vieja de OpenCode que falla 3 veces deja de frenar a las demás. Si la falla es pasajera, se reintenta cada 5 minutos; si no, queda afuera hasta que cambie. Una tarea que ya buscó no suma la que se recupera después.
    - Con un `-wal` de más de 16 MB, las viejas que falten se piden cada 2 minutos.
    - En Antigravity, si los transcripts pasan 64 MB en total, los más viejos no aparecen.
    - Son un solo tramo por sesión, parcial y con el último modelo, igual que en Claude y Codex.
- Verificación de cada tramo: `cargo test -p office-core --test <el suyo>` y `cargo test -p agent-office worker::`. La primera compilación de `agent-office` y la suite entera, una vez antes del PR, piden turno.

### Lo que dejó el tramo 1 para los siguientes
El contrato final está en `crates/office-core/src/readers.rs` y manda sobre el bloque de código de arriba.
- `read(now, until, limit, cfg)`: el lector tiene que volver antes de `until` (5 s para toda la lectura); nadie lo corta desde afuera. En SQLite lo cumplen el `progress_handler` y un control entre consultas. Todas las horas, también las de `Turns`, se eligen con `newest(horas, limit)`.
- El constructor de un lector no toca el disco: corre en el hilo del worker.
- Un filtro común rearma cada vista, con topes de 64 sesiones, 200 agentes y 256 turnos. Los nombres de herramienta fuera de su lista se borran: cada lector agrega los suyos. No pasan rama, etapas, totales por rol ni detalle de la espera.
- **El filtro valida la forma de un texto, no de qué columna salió:** una clave puede parecer un modelo. La barrera es la lista cerrada de columnas de SQLite, activa antes de la primera consulta. En las pruebas, cada columna prohibida lleva una marca propia sin espacios (`PRIV_credential`).
- `LIMIT` y largo de fila van en la consulta. Conexión y transacción se cierran en toda salida. `rusqlite::Error` se convierte en `Failure` en la puerta, sin registrar su texto.
- Registrar el primer lector pide pasar `cfg` a `sources()`, sacar `tx` del bloque de Codex y borrar el `expect(dead_code)` de `mod apart`.
- Un lector que informe lanzamientos necesita antes un tope propio: 64 sesiones por 256 superan las 4.096 marcas comunes (`MAX_PROOFS`) y desplazarían las de Claude. OpenCode no los informa.
- Antes de Antigravity y Copilot: un lector rehecho que lee por partes tiene que poder responder «todavía no terminé» (`Ok(None)`), o sus sesiones desaparecen unos segundos. Es cambiar el contrato y sumar una prueba; `Apart` ya conserva lo anterior. OpenCode lee todo en una vuelta.
- **Si una IA nueva informa permisos en espera pero no `status`:** `countText` (`ui/src/view-models.ts`) inventaría en el encabezado el estado de los demás agentes. Antes de sumar `waits`, corregirlo y agregar el caso a `place.asks-card` (`scripts/test-place.mjs`). Aviso de UI/UX; hoy no se alcanza. Mirarlo en Copilot (C5).
- AC14 con más de 200 agentes: al cortar, entran también los padres de los que trabajan. Hoy uno puede quedar colgado de Main.
- **Pendiente para el tramo 2:** AC23, que hoy falla. Sobran dos pruebas que no pueden fallar: `nothing_is_remembered_from_one_read_to_the_next` y `a_clock_that_was_behind_…` de `readers.rs`.
- **Límite aceptado:** si el reloj estuvo adelantado y se corrige, hasta reiniciar la app se aceptan horas de ese rato.

## Riesgos

| Riesgo | Qué hacemos |
| --- | --- |
| OpenCode cambia de forma (38 migraciones en la tuya, 42 más hasta la 2.6.7) | Reconocer la forma antes de leer. Si no se reconoce, «Sin dato de estado» |
| Hay una sola charla real de OpenCode, terminada y sin subagentes | AC16 antes de aprobar el tramo 2 |
| «Trabajando» cuando espera un permiso | No se puede saber. Queda escrito acá y en el PR |
| Leer justo cuando OpenCode cierra puede dejar su `-wal` sin vaciar | No pierde datos: lo vacía al volver a abrir. La lectura dura milésimas |
| Un modelo o servidor con nombre raro | Las reglas de `tool.rs`: si no pasa, «sin dato» |
| Una IA nueva suma muchas islas | Los mismos topes y plazos que Codex |

## Desvíos frente a lo que pidió Alejo
1. **«Cualquier IA» no es automático.** Cualquier modelo sí, dentro de OpenCode. Otra herramienta necesita su lector.
2. **Copilot queda después de Antigravity**, que tiene datos y es la que más se usa. De Copilot no hay ninguno.
3. **Copilot no muestra carpetas vacías.** El plan anterior decía que entraba «con el mínimo: carpeta y horas». Eso mostraría 8 sesiones que nunca existieron.
4. **Primero hay un PR que no se ve.** Es lo que cumple «que no traiga conflictos».
5. **Orca no se usa** para las IA sin lector.

## Preguntas para Alejo
1. **¿Podemos hacer una charla de prueba en OpenCode?** Inventada, en una carpeta de prueba y con `gemma4:12b`, que corre en tu PC. *Recomiendo que sí.*
2. **¿Hacés vos una charla corta en Copilot, o la hacemos con tu cuenta?** Usa tu cupo. *Recomiendo hacerla vos: son 3 mensajes que te pasamos escritos.*
3. **¿Vas a pasar a OpenCode 2?** *Recomiendo no actualizar hasta cerrar el tramo 5.*
4. **¿Qué IA usás de verdad además de Claude y Codex?** Los datos dicen Antigravity en diciembre y OpenCode una vez en octubre. *Si Antigravity es la que más usás, recomiendo pasarla a segundo lugar.*
5. **¿Dejamos afuera la lista de Orca?** *Recomiendo que sí, hasta que uses ahí una IA sin lector.*

## Revisions
- 2026-12-23: primera versión.
- 2026-12-23: orden nuevo (OpenCode 1, Antigravity, Copilot, OpenCode 2). Aprobado por Alejo a través de la sesión de coordinación. OK a la charla inventada en OpenCode; la de Copilot la hace él. No se pasa a OpenCode 2 hasta cerrar el tramo 5 ni se usa la lista de Orca.
- 2026-12-23: AC16 comprueba también en la carpeta real que leer no deja archivos. La investigación había dejado 12 `-shm` y `-wal` por abrir con `mode=ro`. Ese método no se usa más sobre bases reales, tampoco en guiones de prueba. Vale igual para Antigravity (tramo 3).
- 2026-12-23: revisión del tramo 2. Columnas generadas, topes de texto, formas nuevas y sesiones pesadas de OpenCode.
- 2026-12-23: contrato final del tramo 1, pendientes para el 2 y security reviewer en el tramo 6.
- 2026-12-23: tercer ciclo de arreglos del tramo 2, autorizado por Alejo: reposo sin aviso y tokens sin dato.
- 2026-12-24: la tabla por IA refleja la prueba real de OpenCode (AC16) y lo medido en Antigravity.
- 2026-12-26: tramo 6 hecho, con la corrección sobre lo que el lector conocía y sus límites.
