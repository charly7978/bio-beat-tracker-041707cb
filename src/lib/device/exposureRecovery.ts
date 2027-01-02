import { CAMERA_EXPOSURE_RECOVERY_DEFAULTS as C } from '@/config/signalProcessing';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

export interface FingerExposurePhotometry {
  sealRatio: number;
  tissueRed: number;
  clippedRatio: number;
}

interface ExposureCapabilities {
  exposureCompensation?: { min?: number; max?: number; step?: number };
}

interface ExposureSettings {
  exposureMode?: string;
  exposureCompensation?: number;
}

interface ControlRange { min?: number; max?: number; step?: number }

interface ManualCapabilities {
  iso?: ControlRange;
  exposureTime?: ControlRange;
}

interface ManualSettings {
  exposureMode?: string;
  iso?: number;
  exposureTime?: number;
  frameRate?: number;
}

/** `exposureTime` se expresa en unidades de 100 µs (norma de captura de imagen). */
const EXPOSURE_UNITS_PER_SECOND = 10_000;

/**
 * Mayor valor alcanzable hacia `wanted`, sobre la grilla del control y sin pasar
 * `cap`. Devuelve `undefined` si no hay un valor mayor que el actual.
 */
function raisedValue(current: unknown, wanted: number, range: ControlRange | undefined, cap: number): number | undefined {
  if (!range || typeof current !== 'number' || !Number.isFinite(current) || current <= 0) return undefined;
  const min = typeof range.min === 'number' && Number.isFinite(range.min) ? range.min : current;
  const max = typeof range.max === 'number' && Number.isFinite(range.max) ? range.max : current;
  const top = Math.min(max, cap);
  if (!Number.isFinite(wanted) || !(top > current)) return undefined;
  let target = Math.min(top, wanted);
  const step = typeof range.step === 'number' && Number.isFinite(range.step) && range.step > 0 ? range.step : 0;
  if (step > 0) target = min + Math.floor((target - min) / step + 1e-6) * step;
  return target > current + 1e-6 ? target : undefined;
}

type RecoveryStatus = 'idle' | 'waiting' | 'adjusting' | 'locked' | 'unsupported' | 'blocked';

function isAutomatic(mode: string | undefined): boolean {
  return mode === 'continuous' || mode === 'single-shot';
}

function validPhotometry(p: FingerExposurePhotometry): boolean {
  return [p.sealRatio, p.tissueRed, p.clippedRatio].every(Number.isFinite) &&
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
  // Ajuste tras fijar: solo corre con la cámara ya fijada para este dedo.
  private lockSettled = false;
  private trimBlocked = false;
  private trimSteps = 0;
  private trimLastObservationMs: number | null = null;
  private darkSinceMs: number | null = null;
  private trimPreviousRed: number | null = null;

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
    this.lockSettled = false;
    this.trimBlocked = false;
    this.trimSteps = 0;
    this.trimLastObservationMs = null;
    this.darkSinceMs = null;
    this.trimPreviousRed = null;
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
        this.reason = 'finger-lock';
        this.lockSettled = true;
      }
    });
  }

  /**
   * AJUSTE TRAS FIJAR. Fijar puede dejar la imagen más oscura que la escena
   * automática (medido: rojo del tejido por debajo de `darkTissueRed` en 14 de
   * 59 sesiones, con 15 % del tiempo de contacto sin pulso). Con la cámara ya
   * en manual nada más lo corrige, así que se sube la exposición por pasos:
   *
   *  - Solo con la cámara fijada, la lente cubierta, la imagen oscura y NINGÚN
   *    pulso saliendo, todo sostenido `trimDwellMs`. Con pulso no se toca nada.
   *  - El paso se calcula hacia `targetTissueRed` con la curva de respuesta
   *    supuesta y se acota para que, aun si el sensor respondiera linealmente
   *    (el caso que más sube), el rojo previsto no pase `trimCeilingRed`: un
   *    paso nunca puede quemar la imagen.
   *  - Primero sensibilidad (no alarga el cuadro); si no hay margen, tiempo de
   *    exposición sin pasar la duración de un cuadro (no baja la cadencia).
   *  - Cada paso se confirma leyendo lo que la cámara aceptó y, antes del paso
   *    siguiente, midiendo que la imagen subió. Sin respuesta, no se insiste.
   *  - Como máximo `maxTrimSteps` por colocación, separados por una espera
   *    completa. Cada paso avisa el cambio de cámara: la señal se corta ahí.
   */
  trimLocked(track: MediaStreamTrack, p: FingerExposurePhotometry, timestampMs: number, pulsatile: boolean): Promise<void> {
    if (this.track !== track || !this.lockSettled || this.trimBlocked || track.readyState !== 'live') {
      return Promise.resolve();
    }
    if (this.pending) return this.pending;
    if (!Number.isFinite(timestampMs) || timestampMs <= 0 || !validPhotometry(p)) {
      this.darkSinceMs = null;
      return Promise.resolve();
    }
    if (this.trimLastObservationMs !== null) {
      if (timestampMs === this.trimLastObservationMs) return Promise.resolve();
      if (timestampMs < this.trimLastObservationMs || timestampMs - this.trimLastObservationMs > C.observationGapMs) {
        this.darkSinceMs = null;
      }
    }
    this.trimLastObservationMs = timestampMs;
    const dark = !pulsatile && p.sealRatio >= VITAL_THRESHOLDS.PRESSURE.COVER_GOOD &&
      p.tissueRed > 0 && p.tissueRed < C.darkTissueRed;
    if (!dark) {
      this.darkSinceMs = null;
      return Promise.resolve();
    }
    this.darkSinceMs ??= timestampMs;
    if (timestampMs - this.darkSinceMs < C.trimDwellMs) return Promise.resolve();
    if (this.trimSteps >= C.maxTrimSteps) {
      this.trimBlocked = true; this.reason = 'trim-step-limit'; return Promise.resolve();
    }
    if (this.trimPreviousRed !== null && p.tissueRed - this.trimPreviousRed < C.minImageLevelProgress) {
      this.trimBlocked = true; this.reason = 'trim-no-image-progress'; return Promise.resolve();
    }
    // El paso siguiente exige otra espera completa, contada después de este.
    this.darkSinceMs = null;
    const generation = this.generation;
    const operation = this.transition(track, generation, async (_isCurrent, markChange) => {
      await this.applyTrim(track, p.tissueRed, generation, markChange);
    }).finally(() => {
      if (this.pending === operation) this.pending = null;
    });
    this.pending = operation;
    return operation;
  }

  private async applyTrim(track: MediaStreamTrack, tissueRed: number, generation: number, markChange: () => void): Promise<void> {
    const current = () => this.generation === generation && this.track === track && track.readyState === 'live';
    try {
      const caps = (track.getCapabilities?.() ?? {}) as ManualCapabilities;
      const before = (track.getSettings?.() ?? {}) as ManualSettings;
      if (before.exposureMode !== 'manual') {
        this.trimBlocked = true; this.reason = 'trim-needs-manual-exposure'; return;
      }
      // tissueRed < darkTissueRed < targetTissueRed < trimCeilingRed: el factor siempre es > 1.
      const factor = Math.min(
        C.maxTrimFactor,
        C.trimCeilingRed / tissueRed,
        Math.pow(C.targetTissueRed / tissueRed, C.responseGamma),
      );
      const frameCap = typeof before.frameRate === 'number' && Number.isFinite(before.frameRate) && before.frameRate > 0
        ? EXPOSURE_UNITS_PER_SECOND / before.frameRate
        : Infinity;
      const iso = raisedValue(before.iso, (before.iso ?? 0) * factor, caps.iso, Infinity);
      const exposureTime = iso === undefined
        ? raisedValue(before.exposureTime, (before.exposureTime ?? 0) * factor, caps.exposureTime, frameCap)
        : undefined;
      const key = iso !== undefined ? 'iso' : exposureTime !== undefined ? 'exposureTime' : null;
      const target = iso ?? exposureTime;
      if (key === null || target === undefined) {
        this.trimBlocked = true; this.reason = 'trim-upper-bound'; return;
      }
      this.trimSteps++;
      this.trimPreviousRed = tissueRed;
      this.reason = 'raise-dark-finger-exposure';
      markChange();
      await track.applyConstraints({ advanced: [{ [key]: target } as MediaTrackConstraintSet] });
      if (!current()) return;
      const after = (track.getSettings?.() ?? {}) as ManualSettings;
      const applied = after[key];
      if (after.exposureMode !== 'manual' || typeof applied !== 'number' || !Number.isFinite(applied) ||
        Math.abs(applied - target) > Math.max(1e-6, Math.abs(target) * 1e-6)) {
        this.trimBlocked = true; this.reason = 'trim-change-unverified'; return;
      }
      this.reason = 'trim-awaiting-image-response';
    } catch {
      if (current()) { this.trimBlocked = true; this.reason = 'trim-request-rejected'; }
    }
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
    const clippedFinger = p.sealRatio >= VITAL_THRESHOLDS.PRESSURE.COVER_GOOD &&
      p.tissueRed >= C.clippedTissueRedMin && p.clippedRatio >= C.clippedFraction;
    if (!clippedFinger) {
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
