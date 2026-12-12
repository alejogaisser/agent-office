# Agent Office v4 (legibilidad): flujos

Propuesta de rediseño de la interfaz para que se entienda de un vistazo. No toca código de la app: es un prototipo (`prototype.html`) más estos documentos. Identidad v3 intacta (ADR 0018): fondo `#0a0a0a`, un solo acento rojo oscuro (`#c42b2b` relleno y bordes, `#e04848` texto), bordes de 1 px, esquinas rectas, oficina wireframe con cuartos rojos mientras trabajan y fibras de partículas.

Qué cambia: la **jerarquía**, no el estilo. v3 copió la densidad de los tableros de referencia; v4 se queda con su calidad y su paleta y cambia la densidad por una pregunta por pantalla.

Documentos hermanos: `screens.md` (pantallas, tabla antes→después de cada elemento de v3, libro de textos), `critique.md` (autocrítica y preguntas abiertas), `shots/` (capturas), `prototype.html` (para hacer clic).

## 1. Principios que ordenan todo

1. **Cada dato vive en un solo lugar.** El reloj de «Terminó · 0:31» de una sesión aparece una vez (su fila). El número «Te esperan» aparece una vez (el título de la lista). Nada flota sobre el 3D repitiendo lo del panel.
2. **El panel principal responde una pregunta: quién me espera y qué hago.** Una fila por sesión, una acción por fila. El detalle se abre en la misma fila o en una pantalla de detalle.
3. **El 3D es el héroe.** Se le sacó la columna izquierda entera y el cartel gigante. Etiquetas solo en cuartos con alguien (y en cualquier cuarto al pasar el mouse). Un único marcador por espera: un pin `?` o `!` sin texto.
4. **Lo explicativo y lo técnico, atrás de «Detalles» o de un tooltip.** Nada de párrafos de ayuda ni de «caché escrita 0» en la vista principal.
5. **Tres tamaños, dos pesos.** 12 / 14 / 20 px (más 36 px solo para el número grande de Consumo), peso 400 y 600, sentence case, sans del sistema para texto y mono solo para reloj, números y comandos.
6. **Lenguaje llano en rioplatense.** Se acabó «Main» (ahora «Claude», o el rol del subagente: «Coder», «Planner»…) y la jerga de caché en la vista principal.

## 2. Modelo de pantalla

```
1200x760
+----------------------------------------------------------------------------------+
| ■ Agent Office                                     [Control activo]   Opciones    |  40 px
+-------------------------------------------------------------+--------------------+
| Arreglar el checkout                                        | Sesiones | Consumo ›|  48 px
| tienda-web                                                  +--------------------+
| [5]                                                         | Te esperan  5      |
| [4]            (oficina wireframe, héroe)                   | ┌ Arreglar…  2:14 ┐ |
| [3]               ? Principal · te espera                   | └ Pregunta · …  [Responder]
| [2]                                                         | ┌ Migrar…     1:05 ┐ |
| [1 General]                                                 | └ Permiso · …   [Revisar]
|                                          [⟲][⟳][⛶]          | Terminaron (i)     |
|                                                             |  Rediseño…  0:31  Ir a Claude ›
|                                                             | Trabajando …       |
|                                                             +--------------------+
|                                                             | Ventana de 5 h ~62 %|
|                                                             | ▮▮▮▮▮▮▮▮▮▮▮▯▯▯▯▯▯▯ |
+-------------------------------------------------------------+--------------------+

900x600, panel oculto                       900x600, panel abierto (300 px)
+---------------------------------+         +------------------------+-------------+
| ■ Agent Office   [Control] Opc. |         | (escena más chica)     | panel 300px |
| Arreglar…           [‹ 5 te esperan · 62 %] |  [1 General][5][4]…  |             |
| (escena a todo el ancho)        |         +------------------------+-------------+
| [5][4][3][2][1 General]  [⟲][⟳][⛶]|
+---------------------------------+
```

- **Barra superior** (40 px): marca, chip «Control activo» (solo si el control está prendido) y «Opciones».
- **Escena**: título de la sesión elegida arriba a la izquierda (dos líneas), selector de pisos (números; el elegido muestra su nombre; punto rojo = trabajando, anillo rojo = te espera), controles de vista abajo a la derecha. En ≤ 980 px de ancho el selector de pisos pasa a una fila abajo a la izquierda para no tapar el edificio.
- **Panel derecho** (300–380 px, `clamp(300px, 30vw, 380px)`): pestañas «Sesiones» y «Consumo»; el pie «Ventana de 5 h» es el resumen y entra a Consumo. «Sesión» (detalle) y «Opciones» son pantallas del mismo panel con «‹ Sesiones» / «‹ Volver».
- **Panel oculto**: botón `›` de la cabecera. En la escena queda una píldora «‹ 5 te esperan · 62 %» que lo vuelve a abrir. Los avisos de confirmación bajan debajo de la píldora.
- La columna izquierda de v3 (sesiones y pisos mezclados) desaparece: las sesiones son las filas del panel y los pisos son parte de la escena.

## 3. Mapa de navegación

```
Sesiones (lista) ──fila Terminaron/Trabajando/Inactiva──► Sesión: Qué pasó | Agentes ──‹ Sesiones──► lista
   │  └─tarjeta Pregunta/Permiso (se abre en el lugar) ──Ver actividad ›──► Sesión
   └─pie «Ventana de 5 h» ──► Consumo: Por sesión | Por agente
Barra superior «Opciones» ──► Opciones ──Activar/Deshacer control──► diálogo
Escena: pin ?/! ──► tarjeta en la lista · piso N ──► cambia el piso mostrado · cuarto (mouse) ──► etiqueta con la actividad
```

Atajos del prototipo: `Esc` vuelve de Opciones/Sesión a la lista; las pestañas y segmentos se mueven con ← →.

## 4. Flujos

Cada flujo trae el camino feliz y los de error o borde. El ID de estado es el enlace del prototipo (`prototype.html#screen=<id>`; agregá `&clean=1` para ocultar el conmutador de estados).

### F1. Saber quién me espera y por qué  (`idle`, `pregunta`, `permiso`, `varias`)
1. Abro la app. Arriba de la lista del panel leo el título: «Te esperan 5» o «Nadie te espera».
2. Debajo, una fila por sesión que espera, las preguntas y permisos primero (la más vieja arriba), después «Terminaron». Cada fila trae su motivo, su reloj y una sola acción.
3. En la escena, la sesión elegida muestra un pin `?` o `!` sobre el agente que espera y la etiqueta «Principal · te espera».
4. Borde: nadie espera → «Nadie te espera» + «Te avisamos acá cuando una sesión necesite algo tuyo.» y debajo «Trabajando» e «Inactivas» (`idle`).
5. Borde: no hay sesiones → la escena queda atenuada con «No hay sesiones abiertas» y el panel dice «Todavía no hay sesiones abiertas.» (`vacio`).
6. Borde: sesiones viejas → quedan atrás de «Mostrar sesiones viejas (6)»; las que esperan nunca se ocultan.

### F2. Contestar una pregunta desde la app  (`pregunta`, `varias-abierta`)
1. Si hay una sola espera, la tarjeta ya viene abierta; si hay varias, toco la fila («Responder») y se abre en el lugar (una abierta a la vez).
2. Leo la pregunta (título en negrita) y elijo una opción (radio, o casillas si es de selección múltiple: «(elegí una o más)»). Cada opción muestra su descripción debajo.
3. «Enviar respuesta» está apagado con la ayuda «Elegí una opción para enviar.» hasta elegir.
4. Envío → el botón dice «Enviando…» y los campos se bloquean → la tarjeta sale de «Te esperan», la sesión pasa a «Trabajando» y arriba aparece «Contestaste «En el servidor» en Arreglar el checkout. Claude sigue con tu respuesta.» (se cierra solo a los 10 s o con ✕).
5. Alternativa: «Contestar en Claude» libera la pregunta, trae la ventana de Claude al frente y avisa «Pasó a Claude: ahí ves su diálogo.».
6. Error: la pregunta ya no está retenida → «No pude mandar tu respuesta: ya no está pendiente. Mirala en Claude.».
7. Borde: si ninguna opción sirve, «Otra» se contesta en Claude (está en «Detalles»).
8. Borde: la pregunta se pasa a Claude cuando se acaba el tiempo; el reloj «Pasa a Claude en 1:49» cuenta hacia atrás y el texto largo está en «Detalles».

### F3. Aprobar o rechazar un permiso  (`permiso`, `varias`)
1. Abro la tarjeta «Permiso». Leo quién pide qué: «Claude quiere ejecutar un comando · Bash», o «Coder quiere…» si lo pide un subagente.
2. Veo el comando completo en un bloque (se recorre con el teclado; `tabindex=0`) y, si existe, su descripción.
3. «Aprobar» (botón claro) o «Rechazar» (borde rojo): un toque, sin confirmación. El botón pasa a «Enviando…»; un segundo toque no hace nada.
4. Confirmación arriba: «Aprobaste el comando en Migrar la base. Se ejecuta ahora.» o «Rechazaste el comando en Migrar la base. Claude lo ve como rechazado.».
5. «Decidir en Claude» libera el permiso sin decidir y trae Claude al frente.
6. Borde: comando largo → «Es largo (N caracteres): recorrelo hasta el final antes de decidir.»; recortado → «Recorté el comando a N caracteres: el resto lo ves en Claude.»; caracteres invisibles → se muestran como ⟨U+XXXX⟩ con una línea de aviso.
7. Borde: hay más permisos en la misma sesión → «Hay N más esperando en esta sesión.» y aparecen cuando decido este.
8. Borde: Write/Edit/MultiEdit/otros muestran sus bloques «Contenido», «Antes», «Después», «Cambio i de n» o los parámetros (mismo diseño, solo cambia el bloque).

### F4. Pregunta o permiso en solo lectura  (`permiso-ro`, `permiso-canal`)
1. Con el control apagado, la tarjeta muestra la pregunta o el comando y **una** línea: «Para decidir desde acá, activá el control en Opciones.» con «Ir a Claude» (principal) e «Ir a Opciones».
2. Con el canal caído: «El canal con Claude no responde. Decidí en Claude: tu sesión no queda trabada.» con «Ir a Claude» y «Reintentar canal»; el chip de la barra superior pasa a «Control sin respuesta».
3. «Reintentar canal» vuelve a mirar; si anda: «El canal volvió. La próxima se contesta acá.».
4. Las otras razones de solo lectura (llegó antes de activar, con la app cerrada, no pasó por Agent Office, ya la liberaste, Claude ya no espera) se juntan en **un** mensaje: «Esta no pasó por Agent Office. Contestala/Decidí en Claude.» y la razón exacta queda en «Detalles». Más en `screens.md`.

### F5. «Terminó»: ir a Claude  (`varias`, `claude-falla`)
1. Las sesiones que terminaron su turno están juntas bajo «Terminaron», una línea cada una: nombre, proyecto, reloj y «Ir a Claude ›».
2. Toco «Ir a Claude ›» → Claude pasa al frente (en el prototipo se simula con un aviso).
3. Toco el resto de la fila → pantalla de la sesión («Qué pasó»).
4. El botón (i) junto a «Terminaron» explica cuánto quedan en la lista (hasta que le escribo a la sesión o 4 h).
5. Error: Windows no deja traer la ventana → «No pude traer Claude al frente. Buscalo en la barra de tareas.» + «Entendido» (variante: «No encontré la ventana de Claude. Abrila desde el menú Inicio.»).

### F6. Cuánto llevo de la ventana de 5 h y quién consume  (`consumo`, `consumo-alerta`, `consumo-sin`)
1. En todas las pantallas del panel (menos Consumo) el pie «Ventana de 5 h ~62 %» con la barra de 20 casillas resume el estado. Toco el pie → pestaña Consumo.
2. Consumo abre con el número grande «~62 %», «de la ventana de 5 h, estimado», la barra con la marca del umbral y una línea: tokens de la ventana, «Alerta al 80 %», «Se libera ~18:40».
3. Debajo, «Por sesión» / «Por agente»: nombre, barra y porcentaje. Los tokens exactos salen al pasar el mouse. «+2 sesiones más» cuando hay más de cinco.
4. Alerta: pasado el umbral el número y la barra se ponen rojos y aparece «Pasaste el 80 %. Pausá, compactá o cerrá sesiones antes de chocar.».
5. Sin estimación posible (`consumo-sin`): el héroe pasa a ser los tokens («5,2 k tokens en esta ventana de 5 h») y «Todavía no puedo estimar el %.» con «¿Por qué?» en Detalles. Otros estados del cálculo: «Calculando el %…», «No pude estimar el % con el historial disponible.», «Todavía no empezó una ventana. Empieza con tu próximo mensaje.», «Llegaste al límite. Se libera 18:40.».
6. «Detalles» trae cómo se calcula, el desglose de tokens (entrada, salida, caché escrita y leída) y el costo de subagentes.

### F7. Ver qué pasó en una sesión y a dónde se fueron los tokens  (`sesion-paso`, `sesion-agentes`)
1. Desde una fila (o «Ver actividad ›» de una tarjeta) entro a la pantalla de la sesión: nombre, proyecto, su estado en una línea y «Ir a Claude».
2. «Qué pasó»: lista de lo más nuevo a lo más viejo, una línea por evento en forma de oración («Coder editó ui/src/panel.ts»). Los errores y choques con el límite llevan la palabra «Error» o «Límite» en rojo y una marca en el borde. Una línea divisoria roja dice «Arriba, lo nuevo desde tu última visita (14:30)».
3. «Agentes»: grafo (quién lanzó a quién, línea llena; informes, punteada; pendiente, punteada roja), debajo «Quién gastó más tokens» con barra y porcentaje; tocar un agente muestra «En qué se fue» con sus causas en palabras simples.
4. «Detalles»: tamaño de cada mensaje entre agentes, subagentes lanzados y costo por modelo.
5. Borde: sin eventos → «Todavía no pasó nada en esta sesión. Los eventos aparecen apenas Claude haga algo.»; historia parcial → «Historia parcial: desde 14:02. Lo anterior no se muestra.»; no se pudo armar → «No pude armar la línea de tiempo ahora. Se reintenta con las novedades.»; sin subagentes → «Claude no lanzó subagentes.»
6. Volver: «‹ Sesiones» o `Esc`.

### F8. Opciones: activar y deshacer el control  (`opciones`, `opciones-activar`, `opciones-activo`)
1. «Opciones» (barra superior) abre cuatro bloques: «Responder desde Agent Office», «Avisos de Windows», «Registro de uso», «Animación». Cada uno: título, estado, una línea y «Detalles».
2. Control apagado → «Activar control…» abre el diálogo: una frase, tres tildes («Escribe dos hooks en tu settings.json, con backup.», «No gasta tokens y no sale a internet: el canal es solo de esta PC.», «Lo deshacés cuando quieras desde Opciones.»), «Ver el detalle técnico» y los botones «Cancelar» (foco inicial) / «Activar y escribir en settings.json».
3. Confirmo → el chip «Control activo» aparece en la barra superior y el bloque muestra «Listo: control activado. Desde la próxima pregunta o permiso podés contestar acá.».
4. «Deshacer control…» → diálogo «Deshacer el control» (cuatro variantes de texto: exacto, equivalente, editado, ya no estaban los hooks) con «Cancelar» / «Deshacer».
5. Error al escribir: diálogo «No escribí nada» con la causa (formato roto con línea y columna, archivo en uso, forma inesperada, error de E/S), «Tu archivo quedó exactamente igual que antes.» y «Cerrar» / «Reintentar».
6. Esc cierra el diálogo sin cambiar nada; el foco vuelve al botón que lo abrió.

### F9. Mirar la escena  (todas)
1. Cambio de piso con los botones numéricos; el de la sesión que espera o trabaja viene elegido por defecto.
2. Los cuartos con alguien muestran etiqueta fija («Planner · trabajando», «Principal · te espera», «… · terminó»). Pasando el mouse por cualquier cuarto aparece su nombre y, si hay agente, su actividad y cuánto lleva («Planner · planificando · 2:10»).
3. El pin `?` / `!` es un botón: lleva a la tarjeta de la lista.
4. Girar (izquierda y derecha) y Encuadrar abajo a la derecha. En el prototipo girar espeja la vista; en la app real gira la cámara.
5. Movimiento entre cuartos: fibras de partículas rojas. Con «reducir movimiento» del sistema, las partículas y el pulso del pin se apagan.

### F10. Panel oculto y ventana chica  (`colapsado`, 900x600)
1. `›` oculta el panel; la escena ocupa todo el ancho y queda la píldora «‹ 5 te esperan · 62 %» (o «Nadie te espera · 62 %»).
2. La píldora lo vuelve a abrir y deja el foco en el botón de ocultar del panel. «Opciones» sigue en la barra superior y también reabre el panel.
3. A 900x600 con el panel abierto (300 px), las acciones de la tarjeta abierta quedan fijas abajo (`position: sticky`) para no perderlas al recorrer las opciones.

## 5. Estados del prototipo

| Id | Qué muestra | Historias |
|---|---|---|
| `idle` | Nadie espera; dos sesiones trabajando, una inactiva | F1 |
| `pregunta` | Una pregunta esperando, para contestar en el lugar | F2 |
| `permiso` | Un permiso con comando y Aprobar/Rechazar | F3 |
| `permiso-ro` | Igual, con el control apagado (solo lectura) | F4 |
| `permiso-canal` | Igual, con el canal caído | F4 |
| `varias` | 2 alertas, 3 «Terminaron», 1 trabajando (todo cerrado, «de un vistazo») | F1, F5 |
| `varias-abierta` | Lo mismo con la pregunta abierta | F2 |
| `claude-falla` | «Ir a Claude» no pudo traer la ventana | F5 |
| `consumo`, `consumo-alerta`, `consumo-sin` | Ventana de 5 h: estimada, pasada del umbral, sin estimación | F6 |
| `sesion-paso`, `sesion-agentes` | Detalle de una sesión: línea de tiempo y agentes | F7 |
| `opciones`, `opciones-activar`, `opciones-activo` | Opciones, diálogo de activación, control activo | F8 |
| `vacio` | Sin sesiones | F1 |
| `colapsado` | Panel oculto (se captura a 1200x760 y a 900x600) | F10 |

El conmutador «Prototipo · estados» (arriba al centro; se oculta con `&clean=1`) salta entre ellos. Todo lo demás es interactivo: elegir opciones y enviar, aprobar/rechazar (la tarjeta sale y aparece el aviso), expandir/cerrar tarjetas, abrir una sesión, cambiar de piso, mostrar viejas, abrir y cerrar el panel, activar y deshacer el control.

## 6. Teclado y accesibilidad (resumen; el detalle está en `critique.md`)

- Orden de tabulación: barra superior (chip de control, Opciones) → escena (pisos, pin, controles de vista) → panel (pestañas, tarjetas y filas, pie). El orden del DOM coincide con el visual de izquierda a derecha salvo que la escena va antes del panel.
- Pestañas y segmentos: `role="tablist"`, flechas ← → cambian de pestaña; cada fila y cada cabecera de tarjeta es un `button` con `aria-expanded` o una etiqueta completa («Terminó: Rediseño del blog, blog-personal. Ver actividad»).
- Los anuncios de «X te espera · Pregunta» y «X ya no te espera» siguen yendo a una región `aria-live` (en el prototipo, los avisos de confirmación usan `role="status"`, y los errores de canal `role="alert"`).
- Contraste: texto `#e6e6e6` 15:1, secundario `#a3a3a3` 7,6:1, apagado `#8a8a8a` 5,5:1, rojo de texto `#e04848` 4,7:1 sobre las superficies. Cifras y casos flojos en `critique.md`.
- Objetivos táctiles de 24 px o más (los botones chicos 28 px, el resto 32 px). Foco visible: anillo de 2 px `#e6e6e6`.
- `prefers-reduced-motion`: se apagan fibras, partículas y el pulso del pin.

## 7. Supuestos de diseño (para confirmar)

1. Se respeta el código: **una sesión es un edificio y los pisos son los equipos** (Game, Content, Product, Software, General), como en v3. (El pedido decía «cada proyecto es un edificio, cada sesión un piso»: el código no lo hace así.)
2. «Main» pasa a llamarse **«Claude»** en todo el texto visible (también «Principal» para el cuarto del agente principal).
3. «Terminó» deja de ser una etiqueta repetida en cada fila: es el grupo «Terminaron». Las etiquetas accesibles de cada fila siguen diciendo «Terminó».
4. Se quitan de la vista los contadores «Sesiones n» y «Trabajando n» de la barra superior (derivables de la lista y de los cuartos rojos).
5. Una sola tarjeta abierta a la vez; se abre sola únicamente cuando hay una sola espera.
6. Las razones de solo lectura se agrupan en cuatro mensajes (ver `screens.md`).
7. Los nombres decorativos de cuartos se dejan como en la app salvo «Boss» → «Principal», «Stairs» → «Escalera».
8. Los datos de ejemplo del prototipo son ficticios (sesiones «Arreglar el checkout», «Migrar la base»…); ningún dato real.
