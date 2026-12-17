# F5 · Escala, niveles de detalle y sombra enfocada

Base `visual/f4` en `79ee542`. Alcance D8 y D9 del [plan visual](../plan-visual-islas.md). Escalar las bases horneadas y conservar las construcciones existentes durante esta fase. La arquitectura nueva corresponde a F6–F8.

| Criterio | Aceptación |
| --- | --- |
| Escala | Planta horneada de Main de **96×80**. Las otras siete recetas quedan entre **40 y 56** por lado. Verificar 12 islas, separación positiva de sus bases y que Inicio encuadre Main, el agente activo y su ruta. |
| Presupuesto de 12 islas | En `overview`, **≤1.500.000** triángulos y **≤150** llamadas con el pase de sombra. El worker malla las ocho recetas y sus niveles en **≤1.500 ms**. Un alta completa consume **≤16 ms** del hilo principal. |
| Recursos de V-AC12 | En Windows, medir un proceso release aislado y sus descendientes con 12 islas. **≤500 MB privados**, CPU por defecto **≤3 %**, trabajando con ambiente 0 **≤1 %**, en reposo con ambiente 0 y minimizada **≤0,3 %**. Registrar el contador de cuadros en **30 s** sin eventos. |
| V-AC18 | Cada receta ofrece pasos **1, 2 y 4**. F3 muestra `lod near/mid/far` y `tris`. Capturar **5 cuadros** de acercamiento con un cambio de nivel y verificar transición gradual, sin rebotar en un umbral ni dejar cuadros activos al terminar. |
| Sombras | Un mapa de **2.048×2.048** centrado en la isla enfocada, con radio **1,2×** el de la isla. Solo esa isla proyecta y recibe sombra directa. Revisar bordes de bloque nítidos en `island-close`. |
| Capturas | Guardar las cuatro poses con **12 islas**, `target/qa-visual/f5.png` y la secuencia de acercamiento. Mantener disponible el visor experimental de F4. |

El horneado produce terreno por receta con semillas fijas. El worker combina el terreno con las construcciones actuales y reduce la grilla en pasos de 2 y 4. Cada isla reutiliza la geometría y conserva tinte, corte y sombra enfocada. El nivel lejano toma un promedio de color por material. Elegir el nivel según la proyección con histéresis y hacer la transición con un tramado complementario de duración finita.

Usar un fixture de 12 roles para las capturas y una sesión aislada para la medición release. Separar los recuentos observados del render, las mediciones de tiempo real y cualquier criterio que quede bloqueado por el entorno.

## Evidencia del fixture de 12 islas

| Comprobación | Resultado |
| --- | --- |
| Escala y encuadre | Main de 96×80. Las siete bases satélite van de 40 a 56 por lado. `overview` dio `main=ok active=ok route=ok`. |
| `overview` | **77.957 triángulos**, **31 llamadas** y **0/6/6** islas en niveles near/mid/far. El mallado dio 956,2 ms en esa captura y hasta 1.017,1 ms entre las cuatro poses finales. |
| Acercamiento | F3 mostró los tres niveles y los triángulos. Las dos secuencias de cinco cuadros recorrieron far→mid y mid→near, con mezcla aproximadamente 0/25/51/76/100 %. El contador permaneció quieto 30 s con el reloj de prueba después del movimiento. |
| Sombra | `island-close` enfocó Architect con un mapa de 2.048 y 0,0449 bloques por texel. La vista de cerca mostró una sola isla en near y la inspección confirmó bordes de sombra definidos. |
| Alta completa | **Falla** el límite de 16 ms. Main dio **16,6 ms** con reloj real en Edge headless. El máximo de las 11 altas restantes fue **11,9 ms**. |

Las bases comprimidas se embeben en el worker para evitar solicitudes de grillas en el release bajo la CSP de Tauri. El tramado opera solo mientras cambia un nivel. La vista cercana reserva el nivel completo y la sombra para la isla en foco.

`node scripts/bake-islands.mjs --roles --check` verifica las ocho bases. `node scripts/capture-web.mjs --fase f5 --fixture lod` reproduce las capturas de 12 islas. En desarrollo, `/?fixture=lod&pose=overview&staged=1` permite incorporarlas individualmente con `window.__ao.setCount(n)` y consultar los tiempos en `window.__aoScene.stats().adds`.

## Medición release en Windows

Ejecutable local con frontend embebido, escenario `lod` del simulador y perfiles separados de WebView2. Cada corrida mide durante 60 s el PID del ejecutable y sus descendientes con `scripts/measure-resources.ps1 -ProcessId <pid> -Seconds 60 -SampleMemory`. F3 confirmó 12 islas. Con ambiente 0, la sesión activa tenía 12 marcas de trabajo y la de reposo tenía cero.

| Modo | CPU | Memoria privada al final | Pico privado muestreado |
| --- | ---: | ---: | ---: |
| Por defecto | 0,11 % | **583,9 MB** | 712,6 MB |
| Trabajando con ambiente 0 | 0,09 % | **510,2 MB** | 638,1 MB |
| Reposo con ambiente 0 | 0,09 % | **514,6 MB** | 644,5 MB |
| Minimizada | 0,05 % | **505,1 MB** | 510,1 MB |

El release por defecto dio 74.086 triángulos, 31 llamadas y 333,5 ms de mallado. Los cuatro modos pasaron el límite de CPU y excedieron el de memoria. En reposo con ambiente 0, F3 mostró 4 cuadros antes y después de la ventana de 60 s. Pasaron el build de Vite, el build release, `test:world` y `test:chat`. El visor experimental reprodujo las métricas de F4.

**F5 queda abierto.** La memoria supera los 500 MB y la primera alta supera los 16 ms en la corrida registrada. No se inicia F6.
