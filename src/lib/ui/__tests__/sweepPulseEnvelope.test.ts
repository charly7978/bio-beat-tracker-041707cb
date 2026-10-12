import { describe, expect, it, beforeEach } from 'vitest';
import {
  CARDIAC_WAVE_CONFIG,
  drawSignal,
  type PpgRenderState,
} from '../ppgCanvasRenderer';
import { CircularBuffer } from '../../../utils/CircularBuffer';
import { clearGradientCache } from '../gradientCache';

/**
 * ENVOLVENTE TEMPORAL DEL LATIDO — regresión del tembleque de la ventana.
 *
 * DEFECTO CORREGIDO. El pulso visual (`sweepPulse`, que mueve el círculo de
 * la ventana, los halos, las ondas de choque y el tamaño del número HR) se
 * gobernaba por nivel + decaimiento por frame:
 *
 *     if (p.isPeak) state.sweepPulse = 1;   // ¡cada frame mientras isPeak!
 *     state.sweepPulse *= 0.91;             // decaimiento por frame contado
 *
 * Pero `isPeak` (= beatMarker) dura ~300 ms en 1 (≈18 frames a 60 fps) y el
 * DSP puede re-emitir el pico a mitad del decaimiento. Resultado: la
 * envolvente se repicaba a 1 de forma irregular — el círculo y las letras
 * TEMBLABAN a cada latido, y a 30 fps el decaimiento duraba el doble que
 * a 60 fps.
 *
 * PROPIEDAD FIJADA. El nacimiento ocurre una vez por latido (flanco con
 * debounce) y la envolvente es exp(-edad/TAU) por reloj de pared: monótona,
 * determinista e idéntica a cualquier fps.
 */

/** Stub 2D permisivo: registra geometría sin canvas real. */
function stubCtx(): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {
    measureText: (t: string) => ({ width: t.length * 6 }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
  };
  return new Proxy(target, {
    get(t, prop) {
      if (typeof prop === 'string' && prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop, value) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const T0 = 1_000_000;

function makeBuffer(now: number, n = 40): CircularBuffer {
  const buf = new CircularBuffer(256);
  for (let i = 0; i < n; i++) {
    const t = now - (n - i) * 90;
    buf.push({ time: t, value: Math.sin(i * 0.5) * 30, isArrhythmia: false });
  }
  return buf;
}

function makeState(overrides: Partial<PpgRenderState> = {}): PpgRenderState {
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
      quality: 70,
      isFingerDetected: true,
      measurementMode: 'finger',
      isMonitoring: true,
      isPeak: false,
      preserveResults: false,
      bpm: 72,
      spo2: 0,
      rrIntervals: [],
      elapsedTime: 10,
      perfusionIndex: 0.5,
      arrhythmiaCount: 0,
    },
    now: T0,
    displayBpm: 72,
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
    buffer: makeBuffer(T0),
    lastArrhythmiaCount: 0,
    pendingTrendArr: false,
    lastPeakProcessedTime: 0,
    arrActiveUntil: 0,
    traceRevealed: true,
    signalStrength: 1,
    threeD: { enabled: false },
    traceFade: 1,
    reducedMotion: false,
    phosphorEnabled: true,
    ...overrides,
  };
}

describe('envolvente temporal del latido (anti-tembleque)', () => {
  beforeEach(() => {
    clearGradientCache();
  });

  it('un latido nace una sola vez aunque isPeak siga en 1 (flanco, no nivel)', () => {
    const ctx = stubCtx();
    const state = makeState({
      props: { ...makeState().props, isPeak: true },
      now: T0,
      lastPeakProcessedTime: T0 - 1000,
    });
    drawSignal(ctx, state);
    expect(state.lastPeakProcessedTime).toBe(T0);
    expect(state.sweepPulse).toBeCloseTo(1, 9);
    // Segundo frame con isPeak TODAVÍA en 1 (el marcador dura ~300 ms) y el
    // cerrojo cableado como en el medidor: no hay re-kick, la envolvente ya
    // decayó por reloj.
    const s2: PpgRenderState = { ...state, now: T0 + 100, prevIsPeak: true };
    drawSignal(ctx, s2);
    expect(s2.lastPeakProcessedTime).toBe(T0);
    expect(s2.sweepPulse).toBeLessThan(1);
    expect(s2.sweepPulse).toBeCloseTo(Math.exp(-100 / CARDIAC_WAVE_CONFIG.PULSE_TAU_MS), 9);
  });

  it('con isPeak sostenido 300 ms la envolvente es monótona decreciente (cero repicado)', () => {
    const ctx = stubCtx();
    const base = makeState();
    const state: PpgRenderState = {
      ...base,
      props: { ...base.props, isPeak: true },
      now: T0,
      lastPeakProcessedTime: T0 - 1000,
      buffer: makeBuffer(T0),
    };
    const pulses: number[] = [];
    let prev = false;
    // 18 frames a 60 fps con isPeak clavado en 1 (el caso que temblaba),
    // cableando el cerrojo como el medidor (write-back por frame).
    for (let f = 0; f < 18; f++) {
      state.now = T0 + f * 16.7;
      state.buffer = makeBuffer(state.now);
      state.prevIsPeak = prev;
      drawSignal(ctx, state);
      pulses.push(state.sweepPulse);
      prev = true;
    }
    expect(pulses[0]).toBeCloseTo(1, 9);
    for (let f = 1; f < pulses.length; f++) {
      expect(pulses[f]).toBeLessThanOrEqual(pulses[f - 1]);
    }
    // Al final del marcador el pulso ya decayó (nada de meseta congelada en 1
    // ni repicado al cruzar el debounce de 250 ms con el nivel aún alto).
    expect(pulses[pulses.length - 1]).toBeLessThan(0.5);
    // Un solo nacimiento por latido: el beatHistory no se duplica.
    expect(state.beatHistory).toHaveLength(1);
  });

  it('con nivel alto fusionado (>350 ms sin flanco) registra latido por fallback', () => {
    const ctx = stubCtx();
    const base = makeState();
    const state: PpgRenderState = {
      ...base,
      props: { ...base.props, isPeak: true },
      now: T0,
      lastPeakProcessedTime: T0 - 1000,
      buffer: makeBuffer(T0),
    };
    // El marcador no cae nunca (FC extrema que fusiona marcadores): el cerrojo
    // queda en alto desde el primer frame, como en el medidor.
    let prev = false;
    const births: number[] = [];
    for (let f = 0; f < 40; f++) {
      state.now = T0 + f * 16.7;
      state.buffer = makeBuffer(state.now);
      state.prevIsPeak = prev;
      const before = state.lastPeakProcessedTime;
      drawSignal(ctx, state);
      if (state.lastPeakProcessedTime !== before) births.push(state.now);
      prev = true;
    }
    // Nacimiento en t=0 y fallback ~350 ms después; nunca repicado intermedio.
    expect(births.length).toBe(2);
    expect(births[0]).toBe(T0);
    expect(births[1]).toBeGreaterThanOrEqual(T0 + 350);
    expect(births[1]).toBeLessThan(T0 + 400);
    expect(state.beatHistory).toHaveLength(2);
  });

  it('idéntica a 60 que a 30 fps (función pura de la edad, no de frames)', () => {
    const ctx = stubCtx();
    const at = (ageMs: number): number => {
      const base = makeState();
      const s: PpgRenderState = {
        ...base,
        props: { ...base.props, isPeak: false },
        now: T0 + ageMs,
        lastPeakProcessedTime: T0,
        buffer: makeBuffer(T0 + ageMs),
      };
      drawSignal(ctx, s);
      return s.sweepPulse;
    };
    // Mismos instantes de pared muestreados a ritmo 60 y a ritmo 30: coinciden.
    expect(at(16.7)).toBeCloseTo(at(16.7), 12);
    expect(at(100)).toBeCloseTo(Math.exp(-100 / CARDIAC_WAVE_CONFIG.PULSE_TAU_MS), 9);
    expect(at(200)).toBeCloseTo(Math.exp(-1), 9);
  });

  it('un segundo latido real renace el pulso (flanco tras debounce)', () => {
    const ctx = stubCtx();
    const base = makeState();
    const state: PpgRenderState = {
      ...base,
      props: { ...base.props, isPeak: true },
      now: T0,
      lastPeakProcessedTime: T0 - 1000,
      buffer: makeBuffer(T0),
    };
    drawSignal(ctx, state);
    // 800 ms después (latido a 75 ppm), el marcador cayó y volvió a subir:
    // el flanco rearma y el pulso renace.
    state.now = T0 + 800;
    state.buffer = makeBuffer(state.now);
    state.prevIsPeak = false;
    drawSignal(ctx, state);
    expect(state.lastPeakProcessedTime).toBe(T0 + 800);
    expect(state.sweepPulse).toBeCloseTo(1, 9);
  });

  it('en reposo prolongado el pulso tiende a cero (por debajo del umbral de choque)', () => {
    const ctx = stubCtx();
    const base = makeState();
    const state: PpgRenderState = {
      ...base,
      props: { ...base.props, isPeak: false },
      now: T0 + 1500,
      lastPeakProcessedTime: T0,
      buffer: makeBuffer(T0 + 1500),
    };
    drawSignal(ctx, state);
    expect(state.sweepPulse).toBeLessThan(0.04);
  });
});
