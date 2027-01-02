import type { AcquisitionQuadrantOptics } from './acquisitionOptics';
import type { AcquisitionProbe, AcquisitionSnapshot } from './acquisitionReasoner';

export const ACQUISITION_TRACE_FORMAT = 'bio-beat-acquisition@1' as const;
export const ACQUISITION_TRACE_MAX_EVENTS = 2048;

export type AcquisitionTraceVariant = 'baseline' | 'assisted';
export type AcquisitionTraceEnd = 'completed' | 'stopped' | 'camera_error' | 'timeout' | 'interrupted';
export type AcquisitionTraceOutcome = 'verified' | 'not_recovered' | 'inconclusive';

interface EventIdentity {
  readonly atMs: number;
  readonly requestId: number;
}

export type AcquisitionTraceEvent = EventIdentity & (
  | { readonly type: 'observation'; readonly snapshot: AcquisitionSnapshot }
  | { readonly type: 'proposal'; readonly probe: AcquisitionProbe }
  | { readonly type: 'application'; readonly probe: AcquisitionProbe; readonly applied: boolean }
  | { readonly type: 'outcome'; readonly probe: AcquisitionProbe; readonly outcome: AcquisitionTraceOutcome;
      readonly rollback?: 'restored' | 'skipped' }
);

export interface AcquisitionTraceFrames {
  acked: number;
  timed: number;
  firstAckMs?: number;
  lastAckMs?: number;
  maxCaptureGapMs?: number;
  gapsOver100Ms: number;
}

/** One attempt. All times, including the timestamps inside snapshots and probes, are relative to its start. */
export interface AcquisitionTrace {
  readonly format: typeof ACQUISITION_TRACE_FORMAT;
  readonly variant: AcquisitionTraceVariant;
  readonly endReason: AcquisitionTraceEnd;
  readonly durationMs: number;
  readonly cameraReadyMs?: number;
  /** Populated only by a confirmed signal from the live router. */
  readonly firstSignal?: Readonly<{ atMs: number; epoch?: number }>;
  /** This recorder has no synchronized external reference. */
  readonly referenceAvailable: false;
  readonly frames: Readonly<AcquisitionTraceFrames>;
  readonly events: readonly AcquisitionTraceEvent[];
  readonly droppedEvents: number;
}

interface RequestLineage {
  snapshot: AcquisitionSnapshot;
  probe?: AcquisitionProbe;
  applied?: boolean;
  resolved?: boolean;
}

interface Attempt {
  variant: AcquisitionTraceVariant;
  startedAt: number;
  lastAtMs: number;
  cameraReadyMs?: number;
  firstSignal?: AcquisitionTrace['firstSignal'];
  lastFrameId: number;
  lastCaptureMs?: number;
  frames: AcquisitionTraceFrames;
  lastRequestId: number;
  lastSampleMs: number;
  requests: Map<number, RequestLineage>;
  events: AcquisitionTraceEvent[];
  droppedEvents: number;
}

function index(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function unit(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function copyPoint(point: AcquisitionProbe['centroid']): AcquisitionProbe['centroid'] | null {
  return point && unit(point.x) && unit(point.y) ? Object.freeze({ x: point.x, y: point.y }) : null;
}

function copyQuadrant(value: AcquisitionQuadrantOptics): AcquisitionQuadrantOptics | null {
  const { sampledPixels, tissuePixels, tissueRatio, meanRed, meanGreen, clippedRatio, underexposedRatio } = value;
  if (
    !index(sampledPixels) || !index(tissuePixels) || tissuePixels > sampledPixels ||
    !unit(tissueRatio) || !unit(meanRed / 255) || !unit(meanGreen / 255) ||
    !unit(clippedRatio) || !unit(underexposedRatio)
  ) return null;
  const centroid = value.centroid === null ? null : copyPoint(value.centroid);
  if (value.centroid !== null && !centroid) return null;
  return Object.freeze({
    sampledPixels, tissuePixels, tissueRatio, meanRed, meanGreen, clippedRatio, underexposedRatio, centroid,
  });
}

function copySnapshot(value: AcquisitionSnapshot, startedAt: number): AcquisitionSnapshot | null {
  const { regime, timestamp, optics, maskedByCamera, moving, interruptedAt, verified, verifiedRegion } = value;
  const anchor = copyPoint(value.anchor);
  if (
    !anchor || !index(regime) || optics.quadrants.length !== 4 ||
    typeof maskedByCamera !== 'boolean' || typeof moving !== 'boolean' || typeof verified !== 'boolean' ||
    (verifiedRegion !== undefined && (!index(verifiedRegion) || verifiedRegion > 3))
  ) return null;
  const upperLeft = copyQuadrant(optics.quadrants[0]);
  const upperRight = copyQuadrant(optics.quadrants[1]);
  const lowerLeft = copyQuadrant(optics.quadrants[2]);
  const lowerRight = copyQuadrant(optics.quadrants[3]);
  if (!upperLeft || !upperRight || !lowerLeft || !lowerRight) return null;
  const quadrants = Object.freeze([upperLeft, upperRight, lowerLeft, lowerRight] as const);
  return Object.freeze({
    regime, timestamp: timestamp - startedAt, optics: Object.freeze({ quadrants }), anchor, maskedByCamera, moving, verified,
    ...(interruptedAt !== undefined && Number.isFinite(interruptedAt) && interruptedAt > 0 &&
      interruptedAt >= startedAt && interruptedAt <= timestamp ? { interruptedAt: interruptedAt - startedAt } : {}),
    ...(verifiedRegion === undefined ? {} : { verifiedRegion }),
  });
}

function matchingProbe(a: AcquisitionProbe, b: AcquisitionProbe, startedAt: number): boolean {
  return a.regime === b.regime && a.region === b.region && a.timestamp === b.timestamp - startedAt &&
    a.centroid.x === b.centroid.x && a.centroid.y === b.centroid.y;
}

/** Opt-in recorder that holds only the active attempt and the latest finished export in RAM. */
export class AcquisitionTraceRecorder {
  private attempt: Attempt | null = null;
  private completed: AcquisitionTrace | null = null;

  get isActive(): boolean { return this.attempt !== null; }
  get completedTrace(): AcquisitionTrace | null { return this.completed; }

  start(variant: AcquisitionTraceVariant, at = performance.now()): void {
    if (this.attempt || !Number.isFinite(at) || at < 0) return;
    this.attempt = {
      variant, startedAt: at, lastAtMs: 0, lastFrameId: -1, lastRequestId: -1, lastSampleMs: -1,
      frames: { acked: 0, timed: 0, gapsOver100Ms: 0 },
      requests: new Map(), events: [], droppedEvents: 0,
    };
  }

  markCameraReady(at = performance.now()): void {
    const attempt = this.attempt;
    if (!attempt || attempt.cameraReadyMs !== undefined) return;
    const atMs = this.advance(attempt, at);
    if (atMs !== null) attempt.cameraReadyMs = atMs;
  }

  markSignalConfirmed(epoch?: number, at = performance.now()): void {
    const attempt = this.attempt;
    if (!attempt || attempt.firstSignal) return;
    const atMs = this.advance(attempt, at);
    if (atMs !== null) {
      attempt.firstSignal = Object.freeze({ atMs, ...(epoch !== undefined && index(epoch) ? { epoch } : {}) });
    }
  }

  recordFrameAck(frameId: number, captureTimestamp?: number, at = performance.now()): void {
    const attempt = this.attempt;
    if (!attempt || !index(frameId) || frameId <= attempt.lastFrameId) return;
    const atMs = this.advance(attempt, at);
    if (atMs === null) return;

    attempt.lastFrameId = frameId;
    const frames = attempt.frames;
    frames.acked++;
    frames.firstAckMs ??= atMs;
    frames.lastAckMs = atMs;
    if (captureTimestamp === undefined || !Number.isFinite(captureTimestamp)) return;
    const captureMs = captureTimestamp - attempt.startedAt;
    if (captureMs < 0 || captureMs > atMs || captureMs <= (attempt.lastCaptureMs ?? -1)) return;
    if (attempt.lastCaptureMs !== undefined) {
      const gapMs = captureMs - attempt.lastCaptureMs;
      frames.maxCaptureGapMs = Math.max(frames.maxCaptureGapMs ?? 0, gapMs);
      if (gapMs > 100) frames.gapsOver100Ms++;
    }
    attempt.lastCaptureMs = captureMs;
    frames.timed++;
  }

  recordObservation(requestId: number, snapshot: AcquisitionSnapshot, at = performance.now()): void {
    const attempt = this.attempt;
    if (!attempt || !index(requestId) || requestId <= attempt.lastRequestId || !Number.isFinite(snapshot.timestamp)) return;
    const sampleMs = snapshot.timestamp - attempt.startedAt;
    if (sampleMs <= attempt.lastSampleMs || sampleMs < 0 || snapshot.timestamp > at) return;
    const copy = copySnapshot(snapshot, attempt.startedAt);
    if (!copy) return;
    const atMs = this.advance(attempt, at);
    if (atMs === null) return;

    attempt.lastSampleMs = sampleMs;
    attempt.lastRequestId = requestId;
    if (this.append(attempt, { type: 'observation', atMs, requestId, snapshot: copy })) {
      attempt.requests.set(requestId, { snapshot: copy });
    }
  }

  recordProbe(requestId: number, probe: AcquisitionProbe, at = performance.now()): void {
    const attempt = this.attempt;
    const request = attempt?.requests.get(requestId);
    if (!attempt || !request || request.probe) return;
    const timestamp = probe.timestamp - attempt.startedAt;
    const centroid = copyPoint(probe.centroid);
    if (
      timestamp !== request.snapshot.timestamp || probe.regime !== request.snapshot.regime ||
      !index(probe.region) || probe.region > 3 || !centroid
    ) return;
    const atMs = this.advance(attempt, at);
    if (atMs === null) return;
    const copy = Object.freeze({ timestamp, regime: probe.regime, region: probe.region, centroid });
    if (this.append(attempt, { type: 'proposal', atMs, requestId, probe: copy })) request.probe = copy;
  }

  recordApplication(requestId: number, probe: AcquisitionProbe, applied: boolean, at = performance.now()): void {
    const attempt = this.attempt;
    const request = attempt?.requests.get(requestId);
    if (
      !attempt || !request?.probe || request.applied !== undefined || typeof applied !== 'boolean' ||
      !matchingProbe(request.probe, probe, attempt.startedAt)
    ) return;
    const atMs = this.advance(attempt, at);
    if (atMs === null) return;
    if (this.append(attempt, { type: 'application', atMs, requestId, probe: request.probe, applied })) {
      request.applied = applied;
    }
  }

  recordOutcome(
    requestId: number,
    probe: AcquisitionProbe,
    outcome: AcquisitionTraceOutcome,
    at = performance.now(),
    rollback?: 'restored' | 'skipped',
  ): void {
    const attempt = this.attempt;
    const request = attempt?.requests.get(requestId);
    if (
      !attempt || !request?.probe || !request.applied || request.resolved ||
      (outcome !== 'verified' && outcome !== 'not_recovered' && outcome !== 'inconclusive') ||
      !matchingProbe(request.probe, probe, attempt.startedAt)
    ) return;
    const atMs = this.advance(attempt, at);
    if (atMs === null) return;
    const restoration = outcome === 'not_recovered' && (rollback === 'restored' || rollback === 'skipped')
      ? { rollback } : {};
    if (this.append(attempt, { type: 'outcome', atMs, requestId, probe: request.probe, outcome, ...restoration })) {
      request.resolved = true;
    }
  }

  finish(endReason: AcquisitionTraceEnd, at = performance.now()): AcquisitionTrace | null {
    const attempt = this.attempt;
    if (!attempt) return null;
    const durationMs = this.advance(attempt, at);
    if (durationMs === null) return null;

    this.attempt = null;
    this.completed = Object.freeze({
      format: ACQUISITION_TRACE_FORMAT,
      variant: attempt.variant,
      endReason,
      durationMs,
      ...(attempt.cameraReadyMs === undefined ? {} : { cameraReadyMs: attempt.cameraReadyMs }),
      ...(attempt.firstSignal ? { firstSignal: attempt.firstSignal } : {}),
      referenceAvailable: false,
      frames: Object.freeze(attempt.frames),
      events: Object.freeze(attempt.events),
      droppedEvents: attempt.droppedEvents,
    });
    return this.completed;
  }

  exportJson(): string | null {
    return this.completed ? JSON.stringify(this.completed) : null;
  }

  clear(): void {
    this.attempt = null;
    this.completed = null;
  }

  private advance(attempt: Attempt, at: number): number | null {
    const atMs = at - attempt.startedAt;
    if (!Number.isFinite(atMs) || atMs < attempt.lastAtMs) return null;
    attempt.lastAtMs = atMs;
    return atMs;
  }

  private append(attempt: Attempt, event: AcquisitionTraceEvent): boolean {
    if (attempt.events.length >= ACQUISITION_TRACE_MAX_EVENTS) {
      attempt.droppedEvents++;
      return false;
    }
    attempt.events.push(Object.freeze(event));
    return true;
  }
}
