/**
 * GUÍA DACTILAR DE LA LENTE ÓPTICA — lógica pura, sin canvas.
 *
 * QUÉ RESUELVE. La huella dibujada marca el centro óptico objetivo dentro de
 * la preview. El centroide del clasificador es solo una posición aproximada
 * del ROI, no una segmentación del contorno anatómico de la yema. Por eso la
 * interfaz orienta la colocación, pero no afirma que conozca una posición
 * anatómica perfecta.
 *
 * POR QUÉ SE PARTA EN DOS ARCHIVOS. Todo lo de aquí es determinista y se
 * testea sin canvas: relojes de animación, geometría de las crestas, mapeo del
 * centroide REAL del dedo al sistema de la lente y resolución del tono
 * clínico. El pintado vive en `lensGuideRenderer.ts`.
 *
 * HONESTIDAD. Cada entrada es una medida real del pipeline (contacto, presión
 * IEC, progreso de adquisición, cobertura del ROI por teselas «dedo» y
 * centroide del dedo). Cuando un dato no existe se omite su guía en vez de
 * inventarla: `coverage` indefinido apaga los indicadores de cobertura.
 *
 * RENDIMIENTO Y ACCESIBILIDAD. Las animaciones dependen del reloj de pared
 * (`now`), nunca del número de frame, así que son independientes de los FPS; y
 * con `reducedMotion` (WCAG 2.3.3) cada fase se congela en un valor estático.
 * MDN «Optimizing canvas»: nada de `shadowBlur`, nada de gradientes nuevos por
 * fotograma, coordenadas enteras.
 */

import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

export type LensPhase = 'CALIBRATION' | 'LIVE_MONITORING';
export type FingerPressure = 'LIGHT' | 'IDEAL' | 'HEAVY';

/** Estado real que alimenta la guía. Todo opcional salvo lo esencial. */
export interface LensGuideReadout {
  detected: boolean;
  pressure?: FingerPressure;
  /** Cobertura del ROI por teselas «dedo» (0–1). Indefinida = sin medida. */
  coverage?: number;
  /** Progreso monótono de estabilización de adquisición (0–1). */
  progress?: number;
  /** Centroide estimado del ROI, normalizado al fotograma. No es el contorno
   * anatómico de la yema. Indefinido = no dibujar marcador.
   */
  fingerCenter?: { x: number; y: number };
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

/** Desaceleración cúbica: entra rápido, frena al final. */
export function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - (1 - x) ** 3;
}

/**
 * Desaceleración con sobreimpulso (Robert Penner, `c1 = 1.32`): la lente
 * «rebota» 1–2 % al aparecer, que es lo que hace legible una entrada de
 * menos de un segundo sin texto.
 */
export function easeOutBack(t: number): number {
  const x = clamp01(t);
  const c1 = 1.32;
  const c3 = c1 + 1;
  return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2;
}

// ─── Geometría de la lente (una sola fuente para 2D y 3D) ───────────────────

/**
 * Aire entre el aro de la lente y el borde del plot. Escala con el alto para
 * que en plots grandes la lente llene sin besar las tarjetas de métricas
 * (arriba) ni la tira de tendencia (abajo).
 */
export const LENS_EDGE_MARGIN_FRAC = 0.02;
export const LENS_EDGE_MARGIN_MIN = 6;

/**
 * Tope de cordura para tablets/pantallas muy grandes: por encima de esto el
 * cristal taparía la grilla y el contexto del monitor (diámetro ≤ 2·MAX).
 * Aumentado significativamente para que la lente sea verdaderamente útil para
 * el posicionamiento preciso del dedo.
 */
export const CALIBRATION_MAX_RADIUS = 236;
/** Radio de referencia para plots de tamaño normal; nunca fuerza un desbordamiento. */
export const CALIBRATION_MIN_RADIUS = 72;

/** Radio del PIP en monitorización continua: el doble del anterior. */
export const PIP_RADIUS_SMALL = 48;
export const PIP_RADIUS_LARGE = 60;
export const PIP_NARROW_PLOT_W = 380;

/**
 * Radio de la lente en CALIBRACIÓN = el mayor que cabe en el plot.
 *
 * La imagen debe caber completa, incluido el aro de progreso, sin invadir
 * las métricas ni recortarse en pantallas estrechas. El piso
 * (`CALIBRATION_MIN_RADIUS`) nunca se negocia: una referencia más pequeña que
 * eso no orienta a nadie, y el pintor ya recorta la lente al plot.
 */
export function calibrationLensRadius(plotW: number, plotH: number): number {
  if (!Number.isFinite(plotW) || !Number.isFinite(plotH) || plotW <= 0 || plotH <= 0) {
    return CALIBRATION_MIN_RADIUS;
  }
  const margin = Math.max(LENS_EDGE_MARGIN_MIN, plotH * LENS_EDGE_MARGIN_FRAC);
  const fitW = plotW * 0.5 - margin;
  const fitH = plotH * 0.5 - margin;
  // En un plot bajo no se debe recortar la referencia ni el progreso.
  return Math.max(CALIBRATION_MIN_RADIUS, Math.min(CALIBRATION_MAX_RADIUS, fitW, fitH));
}

export function pipLensRadius(plotW: number): number {
  return plotW < PIP_NARROW_PLOT_W ? PIP_RADIUS_SMALL : PIP_RADIUS_LARGE;
}

// ─── Relojes de animación ───────────────────────────────────────────────────

export const INTRO_APPEAR_MS = 620;
export const INTRO_LOCK_MS = 520;
export const SCAN_PERIOD_MS = 2600;
export const BREATH_PERIOD_MS = 2200;

/**
 * Reloj de la intro. MUTA en sitio a propósito: corre en el lazo de dibujo y
 * no puede asignar por fotograma (misma razón que `sweepPulse` en el renderer).
 */
export interface LensIntroClock {
  phase: LensPhase | null;
  appearAt: number;
  lockAt: number;
  wasDetected: boolean;
}

export interface LensIntro {
  clock: LensIntroClock;
  /** 0→1 aparición de la lente (cambio de fase). */
  appear: number;
  /** 0→1 enganche cuando el dedo aparece por primera vez en esta fase. */
  lock: number;
}

export function createLensIntroClock(): LensIntroClock {
  return { phase: null, appearAt: 0, lockAt: -1, wasDetected: false };
}

/**
 * Avanza el reloj y devuelve los dos progresos de la intro.
 *
 * DOS RELOJES, NO UNO. `appear` es la entrada de la lente (cambio de fase:
 * calibrar → medir); `lock` es el instante en que el dedo se detecta, que es
 * el momento en que el usuario necesita saber «sí, es aquí». Se separan porque
 * ocurren en momentos distintos y cada uno tiene su propia animación.
 */
export function advanceLensIntro(
  clock: LensIntroClock,
  phase: LensPhase,
  detected: boolean,
  now: number,
  reducedMotion: boolean,
): LensIntro {
  if (clock.phase !== phase) {
    clock.phase = phase;
    clock.appearAt = now;
    clock.lockAt = -1;
    clock.wasDetected = false;
  }
  if (detected && !clock.wasDetected) clock.lockAt = now;
  clock.wasDetected = detected;

  if (reducedMotion) {
    // Sin movimiento: la lente aparece ya montada y el enganche, resuelto.
    return { clock, appear: 1, lock: 1 };
  }

  const appear = clamp01((now - clock.appearAt) / INTRO_APPEAR_MS);
  const lock = clock.lockAt >= 0 ? clamp01((now - clock.lockAt) / INTRO_LOCK_MS) : 0;
  return { clock, appear, lock };
}

/**
 * Ángulo del barrido del lector de huellas, en radianes.
 *
 * El periodo lo manda el estado REAL (`scanPeriodMsFor`): mientras hay algo
 * que corregir el barrido corre; cuando la lectura ya es buena, se calma. Sin
 * ese tercer argumento el ángulo usa el periodo nominal de 2.6 s.
 */
export function scanAngle(now: number, reducedMotion: boolean, periodMs: number = SCAN_PERIOD_MS): number {
  if (reducedMotion) return -Math.PI / 2;
  const period = Number.isFinite(periodMs) && periodMs > 0 ? periodMs : SCAN_PERIOD_MS;
  const phase = ((now % period) + period) % period;
  return (phase / period) * Math.PI * 2;
}

/** Fase de respiración 0→1 del aro (movimiento continuo durante la medida). */
export function breathPhase(now: number, reducedMotion: boolean): number {
  if (reducedMotion) return 0;
  const phase = ((now % BREATH_PERIOD_MS) + BREATH_PERIOD_MS) % BREATH_PERIOD_MS;
  return phase / BREATH_PERIOD_MS;
}

// ─── Crestas de la huella (dactilograma) ────────────────────────────────────

export interface RidgeArc {
  rx: number;
  ry: number;
  start: number;
  end: number;
}

export const RIDGE_COUNT = 9;
export const RIDGE_INNER_FRAC = 0.30;
export const RIDGE_OUTER_FRAC = 0.84;
export const RIDGE_ASPECT = 0.94;

/**
 * Construye las crestas como arcos concéntricos abiertos por abajo.
 *
 * POR QUÉ ABIERTOS. Una huella real no es una diana: el patrón de la yema se
 * cierra en el núcleo y se abre hacia el pliegue de flexión. Ese hueco
 * inferior es lo que hace que el dibujo se lea como huella dactilar y no como
 * un blanco de tiro, y además deja sitio a la etiqueta de progreso.
 *
 * Devuelve «descriptores» y no un `Path2D`: así es testeable sin DOM y el
 * pintor decide si reutiliza un path cacheado.
 */
export function buildFingerprintRidges(
  radius: number,
  count: number = RIDGE_COUNT,
): RidgeArc[] {
  const arcs: RidgeArc[] = [];
  if (!(radius > 0) || count <= 0) return arcs;
  const inner = radius * RIDGE_INNER_FRAC;
  const outer = radius * RIDGE_OUTER_FRAC;
  const gapCenter = Math.PI / 2; // abajo: hacia la muñeca
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0 : i / (count - 1);
    const r = inner + (outer - inner) * t;
    // El hueco crece hacia fuera: denso en el núcleo, abierto en el borde.
    const gapHalf = 0.32 + 0.42 * t;
    arcs.push({
      rx: r,
      ry: r * RIDGE_ASPECT,
      start: gapCenter + gapHalf,
      end: gapCenter - gapHalf + Math.PI * 2,
    });
  }
  return arcs;
}

// ─── Mapeo del dedo real al sistema de la lente ─────────────────────────────

/**
 * Convierte el centroide del dedo (coordenadas normalizadas del FOTOGRAMA) a
 * coordenadas normalizadas del RECORTE que muestra la lente.
 *
 * QUÉ MAPEA. La lente dibuja un cuadrado centrado de lado `min(sw, sh)` del
 * frame, así que un punto a la derecha del frame no es «media lente a la
 * derecha»: depende del recorte. Sin esta corrección el indicador mentiría en
 * toda cámara no cuadrada.
 */
export function mapFrameToLens(
  fx: number,
  fy: number,
  frameW: number,
  frameH: number,
): { u: number; v: number } | null {
  if (
    !Number.isFinite(fx) || !Number.isFinite(fy) ||
    !Number.isFinite(frameW) || !Number.isFinite(frameH) ||
    !(frameW > 0) || !(frameH > 0) ||
    fx < 0 || fx > 1 || fy < 0 || fy > 1
  ) return null;
  const size = Math.min(frameW, frameH);
  const sx = (frameW - size) / 2;
  const sy = (frameH - size) / 2;
  const u = (fx * frameW - sx) / size;
  const v = (fy * frameH - sy) / size;
  // Verificar que el punto esté dentro del crop cuadrado
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { u, v };
}

// ─── Tono clínico de la guía ────────────────────────────────────────────────

/** Criterio de cobertura del ROI para el feedback; no mide el área del lente. */
export const COVERAGE_MIN_FOR_GUIDE = VITAL_THRESHOLDS.PLACEMENT.PAD_COVERAGE_MIN;

export const GUIDE_TONE_COLORS = {
  SEARCH: '#fde047',   // TEXT_WARN  — falta el dedo
  COVER: '#fde047',    // TEXT_WARN  — dedo presente pero no cubre
  RELEASE: '#FF3333',  // ALARM_HIGH — presión excesiva
  CONTACT: '#00FF41',  // SIGNAL     — contacto con cobertura suficiente del ROI
} as const;

export type GuideToneId = 'SEARCH' | 'COVER' | 'RELEASE' | 'CONTACT';

export interface GuideTone {
  id: GuideToneId;
  accent: string;
  /** Una palabra para el PIP, donde el héroe verbal DOM ya está oculto. */
  micro: string;
  /** true = contacto y cobertura del ROI suficientes; no certifica alineación anatómica. */
  locked: boolean;
}

/**
 * Resuelve el tono a partir de medidas REALES. El orden importa: la causa
 * antes que el síntoma (misma regla que `resolveAcquisitionStatus`), de modo
 * que «suelta presión» nunca se enmascara como «cubre el lente».
 */
export function resolveGuideTone(readout: LensGuideReadout): GuideTone {
  if (readout.pressure === 'HEAVY') {
    return { id: 'RELEASE', accent: GUIDE_TONE_COLORS.RELEASE, micro: 'SUELTA', locked: false };
  }
  if (!readout.detected) {
    return { id: 'SEARCH', accent: GUIDE_TONE_COLORS.SEARCH, micro: 'COLOCA', locked: false };
  }
  if (
    typeof readout.coverage !== 'number' || !Number.isFinite(readout.coverage) ||
    readout.coverage < 0 || readout.coverage > 1
  ) {
    return { id: 'COVER', accent: GUIDE_TONE_COLORS.COVER, micro: 'AJUSTA', locked: false };
  }
  if (readout.coverage < COVERAGE_MIN_FOR_GUIDE) {
    return { id: 'COVER', accent: GUIDE_TONE_COLORS.COVER, micro: 'CUBRE', locked: false };
  }
  return { id: 'CONTACT', accent: GUIDE_TONE_COLORS.CONTACT, micro: 'CONTACTO', locked: true };
}

/** Opacidad de las crestas: guían cuando hay que colocar, se retiran al lograrlo. */
export const RIDGE_ALPHA_GUIDING = 0.85;
export const RIDGE_ALPHA_LOCKED = 0.20;

export function ridgeAlpha(locked: boolean): number {
  return locked ? RIDGE_ALPHA_LOCKED : RIDGE_ALPHA_GUIDING;
}

/**
 * Fuerza de las flechas de cobertura (0–1). Solo se enciende cuando hay una
 * medida de cobertura por debajo del umbral: sin dato, no se acusa al usuario
 * de algo que no se ha medido.
 */
export function coverageHintStrength(readout: LensGuideReadout): number {
  if (!readout.detected) return 1;
  if (typeof readout.coverage !== 'number') return 0;
  if (readout.coverage >= COVERAGE_MIN_FOR_GUIDE) return 0;
  const deficit = (COVERAGE_MIN_FOR_GUIDE - readout.coverage) / COVERAGE_MIN_FOR_GUIDE;
  return clamp01(deficit);
}

/**
 * Fracción del aro de progreso (0–1) que procede pintar. Se aísla aquí porque
 * la usan el 2D y el 3D y debe ser idéntica en ambos: el mismo dato, el mismo
 * arco.
 */
export function progressFraction(readout: LensGuideReadout): number {
  return clamp01(readout.progress ?? 0);
}

/**
 * Fuente minima de la que se deriva la lectura. Es estructural a proposito:
 * `lensGuide` no importa el estado del renderer (seria un ciclo), solo exige
 * la forma de los campos que consume.
 */
export interface LensReadoutSource {
  isFingerDetected: boolean;
  faceDetected?: boolean;
  measurementMode?: 'finger' | 'gym';
  diagnostics?: {
    fingerPressure?: FingerPressure;
    coverageRatio?: number;
    acquisitionProgress?: number;
    fingerCenter?: { x: number; y: number };
  };
}

/**
 * Unico mapeo de "estado real del pipeline" a "lectura de la guia".
 *
 * POR QUE EXISTE. El 2D y el 3D tienen que resolver EXACTAMENTE el mismo
 * estado a partir del mismo dato; dos mapeos paralelos serian dos fuentes de
 * verdad que acaban divergiendo (la lente diria "CUBRE" en 2D y "OPTIMO" en
 * 3D con la misma senal). Aqui esta el unico mapeo y es testeable sin canvas.
 *
 * HONESTIDAD: ningun campo se inventa. Lo que el pipeline no mide llega
 * `undefined` y el pintor apaga esa senal en vez de rellenarla.
 */
export function resolveLensReadout(p: LensReadoutSource): LensGuideReadout {
  const isGym = p.measurementMode === 'gym';
  const d = p.diagnostics;
  return {
    detected: isGym ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected,
    pressure: d?.fingerPressure,
    coverage: d?.coverageRatio,
    progress: d?.acquisitionProgress,
    fingerCenter: d?.fingerCenter,
  };
}

/**
 * Desviacion del centroide real respecto del centro optico, en fraccion del
 * radio util. Devuelve `null` si no hay dato: el indicador se apaga en vez de
 * colocarse en un punto inventado.
 */
export function fingerOffsetFromCenter(
  readout: LensGuideReadout,
  frameW: number,
  frameH: number,
): { u: number; v: number; distance: number } | null {
  const center = readout.fingerCenter;
  if (!center || !readout.detected) return null;
  const mapped = mapFrameToLens(center.x, center.y, frameW, frameH);
  if (!mapped || mapped.u < 0 || mapped.u > 1 || mapped.v < 0 || mapped.v > 1) return null;
  const { u, v } = mapped;
  const du = u - 0.5;
  const dv = v - 0.5;
  return { u, v, distance: Math.hypot(du, dv) };
}

/** Desviación a partir de la cual se dibuja el vector hacia el centro. */
export const OFFSET_HINT_MIN_DISTANCE = 0.14;

/** Instrucción dentro del visor, calculada solo con señales disponibles. */
export interface PlacementGuidance {
  heading: string;
  detail: string;
  direction: { x: number; y: number } | null;
  /** Cobertura suficiente NO equivale a alineación anatómica certificada. */
  ready: boolean;
}

export function resolvePlacementGuidance(
  readout: LensGuideReadout,
  frameW: number,
  frameH: number,
): PlacementGuidance {
  if (!readout.detected) return {
    heading: 'Coloca la yema', detail: 'Cubre la cámara trasera sin apretar',
    direction: null, ready: false,
  };
  if (readout.pressure === 'HEAVY') return {
    heading: 'Afloja la presión', detail: 'Apoya el dedo suavemente',
    direction: null, ready: false,
  };
  const offset = fingerOffsetFromCenter(readout, frameW, frameH);
  // El centroide es aproximado y puede faltar; jamás inventar una flecha.
  if (offset && offset.distance > OFFSET_HINT_MIN_DISTANCE) {
    const dx = 0.5 - offset.u;
    const dy = 0.5 - offset.v;
    const horizontal = Math.abs(dx) > 0.09 ? (dx > 0 ? 'derecha' : 'izquierda') : '';
    const vertical = Math.abs(dy) > 0.09 ? (dy > 0 ? 'abajo' : 'arriba') : '';
    const direction = [horizontal, vertical].filter(Boolean).join(' y ');
    return {
      heading: `Desliza hacia ${direction || 'el centro'}`,
      detail: 'Sigue la flecha hasta el centro de la cámara',
      direction: { x: dx / offset.distance, y: dy / offset.distance }, ready: false,
    };
  }
  const tone = resolveGuideTone(readout);
  if (!tone.locked) return {
    heading: 'Cubre toda la cámara', detail: 'Ajusta la yema sin presionar',
    direction: null, ready: false,
  };
  return {
    heading: 'Mantén el dedo quieto', detail: 'Contacto suficiente · leyendo la señal',
    direction: null, ready: true,
  };
}

// ─── Etapa de colocación: ventana de referencia interactiva ──────────────────
//
// La lente sola dice «aquí». La ETAPA añade lo que la lente no puede: cuánto
// falta para llegar (flechas por eje), a qué velocidad debe latir el escáner y
// qué palabras usar. Todo se deriva de las MISMAS medidas reales que ya
// consume el pintor: si un dato no existe, su guía se apaga en lugar de
// inventarse (regla de honestidad de `LensGuideReadout`).

/**
 * Desplazamiento del centroide que satura una flecha. Moverlo un 22 % del
 * semiancho útil de la lente ya es «desplázate», no «ajuste fino»: por debajo
 * la flecha sería ruido, por encima pierde sentido seguir creciendo.
 */
export const PLACEMENT_AXIS_FULL_SCALE = 0.22;

/** Fuerza por debajo de la cual la flecha es un fantasma: existe, no exige. */
export const PLACEMENT_ARROW_GHOST = 0.08;

/** Fuerza de cada flecha (0–1) y magnitud total del movimiento requerido. */
export interface PlacementArrows {
  left: number;
  right: number;
  up: number;
  down: number;
  /** Magnitud total del desplazamiento pendiente, normalizada 0–1. */
  magnitude: number;
}

const NO_ARROWS: PlacementArrows = Object.freeze({
  left: 0, right: 0, up: 0, down: 0, magnitude: 0,
});

/** Saturación por eje: lineal y simétrica, sin inventar dirección. */
function axisStrength(delta: number): number {
  return clamp01(Math.abs(delta) / PLACEMENT_AXIS_FULL_SCALE);
}

/**
 * Fuerza de las cuatro flechas a partir del centroide REAL.
 *
 * SIN CENTROIDE NO HAY FLECHAS. Devuelve todo a cero: la etapa muestra entonces
 * el héroe verbal («coloca la yema») en lugar de acusar un desplazamiento que
 * nadie ha medido. Es la misma regla que `fingerOffsetFromCenter`.
 */
export function resolvePlacementArrows(
  readout: LensGuideReadout,
  frameW: number,
  frameH: number,
): PlacementArrows {
  const offset = fingerOffsetFromCenter(readout, frameW, frameH);
  if (!offset) return NO_ARROWS;
  // Vector de corrección: del dedo REAL hacia el centro óptico.
  const dx = 0.5 - offset.u; // > 0 → hay que mover a la derecha
  const dy = 0.5 - offset.v; // > 0 → hay que mover hacia abajo
  return {
    right: axisStrength(dx),
    left: axisStrength(-dx),
    down: axisStrength(dy),
    up: axisStrength(-dy),
    magnitude: clamp01(Math.hypot(dx, dy) / PLACEMENT_AXIS_FULL_SCALE),
  };
}

/**
 * Distancia al centro óptico normalizada 0–1 (0 = centrado). Alimenta el anillo
 * de distancia de la etapa. Sin centroide medible devuelve 0: la etapa no
 * inventa una distancia que no sabe.
 */
export function centerOffsetRatio(
  readout: LensGuideReadout,
  frameW: number,
  frameH: number,
): number {
  const offset = fingerOffsetFromCenter(readout, frameW, frameH);
  if (!offset) return 0;
  return clamp01(offset.distance / PLACEMENT_AXIS_FULL_SCALE);
}

/**
 * Intensidad del escáner (0–1) derivada del estado REAL.
 *
 * La metáfora: el barrido lee la yema. Lee deprisa cuando hay un problema que
 * resolver (falta el dedo, no cubre, aprieta) y se calma cuando la lectura ya
 * es buena. Un escáner que gira siempre a la misma velocidad no informa de
 * nada; éste sí.
 */
export function scanIntensity(readout: LensGuideReadout): number {
  if (readout.pressure === 'HEAVY') return 1;
  if (!readout.detected) return 0.75;
  if (typeof readout.coverage !== 'number' || !Number.isFinite(readout.coverage)) return 0.55;
  if (readout.coverage < COVERAGE_MIN_FOR_GUIDE) return 0.85;
  return 0.22;
}

/** Periodo del barrido en ms según la intensidad (más intenso = más rápido). */
export function scanPeriodMsFor(readout: LensGuideReadout, reducedMotion: boolean): number {
  if (reducedMotion) return SCAN_PERIOD_MS;
  const k = 0.45 + 1.35 * scanIntensity(readout);
  return SCAN_PERIOD_MS / k;
}

/** Palabras de presión para la etapa (una por estado medido, sin sinónimos). */
export const PRESSURE_LABELS: Readonly<Record<FingerPressure, string>> = Object.freeze({
  LIGHT: 'PRESIÓN SUAVE',
  IDEAL: 'PRESIÓN IDEAL',
  HEAVY: 'PRESIÓN EXCESIVA',
});

// ─── Sala de la ventana de referencia (geometría de la colocación) ───────────
//
// La lente clásica se calcula contra el plot: cabe, pero su corona (el arco de
// progreso a 1.12·R, las escuadras, el halo) sobresale y ACABA RECORTADA por
// el clip del plot —en móvil, el extremo del arco desaparecía en el borde—.
//
// La sala corrige eso con dos ideas, ninguna decorativa:
//
//  1. LA SALA. Durante la colocación manda la ventana de referencia: la banda
//     de métricas está vacía (el héroe DOM la ocupa) y la tira de tendencia no
//     tiene dato que mostrar. Ese espacio libre es la sala; la ventana crece
//     dentro de ella EN VEZ de recortarse contra el plot.
//  2. LA CORONA. Lo que sobresale del cristal se comprime proporcionalmente
//     (nunca se recorta): un arco de progreso cortado es información perdida,
//     y aquí el progreso ES la lectura.
//
// INVARIANTE DE SEGURIDAD. El borde superior del cristal se queda EXACTAMENTE
// donde estaba el clásico: el héroe DOM se posiciona desde esa geometría y el
// diseño actual ya garantiza su despeje. La sala sólo crece hacia abajo y
// hacia los lados.

/** Aire mínimo entre la ventana y los bordes de la sala (px CSS). */
export const PLACEMENT_ROOM_INSET = 8;

/**
 * Crecimiento sutil máximo sobre el encaje clásico (+14 %). Es un techo a
 * propósito: la ventana debe notarse, no convertirse en otra pantalla.
 */
export const PLACEMENT_GROWTH_MAX = 1.14;

/** Desplazamientos nominales de la corona, en fracción del radio del cristal. */
export const CROWN_ARC_OFFSET = 0.12;      // arco de progreso
export const CROWN_BRACKET_OFFSET = 0.076; // punta de las escuadras (1.045 + brazo)
export const CROWN_BEAT_OFFSET = 0.20;     // anillo de latido (DOM)
export const CROWN_SPIN_OFFSET = 0.30;     // aro giro (DOM) — el más externo
/** Desplazamiento nominal máximo de la corona: la referencia de compresión. */
export const CROWN_NOMINAL_MAX = CROWN_SPIN_OFFSET;

/** Rectángulo de la sala, en px CSS. */
export interface PlacementRoom {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Geometría completa de la ventana dentro de la sala. */
export interface PlacementLensWindow {
  cx: number;
  cy: number;
  /** Radio del cristal (borde interior). */
  radius: number;
  /** Sala disponible. */
  room: PlacementRoom;
  /** Radio clásico contra el plot: la referencia desde la que crece la sala. */
  classicRadius: number;
  /** Alcance libre desde el centro hasta el borde de la sala (px). */
  reach: number;
  /** 0–1: compresión de la corona (1 = nominal). */
  crown: number;
}

/** Lo que la sala necesita saber del layout (sin importar el tipo del renderer). */
export interface PlacementRoomInput {
  /** Ancho del lienzo en px CSS. */
  width: number;
  plot: { x: number; y: number; w: number; h: number; centerY: number };
  /** Borde superior del pie HRV (y): la sala no lo atraviesa. */
  footerY: number;
}

/**
 * Radio absoluto de un elemento de la corona.
 *
 * La parte que sobresale del cristal se comprime con `crown` (0 = todo pegado
 * al aro) y nunca pasa de `reach` menos el grosor: la sala manda. Un elemento
 * recortado sería información desaparecida; uno comprimido sigue diciendo lo
 * mismo, sólo más junto.
 */
export function crownOffset(
  offset: number,
  radius: number,
  crown: number,
  reach: number,
): number {
  const off = Number.isFinite(offset) ? Math.max(0, offset) : 0;
  const nominal = radius * (1 + off * clamp01(crown));
  // Alcance desconocido (NaN): la corona se pega al cristal. Es el lado
  // conservador —nunca se dibuja más allá de lo que se sabe que cabe—.
  const limit = Math.max(
    radius + 0.5,
    Number.isFinite(reach) ? reach - 1.5 : radius + 0.5,
  );
  return Math.min(nominal, limit);
}

/**
 * Geometría de la ventana de referencia en la sala de colocación.
 *
 * PURA Y SIN CANVAS a propósito: la pinta el canvas, la retícula DOM se
 * posiciona con ella y el snapshot la publica. Un solo cálculo para los tres.
 */
export function placementLensWindow(input: PlacementRoomInput): PlacementLensWindow {
  const { plot, width } = input;
  const classic = calibrationLensRadius(plot.w, plot.h);
  const cx = plot.x + plot.w / 2;
  const room: PlacementRoom = {
    top: plot.y - PLACEMENT_ROOM_INSET,
    bottom: (Number.isFinite(input.footerY) ? input.footerY : width) - PLACEMENT_ROOM_INSET,
    left: PLACEMENT_ROOM_INSET,
    right: width - PLACEMENT_ROOM_INSET,
  };

  const fallback: PlacementLensWindow = {
    cx,
    cy: plot.centerY,
    radius: classic,
    room,
    classicRadius: classic,
    reach: classic * (1 + CROWN_NOMINAL_MAX),
    crown: 1,
  };

  // Layout degenerado: se responde con la geometría clásica, nunca con una
  // ventana inventada en un sitio que no existe.
  if (
    !Number.isFinite(width) || width <= 0 ||
    !Number.isFinite(plot.w) || plot.w <= 0 || !Number.isFinite(plot.h) || plot.h <= 0 ||
    !(room.bottom > room.top)
  ) {
    return fallback;
  }

  // El borde superior del cristal NO se mueve (invariante del héroe DOM).
  const glassTop = plot.centerY - classic;
  // El cristal sólo puede crecer si la sala empieza en su borde o más abajo.
  const roomTop = Math.min(room.top, glassTop);

  const sideRoom = Math.min(cx - room.left, room.right - cx);
  // Doble de cristal + la corona que cabe detrás, con su aire.
  const belowRoom = (room.bottom - PLACEMENT_ROOM_INSET - glassTop) / (2 + CROWN_ARC_OFFSET);
  const radius = clamp(
    Math.min(classic * PLACEMENT_GROWTH_MAX, sideRoom - PLACEMENT_ROOM_INSET, belowRoom),
    CALIBRATION_MIN_RADIUS,
    classic * PLACEMENT_GROWTH_MAX,
  );

  const cy = glassTop + radius;

  // Alcance real desde el centro de la ventana hasta el borde de la sala: lo
  // usa el pintor como tope absoluto de la corona.
  const reach = Math.max(1, Math.min(cx - room.left, room.right - cx, cy - roomTop, room.bottom - cy));

  // La corona se comprime para caber en la banda MÁS ESTRECHA alrededor del
  // cristal, manteniendo sus proporciones nominales.
  const band = Math.max(0, Math.min(glassTop - roomTop, room.bottom - cy, sideRoom - radius) - 1);
  const crown = clamp01(band / (CROWN_NOMINAL_MAX * radius));

  return { cx, cy, radius, room: { ...room, top: roomTop }, classicRadius: classic, reach, crown };
}
