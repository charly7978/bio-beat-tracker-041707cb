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


## Nivel 2 — Cadena de captura, enrutamiento y estimación (15 archivos)

| Archivo | Líneas | Reinicios | Condiciones de contacto/ready | Camera/reloj/ROI |
|---|---:|---:|---:|---:|
| `src/components/CameraView.tsx` | 498 | 1 | 0 | 66 |
| `src/hooks/useSignalRouter.ts` | 990 | 28 | 80 | 16 |
| `src/hooks/useMeasurementSession.ts` | 419 | 24 | 0 | 3 |
| `src/hooks/useSignalProcessor.ts` | 368 | 4 | 2 | 9 |
| `src/hooks/useHeartBeatProcessor.ts` | 202 | 8 | 7 | 8 |
| `src/modules/HeartBeatProcessor.ts` | 615 | 4 | 8 | 35 |
| `src/hooks/useFrameLoop.ts` | 112 | 0 | 0 | 7 |
| `src/workers/ppgSignal.worker.ts` | 128 | 3 | 0 | 3 |
| `src/lib/finger/fingerPlacementProfile.ts` | 104 | 0 | 0 | 7 |
| `src/modules/signal-processing/PPGSignalSplitter.ts` | 413 | 24 | 0 | 22 |
| `src/modules/signal-processing/BandpassFilter.ts` | 192 | 1 | 0 | 6 |
| `src/modules/vital-signs/SpO2Calculator.ts` | 445 | 4 | 0 | 29 |
| `src/modules/vital-signs/VitalSignsProcessor.ts` | 1037 | 26 | 0 | 45 |
| `src/config/vitalThresholds.ts` | 878 | 0 | 0 | 27 |

### `src/components/CameraView.tsx` — 498 líneas

**Posibles reinicios/disparadores:**

- L286: `recovery.clear();`

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L8: `import { FingerExposureRecovery, type FingerExposurePhotometry } from '@/lib/device/exposureRecovery';`
- L21: `optimizeForFinger: (redLevel: number) => void;`
- L25: `recoverFingerExposure: (photometry: FingerExposurePhotometry, timestampMs: number) => void;`
- L34: `type TorchCapableConstraint = MediaTrackConstraintSet & { torch?: boolean };`
- L36: `torch?: boolean;`
- L37: `exposureMode?: string;`
- L38: `exposureCompensation?: number;`
- L39: `exposureTime?: number;`
- L48: `torch?: boolean;`
- L49: `exposureMode?: string[];`
- L50: `exposureCompensation?: { min?: number; max?: number };`
- L51: `exposureTime?: { min?: number; max?: number };`
- L60: `torch?: boolean;`
- L61: `exposureMode?: string;`
- L66: `exposureCompensation?: number;`
- L67: `exposureTime?: number;`
- L113: `await track.applyConstraints({ advanced: [constraint] });`
- L140: `if (caps.exposureMode?.includes('continuous')) {`
- L141: `await applyCameraStep(track, { exposureMode: 'continuous' }, 'AE continuo', isCurrent, markChange);`
- L176: `const exposureTime = measuredValue(before.exposureTime, caps.exposureTime);`
- L185: `// Without a measured manual value, leave automatic exposure running. A`
- L186: `// supported manual mode alone cannot reproduce the converged exposure.`
- L187: `if (caps.exposureMode?.includes('manual') && (iso !== undefined || exposureTime !== undefined)) {`
- L188: `if (await applyCameraStep(track, { exposureMode: 'manual' }, 'exposición manual', isCurrent, markChange)) {`
- L191: `if (exposureTime !== undefined) preserved = await applyCameraStep(track, { exposureTime }, 'tiempo convergido', isCurrent, markChange) && preserved;`
- L192: `if (!preserved && caps.exposureMode.includes('continuous')) {`
- L193: `await applyCameraStep(track, { exposureMode: 'continuous' }, 'restaurar AE', isCurrent, markChange);`
- L209: `const exposureRecoveryRef = useRef(new FingerExposureRecovery());`
- L217: `getAcquisitionState: () => exposureRecoveryRef.current.getAcquisitionState(),`
- L225: `const torchVerified = settings.torch === true;`
- L242: `torchSupported: !!caps.torch,`
- L243: `torchActive: settings.torch === true,`
- L244: `torchApplyVerified: torchVerified,`
- L248: `exposureMode: settings.exposureMode,`
- L252: `exposureRecovery: exposureRecoveryRef.current.getDiagnostics(),`
- … 31 ocurrencias adicionales

### `src/hooks/useSignalRouter.ts` — 990 líneas

**Posibles reinicios/disparadores:**

- L85: `resetMorphologyWindow: () => void;`
- L86: `resetRespirationWindow: () => void;`
- L228: `const resetFingerContactSession = useCallback(() => {`
- L229: `processHeartBeat.reset();`
- L248: `bpmSanityRef.current.reset();`
- L251: `displayFilterRef.current.reset();`
- L263: `processVitalSigns.resetMorphologyWindow();`
- L264: `processVitalSigns.resetRespirationWindow();`
- L270: `const resetSessionRefs = useCallback(() => {`
- L271: `displayFilterRef.current.reset();`
- L287: `bpmSanityRef.current.reset();`
- L294: `processVitalSigns.resetMorphologyWindow();`
- L295: `processVitalSigns.resetRespirationWindow();`
- L305: `if (acquisitionEpochRef.current !== null && acquisitionEpochRef.current !== epoch) resetFingerContactSession();`
- L330: `resetFingerContactSession();`
- L345: `resetFingerContactSession();`
- L500: `// No resetear el veredicto con un solo frame NONE: mantener el`
- L586: `processVitalSigns.resetMorphologyWindow();`
- L587: `processVitalSigns.resetRespirationWindow();`
- L632: `// Resetea también el ref del EMA para que el valor caiga a 0 sin decaer.`
- L640: `displayFilterRef.current.reset(['heartRate']);`
- L690: `processHeartBeat.reacquirePeaks(nowT);`
- L697: `processHeartBeat.reacquirePeaks(nowT);`
- L698: `displayFilterRef.current.reset(['spo2', 'bloodPressure']);`
- L726: `displayFilterRef.current.reset();`
- L937: `resetFingerContactSession,`
- L982: `resetFingerContactSession,`
- L983: `resetSessionRefs,`

**Estados y compuertas:**

- L2: `import type { ProcessedSignal, ContactState, FingerPlacementMode } from '@/types/signal';`
- L37: `contactState: ContactState,`
- L39: `fingerConfirmed?: boolean,`
- L41: `sampleValid?: boolean,`
- L156: `const measurementLatchRef = useRef(createMeasurementSessionLatch());`
- L160: `const prevHasUsableContactRef = useRef(false);`
- L172: `// (acquisitionStage READY) no se publica el número de HR (evita BPM errático`
- L175: `const acqReadyLatchRef = useRef(false);`
- L176: `const stabilizationRef = useRef(createStabilizationState());`
- L230: `measurementLatchRef.current = createMeasurementSessionLatch();`
- L240: `acqReadyLatchRef.current = false;`
- L241: `stabilizationRef.current = createStabilizationState();`
- L277: `measurementLatchRef.current = createMeasurementSessionLatch();`
- L280: `prevHasUsableContactRef.current = false;`
- L309: `const contactState: ContactState =`
- L310: `lastSignal.contactState ??`
- L320: `const fingerConfirmed = !!lastSignal.fingerDetected;`
- L322: `const hasUsableContact =`
- L323: `fingerConfirmed && contactState !== 'NO_CONTACT';`
- L326: `hasUsableContact &&`
- L327: `!prevHasUsableContactRef.current &&`
- L332: `if (hasUsableContact) {`
- L334: `if (!prevHasUsableContactRef.current || contactStartedAtRef.current === 0) {`
- L340: `prevHasUsableContactRef.current = hasUsableContact;`
- L342: `if (!hasUsableContact) {`
- L368: `(contactState === 'STABLE_CONTACT'`
- L380: `const sampleValid =`
- L382: `hasUsableContact &&`
- L394: `sampleValid ? signalValue : 0,`
- L395: `contactState,`
- L397: `fingerConfirmed,`
- L399: `sqi: sampleValid ? rawSqi : 0,`
- L403: `sampleValid,`
- L416: `: hasUsableContact`
- L419: `if (bpmForLatch > 0 && hasUsableContact) lastGoodBpmRef.current = bpmForLatch;`
- L421: `measurementLatchRef.current = updateMeasurementSessionLatch(`
- L422: `measurementLatchRef.current,`
- L423: `hasUsableContact,`
- L429: `const latchPeakMs = measurementLatchRef.current.lastPeakMs;`
- L430: `const peakRecent =`
- L431: `fingerConfirmed &&`
- L444: `fingerConfirmed && (bpmProcessor > 0 || bpmFromRr > 0)`
- L456: `hasUsableContact && fingerConfirmed && bpmLive > 0 ? bpmLive : 0;`
- L463: `const stab = updateStabilization(stabilizationRef.current, {`
- L464: `hasContact: hasUsableContact,`
- L466: `sqi: sampleValid ? rawSqi : 0,`
- L473: `if (stab.stabilized) acqReadyLatchRef.current = true;`
- L474: `const acqStabilized = acqReadyLatchRef.current;`
- L475: `const bpmDisplay = acqStabilized ? bpmOut : 0;`
- L480: `md.acquisitionStage = hasUsableContact ? stab.stage : 'SEARCHING';`
- L499: `if (verdict === 'NONE' || !hasUsableContact) {`
- L502: `if (!hasUsableContact && noContactSessionFramesRef.current >= PRESSURE_CONTACT_LOST_FRAMES) {`
- L537: `if (!hasUsableContact && noContactSessionFramesRef.current >= PRESSURE_CONTACT_LOST_FRAMES) {`
- L547: `hasUsableContact,`
- L548: `contactState,`
- L553: `peakRecent,`
- L556: `latch: measurementLatchRef.current,`
- L559: `const { vitalsDspReady, fullVitalsReady, hrDisplayReady: hrReady } = readiness;`
- L566: `hasUsableContact,`
- L567: `contactState,`
- L590: `const showWaveform = hasUsableContact;`
- L596: `sampleValid ? (lastSignal.morphologyFiltered ?? signalValue) : Number.NaN,`
- L601: `if (hasUsableContact && nowT - lastHrPushRef.current >= HR_PUSH_THROTTLE_MS) {`
- L605: `acqStabilized && contactState === 'STABLE_CONTACT' && bpmLive > 0 && hrReady`
- L634: `!hasUsableContact &&`
- … 15 ocurrencias adicionales

**Cámara/reloj/ROI:**

- L38: `timestamp?: number,`
- L51: `rrData?: { intervals: number[]; lastPeakTime: number | null; timestampNow?: number };`
- L55: `reacquirePeaks: (timestamp?: number) => void;`
- L64: `rrData?: { intervals: number[]; lastPeakTime: number | null; timestampNow?: number },`
- L83: `sampleTimestampMs?: number,`
- L143: `const lastArrhythmiaData = useRef<{ timestamp: number; rmssd: number; rrVariation: number } | null>(null);`
- L361: `if (typeof sqm.underexposureRatio === 'number' && sqm.underexposureRatio > VITAL_THRESHOLDS.ROUTER.UNDEREXPOSURE_FRAME_RATIO) {`
- L390: `Number.isFinite(lastSignal.timestamp) && lastSignal.timestamp > 0`
- L391: `? lastSignal.timestamp`
- L562: `// reducida de VitalSignsProcessor. Los timestamps provienen del frame real.`
- L570: `timestampMs: lastSignal.timestamp,`
- L577: `timestampMs: morphologyFrame.timestampMs,`
- L595: `lastSignal.timestamp,`
- L860: `? { ...heartBeatResult.rrData, timestampNow: nowT }`
- L864: `? { ...lastRrSnapshotRef.current, timestampNow: nowT }`
- L890: `lastSignal.timestamp`

### `src/hooks/useMeasurementSession.ts` — 419 líneas

**Posibles reinicios/disparadores:**

- L20: `startProcessing: () => void;`
- L21: `stopProcessing: () => void;`
- L24: `resetVitalSigns: () => VitalSignsResult | null;`
- L25: `fullResetVitalSigns: () => void;`
- L26: `resetHeartBeat: () => void;`
- L39: `resetFingerContactSession: () => void;`
- L40: `resetSessionRefs: () => void;`
- L65: `startProcessing, stopProcessing,`
- L67: `resetVitalSigns, fullResetVitalSigns,`
- L68: `resetHeartBeat,`
- L72: `resetFingerContactSession,`
- L73: `resetSessionRefs,`
- L219: `// arrhythmia se resetea desde VitalSignsProcessor; no hay propiedad plana`
- L221: `startProcessing();`
- L236: `resetFingerContactSession();`
- L238: `}, [isMonitoring, enterFullScreen, startProcessing, startCalibration, requestWakeLock, sanityProfileId, setHeartBeatRuntimeHints, totalBeatsRef, arrhythmiaBeats`
- L273: `stopProcessing();`
- L279: `const savedResults = resetVitalSigns();`
- L347: `}, [isMonitoring, cameraStream, stopFrameLoop, stopProcessing, forceCalibrationCompletion, resetVitalSigns, saveMeasurement, vitalSignsRef, lastSignal, releaseW`
- L357: `stopProcessing();`
- L358: `fullResetVitalSigns();`
- L359: `resetHeartBeat();`
- L377: `resetSessionRefs();`
- L382: `}, [cameraStream, stopFrameLoop, stopProcessing, fullResetVitalSigns, resetHeartBeat, resetSessionRefs, isMonitoringRef, setHeartbeatSignal, setBeatMarker, setR`

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L33: `underexposureRatio: number;`
- L54: `lastArrhythmiaData: React.MutableRefObject<{ timestamp: number; rmssd: number; rrVariation: number } | null>;`
- L296: `underexposureRatio: underexposedFramesRef.current / totalCheckFrames,`

### `src/hooks/useSignalProcessor.ts` — 368 líneas

**Posibles reinicios/disparadores:**

- L256: `const startProcessing = useCallback(() => {`
- L269: `const stopProcessing = useCallback(() => {`
- L356: `startProcessing,`
- L357: `stopProcessing,`

**Estados y compuertas:**

- L146: `signal.contactState !== lastUiContactRef.current.contact;`
- L150: `contact: signal.contactState,`

**Cámara/reloj/ROI:**

- L16: `timestamp?: number;`
- L44: `pixelStride: 3,`
- L45: `estimatedSampleRate: 0,`
- L95: `timestamp: frame.timestamp,`
- L128: `prev !== backpressureState.pixelStride ? backpressureState.pixelStride : prev`
- L215: `timestampMs: event.timeStamp,`
- L282: `const processFrame = useCallback((imageData: ImageData, frameTimestampMs?: number, captureState?: CameraCaptureState) => {`
- L292: `timestamp: frameTimestampMs,`
- L306: `timestamp: frameTimestampMs,`

### `src/hooks/useHeartBeatProcessor.ts` — 202 líneas

**Posibles reinicios/disparadores:**

- L38: `const processingStateRef = useRef<'IDLE' | 'ACTIVE' | 'RESETTING'>('IDLE');`
- L98: `processorRef.current.resetPeakTracking();`
- L102: `processorRef.current.reset();`
- L126: `processorRef.current.softReacquirePeaks(timestamp);`
- L169: `processorRef.current?.softReacquirePeaks(timestamp);`
- L173: `if (processingStateRef.current === 'RESETTING') return;`
- L174: `processingStateRef.current = 'RESETTING';`
- L176: `if (processorRef.current) processorRef.current.reset();`

**Estados y compuertas:**

- L3: `import type { ContactState } from '../types/signal';`
- L65: `contactState: ContactState = 'STABLE_CONTACT',`
- L67: `fingerConfirmed = true,`
- L69: `sampleValid = true,`
- L84: `processorRef.current.setFingerContactConfirmed(fingerConfirmed);`
- L93: `if (contactState === 'NO_CONTACT' || !fingerConfirmed) {`
- L133: `const result = processorRef.current.processSignal(value, currentTime, sampleValid);`

**Cámara/reloj/ROI:**

- L19: `timestampNow?: number;`
- L23: `const EMPTY_RR = { intervals: [] as number[], lastPeakTime: null as number | null, timestampNow: 0 };`
- L66: `timestamp?: number,`
- L82: `const currentTime = timestamp ?? performance.now();`
- L126: `processorRef.current.softReacquirePeaks(timestamp);`
- L156: `rrData: { intervals: rrIntervals, lastPeakTime: lastPeakTime || null, timestampNow: currentTime },`
- L168: `const reacquirePeaks = useCallback((timestamp?: number) => {`
- L169: `processorRef.current?.softReacquirePeaks(timestamp);`

### `src/modules/HeartBeatProcessor.ts` — 615 líneas

**Posibles reinicios/disparadores:**

- L200: `else if (now - previousTimestamp > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs) this.resetPeakTracking();`
- L568: `softReacquirePeaks(nowMs?: number): void {`
- L576: `resetPeakTracking(): void {`
- L594: `this.resetPeakTracking();`

**Estados y compuertas:**

- L177: `processSignal(filteredValue: number, timestamp?: number, sampleValid = true): {`
- L196: `let validObservation = sampleValid && Number.isFinite(filteredValue) && Number.isFinite(now);`
- L271: `const gateOk =`
- L276: `const runEnsemble =`
- L279: `(gateOk || this.fingerContactConfirmed);`
- L281: `if (runEnsemble) {`
- L370: `ensemble: { gateRange: this.cachedGateRange, gateOk },`
- L371: `consensusReason: gateOk ? 'BUFFERING' : 'LOW_AMPLITUDE',`

**Cámara/reloj/ROI:**

- L31: `private timestampBuffer: number[] = [];`
- L49: `private cachedSampleRate: number = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;`
- L50: `private sampleRateInitialized = false;`
- L177: `processSignal(filteredValue: number, timestamp?: number, sampleValid = true): {`
- L192: `const now = timestamp ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());`
- L197: `const previousTimestamp = this.timestampBuffer[this.timestampBuffer.length - 1];`
- L198: `if (validObservation && previousTimestamp !== undefined) {`
- L199: `if (now <= previousTimestamp) validObservation = false;`
- L200: `else if (now - previousTimestamp > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs) this.resetPeakTracking();`
- L204: `this.timestampBuffer.push(now);`
- L207: `this.timestampBuffer.shift();`
- L255: `const sampleRate = this.estimateSampleRate();`
- L258: `const firstValidTs = this.timestampBuffer[0] ?? now;`
- L277: `this.signalBuffer.length >= minimumEnsembleSamples(sampleRate) &&`
- L284: `const ts = this.timestampBuffer.slice(-win);`
- L289: `timestampsMs: ts,`
- L290: `samplingRateHz: sampleRate,`
- L306: `sampleRateHz: sampleRate,`
- L437: `private estimateSampleRate(): number {`
- L438: `if (this.timestampBuffer.length < 10) return this.cachedSampleRate || DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;`
- L439: `if (this.sampleRateInitialized && this.frameTick % 30 !== 0 && this.cachedSampleRate > 0) {`
- L440: `return this.cachedSampleRate;`
- L442: `const recent = this.timestampBuffer.slice(-50);`
- L446: `if (d >= 1000 / CAPTURE_TIMING_DEFAULTS.maxSampleRateHz && d <= 1000 / CAPTURE_TIMING_DEFAULTS.minSampleRateHz) intervals.push(d);`
- L448: `if (intervals.length < 6) return this.cachedSampleRate || DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;`
- L451: `this.cachedSampleRate = clamp(1000 / median, CAPTURE_TIMING_DEFAULTS.minSampleRateHz, CAPTURE_TIMING_DEFAULTS.maxSampleRateHz);`
- L452: `this.sampleRateInitialized = true;`
- L453: `return this.cachedSampleRate;`
- L459: `const sampleRate = this.estimateSampleRate();`
- L471: `const minLag = Math.max(5, Math.round((sampleRate * 60) / 200));`
- L472: `const maxLag = Math.min(centered.length - 8, Math.round((sampleRate * 60) / 38));`
- L477: `return { bpm: (60 * sampleRate) / lag, score: clamp(score, 0, 1) };`
- L578: `this.timestampBuffer = [];`
- L586: `this.sampleRateInitialized = false;`
- L597: `this.cachedSampleRate = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;`

### `src/hooks/useFrameLoop.ts` — 112 líneas

**Posibles reinicios/disparadores:**

Sin coincidencias textuales

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L11: `processFrame: (imageData: ImageData, timestamp?: number, captureState?: CameraCaptureState) => void;`
- L32: `const captureOneFrame = (frameTimestampMs?: number, metadata?: { presentedFrames?: number; mediaTime?: number }) => {`
- L51: `if (captureState) processFrame(imageData, frameTimestampMs, { ...captureState });`
- L52: `else processFrame(imageData, frameTimestampMs);`
- L67: `// Timestamp de sub-frame por hardware: 'captureTime' es el instante real`
- L74: `ppgPerf.markFrame(metadata, clock.timestamp);`
- L75: `captureOneFrame(clock.timestamp, metadata);`

### `src/workers/ppgSignal.worker.ts` — 128 líneas

**Posibles reinicios/disparadores:**

- L28: `ecgEstimator?.reset();`
- L61: `ecgEstimator?.reset();`
- L69: `ecgEstimator?.reset();`

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L80: `const { imageData, timestamp, captureState } = data as { imageData: ImageData; timestamp?: number; captureState?: CameraCaptureState };`
- L82: `processor.processFrame(imageData, timestamp, captureState);`
- L93: `// Mantener el reloj de la página: también es el de processFrame(timestamp).`

### `src/lib/finger/fingerPlacementProfile.ts` — 104 líneas

**Posibles reinicios/disparadores:**

Sin coincidencias textuales

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L3: `import type { FingerRoiSpatial } from './fingerSceneClassifier';`
- L13: `roiRedCv: number;`
- L19: `if (m.coverageRatio >= P.PAD_COVERAGE_MIN && m.roiRedCv <= P.PAD_CV_MAX) {`
- L24: `(m.roiRedCv >= P.TIP_CV_MIN || m.perfusionIndex >= P.TIP_PI_MIN)`
- L48: `spatial: FingerRoiSpatial,`
- L49: `roiRedCv: number,`
- L58: `roiRedCv,`

### `src/modules/signal-processing/PPGSignalSplitter.ts` — 413 líneas

**Posibles reinicios/disparadores:**

- L72: `resetHampelState,`
- L79: `resetAdaptiveNotch,`
- L373: `this.respHPF.reset();`
- L377: `this.hrBP.reset();`
- L378: `resetHampelState(this.hrHampel);`
- L379: `this.spo2BpRed.reset();`
- L380: `this.spo2BpGreen.reset();`
- L381: `this.spo2BpBlue.reset();`
- L382: `this.spo2DcRed.reset();`
- L383: `this.spo2DcGreen.reset();`
- L384: `this.spo2DcBlue.reset();`
- L385: `resetHampelState(this.spo2HampelRed);`
- L386: `resetHampelState(this.spo2HampelGreen);`
- L387: `this.morphBessel.reset();`
- L388: `this.morphDcMa.reset();`
- L389: `resetHampelState(this.morphHampel);`
- L390: `this.morphHPF.reset();`
- L391: `this.respLP.reset();`
- L392: `this.respHPF.reset();`
- L393: `this.riivMa.reset();`
- L394: `this.arrBP.reset();`
- L395: `resetAdaptiveNotch(this.arrNotch);`
- L396: `resetHampelState(this.arrHampel);`
- L397: `this.arrMwi.reset();`

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L257: `constructor(sampleRate = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE) {`
- L258: `this.fs = sampleRate;`
- L261: `this.hrBP = new BandpassFilter(sampleRate, 4.5);`
- L266: `this.spo2BpRed = new BandpassFilter(sampleRate, spo2HighCut);`
- L267: `this.spo2BpGreen = new BandpassFilter(sampleRate, spo2HighCut);`
- L268: `this.spo2BpBlue = new BandpassFilter(sampleRate, spo2HighCut);`
- L276: `this.morphBessel = new BesselFilter(sampleRate, 0.5, 12.0);`
- L279: `this.morphHPF = new SimpleHPF(0.5, sampleRate);`
- L282: `this.respLP = new BandpassFilter(sampleRate, 0.55);`
- L283: `this.respHPF = new SimpleHPF(0.08, sampleRate);`
- L284: `this.riivMa = new RunningMean(Math.round(sampleRate * 2)); // ventana 2 s`
- L287: `this.arrBP = new BandpassFilter(sampleRate, 3.5);`
- L288: `this.arrNotch = createAdaptiveNotchState(sampleRate, 18);`
- L291: `this.arrMwi = new RunningMean(Math.max(3, Math.round(sampleRate * 0.18)));`
- L363: `setSampleRate(fs: number): void {`
- L366: `this.hrBP.setSampleRate(fs);`
- L367: `this.spo2BpRed.setSampleRate(fs);`
- L368: `this.spo2BpGreen.setSampleRate(fs);`
- L369: `this.spo2BpBlue.setSampleRate(fs);`
- L370: `this.morphBessel.setSampleRate(fs);`
- L371: `this.respLP.setSampleRate(fs);`
- L372: `this.arrBP.setSampleRate(fs);`

### `src/modules/signal-processing/BandpassFilter.ts` — 192 líneas

**Posibles reinicios/disparadores:**

- L188: `this.reset();`

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L32: `private sampleRate: number;`
- L36: `constructor(sampleRate: number = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE, highCutFreq: number = 4.5) {`
- L37: `this.sampleRate = sampleRate;`
- L68: `const fs = this.sampleRate;`
- L185: `setSampleRate(rate: number): void {`
- L186: `this.sampleRate = rate;`

### `src/modules/vital-signs/SpO2Calculator.ts` — 445 líneas

**Posibles reinicios/disparadores:**

- L109: `this.reset();`
- L378: `this.reset();`
- L381: `if (this.usingTimestamps !== null && this.usingTimestamps !== timestamped) this.reset();`
- L394: `this.reset();`

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L82: `private usingTimestamps: boolean | null = null;`
- L84: `sampleRateHz: null as number | null,`
- L96: `timestampMs?: number,`
- L114: `if (!this.acceptTimestamp(timestampMs)) return 0;`
- L197: `const { channels: [redHistory, greenHistory, blueHistory], sampleRateHz } = timedWindow;`
- L198: `const lagMin = Math.max(2, Math.floor(sampleRateHz * 60 / VITAL_THRESHOLDS.HR.MAX));`
- L201: `Math.ceil(sampleRateHz * 60 / VITAL_THRESHOLDS.HR.MIN),`
- L203: `this.timing = { sampleRateHz, lagMin, lagMax, detectedLag: null };`
- L367: `return { ...this.timing, timestamped: this.usingTimestamps === true, samples: this.redAcHistory.length };`
- L375: `private acceptTimestamp(timestampMs: number | undefined): boolean {`
- L376: `const timestamped = timestampMs !== undefined;`
- L377: `if (timestamped && (!Number.isFinite(timestampMs) || timestampMs <= 0)) {`
- L381: `if (this.usingTimestamps !== null && this.usingTimestamps !== timestamped) this.reset();`
- L382: `this.usingTimestamps = timestamped;`
- L383: `if (!timestamped) return true;`
- L387: `if (timestampMs === previous) return false;`
- L388: `const delta = timestampMs! - previous;`
- L395: `this.usingTimestamps = true;`
- L398: `this.sampleTimesMs.push(timestampMs!);`
- L412: `this.timing = { sampleRateHz: null, lagMin: null, lagMax: null, detectedLag: null };`
- L416: `private getUniformWindow(): { channels: number[][]; sampleRateHz: number } | null {`
- L417: `if (this.usingTimestamps !== true || this.sampleTimesMs.length < this.ICA_WINDOW_SIZE) return null;`
- L419: `targetRateHz: SPO2_TIMING_DEFAULTS.maxSampleRateHz,`
- L420: `minRateHz: SPO2_TIMING_DEFAULTS.minSampleRateHz,`
- L421: `maxRateHz: SPO2_TIMING_DEFAULTS.maxSampleRateHz,`
- L426: `resampleTimedSignal(channel.map((value, i) => ({ value, timestampMs: this.sampleTimesMs[i] })), options),`
- L429: `return { channels: windows.map(window => window!.samples), sampleRateHz: windows[0]!.sampleRateHz };`
- L438: `this.usingTimestamps = null;`
- L440: `this.timing = { sampleRateHz: null, lagMin: null, lagMax: null, detectedLag: null };`

### `src/modules/vital-signs/VitalSignsProcessor.ts` — 1037 líneas

**Posibles reinicios/disparadores:**

- L179: `this.resetRespirationWindow();`
- L180: `this.resetMorphologyWindow();`
- L190: `this.spo2Calculator.reset();`
- L191: `this.displaySmoothing.reset();`
- L397: `this.morphologyHistory.reset();`
- L400: `this.bloodPressureProcessor.reset();`
- L416: `resetMorphologyWindow(): void {`
- L418: `this.morphologyHistory.reset();`
- L420: `this.bloodPressureProcessor.reset();`
- L449: `this.resetRespirationWindow();`
- L474: `this.signalHistory.reset();`
- L475: `this.respirationHistory.reset();`
- L494: `resetRespirationWindow(): void {`
- L497: `this.signalHistory.reset();`
- L498: `this.respirationHistory.reset();`
- L979: `this.resetRespirationWindow();`
- L980: `this.resetMorphologyWindow();`
- L984: `this.arrhythmiaProcessor.reset();`
- L988: `this.spo2Calculator.reset();`
- L996: `fullReset(): void {`
- L997: `this.resetRespirationWindow();`
- L998: `this.resetMorphologyWindow();`
- L1002: `this.spo2Calculator.reset();`
- L1024: `this.displaySmoothing.reset();`
- L1027: `this.arrhythmiaProcessor.reset();`
- L1028: `this.bloodPressureProcessor.reset();`

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L40: `timestamp: number;`
- L49: `timestampNow?: number;`
- L83: `lastArrhythmiaData: null as { timestamp: number; rmssd: number; rrVariation: number; } | null,`
- L94: `private morphologySampleRateHz = 0;`
- L102: `private respirationSampleRateHz = 0;`
- L244: `/** Muestras morfológicas tomadas en cada frame, con timestamp de captura en ms. */`
- L246: `/** Timestamp del frame que alimenta las series lentas (ms, reloj monotónico). */`
- L247: `sampleTimestampMs?: number,`
- L284: `this.updateRespirationWindow(signalValue, respirationSample, sampleTimestampMs);`
- L345: `this.calculateVitalSigns(signalValue, effectiveSqi, fusedBpm, rrData, sampleTimestampMs);`
- L353: `* usada para fiduciales no debe decimarse sin timestamps ni anti-aliasing.`
- L360: `// timestamps. La ruta productiva del router siempre envía batch, incluso vacío.`
- L363: `this.morphologySampleRateHz = 30;`
- L370: `!Number.isFinite(sample.timestampMs) ||`
- L371: `sample.timestampMs <= 0`
- L375: `if (previous && sample.timestampMs <= previous.timestampMs) continue;`
- L378: `timestampMs: sample.timestampMs,`
- L399: `this.morphologySampleRateHz = 0;`
- L406: `this.morphologySampleRateHz = uniform.sampleRateHz;`
- L419: `this.morphologySampleRateHz = 0;`
- L438: `timestampMs?: number,`
- L441: `if (timestampMs === undefined) {`
- L444: `this.respirationSampleRateHz = this.VITAL_SIGNAL_ESTIMATE_HZ;`
- L448: `if (!Number.isFinite(timestampMs) || timestampMs <= 0) {`
- L454: `if (previous && timestampMs <= previous.timestampMs) return;`
- L456: `this.signalTimedSamples.push({ value: signalSample, timestampMs });`
- L457: `this.respirationTimedSamples.push({ value: respirationSample, timestampMs });`
- L477: `this.respirationSampleRateHz = 0;`
- L481: `this.respirationSampleRateHz = Math.min(`
- L482: `uniformSignal.sampleRateHz,`
- L483: `uniformRespiration.sampleRateHz,`
- L499: `this.respirationSampleRateHz = 0;`
- L519: `const now = typeof rrData.timestampNow === 'number' && Number.isFinite(rrData.timestampNow)`
- L520: `? rrData.timestampNow`
- L595: `this.respirationSampleRateHz >= 4 &&`
- … 10 ocurrencias adicionales

### `src/config/vitalThresholds.ts` — 878 líneas

**Posibles reinicios/disparadores:**

Sin coincidencias textuales

**Estados y compuertas:**

Sin coincidencias textuales

**Cámara/reloj/ROI:**

- L41: `* cuando el ISP la expone). La CCT desplaza el centroide efectivo de cada`
- L101: `/** Centroide a esta distancia del centro de la lente = dedo centrado. */`
- L228: `* Cobertura ROI mínima para MANTENER STABLE_CONTACT. MIN_COVERAGE (0.09) cubre`
- L230: `* cubrir bien la lente (>=0.35 ≈ 1/3 del ROI). No sustituye a MIN_COVERAGE:`
- L369: `* ROI ADAPTATIVO POR PÍXEL + MÁSCARA BEER-LAMBERT DIFERENCIAL.`
- L378: `*      centroide) para detectar y penalizar movimiento del dedo antes del latido.`
- L453: `PIXEL_ROI: {`
- L481: `MIN_PHYSIOLOGICAL_PIXELS: 12,`
- L488: `/** Desplazamiento de centroide que satura la penalización (fracción del ROI). */`
- L492: `/** Peso del desplazamiento de centroide en la penalización. */`
- L496: `/** Alpha de seguimiento del centroide de búsqueda. */`
- L498: `/** Paso máximo del centroide de búsqueda por frame (fracción del frame). */`
- L500: `/** Margen del bounding box del ROI efectivo (fracción del lado de búsqueda). */`
- L501: `ROI_MARGIN_FRACTION: 0.02,`
- L503: `MIN_MASK_PIXELS_FOR_CORRELATION: 16,`
- L615: `// FINGER + ROI (cámara trasera + dedo; hemoglobina + pulsación temporal)`
- L617: `// (ROI más grande, centerBias más plano, tiles más permisivos)`
- L620: `/** Fracción del lado corto del frame usada como ventana de búsqueda del ROI. */`
- L621: `ROI_SIZE_FRACTION: 0.82,`
- L643: `ACQUIRE_SOFT_FINGER_SCORE_ROI: 0.18,`
- L659: `/** Pulsación ROI (CV de rawRed) — tercera vía de adquisición */`
- L660: `ROI_PULSE_BUFFER: 24,`
- L661: `ROI_PULSE_MIN_SAMPLES: 12,`
- L663: `ROI_RED_CV_MIN: 0.036,`
- L668: `PULSATILE_ACQUIRE_FINGER_ROI: 0.12,`
- L713: `* dedo, EXCLUYENDO el filtro AC/DC (ver PIXEL_ROI.TISSUE_*). Responde a`
- L862: `UNDEREXPOSURE_FRAME_RATIO: 0.82,`

**Errores de lectura:** src/components/PressureCoach.ts:NOT_FOUND: Error code: NOT_FOUND; Error: GitHub API error 404: {"message":"Not Found","documentation_url":"https://docs.github.com/rest/repos/contents#get-repository-content","status":"404"}.


### Revisión general de producción (lote 1–14)

| Archivo | Líneas | Contacto | Continuidad | Óptica | Reinicios | Medición |
|---|---:|---:|---:|---:|---:|---:|
| `src/App.tsx` | 85 | 0 | 0 | 0 | 0 | 0 |
| `src/components/AIAnalysisModal.tsx` | 55 | 0 | 0 | 0 | 0 | 0 |
| `src/components/ActionButtons.tsx` | 56 | 0 | 0 | 0 | 0 | 0 |
| `src/components/DisclaimerModal.tsx` | 57 | 0 | 0 | 0 | 0 | 0 |
| `src/components/EcgModelInfo.tsx` | 35 | 0 | 0 | 0 | 0 | 0 |
| `src/components/MonitorControls.tsx` | 53 | 0 | 0 | 1 | 0 | 3 |
| `src/components/PPGSignalMeter.tsx` | 801 | 56 | 21 | 16 | 3 | 74 |
**src/components/PPGSignalMeter.tsx — sitios a revisar:** L201 `ecgBufferRef.current?.clear();`; L224 `dataBufferRef.current?.clear();`; L225 `ecgBufferRef.current?.clear();`; L228 `silhouetteTrackerRef.current?.reset();`; L346 `dataBufferRef.current?.clear();`; L347 `ecgBufferRef.current?.clear();`; L564 `tracker.reset();`; L694 `dataBufferRef.current?.clear();`; L695 `ecgBufferRef.current?.clear();`; L699 `silhouetteTrackerRef.current?.reset();`.

| `src/components/PoincarePlot.tsx` | 235 | 0 | 0 | 4 | 0 | 0 |
| `src/components/Ppg3DToggle.tsx` | 15 | 0 | 0 | 0 | 0 | 0 |
| `src/components/PressureCoach.tsx` | 199 | 10 | 3 | 1 | 0 | 1 |
| `src/components/PulseIndicator.tsx` | 13 | 0 | 0 | 0 | 0 | 4 |
| `src/components/ResultsModal.tsx` | 264 | 5 | 0 | 0 | 0 | 9 |
| `src/components/TelemedicineModal.tsx` | 39 | 0 | 0 | 0 | 0 | 0 |

Lectura del lote: 1907 líneas; errores: 1. 


### Revisión general de producción (lote 15–28)

| Archivo | Líneas | Contacto | Continuidad | Óptica | Reinicios | Medición |
|---|---:|---:|---:|---:|---:|---:|
| `src/components/WebrtcCallWidget.tsx` | 137 | 0 | 1 | 1 | 0 | 0 |
| `src/components/error-boundaries/CameraErrorBoundary.tsx` | 225 | 0 | 0 | 0 | 0 | 0 |
| `src/components/error-boundaries/NetworkErrorBoundary.tsx` | 205 | 0 | 0 | 0 | 0 | 0 |
| `src/components/error-boundaries/SignalProcessingErrorBoundary.tsx` | 208 | 0 | 0 | 0 | 0 | 0 |
| `src/components/error-boundaries/VitalSignsErrorBoundary.tsx` | 105 | 0 | 0 | 0 | 0 | 0 |
| `src/components/error-boundaries/index.ts` | 11 | 0 | 0 | 0 | 0 | 0 |
| `src/components/ui/toast.tsx` | 128 | 0 | 0 | 0 | 0 | 0 |
| `src/config/signalProcessing.ts` | 235 | 0 | 10 | 6 | 0 | 20 |
| `src/hooks/use-toast.ts` | 206 | 0 | 0 | 0 | 0 | 0 |
| `src/hooks/useHealthAnalysis.ts` | 90 | 1 | 0 | 0 | 0 | 6 |
| `src/hooks/useMonitorViewport.ts` | 102 | 0 | 0 | 0 | 0 | 0 |
| `src/hooks/usePerfTelemetry.ts` | 133 | 0 | 0 | 1 | 0 | 0 |
| `src/hooks/useSaveMeasurement.ts` | 327 | 2 | 0 | 1 | 0 | 24 |
| `src/hooks/useVitalSignsProcessor.ts` | 155 | 4 | 0 | 5 | 7 | 17 |
**src/hooks/useVitalSignsProcessor.ts — sitios a revisar:** L113 `const resetMorphologyWindow = useCallback(() => {`; L114 `processorRef.current?.resetMorphologyWindow();`; L117 `const resetRespirationWindow = useCallback(() => {`; L118 `processorRef.current?.resetRespirationWindow();`; L123 `const savedResults = processorRef.current.reset();`; L142 `resetMorphologyWindow,`; L143 `resetRespirationWindow,`.


Lectura del lote: 2267 líneas; errores: 0. 


### Revisión general de producción (lote 29–42)

| Archivo | Líneas | Contacto | Continuidad | Óptica | Reinicios | Medición |
|---|---:|---:|---:|---:|---:|---:|
| `src/integrations/supabase/client.ts` | 18 | 0 | 0 | 0 | 0 | 0 |
| `src/integrations/supabase/previewAuthStorage.ts` | 151 | 0 | 1 | 0 | 0 | 0 |
| `src/integrations/supabase/types.ts` | 399 | 0 | 12 | 3 | 0 | 15 |
| `src/lib/capacitor/healthBridge.ts` | 121 | 3 | 0 | 0 | 0 | 4 |
| `src/lib/device/cameraDeviceProfile.ts` | 83 | 12 | 2 | 0 | 3 | 0 |
| `src/lib/device/frameClock.ts` | 115 | 0 | 0 | 0 | 0 | 0 |
**src/lib/device/frameClock.ts — sitios a revisar:** L34 `export function createVideoFrameIdentityState(): VideoFrameIdentitySta`.

| `src/lib/device/lensCoLocation.ts` | 238 | 6 | 4 | 0 | 0 | 0 |
| `src/lib/device/platform.ts` | 15 | 0 | 0 | 0 | 0 | 0 |
| `src/lib/measurement/calibrationUpdates.ts` | 22 | 2 | 0 | 0 | 0 | 5 |
| `src/lib/measurement/detectorCalibration.ts` | 55 | 0 | 0 | 3 | 0 | 6 |
| `src/lib/measurement/displaySmoothing.ts` | 79 | 7 | 0 | 0 | 0 | 14 |
| `src/lib/measurement/peakEmitPolicy.ts` | 140 | 4 | 8 | 3 | 0 | 5 |
| `src/lib/measurement/peakScoring.ts` | 65 | 0 | 3 | 3 | 0 | 6 |
| `src/lib/measurements/savePolicy.ts` | 158 | 8 | 6 | 4 | 0 | 40 |

Lectura del lote: 1659 líneas; errores: 0. 


### Revisión de producción: lote 43-56

| Ruta | LOC | Contacto | Continuidad | Óptica | Reset | Fisiología |
|---|---:|---:|---:|---:|---:|---:|
| `src/lib/ml/physiologicalEvidence.ts` | 94 | 15 | 0 | 0 | 0 | 17 |
| `src/lib/ml/riskAnalyzer.ts` | 186 | 3 | 0 | 0 | 0 | 8 |
| `src/lib/models/ppgToEcg.ts` | 221 | 2 | 9 | 0 | 4 | 3 |
**src/lib/models/ppgToEcg.ts sitios críticos:** L130 `this.filter.reset();`; L150 `this.reset();`; L155 `this.reset();`; L164 `this.reset();`.

| `src/lib/perf/backpressureConfig.ts` | 93 | 16 | 8 | 1 | 1 | 0 |
**src/lib/perf/backpressureConfig.ts sitios críticos:** L86 `export function resetBackpressureConfig(): BackpressureConfi`.

| `src/lib/perf/indexedDbBuffer.ts` | 70 | 0 | 0 | 0 | 0 | 0 |
| `src/lib/pressure/signalEtiology.ts` | 528 | 52 | 5 | 6 | 0 | 13 |
| `src/lib/pressure/transmuralPressureModel.ts` | 580 | 46 | 3 | 21 | 1 | 3 |
**src/lib/pressure/transmuralPressureModel.ts sitios críticos:** L204 `export function resetTransmuralState(state: TransmuralModelS`.

| `src/lib/sanity/sanityAuditLog.ts` | 106 | 0 | 7 | 0 | 0 | 4 |
| `src/lib/sanity/sanityProfiles.ts` | 73 | 0 | 0 | 0 | 0 | 3 |
| `src/lib/sanity/vitalsSanity.ts` | 117 | 0 | 4 | 0 | 0 | 2 |
| `src/lib/signal/timedSamples.ts` | 145 | 0 | 0 | 0 | 0 | 0 |
| `src/lib/ui/estimatedEcgRenderer.ts` | 159 | 4 | 2 | 0 | 0 | 1 |
| `src/lib/ui/fingerPlacementOverlay.ts` | 975 | 43 | 6 | 3 | 0 | 2 |
| `src/lib/ui/fingerSilhouetteTracker.ts` | 546 | 8 | 6 | 29 | 0 | 1 |

Líneas revisadas: 3893; fallas ninguna.


### Revisión de producción: lote 57-70

| Ruta | LOC | Contacto | Continuidad | Óptica | Reset | Fisiología |
|---|---:|---:|---:|---:|---:|---:|
| `src/lib/ui/measuredTrace.ts` | 36 | 0 | 0 | 0 | 0 | 0 |
| `src/lib/ui/monitorLayout.ts` | 141 | 0 | 0 | 0 | 0 | 0 |
| `src/lib/ui/monitorViewport.ts` | 12 | 0 | 0 | 0 | 0 | 0 |
| `src/lib/ui/ppg3dProjection.ts` | 1975 | 90 | 2 | 12 | 0 | 24 |
| `src/lib/ui/ppgCanvasRenderer.ts` | 1312 | 15 | 10 | 9 | 0 | 34 |
| `src/lib/ui/ppgMonitorClinical.ts` | 176 | 7 | 4 | 0 | 0 | 17 |
| `src/lib/ui/pulseMorphology.ts` | 85 | 0 | 0 | 0 | 0 | 6 |
| `src/lib/ui/pulseMorphologyRenderer.ts` | 135 | 2 | 0 | 14 | 0 | 5 |
| `src/lib/ui/waveHonesty.ts` | 32 | 0 | 2 | 2 | 0 | 1 |
| `src/lib/utils.ts` | 10 | 0 | 0 | 0 | 0 | 0 |
| `src/lib/vitals/beerLambertOptics.ts` | 347 | 1 | 2 | 17 | 0 | 2 |
| `src/lib/vitals/defaultVitalSignsResult.ts` | 51 | 1 | 0 | 1 | 0 | 8 |
| `src/lib/vitals/mlpWeights.ts` | 21 | 1 | 0 | 0 | 0 | 0 |
| `src/lib/vitals/opticalCalibrationModel.ts` | 367 | 30 | 5 | 6 | 0 | 31 |

Líneas revisadas: 4700; fallas ninguna.


### Revisión de producción: lote 71-84

| Ruta | LOC | Contacto | Continuidad | Óptica | Reset | Fisiología |
|---|---:|---:|---:|---:|---:|---:|
| `src/lib/vitals/pwaPhysiologicalBpEngine.ts` | 403 | 6 | 16 | 0 | 0 | 14 |
| `src/lib/vitals/respiratorySmartFusion.ts` | 247 | 0 | 0 | 0 | 0 | 27 |
| `src/main.tsx` | 6 | 0 | 0 | 0 | 0 | 0 |
| `src/modules/signal-processing/detectors/ElgendiPeakDetector.ts` | 296 | 0 | 2 | 0 | 0 | 13 |
| `src/modules/signal-processing/detectors/PeakDetectionEnsemble.ts` | 194 | 0 | 2 | 5 | 0 | 14 |
| `src/modules/signal-processing/shared/AdaptiveNotch.ts` | 152 | 0 | 0 | 0 | 1 | 6 |
**src/modules/signal-processing/shared/AdaptiveNotch.ts sitios críticos:** L131 `export function resetAdaptiveNotch(state: AdaptiveNotchState`.

| `src/modules/signal-processing/shared/BesselFilter.ts` | 187 | 0 | 0 | 0 | 1 | 0 |
**src/modules/signal-processing/shared/BesselFilter.ts sitios críticos:** L184 `this.reset();`.

| `src/modules/signal-processing/shared/HampelOnline.ts` | 124 | 1 | 3 | 0 | 1 | 0 |
**src/modules/signal-processing/shared/HampelOnline.ts sitios críticos:** L103 `export function resetHampelState(state: HampelOnlineState): `.

| `src/modules/signal-processing/shared/dsp.ts` | 283 | 1 | 0 | 3 | 1 | 9 |
**src/modules/signal-processing/shared/dsp.ts sitios críticos:** L280 `f.reset();`.

| `src/modules/signal-processing/shared/pulseAgc.ts` | 92 | 2 | 0 | 0 | 1 | 9 |
**src/modules/signal-processing/shared/pulseAgc.ts sitios críticos:** L88 `export function resetPulseAgc(state: PulseAgcState): void {`.

| `src/modules/vital-signs/BloodPressureProcessor.ts` | 334 | 21 | 8 | 0 | 0 | 25 |
| `src/modules/vital-signs/CalibrationManager.ts` | 224 | 0 | 3 | 0 | 0 | 10 |
| `src/modules/vital-signs/DisplaySmoothing.ts` | 79 | 0 | 31 | 0 | 0 | 14 |
| `src/modules/vital-signs/PPGFeatureExtractor.ts` | 531 | 0 | 3 | 0 | 0 | 22 |

Líneas revisadas: 3152; fallas ninguna.


### Revisión de producción: lote 85-99

| Ruta | LOC | Contacto | Continuidad | Óptica | Reset | Fisiología |
|---|---:|---:|---:|---:|---:|---:|
| `src/modules/vital-signs/ValidationDataset.ts` | 44 | 0 | 0 | 0 | 0 | 4 |
| `src/modules/vital-signs/arrhythmia-processor.ts` | 605 | 0 | 10 | 0 | 0 | 2 |
| `src/pages/Index.tsx` | 547 | 42 | 10 | 14 | 13 | 34 |
**src/pages/Index.tsx sitios críticos:** L65 `reset: resetHeartBeat,`; L71 `resetMorphologyWindow,`; L72 `resetRespirationWindow,`; L76 `reset: resetVitalSigns,`; L104 `reset: resetHeartBeat,`; L108 `resetMorphologyWindow,`; L109 `resetRespirationWindow,`; L136 `resetVitalSigns,`; L138 `resetHeartBeat,`; L142 `resetFingerContactSession: router.resetFingerContactSession,`; L143 `resetSessionRefs: router.resetSessionRefs,`.

| `src/pages/NotFound.tsx` | 31 | 0 | 0 | 0 | 0 | 0 |
| `src/store/ppg3dSettings.ts` | 56 | 0 | 0 | 0 | 0 | 0 |
| `src/types/measurements.ts` | 128 | 1 | 0 | 3 | 0 | 7 |
| `src/utils/CircularBuffer.ts` | 101 | 0 | 0 | 0 | 0 | 0 |
| `src/utils/RingBuffer.ts` | 76 | 0 | 0 | 0 | 0 | 0 |
| `src/utils/haptics.ts` | 202 | 14 | 2 | 4 | 0 | 6 |
| `src/utils/ica.ts` | 283 | 0 | 0 | 10 | 0 | 1 |
| `src/utils/logger.ts` | 214 | 0 | 0 | 3 | 3 | 0 |
**src/utils/logger.ts sitios críticos:** L198 `this.frameDeltas.reset();`; L208 `this.reset();`.

| `src/utils/math.ts` | 10 | 0 | 0 | 0 | 0 | 0 |
| `src/utils/physio.ts` | 70 | 0 | 4 | 0 | 0 | 0 |
| `src/utils/soundUtils.ts` | 52 | 0 | 0 | 0 | 0 | 0 |
| `src/utils/stats.ts` | 61 | 0 | 0 | 2 | 0 | 0 |

Líneas revisadas: 2480; fallas ninguna.


### Recuperación de lectura: `src/components/SettingsModal.tsx`

892 líneas examinadas. Etiquetas [contacto, continuidad, óptica, reinicio, señales]: 6, 8, 2, 2, 62. Error temporal de conexión del primer intento resuelto; archivo incluido en el inventario.

## Próximos controles antes de retirar código

1. Trazar los importadores/consumidores reales de cada módulo y el propietario de cada estado.
2. Identificar combinaciones de pérdida de contacto, saltos de timestamp, epochs ópticas, cambios de exposición y camera revision.
3. Clasificar cada reset como requerido, redundante o conflictivo; no borrar hasta contar con pruebas de comportamiento anterior y nuevo.
4. Crear los ensayos de regresión de microcortes y no-contacto, comprobar tipos y build y pruebas en teléfono.
