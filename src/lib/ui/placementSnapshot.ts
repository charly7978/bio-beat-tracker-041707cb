/**
 * CONSTRUCCIÓN DEL SNAPSHOT DE LA ETAPA DE COLOCACIÓN (función pura).
 *
 * Une, en un solo objeto inmutable, todo lo que la ventana de referencia
 * interactiva necesita y que el pipeline MIDIÓ: geometría de la lente, tono,
 * flechas, progreso, presión, error persistente y latido real.
 *
 * POR QUÉ ES PURA Y VIVE AQUÍ. El bucle de render del canvas la llama una vez
 * cada ~80 ms con el estado del fotograma y publica el resultado. Al ser pura
 * (sin canvas, sin DOM, sin zustand) se prueba sin renderizar nada, y el
 * componente DOM no puede discrepar de la lente: los dos leen el mismo objeto.
 *
 * REGLA DE HONESTIDAD. Si el pipeline no midió algo (cobertura, centroide,
 * presión, fps), el campo sale `undefined`/`null` y la etapa apaga ESE
 * indicador. No hay valores por defecto con apariencia de medida.
 */
import type { PpgRenderState } from './ppgCanvasRenderer';
import {
  placementFocusActive,
  placementLensGeometry,
  placementReadout,
  placementTone,
  persistentAcquisitionError,
} from './ppgCanvasRenderer';
import {
  centerOffsetRatio,
  resolvePlacementArrows,
  resolvePlacementGuidance,
} from './lensGuide';
import type { PlacementLensGeometry, PlacementSnapshot } from '@/store/placementStage';
import { PLACEMENT_IDLE } from '@/store/placementStage';

/** Dimensiones del fotograma visible (video en vivo o canvas de análisis). */
function frameSize(state: PpgRenderState): { w: number; h: number } {
  const get = state.props.getVideoElement;
  const source = typeof get === 'function' ? get() : null;
  if (source instanceof HTMLVideoElement && source.videoWidth > 0) {
    return { w: source.videoWidth, h: source.videoHeight };
  }
  if (source instanceof HTMLCanvasElement && source.width > 0) {
    return { w: source.width, h: source.height };
  }
  // Sin fotograma medible no hay recorte cuadrado que mapear: se devuelve 0 y
  // las funciones puras de desplazamiento contestan «sin dato» en lugar de
  // inventar una posición del dedo.
  return { w: 0, h: 0 };
}

/**
 * Snapshot completo de la etapa, o `PLACEMENT_IDLE` si la etapa no manda.
 * La condición de mando es la MISMA que usa el pintor del scrim
 * (`placementFocusActive`): una sola verdad para toda la sala.
 */
export function buildPlacementSnapshot(state: PpgRenderState, now: number): PlacementSnapshot {
  if (!placementFocusActive(state)) return PLACEMENT_IDLE;

  const readout = placementReadout(state);
  const tone = placementTone(state);
  const { w: frameW, h: frameH } = frameSize(state);
  const hasFrame = frameW > 0 && frameH > 0;
  // Con fotograma real, la frase y las flechas se calculan sobre el recorte
  // cuadrado visible. Sin él, la frase se mantiene (no depende del recorte) y
  // las flechas se apagan: no se acusa un desplazamiento que no se midió.
  const guidance = resolvePlacementGuidance(readout, hasFrame ? frameW : 1, hasFrame ? frameH : 1);
  const arrows = hasFrame ? resolvePlacementArrows(readout, frameW, frameH) : null;

  const lens: PlacementLensGeometry = placementLensGeometry(state);
  const rawBpm = typeof state.props.bpm === 'number' && Number.isFinite(state.props.bpm) ? state.props.bpm : 0;

  return {
    active: true,
    lens,
    tone: tone.tone,
    accent: tone.accent,
    detected: readout.detected,
    ready: guidance.ready,
    progress: typeof readout.progress === 'number' && Number.isFinite(readout.progress)
      ? Math.max(0, Math.min(1, readout.progress))
      : 0,
    coverage: typeof readout.coverage === 'number' && Number.isFinite(readout.coverage)
      ? readout.coverage
      : null,
    pressure: readout.pressure,
    arrows,
    offsetRatio: hasFrame ? centerOffsetRatio(readout, frameW, frameH) : 0,
    heading: guidance.heading,
    detail: guidance.detail,
    // Latido real del pipeline: sincroniza el pulso del DOM con el latido.
    pulse: Math.max(0, Math.min(1, state.sweepPulse)),
    bpm: rawBpm,
    error: persistentAcquisitionError(state.props.acquisitionStatus),
    now,
  };
}
