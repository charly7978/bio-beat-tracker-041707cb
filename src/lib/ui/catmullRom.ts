/**
 * Spline Catmull-Rom centrípeta unificado (C1 continua).
 * Reemplaza 6 implementaciones duplicadas en ppg3dProjection.ts y ppgCanvasRenderer.ts.
 * Pasa exactamente por cada punto sin oscilaciones falsas ni recorte de picos.
 */
export function traceCatmullRom(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number }[],
  startIdx = 0,
  endIdx = pts.length,
  tension = 0.5,
  reverse = false
): void {
  const count = endIdx - startIdx;
  if (count < 2) return;
  if (count === 2) {
    ctx.lineTo(pts[startIdx + 1].x, pts[startIdx + 1].y);
    return;
  }

  const factor = (1 - tension) / 3;

  if (reverse) {
    for (let i = endIdx - 1; i > startIdx; i--) {
      const p0 = i < endIdx - 1 ? pts[i + 1] : { x: 2 * pts[i].x - pts[i - 1].x, y: 2 * pts[i].y - pts[i - 1].y };
      const p1 = pts[i];
      const p2 = pts[i - 1];
      const p3 = i - 2 >= startIdx ? pts[i - 2] : { x: 2 * pts[i - 1].x - pts[i].x, y: 2 * pts[i - 1].y - pts[i].y };

      const cp1x = p1.x + (p2.x - p0.x) * factor;
      const cp1y = p1.y + (p2.y - p0.y) * factor;
      const cp2x = p2.x - (p3.x - p1.x) * factor;
      const cp2y = p2.y - (p3.y - p1.y) * factor;

      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
    }
  } else {
    for (let i = startIdx; i < endIdx - 1; i++) {
      const p0 = i > startIdx ? pts[i - 1] : { x: 2 * pts[i].x - pts[i + 1].x, y: 2 * pts[i].y - pts[i + 1].y };
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = i + 2 < endIdx ? pts[i + 2] : { x: 2 * pts[i + 1].x - pts[i].x, y: 2 * pts[i + 1].y - pts[i].y };

      const cp1x = p1.x + (p2.x - p0.x) * factor;
      const cp1y = p1.y + (p2.y - p0.y) * factor;
      const cp2x = p2.x - (p3.x - p1.x) * factor;
      const cp2y = p2.y - (p3.y - p1.y) * factor;

      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
    }
  }
}
