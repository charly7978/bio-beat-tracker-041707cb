# Investigación comparativa — visor óptico anatómico (21-11-2026)

## Pregunta de diseño
¿Cómo lograr que la ventana 3D represente un dedo anatómico con una huella interior útil para colocar punta/yema sobre cámara+flash, sin afirmar conocer el contorno oculto y sin romper el monitor?

## Evidencia
1. ROI smartphone PPG, exposición, movimiento y presión influyen sobre las bandas de color y señal; presionar demasiado puede hacer desaparecer la onda. https://pmc.ncbi.nlm.nih.gov/articles/PMC5677398/
2. La calidad PPG no se deduce de brillo o cobertura únicamente; existen enfoques de SQI, artefactos por desplazamiento y perturbación de presión. https://pmc.ncbi.nlm.nih.gov/articles/PMC7181214/ y https://pmc.ncbi.nlm.nih.gov/articles/PMC6602087/
3. Revisión de 21 estudios de contacto en PPG reflectiva, publicada en 2026: presión insuficiente reduce acoplamiento y estabilidad, excesiva comprime microvasos. Hallazgos dependientes de hardware y sitio, sin presión universal; no extrapolar valores a cámara de teléfono. https://mhealth.jmir.org/2026/1/e99333
4. La apariencia de huellas no puede confundirse con captura biométrica. NFIQ2 califica escaneos de 500 PPI; el video PPG con la lente bajo el dedo no demuestra ese nivel de crestas. https://www.nist.gov/services-resources/software/nfiq-2
5. MDN recomienda Path2D para reutilizar trayectorias y clip para limitar capas; OffscreenCanvas podría ser opción si hay medición que justifique migración. https://developer.mozilla.org/en-US/docs/Web/API/Path2D y https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas
6. W3C: la animación no esencial debe respetar reducción de movimiento. https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions

## Alternativas consideradas
| Técnica | Ventajas | Contraindicaciones / motivo de descarte |
| --- | --- | --- |
| Nuevo visor WebGL + clasificador propio | Sombra volumétrica avanzada | Duplica estados y consumo GPU; puede robar FPS a captura y perder sincronización |
| ML de segmentación de mano/huellas en vivo | Excelente con mano visible en escenas normales | Oclusión, piel iluminada por flash, encuadre pequeño y saturado; no inventar un dedo oculto. https://link.springer.com/article/10.1007/s10055-023-00858-0 |
| **Evolución del Canvas 2D y FingerSilhouetteTracker existentes** | Misma cámara, misma cadena diagnóstica, menor costo, clip Path2D, fallback anatómico | Contorno parcial sólo si hay bordes observables; la huella interna es una plantilla ilustrativa, no identidad del usuario |

## Contrato de resultado
- Antes de contacto: contorno anatómico pequeño, reposo sin pulso falso.
- Contacto real: perfil medido cuando es fiable; si no, perfil humano genérico reconocible, nunca corazón.
- Buena señal: apertura y translucidez aumentan; guía se registra en el tejido sin exigir cobertura total.
- Instrucciones: usar READY/PRESSURE/ALIGN de diagnostics.placementEvidence + AcquisitionStabilizer; no afirmar porcentaje físico de lente cubierta.
- Huella: crestas vectoriales ligeras dentro del contorno, orientadas al eje estimado del tejido visible; no vender como huella real.
- Confirmación: únicamente pico validado. Sin pico no recorre la cresta ningún destello de latido.
- Si la cámara no está lista: el monitor, la onda y las tarjetas siguen visibles.
- Revisión real: Iniciar/parar y punta/yema inclinada en Android, además de `npm run check:all`.

## Riesgos que deben comprobarse
- El fallo de 21-11-2026 fue una regresión del render; faltaban `nowMs` y `reduced`. Cualquier variable borrada exige check de tipos.
- La apariencia del dedo no demuestra el rendimiento PPG. La aceptación clínica requiere muestras reales y un dispositivo de referencia.
- El despliegue correcto de Vercel no sustituye la prueba funcional del botón Iniciar.

## Ajuste incremental y medible del 21-11-2026 (feedback de campo)
**Observación humana, no prueba clínica:** el usuario observa mejora clara en fluidez/estabilidad visual, pero reconoce detección de latidos algo menos sensible y dificultad persistente al ubicar la punta en la cámara. Esta versión debe conservarse como referencia de producto y toda corrección debe ser pequeña, revertible y respaldada por una comparación A/B en el mismo teléfono.

**Hipótesis 1 — contención del hilo principal, pendiente de medir.** El visor calcula una silueta por segmentación de 128 px aproximadamente cada 90 ms, además del procesamiento por cámara y del render de pantalla. Los callbacks de vídeo ejecutan trabajo en el hilo principal y pueden sufrir demoras de aplicación; una revisión de validez de HR-PPG advierte que la configuración de captura, resolución y rendimiento del teléfono condicionan la calidad y la cadencia de los cuadros. Referencias:
- MDN, `requestVideoFrameCallback` y ejecución en hilo principal: https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback
- Revisión de validez frente a ECG: https://pmc.ncbi.nlm.nih.gov/articles/PMC10937558/
- Robustez PPG en teléfono y fluctuación de FPS: https://pmc.ncbi.nlm.nih.gov/articles/PMC7181214/
- Seguimiento de bloqueo de frames (W3C 2026): https://www.w3.org/TR/long-animation-frames/

**Modificación A/B mínima:** la silueta gráfica conserva el ritmo rápido de ~90 ms mientras se busca contacto, se ajusta la punta o la calidad es baja. Sólo si el Worker y el estabilizador ya reportan READY y calidad >= 70, se actualiza esa *silueta visual* cada ~180 ms. No se reduce el FPS de cámara ni se modifica el Worker, el detector de latidos, las muestras, las ventanas DSP o las reglas fisiológicas. Al salir de READY, se recupera el ritmo rápido de inmediato.

**Prueba exigida en el mismo equipo, con la misma luz y dedo, antes de atribuir mejoras:** medir tiempo desde Iniciar hasta primer latido aceptado, FPS efectivo de cámara y caídas, tiempo hasta READY, número de latidos aceptados/rechazados, pausas de ondas, tiempo hasta localizar el punto cómodo entre punta y yema, y errores de instrucciones. Comparar estable anterior frente a versión nueva con al menos tres repeticiones alternadas por condición, sin presentar esa muestra como validación clínica.

**Decisión de seguridad:** si la cadencia real o el tiempo hasta primer latido empeora, retirar únicamente la modificación de frecuencia de silueta. No aumentar la permisividad clínica ni convertir una medición insuficiente en READY para mejorar la apariencia.

## Monitor inmersivo en perspectiva única · 29-11-2026

La vista principal dedica su superficie a la PPG. La huella ilustrativa y la indicación de captura ocupan zonas contiguas fuera de la trayectoria de la cresta. La disposición lee los cuatro márgenes seguros y mantiene las lecturas a la vista. La inspección conserva los tiempos y las muestras congeladas del buffer. El canal de análisis se abre a pedido y sus cintas conservan los segmentos observados, incluidos los huecos.

| Alternativa | Contrapartidas | Decisión |
| --- | --- | --- |
| Canvas actual con proyección y escala física | Una superficie y una trayectoria medidas, sin transferir cuadros adicionales. El coste crece con la cantidad de píxeles. | Usar DPR efectivo hasta un presupuesto de 8,3 megapíxeles, con relación exacta entre píxeles físicos y CSS. Permitir presentación a 60 FPS y ceder cadencia visual en móvil cuando el dibujo supera su presupuesto. |
| OffscreenCanvas en Worker | Puede desacoplar dibujo del hilo principal. Para el visor hay que transferir o compartir recursos de vídeo y sincronizar controles, contacto y geometría. | Evaluar si las mediciones por etapa en Android muestran un cuello de botella persistente. |
| WebGL o WebGPU | Permite extrusión y composición aceleradas. Introduce un motor y otra ruta para el vídeo, además de gestión de pérdida de contexto en WebView. | Mantener la proyección de perspectiva existente hasta contar con una medición de rendimiento que justifique migrar. |

Se consultaron [Optimizing canvas](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas), [OffscreenCanvas](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas), [Fullscreen API](https://developer.mozilla.org/en-US/docs/Web/API/Fullscreen_API), [Long animation frames](https://developer.mozilla.org/en-US/docs/Web/API/Performance_API/Long_animation_frame_timing) y [WCAG C39](https://www.w3.org/WAI/WCAG22/Techniques/css/C39). La revisión de adquisición con comparador ECG describe la variabilidad por protocolo y teléfono ([revisión de alcance, 2024](https://pmc.ncbi.nlm.nih.gov/articles/PMC10937558/)). La cadencia de presentación se decide fuera del procesamiento PPG. La prueba de campo compara la referencia con la nueva vista en el mismo Android, con apoyo inicial, punta inclinada, micromovimiento, retirada y recolocación. Registrar cadencia y huecos, tiempo al primer BPM y tiempo de recuperación.
