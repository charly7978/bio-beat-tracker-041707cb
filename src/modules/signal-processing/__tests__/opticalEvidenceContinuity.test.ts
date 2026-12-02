import { afterEach, describe, expect, it, vi } from 'vitest';
import { PPGSignalProcessor } from '../PPGSignalProcessor';
import { AdaptivePixelRoi } from '../../../lib/signal/adaptivePixelRoi';
import { CardiacModeLockIn } from '../../../lib/finger/cardiacModeLockIn';
import { CAPTURE_TIMING_DEFAULTS, SPATIAL_OBSERVATION_DEFAULTS } from '../../../config/signalProcessing';
import type { ProcessedSignal } from '../../../types/signal';

const ImageDataCtor: typeof ImageData = globalThis.ImageData ?? class {
  constructor(
    public data: Uint8ClampedArray,
    public width: number,
    public height: number,
  ) {}
} as unknown as typeof ImageData;
globalThis.ImageData = ImageDataCtor;

function fingerFrame(timeMs: number, width = 64, darkColumns = 0): ImageData {
  const data = new Uint8ClampedArray(width * width * 4);
  const phase = (timeMs / 1000) * 2 * Math.PI * 1.2;
  const beat = Math.sin(phase) + 0.22 * Math.sin(2 * phase - 0.5);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const pattern = Math.sin(x * 0.12 + y * 0.08) * 3;
      if (x >= darkColumns) {
        data[offset] = Math.round(181 + pattern - (8 + x * 2 / width) * beat);
        data[offset + 1] = Math.round(95 + pattern * 0.4 - (5 + y * 2 / width) * beat);
        data[offset + 2] = Math.round(73 + pattern * 0.3 - 3 * beat);
      }
      data[offset + 3] = 255;
    }
  }
  return new ImageDataCtor(data, width, width);
}

function establishedScene(withCameraState = false, width = 64) {
  const signals: ProcessedSignal[] = [];
  const processor = new PPGSignalProcessor(s => signals.push(s));
  processor.start();
  const startMs = 10_000;
  let frame = 0;
  const capture = (darkColumns = 0, revision = 1, settling = false) => {
    const timestamp = startMs + frame++ * (1000 / 30);
    processor.processFrame(fingerFrame(timestamp, width, darkColumns), timestamp,
      withCameraState ? { revision, settling } : undefined);
    return signals.at(-1)!;
  };
  for (let i = 0; i < 210; i++) capture();
  const latest = signals.at(-1)!;
  expect(latest).toBeDefined();
  expect(latest.fingerDetected).toBe(true);
  expect(latest.diagnostics?.continuity?.valid).toBe(true);
  return { capture, signals, processor, latest };
}

afterEach(() => vi.restoreAllMocks());

describe('optical evidence continuity uses one physical regime', () => {
  it('continues the measured pulse in a corroborated region after a partial loss of support', () => {
    const scene = establishedScene(true, 150);
    try {
      expect(scene.latest.diagnostics?.acquisitionStage).toBe('READY');
      expect(scene.latest.diagnostics?.continuity).toMatchObject({ valid: true, reason: 'OBSERVED' });
      // Un pulso real, coherente en todas las teselas, queda demostrado por el campo.
      expect(scene.latest.diagnostics?.cardiacMode).toMatchObject({ proven: true, reason: 'LOCKED' });

      // The right-hand pixels keep the same pulse and texture as before.
      const continued = scene.capture(74);
      const continuity = continued.diagnostics?.continuity;
      expect(continuity?.model?.selectedScore).toBeGreaterThan(0);
      expect(continuity).toMatchObject({
        epoch: scene.latest.diagnostics?.continuity?.epoch,
        valid: true,
        reason: 'SPATIAL_TRANSFER',
        transferActive: true,
        opticalSource: 'region:0',
      });
      expect(continued.filteredValue).not.toBe(0);
      expect(continued.spo2Channels).toBeUndefined();

      for (let i = 0; i < 5; i++) {
        const next = scene.capture(74);
        expect(next.diagnostics?.continuity).toMatchObject({
          epoch: continuity?.epoch, valid: true, reason: 'OBSERVED', opticalSource: 'global',
        });
        expect(next.filteredValue).not.toBe(0);
      }
    } finally {
      scene.processor.stop();
    }
  });

  it.each([
    { event: 'loss of tissue', darkColumns: 150, revision: 1, settling: false },
    { event: 'camera revision', darkColumns: 74, revision: 2, settling: true },
  ])('does not transfer a measured wave across $event', ({ darkColumns, revision, settling }) => {
    const scene = establishedScene(true, 150);
    try {
      expect(scene.latest.diagnostics?.acquisitionStage).toBe('READY');
      const rejected = scene.capture(darkColumns, revision, settling);
      expect(rejected.diagnostics?.continuity).toMatchObject({ valid: false, transferActive: false });
      expect(rejected.filteredValue).toBe(0);
      expect(rejected.quality).toBe(0);
    } finally {
      scene.processor.stop();
    }
  });

  it('does not renew canonical evidence from optical frames rejected after phone motion', () => {
    const scene = establishedScene(true, 150);
    try {
      const referenceTime = scene.latest.timestamp;
      const recordMotion = (offsetMs: number, x: number) => scene.processor.ingestMotionSample({
        timestampMs: referenceTime + offsetMs,
        timeOriginMs: performance.timeOrigin,
        clockDomain: 'page-performance',
        accelerationIncludingGravity: { x, y: 0, z: 9.81 },
        rotationRate: null,
      });
      recordMotion(1, 0);
      recordMotion(2, 12);
      let previous = scene.capture();
      expect(previous.motionArtifact).toBe(true);
      expect(previous.diagnostics?.continuity?.valid).toBe(false);

      // The phone is still again, but the post-motion hold prevents these
      // optical frames from establishing new cardiac evidence.
      for (let i = 0; i < 7; i++) {
        recordMotion(40 + i * 33, 12);
        previous = scene.capture();
        expect(previous.diagnostics?.continuity?.valid).toBe(false);
      }
      expect(previous.motionArtifact).toBe(false);
      const expired = scene.capture(74);
      expect(expired.timestamp - referenceTime).toBeGreaterThan(SPATIAL_OBSERVATION_DEFAULTS.transferMemoryMs);
      expect(expired.timestamp - previous.timestamp).toBeLessThan(CAPTURE_TIMING_DEFAULTS.maxFrameGapMs);
      expect(expired.diagnostics?.cardiacMode?.proven).toBe(false);
      expect(expired.diagnostics?.continuity?.model?.selectedScore).toBeGreaterThan(0);
      expect(expired.diagnostics?.continuity).toMatchObject({ valid: false, transferActive: false });
      expect(expired.filteredValue).toBe(0);
    } finally {
      scene.processor.stop();
    }
  });

  it('starts a new capture without regional evidence from the previous session', () => {
    const scene = establishedScene(true, 150);
    try {
      expect(scene.latest.diagnostics?.acquisitionStage).toBe('READY');
      expect(scene.latest.diagnostics?.continuity?.model?.learnedPairs).toBeGreaterThan(0);
      scene.processor.stop();
      scene.processor.start();

      const fresh = scene.capture(74);
      expect(fresh.diagnostics?.continuity).toMatchObject({
        valid: false, transferActive: false, model: { learnedPairs: 0, selectedScore: null },
      });
      expect(fresh.diagnostics?.acquisitionStage).not.toBe('READY');
      expect(fresh.filteredValue).toBe(0);
    } finally {
      scene.processor.stop();
    }
  });

  it('keeps its segment across two rejected optical observations without adding a pulse', () => {
    const scene = establishedScene();
    try {
      const original = AdaptivePixelRoi.prototype.processFrame;
      vi.spyOn(AdaptivePixelRoi.prototype, 'processFrame').mockImplementation(function (this: AdaptivePixelRoi, ...args) {
        const roi = original.apply(this, args);
        return {
          ...roi,
          spatialObservation: { ...roi.spatialObservation, valid: false },
        };
      });

      const previousEpoch = scene.latest.diagnostics!.continuity!.epoch;
      const first = scene.capture();
      const second = scene.capture();
      for (const rejected of [first, second]) {
        expect(rejected.diagnostics?.continuity?.epoch).toBe(previousEpoch);
        expect(rejected.diagnostics?.continuity?.valid).toBe(false);
        expect(rejected.diagnostics?.continuity?.reason).toBe('TRANSIENT_OPTICAL_GAP');
        expect(rejected.filteredValue).toBe(0);
        expect(rejected.quality).toBe(0);
      }

      vi.restoreAllMocks();
      const resumed = scene.capture();
      expect(resumed.diagnostics?.continuity?.epoch).toBe(previousEpoch);
    } finally {
      scene.processor.stop();
    }
  });

  it('routes measured neighboring R/G only with confirmed contact and a compatible camera revision', () => {
    const scene = establishedScene(true);
    try {
      const observe = CardiacModeLockIn.prototype.observe;
      vi.spyOn(CardiacModeLockIn.prototype, 'observe').mockImplementation(function (this: CardiacModeLockIn, ...args) {
        return { ...observe.apply(this, args), proven: true };
      });
      const original = AdaptivePixelRoi.prototype.processFrame;
      vi.spyOn(AdaptivePixelRoi.prototype, 'processFrame').mockImplementation(function (this: AdaptivePixelRoi, ...args) {
        const roi = original.apply(this, args);
        const { red, green, blue } = roi.spatialObservation;
        return {
          ...roi,
          displacementPenalty: 0.9,
          spatialObservation: {
            ...roi.spatialObservation,
            valid: false,
            transfer: { groupId: 0, overlap: 0.9, margin: 0.3, modelScore: 0.8, red, green, blue },
          },
        };
      });

      const epoch = scene.latest.diagnostics?.continuity?.epoch;
      const continued = scene.capture();
      expect(continued.diagnostics?.continuity).toMatchObject({ epoch, valid: true, reason: 'SPATIAL_TRANSFER' });
      expect(continued.diagnostics?.continuity?.opticalSource).toBe('region:0');
      expect(continued.motionArtifact).toBe(false);
      expect(continued.spo2Channels).toBeUndefined();
      expect(scene.processor.getRGBStats().redDC).toBe(0);
      expect(continued.filteredValue).not.toBe(0);

      const nextTimestamp = continued.timestamp + 1000 / 30;
      scene.processor.processFrame(fingerFrame(nextTimestamp), nextTimestamp, {
        revision: 2, settling: true,
      });
      expect(scene.signals.at(-1)?.diagnostics?.continuity).toMatchObject({
        valid: false, reason: 'CAMERA_SETTLING',
      });
    } finally {
      scene.processor.stop();
    }
  });

  it('closes an invalid optical episode once when measured continuity expires', () => {
    const scene = establishedScene();
    try {
      const previousEpoch = scene.latest.diagnostics!.continuity!.epoch;
      const original = AdaptivePixelRoi.prototype.processFrame;
      vi.spyOn(AdaptivePixelRoi.prototype, 'processFrame').mockImplementation(function (this: AdaptivePixelRoi, ...args) {
        const roi = original.apply(this, args);
        return {
          ...roi,
          spatialObservation: { ...roi.spatialObservation, valid: false },
        };
      });

      const epochs: number[] = [];
      for (let i = 0; i < 16; i++) {
        const received = scene.capture();
        epochs.push(received.diagnostics!.continuity!.epoch);
        expect(received.diagnostics!.continuity!.valid).toBe(false);
        expect(received.filteredValue).toBe(0);
      }
      expect(epochs[0]).toBe(previousEpoch);
      expect(epochs.at(-1)).toBe(previousEpoch + 1);
      expect(new Set(epochs).size).toBe(2);
    } finally {
      scene.processor.stop();
    }
  });

  it('never preserves context through a camera revision change', () => {
    const scene = establishedScene();
    try {
      const previousEpoch = scene.latest.diagnostics!.continuity!.epoch;
      const time = 10_000 + 210 * (1000 / 30);
      const image = fingerFrame(time);
      scene.processor.processFrame(image, time, { revision: 1, settling: false });
      // The first reported camera revision establishes an origin.
      const originEpoch = scene.signals.at(-1)!.diagnostics!.continuity!.epoch;
      expect(originEpoch).toBeGreaterThanOrEqual(previousEpoch);

      scene.processor.processFrame(fingerFrame(time + 1000 / 30), time + 1000 / 30, {
        revision: 2,
        settling: true,
      });
      const changed = scene.signals.at(-1)!;
      expect(changed.diagnostics?.continuity?.epoch).toBeGreaterThan(originEpoch);
      expect(changed.diagnostics?.continuity?.valid).toBe(false);
      const changedEpoch = changed.diagnostics!.continuity!.epoch;

      // El reset deliberado de AdaptivePixelRoi aumenta su contador interno:
      // no debe provocar un SEGUNDO reset de la sesión en el frame siguiente.
      scene.processor.processFrame(fingerFrame(time + 2 * (1000 / 30)), time + 2 * (1000 / 30), {
        revision: 2,
        settling: false,
      });
      const next = scene.signals.at(-1)!;
      expect(next.diagnostics?.continuity?.epoch).toBe(changedEpoch);
    } finally {
      scene.processor.stop();
    }
  });
});
