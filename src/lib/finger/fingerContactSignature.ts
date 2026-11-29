import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

export interface FingerRgbSnapshot {
  red: number;
  green: number;
  blue: number;
  coverage: number;
  fingerScore: number;
}

export interface FingerEnsembleMetrics {
  brightnessScore: number;
  coverageScore: number;
  histogramScore: number;
  temporalScore: number;
  ensembleScore: number;
}

export interface HistogramStats {
  binsOccupied: number;
  peakHeight: number;
}

let zloR = 0;
let zloG = 0;
let zloB = 0;
let zloCalibrated = false;

export function resetZlo(): void {
  zloCalibrated = false;
}

export function calibrateZlo(r: number, g: number, b: number): void {
  zloR = r;
  zloG = g;
  zloB = b;
  zloCalibrated = true;
}

export function getZlo(): { r: number; g: number; b: number; calibrated: boolean } {
  return { r: zloR, g: zloG, b: zloB, calibrated: zloCalibrated };
}

/** Histograma de luminancia del mismo cuadro RGBA, sin materializar una imagen gris. */
export function computeFrameHistogramStats(pixels: Uint8ClampedArray, bins: Uint32Array): HistogramStats {
  bins.fill(0);
  for (let i = 0; i < pixels.length; i += 4) {
    const luminance = (pixels[i] * 77 + pixels[i + 1] * 150 + pixels[i + 2] * 29) >> 8;
    bins[luminance]++;
  }
  let binsOccupied = 0;
  let peakCount = 0;
  for (const count of bins) {
    if (count > 0) binsOccupied++;
    if (count > peakCount) peakCount = count;
  }
  return { binsOccupied, peakHeight: pixels.length > 0 ? peakCount / (pixels.length / 4) : 0 };
}

export function computeFingerEnsemble(
  snapshot: FingerRgbSnapshot,
  histogram: HistogramStats,
  temporalVariance: number,
): FingerEnsembleMetrics {
  const total = snapshot.red + snapshot.green + snapshot.blue;

  const brightnessNorm = Math.min(total / 255, 3) / 3;
  const brightScore = brightnessNorm > 0.5 ? 1.0 : brightnessNorm > 0.25 ? 0.5 : brightnessNorm / 0.25 * 0.3;

  const covScore = snapshot.coverage > 0.7 ? 1.0 : snapshot.coverage > 0.4 ? 0.7 : snapshot.coverage / 0.4 * 0.4;

  let histScore = 0.3;
  if (histogram.binsOccupied < 60 && histogram.peakHeight > 0.12) {
    histScore = 1.0;
  } else if (histogram.binsOccupied < 100 && histogram.peakHeight > 0.08) {
    histScore = 0.6;
  }

  const tempScore = temporalVariance < 0.015 ? 1.0 : temporalVariance < 0.03 ? 0.6 : temporalVariance < 0.05 ? 0.3 : 0.1;

  const wBright = 0.30;
  const wCover = 0.30;
  const wHist = 0.20;
  const wTemp = 0.20;

  const ensemble = wBright * brightScore + wCover * covScore + wHist * histScore + wTemp * tempScore;

  return {
    brightnessScore: brightScore,
    coverageScore: covScore,
    histogramScore: histScore,
    temporalScore: tempScore,
    ensembleScore: ensemble,
  };
}

export function hasFingerHemoglobinSignature(s: FingerRgbSnapshot): boolean {
  const F = VITAL_THRESHOLDS.FINGER;
  const r = s.red;
  const g = Math.max(1, s.green);
  const b = Math.max(1, s.blue);
  const total = r + g + b;
  if (total < F.ACQUIRE_SOFT_INTENSITY_MIN) return false;

  const redDominance = r - (g + b) / 2;
  const rg = r / g;
  const rb = r / b;

  if (r < F.MIN_RED_INTENSITY) return false;
  if (rg < F.MIN_RG_RATIO) return false;
  if (rb < F.HEMOGLOBIN_MIN_RB) return false;
  if (redDominance < F.MIN_RED_DOMINANCE) return false;

  if (rg < 1.14 && rb < 1.28) return false;
  if (g > 95 && b > 80 && redDominance < 30) return false;
  if (total > 200 && rb < 1.38) return false;
  if (total > 120 && rb < 1.42 && rg < 1.2) return false;

  return (
    s.coverage >= F.MIN_COVERAGE * 0.95 &&
    s.fingerScore >= F.ACQUIRE_SOFT_FINGER_SCORE_ROI * 0.9
  );
}
