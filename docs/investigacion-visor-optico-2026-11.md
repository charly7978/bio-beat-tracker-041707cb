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
