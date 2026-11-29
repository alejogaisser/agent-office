# 0008. Cadencia y presupuesto de la escena

La decisión del usuario del 2026-11-18 mantiene el presupuesto de 500 MB de memoria privada total y 40 MB para el host de ADR 0004. US17 a US19 fijan un máximo de 400 draw calls por frame, contando todas las pasadas.

Las animaciones tienen un objetivo de 60 fps con ese mismo tope en pantallas rápidas. La vida ambiente visible queda en 24 fps por defecto, configurable entre 0 y 30. Minimizada, la escena deja de renderizar. La preferencia de menos movimiento de Windows pausa la vida ambiente. Con el ambiente apagado se conserva el render bajo demanda y aplican los límites de CPU de v1-AC15.

AC67 fija un máximo de 3,0 % de CPU visible con ambiente y 0,3 % minimizada. WebView2 aporta visibilidad de página y el host detecta minimización. En la máquina de prueba, WebView2 siguió renderizando con oclusión total y midió 1,18 % de CPU en ese estado. Aplica la alternativa de AC65 para esta plataforma.

Si la ventana maximizada incumple AC64, el orden de recorte es resolución interna hasta pixel ratio 1, sombras, detalle del ambiente y densidad de decoración. Se mantiene la cadencia de animación.

La luz horaria y las sombras de contacto se incorporan en S11. La actualización de luz usa los frames existentes. Los estados de los cuartos siguen representados por materiales.

## Decisión del 28 de noviembre de 2026

En la nota de coordinación quedó registrada la decisión del usuario de subir el límite de CPU visible de AC67 de 3,0 % a 4,0 %. Se aplica al conjunto de pruebas de CPU visible y conserva los restantes límites. La última medición de cinco minutos de S9, 3,34 %, cumple el límite vigente de 4,0 %. AC67 pasa con esta decisión.
