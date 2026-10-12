/**
 * VENTANA PREVISUALIZADORA 3D — LÓGICA PURA DE GUÍA (cero canvas, cero estado).
 *
 * Este módulo es la ÚNICA autoridad sobre QUÉ debe decir y mostrar la ventana
 * previsualizadora del monitor 3D (`drawFloorOpticalLens3D` +
 * `drawVisionGuidance3D` en `ppg3dProjection.ts` son solo los pinceles). Separar
 * la decisión del dibujo tiene tres consecuencias medibles:
 *
 *   1. La guía es TESTEABLE sin dispositivo: cada regla es una función pura
 *      sobre telemetría real (nunca sobre valores inventados).
 *   2. No puede haber dos verdades: si el canvas dibuja una flecha y el lector
 *      de pantalla anuncia un texto, ambos salen de la misma función.
 *   3. La degradación es honesta por construcción: sin datos de visión ML, las
 *      funciones devuelven el estado estático explícito, no una posición
 *      adivinada.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * FUNDAMENTO FISIOLÓGICO (por qué la guía es así y no decorativa)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * CÁMARA FRONTAL (rPPG facial). Las regiones con mayor señal de volumen
 * sanguíneo y menor ángulo de reflexión son la FRENTE y los PÓMULOS:
 *   - Haugg et al., “Effectiveness of Remote PPG Construction Methods”,
 *     BioMedical Engineering / PMC9598377 (2022): evaluó frente, mejilla izq.,
 *     mejilla der. y la combinación; la frente rinde mejor a mayor superficie,
 *     y POS/LGI/OMI son los métodos más robustos.
 *   - Wong et al., CVPRW (2022): los píxeles junto a mejillas y frente tienen
 *     ángulos de reflexión pequeños ⇒ correlación rPPG más alta.
 *   - Verkruysse, Svaasand & Nelson, Optics Express 16(26) (2008): ROI facial
 *     original (frente/mejillas sobre piel desnuda).
 *   - Wang et al. (POS, 2016/2017) y Kim et al., Sensors 21(23):7923 (2021):
 *     confirmación de frente + mejillas bilaterales como ROI canónicos.
 * Por eso la máscara marca EXACTAMENTE frente y pómulos, y no ojos ni boca
 * (sin señal de pulso y con movimiento de párpados/labios que inyecta ruido).
 *
 * CÁMARA TRASERA (PPG de dedo). La amplitud AC del PPG frente a la presión de
 * contacto es una campana (relación no lineal volumen–presión transmural):
 *   - Sirkiä et al. (2024), contacto presión ↔ PPG/SpO2/PAT: la amplitud sube
 *     con la presión hasta un óptimo (~20–30 mmHg, "presión ligera") y luego
 *     DECAE — a presión alta la pulsación deja de reconocerse.
 *   - Chandrasekhar et al., IEEE TBME (2020): la forma y amplitud de la onda
 *     cambian marcadamente con la presión; exceso de presión aplana la onda.
 *   - Teng & Zhang (2003) y revisión PMC7570982: el pico de amplitud AC ocurre
 *     en un rango óptimo de fuerza (0.2–1.0 N, individuo-dependiente); por
 *     debajo hay fugas de luz ambiental, por encima se extingue la pulsación.
 * Por eso la ventana tiene manómetro de tres zonas (FLOJO·IDEAL·FUERTE) con
 * instrucciones opuestas en cada extremo: "apoya la yema completa" vs "suelta
 * un poco". No es una decoración: es la campana fisiológica hecha instrucción.
 */

// ─────────────────────────────────────────────────────────────────────────────
// TIPOS
// ─────────────────────────────────────────────────────────────────────────────

/** Zona de presión REAL del pipeline (`resolvePressureZone`). */
export type WindowPressureZone = 'LIGHT' | 'IDEAL' | 'HEAVY' | 'UNKNOWN';

export type GuidanceTone = 'ok' | 'info' | 'warn' | 'danger';

export interface PlacementCue {
  /** Qué debe hacer el usuario, en imperativo corto (cabe en una línea). */
  action: string;
  /** Frase de apoyo (por qué). */
  detail: string;
  tone: GuidanceTone;
}

/** Punto normalizado del vídeo intrínseco [0,1]² (esquina superior izq.). */
export interface NormPoint {
  x: number;
  y: number;
}

/** Rectángulo normalizado del vídeo intrínseco [0,1]². */
export interface NormBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Geometría de la ventana en pantalla (misma firma que `elevatedLensGeom`). */
export interface WindowGeom {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  innerRx: number;
  innerRy: number;
}

/** Geometría de la retícula óptica (objetivo de colocación del dedo). */
export interface ReticleGeom {
  /** Radio del anillo exterior de la retícula. */
  outer: number;
  /** Radio del núcleo de fijación. */
  core: number;
  /** Longitud de las marcas cardinales. */
  tick: number;
  /** Tolerancia de "centrado" en unidades normalizadas de ventana. */
  toleranceX: number;
  toleranceY: number;
}

/** Posición ideal (objetivo) del rostro dentro de la ventana, normalizada. */
export const IDEAL_FACE_TARGET: NormBox = {
  // Ancho 0.62 y alto 0.74 de la caja interna de la ventana: el rostro ocupa
  // sitio suficiente para que las ROI de frente/pómulos tengan píxeles de sobra
  // (Haugg 2022: a mayor superficie, menos ruido), sin desbordar el encuadre.
  x: 0.5 - 0.62 / 2,
  y: 0.46 - 0.74 / 2,
  w: 0.62,
  h: 0.74,
};

/** ROI fisiológicas de la cara, relativas a la caja del rostro (literatura). */
export const FACE_ROI: { kind: 'forehead' | 'cheek-l' | 'cheek-r'; box: NormBox }[] = [
  // Frente: tercio superior del rostro, ancho completo (Haugg 2022: ROI más
  // robusta por superficie y bajo ángulo de reflexión).
  { kind: 'forehead', box: { x: 0.08, y: 0.02, w: 0.84, h: 0.30 } },
  // Pómulos: bajo los ojos, evitando la nariz en el centro.
  { kind: 'cheek-l', box: { x: 0.0, y: 0.38, w: 0.34, h: 0.34 } },
  { kind: 'cheek-r', box: { x: 0.66, y: 0.38, w: 0.34, h: 0.34 } },
];

// ─────────────────────────────────────────────────────────────────────────────
// MAPEO VÍDEO → VENTANA (la única fórmula, compartida por guía y tests)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Proyecta un punto normalizado del vídeo intrínseco a la caja interna de la
 * ventana. `mirror` aplica el espejo de selfie: el vídeo se dibuja volteado
 * en horizontal (modo gym), y las coordenadas de detección vienen del frame
 * INTRÍNSECO (sin voltear), así que el mapeo debe compensarlo.
 */
export function normToWindow(p: NormPoint, g: WindowGeom, mirror = false): { x: number; y: number } {
  const u = mirror ? 0.5 - p.x : p.x - 0.5;
  return {
    x: g.cx + u * 2 * g.innerRx,
    y: g.cy + (p.y - 0.5) * 2 * g.innerRy,
  };
}

/** Proyecta una caja normalizada del vídeo a una elipse de la ventana. */
export function normBoxToWindow(box: NormBox, g: WindowGeom, mirror = false): {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
} {
  const center = normToWindow({ x: box.x + box.w / 2, y: box.y + box.h / 2 }, g, mirror);
  return {
    cx: center.x,
    cy: center.y,
    rx: Math.max(2, box.w * g.innerRx),
    ry: Math.max(2, box.h * g.innerRy),
  };
}

/** Centro normalizado de una caja dentro de la ventana (para deltas). */
export function boxCenterNorm(box: NormBox): NormPoint {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

/**
 * Transforma coordenadas de FRAME COMPLETO a coordenadas del RECORTE CENTRAL
 * CUADRADO que muestra la ventana.
 *
 * Por qué existe: la ventana dibuja `drawImage` con un recorte cuadrado
 * centrado (`size = min(videoWidth, videoHeight)`), es decir NO muestra el
 * frame completo. MediaPipe entrega sus cajas/puntos en coordenadas de frame
 * completo. Sin esta transformación, una cara en el borde del frame se
 * pintaría desplazada dentro de la ventana y la máscara no coincidiría con
 * la imagen. `null` si el vídeo aún no tiene dimensiones (honesto: sin dato).
 */
export function frameToCropNorm(box: NormBox, sw: number, sh: number): NormBox | null {
  if (!(sw > 0) || !(sh > 0)) return null;
  const size = Math.min(sw, sh);
  const sx = (sw - size) / 2;
  const sy = (sh - size) / 2;
  return {
    x: (box.x * sw - sx) / size,
    y: (box.y * sh - sy) / size,
    w: (box.w * sw) / size,
    h: (box.h * sh) / size,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// GUÍA DE DEDO (cámara trasera) — colocación exacta + presión real
// ─────────────────────────────────────────────────────────────────────────────

export type FingerCueKind =
  | 'PLACE' // no hay nada en el encuadre
  | 'CENTER' // el landmark real está lejos del eje óptico
  | 'COVER_MORE' // presión floja / cobertura insuficiente
  | 'RELEASE' // presión excesiva (la campana ya bajó)
  | 'HOLD' // centrado y presión ideal
  | 'STABILIZE'; // colocado, estabilizando

export interface FingerPlacementGeometry {
  lensCoverage: number;
  tipOffset: { x: number; y: number };
  borderLeak: number;
  stability: number;
}

export interface FingerCueInput {
  /** Presencia real del pipeline (dedo/rostro en encuadre). */
  detected: boolean;
  /** Zona de presión REAL (nunca inventada). */
  pressureZone: WindowPressureZone;
  /** Landmarks reales de mano disponibles (guía viva). */
  hasLandmarks: boolean;
  /**
   * Desviación de la yema respecto al eje óptico, en unidades normalizadas de
   * la ventana (0 = perfectamente centrada). `null` = sin dato vivo.
   */
  tipOffset: NormPoint | null;
  /** Etapa real de adquisición del pipeline. */
  acquisitionStage?: 'SEARCHING' | 'STABILIZING' | 'READY';
  /**
   * Geometría sobre caja FIJA del lente (honesta). Cuando está presente,
   * manda sobre landmarks: cubre/fuga/offset se juzgan con ella.
   * Espeja `VITAL_THRESHOLDS.PLACEMENT_GEOMETRY` (valores por defecto abajo).
   */
  placement?: FingerPlacementGeometry | null;
  /**
   * Señal cardíaca viva (READY + calidad ≥ ADEQUATE). `undefined` = legacy
   * (no bloquea HOLD, para no romper llamadores sin dato). `false` → STABILIZE.
   */
  signalLive?: boolean;
}

import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { COLOR } from '@/design/tokens';

/** Umbrales (fuente única: VITAL_THRESHOLDS.PLACEMENT_GEOMETRY, reexportados). */
export const PLACEMENT_DEFAULTS = {
  LENS_COVERAGE_MIN: VITAL_THRESHOLDS.PLACEMENT_GEOMETRY.LENS_COVERAGE_MIN,
  BORDER_LEAK_MAX: VITAL_THRESHOLDS.PLACEMENT_GEOMETRY.BORDER_LEAK_MAX,
  /** Mitades de caja por eje (paridad con RETICLE_TOLERANCE asimétrico). */
  CENTER_TOLERANCE_X: VITAL_THRESHOLDS.PLACEMENT_GEOMETRY.CENTER_TOLERANCE,
  CENTER_TOLERANCE_Y: VITAL_THRESHOLDS.PLACEMENT_GEOMETRY.CENTER_TOLERANCE_Y,
  STABILITY_MIN: VITAL_THRESHOLDS.PLACEMENT_GEOMETRY.STABILITY_MIN,
} as const;

/**
 * Decide la instrucción de colocación del dedo.
 *
 * ORDEN CONJUNTIVO (todas deben pasar para HOLD):
 *  1. Sin detección → PLACE.
 *  2. Geometría mala (cobertura/fuga) → COVER_MORE con causa concreta.
 *  3. Offset vivo (geometría primero, landmarks como refinamiento) → CENTER.
 *  4. Presión HEAVY → RELEASE, LIGHT → COVER_MORE (campana invertida).
 *  5. signalLive falso → STABILIZE (posición OK pero sin pulso vivo).
 *  6. Solo si todo pasa → HOLD (verde). Nunca antes.
 */
export function resolveFingerPlacementCue(input: FingerCueInput): PlacementCue & { kind: FingerCueKind } {
  const { detected, pressureZone, hasLandmarks, tipOffset, acquisitionStage, placement, signalLive } = input;

  if (!detected) {
    return {
      kind: 'PLACE',
      action: 'CUBRE EL LENTE CON LA YEMA',
      detail: 'Sin presionar · tapa también el flash',
      tone: 'info',
    };
  }

  // 2. Geometría sobre caja fija: cobertura y fuga mandan sobre la presión,
  // porque sin sellado óptico la campana AC/DC no es interpretable.
  // Guardia NaN: un campo corrupto (no finito) se trata como peor caso
  // (COVER_MORE), nunca como centrado. Un NaN jamás da HOLD/verde.
  const geo = placement ?? null;
  if (geo) {
    const cov = typeof geo.lensCoverage === 'number' && Number.isFinite(geo.lensCoverage) ? geo.lensCoverage : -1;
    const leak = typeof geo.borderLeak === 'number' && Number.isFinite(geo.borderLeak) ? geo.borderLeak : 2;
    const ox = geo.tipOffset && Number.isFinite(geo.tipOffset.x) ? geo.tipOffset.x : 2;
    const oy = geo.tipOffset && Number.isFinite(geo.tipOffset.y) ? geo.tipOffset.y : 2;
    const stab = typeof geo.stability === 'number' && Number.isFinite(geo.stability) ? geo.stability : 0;
    if (cov < PLACEMENT_DEFAULTS.LENS_COVERAGE_MIN) {
      return {
        kind: 'COVER_MORE',
        action: 'CUBRE EL LENTE COMPLETO',
        detail: 'Tu pulso se lee donde la luz atraviesa la piel',
        tone: 'warn',
      };
    }
    if (leak > PLACEMENT_DEFAULTS.BORDER_LEAK_MAX) {
      return {
        kind: 'COVER_MORE',
        action: 'SELLA LOS BORDES',
        detail: 'La luz se escapa por el borde',
        tone: 'warn',
      };
    }
    // 3a. Offset vivo desde geometría (mitades de caja [−1..1]).
    // tipOffset = centroide − centro: el dedo está al SUR si y>0 (pantalla, y
    // hacia abajo), así que la corrección apunta al NORTE (↑). Eje X análogo.
    const tolX = PLACEMENT_DEFAULTS.CENTER_TOLERANCE_X;
    const tolY = PLACEMENT_DEFAULTS.CENTER_TOLERANCE_Y;
    if (Math.abs(ox) > tolX || Math.abs(oy) > tolY) {
      const arrows: string[] = [];
      if (oy > tolY) arrows.push('↑');
      else if (oy < -tolY) arrows.push('↓');
      if (ox > tolX) arrows.push('←');
      else if (ox < -tolX) arrows.push('→');
      const dir = arrows.length > 0 ? ` ${arrows.join('')}` : '';
      return {
        kind: 'CENTER',
        action: `MUEVE EL DEDO${dir}`,
        detail: 'Centra la yema en el anillo',
        tone: 'warn',
      };
    }
    // 3c. Inestable (recolocándose) aunque centrado: quietud antes que verde.
    if (stab < PLACEMENT_DEFAULTS.STABILITY_MIN) {
      return {
        kind: 'STABILIZE',
        action: acquisitionStage === 'STABILIZING' ? 'QUIETO · ESTABILIZANDO' : 'NO MUEVAS EL DEDO',
        detail: 'Sostén la posición un instante',
        tone: 'info',
      };
    }
  }

  // Presión primero sobre landmarks: los dos extremos de la campana tienen remedios opuestos.
  if (pressureZone === 'HEAVY') {
    return {
      kind: 'RELEASE',
      action: 'SUELTA UN POCO',
      detail: 'Apretar de más aplana el pulso',
      tone: 'danger',
    };
  }
  if (pressureZone === 'LIGHT') {
    return {
      kind: 'COVER_MORE',
      action: 'APOYA LA YEMA COMPLETA',
      detail: 'Cubre todo el lente sin apretar',
      tone: 'warn',
    };
  }

  // 3b. Centrado vivo por landmarks (refinamiento secundario cuando existen).
  if (hasLandmarks && tipOffset) {
    const T = RETICLE_TOLERANCE;
    if (Math.abs(tipOffset.x) > T.x || Math.abs(tipOffset.y) > T.y) {
      return {
        kind: 'CENTER',
        action: 'CENTRA LA YEMA EN LA RETÍCULA',
        detail: 'Mueve el dedo sobre el aro brillante',
        tone: 'warn',
      };
    }
  }

  // 5. Posición OK pero sin señal viva → estabilizar (no prometer).
  if (signalLive === false) {
    return {
      kind: 'STABILIZE',
      action: acquisitionStage === 'STABILIZING' ? 'QUIETO · ESTABILIZANDO' : 'NO MUEVAS EL DEDO',
      detail: 'Busco tu pulso periódico, no solo color',
      tone: 'info',
    };
  }

  if (pressureZone === 'IDEAL') {
    return {
      kind: 'HOLD',
      action: 'MANTÉN ASÍ',
      detail: 'Contacto y presión en rango',
      tone: 'ok',
    };
  }

  return {
    kind: 'STABILIZE',
    action: acquisitionStage === 'STABILIZING' ? 'QUIETO · ESTABILIZANDO' : 'NO MUEVAS EL DEDO',
    detail: 'Midiendo el contacto…',
    tone: 'info',
  };
}

/** Tolerancia de centrado de la yema (unidades normalizadas de ventana). */
export const RETICLE_TOLERANCE: NormPoint = { x: 0.085, y: 0.095 };

// ─────────────────────────────────────────────────────────────────────────────
// GUÍA FACIAL (cámara frontal) — máscara sutil sobre ROIs reales
// ─────────────────────────────────────────────────────────────────────────────

export type FaceCueKind =
  | 'PLACE' // sin rostro detectado
  | 'CLOSER' // rostro pequeño en el encuadre
  | 'FARTHER' // rostro demasiado grande
  | 'ALIGN' // descentrado
  | 'FRONTLIGHT' // mala iluminación/ frontalidad (SQI bajo)
  | 'HOLD';

export interface FaceCueInput {
  /** Presencia real (pipeline o visión ML). */
  facePresent: boolean;
  /** Caja real del rostro en coordenadas normalizadas de ventana. */
  faceBoxNorm: NormBox | null;
  /** Calidad geométrica real [0..1] (scoreFaceGeometry). */
  geometryOverall?: number;
  /** SQI real del pipeline (0–100). */
  sqi: number;
}

/**
 * Decide la instrucción de posicionamiento del rostro.
 *
 * La secuencia reproduce el orden de pérdida de calidad de señal: sin rostro →
 * distancia (relleno de ROI) → centrado → frontalidad/luz. Cada umbral sale de
 * la geometría ideal declarada en `IDEAL_FACE_TARGET`.
 */
export function resolveFacePlacementCue(input: FaceCueInput): PlacementCue & { kind: FaceCueKind } {
  const { facePresent, faceBoxNorm, geometryOverall, sqi } = input;

  if (!facePresent || !faceBoxNorm) {
    return {
      kind: 'PLACE',
      action: 'COLOCA TU ROSTRO EN LA MÁSCARA',
      detail: 'A 30–60 cm · luz frontal suave',
      tone: 'info',
    };
  }

  const fill = faceBoxNorm.w / IDEAL_FACE_TARGET.w;
  const fillH = faceBoxNorm.h / IDEAL_FACE_TARGET.h;

  // Relleno insuficiente: menos píxeles de ROI ⇒ más ruido (Haugg 2022).
  if (fill < 0.74 || fillH < 0.74) {
    return {
      kind: 'CLOSER',
      action: 'ACÉRCATE UN POCO',
      detail: 'El rostro debe llenar la máscara',
      tone: 'warn',
    };
  }
  if (fill > 1.3 || fillH > 1.3) {
    return {
      kind: 'FARTHER',
      action: 'ALÉJATE UN POCO',
      detail: 'El rostro desborda la máscara',
      tone: 'warn',
    };
  }

  const dx = faceBoxNorm.x + faceBoxNorm.w / 2 - (IDEAL_FACE_TARGET.x + IDEAL_FACE_TARGET.w / 2);
  const dy = faceBoxNorm.y + faceBoxNorm.h / 2 - (IDEAL_FACE_TARGET.y + IDEAL_FACE_TARGET.h / 2);
  if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.12) {
    return {
      kind: 'ALIGN',
      action: 'CENTRA TU ROSTRO EN LA MÁSCARA',
      detail: 'Mueve la cabeza hacia el óvalo',
      tone: 'warn',
    };
  }

  // SQI bajo con geometría correcta: el problema es la luz o la frontalidad.
  if (sqi > 0 && sqi < 30) {
    return {
      kind: 'FRONTLIGHT',
      action: 'MEJORA LA LUZ FRONTAL',
      detail: 'Mira de frente · sin contraluz',
      tone: 'warn',
    };
  }

  if (geometryOverall !== undefined && geometryOverall < 0.35) {
    return {
      kind: 'ALIGN',
      action: 'MIRA DE FRENTE A LA CÁMARA',
      detail: 'Evita girar la cabeza',
      tone: 'warn',
    };
  }

  return {
    kind: 'HOLD',
    action: 'MANTÉN LA POSICIÓN',
    detail: 'ROI de frente y pómulos encuadradas',
    tone: 'ok',
  };
}

/**
 * Flecha de recentrado: vector normalizado (ventana) desde el centro del rostro
 * hacia el centro objetivo. Devuelve magnitud y dirección para el pincel.
 */
export function faceAlignVector(faceBoxNorm: NormBox | null): NormPoint {
  if (!faceBoxNorm) return { x: 0, y: 0 };
  const target = boxCenterNorm(IDEAL_FACE_TARGET);
  const center = boxCenterNorm(faceBoxNorm);
  return { x: target.x - center.x, y: target.y - center.y };
}

// ─────────────────────────────────────────────────────────────────────────────
// ETIQUETAS Y ZONAS (texto único, compartido canvas / accesibilidad)
// ─────────────────────────────────────────────────────────────────────────────

const PRESSURE_LABEL: Record<WindowPressureZone, string> = {
  LIGHT: 'FLOJA',
  IDEAL: 'IDEAL',
  HEAVY: 'FUERTE',
  UNKNOWN: '—',
};

/** Etiqueta corta de la zona de presión (una por pantalla, sin %). */
export function pressureZoneLabel(zone: WindowPressureZone): string {
  return PRESSURE_LABEL[zone];
}

/** Etiqueta larga para lectores de pantalla (misma fuente de verdad). */
export function pressureZoneSpoken(zone: WindowPressureZone): string {
  switch (zone) {
    case 'LIGHT':
      return 'presión floja';
    case 'IDEAL':
      return 'presión ideal';
    case 'HEAVY':
      return 'presión excesiva';
    default:
      return 'presión sin dato';
  }
}

/**
 * Color de acento (triple RGB) por zona de presión.
 *
 * Fuente única del color de guía del proyector 3D: deriva de los roles
 * semánticos de `src/design/tokens` (el mismo mapa que `VisionOverlay`), así
 * que un cambio de paleta se hace una sola vez. Devuelve el formato
 * `'r, g, b'` porque los consumidores construyen `rgba(${…}, α)`; la firma no
 * cambia.
 */
export function pressureZoneRgb(zone: WindowPressureZone): string {
  switch (zone) {
    case 'LIGHT':
      return COLOR.warning.rgb.join(', '); // ámbar — falta apoyo
    case 'IDEAL':
      return COLOR.success.rgb.join(', '); // verde — campana en su máximo
    case 'HEAVY':
      return COLOR.danger.rgb.join(', '); // rojo — pulsación extinguida
    default:
      return COLOR.textDim.rgb.join(', '); // gris — sin dato (honesto)
  }
}

/** Color de acento por tono de guía (mismo mapa que `pressureZoneRgb`). */
export function toneRgb(tone: GuidanceTone): string {
  switch (tone) {
    case 'ok':
      return COLOR.success.rgb.join(', ');
    case 'info':
      return COLOR.info.rgb.join(', ');
    case 'warn':
      return COLOR.warning.rgb.join(', ');
    case 'danger':
      return COLOR.danger.rgb.join(', ');
  }
}
