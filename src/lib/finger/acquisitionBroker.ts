import AcquisitionReasonerWorker from '../../workers/acquisitionReasoner.worker?worker';
import type { AcquisitionLabEvent, AcquisitionTrialOutcome } from './acquisitionLabEvents';
import {
  ACQUISITION_PROBE_TTL_MS,
  createBioMindAcquisitionProbe,
  type AcquisitionPrior,
  type AcquisitionProbe,
  type AcquisitionSnapshot,
} from './acquisitionReasoner';

export interface BioMindAcquisitionResult {
  requestId: number;
  applied: boolean;
  reason: 'applied' | 'inactive' | 'busy' | 'cooldown' | 'invalid' | 'limit' | 'not_authorized' | 'stopped';
}

interface AcquisitionProcessor {
  setAcquisitionAssistEnabled(enabled: boolean): void;
  takeAcquisitionSnapshot(): AcquisitionSnapshot | null | undefined;
  tryAcquisitionProbe(probe: AcquisitionProbe): boolean;
  restoreAcquisitionProbe(probe: AcquisitionProbe): boolean;
}

interface AcquisitionEvaluation {
  type: 'evaluated';
  requestId: number;
  data?: { probe?: AcquisitionProbe; prior?: AcquisitionPrior; outcome?: AcquisitionTrialOutcome };
}

const EVALUATION_TIMEOUT_MS = 1500;
const BIOMIND_MAX_PROBES = 3;
const BIOMIND_PROBE_COOLDOWN_MS = 15_000;

/** Sends current optical evidence to the accessory worker without queuing frames. */
export class AcquisitionBroker {
  private active = false;
  private worker: Worker | null = null;
  // Only relative evidence. Retained while this app session lives.
  private prior: AcquisitionPrior | undefined;
  private requestId = 0;
  private pending: {
    id: number;
    timeout: ReturnType<typeof setTimeout>;
    sentAt: number;
    verified: boolean;
  } | null = null;
  private applied: { requestId: number; probe: AcquisitionProbe } | null = null;
  private queuedVerification: { requestId: number; snapshot: AcquisitionSnapshot } | null = null;
  private latestSnapshot: AcquisitionSnapshot | null = null;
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
  }

  stop(): void {
    this.active = false;
    this.clearPending();
    this.queuedVerification = null;
    this.latestSnapshot = null;
    if (this.pendingBioMindProposal) {
      this.reportBioMindResult?.({
        requestId: this.pendingBioMindProposal.requestId,
        applied: false,
        reason: 'stopped',
      });
      this.pendingBioMindProposal = null;
    }
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();
    if (this.applied) {
      const { requestId, probe } = this.applied;
      this.record?.({ type: 'outcome', requestId, result: { probe, verdict: 'inconclusive' } });
      this.applied = null;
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
    if (this.pendingBioMindProposal || this.applied) {
      this.reportBioMindResult?.({ requestId, applied: false, reason: 'busy' });
      return;
    }
    this.pendingBioMindProposal = { requestId, region, observedAtMs };

    if (!this.pending && this.worker && this.latestSnapshot) {
      this.applyBioMindProposal(this.worker, this.latestSnapshot);
    }
  }

  afterFrame(recording = false): void {
    if (!recording && !this.active) return;

    try {
      const worker = this.active ? this.worker ?? this.openWorker() : null;
      const snapshot = this.processor.takeAcquisitionSnapshot();
      if (!snapshot) return;
      this.latestSnapshot = snapshot;

      const requestId = ++this.requestId;
      if (recording) this.record?.({ type: 'observation', requestId, snapshot });
      if (!worker) return;
      if (this.pending) {
        if (snapshot.verified) this.queuedVerification = { requestId, snapshot };
        return;
      }
      this.applyBioMindProposal(worker, snapshot);
      this.send(worker, requestId, snapshot);
    } catch {
      this.stop();
    }
  }

  private send(worker: Worker, requestId: number, snapshot: AcquisitionSnapshot): void {
    const timeout = setTimeout(() => {
      if (this.worker === worker && this.pending?.id === requestId) this.stop();
    }, EVALUATION_TIMEOUT_MS);
    this.pending = { id: requestId, timeout, sentAt: performance.now(), verified: snapshot.verified };
    worker.postMessage({ type: 'observe', requestId, data: snapshot });
  }

  private openWorker(): Worker | null {
    if (typeof Worker === 'undefined') {
      this.stop();
      return null;
    }

    const worker = new AcquisitionReasonerWorker();
    if (this.prior) worker.postMessage({ type: 'prior', data: this.prior });
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<AcquisitionEvaluation>) => {
      const reply = event.data;
      if (
        this.worker !== worker || this.pending === null ||
        reply?.type !== 'evaluated' || reply.requestId !== this.pending.id
      ) return;

      const { id, sentAt, verified } = this.pending;
      this.clearPending();
      if (reply.data?.prior) this.prior = reply.data.prior;

      try {
        const result = reply.data?.outcome;
        let restored = false;
        if (result && this.applied?.probe.timestamp === result.probe.timestamp &&
            this.applied.probe.regime === result.probe.regime) {
          if (result.verdict === 'not_recovered') {
            restored = performance.now() - sentAt <= ACQUISITION_PROBE_TTL_MS &&
              this.processor.restoreAcquisitionProbe(result.probe);
            result.rollback = restored ? 'restored' : 'skipped';
          }
          this.record?.({ type: 'outcome', requestId: this.applied.requestId, result });
          this.applied = null;
        }
        if (verified) {
          this.stop();
          return;
        }

        const bioMindApplied = this.latestSnapshot
          ? this.applyBioMindProposal(worker, this.latestSnapshot)
          : false;
        const probe = reply.data?.probe;
        if (probe && !bioMindApplied) {
          this.record?.({ type: 'proposal', requestId: id, probe });
          const applied = !restored && performance.now() - sentAt <= ACQUISITION_PROBE_TTL_MS &&
            this.processor.tryAcquisitionProbe(probe);
          this.record?.({ type: 'application', requestId: id, probe, applied });
          if (applied) {
            this.applied = { requestId: id, probe };
            worker.postMessage({ type: 'probeApplied', data: probe });
          }
        }
        if (this.queuedVerification) {
          const queued = this.queuedVerification;
          this.queuedVerification = null;
          this.send(worker, queued.requestId, queued.snapshot);
        }
      } catch {
        this.stop();
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      if (this.worker === worker) this.stop();
    };
    worker.onmessageerror = () => {
      if (this.worker === worker) this.stop();
    };
    this.processor.setAcquisitionAssistEnabled(true);
    return worker;
  }

  private applyBioMindProposal(worker: Worker, snapshot: AcquisitionSnapshot): boolean {
    const proposal = this.pendingBioMindProposal;
    if (!proposal) return false;
    this.pendingBioMindProposal = null;

    if (this.bioMindProbeCount >= BIOMIND_MAX_PROBES) {
      this.reportBioMindResult?.({
        requestId: proposal.requestId,
        applied: false,
        reason: 'limit',
      });
      return false;
    }
    if (this.lastBioMindProbeAtMs !== null &&
        snapshot.timestamp - this.lastBioMindProbeAtMs < BIOMIND_PROBE_COOLDOWN_MS) {
      this.reportBioMindResult?.({
        requestId: proposal.requestId,
        applied: false,
        reason: 'cooldown',
      });
      return false;
    }

    const probe = createBioMindAcquisitionProbe(snapshot, proposal.region, proposal.observedAtMs);
    const applied = !!probe && this.processor.tryAcquisitionProbe(probe);
    if (!probe || !applied) {
      this.reportBioMindResult?.({
        requestId: proposal.requestId,
        applied: false,
        reason: 'not_authorized',
      });
      return false;
    }

    const requestId = ++this.requestId;
    this.applied = { requestId, probe };
    this.bioMindProbeCount++;
    this.lastBioMindProbeAtMs = snapshot.timestamp;
    worker.postMessage({ type: 'probeApplied', data: probe });
    this.reportBioMindResult?.({ requestId: proposal.requestId, applied: true, reason: 'applied' });
    return true;
  }

  private clearPending(): void {
    if (!this.pending) return;
    clearTimeout(this.pending.timeout);
    this.pending = null;
  }
}
