/**
 * CONTRATO BIOMÉDICO GLOBAL DE RESULTADOS (v1.0)
 * 
 * Este contrato asegura que todas las mediciones producidas por el sistema
 * tengan metadatos de calidad, confianza y estado de adquisición.
 */

export type MeasurementStatus =
  | "VALID"
  | "WARMUP"
  | "LOW_SIGNAL_QUALITY"
  | "NO_FINGER"
  | "NO_FACE"
  | "MOTION_ARTIFACT"
  | "SATURATED"
  | "UNDEREXPOSED"
  | "LOW_FPS"
  | "TORCH_UNAVAILABLE"
  | "REQUIRES_CALIBRATION"
  | "CALIBRATION_EXPIRED"
  /**
   * Contacto demasiado fuerte: el usuario aprieta y el pulso se aplana.
   *
   * POR QUÉ UN ESTADO PROPIO Y NO `LOW_SIGNAL_QUALITY`. La señal es mala en
   * ambos casos, pero la CAUSA y el CONSEJO son distintos: con poca presión
   * hay que apoyar más; con demasiada, hay que soltar. Devolver el mismo
   * estado para los dos obligaría a la app a decir "señal baja" a alguien a
   * quien el problema se le resuelve soltando el dedo. Es el mismo patrón que
   * el modelo de contacto: distinguir causas que antes se mezclaban.
   */
  | "CONTACT_TOO_FIRM"
  /**
   * Contacto insuficiente: hay dedo, pero la sangre arterial no entra en la
   * ventana de medida. Mismo motivo que el anterior, en el otro extremo.
   */
  | "CONTACT_TOO_LIGHT"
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
  /**
   * Retardo de grupo estimado del path de detección (ms, modo gym):
   * notch vigente + pasa-banda adaptativo evaluados a HR real. El detector
   * lo resta de los timestamps de pico (RR invariante ante offset).
   */
  groupDelayMs?: number;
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
