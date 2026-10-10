import { describe, expect, it } from 'vitest';
import {
  FRONT_LOST_TO_IDLE_MS,
  FRONT_WARMUP_TIMEOUT_MS,
  createInitialFrontFeedback,
  frontFeedbackReducer,
  type FrontFeedbackState,
} from '../frontFeedbackMachine';

const at = (
  status: FrontFeedbackState['status'],
  sinceMs: number,
  extra: Partial<FrontFeedbackState> = {},
): FrontFeedbackState => ({ status, sinceMs, lastBeatMs: 0, bpm: 0, ...extra });

describe('frontFeedbackMachine — estado inicial', () => {
  it('arranca en idle', () => {
    expect(createInitialFrontFeedback(100).status).toBe('idle');
    expect(createInitialFrontFeedback().sinceMs).toBe(0);
  });
});

describe('frontFeedbackMachine — desde idle', () => {
  it('SESSION_START y FACE_PRESENT llevan a warming', () => {
    const s = createInitialFrontFeedback(0);
    expect(frontFeedbackReducer(s, { type: 'SESSION_START', nowMs: 10 }).status).toBe('warming');
    expect(frontFeedbackReducer(s, { type: 'FACE_PRESENT', nowMs: 10 }).status).toBe('warming');
  });
  it('BEAT en idle es no-op (no se salta a tracking: estado imposible)', () => {
    const s = createInitialFrontFeedback(0);
    const out = frontFeedbackReducer(s, { type: 'BEAT', nowMs: 10, bpm: 72 });
    expect(out).toBe(s);
    expect(out.status).toBe('idle');
  });
  it('TICK/SQI/MOTION no responsive en idle', () => {
    const s = createInitialFrontFeedback(0);
    expect(frontFeedbackReducer(s, { type: 'TICK', nowMs: 999999 })).toBe(s);
    expect(frontFeedbackReducer(s, { type: 'SQI', nowMs: 1, value: 5 })).toBe(s);
    expect(frontFeedbackReducer(s, { type: 'MOTION', nowMs: 1, score: 0.9 })).toBe(s);
  });
});

describe('frontFeedbackMachine — warming', () => {
  it('BEAT fisiológico lleva a tracking y fija lastBeatMs/bpm', () => {
    const s = at('warming', 100);
    const out = frontFeedbackReducer(s, { type: 'BEAT', nowMs: 500, bpm: 72 });
    expect(out.status).toBe('tracking');
    expect(out.lastBeatMs).toBe(500);
    expect(out.bpm).toBe(72);
  });
  it('BEAT fuera de rango NO lleva a tracking (guard fisiológico)', () => {
    const s = at('warming', 100);
    expect(frontFeedbackReducer(s, { type: 'BEAT', nowMs: 500, bpm: 250 })).toBe(s);
    expect(frontFeedbackReducer(s, { type: 'BEAT', nowMs: 500, bpm: 20 })).toBe(s);
    expect(frontFeedbackReducer(s, { type: 'BEAT', nowMs: 500, bpm: Number.NaN })).toBe(s);
  });
  it('FACE_ABSENT y SESSION_STOP vuelven a idle', () => {
    const s = at('warming', 100);
    expect(frontFeedbackReducer(s, { type: 'FACE_ABSENT', nowMs: 200 }).status).toBe('idle');
    expect(frontFeedbackReducer(s, { type: 'SESSION_STOP', nowMs: 200 }).status).toBe('idle');
  });
  it('TICK antes del timeout es no-op; pasado el timeout → lost', () => {
    const s = at('warming', 1000);
    expect(frontFeedbackReducer(s, { type: 'TICK', nowMs: 1000 + FRONT_WARMUP_TIMEOUT_MS - 1 })).toBe(s);
    const lost = frontFeedbackReducer(s, { type: 'TICK', nowMs: 1000 + FRONT_WARMUP_TIMEOUT_MS });
    expect(lost.status).toBe('lost');
    expect(lost.lostReason).toContain('calentamiento');
  });
});

describe('frontFeedbackMachine — tracking', () => {
  it('BEAT refresca tracking', () => {
    const s = at('tracking', 100, { lastBeatMs: 100, bpm: 72 });
    const out = frontFeedbackReducer(s, { type: 'BEAT', nowMs: 900, bpm: 75 });
    expect(out.status).toBe('tracking');
    expect(out.lastBeatMs).toBe(900);
    expect(out.bpm).toBe(75);
  });
  it('FACE_ABSENT → lost (rostro)', () => {
    const s = at('tracking', 100);
    const out = frontFeedbackReducer(s, { type: 'FACE_ABSENT', nowMs: 200 });
    expect(out.status).toBe('lost');
    expect(out.lostReason).toContain('rostro');
  });
  it('SQI bajo → lost; SQI sano → no-op', () => {
    const s = at('tracking', 100);
    expect(frontFeedbackReducer(s, { type: 'SQI', nowMs: 200, value: 80 })).toBe(s);
    const lost = frontFeedbackReducer(s, { type: 'SQI', nowMs: 200, value: 20 });
    expect(lost.status).toBe('lost');
    expect(lost.lostReason).toContain('SQI');
  });
  it('MOTION alto → lost; tolerable → no-op', () => {
    const s = at('tracking', 100);
    expect(frontFeedbackReducer(s, { type: 'MOTION', nowMs: 200, score: 0.2 })).toBe(s);
    expect(frontFeedbackReducer(s, { type: 'MOTION', nowMs: 200, score: 0.8 }).status).toBe('lost');
  });
  it('SESSION_STOP → idle', () => {
    const s = at('tracking', 100);
    expect(frontFeedbackReducer(s, { type: 'SESSION_STOP', nowMs: 200 }).status).toBe('idle');
  });
});

describe('frontFeedbackMachine — lost', () => {
  it('BEAT fisiológico recupera a tracking y limpia lostReason', () => {
    const s = at('lost', 100, { lostReason: 'x' });
    const out = frontFeedbackReducer(s, { type: 'BEAT', nowMs: 500, bpm: 70 });
    expect(out.status).toBe('tracking');
    expect(out.lostReason).toBeUndefined();
  });
  it('FACE_PRESENT → warming', () => {
    const s = at('lost', 100);
    expect(frontFeedbackReducer(s, { type: 'FACE_PRESENT', nowMs: 200 }).status).toBe('warming');
  });
  it('TICK antes de LOST_TO_IDLE es no-op; pasado → idle', () => {
    const s = at('lost', 1000);
    expect(frontFeedbackReducer(s, { type: 'TICK', nowMs: 1000 + FRONT_LOST_TO_IDLE_MS - 1 })).toBe(s);
    expect(frontFeedbackReducer(s, { type: 'TICK', nowMs: 1000 + FRONT_LOST_TO_IDLE_MS }).status).toBe('idle');
  });
  it('SESSION_STOP → idle', () => {
    const s = at('lost', 100);
    expect(frontFeedbackReducer(s, { type: 'SESSION_STOP', nowMs: 200 }).status).toBe('idle');
  });
});

describe('frontFeedbackMachine — propiedades de imposibilidad', () => {
  it('nunca se alcanza tracking sin pasar por warming + BEAT válido', () => {
    let s = createInitialFrontFeedback(0);
    s = frontFeedbackReducer(s, { type: 'MOTION', nowMs: 1, score: 0.9 });
    s = frontFeedbackReducer(s, { type: 'SQI', nowMs: 2, value: 5 });
    expect(s.status).toBe('idle');
    s = frontFeedbackReducer(s, { type: 'SESSION_START', nowMs: 10 });
    expect(s.status).toBe('warming');
    s = frontFeedbackReducer(s, { type: 'BEAT', nowMs: 500, bpm: 72 });
    expect(s.status).toBe('tracking');
  });
  it('los no-op devuelven la MISMA referencia (bail out sin allocation)', () => {
    const s = at('tracking', 100);
    expect(frontFeedbackReducer(s, { type: 'SQI', nowMs: 1, value: 90 })).toBe(s);
    expect(frontFeedbackReducer(s, { type: 'TICK', nowMs: 2 })).toBe(s);
  });
});
