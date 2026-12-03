/**
 * Guía de contacto dentro de la previsualización.
 *
 * Proyecta la evidencia canónica del pipeline; no impone una precisión
 * geométrica adicional. Si el contacto ya aporta pulso y adquisición READY,
 * confirma la señal aunque el centroide no coincida con la diana dibujada.
 * La corrección visual sólo aparece cuando hace falta recuperar cobertura;
 * reunir señal o recuperarse de movimiento no pide perseguir una huella.
 *
 * El centroide y el sellado medidos se conservan para dibujar y diagnosticar.
 * Las animaciones nunca avanzan modelos de presión, adquisición o medición.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { FingerPlacementEvidence } from '@/lib/finger/fingerPlacementEvidence';
import type { FloorPreviewGeometry, ProjPoint } from './ppg3dProjection';

const OV = VITAL_THRESHOLDS.PLACEMENT.OVERLAY;
const { COVER_MIN, COVER_GOOD } = VITAL_THRESHOLDS.PRESSURE;

/**
 * Etiquetas legibles de las causas de la etiología. Fuente única compartida con
 * `PressureCoach`: el texto visible del canvas y el anuncio accesible nombran
 * exactamente lo mismo, no dos leyendas distintas.
 */
export const CAUSE_LABEL: Record<string, string> = {
  NO_CONTACT: 'falta de contacto',
  OFF_CENTER: 'dedo descentrado',
  EXCESS_PRESSURE: 'presión excesiva',
  INSUFFICIENT_CONTACT: 'apoyo insuficiente',
  VASOCONSTRICTION: 'dedo frío',
  MOTION: 'movimiento',
  SATURATED: 'sensor saturado',
  UNDEREXPOSED: 'poca luz',
  LOW_FPS: 'cámara lenta',
  OPTIMAL: 'contacto óptimo',
};

/**
 * ÚNICA derivación de la información complementaria del coach. La consumen el
 * texto pintado en el cristal y el anuncio `sr-only`: compartir la función (no
 * sólo la tabla de etiquetas) garantiza que no puedan divergir umbrales ni texto.
 */
export function deriveCoachInsight(evidence: FingerPlacementEvidence): {
  secondary?: string;
  rivalNote?: string;
} {
  const guidance = evidence.guidance;
  if (!guidance) return {};
  const secondary = (evidence.failing ?? []).find(
    (hint) => hint && !hint.toLowerCase().includes(guidance.headline.toLowerCase()),
  );
  const rival = evidence.etiology?.alternatives?.[0];
  const rivalNote =
    rival && rival.probability >= 0.18 && guidance.confidence < 0.6
      ? `También encaja ${CAUSE_LABEL[rival.cause] ?? rival.cause} (${Math.round(rival.probability * 100)}%).`
      : undefined;
  return { secondary, rivalNote };
}

/**
 * Fracción del vídeo que se proyecta sobre la ventana. Se dibuja el CUADRO
 * COMPLETO (sin recorte), así que la guía y el vídeo comparten el mismo marco:
 * si se cambian por separado, la huella deja de coincidir con el dedo.
 * Fuente única.
 */
export const WELL_CROP_FRAC = 1;

// === Preferencias de movimiento ==============================================

let reducedMotionCache: boolean | null = null;
let reducedMotionWatched = false;

/**
 * `prefers-reduced-motion: reduce` cacheado. Con movimiento reducido la huella no
 * barre ni respira: se queda encendida, que comunica lo mismo sin animación.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  if (reducedMotionCache === null) {
    reducedMotionCache = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reducedMotionWatched) {
      reducedMotionWatched = true;
      try {
        window
          .matchMedia('(prefers-reduced-motion: reduce)')
          .addEventListener('change', (e) => {
            reducedMotionCache = e.matches;
          });
      } catch {
        // Safari antiguo: se mantiene el valor de la primera consulta.
      }
    }
  }
  return reducedMotionCache;
}

// === Traducción de la evidencia a vista =========================================

export type WellReadiness =
  /** No hay evidencia: el pipeline está parado o el monitor no corre. */
  | 'INACTIVE'
  /** Cámara activa pero sin tejido suficiente sobre la lente. */
  | 'NO_CONTACT'
  /** Hay dedo, pero el registro no está conseguido. */
  | 'ALIGNING'
  /** Colocación correcta pero la presión no es la óptima. */
  | 'PRESSURE'
  /** Todo correcto. */
  | 'READY';

/** Fase de la guía: lo que la app sabe y lo que le dice al usuario. */
export type WellPhase = 'INACTIVE' | 'SEARCH' | 'ALIGN' | 'PRESSURE' | 'SETTLING' | 'LOCKED';

export interface WellGuideInput {
  /** Evidencia canónica del frame (undefined si el pipeline no entregó nada). */
  evidence?: FingerPlacementEvidence;
  /** Estadio de adquisición del estabilizador (otra fuente canónica). */
  acquisitionStage?: string;
  /** Progreso normalizado [0..1] de estabilización de la señal. */
  acquisitionProgress?: number;
  /** Cobertura por cuadrante [TL, TR, BL, BR] del cuadro completo. */
  quadrantSeal?: readonly [number, number, number, number];
  /** Flash confirmado activo en la track actual. */
  torchReliable?: boolean;
  /** Lente cubierta a oscuras con flash activo (probable lente auxiliar). */
  wrongLensDark?: boolean;
  /** ¿Hay imagen de cámara disponible? Sin ella no hay nada que alinear. */
  hasVideo: boolean;
  /** Reloj del render (ms) para la animación. */
  nowMs: number;
  /** Latido real [0..1] (barrido del monitor) para el pulso de confirmación. */
  beatPulse: number;
  /** `prefers-reduced-motion`. */
  reducedMotion: boolean;
}

export interface WellGuideView {
  phase: WellPhase;
  readiness: WellReadiness;
  /** Instrucción corta (línea principal del zócalo). */
  instruction: string;
  /** Detalle medido (línea secundaria): el "por qué". */
  detail: string;
  /**
   * Pista secundaria del modelo (quietud, centrado, cobertura) que no repetía
   * `detail`. Antes sólo vivía en el `PressureCoach` sr-only: ahora se ve.
   */
  secondary?: string;
  /**
   * Ambigüedad declarada con su peso. Decir "también encaja X (Y %)" evita
   * afirmar más de lo que la señal sostiene. Antes también era sr-only.
   */
  rivalNote?: string;
  /** 1 = centrado perfecto. */
  alignment: number;
  /** Sellado normalizado [0..1]: 0 = nada de lente cubierta. */
  coverage: number;
  /** Centro MEDIDO del tejido, en coordenadas del recorte del vídeo. */
  ghost: { u: number; v: number };
  /** Centro de la lente en el recorte: la diana. */
  target: { u: number; v: number };
  /** Dirección de corrección en coordenadas del recorte (sin normalizar). */
  correction: { u: number; v: number };
  /** Módulo del descentrado en unidades del recorte. */
  offset: number;
  /** 0 = corregido, 1 = corrección máxima representada. */
  severity: number;
  /** ¿Se dibuja la huella fantasma (dedo presente y registro no conseguido)? */
  ghostVisible: boolean;
  ghostScale: number;
  ghostAlpha: number;
  /** Opacidad de la diana (alta: es la referencia). */
  targetAlpha: number;
  /** Presión relativa [0..1] del modelo transmural (sólo informativa aquí). */
  pressure: number;
  /** Pulsatilidad normalizada [0..1] medida. */
  pulsatility: number;
  /** Progreso normalizado de estabilización [0..1]. */
  stabilizationProgress: number;
  /** Dirección corta de corrección ('← IZQ', '↗ DER/ARR', etc.). */
  directionHint?: string;
  /** Cobertura real por cuadrante [TL, TR, BL, BR]. */
  quadrantSeal?: readonly [number, number, number, number];
  /** Lente cubierta a oscuras con flash confirmado activo. */
  wrongLensDark?: boolean;
  /** Fase del barrido de crestas [0..1). */
  scan: number;
  /** Latido [0..1] para el anillo de confirmación. */
  lock: number;
  /** Respiración lenta [0.85..1]. */
  breath: number;
}

/** Normaliza una coordenada del frame completo a coordenada del recorte. */
export function frameToCrop(n: number): number {
  const inset = (1 - WELL_CROP_FRAC) / 2;
  return (n - inset) / WELL_CROP_FRAC;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Traduce el vector de corrección (hacia el centro óptico) a una dirección legible. */
function formatDirectionHint(cu: number, cv: number): string | undefined {
  const dead = OV.DEADBAND;
  const h = cu < -dead ? 'IZQ' : cu > dead ? 'DER' : '';
  const v = cv < -dead ? 'ARR' : cv > dead ? 'ABJ' : '';
  if (!h && !v) return undefined;
  const arrow =
    v === 'ARR' && h === 'IZQ' ? '↖'
    : v === 'ARR' && h === 'DER' ? '↗'
    : v === 'ABJ' && h === 'IZQ' ? '↙'
    : v === 'ABJ' && h === 'DER' ? '↘'
    : h === 'IZQ' ? '←'
    : h === 'DER' ? '→'
    : v === 'ARR' ? '↑'
    : '↓';
  return `${arrow} ${[v, h].filter(Boolean).join('·')}`;
}

const INSTRUCTION: Record<WellPhase, string> = {
  INACTIVE: 'SIN SEÑAL',
  SEARCH: 'APOYÁ PUNTA O YEMA',
  ALIGN: 'AJUSTÁ EL PUNTO DE APOYO',
  PRESSURE: 'AJUSTA LA PRESIÓN',
  SETTLING: 'MANTÉN UN APOYO CÓMODO',
  LOCKED: 'SEÑAL ESTABLE',
};

/**
 * Proyecta el veredicto a la vista de la ventana. Función PURA: misma entrada,
 * misma salida (el reloj sólo afecta a la fase de animación).
 */
export function deriveWellGuide(input: WellGuideInput): WellGuideView {
  const { evidence } = input;
  const reduced = input.reducedMotion;
  const scan = reduced ? 0.5 : (input.nowMs % OV.SCAN_PERIOD_MS) / OV.SCAN_PERIOD_MS;
  const breath = reduced ? 1 : 0.9 + 0.1 * Math.sin(input.nowMs / 620);
  const lock = clamp01(input.beatPulse);
  const target = { u: 0.5, v: 0.5 };

  if (!evidence) {
    return {
      phase: 'INACTIVE',
      readiness: 'INACTIVE',
      instruction: INSTRUCTION.INACTIVE,
      detail: 'INICIA LA MEDICIÓN',
      alignment: 0,
      coverage: 0,
      ghost: target,
      target,
      correction: { u: 0, v: 0 },
      offset: 0,
      severity: 0,
      ghostVisible: false,
      ghostScale: 1,
      ghostAlpha: 0,
      targetAlpha: OV.TARGET_ALPHA,
      pressure: 0.5,
      pulsatility: 0,
      stabilizationProgress: 0,
      scan,
      lock,
      breath,
    };
  }

  const alignment = clamp01(evidence.alignment);
  const rawU = frameToCrop(evidence.centroid.x);
  const rawV = frameToCrop(evidence.centroid.y);
  const ghost = { u: clamp01(rawU), v: clamp01(rawV) };
  const correction = { u: 0.5 - rawU, v: 0.5 - rawV };
  const offset = Math.hypot(correction.u, correction.v);
  const severity = clamp01(offset / OV.MAX_OFFSET);
  // Índice relativo del acoplamiento óptico del modelo: NO es porcentaje
  // de superficie física de lente o dedo que la cámara pueda medir.
  const coverage = clamp01(
    (evidence.seal - COVER_MIN) / Math.max(1e-6, COVER_GOOD - COVER_MIN),
  );
  const pulsatility = clamp01(evidence.pulsatility);
  const stabilizationProgress = clamp01(input.acquisitionProgress ?? 0);
  const wrongLensDark =
    input.wrongLensDark === true ||
    (input.torchReliable === true &&
      evidence.etiology?.cause === 'UNDEREXPOSED' &&
      evidence.seal < COVER_MIN);

  const canonicalReady =
    evidence.readiness === 'READY' && input.acquisitionStage === 'READY';

  const readiness: WellReadiness =
    evidence.placement === 'NO_FINGER'
      ? 'NO_CONTACT'
      : canonicalReady
        ? 'READY'
        : evidence.readiness === 'PRESSURE'
          ? 'PRESSURE'
          : 'ALIGNING';

  // Prioridad real de guía:
  // 1) Lente oscura con flash encendido (lente auxiliar tapada) → avisar de inmediato.
  // 2) Sin dedo → SEARCH (si aparece tejido en un borde, mostrar fantasma + vector).
  // 3) READY → LOCKED.
  // 4) Problemas de captura / movimiento / frío → SETTLING con instrucción específica.
  // 5) Presión excesiva (HEAVY) → soltar SIEMPRE antes que mover.
  // 6) Descentrado/borde (CENTER/REPOSITION) → ALIGN con fantasma + flecha de dirección.
  // 7) Presión ligera (LIGHT) → PRESSURE.
  let phase: WellPhase;
  if (wrongLensDark) phase = 'SETTLING';
  else if (evidence.placement === 'NO_FINGER') phase = 'SEARCH';
  else if (readiness === 'READY') phase = 'LOCKED';
  else if (['MOTION', 'SATURATED', 'UNDEREXPOSED', 'LOW_FPS', 'VASOCONSTRICTION'].includes(evidence.etiology.cause)) phase = 'SETTLING';
  else if (evidence.pressure === 'HEAVY') phase = 'PRESSURE';
  else if (
    evidence.readiness !== 'READY' &&
    (evidence.guidance.action === 'CENTER' || evidence.guidance.action === 'REPOSITION')
  ) phase = 'ALIGN';
  else if (evidence.pressure === 'LIGHT') phase = 'PRESSURE';
  else phase = 'SETTLING';

  const directionHint = offset > OV.DEADBAND ? formatDirectionHint(correction.u, correction.v) : undefined;
  const edgeTouchInSearch =
    phase === 'SEARCH' && evidence.seal >= 0.03 && offset > OV.DEADBAND;
  const ghostVisible = phase === 'ALIGN' || edgeTouchInSearch;
  const acqPct = Math.round(stabilizationProgress * 100);

  let instruction =
    phase === 'PRESSURE'
      ? evidence.pressure === 'HEAVY'
        ? 'SUELTA UN POCO'
        : 'APOYÁ SUAVE, SIN APRETAR'
      : INSTRUCTION[phase];

  let detail =
    phase === 'SEARCH'
      ? edgeTouchInSearch
        ? `DEDO EN BORDE${directionHint ? ` · ${directionHint}` : ' · DESLIZÁ AL CENTRO'}`
        : 'CÁMARA TRASERA · PUNTA O YEMA'
      : phase === 'ALIGN'
        ? `ÍNDICE DE CONTACTO ${Math.round(coverage * 100)}%${directionHint ? ` · ${directionHint}` : ''}`
        : phase === 'PRESSURE'
          ? evidence.pressure === 'HEAVY' ? 'AFLOJÁ SIN RETIRAR EL DEDO' : 'PROBÁ PUNTA O YEMA CON CONTACTO SUAVE'
          : phase === 'SETTLING'
            ? acqPct > 0 ? `ESTABILIZANDO · ${acqPct}%` : 'REUNIENDO SEÑAL'
          : 'MANTÉN EL DEDO ASÍ';

  if (phase === 'SETTLING') {
    if (wrongLensDark) {
      instruction = 'OTRA LENTE CUBIERTA';
      detail = 'MOVÉ AL LENTE CON FLASH';
    } else if (evidence.etiology.cause === 'MOTION') {
      instruction = 'APOYA LA MANO';
      detail = 'RECUPERANDO SEÑAL';
    } else if (evidence.guidance.action === 'WARM') {
      instruction = 'PRUEBA OTRO DEDO';
      detail = 'PULSO DÉBIL · NO APRIETES MÁS';
    } else if (evidence.guidance.action === 'FIX_SATURATION') {
      instruction = 'MUCHO BRILLO';
      detail = 'REVISA LA LUZ DE LA CÁMARA';
    } else if (evidence.guidance.action === 'FIX_LIGHT') {
      instruction = 'FALTA LUZ';
      detail = 'COMPRUEBA EL FLASH';
    } else if (evidence.guidance.action === 'FIX_FPS') {
      instruction = 'CÁMARA LENTA';
      detail = 'CIERRA OTRAS APLICACIONES';
    }
  }

  // Misma derivación que el anuncio accesible (fuente única, ver arriba).
  const { secondary, rivalNote } = deriveCoachInsight(evidence);

  return {
    phase,
    readiness,
    instruction,
    detail,
    secondary,
    rivalNote,
    alignment,
    coverage,
    ghost,
    target,
    correction,
    offset,
    severity,
    ghostVisible,
    ghostScale: Math.max(0.58, 0.58 + 0.42 * coverage),
    ghostAlpha: OV.GHOST_ALPHA * (0.65 + 0.35 * pulsatility),
    targetAlpha: OV.TARGET_ALPHA,
    pressure: clamp01(evidence.pressureScore),
    pulsatility,
    stabilizationProgress,
    directionHint,
    quadrantSeal: input.quadrantSeal,
    wrongLensDark,
    scan,
    lock,
    breath,
  };
}

// === Proyección exacta del recorte sobre el plano de la ventana ================

/**
 * Proyecta un punto del recorte del vídeo (u,v) al plano de la ventana.
 *
 * Es la inversa EXACTA del pintado por franjas: `drawFloorWarpedVideo` coloca la
 * fila `v` a la profundidad `z = zn + (1 − v)·(zf − zn)` y estira el recorte
 * completo a lo ancho del trapecio en esa profundidad. Aquí se aplica la misma
 * ley, así que la huella y el dedo del vídeo comparten plano.
 */
export function projectWellUV(
  geo: FloorPreviewGeometry,
  u: number,
  v: number,
): ProjPoint {
  const { zn, zf, halfW } = geo.quad;
  // Sin recorte: una huella que se sale del encuadre debe dibujarse saliéndose
  // (el clip al trapecio ya la recorta). Recortar aquí aplastaría las crestas
  // contra el borde y falsearía el registro.
  const depth = zn + (1 - v) * (zf - zn);
  // `floorPoint` es la ÚNICA ley de proyección: `traceRidge` y
  // `strokeWellEllipse` la replican inline sólo para no asignar objetos en el
  // bucle de pintado; si cambia `floorPoint`, cambian los tres.
  return geo.proj.floorPoint((u - 0.5) * 2 * halfW, depth);
}

/** Proyecta y traza sin asignar objetos: el bucle corre 60 veces por segundo. */
function traceRidge(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  cu: number,
  cv: number,
  scale: number,
  pts: RidgePoint[],
): void {
  const { zn, zf, halfW } = geo.quad;
  const span = zf - zn;
  const vpX = geo.proj.vpX;
  const horizonY = geo.proj.horizonY;
  const floorSpanY = geo.proj.floorSpanY;
  const zNear = geo.proj.zNear;
  for (let i = 0; i < pts.length; i++) {
    const u = cu + pts[i].u * scale;
    const v = cv + pts[i].v * scale;
    const s = zNear / (zn + (1 - v) * span);
    const x = vpX + (u - 0.5) * 2 * halfW * s;
    const y = horizonY + floorSpanY * s;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

// === Forma de la huella (determinista) =========================================

export interface RidgePoint {
  u: number;
  v: number;
}

/**
 * Crestas de una huella: lazos concéntricos cerrados, más alargados en `v` que
 * en `u` (la almohadilla del dedo lo es) y con el "delta" abierto en las
 * crestas exteriores. Determinista: sin azar, misma huella en cada frame.
 */
export function fingerprintRidges(
  cu: number,
  cv: number,
  scale: number,
  count: number = OV.RIDGES,
  samplesPerRidge = 40,
): RidgePoint[][] {
  return buildRidges(cu, cv, scale, count, samplesPerRidge);
}

function buildRidges(
  cu: number,
  cv: number,
  scale: number,
  count: number,
  samplesPerRidge: number,
): RidgePoint[][] {
  const ridges: RidgePoint[][] = [];
  const n = Math.max(3, Math.round(count));
  for (let k = 0; k < n; k++) {
    const t = (k + 1) / n;
    const ru = OV.RIDGE_U * scale * (0.20 + 0.80 * t);
    const rv = OV.RIDGE_V * scale * (0.20 + 0.80 * t);
    const gap = k >= n - 3 ? 0.55 + 0.35 * (k - (n - 3)) : 0;
    const start = -Math.PI / 2 + gap / 2 + 0.22 * t;
    const sweep = Math.PI * 2 - gap;
    const pts: RidgePoint[] = [];
    for (let i = 0; i <= samplesPerRidge; i++) {
      const a = start + (i / samplesPerRidge) * sweep;
      const waist = 1 + 0.10 * Math.cos(2 * a);
      pts.push({ u: cu + Math.cos(a) * ru * waist, v: cv + Math.sin(a) * rv });
    }
    ridges.push(pts);
  }
  return ridges;
}

/** Plantilla centrada en el origen y a escala 1: se construye una sola vez. */
let ridgeTemplate: RidgePoint[][] | null = null;
function unitRidges(): RidgePoint[][] {
  if (!ridgeTemplate) ridgeTemplate = buildRidges(0, 0, 1, OV.RIDGES, 40);
  return ridgeTemplate;
}

// === Presupuesto de transparencia ==============================================

/**
 * Alpha de cada capa que se pinta ENCIMA del vídeo, TODAS gobernadas desde aquí.
 * La transmitancia compuesta —no una capa aislada— es lo que el usuario percibe:
 * el dedo (rojo oscuro sobre negro) y la grilla tienen que verse a través de
 * todas a la vez. Las capas decorativas no pasan de ~0.30; el zócalo, que da
 * contraste a la instrucción, tiene su propio límite explícito (`SCRIM_MAX`).
 *
 * `VIDEO_ALPHA` controla cuánto vídeo se muestra: con un valor bajo, la grilla
 * del piso se transparenta a través y la ventana se percibe viniendo de abajo.
 * Orden real de pintado en el monitor: fondo → pozo → GRILLA → HUD → onda.
 * La grilla va DESPUÉS del pozo (sus líneas cruzan la yema y la hacen leer como
 * proyectada desde el dorso del teléfono); la onda va al final, por encima de
 * todo, sin que el vídeo, el velo ni el HUD la tapen.
 */
export const WELL_VEIL = {
  TINT_MIN: 0.006,
  TINT_MAX: 0.006,
  DEPTH_FAR: 0.05,
  DEPTH_MID: 0.01,
  DEPTH_NEAR: 0.0,
  GLASS_FAR: 0.01,
  // Vídeo nítido y legible (<=0.50 para mantener contraste de onda y grilla).
  VIDEO_ALPHA: 0.49,
  // Velos más ligeros: la imagen de cámara gana protagonismo durante la colocación.
  BODY_MAX: 0.14,
  SSS_MAX: 0.10,
  VIGNETTE_MAX: 0.10,
  // Límite del degradado del zócalo (contraste de texto sin apagar la señal).
  SCRIM_MAX: 0.40,
  // Guía nítida y legible sobre el cristal: diana, cuadrantes y vector direccional.
  GUIDE_SCALE: 0.92,
  // Retroiluminación que nace del DORSO del teléfono. Se pinta antes del pozo y
  // antes de la grilla; al abrirse se revela un halo cálido que el papel
  // milimetrado atraviesa, reforzando la procedencia de la imagen.
  BACKLIGHT_MAX: 0.13,
} as const;

/** Interpolación C¹ (smoothstep): sin el pliegue de pendiente del tramo lineal. */
function ease01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

function depthVeilAt(v: number): number {
  const t = clamp01(v);
  if (t <= 0.6) {
    return WELL_VEIL.DEPTH_FAR + (WELL_VEIL.DEPTH_MID - WELL_VEIL.DEPTH_FAR) * ease01(t / 0.6);
  }
  return WELL_VEIL.DEPTH_MID + (WELL_VEIL.DEPTH_NEAR - WELL_VEIL.DEPTH_MID) * ease01((t - 0.6) / 0.4);
}

/** Alpha del tinte del veredicto (único lugar donde se calcula). */
export function wellTintAlpha(size: number): number {
  return WELL_VEIL.TINT_MIN + WELL_VEIL.TINT_MAX * clamp01(size);
}

/**
 * Alpha total (0 = cristal, 1 = opaco) que el vídeo recibe en la fila `v`.
 * Función pura y testeable: la transparencia de la ventana es un contrato, no
 * una impresión.
 */
export function wellVeilAt(v: number, size: number): number {
  const tint = wellTintAlpha(size);
  const glass = WELL_VEIL.GLASS_FAR * (1 - clamp01(v));
  return clamp(1 - (1 - tint) * (1 - depthVeilAt(v)) * (1 - glass), 0, 1);
}

// === Pintado ===================================================================

export interface WellGuidePalette {
  /** "r,g,b" del veredicto (mismo lenguaje de color que el gauge). */
  tint: string;
  /** "r,g,b" del acento de corrección / confirmación. */
  accent: string;
}

const TEXT_MAIN = '#e8f2f6';
const TEXT_SUB = 'rgba(169, 194, 204, 0.82)';

function traceQuad(ctx: CanvasRenderingContext2D, geo: FloorPreviewGeometry): void {
  const { nearLeft, nearRight, farRight, farLeft } = geo.quad;
  ctx.beginPath();
  ctx.moveTo(nearLeft.x, nearLeft.y);
  ctx.lineTo(nearRight.x, nearRight.y);
  ctx.lineTo(farRight.x, farRight.y);
  ctx.lineTo(farLeft.x, farLeft.y);
  ctx.closePath();
}

/** Anillo elíptico proyectado sobre el plano del recorte (sin asignar). */
function strokeWellEllipse(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  cu: number,
  cv: number,
  ru: number,
  rv: number,
  from = 0,
  to = Math.PI * 2,
  samples = 48,
): void {
  const { zn, zf, halfW } = geo.quad;
  const span = zf - zn;
  const vpX = geo.proj.vpX;
  const horizonY = geo.proj.horizonY;
  const floorSpanY = geo.proj.floorSpanY;
  const zNear = geo.proj.zNear;
  for (let i = 0; i <= samples; i++) {
    const a = from + ((to - from) * i) / samples;
    const u = cu + Math.cos(a) * ru;
    const v = cv + Math.sin(a) * rv;
    const s = zNear / (zn + (1 - v) * span);
    const x = vpX + (u - 0.5) * 2 * halfW * s;
    const y = horizonY + floorSpanY * s;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

/** Brillo de cada cresta según el barrido: una onda que viaja del centro al borde. */
function ridgeGlow(scan: number, k: number, count: number): number {
  const phase = count <= 1 ? 0 : k / (count - 1);
  let d = Math.abs(scan - phase);
  if (d > 0.5) d = 1 - d;
  return Math.exp(-(d * d) / 0.030);
}

function drawRidgeSet(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  cu: number,
  cv: number,
  scale: number,
  opts: {
    baseAlpha: number;
    lineWidth: number;
    glow: number;
    tint: string;
    dashed: boolean;
    /** Contracción [0..1]: las crestas se cierran al confirmar. */
    contract: number;
  },
): void {
  const ridges = unitRidges();
  const shrink = 1 - 0.06 * clamp01(opts.contract);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let k = 0; k < ridges.length; k++) {
    const a = clamp01(opts.baseAlpha * (0.62 + 0.38 * ridgeGlow(opts.glow, k, ridges.length)));
    if (a <= 0.01) continue;
    ctx.beginPath();
    traceRidge(ctx, geo, cu, cv, scale * shrink, ridges[k]);
    ctx.setLineDash(opts.dashed ? [5, 5] : []);
    ctx.lineWidth = opts.lineWidth * (0.82 + 0.30 * (k / Math.max(1, ridges.length - 1)));
    ctx.strokeStyle = `rgba(${opts.tint}, ${a.toFixed(3)})`;
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

/** Haz de corrección: cuña translúcida del fantasma a la diana + flecha. */
function drawCorrectionBeam(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  view: WellGuideView,
  palette: WellGuidePalette,
): void {
  const from = projectWellUV(geo, view.ghost.u, view.ghost.v);
  const to = projectWellUV(geo, view.target.u, view.target.v);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 8) return;

  const ux = dx / dist;
  const uy = dy / dist;
  const nx = -uy;
  const ny = ux;
  const w0 = OV.BEAM_WIDTH * (0.55 + 0.45 * view.severity);
  const w1 = 1.5;

  const grad = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
  grad.addColorStop(0, `rgba(${palette.accent}, ${(0.42 * view.breath).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${palette.accent}, 0.08)`);
  ctx.beginPath();
  ctx.moveTo(from.x + nx * w0, from.y + ny * w0);
  ctx.lineTo(to.x + nx * w1, to.y + ny * w1);
  ctx.lineTo(to.x - nx * w1, to.y - ny * w1);
  ctx.lineTo(from.x - nx * w0, from.y - ny * w0);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Marcador vivo del centroide del dedo: confirma dónde apoya exactamente.
  ctx.beginPath();
  ctx.arc(from.x, from.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${palette.accent}, ${(0.85 * view.breath).toFixed(3)})`;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(from.x, from.y, 8, 0, Math.PI * 2);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = `rgba(${palette.accent}, ${(0.55 * view.breath).toFixed(3)})`;
  ctx.stroke();

  // Punta de flecha clara en la diana.
  const head = 9;
  ctx.beginPath();
  ctx.moveTo(to.x + ux * head, to.y + uy * head);
  ctx.lineTo(to.x - ux * 2 + nx * head * 0.68, to.y - uy * 2 + ny * head * 0.68);
  ctx.lineTo(to.x - ux * 2 - nx * head * 0.68, to.y - uy * 2 - ny * head * 0.68);
  ctx.closePath();
  ctx.fillStyle = `rgba(${palette.accent}, ${(0.82 * view.breath).toFixed(3)})`;
  ctx.fill();

  // Trazos que corren hacia la diana: la dirección se lee sin texto.
  const travel = (view.scan * 2) % 1;
  ctx.setLineDash([3, 7]);
  ctx.lineDashOffset = -travel * 10;
  ctx.beginPath();
  ctx.moveTo(from.x + ux * 10, from.y + uy * 10);
  ctx.lineTo(to.x - ux * 6, to.y - uy * 6);
  ctx.lineWidth = 1.9;
  ctx.strokeStyle = `rgba(${palette.accent}, ${(0.78 * view.breath).toFixed(3)})`;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;
}

/**
 * Anillo óptico en el centro con 4 cuadrantes reales [TL, TR, BL, BR] y
 * arco de estabilización: permite ver al instante qué borde del lente tiene
 * fuga de luz y cuándo la señal está convergiendo.
 */
function drawOpticalTargetRing(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  view: WellGuideView,
  palette: WellGuidePalette,
): void {
  const ru = OV.RIDGE_U * OV.COVERAGE_RING;
  const rv = OV.RIDGE_V * OV.COVERAGE_RING;
  const q = view.quadrantSeal;
  ctx.save();
  ctx.lineCap = 'round';

  if (q && q.length === 4) {
    // Ángulos de cuadrante proyectados en pantalla:
    // v<0.5 = arriba (sin<0 → ángulo [-π, 0]); v>0.5 = abajo ([0, π]).
    // Orden q: [0]=TL, [1]=TR, [2]=BL, [3]=BR.
    const arcs: Array<{ from: number; to: number; val: number }> = [
      { from: -Math.PI + 0.14, to: -Math.PI / 2 - 0.14, val: q[0] },
      { from: -Math.PI / 2 + 0.14, to: -0.14, val: q[1] },
      { from: Math.PI / 2 + 0.14, to: Math.PI - 0.14, val: q[2] },
      { from: 0.14, to: Math.PI / 2 - 0.14, val: q[3] },
    ];
    for (const arc of arcs) {
      const covered = clamp01(arc.val / Math.max(1e-6, COVER_GOOD));
      ctx.beginPath();
      strokeWellEllipse(ctx, geo, view.target.u, view.target.v, ru, rv, arc.from, arc.to, 18);
      ctx.lineWidth = covered >= 0.65 ? 2.6 : 1.6;
      ctx.strokeStyle =
        covered >= 0.65
          ? `rgba(${palette.tint}, ${(0.45 + 0.45 * covered).toFixed(3)})`
          : 'rgba(148, 163, 184, 0.28)';
      ctx.stroke();
    }
  } else {
    ctx.lineWidth = 2;
    ctx.beginPath();
    strokeWellEllipse(ctx, geo, view.target.u, view.target.v, ru, rv);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
    ctx.stroke();

    const sweep = Math.PI * 2 * clamp01(view.coverage);
    if (sweep > 0.01) {
      ctx.beginPath();
      strokeWellEllipse(ctx, geo, view.target.u, view.target.v, ru, rv, -Math.PI / 2, -Math.PI / 2 + sweep);
      ctx.strokeStyle = `rgba(${palette.tint}, 0.78)`;
      ctx.stroke();
    }
  }

  // Arco de estabilización: cuando el dedo está bien apoyado y convergiendo,
  // muestra en tiempo real el avance hasta el bloqueo de señal.
  if (view.phase === 'SETTLING' && !view.wrongLensDark && view.stabilizationProgress > 0.02) {
    const progSweep = Math.PI * 2 * clamp01(view.stabilizationProgress);
    ctx.beginPath();
    strokeWellEllipse(
      ctx,
      geo,
      view.target.u,
      view.target.v,
      ru * 1.14,
      rv * 1.14,
      -Math.PI / 2,
      -Math.PI / 2 + progSweep,
      44,
    );
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = 'rgba(126, 224, 180, 0.88)';
    ctx.stroke();
  }

  // Miras de centrado finas en los 4 ejes cardinales de la diana.
  const c = projectWellUV(geo, view.target.u, view.target.v);
  const top = projectWellUV(geo, view.target.u, view.target.v - rv);
  const right = projectWellUV(geo, view.target.u + ru, view.target.v);
  const rx = Math.max(4, Math.abs(right.x - c.x));
  const ry = Math.max(4, Math.abs(c.y - top.y));
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = `rgba(${palette.tint}, 0.50)`;
  ctx.beginPath();
  ctx.moveTo(c.x - rx - 4, c.y); ctx.lineTo(c.x - rx + 3, c.y);
  ctx.moveTo(c.x + rx - 3, c.y); ctx.lineTo(c.x + rx + 4, c.y);
  ctx.moveTo(c.x, c.y - ry - 4); ctx.lineTo(c.x, c.y - ry + 3);
  ctx.moveTo(c.x, c.y + ry - 3); ctx.lineTo(c.x, c.y + ry + 4);
  ctx.stroke();

  ctx.restore();
}

/**
 * Barras gráficas de acoplamiento (cobertura) y pulso real dentro del visor.
 * Sin texto adicional: permite ver de inmediato cómo responde el sensor al mover
 * el dedo.
 */
function drawOpticalMeterBars(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  view: WellGuideView,
  palette: WellGuidePalette,
): void {
  const { nearLeft, nearRight } = geo.quad;
  const span = nearRight.x - nearLeft.x;
  if (span < 120) return;

  const anchorL = projectWellUV(geo, 0.14, 0.68);
  const anchorR = projectWellUV(geo, 0.86, 0.68);
  const barW = Math.min(46, Math.max(22, (anchorR.x - anchorL.x) * 0.28));
  const barH = 3.2;

  ctx.save();
  // Barra izquierda: cobertura / sellado óptico
  ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
  ctx.fillRect(anchorL.x, anchorL.y, barW, barH);
  ctx.fillStyle = `rgba(${palette.tint}, 0.85)`;
  ctx.fillRect(anchorL.x, anchorL.y, barW * clamp01(view.coverage), barH);

  // Barra derecha: pulsatilidad medida
  const pulseX = anchorR.x - barW;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
  ctx.fillRect(pulseX, anchorR.y, barW, barH);
  ctx.fillStyle = view.pulsatility >= 0.4 ? 'rgba(126, 224, 180, 0.90)' : 'rgba(245, 158, 11, 0.85)';
  ctx.fillRect(pulseX, anchorR.y, barW * clamp01(view.pulsatility), barH);
  ctx.restore();
}

/** Retícula de búsqueda: anillos que colapsan sobre la diana. */
function drawSearchReticle(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  view: WellGuideView,
  palette: WellGuidePalette,
): void {
  const cycle = (view.scan * 1.6) % 1;
  ctx.save();
  for (let i = 0; i < 2; i++) {
    const t = (cycle + i * 0.5) % 1;
    const s = 1.9 - 0.85 * t;
    ctx.beginPath();
    strokeWellEllipse(
      ctx,
      geo,
      view.target.u,
      view.target.v,
      OV.RIDGE_U * s,
      OV.RIDGE_V * s,
    );
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = `rgba(${palette.tint}, ${(0.34 * (1 - t)).toFixed(3)})`;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * "Ponlo aquí": chevrones que caen hacia la diana mientras no hay tejido.
 *
 * Es la respuesta al problema real del primer contacto: el usuario no ve la
 * lente (está bajo su dedo) y la ventana es lo único que la localiza. La diana
 * sola es un dibujo; los chevrones dicen "hacia aquí" sin texto y sin color.
 */
function drawPlaceHint(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  view: WellGuideView,
  palette: WellGuidePalette,
): void {
  const cycle = view.scan;
  const target = projectWellUV(geo, view.target.u, view.target.v);
  const top = projectWellUV(geo, view.target.u, view.target.v - 0.30);
  ctx.save();
  ctx.lineWidth = 1.8;
  ctx.lineCap = 'round';
  for (let i = 0; i < 2; i++) {
    const t = (cycle + i * 0.5) % 1;
    const y = top.y + (target.y - top.y) * (0.15 + 0.55 * t);
    const alpha = 0.55 * (1 - t) * view.breath;
    if (alpha <= 0.02) continue;
    ctx.beginPath();
    ctx.moveTo(target.x - 7, y - 4);
    ctx.lineTo(target.x, y + 2);
    ctx.lineTo(target.x + 7, y - 4);
    ctx.strokeStyle = `rgba(${palette.tint}, ${alpha.toFixed(3)})`;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Relleno de contraste del zócalo DENTRO del cristal.
 *
 * Se pinta ANTES de la onda cardíaca (dentro de `drawPreviewWell3D`): el degradado
 * oscuro NO puede teñir la cresta. La onda fluye por encima del relleno y las dos
 * líneas de texto se repintan DESPUÉS con `drawWellGuideText`, sin volver a
 * extender ninguna franja oscura sobre la señal.
 */
function drawWellScrimFill(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
): void {
  const { nearLeft, nearRight } = geo.quad;
  if (nearRight.x - nearLeft.x < 96) return;
  const topL = projectWellUV(geo, 0, OV.SCRIM_V);
  const topR = projectWellUV(geo, 1, OV.SCRIM_V);
  const grad = ctx.createLinearGradient(0, topL.y, 0, nearLeft.y);
  grad.addColorStop(0, 'rgba(2, 6, 12, 0)');
  grad.addColorStop(0.45, `rgba(2, 6, 12, ${(WELL_VEIL.SCRIM_MAX * 0.55).toFixed(3)})`);
  grad.addColorStop(1, `rgba(2, 6, 12, ${WELL_VEIL.SCRIM_MAX.toFixed(3)})`);
  ctx.beginPath();
  ctx.moveTo(topL.x, topL.y);
  ctx.lineTo(topR.x, topR.y);
  ctx.lineTo(nearRight.x, nearRight.y);
  ctx.lineTo(nearLeft.x, nearLeft.y);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
}

/**
 * Las líneas de texto de la guía (hasta cuatro), DENTRO del cristal y DESPUÉS de la onda.
 *
 * Es la única ruta de texto DE LA GUÍA de la ventana; el HUD (cabecera, métricas,
 * gauge, tendencia y pie) pinta el suyo. El recorte al trapecio es interno,
 * así que ningún glifo puede convertirse en cartel flotante aunque la ventana
 * se esté plegando. La instrucción se reduce desde `OV.TEXT_MAIN` hasta
 * `OV.TEXT_SUB` (11 px, mínimo legible); si aun así no cabe, no se pinta y la
 * guía sigue siendo comprensible sin texto (diana / fantasma / haz).
 */
export function drawWellGuideText(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  view: WellGuideView,
  palette: WellGuidePalette,
  font: string,
): void {
  const { nearLeft, nearRight } = geo.quad;
  if (nearRight.x - nearLeft.x < 96 || view.phase === 'INACTIVE') return;

  ctx.save();
  traceQuad(ctx, geo);
  ctx.clip();

  const anchor = projectWellUV(geo, 0.5, 0.9);
  const maxW = (nearRight.x - nearLeft.x) * 0.86;
  let size = OV.TEXT_MAIN;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  do {
    ctx.font = `bold ${size}px ${font}`;
    if (ctx.measureText(view.instruction).width <= maxW) break;
    size -= 0.5;
  } while (size >= OV.TEXT_SUB);
  // Si ni al mínimo legible cabe, no hay texto: nunca un cartel fuera del cristal.
  if (ctx.measureText(view.instruction).width > maxW) {
    ctx.restore();
    return;
  }

  // Información que antes sólo existía para lectores de pantalla: la pista
  // secundaria y la ambigüedad declarada. Se sitúan ARRIBA de la instrucción
  // pero NUNCA por encima del zócalo, y se omiten si no caben. Nunca una fuente
  // por debajo de 11 px ni un cartel flotante sobre el vídeo.
  const scrimTop = projectWellUV(geo, 0.5, OV.SCRIM_V).y;
  const metaL = projectWellUV(geo, 0, OV.SCRIM_V);
  const metaR = projectWellUV(geo, 1, OV.SCRIM_V);
  const maxMetaW = Math.max(0, (metaR.x - metaL.x) * 0.88);
  let metaY = Math.max(scrimTop + 11, anchor.y - 13);
  ctx.font = `${OV.TEXT_SUB}px ${font}`;
  if (view.rivalNote && metaY >= scrimTop + 11 && ctx.measureText(view.rivalNote).width <= maxMetaW) {
    ctx.fillStyle = TEXT_SUB;
    ctx.fillText(view.rivalNote, anchor.x, metaY);
    metaY -= 12;
  }
  if (view.secondary && metaY >= scrimTop + 11 && ctx.measureText(`→ ${view.secondary}`).width <= maxMetaW) {
    ctx.fillStyle = `rgba(${palette.tint}, 0.82)`;
    ctx.fillText(`→ ${view.secondary}`, anchor.x, metaY);
  }

  // El relleno del zócalo ya aporta contraste: nada de `shadowBlur` en el texto
  // (caro por glifo en móvil y aquí se pinta en cada frame).
  ctx.font = `bold ${size}px ${font}`;
  ctx.fillStyle = view.phase === 'LOCKED' ? palette.tint : TEXT_MAIN;
  ctx.fillText(view.instruction, anchor.x, anchor.y);

  // Punto de estado: el color no es el único canal (posición + texto lo dicen).
  let detailSize = OV.TEXT_SUB;
  ctx.font = `${detailSize}px ${font}`;
  let detailW = ctx.measureText(view.detail).width;
  while (detailW > maxW && detailSize > 9.5) {
    detailSize -= 0.5;
    ctx.font = `${detailSize}px ${font}`;
    detailW = ctx.measureText(view.detail).width;
  }
  if (detailW <= maxW) {
    const dotY = anchor.y + 11;
    ctx.beginPath();
    ctx.arc(anchor.x - detailW / 2 - 8, dotY - 3, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${palette.tint}, ${(0.55 + 0.45 * view.breath).toFixed(3)})`;
    ctx.fill();

    ctx.fillStyle = TEXT_SUB;
    ctx.fillText(view.detail, anchor.x, dotY);
  }
  ctx.restore();
}

/**
 * Dibuja la guía de colocación DENTRO de la ventana.
 *
 * Va después del vídeo y de los velos, y antes del bisel: la huella es un decal
 * sobre el cristal, no un marco.
 */
export function drawWellFingerprintGuide(
  ctx: CanvasRenderingContext2D,
  geo: FloorPreviewGeometry,
  view: WellGuideView,
  palette: WellGuidePalette,
  _font?: string,
  marksAlpha = 1,
): void {
  const locked = view.phase === 'LOCKED';
  const searching = view.phase === 'SEARCH';
  // Sin evidencia no hay nada que alinear: no se pinta ni la diana ni el zócalo
  // (evita cualquier texto flotante cuando el monitor está parado).
  if (view.phase === 'INACTIVE') return;

  const baseAlpha = ctx.globalAlpha;
  const markFade = clamp01(marksAlpha);
  ctx.save();
  traceQuad(ctx, geo);
  ctx.clip();
  // La guía es un decal SUTIL sobre la yema: todas sus crestas, haces y anillos
  // se escalan a la vez para quedar subordinados al vídeo de sangre. `markFade`
  // los desvanece al formarse el corazón (∝ 1−heartMorph) sin tocar el zócalo de
  // contraste del texto, que se repone a `baseAlpha` antes de pintarse.
  ctx.globalAlpha = baseAlpha * WELL_VEIL.GUIDE_SCALE * markFade;

  // 1) DIANA: fija en el centro óptico de la lente. Es la referencia.
  //    Sin `shadowBlur`: el halo sobre trazos es de lo más caro del canvas 2D y
  //    este bucle compite con la captura de frames del detector de latidos.
  ctx.save();
  drawRidgeSet(ctx, geo, view.target.u, view.target.v, 1, {
    baseAlpha: view.targetAlpha * (searching ? 0.75 : 1) * view.breath,
    lineWidth: OV.RIDGE_WIDTH,
    glow: view.scan,
    tint: palette.tint,
    dashed: false,
    contract: locked ? view.lock : 0,
  });
  ctx.restore();

  if (searching) {
    drawSearchReticle(ctx, geo, view, palette);
    drawPlaceHint(ctx, geo, view, palette);
  }
  drawOpticalTargetRing(ctx, geo, view, palette);
  if (!locked) {
    drawOpticalMeterBars(ctx, geo, view, palette);
  }

  // 2) FANTASMA + HAZ: la posición real del dedo y hacia dónde llevarlo.
  if (view.ghostVisible) {
    ctx.save();
    drawRidgeSet(ctx, geo, view.ghost.u, view.ghost.v, view.ghostScale, {
      baseAlpha: view.ghostAlpha * view.breath,
      lineWidth: OV.RIDGE_WIDTH * 0.85,
      glow: view.scan,
      tint: palette.accent,
      dashed: true,
      contract: 0,
    });
    ctx.restore();
    if (view.offset > OV.DEADBAND) drawCorrectionBeam(ctx, geo, view, palette);
  }

  // 3) CONFIRMACIÓN: onda que colapsa con el latido cuando todo está OK.
  if (locked) {
    ctx.save();
    const s = 1.16 - 0.14 * view.lock;
    ctx.beginPath();
    strokeWellEllipse(ctx, geo, view.target.u, view.target.v, OV.RIDGE_U * s, OV.RIDGE_V * s);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = `rgba(${palette.accent}, ${(0.55 - 0.25 * view.lock).toFixed(3)})`;
    ctx.stroke();
    ctx.restore();
  }

  // 4) ZÓCALO: sólo el relleno de contraste, ANTES de la onda. Se restaura el
  //    alpha (el zócalo no es guía: da contraste al texto). Las líneas las
  //    pinta el monitor DESPUÉS con `drawWellGuideText`: ni la onda tapa la
  //    instrucción ni un degradado vuelve a teñir la señal.
  ctx.globalAlpha = baseAlpha;
  drawWellScrimFill(ctx, geo);

  ctx.restore();
}
