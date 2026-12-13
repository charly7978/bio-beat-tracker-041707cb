/**
 * CONTRATO BIOMÉDICO GLOBAL DE RESULTADOS (v1.0)
 * 
 * Este contrato asegura que todas las mediciones producidas por el sistema
 * tengan metadatos de calidad, confianza y estado de adquisición.
 */

/** Evento IMU en el reloj de la página, compartido con los frames enviados al Worker. */
export interface MotionObservation {
  /** Event.timeStamp del navegador; no implica timestamp de hardware del sensor. */
  timestampMs: number;
  timeOriginMs: number;
  clockDomain: 'page-performance';
  accelerationIncludingGravity: { x: number | null; y: number | null; z: number | null } | null; // m/s²
  /** Causal fused IMU channels, optional; never counted as independent physiological sensors. */
  linearAcceleration?: {x:number;y:number;z:number};
  gravityVector?: {x:number;y:number;z:number};
  acousticContext?: {rmsDbfs:number;transientRatio:number;clipFraction:number;lowBandFraction:number};
  rotationRate: { alpha: number | null; beta: number | null; gamma: number | null } | null; // grados/s
}

export type MeasurementStatus =
  | "VALID"
  | "WARMUP"
  | "LOW_SIGNAL_QUALITY"
  | "NO_FINGER"
  | "MOTION_ARTIFACT"
  | "SATURATED"
  | "UNDEREXPOSED"
  | "LOW_FPS"
  | "TORCH_UNAVAILABLE"
  | "REQUIRES_CALIBRATION"
  | "CALIBRATION_EXPIRED"
  | "INSUFFICIENT_WINDOW"
  | "NO_VALID_SIGNAL"
  | "ERROR";

export interface SignalQualityMetrics {
  sqi: number;           // 0..100
  perfusionIndex: number; // 0..20
  snr: number | null;
  periodicity: number | null;
  motionScore: number | null;
  saturationRatio: number;
  /** Fracción de frames con canal muy oscuro (subexposición) */
  underexposureRatio?: number;
  frameDropRatio: number;
  fpsEffective: number;
  timestampJitterMs: number;
  /** Confianza interna del detector Elgendi (0–1), si disponible */
  elgendiConfidence?: number | null;
  /** Acuerdo espectral/estructural de picos (0–1) */
  detectorAgreement?: number | null;
  /** Skewness de señal: >0 = PPG limpio, ~0 = ruido simétrico (Elgendi 2016) */
  skewness?: number;
  /** Kurtosis de señal: alta = picos agudos, baja = ruido plano */
  kurtosis?: number;
  /** Hjorth parameters: activity, mobility, complexity */
  hjorthActivity?: number;
  hjorthMobility?: number;
  hjorthComplexity?: number;
  /** Potencia relativa en banda cardíaca 0.5-4Hz (0-1) */
  relativePower?: number;
  /** Fracción de píxeles del cuadro por debajo del corte oscuro [0..1]. */
  clipLowRatio?: number;
  /** Veredicto de presión del modelo transmural. */
  pressureState?: 'NONE' | 'LIGHT' | 'IDEAL' | 'HEAVY';
  /** Distancia al punto óptimo de presión [0..1] (0 = óptimo). */
  pressureDeviation?: number;
  /** Fuente de pulso activa y puntaje [0..1] de cada candidata. */
  activeSource?: 'RED' | 'GREEN' | 'RG';
  sqiBySource?: { RED: number; GREEN: number; RG: number };
}

export interface CalibrationInfo {
  required: boolean;
  available: boolean;
  expired?: boolean;
  profileId?: string;
  lastCalibrationAt?: number;
  expiresAt?: number;
  method?: string;
}

/**
 * Procedencia de una medición publicada: qué algoritmo la produjo, en qué
 * versión y con qué evidencias. El App Integrity Sentinel exige este bloque
 * en todo valor publicado como medible — un número sin trazabilidad hasta
 * una señal y un algoritmo versionados no es una medición.
 */
export interface MeasurementProvenance {
  /** Identificador del algoritmo que produjo el valor. */
  algorithm: string;
  /** Versión del algoritmo/modelo en el momento del cálculo. */
  algorithmVersion: string;
  /** Instante de cálculo (misma base temporal que `timestamp`). */
  computedAt: number;
  /** Evidencias que sustentan el valor (canales, ventanas, fuentes). */
  evidence: string[];
}

export interface VitalMeasurement<T> {
  name: string;
  value: T | null;
  unit: string;
  timestamp: number;
  confidence: number; // 0..1
  status: MeasurementStatus;
  reason: string;
  signalQuality: SignalQualityMetrics;
  diagnostics: Record<string, unknown>;
  calibration?: CalibrationInfo;
  provenance?: MeasurementProvenance;
}

export interface DeviceCapabilityReport {
  browser: string;
  userAgent: string;
  supportedConstraints: string[];
  capabilities: MediaTrackCapabilities;
  settings: MediaTrackSettings;
  appliedConstraints?: MediaTrackConstraints;
  torchSupported: boolean;
  torchActive: boolean;
  torchApplyVerified?: boolean;
  fpsRequested: number;
  fpsEffective: number;
  fpsMeasured?: number;
  resolution: { width: number; height: number };
  exposureMode?: string;
  whiteBalanceMode?: string;
  focusMode?: string;
}

/** Resultado del detector Elgendi de picos PPG (auditable). */
export interface PeakDetectionResult {
  peaks: number[];
  peakTimes: number[];
  /** Puntuación ponderada 0–1 por pico (alineada con peakTimes). */
  peakScores?: number[];
  rrIntervalsMs: number[];
  bpmInstant: number | null;
  bpmStable: number | null;
  confidence: number;
  agreement: {
    elgendi: number;
  };
  rejectedPeaks: Array<{
    index: number;
    reason: string;
    detector: string;
  }>;
  diagnostics: Record<string, unknown>;
}


/** Estado de adquisición ISP asociado al cuadro observado. */
export interface CameraCaptureState { revision: number; settling: boolean; streamGeneration?: number; lensPulse?: import("../lib/device/lensPulseConsensus").LensPulseResult }
