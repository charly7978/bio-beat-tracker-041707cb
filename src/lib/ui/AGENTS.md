# src/lib/ui

## Interfaz del monitor
- `computeMonitorLayout` es la única fuente de zonas: cada control DOM y cada panel de canvas ocupa su propio rect (`toolbar`, `viewControls`, `plot`…) y nunca flota sobre la onda; `monitorLayout.test.ts` falla ante cualquier solape.
- El panel de latidos superpuestos (`beatEnsemble.ts`) dibuja solo ciclos medidos entre RR confirmados; nunca un latido promedio ni una plantilla, porque ocultaría cambios reales de forma.
- El toque háptico de botones sale de un único listener en `Index.tsx` → `triggerTapHaptic`.
