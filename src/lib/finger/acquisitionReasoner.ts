import type { AcquisitionTrialOutcome } from './acquisitionLabEvents';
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

const MIN_OBSERVATION_MS = 380;
export const ACQUISITION_PROBE_WINDOW_MS = 3200;
const MIN_TRACK_MS = 180;
const MIN_ADVANTAGE = 0.09;
const MIN_ANCHOR_DISTANCE = 0.09;
const MAX_PROBES = 3;
const ACQUISITION_CLOCK_SKEW_MS = 2000;

export type AcquisitionPrior = readonly [number, number, number, number];

export const ACQUISITION_SAMPLE_MS = 100;
export const ACQUISITION_PROBE_TTL_MS = 250;

export function acquisitionQuadrant(point: SensorPoint): number {
  return (point.y >= 0.5 ? 2 : 0) + (point.x >= 0.5 ? 1 : 0);
}

/** Optical support, independent of the downstream physiological acceptance gates. */
export function hasAcquisitionSupport(region: AcquisitionQuadrantOptics): boolean {
  return region.centroid !== null && region.tissuePixels >= 12 &&
    region.tissueRatio >= 0.12 && region.clippedRatio < 0.24 && region.underexposedRatio < 0.50;
}

/** Revalidates a model-selected quadrant against the latest DSP snapshot. */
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

interface RegionBelief {
  centroid: SensorPoint | null;
  supportedSince: number;
  previousRed: number;
  previousGreen: number;
  previousTimestamp: number;
  disturbance: number;
  support: number;
  successes: number;
  inconclusive: number;
}

function createRegionBelief(): RegionBelief {
  return {
    centroid: null, supportedSince: 0, previousRed: 0, previousGreen: 0,
    previousTimestamp: 0, disturbance: 0, support: 0, successes: 0, inconclusive: 0,
  };
}

/**
 * An acquisition model with an optical prior and session-local posterior for
 * each intervention. Region selection maximizes expected usable support
 * relative to letting the existing tracker keep searching. Only the DSP can
 * verify pulse. A timeout becomes evidence against repeating a probe solely
 * while its optical conditions remain comparable.
 */
export class AcquisitionReasoner {
  private regime: number | undefined;
  private readonly beliefs = Array.from({ length: 4 }, createRegionBelief);
  private firstObservation = 0;
  private lastObservation = 0;
  private applied: {
    probe: AcquisitionProbe;
    expiresAt: number;
    comparable: boolean;
    calibrationBin: number;
  } | null = null;
  private readonly prior = [0, 0, 0, 0];
  private priorChanged = false;
  private probes = 0;
  private outcome: AcquisitionTrialOutcome | undefined;

  setPrior(prior: AcquisitionPrior): void {
    for (let index = 0; index < this.prior.length; index++) {
      const value = prior[index];
      this.prior[index] = Number.isFinite(value) ? Math.max(0, Math.min(6, value)) : 0;
    }
  }

  takeTrialOutcome(): AcquisitionTrialOutcome | undefined {
    const result = this.outcome;
    this.outcome = undefined;
    return result;
  }

  takePriorUpdate(): AcquisitionPrior | undefined {
    if (!this.priorChanged) return;
    this.priorChanged = false;
    return [this.prior[0], this.prior[1], this.prior[2], this.prior[3]];
  }

  observe(observation: AcquisitionSnapshot): AcquisitionProbe | undefined {
    if (this.regime !== observation.regime) this.reset(observation.regime);
    if (observation.timestamp <= this.lastObservation) return;
    const gap = observation.timestamp - this.lastObservation;
    this.lastObservation = observation.timestamp;
    if (!this.firstObservation) this.firstObservation = observation.timestamp;

    if (observation.maskedByCamera || observation.moving || gap > 450 ||
        (observation.interruptedAt ?? 0) > this.lastObservation - gap) {
      for (const belief of this.beliefs) {
        belief.supportedSince = 0;
        belief.previousTimestamp = 0;
      }
      if (this.applied) this.applied.comparable = false;
      if (observation.maskedByCamera || observation.moving) return;
    }

    for (const [index, region] of observation.optics.quadrants.entries()) {
      this.updateBelief(this.beliefs[index], region, observation.timestamp);
    }
    if (this.applied) this.resolveProbe(observation);
    if (observation.verified || this.applied || this.probes >= MAX_PROBES ||
        observation.timestamp - this.firstObservation < MIN_OBSERVATION_MS) return;

    const anchorQuadrant = acquisitionQuadrant(observation.anchor);
    const current = this.getUtility(this.beliefs[anchorQuadrant]);
    let best: AcquisitionProbe | undefined;
    let bestUtility = current + MIN_ADVANTAGE;
    for (const [region, belief] of this.beliefs.entries()) {
      const point = belief.centroid;
      if (!point || !belief.supportedSince || region === anchorQuadrant ||
          observation.timestamp - belief.supportedSince < MIN_TRACK_MS ||
          Math.max(Math.abs(point.x - observation.anchor.x), Math.abs(point.y - observation.anchor.y)) <
            MIN_ANCHOR_DISTANCE) continue;

      const utility = this.getUtility(belief);
      if (utility <= bestUtility) continue;
      bestUtility = utility;
      best = { regime: observation.regime, timestamp: observation.timestamp, region, centroid: point };
    }
    return best;
  }

  confirm(probe: AcquisitionProbe): void {
    if (this.regime !== probe.regime || this.applied || probe.timestamp !== this.lastObservation) return;
    this.probes++;
    this.applied = {
      probe,
      expiresAt: probe.timestamp + ACQUISITION_PROBE_WINDOW_MS,
      comparable: true,
      calibrationBin: this.beliefs[probe.region].support >= 0.55 ? 2 : 0,
    };
  }

  private updateBelief(belief: RegionBelief, region: AcquisitionQuadrantOptics, timestamp: number): void {
    if (!hasAcquisitionSupport(region) || !region.centroid) {
      belief.centroid = null;
      belief.supportedSince = 0;
      belief.previousTimestamp = 0;
      belief.support = 0;
      return;
    }
    const previous = belief.centroid;
    const dt = timestamp - belief.previousTimestamp;
    if (previous && belief.previousTimestamp && dt <= 450) {
      const redStep = Math.abs(region.meanRed - belief.previousRed) / Math.max(1, belief.previousRed);
      const greenStep = Math.abs(region.meanGreen - belief.previousGreen) / Math.max(1, belief.previousGreen);
      const shift = Math.hypot(region.centroid.x - previous.x, region.centroid.y - previous.y);
      // Shared brightness steps and centroid jumps suggest changing coupling,
      // rather than making a highly variable region look more promising.
      const disturbance = Math.min(1, Math.min(redStep, greenStep) * 5 + shift * 7);
      belief.disturbance = 0.65 * belief.disturbance + 0.35 * disturbance;
      if (disturbance > 0.55) belief.supportedSince = timestamp;
    } else {
      belief.disturbance = 0;
    }
    belief.previousRed = region.meanRed;
    belief.previousGreen = region.meanGreen;
    belief.previousTimestamp = timestamp;
    belief.centroid = region.centroid;
    belief.supportedSince ||= timestamp;
    belief.support = region.tissueRatio * (1 - region.clippedRatio) * (1 - region.underexposedRatio);
  }

  private getUtility(belief: RegionBelief): number {
    // Beta(2, 1) prior for a supported view. This is the posterior of a
    // trial being useful, not a probability that a pulse is present.
    const bin = belief.support >= 0.55 ? 2 : 0;
    const good = 2 + belief.successes + this.prior[bin] * 0.35;
    const missed = 1 + belief.inconclusive + this.prior[bin + 1] * 0.35;
    return belief.support * (1 - belief.disturbance) * good / (good + missed);
  }

  private resolveProbe(observation: AcquisitionSnapshot): void {
    const active = this.applied;
    if (!active) return;
    const belief = this.beliefs[active.probe.region];
    const point = belief.centroid;
    if (!point || !belief.supportedSince || belief.disturbance > 0.35 ||
        Math.hypot(point.x - active.probe.centroid.x, point.y - active.probe.centroid.y) > 0.11 ||
        acquisitionQuadrant(observation.anchor) !== active.probe.region) {
      active.comparable = false;
    }

    if (observation.verified) {
      const matched = active.comparable && observation.verifiedRegion === active.probe.region;
      if (matched) {
        belief.successes++;
        this.recordOutcome(active.calibrationBin);
      }
      this.outcome = { probe: active.probe, verdict: matched ? 'verified' : 'inconclusive' };
      this.applied = null;
    } else if (observation.timestamp >= active.expiresAt) {
      // Counts as a failed acquisition action, never as evidence about a person.
      if (active.comparable) {
        belief.inconclusive++;
        this.recordOutcome(active.calibrationBin + 1);
      }
      this.outcome = { probe: active.probe, verdict: active.comparable ? 'not_recovered' : 'inconclusive' };
      this.applied = null;
    }
  }

  private recordOutcome(index: number): void {
    const adjacent = index ^ 1;
    this.prior[index] = Math.min(6, this.prior[index] * 0.90 + 1);
    this.prior[adjacent] *= 0.90;
    this.priorChanged = true;
  }

  private reset(regime: number): void {
    if (this.applied) this.outcome = { probe: this.applied.probe, verdict: 'inconclusive' };
    this.regime = regime;
    for (const belief of this.beliefs) Object.assign(belief, createRegionBelief());
    this.firstObservation = 0;
    this.lastObservation = 0;
    this.applied = null;
    this.probes = 0;
  }
}
