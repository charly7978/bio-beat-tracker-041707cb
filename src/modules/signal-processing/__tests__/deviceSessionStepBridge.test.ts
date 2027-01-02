import { describe, expect, it } from 'vitest';
import { PPGSignalProcessor } from '../PPGSignalProcessor';
import type { ProcessedSignal } from '../../../types/signal';
import { CAPTURE_TIMING_DEFAULTS, STEP_BRIDGE_DEFAULTS } from '../../../config/signalProcessing';
import session from './fixtures/stepBridgeDeviceSession.json';

/**
 * Regresión con una medición real de teléfono en la que el dedo se acomoda
 * muchas veces (saltos de brillo de un cuadro al siguiente). Antes cada salto
 * abría un segmento nuevo y borraba lo aprendido: 44 cortes en 47 s y 8 s de
 * contacto estable. Los cuadros se reconstruyen con la media medida, igual que
 * en `deviceSessionContact.test.ts`.
 */
const ImageDataCtor: typeof ImageData = globalThis.ImageData ?? class {
  constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
} as unknown as typeof ImageData;
globalThis.ImageData = ImageDataCtor;

const SIDE = 64;
const order = new Float32Array(SIDE * SIDE);
for (let i = 0; i < order.length; i++) order[i] = ((i * 2654435761) >>> 0) / 4294967296;

function frameWithMeans(levels: number[]): ImageData {
  const data = new Uint8ClampedArray(SIDE * SIDE * 4);
  for (let i = 0; i < order.length; i++) {
    for (let c = 0; c < 3; c++) {
      const base = Math.floor(levels[c]);
      data[i * 4 + c] = base + (levels[c] - base > order[i] ? 1 : 0);
    }
    data[i * 4 + 3] = 255;
  }
  return new ImageDataCtor(data, SIDE, SIDE);
}

describe('puente de salto de luz con una medición real', () => {
  it('no corta la señal en cada salto, no publica pulso en el salto ni mientras el filtro se asienta', () => {
    const frames: ProcessedSignal[] = [];
    const processor = new PPGSignalProcessor(s => frames.push(s));
    processor.start();
    try {
      for (let i = 0; i < session.t_ms.length; i++) {
        processor.processFrame(frameWithMeans([session.red[i], session.green[i], session.blue[i]]), 5000 + session.t_ms[i]);
      }
    } finally { processor.stop(); }

    const cuts = frames.at(-1)!.diagnostics!.continuity!.cuts!;
    let stableMs = 0, bridgedFrames = 0, lastBridgeMs = -Infinity, runMs = 0, longestRunMs = 0;
    for (let i = 1; i < frames.length; i++) {
      const f = frames[i];
      const dt = Math.min(250, f.timestamp - frames[i - 1].timestamp);
      if (f.contactState === 'STABLE_CONTACT') stableMs += dt;
      if (f.diagnostics?.continuity?.reason === 'PHOTOMETRIC_BRIDGE') {
        bridgedFrames++;
        lastBridgeMs = f.timestamp;
        runMs = runMs > 0 ? runMs + dt : dt;
        longestRunMs = Math.max(longestRunMs, runMs);
        // El cuadro del salto nunca es pulso: ni valor, ni calidad, ni validez.
        expect(f.filteredValue).toBe(0);
        expect(f.rawValue).toBe(0);
        expect(f.quality).toBe(0);
        expect(f.diagnostics.continuity.valid).toBe(false);
      } else {
        runMs = 0;
        // Tras un salto, nada se publica hasta que el filtro dejó de resonar.
        if (f.timestamp - lastBridgeMs < CAPTURE_TIMING_DEFAULTS.motionRecoveryMs) expect(f.filteredValue).toBe(0);
      }
    }
    console.log('STEP_BRIDGE', JSON.stringify({ cuts, stableMs: Math.round(stableMs), bridgedFrames, longestRunMs: Math.round(longestRunMs) }));
    expect(bridgedFrames).toBeGreaterThan(20);
    expect(cuts.bridgedSteps).toBe(bridgedFrames);
    // Un puente nunca dura más que el límite: no puede tapar un latido entero.
    expect(longestRunMs).toBeLessThanOrEqual(STEP_BRIDGE_DEFAULTS.maxBridgeMs);
    expect(cuts.segmentBreaks).toBeLessThanOrEqual(26);
    expect(stableMs).toBeGreaterThan(12_000);
  }, 120_000);
});
