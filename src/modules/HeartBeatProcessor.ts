/**
 * HEARTBEAT PROCESSOR — detección Elgendi optimizada.
 * BPM y hápticos solo desde picos emitidos.
 */
import { clamp } from '../utils/math';
import { triggerHeartbeatHaptic } from '../utils/haptics';
import { robustBounds } from '../utils/stats';
import { CAPTURE_TIMING_DEFAULTS, PEAK_DETECTION_DEFAULTS, DSP_CONSTANTS, minimumEnsembleSamples } from '../config/signalProcessing';
import { VITAL_THRESHOLDS } from '../config/vitalThresholds';
import { PeakDetectionEnsemble } from './signal-processing/detectors/PeakDetectionEnsemble';
import { autocorrDominantLag } from './signal-processing/shared/dsp';
import { computeRrHrv } from '../utils/physio';
import {
  inferCameraRuntimeHints,
  type CameraRuntimeHints,
} from '../lib/device/cameraDeviceProfile';
import { bpmFromEmittedRr, decidePeakEmit } from '../lib/measurement/peakEmitPolicy';
import type { FingerPlacementMode } from '../types/signal';

export interface HeartBeatProcessDiagnostics {
  ensemble?: Record<string, unknown>;
  lastPeakTime?: number;
  consensusReason?: string;
}

export class HeartBeatProcessor {
  private readonly MIN_PEAK_INTERVAL_MS = VITAL_THRESHOLDS.HR.PHYSIOLOGICAL_RR_MIN_MS;
  private readonly MAX_PEAK_INTERVAL_MS = VITAL_THRESHOLDS.HR.PHYSIOLOGICAL_RR_MAX_MS;

  private signalBuffer: number[] = [];
  private timestampBuffer: number[] = [];

  private lastPeakTime = 0;
  private readonly rrIntervals: number[] = [];
  private rrStats = { bpm: 0, medianMs: 0, cv: 0 };
  private rrGapThroughMs: number | null = null;
  /** Último cuadro recibido, válido o no: distingue un hueco observado de una pausa de cámara. */
  private lastFrameMs = 0;
  private capturePauseInGap = false;

  private audioContext: AudioContext | null = null;
  private audioUnlocked = false;
  private lastBeepTime = 0;

  private consecutivePeaks = 0;
  /** Picos emitidos (independiente de si el BPM aceptó el outlier). */
  private emittedPeakCount = 0;
  private signalQualityIndex = 0;
  private gateRelaxUntilMs = 0;
  private reacquireModeUntilMs = 0;

  private frameTick = 0;
  private cachedGateRange = 0;
  private cachedSampleRate: number = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;
  private sampleRateInitialized = false;
  private cachedPeriodicity: { bpm: number; score: number } = { bpm: 0, score: 0 };

  private lastDiagnostics: HeartBeatProcessDiagnostics = {};
  private lastEmittedPeakTime = 0;
  /** Mantener BPM publicado entre latidos (~3 s a 45 BPM). */
  private readonly BPM_PUBLISH_HOLD_MS = 4200;
  private readonly GATE_RANGE_MIN = 0.022;
  private cameraHints: CameraRuntimeHints = inferCameraRuntimeHints();
  private placementMode: FingerPlacementMode = 'hybrid';
  private fingerContactConfirmed = false;
  /** SQI del pipeline PPG (SignalQualityIndex canónico) — ruta externa */
  private ppgSqi = 0;
  private ppgPerfusionIndex = 0;
  /** Movimiento IMU (EMA) del pipeline — suprime emisión de latidos durante movimiento. */
  private ppgMotionScore = 0;
  /** SQI auto-calculado por {@link calculateSQI} (ruta interna) */
  private internalSqi = 0;

  private unlockHandler = async () => {
    if (this.audioUnlocked) return;
    try {
      const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioContext = new AudioContextClass();
      await this.audioContext.resume();
      this.audioUnlocked = true;
      this.removeAudioUnlockListeners();
    } catch {
      /* AudioContext unlock may fail in non-interactive contexts */
    }
  };

  private removeAudioUnlockListeners() {
    if (typeof document !== 'undefined') {
      document.removeEventListener('touchstart', this.unlockHandler);
      document.removeEventListener('click', this.unlockHandler);
    }
  }

  constructor() {
    this.setupAudio();
  }

  private setupAudio() {
    if (typeof document === 'undefined') return;
    document.addEventListener('touchstart', this.unlockHandler, { passive: true });
    document.addEventListener('click', this.unlockHandler, { passive: true });
  }

  getDiagnostics(): HeartBeatProcessDiagnostics & { internalSqi: number; externalSqi: number } {
    return { ...this.lastDiagnostics, internalSqi: this.internalSqi, externalSqi: this.ppgSqi };
  }

  setRuntimeHints(hints: CameraRuntimeHints): void {
    this.cameraHints = hints;
  }

  setFingerPlacementMode(mode: FingerPlacementMode): void {
    this.placementMode = mode;
  }

  setFingerContactConfirmed(confirmed: boolean): void {
    this.fingerContactConfirmed = confirmed;
  }

  /** Alinea ensemble/detectores con el SQI central del PPG (evita doble escala). */
  setPpgQualityMetrics(sqi: number, perfusionIndex?: number, motionScore?: number): void {
    if (Number.isFinite(sqi) && sqi >= 0) this.ppgSqi = sqi;
    if (
      typeof perfusionIndex === 'number' &&
      Number.isFinite(perfusionIndex) &&
      perfusionIndex >= 0
    ) {
      this.ppgPerfusionIndex = perfusionIndex;
    }
    if (typeof motionScore === 'number' && Number.isFinite(motionScore) && motionScore >= 0) {
      this.ppgMotionScore = motionScore;
    }
  }

  /** Fusiona SQI interno (auto-calculado) con SQI externo (canónico del pipeline PPG).
   *  {@link internalSqi} refleja la consistencia local del pico.
   *  {@link ppgSqi} refleja la calidad global del PPG (PI, SNR, periodicidad).
   *  La fusión da mayor peso al canónico cuando es fiable, pero no anula al interno. */
  private ensembleInputSqi(localSqi: number): number {
    this.internalSqi = localSqi;
    if (this.ppgSqi < 3) return localSqi;
    const blended = this.ppgSqi * 0.65 + localSqi * 0.35;
    return clamp(Math.max(localSqi, blended), 0, 100);
  }

  // La ventana cambia sólo ante un intervalo confirmado o un corte. Entre
  // latidos, la mediana, el coeficiente de variación y el BPM son idénticos.
  private updateRrWindow(intervalMs: number | null): void {
    const rr = this.rrIntervals;
    if (intervalMs === null) {
      rr.length = 0;
      this.rrStats = { bpm: 0, medianMs: 0, cv: 0 };
      return;
    }
    rr.push(intervalMs);
    if (rr.length > DSP_CONSTANTS.MAX_RR_INTERVALS) rr.shift();
    const medianMs = rr.length >= 3 ? [...rr].sort((a, b) => a - b)[Math.floor(rr.length / 2)]! : 0;
    this.rrStats = { bpm: bpmFromEmittedRr(rr), medianMs, cv: computeRrHrv(rr).cv };
  }

  /**
   * Beat-window (W2 de Elgendi) adaptado al ritmo YA detectado: a baja HR se
   * ensancha para que el umbral se asiente bajo el pico sistólico lento/ancho.
   * Usa la mediana RR emitida; sin ritmo aún (<3 RR) devuelve el default → a HR
   * alta queda en 667 ms (no cambia lo que ya anda bien).
   */
  private adaptiveBeatWindowMs(): number {
    let medRr = this.rrStats.medianMs;
    if (!medRr && this.cachedPeriodicity.bpm > 0 && this.cachedPeriodicity.score >= 0.3) {
      // Aún sin RR emitidos: usa la estimación espectral (autocorr) para que la
      // ventana se ensanche desde el ARRANQUE a baja frecuencia (no solo al sostener).
      medRr = 60000 / this.cachedPeriodicity.bpm;
    }
    if (medRr <= 0) return PEAK_DETECTION_DEFAULTS.beatWindowMs;
    return clamp(
      medRr * PEAK_DETECTION_DEFAULTS.beatWindowRrFactor,
      PEAK_DETECTION_DEFAULTS.beatWindowMs,
      PEAK_DETECTION_DEFAULTS.beatWindowMsMax,
    );
  }

  private gateRangeMin(): number {
    const base = this.GATE_RANGE_MIN * this.cameraHints.gateRangeScale;
    if (this.placementMode === 'pad') return base * 0.9;
    return base;
  }

  private minNormalizeRange(): number {
    const base = PEAK_DETECTION_DEFAULTS.HEARTBEAT_NORM_MIN_RANGE;
    return base * PEAK_DETECTION_DEFAULTS.HEARTBEAT_NORM_RANGE_SCALE;
  }

  processSignal(filteredValue: number, timestamp?: number, sampleValid = true): {
    bpm: number;
    confidence: number;
    isPeak: boolean;
    filteredValue: number;
    sqi: number;
    internalSqi: number;
    externalSqi: number;
    consensusReason?: string;
    rrData?: {
      intervals: number[];
      lastPeakTime: number;
    };
    ensembleDiagnostics?: Record<string, unknown>;
  } {
    const now = timestamp ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());

    // Los ceros de una onda PPG filtrada incluyen cruces de fase genuinos.
    // No reusar el último valor ni inventar muestras en un frame descartado.
    let validObservation = sampleValid && Number.isFinite(filteredValue) && Number.isFinite(now);
    const previousTimestamp = this.timestampBuffer[this.timestampBuffer.length - 1];
    // Una pausa de cámara dentro de un hueco: nadie observó ese tramo.
    if (Number.isFinite(now) && now > this.lastFrameMs) {
      if (this.lastFrameMs > 0 && now - this.lastFrameMs > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs) this.capturePauseInGap = true;
      this.lastFrameMs = now;
    }
    if (validObservation && previousTimestamp !== undefined) {
      if (now <= previousTimestamp) validObservation = false;
      else if (now - previousTimestamp > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs) {
        // Hueco OBSERVADO (la cámara siguió entregando cuadros, rechazados uno a
        // uno: el dedo se acomodó, un salto de luz): el corazón no se detuvo. Se
        // descarta la onda partida, no el ritmo aprendido; el hueco ya está
        // marcado y ningún intervalo lo cruza. Una pausa de cámara o un hueco
        // más largo que la vigencia del pulso reinician todo, como antes.
        const observed = !this.capturePauseInGap && this.rrGapThroughMs !== null &&
          this.rrGapThroughMs > previousTimestamp && now - previousTimestamp < this.BPM_PUBLISH_HOLD_MS;
        if (observed) this.breakWaveKeepingRhythm();
        else this.resetPeakTracking();
      }
    }
    if (validObservation) this.capturePauseInGap = false;
    if (validObservation) {
      this.signalBuffer.push(filteredValue);
      this.timestampBuffer.push(now);
      if (this.signalBuffer.length > DSP_CONSTANTS.BUFFER_SIZE) {
        this.signalBuffer.shift();
        this.timestampBuffer.shift();
      }
    }

    if (!validObservation) {
      if (!sampleValid) {
        const previousGap = this.rrGapThroughMs ?? -Infinity;
        this.rrGapThroughMs = Number.isFinite(now) ? Math.max(previousGap, now) : previousGap;
      }
      const peakAgeMs = this.lastPeakTime > 0 ? now - this.lastPeakTime : Infinity;
      const heldBpm =
        this.fingerContactConfirmed && peakAgeMs >= 0 && peakAgeMs < this.BPM_PUBLISH_HOLD_MS
          ? this.rrStats.bpm
          : 0;
      return {
        bpm: heldBpm,
        confidence: 0,
        isPeak: false,
        filteredValue: 0,
        sqi: 0,
        internalSqi: this.internalSqi,
        externalSqi: this.ppgSqi,
        rrData: { intervals: [...this.rrIntervals], lastPeakTime: this.lastPeakTime },
        ensembleDiagnostics: { emitReason: 'INVALID_CAPTURE_FRAME' },
      };
    }

    if (this.signalBuffer.length < 20) {
      return { bpm: 0, confidence: 0, isPeak: false, filteredValue: 0, sqi: 0, internalSqi: 0, externalSqi: 0, ensembleDiagnostics: {} };
    }

    // La cámara puede seguir entregando cuadros sin emitir picos. Al vencer
    // el pulso, el próximo pico abre una serie nueva sin perder el búfer óptico.
    if (this.rrIntervals.length && now - this.lastPeakTime >= this.BPM_PUBLISH_HOLD_MS) {
      this.updateRrWindow(null);
    }
    this.frameTick++;

    if (this.frameTick % 4 === 0 || this.cachedGateRange === 0) {
      const recentForGate = this.signalBuffer.slice(-60);
      const gSorted = [...recentForGate].sort((a, b) => a - b);
      this.cachedGateRange =
        (gSorted[Math.floor(gSorted.length * 0.9)] ?? 0) -
        (gSorted[Math.floor(gSorted.length * 0.1)] ?? 0);
    }

    const windowLen = this.consecutivePeaks < 3 ? 90 : 150;
    const { normalizedValue, range } = this.normalizeSignal(filteredValue, windowLen);

    if (this.frameTick % 6 === 0) {
      this.cachedPeriodicity = this.estimatePeriodicity();
    }
    this.internalSqi = this.calculateSQI(range, this.cachedPeriodicity.score);
    this.signalQualityIndex = this.internalSqi;

    let isPeak = false;
    let emitReason = 'WAITING';
    const sampleRate = this.estimateSampleRate();
    let ensembleConf = 0;

    const firstValidTs = this.timestampBuffer[0] ?? now;
    const peakStallMs =
      this.lastEmittedPeakTime > 0
        ? now - this.lastEmittedPeakTime
        : Math.max(0, now - firstValidTs);
    const autoGateRelax =
      this.fingerContactConfirmed && peakStallMs > 1600
        ? clamp(1 - (peakStallMs - 1600) / 7000, 0.45, 1)
        : 1;
    const manualRelax = now < this.gateRelaxUntilMs ? 0.5 : 1;
    const gateScale =
      Math.min(autoGateRelax, manualRelax) *
      (this.ppgPerfusionIndex > 0 && this.ppgPerfusionIndex < 0.004 ? 0.68 : 1);
    const gateOk =
      this.cachedGateRange >= this.gateRangeMin() * gateScale;
    // Elgendi incluye filtrado offline y normalización: hacerlo cada 2 frames
    // baja el costo en hilo UI sin modificar la captura ni los datos observados.
    // Un pico sigue admitiéndose solo tras confirmación temporal y refractario.
    const runEnsemble =
      this.signalBuffer.length >= minimumEnsembleSamples(sampleRate) &&
      this.frameTick % PEAK_DETECTION_DEFAULTS.ensembleRunStrideFrames === 0 &&
      (gateOk || this.fingerContactConfirmed);

    if (runEnsemble) {
      const win = Math.min(PEAK_DETECTION_DEFAULTS.ensembleMaxWindowSamples, this.signalBuffer.length);
      const sigRaw = this.signalBuffer.slice(-win);
      const ts = this.timestampBuffer.slice(-win);
      const sig = this.normalizeWindow(sigRaw, Math.min(150, sigRaw.length));
      const ensSqi = this.ensembleInputSqi(this.signalQualityIndex);
      const ens = PeakDetectionEnsemble.analyze({
        signal: sig,
        timestampsMs: ts,
        samplingRateHz: sampleRate,
        sqi: ensSqi,
        perfusionIndex: this.ppgPerfusionIndex,
        beatWindowMs: this.adaptiveBeatWindowMs(),
        preFiltered: true,
      });
      ensembleConf = ens.confidence;

      const minPeakConf =
        VITAL_THRESHOLDS.QUALITY.MIN_ENSEMBLE_CONF_FOR_PEAK *
        PEAK_DETECTION_DEFAULTS.ENSEMBLE_PEAK_CONF_SCALE;

      const decision = decidePeakEmit({
        ens,
        lastEmittedPeakMs: this.lastEmittedPeakTime,
        minPeakConf,
        sampleRateHz: sampleRate,
        windowSamples: win,
        fingerContactConfirmed: this.fingerContactConfirmed,
        nowMs: now,
        emittedPeakCount: this.emittedPeakCount,
        peakStallMs,
        reacquireMode: now < this.reacquireModeUntilMs || peakStallMs >= 1800,
        recentRrMs: this.rrIntervals,
        sqi: ensSqi,
        perfusionIndex: this.ppgPerfusionIndex,
      });

      // Gate de movimiento: durante movimiento claro (IMU) la señal está
      // corrupta → no emitir latidos (evita latidos erráticos por micro-movimiento).
      const motionSuppressed =
        this.ppgMotionScore > PEAK_DETECTION_DEFAULTS.peakEmitMotionSuppress;

      if (decision.emit && motionSuppressed) {
        emitReason = 'MOTION_SUPPRESSED';
      } else if (decision.emit) {
        isPeak = true;
        emitReason = decision.reason;
        const wScore = decision.weightedScore ?? 0;
        const prevEmitted = this.lastEmittedPeakTime;
        this.lastEmittedPeakTime = decision.peakTimeMs;
        this.lastPeakTime = decision.peakTimeMs;
        this.emittedPeakCount += 1;
        this.reacquireModeUntilMs = 0;
        this.gateRelaxUntilMs = 0;

        const rrGap = this.rrGapThroughMs;
        // El primer pico posterior al hueco abre un intervalo RR nuevo.
        // Un pico detectado con retraso en la ventana anterior conserva el corte.
        if (rrGap !== null && decision.peakTimeMs > rrGap) this.rrGapThroughMs = null;
        if (prevEmitted > 0 && rrGap === null) {
          const rrMs = decision.peakTimeMs - prevEmitted;
          if (rrMs >= this.MIN_PEAK_INTERVAL_MS && rrMs <= this.MAX_PEAK_INTERVAL_MS) {
            this.updateRrWindow(rrMs);
          }
        }

        this.consecutivePeaks += 1;

        if (wScore >= 0.4 && this.rrIntervals.length >= 1) {
          this.vibrate();
          this.playBeep();
        }
      }

      this.lastDiagnostics = {
        ensemble: {
          ...ens.diagnostics,
          agreement: ens.agreement,
          confidence: ens.confidence,
          rejectedPeaks: ens.rejectedPeaks,
          fusedPeakCount: ens.peaks.length,
          emitReason,
          weightedScore: decision.weightedScore,
          gateRange: this.cachedGateRange,
        },
        lastPeakTime: this.lastPeakTime,
        consensusReason: emitReason,
      };
    } else {
      this.lastDiagnostics = {
        ensemble: { gateRange: this.cachedGateRange, gateOk },
        consensusReason: gateOk ? 'BUFFERING' : 'LOW_AMPLITUDE',
      };
    }

    const peakAgeMs = this.lastPeakTime > 0 ? now - this.lastPeakTime : Number.POSITIVE_INFINITY;
    if (!isPeak && peakAgeMs > this.BPM_PUBLISH_HOLD_MS) {
      this.consecutivePeaks = 0;
    }

    let publishBpm = 0;
    if (
      this.fingerContactConfirmed &&
      peakAgeMs < this.BPM_PUBLISH_HOLD_MS
    ) {
      // RR median remains the estimator; no extra presentation EMA or rounding.
      publishBpm = this.rrStats.bpm;
    }

    const confidence = this.calculateConfidence(ensembleConf, isPeak);

    return {
      bpm: publishBpm,
      confidence,
      isPeak,
      filteredValue: normalizedValue,
      sqi: this.signalQualityIndex,
      internalSqi: this.internalSqi,
      externalSqi: this.ppgSqi,
      consensusReason: emitReason,
      rrData: {
        intervals: [...this.rrIntervals],
        lastPeakTime: this.lastPeakTime,
      },
      ensembleDiagnostics: this.lastDiagnostics.ensemble as Record<string, unknown> | undefined,
    };
  }

  private normalizeSignal(value: number, windowLen: number = 150): { normalizedValue: number; range: number } {
    const recent = this.signalBuffer.slice(-windowLen);
    const { low, high, range } = robustBounds(recent);
    const scale = PEAK_DETECTION_DEFAULTS.HEARTBEAT_NORM_SCALE;
    if (range < this.minNormalizeRange()) {
      return {
        normalizedValue: value * PEAK_DETECTION_DEFAULTS.HEARTBEAT_NORM_FALLBACK_GAIN,
        range,
      };
    }
    const clipped = Math.min(high, Math.max(low, value));
    const normalizedValue = ((clipped - low) / range - 0.5) * scale;
    return { normalizedValue, range };
  }

  private normalizeWindow(values: number[], windowLen: number = 150): number[] {
    const refWindow = this.signalBuffer.slice(-windowLen);
    const { low, high, range } = robustBounds(refWindow);
    const scale = PEAK_DETECTION_DEFAULTS.HEARTBEAT_NORM_SCALE;
    if (range < this.minNormalizeRange()) {
      return values.map((v) => v * PEAK_DETECTION_DEFAULTS.HEARTBEAT_NORM_FALLBACK_GAIN);
    }
    return values.map((v) => {
      const c = Math.min(high, Math.max(low, v));
      return ((c - low) / range - 0.5) * scale;
    });
  }

  private estimateSampleRate(): number {
    if (this.timestampBuffer.length < 10) return this.cachedSampleRate || DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;
    if (this.sampleRateInitialized && this.frameTick % 30 !== 0 && this.cachedSampleRate > 0) {
      return this.cachedSampleRate;
    }
    const recent = this.timestampBuffer.slice(-50);
    const intervals: number[] = [];
    for (let i = 1; i < recent.length; i++) {
      const d = recent[i] - recent[i - 1];
      if (d >= 1000 / CAPTURE_TIMING_DEFAULTS.maxSampleRateHz && d <= 1000 / CAPTURE_TIMING_DEFAULTS.minSampleRateHz) intervals.push(d);
    }
    if (intervals.length < 6) return this.cachedSampleRate || DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;
    const sorted = [...intervals].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 33;
    this.cachedSampleRate = clamp(1000 / median, CAPTURE_TIMING_DEFAULTS.minSampleRateHz, CAPTURE_TIMING_DEFAULTS.maxSampleRateHz);
    this.sampleRateInitialized = true;
    return this.cachedSampleRate;
  }

  private estimatePeriodicity(): { bpm: number; score: number } {
    if (this.signalBuffer.length < 60) return { bpm: 0, score: 0 };

    const sampleRate = this.estimateSampleRate();
    const windowLen =
      this.consecutivePeaks < 3
        ? PEAK_DETECTION_DEFAULTS.HEARTBEAT_WINDOW_WARMUP
        : PEAK_DETECTION_DEFAULTS.HEARTBEAT_WINDOW_STABLE;
    const recentSignal = this.normalizeWindow(this.signalBuffer.slice(-windowLen), windowLen);
    const mean = recentSignal.reduce((s, v) => s + v, 0) / recentSignal.length;
    const centered = recentSignal.map((v) => v - mean);
    const energy = centered.reduce((s, v) => s + v * v, 0);

    if (energy < 400) return { bpm: 0, score: 0 };

    const minLag = Math.max(5, Math.round((sampleRate * 60) / 200));
    const maxLag = Math.min(centered.length - 8, Math.round((sampleRate * 60) / 38));
    // Autocorrelación compartida (dsp.autocorrDominantLag) — sin duplicar el bucle.
    const { lag, score } = autocorrDominantLag(centered, minLag, maxLag);

    if (lag === 0 || score < 0.18) return { bpm: 0, score: Math.max(0, score) };
    return { bpm: (60 * sampleRate) / lag, score: clamp(score, 0, 1) };
  }

  private calculateSQI(range: number, periodicityScore: number): number {
    if (this.signalBuffer.length < 30) return 0;

    const rangeFactor = Math.min(1, range / 4) * 24;
    const nSig = this.signalBuffer.length;
    let meanAbsDeriv = 0;
    let derivCount = 0;
    const derivStart = Math.max(0, nSig - 61);
    for (let i = derivStart + 1; i < nSig; i++) {
      meanAbsDeriv += Math.abs(this.signalBuffer[i] - this.signalBuffer[i - 1]);
      derivCount++;
    }
    if (derivCount > 0) meanAbsDeriv /= derivCount;
    const slopeFactor = Math.min(1, meanAbsDeriv / 0.8) * 14;

    let rrFactor = 0;
    if (this.rrIntervals.length >= 3) {
      rrFactor = Math.max(0, 1 - this.rrStats.cv * 2) * 24;
    }

    const peakFactor = Math.min(1, this.consecutivePeaks / 4) * 22;
    const periodicityFactor = periodicityScore * 16;

    let sqi = clamp(rangeFactor + slopeFactor + rrFactor + peakFactor + periodicityFactor, 0, 100);
    const agree = (this.lastDiagnostics.ensemble?.agreement as { elgendi?: number } | undefined)?.elgendi;
    if (typeof agree === 'number' && agree > 0) {
      sqi = clamp(sqi + agree * 10, 0, 100);
    }
    return sqi;
  }

  private calculateConfidence(ensembleConf: number, isPeak: boolean): number {
    const effectiveSqi = this.signalQualityIndex;
    const sqiFactor = effectiveSqi / 100;
    const peakSupport = Math.min(1, this.consecutivePeaks / 5);
    const ens = clamp(ensembleConf, 0, 1);
    const peakBoost = isPeak ? 0.12 : 0;

    if (this.rrIntervals.length < 2) {
      return clamp(sqiFactor * 0.22 + peakSupport * 0.22 + ens * 0.36 + peakBoost, 0, 0.85);
    }

    const rrStability = clamp(1 - this.rrStats.cv * 1.5, 0, 1);

    return clamp(
      rrStability * 0.32 + peakSupport * 0.22 + sqiFactor * 0.2 + ens * 0.16 + peakBoost,
      0,
      1,
    );
  }

  private vibrate(): void {
    triggerHeartbeatHaptic().catch(() => undefined);
  }

  private async playBeep(): Promise<void> {
    if (!this.audioContext || !this.audioUnlocked) return;
    const t0 = Date.now();
    if (t0 - this.lastBeepTime < 280) return;
    try {
      if (this.audioContext.state === 'suspended') await this.audioContext.resume();
      const t = this.audioContext.currentTime;
      const osc = this.audioContext.createOscillator();
      const gain = this.audioContext.createGain();
      osc.frequency.setValueAtTime(820, t);
      osc.frequency.exponentialRampToValueAtTime(460, t + 0.08);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      osc.connect(gain);
      gain.connect(this.audioContext.destination);
      osc.start(t);
      osc.stop(t + 0.12);
      this.lastBeepTime = t0;
    } catch {
      /* Audio beep may fail if AudioContext is in a closed state */
    }
  }

  getRRIntervals(): number[] { return [...this.rrIntervals]; }
  getLastPeakTime(): number { return this.lastPeakTime; }

  /**
   * Reabre detección sin vaciar buffers (dedo quieto que dejó de latir).
   */
  softReacquirePeaks(nowMs?: number): void {
    const t = nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
    this.gateRelaxUntilMs = t + 6500;
    this.reacquireModeUntilMs = t + 6500;
    this.consecutivePeaks = 0;
  }

  /** Limpia estado de picos/RR al quitar el dedo o al volver a colocarlo. */
  /** Onda nueva tras un hueco observado: se conservan los intervalos, el último latido y la marca del hueco. */
  private breakWaveKeepingRhythm(): void {
    this.signalBuffer = [];
    this.timestampBuffer = [];
    this.frameTick = 0;
    this.cachedGateRange = 0;
    this.sampleRateInitialized = false;
    this.cachedPeriodicity = { bpm: 0, score: 0 };
    this.gateRelaxUntilMs = 0;
    this.reacquireModeUntilMs = 0;
  }

  resetPeakTracking(): void {
    this.lastFrameMs = 0;
    this.capturePauseInGap = false;
    this.signalBuffer = [];
    this.timestampBuffer = [];
    this.updateRrWindow(null);
    this.rrGapThroughMs = null;
    this.lastPeakTime = 0;
    this.lastEmittedPeakTime = 0;
    this.consecutivePeaks = 0;
    this.emittedPeakCount = 0;
    this.frameTick = 0;
    this.cachedGateRange = 0;
    this.sampleRateInitialized = false;
    this.cachedPeriodicity = { bpm: 0, score: 0 };
    this.gateRelaxUntilMs = 0;
    this.reacquireModeUntilMs = 0;
    this.lastDiagnostics = {};
  }

  reset(): void {
    this.resetPeakTracking();
    this.signalQualityIndex = 0;
    this.internalSqi = 0;
    this.cachedSampleRate = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;
    this.cachedPeriodicity = { bpm: 0, score: 0 };
    this.fingerContactConfirmed = false;
    this.ppgSqi = 0;
    this.ppgPerfusionIndex = 0;
    this.ppgMotionScore = 0;
  }

  dispose(): void {
    this.removeAudioUnlockListeners();
    if (this.audioContext) {
      this.audioContext.close().catch(() => {
        // Ignore audio context close failures
      });
    }
  }
}

