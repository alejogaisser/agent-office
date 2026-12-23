# 0047. El relevo tiene su propio nudo
- Date: 2026-12-23
- Status: accepted (Alejo, 23/12); amends 0033 and 0038
- Decision: la isla de quien releva cuelga de un nudo `relevo`, que ya no se comparte con el equipo de juegos. Su dirección es la de hoy, atrás a la derecha. Si en el mismo mundo hay también agentes de juegos, cada uno tiene su nudo: el primero en llegar toma ese lugar y el otro va atrás, en el centro. Un nudo ya puesto no se mueve.
- Reason: hoy `RELAY_TEAM` vale `"game"`, así que los agentes de juegos aparecen alrededor de quien releva. Atrás a la derecha es la única dirección libre sin un panel encima, probada a 900×600. Adelante a la izquierda la isla queda bajo el bloque de la esquina y atrás en el centro el nudo queda en parte detrás de la ciudadela; por eso esa es la segunda opción, y solo para cuando coinciden. Sin agentes de juegos, el mundo no cambia ni un píxel.
