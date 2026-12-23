# 0053. Un lector se aprueba con datos reales
- Date: 2026-12-23
- Status: accepted (Alejo, 23/12)
- Decision: ningún lector se mergea solo con un esquema. Hace falta al menos una conversación real de esa herramienta, inventada para la prueba, de la que se miran campos, estados, horas y modelos. Lo que no se comprobó no figura en `informs`. Una sesión sin mensaje del usuario no se muestra.
- Reason: en esta PC hay 8 carpetas de Copilot y ninguna conversación: las creó la app de GitHub. Con el mínimo de 0039 serían 8 sesiones falsas. El esquema tampoco dice cuándo se escribe cada evento ni cuál cierra el trabajo. Criterios en el [plan](../plan/mas-ias.md).
