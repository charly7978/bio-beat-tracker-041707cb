import { describe, it, expect } from 'vitest';
import { FaceCorrelationAnalyzer, CIFA_COHERENCE_WARMUP } from '../faceCorrelationAnalyzer';

function skinFrame(width: number, height: number, r: number, g: number, b: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe('FaceCorrelationAnalyzer (CIFA)', () => {
  it('escena plana uniforme: sin varianza no hay desplazamiento inventado', () => {
    const a = new FaceCorrelationAnalyzer();
    const f = skinFrame(64, 48, 180, 130, 100);
    a.trackGlobalMotion(f, 64, 48);
    const m = a.trackGlobalMotion(f, 64, 48);
    expect(m.shiftX).toBe(0);
    expect(m.shiftY).toBe(0);
    expect(m.nccPeak).toBe(1);
    expect(m.nccMotion).toBe(0);
  });

  it('cambio abrupto no periódico: NCC colapsa y nccMotion satura a 1', () => {
    const a = new FaceCorrelationAnalyzer();
    // Mitades invertidas (no periódico: ningún desplazamiento ±2 celdas
    // realinea 32 px de mitad; el pico honesto queda bajo).
    const halves = (flip: boolean): Uint8ClampedArray => {
      const w = 64;
      const h = 48;
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const left = x < w / 2;
          const bright = left !== flip;
          const v = bright ? 220 : 20;
          rgba[idx] = v;
          rgba[idx + 1] = v;
          rgba[idx + 2] = v;
          rgba[idx + 3] = 255;
        }
      }
      return rgba;
    };
    a.trackGlobalMotion(halves(false), 64, 48);
    const m = a.trackGlobalMotion(halves(true), 64, 48);
    expect(m.nccPeak).toBeLessThan(0.5);
    expect(m.nccMotion).toBe(1);
  });

  it('textura periódica desplazada un período: la NCC la sigue (pico 1, shift real)', () => {
    const a = new FaceCorrelationAnalyzer();
    // Damero de período 4 px: invertirlo equivale a trasladarlo un período.
    // La NCC honesta da pico 1 CON desplazamiento (no es quietud).
    const checker = (flip: boolean): Uint8ClampedArray => {
      const w = 64;
      const h = 48;
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const on = ((x >> 2) + (y >> 2)) % 2 === 0;
          const v = (on !== flip ? 220 : 20);
          rgba[idx] = v;
          rgba[idx + 1] = v;
          rgba[idx + 2] = v;
          rgba[idx + 3] = 255;
        }
      }
      return rgba;
    };
    a.trackGlobalMotion(checker(false), 64, 48);
    const m = a.trackGlobalMotion(checker(true), 64, 48);
    expect(m.nccPeak).toBeGreaterThan(0.9);
    expect(Math.abs(m.shiftX) + Math.abs(m.shiftY)).toBeGreaterThan(0);
  });

  it('detecta traslación horizontal y la cuantifica en px', () => {
    const a = new FaceCorrelationAnalyzer();
    const w = 96;
    const h = 72;
    // Bloque claro desplazado 6 px a la derecha entre frames.
    const paint = (dx: number): Uint8ClampedArray => {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const inside = x >= 20 + dx && x < 50 + dx && y >= 20 && y < 52;
          rgba[idx] = inside ? 200 : 40;
          rgba[idx + 1] = inside ? 150 : 40;
          rgba[idx + 2] = inside ? 120 : 40;
          rgba[idx + 3] = 255;
        }
      }
      return rgba;
    };
    a.trackGlobalMotion(paint(0), w, h);
    const m = a.trackGlobalMotion(paint(6), w, h);
    // Rejilla de 32 celdas sobre 96 px: 1 celda = 3 px; 6 px = 2 celdas.
    expect(m.shiftX).toBeCloseTo(6, 0);
    expect(m.nccPeak).toBeGreaterThan(0.9);
    expect(m.nccMotion).toBeGreaterThanOrEqual(0);
    expect(m.nccMotion).toBeLessThanOrEqual(1);
  });

  it('coherencia tibia hasta el warmup y luego ~1 con pulso común', () => {
    const a = new FaceCorrelationAnalyzer();
    const valid = [true, true, true, true, true];
    // Pulso común determinista (misma fase en las 5 ROIs) + offset por ROI.
    for (let k = 0; k < CIFA_COHERENCE_WARMUP - 1; k++) {
      const g = [0, 1, 2, 3, 4].map((s) => 130 + 3 * Math.sin((2 * Math.PI * k) / 24) + s);
      const early = a.updateRoiCoherence(g, valid);
      expect(early.warm).toBe(false);
      expect(early.global).toBe(0);
    }
    for (let k = CIFA_COHERENCE_WARMUP - 1; k < CIFA_COHERENCE_WARMUP + 24; k++) {
      const g = [0, 1, 2, 3, 4].map((s) => 130 + 3 * Math.sin((2 * Math.PI * k) / 24) + s);
      a.updateRoiCoherence(g, valid);
    }
    const g = [0, 1, 2, 3, 4].map((s) => 130 + 3 * Math.sin((2 * Math.PI * 40) / 24) + s);
    const coh = a.updateRoiCoherence(g, valid);
    expect(coh.warm).toBe(true);
    expect(coh.global).toBeGreaterThan(0.9);
    for (const v of coh.perRoi) expect(v).toBeGreaterThan(0.9);
  });

  it('una ROI contaminada pierde coherencia frente a las sanas', () => {
    const a = new FaceCorrelationAnalyzer();
    const valid = [true, true, true, true, true];
    for (let k = 0; k < 40; k++) {
      const pulse = 3 * Math.sin((2 * Math.PI * k) / 24);
      // ROI 4 con oscilación en antifase (contaminación local de movimiento).
      const g = [
        130 + pulse,
        131 + pulse,
        129 + pulse,
        132 + pulse,
        130 - pulse,
      ];
      a.updateRoiCoherence(g, valid);
    }
    const coh = a.updateRoiCoherence([130, 131, 129, 132, 130], valid);
    expect(coh.warm).toBe(true);
    expect(coh.perRoi[4]).toBeLessThan(coh.perRoi[0]);
    expect(coh.perRoi[4]).toBeLessThan(0.5);
  });

  it('con <2 ROIs válidas la coherencia se declara tibia (sin inventar)', () => {
    const a = new FaceCorrelationAnalyzer();
    for (let k = 0; k < 40; k++) {
      a.updateRoiCoherence([130, 0, 0, 0, 0], [true, false, false, false, false]);
    }
    const coh = a.updateRoiCoherence([130, 0, 0, 0, 0], [true, false, false, false, false]);
    expect(coh.warm).toBe(false);
    expect(coh.global).toBe(0);
  });

  it('reset deja el analizador en estado inicial', () => {
    const a = new FaceCorrelationAnalyzer();
    const f = skinFrame(64, 48, 180, 130, 100);
    a.trackGlobalMotion(f, 64, 48);
    a.trackGlobalMotion(f, 64, 48);
    a.reset();
    const m = a.trackGlobalMotion(f, 64, 48);
    expect(m.nccPeak).toBe(1);
    expect(m.shiftX).toBe(0);
    const coh = a.updateRoiCoherence([130, 131, 129, 132, 130], [true, true, true, true, true]);
    expect(coh.warm).toBe(false);
  });
});
