# S18 · Control de misión

## Handoff

### Objetivo

Hacer que la oficina comunique quién está trabajando, quién necesita atención y qué acaba de pasar. Llevar la dirección Control de misión a la app de Windows, con nombres de sesión legibles y composición consistente en la escena, el lateral y el panel.

### Contexto

El usuario eligió «Control de misión» a través de Claude el 01/12 a las 20:08. La dirección usa Segoe UI Variable y Cascadia Mono de Windows. El punto de partida es `19df947`. La [maqueta](../ux/s18-directions/index.html#mission), [captura elegida](../ux/s18-directions/capturas/mission.png) y [auditoría del release previo](../ux/s18-directions/auditoria.html) fijan la intención visual. El objetivo de producción conserva los pisos, los contenidos y los controles que ya tiene Agent Office.

Claude publicó los dos datos aditivos y sus tipos UI en `efdc225`. `SessionView.displayName` es el nombre opcional elegido entre registro, título personalizado y nombre del agente. `Delta.reports` lleva `{ sessionId, fromAgentId, toAgentId, seq, atMs }` desde la fuente que alimenta los informes de la línea de tiempo. `seq` crece por sesión en el core y se reinicia al reconstruirla. Los informes de arranque se desestiman en el core. El usuario debe aprobar este plan textualmente antes de implementar. Integrar el hash confirmado al arrancar producción.

### Restricciones

- Trabajo local en `graphics`, sin push. Leer el alcance vigente en Obsidian antes de editar archivos compartidos. El core, los simuladores canónicos y la decisión de S13–S15 siguen en el carril funcional.
- Mantener dependencias de UI y assets actuales. Usar primitivas, materiales planos y la instancia del renderer existente. Evitar postprocesado, luces por escritorio, texturas, filtros de pantalla y fuentes nuevas.
- Conservar el contrato de todas las acciones, IDs, `data-*`, foco y atajos existentes. Preservar los cambios de sesiones viejas y las tarjetas S13/S14 cuando ya estén integradas.
- Medir release aislado con procesos propios por PID. Consumir solo datos sintéticos. Capturar con Pantalla acordada en Obsidian y notificaciones desactivadas. Si falta el escenario canónico, usar copia temporal y pedir su incorporación a Claude solo si se necesita como regresión permanente.
- Presupuestos vigentes 4 % visible por defecto, 0,3 % minimizada, 1 % visible trabajando con `ambientFps: 0`, 0,3 % visible en reposo con `ambientFps: 0`, 500 MB privados para el árbol, 40 MB para el host, 400 draw calls y 60 fps objetivo en movimiento. Mantener los criterios de fluidez de AC64.

### Archivos

| Alcance | Cambios |
| --- | --- |
| Carril gráfico | `ui/src/scene/**`, `styles.css`, `sidebar.ts`, `tooltip.ts`, `usage-panel.ts`, `flow-panel.ts`. Tokens dentro de `styles.css` y geometría de oficina en sus módulos actuales. |
| Markup acordado el 01/12 a las 20:08 | `ui/src/panel.ts` y `ui/src/options.ts` para clases semánticas, títulos, tarjetas, acciones, nombres mostrados y estados. Mantener IDs, comportamiento y acciones. |
| Agregados solicitados con este plan | `ui/src/main.ts` para pasar señales a la escena y usar el nombre de presentación en Consumo, `ui/src/pills.ts` y `ui/src/timeline.ts` para adoptar los nombres, y un nuevo `ui/src/session-name.ts` para centralizar presentación y elipsis accesible. Se requiere autorización de Claude para este alcance y aviso previo al editar. |
| Diseño y evidencia | Este plan, `ux/s18-directions/` y evidencia o fixtures descartables en `target/qa-s18/`. |

### Fuera de alcance

Modo claro adicional, elección de tema, layout Archivo nocturno, cambios a permisos o acciones, reescritura del core, notificaciones nuevas, contenidos de informe en el delta, movimiento entre pisos distinto al traspaso que ya existe, reconstrucción del floorplan y trabajo sobre S13–S15.

### Criterios de aceptación

| AC | Comprobación | Pasa cuando |
| --- | --- | --- |
| AC223 | Abrir Software con datos sintéticos y una pregunta. Capturar Ahora, Consumo, Sesión, Opciones y el lateral. Comparar a 1200 × 760 y 900 × 600 con la dirección elegida. | Se distinguen la acción primaria, el nombre y proyecto, las filas de actividad, la selección, y la métrica de consumo. Escala 11/12/14/16/23/30, espaciado 4/8/12/16/24/32, superficies azul oscuro con cian puntual y ámbar para espera. La app conserva selección, scroll, apertura, colapso y datos de cada superficie. |
| AC224 | Pasar registro, título personalizado, agente, solo prompt, proyecto igual al nombre, nombre largo unicode, ruta Windows y dos sesiones sin nombre del mismo proyecto. Renovar el título después de renderizar. | Nombre de presentación derivado del campo nuevo o del proyecto limpio. Sin prompt, sin ruta cruda ni duplicado visual. Colisiones del fallback distinguidas con hora de inicio en superficies principales. Elipsis sin pérdida del nombre íntegro vía puntero y teclado. El cambio se refleja en lateral, Ahora, píldoras, Sesión, métricas de Consumo y señalética. Compatibilidad del campo original intacta. |
| AC225 | Inyectar launch local, traspaso entre pisos, varios lanzamientos cerca del límite, y volver a entrar a un piso con agentes preexistentes. | El agente nuevo aparece en un acceso y camina por el grafo hasta su sitio una sola vez. El traspaso conserva su courier y coordinación con escaleras. Un snapshot se monta en estado final. Se respeta el máximo existente de seis caminantes y los sobrantes llegan a destino sin cola ni desapariciones. |
| AC226 | Inyectar un informe real del fixture, otro destinatario local, mismo informe repetido, un informe sin destinatario visible y otro simultáneo con un retorno. | El remitente existente camina al punto de entrega del destinatario, entrega y recupera su postura o respeta el retorno preexistente. Cada `seq` se consume una vez por sesión. Un actor ausente, ocupado, otro piso o pérdida de foco por minimizado resuelve sin reproducir una ruta incorrecta ni disparar un catch-up. La línea de tiempo sigue siendo la evidencia del informe. |
| AC227 | Alternar Edit, Bash, espera, cierre y reactivación. Repetir deltas e interrumpir al cambiar de piso. | Edit/Bash dispara un gesto finito y un monitor activo en su puesto, incluso con `ambientFps: 0`. La espera tiene postura y marca de estado estáticas. Una entrada de la misma actividad se deduplica con `toolName` y `activitySince`. La escena queda en el último estado válido al cambiar de piso, al empezar una caminata o al minimizar. |
| AC228 | Abrir estado normal, activar movimiento reducido y repetir caminatas, actividad y cámara. Medir F3 con `ambientFps: 0`, minimizado y después de la última transición. | Siguen los traspasos y cámara de AC66. Las secuencias nuevas y microinteracciones no esenciales saltan al estado final cuando corresponde. Un reposo de 30 s sin cambios dibuja 0 frames con `ambientFps: 0` o movimiento reducido, y 0 frames durante 30 s minimizada. Al restaurar se ve el snapshot vigente. |
| AC229 | Probar a 12:00, 19:30 y 00:30. Navegar con teclado y revisar texto, elipsis, foco, señalética, áreas clicables y brillo de cuartos. | Estados con texto o etiqueta accesible y diferencia de forma o posición donde corresponda. Texto normal de aplicación al menos 4,5:1 contra su superficie y foco al menos 3:1 contra el fondo adyacente. Pasan AC74 y AC75, incluidas sus muestras de luz. Al abrir pregunta, permiso u Opciones, la estructura y el foco existentes se conservan. |
| AC230 | Medir release por PID visible, minimizada, `ambientFps: 0`, piso con overflow y una secuencia de caminantes. Repetir cámara y navegación de varios pisos según S17. | Respeta los presupuestos indicados, AC64, AC67 actualizado, AC71 y los criterios de cámara de AC30. El reposo no suma un loop nuevo. No se duplican geometrías ni acumulaciones al cambiar de piso o tras una ráfaga de eventos. |
| AC231 | Ejecutar pruebas de core/workspace, build de UI y release offline. Recorrer espera, permisos en modo lectura, aviso sintético, sesiones viejas, panel de cuota, flujo y foco con la base integrada disponible. | Pasan las regresiones AC208–211, AC53, AC57 y AC75 aplicables. El comportamiento opt-in que ya exista en la base se verifica y se deja evidencia exacta de lo pendiente si al correr QA todavía faltan piezas de S13–S15. |

## Diseño

### Interfaz y nombres

Conservar tres columnas. Navegación compacta a la izquierda, modelo al centro y Actividad a la derecha. El piso domina el encabezado de la escena. El proyecto queda en un renglón secundario y los estados urgentes mantienen texto, foco visible y una sola acción primaria. Las filas y bordes se diferencian por función. La mayoría usa separadores y las tarjetas se reservan para una unidad accionable o de lectura. El overlay F3 conserva su posición, legibilidad y datos.

Tokens en la raíz de CSS para superficie, fondo, texto, secundario, línea, acento, foco y estados. Cian `#7de9fb` sobre `#111d2c`, texto `#eef7ff`, ámbar para espera. Segoe UI Variable en el flujo, Cascadia Mono y números tabulares en tiempos y señalética técnica. Clases compartidas `.card`, `.card__title`, `.card__meta`, `.btn`, `.btn--primary`, `.btn--danger` y `.chip[data-tone]`. Hover y presión de 80–120 ms y 110–150 ms, respectivamente, sobre color, opacidad o desplazamiento mínimo. Reduce motion salta al final. No animar tamaños ni reconstruir el panel por gestos visuales.

El helper de nombres toma `displayName` normalizado en espacios y el proyecto como fallback. Identificar rutas evidentes y mostrar el nombre base. Si ambos valores están vacíos, usar «Sesión sin nombre». Si el proyecto ya es el nombre, omitirlo en la línea secundaria y usar una hora corta para distinguir coincidencias. Elipsis CSS con texto íntegro en el árbol accesible y la pestaña Sesión. Para el lateral y píldoras, ofrecer texto completo por foco y puntero mediante el estilo de tooltip compacto. Permitir Escape y conservar el foco al actualizar. Conservar el mensaje para una sesión vieja y el título de notificación que produce el core.

### Escena y eventos

1. En `main.ts` tomar los eventos del delta al mismo tiempo que cambia el store. Pasarlos solo a la escena visible de la sesión seleccionada. Una actualización con solo informes también entra a la escena. Un snapshot, cambio de vista o vuelta del minimizado dibuja el estado vigente sin cola.
2. En `office.ts`, preservar traspasos primero. Para un alta nueva intercalar la caminata del agente desde escalera o puerta visible hasta el lugar de la asignación existente. Si el alta vino con handoff, usar una sola secuencia compuesta. Reusar `routeFor`, `walk`, `assignDesks` y el máximo de seis. Sin slots, rutas o figura utilizable, aplicar estado final.
3. Los informes usan el agente remitente y su ruta de ida y vuelta. Una entrega, breve y visible, en el punto real más próximo al destinatario sin ocupar su silla. Reutilizar rig y marcador o gesto existente. Deduplicar por sesión con secuencia y tiempo en una ventana acotada, para tolerar reinicios y reenvíos. Suprimir un duplicado cercano cuando comparte emisor y destino o corresponde al alias conocido `spawn:<toolUseId>`. Si el alias nunca se resuelve a una figura, queda la actividad del panel. Limpiar al remover sesión o cambiar generación del core. Prioridad para handoff, luego llegada e informe. En conflicto dentro del mismo tick, una sola acción posee el transform. Si el remitente sigue en el piso se vuelve a sentar o retoma su postura. En otro piso se conserva el registro de actividad y cualquier traspaso propio del evento.
4. Registradas las transiciones iniciales por agente, Edit/Bash usa un gesto con relojes del renderer durante 0,7–1,05 s. Conservar el estado de pantalla activa mientras el estado lo indique, volver al color de ocupación y rig de base al salir de trabajo. Sin escritorio se usa postura y estado. La espera ajusta una pose estable aunque la vida ambiente esté apagada.
5. Usar `runTween`, cancelación por generación, invalidación explícita y el programador actual. Caminar aproximadamente 3 unidades/s con tope de 3,5 s por tramo heredado. Acelerar y desacelerar suavemente sin overshoot. Al ocultar o cambiar selección, ninguna animación de S18 queda en cola. Los efectos de movimiento reducido mantienen los traspasos y cámara de AC66. Cortar pulsos de monitor o señalización extra antes de reducir claridad, fluidez o límite de caminantes.

## Orden de implementación y evidencia

1. Acordar la propiedad de los archivos adicionales. Con plan aprobado y hash confirmado, integrar la base aplicable y registrar `git status` y versiones. Repetir rápidamente el fixture baseline si el merge cambia UI.
2. Aplicar tokens y nombres y revisar todas las superficies, incluida la nueva UI funcional si está presente. Guardar antes y después con el mismo caso. Verificar marcadores, teclado y cambios de foco.
3. Incorporar las señales de la escena con datos reales desde el core y registrar un caso por evento, uno de ráfaga y otro de cancelación. Medir con movimiento reducido y ambiente apagado. Aplicar vestuario, monitores, señalética o acentos por reutilización de materiales y geometría.
4. Correr pruebas offline, build y release. Reservar Pantalla y guardar capturas y JSON por PID en `target/qa-s18/`. Reportar por cada AC si pasó, evidencia, hash, perfil, fecha, hora, DPI, configuración y cualquier verificación parcial.
5. Tras un máximo de dos arreglos de un fallo persistente, documentar qué lo impide en Obsidian. Commitear solo archivos autorizados, sin push. Dejar CIERRE y seguir la regla 8.
