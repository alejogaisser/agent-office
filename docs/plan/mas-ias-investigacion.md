# Investigación: cómo guarda sus sesiones cada herramienta

Hecha el 2026-12-23 en la PC de Alejo, en solo lectura. Se miraron tablas, campos, tipos, conteos, horas y modelos; nunca contenido. Es la base de la etapa 1 de [mas-ias.md](mas-ias.md) y amplía la prueba en papel de [tarea-unica.md](tarea-unica.md).

**Medido** = visto en datos de esta PC. **Esquema** = lo dice el esquema que instala la propia herramienta, sin datos para comprobarlo. **Web** = resultado de búsqueda, sin comprobar.

## OpenCode (CLI 1.19.6 instalada)
- Medido: `~/.local/share/opencode/opencode.db`, SQLite en modo WAL, 44,8 MB. 1 sesión (26/10, creada por la 1.18.31), 7 mensajes, 15 partes. No hay sesiones hijas, `todo` está vacía.
- `session`: `id`, `parent_id`, `directory`, `agent`, `model` (JSON con `id` y `providerID`), `version`, `tokens_*`, `cost`, `time_created`, `time_updated`, `time_archived`.
- `message.data` del asistente: `modelID`, `providerID`, `agent`, `mode`, `finish` (`stop`, `tool-calls`), `time.created`, `time.completed`, `tokens.*`, `path.cwd`, `parentID`. El del usuario: `model.modelID`, `model.providerID`, `agent`, `time.created`.
- `part.data`: `type` (`text`, `tool`, `step-start`, `step-finish`); las `tool` traen `callID`, `tool`, `state.status`, `state.time.*`. También `state.input` y `state.output`, que son contenido.
- `permission` tiene acción y recurso por proyecto: parecen reglas, no pedidos en espera.
- Hay tablas con secretos en la misma base: `account`, `control_account`, `credential`, `session_share`.
- Existen `session_message` y `session_input`, vacías. Web: un lector ajeno lee primero `session_message` y, si está vacía, `message` y `part`. Puede ser una migración en curso.
- Índices útiles: `message_session_time_created_id_idx`, `part_message_id_id_idx`, `part_session_idx`, `session_parent_idx`. No hay índice por `time_updated`.
- Estabilidad: 38 migraciones aplicadas. No encontré documentación oficial del esquema.
- El modelo de la sesión es `gemma4:31b-cloud` con servidor `ollama`: **`ollama` no alcanza para decir que es local**.

## Copilot (paquetes 1.0.87-0, 1.0.90-0 y 1.0.129; también hay app de escritorio)
- Medido: 8 carpetas en `~/.copilot/session-state/<uuid>/`, con `workspace.yaml` (`id`, `cwd`, `client_name`, `last_client_name` en 2, `user_named`, `summary_count`, `fork_count`, `created_at`, `updated_at`) y `checkpoints/`. Una tiene `inuse.<pid>.lock`.
- Medido: **ninguna tiene `events.jsonl`**. En `session-store.db` hay 2 sesiones y 0 turnos. En `data.db` la tabla `sessions` está vacía. No hay ninguna conversación con mensajes para probar un lector. No comprobé qué programa creó las carpetas.
- Documentado: GitHub dice que cada carpeta de sesión guarda un registro de eventos `events.jsonl` ([referencia](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference)).
- Esquema: el paquete trae `schemas/session-events.schema.json` (`%LOCALAPPDATA%/copilot/pkg/win32-x64/<versión>/`). Sobre: `id`, `timestamp`, `parentId`, `agentId`, `type`, `data`, `ephemeral`. Los efímeros no se guardan en disco.
  - Modelo: `session.start.selectedModel`, `session.model_change.newModel`, `assistant.message.model` y `providerId`.
  - Turnos: `assistant.turn_start` y `assistant.turn_end`. `session.idle` es siempre efímero, así que no sirve.
  - Subagentes: `subagent.started` (`toolCallId`, `agentName`, `agentDisplayName`, `model`, `parentId`), `subagent.completed` y `subagent.failed` (con `totalTokens`, `durationMs`, `explicitModelOverride`).
  - Permisos: `permission.requested` y `permission.completed` pueden guardarse. `user_input.requested` es siempre efímero.
  - Tokens: `assistant.usage` y `session.usage_info` son efímeros. Quedan `assistant.message.outputTokens` y los totales de `session.shutdown`.
- Estabilidad: de 1.0.87-0 a 1.0.129 pasó de 154 a 199 tipos y se quitaron 4. Los tipos de arriba siguen; cambiaron campos opcionales.
- `data.db`, `config.json` y `session-store.db` mezclan tokens de acceso, cuentas o texto de turnos.

## Antigravity (Google, app de escritorio; la CLI `agy` no está)
- Medido: 5 conversaciones; las tres que se vieron en detalle son de agosto y septiembre. `~/.gemini/antigravity/conversation_summaries.db`, SQLite WAL: `conversation_id`, `workspace_uris`, `status` (`CASCADE_RUN_STATUS_IDLE`), `not_fully_idle`, `killed`, `last_modified_time`, `last_user_input_time`, `agent_name`, `parent_conversation_id`, `nesting_depth`. En esas tres, agente y padre están vacíos.
- Medido: `brain/<uuid>/.system_generated/logs/chunks/transcript/NNNNNNNN.jsonl`, 380 pasos legibles y 4 líneas que no son JSON (corregido el 24/12: eran cortes entre archivos parciales; `transcript.jsonl` entero no tiene líneas malas). Campos: `step_index`, `created_at` (en todos), `type`, `source`, `status` (`DONE`, `RUNNING`, `ERROR`, `INVALID`), `model` (8 pasos), `input_tokens`, `output_tokens` y `cache_read_tokens` (79). Corrige la prueba en papel: **hora de inicio y modelo pueden salir de acá**, sin decodificar binarios. No comprobé que las 5 conversaciones traigan modelo.
- Hay 16 pasos `RUNNING` en conversaciones que terminaron hace meses: ese campo solo no dice que siga trabajando.
- `conversations/<uuid>.db` guarda casi todo en binario (incluye `permissions`). Sin documentación encontrada.

## Ollama
- Medido: modelos `gemma3:4b`, `gemma3n:e4b` y `gemma4:12b`. Sirve modelos a otras herramientas; su app tiene un `db.sqlite` que no se abrió. No es una herramienta de agentes con carpeta de trabajo.

## Sin instalar
- Los comandos `openclaw`, `qwen`, `gemini`, `cursor-agent`, `aider`, `goose`, `amp`, `crush`, `droid` y `kimi` no están en el PATH, y no aparecieron sus carpetas en los lugares revisados.
- Web: OpenClaw pasó de JSONL a SQLite por agente (`~/.openclaw/agents/<id>/agent/openclaw-agent.sqlite`) y tiene `openclaw sessions --json` ([docs](https://docs.openclaw.ai/reference/session-management-compaction/store)). Qwen Code usaría `~/.qwen/projects/*/chats/*.jsonl`, según una herramienta ajena.
- Hay una app «Grok Bot» instalada. Solo se vieron nombres de sus carpetas; no se investigó.

## Orca, para una IA sin lector
- `orca.exe agent list --json` está documentado en su ayuda. Tardó 0,9 s en una medición.
- Campos por agente: `orcaSessionId`, `kind`, `agent`, `state`, `worktreeId`, `workspace`, `repo`, `hostId`, `paneKey`, `title`, `lastAssistantMessage`, `updatedAt`. Estados según la ayuda: `working`, `blocked`, `waiting`, `done`.
- **No trae** modelo, tokens, hora de inicio, subagentes ni el id nativo de la sesión. `title` y `lastAssistantMessage` son contenido.
- Solo ve lo que corre dentro de Orca. En la medición había 7 agentes, todos Claude o Codex: contarlos otra vez los duplicaría.
- `orca agent installed`: Claude, Codex, OpenCode y Copilot.

## Código de hoy
- `src-tauri/src/worker/host.rs`: `trait Source` y `Sources`. Una herramienta nueva es un `Source` que se agrega en `worker.rs::sources`; sus sesiones viejas, un `Shelf`.
- No hay dependencia de SQLite en el repo.

## Correcciones y agregados del architect (23/12/2026)
**Código** = repositorio público de OpenCode, en la etiqueta de esa versión. No se arrancó ninguna conversación. Las bases se abrieron con `immutable=1`, con su `-wal` en 0 bytes.

- **OpenCode, esquema (código).** Es público: `packages/core/src/session/sql.ts`. La 1.19.6 es del 17/11 y sigue siendo la `latest` de npm del paquete `opencode-ai`. La línea nueva es la 2 (2.6.7, del 22/12, paquete `@opencode/cli`): usa el mismo `opencode.db`, con `session_v2`, `session_message` y `session_part`, y 42 migraciones más. `session_message` vacía es una tabla preparada para eso.
- **OpenCode, estado (código, 1.19.6).** `time.completed` se escribe al cerrar cada respuesta, también con error. El turno sigue si `finish` es `tool-calls` o `unknown`. Los permisos y las preguntas pendientes están en un `Map` en memoria. En la 2 hay `time_busy` y `time_idle` en la sesión.
- **OpenCode, medido.** Los totales `tokens_*` de la sesión son la suma de sus 4 respuestas. De los 44,8 MB, 42,3 son la tabla `event`: 1.221 avisos de partes, casi todos de un comando de 121 s. No hace falta leerla.
- **OpenCode, archivos.** Hoy están `-shm` (32 KB) y `-wal` (0 bytes) sin ningún OpenCode abierto. Es lo que deja una lectura con `mode=ro`, aunque no puedo asegurar que venga de ahí. No molesta.
- **Copilot, medido.** Las 8 carpetas dicen `client_name` `github/autopilot` (7) o `github-copilot-app-plugin-management` (1), y los procesos `copilot-runtime.exe` son hijos de `github.exe`: las crea la app de GitHub, no una charla.
- **Copilot, esquema.** `session.todos_changed` es siempre efímero: no hay etapas. Conté 151 tipos en la 1.0.87-0 y 196 en la 1.0.129, no 154 y 199. Puede ser otra forma de contar; no cambia nada.
- **Antigravity, medido.** Dos de las 5 conversaciones son del 17/12, hora local. Solo la más nueva trae modelo (8 pasos). Agente y padre están vacíos en las 5, y las 5 están en `IDLE`.
- **Orca, medido otra vez.** 0,73 a 0,80 s en 3 consultas. 8 agentes, todos Claude o Codex. Ningún `orcaSessionId` coincide con un archivo de esas herramientas.
