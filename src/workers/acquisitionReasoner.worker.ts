import {
  AcquisitionReasoner,
  type AcquisitionPrior,
  type AcquisitionProbe,
  type AcquisitionSnapshot,
} from '../lib/finger/acquisitionReasoner';

type Request =
  | { type: 'observe'; requestId: number; data: AcquisitionSnapshot }
  | { type: 'probeApplied'; data: AcquisitionProbe }
  | { type: 'prior'; data: AcquisitionPrior };

const reasoner = new AcquisitionReasoner();

self.onmessage = (event: MessageEvent<Request>) => {
  const request = event.data;
  if (request.type === 'prior') {
    reasoner.setPrior(request.data);
    return;
  }
  if (request.type === 'probeApplied') {
    reasoner.confirm(request.data);
    return;
  }
  const probe = reasoner.observe(request.data);
  self.postMessage({ type: 'evaluated', requestId: request.requestId, data: { probe, prior: reasoner.takePriorUpdate(), outcome: reasoner.takeTrialOutcome() } });
};
