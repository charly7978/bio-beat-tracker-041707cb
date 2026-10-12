/**
 * PPG 3D PROJECTION — Monitor cardíaco profesional en perspectiva real.
 *
 * Render en CANVAS 2D PURO con proyección pinhole 1/z (cero Three.js, cero WebGL).
 * Lenguaje visual clínico idéntico al modo 2D premium (fósforo 3 pasadas de
 * `CLINICAL_PALETTE` / `CARDIAC_WAVE_CONFIG`), elevado a arquitectura 3D.
 *
 *   1) GRILLA-PISO 3D fluida (Z-travel continuo con smoothstep), resplandor
 *      atmosférico en el horizonte y ondas de choque elípticas en el piso.
 *   2) MURO VOLUMÉTRICO DE LA ONDA, DE PIE SOBRE LA GRILLA:
 *      - Su LÍNEA DE PIE vive EXACTAMENTE en el plano del piso (misma
 *        `floorPoint` 1/z que filas y columnas): el extremo antiguo (u=0) yace
 *        más hondo en la grilla y el extremo nuevo (u=1) en la fila frontal —
 *        el pie es una diagonal del piso en perspectiva real, siempre dentro
 *        del trapecio de la grilla (la profundidad lateral se acota al ancho
 *        físico del piso en cada z).
 *      - La amplitud es ALTURA PERPENDICULAR verdadera al piso, escalada por la
 *        1/z de la profundidad de CADA muestra (s(u)): lectura clínica nítida
 *        (igual que el modo 2D) con perspectiva real por muestra, sin cortina
 *        plana y sin aplanar la amplitud en el suelo.
 *      - Cinta volumétrica: extrusión en Z (RIBBON_Z) con cara superior visible
 *        (la cámara mira el piso desde arriba) + reflejo EXACTO sobre el piso
 *        (espejo del plano: y_refl = 2·groundY − y_cresta) + brillo de contacto
 *        a lo largo del pie.
 *      - Cresta con fósforo clínico 3 pasadas IDÉNTICO al modo 2D
 *        (`CARDIAC_WAVE_CONFIG` + `CLINICAL_PALETTE`: bloom/glow/core + núcleo
 *        blanco) y anchura física por bandas 1/z; arritmia en carmesí clínico.
 *      - Fiduciales SYS/DIA/T/DIC de calibre sobre la cara del muro, tomados
 *        de la MISMA detección canónica del modo 2D
 *        (`detectPhysiologicalFiducials`) — mismos marcadores en ambos modos;
 *        cursor de cabeza con anillos de pulso.
 *   3) FLUIDEZ MÁXIMA: proyector memoizado, pools TypedArray, math escalar sin
 *      asignaciones en el camino caliente, decimación adaptativa del camino
 *      (≤ PATH_MAX pts), caché de gradientes, cero shadowBlur por frame.
 */
import {
  CARDIAC_WAVE_CONFIG,
  CLINICAL_PALETTE,
  WINDOW_MS,
  detectPhysiologicalFiducials,
  trimToWidth,
  type PpgRenderState,
  type WaveCoord as WaveCoordRT,
} from './ppgCanvasRenderer';
import { acquireVideoFrame } from './videoFrame';
import { resolveStatusBadge } from './acquisitionStatus';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { TYPE, COLOR } from '@/design/tokens';
import { rgba } from '@/design/color';
import {
  FACE_ROI,
  IDEAL_FACE_TARGET,
  frameToCropNorm,
  normBoxToWindow,
  normToWindow,
  pressureZoneLabel,
  pressureZoneRgb,
  resolveFacePlacementCue,
  resolveFingerPlacementCue,
  faceAlignVector,
  toneRgb,
  type PlacementCue,
  type NormBox,
  type NormPoint,
  type WindowGeom,
  type WindowPressureZone,
} from './previewWindow';
import { scoreFaceGeometry } from '@/lib/vision/faceGeometry';
import { fingerRoiFromLandmarks } from '@/lib/vision/fingerGeometry';
import { getGradient, quantize } from './gradientCache';
import { getSharedTextMetricsCache } from './compositor/textMetricsCache';

const FONT = '"SF Mono", Consolas, "Roboto Mono", "JetBrains Mono", monospace';

export interface WaveCoord {
  x: number;
  y: number;
  isArr: boolean;
  val: number;
}

export interface WaveGeom {
  waveBaseY: number;
  waveH: number;
  midValue: number;
}

interface ProjPoint {
  x: number;
  y: number;
  scale: number;
}

export interface Projector {
  horizonY: number;
  nearY: number;
  vpX: number;
  plotX: number;
  plotW: number;
  zNear: number;
  zFar: number;
  floorSpanY: number;
  /** Profundidad Z que gana el pie antiguo (u=0): yaw del muro sobre la grilla. */
  waveYawZ: number;
  floorPoint: (xWorld: number, zWorld: number) => ProjPoint;
  /** Z del piso bajo el muro para una posición temporal u ∈ [0,1] (u=1 ⇒ frontal). */
  waveFootZ: (u: number) => number;
  /** Pie del muro: punto EXACTO en el plano de la grilla (misma floorPoint 1/z). */
  waveFootPoint: (u: number) => ProjPoint;
  /**
   * Cresta frontal del muro: altura h PERPENDICULAR al piso escalada por la
   * 1/z de la profundidad de ESA muestra (s(u)) — perspectiva real por muestra.
   */
  waveCrestPoint: (u: number, h: number) => ProjPoint;
  /** Cresta trasera: extrusión en Z de la cinta volumétrica (cara superior). */
  waveBackPoint: (u: number, h: number) => ProjPoint;
  /**
   * Variantes escalares sin asignaciones (camino caliente): escriben
   * [x, y, scale] en el array dado. Fórmulas idénticas a los métodos de
   * objeto, implementadas UNA sola vez dentro del proyector.
   */
  writeFoot: (u: number, out: Float32Array | Float64Array) => void;
  writeCrest: (u: number, h: number, out: Float32Array | Float64Array) => void;
  writeBack: (u: number, h: number, out: Float32Array | Float64Array) => void;
}

// Calibración de cámara virtual en perspectiva
const Z_NEAR = 1.0;
const Z_FAR = 5.6;
const HORIZON_FRAC = 0.08;
const NEAR_MARGIN_PX = 32;
const MAX_LIFT_FRAC = 0.65;
/**
 * MURO DE LA ONDA DE PIE SOBRE LA GRILLA — perspectiva real, altura clínica.
 *
 * El pie del muro recorre el piso en diagonal de profundidad: u=1 (cabeza de
 * señal) en la fila frontal (z = Z_NEAR) y u=0 (extremo antiguo) `WAVE_YAW_Z`
 * unidades más hondo, con `intensity` calibrando el yaw. La amplitud sube
 * perpendicular al piso con la 1/z de cada u: la onda se lee como un monitor
 * profesional real y, a la vez, está de pie sobre la grilla en perspectiva.
 */
const WAVE_YAW_Z_BASE = 0.62; // profundidad del pie antiguo (u=0), × intensity
const RIBBON_Z = 0.1; // grosor de cinta volumétrica en Z
const CREST_BANDS = 4; // bandas de escala para el grosor físico de la cresta
const PATH_MAX = 512; // tope de muestras del camino (decimación adaptativa)

// Geometría de la grilla ensanchada — compartida con drawGrid3D para que el
// muro NUNCA sobresalga del trapecio del piso en ninguna profundidad.
const GRID_TARGET_COLS = 19;
const GRID_WIDE_FACTOR = 1.45;
/** Ancho medio del trapecio de la grilla en profundidad: 2·halfX / plotW. */
const WAVE_X_DEPTH_CAP =
  (Math.ceil(GRID_TARGET_COLS / 2) * GRID_WIDE_FACTOR * 2) / GRID_TARGET_COLS;

// Acentos de la escena 3D (horizonte/láseres): lenguaje de profundidad propio.
const C = {
  cyan: '0, 242, 255',
  horizon: '103, 232, 249',
  gridMinor: '255, 255, 255',
};

/**
 * Fósforo clínico de la onda: MISMA familia que el modo 2D
 * (`CLINICAL_PALETTE.SIGNAL` = '#00FF41', `SIGNAL_ARR` = '#FF3333').
 * Los triples RGB permiten construir variantes de alpha; los strings de
 * pasada completa se leen directamente de la paleta exportada.
 *
 * Los triples se DERIVAN de los tokens (`COLOR.signalTrace` / `COLOR.alarmHigh`,
 * valores idénticos a `CLINICAL_PALETTE`), de modo que el color tiene una sola
 * fuente de verdad sin cambiar un solo píxel.
 */
const SIGNAL_RGB = COLOR.signalTrace.rgb.join(', ');
const ARR_RGB = COLOR.alarmHigh.rgb.join(', ');

function smoothstep(min: number, max: number, value: number): number {
  const x = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return x * x * (3 - 2 * x);
}

// Scratch escalar para la proyección del camino caliente (cero asignaciones).
// Float64: son 3 números y preserva la exactitud de la API pública de objeto
// (los pools del camino son Float32 — suficiente para píxeles).
const PROJ_SCRATCH = new Float64Array(3);

// Memoización del proyector: puro dado (layout + intensity), así que en
// régimen estable (mismo tamaño de plot) se crea UNA sola vez por sesión y el
// frame no paga objeto + closures.
let PROJECTOR_CACHE_KEY = '';
let PROJECTOR_CACHE: Projector | null = null;

export function makeProjector(state: PpgRenderState): Projector {
  const { plot } = state.layout;
  const intensity = clamp(state.threeD?.intensity ?? 1, 0.6, 1.4);
  const cacheKey = `${plot.x}|${plot.y}|${plot.w}|${plot.h}|${intensity}`;
  if (cacheKey === PROJECTOR_CACHE_KEY && PROJECTOR_CACHE) return PROJECTOR_CACHE;

  const horizonY = plot.y + plot.h * HORIZON_FRAC;
  const nearY = plot.y + plot.h - NEAR_MARGIN_PX;
  const vpX = plot.x + plot.w * 0.5;
  const floorSpanY = Math.max(40, nearY - horizonY);
  const maxLift = floorSpanY * MAX_LIFT_FRAC * intensity;

  const floorPoint = (xWorld: number, zWorld: number): ProjPoint => {
    const s = Z_NEAR / zWorld;
    return { x: vpX + xWorld * s, y: horizonY + floorSpanY * s, scale: s };
  };

  // ── Muro de la onda DE PIE sobre la grilla (yaw temporal + pinhole 1/z) ──
  // La profundidad lateral se acota a WAVE_X_DEPTH_CAP: el extremo antiguo del
  // pie sigue el trapecio del piso y nunca sobresale de sus columnas.
  const waveYawZ = WAVE_YAW_Z_BASE * intensity;

  const waveFootZ = (u: number): number =>
    Z_NEAR + (1 - clamp(u, 0, 1)) * waveYawZ;

  // Escribe [x, y, scale] del pie (cero asignaciones — camino caliente).
  const writeFoot = (u: number, out: Float32Array | Float64Array): void => {
    const uu = clamp(u, 0, 1);
    const z = Z_NEAR + (1 - uu) * waveYawZ;
    const zX = z < WAVE_X_DEPTH_CAP ? z : WAVE_X_DEPTH_CAP;
    const s = Z_NEAR / z;
    out[0] = vpX + (uu - 0.5) * plot.w * (zX / z);
    out[1] = horizonY + floorSpanY * s;
    out[2] = s;
  };

  // Escribe [x, y, scale] de la cresta frontal: altura h perpendicular al piso.
  const writeCrest = (u: number, h: number, out: Float32Array | Float64Array): void => {
    const hh = clamp(h, 0, 1);
    const uu = clamp(u, 0, 1);
    const z = Z_NEAR + (1 - uu) * waveYawZ;
    const zX = z < WAVE_X_DEPTH_CAP ? z : WAVE_X_DEPTH_CAP;
    const s = Z_NEAR / z;
    out[0] = vpX + (uu - 0.5) * plot.w * (zX / z);
    out[1] = horizonY + (floorSpanY - hh * maxLift) * s;
    out[2] = s;
  };

  // Escribe [x, y, scale] de la cresta trasera (extrusión RIBBON_Z en Z).
  const writeBack = (u: number, h: number, out: Float32Array | Float64Array): void => {
    const hh = clamp(h, 0, 1);
    const uu = clamp(u, 0, 1);
    const z = Z_NEAR + (1 - uu) * waveYawZ;
    const zX = z < WAVE_X_DEPTH_CAP ? z : WAVE_X_DEPTH_CAP;
    const s = Z_NEAR / (z + RIBBON_Z);
    out[0] = vpX + (uu - 0.5) * plot.w * (zX / (z + RIBBON_Z));
    out[1] = horizonY + (floorSpanY - hh * maxLift) * s;
    out[2] = s;
  };

  const waveFootPoint = (u: number): ProjPoint => {
    writeFoot(u, PROJ_SCRATCH);
    return { x: PROJ_SCRATCH[0], y: PROJ_SCRATCH[1], scale: PROJ_SCRATCH[2] };
  };

  const waveCrestPoint = (u: number, h: number): ProjPoint => {
    writeCrest(u, h, PROJ_SCRATCH);
    return { x: PROJ_SCRATCH[0], y: PROJ_SCRATCH[1], scale: PROJ_SCRATCH[2] };
  };

  const waveBackPoint = (u: number, h: number): ProjPoint => {
    writeBack(u, h, PROJ_SCRATCH);
    return { x: PROJ_SCRATCH[0], y: PROJ_SCRATCH[1], scale: PROJ_SCRATCH[2] };
  };

  const proj: Projector = {
    horizonY,
    nearY,
    vpX,
    plotX: plot.x,
    plotW: plot.w,
    zNear: Z_NEAR,
    zFar: Z_FAR,
    floorSpanY,
    waveYawZ,
    floorPoint,
    waveFootZ,
    waveFootPoint,
    waveCrestPoint,
    waveBackPoint,
    writeFoot,
    writeCrest,
    writeBack,
  };
  PROJECTOR_CACHE_KEY = cacheKey;
  PROJECTOR_CACHE = proj;
  return proj;
}

/**
 * Dibuja la GRILLA-PISO en perspectiva fluida y ensanchada (Z-Travel continuo sin tirones con smoothstep),
 * resplandor en el horizonte y ondas de choque de impacto fisiológico en el piso.
 */
export function drawGrid3D(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const proj = makeProjector(state);
  const { plot } = state.layout;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();

  // 1. Fondo espacial profundo con viñeta (caché: estático por layout).
  const plotY = Math.round(plot.y);
  const plotH = Math.round(plot.h);
  const bgGrad = getGradient(`3d:bg:${plotY}:${plotH}`, () => {
    const g = ctx.createLinearGradient(0, plotY, 0, plotY + plotH);
    g.addColorStop(0, '#02050e');
    g.addColorStop(0.45, '#050b18');
    g.addColorStop(1, '#010307');
    return g;
  });
  ctx.fillStyle = bgGrad;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

  // 2. Resplandor atmosférico en el horizonte (Aurora biométrica). El pulso
  // se cuantiza a pasos de 0.02: el ojo no distingue el escalón y la caché
  // convierte ~60 construcciones/segundo en lecturas de Map.
  const pulseScale = state.sweepPulse ? Math.max(state.sweepPulse, 0.05) : 0.05;
  const pulseQ = quantize(pulseScale, 0.02);
  const vpXr = Math.round(proj.vpX);
  const horYr = Math.round(proj.horizonY);
  const glowR = Math.round(plot.w * (0.60 + pulseQ * 0.25));
  const horizonGlow = getGradient(`3d:glow:${vpXr}:${horYr}:${glowR}:${pulseQ.toFixed(2)}`, () => {
    const g = ctx.createRadialGradient(vpXr, horYr, 4, vpXr, horYr, glowR);
    g.addColorStop(0, rgba(COLOR.info.hex, 0.30 + pulseQ * 0.15));
    g.addColorStop(0.35, rgba(COLOR.success.hex, 0.14 + pulseQ * 0.08));
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    return g;
  });
  ctx.fillStyle = horizonGlow;
  ctx.fillRect(plot.x, plot.y, plot.w, proj.horizonY + 80);

  // 3. Línea de horizonte brillante con resplandor láser
  ctx.strokeStyle = `rgba(${C.horizon}, 0.70)`;
  ctx.shadowColor = '#00f2ff';
  ctx.shadowBlur = 0;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(plot.x, proj.horizonY);
  ctx.lineTo(plot.x + plot.w, proj.horizonY);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // 4. (La lente + guía viven en el paso 8.5: DESPUÉS de la grilla para que
  //    ninguna línea las tape, ANTES de la onda para que el muro quede delante.)

  // 5. Parámetros de la grilla ensanchada (compartidos con la cota del muro)
  const cellPx = (proj.plotW * GRID_WIDE_FACTOR) / GRID_TARGET_COLS;
  const halfCols = Math.ceil(GRID_TARGET_COLS / 2);
  const halfX = halfCols * cellPx;
  const dZ = 0.26;

  // Avance continuo en el eje Z (Z-Travel sereno y suave)
  const travelSpeed = 0.00022;
  const zOffset = (state.now * travelSpeed) % dZ;

  // 6. Filas de profundidad (Z constante) con desvanecimiento smoothstep en los extremos
  for (let z = proj.zNear + (dZ - zOffset); z <= proj.zFar + dZ; z += dZ) {
    if (z < proj.zNear || z > proj.zFar) continue;
    const a = proj.floorPoint(-halfX, z);
    const b = proj.floorPoint(halfX, z);

    // Entrada y salida suave sin saltos ópticos
    const nearFade = smoothstep(proj.zNear, proj.zNear + 0.35, z);
    const farFade = smoothstep(proj.zFar, proj.zFar - 1.1, z);
    const alpha = 0.38 * nearFade * farFade;
    if (alpha <= 0.01) continue;

    ctx.strokeStyle = `rgba(${C.horizon}, ${alpha.toFixed(3)})`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // 6. Columnas longitudinales (X constante que convergen al punto de fuga)
  for (let k = -halfCols; k <= halfCols; k++) {
    const xw = k * cellPx;
    const near = proj.floorPoint(xw, proj.zNear);
    const far = proj.floorPoint(xw, proj.zFar);
    const isCenter = k === 0;
    const isMajor = k % 3 === 0;

    // Caché por columna: la geometría solo depende del proyector
    // (layout + intensity), así que en régimen estable son 0 construcciones.
    const nx = Math.round(near.x);
    const ny = Math.round(near.y);
    const fx = Math.round(far.x);
    const fy = Math.round(far.y);
    const g = getGradient(`3d:col:${k}:${nx}:${ny}:${fx}:${fy}`, () => {
      const grad = ctx.createLinearGradient(nx, ny, fx, fy);
      grad.addColorStop(0, `rgba(${isCenter ? C.cyan : isMajor ? C.horizon : C.gridMinor}, ${isCenter ? 0.65 : isMajor ? 0.40 : 0.18})`);
      grad.addColorStop(0.7, `rgba(${isCenter ? C.cyan : isMajor ? C.horizon : C.gridMinor}, 0.08)`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      return grad;
    });

    ctx.strokeStyle = g;
    ctx.lineWidth = isCenter ? 1.4 : isMajor ? 1.0 : 0.6;
    ctx.beginPath();
    ctx.moveTo(near.x, near.y);
    ctx.lineTo(far.x, far.y);
    ctx.stroke();
  }

  // 7. Ondas de Choque Relativistas en el Piso (Dual Harmonic Floor Shockwaves en sístole)
  if (state.traceRevealed && state.sweepPulse > 0.04) {
    const shockProg = 1 - state.sweepPulse;
    const shockZ = proj.zNear + shockProg * (proj.zFar - proj.zNear) * 0.72;
    const shockRadX = (proj.plotW * 0.54) * (0.12 + 0.88 * shockProg);
    const shockCenter = proj.floorPoint(0, shockZ);
    const shockLeft = proj.floorPoint(-shockRadX, shockZ);
    const shockRight = proj.floorPoint(shockRadX, shockZ);
    const radPxX = (shockRight.x - shockLeft.x) / 2;
    const radPxY = Math.max(3, radPxX * 0.24 * shockCenter.scale);

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(shockCenter.x, shockCenter.y, radPxX, radPxY, 0, 0, Math.PI * 2);
    const shockAlpha = (1 - shockProg) * 0.55;
    ctx.strokeStyle = `rgba(0, 242, 255, ${shockAlpha.toFixed(3)})`;
    ctx.lineWidth = 2.2 * shockCenter.scale;
    ctx.shadowColor = '#00f2ff';
    ctx.shadowBlur = 0;
    ctx.stroke();

    // Anillo armónico secundario de propagación bioeléctrica
    if (shockProg > 0.15) {
      const p2 = shockProg - 0.14;
      const z2 = proj.zNear + p2 * (proj.zFar - proj.zNear) * 0.72;
      const r2X = (proj.plotW * 0.44) * (0.10 + 0.90 * p2);
      const c2 = proj.floorPoint(0, z2);
      const l2 = proj.floorPoint(-r2X, z2);
      const r2 = proj.floorPoint(r2X, z2);
      const rad2X = (r2.x - l2.x) / 2;
      const rad2Y = Math.max(2, rad2X * 0.24 * c2.scale);

      ctx.beginPath();
      ctx.ellipse(c2.x, c2.y, rad2X, rad2Y, 0, 0, Math.PI * 2);
      const a2 = (1 - p2) * 0.30;
      ctx.strokeStyle = `rgba(${SIGNAL_RGB}, ${a2.toFixed(3)})`;
      ctx.lineWidth = 1.4 * c2.scale;
      ctx.shadowColor = CLINICAL_PALETTE.SIGNAL;
      ctx.shadowBlur = 0;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 8. Borde frontal (Baseline cero con resplandor — familia clínica: la onda
  //    se apoya exactamente sobre esta fila, debe compartir fósforo)
  const fl = proj.floorPoint(-halfX, proj.zNear);
  const fr = proj.floorPoint(halfX, proj.zNear);
  ctx.save();
  ctx.strokeStyle = `rgba(${SIGNAL_RGB}, 0.90)`;
  ctx.shadowColor = CLINICAL_PALETTE.SIGNAL;
  ctx.shadowBlur = 0;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(fl.x, fl.y);
  ctx.lineTo(fr.x, fr.y);
  ctx.stroke();
  ctx.restore();

  // 8.5. Lente elevada + guía viva: DESPUÉS de la grilla (nada las tapa),
  // ANTES de la onda (el muro siempre queda delante). Panel recostado a
  // media altura: visible desde el primer frame, protagonista al inicio.
  {
    const g = elevatedLensGeom(state);
    drawFloorOpticalLens3D(ctx, state);
    drawVisionGuidance3D(ctx, state, g.cx, g.cy, g.innerRx, g.innerRy, g.tiltRatio);
  }

  // 9. Referencias de Ejes (DESPUÉS del panel: los labels temporales quedan
  // legibles encima, nunca tapados a medias por la lente).
  drawGridReferences3D(ctx, proj, plot, state.amplitudeStats);

  ctx.restore();
}

/** Etiquetas numéricas de los ejes en 3D. */
function drawGridReferences3D(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  plot: { x: number; y: number; w: number; h: number },
  stats: { min: number; max: number; range: number },
): void {
  const range = stats.range > 1 ? stats.range : 1;

  // Regla de amplitud: invierte EXACTAMENTE el mapeo del render
  // (pct → h = pct^WAVE_SHARPNESS_EXPONENT) para que cada tick marque la
  // altura real a la que el valor se dibuja en la cara del muro (u=0).
  const sharpExp = CARDIAC_WAVE_CONFIG.WAVE_SHARPNESS_EXPONENT;
  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const pct = i / 4; // 0 = mínimo (pie) … 1 = máximo (cresta)
    const val = stats.min + pct * range;
    const h = Math.pow(pct, sharpExp);
    const p = proj.waveCrestPoint(0, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.30)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plot.x + 2, p.y);
    ctx.lineTo(plot.x + 8, p.y);
    ctx.stroke();
    ctx.font = `bold ${TYPE.LABEL}px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(val.toFixed(0), plot.x + 10, p.y + 3);
  }

  const seconds = Math.floor(WINDOW_MS / 1000);
  ctx.font = `bold ${TYPE.LABEL}px ${FONT}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  for (let sBack = 0; sBack <= seconds; sBack++) {
    const u = 1 - (sBack * 1000) / WINDOW_MS;
    // Etiquetas temporales colgando de la LÍNEA DE PIE del muro sobre la grilla.
    const p = proj.waveFootPoint(u);
    ctx.fillText(`-${sBack}s`, p.x, p.y + 14);
  }
}

/**
 * Estado de animación del panel (scope de módulo, cero asignaciones por
 * frame). La ventana es un organismo con fases: respira, late con el pulso,
 * se agranda al buscar, se compacta al monitorear y destella ante alertas.
 * `prefers-reduced-motion` congela todo a valores fijos (ver animEase).
 *
 * El suavizado de la MÁSCARA FACIAL y de la YEMA vive aquí también: la
 * detección de MediaPipe llega a 10 Hz con jitter de píxeles; la ventana la
 * sigue con amortiguación exponencial (nunca con salto). Son números sueltos,
 * no objetos: el camino caliente no asigna.
 */
type LensPhase = 'SEARCHING' | 'ACQUIRING' | 'MONITORING' | 'ALERT' | 'MOTION';
let ANIM_LAST_NOW = 0;
let LENS_RX_SMOOTH = 0;
let LENS_ALPHA_SMOOTH = 0;
let WAS_DETECTED = false;
let RING_BIRTHS: number[] = [];
let RIPPLE_BIRTHS: number[] = [];
let RIPPLE_LAST = 0;
let GUIDE_LAST_NOW = 0;
/** Máscara facial suavizada en píxeles de ventana (x, y, w, h) + bandera de inicialización. */
let FACE_SX = 0;
let FACE_SY = 0;
let FACE_SW = 0;
let FACE_SH = 0;
let FACE_INIT = false;
/** Yema (landmark real) suavizada en píxeles de ventana + bandera. */
let TIP_SX = 0;
let TIP_SY = 0;
let TIP_INIT = false;

function animReset(): void {
  ANIM_LAST_NOW = 0;
  LENS_RX_SMOOTH = 0;
  LENS_ALPHA_SMOOTH = 0;
  GUIDE_LAST_NOW = 0;
  WAS_DETECTED = false;
  RING_BIRTHS = [];
  RIPPLE_BIRTHS = [];
  RIPPLE_LAST = 0;
  FACE_INIT = false;
  TIP_INIT = false;
}

/** Factor de easing del frame para el centro de la guía (timestamp propio). */
function guideK(now: number, reduced: boolean, speed = 6): number {
  if (reduced) return 1;
  const dt = Math.min(0.1, Math.max(0.001, (now - GUIDE_LAST_NOW) / 1000));
  return 1 - Math.exp(-dt * speed);
}

/** Paso de suavizado exponencial por frame; con reduced-motion salta al objetivo. */
function animEase(target: number, current: number, now: number, reduced: boolean, speed = 5): number {
  if (reduced || current === 0) return target;
  const dt = Math.min(0.1, Math.max(0.001, (now - ANIM_LAST_NOW) / 1000));
  const k = 1 - Math.exp(-dt * speed);
  return current + (target - current) * k;
}

/**
 * Fase de la lente desde señales REALES del pipeline (nada inventado):
 * veredictos del modelo óptico de contacto, estado de adquisición y reveal.
 * Exportada para tests y para que la retroalimentación háptica/sonora
 * futura comparta la misma fuente.
 */
export function resolveLensPhase(
  isDetected: boolean,
  traceRevealed: boolean,
  acquisitionStatus: string | undefined,
  contactState: string | undefined,
): LensPhase {
  const acq = (acquisitionStatus ?? '').toUpperCase();
  // LOW_FPS primero: si el móvil se mueve, ninguna otra lectura es confiable.
  if (acq === 'LOW_FPS') return 'MOTION';
  if (acq === 'SATURATED'
    || acq === 'CONTACT_TOO_FIRM'
    || acq === 'CONTACT_TOO_LIGHT'
    || (isDetected && contactState === 'UNSTABLE_CONTACT')) return 'ALERT';
  if (!isDetected) return 'SEARCHING';
  if (!traceRevealed) return 'ACQUIRING';
  return 'MONITORING';
}

export type PressureZone = 'LIGHT' | 'IDEAL' | 'HEAVY' | 'UNKNOWN';

/**
 * Zona de presión REAL: primero la estimación directa del procesador,
 * después el veredicto del modelo óptico. Sin datos → UNKNOWN (nunca se
 * inventa una presión).
 */
export function resolvePressureZone(
  fingerPressure: 'LIGHT' | 'IDEAL' | 'HEAVY' | undefined,
  acquisitionStatus: string | undefined,
): PressureZone {
  if (fingerPressure === 'LIGHT' || fingerPressure === 'IDEAL' || fingerPressure === 'HEAVY') {
    return fingerPressure;
  }
  const acq = (acquisitionStatus ?? '').toUpperCase();
  if (acq === 'CONTACT_TOO_FIRM') return 'HEAVY';
  if (acq === 'CONTACT_TOO_LIGHT') return 'LIGHT';
  return 'UNKNOWN';
}

/**
 * Geometría del panel de lente elevado, ÚNICA fuente para la lente y la guía
 * (cero duplicación de coordenadas). Espacio de pantalla —no proyectado al
 * piso— porque "grande + arriba" es imposible en el plano del suelo (lo
 * lejano se achica): el panel vive en pantalla con inclinación elíptica que
 * sugiere el recostado sobre la grilla.
 */
export function elevatedLensGeom(state: PpgRenderState): {
  cx: number; cy: number; rx: number; ry: number;
  innerRx: number; innerRy: number; tiltRatio: number;
} {
  const plot = state.layout.plot;
  const cx = plot.x + plot.w * 0.5;
  const cy = plot.y + plot.h * 0.52;
  // Acotado en ambos ejes: en pantallas anchas el 19% del ancho sería un
  // panel gigante que saca el badge del clip (invisible). El alto manda.
  const rx = Math.min(Math.max(56, plot.w * 0.19), plot.h * 0.48);
  const tiltRatio = 0.62;
  const ry = rx * tiltRatio;
  return { cx, cy, rx, ry, innerRx: rx * 0.86, innerRy: ry * 0.86, tiltRatio };
}

/**
 * VENTANA PREVISUALIZADORA 3D — chasis: sombra de apoyo, halo por fase,
 * vídeo en vivo (espejado en selfie), cristal, bisel de titanio con marcas
 * cardinales, badge de estado y consejo REAL del pipeline.
 *
 * Se renderiza DESPUÉS de la grilla (nada la tapa) y ANTES de la onda
 * cardíaca (el muro siempre queda delante): la ventana queda recostada sobre
 * la grilla, DETRÁS de las ondas, a media altura del plot. La capa de guía
 * (`drawVisionGuidance3D`) pinta encima del cristal.
 */
export function drawFloorOpticalLens3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
): void {
  const p = state.props;
  if (p.preserveResults) return;
  if (!p.isMonitoring) animReset();

  const isGym = p.measurementMode === 'gym';
  const isDetected = isGym ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected;
  const diag = p.diagnostics;
  const progress = Math.max(0, Math.min(1, diag?.acquisitionProgress ?? 0));
  const reduced = state.reducedMotion ?? false;
  const now = state.now;
  const phase = resolveLensPhase(isDetected, state.traceRevealed, p.acquisitionStatus, p.contactState);

  // Anillos de confirmación: nacen en el flanco de detección, se expanden y mueren en 900ms.
  if (isDetected && !WAS_DETECTED && !reduced) {
    RING_BIRTHS.push(now);
    if (RING_BIRTHS.length > 3) RING_BIRTHS.shift();
  }
  WAS_DETECTED = isDetected;

  // Objetivos por fase: grande al buscar, presencia media al monitorear
  // (nunca mínima: la ventana vive toda la medición), compacto en alerta.
  const base = elevatedLensGeom(state);
  const rxTarget = phase === 'SEARCHING' ? base.rx * 1.12
    : phase === 'MONITORING' ? base.rx * 0.85
    : phase === 'ALERT' ? base.rx * 0.90
    : phase === 'MOTION' ? base.rx * 0.95 : base.rx;
  const alphaTarget = phase === 'SEARCHING' ? 0.62
    : phase === 'MONITORING' ? 0.88
    : phase === 'MOTION' ? 0.75 : 0.80;
  const rx = animEase(rxTarget, LENS_RX_SMOOTH, now, reduced);
  LENS_RX_SMOOTH = rx;
  const videoAlpha = animEase(alphaTarget, LENS_ALPHA_SMOOTH, now, reduced);
  LENS_ALPHA_SMOOTH = videoAlpha;
  ANIM_LAST_NOW = now;

  const tiltRatio = base.tiltRatio;
  const ry = rx * tiltRatio;
  const innerRx = rx * 0.86;
  const innerRy = ry * 0.86;
  // Sacudida sutil ante alerta (quieto = sin movimiento): ±2px a ~11Hz.
  const shakeX = phase === 'ALERT' && !reduced ? Math.sin(now * 0.07) * 2 : 0;
  const cx = base.cx + shakeX;
  const cy = base.cy;

  // ── 0. Sombra de contacto: la ventana se RECUESTA sobre la grilla ──
  // Elipse oscura desplazada hacia el frente (abajo): ancla la ventana al
  // piso 3D sin línea dura. Es la lectura de "apoyada en la grilla" que hace
  // que el panel no flote sobre el fondo.
  {
    const shY = cy + ry * 0.18;
    // Caché con coords redondeadas: el suavizado mueve la sombra en
    // subpíxeles la mayoría de frames → acierto casi total.
    const cxr = Math.round(cx);
    const shYr = Math.round(shY);
    const inR = Math.round(innerRx * 0.25);
    const outR = Math.round(rx * 1.3);
    const contact = getGradient(`3d:contact:${cxr}:${shYr}:${inR}:${outR}`, () => {
      const g = ctx.createRadialGradient(cxr, shYr, inR, cxr, shYr, outR);
      g.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
      g.addColorStop(0.6, 'rgba(0, 0, 0, 0.28)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      return g;
    });
    ctx.fillStyle = contact;
    ctx.beginPath();
    ctx.ellipse(cx, shY, rx * 1.24, ry * 1.34, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // 1. Halo que RESPIRA (ciclo 3s) + late con el pulso cardíaco real.
  const pi = p.perfusionIndex ?? 0;
  const piFactor = Math.min(1.0, pi * 50);
  const pulse = Math.max(state.sweepPulse, 0.04);
  const breath = reduced ? 0 : Math.sin(now * (Math.PI * 2 / 3000)) * 0.06;
  const auraBoost = phase === 'SEARCHING' ? 0.12 : 0;
  const auraRx = rx * (1.20 + pulse * (0.24 + piFactor * 0.16) + breath + auraBoost);
  const auraRy = ry * (1.20 + pulse * (0.24 + piFactor * 0.16) + breath + auraBoost);
  // Caché con pulso/respiración cuantizados: el aura late en pasos de 0.02
  // (invisibles) en lugar de reconstruirse en cada frame.
  const pulseQ = quantize(pulse, 0.02);
  const breathQ = quantize(breath, 0.02);
  const auraR = Math.round(auraRx);
  const aura = getGradient(
    `3d:aura:${Math.round(cx)}:${Math.round(cy)}:${auraR}:${phase}:${isDetected ? 1 : 0}:${pulseQ.toFixed(2)}:${breathQ.toFixed(2)}`,
    () => {
      const g = ctx.createRadialGradient(cx, cy, 3, cx, cy, auraRx);
      // Color del aura por FASE (redundancia forma+color, IEC 60601-1-8):
      // alerta roja, movimiento ámbar, presencia cian→verde, búsqueda ámbar.
      if (phase === 'ALERT') {
        g.addColorStop(0, rgba(COLOR.danger.hex, 0.32 + pulseQ * 0.26));
        g.addColorStop(0.55, rgba(COLOR.danger.hex, 0.10));
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else if (phase === 'MOTION') {
        g.addColorStop(0, rgba(COLOR.warning.hex, 0.30 + breathQ));
        g.addColorStop(0.55, rgba(COLOR.warning.hex, 0.09));
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else if (isDetected) {
        g.addColorStop(0, rgba(COLOR.alarmLow.hex, 0.30 + pulseQ * 0.30));
        g.addColorStop(0.55, rgba(COLOR.success.hex, 0.14 + pulseQ * 0.16));
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else {
        g.addColorStop(0, rgba(COLOR.warning.hex, 0.24 + breathQ));
        g.addColorStop(0.55, rgba(COLOR.warning.hex, 0.07));
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      }
      return g;
    },
  );
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, auraRx, auraRy, 0, 0, Math.PI * 2);
  ctx.fillStyle = aura;
  ctx.fill();
  ctx.restore();

  // 1.5. Anillos de confirmación expansivos (nacimiento → 900ms → muerte).
  if (!reduced) {
    RING_BIRTHS = RING_BIRTHS.filter((t0) => now - t0 < 900);
    for (let r = 0; r < RING_BIRTHS.length; r++) {
      const age = (now - RING_BIRTHS[r]) / 900;
      const ringR = innerRx * (0.6 + age * 0.9);
      ctx.beginPath();
      ctx.ellipse(cx, cy, ringR, ringR * tiltRatio, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(0, 242, 255, ${((1 - age) * 0.55).toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    // 1.6. Ondas de movimiento: en MOTION emiten cada 600ms (llamado a quietud).
    if (phase === 'MOTION' && now - RIPPLE_LAST > 600) {
      RIPPLE_LAST = now;
      RIPPLE_BIRTHS.push(now);
      if (RIPPLE_BIRTHS.length > 3) RIPPLE_BIRTHS.shift();
    }
    RIPPLE_BIRTHS = RIPPLE_BIRTHS.filter((t0) => now - t0 < 1200);
    for (let r = 0; r < RIPPLE_BIRTHS.length; r++) {
      const age = (now - RIPPLE_BIRTHS[r]) / 1200;
      const ringR = innerRx * (0.7 + age * 1.1);
      ctx.beginPath();
      ctx.ellipse(cx, cy, ringR, ringR * tiltRatio, 0, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(COLOR.warning.hex, (1 - age) * 0.45);
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  // 2. Video en vivo del dedo ACOSTADO EN PERSPECTIVA 3D sobre el piso
  const frame = acquireVideoFrame(p.getVideoElement);

  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, innerRx, innerRy, 0, 0, Math.PI * 2);
  ctx.clip();

  if (frame.hasValidFrame && frame.source) {
    const size = Math.min(frame.sw, frame.sw > 0 ? frame.sh : frame.sw);
    const sx = (frame.sw - size) / 2;
    const sy = (frame.sh - size) / 2;

    ctx.save();
    ctx.translate(cx, cy);
    // Selfie espejado en modo gym: el DOM ya voltea el <video> con scaleX(-1),
    // pero drawImage consume el frame INTRÍNSECO (sin voltear). Sin este
    // scale(-1) el usuario se vería no espejado dentro de la ventana y la
    // máscara facial (mapeada con mirror) no coincidiría con su imagen.
    ctx.scale(isGym ? -1.0 : 1.0, tiltRatio);
    ctx.translate(-cx, -cy);

    ctx.globalAlpha = videoAlpha;
    ctx.drawImage(
      frame.source,
      sx,
      sy,
      size,
      size,
      cx - innerRx,
      cy - innerRx,
      innerRx * 2,
      innerRx * 2
    );
    ctx.restore();
    ctx.globalAlpha = 1.0;
  } else {
    // Sin video: fondo TRANSLÚCIDO (la grilla se intuye detrás) + aurora
    // interior viva. Negro opaco = panel muerto; eso no vuelve a pasar.
    ctx.fillStyle = 'rgba(3, 8, 20, 0.55)';
    ctx.fillRect(cx - innerRx, cy - innerRy, innerRx * 2, innerRy * 2);
    const glowPulseQ = quantize(reduced ? 0.10 : 0.08 + pulse * 0.12 + (phase === 'SEARCHING' ? 0.06 : 0), 0.02);
    const innerGlow = getGradient(
      `3d:inner:${Math.round(cx)}:${Math.round(cy)}:${Math.round(innerRx)}:${isDetected ? 1 : 0}:${glowPulseQ.toFixed(2)}`,
      () => {
        const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, innerRx);
        g.addColorStop(0, isDetected
          ? rgba(COLOR.alarmLow.hex, glowPulseQ)
          : rgba(COLOR.warning.hex, glowPulseQ * 0.8));
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        return g;
      },
    );
    ctx.fillStyle = innerGlow;
    ctx.fillRect(cx - innerRx, cy - innerRy, innerRx * 2, innerRy * 2);
  }

  // Partículas flotantes de ambiente vivo (6, deriva orbital lenta, cero allocs).
  if (!reduced) {
    ctx.fillStyle = isDetected ? rgba(COLOR.alarmLow.hex, 0.16) : rgba(COLOR.warning.hex, 0.14);
    for (let pi2 = 0; pi2 < 6; pi2++) {
      const ang = pi2 * 1.047 + now * 0.00021 * (1 + (pi2 % 2));
      const rad = 0.55 + 0.10 * Math.sin(pi2 * 2.3 + now * 0.001);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * innerRx * rad, cy + Math.sin(ang) * innerRy * rad, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // % de adquisición en calibración (misma jerarquía que la lente 2D).
  if (!state.traceRevealed && isDetected && progress > 0.01) {
    ctx.font = `bold 20px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(progress * 100)}%`, cx, cy + 7);
  }

  // Capa de cristal zafiro translúcida (la grilla respira detrás del video).
  // Caché por geometría redondeada: el cristal solo cambia al redimensionar
  // o al converger el suavizado de la ventana.
  const lensGrad = getGradient(
    `3d:lens:${Math.round(cx)}:${Math.round(cy)}:${Math.round(innerRx)}`,
    () => {
      const g = ctx.createRadialGradient(cx, cy, innerRx * 0.08, cx, cy, innerRx);
      g.addColorStop(0, 'rgba(4, 12, 24, 0.06)');
      g.addColorStop(0.60, 'rgba(2, 8, 18, 0.15)');
      g.addColorStop(0.85, 'rgba(2, 6, 14, 0.30)');
      g.addColorStop(1, 'rgba(1, 4, 10, 0.50)');
      return g;
    },
  );
  ctx.fillStyle = lensGrad;
  ctx.fillRect(cx - innerRx, cy - innerRy, innerRx * 2, innerRy * 2);

  // Micro-scanlines en el piso en perspectiva
  ctx.fillStyle = 'rgba(255, 255, 255, 0.015)';
  for (let ly = cy - innerRy; ly <= cy + innerRy; ly += 2.5) {
    ctx.fillRect(cx - innerRx, ly, innerRx * 2, 1);
  }

  // Reflejo especular elíptico de cristal
  ctx.beginPath();
  ctx.ellipse(cx, cy, innerRx * 0.90, innerRy * 0.90, 0, -Math.PI * 0.75, -Math.PI * 0.25);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.ellipse(cx, cy, innerRx * 0.90, innerRy * 0.90, 0, Math.PI * 0.35, Math.PI * 0.65);
  ctx.strokeStyle = rgba(COLOR.alarmLow.hex, 0.18);
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // 3. (El manómetro de presión y la retícula óptica viven en la capa de guía
  //    —`drawVisionGuidance3D`— encima del cristal, con etiqueta textual: un
  //    gauge sin texto es invisible para daltonismos y para lectores de pantalla.)

  // Escáner láser 3D de grado quirúrgico
  const scanZOffset = Math.sin(state.now * 0.0028) * (innerRy * 0.72);
  const scanBeamY = cy + scanZOffset;
  const ribbonDepth = 6 * tiltRatio;

  // Estela del escáner: la Y se cuantiza al píxel (el haz barre ~2-3 px por
  // frame; la caché absorbe los frames en que la Y redondeada no cambia).
  const beamYr = Math.round(scanBeamY);
  const ribbonR = Math.round(ribbonDepth);
  const trailGrad = getGradient(`3d:trail:${beamYr}:${ribbonR}:${isDetected ? 1 : 0}`, () => {
    const g = ctx.createLinearGradient(0, beamYr - ribbonR, 0, beamYr + ribbonR);
    g.addColorStop(0, 'rgba(0, 242, 255, 0)');
    g.addColorStop(0.5, isDetected ? 'rgba(0, 242, 255, 0.22)' : rgba(COLOR.warning.hex, 0.16));
    g.addColorStop(1, 'rgba(0, 242, 255, 0)');
    return g;
  });
  ctx.fillStyle = trailGrad;
  ctx.fillRect(cx - innerRx * 0.76, scanBeamY - ribbonDepth, innerRx * 1.52, ribbonDepth * 2);

  ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.85)' : rgba(COLOR.warning.hex, 0.75);
  // `#00f2ff` es el cian propio del proyector (decisión estética documentada),
  // el ámbar sale del token warning.
  ctx.shadowColor = isDetected ? '#00f2ff' : COLOR.warning.hex;
  ctx.shadowBlur = 0;
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.moveTo(cx - innerRx * 0.78, scanBeamY);
  ctx.lineTo(cx + innerRx * 0.78, scanBeamY);
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.strokeStyle = isDetected ? 'rgba(255, 255, 255, 0.75)' : 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 0.8;
  const tickFractions = [-0.6, -0.3, 0, 0.3, 0.6];
  for (let k = 0; k < tickFractions.length; k++) {
    const tx = cx + innerRx * tickFractions[k];
    const th = (k === 2 ? 3.5 : 2.0) * tiltRatio;
    ctx.beginPath();
    ctx.moveTo(tx, scanBeamY - th);
    ctx.lineTo(tx, scanBeamY + th);
    ctx.stroke();
  }

  ctx.restore();

  // 3. Bisel elíptico 3D concéntrico de titanio en el plano de suelo
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.20)';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.ellipse(cx, cy, innerRx + 1, innerRy + 1 * tiltRatio, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Anillo exterior con RESPIRACIÓN propia: el borde del panel está vivo.
  const rimBreathe = reduced ? 0 : 0.15 * Math.sin(now * (Math.PI * 2 / 3000));
  ctx.lineWidth = 2;
  ctx.strokeStyle = isDetected
    ? `rgba(0, 242, 255, ${(0.45 + rimBreathe).toFixed(3)})`
    : rgba(COLOR.warning.hex, 0.45 + rimBreathe);
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Destello de alerta (4Hz) cuando la señal pide corrección.
  if (phase === 'ALERT') {
    const flash = reduced ? 0.45 : 0.35 + 0.25 * Math.sin(now * 0.025);
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = rgba(COLOR.danger.hex, flash);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx + 3, ry + 3 * tiltRatio, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // En calibración: Arco de progreso elíptico en el piso (0% - 100%)
  if (!state.traceRevealed) {
    if (isDetected) {
      const progAngle = progress * Math.PI * 2;
      ctx.strokeStyle = '#00f2ff';
      ctx.shadowColor = '#00f2ff';
      ctx.shadowBlur = 0;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + progAngle);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
  }

  // Marcas cardinales del bisel (arriba/abajo/izq/der). ESTÁTICAS: el dial
  // giraba indefinidamente sin codificar nada — movimiento continuo sin
  // significado es ruido, y además ignoraba prefers-reduced-motion.
  ctx.strokeStyle = rgba(COLOR.alarmLow.hex, 0.45);
  ctx.lineWidth = 1;
  const cardLen = 4.5;
  for (let q = 0; q < 4; q++) {
    const ang = q * (Math.PI / 2);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const r0x = innerRx + 3;
    const r0y = innerRy + 3 * tiltRatio;
    ctx.beginPath();
    ctx.moveTo(cx + cos * r0x, cy + sin * r0y);
    ctx.lineTo(cx + cos * (r0x + cardLen), cy + sin * (r0y + cardLen * tiltRatio));
    ctx.stroke();
  }

  // Badge de estado 3D usando helper unificado (fuente única: mismo cue que la guía).
  const sqm = diag?.sqm as Record<string, number> | undefined;
  const badgeDiag = diag as
    | { placement?: { lensCoverage: number; tipOffset: { x: number; y: number }; borderLeak: number; stability: number }; acquisitionStage?: 'SEARCHING' | 'STABILIZING' | 'READY' }
    | undefined;
  const badgeSignalLive = badgeDiag?.acquisitionStage === 'READY' && (p.quality ?? 0) >= VITAL_THRESHOLDS.QUALITY.ADEQUATE_SQI;
  const badgeCue = resolveFingerPlacementCue({
    detected: isDetected,
    pressureZone: resolvePressureZone(
      (diag as { fingerPressure?: 'LIGHT' | 'IDEAL' | 'HEAVY' } | undefined)?.fingerPressure,
      p.acquisitionStatus,
    ),
    hasLandmarks: false,
    tipOffset: null,
    acquisitionStage: badgeDiag?.acquisitionStage,
    placement: badgeDiag?.placement ?? null,
    signalLive: badgeSignalLive,
  });
  const badge = resolveStatusBadge(
    p.acquisitionStatus,
    isDetected,
    p.contactState,
    p.quality,
    sqm?.saturationRatio,
    { kind: badgeCue.kind, signalLive: badgeSignalLive },
  );

  // Badge LEGIBLE a distancia de brazo: 12px mínimo. Medición vía caché
  // compartida (D8): el texto del badge es estable y medirlo directo costaba
  // hasta N+2 measureText por frame en el peor caso del recorte.
  const badgeFont = `bold 12px ${FONT}`;
  ctx.font = badgeFont;
  const tmCache = getSharedTextMetricsCache();
  const maxBadgeW = 220;
  let badgeText = badge.text;
  const textW = tmCache.measure(ctx, badgeFont, badgeText);
  if (textW > maxBadgeW - 24) {
    while (badgeText.length > 4 && tmCache.measure(ctx, badgeFont, badgeText + '…') > maxBadgeW - 24) {
      badgeText = badgeText.slice(0, -1);
    }
    badgeText += '…';
  }
  const badgeW = Math.max(isDetected ? 142 : 114, Math.min(maxBadgeW, Math.ceil(tmCache.measure(ctx, badgeFont, badgeText) + 34)));
  const badgeH = 22;
  // Sujeto dentro del plot: fuera del clip rectangular el badge es invisible.
  const plotBottom = state.layout.plot.y + state.layout.plot.h;
  const badgeY = Math.min(cy + ry + 10, plotBottom - badgeH - 4);
  ctx.fillStyle = 'rgba(6, 14, 28, 0.94)';
  ctx.beginPath();
  ctx.roundRect(cx - badgeW / 2, badgeY, badgeW, badgeH, 11);
  ctx.fill();
  ctx.strokeStyle = `rgba(${badge.rgb}, 0.65)`;
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx - badgeW / 2 + 12, badgeY + 11, 3.6, 0, Math.PI * 2);
  ctx.fillStyle = badge.color;
  ctx.fill();

  // Texto del badge: blanco cuando la señal ya es válida, ámbar del token
  // `warning` mientras el usuario todavía tiene que actuar (redundancia
  // forma+color: el color del punto ya viene del badge semántico).
  ctx.fillStyle = isDetected ? '#ffffff' : COLOR.warning.hex;
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, cx + 7, badgeY + 15.5);

  // Consejo del pipeline (texto REAL de la guía de adquisición, no inventado).
  const hint = (diag?.placementHint ?? '').trim();
  const hintY = badgeY + badgeH + 13;
  if (hint && hintY < state.layout.plot.y + state.layout.plot.h - 4) {
    const hintText = hint.length > 42 ? `${hint.slice(0, 41)}…` : hint;
    ctx.font = `11px ${FONT}`;
    ctx.fillStyle = rgba(COLOR.textPrimary.hex, 0.85);
    ctx.fillText(hintText, cx, hintY);
  }

  ctx.restore();
}

// Pools estáticos pre-asignados: el camino caliente no asigna objetos
// (proyector memoizado + math escalar writeFoot/writeCrest/writeBack).
const POOL_CAPACITY = PATH_MAX;
// Cresta frontal del muro (altura perpendicular, escala 1/z de su u)
const POOL_CREST_X = new Float32Array(POOL_CAPACITY);
const POOL_CREST_Y = new Float32Array(POOL_CAPACITY);
const POOL_CREST_SCALE = new Float32Array(POOL_CAPACITY);
// Pie del muro sobre el piso (línea de contacto con la grilla)
const POOL_FOOT_X = new Float32Array(POOL_CAPACITY);
const POOL_FOOT_Y = new Float32Array(POOL_CAPACITY);
// Cresta trasera (extrusión Z de la cinta volumétrica)
const POOL_BACK_X = new Float32Array(POOL_CAPACITY);
const POOL_BACK_Y = new Float32Array(POOL_CAPACITY);
// Reflejo exacto de la cresta sobre el plano del piso (espejo)
const POOL_REFL_Y = new Float32Array(POOL_CAPACITY);
// Bandera de arritmia por muestra del camino decimado
const POOL_ISARR = new Uint8Array(POOL_CAPACITY);
// Scratch escalar [x,y,scale] del bucle de geometría (cero asignaciones)
const T_CREST = new Float32Array(3);
const T_FOOT = new Float32Array(3);
const T_BACK = new Float32Array(3);

// Gradiente de la cara del muro (vía caché central: cero createLinearGradient
// por frame en régimen estable; se invalida solo si cambia geometría o el
// estado revelado).
function getFaceGradient(
  ctx: CanvasRenderingContext2D,
  nearY: number,
  horizonY: number,
  revealed: boolean,
): CanvasGradient {
  const ny = Math.round(nearY);
  const hy = Math.round(horizonY);
  const rv = revealed ? 1 : 0;
  return getGradient(`3d:face:${ny}:${hy}:${rv}`, () => {
    const g = ctx.createLinearGradient(0, ny, 0, hy);
    if (revealed) {
      g.addColorStop(0, `rgba(${SIGNAL_RGB}, 0.05)`);
      g.addColorStop(0.55, `rgba(${SIGNAL_RGB}, 0.15)`);
      g.addColorStop(1, `rgba(${SIGNAL_RGB}, 0.24)`);
    } else {
      g.addColorStop(0, rgba(COLOR.textDim.hex, 0.03));
      g.addColorStop(1, rgba(COLOR.textDim.hex, 0.09));
    }
    return g;
  });
}

// Degradado del REFLEJO (vía caché central): se desvanece a cero hacia el
// borde inferior del plot para que la zona clampeada nunca se lea como una
// banda plana ni tape las etiquetas temporales de la grilla.
function getReflectGradient(
  ctx: CanvasRenderingContext2D,
  horizonY: number,
  plotBottom: number,
  revealed: boolean,
): CanvasGradient {
  const hy = Math.round(horizonY);
  const pb = Math.round(plotBottom);
  const rv = revealed ? 1 : 0;
  return getGradient(`3d:reflect:${hy}:${pb}:${rv}`, () => {
    const g = ctx.createLinearGradient(0, hy, 0, pb);
    if (revealed) {
      g.addColorStop(0, `rgba(${SIGNAL_RGB}, 0.16)`);
      g.addColorStop(0.6, `rgba(${SIGNAL_RGB}, 0.06)`);
      g.addColorStop(1, `rgba(${SIGNAL_RGB}, 0)`);
    } else {
      g.addColorStop(0, rgba(COLOR.textDim.hex, 0.06));
      g.addColorStop(1, rgba(COLOR.textDim.hex, 0));
    }
    return g;
  });
}

/** Catmull-Rom C1 sobre arrays del pool (asignación cero). */
function traceSmoothPath(
  ctx: CanvasRenderingContext2D,
  xArr: Float32Array,
  yArr: Float32Array,
  from: number,
  to: number,
): void {
  if (to <= from) return;
  ctx.moveTo(xArr[from], yArr[from]);
  if (to - from + 1 === 2) {
    ctx.lineTo(xArr[to], yArr[to]);
    return;
  }
  const factor = 1 / 6;
  for (let i = from; i < to; i++) {
    const p0x = i > from ? xArr[i - 1] : 2 * xArr[i] - xArr[i + 1];
    const p0y = i > from ? yArr[i - 1] : 2 * yArr[i] - yArr[i + 1];
    const p1x = xArr[i];
    const p1y = yArr[i];
    const p2x = xArr[i + 1];
    const p2y = yArr[i + 1];
    const p3x = i + 2 <= to ? xArr[i + 2] : 2 * xArr[i + 1] - xArr[i];
    const p3y = i + 2 <= to ? yArr[i + 2] : 2 * yArr[i + 1] - yArr[i];
    const cp1x = p1x + (p2x - p0x) * factor;
    const cp1y = p1y + (p2y - p0y) * factor;
    const cp2x = p2x - (p3x - p1x) * factor;
    const cp2y = p2y - (p3y - p1y) * factor;
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2x, p2y);
  }
}

/** Mismo Catmull-Rom recorrido al revés (bezier con control points volteados). */
function traceSmoothPathRev(
  ctx: CanvasRenderingContext2D,
  xArr: Float32Array,
  yArr: Float32Array,
  from: number,
  to: number,
): void {
  if (to <= from) return;
  ctx.lineTo(xArr[to], yArr[to]);
  if (to - from + 1 === 2) {
    ctx.lineTo(xArr[from], yArr[from]);
    return;
  }
  const factor = 1 / 6;
  for (let i = to - 1; i >= from; i--) {
    const p0x = i + 2 <= to ? xArr[i + 2] : 2 * xArr[i + 1] - xArr[i];
    const p0y = i + 2 <= to ? yArr[i + 2] : 2 * yArr[i + 1] - yArr[i];
    const p1x = xArr[i + 1];
    const p1y = yArr[i + 1];
    const p2x = xArr[i];
    const p2y = yArr[i];
    const p3x = i > from ? xArr[i - 1] : 2 * xArr[i] - xArr[i + 1];
    const p3y = i > from ? yArr[i - 1] : 2 * yArr[i] - yArr[i + 1];
    const cp1x = p1x + (p2x - p0x) * factor;
    const cp1y = p1y + (p2y - p0y) * factor;
    const cp2x = p2x - (p3x - p1x) * factor;
    const cp2y = p2y - (p3y - p1y) * factor;
    ctx.bezierCurveTo(cp2x, cp2y, cp1x, cp1y, p2x, p2y);
  }
}

/**
 * Forma mínima de los fiduciales canónicos (`detectPhysiologicalFiducials`):
 * el modo 3D DIBUJA la misma detección clínica del modo 2D (sin reimplementar
 * heurísticas). El renderer la calcula una sola vez y la comparte.
 */
export interface FiducialMarks3D {
  systolicPeaks: Array<{ x: number; y: number; val: number; isArr: boolean }>;
  dicroticNotches: Array<{ x: number; y: number }>;
  tidalWaves: Array<{ x: number; y: number }>;
  diastolicTroughs: Array<{ x: number; y: number; val: number }>;
}

/** Pasadas de fósforo de un segmento de cresta — IDÉNTICAS al modo 2D. */
function drawCrestSeg3D(
  ctx: CanvasRenderingContext2D,
  from: number,
  to: number,
  arr: boolean,
  bandScale: number,
  revealed: boolean,
): void {
  ctx.beginPath();
  traceSmoothPath(ctx, POOL_CREST_X, POOL_CREST_Y, from, to);
  if (!revealed) {
    ctx.strokeStyle = CLINICAL_PALETTE.SIGNAL_IDLE;
    ctx.lineWidth = 1.6 * bandScale;
    ctx.stroke();
    return;
  }
  // PASS 1 — Outer bloom (widest, very low alpha)
  ctx.strokeStyle = arr ? CLINICAL_PALETTE.SIGNAL_ARR_BLOOM : CLINICAL_PALETTE.SIGNAL_BLOOM;
  ctx.lineWidth = CARDIAC_WAVE_CONFIG.BLOOM_WIDTH * bandScale;
  ctx.stroke();
  // PASS 2 — Mid glow halo
  ctx.strokeStyle = arr ? CLINICAL_PALETTE.SIGNAL_ARR_GLOW : CLINICAL_PALETTE.SIGNAL_GLOW_PASS;
  ctx.lineWidth = CARDIAC_WAVE_CONFIG.GLOW_WIDTH * bandScale;
  ctx.stroke();
  // PASS 3 — Sharp core (clinical width) + white phosphor nucleus
  ctx.strokeStyle = arr ? CLINICAL_PALETTE.SIGNAL_ARR : CLINICAL_PALETTE.SIGNAL;
  ctx.lineWidth = CARDIAC_WAVE_CONFIG.CORE_STROKE_WIDTH * bandScale;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(0.6, 0.9 * bandScale);
  ctx.stroke();
}

/**
 * Dibuja la ONDA CARDÍACA como MURO VOLUMÉTRICO DE PIE SOBRE LA GRILLA:
 * su pie recorre el piso en perspectiva real (yaw temporal, acotado al
 * trapecio de la grilla), la amplitud sube perpendicular al piso con la 1/z
 * de cada muestra (lectura clínica nítida), la cinta se extruye en Z (cara
 * superior visible) y el piso refleja la cresta con espejo exacto atenuado.
 * Fósforo clínico 3 pasadas IDÉNTICO al modo 2D (CARDIAC_WAVE_CONFIG +
 * CLINICAL_PALETTE) y fiduciales de la MISMA detección canónica del modo 2D.
 * ALTO RENDIMIENTO: decimación adaptativa ≤ PATH_MAX, pools TypedArray,
 * proyector memoizado, math escalar sin asignaciones, caché de gradientes,
 * cero shadowBlur.
 */
export function drawWaveRibbon3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  coords: WaveCoord[],
  geom: WaveGeom,
  count?: number,
  fiducials?: FiducialMarks3D,
): void {
  const n = Math.min(count ?? coords.length, coords.length);
  if (n < 2 || geom.waveH <= 0) return;
  const proj = makeProjector(state);
  const { plot } = state.layout;
  const revealed = state.traceRevealed;
  const pulse = Math.max(state.sweepPulse, 0.04);

  // ── Decimación adaptativa del camino (guardrail de fluidez) ──
  // Con ≤ PATH_MAX muestras (caso típico: ~100–250 en WINDOW_MS=3600) no se
  // pierde nada; por encima se mantiene uniformidad temporal de la traza.
  // El último punto SIEMPRE es la cabeza real (se sustituye el último índice
  // decimado cuando stride no divide exacto: el cursor jamás se retrasa).
  const stride = Math.max(1, Math.ceil((n - 1) / (PATH_MAX - 1)));
  let m = 0;
  for (let i = 0; i < n; i += stride) m++;
  if (m < 2) return;
  const lastIdx = n - 1;
  const needLast = (m - 1) * stride !== lastIdx;

  // ── Geometría del MURO, muestra por muestra (math escalar, cero objetos) ──
  //   C = cresta frontal (altura perpendicular con 1/z de su u)
  //   F = pie sobre el piso (misma floorPoint que la grilla)
  //   B = cresta trasera (extrusión RIBBON_Z; cara superior visible)
  //   R = reflejo exacto de la cresta en el piso (y_refl = 2·foot − y)
  const plotBottom = plot.y + plot.h;
  let k = 0;
  for (let i = 0; i < n; i += stride, k++) {
    const c = coords[i];
    const u = clamp((c.x - plot.x) / plot.w, 0, 1);
    const h = clamp((geom.waveBaseY - c.y) / geom.waveH, 0, 1);

    proj.writeCrest(u, h, T_CREST);
    proj.writeFoot(u, T_FOOT);
    proj.writeBack(u, h, T_BACK);

    POOL_CREST_X[k] = T_CREST[0];
    POOL_CREST_Y[k] = T_CREST[1];
    POOL_CREST_SCALE[k] = T_CREST[2];
    POOL_FOOT_X[k] = T_FOOT[0];
    POOL_FOOT_Y[k] = T_FOOT[1];
    POOL_BACK_X[k] = T_BACK[0];
    POOL_BACK_Y[k] = T_BACK[1];
    const reflY = 2 * T_FOOT[1] - T_CREST[1];
    POOL_REFL_Y[k] = reflY > plotBottom ? plotBottom : reflY;
    POOL_ISARR[k] = c.isArr ? 1 : 0;
  }
  if (needLast) {
    k = m - 1;
    const c = coords[lastIdx];
    const u = clamp((c.x - plot.x) / plot.w, 0, 1);
    const h = clamp((geom.waveBaseY - c.y) / geom.waveH, 0, 1);
    proj.writeCrest(u, h, T_CREST);
    proj.writeFoot(u, T_FOOT);
    proj.writeBack(u, h, T_BACK);
    POOL_CREST_X[k] = T_CREST[0];
    POOL_CREST_Y[k] = T_CREST[1];
    POOL_CREST_SCALE[k] = T_CREST[2];
    POOL_FOOT_X[k] = T_FOOT[0];
    POOL_FOOT_Y[k] = T_FOOT[1];
    POOL_BACK_X[k] = T_BACK[0];
    POOL_BACK_Y[k] = T_BACK[1];
    const reflY = 2 * T_FOOT[1] - T_CREST[1];
    POOL_REFL_Y[k] = reflY > plotBottom ? plotBottom : reflY;
    POOL_ISARR[k] = c.isArr ? 1 : 0;
  }
  const pathN = m;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // ══ MURO VOLUMÉTRICO DE PIE SOBRE LA GRILLA ═══════════════════════════
  // Orden: contacto en el piso → reflejo exacto → cinta (cara superior + cara
  // frontal con gradiente cacheado) → arritmia → fósforo clínico → fiduciales
  // → cursor. Cero shadowBlur en el camino caliente.

  // 1) Brillo de CONTACTO: la línea de pie emite luz sobre la grilla.
  ctx.lineWidth = 3;
  ctx.strokeStyle = revealed ? CLINICAL_PALETTE.SIGNAL_DIM : rgba(COLOR.textDim.hex, 0.18);
  ctx.beginPath();
  ctx.moveTo(POOL_FOOT_X[0], POOL_FOOT_Y[0]);
  for (let i = 1; i < pathN; i++) ctx.lineTo(POOL_FOOT_X[i], POOL_FOOT_Y[i]);
  ctx.stroke();

  // 2) REFLEJO de la cresta en el piso (espejo del plano, y_refl = 2·foot −
  //    crest, clampeado al borde inferior del plot). Bordes SUAVES (mismo
  //    Catmull-Rom que la cresta) y degradado que se desvanece hacia el borde:
  //    la zona clampeada nunca se lee como banda plana ni tapa la grilla.
  ctx.beginPath();
  traceSmoothPath(ctx, POOL_CREST_X, POOL_REFL_Y, 0, pathN - 1);
  ctx.lineTo(POOL_FOOT_X[pathN - 1], POOL_FOOT_Y[pathN - 1]);
  traceSmoothPathRev(ctx, POOL_FOOT_X, POOL_FOOT_Y, 0, pathN - 1);
  ctx.closePath();
  ctx.fillStyle = getReflectGradient(ctx, proj.horizonY, plotBottom, revealed);
  ctx.fill();

  // 3) Cinta volumétrica: cara SUPERIOR (extrusión Z entre la cresta trasera y
  //    la frontal — la cámara mira el piso desde arriba, se ve la tapa) y su
  //    arista luminosa.
  ctx.beginPath();
  traceSmoothPath(ctx, POOL_BACK_X, POOL_BACK_Y, 0, pathN - 1);
  ctx.lineTo(POOL_CREST_X[pathN - 1], POOL_CREST_Y[pathN - 1]);
  traceSmoothPathRev(ctx, POOL_CREST_X, POOL_CREST_Y, 0, pathN - 1);
  ctx.closePath();
  ctx.fillStyle = revealed ? `rgba(${SIGNAL_RGB}, 0.16)` : rgba(COLOR.textDim.hex, 0.08);
  ctx.fill();
  ctx.beginPath();
  traceSmoothPath(ctx, POOL_BACK_X, POOL_BACK_Y, 0, pathN - 1);
  ctx.strokeStyle = revealed ? `rgba(${SIGNAL_RGB}, 0.55)` : rgba(COLOR.textDim.hex, 0.35);
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // 4) Cara FRONTAL del muro: cresta → pie sobre el piso, con degradado de
  //    fósforo por profundidad (gradiente CACHEADO: cero create por frame).
  //    Bordes suaves: el contorno del relleno es la MISMA curva del fósforo.
  ctx.beginPath();
  traceSmoothPath(ctx, POOL_CREST_X, POOL_CREST_Y, 0, pathN - 1);
  ctx.lineTo(POOL_FOOT_X[pathN - 1], POOL_FOOT_Y[pathN - 1]);
  traceSmoothPathRev(ctx, POOL_FOOT_X, POOL_FOOT_Y, 0, pathN - 1);
  ctx.closePath();
  ctx.fillStyle = getFaceGradient(ctx, proj.nearY, proj.horizonY, revealed);
  ctx.fill();

  // 5) Tramos de arritmia sobre-pintados en carmesí clínico sobre la cara.
  let s = 0;
  while (s < pathN) {
    if (!POOL_ISARR[s]) { s++; continue; }
    let e = s;
    while (e < pathN && POOL_ISARR[e]) e++;
    if (e - s >= 2) {
      ctx.beginPath();
      ctx.moveTo(POOL_CREST_X[s], POOL_CREST_Y[s]);
      for (let i = s + 1; i < e; i++) ctx.lineTo(POOL_CREST_X[i], POOL_CREST_Y[i]);
      traceSmoothPathRev(ctx, POOL_FOOT_X, POOL_FOOT_Y, s, e - 1);
      ctx.closePath();
      ctx.fillStyle = `rgba(${ARR_RGB}, 0.45)`;
      ctx.fill();
    }
    s = e;
  }

  // 6) Cresta con fósforo clínico 3 pasadas IDÉNTICO al modo 2D premium
  //    (CARDIAC_WAVE_CONFIG: BLOOM/GLOW/CORE + núcleo blanco, paleta
  //    CLINICAL_PALETTE), grosor FÍSICO por bandas de escala 1/z.
  let sMin = Infinity;
  let sMax = -Infinity;
  for (let i = 0; i < pathN; i++) {
    const sc = POOL_CREST_SCALE[i];
    if (sc < sMin) sMin = sc;
    if (sc > sMax) sMax = sc;
  }
  const sRange = sMax - sMin > 1e-6 ? sMax - sMin : 1e-6;

  s = 0;
  while (s < pathN - 1) {
    const arr = POOL_ISARR[s] === 1;
    const band = Math.max(
      0,
      Math.min(CREST_BANDS - 1, Math.floor(((POOL_CREST_SCALE[s] - sMin) / sRange) * CREST_BANDS)),
    );
    let e = s;
    while (e < pathN - 1) {
      const arrE = POOL_ISARR[e] === 1;
      const bandE = Math.max(
        0,
        Math.min(CREST_BANDS - 1, Math.floor(((POOL_CREST_SCALE[e] - sMin) / sRange) * CREST_BANDS)),
      );
      if (arrE !== arr || bandE !== band) break;
      e++;
    }
    // Escala representativa de la banda (su centro) → grosor proporcional real.
    const bandScale = sMin + ((band + 0.5) / CREST_BANDS) * sRange;
    drawCrestSeg3D(ctx, s, e, arr, bandScale, revealed);
    s = e;
  }
  ctx.shadowBlur = 0;

  // 7) Fiduciales 3D de calibre — MISMA detección clínica canónica que el modo
  //    2D (`detectPhysiologicalFiducials`, compartida por el renderer): el
  //    marcador clínico es idéntico en ambos modos; aquí solo se PROYECTA su
  //    posición sobre el muro y se añade profundidad (calibre cresta→pie +
  //    anillo de impacto en el piso). Anti-colisión: ≤3 SYS y ≤3 DIA, ≥48px de
  //    aire, y dentro de los márgenes del plot (texto nunca partido ni pisando
  //    el eje de amplitud).
  if (revealed) {
    const quality = state.props.quality ?? 0;
    const marks: FiducialMarks3D =
      fiducials ??
      // Las coords del renderer llevan `time` (el detector normaliza dt); el
      // tipo local del muro no lo declara para no acoplar la API de dibujo.
      detectPhysiologicalFiducials(
        coords as unknown as WaveCoordRT[],
        n,
        geom.midValue,
        state.amplitudeStats.range > 1 ? state.amplitudeStats.range : 1,
      );
    ctx.textAlign = 'center';
    const labelInset = 52; // aire mínimo frente al eje de amplitud y bordes
    const plotLeft = plot.x + labelInset;
    const plotRight = plot.x + plot.w - labelInset;
    let lastSysX = -1000;
    let lastDiaX = -1000;
    let sysDrawn = 0;
    let diaDrawn = 0;

    // Picos sistólicos: calibre cresta→pie, anillo de impacto y etiqueta.
    for (const pk of marks.systolicPeaks) {
      const u = clamp((pk.x - plot.x) / plot.w, 0, 1);
      const h = clamp((geom.waveBaseY - pk.y) / geom.waveH, 0, 1);
      proj.writeCrest(u, h, T_CREST);
      proj.writeFoot(u, T_FOOT);
      const px = T_CREST[0];
      const py = T_CREST[1];
      const pScale = T_CREST[2];
      const fx = T_FOOT[0];
      const fy = T_FOOT[1];
      const isArr = pk.isArr;
      const v = pk.val;
      const canLabel =
        sysDrawn < 3 && Math.abs(px - lastSysX) >= 48 && px >= plotLeft && px <= plotRight;

      // Calibre cresta→pie: la altura real de ese punto sobre la grilla.
      ctx.strokeStyle = isArr ? `rgba(${ARR_RGB}, 0.45)` : `rgba(${SIGNAL_RGB}, 0.40)`;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(fx, fy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Anillo de impacto elíptico en el suelo (círculo del piso en
      // perspectiva, misma convención que las ondas de choque).
      const impactRadX = 6 * pScale;
      const impactRadY = Math.max(1.5, impactRadX * 0.30);
      ctx.beginPath();
      ctx.ellipse(fx, fy, impactRadX, impactRadY, 0, 0, Math.PI * 2);
      ctx.strokeStyle = isArr ? `rgba(${ARR_RGB}, 0.65)` : `rgba(${SIGNAL_RGB}, 0.65)`;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const r = 3.2 + pScale * 1.8;
      ctx.beginPath();
      ctx.moveTo(px, py - r);
      ctx.lineTo(px + r, py);
      ctx.lineTo(px, py + r);
      ctx.lineTo(px - r, py);
      ctx.closePath();
      ctx.fillStyle = isArr ? CLINICAL_PALETTE.SIGNAL_ARR : '#ffffff';
      ctx.shadowColor = isArr ? CLINICAL_PALETTE.SIGNAL_ARR : CLINICAL_PALETTE.SIGNAL;
      ctx.shadowBlur = 0;
      ctx.fill();
      ctx.shadowBlur = 0;

      if (canLabel) {
        ctx.font = `bold ${TYPE.LABEL}px ${FONT}`;
        ctx.fillStyle = isArr ? CLINICAL_PALETTE.TEXT_DANGER : CLINICAL_PALETTE.SIGNAL;
        ctx.fillText(v.toFixed(1), px, py - 11);
        ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
        ctx.fillStyle = isArr ? CLINICAL_PALETTE.TEXT_DANGER : 'rgba(255, 255, 255, 0.85)';
        ctx.fillText(isArr ? 'ARR' : 'SYS', px, py - 21);
        lastSysX = px;
        sysDrawn++;
      }

      if (isArr) {
        ctx.beginPath();
        ctx.arc(px, py, r + 4, 0, Math.PI * 2);
        ctx.strokeStyle = CLINICAL_PALETTE.SIGNAL_ARR;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }

    // Valles diastólicos (DIA) — colisión ≥48px, máx 3; si no cabe debajo
    // (línea de pie/reflejo), la etiqueta sube por encima del marcador.
    for (const tr of marks.diastolicTroughs) {
      const u = clamp((tr.x - plot.x) / plot.w, 0, 1);
      const h = clamp((geom.waveBaseY - tr.y) / geom.waveH, 0, 1);
      proj.writeCrest(u, h, T_CREST);
      proj.writeFoot(u, T_FOOT);
      const px = T_CREST[0];
      const py = T_CREST[1];
      const fy = T_FOOT[1];
      ctx.beginPath();
      ctx.arc(px, py, 2.4, 0, Math.PI * 2);
      ctx.strokeStyle = CLINICAL_PALETTE.VALLEY;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      const canDia =
        diaDrawn < 3 && Math.abs(px - lastDiaX) >= 48 && px >= plotLeft && px <= plotRight;
      if (canDia) {
        const below = py + 24 <= fy - 2;
        const dy1 = below ? 15 : -11;
        const dy2 = below ? 24 : -21;
        ctx.font = `bold ${TYPE.LABEL}px ${FONT}`;
        ctx.fillStyle = CLINICAL_PALETTE.TEXT_SECONDARY;
        ctx.fillText(tr.val.toFixed(1), px, py + dy1);
        ctx.font = `${TYPE.MICRO}px ${FONT}`;
        ctx.fillText('DIA', px, py + dy2);
        lastDiaX = px;
        diaDrawn++;
      }
    }

    // Onda de Reflexión / Marea (Tidal Wave - T) — MISMA detección canónica.
    if (quality > 65) {
      for (const tw of marks.tidalWaves) {
        const u = clamp((tw.x - plot.x) / plot.w, 0, 1);
        const h = clamp((geom.waveBaseY - tw.y) / geom.waveH, 0, 1);
        proj.writeCrest(u, h, T_CREST);
        const px = T_CREST[0];
        const py = T_CREST[1];
        ctx.beginPath();
        ctx.arc(px, py, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${SIGNAL_RGB}, 0.85)`;
        ctx.shadowColor = CLINICAL_PALETTE.SIGNAL;
        ctx.shadowBlur = 0;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
        ctx.fillStyle = CLINICAL_PALETTE.SIGNAL;
        ctx.fillText('T', px, py - 7);
      }
    }

    // Muescas dícrotas (DIC) — MISMA detección canónica.
    for (const dn of marks.dicroticNotches) {
      const u = clamp((dn.x - plot.x) / plot.w, 0, 1);
      const h = clamp((geom.waveBaseY - dn.y) / geom.waveH, 0, 1);
      proj.writeCrest(u, h, T_CREST);
      const px = T_CREST[0];
      const py = T_CREST[1];
      ctx.beginPath();
      ctx.arc(px, py, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${SIGNAL_RGB}, 0.75)`;
      ctx.fill();
      if (quality > 70 && px >= plotLeft && px <= plotRight) {
        ctx.font = `${TYPE.MICRO}px ${FONT}`;
        ctx.fillStyle = CLINICAL_PALETTE.TEXT_INFO;
        ctx.fillText('DIC', px, py - 7);
      }
    }
  }

  // 8) Cursor conductor en la cabeza de la señal: anillos de pulso y núcleo
  //    de fósforo sobre la cresta del muro (círculos: plano vertical).
  const headIdx = pathN - 1;
  const headX = POOL_CREST_X[headIdx];
  const headY = POOL_CREST_Y[headIdx];
  const headScale = POOL_CREST_SCALE[headIdx];
  const headArr = POOL_ISARR[headIdx] === 1;

  if (revealed && pulse > 0.10) {
    for (let rIdx = 1; rIdx <= 2; rIdx++) {
      const ringR = (8 + pulse * (16 * rIdx)) * headScale;
      const ringAlpha = (1 - pulse) * (0.6 / rIdx);
      ctx.beginPath();
      ctx.arc(headX, headY, ringR, 0, Math.PI * 2);
      ctx.strokeStyle = headArr
        ? `rgba(${ARR_RGB}, ${ringAlpha})`
        : `rgba(${SIGNAL_RGB}, ${ringAlpha})`;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
  }

  const headDotR = (6 + pulse * 6) * (0.7 + 0.3 * headScale);
  ctx.beginPath();
  ctx.arc(headX, headY, headDotR, 0, Math.PI * 2);
  ctx.fillStyle = revealed
    ? headArr ? CLINICAL_PALETTE.SIGNAL_ARR_DIM : CLINICAL_PALETTE.SIGNAL_DIM
    : rgba(COLOR.textDim.hex, 0.18);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(headX, headY, 3, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = headArr ? CLINICAL_PALETTE.SIGNAL_ARR : CLINICAL_PALETTE.SIGNAL;
  ctx.shadowBlur = 0;
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.restore();
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ═══════════════════════════════════════════════════════════════════════════════
// GUÍA VISUAL DINÁMICA 3D — Retícula óptima (dedo) y máscara facial (rPPG)
//
// REGLA CENTRAL: la guía es HONESTA. Con datos reales (MediaPipe mano/rostro +
// telemetría del pipeline) dibuja la posición REAL y la instrucción que corresponde.
// Sin datos, dibuja el objetivo estático y lo dice — nunca inventa una posición.
// Toda la decisión vive en `previewWindow.ts` (funciones puras, testeadas);
// aquí solo se pinta.
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Capa de guía de la ventana previsualizadora: DESPUÉS del chasis (encima del
 * cristal) y recortada a la elipse interior. `rx`/`ry` son los radios INTERIORES
 * de la ventana (lo que llaman `elevatedLensGeom` innerRx/innerRy).
 */
export function drawVisionGuidance3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  tiltRatio: number
): void {
  const p = state.props;
  const isGym = p.measurementMode === 'gym';
  const isDetected = isGym ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected;
  const reduced = state.reducedMotion ?? false;
  const pulse = Math.max(state.sweepPulse, 0.04);
  const geom: WindowGeom = { cx, cy, rx, ry, innerRx: rx, innerRy: ry };
  // En monitoreo la guía baja a presencia mínima (nunca desaparece).
  const presence = state.traceRevealed ? 0.5 : 1;

  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.clip();

  if (isGym) {
    drawFaceGuide3D(ctx, state, geom, tiltRatio, isDetected, pulse, presence, reduced);
  } else {
    drawFingerGuide3D(ctx, state, geom, tiltRatio, isDetected, pulse, presence, reduced);
  }

  ctx.restore();
}

/** Etiqueta de modo + LED de estado en la banda superior de la ventana. */
function drawWindowHeader(
  ctx: CanvasRenderingContext2D,
  geom: WindowGeom,
  tiltRatio: number,
  isGym: boolean,
  isDetected: boolean,
  presence: number,
): void {
  const { cx, cy, rx, ry } = geom;
  const label = isGym ? 'rPPG FACIAL' : 'PPG ÓPTICO';
  const ledRgb = isDetected ? '34, 197, 94' : '245, 158, 11';
  const y = cy - ry * 0.74;
  ctx.save();
  ctx.globalAlpha = presence;
  ctx.beginPath();
  ctx.arc(cx - rx * 0.62, y - 4, 3, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${ledRgb}, 0.95)`;
  ctx.fill();
  // Anillo de presencia: redundancia de forma (no solo color).
  ctx.lineWidth = 1;
  ctx.strokeStyle = `rgba(${ledRgb}, 0.55)`;
  ctx.stroke();
  ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
  ctx.fillStyle = rgba(COLOR.textPrimary.hex, 0.85);
  ctx.textAlign = 'left';
  ctx.fillText(label, cx - rx * 0.54, y);
  void tiltRatio;
  ctx.restore();
}

/** Línea de instrucción única (la misma que anuncia la accesibilidad). */
function drawCueText(
  ctx: CanvasRenderingContext2D,
  geom: WindowGeom,
  cue: PlacementCue,
  yFrac: number,
  presence: number,
): void {
  const { cx, cy, ry } = geom;
  const rgb = toneRgb(cue.tone);
  ctx.save();
  ctx.globalAlpha = presence;
  ctx.font = `bold ${TYPE.LABEL}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = `rgba(${rgb}, 0.96)`;
  ctx.fillText(trimToWidth(ctx, cue.action, geom.rx * 1.72), cx, cy + ry * yFrac);
  ctx.restore();
}

/**
 * GUÍA DE DEDO (cámara trasera): retícula óptima + yema viva + manómetro.
 *
 * La retícula marca el eje óptico: el punto exacto donde la yema debe
 * asentarse. Con landmarks reales de MediaPipe, la yema se dibuja en su
 * posición REAL y el vector la guía hacia el centro; sin landmarks, la
 * retícula es el objetivo estático honesto.
 */
function drawFingerGuide3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  geom: WindowGeom,
  tiltRatio: number,
  isDetected: boolean,
  pulse: number,
  presence: number,
  reduced: boolean,
): void {
  const p = state.props;
  const now = state.now;
  const { cx, cy, rx, ry } = geom;
  const diag = p.diagnostics;
  const zone = resolvePressureZone(diag?.fingerPressure, p.acquisitionStatus);

  // Recorte central cuadrado del vídeo: la ventana muestra el cuadrado central
  // del frame, así que los landmarks (coordenadas de frame completo) deben
  // transformarse antes de mapear a la ventana.
  const frame = acquireVideoFrame(p.getVideoElement);
  const lm = p.visionHandLandmarks;
  const hasLm = !!lm && lm.length >= 21;

  // ── Yema viva: landmark 8 (yema del índice) suavizado ──
  let tipVisible = false;
  let tipX = TIP_SX;
  let tipY = TIP_SY;
  if (hasLm && lm) {
    const raw = lm[8];
    const crop = frameToCropNorm({ x: raw.x, y: raw.y, w: 0, h: 0 }, frame.sw, frame.sh);
    const src = crop ?? { x: raw.x, y: raw.y };
    const pt = normToWindow({ x: src.x, y: src.y }, geom, false);
    if (!TIP_INIT || reduced) {
      TIP_SX = pt.x;
      TIP_SY = pt.y;
      TIP_INIT = true;
    } else {
      const k = guideK(now, reduced, 10);
      TIP_SX += (pt.x - TIP_SX) * k;
      TIP_SY += (pt.y - TIP_SY) * k;
      GUIDE_LAST_NOW = now;
    }
    tipVisible = true;
    tipX = TIP_SX;
    tipY = TIP_SY;
  } else {
    TIP_INIT = false;
  }

  const tipOffset: NormPoint | null = tipVisible
    ? { x: (tipX - cx) / (2 * rx), y: (tipY - cy) / (2 * ry) }
    : null;
  const guideDiag = diag as
    | { placement?: { lensCoverage: number; tipOffset: { x: number; y: number }; borderLeak: number; stability: number }; acquisitionStage?: 'SEARCHING' | 'STABILIZING' | 'READY' }
    | undefined;
  const guideSignalLive = guideDiag?.acquisitionStage === 'READY' && (p.quality ?? 0) >= VITAL_THRESHOLDS.QUALITY.ADEQUATE_SQI;
  const cue = resolveFingerPlacementCue({
    detected: isDetected,
    pressureZone: zone,
    hasLandmarks: tipVisible,
    tipOffset,
    acquisitionStage: guideDiag?.acquisitionStage,
    placement: guideDiag?.placement ?? null,
    signalLive: guideSignalLive,
  });

  const zoneRgb = pressureZoneRgb(zone);
  const reticleRgb = !isDetected
    ? '245, 158, 11'
    : zone === 'HEAVY'
      ? '248, 113, 113'
      : zone === 'LIGHT'
        ? '251, 191, 36'
        : '0, 242, 255';

  ctx.save();
  ctx.globalAlpha = presence;

  // ── 1. Retícula óptima: el eje óptico, marcado con precisión ──
  const outer = Math.min(rx, ry) * 0.36;
  const core = outer * 0.30;
  const breathe = reduced ? 0 : 0.05 * Math.sin(now * (Math.PI * 2 / 2600));
  // Aro exterior que respira.
  ctx.strokeStyle = `rgba(${reticleRgb}, ${(0.55 + breathe).toFixed(3)})`;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.ellipse(cx, cy, outer, outer * tiltRatio, 0, 0, Math.PI * 2);
  ctx.stroke();
  // Núcleo de fijación (glow radial, caché con pulso cuantizado).
  const corePulseQ = quantize(reduced ? 0.4 : 0.3 + pulse * 0.3, 0.02);
  const coreR = core * (reduced ? 1 : 1 + pulse * 0.25);
  const coreGrad = getGradient(
    `3d:core:${Math.round(cx)}:${Math.round(cy)}:${Math.round(coreR)}:${reticleRgb}:${corePulseQ.toFixed(2)}`,
    () => {
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
      g.addColorStop(0, `rgba(${reticleRgb}, ${corePulseQ.toFixed(3)})`);
      g.addColorStop(1, `rgba(${reticleRgb}, 0)`);
      return g;
    },
  );
  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.ellipse(cx, cy, coreR, coreR * tiltRatio, 0, 0, Math.PI * 2);
  ctx.fill();
  // Cuatro marcas cardinales (la retícula se lee como instrumento).
  const tickLen = outer * 0.5;
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = `rgba(${reticleRgb}, 0.8)`;
  for (let q = 0; q < 4; q++) {
    const ang = q * (Math.PI / 2);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    ctx.beginPath();
    ctx.moveTo(cx + cos * (outer + 2), cy + sin * ((outer + 2) * tiltRatio));
    ctx.lineTo(cx + cos * (outer + 2 + tickLen), cy + sin * ((outer + 2 + tickLen) * tiltRatio));
    ctx.stroke();
  }
  // Anillo de bloqueo: centrado + detectado = verde sólido (confirmación).
  if (isDetected && tipVisible && cue.kind === 'HOLD' && state.traceRevealed) {
    ctx.strokeStyle = rgba(COLOR.success.hex, 0.85);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, outer + 3, (outer + 3) * tiltRatio, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // ── 2. Yema viva + vector de recentrado ──
  if (tipVisible) {
    // Línea del centro óptico a la yema real.
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.setLineDash([]);
    // Chevón hacia la yema (en el aro de la retícula): indica el sentido.
    const dx = tipX - cx;
    const dy = (tipY - cy) / Math.max(1e-3, tiltRatio);
    const len = Math.hypot(dx, dy);
    if (len > outer * 0.5) {
      const ux = dx / len;
      const uy = dy / len;
      const chX = cx + ux * (outer + 8);
      const chY = cy + uy * ((outer + 8) * tiltRatio);
      const size = 4;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(chX - ux * size - uy * size * 0.6, chY - uy * size * tiltRatio + ux * size * 0.6 * tiltRatio);
      ctx.lineTo(chX, chY);
      ctx.lineTo(chX - ux * size + uy * size * 0.6, chY - uy * size * tiltRatio - ux * size * 0.6 * tiltRatio);
      ctx.stroke();
    }
    // Punto de la yema (late con el pulso real).
    const tipR = 3.2 + pulse * 1.6;
    ctx.beginPath();
    ctx.arc(tipX, tipY, tipR + 2.5, 0, Math.PI * 2);
    ctx.fillStyle = rgba(COLOR.info.hex, 0.25);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(tipX, tipY, tipR, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // ROI viva: región que el medidor usaría con esta mano (semilla derivada
    // del bbox real de los 21 landmarks). Guía al usuario sobre QUÉ se mide,
    // no solo DÓNDE apoyar.
    const seed = lm ? fingerRoiFromLandmarks(lm) : null;
    if (seed) {
      const seedCrop = frameToCropNorm(
        { x: seed.nx, y: seed.ny, w: seed.nw, h: seed.nh },
        frame.sw,
        frame.sh,
      );
      if (seedCrop) {
        const roi = normBoxToWindow(seedCrop, geom, false);
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = `rgba(56, 189, 248, ${(0.35 + pulse * 0.2).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(roi.cx, roi.cy, roi.rx, roi.ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  // ── 3. Chevrones de presión (campana fisiológica hecha instrucción) ──
  // FLOJA: flechas hacia dentro (cubre más). FUERTE: hacia fuera (suelta).
  if (!reduced && cue.kind === 'COVER_MORE') {
    drawPressureChevrons(ctx, cx, cy, outer, tiltRatio, 1, '251, 191, 36', now);
  } else if (!reduced && cue.kind === 'RELEASE') {
    drawPressureChevrons(ctx, cx, cy, outer, tiltRatio, -1, '248, 113, 113', now);
  }

  // ── 4. Manómetro de 3 zonas con etiqueta textual (accesible) ──
  drawPressureGauge(ctx, geom, zone, zoneRgb, presence, reduced, now);

  // ── 5. Instrucción (la misma que anuncia el lector de pantalla) ──
  drawCueText(ctx, geom, cue, 0.60, presence);

  // ── 6. Cabecera de modo (LED + etiqueta) ──
  drawWindowHeader(ctx, geom, tiltRatio, false, isDetected, presence);

  ctx.restore();
}

/** Tres pares de flechas horizontales apuntando hacia dentro (1) o fuera (-1). */
function drawPressureChevrons(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outer: number,
  tiltRatio: number,
  dir: 1 | -1,
  rgb: string,
  now: number,
): void {
  const t = (Math.sin(now * 0.006) + 1) / 2; // 0..1 pulso de llamado
  const dist = outer + 12 + t * 4;
  ctx.strokeStyle = `rgba(${rgb}, ${(0.45 + t * 0.4).toFixed(3)})`;
  ctx.lineWidth = 1.6;
  for (const side of [-1, 1]) {
    const bx = cx + side * dist;
    const by = cy;
    const s = 4.5 * dir * side;
    ctx.beginPath();
    ctx.moveTo(bx + s, by - s * 0.7 * tiltRatio);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + s, by + s * 0.7 * tiltRatio);
    ctx.stroke();
  }
}

/**
 * Manómetro de presión: arco segmentado en el borde inferior interior
 * (FLOJA · IDEAL · FUERTE) + marcador en la zona activa + etiqueta TEXTUAL.
 * La etiqueta no es opcional: un gauge solo de color es inutilizable con
 * daltonismo y no llega a los lectores de pantalla.
 */
function drawPressureGauge(
  ctx: CanvasRenderingContext2D,
  geom: WindowGeom,
  zone: WindowPressureZone,
  zoneRgb: string,
  presence: number,
  reduced: boolean,
  now: number,
): void {
  const { cx, cy, rx, ry } = geom;
  const segStart = Math.PI * 0.18;
  const segSpan = Math.PI * 0.64;
  const gap = 0.055;
  const segW = (segSpan - gap * 2) / 3;
  const zones: { key: WindowPressureZone; rgb: string }[] = [
    { key: 'LIGHT', rgb: '251, 191, 36' },
    { key: 'IDEAL', rgb: '34, 197, 94' },
    { key: 'HEAVY', rgb: '248, 113, 113' },
  ];
  ctx.save();
  ctx.globalAlpha = presence;
  for (let zi = 0; zi < 3; zi++) {
    const z = zones[zi];
    const active = zone === z.key;
    const a0 = segStart + zi * (segW + gap);
    ctx.lineWidth = active ? 3.4 : 1.6;
    ctx.strokeStyle = `rgba(${z.rgb}, ${active ? 0.95 : 0.20})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.97, ry * 0.97, 0, a0, a0 + segW);
    ctx.stroke();
    if (active) {
      // Marcador en el centro del segmento activo.
      const am = a0 + segW / 2;
      const mx = cx + Math.cos(am) * rx * 0.97;
      const my = cy + Math.sin(am) * ry * 0.97;
      ctx.beginPath();
      ctx.arc(mx, my, 3, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${z.rgb}, 0.95)`;
      ctx.fill();
    }
  }
  // Etiqueta textual de la zona activa (una sola, sin % inventado).
  ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = zone === 'UNKNOWN' ? rgba(COLOR.textDim.hex, 0.75) : `rgba(${zoneRgb}, 0.96)`;
  const label = `PRESIÓN · ${pressureZoneLabel(zone)}`;
  ctx.fillText(trimToWidth(ctx, label, rx * 1.7), cx, cy + ry * 0.88);
  // Pulso de la etiqueta cuando la presión está fuera de rango (llamado).
  if (!reduced && (zone === 'LIGHT' || zone === 'HEAVY')) {
    const t = (Math.sin(now * 0.008) + 1) / 2;
    ctx.fillStyle = `rgba(${zoneRgb}, ${(t * 0.25).toFixed(3)})`;
    ctx.fillText(trimToWidth(ctx, label, rx * 1.7), cx, cy + ry * 0.88);
  }
  ctx.restore();
}

/**
 * GUÍA FACIAL (cámara frontal): máscara sutil + ROIs fisiológicas vivas.
 *
 * MARCO CIENTÍFICO (por qué frente y pómulos): la amplitud rPPG depende de la
 * vascularización superficial y del ángulo de reflexión. Frente y pómulos
 * concentran ambos (Haugg et al. 2022 — frente + mejillas bilaterales como
 * mejor ROI; Wong et al. CVPRW 2022 — ángulos de reflexión pequeños junto a
 * mejillas y frente; Verkruysse et al. Optics Express 2008 — ROI original).
 * Ojos y boca quedan FUERA de las ROIs a propósito: no aportan pulso y su
 * movimiento (párpados, labios) inyecta ruido.
 *
 * La máscara objetivo (fantasma) marca DÓNDE debe estar el rostro; con
 * detección real, la máscara viva se posa sobre la caja real del rostro y las
 * ROIs laten con el pulso medido.
 */
function drawFaceGuide3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  geom: WindowGeom,
  tiltRatio: number,
  isDetected: boolean,
  pulse: number,
  presence: number,
  reduced: boolean,
): void {
  const p = state.props;
  const now = state.now;

  // Caja real del rostro → coordenadas de ventana (con espejo selfie).
  // MediaPipe entrega coordenadas de FRAME COMPLETO; la ventana muestra el
  // recorte central cuadrado del vídeo, así que hay que transformar antes.
  const frame = acquireVideoFrame(p.getVideoElement);
  const raw = p.visionFaceBox;
  const crop = raw ? frameToCropNorm(raw, frame.sw, frame.sh) : null;
  const facePresent = isDetected || !!crop;

  // Suavizado exponencial de la máscara viva (jitter de detección 10 Hz).
  let live: { cx: number; cy: number; rx: number; ry: number } | null = null;
  if (crop && (crop.w > 0.02 || crop.h > 0.02)) {
    const box: NormBox = { x: crop.x, y: crop.y, w: Math.max(crop.w, 0.02), h: Math.max(crop.h, 0.02) };
    if (!FACE_INIT || reduced) {
      FACE_SX = box.x; FACE_SY = box.y; FACE_SW = box.w; FACE_SH = box.h;
      FACE_INIT = true;
    } else {
      const k = guideK(now, reduced, 8);
      FACE_SX += (box.x - FACE_SX) * k;
      FACE_SY += (box.y - FACE_SY) * k;
      FACE_SW += (box.w - FACE_SW) * k;
      FACE_SH += (box.h - FACE_SH) * k;
      GUIDE_LAST_NOW = now;
    }
    live = normBoxToWindow({ x: FACE_SX, y: FACE_SY, w: FACE_SW, h: FACE_SH }, geom, true);
  } else {
    FACE_INIT = false;
  }

  const cue = resolveFacePlacementCue({
    facePresent,
    faceBoxNorm: live ? { x: FACE_SX, y: FACE_SY, w: FACE_SW, h: FACE_SH } : null,
    sqi: p.quality,
    // Frontalidad REAL medida sobre los keypoints (ojos nivelados y a
    // distancia): la rama "mira de frente" se activa con dato, no con texto
    // fijo. `scoreFaceGeometry` es la única fuente (antes vivía huérfana).
    geometryOverall:
      raw && p.visionFaceKeypoints
        ? scoreFaceGeometry(raw, p.visionFaceKeypoints).overall
        : undefined,
  });
  const cueRgb = toneRgb(cue.tone);
  const maskRgb = cue.tone === 'ok' ? COLOR.success.rgb.join(', ') : cueRgb;

  ctx.save();
  ctx.globalAlpha = presence;

  // ── 1. Máscara objetivo (fantasma): dónde DEBE estar el rostro ──
  const target = normBoxToWindow(IDEAL_FACE_TARGET, geom, false);
  const ghostPulse = reduced ? 0.5 : 0.45 + pulse * 0.25;
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = live
    ? `rgba(${cueRgb}, ${(facePresent ? 0.30 : ghostPulse).toFixed(3)})`
    : rgba(COLOR.warning.hex, ghostPulse);
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.ellipse(target.cx, target.cy, target.rx, target.ry, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  // Franja de frente + pómulos del objetivo (ROIs declaradas).
  for (const roi of FACE_ROI) {
    const r = normBoxToWindow(
      {
        x: IDEAL_FACE_TARGET.x + roi.box.x * IDEAL_FACE_TARGET.w,
        y: IDEAL_FACE_TARGET.y + roi.box.y * IDEAL_FACE_TARGET.h,
        w: roi.box.w * IDEAL_FACE_TARGET.w,
        h: roi.box.h * IDEAL_FACE_TARGET.h,
      },
      geom,
      false,
    );
    ctx.strokeStyle = `rgba(56, 189, 248, ${(facePresent ? 0.18 : 0.30).toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(r.cx, r.cy, r.rx, r.ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // ── 2. Máscara viva sobre el rostro REAL + ROIs fisiológicas ──
  if (live) {
    // Contorno del rostro real.
    ctx.strokeStyle = `rgba(${maskRgb}, 0.9)`;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(live.cx, live.cy, live.rx, live.ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    // ROIs: frente + pómulos, latiendo con el pulso cardíaco real. Son las
    // zonas de las que se extrae la señal (documentadas en FACE_ROI).
    const beat = reduced ? 0.35 : 0.25 + pulse * 0.35;
    for (const roi of FACE_ROI) {
      const r = normBoxToWindow(
        {
          x: FACE_SX + roi.box.x * FACE_SW,
          y: FACE_SY + roi.box.y * FACE_SH,
          w: roi.box.w * FACE_SW,
          h: roi.box.h * FACE_SH,
        },
        geom,
        true,
      );
      // Caché por región + latido cuantizado: la máscara facial se suaviza,
      // así que las coords redondeadas aciertan la mayoría de frames.
      const beatQ = quantize(beat * 0.55, 0.02);
      const rr = Math.round(Math.max(r.rx, r.ry));
      const g = getGradient(
        `3d:facemask:${Math.round(r.cx)}:${Math.round(r.cy)}:${rr}:${beatQ.toFixed(2)}`,
        () => {
          const grad = ctx.createRadialGradient(r.cx, r.cy, 0, r.cx, r.cy, Math.max(r.rx, r.ry));
          grad.addColorStop(0, `rgba(${SIGNAL_RGB}, ${beatQ.toFixed(3)})`);
          grad.addColorStop(1, `rgba(${SIGNAL_RGB}, 0)`);
          return grad;
        },
      );
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(r.cx, r.cy, r.rx, r.ry, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(${SIGNAL_RGB}, ${(0.35 + pulse * 0.3).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(r.cx, r.cy, r.rx, r.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ── 3. Vector de recentrado rostro → objetivo ──
    const v = faceAlignVector({ x: FACE_SX, y: FACE_SY, w: FACE_SW, h: FACE_SH });
    const vlen = Math.hypot(v.x, v.y);
    if (vlen > 0.06) {
      const toTarget = normToWindow({ x: 0.5 + v.x, y: 0.5 + v.y }, geom, false);
      const fromCenter = normToWindow({ x: 0.5, y: 0.5 }, geom, false);
      const dxT = toTarget.x - fromCenter.x;
      const dyT = toTarget.y - fromCenter.y;
      ctx.setLineDash([2, 4]);
      ctx.strokeStyle = `rgba(${cueRgb}, 0.7)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(fromCenter.x, fromCenter.y);
      ctx.lineTo(toTarget.x, toTarget.y);
      ctx.stroke();
      ctx.setLineDash([]);
      // Punta de flecha en el objetivo.
      const l = Math.hypot(dxT, dyT) || 1;
      const ux = dxT / l;
      const uy = dyT / l;
      const s = 5;
      ctx.beginPath();
      ctx.moveTo(toTarget.x - ux * s - uy * s * 0.6, toTarget.y - uy * s * tiltRatio + ux * s * 0.6 * tiltRatio);
      ctx.lineTo(toTarget.x, toTarget.y);
      ctx.lineTo(toTarget.x - ux * s + uy * s * 0.6, toTarget.y - uy * s * tiltRatio - ux * s * 0.6 * tiltRatio);
      ctx.stroke();
    }
  }

  // ── 4. Instrucción textual (única, compartida con accesibilidad) ──
  drawCueText(ctx, geom, cue, 0.80, presence);

  // ── 5. Cabecera de modo (LED + etiqueta) ──
  drawWindowHeader(ctx, geom, tiltRatio, true, facePresent, presence);

  ctx.restore();
}
