# 0052. Una IA sin lector no aparece
- Date: 2026-12-23
- Status: accepted (Alejo, 23/12)
- Decision: la app no muestra una herramienta que no sabe leer, y no consulta `orca agent list`. Un modelo que corre dentro de una herramienta con lector se ve ahí. Si Alejo usa en Orca una IA sin lector, se puede sumar como un lector más, que muestre solo herramientas sin lector propio.
- Reason: el 23/12 la lista tenía 8 agentes, todos Claude o Codex. No trae modelo, inicio ni el id de la sesión, así que no se puede unir con lo ya leído. Cada consulta tarda unos 0,8 s y devuelve títulos y mensajes de todos los agentes. Criterios en el [plan](../plan/mas-ias.md).
