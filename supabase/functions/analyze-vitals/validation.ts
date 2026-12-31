export interface VitalSignsInput {
  heartRate?: number;
  spo2?: number;
  systolic?: number;
  diastolic?: number;
  arrhythmiaCount?: number;
  quality: number;
  confidence?: string;
  mode: 'full' | 'alert';
}

export function validateInput(data: unknown): { valid: boolean; error?: string; parsed?: VitalSignsInput } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { valid: false, error: 'Missing request body' };
  }
  const d = data as Record<string, unknown>;
  const bounds = { heartRate: [20, 300], spo2: [50, 100], systolic: [50, 300], diastolic: [30, 200] } as const;
  const parsed: VitalSignsInput = { quality: 0, mode: 'full' };
  if (d.mode !== undefined) {
    if (d.mode !== 'full' && d.mode !== 'alert') return { valid: false, error: 'mode must be full or alert' };
    parsed.mode = d.mode;
  }
  let hasVital = false;
  for (const field of ['heartRate', 'spo2', 'systolic', 'diastolic'] as const) {
    const value = d[field];
    if (value === undefined) continue;
    const [min, max] = bounds[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      return { valid: false, error: `${field} must be a finite number between ${min} and ${max}` };
    }
    parsed[field] = value;
    hasVital = true;
  }
  if (!hasVital) return { valid: false, error: 'At least one vital sign required' };
  if (typeof d.quality !== 'number' || !Number.isFinite(d.quality) || d.quality < 40 || d.quality > 100) {
    return { valid: false, error: 'quality must be a finite number between 40 and 100' };
  }
  parsed.quality = d.quality;
  if (d.arrhythmiaCount !== undefined) {
    if (typeof d.arrhythmiaCount !== 'number' || !Number.isSafeInteger(d.arrhythmiaCount) || d.arrhythmiaCount < 0) {
      return { valid: false, error: 'arrhythmiaCount must be a nonnegative integer' };
    }
    parsed.arrhythmiaCount = d.arrhythmiaCount;
  }
  if (typeof d.confidence === 'string' && ['HIGH', 'MEDIUM', 'LOW', 'INVALID', 'INSUFFICIENT'].includes(d.confidence)) {
    parsed.confidence = d.confidence;
  }
  return { valid: true, parsed };
}