<!-- software-team plan -->
# Refactor visual de las islas

Estado: aprobado por Alejo el 28/12/2026 («si a todo, arranca con la primera etapa, me encanta»): estilo, consumo extra hasta el tope y gestos de T2. T1 terminada y medida el 29/12/2026, sin publicar. Base: `main` df56ed1. Fecha: 27/12/2026.

## Resumen

- **Por qué se ve pobre.** Las islas ya tienen bastante detalle, pero la app casi nunca lo muestra: en la vista general, todas menos la que está en foco se dibujan con cubos 4 veces más grandes y sin textura. Lo primero es mostrar lo que ya existe.
- **Por qué se repiten.** Hay 7 diseños para todos los roles, y el 28 % de las islas cae en el mismo («refugio»). Pasamos a 12 diseños más Main, con variantes de color.
- **Por qué se sienten vacías.** El suelo no está vacío; el cielo sí. Las islas son chicas para la distancia que las separa. Crecen las islas y las distancias quedan igual.
- **Por qué falta movilidad.** Arrastrar gira en vez de mover, no se puede ir adelante ni atrás, y nada avisa que hay islas fuera de cuadro. Con el cambio, arrastrar mueve el mapa en cualquier dirección.
- **Main** pasa a ser un castillo gigante de 152×128 (hoy 96×80), con murallas, torres, cúpula, dos dragones estatua y cascadas.
- **Costo.** Medimos un prototipo: con 8 islas cada cuadro cuesta unos 10 ms de placa de video contra 6 ms de hoy. Con 25 islas grandes y sin freno sube a 22 ms, demasiado. Por eso hay un tope fijo de detalle, que lo deja en unos 11 ms.
- **Primer tramo:** la mejora de calidad en todas las islas más una isla nueva completa (la de cerezos). Con esas capturas decidís si seguimos por este camino.

Capturas del prototipo descartable, para ir viendo la dirección (carpeta `C:\Users\ASUS\AppData\Roaming\orca\chat-scratch\53a66bb7a10a22a56f9f3302c286840c\islas\cap\`):

- `e-equipos-hoy.png` y `e-equipos-near-aa.png`: las mismas islas de hoy, sin y con todo su detalle.
- `p-castillo.png`, `p-cerezos.png`, `p-grande.png`: el castillo, la isla nueva y el conjunto.
- `w-peor-near.png`: 25 islas grandes iguales. Muestra que agrandar sin variar no resuelve la repetición.

## Diagnóstico

### Correcciones a lo que se creía

| Se creía | Lo que hay |
|---|---|
| Las islas satélite tienen semiejes de 6 a 9 y no llegaron a la meta de 40–56 | `terrainProfiles` y `makeIsland()` de `voxel-recipes.ts` ya no se usan en la app. Las reales salen de `scripts/islands/index.mjs`: miden de 40×40 a 56×46, y Main 96×80. La meta se cumplió. |
| Hay una isla por agente | Hay una isla por rol, con una persona por agente (ADR 0041). Lo que se repite es el diseño entre roles distintos, y los nudos, que son todos iguales. |
| La calidad depende sobre todo de los diseños | Depende sobre todo del nivel de detalle que se dibuja. |

### Poca calidad

- `pickDetail` (`voxel-islands.ts`) reserva el detalle completo para la isla en foco. En el fixture `equipos`: 0 islas en detalle completo, 4 en medio y 6 en el mínimo.
- El nivel se elige con píxeles CSS, sin contar la densidad de la pantalla (1,5 en la notebook).
- La vista general usa unos 88 mil a 141 mil triángulos. El presupuesto histórico es 1,5 millones.
- No hay suavizado de bordes, solo una isla tiene sombras, y la niebla lava los colores a la distancia de la vista general (alrededor de 35 % a 549 celdas, calculado).

### Repetidas

Se contaron los tipos de agente de 75 sesiones reales con subagentes (solo conteos):

| | Hoy | Con el reparto nuevo |
|---|---|---|
| Islas que caen en el diseño más usado | 71 de 255 (28 %), «refugio» | 53 de 255 (21 %), tester |
| Islas que repiten diseño dentro de su sesión | 25 | 12, y se distinguen por la variante |
| Sesiones con alguna repetida | 15 de 59 | 8 de 59 |

En «refugio» caen hoy code reviewer, general, los de contenido y producto, performance, las sesiones lanzadas y todo rol desconocido.

### Vacías

- Porcentaje de suelo llano sin nada a 3 celdas: de 0 a 8,5 % en las islas de rol, 3,7 % en Main y **22 % en los nudos**. Los nudos sí están vacíos.
- En la vista general, Main ocupa cerca del 16 % del ancho y casi todo lo demás es cielo.
- Al dibujarse con cubos 4³ se pierden justo las cosas chicas: arbustos, faroles, flores.

### Movilidad

Medido con gestos reales a 1670×940:

| Gesto | Qué hace hoy |
|---|---|
| Arrastre izquierdo, 400 px | Gira 207°, no desplaza |
| Arrastre derecho lateral | Desplaza, pero solo se explica en el README y en un texto para lectores de pantalla |
| Arrastre derecho vertical | Nada |
| Dos dedos o rueda horizontal | Nada |
| Shift + flechas | Desplaza a saltos y se frena tras 7 a 12 pasos |

- Con 25 islas, 8 quedan enteras fuera de cuadro y 13 cortadas, sin ningún aviso.
- Pasados 8 s sin tocar nada, si cambia quién habla, la cámara vuelve sola a su lugar.
- El movimiento «solo lateral» fue una decisión tuya del 21/12 (`docs/plan/n6.md`). Tenía sentido con pocas islas; este plan propone cambiarla.

## Dirección visual

### Qué se toma de cada referencia

Son obras de otras personas: se toma la idea, no se copian ni entran al repo.

| Ref. | Idea |
|---|---|
| 8 | Ruina circular con fuego en el centro |
| 9 | Templo gótico con cúpula y columnas |
| 10 | Puentes con enredaderas y flores blancas, pinos |
| 11 | Picos altos con cascadas largas |
| 12 | Torres unidas por puentes, dragones guardianes |
| 13 | Casas, huerta, cerezos y faroles colgantes |
| 14 | Pueblo alrededor de un árbol naranja gigante |

### Repertorio

Las islas pasan a unas 72×68 celdas (máximo 80×76). Cada una tiene **una pieza dominante que se reconoce de lejos**, un segundo plano y detalles chicos.

| Diseño | Quién lo usa | Pieza dominante y contenido |
|---|---|---|
| `observatorio` (Main) | Main | Castillo gigante: ver abajo |
| `estudio` | architect, plan | Templo con cúpula y vitrales, estatua con plano, columnata (ref. 9) |
| `taller` | engineer, coder, devops | Árbol naranja gigante, pueblo alrededor, forja con fuego (ref. 14) |
| `banco` | tester, qa | Molino, rueda de agua, huerta en terrazas (ref. 13) |
| `radar` | debugger | Tres picos, cascadas largas, torre con cristal que busca (ref. 11) |
| `bastion` (nuevo) | security | Dos torres con puente, muralla, dragones guardianes (ref. 12) |
| `santuario` (nuevo) | code reviewer y otros reviewers | Estatua gigante con balanza, espejo de agua, columnas (ref. 9) |
| `archivo` | docs, writer, memory | Ruina circular con fuego, estantes de piedra, obelisco con runas (ref. 8) |
| `puesto` | explore, scout, research, guías | Atalaya sobre un pico, bosque de pinos, puente colgante (ref. 10) |
| `jardin` (nuevo) | contenido y diseño | Glorieta, topiarios, fuente grande, flores de colores |
| `puerto` (nuevo) | producto, spec | Faro, muelle con barco volador, almacenes |
| `refugio` | general y desconocidos | Cerezos gigantes, casas, huerta, fuente (ref. 13) |
| `vasallo` (nuevo) | sesiones lanzadas | Castillo chico con estandarte: es otra sesión, no un subagente |
| `plaza` (nudos) | equipos | 40×40, con un monumento por equipo |

Monumentos de los nudos: software, dragón estatua; producto, faro chico; contenido, fuente; juegos, árbol gigante; general, obelisco; relevo, portal mágico.

### Main

Castillo de 152×128, unas 184 celdas de alto en el prototipo (hoy 127): muralla con puerta y torres, patio, torre mayor, salón con cúpula verde y oro, cuatro torres altas, dos dragones estatua en el frente, árbol gigante, jardines, casas dentro de la muralla y cuatro cascadas largas.

El prototipo prueba el tamaño y la silueta, no el acabado. La versión final tiene que mejorar: fachada con más relieve, agua con más tonos y espuma, enredaderas con huecos que dejen ver la roca, y panza menos cónica.

### Cómo se evita la repetición

1. Una tabla fija asigna a cada rol conocido un diseño y una variante. **Dos roles conocidos nunca tienen la misma combinación.**
2. Un rol desconocido usa `refugio` con una variante que sale de un cálculo fijo sobre su nombre. Una sesión lanzada usa `vasallo` con una variante según su identificador.
3. La variante cambia follaje, techos, flores y estandartes (verde, cerezo, naranja, dorado). No agrega geometría.
4. El aspecto depende solo del rol o identificador, nunca de qué otras islas haya. Por eso no cambia entre refrescos ni al reabrir.

Límite honesto: con más de cuatro roles desconocidos juntos, dos pueden coincidir. El cartel los distingue.

### Seguimiento del pedido

| Pedido | Dónde aparece | Tramo |
|---|---|---|
| Más calidad | Detalle real, bordes suaves, sombras en todas | T1 |
| Menos repetidas | 12 diseños, variantes, monumentos | T4, T6 |
| Que no se sientan vacías | Islas más grandes con igual separación, nudos nuevos | T1, T4, T6 |
| Moverse horizontalmente | Arrastre, dos dedos, teclas, avisos de borde | T2 |
| Más tamaño | De 40–56 a unas 72 | T1, T6 |
| Árboles y arbustos | Todas; gigantes en `refugio`, `taller`, Main | T1, T5, T6 |
| Casas | `refugio`, `taller`, `banco`, Main | T1, T5, T6 |
| Torres | `bastion`, `radar`, `puesto`, `puerto`, Main | T5, T6 |
| Magia | Cristales, runas, portal del relevo, orbes | T4, T6; animada en T7 |
| Dragones estatua | Main, `bastion`, nudo de software | T4, T5, T6 |
| Estatuas | `santuario`, `estudio` | T6 |
| Fuentes | `refugio`, `jardin`, nudo de contenido, Main | T1, T4, T5, T6 |
| Cascadas | `refugio`, `radar`, Main | T1, T5, T6 |
| Main castillo gigante | Main | T5 |

### Dónde me aparto del pedido

- **Empiezo por la calidad de dibujo y no por construir.** Si no, las islas nuevas se verían igual de borrosas.
- **Con muchas islas, las más lejanas pierden algo de detalle.** Es lo que evita los 22 ms.
- **La variante es de color, no de forma.** Más formas suman memoria; queda como ampliación.

## Handoff

### Goal

Que el mundo se vea rico y variado en la vista general y de cerca, que cada isla se reconozca por rol, que Main sea un castillo que domina, y que la persona pueda ir a cualquier isla sin leer instrucciones.

### Why

Alejo tiene la app abierta todo el día con muchos agentes. Hoy ve islas repetidas y pobres, y no puede moverse cómodo entre ellas.

### Context

- Las islas se componen al compilar (`scripts/islands/roles/*.mjs`, `scripts/citadel/*.mjs`) y se guardan como `.rle` en `ui/src/scene/baked/roles/`. Un worker las convierte en malla con tres niveles: cubos de 1, 2 y 4 celdas. Todas las islas del mismo diseño comparten geometría.
- `voxel-recipes.ts`: `recipeId(role, main)` elige el diseño por nombre de rol.
- `voxel-islands.ts`: `detailFor` y `pickDetail`. `index.ts`: `updateDetail`, renderer, cámara, puentes.
- `voxel-people.ts`: usa una grilla fija `SIDE = 128`. **Con islas de más de unas 126 celdas se corrompe sin avisar.**
- `baked/grid.mjs`: 47 materiales y un límite de 4 millones de celdas. El castillo usa cerca de 3,6.
- `sunDirection` es fija en todos los ambientes, así que la sombra del sol se puede calcular una vez.
- ADR que mandan: 0026 y 0028 (escena y cámara), 0030 (interruptores), 0031 (worker), 0032 (reposo), 0033 (nudos y encuadre), 0041 (islas por rol), 0044 (carteles), 0047 (nudo del relevo).
- Prototipo de consulta, no para copiar tal cual: `C:\Users\ASUS\AppData\Roaming\orca\chat-scratch\53a66bb7a10a22a56f9f3302c286840c\islas\proto\` (`scripts/islands/landmarks.mjs`, `scripts/citadel/castle.mjs`) y `..\fastmesh.mjs`.

### Constraints

- Estilo voxel actual. Sin modelos, texturas ni dependencias externas nuevas.
- Rol y estado se reconocen de un vistazo. El rojo sigue reservado para el estado: la decoración no lo usa.
- Carteles, personas, puentes, avisos, clic y teclado siguen funcionando con 1 agente y con muchos.
- Con movimiento reducido o «Mundo vivo» apagado, lo nuevo animado queda quieto y visible.
- V-AC4 se mantiene: Main mide al menos 2 veces la altura de cualquier otra isla. En la práctica, las demás no pasan de unas 92 celdas.
- Las distancias entre bordes (`GAP`) no crecen.
- Horneado determinista: misma semilla, mismos bytes.
- Se respetan los presupuestos de abajo.
- Push, PR, merge e instalación se consultan siempre con Alejo. Capturas reales antes de pedir OK de un PR.

### Files to touch

- `scripts/islands/**`, `scripts/citadel/**`, `scripts/bake-islands.mjs`, `scripts/roles-sheet.mjs`
- `ui/src/scene/**`
- `ui/src/options.ts`, `ui/src/motion-prefs.ts`, `ui/src/styles.css` (solo T2)
- `ui/src/dev/island-preview.ts`, `ui/package.json` (solo T1)
- `scripts/test-*.mjs` según cada tramo, `scripts/capture-web.mjs`, `scripts/measure-*.mjs`
- `README.md`, `docs/decisions/0057` en adelante, `docs/lessons-learned.md`

### Out of scope

- Rust, lectores de IA, paneles, chat y consumo.
- Cambiar la regla «una isla por rol».
- Interiores visitables, clima, animales nuevos, sonido, minimapa.
- Tomar geometría o texturas de las referencias.

### Acceptance criteria

Salvo que se aclare, las pruebas de navegador son a 1670×940 con densidad 1,5. «Ataque» es la prueba que intenta romper el límite.

**Calidad (T1)**

- AC1: en el fixture `equipos` con densidad 1,5, ninguna isla se dibuja en el nivel mínimo. Cómo: `__aoScene.stats().lod`. Esperado: `far = 0`.
- AC2: los triángulos nunca pasan de 1.000.000 por cuadro (1.500.000 en el plan original; bajó en T1 por la salida 1), sin contar el pase de sombra. Ataque: 25 islas grandes más Main, recorriendo todo el zoom y con saltos. Esperado: máximo ≤ 1.000.000 en todos los cuadros.
- AC3: el nivel de detalle no parpadea. Ataque: mover el zoom ±2 % durante 200 cuadros alrededor de cada umbral. Esperado: cada isla cambia de nivel a lo sumo una vez.
- AC4: todas las islas tienen sombra del sol, y la que está en foco no se oscurece dos veces. Cómo: comparar una cara al sol y otra a la sombra, en foco y fuera de foco. Esperado: diferencia de luz entre ambos casos ≤ 5 %.
- AC5: el cambio de aspecto de una isla es siempre por estado, detalle o elección de la persona. Ataque: recargar 3 veces, invertir el orden de llegada de los agentes y quitar otras islas. Esperado: mismo diseño y variante por identificador.

**Movilidad (T2)**

- AC6: arrastrar con el botón izquierdo mueve el mapa en las dos direcciones, sin girar. Esperado: 400 px desplazan en X y en Z, y el giro cambia menos de 0,5°.
- AC7: desde la vista general, con 25 islas, se puede centrar cualquiera solo con arrastre, solo con dos dedos y solo con teclado. Esperado: 25 de 25 en cada modo.
- AC8: la cámara no se pierde. Ataque: 200 arrastres seguidos hacia cada lado y saltos de 5.000 px. Esperado: siempre queda alguna isla visible.
- AC9: toda isla enteramente fuera de cuadro está representada por un aviso de borde que lleva a ella, por clic y por teclado. Ataque: 25 islas a 640×400. Esperado: ninguna sin aviso; los avisos no tapan paneles ni flechas de proyecto.
- AC10: después de mover a mano, la cámara no vuelve sola. Ataque: 60 s con cambios de quién habla. Esperado: objetivo sin cambios; Inicio o doble clic en el cielo vuelven a la vista general.
- AC11: un arrastre que termina sobre una isla no la abre, y un clic normal sí. Esperado: 0 aperturas en 50 arrastres, 50 en 50 clics.
- AC12: la opción «Arrastrar: girar» devuelve el gesto anterior y se recuerda al reabrir.
- AC30 (sale de T1; Alejo, 28/12: «si, dejalo para la etapa de movilidad»): la isla de la ficha abierta nunca queda tapada por ella ni sin cartel. Ataque: abrir la ficha de cada isla desde la vista general, con `islas`, `paralelo` y `permisos` a 1280×800, 900×600 y 640×400. Esperado: 0 islas elegidas tapadas o sin cartel. Hoy falla con Architect en `islas` a 1280×800, donde en `df56ed1` asomaba y tenía cartel.
- AC31 (sale de T1, obligatorio): con la ficha o el historial abiertos, la vista general no se corre si cambia quién habla, e Inicio termina en el mismo lugar que sin ellos. Ataque: abrir cada uno y los dos, cambiar quién habla y apretar Inicio, con `islas`, `paralelo` y `permisos` a 1670×940 y 1280×800. Esperado: mira y distancia iguales a las de sin ficha ni historial (diferencia menor a 0,001).

**Base técnica (T3)**

- AC13: la malla nueva dibuja las mismas caras que la vieja en las 9 recetas de hoy. Cómo: comparar caras, material y oclusión, una por una. Esperado: 0 diferencias.
- AC14: las 9 recetas de hoy se convierten en malla en 300 ms o menos en Node en esta notebook (hoy unos 987), con 16 bytes por vértice o menos. Método: el de los 987, con la grilla ya leída, una pasada previa por receta y la mediana de 3, sumadas las 9 (corrección del 29/12, posterior a medir 343 ms en frío; los dos números están en el ADR 0059).
- AC15: una isla de 160×160 tiene personas, clic y carteles correctos. Ataque: isla de prueba con marcas en las cuatro esquinas. Esperado: cada persona sobre suelo y cada esquina devuelve su altura. Una isla que supere el límite falla al compilar con un mensaje claro.
- AC16: si el worker falla o no responde en 15 s, las islas igual aparecen (ADR 0031).

**Repertorio y castillo (T4 a T6)**

- AC17: no hay dos roles conocidos con el mismo diseño y variante. Cómo: recorrer la lista de `roles.rs`. Esperado: 0 coincidencias.
- AC18: un rol desconocido, vacío, de 128 caracteres o con símbolos raros recibe un diseño válido y siempre el mismo.
- AC19: el suelo llano sin nada a 3 celdas es ≤ 10 % en cada isla y ≤ 12 % en cada nudo.
- AC20: cada isla tiene su pieza dominante y los elementos de su fila en «Repertorio». Cómo: una comprobación por diseño que cuenta esos elementos en la grilla.
- AC21: Alejo reconoce el rol en la lámina numerada con al menos 10 de 12 aciertos, tras ver una vez la lista de nombres.
- AC22: Main mide al menos 2 veces la altura de toda otra isla (mismo cálculo que `vac4`) y su planta es 152×128 o mayor.
- AC29 (T5, condición de Alejo del 28/12: «mientras que despues se note que es mas grande»): en la vista general, el castillo se ve claramente más grande que la Main de `df56ed1`, no solo que la de T1. Cómo: fixture `equipos` de día, alto de Main en píxeles, con las dos capturas al lado. Esperado: al menos 20 % más alto. Si el encuadre no lo permite, se ajusta el encuadre y no la meta. Hasta T5, Alejo aceptó que se vea cerca de 20 % más baja.
- AC23: hay lugar para la gente. Ataque: 8 agentes en cada diseño y 12 en Main. Esperado: posiciones distintas, sobre suelo, ninguna dentro de un bloque.
- AC24: ningún cartel tapa otro ni sale de cuadro donde hoy no pasa. Cómo: `test-labels` con 1, 8 y 25 islas.
- AC25: los puentes terminan en el borde de la isla y no la atraviesan. Cómo: `route.ends` y `layout.bridges` con los tamaños nuevos.

**Vida (T7)**

- AC26: con movimiento reducido o «Mundo vivo» apagado, dos capturas separadas por 10 s son iguales (0 píxeles de diferencia), y cristales, fuego y portal se ven.
- AC27: en reposo se dibujan como máximo 8 cuadros por segundo, y 12 si alguien camina (0065; el plan original decía 12).

**Costo (medición corta en cada tramo, completa en T8)**

- AC28: se cumplen todos los límites de «Presupuestos» frente a la versión de `main` anterior al refactor, con la PC libre y la misma escena.

## Diseño técnico

### Decisiones

1. **Detalle por tamaño real y con tope.** Una función pura recibe tamaño en pantalla por bloque (píxeles físicos), triángulos por nivel e isla en foco, y devuelve el nivel de cada una. Detalle completo desde 1,6 px por bloque, medio desde 0,8, con 15 % de margen para no parpadear. Si la suma pasa del tope, bajan primero las de bloque más chico; Main y la isla en foco, al final. Para volver a subir hace falta que entre con 10 % de sobra.
   Los umbrales solos no alcanzan: con 25 islas grandes pedían todo completo (3,19 millones de triángulos).
2. **Sombra del sol calculada una vez.** Va en el dato de oclusión que ya existe por vértice. Todas las islas tienen sombra sin dibujar el mundo dos veces. El mapa de sombra queda solo para la isla en foco, por las personas; ahí reemplaza a la sombra fija.
3. **Suavizado de bordes** del propio WebGL. No tuvo costo apreciable. La niebla se ajusta al tamaño del mundo.
4. **Malla hecha directo sobre la grilla**, con formato compacto e índice compartido. En el prototipo da la misma cantidad de triángulos, tarda 108 ms en vez de 987 y ocupa 11,2 MB en vez de 35,9. Sin esto las islas grandes no entran en memoria.
5. **Límites derivados del tamaño real** en vez de números fijos: `SIDE`, `HUB_HALF`, `RING_STEP`, `MIN_Y`, distancia máxima de cámara. El límite de celdas sube a 6 millones.
6. **Variantes por color** con un remapeo por isla en el shader. Comparten geometría.
7. **Movimiento sobre el plano.** Izquierdo mueve, derecho gira, rueda acerca. Dos dedos mueven y pellizco acerca. Flechas y WASD mueven sin saltos; Shift + flechas gira. El límite pasa a ser el área del archipiélago más un margen.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Solo agrandar las islas | Se verían igual de borrosas y repetidas (`w-peor-near.png`) |
| Detalle completo siempre | 22 ms por cuadro con 25 islas |
| Modelos 3D externos | Otro estilo, peso y licencias |
| Copiar las construcciones de referencia | Son obras de otras personas |
| Resplandor y postprocesado | ADR 0026; costo fijo en cada cuadro |
| Sombras en vivo para todo | Obliga a dibujar el mundo dos o más veces |
| Unir caras vecinas para bajar triángulos | Rompe la textura y la oclusión, que van por cara |
| Girar o espejar islas para variar | Rompe sombra fija, personas y puentes |
| Un diseño por cada rol raro | Mucha memoria para islas que casi no aparecen |
| Más separación entre islas grandes | Vuelve el cielo vacío |
| Minimapa | Más interfaz; primero, moverse bien y avisos de borde |

### Decisiones a registrar cuando Alejo apruebe

0057 detalle con tope y sombra fija (T1); 0058 movimiento de cámara, reemplaza lo decidido en N6 (T2); 0059 formato de malla y límites (T3); 0060 repertorio, variantes y tamaños (T4). La suspensión de presupuestos del ADR 0029 no se usa en este refactor.

## Presupuestos

### Medido

En la notebook (Intel Arc 140T), 1670×940, densidad 1,5. Placa de video por cuadro: mediana / peor 5 %.

| Escena | ms | Triángulos |
|---|---|---|
| Hoy, 8 islas | 6,05 / 8,4 | 140.879 |
| Hoy, 8 islas, todo el detalle y bordes suaves | 7,49 / 8,8 | cerca de 617.000 |
| Hoy, 25 islas | 6,61 / 8,7 | 492.553 |
| Prototipo, 8 islas: castillo, 2 cerezos y las actuales | 9,94 / 11,2 | 818.225 |
| Prototipo, 25 islas grandes, sin tope | 21,47 / 23,3 | 3.186.829 |
| Prototipo, 25 islas grandes, foco completo y resto medio | 10,89 / 12,0 | 1.429.027 |

- Memoria de mallas hoy: 35,9 MB en la placa y otro tanto en RAM. Con el formato nuevo: 11,2 MB (9 recetas de hoy).
- Con el formato nuevo, el castillo ocupa 13,9 MB y la isla de cerezos 2,8 MB.
- Castillo: 456.812 triángulos. Isla de cerezos: 92.158.
- Conversión a malla en el worker hoy: 700 a 770 ms.
- La app instalada mostró 726 MB en la captura del encargo.

### Medido al cerrar T1 (29/12/2026)

`bf7fde4` contra `main` `df56ed1`, app cerrada y notebook enchufada. Tiempos: resultado definitivo de las 12:14, sin descartes. Memoria: tanda de las 05:05, con el protector de pantalla activo; no se repitió.

| Límite | `main` | T1 | Tope | |
|---|---|---|---|---|
| Cuadro, 8 islas | 3,43 ms directos | 11,19 ms del plan (6,35 directos) | 12 | Pasa |
| Cuadro, 25 islas | 5,22 ms directos | 11,03 ms del plan (8,72 directos) | 13 | Pasa |
| Reposo, 8 islas | 1 | 1,17 veces | 1,7 | Pasa |
| Reposo, 25 islas | 1 | 1,18 veces | 1,7 | Pasa |
| Memoria, 8 islas | | +44,6 MB | +80 | Pasa |
| Memoria, 25 islas | | +33,9 MB | +80 | Pasa |

- «ms del plan» es el cociente contra `main` llevado a los 6,05 y 6,61 ms con que se fijaron los topes.
- El tope con 8 islas era 11. Alejo aceptó hasta 12 antes de esta medición («si a todo, manejate como quieras no toco la notebook», 29/12).
- Con 25 islas se mandan a dibujar 1.073.289 triángulos **contando el pase de sombra**. El tope de 1.000.000 no lo cuenta (0057); sin él son 922.924.

### Estimado antes de T1

- Repertorio completo: unos 59 MB en la placa y otro tanto en RAM; la app subiría unos 50 MB. No se midió con todas las islas porque no existen.
- En reposo, cada cuadro costará cerca de 60 % más de placa de video con 8 islas (6 contra 10 ms). **Es el costo real del refactor en batería** y se mide en T1 y T8.
- Descarga: entre 400 y 600 KB más, comprimidos.

### Límites y salida

| Límite | Valor |
|---|---|
| Placa de video por cuadro, 8 islas | mediana ≤ 12 ms (11 hasta el 29/12) |
| Placa de video por cuadro, 25 islas | mediana ≤ 13 ms |
| Triángulos por cuadro, sin la sombra | ≤ 1.000.000; con 10 islas o menos, 540.000 si alcanza con simplificar lo que está fuera del cuadro (0057) |
| Triángulos por diseño | Main ≤ 480.000; isla ≤ 110.000; nudo ≤ 35.000 |
| Memoria de mallas en la placa | ≤ 70 MB |
| Memoria privada de la app | ≤ 80 MB más que `main`, misma escena |
| Uso de placa de video en reposo | ≤ 1,7 veces `main` |
| Conversión a malla en el worker, todo | ≤ 1.000 ms |

Si algo no entra, se aplica en este orden y se vuelve a medir:

1. Bajar el tope a 1.000.000 de triángulos.
2. Cargar en la placa solo los diseños en uso y soltar la copia en RAM.
3. Limitar la densidad de dibujo a 1,0 en reposo.
4. Islas de 64 en vez de 72.
5. Si aun así no entra, frenar y consultar a Alejo con los números.

### Cómo se mide

Misma escena, misma ventana, `main` contra la rama, PC libre, una corrida de alrededor de un minuto por escena, tres repeticiones alternadas. Tiempo de placa con las consultas de tiempo de WebGL (`gpu.mjs` del prototipo sirve de base) y memoria con `scripts/measure-resources.ps1`. Una diferencia de dos puntos de uso de GPU no se da por real.

## Slices

Orden: **T1 → (T2 y T3 a la vez) → T4 → (T5 y T6 a la vez) → T7 → T8.** Alejo ve capturas al final de cada tramo. Conviene no reinstalar la app hasta cerrar T5, para no ver un mundo a medio hacer.

Máximo tres coders a la vez, cada uno en su worktree. Navegador, compilación y suites se corren por turnos.

### T1. Muestra de dirección (opus, difícil)

- **Entrega:** todas las islas con detalle real, bordes suaves, sombras y niebla nueva; `refugio` nuevo de cerezos a tamaño final.
- **Archivos:** `ui/src/scene/voxel-detail.ts` (nuevo), `voxel-islands.ts`, `voxel-surfaces.ts`, `voxel-mesh.ts`, `voxel-mesh-batch.ts`, `voxel-atmosphere.ts`, `voxel-layout.ts` (`RING_STEP` según el tamaño real: con 72 fijo, dos islas de 72 en anillos seguidos se tocan), `index.ts` (renderer, `updateDetail`); `scripts/islands/landmarks.mjs` (nuevo), `scripts/islands/index.mjs`, `scripts/islands/terrain.mjs`, `roles/refugio.mjs` y su `.rle`; `scripts/test-scene.mjs`, `test-roles.mjs`, `test-move.mjs` y `test-mesh.mjs` (nuevos), `ui/package.json`, `ui/src/dev/island-preview.ts`.
- **Deja listo para los demás:** pasa las pruebas `pan.*` a `test-move.mjs` y las `mesh.*` a `test-mesh.mjs`, para que T2 y T3 no compartan archivos.
- **Contrato:** `chooseLevels(items: { id, pixelsPerBlock, tris: [near, mid, far], priority }[], previous, budget) → Map<id, 0|1|2>`, pura.
- **Criterios:** AC1 a AC5; AC19, AC20 y AC23 para `refugio`; AC25; medición corta de AC28.
- **Capturas:** antes y después de 1, 8 y 25 islas, de día y de noche, más `refugio` de cerca.
- **Punto de decisión:** si Alejo no aprueba la dirección, se ajusta acá. Lo de calidad sirve igual aunque se descarte el resto.

### T2. Movilidad (opus, en paralelo con T3)

- **Archivos:** `ui/src/scene/index.ts`, `voxel-pan.ts`, `voxel-camera.ts`, `voxel-offscreen.ts` (nuevo, avisos de borde), `labels.css`; `ui/src/options.ts`, `motion-prefs.ts`, `styles.css`; `scripts/test-move.mjs`, `test-ambient.mjs`; `README.md`.
- **Contrato:** `offscreenGroups(islas, cámara, ventana) → { lado, ids, estadoMásUrgente, destino }[]`, pura. Un aviso agrupa las islas del mismo lado: «3 islas». Son botones con nombre accesible.
- **Detalles:** una pista breve la primera vez y la explicación fija en Opciones.
- **Límite conocido que hereda de T1:** a 640×400, con avisos y paneles, un nudo puede quedar tapado (`hub:general` en `tarea=paralelo`). No tiene agente, y T1 no sacrifica islas ni carteles por él (0063). Los avisos de borde tienen que contar también lo que está en cuadro pero tapado.
- **Corrimientos de la cámara que hereda de T1 (0063):** desde la vista general, el paneo puede llegar antes a su límite, porque la mira ya no está siempre en el medio; y la vista puede correrse un poco al reencuadrar si cambiaron los avisos del borde. T2 los revisa al rehacer el paneo.
- **Fallas de T1 que arregla T2 (0063):** con la ficha o el historial abiertos, los avisos del borde se corren y el encuadre los sigue; hay que medirlos en su lugar de siempre. Es AC31, y va junto con AC30. Falta una prueba de que la cámara al abrir la app ya cuenta los paneles (`panelsLate`), y que la espera común de mallas falle si vence.
- **Observaciones de la última revisión de T1 (ciclo 3):** el cartel de una isla que llega se mide en el primer cuadro en que se la ve (2 a 4 ms estimados, sin medir): medirlo antes, mientras está oculta. Y `layout.fresh` tiene que mover además una isla sin cambiarle el nombre. `perm.read` falla a veces con el teclado, también en `df56ed1`: encontrar la causa.
- **Descartado en T2 (29/12):** no mover la mira si la mejora es mínima. Se probó y escondía islas: 19 % de las vistas retenidas perdían una entera, a cambio de 1 % menos de recorrido (0066).
- **Pendiente para Alejo, fuera de T2:** en la vista general, sin ficha ni historial, la cámara se mueve cuando cambia quién habla. Que quede de verdad quieta necesita otro diseño, y elegir qué se resigna: seguir a quien habla o mostrar siempre la mejor vista.
- **Pendiente que deja T2: un cartel ya asentado puede saltar cuando otra isla flota hasta su lugar** (0044). En el caso `away.float` de `test-move.mjs`: 7 saltos sobre 262 carteles en 41 vistas, mirando 3 s cada una, y esos 7 no dependen de los avisos de borde; sin ningún aviso en toda la prueba, 6 de 262. La función que ubica los carteles es la misma que en `47b35de`, y allí también se la llama mientras las islas flotan. Arreglarlo cambia las reglas de los carteles, así que queda fuera de T2.
- **Criterios:** AC6 a AC12, y AC30 y AC31, obligatorios.

### T3. Base para islas grandes (opus, difícil, en paralelo con T2)

- **Archivos:** `voxel-mesh.ts`, `voxel-mesh.worker.ts`, `voxel-mesh-batch.ts`, `voxel-islands.ts`, `voxel-surfaces.ts`, `voxel-people.ts`, `voxel-preload.ts`, `baked-island.ts`, `baked/grid.mjs` y `grid.d.mts`, `scripts/islands/terrain.mjs`; `scripts/test-mesh.mjs`, `test-scene.mjs`, `test-people.mjs`.
- **No toca** `index.ts` ni `voxel-camera.ts`. Si necesita un cambio ahí, lo reporta y se hace al integrar.
- **Contrato:** `meshGrid(grid) → { niveles, tris, bytes }` y `heightAt(x, z)`, sin límite fijo de ancho. Agrega códigos de material para hoja naranja, hoja dorada y cristal al final de la lista, sin mover los existentes.
- **Criterios:** AC13 a AC16.

### T4. Repertorio, variantes y nudos (opus)

- **Primera tarea de pruebas, antes de tocar un shader (sale de T3, cerrado en `c786e22` por el tope de 2 ciclos):** `shader.values` da verde si alguien declara dentro de `main` una variable con el nombre de un `varying`, por ejemplo `float islandY = …` en vez de `islandY = …` (`voxel-surfaces.ts`). En la placa el `varying` queda sin escribir. Ningún shader de hoy lo hace y la app no está afectada. Está confirmado leyendo el código, sin correrlo.
  - **Arreglo:** en `run`, de `scripts/glsl.mjs`, no devolver una variable de `main` si hay una global con ese nombre: `if (slot in locals && !scopes[0].has(name))`.
  - **Prueba:** sumar ese caso a `shader.values-breaks`, en `scripts/test-scene.mjs`. Tiene que fallar antes del arreglo.
  - **Límites bajos, sin arreglar:** `glsl.mjs` omite los `#include` que no se le dan y no conoce los nombres que declaran; repetir uno, como `worldPosition`, solo falla en el navegador. También deja pasar tres cosas que nuestros shaders no usan: un `varying` de tipo `bool`, redefinir una función del lenguaje que la herramienta no conoce, como `round`, y un índice negativo en una rama que no se corre. El comentario de `shader.language` dice que todo lo que lista es inválido en la placa, y una parte es GLSL válido que la herramienta no conoce.
- **Archivos:** `voxel-recipes.ts` (tabla de roles; se borra `makeIsland`), `voxel-surfaces.ts`, `voxel-islands.ts`, `index.ts` (elección de diseño), `voxel-preload.ts`, `voxel-layout.ts` (`HUB_HALF` según el nudo de 40), `baked/roles.mjs` y `roles.d.mts`; `scripts/islands/index.mjs`, `landmarks.mjs` (torre, dragón, estatua, cristal, obelisco, portal), `scripts/islands/checks/*.mjs` (nuevos, uno por diseño), `roles/plaza.mjs`, archivos iniciales de los 5 diseños nuevos, `scripts/bake-islands.mjs`, `roles-sheet.mjs`; `test-roles.mjs`, `test-citadel.mjs`, `test-place.mjs`, `test-world.mjs`.
- **Deja listo para T5 y T6:** los 12 diseños registrados. Los nuevos empiezan con una versión simple, así cada grupo reemplaza solo sus archivos. Desde acá `landmarks.mjs` queda congelado.
- **Contrato:** `islandLook({ roleKey, agentId, main, hubTeam }) → { recipe, variant }`, pura. Compositor: `compose(seed, profile) → { grid, features }`, como hoy.
- **Cuidado:** `test-place` y `test-world` esperan hoy `refugio` para sesiones y roles ajenos. Para sesiones pasa a `vasallo`; un rol ajeno desconocido sigue en `refugio`, y el nombre del plugin sigue sin influir en la forma.
- **Tamaño viejo de cada isla:** todo diseño que crece, acá y en T6, agrega su tamaño anterior a `OLD_SIZES` (`voxel-layout.ts`). Sin eso, el piso del 80 % de Main no lo cuenta (0063).
- **Control nuevo al hornear (sale de T3):** los puentes salen del centro de la isla, el punto (0, 0), hacia afuera. Si ese punto cae fuera de la planta, el puente sale del aire. Hornear tiene que fallar, con el nombre del diseño y un mensaje claro, si no hay ningún bloque en la columna (0, 0). Ataque: una isla corrida, con todos sus bloques a un lado del centro. Vale también para T5 y T6.
- **Criterios:** AC5, AC17, AC18, AC19 en nudos.

### T5. Main, castillo (opus, difícil, en paralelo con T6)

- **Archivos:** `scripts/citadel/**`, `baked/roles/observatorio.rle`, `voxel-layout.ts`, `scripts/test-citadel.mjs`, `scripts/test-scene.mjs` (`layout.*`).
- **Entrega intermedia:** volumen sin detalle con capturas, para corregir proporciones antes de decorar.
- **Antes de empezar:** los datos de bloques en RAM admiten coordenadas de −128 a 127 desde T1 (ADR 0061), y el castillo del prototipo mide unas 184 celdas de alto. Hay que ampliarlos; hoy falla con un mensaje claro. **Resuelto en T3 (ADR 0059):** una isla que no entra en un byte por número usa dos.
- **Subida a la placa, sin resolver (sale de T3):** cada búfer sube entero en un cuadro. Con los 456.812 triángulos del prototipo, la malla cercana del castillo pesaría hasta 11 MB y su índice 5,5 MB, contra el límite de 4 MB por cuadro del ADR 0061. Hay que partir la subida, o medir el tirón y consultarlo. Son cálculos, no mediciones.
- **Criterios:** AC19, AC20, AC22, AC23, AC25, AC29.

### T6. Islas por grupos (en paralelo; cada grupo toca solo sus `roles/<diseño>.mjs`, `checks/<diseño>.mjs` y `.rle`)

- **T6a (opus):** `estudio`, `santuario`, `bastion`, `vasallo`. Arquitectura y estatuas.
- **T6b (sonnet):** `taller`, `banco`, `jardin`, `puerto`. Pueblo y naturaleza, con `refugio` como modelo.
- **T6c (sonnet):** `radar`, `archivo`, `puesto`. Picos, ruina y bosque.
- **Contrato:** planta hasta 80×76, altura hasta 92, hasta 110.000 triángulos, frente despejado para 8 personas, sin rojo decorativo. Una pieza que falte en `landmarks.mjs` se escribe dentro del propio diseño.
- **Criterios:** AC19, AC20, AC21, AC23. Alejo aprueba con lámina y capturas de cerca, grupo por grupo.

### T7. Puentes y magia con vida (opus)

- **Archivos:** `index.ts`, `voxel-life.ts`, `voxel-surfaces.ts`, `voxel-motion.ts`, `voxel-events.ts`; `scripts/test-motion.mjs`, `test-ambient.mjs`, `test-labels.mjs`.
- **Entrega:** puentes con enredaderas y flores blancas, cristales y runas que laten, fuego, portal del relevo, espuma de cascadas. Los avisos que viajan por los puentes se siguen leyendo.
- **Criterios:** AC24 a AC27.

### T8. Cierre (sonnet)

- **Archivos:** `scripts/capture-web.mjs`, `scripts/measure-*.mjs`, `docs/visual-target.md`, `docs/decisions/`, `docs/lessons-learned.md`, `README.md`.
- **Entrega:** suites completas una vez, medición larga una vez, capturas finales y limpieza de código muerto.
- **Dos fallas viejas que dejan una isla sin aparecer (salen del tester de T3; ya estaban en 47b35de y no se arreglaron ahí):**
  - **`skipWorker()` con el worker ocupado** (`voxel-mesh-source.ts`). Caso: se pide un diseño, el worker lo está preparando, se llama a `skipWorker()` y después el worker falla, contesta basura o no contesta. La falla se ignora, porque el worker ya figura como descartado, y nadie prepara ese diseño. **Hoy una persona no puede verlo:** `index.ts` llama a `skipWorker()` una sola vez, en el arranque, cuando todas las mallas siguen en memoria y todavía no se le pidió ninguna a ese worker.
  - **Un error de `render` a mitad de una subida** (`stage`, en `voxel-islands.ts`). Caso: `renderer.render` lanza una excepción mientras sube una malla. Las subidas de ese cuadro ya salieron de la cola y no vuelven: el diseño queda incompleto, sus islas no entran en la escena y nadie lo pide de nuevo. Solo se recupera al perder el contexto gráfico o reabrir la app. **Hoy una persona podría verlo solo si `render` lanza justo en ese momento:** no se conoce una causa real y se provocó únicamente en una placa simulada. Por lectura del código, perder el contexto no pasa por acá; quedarse sin memoria de placa no debería, sin probar.
- **Criterios:** todos; en especial AC28.
- **Pendiente que deja T2: `perm.read` falla a veces con el teclado** (también en `df56ed1`). No se arregla en T2 porque toca `ui/src/panel.ts`.
  - **Qué pasa:** la tecla Fin, apretada apenas aparece el pedido, llega a la página pero no desplaza el texto, ni 3 s después. En los registros del 27/12, 5 de 80 veces con cuatro navegadores a la vez. Un mensaje «mandó …:false» es consecuencia: con «Aprobar» apagado, Tab cae en «Rechazar».
  - **Es para el lado seguro:** «Aprobar» sigue apagado, y una segunda Fin funcionó en las 5.
  - **Causa probable, sin comprobar:** Chromium descarta el desplazamiento animado si el diálogo recién creado todavía no se pintó. Por lectura del código se descartaron el reloj falso y la guarda de clics.
  - **Cómo repetirlo:** `node scripts/test-card.mjs perm.read` en cuatro procesos a la vez, al menos 80 pedidos en total, apretando Fin apenas aparece cada uno. Contar los que siguen sin desplazarse a los 3 s.
  - **Arreglo posible, sin probar:** que el diálogo maneje Fin, Inicio y las teclas de página como ya lo hace su pie (`keysFrom` en `panel.ts`).

Al cerrar cada tramo, tester y reviewer a la vez. No hay cambios de permisos, secretos ni datos guardados, salvo la preferencia de arrastre, así que no hace falta el security reviewer.

## Riesgos

| Riesgo | Qué se hace |
|---|---|
| Más consumo en reposo, en batería | Se mide en T1, no al final. Tope de 1,7 veces y salidas en orden |
| El resultado final no llega al nivel de las referencias | T1 y el volumen de T5 se aprueban antes de construir el resto |
| El árbol o la torre tapa a la persona o el cartel | Frente despejado por contrato, AC23 y AC24 |
| El gesto nuevo molesta por costumbre | Opción para volver al anterior |
| Muchas pruebas guardan huellas del aspecto actual | Solo se actualizan junto con capturas aprobadas; nunca se aflojan umbrales |
| Trabajo en paralelo choca en `index.ts` | Lo toca un solo tramo a la vez |
| Con el castillo, la vista general deja más islas afuera | Avisos de borde (AC9) y encuadre revisado en T5 |

## Decisiones para Alejo

1. **¿Arrastrar mueve el mapa y el botón derecho gira?** Hoy es al revés, y el movimiento «solo lateral» lo elegiste vos el 21/12. Recomiendo cambiarlo, con una opción para volver. Incluye que la cámara no regrese sola después de moverla.
2. **¿Aceptás más consumo a cambio de la calidad?** Hasta 1,7 veces el uso de placa de video en reposo y hasta 80 MB más de memoria. Recomiendo que sí, y confirmarlo con la medición de T1.
3. **¿Te convence el reparto de diseños por rol?** Se puede cambiar cualquiera sin costo hasta empezar T4. Recomiendo dejarlo así.

Para arrancar T1 solo hace falta la 2.

Respuesta del 28/12/2026, «si a las tres, cerrá la app cuando haga falta»: se cierra la app para la medición final de T1, quedan los tonos nuevos del agua en todas las islas (0057) y se acepta el caso de dos equipos sin dirección, 413 mudanzas contra 403 (0062). Los topes no cambian.

## Qué quedó sin comprobar

- El repertorio completo y su memoria: son estimaciones a partir de dos islas y el castillo.
- El consumo en reposo de la app instalada con el mundo nuevo.
- El comportamiento en otra placa de video. La medición es de una sola notebook.
- La noche con el aspecto nuevo: el prototipo se miró de día.
- El gesto de dos dedos en el touchpad real: se probó con eventos simulados.
