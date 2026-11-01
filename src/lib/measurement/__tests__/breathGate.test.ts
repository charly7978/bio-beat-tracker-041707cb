import { describe, it, expect } from 'vitest';
import {
  createBreathGateState,
  updateBreathGate,
  pearson,
  BREATH_GATE,
} from '@/lib/measurement/breathGate';

describe('AU-4 breathGate — respiro-gate', () => {
  it('pearson: correlación perfecta, inversa y nula', () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 6);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(0, 6); // clamp01 trunca a 0
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNull(); // varianza cero
  });

  it('inestabilidad sincronizada con fase respiratoria → gated', () => {
    // Inestabilidad que sigue la fase (correlación alta)
    let s = createBreathGateState();
    let gatedCount = 0;
    for (let i = 0; i < 30; i++) {
      const phase = (Math.sin(2 * Math.PI * i / 12) + 1) / 2; // 0..1 cíclico
      const inst = phase; // idéntica → r=1
      const r = updateBreathGate(s, { instability: inst, breathPhase: phase });
      s = r.state;
      if (r.gated) gatedCount++;
    }
    expect(gatedCount).toBeGreaterThan(0);
  });

  it('inestabilidad sin correlación con respiración → NO gated', () => {
    let s = createBreathGateState();
    for (let i = 0; i < 40; i++) {
      const phase = (Math.sin(2 * Math.PI * i / 12) + 1) / 2;
      const inst = ((i * 7) % 13) / 13; // patrón no relacionado
      const r = updateBreathGate(s, { instability: inst, breathPhase: phase });
      s = r.state;
      if (i > BREATH_GATE.MIN_SAMPLES) {
        expect(r.gated).toBe(false);
      }
    }
  });

  it('sin fase respiratoria (null) nunca hace gating', () => {
    let s = createBreathGateState();
    for (let i = 0; i < 30; i++) {
      const r = updateBreathGate(s, { instability: 0.9, breathPhase: null });
      expect(r.gated).toBe(false);
      s = r.state;
    }
  });

  it('freno anti-abuso: nunca gatea más de MAX_CONSECUTIVE_GATED seguidos', () => {
    let s = createBreathGateState();
    let consecutive = 0;
    let maxConsecutive = 0;
    for (let i = 0; i < 100; i++) {
      const phase = 0.01; // siempre en ventana → intentar gate perpetuo
      const r = updateBreathGate(s, { instability: 0.5, breathPhase: phase });
      s = r.state;
      if (r.gated) {
        consecutive++;
        maxConsecutive = Math.max(maxConsecutive, consecutive);
      } else {
        consecutive = 0;
      }
    }
    expect(maxConsecutive).toBeLessThanOrEqual(BREATH_GATE.MAX_CONSECUTIVE_GATED);
  });

  it('zero instability nunca gatea (no hay nada que perdonar)', () => {
    let s = createBreathGateState();
    const r = updateBreathGate(s, { instability: 0, breathPhase: 0.5 });
    expect(r.gated).toBe(false);
  });
});
