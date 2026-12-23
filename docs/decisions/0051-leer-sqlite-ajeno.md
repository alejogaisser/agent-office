# 0051. Leer la base SQLite de otra herramienta
- Date: 2026-12-23
- Status: accepted (Alejo, 23/12); amends 0002
- Decision: una sola puerta (`readers/sqlite.rs`) abre bases ajenas. Sin cambios pendientes en `-wal`, con `immutable=1` y una comprobación al terminar; con `-wal` y `-shm`, con `mode=ro&readonly_shm=1`. Abre, lee y cierra en cada vuelta. Un autorizador permite solo una lista cerrada de tablas y columnas, y de los campos JSON salen solo los que se nombran. Se usa `rusqlite` con SQLite incluido.
- Enmienda a 0002: además de transcripts, la app lee columnas elegidas de bases locales de otras herramientas.
- Reason: OpenCode guarda todo en SQLite, en la misma base que sus credenciales. Medido en Windows: abrir en solo lectura crea `-shm` y `-wal` y los deja; `immutable=1` con cambios pendientes da datos viejos o «base dañada»; una conexión que queda abierta impide al dueño vaciar su `-wal`. El SQLite de Windows pesa menos, pero `rusqlite` ya no lo soporta. Cuesta 1,1 MB de ejecutable. Criterios en el [plan](../plan/mas-ias.md).
