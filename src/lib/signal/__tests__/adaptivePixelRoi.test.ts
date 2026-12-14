import { describe, expect, it } from 'vitest';
import {
  AdaptivePixelRoi,
  TransferQualityModel,
  displacementPenaltyFrom,
  maskTemporalCorrelation,
  opticalDensity,
  perfusionIndexFromOpticalDensity,
} from '../adaptivePixelRoi';

const ImageDataCtor: typeof ImageData =
  (globalThis as unknown as { ImageData?: typeof ImageData }).ImageData ??
  (class {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    constructor(data: Uint8ClampedArray, w: number, h: number) {
      this.data = data;
      this.width = w;
      this.height = h;
    }
  } as unknown as typeof ImageData);
(globalThis as unknown as { ImageData: typeof ImageData }).ImageData =
  ImageDataCtor;

function makeFrame(
  w: number,
  h: number,
  colorAt: (x: number, y: number) => [number, number, number],
): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = colorAt(x, y);
      const i = (y * w + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return new ImageDataCtor(data, w, h);
}

describe('Beer-Lambert diferencial — utilidades', () => {
  it('la densidad óptica es monótona y finita', () => {
    expect(opticalDensity(255)).toBeCloseTo(0, 6);
    expect(opticalDensity(0)).toBeCloseTo(Math.log(256), 6);
    expect(opticalDensity(128)).toBeGreaterThan(opticalDensity(200));
  });

  it('convierte varianza de OD en AC/DC fisiológico', () => {
    expect(perfusionIndexFromOpticalDensity(1, 0)).toBe(0);
    const ac = perfusionIndexFromOpticalDensity(1, 0.5 * 0.02 * 0.02);
    expect(ac).toBeCloseTo(0.02, 5);
  });

  it('calcula Jaccard temporal entre máscaras', () => {
    const a = new Uint8Array([1, 1, 1, 0, 0, 0]);
    const b = new Uint8Array([1, 1, 0, 0, 0, 0]);
    const c = new Uint8Array([0, 0, 0, 1, 1, 1]);
    expect(maskTemporalCorrelation(a, a)).toBe(1);
    expect(maskTemporalCorrelation(a, b)).toBeCloseTo(2 / 3, 6);
    expect(maskTemporalCorrelation(a, c)).toBe(0);
  });

  it('penaliza más cuando cae la correlación y crece el desplazamiento', () => {
    expect(displacementPenaltyFrom(1, 0, 100)).toBe(0);
    const soft = displacementPenaltyFrom(0.8, 2, 100);
    const hard = displacementPenaltyFrom(0.1, 20, 100);
    expect(hard).toBeGreaterThan(soft);
    expect(hard).toBeLessThanOrEqual(1);
  });
});

describe('Modelo causal de continuidad', () => {
  it('aprende sólo de acuerdos observados después del horizonte y reinicia por sesión', () => {
    const model = new TransferQualityModel();
    const features = [1, 0.65, 0.8, 0.2, 0.8];
    const before = model.score(features);
    model.observeVerified(0, 1000, features, true);
    model.observeVerified(0, 1100, features, false);
    expect(model.learnedPairs).toBe(0);
    model.observeVerified(0, 1200, features, true);
    expect(model.learnedPairs).toBe(1);
    expect(model.score(features)).toBeGreaterThan(before);
    model.observeVerified(0, 1400, features, false);
    expect(model.learnedPairs).toBe(2);
    model.reset(true);
    expect(model.learnedPairs).toBe(0);
    expect(model.score(features)).toBeCloseTo(before, 5);
  });

  it('rechaza ventanas temporales vencidas y mantiene puntuaciones finitas', () => {
    const model = new TransferQualityModel();
    const features = [1, 1, 1, 0, 1];
    model.observeVerified(0, 100, features, true);
    model.observeVerified(0, 800, features, false);
    expect(model.learnedPairs).toBe(0);
    expect(model.score(features)).toBeGreaterThan(0);
    expect(model.score(features)).toBeLessThan(1);
  });
});

describe('AdaptivePixelRoi — máscara por píxel', () => {
  it('excluye saturación y subexposición y conserva solo la zona válida', () => {
    const roi = new AdaptivePixelRoi();
    const frame = makeFrame(150, 150, (x) => {
      if (x < 50) return [255, 255, 255];
      if (x < 100) return [180, 96, 80];
      return [5, 4, 3];
    });

    let last = roi.processFrame(frame, 3);
    for (let i = 0; i < 14; i++) last = roi.processFrame(frame, 3);

    expect(last.excludedSaturated).toBeGreaterThan(0);
    expect(last.excludedUnderexposed).toBeGreaterThan(0);
    expect(last.rawRed).toBeGreaterThan(177);
    expect(last.rawRed).toBeLessThan(183);
    expect(last.coverageRatio).toBeGreaterThan(0.2);
    expect(last.coverageRatio).toBeLessThan(0.45);
  });

  it('aplica el filtro fisiológico AC/DC 0.1%–3% y descarta píxeles estáticos', () => {
    const roi = new AdaptivePixelRoi();
    const w = 180;
    const frameAt = (t: number) =>
      makeFrame(w, w, (x) => {
        if (x < w / 2) return [180, 96, 80];
        const g = Math.round(96 + 2 * Math.sin(2 * Math.PI * 1.2 * (t / 30)));
        return [180, g, 80];
      });

    let last = roi.processFrame(frameAt(0), 3);
    for (let t = 1; t < 60; t++) last = roi.processFrame(frameAt(t), 3);

    expect(last.physiologicalPixels).toBeGreaterThan(0);
    expect(last.physiologicalPixels / last.sampledPixels).toBeGreaterThan(0.25);
    expect(last.physiologicalPixels / last.sampledPixels).toBeLessThan(0.75);
    expect(last.excludedNonPhysiological).toBeGreaterThan(0);
  });

  it('rechaza modulación AC/DC fuera del rango superior y usa fallback de exposición', () => {
    const roi = new AdaptivePixelRoi();
    const frameAt = (t: number) =>
      makeFrame(150, 150, () => {
        const g = Math.round(96 + 8 * Math.sin(2 * Math.PI * 1.2 * (t / 30)));
        return [180, g, 80];
      });

    let last = roi.processFrame(frameAt(0), 3);
    for (let t = 1; t < 60; t++) last = roi.processFrame(frameAt(t), 3);

    expect(last.physiologicalPixels).toBe(0);
    expect(last.excludedNonPhysiological).toBeGreaterThan(0);
    expect(last.rawRed).toBeGreaterThan(170);
    expect(last.rawRed).toBeLessThan(190);
  });

  it('mantiene el RGB de escena independiente de la selección fisiológica', () => {
    const roi = new AdaptivePixelRoi();
    const w = 180;
    const frameAt = (t: number) =>
      makeFrame(w, w, (x) => {
        if (x < w / 2) return [140, 96, 80];
        const g = Math.round(96 + 2 * Math.sin(2 * Math.PI * 1.2 * (t / 30)));
        return [200, g, 80];
      });

    let last = roi.processFrame(frameAt(0), 3);
    for (let t = 1; t < 60; t++) last = roi.processFrame(frameAt(t), 3);

    expect(last.rawRed).toBeGreaterThan(165);
    expect(last.rawRed).toBeLessThan(175);
    expect(last.physiologicalPixels).toBeGreaterThan(0);
    expect(last.rawGreen).toBeGreaterThan(90);
    expect(last.rawGreen).toBeLessThan(102);
  });

  it('no crea modulación roja cuando solo pulsa el verde de regiones con DC distintos', () => {
    const roi = new AdaptivePixelRoi();
    const raw: number[] = [];
    const redPulse: number[] = [];
    for (let t = 0; t < 240; t++) {
      const phase = Math.sin(2 * Math.PI * 1.2 * t / 30);
      const out = roi.processFrame(makeFrame(180, 180, x =>
        x < 90 ? [140, 96 + phase, 70] : [220, 96 + 2 * phase, 70]), 3, t * 1000 / 30);
      if (t > 120) {
        expect(out.spatialObservation.valid).toBe(true);
        raw.push(out.rawRed);
        redPulse.push(out.spatialObservation.red.pulse);
        expect(out.spatialObservation.red.fractionalChange).toBe(0);
      }
    }
    expect(Math.max(...raw) - Math.min(...raw)).toBeLessThan(1e-10);
    expect(Math.max(...redPulse) - Math.min(...redPulse)).toBeLessThan(1e-10);
  });

  it('compara el mismo soporte aunque se desplace la búsqueda sobre una escena estática', () => {
    const roi = new AdaptivePixelRoi();
    const frame = makeFrame(180, 180, x => x < 120 ? [100 + x, 96, 70] : [5, 4, 3]);
    let minRaw = Infinity;
    let maxRaw = -Infinity;
    for (let t = 0; t < 30; t++) {
      const out = roi.processFrame(frame, 3, t * 1000 / 30);
      minRaw = Math.min(minRaw, out.rawRed); maxRaw = Math.max(maxRaw, out.rawRed);
      if (t > 0) {
        expect(out.spatialObservation.valid).toBe(true);
        expect(out.spatialObservation.red.fractionalChange).toBe(0);
        expect(out.spatialObservation.red.pulse).toBe(0);
      }
    }
    // The scene DC really changes with the scan; its paired pulse remains zero.
    expect(maxRaw - minRaw).toBeGreaterThan(4);
  });

  it('el soporte que entra o sale no inyecta diferencias de DC en el pulso', () => {
    const roi = new AdaptivePixelRoi();
    const both = makeFrame(180, 180, x => x < 90 ? [140, 96, 70] : [220, 96, 70]);
    const clipped = makeFrame(180, 180, x => x < 90 ? [140, 96, 70] : [255, 255, 255]);
    let before = roi.processFrame(both);
    for (let i = 0; i < 14; i++) before = roi.processFrame(both);
    const after = roi.processFrame(clipped);
    expect(before.rawRed - after.rawRed).toBeGreaterThan(30);
    expect(after.spatialObservation.red.current).toBe(140);
    expect(after.spatialObservation.red.previous).toBe(140);
    expect(after.spatialObservation.red.fractionalChange).toBe(0);
    expect(after.spatialObservation.red.pulse).toBe(0);
    expect(after.spatialObservation.valid).toBe(false);
    // Un solo soporte inválido no equivale a una nueva época espacial; la
    // decisión de perder el dedo pertenece al PPGSignalProcessor canónico.
    expect(after.spatialObservation.epoch).toBe(before.spatialObservation.epoch);
    const returned = roi.processFrame(both);
    expect(returned.spatialObservation.red.fractionalChange).toBe(0);
    expect(returned.spatialObservation.red.pulse).toBe(0);
  });

  it('descarta la memoria fisiológica tras exclusión y exige historia consecutiva nueva', () => {
    const roi = new AdaptivePixelRoi();
    let out = roi.processFrame(makeFrame(150, 150, () => [180, 96, 70]));
    for (let t = 1; t < 120; t++) {
      out = roi.processFrame(makeFrame(150, 150, () => [180, 96 + 2 * Math.sin(2 * Math.PI * 1.2 * t / 30), 70]));
    }
    expect(out.physiologicalPixels).toBeGreaterThan(0);
    const dark = makeFrame(150, 150, () => [5, 4, 3]);
    for (let t = 0; t < 100; t++) roi.processFrame(dark);
    const stationary = makeFrame(150, 150, () => [180, 96, 70]);
    for (let t = 0; t < 80; t++) {
      out = roi.processFrame(stationary);
      expect(out.physiologicalPixels).toBe(0);
      expect(out.perfusionRatio).toBe(0);
      expect(out.spatialObservation.green.pulse).toBe(0);
    }
  });

  it('no atribuye pulsatilidad fisiológica a una superficie neutra modulada', () => {
    const roi = new AdaptivePixelRoi();
    for (let t = 0; t < 100; t++) {
      const brightness = 120 + 2 * Math.sin(2 * Math.PI * 1.25 * t / 30);
      const out = roi.processFrame(makeFrame(120, 120, () => [brightness, brightness, brightness]));
      expect(out.physiologicalPixels).toBe(0);
      expect(out.spatialObservation.valid).toBe(false);
      expect(out.spatialObservation.matchedPixels).toBe(0);
    }
  });

  it.each([0, 255])('conserva R/G cuando el canal azul no es utilizable (%s)', blue => {
    const roi = new AdaptivePixelRoi();
    let largestGreenPulse = 0;
    for (let t = 0; t < 120; t++) {
      const phase = Math.sin(2 * Math.PI * 1.2 * t / 30);
      const out = roi.processFrame(makeFrame(120, 120, () => [220 + phase, 96 + 2 * phase, blue]));
      if (t > 0) {
        expect(out.spatialObservation.valid).toBe(true);
        expect(out.spatialObservation.red.valid).toBe(true);
        expect(out.spatialObservation.green.valid).toBe(true);
        expect(out.spatialObservation.blue.valid).toBe(false);
        expect(out.spatialObservation.blue.pulse).toBe(0);
        expect(out.rawBlue).toBe(blue);
        largestGreenPulse = Math.max(largestGreenPulse, Math.abs(out.spatialObservation.green.pulse));
      }
    }
    expect(largestGreenPulse).toBeGreaterThan(0.01);
  });

  it('abre una época nueva ante pausa, cambio de malla o reinicio explícito', () => {
    const roi = new AdaptivePixelRoi();
    const frame = makeFrame(120, 120, () => [180, 96, 70]);
    roi.processFrame(frame, 3, 0);
    const before = roi.processFrame(frame, 3, 33);
    expect(before.spatialObservation.valid).toBe(true);
    const afterGap = roi.processFrame(frame, 3, 500);
    expect(afterGap.spatialObservation.valid).toBe(false);
    expect(afterGap.spatialObservation.epoch).toBeGreaterThan(before.spatialObservation.epoch);
    const afterStride = roi.processFrame(frame, 4, 533);
    expect(afterStride.spatialObservation.valid).toBe(false);
    expect(afterStride.spatialObservation.epoch).toBeGreaterThan(afterGap.spatialObservation.epoch);
    roi.reset();
    const afterReset = roi.processFrame(frame, 4, 566);
    expect(afterReset.spatialObservation.epoch).toBeGreaterThan(afterStride.spatialObservation.epoch);
    expect(afterReset.spatialObservation.matchedPixels).toBe(0);
  });

  it('detecta desplazamiento del dedo por correlación temporal de máscaras', () => {
    const roi = new AdaptivePixelRoi();
    const w = 180;
    const frameWithRect = (x0: number) =>
      makeFrame(w, w, (x, y) => {
        const inside = x >= x0 && x < x0 + 50 && y >= 55 && y < 125;
        return inside ? [200, 100, 80] : [15, 10, 5];
      });

    let before = roi.processFrame(frameWithRect(20), 3);
    for (let i = 0; i < 12; i++) {
      before = roi.processFrame(frameWithRect(20), 3);
    }
    const after = roi.processFrame(frameWithRect(110), 3);

    expect(after.centroidX).toBeGreaterThan(before.centroidX + 0.25);
    expect(after.roiX).toBeGreaterThan(before.roiX);
    expect(after.maskCorrelation).toBeLessThan(0.2);
    expect(after.displacementPenalty).toBeGreaterThan(0.2);
    expect(after.centroidMotion).toBeGreaterThan(0.2);
  });

  it('no produce NaN en frames oscuros y reinicia su estado', () => {
    const roi = new AdaptivePixelRoi();
    const dark = makeFrame(120, 120, () => [5, 4, 3]);
    let last = roi.processFrame(dark, 3);
    for (let i = 0; i < 5; i++) last = roi.processFrame(dark, 3);

    expect(Number.isFinite(last.rawRed)).toBe(true);
    expect(Number.isFinite(last.rawGreen)).toBe(true);
    expect(Number.isFinite(last.rawBlue)).toBe(true);
    expect(Number.isFinite(last.displacementPenalty)).toBe(true);
    expect(last.rawRed).toBe(0);
    expect(last.effectivePixels).toBe(0);

    roi.reset();
    const light = roi.processFrame(makeFrame(120, 120, () => [180, 96, 80]), 3);
    expect(light.rawRed).toBeGreaterThan(170);
    expect(light.displacementPenalty).toBe(0);
  });


  describe('registro óptico de micromovimiento (único pipeline ROI)', () => {
    const texturedFinger = (shiftX: number, shiftY = 0, pulse = 0) =>
      makeFrame(150, 150, (x, y) => {
        // Una textura óptica espacial estable, no un ritmo cardíaco simulado.
        const ix = Math.floor((x - shiftX) / 3);
        const iy = Math.floor((y - shiftY) / 3);
        const hash = (Math.imul(ix + 127, 73856093) ^ Math.imul(iy + 251, 19349663)) >>> 0;
        const texture = (hash % 29) - 14;
        return [185 + texture + pulse, 98 + texture + pulse, 68];
      });

    // Textura con contraste a escala del píxel. Los desplazamientos son
    // enteros del sensor, pero menores que el paso de la malla del DSP.
    const fineTexture = (dx: number, dy: number, pulse = 0) =>
      makeFrame(157, 121, (x, y) => {
        const u = x - dx, v = y - dy;
        const value = Math.round(7 * Math.sin(u * 0.82 + v * 0.43)
          + 6 * Math.cos(v * 1.02 - u * 0.74) + 3 * Math.sin(0.013 * u * v));
        return [182 + value, 70 + value + pulse, 57];
      });

    it.each([3, 4])('sigue desplazamientos de 1 y 2 px con paso %i sin añadir modulación', stride => {
      const roi = new AdaptivePixelRoi();
      const initial = roi.processFrame(fineTexture(0, 0), stride, 1000).spatialObservation;
      let x = 0, y = 0, at = 1000;
      for (const [dx, dy] of [[1, 0], [1, -1], [2, 1], [-1, 2], [-2, -2], [-1, 0]]) {
        x += dx; y += dy; at += 33;
        const obs = roi.processFrame(fineTexture(x, y), stride, at).spatialObservation;
        expect(obs.registration).toMatchObject({ dxPx: dx, dyPx: dy, applied: true });
        expect(obs.epoch).toBe(initial.epoch);
        expect(obs.valid).toBe(true);
        expect(obs.green.fractionalChange).toBe(0);
        expect(obs.green.pulse).toBe(0);
        expect(obs.red.pulse).toBe(0);
      }
    });

    it('preserva el cambio común de verde y reinicia la malla tras un hueco', () => {
      const roi = new AdaptivePixelRoi();
      const first = fineTexture(0, 0);
      roi.processFrame(first, 3, 1000);
      const moved = roi.processFrame(fineTexture(-1, 2, 1), 3, 1033).spatialObservation;
      expect(moved.registration).toMatchObject({ dxPx: -1, dyPx: 2, applied: true });
      expect(moved.green.current - moved.green.previous).toBeCloseTo(1, 8);
      expect(moved.green.pulse).toBeLessThan(0);
      expect(moved.red.pulse).toBe(0);
      const restart = roi.processFrame(first, 3, 1600);
      expect(restart.spatialObservation).toMatchObject({ valid: false, matchedPixels: 0 });
      expect(restart.rawGreen).toBe(new AdaptivePixelRoi().processFrame(first, 3, 1600).rawGreen);
    });

    it('traslada la historia de tejido al mover el dedo una celda, sin crear pulso', () => {
      const roi = new AdaptivePixelRoi();
      for (let t = 0; t < 12; t++) {
        roi.processFrame(texturedFinger(0), 3, t * 1000 / 30);
      }
      const moved = roi.processFrame(texturedFinger(3), 3, 12 * 1000 / 30);
      expect(moved.spatialObservation.registration.applied).toBe(true);
      expect(moved.spatialObservation.registration.dxPx).toBe(3);
      expect(moved.spatialObservation.registration.dyPx).toBe(0);
      expect(moved.spatialObservation.registration.correlation).toBeGreaterThan(0.88);
      expect(moved.spatialObservation.valid).toBe(true);
      expect(Math.abs(moved.spatialObservation.green.fractionalChange)).toBeLessThan(0.001);
      expect(Math.abs(moved.spatialObservation.green.pulse)).toBeLessThan(0.001);
    });

    it('también recupera la traslación inversa sin reiniciar la memoria', () => {
      const roi = new AdaptivePixelRoi();
      for (let t = 0; t < 12; t++) {
        roi.processFrame(texturedFinger(0), 3, t * 1000 / 30);
      }
      roi.processFrame(texturedFinger(3), 3, 12 * 1000 / 30);
      const back = roi.processFrame(texturedFinger(0), 3, 13 * 1000 / 30);
      expect(back.spatialObservation.registration.applied).toBe(true);
      expect(back.spatialObservation.registration.dxPx).toBe(-3);
      expect(back.spatialObservation.valid).toBe(true);
      expect(Math.abs(back.spatialObservation.green.fractionalChange)).toBeLessThan(0.001);
    });

    it('no inventa desplazamiento en tejido uniforme sin textura', () => {
      const roi = new AdaptivePixelRoi();
      const uniform = makeFrame(150, 150, () => [185, 98, 68]);
      for (let t = 0; t < 30; t++) {
        const result = roi.processFrame(uniform, 3, t * 1000 / 30);
        expect(result.spatialObservation.registration.applied).toBe(false);
        expect(result.spatialObservation.registration.correlation).toBe(0);
        if (t > 0) {
          expect(result.spatialObservation.green.fractionalChange).toBe(0);
          expect(result.spatialObservation.green.pulse).toBe(0);
        }
      }
    });

    it('no confunde una oscilación fotométrica común con un movimiento', () => {
      const roi = new AdaptivePixelRoi();
      for (let t = 0; t < 80; t++) {
        const pulse = Math.round(2 * Math.sin(2 * Math.PI * 1.2 * t / 30));
        const result = roi.processFrame(texturedFinger(0, 0, pulse), 3, t * 1000 / 30);
        expect(result.spatialObservation.registration.applied).toBe(false);
        if (t > 4) {
          expect(result.spatialObservation.valid).toBe(true);
          expect(result.spatialObservation.registration.correlation).toBeGreaterThan(0.98);
        }
      }
    });

    it('no reutiliza la historia del cuadro anterior tras un hueco temporal', () => {
      const roi = new AdaptivePixelRoi();
      for (let t = 0; t < 10; t++) {
        roi.processFrame(texturedFinger(0), 3, t * 1000 / 30);
      }
      const afterGap = roi.processFrame(texturedFinger(3), 3, 900);
      expect(afterGap.spatialObservation.registration.applied).toBe(false);
      expect(afterGap.spatialObservation.valid).toBe(false);
      expect(afterGap.spatialObservation.matchedPixels).toBe(0);
    });
  });

  describe('transferencia espacial con apoyo corroborado', () => {
    const frame = (pulse: number, edgeLost = false) => makeFrame(150, 150, (x) =>
      edgeLost && x < 77 ? [0, 0, 0] : [182 + pulse, 98 + pulse, 75 + pulse]);

    it('aprovecha el tejido vecino que ya se observaba y conserva R/G medidos', () => {
      const roi = new AdaptivePixelRoi();
      const control = new AdaptivePixelRoi();
      for (let index = 0; index < 40; index++) {
        const input = frame(index % 8 - 4);
        roi.processFrame(input, 3, 1000 + index * 33, true);
        control.processFrame(input, 3, 1000 + index * 33);
      }

      const time = 1000 + 40 * 33;
      const partial = roi.processFrame(frame(-3, true), 3, time, true).spatialObservation;
      const full = control.processFrame(frame(-3), 3, time).spatialObservation;
      expect(partial.valid).toBe(false);
      expect(partial.transfer?.margin).toBeGreaterThan(0);
      expect(partial.transfer?.red.pulse).toBeCloseTo(full.red.pulse, 5);
      expect(partial.transfer?.green.pulse).toBeCloseTo(full.green.pulse, 5);
    });

    it('rechaza al retirar el dedo y descarta la memoria tras un hueco', () => {
      const roi = new AdaptivePixelRoi();
      for (let index = 0; index < 40; index++) {
        roi.processFrame(frame(index % 8 - 4), 3, 1000 + index * 33, true);
      }

      const removed = roi.processFrame(makeFrame(150, 150, () => [0, 0, 0]), 3, 2320, true);
      expect(removed.spatialObservation.transfer).toBeUndefined();
      const returned = roi.processFrame(frame(2, true), 3, 2700, true);
      expect(returned.spatialObservation.transfer).toBeUndefined();
    });
  });

  describe('sellado óptico por tejido (robustez numérica)', () => {
    it('tissueRatio y perfusionRatio son finitos y están en [0,1] en todo frame', () => {
      // El sellado se calcula con contadores LOCALES que se reinician en cada
      // frame: no puede acumularse entre frames ni dividir por cero (hay guarda
      // explícita de `sampled > 0` y `tissuePixels > 0`).
      const roi = new AdaptivePixelRoi();
      const scenes: Array<(x: number, y: number) => [number, number, number]> = [
        () => [180, 96, 80],   // tejido pleno
        () => [255, 255, 255], // saturado
        () => [5, 4, 3],       // oscuridad total
        () => [128, 128, 128], // pared neutra (sin dominancia roja)
      ];

      for (const scene of scenes) {
        const frame = makeFrame(150, 150, scene);
        for (let i = 0; i < 40; i++) {
          const out = roi.processFrame(frame, 3);
          expect(Number.isFinite(out.tissueRatio)).toBe(true);
          expect(Number.isFinite(out.perfusionRatio)).toBe(true);
          expect(Number.isFinite(out.tissueRed)).toBe(true);
          expect(out.tissueRatio).toBeGreaterThanOrEqual(0);
          expect(out.tissueRatio).toBeLessThanOrEqual(1);
          expect(out.perfusionRatio).toBeGreaterThanOrEqual(0);
          expect(out.perfusionRatio).toBeLessThanOrEqual(1);
        }
      }
    });

    it('separa sellado de pulso: la pared neutra no cuenta como tejido', () => {
      const roi = new AdaptivePixelRoi();
      const wall = makeFrame(150, 150, () => [128, 128, 128]);
      let wallOut = roi.processFrame(wall, 3);
      for (let i = 0; i < 20; i++) wallOut = roi.processFrame(wall, 3);
      // Sin dominancia roja no hay tejido: el sellado es 0 aunque la escena esté
      // perfectamente expuesta. Antes "cobertura" se confundía con exposición.
      expect(wallOut.tissueRatio).toBe(0);

      const finger = makeFrame(150, 150, () => [200, 90, 70]);
      let fingerOut = roi.processFrame(finger, 3);
      for (let i = 0; i < 20; i++) fingerOut = roi.processFrame(finger, 3);
      expect(fingerOut.tissueRatio).toBeGreaterThan(0.9);
    });

    it('detecta tejido en el borde periférico de un cuadro 16:9 y reporta sellado por cuadrante', () => {
      const roi = new AdaptivePixelRoi();
      // 320x180: scanSide centrado = 147px (x=86..233). Un dedo en x=0..50 queda
      // fuera del recorte central inicial; el localizador de cuadro completo debe
      // detectarlo de inmediato, reportar cuadrantes izquierdos cubiertos y atraer el ROI.
      const edgeFinger = makeFrame(320, 180, (x) =>
        x < 50 ? [190, 85, 65] : [120, 120, 120],
      );
      const first = roi.processFrame(edgeFinger, 3);
      expect(first.centroidX).toBeLessThan(0.25);
      expect(first.tissueRatio).toBeGreaterThan(0.1);
      expect(first.quadrantSeal[0]).toBeGreaterThan(0.2); // TL
      expect(first.quadrantSeal[2]).toBeGreaterThan(0.2); // BL
      expect(first.quadrantSeal[1]).toBe(0); // TR
      expect(first.quadrantSeal[3]).toBe(0); // BR
      expect(first.trackedX).toBeLessThan(0.45);
    });

    it('mide luminancia media y oscuridad total del cuadro para diagnóstico de lente', () => {
      const roi = new AdaptivePixelRoi();
      const dark = roi.processFrame(makeFrame(160, 90, () => [4, 3, 2]), 3);
      expect(dark.fullDarkRatio).toBe(1);
      expect(dark.meanLuma).toBeLessThan(10);

      const bright = roi.processFrame(makeFrame(160, 90, () => [180, 180, 180]), 3);
      expect(bright.fullDarkRatio).toBe(0);
      expect(bright.meanLuma).toBeGreaterThan(170);
    });

    it('observa tejido y exposición por cuadrante solo cuando se solicita', () => {
      const roi = new AdaptivePixelRoi();
      const pixels = makeFrame(96, 64, (x, y) => {
        if (y < 32) return x < 48 ? [255, 110, 65] : [5, 4, 3];
        return x < 48 ? [200, 90, 60] : [120, 120, 120];
      });
      const sampled = roi.processFrame(pixels, 2, 1_000, false, true);
      expect(sampled.acquisitionOptics?.quadrants).toEqual([
        { sampledPixels: 96, tissuePixels: 96, tissueRatio: 1, meanRed: 255, meanGreen: 110,
          clippedRatio: 1, underexposedRatio: 0, centroid: { x: 22 / 96, y: 14 / 64 } },
        { sampledPixels: 96, tissuePixels: 0, tissueRatio: 0, meanRed: 5, meanGreen: 4,
          clippedRatio: 0, underexposedRatio: 1, centroid: null },
        { sampledPixels: 96, tissuePixels: 96, tissueRatio: 1, meanRed: 200, meanGreen: 90,
          clippedRatio: 0, underexposedRatio: 0, centroid: { x: 22 / 96, y: 46 / 64 } },
        { sampledPixels: 96, tissuePixels: 0, tissueRatio: 0, meanRed: 120, meanGreen: 120,
          clippedRatio: 0, underexposedRatio: 0, centroid: null },
      ]);
      const unsampled = roi.processFrame(pixels, 2, 1_033);
      expect(unsampled.acquisitionOptics).toBeUndefined();
      expect(unsampled.quadrantSeal).toEqual(sampled.quadrantSeal);
    });

    it('reinicia el soporte espacial al reubicar la búsqueda del dedo', () => {
      const roi = new AdaptivePixelRoi();
      const pixels = makeFrame(160, 120, () => [200, 90, 60]);
      roi.processFrame(pixels, 3, 1_000);
      const previous = roi.processFrame(pixels, 3, 1_033);

      expect(previous.spatialObservation.matchedPixels).toBeGreaterThan(0);
      expect(roi.seedAcquisitionRegion(Number.NaN, 0.8)).toBe(false);
      expect(roi.seedAcquisitionRegion(0.2, 0.8)).toBe(true);
      expect(roi.seedAcquisitionRegion(0.22, 0.78)).toBe(false);

      const seeded = roi.processFrame(pixels, 3, 1_066);
      expect(seeded.spatialObservation.epoch).toBe(previous.spatialObservation.epoch + 1);
      expect(seeded.spatialObservation.matchedPixels).toBe(0);
      expect(seeded.centroidX).toBeLessThan(previous.centroidX);
      expect(seeded.centroidY).toBeGreaterThan(previous.centroidY);
      expect(seeded.placementCentroidX).toBeCloseTo(previous.placementCentroidX, 6);
      expect(seeded.placementCentroidY).toBeCloseTo(previous.placementCentroidY, 6);
    });
  });
});

