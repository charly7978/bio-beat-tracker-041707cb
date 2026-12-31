import { isPhysiologicalRR } from '@/utils/physio';
import type { PpgRenderState } from './ppgCanvasRenderer';
import { FONT_MONO } from './ppgCanvasRenderer';

/**
 * RITMO EN VIVO: Poincaré (RRₙ vs RRₙ₊₁) + Tacograma de intervalos RR.
 *
 * Cuarto modo de la vista híbrida. Calcula SD1 y SD2 reales sobre los últimos
 * intervalos RR fisiológicos observados y dibuja el tacograma diferenciando
 * claramente intervalos válidos de huecos no fisiológicos o descartados.
 */
export function drawLiveRhythm(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { plot } = state.layout;
  if (plot.w <= 0 || plot.h < 40) return;

  const rawRR = state.props.rrIntervals ?? [];
  const tail = rawRR.slice(-40);
  const validRR = tail.filter(isPhysiologicalRR);

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.fillStyle = 'rgba(8, 13, 16, 0.94)';
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

  const compact = plot.w < 460;
  const splitX = plot.x + Math.round(plot.w * (compact ? 0.45 : 0.42));

  // Separador vertical entre Poincaré (izquierda) y Tacograma (derecha)
  ctx.strokeStyle = 'rgba(140, 170, 185, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(splitX, plot.y + 4);
  ctx.lineTo(splitX, plot.y + plot.h - 4);
  ctx.stroke();

  drawLivePoincare(ctx, validRR, plot.x, plot.y, splitX - plot.x, plot.h, compact);
  drawLiveTachogram(ctx, tail, splitX, plot.y, plot.x + plot.w - splitX, plot.h, compact);

  ctx.restore();
}

function drawLivePoincare(
  ctx: CanvasRenderingContext2D,
  rr: readonly number[],
  x: number,
  y: number,
  w: number,
  h: number,
  compact: boolean,
): void {
  const padTop = 18;
  const padSide = 14;
  const padBot = 10;
  const size = Math.max(24, Math.min(w - padSide * 2, h - padTop - padBot));
  const ox = x + Math.round((w - size) / 2);
  const oy = y + padTop + Math.round((h - padTop - padBot - size) / 2);

  ctx.fillStyle = '#8fd3e8';
  ctx.font = `500 ${compact ? 10 : 11}px system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.fillText('POINCARÉ', x + 8, y + 13);

  if (rr.length < 3) {
    ctx.fillStyle = '#a9c2cc';
    ctx.font = `${compact ? 10 : 11}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('Esperando RR…', x + w / 2, y + h / 2 + 4);
    return;
  }

  // Calcular pares (RR_n, RR_{n+1}) y SD1 / SD2 reales
  let sumRR = 0;
  for (const v of rr) sumRR += v;
  const meanRR = sumRR / rr.length;

  let sumSqDiff = 0;
  let sumSqMean = 0;
  for (let i = 0; i < rr.length; i++) {
    sumSqMean += (rr[i] - meanRR) ** 2;
    if (i > 0) sumSqDiff += (rr[i] - rr[i - 1]) ** 2;
  }
  const sdnn = Math.sqrt(sumSqMean / rr.length);
  const sdsd = Math.sqrt(sumSqDiff / (rr.length - 1));
  const sd1 = Math.sqrt(0.5 * sdsd * sdsd);
  const sd2Sq = Math.max(0, 2 * sdnn * sdnn - 0.5 * sdsd * sdsd);
  const sd2 = Math.sqrt(sd2Sq);

  ctx.fillStyle = '#a9c2cc';
  ctx.font = `${compact ? 9 : 10}px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.fillText(`SD1 ${Math.round(sd1)} · SD2 ${Math.round(sd2)}`, x + w - 8, y + 13);

  let minV = 350;
  let maxV = 1350;
  for (const v of rr) {
    if (v < minV) minV = Math.max(250, Math.floor((v - 60) / 50) * 50);
    if (v > maxV) maxV = Math.min(2000, Math.ceil((v + 60) / 50) * 50);
  }
  const span = Math.max(200, maxV - minV);
  const toX = (v: number) => ox + ((v - minV) / span) * size;
  const toY = (v: number) => oy + size - ((v - minV) / span) * size;

  // Caja y línea de identidad
  ctx.strokeStyle = 'rgba(140, 170, 185, 0.22)';
  ctx.lineWidth = 1;
  ctx.strokeRect(ox, oy, size, size);

  ctx.setLineDash([3, 4]);
  ctx.strokeStyle = 'rgba(140, 170, 185, 0.25)';
  ctx.beginPath();
  ctx.moveTo(ox, oy + size);
  ctx.lineTo(ox + size, oy);
  ctx.stroke();
  ctx.setLineDash([]);

  // Elipses SD1/SD2 centradas en (meanRR, meanRR)
  const cx = toX(meanRR);
  const cy = toY(meanRR);
  const r1 = Math.max(2, (sd1 / span) * size);
  const r2 = Math.max(2, (sd2 / span) * size);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-Math.PI / 4);
  ctx.strokeStyle = 'rgba(126, 224, 180, 0.55)';
  ctx.fillStyle = 'rgba(126, 224, 180, 0.08)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.ellipse(0, 0, r2, r1, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Puntos atenuados por antigüedad
  const pairCount = rr.length - 1;
  for (let i = 0; i < pairCount; i++) {
    const alpha = 0.2 + 0.8 * ((i + 1) / pairCount);
    const px = toX(rr[i]);
    const py = toY(rr[i + 1]);
    const isLatest = i === pairCount - 1;
    ctx.fillStyle = isLatest ? '#eef7f4' : `rgba(126, 224, 180, ${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(px, py, isLatest ? 3 : 2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawLiveTachogram(
  ctx: CanvasRenderingContext2D,
  tail: readonly number[],
  x: number,
  y: number,
  w: number,
  h: number,
  compact: boolean,
): void {
  ctx.fillStyle = '#7ee0b4';
  ctx.font = `500 ${compact ? 10 : 11}px system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.fillText('TACOGRAMA RR', x + 8, y + 13);

  const valid = tail.filter(isPhysiologicalRR);
  if (valid.length < 2) {
    ctx.fillStyle = '#a9c2cc';
    ctx.font = `${compact ? 10 : 11}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('Esperando intervalos…', x + w / 2, y + h / 2 + 4);
    return;
  }

  const lastRR = valid[valid.length - 1];
  ctx.fillStyle = '#a9c2cc';
  ctx.font = `${compact ? 9 : 10}px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.fillText(`${Math.round(lastRR)} ms`, x + w - 8, y + 13);

  const padL = 10;
  const padR = 10;
  const padT = 22;
  const padB = 10;
  const gw = Math.max(20, w - padL - padR);
  const gh = Math.max(20, h - padT - padB);
  const gx = x + padL;
  const gy = y + padT;

  let minV = Infinity;
  let maxV = -Infinity;
  for (const v of valid) {
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const padRange = Math.max(60, (maxV - minV) * 0.2);
  const lo = minV - padRange;
  const hi = maxV + padRange;
  const span = Math.max(100, hi - lo);

  const n = tail.length;
  const stepX = n > 1 ? gw / (n - 1) : gw;

  // Dibujar tramos válidos continuos; huecos no fisiológicos se marcan en ámbar/rojo
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  let drawing = false;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const val = tail[i];
    const px = gx + i * stepX;
    if (isPhysiologicalRR(val)) {
      const py = gy + gh - ((val - lo) / span) * gh;
      if (!drawing) {
        ctx.moveTo(px, py);
        drawing = true;
      } else {
        ctx.lineTo(px, py);
      }
    } else {
      if (drawing) {
        ctx.strokeStyle = '#7ee0b4';
        ctx.stroke();
        ctx.beginPath();
        drawing = false;
      }
      // Marca vertical discreta de intervalo descartado/artefacto
      ctx.fillStyle = 'rgba(240, 177, 92, 0.35)';
      ctx.fillRect(px - 1.5, gy, 3, gh);
    }
  }
  if (drawing) {
    ctx.strokeStyle = '#7ee0b4';
    ctx.stroke();
  }

  // Puntos sobre los RR válidos
  for (let i = 0; i < n; i++) {
    const val = tail[i];
    if (!isPhysiologicalRR(val)) continue;
    const px = gx + i * stepX;
    const py = gy + gh - ((val - lo) / span) * gh;
    ctx.fillStyle = i === n - 1 ? '#eef7f4' : '#7ee0b4';
    ctx.beginPath();
    ctx.arc(px, py, i === n - 1 ? 2.6 : 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
}
