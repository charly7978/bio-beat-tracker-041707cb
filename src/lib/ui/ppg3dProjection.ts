/**
<<<<<<< HEAD
 * PPG 3D PROJECTION — Monitor cardíaco ICU premium en perspectiva real.
 *
 * Render en CANVAS 2D PURO con proyección pinhole 1/z (cero Three.js, cero WebGL).
 * Lenguaje visual ICU sobrio (IEC 60601-1-8 + Philips IntelliVue / GE CARESCAPE:
 * negro puro + fósforo verde #00FF41 para PLETH/HR, carmesí solo para arritmia),
 * idéntico al modo 2D premium (mismas 3 pasadas de fósforo de
 * `CLINICAL_PALETTE` / `CARDIAC_WAVE_CONFIG`, más una 4ª pasada de núcleo
 * blanco adicional en 3D), elevado a arquitectura 3D.
 *
 *   1) GRILLA-PISO 3D CLÍNICA (no sci-fi): negro puro + retícula menor/mayor
 *      verde en perspectiva (Z-travel continuo con smoothstep, filas por lotes
 *      en 2 strokes), horizonte tenue, marco perimetral, rótulo PLETH real
 *      (25 mm/s · 0.5–4 Hz), ejes con píldoras legibles y ondas de choque
 *      elípticas solo en sístole.
=======
 * PPG 3D PROJECTION — Monitor cardíaco profesional en perspectiva real.
 *
 * Render en CANVAS 2D PURO con proyección pinhole 1/z (cero Three.js, cero WebGL).
 * Lenguaje visual clínico equivalente al modo 2D premium (mismas 3 pasadas de
 * fósforo de `CLINICAL_PALETTE` / `CARDIAC_WAVE_CONFIG`, más una 4ª pasada de
 * núcleo blanco adicional en 3D), elevado a arquitectura 3D.
 *
 *   1) GRILLA-PISO 3D fluida (Z-travel continuo con smoothstep), resplandor
 *      atmosférico en el horizonte y ondas de choque elípticas en el piso.
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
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
<<<<<<< HEAD
 *        (espejo del plano: y_refl = 2·groundY − y_cresta) + doble brillo de
 *        contacto a lo largo del pie.
 *      - Cresta con fósforo clínico por LOTES DE COLOR (≤8 strokes: 4 pasadas ×
 *        2 colores, como el 2D) con grosor físico estable (escala media del
 *        camino, sin flicker por bandas); cometa de barrido tras la cabeza +
 *        haz vertical en la cabeza + cursor de 3 capas, como un CRT premium.
 *      - Fiduciales SYS/DIA/T/DIC de calibre sobre la cara del muro, tomados
 *        de la MISMA detección canónica del modo 2D
 *        (`detectPhysiologicalFiducials`): la detección clínica es compartida,
 *        el MARCADOR es propio del 3D (calibre cresta→pie + rótulos con halo +
 *        anillo de impacto; el 2D usa su triángulo y 'ARR'); cursor de cabeza
 *        con anillos de pulso.
 *   3) FLUIDEZ MÁXIMA: proyector memoizado, pools TypedArray, math escalar sin
 *      asignaciones en el camino caliente, decimación adaptativa del camino
 *      (≤ PATH_MAX pts), gradientes cacheados por geometría (el pulso modula
 *      globalAlpha, no reconstruye stops), filas por lotes, dial estático,
 *      cero shadowBlur y cero measureText en bucle por frame.
=======
 *        (espejo del plano: y_refl = 2·groundY − y_cresta) + brillo de contacto
 *        a lo largo del pie.
 *      - Cresta con fósforo clínico equivalente al modo 2D premium: mismos
 *        anchos BLOOM/GLOW/CORE de `CARDIAC_WAVE_CONFIG` y `CLINICAL_PALETTE`
 *        (bloom/glow/core), con una 4ª pasada de núcleo blanco ADICIONAL en 3D
 *        (el 2D no la tiene); anchura física por bandas 1/z; arritmia en
 *        carmesí clínico (solo con trazo revelado).
 *      - Fiduciales SYS/DIA/T/DIC de calibre sobre la cara del muro, tomados
 *        de la MISMA detección canónica del modo 2D
 *        (`detectPhysiologicalFiducials`): la detección clínica es compartida,
 *        el MARCADOR es propio del 3D (calibre cresta→pie + rótulos + anillo
 *        de impacto; el 2D usa su triángulo y 'ARR'); cursor de cabeza con
 *        anillos de pulso.
 *   3) FLUIDEZ MÁXIMA: proyector memoizado, pools TypedArray, math escalar sin
 *      asignaciones en el camino caliente, decimación adaptativa del camino
 *      (≤ PATH_MAX pts), caché de gradientes, cero shadowBlur por frame.
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
 */
import {
  CARDIAC_WAVE_CONFIG,
  CLINICAL_PALETTE,
  WINDOW_MS,
  detectPhysiologicalFiducials,
  type PpgRenderState,
} from './ppgCanvasRenderer';
import { TYPE } from '@/design/tokens';
import {
  resolveLensReadout,
} from './lensGuide';
import {
  drawFingerGuide,
  drawLensChrome,
  lensGuideFrame,
  lensViewAlpha,
} from './lensGuideRenderer';

const FONT = '"SF Mono", Consolas, "Roboto Mono", "JetBrains Mono", monospace';

export interface WaveCoord {
  x: number;
  y: number;
  isArr: boolean;
  val: number;
  /** Marca temporal ms del renderer (la detección canónica calcula dt con ella). */
  time: number;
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
// Margen de la fila frontal respecto del borde inferior del plot. DEBE dejar
// libre la banda opaca del tacograma RR (RR_TACHO_H=36 en el renderer): la
// fila-cero, la cola del pie y el "-0s" viven sobre esa banda, nunca debajo.
const NEAR_MARGIN_PX = 52;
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
<<<<<<< HEAD
=======
const CREST_BANDS = 4; // bandas de escala para el grosor físico de la cresta
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
const PATH_MAX = 512; // tope de muestras del camino (decimación adaptativa)

// Geometría de la grilla ensanchada — compartida con drawGrid3D para que el
// muro NUNCA sobresalga del trapecio del piso en ninguna profundidad.
const GRID_TARGET_COLS = 19;
const GRID_WIDE_FACTOR = 1.45;
/** Ancho medio del trapecio de la grilla en profundidad: 2·halfX / plotW. */
const WAVE_X_DEPTH_CAP =
  (Math.ceil(GRID_TARGET_COLS / 2) * GRID_WIDE_FACTOR * 2) / GRID_TARGET_COLS;

<<<<<<< HEAD
// Acentos de la escena 3D — familia CLÍNICA (no sci-fi): el verde fósforo es
// la onda PLETH (IEC 60601-1-8 + Philips/GE); el cyan queda relegado a un
// único acento frío de profundidad en el horizonte para no competir con ella.
=======
// Acentos de la escena 3D (horizonte/láseres): lenguaje de profundidad propio.
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
const C = {
  cyan: '0, 242, 255',
  horizon: '0, 255, 65',
  horizonCold: '103, 232, 249',
  gridMinor: '0, 255, 65',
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

<<<<<<< HEAD
  // 1. Negro clínico puro + velo tenue de fósforo (gradiente cacheado por tamaño)
=======
  // 1. Fondo espacial profundo con viñeta (gradiente cacheado por tamaño)
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  ctx.fillStyle = getGridBackgroundGradient(ctx, plot.y, plot.h);
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

  // 2. Resplandor tenue en el horizonte (gradiente CACHEADO por geometría; el
  //    pulso solo modula globalAlpha — cero createRadialGradient con stops
  //    variables por frame).
  const pulseScale = state.sweepPulse ? Math.max(state.sweepPulse, 0.05) : 0.05;
  ctx.save();
  ctx.globalAlpha = 0.55 + pulseScale * 0.45;
  ctx.fillStyle = getHorizonGlowGradient(ctx, proj, plot.w);
  ctx.fillRect(plot.x, plot.y, plot.w, proj.horizonY + 80);
  ctx.restore();

  // 3. Línea de horizonte sobria (fósforo clínico tenue, 1px — marca el fin de
  //    la grilla sin competir con la onda)
  ctx.strokeStyle = `rgba(${C.horizon}, 0.34)`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plot.x, proj.horizonY);
  ctx.lineTo(plot.x + plot.w, proj.horizonY);
  ctx.stroke();

  // 3b. Rótulo clínico del canal (datos reales del render, nunca simulados):
  //     PLETH + velocidad de barrido + banda útil PPG 0.5–4 Hz.
  ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
  ctx.strokeText('PLETH · 25 mm/s · 0.5–4 Hz', plot.x + 10, proj.horizonY - 8);
  ctx.fillStyle = 'rgba(0, 255, 65, 0.75)';
  ctx.fillText('PLETH · 25 mm/s · 0.5–4 Hz', plot.x + 10, proj.horizonY - 8);

  // 4. Lente óptica biométrica ACOSTADA EN EL PISO EN PERSPECTIVA 3D (Detrás de las líneas de la grilla)
  drawFloorOpticalLens3D(ctx, state, proj);

  // 5. Parámetros de la grilla ensanchada (compartidos con la cota del muro)
  const cellPx = (proj.plotW * GRID_WIDE_FACTOR) / GRID_TARGET_COLS;
  const halfCols = Math.ceil(GRID_TARGET_COLS / 2);
  const halfX = halfCols * cellPx;
  const dZ = 0.26;

  // Avance continuo en el eje Z (Z-Travel sereno y suave). Con reduced-motion
  // la grilla queda congelada (WCAG 2.3.3): decoración estática, la onda — el
  // contenido — sigue viva.
  const travelSpeed = 0.00022;
  const zOffset = state.reducedMotion ? 0 : (state.now * travelSpeed) % dZ;

  // 6. Filas de profundidad (Z constante) por LOTES: 2 strokes (menor/mayor)
  //    en vez de ~19 — misma Z-travel con smoothstep, legibilidad de retícula
  //    ECG real (cada 3ª fila es mayor). El fade near/far actúa como descarte,
  //    no como alpha por fila (el batch exige estilo único).
  // Se usan dos paths: se construyen en arrays de segmentos y se trazan con
  // un solo stroke cada uno (cero state changes en el bucle).
  let minorCount = 0;
  let majorCount = 0;
  const minorSeg: number[] = [];
  const majorSeg: number[] = [];
  let rowIdx = 0;
  for (let z = proj.zNear + (dZ - zOffset); z <= proj.zFar + dZ; z += dZ, rowIdx++) {
    if (z < proj.zNear || z > proj.zFar) continue;
    const nearFade = smoothstep(proj.zNear, proj.zNear + 0.35, z);
    const farFade = smoothstep(proj.zFar, proj.zFar - 1.1, z);
    if (nearFade * farFade <= 0.03) continue;
    const a = proj.floorPoint(-halfX, z);
    const b = proj.floorPoint(halfX, z);
    if (rowIdx % 3 === 2) {
      majorSeg.push(a.x, a.y, b.x, b.y);
      majorCount++;
    } else {
      minorSeg.push(a.x, a.y, b.x, b.y);
      minorCount++;
    }
  }
  if (minorCount > 0) {
    ctx.strokeStyle = `rgba(${C.gridMinor}, 0.13)`;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    for (let i = 0; i < minorSeg.length; i += 4) {
      ctx.moveTo(minorSeg[i], minorSeg[i + 1]);
      ctx.lineTo(minorSeg[i + 2], minorSeg[i + 3]);
    }
    ctx.stroke();
  }
  if (majorCount > 0) {
    ctx.strokeStyle = `rgba(${C.gridMinor}, 0.30)`;
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    for (let i = 0; i < majorSeg.length; i += 4) {
      ctx.moveTo(majorSeg[i], majorSeg[i + 1]);
      ctx.lineTo(majorSeg[i + 2], majorSeg[i + 3]);
    }
    ctx.stroke();
  }

  // 6. Columnas longitudinales (X constante que convergen al punto de fuga)
  const colGrads = getColumnGradients(ctx, proj, halfCols, cellPx);
  for (let k = -halfCols; k <= halfCols; k++) {
    const xw = k * cellPx;
    const near = proj.floorPoint(xw, proj.zNear);
    const far = proj.floorPoint(xw, proj.zFar);
    const isCenter = k === 0;
    const isMajor = k % 3 === 0;

    ctx.strokeStyle = colGrads[k + halfCols];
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

<<<<<<< HEAD
  // 8. Borde frontal (Baseline cero, doble pasada como el baseline 2D: halo
  //    tenue 3px + núcleo 2.2px — la onda se apoya exactamente sobre esta
  //    fila y debe compartir su fósforo)
  const fl = proj.floorPoint(-halfX, proj.zNear);
  const fr = proj.floorPoint(halfX, proj.zNear);
  ctx.save();
  ctx.strokeStyle = `rgba(${SIGNAL_RGB}, 0.14)`;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.moveTo(fl.x, fl.y);
  ctx.lineTo(fr.x, fr.y);
  ctx.stroke();
  ctx.strokeStyle = `rgba(${SIGNAL_RGB}, 0.90)`;
=======
  // 8. Borde frontal (Baseline cero con resplandor — familia clínica: la onda
  //    se apoya exactamente sobre esta fila, debe compartir fósforo)
  const fl = proj.floorPoint(-halfX, proj.zNear);
  const fr = proj.floorPoint(halfX, proj.zNear);
  ctx.save();
  ctx.strokeStyle = `rgba(${SIGNAL_RGB}, 0.90)`;
  ctx.shadowColor = CLINICAL_PALETTE.SIGNAL;
  ctx.shadowBlur = 0;
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(fl.x, fl.y);
  ctx.lineTo(fr.x, fr.y);
  ctx.stroke();
  ctx.restore();

  // 8b. Marco perimetral clínico del plot (como el 2D: fósforo tenue)
  ctx.strokeStyle = 'rgba(0, 255, 65, 0.20)';
  ctx.lineWidth = 1;
  ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

  // 9. Referencias de Ejes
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
<<<<<<< HEAD
  // Acabado premium: guía discontinua tenue + píldora oscura tras la cifra
  // (legible sobre el muro) + halo oscuro del texto.
=======
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  const sharpExp = CARDIAC_WAVE_CONFIG.WAVE_SHARPNESS_EXPONENT;
  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const pct = i / 4; // 0 = mínimo (pie) … 1 = máximo (cresta)
    const val = stats.min + pct * range;
    const h = Math.pow(pct, sharpExp);
    const p = proj.waveCrestPoint(0, h);
<<<<<<< HEAD
    ctx.strokeStyle = 'rgba(0, 255, 65, 0.45)';
=======
    ctx.strokeStyle = 'rgba(255,255,255,0.30)';
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plot.x + 2, p.y);
    ctx.lineTo(plot.x + 8, p.y);
    ctx.stroke();
<<<<<<< HEAD
    // Guía discontinua tenue del tick hacia el muro (24px, nunca invade).
    ctx.strokeStyle = 'rgba(0, 255, 65, 0.10)';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(plot.x + 8, p.y);
    ctx.lineTo(plot.x + 32, p.y);
    ctx.stroke();
    ctx.setLineDash([]);
=======
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
    // El tick inferior vive en la zona por la que pasa la línea de pie del
    // muro (extremo u≈0, x≈plot.x+10): su etiqueta sube por encima del tick
    // para no empapelarse con el pie ni con su reflejo.
    const labelDy = i === 0 ? -8 : 3;
<<<<<<< HEAD
    const label = val.toFixed(0);
=======
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
    ctx.font = `bold ${TYPE.LABEL}px ${FONT}`;
    const labelW = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(plot.x + 8, p.y + labelDy - 9, labelW + 6, 12);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.strokeText(label, plot.x + 10, p.y + labelDy);
    ctx.fillStyle = '#ffffff';
<<<<<<< HEAD
    ctx.fillText(label, plot.x + 10, p.y + labelDy);
=======
    ctx.fillText(val.toFixed(0), plot.x + 10, p.y + labelDy);
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  }
  // Unidad honesta del eje: la onda PPG se grafica en unidades arbitrarias
  // autoadaptativas (rango del buffer), NO en mmHg — nunca fingir presión.
  ctx.font = `${TYPE.MICRO}px ${FONT}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.fillText('u.a.', plot.x + 10, proj.waveCrestPoint(0, 1).y - 14);

  const seconds = Math.floor(WINDOW_MS / 1000);
  ctx.font = `bold ${TYPE.LABEL}px ${FONT}`;
<<<<<<< HEAD
  for (let sBack = 0; sBack <= seconds; sBack++) {
    const u = 1 - (sBack * 1000) / WINDOW_MS;
    // Etiquetas temporales colgando de la LÍNEA DE PIE del muro sobre la grilla,
    // con píldora oscura (legibles sobre las líneas) y halo.
    const p = proj.waveFootPoint(u);
    // Alineación según el borde: las del extremo se anclan hacia adentro para
    // no quedar partidas por el clip del plot.
    const align = sBack === 0 ? 'right' : sBack === seconds ? 'left' : 'center';
    ctx.textAlign = align;
    const label = `-${sBack}s`;
    const w = ctx.measureText(label).width;
    const tx = align === 'right' ? p.x - w : align === 'left' ? p.x : p.x - w / 2;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(tx - 3, p.y + 5, w + 6, 12);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.strokeText(label, p.x, p.y + 14);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, p.x, p.y + 14);
=======
  ctx.fillStyle = '#ffffff';
  for (let sBack = 0; sBack <= seconds; sBack++) {
    const u = 1 - (sBack * 1000) / WINDOW_MS;
    // Etiquetas temporales colgando de la LÍNEA DE PIE del muro sobre la grilla.
    const p = proj.waveFootPoint(u);
    // Alineación según el borde: las del extremo se anclan hacia adentro para
    // no quedar partidas por el clip del plot.
    ctx.textAlign = sBack === 0 ? 'right' : sBack === seconds ? 'left' : 'center';
    ctx.fillText(`-${sBack}s`, p.x, p.y + 14);
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  }
  ctx.textAlign = 'center';
}

/**
 * Dibuja la lente óptica biométrica ACOSTADA EN EL PISO EN PERSPECTIVA 3D.
 * Se ubica en el plano de suelo (h = 0) a profundidad Z_center = 2.45,
 * proyectando el video en vivo del dedo sobre el suelo en perspectiva 3D,
 * con transparencia sofisticada de zafiro, retícula táctica y anillos concéntricos en perspectiva.
 * Se renderiza DETRÁS de la grilla 3D y DETRÁS de la onda cardíaca.
 */
export function drawFloorOpticalLens3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  proj: Projector
): void {
  const p = state.props;
  if (p.preserveResults) return;

  const isFingerMode = p.measurementMode !== 'gym';
  // En colocación el visor frontal 2D conserva la geometría real del dedo;
  // la lente de suelo aplastada no sirve para corregir su posición.
  if (isFingerMode && !state.traceRevealed) return;
  const isDetected = isFingerMode ? p.isFingerDetected : (p.faceDetected ?? p.isFingerDetected);
  const diag = p.diagnostics;
  const progress = Math.max(0, Math.min(1, diag?.acquisitionProgress ?? 0));
  const phase = state.traceRevealed ? 'LIVE_MONITORING' : 'CALIBRATION';
  // El reloj se avanza en PPGSignalMeter; aquí usamos los valores ya calculados
  const intro = isFingerMode && typeof state.lensIntroAppear === 'number'
    ? { appear: state.lensIntroAppear, lock: state.lensIntroLock ?? 0 }
    : { appear: 1, lock: 1 };

  // Tamaño dinámico de la lente en 3D según fase (igual que 2D)
  // Ligero aumento sobre el encaje anterior (0.30 → 0.32, gym 0.24 → 0.26):
  // la ventana de referencia gana presencia sin tapar la grilla.
  const worldRadius = proj.plotW * (
    isFingerMode ? (state.traceRevealed ? 0.32 : 0.40) : 0.26
  );
  const readout = isFingerMode
    ? resolveLensReadout({
        isFingerDetected: p.isFingerDetected,
        faceDetected: p.faceDetected,
        measurementMode: p.measurementMode,
        diagnostics: p.diagnostics,
      })
    : undefined;

  // Coordenadas en perspectiva de suelo 3D — lente COMPACTA y honda (no tapa
  // la grilla: un monitor ICU nunca pone el video sobre el trazado).
  const centerZ = 2.85;
  const cPoint = proj.floorPoint(0, centerZ);
  const cx = cPoint.x; // Punto central X en perspectiva (vpX)
  const cy = cPoint.y; // Punto central Y en el plano de suelo

  const rx = worldRadius * cPoint.scale; // Radio horizontal en pantalla
  const tiltRatio = 0.30; // Relación de inclinación elíptica en perspectiva de suelo
  const ry = Math.max(14, rx * tiltRatio); // Radio vertical en pantalla
  const innerRx = rx * 0.86;
  const innerRy = ry * 0.86;

<<<<<<< HEAD
  // 1. Halo tenue en el piso (aura CACHEADA por geometría; el latido y el PI
  //    solo modulan globalAlpha + escala — cero createRadialGradient variable
  //    por frame). reduced-motion: aura congelada (WCAG 2.3.3).
=======
  // 1. Halo acústico vascular bioluminiscente en el piso (Elipse 3D reactiva al latido y PI).
  //    reduced-motion: aura congelada (WCAG 2.3.3), solo la geometría base.
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  const pi = p.perfusionIndex ?? 0;
  const piFactor = Math.min(1.0, pi * 50);
  const pulse = state.reducedMotion ? 0 : Math.max(state.sweepPulse, 0.04);
  const auraRx = rx * (1.20 + pulse * (0.24 + piFactor * 0.16));
  const auraRy = ry * (1.20 + pulse * (0.24 + piFactor * 0.16));
  ctx.save();
  ctx.globalAlpha = isDetected ? 0.45 + pulse * 0.55 : 0.6;
  ctx.beginPath();
  ctx.ellipse(cx, cy, auraRx, auraRy, 0, 0, Math.PI * 2);
  ctx.fillStyle = getLensAuraGradient(ctx, cx, cy, auraRx, isDetected);
  ctx.fill();
  ctx.restore();

  // 2. Video en vivo del dedo ACOSTADO EN PERSPECTIVA 3D sobre el piso
  const source = typeof p.getVideoElement === 'function' ? p.getVideoElement() : null;
  let hasValidFrame = false;
  let sw = 0;
  let sh = 0;

  if (source instanceof HTMLVideoElement) {
    if (source.videoWidth > 0 && source.videoHeight > 0) {
      hasValidFrame = true;
      sw = source.videoWidth;
      sh = source.videoHeight;
    }
  } else if (source instanceof HTMLCanvasElement) {
    if (source.width > 0 && source.height > 0) {
      hasValidFrame = true;
      sw = source.width;
      sh = source.height;
    }
  }

  const guide = isFingerMode && readout
    ? lensGuideFrame({
        cx,
        cy,
        radius: innerRx,
        tilt: tiltRatio,
        phase,
        readout,
        frameW: sw,
        frameH: sh,
        now: state.now,
        reducedMotion: state.reducedMotion ?? false,
        pulse: state.sweepPulse,
        appear: intro.appear,
        lock: intro.lock,
      })
    : null;

  ctx.save();
  // Clip elíptico en perspectiva de suelo
  ctx.beginPath();
  ctx.ellipse(cx, cy, innerRx, innerRy, 0, 0, Math.PI * 2);
  ctx.clip();

  if (hasValidFrame && source) {
    const size = Math.min(sw, sw > 0 ? sh : sw);
    const sx = (sw - size) / 2;
    const sy = (sh - size) / 2;

    // Aplica transformación afín de inclinación de perspectiva al video
    // (atenuado: la lente es contexto, nunca protagonista).
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1.0, tiltRatio);
    ctx.translate(-cx, -cy);

    ctx.globalAlpha = (isDetected ? 0.50 : 0.32) * (isFingerMode ? lensViewAlpha(intro.appear) : 1);
    ctx.drawImage(
      source,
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
    ctx.fillStyle = '#000000';
    ctx.fillRect(cx - innerRx, cy - innerRy, innerRx * 2, innerRy * 2);
  }

  // Capa de cristal translúcida sobre el piso 3D (CACHEADA por geometría).
  ctx.fillStyle = getLensGlassGradient(ctx, cx, cy, innerRx);
  ctx.fillRect(cx - innerRx, cy - innerRy, innerRx * 2, innerRy * 2);

  if (guide) drawFingerGuide(ctx, guide);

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

  // 3 Arcos espectrales periféricos de absorción óptica tisular (660nm Rojo arterial, 525nm Verde capilar, 470nm Azul)
  const specRx = innerRx * 0.94;
  const specRy = innerRy * 0.94;
  ctx.lineWidth = 1.4;
  // Arco Rojo 660nm (Arterial pulsátil) - Sector superior izquierdo
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, specRx, specRy, 0, -Math.PI * 0.85, -Math.PI * 0.55);
  ctx.stroke();

  // Arco Verde 525nm (Microvascular capilar superficial) - Sector superior derecho
  ctx.strokeStyle = 'rgba(34, 197, 94, 0.45)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, specRx, specRy, 0, -Math.PI * 0.45, -Math.PI * 0.15);
  ctx.stroke();

  // Arco Azul 470nm (Absorción de referencia) - Sector inferior
  ctx.strokeStyle = 'rgba(6, 182, 212, 0.40)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, specRx, specRy, 0, Math.PI * 0.25, Math.PI * 0.75);
  ctx.stroke();

  // Retícula táctica 3D acostada (+)
  ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.45)' : 'rgba(245, 158, 11, 0.50)';
  ctx.lineWidth = 0.8;
  const crossLenX = 8;
  const crossLenY = crossLenX * tiltRatio;
  ctx.beginPath();
  ctx.moveTo(cx - crossLenX, cy); ctx.lineTo(cx + crossLenX, cy);
  ctx.moveTo(cx, cy - crossLenY); ctx.lineTo(cx, cy + crossLenY);
  ctx.stroke();

<<<<<<< HEAD
=======
  // Escáner láser 3D de grado quirúrgico que barre el piso en el eje de profundidad Z.
  // reduced-motion: haz y dial congelados (WCAG 2.3.3 — la decoración no anima).
  const animNow = state.reducedMotion ? 0 : state.now;
  const scanZOffset = Math.sin(animNow * 0.0028) * (innerRy * 0.72);
  const scanBeamY = cy + scanZOffset;
  const ribbonDepth = 6 * tiltRatio;

  // Estela Gaussiana luminiscente del láser en el piso en perspectiva
  const trailGrad = ctx.createLinearGradient(0, scanBeamY - ribbonDepth, 0, scanBeamY + ribbonDepth);
  trailGrad.addColorStop(0, 'rgba(0, 242, 255, 0)');
  trailGrad.addColorStop(0.5, isDetected ? 'rgba(0, 242, 255, 0.22)' : 'rgba(245, 158, 11, 0.16)');
  trailGrad.addColorStop(1, 'rgba(0, 242, 255, 0)');
  ctx.fillStyle = trailGrad;
  ctx.fillRect(cx - innerRx * 0.76, scanBeamY - ribbonDepth, innerRx * 1.52, ribbonDepth * 2);

  // Haz láser quirúrgico principal con bloom
  ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.85)' : 'rgba(245, 158, 11, 0.75)';
  ctx.shadowColor = isDetected ? '#00f2ff' : '#f59e0b';
  ctx.shadowBlur = 0;
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.moveTo(cx - innerRx * 0.78, scanBeamY);
  ctx.lineTo(cx + innerRx * 0.78, scanBeamY);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Marcas axiales de calibración micrométrica sobre el haz láser móvil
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

>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  ctx.restore(); // Fin del clip elíptico 3D

  // 3. Bisel elíptico sobrio en el plano de suelo (2 strokes fijos)
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.ellipse(cx, cy, innerRx + 1, innerRy + 1 * tiltRatio, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Anillo exterior (fósforo clínico / ámbar IEC según estado)
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = isDetected ? 'rgba(0, 255, 65, 0.35)' : 'rgba(245, 158, 11, 0.40)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  if (guide) drawLensChrome(ctx, guide);

  // En calibración: Arco de progreso elíptico en el piso (0% - 100%)
  if (!state.traceRevealed && !isFingerMode) {
    if (isDetected) {
      const progAngle = progress * Math.PI * 2;
      ctx.strokeStyle = '#00FF41';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + progAngle);
      ctx.stroke();
    }
  }

<<<<<<< HEAD
  // Cruceta cardinal ESTÁTICA (4 ticks N/S/E/O en un solo stroke — el dial
  // giratorio de 24 divisiones costaba 24 strokes/frame y distraía del trazado).
  ctx.strokeStyle = 'rgba(0, 255, 65, 0.30)';
=======
  // Dial colimador de 24 divisiones con marcas de azimut cardinal en el piso
  const rot = (animNow * 0.0008) % (Math.PI * 2);
  ctx.strokeStyle = 'rgba(103, 232, 249, 0.32)';
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  const cardR = innerRx + 2;
  const cardT = 5.5;
  ctx.moveTo(cx - cardR - cardT, cy); ctx.lineTo(cx - cardR, cy);
  ctx.moveTo(cx + cardR, cy); ctx.lineTo(cx + cardR + cardT, cy);
  ctx.moveTo(cx, cy - (innerRy + 2) * 1 - cardT * tiltRatio); ctx.lineTo(cx, cy - (innerRy + 2));
  ctx.moveTo(cx, cy + (innerRy + 2)); ctx.lineTo(cx, cy + (innerRy + 2) + cardT * tiltRatio);
  ctx.stroke();

  // Badge de estado 3D: mismos textos que banner DOM + error canvas 2D
  // (una sola fuente de verdad, obj. R5). Sin % aquí: el % vive en lente%.
  const acq3d = (p.acquisitionStatus ?? '').toUpperCase();
  let statusText = 'POSICIONAR YEMA';
  let statusColor = '#f59e0b';
  let statusRgb = '245, 158, 11';
  if (acq3d === 'TORCH_UNAVAILABLE') {
    statusText = 'FLASH NO DISPONIBLE · SE USA LUZ AMBIENTAL';
    statusColor = '#fbbf24';
    statusRgb = '251, 191, 36';
  } else if (acq3d === 'LOW_FPS') {
    statusText = 'FPS BAJO · MANTÉN EL MÓVIL QUIETO';
    statusColor = '#fbbf24';
    statusRgb = '251, 191, 36';
  } else if (isDetected) {
    const isSaturated = (diag?.sqm as Record<string, number> | undefined)?.saturationRatio && (diag?.sqm as Record<string, number>).saturationRatio > 0.15;
    if (isSaturated || acq3d === 'SATURATED') {
      // Bienestar, no clínica: nunca "ISQUEMIA" (diagnóstico). Mensaje honesto
      // y accionable sobre la señal medida, idéntico al banner DOM.
      statusText = 'SEÑAL SATURADA · AFLOJA LA PRESIÓN';
      statusColor = CLINICAL_PALETTE.SIGNAL_ARR;
      statusRgb = ARR_RGB;
    } else if (p.contactState === 'UNSTABLE_CONTACT' || (p.quality ?? 0) < 30) {
      statusText = 'CONTACTO LIGERO';
      statusColor = CLINICAL_PALETTE.TEXT_WARN;
      statusRgb = '253, 224, 71';
    } else {
      statusText = 'PERFUSIÓN ÓPTIMA';
      statusColor = CLINICAL_PALETTE.SIGNAL;
      statusRgb = SIGNAL_RGB;
    }
  }

  ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
  // Ancho con CACHÉ por texto (los estados son ~5 cadenas estables: medir una
  // sola vez cada una en vez del bucle slice+measure por frame).
  const maxBadgeW = 200;
  const badgeText = getCachedBadgeText(ctx, statusText, maxBadgeW - 24);
  const badgeW = Math.max(isDetected ? 122 : 94, Math.min(maxBadgeW, Math.ceil(getCachedTextWidth(ctx, badgeText) + 24)));
  const badgeH = 13;
  const badgeY = cy + ry + 4;
  ctx.fillStyle = 'rgba(6, 14, 28, 0.88)';
  ctx.beginPath();
  ctx.roundRect(cx - badgeW / 2, badgeY, badgeW, badgeH, 6);
  ctx.fill();
  ctx.strokeStyle = `rgba(${statusRgb}, 0.40)`;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx - badgeW / 2 + 7, badgeY + 6.5, 2.0, 0, Math.PI * 2);
  ctx.fillStyle = statusColor;
  ctx.fill();

  ctx.fillStyle = isDetected ? '#ffffff' : '#fde68a';
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, cx + 4, badgeY + 9.5);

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
<<<<<<< HEAD
      // Cara con presencia premium: base legible que culmina en fósforo junto
      // a la cresta (sin pasarse: el protagonista sigue siendo el trazo).
      g.addColorStop(0, `rgba(${SIGNAL_RGB}, 0.06)`);
      g.addColorStop(0.55, `rgba(${SIGNAL_RGB}, 0.17)`);
      g.addColorStop(1, `rgba(${SIGNAL_RGB}, 0.30)`);
=======
      g.addColorStop(0, `rgba(${SIGNAL_RGB}, 0.05)`);
      g.addColorStop(0.55, `rgba(${SIGNAL_RGB}, 0.15)`);
      g.addColorStop(1, `rgba(${SIGNAL_RGB}, 0.24)`);
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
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

// Cachés de gradiente de la GRILLA: el fondo y las columnas convergentes
// dependen solo del tamaño de escena (endpoints de floorPoint fijos), así que
// se construyen una vez por tamaño, no por frame (≈21 create*Gradient/frame →
// 0 en régimen estable; el glow del horizonte y la estela láser sí varían con
// el pulso y quedan O(1) por frame).
let GRID_BG_KEY = '';
let GRID_BG: CanvasGradient | null = null;
let COL_GRADS_KEY = '';
let COL_GRADS: CanvasGradient[] = [];

function getGridBackgroundGradient(
  ctx: CanvasRenderingContext2D,
  plotY: number,
  plotH: number,
): CanvasGradient {
  const key = `${plotY | 0}:${plotH | 0}`;
  if (key !== GRID_BG_KEY || !GRID_BG) {
<<<<<<< HEAD
    // Negro clínico puro con velo mínimo de fósforo al centro (pantalla
    // caliente ICU, como el halo del grid 2D cacheado).
    const g = ctx.createLinearGradient(0, plotY, 0, plotY + plotH);
    g.addColorStop(0, '#000000');
    g.addColorStop(0.45, '#030805');
    g.addColorStop(1, '#000000');
=======
    const g = ctx.createLinearGradient(0, plotY, 0, plotY + plotH);
    g.addColorStop(0, '#02050e');
    g.addColorStop(0.45, '#050b18');
    g.addColorStop(1, '#010307');
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
    GRID_BG = g;
    GRID_BG_KEY = key;
  }
  return GRID_BG;
}

<<<<<<< HEAD
// Resplandor del horizonte CACHEADO por geometría: el pulso late con
// globalAlpha en el caller, nunca reconstruyendo stops por frame.
let HORIZON_GLOW_KEY = '';
let HORIZON_GLOW: CanvasGradient | null = null;

function getHorizonGlowGradient(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  plotW: number,
): CanvasGradient {
  const key = `${proj.vpX | 0}:${proj.horizonY | 0}:${plotW | 0}`;
  if (key !== HORIZON_GLOW_KEY || !HORIZON_GLOW) {
    const g = ctx.createRadialGradient(
      proj.vpX, proj.horizonY, 4, proj.vpX, proj.horizonY, plotW * 0.72,
    );
    g.addColorStop(0, 'rgba(0, 255, 65, 0.20)');
    g.addColorStop(0.35, 'rgba(0, 255, 65, 0.08)');
    g.addColorStop(0.6, 'rgba(103, 232, 249, 0.04)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    HORIZON_GLOW = g;
    HORIZON_GLOW_KEY = key;
  }
  return HORIZON_GLOW;
}

=======
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
function getColumnGradients(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  halfCols: number,
  cellPx: number,
): CanvasGradient[] {
  const key = `${proj.vpX | 0}:${proj.horizonY | 0}:${proj.plotW | 0}:${proj.floorSpanY | 0}:${halfCols}:${cellPx.toFixed(2)}`;
  if (key === COL_GRADS_KEY && COL_GRADS.length === halfCols * 2 + 1) return COL_GRADS;
  const arr: CanvasGradient[] = [];
  for (let k = -halfCols; k <= halfCols; k++) {
    const near = proj.floorPoint(k * cellPx, proj.zNear);
    const far = proj.floorPoint(k * cellPx, proj.zFar);
    const isCenter = k === 0;
    const isMajor = k % 3 === 0;
<<<<<<< HEAD
    // Familia clínica: fósforo verde en las tres jerarquías (el cyan frío
    // queda solo para el eje central, un único acento de profundidad).
    const rgb = isCenter ? C.cyan : C.gridMinor;
    const a0 = isCenter ? 0.55 : isMajor ? 0.30 : 0.13;
    const g = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
    g.addColorStop(0, `rgba(${rgb}, ${a0})`);
    g.addColorStop(0.7, `rgba(${rgb}, 0.06)`);
=======
    const g = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
    g.addColorStop(0, `rgba(${isCenter ? C.cyan : isMajor ? C.horizon : C.gridMinor}, ${isCenter ? 0.65 : isMajor ? 0.40 : 0.18})`);
    g.addColorStop(0.7, `rgba(${isCenter ? C.cyan : isMajor ? C.horizon : C.gridMinor}, 0.08)`);
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    arr.push(g);
  }
  COL_GRADS = arr;
  COL_GRADS_KEY = key;
  return arr;
}

<<<<<<< HEAD
// ── Cachés de la lente de piso (aura + cristal): geometría estable por
// tamaño; el estado (detectada/no) solo cambia la clave, nunca los stops. ──
let LENS_AURA_KEY = '';
let LENS_AURA: CanvasGradient | null = null;

function getLensAuraGradient(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  detected: boolean,
): CanvasGradient {
  const key = `${cx | 0}:${cy | 0}:${r.toFixed(1)}:${detected ? 1 : 0}`;
  if (key !== LENS_AURA_KEY || !LENS_AURA) {
    const g = ctx.createRadialGradient(cx, cy, 3, cx, cy, Math.max(4, r));
    if (detected) {
      g.addColorStop(0, 'rgba(0, 255, 65, 0.20)');
      g.addColorStop(0.55, 'rgba(0, 255, 65, 0.08)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    } else {
      g.addColorStop(0, 'rgba(245, 158, 11, 0.16)');
      g.addColorStop(0.55, 'rgba(245, 158, 11, 0.05)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    }
    LENS_AURA = g;
    LENS_AURA_KEY = key;
  }
  return LENS_AURA;
}

let LENS_GLASS_KEY = '';
let LENS_GLASS: CanvasGradient | null = null;

function getLensGlassGradient(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
): CanvasGradient {
  const key = `${cx | 0}:${cy | 0}:${r.toFixed(1)}`;
  if (key !== LENS_GLASS_KEY || !LENS_GLASS) {
    const g = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, Math.max(4, r));
    g.addColorStop(0, 'rgba(2, 6, 14, 0.10)');
    g.addColorStop(0.60, 'rgba(2, 6, 14, 0.26)');
    g.addColorStop(0.85, 'rgba(2, 6, 14, 0.46)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0.68)');
    LENS_GLASS = g;
    LENS_GLASS_KEY = key;
  }
  return LENS_GLASS;
}

// ── Caché de anchos de texto del badge (estados estables, ~5 cadenas). ──
const BADGE_TEXT_CACHE = new Map<string, { text: string; width: number }>();

function getCachedTextWidth(ctx: CanvasRenderingContext2D, text: string): number {
  const hit = BADGE_TEXT_CACHE.get(`w:${ctx.font}:${text}`);
  if (hit) return hit.width;
  const w = ctx.measureText(text).width;
  BADGE_TEXT_CACHE.set(`w:${ctx.font}:${text}`, { text, width: w });
  if (BADGE_TEXT_CACHE.size > 64) BADGE_TEXT_CACHE.clear();
  return w;
}

function getCachedBadgeText(
  ctx: CanvasRenderingContext2D,
  statusText: string,
  maxW: number,
): string {
  const hit = BADGE_TEXT_CACHE.get(`b:${ctx.font}:${statusText}:${maxW | 0}`);
  if (hit) return hit.text;
  let t = statusText;
  if (ctx.measureText(t).width > maxW) {
    while (t.length > 4 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
    t += '…';
  }
  BADGE_TEXT_CACHE.set(`b:${ctx.font}:${statusText}:${maxW | 0}`, { text: t, width: -1 });
  if (BADGE_TEXT_CACHE.size > 64) BADGE_TEXT_CACHE.clear();
  return t;
}

=======
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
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

<<<<<<< HEAD
/** Fósforo de la cresta por LOTES DE COLOR (como el 2D: máx 2 beginPath por
 *  pasada — normal + arritmia). El grosor usa la escala MEDIA del camino
 *  (determinista por frame, sin flicker de bandas) y el spline se reinicia en
 *  cada cambio de color para no curvar a través del corte clínico.
 *  4 pasadas: BLOOM/GLOW/CORE de CARDIAC_WAVE_CONFIG + CLINICAL_PALETTE, más
 *  núcleo blanco adicional en 3D (el 2D no la tiene). */
function drawCrestBatched3D(
  ctx: CanvasRenderingContext2D,
  pathN: number,
  scaleMean: number,
  revealed: boolean,
  from = 0,
  to = -1,
  forceColor: 'auto' | 'normal' | 'arr' = 'auto',
): void {
  const end = to < 0 ? pathN - 1 : Math.min(to, pathN - 1);
  if (end <= from) return;
  const passes: Array<{ width: number; normal: string; arr: string }> = revealed
    ? [
        { width: CARDIAC_WAVE_CONFIG.BLOOM_WIDTH * scaleMean, normal: CLINICAL_PALETTE.SIGNAL_BLOOM, arr: CLINICAL_PALETTE.SIGNAL_ARR_BLOOM },
        { width: CARDIAC_WAVE_CONFIG.GLOW_WIDTH * scaleMean, normal: CLINICAL_PALETTE.SIGNAL_GLOW_PASS, arr: CLINICAL_PALETTE.SIGNAL_ARR_GLOW },
        { width: CARDIAC_WAVE_CONFIG.CORE_STROKE_WIDTH * scaleMean, normal: CLINICAL_PALETTE.SIGNAL, arr: CLINICAL_PALETTE.SIGNAL_ARR },
        { width: Math.max(0.6, 1.0 * scaleMean), normal: 'rgba(255, 255, 255, 0.92)', arr: 'rgba(255, 235, 235, 0.92)' },
      ]
    : [{ width: 1.6 * scaleMean, normal: CLINICAL_PALETTE.SIGNAL_IDLE, arr: CLINICAL_PALETTE.SIGNAL_IDLE }];
  const wantArr = (i: number): boolean =>
    forceColor === 'arr' || (forceColor === 'auto' && POOL_ISARR[i] === 1);
  for (const pass of passes) {
    for (const asArr of [false, true]) {
      if (forceColor === 'normal' && asArr) continue;
      if (forceColor === 'arr' && !asArr) continue;
      ctx.strokeStyle = asArr ? pass.arr : pass.normal;
      ctx.lineWidth = pass.width;
      ctx.beginPath();
      let started = false;
      let runStart = from;
      const flushRun = (s: number, e: number): void => {
        if (e < s) return;
        // Cada tramo clínico arranca con moveTo: el spline jamás curva a
        // través del corte normal↔arritmia.
        ctx.moveTo(POOL_CREST_X[s], POOL_CREST_Y[s]);
        started = true;
        traceSmoothPathRange(ctx, s, e);
      };
      for (let i = from; i <= end; i++) {
        const isA = wantArr(i);
        const endOfRun = i === end || wantArr(i + 1) !== isA;
        if (isA !== asArr) {
          if (endOfRun) runStart = i + 1;
          continue;
        }
        if (endOfRun) {
          flushRun(runStart, i);
          runStart = i + 1;
        }
      }
      // El path puede quedar vacío si ese color no aparece: strokear un path
      // vacío es inocuo pero desperdicia; se evita con started.
      if (started) ctx.stroke();
    }
  }
}

/** Catmull-Rom C1 sobre un rango del pool con moveTo previo ya emitido. */
function traceSmoothPathRange(
  ctx: CanvasRenderingContext2D,
  from: number,
  to: number,
): void {
  if (to <= from) {
    if (to === from) ctx.lineTo(POOL_CREST_X[to], POOL_CREST_Y[to]);
    return;
  }
  const factor = 1 / 6;
  for (let i = from; i < to; i++) {
    const p0x = i > from ? POOL_CREST_X[i - 1] : 2 * POOL_CREST_X[i] - POOL_CREST_X[i + 1];
    const p0y = i > from ? POOL_CREST_Y[i - 1] : 2 * POOL_CREST_Y[i] - POOL_CREST_Y[i + 1];
    const p1x = POOL_CREST_X[i];
    const p1y = POOL_CREST_Y[i];
    const p2x = POOL_CREST_X[i + 1];
    const p2y = POOL_CREST_Y[i + 1];
    const p3x = i + 2 <= to ? POOL_CREST_X[i + 2] : 2 * POOL_CREST_X[i + 1] - POOL_CREST_X[i];
    const p3y = i + 2 <= to ? POOL_CREST_Y[i + 2] : 2 * POOL_CREST_Y[i + 1] - POOL_CREST_Y[i];
    ctx.bezierCurveTo(
      p1x + (p2x - p0x) * factor, p1y + (p2y - p0y) * factor,
      p2x - (p3x - p1x) * factor, p2y - (p3y - p1y) * factor,
      p2x, p2y,
    );
  }
=======
/** Pasadas de fósforo de un segmento de cresta — mismo estilo clínico que el
 *  modo 2D (BLOOM/GLOW/CORE de CARDIAC_WAVE_CONFIG + CLINICAL_PALETTE), con
 *  una 4ª pasada de núcleo blanco adicional en 3D (el 2D no la tiene). */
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
  // PASS 3 — Sharp core (clinical width)
  ctx.strokeStyle = arr ? CLINICAL_PALETTE.SIGNAL_ARR : CLINICAL_PALETTE.SIGNAL;
  ctx.lineWidth = CARDIAC_WAVE_CONFIG.CORE_STROKE_WIDTH * bandScale;
  ctx.stroke();
  // PASS 4 — White phosphor nucleus (EXTRA 3D: el modo 2D no la tiene)
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(0.6, 0.9 * bandScale);
  ctx.stroke();
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
}

/**
 * Dibuja la ONDA CARDÍACA como MURO VOLUMÉTRICO DE PIE SOBRE LA GRILLA:
 * su pie recorre el piso en perspectiva real (yaw temporal, acotado al
 * trapecio de la grilla), la amplitud sube perpendicular al piso con la 1/z
 * de cada muestra (lectura clínica nítida), la cinta se extruye en Z (cara
 * superior visible) y el piso refleja la cresta con espejo exacto atenuado.
 * Fósforo clínico equivalente al modo 2D (CARDIAC_WAVE_CONFIG +
 * CLINICAL_PALETTE, + núcleo blanco adicional en 3D) y fiduciales de la MISMA
 * detección canónica del modo 2D.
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
  // Pulso decorativo: con reduced-motion congelado (WCAG 2.3.3) — sweepPulse
  // se re-enciende por latido dentro de drawSignal, ANTES de este bloque, así
  // que el gate debe ser aquí para que los anillos del cursor no lateen.
  const pulse = state.reducedMotion ? 0 : Math.max(state.sweepPulse, 0.04);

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
  // +44px a la derecha: los anillos del cursor (cabeza en u=1, hasta ~40px de
  // radio) y su núcleo no se parten por el borde del plot; el halo de bloom
  // del fósforo en u=1 se desborda ~5px de forma INTENCIONAL (pluma suave, no
  // derrame de geometría — el path de la onda no pasa de plot.x+plot.w, u≤1).
  ctx.rect(plot.x, plot.y, plot.w + 44, plot.h);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // ══ MURO VOLUMÉTRICO DE PIE SOBRE LA GRILLA ═══════════════════════════
  // Orden: contacto en el piso → reflejo exacto → cinta (cara superior + cara
  // frontal con gradiente cacheado) → arritmia → fósforo clínico → fiduciales
  // → cursor. Cero shadowBlur en el camino caliente.

<<<<<<< HEAD
  // 1) Brillo de CONTACTO en doble pasada (halo + núcleo, como el baseline
  //    2D): la línea de pie emite luz sobre la grilla.
  ctx.lineWidth = 5;
  ctx.strokeStyle = revealed ? `rgba(${SIGNAL_RGB}, 0.12)` : 'rgba(148, 163, 184, 0.10)';
  ctx.beginPath();
  ctx.moveTo(POOL_FOOT_X[0], POOL_FOOT_Y[0]);
  for (let i = 1; i < pathN; i++) ctx.lineTo(POOL_FOOT_X[i], POOL_FOOT_Y[i]);
  ctx.stroke();
  ctx.lineWidth = 2;
=======
  // 1) Brillo de CONTACTO: la línea de pie emite luz sobre la grilla.
  ctx.lineWidth = 3;
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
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
  //    SOLO con trazo revelado (el modo fantasma/espera es gris puro, igual
  //    que el 2D, que ni siquiera dibuja arritmia en idle). Borde superior con
  //    la MISMA curva Catmull-Rom del fósforo: el relleno no se despega.
  if (revealed) {
    let s = 0;
    while (s < pathN) {
      if (!POOL_ISARR[s]) { s++; continue; }
      let e = s;
      while (e < pathN && POOL_ISARR[e]) e++;
      if (e - s >= 2) {
        ctx.beginPath();
        traceSmoothPath(ctx, POOL_CREST_X, POOL_CREST_Y, s, e - 1);
        traceSmoothPathRev(ctx, POOL_FOOT_X, POOL_FOOT_Y, s, e - 1);
        ctx.closePath();
        ctx.fillStyle = `rgba(${ARR_RGB}, 0.45)`;
        ctx.fill();
      }
      s = e;
    }
  }

<<<<<<< HEAD
  // 6) Cresta con fósforo clínico por LOTES (≤8 strokes): mismos anchos
  //    BLOOM/GLOW/CORE de CARDIAC_WAVE_CONFIG y paleta CLINICAL, más núcleo
  //    blanco adicional en 3D. El grosor usa la escala MEDIA del camino
  //    (física 1/z estable, sin flicker de bandas por frame).
  let scaleMean = 0;
  for (let i = 0; i < pathN; i++) scaleMean += POOL_CREST_SCALE[i];
  scaleMean = scaleMean / pathN;
  // Normaliza a banda de grosor sobria [0.62 … 1.08]: legible en el fondo y
  // quirúrgica en el frontal, sin engordar nunca como sci-fi.
  const stableScale = 0.62 + 0.46 * Math.max(0, Math.min(1, (scaleMean - 0.6) / 0.4));
  drawCrestBatched3D(ctx, pathN, stableScale, revealed);
  ctx.shadowBlur = 0;

  // 6b) COMETA DE BARRIDO: el último ~10% del camino se sobre-pinta con halo
  //     + núcleo (estela luminosa tras la cabeza, como el CRT premium). Dentro
  //     del plot, 2 strokes extra solo con trazo revelado.
  const headIdx0 = pathN - 1;
  const headArr0 = POOL_ISARR[headIdx0] === 1;
  if (revealed && pathN > 8) {
    const cometFrom = Math.max(0, pathN - 1 - Math.max(6, Math.floor(pathN * 0.10)));
    ctx.save();
    ctx.globalAlpha = 0.55;
    drawCrestBatched3D(ctx, pathN, stableScale * 1.12, true, cometFrom, -1, headArr0 ? 'arr' : 'normal');
    ctx.restore();
  }

  // 6c) HAZ VERTICAL en la cabeza (cresta→pie): el rayo del monitor. Dentro
  //     del plot por construcción (x = borde frontal, y entre cresta y pie).
  if (revealed) {
    const hx = POOL_CREST_X[headIdx0];
    const hyTop = POOL_CREST_Y[headIdx0];
    const hyBot = POOL_FOOT_Y[headIdx0];
    ctx.strokeStyle = headArr0 ? `rgba(${ARR_RGB}, 0.30)` : `rgba(${SIGNAL_RGB}, 0.28)`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(hx, hyTop);
    ctx.lineTo(hx, hyBot);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, hyTop);
    ctx.lineTo(hx, hyBot);
    ctx.stroke();
  }

=======
  // 6) Cresta con fósforo clínico equivalente al modo 2D premium: mismos
  //    anchos BLOOM/GLOW/CORE de CARDIAC_WAVE_CONFIG y paleta CLINICAL, más
  //    una 4ª pasada de núcleo blanco adicional en 3D; grosor FÍSICO por
  //    bandas de escala 1/z.
  let sMin = Infinity;
  let sMax = -Infinity;
  for (let i = 0; i < pathN; i++) {
    const sc = POOL_CREST_SCALE[i];
    if (sc < sMin) sMin = sc;
    if (sc > sMax) sMax = sc;
  }
  const sRange = sMax - sMin > 1e-6 ? sMax - sMin : 1e-6;

  let s = 0;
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

>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  // 7) Fiduciales 3D de calibre — MISMA detección clínica canónica que el modo
  //    2D (`detectPhysiologicalFiducials`, compartida por el renderer): lo
  //    compartido es la DETECCIÓN; el marcador se re-dibuja aquí como calibre
  //    3D (cresta→pie + anillo de impacto + rótulos SYS/DIA/T/DIC, que el 2D
  //    no dibuja). Anti-colisión: ≤3 por clase, ≥48px de aire CONTRA CUALQUIER
  //    rótulo ya colocado (registro compartido entre las cuatro clases), y
  //    dentro de los márgenes del plot (texto nunca partido ni pisando el eje).
  if (revealed) {
    const quality = state.props.quality ?? 0;
    const marks: FiducialMarks3D =
      fiducials ??
      // Fallback defensivo: el tipo local comparte `time` con el del renderer,
      // así la detección canónica calcula dt correctamente aunque se dibuje
      // sin fiduciales precálculados.
      detectPhysiologicalFiducials(
        coords,
        n,
        geom.midValue,
        state.amplitudeStats.range > 1 ? state.amplitudeStats.range : 1,
      );
    ctx.textAlign = 'center';
    const labelInset = 52; // aire mínimo frente al eje de amplitud y bordes
    const plotLeft = plot.x + labelInset;
    const plotRight = plot.x + plot.w - labelInset;
    // Registro ÚNICO de rótulos colocados (SYS/DIA/T/DIC comparten el mismo
    // espacio visual): un rótulo nuevo necesita ≥48px de aire con cualquier
    // otro ya dibujado, no solo con los de su propia clase.
    const usedLabelX: number[] = [];
    const canPlaceLabel = (x: number): boolean => {
      for (const ux of usedLabelX) {
        if (Math.abs(x - ux) < 48) return false;
      }
      usedLabelX.push(x);
      return true;
    };
    let sysDrawn = 0;
    let diaDrawn = 0;
    let tDrawn = 0;
    let dicDrawn = 0;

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
      const canLabel =
        sysDrawn < 3 && px >= plotLeft && px <= plotRight && canPlaceLabel(px);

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
        // Solo el marcador de morfología (SYS/ARR): el valor numérico es PPG
        // en unidades autoadaptativas — imprimirlo junto a SYS/DIA sugeriría
        // mmHg, y no lo es. La amplitud ya se lee en el eje (u.a.).
<<<<<<< HEAD
        // Halo oscuro para legibilidad premium sobre el muro.
        const sysLabel = isArr ? 'ARR' : 'SYS';
        ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.strokeText(sysLabel, px, py - 11);
        ctx.fillStyle = isArr ? CLINICAL_PALETTE.TEXT_DANGER : 'rgba(255, 255, 255, 0.92)';
        ctx.fillText(sysLabel, px, py - 11);
=======
        ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
        ctx.fillStyle = isArr ? CLINICAL_PALETTE.TEXT_DANGER : 'rgba(255, 255, 255, 0.85)';
        ctx.fillText(isArr ? 'ARR' : 'SYS', px, py - 11);
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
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
        diaDrawn < 3 && px >= plotLeft && px <= plotRight && canPlaceLabel(px);
      if (canDia) {
        // Solo el marcador DIA (sin número): el valle es morfología PPG, no
        // presión arterial — ver comentario del pico SYS.
        const below = py + 24 <= fy - 2;
<<<<<<< HEAD
        const diaY = below ? py + 24 : py - 21;
        ctx.font = `${TYPE.MICRO}px ${FONT}`;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.strokeText('DIA', px, diaY);
        ctx.fillStyle = CLINICAL_PALETTE.TEXT_SECONDARY;
        ctx.fillText('DIA', px, diaY);
=======
        ctx.font = `${TYPE.MICRO}px ${FONT}`;
        ctx.fillStyle = CLINICAL_PALETTE.TEXT_SECONDARY;
        ctx.fillText('DIA', px, below ? py + 24 : py - 21);
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
        diaDrawn++;
      }
    }

    // Onda de Reflexión / Marea (Tidal Wave - T) — MISMA detección canónica.
    // Mismos guardrails anti-colisión que SYS/DIA: ≤3, ≥48px de aire, inset.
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
        const canT =
          tDrawn < 3 && px >= plotLeft && px <= plotRight && canPlaceLabel(px);
        if (canT) {
          ctx.font = `bold ${TYPE.MICRO}px ${FONT}`;
<<<<<<< HEAD
          ctx.lineWidth = 3;
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
          ctx.strokeText('T', px, py - 7);
=======
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
          ctx.fillStyle = CLINICAL_PALETTE.SIGNAL;
          ctx.fillText('T', px, py - 7);
          tDrawn++;
        }
      }
    }

    // Muescas dícrotas (DIC) — MISMA detección canónica; ≤3, ≥48px, inset.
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
      const canDic =
        quality > 70 &&
        dicDrawn < 3 &&
        px >= plotLeft &&
        px <= plotRight &&
        canPlaceLabel(px);
      if (canDic) {
        ctx.font = `${TYPE.MICRO}px ${FONT}`;
<<<<<<< HEAD
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.strokeText('DIC', px, py - 7);
=======
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
        ctx.fillStyle = CLINICAL_PALETTE.TEXT_INFO;
        ctx.fillText('DIC', px, py - 7);
        dicDrawn++;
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

<<<<<<< HEAD
  // Cabeza en 3 capas concéntricas (bloom + glow + núcleo, como el 2D): se
  // lee a distancia de brazo y late con el pulso real.
  const headBloomR = (7 + pulse * 7) * (0.7 + 0.3 * headScale);
  ctx.beginPath();
  ctx.arc(headX, headY, headBloomR, 0, Math.PI * 2);
  ctx.fillStyle = revealed
    ? headArr ? CLINICAL_PALETTE.SIGNAL_ARR_BLOOM : CLINICAL_PALETTE.SIGNAL_BLOOM
    : 'rgba(148, 163, 184, 0.10)';
  ctx.fill();

  const headGlowR = (4 + pulse * 5) * (0.7 + 0.3 * headScale);
  ctx.beginPath();
  ctx.arc(headX, headY, headGlowR, 0, Math.PI * 2);
  ctx.fillStyle = revealed
    ? headArr ? CLINICAL_PALETTE.SIGNAL_ARR_GLOW : CLINICAL_PALETTE.SIGNAL_GLOW_PASS
    : 'rgba(148, 163, 184, 0.16)';
=======
  const headDotR = (6 + pulse * 6) * (0.7 + 0.3 * headScale);
  ctx.beginPath();
  ctx.arc(headX, headY, headDotR, 0, Math.PI * 2);
  ctx.fillStyle = revealed
    ? headArr ? CLINICAL_PALETTE.SIGNAL_ARR_DIM : CLINICAL_PALETTE.SIGNAL_DIM
    : 'rgba(148, 163, 184, 0.18)';
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  ctx.fill();

  ctx.beginPath();
  ctx.arc(headX, headY, 2.2, 0, Math.PI * 2);
  ctx.fillStyle = revealed
    ? headArr ? CLINICAL_PALETTE.SIGNAL_ARR : CLINICAL_PALETTE.SIGNAL
    : 'rgba(148, 163, 184, 0.45)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(headX, headY, 1.1, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
<<<<<<< HEAD
=======
  ctx.shadowColor = headArr ? CLINICAL_PALETTE.SIGNAL_ARR : CLINICAL_PALETTE.SIGNAL;
  ctx.shadowBlur = 0;
>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
  ctx.fill();

  ctx.restore();
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
