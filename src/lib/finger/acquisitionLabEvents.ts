import type { AcquisitionProbe, AcquisitionSnapshot } from './acquisitionReasoner';

export type AcquisitionVariant = 'baseline' | 'assisted';

export interface AcquisitionLabOptions {
  token: number;
  variant: AcquisitionVariant;
}

export interface AcquisitionTrialOutcome {
  probe: AcquisitionProbe;
  verdict: 'verified' | 'not_recovered' | 'inconclusive';
  rollback?: 'restored' | 'skipped';
}

export type AcquisitionLabEvent =
  | { type: 'frame'; frameId: number; captureTimestamp?: number }
  | { type: 'observation'; requestId: number; snapshot: AcquisitionSnapshot }
  | { type: 'proposal'; requestId: number; probe: AcquisitionProbe }
  | { type: 'application'; requestId: number; probe: AcquisitionProbe; applied: boolean }
  | { type: 'outcome'; requestId: number; result: AcquisitionTrialOutcome };

export interface AcquisitionLabMessage {
  token: number;
  event: AcquisitionLabEvent;
}
