/**
 * Guía de encuadre facial del modo gym (cámara frontal).
 *
 * Pura y testeable: convierte la telemetría real del pipeline (iluminación,
 * movimiento, coherencia CIFA, piel segmentada) en un título + consejo
 * accionable. Lenguaje constructivo (qué hacer), nunca fatalista: cada
 * limitación lleva su remedio al lado.
 *
 * Prioridad: luz extrema > presencia > distancia > movimiento > coherencia
 * > bloqueo. La luz manda porque sin luz útil no hay señal que juzgar
 * (mismo criterio que la lente óptica del canvas).
 */

/**
 * Telemetría facial en vivo para la previsualización del modo gym. Cada campo
 * es opcional: la guía degrada con elegancia cuando el dato aún no existe
 * (warmup) en lugar de mostrar un marcador vacío.
 */
export interface GymPreviewStatus {
  /** Estado lumínico del tracker (OPTIMAL, LOW_LIGHT, OVEREXPOSED, ...). */
  illuminationStatus?: string;
  /** Coherencia cardíaca inter-ROI CIFA [0..1]. */
  coherence?: number;
  /** true cuando la coherencia tiene muestras suficientes. */
  coherenceWarm?: boolean;
  /** Movimiento efectivo combinado (centroide + NCC) [0..1]. */
  motionScore?: number;
  /** Píxeles de piel segmentados este frame. */
  skinPixels?: number;
  /** Pulso rastreado por el Kalman (bpm). */
  kalmanBpm?: number;
}

export interface GymGuide {
  title: string;
  hint: string;
  locked: boolean;
}

/** Píxeles de piel bajo los cuales el rostro está demasiado lejos. */
export const GYM_MIN_SKIN_PIXELS = 900;
/** Movimiento efectivo sobre el que se pide quietud. */
export const GYM_MOTION_GUIDE_THRESHOLD = 0.55;
/** Coherencia tibia bajo la que se pide fijar la mirada. */
export const GYM_COHERENCE_GUIDE_THRESHOLD = 0.35;

/**
 * Guía de encuadre derivada de datos reales: título + consejo accionable.
 */
export function resolveGymGuide(
  faceDetected: boolean | undefined,
  status: GymPreviewStatus | undefined,
): GymGuide {
  const illum = (status?.illuminationStatus ?? 'OPTIMAL').toUpperCase();
  const motion = typeof status?.motionScore === 'number' ? status.motionScore : 0;
  const coh = typeof status?.coherence === 'number' ? status.coherence : 0;
  const cohWarm = status?.coherenceWarm === true;
  const skin = typeof status?.skinPixels === 'number' ? status.skinPixels : 0;
  if (!faceDetected) {
    if (illum === 'LOW_LIGHT') {
      return { title: 'BUSCA MÁS LUZ', hint: 'Acércate a una ventana o enciende luz frontal', locked: false };
    }
    if (illum === 'OVEREXPOSED') {
      return { title: 'EVITA LA LUZ DIRECTA', hint: 'Gira el rostro fuera del sol o foco directo', locked: false };
    }
    return { title: 'COLOCA TU ROSTRO EN EL ENCUADRE', hint: 'Centra la cara en el óvalo · mira al frente', locked: false };
  }
  if (illum === 'LOW_LIGHT') {
    return { title: 'BUSCA MÁS LUZ', hint: 'Más luz frontal = lectura más rápida y estable', locked: false };
  }
  if (illum === 'OVEREXPOSED') {
    return { title: 'EVITA LA LUZ DIRECTA', hint: 'La sobreexposición borra el pulso de la piel', locked: false };
  }
  if (skin > 0 && skin < GYM_MIN_SKIN_PIXELS) {
    return { title: 'ACERCA EL ROSTRO', hint: 'Llena el óvalo con la cara (30–50 cm)', locked: false };
  }
  if (motion > GYM_MOTION_GUIDE_THRESHOLD) {
    return { title: 'MANTÉN EL MÓVIL QUIETO', hint: 'Apoya los codos y respira suave', locked: false };
  }
  if (cohWarm && coh < GYM_COHERENCE_GUIDE_THRESHOLD) {
    return { title: 'FIJA LA MIRADA AL FRENTE', hint: 'Evita hablar o mover la mandíbula', locked: false };
  }
  return { title: 'ROSTRO BLOQUEADO', hint: 'Quieto… leyendo tu pulso', locked: true };
}
