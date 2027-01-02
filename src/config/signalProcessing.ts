/**
 * Configuración centralizada de DSP y detección de picos PPG.
 * Los límites fisiológicos se reutilizan desde `vitalThresholds` (una sola fuente).
 */
import { VITAL_THRESHOLDS } from './vitalThresholds';

/** Límites temporales de adquisición, compartidos por cámara y detector. */
export const CAPTURE_TIMING_DEFAULTS = {
  minSampleRateHz: 5,
  maxSampleRateHz: 120,
  maxFrameGapMs: 250,
  /**
   * Pausa de cámara hasta la cual solo se abre un segmento nuevo de señal
   * (el contacto se conserva). Más larga = reinicio completo.
   */
  maxResumeGapMs: 2000,
  /**
   * Cámara trabada: sin cuadros nuevos durante este tiempo, con la app visible,
   * se pide reabrir el stream. Como máximo `maxRestarts` reaperturas por ventana.
   */
  reopenAfterMs: 3000,
  restartWindowMs: 30_000,
  maxRestarts: 2,
  motionRecoveryMs: 650,
};

export const SPATIAL_OBSERVATION_DEFAULTS = {
  regionColumns: 3, regionRows: 3, minMatchedPixels: 12, minRegionPixels: 4,
  minRegions: 3, minOverlapRatio: 0.6, nominalFrameIntervalMs: 1000 / 30,
  statisticsTimeConstantMs: 459.3, baselineTimeConstantMs: 2500,
  maxFrameGapMs: 250, regionNoiseFloor: 0.0015, regionDisagreementFraction: 0.75,
  transferAgreementMs: 850, transferMemoryMs: 250, transferMinGlobalOverlap: 0.4,
};

/**
 * PUENTE DE SALTO DE LUZ. Un salto de brillo de un cuadro al siguiente (el dedo
 * se acomoda, cambia la presión) ya no borra lo aprendido: el cuadro del salto
 * no se publica ni alimenta la onda, el escalón se descuenta de los cuadros
 * siguientes y el análisis continúa. El corazón no se detuvo; la app tampoco.
 * Medido reproduciendo 58 mediciones reales: 81 % de los cortes eran este salto.
 * Límites (si alguno se pasa, corte completo como antes):
 */
export const STEP_BRIDGE_DEFAULTS = {
  /** Saltos seguidos: menos que el intervalo más corto entre dos latidos (180 lpm). */
  maxBridgeMs: 300,
  /** Presupuesto: cada cuadro puenteado suma su duración; cada cuadro válido descuenta `loadLeak` de la suya. */
  maxLoadMs: 500, loadLeak: 0.25,
  /** Un cambio del rojo mayor que este es otra luz (dedo levantado, linterna): no se puentea. */
  maxRedLogStep: 0.25,
  /** Tras un salto, el puente sigue mientras el cambio por cuadro supere este valor. */
  releaseLogStep: 0.04,
};

export const OPTICAL_ANALYSIS_DEFAULTS = {
  maxLogStep: 0.08, amplitudeGain: 4400, greenWeight: 0.75,
  perfusionWindowMs: 2500, minObservedPerfusionMs: 1000,
};

/**
 * Competencia entre fuentes de pulso (rojo, verde, mezcla fija). Los márgenes
 * y tiempos son la histéresis: una ventaja pequeña o breve no cambia la fuente.
 */
export const PULSE_SOURCE_RANKING = {
  bandHighHz: 4.5,
  windowMs: 4_000, minWindowMs: 2_500, settleMs: 1_000, segmentGapMs: 1_000,
  refreshMs: 8 * 1000 / 30,
  minBpm: 40, maxBpm: 200,
  /** Puntaje: periodicidad, fracción de potencia en banda y amplitud pulsátil. */
  periodicityWeight: 0.5, periodicityFloor: 0.2, periodicitySpan: 0.6,
  bandWeight: 0.3, bandRatioGood: 0.6,
  amplitudeWeight: 0.2, perfusionFloor: 0.00012, perfusionSpan: 0.002,
  minRms: 1e-7,
  /** Penalizaciones multiplicativas. */
  minCrossingsPerSecond: 1, maxCrossingsPerSecond: 7, zeroCrossWeight: 0.7,
  driftFree: 2, driftSpan: 8, driftWeight: 0.6,
  motionFree: 0.22, motionSpan: 0.55, motionWeight: 0.5,
  stabilitySpan: 0.5, stabilityFloor: 0.7, scoreAlpha: 0.35,
  /** Histéresis del cambio de fuente. */
  minSwitchSqi: 0.3, switchMargin: 0.1, switchRatio: 1.25,
  dwellMs: 3_000, holdMs: 6_000,
  /** Fundido entre mezclas. */
  crossfadeMs: 1_500, maxStepMs: 100,
  /** Recorte por canal: rojo cerca del techo, verde cerca del piso de cuantización. */
  redHeadroomStart: 238, greenDarkFloor: 4, greenDarkOk: 16,
};

/**
 * Cancelador adaptativo de micromovimiento (RLS con olvido sobre referencias de
 * movimiento medidas). Los niveles de reposo nominales solo fijan la escala
 * numérica y el piso absoluto; el piso real se aprende por persona y sesión.
 */
export const MOTION_CANCELLER = {
  bandHighHz: 4.5,
  /**
   * Muestras por referencia. Ajustado con sesiones reales de teléfono: el cuadro
   * anterior no aportó cancelación y duplicaba los pesos que podían seguir al latido.
   */
  taps: 1,
  forgetting: 0.998,
  /** Peso del previo w=0, en "muestras de reposo" equivalentes. */
  priorPrecision: 100, covarianceCapFactor: 10,
  /**
   * RMS de reposo nominal en banda: centroide y cobertura (fracción), IMU (m/s²).
   * Medidos con el dedo quieto en sesiones reales (contacto estable, presión ideal):
   * el latido ya mueve el teléfono ~0,04 m/s² y el centroide salta por cuantización.
   */
  centroidQuietRms: 3e-3, coverageQuietRms: 1e-3, accelQuietRms: 0.05,
  settleMs: 500, floorLearnMs: 2_000, maxStepMs: 100,
  powerTauMs: 250, floorFallTauMs: 1_000, floorRiseTauMs: 20_000,
  /** Potencia de movimiento / piso de reposo: desde dónde actúa y dónde es total. */
  activityStart: 6, activityFull: 20,
  minLearnedSamples: 20, benefitTauMs: 1_500, fullTrustRemoved: 0.4,
  gainAttackMs: 60, gainReleaseMs: 400, minGain: 0.02,
  /** Antigüedad máxima de la última muestra IMU para usarla como referencia. */
  maxImuAgeMs: 250,
} as const;

/** Recuperación óptica previa al bloqueo manual, sin presuponer marca de cámara. */
export const CAMERA_EXPOSURE_RECOVERY_DEFAULTS = {
  clippingDwellMs: 600,
  observationGapMs: 500,
  cooldownMs: 1_500,
  maxAttempts: 6,
  maxNoProgressAttempts: 2,
  clippedFraction: 0.5,
  /** Rojo medio del tejido a partir del cual el recorte es del dedo iluminado, no de un reflejo. */
  clippedTissueRedMin: 225,
  stepEv: 0.5,
  minImageLevelProgress: 3,
  minClippedFractionProgress: 0.05,
  /**
   * FIJADO ANTICIPADO. La cámara se fija cuando el dedo cubre la lente y la
   * escena quedó quieta, ANTES de buscar el pulso. Medido en 60 sesiones reales:
   * fijar al encontrar el pulso lo destruía 0,1 s después (la imagen cambia al
   * fijar) y había que encontrarlo otra vez. La espera cubre un ciclo cardíaco
   * completo a 40 lpm: la quietud no se cumple con medio latido.
   */
  lockDwellMs: 1_500,
  /** Excursión verde acotada (doble del régimen): solo con rojo útil y retorno al nivel inicial. */
  lockGreenExcursionLog: 0.16,
  /**
   * AJUSTE TRAS FIJAR. En 14 de 59 sesiones la imagen quedó oscura al fijar
   * (rojo del tejido < 140) y pasó 15 % del tiempo de contacto sin pulso; con
   * rojo entre 150 y 165 el pulso volvía en 1 s. Se sube la exposición manual
   * por pasos medidos, como máximo `maxTrimSteps` por colocación.
   */
  darkTissueRed: 140,
  targetTissueRed: 165,
  /** Tope del rojo previsto si el sensor respondiera linealmente (peor caso): sin recorte. */
  trimCeilingRed: 200,
  /** Curva de respuesta supuesta para calcular el paso; el tope lineal acota el error. */
  responseGamma: 2.2,
  maxTrimFactor: 2,
  maxTrimSteps: 2,
  /** Oscuro y sin pulso durante este tiempo antes de corregir; también separa dos pasos. */
  trimDwellMs: 1_500,
};

/** Ventanas y validez temporal de observaciones IMU con reloj de adquisición. */
export const IMU_RESPIRATION_DEFAULTS = {
  windowMs: 25_000,
  minWindowMs: 8_000,
  maxSamples: 4_096,
  cadenceWindowSamples: 16,
  maxGapMs: 500,
  maxAgeMs: 1_000,
  computeIntervalMs: 1_000,
  minSampleRateHz: 4,
  maxSampleRateHz: 120,
  maxGapMultiple: 2.5,
  maxJitterRatio: 0.5,
  gravityTimeConstantMs: 2_500,
};

/** El reloj observado gobierna las ventanas ópticas, no la cadencia de render. */
export const SPO2_TIMING_DEFAULTS = {
  windowSamples: 64,
  minIcaWindowMs: 2_000,
  maxWindowSamples: 256,
  minRmsSamples: 10,
  minSampleRateHz: 4,
  maxSampleRateHz: 120,
  maxGapMs: 1_000,
  maxGapMultiple: 2.5,
  maxJitterRatio: 0.5,
};

export const PEAK_DETECTION_DEFAULTS = {
  minBpm: VITAL_THRESHOLDS.HR.MIN,
  maxBpm: VITAL_THRESHOLDS.HR.MAX,
  /** Ventana corta tipo Elgendi (~111 ms @ fs nominal) */
  peakWindowMs: 111,
  /** Ventana larga tipo Elgendi (~667 ms) — referencia del umbral MA_beat */
  beatWindowMs: 667,
  /**
   * Beat-window ADAPTATIVO a la frecuencia: a baja HR (RR largo) la ventana fija
   * de 667 ms es MÁS CORTA que un latido, así que el umbral no se asienta bajo el
   * pico sistólico lento/ancho y cuesta detectar latidos lentos/débiles. Se escala
   * `beatWindow = clamp(RR_mediana · factor, 667, max)`: a HR alta (RR<785 ms) queda
   * en 667 (no cambia lo que ya anda); a HR baja se ensancha → umbral suave bajo el
   * pico lento. FP-seguro: una ventana MAYOR baja el umbral entre latidos pero el
   * burst sistólico (energía cuadrada, MA_peak) y el ancho mínimo de bloque siguen
   * exigiendo un latido real; no crea picos espurios.
   */
  beatWindowRrFactor: 0.85,
  beatWindowMsMax: 1100,
  /** Prominencia mínima de referencia (Elgendi); se escala por calibración en ventana */
  minProminence: 0.019,
  /** Peso del offset adaptativo MA_beat (referencia; calibración ajusta por SQI/PI) */
  offsetWeight: 0.22,
  /**
   * Offset β del umbral Elgendi canónico: THR1 = MA_beat + β·media(energía).
   * Valor validado en NeuroKit2/Elgendi 2013 = 0.02. La calibración por
   * SQI/PI lo escala vía `offsetWeight` (β_efectivo = beatOffset·offsetWeight/0.22).
   */
  beatOffset: 0.02,
  /**
   * Periodo refractario FIJO de EMISIÓN de pico (anti muesca dícrota / doble
   * conteo). 300 ms es el mínimo validado (HR máx ~200 bpm). Es FIJO (no escala
   * con la mediana RR) para no bloquear latidos prematuros en arritmias ni
   * frenar la detección tras un latido perdido.
   */
  peakEmitRefractoryMinMs: 300,
  /**
   * Guard "latido imposiblemente temprano": rechaza un pico cuyo RR sea menor
   * que esta fracción de la mediana RR reciente (probable muesca dícrota a HR
   * baja o doble conteo que superó el refractario fijo). Sólo actúa por el lado
   * bajo del RR → no bloquea pausas/arritmias (los PVC acoplan >0.5× la mediana)
   * ni se re-sincroniza mal tras un latido perdido (un RR largo siempre pasa), y
   * a HR altas queda por debajo del refractario (no recorta la frecuencia máxima).
   */
  peakEmitMinRrFrac: 0.45,
  /**
   * Movimiento (IMU, motionScore EMA) por encima del cual se SUPRIME la emisión
   * de latidos: durante un movimiento claro la señal está corrupta y los picos
   * son artefactos. Conservador (rest ≈ 0.1–0.3; artefacto duro = 0.75) → no
   * actúa en reposo. Degrada con gracia: sin permiso de IMU motionScore = 0.
   */
  peakEmitMotionSuppress: 0.6,
  /**
   * Rechazo relativo de amplitud en Elgendi: se descartan picos cuya prominencia
   * sea menor que esta fracción de la prominencia mediana (muesca dícrota/ruido
   * son de menor amplitud que el pico sistólico). Conservador para no perder
   * latidos reales con modulación respiratoria.
   */
  peakAmplitudeRejectFraction: 0.35,
  /**
   * Cota SUPERIOR de amplitud relativa: se descartan picos cuya prominencia
   * supere esta fracción × la mediana. El micro-movimiento del dedo produce
   * excursiones bruscas (picos de amplitud anómala) — un latido real no supera
   * ~2.6× la prominencia mediana ni con potenciación post-extrasístole. Relativo
   * → no afecta señales débiles; alto → no descarta latidos reales ni PVC.
   */
  peakAmplitudeRejectUpper: 2.6,
  minSQI: 10,
  /** Ventana para emitir pico respecto al frame actual (ms) — ~½ RR @ 45 BPM */
  peakEmitWindowMs: 720,
  /** Discrete support floor, in addition to the elapsed observation window. */
  minSamplesEnsemble: 12,
  /** Same observed duration at every cadence; 48 samples at the 30 Hz baseline. */
  minEnsembleWindowMs: 1600,
  /** Ejecutar el ensemble cada 2 muestras válidas: menor carga de CPU principal. */
  ensembleRunStrideFrames: 2,
  /** Ventana suficiente para varias pulsaciones sin recorrer 10 s de historial. */
  ensembleMaxWindowSamples: 180,
  /** Re-muestreo uniforme si jitter de timestamps supera este factor × mediana Δt */
  RESAMPLE_JITTER_FACTOR: 1.45,
  RESAMPLE_DT_MIN_MS: 5,
  RESAMPLE_DT_MAX_MS: 120,
  RESAMPLE_TARGET_MIN: 64,
  RESAMPLE_TARGET_MAX: 512,
  /** Normalización robusta del latido para ensemble (escala ±) */
  HEARTBEAT_NORM_SCALE: 120,
  HEARTBEAT_NORM_MIN_RANGE: 0.032,
  /** Escala del rango mínimo para captura web (sin garantía fotométrica). */
  HEARTBEAT_NORM_RANGE_SCALE: 2.2,
  /** Fracción de MIN_ENSEMBLE_CONF_FOR_PEAK exigida para emitir un pico en captura web. */
  ENSEMBLE_PEAK_CONF_SCALE: 0.42,
  HEARTBEAT_NORM_FALLBACK_GAIN: 8,
  HEARTBEAT_WINDOW_WARMUP: 120,
  HEARTBEAT_WINDOW_STABLE: 180,
  /**
   * Anclas de calibración adaptativa (no mmHg): escalan umbrales Elgendi/Pan
   * según dinámica de la ventana, SQI, PI y BPM espectral.
   */
  CALIBRATION: {
    TARGET_DYNAMIC_RANGE: 0.55,
    PROMINENCE_SCALE_MIN: 0.55,
    PROMINENCE_SCALE_MAX: 1.45,
    OFFSET_WEIGHT_MIN: 0.14,
    OFFSET_WEIGHT_MAX: 0.32,
    TARGET_PI: 0.0045,
    SQI_REFERENCE: 48,
  },
} as const;

/** Keep a physical observation window instead of a 3.2 s penalty at 15 Hz. */
export function minimumEnsembleSamples(sampleRateHz: number): number {
  const rate = Number.isFinite(sampleRateHz) && sampleRateHz > 0 ? sampleRateHz : 30;
  return Math.max(PEAK_DETECTION_DEFAULTS.minSamplesEnsemble, Math.ceil(PEAK_DETECTION_DEFAULTS.minEnsembleWindowMs * rate / 1000 - 1e-6));
}

/**
 * Constantes DSP centralizadas — única fuente de verdad.
 * Evita valores duplicados ({@link HeartBeatProcessor}, {@link PPGSignalProcessor}, etc.).
 */
export const DSP_CONSTANTS = {
  /** Tamaño de búfer para señal PPG cruda y filtrada (≈10 s @ 30 fps). */
  BUFFER_SIZE: 300,
  /** Frecuencia de muestreo nominal por defecto (fps). */
  DEFAULT_SAMPLE_RATE: 30,
  /**
   * Cambio relativo de fs por encima del cual un filtro IIR reinicia su estado.
   * Por debajo se re-sintonizan los coeficientes conservando el estado: el
   * reinicio inyecta un escalón (DC completo por el pasa-altos) que aparece
   * como pico falso; la deriva normal de fps no lo justifica.
   */
  SAMPLE_RATE_RETUNE_RESET_FRACTION: 0.25,
  /** Número máximo de intervalos RR almacenados para análisis de variabilidad. */
  MAX_RR_INTERVALS: 30,
} as const;

export const RESPIRATION_DEFAULTS = {
  /** Banda respiratoria típica 8–30 rpm → 0.13–0.5 Hz */
  minRpm: 6,
  maxRpm: 40,
  minStableFrames: 90,
  minBuffer: 240,
} as const;

/**
 * Fusión multi-modalidad de respiración — "Smart Fusion" (Karlen et al. 2013,
 * IEEE TBME, "Multiparameter Respiratory Rate Estimation From the PPG"). Se
 * estima la frecuencia respiratoria de TRES modulaciones inducidas por la
 * respiración y se fusionan SOLO si concuerdan (alta especificidad):
 *   - RIAV: variación de amplitud del pulso (envolvente)
 *   - RIIV: variación de intensidad/baseline (canal LP respiratorio)
 *   - RIFV: variación de frecuencia (arritmia sinusal respiratoria, serie RR)
 */
export const RESP_SMART_FUSION = {
  /** Calidad (pico de autocorrelación 0–1) mínima para que una modalidad cuente */
  MIN_MODALITY_QUALITY: 0.30,
  /** Std máxima (rpm) entre modalidades para considerarlas en consenso (Karlen ~4 bpm) */
  AGREEMENT_STD_RPM: 4.0,
  /** Frecuencia de re-muestreo de la serie RR para RIFV (Hz) */
  RIFV_RESAMPLE_HZ: 4.0,
  /** Mínimo de intervalos RR para intentar la modalidad RIFV */
  RIFV_MIN_RR: 6,
  /** Escala de confianza cuando solo UNA modalidad está disponible */
  SINGLE_MODALITY_CONF_SCALE: 0.55,
  /** Escala de confianza cuando las modalidades DISCREPAN (especificidad Karlen) */
  DISAGREEMENT_CONF_SCALE: 0.30,
  /** Mínimo de muestras en una serie de modalidad para estimar */
  MIN_SERIES_SAMPLES: 24,
} as const;

