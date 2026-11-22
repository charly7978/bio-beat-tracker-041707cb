# Aplicación controlada — continuidad de evidencia óptica PPG

**Base:** rama `audit/signal-stability-consolidation`, cuyo ancestro es `main` `f2a02284b660e88f514edde8bd565be4a5ff3213`.  
**Rama de intervención:** `research/optical-evidence-continuity`.  
**Objetivo:** impedir que una invalidación óptica recuperable borre por cascada el progreso cardíaco de una sesión previamente válida, sin disminuir sensibilidad ni introducir muestras ficticias.

## Problema identificado directamente en código

En `PPGSignalProcessor.ts`, la condición `analysisValid && !observationValid` ejecutaba `beginAnalysisEpoch()` tras **un único frame** óptico inválido. Esa operación vaciaba buffers y filtros y aumentaba `continuity.epoch`; `useSignalRouter.ts` usaba ese cambio para reiniciar latches, RR, BPM y Canvas. Además había un bloque de micro-bridging que construía muestras nuevas a partir del valor filtrado anterior, aun marcándolas WARMUP. Un método `blendFieldPulse()` mantenía estado de mezcla sin aplicarlo al pulso devuelto.

## Política incorporada, sin crear un segundo estabilizador

- Reutilizar `shouldPreserveFingerContinuity()` y el límite temporal `MICRO_MOTION_CONTACT_HOLD_MS = 320 ms`, ya presentes en `fingerMotionContinuity.ts`.
- Requiere **contacto previamente demostrado**, tejido compatible aún presente, exposición no saturada, historial filtrado y referencia óptica existente, misma época espacial y ninguna transición de ISP/cámara.
- Durante ese breve episodio, `analysisEpoch` no cambia y los filtros conservan su contexto anterior; `analysisValid=false` y la salida tiene `quality=0` y `continuity.valid=false`. **No se añade ningún valor nuevo** al buffer PPG ni al detector de latidos.
- Si la evidencia física desaparece, hay una discontinuidad espacial, cambia la cámara o supera los 320 ms, cerrar la época. Un contador de episodio evita vaciar repetidamente todo el pipeline durante el mismo tramo inválido.
- La adquisición se reanuda con muestras nuevas, solo tras los gates ópticos preexistentes. No se modifica ni el SQI ni el umbral de picos.
- Los ceros de las muestras físicamente observadas se mantienen válidos; el cero producido para comunicar un rechazo no se interpreta como lectura fisiológica.

## Depuración y limpieza

1. Eliminado el antiguo micro-bridging por decaimiento del último `filteredValue`.
2. Eliminado `invalidObservationStreak`, contador que sólo sostenía aquel relleno de onda.
3. Eliminado el bookkeeping `pulseFieldBlend` / `pulseFieldBlendTs` y su método que retornaba sin cambios la observación R/G. **No** se eliminó `CardiacModeLockIn`: sigue confirmando la coherencia fisiológica del dedo.
4. `useSignalRouter` ya no añade al monitor un punto con valor cero cuando el frame no contiene una muestra PPG válida. Durante el hueco la hora de adquisición continúa; los puntos reales futuros conservan sus timestamps.
5. Una revisión de cámara reinicia `AdaptivePixelRoi` una sola vez. La época espacial que incrementa ese reset deliberado queda reconocida para no volver a reiniciar el segmento en el frame siguiente.

## Correcciones posteriores a la revisión de código

La revisión de la PR unificada detectó dos problemas de integración y ambos quedaron atendidos **antes de promover a main**:

1. `AdaptivePixelRoi` incrementaba su época al pasar de observación válida a inválida, anulando el beneficio de retener contexto en `PPGSignalProcessor`. Ahora la ROI cambia de época solo por ruptura de reloj, cambio de malla/resolución o reset explícito; el procesador PPG mantiene la autoridad sobre invalidación transitoria del régimen cardíaco. Se actualizó el ensayo de soporte real en `adaptivePixelRoi.test.ts`.
2. Omitir frames inválidos no impedía que Canvas conectara sus extremos con una curva. La interfaz `PPGSignalMeterHandle` dispone ahora de `markSignalGap()`: almacena un indicador en el siguiente punto **real**, sin crear una muestra nueva. La memoria circular conserva ese marcador; `traceMeasuredPath()` interrumpe la trayectoria; el monitor divide relleno y trazos 2D/3D por segmentos contiguos. No se generan marcadores sistólicos a través del hueco y solo la última sección 3D muestra halo de punta.

Pruebas agregadas sobre corte de trayectoria y persistencia de marcas de discontinuidad en el buffer circular. La ejecución real de Vitest/TS/Android continúa pendiente: controles estáticos no prueban compilación ni mejora de captura.

## Qué se conserva intacto

- Detección de dedo, firma de hemoglobina, temporalidad de pico, PI, SQI, límites RR y filtros de adquisición.
- Selección ROI, memoria temporal espacial, CardiacModeLockIn y control AE/AWB.
- Estimadores SpO₂, PA, frecuencia respiratoria, arritmias y su calidad.
- Rediseño 2D/3D del monitor. Se evita interferir con la ventana visual del dedo.
- Los cambios de cámara/revisión y la pausa temporal completa siguen invalidando épocas; no se concatena cualquier señal con una posterior.

## Riesgos conocidos y trabajo que no se declara terminado

- La señal no pasa mágicamente a ser medible durante una oclusión, exposición saturada o una perfusión nula. El contexto óptico se conserva solo durante un intervalo corto verificado.
- Los cambios de `photometricStep` todavía abren un nuevo segmento cuando existe una observación anterior válida. Distinguir transición del ISP recuperable frente a nueva iluminación requiere una evaluación específica antes de permitir memoria adicional.
- La ventana de morfología para PA y la continuidad de SpO₂ siguen imponiendo sus propias restricciones; son intencionales mientras no se demuestre que conservarlas entre huecos es seguro.
- El Canvas puede unir visualmente dos puntos válidos posteriores a un hueco; **no se insertan puntos** para rellenarlo. Dibujar una discontinuidad explícita sería un cambio visual separado.
- Se precisan pruebas A/B en el mismo móvil. Un ensayo determinista puede demostrar no-regresión del algoritmo pero no precisión clínica.

## Pruebas agregadas

`src/modules/signal-processing/__tests__/opticalEvidenceContinuity.test.ts`:
- Dos frames con observación óptica rechazada, mismo tejido y mismo reloj no deberían cambiar la época ni emitir nuevos puntos medidos.
- Más de 320 ms sin observación válida obliga a cerrar la época **una sola vez**.
- Un cambio de revisión de la cámara invalida el segmento aunque el dedo permanezca.
- Se conservan las pruebas de regresión existentes sobre rojo estático, saturación, cambios de exposición, movimientos, picos reales y FPS.

**Antes de fusionar:** `npm run check:all` y prueba real de Android (t0→primer RR, microcorte→primera muestra válida, resets/minuto, falsos positivos y calidad en intervalos estables). El entorno actual no confirma que CI y build se hayan ejecutado, por lo que la PR se mantiene en borrador.

## Tres estrategias evaluadas

| Estrategia | Resultado esperado | Problema | Decisión |
|---|---|---|---|
| Más EMA/Kalman sobre la onda | Pérdidas menos visibles | Falsea continuidad temporal y puede borrar rasgos finos | Rechazada |
| Otro estabilizador con estados paralelos | Recuperación independiente | Reintroduce colisiones entre autoridades | Rechazada |
| Reutilizar continuidad de tejido + épocas canónicas con validez por muestra | Contexto estable, sin crear muestras | Solo soporta microcortes realmente recuperables | Implementada como experimento reversible |

### Literatura primaria para contrastar

- Artículo Nature Digital Medicine 2022 sobre smartphone y contacto: https://www.nature.com/articles/s41746-022-00629-2
- Revisión metodológica de calidad PPG: https://www.mdpi.com/2076-3417/12/19/9582
- Revisión de artefactos sin señal de referencia: https://pmc.ncbi.nlm.nih.gov/articles/PMC11598458/
- Revisión de presión y contacto mecánico, 2026: https://mhealth.jmir.org/2026/1/e99333
- HTMLVideoElement.requestVideoFrameCallback (reloj de captura): https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback

La literatura apoya distinguir calidad de señal de continuidad fisiológica. La política exacta de 320 ms **es una hipótesis de ingeniería del proyecto** basada en su lógica previa, no una garantía publicada de exactitud médica. Requiere validación contra datos observados.
