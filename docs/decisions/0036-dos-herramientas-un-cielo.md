# 0036. Dos herramientas, un cielo
- Date: 2026-12-22
- Status: accepted (decisiones de Alejo, 22/12); amends 0035
- Decision: las sesiones de Codex y de Claude comparten `Store`, flechas y viaje. La herramienta se lee siempre como texto («Claude» o «Codex»), nunca solo por color o ícono. La UI la toma de `provider`, nunca del id. Una sesión de Codex se llama por la carpeta del proyecto: de la ruta sale solo la última carpeta. «Dar por terminada» funciona en las dos y `dismissed.json` tiene un solo dueño. Lo que solo existe en Claude (historial, definición del agente, skills, responder un permiso) no se ofrece en Codex: la app dice que Codex no lo informa.
- Reason: Alejo usa las dos herramientas a la vez y quiere ver todo en el mismo lugar. Mostrar un dato que Codex no publica sería inventarlo. Criterios en el [plan B2](../plan/n8b-b2.md).
