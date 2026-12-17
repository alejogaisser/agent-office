# 0028. Islas grandes con cámara libre (enmienda 0026)
- Date: 2026-12-17
- Status: accepted
- Decision: el archipiélago se ve con una cámara en perspectiva que el usuario gira 360°, inclina y acerca. Las islas salen de generadores con semilla fija por rol, se generan al compilar y se dibujan como una malla por receta con solo las caras visibles, AO por vértice y tres niveles de detalle según la distancia. Las islas aparecen subiendo con un corte en altura. La sombra sigue a la isla en foco.
- Render: caras de cubo unitario (mallas) y BoxGeometry(1,1,1) instanciada para puentes y paquetes. Texturas propias de 16 × 16 en un DataArrayTexture: NearestFilter al ampliar, mipmaps al achicar. Sin EffectComposer, bloom ni pixelado.
- Reason: el detalle de las referencias pide islas 5 a 6 veces más grandes, y eso solo se aprovecha si el usuario puede acercarse. La vista fija y las recetas a mano tienen techo.
- Replaces: la regla de BoxGeometry instanciada de V-AC1, la prohibición de mipmaps de V-AC2 y la aparición bloque por bloque de V-AC15.
