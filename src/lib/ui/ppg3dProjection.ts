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
import { traceMeasuredPath } from './measuredTrace';
import { WINDOW_MS, type PpgRenderState } from './ppgCanvasRenderer';
import type { FingerSilhouette } from './fingerSilhouetteTracker';
import { HeartSdfRenderer } from './heartSdf';
import {
  WELL_VEIL,
  deriveWellGuide,
  drawWellFingerprintGuide,
  drawWellGuideText,
  wellVeilAt,
} from './fingerPlacementOverlay';

/** Fuente monoespaciada (misma familia que el renderer 2D). */
const FONT = '"SF Mono", Consolas, "Roboto Mono", monospace';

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
  project: (u: number, d: number, h: number) => ProjPoint;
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
const HORIZON_FRAC = 0.08; // horizonte más alto → piso (grilla) más grande
const NEAR_MARGIN_PX = 30; // sitio para el tacograma + etiquetas de tiempo del eje
const MAX_LIFT_FRAC = 0.62; // altura máx. de la onda como fracción del piso visible
// Banda de profundidad que ocupa la cinta de onda (grosor 3D real del trazo).
const WAVE_D_FRONT = 0.05;
const WAVE_D_BACK = 0.17;

// Paleta local (evita import de valores desde el renderer → sin ciclo en runtime).
const C = {
  signal: '126, 224, 180', // verde ECG (identidad de la señal)
  signalBright: '178, 240, 202',
  arr: '239, 92, 72',
  cyan: '226, 176, 122', // ámbar suave en vez de cian
  horizon: '240, 184, 112',
  gridMinor: '198, 176, 146', // papel milimetrado cálido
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

  const project = (u: number, d: number, h: number): ProjPoint => {
    const s = scaleAt(d);
    const x = vpX + (u - 0.5) * plot.w * s;
    const groundY = horizonY + floorSpanY * s; // s=1 → nearY ; s→0 → horizonY
    const y = groundY - h * maxLift * s;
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
export function drawGrid3DBackdrop(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { plot } = state.layout;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  const floor = ctx.createLinearGradient(0, plot.y, 0, plot.y + plot.h);
  floor.addColorStop(0, '#17120f');
  floor.addColorStop(.46, '#241c16');
  floor.addColorStop(.69, '#1a1d18');
  floor.addColorStop(1, '#0b0908');
  ctx.fillStyle = floor;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  ctx.strokeStyle = '#5a4a3a';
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
  ctx.strokeStyle = `rgba(${C.gridMinor}, 0.35)`;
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
    const g = ctx.createLinearGradient(near.x, near.y, far.x, far.y);
    g.addColorStop(0, `rgba(${C.gridMinor}, ${isMajor ? 0.48 : 0.25})`);
    g.addColorStop(1, `rgba(${C.gridMinor}, 0.05)`);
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
  drawGridReferences3D(ctx, proj, plot, state.amplitudeStats, state.windowMs ?? WINDOW_MS);

  ctx.restore();
}

/** Etiquetas numéricas de los ejes: amplitud (a.u.) a la izquierda y tiempo (-Ns) al frente. */
function drawGridReferences3D(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  plot: { x: number; y: number; w: number; h: number },
  stats: { min: number; max: number; range: number },
  windowMs: number,
): void {
  const range = stats.range > 1 ? stats.range : 1;

  // Escala de amplitud (unidades PPG) en el lado izquierdo, alturas h = 1..0.
  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const h = 1 - i / 4;
    const val = stats.max - (i / 4) * range;
    const p = proj.project(0, WAVE_D_FRONT, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plot.x + 2, p.y);
    ctx.lineTo(plot.x + 8, p.y);
    ctx.stroke();
    ctx.font = `bold 10px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(val.toFixed(0), plot.x + 10, p.y + 3);
  }

  // Marcas de tiempo en el borde cercano (-0s … -Ns); lo reciente a la derecha.
  const seconds = Math.floor(windowMs / 1000);
  ctx.font = `bold 10px ${FONT}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  for (let sBack = 0; sBack <= seconds; sBack++) {
    const u = 1 - (sBack * 1000) / windowMs;
    const xWorld = (u - 0.5) * proj.plotW;
    const p = proj.floorPoint(xWorld, proj.zNear);
    ctx.textAlign = sBack === 0 ? 'right' : sBack === seconds ? 'left' : 'center';
    ctx.fillText(sBack === 0 ? '0 s' : `−${sBack} s`, p.x, proj.nearY + 13);
  }
}

/**
 * Dibuja la ONDA como cinta 3D extruida sobre el piso en perspectiva.
 * Consume las MISMAS `coords` honestas del render 2D — la forma, la amplitud y el
 * tiempo son idénticos; sólo cambia la proyección.
 */
export function drawWaveRibbon3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  coords: WaveCoord[],
  geom: WaveGeom,
): void {
  if (coords.length < 2 || geom.waveH <= 0) return;
  const proj = makeProjector(state);
  const { plot } = state.layout;
  const revealed = state.traceRevealed;

  // Amplitud normalizada honesta [0..1] desde la coord 2D (idéntica a la del 2D).
  const hOf = (c: WaveCoord) => clamp((geom.waveBaseY - c.y) / geom.waveH, 0, 1);
  const uOf = (c: WaveCoord) => clamp((c.x - plot.x) / plot.w, 0, 1);

  const Pf: ProjPoint[] = []; // cresta frontal (la onda honesta)
  const Pb: ProjPoint[] = []; // cresta trasera (grosor de la cinta)
  const Pfloor: ProjPoint[] = []; // huella en el piso (sombra)
  for (const c of coords) {
    const u = uOf(c);
    const h = hOf(c);
    Pf.push(proj.project(u, WAVE_D_FRONT, h));
    Pb.push(proj.project(u, WAVE_D_BACK, h));
    Pfloor.push(proj.project(u, WAVE_D_FRONT, 0));
  }
  const n = Pf.length;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 1) Sombra/huella en el piso segmentada por arritmia (normal=verde, arr=rojo).
  if (revealed) {
    let s = 0;
    while (s < n - 1) {
      const isArr = coords[s].isArr;
      let e = s;
      while (e < n - 1 && coords[e].isArr === isArr) e++;
      const col = isArr ? C.arr : C.signal;
      ctx.beginPath();
      ctx.moveTo(Pfloor[s].x, Pfloor[s].y);
      for (let i = s; i < e; i++) ctx.lineTo(Pfloor[i].x, Pfloor[i].y);
      ctx.strokeStyle = `rgba(${col}, ${isArr ? 0.35 : 0.12})`;
      ctx.lineWidth = isArr ? 8 : 6;
      ctx.shadowColor = `rgba(${col}, ${isArr ? 0.30 : 0.05})`;
      ctx.shadowBlur = isArr ? 12 : 0;
      ctx.stroke();
      ctx.shadowBlur = 0;
      s = e;
    }
  }

  // 1b) Rayos rojos de arritmia desde el piso hacia la fuga (punto de fuga vpX, horizonY).
  if (revealed) {
    for (let i = 0; i < n; i++) {
      if (!coords[i].isArr) continue;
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
    traceMeasuredPath(ctx, Pf);
    ctx.lineTo(Pb[n - 1].x, Pb[n - 1].y);
    traceMeasuredPath(ctx, Pb, 0, n - 1, true);
    ctx.closePath();
    ctx.fillStyle = `rgba(${C.signalBright}, 0.16)`;
    ctx.fill();
  }

  // 3) Cara frontal (pared vertical de la cresta al piso) con degradado.
  const wallGrad = ctx.createLinearGradient(0, proj.horizonY, 0, proj.nearY);
  wallGrad.addColorStop(0, `rgba(${C.signal}, ${revealed ? 0.18 : 0.08})`);
  wallGrad.addColorStop(1, `rgba(${C.signal}, 0.02)`);
  ctx.beginPath();
  ctx.moveTo(Pfloor[0].x, Pfloor[0].y);
  ctx.lineTo(Pf[0].x, Pf[0].y);
  traceMeasuredPath(ctx, Pf);
  for (let i = n - 1; i >= 0; i--) ctx.lineTo(Pfloor[i].x, Pfloor[i].y);
  ctx.closePath();
  ctx.fillStyle = wallGrad;
  ctx.fill();

  // 3b) Sobre-pintado rojo translúcido en segmentos de arritmia.
  let s = 0;
  while (s < n) {
    if (!coords[s].isArr) { s++; continue; }
    let e = s;
    while (e < n && coords[e].isArr) e++;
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
    traceMeasuredPath(ctx, Pb);
    ctx.strokeStyle = `rgba(${C.signal}, 0.28)`;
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
      // Halo en dos capas muy suaves, sin aristas.
      ctx.strokeStyle = arr ? `rgba(${C.arr}, 0.10)` : `rgba(${C.signal}, 0.10)`;
      ctx.lineWidth = 7.2;
      ctx.stroke();
      ctx.strokeStyle = arr ? `rgba(${C.arr}, 0.16)` : `rgba(${C.signal}, 0.18)`;
      ctx.lineWidth = 4.4;
      ctx.stroke();
      // Núcleo con glow suave: RESTAURA LA SOLTURA. Es un único stroke por
      // segmento (no por muestra), así que el coste sigue siendo acotado.
      ctx.shadowColor = arr ? `rgba(${C.arr}, 0.45)` : `rgba(${C.signal}, 0.5)`;
      ctx.shadowBlur = 4;
      ctx.strokeStyle = arr ? `rgba(${C.arr}, 0.95)` : `rgb(${C.signalBright})`;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.shadowBlur = 0;
    } else {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
      ctx.lineWidth = 1.6;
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

  // 6) Marcadores fiduciales con VALORES en tiempo real: picos máximos (SYS),
  //    valles mínimos (DIA), muesca dícrota (DIC) y etiquetas de arritmia (ARR).
  if (revealed && state.showAnnotations !== false) {
    const quality = state.props.quality ?? 0;
    ctx.textAlign = 'center';
    for (let i = 2; i < n - 2; i++) {
      const v = coords[i].val;
      const isArr = coords[i].isArr;
      const prev = coords[i - 1].val;
      const next = coords[i + 1].val;
      const prev2 = coords[i - 2].val;
      const next2 = coords[i + 2].val;
      const p = Pf[i];

      // Pico sistólico (máximo local) → punto + valor + etiqueta SYS/ARR.
      if (v > prev && v > next && v > prev2 && v > next2 && v > geom.midValue) {
        const r = 2.6 + p.scale * 1.6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isArr ? `rgb(${C.arr})` : '#ffffff';
        ctx.shadowColor = isArr ? `rgb(${C.arr})` : `rgb(${C.cyan})`;
        ctx.shadowBlur = 8;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.font = `bold 9px ${FONT}`;
        ctx.fillStyle = isArr ? `rgb(${C.arr})` : `rgb(${C.cyan})`;
        ctx.fillText(v.toFixed(1), p.x, p.y - 11);
        ctx.font = `7px ${FONT}`;
        ctx.fillStyle = isArr ? '#fecaca' : 'rgba(255, 255, 255, 0.75)';
        ctx.fillText(isArr ? 'ARR' : 'SYS', p.x, p.y - 21);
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
        ctx.font = `bold 9px ${FONT}`;
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(v.toFixed(1), p.x, p.y + 15);
        ctx.font = `7px ${FONT}`;
        ctx.fillText('DIA', p.x, p.y + 24);
      }

      // Muesca dícrota (DIC) → punto + etiqueta si la calidad es alta.
      const d1Curr = v - prev;
      const d1Next = next - v;
      if (d1Curr < 0 && d1Next > d1Curr && d1Next < 0 && v > geom.midValue) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(232, 186, 112, 0.6)';
        ctx.fill();
        if (quality > 70) {
          ctx.font = `7px ${FONT}`;
          ctx.fillStyle = 'rgba(232, 186, 112, 0.85)';
          ctx.fillText('DIC', p.x, p.y - 7);
        }
      }
    }
  }

  // 7) Halo pulsátil en la punta conductora (cresta más reciente).
  const head = Pf[n - 1];
  const headArr = coords[n - 1].isArr;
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

  ctx.restore();
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Suavizado C¹ para la retroiluminación: arranca sin salto y se asienta sin tirones. */
function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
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
const PREVIEW_D_NEAR_OPEN = 0.25;    // borde cercano con colocación óptima (más al fondo)
const PREVIEW_D_NEAR_CLOSED = 0.60;  // borde cercano sin contacto (plegada, más al fondo)
const PREVIEW_HALF_W_OPEN = 0.72;    // semiancho vs plot.w con colocación óptima
const PREVIEW_HALF_W_CLOSED = 0.12;  // semiancho vs plot.w sin contacto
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
): FloorPreviewGeometry {
  const proj = makeProjector(state);
  const { plot } = state.layout;
  const open = clamp(size, 0, 1);
  const dNear = PREVIEW_D_NEAR_CLOSED + (PREVIEW_D_NEAR_OPEN - PREVIEW_D_NEAR_CLOSED) * open;
  const zRange = proj.zFar - proj.zNear;
  const zn = proj.zNear + dNear * zRange;
  const zf = proj.zNear + PREVIEW_D_FAR * zRange;
  const halfFrac = PREVIEW_HALF_W_CLOSED + (PREVIEW_HALF_W_OPEN - PREVIEW_HALF_W_CLOSED) * open;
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
  /**
   * Mórfico dedo→corazón [0..1]: 0 = contorno del dedo (siempre), 1 = corazón
   * del tamaño de la yema. Sólo debe tender a 1 con captura ÓPTIMA y silueta
   * real; es PRESENTACIÓN (no mide ni decide). En 0 el render es idéntico al previo.
   */
  heartMorph?: number;
  /**
   * Escala del latido del corazón (1 = sin latido). Alimentada por la envolvente
   * de picos REALES para el destello (glow).
   */
  beatScale?: number;
  /**
   * Onda de pulso REAL normalizada [0..1] (0 diástole, 1 sístole). Deforma el
   * corazón siguiendo la morfología real del pulso del usuario.
   */
  pulseWave?: number;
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
  /** Clave estable para la caché Path2D; sólo el perfil anatómico la tiene. */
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
  };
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

// === Corazón: geometría paramétrica y mórfico dedo→corazón =====================
//
// Cuando la captura es ÓPTIMA (adquisición READY / colocación LOCKED) y existe una
// silueta REAL del dedo, la ventana adopta la forma de un corazón del TAMAÑO de la
// yema medida. Es PRESENTACIÓN pura: no mide, no decide, no inventa latidos — el
// pulso procede del `sweepPulse` del render, disparado por picos REALES del router.
//
// Curva canónica (MathWorld "Heart Curve", forma paramétrica clx):
//   x(t) = 16 sin³t,  y(t) = 13 cos t − 5 cos 2t − 2 cos 3t − cos 4t,  t∈[0,2π].
// Se invierte Y para el espacio de pantalla (origen arriba).

/** Punto 2D en el plano de la ventana (coordenadas de pantalla CSS). */
export interface HeartPoint { x: number; y: number; }

/** Fracción de la caja del dedo que ocupa el corazón (tamaño yema) al ajustarlo. */
const HEART_FIT_FRAC = 0.92;
/** Escala sutil del latido (fracción del tamaño) amplificada por el pulso real [0..1]. */
export const HEART_BEAT_SCALE = 0.055;
/** Amplitud MÁXIMA de deformación del corazón en sístole (∝ onda de pulso real). */
export const HEART_BEAT_AMP = 0.10;
/** Opacidad máxima del destello interior del corazón en el pico del latido real. */
export const HEART_BEAT_GLOW_MAX = 0.5;
/** Muestras del contorno mórfico (subset del muestreo del dedo para coste acotado). */
const HEART_MORPH_SAMPLES = 56;

/**
 * Polígono cerrado de un corazón FRONTAL en coordenadas de pantalla, centrado en
 * (cx,cy) y con semianchos (halfW, halfH). `samples` puntos equidistribuidos en t.
 * El eje Y se invierte (13cos t... es "arriba" en matemáticas → arriba en pantalla).
 */
export function heartScreenPolygon(
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  samples = HEART_MORPH_SAMPLES,
): HeartPoint[] {
  const n = Math.max(12, Math.round(samples));
  const pts: HeartPoint[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const s = Math.sin(t);
    const hx = 16 * s * s * s;
    const hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    // hx∈[-16,16] → [-1,1]; hy∈[-17,12] → invertimos y normalizamos por 17.
    pts.push({ x: cx + (hx / 16) * halfW, y: cy - (hy / 17) * halfH });
  }
  return pts;
}

/** Polígono cerrado de prueba (anillo) usado por los tests de mórfico. */
function signedArea2(poly: HeartPoint[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

/** Longitud del contorno cerrado. */
function polygonPerimeter(poly: HeartPoint[]): number {
  let len = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    len += Math.hypot(q.x - p.x, q.y - p.y);
  }
  return len;
}

/**
 * Remuestrea un polígono cerrado a `n` puntos equidistribuidos por LONGITUD DE ARCO
 * (no por índice). Así el contorno del dedo (muestreado por filas, densidad
 * irregular) y el del corazón (paramétrico, uniforme) comparten parametrización y
 * el mórfico no retuerce la forma.
 */
export function resampleClosedPolygon(poly: HeartPoint[], n: number): HeartPoint[] {
  const count = Math.max(3, Math.round(n));
  if (poly.length === 0) return [];
  if (poly.length === 1) return new Array(count).fill(poly[0]).map((p) => ({ x: p.x, y: p.y }));
  const total = polygonPerimeter(poly);
  if (total <= 1e-9) return new Array(count).fill(poly[0]).map((p) => ({ x: p.x, y: p.y }));
  const step = total / count;
  const out: HeartPoint[] = [];
  let segIdx = 0;
  let segStart = poly[0];
  let segEnd = poly[1 % poly.length];
  let segLen = Math.hypot(segEnd.x - segStart.x, segEnd.y - segStart.y);
  let acc = 0;
  for (let k = 0; k < count; k++) {
    const target = k * step;
    while (acc + segLen < target && segIdx < poly.length) {
      acc += segLen;
      segIdx++;
      segStart = poly[segIdx % poly.length];
      segEnd = poly[(segIdx + 1) % poly.length];
      segLen = Math.hypot(segEnd.x - segStart.x, segEnd.y - segStart.y);
    }
    const t = segLen > 1e-9 ? (target - acc) / segLen : 0;
    out.push({ x: segStart.x + (segEnd.x - segStart.x) * t, y: segStart.y + (segEnd.y - segStart.y) * t });
  }
  return out;
}

/**
 * ALINEA el polígono `poly` (remuestreado) al `ref` para el mórfico: elige el
 * desplazamiento cíclico que minimiza la suma de distancias cuadradas a `ref`.
 * Evita que el mórfico "gire" la forma (corazón invertido) al pasar de dedo a
 * corazón, que tienen puntos de arranque distintos.
 */
export function alignClosedPolygon(poly: HeartPoint[], ref: HeartPoint[]): HeartPoint[] {
  const n = Math.min(poly.length, ref.length);
  if (n === 0) return poly.slice();
  let bestShift = 0;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let shift = 0; shift < n; shift++) {
    let cost = 0;
    for (let i = 0; i < n; i++) {
      const a = ref[i];
      const b = poly[(i + shift) % n];
      cost += (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y);
    }
    if (cost < bestCost) { bestCost = cost; bestShift = shift; }
  }
  const out = new Array<HeartPoint>(n);
  for (let i = 0; i < n; i++) out[i] = poly[(i + bestShift) % n];
  return out;
}

/**
 * Mórfico cerrado dedo→corazón: remuestrea ambos a `samples` puntos por arco,
 * respeta el SENTIDO (orientación) para que no se crucen, alinea el arranque y
 * mezcla con `t` [0..1]. Devuelve el polígono resultante (mismo nº de puntos).
 */
export function morphFingerToHeart(
  fingerPoly: HeartPoint[],
  heartPoly: HeartPoint[],
  t: number,
  samples = HEART_MORPH_SAMPLES,
): HeartPoint[] {
  const m = clamp(t, 0, 1);
  const finger = resampleClosedPolygon(fingerPoly, samples);
  let heart = resampleClosedPolygon(heartPoly, samples);
  if (finger.length < 3 || heart.length < 3) return heart;
  // Sentido: si difieren, invierte el corazón para que el barrido no se autocruce.
  if (Math.sign(signedArea2(finger)) !== Math.sign(signedArea2(heart))) {
    heart = heart.slice().reverse();
  }
  const aligned = alignClosedPolygon(heart, finger);
  const out = new Array<HeartPoint>(finger.length);
  for (let i = 0; i < finger.length; i++) {
    out[i] = {
      x: finger[i].x + (aligned[i].x - finger[i].x) * m,
      y: finger[i].y + (aligned[i].y - finger[i].y) * m,
    };
  }
  return out;
}

/** Escala un polígono cerrado respecto a su centroide (para el latido sutil). */
export function scalePolygonAboutCentroid(poly: HeartPoint[], scale: number): HeartPoint[] {
  if (poly.length === 0) return poly;
  let cx = 0;
  let cy = 0;
  for (const p of poly) { cx += p.x; cy += p.y; }
  cx /= poly.length; cy /= poly.length;
  return poly.map((p) => ({ x: cx + (p.x - cx) * scale, y: cy + (p.y - cy) * scale }));
}

/** Vuelca un polígono cerrado al contexto (o a un Path2D) sin asignar en el bucle. */
export function tracePolygonSink(sink: FingerOutlineSink, poly: HeartPoint[]): void {
  if (poly.length === 0) return;
  sink.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) sink.lineTo(poly[i].x, poly[i].y);
  sink.closePath();
}

/** Muestrea el contorno del perfil del dedo como polígono de pantalla (para mórfico). */
export function sampleFingerProfilePolygon(
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  profile: FingerProfile,
  samples = HEART_MORPH_SAMPLES,
): HeartPoint[] {
  const zRange = zf - zn;
  const vTop = clamp(profile.vTop, 0, 1);
  const vBottom = clamp(profile.vBottom, vTop, 1);
  const zNear = proj.zNear;
  const xAt = (u: number, z: number): number => proj.vpX + (u - 0.5) * 2 * halfW * (zNear / z);
  const yAt = (z: number): number => proj.horizonY + proj.floorSpanY * (zNear / z);
  const pts: HeartPoint[] = [];
  // Lado derecho: ápice → base.
  for (let i = 0; i <= samples; i++) {
    const v = vTop + (vBottom - vTop) * (i / samples);
    const z = zn + (1 - v) * zRange;
    pts.push({ x: xAt(profile.rightAt(v), z), y: yAt(z) });
  }
  // Base: arco suave.
  const rB = profile.rightAt(vBottom);
  const lB = profile.leftAt(vBottom);
  const wB = Math.max(0, rB - lB);
  if (wB > 0.0015) {
    const cu = (rB + lB) * 0.5;
    const capDepth = Math.max(0.004, (vBottom - vTop) * 0.05);
    for (let i = 1; i <= 6; i++) {
      const a = (i / 6) * Math.PI;
      const u = cu + Math.cos(a) * wB * 0.5;
      const v = vBottom + Math.sin(a) * capDepth;
      const z = zn + (1 - v) * zRange;
      pts.push({ x: xAt(u, z), y: yAt(z) });
    }
  }
  // Lado izquierdo: base → ápice.
  for (let i = samples; i >= 0; i--) {
    const v = vTop + (vBottom - vTop) * (i / samples);
    const z = zn + (1 - v) * zRange;
    pts.push({ x: xAt(profile.leftAt(v), z), y: yAt(z) });
  }
  return pts;
}

/** Caja envolvente {minX,minY,maxX,maxY} de un polígono. */
function polygonBounds(poly: HeartPoint[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Devuelve el polígono de la ventana para el `heartMorph` dado:
 *  - t≤0.001 → null (se usa el trazado anatómico/medido de siempre).
 *  - 0<t<1   → mórfico dedo→corazón (mismo nº de puntos, alineado).
 *  - t≥0.999 → corazón puro, dimensionado a la caja del dedo (tamaño yema).
 * Late con `beatScale` (1 = sin latido) escalando el corazón alrededor de su
 * centroide — el pulso procede del render, no de un reloj interno.
 */
export function computeHeartWindowPolygon(
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  profile: FingerProfile,
  heartMorph: number,
  beatScale: number,
): HeartPoint[] | null {
  const t = clamp(heartMorph, 0, 1);
  if (t <= 0.001) return null;
  // Guarda ante geometría degenerada (colapso de layout): sin corazón si no hay
  // plano válido — evita polígonos puntuales o NaN.
  if (!(halfW > 0) || !(zf > zn) || !Number.isFinite(halfW + zn + zf)) return null;
  // Atajo de reposo (t≈1): el corazón está plenamente formado, así que no hace
  // falta el mórfico O(n²) (remuestreo + alineación): se muestrea la caja del dedo
  // (barato) y se ajusta el corazón a ella. Sólo en la transición (0<t<1) interpola.
  if (t < 0.999) {
    const fingerPoly = sampleFingerProfilePolygon(proj, halfW, zn, zf, profile, HEART_MORPH_SAMPLES);
    const fb = polygonBounds(fingerPoly);
    if (!(fb.maxX - fb.minX > 0.5) || !(fb.maxY - fb.minY > 0.5)) return null;
    const heartPoly = fitHeartToBox(fb);
    const morphed = morphFingerToHeart(fingerPoly, heartPoly, t, HEART_MORPH_SAMPLES);
    const effScale = 1 + (beatScale - 1) * t;
    return Math.abs(effScale - 1) > 1e-4 ? scalePolygonAboutCentroid(morphed, effScale) : morphed;
  }
  const fingerPoly = sampleFingerProfilePolygon(proj, halfW, zn, zf, profile, HEART_MORPH_SAMPLES);
  const b = polygonBounds(fingerPoly);
  if (!(b.maxX - b.minX > 0.5) || !(b.maxY - b.minY > 0.5)) return null;
  const heartPoly = fitHeartToBox(b);
  return Math.abs(beatScale - 1) > 1e-4 ? scalePolygonAboutCentroid(heartPoly, beatScale) : heartPoly;
}

/** Ajusta un corazón unitario a la caja `{minX,minY,maxX,maxY}` preservando su forma. */
function fitHeartToBox(box: { minX: number; minY: number; maxX: number; maxY: number }): HeartPoint[] {
  const boxW = box.maxX - box.minX;
  const boxH = box.maxY - box.minY;
  const cx = (box.minX + box.maxX) * 0.5;
  const cy = (box.minY + box.maxY) * 0.5;
  const unit = heartScreenPolygon(0, 0, 1, 1, HEART_MORPH_SAMPLES);
  const ub = polygonBounds(unit);
  const uw = Math.max(1e-6, ub.maxX - ub.minX);
  const uh = Math.max(1e-6, ub.maxY - ub.minY);
  const ucx = (ub.minX + ub.maxX) * 0.5;
  const ucy = (ub.minY + ub.maxY) * 0.5;
  const scale = Math.min((boxW * HEART_FIT_FRAC) / uw, (boxH * HEART_FIT_FRAC) / uh);
  return unit.map((p) => ({ x: cx + (p.x - ucx) * scale, y: cy + (p.y - ucy) * scale }));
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
  if (wB > 0.0015) {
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

function fingerPathKey(proj: Projector, halfW: number, zn: number, zf: number, samples: number): string {
  const q = (n: number) => Math.round(n * 100);
  return [proj.vpX, proj.horizonY, proj.floorSpanY, halfW, zn, zf, samples].map(q).join('|');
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
 * perfil medido se construye una vez por frame (cambia con la cámara) y se
 * reutiliza para fill/clip/stroke dentro del mismo frame.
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
  const path = new Path2D();
  traceFingerOutline(path, proj, halfW, zn, zf, profile, samples);
  return path;
}

/** Caché del Path2D del corazón ============================================= */
let heartSdf: HeartSdfRenderer | null = null;
function getHeartSdf(): HeartSdfRenderer | null {
  if (heartSdf === null) {
    try {
      heartSdf = new HeartSdfRenderer(256);
    } catch {
      heartSdf = null;
    }
  }
  return heartSdf;
}

const HEART_PATH_CACHE = new Map<string, Path2D>();
const HEART_PATH_CACHE_LIMIT = 6;
function heartPathSignature(
  proj: Projector,
  heartMorph: number,
  beatScale: number,
  morph: number,
  silhouetteRevision: number,
  halfW: number,
  zn: number,
  zf: number,
): string {
  const q = (n: number) => Math.round(n * 1000);
  // Incluye la proyección (vpX/horizonY/floorSpanY): cambian la POSICIÓN en
  // pantalla del corazón aunque halfW/zn/zf no varíen (p. ej. layout que conserva
  // el ancho pero cambia alto). Sin esto la caché devolvería un path rancio.
  return [
    q(heartMorph), q(beatScale), q(morph), silhouetteRevision,
    q(halfW), q(zn), q(zf), q(proj.vpX), q(proj.horizonY), q(proj.floorSpanY),
  ].join('|');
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
function drawFloorWarpedVideoToFinger(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement,
  geo: FloorPreviewGeometry,
  alpha: number,
  size: number,
): void {
  const { proj, quad, farY, nearY } = geo;
  if (source.videoWidth <= 0 || source.videoHeight <= 0) return;
  const screenH = Math.max(1, nearY - farY);
  const step = Math.max(2, screenH / 12);

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  for (let y = farY; y < nearY; y += step) {
    const y1 = Math.min(nearY, y + step);
    const v0 = geo.sourceVAt(y);
    const v1 = geo.sourceVAt(y1);
    const scale = Math.max(0, (y1 - proj.horizonY) / proj.floorSpanY);
    const left = proj.vpX - quad.halfW * scale;
    const width = quad.halfW * 2 * scale;
    const stripAlpha = alpha * (1 - wellVeilAt((v0 + v1) / 2, size)) * WELL_VEIL.VIDEO_ALPHA;
    if (stripAlpha <= 0.005) continue;
    ctx.globalAlpha = stripAlpha;
    // MDN Optimizing canvas: coords de destino ENTERAS evitan el anti-aliasing
    // de subpíxel. El solape de 1 px (en vez de 0.6) tapa costuras entre franjas
    // sin reintroducir fracciones.
    const dx = Math.round(left);
    const dy = Math.round(y);
    const dw = Math.max(1, Math.round(left + width) - dx);
    const dh = Math.max(1, Math.round(y1) - dy + 1);
    ctx.drawImage(
      source,
      0,
      v0 * source.videoHeight,
      source.videoWidth,
      Math.max(0.01, (v1 - v0) * source.videoHeight),
      dx,
      dy,
      dw,
      dh,
    );
  }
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
  wallL.addColorStop(0, `rgba(18, 13, 9, ${(0.70 * frameAlpha).toFixed(3)})`);
  wallL.addColorStop(1, `rgba(8, 5, 3, ${(0.90 * frameAlpha).toFixed(3)})`);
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
  wallR.addColorStop(0, `rgba(14, 10, 7, ${(0.70 * frameAlpha).toFixed(3)})`);
  wallR.addColorStop(1, `rgba(6, 4, 2, ${(0.90 * frameAlpha).toFixed(3)})`);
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
  wallFar.addColorStop(0, `rgba(22, 16, 11, ${(0.85 * frameAlpha).toFixed(3)})`);
  wallFar.addColorStop(1, `rgba(6, 4, 2, ${(0.95 * frameAlpha).toFixed(3)})`);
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
  ctx.strokeStyle = `rgba(198, 172, 140, ${(0.22 * frameAlpha).toFixed(3)})`;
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
  glint.addColorStop(0.42, `rgba(232, 186, 112, ${(0.04 * frameAlpha).toFixed(3)})`);
  glint.addColorStop(0.50, `rgba(255, 255, 255, ${(0.09 * frameAlpha).toFixed(3)})`);
  glint.addColorStop(0.58, `rgba(232, 186, 112, ${(0.03 * frameAlpha).toFixed(3)})`);
  glint.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = glint;
  ctx.fillRect(vpX - plotW, farY, plotW * 2, nearY - farY);
  ctx.restore();
}

function drawCaptureMeters(
  ctx: CanvasRenderingContext2D,
  card: CapturePreviewRect,
  meters: Array<{ label: string; value: number | undefined }>,
  accent: string,
): void {
  const cellW = (card.w - 20) / meters.length;
  const meterY = card.y + card.h - 36;
  ctx.beginPath(); ctx.moveTo(card.x + 10, meterY - 9); ctx.lineTo(card.x + card.w - 10, meterY - 9);
  ctx.strokeStyle = 'rgba(142,181,206,.18)'; ctx.stroke();
  meters.forEach((meter, i) => {
    const x = card.x + 10 + i * cellW;
    const measured = typeof meter.value === 'number' && Number.isFinite(meter.value);
    const level = measured ? clamp(meter.value!, 0, 1) : 0;
    ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = '#b8ab99'; ctx.fillText(meter.label, x, meterY, cellW - 3);
    ctx.font = `11px ${FONT}`; ctx.fillStyle = measured ? '#f2ece3' : '#9c8d7c';
    ctx.fillText(measured ? `${Math.round(level * 100)}%` : '—', x, meterY + 15, cellW - 3);
    ctx.fillStyle = '#3b332a'; ctx.fillRect(x, meterY + 23, cellW - 7, 2);
    if (measured) { ctx.fillStyle = accent; ctx.fillRect(x, meterY + 23, (cellW - 7) * level, 2); }
  });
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
  const hasVideo = p.isMonitoring && !!source && source.readyState >= 2
    && source.videoWidth > 0 && source.videoHeight > 0;
  const evidence = p.isMonitoring && hasVideo ? p.diagnostics?.placementEvidence : undefined;
  const alpha = clamp(anim?.alpha ?? (p.isMonitoring ? 1 : 0), 0, 1);
  const view = deriveWellGuide({
    evidence,
    acquisitionStage: p.diagnostics?.acquisitionStage,
    hasVideo,
    nowMs: Number.isFinite(state.now) ? state.now : 0,
    beatPulse: state.sweepPulse,
    reducedMotion: state.reducedMotion === true,
  });
  const expansion = clamp(anim?.expansion ?? 0.16, 0.14, 1);
  const morph = clamp(anim?.morph ?? 0, 0, 1);
  const silhouette = anim?.silhouette ?? null;
  // El contorno real sustituye al perfil genérico de forma continua: `morph`
  // mezcla ambos, así el dedo se transforma sin saltos al aparecer.
  const profile =
    silhouette && morph > 0.001
      ? blendFingerProfiles(ANATOMICAL_PROFILE, silhouetteFingerProfile(silhouette), morph)
      : ANATOMICAL_PROFILE;
  const geo = computeFloorPreviewGeometry(state, expansion);
  const isOptimal = view.phase === 'LOCKED';
  const palette = {
    tint: isOptimal ? '131, 230, 201' : evidence ? '241, 210, 153' : '200, 184, 160',
    accent: isOptimal ? '131, 230, 201' : '245, 158, 11',
  };
  // Corazón = PULSO REAL. Escala (deformación) guiada por la ONDA de pulso real
  // (`pulseWave` [0..1]: 0 diástole, 1 sístole), con amplitud proporcional a la
  // FUERZA de señal real (`signalStrength`): así el corazón se expande en cada
  // sístole y relaja en diástole siguiendo TU onda, no una escala fija. El GLOW
  // (iluminación) destella en cada latido REAL detectado (envolvente de `beatScale`
  // / `sweepPulse`). Sin latido real no hay ni deformación ni destello.
  const heartMorph = clamp(anim?.heartMorph ?? 0, 0, 1);
  const strength = clamp(state.signalStrength ?? 0, 0, 1);
  const pulseWave = clamp(anim?.pulseWave ?? 0, 0, 1);
  const intensity = 0.35 + 0.65 * strength;
  let beatPulse = 0;
  if (state.reducedMotion !== true) {
    if (anim?.beatScale != null) {
      beatPulse = clamp((anim.beatScale - 1) / HEART_BEAT_SCALE, 0, 1) * intensity;
    } else {
      beatPulse = clamp(state.sweepPulse ?? 0, 0, 1) * intensity;
    }
  }
  // Deformación: sigue la onda de pulso (sístole↑ diástole↓). En reposo (sin señal)
  // el corazón queda a escala neutra. La amplitud crece con la fuerza real.
  const pulseScale = state.reducedMotion === true ? 1 : 1 + HEART_BEAT_AMP * pulseWave * intensity;
  const beatScale = pulseScale;
  const heartPolygon = computeHeartWindowPolygon(
    geo.proj, geo.quad.halfW, geo.quad.zn, geo.quad.zf,
    profile, heartMorph, beatScale,
  );
  return {
    hasVideo, evidence, alpha, view, expansion, morph, silhouette, profile,
    geo, palette, isOptimal, plot: state.layout.plot,
    heartMorph, beatPulse, beatScale, heartPolygon, pulseWave, strength,
  };
}

/** Tipo de la escena compartida por el pozo y por su texto. */
export type PreviewWellScene = ReturnType<typeof buildPreviewWellScene>;

/**
 * Las líneas de instrucción (hasta cuatro), DESPUÉS de la onda cardíaca.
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
  const { plot, geo, view, palette, alpha } = scene;
  if (alpha <= 0.005 || view.phase === 'INACTIVE') return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.globalAlpha = alpha;
  drawWellGuideText(ctx, geo, view, palette, FONT);
  ctx.restore();
}

/**
 * Previsualizador 3D ergonómico y anatómico dentro del monitor cardíaco.
 * Apoyado SOBRE la grilla en el fondo (nunca debajo), con perspectiva 3D,
 * transparencia, morfología de dedo humano y guía milimétrica sutil.
 *
 * Todo —cavidad, vídeo, relleno del zócalo, diana/fantasma/haz y bisel— se pinta
 * ANTES de la onda cardíaca para que las señales fluyan por encima sin ser
 * tapadas. Las líneas de texto (hasta cuatro) se repintan DESPUÉS, con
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
  const nowMs = Number.isFinite(state.now) ? state.now : 0;
  const reduced = state.reducedMotion === true;
  const resolved = scene ?? buildPreviewWellScene(state, source, anim);
  const { hasVideo, alpha, view, expansion, geo, palette, isOptimal, profile } = resolved;
  const heartMorph = resolved.heartMorph;
  const beatPulse = resolved.beatPulse;
  const beatScale = resolved.beatScale;
  const pulseWave = resolved.pulseWave;
  const strength = resolved.strength;
  // Mismo contrato que la cavidad: el estado chiquito no muestra un marco
  // luminoso (ni siquiera anatomizado), sólo un filo casi invisible.
  const frameAlpha = 0.15 + 0.85 * clamp(expansion, 0, 1);

  // Salida rápida si la opacidad animada es nula o no se está monitoreando.
  if (!p.isMonitoring || alpha <= 0.005) {
    const fps = p.isMonitoring ? p.diagnostics?.sqm?.fpsEffective : undefined;
    const fpsLabel = Number.isFinite(fps) ? `${Math.round(fps!)} fps` : '— fps';
    const meters = [
      { label: 'Cubre', value: undefined },
      { label: 'Quietud', value: undefined },
      { label: 'Pulso', value: undefined },
      { label: 'Luz útil', value: undefined },
    ];
    const { card } = computeCapturePreviewLayout(state, { dock: 0 });
    ctx.save();
    // Estado propio: no heredar font/fillStyle/textAlign del grid de ejes.
    ctx.font = `600 11px ${FONT}`;
    ctx.fillStyle = '#e8ddcd';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('Sin imagen', card.x, card.y + 14);
    ctx.fillText(fpsLabel, card.x, card.y + 28);
    drawCaptureMeters(ctx, card, meters, '#c8b9a5');
    ctx.restore();
    return;
  }

  const { proj, quad, farY, nearY } = geo;
  const { tint, accent } = palette;
  const { plot } = state.layout;
  // Corazón mórfico (sólo si heartMorph>0 y hay Path2D): sustituye el contorno del
  // dedo por el corazón del tamaño de la yema, con el latido real ya aplicado. Es
  // la ÚNICA fuente del path de silueta cuando existe; en heartMorph=0 es null y el
  // render es idéntico al previo (dedo anatómico/medido).
  const heartPolygon = resolved.heartPolygon;
  const silhouetteRevision = resolved.silhouette?.revision ?? -1;
  let heartPath: Path2D | null = null;
  if (heartPolygon && heartPolygon.length >= 3 && typeof Path2D !== 'undefined') {
    // Caché del Path2D del corazón: entre latidos (beatScale≈1) y con geometría y
    // silueta estables, la firma no cambia y se reutiliza la MISMA instancia — así
    // no se asigna un Path2D por frame en reposo (presión de GC en móvil).
    const sig = heartPathSignature(proj, heartMorph, beatScale, resolved.morph, silhouetteRevision, quad.halfW, quad.zn, quad.zf);
    const cached = HEART_PATH_CACHE.get(sig);
    if (cached) {
      // LRU: recolocar al final.
      HEART_PATH_CACHE.delete(sig);
      HEART_PATH_CACHE.set(sig, cached);
      heartPath = cached;
    } else {
      heartPath = new Path2D();
      tracePolygonSink(heartPath, heartPolygon);
      HEART_PATH_CACHE.set(sig, heartPath);
      if (HEART_PATH_CACHE.size > HEART_PATH_CACHE_LIMIT) {
        const oldest = HEART_PATH_CACHE.keys().next().value;
        if (oldest !== undefined) HEART_PATH_CACHE.delete(oldest);
      }
    }
  }
  // Una sola silueta por frame, reutilizada por fill/clip/stroke (MDN Path2D).
  // El perfil puede ser el anatómico (caché LRU) o el contorno MEDIDO (Path2D nuevo).
  // El fallback mantiene el contrato con contextos grabados sin Path2D.
  const fingerPath = heartPath ?? buildProfilePath(proj, quad.halfW, quad.zn, quad.zf, profile);
  const traceFinger = () => {
    if (!fingerPath) {
      ctx.beginPath();
      if (heartPolygon && heartPolygon.length >= 3) {
        tracePolygonSink(ctx, heartPolygon);
      } else {
        traceFingerOutline(ctx, proj, quad.halfW, quad.zn, quad.zf, profile, 44);
      }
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
    const glow = ctx.createRadialGradient(core.x, core.y, 0, core.x, core.y, glowR);
    glow.addColorStop(0, `rgba(255, 104, 66, ${glowA.toFixed(3)})`);
    glow.addColorStop(0.45, `rgba(186, 44, 62, ${(glowA * 0.5).toFixed(3)})`);
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  }

  // 0b) Sombra de contacto: el dedo se APoya en la grilla, no flota. Se pinta
  //     antes de la cavidad y del cristal; tres pasadas con desplazamiento
  //     creciente imitan un blur suave sin `shadowBlur` (coste acotado).
  if (expansion > 0.02) {
    const nearScale = Math.max(0.35, quad.nearLeft.scale);
    const lift = (3 + 6 * expansion) * nearScale;
    for (let k = 3; k >= 1; k--) {
      ctx.save();
      ctx.translate(lift * 0.35 * k, lift * 0.55 * k);
      ctx.fillStyle = `rgba(0, 0, 0, ${(0.045 + (3 - k) * 0.02).toFixed(3)})`;
      fillFinger();
      ctx.restore();
    }
  }

  // 1) Cavidad óptica hundida en el piso de la grilla (dorso del teléfono). Se
  //    DESVANECE al formarse el corazón (∝ 1−heartMorph): así la "ventana" deja de
  //    ser un marco rectangular y su contorno pasa a ser el propio corazón.
  const chamberFade = 1 - heartMorph;
  if (chamberFade > 0.002) {
    ctx.save();
    ctx.globalAlpha = alpha * chamberFade;
    drawOpticalChamberRecess(ctx, proj, quad.halfW, quad.zn, quad.zf, isOptimal, expansion);
    ctx.restore();
  }

  // 2) Silueta anatómica de la yema: ni cuadrado ni círculo — cúpula apical,
  //    pulpejo ancho y fuste hacia la falange.
  ctx.save();
  traceFinger();
  const glassGrad = ctx.createLinearGradient(0, farY, 0, nearY);
  glassGrad.addColorStop(0, `rgba(35, 6, 14, ${(WELL_VEIL.BODY_MAX * 0.75).toFixed(3)})`);
  glassGrad.addColorStop(0.45, `rgba(20, 4, 10, ${WELL_VEIL.BODY_MAX.toFixed(3)})`);
  glassGrad.addColorStop(1, `rgba(8, 2, 6, ${(WELL_VEIL.BODY_MAX * 1.15).toFixed(3)})`);
  ctx.fillStyle = glassGrad;
  fillFinger();
  ctx.restore();

  // 3) Vídeo real: cuadro completo, transparente y apoyado bajo el plano de la onda.
  if (hasVideo && source) {
    ctx.save();
    traceFinger();
    clipFinger();

    // Transiluminación tenue del flash: no sustituye ni inventa píxeles del vídeo.
    // El foco se ancla al PULPEJO real del perfil (no al centro geométrico del
    // trapecio): el dedo se ilumina donde de verdad está el tejido.
    const vPulp = profile.vTop + 0.42 * (profile.vBottom - profile.vTop);
    const centerZ = quad.zn + (1 - vPulp) * (quad.zf - quad.zn);
    const pulpCenter = proj.floorPoint((profileCenterU(profile) - 0.5) * 2 * quad.halfW, centerZ);
    const pulseMod = reduced ? 0 : Math.max(state.sweepPulse, 0);
    const rCore = 8 * pulpCenter.scale;
    const rScattered = quad.halfW * (0.85 + 0.15 * pulseMod) * pulpCenter.scale;
    const sssGrad = ctx.createRadialGradient(
      pulpCenter.x, pulpCenter.y, rCore,
      pulpCenter.x, pulpCenter.y, Math.max(rCore + 15, rScattered),
    );
    sssGrad.addColorStop(0, `rgba(255, 215, 140, ${(WELL_VEIL.SSS_MAX + 0.03 * pulseMod).toFixed(3)})`);
    sssGrad.addColorStop(0.25, `rgba(255, 115, 45, ${(WELL_VEIL.SSS_MAX * 0.75).toFixed(3)})`);
    sssGrad.addColorStop(0.55, `rgba(215, 22, 48, ${(WELL_VEIL.SSS_MAX * 0.62).toFixed(3)})`);
    sssGrad.addColorStop(1, `rgba(40, 4, 14, ${(WELL_VEIL.SSS_MAX * 1.1).toFixed(3)})`);
    ctx.fillStyle = sssGrad;
    ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

    drawFloorWarpedVideoToFinger(ctx, source, geo, alpha, expansion);

    // Viñeta volumétrica muy suave: la yema se curva sin volverse opaca.
    const radInner = quad.halfW * 0.28 * pulpCenter.scale;
    const radOuter = quad.halfW * 1.12 * pulpCenter.scale;
    const vignette = ctx.createRadialGradient(
      pulpCenter.x, pulpCenter.y, radInner,
      pulpCenter.x, pulpCenter.y, Math.max(radInner + 10, radOuter),
    );
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vignette.addColorStop(0.65, `rgba(2, 6, 12, ${(WELL_VEIL.VIGNETTE_MAX * 0.6).toFixed(3)})`);
    vignette.addColorStop(1, `rgba(2, 3, 6, ${WELL_VEIL.VIGNETTE_MAX.toFixed(3)})`);
    ctx.fillStyle = vignette;
    ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
    ctx.restore();
  } else {
    // Sin imagen: retícula de espera tenue, sin cartel flotante.
    ctx.save();
    traceFinger();
    clipFinger();
    ctx.fillStyle = reduced
      ? 'rgba(22, 36, 52, 0.25)'
      : `rgba(22, 36, 52, ${(0.18 + 0.08 * Math.sin(nowMs / 400)).toFixed(3)})`;
    fillFinger();
    ctx.restore();
  }

  // 4) Guía sutil y registrada: diana, fantasma en la posición MEDIDA, haz de
  //    corrección y relleno de contraste. El texto se repinta después de la onda
  //    con `drawPreviewWellText` (misma escena, sin recalcular proyección).
  drawWellFingerprintGuide(ctx, geo, view, palette, FONT, 1 - heartMorph);

  // 5) Bisel ergonómico y marcas fiduciales milimétricas en las falanges.
  //    El pulso del latido modula el halo del borde: el contorno "respira" con
  //    la sangre sin mover un solo píxel de la geometría.
  const pulseMod = reduced ? 0 : Math.max(state.sweepPulse, 0);
  ctx.save();
  traceFinger();
  const rimGrad = ctx.createLinearGradient(0, farY, 0, nearY);
  rimGrad.addColorStop(0, `rgba(${tint}, ${(0.30 * frameAlpha).toFixed(3)})`);
  rimGrad.addColorStop(0.5, `rgba(${accent}, ${((isOptimal ? 0.55 : 0.35) * frameAlpha * (0.88 + 0.12 * pulseMod)).toFixed(3)})`);
  rimGrad.addColorStop(1, `rgba(${tint}, ${(0.45 * frameAlpha).toFixed(3)})`);
  ctx.strokeStyle = rimGrad;
  ctx.lineWidth = isOptimal ? 1.4 : 1.1;
  strokeFinger();

  // Marcas fiduciales de las falanges: son REFERENCIAS ANATÓMICAS del dedo, así
  // que se desvanecen al formarse el corazón (no flotan sobre él).
  const fiducialAlpha = 0.28 * frameAlpha * (1 - heartMorph);
  if (fiducialAlpha > 0.004) {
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

  // 5b) Destello que RECORRE el contorno: una fracción del perímetro se ilumina
  //     y viaja despacio. Comunica "interfaz viva" sin grimpar la clínica.
  //     Con movimiento reducido no se anima (la diana y el pulso bastan).
  if (!reduced && expansion > 0.25) {
    const perim = Math.max(
      60,
      (quad.nearRight.x - quad.nearLeft.x) * 2 + Math.max(40, nearY - farY) * 2,
    );
    ctx.save();
    traceFinger();
    ctx.setLineDash([perim * 0.13, perim]);
    ctx.lineDashOffset = -perim * ((nowMs / 3800) % 1);
    ctx.lineWidth = 1.7;
    ctx.strokeStyle = `rgba(${accent}, ${((0.16 + 0.16 * pulseMod) * frameAlpha).toFixed(3)})`;
    ctx.stroke();
    ctx.restore();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  // 5c) CORAZÓN: se ilumina con cada latido REAL. Un relleno interior cálido RECORTADO
  //     al corazón cuya opacidad sigue el pulso del render (`beatPulse`, del
  //     envolvente de latido del bucle = flanco de picos reales) y un refuerzo del
  //     bisel con el mismo pulso. `heartMorph` gradúa la aparición. Sin latido no
  //     hay destello (honestidad: no se inventa pulso). Se pinta antes de la onda.
  //     `globalAlpha` ya trae `alpha`: NO se vuelve a multiplicar (evita alpha²).
  if (heartPolygon && heartPolygon.length >= 3 && heartMorph > 0.001) {
    const b = heartPolygon;
    let hcx = 0;
    let hcy = 0;
    for (const pt of b) { hcx += pt.x; hcy += pt.y; }
    hcx /= b.length; hcy /= b.length;
    const hb = polygonBounds(b);
    const glowR = Math.max(8, Math.max(hb.maxX - hb.minX, hb.maxY - hb.minY) * 0.62);
    const beatA = HEART_BEAT_GLOW_MAX * beatPulse * heartMorph;
    if (beatA > 0.004) {
      ctx.save();
      traceFinger();
      clipFinger();
      const hg = ctx.createRadialGradient(hcx, hcy, 0, hcx, hcy, glowR);
      hg.addColorStop(0, `rgba(255, 92, 92, ${(beatA).toFixed(3)})`);
      hg.addColorStop(0.5, `rgba(220, 38, 70, ${(beatA * 0.55).toFixed(3)})`);
      hg.addColorStop(1, 'rgba(120, 16, 40, 0)');
      ctx.fillStyle = hg;
      ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
      ctx.restore();
    }
    // Borde del corazón: más luminoso con el latido (refuerzo del bisel).
    ctx.save();
    traceFinger();
    ctx.lineWidth = 1.6 + 1.2 * beatPulse;
    ctx.strokeStyle = `rgba(255, 150, 150, ${((0.30 + 0.5 * beatPulse) * heartMorph * frameAlpha).toFixed(3)})`;
    strokeFinger();
    ctx.restore();
  }

  // 5d) CORAZÓN SDF (WebGL) — técnica de visualización premium: la forma se
  //     rasteriza desde un Signed Distance Field con glow `exp(-k·d)`, rim light y
  //     especular, anti-aliased a cualquier resolución (investigación 2026: SDF glow
  //     en visualización médica/scientífica). Se compone sobre el vídeo real con
  //     `lighter` (la señal real sigue viéndose por dentro). Late con el pulso REAL
  //     (`pulseWave`) y destella por latido (`beatPulse`). Si no hay WebGL → cae al
  //     2D de arriba (sin regresión).
  if (heartPolygon && heartPolygon.length >= 3 && heartMorph > 0.02) {
    const sdf = getHeartSdf();
    if (sdf && sdf.available && !reduced) {
      const sprite = sdf.render(pulseWave, strength, beatPulse);
      if (sprite) {
        const hb = polygonBounds(heartPolygon);
        const cxm = (hb.minX + hb.maxX) * 0.5;
        const cym = (hb.minY + hb.maxY) * 0.5;
        const side = Math.max(hb.maxX - hb.minX, hb.maxY - hb.minY) * 1.15;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = alpha * heartMorph;
        ctx.drawImage(sprite, cxm - side / 2, cym - side / 2, side, side);
        ctx.restore();
      }
    }
  }

  // 6) Destello tenue de cristal de zafiro sobre la cámara.
  drawSapphireLensGlint(ctx, farY, nearY, plot.w, proj.vpX, frameAlpha);

  ctx.restore();
}

