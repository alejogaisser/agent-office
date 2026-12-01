# Paso 0B: responder y aprobar desde afuera (2026-12-01)

**Resultado: pasan responder y aprobar.** Responder tiene una condición de diseño, que se detalla abajo. Se hizo con el usuario presente en la app de escritorio, en el proyecto descartable `C:\dev\ao-paso0b`, con hooks en su `.claude/settings.json` de proyecto. Claude cambió los modos y leyó el log del hook (`hooks-log.jsonl`) y el transcript. No se tocó `~/.claude/settings.json`.

| Prueba | Resultado | Evidencia |
|---|---|---|
| **B0**, ¿corren los hooks en la app de escritorio? | **pasa** | 1 corrida de `PreToolUse/AskUserQuestion` por la pregunta y 0 por Read. A diferencia de la `statusLine` (Paso 0A), los hooks de proyecto sí corren. |
| **B1**, responder | **pasa** | El hook esperó 20 s y devolvió `allow` con `updatedInput.answers`. Claude siguió con «Verde» y el diálogo se cerró solo. Con 2 preguntas en una llamada, una de ellas `multiSelect`, Claude recibió «Verde» y «Pera, Uva». |
| B1 (a), ¿aparece el diálogo mientras el hook espera? | sí | El diálogo aparece, pero queda trabado (ver B3). |
| B1 (b), ¿llega la notificación de Claude mientras el hook espera? | sí | **AC10 (c) no aplica:** Claude ya avisa, así que Agent Office no prende «Pregunta». |
| **B2**, aprobar y rechazar | **pasa** | `allow`: el comando corrió una sola vez. `deny`: no corrió, Claude dijo que se lo rechazaron, la sesión siguió y el diálogo se cerró solo. |
| **B3**, contestar en Claude mientras el hook espera: permiso | **pasa** | El usuario rechazó antes de los 30 s y ganó su decisión: el comando no corrió y el hook terminó sin quedar colgado. La sesión queda «detenida», que es lo normal al rechazar a mano. |
| **B3**, contestar en Claude mientras el hook espera: pregunta | **falla tal como está escrita** | El diálogo aparece **trabado** y no deja elegir. A los 20 s gana la respuesta del hook. |
| B3, extra: el hook suelta sin decidir después de retener (`hold-release`, 15 s) | **pasa** | Al soltarse el hook, el diálogo **se destraba**: el usuario eligió «Rojo» y Claude siguió con «Rojo». |
| **B3**, hook sin decisión en 1 s o menos (app cerrada) | **pasa** | Pregunta y permiso aparecieron normales, el usuario decidió y el comando corrió una sola vez. |

## Decisión
- **Aprobar permisos (S14): entra al MVP.** Pasaron B0, B2 y B3.
- **Responder preguntas (S13): entra al MVP, con una condición de diseño.** Mientras Agent Office retiene una pregunta, el diálogo de Claude queda trabado. Por eso:
  1. «Contestar en Claude» (y cualquier forma de no contestar desde Agent Office) **tiene que soltar el hook sin decisión**. Así el diálogo de Claude se destraba. El usuario lo verificó con `hold-release`.
  2. El vencimiento del control (120 s por defecto) también suelta sin decidir, como pide el spec.
  3. La app tiene que avisar, en el aviso previo de activación y en la tarjeta de la pregunta, que mientras la pregunta está retenida se contesta desde Agent Office o con «Contestar en Claude».
- **AC10 (c):** no aplica, porque Claude ya notifica mientras el hook retiene.
- **AC44 (b):** se puede hacer. El hook contesta varias preguntas juntas, con `multiSelect` unido por coma.
- Formato confirmado en la documentación oficial (code.claude.com/docs/en/hooks) y en la prueba:
  - `PreToolUse` → `hookSpecificOutput.permissionDecision: "allow"` + `updatedInput` (el input completo + `answers` {texto de la pregunta: label}, con `multiSelect` unido por ", ").
  - `PermissionRequest` → `hookSpecificOutput.decision.behavior: "allow" | "deny"` (+ `message` en deny).
  - Salir con 0 sin salida = sin decisión.
