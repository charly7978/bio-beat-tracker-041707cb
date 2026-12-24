import { multisensorMotionScore } from '@/lib/device/multisensorMotion';
import type { ProcessedSignal, ProcessingError, SignalProcessor as SignalProcessorInterface, ContactState } from '../../types/signal';
import { BandpassFilter } from './BandpassFilter';
import { MotionArtifactCanceller } from './MotionArtifactCanceller';
import { PPGSignalSplitter } from './PPGSignalSplitter';
import { createLogger, ppgPerf } from '../../utils/logger';
import { clamp } from '../../utils/math';
import { RingF32 } from '../../utils/RingBuffer';
import { getMonotonicNow } from '../../utils/time';
import {
  BACKPRESSURE_CLEAR_DROP_RATIO,
  BACKPRESSURE_MIN_DROP_RATIO,
  DEFAULT_BACKPRESSURE_CONFIG,
  sanitizeBackpressureConfig,
  type BackpressureConfig,
} from '../../lib/perf/backpressureConfig';
import type { MeasurementStatus, SignalQualityMetrics, MotionObservation, CameraCaptureState } from '../../types/measurements';
import {
  SignalQualityIndex,
  createDiagnosticStatusState,
  type DiagnosticStatusState,
} from '../signal-quality/SignalQualityIndex';
import { VITAL_THRESHOLDS } from '../../config/vitalThresholds';
import { CAMERA_EXPOSURE_RECOVERY_DEFAULTS, CAPTURE_TIMING_DEFAULTS, OPTICAL_ANALYSIS_DEFAULTS, PULSE_SOURCE_RANKING, SPATIAL_OBSERVATION_DEFAULTS, DSP_CONSTANTS } from '../../config/signalProcessing';
import {
  AdaptivePixelRoi,
  type AdaptivePixelRoiFrame,
  redSeriesCoefficientOfVariation,
} from '../../lib/signal/adaptivePixelRoi';
import { FrameCadence } from '../../lib/device/frameCadence';
import {
  ACQUISITION_PROBE_TTL_MS,
  ACQUISITION_SAMPLE_MS,
  acquisitionQuadrant,
  hasAcquisitionSupport,
  type AcquisitionProbe,
  type AcquisitionSnapshot,
} from '../../lib/finger/acquisitionProbe';
import { PulseSourceRanker, type PulseSourceContext } from './PulseSourceRanker';
import { CardiacModeLockIn, type CardiacModeReading } from '../../lib/finger/cardiacModeLockIn';
import { MICRO_MOTION_CONTACT_HOLD_MS, shouldPreserveFingerContinuity, hasStrongCurrentOpticalContact } from '../../lib/finger/fingerMotionContinuity';
import {
  hasFingerHemoglobinSignature,
  computeFingerEnsemble,
  computeRgbaHistogramStats,
  calibrateZlo,
  getZlo,
  resetZlo,
} from '../../lib/finger/fingerContactSignature';
import {
  computePlacementEvidence,
  resetPlacementEvidence,
  type FingerPlacementEvidence,
} from '../../lib/finger/fingerPlacementEvidence';
import type { CaptureCondition } from '../../lib/pressure/signalEtiology';
import {
  isExposureFlickerNotFingerPulse,
  isOpenFlashWithoutContact,
  passesFingerAcquire,
  passesFingerMaintain,
  passesLiveFingerContact,
  passesPulsatileAcquire,
} from '../../lib/finger/fingerSceneClassifier';
import {
  classifyFingerPlacement,
  placementHintText,
  smoothPlacementMode,
} from '../../lib/finger/fingerPlacementProfile';
import type { FingerPlacementMode } from '../../types/signal';
import {
  inferCameraRuntimeHints,
  type CameraRuntimeHints,
} from '../../lib/device/cameraDeviceProfile';
import {
  applyPulseAgc,
  createPulseAgcState,
  DEFAULT_PULSE_AGC,
  resetPulseAgc,
} from './shared/pulseAgc';
import {
  createAcquisitionState,
  updateAcquisition,
  type AcquisitionState,
} from '../../lib/acquisition/AcquisitionStabilizer';
import { bandLimitedDominantFreq } from './shared/dsp';
import { IMU_RESPIRATION_DEFAULTS, MOTION_CANCELLER, RESP_SMART_FUSION, RESPIRATION_DEFAULTS } from '../../config/signalProcessing';
import { resampleTimedSignal, type TimedSignalSample } from '../../lib/signal/timedSamples';

const log = createLogger('PPGSignalProcessor');
// BUILD_STAMP: 2026-05-15 18:32:00

/**
 * Frecuencia de muestreo por debajo de la cual la señal no permite reconstruir
 * el pulso. Se usa para que el motor de etiología sepa que la evidencia
 * fisiológica no es fiable por un problema de captura, no de fisiología.
 */
const MIN_ACCEPTABLE_PPG_FPS = 12;

interface ROIMetrics {
  spatialObservation: AdaptivePixelRoiFrame['spatialObservation'];
  acquisitionOptics?: AdaptivePixelRoiFrame['acquisitionOptics'];
  trackedX: number;
  trackedY: number;
  rawRed: number;
  rawGreen: number;
  rawBlue: number;
  coverageRatio: number;
  fingerScore: number;
  fingerTileCount: number;
  /** Sellado óptico [0..1]: lente cubierta por tejido (sin exigir pulso). */
  sealRatio: number;
  /** Fracción del tejido que además está perfundido [0..1]. */
  perfusedFraction: number;
  /** DC rojo de los píxeles de tejido. */
  tissueRed: number;
  clippedRatio: number;
  /** Fracción de píxeles del cuadro bajo el corte oscuro. */
  darkRatio: number;
  /** Sellado por cuadrante del cuadro completo [TL, TR, BL, BR]. */
  quadrantSeal: [number, number, number, number];
  /** Luminancia media del cuadro completo (0..255). */
  meanLuma: number;
  /** Fracción del cuadro completo bajo el corte oscuro. */
  fullDarkRatio: number;
  roiX: number;
  roiY: number;
  roiH: number;
  roiW: number;
  centroidMotion: number;
  centroidX: number;
  centroidY: number;
  placementCentroidX: number;
  placementCentroidY: number;
  maskCorrelation: number;
  displacementPenalty: number;
}

/**
 * MULTI-SOURCE PPG SIGNAL PROCESSOR
 * 
 * Mejoras clave:
 * 1. Estado de contacto 3-niveles (NO_CONTACT / UNSTABLE / STABLE)
 * 2. SelecciÃ³n competitiva de canal (R, G, R-G; sin CHROM â€” ruido con dedo+flash)
 * 3. SQI unificado â€” Ãºnica fuente de verdad
 * 4. HistÃ©resis fuerte para tolerancia a temblores
 */
export class PPGSignalProcessor implements SignalProcessorInterface {
  public isProcessing = false;

  private bandpassFilter: BandpassFilter;
  private morphBandpassFilter: BandpassFilter;
  private readonly signalSplitter = new PPGSignalSplitter(30);
  /** BPM estimado para el notch adaptativo del canal 5 (arritmias) */
  private lastKnownBpm = 0;
  private placementMode: FingerPlacementMode = 'hybrid';
  private placementStreak = { mode: 'hybrid' as FingerPlacementMode, count: 0 };
  private readonly pulseAgcState = createPulseAgcState();

  private readonly ACDC_WINDOW = 120;
  private readonly pixelRoi = new AdaptivePixelRoi();

  // === BACKPRESSURE / ADAPTIVE STRIDE ===
  // Stride de muestreo de píxeles dentro del ROI. 3 = baseline (cada 3 píxeles).
  // Sube a 4 si fps < 20 sostenido > 3s, baja a 3 cuando fps >= 25.
  // Evita reescribir el pipeline cuando el dispositivo es lento; sólo reduce el
  // muestreo espacial preservando la temporal (que es lo que importa para BPM).
  private pixelStride = 3;
  private lastBackpressureCheck = 0;
  private lowFpsSinceMs = 0;
  private highFpsSinceMs = 0;
  private readonly BACKPRESSURE_CHECK_MS = 1000;
  private backpressureConfig: BackpressureConfig = { ...DEFAULT_BACKPRESSURE_CONFIG };

  // Buffers (ring buffers Float32 — sin Array.shift O(n) por frame)
  private readonly rawBuffer = new RingF32(DSP_CONSTANTS.BUFFER_SIZE);
  private readonly filteredBuffer = new RingF32(DSP_CONSTANTS.BUFFER_SIZE);
  private readonly filteredTimestampBuffer = new RingF32(DSP_CONSTANTS.BUFFER_SIZE);
  /**
   * Mezcla FIJA rojo/verde filtrada: referencia de amplitud. La perfusión (y
   * con ella el modelo de presión y las puertas de PI) se mide siempre aquí,
   * para que un cambio de fuente de pulso no altere su escala.
   */
  private readonly referenceFilteredBuffer = new RingF32(DSP_CONSTANTS.BUFFER_SIZE);
  private referenceBandpass: BandpassFilter;
  private lastRawReferenceValue = 0;
  private hasLastRawReference = false;
  /** Competencia entre fuentes de pulso (rojo, verde, mezcla fija). */
  private readonly sourceRanker = new PulseSourceRanker();
  /** Modelo en vivo que aprende el acople movimiento→pulso de este dedo y lo resta. */
  private readonly motionCanceller = new MotionArtifactCanceller();
  private readonly sourceContext: PulseSourceContext = { redClip: 0, greenClip: 0, motion: 0, frozen: false };
  private readonly redBuffer = new RingF32(DSP_CONSTANTS.BUFFER_SIZE);
  private readonly greenBuffer = new RingF32(DSP_CONSTANTS.BUFFER_SIZE);
  private readonly blueBuffer = new RingF32(DSP_CONSTANTS.BUFFER_SIZE);
  /** Cadencia medida con los timestamps de muestra, en el mismo hilo que el DSP. */
  private readonly cadence = new FrameCadence({
    minIntervalMs: 1000 / CAPTURE_TIMING_DEFAULTS.maxSampleRateHz,
    maxIntervalMs: 1000 / CAPTURE_TIMING_DEFAULTS.minSampleRateHz,
    segmentGapMs: CAPTURE_TIMING_DEFAULTS.maxFrameGapMs,
  });

  // Scratch buffers reusables para stats (ACDC, SQI, source-score) â€” evita
  // `[...arr].sort()` por frame. TamaÃ±o mÃ¡ximo = ACDC_WINDOW.
  private readonly statScratch = new Float32Array(this.ACDC_WINDOW);
  private readonly sortedScratch = new Float32Array(this.ACDC_WINDOW);
  private readonly periodicityScratch = new Float32Array(DSP_CONSTANTS.BUFFER_SIZE);
  private readonly perfusionTimeScratch = new Float32Array(DSP_CONSTANTS.BUFFER_SIZE);
  private readonly perfusionValueScratch = new Float32Array(DSP_CONSTANTS.BUFFER_SIZE);
  // Scratch dedicados R/G/B para AC/DC: las 3 ventanas se necesitan vivas a la vez
  // (DC de las 3 antes del early-return, luego AC de cada una). Asignados una vez.
  private readonly acdcRedScratch = new Float32Array(this.ACDC_WINDOW);
  private readonly acdcGreenScratch = new Float32Array(this.ACDC_WINDOW);
  private readonly acdcBlueScratch = new Float32Array(this.ACDC_WINDOW);

  // AC/DC
  private redDC = 0;
  private redAC = 0;
  private greenDC = 0;
  private greenAC = 0;
  private blueDC = 0;
  private blueAC = 0;

  // Baselines dinÃ¡micas
  private estimatedSampleRate: number = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;
  private lastAcquisitionTimestampMs = 0;
  private acquisitionAssistEnabled = false;
  private acquisitionTraceEnabled = false;
  private acquisitionRegime = 0;
  private acquisitionSampledAt = -Infinity;
  private acquisitionFrameAt = 0;
  private acquisitionInterruptedAt = 0;
  private acquisitionBlocked = true;
  private acquisitionFinished = false;
  private acquisitionSnapshot: AcquisitionSnapshot | null = null;
  private lastSampledAcquisition: AcquisitionSnapshot | null = null;

  private analysisAnchor: { red: number; green: number; blue: number } | null = null;
  private analysisEpoch = 0;
  private segmentBreaks = 0;
  private epochBegunAtMs = 0;
  private contactLosses = 0;
  private lastCutCause = 'NONE';
  private lastSpatialEpoch: number | null = null;
  private lastCameraRevision: number | null = null;
  private lastStreamGeneration = 0;
  private analysisValid = false;
  private analysisReason = 'INITIALIZING';
  private invalidOpticalSinceMs = 0;
  private invalidOpticalEpochClosed = false;
  private colorPathSuspended = false;
  private transferSinceMs: number | null = null;
  private lastAcceptedGlobalPulseMs: number | null = null;
  private frameCount = 0;
  private lastLogTime = 0;

  // === ESTADO DE CONTACTO UNIFICADO ===
  private contactState: ContactState = 'NO_CONTACT';
  private fingerDetected = false;
  private signalQuality = 0;
  private fingerConfidenceCount = 0;
  private fingerLostCount = 0;
  private stableContactCount = 0;
  /** Ultima evidencia fisica de colocacion (presion/ubicacion/movimiento). */
  private lastPlacementEvidence: FingerPlacementEvidence | null = null;
  /** Frames consecutivos en STABLE sin pulso evidenciado â€” reversiÃ³n continua. */
  private stableNoPulseStreak = 0;
  private instantLostStreak = 0;
  private liveFingerMissStreak = 0;
  private noContactHardStreak = 0;
  private cameraHints: CameraRuntimeHints = inferCameraRuntimeHints();
  private lastInstantFinger = false;
  /** Última detección instantánea: reloj real de captura, no frames de la UI. */
  private lastOpticalContactMs = 0;

  // Ensemble de detecciÃ³n universal: gray buffer + temporal variance + ZLO
  private readonly grayHistogram = new Uint32Array(256);
  private lastEnsembleScore = 0;
  private zloFrameCount = 0;
  private readonly ZLO_CALIBRATION_FRAMES = 10;

  // Suavizado temporal â€” mÃ¡s lentos = mÃ¡s estable
  private smoothedRed = 0;
  private smoothedGreen = 0;
  private smoothedBlue = 0;
  private smoothedCoverage = 0;
  private smoothedFingerScore = 0;
  private readonly RGB_SMOOTH_ALPHA = 0.08;
  private readonly COVERAGE_SMOOTH_ALPHA = 0.10;

  /** Ventana corta de R medio en ROI â€” CV temporal para distinguir tejido pulsÃ¡til vs. rojo estÃ¡tico */
  private readonly roiRedPulseRing = new RingF32(VITAL_THRESHOLDS.FINGER.ROI_PULSE_BUFFER);
  private lastRoiRedCv = 0;

  /** Skewness y relative power cacheados para SQI (recalculados periÃ³dicamente) */
  private cachedSkewness = 0;
  private cachedRelativePower = 0;
  private sqiMetricsCounter = 0;

  // IMU / Motion
  private motionScore = 0;
  private motionListenerActive = false;
  private lastAcceleration = { x: 0, y: 0, z: 0 };
  /** Aceleración sin gravedad de la última muestra IMU (referencia del cancelador). */
  private motionEma = 0;
  // Bounded causal history; a delayed camera frame must not see a future IMU sample.
  private readonly motionHistory: { timestampMs: number; x: number; y: number; z: number; score: number }[] = [];
  private frameImuAvailable = false;
  private readonly MOTION_THRESHOLD = VITAL_THRESHOLDS.QUALITY.MAX_MOTION;
  /** Plazo monotónico de recuperación del pasabanda después de movimiento. */
  private postMotionRecoveryUntilMs = 0;

  // La serie IMU conserva tiempos de adquisición de la página, igual que los frames.
  // La presencia de una oscilación en mano/teléfono no demuestra origen respiratorio.
  private accelRespSamples: TimedSignalSample[] = [];
  private gravityEma = { x: 0, y: 0, z: 0 };
  private gravityEmaInit = false;
  private motionTimeOriginMs: number | null = null;
  private lastMotionTimestampMs = 0;
  private lastAccelRespComputeMs = 0;
  private accelRespEstimate: { rpm: number; quality: number } | null = null;

  // Micro-movimiento del dedo DESDE LA SEÃ‘AL (complementa al IMU; ver QUALITY.MOTION_*)
  private signalMotionScore = 0;
  private lastRawRedForMotion = 0;

  // Acondicionador ACTIVO de seÃ±al (denoise edge-preserving + estabilizaciÃ³n baseline).

  // Cache: PI se calcula una sola vez por frame y se reutiliza en SQI, contact state, etc.
  private cachedPI = 0;
  private underexposureEma = 0;
  // Cache de stats lentas (recomputadas cada N frames): evita slice+sort por frame
  // sobre ventanas estadÃ­sticas de 30-90 muestras que cambian lentamente.
  private cachedSqi = 0;
  private cachedPeriodicity = 0;
  private periodicityEma = 0;
  private displaySqiEma = 0;
  private consecutiveNoContactFrames = 0;
  private periodicitySkip = 0;
  private readonly diagStatusState: DiagnosticStatusState = createDiagnosticStatusState();

  // EstabilizaciÃ³n de adquisiciÃ³n (fase inicial de colocaciÃ³n del dedo):
  // fusiona PI/periodicidad/SQI/cobertura/movimiento en una confianza firme.
  private readonly acquisitionState: AcquisitionState = createAcquisitionState();

  /**
   * Campo de coherencia de pulso: prueba fisiológica de contacto (oscilación
   * cardiaca coherente en fase sobre teselas fijas). Corre en TODO frame, también
   * sin contacto: es el detector, no un consumidor de la detección.
   */
  private readonly cardiacMode = new CardiacModeLockIn();
  private cardiacModeReading: CardiacModeReading | null = null;
  /** Peso [0..1] del pulso del campo en la señal de pulso (mezcla gradual). */
  private pulseFieldBlend = 0;
  private pulseFieldBlendTs = 0;

  // La memoria óptica no genera muestras nuevas durante un hueco.
  private lastRawPulseValue = 0;
  private hasLastRawPulse = false;
  private lastRawMorphValue = 0;
  private hasLastRawMorph = false;

  constructor(
    public onSignalReady?: (signal: ProcessedSignal) => void,
    public onError?: (error: ProcessingError) => void
  ) {
    // Pulso (HR): 0.5-4.5Hz â€” rango cardÃ­aco estÃ¡ndar, 4Âº orden para mejor rechazo
    this.bandpassFilter = new BandpassFilter(this.estimatedSampleRate, 4.5);
    this.referenceBandpass = new BandpassFilter(this.estimatedSampleRate, 4.5);
    // MorfologÃ­a (BP): 0.5-8Hz â€” preserva escotadura dicrÃ³tica y forma completa del pulso
    this.morphBandpassFilter = new BandpassFilter(this.estimatedSampleRate, 8.0);
  }

  async initialize(): Promise<void> {
    this.reset();
  }

  start(): void {
    if (this.isProcessing) return;
    this.isProcessing = true;
    this.initialize();
    this.startMotionListener();
  }

  stop(): void {
    this.isProcessing = false;
    this.stopMotionListener();
  }

  async calibrate(): Promise<boolean> {
    return true;
  }

  /** Actualizar perfil segÃºn diagnÃ³stico de CameraView (torch/FPS/jitter). */
  setCameraRuntimeHints(diag: Record<string, unknown> | null | undefined): void {
    this.cameraHints = inferCameraRuntimeHints(diag);
  }

  setAcquisitionAssistEnabled(enabled: boolean): void {
    this.acquisitionAssistEnabled = enabled;
    if (!this.acquisitionTraceEnabled) this.resetAcquisitionAssist();
  }

  setAcquisitionTraceEnabled(enabled: boolean): void {
    this.acquisitionTraceEnabled = enabled;
  }

  takeAcquisitionSnapshot(): AcquisitionSnapshot | null {
    const snapshot = this.acquisitionSnapshot;
    this.acquisitionSnapshot = null;
    return snapshot;
  }

  tryAcquisitionProbe(probe: AcquisitionProbe): boolean {
    const snapshot = this.lastSampledAcquisition;
    if (!this.isProcessing || !this.acquisitionAssistEnabled || this.acquisitionBlocked ||
        this.acquisitionFinished || this.contactState === 'STABLE_CONTACT' ||
        !snapshot || probe.regime !== this.acquisitionRegime ||
        !Number.isFinite(probe.timestamp) || probe.timestamp > this.acquisitionFrameAt ||
        probe.timestamp <= this.acquisitionInterruptedAt ||
        this.acquisitionFrameAt - probe.timestamp > ACQUISITION_PROBE_TTL_MS ||
        !Number.isInteger(probe.region) || probe.region < 0 || probe.region > 3) return false;

    const region = snapshot.optics.quadrants[probe.region];
    const point = region.centroid;
    if (!point || !hasAcquisitionSupport(region) ||
        !Number.isFinite(probe.centroid?.x) || !Number.isFinite(probe.centroid?.y) ||
        Math.hypot(probe.centroid.x - point.x, probe.centroid.y - point.y) > 0.08) return false;
    if (this.acquisitionAnchorHasProvenPulse()) return false;
    return this.pixelRoi.seedAcquisitionRegion(point.x, point.y);
  }

  /**
   * El ancla actual ya evidencia pulso cardiaco. Desde ahí, resembrar el ROI
   * solo puede DESTRUIR señal medida: cada seed abre un epoch nuevo que borra
   * todos los filtros y la reubicación podía realimentar el ciclo durante la
   * estabilización (salto de ROI → reset DSP → señal perdida → nueva prueba).
   * El asistente existe para buscar cuando todavía NO hay pulso que perder.
   */
  private acquisitionAnchorHasProvenPulse(): boolean {
    return this.cardiacModeReading?.proven === true ||
      (this.contactState !== 'NO_CONTACT' &&
        this.cachedPI >= VITAL_THRESHOLDS.QUALITY.STABLE_MIN_PI);
  }

  private resetAcquisitionAssist(): void {
    this.acquisitionRegime++;
    this.acquisitionSampledAt = -Infinity;
    this.acquisitionFrameAt = 0;
    this.acquisitionInterruptedAt = 0;
    this.acquisitionBlocked = true;
    this.acquisitionFinished = false;
    this.acquisitionSnapshot = this.lastSampledAcquisition = null;
  }

  processFrame(imageData: ImageData, frameTimestampMs?: number, captureState?: CameraCaptureState): void {
    if (!this.isProcessing || !this.onSignalReady) return;

    const timestamp = typeof frameTimestampMs === 'number' && Number.isFinite(frameTimestampMs)
      ? frameTimestampMs
      : getMonotonicNow();
    if (frameTimestampMs !== undefined) {
      if (!Number.isFinite(frameTimestampMs) || frameTimestampMs <= 0) return;
      if (this.lastAcquisitionTimestampMs > 0) {
        if (timestamp <= this.lastAcquisitionTimestampMs) return;
        if (timestamp - this.lastAcquisitionTimestampMs > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs) {
          // No concatenar muestras separadas por una pausa como si fueran
          // una onda uniforme. Una pausa BREVE (GC, pestaña, planificador) no
          // dice nada sobre el dedo: se abre un segmento nuevo de señal y el
          // contacto se conserva; los cuadros siguientes lo confirman o lo
          // retiran. Solo una pausa larga reinicia todo.
          const gapMs = timestamp - this.lastAcquisitionTimestampMs;
          if (gapMs <= CAPTURE_TIMING_DEFAULTS.maxResumeGapMs && this.contactState !== 'NO_CONTACT') {
            this.noteCut('FRAME_GAP', gapMs);
            this.acquisitionInterruptedAt = timestamp;
            this.beginAnalysisEpoch();
            this.epochBegunAtMs = timestamp;
            this.cadence.breakSegment();
            // La pausa no acredita contacto: sólo un cuadro observado puede renovarlo.
          } else {
            if (this.contactState !== 'NO_CONTACT') log.warn(`CORTE LONG_PAUSE ${gapMs.toFixed(0)}ms: reinicio completo`);
            this.reset();
          }
        }
      }
      this.lastAcquisitionTimestampMs = timestamp;
    }
    const frameMotion = this.selectMotionForFrame(timestamp);
    this.motionScore = frameMotion?.score ?? 0;
    const imuAvailable = frameMotion !== null;
    if (imuAvailable !== this.frameImuAvailable) {
      // Restart only reference filters on source availability transitions, not the optical DSP.
      this.motionCanceller.breakSegment();
      this.frameImuAvailable = imuAvailable;
    }
    this.frameCount++;
    this.updateSampleRate(timestamp);
    this.maybeAdaptBackpressure(timestamp);

    const streamChanged = !!captureState && (captureState.streamGeneration ?? 0) !== this.lastStreamGeneration;
    const cameraChanged = streamChanged || (!!captureState && this.lastCameraRevision !== null &&
      captureState.revision !== this.lastCameraRevision);
    // La revisión de cámara pertenece al cuadro entrante. Invalidar la historia
    // antes de comparar píxeles evita mezclar dos regímenes fotométricos.
    if (cameraChanged) {
      if (streamChanged) {
        this.setNoContact(true);
        this.cardiacMode.reset();
        this.cardiacModeReading = null;
        this.pulseFieldBlend = 0;
        this.pulseFieldBlendTs = 0;
        this.lastPlacementEvidence = null;
      }
      this.pixelRoi.reset();
      this.resetAcquisitionAssist();
    }
    const acquisitionUnderLoad = this.lowFpsSinceMs > 0 ||
      this.cadence.dropRatio >= BACKPRESSURE_MIN_DROP_RATIO;
    const trackAcquisition = this.acquisitionAssistEnabled || this.acquisitionTraceEnabled;
    const sampleAcquisitionOptics = trackAcquisition && !this.acquisitionFinished &&
      !acquisitionUnderLoad && timestamp - this.acquisitionSampledAt >= ACQUISITION_SAMPLE_MS;
    const endRoi = ppgPerf.start('roi');
    const roi = this.extractROI(imageData, timestamp, captureState?.settling !== true, sampleAcquisitionOptics);
    endRoi();
    this.cardiacModeReading = this.cardiacMode.observe(
      imageData.data,
      imageData.width,
      imageData.height,
      timestamp,
      this.pixelStride,
      {
        x: roi.centroidX,
        y: roi.centroidY,
        quality: roi.maskCorrelation,
        motion: Math.max(roi.centroidMotion, roi.displacementPenalty),
        seal: roi.sealRatio,
      },
    );

    const observation = roi.spatialObservation;
    const maxLogStep = OPTICAL_ANALYSIS_DEFAULTS.maxLogStep;
    const photometricStep =
      ((observation.valid || !!observation.transfer) &&
        (Math.abs(observation.red.fractionalChange) > maxLogStep ||
          Math.abs(observation.green.fractionalChange) > maxLogStep)) ||
      (!!observation.transfer &&
        (Math.abs(observation.transfer.red.fractionalChange) > maxLogStep ||
          Math.abs(observation.transfer.green.fractionalChange) > maxLogStep));
    const spatialChanged = this.lastSpatialEpoch !== observation.epoch;
    // La vía global puede confirmar pulso sin que CardiacMode lo corrobore.
    // Esa salida ya aceptada permite el relevo sólo durante la misma memoria
    // corta que exige la región. El relevo no renueva esta referencia global.
    const recentGlobalPulse = this.lastAcceptedGlobalPulseMs !== null &&
      timestamp >= this.lastAcceptedGlobalPulseMs &&
      timestamp - this.lastAcceptedGlobalPulseMs <= SPATIAL_OBSERVATION_DEFAULTS.transferMemoryMs;
    const transfer = !observation.valid && !cameraChanged && !spatialChanged &&
      !captureState?.settling && !photometricStep &&
      this.motionScore <= this.MOTION_THRESHOLD &&
      this.analysisAnchor !== null && this.filteredBuffer.length > 0 &&
      (this.cardiacModeReading?.proven === true || recentGlobalPulse) &&
      this.shouldHoldFingerContinuity(roi, timestamp)
      ? observation.transfer : undefined;
    const observed = transfer ?? observation;
    const observationValid = (observation.valid || !!transfer) && !captureState?.settling && !photometricStep;
    if (observationValid) {
      this.invalidOpticalSinceMs = 0;
      this.invalidOpticalEpochClosed = false;
    } else if (this.invalidOpticalSinceMs === 0) {
      this.invalidOpticalSinceMs = timestamp;
    }
    const opticallyRecoverable = !observationValid && !photometricStep &&
      !cameraChanged && !captureState?.settling && !spatialChanged &&
      this.analysisAnchor !== null && this.filteredBuffer.length > 0 && this.fingerDetected &&
      timestamp - this.invalidOpticalSinceMs <= MICRO_MOTION_CONTACT_HOLD_MS &&
      this.shouldHoldFingerContinuity(roi, timestamp);
    const hardRegimeChanged = spatialChanged || cameraChanged ||
      ((photometricStep || captureState?.settling) && this.analysisValid);
    const lostRecoverableContext = !observationValid && !opticallyRecoverable &&
      !this.invalidOpticalEpochClosed && this.analysisAnchor !== null;
    // La pausa de cámara de este mismo cuadro ya abrió el segmento: no duplicar.
    if ((hardRegimeChanged || lostRecoverableContext) && this.epochBegunAtMs !== timestamp) {
      this.noteCut(
        spatialChanged ? 'ROI_SHIFT' : cameraChanged ? 'CAMERA_CHANGE'
          : captureState?.settling ? 'CAMERA_SETTLING' : photometricStep ? 'EXPOSURE_STEP' : 'OPTICAL_GAP',
        this.invalidOpticalSinceMs > 0 ? timestamp - this.invalidOpticalSinceMs : 0,
      );
      this.beginAnalysisEpoch();
      if (!observationValid) this.invalidOpticalEpochClosed = true;
    }
    this.lastSpatialEpoch = observation.epoch;
    if (captureState) {
      this.lastCameraRevision = captureState.revision;
      this.lastStreamGeneration = captureState.streamGeneration ?? 0;
    }
    this.analysisValid = observationValid;
    this.analysisReason = opticallyRecoverable ? 'TRANSIENT_OPTICAL_GAP'
      : captureState?.settling ? 'CAMERA_SETTLING'
      : photometricStep ? 'PHOTOMETRIC_STEP'
      : transfer ? 'SPATIAL_TRANSFER'
      : observation.valid ? 'OBSERVED' : 'SPATIAL_SUPPORT';

    this.roiRedPulseRing.push(roi.rawRed);
    const Fpulse = VITAL_THRESHOLDS.FINGER;
    const nPulse = this.roiRedPulseRing.copyTailInto(this.statScratch, Fpulse.ROI_PULSE_BUFFER);
    this.lastRoiRedCv =
      nPulse >= Fpulse.ROI_PULSE_MIN_SAMPLES
        ? redSeriesCoefficientOfVariation(this.statScratch, nPulse)
        : 0;

    // Calibrar ZLO en primeros frames (sin flash/flash apagado)
    if (!getZlo().calibrated && this.zloFrameCount < this.ZLO_CALIBRATION_FRAMES) {
      const sum = roi.rawRed + roi.rawGreen + roi.rawBlue;
      if (sum < 30 && this.zloFrameCount === 0) {
        calibrateZlo(roi.rawRed, roi.rawGreen, roi.rawBlue);
      }
      this.zloFrameCount++;
    }

    // Gray buffer para histograma + varianza temporal (ensemble detection)
    const endGray = ppgPerf.start('gray');
    const grayStats = computeRgbaHistogramStats(imageData.data, this.grayHistogram);
    endGray();

    this.updateContactState(roi, timestamp);

    // Un desplazamiento de la vista global no invalida por sí solo una región
    // vecina cuya señal óptica quedó comprobada. El movimiento del teléfono sí.
    const motionArtifact = this.motionScore > this.MOTION_THRESHOLD ||
      (roi.displacementPenalty >= 0.85 && !transfer);

    // ── Evidencia de colocación: se calcula ANTES de las puertas de rechazo ──
    // La guía más importante ("apoya el dedo en la lente") es precisamente la que
    // hace falta cuando NO hay señal válida. Si la evidencia se anulara en cada
    // rechazo, el usuario no recibiría ninguna instrucción al colocar el dedo.
    this.updatePlacementEvidence(roi, motionArtifact, !!transfer);
    if (trackAcquisition) {
      this.acquisitionFrameAt = timestamp;
      const maskedByCamera = cameraChanged || captureState?.settling === true || photometricStep;
      const interrupted = acquisitionUnderLoad || maskedByCamera || motionArtifact;
      if (interrupted) this.acquisitionInterruptedAt = timestamp;
      this.acquisitionBlocked = interrupted || this.contactState === 'STABLE_CONTACT';
      if (roi.acquisitionOptics) {
        this.acquisitionSampledAt = timestamp;
        const anchor = { x: roi.trackedX, y: roi.trackedY };
        this.acquisitionSnapshot = this.lastSampledAcquisition = {
          regime: this.acquisitionRegime, timestamp, optics: roi.acquisitionOptics, anchor,
          maskedByCamera, moving: motionArtifact, interruptedAt: this.acquisitionInterruptedAt, verified: false,
        };
      } else if (interrupted) {
        this.acquisitionSnapshot = this.lastSampledAcquisition = null;
      }
    }
    const fingerEnsemble = computeFingerEnsemble(
      { red: roi.rawRed, green: roi.rawGreen, blue: roi.rawBlue, coverage: roi.coverageRatio, fingerScore: roi.fingerScore },
      grayStats,
      nPulse >= Fpulse.ROI_PULSE_MIN_SAMPLES
        ? this.lastRoiRedCv * this.lastRoiRedCv
        : null,
    );
    this.lastEnsembleScore = fingerEnsemble.ensembleScore;
    const liveFinger = this.isLiveFingerFrame(roi);
    const opticalHold = this.shouldHoldFingerContinuity(roi, timestamp);
    const physicalPresence = opticalHold || this.hasCurrentPhysicalContact(roi, timestamp);

    if (this.contactState !== 'NO_CONTACT' && !liveFinger) {
      if (physicalPresence) {
        // La presencia física y la calidad cardíaca no son la misma decisión.
        // No derribar el contacto ya confirmado por una observación transitoria.
        this.liveFingerMissStreak = 0;
      } else {
        this.liveFingerMissStreak++;
        const grace = this.cameraHints.liveFingerMissGrace;
        if (this.liveFingerMissStreak >= grace && !this.cameraHints.constrained) {
          this.setNoContact(/* hardReset */ true);
        } else if (this.liveFingerMissStreak >= 2 ||
            isOpenFlashWithoutContact(this.rawRgbSnapshotFromRoi(roi))) {
          // Un solo cuadro dudoso no degrada un contacto confirmado: el cuadro
          // sigue sin publicar pulso, pero el estado no oscila. El flash al
          // descubierto degrada de inmediato.
          this.contactState = 'UNSTABLE_CONTACT';
          this.fingerDetected =
            this.fingerConfidenceCount >= this.getFingerConfirmFrames() || this.fingerDetected;
        }
      }
    } else {
      this.liveFingerMissStreak = 0;
    }

    // La subexposición solo se evalúa con contacto: la escena ambiente sin
    // dedo no es evidencia de un sensor subexpuesto. Acumularla en NO_CONTACT
    // envenenaba el EMA y al apoyar el dedo la captura arrancaba UNDEREXPOSED,
    // bloqueando READY de forma indefinida en ambientes oscuros.
    const underInstant = this.contactState === 'NO_CONTACT'
      ? 0
      : ((roi.rawRed < 12 && roi.rawGreen < 10) || roi.fullDarkRatio > 0.85 ? 1 : 0);
    this.underexposureEma = this.underexposureEma * 0.92 + underInstant * 0.08;

    if (this.contactState === 'NO_CONTACT') {
      this.consecutiveNoContactFrames++;
      this.signalQuality = 0;
      this.displaySqiEma = 0;
      Object.assign(this.diagStatusState, createDiagnosticStatusState());
      this.stepAcquisition(false);
      this.onSignalReady({
        timestamp,
        rawValue: 0,
        filteredValue: 0,
        quality: 0,
        fingerDetected: false,
        contactState: 'NO_CONTACT',
        motionArtifact,
        roi: this.signalRoiFromMetrics(roi),
        perfusionIndex: 0,
        rawRed: roi.rawRed,
        rawGreen: roi.rawGreen,
        rawBlue: roi.rawBlue,
        diagnostics: this.buildFingerDiagnostics(roi, "NO_FINGER"),
      });
      return;
    }

    // GATES DE RECHAZO ESTRICTOS (Phase 3C)
    let rejectionStatus: MeasurementStatus | null = null;
    const r = this.smoothedRed;
    const g = this.smoothedGreen;

    // El rechazo exige que el cuadro ACTUAL también esté fuera de rango: la
    // media suavizada llega tarde y cortaba cuadros ya recuperados.
    const darkRed = this.cameraHints.constrained ? 8 : 15;
    const darkGreen = this.cameraHints.constrained ? 6 : 10;
    if (r > 253 && g > 252 && roi.rawRed > 253 && roi.rawGreen > 252) rejectionStatus = "SATURATED";
    else if (r < darkRed && g < darkGreen && roi.rawRed < darkRed && roi.rawGreen < darkGreen) {
      rejectionStatus = "UNDEREXPOSED";
    }
    else if (motionArtifact) rejectionStatus = "MOTION_ARTIFACT";
    else if (this.pixelStride > 6) rejectionStatus = "LOW_FPS";
    else if (this.frameCount < 28) rejectionStatus = "WARMUP";

    if (rejectionStatus && rejectionStatus !== "WARMUP" && rejectionStatus !== "MOTION_ARTIFACT") {
      // La evidencia de colocación ya está actualizada (arriba): un rechazo de
      // exposición no debe borrar la guía, porque el usuario necesita saber qué
      // hacer con el dedo aunque la cámara aún no esté lista.
      this.onSignalReady({
        timestamp,
        rawValue: 0, filteredValue: 0, quality: 0,
        fingerDetected: this.fingerDetected && (liveFinger || physicalPresence), contactState: this.contactState,
        motionArtifact,
        roi: this.signalRoiFromMetrics(roi),
        perfusionIndex: this.cachedPI,
        rawRed: roi.rawRed,
        rawGreen: roi.rawGreen,
        rawBlue: roi.rawBlue,
        diagnostics: this.buildFingerDiagnostics(roi, rejectionStatus, {
          message: `RECHAZADO: ${rejectionStatus}`,
        }),
      });
      // No retornamos aquÃ­ para permitir que los buffers sigan llenÃ¡ndose, pero la UI sabrÃ¡ que no es vÃ¡lido
      return;
    }

    if (!observationValid) {
      // La memoria de contacto sobrevive al micromovimiento; este cuadro no
      // alimenta la onda, los intervalos RR ni los signos vitales.
      if (!opticallyRecoverable) {
        this.signalQuality = 0;
        this.stepAcquisition(false);
      }
      this.onSignalReady({ timestamp, rawValue: 0, filteredValue: 0, displayValue: 0, quality: 0,
        fingerDetected: this.fingerDetected && (liveFinger || physicalPresence), contactState: this.contactState, motionArtifact,
        roi: this.signalRoiFromMetrics(roi), perfusionIndex: 0,
        rawRed: roi.rawRed, rawGreen: roi.rawGreen, rawBlue: roi.rawBlue,
        diagnostics: this.buildFingerDiagnostics(roi, 'NO_VALID_SIGNAL') });
      return;
    }

    this.analysisAnchor ??= { red: roi.rawRed, green: roi.rawGreen, blue: roi.rawBlue };
    const measuredRed = this.analysisAnchor.red * Math.exp(-observed.red.pulse);
    const measuredGreen = this.analysisAnchor.green * Math.exp(-observed.green.pulse);
    const measuredBlue = observed.blue.valid === false ? 0 : this.analysisAnchor.blue * Math.exp(-observed.blue.pulse);
    if (transfer) {
      // FC/onda usan el pulso observado, pero ningún estimador cromático mezcla
      // coeficientes de una región vecina con la ventana global previa.
      // Un relevo breve solo pausa la vía cromática; la historia se borra si
      // el relevo supera la retención de microdeslizamiento.
      this.transferSinceMs ??= timestamp;
      if (!this.colorPathSuspended && timestamp - this.transferSinceMs > MICRO_MOTION_CONTACT_HOLD_MS) {
        this.redBuffer.reset(); this.greenBuffer.reset(); this.blueBuffer.reset();
        this.signalSplitter.reset();
        this.redAC = 0; this.greenAC = 0; this.blueAC = 0;
        this.redDC = 0; this.greenDC = 0; this.blueDC = 0;
        this.colorPathSuspended = true;
      }
    } else {
      this.colorPathSuspended = false;
      this.transferSinceMs = null;
      this.redBuffer.push(measuredRed);
      this.greenBuffer.push(measuredGreen);
      this.blueBuffer.push(measuredBlue);
    }

    this.updateSignalMotion(
      roi.rawRed,
      Math.max(roi.centroidMotion, roi.displacementPenalty),
    );

    // ACDC: mÃ¡s frecuente con dedo para que PI/SQI no queden en 0 varios segundos
    if (!transfer && this.redBuffer.length >= 36 && this.frameCount % 2 === 0) {
      this.calculateACDCPrecise();
    }

    const placementInstant = classifyFingerPlacement({
      coverageRatio: this.smoothedCoverage || roi.coverageRatio,
      roiRedCv: this.lastRoiRedCv,
      perfusionIndex: this.cachedPI,
    });
    const smoothedPlacement = smoothPlacementMode(
      this.placementMode,
      placementInstant,
      this.placementStreak,
    );
    this.placementMode = smoothedPlacement.mode;
    this.placementStreak = smoothedPlacement.streak;

    // Observaciones normalizadas en soporte común. La mezcla queda fija: no
    // cambia escala/offset en función de la fase ni de la colocación.
    const referencePulse = (observed.red.pulse * (1 - OPTICAL_ANALYSIS_DEFAULTS.greenWeight) +
      observed.green.pulse * OPTICAL_ANALYSIS_DEFAULTS.greenWeight);
    // Competencia de fuentes: el peso del verde sigue a la candidata con mejor
    // SQI, con histéresis y fundido. Durante un relevo regional no se puntúa
    // (la observación viene de otra región) y se conserva la fuente elegida.
    const greenWeight = transfer
      ? this.sourceRanker.greenWeight
      : this.sourceRanker.observe(
          observed.red.pulse, observed.green.pulse, timestamp,
          this.updateSourceContext(roi, motionArtifact),
        );
    const observedPulse = greenWeight === OPTICAL_ANALYSIS_DEFAULTS.greenWeight
      ? referencePulse
      : observed.red.pulse * (1 - greenWeight) + observed.green.pulse * greenWeight;
    // Con pulso coherente DEMOSTRADO, el filtro espacial adaptado del campo
    // sustituye (mezcla gradual, sin escalón de fuente) a la mediana por región:
    // los saltos/rampas de AE por debajo de maxLogStep no se cuelan en el pulso.
    const pulse = this.blendFieldPulse(observedPulse, timestamp);
    const pulseSource = { value: pulse * OPTICAL_ANALYSIS_DEFAULTS.amplitudeGain,
      label: `SPATIAL_${this.sourceRanker.active}`, strength: Math.abs(pulse) * 1000 };
    const morphSource = observed.green.pulse * OPTICAL_ANALYSIS_DEFAULTS.amplitudeGain;

    const jitterScale =
      1 -
      VITAL_THRESHOLDS.PIXEL_ROI.JITTER_ATTENUATION *
        roi.displacementPenalty;
    const pulseValue = pulseSource.value * jitterScale;
    const morphValue = morphSource * jitterScale;

    // Acotamiento fisiológico de gradiente (Anti-Ringing Slew Limiter):
    // La hemodinámica microvascular tiene una velocidad de cambio acotada. Saltos
    // mecánicos bruscos se comprimen logarítmicamente para impedir el ringing IIR.
    const maxDelta = (OPTICAL_ANALYSIS_DEFAULTS.amplitudeGain * 0.045) * (30 / Math.max(12, this.estimatedSampleRate));
    let boundedPulse = pulseValue;
    if (this.hasLastRawPulse) {
      const dP = pulseValue - this.lastRawPulseValue;
      if (Math.abs(dP) > maxDelta) {
        boundedPulse = this.lastRawPulseValue + Math.sign(dP) * (maxDelta + Math.log1p(Math.abs(dP) - maxDelta));
      }
    }
    this.lastRawPulseValue = boundedPulse;
    this.hasLastRawPulse = true;

    // Referencia de amplitud: misma cadena (ganancia, atenuación y límite de
    // pendiente) sobre la mezcla fija.
    const referenceValue = referencePulse * OPTICAL_ANALYSIS_DEFAULTS.amplitudeGain * jitterScale;
    let boundedReference = referenceValue;
    if (this.hasLastRawReference) {
      const dR = referenceValue - this.lastRawReferenceValue;
      if (Math.abs(dR) > maxDelta) {
        boundedReference = this.lastRawReferenceValue + Math.sign(dR) * (maxDelta + Math.log1p(Math.abs(dR) - maxDelta));
      }
    }
    this.lastRawReferenceValue = boundedReference;
    this.hasLastRawReference = true;

    let boundedMorph = morphValue;
    if (this.hasLastRawMorph) {
      const dM = morphValue - this.lastRawMorphValue;
      if (Math.abs(dM) > maxDelta) {
        boundedMorph = this.lastRawMorphValue + Math.sign(dM) * (maxDelta + Math.log1p(Math.abs(dM) - maxDelta));
      }
    }
    this.lastRawMorphValue = boundedMorph;
    this.hasLastRawMorph = true;

    this.rawBuffer.push(boundedPulse);

    const endFilt = ppgPerf.start('bandpass');
    // Un único acondicionamiento lineal tras normalizar cada píxel. El AGC
    // siguiente es sólo presentación y no vuelve a SQI ni a los estimadores.
    const bandpassed = this.bandpassFilter.filter(boundedPulse);
    // Resta del micromovimiento predicho por las referencias medidas. En reposo
    // (o sin beneficio medido) devuelve `bandpassed` sin tocar.
    const mcRefs = this.motionCanceller.references;
    mcRefs[0] = roi.centroidX; mcRefs[1] = roi.centroidY; mcRefs[2] = roi.coverageRatio;
    mcRefs[3] = frameMotion?.x ?? 0;
    mcRefs[4] = frameMotion?.y ?? 0;
    mcRefs[5] = frameMotion?.z ?? 0;
    const filtered = this.motionCanceller.process(bandpassed, timestamp, !!transfer);
    const morphFiltered = this.morphBandpassFilter.filter(boundedMorph);
    const enhanced = applyPulseAgc(
      this.pulseAgcState,
      filtered,
      this.cachedPeriodicity > 0 ? this.cachedPeriodicity : this.periodicityEma,
      Math.max(this.motionScore, this.signalMotionScore),
      DEFAULT_PULSE_AGC,
      this.contactState === 'STABLE_CONTACT',
    );
    endFilt();
    this.filteredBuffer.push(filtered);
    this.filteredTimestampBuffer.push(timestamp);
    this.referenceFilteredBuffer.push(this.referenceBandpass.filter(boundedReference));
    // Fractional cardiac-band AC, before display AGC. Unfiltered channel drift
    // and raw scene CV cannot establish pulsatile perfusion.
    this.cachedPI = this.calculateCardiacPerfusion(timestamp);
    this.reconcileStableContact();

    // === BANCO DE FILTROS POR CANAL VITAL (PPGSignalSplitter) ===
    // Cada signo vital recibe la seÃ±al pre-procesada con los requisitos DSP de su canal.
    const splitOut = transfer ? null : this.signalSplitter.process(
      measuredRed,
      measuredGreen,
      measuredBlue,
      this.lastKnownBpm,
    );

    const endSqi = ppgPerf.start('sqi');
    this.periodicitySkip++;
    if (this.periodicitySkip >= 4 || this.filteredBuffer.length < 90) {
      this.periodicitySkip = 0;
      const pInstant = this.calculatePeriodicity();
      this.periodicityEma =
        this.periodicityEma <= 0
          ? pInstant
          : this.periodicityEma * 0.72 + pInstant * 0.28;
    }
    this.cachedPeriodicity = this.periodicityEma;

    this.sqiMetricsCounter++;
    if (this.sqiMetricsCounter >= 8 && this.filteredBuffer.length >= 60) {
      this.sqiMetricsCounter = 0;
      const fLen = this.filteredBuffer.length;
      const fTail = this.filteredBuffer.tail(fLen);
      if (fTail.length >= 30) {
        const n = fTail.length;
        let s1 = 0, s2 = 0, s3 = 0;
        for (let i = 0; i < n; i++) {
          const v = fTail[i];
          s1 += v;
          s2 += v * v;
          s3 += v * v * v;
        }
        const mean = s1 / n;
        const var_ = s2 / n - mean * mean;
        const std = Math.sqrt(var_);
        if (std > 1e-8) {
          this.cachedSkewness = (s3 / n - 3 * mean * (s2 / n) + 2 * mean * mean * mean) / (std * std * std);
          this.cachedRelativePower = this.cachedPeriodicity;
        }
      }
    }

    const metrics: SignalQualityMetrics = {
      sqi: 0,
      perfusionIndex: this.cachedPI,
      snr: pulseSource.strength,
      periodicity: this.cachedPeriodicity,
      motionScore: transfer ? this.motionScore : Math.max(this.motionScore, this.signalMotionScore),
      saturationRatio: roi.clippedRatio,
      underexposureRatio: this.underexposureEma,
      frameDropRatio: this.cadence.dropRatio,
      fpsEffective: this.estimatedSampleRate,
      timestampJitterMs: this.cadence.jitterMs,
      skewness: this.cachedSkewness,
      relativePower: this.cachedRelativePower,
      clipLowRatio: roi.darkRatio,
      pressureState: this.lastPlacementEvidence?.pressure ?? 'NONE',
      pressureDeviation: this.pressureDeviation(),
    };

    this.cachedSqi = SignalQualityIndex.calculate(metrics);
    this.signalQuality = this.cachedSqi;

    const rejectionScale =
      rejectionStatus === 'MOTION_ARTIFACT'
        ? 0.78
        : rejectionStatus && rejectionStatus !== 'WARMUP'
          ? 0.45
          : 1;
    this.displaySqiEma = SignalQualityIndex.smoothDisplayedSqi(
      this.displaySqiEma,
      this.signalQuality,
      this.contactState,
      rejectionScale,
    );
    endSqi();

    const perfusionIndex = this.cachedPI;
    const snapHb = this.rgbSnapshotFromSmoothed();
    const hemoglobinScene =
      hasFingerHemoglobinSignature(snapHb) && !isOpenFlashWithoutContact(snapHb);
    const ensembleScene = this.lastEnsembleScore > VITAL_THRESHOLDS.FINGER.ENSEMBLE_FINGER_THRESHOLD;
    const fingerUi =
      this.fingerDetected &&
      liveFinger &&
      (hemoglobinScene || ensembleScene) &&
      (this.lastInstantFinger || this.contactState === 'STABLE_CONTACT');

    // Post-motion hold-off: despues de que el motion cesa, el BPF 4Â° orden aun
    // tiene ringing (~0.5s). Suprimimos la salida durante ese tiempo.
    if (motionArtifact) {
      this.postMotionRecoveryUntilMs = timestamp + CAPTURE_TIMING_DEFAULTS.motionRecoveryMs;
    }

    const signalPathActive =
      liveFinger && (fingerUi ||
      (this.lastInstantFinger &&
        (hemoglobinScene || ensembleScene) &&
        this.smoothedCoverage >= VITAL_THRESHOLDS.FINGER.MIN_COVERAGE * 0.85)) &&
      !motionArtifact &&
      this.cachedPI >= VITAL_THRESHOLDS.QUALITY.MIN_PI &&
      timestamp >= this.postMotionRecoveryUntilMs;
    const displayQuality = signalPathActive
      ? fingerUi
        ? this.displaySqiEma
        : Math.round(this.displaySqiEma * 0.55)
      : 0;
    const rawSqiOut = signalPathActive ? this.signalQuality : 0;

    this.stepAcquisition(fingerUi, !!transfer);

    const now = timestamp;
    if (now - this.lastLogTime >= 2000) {
      this.lastLogTime = now;
      const snap = ppgPerf.snapshot();
      log.info(
        `[${pulseSource.label}] Filt=${enhanced.toFixed(3)} agc=${this.pulseAgcState.scale.toFixed(2)} Q=${displayQuality} raw=${this.signalQuality} ` +
        `PI=${perfusionIndex.toFixed(4)} P=${this.cachedPeriodicity.toFixed(2)} Contact=${this.contactState} ` +
        `FPS=${this.cadence.fps.toFixed(1)} fs=${this.estimatedSampleRate.toFixed(1)} jitter=${this.cadence.jitterMs.toFixed(1)}ms ` +
        `roi=${(snap.stages.roi?.p95 ?? 0).toFixed(2)}ms ` +
        `filt=${(snap.stages.bandpass?.p95 ?? 0).toFixed(2)}ms ` +
        `sqi=${(snap.stages.sqi?.p95 ?? 0).toFixed(2)}ms ` +
        `missed=${this.cadence.missedFrames} drop=${(this.cadence.dropRatio * 100).toFixed(1)}% ` +
        `src=${this.sourceRanker.active}/${this.sourceRanker.reason} w=${this.sourceRanker.greenWeight.toFixed(2)} ` +
        `clipHi=${(roi.clippedRatio * 100).toFixed(0)}% clipLo=${(roi.darkRatio * 100).toFixed(0)}% P=${metrics.pressureState} ` +
        `mc=${this.motionCanceller.snapshot().state}/-${(this.motionCanceller.snapshot().removedFraction * 100).toFixed(0)}% n=${this.motionCanceller.snapshot().learnedSamples}`
      );
    }

    const displayStatus = SignalQualityIndex.resolveDiagnosticDisplayStatus(
      this.diagStatusState,
      {
        rejectionStatus,
        rawSqi: rawSqiOut,
        pi: perfusionIndex,
        fingerDetected: fingerUi,
        contactState: this.contactState,
      },
    );

    // Refresca (throttled) la estimaciÃ³n respiratoria del acelerÃ³metro antes de emitir.
    const accelRespiration = this.getAccelRespirationEstimate(timestamp);

    const diagnostics = this.buildFingerDiagnostics(roi, displayStatus, {
      message: `${pulseSource.label}:${pulseSource.strength.toFixed(1)} PI:${perfusionIndex.toFixed(4)} SQI:${Math.round(this.diagStatusState.smoothedSqi)} C:${(roi.coverageRatio * 100).toFixed(0)}% ${this.placementMode} ${this.contactState}${motionArtifact ? ' MOV' : ''}`,
      placementMode: this.placementMode, placementHint: placementHintText(this.placementMode),
      hasPulsatility: fingerUi && (SignalQualityIndex.isClinicallyValid(rawSqiOut, perfusionIndex) ||
        SignalQualityIndex.isAdequateForLiveVitals(rawSqiOut, perfusionIndex)),
      pulsatilityValue: this.contactState === 'STABLE_CONTACT' ? perfusionIndex : 0,
    });
    const sourceRanking = this.sourceRanker.snapshot();
    const mc = this.motionCanceller.snapshot();
    diagnostics.continuity.valid = this.analysisValid && signalPathActive;
    if (!signalPathActive && this.analysisValid) diagnostics.continuity.reason = 'NO_CARDIAC_EVIDENCE';
    const acceptedGlobalPulse = !transfer && diagnostics.continuity.valid && fingerUi && diagnostics.hasPulsatility;
    if (acceptedGlobalPulse && this.acquisitionState.stage === 'READY') {
      this.lastAcceptedGlobalPulseMs = timestamp;
    }
    if (acceptedGlobalPulse && this.contactState === 'STABLE_CONTACT' &&
        (this.acquisitionState.stage === 'READY' || this.cardiacModeReading.proven)) {
      this.finishAcquisitionAssist(roi, timestamp);
    }
    this.onSignalReady({
      timestamp,
      rawValue: signalPathActive ? pulseSource.value : 0,
      filteredValue: signalPathActive ? filtered : 0,
      displayValue: signalPathActive ? enhanced : 0,
      cancellerInput: signalPathActive ? bandpassed : 0,
      motionReferences: [mcRefs[0], mcRefs[1], mcRefs[2], mcRefs[3], mcRefs[4], mcRefs[5]],
      morphologyValue: signalPathActive ? morphFiltered : 0,
      // Canales del banco de filtros especializado por signo vital
      morphologyFiltered: signalPathActive && splitOut ? splitOut.morphology : 0,
      respirationFiltered: signalPathActive && splitOut ? splitOut.respiration : 0,
      arrhythmiaFiltered: signalPathActive && splitOut ? splitOut.arrhythmia : 0,
      spo2Channels: signalPathActive && splitOut ? splitOut.spo2 : undefined,
      placementMode: this.placementMode,
      quality: displayQuality,
      // Retener sólo la presencia óptica cuando la vía de señal está cerrada.
      // No ampliar la autorización de muestras que antes exigía fingerUi.
      fingerDetected: fingerUi || (!signalPathActive && this.fingerDetected && physicalPresence),
      contactState: this.contactState,
      motionArtifact,
      roi: this.signalRoiFromMetrics(roi),
      perfusionIndex,
      rawRed: roi.rawRed,
      rawGreen: roi.rawGreen,
      rawBlue: roi.rawBlue,
      accelRespiration: accelRespiration ?? undefined,
      diagnostics: {
        ...diagnostics,
        sourceRanking,
        motionCanceller: { state: mc.state, activity: mc.activity, gain: mc.gain,
          removedFraction: mc.removedFraction, learnedSamples: mc.learnedSamples,
          dominantReference: mc.dominantReference },
        stabilizationFrame: { input: bandpassed, output: filtered, accepted: signalPathActive },
        sqm: {
          sqi: rawSqiOut,
          perfusionIndex: perfusionIndex,
          snr: pulseSource.strength,
          periodicity: this.cachedPeriodicity,
          // Movimiento efectivo = max(IMU, micro-movimiento del dedo desde la seÃ±al).
          motionScore: transfer ? this.motionScore : Math.max(this.motionScore, this.signalMotionScore),
          saturationRatio: roi.clippedRatio,
          underexposureRatio: this.underexposureEma,
          fpsEffective: this.estimatedSampleRate,
          frameDropRatio: this.cadence.dropRatio,
          timestampJitterMs: this.cadence.jitterMs,
          clipLowRatio: roi.darkRatio,
          pressureState: metrics.pressureState,
          pressureDeviation: metrics.pressureDeviation,
          activeSource: sourceRanking.active,
          sqiBySource: sourceRanking.sqiBySource,
        } as SignalQualityMetrics,
      },
    });
  }

  /**
   * Mezcla `observed` con el pulso del campo. El peso sube solo con `proven` y
   * baja en cuanto deja de estarlo; ambos pulsos están en la misma unidad (log de
   * intensidad, >0 = más oscuro) y en fase, así que la mezcla no genera escalones.
   */
  private blendFieldPulse(observed: number, timestamp: number): number {
    const field = this.cardiacModeReading;
    const P = VITAL_THRESHOLDS.CARDIAC_MODE;
    const dt = this.pulseFieldBlendTs > 0 ? Math.max(0, timestamp - this.pulseFieldBlendTs) : 0;
    this.pulseFieldBlendTs = timestamp;
    const up = field?.proven === true && field.settling !== true && Number.isFinite(field.pulse);
    const step = dt / (up ? P.BLEND_IN_MS : P.BLEND_OUT_MS);
    this.pulseFieldBlend = clamp(this.pulseFieldBlend + (up ? step : -step), 0, 1);
    if (!field || this.pulseFieldBlend <= 0 || !Number.isFinite(field.pulse)) return observed;
    return observed * (1 - this.pulseFieldBlend) + field.pulse * this.pulseFieldBlend;
  }

  /** Distancia [0..1] del cursor de presión al punto óptimo (0.5). */
  private pressureDeviation(): number {
    const evidence = this.lastPlacementEvidence;
    if (!evidence || evidence.pressure === 'NONE') return 0;
    return clamp(Math.abs(evidence.pressureScore - 0.5) * 2, 0, 1);
  }

  /**
   * Evidencia por canal para el ranking de fuentes. Rojo: recorte del cuadro y
   * tejido cerca del techo (respuesta comprimida). Verde: nivel cerca del piso
   * de cuantización. Con artefacto o presión excesiva no se cambia de fuente:
   * los puntajes no describen el pulso.
   */
  private updateSourceContext(roi: ROIMetrics, motionArtifact: boolean): PulseSourceContext {
    const C = PULSE_SOURCE_RANKING;
    const clip = 1 - SignalQualityIndex.clipHighFactor(roi.clippedRatio);
    const headroom = clamp(
      (roi.tissueRed - C.redHeadroomStart) / (VITAL_THRESHOLDS.PIXEL_ROI.SATURATION_RED - C.redHeadroomStart), 0, 1);
    const dark = clamp((C.greenDarkOk - roi.rawGreen) / (C.greenDarkOk - C.greenDarkFloor), 0, 1);
    const ctx = this.sourceContext;
    ctx.redClip = Math.max(clip, headroom);
    ctx.greenClip = Math.max(clip * 0.5, dark);
    ctx.motion = Math.max(this.motionScore, this.signalMotionScore);
    ctx.frozen = motionArtifact || this.lastPlacementEvidence?.pressure === 'HEAVY';
    return ctx;
  }

  private getFingerConfirmFrames(): number {
    return this.cameraHints.fingerConfirmFrames;
  }

  /**
   * Avanza la estabilizaciÃ³n de adquisiciÃ³n un frame con las mÃ©tricas ya
   * calculadas. Cuando no hay contacto usable, la confianza decae sola.
   */
  private stepAcquisition(fingerDetected: boolean, opticalTransfer = false): void {
    updateAcquisition(this.acquisitionState, {
      fingerDetected,
      contactState: this.contactState,
      perfusionIndex: this.cachedPI,
      periodicity: this.cachedPeriodicity,
      sqi: this.signalQuality,
      motionScore: opticalTransfer ? this.motionScore : Math.max(this.motionScore, this.signalMotionScore),
      coverageRatio: this.smoothedCoverage,
    });
  }

  // === ESTADO DE CONTACTO UNIFICADO ===
/**
   * Evidencia física de colocación: sellado de lente, perfusión, centrado y
   * movimiento. Es la entrada del modelo transmural de presión y de la guía al
   * usuario.
   *
   * Se calcula en TODO frame con ROI, no solo cuando la señal ya es válida: si
   * se anulara en cada rechazo, el usuario no recibiría la instrucción "apoya el
   * dedo en la lente" justo cuando más la necesita.
   */
  private updatePlacementEvidence(roi: ROIMetrics, motionArtifact: boolean, opticalTransfer = false): void {
    // `sealRatio` es sellado por tejido (dominancia roja), NO la máscara AC/DC:
    // con el flash encendido el rojo satura y la máscara fisiológica colapsa, lo
    // que hacía que el modelo leyera "poco dedo" con el dedo bien apoyado.
    const motionScore = motionArtifact
      ? 1
      : opticalTransfer ? this.motionScore : Math.max(this.motionScore, this.signalMotionScore);
    // Condición de captura: el motor de etiología la usa como precondición. Un
    // sensor saturado o subexpuesto no aporta evidencia fisiológica, así que
    // ninguna causa de presión puede sostenerse con esos datos.
    const capture = this.captureCondition(roi);
    this.lastPlacementEvidence = computePlacementEvidence({
      sealRatio: roi.sealRatio,
      perfusedFraction: roi.perfusedFraction,
      centroidX: roi.placementCentroidX,
      centroidY: roi.placementCentroidY,
      motionScore,
      // PI: se usa el último válido; con 0 el modelo no afirma nada.
      perfusionIndex: this.cachedPI,
      dcLevel: roi.tissueRed > 0 ? roi.tissueRed : this.redDC > 0 ? this.redDC : this.smoothedRed,
      roiRedCv: this.lastRoiRedCv,
      capture: motionArtifact ? 'MOTION' : capture,
    });
  }

  /**
   * Condición óptica de la captura, derivada de las mediciones del frame (no de
   * un estado de UI). Un sensor saturado o subexpuesto no entrega evidencia
   * fisiológica: ninguna causa de presión puede sostenerse con esos datos.
   */
  private captureCondition(roi: ROIMetrics): CaptureCondition {
    if (roi.clippedRatio >= CAMERA_EXPOSURE_RECOVERY_DEFAULTS.clippedFraction || this.smoothedRed > 250) return 'SATURATED';
    if (this.underexposureEma > 0.5) return 'UNDEREXPOSED';
    if (
      this.estimatedSampleRate > 0 &&
      this.estimatedSampleRate < MIN_ACCEPTABLE_PPG_FPS
    ) {
      return 'LOW_FPS';
    }
    return 'OK';
  }

  private currentContactEvidence(roi: ROIMetrics, timestamp: number) {
    return {
      previouslyConfirmed: this.fingerDetected && this.lastOpticalContactMs > 0,
      msSinceLastOpticalContact: timestamp - this.lastOpticalContactMs,
      opticalSeal: roi.sealRatio,
      coverageRatio: roi.coverageRatio,
      clippedRatio: roi.clippedRatio,
      red: roi.rawRed,
      green: roi.rawGreen,
      blue: roi.rawBlue,
      openFlash: isOpenFlashWithoutContact(this.rawRgbSnapshotFromRoi(roi)),
    };
  }

  private shouldHoldFingerContinuity(roi: ROIMetrics, timestamp: number): boolean {
    return shouldPreserveFingerContinuity(this.currentContactEvidence(roi, timestamp));
  }

  private hasCurrentPhysicalContact(roi: ROIMetrics, timestamp: number): boolean {
    return hasStrongCurrentOpticalContact(this.currentContactEvidence(roi, timestamp));
  }

  private updateContactState(roi: ROIMetrics, timestamp: number): void {
    const previousState = this.contactState;
    const hints = this.cameraHints;
    const confirmFrames = this.getFingerConfirmFrames();
    const instantDetected = this.detectFingerInstant(roi);
    this.lastInstantFinger = instantDetected;

    if (instantDetected) {
      this.lastOpticalContactMs = timestamp;
      this.instantLostStreak = 0;
      this.noContactHardStreak = 0;
      this.fingerLostCount = 0;
      this.fingerConfidenceCount = Math.min(this.fingerConfidenceCount + 1, 100);
      this.stableContactCount++;

      if (this.fingerConfidenceCount >= confirmFrames) {
        this.fingerDetected = true;
        // La confirmación óptica no debe degradar el contacto estable cada cuadro.
        // reconcileStableContact conserva la autoridad sobre la evidencia pulsátil.
        if (this.contactState === 'NO_CONTACT') this.contactState = 'UNSTABLE_CONTACT';
      }
    } else {
      this.instantLostStreak++;
      const decay = hints.constrained ? 1 : 3;
      this.fingerConfidenceCount = Math.max(0, this.fingerConfidenceCount - decay);
      this.fingerLostCount++;
      this.stableContactCount = Math.max(0, this.stableContactCount - (hints.constrained ? 1 : 2));

      const rawSnap = this.rawRgbSnapshotFromRoi(roi);
      // El veto inmediato pertenece al cuadro actual. La EMA puede contener
      // luz de la escena anterior y no acredita que el dedo se haya retirado.
      const flashOpen = isOpenFlashWithoutContact(rawSnap);

      if (flashOpen) {
        this.setNoContact(true);
      } else if (this.hasCurrentPhysicalContact(roi, timestamp)) {
        // The current image still shows strong physical contact. Do not renew
        // lastOpticalContactMs or preserve STABLE_CONTACT on this path: the
        // separate physiological gates and segment limits remain unchanged.
        this.contactState = 'UNSTABLE_CONTACT';
      } else if (this.shouldHoldFingerContinuity(roi, timestamp)) {
        // Microdeslizamiento confirmado por el sellado óptico: no perder
        // la historia DSP, sin declarar pulso en este frame.
        // No convertir cada microdeslizamiento ópticamente verificado en
        // una adquisición nueva. El cuadro inválido sigue excluido del DSP.
        if (previousState !== 'STABLE_CONTACT') this.contactState = 'UNSTABLE_CONTACT';
      } else if (this.fingerDetected) {
        if (this.instantLostStreak <= hints.instantLostToUnstable) {
          this.contactState = 'UNSTABLE_CONTACT';
        } else if (this.instantLostStreak <= hints.instantLostToNoContact) {
          this.contactState = 'NO_CONTACT';
          this.noContactHardStreak++;
           this.lastPlacementEvidence = null;
          if (this.noContactHardStreak >= hints.bufferResetAfterNoContact) {
            this.setNoContact(true);
          }
        } else {
          this.setNoContact(true);
        }
      } else if (this.instantLostStreak <= hints.instantLostToUnstable && this.isLiveFingerFrame(roi)) {
        this.contactState = 'UNSTABLE_CONTACT';
      } else if (this.instantLostStreak <= hints.instantLostToNoContact) {
        this.contactState = 'NO_CONTACT';
        this.lastPlacementEvidence = null;
      } else {
        this.setNoContact(true);
      }
    }

    if (previousState === 'NO_CONTACT' && this.contactState !== 'NO_CONTACT') {
      // Abrir segmento sólo si sobrevivió historia de señal. Un reset
      // completo aquí borraba también la evidencia óptica recién adquirida.
      if (this.analysisAnchor !== null || this.filteredBuffer.length > 0) this.beginAnalysisEpoch();
      this.consecutiveNoContactFrames = 0;
      this.noContactHardStreak = 0;
    } else if (this.contactState !== 'NO_CONTACT') {
      this.consecutiveNoContactFrames = 0;
      this.noContactHardStreak = 0;
    }
  }

/**
 * STABLE solo con PI real ya calculado en este frame (no en updateContactState).
 *
 * ANTI FALSO-POSITIVO "posicion perfecta":
 *  - Se exige PI >= STABLE_MIN_PI (0.0020) Y evidencia de pulso (firma de
 *    hemoglobina + CV del rojo) â€” ambos, no el OR destructivo anterior: con
 *    flash encendido el ruido del AE superaba MIN_PI*0.75 solo y bastaba para
 *    declarar STABLE sin pulso real.
 *  - Se exige cobertura >= STABLE_MIN_COVERAGE (0.35) â€” un dedo rozando el lente
 *    cubria el 9% (MIN_COVERAGE) y pasaba como "perfecto".
 *  - Sin pulso evidenciado durante STABLE_MAX_NO_PULSE_FRAMES consecutivos (~1 s)
 *    el estado degrada a UNSTABLE: la validacion es CONTINUA, no solo al adquirir.
 */
  private reconcileStableContact(): void {
    if (!this.fingerDetected || (!this.lastInstantFinger && this.instantLostStreak > 2)) {
      if (this.contactState === 'STABLE_CONTACT') {
        this.contactState = 'UNSTABLE_CONTACT';
      }
      return;
    }
    const Q = VITAL_THRESHOLDS.QUALITY;
    const F = VITAL_THRESHOLDS.FINGER;
    const snap = this.rgbSnapshotFromSmoothed();
    const padLike = this.placementMode === 'pad';
    const pulseOk =
      hasFingerHemoglobinSignature(snap) &&
      !isOpenFlashWithoutContact(snap) &&
      this.smoothedCoverage >= F.MIN_COVERAGE * (padLike ? 0.82 : 0.92) &&
      (padLike ||
        this.lastRoiRedCv >= F.ROI_RED_CV_MIN * 0.88);
    // Pulso REAL: PI sobre el piso anti-ruido Y (firma RGB+CV, o periodicidad
    // espectral cardiaca sostenida como via alternativa cuando la firma RGB
    // fluctua frame a frame con el AE).
    const piOk = this.cachedPI >= Q.STABLE_MIN_PI;
    const periodicOk = this.cachedPeriodicity >= Q.WAVE_PERIODICITY_REF && piOk;
    // Prueba fisiológica independiente del color: un pulso coherente en fase
    // sobre varias teselas basta aunque la firma RGB falle en esta cámara.
    const fieldProven = this.cardiacModeReading?.proven === true;
    // Veto: PI/CV/periodicidad del escalar se disparan con saltos de AE y flash.
    // Esa evidencia solo vale si el campo ve al menos un indicio de pulso
    // coherente en fase (PROBING/PROVEN); en ABSENT no hay latido que confirmar
    // (priorizar "sin lectura" sobre una lectura falsa).
    const fieldSeesPulse = (this.cardiacModeReading?.evidence ?? 0) >= VITAL_THRESHOLDS.CARDIAC_MODE.PROOF_PROBE;
    const pulseEvidenced = fieldProven || (fieldSeesPulse && piOk && (pulseOk || periodicOk));
    const covOk = this.smoothedCoverage >= Q.STABLE_MIN_COVERAGE * (padLike ? 0.82 : 1);

    if (pulseEvidenced) {
      this.stableNoPulseStreak = 0;
    } else if (this.contactState === 'STABLE_CONTACT' || this.stableNoPulseStreak > 0) {
      this.stableNoPulseStreak++;
    }

    const stable =
      this.stableContactCount >= Q.STABLE_FRAMES_REQ &&
      pulseEvidenced &&
      covOk;

    if (this.contactState === 'STABLE_CONTACT') {
      // REVERSION continua: sin pulso sostenido degrada, aunque la escena
      // siga "roja" (dedo apoyado sin flujo util = medicion invalida).
      this.contactState =
        stable || (covOk && this.stableNoPulseStreak < Q.STABLE_MAX_NO_PULSE_FRAMES)
          ? 'STABLE_CONTACT'
          : 'UNSTABLE_CONTACT';
    } else {
      this.contactState = stable ? 'STABLE_CONTACT' : 'UNSTABLE_CONTACT';
    }
  }

  /** PÃ©rdida de contacto; en modo tolerante evita reset de buffers hasta racha larga. */
  private setNoContact(hardReset: boolean): void {
    const hadConfirmedFinger = this.fingerDetected;
    if (this.fingerDetected) {
      this.contactLosses++;
      log.warn(
        `CORTE CONTACT_LOST #${this.contactLosses}: sello=${(this.lastPlacementEvidence?.seal ?? 0).toFixed(2)} ` +
        `cob=${this.smoothedCoverage.toFixed(2)} rojo=${this.smoothedRed.toFixed(0)} verde=${this.smoothedGreen.toFixed(0)} ` +
        `mov=${Math.max(this.motionScore, this.signalMotionScore).toFixed(2)} racha=${this.instantLostStreak} sinVivo=${this.liveFingerMissStreak}`,
      );
    }
    this.contactState = 'NO_CONTACT';
    this.fingerDetected = false;
    this.fingerConfidenceCount = 0;
    this.stableContactCount = 0;
    this.instantLostStreak = 0;
    this.lastInstantFinger = false;
    this.lastOpticalContactMs = 0;
    this.liveFingerMissStreak = 0;
    this.stableNoPulseStreak = 0;
    resetPlacementEvidence();

    if (hardReset && (hadConfirmedFinger || this.analysisAnchor !== null || this.filteredBuffer.length > 0)) {
      // No reiniciar filtros, cadencia y calibración repetidamente mientras
      // todavía se busca el primer contacto. Sólo hay una historia que borrar
      // después de una adquisición efectiva.
      if (hadConfirmedFinger) {
        this.cardiacMode.reset();
        this.cardiacModeReading = null;
      }
      this.decaySmoothedRgbFast();
      this.resetSignalTrackingBuffers();
      this.roiRedPulseRing.reset();
      this.lastRoiRedCv = 0;
    }
  }

  private decaySmoothedRgbFast(): void {
    const k = 0.55;
    this.smoothedRed *= 1 - k;
    this.smoothedGreen *= 1 - k;
    this.smoothedBlue *= 1 - k;
    this.smoothedCoverage *= 1 - k;
    this.smoothedFingerScore *= 1 - k;
    if (this.smoothedRed < 2) this.smoothedRed = 0;
    if (this.smoothedCoverage < 0.02) this.smoothedCoverage = 0;
  }

  private rawRgbSnapshotFromRoi(roi: ROIMetrics) {
    return {
      red: roi.rawRed,
      green: roi.rawGreen,
      blue: roi.rawBlue,
      coverage: roi.coverageRatio,
      fingerScore: roi.fingerScore,
    };
  }



  private fingerSpatial(roi: ROIMetrics) {
    return {
      coverageRatio: roi.coverageRatio,
      fingerScore: roi.fingerScore,
      fingerTileCount: roi.fingerTileCount,
    };
  }

  private isLiveFingerFrame(roi: ROIMetrics): boolean {
    const raw = this.rawRgbSnapshotFromRoi(roi);
    const smoothed = this.rgbSnapshotFromSmoothed();
    const spatial = this.fingerSpatial(roi);
    const F = VITAL_THRESHOLDS.FINGER;

    if (isOpenFlashWithoutContact(raw)) return false;
    if (isOpenFlashWithoutContact(smoothed) && !this.fingerDetected) return false;
    if (this.cardiacModeReading?.proven === true) return true;

    if (this.fingerDetected) {
      if (passesFingerMaintain(raw, smoothed, spatial, this.lastEnsembleScore)) return true;
      if (
        this.cachedPI >= F.PULSE_HOLD_MIN_PI &&
        raw.red >= F.PULSE_HOLD_MIN_RED &&
        raw.red / Math.max(1, raw.green) >= F.PULSE_HOLD_RG &&
        raw.red / Math.max(1, raw.blue) >= F.PULSE_HOLD_RB &&
        spatial.coverageRatio >= F.PULSE_HOLD_COVERAGE &&
        this.motionScore <= F.PULSE_HOLD_MAX_MOTION
      ) {
        return true;
      }
    }

    return passesLiveFingerContact(raw, smoothed, spatial);
  }

  private rgbSnapshotFromSmoothed() {
    return {
      red: this.smoothedRed,
      green: this.smoothedGreen,
      blue: this.smoothedBlue,
      coverage: this.smoothedCoverage,
      fingerScore: this.smoothedFingerScore,
    };
  }

  private detectFingerInstant(roi: ROIMetrics): boolean {
    const F = VITAL_THRESHOLDS.FINGER;
    const { rawRed, rawGreen, rawBlue, coverageRatio, fingerScore } = roi;

    if (this.smoothedRed === 0) {
      this.smoothedRed = rawRed;
      this.smoothedGreen = rawGreen;
      this.smoothedBlue = rawBlue;
      this.smoothedCoverage = coverageRatio;
      this.smoothedFingerScore = fingerScore;
    } else {
      const a = this.RGB_SMOOTH_ALPHA;
      const ca = this.COVERAGE_SMOOTH_ALPHA;
      this.smoothedRed = this.smoothedRed * (1 - a) + rawRed * a;
      this.smoothedGreen = this.smoothedGreen * (1 - a) + rawGreen * a;
      this.smoothedBlue = this.smoothedBlue * (1 - a) + rawBlue * a;
      this.smoothedCoverage = this.smoothedCoverage * (1 - ca) + coverageRatio * ca;
      this.smoothedFingerScore = this.smoothedFingerScore * (1 - ca) + fingerScore * ca;
    }

    const raw = this.rawRgbSnapshotFromRoi(roi);
    const smoothed = this.rgbSnapshotFromSmoothed();
    const spatial = this.fingerSpatial(roi);

    if (isOpenFlashWithoutContact(raw) || isOpenFlashWithoutContact(smoothed)) return false;
    if (this.motionScore > F.ACQUIRE_MAX_MOTION_SOFT) return false;
    if (raw.red > 254 && raw.green > 254 && raw.blue > 254) return false;

    const placementInstant = classifyFingerPlacement({
      coverageRatio: spatial.coverageRatio,
      roiRedCv: this.lastRoiRedCv,
      perfusionIndex: this.cachedPI,
    });
    // VÃ­a UNIVERSAL por pulsatilidad: un pulso real del rojo confirma dedo aunque
    // la firma de color estricta falle (cÃ¡mara con otro balance de blancos/flash).
    const pulsatileContact = passesPulsatileAcquire(
      raw, smoothed, spatial, this.lastRoiRedCv, this.lastEnsembleScore,
    );

    if (
      !this.fingerDetected &&
      !this.cameraHints.constrained &&
      placementInstant !== 'pad' &&
      // El guard de flicker usa el umbral R/B LAXO de la vÃ­a pulsÃ¡til (no el estricto):
      // asÃ­ no descarta un dedo que pulsa pero con rojo moderado en otra cÃ¡mara.
      isExposureFlickerNotFingerPulse(this.lastRoiRedCv, smoothed, F.PULSATILE_ACQUIRE_RB) &&
      !pulsatileContact &&
      this.lastEnsembleScore < F.ENSEMBLE_FINGER_THRESHOLD * 0.7
    ) {
      return false;
    }

    // Contacto: vÃ­a COLOR (hemoglobina) o vÃ­a PULSATILIDAD (universal).
    // La vÃ­a pulsÃ¡til es prioritaria: un pulso claro + brillo mÃ­nimo = dedo, incluso
    // si la firma de color falla por balance de blancos/presiÃ³n/colocaciÃ³n.
    const fingerByField =
      this.cardiacModeReading?.proven === true &&
      !isOpenFlashWithoutContact(raw);
    const fingerByPulse =
      fingerByField ||
      (pulsatileContact && spatial.coverageRatio >= F.MIN_COVERAGE * 0.5);
    if (this.fingerDetected) {
      // Mismo criterio de mantenimiento que la comprobación live. Adquirir
      // contacto y conservarlo son operaciones distintas; el pulso sigue
      // sujeto a la evidencia espacial, la perfusión y la calidad del cuadro.
      return passesLiveFingerContact(raw, smoothed, spatial) ||
        passesFingerMaintain(raw, smoothed, spatial, this.lastEnsembleScore) || fingerByPulse;
    }
    return (
      passesFingerAcquire(raw, smoothed, spatial, {
        roiRedCv: this.lastRoiRedCv,
        perfusionIndex: this.cachedPI,
      }) || fingerByPulse
    );
  }

  private finishAcquisitionAssist(roi: ROIMetrics, timestamp: number): void {
    const last = this.lastSampledAcquisition;
    if ((!this.acquisitionAssistEnabled && !this.acquisitionTraceEnabled) || this.acquisitionFinished || !last ||
        last.maskedByCamera || last.moving || timestamp - last.timestamp > ACQUISITION_SAMPLE_MS ||
        last.timestamp <= this.acquisitionInterruptedAt) return;

    this.acquisitionFinished = true;
    this.acquisitionSnapshot = {
      ...last, timestamp, verified: true,
      anchor: { x: roi.trackedX, y: roi.trackedY },
      verifiedRegion: acquisitionQuadrant({ x: roi.centroidX, y: roi.centroidY }),
    };
  }

  private signalRoiFromMetrics(roi: ROIMetrics) {
    return { x: roi.roiX, y: roi.roiY, width: roi.roiW, height: roi.roiH };
  }

  private buildFingerDiagnostics(
    roi: ROIMetrics,
    status: MeasurementStatus,
    extras?: {
      message?: string;
      hasPulsatility?: boolean;
      pulsatilityValue?: number;
      placementMode?: FingerPlacementMode;
      placementHint?: string;
    },
  ) {
    const coverageRatio = roi.coverageRatio;
    const field = this.cardiacModeReading;
    const wrongLensDark =
      this.cameraHints.torchReliable &&
      roi.sealRatio < VITAL_THRESHOLDS.PRESSURE.COVER_MIN &&
      roi.fullDarkRatio > 0.78;
    return {
      continuity: { epoch: this.analysisEpoch, valid: this.analysisValid && status !== 'NO_FINGER' &&
        status !== 'NO_VALID_SIGNAL' && status !== 'SATURATED' && status !== 'UNDEREXPOSED' && status !== 'LOW_FPS', reason: this.analysisReason,
        overlap: roi.spatialObservation.overlapRatio, agreement: roi.spatialObservation.regionAgreement,
        registration: roi.spatialObservation.registration,
        transferMargin: roi.spatialObservation.transfer?.margin,
        transferActive: this.analysisReason === 'SPATIAL_TRANSFER',
        opticalSource: this.analysisReason === 'SPATIAL_TRANSFER'
          ? `region:${roi.spatialObservation.transfer?.groupId ?? 'unknown'}` : 'global',
        model: roi.spatialObservation.continuityModel,
        cuts: { segmentBreaks: this.segmentBreaks, contactLosses: this.contactLosses, lastCause: this.lastCutCause } },
      placementEvidence: this.lastPlacementEvidence ?? undefined,
      cardiacMode: field
        ? {
            state: field.state,
            proven: field.proven,
            evidence: field.evidence,
            pulse: field.pulse,
            pulseScaled: field.pulseScaled,
            phaseCoherence: field.phaseCoherence,
            amplitudeCoherence: field.amplitudeCoherence,
            chromaCoherence: field.chromaCoherence,
            timeCoherence: field.timeCoherence,
            purity: field.purity,
            tissueContrast: field.tissueContrast,
            artifactRejection: field.artifactRejection,
            rateHz: field.rateHz,
            amplitude: field.amplitude,
            snr: field.snr,
            activeTiles: field.activeTiles,
            tissueFraction: field.tissueFraction,
            registrationQuality: field.registrationQuality,
            motionCoherence: field.motionCoherence,
            pressureCoherence: field.pressureCoherence,
            flickerRatio: field.flickerRatio,
            phaseGradient: field.phaseGradient,
            reason: field.reason,
            settling: field.settling,
            sustainedMs: field.sustainedMs,
            guidance: field.guidance,
            tileWeights: field.tileWeights,
          }
        : undefined,
      message:
        extras?.message ??
        `BUSCANDO DEDO · cobertura ${(coverageRatio * 100).toFixed(0)}%`,
      hasPulsatility: extras?.hasPulsatility ?? false,
      pulsatilityValue: extras?.pulsatilityValue ?? 0,
      coverageRatio,
      sealRatio: roi.sealRatio,
      perfusedFraction: roi.perfusedFraction,
      photometry: {
        sealRatio: roi.sealRatio,
        tissueRed: roi.tissueRed,
        clippedRatio: roi.clippedRatio,
      },
      previewOptics: {
        quadrantSeal: roi.quadrantSeal,
        meanLuma: roi.meanLuma,
        darkRatio: roi.fullDarkRatio,
        torchReliable: this.cameraHints.torchReliable,
        wrongLensDark,
      },
      placementMode: extras?.placementMode,
      placementHint: extras?.placementHint,
      status,
      acquisitionStage: this.acquisitionState.stage,
      acquisitionConfidence: this.acquisitionState.confidence,
      acquisitionProgress: this.acquisitionState.progress,
    };
  }

  private updateSampleRate(timestamp: number): void {
    this.cadence.observe(timestamp);
    if (this.cadence.intervalCount < 8) return;

    // Median FPS drifts slowly â€” recompute every 10 frames.
    if (this.frameCount % 10 !== 0) return;

    const estimatedFps = clamp(this.cadence.sampleRateHz, CAPTURE_TIMING_DEFAULTS.minSampleRateHz, CAPTURE_TIMING_DEFAULTS.maxSampleRateHz);

    if (Math.abs(estimatedFps - this.estimatedSampleRate) > 2) {
      this.estimatedSampleRate = estimatedFps;
      this.bandpassFilter.setSampleRate(this.estimatedSampleRate);
      this.referenceBandpass.setSampleRate(this.estimatedSampleRate);
      this.sourceRanker.setSampleRate(this.estimatedSampleRate);
      this.motionCanceller.setSampleRate(this.estimatedSampleRate);
      this.morphBandpassFilter.setSampleRate(this.estimatedSampleRate);
      this.signalSplitter.setSampleRate(this.estimatedSampleRate);
    }
  }

  private extractROI(imageData: ImageData, timestamp: number, allowTransfer: boolean, sampleAcquisitionOptics: boolean): ROIMetrics {
    const frame = this.pixelRoi.processFrame(imageData, this.pixelStride, timestamp, allowTransfer, sampleAcquisitionOptics);
    return {
      spatialObservation: frame.spatialObservation,
      acquisitionOptics: frame.acquisitionOptics,
      trackedX: frame.trackedX,
      trackedY: frame.trackedY,
      rawRed: frame.rawRed,
      rawGreen: frame.rawGreen,
      rawBlue: frame.rawBlue,
      coverageRatio: frame.coverageRatio,
      fingerScore: frame.fingerScore,
      fingerTileCount: frame.fingerRegionCount,
      sealRatio: frame.tissueRatio,
      perfusedFraction: frame.perfusionRatio,
      tissueRed: frame.tissueRed,
      clippedRatio: frame.excludedSaturated / Math.max(1, frame.sampledPixels),
      darkRatio: frame.excludedUnderexposed / Math.max(1, frame.sampledPixels),
      quadrantSeal: frame.quadrantSeal,
      meanLuma: frame.meanLuma,
      fullDarkRatio: frame.fullDarkRatio,
      roiX: frame.roiX,
      roiY: frame.roiY,
      roiW: frame.roiW,
      roiH: frame.roiH,
      centroidMotion: frame.centroidMotion,
      centroidX: frame.centroidX,
      centroidY: frame.centroidY,
      placementCentroidX: frame.placementCentroidX,
      placementCentroidY: frame.placementCentroidY,
      maskCorrelation: frame.maskCorrelation,
      displacementPenalty: frame.displacementPenalty,
    };
  }

  /**
   * Registro de cortes: cada interrupción de la señal deja su causa medida en
   * el log y en los diagnósticos, para poder leer en una medición real qué la
   * provocó (no es una puerta: no cambia ninguna decisión).
   */
  private noteCut(cause: string, durationMs: number): void {
    if (this.contactState === 'NO_CONTACT') return;
    this.segmentBreaks++;
    this.lastCutCause = cause;
    log.warn(
      `CORTE ${cause} #${this.segmentBreaks}: ${durationMs.toFixed(0)}ms estado=${this.contactState} ` +
      `mov=${Math.max(this.motionScore, this.signalMotionScore).toFixed(2)} cob=${this.smoothedCoverage.toFixed(2)}`,
    );
  }

  /** Segmento nuevo sin borrar evidencia óptica ni volver a exigir centrado. */
  private beginAnalysisEpoch(): void {
    this.analysisEpoch++;
    this.lastAcceptedGlobalPulseMs = null;
    this.analysisAnchor = null;
    this.hasLastRawPulse = false;
    this.lastRawPulseValue = 0;
    this.hasLastRawMorph = false;
    this.lastRawMorphValue = 0;
    this.rawBuffer.reset(); this.filteredBuffer.reset();
    this.filteredTimestampBuffer.reset();
    this.referenceFilteredBuffer.reset(); this.referenceBandpass.reset();
    this.hasLastRawReference = false; this.lastRawReferenceValue = 0;
    this.sourceRanker.breakSegment();
    this.motionCanceller.breakSegment();
    this.redBuffer.reset(); this.greenBuffer.reset(); this.blueBuffer.reset();
    this.colorPathSuspended = false;
    this.transferSinceMs = null;
    this.bandpassFilter.reset(); this.morphBandpassFilter.reset(); this.signalSplitter.reset();
    resetPulseAgc(this.pulseAgcState);
    this.cachedPI = 0; this.cachedPeriodicity = 0; this.periodicityEma = 0;
    this.cachedSqi = 0; this.displaySqiEma = 0;
    this.redAC = 0; this.greenAC = 0; this.blueAC = 0;
    this.redDC = 0; this.greenDC = 0; this.blueDC = 0;
    Object.assign(this.acquisitionState, createAcquisitionState());
  }

  private calculateACDCPrecise(): void {
    const windowSize = Math.min(this.ACDC_WINDOW, this.redBuffer.length);
    if (windowSize < 36) return;

    // Copia zero-alloc de la cola de cada canal a scratch reutilizable (mismo
    // patrÃ³n que calculatePeriodicity). Antes se asignaban 3 number[] por llamada
    // (~15 Hz con dedo) vÃ­a tail() â†’ GC churn que provoca jitter/frames perdidos.
    const redW = this.acdcRedScratch;
    const greenW = this.acdcGreenScratch;
    const blueW = this.acdcBlueScratch;
    this.redBuffer.copyTailInto(redW, windowSize);
    this.greenBuffer.copyTailInto(greenW, windowSize);
    this.blueBuffer.copyTailInto(blueW, windowSize);

    // DC = media de la ventana. Suma en el MISMO orden (oldestâ†’newest) que el
    // tail()+reduce previo â†’ resultado numÃ©ricamente idÃ©ntico, sin alocar.
    let rSum = 0, gSum = 0, bSum = 0;
    for (let i = 0; i < windowSize; i++) {
      rSum += redW[i];
      gSum += greenW[i];
      bSum += blueW[i];
    }
    this.redDC = rSum / windowSize;
    this.greenDC = gSum / windowSize;
    this.blueDC = bSum / windowSize;

    if (this.redDC < 5 || this.greenDC < 5) return;

    const sortedScratch = this.sortedScratch;
    // `n` se pasa explÃ­cito: el scratch mide ACDC_WINDOW, no windowSize. Usar
    // window.length leerÃ­a datos viejos del resto del buffer.
    const computeAC = (window: Float32Array, n: number, dc: number): number => {
      let sumSq = 0;
      for (let i = 0; i < n; i++) {
        const d = window[i] - dc;
        sumSq += d * d;
        sortedScratch[i] = window[i];
      }
      const rms = Math.sqrt(sumSq / n);
      // In-place sort sobre la porciÃ³n usada del scratch (sin alocar).
      const view = sortedScratch.subarray(0, n);
      view.sort();
      const p5 = view[Math.floor(n * 0.05)] ?? 0;
      const p95 = view[Math.floor(n * 0.95)] ?? 0;
      const p2p = p95 - p5;
      return (rms * Math.sqrt(2) + p2p * 0.5) / 2;
    };

    this.redAC = computeAC(redW, windowSize, this.redDC);
    this.greenAC = computeAC(greenW, windowSize, this.greenDC);
    this.blueAC = computeAC(blueW, windowSize, this.blueDC);

    const redPI = this.redAC / this.redDC;
    const greenPI = this.greenAC / this.greenDC;

    if (redPI < 0.0001) this.redAC = 0;
    if (greenPI < 0.0001) this.greenAC = 0;
  }

  /**
   * Calcula la periodicidad de la seÃ±al mediante autocorrelaciÃ³n simplificada.
   * Un valor cercano a 1 indica una seÃ±al rÃ­tmica (pulso cardÃ­aco).
   * ZERO-ALLOCATION: Usa copyTailInto para evitar alocar number[] en cada frame.
   */
  private calculatePeriodicity(): number {
    const nReq = 90;
    if (this.filteredBuffer.length < nReq) return 0;
    
    // Usamos sortedScratch como buffer temporal para no alocar
    const n = this.filteredBuffer.copyTailInto(this.periodicityScratch, nReq);
    const data = this.periodicityScratch;
    
    // AutocorrelaciÃ³n: lags escalados por sample rate real (36-180 bpm @30fps)
    const sr = clamp(this.estimatedSampleRate, 10, 60);
    const minLag = Math.max(5, Math.round((sr * 60) / 180));
    const maxLag = Math.min(n - 8, Math.round((sr * 60) / 36));
    let maxCorr = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let dot = 0;
      let magA = 0;
      let magB = 0;
      for (let i = 0; i < n - lag; i++) {
        dot += data[i] * data[i + lag];
        magA += data[i] * data[i];
        magB += data[i + lag] * data[i + lag];
      }
      if (magA > 0 && magB > 0) {
        const corr = dot / Math.sqrt(magA * magB);
        if (corr > maxCorr) maxCorr = corr;
      }
    }
    return maxCorr;
  }

  private calculateCardiacPerfusion(timestamp: number): number {
    const values = this.perfusionValueScratch;
    const times = this.perfusionTimeScratch;
    const length = this.referenceFilteredBuffer.copyTailInto(values, this.referenceFilteredBuffer.length);
    this.filteredTimestampBuffer.copyTailInto(times, length);
    const cutoff = timestamp - OPTICAL_ANALYSIS_DEFAULTS.perfusionWindowMs;
    let first = length - 1;
    while (first > 0 && times[first - 1] >= cutoff) first--;
    const count = length - first;
    if (count < 3 || timestamp - times[first] < OPTICAL_ANALYSIS_DEFAULTS.minObservedPerfusionMs) return 0;
    let sum = 0, squareSum = 0;
    for (let i = first; i < length; i++) {
      sum += values[i]; squareSum += values[i] * values[i];
    }
    const variance = Math.max(0, squareSum / count - (sum / count) ** 2);
    // Small-signal log absorption ≈ AC/DC. This is an optical amplitude
    // proxy on camera bytes, not an absolute or clinically calibrated PI.
    return Math.sqrt(2 * variance) / OPTICAL_ANALYSIS_DEFAULTS.amplitudeGain;
  }

  private resetSignalTrackingBuffers(): void {
    this.lastAcceptedGlobalPulseMs = null;
    this.analysisAnchor = null;
    this.hasLastRawPulse = false;
    this.lastRawPulseValue = 0;
    this.hasLastRawMorph = false;
    this.lastRawMorphValue = 0;
    this.invalidOpticalSinceMs = 0;
    this.invalidOpticalEpochClosed = false;
    this.colorPathSuspended = false;
    this.transferSinceMs = null;
    this.rawBuffer.reset();
    this.filteredBuffer.reset();
    this.filteredTimestampBuffer.reset();
    this.referenceFilteredBuffer.reset();
    this.referenceBandpass.reset();
    this.hasLastRawReference = false;
    this.lastRawReferenceValue = 0;
    this.sourceRanker.reset();
    this.motionCanceller.reset();
    this.redBuffer.reset();
    this.greenBuffer.reset();
    this.blueBuffer.reset();
    this.redDC = 0; this.redAC = 0;
    this.greenDC = 0; this.greenAC = 0;
    this.blueDC = 0; this.blueAC = 0;
    this.bandpassFilter.reset();
    this.morphBandpassFilter.reset();
    this.signalSplitter.reset();
    this.lastKnownBpm = 0;
    resetPulseAgc(this.pulseAgcState);
    this.roiRedPulseRing.reset();
    this.lastRoiRedCv = 0;
    this.signalMotionScore = 0;
    this.lastRawRedForMotion = 0;
    this.placementMode = 'hybrid';
    this.placementStreak = { mode: 'hybrid', count: 0 };
    // Resetear contadores y caches para que el WARMUP gate (frameCount < 28)
    // se reactive y los caches no arrastren estado sucio de la sesion anterior.
    this.frameCount = 0;
    this.cachedSqi = 0;
    this.cachedPI = 0;
    this.cachedPeriodicity = 0;
    this.periodicityEma = 0;
    this.displaySqiEma = 0;
    this.signalQuality = 0;
    this.motionScore = 0;
    this.frameImuAvailable = false;
    this.postMotionRecoveryUntilMs = 0;
    this.cadence.breakSegment();
    this.lastLogTime = 0;
    this.underexposureEma = 0;
    this.consecutiveNoContactFrames = 0;
    this.periodicitySkip = 0;
    this.fingerConfidenceCount = 0;
    this.smoothedRed = 0;
    this.smoothedGreen = 0;
    this.smoothedBlue = 0;
    this.smoothedCoverage = 0;
    this.smoothedFingerScore = 0;
    this.liveFingerMissStreak = 0;
    this.lastEnsembleScore = 0;
    this.lastRoiRedCv = 0;
    Object.assign(this.diagStatusState, createDiagnosticStatusState());
    resetZlo();
  }

  reset(): void {
    this.resetAcquisitionAssist();
    this.segmentBreaks = 0;
    this.contactLosses = 0;
    this.lastCutCause = 'NONE';
    this.pixelRoi.reset();
    this.cardiacMode.reset();
    this.cardiacModeReading = null;
    this.pulseFieldBlend = 0;
    this.pulseFieldBlendTs = 0;
    resetPlacementEvidence();
    this.lastPlacementEvidence = null;
    this.resetSignalTrackingBuffers();
    this.lastAcquisitionTimestampMs = 0;
    this.lastCameraRevision = null;
    this.lastStreamGeneration = 0;
    this.lastSpatialEpoch = null;
    this.analysisValid = false;
    this.analysisReason = 'INITIALIZING';
    this.epochBegunAtMs = 0;
    this.stableNoPulseStreak = 0;
    this.cadence.reset();
    this.estimatedSampleRate = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE;
    this.fingerDetected = false;
    this.contactState = 'NO_CONTACT';
    this.fingerLostCount = 0;
    this.stableContactCount = 0;
    this.instantLostStreak = 0;
    this.lastInstantFinger = false;
    this.lastOpticalContactMs = 0;
    this.resetMotionAcquisition();
    this.bandpassFilter.setSampleRate(this.estimatedSampleRate);
    this.referenceBandpass.setSampleRate(this.estimatedSampleRate);
    this.sourceRanker.setSampleRate(this.estimatedSampleRate);
    this.motionCanceller.setSampleRate(this.estimatedSampleRate);
    this.morphBandpassFilter.setSampleRate(this.estimatedSampleRate);
    Object.assign(this.acquisitionState, createAcquisitionState());
  }

  /**
   * Score de micro-movimiento del dedo derivado de la SEÃ‘AL (no del IMU).
   * Un escalÃ³n brusco del DC del rojo crudo entre frames = el dedo se moviÃ³/
   * deslizÃ³ sobre el lente. El pulso es lento (<1% del DC por frame), asÃ­ que un
   * salto grande del DC delata movimiento. EMA lenta â†’ solo el movimiento
   * sostenido eleva el score; un Ãºnico frame no alcanza el umbral de supresiÃ³n.
   */
  private updateSignalMotion(rawRed: number, centroidMotion = 0): void {
    if (this.lastRawRedForMotion === 0) {
      this.lastRawRedForMotion = rawRed;
      return;
    }
    const Q = VITAL_THRESHOLDS.QUALITY;
    const dcRef = this.redDC > 1 ? this.redDC : rawRed;
    const jumpFrac = Math.abs(rawRed - this.lastRawRedForMotion) / Math.max(1, dcRef);
    this.lastRawRedForMotion = rawRed;
    const inst = clamp((jumpFrac - Q.MOTION_DC_JUMP_DEADZONE) / Q.MOTION_DC_JUMP_SCALE, 0, 1);
    const combinedInst = Math.max(inst, centroidMotion);
    this.signalMotionScore =
      this.signalMotionScore * (1 - Q.MOTION_SIGNAL_EMA_ALPHA) + combinedInst * Q.MOTION_SIGNAL_EMA_ALPHA;
  }

  private resetMotionAcquisition(): void {
    this.accelRespSamples = [];
    this.gravityEmaInit = false;
    this.motionTimeOriginMs = null;
    this.lastMotionTimestampMs = 0;
    this.lastAccelRespComputeMs = 0;
    this.accelRespEstimate = null;
    this.lastAcceleration = { x: 0, y: 0, z: 0 };
    this.motionHistory.length = 0;
    this.motionEma = 0;
    this.motionScore = 0;
  }

  /** Ingesta tipada: el Worker no convierte su hora de recepción en adquisición. */
  ingestMotionSample(observation: MotionObservation): void {
    const cfg = IMU_RESPIRATION_DEFAULTS;
    const acc = observation.accelerationIncludingGravity;
    if (
      observation.clockDomain !== 'page-performance' ||
      !Number.isFinite(observation.timeOriginMs) || observation.timeOriginMs <= 0 ||
      !Number.isFinite(observation.timestampMs) ||
      !acc || acc.x === null || acc.y === null || acc.z === null ||
      !Number.isFinite(acc.x) || !Number.isFinite(acc.y) || !Number.isFinite(acc.z)
    ) {
      this.resetMotionAcquisition();
      return;
    }

    // Algunos navegadores antiguos expresan Event.timeStamp en milisegundos Unix.
    // Ambas formas se normalizan al reloj de la página que también usa la cámara.
    const timestampMs = observation.timestampMs >= observation.timeOriginMs
      ? observation.timestampMs - observation.timeOriginMs
      : observation.timestampMs;
    if (!(timestampMs > 0)) {
      this.resetMotionAcquisition();
      return;
    }
    const recent = this.accelRespSamples.slice(-cfg.cadenceWindowSamples);
    const intervals = recent.slice(1).map((sample, i) => sample.timestampMs - recent[i].timestampMs);
    intervals.sort((a, b) => a - b);
    const middle = Math.floor(intervals.length / 2);
    const typicalIntervalMs = intervals.length % 2 === 0
      ? (intervals[middle - 1] + intervals[middle]) / 2
      : intervals[middle];
    const maxContinuousGapMs = intervals.length >= 3
      ? Math.min(cfg.maxGapMs, typicalIntervalMs * cfg.maxGapMultiple)
      : cfg.maxGapMs;
    if (
      this.motionTimeOriginMs !== observation.timeOriginMs ||
      timestampMs < this.lastMotionTimestampMs ||
      timestampMs - this.lastMotionTimestampMs > maxContinuousGapMs
    ) this.resetMotionAcquisition();
    if (timestampMs === this.lastMotionTimestampMs) return;

    const hadSample = this.lastMotionTimestampMs > 0;
    const deltaMs = hadSample ? timestampMs - this.lastMotionTimestampMs : 0;
    this.motionTimeOriginMs = observation.timeOriginMs;
    this.lastMotionTimestampMs = timestampMs;
    const ax = acc.x;
    const ay = acc.y;
    const az = acc.z;
    const dx = hadSample ? ax - this.lastAcceleration.x : 0;
    const dy = hadSample ? ay - this.lastAcceleration.y : 0;
    const dz = hadSample ? az - this.lastAcceleration.z : 0;
    this.lastAcceleration = { x: ax, y: ay, z: az };

    if (!this.gravityEmaInit) {
      this.gravityEma = { x: ax, y: ay, z: az };
      this.gravityEmaInit = true;
    } else {
      // Misma constante de tiempo aunque cambie la frecuencia real del sensor.
      const alpha = 1 - Math.exp(-deltaMs / cfg.gravityTimeConstantMs);
      this.gravityEma.x += alpha * (ax - this.gravityEma.x);
      this.gravityEma.y += alpha * (ay - this.gravityEma.y);
      this.gravityEma.z += alpha * (az - this.gravityEma.z);
    }
    // Use platform gravity compensation for adaptive artifact references when
    // available and causal; preserve the original raw-accelerometer respiratory estimator.
    const nativeLinear=observation.linearAcceleration;
    const nativeGravity=observation.gravityVector;
    const coherent=!!nativeLinear&&!!nativeGravity&&[nativeLinear.x,nativeLinear.y,nativeLinear.z,nativeGravity.x,nativeGravity.y,nativeGravity.z].every(Number.isFinite)
      && Math.hypot(nativeGravity.x,nativeGravity.y,nativeGravity.z)>7
      && Math.hypot(nativeGravity.x,nativeGravity.y,nativeGravity.z)<12
      && Math.hypot(ax-nativeGravity.x-nativeLinear.x,ay-nativeGravity.y-nativeLinear.y,az-nativeGravity.z-nativeLinear.z)<1.5;
    const linearX = coherent ? nativeLinear!.x : ax - this.gravityEma.x;
    const linearY = coherent ? nativeLinear!.y : ay - this.gravityEma.y;
    const linearZ = coherent ? nativeLinear!.z : az - this.gravityEma.z;
    const gMag = Math.hypot(this.gravityEma.x, this.gravityEma.y, this.gravityEma.z) || 1;
    const vertAccel =
      ((ax - this.gravityEma.x) * this.gravityEma.x +
        (ay - this.gravityEma.y) * this.gravityEma.y +
        (az - this.gravityEma.z) * this.gravityEma.z) / gMag;
    this.accelRespSamples.push({ value: vertAccel, timestampMs });
    let pruneCount = Math.max(0, this.accelRespSamples.length - cfg.maxSamples);
    while (
      pruneCount < this.accelRespSamples.length &&
      timestampMs - this.accelRespSamples[pruneCount].timestampMs > cfg.windowMs
    ) pruneCount++;
    if (pruneCount > 0) this.accelRespSamples.splice(0, pruneCount);

    const accelRMS = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const rot = observation.rotationRate;
    let gyroRMS = 0;
    if (
      rot && rot.alpha !== null && rot.beta !== null && rot.gamma !== null &&
      Number.isFinite(rot.alpha) && Number.isFinite(rot.beta) && Number.isFinite(rot.gamma)
    ) {
      gyroRMS = Math.sqrt(rot.alpha ** 2 + rot.beta ** 2 + rot.gamma ** 2) / 120;
    }
    const rawScore = multisensorMotionScore(accelRMS * 0.5 + gyroRMS * 0.3, observation.acousticContext);
    this.motionEma = this.motionEma * 0.85 + rawScore * 0.15;
    this.motionHistory.push({ timestampMs, x: linearX, y: linearY, z: linearZ, score: this.motionEma });
    if (this.motionHistory.length > 64) this.motionHistory.shift();
  }

  private selectMotionForFrame(timestampMs: number) {
    for (let i = this.motionHistory.length - 1; i >= 0; i--) {
      const sample = this.motionHistory[i]!;
      if (sample.timestampMs > timestampMs) continue;
      return timestampMs - sample.timestampMs <= MOTION_CANCELLER.maxImuAgeMs ? sample : null;
    }
    return null;
  }

  private handleMotionEvent = (event: DeviceMotionEvent) => {
    this.ingestMotionSample({
      timestampMs: event.timeStamp,
      timeOriginMs: performance.timeOrigin,
      clockDomain: 'page-performance',
      accelerationIncludingGravity: event.accelerationIncludingGravity,
      rotationRate: event.rotationRate,
    });
  };

  /** Lectura acotada a una ventana fresca en el mismo reloj que los frames. */
  getAccelRespirationEstimate(nowMs: number): { rpm: number; quality: number } | null {
    const cfg = IMU_RESPIRATION_DEFAULTS;
    // Un frame de otra época no puede reutilizar evidencia calculada en su futuro.
    if (nowMs < this.lastAccelRespComputeMs) {
      this.resetMotionAcquisition();
      return null;
    }
    const latest = this.accelRespSamples[this.accelRespSamples.length - 1];
    if (
      !latest || !Number.isFinite(nowMs) ||
      nowMs - latest.timestampMs > cfg.maxAgeMs ||
      latest.timestampMs - nowMs > cfg.maxAgeMs
    ) {
      this.resetMotionAcquisition();
      return null;
    }
    if (nowMs - this.lastAccelRespComputeMs < cfg.computeIntervalMs) {
      return this.accelRespEstimate;
    }
    this.lastAccelRespComputeMs = nowMs;
    // No usar muestras posteriores a la ventana de cámara que solicita el resultado.
    const samples = this.accelRespSamples.filter((sample) => sample.timestampMs <= nowMs);
    if (
      samples.length < 2 ||
      samples[samples.length - 1].timestampMs - samples[0].timestampMs < cfg.minWindowMs
    ) {
      this.accelRespEstimate = null;
      return null;
    }
    const uniform = resampleTimedSignal(samples, {
      // No decimar: la frecuencia observada preserva el ancho de banda adquirido.
      targetRateHz: cfg.maxSampleRateHz,
      minRateHz: cfg.minSampleRateHz,
      maxRateHz: cfg.maxSampleRateHz,
      maxGapMultiple: cfg.maxGapMultiple,
      maxJitterRatio: cfg.maxJitterRatio,
    });
    if (!uniform) {
      this.accelRespEstimate = null;
      return null;
    }
    const { freqHz, quality } = bandLimitedDominantFreq(
      uniform.samples,
      uniform.sampleRateHz,
      RESPIRATION_DEFAULTS.minRpm / 60,
      RESPIRATION_DEFAULTS.maxRpm / 60,
    );
    const rpm = freqHz * 60;
    this.accelRespEstimate =
      quality >= RESP_SMART_FUSION.MIN_MODALITY_QUALITY &&
      rpm >= RESPIRATION_DEFAULTS.minRpm && rpm <= RESPIRATION_DEFAULTS.maxRpm
        ? { rpm, quality }
        : null;
    return this.accelRespEstimate;
  }

  private startMotionListener(): void {
    if (this.motionListenerActive) return;
    // No-op in Web Worker: motion arrives via postMessage
    if (typeof window === 'undefined') return;
    try {
      if (typeof DeviceMotionEvent !== 'undefined') {
        const dme = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
        if (typeof dme.requestPermission === 'function') {
          dme.requestPermission()
            .then((state: string) => {
              if (state === 'granted') {
                window.addEventListener('devicemotion', this.handleMotionEvent, { passive: true });
                this.motionListenerActive = true;
              }
            })
            .catch(() => { log.warn('DeviceMotion permission denied'); });
        } else {
          window.addEventListener('devicemotion', this.handleMotionEvent, { passive: true });
          this.motionListenerActive = true;
        }
      }
    } catch { log.debug('DeviceMotion not supported on this device'); }
  }

  private stopMotionListener(): void {
    if (this.motionListenerActive && typeof window !== 'undefined') {
      window.removeEventListener('devicemotion', this.handleMotionEvent);
    }
    this.motionListenerActive = false;
    this.resetMotionAcquisition();
  }

  // clamp() importado desde utils/math.ts

  /**
   * Backpressure: si el fps real cae por debajo de 20 durante > 3s, sube el
   * stride espacial a 4 (â‰ˆ1.78Ã— mÃ¡s rÃ¡pido el bucle de pÃ­xeles). Cuando el fps
   * vuelve a >= 25 sostenido > 3s, restaura stride 3. No toca el resto del
   * pipeline ni la frecuencia temporal de muestreo.
   */
  private maybeAdaptBackpressure(nowMs: number): void {
    if (nowMs - this.lastBackpressureCheck < this.BACKPRESSURE_CHECK_MS) return;
    this.lastBackpressureCheck = nowMs;
    const cfg = this.backpressureConfig;

    // Stride forzado (modo manual / test) â€” bypass total.
    if (typeof cfg.forceStride === 'number') {
      if (this.pixelStride !== cfg.forceStride) {
        this.pixelStride = cfg.forceStride;
        log.info(`Backpressure FORCED stride=${this.pixelStride}`);
      }
      this.lowFpsSinceMs = 0; this.highFpsSinceMs = 0;
      return;
    }

    // AdaptaciÃ³n deshabilitada â†’ vuelve a baseline (3) y no toca mÃ¡s.
    if (!cfg.enabled) {
      if (this.pixelStride !== 3) {
        this.pixelStride = 3;
        log.info('Backpressure DISABLED â€” stride reset to 3');
      }
      this.lowFpsSinceMs = 0; this.highFpsSinceMs = 0;
      return;
    }

    // Caudal real que llega al DSP: incluye los cuadros descartados por contrapresión.
    const fps = this.cadence.fps;
    if (fps <= 0) return;
    const dropRatio = this.cadence.dropRatio;

    if (fps < cfg.lowFpsThreshold && dropRatio >= BACKPRESSURE_MIN_DROP_RATIO) {
      this.highFpsSinceMs = 0;
      if (this.lowFpsSinceMs === 0) this.lowFpsSinceMs = nowMs;
      else if (this.pixelStride < cfg.maxStride && nowMs - this.lowFpsSinceMs >= cfg.sustainMs) {
        this.pixelStride = Math.min(cfg.maxStride, this.pixelStride + 1);
        this.lowFpsSinceMs = nowMs;
        log.warn(`Backpressure ON â€” fps=${fps.toFixed(1)} stride=${this.pixelStride}`);
      }
    } else if (fps >= cfg.highFpsThreshold || dropRatio <= BACKPRESSURE_CLEAR_DROP_RATIO) {
      this.lowFpsSinceMs = 0;
      if (this.highFpsSinceMs === 0) this.highFpsSinceMs = nowMs;
      else if (this.pixelStride > 3 && nowMs - this.highFpsSinceMs >= cfg.sustainMs &&
        this.contactState === 'NO_CONTACT' && !this.fingerDetected) {
        // Restaurar densidad reconstruye el ROI y rompe el segmento. No hacerlo
        // durante una medición; esperar a la próxima colocación.
        this.pixelStride = Math.max(3, this.pixelStride - 1);
        this.highFpsSinceMs = nowMs;
        log.info(`Backpressure OFF â€” fps=${fps.toFixed(1)} stride=${this.pixelStride}`);
      }
    } else {
      this.lowFpsSinceMs = 0;
      this.highFpsSinceMs = 0;
    }
  }

  getRGBStats() {
    // Durante un relevo regional no se publica ninguna estadística cromática,
    // aunque la historia global se conserve para retomar sin hueco.
    if (this.transferSinceMs !== null) {
      return { redAC: 0, redDC: 0, greenAC: 0, greenDC: 0, blueAC: 0, blueDC: 0, rgRatio: 0, ratioOfRatios: 0 };
    }
    return {
      redAC: this.redAC, redDC: this.redDC,
      greenAC: this.greenAC, greenDC: this.greenDC,
      blueAC: this.blueAC, blueDC: this.blueDC,
      rgRatio: this.greenDC > 0 ? this.redDC / this.greenDC : 0,
      ratioOfRatios: this.greenDC > 0 && this.greenAC > 0 && this.redDC > 0
        ? (this.redAC / this.redDC) / (this.greenAC / this.greenDC)
        : 0,
    };
  }

  /** Estado actual del backpressure adaptativo (para telemetrÃ­a). */
  getBackpressureState() {
    return {
      pixelStride: this.pixelStride,
      estimatedSampleRate: this.estimatedSampleRate,
      activeSource: `SPATIAL_${this.sourceRanker.active}`,
      config: { ...this.backpressureConfig },
    };
  }

  /** Aplica una nueva configuraciÃ³n de backpressure (saneada). */
  setBackpressureConfig(partial: Partial<BackpressureConfig>): BackpressureConfig {
    this.backpressureConfig = sanitizeBackpressureConfig({ ...this.backpressureConfig, ...partial });
    // Forzar re-evaluaciÃ³n inmediata
    this.lastBackpressureCheck = 0;
    this.maybeAdaptBackpressure(getMonotonicNow());
    return { ...this.backpressureConfig };
  }

  getBackpressureConfig(): BackpressureConfig {
    return { ...this.backpressureConfig };
  }
}

