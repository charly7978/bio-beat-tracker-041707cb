/**
 * Spline Catmull-Rom centrípeta unificado (C1 continua).
 * ÚNICA implementación para curvas sobre arrays de objetos en todo el repo
 * (onda 2D, trend strip). Pasa exactamente por cada punto sin oscilaciones
 * falsas ni recorte de picos.
 *
 * NOTA: ppg3dProjection.ts conserva sus dos variantes sobre Float32Array
 * (traceSmoothPath/traceSmoothPathRev) porque el camino caliente 3D exige
 * cero asignaciones sobre pools pre-asignados; adaptar objetos aquí
 * asignaría por punto y rompería el presupuesto de 60fps. Distinto requisito,
 * no duplicación.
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

/**
 * Variante segmentada por bandera (onda normal vs arritmia en el mismo path).
 * Dibuja solo el grupo indicado, cortando el trazo en los cambios de grupo
 * (sin líneas falsas entre segmentos). Devuelve si dibujó algo.
 * Reemplaza las copias locales de drawSignal.tracePass y drawTrendStrip.
 */
export function traceCatmullRomGrouped(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number; isArr: boolean }[],
  group: boolean,
  startIdx = 0,
  endIdx = pts.length,
  tension = 0.5
): boolean {
  let started = false;
  const factor = (1 - tension) / 3;
  for (let i = startIdx; i < endIdx; i++) {
    if (pts[i].isArr !== group) { started = false; continue; }
    if (!started) { ctx.moveTo(pts[i].x, pts[i].y); started = true; }
    else {
      const p0x = i > startIdx + 1 && pts[i - 2].isArr === group ? pts[i - 2].x : 2 * pts[i - 1].x - pts[i].x;
      const p0y = i > startIdx + 1 && pts[i - 2].isArr === group ? pts[i - 2].y : 2 * pts[i - 1].y - pts[i].y;
      const p1x = pts[i - 1].x;
      const p1y = pts[i - 1].y;
      const p2x = pts[i].x;
      const p2y = pts[i].y;
      const p3x = i + 1 < endIdx && pts[i + 1].isArr === group ? pts[i + 1].x : 2 * p2x - p1x;
      const p3y = i + 1 < endIdx && pts[i + 1].isArr === group ? pts[i + 1].y : 2 * p2y - p1y;
      const cp1x = p1x + (p2x - p0x) * factor;
      const cp1y = p1y + (p2y - p0y) * factor;
      const cp2x = p2x - (p3x - p1x) * factor;
      const cp2y = p2y - (p3y - p1y) * factor;
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2x, p2y);
    }
  }
  return started;
}
