/**
 * VEREDICTO DE COLOCACIÓN DEL DEDO — fuente de verdad canónica.
 *
 * Módulo puro: sin canvas, sin reloj, sin estado, sin efectos. Solo funciones
 * deterministas sobre medidas ya calculadas por el pipeline.
 *
 * POR QUÉ EXISTE
 * El `ensemble` de `fingerContactSignature` mide textura DC + quietud. Una
 * pared iluminada, un móvil apoyado en una mesa o una superficie uniforme sin
 * dedo puntúan ALTO, porque "brillante, quieto y uniforme" es exactamente el
 * caso ideal de ese score. Cuatro `return true` en `fingerSceneClassifier`
 * convertían ese score en llave maestra y la UI declaraba "PERFECTO" sin un
 * solo ciclo cardíaco medido.
 *
 * QUÉ CAMBIA
 * El veredicto se deriva de SEIS EJES medidos, y `OPTIMAL` exige que TODOS
 * estén en tolerancia. `pulsatility` es condición necesaria: sin componente AC
 * en frecuencia cardíaca la app nunca dice "perfecto". Ningún término puede
 * promover el veredicto en solitario — los atajos pasan a ser aceleradores
 * dentro de las compuertas, nunca sustitutos de la evidencia.
 *
 * Los valores ya canónicos (PI, CV, dominancia, R/G, R/B) se leen de
 * VITAL_THRESHOLDS. Las tolerancias de GEOMETRÍA (oclusión del anillo,
 * descentramiento, saturación, movimiento) son nuevas y viven aquí documentadas.
 */

import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { clamp } from '@/utils/math';

export type PlacementVerdictId = 'ABSENT' | 'ALIGNING' | 'OPTIMAL';
export type AxisTone = 'ok' | 'warn' | 'bad';
export type PlacementAxisId =
  | 'occlusion'
  | 'centering'
  | 'pressure'
  | 'pulsatility'
  | 'chroma'
  | 'stability';

/** Un eje medido del veredicto. La UI dibuja un anillo por eje. */
export interface PlacementAxis {
  id: PlacementAxisId;
  /** Etiqueta corta para tooltip/accesibilidad. */
  label: string;
  /** Valor normalizado del eje [0..1] para el anillo de alineación. */
  value: number;
  /** Rango tolerable del eje en su unidad nativa. */
  min: number;
  max: number;
  /** ¿Está dentro de tolerancia? */
  ok: boolean;
  tone: AxisTone;
  /** Instrucción accionable si este eje bloquea el veredicto. */
  instruction: string;
}

export interface PlacementVerdict {
  verdict: PlacementVerdictId;
  axes: PlacementAxis[];
  /** Eje bloqueante de mayor prioridad; null si OPTIMAL. */
  blocking: PlacementAxis | null;
  /** Titular para el hero de la fase. */
  headline: string;
  tone: AxisTone;
  /** Confianza [0..1]: fracción de ejes en tolerancia. */
  confidence: number;
}

/** Medidas de entrada. Todas producidas por el pipeline; ninguna se recalcula aquí. */
export interface PlacementMeasurements {
  /** Fracción [0..1] del anillo perimetral del ROI que ocluye (oscuro). */
  occlusionScore: number;
  /** Descentramiento del núcleo iluminado, normalizado [-1..1] por eje. */
  centroidDx: number;
  centroidDy: number;
  /** Fracción [0..1] de píxeles recortados en 255 (presión/flash saturando). */
  saturationRatio: number;
  /** Fracción [0..1] de píxeles bajo el piso de exposición. */
  underexposureRatio: number;
  /** Índice de perfusión (componente AC normalizada). */
  perfusionIndex: number;
  /** Periodicidad espectral [0..1] de la señal ROI. */
  periodicidad: number;
  /** Coeficiente de variación del rawRed del ROI. */
  roiRedCv: number;
  /** Dominancia del rojo: r − (g+b)/2. */
  redDominance: number;
  /** Cocientes de hemoglobina. */
  rg: number;
  rb: number;
  /** Varianza temporal de luminancia (movimiento). */
  motionVariance: number;
}

/**
 * Tolerancias. Los valores fisiológicos se toman de la config canónica; las
 * geometrías de colocación se definen aquí con su justificación.
 */
export const PLACEMENT_VERDICT_TOLERANCES = {
  /**
   * Fracción mínima del anillo perimetral del ROI que debe estar ocluido.
   * Una yema centrada tapa el borde; si el anillo sigue brillante hay fuga de
   * luz (media luna deslumbrante) o no hay nada delante.
   */
  OCCLUSION_MIN: 0.55,
  /** Por debajo de esto el ROI no tiene objeto oclusor: no hay dedo. */
  OCCLUSION_ABSENT: 0.22,
  /** Descentramiento máximo admisible del núcleo respecto al centro del lente. */
  CENTERING_MAX_OFFSET: 0.34,
  /** Saturación máxima antes de invalidar (presión excesiva o flash clipping). */
  SATURATION_MAX: 0.06,
  /** Subexposición máxima tolerable. */
  UNDEREXPOSURE_MAX: 0.45,
  /** PI bajo el que la presión se considera insuficiente. */
  PRESSURE_SOFT_PI_MIN: 0.00035,
  /** Piso de componente AC para declarar OPTIMAL (condición necesaria). */
  PI_MIN: VITAL_THRESHOLDS.QUALITY.ADEQUATE_PI,
  /** Periodicidad mínima para OPTIMAL (umbral canónico del scoring SQI). */
  PERIODICITY_MIN: VITAL_THRESHOLDS.QUALITY.SQI_SCORING.BONUS_PERIODICITY_THRESHOLD,
  /** CV mínimo de rawRed, derivado del umbral canónico de pulsación. */
  CV_MIN: VITAL_THRESHOLDS.FINGER.ROI_RED_CV_MIN * 0.85,
  /** Movimiento máximo tolerable durante la medición. */
  MOTION_MAX: 0.035,
} as const;

/**
 * Salvaguarda de arranque: una tolerancia canónica mal referenciada produce
 * NaN, y NaN en una comparación siempre es `false`. Eso degradaría el veredicto
 * a ALIGNING permanente sin explicación. Mejor fallar ruidoso y temprano.
 */
for (const [key, value] of Object.entries(PLACEMENT_VERDICT_TOLERANCES)) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(
      `placementVerdict: tolerancia "${key}" inválida (${String(value)}). ` +
        'Revisar la referencia a VITAL_THRESHOLDS.',
    );
  }
}



/**
 * Fracción del anillo de borde que ocluye.
 * Puro, una sola pasada, sin allocations.
 * Anillo ocluido ⇒ yema cubriendo el perímetro. Anillo brillante ⇒ fuga de luz
 * o ROI vacío. Es la medida de geometría que el ensemble no tiene.
 */
export function computeOcclusionScore(
  ringLuminance: readonly number[],
  darkThreshold = 96,
): number {
  const n = ringLuminance.length;
  if (n === 0) return 0;
  let dark = 0;
  for (let i = 0; i < n; i++) {
    if (ringLuminance[i] <= darkThreshold) dark++;
  }
  return clamp(dark / n, 0, 1);
}

/**
 * Centroide del núcleo transiluminado respecto al centro del ROI.
 * Puro, sin allocations, sobre una rejilla de luminancia row-major.
 * Devuelve el desplazamiento normalizado [-1..1] por eje: la dirección y
 * magnitud del descentramiento, que la UI consume como corrección vectorial
 * (mueve la retícula hacia donde apunta el descentramiento).
 */
export function computeCoreCentroid(
  luminance: readonly number[],
  width: number,
  height: number,
  brightThreshold = 90,
): { dx: number; dy: number } {
  if (width <= 0 || height <= 0 || luminance.length < width * height) {
    return { dx: 0, dy: 0 };
  }
  let sx = 0;
  let sy = 0;
  let w = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (luminance[row + x] <= brightThreshold) continue;
      sx += x;
      sy += y;
      w++;
    }
  }
  if (w === 0) return { dx: 0, dy: 0 };
  const cx = sx / w;
  const cy = sy / w;
  return {
    dx: clamp((cx - (width - 1) / 2) / (width / 2), -1, 1),
    dy: clamp((cy - (height - 1) / 2) / (height / 2), -1, 1),
  };
}

/** Interpolación lineal [0..1] entre dos cotas, saturando fuera. */
function ramp(value: number, from: number, to: number): number {
  if (to === from) return value >= to ? 1 : 0;
  return clamp((value - from) / (to - from), 0, 1);
}


/** Dirección legible del descentramiento, para guiar sin ambigüedad. */
function centeringInstruction(dx: number, dy: number): string {
  const parts: string[] = [];
  if (dx > 0.08) parts.push('a la derecha');
  else if (dx < -0.08) parts.push('a la izquierda');
  if (dy > 0.08) parts.push('hacia abajo');
  else if (dy < -0.08) parts.push('hacia arriba');
  if (parts.length === 0) return 'Centra la yema sobre el sensor';
  return `Desliza el dedo ${parts.join(' y ')}`;
}

/**
 * Los seis ejes medidos. Cada uno devuelve valor, tolerancia, tono e
 * instrucción propia. Ninguno puede promover el veredicto: solo informan si
 * ESTÁN bien, y el veredicto es la conjunción de todos.
 */
function buildAxes(m: PlacementMeasurements): PlacementAxis[] {
  const T = PLACEMENT_VERDICT_TOLERANCES;

  const occlusionOk = m.occlusionScore >= T.OCCLUSION_MIN;
  const occlusionTone: AxisTone =
    m.occlusionScore < T.OCCLUSION_ABSENT ? 'bad' : occlusionOk ? 'ok' : 'warn';

  const offset = Math.min(1, Math.hypot(m.centroidDx, m.centroidDy));
  const centeringOk = offset <= T.CENTERING_MAX_OFFSET;

  // Presión: firma de dos colas. Saturación ⇒ demasiado fuerte; subexposición
  // o PI bajo ⇒ demasiado flojo. El centro es la zona buena.
  const tooHard = ramp(m.saturationRatio, T.SATURATION_MAX, T.SATURATION_MAX * 2);
  const softByExposure = ramp(
    m.underexposureRatio,
    T.UNDEREXPOSURE_MAX,
    T.UNDEREXPOSURE_MAX * 1.6,
  );
  // Penalización 1 cuando PI → 0, y 0 al alcanzar el piso de perfusión.
  const softByPerfusion = 1 - ramp(m.perfusionIndex, 0, T.PRESSURE_SOFT_PI_MIN);
  const tooSoft = Math.max(softByExposure, softByPerfusion);
  const pressurePenalty = Math.max(tooHard, tooSoft);
  const pressureOk = pressurePenalty < 0.5;

  // Pulsatilidad: EL término AC que el ensemble no tenía. Condición necesaria.
  const pulsatilityValue = Math.min(
    ramp(m.perfusionIndex, 0, T.PI_MIN * 1.5),
    ramp(m.roiRedCv, 0, T.CV_MIN),
    m.periodicidad > 0 ? ramp(m.periodicidad, 0, T.PERIODICITY_MIN) : 0,
  );
  const pulsatilityOk =
    m.perfusionIndex >= T.PI_MIN &&
    m.roiRedCv >= T.CV_MIN &&
    m.periodicidad >= T.PERIODICITY_MIN;

  const F = VITAL_THRESHOLDS.FINGER;
  const chromaOk =
    m.redDominance >= F.MIN_RED_DOMINANCE &&
    m.rg >= F.MIN_RG_RATIO &&
    m.rb >= F.HEMOGLOBIN_MIN_RB;
  const chromaValue = Math.min(
    ramp(m.redDominance, 0, F.MIN_RED_DOMINANCE * 2),
    ramp(m.rg, 1, F.MIN_RG_RATIO * 1.1),
    ramp(m.rb, 1, F.HEMOGLOBIN_MIN_RB * 1.15),
  );

  const stabilityOk = m.motionVariance <= T.MOTION_MAX;

  return [
    {
      id: 'occlusion',
      label: 'Cobertura del sensor',
      value: m.occlusionScore,
      min: T.OCCLUSION_MIN,
      max: 1,
      ok: occlusionOk,
      tone: occlusionTone,
      instruction:
        m.occlusionScore < T.OCCLUSION_ABSENT
          ? 'Apoya el dedo sobre el sensor'
          : 'Tapa el sensor por completo con la yema',
    },
    {
      id: 'centering',
      label: 'Centrado',
      value: 1 - offset,
      min: 1 - T.CENTERING_MAX_OFFSET,
      max: 1,
      ok: centeringOk,
      tone: centeringOk ? 'ok' : offset < 0.5 ? 'warn' : 'bad',
      instruction: centeringInstruction(m.centroidDx, m.centroidDy),
    },
    {
      id: 'pressure',
      label: 'Presión',
      value: 1 - pressurePenalty,
      min: 0.5,
      max: 1,
      ok: pressureOk,
      tone: pressureOk ? 'ok' : tooHard > tooSoft ? 'warn' : 'bad',
      instruction:
        tooHard > tooSoft
          ? 'Afloja un poco: el sensor está saturando'
          : 'Aprieta un poco más: falta perfusión',
    },
    {
      id: 'pulsatility',
      label: 'Pulso detectado',
      value: pulsatilityValue,
      min: 0,
      max: 1,
      ok: pulsatilityOk,
      tone: pulsatilityOk ? 'ok' : pulsatilityValue > 0.3 ? 'warn' : 'bad',
      instruction: 'Mantén el dedo quieto hasta detectar el pulso',
    },
    {
      id: 'chroma',
      label: 'Firma sanguínea',
      value: chromaValue,
      min: 0,
      max: 1,
      ok: chromaOk,
      tone: chromaOk ? 'ok' : chromaValue > 0.5 ? 'warn' : 'bad',
      instruction: 'Alinea la yema sobre el flash, sin ángulos raros',
    },
    {
      id: 'stability',
      label: 'Estabilidad',
      value: clamp(1 - m.motionVariance / (T.MOTION_MAX * 2), 0, 1),
      min: 0.5,
      max: 1,
      ok: stabilityOk,
      tone: stabilityOk ? 'ok' : 'warn',
      instruction: 'No muevas el dedo',
    },
  ];
}

/**
 * INVARIANTE CENTRAL:
 *   verdict === 'OPTIMAL'  ⟺  pulsatility ∧ chroma ∧ occlusion ∧ centering
 *                            ∧ pressure ∧ stability
 *
 * Sin pulso medido no hay OPTIMAL. Ningún eje puede compensar a otro. Esto es
 * lo que elimina el falso positivo de "posición perfecta".
 */
export function resolvePlacementVerdict(m: PlacementMeasurements): PlacementVerdict {
  const axes = buildAxes(m);
  const failing = axes.filter((a) => !a.ok);
  const confidence = axes.filter((a) => a.ok).length / axes.length;

  const absent =
    m.occlusionScore < PLACEMENT_VERDICT_TOLERANCES.OCCLUSION_ABSENT &&
    m.perfusionIndex < PLACEMENT_VERDICT_TOLERANCES.PI_MIN;

  if (failing.length === 0 && !absent) {
    return {
      verdict: 'OPTIMAL',
      axes,
      blocking: null,
      headline: 'Medición óptima · no te muevas',
      tone: 'ok',
      confidence: 1,
    };
  }

  // Prioridad de guía: primero lo que el usuario puede arreglar con la mano.
  const priority: PlacementAxisId[] = [
    'occlusion',
    'centering',
    'pressure',
    'stability',
    'pulsatility',
    'chroma',
  ];
  const blocking =
    priority.map((id) => axes.find((a) => a.id === id)).find((a) => a && !a.ok) ?? null;

  if (absent) {
    return {
      verdict: 'ABSENT',
      axes,
      blocking: axes.find((a) => a.id === 'occlusion') ?? null,
      headline: 'Coloca el dedo sobre el sensor',
      tone: 'bad',
      confidence,
    };
  }

  return {
    verdict: 'ALIGNING',
    axes,
    blocking,
    headline: blocking ? blocking.instruction : 'Ajustando la posición',
    tone: blocking ? blocking.tone : 'warn',
    confidence,
  };
}
