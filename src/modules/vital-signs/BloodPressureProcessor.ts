import { PPGFeatureExtractor, CycleFeatures } from './PPGFeatureExtractor';
import { VITAL_THRESHOLDS } from '../../config/vitalThresholds';
import { isPhysiologicalRR } from '../../utils/physio';
import { median } from '../../utils/stats';
import type { FingerPlacementMode } from '../../types/signal';
import {
  estimatePhysiologicalBp,
  isPhysiologicalBp,
  type AnthropometricProfile,
  type PwaMedianFeatures,
} from '@/lib/vitals/pwaPhysiologicalBpEngine';
import { CalibrationManager } from './CalibrationManager';
import {
  DEFAULT_OPTICAL_ENVIRONMENT,
  normalizeOpticalEnvironment,
  type OpticalEnvironment,
} from '@/lib/vitals/opticalCalibrationModel';

export interface BPEstimate {
  systolic: number;
  diastolic: number;
  map: number;
  pulsePressure: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT';
  cyclesUsed: number;
  featureQuality: number;
  /** Índices físicos usados por el modelo Windkessel (calibrables). */
  resistanceIndex: number;
  complianceIndex: number;
  reflectionIndex: number;
  /** Índices medidos antes de aplicar la calibración física. */
  measuredResistanceIndex: number;
  measuredComplianceIndex: number;
  measuredReflectionIndex: number;
  /** Peso [0..1] del ajuste físico calibrado. */
  calibrationWeight: number;
  /** Calidad del apoyo en presión para la morfología [0..1]. */
  pressureQuality: number;
}

const BUFFER_MAX = 24;
const EMIT_EVERY_N_FRAMES = 6;
const STALE_FRAMES_MAX = 30;
const EMA_ALPHA = 0.20;
const VARIANCE_WINDOW = 5;
const STALE_VARIANCE_THRESHOLD = 3.0;

export class BloodPressureProcessor {
  private readonly MIN_CYCLES = VITAL_THRESHOLDS.BP.MIN_CYCLES;
  private placementMode: FingerPlacementMode = 'hybrid';

  private cycleBuffer: CycleFeatures[] = [];
  private framesSinceLastEmit = 0;

  private lastSBP = 0;
  private lastDBP = 0;
  private lastConfidence: BPEstimate['confidence'] = 'INSUFFICIENT';
  private staleFrames = 0;
  private estimateHistory: number[] = [];

  private anthropometric: AnthropometricProfile | null = null;
  private opticalEnvironment: OpticalEnvironment = { ...DEFAULT_OPTICAL_ENVIRONMENT };
  private lastIndices = { resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0 };
  private lastMeasuredIndices = { resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0 };
  private lastCalibrationWeight = 0;
  private lastPressureQuality = 1;

  setPlacementMode(mode: FingerPlacementMode): void {
    this.placementMode = mode;
  }

  setOpticalEnvironment(environment: Partial<OpticalEnvironment> | null | undefined): void {
    this.opticalEnvironment = normalizeOpticalEnvironment(environment);
  }

  setAnthropometric(profile: AnthropometricProfile | null): void {
    this.anthropometric = profile;
  }

  getAnthropometric(): AnthropometricProfile | null {
    return this.anthropometric;
  }

  private minCycleQuality(): number {
    const P = VITAL_THRESHOLDS.PLACEMENT;
    if (this.placementMode === 'tip') return P.BP_CYCLE_QUALITY_TIP;
    if (this.placementMode === 'pad') return P.BP_CYCLE_QUALITY_PAD;
    return P.BP_CYCLE_QUALITY_HYBRID;
  }

  estimate(
    signalBuffer: number[],
    rrIntervals: number[],
    sampleRate: number = 30,
    externalHr?: number,
  ): BPEstimate {
    const insufficient: BPEstimate = {
      systolic: 0, diastolic: 0, map: 0, pulsePressure: 0,
      confidence: 'INSUFFICIENT', cyclesUsed: 0, featureQuality: 0,
      resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0,
      measuredResistanceIndex: 0, measuredComplianceIndex: 0, measuredReflectionIndex: 0,
      calibrationWeight: 0, pressureQuality: 0,
    };

    if (!Number.isFinite(sampleRate) || sampleRate < 20 || sampleRate > 60) {
      return this.staleOrInsufficient(insufficient);
    }

    if (signalBuffer.length < VITAL_THRESHOLDS.BP.MIN_BUFFER_SAMPLES || rrIntervals.length < 2) {
      return this.staleOrInsufficient(insufficient);
    }

    const cycles = PPGFeatureExtractor.detectCardiacCycles(signalBuffer, sampleRate);
    if (cycles.length < this.MIN_CYCLES) return this.staleOrInsufficient(insufficient);

    const validCycles: CycleFeatures[] = [];
    for (const cycle of cycles) {
      const features = PPGFeatureExtractor.extractCycleFeatures(signalBuffer, cycle, sampleRate);
      if (features && features.quality > this.minCycleQuality()) {
        validCycles.push(features);
      }
    }

    if (validCycles.length < this.MIN_CYCLES) return this.staleOrInsufficient(insufficient);

    for (const vc of validCycles) {
      this.cycleBuffer.push(vc);
    }

    if (this.cycleBuffer.length > BUFFER_MAX) {
      this.cycleBuffer = this.cycleBuffer.slice(-BUFFER_MAX);
    }

    if (this.cycleBuffer.length < this.MIN_CYCLES) return this.staleOrInsufficient(insufficient);

    const mf = this.medianFeatures(this.cycleBuffer);

    const validRR = rrIntervals.filter((i) => isPhysiologicalRR(i) && i <= 1800);
    if (validRR.length < 2) return this.staleOrInsufficient(insufficient);

    const avgRR = validRR.reduce((a, b) => a + b, 0) / validRR.length;
    // Usar HR del ensemble (Elgendi+Pan) si está disponible — más robusto que mean(RR)
    const hr = typeof externalHr === 'number' && externalHr > 0
      ? externalHr
      : 60000 / avgRR;
    const rrVar = PPGFeatureExtractor.extractRRVariability(validRR);
    const cyclePeriodMs = Math.max(280, mf.sutMs + mf.diastolicPhaseMs);

    const calib = CalibrationManager.getInstance();
    const raw = estimatePhysiologicalBp(
      mf,
      { hr, rmssd: rrVar.rmssd, cyclePeriodMs },
      this.anthropometric,
      {
        calibration: calib.getBpPhysicalCalibration(),
        environment: this.opticalEnvironment,
      },
    );
    let sbp = raw.systolic;
    let dbp = raw.diastolic;

    this.lastIndices = {
      resistanceIndex: raw.resistanceIndex,
      complianceIndex: raw.complianceIndex,
      reflectionIndex: raw.reflectionIndex,
    };
    this.lastMeasuredIndices = {
      resistanceIndex: raw.measuredResistanceIndex,
      complianceIndex: raw.measuredComplianceIndex,
      reflectionIndex: raw.measuredReflectionIndex,
    };
    this.lastCalibrationWeight = raw.calibrationWeight;
    this.lastPressureQuality = raw.pressureQuality;

    if (!isPhysiologicalBp(sbp, dbp)) {
      return insufficient;
    }

    const fqBase = this.assessFeatureQuality(mf, this.cycleBuffer.length);
    // La morfología solo es fiable con un apoyo en presión próximo al óptimo:
    // la presión de contacto deforma la onda (Sirkiä 2024). No se corrige el
    // número: se baja la confianza cuando el apoyo no es válido.
    const fq = Math.round(fqBase * (0.55 + 0.45 * raw.pressureQuality));
    let confidence: BPEstimate['confidence'] = 'LOW';
    if (fq >= VITAL_THRESHOLDS.BP.FEATURE_QUALITY_HIGH) confidence = 'HIGH';
    else if (fq >= VITAL_THRESHOLDS.BP.FEATURE_QUALITY_MEDIUM) confidence = 'MEDIUM';

    if (this.lastSBP > 0) {
      sbp = this.lastSBP * (1 - EMA_ALPHA) + sbp * EMA_ALPHA;
      dbp = this.lastDBP * (1 - EMA_ALPHA) + dbp * EMA_ALPHA;
    }

    if (!isPhysiologicalBp(sbp, dbp)) {
      return insufficient;
    }

    this.lastSBP = sbp;
    this.lastDBP = dbp;
    this.lastConfidence = confidence;
    this.staleFrames = 0;

    this.estimateHistory.push(sbp);
    if (this.estimateHistory.length > VARIANCE_WINDOW) {
      this.estimateHistory.shift();
    }

    if (this.isEstimateStale(confidence)) {
      confidence = 'LOW';
    }

    this.framesSinceLastEmit++;
    if (this.framesSinceLastEmit < EMIT_EVERY_N_FRAMES) {
      return this.buildEmit(this.lastSBP, this.lastDBP, confidence, fq);
    }
    this.framesSinceLastEmit = 0;

    return this.buildEmit(sbp, dbp, confidence, fq);
  }

  private buildEmit(
    sbp: number,
    dbp: number,
    confidence: BPEstimate['confidence'],
    fq: number,
  ): BPEstimate {
    return {
      systolic: Math.round(sbp),
      diastolic: Math.round(dbp),
      map: Math.round(dbp + (sbp - dbp) / 3),
      pulsePressure: Math.round(sbp - dbp),
      confidence,
      cyclesUsed: this.cycleBuffer.length,
      featureQuality: fq,
      resistanceIndex: this.lastIndices.resistanceIndex,
      complianceIndex: this.lastIndices.complianceIndex,
      reflectionIndex: this.lastIndices.reflectionIndex,
      measuredResistanceIndex: this.lastMeasuredIndices.resistanceIndex,
      measuredComplianceIndex: this.lastMeasuredIndices.complianceIndex,
      measuredReflectionIndex: this.lastMeasuredIndices.reflectionIndex,
      calibrationWeight: this.lastCalibrationWeight,
      pressureQuality: this.lastPressureQuality,
    };
  }

  private isEstimateStale(confidence: BPEstimate['confidence']): boolean {
    if (this.estimateHistory.length < VARIANCE_WINDOW) return false;
    const mean = this.estimateHistory.reduce((a, b) => a + b, 0) / this.estimateHistory.length;
    const variance = Math.sqrt(
      this.estimateHistory.reduce((sum, v) => sum + (v - mean) ** 2, 0) / this.estimateHistory.length,
    );
    return variance < STALE_VARIANCE_THRESHOLD && confidence === 'LOW';
  }

  private staleOrInsufficient(insufficient: BPEstimate): BPEstimate {
    this.staleFrames++;

    if (this.lastSBP <= 0 || this.lastDBP <= 0) {
      return insufficient;
    }

    if (this.staleFrames >= STALE_FRAMES_MAX) {
      this.lastSBP = 0;
      this.lastDBP = 0;
      this.lastConfidence = 'INSUFFICIENT';
      return insufficient;
    }

    return {
      systolic: Math.round(this.lastSBP),
      diastolic: Math.round(this.lastDBP),
      map: Math.round(this.lastDBP + (this.lastSBP - this.lastDBP) / 3),
      pulsePressure: Math.round(this.lastSBP - this.lastDBP),
      confidence: 'LOW',
      cyclesUsed: this.cycleBuffer.length,
      featureQuality: 0,
      resistanceIndex: this.lastIndices.resistanceIndex,
      complianceIndex: this.lastIndices.complianceIndex,
      reflectionIndex: this.lastIndices.reflectionIndex,
      measuredResistanceIndex: this.lastMeasuredIndices.resistanceIndex,
      measuredComplianceIndex: this.lastMeasuredIndices.complianceIndex,
      measuredReflectionIndex: this.lastMeasuredIndices.reflectionIndex,
      calibrationWeight: this.lastCalibrationWeight,
      pressureQuality: this.lastPressureQuality,
    };
  }

  private medianFeatures(cycles: CycleFeatures[]): PwaMedianFeatures {
    const take = cycles.slice(-BUFFER_MAX);
    return {
      bDivA: median(take.map((c) => c.apg.bDivA)),
      dDivA: median(take.map((c) => c.apg.dDivA)),
      agi: median(take.map((c) => c.apg.agi)),
      sutMs: median(take.map((c) => c.sutMs)),
      diastolicPhaseMs: median(take.map((c) => c.diastolicPhaseMs)),
      stiffnessIndex: median(take.map((c) => c.stiffnessIndex)),
      augmentationIndex: median(take.map((c) => c.augmentationIndex)),
      dicroticDepth: median(take.map((c) => c.dicroticDepth)),
      areaRatio: median(take.map((c) => c.areaRatio)),
      pw50Ms: median(take.map((c) => c.pw50Ms)),
      kValue: median(take.map((c) => c.kValue)),
      vMax: median(take.map((c) => c.vMax)),
      harmonicDistortion: median(take.map((c) => c.harmonicDistortion)),
    };
  }

  private assessFeatureQuality(f: PwaMedianFeatures, cycleCount: number): number {
    let score = 0;
    score += Math.min(30, cycleCount * 2);
    if (f.sutMs > 40 && f.sutMs < 400) score += 18;
    if (f.diastolicPhaseMs > 50 && f.diastolicPhaseMs < 800) score += 15;
    if (f.stiffnessIndex > 0.5 && f.stiffnessIndex < 25) score += 12;
    if (f.augmentationIndex > 2 && f.augmentationIndex < 45) score += 10;
    if (f.dicroticDepth > 0 && f.dicroticDepth < 0.8) score += 8;
    if (f.pw50Ms > 60 && f.pw50Ms < 600) score += 7;
    if (f.harmonicDistortion > 0.05 && f.harmonicDistortion < 1) score += 5;
    return Math.min(100, score);
  }

  reset(): void {
    this.lastSBP = 0;
    this.lastDBP = 0;
    this.cycleBuffer = [];
    this.framesSinceLastEmit = 0;
    this.lastConfidence = 'INSUFFICIENT';
    this.staleFrames = 0;
    this.estimateHistory = [];
    this.lastIndices = { resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0 };
    this.lastMeasuredIndices = { resistanceIndex: 0, complianceIndex: 0, reflectionIndex: 0 };
    this.lastCalibrationWeight = 0;
    this.lastPressureQuality = 1;
  }

}
