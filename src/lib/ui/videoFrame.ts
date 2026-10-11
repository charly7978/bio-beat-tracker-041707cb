/**
 * Helper unificado para adquisición de frames de video.
 * Reemplaza la lógica duplicada en ppg3dProjection.ts y ppgCanvasRenderer.ts.
 */
export interface VideoFrameResult {
  source: HTMLVideoElement | HTMLCanvasElement | null;
  hasValidFrame: boolean;
  sw: number;
  sh: number;
}

export function acquireVideoFrame(
  getVideoElement: (() => HTMLVideoElement | HTMLCanvasElement | null) | undefined
): VideoFrameResult {
  const source = typeof getVideoElement === 'function' ? getVideoElement() : null;
  let hasValidFrame = false;
  let sw = 0;
  let sh = 0;

  if (source instanceof HTMLVideoElement) {
    if (source.videoWidth > 0 && source.videoHeight > 0) {
      hasValidFrame = true;
      sw = source.videoWidth;
      sh = source.videoHeight;
    }
  } else if (source instanceof HTMLCanvasElement) {
    if (source.width > 0 && source.height > 0) {
      hasValidFrame = true;
      sw = source.width;
      sh = source.height;
    }
  }

  return { source, hasValidFrame, sw, sh };
}
