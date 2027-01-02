import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { OPTICAL_ANALYSIS_DEFAULTS, SPATIAL_OBSERVATION_DEFAULTS as S } from '@/config/signalProcessing';
import type { AcquisitionOptics, AcquisitionQuadrantOptics } from '@/lib/finger/acquisitionOptics';
import { clamp } from '@/utils/math';
import {
  LIGHT_OPEN, LIGHT_TISSUE, classifyLight, createLensCoverField, resolveLensCover, type LensCoverField,
} from '@/lib/finger/lensCoverField';

/**
 * ROI adaptativo con fotometría de escena y observaciones espaciales separadas.
 *
 * Cada sitio de tejido observado consecutivamente mantiene una estimación de:
 *
 *   OD_t   = -ln((I_t + 1) / 256)          (densidad óptica, Beer-Lambert)
 *   ΔOD_t  = OD_t - OD_{t-1}                (absorbancia diferencial)
 *   AC/DC  = sqrt(2·Var(OD)) / |media(OD)|  (índice de perfusión espectral)
 *
 * La máscara fisiológica aporta evidencia, sin seleccionar ni ponderar el
 * RGB de escena. El pulso compara el tejido con su DC observado: si la textura
 * permite demostrar desplazamiento, traslada su historia óptica antes del DSP.
 * Si no lo demuestra, mantiene la comparación fija original. El registro no
 * identifica latidos ni reemplaza la prueba de coherencia cardíaca.
 *
 * Los arrays por píxel y región se reutilizan. Una interrupción de exposición,
 * tejido o captura invalida la historia de ese sitio; no se integra señal en
 * intervalos sin observaciones. La transformación logarítmica es una medida
 * relativa sobre bytes de cámara, no una calibración de Beer–Lambert del ISP.
 */

const P = VITAL_THRESHOLDS.PIXEL_ROI;
const F = VITAL_THRESHOLDS.FINGER;
/** Candidatos en orden de costo: reposo primero, desplazamientos menores después. */
const MOTION_GRID_OFFSETS = [0, -1, 1, -2, 2] as const;

export interface AdaptivePixelRoiFrame {
  spatialObservation: SpatialObservation;
  rawRed: number;
  rawGreen: number;
  rawBlue: number;
  coverageRatio: number;
  fingerScore: number;
  fingerRegionCount: number;
  effectivePixels: number;
  physiologicalPixels: number;
  sampledPixels: number;
  /**
   * SELLADO ÓPTICO [0..1]: fracción del área explorada ocupada por tejido del
   * dedo (dominancia roja), sin exigir pulsatilidad. Responde "¿la yema cubre
   * la lente?" y es la entrada de "cobertura" del modelo de presión.
   */
  tissueRatio: number;
  /** DC rojo medio de los píxeles de tejido (escala 0–255 del sensor). */
  tissueRed: number;
  /** Fracción de píxeles de tejido que además tienen AC/DC fisiológico. */
  perfusionRatio: number;
  /** Sellado óptico por cuadrante del cuadro completo [TL, TR, BL, BR] en [0..1]. */
  quadrantSeal: [number, number, number, number];
  /**
   * Campo de cobertura de la lente sobre el cuadro completo (objeto
   * reutilizado): luz de tejido, luz ajena y hacia dónde entra.
   */
  lensCover: LensCoverField;
  /** Parte de cada cuadrante [TL, TR, BL, BR] libre de luz ajena; 0 sin dedo apoyado. */
  quadrantCover: [number, number, number, number];
  /** Luminancia media del cuadro completo (0..255) para distinguir escena abierta vs lente tapada. */
  meanLuma: number;
  /** Fracción del cuadro completo por debajo del corte oscuro. */
  fullDarkRatio: number;
  /** Fotometría adicional de cuadro completo solicitada durante la adquisición. */
  acquisitionOptics?: AcquisitionOptics;
  roiX: number;
  roiY: number;
  roiW: number;
  roiH: number;
  centroidX: number;
  centroidY: number;
  trackedX: number;
  trackedY: number;
  centroidMotion: number;
  maskCorrelation: number;
  displacementPenalty: number;
  excludedSaturated: number;
  excludedUnderexposed: number;
  excludedNonPhysiological: number;
}

export interface SpatialChannelObservation {
  valid: boolean;
  /** Both means use exactly the same consecutive pixel coordinates. */
  current: number;
  previous: number;
  /** Spatial median of measured log(current / previous), with a one-count offset. */
  fractionalChange: number;
  /** Current absorbance relative to each consecutive pixel's measured slow DC. */
  pulse: number;
}

interface SpatialTransfer {
  groupId: number;
  overlap: number;
  margin: number;
  modelScore: number;
  red: SpatialChannelObservation;
  green: SpatialChannelObservation;
  blue: SpatialChannelObservation;
}

export interface SpatialObservation {
  valid: boolean;
  epoch: number;
  overlapRatio: number;
  matchedPixels: number;
  regionCount: number;
  regionAgreement: number;
  transfer?: SpatialTransfer;
  continuityModel: { learnedPairs: number; selectedScore: number | null };
  registration: { dxPx: number; dyPx: number; correlation: number; applied: boolean };
  red: SpatialChannelObservation;
  green: SpatialChannelObservation;
  blue: SpatialChannelObservation;
}

/**
 * Five-parameter causal quality predictor. The supervision is delayed, observed
 * optical agreement, never a pulse inferred from its own previous prediction.
 * It only ranks transfer groups that have already passed the optical gates.
 */
export class TransferQualityModel {
  private readonly initial = [-1.2, 2.4, 0.8, -1.6, 0.6];
  private readonly weights = Float32Array.from(this.initial);
  private readonly pending = Array.from({ length: 4 }, () => ({ at: -Infinity, features: new Float32Array(5) }));
  private pairs = 0;

  get learnedPairs(): number { return this.pairs; }

  reset(clearLearning = false): void {
    for (const item of this.pending) item.at = -Infinity;
    if (clearLearning) {
      this.weights.set(this.initial);
      this.pairs = 0;
    }
  }

  score(features: ArrayLike<number>): number {
    let logit = 0;
    for (let i = 0; i < this.weights.length; i++) {
      const value = features[i];
      if (!Number.isFinite(value)) return 0;
      logit += this.weights[i] * value;
    }
    return 1 / (1 + Math.exp(-Math.max(-8, Math.min(8, logit))));
  }

  observeVerified(group: number, nowMs: number, features: ArrayLike<number>, accepted: boolean): void {
    const item = this.pending[group];
    if (!item || !Number.isFinite(nowMs)) return;
    const age = nowMs - item.at;
    if (age >= 150 && age <= 350) {
      const error = (accepted ? 1 : 0) - this.score(item.features);
      for (let i = 0; i < this.weights.length; i++) {
        this.weights[i] = Math.max(-4, Math.min(4, this.weights[i] + 0.018 * error * item.features[i]));
      }
      this.pairs++;
      item.at = -Infinity;
    } else if (age > 350) item.at = -Infinity;
    if (item.at === -Infinity) {
      item.features.set(features);
      item.at = nowMs;
    }
  }
}

/** LUT de densidad óptica para las 256 intensidades del sensor. */
const OD_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  OD_LUT[i] = -Math.log((i + 1) / 256);
}

/** Densidad óptica de Beer-Lambert para una intensidad 0–255. */
export function opticalDensity(intensity: number): number {
  const v = intensity < 0 ? 0 : intensity > 255 ? 255 : intensity | 0;
  return OD_LUT[v];
}

/**
 * Índice de perfusión a partir de la OD media y su varianza.
 * Para una oscilación sinusoidal, AC_peak = sqrt(2·Var); el ratio AC/DC queda
 * independiente de la escala de intensidad y directamente comparable con el
 * rango fisiológico 0.1%–3%.
 */
export function perfusionIndexFromOpticalDensity(
  meanOd: number,
  varianceOd: number,
): number {
  const denom = Math.max(1e-6, Math.abs(meanOd));
  return Math.sqrt(Math.max(0, 2 * varianceOd)) / denom;
}

/** Correlación temporal de dos máscaras binarias (Jaccard). */
export function maskTemporalCorrelation(
  current: Uint8Array,
  previous: Uint8Array,
): number {
  const n = Math.min(current.length, previous.length);
  let intersection = 0;
  let union = 0;
  for (let i = 0; i < n; i++) {
    const a = current[i] !== 0;
    const b = previous[i] !== 0;
    if (a || b) {
      union++;
      if (a && b) intersection++;
    }
  }
  if (union === 0) return 1;
  return intersection / union;
}

/** Penalización [0..1] por caída de correlación y desplazamiento de centroide. */
export function displacementPenaltyFrom(
  correlation: number,
  shiftPx: number,
  roiSide: number,
): number {
  const corrPenalty = clamp(
    (1 - correlation) / Math.max(1e-6, 1 - P.MASK_CORRELATION_MIN),
    0,
    1,
  );
  const shiftPenalty = clamp(
    shiftPx / Math.max(1, roiSide * P.SHIFT_PENALTY_FRACTION),
    0,
    1,
  );
  return clamp(
    P.CORRELATION_PENALTY_WEIGHT * corrPenalty +
      P.SHIFT_PENALTY_WEIGHT * shiftPenalty,
    0,
    1,
  );
}

/**
 * Coeficiente de variación temporal (std/mean) de una serie. Se conserva como
 * utilidad de pulsatilidad cruda del canal rojo.
 */
export function redSeriesCoefficientOfVariation(
  samples: ArrayLike<number>,
  count?: number,
): number {
  const n = count ?? samples.length;
  if (n < 10) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += samples[i] as number;
  const mean = sum / n;
  if (!Number.isFinite(mean) || Math.abs(mean) < 1e-4) return 0;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = (samples[i] as number) - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / (n - 1));
  return Number.isFinite(std) ? std / Math.abs(mean) : 0;
}

/**
 * Observations compare optically registered tissue sites where registration
 * is identifiable, otherwise the original sensor coordinates. Re-entered
 * sites begin a new DC history rather than generating an artificial beat.
 */
export class AdaptivePixelRoi {
  private width = 0;
  private height = 0;
  private stride = 0;
  private gridW = 0;
  private gridH = 0;
  private frameNumber = 0;
  private lastTimestamp: number | null = null;
  private epoch = 1;
  private previousObservablePixels = 0;

  private meanOd = new Float32Array(0);
  private varOd = new Float32Array(0);
  private samples = new Uint16Array(0);
  private seen = new Uint32Array(0);
  private previousRed = new Uint8Array(0);
  private previousGreen = new Uint8Array(0);
  private previousBlue = new Uint8Array(0);
  private baselineRed = new Float32Array(0);
  private baselineGreen = new Float32Array(0);
  private baselineBlue = new Float32Array(0);
  private effectiveMask = new Uint8Array(0);
  private prevMask = new Uint8Array(0);
  private hasPrevMask = false;
  private prevPixels = 0;
  private prevCx = 0;
  private prevCy = 0;
  private trackedX = 0.5;
  private trackedY = 0.5;
  private penaltyEma = 0;
  private readonly acquisitionQuadrants = Array.from({ length: 4 }, () => ({
    redSum: 0, greenSum: 0, clipped: 0, underexposed: 0, tissueX: 0, tissueY: 0,
  }));
  private readonly quadrantCounts = new Uint32Array(4);
  private readonly quadrantTotals = new Uint32Array(4);
  private readonly quadrantOpen = new Uint32Array(4);
  private readonly lensCover = createLensCoverField();
  private readonly matchedCurrent = new Float64Array(3);
  private readonly matchedPrevious = new Float64Array(3);

  private readonly regionSize = S.regionColumns * S.regionRows;
  private zonesMeasured = false;
  private readonly regionCounts = new Uint32Array(this.regionSize);
  private readonly regionBlueCounts = new Uint32Array(this.regionSize);
  // RGB current, previous, log change and baseline-relative absorbance.
  private readonly regionValues = new Float64Array(this.regionSize * 12);
  private readonly medianScratch = new Float64Array(this.regionSize);
  // Cada grupo excluye un borde contiguo de la grilla existente.
  private readonly transferGroups = [
    (column: number) => column > 0,
    (column: number) => column < S.regionColumns - 1,
    (_column: number, row: number) => row > 0,
    (_column: number, row: number) => row < S.regionRows - 1,
  ].map(includes => ({
    regions: Array.from({ length: this.regionSize }, (_, region) => region)
      .filter(region => includes(region % S.regionColumns, Math.floor(region / S.regionColumns))),
    since: Infinity,
    lastVerifiedAt: -Infinity,
    features: new Float32Array(5),
  }));
  private readonly regionObservable = new Uint32Array(this.regionSize);
  private readonly previousRegionObservable = new Uint32Array(this.regionSize);
  private activeTransferGroup: (typeof this.transferGroups)[number] | undefined;
  private readonly transferModel = new TransferQualityModel();

  /**
   * Brillo medio del último cuadro en cada zona de la rejilla: primero el rojo
   * de todas las zonas, después el verde (fila por fila, de izquierda a
   * derecha). Una zona sin píxeles suficientes, o un cuadro sin medición por
   * zona, queda en 0 ("sin dato"). Solo para el grabador: no decide nada.
   */
  readZoneLevels(): number[] {
    const out = new Array<number>(this.regionSize * 2).fill(0);
    if (!this.zonesMeasured) return out;
    for (let region = 0; region < this.regionSize; region++) {
      if (this.regionCounts[region] < S.minRegionPixels) continue;
      out[region] = this.regionValues[region * 12];
      out[this.regionSize + region] = this.regionValues[region * 12 + 1];
    }
    return out;
  }

  reset(): void {
    this.clearHistory();
    this.transferModel.reset(true);
    this.trackedX = 0.5;
    this.trackedY = 0.5;
    this.lastTimestamp = null;
    this.epoch++;
  }

  /** Orienta la próxima búsqueda. Una reubicación pierde la historia del ROI. */
  seedAcquisitionRegion(x: number, y: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const nextX = clamp(x, 0.15, 0.85);
    const nextY = clamp(y, 0.15, 0.85);
    const shift = Math.max(Math.abs(nextX - this.trackedX), Math.abs(nextY - this.trackedY));
    if (shift <= P.CENTER_MAX_STEP) return false;

    this.clearHistory();
    this.trackedX = nextX;
    this.trackedY = nextY;
    this.epoch++;
    return true;
  }

  private clearHistory(): void {
    this.transferModel.reset();
    this.meanOd.fill(0);
    this.varOd.fill(0);
    this.samples.fill(0);
    this.seen.fill(0);
    this.effectiveMask.fill(0);
    this.prevMask.fill(0);
    this.frameNumber = 0;
    this.previousObservablePixels = 0;
    this.previousRegionObservable.fill(0);
    this.activeTransferGroup = undefined;
    for (const group of this.transferGroups) {
      group.since = Infinity;
      group.lastVerifiedAt = -Infinity;
    }
    this.hasPrevMask = false;
    this.prevPixels = 0;
    this.prevCx = 0;
    this.prevCy = 0;
    this.penaltyEma = 0;
  }

  processFrame(
    imageData: ImageData,
    stride = 3,
    timestampMs?: number,
    allowTransfer = false,
    sampleAcquisitionOptics = false,
  ): AdaptivePixelRoiFrame {
    const width = imageData.width;
    const height = imageData.height;
    const s = clamp(Math.round(stride), 1, 16);
    this.ensureBuffers(width, height, s);
    this.zonesMeasured = false;
    let intervalMs = S.nominalFrameIntervalMs;
    if (timestampMs !== undefined && Number.isFinite(timestampMs)) {
      if (this.lastTimestamp !== null) {
        const elapsed = timestampMs - this.lastTimestamp;
        if (elapsed <= 0 || elapsed > S.maxFrameGapMs) {
          this.clearHistory();
          this.epoch++;
        } else intervalMs = elapsed;
      }
      this.lastTimestamp = timestampMs;
    }
    this.frameNumber++;
    const statisticsAlpha = 1 - Math.exp(-intervalMs / S.statisticsTimeConstantMs);
    const baselineAlpha = 1 - Math.exp(-intervalMs / S.baselineTimeConstantMs);
    const data = imageData.data;
    const scanSide = Math.max(32, Math.floor(Math.min(width, height) * F.ROI_SIZE_FRACTION));
    const startX = clamp(Math.floor(this.trackedX * width - scanSide / 2), 0, Math.max(0, width - scanSide));
    const startY = clamp(Math.floor(this.trackedY * height - scanSide / 2), 0, Math.max(0, height - scanSide));
    const endX = Math.min(width, startX + scanSide);
    const endY = Math.min(height, startY + scanSide);
    const gx0 = Math.max(0, Math.ceil(startX / s));
    const gy0 = Math.max(0, Math.ceil(startY / s));
    const gx1 = Math.min(this.gridW - 1, Math.floor((endX - 1) / s));
    const gy1 = Math.min(this.gridH - 1, Math.floor((endY - 1) / s));
    this.effectiveMask.fill(0);
    // Preparar la única máscara de tejido antes de transportar las muestras.
    // El bucle DSP posterior consume exactamente esta máscara (no la recalcula).
    for (let gy = gy0; gy <= gy1; gy++) {
      const y = gy * s;
      for (let gx = gx0; gx <= gx1; gx++) {
        const x = gx * s;
        const off = (y * width + x) * 4;
        const r = data[off], g = data[off + 1], b = data[off + 2];
        this.effectiveMask[gy * this.gridW + gx] =
          r - (g + b) * 0.5 >= P.TISSUE_DOMINANCE_MIN &&
          r >= P.TISSUE_RED_MIN && g >= P.TISSUE_GREEN_MIN ? 1 : 0;
      }
    }
    const registration = this.estimateOpticalTranslation(data, width, gx0, gy0, gx1, gy1, s);
    if (registration.dx !== 0 || registration.dy !== 0) {
      this.shiftPreviousHistory(registration.dx, registration.dy);
    }
    this.regionCounts.fill(0);
    this.regionObservable.fill(0);
    this.regionBlueCounts.fill(0);
    this.regionValues.fill(0);
    const matchedCurrent = this.matchedCurrent;
    const matchedPrevious = this.matchedPrevious;
    matchedCurrent.fill(0);
    matchedPrevious.fill(0);
    let sampled = 0, exposed = 0, saturated = 0, underexposed = 0;
    let nonPhysiological = 0, physiologicalPixels = 0;
    let tissuePixels = 0, tissueRedSum = 0, tissueEvaluated = 0, tissuePerfused = 0;
    let redSum = 0, greenSum = 0, blueSum = 0, qualitySum = 0;
    let sumX = 0, sumY = 0, minX = width, minY = height, maxX = -1, maxY = -1;
    let observablePixels = 0, matchedPixels = 0, blueMatchedPixels = 0;

    for (let gy = gy0; gy <= gy1; gy++) {
      const y = gy * s;
      for (let gx = gx0; gx <= gx1; gx++) {
        const x = gx * s;
        const i = (y * width + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const idx = gy * this.gridW + gx;
        sampled++;
        const dominance = r - (g + b) * 0.5;
        const isTissue = this.effectiveMask[idx] !== 0;
        if (isTissue) {
          tissuePixels++;
          tissueRedSum += r;
          sumX += x; sumY += y;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
        if (r >= P.SATURATION_RED) { saturated++; continue; }
        if (r <= P.UNDEREXPOSED_RED) { underexposed++; continue; }
        exposed++;
        redSum += r; greenSum += g; blueSum += b;
        // Blue can be dark or clipped under torch while R/G still carry pulse.
        const observable = isTissue && g > 0 && g < 255;
        const consecutive = observable && this.seen[idx] === this.frameNumber - 1 && this.samples[idx] > 0;
        const blueConsecutive = consecutive && b > 0 && b < 255 && this.previousBlue[idx] > 0 && this.previousBlue[idx] < 255;
        const od = opticalDensity(g);
        const n = consecutive ? this.samples[idx] : 0;
        let mean = n > 0 ? this.meanOd[idx] : od;
        let variance = n > 0 ? this.varOd[idx] : 0;
        if (n > 0) {
          const d = od - mean;
          mean += statisticsAlpha * d;
          variance = (1 - statisticsAlpha) * (variance + statisticsAlpha * d * d);
        }
        const acdc = perfusionIndexFromOpticalDensity(mean, variance);
        qualitySum += 0.55 * clamp(acdc / P.AC_DC_MAX, 0, 1) + 0.30 * clamp(dominance / 80, 0, 1) + 0.15 * clamp((Math.min(r, g, b) - 8) / 140, 0, 1);
        if (!observable) continue;
        observablePixels++;
        tissueEvaluated++;
        const region = Math.min(S.regionRows - 1, Math.floor(y * S.regionRows / height)) * S.regionColumns + Math.min(S.regionColumns - 1, Math.floor(x * S.regionColumns / width));
        if (allowTransfer) this.regionObservable[region]++;
        if (consecutive) {
          matchedPixels++;
          this.regionCounts[region]++;
          const offset = region * 12;
          this.regionValues[offset] += r;
          this.regionValues[offset + 1] += g;
          this.regionValues[offset + 3] += this.previousRed[idx];
          this.regionValues[offset + 4] += this.previousGreen[idx];
          this.regionValues[offset + 6] += opticalDensity(this.previousRed[idx]) - opticalDensity(r);
          this.regionValues[offset + 7] += opticalDensity(this.previousGreen[idx]) - od;
          this.regionValues[offset + 9] += Math.log((this.baselineRed[idx] + 1) / (r + 1));
          this.regionValues[offset + 10] += Math.log((this.baselineGreen[idx] + 1) / (g + 1));
          matchedCurrent[0] += r; matchedCurrent[1] += g;
          matchedPrevious[0] += this.previousRed[idx]; matchedPrevious[1] += this.previousGreen[idx];
          if (blueConsecutive) {
            blueMatchedPixels++;
            this.regionBlueCounts[region]++;
            this.regionValues[offset + 2] += b;
            this.regionValues[offset + 5] += this.previousBlue[idx];
            this.regionValues[offset + 8] += opticalDensity(this.previousBlue[idx]) - opticalDensity(b);
            this.regionValues[offset + 11] += Math.log((this.baselineBlue[idx] + 1) / (b + 1));
            matchedCurrent[2] += b;
            matchedPrevious[2] += this.previousBlue[idx];
          }
        }
        this.baselineRed[idx] = consecutive ? this.baselineRed[idx] + baselineAlpha * (r - this.baselineRed[idx]) : r;
        this.baselineGreen[idx] = consecutive ? this.baselineGreen[idx] + baselineAlpha * (g - this.baselineGreen[idx]) : g;
        this.baselineBlue[idx] = blueConsecutive ? this.baselineBlue[idx] + baselineAlpha * (b - this.baselineBlue[idx]) : b;
        this.previousRed[idx] = r; this.previousGreen[idx] = g; this.previousBlue[idx] = b;
        this.meanOd[idx] = mean; this.varOd[idx] = variance;
        this.samples[idx] = Math.min(65535, n + 1);
        this.seen[idx] = this.frameNumber;
        if (n + 1 >= P.MIN_STAT_SAMPLES) {
          if (acdc >= P.AC_DC_MIN && acdc <= P.AC_DC_MAX) { physiologicalPixels++; tissuePerfused++; }
          else nonPhysiological++;
        }
      }
    }

    let regionCount = 0, blueRegionCount = 0;
    for (let region = 0; region < this.regionSize; region++) {
      const count = this.regionCounts[region];
      if (count >= S.minRegionPixels) regionCount++;
      const blueCount = this.regionBlueCounts[region];
      if (blueCount >= S.minRegionPixels) blueRegionCount++;
      for (let c = 0; c < 12; c++) {
        const channelCount = c % 3 === 2 ? blueCount : count;
        if (channelCount > 0) this.regionValues[region * 12 + c] /= channelCount;
      }
    }
    this.zonesMeasured = true;
    const red = this.observeChannel(0, matchedPixels, regionCount, matchedCurrent, matchedPrevious);
    const green = this.observeChannel(1, matchedPixels, regionCount, matchedCurrent, matchedPrevious);
    const blue = this.observeChannel(2, blueMatchedPixels, blueRegionCount, matchedCurrent, matchedPrevious);
    let coherentRegions = 0;
    for (let region = 0; region < this.regionSize; region++) {
      if (this.regionCounts[region] < S.minRegionPixels) continue;
      const offset = region * 12;
      // Agreement is evidence only. Common RGB pulsation remains intact.
      const tolerance = S.regionNoiseFloor + S.regionDisagreementFraction * Math.abs(green.fractionalChange);
      if (Math.abs(this.regionValues[offset + 7] - green.fractionalChange) <= tolerance) coherentRegions++;
    }
    const overlapRatio = matchedPixels / Math.max(1, observablePixels, this.previousObservablePixels);
    const valid = matchedPixels >= S.minMatchedPixels && regionCount >= S.minRegions && overlapRatio >= S.minOverlapRatio;
    // La pérdida de validez de UNA muestra no cambia la época geométrica.
    // PPGSignalProcessor es el único responsable de decidir si la falta de
    // evidencia óptica justifica una nueva época cardíaca, con memoria de dedo.
    // Aquí solo avanzan las épocas por cambio de malla, reloj o reset explícito.
    this.previousObservablePixels = observablePixels;
    const spatialObservation: SpatialObservation = {
      valid, epoch: this.epoch, overlapRatio, matchedPixels, regionCount,
      continuityModel: { learnedPairs: this.transferModel.learnedPairs, selectedScore: null },
      regionAgreement: regionCount > 0 ? coherentRegions / regionCount : 0,
      registration: {
        dxPx: registration.dx * s, dyPx: registration.dy * s,
        correlation: registration.correlation,
        applied: registration.dx !== 0 || registration.dy !== 0,
      },
      red, green, blue,
    };
    const photometricStep = [red, green].some(channel =>
      Math.abs(channel.fractionalChange) > OPTICAL_ANALYSIS_DEFAULTS.maxLogStep);
    if (allowTransfer && !photometricStep && timestampMs !== undefined && Number.isFinite(timestampMs)) {
      spatialObservation.transfer = this.findTransfer(spatialObservation, timestampMs);
      spatialObservation.continuityModel.learnedPairs = this.transferModel.learnedPairs;
      spatialObservation.continuityModel.selectedScore = spatialObservation.transfer?.modelScore ?? null;
      this.previousRegionObservable.set(this.regionObservable);
    } else {
      this.transferModel.reset();
      this.previousRegionObservable.fill(0);
      this.activeTransferGroup = undefined;
      for (const group of this.transferGroups) {
        group.since = Infinity;
        group.lastVerifiedAt = -Infinity;
      }
    }

    let correlation = 1, shiftPx = 0;
    if (this.hasPrevMask) {
      // The full old/new union includes support that left the moving scan.
      correlation = maskTemporalCorrelation(this.effectiveMask, this.prevMask);
      if (this.prevPixels > 0 && tissuePixels > 0) shiftPx = Math.hypot(sumX / tissuePixels - this.prevCx, sumY / tissuePixels - this.prevCy);
    }
    // Movimiento óptico compensado: penalizar solo el residuo no registrado;
    // centroidMotion sigue midiendo el desplazamiento físico real.
    const residualShift = registration.dx || registration.dy ? 0 : shiftPx;
    this.penaltyEma += P.PENALTY_SMOOTH_ALPHA * (displacementPenaltyFrom(correlation, residualShift, scanSide) - this.penaltyEma);
    let roiX = startX, roiY = startY, roiW = Math.max(1, endX - startX), roiH = Math.max(1, endY - startY);
    if (tissuePixels > 0) {
      const margin = Math.max(2, Math.floor(scanSide * P.ROI_MARGIN_FRACTION));
      roiX = clamp(minX - margin, 0, width - 1); roiY = clamp(minY - margin, 0, height - 1);
      roiW = clamp(maxX + s + margin, roiX + 1, width) - roiX;
      roiH = clamp(maxY + s + margin, roiY + 1, height) - roiY;
    }
    const centroidX = tissuePixels > 0 ? sumX / tissuePixels / width : this.trackedX;
    const centroidY = tissuePixels > 0 ? sumY / tissuePixels / height : this.trackedY;

    // Barrido grueso del cuadro completo (paso 2*s):
    // 1) Proporciona sellado real por cuadrante [TL, TR, BL, BR] y luminancia media
    //    sin ceguera en sensores 16:9 ni en los bordes del encuadre.
    // 2) Localiza tejido periférico cuando el recorte centrado aún no lo ve.
    const fullStep = Math.max(2, s * 2);
    const midX = width * 0.5;
    const midY = height * 0.5;
    const qCounts = this.quadrantCounts;
    const qTotals = this.quadrantTotals;
    qCounts.fill(0);
    qTotals.fill(0);
    const qOpen = this.quadrantOpen;
    qOpen.fill(0);
    let coverTissue = 0, coverOpen = 0, coverOpenX = 0, coverOpenY = 0;
    let coverRed = 0, coverGreen = 0, coverBlue = 0;
    let openRed = 0, openGreen = 0, openBlue = 0;
    const acquisitionQuadrants = sampleAcquisitionOptics ? this.acquisitionQuadrants : undefined;
    if (acquisitionQuadrants) {
      for (const quadrant of acquisitionQuadrants) {
        quadrant.redSum = 0;
        quadrant.greenSum = 0;
        quadrant.clipped = 0;
        quadrant.underexposed = 0;
        quadrant.tissueX = 0;
        quadrant.tissueY = 0;
      }
    }
    let fullSamples = 0;
    let fullDark = 0;
    let fullLumaSum = 0;
    let fullTissueCount = 0;
    let fullSumX = 0;
    let fullSumY = 0;
    for (let y = 0; y < height; y += fullStep) {
      const rowBit = y < midY ? 0 : 2;
      for (let x = 0; x < width; x += fullStep) {
        const off = (y * width + x) * 4;
        const r = data[off], g = data[off + 1], b = data[off + 2];
        const qIdx = rowBit + (x < midX ? 0 : 1);
        qTotals[qIdx]++;
        fullSamples++;
        fullLumaSum += (r + g + b) / 3;
        const isUnderexposed = r <= P.UNDEREXPOSED_RED;
        if (isUnderexposed) fullDark++;
        const isTissue =
          r - (g + b) * 0.5 >= P.TISSUE_DOMINANCE_MIN &&
          r >= P.TISSUE_RED_MIN &&
          g >= P.TISSUE_GREEN_MIN;
        if (isTissue) {
          qCounts[qIdx]++;
          fullTissueCount++;
          fullSumX += x;
          fullSumY += y;
        }
        // Cobertura de la lente: sólo la luz que no pasó por tejido la descubre.
        const light = classifyLight(r, g, b);
        if (light === LIGHT_TISSUE) {
          coverTissue++;
          coverRed += r; coverGreen += g; coverBlue += b;
        } else if (light === LIGHT_OPEN) {
          coverOpen++;
          qOpen[qIdx]++;
          coverOpenX += x;
          coverOpenY += y;
          openRed += r; openGreen += g; openBlue += b;
        }
        if (acquisitionQuadrants) {
          const quadrant = acquisitionQuadrants[qIdx];
          quadrant.redSum += r;
          quadrant.greenSum += g;
          if (r >= P.SATURATION_RED) quadrant.clipped++;
          if (isUnderexposed) quadrant.underexposed++;
          if (isTissue) {
            quadrant.tissueX += x;
            quadrant.tissueY += y;
          }
        }
      }
    }
    const quadrantSeal: [number, number, number, number] = [
      qTotals[0] > 0 ? qCounts[0] / qTotals[0] : 0,
      qTotals[1] > 0 ? qCounts[1] / qTotals[1] : 0,
      qTotals[2] > 0 ? qCounts[2] / qTotals[2] : 0,
      qTotals[3] > 0 ? qCounts[3] / qTotals[3] : 0,
    ];
    const lensCover = this.lensCover;
    lensCover.tissueRed = coverTissue > 0 ? coverRed / coverTissue : 0;
    lensCover.tissueGreen = coverTissue > 0 ? coverGreen / coverTissue : 0;
    lensCover.tissueBlue = coverTissue > 0 ? coverBlue / coverTissue : 0;
    lensCover.openRed = coverOpen > 0 ? openRed / coverOpen : 0;
    lensCover.openGreen = coverOpen > 0 ? openGreen / coverOpen : 0;
    lensCover.openBlue = coverOpen > 0 ? openBlue / coverOpen : 0;
    resolveLensCover(lensCover, fullSamples, coverTissue, coverOpen, coverOpenX, coverOpenY, width, height);
    const quadrantCover: [number, number, number, number] = [0, 0, 0, 0];
    if (lensCover.contact) {
      for (let q = 0; q < 4; q++) quadrantCover[q] = qTotals[q] > 0 ? 1 - qOpen[q] / qTotals[q] : 0;
    }
    const meanLuma = fullSamples > 0 ? fullLumaSum / fullSamples : 0;
    const fullDarkRatio = fullSamples > 0 ? fullDark / fullSamples : 0;
    const fullTissueRatio = fullSamples > 0 ? fullTissueCount / fullSamples : 0;
    const useFullLocator =
      tissuePixels < P.MIN_MASK_PIXELS_FOR_CORRELATION && fullTissueCount >= 4;
    const effectiveCentroidX = useFullLocator
      ? fullSumX / fullTissueCount / width
      : centroidX;
    const effectiveCentroidY = useFullLocator
      ? fullSumY / fullTissueCount / height
      : centroidY;
    const effectiveTissueRatio = Math.max(
      sampled > 0 ? tissuePixels / sampled : 0,
      useFullLocator ? fullTissueRatio : 0,
    );

    if (useFullLocator) {
      this.trackedX = clamp(this.trackedX + clamp(effectiveCentroidX - this.trackedX, -0.25, 0.25) * 0.55, 0.15, 0.85);
      this.trackedY = clamp(this.trackedY + clamp(effectiveCentroidY - this.trackedY, -0.25, 0.25) * 0.55, 0.15, 0.85);
    } else if (tissuePixels > 0) {
      this.trackedX = clamp(this.trackedX + clamp(centroidX - this.trackedX, -P.CENTER_MAX_STEP, P.CENTER_MAX_STEP) * P.CENTER_TRACK_ALPHA, 0.15, 0.85);
      this.trackedY = clamp(this.trackedY + clamp(centroidY - this.trackedY, -P.CENTER_MAX_STEP, P.CENTER_MAX_STEP) * P.CENTER_TRACK_ALPHA, 0.15, 0.85);
    } else {
      this.trackedX += (0.5 - this.trackedX) * 0.04;
      this.trackedY += (0.5 - this.trackedY) * 0.04;
    }
    const tmp = this.prevMask; this.prevMask = this.effectiveMask; this.effectiveMask = tmp;
    this.hasPrevMask = true; this.prevPixels = tissuePixels;
    this.prevCx = tissuePixels > 0 ? sumX / tissuePixels : 0;
    this.prevCy = tissuePixels > 0 ? sumY / tissuePixels : 0;
    const frame: AdaptivePixelRoiFrame = {
      spatialObservation,
      rawRed: exposed > 0 ? redSum / exposed : 0,
      rawGreen: exposed > 0 ? greenSum / exposed : 0,
      rawBlue: exposed > 0 ? blueSum / exposed : 0,
      coverageRatio: sampled > 0 ? exposed / sampled : 0,
      fingerScore: exposed > 0 ? qualitySum / exposed : 0,
      fingerRegionCount: sampled > 0 ? Math.min(25, Math.floor(exposed * 25 / sampled)) : 0,
      effectivePixels: exposed, physiologicalPixels, sampledPixels: sampled,
      tissueRatio: effectiveTissueRatio,
      tissueRed: tissuePixels > 0 ? tissueRedSum / tissuePixels : 0,
      perfusionRatio: tissueEvaluated > 0 ? tissuePerfused / tissueEvaluated : 0,
      quadrantSeal,
      lensCover,
      quadrantCover,
      meanLuma,
      fullDarkRatio,
      roiX, roiY, roiW, roiH,
      centroidX: effectiveCentroidX,
      centroidY: effectiveCentroidY,
      trackedX: this.trackedX, trackedY: this.trackedY,
      centroidMotion: clamp(shiftPx / Math.max(1, scanSide * 0.15), 0, 1),
      maskCorrelation: correlation, displacementPenalty: this.penaltyEma,
      excludedSaturated: saturated, excludedUnderexposed: underexposed,
      excludedNonPhysiological: nonPhysiological,
    };
    if (acquisitionQuadrants) {
      const readQuadrant = (index: number): AcquisitionQuadrantOptics => {
        const sampledPixels = qTotals[index];
        const tissuePixels = qCounts[index];
        const { redSum, greenSum, clipped, underexposed, tissueX, tissueY } = acquisitionQuadrants[index];
        const divisor = Math.max(1, sampledPixels);
        return {
          sampledPixels, tissuePixels,
          tissueRatio: quadrantSeal[index],
          meanRed: redSum / divisor,
          meanGreen: greenSum / divisor,
          clippedRatio: clipped / divisor,
          underexposedRatio: underexposed / divisor,
          centroid: tissuePixels > 0 ? { x: tissueX / tissuePixels / width, y: tissueY / tissuePixels / height } : null,
        };
      };
      frame.acquisitionOptics = { quadrants: [readQuadrant(0), readQuadrant(1), readQuadrant(2), readQuadrant(3)] };
    }
    return frame;
  }

  /**
   * Único registro geométrico del ROI. Busca un desplazamiento corto sobre la
   * textura óptica normalizada (Pearson), que tolera una variación común del
   * brillo. Exige superioridad clara sobre el emparejamiento fijo.
   * CardiacModeLockIn comprueba latidos; NO duplica este registro de píxeles.
   */
  private estimateOpticalTranslation(
    data: Uint8ClampedArray, width: number,
    gx0: number, gy0: number, gx1: number, gy1: number, s: number,
  ): { dx: number; dy: number; correlation: number } {
    const unchanged = { dx: 0, dy: 0, correlation: 0 };
    if (!this.hasPrevMask || this.frameNumber < 2) return unchanged;
    let visible = 0;
    for (let gy = gy0 + 1; gy < gy1; gy += 2)
      for (let gx = gx0 + 1; gx < gx1; gx += 2)
        if (this.effectiveMask[gy * this.gridW + gx]) visible++;
    if (visible < 24) return unchanged;

    let first = -Infinity, second = -Infinity, zero = -Infinity;
    let bestDx = 0, bestDy = 0, bestCorrelation = 0;
    for (const dy of MOTION_GRID_OFFSETS) {
      for (const dx of MOTION_GRID_OFFSETS) {
        let n = 0, aSum = 0, bSum = 0, aa = 0, bb = 0, ab = 0;
        for (let gy = gy0 + 1; gy < gy1; gy += 2) {
          const oldY = gy - dy;
          if (oldY < 0 || oldY >= this.gridH) continue;
          for (let gx = gx0 + 1; gx < gx1; gx += 2) {
            const oldX = gx - dx;
            if (oldX < 0 || oldX >= this.gridW) continue;
            const idx = gy * this.gridW + gx;
            const old = oldY * this.gridW + oldX;
            if (!this.effectiveMask[idx] || !this.prevMask[old] ||
                this.seen[old] !== this.frameNumber - 1) continue;
            const off = (gy * s * width + gx * s) * 4;
            const a = 0.5 * (data[off] + data[off + 1]);
            const b = 0.5 * (this.previousRed[old] + this.previousGreen[old]);
            n++; aSum += a; bSum += b; aa += a*a; bb += b*b; ab += a*b;
          }
        }
        if (n < 24 || n / visible < 0.60) continue;
        const varA = aa - aSum*aSum/n, varB = bb - bSum*bSum/n;
        // Sin variación espacial no es posible inferir el desplazamiento.
        if (varA / n < 4 || varB / n < 4) continue;
        const corr = (ab - aSum*bSum/n) / Math.sqrt(Math.max(1e-9, varA*varB));
        if (!Number.isFinite(corr)) continue;
        const score = corr*(0.7 + 0.3*n/visible) - 0.015*(Math.abs(dx) + Math.abs(dy));
        if (dx === 0 && dy === 0) {
          zero = score;
          // Camino rápido: 1 evaluación en reposo, no 25. Conserva sensibilidad
          // al micromovimiento cuando la coincidencia fija deja de ser excelente.
          if (corr > 0.985 && n / visible > 0.97) return unchanged;
        }
        if (score > first) {
          second = first; first = score;
          bestDx = dx; bestDy = dy; bestCorrelation = corr;
        } else if (score > second) second = score;
      }
    }
    if ((!bestDx && !bestDy) || bestCorrelation < 0.88 ||
        first - zero < 0.065 || first - second < 0.025) return unchanged;
    return { dx: bestDx, dy: bestDy, correlation: bestCorrelation };
  }

  /**
   * Reemplaza el emparejamiento fijo: desplaza la ÚNICA historia de píxeles
   * ANTES de calcular ΔOD. Recorre en dirección anti-solapamiento para evitar
   * copias de buffers y almacenamiento duplicado.
   */
  private shiftPreviousHistory(dx: number, dy: number): void {
    const sy = dy > 0 ? this.gridH - 1 : 0;
    const iy = dy > 0 ? -1 : 1;
    const sx = dx > 0 ? this.gridW - 1 : 0;
    const ix = dx > 0 ? -1 : 1;
    for (let row = 0; row < this.gridH; row++) {
      const y = sy + row*iy;
      for (let col = 0; col < this.gridW; col++) {
        const x = sx + col*ix;
        const idx = y*this.gridW + x, oldX = x-dx, oldY = y-dy;
        if (oldX < 0 || oldX >= this.gridW || oldY < 0 || oldY >= this.gridH) {
          this.seen[idx] = 0; this.samples[idx] = 0;
          this.meanOd[idx] = 0; this.varOd[idx] = 0;
          this.previousRed[idx] = 0; this.previousGreen[idx] = 0; this.previousBlue[idx] = 0;
          this.baselineRed[idx] = 0; this.baselineGreen[idx] = 0; this.baselineBlue[idx] = 0;
          this.prevMask[idx] = 0;
        } else {
          const old = oldY*this.gridW + oldX;
          this.seen[idx] = this.seen[old]; this.samples[idx] = this.samples[old];
          this.meanOd[idx] = this.meanOd[old]; this.varOd[idx] = this.varOd[old];
          this.previousRed[idx] = this.previousRed[old];
          this.previousGreen[idx] = this.previousGreen[old];
          this.previousBlue[idx] = this.previousBlue[old];
          this.baselineRed[idx] = this.baselineRed[old];
          this.baselineGreen[idx] = this.baselineGreen[old];
          this.baselineBlue[idx] = this.baselineBlue[old];
          this.prevMask[idx] = this.prevMask[old];
        }
      }
    }
  }

  private observeChannel(
    channel: number, pixels: number, regions: number, current: ArrayLike<number>, previous: ArrayLike<number>,
    subset?: readonly number[],
  ): SpatialChannelObservation {
    return {
      valid: pixels >= S.minMatchedPixels && regions >= S.minRegions,
      current: pixels > 0 ? current[channel] / pixels : 0,
      previous: pixels > 0 ? previous[channel] / pixels : 0,
      fractionalChange: this.regionMedian(6 + channel, subset),
      pulse: this.regionMedian(9 + channel, subset),
    };
  }

  /** Certifica un grupo mientras ambas vistas observan el mismo tejido. */
  private findTransfer(observation: SpatialObservation, now: number): SpatialTransfer | undefined {
    let candidate: SpatialTransfer | undefined;
    let selectedGroup: (typeof this.transferGroups)[number] | undefined;
    let selectedRank = -Infinity;
    for (const [groupIndex, group] of this.transferGroups.entries()) {
      let matched = 0, visible = 0, previous = 0, regions = 0, blueMatched = 0, blueRegions = 0;
      const currentRgb = [0, 0, 0], previousRgb = [0, 0, 0];
      for (const region of group.regions) {
        visible += this.regionObservable[region];
        previous += this.previousRegionObservable[region];
        const count = this.regionCounts[region];
        if (count < S.minRegionPixels) continue;
        matched += count;
        regions++;
        const offset = region * 12;
        for (let c = 0; c < 2; c++) {
          currentRgb[c] += this.regionValues[offset + c] * count;
          previousRgb[c] += this.regionValues[offset + 3 + c] * count;
        }
        const blueCount = this.regionBlueCounts[region];
        if (blueCount < S.minRegionPixels) continue;
        blueMatched += blueCount;
        blueRegions++;
        currentRgb[2] += this.regionValues[offset + 2] * blueCount;
        previousRgb[2] += this.regionValues[offset + 5] * blueCount;
      }
      const overlap = matched / Math.max(1, visible, previous);
      const enough = regions >= S.minRegions && matched >= S.minMatchedPixels && overlap >= S.minOverlapRatio;
      const red = enough ? this.observeChannel(0, matched, regions, currentRgb, previousRgb, group.regions) : observation.red;
      const green = enough ? this.observeChannel(1, matched, regions, currentRgb, previousRgb, group.regions) : observation.green;
      const residual = Math.max(Math.abs(red.pulse - observation.red.pulse), Math.abs(green.pulse - observation.green.pulse));
      const tolerance = S.regionNoiseFloor + S.regionDisagreementFraction *
        Math.min(Math.abs(observation.red.pulse), Math.abs(observation.green.pulse));
      const features = group.features;
      features[0] = 1;
      features[1] = Math.min(1, overlap);
      features[2] = Math.min(1, regions / Math.max(1, this.regionSize * 0.7));
      features[3] = Math.min(2, residual / Math.max(1e-8, tolerance));
      features[4] = Math.min(1, matched / Math.max(1, S.minMatchedPixels * 3));
      const accepted = enough && residual <= tolerance;
      if (observation.valid) {
        this.transferModel.observeVerified(groupIndex, now, features, accepted);
        if (!accepted) {
          group.since = Infinity;
          group.lastVerifiedAt = -Infinity;
        } else {
          group.since = Math.min(group.since, now);
          if (now - group.since >= S.transferAgreementMs) group.lastVerifiedAt = now;
        }
        continue;
      }

      group.since = Infinity;
      // Durante un episodio de traspaso no saltamos a otra región sin una
      // nueva comparación global válida entre ambas fuentes.
      if (this.activeTransferGroup && group !== this.activeTransferGroup) continue;
      if (!enough) continue;
      if (now - group.lastVerifiedAt > S.transferMemoryMs || observation.overlapRatio < S.transferMinGlobalOverlap ||
          residual > tolerance) continue;
      const coherent = group.regions.filter(region => this.regionCounts[region] >= S.minRegionPixels &&
        Math.abs(this.regionValues[region * 12 + 6] - red.fractionalChange) <= S.regionNoiseFloor + S.regionDisagreementFraction * Math.abs(red.fractionalChange) &&
        Math.abs(this.regionValues[region * 12 + 7] - green.fractionalChange) <= S.regionNoiseFloor + S.regionDisagreementFraction * Math.abs(green.fractionalChange)).length;
      if (coherent < S.minRegions || coherent * 3 < regions * 2) continue;
      const margin = overlap - S.minOverlapRatio;
      const modelScore = this.transferModel.score(features);
      const rank = overlap + 0.08 * (modelScore - 0.5) + (group === this.activeTransferGroup ? 0.01 : 0);
      if (!candidate || rank > selectedRank) {
        candidate = { groupId: groupIndex, overlap, margin, modelScore, red, green,
          blue: this.observeChannel(2, blueMatched, blueRegions, currentRgb, previousRgb, group.regions) };
        selectedGroup = group;
        selectedRank = rank;
      }
    }
    if (observation.valid) this.activeTransferGroup = undefined;
    else if (selectedGroup) this.activeTransferGroup = selectedGroup;
    return candidate;
  }

  private regionMedian(column: number, subset?: readonly number[]): number {
    let n = 0;
    for (let index = 0; index < (subset?.length ?? this.regionSize); index++) {
      const region = subset ? subset[index] : index;
      const count = column % 3 === 2 ? this.regionBlueCounts[region] : this.regionCounts[region];
      if (count < S.minRegionPixels) continue;
      const value = this.regionValues[region * 12 + column];
      let i = n;
      while (i > 0 && this.medianScratch[i - 1] > value) {
        this.medianScratch[i] = this.medianScratch[i - 1]; i--;
      }
      this.medianScratch[i] = value; n++;
    }
    return n > 0 ? n % 2 ? this.medianScratch[n >> 1] : (this.medianScratch[(n >> 1) - 1] + this.medianScratch[n >> 1]) * 0.5 : 0;
  }

  private ensureBuffers(width: number, height: number, stride: number): void {
    if (this.width === width && this.height === height && this.stride === stride && this.meanOd.length > 0) return;
    this.width = width; this.height = height; this.stride = stride;
    this.gridW = Math.max(1, Math.ceil(width / stride)); this.gridH = Math.max(1, Math.ceil(height / stride));
    const size = this.gridW * this.gridH;
    this.meanOd = new Float32Array(size); this.varOd = new Float32Array(size);
    this.samples = new Uint16Array(size); this.seen = new Uint32Array(size);
    this.previousRed = new Uint8Array(size); this.previousGreen = new Uint8Array(size); this.previousBlue = new Uint8Array(size);
    this.baselineRed = new Float32Array(size); this.baselineGreen = new Float32Array(size); this.baselineBlue = new Float32Array(size);
    this.effectiveMask = new Uint8Array(size); this.prevMask = new Uint8Array(size);
    this.clearHistory(); this.epoch++;
  }
}
