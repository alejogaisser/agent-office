# F11 · QA final en Windows

Base inicial `origin/visual/f10` (`6af51ad`, PR #18). Ejecutar el release Tauri con WebView2 y sesiones sintéticas aisladas de los datos personales. Guardar capturas, secuencias, datos crudos y logs en `target/qa-visual/f11/`. Aplicar [el handoff](../handoff-codex-voxel.md), [F11](../plan-visual-islas.md), las decisiones 0028 a 0030 y [F10](f10-plan.md).

| Criterio | Medición y condición de aceptación |
| --- | --- |
| V-AC1 · Voxels | Buscar geometría curva y postproceso con el patrón del handoff. Revisar caras de cubo y cajas unitarias en la escena. Confirmar `voxels … islands …` en F3. |
| V-AC2 · Texturas | Revisar atlas de 16×16, `DataArrayTexture`, `NearestFilter` y `NearestMipmapLinearFilter`. Revisar inventario y autoría en `TEXTURES.md`. |
| V-AC3 · Identidad | Capturar al menos seis roles con F4 y comprobar un `recipeId` distinto por rol. Pedir a Alejo que los identifique en las capturas. |
| V-AC4 · Main | Comparar la altura de su receta con el máximo de las demás, con mínimo 2×. Comparar título y tiempo del cartel con el modelo y el fixture. |
| V-AC5 · Luz y paleta | Inspeccionar sol, sombra en foco, niebla y AO. Medir el recorte del canvas en `hero`, con y sin trabajo, con los límites del handoff. Revisar también día y atardecer. |
| V-AC6 · Relevos | Registrar lanzamiento, trayecto, latido, informe y vuelta, con dirección y tiempos. Comprobar un paquete y pulso por relevo, llegada ≤1,5 s, otras rutas tenues y el tramo hermano exclusivo del fixture. |
| V-AC7 · Etiquetas | Leer `labels overlap=0` en F3 en cada pose, revisar estilos DOM y tomar vistas con islas detrás de la cámara y con oclusión. |
| V-AC8 · Selector | Probar una sesión, múltiples y una pausada. Verificar franja superior, cobertura del canvas, selector ausente o ≤12 %, roles y nombres accesibles, flechas, clic ≤1 s, terminar, retorno de foco y engranaje. |
| V-AC9 · Chat | Cronometrar escritura y retiro ≤8 s, revisar seguimiento, historial completo, espera persistente hasta responder y texto inmediato con movimiento reducido. |
| V-AC10 · Fuente | Revisar OFL, `@font-face` y URLs. Ejecutar `node scripts/check-tokens.mjs` y guardar sus tres comprobaciones. |
| V-AC11 · Ventana baja | Capturar 1200×600, 900×600 y 1670×940. Revisar `fit main=ok active=ok route=ok`, solapamiento por HUD, retorno automático y prioridad del control manual. |
| V-AC12 · Recursos | Ejecutar `measure-resources.ps1 -ProcessId <pid> -Seconds 60 -SampleMemory` en reposo y con órbita, con el perfil y la escena registrados. Registrar p50/p95 de intervalos de cuadro, GPU del árbol de procesos, RAM y CPU. Con 12 islas leer llamadas, triángulos y tiempos de alta y mallado disponibles. Revisar reposo de 30 s con ambiente apagado y cadencia de D12. Los límites de CPU y RAM están suspendidos en F11 por instrucción del dueño. Los demás umbrales se comparan con 0028. |
| V-AC13 · Capturas | Usar `capture-window.ps1 -ProcessId <pid>` para hero, isla de cerca, Main de cerca y general, día y atardecer. Agregar ventana 900×600 y secuencia de cinco cuadros del relevo. Registrar la aprobación de Alejo como condición de cierre. |
| V-AC14 · Accesibilidad | Revisar contraste, placas y anillo visible de 2 px. Probar flechas, +, − e Inicio. Verificar que movimiento reducido suprima inercia, vuelos y animaciones continuas. |
| V-AC15 · Expansión | Registrar cinco cuadros del Tester desde Coder. Cronometrar 0,6–2 s, contar expansión, verificar corte, puente parcial, salida del paquete, distancia al padre, isla terminada y archivo por límite. Repetir con movimiento reducido. |
| V-AC16 · Esquina | Medir ≤8 % de área y cotejar datos con el modelo. Verificar actualización de 1 min sin redibujar la escena, apertura de Consumo, Volver y Escape. |
| V-AC17 · Cámara | Observar giro completo, límites de inclinación 10°–80° y zoom sin colisión. Medir inercia, acercamiento por doble clic en 0,8 s, Inicio y seguimiento tras 8 s de inactividad. |
| V-AC18 · LOD | Confirmar tres niveles por receta, registrar `lod near/mid/far` y `tris` en F3 y revisar cinco cuadros cruzando un umbral de acercamiento. |
| F10 · Animación | Observar flotación, hojas, cascadas, personajes caminando, sentados con «!» y dormidos, y pájaro con paquete. Probar los tres controles de Opciones → Animación. Según 0030, «Mundo vivo» y «Personajes» congelan su contenido, «Giro automático» detiene la órbita y los eventos puntuales saltan al final con movimiento reducido o ambiente apagado. |

Registrar resultados parciales cuando falten observaciones, y asociar cada bug confirmado con pasos y captura. El cierre de F11 requiere los criterios satisfechos y la aprobación de Alejo para V-AC13.
