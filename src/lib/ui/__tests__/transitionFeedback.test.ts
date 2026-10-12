import { describe, expect, it } from 'vitest';
import {
  HIT_STOP_MS,
  phaseTransitionSignature,
  transitionHitStopMs,
  transitionTrauma,
} from '../transitionFeedback';

describe('transitionFeedback (una firma por transición, silencio si no cambia)', () => {
  it('M→M2 avisa progreso, M→M3 confirma dato', () => {
    expect(phaseTransitionSignature('M1_PLACING', 'M2_STABILIZING')).toBe('phaseEnter');
    expect(phaseTransitionSignature('M2_STABILIZING', 'M3_MEASURING')).toBe('phaseReady');
  });

  it('misma fase o M0 = silencio (no spamear)', () => {
    expect(phaseTransitionSignature('M3_MEASURING', 'M3_MEASURING')).toBeNull();
    expect(phaseTransitionSignature('M0_IDLE', 'M1_PLACING')).toBeNull();
  });

  it('degradación avisa recolocar', () => {
    expect(phaseTransitionSignature('M3_MEASURING', 'M1_PLACING')).toBe('degraded');
    expect(transitionTrauma('M3_MEASURING', 'M1_PLACING')).toBe(true);
    expect(transitionTrauma('M1_PLACING', 'M2_STABILIZING')).toBe(false);
  });

  it('resultado cierra la sesión', () => {
    expect(phaseTransitionSignature('M3_MEASURING', 'M4_RESULT')).toBe('sessionEnd');
  });

  it('hit-stop solo al verde real (60-100ms)', () => {
    expect(transitionHitStopMs('M2_STABILIZING', 'M3_MEASURING')).toBe(HIT_STOP_MS);
    expect(HIT_STOP_MS).toBeGreaterThanOrEqual(60);
    expect(HIT_STOP_MS).toBeLessThanOrEqual(100);
    expect(transitionHitStopMs('M1_PLACING', 'M2_STABILIZING')).toBe(0);
  });
});
