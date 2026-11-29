import { Capacitor, registerPlugin } from '@capacitor/core';
import type { CameraCaptureState } from '@/types/measurements';

interface CameraControls {
  ev: number;
  evMin: number;
  evMax: number;
}

interface NativeCameraPlugin {
  start(options: { sessionId: number }): Promise<CameraControls>;
  stop(options: { sessionId: number }): Promise<void>;
  setLock(options: { sessionId: number; locked: boolean }): Promise<void>;
  setExposureCompensation(options: { sessionId: number; ev: number }): Promise<{ ev: number }>;
}

interface FrameChannel {
  onmessage: ((event: MessageEvent<ArrayBuffer>) => void) | null;
  postMessage(message: string): void;
}

const Camera = registerPlugin<NativeCameraPlugin>('PpgCamera');
const HEADER_BYTES = 52;
const MAGIC = 0x42425031;
const START_TIMEOUT_MS = 6500;
const STREAM_TIMEOUT_MS = 2000;
let nextSession = 0;
const CAMERA_PREFERENCE_KEY = 'bb_android_camera';

function getFrameChannel(): FrameChannel | undefined {
  return (window as Window & { BioBeatCameraFrames?: FrameChannel }).BioBeatCameraFrames;
}

export type AndroidCameraPreference = 'native' | 'web';

export function getAndroidCameraPreference(): AndroidCameraPreference {
  try { return localStorage.getItem(CAMERA_PREFERENCE_KEY) === 'web' ? 'web' : 'native'; }
  catch { return 'native'; }
}

export function setAndroidCameraPreference(value: AndroidCameraPreference): boolean {
  try { localStorage.setItem(CAMERA_PREFERENCE_KEY, value); return true; }
  catch { return false; }
}

export function hasNativePpgCamera(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('PpgCamera') &&
    getAndroidCameraPreference() === 'native' && !!getFrameChannel() && typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    new URLSearchParams(window.location.search).get('ppgCamera') !== 'web';
}

export interface NativeCameraFrame {
  image: ImageData;
  timestampMs: number;
  state: CameraCaptureState;
  sequence: number;
}

export function decodeNativeCameraFrame(buffer: ArrayBuffer, sessionId: number) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < HEADER_BYTES) return null;
  const data = new DataView(buffer);
  const width = data.getUint16(4, true);
  const height = data.getUint16(6, true);
  if (data.getUint32(0, true) !== MAGIC || data.getUint32(48, true) !== sessionId ||
      width < 1 || width > 640 || height < 1 || height > 640 ||
      buffer.byteLength !== HEADER_BYTES + width * height * 4) return null;
  const sensorMs = data.getFloat64(8, true);
  const ageMs = data.getFloat64(16, true);
  if (!Number.isFinite(sensorMs) || sensorMs <= 0 || !Number.isFinite(ageMs)) return null;
  const flags = data.getUint32(44, true);
  return {
    image: new ImageData(new Uint8ClampedArray(buffer, HEADER_BYTES), width, height),
    sensorMs,
    ageMs,
    sequence: data.getUint32(24, true),
    revision: data.getUint32(28, true),
    exposureTimeNs: data.getFloat64(32, true),
    iso: data.getInt32(40, true),
    torchOn: (flags & 1) !== 0,
    settling: (flags & 2) !== 0,
    aeLocked: (flags & 4) !== 0,
    awbLocked: (flags & 8) !== 0,
  };
}

/** The stream attached to the video element is for display. Only native frames enter DSP. */
export class NativePpgCamera {
  private readonly sessionId = ++nextSession;
  private readonly channel: FrameChannel;
  private readonly preview: CanvasRenderingContext2D;
  private timer = 0;
  private stopped = false;
  private controls: CameraControls | null = null;
  private frame: ReturnType<typeof decodeNativeCameraFrame> = null;
  private offsetMs: number | null = null;
  private lastSensorMs = 0;
  private lastFrameTimeMs = 0;
  private clockRevision = 0;
  private periodMs = 0;
  private receiver: ((frame: NativeCameraFrame) => void) | null = null;
  private rejectStartup: ((error: Error) => void) | null = null;
  readonly stream: MediaStream;

  constructor() {
    const channel = getFrameChannel();
    const canvas = document.createElement('canvas');
    const preview = canvas.getContext('2d', { alpha: false });
    if (!channel || !preview) throw new Error('Previsualización nativa no disponible');
    this.channel = channel;
    this.preview = preview;
    canvas.width = 320;
    canvas.height = 240;
    this.stream = canvas.captureStream();
  }

  start(onInterrupted: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.rejectStartup = reject;
      const armDeadline = (ms: number) => {
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
          if (this.rejectStartup) this.rejectStartup(new Error('CameraX no entregó cuadros a tiempo'));
          else onInterrupted();
        }, ms);
      };
      const requestNext = () => this.channel.postMessage(String(this.sessionId));
      this.channel.onmessage = event => {
        if (this.stopped) return;
        const frame = decodeNativeCameraFrame(event.data, this.sessionId);
        // Drop responses from a retiring session. Only our response returns our credit.
        if (!frame) return;
        if (frame.sensorMs <= this.lastSensorMs) { requestNext(); return; }
        const now = performance.now();
        const estimatedCaptureMs = now - Math.max(0, frame.ageMs);
        this.offsetMs ??= estimatedCaptureMs - frame.sensorMs;
        if (frame.sensorMs + this.offsetMs > now + 40) {
          // A slow first delivery can overestimate the clock offset. Rebase at
          // a segment boundary; keep the sensor's intervals within each segment.
          this.offsetMs = estimatedCaptureMs - frame.sensorMs;
          this.clockRevision++;
        }
        const timestampMs = frame.sensorMs + this.offsetMs;
        if (this.lastSensorMs > 0) {
          const elapsed = frame.sensorMs - this.lastSensorMs;
          if (elapsed > 0 && elapsed < 250) {
            this.periodMs = this.periodMs ? this.periodMs * 0.9 + elapsed * 0.1 : elapsed;
          }
        }
        this.lastSensorMs = frame.sensorMs;
        this.frame = frame;
        const { canvas } = this.preview;
        if (canvas.width !== frame.image.width || canvas.height !== frame.image.height) {
          canvas.width = frame.image.width;
          canvas.height = frame.image.height;
        }
        this.preview.putImageData(frame.image, 0, 0);
        if (this.rejectStartup && frame.torchOn) {
          this.rejectStartup = null;
          resolve();
        }
        if (!this.rejectStartup) armDeadline(STREAM_TIMEOUT_MS);
        try {
          if (timestampMs > this.lastFrameTimeMs) {
            this.lastFrameTimeMs = timestampMs;
            this.receiver?.({
              image: frame.image,
              timestampMs,
              sequence: frame.sequence,
              state: {
                revision: this.sessionId * 1_000_000 + frame.revision * 1000 + this.clockRevision,
                settling: frame.settling || !frame.torchOn,
                spatialRecovery: true,
              },
            });
          }
        } finally {
          if (!this.stopped) requestNext();
        }
      };
      armDeadline(START_TIMEOUT_MS);
      void Camera.start({ sessionId: this.sessionId }).then(controls => {
        if (!this.stopped) {
          this.controls = controls;
          requestNext();
        }
      }).catch(reject);
    });
  }

  subscribe(receiver: (frame: NativeCameraFrame) => void): () => void {
    this.receiver = receiver;
    return () => { if (this.receiver === receiver) this.receiver = null; };
  }

  lock(locked: boolean): Promise<void> {
    return Camera.setLock({ sessionId: this.sessionId, locked });
  }

  getDiagnostics() {
    const frame = this.frame;
    return {
      active: !this.stopped && !!frame,
      cameraBackend: 'CameraX',
      userAgent: navigator.userAgent,
      torchSupported: true,
      torchActive: frame?.torchOn ?? false,
      torchApplyVerified: frame?.torchOn ?? false,
      fpsEffective: this.periodMs > 0 ? 1000 / this.periodMs : 0,
      resolution: { width: this.preview.canvas.width, height: this.preview.canvas.height },
      exposureTimeNs: frame?.exposureTimeNs || undefined,
      iso: frame?.iso || undefined,
      aeLocked: frame?.aeLocked,
      awbLocked: frame?.awbLocked,
    };
  }

  // Reuse the web camera's exposure recovery policy with Android's EV controls.
  readonly exposureTrack = {
    get readyState(): MediaStreamTrackState { return this.owner.stopped ? 'ended' : 'live'; },
    owner: this,
    getCapabilities: () => {
      const c = this.controls;
      return {
        facingMode: ['environment'],
        exposureCompensation: c && c.evMax > c.evMin ? { min: c.evMin, max: c.evMax } : undefined,
      };
    },
    getSettings: () => ({
      facingMode: 'environment',
      exposureMode: this.frame?.aeLocked ? 'manual' : 'continuous',
      exposureCompensation: this.controls?.ev,
    }),
    applyConstraints: async (constraints?: MediaTrackConstraints) => {
      const step = constraints?.advanced?.[0] as { exposureCompensation?: number } | undefined;
      if (step?.exposureCompensation === undefined) return;
      const { ev } = await Camera.setExposureCompensation({ sessionId: this.sessionId, ev: step.exposureCompensation });
      if (this.controls) this.controls.ev = ev;
    },
  };

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    window.clearTimeout(this.timer);
    this.rejectStartup?.(new Error('Captura cancelada'));
    this.rejectStartup = null;
    this.channel.onmessage = null;
    this.receiver = null;
    this.frame = null;
    for (const track of this.stream.getTracks()) track.stop();
    await Camera.stop({ sessionId: this.sessionId });
  }
}
