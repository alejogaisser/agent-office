# S18 · Direcciones visuales

Abrí [la maqueta offline](index.html) y compará los tres estilos con la misma pregunta, la misma oficina y las mismas cuatro acciones. «Ver noche» cambia el entorno de la escena. Las pestañas, la selección de sesión y piso y los controles de cámara funcionan con datos sintéticos. [Auditoría y capturas de la versión actual](auditoria.html).

| Dirección | Sesiones y panel | Oficina y movimiento | Tokens distintivos |
| --- | --- | --- | --- |
| [Control de misión](index.html#mission) · [captura](capturas/mission.png) | Navegación a la izquierda, oficina al centro y actividad a la derecha. Una línea de énfasis distingue la sesión activa. La pregunta tiene una sola acción primaria. | Cian localizado en pantallas y señalización de pasillo. Las figuras conservan acentos cálidos. El vidrio se sugiere con color plano en los cantos. | Segoe UI Variable, Cascadia Mono para señalética y tiempos, escala 11/12/14/16/23/30 px, radios 5–11 px. Fondo `#0b111a`, superficie `#111d2c`, texto `#eef7ff`, cian `#7de9fb`. |
| [Taller orbital](index.html#workshop) · [captura](capturas/workshop.png) | Lectura más abierta con superficies claras y filas aireadas. Botón jade, tarjeta pendiente con borde lateral y elevación leve. | Un taller claro con bancos de trabajo, señalética cálida y cantos jade. La versión nocturna atenúa el escenario y conserva la UI clara. | Segoe UI Variable, escala 11/12/15/16/23/38 px, radios 6–16 px. Fondo `#e4eeeb`, superficie `#f7fcf9`, texto `#142e2b`, jade `#006556`. |
| [Archivo nocturno](index.html#archive) · [captura](capturas/archive.png) | Índice y actividad contiguos a la izquierda. La escena queda completa a la derecha y el panel dedica menos alto a cada fila. | Luz violeta en señalización y monitores, ámbar en espera. El mapa ocupa un área continua sin panel lateral al otro lado. | Segoe UI Variable, Cascadia Mono y Georgia en el título del piso, escala 11/12/13/16/23/36 px, radios 4–6 px. Fondo `#161421`, superficie `#1f1b2e`, texto `#fcf4ff`, lavanda `#e0c2f7`. |

Las tres usan fuentes disponibles en Windows y agregan 0 KB de archivos tipográficos. Comparten interlineado de 1,25 para títulos y 1,4–1,45 para lectura, pesos 400–680, espacios de 4, 8, 12, 16, 24 y 32 px, texto para todos los estados y foco visible. La maqueta incorpora menos movimiento del sistema y permite probarlo con una casilla. Conservar los controles de accesibilidad y escritorio de la app es parte del plan posterior.

## Señales de actividad

| Evento | Representación | Señal disponible o por acordar |
| --- | --- | --- |
| Se lanza un agente | Entra desde un acceso visible, toma el pasillo y llega a su escritorio al terminar el recorrido. | `Delta.spawned` identifica al agente y a quien lo lanzó. |
| Entrega un informe | Se levanta, llega al escritorio del destinatario identificado y termina de pie. | S7 reconoce `SendMessage` internamente. Hace falta acordar con Claude una señal que identifique remitente y destinatario cuando corresponda, sin trasladar el contenido. |
| Edit o Bash | Gesto corto de trabajo y cambio de estado en el monitor. | `AgentView.toolName`, `activity` y `activitySince` permiten detectar transiciones. |
| Espera | Postura quieta diferenciada, con estado visible en panel y marcador. | `AgentView.activity` y la espera de la sesión. |

El recorrido de lanzamiento dura 1,35 s en la maqueta y el del informe 1,15 s. Edit/Bash se muestra durante 1,05 s. En la aplicación, cualquier animación tendría inicio y fin, como los traspasos actuales. Con movimiento reducido se mantienen los traspasos y la cámara que exige AC66. Las nuevas secuencias admiten un salto al estado final. Los cambios de hora, posiciones y estados conservan los invalidadores existentes para que una oficina en reposo con `ambientFps: 0` siga en cero frames.

## Nombres, rutas y elipsis

- Nombre principal de registro, título personalizado o nombre de agente, en ese orden. Proyecto como dato secundario si aporta información distinta. Si no hay nombre, «Sesión sin nombre» y el proyecto. Si hay varias sin nombre en el mismo proyecto, usar la hora de inicio como dato secundario para distinguirlas.
- Las rutas se reducen al nombre legible del proyecto en las superficies compactas. Sidebar y píldoras usan una línea de elipsis aplicada por CSS. En el encabezado de Sesión el título completo admite varias líneas. El nombre completo queda disponible por teclado y por puntero, con el proyecto separado. La maqueta recorta visualmente con CSS, usa el atributo `title` para el puntero y la pestaña Sesión para leerlo completo.
- Hoy `SessionView.title` mezcla nombres y prompts, mientras el core ya aplica una precedencia segura en `notify_title()`. Para elegir bien en la UI, pedir a Claude un valor opcional que represente el nombre elegido entre registro, título personalizado y nombre de agente. El campo `title` existente puede seguir sirviendo a sus consumidores. No hacen falta heurísticas para adivinar si un título era un prompt.

## Estimación de costo de producción

Las cifras de la tabla son hipótesis por verificar en el release con el contador del motor y el medidor por PID. Las 109 llamadas corresponden a la captura sintética de Software con 14 agentes. El 1,55 % de CPU visible y el 0,10 % minimizada corresponden a la pasada anterior de S17 con el perfil por defecto. Los rangos son incrementos estimados de CPU visible y de llamadas sobre esas referencias, con render bajo demanda. El canvas de este documento sirve para comparar la composición y los gestos.

| Dirección | Llamadas extra estimadas | CPU visible extra estimada | Cambio de mayor costo |
| --- | --- | --- | --- |
| Control de misión | +1 a +4 (110–113) | +0,2 a +0,6 puntos durante una secuencia | Variantes de materiales de monitores y líneas emisivas agrupadas. |
| Taller orbital | +0 a +3 (109–112) | +0,1 a +0,5 puntos durante una secuencia | Colores y geometría existentes. La elevación queda en las superficies UI. |
| Archivo nocturno | +2 a +5 (111–114) | +0,2 a +0,7 puntos durante una secuencia | Dos familias de emisivos y rótulos localizados que se actualizan con cambios de escena. |

Los efectos propuestos son superficies planas y emisivos instanciados. Un aumento de CPU en reposo o minimizada obliga a recortar el efecto al primer cierre. Se vuelve a medir 4 % visible, 0,3 % minimizada, 500 MB de RAM de árbol, 40 MB de host, 400 draw calls, 60 fps en movimiento y los AC66, AC71, AC74 y AC75.

**Dirección sugerida** · Control de misión conserva la relación espacial de la app y resuelve la pregunta, el nombre de sesión y la actividad dentro de una sola jerarquía. Taller orbital es la opción más clara y liviana. Archivo nocturno cambia con más fuerza la organización del escritorio.
