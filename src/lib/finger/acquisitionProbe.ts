import type { AcquisitionOptics, AcquisitionQuadrantOptics } from './acquisitionOptics';
import { BIOMIND_DIRECTIVE_TTL_MS } from '../biomind/bioMindDirective';

interface SensorPoint {
  x: number;
  y: number;
}

export interface AcquisitionSnapshot {
  regime: number;
  timestamp: number;
  optics: AcquisitionOptics;
  anchor: SensorPoint;
  maskedByCamera: boolean;
  moving: boolean;
  interruptedAt?: number;
  verified: boolean;
  /** Quadrant of the centroid associated with the ROI verified by the DSP. */
  verifiedRegion?: number;
}

export interface AcquisitionProbe {
  regime: number;
  timestamp: number;
  region: number;
  centroid: SensorPoint;
}

export const ACQUISITION_SAMPLE_MS = 100;
export const ACQUISITION_PROBE_TTL_MS = 250;
const ACQUISITION_CLOCK_SKEW_MS = 2000;
const MIN_ANCHOR_DISTANCE = 0.09;

export function acquisitionQuadrant(point: SensorPoint): number {
  return (point.y >= 0.5 ? 2 : 0) + (point.x >= 0.5 ? 1 : 0);
}

/** Optical support, independent of the downstream physiological acceptance gates. */
export function hasAcquisitionSupport(region: AcquisitionQuadrantOptics): boolean {
  return region.centroid !== null && region.tissuePixels >= 12 &&
    region.tissueRatio >= 0.12 && region.clippedRatio < 0.24 && region.underexposedRatio < 0.50;
}

/** Revalidates a BioMind-selected quadrant against the latest DSP snapshot. */
export function createBioMindAcquisitionProbe(
  snapshot: AcquisitionSnapshot,
  region: number,
  observedAtMs: number,
): AcquisitionProbe | null {
  if (!Number.isInteger(region) || region < 0 || region > 3 ||
      !Number.isFinite(observedAtMs) || !Number.isFinite(snapshot.timestamp) ||
      !Number.isFinite(snapshot.regime) || snapshot.verified || snapshot.maskedByCamera ||
      snapshot.moving) return null;

  const observationAge = snapshot.timestamp - observedAtMs;
  if (observationAge > BIOMIND_DIRECTIVE_TTL_MS || observationAge < -ACQUISITION_CLOCK_SKEW_MS) return null;
  if (acquisitionQuadrant(snapshot.anchor) === region) return null;

  const candidate = snapshot.optics.quadrants[region];
  const point = candidate.centroid;
  if (!point || !hasAcquisitionSupport(candidate) ||
      Math.max(Math.abs(point.x - snapshot.anchor.x), Math.abs(point.y - snapshot.anchor.y)) <
        MIN_ANCHOR_DISTANCE) return null;

  return {
    regime: snapshot.regime,
    timestamp: snapshot.timestamp,
    region,
    centroid: { x: point.x, y: point.y },
  };
}
