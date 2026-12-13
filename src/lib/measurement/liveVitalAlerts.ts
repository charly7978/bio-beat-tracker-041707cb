import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import { interpretMeasurement, type VitalReading } from '@/lib/sanity/measurementInterpreter';
import { evaluateEscalation, type EscalationLevel } from '@/lib/sanity/escalationPolicy';

const E = VITAL_THRESHOLDS.ESCALATION;
const ABNORMAL_TRIGGERS = new Set([
  'BP_EXTREME', 'BP_HIGH', 'BP_ELEVATED', 'BP_LOW',
  'SPO2_CRITICAL', 'SPO2_LOW', 'SPO2_BELOW_USUAL',
  'HR_EXTREME', 'HR_LOW', 'HR_HIGH',
]);

export interface LiveAlertReading {
  id: 'heartRate' | 'spo2' | 'bloodPressure';
  label: string;
  unit: string;
  value: number | { systolic: number; diastolic: number };
}

export interface LiveVitalAlert {
  signature: string;
  level: EscalationLevel;
  title: string;
  message: string;
  triggers: string[];
  readings: LiveAlertReading[];
  observedAt: number;
}

export interface LiveAlertObservation {
  alert: LiveVitalAlert | null;
  /** Alerta nueva que necesita consejo de IA; se emite una vez por sesión y firma. */
  request: LiveVitalAlert | null;
}

function readingsFor(vitals: VitalSignsResult, triggers: string[]): LiveAlertReading[] {
  const readings: LiveAlertReading[] = [];
  if (triggers.some(t => t.startsWith('HR_')) && typeof vitals.heartRate.value === 'number') {
    readings.push({ id: 'heartRate', label: 'Pulso', value: vitals.heartRate.value, unit: 'BPM' });
  }
  if (triggers.some(t => t.startsWith('SPO2_')) && typeof vitals.spo2.value === 'number') {
    readings.push({ id: 'spo2', label: 'Oxígeno', value: vitals.spo2.value, unit: '%' });
  }
  const bp = vitals.bloodPressure.value;
  if (triggers.some(t => t.startsWith('BP_')) && bp) {
    readings.push({ id: 'bloodPressure', label: 'Presión', value: { ...bp }, unit: 'mmHg' });
  }
  return readings;
}

/** Interpreta únicamente valores publicables; la falta de una señal no es una alerta clínica. */
export function deriveLiveVitalAlert(vitals: VitalSignsResult, signalQuality: number): Omit<LiveVitalAlert, 'observedAt'> | null {
  if (!Number.isFinite(signalQuality) || signalQuality < E.LIVE_MIN_QUALITY) return null;
  const record: Record<string, VitalReading | undefined> = {
    heartRate: vitals.heartRate,
    spo2: vitals.spo2,
    bloodPressure: vitals.bloodPressure,
    respiration: vitals.respiration,
    arrhythmia: vitals.arrhythmia,
  };
  const interpretation = interpretMeasurement({ vitals: record, signalQuality });
  if (interpretation.level === 'NONE') return null;
  const decision = evaluateEscalation(record, interpretation);
  const triggers = decision.triggers.filter(trigger => ABNORMAL_TRIGGERS.has(trigger));
  if (triggers.length === 0) return null;
  const readings = readingsFor(vitals, triggers);
  if (readings.length === 0) return null;

  const urgent = decision.level === 'URGENT_MEDICAL_EVALUATION' || decision.level === 'EMERGENCY_SERVICES';
  return {
    signature: `${decision.policyVersion}:${decision.level}:${triggers.slice().sort().join(',')}`,
    level: decision.level,
    title: urgent ? 'Lectura que requiere atención' : 'Valor fuera del rango habitual',
    message: decision.message,
    triggers,
    readings,
  };
}

/** Persistencia e histéresis fuera de React: una oscilación aislada nunca llama a la IA. */
export class LiveAlertTracker {
  private candidateSignature: string | null = null;
  private candidateSince = 0;
  private lastAbnormalAt = 0;
  private active: LiveVitalAlert | null = null;
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private readonly requested = new Set<string>();

  observe(vitals: VitalSignsResult, signalQuality: number, now: number): LiveAlertObservation {
    const next = deriveLiveVitalAlert(vitals, signalQuality);
    if (!next) {
      this.candidateSignature = null;
      if (this.active && now - this.lastAbnormalAt >= E.LIVE_EXIT_MS) this.active = null;
      return { alert: this.active, request: null };
    }

    this.lastAbnormalAt = now;
    if (this.candidateSignature !== next.signature) {
      this.candidateSignature = next.signature;
      this.candidateSince = now;
    }
    if (this.active?.signature === next.signature) {
      this.active = { ...next, observedAt: this.active.observedAt };
      return { alert: this.active, request: null };
    }
    if (now - this.candidateSince < E.LIVE_ENTER_MS) {
      return { alert: this.active, request: null };
    }

    this.active = { ...next, observedAt: now };
    if (this.requested.has(next.signature) || now - this.lastRequestAt < E.LIVE_AI_COOLDOWN_MS) {
      return { alert: this.active, request: null };
    }
    this.requested.add(next.signature);
    this.lastRequestAt = now;
    return { alert: this.active, request: this.active };
  }

  reset(): void {
    this.candidateSignature = null;
    this.candidateSince = 0;
    this.lastAbnormalAt = 0;
    this.active = null;
    this.lastRequestAt = Number.NEGATIVE_INFINITY;
    this.requested.clear();
  }
}
