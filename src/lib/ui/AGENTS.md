# src/lib/ui

## Interfaz del monitor
- `computeMonitorLayout` es la única fuente de zonas: cada control DOM y cada panel de canvas ocupa su propio rect (`toolbar`, `viewControls`, `plot`…) y nunca flota sobre la onda; `monitorLayout.test.ts` falla ante cualquier solape.
- El panel de latidos superpuestos (`beatEnsemble.ts`) dibuja solo ciclos medidos entre RR confirmados; nunca un latido promedio ni una plantilla, porque ocultaría cambios reales de forma.
- El toque háptico de botones sale de un único listener en `Index.tsx` → `triggerTapHaptic`.
- `placementGuide.ts` es el único dueño de cuándo la guía habla: tras aceptar la colocación no hay correcciones de posición, y toda indicación nueva pasa por su silencio mínimo y su permanencia; agregar avisos por fuera vuelve a cargar al usuario.
- La ventana del dedo muestra COBERTURA, no posición: `lensCoverView.ts` mide el cuadro ya copiado con `lib/finger/lensCoverField.ts` (fuente única) y pinta parejo lo cubierto; la forma de la ventana es fija. No reintroducir siluetas, centroides ni "centrado" derivados del rojo: en contacto el lado brillante es el del flash, no el dedo.
- La guía pide cubrir SOLO con luz ajena sostenida (`LEAK_SUSTAIN_MS`, decisión `uncovered` de `placementGuide.ts`); el sellado por tejido (`seal`) y la cantidad de imagen roja no entran en la guía ni en su anillo de cobertura: dependen del flash y la exposición, no de cómo está apoyado el dedo. La luz ajena del gesto de apoyar (83 % dura menos de 700 ms en sesiones reales) no genera indicación.
