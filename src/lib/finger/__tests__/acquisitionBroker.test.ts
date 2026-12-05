import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcquisitionBroker, type BioMindAcquisitionResult } from '../acquisitionBroker';
import type { AcquisitionOptics } from '../acquisitionOptics';
import type { AcquisitionProbe, AcquisitionSnapshot } from '../acquisitionReasoner';

const workerHarness: { instances: unknown[] } = { instances: [] };

interface TestWorker {
  onmessage: ((event: MessageEvent) => void) | null;
  posted: unknown[];
}

class MockWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  posted: unknown[] = [];

  constructor(..._args: unknown[]) {
    workerHarness.instances.push(this);
  }

  postMessage(data: unknown): void {
    this.posted.push(data);
  }

  terminate(): void {}
}

const anchor = { x: 0.5, y: 0.5 };

function optics(): AcquisitionOptics {
  const centroids = [
    { x: 0.24, y: 0.24 }, { x: 0.76, y: 0.24 },
    { x: 0.24, y: 0.76 }, { x: 0.76, y: 0.76 },
  ];
  return {
    quadrants: centroids.map((centroid) => ({
      sampledPixels: 100,
      tissuePixels: 80,
      tissueRatio: 0.8,
      meanRed: 180,
      meanGreen: 85,
      clippedRatio: 0,
      underexposedRatio: 0,
      centroid,
    })),
  };
}

function snapshot(timestamp: number): AcquisitionSnapshot {
  return {
    regime: 1,
    timestamp,
    optics: optics(),
    anchor,
    maskedByCamera: false,
    moving: false,
    verified: false,
  };
}

function reply(worker: TestWorker, requestId: number, outcome?: { probe: AcquisitionProbe; verdict: 'recovered' }): void {
  worker.onmessage?.({
    data: { type: 'evaluated', requestId, data: outcome ? { outcome } : {} },
  } as MessageEvent);
}

describe('AcquisitionBroker BioMind arbitration', () => {
  beforeEach(() => {
    workerHarness.instances.length = 0;
    vi.stubGlobal('Worker', MockWorker);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('enforces a cooldown after a prior probe has been resolved', () => {
    let current = snapshot(1000);
    const tryAcquisitionProbe = vi.fn(() => true);
    const results: BioMindAcquisitionResult[] = [];
    const processor = {
      setAcquisitionAssistEnabled: vi.fn(),
      takeAcquisitionSnapshot: () => current,
      tryAcquisitionProbe,
      restoreAcquisitionProbe: vi.fn(() => true),
    };
    const broker = new AcquisitionBroker(processor, undefined, (result) => results.push(result));
    broker.start();
    broker.afterFrame();

    const worker = workerHarness.instances[0] as TestWorker;
    broker.submitBioMindRegion(1, 1, 1000);
    reply(worker, 1);

    expect(tryAcquisitionProbe).toHaveBeenCalledWith({
      regime: 1, timestamp: 1000, region: 1, centroid: { x: 0.76, y: 0.24 },
    });
    expect(results).toContainEqual({ requestId: 1, applied: true, reason: 'applied' });

    current = snapshot(12_000);
    broker.afterFrame();
    const firstProbe = tryAcquisitionProbe.mock.calls[0][0];
    reply(worker, 3, { probe: firstProbe, verdict: 'recovered' });
    broker.afterFrame();
    broker.submitBioMindRegion(2, 1, 11_500);
    reply(worker, 4);

    expect(results).toContainEqual({ requestId: 2, applied: false, reason: 'cooldown' });
    expect(tryAcquisitionProbe).toHaveBeenCalledTimes(1);
    broker.stop();
  });
});
