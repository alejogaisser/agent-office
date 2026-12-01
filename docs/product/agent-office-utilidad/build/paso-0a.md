# Paso 0A: status line (2026-11-30)

**Resultado: falla.** La app de escritorio de Claude no ejecuta la `statusLine`, así que no se puede leer el % real del límite por esa vía.

## Qué se hizo (con el usuario presente)
1. **Proyecto descartable `C:\dev\ao-paso0a`:** `.claude/settings.json` del proyecto con una `statusLine` de tipo `command` (`node C:/dev/ao-paso0a/statusline-dump.js`). El script guarda su stdin en `statusline-stdin.json` y se probó a mano con un JSON de ejemplo. El usuario abrió una sesión en esa carpeta y mandó un mensaje (transcript 21:09). **No apareció el archivo.**
2. **Global, con backup:** se copió `~/.claude/settings.json`, que no tenía `statusLine`, y se agregó solo esa clave. El usuario mandó un mensaje en la misma sesión (21:27) y después en una sesión nueva (21:29). **En ninguno de los dos casos apareció el archivo.**
3. **Deshacer:** se restauró `~/.claude/settings.json` desde el backup. El SHA256 quedó idéntico (`7412ad10…c862`) y después se borró el backup.

## Consecuencias (según el spec)
- US8 se descarta. S12 queda `skipped` y **AC37–AC41 quedan descubiertos**, con este paso como motivo.
- El % sigue siendo el **estimado** de US3 (S5), calibrado con los choques en disco.
- **El mecanismo opt-in común** (aviso, backup por opción y deshacer) no se pierde: lo necesita igual la opción de control (US13, S13 a S15). El architect de S13 lo tiene que absorber, junto con lo de AC42, AC51, AC52 y AC63 que dependa de que haya dos opciones.
- La carpeta `C:\dev\ao-paso0a` es descartable y el usuario la puede borrar.
