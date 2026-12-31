import AcquisitionReasonerWorker from '../../workers/acquisitionReasoner.worker?worker';
import type { AcquisitionLabEvent, AcquisitionTrialOutcome } from './acquisitionLabEvents';
import {
  ACQUISITION_PROBE_TTL_MS,
  type AcquisitionPrior,
  type AcquisitionProbe,
  type AcquisitionSnapshot,
} from './acquisitionReasoner';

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

  constructor(
    private readonly processor: AcquisitionProcessor,
    private readonly record?: (event: AcquisitionLabEvent) => void,
  ) {}

  start(): void {
    this.active = true;
  }

  stop(): void {
    this.active = false;
    this.clearPending();
    this.queuedVerification = null;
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

  afterFrame(recording = false): void {
    if (!recording && (!this.active || this.pending)) return;

    try {
      const worker = this.active ? this.worker ?? this.openWorker() : null;
      const snapshot = this.processor.takeAcquisitionSnapshot();
      if (!snapshot) return;

      const requestId = ++this.requestId;
      if (recording) this.record?.({ type: 'observation', requestId, snapshot });
      if (!worker) return;
      if (this.pending) {
        if (snapshot.verified) this.queuedVerification = { requestId, snapshot };
        return;
      }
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

        const probe = reply.data?.probe;
        if (probe) {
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

  private clearPending(): void {
    if (!this.pending) return;
    clearTimeout(this.pending.timeout);
    this.pending = null;
  }
}
