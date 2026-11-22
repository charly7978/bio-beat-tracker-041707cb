# Auditoría de fidelidad PPG — captación, continuidad y filtros (21 de noviembre de 2026)

## Alcance y contexto
La persona que prueba Bio Beat informa mejor estabilidad general, pero menos sensibilidad de detalle en la onda y dificultades de captación. Este reporte distingue observación subjetiva de causa comprobada. La instrucción fue **no modificar monitor ni presentación**: solo estudiar y, si procede, corregir mecanismos internos sin cambiar la validez fisiológica.

## Fuentes contrastadas
1. Frontiers in Digital Health, 2023, *A calibration method for smartphone camera photoplethysmography*: automatismos de ISP y tone mapping no lineal pueden alterar amplitudes; no cambiar manualmente CameraView sin capacidad Camera2 y calibración por dispositivo. https://pmc.ncbi.nlm.nih.gov/articles/PMC10705321/
2. Sensors (2017), *Photoplethysmography Signal Analysis for Optimal Region-of-Interest Determination*: ROI, presión, iluminación y teléfono afectan señal; presión excesiva puede destruir pulsatilidad; brillo no es por sí solo calidad. https://www.mdpi.com/1424-8220/17/10/2385
3. Scientific Reports (2024), *Estimation of phase distortions of the photoplethysmographic signal in digital IIR filtering*: filtros fuertes pueden perder escotadura dicrótica y desplazar fase. No subir orden ni suavizado indiscriminadamente. https://www.nature.com/articles/s41598-024-57297-3
4. Frontiers in Digital Health (2024), *Validity of resting heart rate derived from contact-based smartphone PPG*: la cámara, FPS y resolución condicionan calidad; comparador ECG y controles de adquisición necesarios para afirmar mejora real. https://www.frontiersin.org/journals/digital-health/articles/10.3389/fdgth.2024.1326511/full
5. IEEE (2025), *Dynamic Brightest Intensity ROI ...*: ROI adaptable tiene tradeoff entre fidelidad óptica y coste computacional; no cambiar selector actual sin grabaciones y benchmark móvil. https://ieeexplore.ieee.org/abstract/document/11407836

## Hallazgos internos reproducibles por lectura de código
1. `PPGSignalProcessor.updateSampleRate` usa mediana de intervalos de cámara cada 10 frames; cuando |FPS observado − FPS de filtro| > 2, llama `BandpassFilter.setSampleRate`, que **recalcula coeficientes y reinicia el estado IIR**. Un cambio real necesita reconfiguración; una fluctuación aislada no debería vaciar los filtros. Hipótesis de sensibilidad intermitente, sin métricas reales que demuestren su frecuencia.
2. `PPGSignalProcessor.beginAnalysisEpoch` reinicia buffers y filtros al cambiar régimen óptico, pero no reiniciaba `hasLastRawPulse`/`hasLastRawMorph` ni sus valores. El primer pulso óptico de una nueva época se limitaba respecto al último pulso del régimen anterior. Es una **inconsistencia de estado**, distinta de conservar memoria durante microcortes que siguen en la misma época.
3. `useFrameLoop` y `AdaptivePixelRoi` ya respetan timestamps, filtros espaciales y continuidad. No crear canales ni motores duplicados.

## Alternativas evaluadas
| Alternativa | Beneficio potencial | Decisión |
|---|---|---|
| Amplificar todos los canales, bajar umbrales de PI/SQI o permitir picos más pequeños | Lecturas más frecuentes | DESCARTADA: aumenta falsos pulsos sin evidenciar mejor contacto ni exactitud |
| Pasabanda más agresivo, EMA extra y suavizado para eliminar rigidez | Curva visualmente estable | DESCARTADA: atenua detalle morfológico y retrasa los fiduciales |
| Cambiar cámara ISP/flash/ROI de forma general | Puede reducir saturación en equipos concretos | APLAZADA hasta datos comparativos por dispositivo, sin romper la configuración funcional |
| Histeresis de frecuencia de muestreo y reinicio coherente por época | Menos reinicios transitorios, recuperación consistente tras cambios reales | SELECCIONADA como modificación mínima interna, reversible y con pruebas |

## Hipótesis técnica de implementación
- Seguimiento de FPS por mediana existente sin reemplazar fuente temporal.
- Cambio de frecuencia importante (p. ej. 30→60 FPS): reconfigurar de inmediato.
- Desviación pequeña/moderada: exigir tres estimaciones consistentes sucesivas. Si vuelve al objetivo, cancelar. La frecuencia real de cámara **no** se modifica.
- `beginAnalysisEpoch`: reiniciar exclusivamente la memoria del limitador de pendiente cuando ya se reinician sus filtros. Los huecos ópticos breves con continuidad probada no abren otra época ni generan muestras.
- No cambiar `src/components/PPGSignalMeter.tsx`, `ppgCanvasRenderer.ts`, `ppg3dProjection.ts`, `fingerPlacementOverlay.ts` ni la lógica de medición de SpO₂/PA/otros estimadores.

## Verificación y límites
Pruebas automáticas: oscilación FPS moderada sin reset, salto sostenido con un solo reset, salto grande inmediato, y epoch que no arrastra valor del limitador anterior. `npm run check:all` y A/B de cámara reales son requisitos pendientes donde no hay entorno de ejecución.

Métricas de campo necesarias: FPS y desviación, cantidad de reconfiguraciones IIR/minuto, intervalos rechazados, primeras pulsaciones validadas, SQI y PI, tiempo hasta primer latido y artefactos. No prometer aumento de sensibilidad ni precisión clínica sin comprobarlos contra referencia independiente.
