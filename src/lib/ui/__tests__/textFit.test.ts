/**
 * Suelo tipográfico del monitor.
 *
 * El fallo que corrigen estos helpers era concreto: las celdas dibujaban texto a tamaño fijo
 * sin medirlo, así que `"139/77"` a 22 px monoespaciada se salía de una celda de 75 px y
 * `"● VARIACIÓN"` a 8 px de una de 37 px. La regla aquí es: bajar hasta el suelo de 11 px
 * (Material 3 `typescale-label-small`) y, si aún no cabe, recortar con elipsis — nunca
 * desbordar sobre el vecino.
 */
import { describe, it, expect } from 'vitest';
import { fitFontPx, ellipsizeToWidth, measureTextPx } from '../textFit';

const FAMILY = 'ui-monospace, "SF Mono", monospace';

/** Contexto mínimo: `measureText` con ancho proporcional a la longitud (monoespaciada). */
function stubCtx(charPx = 6.6): CanvasRenderingContext2D {
  return {
    font: '',
    measureText: (t: string) => ({ width: t.length * charPx }) as TextMetrics,
  } as unknown as CanvasRenderingContext2D;
}

describe('fitFontPx', () => {
  it('conserva el tamaño de partida si el texto ya cabe', () => {
    expect(fitFontPx(stubCtx(), 'BPM', 200, 44, 11, FAMILY)).toBe(44);
  });

  it('baja sólo hasta el suelo de 11 px', () => {
    const px = fitFontPx(stubCtx(), '139/77', 59, 26, 11, FAMILY);
    expect(px).toBeGreaterThanOrEqual(11);
    expect(px).toBeLessThanOrEqual(26);
  });

  it('nunca devuelve menos que el suelo, por estrecho que sea el hueco', () => {
    expect(fitFontPx(stubCtx(), 'RMSSD', 8, 22, 11, FAMILY)).toBe(11);
  });

  it('nunca agranda un tamaño que el llamador ya eligió por debajo del suelo', () => {
    // El suelo es un tope de encogimiento, no un mínimo a imponer: si un llamador pide
    // 9 px (rótulo deliberadamente pequeño), `fitFontPx` no lo infla a 11.
    expect(fitFontPx(stubCtx(), 'OK', 200, 9, 11, FAMILY)).toBe(9);
  });

  it('un hueco no positivo devuelve el suelo sin lanzar', () => {
    expect(fitFontPx(stubCtx(), 'IBI', 0, 22, 11, FAMILY)).toBe(11);
  });

  it('texto vacío devuelve el suelo', () => {
    expect(fitFontPx(stubCtx(), '', 100, 22, 11, FAMILY)).toBe(11);
  });
});

describe('ellipsizeToWidth', () => {
  it('deja intacto lo que ya cabe', () => {
    const ctx = stubCtx();
    expect(ellipsizeToWidth(ctx, 'BPM', 200)).toBe('BPM');
  });

  it('añade elipsis y respeta el ancho máximo con el ancho real medido', () => {
    const ctx = stubCtx();
    const max = 40;
    const out = ellipsizeToWidth(ctx, 'SDNN 435ms', max);
    expect(out.endsWith('…')).toBe(true);
    expect(measureTextPx(ctx, out)).toBeLessThanOrEqual(max);
  });

  it('devuelve vacío si ni la elipsis cabe', () => {
    expect(ellipsizeToWidth(stubCtx(), 'IBI', 2)).toBe('');
  });

  it('nunca produce una cadena más larga que la original', () => {
    const ctx = stubCtx();
    for (let max = 6; max < 80; max += 3) {
      const out = ellipsizeToWidth(ctx, 'RMSSD 572ms', max);
      expect(out.length).toBeLessThanOrEqual('RMSSD 572ms'.length);
      if (out) expect(measureTextPx(ctx, out)).toBeLessThanOrEqual(max);
    }
  });
});

describe('measureTextPx', () => {
  it('devuelve 0 para cadena vacía', () => {
    expect(measureTextPx(stubCtx(), '')).toBe(0);
  });
});