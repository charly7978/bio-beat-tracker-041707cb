import { ArrhythmiaProcessor } from './arrhythmia-processor';
import { BloodPressureProcessor } from './BloodPressureProcessor';
import { SpO2Calculator, type RGBData } from './SpO2Calculator';
export type { RGBData };
import { DisplayHold } from './DisplayHold';

import { createLogger } from '../../utils/logger';
import { isPhysiologicalRR } from '../../utils/physio';
import { getMonotonicNow } from '../../utils/time';
import { VitalMeasurement, MeasurementStatus, SignalQualityMetrics } from '../../types/measurements';
import { CalibrationManager } from './CalibrationManager';
import { SignalQualityIndex } from '../signal-quality/SignalQualityIndex';
import { VITAL_THRESHOLDS } from '../../config/vitalThresholds';
import { RESPIRATION_DEFAULTS } from '../../config/signalProcessing';
import { RingF32 } from '../../utils/RingBuffer';
import { clamp } from '../../utils/math';
import { estimateRespiratorySmartFusion } from '../../lib/vitals/respiratorySmartFusion';
import type { FingerPlacementMode } from '../../types/signal';
import { resampleTimedSignal, type TimedSignalSample } from '../../lib/signal/timedSamples';
import {
  DEFAULT_OPTICAL_ENVIRONMENT,
  normalizeOpticalEnvironment,
  type OpticalEnvironment,
} from '../../lib/vitals/opticalCalibrationModel';

const log = createLogger('VitalSignsProcessor');

export interface VitalSignsDetailedResult {
  heartRate: VitalMeasurement<number>;
  spo2: VitalMeasurement<number>;
  bloodPressure: VitalMeasurement<{ systolic: number; diastolic: number }>;
  respiration: VitalMeasurement<number>;
  arrhythmia: VitalMeasurement<{ count: number; status: string; score?: number }>;
  signalQuality: number;
  isCalibrating: boolean;
  calibrationProgress: number;
}

export interface VitalSignsResult extends VitalSignsDetailedResult {
  lastArrhythmiaData?: {
    timestamp: number;
    rmssd: number;
    rrVariation: number;
  } | null;
}

interface RRData {
  intervals: number[];
  lastPeakTime: number | null;
  timestampNow?: number;
}

/**
 * PROCESADOR DE SIGNOS VITALES - SIN CLAMPS
 *
 * CAMBIOS PRINCIPALES:
 * 1. SpO2 ratio-of-ratios (Beer–Lambert aprox.) + suavizado; la UI muestra estimación cuando SQI+PI son válidos aunque no haya perfil de oxímetro en `CalibrationManager`.
 * 2. Presión arterial PWA morfológica; misma política: estimación visible sin tensiómetro de referencia, con estado `REQUIRES_CALIBRATION` y menor confianza.
 * 3. `processSignal` acepta PI del PPG para no desalinear `isClinicallyValid` respecto al canal RGB usado solo en SpO2.
 *
 * Referencias:
 * - Ratio-of-Ratios: Webster 1997, Tremper 1989
 * - BP from PPG morphology: Elgendi 2019, Mukkamala 2022
 */
export class VitalSignsProcessor {
  private arrhythmiaProcessor: ArrhythmiaProcessor;
  private bloodPressureProcessor: BloodPressureProcessor;
  private lastBPConfidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT' = 'INSUFFICIENT';
  private lastBPFeatureQuality: number = 0;
  private calibrationSamples: number = 0;
  private readonly CALIBRATION_REQUIRED = 25;
  private isCalibrating: boolean = false;

  // Estado actual - SIN VALORES BASE FIJOS
  private measurements = {
    spo2: 0,
    systolicPressure: 0,
    diastolicPressure: 0,
    arrhythmiaCount: 0,
    arrhythmiaStatus: "SIN ARRITMIAS|0",
    arrhythmiaScore: 0,
    lastArrhythmiaData: null as { timestamp: number; rmssd: number; rrVariation: number; } | null,
    signalQuality: 0
  };

  // Historial de señal
  private readonly HISTORY_SIZE = VITAL_THRESHOLDS.BP.MIN_BUFFER_SAMPLES;
  private signalHistory: RingF32 = new RingF32(this.HISTORY_SIZE);
  private morphologyHistory: RingF32 = new RingF32(this.HISTORY_SIZE);
  /** Muestras morfológicas de cada frame, conservadas con su instante de captura. */
  private morphologyTimedSamples: TimedSignalSample[] = [];
  /** Frecuencia de la ventana morfológica uniforme; 0 significa que no hay ventana utilizable. */
  private morphologySampleRateHz = 0;
  private readonly MORPHOLOGY_TIMED_MAX_SAMPLES = VITAL_THRESHOLDS.BP.MIN_BUFFER_SAMPLES * 2;
  /** Buffer más largo para modulación respiratoria (~10 Hz efectivos desde Index). */
  private readonly RESPIRATION_BUFFER = 320;
  private respirationHistory: RingF32 = new RingF32(this.RESPIRATION_BUFFER);
  private signalTimedSamples: TimedSignalSample[] = [];
  private respirationTimedSamples: TimedSignalSample[] = [];
  private respirationSampleRateHz = 0;
  /** Frecuencia objetivo de las series respiratorias; la tasa real puede ser menor. */
  private readonly VITAL_SIGNAL_ESTIMATE_HZ = 10;
  private frameCount = 0;  // Contador continuo para logging/diagnóstico

  // RGB para SpO2
  private rgbData: RGBData = { redAC: 0, redDC: 0, greenAC: 0, greenDC: 0 };
  /** Condiciones ópticas medidas del frame (CCT y presión de contacto). */
  private opticalEnvironment: OpticalEnvironment = { ...DEFAULT_OPTICAL_ENVIRONMENT };
  private lastBpIndices = { resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0 };
  private lastBpMeasuredIndices = { resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0 };
  private lastBpCalibrationWeight = 0;
  private lastBpPressureQuality = 1;

  // Gating de estabilidad (Consistencia)
  private stableFramesCount: number = 0;
  private lastCoherentSpO2: number = 0;
  /** Frames seguidos con SpO2 fuera de banda de coherencia → adapta cambios reales sostenidos. */
  private spo2IncoherentStreak = 0;

  // Contador de pulsos válidos
  private validPulseCount: number = 0;
  private lastBPM: number = 0;
  /** Últimos intervalos RR (ms) recibidos — alimentan la modalidad RIFV de respiración. */
  private lastRrIntervals: number[] = [];
  /** Respiración del acelerómetro (IMU) — 4ª modalidad (ACC) de la Smart Fusion. */
  private lastAccelRespiration: { rpm: number; quality: number } | null = null;

  // Acumuladores ponderados por confianza para resultado final
  private bpSysWeightedSum = 0;
  private bpDiaWeightedSum = 0;
  private bpTotalWeight = 0;
  /** PI del pipeline PPG (AC/DC canónico); evita que `isClinicallyValid` dependa solo del ratio RGB usado en SpO2 */
  private lastPpgPerfusionIndex = 0;
  private lastSqmBundle: SignalQualityMetrics | null = null;

  // Módulos extraídos para reducir tamaño del procesador
  private readonly spo2Calculator: SpO2Calculator;
  private readonly displayHold: DisplayHold;

  constructor() {
    this.arrhythmiaProcessor = new ArrhythmiaProcessor();
    this.bloodPressureProcessor = new BloodPressureProcessor();
    this.spo2Calculator = new SpO2Calculator();
    this.displayHold = new DisplayHold();
    this.arrhythmiaProcessor.setArrhythmiaDetectionCallback((detected) => {
      log.info(`Estado arritmia → ${detected ? 'ARRITMIA' : 'NORMAL'}`);
    });
    this.syncAnthropometric();
  }

  private syncAnthropometric(): void {
    const cal = CalibrationManager.getInstance();
    const anthrop = cal.getAnthropometric();
    if (anthrop) {
      this.bloodPressureProcessor.setAnthropometric(anthrop);
    }
  }

  /** Calentamiento in-sesión (muestras internas), no crea perfiles en `CalibrationManager`. */
  startCalibration(): void {
    this.isCalibrating = true;
    this.calibrationSamples = 0;
    this.validPulseCount = 0;
    this.lastSqmBundle = null;
    this.measurements = {
      spo2: 0,
      systolicPressure: 0,
      diastolicPressure: 0,
      arrhythmiaCount: 0,
      arrhythmiaStatus: "CALIBRANDO...",
      arrhythmiaScore: 0,
      lastArrhythmiaData: null,
      signalQuality: 0
    };
    this.resetRespirationWindow();
    this.resetMorphologyWindow();
    this.lastRrIntervals = [];
    this.lastAccelRespiration = null;
    this.stableFramesCount = 0;
    this.lastCoherentSpO2 = 0;
    this.spo2IncoherentStreak = 0;
    this.lastPpgPerfusionIndex = 0;
    this.bpSysWeightedSum = 0;
    this.bpDiaWeightedSum = 0;
    this.bpTotalWeight = 0;
    this.spo2Calculator.reset();
    this.displayHold.reset();
  }

  forceCalibrationCompletion(): void {
    this.isCalibrating = false;
    this.calibrationSamples = this.CALIBRATION_REQUIRED;
  }

  setRGBData(data: RGBData): void {
    this.rgbData = [data.redAC,data.redDC,data.greenAC,data.greenDC].every(Number.isFinite) && data.redDC > 0 && data.greenDC > 0
      ? data : { redAC: 0, redDC: 0, greenAC: 0, greenDC: 0 };
  }

  /** A new optical regime invalidates spectral history, not saved results. */
  resetOpticalWindow(): void {
    this.rgbData = { redAC: 0, redDC: 0, greenAC: 0, greenDC: 0 };
    this.spo2Calculator.reset();
    this.displayHold.resetSpO2();
    this.lastPpgPerfusionIndex = 0;
    this.lastCoherentSpO2 = 0;
    this.spo2IncoherentStreak = 0;
    this.measurements.spo2 = 0;
  }

  /**
   * Condiciones ópticas medidas en el frame:
   *  - `illuminantCctK`: temperatura de color del iluminante expuesta por la cámara.
   *  - `contactPressureScore`: grado continuo del modelo transmural.
   */
  setOpticalEnvironment(environment: Partial<OpticalEnvironment> | null | undefined): void {
    this.opticalEnvironment = normalizeOpticalEnvironment(environment);
  }

  setPlacementMode(mode: FingerPlacementMode): void {
    this.bloodPressureProcessor.setPlacementMode(mode);
  }

  processSignal(
    signalValue: number,
    signalQuality: number,
    currentBPM: number,
    rrData?: RRData,
    perfusionIndexFromPpg?: number,
    sqmBundle?: Partial<SignalQualityMetrics>,
    morphologyValue?: number,
    /** Canales especializados del banco de filtros PPGSignalSplitter (opcionales, no-op si ausentes) */
    splitterChannels?: {
      morphologyFiltered?: number;
      respirationFiltered?: number;
      arrhythmiaFiltered?: number;
      spo2Channels?: {
        acRed: number;
        dcRed: number;
        acGreen: number;
        dcGreen: number;
        acBlue?: number;
        dcBlue?: number;
      };
    },
    /** Respiración pre-estimada del acelerómetro (IMU) — 4ª modalidad de la Smart Fusion. */
    accelRespiration?: { rpm: number; quality: number },
    /** Muestras morfológicas tomadas en cada frame, con timestamp de captura en ms. */
    morphologyBatch?: TimedSignalSample[],
    /** Timestamp del frame que alimenta las series lentas (ms, reloj monotónico). */
    sampleTimestampMs?: number,
  ): VitalSignsResult {
    this.frameCount++;
    // Espeja el estado cacheado del acelerómetro (ya throttled en el procesador).
    this.lastAccelRespiration =
      accelRespiration && accelRespiration.quality > 0 ? accelRespiration : null;

    if (
      typeof perfusionIndexFromPpg === 'number' &&
      Number.isFinite(perfusionIndexFromPpg) &&
      perfusionIndexFromPpg > 0
    ) {
      this.lastPpgPerfusionIndex = perfusionIndexFromPpg;
    }

    this.syncAnthropometric();

    // Canal 3 (Bessel): si disponible, usa morfología con fase lineal; si no, fallback al valor clásico
    const morphSample = (() => {
      const fromSplitter = splitterChannels?.morphologyFiltered;
      if (typeof fromSplitter === 'number' && Number.isFinite(fromSplitter)) {
        return fromSplitter;
      }
      return typeof morphologyValue === 'number' && Number.isFinite(morphologyValue)
        ? morphologyValue
        : signalValue;
    })();
    this.updateMorphologyWindow(morphSample, morphologyBatch);

    // Canal 4 (LP respiratorio): si disponible, usa señal pre-filtrada a banda respiratoria;
    // si no, usa signalValue (comportamiento previo — no rompe nada)
    const respirationSample = (() => {
      const fromSplitter = splitterChannels?.respirationFiltered;
      return typeof fromSplitter === 'number' && Number.isFinite(fromSplitter)
        ? fromSplitter
        : signalValue;
    })();
    this.updateRespirationWindow(signalValue, respirationSample, sampleTimestampMs);

    // Guarda los RR para la modalidad RIFV de respiración (getFormattedResult no
    // recibe rrData en su firma).
    if (rrData?.intervals && rrData.intervals.length > 0) {
      this.lastRrIntervals = rrData.intervals;
    }

    // Canal 2 (SpO2 AC/DC): si disponible, actualiza rgbData con los canales limpios del splitter
    if (splitterChannels?.spo2Channels) {
      const { acRed, dcRed, acGreen, dcGreen, acBlue, dcBlue } = splitterChannels.spo2Channels;
      if ([acRed,dcRed,acGreen,dcGreen].every(Number.isFinite) && dcRed > 0 && dcGreen > 0) {
        // RGBData usa redAC/redDC/greenAC/greenDC (no acRed/dcRed). El canal AZUL
        // del splitter (banda 0.5–3.5 Hz limpia + DEMA-DC) es usado por SpO2Calculator
        // para la PI azul y como referencia espectral — fuente única vs. el rgbData
        // pre-existente (que venía de la cámara sin filtrar).
        const hasBlue =
          typeof acBlue === 'number' && Number.isFinite(acBlue) &&
          typeof dcBlue === 'number' && Number.isFinite(dcBlue) && dcBlue > 0;
        this.rgbData = {
          redAC: acRed,
          redDC: dcRed,
          greenAC: acGreen,
          greenDC: dcGreen,
          blueAC: hasBlue ? acBlue : undefined,
          blueDC: hasBlue ? dcBlue : undefined,
        };
      } else {
        this.rgbData = { redAC: 0, redDC: 0, greenAC: 0, greenDC: 0 };
      }
    }
    // Control de calibración
    if (this.isCalibrating) {
      this.calibrationSamples++;
      if (this.calibrationSamples >= this.CALIBRATION_REQUIRED) {
        this.isCalibrating = false;
      }
    }

    const effectiveSqi = Math.max(signalQuality, sqmBundle?.sqi ?? 0);
    this.measurements.signalQuality = effectiveSqi;
    this.lastSqmBundle = sqmBundle
      ? SignalQualityIndex.enrichMetrics(
        { ...sqmBundle, sqi: effectiveSqi },
        undefined,
      )
      : null;

    // Validar pulso real (BP y arritmias; SpO2 usa ratio RGB y no depende de RR)
    this.validateRealPulse(rrData);

    this.calculateVitalSigns(effectiveSqi, currentBPM, rrData, sampleTimestampMs);

    return this.getFormattedResult();
  }

  /**
   * Mantiene la morfología a la frecuencia original de captura.
   * El resto del motor puede ejecutarse a menor cadencia; la forma de onda
   * usada para fiduciales no debe decimarse sin timestamps ni anti-aliasing.
   */
  private updateMorphologyWindow(
    legacySample: number,
    batch?: readonly TimedSignalSample[],
  ): void {
    // Compatibilidad para consumidores/tests antiguos que no proporcionan
    // timestamps. La ruta productiva del router siempre envía batch, incluso vacío.
    if (batch === undefined) {
      this.morphologyHistory.push(legacySample);
      this.morphologySampleRateHz = 30;
      return;
    }

    for (const sample of batch) {
      if (
        !Number.isFinite(sample.value) ||
        !Number.isFinite(sample.timestampMs) ||
        sample.timestampMs <= 0
      ) continue;

      const previous = this.morphologyTimedSamples[this.morphologyTimedSamples.length - 1];
      if (previous && sample.timestampMs <= previous.timestampMs) continue;
      this.morphologyTimedSamples.push({
        value: sample.value,
        timestampMs: sample.timestampMs,
      });
    }

    if (this.morphologyTimedSamples.length > this.MORPHOLOGY_TIMED_MAX_SAMPLES) {
      this.morphologyTimedSamples.splice(
        0,
        this.morphologyTimedSamples.length - this.MORPHOLOGY_TIMED_MAX_SAMPLES,
      );
    }

    const uniform = resampleTimedSignal(this.morphologyTimedSamples, {
      targetRateHz: 30,
      minRateHz: 20,
      maxRateHz: 60,
      maxGapMultiple: 2.25,
      maxJitterRatio: 0.35,
    });

    this.morphologyHistory.reset();
    if (!uniform) {
      this.morphologySampleRateHz = 0;
      this.bloodPressureProcessor.reset();
      this.lastBPConfidence = 'INSUFFICIENT';
      this.lastBPFeatureQuality = 0;
      return;
    }

    this.morphologySampleRateHz = uniform.sampleRateHz;
    for (const value of uniform.samples.slice(-this.HISTORY_SIZE)) {
      this.morphologyHistory.push(value);
    }
  }

  /**
   * Descarta la ventana morfológica cuando se interrumpe el contacto o aparece
   * movimiento. Evita concatenar ciclos de sesiones/condiciones distintas.
   */
  resetMorphologyWindow(): void {
    this.morphologyTimedSamples = [];
    this.morphologyHistory.reset();
    this.morphologySampleRateHz = 0;
    this.bloodPressureProcessor.reset();
    this.lastBPConfidence = 'INSUFFICIENT';
    this.lastBPFeatureQuality = 0;
    this.measurements.systolicPressure = 0;
    this.measurements.diastolicPressure = 0;
    this.bpSysWeightedSum = 0;
    this.bpDiaWeightedSum = 0;
    this.bpTotalWeight = 0;
  }

  /**
   * Mantiene uniformes las dos series lentas del motor respiratorio.
   * processSignal se invoca con una cadencia reducida respecto de la cámara;
   * por eso no se puede asumir que esa cadencia sea siempre 10 Hz.
   */
  private updateRespirationWindow(
    signalSample: number,
    respirationSample: number,
    timestampMs?: number,
  ): void {
    // Compatibilidad para consumidores antiguos sin reloj de captura.
    if (timestampMs === undefined) {
      this.signalHistory.push(signalSample);
      this.respirationHistory.push(respirationSample);
      this.respirationSampleRateHz = this.VITAL_SIGNAL_ESTIMATE_HZ;
      return;
    }

    if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
      this.resetRespirationWindow();
      return;
    }

    const previous = this.signalTimedSamples[this.signalTimedSamples.length - 1];
    if (previous && timestampMs <= previous.timestampMs) return;

    this.signalTimedSamples.push({ value: signalSample, timestampMs });
    this.respirationTimedSamples.push({ value: respirationSample, timestampMs });

    if (this.signalTimedSamples.length > this.RESPIRATION_BUFFER) {
      this.signalTimedSamples.splice(0, this.signalTimedSamples.length - this.RESPIRATION_BUFFER);
      this.respirationTimedSamples.splice(0, this.respirationTimedSamples.length - this.RESPIRATION_BUFFER);
    }

    const options = {
      targetRateHz: this.VITAL_SIGNAL_ESTIMATE_HZ,
      minRateHz: 4,
      maxRateHz: 40,
      maxGapMultiple: 2.5,
      maxJitterRatio: 0.5,
    };
    const uniformSignal = resampleTimedSignal(this.signalTimedSamples, options);
    const uniformRespiration = resampleTimedSignal(this.respirationTimedSamples, options);

    this.signalHistory.reset();
    this.respirationHistory.reset();
    if (!uniformSignal || !uniformRespiration) {
      this.respirationSampleRateHz = 0;
      return;
    }

    this.respirationSampleRateHz = Math.min(
      uniformSignal.sampleRateHz,
      uniformRespiration.sampleRateHz,
    );
    for (const value of uniformSignal.samples.slice(-this.HISTORY_SIZE)) {
      this.signalHistory.push(value);
    }
    for (const value of uniformRespiration.samples.slice(-this.RESPIRATION_BUFFER)) {
      this.respirationHistory.push(value);
    }
  }

  /** Borra las ventanas lentas para no mezclar sesiones o huecos temporales. */
  resetRespirationWindow(): void {
    this.signalTimedSamples = [];
    this.respirationTimedSamples = [];
    this.signalHistory.reset();
    this.respirationHistory.reset();
    this.respirationSampleRateHz = 0;
    this.lastRrIntervals = [];
    this.lastAccelRespiration = null;
    this.lastSqmBundle = null;
  }

  private validateRealPulse(rrData?: RRData): boolean {
    if (!rrData || !rrData.intervals || rrData.intervals.length < 2) {
      this.validPulseCount = 0;
      return false;
    }

    // Ventana humana conservadora: evita ruido no fisiológico sin forzar rangos clínicos “bonitos”
    const validIntervals = rrData.intervals.filter(isPhysiologicalRR);

    if (validIntervals.length < 2) {
      this.validPulseCount = 0;
      return false;
    }

    if (rrData.lastPeakTime) {
      const now = typeof rrData.timestampNow === 'number' && Number.isFinite(rrData.timestampNow)
        ? rrData.timestampNow
        : getMonotonicNow();
      const timeSinceLastPeak = now - rrData.lastPeakTime;
      if (timeSinceLastPeak > 4000) {
        this.validPulseCount = 0;
        return false;
      }
    }

    this.validPulseCount = validIntervals.length;
    return true;
  }

  // El método calculateSignalQuality ha sido eliminado para usar el SQI unificado de PPGSignalProcessor.


  private getMeasurementConfidence(): 'HIGH' | 'MEDIUM' | 'LOW' | 'INVALID' {
    const sq = this.measurements.signalQuality;
    if (sq >= 55 && this.validPulseCount >= 4) return 'HIGH';
    if (sq >= 30 && this.validPulseCount >= 3) return 'MEDIUM';
    if (sq >= 12 && this.validPulseCount >= 2) return 'LOW';
    return 'INVALID';
  }

  /** Convierte nivel de confianza a peso numérico para acumulación ponderada */
  private confidenceToWeight(confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'INVALID'): number {
    switch (confidence) {
      case 'HIGH': return 1.0;
      case 'MEDIUM': return 0.7;
      case 'LOW': return 0.4;
      default: return 0;
    }
  }

  /** SpO2 ratio-of-ratios: no requiere ventana RR, solo RGB + perfusión mínima */
  private getSpo2Confidence(): 'LOW' | 'INVALID' {
    const sq = this.measurements.signalQuality;
    if (![this.rgbData.redAC, this.rgbData.redDC, this.rgbData.greenAC, this.rgbData.greenDC].every(Number.isFinite) ||
        this.rgbData.redDC < VITAL_THRESHOLDS.SPO2.MIN_RED_DC || this.rgbData.greenDC < VITAL_THRESHOLDS.SPO2.MIN_GREEN_DC) return 'INVALID';
    const piRgb = this.rgbData.greenDC > 0 ? this.rgbData.greenAC / this.rgbData.greenDC : 0;
    const pi = Math.max(piRgb, this.lastPpgPerfusionIndex);
    if (SignalQualityIndex.isAdequateForLiveVitals(sq, pi)) return 'LOW';
    if (sq >= 8 && pi >= 0.00015 && this.rgbData.redDC >= 10 && this.rgbData.greenDC >= 5) {
      return 'LOW';
    }
    return 'INVALID';
  }

  private currentPerfusionIndex(): number {
    const piRgb = this.rgbData.greenDC > 0 ? this.rgbData.greenAC / this.rgbData.greenDC : 0;
    return Math.max(piRgb, this.lastPpgPerfusionIndex);
  }

  /**
   * FORMATEO DE RESULTADOS - REDONDEO APROPIADO
   * Cada signo vital tiene su formato específico:
   * - SpO2: entero (97, 98, 99)
   * - Presión arterial: enteros (120/80)
   * - Glucosa: entero (95, 110, 120)
   * - Hemoglobina: 1 decimal (13.5, 14.2)
   * - Colesterol/Triglicéridos: enteros (180, 150)
   */
  private getFormattedResult(): VitalSignsResult {
    const calib = CalibrationManager.getInstance();
    const now = Date.now();
    const sqi = this.measurements.signalQuality;
    const pi = this.currentPerfusionIndex();
    const isClinicallyValid = SignalQualityIndex.isClinicallyValid(sqi, pi);
    const vitalUiGate =
      isClinicallyValid || SignalQualityIndex.isAdequateForLiveVitals(sqi, pi);
    const spo2UiReady = this.getSpo2Confidence() !== 'INVALID';
    const spo2Calib = calib.getCalibrationInfo('SPO2');
    const bpCalib = calib.getCalibrationInfo('BP');

    const respBuf = this.respirationHistory.tail(this.RESPIRATION_BUFFER);
    const respReady =
      vitalUiGate &&
      this.respirationSampleRateHz >= 4 &&
      respBuf.length >= RESPIRATION_DEFAULTS.minBuffer * 0.55 &&
      this.stableFramesCount >= RESPIRATION_DEFAULTS.minStableFrames;
    // Smart Fusion multi-modalidad (Karlen 2013): RIAV (envolvente del pulso) +
    // RIIV (canal LP respiratorio) + RIFV (RSA en la serie RR). Solo fusiona si
    // las modalidades concuerdan → alta especificidad (no inventa un número en
    // ventanas ambiguas).
    const respFusion = respReady
      ? estimateRespiratorySmartFusion({
        pulseSeries: this.signalHistory.tail(this.HISTORY_SIZE),
        respBandSeries: respBuf,
        fsHz: this.respirationSampleRateHz,
        rrIntervalsMs: this.lastRrIntervals,
        approxBpm: this.lastBPM,
        minRpm: RESPIRATION_DEFAULTS.minRpm,
        maxRpm: RESPIRATION_DEFAULTS.maxRpm,
        accModality: this.lastAccelRespiration
          ? { available: true, rpm: this.lastAccelRespiration.rpm, quality: this.lastAccelRespiration.quality }
          : undefined,
      })
      : null;
    // Forma compatible {rpm, score} para no alterar el downstream (respOk/status).
    const respEst =
      respFusion && respFusion.available
        ? { rpm: respFusion.rpm, score: respFusion.confidence }
        : null;

    const commonSQM: SignalQualityMetrics = this.lastSqmBundle ?? {
      sqi,
      perfusionIndex: pi,
      snr: null,
      periodicity: null,
      motionScore: null,
      saturationRatio: 0,
      frameDropRatio: 0,
      fpsEffective: 30,
      timestampJitterMs: 0,
    };

    const hrMinSqi = VITAL_THRESHOLDS.QUALITY.MIN_FOR_HR;
    const hrOk = this.lastBPM > 0 && sqi >= hrMinSqi;
    const bpUiReady =
      vitalUiGate || (this.validPulseCount >= 2 && sqi >= 12);

    const spo2Shown = this.displayHold.updateSpO2Hold(
      this.measurements.spo2,
      spo2UiReady && this.measurements.spo2 >= 70 && this.measurements.spo2 <= 100,
    );
    const spo2HasDisplay = spo2Shown >= 70 && spo2Shown <= 100;

    const spo2Status: MeasurementStatus = !spo2UiReady
      ? "LOW_SIGNAL_QUALITY"
      : !spo2HasDisplay
        ? "NO_VALID_SIGNAL"
        : spo2Calib.expired
          ? "CALIBRATION_EXPIRED"
          : spo2Calib.available
            ? "VALID"
            : "REQUIRES_CALIBRATION";

    const bpShown = this.displayHold.updateBPHold(
      this.measurements.systolicPressure,
      this.measurements.diastolicPressure,
      bpUiReady && this.measurements.systolicPressure > 0 && this.measurements.diastolicPressure > 0,
    );
    const bpSysShown = bpShown.systolic;
    const bpDiaShown = bpShown.diastolic;
    const bpHasMorph =
      bpUiReady &&
      this.lastBPConfidence !== 'INSUFFICIENT' &&
      bpSysShown > 0 &&
      bpDiaShown > 0;

    const bpStatus: MeasurementStatus = !bpUiReady
      ? "LOW_SIGNAL_QUALITY"
      : !bpHasMorph
        ? "NO_VALID_SIGNAL"
        : bpCalib.expired
          ? "CALIBRATION_EXPIRED"
          : bpCalib.available
            ? "VALID"
            : "REQUIRES_CALIBRATION";

    const respOk = respEst && respEst.score >= 0.14;
    const respStatus: MeasurementStatus = !vitalUiGate
      ? "LOW_SIGNAL_QUALITY"
      : respBuf.length < RESPIRATION_DEFAULTS.minBuffer * 0.55 || this.stableFramesCount < RESPIRATION_DEFAULTS.minStableFrames
        ? "INSUFFICIENT_WINDOW"
        : respOk
          ? "VALID"
          : "NO_VALID_SIGNAL";

    const res: VitalSignsResult = {
      heartRate: {
        name: "Heart Rate",
        value: hrOk ? this.lastBPM : null,
        unit: "bpm",
        timestamp: now,
        confidence: hrOk ? Math.min(0.98, 0.45 + sqi / 200) : (sqi >= hrMinSqi ? 0.35 : 0.12),
        status: !hrOk && sqi < 12 ? "LOW_SIGNAL_QUALITY" : (!hrOk ? "NO_VALID_SIGNAL" : "VALID"),
        reason: hrOk
          ? "BPM desde detector Elgendi optimizado"
          : (sqi < 12 ? "SQI insuficiente para validar picos" : "Sin consenso fiable de detectores / frecuencia"),
        signalQuality: { ...commonSQM },
        diagnostics: { bpmRaw: this.lastBPM },
        provenance: {
          algorithm: 'CARDIAC_CYCLE_RR',
          algorithmVersion: 'V1',
          computedAt: now,
          evidence: ['PEAK_TIMES', 'RR_INTERVALS', 'SQM'],
        }
      },
      spo2: {
        name: "SpO2",
        value: spo2HasDisplay ? spo2Shown : null,
        unit: "%",
        timestamp: now,
        confidence: !spo2HasDisplay
          ? 0.22
          : spo2Calib.available && !spo2Calib.expired
            ? 0.88
            : spo2Calib.expired
              ? 0.34
              : 0.52,
        status: spo2Status,
        reason:
          spo2Calib.available && !spo2Calib.expired
            ? "Beer–Lambert modificada (HbO2/Hb) con perfil óptico del sensor vigente"
            : "Inversión Beer–Lambert modificada con relación de camino nominal (CCT y presión medidas); calibre con oxímetro para uso clínico",
        signalQuality: { ...commonSQM },
        diagnostics: {
          rValue: (() => { const h = this.spo2Calculator.getRValueHistory(); return h.length ? h[h.length - 1] : undefined; })(),
          opticalTiming: this.spo2Calculator.getTimingDiagnostics(),
          opticalModel: this.spo2Calculator.getOpticalDiagnostics(),
          opticalEnvironment: { ...this.opticalEnvironment },
          calibrationModel: 'MBLL_V1',
        },
        calibration: spo2Calib,
        provenance: {
          algorithm: 'MBLL_SPO2',
          algorithmVersion: 'MBLL_V1',
          computedAt: now,
          evidence: ['AC_DC_RED_GREEN', 'OPTICAL_ENVIRONMENT'],
        }
      },
      bloodPressure: {
        name: "Blood Pressure",
        value: bpHasMorph
          ? {
            systolic: bpSysShown,
            diastolic: bpDiaShown,
          }
          : null,
        unit: "mmHg",
        timestamp: now,
        confidence: !bpHasMorph
          ? 0.26
          : bpCalib.available && !bpCalib.expired && this.lastBPConfidence === 'HIGH'
            ? 0.9
            : bpCalib.available && !bpCalib.expired
              ? 0.64
              : 0.4,
        status: bpStatus,
        reason:
          bpCalib.available && !bpCalib.expired
            ? "Windkessel físico ajustado con referencia de tensiómetro"
            : "Estimación PWA desde morfología PPG (sin referencia de tensiómetro); valor orientativo",
        signalQuality: { ...commonSQM },
        diagnostics: {
          featureQuality: this.lastBPFeatureQuality,
          // Índices medidos (sin calibrar): son los que usa el ajuste de referencia.
          morphologyIndices: { ...this.lastBpMeasuredIndices },
          appliedMorphologyIndices: { ...this.lastBpIndices },
          calibrationWeight: this.lastBpCalibrationWeight,
          pressureQuality: this.lastBpPressureQuality,
          opticalEnvironment: { ...this.opticalEnvironment },
          calibrationModel: 'WINDKESSEL_V1',
        },
        calibration: bpCalib,
        provenance: {
          algorithm: 'PWA_WINDKESSEL',
          algorithmVersion: 'WINDKESSEL_V1',
          computedAt: now,
          evidence: ['MORPHOLOGY_FEATURES', 'ANTHROPOMETRIC_PROFILE'],
        }
      },
      respiration: {
        name: "Respiration",
        value: respOk ? Math.round(respEst!.rpm) : null,
        unit: "rpm",
        timestamp: now,
        confidence: respOk ? clamp(respEst!.score, 0, 1) : 0,
        status: respStatus,
        reason: respOk
          ? `Smart Fusion multi-modalidad RIAV+RIIV+RIFV (${respFusion?.fusedCount ?? 1} señales, Karlen 2013)`
          : "Ventana o estabilidad insuficiente para fusión respiratoria",
        signalQuality: { ...commonSQM },
        diagnostics: {
          bufferSamples: respBuf.length,
          score: respEst?.score,
          fusedCount: respFusion?.fusedCount ?? 0,
          agreement: respFusion?.agreement ?? 0,
          modalities: respFusion?.modalities,
        },
        provenance: {
          algorithm: 'RESPIRATORY_SMART_FUSION',
          algorithmVersion: 'V1',
          computedAt: now,
          evidence: ['RIAV_RIIV_RIFV_ACC_FUSION'],
        }
      },
      arrhythmia: {
        name: "Pulse Regularity",
        value: {
          count: this.measurements.arrhythmiaCount,
          status: this.measurements.arrhythmiaStatus,
          score: this.measurements.arrhythmiaScore,
        },
        unit: "events",
        timestamp: now,
        confidence: vitalUiGate ? 0.85 : 0.2,
        status: vitalUiGate ? "VALID" : "LOW_SIGNAL_QUALITY",
        reason: "RR interval variability analysis (RMSSD/Shannon)",
        signalQuality: { ...commonSQM },
        diagnostics: { rmssd: this.measurements.lastArrhythmiaData?.rmssd },
        provenance: {
          algorithm: 'RR_VARIABILITY_RMSSD_SHANNON',
          algorithmVersion: 'V1',
          computedAt: now,
          evidence: ['RR_INTERVALS'],
        }
      },
      signalQuality: Math.round(sqi),
      isCalibrating: this.isCalibrating,
      calibrationProgress: this.getCalibrationProgress(),
      lastArrhythmiaData: this.measurements.lastArrhythmiaData
    };

    return res;
  }

  /**
   * CÁLCULO UNIFICADO DE SIGNOS VITALES
   * Usa extractCycleFeatures (API moderna) en lugar de extractAllFeatures (legacy)
   * para glucosa, hemoglobina y lípidos con modelos basados en literatura
   */
  private calculateVitalSigns(
    signalQuality: number,
    currentBPM: number,
    rrData?: RRData,
    sampleTimestampMs?: number,
  ): void {
    const minQualityForCalculation = 5; // Bajado de 12 para permitir visualización temprana
    if (signalQuality < minQualityForCalculation) {
      this.stableFramesCount = Math.max(0, this.stableFramesCount - 1);
      return;
    }

    const confidence = this.getMeasurementConfidence();

    // Gating progresivo: HIGH avanza rápido, MEDIUM avanza, LOW mantiene
    if (confidence === 'HIGH') {
      this.stableFramesCount = Math.min(this.stableFramesCount + 2, 600);
    } else if (confidence === 'MEDIUM') {
      this.stableFramesCount = Math.min(this.stableFramesCount + 1, 600);
    } else if (confidence === 'LOW') {
      this.stableFramesCount = Math.min(this.stableFramesCount + 0.5, 600);
    } else {
      this.stableFramesCount = Math.max(0, this.stableFramesCount - 2);
    }

    if (this.stableFramesCount % 60 === 0 && this.stableFramesCount > 0) {
      log.info(`[Stability] ${this.stableFramesCount} frames | ${confidence} | SQI:${this.measurements.signalQuality}`);
    }

    // === SpO2 — Beer–Lambert modificada con temperatura y presión medidas ===
    // SpO2 usa ratios ópticos AC/DC directamente de la cámara.
    // Solo necesita datos RGB válidos y confidence no-INVALID.
    const spo2Profile = CalibrationManager.getInstance().getSpo2OpticalCalibration();
    const spo2 = this.spo2Calculator.calculate(
      this.rgbData,
      this.frameCount,
      sampleTimestampMs,
      { environment: this.opticalEnvironment, profile: spo2Profile },
    );
    const spo2Conf = this.getSpo2Confidence();
    if (spo2 > 0 && spo2 >= 70 && spo2 <= 100 && spo2Conf !== 'INVALID') {
      const isCoherent = this.lastCoherentSpO2 === 0 || Math.abs(spo2 - this.lastCoherentSpO2) < 5;
      if (isCoherent) {
        this.spo2IncoherentStreak = 0;
      } else {
        this.spo2IncoherentStreak++;
      }
      // Rechaza outliers sueltos (causa del salto errático), pero adapta un cambio
      // REAL sostenido (≥25 frames ≈2.5 s fuera de banda → el valor cambió de verdad).
      // Antes un bypass por frameCount>300 desactivaba la coherencia → ruido pasaba.
      if (isCoherent || this.spo2IncoherentStreak >= 25) {
        this.spo2IncoherentStreak = 0;
        this.lastCoherentSpO2 = spo2;
        // Accepted estimator output stays raw; presentation EMA lives in the router.
        this.measurements.spo2 = spo2;
      }
    }

    this.lastBPM = currentBPM > 0 ? currentBPM : 0;
    const hr = this.lastBPM;

    // === BP y Arritmias — requieren rrData válido ===
    const validRR = rrData?.intervals?.filter(isPhysiologicalRR) || [];

    // === BP ===
    if (validRR.length >= 2) {
      const bpEstimate = this.bloodPressureProcessor.estimate(
        this.morphologyHistory.tail(this.HISTORY_SIZE),
        validRR,
        this.morphologySampleRateHz,
        this.lastBPM > 0 ? this.lastBPM : undefined,
      );

      this.lastBPConfidence = bpEstimate.confidence;
      this.lastBPFeatureQuality = bpEstimate.featureQuality;
      this.lastBpIndices = {
        resistanceIndex: bpEstimate.resistanceIndex,
        complianceIndex: bpEstimate.complianceIndex,
        reflectionIndex: bpEstimate.reflectionIndex,
      };
      this.lastBpMeasuredIndices = {
        resistanceIndex: bpEstimate.measuredResistanceIndex,
        complianceIndex: bpEstimate.measuredComplianceIndex,
        reflectionIndex: bpEstimate.measuredReflectionIndex,
      };
      this.lastBpCalibrationWeight = bpEstimate.calibrationWeight;
      this.lastBpPressureQuality = bpEstimate.pressureQuality;

      if (bpEstimate.systolic > 0 && bpEstimate.confidence !== 'INSUFFICIENT') {
        const finalSys = bpEstimate.systolic;
        const finalDia = bpEstimate.diastolic;

        const bpCfg = VITAL_THRESHOLDS.BP;
        const bpReady =
          bpEstimate.confidence === 'HIGH' ||
          (bpEstimate.confidence === 'MEDIUM' &&
            this.stableFramesCount >= bpCfg.STABILITY_FRAMES_MEDIUM) ||
          (bpEstimate.confidence === 'LOW' &&
            this.stableFramesCount >= bpCfg.STABILITY_FRAMES_HIGH);
        if (bpReady) {
          const cw = this.confidenceToWeight(bpEstimate.confidence)
            * clamp(bpEstimate.featureQuality / 60, 0.1, 1.0);

          this.measurements.systolicPressure = finalSys;
          this.measurements.diastolicPressure = finalDia;

          this.bpSysWeightedSum += finalSys * cw;
          this.bpDiaWeightedSum += finalDia * cw;
          this.bpTotalWeight += cw;
        }
      }
    }

    // Arrhythmia — solo con RR robustos y SQI suficiente
    const arrCfg = VITAL_THRESHOLDS.ARRHYTHMIA;
    const arrhythmiaRR = validRR.slice(-arrCfg.RR_WINDOW_SIZE);
    const detectorAgree = this.lastSqmBundle?.detectorAgreement ?? 0;
    const arrhythmiaInput = (
      arrhythmiaRR.length >= arrCfg.MIN_INTERVALS &&
      this.measurements.signalQuality >= arrCfg.MIN_SQI &&
      detectorAgree >= VITAL_THRESHOLDS.QUALITY.MIN_DETECTOR_AGREEMENT_ARRHYTHMIA &&
      hr >= VITAL_THRESHOLDS.HR.MIN &&
      hr <= VITAL_THRESHOLDS.HR.MAX &&
      this.validPulseCount >= 3
    ) ? { ...rrData!, intervals: arrhythmiaRR } : undefined;

    const arrhythmiaResult = this.arrhythmiaProcessor.processRRData(arrhythmiaInput);
    this.measurements.arrhythmiaStatus = arrhythmiaResult.arrhythmiaStatus;
    this.measurements.lastArrhythmiaData = arrhythmiaResult.lastArrhythmiaData;
    this.measurements.arrhythmiaCount = arrhythmiaResult.arrhythmiaCount;
    this.measurements.arrhythmiaScore = arrhythmiaResult.arrhythmiaScore;
  }

  /**
   * SpO2 - FÓRMULA RATIO-OF-RATIOS
   * 
   * Basado en Beer-Lambert / TI SLAA655, calibrado para cámara smartphone:
   * R = (AC_red/DC_red) / (AC_green/DC_green)
   * SpO2 = 112 - 28 * R   (coeficientes empíricos para green como proxy IR)
   * 
   * Verde se usa como proxy de IR porque ofrece mejor SNR en la yema del dedo
   * con LED flash blanco que el canal azul.
   * 
   * Mejoras implementadas:
   * - Filtrado de mediana sobre ventana de R para estabilidad
   * - Gating por PI mínimo (perfusión) antes de calcular
   * - Validación del rango físico de R (0.2-2.5 para tejido humano)
   *
   * NOTA: La implementación concreta se delegó a SpO2Calculator (importado arriba).
   * Este comentario y el método huérfano calculateSpO2Raw se eliminaron en la
   * optimización 2026 para evitar duplicación de lógica.
   */

  getCalibrationProgress(): number {
    return Math.min(100, Math.round((this.calibrationSamples / this.CALIBRATION_REQUIRED) * 100));
  }

  reset(): VitalSignsResult | null {
    const result = this.getFormattedResult();
    if (this.bpTotalWeight > 0 && result.bloodPressure.value) {
      const wAvgSys = this.bpSysWeightedSum / this.bpTotalWeight;
      const wAvgDia = this.bpDiaWeightedSum / this.bpTotalWeight;
      if (wAvgSys > 0 && wAvgDia > 0) {
        result.bloodPressure.value.systolic = wAvgSys;
        result.bloodPressure.value.diastolic = wAvgDia;
      }
    }
    this.resetRespirationWindow();
    this.resetMorphologyWindow();
    this.lastRrIntervals = [];
    this.lastAccelRespiration = null;
    this.lastSqmBundle = null;
    this.validPulseCount = 0;
    this.arrhythmiaProcessor.reset();
    this.measurements.arrhythmiaCount = 0;
    this.measurements.arrhythmiaStatus = "SIN ARRITMIAS|0";
    this.measurements.lastArrhythmiaData = null;
    this.spo2Calculator.reset();
    this.lastPpgPerfusionIndex = 0;
    this.bpSysWeightedSum = 0;
    this.bpDiaWeightedSum = 0;
    this.bpTotalWeight = 0;
    return result;
  }

  fullReset(): void {
    this.resetRespirationWindow();
    this.resetMorphologyWindow();
    this.lastRrIntervals = [];
    this.lastAccelRespiration = null;
    this.validPulseCount = 0;
    this.spo2Calculator.reset();
    this.frameCount = 0;
    this.stableFramesCount = 0;
    this.lastCoherentSpO2 = 0;
    this.spo2IncoherentStreak = 0;
    this.measurements = {
      spo2: 0,
      systolicPressure: 0,
      diastolicPressure: 0,
      arrhythmiaCount: 0,
      arrhythmiaStatus: "SIN ARRITMIAS|0",
      arrhythmiaScore: 0,
      lastArrhythmiaData: null,
      signalQuality: 0
    };
    this.rgbData = { redAC: 0, redDC: 0, greenAC: 0, greenDC: 0 };
    this.opticalEnvironment = { ...DEFAULT_OPTICAL_ENVIRONMENT };
    this.lastBpIndices = { resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0 };
    this.lastBpMeasuredIndices = { resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0 };
    this.lastBpCalibrationWeight = 0;
    this.lastBpPressureQuality = 1;
    this.lastPpgPerfusionIndex = 0;
    this.displayHold.reset();
    this.isCalibrating = false;
    this.calibrationSamples = 0;
    this.arrhythmiaProcessor.reset();
    this.bloodPressureProcessor.reset();
    this.bpSysWeightedSum = 0;
    this.bpDiaWeightedSum = 0;
    this.bpTotalWeight = 0;
  }
}



