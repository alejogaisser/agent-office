# Handoff de S10 · Decoración de la oficina

## Objetivo

Dar identidad a los pasillos, equipar los escritorios y completar los cinco pisos con zonas comunes y objetos propios de cada rol.

## Contexto

US18 y Dirección visual. S9 mantiene geometría indexada, cuartos combinados y pantallas instanciadas. La decisión del 28 de noviembre fija CPU visible máxima de 4 %. El límite minimizado sigue en 0,3 %, memoria en 500 MB total y 40 MB host, y draw calls en 400.

## Restricciones

Primitivas y colores por vértice. Mantener recorridos, escritorios y escalera de los pisos existentes. Trabajar en graphics con Cargo target propio, sin red, con Claude, APPDATA y WebView2 temporales. Pruebas de ventana con UI Automation o mensajes al HWND propio, capturas PrintWindow y carga total del sistema junto al script de recursos.

## Archivos

- `crates/office-core/src/layout.rs` y `crates/office-core/tests/layout.rs` para la franja de zonas comunes, el catálogo y las comprobaciones del grafo peatonal.
- `ui/src/scene/{decor,floorplan,props,themes,labels,office}.ts` y `ui/src/debug.ts` para el mobiliario, las ventanas, los rótulos y el conteo F3.
- Este plan y evidencias en `target/qa-s10/`.

## Fuera de alcance

Ciclo horario y sombras de S11, marcador, píldoras, simulador versionado y cambios del carril funcional.

## Criterios de aceptación

- AC68 (US18): Los pasillos tienen vida en todos los pisos. Check: recorrer los 5 pisos de un edificio y leer `decor` en F3 en cada uno. Pass: cada piso tiene alfombras de pasillo, carteles en la puerta de cada cuarto, luces de techo a lo largo de los pasillos, un cartel del equipo junto a la escalera y ventanas en las paredes exteriores, cada uno con un conteo de 1 o más.
- AC69 (US18): Cada piso tiene zonas comunes. Check: `cargo test -p office-core` (con `floor_plan_valid` de v2-AC4 extendido) y recorrer los 5 pisos. Pass:
  - Cada piso tiene, como cuartos con rótulo, una cocina o café y una sala de reuniones, más baños, una impresora y un dispensador de agua. El piso 1 también tiene una recepción.
  - Siguen valiendo los chequeos de v2-AC4 y v2-AC5: sin superposiciones, la escalera alineada en todos los pisos y todas las puertas alcanzables desde la escalera.
- AC70 (US18): Cada cuarto tiene más detalle. Check: recorrer todos los cuartos de rol de los 5 pisos y revisar la tabla de temas en el código. Pass:
  - Cada cuarto de rol tiene 3 o más objetos de su tema, además de los escritorios.
  - Cada escritorio tiene un monitor con pantalla (que muestra el color de la actividad, como hoy), cables, papeles y una lámpara.
  - Los cuartos «Other» tienen objetos genéricos de oficina.
- AC71 (US18, US19): Todo sigue siendo low poly y hecho en código. Check: v2-AC24. Pass: no hay archivos `.glb`, `.gltf`, `.fbx`, `.obj`, `.png`, `.jpg` ni `.svg` en `ui` fuera de `node_modules`, y las dependencias de `ui/package.json` siguen siendo solo `@tauri-apps/api` y `three`. Toda la decoración se arma con primitivas y colores por vértice.

- AC203. El catálogo serializa cinco pisos. Las zonas comunes son celdas alcanzables e identificadas con rótulo y mantienen el esquema vigente del catálogo.
- AC204. F3 registra la decoración generada y hasta 400 draw calls en el piso Software de overflow. La prueba de recursos del release registra CPU visible y memoria dentro de los presupuestos vigentes.
- AC205. Pasan el build de UI, el release y `cargo test -p office-core`.

## Implementación y verificación

1. Agregar una franja de zonas comunes de cuatro unidades de profundidad después del último corredor, conservando entrada y orientación de los cuartos existentes. Usar el tipo Lounge del catálogo para las celdas de sistema. La recepción se agrega solo en General.
2. Usar mallas combinadas para alfombras, placas, ventanas y luces. Separar los paneles de cielo en una sola malla material por piso para el cambio de hora posterior. Mantener las pantallas instanciadas.
3. Enumerar los objetos de cada tema junto con su constructor para contar los que se dibujaron. Revisar los rótulos HTML y capturar cada piso visitado. Medir el release con sesiones simuladas y registrar las evidencias.

## Verificación

Release a 1200 × 760 y DPI 144. Se usó UI Automation y mensajes al HWND propio. Las cinco capturas son de PrintWindow. F3 pasó a tres líneas para que la información de decoración entre en la escena.

| Piso | Alfombras | Carteles | Luces | Cartel de equipo | Ventanas | Zonas comunes | Cuartos de rol | Objetos de tema | Escritorios |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| General | 3 | 13 | 9 | 1 | 12 | 6 | 3 | 9 | 13 |
| Software | 5 | 20 | 17 | 1 | 13 | 5 | 11 | 34 | 37 |
| Product | 4 | 14 | 13 | 1 | 12 | 5 | 4 | 13 | 16 |
| Content | 4 | 16 | 13 | 1 | 12 | 5 | 5 | 15 | 19 |
| Game | 4 | 16 | 13 | 1 | 12 | 5 | 5 | 17 | 19 |

- AC68. Los cinco grupos aparecen en cada piso. Los carteles de puerta coinciden con el número de celdas.
- AC69 y AC203. Los cinco pisos del catálogo se recorrieron con F3. Los tests verificaron rótulos, alcance desde la escalera, alineación y ausencia de superposición. La recepción figura en General.
- AC70. Se revisaron los 28 cuartos de rol en los cinco pisos. El chequeo de escena confirmó al menos tres constructores de objetos por cuarto de rol, la decoración genérica de Other y un juego completo de escritorio por plaza del catálogo.
- AC71. La revisión de archivos confirmó cero assets de los tipos prohibidos en ui y solo las dos dependencias de ejecución originales. La decoración usa primitivas indexadas con colores por vértice.
- AC204. Software en overflow registró 108 draw calls con 13 personas. El release de integración con static midió 1,00 % de CPU en 60 s, 221,2 MB privados y 5,7 MB de host. La CPU total del sistema fue 35 % al inicio y 26 % al final. La repetición final verificó el F3 compacto y conservó los conteos.
- AC205. Pasaron los 76 tests de office-core, office-dump --catalog, el build de UI y el release offline.

Capturas y F3 del release final en target/qa-s10/s10-final/. Recursos y CPU total en target/qa-s10/s10-resources-verified/.
