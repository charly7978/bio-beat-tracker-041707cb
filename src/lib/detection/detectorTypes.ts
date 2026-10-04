/**
 * TIPOS PUROS DE DETECCIÓN — Sin lógica, sin imports de valores.
 *
 * POR QUÉ ESTE ARCHIVO ESTÁ SEPARADO. Solo declara tipos, que TypeScript
 * borra al compilar. Eso lo hace APTO PARA CERRAR CICLOS DE IMPORTACIÓN: un
 * detector puede importar de aquí sin arrastrar ninguna evaluación en tiempo
 * de ejecución. El ciclo existía porque `contracts.ts` reexporta
 * `aboyDetect` y el detector necesitaba los tipos de `contracts`; con el
 * reexport en medio, `aboyDetect` llegaba a ser `undefined`.
 */

/** Identidad del detector. Un voto por detector, nunca por implementación. */
export type DetectorId = 'aboy' | 'elgendi' | 'morphology';

/** Ventana de señal que recibe un detector. */
export interface DetectorWindow {
  /** Señal en banda cardíaca, centrada cerca de cero. */
  signal: Float32Array;
  timestampsMs: Float64Array;
  samplingRateHz: number;
  /**
   * Frecuencia cardíaca estimada en la ventana, si se conoce. Aboy la usa
   * para elegir la banda de los filtros: decide con el contexto de la señal
   * en vez de con un umbral local.
   */
  hrHintBpm?: number;
  sqi?: number;
}

/** Lo que un detector produce: dónde vio picos y cuánto se cree. */
export interface DetectorVerdict {
  id: DetectorId;
  /** Índices de los picos sistólicos dentro de `window.signal`. */
  peaks: number[];
  /**
   * Timestamp de cada pico, en el mismo orden que `peaks`.
   *
   * Existe porque el consenso empareja por TIEMPO, no por índice: dos
   * detectores pueden tener ventanas de análisis distintas y sus índices no
   * son comparables directamente.
   */
  peakTimes?: number[];
  /**
   * Confianza PROPIA 0..1 según su criterio interno. NO es la confianza
   * final: esa la calcula el consenso combinando los detectores. Publicar
   * una sola confianza por detector es lo que hacía imposible saber si
   * había acuerdo real o no.
   */
  selfConfidence: number;
  /** Coste en ms, para el diagnóstico de rendimiento en dispositivo. */
  elapsedMs: number;
  /** Por qué no produjo picos, si no produjo. Trazabilidad. */
  reason?: 'OK' | 'INSUFFICIENT_WINDOW' | 'NO_PEAKS' | 'UNSUPPORTED';
}

/**
 * Señal con verdad conocida. Solo la usan los tests: el pipeline real nunca
 * la recibe. Es lo que hace que "el detector funciona" sea un número y no
 * una opinión.
 */
export interface DetectionFixture {
  signal: Float32Array;
  timestampsMs: Float64Array;
  samplingRateHz: number;
  /** Índices donde realmente hay un latido: la REFERENCIA. */
  peakIndices: number[];
}

/** Métricas de un detector contra la verdad conocida. */
export interface DetectionScore {
  /** Verdices positivos: picos detectados que corresponden a uno real. */
  truePositives: number;
  /** Falsos positivos: picos detectados donde no hay latido. */
  falsePositives: number;
  /** Falsos negativos: latidos reales no detectados. */
  falseNegatives: number;
  precision: number;
  recall: number;
  /** Media armónica de precisión y recall. La métrica que manda. */
  f1: number;
}

/** Un voto de un detector sobre un pico concreto. */
export interface BeatVote {
  /** Índice del pico en la ventana original. */
  index: number;
  /** Timestamp del pico. */
  timeMs: number;
  /** Qué detectores lo vieron. Un mismo ID no puede repetirse. */
  detectors: DetectorId[];
}

/** Un latido aceptado por consenso, con su evidencia trazable. */
export interface ConsensusBeat extends BeatVote {
  /**
   * Fracción de detectores que lo vieron, 0..1.
   *
   * ESTE NÚMERO ES LA MÉTRICA QUE FALTAVA. Antes, `PeakDetectionEnsemble`
   * calculaba el "acuerdo" como `picos_salidos / picos_del_propio_detector`,
   * que vale 1 por construcción: la confianza se validaba a sí misma. Aquí
   * cuenta cuántos detectores INDEPENDIENTES nominaron el mismo pico, y con
   * un solo detector vale 1/2 — nunca 1 por definición.
   */
  agreement: number;
  /** 0..1: la fuerza de la forma de onda alrededor del pico. */
  morphologyScore: number;
  /**
   * Confianza final, 0..1. Nunca 1 por construcción: combina el acuerdo y
   * la morfología, con techo en 0.95.
   */
  confidence: number;
  /** Por qué se descartó, si se descartó. Trazabilidad completa. */
  rejectedReason?: string;
}

export interface ConsensusResult {
  beats: ConsensusBeat[];
  /** Cuántos picos vio cada detector. */
  participation: Record<DetectorId, number>;
  /** Acuerdo medio de los picos aceptados, 0..1. */
  meanAgreement: number;
  /**
   * true si los detectores convergen. La detección de arritmia se gatea con
   * esto: una arritmia "detectada" con detectores discrepando es un falso
   * positivo, y es peor que no avisar.
   */
  converged: boolean;
  reason: 'OK' | 'INSUFFICIENT_WINDOW' | 'NO_CONSENSUS' | 'LOW_QUALITY';
}
