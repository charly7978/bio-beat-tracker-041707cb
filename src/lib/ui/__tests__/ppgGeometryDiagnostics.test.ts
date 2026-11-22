import { describe, expect, it } from 'vitest';
import { normalizeDiagnosticRoi } from '../ppgGeometryDiagnostics';

describe('diagnóstico geométrico — ROI del Worker al encuadre', () => {
  it('convierte coordenadas de píxeles a la misma base [0..1] que el visor', () => {
    expect(normalizeDiagnosticRoi(
      { x: 80, y: 60, width: 160, height: 120 },
      { width: 320, height: 240 },
    )).toEqual({ left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 });
  });

  it('recorta los límites sin inventar un ROI si está fuera del cuadro', () => {
    expect(normalizeDiagnosticRoi(
      { x: -20, y: -30, width: 400, height: 300 },
      { width: 320, height: 240 },
    )).toEqual({ left: 0, top: 0, right: 1, bottom: 1 });
    expect(normalizeDiagnosticRoi(
      { x: 500, y: 0, width: 20, height: 20 },
      { width: 320, height: 240 },
    )).toBeNull();
  });

  it('usa la misma normalización que la diana de colocación', () => {
    const roi = { x: 48, y: 70, width: 80, height: 100 };
    const frame = { width: 320, height: 240 };
    expect(normalizeDiagnosticRoi(roi, frame)).toEqual({
      left: 0.15, top: 70 / 240, right: 0.4, bottom: 170 / 240,
    });
  });

  it('rechaza valores inválidos sin provocar fallos del monitor', () => {
    expect(normalizeDiagnosticRoi()).toBeNull();
    expect(normalizeDiagnosticRoi(
      { x: NaN, y: 0, width: 10, height: 10 },
      { width: 320, height: 240 },
    )).toBeNull();
    expect(normalizeDiagnosticRoi(
      { x: 0, y: 0, width: 10, height: 10 },
      { width: 0, height: 240 },
    )).toBeNull();
  });
});
