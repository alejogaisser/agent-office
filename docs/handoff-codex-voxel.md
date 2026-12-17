# Agent Office · Mundo voxel de islas flotantes · Handoff para Codex

**Qué es.** El usuario eligió «Islas flotantes» (y descartó «Onda neural»), pero **no en low-poly**: tiene que ser voxel o pixel, estilo Minecraft. La pantalla nueva es **una sola visualización grande de las islas, a pantalla completa y con shaders**. **No hay GUI arriba**: ni barra superior, ni navegación, ni fila de marca, ni paneles, ni pestañas, ni tarjetas, ni slides. La protagonista es **la expansión**: a medida que se lanzan agentes, el archipiélago crece hacia afuera y se ven las uniones entre las islas. Lo único fijo es:
- un bloque chico en una esquina, con letra Minecraft, que muestra los timers y el uso;
- un engranaje chico;
- un botón chico de historial;
- un selector de sesiones mínimo, que solo aparece cuando hace falta.

El chat Story Mode son cajas pasajeras dentro del mundo. No es otro lab ni una reescritura de la app: es la app actual con otra capa visual.

**Rama.**
- Trabajás en `C:\dev\agent-office-graphics`, en la rama nueva `voxel-islas`. La sacás de `fase1-ui-limpia` en el hash que Claude publique como «C0 contrato <hash>».
- La nota de coordinación es `C:\Users\ASUS\OneDrive\Desktop\Alejo Gaisser\Proyectos\Agent Office\Coordinación Claude-Codex.md`: entradas fechadas, sin borrar nada, reglas 9-11.
- No hagas merge a `main` ni push. Claude une tu rama de forma local.

**Tus archivos** (Claude no los toca):
- `ui/index.html`, `ui/src/styles.css`, `ui/src/tokens.json`, `ui/src/theme.ts`;
- `ui/src/scene/**`: lo reemplazás; la entrada es `ui/src/scene/index.ts` con `createWorld(canvas, overlay): WorldApi`;
- `ui/src/hud.ts` (`createHud(root): HudApi`), `ui/src/chat.ts` (`createChat(root): ChatApi`) y `ui/src/portraits.ts`;
- `ui/src/fonts/*`: la fuente y `OFL.txt`;
- `ui/src/debug.ts`, y el DOM y las clases de `usage-panel.ts` y `options.ts`;
- `scripts/check-tokens.mjs` y `scripts/capture-window.ps1`;
- `docs/decisions/0026-voxel-islands-visual.md`, que reemplaza a 0020 en lo visual y a la regla «sin texturas», y la línea Status de 0020.

**No toques** `main.ts`, `view-models.ts`, `world-api.ts`, `types.ts`, `ipc.ts`, `panel.ts`, `control.ts`, `perm-card.ts`, `crates/` ni `src-tauri/`. Si necesitás un cambio ahí, pedilo en la nota con la firma.

**Contrato.** Está en `ui/src/world-api.ts` y `ui/src/view-models.ts` (los tipos `WorldModel`, `IslandModel`, `HotbarModel`, `ChatLine` y `WaitDialog`, y las interfaces `WorldApi`, `HudApi` y `ChatApi`). El detalle está en la sección «Contrato» de `docs/plan.md`.
- `relay("spawn")`: el paquete va del padre a la isla.
- `relay("report")` o `relay("return")`: el paquete va de la isla al padre, y el destino late al recibirlo.
- `fixtureOnly:true`: un tramo entre hermanos que solo existe en el fixture. Dibujalo, pero nunca lo inventes para datos reales.
- Las opciones de una espera las dibuja Claude. Llamá a `choices(host)` dentro de la caja del diálogo y no reimplementes Aprobar ni Rechazar.

**Caso reproducible.**
- Sin el core: `npm --prefix ui run dev`, y abrir `http://localhost:5173/?fixture=islas&loop=1`. En ≤120 s pasa todo esto:
  - Main lanza al Architect y el Architect vuelve;
  - Main lanza al Coder en segundo plano;
  - el Coder lanza al Tester y pasa los 100 k tokens;
  - el Tester vuelve al Coder y el Coder vuelve a Main;
  - hay un tramo `fixtureOnly` entre hermanos;
  - hay una pregunta y el fin del turno.
- Con el core: `node scripts/simulate.mjs --root $tmp --scenario islas --hold`, y la app con `AGENT_OFFICE_CLAUDE_DIR=$tmp`.
- Para medir presupuestos: los escenarios `static`, `multi-team` y `overflow` del mismo simulador.

**Lo que tiene que verse.**
1. **Islas.**
   - Main es la isla central y la más grande, con una torre u observatorio que se reconozca de un vistazo. Su cartel muestra el título y cuánto lleva (`title` y `elapsedText`).
   - Cada subagente real tiene su isla, según `roleKey` (architect, engineer, tester, debugger, docs, explore…). Aparece al lanzarlo, con una animación corta de bloques, y se apaga cuando termina.
   - Las islas se distinguen sin leer: terrazas, árboles cúbicos, una construcción propia de cada rol, faroles y cascadas de bloques.
2. **Reglas voxel.**
   - El cubo es la unidad del mundo: nada de curvas, superficies suaves ni biseles. Los bordes son escalonados.
   - Las texturas son **propias**, de 16x16 por cara (pasto, tierra, piedra, madera, agua, farol, ventana…). Nada de assets de Minecraft.
   - `NearestFilter` en mag y min, y `generateMipmaps=false`.
   - **Sin** postproceso pixelado sobre geometría lisa.
   - Las rutas son puentes o rieles de bloques. El paquete es un cubo que brilla.
3. **Luz tipo shaders.**
   - Sol cálido, bajo y lateral (≤30°), sombras duras entre los bloques, niebla por profundidad, un brillo tenue en las ventanas y agua que se mueve y brilla.
   - La paleta del paisaje no se confunde con los estados: el rojo de acento es solo para «trabaja», el gris para «espera» y la tilde blanca para «terminado».
   - Las etiquetas y los números son **nítidos**: van en DOM encima del canvas, no en el pixel art.
4. **Expansión y relevos.**
   - Cuando Main delega (con `relay("spawn")` hacia una isla nueva), la isla nueva aparece de forma visible: sube o se arma bloque por bloque. Al mismo tiempo, su puente o ruta se construye desde la isla padre. Después viaja el paquete.
   - Las islas nuevas se ubican hacia afuera, en anillos alrededor de su padre: un sub de un sub queda más lejos.
   - En el handback, el paquete vuelve por el puente y el destino late.
   - Las islas terminadas se apagan. Las demás rutas quedan tenues.
   - Con movimiento reducido, la isla y el puente aparecen completos en un solo render.
5. **HUD mínimo** (nada arriba, nada que tape el centro).
   - **Bloque de esquina**, fijo, cuadriculado y con la fuente pixel. Lo arma `CornerModel`:
     - el timer de la sesión;
     - el agente activo y cuánto lleva;
     - los tokens;
     - la ventana de 5 h, solo si se conoce.
     - Tocarlo abre la capa de Consumo.
   - **Selector de sesiones**: casilleros chicos tipo inventario, en otra esquina, que aparecen solo si `HotbarModel.visible`. Cada casillero late si trabaja, muestra cuánto lleva y un «!» si espera algo. Un click cambia de mundo. Tiene un casillero «pausa» con las sesiones terminadas, cada una con «Dar por terminada».
   - Un **engranaje** chico (Opciones) y un **botón de historial** chico. Sin campana.
   - La fuente pixel tiene que ser libre y estar guardada en el repo. El usuario aceptó **Monocraft** (OFL 1.1). Press Start 2P (OFL 1.1) queda solo si a Monocraft le faltan glifos. Comprobá que tenga `áéíóúñ¿¡«»·` y guardá su `OFL.txt` original.
6. **Chat estilo Story Mode, dentro del mundo.**
   - `say()` muestra una caja **pasajera**: el diálogo cuadriculado, el retrato voxel de la cara (según `roleKey`), la etiqueta con el nombre y el texto que se escribe solo (instantáneo con movimiento reducido).
   - La caja se desvanece sola unos 6 s después de terminar de escribirse. Si llegan varias, se encolan.
   - La cámara va suavemente a la isla de quien habla.
   - **No hay panel de chat fijo.** El historial va detrás del botón chico, oculto por defecto (`toggleHistory`), y reemplaza a la timeline.
   - Las esperas son diálogos que **no** se desvanecen hasta que se decide. Muestran las opciones que dibuja Claude.
7. **Ventana baja.** Con tamaños chicos, Main, el agente activo y su ruta siguen siendo legibles.

**Criterios (V-AC).**
- Los criterios marcados «(enmendado por 0028)» siguen la [decisión 0028](decisions/0028-islas-grandes-camara-libre.md) y se verifican a medida que llegan las fases de [docs/plan-visual-islas.md](plan-visual-islas.md); F11 los verifica todos.
- **V-AC1 Solo voxels.** (enmendado por 0028)
  - Comprobar: `rg -n "SphereGeometry|CylinderGeometry|ConeGeometry|TorusGeometry|CapsuleGeometry|ExtrudeGeometry|bevel|EffectComposer|RenderPixelatedPass" ui/src/scene`, y abrir F3.
  - Pasa: 0 resultados, y F3 muestra `voxels <n> islands <m>`. Toda la geometría sale de caras de cubo unitario, en mallas o `BoxGeometry(1,1,1)` instanciada.
- **V-AC2 Texturas propias.** (enmendado por 0028)
  - Comprobar: el código y DevTools.
  - Pasa:
    - cada textura es de 16x16 en `DataArrayTexture`, con `NearestFilter` al ampliar y `NearestMipmapLinearFilter` al achicar;
    - existe `ui/src/scene/TEXTURES.md` con la autoría;
    - no hay archivos de Minecraft.
- **V-AC3 Identidad de las islas.**
  - Comprobar: una captura por rol (≥6), con las etiquetas ocultas (F4).
  - Pasa: F3 muestra un `recipeId` distinto por rol, y el usuario las distingue sin leer.
- **V-AC4 Main.**
  - Pasa:
    - Main mide ≥2× la altura de cualquier otra isla;
    - el título y el tiempo de su cartel son iguales a los de `WorldModel`.
- **V-AC5 Luz y paleta.** (enmendado por 0028)
  - Comprobar: `node scripts/capture-web.mjs` en la pose `hero`, sin trabajo y con trabajo.
  - Pasa:
    - sol con sombra en la isla en foco, niebla clara y AO visible en los rincones;
    - `accentPct` ≤0,3 sin trabajo y >0 con trabajo (el latido).
- **V-AC6 Relevos.**
  - Comprobar: F con F3 (`packets` y `pulses` son acumulativos).
  - Pasa:
    - cada `relay` crea 1 paquete en el sentido correcto, que llega en ≤1,5 s, y 1 latido en el destino;
    - las otras rutas quedan tenues;
    - el tramo entre hermanos aparece solo con `fixtureOnly`.
- **V-AC7 Etiquetas.** (enmendado por 0028)
  - Pasa:
    - las etiquetas son DOM, con la fuente pixel y en px enteros;
    - F3 muestra `labels overlap=0`;
    - ninguna etiqueta visible para una isla detrás de la cámara o tapada por otra.
- **V-AC8 Sin GUI arriba y selector mínimo.**
  - Comprobar: F con una sesión, después con 2 sesiones trabajando, después con una en pausa; usarlo con teclado y con click.
  - Pasa:
    - no hay ningún elemento fijo en la franja superior central, ni barra, ni nav, ni marca; el canvas ocupa el 100 % de la ventana;
    - con una sola sesión trabajando y ninguna en pausa, el selector no está en el DOM;
    - con ≥2 sesiones trabajando o alguna en pausa, aparece en una esquina y ocupa ≤12 % del área de la ventana;
    - tiene `role="toolbar"` con flechas, y cada casillero un `aria-label` como «<título>: trabajando, lleva 12 min»;
    - el click cambia de mundo en ≤1 s;
    - «Dar por terminada» llama a `onDismiss`;
    - el foco se restaura por `data-fid`;
    - el engranaje abre Opciones y no hay campana.
- **V-AC9 Chat pasajero.**
  - Comprobar: F.
  - Pasa:
    - cada `say()` muestra una caja que se escribe sola, llama a `focus` y desaparece del DOM ≤8 s después de terminar de escribirse;
    - si no hay cajas, no queda ningún panel de chat visible;
    - el historial está oculto al arrancar, se abre con el botón (`aria-expanded`) y tiene todas las líneas;
    - la espera muestra las opciones de `choices(host)` y no se va hasta que se decide;
    - con movimiento reducido, el texto aparece entero y no hay animaciones.
- **V-AC10 Fuente local.**
  - Comprobar: que exista `ui/src/fonts/OFL.txt`; `rg -n "https?://" ui/src --glob "!**/OFL.txt"` (salvo el namespace SVG); `node scripts/check-tokens.mjs`.
  - Pasa:
    - `@font-face` aparece solo para ese archivo;
    - no hay URLs externas;
    - salen 3 líneas `ok`.
- **V-AC11 Ventana baja.** (enmendado por 0028)
  - Comprobar: tamaños 1200x600, 900x600 y 1670x940.
  - Pasa:
    - F3 muestra `fit main=ok active=ok route=ok`;
    - el bloque de esquina, el selector y las cajas de chat no tapan a Main ni al agente activo;
    - vale en la pose general (tecla Inicio) y cuando la cámara vuelve sola; si el usuario movió la cámara, la app no se la saca.
- **V-AC12 Presupuestos.** (enmendado por 0028)
  - Comprobar: build release y `measure-resources.ps1 -ProcessId <pid> -Seconds 60`.
  - Pasa:
    - CPU ≤3,0 % con el ambient por defecto, ≤1,0 % trabajando con `ambientFps:0`, ≤0,3 % en reposo con `ambientFps:0` y ≤0,3 % minimizada;
    - `privateMB` ≤500;
    - F3 `calls` ≤150, sombra incluida;
    - ≤16 ms en el hilo principal por isla nueva;
    - mallado de las 8 recetas en el worker ≤1.500 ms;
    - ≤1,5 millones de triángulos en la pose general con 12 islas;
    - los límites de CPU se miden sin tocar la cámara (mientras se mueve, sin límite);
    - `frames` quieto durante 30 s de reposo.
- **V-AC13 Capturas** (enmendado por 0028), en `target/qa-voxel/`:
  1. vista general, a 1670x940;
  2. un acercamiento donde se vean los bloques y los píxeles;
  3. una secuencia de 5 frames de un relevo: lanzar, paquete, latido, informe, vuelta;
  4. la ventana baja, a 900x600;
  5. `hero`, `main-close` e `island-close` en `target/qa-visual/`, con `scripts/capture-web.mjs`.
- **V-AC14 Accesibilidad.** (enmendado por 0028)
  - Pasa:
    - `CONTRAST ok` para el HUD y el chat;
    - el texto siempre va sobre una placa, nunca directo sobre una textura;
    - el anillo de foco es de 2 px y se ve;
    - la cámara se maneja con teclado (flechas giran, + y − el zoom, Inicio vuelve);
    - con movimiento reducido no hay inercia, ni vuelos de cámara, ni viento.
- **V-AC15 Expansión.** (enmendado por 0028)
  - Comprobar: F con F3 (`expansions` es acumulativo) y una captura de 5 frames del lanzamiento del Tester desde el Coder.
  - Pasa:
    - cada isla nueva suma 1 a `expansions`;
    - la isla sube con un corte en altura en 0,6 a 2 s, mientras el puente crece desde su padre (en los frames se ve un puente parcial);
    - el paquete sale cuando el puente está completo;
    - el sub de un sub queda más lejos de Main que su padre;
    - al terminar, la isla se apaga y no desaparece;
    - las islas que pasan `max_done_shown` se archivan;
    - con movimiento reducido, la isla y el puente aparecen completos en 1 render.
- **V-AC16 Bloque de esquina.**
  - Comprobar: F, y comparar con `cornerModel` (DevTools: `window.__ao`).
  - Pasa:
    - usa la fuente pixel, en una esquina y con un tamaño ≤8 % del área de la ventana;
    - el texto coincide con `CornerModel` (sesión, activo, tokens y 5 h; esta última línea falta si `windowText` es `null`);
    - los timers se actualizan al menos una vez por minuto sin forzar frames de la escena;
    - tocarlo abre la capa de Consumo, que tiene «Volver» y responde a Escape.

- **V-AC17 Cámara.** (nuevo, 0028)
  - Pasa:
    - giro de 360° e inclinación entre 10° y 80°;
    - la cámara nunca entra en una isla;
    - doble clic acerca a la isla en 0,8 s, e Inicio vuelve a la pose general;
    - si el usuario no tocó la cámara en 8 s, la cámara puede ir sola a quien habla.
- **V-AC18 Detalle según la distancia.** (nuevo, 0028)
  - Pasa:
    - hay tres niveles por receta;
    - F3 muestra `lod near/mid/far` y `tris`;
    - el cambio de nivel no se nota en una secuencia de 5 cuadros de acercamiento.

**Conservar:**
- las aprobaciones, por `choices(host)`;
- el historial, en el chat;
- el detalle de consumo, con `usagePanel` en la capa de Consumo y sin anillos;
- Opciones.

**Cierre.** Tu carril termina cuando V-AC1 a V-AC18 pasan en tu rama, con el fixture y con el simulador, y publicás «V listo <hash>» en la nota.
