import { describe, expect, it } from 'vitest';
import {
  sqiWord,
  wrapGuideLines,
  resolveFingerGuidance,
  trimToWidth,
  cleanInstruction,
  persistentAcquisitionError,
  SQI_GOOD_THRESHOLD,
  SQI_WEAK_THRESHOLD,
  type PpgRenderState,
} from '../ppgCanvasRenderer';

/** Stub de contexto 2D con medida proporcional (jsdom mide 0: no ejercita). */
function stubCtx(pxPerChar = 6): CanvasRenderingContext2D {
  return {
    measureText: (t: string) => ({ width: t.length * pxPerChar }),
  } as unknown as CanvasRenderingContext2D;
}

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

describe('retroalimentación visual — umbrales y wrap sin truncado', () => {
  it('unifica SQI con la top-bar DOM (BUENA >60, DÉBIL >30)', () => {
    expect(SQI_GOOD_THRESHOLD).toBe(60);
    expect(SQI_WEAK_THRESHOLD).toBe(30);
    // Unificado con top-bar DOM (>60 BUENA, >30 DÉBIL): 62% ya no contradice.
    expect(sqiWord(62)).toBe('BUENA');
    expect(sqiWord(61)).toBe('BUENA');
    expect(sqiWord(60)).toBe('DÉBIL');
    expect(sqiWord(90)).toBe('BUENA');
    expect(sqiWord(30)).toBe('SIN SEÑAL');
    expect(sqiWord(0)).toBe('SIN SEÑAL');
  });

  it('envuelve sin perder la palabra crítica YEMA (obj. wrap que cortaba)', () => {
    // Ancho realista de píldora héroe (~35 caracteres/línea a 320px).
    const lines = wrapGuideLines('CUBRE EL LENTE TRASERO CON LA YEMA', 20);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(2);
    const joined = lines.join(' ').replace('…', '');
    // Todas las palabras originales deben estar representadas (sin corte).
    for (const w of 'CUBRE EL LENTE TRASERO CON LA YEMA'.split(' ')) {
      expect(joined).toContain(w.slice(0, 4));
    }
    expect(joined).toContain('YEMA'.slice(0, 4));
  });

  it('línea corta no se altera', () => {
    expect(wrapGuideLines('QUIETO', 14)).toEqual(['QUIETO']);
  });

  it('VALID silencia la alerta temprana (no VALID + píldora roja)', () => {
    const g = resolveFingerGuidance(baseState({
      acquisitionStatus: 'VALID',
      contactState: 'STABLE_CONTACT',
      quality: 80,
      perfusionIndex: 0.02,
      isFingerDetected: true,
      diagnostics: { sqm: { saturationRatio: 0.2 } } as never,
    }));
    expect(g.tone).toBe('ok');
  });

  it('sin VALID la saturación temprana sí avisa AFLOJA (alerta útil)', () => {
    const g = resolveFingerGuidance(baseState({
      acquisitionStatus: 'WARMUP',
      contactState: 'STABLE_CONTACT',
      quality: 55,
      diagnostics: { sqm: { saturationRatio: 0.3 } } as never,
    }));
    expect(g.main).toContain('AFLOJA');
    expect(g.tone).toBe('danger');
  });

  it('trimToWidth elide con … en vez de omitir en silencio (obj. N4)', () => {
    const ctx = stubCtx();
    expect(trimToWidth(ctx, 'CORTO', 200)).toBe('CORTO');
    const out = trimToWidth(ctx, 'SENSOR ÓPTICO ESTABLE LARGO', 60);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBeLessThan('SENSOR ÓPTICO ESTABLE LARGO'.length);
  });

  it('cleanInstruction purga telemetría de la píldora (obj. R8)', () => {
    expect(cleanInstruction('Perfusión baja (PI 0.30%) · calienta la yema')).not.toContain('%');
    expect(cleanInstruction('Dedo cubriendo sin apretar · señal saturada')).toContain('saturada');
  });

  it('persistentAcquisitionError unifica DOM/canvas/3D (obj. R5)', () => {
    expect(persistentAcquisitionError('TORCH_UNAVAILABLE')).toBe('FLASH NO DISPONIBLE · SE USA LUZ AMBIENTAL');
    expect(persistentAcquisitionError('SATURATED')).toBe('SEÑAL SATURADA · AFLOJA LA PRESIÓN');
    expect(persistentAcquisitionError('LOW_FPS')).toBe('FPS BAJO · MANTÉN EL MÓVIL QUIETO');
    expect(persistentAcquisitionError('VALID')).toBe('');
    expect(persistentAcquisitionError(undefined)).toBe('');
  });
});
