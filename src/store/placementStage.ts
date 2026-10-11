/**
 * SNAPSHOT DE LA ETAPA DE COLOCACIÓN — un solo puente lienzo → DOM.
 *
 * POR QUÉ EXISTE. La lente se pinta en canvas (60 fps, sin DOM) pero la ventana
 * de referencia interactiva necesita DOM: texto grande, glass, touch, flechas
 * animables con CSS. Dos pintores han de leer EL MISMO estado, y ese estado
 * sale del pipeline. Este store es el punto único de publicación: el bucle de
 * render del canvas calcula el snapshot y lo publica (con freno, ~12 Hz), y el
 * componente DOM se suscribe. Si el canvas publicara cifras y el DOM las
 * reinterpretara, la retícula acabaría apuntando a un sitio que la lente no
 * reconoce.
 *
 * HONESTIDAD. Cada campo es una medida real del pipeline. Cuando el pipeline no
 * midió algo (coverage, centroide, presión), el campo llega `undefined`/`null`
 * y la etapa apaga ESE indicador en vez de inventarlo.
 *
 * RENDIMIENTO. Se publica como objeto inmutable nuevo, pero con freno temporal:
 * React no necesita 60 Hz para una retícula y unas flechas cuya velocidad de
 * cambio real es de cientos de milisegundos. El freno vive en quien publica
 * (`PPGSignalMeter`), no aquí: el store no debe adivinar la cadencia.
 */
import { create } from 'zustand';
import type { FingerPressure, PlacementArrows, GuideToneId } from '@/lib/ui/lensGuide';

/** Geometría de la lente en píxeles CSS del contenedor (misma escala que canvas). */
export interface PlacementLensGeometry {
  cx: number;
  cy: number;
  radius: number;
  /**
   * Alcance libre desde el centro hasta el borde de la sala de colocación (px).
   * La corona del cristal nunca pasa de aquí: se comprime antes de recortarse.
   * Presente cuando la etapa manda (sala activa).
   */
  reach?: number;
  /**
   * Compresión de la corona (0–1; 1 = nominal). Los anillos DOM la usan para
   * mantener las mismas proporciones que el cristal pintado en canvas.
   * Presente cuando la etapa manda (sala activa).
   */
  crown?: number;
}

export interface PlacementSnapshot {
  /** true = la etapa de colocación está al mando (modo inmersivo). */
  active: boolean;
  /** Geometría de la lente; null si la etapa no puede posicionar su retícula. */
  lens: PlacementLensGeometry | null;
  /** Tono clínico resuelto por `resolveGuideTone` (color + micro-etiqueta). */
  tone: GuideToneId;
  /** Color de acento del tono (fuente única para canvas y DOM). */
  accent: string;
  /** El dedo está detectado (o el rostro, en gym). */
  detected: boolean;
  /** Contacto suficiente: la etapa debe retirarse y ceder el héroe al pulso. */
  ready: boolean;
  /** Progreso monótono de estabilización de adquisición (0–1). */
  progress: number;
  /** Cobertura del ROI por teselas «dedo» (0–1) o null si no se midió. */
  coverage: number | null;
  /** Presión estimada o undefined si no hay medida. */
  pressure: FingerPressure | undefined;
  /** Fuerza de las cuatro flechas; null si no hay centroide mapeable. */
  arrows: PlacementArrows | null;
  /** Distancia al centro normalizada 0–1 (0 = centrado). */
  offsetRatio: number;
  /** Instrucción principal, de `resolvePlacementGuidance`. */
  heading: string;
  /** Instrucción secundaria, de `resolvePlacementGuidance`. */
  detail: string;
  /** Latido real medido (0–1), para sincronizar el pulso del DOM. */
  pulse: number;
  /** BPM continuo (0 si aún no hay), para la cadencia del latido. */
  bpm: number;
  /** Error persistente de adquisición (TORCH/SATURATED/LOW_FPS) o ''. */
  error: string;
  /** Reloj de pared del fotograma que produjo el snapshot. */
  now: number;
}

export const PLACEMENT_IDLE: PlacementSnapshot = Object.freeze({
  active: false,
  lens: null,
  tone: 'SEARCH',
  accent: '#fde047',
  detected: false,
  ready: false,
  progress: 0,
  coverage: null,
  pressure: undefined,
  arrows: null,
  offsetRatio: 0,
  heading: '',
  detail: '',
  pulse: 0,
  bpm: 0,
  error: '',
  now: 0,
});

interface PlacementStageStore {
  snapshot: PlacementSnapshot;
  /** Publica un snapshot nuevo. Lo llama el bucle de render del canvas. */
  publish: (snapshot: PlacementSnapshot) => void;
}

export const usePlacementStage = create<PlacementStageStore>((set) => ({
  snapshot: PLACEMENT_IDLE,
  publish: (snapshot) => {
    set((prev) => (prev.snapshot === snapshot ? prev : { snapshot }));
  },
}));

/** Lee el snapshot sin suscribirse (para el bucle de render). */
export function readPlacementSnapshot(): PlacementSnapshot {
  return usePlacementStage.getState().snapshot;
}

/** Publica el estado de reposo (etapa desmontada). */
export function publishPlacementIdle(): void {
  const { publish, snapshot } = usePlacementStage.getState();
  if (snapshot.active || snapshot !== PLACEMENT_IDLE) publish(PLACEMENT_IDLE);
}
