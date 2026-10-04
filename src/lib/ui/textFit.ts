/**
 * TIPOGRAFÍA MEDIBLE PARA EL MONITOR PPG.
 *
 * Problema que resuelve: el renderer dibujaba texto a tamaño fijo sin medirlo. Con celdas
 * de 37–75 px y cadenas de 6–9 caracteres en monoespaciada, `drawMetricCell` y el pie
 * desbordaban sobre la celda vecina (ver `docs/optical-bay-design.md` §1, D6/D7).
 *
 * Regla de suelo tipográfico: Material Design 3 fija el mínimo legible en 12 px para
 * cuerpo y 11 px para etiquetas (`typescale-body-small` / `typescale-label-small`). Aquí
 * `fitFontPx` deja de *encoger por debajo* del suelo y, en su lugar, recorta el texto con
 * elipsis: es preferible perder el último carácter de un rótulo a dibujarlo sobre su
 * vecino. El suelo nominal se aplica en los llamadores que declaran su `minPx`.
 */

/** Anchura en px del texto con la fuente activa del contexto. */
export function measureTextPx(ctx: CanvasRenderingContext2D, text: string): number {
  if (text.length === 0) return 0;
  return ctx.measureText(text).width;
}

/**
 * Mayor tamaño en px (de `startPx` hacia abajo, en pasos de 0,5 px) con el que `text`
 * cabe en `maxW`. Devuelve el tamaño efectivo. Nunca baja de `minPx`.
 */
export function fitFontPx(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  startPx: number,
  minPx: number,
  family: string,
  weight: 'bold' | 'normal' = 'bold'
): number {
  const setSize = (px: number) => {
    ctx.font = `${weight} ${px}px ${family}`;
  };
  if (maxW <= 0 || text.length === 0) return minPx;
  const floor = Math.max(1, Math.min(minPx, startPx));
  let px = Math.max(floor, startPx);
  setSize(px);
  if (ctx.measureText(text).width <= maxW) return px;
  // Descenso lineal: como máximo 12 pasos para no castigar el frame budget del hot path.
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    px = Math.max(floor, startPx - ((startPx - floor) * i) / steps);
    setSize(px);
    if (ctx.measureText(text).width <= maxW) return px;
  }
  return floor;
}

/** Recorta por el final con elipsis hasta que el texto quepa en `maxW`. */
export function ellipsizeToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number
): string {
  if (text.length === 0 || maxW <= 0) return '';
  if (ctx.measureText(text).width <= maxW) return text;
  const ell = '…';
  const ellW = ctx.measureText(ell).width;
  if (ellW > maxW) return '';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid)).width + ellW <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? `${text.slice(0, lo).trimEnd()}${ell}` : '';
}

/**
 * Escribe `text` centrado en `cx`, auto-ajustado al ancho disponible y recortado con
 * elipsis si el suelo tipográfico impide que quepa. No desborda jamás.
 * Devuelve el tamaño realmente usado para que el llamador escale el alto de línea.
 */
export function drawFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  baselineY: number,
  maxW: number,
  startPx: number,
  minPx: number,
  family: string,
  opts: { align?: CanvasTextAlign; weight?: 'bold' | 'normal' } = {}
): number {
  const align = opts.align ?? 'center';
  const weight = opts.weight ?? 'bold';
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  const px = fitFontPx(ctx, text, maxW, startPx, minPx, family, weight);
  const drawn = ellipsizeToWidth(ctx, text, maxW);
  ctx.fillText(drawn, cx, baselineY);
  return px;
}