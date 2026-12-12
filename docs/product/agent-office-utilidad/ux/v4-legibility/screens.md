# Agent Office v4 (legibilidad): pantallas, antes→después y libro de textos

Prototipo: `prototype.html` (un solo archivo, sin recursos externos; probado en Edge y Chrome de escritorio). Flujos: `flows.md`. Autocrítica: `critique.md`. Capturas: `shots/`.

## 1. Sistema visual (qué se conserva y qué cambia)

Se conserva de v3 (ADR 0018, tokens de `ui/src/tokens.json`): `bg #0a0a0a`, `surface #0f0f0f`, `surface2 #151515`, `line #262626`, `lineStrong #3a3a3a`, `faint #5c5c5c`, `text #e6e6e6`, `text2 #a3a3a3`, `muted #8a8a8a`, acento `#c42b2b` (relleno y bordes) y `#e04848` (texto), `accentFill #1a0d0d`, `accentDim #6e1a1a`, esquinas rectas, bordes de 1 px, escena wireframe.

| Cosa | v3 | v4 | Por qué |
|---|---|---|---|
| Fuente de texto | Cascadia Mono en todo | Sans del sistema (`system-ui`, Segoe UI en Windows) | La monoespaciada ensancha cada palabra y empareja todo el texto |
| Fuente de números/código | Cascadia Mono | Cascadia Mono (relojes, %, tokens, comandos) | Los números tabulares alinean las columnas |
| Tamaños | 11 / 12 / 13 / 16 / 24 / 40 px y títulos en mayúsculas | 12 / 14 / 20 px (+ 36 px solo para el número de Consumo) | Una escala corta: 12 = meta, 14 = texto y filas, 20 = el título de la pantalla |
| Pesos | 300 y 400 | 400 y 600 | El 600 marca título de fila y palabra de motivo |
| Mayúsculas y tracking | Todo en versalitas con `letter-spacing` | Sentence case | Se lee por forma de palabra |
| Alto de controles | 28 px | 32 px (28 px los chicos) | Objetivo más cómodo |
| Rojo | Trabajando, esperas, selección, relojes | Igual, y además la palabra del motivo (Pregunta, Permiso) y el pin | Sin cambios de significado |
| Sombras de brillo | Tarjetas de alerta y marcadores con glow | Solo la tarjeta seleccionada y el pin | Menos ruido |

Escala de espacios: 4 / 8 / 12 / 16 / 24 px. Bordes 1 px. Radio 0. Foco: anillo de 2 px `#e6e6e6` con 2 px de separación.

Verificado en el navegador (script de medición sobre el prototipo): en `idle`, `varias`, `consumo`, `opciones`… los tamaños de texto en uso son exactamente 12, 14 y 20 px (36 px en Consumo), los pesos 400 y 600, las familias `system-ui` y Cascadia Mono.

## 2. Inventario de pantallas

Todas viven en el mismo marco (barra superior, escena, panel). Los ids son los del prototipo.

| # | Pantalla | Ids | Propósito | Contenido principal | Acción principal | Historias |
|---|---|---|---|---|---|---|
| 1 | Sesiones: nadie espera | `idle` | Confirmar que no hay nada pendiente | «Nadie te espera», sesiones «Trabajando» e «Inactivas» | Abrir una sesión | US1 |
| 2 | Sesiones: una pregunta | `pregunta` | Contestar en el lugar | Tarjeta abierta: pregunta, opciones, «Enviar respuesta» | Enviar respuesta | US1, US13, US15 |
| 3 | Sesiones: un permiso | `permiso` | Decidir en el lugar | Tarjeta abierta: quién pide, comando, «Aprobar» / «Rechazar» | Aprobar | US1, US13, US15 |
| 4 | Sesiones: permiso en solo lectura | `permiso-ro`, `permiso-canal` | Ver el pedido y saltar a Claude | Comando + una línea de motivo | Ir a Claude | US15 |
| 5 | Sesiones: varias esperando | `varias`, `varias-abierta`, `claude-falla` | Elegir a quién atender primero | 2 tarjetas cerradas + «Terminaron» + «Trabajando» | Responder / Revisar / Ir a Claude | US1 |
| 6 | Consumo | `consumo`, `consumo-alerta`, `consumo-sin` | Cuánto llevo de la ventana y quién consume | % estimado, barra, ranking por sesión o por agente | Elegir Por sesión / Por agente | US3, US4, US5 |
| 7 | Sesión: Qué pasó | `sesion-paso` | Retomar sin releer el chat | Línea de tiempo en oraciones con «Nuevo» marcado | Ir a Claude | US6 |
| 8 | Sesión: Agentes | `sesion-agentes` | Ver el flujo entre agentes y dónde se van los tokens | Grafo, ranking de agentes con sus causas | Abrir un agente | US9, US10 |
| 9 | Opciones | `opciones`, `opciones-activo` | Estado de las opciones y el opt-in | 4 bloques con estado y «Detalles» | Activar / Deshacer control | US2, US7, US13, US17 |
| 10 | Diálogo: activar o deshacer el control | `opciones-activar` | Consentimiento informado antes de escribir `settings.json` | 3 tildes + detalle técnico plegado | Activar y escribir en settings.json | US13 |
| 11 | Sin sesiones | `vacio` | Primer uso | Escena atenuada + mensaje | (ninguna) | US1 |
| 12 | Panel oculto | `colapsado` | Dar todo el ancho a la escena sin perder el aviso | Píldora «‹ 5 te esperan · 62 %» | Abrir el panel | US1, US3 |
| – | Diálogo de error al escribir | (solo en el libro de textos) | Explicar por qué no se escribió nada | Causa + «Tu archivo quedó exactamente igual que antes.» | Reintentar | US13 |

### 2.1 Estados de cada pantalla (vacío, cargando, error, éxito)

| Pantalla | Vacío | Cargando | Error | Éxito |
|---|---|---|---|---|
| Sesiones | «Nadie te espera» / «Todavía no hay sesiones abiertas.» | – (los datos llegan por eventos) | Banner «No pude traer Claude al frente…» | Aviso «Contestaste…» / «Aprobaste…» / «Rechazaste…» |
| Tarjeta pregunta | «No pude leer esta pregunta desde acá: mirala en Claude.» (formato desconocido) | «Conectando con Claude…» el primer segundo | «No pude mandar tu respuesta…» | «Enviando…» y sale de la lista |
| Tarjeta permiso | «Claude quiere usar una herramienta. El detalle lo ves en Claude.» (sin detalle) | «Conectando con Claude…» | «No pude mandar tu decisión: el permiso ya no está retenido. Mirá Claude.» | «Enviando…» y sale de la lista |
| Consumo | «Todavía no hay consumo en esta ventana.» | «Calculando el %…» | «No pude estimar el % con el historial disponible.» | % + barra |
| Sesión > Qué pasó | «Todavía no pasó nada en esta sesión.» | «Cargando…» | «No pude armar la línea de tiempo ahora. Se reintenta con las novedades.» | Lista |
| Sesión > Agentes | «Claude no lanzó subagentes.» | «Cargando el flujo…» | «No se pudo leer el flujo de la sesión.» | Grafo + lista |
| Opciones | – | «Cargando…» | «No pude leer el estado ahora. Se reintenta apenas vuelvas a la ventana.» | «Listo: control activado…» |

Estados del cálculo de la ventana de 5 h: el prototipo dibuja «estimado» (`consumo`, `consumo-alerta`), «sin estimación» (`consumo-sin`) y «sin actividad» (`vacio`). «Calculando», «no disponible» y «límite alcanzado» usan el mismo bloque y solo cambian la frase (§5.3 y `flows.md` F6).

## 3. Accesibilidad por pantalla

- **Estructura**: `header` (barra), `main` (escena, `role="img"` con descripción de la sesión y el piso), `aside` («Panel de Agent Office»). Las pestañas son `role="tablist"`; el contenido, `tabpanel`.
- **Filas y tarjetas**: cada fila es un `button` con etiqueta completa («Terminó: Rediseño del blog, blog-personal. Ver actividad»); la cabecera de cada tarjeta lleva `aria-expanded`. El botón «Ir a Claude ›» es un hermano, no un hijo, de la fila (no hay botones anidados).
- **Estado sin color**: el motivo siempre está en texto («Pregunta», «Permiso»); el pin lleva `?` o `!`; los pisos tienen punto (trabajando) o anillo (te espera) **y** su `aria-label` («Piso 2, Software: trabajando»).
- **Teclado**: todo lo accionable es un `button`, `input`, `summary` o `details`. El bloque del comando es `tabindex="0"` para recorrerlo. Los cuartos del 3D no son enfocables (el prototipo es un dibujo); su equivalente por teclado es la lista y el pin.
- **Anuncios**: un `aria-live="polite"` para altas y bajas de esperas y confirmaciones; `role="alert"` para «El canal con Claude no responde…» y para «Pasaste el 80 %…».
- **Movimiento**: `prefers-reduced-motion` apaga fibras, partículas y pulso del pin.

## 4. Qué se movió dónde (antes → después, elemento por elemento)

«v3» es la app actual (capturas en `ux/v3-captures/`, código en `ui/src/`). Estados: **se queda** (igual o casi), **se mueve**, **se junta** (varios elementos en uno), **se pliega** (pasa a «Detalles» o tooltip, sigue alcanzable), **se quita** (solo cuando era una repetición, con el motivo).

### 4.1 Barra superior

| # | v3 | v4 | Estado |
|---|---|---|---|
| 1 | «AGENT OFFICE» (mayúsculas, mono) | «Agent Office» con cuadradito rojo, a la izquierda de la barra | se queda |
| 2 | «SESIONES n» | No hay contador. La cantidad es la cantidad de filas del panel | se quita (repetía el contador de la columna izquierda) |
| 3 | «TRABAJANDO n» | No hay contador. Lo dicen el grupo «Trabajando» de la lista, los cuartos rojos y el punto rojo de los pisos | se quita (derivable) |
| 4 | «TE ESPERAN n» (rojo si hay) | Título de la lista: «Te esperan 5». Con el panel oculto, la píldora «‹ 5 te esperan · 62 %» | se mueve: el único lugar del número |
| 5 | «LÍMITE 5 H ~62 % (est.)» (derecha) | Pie del panel «Ventana de 5 h ~62 %» con barra; toca para ir a Consumo. Con el panel oculto, dentro de la píldora | se mueve |
| 6 | Pestaña «OPCIONES» | Botón «Opciones» en la barra superior | se mueve |
| 7 | Franja roja inferior «OPCIONES ACTIVAS: CONTROL. ESCRIBE EN SETTINGS.JSON…» + enlace «Opciones» | Chip «Control activo» (o «Control sin respuesta») en la barra; al tocarlo abre Opciones. El texto largo está en los «Detalles» del bloque | se junta |
| 8 | Pie de panel «SOLO LECTURA. SIN RED, SIN TOKENS, SIN ESCRIBIR EN ~/.CLAUDE.» (siempre visible) | Una línea al pie de Opciones, solo con el control apagado: «Solo lectura: sin red, sin tokens, sin escribir en ~/.claude.» | se mueve |

### 4.2 Columna izquierda («Oficina»)

| # | v3 | v4 | Estado |
|---|---|---|---|
| 9 | Encabezado «OFICINA · Sesiones de Claude · n» | No existe: la lista de sesiones es el panel (títulos «Te esperan», «Trabajando», «Inactivas») | se quita (repetía el contador) |
| 10 | Fila de sesión: cuadradito de estado + título + proyecto + estado | Fila del panel: título + proyecto (+ reloj si espera). El estado lo da el grupo en que está | se junta |
| 11 | Estado en texto: «trabajando» / «inactiva» / «cerrada» / «te espera 0:31 · Terminó» / « · vieja» | Grupos «Te esperan» (tarjetas) y «Terminaron» (filas con reloj), «Trabajando» (segunda línea: qué hace, «Coder · editando CheckoutForm.tsx»), «Inactivas» («Sin actividad hace 12 min»; «Cerrada» para las que Claude ya no tiene abiertas), «Vieja · sin actividad hace más de 1 h» | se mueve |
| 12 | Nombre completo al pasar el mouse si se trunca | Se mantiene (elipsis + `aria-label` completo + tooltip) | se queda |
| 13 | Lista de pisos 5–1 bajo la sesión elegida: número, nombre, «Sin agentes», «trabajando/presentes», bloques, flecha ↑↓ 3 s | Selector de pisos en la escena (esquina izquierda): número; el elegido muestra el nombre; punto rojo = trabajando, anillo = te espera; `title` «Software: 1 de 2 agentes trabajando» y «sin agentes»; la flecha ↑↓ de 3 s se mantiene como marca breve en el botón del piso destino (no está dibujada en el prototipo) | se mueve y se junta |
| 14 | Botón «MOSTRAR/OCULTAR SESIONES VIEJAS (n)» + tooltip largo | Al final de la lista: «Mostrar sesiones viejas (6)» / «Ocultar sesiones viejas»; el tooltip pasa a descripción oculta para lectores | se queda |

### 4.3 Escena (3D)

| # | v3 | v4 | Estado |
|---|---|---|---|
| 15 | Cartel «SIM STATIC1 · STATIC1 · PISO 1 / GENERAL / 1 agente / 0 / 1 trabajando/agentes» (grande) | Título de la sesión y proyecto (dos líneas, arriba a la izquierda). El nombre del piso es el del selector de pisos. «n agentes» y «w / n» pasan al `title` del piso | se junta |
| 16 | Chips «✓ TERMINÓ · SIM STATIC2 · STATIC2 · 0:31» de las otras sesiones sobre la escena | No existen: la lista del panel es el único lugar | se quita (repetía fila + reloj) |
| 17 | Marcador sobre el cuarto «! PERMISO · 0:09» / «? PREGUNTA · 0:09» | Pin cuadrado `!` / `?` sobre el agente que espera, sin texto ni reloj; es un botón que lleva a la tarjeta | se junta |
| 18 | ~14 etiquetas de cuarto en mayúsculas, todas del mismo peso, con « · trabaja» / « · espera» y «✓n» | Etiqueta fija solo en cuartos con alguien («Planner · trabajando», «Principal · te espera», «Principal · terminó»); en cualquier cuarto, al pasar el mouse. El «✓n» (agentes terminados) pasa a la etiqueta de hover como «· n terminaron» (pendiente de dibujar en el prototipo) | se pliega |
| 19 | Globos de actividad sobre las personas y tira de actividad | La actividad y el tiempo van en la etiqueta al pasar por el cuarto («Planner · planificando · 2:10») | se pliega |
| 20 | Tooltip del agente: «Coder · editando… / Activo mm:ss / Tokens N» | Actividad y tiempo: etiqueta de hover. Tokens: pantalla Sesión › Agentes (porcentaje, tokens exactos en el tooltip de la fila) | se mueve |
| 21 | Nombres: «Boss», «Stairs · General», «Other» | «Principal», «Escalera», «Otros»; los demás igual (Café, Reuniones, Baños, Impresora, Recepción, Lounge) | se queda con ajuste de nombre |
| 22 | Controles ⟲ / FIT / ⟳ | ⟲ / ⟳ / ⛶ con `aria-label` y tooltip («Girar a la izquierda», «Girar a la derecha», «Encuadrar») | se queda |
| 23 | Mensaje «No open Claude Code sessions found.» (en inglés) | «No hay sesiones abiertas» + «Abrí Claude Code en un proyecto y aparece acá.», sobre la oficina atenuada | se queda, traducido |
| 24 | Píldora «PANEL · n TE ESPERAN · ~62 % (EST.)» | «‹ 5 te esperan · 62 %» (o «Nadie te espera · 62 %»), con borde rojo si hay esperas | se queda |
| 25 | Overlay de depuración y modo `scene-only` | Sin cambios (no son UI del usuario) | se queda |

### 4.4 Panel: estructura

| # | v3 | v4 | Estado |
|---|---|---|---|
| 26 | Título «ACTIVIDAD» + «OCULTAR ›» | Sin título (las pestañas son la cabecera); botón `›` con `aria-label` «Ocultar el panel» | se queda |
| 27 | Pestañas AHORA (con contador) / CONSUMO / SESIÓN / OPCIONES | «Sesiones» y «Consumo». «Sesión» es la pantalla de detalle de cualquier fila; «Opciones» es el botón de la barra. El contador solo aparece como insignia roja en «Sesiones» cuando estás en otra pestaña o en un detalle (en «Sesiones» el título de la lista ya lo dice) | se junta |
| 28 | Aviso de confirmación (10 s) sobre «Te esperan» | Igual, arriba del panel, con ✕; con el panel oculto, debajo de la píldora | se queda |
| 29 | Banner «Abrí Claude: X te espera.» + frase + «Entendido» | Banner de una frase: «No pude traer Claude al frente. Buscalo en la barra de tareas.» (o «No encontré la ventana de Claude. Abrila desde el menú Inicio.») + «Entendido» | se queda, más corto |

### 4.5 Panel: Sesiones (antes «Ahora › Te esperan»)

| # | v3 | v4 | Estado |
|---|---|---|---|
| 30 | Encabezado «TE ESPERAN · n · m:ss» (la espera más vieja) | «Te esperan 5». El reloj de la más vieja se quita: cada fila tiene el suyo | se quita (repetía) |
| 31 | «Nadie te espera» + «Cuando una sesión necesite algo tuyo, aparece acá y como marcador en el 3D.» | «Nadie te espera» + «Te avisamos acá cuando una sesión necesite algo tuyo.» | se queda, más corto |
| 32 | Tarjeta: chip «? PREGUNTA» / «! PERMISO» / «✓ TERMINÓ», título, proyecto, reloj grande | Tarjeta (preguntas y permisos): título + proyecto + reloj; segunda línea con la palabra del motivo en rojo («Pregunta» / «Permiso»), su resumen y el botón «Responder» / «Revisar». «Terminó» es una fila común dentro del grupo «Terminaron» | se junta |
| 33 | Cuerpo de «Terminó»: «Main terminó su turno y no hay subagentes trabajando. Cuando le escribas, la sesión sale de esta lista.» | «Terminó su turno» como estado en la pantalla de la sesión; que sale de la lista al escribirle, dentro del botón (i) de «Terminaron» | se pliega |
| 34 | «Sale de esta lista cuando le escribas o a las 4 h (se cambia en config.json); después queda «inactiva».» | Botón (i) junto a «Terminaron»: «Salen de la lista cuando le escribís a la sesión o a las 4 h (se cambia en config.json). Después quedan como inactivas.» | se pliega |
| 35 | Botones «VER QUÉ PASÓ» e «IR A CLAUDE» en cada tarjeta | «Ir a Claude ›» en la fila; «Ver qué pasó» es tocar la fila (pantalla Sesión › Qué pasó) | se junta |
| 36 | Pregunta en solo lectura: pregunta + lista numerada de opciones + chip «SOLO LECTURA» + «IR A CLAUDE» + «IR A OPCIONES» / «REINTENTAR CANAL» + frase del motivo | Pregunta + opciones en lista apagada + una línea de motivo + «Ir a Claude» (principal) + «Ir a Opciones» o «Reintentar canal». El chip «Solo lectura» se quita (lo dicen la ausencia de botones de decidir y la línea del motivo) | se junta |
| 37 | 11 motivos de solo lectura de preguntas (RO_TEXT) | 4 mensajes visibles (apagado, canal caído, se venció el tiempo, no pasó por Agent Office) + «Detalles» con el motivo exacto (ver §5.6) | se pliega |
| 38 | Pregunta interactiva: leyenda «header · pregunta», «(elegí una o más)», opciones con descripción en una línea «A — descripción» | Encabezado en 12 px, pregunta en negrita, cada opción en su casilla con la descripción debajo en 12 px | se queda, reordenado |
| 39 | Botones «ENVIAR RESPUESTA» y «CONTESTAR EN CLAUDE» + párrafo largo (necesidad de elegir, «Otra», diálogo trabado, cuenta regresiva) | «Enviar respuesta» (apagado con «Elegí una opción para enviar.») + «Contestar en Claude» + «Pasa a Claude en 1:49»; el párrafo largo pasa a «Detalles» | se pliega |
| 40 | Permiso: «Pide permiso para usar **Bash**:» + «Lo pide X (subagente).» | «Claude quiere ejecutar un comando · Bash» / «Coder quiere…» (sin la palabra «subagente»: el nombre del rol ya lo es) | se junta |
| 41 | Bloques de comando, contenido, antes/después, parámetros; etiquetas; avisos de largo, recorte y caracteres invisibles | Iguales (mismos bloques y avisos, en 12 px mono); máx. 140 px de alto con scroll | se queda |
| 42 | «Hay N permisos más esperando en esta sesión: aparecen cuando decidas este.» | «Hay N más esperando en esta sesión.» | se queda, más corto |
| 43 | «APROBAR», «RECHAZAR», «DECIDIR EN CLAUDE» + párrafo «Tenés 1:50 para decidir acá y después pasa a Claude. Mientras tanto también podés decidir en Claude: gana lo primero.» | «Aprobar» y «Rechazar» a todo el ancho; «Decidir en Claude» subrayado y «Pasa a Claude en 1:49» en la fila de abajo; el párrafo largo pasa a «Detalles». Las acciones quedan fijas abajo si la tarjeta es más alta que el panel | se pliega |

### 4.6 Panel: Límite de 5 h y Consumo

| # | v3 | v4 | Estado |
|---|---|---|---|
| 44 | Módulo «LÍMITE DE 5 H» dentro de «Ahora», con número grande de tokens, % estimado, estado, barra, alerta, caché, subagentes, «¿Cómo se calcula?» y «Ver quién consume» | Se parte en dos: pie «Ventana de 5 h ~62 %» + barra (resumen, en Sesiones) y la pestaña Consumo (el detalle) | se mueve |
| 45 | Meta del módulo «SE LIBERA ~HH:MM» | Línea de la pestaña Consumo: «Se libera ~18:40» | se queda |
| 46 | Número de tokens grande (5,2 k) y «%» grande (~62 %) | El % estimado es el número grande; los tokens pasan a la línea de abajo («212 k tokens en esta ventana»). Cuando no hay estimación, los tokens son el número grande | se mueve |
| 47 | Estado en texto: «Calculando el % (leyendo el historial)…», «No se pudo estimar el %…», «Sin choques registrados para estimar el %», «Esperando actividad…», «~62 % (estimado) · se libera ~… (estimado)», «Límite alcanzado · se libera …» | «Calculando el %…», «No pude estimar el % con el historial disponible.», «Todavía no puedo estimar el %.» (+ «¿Por qué?» en Detalles), «Todavía no empezó una ventana. Empieza con tu próximo mensaje.», «de la ventana de 5 h, estimado», «Llegaste al límite. Se libera 18:40.» | se queda, en lenguaje llano |
| 48 | Barra de 20 casillas con marca del umbral y rótulo «UMBRAL 80 %» | Igual; el rótulo es «Alerta al 80 %» en la línea de abajo | se queda |
| 49 | Alerta «Alerta: pasaste el 80 %. Pausá, compactá o cerrá sesiones antes de chocar.» | «Pasaste el 80 %. Pausá, compactá o cerrá sesiones antes de chocar.» (rojo, `role="alert"`) | se queda |
| 50 | «Entrada 450 · caché escrita 0 · caché leída 45.000 · salida 225» siempre visible | En «Detalles», con los mismos términos y números («Entrada · Salida · Caché escrita · Caché leída») | se pliega |
| 51 | «0 subagentes lanzados / Arranque de subagentes · 0 tokens / modelo · tokens» siempre visible | En «Detalles» | se pliega |
| 52 | «¿Cómo se calcula?» (desplegable) + párrafo | Dentro de «Detalles» | se pliega |
| 53 | Botón «VER QUIÉN CONSUME» | No hace falta: el ranking está en la misma pestaña, debajo | se quita (ya no hay a dónde ir) |
| 54 | Módulo «QUIÉN CONSUME EN ESTA VENTANA · n tokens» + total repetido + secciones «SESIONES» / «AGENTES» una debajo de la otra | Dos segmentos «Por sesión» / «Por agente» (se ve uno a la vez) | se junta |
| 55 | Fila: «01», nombre («Coder · Sesión 2 · shared»), barra, «130 tokens · 36,4 %» | Nombre (y la sesión en gris si es por agente), barra y «36 %»; los tokens exactos en el tooltip de la fila. Se quita el «01» (el orden ya es el ranking) y la decimal | se pliega |
| 56 | «(cerrada)» al final del nombre | Se conserva como «· cerrada» en gris | se queda |
| 57 | «+2 sesiones», «+4 agentes»; vacío «Todavía no hay consumo para mostrar en esta ventana.» | «+2 sesiones más», «+4 agentes más»; «Todavía no hay consumo en esta ventana.» | se queda |

### 4.7 Panel: Sesión (detalle)

| # | v3 | v4 | Estado |
|---|---|---|---|
| 58 | Pestaña «SESIÓN» con título y proyecto | Pantalla «‹ Sesiones» con título (20 px), proyecto, estado en una línea y «Ir a Claude» | se mueve |
| 59 | Módulo «QUÉ PASÓ · n eventos» | Segmento «Qué pasó» (la cantidad de eventos se quita) | se junta |
| 60 | Aviso «Historia parcial: desde HH:MM. El transcript es más grande…» | «Historia parcial: desde 14:02. Lo anterior no se muestra.» | se queda, más corto |
| 61 | Referencia de «Nuevo» («Nuevo = desde la última vez que miraste la app (HH:MM)», y las dos variantes «sin registro») | Línea divisoria roja dentro de la lista: «Arriba, lo nuevo desde tu última visita (14:30)»; las variantes sin referencia («Nuevo» marca todo lo que hay…) van en «Sobre esta lista» | se pliega |
| 62 | Evento: hora, tipo (LANZÓ / INFORME / ARCHIVO / COMANDO / ERROR / LÍMITE / COMPACTÓ), agente, resumen, chip «NUEVO» | Una línea en oración: hora + «**Coder** editó ui/src/panel.ts». El tipo está en el verbo; «Error» y «Límite» llevan la palabra en rojo y marca en el borde. El chip «Nuevo» se reemplaza por la línea divisoria | se junta |
| 63 | «Se arma en vivo desde los transcripts. Nada de esto se guarda en disco.» | Dentro de «Sobre esta lista» (Detalles) | se pliega |
| 64 | Módulo «FLUJO»: «Mensajes entre agentes: ~7,26 tokens, 1,68 % de los tokens de la sesión» | Dentro de «Detalles» de Agentes | se pliega |
| 65 | Grafo (letra de 9 px) + árbol de texto (→ Architect · lanzamiento · ~2,26 tokens) + lista de eventos (Informe · Architect → Main · ~5 tokens) | Grafo con letra de 12 px y leyenda («lanzó», «informó», «pendiente»); el árbol de texto se quita porque repetía el grafo; los tamaños de cada lanzamiento e informe pasan a una lista en «Detalles» («Lanzamiento · Claude → Coder · ~2,6 k tokens», «Informe · Planner → Claude · ~0,4 k tokens», «… · pendiente») | se junta y se pliega |
| 66 | «Main no lanzó subagentes» / avisos de truncado («Se muestran 200 de n eventos») | «Claude no lanzó subagentes.» / se mantienen los avisos de truncado en «Detalles» | se queda |
| 67 | Módulo «CONSUMO DE LA SESIÓN» (subagentes lanzados, arranque, por modelo) | En «Detalles» de Agentes | se pliega |
| 68 | Módulo «CAUSAS POR AGENTE» con una tarjeta por agente: total, modelos, 5 causas con barra y tokens, hasta 10 reescrituras | «Quién gastó más tokens»: fila por agente (barra y %); tocar abre «En qué se fue» con las causas en palabras simples y su barra. Las pausas y reescrituras se resumen en una línea («Pausa de 18 min a las 14:22…»); «Informe devuelto…» está en la lista de mensajes | se junta y se pliega |
| 69 | Nombres de las causas: «Arranque», «Reescritura de caché tras pausa», «Crecimiento del contexto», «Caché leída ponderada», «Salida» | «Al arrancar», «Volver a cargar tras una pausa», «Contexto que fue creciendo», «Contexto releído», «Lo que escribió» con el nombre técnico en el tooltip | se mueve (el término técnico queda a un mouseover) |

### 4.8 Panel: Opciones y diálogos

| # | v3 | v4 | Estado |
|---|---|---|---|
| 70 | Párrafo de introducción («Por defecto Agent Office no escribe nada…») | El mismo mensaje como línea de pie «Solo lectura: sin red, sin tokens, sin escribir en ~/.claude.» y en el bloque del control | se pliega |
| 71 | Tarjeta «CONTROL DESDE AGENT OFFICE» con etiqueta APAGADO / ACTIVO / SIN RESPUESTA, lista «Responder preguntas: disponible / Aprobar…: disponible», «Contestás en Claude.», «ACTIVAR CONTROL…» | Bloque «Responder desde Agent Office» con chip «Apagado» / «Activo» / «Sin respuesta», una frase, «Activar control…»; la lista «disponible» se resume en la frase y en «Detalles» | se junta |
| 72 | Con el control activo: ruta de `settings.json`, canal local, «Canal: funcionando. Si no contestás en 120 s…», hook y backup, aviso de hook ausente, «DESHACER CONTROL…», «REINTENTAR CANAL», nota de la última operación | Frase corta + nota «Listo: control activado…» + «Deshacer control…» / «Reintentar canal»; ruta, canal, tiempo, hook y backup en «Detalles»; el aviso «El ejecutable del hook ya no existe…» se queda visible como alerta | se pliega |
| 73 | Tarjeta «AVISOS DE WINDOWS · SOLO INFORMA»: 4 renglones «Permiso: prendido», «Pregunta: apagado (Claude ya avisa)»…, párrafo largo, nota de «no entregó» | Bloque con los 4 renglones en dos columnas («Permiso — Sí»); el párrafo largo en «Detalles»; la nota «Windows no entregó el último aviso (revisá Configuración › Sistema › Notificaciones). Igual lo ves en «Te esperan»» se queda visible cuando ocurre | se pliega |
| 74 | Tarjeta «REGISTRO DE USO (PARA MEDIR SI TE SIRVE)» con estado, descripción larga, referencia, «desde», archivo, últimas marcas | Bloque «Registro de uso» + chip «Prendido» + una frase; todo lo demás (qué guarda, archivo, desde cuándo, últimas marcas) en «Detalles» | se pliega |
| 75 | Tarjeta «GRÁFICOS · SOLO INFORMA» | Bloque «Animación» con una línea («En reposo: activa, hasta 24 fps.») y el párrafo en «Detalles» | se pliega |
| 76 | Diálogo «ACTIVAR EL CONTROL…»: ≈ 415 palabras visibles de entrada (conteo de las cadenas de `optin-dialog.ts`), 6 definiciones y 4 tildes | 67 palabras visibles: una frase, 3 tildes, «Ver el detalle técnico» (con el contenido completo: qué se escribe, archivo y backup, canal local, cómo funciona, cómo deshacer) y dos botones | se pliega |
| 77 | Diálogo «DESHACER EL CONTROL» (4 variantes de texto) | Mismo contenido; el texto de la variante que corresponde + la frase de efectos | se queda |
| 78 | Diálogo «NO ESCRIBÍ NADA» (4 causas, «Reintentar») | Igual | se queda |

### 4.9 Fuera de la interfaz (sin cambios)

| # | v3 | v4 |
|---|---|---|
| 79 | Notificaciones de Windows (permiso, pregunta, terminó, límite) | Sin cambios; los textos de la app de Windows no se tocan |
| 80 | Anuncios para lectores de pantalla («X te espera · Pregunta», «X ya no te espera») | Sin cambios |
| 81 | Reloj de espera (1 Hz, sin redibujar el 3D) | Sin cambios |

## 5. Libro de textos

Todos en rioplatense (voseo: «tocá», «escribile», «elegí», «contestá», «decidí», «abrí», «buscalo», «recorrelo»). Tuteo solo donde la forma es igual en voseo («Te avisamos»). Sentence case siempre; sin signos de exclamación; los errores dicen qué pasó y qué hacer.

### 5.1 Reglas de estilo

1. Verbos en imperativo con voseo: «Contestá», «Decidí», «Elegí», «Abrí», «Buscalo».
2. «Claude» es el agente principal. Los subagentes se llaman por su rol («Coder», «Planner», «Explorer»…).
3. Nada de «Main», «hook», «caché» ni «transcript» en la vista principal; solo en «Detalles».
4. Números: espacio fino antes de «%» («62 %»), «k» para miles en los resúmenes («212 k»), punto de miles en los desgloses («1.240.000»), coma decimal («7,3 k»).
5. Una frase por línea; si hace falta una segunda, va en «Detalles».

### 5.2 Mensajes de solo lectura (cuatro visibles, motivo exacto en «Detalles»)

Mapeo de los 11 motivos de preguntas y 12 de permisos de v3 (`RO_TEXT`, `RO_PERM_TEXT` en `ui/src/control.ts`):

| Mensaje visible (v4) | Motivos de v3 que cubre | Línea de «Detalles» |
|---|---|---|
| Para contestar/decidir desde acá, activá el control en Opciones. + «Ir a Claude» «Ir a Opciones» | `off` | «Agent Office no está habilitado para contestar/decidir. Se activa en Opciones.» |
| El canal con Claude no responde. Contestá/Decidí en Claude: tu sesión no queda trabada. + «Ir a Claude» «Reintentar canal» | `down` | «El canal local con Claude no responde: las preguntas y permisos se ven en solo lectura hasta que vuelva.» |
| Se venció el tiempo: contestá/decidí en Claude. + «Ir a Claude» | `timeout` | «El hook se liberó y Claude te muestra su propio diálogo (se cambia en config.json, entre 15 y 600 s).» |
| Esta no pasó por Agent Office. Contestala/Decidí en Claude. + «Ir a Claude» | `before`, `closed`, `released`, `nohook`, `retried`, `gone`, `format`, `toolong`, `plan` | Una línea por motivo: «Llegó antes de activar el control.» · «Llegó con Agent Office cerrado.» · «La mandaste a Claude sin decidir.» · «La sesión puede haber arrancado antes de activar el control.» · «El canal volvió: esta ya quedó en Claude. La próxima se contesta acá.» · «Claude ya no espera la respuesta acá.» · «Tiene un formato que no puedo contestar desde acá.» · «Es demasiado largo para mostrártelo entero acá.» · «Aprobar un plan se hace en Claude: tiene más opciones que aprobar o rechazar.» |
| Conectando con Claude… (solo el primer segundo) | `pending` | – |

Nota: en el prototipo están dibujados `off` y `down`; los otros tres mensajes usan el mismo componente y solo cambian el texto de la línea.

### 5.3 Confirmaciones y errores de acción

| Situación | Texto |
|---|---|
| Respuesta enviada | Contestaste «En el servidor» en Arreglar el checkout. Claude sigue con tu respuesta. (varias preguntas: «Contestaste «A», «B» y «C»…») |
| Permiso aprobado (comando) | Aprobaste el comando en Migrar la base. Se ejecuta ahora. |
| Permiso aprobado (otra herramienta) | Aprobaste Edit en Migrar la base. |
| Permiso rechazado | Rechazaste el comando en Migrar la base. Claude lo ve como rechazado. (subagente: «Coder lo ve como rechazado.») |
| Liberada a Claude | Pasó a Claude: ahí ves su diálogo. |
| Falla al mandar respuesta | No pude mandar tu respuesta: ya no está pendiente. Mirala en Claude. |
| Falla al mandar decisión | No pude mandar tu decisión: el permiso ya no está retenido. Mirá Claude. |
| «Ir a Claude» ok (prototipo) | Traje Claude al frente: Rediseño del blog. (Simulado: en la app real se enfoca la ventana.) |
| «Ir a Claude» falla | No pude traer Claude al frente. Buscalo en la barra de tareas. · No encontré la ventana de Claude. Abrila desde el menú Inicio. |
| Canal vuelve | El canal volvió. La próxima se contesta acá. |
| Control activado | Listo: control activado. Desde la próxima pregunta o permiso podés contestar acá. |
| Control deshecho | Restauré settings.json exacto desde el backup de esta opción. El backup queda donde está. · Restauré settings.json con los bytes del backup: sacando los hooks de Agent Office quedaba igual. El backup queda donde está. · Quité solo lo que había agregado Agent Office y conservé tus cambios. No restauré el archivo entero. · Ya no estaban los hooks de Agent Office en settings.json: no escribí nada y dejé el control apagado. |

### 5.4 Diálogos (textos completos)

**Activar el control desde Agent Office**
- Vas a poder contestar preguntas y decidir permisos de Claude y sus subagentes sin cambiar de ventana.
- ✓ Escribe dos hooks en tu settings.json, con backup.
- ✓ No gasta tokens y no sale a internet: el canal es solo de esta PC.
- ✓ Lo deshacés cuando quieras desde Opciones.
- Ver el detalle técnico: «Qué se escribe» (el fragmento JSON y «Dos hooks de tipo command (nunca prompt ni agent, así que nunca gastan tokens). Tus hooks quedan intactos.»; si ya hay hooks propios: «Ya tenés un grupo para estos eventos (PreToolUse › AskUserQuestion): quedan intactos.»), «Archivo y backup», «Canal local», «Cómo funciona», «Cómo deshacer» (los textos de v3 sin cambios de fondo, en 12 px).
- Si cancelás, no cambio nada.
- [Cancelar] (foco inicial) [Activar y escribir en settings.json]

**Deshacer el control**
- Una de las cuatro frases de la variante («Voy a restaurar settings.json exacto desde el backup de esta opción. Tu archivo vuelve a como estaba antes de activar.», etc.).
- Dejan de lanzarse procesos de hook. Lo que esté pendiente se contesta en Claude. El backup queda donde está.
- [Cancelar] (foco inicial) [Deshacer]

**No escribí nada** (error al activar o deshacer)
- Causas: «**settings.json tiene un error de formato** (línea L, columna C). Por eso no lo toqué.» / «**Otro programa tiene abierto settings.json** y no me deja escribir.» / «**La clave «hooks» de settings.json no es un objeto.** Por eso no lo toqué.» (y variantes de forma) / «**No pude escribir en settings.json** (causa).»
- Arreglo: «Corregilo (o restauralo desde tu último backup) y volvé a intentar.» / «Cerrá ese programa y volvé a intentar.» / «Si hace falta, quitá a mano los grupos de hooks que usan --ao-control-hook y volvé a intentar.» / «Revisá que el archivo y su carpeta se puedan escribir y volvé a intentar.»
- «Tu archivo quedó exactamente igual que antes y no se creó ningún backup.» (al activar) · «Tu archivo quedó exactamente igual que antes.» (al deshacer)
- [Cerrar] [Reintentar]

### 5.5 Textos que quedan igual que en v3

«Responder preguntas»/«Aprobar o rechazar permisos» como capacidades; los textos de las notificaciones de Windows; el aviso de caracteres invisibles («Hay N caracteres invisibles o de control en el texto: los muestro como ⟨U+XXXX⟩ para que veas lo que se ejecuta.», abreviado a «Hay N caracteres invisibles: los muestro como ⟨U+XXXX⟩.»).

### 5.6 Volcado de cadenas del prototipo (generado)

Lista automática de todo el texto que renderiza `prototype.html` en cada estado (con «Detalles» abiertos), más `aria-label` y `title`. Se agrupa por el primer estado donde aparece cada cadena; los relojes y números sueltos se omiten. No incluye los avisos de acción del §5.3 que se generan al interactuar (están arriba).

**Nadie espera** (`idle`)

- Agent Office
- Control activo
- Opciones
- Principal
- Café
- Planner · trabajando
- Baños
- Reuniones
- Explorer · trabajando
- Escalera
- General
- Otros
- Lounge
- Impresora
- Recepción
- Rediseño legibilidad
- agent-office
- Game
- Content
- Product
- Software
- ⟲
- ⟳
- ⛶
- Sesiones
- Consumo
- Nadie te espera
- Te avisamos acá cuando una sesión necesite algo tuyo.
- Trabajando
- Planner y Explorer trabajando
- Arreglar el checkout
- tienda-web
- Coder · editando CheckoutForm.tsx
- Inactivas
- Script de backups
- scripts
- Sin actividad hace 12 min
- Mostrar sesiones viejas (6)
- Viejas son las que llevan más de 1 hora sin actividad o que Claude ya no tiene abiertas. Las que esperan una pregunta o un permiso nunca se ocultan.
- Ventana de 5 h
- [aria-label] Control activo. Ir a Opciones
- [aria-label] Oficina en 3D
- [aria-label] Oficina de Rediseño legibilidad, piso 1
- [aria-label] Pisos
- [aria-label] Piso 5, Game: sin actividad
- [aria-label] Piso 4, Content: sin actividad
- [aria-label] Piso 3, Product: sin actividad
- [aria-label] Piso 2, Software: trabajando
- [aria-label] Piso 1, General: trabajando
- [aria-label] Girar a la izquierda
- [aria-label] Girar a la derecha
- [aria-label] Encuadrar
- [aria-label] Panel de Agent Office
- [aria-label] Secciones
- [aria-label] Ocultar el panel
- [aria-label] Rediseño legibilidad, agent-office. Planner y Explorer trabajando. Ver actividad
- [aria-label] Arreglar el checkout, tienda-web. Coder · editando CheckoutForm.tsx. Ver actividad
- [aria-label] Script de backups, scripts. Sin actividad hace 12 min. Ver actividad
- [aria-label] Ventana de 5 horas: ~62 %. Ver el consumo
- [aria-label] Ventana de 5 horas, 62 % estimado
- [title] Game: sin agentes
- [title] Content: sin agentes
- [title] Product: sin agentes
- [title] Software: 1 de 2 agentes trabajando
- [title] General: 2 de 2 agentes trabajando
- [title] Girar a la izquierda
- [title] Girar a la derecha
- [title] Encuadrar
- [title] Ocultar el panel

**Una pregunta** (`pregunta`)

- Principal · te espera
- Planner
- Explorer
- Te esperan
- Pregunta
- Carrito
- ¿Dónde guardamos el carrito durante el checkout?
- En el servidor
- Más seguro, pide iniciar sesión
- En el navegador
- Sin login, se pierde al limpiar datos
- No guardarlo
- Elegí una opción para enviar.
- Enviar respuesta
- Contestar en Claude
- Pasa a Claude en
- Detalles
- Si ninguna opción sirve, contestá «Otra» en Claude. Mientras no contestes, el diálogo de Claude queda trabado; pasado el tiempo se libera y Claude pregunta él. «Contestar en Claude» lo libera ya.
- El tiempo se cambia con controlTimeoutSeconds en config.json (entre 15 y 600 s).
- Ver actividad ›
- [aria-label] Oficina de Arreglar el checkout, piso 1
- [aria-label] Arreglar el checkout te espera: pregunta. Ir a la tarjeta
- [aria-label] Piso 2, Software: sin actividad
- [aria-label] Piso 1, General: te espera
- [aria-label] ¿Dónde guardamos el carrito durante el checkout?
- [title] Pregunta
- [title] Software: sin agentes
- [title] General: sin agentes

**Un permiso** (`permiso`)

- Migrar la base
- api-pagos
- Permiso
- Claude quiere ejecutar un comando
- · Bash
- npx prisma migrate deploy --schema ./prisma/schema.prisma
- Aplica las migraciones pendientes en la base de staging.
- Aprobar
- Rechazar
- Decidir en Claude
- Tenés 2 min para decidir acá y después pasa a Claude. Mientras tanto también podés decidir en Claude: gana lo primero. «Decidir en Claude» lo libera ya.
- [aria-label] Oficina de Migrar la base, piso 1
- [aria-label] Migrar la base te espera: permiso. Ir a la tarjeta
- [aria-label] Comando completo
- [title] Permiso

**Permiso en solo lectura** (`permiso-ro`)

- Para decidir desde acá, activá el control en Opciones.
- Ir a Claude
- Ir a Opciones
- Agent Office no está habilitado para decidir. Se activa en Opciones.

**Permiso con canal caído** (`permiso-canal`)

- Control sin respuesta
- El canal con Claude no responde. Decidí en Claude: tu sesión no queda trabada.
- Reintentar canal
- El canal local con Claude no responde: las preguntas y permisos se ven en solo lectura hasta que vuelva.
- [aria-label] Control sin respuesta. Ir a Opciones

**Varias esperando** (`varias`)

- Responder
- Coder quiere ejecutar un comando
- Revisar
- Terminaron
- Rediseño del blog
- blog-personal
- Ir a Claude ›
- Landing de verano
- Tests del scheduler
- [aria-label] Cuánto tiempo quedan en esta lista
- [aria-label] Terminó: Rediseño del blog, blog-personal. Ver actividad
- [aria-label] Ir a Claude: Rediseño del blog
- [aria-label] Terminó: Landing de verano, tienda-web. Ver actividad
- [aria-label] Ir a Claude: Landing de verano
- [aria-label] Terminó: Tests del scheduler, agent-office. Ver actividad
- [aria-label] Ir a Claude: Tests del scheduler
- [title] Cuánto tiempo quedan en esta lista

**Ir a Claude falla** (`claude-falla`)

- No pude traer Claude al frente. Buscalo en la barra de tareas.
- Entendido

**Consumo** (`consumo`)

- de la ventana de 5 h, estimado
- 212 k tokens en esta ventana
- Alerta al 80 %
- Se libera ~18:40
- Por sesión
- Por agente
- +2 sesiones más
- Cómo se calcula: el techo es la mediana de lo consumido antes de cada rechazo en las ventanas registradas. Cuenta la entrada, la caché escrita, la salida y el 10 % de la caché leída. Lo que gastás en claude.ai u otros dispositivos queda fuera.
- Entrada 18.400 · Salida 9.200 · Caché escrita 61.000 · Caché leída 1.240.000
- 8 subagentes lanzados · Arranque de subagentes 41.000 tokens · modelo sonnet 212.000 tokens
- [aria-label] Quién consume
- [aria-label] Quién consume en esta ventana
- [title] 76,3 k tokens
- [title] 50,9 k tokens
- [title] 29,7 k tokens
- [title] 19,1 k tokens
- [title] 12,7 k tokens

**Consumo con alerta** (`consumo-alerta`)

- 291 k tokens en esta ventana
- Pasaste el 80 %. Pausá, compactá o cerrá sesiones antes de chocar.
- [aria-label] Ventana de 5 horas, 86 % estimado
- [title] 104,8 k tokens
- [title] 69,8 k tokens
- [title] 40,7 k tokens
- [title] 26,2 k tokens
- [title] 17,5 k tokens

**Consumo sin estimación** (`consumo-sin`)

- tokens en esta ventana de 5 h
- Todavía no puedo estimar el %.
- ¿Por qué?
- El % se estima con los choques anteriores contra el límite y todavía no hay ninguno registrado. «Te esperan» y la escena funcionan igual.
- El % se estima con las ventanas anteriores que terminaron en un rechazo.
- [title] 1,9 k tokens
- [title] 1,2 k tokens
- [title] 728 tokens
- [title] 468 tokens
- [title] 312 tokens

**Sesión: Qué pasó** (`sesion-paso`)

- ‹ Sesiones
- Qué pasó
- Agentes
- Coder
- editó ui/src/panel.ts
- corrió npm test
- Error
- npm test falló: 2 pruebas en panel.test.ts
- · Coder
- le devolvió a Claude el mapa de componentes
- Claude
- lanzó a Coder
- lanzó a Explorer
- Arriba, lo nuevo desde tu última visita (14:30)
- le devolvió a Claude el plan en 4 pasos
- lanzó a Planner
- compactó la conversación
- Límite
- Chocaste con el límite de 5 h. Se liberó 14:10
- · Claude
- Sobre esta lista
- «Nuevo» marca lo que pasó desde la última vez que miraste la app (14:30). Se arma en vivo desde los transcripts: nada de esto se guarda en disco.
- [aria-label] Vista de la sesión
- [aria-label] Qué pasó, de lo más nuevo a lo más viejo

**Sesión: Agentes** (`sesion-agentes`)

- Tester
- ── lanzó
- ╌╌ informó
- ╌╌ pendiente
- Quién gastó más tokens
- ▾ Coder
- En qué se fue (182 k tokens)
- Al arrancar
- Contexto que fue creciendo
- Volver a cargar tras una pausa
- Contexto releído
- Lo que escribió
- Pausa de 18 min a las 14:22: al volver reescribió 31 k de caché.
- ▸ Claude
- ▸ Explorer
- ▸ Planner
- ▸ Tester
- Los mensajes entre agentes pesan ~7,3 k tokens, el 2 % de los de la sesión.
- Lanzamiento · Claude → Planner · ~1,2 k tokens
- Lanzamiento · Claude → Explorer · ~1,1 k tokens
- Lanzamiento · Claude → Coder · ~2,6 k tokens
- Lanzamiento · Coder → Tester · ~0,9 k tokens
- Informe · Planner → Claude · ~0,4 k tokens
- Informe · Explorer → Claude · ~0,9 k tokens
- Informe · Tester → Coder · pendiente
- 4 subagentes lanzados · Arranque de subagentes 28.000 tokens · modelo sonnet 357.000 tokens
- Pasando el mouse por una causa ves su nombre técnico (por ejemplo, «caché leída ponderada»).
- [aria-label] Claude lanzó a Planner, Explorer y Coder. Coder lanzó a Tester y espera su informe.
- [title] 182 k tokens
- [title] Caché reescrita tras una pausa de 18 min a las 14:22
- [title] Caché leída ponderada
- [title] 64 k tokens
- [title] 50 k tokens
- [title] 32 k tokens
- [title] 29 k tokens

**Opciones** (`opciones`)

- ‹ Volver
- Responder desde Agent Office
- Apagado
- Contestá preguntas y aprobá permisos sin cambiar de ventana. Hoy contestás en Claude.
- Activar control…
- Responder preguntas y aprobar o rechazar permisos de Claude y sus subagentes.
- Si no contestás en 120 s, el hook se libera y Claude pregunta él (controlTimeoutSeconds en config.json, entre 15 y 600 s). Con Agent Office cerrado, Claude pregunta como siempre.
- Avisos de Windows
- Solo informa
- Sí
- No (Claude ya avisa)
- Terminó
- Límite de 5 h
- Sí, al 80 %
- Los avisos solo muestran el título de la sesión y el motivo, nunca preguntas, rutas ni comandos. Windows puede guardarlos en su centro de notificaciones.
- Avisan siempre que la ventana no tenga el foco (minimizada, visible al costado o tapada); con el foco alcanza con el panel. Si cerrás la app, no avisa.
- Se cambian en config.json.
- Registro de uso
- Prendido
- Anota hora y tipo de aviso, nunca textos, rutas ni comandos. Pesa 2 MB como máximo.
- Guarda hora, tipo e id de sesión: cuándo te avisó, cuándo tocaste un aviso, cuándo perdió o recuperó el foco la ventana y tus acciones.
- Archivo:
- %LOCALAPPDATA%\agent-office\usage.log
- . Se apaga con
- usageLog: false
- en config.json.
- Hay marcas desde el 08/12/2026 09:14. Referencia de «nuevo»: tu última visita, a las 14:30:12.
- Ver las últimas marcas
- 14:30:12 · foco 14:31:40 · aviso de Pregunta · s-4f2a 14:31:52 · tarjeta · s-4f2a 14:32:05 · respuesta · s-4f2a
- Animación
- En reposo: activa, hasta 24 fps.
- La vida en reposo (personas tecleando, pantallas, luces) solo corre con la ventana visible; minimizada no dibuja nada. Las caminatas de traspaso y la cámara siguen a 60 fps. Con ambientFps: 0 vuelve al modo de bajo consumo.
- Solo lectura: sin red, sin tokens, sin escribir en ~/.claude.

**Diálogo de activación** (`opciones-activar`)

- Activar el control desde Agent Office
- Vas a poder contestar preguntas y decidir permisos de Claude y sus subagentes sin cambiar de ventana.
- Escribe dos hooks en tu settings.json, con backup.
- No gasta tokens y no sale a internet: el canal es solo de esta PC.
- Lo deshacés cuando quieras desde Opciones.
- Ver el detalle técnico
- Qué se escribe
- { "hooks": { "PreToolUse": [{ "matcher": "AskUserQuestion", … }], "PermissionRequest": [{ "matcher": "*", … }] } }
- Dos hooks de tipo command (nunca prompt ni agent, así que nunca gastan tokens). Tus hooks quedan intactos.
- Archivo y backup
- C:\Users\vos\.claude\settings.json
- . Backup exacto justo antes de escribir en
- …\settings.json.agent-office-control.bak
- Canal local
- Solo en esta PC (127.0.0.1). El puerto se anota en un archivo solo mientras el control está activo y Agent Office abierto.
- Cómo funciona
- El hook espera tu decisión hasta 120 s. Una pregunta deja trabado el diálogo de Claude mientras tanto; un permiso no: si lo decidís allá, gana lo primero. Pasado el tiempo, o con Agent Office cerrado, Claude pregunta como siempre. «Otra» se contesta en Claude. Cada pregunta o permiso lanza un proceso corto de Windows. En sesiones ya abiertas puede hacer falta abrir una nueva.
- Cómo deshacer
- Opciones › Deshacer control. Saca solo estos hooks. Al desinstalar Agent Office también se deshace.
- Si cancelás, no cambio nada.
- Cancelar
- Activar y escribir en settings.json

**Opciones con control activo** (`opciones-activo`)

- Activo
- Contestás preguntas y decidís permisos acá, sin cambiar de ventana.
- Listo: control activado. Desde la próxima pregunta o permiso podés contestar acá.
- Deshacer control…
- Hooks en
- y un canal local solo en esta PC (127.0.0.1). Backup propio en

**Sin sesiones** (`vacio`)

- No hay sesiones abiertas
- Abrí Claude Code en un proyecto y aparece acá.
- Todavía no hay sesiones abiertas.
- sin uso
- [aria-label] Oficina vacía
- [aria-label] Ventana de 5 horas: sin uso. Ver el consumo

**Panel oculto** (`colapsado`)

- 5 te esperan · 62 %
- [aria-label] Abrir el panel. 5 te esperan · 62 %

