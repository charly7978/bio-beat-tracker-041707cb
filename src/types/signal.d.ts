export type ContactState = 'NO_CONTACT' | 'UNSTABLE_CONTACT' | 'STABLE_CONTACT';

export type FingerPlacementMode = 'tip' | 'pad' | 'hybrid';

/** Salida de un modelo entrenado; estimación experimental en unidades relativas. */
export interface EcgEstimate {
  modelId: string;
  status: 'WARMUP' | 'AVAILABLE' | 'INSUFFICIENT';
  samples: { timestamp: number; value: number }[];
  latencyMs: number;
  reason?: string;
  warmupProgress?: number;
}

export interface ProcessedSignal {
  ecgEstimate?: EcgEstimate;
  timestamp: number;
  rawValue: number;
  filteredValue: number;
  /** Pulso pasabanda ANTES del cancelador de micromovimiento (para grabación/entrenamiento). */
  cancellerInput?: number;
  /** Referencias de movimiento del cuadro: centroide x/y, cobertura, aceleración x/y/z sin gravedad. */
  motionReferences?: number[];
  /** Brillo medio por zona de la rejilla del cuadro: rojo de cada zona y después verde (0 = zona sin dato). */
  zoneLevels?: number[];
  /** Realce exclusivamente visual, excluido de estimadores y SQI. */
  displayValue?: number;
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
  contactState: ContactState;
  motionArtifact?: boolean;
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
    /** PPG a la entrada y salida del cancelador de movimiento, en unidades relativas.
     * Solo existe en cuadros procesados por el cancelador, antes del realce visual.
     */
    stabilizationFrame?: { input: number; output: number; accepted: boolean };
    continuity?: { epoch: number; valid: boolean; reason: string; overlap: number; agreement: number;
      transferMargin?: number; transferActive?: boolean; opticalSource?: string;
      model?: { learnedPairs: number; selectedScore: number | null };
      /** Registro de cortes de la sesión: cuántos y la causa del último. */
      cuts?: { segmentBreaks: number; contactLosses: number; lastCause: string;
        /** Saltos de luz puenteados sin cortar la señal. */
        bridgedSteps?: number } };
    message: string;
    hasPulsatility: boolean;
    pulsatilityValue: number;
    /** Cobertura del ROI por tiles "dedo" (0–1) */
    coverageRatio?: number;
    /** Sellado óptico [0..1]: fracción de lente cubierta por tejido. */
    sealRatio?: number;
    /** Fracción del tejido que además está perfundido [0..1]. */
    perfusedFraction?: number;
    /** Fotometría de todos los píxeles, incluso los rechazados por recorte. */
    photometry?: import('../lib/device/exposureRecovery').FingerExposurePhotometry;
    /** Telemetría óptica de encuadre para la guía visual de colocación. */
    previewOptics?: {
      quadrantCover: readonly [number, number, number, number];
      /** Campo de cobertura del cuadro completo (`lensCoverField.ts`): fracciones, centro y color medio de la luz ajena. */
      lensTissue?: number;
      lensOpen?: number;
      openX?: number;
      openY?: number;
      openRed?: number;
      openGreen?: number;
      openBlue?: number;
      meanLuma: number;
      darkRatio: number;
      torchReliable: boolean;
      wrongLensDark: boolean;
    };
    placementMode?: FingerPlacementMode;
    placementHint?: string;
    /**
     * Evidencia física de colocación (presión/ubicación/movimiento/pulso).
     * Es la ÚNICA fuente de presión: el modelo fisiológico canónico vive en
     * `src/lib/pressure/transmuralPressureModel.ts` y `fingerPlacementEvidence`
     * lo agrega con la colocación; no se admite un campo de presión paralelo.
     */
    placementEvidence?: import('../lib/finger/fingerPlacementEvidence').FingerPlacementEvidence;
    /** Prueba fisiológica de contacto (Cardiac Mode Lock-In). */
    cardiacMode?: {
      state: 'SEEKING' | 'COVERING' | 'SETTLING' | 'LOCKING' | 'TRACKING' | 'DEGRADED' | 'RELEASED';
      proven: boolean;
      evidence: number;
      pulse: number;
      pulseScaled: number;
      phaseCoherence: number;
      amplitudeCoherence: number;
      chromaCoherence: number;
      timeCoherence: number;
      purity: number;
      tissueContrast: number;
      artifactRejection: number;
      rateHz: number;
      amplitude: number;
      snr: number;
      activeTiles: number;
      tissueFraction: number;
      registrationQuality: number;
      motionCoherence: number;
      pressureCoherence: number;
      flickerRatio: number;
      phaseGradient: { x: number; y: number };
      reason: string;
      settling: boolean;
      sustainedMs?: number;
      guidance?: { dx: number; dy: number; cover: number; confidence: number };
      tileWeights?: Float32Array;
    };
    /** Competencia entre fuentes de pulso: cuál está activa y por qué. */
    sourceRanking?: import('../modules/signal-processing/PulseSourceRanker').PulseSourceSnapshot;
    /** Cancelador adaptativo de micromovimiento: qué aprendió y cuánto resta. */
    motionCanceller?: import('../modules/signal-processing/MotionArtifactCanceller').MotionCancellerSnapshot;
    status?: import('./measurements').MeasurementStatus;
    sqm?: Partial<import('./measurements').SignalQualityMetrics>;
    /** Estado de la estabilización de adquisición (fase inicial de colocación). */
    acquisitionStage?: import('../lib/acquisition/AcquisitionStabilizer').AcquisitionStage;
    /** Confianza de adquisición suavizada [0..1]. */
    acquisitionConfidence?: number;
    /** Progreso monótono de estabilización [0..1] para la UI. */
    acquisitionProgress?: number;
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

