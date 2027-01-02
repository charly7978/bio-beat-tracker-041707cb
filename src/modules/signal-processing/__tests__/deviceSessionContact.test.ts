import { describe, expect, it, vi } from 'vitest';
import { PPGSignalProcessor } from '../PPGSignalProcessor';
import type { ProcessedSignal } from '../../../types/signal';
import { getLogLevel, setLogLevel, ppgPerf } from '../../../utils/logger';
import session from './fixtures/darkGreenDeviceSession.json';

/**
 * Regresión con una medición real de teléfono (Android/Chrome, 480×640, linterna
 * encendida, ~19 muestras/s irregulares, verde ≈ 18 cuentas). El grabador guarda
 * las medias por cuadro, no los píxeles: cada cuadro se reconstruye repartiendo
 * la fracción decimal de la media entre píxeles vecinos, de modo que la media de
 * la imagen coincide con la medida. Con el dedo quieto y un pulso de ~1,6 Hz, la
 * app pasaba el 96 % del tiempo en contacto inestable.
 */
const ImageDataCtor: typeof ImageData = globalThis.ImageData ?? class {
  constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
} as unknown as typeof ImageData;
globalThis.ImageData = ImageDataCtor;

const SIDE = 64;
const order = new Float32Array(SIDE * SIDE);
for (let i = 0; i < order.length; i++) order[i] = ((i * 2654435761) >>> 0) / 4294967296;

function frameWithMeans(red: number, green: number, blue: number): ImageData {
  const data = new Uint8ClampedArray(SIDE * SIDE * 4);
  const levels = [red, green, blue];
  for (let i = 0; i < order.length; i++) {
    for (let c = 0; c < 3; c++) {
      const base = Math.floor(levels[c]);
      data[i * 4 + c] = base + (levels[c] - base > order[i] ? 1 : 0);
    }
    data[i * 4 + 3] = 255;
  }
  return new ImageDataCtor(data, SIDE, SIDE);
}

describe('contacto estable con una medición real de canal verde oscuro', () => {
  it('conserva muestras y diagnósticos de medición con el registro informativo apagado', () => {
    const level = getLogLevel();
    const consoleInfo = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const perfSnapshot = vi.spyOn(ppgPerf, 'snapshot');
    const replay = (logging: 'info' | 'silent') => {
      setLogLevel(logging);
      ppgPerf.reset();
      const samples: unknown[] = [];
      const processor = new PPGSignalProcessor(signal => samples.push({
        timestamp: signal.timestamp, raw: signal.rawValue, filtered: signal.filteredValue,
        quality: signal.quality, contact: signal.contactState,
        pressure: signal.diagnostics?.placementEvidence?.pressure,
        ranking: signal.diagnostics?.sourceRanking,
        motion: signal.diagnostics?.motionCanceller,
      }));
      processor.start();
      try {
        for (let i = 0; i < session.t_ms.length; i++) processor.processFrame(
          frameWithMeans(session.red[i], session.green[i], session.blue[i]), 5000 + session.t_ms[i]);
        return samples;
      } finally { processor.stop(); }
    };
    try {
      const withLogging = replay('info');
      expect(perfSnapshot).toHaveBeenCalled();
      perfSnapshot.mockClear();
      const withoutLogging = replay('silent');
      expect(withoutLogging.length).toBeGreaterThan(400);
      expect(withoutLogging).toEqual(withLogging);
      expect(perfSnapshot).not.toHaveBeenCalled();
    } finally {
      setLogLevel(level);
      perfSnapshot.mockRestore(); consoleInfo.mockRestore(); consoleWarn.mockRestore();
      ppgPerf.reset();
    }
  }, 120_000);

  it('mantiene el contacto estable mientras el dedo está quieto y el pulso es claro', () => {
    const signals: ProcessedSignal[] = [];
    const processor = new PPGSignalProcessor(s => signals.push(s));
    processor.start();
    try {
      let stable = 0, counted = 0, firstStableMs = -1, heavy = 0;
      for (let i = 0; i < session.t_ms.length; i++) {
        processor.processFrame(
          frameWithMeans(session.red[i], session.green[i], session.blue[i]), 5000 + session.t_ms[i]);
        const latest = signals.at(-1);
        if (!latest) continue;
        if (latest.contactState === 'STABLE_CONTACT' && firstStableMs < 0) firstStableMs = session.t_ms[i];
        // Los primeros 12 s son adquisición: la exigencia es sobre lo que sigue.
        if (session.t_ms[i] < 12_000) continue;
        counted++;
        if (latest.contactState === 'STABLE_CONTACT') stable++;
        if (latest.diagnostics?.placementEvidence?.pressure === 'HEAVY') heavy++;
      }
      console.log('DEVICE', JSON.stringify({ stable, counted, firstStableMs, heavy }));
      expect(counted).toBeGreaterThan(400);
      expect(firstStableMs).toBeGreaterThanOrEqual(0);
      expect(firstStableMs).toBeLessThan(12_000);
      expect(stable / counted).toBeGreaterThan(0.99);
      expect(heavy / counted).toBeLessThan(0.1);
    } finally {
      processor.stop();
    }
  }, 120_000);
});
