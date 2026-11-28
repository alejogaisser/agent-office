# S11 · Luz según la hora, sombras y legibilidad

## Handoff

### Goal

Mostrar la hora local en el ambiente y las ventanas, agregar sombras de contacto y conservar la lectura de personas, estados y señales de espera.

### Context

US19, S9 y S10. El renderer dibuja bajo demanda y el lote estático conserva colores por vértice. El límite vigente de CPU visible es 4,0 % por decisión del 28 de noviembre. El resto de AC67 se conserva.

### Constraints

Low poly con primitivas en código y sin texturas. Actualizar la hora dentro de los frames existentes. Shadow maps apagados. Solo un lote de sombras estáticas y un lote de sombras de personas. QA en Windows PowerShell 5.1, con release offline, simulador copiado, configuración temporal y captura HWND propia.

### Files to touch

- Escena: `lighting.ts`, `shadows.ts`, `renderer.ts`, `floorplan.ts`, `props.ts`, `decor.ts`, `office.ts`, `person.ts` y `labels.ts`.
- `ui/src/debug.ts` para la hora aplicada.
- Integración de prueba aditiva y marcada graphics en `crates/office-core/src/config.rs`, `src-tauri/src/{commands,lib}.rs` y `ui/src/{ipc,main}.ts`, de acuerdo con el permiso de Claude.
- Este plan y pruebas temporales bajo `target/qa-s11/`.

### Out of scope

Cambios de comportamiento en marcador, píldoras, panel o carril funcional. Texturas, assets, red y cambios al simulador versionado.

### Acceptance criteria

- AC72 (US19): La luz y el cielo siguen la hora. Check: con el ajuste de hora de prueba en 12:00, 19:30 y 00:30, sacar una captura del mismo piso en cada una. Después, sin ajuste, dejar la app abierta durante un cambio de hora real. Pass:
  - Las ventanas muestran un cielo de día, de atardecer y de noche, y la luz general cambia de acuerdo.
  - Con la hora real y la vida ambiente activa, el cambio es gradual (sin saltos visibles) y viaja en los frames de la vida ambiente, sin agregar frames propios.
  - Con `ambientFps` en 0, o con los efectos de animación de Windows apagados (AC66), la luz nunca dispara un frame propio. Se aplica solo en el siguiente frame causado por un cambio real (un delta, una interacción o una animación) o al volver a mostrar o restaurar la ventana. Check adicional: con `ambientFps` en 0, cambiar la hora de prueba de 12:00 a 19:30 sin otros cambios y contar `frames` 30 s: no crece. Después, provocar un delta: ese frame ya muestra la luz de las 19:30.
- AC73 (US19): Las sombras suaves no rompen nada. Check: escenario `overflow` en el piso Software; rotar la cámara 4 veces. Pass: personas y muebles tienen una sombra suave en el piso (con la técnica de A17), sin parpadeos ni bordes dentados visibles al rotar, y AC64 y AC67 siguen pasando con las sombras activas.
- AC74 (US19, US1): Los estados de los cuartos se distinguen a toda hora. Check: escenario `multi-team`, piso Software, con un cuarto trabajando (iluminado), uno esperando (atenuado) y uno vacío (oscuro), con la hora de prueba en 12:00, 19:30 y 00:30. Un script mide el brillo medio del piso de cada cuarto en cada captura. Pass:
  - A cada hora, iluminado ≥ 1,4 × atenuado y atenuado ≥ 1,4 × oscuro.
  - De noche, un cuarto vacío nunca se ve más claro que uno que espera.
  - Los rótulos de los cuartos tienen un contraste de 4,5:1 o más contra su fondo a las 3 horas.
- AC75 (US17, US18, US19): La escena se sigue leyendo bien. Check: a 1200x760, en el piso Software de `overflow`, con la hora de prueba en 12:00 y en 00:30, y el escenario de AC1 activo. Pass:
  - Una persona sentada mide 16 px de alto o más en pantalla.
  - Los rótulos de los cuartos tienen 12 px o más y ninguna decoración los tapa.
  - El marcador de espera (AC3) y las píldoras (AC56) se ven enteros, sin quedar tapados por la decoración ni perderse con la luz de la noche.
  - v2-AC19 (`fit ok` a 1200x760 y 900x600) sigue pasando con los pisos nuevos.

- AC206: El reloj de prueba acepta HH:MM y una entrada inválida vuelve al reloj local. Check: probar 12:00, 19:30, 00:30 y 25:00. Pass: F3 informa la hora aplicada y el preset inválido usa hora local.
- AC207: Se conservan el esquema del catálogo y los conteos de S10. Check: cargo test -p office-core, office-dump --catalog y npm --prefix ui run build. Pass: salen con código cero y F3 mantiene los conteos de los cinco pisos.

## Diseño y pruebas

La paleta se interpola en el reloj local o en el override. Una lectura adicional de config, habilitada solo si se indicó testHour al arrancar, actualiza el valor pendiente sin solicitar render. La malla de pisos usa tonos por estado independientes del tinte de muebles. La iluminación general y las ventanas comparten la fase horaria. Sombras de contacto con alpha por vértice, malla combinada para muebles y geometría instanciada para personas. Rótulos de escena legibles con placa y altura de avatar ajustada si las capturas la requieren.

Capturar el mismo piso a las tres horas con F3, muestrear el brillo de las superficies libres, verificar los tamaños en pantalla, observar el próximo cambio de hora real y repetir las regresiones AC64 a AC67. Para opciones de accesibilidad usar aislamiento de prueba donde sea posible y registrar límites. Medir la carga total del sistema junto al script de recursos.

## Resultados en Windows

Release offline de Tauri al 150 % (DPI 144), sobre el HWND del PID propio. Se usaron perfiles temporales para Claude, APPDATA y WebView2. Las rutas de evidencia son relativas a `target/qa-s11/`.

| Criterio | Resultado | Evidencia |
| --- | --- | --- |
| AC72 | PASS | `visual-{day,dusk,night}/software-1200.png` y F3 registran las tres fases de luz y cielo. Sin override, `clock-rollover/` registró 19:59 → 20:00 local, 143 frames en unos 6 s a 23,7–23,8 fps y sin salto de color en las muestras. Tanto `no-frame/` como `reduced-no-frame/` conservaron 3 frames durante 31 s y el frame 4, por un delta real, aplicó 19:30. La segunda prueba forzó la preferencia de movimiento reducido en el WebView2 aislado. La preferencia nativa de Windows se había comprobado en S9. |
| AC73 | PASS | `shadow-sequence/` contiene 16 capturas intermedias de las cuatro rotaciones. Se ven sombras de contacto con borde suave bajo muebles y personas, sin parpadeo ni bordes dentados visibles en la secuencia. AC64 y AC67 pasan con esas sombras activas. |
| AC74 | PASS | `luminance.json` muestrea el piso de Coder iluminado, Boss atenuado y Tester vacío. Iluminado/atenuado y atenuado/oscuro respectivamente: 1,68× y 2,51× a las 12:00, 1,84× y 2,54× a las 19:30, 1,83× y 2,79× a las 00:30. El contraste mínimo de la paleta de rótulos sobre su placa fue 10,27:1 en las tres fases. |
| AC75 | PASS | `visual-ac1-{day,night}/software-clean.png` muestra el marcador de Pregunta y la píldora de Terminó completos. El panel ordena la pregunta (1:29 aprox.) antes del cierre (0:29 aprox.) y la sesión trabajando queda fuera de la lista. Persona sentada en Tester de al menos 20 píxeles físicos, con cuadrícula de referencia en `avatar-tester-grid.png`. Rótulos de 12 px CSS y sin decoración encima. Los F3 de ambas fases registran `fit ok (95%)` con cliente de 1200×760 y 900×600. |
| AC206 | PASS | F3 muestra 12:00, 19:30 y 00:30 como prueba. Con 25:00 usa hora local en `invalid-hour/f3.json`. |
| AC207 | PASS | 76 tests de office-core, build de UI, release offline y `office-dump --catalog` pasaron. `catalog.json` confirma cinco pisos. Los conteos de decoración de S10 coinciden en las 30 muestras de `multi-res-r2/f3.json`. |

### Regresiones de fluidez y recursos

- **AC64 — PASS.** Cuatro rotaciones, zoom de un extremo al otro, seis caminantes y un cambio de piso. F3 muestra alrededor de 60 fps, p95 ≤17,0 ms y 0 % de frames lentos en las pasadas finales a 1200×760 y maximizada. Evidencia en `motion-final-normal/`, `motion-max/`, `zoom-measured-{normal,max}/`, `walk-{normal,max}/` y `floor-change-final-{normal,max}/`. La pasada final de zoom agregó 122 y 125 muestras al subir de mínimo a máximo, sin sumar frames lentos en ninguno de los tamaños. Hubo un frame lento en cada recorrido inicial de preparación y fallas de entrega de rueda o lectura de F3 en reintentos del guion. La pasada aislada final pasó con el mismo release. La pantalla local informa 60 Hz actual y máxima. Se revisó la misma compuerta de 1000/60 ms de S9 para alta frecuencia.
- **AC65 y AC66 — regresión del camino de luz comprobada.** El reposo visible se mantuvo cerca de 24 fps. La prueba minimizada de 60 s recibió una espera sintética y el cuarto quedó atenuado al restaurar. Con 0 fps configurados o preferencia reducida en WebView2, el reloj no sumó frames durante 31 s. La comprobación nativa de accesibilidad y la oclusión completa quedan documentadas en S9.
- **AC67 — PASS.** Software de `overflow` registró hasta 110 draw calls, incluidas las sombras. Los tres edificios conservaron 14 geometrías en cada piso, en ambas vueltas. CPU visible evaluada con el límite de 4 % aprobado en Obsidian. `summary.json` conserva el cruce de las pasadas.

| Pasada | CPU propia | RAM privada | Host | CPU total inicial/final | Evidencia |
| --- | ---: | ---: | ---: | ---: | --- |
| Static visible sin foco, 60 s | 0,99 % | 235,1 MB | 6,4 MB | 31 % / 26 % | `static-res/` |
| Minimizada con espera simulada, 60 s | 0,03 % | 228,9 MB | 5,7 MB | 10 % / 27 % | `minimized-res/` |
| Multi-team, 5 min y 30 visitas | 0,94 % | 254,6 MB | 6,6 MB | 26 % / 34 % | `multi-res-r2/` |

## Memory

- La hora que muestra F3 es la aplicada en un frame. Cambiar el override por sí solo mantiene el contador.
- La captura de QA usa la ventana Tauri visible del PID propio.
