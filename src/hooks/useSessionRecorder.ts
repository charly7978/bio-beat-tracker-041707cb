import { useCallback, useEffect, useRef } from 'react';
import type { ProcessedSignal } from '@/types/signal';
import { SessionRecorder, type RecordingContext } from '@/lib/recording/sessionRecording';
import { flushRecordings, isSessionRecordingEnabled, queueRecording } from '@/lib/recording/recordingUpload';
import { createLogger } from '@/utils/logger';

const log = createLogger('SessionRecorder');
const APP_VERSION = '1.0.0';
/** Cuadro en el que se toma la foto de la configuración real de cámara. */
const CAMERA_SNAPSHOT_ROW = 90;

function plain(value: unknown): Record<string, unknown> {
  try { return JSON.parse(JSON.stringify(value ?? {})) as Record<string, unknown>; } catch { return {}; }
}

function deviceInfo(): Record<string, unknown> {
  return {
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency ?? 0,
    dpr: window.devicePixelRatio,
    screen: { w: screen.width, h: screen.height },
  };
}

/**
 * Graba cada medición por cuadro y la sube al terminar. Vive en refs: grabar
 * no dispara renders ni toca el pipeline de medición.
 */
export function useSessionRecorder(getCamera: () => unknown) {
  const recorderRef = useRef<SessionRecorder | null>(null);
  const cameraRef = useRef<Record<string, unknown>>({});
  const getCameraRef = useRef(getCamera);
  getCameraRef.current = getCamera;

  // La subida de grabaciones pendientes espera a que la app termine de arrancar:
  // IndexedDB + red en el mount competían con el primer render en gama media.
  useEffect(() => {
    const timer = window.setTimeout(() => { void flushRecordings(); }, 2000);
    return () => window.clearTimeout(timer);
  }, []);

  const start = useCallback(() => {
    if (!isSessionRecordingEnabled()) return;
    if (!recorderRef.current) recorderRef.current = new SessionRecorder();
    cameraRef.current = {};
    recorderRef.current.start();
  }, []);

  const record = useCallback((signal: ProcessedSignal, bpm: number | null | undefined, context?: RecordingContext) => {
    const recorder = recorderRef.current;
    if (!recorder || !recorder.isActive) return;
    recorder.record(signal, bpm, context);
    if (recorder.rowCount === CAMERA_SNAPSHOT_ROW) cameraRef.current = plain(getCameraRef.current());
  }, []);

  const finish = useCallback((labels: Record<string, unknown>) => {
    const recorder = recorderRef.current;
    if (!recorder || !recorder.isActive) return;
    if (!recorder.isWorthKeeping()) { recorder.stop(); return; }
    const { header, bytes } = recorder.finish({
      labels: plain(labels), device: deviceInfo(), camera: cameraRef.current, appVersion: APP_VERSION,
    });
    void queueRecording(header, bytes)
      .then(() => flushRecordings())
      .catch((error) => log.warn('No se pudo guardar la grabación de la sesión', error));
  }, []);

  return { start, record, finish };
}
