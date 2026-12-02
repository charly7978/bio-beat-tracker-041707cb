/**
 * Registro de lo que la cámara aceptó de verdad, por fase de negociación.
 * Una constraint enviada no prueba nada: solo cuenta lo que confirma
 * `getSettings()` después de aplicarla. Guarda el último resultado por control
 * (tamaño acotado por la cantidad de controles, no por la duración de la sesión).
 */
export type CameraPhase = 'stream' | 'stabilize' | 'torch' | 'lock' | 'resume';
/** verified: settings lo confirman · unverified: aceptado sin confirmación · rejected: el driver lo rechazó. */
export type ConstraintOutcome = 'verified' | 'unverified' | 'rejected';
export type ConstraintValue = string | number | boolean;

export interface ConstraintLedgerEntry {
  phase: CameraPhase;
  control: string;
  requested: ConstraintValue;
  actual: ConstraintValue | null;
  outcome: ConstraintOutcome;
  attempts: number;
}

export class ConstraintLedger {
  private readonly entries = new Map<string, ConstraintLedgerEntry>();

  record(phase: CameraPhase, control: string, requested: ConstraintValue, actual: unknown, outcome: ConstraintOutcome): void {
    const previous = this.entries.get(control);
    this.entries.set(control, {
      phase, control, requested, outcome,
      actual: typeof actual === 'string' || typeof actual === 'number' || typeof actual === 'boolean' ? actual : null,
      attempts: (previous?.attempts ?? 0) + 1,
    });
  }

  snapshot(): ConstraintLedgerEntry[] {
    return Array.from(this.entries.values(), entry => ({ ...entry }));
  }

  clear(): void { this.entries.clear(); }
}

export interface CameraSupportFlags {
  capabilitiesAvailable: boolean;
  torch: boolean;
  frameRate: boolean;
  exposureContinuous: boolean;
  exposureManual: boolean;
  exposureCompensation: boolean;
  exposureTime: boolean;
  iso: boolean;
  whiteBalanceContinuous: boolean;
  whiteBalanceManual: boolean;
  colorTemperature: boolean;
  focusManual: boolean;
  focusDistance: boolean;
}

function hasMode(value: unknown, mode: string): boolean {
  return Array.isArray(value) && value.includes(mode);
}
function hasRange(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const { min, max } = value as { min?: unknown; max?: unknown };
  return typeof min === 'number' && typeof max === 'number' && Number.isFinite(min) && Number.isFinite(max) && max > min;
}

/** Flags por dispositivo derivados SOLO de `getCapabilities()` de la track activa. */
export function deriveSupportFlags(capabilities: Record<string, unknown> | null | undefined): CameraSupportFlags {
  const caps = capabilities ?? {};
  return {
    capabilitiesAvailable: Object.keys(caps).length > 0,
    torch: caps.torch === true,
    frameRate: hasRange(caps.frameRate),
    exposureContinuous: hasMode(caps.exposureMode, 'continuous'),
    exposureManual: hasMode(caps.exposureMode, 'manual'),
    exposureCompensation: hasRange(caps.exposureCompensation),
    exposureTime: hasRange(caps.exposureTime),
    iso: hasRange(caps.iso),
    whiteBalanceContinuous: hasMode(caps.whiteBalanceMode, 'continuous'),
    whiteBalanceManual: hasMode(caps.whiteBalanceMode, 'manual'),
    colorTemperature: hasRange(caps.colorTemperature),
    focusManual: hasMode(caps.focusMode, 'manual'),
    focusDistance: hasRange(caps.focusDistance),
  };
}
