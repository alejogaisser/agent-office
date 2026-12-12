# Agent Office v4 (legibilidad): autocrítica

Autocrítica honesta del prototipo `prototype.html` contra los principios del pedido y contra la lista de problemas de v3. No hubo pruebas con personas: todo lo que sigue sale de mediciones sobre el prototipo en Edge/Chrome, de leer el código de v3 y de mirar las capturas (`shots/`). Los datos del prototipo son ficticios.

## 1. Resumen

- Lo que mejoró de verdad: el panel responde «quién espera y qué hago» con una fila y una acción por sesión; el número «Te esperan» y cada reloj aparecen una sola vez; la escena perdió la columna izquierda y el cartel gigante; las etiquetas del 3D pasaron de ~14 a las de los cuartos con alguien; lo técnico y lo explicativo está en «Detalles».
- Lo que sigue denso: la pantalla Sesión › Agentes (grafo + ranking + causas), Opciones (cuatro bloques) y cualquier tarjeta de permiso con un comando largo.
- Lo que no puedo afirmar: que las etiquetas del 3D real no se pisen (el prototipo es un dibujo con 2–3 cuartos activos) ni que la gente lo entienda más rápido (no hay prueba de uso).

## 2. Contra los principios

| Principio | Veredicto | Evidencia y reparos |
|---|---|---|
| Cada dato, en un solo lugar | Cumple en lo principal | En `varias` hay 5 sesiones esperando y 5 relojes (uno por fila); «Te esperan 5» aparece una vez. v3 repetía «Terminó» al menos 12 veces y el reloj «0:31» al menos 13 (conteo manual sobre la captura ac14). Reparos: el nombre de la sesión elegida aparece en la escena y en su fila, y el estado «te espera» aparece como pin, etiqueta del cuarto y tarjeta. Es deliberado (tres lugares con tres funciones: ubicar, nombrar, actuar) pero sigue siendo repetición. |
| Panel = quién espera y qué hago | Cumple | Una línea por sesión y un botón («Responder», «Revisar», «Ir a Claude ›»). Con ≥ 2 esperas hay que abrir cada tarjeta para contestar; no se contesta «de un toque» desde la lista. |
| El 3D es el héroe | Cumple en el dibujo, no probado en el real | La escena ocupa ~70 % del ancho a 1200x760 y todo el ancho con el panel oculto. Etiquetas fijas solo en cuartos con alguien. Con más de ~4 cuartos activos las etiquetas pueden pisarse en el 3D real; el plan de reserva es dejar solo el punto y mostrar la etiqueta al pasar el mouse. No lo pude verificar sin el motor real. |
| Explicación y números técnicos atrás de «Detalles» o tooltip | Cumple, con costo | Caché, tokens de entrada/salida, ruta de `settings.json`, tamaños de mensajes y razones exactas de solo lectura ahora cuestan un clic. Lo pagan quienes antes los veían de pasada (por ejemplo el total de tokens y los contadores «Sesiones»/«Trabajando» de la barra, que se quitaron). |
| Máximo 3 tamaños, sentence case, 1–2 pesos | Cumple | Medido en el navegador: 12, 14 y 20 px (más 36 px en el número de Consumo, un cuarto tamaño que acepto por ser un único número); pesos 400 y 600; dos familias (`system-ui` y Cascadia Mono). |
| Lenguaje llano | Cumple a medias | «Main» pasó a «Claude» y la jerga está en «Detalles». Pero «Permiso», «Hook», «settings.json» y «subagente» siguen apareciendo donde es inevitable (Opciones, diálogos). Riesgo: «Claude» para el agente principal puede confundirse con la ventana de Claude (el botón «Ir a Claude» lleva a la ventana). |
| Funciona a 1200x760 y 900x600 | Cumple con un reparo | A 900x600 el panel abierto mide 300 px y puede ocultarse; la tarjeta abierta deja las acciones fijas abajo. Reparo: con la tarjeta de pregunta abierta a 900x600 la barra fija tapa parcialmente la ayuda «Elegí una opción para enviar.» al recorrer. No es grave pero es un defecto visible. |
| Contraste AA | Cumple en texto, no en bordes | Calculado: `#e6e6e6` sobre `#0f0f0f` 15,4:1; `#a3a3a3` 7,6:1; `#8a8a8a` 5,5:1 (5,3 sobre `surface2`); rojo de texto `#e04848` 4,7:1 (sobre `#0f0f0f`; 4,7 sobre la tarjeta roja; 4,9 sobre `#0a0a0a`), justo por encima del mínimo y es el caso más flojo: en 12 px no hay margen. Los bordes de botones secundarios y de tarjetas de opción (`#3a3a3a` sobre `#0f0f0f`) dan 1,7:1, por debajo de 3:1 para componentes de interfaz (la etiqueta y el radio sí se distinguen, pero el borde no alcanza). Decisión pendiente: subir los bordes interactivos a `#5c5c5c` (2,9:1, todavía corto) o `#6e6e6e`. |
| Teclado | Cumple en lo interactivo | Todo lo accionable es botón, campo o `summary`; Esc cierra diálogos y vuelve el foco; las pestañas se recorren con flechas. Hueco: los cuartos del 3D no se enfocan (en el dibujo no existen como controles); la lista y el pin son el camino por teclado. Los botones chicos (insignia de info, enlaces) se llevaron a 24 px. |

## 3. Contra la lista de problemas de v3

| Problema de v3 | Estado | Detalle |
|---|---|---|
| Lo mismo repetido 3–4 veces («Terminó», «Te esperan») | Resuelto en lo principal | «Terminó» pasó de etiqueta repetida a un grupo («Terminaron»); «Te esperan» es el título de la lista y, con el panel oculto, la píldora. Las etiquetas accesibles siguen diciendo «Terminó» fila por fila. |
| Etiquetas encimadas | Resuelto en el dibujo; sin probar en el real | Ver más arriba. |
| ~14 etiquetas de cuarto del mismo peso | Resuelto | Etiquetas fijas solo en cuartos con alguien; el resto al pasar el mouse. |
| Párrafos explicativos en las tarjetas | Resuelto | Pasaron a «Detalles». El diálogo de activación bajó de ≈ 415 palabras visibles a 67 (conteo de las cadenas de `optin-dialog.ts` contra el prototipo), con el texto completo detrás de «Ver el detalle técnico». |
| Jerga técnica a la vista (caché, «Main») | Resuelto en la vista principal | Sigue en «Detalles», en el tooltip de las causas y en el diálogo de error. |
| Sin jerarquía (todo en mayúsculas mono) | Resuelto | Sentence case, sans para texto, 3 tamaños, peso 600 para el título de fila y la palabra del motivo. |
| La columna izquierda mezcla sesiones y pisos | Resuelto, con un cambio de modelo | Las sesiones son las filas del panel; los pisos son un selector dentro de la escena. Costo: se pierde la vista simultánea de «todas las sesiones y sus pisos» de un vistazo. |

Palabras visibles medidas en el prototipo a 1200x760 (solo texto visible, «Detalles» cerrados): `idle` 84, `pregunta` 121, `permiso` 110, `varias` 115, `consumo` 92, `sesion-paso` 133, `sesion-agentes` 133, `opciones` 123, `vacio` 48. v3 tenía unas 240 palabras visibles en su pantalla principal (conteo manual aproximado sobre una captura). Es una mejora de ~2x, no de 10x: v4 no es una pantalla vacía, es una pantalla con menos repetición.

## 4. Lo que sigue denso

1. **Sesión › Agentes**: grafo, ranking y causas en una sola pantalla de 300–380 px (133 palabras). Es la más cargada. Alternativa: llevar «Agentes» a una pantalla propia con el grafo arriba y el ranking abajo, o dejar el grafo solo en «Detalles».
2. **Opciones**: cuatro bloques con estado, una frase y «Detalles» cada uno. Alcanza con mirar el estado, pero hay que abrir cada «Detalles» para el resto.
3. **Tarjeta de permiso con comando largo**: el comando va en un bloque de 140 px con scroll; es seguro (se ve lo que se aprueba) pero no corto.
4. **Línea de tiempo**: 12 eventos a la vista, todos con el mismo peso salvo errores y límites. Sin filtro por tipo (en v3 tampoco).
5. **Pie «Ventana de 5 h»**: el 20-casillas más el % repite lo que dice la pestaña Consumo; es un atajo, no un dato nuevo.

## 5. Lo que se perdió o se volvió más caro

- Los contadores «Sesiones n» y «Trabajando n» de la barra superior. Se infieren de la lista y de los cuartos, pero ya no se ven de un golpe.
- El reloj de la espera más vieja en el encabezado de «Te esperan» (cada fila tiene el suyo).
- El motivo de solo lectura exacto (11–12 en v3) quedó en cuatro mensajes visibles; el exacto vive en «Detalles». Quien depure por qué algo no llegó tiene un clic más.
- Los tokens por agente, que estaban en el tooltip del agente en el 3D, ahora están en Sesión › Agentes.
- Etiquetas de cuarto sin actividad: solo al pasar el mouse (sin mouse, no hay forma de verlas).
- El tipo de evento de la línea de tiempo (LANZÓ, INFORME…) ya no es una etiqueta: está en el verbo. Se pierde la posibilidad de escanear por columna.
- Nada funcional se quitó: la tabla antes→después de `screens.md` mapea los 81 elementos y cada uno está en «se queda», «se mueve», «se junta», «se pliega» o «se quita» (este último solo con repeticiones).

## 6. Límites del prototipo

- Es un dibujo isométrico en SVG, no el motor 3D: no prueba etiquetas sobre geometría real, rendimiento ni la animación de las flechas de piso (3 s ↑/↓), que se mantiene como comportamiento actual y no está dibujada. «Girar» solo espeja la vista.
- «Ir a Claude» y el canal de control son simulados; no hay red ni escritura.
- Depende de que estén Segoe UI y Cascadia Mono (en Windows lo están); sin ellas se vería con otra fuente.
- La mayor parte de las pruebas fueron automáticas (clics, foco, errores de JS: sin excepciones en los 18 estados). No hay prueba con lectores de pantalla; las etiquetas accesibles están pensadas pero no escuchadas.
- Las notificaciones de Windows no cambian y quedan fuera de este rediseño.
- Seguí el código (sesión = edificio, equipo = piso) y no la descripción del pedido (proyecto = edificio, sesión = piso).

## 7. Preguntas abiertas para vos

1. ¿Te sirve que se hayan quitado los contadores «Sesiones» y «Trabajando» de la barra superior, o los querés de vuelta (aunque sea chicos)?
2. ¿«Claude» para el agente principal está bien, o preferís «Principal» (también el nombre del cuarto)?
3. A 900x600, ¿el panel arranca abierto o oculto? El prototipo lo deja abierto a 300 px con una tarjeta que fija las acciones.
4. ¿Una tarjeta abierta a la vez, abierta sola solo cuando hay una espera? Alternativa: abrir siempre la más vieja (empuja «Terminaron» hacia abajo).
5. En «Terminaron», ¿«Ir a Claude ›» siempre visible o solo al abrir la fila? Siempre visible cuesta una línea más de ruido, pero es la acción más repetida.
6. El selector de pisos dentro de la escena, ¿o preferís una lista? Y la jerarquía: ¿sesión = edificio (como hoy en el código) o proyecto = edificio?
7. Política de etiquetas con más de 4 cuartos activos: ¿punto sin texto + etiqueta al pasar el mouse?
8. ¿Conservamos la barra de 20 casillas, o alcanza con el % y una barra continua?
9. Nombres de cuartos: ¿se traducen todos (Lounge, Café…) o solo Boss → Principal y Stairs → Escalera?
10. ¿Querés un filtro por tipo de evento en «Qué pasó» (solo errores y límites)?
11. ¿Está bien usar la sans del sistema para el texto y dejar la monoespaciada solo para números y comandos?
12. ¿Es aceptable que caché, tokens de entrada/salida y la ruta de `settings.json` solo se vean dentro de «Detalles»?
13. ¿Está bien juntar los motivos de solo lectura en cuatro mensajes con el exacto en «Detalles»?
14. Bordes interactivos: ¿los subimos a un gris más claro para pasar 3:1, aunque se aleje un poco del wireframe fino de v3?
