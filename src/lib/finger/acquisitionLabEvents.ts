import type { AcquisitionProbe, AcquisitionSnapshot } from './acquisitionProbe';

export type AcquisitionVariant = 'baseline' | 'biomind';

export interface AcquisitionLabOptions {
  token: number;
  variant: AcquisitionVariant;
}

export type AcquisitionLabEvent =
  | { type: 'frame'; frameId: number; captureTimestamp?: number }
  | { type: 'observation'; requestId: number; snapshot: AcquisitionSnapshot }
  | { type: 'proposal'; requestId: number; probe: AcquisitionProbe }
  | { type: 'application'; requestId: number; probe: AcquisitionProbe; applied: boolean };

export interface AcquisitionLabMessage {
  token: number;
  event: AcquisitionLabEvent;
}
