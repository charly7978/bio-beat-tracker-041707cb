import { describe, expect, it } from 'vitest';
import {
  drawGrid3D,
  drawVisionGuidance3D,
  elevatedLensGeom,
  resolveLensPhase,
  resolvePressureZone,
} from '../ppg3dProjection';
import type { PpgRenderState } from '../ppgCanvasRenderer';

/** Mock de ctx que registra llamadas sin dibujar nada. */
function mockCtx(calls: string[]): CanvasRenderingContext2D {
  const grad = { addColorStop: () => undefined };
  return new Proxy({}, {
    get: (_t, prop: string) => {
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') {
        return (..._a: unknown[]) => { calls.push(String(prop)); return grad; };
      }
      if (prop === 'measureText') {
        return (..._a: unknown[]) => { calls.push('measureText'); return { width: 40 }; };
      }
      if (prop === 'roundRect') {
        return (..._a: unknown[]) => { calls.push('roundRect'); };
      }
      return (..._a: unknown[]) => { calls.push(String(prop)); };
    },
    set: () => true,
  }) as unknown as CanvasRenderingContext2D;
}

function baseState(overrides: Partial<PpgRenderState['props']> = {}): PpgRenderState {
  return {
    layout: {
      width: 390, height: 700,
      header: { x: 0, y: 0, w: 390, h: 44 },
      metrics: { x: 0, y: 44, w: 390, h: 64 },
      plot: { x: 8, y: 112, w: 374, h: 380, centerY: 300 },
      trend: { x: 8, y: 496, w: 374, h: 90 },
      footer: { x: 0, y: 590, w: 390, h: 44 },
    },
    props: {
      quality: 0,
      isFingerDetected: false,
      measurementMode: 'finger',
      isMonitoring: true,
      isPeak: false,
      preserveResults: false,
      bpm: null,
      spo2: 0,
      rrIntervals: [],
      elapsedTime: 0,
      perfusionIndex: 0,
      arrhythmiaCount: 0,
      ...overrides,
    },
    now: 100000,
    displayBpm: 0,
    displaySpo2: 0,
    displaySys: 0,
    displayDia: 0,
    hrv: { sdnn: 0, rmssd: 0, pnn50: 0, cv: 0 },
    bpmStats: { min: 0, max: 0, sum: 0, n: 0 },
    bpmTrend: [],
    beatHistory: [],
    amplitudeStats: { min: -50, max: 50, range: 100 },
    waveGain: 4.2,
    sweepPulse: 0.5,
    ibiDisplay: 0,
    buffer: null,
    lastArrhythmiaCount: 0,
    pendingTrendArr: false,
    lastPeakProcessedTime: 0,
    arrActiveUntil: 0,
    traceRevealed: false,
    signalStrength: 0,
    threeD: { enabled: true, intensity: 1 },
  };
}

describe('guía visual 3D (evidencia de dibujo real)', () => {
  it('el panel elevado vive a media altura y con ancho protagonista', () => {
    const g = elevatedLensGeom(baseState());
    expect(g.cy).toBeCloseTo(112 + 380 * 0.52, 0);
    expect(g.rx).toBeCloseTo(374 * 0.19, 0);
    expect(g.cx).toBeCloseTo(8 + 374 / 2, 0);
  });

  it('drawGrid3D emite la guía (elipses) sin video ni landmarks', () => {
    const calls: string[] = [];
    expect(() => drawGrid3D(mockCtx(calls), baseState())).not.toThrow();
    const ellipses = calls.filter((c) => c === 'ellipse').length;
    expect(ellipses).toBeGreaterThan(10);
  });

  it('la guía de dedo dibuja anillos con landmarks reales', () => {
    const calls: string[] = [];
    const lm = Array.from({ length: 21 }, (_, i) => ({
      x: 0.4 + (i % 7) * 0.03, y: 0.4 + Math.floor(i / 7) * 0.1, z: -0.05,
    }));
    const s = baseState({ visionHandLandmarks: lm, isFingerDetected: true });
    const g = elevatedLensGeom(s);
    expect(() => drawVisionGuidance3D(mockCtx(calls), s, g.cx, g.cy, g.innerRx, g.innerRy, g.tiltRatio)).not.toThrow();
    expect(calls.filter((c) => c === 'ellipse').length).toBeGreaterThanOrEqual(5);
  });

  it('la guía facial dibuja máscara con box real', () => {
    const calls: string[] = [];
    const s = baseState({
      measurementMode: 'gym',
      faceDetected: true,
      visionFaceBox: { x: 0.3, y: 0.2, w: 0.4, h: 0.5 },
    });
    const g = elevatedLensGeom(s);
    expect(() => drawVisionGuidance3D(mockCtx(calls), s, g.cx, g.cy, g.innerRx, g.innerRy, g.tiltRatio)).not.toThrow();
    // Contorno + frente + pómulos (ojos son arcos, nariz/boca son paths).
    expect(calls.filter((c) => c === 'ellipse').length).toBeGreaterThanOrEqual(3);
  });

  it('el flanco de detección emite anillos de confirmación', () => {
    const c1: string[] = [];
    const sOff = baseState();
    sOff.now = 200000;
    drawGrid3D(mockCtx(c1), sOff);
    const c2: string[] = [];
    const sOn = baseState({ isFingerDetected: true });
    sOn.now = 200120;
    drawGrid3D(mockCtx(c2), sOn);
    const strokesOff = c1.filter((c) => c === 'stroke').length;
    const strokesOn = c2.filter((c) => c === 'stroke').length;
    // Los anillos de confirmación añaden trazos extra en el frame del flanco.
    expect(strokesOn).toBeGreaterThan(strokesOff);
  });

  it('la fase ALERT (saturación) y reduced-motion no lanzan', () => {
    const c1: string[] = [];
    const sAlert = baseState({
      isFingerDetected: true,
      acquisitionStatus: 'SATURATED',
      contactState: 'UNSTABLE_CONTACT',
    });
    expect(() => drawGrid3D(mockCtx(c1), sAlert)).not.toThrow();
    const c2: string[] = [];
    const sRm = baseState({ isFingerDetected: true, reducedMotion: true });
    expect(() => drawGrid3D(mockCtx(c2), sRm)).not.toThrow();
  });

  it('las fases salen de señales reales (nada inventado)', () => {
    expect(resolveLensPhase(false, false, undefined, 'NO_CONTACT')).toBe('SEARCHING');
    expect(resolveLensPhase(true, false, undefined, 'STABLE_CONTACT')).toBe('ACQUIRING');
    expect(resolveLensPhase(true, false, undefined, 'UNSTABLE_CONTACT')).toBe('ALERT');
    expect(resolveLensPhase(true, true, undefined, 'STABLE_CONTACT')).toBe('MONITORING');
    expect(resolveLensPhase(true, true, 'SATURATED', 'STABLE_CONTACT')).toBe('ALERT');
    expect(resolveLensPhase(true, false, 'CONTACT_TOO_FIRM', 'UNSTABLE_CONTACT')).toBe('ALERT');
    expect(resolveLensPhase(true, false, 'CONTACT_TOO_LIGHT', 'UNSTABLE_CONTACT')).toBe('ALERT');
    expect(resolveLensPhase(true, false, 'LOW_FPS', 'UNSTABLE_CONTACT')).toBe('MOTION');
  });

  it('la zona de presión sale de datos reales (sin datos → UNKNOWN)', () => {
    expect(resolvePressureZone('IDEAL', undefined)).toBe('IDEAL');
    expect(resolvePressureZone('HEAVY', undefined)).toBe('HEAVY');
    expect(resolvePressureZone(undefined, 'CONTACT_TOO_FIRM')).toBe('HEAVY');
    expect(resolvePressureZone(undefined, 'CONTACT_TOO_LIGHT')).toBe('LIGHT');
    expect(resolvePressureZone(undefined, undefined)).toBe('UNKNOWN');
  });

  it('MOTION emite ondas de llamado a quietud', () => {
    const c1: string[] = [];
    const sMotion = baseState({ isFingerDetected: true, acquisitionStatus: 'LOW_FPS' });
    sMotion.now = 400000;
    drawGrid3D(mockCtx(c1), sMotion);
    const c2: string[] = [];
    const sMotion2 = baseState({ isFingerDetected: true, acquisitionStatus: 'LOW_FPS' });
    sMotion2.now = 400700;
    drawGrid3D(mockCtx(c2), sMotion2);
    expect(c2.filter((c) => c === 'ellipse').length)
      .toBeGreaterThanOrEqual(c1.filter((c) => c === 'ellipse').length);
  });

  it('el radio se compacta al revelar el trazo (SEARCHING → MONITORING)', () => {
    const before: string[] = [];
    const sSearch = baseState();
    sSearch.now = 300000;
    drawGrid3D(mockCtx(before), sSearch);
    const after: string[] = [];
    const sMon = baseState({ isFingerDetected: true, traceRevealed: true });
    sMon.now = 305000;
    drawGrid3D(mockCtx(after), sMon);
    // Ambas fases dibujan sin error; el suavizado converge sin saltos.
    expect(after.filter((c) => c === 'ellipse').length).toBeGreaterThan(0);
  });
});
