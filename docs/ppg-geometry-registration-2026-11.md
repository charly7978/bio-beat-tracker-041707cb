# Bio Beat — Registro geométrico del visor y ROI (21-11-2026)

## Base real
Captura del usuario, ya entregada: visor con SQI 73 %, indicación «SUELTA UN POCO», silueta magenta y ROI cian visibles, VIDEO **480×640**, WORKER **320×240**. El monitor continuaba dibujando pulsos. No se exige repetir la captura ni se infiere de ella exactitud médica.

### Hallazgo confirmado en el código (más fuerte que una hipótesis de rotación)
- `src/pages/Index.tsx` crea un canvas de adquisición de **320×240**.
- `src/hooks/useFrameLoop.ts` ejecuta `ctx.drawImage(video, 0, 0, canvas.width, canvas.height)`, luego `getImageData`. Eso **escala X e Y independientemente**; NO intercambia ni gira ejes. La imagen de origen 480×640 se estira a 320×240.
- La coordenada normalizada `u=x/320, v=y/240` del Worker coincide con `u=x/480, v=y/640` del vídeo fuente (salvo discrepancias fotométricas/de segmentación y rasterización). La silueta visual, de otro muestreador del mismo vídeo, puede ser más amplia que el ROI por diferencias en criterios de píxeles, sin implicar que uno esté rotado.
- El rótulo «FORMATO DISTINTO» del diagnóstico podía inducir a aplicar una rotación errónea. Fue sustituido por «ESCALA X/Y»; ahora mapea el ROI diagnóstico con la misma función que la guía.

## Decisión y cambios
1. **No rotar ni recortar el Worker** y no tocar `useFrameLoop`. Alterar los píxeles de captación cambiaría la señal, su espectro espacial y potencialmente las métricas fisiológicas. Evaluarlo solo con experimentos comparativos y hardware.
2. **Un solo contrato de coordenadas**: `normalizePpgOpticalRoi` en `fingerPlacementOverlay.ts` se utiliza también en `ppg3dProjection.ts` y `ppgGeometryDiagnostics.ts`. Coordenadas fuera de cuadro, faltantes o no finitas no generan marcadores.
3. **Huella guía = región realmente muestreada**: cuando el veredicto canónico indica READY o ajuste de presión, y no requiere centrar, la huella sigue el centro del ROI del Worker en lugar del centro de toda la mancha de tejido. Si el ROI no está disponible se utiliza el centroide observado. Si el motor requiere CENTER/REPOSITION se conserva la diana óptica en 0.5/0.5 y el haz hacia ella.
4. **Sin perseguir una silueta truncada**: cuando un contorno cruza el borde superior o lateral de la imagen, la forma visible vuelve gradualmente al perfil anatómico de reserva; esto no cambia la evidencia de contacto ni los algoritmos de medición. El borde inferior se tolera porque la mano suele continuar fuera del encuadre.
5. **No confundir posición con presión**: en PRESSURE se mantiene la orden «SUELTA UN POCO», indicando que no hay que mover el dedo para seguir la ilustración. Una lectura alta de SQI no invalida automáticamente una sospecha de presión excesiva.

## Alternativas comparadas
| Alternativa | Evaluación | Decisión |
| --- | --- | --- |
| Girar ROI, centroide, huella y vídeo 90° | La captura sola es compatible con ese error, pero **el código lo descarta** en la transferencia actual: no hay rotación `drawImage` | Rechazada: introduciría un desacople auténtico |
| Cambiar resolución/fill del canvas del Worker a 320×427 / contain / crop | Preserva anatomía física en el frame DSP, pero cambia la intensidad y selección de los píxeles de entrada que ya generan señal | Aplazada hasta medición A/B sin regresiones |
| Unificar coordenadas y dirigir el marcador a la ROI clínica real; fallback para contornos recortados | Cambia sólo la guía visual, mantiene Worker, captación y monitor intactos | Aplicada con tests y reversión sencilla |

## Validación necesaria
- Pruebas sintéticas de ROI normalizado, tamaños de vídeo/canvas, ausencia de inversión X/Y, estado sin cámara, solicitud canónica CENTER, READY con ROI desplazada, indicación PRESSURE y silhouette parcialmente recortada.
- Verificar en el móvil con el uso habitual: el monitor sigue visible al pulsar Iniciar; presión real sin recentrado innecesario; las ondas no cambian de amplitud ni latencia por la UI.
- Comparar tiempo hasta primera señal útil, tiempo de colocación, cambios de posición que solicita la guía, FPS efectivo, tasa de pérdida de contacto, SQI y calidad de forma de onda. Sin ese experimento, el cambio **no** está demostrado eficaz en terreno.
- Rollback conservador: revertir exclusivamente este commit si oculta el monitor o dificulta colocar el dedo. No modificar `PPGSignalProcessor` para resolver un problema visual.

## Fuentes externas y límites
- Canvas 2D `drawImage`: https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/drawImage
- W3C Media Capture/constraints y orientación de dimensiones: https://www.w3.org/TR/mediacapture-streams/
- PPG por cámara y ROI/ presión de contacto: https://pmc.ncbi.nlm.nih.gov/articles/PMC5677398/
- Impacto de presión de contacto en morfología/calidad PPG: https://mhealth.jmir.org/2026/1/e99333
- La huella vectorial es una guía ilustrativa; no es una huella biométrica real. Los cálculos de presión arterial, SpO₂ y otros signos no quedan validados por una mejora de geometría.
