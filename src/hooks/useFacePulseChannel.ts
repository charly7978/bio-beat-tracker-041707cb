import { useEffect, useRef } from 'react';
import { FacePulseChannel, type FacePulseReading } from '@/lib/face/facePulseChannel';
import { createLogger } from '@/utils/logger';

const log = createLogger('FacePulse');

export interface FacePulseHandle {
  /** Última lectura del canal facial (siempre disponible, nunca null). */
  getReading: () => FacePulseReading;
}

const UNAVAILABLE: FacePulseReading = {
  state: 'UNAVAILABLE',
  bpm: 0,
  quality: 0,
  skinFraction: 0,
  fps: 0,
  samples: 0,
};

/**
 * Canal cardíaco facial (rPPG) en paralelo al pipeline del dedo.
 * Se activa solo durante el monitoreo y se detiene siempre al salir:
 * nunca bloquea la medición principal ni depende de ella.
 */
export function useFacePulseChannel(active: boolean): FacePulseHandle {
  const channelRef = useRef<FacePulseChannel | null>(null);

  useEffect(() => {
    if (!active) {
      channelRef.current?.stop();
      channelRef.current = null;
      return;
    }
    const channel = new FacePulseChannel();
    channelRef.current = channel;
    let cancelled = false;
    void channel.start().then((state) => {
      if (cancelled) return;
      if (state === 'UNAVAILABLE') log.info('Cámara frontal no disponible — canal facial inactivo');
      else log.info('Canal facial iniciado');
    });
    return () => {
      cancelled = true;
      channel.stop();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [active]);

  return {
    getReading: () => channelRef.current?.getReading() ?? UNAVAILABLE,
  };
}
