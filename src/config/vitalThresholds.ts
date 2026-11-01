/**
 * MEDICAL AND PHYSIOLOGICAL THRESHOLDS (Single Source of Truth)
 * 
 * Basado en estándares de la AHA (American Heart Association) 
 * y literatura de procesamiento de señales PPG.
 */

export const VITAL_THRESHOLDS = {
  // HEART RATE (BPM)
  HR: {
    MIN: 30,
    MAX: 220,
    PHYSIOLOGICAL_RR_MIN_MS: 270,
    PHYSIOLOGICAL_RR_MAX_MS: 2200,
    /** Ventana de plausibilidad del lag de autocorrelación en SpO2 (anti-armónicos) */
    PLAUSIBLE_MIN: 42,
    PLAUSIBLE_MAX: 210,
    /** HR de referencia cuando aún no hay medida al estimar el lag */
    DEFAULT_ESTIMATE: 75,
  },
  
  // BLOOD OXYGEN (SpO2) — modelo ratio-of-ratios cámara+flash (verde como proxy IR)
  SPO2: {
    MIN_VALID: 75,
    MAX_VALID: 100,
    R_VALUE_MIN: 0.1,
    R_VALUE_MAX: 2.5,
    /** Coeficientes del modelo cuadrático mejorado */
    R_MODEL_A: -3.5,
    R_MODEL_B: -7.5,
    R_MODEL_C: 104,
    DISPLAY_CAP: 100,
    R_HISTORY_SAMPLES: 15,
    MIN_PI_PERCENT: 0.02,
    MIN_RED_DC: 10,
    MIN_GREEN_DC: 5,
  },
  
  /** Geometría dedo: unificar punta (HR/SpO2) y almohadilla (PA) */
  PLACEMENT: {
    PAD_COVERAGE_MIN: 0.17,
    PAD_CV_MAX: 0.048,
    TIP_COVERAGE_MAX: 0.16,
    TIP_CV_MIN: 0.034,
    TIP_PI_MIN: 0.00045,
    BP_CYCLE_QUALITY_TIP: 0.24,
    BP_CYCLE_QUALITY_PAD: 0.28,
    BP_CYCLE_QUALITY_HYBRID: 0.26,
  },

  // BLOOD PRESSURE — rangos fisiológicos (AHA / supervivencia) + normalización morfológica PPG
  BP: {
    SYSTOLIC_MIN: 20,
    SYSTOLIC_MAX: 280,
    DIASTOLIC_MIN: 40,
    DIASTOLIC_MAX: 130,
    MAP_MIN: 50,
    MAP_MAX: 150,
    PP_MIN: 15,
    PP_MAX: 110,
    DIA_SYS_RATIO_MIN: 0.30,
    DIA_SYS_RATIO_MAX: 0.90,
    /** Fracción de PP atribuible a reflexión de onda (índice 0–1) */
    REFLECTION_PP_FRAC: 0.22,
    MIN_CYCLES: 2,
    MIN_BUFFER_SAMPLES: 90,
    STABILITY_FRAMES_HIGH: 20,
    FEATURE_QUALITY_HIGH: 72,
    FEATURE_QUALITY_MEDIUM: 36,
    /** Límites de forma de pulso (adimensional / ms) — no mmHg */
    FEATURE_NORM: {
      K_VALUE: [0.22, 0.58] as const,
      AREA_RATIO: [0.65, 2.5] as const,
      DECAY_LAMBDA: [0.0004, 0.006] as const,
      B_DIV_A: [-1.2, 1.4] as const,
      D_DIV_A: [-1.0, 0.85] as const,
      AGI: [-0.9, 2.2] as const,
      STIFFNESS_INDEX: [0.5, 24] as const,
      AUGMENTATION_INDEX: [3, 42] as const,
      V_MAX: [15, 120] as const,
      SUT_CYCLE_RATIO: [0.05, 0.42] as const,
      DIA_PHASE_RATIO: [0.15, 0.82] as const,
      PW50_CYCLE_RATIO: [0.1, 0.58] as const,
      DICROTIC_DEPTH: [0.05, 0.55] as const,
      RMSSD: [8, 120] as const,
      /** Harmonic Distortion: 0 = seno puro, 1 = impulso. Típico PPG saludable 0.15–0.60. */
      HARMONIC_DISTORTION: [0, 1] as const,
    },
    WEIGHTS: {
      RESISTANCE: { k: 0.15, ipa: 0.40, decay: 0.45 },
      COMPLIANCE: { stiff: 0.10, si: 0.30, aix: 0.28, vMax: 0.02, sutRatio: 0.30 },
      REFLECTION: { dDivA: 0.30, agi: 0.20, dicroticDepth: 0.30, stiffnessIndex: 0.20 },
    },
  },
  
  // SIGNAL QUALITY (SQI)
  QUALITY: {
    /** SQI mínimo para publicar BPM en UI (la onda puede verse antes) */
    MIN_FOR_HR: 10,
    /** Confianza mínima del ensemble para mostrar BPM en contacto inestable */
    MIN_ENSEMBLE_CONF_UNSTABLE: 0.12,
    MIN_ENSEMBLE_CONF_STABLE: 0.09,
    /** Confianza mínima del ensemble para emitir pico audible/visual */
    MIN_ENSEMBLE_CONF_FOR_PEAK: 0.12,
    /** Acuerdo Elgendi mínimo para alimentar arritmias */
    MIN_DETECTOR_AGREEMENT_ARRHYTHMIA: 0.55,
    MIN_FOR_CLINICAL: 55,
    /** SQI mínimo para solicitar el análisis IA (edge function analyze-vitals) */
    AI_ANALYSIS_MIN: 40,
    /** PI (AC/DC) mínimo para marcar contacto STABLE — cámara suele dar 0.001–0.008 al inicio */
    MIN_PI: 0.0009,
    MAX_MOTION: 0.75,
    MAX_JITTER_MS: 55,
    /**
     * Ratio de saturación del frame actual por encima del cual se marca
     * "clipping" (UI 3D/meter y política de guardado). Diferente de
     * `ROUTER.SATURATION_FRAME_RATIO` (fracción de frames saturados en ventana).
     */
    CLIPPING_SATURATION_RATIO: 0.15,
    /** Alpha del segundo EMA (doble suavizado) — menor = más filtro, menos latencia neta. */
    VITAL_EMA_SECONDARY: 0.08,
    /** Frames con dedo candidato antes de STABLE (≈0,53 s @ 30 fps) */
    STABLE_FRAMES_REQ: 16,
    /** EMA del SQI mostrado en UI (0–1 por frame) */
    DISPLAY_SQI_EMA_ALPHA: 0.2,
    /** Overlay diagnóstico — evita parpadeo VALID ↔ LOW_SIGNAL_QUALITY */
    DIAG_SQI_EMA_ALPHA: 0.14,
    DIAG_ENTER_LOW_SQI: 22,
    DIAG_EXIT_VALID_SQI: 26,
    DIAG_LOW_FRAMES_REQ: 10,
    DIAG_VALID_FRAMES_REQ: 4,
    /**
     * MICRO-MOVIMIENTO DEL DEDO DESDE LA SEÑAL (complementa al IMU). El IMU solo
     * capta que se mueva el teléfono; el micro-movimiento del dedo contra el lente
     * —artefacto dominante en PPG por cámara (~11 BPM de error, lit. 2019–2024)—
     * se ve como un ESCALÓN brusco del DC del rojo crudo entre frames, mucho mayor
     * que el incremento pulsátil (el pulso es lento: <1% del DC por frame). Se mapea
     * |ΔrawRed|/DC a un score [0..1] y se fusiona (max) con el motionScore del IMU
     * que alimenta el supresor de emisión (peakEmitMotionSuppress). Ajustado para tolerar
     * micro-movimientos naturales humanos (respiración, temblor fisiológico).
     */
    MOTION_DC_JUMP_DEADZONE: 0.12,  // Aumentado de 0.065 para tolerar micro-movimientos
    MOTION_DC_JUMP_SCALE: 0.08,     // Reducido de 0.15 para menor sensibilidad
    MOTION_SIGNAL_EMA_ALPHA: 0.08,  // Reducido de 0.15 para EMA más lenta, más estable
    /**
     * SQI POR SKEWNESS (Elgendi 2016, "Optimal SQI for PPG"): el índice de calidad
     * más fuerte. PPG limpio = skewness POSITIVA (subida sistólica abrupta → cola a
     * la derecha); ruido simétrico / corrupción por movimiento = skewness ≈0 o
     * negativa. Se usa como PENALIZACIÓN SUAVE (factor [FLOOR..1]) de la confianza
     * del ensemble, NO como bloqueo duro: una ventana ruidosa baja su confianza
     * (menos FP) pero un latido real (skew>HIGH) nunca se penaliza ni se pierde.
     * factor = FLOOR + (1−FLOOR)·clamp((skew−LOW)/(HIGH−LOW),0,1).
     */
    SKEWNESS_SQI_LOW: -0.3,
    SKEWNESS_SQI_HIGH: 0.2,
    SKEWNESS_SQI_FLOOR: 0.55,
    /**
     * SQI POR KURTOSIS (Elgendi 2016, complementario a skewness): mide la puntiagudez de la onda PPG. PPG limpio con sistole abrupta = kurtosis POSITIVA (leptocurtica); senal ruidosa o aplastada = kurtosis ~0 o negativa (platicurtica). Se usa como PENALIZACION SUAVE complementaria a skewness; peso menor (6 vs 14) porque Elgendi encontro skewness como predictor mas fuerte.
     * ESCALA: exceso de kurtosis (β₂−3, Fisher; 0 = gaussiana). El productor
     * (PPGSignalProcessor → computeWindowMoments) DEBE entregar exceso, nunca la
     * kurtosis cruda de Pearson β₂ (que saturaría este término en cualquier
     * ventana, incluido ruido puro). Convención compartida con utils/stats.ts.
     * factor = FLOOR + (1-FLOOR)*clamp((kurt-LOW)/(HIGH-LOW),0,1).
     */
    KURTOSIS_SQI_LOW: -0.5,
    KURTOSIS_SQI_HIGH: 1.0,
    KURTOSIS_SQI_FLOOR: 0.5,
    /**
     * HONESTIDAD DE LA ONDA: la altura mostrada se multiplica por la fuerza
     * pulsátil real = f(perfusión) × f(periodicidad). Por debajo del piso de
     * perfusión (ruido de objeto inerte) o sin periodicidad cardíaca → onda PLANA;
     * con perfusión + periodicidad reales (dedo) → onda completa. Ver waveHonesty.ts.
     */
    WAVE_PI_FLOOR: 0.0004,
    WAVE_PI_REF: 0.003,
    WAVE_PERIODICITY_REF: 0.25,

    /**
     * SQI SCORING WEIGHTS — Elgendi 2016 (Bioengineering 3(4):21)
     * Umbrales y escalas para el scoring SQI unificado en SignalQualityIndex.
     * Cada métrica se normaliza: clamp((value - FLOOR) / SCALE, 0, 1) * MAX_POINTS.
     * Todos los valores son específicos del dispositivo y ajustables.
     */
    SQI_SCORING: {
      /** PI mínimo absoluto para calidad > 0 (señal pulsátil mínima) */
      PI_FLOOR: 0.00008,
      /** Saturación hard gate: ratio > GATE → SQI = 5 */
      SATURATION_GATE: 0.8,
      /** PI offset: clamp((PI - OFFSET) / SCALE) */
      PI_SCORE_OFFSET: 0.00012,
      /** PI scale: clamp((PI - OFFSET) / SCALE) */
      PI_SCORE_SCALE: 0.002,
      /** SNR scoring floor */
      SNR_FLOOR: 0.12,
      /** SNR scoring scale */
      SNR_SCALE: 1.35,
      /** Periodicity scoring floor */
      PERIODICITY_FLOOR: 0.1,
      /** Periodicity scoring scale */
      PERIODICITY_SCALE: 0.38,
      /** Relative power scoring floor */
      RP_FLOOR: 0.15,
      /** Relative power scoring scale */
      RP_SCALE: 0.55,
      /** Motion penalty threshold (motion > threshold → penalty) */
      MOTION_PENALTY_THRESHOLD: 0.22,
      /** Motion penalty floor */
      MOTION_PENALTY_FLOOR: 0.55,
      /** Jitter penalty floor (ms) */
      JITTER_FLOOR_MS: 38,
      /** Jitter penalty scale (ms) */
      JITTER_SCALE_MS: 48,
      /** FPS floor: fps < FLOOR → low FPS penalty */
      FPS_FLOOR: 22,
      /** FPS penalty scale */
      FPS_SCALE: 3,
      /** Bonus: SNR must exceed this */
      BONUS_SNR_THRESHOLD: 0.55,
      /** Bonus: periodicity must exceed this */
      BONUS_PERIODICITY_THRESHOLD: 0.22,
      /** Bonus: PI must exceed this */
      BONUS_PI_THRESHOLD: 0.0005,
      /** Max penalty points from frame drops */
      DROP_PENALTY_MAX: 12,
      /** Frame drop ratio → penalty scale */
      DROP_RATIO_SCALE: 36,
    },
    /** PI mínimo para validación clínica (SQI >= MIN_FOR_CLINICAL) */
    CLINICAL_PI_MIN: 0.0012,
    /** SQI mínimo para mostrar vitales estimados (cámara+dedo, no certificable) */
    ADEQUATE_SQI: 12,
    /** PI mínimo para mostrar vitales estimados */
    ADEQUATE_PI: 0.00028,
  },

  /**
   * ACQUISITION STABILIZATION — fase inicial de colocación del dedo.
   *
   * Fusiona métricas ya calculadas por el pipeline (PI, periodicidad,
   * SQI, cobertura, movimiento) en una confianza suavizada [0..1] con
   * histéresis y dwell, produciendo un estado SEARCHING → STABILIZING →
   * READY y un progreso monótono para la UI. Evita el parpadeo de
   * "dedo sí/no" y entrega una lectura inicial firme.
   *
   * Base: la cámara y el AE tardan ~1–3 s en estabilizarse al apoyar el
   * dedo (frames iniciales ruidosos); un periodo de warm-up + persistencia
   * temporal del SQI es la práctica validada para PPG por smartphone.
   */

  ACQUISITION: {
    /** Frames mínimos con contacto antes de poder declarar READY (≈1,2 s @30 fps). */
    WARMUP_FRAMES: 36,
    /** Frames sostenidos sobre el umbral de entrada antes de pasar a READY (debounce). */
    READY_DWELL_FRAMES: 10,
    /** Frames bajo el umbral de salida antes de abandonar READY (debounce anti-parpadeo). */
    EXIT_DWELL_FRAMES: 8,
    /** Confianza para entrar en READY (histéresis alta). */
    CONF_ENTER_READY: 0.55,
    /** Confianza para salir de READY (histéresis baja). */
    CONF_EXIT_READY: 0.38,
    /** EMA de subida de la confianza (sube relativamente rápido). */
    CONF_ATTACK: 0.14,
    /** EMA de bajada de la confianza (cae lento → lectura firme, sin oscilar). */
    CONF_RELEASE: 0.05,
    /** Objetivos de normalización por métrica (rangos típicos cámara+dedo). */
    PI_TARGET: 0.0018,
    PERIODICITY_TARGET: 0.42,
    SQI_TARGET: 45,
    COVERAGE_TARGET: 0.15,
    /** Movimiento por encima del cual se penaliza la confianza (escala 0..1 del score). */
    MOTION_TOLERANCE: 0.6,
    /** Pesos de fusión (suman 1.0). */
    W_PI: 0.30,
    W_PERIODICITY: 0.28,
    W_SQI: 0.24,
    W_COVERAGE: 0.18,
    /** Suavizado del progreso UI: subida máxima por frame y caída lenta. */
    PROGRESS_MAX_RISE: 0.035,
    PROGRESS_DECAY: 0.02,
  },

  /**
   * ESTABILIZACIÓN POR CONVERGENCIA (criterio REAL, no timer).
   *
   * La señal NO está estable "por tiempo": está estable cuando la LECTURA DE HR
   * dejó de moverse (convergió) Y la calidad se sostiene. No revela la onda hasta
   * que la medición es confiable; el tiempo que tarda lo dicta la SEÑAL, no un reloj
   * (señal limpia → converge en pocos segundos; señal pobre → nunca converge →
   * no revela basura). Esto reemplaza el warm-up fijo (que se sentía simulado).
   *
   * READY = el BPM (suavizado, robusto a arritmia) se mantuvo dentro de un margen
   * estrecho durante una ventana mínima, con SQI/PI/periodicidad sostenidos y poco
   * movimiento. El progreso refleja el PEOR de los criterios (eslabón débil) → es
   * honesto: si la convergencia o la calidad no avanzan, el progreso se estanca.
   */
  STABILIZATION: {
    /** Ventana deslizante de BPM para medir convergencia (ms). */
    WINDOW_MS: 3600,
    /** Span temporal MÍNIMO de BPM válido y convergido antes de READY (ms). */
    MIN_WINDOW_MS: 1800,
    /** Muestras mínimas de BPM válido en la ventana. */
    MIN_SAMPLES: 18,
    /** Margen máx (max−min) del BPM en la ventana para considerarlo CONVERGIDO (bpm) — tolera HRV fisiológico. */
    BPM_SPREAD_MAX: 12,
    /** Frames de calidad sostenida (SQI/PI/periodicidad/movimiento) requeridos. */
    QUALITY_DWELL_FRAMES: 15,
    /** Umbrales de calidad instantánea (sostenidos durante el dwell). */
    MIN_SQI: 25,
    MIN_PI: 0.0008,
    MIN_PERIODICITY: 0.25,
    MAX_MOTION: 0.8,
    /** Suavizado del progreso (subida/bajada por frame). */
    PROGRESS_RISE: 0.06,
    PROGRESS_FALL: 0.02,
  },

  /**
   * RASTREO FACIAL rPPG (modo gimnasio) — tiers de movimiento/confianza del rostro.
   * Tres tiers con semántica distinta: diagnóstico (flag de salida), adaptación
   * de baseline DC y criterio de contacto estable.
   */
  GYM_FACE: {
    /** Tier diagnóstico: marca `motionArtifact` en la salida cuando el rostro se pierde. */
    MOTION_ARTIFACT_DIAG: 0.6,
    /** Tier de baseline: acelera la adaptación DC del canal ante movimiento. */
    MOTION_ARTIFACT_STRICT: 0.55,
    /** Movimiento máximo del rostro para considerar contacto estable. */
    MOTION_STABLE_MAX: 0.65,
    /** Confianza mínima del tracker facial para contacto estable. */
    CONF_STABLE_MIN: 0.50,
  },

  /**
   * ACONDICIONADOR ACTIVO DE SEÑAL (DSP en vivo): estabiliza la línea base y hace
   * denoise que PRESERVA los picos (edge-preserving). Trabaja la señal frame a frame.
   * Unidades en la escala de `pulseSource` (~±95). Ver activeStabilizer.ts.
   */
  ACTIVE_STAB: {
    /** EMA de la línea base (lenta: no se come el pulso, sí quita la deriva). */
    BASELINE_ALPHA: 0.012,
    /** Umbral de "flanco/pico": |Δ| por encima → se sigue (no se suaviza). */
    EDGE_THRESHOLD: 6,
    /** Suavizado mínimo en zona plana (peso a la muestra nueva con ruido chico). */
    ALPHA_MIN: 0.30,
  },

  /**
   * FUSIÓN ADAPTATIVA MULTI-CELDA POR PULSATILIDAD (Tiling & Aggregation, estado
   * del arte para PPG por cámara). Cada celda de la grilla ROI mantiene su señal
   * temporal; se puntúa por PULSATILIDAD real (AC/DC en banda cardíaca) y la señal
   * compuesta pondera más las celdas con pulso fuerte → robusto a colocación
   * imperfecta del dedo, optimiza la SNR inicial. Fallback seguro: sin info de
   * pulsatilidad (arranque) el realce es neutro = comportamiento por presencia actual.
   */
  TILE_FUSION: {
    /** Tamaño del ring de verde por celda (≈2 s @30 fps). */
    BUFFER_SIZE: 64,
    /** Muestras mínimas por celda antes de confiar en su pulsatilidad. */
    MIN_SAMPLES: 24,
    /** Cada cuántos frames se recalcula la pulsatilidad por celda (throttle). */
    THROTTLE_FRAMES: 8,
    /** Ganancia del realce: la mejor celda pesa (1+GAIN)× respecto a la de peor pulso. */
    BOOST_GAIN: 3.5,
  },

  /**
   * Arrhythmia / AF detection via weighted scoring over a multi-feature set.
   *
   * Sub-scores: clamp01((value - LO) / (HI - LO)) → [0,1].
   * Overall: weighted average of sub-scores.
   * Confidence: score ≥ MILD → "mild", ≥ MODERATE → "moderate", ≥ SEVERE → "severe".
   * Binary detection (callback): score ≥ DETECTION_THRESHOLD.
   */
  ARRHYTHMIA: {
    RR_WINDOW_SIZE: 10,
    MIN_INTERVALS: 9,
    MIN_SQI: 62,
    /**
     * FASES DE ARRANQUE (anti falsos positivos):
     *   0 – QUIET_PERIOD_MS (8 s): NADA. El sistema aún se asienta (AE/baseline/
     *     AGC); cualquier "irregularidad" aquí es transitorio de arranque, no
     *     arritmia. Estado UI: "CALIBRANDO...".
     *   QUIET – LEARNING_PERIOD_MS (8–18 s, warm-up de 10 s): el sistema YA está
     *     estable → se APRENDE el patrón rítmico normal del usuario (spread de RR)
     *     sin detectar. Estado UI: "APRENDIENDO RITMO...".
     *   ≥ LEARNING_PERIOD_MS (18 s): recién aquí se detectan arritmias REALES,
     *     usando el deadband personalizado aprendido en el warm-up.
     */
    QUIET_PERIOD_MS: 8_000,
    LEARNING_PERIOD_MS: 18_000,
    /**
     * DEADBAND ANTI-JITTER personalizado (causa raíz de FP en cámara: el jitter de
     * localización de pico ±1–2 muestras ≈ 33–66 ms satura pNN31/pNN325). Tras el
     * warm-up se aprende el spread normal del usuario (p90 de |RR−mediana|) y se fija
     * el piso = clamp(max(RR_JITTER_FLOOR_MS, p90·FACTOR), FLOOR, MAX). En detección,
     * todo RR a < piso de la mediana se colapsa a la mediana → el jitter normal
     * desaparece, las desviaciones grandes (arritmia real >100 ms) sobreviven.
     */
    RR_JITTER_FLOOR_MS: 70,
    LEARNED_FLOOR_FACTOR: 1.4,
    LEARNED_FLOOR_MAX_MS: 150,
    MIN_EVENT_INTERVAL_MS: 6000,
    OUTLIER_RATIO: 0.16,
    ABRUPT_RR_FRAC: 0.16,

    // ── Sub-score thresholds (LO = normal ceiling, HI = strong AF floor)
    RMSSD_LO: 28,
    RMSSD_HI: 80,
    CV_LO: 0.07,
    CV_HI: 0.18,
    PNN31_LO: 0.18,
    PNN31_HI: 0.50,
    PNN325_LO: 0.14,
    PNN325_HI: 0.40,
    PNN50_LO: 0.08,
    PNN50_HI: 0.30,
    TPR_TARGET: 0.67,
    SHANNON_LO: 1.80,
    SHANNON_HI: 3.50,
    SAMPEN_LO: 0.50,
    SAMPEN_HI: 1.50,
    OUTLIER_LO: 1,
    OUTLIER_HI: 5,
    ABRUPT_LO: 1,
    ABRUPT_HI: 5,
    RRVAR_LO: 0.07,
    RRVAR_HI: 0.25,

    // ── Feature weights (RMSSD..RRVAR suman 1.0; ECTOPY se añade y se renormaliza)
    W_RMSSD: 0.15,
    W_CV: 0.10,
    W_PNN31: 0.20,
    W_PNN325: 0.20,
    W_PNN50: 0.05,
    W_TPR: 0.05,
    W_SHANNON: 0.05,
    W_SAMPEN: 0.10,
    W_OUTLIER: 0.05,
    W_ABRUPT: 0.03,
    W_RRVAR: 0.02,
    /** Latidos prematuros (ectopia): peso del sub-score en el total. */
    W_ECTOPY: 0.12,

    /**
     * Latidos prematuros (PVC/PAC) — firma fisiológica "acoplamiento corto +
     * pausa compensatoria": un latido adelantado seguido de una pausa, cuya
     * suma se aproxima a 2× el RR basal (PVC: pausa completa; PAC: incompleta).
     * Umbrales conservadores para no confundir el jitter de detección de picos
     * con extrasístoles reales.
     */
    PREMATURE_SHORT_FRAC: 0.75,
    PREMATURE_COMP_MIN: 1.10,
    PREMATURE_PAIR_TOL: 0.18,
    /** ≥ este nº de prematuros en la ventana → arritmia (ectopia frecuente: trigeminismo+). */
    ECTOPY_MIN_FLAG: 3,
    /** Saturación del sub-score de ectopia. */
    ECTOPY_HI: 3,
    /**
     * Confirmación temporal: la arritmia debe SOSTENERSE este tiempo (ms) antes
     * de marcarse, para rechazar falsos positivos transitorios (jitter, un latido
     * mal detectado). Una arritmia real (FA, ectopia frecuente) es persistente.
     */
    ARRHYTHMIA_CONFIRM_MS: 2500,

    // ── Score cutoffs
    MILD_THRESHOLD: 0.30,
    MODERATE_THRESHOLD: 0.45,
    SEVERE_THRESHOLD: 0.65,
    DETECTION_THRESHOLD: 0.50,

    // ── Noise rejection (rejectNoisePattern) ──
    NOISE_REJECTION: {
      /** All intervals < this threshold → noise (ms) */
      ALL_SHORT_MS: 450,
      /** Median < this threshold → check CV (ms) */
      MEDIAN_SHORT_MS: 450,
      /** CV > this threshold → noise */
      CV_EXTREME: 0.30,
      /** Successive diffs > this count → large (ms) */
      LARGE_DIFF_MS: 50,
      /** Median < this AND large fraction > threshold → noise (ms) */
      MEDIAN_SATURATION_MS: 500,
      /** Fraction of large diffs → saturation */
      LARGE_FRACTION: 0.90,
    },
  },

  // FINGER + ROI (cámara trasera + dedo; hemoglobina + pulsación temporal)
  // NOTA: umbrales relajados para tolerar dedo no perfectamente centrado
  // (ROI más grande, centerBias más plano, tiles más permisivos)
  // ENSEMBLE: detección multi-métrica universal (brightness + coverage + histogram + temporal variance)
  FINGER: {
    /** Fracción del lado corto del frame usada como ROI cuadrado central. */
    ROI_SIZE_FRACTION: 0.82,
    ROI_CENTER_BIAS_MULT: 0.50,
    ROI_CENTER_BIAS_MIN: 0.50,
    TILE_BRIGHTNESS_OFFSET: 82,
    MIN_RED_INTENSITY: 36,
    MIN_RED_DOMINANCE: 5,
    MIN_RG_RATIO: 1.00,
    ENSEMBLE_FINGER_THRESHOLD: 0.50,
    MIN_COVERAGE: 0.09,
    /** R/B mínimo — dedo absorbe azul; flash sin dedo suele fallar esto */
    HEMOGLOBIN_MIN_RB: 1.15,
    /** Veto por ambigüedad: rojo apenas dominante en ambos ratios */
    HEMOGLOBIN_AMBIGUOUS_RG: 1.14,
    HEMOGLOBIN_AMBIGUOUS_RB: 1.28,
    /** Veto "escena brillante": G/B altos con dominancia baja */
    HEMOGLOBIN_BRIGHT_G: 95,
    HEMOGLOBIN_BRIGHT_B: 80,
    HEMOGLOBIN_BRIGHT_MAX_DOMINANCE: 30,
    /** Endurecimiento por intensidad total alta */
    HEMOGLOBIN_STRONG_TOTAL: 200,
    HEMOGLOBIN_STRONG_MIN_RB: 1.38,
    HEMOGLOBIN_MED_TOTAL: 120,
    HEMOGLOBIN_MED_MIN_RB: 1.42,
    HEMOGLOBIN_MED_MIN_RG: 1.2,
    /** Adquisición estricta */
    ACQUIRE_RB_STRICT: 1.2,
    ACQUIRE_INTENSITY_MIN: 68,
    ACQUIRE_INTENSITY_MAX: 780,
    ACQUIRE_SMOOTHED_FINGER_MIN: 0.14,
    /** Umbrales de firma parcial (fingerContactSignature.hasFingerHemoglobinSignature) */
    ACQUIRE_SOFT_INTENSITY_MIN: 52,
    ACQUIRE_SOFT_FINGER_SCORE_ROI: 0.18,
    ACQUIRE_MAX_MOTION_SOFT: 0.90,
    /** Mantener contacto */
    MAINTAIN_MIN_RED: 28,
    MAINTAIN_RG: 1.03,
    MAINTAIN_RB: 1.10,
    MAINTAIN_DOMINANCE: 5.0,
    MAINTAIN_COVERAGE: 0.065,
    /** Mantener por PI cuando la firma RGB falla un frame */
    PULSE_HOLD_MIN_PI: 0.00030,
    PULSE_HOLD_MIN_RED: 28,
    PULSE_HOLD_RG: 1.03,
    PULSE_HOLD_RB: 1.05,
    PULSE_HOLD_COVERAGE: 0.080,
    PULSE_HOLD_MAX_MOTION: 0.80,
    /** Pulsación ROI (CV de rawRed) — tercera vía de adquisición */
    ROI_PULSE_BUFFER: 24,
    ROI_PULSE_MIN_SAMPLES: 12,
    /** Solo para mantener contacto ya adquirido (no adquisición inicial) */
    ROI_RED_CV_MIN: 0.036,
    PULSATILE_ACQUIRE_MIN_RED: 26,
    PULSATILE_ACQUIRE_RG: 1.02,
    PULSATILE_ACQUIRE_RB: 1.05,
    PULSATILE_ACQUIRE_COVERAGE: 0.075,
    PULSATILE_ACQUIRE_MIN_DOMINANCE: 4.4,
    /** Clasificación por tile (ROI 5×5) — umbrales relajados para tolerar dedo parcial/ladeado */
    TILE_MIN_RED: 24,
    TILE_MIN_TOTAL: 44,
    TILE_MIN_DOMINANCE: 3,
    TILE_MIN_RG: 1.04,
    TILE_MIN_COMBINED_SCORE: 0.21,
    TILE_DOMINANCE_SCORE_OFFSET: 5,
    MIN_FINGER_TILES_FOR_WEIGHTING: 2,
    FINGER_CONFIRM_FRAMES: 5,
    /**
     * Escena dedo-sobre-lente (fingerSceneClassifier.isFingerOnLensScene):
     * dedo parcial/ladeado con firma validada.
     */
    LENS_SCENE_MIN_TOTAL: 48,
    LENS_SCENE_MAX_TOTAL: 520,
    LENS_SCENE_MIN_RB: 1.14,
    LENS_SCENE_MIN_RG: 1.05,
    LENS_SCENE_MIN_DOMINANCE: 10,
    LENS_SCENE_MIN_COVERAGE: 0.11,
    LENS_SCENE_MIN_FINGER_SCORE: 0.14,
    LENS_SCENE_MIN_SNAP_COVERAGE: 0.1,
    /**
     * Rubric del ensemble de contacto (fingerContactSignature.computeFingerEnsemble):
     * puntuaciones por criterio y pesos finales.
     */
    ENSEMBLE: {
      /** Brillo: suma RGB normalizada /255 * BRIGHTNESS_NORM_DIVISOR */
      BRIGHTNESS_NORM_DIVISOR: 3,
      BRIGHTNESS_FULL: 0.5,
      BRIGHTNESS_PARTIAL: 0.25,
      BRIGHTNESS_PARTIAL_SCORE: 0.5,
      BRIGHTNESS_LOW_SCALE: 0.3,
      /** Cobertura */
      COVER_FULL: 0.7,
      COVER_PARTIAL: 0.4,
      COVER_PARTIAL_SCORE: 0.7,
      COVER_LOW_SCALE: 0.4,
      /** Histograma (bins ocupados / altura del pico) */
      HIST_BINS_STRONG: 60,
      HIST_PEAK_STRONG: 0.12,
      HIST_BINS_MED: 100,
      HIST_PEAK_MED: 0.08,
      HIST_SCORE_MED: 0.6,
      HIST_SCORE_DEFAULT: 0.3,
      /** Estabilidad temporal (|Δ| medio entre frames / 255) */
      TEMP_STABLE_MAX: 0.015,
      TEMP_SOFT_MAX: 0.03,
      TEMP_NOISY_MAX: 0.05,
      TEMP_SCORE_SOFT: 0.6,
      TEMP_SCORE_NOISY: 0.3,
      TEMP_SCORE_UNSTABLE: 0.1,
      /** Pesos finales */
      W_BRIGHTNESS: 0.30,
      W_COVERAGE: 0.30,
      W_HISTOGRAM: 0.20,
      W_TEMPORAL: 0.20,
    },
  },

  /**
   * REINICIO POR PÉRDIDA/REGANANCIA DE CONTACTO (frame-gates @ ~30 fps).
   * Fuente única consumida por useHeartBeatProcessor y useSignalRouter — antes
   * estaban hardcodeados y desalineados en cada hook. Tolerantes a parpadeos
   * breves: un artefacto corto no corta la detección ni obliga a re-ritmar.
   */
  CONTACT: {
    /** useHeartBeatProcessor: ~1,1 s sin dedo → re-adquisición SUAVE de picos */
    SOFT_RESET_FRAMES: 33,
    /** useHeartBeatProcessor: ~1,6 s sin dedo → reset COMPLETO del procesador */
    HARD_RESET_FRAMES: 48,
    /** useSignalRouter: NO_CONTACT sostenido → reset de sesión de dedo */
    SESSION_RESET_FRAMES: 25,
    /** useSignalRouter: frames sin contacto previos para que un re-contacto dispare reset */
    REGAIN_RESET_MIN_FRAMES: 30,
    /** useSignalRouter: frames con dedo sin BPM → re-adquisición de picos */
    STALE_PEAK_REACQUIRE_FRAMES: 40,
    /** useSignalRouter: frames con dedo sin BPM → reset agresivo de SpO2/BP */
    STALE_NO_BPM_FRAMES: 90,
    /** useSignalRouter: frames de cero/inestable antes de limpiar todo el estado */
    UNSTABLE_ZERO_THRESHOLD_FRAMES: 60,
  },

  /**
   * ORQUESTACIÓN DEL ROUTER (useSignalRouter): cadencia de procesamiento DSP,
   * throttles de push a estado React (evitan rerenders por frame) y knobs de
   * gating que NO viven en el path de detección. Cero efecto sobre la matemática
   * de la señal; solo controlan frecuencia de actualización de UI y umbrales de
   * conteo de artefactos.
   */
  ROUTER: {
    /** Procesar DSP de vitals cada N frames de señal */
    VITALS_PROCESS_EVERY_N_FRAMES: 3,
    /** Throttles de push a estado React (ms) */
    HR_PUSH_THROTTLE_MS: 80,
    VITALS_PUSH_THROTTLE_MS: 300,
    RR_PUSH_THROTTLE_MS: 250,
    DIAG_PUSH_THROTTLE_MS: 200,
    /** Duración del marcador de latido en UI (ms) */
    BEAT_MARKER_MS: 300,
    /** Cooldown entre toasts de señal sospechosa (ms) */
    SANITY_TOAST_COOLDOWN_MS: 5000,
    /** Ratio de frames saturados/subexpuestos para contabilizar artefacto */
    SATURATION_FRAME_RATIO: 0.75,
    UNDEREXPOSURE_FRAME_RATIO: 0.82,
    /** Escala y piso del PI mínimo aplicados en evaluateMeasurementReadiness */
    PI_MIN_READINESS_SCALE: 0.18,
    PI_MIN_READINESS_FLOOR: 0.04,
    /** Confianza mínima del ensemble para alimentar arritmia desde el router */
    ARRHYTHMIA_MIN_CONF: 0.15,
  },
};

export const CALIBRATION_CONFIG = {
  EXPIRATION_DAYS: 30,
};
