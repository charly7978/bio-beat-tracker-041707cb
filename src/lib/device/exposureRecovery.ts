import { CAMERA_EXPOSURE_RECOVERY_DEFAULTS as C, CAPTURE_TIMING_DEFAULTS } from '@/config/signalProcessing';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { isFreshCapture } from './frameClock';
import { contactSessionExpired } from '@/lib/measurement/contactSessionPolicy';
import type { ProcessedSignal } from '@/types/signal';

export interface FingerExposurePhotometry {
  sealRatio: number;
  tissueRed: number;
  clippedRatio: number;
}

/** Cada stream comienza en automático. Medir la permanencia sobre cuadros
 * consecutivos del sensor, incluso los que no generan un render de React. */
export class FingerExposureDwell {
  private lastMs = 0;
  private epoch: number | undefined;
  private sinceMs: number | null = null;
  private candidate: 'lock' | 'uncovered' | 'bright' | 'dark' | null = null;
  private releases = 0;
  locked = false;

  observe(signal: ProcessedSignal, nowMs: number, ready = false): 'lock' | 'resume' | null {
    const { timestamp, diagnostics, contactState, rawRed } = signal;
    if (!Number.isFinite(timestamp) || timestamp <= this.lastMs) return null;
    if (!isFreshCapture(timestamp, nowMs)) {
      this.sinceMs = null;
      return null;
    }
    const gap = timestamp - this.lastMs;
    this.lastMs = timestamp;
    const epoch = diagnostics?.continuity?.epoch;
    if (gap > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs || (!this.locked && this.epoch !== epoch)) {
      this.sinceMs = null;
    }
    this.epoch = epoch;
    const p = diagnostics?.photometry;
    const uncovered = contactState === 'NO_CONTACT' && p && p.sealRatio < VITAL_THRESHOLDS.PRESSURE.COVER_MIN;
    const settled = !signal.motionArtifact && diagnostics?.continuity?.reason !== 'CAMERA_SETTLING';
    const verified = ready || (diagnostics?.cardiacMode?.proven && diagnostics.continuity?.valid);
    const covered = p && validPhotometry(p) && p.sealRatio >= VITAL_THRESHOLDS.PRESSURE.COVER_GOOD;
    const bright = covered && (isClippedFinger(p) || diagnostics?.status === 'SATURATED');
    const dark = covered && diagnostics?.status === 'UNDEREXPOSED';
    // Distinguir ausencia, exceso y falta de luz: sus tiempos no se suman.
    // Una región todavía pulsátil tiene prioridad sobre el recorte periférico.
    let next: typeof this.candidate = null;
    if (uncovered && (this.locked || this.releases)) next = 'uncovered';
    else if (this.locked && settled && !verified) {
      if (bright) next = 'bright';
      else if (dark) next = 'dark';
    } else if (!this.locked && settled && contactState === 'STABLE_CONTACT' &&
        signal.fingerDetected && diagnostics?.continuity?.valid && !diagnostics.continuity.transferActive &&
        typeof rawRed === 'number' && Number.isFinite(rawRed) && rawRed > 0 &&
        (!bright || verified) && !dark && (!this.releases || ready) && this.releases < C.maxLockRecoveries) {
      next = 'lock';
    }
    if (next !== this.candidate) this.sinceMs = null;
    this.candidate = next;
    if (!next) return null;
    this.sinceMs ??= timestamp;
    if (next === 'uncovered') {
      if (!contactSessionExpired(this.sinceMs, timestamp)) return null;
      this.releases = 0;
    } else {
      const dwell = next === 'lock' ? (this.releases ? C.cooldownMs : C.stableLockDwellMs) : C.clippingDwellMs;
      if (timestamp - this.sinceMs < dwell) return null;
      if (next !== 'lock') this.releases++;
    }
    this.sinceMs = null;
    this.candidate = null;
    const wasLocked = this.locked;
    this.locked = next === 'lock';
    return this.locked ? 'lock' : wasLocked ? 'resume' : null;
  }
}

interface ExposureCapabilities {
  exposureCompensation?: { min?: number; max?: number; step?: number };
}

interface ExposureSettings {
  exposureMode?: string;
  exposureCompensation?: number;
}

type RecoveryStatus = 'idle' | 'waiting' | 'adjusting' | 'locked' | 'unsupported' | 'blocked';

function isAutomatic(mode: string | undefined): boolean {
  return mode === 'continuous' || mode === 'single-shot';
}

function isClippedFinger(p: FingerExposurePhotometry): boolean {
  return p.sealRatio >= VITAL_THRESHOLDS.PRESSURE.COVER_GOOD &&
    p.tissueRed >= C.clippedTissueRedMin && p.clippedRatio >= C.clippedFraction;
}

function validPhotometry(p: FingerExposurePhotometry): boolean {
  return Number.isFinite(p.sealRatio) && Number.isFinite(p.tissueRed) && Number.isFinite(p.clippedRatio) &&
    p.sealRatio >= 0 && p.sealRatio <= 1 && p.clippedRatio >= 0 && p.clippedRatio <= 1 &&
    p.tissueRed >= 0 && p.tissueRed <= 255;
}

/**
 * Feedback acotado de compensación EV mientras AE sigue automático.
 * No interpreta pulso ni altera los gates de señal. El recorte fotométrico puede
 * impedir adquirir contacto antes de que optimizeForFinger tenga señal que fijar.
 */
export class FingerExposureRecovery {
  private track: MediaStreamTrack | null = null;
  private generation = 0;
  private pending: Promise<void> | null = null;
  // Keep the hardware queue even when a contact/track is invalidated: an
  // applyConstraints already sent to the driver cannot be cancelled.
  private queue: Promise<void> = Promise.resolve();
  private acquisitionRevision = 0;
  private transitionsPending = 0;
  private finalLockRequested = false;
  private acquisitionRestoring = false;
  private lastObservationMs: number | null = null;
  private clippingSinceMs: number | null = null;
  private uncoveredSinceMs: number | null = null;
  private lastAttemptMs: number | null = null;
  private previousImage: FingerExposurePhotometry | null = null;
  private noProgress = 0;
  private attempts = 0;
  private status: RecoveryStatus = 'idle';
  private reason = 'waiting-for-photometry';

  clear(): void {
    this.generation++;
    this.track = null;
    this.pending = null;
    this.finalLockRequested = false;
    this.acquisitionRestoring = false;
    this.lastObservationMs = null;
    this.clippingSinceMs = null;
    this.uncoveredSinceMs = null;
    this.lastAttemptMs = null;
    this.previousImage = null;
    this.noProgress = 0;
    this.attempts = 0;
    this.status = 'idle';
    this.reason = 'waiting-for-photometry';
  }

  private bind(track: MediaStreamTrack): void {
    if (this.track !== track) {
      this.clear();
      this.track = track;
    }
  }

  getDiagnostics() {
    return { status: this.status, reason: this.reason, attempts: this.attempts };
  }

  getAcquisitionState(): { revision: number; settling: boolean } {
    return { revision: this.acquisitionRevision, settling: this.transitionsPending > 0 };
  }

  private transition(
    track: MediaStreamTrack,
    generation: number,
    operation: (isCurrent: () => boolean, markChange: () => void) => Promise<void>,
  ): Promise<void> {
    const isCurrent = () => this.generation === generation && this.track === track && track.readyState === 'live';
    this.transitionsPending++;
    const next = this.queue.then(async () => {
      if (isCurrent()) {
        let marked = false;
        const markChange = () => {
          if (!marked && isCurrent()) { this.acquisitionRevision++; marked = true; }
        };
        await operation(isCurrent, markChange);
      }
    }).finally(() => { this.transitionsPending--; });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Wait before retiring a track so an earlier driver request cannot race teardown. */
  whenIdle(): Promise<void> { return this.queue; }

  /** Invalidate the old lock immediately, then restore AE/AWB after pending work. */
  resumeAcquisition(
    track: MediaStreamTrack,
    restore: (isCurrent: () => boolean, markChange: () => void) => Promise<void>,
  ): Promise<void> {
    this.bind(track);
    // Reset evidence and retry limits for the next placement, retaining queue.
    this.clear();
    this.track = track;
    this.acquisitionRestoring = true;
    this.status = 'waiting';
    this.reason = 'restoring-automatic-camera';
    return this.transition(track, this.generation, async (isCurrent, markChange) => {
      try { await restore(isCurrent, markChange); }
      finally {
        if (isCurrent()) {
          this.acquisitionRestoring = false;
          this.status = 'idle';
          this.reason = 'waiting-for-photometry';
        }
      }
    });
  }

  /** One lock per placement; every step must check the generation lease. */
  lockForFinger(
    track: MediaStreamTrack,
    lock: (isCurrent: () => boolean, markChange: () => void) => Promise<void>,
  ): Promise<void> {
    this.bind(track);
    if (this.finalLockRequested || track.readyState !== 'live') return Promise.resolve();
    this.finalLockRequested = true;
    return this.transition(track, this.generation, async (isCurrent, markChange) => {
      await lock(isCurrent, markChange);
      if (isCurrent()) {
        this.status = 'locked';
        this.reason = 'stable-contact-lock';
      }
    });
  }

  observe(track: MediaStreamTrack, p: FingerExposurePhotometry, timestampMs: number): Promise<void> {
    this.bind(track);
    if (this.acquisitionRestoring || this.finalLockRequested || track.readyState !== 'live') {
      return Promise.resolve();
    }
    if (this.pending) return this.pending;
    if (!Number.isFinite(timestampMs) || timestampMs <= 0 || !validPhotometry(p)) {
      this.clippingSinceMs = null;
      this.uncoveredSinceMs = null;
      this.reason = 'invalid-photometry';
      return Promise.resolve();
    }
    if (this.lastObservationMs !== null) {
      if (timestampMs === this.lastObservationMs) return Promise.resolve();
      if (timestampMs < this.lastObservationMs || timestampMs - this.lastObservationMs > C.observationGapMs) {
        this.clippingSinceMs = null;
        this.uncoveredSinceMs = null;
      }
      if (timestampMs < this.lastObservationMs) this.lastAttemptMs = null;
    }
    this.lastObservationMs = timestampMs;
    // Recovery can fail before the DSP ever confirms contact. A sustained
    // uncovered lens starts a new placement budget without requiring a lock.
    if (p.sealRatio < VITAL_THRESHOLDS.PRESSURE.COVER_MIN) {
      this.uncoveredSinceMs ??= timestampMs;
      this.clippingSinceMs = null;
      if (timestampMs - this.uncoveredSinceMs >= C.clippingDwellMs && this.status !== 'unsupported') {
        this.attempts = 0;
        this.noProgress = 0;
        this.previousImage = null;
        this.lastAttemptMs = null;
        this.status = 'idle';
        this.reason = 'uncovered-new-placement';
      }
      return Promise.resolve();
    }
    this.uncoveredSinceMs = null;
    if (this.status === 'unsupported' || this.status === 'blocked') return Promise.resolve();
    // El recorte se decide por la FRACCIÓN de píxeles saturados. Exigir además
    // que la media del tejido llegara al nivel de saturación era contradictorio:
    // con 65 % recortado y el resto en ~239 la media queda en ~248 y la
    // recuperación nunca arrancaba (50 s saturado en una sesión real).
    if (!isClippedFinger(p)) {
      this.clippingSinceMs = null;
      this.previousImage = null;
      this.noProgress = 0;
      this.status = 'idle';
      this.reason = 'no-sustained-finger-clipping';
      return Promise.resolve();
    }
    this.clippingSinceMs ??= timestampMs;
    this.status = 'waiting';
    this.reason = 'sustained-clipping-dwell';
    if (timestampMs - this.clippingSinceMs < C.clippingDwellMs ||
      (this.lastAttemptMs !== null && timestampMs - this.lastAttemptMs < C.cooldownMs)) return Promise.resolve();
    if (this.attempts >= C.maxAttempts) {
      this.status = 'blocked'; this.reason = 'attempt-limit'; return Promise.resolve();
    }
    if (this.previousImage) {
      const improved = this.previousImage.tissueRed - p.tissueRed >= C.minImageLevelProgress ||
        this.previousImage.clippedRatio - p.clippedRatio >= C.minClippedFractionProgress;
      this.noProgress = improved ? 0 : this.noProgress + 1;
      if (this.noProgress >= C.maxNoProgressAttempts) {
        this.status = 'blocked'; this.reason = 'no-image-progress'; return Promise.resolve();
      }
    }
    const generation = this.generation;
    const operation = this.transition(track, generation, async (_isCurrent, markChange) => {
      await this.apply(track, p, timestampMs, generation, markChange);
    }).finally(() => {
      if (this.pending === operation) this.pending = null;
    });
    this.pending = operation;
    return operation;
  }

  private async apply(track: MediaStreamTrack, image: FingerExposurePhotometry, timestampMs: number, generation: number, markChange: () => void): Promise<void> {
    try {
      const caps = (track.getCapabilities?.() ?? {}) as ExposureCapabilities;
      const before = (track.getSettings?.() ?? {}) as ExposureSettings;
      const range = caps.exposureCompensation;
      const current = before.exposureCompensation;
      if (!isAutomatic(before.exposureMode) || !range || !Number.isFinite(range.min) ||
        !Number.isFinite(range.max) || !Number.isFinite(current) || range.max! <= range.min!) {
        this.status = 'unsupported'; this.reason = 'automatic-ev-unavailable'; return;
      }
      const step = typeof range.step === 'number' && Number.isFinite(range.step) && range.step > 0 ? range.step : 0;
      let target = Math.max(range.min!, Math.min(range.max!, current! - C.stepEv));
      if (step > 0) target = range.min! + Math.floor((target - range.min!) / step + 1e-6) * step;
      if (target >= current! - 1e-6) {
        this.status = 'blocked'; this.reason = 'ev-lower-bound'; return;
      }
      this.status = 'adjusting'; this.reason = 'reduce-clipped-finger-exposure';
      this.attempts++;
      this.lastAttemptMs = timestampMs;
      this.previousImage = { ...image };
      markChange();
      await track.applyConstraints({ advanced: [{ exposureCompensation: target } as MediaTrackConstraintSet] });
      if (this.generation !== generation || this.track !== track || track.readyState !== 'live') return;
      const after = (track.getSettings?.() ?? {}) as ExposureSettings;
      if (!isAutomatic(after.exposureMode) || !Number.isFinite(after.exposureCompensation) || after.exposureCompensation! >= current! - 1e-6) {
        this.status = 'blocked'; this.reason = 'ev-change-unverified'; return;
      }
      this.status = 'waiting'; this.reason = 'awaiting-image-response';
    } catch {
      if (this.generation === generation && this.track === track) {
        this.status = 'blocked'; this.reason = 'ev-request-rejected';
      }
    }
  }
}
