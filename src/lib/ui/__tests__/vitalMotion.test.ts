import { describe, expect, it } from 'vitest';
import { createVitalMotion, deriveVitalMotion, type VitalMotion } from '../vitalMotion';
import type { PpgRenderState } from '../ppgCanvasRenderer';

/**
 * Se verifica lo que hace honesto al movimiento: que cada campo venga de una
 * señal medida, que el aviso de arritmia sea el MISMO evento que pinta la
 * insignia clínica, y que `prefers-reduced-motion` apague el adorno sin apagar
 * la información.
 */
function baseState(overrides: Partial<PpgRenderState> = {}): PpgRenderState {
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
    },
    now: 100_000,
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
    ...overrides,
  };
}

/** Deriva `n` veces con un dt fijo y devuelve el paquete resultante. */
function settle(state: PpgRenderState, n = 200, dt = 16.67, phase = 0, active = false): VitalMotion {
  const out = createVitalMotion();
  for (let i = 0; i < n; i++) deriveVitalMotion(state, out, dt, phase, active);
  return out;
}

describe('vitalMotion — paquete neutro', () => {
  it('arranca en cero, sin señales', () => {
    const v = createVitalMotion();
    expect(v.beat).toBe(0);
    expect(v.quality).toBe(0);
    expect(v.contact).toBe(0);
    expect(v.alarm).toBe(0);
    expect(v.presence).toBe(0);
    expect(v.liveliness).toBe(1);
  });

  it('muta el mismo objeto (cero asignaciones por frame)', () => {
    const out = createVitalMotion();
    const returned = deriveVitalMotion(baseState(), out, 16.67, 0, false);
    expect(returned).toBe(out);
  });
});

describe('vitalMotion — cada campo viene de una señal medida', () => {
  it('beat sigue la envolvente de sweepPulse', () => {
    const quiet = settle(baseState({ sweepPulse: 0 }));
    expect(quiet.beat).toBe(0);
    const beating = deriveVitalMotion(baseState({ sweepPulse: 1 }), createVitalMotion(), 16.67, 0, false);
    expect(beating.beat).toBeGreaterThan(0.8);
  });

  it('quality converge al SQI real normalizado', () => {
    const high = settle(baseState({ props: { ...baseState().props, quality: 80 } }));
    expect(high.quality).toBeCloseTo(0.8, 3);
    const low = settle(baseState({ props: { ...baseState().props, quality: 20 } }));
    expect(low.quality).toBeCloseTo(0.2, 3);
  });

  it('contact usa contactQuality cuando existe y el veredicto cuando no', () => {
    const withQuality = settle(baseState({
      props: { ...baseState().props, contactQuality: 0.9 },
    }));
    expect(withQuality.contact).toBeCloseTo(0.9, 2);

    const optimal = settle(baseState({
      props: { ...baseState().props, contactVerdict: 'OPTIMAL' },
    }));
    expect(optimal.contact).toBeCloseTo(1, 2);

    const tooFirm = settle(baseState({
      props: { ...baseState().props, contactVerdict: 'TOO_FIRM' },
    }));
    expect(tooFirm.contact).toBeCloseTo(0.45, 2);

    // Sin veredicto ni calidad: se cae al estado de contacto, declarado.
    const unstable = settle(baseState({
      props: { ...baseState().props, contactState: 'UNSTABLE_CONTACT' },
    }));
    expect(unstable.contact).toBeCloseTo(0.5, 2);
  });

  it('presence refleja dedo/rostro y se suaviza', () => {
    const present = settle(baseState({ props: { ...baseState().props, isFingerDetected: true } }));
    expect(present.presence).toBeCloseTo(1, 3);
    const absent = settle(baseState());
    expect(absent.presence).toBeCloseTo(0, 3);
    // Modo GYM usa `faceDetected`.
    const gym = settle(baseState({
      props: { ...baseState().props, measurementMode: 'gym', faceDetected: true, isFingerDetected: false },
    }));
    expect(gym.presence).toBeCloseTo(1, 3);
  });

  it('emphasis sigue el fundido de fase real', () => {
    expect(settle(baseState({ traceFade: 1 })).emphasis).toBe(1);
    expect(settle(baseState({ traceFade: 0.42, traceRevealed: false })).emphasis).toBeCloseTo(0.42, 3);
    // Sin traceFade: deriva de traceRevealed (idle 0.42, listo 1).
    expect(settle(baseState({ traceRevealed: true })).emphasis).toBe(1);
  });
});

describe('vitalMotion — el aviso rítmico es el evento real, no una heurística', () => {
  it('se enciende con el MISMO evento de arritmia que pinta la insignia', () => {
    const arr = settle(baseState({ now: 100_000, arrActiveUntil: 100_500, displayBpm: 72 }));
    expect(arr.alarm).toBe(1);
  });

  it('avisa suave con HR fuera de rango y se apaga en ritmo normal', () => {
    const tachy = settle(baseState({ displayBpm: 150 }));
    expect(tachy.alarm).toBeCloseTo(0.45, 3);
    const brady = settle(baseState({ displayBpm: 45 }));
    expect(brady.alarm).toBeCloseTo(0.45, 3);
    const normal = settle(baseState({ displayBpm: 72 }));
    expect(normal.alarm).toBe(0);
    // El aviso NO se suaviza: un evento de seguridad llega entero o no llega.
    const out = createVitalMotion();
    deriveVitalMotion(baseState({ now: 100_000, arrActiveUntil: 100_500 }), out, 16.67, 0, false);
    expect(out.alarm).toBe(1);
  });
});

describe('vitalMotion — respiración guiada', () => {
  it('anula la respiración si no hay guía activa', () => {
    const idle = settle(baseState(), 50, 16.67, 0.4, false);
    expect(idle.breath).toBe(0);
    expect(idle.breathActive).toBe(false);
  });

  it('sigue la curva inhalar/exhalar cuando la guía está activa', () => {
    const inhaling = settle(baseState(), 50, 16.67, 0.4, true);
    expect(inhaling.breathActive).toBe(true);
    expect(inhaling.breath).toBeCloseTo(1, 3);
    const exhaling = settle(baseState(), 50, 16.67, 0.9, true);
    expect(exhaling.breath).toBeLessThan(0.4);
  });
});

describe('vitalMotion — prefers-reduced-motion apaga el adorno, no la información', () => {
  it('liveliness 0 y sin latido ni respiración decorativos', () => {
    const reducedOut = settle(
      baseState({ reducedMotion: true, sweepPulse: 1 }),
      20, 16.67, 0.4, true,
    );
    expect(reducedOut.liveliness).toBe(0);
    expect(reducedOut.beat).toBe(0);
    expect(reducedOut.breath).toBe(0);
    expect(reducedOut.breathActive).toBe(false);
  });

  it('pero la información SIGUE llegando: calidad, contacto y alarma no se apagan', () => {
    const reducedOut = settle(
      baseState({
        reducedMotion: true,
        props: { ...baseState().props, quality: 90, contactQuality: 0.8 },
        arrActiveUntil: 100_500,
      }),
      5,
    );
    // Sin rampa: con movimiento reducido el valor aparece ya asentado.
    expect(reducedOut.quality).toBeCloseTo(0.9, 6);
    expect(reducedOut.contact).toBeCloseTo(0.8, 6);
    expect(reducedOut.alarm).toBe(1);
  });
});
