# Consistencia de adquisición — primera sesión / recolocación / Reset (21-11-2026)

## Incidente de campo
La persona observa que la primera colocación ofrece medición relativamente estable, pero al quitar y reponer el dedo deja de conseguir señal, y `Resetear -> Iniciar` puede comportarse de forma totalmente diferente. Esta observación NO es una medición de laboratorio, pero sí un patrón repetible que exige revisar las memorias y transiciones de sesión.

## Flujo 1: primera sesión
`useMeasurementSession.startMonitoring` -> limpiar identidad de sesión/router -> limpiar contacto/latidos -> `useSignalProcessor.startProcessing` -> Worker `PPGSignalProcessor.start/reset` -> cámara con torch y AE/AWB continuo -> `useFrameLoop` -> ROI/PPG -> router -> monitor.

## Flujo 2: retirar y reapoyar el dedo
`PPGSignalProcessor.updateContactState` -> NO_CONTACT (breve/hard reset) -> `PPGSignalProcessor.setNoContact` y, según evidencia, reset de DSP -> `useSignalRouter` contabiliza cuadros sin contacto y llama `resetFingerContactSession` una sola vez tras racha suficiente -> el nuevo contacto valida nuevamente la continuidad óptica -> se restablecen latidos, sin aceptar RR entre episodios. **No** reiniciar Worker o volver a abrir cámara ante todo micro-movimiento; preserve `hasUsableOpticalContact` y gates fisiológicos existentes.

## Flujo 3: Resetear -> Iniciar
`useMeasurementSession.handleReset` detiene bucle, Worker, cámara y limpia vitales/router. `startMonitoring` ahora vuelve a limpiar los refs de sesión antes de activar Worker, no después de iniciar la captura.
Los mensajes de Worker pertenecen a una `session` creciente: cualquier `signalReady`, `frameProcessed` o `stopped` de una sesión anterior se descarta sin liberar buffers ni dibujar falsos signos.

## Errores de continuidad confirmados leyendo el código
1. `PPGSignalProcessor.reset()` restablecía `estimatedSampleRate` y los pasabanda primarios, pero **no** llamaba a `signalSplitter.setSampleRate`; el banco de 5 canales podía conservar la tasa de otra sesión. Se restaura coherentemente.
2. `PPGSignalProcessor.reset()` conservaba `lastCameraRevision`, `lastSpatialEpoch`, `analysisValid` y `analysisReason`; al reiniciar cámara, la primera revisión ISP se comparaba con una revisión antigua. Se limpia la identidad del stream.
3. `useSignalRouter.resetSessionRefs` no limpiaba `acquisitionEpochRef`, los latches de READY/estabilización, la presión y los clocks/throttles. `startMonitoring` ni siquiera ejecutaba `resetSessionRefs`. Se armoniza el orden de inicialización.
4. `useSignalProcessor.startProcessing` dependía del `isProcessing` de un render previo en lugar de la ref síncrona. Un Resetear-Iniciar rápido podía ignorar la orden de iniciar, mientras la cámara sí arrancaba.
5. El handler aceptaba `signalReady` de un Worker en estado READY incluso estando detenido. La confirmación tardía podía repoblar `lastSignal`. Se añade discriminación de generación entre Worker y hook, sin afectar el contenido de la señal.

## Estrategias evaluadas
| Alternativa | Resultado previsto | Decisión |
| --- | --- | --- |
| Nuevo Worker al retirar el dedo | Limpieza maximalista, pero reinicia ISP/historia válida, eleva latencia y crea cortes | Rechazada; distinguir deslizamientos de pérdida real |
| Relajar gates de dedo, PI, SQI, presión y RR para aceptar segunda captura | Puede aparentar mayor tasa de lecturas con más falsos positivos | Rechazada |
| Limpieza coherente y generación estricta en la misma ruta canónica | Misma respuesta inicial tras reinicio y protección contra resultados viejos | Seleccionada, reversible |

## Verificación
- Tests del banco de filtros: 45 -> reset -> 30 Hz; ninguna revisión ISP o época espacial vieja cruza el reinicio.
- Test de Worker: empezar antes de su ready, resetar/reiniciar en el mismo tick, ignorar señal tardía/ACK viejo, procesar el nuevo frame.
- Test funcional de Android necesario: arrancar, medir 15s, quitar dedo 3s, reapoyar; luego Resetear -> Iniciar; repetir en condiciones de presión/luz similares. Comparar tiempo al primer latido, SQI, PI, estado de adquisición y FPS. Sin prueba en el teléfono, no afirmar mejora real.
- Si hay regresión, revertir únicamente el commit de limpieza; sin modificar monitor, cámara ISP ni umbrales clínicos.

## Fuentes externas
- MDN `MediaStreamTrack.stop`: https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/stop
- MDN `Worker.postMessage`: https://developer.mozilla.org/en-US/docs/Web/API/Worker/postMessage
- El comportamiento específico del reset corresponde al código del repositorio, no es una conclusión extraída de literatura médica.
