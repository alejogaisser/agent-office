# 0037. Roles retirados sin sala y skills usadas desde tres fuentes
- Date: 2026-12-22
- Status: accepted (Alejo, 22/12); amends 0034
- Decision: los agentes que gaisser-agents retira pierden su sala, pero conservan nombre, color y equipo en Claude y en Codex. Su lista vive en `RETIRED` (`roles.rs`) y no en el manifest. Si su definición ya no está instalada, la ficha dice que se retiraron y qué los reemplaza. «Skills usadas» junta las llamadas a `Skill`, los comandos escritos con `/` y las lecturas de `skills/<nombre>/SKILL.md`. Solo se guarda el nombre validado.
- Reason: la 5.0.0 pasó de 25 agentes a 13 y movió trabajo a skills. Las sesiones viejas siguen teniendo a esos agentes, y «No encontré su definición» parecía un error. Se acepta que `/init` y otros integrados que son un prompt cuenten como skill, y también un `SKILL.md` abierto para editarlo: el transcript no los distingue y una lista de excepciones envejecería. Criterios en el [brief](../plan/roles-5-0.md).
