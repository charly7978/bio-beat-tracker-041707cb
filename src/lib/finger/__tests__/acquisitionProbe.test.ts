import { describe, expect, it } from 'vitest';
import type { AcquisitionOptics, AcquisitionQuadrantOptics } from '../acquisitionOptics';
import {
  acquisitionQuadrant,
  createBioMindAcquisitionProbe,
  hasAcquisitionSupport,
  type AcquisitionSnapshot,
} from '../acquisitionProbe';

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

function snapshot(overrides: Partial<AcquisitionSnapshot> = {}): AcquisitionSnapshot {
  return {
    regime: 1,
    timestamp: 1400,
    optics: optics(),
    anchor: DEFAULT_ANCHOR,
    maskedByCamera: false,
    moving: false,
    verified: false,
    ...overrides,
  };
}

describe('acquisition quadrant helpers', () => {
  it('maps normalized points to the four camera quadrants', () => {
    expect([0, 1, 2, 3].map(index => acquisitionQuadrant(CENTROIDS[index]))).toEqual([0, 1, 2, 3]);
    expect(acquisitionQuadrant({ x: 0.5, y: 0.5 })).toBe(3);
  });

  it('requires supported tissue within the clipping and exposure limits', () => {
    expect(hasAcquisitionSupport(quadrant(0, 0.8))).toBe(true);
    expect(hasAcquisitionSupport(quadrant(0, 0.11))).toBe(false);
    expect(hasAcquisitionSupport(quadrant(0, 0.8, { tissuePixels: 11 }))).toBe(false);
    expect(hasAcquisitionSupport(quadrant(0, 0.8, { clippedRatio: 0.24 }))).toBe(false);
    expect(hasAcquisitionSupport(quadrant(0, 0.8, { underexposedRatio: 0.50 }))).toBe(false);
    expect(hasAcquisitionSupport(quadrant(0, 0.8, { centroid: null }))).toBe(false);
  });
});

describe('createBioMindAcquisitionProbe', () => {
  it('turns a fresh, supported, off-anchor BioMind region into a DSP probe', () => {
    expect(createBioMindAcquisitionProbe(snapshot(), 1, 1300)).toEqual({
      regime: 1, timestamp: 1400, region: 1, centroid: CENTROIDS[1],
    });
  });

  it('rejects verified, moving, masked, stale, and future-observed proposals', () => {
    expect(createBioMindAcquisitionProbe(snapshot({ verified: true }), 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot({ moving: true }), 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot({ maskedByCamera: true }), 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot({ timestamp: 20_000 }), 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot({ timestamp: 1000 }), 1, 4000)).toBeNull();
  });

  it('rejects the current anchor quadrant, unsupported regions, and invalid indices', () => {
    expect(createBioMindAcquisitionProbe(snapshot(), 3, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot(), 4, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot({ anchor: CENTROIDS[1] }), 1, 1300)).toBeNull();
    expect(createBioMindAcquisitionProbe(snapshot({
      anchor: { x: 0.49, y: 0.49 },
      optics: { quadrants: [quadrant(0, 0.8), quadrant(1, 0.8, {
        centroid: { x: 0.52, y: 0.52 },
      }), quadrant(2, 0), quadrant(3, 0)] },
    }), 1, 1300)).toBeNull();
  });
});
