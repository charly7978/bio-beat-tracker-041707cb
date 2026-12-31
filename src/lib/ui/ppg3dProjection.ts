/**
 * PPG 3D PROJECTION — Capa de profundidad real para el monitor cardíaco.
 *
 * Render en CANVAS 2D PURO con proyección en perspectiva (modelo pinhole / ley 1/z).
 * Implementa dos elementos validados de visualización 3D:
 *   1) GRILLA-PISO en perspectiva (técnica "outrun/synthwave floor"): las filas de
 *      profundidad se comprimen hacia un horizonte y las columnas de tiempo convergen
 *      a un punto de fuga → profundidad real.
 *   2) ONDA como CINTA 3D EXTRUIDA (ribbon): cresta frontal honesta + cara lateral
 *      hacia el piso + cara superior con grosor en profundidad + sombra proyectada.
 *
 * CLAVE: la onda NO se recalcula. Reusa EXACTAMENTE las mismas coordenadas honestas
 * (`coords`) que produce el render 2D (mismo gate de strength, mismo mapeo de amplitud,
 * misma marcación de arritmia, mismo barrido temporal). El 3D es sólo presentación:
 * la actividad cardíaca del dedo se representa idéntica al modo 2D.
 *
 * Sin dependencias de Three.js / React-Three-Fiber (no compilan en móvil, son pesadas).
 * Sólo importa el TIPO del renderer (erased en runtime) → sin ciclos de import.
 */
import { clamp, smoothstep01 } from '@/utils/math';
import { traceMeasuredPath } from './measuredTrace';
import { WINDOW_MS, type PpgRenderState } from './ppgCanvasRenderer';
import { cachedGradient } from './gradientCache';
import { getFingerPreviewCanvas, getFingerPreviewCaptureTime, getFingerRidgeContrastCanvas, type FingerSilhouette } from './fingerSilhouetteTracker';
import { getMonotonicNow } from '@/utils/time';
import {
  WELL_VEIL,
  deriveWellGuide,
  registerPlacementGuide,
  projectWellUV,
  drawWellFingerprintGuide,
  drawWellGuideText,
  wellVeilAt,
} from './fingerPlacementOverlay';

/** Fuente monoespaciada (misma familia que el renderer 2D). */
const FONT = '"SF Mono", Consolas, "Roboto Mono", monospace';
/** Fuente proporcional para la guía de colocación: más compacta y legible en móvil. */
const GUIDE_FONT = 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif';

/** Coordenada honesta de la onda, idéntica a la que arma `drawSignal` en 2D. */
export interface WaveCoord {
  x: number;
  y: number;
  isArr: boolean;
  val: number;
}

/** Geometría 2D de la zona de onda, para recuperar amplitud normalizada y tiempo. */
export interface WaveGeom {
  waveBaseY: number;
  waveH: number;
  midValue: number;
}

/** Punto proyectado en pantalla + escala de perspectiva en esa profundidad. */
export interface ProjPoint {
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
  /** Altura en pantalla (px) del piso visible: nearY - horizonY. */
  floorSpanY: number;
  /**
   * Proyecta un punto del escenario:
   *  - u  [0..1] eje lateral/tiempo (0 = izquierda/antiguo, 1 = derecha/reciente)
   *  - d  [0..1] profundidad (0 = cerca/frente, 1 = lejos/horizonte)
   *  - h  [0..1] altura sobre el piso (0 = piso, 1 = altura máxima)
   */
  project: (u: number, d: number, h: number, out?: ProjPoint) => ProjPoint;
  scaleAt: (d: number) => number;
  /**
   * Proyecta un punto del PISO en coordenadas-mundo:
   *  - xWorld: desplazamiento lateral en px-a-distancia-cercana (0 = centro)
   *  - zWorld: profundidad real [zNear..zFar]
   * Las unidades de xWorld y de la profundidad comparten escala → celdas cuadradas.
   */
  floorPoint: (xWorld: number, zWorld: number) => ProjPoint;
}

// === Calibración de la cámara virtual ===========================================
const Z_NEAR = 1;
const Z_FAR = 5.2; // compresión de profundidad (mayor = horizonte más comprimido)
// Grilla más GRANDE: horizonte subido (más piso visible) y margen inferior menor.
const HORIZON_FRAC = 0.05; // horizonte más alto → piso (grilla) más grande
const NEAR_MARGIN_PX = 26; // sitio para el tacograma + etiquetas de tiempo del eje
const MAX_LIFT_FRAC = 0.74; // altura máx. de la onda como fracción del piso visible
// Banda de profundidad que ocupa la cinta de onda (grosor 3D real del trazo).
const WAVE_D_FRONT = 0.05;
const WAVE_D_BACK = 0.07;

// Paleta local (evita import de valores desde el renderer → sin ciclo en runtime).
const C = {
  signal: '126, 224, 180', // verde ECG (identidad de la señal)
  signalBright: '178, 240, 202',
  arr: '239, 92, 72',
  cyan: '125, 215, 240', // cian de canal secundario (SpO₂/tiempo)
  horizon: '140, 205, 225',
  gridMinor: '118, 198, 219', // retícula fría de monitor clínico
};

export function makeProjector(state: PpgRenderState): Projector {
  const { plot } = state.layout;
  const intensity = clamp(state.threeD?.intensity ?? 1, 0.6, 1.4);

  const horizonY = plot.y + plot.h * HORIZON_FRAC;
  const nearY = plot.y + plot.h - NEAR_MARGIN_PX;
  const vpX = plot.x + plot.w * 0.5;
  const floorSpanY = Math.max(40, nearY - horizonY);
  const maxLift = floorSpanY * MAX_LIFT_FRAC * intensity;

  const zAt = (d: number) => Z_NEAR + clamp(d, 0, 1) * (Z_FAR - Z_NEAR);
  const scaleAt = (d: number) => Z_NEAR / zAt(d); // 1 cerca → pequeño lejos

  const project = (u: number, d: number, h: number, out?: ProjPoint): ProjPoint => {
    const s = scaleAt(d);
    const x = vpX + (u - 0.5) * plot.w * s;
    const groundY = horizonY + floorSpanY * s; // s=1 → nearY ; s→0 → horizonY
    const y = groundY - h * maxLift * s;
    if (out) { out.x = x; out.y = y; out.scale = s; return out; }
    return { x, y, scale: s };
  };

  const floorPoint = (xWorld: number, zWorld: number): ProjPoint => {
    const s = Z_NEAR / zWorld;
    return { x: vpX + xWorld * s, y: horizonY + floorSpanY * s, scale: s };
  };

  return {
    horizonY,
    nearY,
    vpX,
    plotX: plot.x,
    plotW: plot.w,
    zNear: Z_NEAR,
    zFar: Z_FAR,
    floorSpanY,
    project,
    scaleAt,
    floorPoint,
  };
}

/**
 * Fondo opaco del escenario 3D. Va ANTES del pozo: es la superficie sobre la que
 * se recorta la imagen que llega desde el dorso del teléfono. Las líneas de la
 * grilla se pintan DESPUÉS del pozo, de modo que la yema quede SIEMPRE detrás del
 * papel milimetrado del monitor (ilusión de transmitancia, no de apilamiento).
 */
export function drawGrid3DBackdrop(ctx: CanvasRenderingContext2D, state: PpgRenderState, deployment = 1): void {
  const { plot } = state.layout;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  const floor = cachedGradient(state, `f3|${Math.round(plot.y)}|${Math.round(plot.h)}`, () => {
    const g = ctx.createLinearGradient(0, plot.y, 0, plot.y + plot.h);
    g.addColorStop(0, '#061021');
    g.addColorStop(.46, '#0a2332');
    g.addColorStop(.69, '#061724');
    g.addColorStop(1, '#02070e');
    return g;
  });
  ctx.fillStyle = floor;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  // Perspectiva aérea: una bruma fría en el horizonte aleja el fondo y el
  // piso se oscurece hacia el observador (viñeta), como en una escena real.
  const proj = makeProjector(state);
  const hazeKey = `${Math.round(proj.horizonY)}|${Math.round(proj.floorSpanY)}`;
  const haze = cachedGradient(state, `hz|${hazeKey}`, () => {
    const g = ctx.createLinearGradient(0, plot.y, 0, proj.horizonY + proj.floorSpanY * 0.42);
    g.addColorStop(0, 'rgba(110, 200, 220, 0.05)');
    g.addColorStop(0.2, 'rgba(110, 200, 220, 0.10)');
    g.addColorStop(1, 'rgba(110, 200, 220, 0)');
    return g;
  });
  ctx.fillStyle = haze;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  const side = cachedGradient(state, `sd|${Math.round(plot.x)}|${Math.round(plot.w)}`, () => {
    const g = ctx.createLinearGradient(plot.x, 0, plot.x + plot.w, 0);
    g.addColorStop(0, 'rgba(0, 0, 0, 0.34)');
    g.addColorStop(0.22, 'rgba(0, 0, 0, 0)');
    g.addColorStop(0.78, 'rgba(0, 0, 0, 0)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0.34)');
    return g;
  });
  ctx.fillStyle = side;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  // Luz del fondo y carriles del plano óptico. Todo queda debajo del vídeo.
  const cx = proj.vpX;
  const back = proj.floorPoint(0, proj.zFar).y;
  const key = [plot.x, plot.y, plot.w, plot.h].join('|');
  const glow = cachedGradient(state, 'depth|' + key, () => {
    const radius = Math.min(plot.w * .68, plot.h * .94);
    const g = ctx.createRadialGradient(cx, back, 0, cx, back, radius);
    g.addColorStop(0, 'rgba(70,217,245,.27)');
    g.addColorStop(.45, 'rgba(21,137,200,.12)');
    g.addColorStop(1, 'rgba(6,65,114,0)');
    return g;
  });
  ctx.fillStyle = glow;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  const rim = cachedGradient(state, 'rim|' + key, () => {
    const g = ctx.createLinearGradient(plot.x, 0, plot.x + plot.w, 0);
    g.addColorStop(0, 'rgba(65,190,226,0)');
    g.addColorStop(.32, 'rgba(65,190,226,.25)');
    g.addColorStop(.5, 'rgba(170,245,255,.82)');
    g.addColorStop(.68, 'rgba(65,190,226,.25)');
    g.addColorStop(1, 'rgba(65,190,226,0)');
    return g;
  });
  ctx.fillStyle = rim;
  ctx.fillRect(plot.x, back, plot.w, 1);
  ctx.globalAlpha = .09;
  ctx.fillRect(plot.x, back - 3, plot.w, 7);
  ctx.globalAlpha = 1;
  for (const sign of [-1, 1]) {
    const rail = plot.w * .495 * sign;
    const near = proj.floorPoint(rail, proj.zNear);
    const far = proj.floorPoint(rail, proj.zFar);
    // Costados de vidrio en perspectiva, sin alterar la escala de tiempo.
    const wall = cachedGradient(state, 'wall|' + sign + '|' + key, () => {
      const g = ctx.createLinearGradient(near.x, 0, far.x, 0);
      g.addColorStop(0, 'rgba(22,83,111,.14)');
      g.addColorStop(.82, 'rgba(74,184,218,.13)');
      g.addColorStop(1, 'rgba(120,220,255,.02)');
      return g;
    });
    ctx.fillStyle = wall;
    ctx.beginPath();
    ctx.moveTo(near.x, near.y);
    ctx.lineTo(far.x, far.y);
    ctx.lineTo(near.x, plot.y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(110,202,237,.16)';
    ctx.lineWidth = .8;
    ctx.beginPath();
    for (const depth of [.82, .63, .48, .36, .27]) {
      const x = cx + rail * depth;
      const y = proj.horizonY + proj.floorSpanY * depth;
      const top = plot.y + (back - plot.y) * (1 - depth);
      ctx.moveTo(x, y);
      ctx.lineTo(x, top);
      ctx.lineTo(x + sign * 7, top - 2);
    }
    ctx.stroke();
    const railLight = cachedGradient(state, 'rail|' + key, () => {
      const g = ctx.createLinearGradient(0, back, 0, near.y);
      g.addColorStop(0, 'rgba(121,238,255,.16)');
      g.addColorStop(.6, 'rgba(70,190,228,.48)');
      g.addColorStop(1, 'rgba(82,225,224,.8)');
      return g;
    });
    ctx.beginPath();
    ctx.moveTo(far.x, far.y);
    ctx.lineTo(far.x + (near.x - far.x) * deployment, back + (near.y - back) * deployment);
    ctx.strokeStyle = railLight;
    ctx.globalAlpha = .12;
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = rim;
  ctx.fillRect(plot.x, plot.y + 1, plot.w, 1);
  ctx.fillRect(plot.x, plot.y + plot.h - 2, plot.w, 1);
  ctx.strokeStyle = '#284853';
  ctx.strokeRect(plot.x + .5, plot.y + .5, plot.w - 1, plot.h - 1);
  ctx.restore();
}

/**
 * Dibuja la GRILLA-PISO en perspectiva (reemplaza `drawECGGrid` cuando 3D está activo).
 * Mantiene la semántica ECG (líneas mayores/menores) pero con profundidad real.
 * Se pinta DESPUÉS de `drawPreviewWell3D`: sus trazos semitransparentes cruzan la
 * yema y la hacen leer como proyectada desde el dorso del teléfono, DETRÁS del
 * monitor. La onda se pinta después, por encima de grilla y pozo.
 */
export function drawGrid3DLines(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const proj = makeProjector(state);
  const { plot } = state.layout;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();

  // Línea de horizonte (tenue, marca el punto de fuga).
  ctx.strokeStyle = `rgba(${C.gridMinor}, 0.08)`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plot.x, proj.horizonY);
  ctx.lineTo(plot.x + plot.w, proj.horizonY);
  ctx.stroke();

  // === GRILLA CUADRADA en perspectiva (baldosas) — celdas GRANDES =============
  // Celda en unidades-mundo (= px en el borde cercano), MISMA medida en ancho (X)
  // y en profundidad (Z) → celdas cuadradas que se escorzan hacia el horizonte.
  // Menos columnas = celdas más grandes. Líneas mayores cada 5 (estilo papel ECG).
  const TARGET_COLS = 11;
  const cellPx = proj.plotW / TARGET_COLS;
  const halfCols = Math.ceil(TARGET_COLS / 2);
  const halfX = halfCols * cellPx;
  const dZ = cellPx / proj.floorSpanY; // paso de profundidad = ancho de celda → cuadrada

  // Filas (Z constante): cuadradas cerca, agrupándose al horizonte. Se cortan cuando
  // dos filas quedan a < 2 px (evita el moiré en la lejanía).
  let rowIdx = 0;
  let prevRowY = Number.POSITIVE_INFINITY;
  for (let z = proj.zNear; z <= proj.zFar + 1e-6; z += dZ, rowIdx++) {
    const a = proj.floorPoint(-halfX, z);
    if (prevRowY - a.y < 2) break;
    const b = proj.floorPoint(halfX, z);
    const isMajor = rowIdx % 5 === 0;
    const fade = 0.3 + 0.7 * a.scale;
    const alpha = (isMajor ? 0.56 : 0.27) * fade;
    ctx.strokeStyle = `rgba(${C.gridMinor}, ${alpha.toFixed(3)})`;
    ctx.lineWidth = isMajor ? 1.2 : 0.7;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    prevRowY = a.y;
  }

  // Columnas (X constante): separadas cellPx en mundo → convergen al punto de fuga.
  for (let k = -halfCols; k <= halfCols; k++) {
    const xw = k * cellPx;
    const near = proj.floorPoint(xw, proj.zNear);
    const far = proj.floorPoint(xw, proj.zFar);
    const isMajor = k % 5 === 0;
    const colKey = `${isMajor ? 1 : 0}|${near.x.toFixed(1)}|${near.y.toFixed(1)}|${far.x.toFixed(1)}|${far.y.toFixed(1)}`;
    const g = cachedGradient(state, `gc|${colKey}`, () => {
      const grad = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
      grad.addColorStop(0, `rgba(${C.gridMinor}, ${isMajor ? 0.48 : 0.25})`);
      grad.addColorStop(1, `rgba(${C.gridMinor}, 0.05)`);
      return grad;
    });
    ctx.strokeStyle = g;
    ctx.lineWidth = isMajor ? 1.1 : 0.65;
    ctx.beginPath();
    ctx.moveTo(near.x, near.y);
    ctx.lineTo(far.x, far.y);
    ctx.stroke();
  }

  // Borde frontal (baseline cero, resaltado).
  const fl = proj.floorPoint(-halfX, proj.zNear);
  const fr = proj.floorPoint(halfX, proj.zNear);
  ctx.strokeStyle = `rgba(${C.signal}, 0.55)`;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(fl.x, fl.y);
  ctx.lineTo(fr.x, fr.y);
  ctx.stroke();

  // Referencias numéricas de los ejes (amplitud + tiempo).
  drawGridReferences3D(ctx, proj, plot, state, state.amplitudeStats, state.windowMs ?? WINDOW_MS);

  ctx.restore();
}

/**
 * Referencias de los ejes, ancladas a la geometría de la onda:
 *  - Amplitud: regla vertical en el borde izquierdo de la cinta (misma
 *    profundidad), para que cada marca coincida con la altura real del trazo.
 *  - Tiempo: una guía por segundo recorre el piso desde el borde cercano hasta
 *    la base de la cinta y une cada etiqueta con su instante en la onda.
 */
function drawGridReferences3D(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  plot: { x: number; y: number; w: number; h: number },
  state: PpgRenderState,
  stats: { min: number; max: number; range: number },
  windowMs: number,
): void {
  const range = stats.range > 1 ? stats.range : 1;

  const foot = proj.project(0, WAVE_D_FRONT, 0);
  const top = proj.project(0, WAVE_D_FRONT, 1);
  ctx.strokeStyle = 'rgba(198, 230, 240, 0.34)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(foot.x, foot.y);
  ctx.lineTo(top.x, top.y);
  ctx.stroke();
  ctx.font = `600 10px ${FONT}`;
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const h = 1 - i / 4;
    const val = stats.max - (i / 4) * range;
    const p = proj.project(0, WAVE_D_FRONT, h);
    ctx.beginPath();
    ctx.moveTo(p.x - 4, p.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.fillStyle = 'rgba(198, 230, 240, 0.86)';
    ctx.fillText(val.toFixed(0), Math.max(plot.x + 26, p.x - 7), p.y + 3.5);
  }

  const seconds = Math.floor(windowMs / 1000);
  const step = plot.w * 1000 / windowMs < 46 ? 2 : 1;
  for (let sBack = 0; sBack <= seconds; sBack += step) {
    const u = 1 - (sBack * 1000) / windowMs;
    const near = proj.project(u, 0, 0);
    const base = proj.project(u, WAVE_D_FRONT, 0);
    const far = proj.project(u, 1, 0);
    const guideKey = `${near.x.toFixed(1)}|${near.y.toFixed(1)}|${far.x.toFixed(1)}|${far.y.toFixed(1)}`;
    const guide = cachedGradient(state, `gg|${guideKey}`, () => {
      const g = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
      g.addColorStop(0, 'rgba(140, 220, 240, 0.62)');
      g.addColorStop(Math.min(0.5, WAVE_D_FRONT * 2.4), 'rgba(140, 220, 240, 0.30)');
      g.addColorStop(1, 'rgba(140, 220, 240, 0)');
      return g;
    });
    ctx.strokeStyle = guide;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(near.x, near.y);
    ctx.lineTo(far.x, far.y);
    ctx.stroke();
    ctx.fillStyle = 'rgba(190, 235, 245, 0.85)';
    ctx.beginPath();
    ctx.arc(base.x, base.y, 1.6, 0, Math.PI * 2);
    ctx.fill();
    const last = sBack + step > seconds;
    ctx.fillStyle = 'rgba(198, 230, 240, 0.86)';
    ctx.textAlign = sBack === 0 ? 'right' : last && near.x - plot.x < 22 ? 'left' : 'center';
    const lx = sBack === 0 ? Math.min(near.x, plot.x + plot.w) - 6 : ctx.textAlign === 'left' ? near.x + 6 : near.x;
    ctx.fillText(sBack === 0 ? '0 s' : `−${sBack} s`, lx, proj.nearY + 15);
  }
}

/**
 * Dibuja la ONDA como cinta 3D extruida sobre el piso en perspectiva.
 * Consume las MISMAS `coords` honestas del render 2D — la forma, la amplitud y el
 * tiempo son idénticos; sólo cambia la proyección.
 */
// Pools de puntos proyectados: la cinta se rasteriza por frame y por tramo;
// reutilizar los objetos evita ~4n allocaciones por llamada (presión de GC).
// El consumo es síncrono dentro de la función, así que la reutilización es segura.
const RIBBON_POOL_PF: ProjPoint[] = [];
const RIBBON_POOL_PB: ProjPoint[] = [];
const RIBBON_POOL_PFLOOR: ProjPoint[] = [];
const RIBBON_POOL_MIRROR: ProjPoint[] = [];

function ensureProjPool(pool: ProjPoint[], n: number): void {
  for (let i = pool.length; i < n; i++) pool.push({ x: 0, y: 0, scale: 1 });
}

export function drawWaveRibbon3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  coords: WaveCoord[],
  geom: WaveGeom,
  drawHead = true,
  from = 0,
  to = coords.length,
): void {
  const n = to - from;
  if (n < 2 || geom.waveH <= 0) return;
  const proj = makeProjector(state);
  const { plot } = state.layout;
  const revealed = state.traceRevealed;
  const at = (i: number): WaveCoord => coords[from + i];

  // Amplitud normalizada honesta [0..1] desde la coord 2D (idéntica a la del 2D).
  const hOf = (c: WaveCoord) => clamp((geom.waveBaseY - c.y) / geom.waveH, 0, 1);
  const uOf = (c: WaveCoord) => clamp((c.x - plot.x) / plot.w, 0, 1);

  ensureProjPool(RIBBON_POOL_PF, n);
  ensureProjPool(RIBBON_POOL_PB, n);
  ensureProjPool(RIBBON_POOL_PFLOOR, n);
  const Pf = RIBBON_POOL_PF; // cresta frontal (la onda honesta)
  const Pb = RIBBON_POOL_PB; // cresta trasera (grosor de la cinta)
  const Pfloor = RIBBON_POOL_PFLOOR; // huella en el piso (sombra)
  for (let i = 0; i < n; i++) {
    const c = at(i);
    const u = uOf(c);
    const h = hOf(c);
    proj.project(u, WAVE_D_FRONT, h, Pf[i]);
    proj.project(u, WAVE_D_BACK, h, Pb[i]);
    proj.project(u, WAVE_D_FRONT, 0, Pfloor[i]);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 1) Reflejo en el piso pulido: la MISMA cresta medida, espejada y atenuada.
  //    Ancla la cinta a la superficie y da profundidad sin inventar muestras.
  if (revealed) {
    ensureProjPool(RIBBON_POOL_MIRROR, n);
    const mirror = RIBBON_POOL_MIRROR;
    for (let i = 0; i < n; i++) {
      const c = at(i);
      proj.project(uOf(c), WAVE_D_FRONT, -hOf(c) * 0.24, mirror[i]);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, Math.max(0, proj.nearY - plot.y));
    ctx.clip();
    const sheen = cachedGradient(state, `sn|${Math.round(Pfloor[0].y)}|${Math.round(proj.nearY)}`, () => {
      const g = ctx.createLinearGradient(0, Pfloor[0].y, 0, proj.nearY);
      g.addColorStop(0, `rgba(${C.signal}, 0.16)`);
      g.addColorStop(1, `rgba(${C.signal}, 0)`);
      return g;
    });
    ctx.beginPath();
    ctx.moveTo(Pfloor[0].x, Pfloor[0].y);
    ctx.lineTo(mirror[0].x, mirror[0].y);
    traceMeasuredPath(ctx, mirror, 0, n - 1);
    ctx.lineTo(Pfloor[n - 1].x, Pfloor[n - 1].y);
    ctx.closePath();
    ctx.fillStyle = sheen;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(mirror[0].x, mirror[0].y);
    traceMeasuredPath(ctx, mirror, 0, n - 1);
    ctx.strokeStyle = `rgba(${C.signal}, 0.16)`;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    // Línea de apoyo de la cinta sobre el piso (rojo en tramos de arritmia).
    let s = 0;
    while (s < n - 1) {
      const isArr = at(s).isArr;
      let e = s;
      while (e < n - 1 && at(e).isArr === isArr) e++;
      ctx.beginPath();
      ctx.moveTo(Pfloor[s].x, Pfloor[s].y);
      ctx.lineTo(Pfloor[e].x, Pfloor[e].y);
      ctx.strokeStyle = `rgba(${isArr ? C.arr : C.signal}, ${isArr ? 0.55 : 0.34})`;
      ctx.lineWidth = isArr ? 2 : 1.2;
      ctx.stroke();
      s = e;
    }
  }

  // 1b) Rayos rojos de arritmia desde el piso hacia la fuga (punto de fuga vpX, horizonY).
  if (revealed) {
    for (let i = 0; i < n; i++) {
      if (!at(i).isArr) continue;
      const p = Pfloor[i];
      const dx = proj.vpX - p.x;
      const dy = proj.horizonY - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) continue;
      const nx = dx / dist, ny = dy / dist;
      const fade = Math.min(1, (p.y - proj.horizonY) / (proj.nearY - proj.horizonY));
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + nx * dist, p.y + ny * dist);
      ctx.strokeStyle = `rgba(${C.arr}, ${(0.08 + 0.12 * fade).toFixed(3)})`;
      ctx.lineWidth = 1.5 + 1.5 * fade;
      ctx.stroke();
    }
  }

  // 2) Cara superior de la cinta (entre cresta frontal y trasera) → grosor 3D.
  if (revealed) {
    ctx.beginPath();
    ctx.moveTo(Pf[0].x, Pf[0].y);
    traceMeasuredPath(ctx, Pf, 0, n - 1);
    ctx.lineTo(Pb[n - 1].x, Pb[n - 1].y);
    traceMeasuredPath(ctx, Pb, 0, n - 1, true);
    ctx.closePath();
    ctx.fillStyle = `rgba(${C.signalBright}, 0.08)`;
    ctx.fill();
  }

  // 3) Cara frontal (pared vertical de la cresta al piso) con degradado.
  const wallKey = `${revealed ? 1 : 0}|${Math.round(proj.horizonY)}|${Math.round(proj.nearY)}`;
  const wallGrad = cachedGradient(state, `wg|${wallKey}`, () => {
    const g = ctx.createLinearGradient(0, proj.horizonY, 0, proj.nearY);
    g.addColorStop(0, `rgba(${C.signal}, ${revealed ? 0.26 : 0.08})`);
    g.addColorStop(0.6, `rgba(${C.signal}, ${revealed ? 0.09 : 0.04})`);
    g.addColorStop(1, `rgba(${C.signal}, 0.02)`);
    return g;
  });
  ctx.beginPath();
  ctx.moveTo(Pfloor[0].x, Pfloor[0].y);
  ctx.lineTo(Pf[0].x, Pf[0].y);
  traceMeasuredPath(ctx, Pf, 0, n - 1);
  for (let i = n - 1; i >= 0; i--) ctx.lineTo(Pfloor[i].x, Pfloor[i].y);
  ctx.closePath();
  ctx.fillStyle = wallGrad;
  ctx.fill();

  // 3b) Sobre-pintado rojo translúcido en segmentos de arritmia.
  let s = 0;
  while (s < n) {
    if (!at(s).isArr) { s++; continue; }
    let e = s;
    while (e < n && at(e).isArr) e++;
    ctx.beginPath();
    ctx.moveTo(Pfloor[s].x, Pfloor[s].y);
    ctx.lineTo(Pf[s].x, Pf[s].y);
    traceMeasuredPath(ctx, Pf, s, e - 1);
    for (let i = e - 1; i >= s; i--) ctx.lineTo(Pfloor[i].x, Pfloor[i].y);
    ctx.closePath();
    ctx.fillStyle = `rgba(${C.arr}, 0.50)`;
    ctx.fill();
    s = e;
  }

  // 4) Cresta trasera (tenue, da volumen).
  if (revealed) {
    ctx.beginPath();
    ctx.moveTo(Pb[0].x, Pb[0].y);
    traceMeasuredPath(ctx, Pb, 0, n - 1);
    ctx.strokeStyle = `rgba(${C.signal}, 0.16)`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 5) Cresta frontal: la onda honesta. Segmentada por arritmia, con contraste
  //    CONSCIENTE DEL POZO. Tres trazos sobre la MISMA trayectoria medida: un
  //    subtrazo oscuro que la separa del vídeo cálido y de la grilla (más fuerte
  //    cuanto más ocupa el pozo), un halo de capa ancha y el núcleo nítido.
  //    MDN desaconseja `shadowBlur` en el bucle: aquí se logra con trazos.
  const occlusion = clamp(state.wellPresence ?? 0, 0, 1);
  const drawCrestSeg = (from: number, to: number, arr: boolean) => {
    ctx.beginPath();
    ctx.moveTo(Pf[from].x, Pf[from].y);
    traceMeasuredPath(ctx, Pf, from, to);
    if (revealed) {
      // Subtrazo SUTIL: sólo separa del vídeo, no engorda la onda. Un contorno
      // oscuro grueso era lo que hacía la cresta rígida y "robótica".
      ctx.strokeStyle = `rgba(3, 5, 4, ${(0.10 + 0.26 * occlusion).toFixed(3)})`;
      ctx.lineWidth = 1.6 + 1.4 * occlusion;
      ctx.stroke();
      // Halo P1 con persistencia exponencial hacia la cola derecha→izquierda (sin shadowBlur).
      const phosphorFade = cachedGradient(
        state,
        `p1|${arr ? 'a' : 's'}|${Math.round(plot.x)}|${Math.round(plot.w)}`,
        () => {
          const g = ctx.createLinearGradient(plot.x, 0, plot.x + plot.w, 0);
          const rgb = arr ? C.arr : C.signal;
          g.addColorStop(0, `rgba(${rgb}, 0.05)`);
          g.addColorStop(0.55, `rgba(${rgb}, 0.18)`);
          g.addColorStop(0.86, `rgba(${rgb}, 0.34)`);
          g.addColorStop(1, `rgba(${rgb}, 0.48)`);
          return g;
        },
      );
      ctx.strokeStyle = arr ? `rgba(${C.arr}, 0.11)` : `rgba(${C.signal}, 0.10)`;
      ctx.lineWidth = 7.2;
      ctx.stroke();
      ctx.strokeStyle = phosphorFade;
      ctx.lineWidth = 4.6;
      ctx.stroke();
      // Núcleo nítido exacto (sin shadowBlur en el bucle para máxima fluidez en Android).
      ctx.strokeStyle = arr ? `rgba(${C.arr}, 0.95)` : `rgb(${C.signalBright})`;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  };
  s = 0;
  while (s < n - 1) {
    const arr = at(s).isArr;
    let e = s;
    while (e < n - 1 && at(e).isArr === arr) e++;
    drawCrestSeg(s, e, arr);
    s = e;
  }

  // 6) Marcadores fiduciales con VALORES en tiempo real: picos máximos (SYS),
  //    valles mínimos (DIA), muesca dícrota (DIC) y etiquetas de arritmia (ARR).
  if (revealed && state.showAnnotations !== false) {
    const quality = state.props.quality ?? 0;
    ctx.textAlign = 'center';
    const LABEL_GAP = 30;
    let lastSysX = -Infinity, lastDiaX = -Infinity;
    let notchOpen = false;
    for (let i = 2; i < n - 2; i++) {
      const v = at(i).val;
      const isArr = at(i).isArr;
      const prev = at(i - 1).val;
      const next = at(i + 1).val;
      const prev2 = at(i - 2).val;
      const next2 = at(i + 2).val;
      const p = Pf[i];

      // Pico sistólico (máximo local) → halo por capas + punto + etiqueta SYS/ARR (sin shadowBlur).
      if (v > prev && v > next && v > prev2 && v > next2 && v > geom.midValue) {
        const r = 2.6 + p.scale * 1.6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 3.2, 0, Math.PI * 2);
        ctx.fillStyle = isArr ? `rgba(${C.arr}, 0.24)` : `rgba(${C.cyan}, 0.20)`;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isArr ? `rgb(${C.arr})` : '#ffffff';
        ctx.fill();
        notchOpen = true;
        if (p.x - lastSysX >= LABEL_GAP) {
          lastSysX = p.x;
          ctx.font = `bold 9px ${FONT}`;
          ctx.fillStyle = isArr ? `rgb(${C.arr})` : `rgb(${C.cyan})`;
          ctx.fillText(v.toFixed(1), p.x, p.y - 11);
          ctx.font = `8px ${FONT}`;
          ctx.fillStyle = isArr ? '#fecaca' : 'rgba(255, 255, 255, 0.75)';
          ctx.fillText(isArr ? 'ARR' : 'SYS', p.x, p.y - 22);
        }
        if (isArr) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 4, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${C.arr}, 0.65)`;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }

      // Valle diastólico (mínimo local) → anillo + valor + etiqueta DIA.
      if (v < prev && v < next && v < prev2 && v < next2 && v < geom.midValue) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        notchOpen = false;
        if (p.x - lastDiaX >= LABEL_GAP) {
          lastDiaX = p.x;
          ctx.font = `bold 9px ${FONT}`;
          ctx.fillStyle = '#a8b4c4';
          ctx.fillText(v.toFixed(1), p.x, p.y + 15);
          ctx.font = `8px ${FONT}`;
          ctx.fillText('DIA', p.x, p.y + 25);
        }
      }

      // Muesca dícrota (DIC) → punto + etiqueta si la calidad es alta.
      const d1Curr = v - prev;
      const d1Next = next - v;
      if (notchOpen && d1Curr < 0 && d1Next > d1Curr && d1Next < 0 && v > geom.midValue) {
        notchOpen = false;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${C.signal}, 0.6)`;
        ctx.fill();
        if (quality > 70) {
          ctx.font = `8px ${FONT}`;
          ctx.fillStyle = `rgba(${C.signal}, 0.85)`;
          ctx.textAlign = 'left';
          ctx.fillText('DIC', p.x + 6, p.y + 3);
          ctx.textAlign = 'center';
        }
      }
    }
  }

  // 7) Halo pulsátil en la punta conductora (cresta más reciente).
  if (drawHead) {
    const head = Pf[n - 1];
    const headArr = at(n - 1).isArr;
    const pulse = state.reducedMotion ? 0.04 : Math.max(state.sweepPulse, 0.04);
    ctx.beginPath();
    ctx.arc(head.x, head.y, (6 + pulse * 8) * (0.7 + 0.3 * head.scale), 0, Math.PI * 2);
    ctx.fillStyle = revealed
      ? headArr ? `rgba(${C.arr}, 0.3)` : `rgba(${C.cyan}, 0.3)`
      : 'rgba(148, 163, 184, 0.18)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(head.x, head.y, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Fase de la retroiluminación del DORSO. `lead` llega a 1 antes de que la
 * silueta se despliegue: la luz atraviesa el teléfono primero y el tejido
 * emerge después. `centerFrac` desplaza el foco en profundidad —del borde lejano
 * (dorso) al centro de la yema (pantalla)— dando un parallax 1/z suave sin
 * modificar la homografía anclada de la grilla.
 */
export function backlightDepth(expansion: number): { lead: number; centerFrac: number } {
  const lead = smoothstep01(Math.min(1, expansion / 0.62));
  return { lead, centerFrac: 0.74 - 0.34 * lead };
}

// Geometría compartida del plano: la guía proyectiva sigue utilizando este
// contrato. `computeCapturePreviewLayout` es sólo la tarjeta del estado "sin
// imagen" / fallback; el visor operativo es el pozo 3D de `drawPreviewWell3D`.

const PREVIEW_D_FAR = 0.95;          // borde lejano (anclado, junto al horizonte)
const PREVIEW_D_NEAR_OPEN = 0.14;    // borde cercano con colocación óptima (amplio y detrás de la onda)
const PREVIEW_D_NEAR_CLOSED = 0.60;  // borde cercano sin contacto (plegada, más al fondo)
const PREVIEW_HALF_W_OPEN = 0.68;    // semiancho vs plot.w con colocación óptima
const PREVIEW_HALF_W_CLOSED = 0.12;  // semiancho vs plot.w sin contacto
// Ventana ampliada mientras se coloca el dedo: llega casi al borde del observador.
const PREVIEW_D_NEAR_STAGE = 0.012;
const PREVIEW_STAGE_NEAR_FILL = 0.485; // semiancho en pantalla del borde cercano vs plot.w
/** Cuatro esquinas de la ventana proyectadas sobre el piso en perspectiva. */
export interface FloorPreviewQuad {
  nearLeft: ProjPoint;
  nearRight: ProjPoint;
  farLeft: ProjPoint;
  farRight: ProjPoint;
  /** Semiancho en unidades-mundo (px en el borde cercano de la grilla). */
  halfW: number;
  /** Profundidades mundo del borde cercano y lejano. */
  zn: number;
  zf: number;
}

/** Geometría de la ventana acostada + muestreo proyectivo del video. */
export interface FloorPreviewGeometry {
  proj: Projector;
  quad: FloorPreviewQuad;
  farY: number;
  nearY: number;
  /** v [0..1] del recorte del video para una fila de pantalla (0=arriba/lejos). */
  sourceVAt: (screenY: number) => number;
}

/**
 * Proyecta la ventana acostada para un grado de apertura `size` [0..1].
 *
 * Invariantes (verificados en tests):
 *  - El borde LEJANO no se mueve: la ventana queda anclada a la misma fila de
 *    la grilla y sólo crece hacia el observador.
 *  - Las esquinas forman un trapecio con el borde cercano más ancho que el
 *    lejano (keystone real de un plano horizontal).
 *  - `sourceVAt` es monótona: fila superior del video ? borde lejano, fila
 *    inferior ? borde cercano.
 */
export function computeFloorPreviewGeometry(
  state: PpgRenderState,
  size: number,
  stage = 0,
): FloorPreviewGeometry {
  const proj = makeProjector(state);
  const { plot } = state.layout;
  const open = clamp(size, 0, 1);
  const staged = clamp(stage, 0, 1);
  const dOpen = PREVIEW_D_NEAR_CLOSED + (PREVIEW_D_NEAR_OPEN - PREVIEW_D_NEAR_CLOSED) * open;
  const dNear = dOpen + (PREVIEW_D_NEAR_STAGE - dOpen) * staged;
  const zRange = proj.zFar - proj.zNear;
  const zn = proj.zNear + dNear * zRange;
  const zf = proj.zNear + PREVIEW_D_FAR * zRange;
  const halfOpen = PREVIEW_HALF_W_CLOSED + (PREVIEW_HALF_W_OPEN - PREVIEW_HALF_W_CLOSED) * open;
  // Ampliada, el borde cercano ocupa casi todo el ancho sin salir del monitor.
  const halfStage = PREVIEW_STAGE_NEAR_FILL / proj.scaleAt(PREVIEW_D_NEAR_STAGE);
  const halfFrac = halfOpen + (halfStage - halfOpen) * staged;
  const halfW = plot.w * halfFrac;
  const quad: FloorPreviewQuad = {
    nearLeft: proj.floorPoint(-halfW, zn),
    nearRight: proj.floorPoint(halfW, zn),
    farLeft: proj.floorPoint(-halfW, zf),
    farRight: proj.floorPoint(halfW, zf),
    halfW,
    zn,
    zf,
  };
  const farY = quad.farLeft.y;
  const nearY = quad.nearLeft.y;
  const depthSpan = Math.max(1e-6, zf - zn);
  const sourceVAt = (screenY: number): number => {
    const dy = Math.max(0.5, screenY - proj.horizonY);
    const z = (proj.zNear * proj.floorSpanY) / dy;
    return 1 - clamp((z - zn) / depthSpan, 0, 1);
  };
  return { proj, quad, farY, nearY, sourceVAt };
}

export interface CapturePreviewRect { x: number; y: number; w: number; h: number; }
export interface CapturePreviewLayout {
  card: CapturePreviewRect;
  video: CapturePreviewRect;
  text: CapturePreviewRect;
  compact: boolean;
  /** True cuando el visor ocupa un carril ancho (vertical) y se dibuja en fila. */
  horizontal: boolean;
}

/**
 * Geometría del visor de captura.
 *
 * Se adapta al espacio que le dio `computeMonitorLayout`:
 *  - `captureLane` (vertical): carril ancho → disposición horizontal, compacta.
 *  - `capturePreview` (horizontal): columna estrecha → disposición vertical.
 *  - Sin reserva (fallback): se mantiene dentro del plot.
 *
 * `dock` [0..1] desliza y encoge la tarjeta dentro del carril (0 = izquierda,
 * 1 = derecha) para que la guía se aparte a medida que la colocación mejora.
 */
export function computeCapturePreviewLayout(
  state: PpgRenderState,
  options: { dock?: number } = {},
): CapturePreviewLayout {
  const { plot, captureLane, capturePreview, width } = state.layout;
  const host = captureLane ?? capturePreview ?? plot;
  const dock = clamp(options.dock ?? 0.5, 0, 1);
  const horizontal = host.w / Math.max(1, host.h) >= 2;

  if (horizontal) {
    const pad = 6;
    const maxW = Math.max(0, host.w - pad * 2);
    const w = maxW * (1 - 0.34 * dock);
    const h = Math.max(0, host.h - pad * 2);
    const x = host.x + pad + (maxW - w) * dock;
    const y = host.y + pad;
    const compact = h < 64;
    const videoSize = Math.max(22, Math.min(h - 6, compact ? 34 : 46));
    const video = { x: x + 8, y: y + (h - videoSize) / 2, w: videoSize, h: videoSize };
    const textX = video.x + video.w + 10;
    return {
      card: { x, y, w, h },
      video,
      text: { x: textX, y: y + 4, w: Math.max(30, x + w - textX - 8), h: h - 8 },
      compact,
      horizontal,
    };
  }

  const dedicated = capturePreview === host && width >= 1024 && state.layout.height >= 600;
  const compact = !dedicated && (width < 760 || host.h < 260);
  const w = Math.min(compact ? 190 : 260, Math.max(0, host.w - (dedicated ? 0 : 16)));
  const h = Math.min(compact ? 136 : 170, Math.max(0, host.h - (dedicated ? 0 : 16)));
  const x = dedicated ? host.x : host.x + host.w - w - 8;
  const y = dedicated ? host.y : compact ? host.y + host.h - h - 8 : host.y + 12;
  const videoW = compact ? 66 : 100;
  const videoH = compact ? 50 : 75;
  return {
    card: { x, y, w, h },
    video: { x: x + 10, y: y + 30, w: videoW, h: videoH },
    text: { x: x + videoW + 19, y: y + 30, w: w - videoW - 29, h: videoH },
    compact,
    horizontal,
  };
}

/** Mapea el ROI observado sobre el vídeo completo; no se inventa una diana. */
export function mapCapturePreviewRoi(
  roi: { x: number; y: number; width: number; height: number } | undefined,
  frame: { width: number; height: number } | undefined,
  video: CapturePreviewRect,
): CapturePreviewRect | null {
  if (!roi || !frame || ![roi.x, roi.y, roi.width, roi.height, frame.width, frame.height].every(Number.isFinite)
    || frame.width <= 0 || frame.height <= 0 || roi.width <= 0 || roi.height <= 0) return null;
  const left = clamp(roi.x / frame.width, 0, 1);
  const top = clamp(roi.y / frame.height, 0, 1);
  const right = clamp((roi.x + roi.width) / frame.width, 0, 1);
  const bottom = clamp((roi.y + roi.height) / frame.height, 0, 1);
  if (right <= left || bottom <= top) return null;
  return { x: video.x + left * video.w, y: video.y + top * video.h,
    w: (right - left) * video.w, h: (bottom - top) * video.h };
}

/** Animación opcional del visor (opacidad y apertura suavizadas por el componente). */
export interface PreviewWellAnim {
  /** Opacidad de entrada [0..1]. */
  alpha?: number;
  /** Expansión 3D hacia el observador y despliegue anatómico del dedo [0..1]. */
  expansion?: number;
  /** Mezcla del perfil: 0 = anatómico, 1 = silueta MEDIDA de la cámara. */
  morph?: number;
  /** Silueta real del cuadro (undefined si aún no hay vídeo o no es fiable). */
  silhouette?: FingerSilhouette | null;
  /** Identidad de captura compartida por cámara, máscara y worker. */
  placementRegistration?: { captureTimestamp: number | null; evidenceTimestamp: number | null };
  /** Envolvente del mismo pico real para la escala y el brillo [0..1]. */
  beatPulse?: number;
  /** Ampliación de colocación [0..1]: la ventana ocupa el monitor mientras se apoya el dedo. */
  stage?: number;
  /** Onda de seguimiento del ritmo medido: avance y opacidad [0..1]. */
  ripple?: number;
  rippleAlpha?: number;
}

/**
 * Anchura transversal relativa normalizada de una yema de dedo humano u ∈ [-halfW..+halfW].
 * v ∈ [0..1]: 0 = ápice distal/yema apical, 1 = pliegue interfalángico proximal.
 * Perfil ergonómico biomecánico:
 *  - Cúpula apical semiparabólica convexa en v ∈ [0..0.28].
 *  - Pulpejo táctil (máxima anchura de la yema / huella) en v ∈ [0.28..0.62].
 *  - Fuste digital con cintura suave hacia la articulación en v ∈ [0.62..1.0].
 */
export function fingerAnatomicalHalfWidth(v: number): number {
  const cv = clamp(v, 0, 1);
  if (cv < 0.28) {
    const t = cv / 0.28;
    return Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t))) * 0.46;
  }
  if (cv < 0.62) {
    const t = (cv - 0.28) / 0.34;
    return 0.46 + 0.04 * Math.sin(t * Math.PI) - 0.02 * t;
  }
  const t = (cv - 0.62) / 0.38;
  return 0.44 - 0.035 * (1 - Math.cos(t * Math.PI * 0.5));
}

/**
 * Perfil de la silueta del dedo en coordenadas del ENCUADRE del vídeo.
 *
 * `leftAt(v)` / `rightAt(v)` devuelven la coordenada horizontal `u` [0..1] del
 * borde del tejido a la profundidad `v` [0..1] (0 = borde superior del cuadro,
 * 1 = inferior). `vTop`/`vBottom` acotan la extensión vertical real del dedo.
 *
 * El perfil anatómico es la reserva sin cámara; el perfil medido sustituye a la
 * forma genérica por el contorno real del dedo observado.
 */
export interface FingerProfile {
  readonly vTop: number;
  readonly vBottom: number;
  readonly leftAt: (v: number) => number;
  readonly rightAt: (v: number) => number;
  /** Clave estable para la caché Path2D cuando el perfil ya está estabilizado. */
  readonly cacheKey?: string;
}

/** Perfil anatómico canónico (una sola instancia; no depende del reloj). */
const ANATOMICAL_PROFILE: FingerProfile = {
  vTop: 0,
  vBottom: 1,
  leftAt: (v) => 0.5 - fingerAnatomicalHalfWidth(v),
  rightAt: (v) => 0.5 + fingerAnatomicalHalfWidth(v),
  cacheKey: 'anatomical',
};

export function anatomicalFingerProfile(): FingerProfile {
  return ANATOMICAL_PROFILE;
}

/** Perfil derivado de la silueta MEDIDA del cuadro de la cámara. */
export function silhouetteFingerProfile(sil: FingerSilhouette): FingerProfile {
  const n = Math.max(2, sil.size);
  const denom = n - 1;
  const sample = (arr: Float32Array, v: number): number => {
    const t = clamp(v, 0, 1) * denom;
    const i = Math.floor(t);
    const f = t - i;
    const j = i + 1 < n ? i + 1 : i;
    return arr[i] * (1 - f) + arr[j] * f;
  };
  const vTop = clamp(sil.vTop, 0, 1);
  const vBottom = clamp(sil.vBottom, vTop, 1);
  return {
    vTop,
    vBottom,
    leftAt: (v) => sample(sil.left, v),
    rightAt: (v) => sample(sil.right, v),
    cacheKey: `measured:${sil.revision}`,
  };
}

/** Anchura mínima de fila (u) para contar como tejido en el centroide. */
const SILHOUETTE_CENTROID_MIN_WIDTH = 0.004;

/**
 * Centroide del contorno MEDIDO en coordenadas de cuadro (u/v ∈ [0,1]),
 * ponderado por anchura de fila — la misma magnitud que el centroide de
 * tejido de `placementEvidence`, pero derivada del `<video>` en vivo: misma
 * fuente y misma latencia que el contorno dibujado, así el fantasma de la
 * guía nunca queda desfasado respecto al dedo visible.
 *
 * `null` cuando la silueta no es fiable; el llamador debe conservar la
 * evidencia del procesador como respaldo.
 */
export function silhouetteCentroid(
  sil: FingerSilhouette | null,
): { u: number; v: number } | null {
  if (!sil || sil.size < 2) return null;
  const reliable = (sil.exact && sil.confidence >= 0.3) || sil.retained === true;
  if (!reliable) return null;
  const n = sil.size;
  const denom = n - 1;
  let sumU = 0;
  let sumV = 0;
  let sumW = 0;
  for (let i = 0; i < n; i++) {
    const w = sil.right[i] - sil.left[i];
    if (!(w > SILHOUETTE_CENTROID_MIN_WIDTH)) continue;
    const cu = (sil.left[i] + sil.right[i]) * 0.5;
    sumU += cu * w;
    sumV += (i / denom) * w;
    sumW += w;
  }
  if (sumW <= 0) return null;
  return { u: sumU / sumW, v: sumV / sumW };
}

/**
 * Mezcla dos perfiles (0 = anatómico, 1 = medido). La transición es continua en
 * `vTop`/`vBottom` y en los bordes, así el dedo MÓRFIA sin saltos al aparecer.
 */
export function blendFingerProfiles(
  a: FingerProfile,
  b: FingerProfile,
  t: number,
): FingerProfile {
  const m = clamp(t, 0, 1);
  if (m <= 0.001) return a;
  if (m >= 0.999) return b;
  const vTop = a.vTop + (b.vTop - a.vTop) * m;
  const vBottom = a.vBottom + (b.vBottom - a.vBottom) * m;
  const clampB = (v: number) => (b.vBottom > b.vTop ? clamp(v, b.vTop, b.vBottom) : v);
  return {
    vTop,
    vBottom,
    leftAt: (v) => {
      const av = a.leftAt(v);
      const bv = b.leftAt(clampB(v));
      return av + (bv - av) * m;
    },
    rightAt: (v) => {
      const av = a.rightAt(v);
      const bv = b.rightAt(clampB(v));
      return av + (bv - av) * m;
    },
  };
}

// === Respuesta óptica del contorno anatómico ================================
//
// La geometría permanece igual durante el latido: solo la iluminación responde
// a la PPG. Un pulso luminoso es una indicación de perfusión periférica, no de
// contractilidad del corazón.

/** Envolvente temporal sin oscilador: existe únicamente tras un pico recibido. */
export function previewBeatEnvelope(frameMs: number, detectedAtMs: number, durationMs = 230): number {
  const elapsed = frameMs - detectedAtMs;
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= durationMs) return 0;
  const remaining = 1 - elapsed / durationMs;
  return remaining * remaining;
}

/** Expansión de la ventana desde el horizonte; la forma conserva el borde observado. */
export function previewAdaptiveExpansion(
  hasContact: boolean,
  silhouette: FingerSilhouette | null,
  strength: number,
  quality: number,
  ready: boolean,
): number {
  if (!hasContact) return 0.14;
  const hasOutline = !!silhouette && (
    (silhouette.exact && silhouette.confidence >= 0.3) || silhouette.retained === true
  );
  const coverage = silhouette ? clamp(silhouette.coverage, 0, 1) : 0.18;
  // La máscara de imagen registra sólo tejido VISIBLE. Un apoyo de punta
  // puede ocupar una fracción pequeña y aun así dar buena señal real.
  // Esta referencia es visual, no un mínimo de cobertura clínica.
  const spatial = smoothstep01(coverage / 0.16);
  const optical = Math.max(clamp(strength, 0, 1), clamp(quality / 100, 0, 1));
  const target = 0.26 + 0.36 * spatial + 0.22 * optical + (ready ? 0.16 : 0);
  // Sin silueta comprobada, el perfil anatómico no debe ocupar el tamaño pleno.
  return clamp(target, 0.14, hasOutline ? 0.97 : 0.62);
}

/** Energía luminosa de un pico real, modulada por fuerza óptica y SQI; no es una medida cardíaca. */
export function previewOpticalImpulse(
  envelope: number,
  strength: number,
  quality: number,
  ready: boolean,
  reducedMotion: boolean,
): number {
  if (!ready || reducedMotion) return 0;
  const e = clamp(envelope, 0, 1);
  const s = clamp(strength, 0, 1);
  const q = clamp(quality / 100, 0, 1);
  return e * s * (0.45 + 0.55 * q);
}

/** Sumidero de trazado compartido por CanvasRenderingContext2D y Path2D (MDN Path2D: "retain and replay"). */
type FingerOutlineSink = Pick<Path2D, 'moveTo' | 'lineTo' | 'closePath'>;

function traceFingerOutline(
  sink: FingerOutlineSink,
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  profile: FingerProfile,
  samples: number,
): void {
  const zRange = zf - zn;
  const vTop = clamp(profile.vTop, 0, 1);
  const vBottom = clamp(profile.vBottom, vTop, 1);
  const vpX = proj.vpX;
  const horizonY = proj.horizonY;
  const floorSpanY = proj.floorSpanY;
  const zNear = proj.zNear;
  // Inline de `floorPoint` (misma ley única) para no asignar objetos en el bucle.
  const xAt = (u: number, z: number): number => vpX + (u - 0.5) * 2 * halfW * (zNear / z);
  const yAt = (z: number): number => horizonY + floorSpanY * (zNear / z);
  let first = true;

  // Con el perfil MEDIDO, las filas fuera de la extensión del dedo tienen ancho
  // cero (ambos bordes en 0.5). Empezar ahí dibujaría una línea central visible:
  // se arranca en la primera fila con anchura real.
  let vStart = vTop;
  if (profile.cacheKey !== 'anatomical' && vBottom > vTop) {
    for (let i = 0; i <= samples; i++) {
      const v = vTop + (vBottom - vTop) * (i / samples);
      if (profile.rightAt(v) - profile.leftAt(v) > 0.002) {
        vStart = v;
        break;
      }
      vStart = v;
    }
  }

  // Lado derecho: ápice (vStart) → base (vBottom).
  for (let i = 0; i <= samples; i++) {
    const v = vStart + (vBottom - vStart) * (i / samples);
    const z = zn + (1 - v) * zRange;
    const x = xAt(profile.rightAt(v), z);
    const y = yAt(z);
    if (first) {
      sink.moveTo(x, y);
      first = false;
    } else {
      sink.lineTo(x, y);
    }
  }

  // Base: arco suave que une el borde derecho con el izquierdo (bulge hacia el
  // observador). Con el perfil medido la base ya es estrecha; el arco sólo
  // redondea el cierre y evita un corte plano.
  const rB = profile.rightAt(vBottom);
  const lB = profile.leftAt(vBottom);
  const wB = Math.max(0, rB - lB);
  if (wB > 0.0015 && profile.cacheKey === 'anatomical') {
    const cu = (rB + lB) * 0.5;
    const capDepth = Math.max(0.004, (vBottom - vTop) * 0.05);
    for (let i = 1; i <= 6; i++) {
      const a = (i / 6) * Math.PI;
      const u = cu + Math.cos(a) * wB * 0.5;
      const v = vBottom + Math.sin(a) * capDepth;
      const z = zn + (1 - v) * zRange;
      sink.lineTo(xAt(u, z), yAt(z));
    }
  }

  // Lado izquierdo: base (vBottom) → ápice (vStart).
  for (let i = samples; i >= 0; i--) {
    const v = vStart + (vBottom - vStart) * (i / samples);
    const z = zn + (1 - v) * zRange;
    sink.lineTo(xAt(profile.leftAt(v), z), yAt(z));
  }

  sink.closePath();
}

/**
 * Caché LRU de la silueta anatómica. `floorPoint` depende exclusivamente de
 * (vpX, horizonY, floorSpanY), así que esos tres valores más la geometría del
 * pozo identifican de forma completa el trazado. Se cuantiza a 0,01 px para no
 * crear una entrada por micro-variación de layout y se acota a 4 formas (los
 * estados SEARCH / ALIGN / LOCKED / transición). MDN Path2D permite "retain and
 * replay": evita retrazar ~92 segmentos × 4 veces por frame.
 */
const FINGER_PATH_CACHE = new Map<string, Path2D>();
const FINGER_PATH_CACHE_LIMIT = 4;
const MEASURED_FINGER_PATH_CACHE = new Map<string, Path2D>();
const MEASURED_FINGER_PATH_CACHE_LIMIT = 4;

function fingerPathKey(proj: Projector, halfW: number, zn: number, zf: number, samples: number): string {
  const q = (n: number) => Math.round(n * 100);
  return `${q(proj.vpX)}|${q(proj.horizonY)}|${q(proj.floorSpanY)}|${q(halfW)}|${q(zn)}|${q(zf)}|${samples}`;
}

/** Devuelve la silueta cacheada, o `null` si Path2D no existe (jsdom / Safari antiguo). */
export function anatomicalFingerPath(
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  samples = 42,
): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  const key = fingerPathKey(proj, halfW, zn, zf, samples);
  const hit = FINGER_PATH_CACHE.get(key);
  if (hit) {
    FINGER_PATH_CACHE.delete(key);
    FINGER_PATH_CACHE.set(key, hit); // LRU: el más reciente al final
    return hit;
  }
  const path = new Path2D();
  traceFingerOutline(path, proj, halfW, zn, zf, ANATOMICAL_PROFILE, samples);
  FINGER_PATH_CACHE.set(key, path);
  const oldest = FINGER_PATH_CACHE.keys().next().value;
  if (FINGER_PATH_CACHE.size > FINGER_PATH_CACHE_LIMIT && oldest !== undefined) {
    FINGER_PATH_CACHE.delete(oldest);
  }
  return path;
}

/**
 * Traza la silueta directamente en el contexto (ruta de compatibilidad para
 * contextos grabados en tests y navegadores sin Path2D). En producción se usa
 * `anatomicalFingerPath` + `ctx.fill/clip/stroke(path)`.
 */
export function traceAnatomicalFingerPath(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  samples = 42,
): void {
  ctx.beginPath();
  traceFingerOutline(ctx, proj, halfW, zn, zf, ANATOMICAL_PROFILE, samples);
}

/**
 * Path2D del perfil indicado. El perfil anatómico reutiliza la caché LRU; el
 * perfil medido se construye una vez cuando cambia la revisión de la cámara y
 * luego se reutiliza para fill/clip/stroke y para todos los repintados que usan
 * ese mismo contorno.
 */
function buildProfilePath(
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  profile: FingerProfile,
  samples = 44,
): Path2D | null {
  if (profile.cacheKey === 'anatomical') {
    return anatomicalFingerPath(proj, halfW, zn, zf, samples);
  }
  if (typeof Path2D === 'undefined') return null;
  if (profile.cacheKey) {
    const key = `${profile.cacheKey}|${fingerPathKey(proj, halfW, zn, zf, samples)}`;
    const hit = MEASURED_FINGER_PATH_CACHE.get(key);
    if (hit) {
      MEASURED_FINGER_PATH_CACHE.delete(key);
      MEASURED_FINGER_PATH_CACHE.set(key, hit);
      return hit;
    }
    const path = new Path2D();
    traceFingerOutline(path, proj, halfW, zn, zf, profile, samples);
    MEASURED_FINGER_PATH_CACHE.set(key, path);
    const oldest = MEASURED_FINGER_PATH_CACHE.keys().next().value;
    if (MEASURED_FINGER_PATH_CACHE.size > MEASURED_FINGER_PATH_CACHE_LIMIT && oldest !== undefined) {
      MEASURED_FINGER_PATH_CACHE.delete(oldest);
    }
    return path;
  }
  const path = new Path2D();
  traceFingerOutline(path, proj, halfW, zn, zf, profile, samples);
  return path;
}

/** Centro horizontal del tejido a media altura del perfil (para glow/viñeta). */
function profileCenterU(profile: FingerProfile): number {
  const vMid = (profile.vTop + profile.vBottom) * 0.5;
  return (profile.leftAt(vMid) + profile.rightAt(vMid)) * 0.5;
}

/**
 * Muestrea el VÍDEO COMPLETO con la mínima proyección por franjas necesaria para
 * anclarlo al piso 3D (≤12 operaciones, frente a las decenas retiradas). El
 * muestreo usa SIEMPRE `geo.sourceVAt`, la misma ley que `projectWellUV`: si la
 * proyección cambia, el vídeo y la huella guía siguen compartiendo plano.
 * La transparencia sale de `WELL_VEIL` y de `wellVeilAt` (fuentes únicas).
 */
let videoFrameCanvas: HTMLCanvasElement | null = null;
let videoFrameCtx: CanvasRenderingContext2D | null = null;
let videoFrameSource: HTMLVideoElement | null = null;
let videoFrameKey: string | null = null;

/**
 * Identidad del cuadro que el navegador ya presentó. `totalVideoFrames` es la
 * señal más precisa; `currentTime` es el respaldo para navegadores que no
 * exponen `getVideoPlaybackQuality`. `null` significa que no podemos probar
 * que el cuadro siga siendo el mismo y, por seguridad, se vuelve a copiar.
 */
export function previewVideoFrameKey(source: Pick<HTMLVideoElement, 'currentTime'> & {
  getVideoPlaybackQuality?: () => { totalVideoFrames?: number };
}): string | null {
  const quality = source.getVideoPlaybackQuality?.();
  const totalVideoFrames = quality?.totalVideoFrames;
  if (typeof totalVideoFrames === 'number' && Number.isFinite(totalVideoFrames) && totalVideoFrames > 0) {
    return `frames:${Math.floor(totalVideoFrames)}`;
  }
  if (typeof source.currentTime === 'number' && Number.isFinite(source.currentTime) && source.currentTime > 0) {
    return `time:${Math.round(source.currentTime * 1000)}`;
  }
  return null;
}

export interface PreviewVideoFrame {
  image: CanvasImageSource;
  width: number;
  height: number;
}

const PREVIEW_VIDEO_MAX_SIDE = 480;

function previewVideoSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, PREVIEW_VIDEO_MAX_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Copia el cuadro de vídeo una sola vez a una resolución visual acotada. Cada
 * `drawImage(video)` obliga al navegador a convertir el cuadro completo; hacerlo
 * una docena de veces por repintado era el mayor costo del monitor. Si el cuadro
 * no cambió, la copia se reutiliza. Sin canvas 2D se dibuja desde el vídeo.
 */
function snapshotVideoFrame(source: HTMLVideoElement): PreviewVideoFrame {
  if (typeof document === 'undefined') {
    return { image: source, width: source.videoWidth, height: source.videoHeight };
  }
  const frameKey = previewVideoFrameKey(source);
  if (source !== videoFrameSource) {
    videoFrameSource = source;
    videoFrameKey = null;
  }
  if (!videoFrameCanvas) {
    videoFrameCanvas = document.createElement('canvas');
    try { videoFrameCtx = videoFrameCanvas.getContext('2d', { alpha: false }); } catch { videoFrameCtx = null; }
  }
  if (!videoFrameCtx) return { image: source, width: source.videoWidth, height: source.videoHeight };
  const size = previewVideoSize(source.videoWidth, source.videoHeight);
  if (videoFrameCanvas.width !== size.width || videoFrameCanvas.height !== size.height) {
    videoFrameCanvas.width = size.width;
    videoFrameCanvas.height = size.height;
    videoFrameKey = null;
  }
  if (frameKey !== null && frameKey === videoFrameKey) {
    return { image: videoFrameCanvas, width: size.width, height: size.height };
  }
  videoFrameCtx.drawImage(source, 0, 0, size.width, size.height);
  videoFrameKey = frameKey;
  return { image: videoFrameCanvas, width: size.width, height: size.height };
}

/** Teselación adaptativa del mismo plano que usa projectWellUV.
 * Bandas disjuntas: no se acumula opacidad en las costuras. El ancho se toma
 * en el centro de cada banda, no en su extremo inferior. */
export function computeWellVideoStrips(geo: FloorPreviewGeometry): { x: number; y: number; w: number; h: number; v0: number; v1: number }[] {
  const first = Math.floor(geo.farY);
  const last = Math.ceil(geo.nearY);
  const h = Math.max(1, last - first);
  const farWidth = geo.quad.farRight.x - geo.quad.farLeft.x;
  const nearWidth = geo.quad.nearRight.x - geo.quad.nearLeft.x;
  const n = Math.min(h, 48, Math.max(8, Math.ceil(Math.abs(nearWidth - farWidth) / 3), Math.ceil(h / 7)));
  const strips = [];
  for (let i = 0; i < n; i++) {
    const y = first + Math.round(h * i / n);
    const end = first + Math.round(h * (i + 1) / n);
    if (end <= y) continue;
    const v0 = geo.sourceVAt(y), v1 = geo.sourceVAt(end);
    if (v1 <= v0) continue;
    const v = geo.sourceVAt((y + end) * 0.5);
    const left = projectWellUV(geo, 0, v).x;
    const right = projectWellUV(geo, 1, v).x;
    const x = Math.round(left);
    strips.push({ x, y, w: Math.max(1, Math.round(right) - x), h: end - y, v0, v1 });
  }
  return strips;
}

const projectedVideoCache = new WeakMap<HTMLVideoElement, { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; key: string; source: MediaProvider | null }>();

function drawFloorWarpedVideoToFinger(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement,
  geo: FloorPreviewGeometry,
  alpha: number,
  size: number,
  texture: HTMLCanvasElement | null,
): void {
  const shared = getFingerPreviewCanvas(source, getMonotonicNow());
  if (!shared && (source.readyState < 2 || source.videoWidth <= 0 || source.videoHeight <= 0)) return;
  const image = shared && texture && texture.width === shared.width && texture.height === shared.height ? texture : shared;
  const frame = image ? { image, width: image.width, height: image.height } : snapshotVideoFrame(source);

  const paint = (dest: CanvasRenderingContext2D, opacity: number, ox = 0, oy = 0) => {
    dest.imageSmoothingEnabled = true;
    for (const strip of computeWellVideoStrips(geo)) {
      const stripAlpha = opacity * (1 - wellVeilAt((strip.v0 + strip.v1) / 2, size)) * WELL_VEIL.VIDEO_ALPHA;
      if (stripAlpha <= 0.005) continue;
      dest.globalAlpha = stripAlpha;
      dest.drawImage(frame.image, 0, strip.v0 * frame.height, frame.width,
        (strip.v1 - strip.v0) * frame.height, strip.x - ox, strip.y - oy, strip.w, strip.h);

    }
  };
  ctx.save();
  const stamp = shared ? getFingerPreviewCaptureTime(source, getMonotonicNow()) : null;
  const { quad } = geo;
  const x = Math.floor(Math.min(quad.nearLeft.x, quad.farLeft.x));
  const y = Math.floor(geo.farY);
  const w = Math.ceil(Math.max(quad.nearRight.x, quad.farRight.x)) - x;
  const h = Math.ceil(geo.nearY) - y;
  // The cache is deliberately smaller than the monitor; large desktop views
  // retain the direct rendering path. No GPU readback or layout measurement.
  if (stamp !== null && w > 0 && h > 0 && w * h <= 400_000) {
    let cache = projectedVideoCache.get(source);
    if (!cache) {
      try {
        const canvas = document.createElement('canvas');
        const c = canvas.getContext('2d', { alpha: true });
        if (c) { cache = { canvas, ctx: c, key: '', source: source.srcObject }; projectedVideoCache.set(source, cache); }
      } catch { /* direct renderer remains available */ }
    }
    if (cache) {
      const key = [stamp, x,y,w,h,geo.proj.vpX,geo.proj.horizonY,geo.proj.floorSpanY,
        geo.proj.zNear,quad.zn,quad.zf,quad.halfW,size,texture !== null].join('|');
      if (cache.key !== key || cache.source !== source.srcObject) {
        if (cache.canvas.width !== w) cache.canvas.width = w;
        if (cache.canvas.height !== h) cache.canvas.height = h;
        cache.ctx.globalAlpha = 1;
        cache.ctx.clearRect(0,0,w,h);
        paint(cache.ctx, 1, x, y);
        cache.key = key;
        cache.source = source.srcObject;
      }
      ctx.globalAlpha = alpha;
      ctx.drawImage(cache.canvas,x,y);
      ctx.restore();
      return;
    }
  }
  paint(ctx, alpha);
  ctx.restore();
}

/**
 * Dibuja el pozo óptico hundido en el piso de la grilla 3D:
 * Simula la cámara trasera en el dorso del teléfono como una cavidad física
 * con paredes en perspectiva, oclusión ambiental y anillo de lente de zafiro.
 */
function drawOpticalChamberRecess(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  isOptimal: boolean,
  size: number,
): void {
  // El marco rectangular se desvanece cuando la ventana está plegada: en el
  // estado inicial manda la silueta anatómica, no un cuadrado de cámara.
  const frameAlpha = 0.15 + 0.85 * clamp(size, 0, 1);
  const zRange = zf - zn;
  const znWell = zn - 0.04 * zRange;
  const zfWell = zf + 0.03 * zRange;
  const wWell = halfW * 1.14;

  // Cuatro esquinas en la superficie de la grilla
  const fl = proj.floorPoint(-wWell, znWell);
  const fr = proj.floorPoint(wWell, znWell);
  const bl = proj.floorPoint(-wWell, zfWell);
  const br = proj.floorPoint(wWell, zfWell);

  // Cuatro esquinas hundidas en el dorso (profundidad del chasis del teléfono)
  const dropNear = 14 * fl.scale;
  const dropFar = 14 * bl.scale;
  const dfl = { x: fl.x, y: fl.y + dropNear };
  const dfr = { x: fr.x, y: fr.y + dropNear };
  const dbl = { x: bl.x, y: bl.y + dropFar };
  const dbr = { x: br.x, y: br.y + dropFar };

  ctx.save();
  // La cavidad es el dorso del teléfono: sus paredes envuelven la silueta
  // anatómica (ésta se dibuja DESPUÉS, por encima). NO se recorta a la yema:
  // hacerlo eliminaba las paredes por completo, porque están a 1.14×halfW y el
  // perfil anatómico apenas llega a 0.98×halfW. El estado compacto no muestra un
  // rectángulo oscuro porque TODAS las paredes y el bisel obedecen a `frameAlpha`.

  // 1) Pared izquierda hundida (ocluida hacia la profundidad). Su opacidad
  // obedece a `frameAlpha`: con la ventana chiquita no manda un marco oscuro.
  const wallL = ctx.createLinearGradient(fl.x, fl.y, bl.x, bl.y);
  wallL.addColorStop(0, `rgba(9, 15, 20, ${(0.70 * frameAlpha).toFixed(3)})`);
  wallL.addColorStop(1, `rgba(4, 7, 10, ${(0.90 * frameAlpha).toFixed(3)})`);
  ctx.beginPath();
  ctx.moveTo(fl.x, fl.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.lineTo(dbl.x, dbl.y);
  ctx.lineTo(dfl.x, dfl.y);
  ctx.closePath();
  ctx.fillStyle = wallL;
  ctx.fill();

  // 2) Pared derecha hundida
  const wallR = ctx.createLinearGradient(fr.x, fr.y, br.x, br.y);
  wallR.addColorStop(0, `rgba(7, 12, 16, ${(0.70 * frameAlpha).toFixed(3)})`);
  wallR.addColorStop(1, `rgba(3, 6, 9, ${(0.90 * frameAlpha).toFixed(3)})`);
  ctx.beginPath();
  ctx.moveTo(fr.x, fr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(dbr.x, dbr.y);
  ctx.lineTo(dfr.x, dfr.y);
  ctx.closePath();
  ctx.fillStyle = wallR;
  ctx.fill();

  // 3) Pared trasera (hacia el horizonte del chasis)
  const wallFar = ctx.createLinearGradient(0, bl.y, 0, dbl.y);
  wallFar.addColorStop(0, `rgba(11, 18, 23, ${(0.85 * frameAlpha).toFixed(3)})`);
  wallFar.addColorStop(1, `rgba(4, 7, 10, ${(0.95 * frameAlpha).toFixed(3)})`);
  ctx.beginPath();
  ctx.moveTo(bl.x, bl.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(dbr.x, dbr.y);
  ctx.lineTo(dbl.x, dbl.y);
  ctx.closePath();
  ctx.fillStyle = wallFar;
  ctx.fill();

  // 4) Marco perimetral biselado de la apertura óptica en la grilla
  ctx.beginPath();
  ctx.moveTo(fl.x, fl.y);
  ctx.lineTo(fr.x, fr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.strokeStyle = isOptimal
    ? `rgba(131, 230, 201, ${(0.38 * frameAlpha).toFixed(3)})`
    : `rgba(74, 105, 128, ${(0.35 * frameAlpha).toFixed(3)})`;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 5) Anillo de la lente trasera en el fondo del pozo (simula el bisel de la cámara posterior)
  const zLens = zn + (1 - 0.40) * zRange;
  const lensCenter = proj.floorPoint(0, zLens);
  const lensR = 36 * lensCenter.scale;
  ctx.beginPath();
  ctx.ellipse(lensCenter.x, lensCenter.y + 4 * lensCenter.scale, lensR, lensR * 0.45, 0, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(140, 170, 185, ${(0.22 * frameAlpha).toFixed(3)})`;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.restore();
}

/**
 * Destello de lente de zafiro y dispersión cromática: recrea el cristal
 * de la cámara del teléfono protegiendo el sensor en el dorso.
 */
function drawSapphireLensGlint(
  ctx: CanvasRenderingContext2D,
  farY: number,
  nearY: number,
  plotW: number,
  vpX: number,
  frameAlpha: number,
): void {
  ctx.save();
  const glint = ctx.createLinearGradient(vpX - plotW * 0.35, farY, vpX + plotW * 0.35, nearY);
  glint.addColorStop(0, 'rgba(255, 255, 255, 0)');
  glint.addColorStop(0.42, `rgba(160, 215, 235, ${(0.04 * frameAlpha).toFixed(3)})`);
  glint.addColorStop(0.50, `rgba(255, 255, 255, ${(0.09 * frameAlpha).toFixed(3)})`);
  glint.addColorStop(0.58, `rgba(160, 215, 235, ${(0.03 * frameAlpha).toFixed(3)})`);
  glint.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = glint;
  ctx.fillRect(vpX - plotW, farY, plotW * 2, nearY - farY);
  ctx.restore();
}

/**
 * Escena ÚNICA de la ventana. Un solo cálculo evidencia → vista canónica →
 * geometría alimenta el pozo y su texto: el vídeo, la huella guía y la
 * instrucción no pueden separarse, y no se reconstruye la escena dos veces en
 * el mismo frame (antes el texto reutilizaba un `sweepPulse` ya decayído).
 */
export function buildPreviewWellScene(
  state: PpgRenderState,
  source: HTMLVideoElement | null,
  anim?: PreviewWellAnim,
) {
  const p = state.props;
  const hasVideo = p.isMonitoring && !!source && (!!getFingerPreviewCanvas(source, getMonotonicNow())
    || (source.readyState >= 2 && source.videoWidth > 0 && source.videoHeight > 0));
  const evidence = p.isMonitoring && hasVideo ? p.diagnostics?.placementEvidence : undefined;
  const alpha = clamp(anim?.alpha ?? (p.isMonitoring ? 1 : 0), 0, 1);
  const photo = p.diagnostics?.previewOptics;
  // El router publica la corrección en el canal live para que la guía cambie
  // sin render React extra. Si todavía no llegó ese paquete, usar el offset de
  // la evidencia evita una diana muda durante el primer frame de contacto.
  const registration = anim?.placementRegistration;
  const liveSilhouette = anim?.silhouette;
  const measuredCenter = liveSilhouette?.exact && liveSilhouette.confidence >= 0.3
    ? silhouetteCentroid(liveSilhouette) : null;
  const quadrantCoverage = photo?.quadrantSeal?.every(Number.isFinite)
    ? photo.quadrantSeal.reduce((sum, value) => sum + clamp(value, 0, 1), 0) / 4 : undefined;
  const frameCoverage = liveSilhouette ? Math.max(liveSilhouette.coverage, quadrantCoverage ?? 0) : quadrantCoverage;
  const registered = registration ? registerPlacementGuide({
    evidence, observedCenter: measuredCenter, frameCoverage: frameCoverage ?? 0,
    captureTimestamp: registration.captureTimestamp, evidenceTimestamp: registration.evidenceTimestamp,
  }) : null;
  const placementCorrection = registration ? registered?.correction : (p.diagnostics?.placementCorrection
    ?? (evidence?.offset ? { u: evidence.offset.x, v: evidence.offset.y } : undefined));
  const view = deriveWellGuide({
    evidence,
    opticalSignalVerified: p.diagnostics?.opticalSignalVerified,
    placementCorrection,
    observedCenter: registered?.observedCenter,
    frameCoverage: registration ? frameCoverage : undefined,
    // La ROI es adaptativa: sigue al tejido encontrado y por eso NO puede ser
    // la diana que el usuario debe alcanzar. La referencia de colocación es el
    // centro fijo del plano óptico; la ROI se conserva sólo como evidencia de
    // captura (y no mueve visualmente el objetivo).
    opticalCenter: hasVideo ? { u: 0.5, v: 0.5 } : undefined,
    acquisitionProgress: p.diagnostics?.acquisitionProgress,
    quadrantSeal: photo?.quadrantSeal,
    wrongLensDark: photo?.wrongLensDark,
    isMonitoring: p.isMonitoring,
    hasVideo,
    nowMs: Number.isFinite(state.now) ? state.now : 0,
    beatPulse: clamp(anim?.beatPulse ?? 0, 0, 1),
    reducedMotion: state.reducedMotion === true,
  });
  const expansion = clamp(anim?.expansion ?? 0.16, 0.14, 1);
  const morph = clamp(anim?.morph ?? 0, 0, 1);
  const silhouette = anim?.silhouette ?? null;
  // Con evidencia suficiente se usa el perfil medido sin deformarlo.
  const profile =
    morph > 0 && silhouette && ((silhouette.exact && silhouette.confidence >= 0.3) || silhouette.transitionHeld)
      ? silhouetteFingerProfile(silhouette)
      : ANATOMICAL_PROFILE;
  const stage = clamp(anim?.stage ?? 0, 0, 1);
  const geo = computeFloorPreviewGeometry(state, expansion, stage);
  const isOptimal = view.phase === 'LOCKED';
  const palette = {
    tint: isOptimal
      ? C.signal
      : view.isOverCompressed
        ? '244, 63, 94'
        : view.wrongLensDark
          ? '245, 158, 11'
          : evidence
            ? '125, 215, 240'
            : '150, 175, 188',
    accent: isOptimal ? C.signal : '245, 158, 11',
  };
  const strength = clamp(state.signalStrength ?? 0, 0, 1);
  const ready = isOptimal;
  const rawBeat = clamp(anim?.beatPulse ?? 0, 0, 1);
  const beatPulse = previewOpticalImpulse(
    rawBeat, strength, p.quality ?? 0, ready, state.reducedMotion === true,
  );
  const beatProgress = rawBeat > 0 && ready ? 1 - Math.sqrt(rawBeat) : 0;
  // La onda de seguimiento comparte las compuertas del destello: señal
  // verificada, fuerza óptica real y sin movimiento reducido.
  const rippleAlpha = ready && state.reducedMotion !== true
    ? clamp(anim?.rippleAlpha ?? 0, 0, 1) * strength * (0.45 + 0.55 * clamp((p.quality ?? 0) / 100, 0, 1))
    : 0;
  const ripple = clamp(anim?.ripple ?? 0, 0, 1);
  return {
    hasVideo, evidence, alpha, view, expansion, morph, silhouette, profile,
    geo, palette, isOptimal, plot: state.layout.plot, hasFeedback: !!state.layout.feedback,
    beatPulse, beatProgress, stage, ripple, rippleAlpha,
  };
}

/** Tipo de la escena compartida por el pozo y por su texto. */
export type PreviewWellScene = ReturnType<typeof buildPreviewWellScene>;

/**
 * Instrucción dentro del visor compacto, dibujada después de la onda cardíaca.
 *
 * Sólo repinta glifos: el degradado de contraste ya quedó debajo de la onda en
 * `drawPreviewWell3D`, así que ninguna franja oscura vuelve a teñir la señal.
 * Es la única ruta de texto DE LA GUÍA de la ventana (no del HUD), recibe la
 * escena ya calculada y el
 * recorte al trapecio lo hace `drawWellGuideText` (nunca hay cartel flotante).
 */
export function drawPreviewWellText(
  ctx: CanvasRenderingContext2D,
  scene: PreviewWellScene,
): void {
  const { plot, geo, view, palette, alpha, hasFeedback } = scene;
  if (alpha <= 0.005 || view.phase === 'INACTIVE' || hasFeedback) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.globalAlpha = alpha;
  if (view.phase === 'OPENING') {
    ctx.font = `600 14px ${GUIDE_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e8f2f6';
    ctx.fillText(view.instruction, plot.x + plot.w / 2, plot.centerY);
  } else {
    drawWellGuideText(ctx, geo, view, palette, GUIDE_FONT);
  }
  ctx.restore();
}

/**
 * Previsualizador 3D ergonómico y anatómico dentro del monitor cardíaco.
 * Apoyado SOBRE la grilla en el fondo (nunca debajo), con perspectiva 3D,
 * transparencia, morfología de dedo humano y guía milimétrica sutil.
 *
 * Todo —cavidad, vídeo, relleno del zócalo, diana/fantasma/haz y bisel— se pinta
 * ANTES de la onda cardíaca para que las señales fluyan por encima sin ser
 * tapadas. El texto se repinta DESPUÉS, con
 * `drawPreviewWellText`, usando esta MISMA escena.
 */
export function drawPreviewWell3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  source: HTMLVideoElement | null,
  _contactState?: string,
  anim?: PreviewWellAnim,
  scene?: PreviewWellScene,
): void {
  const p = state.props;
  const resolved = scene ?? buildPreviewWellScene(state, source, anim);
  const texture = source && resolved.hasVideo ? getFingerRidgeContrastCanvas(source, getMonotonicNow()) : null;
  const { hasVideo, alpha, view, expansion, geo, palette, isOptimal, profile } = resolved;
  const beatPulse = resolved.beatPulse;
  // Mismo contrato que la cavidad: el estado chiquito no muestra un marco
  // luminoso (ni siquiera anatomizado), sólo un filo casi invisible.
  const frameAlpha = 0.15 + 0.85 * clamp(expansion, 0, 1);

  // En reposo queda una pequeña huella recostada al fondo del monitor.
  // No conserva fotogramas previos ni pinta indicadores de medición.
  if (!p.isMonitoring || alpha <= 0.005) {
    const idle = computeFloorPreviewGeometry(state, 0.14);
    const { plot } = state.layout;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();
    const idlePath = buildProfilePath(
      idle.proj, idle.quad.halfW, idle.quad.zn, idle.quad.zf, ANATOMICAL_PROFILE,
    );
    if (!idlePath) {
      ctx.beginPath();
      traceFingerOutline(
        ctx, idle.proj, idle.quad.halfW, idle.quad.zn, idle.quad.zf,
        ANATOMICAL_PROFILE, 44,
      );
    }
    ctx.fillStyle = 'rgba(19, 35, 43, 0.18)';
    ctx.strokeStyle = 'rgba(123, 153, 167, 0.24)';
    ctx.lineWidth = 0.8;
    if (idlePath) {
      ctx.fill(idlePath);
      ctx.stroke(idlePath);
    } else {
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  const { proj, quad, farY, nearY } = geo;
  const { tint, accent } = palette;
  const { plot } = state.layout;
  // El contorno medido reemplaza al perfil anatómico sin convertirse en otra figura.
  // Path2D reutiliza geometría estática y evita dibujarla varias veces por cuadro.
  const fingerPath = buildProfilePath(proj, quad.halfW, quad.zn, quad.zf, profile);
  const traceFinger = () => {
    if (!fingerPath) {
      ctx.beginPath();
      traceFingerOutline(ctx, proj, quad.halfW, quad.zn, quad.zf, profile, 44);
    }
  };
  const fillFinger = () => (fingerPath ? ctx.fill(fingerPath) : ctx.fill());
  const clipFinger = () => (fingerPath ? ctx.clip(fingerPath) : ctx.clip());
  const strokeFinger = () => (fingerPath ? ctx.stroke(fingerPath) : ctx.stroke());
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.globalAlpha = alpha;

  // 0) Retroiluminación del dorso. Nace DETRÁS del pozo y de la grilla: al
  //    abrirse, un halo cálido se filtra entre las líneas del papel milimetrado.
  //    `backlightDepth` hace que la luz ADELANTE a la silueta y que su foco
  //    viaje en z desde el dorso (lejos) hasta la yema (cerca): la sensación es
  //    de procedencia, no de un simple escalado del trapecio.
  if (expansion > 0.01) {
    const { lead, centerFrac } = backlightDepth(expansion);
    const centerZ = quad.zn + centerFrac * (quad.zf - quad.zn);
    const core = proj.floorPoint((profileCenterU(profile) - 0.5) * 2 * quad.halfW, centerZ);
    const glowR = Math.max(1, quad.halfW * (1.55 + 0.45 * expansion) * core.scale);
    const glowA = WELL_VEIL.BACKLIGHT_MAX * alpha * lead;
    const glow = cachedGradient(state, `gl|${Math.round(core.x)}|${Math.round(core.y)}|${Math.round(glowR)}|${Math.round(glowA * 200)}`, () => {
      const g = ctx.createRadialGradient(core.x, core.y, 0, core.x, core.y, glowR);
      g.addColorStop(0, `rgba(255, 104, 66, ${glowA.toFixed(3)})`);
      g.addColorStop(0.45, `rgba(186, 44, 62, ${(glowA * 0.5).toFixed(3)})`);
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      return g;
    });
    ctx.fillStyle = glow;
    ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  }

  // 0b) Sombra de contacto: el dedo se apoya en la grilla, no flota (2 pasadas
  //     limpias reducen costo de relleno en gama media sin perder profundidad).
  if (expansion > 0.02) {
    const nearScale = Math.max(0.35, quad.nearLeft.scale);
    const lift = (3 + 6 * expansion) * nearScale;
    for (let k = 2; k >= 1; k--) {
      ctx.save();
      ctx.translate(lift * 0.40 * k, lift * 0.65 * k);
      ctx.fillStyle = `rgba(0, 0, 0, ${(0.055 + (2 - k) * 0.03).toFixed(3)})`;
      fillFinger();
      ctx.restore();
    }
  }

  // 1) Cavidad óptica anclada a la profundidad 3D; nunca desaparece por un latido.
  ctx.save();
  ctx.globalAlpha = alpha;
  drawOpticalChamberRecess(ctx, proj, quad.halfW, quad.zn, quad.zf, isOptimal, expansion);
  ctx.restore();

  // 2) Silueta anatómica de la yema: ni cuadrado ni círculo — cúpula apical,
  //    pulpejo ancho y fuste hacia la falange.
  ctx.save();
  traceFinger();
  const glassGrad = cachedGradient(state, `wv|${Math.round(farY)}|${Math.round(nearY)}`, () => {
    const g = ctx.createLinearGradient(0, farY, 0, nearY);
    g.addColorStop(0, `rgba(10, 20, 27, ${(WELL_VEIL.BODY_MAX * 0.75).toFixed(3)})`);
    g.addColorStop(0.45, `rgba(6, 13, 18, ${WELL_VEIL.BODY_MAX.toFixed(3)})`);
    g.addColorStop(1, `rgba(3, 7, 11, ${(WELL_VEIL.BODY_MAX * 1.15).toFixed(3)})`);
    return g;
  });
  ctx.fillStyle = glassGrad;
  fillFinger();
  ctx.restore();

  // 3) Vídeo real: cuadro completo, transparente y apoyado bajo el plano de la onda.
  //    Durante la búsqueda y sin silueta confirmada, mostramos la apertura óptica
  //    completa (sin recortar a una yema estrecha) para que se vean los bordes
  //    de la lente y por dónde entra el dedo o fuga la luz.
  if (hasVideo && source) {
    // Cuando no hay un borde verificable, conservar el encuadre óptico entero.
    // El contorno retenido es referencia temporal, no evidencia para recortar vídeo.
    const showFullOpticalField = profile.cacheKey === 'anatomical' || resolved.silhouette?.transitionHeld === true;
    ctx.save();
    // Mostrar toda la cámara: no ocultar fugas reales detrás de una máscara suavizada.
    {
      const { nearLeft, nearRight, farRight, farLeft } = geo.quad;
      ctx.beginPath();
      ctx.moveTo(nearLeft.x, nearLeft.y);
      ctx.lineTo(nearRight.x, nearRight.y);
      ctx.lineTo(farRight.x, farRight.y);
      ctx.lineTo(farLeft.x, farLeft.y);
      ctx.closePath();
      ctx.clip();
    }

    // Transiluminación tenue del flash: no sustituye ni inventa píxeles del vídeo.
    // El foco se ancla al PULPEJO real del perfil (no al centro geométrico del
    // trapecio): el dedo se ilumina donde de verdad está el tejido.
    const vPulp = profile.vTop + 0.42 * (profile.vBottom - profile.vTop);
    const centerZ = quad.zn + (1 - vPulp) * (quad.zf - quad.zn);
    const pulpCenter = proj.floorPoint((profileCenterU(profile) - 0.5) * 2 * quad.halfW, centerZ);
    const pulseMod = beatPulse;
    if (!showFullOpticalField) {
      ctx.save();
      traceFinger();
      clipFinger();
      const rCore = 8 * pulpCenter.scale;
      const rScattered = quad.halfW * (0.85 + 0.15 * pulseMod) * pulpCenter.scale;
      const sssA = WELL_VEIL.SSS_MAX + 0.03 * pulseMod;
      const sssGrad = cachedGradient(state, `ss|${Math.round(pulpCenter.x)}|${Math.round(pulpCenter.y)}|${Math.round(rScattered)}|${Math.round(pulseMod * 50)}`, () => {
        const g = ctx.createRadialGradient(
          pulpCenter.x, pulpCenter.y, rCore,
          pulpCenter.x, pulpCenter.y, Math.max(rCore + 15, rScattered),
        );
        g.addColorStop(0, `rgba(255, 215, 140, ${sssA.toFixed(3)})`);
        g.addColorStop(0.25, `rgba(255, 115, 45, ${(WELL_VEIL.SSS_MAX * 0.75).toFixed(3)})`);
        g.addColorStop(0.55, `rgba(215, 22, 48, ${(WELL_VEIL.SSS_MAX * 0.62).toFixed(3)})`);
        g.addColorStop(1, `rgba(40, 4, 14, ${(WELL_VEIL.SSS_MAX * 1.1).toFixed(3)})`);
        return g;
      });
      ctx.fillStyle = sssGrad;
      ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
      ctx.restore();
    }

    drawFloorWarpedVideoToFinger(ctx, source, geo, alpha, expansion, texture);

    // Viñeta volumétrica muy suave: la yema se curva sin volverse opaca.
    const radInner = quad.halfW * 0.28 * pulpCenter.scale;
    const radOuter = quad.halfW * 1.12 * pulpCenter.scale;
    const vignette = cachedGradient(state, `vg|${Math.round(pulpCenter.x)}|${Math.round(pulpCenter.y)}|${Math.round(radOuter)}`, () => {
      const g = ctx.createRadialGradient(
        pulpCenter.x, pulpCenter.y, radInner,
        pulpCenter.x, pulpCenter.y, Math.max(radInner + 10, radOuter),
      );
      g.addColorStop(0, 'rgba(0, 0, 0, 0)');
      g.addColorStop(0.65, `rgba(2, 6, 12, ${(WELL_VEIL.VIGNETTE_MAX * 0.6).toFixed(3)})`);
      g.addColorStop(1, `rgba(2, 3, 6, ${WELL_VEIL.VIGNETTE_MAX.toFixed(3)})`);
      return g;
    });
    ctx.fillStyle = vignette;
    ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
    ctx.restore();
  } else {
    // Sin imagen: retícula de espera tenue, sin cartel flotante.
    ctx.save();
    traceFinger();
    clipFinger();
    const nowMs = Number.isFinite(state.now) ? state.now : 0;
    ctx.fillStyle = state.reducedMotion
      ? 'rgba(22, 36, 52, 0.25)'
      : `rgba(22, 36, 52, ${(0.18 + 0.08 * Math.sin(nowMs / 400)).toFixed(3)})`;
    fillFinger();
    ctx.restore();
  }

  // 4) Guía sutil y registrada: diana, fantasma en la posición MEDIDA, haz de
  //    corrección y relleno de contraste. El texto se repinta después de la onda
  //    con `drawPreviewWellText` (misma escena, sin recalcular proyección).
  drawWellFingerprintGuide(ctx, geo, view, palette, FONT, 1, !resolved.hasFeedback, texture !== null);

  // 5) Bisel ergonómico y marcas anatómicas; la geometría no se deforma.
  const pulseMod = beatPulse;
  ctx.save();
  traceFinger();
  const rimConfidence = resolved.silhouette?.transitionHeld ? 0.45 : 1;
  const rimMidAlpha = (isOptimal ? 0.55 : 0.35) * frameAlpha * (0.88 + 0.12 * pulseMod) * rimConfidence;
  const rimGrad = cachedGradient(state, `rb|${Math.round(farY)}|${Math.round(nearY)}|${tint}|${accent}|${Math.round(frameAlpha * 100)}|${Math.round(pulseMod * 50)}|${rimConfidence}`, () => {
    const g = ctx.createLinearGradient(0, farY, 0, nearY);
    g.addColorStop(0, `rgba(${tint}, ${(0.30 * frameAlpha).toFixed(3)})`);
    g.addColorStop(0.5, `rgba(${accent}, ${rimMidAlpha.toFixed(3)})`);
    g.addColorStop(1, `rgba(${tint}, ${(0.45 * frameAlpha).toFixed(3)})`);
    return g;
  });
  ctx.strokeStyle = rimGrad;
  ctx.lineWidth = isOptimal ? 1.4 : 1.1;
  strokeFinger();

  // Marcas fiduciales discretas del dedo; permanecen estables entre latidos.
  const fiducialAlpha = 0.24 * frameAlpha;
  if (fiducialAlpha > 0.004 && resolved.silhouette?.exact && resolved.silhouette.confidence >= 0.3) {
    for (const f of [0.30, 0.55, 0.80]) {
      const vPos = profile.vTop + (profile.vBottom - profile.vTop) * f;
      const zPos = quad.zn + (1 - vPos) * (quad.zf - quad.zn);
      const pR = proj.floorPoint((profile.rightAt(vPos) - 0.5) * 2 * quad.halfW, zPos);
      const pL = proj.floorPoint((profile.leftAt(vPos) - 0.5) * 2 * quad.halfW, zPos);
      ctx.beginPath();
      ctx.moveTo(pR.x - 2, pR.y);
      ctx.lineTo(pR.x + 4, pR.y);
      ctx.moveTo(pL.x - 4, pL.y);
      ctx.lineTo(pL.x + 2, pL.y);
      ctx.strokeStyle = `rgba(255, 255, 255, ${fiducialAlpha.toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  ctx.restore();

  // 5b) Impulso que recorre el borde: sólo existe en la ventana de un pico
  // confirmado. Sin pico, mala señal o movimiento reducido no hay trayectoria.
  if (beatPulse > 0.003) {
    const perimeter = Math.max(
      60,
      (quad.nearRight.x - quad.nearLeft.x) * 2 + Math.max(40, nearY - farY) * 2,
    );
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceFinger();
    ctx.setLineDash([perimeter * 0.14, perimeter]);
    ctx.lineDashOffset = -perimeter * resolved.beatProgress;

    // Tres capas ópticas en lugar de blur computacional: halo, estela y núcleo.
    ctx.lineWidth = 7;
    ctx.strokeStyle = `rgba(146, 204, 225, ${(0.10 * beatPulse).toFixed(3)})`;
    strokeFinger();
    ctx.lineWidth = 3.1;
    ctx.strokeStyle = `rgba(165, 224, 239, ${(0.28 * beatPulse).toFixed(3)})`;
    strokeFinger();
    ctx.lineWidth = 1.15;
    ctx.strokeStyle = `rgba(228, 247, 250, ${(0.65 * beatPulse).toFixed(3)})`;
    strokeFinger();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    ctx.restore();
  }

  // 5c) Onda de seguimiento: nace en la yema en el instante real del pico y
  // llega al borde cuando el ritmo medido espera el próximo latido. Si ese
  // latido se demora, se apaga: nunca anuncia un latido que no se midió.
  if (resolved.rippleAlpha > 0.003) {
    const vPulp = profile.vTop + 0.42 * (profile.vBottom - profile.vTop);
    const zPulp = quad.zn + (1 - vPulp) * (quad.zf - quad.zn);
    const center = proj.floorPoint((profileCenterU(profile) - 0.5) * 2 * quad.halfW, zPulp);
    const rx = quad.halfW * center.scale * (0.12 + 0.88 * resolved.ripple);
    const foreshorten = clamp(
      (nearY - farY) / Math.max(1, quad.nearRight.x - quad.nearLeft.x), 0.2, 1,
    );
    ctx.save();
    traceFinger();
    clipFinger();
    ctx.beginPath();
    ctx.ellipse(center.x, center.y, rx, rx * foreshorten, 0, 0, Math.PI * 2);
    ctx.lineWidth = 5;
    ctx.strokeStyle = `rgba(146, 204, 225, ${(0.10 * resolved.rippleAlpha).toFixed(3)})`;
    ctx.stroke();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = `rgba(214, 242, 248, ${(0.5 * resolved.rippleAlpha).toFixed(3)})`;
    ctx.stroke();
    ctx.restore();
  }

  // 6) Reflejo tenue del cristal de zafiro sobre la cámara.
  drawSapphireLensGlint(ctx, farY, nearY, plot.w, proj.vpX, frameAlpha);

  ctx.restore();
}

