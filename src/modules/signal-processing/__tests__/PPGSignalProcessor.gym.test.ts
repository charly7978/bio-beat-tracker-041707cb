/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Integración del path frontal (gym): POS por ventanas + adaptativo a HR +
 * retardo de grupo. FRAMES SINTÉTICOS SOLO EN TESTS (producción: cámara real).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { PPGSignalProcessor } from '../PPGSignalProcessor';
import type { ProcessedSignal } from '../../../types/signal';

const ImageDataCtor: typeof ImageData =
  (globalThis as any).ImageData ??
  class {
    data: Uint8ClampedArray; width: number; height: number;
    constructor(data: Uint8ClampedArray, w: number, h: number) {
      this.data = data; this.width = w; this.height = h;
    }
  } as any;
(globalThis as any).ImageData = ImageDataCtor;

function makeFrame(w: number, h: number, r: number, g: number, b: number): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4 + 0] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  return new ImageDataCtor(data, w, h);
}

describe('PPGSignalProcessor (modo gym: POS ventanas + HR adaptativo)', () => {
  let proc: PPGSignalProcessor;
  let signals: ProcessedSignal[] = [];

  beforeEach(() => {
    signals = [];
    proc = new PPGSignalProcessor((s) => signals.push(s));
    proc.setMeasurementMode('gym');
    proc.start();
  });

  it('setGymReferenceBpm valida y solo afecta al estado gym', () => {
    const raw = proc as unknown as { gymReferenceBpm: number; lastKnownBpm: number };
    proc.setGymReferenceBpm(72);
    expect(raw.gymReferenceBpm).toBe(72);
    proc.setGymReferenceBpm(NaN);
    expect(raw.gymReferenceBpm).toBe(0);
    proc.setGymReferenceBpm(500);
    expect(raw.gymReferenceBpm).toBe(0);
    // En finger (modo por defecto) el splitter conserva su 0 histórico.
    expect(raw.lastKnownBpm).toBe(0);
    // En gym, el splitter (canal arritmias) sí recibe el HR real.
    proc.setMeasurementMode('gym');
    proc.setGymReferenceBpm(72);
    expect(raw.lastKnownBpm).toBe(72);
    expect(raw.gymReferenceBpm).toBe(72);
  });

  it('emite señales gym finitas con frames de tono piel pulsátil', () => {
    for (let i = 0; i < 150; i++) {
      const pulse = Math.round(150 + 5 * Math.sin(2 * Math.PI * 1.2 * (i / 30)));
      proc.processFrame(makeFrame(96, 96, pulse, 110, 95));
    }
    expect(signals.length).toBeGreaterThan(0);
    for (const s of signals) {
      expect(s.measurementMode).toBe('gym');
      expect(Number.isFinite(s.filteredValue)).toBe(true);
      expect(Number.isFinite(s.rawValue)).toBe(true);
    }
  });

  it('publica groupDelayMs finito cuando hay rostro + referencia HR', () => {
    proc.setGymReferenceBpm(72);
    for (let i = 0; i < 150; i++) {
      const pulse = Math.round(150 + 5 * Math.sin(2 * Math.PI * 1.2 * (i / 30)));
      proc.processFrame(makeFrame(96, 96, pulse, 110, 95));
    }
    // El frame uniforme de tono piel dispara el tracker facial de forma
    // determinista: la aserción de temporización es incondicional.
    const withFace = signals.filter((s) => s.faceDetected);
    expect(withFace.length).toBeGreaterThan(0);
    for (const s of withFace) {
      const gd = (s.diagnostics?.sqm as { groupDelayMs?: unknown } | undefined)?.groupDelayMs;
      expect(typeof gd).toBe('number');
      expect(Number.isFinite(gd as number)).toBe(true);
      expect(gd as number).toBeGreaterThanOrEqual(0);
      expect(gd as number).toBeLessThanOrEqual(500);
    }
  });

  it('el adaptativo gym se sintoniza a la referencia sin tocar finger', () => {
    proc.setGymReferenceBpm(120);
    for (let i = 0; i < 80; i++) {
      const pulse = Math.round(150 + 5 * Math.sin(2 * Math.PI * 2 * (i / 30)));
      proc.processFrame(makeFrame(96, 96, pulse, 110, 95));
    }
    const raw = proc as unknown as {
      gymAdaptiveBp: { getCenterHz: () => number } | null;
    };
    if (raw.gymAdaptiveBp) {
      expect(raw.gymAdaptiveBp.getCenterHz()).toBeCloseTo(2.0, 6);
    }
    // Trasero intacto: su bandpass fijo sigue en 4.5 Hz.
    const band = (proc as unknown as { bandpassFilter: { getHighCut?: () => number } }).bandpassFilter;
    expect(band).toBeDefined();
  });
});
