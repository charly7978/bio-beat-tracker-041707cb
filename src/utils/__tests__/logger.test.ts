import { describe, it, expect } from 'vitest';
import { PerfTracker, getLogLevel, setLogLevel, isLogLevelEnabled } from '../logger';

describe('PerfTracker ( snapshot / jitter / cached stats )', () => {
  it('calcula fps, jitter y p95 a partir de timestamps de frame', () => {
    const p = new PerfTracker();
    p.markFrame(undefined, 1000);
    p.markFrame(undefined, 1033);
    p.markFrame(undefined, 1067); // deltas 33 y 34 ms

    const s = p.snapshot();
    expect(s.frames).toBe(3);
    expect(s.frameDeltaMs.n).toBe(2);
    expect(s.frameDeltaMs.mean).toBeCloseTo(33.5, 5);
    expect(s.frameDeltaMs.p50).toBe(34);
    expect(s.frameDeltaMs.max).toBe(34);
    expect(s.jitterMs).toBeCloseTo(0, 5);
    expect(s.fps).toBeCloseTo(1000 / 33.5, 3);
  });

  it('reutiliza las estadísticas cacheadas hasta que entra una muestra nueva', () => {
    const p = new PerfTracker();
    p.markFrame(undefined, 500);
    p.markFrame(undefined, 530);

    const first = p.snapshot();
    const second = p.snapshot();
    expect(second.frameDeltaMs.mean).toBe(first.frameDeltaMs.mean);
    expect(second.frames).toBe(first.frames);

    p.markFrame(undefined, 561); // invalida la caché
    const third = p.snapshot();
    expect(third.frames).toBe(3);
    expect(third.frameDeltaMs.n).toBe(2);
  });

  it('registra latencias por etapa y las expone en stages', () => {
    const p = new PerfTracker();
    const end = p.start('roi');
    end();
    const end2 = p.start('roi');
    end2();

    const s = p.snapshot();
    expect(s.stages.roi?.n).toBe(2);
    expect(s.stages.roi?.max).toBeGreaterThanOrEqual(0);
  });

  it('registra duraciones sin cierres y descarta valores inválidos', () => {
    const p = new PerfTracker();
    p.recordStage('captureRead', 1);
    p.recordStage('captureRead', 3);
    p.recordStage('captureRead', Number.NaN);
    p.recordStage('captureRead', Infinity);
    p.recordStage('captureRead', -1);
    expect(p.snapshot().stages.captureRead).toEqual({ mean: 2, p50: 3, p95: 3, max: 3, n: 2 });
  });

  it('reset limpia frames, etapas y estimación de frames perdidos', () => {
    const p = new PerfTracker();
    p.markFrame({ mediaTime: 1 }, 1000);
    p.markFrame({ mediaTime: 6 }, 1500); // salto de 5 s → frames perdidos estimados
    const before = p.snapshot();
    expect(before.droppedEstimate).toBeGreaterThan(0);

    p.reset();
    const after = p.snapshot();
    expect(after.frames).toBe(0);
    expect(after.droppedEstimate).toBe(0);
    expect(after.frameDeltaMs.n).toBe(0);
    expect(after.stages).toEqual({});
  });

  it('cuenta frames perdidos por saltos de presentedFrames, sin suponer 30 fps', () => {
    const p = new PerfTracker();
    // Cámara a 15 fps: mediaTime avanza 66 ms por cuadro y no se pierde ninguno.
    p.markFrame({ presentedFrames: 10, mediaTime: 1.000 }, 1000);
    p.markFrame({ presentedFrames: 11, mediaTime: 1.066 }, 1066);
    p.markFrame({ presentedFrames: 12, mediaTime: 1.133 }, 1133);
    expect(p.snapshot().droppedEstimate).toBe(0);
    // El compositor presentó 3 cuadros que el callback no vio.
    p.markFrame({ presentedFrames: 16, mediaTime: 1.400 }, 1400);
    expect(p.snapshot().droppedEstimate).toBe(3);
  });
});

describe('niveles del registro de diagnóstico', () => {
  it('respeta el nivel configurado antes de preparar un diagnóstico costoso', () => {
    const level = getLogLevel();
    try {
      setLogLevel('info');
      expect(isLogLevelEnabled('info')).toBe(true);
      expect(isLogLevelEnabled('debug')).toBe(false);
      setLogLevel('warn');
      expect(isLogLevelEnabled('info')).toBe(false);
      expect(isLogLevelEnabled('warn')).toBe(true);
      expect(isLogLevelEnabled('error')).toBe(true);
      setLogLevel('silent');
      for (const candidate of ['debug', 'info', 'warn', 'error', 'silent'] as const) {
        expect(isLogLevelEnabled(candidate)).toBe(false);
      }
    } finally { setLogLevel(level); }
  });
});
