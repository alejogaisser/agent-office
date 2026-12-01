# S16 · Privacidad en la base disponible

## Handoff

### Goal

Comprobar red, accesos de escritura y apertura de archivos de credenciales en el release integrado de Agent Office.

### Context

Base `5f35a61` en `graphics`, igual a `functional` tras el fast-forward. Cubre S1–S11. S12 quedó salteado por el Paso 0A y S13–S15 esperan el Paso 0B. Los resultados corresponden a esta base y se repiten cuando estén las opciones pendientes.

### Constraints

- Carpeta de transcripts, perfiles de Windows y WebView2, APPDATA y logs de uso sintéticos y separados. Cerrar, medir y filtrar por PID propio. Coordinar la pantalla por Obsidian.
- El prompt vigente prohíbe acceder a `~/.claude` y abrir archivos `*.key`. El hash de configuración real de AC27 queda sin verificar en este alcance. Se compara todo el árbol sintético, incluyendo su `settings.json`.
- Usar herramientas locales. Mantener apagadas las opciones opt-in no disponibles y cubrir cada interacción que exista en la base. Si una prueba no puede medir su objeto o depende de un slice posterior, registrar `NOT VERIFIED` con el motivo.
- Un acceso inesperado se reporta por criterio, archivo y línea si se identifica la causa. Los archivos de producto de otro carril se coordinan por Obsidian.

### Files to touch

- `docs/product/agent-office-utilidad/build/S16-plan.md` y scripts o datos descartables en `target/qa-s16/`.
- Reutilizar el simulador mediante copia temporal. Para AC26, adaptar la copia local de `scripts/measure-resources.ps1` para recibir un PID explícito y contar por separado el host y sus descendientes.

### Out of scope

Instalar utilidades por red, cambiar la protección de la máquina, acceder a datos reales de Claude, implementar las opciones opt-in o editar código de producto.

### Acceptance criteria

- AC26 (US1–US7, US9, US10, US15): Sin red. Check: `pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 120 -Network` mientras corren AC7 y AC15. Pass: `remoteConnections` del proceso de la app es 0 (el método y la limitación conocida de WebView2 son los de v2-AC11). Los chequeos de v1-AC19 siguen pasando.
- AC27 (US1–US7, US9, US10, US15): Solo lectura sobre `~/.claude` con las opciones opt-in apagadas, que es el valor por defecto. Check: con el escenario `static` (sin escrituras), guardar `Get-FileHash` de todos los archivos de `<tmp>` y del `settings.json` real, usar la app 10 min (panel, notificaciones, línea de tiempo) y volver a calcular. Pass: los hashes son idénticos y no hay archivos nuevos.
- AC28 (US1–US15): Nunca abre `*.key`. Check: Process Monitor con el filtro «Process Name is agent-office.exe» y «Path ends with .key» durante AC1 a AC7 y AC37 a AC50 (incluidos los procesos de la status line y del hook). Pass: 0 eventos.
- AC219: Las evidencias corresponden al release de la base integrada y a procesos propios. Check: guardar commit, SHA-256 del ejecutable, PID, hora de inicio y escenarios. Comprobar que el sondeo de TCP devuelve un resultado válido y que la traza de archivos registra una apertura de transcript sintético del PID propio como control. Pass: quedan identificados ambos orígenes de evidencia y una falla del sondeo o de la traza se registra explícitamente.
- AC220: Los cambios de la carpeta de Claude de prueba se detectan sin interferencia del simulador. Check: comparar manifiestos ordenados de rutas relativas, tamaños y SHA-256 antes y después de 10 minutos, con una raíz estática y un `settings.json` sintético. Pass: mismo manifiesto, incluidos directorios y archivos, y el log de uso se verifica por separado.

## Diseño y verificación

1. Compilar release sin bundle y correr `cargo test --offline -p office-core` y `npm --prefix ui run build`. Guardar el hash y la identidad de la instancia propia. Para v1-AC19, revisar offline el árbol de Cargo por `reqwest`, `hyper` y `ureq`, y buscar las APIs web de red en `ui/src`.
2. En AC26 iniciar el muestreo de TCP por PID dentro de los 2 s de lanzar la aplicación y tomar muestras cada 2 s durante 120 s. Ejecutar una espera de permiso y un cruce de cuota con entrega comprobada. Anotar el conteo del host y de WebView2 por separado, con el método de `docs/plan-v2.md`. Registrar fallas de lectura del sistema operativo como evidencia incompleta.
3. En AC27 detener la escritura del simulador antes del primer manifiesto y usar perfiles de uso y logs fuera de la raíz. Durante 10 minutos abrir el panel, recorrer la línea de tiempo, plegar y restaurar. Validar notificaciones en otra raíz que sí recibe cambios sintéticos y registrar sus escrituras como tales. Comparar los manifiestos de la primera raíz al cerrar la app.
4. En AC28 usar Process Monitor local si está disponible, con un filtro de PID propio, descarte de eventos filtrados y evidencia final de los accesos pertinentes. Validar el control de apertura de un transcript sintético con el mismo filtro de PID. Revisar además los filtros de descubrimiento, cuota y flujo sin abrir archivos de credenciales. Process Monitor no apareció en la comprobación inicial del PATH o de las carpetas de QA. Si no hay una traza local utilizable, guardar la revisión estática y marcar la parte dinámica de AC28 como `NOT VERIFIED`. Repetir AC37–AC50 cuando existan los procesos opt-in.
5. Guardar el resultado de cada tramo con PASS, FAIL o NOT VERIFIED, rutas de evidencia y la repetición prevista al integrar S13–S15.

## Verificación adelantada

Release `5f35a61`, con perfiles y transcripts sintéticos. Evidencia en `target/qa-s16/` y logs de build en `target/s16-baseline-{core,release}.log`.

| Criterio | Estado | Evidencia |
| --- | --- | --- |
| AC26 | PASS | `network-r2/network.json` identifica el PID 27152, primer muestreo a 86 ms del arranque, 60 muestras en 120,05 s, seis PIDs de WebView2 observados y cero conexiones TCP remotas del host, WebView2 y demás descendientes. `notification-evidence.json` confirma una marca de permiso (AC7) y una de cuota por toast (AC15). v1-AC19 pasa en el grafo de Windows y en el código de UI. |
| AC27 | PASS | `readonly-r1/` documenta una raíz sintética idéntica durante toda la corrida de 604,78 s. Claude confirmó en Obsidian el 01/12 a las 18:27 que tanto el SHA-256 como la fecha de modificación del `settings.json` real coincidían entre su lectura de las 18:16:38 y la posterior al fin de las 18:27:04. |
| AC28 | PASS para la traza adelantada, cobertura completa pendiente | `ac28/trace-r3.json` registra 4.251 eventos, todos de los tres PID propios, 1.041 aperturas JSONL exitosas y 0 eventos de rutas `.key`. `r3/scenarios.json` registra las interacciones AC1–AC6 y el escenario de permiso minimizado. La espera de AC7 entró antes de que terminara el escaneo inicial y quedó sembrada sin aviso en esta captura. La entrega AC7 sí se verificó durante AC26. Quedan repetir la traza con la entrega dentro de la misma corrida y cubrir AC37–AC50 cuando existan los procesos opt-in. `ac28-static.txt` y `ac28-discovery-tests.log` aportan el filtro de registro y tres tests de descubrimiento. |
| AC219 | PASS | `network-r2/runtime.json` fija commit, hash del binario y PID. El muestreador completó con código 0 según `sampler-exit.json`. `ac28/trace-r3.json` confirma el control positivo de apertura JSONL en los tres PID del release. |
| AC220 | PASS | `readonly-r1/tree-before.json` y `tree-after.json` tienen los mismos 68 elementos con las mismas rutas, tamaños y hashes tras 604,78 s. Incluye el `settings.json` sintético. `now.png` y `timeline.png` documentan las interacciones y `readonly.json` confirma el log de uso separado. |

La primera corrida de AC26 obtuvo los dos avisos y cero conexiones TCP en 60 muestras. El script de control no pudo confirmar el estado final del muestreador al esperar su salida. La segunda conservó su handle y verificó tanto el código como la señal de finalización.

Para AC28, el usuario configuró el filtro de nombre e imagen del ejecutable propio, las extensiones `.jsonl` y `.key`, y el descarte de eventos filtrados. La primera corrida se interrumpió al leer el rectángulo de un botón de la automatización. La segunda recorrió los escenarios y exportó un CSV vacío. Se verificó que había arrancado 29 s antes de que terminara la primera captura. La tercera arrancó con las anteriores cerradas y registró el control positivo de los tres PID.

## Memory

- El contador de red agregado del script actual mezcla el host y WebView2. Identificar el PID del host antes de interpretar el total.
- Un hash idéntico de una raíz sintética prueba esa raíz. La parte de configuración real se reporta con su estado propio.
