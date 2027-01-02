# Roadmap — depuración Fases 0 a 2
Plan: `.lovable/plan/plan-de-depuración-de-la-cámara-a-la-señal-estabilizada-fase-2027-01-02.md`

Hecho (enero 2027): línea de base (1046 pruebas); retiro de BioMind y cámara frontal; ramas muertas de `constrained`; contadores sin lectura; limitador de pendiente único; métricas de calidad armadas una vez; histograma y vistas de escena sin reservar memoria; envío de cuadros único; 31 umbrales sin uso y bloque del copiloto; funciones DSP sin uso; acentos corruptos.

Segunda pasada, cámara y estabilización (enero 2027): `clamp01`/`finiteClamp01` únicas en `utils/math` (8 copias fuera); `prefersReducedMotion` y `formatAcquisitionStatus` sin llamadas, fuera; la pantalla de estabilización muestra la etapa publicada por el router (antes la del procesador: dos pantallas podían discrepar); guía de colocación de una sola vez (`placementGuide.ts`). Cámara (`CameraView`, `useFrameLoop`, `lib/device`): sin bloques duplicados ni exportaciones muertas.

Decisión del dueño: conservar la calibración de negro (`calibrateZlo`) tal como está, sin conectarla a nuevos cálculos. `MeasurementWindowValidator` queda fuera del tramo cámara→estabilización.

Revisión del estado de contacto: escritura limitada al procesador canónico; detección óptica, continuidad viva, reconciliación fisiológica y pérdida/reset tienen responsabilidades distintas. Se unificó solo la asignación idéntica a UNSTABLE de las dos ramas de continuidad. Tres pruebas caracterizan estas rutas antes y después; no cambian umbrales, contadores ni puertas de pulso.

Pendiente (cambian comportamiento: cada uno se valida contra las sesiones reales `deviceSession*.test.ts`):
- [x] Paso 3a: señal, estadísticas y confirmación de cuadro en una sola entrega entre hilos (antes dos mensajes por cuadro con señal). Se conserva el orden señal→liberación y la liberación en `finally`, también sin señal o ante errores; laboratorio conserva token y número de cuadro. Pruebas de caracterización previas y posteriores; DSP y contacto sin cambios. Validación: 1057 pruebas en 109 archivos; grabación real 537/537 cuadros estables, primera estabilidad a 4592,9 ms (igual que antes); compilación, lint y guardas correctos; monitor y Ajustes comprobados en navegador. Falta medir fluidez con cámara y dedo en teléfono físico.
- [ ] Paso 3b: diagnóstico pesado a 5 Hz; lectura de píxeles en el Worker (capability-gated, medir antes); revisar el texto de diagnóstico (`message`) restante fuera del camino por cuadro.
- [ ] Paso 4: evaluar cambios de comportamiento de las etapas de `contactState` solo con evidencia de conflicto (las escrituras actuales son secuenciales dentro del mismo procesador); contadores de cuadros → tiempo; un solo recorrido del cuadro (ROI + campo cardíaco + grises). Calibración de negro conservada por decisión del dueño.
- [ ] Paso 5: partir `processFrame` en etapas; SNR real y quitar la cuenta doble `relativePower = periodicity` (recalibrar SQI); una sola máquina SEARCHING/STABILIZING/READY (`AcquisitionStabilizer` vs `signalStabilization`); respiración por acelerómetro a módulo propio sin asignaciones.
- [ ] Paso 6: umbrales sueltos restantes en `PPGSignalProcessor` y `cameraDeviceProfile` a `vitalThresholds`; `clamp` de 3 argumentos (5 copias locales: difieren de `utils/math` si lo > hi, verificar llamadas antes de unir); `MeasurementWindowValidator` (clase sin instanciar); umbrales sin uso fuera de alcance (SPO2/BP/ARRHYTHMIA/CALIBRATION_CONFIG).
- [ ] Paso 7: segunda y tercera pasada completas; prueba en teléfono real.
