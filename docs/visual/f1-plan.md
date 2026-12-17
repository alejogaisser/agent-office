# F1 · Cámara orbital en perspectiva

Base `visual/f0` en `e1d147d`. Dos capturas consecutivas de F0 en Edge local dieron los mismos hashes y 37 llamadas de dibujo en ambas poses para el fixture de 4 islas. F1 aplica D1 y D2 de [plan visual](../plan-visual-islas.md).

| Criterio | Aceptación y medición |
| --- | --- |
| V-AC17 | FOV de 35°, un giro completo de 360° sin límite de azimut, elevación de 10° a 80° y zoom orbital de 15 a 600 unidades con distancia de seguridad. Cero posiciones de cámara dentro de islas al girar, acercar o volar. Doble clic sobre una isla alcanza su pose en 800 ms con tolerancia de un cuadro a 60 Hz. Inicio devuelve a la vista general. El seguimiento de un nuevo hablante solo se habilita después de 8.000 ms sin intervención. |
| V-AC11 | A 900×600, 1200×600 y 1670×940, la vista general y el seguimiento automático muestran `main=ok active=ok route=ok`. Comprobar también que HUD y chat no tapen Main ni al agente activo. Una actualización durante el control manual no mueve la cámara antes de que venza el plazo de inactividad. |
| V-AC7 | Las 4 poses muestran `labels overlap=0`. Ningún rótulo visible con su ancla detrás de la cámara o tapada por otra isla. |
| Presupuesto | En el mismo punto del fixture, `calls ≤37` en las 4 poses. Tras 30 s de soltar la cámara en una escena sin eventos, el contador `frames` permanece fijo. |
| V-AC14 y evidencia | Flechas giran, + y − acercan o alejan, Inicio restablece; con movimiento reducido hay 0 cuadros de inercia o vuelo. Capturar las 4 poses con el script e incluir `target/qa-visual/f1.png` como copia de `f1-hero.png`. |

Usar OrbitControls para ratón y gestos, con foco de teclado limitado al canvas para convivir con los controles del panel. Resolver el encuadre con las esquinas de las islas y los puntos de las rutas en el frustum de perspectiva. Mantener la orientación al seguir al hablante y separar la pose manual de la automática para respetar el control del usuario.

Asegurar la distancia de cámara con las cajas de las islas y probar oclusión y selección en CPU con rayos. El reparto usa radios que encierran la planta y separaciones en el mundo, así funciona con cualquier azimut. La escena dibuja mientras cambia la cámara, se construye una isla o viaja un paquete. El reposo congela el ambiente para satisfacer el límite de cuadros de F1.

Alcance de código en `ui/src/scene/`, foco del canvas en `ui/src/styles.css` y capturas en `scripts/capture-web.mjs`. La configuración de Playwright local vive en `target/`. Verificar typecheck, build y escenarios de cámara en Playwright.

## Evidencia

| Criterio | Resultado con el fixture de Playwright en Edge |
| --- | --- |
| V-AC17 | FOV 35°, giro acumulado 360°, elevación 10°–80°, zoom entre 21,89 y 600 unidades en el recorrido probado. Cero colisiones durante giro, zoom y vuelo. El primer muestreo del vuelo completo fue a los 816 ms. El encuadre manual se mantuvo durante el plazo de 8 s. |
| V-AC11 | `main=ok active=ok route=ok` a 900×600, 1200×600 y 1670×940 tras Inicio y tras seguir al hablante. Las capturas muestran Main y el agente activo libres del HUD y del chat. |
| V-AC7 | Cuatro poses con `overlap=0`. Una comprobación geométrica independiente encontró tres casos detrás de la cámara y tres ocluidos. Se vieron cero etiquetas en esos seis casos. |
| V-AC14 | Flechas, +, − e Inicio comprobados. Con movimiento reducido, doble clic sin vuelo y cero cuadros extra tras el arrastre. |
| Reposo | `frames` quedó en 389 durante 30,005 s de reloj real después de soltar el arrastre, con la cola de diálogo agotada. Durante una corrida con cambios de hablante, la cámara se movió por seguimiento automático. |
| Captura | `f1.png` coincide con `f1-hero.png`. Las cuatro poses dieron 37 llamadas y 479.554 triángulos con cuatro islas. Typecheck, build, `test:world` y `test:chat` pasaron. |

Las capturas y los registros están en `target/qa-visual/`. Quedan por adjuntar al repo las cuatro referencias de `docs/refs/`.
