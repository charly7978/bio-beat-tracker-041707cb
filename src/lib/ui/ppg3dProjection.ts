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
  type PpgRenderState,
  type WaveCoord as WaveCoordRT,
} from './ppgCanvasRenderer';
import { acquireVideoFrame } from './videoFrame';
import { resolveStatusBadge } from './acquisitionStatus';
import { TYPE } from '@/design/tokens';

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
 */
const SIGNAL_RGB = '0, 255, 65';
const ARR_RGB = '255, 51, 51';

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

  // 1. Fondo espacial profundo con viñeta
  const bgGrad = ctx.createLinearGradient(0, plot.y, 0, plot.y + plot.h);
  bgGrad.addColorStop(0, '#02050e');
  bgGrad.addColorStop(0.45, '#050b18');
  bgGrad.addColorStop(1, '#010307');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

  // 2. Resplandor atmosférico en el horizonte (Aurora biométrica)
  const pulseScale = state.sweepPulse ? Math.max(state.sweepPulse, 0.05) : 0.05;
  const horizonGlow = ctx.createRadialGradient(
    proj.vpX,
    proj.horizonY,
    4,
    proj.vpX,
    proj.horizonY,
    plot.w * (0.60 + pulseScale * 0.25)
  );
  horizonGlow.addColorStop(0, `rgba(6, 182, 212, ${0.30 + pulseScale * 0.15})`);
  horizonGlow.addColorStop(0.35, `rgba(34, 197, 94, ${0.14 + pulseScale * 0.08})`);
  horizonGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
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

    const g = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
    g.addColorStop(0, `rgba(${isCenter ? C.cyan : isMajor ? C.horizon : C.gridMinor}, ${isCenter ? 0.65 : isMajor ? 0.40 : 0.18})`);
    g.addColorStop(0.7, `rgba(${isCenter ? C.cyan : isMajor ? C.horizon : C.gridMinor}, 0.08)`);
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');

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
 * frame). La lente es un organismo con fases: respira, late con el pulso,
 * se agranda al buscar, se compacta al monitorear y destella ante alertas.
 * `prefers-reduced-motion` congela todo a valores fijos (ver animEase).
 */
type LensPhase = 'SEARCHING' | 'ACQUIRING' | 'MONITORING' | 'ALERT' | 'MOTION';
let ANIM_LAST_NOW = 0;
let LENS_RX_SMOOTH = 0;
let LENS_ALPHA_SMOOTH = 0;
let GUIDE_CX_SMOOTH = 0;
let GUIDE_CY_SMOOTH = 0;
let GUIDE_INIT = false;
let WAS_DETECTED = false;
let RING_BIRTHS: number[] = [];
let RIPPLE_BIRTHS: number[] = [];
let RIPPLE_LAST = 0;
let GUIDE_LAST_NOW = 0;

function animReset(): void {
  ANIM_LAST_NOW = 0;
  LENS_RX_SMOOTH = 0;
  LENS_ALPHA_SMOOTH = 0;
  GUIDE_INIT = false;
  GUIDE_LAST_NOW = 0;
  WAS_DETECTED = false;
  RING_BIRTHS = [];
  RIPPLE_BIRTHS = [];
  RIPPLE_LAST = 0;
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
 * Dibuja la lente óptica biométrica como PANEL ELEVADO recostado sobre la
 * grilla 3D. Se renderiza DESPUÉS de la grilla (nada la tapa) y ANTES de la
 * onda cardíaca (el muro siempre queda delante).
 */
export function drawFloorOpticalLens3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
): void {
  const p = state.props;
  if (p.preserveResults) return;
  if (!p.isMonitoring) animReset();

  const isDetected = p.isFingerDetected;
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

  // 1. Halo que RESPIRA (ciclo 3s) + late con el pulso cardíaco real.
  const pi = p.perfusionIndex ?? 0;
  const piFactor = Math.min(1.0, pi * 50);
  const pulse = Math.max(state.sweepPulse, 0.04);
  const breath = reduced ? 0 : Math.sin(now * (Math.PI * 2 / 3000)) * 0.06;
  const auraBoost = phase === 'SEARCHING' ? 0.12 : 0;
  const auraRx = rx * (1.20 + pulse * (0.24 + piFactor * 0.16) + breath + auraBoost);
  const auraRy = ry * (1.20 + pulse * (0.24 + piFactor * 0.16) + breath + auraBoost);
  const aura = ctx.createRadialGradient(cx, cy, 3, cx, cy, auraRx);
  if (isDetected) {
    aura.addColorStop(0, `rgba(6, 182, 212, ${0.30 + pulse * 0.30})`);
    aura.addColorStop(0.55, `rgba(34, 197, 94, ${0.14 + pulse * 0.16})`);
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  } else {
    aura.addColorStop(0, `rgba(245, 158, 11, ${0.24 + breath})`);
    aura.addColorStop(0.55, 'rgba(245, 158, 11, 0.07)');
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  }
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
      ctx.strokeStyle = `rgba(251, 191, 36, ${((1 - age) * 0.45).toFixed(3)})`;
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
    ctx.scale(1.0, tiltRatio);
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
    const innerGlow = ctx.createRadialGradient(cx, cy, 2, cx, cy, innerRx);
    const glowPulse = reduced ? 0.10 : 0.08 + pulse * 0.12 + (phase === 'SEARCHING' ? 0.06 : 0);
    innerGlow.addColorStop(0, isDetected
      ? `rgba(6, 182, 212, ${glowPulse.toFixed(3)})`
      : `rgba(245, 158, 11, ${(glowPulse * 0.8).toFixed(3)})`);
    innerGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = innerGlow;
    ctx.fillRect(cx - innerRx, cy - innerRy, innerRx * 2, innerRy * 2);
  }

  // Partículas flotantes de ambiente vivo (6, deriva orbital lenta, cero allocs).
  if (!reduced) {
    ctx.fillStyle = isDetected ? 'rgba(103, 232, 249, 0.16)' : 'rgba(251, 191, 36, 0.14)';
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
  const lensGrad = ctx.createRadialGradient(cx, cy, innerRx * 0.08, cx, cy, innerRx);
  lensGrad.addColorStop(0, 'rgba(4, 12, 24, 0.06)');
  lensGrad.addColorStop(0.60, 'rgba(2, 8, 18, 0.15)');
  lensGrad.addColorStop(0.85, 'rgba(2, 6, 14, 0.30)');
  lensGrad.addColorStop(1, 'rgba(1, 4, 10, 0.50)');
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
  ctx.strokeStyle = 'rgba(103, 232, 249, 0.18)';
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // 3. Medidor de presión REAL (3 zonas abajo: FLOJO · IDEAL · FUERTE).
  // Lee estimateFingerPressure + veredicto del modelo óptico. Sin datos,
  // las 3 zonas quedan tenues (nunca se inventa una presión).
  {
    const zone = resolvePressureZone(diag?.fingerPressure, p.acquisitionStatus);
    const segStart = Math.PI * 0.22;
    const segSpan = Math.PI * 0.56;
    const gap = 0.05;
    const segW = (segSpan - gap * 2) / 3;
    const zones: { key: PressureZone; color: string }[] = [
      { key: 'LIGHT', color: '251, 191, 36' },
      { key: 'IDEAL', color: '34, 197, 94' },
      { key: 'HEAVY', color: '248, 113, 113' },
    ];
    for (let zi = 0; zi < 3; zi++) {
      const active = zone === zones[zi].key;
      ctx.lineWidth = active ? 3.4 : 1.6;
      ctx.strokeStyle = `rgba(${zones[zi].color}, ${active ? 0.9 : 0.18})`;
      ctx.beginPath();
      ctx.ellipse(
        cx, cy, innerRx * 0.98, innerRy * 0.98, 0,
        segStart + zi * (segW + gap), segStart + zi * (segW + gap) + segW,
      );
      ctx.stroke();
    }
  }

  // Retícula táctica 3D acostada (+)
  ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.45)' : 'rgba(245, 158, 11, 0.50)';
  ctx.lineWidth = 0.8;
  const crossLenX = 8;
  const crossLenY = crossLenX * tiltRatio;
  ctx.beginPath();
  ctx.moveTo(cx - crossLenX, cy); ctx.lineTo(cx + crossLenX, cy);
  ctx.moveTo(cx, cy - crossLenY); ctx.lineTo(cx, cy + crossLenY);
  ctx.stroke();

  // Escáner láser 3D de grado quirúrgico
  const scanZOffset = Math.sin(state.now * 0.0028) * (innerRy * 0.72);
  const scanBeamY = cy + scanZOffset;
  const ribbonDepth = 6 * tiltRatio;

  const trailGrad = ctx.createLinearGradient(0, scanBeamY - ribbonDepth, 0, scanBeamY + ribbonDepth);
  trailGrad.addColorStop(0, 'rgba(0, 242, 255, 0)');
  trailGrad.addColorStop(0.5, isDetected ? 'rgba(0, 242, 255, 0.22)' : 'rgba(245, 158, 11, 0.16)');
  trailGrad.addColorStop(1, 'rgba(0, 242, 255, 0)');
  ctx.fillStyle = trailGrad;
  ctx.fillRect(cx - innerRx * 0.76, scanBeamY - ribbonDepth, innerRx * 1.52, ribbonDepth * 2);

  ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.85)' : 'rgba(245, 158, 11, 0.75)';
  ctx.shadowColor = isDetected ? '#00f2ff' : '#f59e0b';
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
    : `rgba(245, 158, 11, ${(0.45 + rimBreathe).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Destello de alerta (4Hz) cuando la señal pide corrección.
  if (phase === 'ALERT') {
    const flash = reduced ? 0.45 : 0.35 + 0.25 * Math.sin(now * 0.025);
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = `rgba(248, 113, 113, ${flash.toFixed(3)})`;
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

  // Dial colimador de 24 divisiones con marcas de azimut cardinal en el piso
  const rot = (state.now * 0.0008) % (Math.PI * 2);
  ctx.strokeStyle = 'rgba(103, 232, 249, 0.32)';
  ctx.lineWidth = 0.8;
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
    const isCardinal = a % (Math.PI / 2) === 0;
    const tickLen = isCardinal ? 5.5 : 3.0;
    const cos = Math.cos(a + rot);
    const sin = Math.sin(a + rot);
    const p1x = cx + cos * (innerRx + 2);
    const p1y = cy + sin * (innerRy + 2 * tiltRatio);
    const p2x = cx + cos * (innerRx + 2 + tickLen);
    const p2y = cy + sin * (innerRy + (2 + tickLen) * tiltRatio);
    ctx.beginPath();
    ctx.moveTo(p1x, p1y);
    ctx.lineTo(p2x, p2y);
    ctx.stroke();
  }

  // Badge de estado 3D usando helper unificado
  const sqm = diag?.sqm as Record<string, number> | undefined;
  const badge = resolveStatusBadge(
    p.acquisitionStatus,
    isDetected,
    p.contactState,
    p.quality,
    sqm?.saturationRatio
  );

  // Badge LEGIBLE a distancia de brazo: 12px mínimo.
  ctx.font = `bold 12px ${FONT}`;
  const maxBadgeW = 220;
  let badgeText = badge.text;
  const textW = ctx.measureText(badgeText).width;
  if (textW > maxBadgeW - 24) {
    while (badgeText.length > 4 && ctx.measureText(badgeText + '…').width > maxBadgeW - 24) {
      badgeText = badgeText.slice(0, -1);
    }
    badgeText += '…';
  }
  const badgeW = Math.max(isDetected ? 142 : 114, Math.min(maxBadgeW, Math.ceil(ctx.measureText(badgeText).width + 34)));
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

  ctx.fillStyle = isDetected ? '#ffffff' : '#fde68a';
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, cx + 7, badgeY + 15.5);

  // Consejo del pipeline (texto REAL de la guía de adquisición, no inventado).
  const hint = (diag?.placementHint ?? '').trim();
  const hintY = badgeY + badgeH + 13;
  if (hint && hintY < state.layout.plot.y + state.layout.plot.h - 4) {
    const hintText = hint.length > 42 ? `${hint.slice(0, 41)}…` : hint;
    ctx.font = `11px ${FONT}`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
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

// Caché de gradiente de la cara del muro: cero createLinearGradient por frame
// en régimen estable (se invalida solo si cambia geometría o estado revelado).
let FACE_GRAD_KEY = '';
let FACE_GRAD: CanvasGradient | null = null;

function getFaceGradient(
  ctx: CanvasRenderingContext2D,
  nearY: number,
  horizonY: number,
  revealed: boolean,
): CanvasGradient {
  const key = `${nearY | 0}:${horizonY | 0}:${revealed ? 1 : 0}`;
  if (key !== FACE_GRAD_KEY || !FACE_GRAD) {
    const g = ctx.createLinearGradient(0, nearY, 0, horizonY);
    if (revealed) {
      g.addColorStop(0, `rgba(${SIGNAL_RGB}, 0.05)`);
      g.addColorStop(0.55, `rgba(${SIGNAL_RGB}, 0.15)`);
      g.addColorStop(1, `rgba(${SIGNAL_RGB}, 0.24)`);
    } else {
      g.addColorStop(0, 'rgba(148, 163, 184, 0.03)');
      g.addColorStop(1, 'rgba(148, 163, 184, 0.09)');
    }
    FACE_GRAD = g;
    FACE_GRAD_KEY = key;
  }
  return FACE_GRAD;
}

// Caché del degradado del REFLEJO: se desvanece a cero hacia el borde inferior
// del plot para que la zona clampeada nunca se lea como una banda plana ni
// tape las etiquetas temporales de la grilla.
let REFLECT_GRAD_KEY = '';
let REFLECT_GRAD: CanvasGradient | null = null;

function getReflectGradient(
  ctx: CanvasRenderingContext2D,
  horizonY: number,
  plotBottom: number,
  revealed: boolean,
): CanvasGradient {
  const key = `${horizonY | 0}:${plotBottom | 0}:${revealed ? 1 : 0}`;
  if (key !== REFLECT_GRAD_KEY || !REFLECT_GRAD) {
    const g = ctx.createLinearGradient(0, horizonY, 0, plotBottom);
    if (revealed) {
      g.addColorStop(0, `rgba(${SIGNAL_RGB}, 0.16)`);
      g.addColorStop(0.6, `rgba(${SIGNAL_RGB}, 0.06)`);
      g.addColorStop(1, `rgba(${SIGNAL_RGB}, 0)`);
    } else {
      g.addColorStop(0, 'rgba(148, 163, 184, 0.06)');
      g.addColorStop(1, 'rgba(148, 163, 184, 0)');
    }
    REFLECT_GRAD = g;
    REFLECT_GRAD_KEY = key;
  }
  return REFLECT_GRAD;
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
  ctx.strokeStyle = revealed ? CLINICAL_PALETTE.SIGNAL_DIM : 'rgba(148, 163, 184, 0.18)';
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
  ctx.fillStyle = revealed ? `rgba(${SIGNAL_RGB}, 0.16)` : 'rgba(148, 163, 184, 0.08)';
  ctx.fill();
  ctx.beginPath();
  traceSmoothPath(ctx, POOL_BACK_X, POOL_BACK_Y, 0, pathN - 1);
  ctx.strokeStyle = revealed ? `rgba(${SIGNAL_RGB}, 0.55)` : 'rgba(148, 163, 184, 0.35)';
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
    : 'rgba(148, 163, 184, 0.18)';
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
// GUÍA VISUAL DINÁMICA 3D — Huella dactilar y máscara facial bioluminiscentes
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Dibuja la guía de huella dactilar bioluminiscente sobre la ventana PiP.
 * La guía es HONESTA: muestra la zona óptima real donde el dedo debe estar.
 * Usa globalCompositeOperation 'lighter' para efecto aditivo tipo bioluminiscencia.
 */
function drawFingerGuide3D(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  tiltRatio: number,
  isDetected: boolean,
  pulse: number,
  now: number,
  reducedMotion: boolean,
  presence = 1
): void {
  const guideAlpha = (isDetected ? 0.55 : 0.34 + pulse * 0.12) * presence;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  // Huella dactilar: GRANDE (72% del radio), GRUESA y brillante. Se lee a
  // distancia de brazo. Arcos concéntricos que RESPIRAN (2.5s, desfasados).
  const rings = 5;
  for (let i = 0; i < rings; i++) {
    const t = (i + 1) / rings;
    const breathe = reducedMotion ? 0 : 0.03 * Math.sin(now * (Math.PI * 2 / 2500) + i * 0.9);
    const ringRx = rx * 0.72 * t * (1 + breathe);
    const ringRy = ry * 0.72 * t * (1 + breathe);
    const alpha = Math.min(0.85, guideAlpha * (1 - t * 0.45) + 0.12);

    ctx.beginPath();
    ctx.ellipse(cx, cy, ringRx, ringRy, 0, 0, Math.PI * 2);
    ctx.strokeStyle = isDetected
      ? `rgba(56, 189, 248, ${alpha.toFixed(3)})`
      : `rgba(245, 158, 11, ${alpha.toFixed(3)})`;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Núcleo central que LATE con el pulso cardíaco real.
  const corePulse = (reducedMotion ? 0.5 : 0.3 + pulse * 0.25) * presence;
  const coreScale = reducedMotion ? 1 : 1 + pulse * 0.3;
  const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx * 0.25 * coreScale);
  coreGrad.addColorStop(0, `rgba(56, 189, 248, ${corePulse})`);
  coreGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx * 0.25 * coreScale, ry * 0.25 * coreScale, 0, 0, Math.PI * 2);
  ctx.fill();

  // Zona óptima: rectángulo con gradiente radial pulsante
  const zoneW = rx * 0.7;
  const zoneH = ry * 0.7;
  const zonePulse = reducedMotion ? 0.3 : 0.2 + pulse * 0.15;
  const zoneGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, zoneW * 0.5);
  zoneGrad.addColorStop(0, isDetected
    ? `rgba(34, 197, 94, ${zonePulse})`
    : `rgba(245, 158, 11, ${zonePulse})`);
  zoneGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = zoneGrad;
  ctx.beginPath();
  ctx.ellipse(cx, cy, zoneW * 0.5, zoneH * 0.5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/**
 * Dibuja la guía de máscara facial sutil sobre la ventana PiP.
 * La guía es HONESTA: muestra las zonas ROI reales (frente/pómulos).
 * Usa globalCompositeOperation 'screen' para transparencia suave.
 */
function drawFaceGuide3D(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  tiltRatio: number,
  isDetected: boolean,
  pulse: number,
  now: number,
  reducedMotion: boolean,
  presence = 1
): void {
  const guideAlpha = (isDetected ? 0.50 : 0.30 + pulse * 0.10) * presence;

  ctx.save();
  ctx.globalCompositeOperation = 'screen';

  // Contorno facial estilizado (respira levemente, 3s).
  const faceBreathe = reducedMotion ? 0 : 0.02 * Math.sin(now * (Math.PI * 2 / 3000));
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx * 0.65 * (1 + faceBreathe), ry * 0.75 * (1 + faceBreathe), 0, 0, Math.PI * 2);
  ctx.strokeStyle = isDetected
    ? `rgba(56, 189, 248, ${guideAlpha})`
    : `rgba(245, 158, 11, ${guideAlpha})`;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Ojos (círculos)
  const eyeY = cy - ry * 0.15;
  const eyeOffsetX = rx * 0.22;
  const eyeR = rx * 0.08;

  ctx.beginPath();
  ctx.arc(cx - eyeOffsetX, eyeY, eyeR, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(56, 189, 248, ${guideAlpha * 0.8})`;
  ctx.lineWidth = 1.0;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx + eyeOffsetX, eyeY, eyeR, 0, Math.PI * 2);
  ctx.stroke();

  // Nariz (triángulo sutil)
  const noseY = cy + ry * 0.05;
  ctx.beginPath();
  ctx.moveTo(cx, noseY - ry * 0.08);
  ctx.lineTo(cx - rx * 0.06, noseY + ry * 0.08);
  ctx.lineTo(cx + rx * 0.06, noseY + ry * 0.08);
  ctx.closePath();
  ctx.strokeStyle = `rgba(56, 189, 248, ${guideAlpha * 0.6})`;
  ctx.stroke();

  // Boca (línea)
  const mouthY = cy + ry * 0.25;
  ctx.beginPath();
  ctx.moveTo(cx - rx * 0.15, mouthY);
  ctx.lineTo(cx + rx * 0.15, mouthY);
  ctx.strokeStyle = `rgba(56, 189, 248, ${guideAlpha * 0.5})`;
  ctx.stroke();

  // Zona ROI Frente (60%) — glow más brillante
  const foreheadY = cy - ry * 0.35;
  const foreheadH = ry * 0.35;
  const foreheadPulse = (reducedMotion ? 0.25 : 0.15 + pulse * 0.10) * presence;
  const foreheadGrad = ctx.createRadialGradient(cx, foreheadY, 0, cx, foreheadY, rx * 0.4);
  foreheadGrad.addColorStop(0, isDetected
    ? `rgba(34, 197, 94, ${foreheadPulse})`
    : `rgba(245, 158, 11, ${foreheadPulse})`);
  foreheadGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = foreheadGrad;
  ctx.beginPath();
  ctx.ellipse(cx, foreheadY, rx * 0.4, foreheadH, 0, 0, Math.PI * 2);
  ctx.fill();

  // Zona ROI Pómulos (40%) — glow más tenue
  const cheekY = cy + ry * 0.15;
  const cheekPulse = (reducedMotion ? 0.15 : 0.08 + pulse * 0.05) * presence;
  const cheekGrad = ctx.createRadialGradient(cx, cheekY, 0, cx, cheekY, rx * 0.35);
  cheekGrad.addColorStop(0, isDetected
    ? `rgba(34, 197, 94, ${cheekPulse})`
    : `rgba(245, 158, 11, ${cheekPulse})`);
  cheekGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = cheekGrad;
  ctx.beginPath();
  ctx.ellipse(cx, cheekY, rx * 0.35, ry * 0.25, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/**
 * Dibuja la guía visual dinámica sobre la ventana PiP.
 * Selecciona automáticamente entre huella dactilar (modo dedo) o máscara facial (modo gym).
 * Si hay landmarks reales de MediaPipe, la guía se deforma según la posición real.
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
  const pulse = Math.max(state.sweepPulse, 0.04);

  const visionLandmarks = p.visionHandLandmarks;
  const visionFaceBox = p.visionFaceBox;

  let guideCx = cx;
  let guideCy = cy;
  let guideRx = rx;
  let guideRy = ry;

  if (!isGym && visionLandmarks && visionLandmarks.length >= 21) {
    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    for (let i = 0; i < 21; i++) {
      const lm = visionLandmarks[i];
      if (lm.x < minX) minX = lm.x;
      if (lm.x > maxX) maxX = lm.x;
      if (lm.y < minY) minY = lm.y;
      if (lm.y > maxY) maxY = lm.y;
    }
    const lmCx = (minX + maxX) / 2;
    const lmCy = (minY + maxY) / 2;
    const lmRx = (maxX - minX) * 0.6;
    const lmRy = (maxY - minY) * 0.6;

    guideCx = cx + (lmCx - 0.5) * rx * 1.2;
    guideCy = cy + (lmCy - 0.5) * ry * 1.2;
    guideRx = Math.max(rx * 0.4, lmRx * rx);
    guideRy = Math.max(ry * 0.4, lmRy * ry);
  } else if (isGym && visionFaceBox) {
    const fb = visionFaceBox;
    const fbCx = fb.x + fb.w / 2;
    const fbCy = fb.y + fb.h / 2;

    guideCx = cx + (fbCx - 0.5) * rx * 1.2;
    guideCy = cy + (fbCy - 0.5) * ry * 1.2;
    guideRx = Math.max(rx * 0.35, fb.w * rx * 0.8);
    guideRy = Math.max(ry * 0.35, fb.h * ry * 0.8);
  }

  // Deslizamiento del centro: la guía planea hacia el objetivo, nunca salta.
  const reduced = state.reducedMotion ?? false;
  if (!GUIDE_INIT || reduced) {
    GUIDE_CX_SMOOTH = guideCx;
    GUIDE_CY_SMOOTH = guideCy;
    GUIDE_INIT = true;
  } else {
    const k = guideK(state.now, reduced);
    GUIDE_CX_SMOOTH += (guideCx - GUIDE_CX_SMOOTH) * k;
    GUIDE_CY_SMOOTH += (guideCy - GUIDE_CY_SMOOTH) * k;
  }
  GUIDE_LAST_NOW = state.now;

  // En monitoreo la guía baja a presencia mínima (nunca desaparece).
  const presence = state.traceRevealed ? 0.35 : 1;

  if (isGym) {
    drawFaceGuide3D(ctx, GUIDE_CX_SMOOTH, GUIDE_CY_SMOOTH, guideRx, guideRy, tiltRatio, isDetected, pulse, state.now, reduced, presence);
  } else {
    drawFingerGuide3D(ctx, GUIDE_CX_SMOOTH, GUIDE_CY_SMOOTH, guideRx, guideRy, tiltRatio, isDetected, pulse, state.now, reduced, presence);
  }
}
