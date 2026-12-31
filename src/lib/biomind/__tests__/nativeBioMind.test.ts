import { describe, expect, it } from 'vitest';
import type { ProcessedSignal } from '@/types/signal';
import { describeOpticalState } from '../nativeBioMind';

describe('describeOpticalState', () => {
  it('entrega sólo observaciones ópticas sin convertir ausencias en datos', () => {
    const signal: ProcessedSignal = {
      timestamp: 1234, rawValue: 0, filteredValue: 0, quality: 0,
      fingerDetected: false, contactState: 'NO_CONTACT', roi: { x: 0, y: 0, width: 10, height: 10 },
    };
    const observation = JSON.parse(describeOpticalState(signal));
    expect(observation).toMatchObject({
      timestampMs: 1234, contact: 'NO_CONTACT', fingerDetected: false,
      sampleObserved: null, cardiacEvidence: null, hasPulsatility: null, quadrants: null,
    });
    expect(observation).not.toHaveProperty('bloodPressure');
    expect(observation).not.toHaveProperty('glucose');
    expect(observation).not.toHaveProperty('spo2');
  });
});
