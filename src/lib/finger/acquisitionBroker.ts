import type { AcquisitionLabEvent } from './acquisitionLabEvents';
import {
  createBioMindAcquisitionProbe,
  type AcquisitionProbe,
  type AcquisitionSnapshot,
} from './acquisitionProbe';

export interface BioMindAcquisitionResult {
  requestId: number;
  applied: boolean;
  reason: 'applied' | 'inactive' | 'busy' | 'cooldown' | 'invalid' | 'limit' | 'not_authorized' | 'stopped';
}

interface AcquisitionProcessor {
  setAcquisitionAssistEnabled(enabled: boolean): void;
  takeAcquisitionSnapshot(): AcquisitionSnapshot | null | undefined;
  tryAcquisitionProbe(probe: AcquisitionProbe): boolean;
}

const BIOMIND_MAX_PROBES = 3;
const BIOMIND_PROBE_COOLDOWN_MS = 15_000;

/**
 * Arbitrates explicit BioMind region suggestions against the deterministic DSP.
 * The processor keeps the final authority: a proposal only reseeds the ROI when
 * the current snapshot still shows supported, fresh, off-anchor tissue.
 */
export class AcquisitionBroker {
  private active = false;
  private requestId = 0;
  private pendingBioMindProposal: { requestId: number; region: number; observedAtMs: number } | null = null;
  private lastBioMindRequestId = 0;
  private bioMindProbeCount = 0;
  private lastBioMindProbeAtMs: number | null = null;

  constructor(
    private readonly processor: AcquisitionProcessor,
    private readonly record?: (event: AcquisitionLabEvent) => void,
    private readonly reportBioMindResult?: (result: BioMindAcquisitionResult) => void,
  ) {}

  start(): void {
    if (!this.active) {
      this.bioMindProbeCount = 0;
      this.lastBioMindProbeAtMs = null;
    }
    this.active = true;
    this.processor.setAcquisitionAssistEnabled(true);
  }

  stop(): void {
    this.active = false;
    if (this.pendingBioMindProposal) {
      this.reportBioMindResult?.({
        requestId: this.pendingBioMindProposal.requestId,
        applied: false,
        reason: 'stopped',
      });
      this.pendingBioMindProposal = null;
    }
    this.processor.setAcquisitionAssistEnabled(false);
  }

  submitBioMindRegion(requestId: number, region: number, observedAtMs: number): void {
    if (!Number.isSafeInteger(requestId) || requestId <= this.lastBioMindRequestId ||
        !Number.isInteger(region) || region < 0 || region > 3 || !Number.isFinite(observedAtMs)) {
      this.reportBioMindResult?.({ requestId, applied: false, reason: 'invalid' });
      return;
    }
    this.lastBioMindRequestId = requestId;

    if (!this.active) {
      this.reportBioMindResult?.({ requestId, applied: false, reason: 'inactive' });
      return;
    }
    if (this.bioMindProbeCount >= BIOMIND_MAX_PROBES) {
      this.reportBioMindResult?.({ requestId, applied: false, reason: 'limit' });
      return;
    }
    if (this.pendingBioMindProposal) {
      this.reportBioMindResult?.({ requestId, applied: false, reason: 'busy' });
      return;
    }
    this.pendingBioMindProposal = { requestId, region, observedAtMs };
  }

  afterFrame(recording = false): void {
    if (!recording && !this.active) return;

    try {
      const snapshot = this.processor.takeAcquisitionSnapshot();
      if (!snapshot) return;

      const requestId = ++this.requestId;
      if (recording) this.record?.({ type: 'observation', requestId, snapshot });
      if (this.active) this.applyBioMindProposal(snapshot, requestId);
    } catch {
      this.stop();
    }
  }

  private applyBioMindProposal(snapshot: AcquisitionSnapshot, observationRequestId: number): boolean {
    const proposal = this.pendingBioMindProposal;
    if (!proposal) return false;
    this.pendingBioMindProposal = null;

    if (this.bioMindProbeCount >= BIOMIND_MAX_PROBES) {
      this.reportBioMindResult?.({ requestId: proposal.requestId, applied: false, reason: 'limit' });
      return false;
    }
    if (this.lastBioMindProbeAtMs !== null &&
        snapshot.timestamp - this.lastBioMindProbeAtMs < BIOMIND_PROBE_COOLDOWN_MS) {
      this.reportBioMindResult?.({ requestId: proposal.requestId, applied: false, reason: 'cooldown' });
      return false;
    }

    const probe = createBioMindAcquisitionProbe(snapshot, proposal.region, proposal.observedAtMs);
    if (!probe) {
      this.reportBioMindResult?.({ requestId: proposal.requestId, applied: false, reason: 'not_authorized' });
      return false;
    }

    this.record?.({ type: 'proposal', requestId: observationRequestId, probe });
    const applied = this.processor.tryAcquisitionProbe(probe);
    this.record?.({ type: 'application', requestId: observationRequestId, probe, applied });
    if (!applied) {
      this.reportBioMindResult?.({ requestId: proposal.requestId, applied: false, reason: 'not_authorized' });
      return false;
    }

    this.bioMindProbeCount++;
    this.lastBioMindProbeAtMs = snapshot.timestamp;
    this.reportBioMindResult?.({ requestId: proposal.requestId, applied: true, reason: 'applied' });
    return true;
  }
}
