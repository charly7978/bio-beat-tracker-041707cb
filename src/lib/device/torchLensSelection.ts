/**
 * Selección de la lente trasera que comparte módulo con el flash.
 *
 * `facingMode: environment` no garantiza la lente principal en Android
 * multi-lente y las labels dependen de vendor/locale, así que el único criterio
 * es la capacidad real: `getCapabilities().torch` de la track abierta.
 *
 * Solo actúa cuando la lente por defecto declara capacidades y NO declara
 * torch. Muchos drivers no abren dos cámaras a la vez: se libera la actual
 * antes de probar otra y, si ninguna sirve, se reabre la original.
 */
export type TorchLensReason =
  | 'default-has-torch'
  | 'capabilities-unavailable'
  | 'enumeration-unavailable'
  | 'single-camera'
  | 'switched'
  | 'no-torch-lens'
  | 'cancelled';

export interface TorchLensSelection {
  reason: TorchLensReason;
  /** Cámaras abiertas para leer sus capacidades. */
  probed: number;
  switched: boolean;
}

export interface TorchLensDeps {
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  openDevice: (deviceId: string) => Promise<MediaStream>;
  reopenDefault: () => Promise<MediaStream>;
  isCurrent: () => boolean;
}

// Keep startup bounded on multi-camera Android devices. The default stream is
// retained if the first two plausible rear candidates do not expose torch;
// exhaustive probing can block camera readiness for several seconds.
const MAX_PROBES = 2;

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function facesUser(device: MediaDeviceInfo): boolean {
  const read = (device as MediaDeviceInfo & { getCapabilities?: () => { facingMode?: string[] } }).getCapabilities;
  if (typeof read !== 'function') return false;
  try {
    const facing = read.call(device)?.facingMode;
    return Array.isArray(facing) && facing.length > 0 && facing.every(mode => mode === 'user');
  } catch {
    return false;
  }
}

export async function selectTorchCapableStream(
  stream: MediaStream,
  deps: TorchLensDeps,
): Promise<{ stream: MediaStream | null; selection: TorchLensSelection }> {
  const keep = (reason: TorchLensReason) => ({ stream, selection: { reason, probed: 0, switched: false } });
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.getCapabilities !== 'function') return keep('capabilities-unavailable');
  const caps = (track.getCapabilities() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
  // Sin capacidades publicadas (Safari/Firefox) no hay evidencia para cambiar de lente.
  if (Object.keys(caps).length === 0) return keep('capabilities-unavailable');
  if (caps.torch === true) return keep('default-has-torch');
  if (typeof deps.enumerateDevices !== 'function') return keep('enumeration-unavailable');

  let devices: MediaDeviceInfo[];
  try {
    devices = await deps.enumerateDevices();
  } catch {
    return keep('enumeration-unavailable');
  }
  if (!deps.isCurrent()) { stopStream(stream); return { stream: null, selection: { reason: 'cancelled', probed: 0, switched: false } }; }
  const currentId = track.getSettings?.().deviceId;
  const candidates = devices
    .filter(device => device.kind === 'videoinput' && !!device.deviceId && device.deviceId !== currentId && !facesUser(device))
    .slice(0, MAX_PROBES);
  if (candidates.length === 0) return keep('single-camera');

  stopStream(stream);
  let probed = 0;
  for (const device of candidates) {
    if (!deps.isCurrent()) return { stream: null, selection: { reason: 'cancelled', probed, switched: false } };
    let candidate: MediaStream;
    try {
      candidate = await deps.openDevice(device.deviceId);
    } catch {
      continue;
    }
    probed++;
    const candidateTrack = candidate.getVideoTracks()[0];
    const facing = candidateTrack?.getSettings?.().facingMode;
    const candidateCaps = (candidateTrack?.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
    if (!deps.isCurrent()) { stopStream(candidate); return { stream: null, selection: { reason: 'cancelled', probed, switched: false } }; }
    if (candidateTrack && facing !== 'user' && candidateCaps.torch === true) {
      return { stream: candidate, selection: { reason: 'switched', probed, switched: true } };
    }
    stopStream(candidate);
  }
  if (!deps.isCurrent()) return { stream: null, selection: { reason: 'cancelled', probed, switched: false } };
  const restored = await deps.reopenDefault();
  return { stream: restored, selection: { reason: 'no-torch-lens', probed, switched: false } };
}
