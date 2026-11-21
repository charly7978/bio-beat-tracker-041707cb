/**
 * PPG 3D PROJECTION â€” Capa de profundidad real para el monitor cardÃ­aco.
 *
 * Render en CANVAS 2D PURO con proyecciÃ³n en perspectiva (modelo pinhole / ley 1/z).
 * Implementa dos elementos validados de visualizaciÃ³n 3D:
 *   1) GRILLA-PISO en perspectiva (tÃ©cnica "outrun/synthwave floor"): las filas de
 *      profundidad se comprimen hacia un horizonte y las columnas de tiempo convergen
 *      a un punto de fuga â†’ profundidad real.
 *   2) ONDA como CINTA 3D EXTRUIDA (ribbon): cresta frontal honesta + cara lateral
 *      hacia el piso + cara superior con grosor en profundidad + sombra proyectada.
 *
 * CLAVE: la onda NO se recalcula. Reusa EXACTAMENTE las mismas coordenadas honestas
 * (`coords`) que produce el render 2D (mismo gate de strength, mismo mapeo de amplitud,
 * misma marcaciÃ³n de arritmia, mismo barrido temporal). El 3D es sÃ³lo presentaciÃ³n:
 * la actividad cardÃ­aca del dedo se representa idÃ©ntica al modo 2D.
 *
 * Sin dependencias de Three.js / React-Three-Fiber (no compilan en mÃ³vil, son pesadas).
 * SÃ³lo importa el TIPO del renderer (erased en runtime) â†’ sin ciclos de import.
 */
import { traceMeasuredPath } from './measuredTrace';
import { WINDOW_MS, type PpgRenderState } from './ppgCanvasRenderer';
import { deriveWellGuide } from './fingerPlacementOverlay';

/** Fuente monoespaciada (misma familia que el renderer 2D). */
const FONT = '"SF Mono", Consolas, "Roboto Mono", monospace';

/** Coordenada honesta de la onda, idÃ©ntica a la que arma `drawSignal` en 2D. */
export interface WaveCoord {
  x: number;
  y: number;
  isArr: boolean;
  val: number;
}

/** GeometrÃ­a 2D de la zona de onda, para recuperar amplitud normalizada y tiempo. */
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
   *  - h  [0..1] altura sobre el piso (0 = piso, 1 = altura mÃ¡xima)
   */
  project: (u: number, d: number, h: number) => ProjPoint;
  scaleAt: (d: number) => number;
  /**
   * Proyecta un punto del PISO en coordenadas-mundo:
   *  - xWorld: desplazamiento lateral en px-a-distancia-cercana (0 = centro)
   *  - zWorld: profundidad real [zNear..zFar]
   * Las unidades de xWorld y de la profundidad comparten escala â†’ celdas cuadradas.
   */
  floorPoint: (xWorld: number, zWorld: number) => ProjPoint;
}

// === CalibraciÃ³n de la cÃ¡mara virtual ===========================================
const Z_NEAR = 1;
const Z_FAR = 5.2; // compresiÃ³n de profundidad (mayor = horizonte mÃ¡s comprimido)
// Grilla mÃ¡s GRANDE: horizonte subido (mÃ¡s piso visible) y margen inferior menor.
const HORIZON_FRAC = 0.08; // horizonte mÃ¡s alto â†’ piso (grilla) mÃ¡s grande
const NEAR_MARGIN_PX = 30; // sitio para el tacograma + etiquetas de tiempo del eje
const MAX_LIFT_FRAC = 0.62; // altura mÃ¡x. de la onda como fracciÃ³n del piso visible
// Banda de profundidad que ocupa la cinta de onda (grosor 3D real del trazo).
const WAVE_D_FRONT = 0.05;
const WAVE_D_BACK = 0.17;

// Paleta local (evita import de valores desde el renderer â†’ sin ciclo en runtime).
const C = {
  signal: '104, 221, 192', // verde ECG
  signalBright: '151, 237, 217',
  arr: '239, 68, 68',
  cyan: '131, 204, 228',
  horizon: '103, 232, 249',
  gridMinor: '137, 165, 180', // lÃ­neas de grilla BLANCAS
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
  const scaleAt = (d: number) => Z_NEAR / zAt(d); // 1 cerca â†’ pequeÃ±o lejos

  const project = (u: number, d: number, h: number): ProjPoint => {
    const s = scaleAt(d);
    const x = vpX + (u - 0.5) * plot.w * s;
    const groundY = horizonY + floorSpanY * s; // s=1 â†’ nearY ; sâ†’0 â†’ horizonY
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
 * Fondo negro del escenario 3D. Va ANTES del pozo de previsualización: la
 * ventana se apoya sobre este fondo y las líneas de la grilla se pintan después,
 * de modo que el pozo queda visualmente DEBAJO del piso.
 */
export function drawGrid3DBackdrop(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { plot } = state.layout;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  const floor = ctx.createLinearGradient(0, plot.y, 0, plot.y + plot.h);
  floor.addColorStop(0, '#10152b');
  floor.addColorStop(.46, '#21254b');
  floor.addColorStop(.69, '#162b46');
  floor.addColorStop(1, '#091527');
  ctx.fillStyle = floor;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  ctx.strokeStyle = '#42647a';
  ctx.strokeRect(plot.x + .5, plot.y + .5, plot.w - 1, plot.h - 1);
  ctx.restore();
}

/**
 * Dibuja la GRILLA-PISO en perspectiva (reemplaza `drawECGGrid` cuando 3D estÃ¡ activo).
 * Mantiene la semÃ¡ntica ECG (lÃ­neas mayores/menores) pero con profundidad real.
 * Se pinta DESPUÉS de `drawPreviewWell3D` para que el pozo quede debajo de la
 * grilla y las líneas del piso lo crucen por encima.
 */
export function drawGrid3DLines(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const proj = makeProjector(state);
  const { plot } = state.layout;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();

  // LÃ­nea de horizonte (tenue, marca el punto de fuga).
  ctx.strokeStyle = `rgba(${C.gridMinor}, 0.35)`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plot.x, proj.horizonY);
  ctx.lineTo(plot.x + plot.w, proj.horizonY);
  ctx.stroke();

  // === GRILLA CUADRADA en perspectiva (baldosas) â€” celdas GRANDES =============
  // Celda en unidades-mundo (= px en el borde cercano), MISMA medida en ancho (X)
  // y en profundidad (Z) â†’ celdas cuadradas que se escorzan hacia el horizonte.
  // Menos columnas = celdas mÃ¡s grandes. LÃ­neas mayores cada 5 (estilo papel ECG).
  const TARGET_COLS = 11;
  const cellPx = proj.plotW / TARGET_COLS;
  const halfCols = Math.ceil(TARGET_COLS / 2);
  const halfX = halfCols * cellPx;
  const dZ = cellPx / proj.floorSpanY; // paso de profundidad = ancho de celda â†’ cuadrada

  // Filas (Z constante): cuadradas cerca, agrupÃ¡ndose al horizonte. Se cortan cuando
  // dos filas quedan a < 2 px (evita el moirÃ© en la lejanÃ­a).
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

  // Columnas (X constante): separadas cellPx en mundo â†’ convergen al punto de fuga.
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

  // Referencias numÃ©ricas de los ejes (amplitud + tiempo).
  drawGridReferences3D(ctx, proj, plot, state.amplitudeStats, state.windowMs ?? WINDOW_MS);

  ctx.restore();
}

/** Etiquetas numÃ©ricas de los ejes: amplitud (a.u.) a la izquierda y tiempo (-Ns) al frente. */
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

  // Marcas de tiempo en el borde cercano (-0s â€¦ -Ns); lo reciente a la derecha.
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
 * Consume las MISMAS `coords` honestas del render 2D â€” la forma, la amplitud y el
 * tiempo son idÃ©nticos; sÃ³lo cambia la proyecciÃ³n.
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

  // Amplitud normalizada honesta [0..1] desde la coord 2D (idÃ©ntica a la del 2D).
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

  // 2) Cara superior de la cinta (entre cresta frontal y trasera) â†’ grosor 3D.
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

  // 3b) Sobre-pintado rojo translÃºcido en segmentos de arritmia.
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

  // 5) Cresta frontal: la onda honesta. Segmentada por arritmia, con glow.
  const drawCrestSeg = (from: number, to: number, arr: boolean) => {
    ctx.beginPath();
    ctx.moveTo(Pf[from].x, Pf[from].y);
    traceMeasuredPath(ctx, Pf, from, to);
    if (revealed) {
      ctx.strokeStyle = arr ? `rgba(${C.arr}, 0.9)` : `rgb(${C.signalBright})`;
      ctx.shadowColor = arr ? `rgba(${C.arr}, 0.55)` : `rgba(${C.signal}, 0.55)`;
      ctx.shadowBlur = 4;
      ctx.lineWidth = 2.2;
    } else {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
      ctx.shadowBlur = 0;
      ctx.lineWidth = 1.6;
    }
    ctx.stroke();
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

  // 6) Marcadores fiduciales con VALORES en tiempo real: picos mÃ¡ximos (SYS),
  //    valles mÃ­nimos (DIA), muesca dÃ­crota (DIC) y etiquetas de arritmia (ARR).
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

      // Pico sistÃ³lico (mÃ¡ximo local) â†’ punto + valor + etiqueta SYS/ARR.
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

      // Valle diastÃ³lico (mÃ­nimo local) â†’ anillo + valor + etiqueta DIA.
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

      // Muesca dÃ­crota (DIC) â†’ punto + etiqueta si la calidad es alta.
      const d1Curr = v - prev;
      const d1Next = next - v;
      if (d1Curr < 0 && d1Next > d1Curr && d1Next < 0 && v > geom.midValue) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(103, 232, 249, 0.6)';
        ctx.fill();
        if (quality > 70) {
          ctx.font = `7px ${FONT}`;
          ctx.fillStyle = 'rgba(103, 232, 249, 0.85)';
          ctx.fillText('DIC', p.x, p.y - 7);
        }
      }
    }
  }

  // 7) Halo pulsÃ¡til en la punta conductora (cresta mÃ¡s reciente).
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

// Geometría compartida del plano: la guía proyectiva sigue utilizando este
// contrato. El visor operativo se presenta frontal para leer captura y ROI
// sin la compresión vertical de la perspectiva del piso.

const PREVIEW_D_FAR = 0.95;          // borde lejano (anclado, junto al horizonte)
const PREVIEW_D_NEAR_OPEN = 0.19;    // borde cercano con colocación óptima
const PREVIEW_D_NEAR_CLOSED = 0.56;  // borde cercano sin contacto (plegada)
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

/** Animación opcional del visor (posición y opacidad suavizadas por el componente). */
export interface PreviewWellAnim {
  /** 0 = izquierda (buscando), 1 = derecha (colocación lograda). */
  dock?: number;
  /** Opacidad de entrada [0..1]. */
  alpha?: number;
  /** Expansión 3D hacia el observador y despliegue anatómico del dedo [0..1]. */
  expansion?: number;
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
 * Traza la silueta anatómica continua del dedo proyectada en perspectiva 3D sobre el piso.
 */
export function traceAnatomicalFingerPath(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  samples = 42,
): void {
  const zRange = zf - zn;
  ctx.beginPath();
  let first = true;

  // Lado derecho: desde el ápice (v=0) hasta la base articular (v=1)
  for (let i = 0; i <= samples; i++) {
    const v = i / samples;
    const u = fingerAnatomicalHalfWidth(v);
    const z = zn + (1 - v) * zRange;
    const pt = proj.floorPoint(u * 2 * halfW, z);
    if (first) {
      ctx.moveTo(pt.x, pt.y);
      first = false;
    } else {
      ctx.lineTo(pt.x, pt.y);
    }
  }

  // Base articular proximal: arco suave conectando los márgenes
  for (let i = 1; i <= 6; i++) {
    const t = i / 6;
    const u = 0.405 * (1 - 2 * t);
    const arch = 0.035 * (1 - Math.pow(u / 0.405, 2));
    const v = 1.0 + arch;
    const z = zn + (1 - v) * zRange;
    const pt = proj.floorPoint(u * 2 * halfW, z);
    ctx.lineTo(pt.x, pt.y);
  }

  // Lado izquierdo: desde la base (v=1) subiendo de regreso al ápice (v=0)
  for (let i = samples; i >= 0; i--) {
    const v = i / samples;
    const u = -fingerAnatomicalHalfWidth(v);
    const z = zn + (1 - v) * zRange;
    const pt = proj.floorPoint(u * 2 * halfW, z);
    ctx.lineTo(pt.x, pt.y);
  }

  ctx.closePath();
}

/**
 * Muestrea el video de la cámara trasera con proyección de perspectiva por franjas
 * para que quede exactamente acostado sobre el piso 3D dentro del monitor.
 */
function drawFloorWarpedVideoToFinger(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement,
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  farY: number,
  nearY: number,
  alpha = 0.65,
): void {
  const cropSide = Math.min(source.videoWidth, source.videoHeight) * 0.90;
  if (cropSide <= 0) return;
  const sx = (source.videoWidth - cropSide) / 2;
  const sy = (source.videoHeight - cropSide) / 2;
  const screenH = Math.max(1, nearY - farY);
  const step = Math.max(1.8, screenH / 26);
  const depthSpan = Math.max(1e-6, zf - zn);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = true;

  for (let y = farY; y < nearY; y += step) {
    const y1 = Math.min(nearY, y + step);
    const dy0 = Math.max(0.5, y - proj.horizonY);
    const dy1 = Math.max(0.5, y1 - proj.horizonY);
    const z0 = (proj.zNear * proj.floorSpanY) / dy0;
    const z1 = (proj.zNear * proj.floorSpanY) / dy1;
    const v0 = 1 - clamp((z0 - zn) / depthSpan, 0, 1);
    const v1 = 1 - clamp((z1 - zn) / depthSpan, 0, 1);
    const scale = (y1 - proj.horizonY) / proj.floorSpanY;
    const left = proj.vpX - halfW * scale;
    const width = halfW * 2 * scale;
    const srcY = sy + v0 * cropSide;
    const srcH = Math.max(0.01, (v1 - v0) * cropSide);
    ctx.drawImage(
      source,
      sx, srcY, cropSide, srcH,
      left, y, width, (y1 - y) + 0.6,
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
): void {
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

  // 1) Pared izquierda hundida (ocluida hacia la profundidad)
  const wallL = ctx.createLinearGradient(fl.x, fl.y, bl.x, bl.y);
  wallL.addColorStop(0, 'rgba(8, 16, 26, 0.70)');
  wallL.addColorStop(1, 'rgba(3, 7, 13, 0.90)');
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
  wallR.addColorStop(0, 'rgba(6, 13, 22, 0.70)');
  wallR.addColorStop(1, 'rgba(2, 5, 10, 0.90)');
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
  wallFar.addColorStop(0, 'rgba(10, 20, 32, 0.85)');
  wallFar.addColorStop(1, 'rgba(2, 4, 8, 0.95)');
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
  ctx.strokeStyle = isOptimal ? 'rgba(131, 230, 201, 0.38)' : 'rgba(74, 105, 128, 0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // 5) Anillo de la lente trasera en el fondo del pozo (simula el bisel de la cámara posterior)
  const zLens = zn + (1 - 0.40) * zRange;
  const lensCenter = proj.floorPoint(0, zLens);
  const lensR = 36 * lensCenter.scale;
  ctx.beginPath();
  ctx.ellipse(lensCenter.x, lensCenter.y + 4 * lensCenter.scale, lensR, lensR * 0.45, 0, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(148, 185, 210, 0.22)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.restore();
}

/**
 * Dibuja las crestas papilares de la huella digital en perspectiva 3D sobre la yema del dedo,
 * iluminadas por la transiluminación roja que proviene del flash trasero.
 */
function drawDermatoglyphicRidges3D(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  nowMs: number,
  reduced: boolean,
): void {
  const zRange = zf - zn;
  const wavePhase = reduced ? 0.5 : (nowMs % 2400) / 2400;
  ctx.save();
  ctx.lineWidth = 0.85;

  const ridgeCount = 6;
  for (let k = 0; k < ridgeCount; k++) {
    const t = (k + 1) / (ridgeCount + 1);
    const rU = 0.36 * (0.22 + 0.78 * t);
    const rV = 0.28 * (0.22 + 0.78 * t);

    // Variación luminosa a lo largo del barrido de luz
    const shimmer = Math.exp(-Math.pow((wavePhase - t) * 4, 2));
    const alpha = (0.12 + 0.22 * shimmer).toFixed(3);
    ctx.strokeStyle = `rgba(255, 220, 210, ${alpha})`;

    ctx.beginPath();
    const steps = 36;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      // Modulación anatómica del verticilo/whorl
      const waist = 1 + 0.08 * Math.cos(2 * a);
      const u = Math.cos(a) * rU * waist;
      const v = 0.40 + Math.sin(a) * rV;
      const z = zn + (1 - v) * zRange;
      const pt = proj.floorPoint(u * 2 * halfW, z);
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Guía colimadora holográfica ultra-sofisticada: retículo micrométrico,
 * indicador de desplazamiento milimétrico suave y bio-pulso resonante.
 */
function drawSubtleFingerGuidance(
  ctx: CanvasRenderingContext2D,
  proj: Projector,
  halfW: number,
  zn: number,
  zf: number,
  view: ReturnType<typeof deriveWellGuide>,
  evidence: import('@/lib/finger/fingerPlacementEvidence').FingerPlacementEvidence | undefined,
  nowMs: number,
  sweepPulse: number,
  reduced: boolean,
): void {
  const zRange = zf - zn;
  const targetZ = zn + (1 - 0.40) * zRange;
  const centerPt = proj.floorPoint(0, targetZ);
  const s = centerPt.scale;

  const dx = evidence?.offset?.x ?? 0;
  const dy = evidence?.offset?.y ?? 0;
  const alignment = evidence?.alignment ?? 0;
  const isOptimal = (view.phase === 'LOCKED' || alignment > 0.82) && Math.abs(dx) < 0.08 && Math.abs(dy) < 0.08;
  const accent = isOptimal ? '#83e6c9' : evidence?.pressure === 'HEAVY' ? '#ff9d98' : '#f59e0b';

  // 1) Retículo de colimación óptica en el eje del lente
  const reticleR = Math.max(9, 16 * s);
  ctx.save();

  // Dial circular exterior con micro-marcas angulares (0°, 90°, 180°, 270°)
  ctx.lineWidth = 1;
  ctx.strokeStyle = isOptimal ? 'rgba(131, 230, 201, 0.45)' : 'rgba(245, 158, 11, 0.45)';
  ctx.beginPath();
  ctx.arc(centerPt.x, centerPt.y, reticleR, 0, Math.PI * 2);
  ctx.stroke();

  // 4 marcas cardinales exteriores tipo vernier quirúrgico
  for (let deg = 0; deg < 360; deg += 90) {
    const rad = (deg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    ctx.beginPath();
    ctx.moveTo(centerPt.x + cosA * (reticleR - 3), centerPt.y + sinA * (reticleR - 3));
    ctx.lineTo(centerPt.x + cosA * (reticleR + 4), centerPt.y + sinA * (reticleR + 4));
    ctx.stroke();
  }

  // Retículo central interior de micro-foco
  const innerR = Math.max(3, 5 * s);
  ctx.beginPath();
  ctx.arc(centerPt.x, centerPt.y, innerR, 0, Math.PI * 2);
  ctx.stroke();

  if (isOptimal) {
    // 2a) Bio-pulso tranquilo en sincronía con el latido sistólico real
    const pulse = reduced ? 0.05 : Math.max(sweepPulse, 0.02);
    const ringR = reticleR * (1 + 0.90 * pulse);
    const ringAlpha = (0.42 * (1 - pulse)).toFixed(3);
    ctx.beginPath();
    ctx.arc(centerPt.x, centerPt.y, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(131, 230, 201, ${ringAlpha})`;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Telemetría clínica holográfica minimalista
    ctx.font = `600 ${Math.max(8, Math.round(9.5 * s))}px ${FONT}`;
    ctx.fillStyle = '#83e6c9';
    ctx.textAlign = 'center';
    ctx.fillText('● CONTACTO ÓPTIMO · EJE FIJADO', centerPt.x, centerPt.y + reticleR + 13 * s);
  } else {
    // 2b) Guía sutil direccional: chevrons ópticos flotantes que orientan suavemente
    const pulseCycle = reduced ? 0.5 : (nowMs % 1200) / 1200;
    const cueAlpha = 0.30 + 0.40 * Math.sin(pulseCycle * Math.PI);
    ctx.strokeStyle = `rgba(245, 158, 11, ${cueAlpha.toFixed(3)})`;
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';

    let hint = 'CENTRAR YEMA EN LENTE';
    // Corrección milimétrica de coordenadas
    if (dx < -0.06) {
      hint = '◄ DESLIZAR A LA IZQUIERDA';
      const offset = 7 * pulseCycle;
      const x0 = centerPt.x - reticleR - 8 - offset;
      ctx.beginPath();
      ctx.moveTo(x0 + 5, centerPt.y - 4);
      ctx.lineTo(x0, centerPt.y);
      ctx.lineTo(x0 + 5, centerPt.y + 4);
      ctx.stroke();
    } else if (dx > 0.06) {
      hint = 'DESLIZAR A LA DERECHA ►';
      const offset = 7 * pulseCycle;
      const x0 = centerPt.x + reticleR + 8 + offset;
      ctx.beginPath();
      ctx.moveTo(x0 - 5, centerPt.y - 4);
      ctx.lineTo(x0, centerPt.y);
      ctx.lineTo(x0 - 5, centerPt.y + 4);
      ctx.stroke();
    } else if (dy < -0.06) {
      hint = '▲ AVANZAR SOBRE LENTE';
      const offset = 6 * pulseCycle;
      const y0 = centerPt.y - reticleR - 6 - offset;
      ctx.beginPath();
      ctx.moveTo(centerPt.x - 4, y0 + 4);
      ctx.lineTo(centerPt.x, y0);
      ctx.lineTo(centerPt.x + 4, y0 + 4);
      ctx.stroke();
    } else if (dy > 0.06) {
      hint = '▼ RETROCEDER';
      const offset = 6 * pulseCycle;
      const y0 = centerPt.y + reticleR + 6 + offset;
      ctx.beginPath();
      ctx.moveTo(centerPt.x - 4, y0 - 4);
      ctx.lineTo(centerPt.x, y0);
      ctx.lineTo(centerPt.x + 4, y0 - 4);
      ctx.stroke();
    } else if (evidence?.pressure === 'HEAVY') {
      hint = 'AFLOJAR PRESIÓN · COLAPSO';
    } else if (evidence?.pressure === 'LIGHT') {
      hint = 'APOYO MÁS FIRME';
    }

    ctx.font = `600 ${Math.max(8, Math.round(9 * s))}px ${FONT}`;
    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    ctx.fillText(hint, centerPt.x, centerPt.y + reticleR + 13 * s);
  }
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
): void {
  ctx.save();
  const glint = ctx.createLinearGradient(vpX - plotW * 0.35, farY, vpX + plotW * 0.35, nearY);
  glint.addColorStop(0, 'rgba(255, 255, 255, 0)');
  glint.addColorStop(0.42, 'rgba(180, 225, 255, 0.04)');
  glint.addColorStop(0.50, 'rgba(255, 255, 255, 0.09)');
  glint.addColorStop(0.58, 'rgba(180, 225, 255, 0.03)');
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
    ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = '#99b3c6'; ctx.fillText(meter.label, x, meterY, cellW - 3);
    ctx.font = `11px ${FONT}`; ctx.fillStyle = measured ? '#e1edf3' : '#7892a5';
    ctx.fillText(measured ? `${Math.round(level * 100)}%` : '—', x, meterY + 15, cellW - 3);
    ctx.fillStyle = '#2a4050'; ctx.fillRect(x, meterY + 23, cellW - 7, 2);
    if (measured) { ctx.fillStyle = accent; ctx.fillRect(x, meterY + 23, (cellW - 7) * level, 2); }
  });
}

/**
 * Previsualizador 3D ergonómico y anatómico dentro del monitor cardíaco.
 * Apoyado sobre la grilla en el fondo, con perspectiva 3D, transparencia,
 * morfología de dedo humano y guía milimétrica sutil.
 * Se pinta ANTES de la onda cardíaca para que las señales fluyan por encima sin taparse.
 */
export function drawPreviewWell3D(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  source: HTMLVideoElement | null,
  _contactState?: string,
  anim?: PreviewWellAnim,
): void {
  const p = state.props;
  const nowMs = Number.isFinite(state.now) ? state.now : 0;
  const hasVideo = p.isMonitoring && !!source && source.readyState >= 2
    && source.videoWidth > 0 && source.videoHeight > 0;
  const evidence = p.isMonitoring && hasVideo ? p.diagnostics?.placementEvidence : undefined;
  const reduced = state.reducedMotion === true;
  const view = deriveWellGuide({
    evidence,
    acquisitionStage: p.diagnostics?.acquisitionStage,
    hasVideo,
    nowMs,
    beatPulse: state.sweepPulse,
    reducedMotion: reduced,
  });

  // Salida rápida si la opacidad animada es nula o no se está monitoreando
  const alphaAnim = clamp(anim?.alpha ?? (p.isMonitoring ? 1 : 0), 0, 1);
  if (!p.isMonitoring || alphaAnim <= 0.005) {
    // Si no está monitoreando, asegurar estado limpio sin imagen ni fps previos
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
    ctx.fillText('Sin imagen', card.x, card.y);
    ctx.fillText(fpsLabel, card.x, card.y);
    drawCaptureMeters(ctx, card, meters, '#9cb8cd');
    ctx.restore();
    return;
  }

  const { plot } = state.layout;
  const proj = makeProjector(state);

  // Expansión animada: pequeña al inicio (0.16) y se adelanta/amplía al apoyar el dedo (1.0)
  const expansion = clamp(anim?.expansion ?? (evidence && evidence.seal > 0.05 ? 1 : 0.16), 0.14, 1);
  const zRange = proj.zFar - proj.zNear;

  // Profundidad en perspectiva:
  // Cuando expansion es chica, el borde cercano está más lejos (zn ~ +0.50*zRange) y el semiancho es pequeño.
  // Cuando se amplía, zn avanza hacia el observador (zn ~ +0.18*zRange) y el semiancho se ensancha ergonómicamente.
  const znFrac = 0.52 - 0.34 * expansion; // 0.52 -> 0.18
  const zfFrac = 0.94;
  const zn = proj.zNear + znFrac * zRange;
  const zf = proj.zNear + zfFrac * zRange;
  const halfW = plot.w * (0.15 + 0.46 * expansion);

  const farPt = proj.floorPoint(0, zf);
  const nearPt = proj.floorPoint(0, zn);
  const farY = farPt.y;
  const nearY = nearPt.y;

  const ready = view.phase === 'LOCKED';
  const isOptimal = (ready || (evidence?.alignment ?? 0) > 0.82) &&
    Math.abs(evidence?.offset?.x ?? 0) < 0.08 && Math.abs(evidence?.offset?.y ?? 0) < 0.08;
  const accent = isOptimal ? '#83e6c9' : evidence?.pressure === 'HEAVY' ? '#ff9d98' : evidence ? '#f1d299' : '#9cb8cd';

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.globalAlpha = alphaAnim;

  // 1) Pozo óptico tridimensional hundido en la grilla (efecto dorso del celular)
  drawOpticalChamberRecess(ctx, proj, halfW, zn, zf, isOptimal);

  // 2) Base de cristal biológico profundo con gradiente de absorción dérmica
  ctx.save();
  traceAnatomicalFingerPath(ctx, proj, halfW, zn, zf);
  const glassGrad = ctx.createLinearGradient(0, farY, 0, nearY);
  glassGrad.addColorStop(0, 'rgba(35, 6, 14, 0.65)');
  glassGrad.addColorStop(0.45, 'rgba(20, 4, 10, 0.78)');
  glassGrad.addColorStop(1, 'rgba(8, 2, 6, 0.88)');
  ctx.fillStyle = glassGrad;
  ctx.fill();
  ctx.restore();

  // 3) Dedo que viene desde el dorso: transiluminación tisular, dispersión óptica y video
  if (hasVideo && source) {
    ctx.save();
    traceAnatomicalFingerPath(ctx, proj, halfW, zn, zf);
    ctx.clip();

    // 3a) Epicentro de dispersión subdérmica de fotones (Rayleigh/Mie) del flash LED trasero
    const centerZ = zn + (1 - 0.40) * (zf - zn);
    const pulpCenter = proj.floorPoint(0, centerZ);
    const pulseMod = reduced ? 0 : Math.max(state.sweepPulse, 0);
    const rCore = 8 * pulpCenter.scale;
    const rScattered = halfW * (0.85 + 0.15 * pulseMod) * pulpCenter.scale;

    const sssGrad = ctx.createRadialGradient(
      pulpCenter.x, pulpCenter.y, rCore,
      pulpCenter.x, pulpCenter.y, Math.max(rCore + 15, rScattered),
    );
    sssGrad.addColorStop(0, `rgba(255, 215, 140, ${(0.82 + 0.12 * pulseMod).toFixed(3)})`);
    sssGrad.addColorStop(0.18, `rgba(255, 115, 45, ${(0.80 + 0.10 * pulseMod).toFixed(3)})`);
    sssGrad.addColorStop(0.42, `rgba(215, 22, 48, ${(0.78 + 0.08 * pulseMod).toFixed(3)})`);
    sssGrad.addColorStop(0.72, 'rgba(135, 12, 28, 0.70)');
    sssGrad.addColorStop(1, 'rgba(40, 4, 14, 0.88)');
    ctx.fillStyle = sssGrad;
    ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

    // 3b) Muestreo proyectivo del video real con transparencia fisiológica
    const videoAlpha = 0.58 + (reduced ? 0 : 0.06 * Math.sin(nowMs / 700));
    drawFloorWarpedVideoToFinger(ctx, source, proj, halfW, zn, zf, farY, nearY, videoAlpha);

    // 3c) Crestas papilares de la huella digital en perspectiva 3D iluminadas por transiluminación
    drawDermatoglyphicRidges3D(ctx, proj, halfW, zn, zf, nowMs, reduced);

    // 3d) Viñeta periférica volumétrica (curvatura esferoidal de la yema carnosa)
    const radInner = halfW * 0.28 * pulpCenter.scale;
    const radOuter = halfW * 1.12 * pulpCenter.scale;
    const vignette = ctx.createRadialGradient(
      pulpCenter.x, pulpCenter.y, radInner,
      pulpCenter.x, pulpCenter.y, Math.max(radInner + 10, radOuter),
    );
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vignette.addColorStop(0.60, 'rgba(2, 6, 12, 0.32)');
    vignette.addColorStop(1, 'rgba(2, 3, 6, 0.85)');
    ctx.fillStyle = vignette;
    ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

    ctx.restore();
  } else if (!hasVideo && p.isMonitoring) {
    // Modo búsqueda: suave retículo de espera en la cámara posterior
    ctx.save();
    traceAnatomicalFingerPath(ctx, proj, halfW, zn, zf);
    ctx.clip();
    const waitPulse = reduced ? 0.3 : 0.2 + 0.15 * Math.sin(nowMs / 400);
    ctx.fillStyle = `rgba(22, 36, 52, ${waitPulse.toFixed(3)})`;
    ctx.fill();
    ctx.restore();
  }

  // 4) Guía colimadora holográfica milimétrica en el eje óptico
  if (p.isMonitoring) {
    drawSubtleFingerGuidance(ctx, proj, halfW, zn, zf, view, evidence, nowMs, state.sweepPulse, reduced);
  }

  // 5) Bisel luminoso ergonómico de la anatomía del dedo
  ctx.save();
  traceAnatomicalFingerPath(ctx, proj, halfW, zn, zf);
  const rimGrad = ctx.createLinearGradient(0, farY, 0, nearY);
  rimGrad.addColorStop(0, `rgba(${isOptimal ? '131,230,201' : '156,184,205'}, 0.40)`);
  rimGrad.addColorStop(0.5, accent);
  rimGrad.addColorStop(1, `rgba(${isOptimal ? '131,230,201' : '156,184,205'}, 0.65)`);
  ctx.strokeStyle = rimGrad;
  ctx.lineWidth = isOptimal ? 1.6 : 1.2;
  ctx.shadowColor = accent;
  ctx.shadowBlur = isOptimal ? 7 : 3;
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Marcas fiduciales micrométricas en las falanges
  for (const vPos of [0.30, 0.55, 0.80]) {
    const uPos = fingerAnatomicalHalfWidth(vPos);
    const zPos = zn + (1 - vPos) * (zf - zn);
    const pR = proj.floorPoint(uPos * 2 * halfW, zPos);
    const pL = proj.floorPoint(-uPos * 2 * halfW, zPos);
    ctx.beginPath();
    ctx.moveTo(pR.x - 2, pR.y);
    ctx.lineTo(pR.x + 4, pR.y);
    ctx.moveTo(pL.x - 4, pL.y);
    ctx.lineTo(pL.x + 2, pL.y);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();

  // 6) Destello diagonal de cristal de lente zafiro sobre la cámara
  drawSapphireLensGlint(ctx, farY, nearY, plot.w, proj.vpX);

  ctx.restore();
}

