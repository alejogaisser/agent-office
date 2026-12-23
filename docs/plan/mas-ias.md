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
