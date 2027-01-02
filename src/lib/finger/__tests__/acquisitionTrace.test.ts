import { describe, expect, it } from 'vitest';
import type { AcquisitionProbe, AcquisitionSnapshot } from '../acquisitionReasoner';
import type { AcquisitionQuadrantOptics } from '../acquisitionOptics';
import { ACQUISITION_TRACE_MAX_EVENTS, AcquisitionTraceRecorder } from '../acquisitionTrace';

const region = (): AcquisitionQuadrantOptics => ({
  sampledPixels: 50, tissuePixels: 35, tissueRatio: 0.7, meanRed: 132.5, meanGreen: 60,
  clippedRatio: 0, underexposedRatio: 0.1, centroid: { x: 0.75, y: 0.25 },
});

const observation = (timestamp: number): AcquisitionSnapshot => ({
  regime: 2, timestamp, optics: { quadrants: [region(), region(), region(), region()] },
  anchor: { x: 0.25, y: 0.25 }, maskedByCamera: false, moving: false, verified: false,
});

const proposal = (timestamp: number): AcquisitionProbe => ({
  regime: 2, timestamp, region: 1, centroid: { x: 0.75, y: 0.25 },
});

describe('AcquisitionTraceRecorder', () => {
  it('requires opt-in and exports attempted sessions even when no finger or camera was observed', () => {
    const recorder = new AcquisitionTraceRecorder();
    recorder.recordObservation(0, observation(100), 100);
    expect(recorder.finish('camera_error', 200)).toBeNull();
    expect(recorder.exportJson()).toBeNull();

    recorder.start('baseline', 100);
    expect(recorder.finish('camera_error', 200)).toEqual({
      format: 'bio-beat-acquisition@1', variant: 'baseline', endReason: 'camera_error', durationMs: 100,
      referenceAvailable: false, frames: { acked: 0, timed: 0, gapsOver100Ms: 0 }, events: [], droppedEvents: 0,
    });
    recorder.start('assisted', 300);
    recorder.markCameraReady(320);
    recorder.recordFrameAck(0, 340, 350);
    const trace = recorder.finish('timeout', 420);
    expect(trace?.cameraReadyMs).toBe(20);
    expect(trace?.frames.acked).toBe(1);
    expect(trace?.firstSignal).toBeUndefined();
  });

  it('records router confirmation once and never infers it from a model observation', () => {
    const recorder = new AcquisitionTraceRecorder();
    recorder.start('assisted', 100);
    recorder.recordObservation(0, { ...observation(105), verified: true, verifiedRegion: 1 }, 110);
    expect(recorder.finish('stopped', 125)?.firstSignal).toBeUndefined();
    recorder.start('assisted', 130);
    recorder.markSignalConfirmed(0, 150);
    recorder.markSignalConfirmed(2, 155);
    expect(recorder.finish('completed', 170)?.firstSignal).toEqual({ atMs: 20, epoch: 0 });
  });

  it('counts unique acknowledgements and only computes gaps between available, monotone capture times', () => {
    const recorder = new AcquisitionTraceRecorder();
    recorder.start('baseline', 50);
    recorder.recordFrameAck(0, 60, 65);
    recorder.recordFrameAck(0, 68, 70);
    recorder.recordFrameAck(1, 180, 185);
    recorder.recordFrameAck(2, undefined, 190);
    recorder.recordFrameAck(3, 170, 195);
    recorder.recordFrameAck(4, 240, 245);
    expect(recorder.finish('stopped', 260)?.frames).toEqual({
      acked: 5, timed: 3, firstAckMs: 15, lastAckMs: 195, maxCaptureGapMs: 120, gapsOver100Ms: 1,
    });
  });

  it('normalizes monotonic timestamps and requires matching observation, proposal, and applied probe', () => {
    const recorder = new AcquisitionTraceRecorder();
    recorder.start('assisted', 100);
    const probe = proposal(110);
    recorder.recordProbe(2, probe, 111);
    recorder.recordObservation(2, { ...observation(110), interruptedAt: 102 }, 112);
    recorder.recordProbe(2, { ...probe, regime: 1 }, 112);
    recorder.recordProbe(2, probe, 113);
    recorder.recordApplication(2, { ...probe, timestamp: 100 }, true, 113);
    recorder.recordOutcome(2, probe, 'verified', 114);
    recorder.recordApplication(2, probe, true, 115);
    recorder.recordObservation(3, observation(100), 116);
    recorder.recordOutcome(2, probe, 'not_recovered', 113);
    recorder.recordOutcome(2, probe, 'not_recovered', 140);
    recorder.recordOutcome(2, probe, 'inconclusive', 141);
    const trace = recorder.finish('timeout', 150);
    expect(trace?.events.map(({ type, atMs }) => [type, atMs])).toEqual([
      ['observation', 12], ['proposal', 13], ['application', 15], ['outcome', 40],
    ]);
    expect(trace?.events[0]).toMatchObject({ requestId: 2, snapshot: { timestamp: 10, regime: 2, interruptedAt: 2 } });
    expect(trace?.events[3]).toMatchObject({ requestId: 2, probe: { timestamp: 10, regime: 2 }, outcome: 'not_recovered' });
  });

  it('copies only the known optical fields and clears active and completed data', () => {
    const recorder = new AcquisitionTraceRecorder();
    recorder.start('assisted', 100);
    const source = { ...observation(100), userId: 'identifier', rawPixels: [1, 2, 3], healthHistory: { x: 1 } };
    const rawQuadrant = Object.assign(source.optics.quadrants[0], { serial: 'camera-serial' });
    recorder.recordObservation(0, source, 120);
    rawQuadrant.meanRed = 0;
    const trace = recorder.finish('stopped', 130);
    expect(trace?.events[0]).toMatchObject({ snapshot: { timestamp: 0 } });
    expect(JSON.parse(recorder.exportJson()!).events[0].snapshot.optics.quadrants[0].meanRed).toBe(132.5);
    expect(recorder.exportJson()).not.toMatch(/rawPixels|healthHistory|identifier|camera-serial/);
    expect(Object.isFrozen(trace?.events[0])).toBe(true);
    expect(Object.isFrozen(trace)).toBe(true);
    recorder.start('baseline', 150);
    recorder.clear();
    expect(recorder.isActive).toBe(false);
    expect(recorder.completedTrace).toBeNull();
  });

  it('stops growing at the event limit and retains frame and end metrics', () => {
    const recorder = new AcquisitionTraceRecorder();
    recorder.start('baseline', 100);
    for (let id = 0; id <= ACQUISITION_TRACE_MAX_EVENTS; id++) {
      recorder.recordObservation(id, observation(110 + id), 111 + id);
    }
    const at = 112 + ACQUISITION_TRACE_MAX_EVENTS;
    recorder.recordFrameAck(0, at, at);
    const trace = recorder.finish('stopped', at);
    expect(trace?.events).toHaveLength(ACQUISITION_TRACE_MAX_EVENTS);
    expect(trace?.droppedEvents).toBe(1);
    expect(trace?.frames.acked).toBe(1);
    expect(trace?.durationMs).toBe(at - 100);
  });
});
