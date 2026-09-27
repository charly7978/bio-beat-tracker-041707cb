import { describe, expect, it } from 'vitest';
import { resolveFingerGuidance, type PpgRenderState } from '../ppgCanvasRenderer';

function baseState(overrides: Partial<PpgRenderState['props']> = {}): PpgRenderState {
  return {
    layout: {
      width: 360, height: 640,
      header: { x: 0, y: 0, w: 360, h: 32 },
      metrics: { x: 0, y: 32, w: 360, h: 100 },
      plot: { x: 12, y: 140, w: 336, h: 300, centerY: 290 },
      trend: { x: 12, y: 444, w: 336, h: 70 },
      footer: { x: 0, y: 520, w: 360, h: 44 },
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
    now: Date.now(),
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
    sweepPulse: 0,
    ibiDisplay: 0,
    buffer: null,
    lastArrhythmiaCount: 0,
    pendingTrendArr: false,
    lastPeakProcessedTime: 0,
    arrActiveUntil: 0,
    traceRevealed: false,
    signalStrength: 0,
  };
}

describe('resolveFingerGuidance (guía visual por fase, datos reales)', () => {
  it('pide cubrir el lente cuando no hay contacto', () => {
    const g = resolveFingerGuidance(baseState({ contactState: 'NO_CONTACT' }));
    expect(g.main).toContain('CUBRE EL LENTE');
    expect(g.tone).toBe('warn');
  });

  it('pide aflojar ante saturación real (sobrepresión)', () => {
    const g = resolveFingerGuidance(baseState({
      contactState: 'STABLE_CONTACT',
      quality: 55,
      diagnostics: { sqm: { saturationRatio: 0.3 } } as never,
    }));
    expect(g.main).toContain('AFLOJA');
    expect(g.tone).toBe('danger');
  });

  it('pide ajustar ante subexposición real (dedo flojo/poca luz)', () => {
    const g = resolveFingerGuidance(baseState({
      contactState: 'UNSTABLE_CONTACT',
      quality: 20,
      diagnostics: { sqm: { underexposureRatio: 0.5 } } as never,
    }));
    expect(g.main).toContain('PRESIONA');
    expect(g.tone).toBe('warn');
  });

  it('confirma lectura óptima con contacto estable y buena calidad', () => {
    const g = resolveFingerGuidance(baseState({
      contactState: 'STABLE_CONTACT',
      quality: 85,
      perfusionIndex: 0.02,
      isFingerDetected: true,
    }));
    expect(g.tone).toBe('ok');
  });

  it('guía facial en modo gym sin rostro', () => {
    const g = resolveFingerGuidance(baseState({
      measurementMode: 'gym',
      faceDetected: false,
      isFingerDetected: false,
    }));
    expect(g.main).toContain('ROSTRO');
  });
});
