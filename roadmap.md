# Roadmap — depuración Fases 0 a 2
Plan: `.lovable/plan/plan-de-depuración-de-la-cámara-a-la-señal-estabilizada-fase-2027-01-02.md`

Hecho (enero 2027): línea de base (1046 pruebas); retiro de BioMind y cámara frontal; ramas muertas de `constrained`; contadores sin lectura; limitador de pendiente único; métricas de calidad armadas una vez; histograma y vistas de escena sin reservar memoria; envío de cuadros único; 31 umbrales sin uso y bloque del copiloto; funciones DSP sin uso; acentos corruptos.

Pendiente (cambian comportamiento: cada uno se valida contra las sesiones reales `deviceSession*.test.ts`):
- [ ] Paso 3: un solo mensaje por cuadro entre hilos y diagnóstico pesado a 5 Hz; lectura de píxeles en el Worker (capability-gated, medir antes); texto de diagnóstico (`message`) fuera del camino por cuadro.
- [ ] Paso 4: único dueño de `contactState` (hoy lo escriben `updateContactState`, el bloque `liveFinger` de `processFrame`, `reconcileStableContact`, `setNoContact`); contadores de cuadros → tiempo; un solo recorrido del cuadro (ROI + campo cardíaco + grises); calibración de negro (`calibrateZlo`): conectar o retirar.
- [ ] Paso 5: partir `processFrame` en etapas; SNR real y quitar la cuenta doble `relativePower = periodicity` (recalibrar SQI); una sola máquina SEARCHING/STABILIZING/READY (`AcquisitionStabilizer` vs `signalStabilization`); respiración por acelerómetro a módulo propio sin asignaciones.
- [ ] Paso 6: umbrales sueltos restantes en `PPGSignalProcessor` y `cameraDeviceProfile` a `vitalThresholds`; una sola `clamp`; `MeasurementWindowValidator` (clase sin instanciar); umbrales sin uso fuera de alcance (SPO2/BP/ARRHYTHMIA/CALIBRATION_CONFIG).
- [ ] Paso 7: segunda y tercera pasada completas; prueba en teléfono real.
