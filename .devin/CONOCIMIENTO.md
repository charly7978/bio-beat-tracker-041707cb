# CONOCIMIENTO — Biblia técnica del proyecto

> Documento de referencia permanente. Se alimenta de literatura primaria (papers, FDA, docs oficiales Android) y del conocimiento de dominio. **Regla**: antes de proponer o tocar código, consultar la sección relevante. Lo que aquí falta = pendiente de profundizar, no "no se sabe".
> Última actualización: 2025-12-14 — primera compilación profunda.

---

## 1. Fisiología cardiovascular (base de todo lo que medimos)

### 1.1 El ciclo cardíaco y la onda de pulso
- La onda PPG refleja el volumen sanguíneo pulsátil en microcirculación cutánea. Componentes fiduciales: pie (onset), pico sistólico, **dicrotic notch** (incisura dicrótica = cierre aórtico), pico dicrótico, diástole. Los puntos fiduciales se extraen de la señal y sus derivadas 1ª/2ª (Savitzky-Golay en literatura).
- **Insight accionable**: la morfología (no solo la frecuencia) es la señal rica — el dicrotic notch y la rigidez arterial necesitan ~15-20 muestras/ciclo → justifica fps ≥45-60 en A3.

### 1.2 Presión arterial y PWA
- **Modelo físico real**: la pared arterial es viscoelástica (Kelvin-Voigt): `V(ω) = P(ω)/(jωη + E)` — la PPG es una versión **low-pass filtrada** de la presión. La amplitud PPG depende de E (módulo elástico) y η (viscosidad), NO solo de la PA → la PA estimada por amplitud/morfología PPG **requiere calibración por individuo** y deriva con tono vascular (frío, estrés, cafeína).
- **PTT/PAT** (pulse transit time): inversamente proporcional a PA pero exige DOS sensores sincronizados + calibración individual → inviable con una sola cámara; la literatura lo confirma como limitación.
- **Parámetro RAS** (Relative Amplitude of Secondary peak, del dicrotic notch): mejora estimación SBP vía PTT en ejercicio (error ~1.7±6.8 mmHg) — candidato futuro para robustecer nuestra PA sin segundo sensor.
- **Estado del arte cuffless**: MAE realista ~3-5 mmHg en laboratorio con calibración; ISO 81060-2 es el estándar de validación. Nuestra aproximación (Windkessel + calibración por tensiómetro) es coherente con la literatura; NUNCA presentar sin referencia como medición clínica.

### 1.3 SpO₂ — física y límites duros
- **Ratio-of-ratios (RoR)**: `R = (AC_red/DC_red)/(AC_ir/DC_ir)` → SpO₂ por calibración empírica por dispositivo+sujeto. Es EMPÍRICA: el oximeter comercial se calibra con CO-oximetría in vitro en voluntarios sanos → **precisión ~2-4% declarada, peor en hipoxemia real y piel oscura**.
- **Por qué la cámara no es un oximeter**: los canales RGB de la cámara NO son bandas rojo/NIR controladas; el "IR" del flash es visible filtrado por el sensor. La revisión Electronics 2025 concluye: RGB-only SpO₂ es útil en condiciones controladas pero **NO es SpO₂ clínico sin validación fuerte** (rango estrecho, poca hipoxemia testeada, sub-reporte demográfico).
- **No-linealidad de cámara**: tone mapping y sensor threshold (Zero Light Offset) distorsionan el RoR — un estudio de calibración benchtop logró +74% accuracy linealizando. → Nuestro `opticalCalibrationModel`/perfil por sensor va en la dirección correcta.
- **Dishemoglobinas** (carboxi/MetHb): la PPG de 2 longitudes NO las detecta — un oximeter multi-longitud sí. Limitación a declarar, no ocultar.
- **Vías alternativas de medir oxígeno** (para el compendio futuro): gasometría arterial (gold standard invasivo), CO-oximetría de laboratorio, oximetría transcutánea (TcPO₂, electrodos calentados), capnografía (EtCO₂ — correlato ventilatorio), pulsioximetría multi-longitud. Cada una con su compromiso invasividad/costo.

### 1.4 HRV, RSA y arritmias
- **RSA = ahora "RespHRV"** (recomendación internacional Nature Reviews Cardiology 2025): la variación RR en fase con la respiración es mediada por eferencia vagal — marcador de salud autonómica, **atenuada en insuficiencia cardíaca e hipertensión**. CUIDADO: la amplitud RSA está confundida por profundidad/frecuencia respiratoria — no es "tono vagal" puro.
- **Bandas HRV**: HF >0.15Hz ≈ respiratorio; ~0.1Hz = ondas de Mayer (barorreflejas); LF = mixto. La interpretación banda→sistema nervioso es "demasiado simplista" (Pitfalls paper) — no sobre-leer.
- **Detección de FA por PPG**: estado del arte validado — WATCH AF trial (sens 93.7%, esp 98.2%), Fitbit Heart Study (PPV 98.2% en ≥65 años con 11 taquigramos irregulares consecutivos de 5min), algoritmos AFEvidence/COSEn en reloj (sens ~96%, esp ~98%). Patrón: ventana de 5min, irregularidad RR, exclusión de artefactos por acelerómetro + análisis tiempo-frecuencia. → Nuestro `arrhythmia-processor` (RMSSD/Shannon) está en la familia correcta; la validación contra Holter es el gap honesto.
- **Implicación para la app**: la irregularidad de pulso es un hallazgo REAL con valor clínico probado — pero la especificidad contra Holter/ECG es lo que falta documentar.

### 1.5 Microcirculación y capilares
- **Índice de hemoglobina cutánea por smartphone** (SkinSight, Skin Res Technol 2021): tracking de Hb relativo durante oclusión arterial/venosa — ICC 0.92 día-a-día. Prueba que la cámara CAN ver dinámica microvascular más allá del pulsátil cardíaco.
- **Flujo capilar por video**: análisis de contraste de píxeles sobre video de piel evalúa el "polo opuesto" de la circulación (capilares superficiales) — telemedicina ya lo explora.
- **Detección de hipoperfusión**: apps de smartphone (Cardiio/RhythmCam) cribaron isquemia distal con sensibilidad comparable a palpación/Doppler en modelo experimental (92-96% accuracy) — la amplitud PPG como proxy de perfusión es fisiológicamente defendible.
- **Insight para el compendio**: la perfusión no es solo control de calidad — es un **signo vital contextual** (hipoperfusión periférica = shock temprano, vasoconstricción, hipotermia). PI ya lo medimos; falta elevarlo a evidencia del expediente.

---

## 2. Adquisición de señal — física del problema

### 2.1 Por qué la entrada de señal es TODO
- Todos los errores se propagan: un mal fotograma contamina SQI→gates→estimadores→expediente. La regla del proyecto (dedo→señal ~99%) es la correcta: **ningún algoritmo rescata una adquisición mala**.
- El usuario solo debe poner el dedo — la app trabaja por él (presión, posición, quietud, luz, foco). De ahí el gobernador de captura: actuar sobre hardware > pedir al humano que adivine.

### 2.2 Sensores que ya tenemos y su valor real
- **Cámara trasera + flash**: fuente PPG principal. Lentes físicas múltiples + concurrentes = evidencia multi-ángulo (ya implementado).
- **IMU (accel/gyro/lin/gravity)**: motion artefact = enemigo #1 del PPG. Ya integrado (BCG, motion canceller). La literatura MNA (motion & noise artifact) usa acelerómetro + análisis tiempo-frecuencia para rechazo — misma familia que nuestro approach.
- **ALS (ambiente)**: lux alto → anticipar sobreexposición; lux bajo → compensar torch. Ya fluye sin uso → ahora alimenta gobernador.
- **Proximidad**: dedo cerca/lejos → evidencia auxiliar de contacto.
- **VFE (vibración háptica + IMU)**: estimación de fuerza de contacto por respuesta vibratoria — MAE ~9mmHg en oscilometría (literatura). Única vía física de medir presión real sin hardware extra → spike A6.
- **Rolling shutter**: filas muestreadas en instantes distintos → timing intra-frame sub-muestras → potencialmente resolución temporal >fps para PRV/HRV. Candidato honesto go/no-go (spike A5).

### 2.3 Lo que NO sirve a Fase 1 (documentado, no olvidado)
- Micrófono (auscultación/voz) → fases posteriores del compendio.
- Huella/biometría → datos protegidos, no extraíbles por API pública.
- Display programable → Sandwich/SFDI/CDMA son Fases 2-3 del diseño del dueño.
- Cámara frontal rPPG → costo de battery/thermal sin beneficio para Fase 1.

---

## 3. Programación — técnicas de punta aplicadas/verificables

### 3.1 Camera2 (Android nativo)
- **`CONTROL_AE_REGIONS`**: AE converge midiendo la región metering — Skin-AE (IEEE EMBC 2024) demostró control de exposición sobre región de piel: **94% vs 58% de exactitud** en rPPG. OUR app lo aplica al dedo — nadie más lo hace en smartphone PPG.
- **`CONTROL_SETTINGS_OVERRIDE_ZOOM`**: las regiones AE/AWB/AF se aplican como "zoom-related" — escalan con `SCALER_CROP_REGION`. **Implicación**: si el cropRegion cambia, las regiones deben re-escalarse — nuestro mapeo por `SCALER_CROP_REGION` ya lo contempla.
- **`FLASH_STRENGTH_LEVEL`** (API 33+ en CaptureRequest; `FLASH_TORCH_STRENGTH_MAX_LEVEL` API 35; `FLASH_INFO_STRENGTH_DEFAULT/MAXIMUM_LEVEL` API 33): intensidad torch variable — la luz pasa de binaria a palanca continua. Advertencia oficial: niveles >default aumentan riesgo térmico/batería → el gobernador debe preferir el mínimo necesario.
- **AE precapture con flash strength**: la doc oficial recomienda disparar precapture metering al cambiar flash strength para evitar exposición incorrecta — candidato a refinar en A2 si se observan sobreexposiciones post-actuación.
- **`CONTROL_AE_ANTIBANDING_MODE_AUTO`**: rechazo de flicker 50/60Hz — estándar, seguro cuando el HAL lo anuncia.
- **AF MACRO**: puede anunciarse pero ser rechazado por el HAL en sesión → **lección aprendida: NUNCA forzar un control en configure; todo actuador dinámico va por setLiveControls best-effort** (ya corregido).

### 3.2 Web Workers / rendimiento
- **Transferable objects**: `postMessage(buffer, [buffer])` = zero-copy; el buffer se DETACHA en el emisor (byteLength→0). ImageData NO es transferable — se transfiere su `.data.buffer` y se reconstruye.
- **Política latest-wins**: en pipelines de frames, descartar frames viejos > procesar todos — espejo del pendingFrame del DSP. Ya implementado en frameDecoder.worker.
- **Worker spawn ~1-5ms + hop ~0.x ms**: reservar para trabajo >frame budget; NUNCA un mensaje por evento de UI.
- **`createImageBitmap`/`transferToImageBitmap`**: alternativa a getImageData para readback — más barato en pipelines por frame.

### 3.3 Honestidad de medición (no-sim del proyecto)
- Toda estimación = estado + confianza + provenance; jamás un número inventado. La literatura lo confirma: PPG-derived SpO₂/PWA son estimaciones que requieren calibración y validación — el estado VALID del pipeline ≠ exactitud clínica.

---

## 4. Regulación y validación (objetivo FDA)

- **IEC 62304**: ciclo de vida de software para dispositivos médicos — clases A/B/C por riesgo. Nuestro software de medición probablemente clase B/C.
- **FDA "Content of Premarket Submissions for Device Software Functions"** (2023): guía oficial — software verification (¿construido correctamente?) vs software validation (¿satisface el uso previsto?). Exige trazabilidad requisitos→diseño→código→tests — **nuestro provenance/expediente es exactamente esta trazabilidad**.
- **General Principles of Software Validation**: validación = evidencia objetiva de que el software satisface necesidades del usuario/uso previsto.
- **ISO 81060-2**: estándar de validación de PA no invasiva — el benchmark para cualquier afirmación de PA.
- **Implicación**: cada valor publicado debe responder "¿qué algoritmo, qué datos, qué calidad, qué limitaciones?" — el expediente del ResultsModal va en esa dirección.

---

## 5. Vacíos de conocimiento — pendientes de profundizar

- [ ] Dinámica de respuesta térmica de sensores de cámara por chipset (TCL T803E, Snapdragon gama media) — datos empíricos del baseline.
- [ ] Optoelectrónica del flash: espectro real emitido por LED blanco+filtro, dependencia térmica de la intensidad.
- [ ] Aplanamiento de PPG vs tono vascular: cuánto deriva la amplitud con frío/estrés — afecta interpretación de PI.
- [ ] Rolling shutter: line time real por modelo de sensor — pendiente spike A5.
- [ ] VFE: literatura MAE ~9mmHg en oscilometría — pendiente validación propia spike A6.
- [ ] ECG/PPG sincronía: our ppgToEcg model — su error documentado vs literatura.
- [ ] HRV en ventanas cortas (<5min): estabilidad de RMSSD/SDNN en taquigramas de 30-60s vs los 5min de la literatura de FA.
- [ ] SpO₂ en pieles oscuras: errores sistemáticos documentados — cuantificar para nuestra población.
- [ ] Presión transmural modelo: nuestro `transmuralPressureModel` vs literatura de PPG pressure (Khan/Alemohammad).

---

## 6. Reglas de uso de este documento

1. Antes de proponer/implementar: consultar la sección relevante — la respuesta suele estar aquí o marcarla como pendiente.
2. Cuando se estudie algo nuevo: agregarlo clasificado con fuente y fecha. **Acumulativo, nunca borrar.**
3. Si una fuente contradice otra: registrar ambas y la discrepancia — no elegir la conveniente.
4. Lo que la literatura NO resuelve: es territorio de investigación propia (spikes A5/A6) — se documenta honestamente.
5. Este documento + CONTEXTO.md + AGENTS.md = el contexto completo antes de tocar código.

---

## 7. Mapa del código REAL (inventario verificado 2025-12-14 — 198 archivos fuente)

> El código contiene MÁS de lo que el plan asumía. Hallazgos que cambian el mapa:

- **`PPGSignalSplitter.ts`** (módulo canónico): banco de 5 filtros por canal vital — (1) latidos BP 0.5-4.5Hz Butterworth+Hampel, (2) SpO₂ AC/DC separados, (3) morfología BP 0.5-12Hz Bessel fase-lineal + detrend (para fiduciales PA), (4) respiración LP<0.55Hz dual-path RIIV, (5) arritmias BP estrecho 0.5-3.5Hz + notch adaptativo 2×fHR + Hampel suave (preserva PVC). Decisión documentada: NO usar canal azul como referencia ANC (en PPG contacto los 3 canales están dominados por el mismo pulso — LMS cancelaría el latido real).
- **`facePulseChannel.ts` + `facePulsePreference.ts`**: YA EXISTE rPPG facial como canal cardíaco independiente (cámara frontal, segundo stream, no bloquea contacto) — reporta NO_FACE/WEAK_SIGNAL/TRACKING honesto. Estado actual: opt-in OFF por costo. Relevante para compendio multi-evidencia.
- **`signalEtiology.ts`**: motor de inferencia causal DETERMINISTA ya implementado — hipótesis con evidencia física esperada vs observada, anclado en literatura (glomus AV, PI vs tono simpático, recalentamiento local). **El argumento anti-LLM ya está escrito en el código**: "Un LLM añadiría latencia no acotada, dependencia de red, no-determinismo (imposible de testear) y coste por frame" — refuerza la decisión de eliminar BioMind.
- **`transmuralPressureModel.ts`**: modelo de presión transmural (DE/AC por canal) — la base del veredicto de presión.
- **`lib/measurement/`** (14 archivos): measurementCopilot (HMM), readiness, sessionLatch, peakScoring/EmitPolicy, signalStabilization, contactSessionPolicy, detectorCalibration, liveVitalAlerts.
- **`lib/acquisition/`**: AcquisitionStabilizer, MeasurementWindowValidator, resolveAcquisitionStatus + captureGovernor (nuestro).
- **`lib/device/`** (18): frameCadence, frameClock, cameraDeviceProfile, constraintLedger, exposureRecovery, lensPulseConsensus, multisensorMotion, nativeMotionClock, lensCoLocation, acousticPreference(!).
- **`lib/ui/`** (15): beatEnsemble, estimatedEcgRenderer, fingerPlacementOverlay, fingerRidgeTexture, fingerSilhouetteTracker, ppg3dProjection, ppgCanvasRenderer, ppgMonitorClinical, opticalGuideModel, pulseMorphology, monitorLayout/Viewport, previewFeedback, gradientCache, measuredTrace.
- **`lib/sanity/`** (7): integritySentinel/Policy/AuditLog, escalationPolicy, measurementInterpreter, measurementWorld, sanityProfiles, vitalsSanity.
- **`lib/perf/`**: backpressureConfig, indexedDbBuffer. **`lib/recording/`**: sessionRecording, recordingUpload. **`lib/capacitor/`**: healthBridge. **`lib/pressure/`**: signalEtiology + transmuralPressureModel. **`lib/measurements/`**: savePolicy.
- **AGENTS.md ANIDADOS**: `src/modules/signal-processing/AGENTS.md` contiene reglas de dominio críticas (MotionArtifactCanceller RLS — el acelerómetro en reposo LLEVA el latido/BCG y un RLS mal calibrado lo cancelaba; resolución sub-LSB con media recortada; referencia PI aprendida solo con DC quieto; tests de sesión de dispositivo real). **Regla nueva: buscar AGENTS.md en cada directorio antes de tocar código.**

## 8. Medicina ampliada — lo que falta por estudiar (próximas pasadas)

- [ ] Medicina alternativa/holística: diagnóstico por pulsos (medicina china), iris, temperatura periférica como signo, HRV como ventana autonómica en medicina funcional.
- [ ] Medición no invasiva futura: glucosa (PPG+ML es investigación activa, sin validación clínica), colesterol (espectroscopía), PA continua (PWA calibrada).
- [ ] El humano completo: sistemas nervioso autónomo, termorregulación, microcirculación como espejo cardiovascular, sueño/ritmo circadiano en HRV.
- [ ] Interfaz/diseño: los 15 módulos de lib/ui + componentes — estudio de UX médica pendiente.

## 9. La INTERFAZ — lo que el usuario ve (estudio iniciado 2025-12-14)

> "Donde el usuario deposita su vista" — mapa verificado:

- **`Index.tsx` (819 líneas)**: composición de pantallas — welcome → monitor. Componentes: CameraView (preview), OpticalStatus (overlay cámaras), PPGSignalMeter (monitor principal 1085 líneas), SignalStabilizationScreen (pantalla de laboratorio/señal cruda), ResultsModal, AIAnalysisModal, SettingsModal, TelemedicineModal, DisclaimerModal. Hápticos centralizados en listener único.
- **`PPGSignalMeter.tsx` (1085 líneas)**: EL monitor — canvas de onda + guía de colocación + vitales. Aquí vive la experiencia diaria del usuario (pendiente lectura completa línea por línea).
- **`SignalStabilizationScreen.tsx`**: pantalla de diagnóstico — dibuja trazas crudas 6s (acelerómetro, canales), estados acquisitionStage (SEARCHING/STABILIZING/READY), motionCanceller (WARMING/IDLE/LEARNING/CANCELLING/FROZEN), errores de cámara traducidos. Slot `laboratory` = AcquisitionLabPanel + BioMindAssistant.
- **`OpticalStatus.tsx`**: overlay mínimo "Cámaras: verificando/activas N/error" con FPS por lente — solo nativo.
- **`PressureCoach.tsx`**: texto accesible de instrucción de colocación (alternativa al dibujo en cámara).
- **`lib/ui/` (15 módulos, AGENTS.md propio)**: monitorLayout (única fuente de zonas, test anti-solape), beatEnsemble (solo ciclos medidos RR-confirmados, nunca plantilla), fingerPlacementOverlay, opticalGuideModel, ppgCanvasRenderer, ppg3dProjection, pulseMorphology, estimatedEcgRenderer, fingerSilhouetteTracker, fingerRidgeTexture, previewFeedback, measuredTrace, monitorViewport, gradientCache.
- **Componentes restantes por estudiar**: ActionButtons, MonitorControls, PulseIndicator, VitalAlertCard, EcgModelInfo, FacePulseSettings, AcousticContextSettings, SessionRecordingSettings, WebrtcCallWidget, PoincarePlot, DisclaimerModal, EmailAuthForm, AuthEmailReturn, AIAnalysisModal, TelemedicineModal, SettingsModal.
- **Páginas**: ConfirmEmail, ResetPassword, NotFound.

### Hallazgos PPGSignalMeter.tsx (lectura completa 1085 líneas, 2025-12-14)
- **BUG candidato**: `clearBuffer` (handle, L327) no resetea amplitudeStats/bpmStats/bpmTrend/beatHistory/hrvDisplay/ibiDisplay; `handleReset` (L973) sí. Dos caminos de reset con cobertura distinta → stats viejas pueden contaminar nueva sesión si el padre usa clearBuffer.
- **Borderline AGENTS**: useEffect L356 (20 deps) hace EMA waveGain + sampling tendencia BPM en React — display-side, pero es patrón de estimador en React.
- **Perf menor**: `getSafeAreaBottom()` crea/destruye nodo DOM por recomputeLayout; debería cachearse.
- `usePpg3dSettings.getState()` en RAF (L674): lectura imperativa por diseño, ok pero frágil.
- Arquitectura: monolito de render+estado+preview+a11y; patrón renderState correcto, tamaño en el límite.
