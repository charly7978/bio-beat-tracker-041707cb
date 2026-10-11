import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { MeasurementMode } from '../types/signal';
import {
  disposeVision,
  loadVisionAssets,
} from '../lib/vision/visionLoader';
import { pumpHandVideo } from '../lib/vision/handTracker';
import { pumpFaceVideo } from '../lib/vision/faceTracker';
import type { FaceVisionFrame, HandVisionFrame, VisionStatus } from '../lib/vision/visionTypes';
import { createLogger } from '../utils/logger';

const log = createLogger('useVisionTracker');

/**
 * VISIÓN ML DE COLOCACIÓN — MediaPipe (mano + rostro) al servicio de la
 * ventana previsualizadora 3D.
 *
 * QUÉ RESUELVE: la guía de la ventana podía marcar el objetivo (retícula /
 * máscara), pero sin saber DÓNDE está realmente el dedo o el rostro, la guía
 * era estática — decía "centra tu rostro" sin poder demostrar que está
 * descentrado. Este hook conecta la detección real (hand landmarker para la
 * yema en modo dedo; blaze face para la caja del rostro en modo gym) con la
 * capa de dibujo, con tres garantías:
 *
 *   1. THROTTLE DURO por tracker (100 ms mano / 150 ms rostro): la inferencia
 *      ML nunca compite con el presupuesto de 16.67 ms del frame de render.
 *      El pump se invoca desde el frame loop existente (no hay un segundo rAF).
 *   2. DEGRADACIÓN HONESTA: si el modelo no carga o falla, `status` baja a
 *      DISABLED/DEGRADED y la ventana vuelve a la guía estática con aviso —
 *      nunca inventa posición (ver `previewWindow.ts`).
 *   3. COSTE CERO cuando no se mide: todo se carga al iniciar la medición y se
 *      libera al terminarla.
 */
export interface VisionTrackerOptions {
  /** Handle de cámara del que leer el vídeo (mismo que usa el pipeline). */
  cameraRef: MutableRefObject<{ getVideoElement: () => HTMLVideoElement | null } | null>;
  /** Solo corre con la medición activa. */
  enabled: boolean;
  /** Modo de medición: 'gym' → rostro; 'finger' → mano. */
  mode: MeasurementMode;
}

export interface VisionTracker {
  /** Último frame de mano (throttled por el tracker). */
  hand: HandVisionFrame | null;
  /** Última caja de rostro (throttled por el tracker). */
  face: FaceVisionFrame | null;
  /** Estado real de la visión: LOADING | READY | DEGRADED | DISABLED. */
  status: VisionStatus;
  /** Sink para el frame loop: bombear inferencia sin cola ni allocations. */
  onFrame: (video: HTMLVideoElement, nowMs: number) => void;
  /** Frames procesados desde el arranque (diagnóstico). */
  framesProcessed: () => number;
  /** Reinicia el tracker (p. ej. al cambiar de modo o cámara). */
  reset: () => void;
}

/** Intervalo de snapshot para React (10 Hz: mismo ritmo que el HUD). */
const SNAPSHOT_INTERVAL_MS = 100;
/** Errores consecutivos de inferencia antes de declarar DEGRADED. */
const MAX_CONSECUTIVE_ERRORS = 5;

export function useVisionTracker(options: VisionTrackerOptions): VisionTracker {
  const { cameraRef, enabled, mode } = options;

  const latestRef = useRef<{ hand: HandVisionFrame | null; face: FaceVisionFrame | null }>({
    hand: null,
    face: null,
  });
  const lastSnapshotAtRef = useRef(0);
  const errorsRef = useRef(0);
  const framesRef = useRef(0);

  const [snapshot, setSnapshot] = useState<{ hand: HandVisionFrame | null; face: FaceVisionFrame | null }>({
    hand: null,
    face: null,
  });
  const [status, setStatus] = useState<VisionStatus>('DISABLED');

  // ── Carga/descarga de los modelos al ritmo de la medición ──
  useEffect(() => {
    if (!enabled) {
      setStatus('DISABLED');
      latestRef.current.hand = null;
      latestRef.current.face = null;
      setSnapshot({ hand: null, face: null });
      return;
    }
    let cancelled = false;
    setStatus('LOADING');
    loadVisionAssets()
      .then((s) => {
        if (cancelled) return;
        setStatus(s);
        log.info(`assets de visión: ${s}`);
      })
      .catch((e) => {
        if (cancelled) return;
        setStatus('DEGRADED');
        log.warn('fallo cargando assets de visión:', e);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    return () => {
      disposeVision();
    };
  }, [enabled]);

  // ── Pump de inferencia (llamado por el frame loop, throttled por tracker) ──
  const onFrame = useCallback(
    (video: HTMLVideoElement, nowMs: number) => {
      if (!enabled || status !== 'READY') return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const ts = typeof performance !== 'undefined' ? performance.now() : nowMs;

      try {
        let frame: HandVisionFrame | FaceVisionFrame | null = null;
        if (mode === 'gym') {
          frame = pumpFaceVideo(video, ts);
        } else {
          frame = pumpHandVideo(video, ts);
        }
        // Un frame con `present: false` ES información (la guía debe retirar
        // la posición viva), pero solo propaga al snapshot si antes HABÍA
        // detección: así la ausencia continuada no re-renderiza cada 100 ms.
        const prev = mode === 'gym' ? latestRef.current.face : latestRef.current.hand;
        if (frame && (frame.present || prev?.present)) {
          if (mode === 'gym') {
            latestRef.current.face = frame as FaceVisionFrame;
          } else {
            latestRef.current.hand = frame as HandVisionFrame;
          }
          framesRef.current += 1;
        }
        errorsRef.current = 0;
      } catch (e) {
        errorsRef.current += 1;
        if (errorsRef.current >= MAX_CONSECUTIVE_ERRORS) {
          setStatus('DEGRADED');
          log.warn('inferencia de visión degradada tras errores consecutivos');
        }
        return;
      }

      // Snapshot a ~10 Hz para React (el canvas lee props, no estado).
      const now = typeof performance !== 'undefined' ? performance.now() : nowMs;
      if (now - lastSnapshotAtRef.current >= SNAPSHOT_INTERVAL_MS) {
        lastSnapshotAtRef.current = now;
        const hand = mode === 'gym' ? null : latestRef.current.hand;
        const face = mode === 'gym' ? latestRef.current.face : null;
        // Solo re-render si cambió el contenido (evita renders vacíos).
        setSnapshot((prev) => {
          if (
            prev.hand === hand &&
            prev.face === face
          ) {
            return prev;
          }
          return { hand, face };
        });
      }
    },
    [enabled, mode, status],
  );

  const reset = useCallback(() => {
    latestRef.current.hand = null;
    latestRef.current.face = null;
    lastSnapshotAtRef.current = 0;
    errorsRef.current = 0;
    framesRef.current = 0;
    setSnapshot({ hand: null, face: null });
  }, []);

  const framesProcessed = useCallback(() => framesRef.current, []);

  // El cambio de modo invalida la evidencia del modo anterior.
  useEffect(() => {
    reset();
  }, [mode, reset]);

  return {
    hand: snapshot.hand,
    face: snapshot.face,
    status,
    onFrame,
    framesProcessed,
    reset,
  };
}
