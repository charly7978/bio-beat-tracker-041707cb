import { describe, it, expect } from 'vitest';
import { CifaV2Analyzer, CIFA2_COHERENCE_WARMUP } from '../cifaV2Analyzer';

function solidFrame(width: number, height: number, v: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe('CifaV2Analyzer (CPA-CCE)', () => {
  it('escena plana uniforme: quieto, sin desplazamiento inventado', () => {
    const a = new CifaV2Analyzer();
    const f = solidFrame(64, 48, 150);
    a.trackGlobalMotion(f, 64, 48);
    const m = a.trackGlobalMotion(f, 64, 48);
    expect(m.shiftX).toBe(0);
    expect(m.shiftY).toBe(0);
    expect(m.nccPeak).toBe(1);
    expect(m.nccMotion).toBe(0);
    expect(m.localOcclusion).toBe(false);
  });

  it('cambio abrupto global: NCC colapsa y motion satura', () => {
    const a = new CifaV2Analyzer();
    a.trackGlobalMotion(solidFrame(64, 48, 220), 64, 48);
    // Segunda escena plana distinta: una plana + otra plana distinta no son
    // comparables por NCC (varianza cero por frame) → se reporta cambio total.
    const m = a.trackGlobalMotion(solidFrame(64, 48, 20), 64, 48);
    expect(m.nccMotion).toBe(1);
  });

  it('detecta traslación horizontal amplia (rango piramidal)', () => {
    const a = new CifaV2Analyzer();
    const w = 96;
    const h = 72;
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
    expect(m.nccPeak).toBeGreaterThan(0.85);
    expect(Math.abs(m.shiftX)).toBeGreaterThan(0);
    expect(m.nccMotion).toBeGreaterThanOrEqual(0);
    expect(m.nccMotion).toBeLessThanOrEqual(1);
  });

  it('coherencia tibia hasta el warmup y ~1 con pulso común', () => {
    const a = new CifaV2Analyzer();
    const valid = [true, true, true, true, true];
    for (let k = 0; k < CIFA2_COHERENCE_WARMUP - 1; k++) {
      const g = [0, 1, 2, 3, 4].map((s) => 130 + 3 * Math.sin((2 * Math.PI * k) / 24) + s);
      const early = a.updateRoiCoherence(g, valid);
      expect(early.warm).toBe(false);
      expect(early.global).toBe(0);
    }
    for (let k = CIFA2_COHERENCE_WARMUP - 1; k < CIFA2_COHERENCE_WARMUP + 24; k++) {
      const g = [0, 1, 2, 3, 4].map((s) => 130 + 3 * Math.sin((2 * Math.PI * k) / 24) + s);
      a.updateRoiCoherence(g, valid);
    }
    const g = [0, 1, 2, 3, 4].map((s) => 130 + 3 * Math.sin((2 * Math.PI * 40) / 24) + s);
    const coh = a.updateRoiCoherence(g, valid);
    expect(coh.warm).toBe(true);
    expect(coh.global).toBeGreaterThan(0.85);
  });

  it('ROI en antifase pierde coherencia y SNR frente a las sanas', () => {
    const a = new CifaV2Analyzer();
    const valid = [true, true, true, true, true];
    for (let k = 0; k < 40; k++) {
      const pulse = 3 * Math.sin((2 * Math.PI * k) / 24);
      a.updateRoiCoherence([130 + pulse, 131 + pulse, 129 + pulse, 132 + pulse, 130 - pulse], valid);
    }
    const coh = a.updateRoiCoherence([130, 131, 129, 132, 130], valid);
    expect(coh.warm).toBe(true);
    expect(coh.perRoi[4]).toBeLessThan(coh.perRoi[0]);
  });

  it('con <2 ROIs válidas la coherencia se declara tibia', () => {
    const a = new CifaV2Analyzer();
    for (let k = 0; k < 40; k++) {
      a.updateRoiCoherence([130, 0, 0, 0, 0], [true, false, false, false, false]);
    }
    const coh = a.updateRoiCoherence([130, 0, 0, 0, 0], [true, false, false, false, false]);
    expect(coh.warm).toBe(false);
    expect(coh.global).toBe(0);
  });

  it('reset restaura el estado inicial', () => {
    const a = new CifaV2Analyzer();
    const f = solidFrame(64, 48, 150);
    a.trackGlobalMotion(f, 64, 48);
    a.trackGlobalMotion(f, 64, 48);
    a.reset();
    const m = a.trackGlobalMotion(f, 64, 48);
    expect(m.nccPeak).toBe(1);
    expect(m.shiftX).toBe(0);
  });
});
