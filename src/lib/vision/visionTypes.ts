/**
 * TIPOS CANÓNICOS DE VISIÓN — fuente única de verdad de la capa geométrica.
 *
 * POR QUÉ EXISTE ESTE MÓDULO. La guía de colocación deja de apoyarse en
 * heurísticas de color y pasa a apoyarse en geometría real (landmarks de mano y
 * de rostro inferidos on-device). Esa geometría cruza varias fronteras —el
 * tracker, la geometría pura, el mapper de guía y el procesador de señal— y
 * cada una necesita el MISMO contrato. Definirlo una sola vez aquí es lo que
 * impide que dos capas acaben discrepando sobre qué es "centrado" o qué
 * significa una confianza.
 *
 * LA REGLA QUE GOBIERNA TODO LO DEMÁS. Estos tipos describen GEOMETRÍA, nunca
 * veredictos clínicos. Ninguno de ellos transporta una lectura de pulso: el ML
 * no produce valores, solo ayuda a colocar el sensor. La validación de señal
 * (hemoglobina, pulsatilidad, modelo de contacto) sigue siendo la única
 * autoridad, y por eso `VisionContactHint` se documenta explícitamente como
 * evidencia DÉBIL que nunca puede validar por sí sola.
 *
 * NOTA DE IMPLEMENTACIÓN. Las coordenadas `x,y` están normalizadas a [0,1] del
 * frame, mientras que `z` conserva la semántica de MediaPipe: es una
 * profundidad relativa donde un valor MENOR significa más cerca de la cámara.
 * Esa asimetría es deliberada — es la del proveedor del modelo — y se
 * documenta aquí para que nadie la reinterprete por error como píxeles.
 */

/** Backend con el que se ejecuta la inferencia. */
export type VisionDelegate = 'GPU' | 'CPU';

/**
 * Estado del subsistema de visión.
 *
 * `DEGRADED` y `DISABLED` NO son errores: son estados honestos. `DEGRADED`
 * significa que la geometría sigue disponible pero con limitaciones (por
 * ejemplo, se cayó a CPU o la inferencia se pasó del presupuesto); `DISABLED`
 * significa que no hay geometría en absoluto y la guía vuelve a las
 * heurísticas clásicas. En ambos casos la medición continúa: la geometría es
 * una ayuda, jamás un requisito para medir.
 */
export type VisionStatus = 'UNLOADED' | 'LOADING' | 'READY' | 'DEGRADED' | 'DISABLED';

/** Causa tipada de una degradación. Se registra para diagnóstico, no se oculta. */
export type VisionDegradationReason =
  | 'NO_WEBGL'
  | 'MODEL_LOAD_FAIL'
  | 'CONTEXT_LOST'
  | 'PERF_BUDGET'
  | 'OFFLINE_MISSING_ASSET';

export interface VisionDegradation {
  reason: VisionDegradationReason;
  /** Texto legible para el log y el panel de diagnóstico. */
  detail: string;
}

/**
 * Punto normalizado del frame.
 *
 * `x`,`y` ∈ [0,1] relativos al ancho/alto del frame. `z` es profundidad
 * relativa (menor = más cerca), en la escala del modelo: NO es una distancia
 * física y no debe convertirse a milímetros.
 */
export interface NormalizedPoint {
  x: number;
  y: number;
  z: number;
}

/**
 * Resultado de geometría de mano para un frame.
 *
 * `landmarks` son los 21 puntos en el orden canónico de MediaPipe:
 *   0 = muñeca
 *   1–4 = pulgar (CMC, MCP, IP, punta)
 *   5–8 = índice (MCP, PIP, DIP, punta)
 *   9–12 = medio
 *   13–16 = anular
 *   17–20 = meñique
 * El orden importa: la geometría de la yema (puntos 4, 8, 12, 16, 20) se
 * deriva de índices concretos, no de vecinos más cercanos.
 */
export interface HandVisionFrame {
  present: boolean;
  handedness: 'Left' | 'Right' | 'Unknown';
  /** Confianza de la clasificación de lateralidad, 0..1. */
  handednessScore: number;
  landmarks: readonly NormalizedPoint[];
  /**
   * Escala de `worldLandmarks` (metros del modelo): proxy adimensional de
   * distancia. Se usa para saber si la mano se aleja del sensor, nunca como
   * medida física.
   */
  worldScale: number;
  detectionConfidence: number;
  trackingConfidence: number;
  /**
   * `true` si este frame es EXTRAPOLACIÓN entre dos inferencias reales (el ROI
   * se predice para que la guía no vaya a tirones). Un consumidor que necesite
   * certeza estricta debe ignorar los frames predichos.
   */
  predicted: boolean;
  timestampMs: number;
}

/**
 * Resultado de geometría de rostro para un frame.
 *
 * `keypoints` son los 6 puntos de BlazeFace en su orden canónico:
 *   0 = ojo derecho, 1 = ojo izquierdo, 2 = punta de la nariz,
 *   3 = centro de la boca, 4 = oreja derecha, 5 = oreja izquierda.
 * Estos seis puntos bastan para estimar la pose de la cabeza, que es lo que
 * permite ponderar la región rPPG por frontalidad.
 */
export interface FaceVisionFrame {
  present: boolean;
  /** Confianza de la detección, 0..1. */
  score: number;
  /**
   * Caja del rostro NORMALIZADA [0,1].
   *
   * El paquete entrega la bounding box en PÍXELES; la normalización se hace en
   * el tracker, de modo que todo el resto del sistema trabaja en la misma
   * unidad. Mezclar ambas unidades sería una fuente silenciosa de errores de
   * escala (una cara "correcta" a 640 px sería 640× "demasiado grande").
   */
  box: { x: number; y: number; w: number; h: number };
  keypoints: readonly NormalizedPoint[];
  pose: HeadPose;
  /** `true` si es extrapolación entre inferencias (ver `HandVisionFrame`). */
  predicted: boolean;
  timestampMs: number;
}

/**
 * Pose de la cabeza en grados, derivada de los 6 keypoints faciales.
 *
 * `yaw` positivo = giro hacia la derecha del sujeto; `pitch` positivo = mirada
 * hacia arriba; `roll` positivo = inclinación en el sentido de las agujas.
 * `confidence` cae cuando la geometría de los keypoints es ambigua (perfil
 * extremo, oclusión): un valor bajo debe interpretarse como "no fiarse de la
 * pose", nunca como "pose correcta".
 */
export interface HeadPose {
  yaw: number;
  pitch: number;
  roll: number;
  confidence: number;
}

/**
 * Puntuación geométrica del dedo. Todos los campos van en [0,1].
 *
 * Son descriptores INDEPENDIENTES, no una decisión: `overall` los fusiona para
 * la guía, pero cada campo sigue visible para poder explicar POR QUÉ la guía
 * dice lo que dice. Sin esa separación, un usuario con la yema descentrada y
 * otro con el dedo tembloroso recibirían el mismo mensaje.
 */
export interface FingerGeometryScore {
  /** Área del bbox de la mano / área del frame. */
  coverage: number;
  /** 1 = la yema está centrada en el encuadre. */
  centering: number;
  /** Apertura de la yema: proxy de presión sostenida (no de presión real). */
  spread: number;
  /** 1 = mano quieta; EMA de la velocidad de los landmarks. */
  stability: number;
  /** 1 = la yema mira hacia la lente. */
  pulpFacing: number;
  /** Fusión ponderada de los anteriores. Solo geometría. */
  overall: number;
}

/** Puntuación geométrica del rostro. Todos los campos van en [0,1]. */
export interface FaceGeometryScore {
  /** Fracción del encuadre objetivo que ocupa la cara. */
  boxFill: number;
  /** 1 = de frente; penaliza yaw/pitch. */
  frontality: number;
  /** 1 = rostro quieto. */
  stability: number;
  /** 1 = ojos abiertos. Un parpadeo NO invalida: solo pondera. */
  eyeOpenness: number;
  overall: number;
}

/**
 * Semilla de ROI derivada de geometría.
 *
 * Es una PROPUESTA, no una orden: el procesador la usa como prior inicial de su
 * selector de ROI, y la evidencia de señal sigue mandando. Si la semilla choca
 * con lo que la señal dice, gana la señal.
 */
export interface VisionRoiSeed {
  kind: 'finger' | 'face-forehead' | 'face-cheeks';
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  confidence: number;
  timestampMs: number;
}

/**
 * Evidencia geométrica para el modelo de contacto.
 *
 * ESTE ES EL TIPO DEL QUE DEPENDE LA HONESTIDAD DEL PRODUCTO. La geometría
 * entra en la decisión de contacto como un término DÉBIL y CONJUNTIVO: puede
 * exigir más evidencia antes de declarar un contacto óptimo, pero no puede
 * declararlo por sí sola. Un dedo perfectamente colocado delante de una lente
 * limpia, sin sangre pulsátil debajo, no es un contacto válido — y este tipo no
 * permite expresar lo contrario.
 */
export interface VisionContactHint {
  geometryOverall: number;
  status: VisionStatus;
  timestampMs: number;
}

/** Clasificación de la procedencia de la evidencia en una decisión de contacto. */
export type VisionEvidenceReason =
  | 'GEOMETRY_ONLY'
  | 'SIGNAL_ONLY'
  | 'BOTH'
  | 'INSUFFICIENT';

/**
 * Resultado de la fusión de evidencia. Es explícito y auditable a propósito:
 * guarda el posterior y la razón, de modo que un veredicto pueda explicarse
 * después sin volver a calcularlo.
 */
export interface VisionEvidenceResult {
  /** Log-odds posterior del contacto. */
  posterior: number;
  /** ¿La evidencia conjunta permite declarar contacto óptimo? */
  decided: boolean;
  reason: VisionEvidenceReason;
}

/**
 * Intervalo de confianza CALIBRADO del pulso.
 *
 * `calibrated` es el número de muestras de calibración disponibles. Cuando es 0
 * el intervalo NO está calibrado y no debe mostrarse: un intervalo inventado
 * sería exactamente el tipo de precisión falsa que este producto rechaza.
 */
export interface HrInterval {
  low: number;
  high: number;
  /** Cobertura empírica objetivo, p. ej. 0.9. */
  coverage: number;
  calibrated: number;
}
