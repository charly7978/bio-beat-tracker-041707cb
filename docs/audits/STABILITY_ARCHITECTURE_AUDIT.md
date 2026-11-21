# Auditoría de estabilidad PPG — Mapa de sistemas existentes

**Código base fijado:** `f2a02284b660e88f514edde8bd565be4a5ff3213`. **Rama documental:** `audit/signal-stability-consolidation`.

**Restricción del proyecto:** No introducir estabilizadores, generadores de muestras, interpolación fisiológica, sistemas de contacto paralelos, ni borrados antes de demostrar equivalencia funcional. La inspección de cada línea genera un inventario y un índice de decisiones, pero no acredita pruebas clínicas ni ejecución real.

## Nivel 1 — 15 módulos críticos examinados íntegramente

| Módulo | Líneas | Contacto | Adquisición/histéresis | Tiempo | ROI | Calidad | Resets |
|---|---:|---:|---:|---:|---:|---:|---:|
| `src/modules/signal-processing/PPGSignalProcessor.ts` | 1922 | 94 | 84 | 129 | 158 | 102 | 53 |
| `src/lib/finger/cardiacModeLockIn.ts` | 1418 | 0 | 16 | 0 | 89 | 19 | 4 |
| `src/lib/signal/adaptivePixelRoi.ts` | 616 | 0 | 11 | 8 | 56 | 8 | 5 |
| `src/lib/finger/fingerContactSignature.ts` | 148 | 0 | 3 | 0 | 1 | 0 | 1 |
| `src/lib/finger/fingerSceneClassifier.ts` | 204 | 8 | 9 | 0 | 23 | 2 | 0 |
| `src/lib/finger/fingerMotionContinuity.ts` | 43 | 0 | 6 | 1 | 0 | 2 | 0 |
| `src/lib/finger/fingerPlacementEvidence.ts` | 364 | 4 | 5 | 0 | 16 | 4 | 3 |
| `src/lib/acquisition/AcquisitionStabilizer.ts` | 156 | 4 | 25 | 0 | 1 | 7 | 0 |
| `src/lib/acquisition/MeasurementWindowValidator.ts` | 131 | 0 | 1 | 8 | 2 | 3 | 0 |
| `src/lib/acquisition/resolveAcquisitionStatus.ts` | 56 | 5 | 5 | 5 | 0 | 9 | 0 |
| `src/lib/measurement/signalStabilization.ts` | 175 | 0 | 28 | 0 | 0 | 10 | 0 |
| `src/lib/measurement/measurementSessionLatch.ts` | 113 | 0 | 31 | 1 | 0 | 1 | 0 |
| `src/lib/measurement/measurementReadiness.ts` | 109 | 7 | 11 | 3 | 0 | 6 | 0 |
| `src/modules/signal-quality/SignalQualityIndex.ts` | 282 | 6 | 8 | 7 | 0 | 35 | 0 |
| `src/lib/device/exposureRecovery.ts` | 262 | 5 | 23 | 14 | 1 | 5 | 6 |

**Fallas:** ninguna.

## Índice de líneas sensibles para inspección manual

### `src/modules/signal-processing/PPGSignalProcessor.ts` (1922 líneas)

Importa módulos vinculados: `../../types/signal`, `./BandpassFilter`, `./PPGSignalSplitter`, `../../lib/perf/backpressureConfig`, `../../types/measurements`, `../signal-quality/SignalQualityIndex`, `../../config/signalProcessing`, `../../lib/signal/adaptivePixelRoi`, `../../lib/finger/cardiacModeLockIn`, `../../lib/finger/fingerMotionContinuity`, `../../lib/finger/fingerContactSignature`, `../../lib/finger/fingerPlacementEvidence`, `../../lib/pressure/signalEtiology`, `../../lib/finger/fingerSceneClassifier`, `../../lib/finger/fingerPlacementProfile`, `../../types/signal`, `../../lib/device/cameraDeviceProfile`, `../../lib/acquisition/AcquisitionStabilizer`, `../../config/signalProcessing`, `../../lib/signal/timedSamples`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 31 | `resetZlo,` | reset |
| 35 | `resetPlacementEvidence,` | reset |
| 62 | `resetPulseAgc,` | reset |
| 193 | `private contactState: ContactState = 'NO_CONTACT';` | contact |
| 276 | `private readonly acquisitionState: AcquisitionState = createAcquisitionState();` | acquisition |
| 307 | `this.reset();` | reset |
| 337 | `if (frameTimestampMs !== undefined) {` | sampling |
| 338 | `if (!Number.isFinite(frameTimestampMs) \|\| frameTimestampMs <= 0) return;` | sampling |
| 339 | `if (this.lastAcquisitionTimestampMs > 0) {` | acquisition,sampling |
| 340 | `if (timestamp <= this.lastAcquisitionTimestampMs) return;` | acquisition,sampling |
| 341 | `if (timestamp - this.lastAcquisitionTimestampMs > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs) {` | acquisition,sampling |
| 344 | `this.reset();` | reset |
| 347 | `this.lastAcquisitionTimestampMs = timestamp;` | acquisition,sampling |
| 376 | `if (this.lastSpatialEpoch !== observation.epoch \|\| cameraChanged \|\| photometricStep \|\| (this.analysisValid && !observationValid)) {` | acquisition |
| 379 | `if (cameraChanged) this.pixelRoi.reset();` | roi,reset |
| 380 | `this.lastSpatialEpoch = observation.epoch;` | acquisition |
| 433 | `if (this.contactState !== 'NO_CONTACT' && !liveFinger) {` | contact |
| 434 | `if (this.shouldHoldFingerContinuity(roi, timestamp)) {` | acquisition,sampling,roi |
| 437 | `this.liveFingerMissStreak = 0;` | contact |
| 438 | `this.contactState = 'UNSTABLE_CONTACT';` | contact |
| 442 | `if (this.liveFingerMissStreak >= grace && !this.cameraHints.constrained) {` | contact |
| 445 | `this.contactState = 'UNSTABLE_CONTACT';` | contact |
| 451 | `this.liveFingerMissStreak = 0;` | contact |
| 454 | `if (this.contactState === 'NO_CONTACT') {` | contact |
| 487 | `if (r > 253 && g > 252) rejectionStatus = "SATURATED";` | quality |
| 494 | `else if (motionArtifact) rejectionStatus = "MOTION_ARTIFACT";` | quality |
| 495 | `else if (this.pixelStride > 6) rejectionStatus = "LOW_FPS";` | sampling |
| 498 | `if (rejectionStatus && rejectionStatus !== "WARMUP" && rejectionStatus !== "MOTION_ARTIFACT") {` | quality |
| 651 | `this.contactState === 'STABLE_CONTACT',` | contact |
| 750 | `(this.lastInstantFinger \|\| this.contactState === 'STABLE_CONTACT');` | contact |
| 754 | `if (motionArtifact) {` | quality |
| 755 | `this.postMotionRecoveryUntilMs = timestamp + CAPTURE_TIMING_DEFAULTS.motionRecoveryMs;` | acquisition,sampling |
| 809 | `pulsatilityValue: this.contactState === 'STABLE_CONTACT' ? perfusionIndex : 0,` | contact,quality |
| 812 | `if (!signalPathActive && this.analysisValid) diagnostics.continuity.reason = 'NO_CARDIAC_EVIDENCE';` | acquisition |
| 931 | `if (roi.clippedRatio >= CAMERA_EXPOSURE_RECOVERY_DEFAULTS.clippedFraction \|\| this.smoothedRed > 250) return 'SATURATED';` | acquisition,roi,quality |
| 932 | `if (this.underexposureEma > 0.5) return 'UNDEREXPOSED';` | quality |
| 937 | `return 'LOW_FPS';` | sampling |
| 943 | `return shouldPreserveFingerContinuity({` | acquisition |
| 957 | `const previousState = this.contactState;` | contact |
| 964 | `this.lastOpticalContactMs = timestamp;` | sampling |
| 973 | `this.contactState = 'UNSTABLE_CONTACT';` | contact |
| 990 | `} else if (this.shouldHoldFingerContinuity(roi, timestamp)) {` | acquisition,sampling,roi |
| 993 | `this.contactState = 'UNSTABLE_CONTACT';` | contact |
| 994 | `} else if (this.fingerDetected) {` | contact |
| 996 | `this.contactState = 'UNSTABLE_CONTACT';` | contact |
| 998 | `this.contactState = 'NO_CONTACT';` | contact |
| 1001 | `if (this.noContactHardStreak >= hints.bufferResetAfterNoContact) {` | reset |
| 1007 | `} else if (this.instantLostStreak <= hints.instantLostToUnstable && this.isLiveFingerFrame(roi)) {` | contact,roi |
| 1008 | `this.contactState = 'UNSTABLE_CONTACT';` | contact |
| 1010 | `this.contactState = 'NO_CONTACT';` | contact |
| 1017 | `if (previousState === 'NO_CONTACT' && this.contactState !== 'NO_CONTACT') {` | contact |
| 1018 | `// Siempre resetear al salir de NO_CONTACT: si el gap fue corto (p. ej.` | reset |
| 1021 | `this.resetSignalTrackingBuffers();` | reset |
| 1022 | `this.resetBaselines();` | reset |
| 1025 | `} else if (this.contactState !== 'NO_CONTACT') {` | contact |
| 1045 | `if (!this.fingerDetected \|\| (!this.lastInstantFinger && this.instantLostStreak > 2)) {` | contact |
| 1046 | `if (this.contactState === 'STABLE_CONTACT') {` | contact |
| 1047 | `this.contactState = 'UNSTABLE_CONTACT';` | contact |
| 1079 | `} else if (this.contactState === 'STABLE_CONTACT' \|\| this.stableNoPulseStreak > 0) {` | contact |
| 1088 | `if (this.contactState === 'STABLE_CONTACT') {` | contact |
| 1091 | `this.contactState =` | contact |
| 1096 | `this.contactState = stable ? 'STABLE_CONTACT' : 'UNSTABLE_CONTACT';` | contact |
| 1102 | `this.contactState = 'NO_CONTACT';` | contact |
| 1109 | `this.liveFingerMissStreak = 0;` | contact |
| 1111 | `resetPlacementEvidence();` | reset |
| 1114 | `this.cardiacMode.reset();` | reset |
| 1117 | `this.resetSignalTrackingBuffers();` | reset |
| 1118 | `this.resetBaselines();` | reset |
| 1119 | `this.roiRedPulseRing.reset();` | roi,reset |
| 1163 | `if (this.fingerDetected) {` | contact |
| 1164 | `if (ensembleScore > F.ENSEMBLE_FINGER_THRESHOLD * 0.8) return true;` | acquisition |
| 1165 | `if (passesFingerMaintain(raw, smoothed, spatial, ensembleScore)) return true;` | contact |
| 1178 | `return passesLiveFingerContact(raw, smoothed, spatial, ensembleScore);` | contact |
| 1215 | `if (this.motionScore > F.ACQUIRE_MAX_MOTION_SOFT) return false;` | quality |
| 1251 | `if (!passesLiveFingerContact(raw, smoothed, spatial, this.lastEnsembleScore)) {` | contact |
| 1254 | `if (this.fingerDetected) return true;` | contact |
| 1265 | `return { x: roi.roiX, y: roi.roiY, width: roi.roiW, height: roi.roiH };` | roi |
| 1336 | `if (this.lastFrameTimestamp === 0) {` | sampling |
| 1337 | `this.lastFrameTimestamp = timestamp;` | sampling |
| 1342 | `this.lastFrameTimestamp = timestamp;` | sampling |
| 1344 | `if (delta < 1000 / CAPTURE_TIMING_DEFAULTS.maxSampleRateHz \|\| delta > 1000 / CAPTURE_TIMING_DEFAULTS.minSampleRateHz) return;` | sampling |
| 1358 | `if (Math.abs(estimatedFps - this.estimatedSampleRate) > 2) {` | sampling |
| 1396 | `this.rawBuffer.reset(); this.filteredBuffer.reset();` | reset |
| 1397 | `this.filteredTimestampBuffer.reset();` | sampling,reset |
| 1398 | `this.redBuffer.reset(); this.greenBuffer.reset(); this.blueBuffer.reset();` | reset |

*53 líneas candidatas adicionales indexadas en el recorrido, pero no incluidas en esta tabla abreviada.*

### `src/lib/finger/cardiacModeLockIn.ts` (1418 líneas)

Importa módulos vinculados: ninguno detectado.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 311 | `this.reset();` | reset |
| 332 | `this.releasedSinceMs = 0; this.stateDwellMs = 0;` | acquisition |
| 339 | `private resetWindow(): void {` | reset |
| 347 | `this.trackingSinceMs = 0; this.degradedSinceMs = 0; this.releasedSinceMs = 0; this.stateDwellMs = 0;` | acquisition |
| 366 | `if (gapMs > P.MAX_GAP_MS) this.resetWindow();` | reset |
| 466 | `if (v >= P.TILE_LOW && v <= P.TILE_HIGH) ok++;` | roi |
| 468 | `if (n === 0 \|\| ok / n < P.TILE_VALID_FRACTION) {` | roi |
| 504 | `if (Math.abs(med) > threshold) {` | acquisition |
| 852 | `if (this.tileAmp[k] >= 0.25 * aMax) core++;` | roi |
| 871 | `if (this.tileAmp[k] <= P.AMPLITUDE_MIN) continue;` | roi |
| 892 | `if (this.tileAmp[k] <= P.AMPLITUDE_MIN) continue;` | roi |
| 977 | `if (k >= 0 && k < N_TILES && this.tileAmp[k] >= 0.25 * aMax) return true;` | roi |
| 988 | `if (validFrac < P.TILE_VALID_FRACTION) continue;` | roi |
| 1155 | `if (border) { bgSum += this.tileAmp[k]; bgCount++; }` | roi |
| 1156 | `if (tx >= mid - 1 && tx <= mid && ty >= mid - 1 && ty <= mid) { coreSum += this.tileAmp[k]; coreCount++; }` | roi |
| 1191 | `for (let k = 0; k < N_TILES; k++) if (this.weightScratch[k] > 0) positives.push(this.weightScratch[k]);` | roi |
| 1271 | `if (prev <= 0 \|\| tsMs - this.lastFreqTs > P.FREQ_HOLD_MS) {` | acquisition |
| 1333 | `if (this.state === 'TRACKING' && next !== 'TRACKING' && next !== 'RELEASED' && this.stateDwellMs < P.TRACKING_DWELL_MS) {` | acquisition |
| 1355 | `this.stateDwellMs = 0;` | acquisition |

### `src/lib/signal/adaptivePixelRoi.ts` (616 líneas)

Importa módulos vinculados: `@/config/signalProcessing`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 233 | `this.lastTimestamp = null;` | sampling |
| 260 | `if (timestampMs !== undefined && Number.isFinite(timestampMs)) {` | sampling |
| 261 | `if (this.lastTimestamp !== null) {` | sampling |
| 263 | `if (elapsed <= 0 \|\| elapsed > S.maxFrameGapMs) {` | sampling |
| 268 | `this.lastTimestamp = timestampMs;` | sampling |
| 330 | `if (r >= P.SATURATION_RED) { saturated++; continue; }` | quality |
| 331 | `if (r <= P.UNDEREXPOSED_RED) { underexposed++; continue; }` | quality |
| 424 | `if (!valid && this.observationWasValid) this.epoch++;` | acquisition |
| 439 | `if (this.hasPrevMask) {` | roi |
| 499 | `if (!this.hasPrevMask \|\| this.frameNumber < 2) return unchanged;` | roi |
| 503 | `if (this.effectiveMask[gy * this.gridW + gx]) visible++;` | roi |
| 519 | `if (!this.effectiveMask[idx] \|\| !this.prevMask[old] \|\|` | roi |

### `src/lib/finger/fingerContactSignature.ts` (148 líneas)

Importa módulos vinculados: ninguno detectado.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 30 | `export function resetZlo(): void {` | reset |
| 118 | `return metrics.ensembleScore > VITAL_THRESHOLDS.FINGER.ENSEMBLE_FINGER_THRESHOLD;` | acquisition |

### `src/lib/finger/fingerSceneClassifier.ts` (204 líneas)

Importa módulos vinculados: `./fingerContactSignature`, `./fingerPlacementProfile`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 45 | `if (spatial.fingerTileCount < F.MIN_FINGER_TILES_FOR_WEIGHTING) return false;` | roi |
| 51 | `if (ensembleScore !== undefined && ensembleScore > F.ENSEMBLE_FINGER_THRESHOLD * 0.85) {` | acquisition |
| 79 | `if (ensembleScore !== undefined && ensembleScore > F.ENSEMBLE_FINGER_THRESHOLD * 0.8) {` | acquisition |
| 95 | `if (opts?.ensembleScore !== undefined && opts.ensembleScore > F.ENSEMBLE_FINGER_THRESHOLD) {` | acquisition |
| 96 | `if (spatial.coverageRatio >= F.MIN_COVERAGE * 0.88 && spatial.fingerTileCount >= F.MIN_FINGER_TILES_FOR_WEIGHTING) {` | roi |
| 101 | `if (!passesLiveFingerContact(raw, smoothed, spatial, opts?.ensembleScore)) return false;` | contact |
| 139 | `if (ensembleScore !== undefined && ensembleScore > F.ENSEMBLE_FINGER_THRESHOLD * 0.75) {` | acquisition |
| 140 | `if (roiRedCv >= F.ROI_RED_CV_MIN * 0.8) return true;` | roi |
| 142 | `if (roiRedCv < F.ROI_RED_CV_MIN) return false;` | roi |
| 143 | `if (isExposureFlickerNotFingerPulse(roiRedCv, smoothed, F.PULSATILE_ACQUIRE_RB)) return false;` | roi |
| 162 | `if (roiRedCv < 0.028) return false;` | roi |
| 202 | `return { fingerDetected, ensemble };` | contact |

### `src/lib/finger/fingerMotionContinuity.ts` (43 líneas)

Importa módulos vinculados: ninguno detectado.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 29 | `e.msSinceLastOpticalContact > MICRO_MOTION_CONTACT_HOLD_MS) return false;` | acquisition |
| 33 | `if (e.clippedRatio >= 0.5) return false;` | quality |

### `src/lib/finger/fingerPlacementEvidence.ts` (364 líneas)

Importa módulos vinculados: `@/lib/pressure/signalEtiology`, `@/lib/pressure/transmuralPressureModel`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 34 | `resetTransmuralState,` | reset |
| 48 | `* exige centrar tejido que ya entrega señal. Un 'READY' de aquí más un 'acquisitionStage === 'READY'' del` | acquisition |
| 141 | `export function resetPlacementEvidence(): void {` | reset |
| 142 | `resetTransmuralState(model);` | reset |

### `src/lib/acquisition/AcquisitionStabilizer.ts` (156 líneas)

Importa módulos vinculados: `@/types/signal`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 18 | `export type AcquisitionStage = 'SEARCHING' \| 'STABILIZING' \| 'READY';` | acquisition |
| 123 | `if (state.belowExitFrames >= A.EXIT_DWELL_FRAMES) {` | acquisition |
| 124 | `state.stage = 'STABILIZING';` | acquisition |
| 126 | `} else if (warmedUp && state.aboveEnterFrames >= A.READY_DWELL_FRAMES) {` | acquisition |
| 129 | `state.stage = 'STABILIZING';` | acquisition |

### `src/lib/acquisition/MeasurementWindowValidator.ts` (131 líneas)

Importa módulos vinculados: ninguno detectado.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 97 | `if (sqiMedian < 30) reasons.push("Calidad de señal insuficiente (SQI mediano bajo)");` | quality |
| 99 | `if (fpsMedian < 24) reasons.push("Rendimiento del dispositivo bajo (FPS < 24)");` | sampling |
| 128 | `return { sqiMedian: 0, piMedian: 0, fpsMedian: 0, jitterMedian: 0, motionP95: 0, clippingRatio: 0, validContactRatio: 0 };` | sampling |

### `src/lib/acquisition/resolveAcquisitionStatus.ts` (56 líneas)

Importa módulos vinculados: `@/types/measurements`, `@/types/signal`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 30 | `if (!input.fingerDetected \|\| input.contactState === 'NO_CONTACT') {` | contact |
| 34 | `if (input.saturationRatio > 0.75) return 'SATURATED';` | quality |
| 35 | `if ((input.underexposureRatio ?? 0) > 0.82) return 'UNDEREXPOSED';` | quality |
| 36 | `if (input.motionScore > Q.MAX_MOTION) return 'MOTION_ARTIFACT';` | quality |
| 37 | `if (input.fpsEffective > 0 && input.fpsEffective < 20) return 'LOW_FPS';` | sampling |
| 38 | `if (input.timestampJitterMs > Q.MAX_JITTER_MS) return 'LOW_FPS';` | sampling |
| 40 | `if (input.perfusionIndex > 0 && input.perfusionIndex < Q.MIN_PI * 0.35) {` | quality |
| 48 | `if (input.coverageRatio > 0.55 && input.perfusionIndex < Q.MIN_PI * 0.5) {` | quality |
| 52 | `if (input.frameDropRatio > 0.25) return 'LOW_FPS';` | sampling |
| 54 | `return input.contactState === 'STABLE_CONTACT' ? 'VALID' : 'WARMUP';` | contact |

### `src/lib/measurement/signalStabilization.ts` (175 líneas)

Importa módulos vinculados: ninguno detectado.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 15 | `export type StabilizationStage = 'SEARCHING' \| 'STABILIZING' \| 'READY';` | acquisition |
| 53 | `return { bpmTimes: [], bpmVals: [], qualityStreak: 0, stabilized: false, progress: 0 };` | acquisition |
| 73 | `return { stage: 'SEARCHING', progress: state.progress, stabilized: false, reason: 'NO_CONTACT' };` | acquisition |
| 140 | `if (converged && qualitySustained) state.stabilized = true; // latch` | acquisition |
| 145 | `if (state.stabilized) {` | acquisition |

### `src/lib/measurement/measurementSessionLatch.ts` (113 líneas)

Importa módulos vinculados: ninguno detectado.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 71 | `if (isPeak && peakBpm >= SESSION_LATCH.MIN_BPM && rawSqi >= SESSION_LATCH.MIN_SQI) {` | acquisition |
| 104 | `return latch.established && peakRecent && rawSqi >= SESSION_LATCH.MIN_SQI;` | acquisition |
| 106 | `if (!latch.established) return false;` | acquisition |

### `src/lib/measurement/measurementReadiness.ts` (109 líneas)

Importa módulos vinculados: `@/types/signal`, `./measurementSessionLatch`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 48 | `input.contactState === 'STABLE_CONTACT' && !input.motionArtifact &&` | contact,quality |
| 88 | `const confScale = contactState === 'STABLE_CONTACT' ? 1 : 0.85;` | contact |

### `src/modules/signal-quality/SignalQualityIndex.ts` (282 líneas)

Importa módulos vinculados: `../../types/measurements`, `../../types/measurements`, `../../types/signal`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 53 | `if (perfusionIndex < 0.00008) return 0;` | quality |
| 54 | `if (saturationRatio > 0.8) return 5;` | quality |
| 74 | `if (skewness > VITAL_THRESHOLDS.QUALITY.SKEWNESS_SQI_HIGH) {` | acquisition |
| 76 | `} else if (skewness > VITAL_THRESHOLDS.QUALITY.SKEWNESS_SQI_LOW) {` | acquisition |
| 145 | `if (typeof base.sqi !== 'number' \|\| base.sqi <= 0) {` | quality |
| 163 | `if (contactState === 'NO_CONTACT') {` | contact |
| 178 | `return sqi >= 55 && pi >= 0.0012;` | quality |
| 186 | `return sqi >= 12 && pi >= 0.00028;` | quality |
| 205 | `if (hard && hard !== 'WARMUP' && hard !== 'MOTION_ARTIFACT') {` | quality |
| 275 | `if (hard === 'MOTION_ARTIFACT' && state.displayStatus === 'VALID') {` | quality |
| 276 | `return 'MOTION_ARTIFACT';` | quality |

### `src/lib/device/exposureRecovery.ts` (262 líneas)

Importa módulos vinculados: `@/config/signalProcessing`.

| Línea | Condición, decisión o cambio de estado | Categorías |
|---:|---|---|
| 14 | `interface ExposureSettings {` | reset |
| 26 | `return [p.sealRatio, p.tissueRed, p.clippedRatio].every(Number.isFinite) &&` | contact,quality |
| 86 | `return { revision: this.acquisitionRevision, settling: this.transitionsPending > 0 };` | acquisition |
| 100 | `if (!marked && isCurrent()) { this.acquisitionRevision++; marked = true; }` | acquisition |
| 155 | `if (this.acquisitionRestoring \|\| this.finalLockRequested \|\| track.readyState !== 'live') {` | acquisition |
| 159 | `if (!Number.isFinite(timestampMs) \|\| timestampMs <= 0 \|\| !validPhotometry(p)) {` | sampling |
| 166 | `if (timestampMs === this.lastObservationMs) return Promise.resolve();` | sampling |
| 167 | `if (timestampMs < this.lastObservationMs \|\| timestampMs - this.lastObservationMs > C.observationGapMs) {` | sampling |
| 171 | `if (timestampMs < this.lastObservationMs) this.lastAttemptMs = null;` | sampling |
| 173 | `this.lastObservationMs = timestampMs;` | sampling |
| 176 | `if (p.sealRatio < VITAL_THRESHOLDS.PRESSURE.COVER_MIN) {` | contact,acquisition |
| 179 | `if (timestampMs - this.uncoveredSinceMs >= C.clippingDwellMs && this.status !== 'unsupported') {` | acquisition,sampling |
| 204 | `if (timestampMs - this.clippingSinceMs < C.clippingDwellMs \|\|` | acquisition,sampling |
| 205 | `(this.lastAttemptMs !== null && timestampMs - this.lastAttemptMs < C.cooldownMs)) return Promise.resolve();` | sampling |
| 230 | `const before = (track.getSettings?.() ?? {}) as ExposureSettings;` | reset |
| 245 | `this.lastAttemptMs = timestampMs;` | sampling |
| 250 | `const after = (track.getSettings?.() ?? {}) as ExposureSettings;` | reset |

## Próximos controles antes de retirar código

1. Trazar los importadores/consumidores reales de cada módulo y el propietario de cada estado.
2. Identificar combinaciones de pérdida de contacto, saltos de timestamp, epochs ópticas, cambios de exposición y camera revision.
3. Clasificar cada reset como requerido, redundante o conflictivo; no borrar hasta contar con pruebas de comportamiento anterior y nuevo.
4. Crear los ensayos de regresión de microcortes y no-contacto, comprobar tipos y build y pruebas en teléfono.
