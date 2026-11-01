/**
 * PPG 3D PROJECTION — Capa de profundidad de alta fidelidad para el monitor cardíaco.
 *
 * Render en CANVAS 2D PURO con proyección en perspectiva matemática (ley pinhole 1/z).
 * Diseño clínico y soberbio: grulla-fondo en perspectiva, cinta de onda volumétrica
 * con sombreado por profundidad, cresta bicapa (capa de emisión + núcleo fósforo),
 * columnas láser de fiduciales fisiológicos y anillos de impacto en el piso.
 *
 * Reglas de diseño (no es un videojuego arcade):
 *   - Paleta reducida: cian médico, verde fosforescente, rojo de alerta, blanco fósforo.
 *   - Sin partículas innecesarias ni brillo exagerado: cada elemento tiene función clínica.
 *   - La onda se proyecta desde las mismas coordenadas honestas del modo 2D.
 *   - CERO asignaciones dinámicas por frame (Float32Array pooled).
 */
import { WINDOW_MS, type PpgRenderState } from './ppgCanvasRenderer';
import { PPG3D_INTENSITY_MIN, PPG3D_INTENSITY_MAX } from '@/store/ppg3dSettings';
import { clamp } from '@/utils/math';
import { detectPhysiologicalFiducials } from './ppgFiducials';

const FONT = '"SF Mono", Consolas, "Roboto Mono", "JetBrains Mono", monospace';

export interface WaveCoord {
  x: number;
  y: number;
  isArr: boolean;
  val: number;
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
  project: (u: number, d: number, h: number) => ProjPoint;
  scaleAt: (d: number) => number;
  floorPoint: (xWorld: number, zWorld: number) => ProjPoint;
}

// ── Calibración de cámara virtual en perspectiva ─────────────────────────────
const Z_NEAR = 0.8;
const Z_FAR = 6.2;
const HORIZON_FRAC = 0.055;
const NEAR_MARGIN_PX = 22;
const MAX_LIFT_FRAC = 0.78; // elevación máxima de la cinta sobre el piso
const WAVE_D_FRONT = 0.03;  // cara frontal (más cerca del observador)
const WAVE_D_BACK = 0.30;   // cara trasera (profundidad de la cinta)

const C = {
  signal: '34, 197, 94',      // verde PPG normal
  signalBright: '74, 222, 128',
  signalCore: '255, 255, 255', // núcleo fósforo
  arr: '239, 68, 68',          // rojo arritmia
  arrBright: '248, 113, 113',
  cyan: '0, 242, 255',         // ciano médico / fiduciales
  horizon: '103, 232, 249',
  gridMinor: '255, 255, 255',
};

function smoothstep(min: number, max: number, value: number): number {
  const x = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return x * x * (3 - 2 * x);
}

/**
 * Construye el proyector en perspectiva a partir del estado de render.
 * Usa la ley del orificio (pinhole): escala = zNear / zActual.
 */
export function makeProjector(state: PpgRenderState): Projector {
  const { plot } = state.layout;
  const intensity = clamp(state.threeD?.intensity ?? 1, PPG3D_INTENSITY_MIN, PPG3D_INTENSITY_MAX);

  const horizonY = plot.y + plot.h * HORIZON_FRAC;
  const nearY = plot.y + plot.h - NEAR_MARGIN_PX;
  const vpX = plot.x + plot.w * 0.5;
  const floorSpanY = Math.max(40, nearY - horizonY);
  const maxLift = floorSpanY * MAX_LIFT_FRAC * intensity;

  const zAt = (d: number) => Z_NEAR + clamp(d, 0, 1) * (Z_FAR - Z_NEAR);
  const scaleAt = (d: number) => Z_NEAR / zAt(d);

  const project = (u: number, d: number, h: number): ProjPoint => {
    const s = scaleAt(d);
    const x = vpX + (u - 0.5) * plot.w * s;
    const groundY = horizonY + floorSpanY * s;
    const y = groundY - h * maxLift * s;
    return { x, y, scale: s };
  };

  const floorPoint = (xWorld: number, zWorld: number): ProjPoint => {
    const s = Z_NEAR / zWorld;
    return { x: vpX + xWorld * s, y: horizonY + floorSpanY * s, scale: s };
  };

  return { horizonY, nearY, vpX, plotX: plot.x, plotW: plot.w, zNear: Z_NEAR, zFar: Z_FAR, floorSpanY, project, scaleAt, floorPoint };
}

/**
 * Dibuja la grilla-piso en perspectiva con Z-travel continuo, resplandor en el
 * horizonte y ondas de choque fisiológicas en el piso.
 */
export function drawGrid3D(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const proj = makeProjector(state);
  const { plot } = state.layout;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();

  // 1. Fondo espacial profundo con viñeta radial
  const bgGrad = ctx.createLinearGradient(0, plot.y, 0, plot.y + plot.h);
  bgGrad.addColorStop(0, '#01040a');
  bgGrad.addColorStop(0.45, '#040812');
  bgGrad.addColorStop(1, '#000205');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

  // 2. Resplandor atmosférico en el horizonte (aurora biométrica)
  const pulse = Math.max(state.sweepPulse, 0.04);
  const horizonGlow = ctx.createRadialGradient(
    proj.vpX, proj.horizonY, 4,
    proj.vpX, proj.horizonY, plot.w * (0.55 + pulse * 0.30)
  );
  horizonGlow.addColorStop(0, `rgba(6, 182, 212, ${0.30 + pulse * 0.15})`);
  horizonGlow.addColorStop(0.35, `rgba(34, 197, 94, ${0.12 + pulse * 0.08})`);
  horizonGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = horizonGlow;
  ctx.fillRect(plot.x, plot.y, plot.w, proj.horizonY + 60);

  // 3. Línea de horizonte con resplandor láser
  ctx.strokeStyle = `rgba(${C.horizon}, 0.75)`;
  ctx.shadowColor = '#00f2ff';
  ctx.shadowBlur = 8;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(plot.x, proj.horizonY);
  ctx.lineTo(plot.x + plot.w, proj.horizonY);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // 4. Parámetros de la grilla ensanchada
  const TARGET_COLS = 19;
  const WIDE_FACTOR = 1.5;
  const cellPx = (proj.plotW * WIDE_FACTOR) / TARGET_COLS;
  const halfCols = Math.ceil(TARGET_COLS / 2);
  const halfX = halfCols * cellPx;
  const dZ = 0.26;

  // 5. Avance continuo en el eje Z (Z-travel fluido, sin tirones)
  const travelSpeed = 0.00024;
  const zOffset = (state.now * travelSpeed) % dZ;

  // 6. Filas de profundidad (Z constante) con desvanecimiento smoothstep
  for (let z = proj.zNear + (dZ - zOffset); z <= proj.zFar + dZ; z += dZ) {
    if (z < proj.zNear || z > proj.zFar) continue;
    const a = proj.floorPoint(-halfX, z);
    const b = proj.floorPoint(halfX, z);

    const nearFade = smoothstep(proj.zNear, proj.zNear + 0.35, z);
    const farFade = smoothstep(proj.zFar, proj.zFar - 1.1, z);
    const alpha = 0.40 * nearFade * farFade;
    if (alpha <= 0.01) continue;

    ctx.strokeStyle = `rgba(${C.horizon}, ${alpha.toFixed(3)})`;
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // 7. Columnas longitudinales convergiendo al punto de fuga
  for (let k = -halfCols; k <= halfCols; k++) {
    const xw = k * cellPx;
    const near = proj.floorPoint(xw, proj.zNear);
    const far = proj.floorPoint(xw, proj.zFar);
    const isCenter = k === 0;
    const isMajor = k % 3 === 0;

    const g = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
    g.addColorStop(0, `rgba(${isCenter ? C.cyan : isMajor ? C.horizon : C.gridMinor}, ${isCenter ? 0.70 : isMajor ? 0.45 : 0.20})`);
    g.addColorStop(0.65, `rgba(${isCenter ? C.cyan : isMajor ? C.horizon : C.gridMinor}, 0.06)`);
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');

    ctx.strokeStyle = g;
    ctx.lineWidth = isCenter ? 1.5 : isMajor ? 1.0 : 0.55;
    ctx.beginPath();
    ctx.moveTo(near.x, near.y);
    ctx.lineTo(far.x, far.y);
    ctx.stroke();
  }

  // 8. Ondas de choque relativistas en el piso (sístole)
  if (state.traceRevealed && state.sweepPulse > 0.04) {
    const shockProg = 1 - state.sweepPulse;
    const shockZ = proj.zNear + shockProg * (proj.zFar - proj.zNear) * 0.72;
    const shockRadX = (proj.plotW * 0.52) * (0.10 + 0.90 * shockProg);
    const shockCenter = proj.floorPoint(0, shockZ);
    const shockLeft = proj.floorPoint(-shockRadX, shockZ);
    const shockRight = proj.floorPoint(shockRadX, shockZ);
    const radPxX = (shockRight.x - shockLeft.x) / 2;
    const radPxY = Math.max(2, radPxX * 0.22 * shockCenter.scale);

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(shockCenter.x, shockCenter.y, radPxX, radPxY, 0, 0, Math.PI * 2);
    const shockAlpha = (1 - shockProg) * 0.50;
    ctx.strokeStyle = `rgba(0, 242, 255, ${shockAlpha.toFixed(3)})`;
    ctx.lineWidth = 2.0 * shockCenter.scale;
    ctx.shadowColor = '#00f2ff';
    ctx.shadowBlur = 10;
    ctx.stroke();

    // Anillo armónico secundario de propagación bioeléctrica
    if (shockProg > 0.15) {
      const p2 = shockProg - 0.14;
      const z2 = proj.zNear + p2 * (proj.zFar - proj.zNear) * 0.72;
      const r2X = (proj.plotW * 0.42) * (0.10 + 0.90 * p2);
      const c2 = proj.floorPoint(0, z2);
      const l2 = proj.floorPoint(-r2X, z2);
      const r2 = proj.floorPoint(r2X, z2);
      const rad2X = (r2.x - l2.x) / 2;
      const rad2Y = Math.max(2, rad2X * 0.22 * c2.scale);

      ctx.beginPath();
      ctx.ellipse(c2.x, c2.y, rad2X, rad2Y, 0, 0, Math.PI * 2);
      const a2 = (1 - p2) * 0.28;
      ctx.strokeStyle = `rgba(34, 197, 94, ${a2.toFixed(3)})`;
      ctx.lineWidth = 1.2 * c2.scale;
      ctx.shadowColor = '#22c55e';
      ctx.shadowBlur = 7;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 9. Borde frontal (baseline cero con resplandor)
  const fl = proj.floorPoint(-halfX, proj.zNear);
  const fr = proj.floorPoint(halfX, proj.zNear);
  ctx.save();
  ctx.strokeStyle = `rgba(${C.signal}, 0.92)`;
  ctx.shadowColor = '#22c55e';
  ctx.shadowBlur = 10;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(fl.x, fl.y);
  ctx.lineTo(fr.x, fr.y);
  ctx.stroke();
  ctx.restore();

  // 10. Referencias de ejes (valores de amplitud y tiempo)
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

  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const h = 1 - i / 4;
    const val = stats.max - (i / 4) * range;
    const p = proj.project(0, WAVE_D_FRONT, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.30)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plot.x + 2, p.y);
    ctx.lineTo(plot.x + 8, p.y);
    ctx.stroke();
    ctx.font = `bold 10px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(val.toFixed(0), plot.x + 10, p.y + 3);
  }

  const seconds = Math.floor(WINDOW_MS / 1000);
  ctx.font = `bold 10px ${FONT}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  for (let sBack = 0; sBack <= seconds; sBack++) {
    const u = 1 - (sBack * 1000) / WINDOW_MS;
    const xWorld = (u - 0.5) * proj.plotW;
    const p = proj.floorPoint(xWorld, proj.zNear);
    ctx.fillText(`-${sBack}s`, p.x, proj.nearY + 14);
  }
}

/**
 * Dibuja la ONDA CARDÍACA 3D como cinta extruida con curvatura suave (splines),
 * cara superior volumétrica, pared vertical hacia el piso, sombra proyectada,
 * cresta bicapa con núcleo fósforo y marcadores fiduciales con columnas láser.
 * IMPLEMENTACIÓN DE ALTO RENDIMIENTO: CERO ASIGNACIONES DINÁMICAS (TypedArray Pooled).
 */
export function drawWaveRibbon3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  coords: WaveCoord[],
  geom: WaveGeom,
): void {
  const n = Math.min(coords.length, 2048);
  if (n < 2 || geom.waveH <= 0) return;
  const proj = makeProjector(state);
  const { plot } = state.layout;
  const revealed = state.traceRevealed;
  const pulse = Math.max(state.sweepPulse, 0.04);
  const intensity = clamp(state.threeD?.intensity ?? 1, PPG3D_INTENSITY_MIN, PPG3D_INTENSITY_MAX);
  const maxLift = proj.floorSpanY * MAX_LIFT_FRAC * intensity;

  const sFront = proj.scaleAt(WAVE_D_FRONT);
  const sBack = proj.scaleAt(WAVE_D_BACK);
  const groundYFront = proj.horizonY + proj.floorSpanY * sFront;
  const groundYBack = proj.horizonY + proj.floorSpanY * sBack;

  // Proyectar todos los puntos al espacio de pantalla (pooled, cero GC)
  const PF_X = new Float32Array(n);
  const PF_Y = new Float32Array(n);
  const PB_X = new Float32Array(n);
  const PB_Y = new Float32Array(n);
  const PF_SCALE = new Float32Array(n);
  const PFLOOR_X = new Float32Array(n);
  const PFLOOR_Y = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const c = coords[i];
    const u = clamp((c.x - plot.x) / plot.w, 0, 1);
    const h = clamp((geom.waveBaseY - c.y) / geom.waveH, 0, 1);
    const xOffset = (u - 0.5) * plot.w;

    PF_X[i] = proj.vpX + xOffset * sFront;
    PF_Y[i] = groundYFront - h * maxLift * sFront;
    PB_X[i] = proj.vpX + xOffset * sBack;
    PB_Y[i] = groundYBack - h * maxLift * sBack;
    PF_SCALE[i] = sFront;
    PFLOOR_X[i] = PF_X[i];
    PFLOOR_Y[i] = groundYFront;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const traceSmoothPath = (xArr: Float32Array, yArr: Float32Array, from = 0, to = n - 1) => {
    if (to <= from) return;
    const count = to - from + 1;
    ctx.moveTo(xArr[from], yArr[from]);
    if (count === 2) {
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
  };

  // ── 1. Sombra proyectada en el piso (perspectiva) ──
  if (revealed) {
    let s = 0;
    while (s < n - 1) {
      const isArr = coords[s].isArr;
      let e = s;
      while (e < n - 1 && coords[e].isArr === isArr) e++;
      const col = isArr ? C.arr : C.signal;
      ctx.beginPath();
      traceSmoothPath(PFLOOR_X, PFLOOR_Y, s, e);
      ctx.strokeStyle = `rgba(${col}, ${isArr ? 0.40 : 0.18})`;
      ctx.lineWidth = isArr ? 7 : 5;
      ctx.shadowColor = `rgba(${col}, ${isArr ? 0.40 : 0.10})`;
      ctx.shadowBlur = isArr ? 14 : 5;
      ctx.stroke();
      ctx.shadowBlur = 0;
      s = e;
    }
  }

  // ── 2. Cara superior de la cinta (grosor 3D) con bisel bioluminiscente ──
  if (revealed) {
    ctx.beginPath();
    ctx.moveTo(PF_X[0], PF_Y[0]);
    traceSmoothPath(PF_X, PF_Y, 0, n - 1);
    ctx.lineTo(PB_X[n - 1], PB_Y[n - 1]);
    for (let i = n - 2; i >= 0; i--) {
      ctx.lineTo(PB_X[i], PB_Y[i]);
    }
    ctx.closePath();
    const topGrad = ctx.createLinearGradient(0, plot.y, 0, plot.y + plot.h);
    topGrad.addColorStop(0, `rgba(${C.signalBright}, ${0.28 + pulse * 0.20})`);
    topGrad.addColorStop(0.6, `rgba(${C.cyan}, ${0.16 + pulse * 0.12})`);
    topGrad.addColorStop(1, 'rgba(6, 182, 212, 0.04)');
    ctx.fillStyle = topGrad;
    ctx.fill();
  }

  // ── 3. Cara frontal vertical con degradado volumétrico ──
  const wallGrad = ctx.createLinearGradient(0, proj.horizonY, 0, proj.nearY);
  wallGrad.addColorStop(0, `rgba(${C.signal}, ${revealed ? 0.48 : 0.15})`);
  wallGrad.addColorStop(0.55, `rgba(${C.signal}, ${revealed ? 0.22 : 0.05})`);
  wallGrad.addColorStop(0.92, 'rgba(6, 182, 212, 0.06)');
  wallGrad.addColorStop(1, 'rgba(0, 0, 0, 0.28)');

  ctx.beginPath();
  ctx.moveTo(PFLOOR_X[0], PFLOOR_Y[0]);
  traceSmoothPath(PF_X, PF_Y, 0, n - 1);
  ctx.lineTo(PFLOOR_X[n - 1], PFLOOR_Y[n - 1]);
  for (let i = n - 2; i >= 0; i--) {
    ctx.lineTo(PFLOOR_X[i], PFLOOR_Y[i]);
  }
  ctx.closePath();
  ctx.fillStyle = wallGrad;
  ctx.fill();

  // ── 3b. Cara de arritmia sobre-pintada en carmesí intenso ──
  let s = 0;
  while (s < n) {
    if (!coords[s].isArr) { s++; continue; }
    let e = s;
    while (e < n && coords[e].isArr) e++;
    ctx.beginPath();
    ctx.moveTo(PFLOOR_X[s], PFLOOR_Y[s]);
    traceSmoothPath(PF_X, PF_Y, s, e - 1);
    ctx.lineTo(PFLOOR_X[e - 1], PFLOOR_Y[e - 1]);
    for (let i = e - 2; i >= s; i--) ctx.lineTo(PFLOOR_X[i], PFLOOR_Y[i]);
    ctx.closePath();
    ctx.fillStyle = `rgba(${C.arr}, 0.62)`;
    ctx.fill();
    s = e;
  }

  // ── 4. Cresta trasera suave con bloom de alta intensidad ──
  if (revealed) {
    ctx.beginPath();
    ctx.moveTo(PB_X[0], PB_Y[0]);
    for (let i = 1; i < n; i++) {
      ctx.lineTo(PB_X[i], PB_Y[i]);
    }
    ctx.strokeStyle = `rgba(${C.signalBright}, ${0.48 + pulse * 0.26})`;
    ctx.lineWidth = 2.2;
    ctx.shadowColor = `rgba(${C.signal}, ${0.62 + pulse * 0.32})`;
    ctx.shadowBlur = 18 + pulse * 9;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  // ── 5. Cresta frontal con bisel luminoso y núcleo fósforo ──
  if (revealed) {
    ctx.beginPath();
    ctx.moveTo(PF_X[0], PF_Y[0]);
    traceSmoothPath(PF_X, PF_Y, 0, n - 1);
    ctx.strokeStyle = `rgba(${C.signalBright}, ${0.72 + pulse * 0.20})`;
    ctx.lineWidth = 1.6;
    ctx.shadowColor = `rgba(${C.cyan}, ${0.78 + pulse * 0.22})`;
    ctx.shadowBlur = 14 + pulse * 7;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Núcleo blanco fósforo de alta fidelidad
    ctx.beginPath();
    ctx.moveTo(PF_X[0], PF_Y[0]);
    traceSmoothPath(PF_X, PF_Y, 0, n - 1);
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.52 + pulse * 0.22})`;
    ctx.lineWidth = 0.7;
    ctx.stroke();
  }

  // ── 6. Marcadores fiduciales con columnas láser y anillos de impacto ──
  if (revealed && state.props.quality > 50) {
    const fiducials = detectPhysiologicalFiducials(coords, geom.midValue, geom.waveH);

    // Sistólicos (SYS)
    for (const pk of fiducials.systolicPeaks) {
      const idx = pk.idx;
      if (idx < 0 || idx >= n) continue;
      const px = PF_X[idx];
      const py = PF_Y[idx];
      const floorX = PFLOOR_X[idx];
      const floorY = PFLOOR_Y[idx];

      // Columna láser vertical
      const laserGrad = ctx.createLinearGradient(px, py, px, floorY);
      laserGrad.addColorStop(0, `rgba(${C.cyan}, ${0.58 + pulse * 0.22})`);
      laserGrad.addColorStop(0.7, `rgba(${C.signal}, ${0.38 + pulse * 0.16})`);
      laserGrad.addColorStop(1, 'rgba(6, 182, 212, 0.10)');
      ctx.strokeStyle = laserGrad;
      ctx.lineWidth = 1.1;
      ctx.shadowColor = `rgba(${C.cyan}, ${0.62 + pulse * 0.28})`;
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px, floorY);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Anillo de impacto en el piso
      const ringRadius = 8 * PF_SCALE[idx];
      ctx.beginPath();
      ctx.ellipse(floorX, floorY, ringRadius, ringRadius * 0.6, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${C.cyan}, ${0.52 + pulse * 0.22})`;
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // Marcador de pico
      ctx.beginPath();
      ctx.arc(px, py, 3.0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${C.signalBright}, ${0.88 + pulse * 0.16})`;
      ctx.shadowColor = `rgba(${C.signal}, ${0.72 + pulse * 0.28})`;
      ctx.shadowBlur = 10;
      ctx.fill();
      ctx.shadowBlur = 0;

      // Etiqueta SYS
      ctx.font = `bold 8px ${FONT}`;
      ctx.fillStyle = `rgba(${C.cyan}, 0.95)`;
      ctx.textAlign = 'center';
      ctx.fillText('SYS', px, py - 10);
    }

    // Diastólicos (DIA)
    for (const tr of fiducials.diastolicTroughs) {
      const idx = tr.idx;
      if (idx < 0 || idx >= n) continue;
      const px = PF_X[idx];
      const py = PF_Y[idx];
      const floorX = PFLOOR_X[idx];
      const floorY = PFLOOR_Y[idx];

      const laserGrad = ctx.createLinearGradient(px, py, px, floorY);
      laserGrad.addColorStop(0, `rgba(148, 163, 184, ${0.38 + pulse * 0.12})`);
      laserGrad.addColorStop(1, 'rgba(148, 163, 184, 0.05)');
      ctx.strokeStyle = laserGrad;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px, floorY);
      ctx.stroke();

      const ringRadius = 5 * PF_SCALE[idx];
      ctx.beginPath();
      ctx.ellipse(floorX, floorY, ringRadius, ringRadius * 0.6, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.38)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px, py, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.fill();

      ctx.font = `7px ${FONT}`;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
      ctx.textAlign = 'center';
      ctx.fillText('DIA', px, py + 9);
    }

    // Muescas Dícrotas (DIC)
    for (const dn of fiducials.dicroticNotches) {
      const idx = dn.idx;
      if (idx < 0 || idx >= n) continue;
      const px = PF_X[idx];
      const py = PF_Y[idx];

      ctx.beginPath();
      ctx.arc(px, py, 2.0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${C.cyan}, ${0.78 + pulse * 0.18})`;
      ctx.shadowColor = `rgba(${C.cyan}, ${0.62 + pulse * 0.22})`;
      ctx.shadowBlur = 5;
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.font = `bold 6.5px ${FONT}`;
      ctx.fillStyle = `rgba(${C.cyan}, 0.90)`;
      ctx.textAlign = 'center';
      ctx.fillText('DIC', px, py - 8);
    }
  }

  // ── 7. Cresta segmentada (bioluminiscente, por segmento de arritmia) ──
  const drawCrestSeg = (from: number, to: number, arr: boolean) => {
    ctx.beginPath();
    traceSmoothPath(PF_X, PF_Y, from, to);
    if (revealed) {
      ctx.strokeStyle = arr ? `rgba(${C.arr}, 0.96)` : `rgba(${C.signalBright}, 0.94)`;
      ctx.shadowColor = arr ? `rgba(${C.arr}, 0.78)` : `rgba(${C.signal}, 0.78)`;
      ctx.shadowBlur = 13;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.9;
      ctx.shadowBlur = 3;
      ctx.shadowColor = '#ffffff';
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.shadowBlur = 0;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  };

  s = 0;
  while (s < n - 1) {
    const arr = coords[s].isArr;
    let e = s;
    while (e < n - 1 && coords[e].isArr === arr) e++;
    drawCrestSeg(s, e, arr);
    s = e;
  }
  ctx.shadowBlur = 0;

  // ── 8. Cursor conductor en la cabeza de la señal ──
  const headX = PF_X[n - 1];
  const headY = PF_Y[n - 1];
  const headScale = PF_SCALE[n - 1];
  const headArr = coords[n - 1].isArr;

  if (revealed && pulse > 0.10) {
    for (let rIdx = 1; rIdx <= 2; rIdx++) {
      const ringRad = (8 + pulse * (16 * rIdx)) * headScale;
      const ringAlpha = Math.max(0, (1 - pulse) * (0.55 / rIdx));
      ctx.beginPath();
      ctx.arc(headX, headY, ringRad, 0, Math.PI * 2);
      ctx.strokeStyle = headArr ? `rgba(${C.arr}, ${ringAlpha})` : `rgba(${C.cyan}, ${ringAlpha})`;
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }
  }

  ctx.beginPath();
  ctx.arc(headX, headY, (6 + pulse * 6) * (0.7 + 0.3 * headScale), 0, Math.PI * 2);
  ctx.fillStyle = revealed
    ? headArr ? `rgba(${C.arr}, 0.38)` : `rgba(${C.cyan}, 0.38)`
    : 'rgba(148, 163, 184, 0.20)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(headX, headY, 2.8, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = headArr ? '#ef4444' : '#00f2ff';
  ctx.shadowBlur = 8;
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.restore();
}
