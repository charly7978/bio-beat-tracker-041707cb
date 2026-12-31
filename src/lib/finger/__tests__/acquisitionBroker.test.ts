import { describe, expect, it, vi } from 'vitest';
import { AcquisitionBroker, type BioMindAcquisitionResult } from '../acquisitionBroker';
import type { AcquisitionOptics } from '../acquisitionOptics';
import type { AcquisitionProbe, AcquisitionSnapshot } from '../acquisitionProbe';
import type { AcquisitionLabEvent } from '../acquisitionLabEvents';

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

function snapshot(timestamp: number, overrides: Partial<AcquisitionSnapshot> = {}): AcquisitionSnapshot {
  return {
    regime: 1,
    timestamp,
    optics: optics(),
    anchor,
    maskedByCamera: false,
    moving: false,
    verified: false,
    ...overrides,
  };
}

function processorFor(current: () => AcquisitionSnapshot | null) {
  return {
    setAcquisitionAssistEnabled: vi.fn(),
    takeAcquisitionSnapshot: () => current(),
    tryAcquisitionProbe: vi.fn((_probe: AcquisitionProbe) => true),
  };
}

describe('AcquisitionBroker BioMind arbitration', () => {
  it('only accepts region proposals while the acquisition assist is active', () => {
    const processor = processorFor(() => snapshot(1000));
    const results: BioMindAcquisitionResult[] = [];
    const broker = new AcquisitionBroker(processor, undefined, (result) => results.push(result));

    broker.submitBioMindRegion(1, 1, 1000);
    expect(results).toContainEqual({ requestId: 1, applied: false, reason: 'inactive' });

    broker.start();
    expect(processor.setAcquisitionAssistEnabled).toHaveBeenCalledWith(true);
    broker.submitBioMindRegion(1, 1, 1000);
    expect(results).toContainEqual({ requestId: 1, applied: false, reason: 'invalid' });
    broker.submitBioMindRegion(2, 4, 1000);
    expect(results).toContainEqual({ requestId: 2, applied: false, reason: 'invalid' });

    broker.stop();
    expect(processor.setAcquisitionAssistEnabled).toHaveBeenLastCalledWith(false);
  });

  it('applies a fresh supported probe, records the exchange, and enforces cooldown and limit', () => {
    let current = snapshot(1000);
    const processor = processorFor(() => current);
    const results: BioMindAcquisitionResult[] = [];
    const events: AcquisitionLabEvent[] = [];
    const broker = new AcquisitionBroker(processor, (event) => events.push(event), (result) => results.push(result));

    broker.start();
    broker.afterFrame(true);
    expect(events.map(event => event.type)).toEqual(['observation']);

    broker.submitBioMindRegion(1, 1, 1000);
    broker.afterFrame();
    expect(processor.tryAcquisitionProbe).toHaveBeenCalledWith({
      regime: 1, timestamp: 1000, region: 1, centroid: { x: 0.76, y: 0.24 },
    });
    expect(results).toContainEqual({ requestId: 1, applied: true, reason: 'applied' });
    expect(events.map(event => event.type)).toEqual(['observation', 'proposal', 'application']);

    current = snapshot(12_000);
    broker.submitBioMindRegion(2, 1, 11_500);
    broker.afterFrame();
    expect(results).toContainEqual({ requestId: 2, applied: false, reason: 'cooldown' });
    expect(processor.tryAcquisitionProbe).toHaveBeenCalledTimes(1);

    current = snapshot(17_000);
    broker.submitBioMindRegion(3, 1, 16_500);
    broker.afterFrame();
    current = snapshot(33_000);
    broker.submitBioMindRegion(4, 1, 32_500);
    broker.afterFrame();
    expect(processor.tryAcquisitionProbe).toHaveBeenCalledTimes(3);

    broker.submitBioMindRegion(5, 1, 33_000);
    expect(results).toContainEqual({ requestId: 5, applied: false, reason: 'limit' });
    expect(processor.tryAcquisitionProbe).toHaveBeenCalledTimes(3);
  });

  it('rejects proposals the current snapshot no longer authorizes', () => {
    let current = snapshot(10_000, { verified: true });
    const processor = processorFor(() => current);
    const results: BioMindAcquisitionResult[] = [];
    const broker = new AcquisitionBroker(processor, undefined, (result) => results.push(result));

    broker.start();
    broker.submitBioMindRegion(1, 1, 9500);
    broker.afterFrame();
    expect(results).toContainEqual({ requestId: 1, applied: false, reason: 'not_authorized' });

    current = snapshot(20_000);
    broker.submitBioMindRegion(2, 1, 1000);
    broker.afterFrame();
    expect(results).toContainEqual({ requestId: 2, applied: false, reason: 'not_authorized' });

    current = snapshot(21_000, { anchor: { x: 0.76, y: 0.24 } });
    broker.submitBioMindRegion(3, 1, 20_000);
    broker.afterFrame();
    expect(results).toContainEqual({ requestId: 3, applied: false, reason: 'not_authorized' });
    expect(processor.tryAcquisitionProbe).not.toHaveBeenCalled();
  });

  it('reports busy while a proposal is pending and stopped when the session ends', () => {
    const processor = processorFor(() => snapshot(5000));
    const results: BioMindAcquisitionResult[] = [];
    const broker = new AcquisitionBroker(processor, undefined, (result) => results.push(result));

    broker.start();
    broker.submitBioMindRegion(1, 1, 4000);
    broker.submitBioMindRegion(2, 1, 4000);
    expect(results).toContainEqual({ requestId: 2, applied: false, reason: 'busy' });

    broker.stop();
    expect(results).toContainEqual({ requestId: 1, applied: false, reason: 'stopped' });
    broker.afterFrame();
    expect(processor.tryAcquisitionProbe).not.toHaveBeenCalled();
  });

  it('records baseline observations without applying any proposal', () => {
    const processor = processorFor(() => snapshot(2000));
    const events: AcquisitionLabEvent[] = [];
    const broker = new AcquisitionBroker(processor, (event) => events.push(event));

    broker.afterFrame(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'observation', snapshot: { timestamp: 2000 } });
    expect(processor.tryAcquisitionProbe).not.toHaveBeenCalled();

    broker.afterFrame();
    expect(events).toHaveLength(1);
  });
});
