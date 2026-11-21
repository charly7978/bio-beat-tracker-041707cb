import { VITAL_THRESHOLDS } from '../../config/vitalThresholds';

/**
 * Conserva el estado de adquisición durante un microdeslizamiento del dedo.
 * NO confirma latidos, NO rellena frames y NO permite publicar signos vitales
 * mientras la evidencia instantánea de contacto sea negativa.
 */
export interface FingerContinuityEvidence {
  previouslyConfirmed: boolean;
  msSinceLastOpticalContact: number;
  opticalSeal: number;
  coverageRatio: number;
  clippedRatio: number;
  red: number;
  green: number;
  blue: number;
  openFlash: boolean;
}

/** Retención corta, medida con timestamps de captura y no con cantidad de frames. */
export const MICRO_MOTION_CONTACT_HOLD_MS = 320;

export function shouldPreserveFingerContinuity(e: FingerContinuityEvidence): boolean {
  const F = VITAL_THRESHOLDS.FINGER;

  if (!e.previouslyConfirmed || e.openFlash) return false;
  if (!Number.isFinite(e.msSinceLastOpticalContact) ||
      e.msSinceLastOpticalContact < 0 ||
      e.msSinceLastOpticalContact > MICRO_MOTION_CONTACT_HOLD_MS) return false;

  // La superficie debe seguir cubierta por tejido. No basta con un score RGB alto.
  if (e.opticalSeal < 0.24 || e.coverageRatio < F.MIN_COVERAGE * 0.85) return false;
  if (e.clippedRatio >= 0.5) return false;

  const { red, green, blue } = e;
  if (![red, green, blue].every(Number.isFinite)) return false;
  if (red < F.MAINTAIN_MIN_RED || red >= 250) return false;
  if (red / Math.max(1, green) < F.MAINTAIN_RG) return false;
  if (red / Math.max(1, blue) < F.MAINTAIN_RB) return false;

  return true;
}
