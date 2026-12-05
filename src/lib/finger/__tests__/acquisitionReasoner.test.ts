import { describe, expect, it } from 'vitest';
import type { AcquisitionOptics, AcquisitionQuadrantOptics } from '../acquisitionOptics';
import {
  AcquisitionReasoner,
  createBioMindAcquisitionProbe,
  type AcquisitionProbe,
  type AcquisitionSnapshot,
} from '../acquisitionReasoner';

const CENTROIDS = [
  { x: 0.24, y: 0.24 }, { x: 0.76, y: 0.24 },
  { x: 0.24, y: 0.76 }, { x: 0.76, y: 0.76 },
] as const;
const DEFAULT_ANCHOR = { x: 0.5, y: 0.5 };

function quadrant(
  index: number,
  tissueRatio: number,
  overrides: Partial<AcquisitionQuadrantOptics> = {},
): AcquisitionQuadrantOptics {
  return {
    sampledPixels: 100,
    tissuePixels: Math.round(tissueRatio * 100),
    tissueRatio,
    meanRed: 180,
    meanGreen: 85,
    clippedRatio: 0,
    underexposedRatio: 0,
    centroid: tissueRatio > 0 ? CENTROIDS[index] : null,
    ...overrides,
  };
}

function optics(left = 0.88, right = 0.78): AcquisitionOptics {
  return { quadrants: [quadrant(0, left), quadrant(1, right), quadrant(2, 0), quadrant(3, 0)] };
}

function observe(
  reasoner: AcquisitionReasoner,
  evidence: AcquisitionOptics,
  timestamp: number,
  overrides: Partial<AcquisitionSnapshot> = {},
): AcquisitionProbe | undefined {
  return reasoner.observe({
    regime: 1, timestamp, optics: evidence, anchor: DEFAULT_ANCHOR,
    maskedByCamera: false, moving: false, verified: false, ...overrides,
  });
}

function observeThrough(
  reasoner: AcquisitionReasoner,
  evidence: AcquisitionOptics,
  start: number,
  end: number,
  overrides: Partial<AcquisitionSnapshot> = {},
): AcquisitionProbe | undefined {
  let proposal: AcquisitionProbe | undefined;
  for (let timestamp = start; timestamp <= end; timestamp += 100) {
    proposal = observe(reasoner, evidence, timestamp, overrides);
  }
  return proposal;
}

function firstProbe(reasoner: AcquisitionReasoner, evidence = optics()): AcquisitionProbe {
  const probe = observeThrough(reasoner, evidence, 1000, 1400);
  expect(probe?.region).toBe(0);
  if (!probe) throw new Error('Expected an acquisition probe');
  return probe;
}

describe('AcquisitionReasoner', () => {
  it('only turns a fresh, supported, off-anchor Gemma region into a DSP probe', () => {
    const snapshot: AcquisitionSnapshot = {
      regime: 1, timestamp: 1400, optics: optics(), anchor: DEFAULT_ANCHOR,
      maskedByCamera: false, moving: false, verified: false,
    };

    expect(createBioMindAcquisitionProbe(snapshot, 1, 1300)).toEqual({
      regime: 1, timestamp: 1400, region: 1, centroid: CENTROIDS[1],
    });
    expect(createBioMindAcquisitionProbe({ ...snapshot, verified: true }, 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe({ ...snapshot, moving: true }, 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe({ ...snapshot, maskedByCamera: true }, 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe({ ...snapshot, timestamp: 20_000 }, 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe({ ...snapshot, timestamp: 1000 }, 1, 4000)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot, 3, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot, 4, 1300)).toBeNull();
  });

  it('proposes the strongest stable off-center region after observing its support', () => {
    const reasoner = new AcquisitionReasoner();
    const stable = optics(0.79, 0.97);
    const disturbance: AcquisitionOptics = {
      quadrants: [stable.quadrants[0], quadrant(1, 0.97, { meanRed: 95, meanGreen: 40 }),
        stable.quadrants[2], stable.quadrants[3]],
    };
    expect(observeThrough(reasoner, stable, 1000, 1300)).toBeUndefined();
    expect(observe(reasoner, disturbance, 1400)).toEqual({
      regime: 1, timestamp: 1400, region: 0, centroid: CENTROIDS[0],
    });
    expect(observeThrough(new AcquisitionReasoner(), stable, 1000, 1400)?.region).toBe(1);
    expect(observeThrough(new AcquisitionReasoner(), stable, 1000, 1400, { anchor: CENTROIDS[1] })).toBeUndefined();
  });

  it('waits through exposure settling, motion, and gaps before using support again', () => {
    const reasoner = new AcquisitionReasoner();
    const evidence = optics();
    expect(observeThrough(reasoner, evidence, 1000, 1300)).toBeUndefined();
    expect(observe(reasoner, evidence, 1400, { maskedByCamera: true })).toBeUndefined();
    expect(observe(reasoner, evidence, 1500)).toBeUndefined();
    expect(observe(reasoner, evidence, 1600, { moving: true })).toBeUndefined();
    expect(observeThrough(reasoner, evidence, 1700, 1800)).toBeUndefined();
    expect(observe(reasoner, evidence, 1900)?.region).toBe(0);
    expect(observe(reasoner, evidence, 2500)).toBeUndefined();
    expect(observe(reasoner, evidence, 2600)).toBeUndefined();
    expect(observe(reasoner, evidence, 2700)?.region).toBe(0);
    expect(observe(reasoner, evidence, 2800, { interruptedAt: 2750 })).toBeUndefined();
    expect(observeThrough(reasoner, evidence, 2900, 3000)?.region).toBe(0);
  });

  it('leaves unusable or already verified evidence to the normal tracker', () => {
    const evidence: AcquisitionOptics = {
      quadrants: [
        quadrant(0, 0.88, { clippedRatio: 0.40 }),
        quadrant(1, 0.88, { underexposedRatio: 0.65 }),
        quadrant(2, 0.06),
        quadrant(3, 0.88, { centroid: null }),
      ],
    };
    expect(observeThrough(new AcquisitionReasoner(), evidence, 1000, 1600)).toBeUndefined();
    expect(observeThrough(new AcquisitionReasoner(), optics(), 1000, 1600, { verified: true })).toBeUndefined();
  });

  it('prefers a region that produced verified pulse only when the probe was applied and the outcome matches', () => {
    const preferenceAfterOutcome = (confirm: boolean, verifiedRegion: number) => {
      const reasoner = new AcquisitionReasoner();
      const probe = firstProbe(reasoner);
      if (confirm) reasoner.confirm(probe);
      observe(reasoner, optics(), 1500, { anchor: CENTROIDS[0], verified: true, verifiedRegion });
      return {
        region: observe(reasoner, optics(0.82, 0.88), 1600)?.region,
        update: reasoner.takePriorUpdate(),
      };
    };

    expect(preferenceAfterOutcome(true, 0)).toEqual({ region: 0, update: [0, 0, 1, 0] });
    expect(preferenceAfterOutcome(false, 0)).toEqual({ region: 1, update: undefined });
    expect(preferenceAfterOutcome(true, 1)).toEqual({ region: 1, update: undefined });
  });

  it('discounts timeouts only when the applied probe had comparable evidence', () => {
    const preferenceAfterTimeout = (confirm: boolean, motion: boolean) => {
      const reasoner = new AcquisitionReasoner();
      const evidence = optics();
      const probe = firstProbe(reasoner, evidence);
      if (confirm) reasoner.confirm(probe);
      observeThrough(reasoner, evidence, 1500, 2200, { anchor: CENTROIDS[0] });
      observe(reasoner, evidence, 2300, { anchor: CENTROIDS[0], moving: motion });
      observeThrough(reasoner, evidence, 2400, 5000, { anchor: CENTROIDS[0] });
      return {
        region: observe(reasoner, evidence, 5100)?.region,
        update: reasoner.takePriorUpdate(),
      };
    };

    expect(preferenceAfterTimeout(true, false)).toEqual({ region: 1, update: [0, 0, 0, 1] });
    expect(preferenceAfterTimeout(false, false)).toEqual({ region: 0, update: undefined });
    expect(preferenceAfterTimeout(true, true)).toEqual({ region: 0, update: undefined });
  });

  it('caps applied probes and starts fresh when the camera regime changes', () => {
    const reasoner = new AcquisitionReasoner();
    const evidence = optics(0.98, 0);
    let probe = firstProbe(reasoner, evidence);
    observe(reasoner, evidence, 1500);
    reasoner.confirm(probe);
    const fresh = observe(reasoner, evidence, 1600);
    expect(fresh?.region).toBe(0);
    if (!fresh) throw new Error('Expected the stale confirmation to be ignored');
    probe = fresh;

    for (let applied = 0; applied < 3; applied++) {
      reasoner.confirm(probe);
      observe(reasoner, evidence, probe.timestamp + 100, {
        anchor: CENTROIDS[0], verified: true, verifiedRegion: 0,
      });
      const next = observe(reasoner, evidence, probe.timestamp + 200);
      if (applied === 2) {
        expect(next).toBeUndefined();
      } else {
        expect(next?.region).toBe(0);
        if (!next) throw new Error('Expected a probe below the session limit');
        probe = next;
      }
    }

    expect(observeThrough(reasoner, evidence, 2400, 2700, { regime: 2 })).toBeUndefined();
    expect(observe(reasoner, evidence, 2800, { regime: 2 })).toMatchObject({ regime: 2, region: 0 });
  });
});
