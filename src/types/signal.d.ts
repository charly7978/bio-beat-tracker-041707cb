export type ContactState = 'NO_CONTACT' | 'UNSTABLE_CONTACT' | 'STABLE_CONTACT';

export type FingerPlacementMode = 'tip' | 'pad' | 'hybrid';

export type MeasurementMode = 'finger' | 'gym';

export interface ProcessedSignal {
  timestamp: number;
  rawValue: number;
  filteredValue: number;
  /** Señal verde suavizada para morfología PA (menos AGC que HR) */
  morphologyValue?: number;
  /** Canal 3 del banco de filtros: morfología con Bessel de fase lineal (preserva fiduciales) */
  morphologyFiltered?: number;
  /** Canal 4 del banco de filtros: señal de modulación lenta para estimación de FR */
  respirationFiltered?: number;
  /** Canal 5 del banco de filtros: señal limpia para detección de intervalos RR / arritmias */
  arrhythmiaFiltered?: number;
  /** Canal 2 del banco de filtros: componentes AC y DC separados por canal para ratio SpO2 */
  spo2Channels?: {
    acRed: number;
    dcRed: number;
    acGreen: number;
    dcGreen: number;
    acBlue?: number;
    dcBlue?: number;
  };
  placementMode?: FingerPlacementMode;
  quality: number;
  fingerDetected: boolean;
  /** En modo GYM, indica si se detecta un rostro en el encuadre */
  faceDetected?: boolean;
  contactState: ContactState;
  /**
   * Veredicto del motor óptico de contacto (`src/lib/optics/contactModel`).
   *
   * Lo que hace es distinguir CAUSAS que antes se confundían en un único
   * "señal mala": con el dedo apretado de más la señal cae, y también cae
   * con el dedo mal apoyado. El remedio es opuesto en cada caso, así que la
   * app necesita saber cuál es.
   *
   * Opcional: solo lo emite el camino `finger`. El modo GYM no lo produce y
   * sus consumidores deben tratarlo como ausente, no como un veredicto.
   */
  contactVerdict?: import('@/lib/optics/contactModel').ContactVerdict;
  /** Calidad 0..1 del contacto dentro de la ventana buena de la sesión. */
  contactQuality?: number;
  /**
   * Objetivo de reflectancia al que la exposición debe llevar la señal.
   * Lo consume el gobernador para cerrar el lazo.
   */
  targetDc?: number;
  /**
   * Reflectancia media medida del ROI (0-255). Viaja al hilo principal para
   * que cierre el lazo de exposición: el worker mide, el hilo principal
   * decide y aplica, porque la cámara vive ahí.
   */
  measuredDc?: number;
  motionArtifact?: boolean;
  measurementMode?: MeasurementMode;
  roi: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  perfusionIndex?: number;
  rawRed?: number;
  rawGreen?: number;
  rawBlue?: number;
  /**
   * Respiración derivada del acelerómetro (IMU), modalidad NO-óptica que se
   * fusiona con las ópticas (RIAV/RIIV/RIFV) en la Smart Fusion respiratoria.
   * Pre-estimada en el procesador porque vive con el listener DeviceMotion.
   */
  accelRespiration?: { rpm: number; quality: number };
  diagnostics?: {
    message: string;
    hasPulsatility: boolean;
    pulsatilityValue: number;
    /** Cobertura del ROI por tiles “dedo” (0–1) */
    coverageRatio?: number;
    placementMode?: FingerPlacementMode;
    placementHint?: string;
    fingerPressure?: 'LIGHT' | 'IDEAL' | 'HEAVY';
    /**
     * Geometría de colocación sobre caja FIJA del lente (honesta: no sigue
     * al dedo). `lensCoverage`/`borderLeak` [0..1], `tipOffset` en mitades
     * de caja [−1..1], `stability` [0..1].
     */
    placement?: {
      lensCoverage: number;
      tipOffset: { x: number; y: number };
      borderLeak: number;
      stability: number;
    };
    status?: import('./measurements').MeasurementStatus;
    sqm?: Partial<import('./measurements').SignalQualityMetrics>;
    /** Estado de la estabilización de adquisición (fase inicial de colocación). */
    acquisitionStage?: import('../lib/acquisition/AcquisitionStabilizer').AcquisitionStage;
    /** Confianza de adquisición suavizada [0..1]. */
    acquisitionConfidence?: number;
    /** Progreso monótono de estabilización [0..1] para la UI. */
    acquisitionProgress?: number;
    /** Métricas específicas de Modo GYM */
    gymMetrics?: {
      cadenceBpm?: number;
      motionCancellationSnr?: number;
      faceTrackConfidence?: number;
      headVelocity?: number;
      kalmanBpm?: number;
      ambientLuminance?: number;
      illuminationStatus?: string;
      isCalibrated?: boolean;
      /** Confianza del POS por ventanas [0..1] (pulsatilidad relativa). */
      posConfidence?: number;
      /** Tuning α = σ(S1)/σ(S2) de la ventana POS vigente. */
      posAlpha?: number;
      /** Magnitud OLA canónica (diagnóstico, escala ~L×instant). */
      posOlaMagnitude?: number;
    };
  };
}

export interface ProcessingError {
  code: string;
  message: string;
  timestamp: number;
}

export interface SignalProcessor {
  initialize: () => Promise<void>;
  start: () => void;
  stop: () => void;
  calibrate: () => Promise<boolean>;
  onSignalReady?: (signal: ProcessedSignal) => void;
  onError?: (error: ProcessingError) => void;
}
