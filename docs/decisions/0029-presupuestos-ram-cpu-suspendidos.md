# 0029. Presupuestos de RAM y CPU suspendidos en las fases visuales
- Date: 2026-12-17
- Status: accepted
- Decision: durante las fases visuales (F5 a F10 de `docs/plan-visual-islas.md`) los límites numéricos de V-AC12 (`privateMB`, CPU, ms por alta, ms de mallado, triángulos, llamadas, KB de grilla) y el presupuesto de RAM de la decisión 0004 no bloquean ninguna fase. Cada fase los mide y los informa en su evidencia.
- Reason: decisión de Alejo del 2026-12-17: los límites estaban recortando la calidad visual. Se vuelven a evaluar al terminar la fase visual. No reemplaza 0004: la suspende mientras dure la fase visual.
