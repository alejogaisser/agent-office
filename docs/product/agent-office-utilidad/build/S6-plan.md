# S6 · Alerta de umbral, quién consume y píldora

## Handoff

### Goal

Avisar al cruzar el umbral estimado del bloque de 5 h, mostrar qué sesiones y agentes consumieron el total y resumirlo en la píldora del panel.

### Context

Depende del S5 verificado y de la política de foco de S3. Confirmar las interfaces finales de cuota, revisión de snapshots y activación de notificaciones sobre la base de S5. El plan puede aprobarse mientras avanza S4. La implementación espera al cierre de S5.

### Constraints

Sin red ni contenido de transcript en notificaciones o logs. Mantener los presupuestos de la oficina. Usar la fórmula A2 y el inicio y fin del bloque de S5 para cada agregado. La cuota sigue actualizándose minimizada. Los cambios compartidos se anuncian antes y se identifican con codex.

### Files to touch

- quota.rs para agregados del bloque, módulo nuevo quota_alert.rs para política, config.rs para el umbral, lib.rs del core para el módulo.
- worker.rs del host para evaluar transiciones y entregar al sistema de notificaciones existente. Adaptar el tipo de entrega y el destino de clic requiere revisar el código integrado y pedir los cambios de archivos ajenos que sean necesarios.
- usage-panel.ts, tipos, IPC, main.ts y estilos para el ranking, estado de alerta y destino de foco.
- La píldora vive en panel.ts fuera del punto de montaje de S5. Pedir un permiso específico para añadir un valor opcional a su método de actualización manteniendo el mismo control de expandir y el conteo de esperas. Si hay que extender toast.rs o notify.rs, pedir también esos puntos antes de construir.

### Out of scope

Flujo, desglose por causas, siete días y fuente de porcentaje real.

### Acceptance criteria

- AC15 (US4): Cruzar el umbral genera una sola alerta por ventana. Check: fixture `usage-climb`, que con la calibración de AC12 pasa del 70 % al 85 % estimado y se queda en 90 %, con la app minimizada. Pass: hay exactamente 1 notificación («Llevás ~80 % del límite de 5 h (estimado) · se libera ~HH:MM») y la sección del límite queda resaltada con texto. No hay otra notificación mientras siga arriba del umbral. En la ventana siguiente puede volver a avisar.
- AC16 (US4, borde): El umbral se puede configurar. Check: poner el umbral en 60 en la configuración, reiniciar y repetir AC15. Pass: la única alerta llega al cruzar el 60 %. Un valor inválido (por ejemplo, 150 o texto) usa 80 y deja una advertencia en el log.
- AC17 (US5): El panel ordena sesiones y agentes por consumo en la ventana actual. Check: fixture `usage-ranking` con 7 sesiones y 9 agentes con tokens conocidos. Pass: se ven las 5 sesiones y los 5 agentes que más consumieron (agente = rol + título de la sesión), en orden descendente, con los tokens y el % del total de la ventana, exactos según el fixture. Abajo dice «+2 sesiones» y «+4 agentes».
- AC18 (US5, borde): Solo se cuenta lo que cae dentro de la ventana. Check: en el mismo fixture, un agente con consumo solo antes del inicio de la ventana y otro con consumo antes y dentro. Pass: el primero no aparece; el segundo aparece solo con los tokens de dentro de la ventana.
- AC57 (US1, US3): El panel colapsado deja un resumen. Check: en el escenario de AC1 con `usage-basic`, tocar «Ocultar» en el panel; después, el simulador hace que B deje de esperar; por último, tocar la píldora. Pass:
  - Queda una píldora en la escena con «Panel · 2 te esperan · ~50 % (est.)», o «(real)» si el % es real.
  - En 2 s o menos pasa a «1 te espera».
  - Tocarla vuelve a abrir el panel, y la escena mantiene `fit ok` en los dos estados.

- AC215: La alerta se asocia a un bloque de cuota. Check: iniciar sobre el umbral, pasar de 70 a 85 y 90 % en un bloque sintético, bajar y volver a subir, sustituir el límite estimado por un reset real del mismo bloque, y cruzar el umbral en el bloque siguiente. Pass: el arranque sobre el umbral muestra el estado sin emitir alerta, el primer cruce observado notifica una vez y ningún cambio posterior repite el aviso en ese bloque. El bloque siguiente vuelve a admitir aviso.
- AC216: Una lectura inicial o intermedia sin estimación no emite alerta. Check: recorrer escaneo, historial sin choques y lectura estimada con el panel enfocado y desenfocado. Pass: con escaneo o sin información no se emite; un cruce con foco se ve en el panel y un cruce equivalente sin foco es candidato a un aviso de Windows, conforme al AC15.

## Diseño

- Aplicar umbral 80 % por defecto y validar el rango porcentual al cargar config. Con una configuración inválida, registrar una advertencia sin volcar el contenido de config.
- Clasificar la lectura como no disponible, estimada bajo el umbral o estimada sobre el umbral. Disparar por cruce válido de abajo hacia arriba y mantener una marca por bloque. Con ventana enfocada resaltar en el panel conforme a la política de foco del spec. Durante escaneo o sin techo no se evalúa cruce. Verificar con una prueba específica que la llegada de un reset exacto no cause una segunda alerta del mismo bloque. Si al arrancar la primera lectura válida ya supera el umbral, mostrar la alerta en el panel y esperar un cruce medido para emitir una notificación. Si la ventana de cuota expira, liberar la marca para el bloque siguiente.
- Agrupar por ID estable de sesión y de agente, con rol y título para mostrar. Conservar totales exactos hasta renderizar y ordenar por tokens, con desempate estable. Calcular el porcentaje del total del bloque, mostrar hasta cinco por grupo y la cantidad restante. Preparar fixtures con un agente que consumió solo antes y otro con actividad a ambos lados del límite.
- Reusar el único control de píldora y conservar su acción. Si cambia la cuota o una espera, actualizar su texto y la etiqueta accesible, sin activar un frame autónomo de escena.
- Repetir AC12–AC14 y AC53. Para AC15, medir el registro de entrega y la notificación de Windows en perfil propio al pasar 70–85–90 % y al abrir el siguiente bloque. AC16 repite con 60 y con dos formas inválidas. AC57 mide texto, restauración, y fit ok antes y después.

## Revisions

- La clave es `quotaAlertThreshold` en config.json. S8 lee el valor efectivo con `Config::quota_alert_threshold_pct()`. El valor alternativo arranca debajo de su umbral: 50 → 65 → 70 con configuración de 60 %.
- Reusar el hilo de toasts de S3 para el aviso de cuenta. El destino de cuota reutiliza la restauración de la ventana. La integración con la variante de uso de S8 queda marcada en el cruce, y las líneas de aviso de espera conservan su formato.
- La primera pasada de AC57 usó una ruta que no activaba el escenario AC1 en la copia. Repetir con las dos esperas y llevar el foco al encabezado de Consumo al entrar desde el enlace.

## Resultados

Release de Windows sobre graphics, con perfiles y transcripts sintéticos. Evidencia relativa a `target/qa-usage-prep/runs/`.

| Criterio | Resultado | Evidencia |
| --- | --- | --- |
| AC15 | PASS | `office-s6-qa-default-r1/alerts.json` registra una entrega de WinRT con ventana minimizada en el cruce 70 → 85 → 90 %. La captura `alert.png` muestra texto y la marca del 80 %. El reinicio de alertas en el bloque siguiente se verificó con reloj sintético en Rust. |
| AC16 | PASS | `office-s6-qa-alternate-r1/alerts.json` verifica una entrega al cruzar 60 %. El valor numérico 150 y la cadena foo se prueban en `office-s6-qa-invalid-{number,text}-r1/`. Ambos usan 80 % y dejan una advertencia cada uno. Configura `quotaAlertThreshold`. |
| AC17 | PASS | `office-s6-qa-ranking-r1/ranking-labels.txt` registra 357 tokens, las cinco sesiones y los cinco agentes, +2 sesiones y +4 agentes. La prueba del core verifica el orden y el valor exacto en décimas de token y de punto porcentual. |
| AC18 | PASS | El mismo fixture contiene una sesión con 200 tokens antes del bloque y un agente con 900 exclusivamente antes. El primero aporta al ranking solo sus tokens de dentro del bloque y el segundo queda fuera. |
| AC57 | PASS | `office-s6-qa-pill-r3/pill.json` registra «Panel · 2 te esperan · ~50 % (est.)» y «Panel · 1 te espera · ~50 % (est.)» después de la respuesta sintética, en 170 ms. La misma píldora reabre el panel. F3 verifica el ajuste antes, colapsado y al reabrir. |
| AC215 | PASS | El test de la política cubre primera lectura por encima, cruce válido, dos cruces en un bloque, el reset exacto corregido y el siguiente bloque. |
| AC216 | PASS | Rust cubre escaneo y ausencia de choques. `office-s6-qa-focused-r1/alerts.json` registra una supresión con foco y cero entregas. La alerta se sigue mostrando en el panel. |

La ruta nativa de cuota pasó la prueba del host con `ao-quota`. La entrega se comprobó por el resultado de WinRT y los logs locales. La activación quedó verificada en la lógica del destino. Queda pendiente la prueba manual con un banner real.

### Regresión de S5 antes de integrar S8

- `office-s5-qa-basic-resume-focus-2/` confirma mediante UI Automation el foco en «¿Cómo se calcula?» antes y después de actualizar la cuota. El rechazo en vivo llegó en 995 ms y el rechazo recibido minimizada se vio 262 ms después de restaurar. La corrida anterior leía el foco únicamente después de la actualización y devolvió un nombre vacío.
- `office-s5-qa-history-s6/` registra 496.378.867 bytes, escena en 835 ms, estimación en 956 ms, CPU visible de 1,43 % y minimizada de 0,06 %, y pico privado del host de 7,74 MB durante el arranque.

### Integración con S8 bloque A

- Merge local `db7570f`. El cruce registra `UsageEvent::Alert` con el destino elegido según el foco. Al activar una alerta de cuota, el host restaura la ventana por la misma función que usan las notificaciones de sesión y emite el evento propio del límite.
- `office-s6-qa-default-merged-s8/` registra una entrega y exactamente un `alert via=toast`. `office-s6-qa-focused-merged-s8/` registra una supresión por foco y exactamente un `alert via=panel`. En ambos casos hubo cero marcas de notificaciones de espera.
- `merged-s8-exit-codes.json` registra once casos de release en verde. La píldora actualizó el conteo en 147 ms y mantuvo `fit ok`. En la regresión de S5, el rechazo en vivo llegó en 321 ms y sostuvo el foco, y el rechazo recibido minimizada se vio 160 ms después de restaurar.
- `office-s5-qa-history-merged-s8/` obtuvo escena en 769 ms, estimación en 6.461 ms y pico privado del host de 8,70 MB. La CPU del árbol fue 1,49 % visible y 0,11 % minimizada, con 229,7 MB privados visibles.
- Pasaron 189 pruebas activas de Rust con `cargo test --offline --workspace`, con dos casos ignorados. Pasaron el build de UI y el release local de Tauri.


## Memory

- La clave del bloque y la ponderación tienen una fuente común en S5.
- Los permisos de la píldora y de entrega de la alerta se cierran antes de la implementación.
