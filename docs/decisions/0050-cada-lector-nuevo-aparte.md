# 0050. Cada lector nuevo corre aparte
- Date: 2026-12-23
- Status: accepted (Alejo, 23/12); amends 0039
- Decision: cada herramienta que se suma corre en su propio hilo (`Apart`) y entrega al worker solo su último resultado. El worker no espera a ninguna. Un error, un `panic` o una lectura trabada quedan en ese hilo. Con 60 s seguidos de fallo, sus sesiones pasan a «Sin dato de estado» y salen de la app en el plazo normal. Claude y Codex conservan su camino.
- Reason: hoy todas las fuentes corren en el hilo de Claude, así que una base lenta o un `panic` de otra IA lo frenaría o lo mataría. Alejo pidió que una IA nueva no traiga conflictos. Se descartó poner topes de tiempo en el hilo compartido, porque no cubren un disco trabado ni un `panic`, y un proceso por herramienta, porque es más para instalar y cuidar. Pasar Codex a este camino es riesgo sin mejora visible. Criterios en el [plan](../plan/mas-ias.md).
