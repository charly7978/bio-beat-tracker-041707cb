/**
 * COPIA ÚNICA DEL MONITOR — Fuente única de verdad textual.
 *
 * PROBLEMA QUE RESUELVE: la misma instrucción vivía en 3-4 sitios con
 * redacciones distintas (badge 3D, cue 3D, píldora 2D, sr-only). Sin fuente
 * única, canvas y lector de pantalla pueden contradecirse.
 *
 * DISEÑO (research-first):
 * - Trust calibration (Nature Sci Rep 2026, JMIR 2025/26, Philips FHI 2025):
 *   la interfaz nunca promete lo que la señal no sostiene; cada "ajusta"
 *   explica la CAUSA, no regaña. Transparencia + feedback = confianza calibrada.
 * - Onboarding RPM (OrcHealth 2026): explicar el servicio antes del dispositivo,
 *   practicar la tarea completa, expectativas honestas (no es servicio de
 *   emergencia). De ahí la nota honesta del splash y el detalle explicativo.
 * - Mobbin 1460 flows (2026): health promedia 36 pantallas; Duolingo convierte
 *   con "tiny first lesson". Se eligen 3 pasos en una sola pantalla + guía viva,
 *   no carousel largo.
 * - Sin voz/audio de guía (constraint de producto). Solo visual + texto.
 * - Piso tipográfico: ningún string está pensado para <11px (tokens TYPE.MICRO).
 */

export type MonitorCopyKind =
  | 'idle'
  | 'cover'
  | 'center'
  | 'seal'
  | 'press'
  | 'release'
  | 'stabilizing'
  | 'measuring'
  | 'perfect';

export interface MonitorCopy {
  /** Imperativo corto, cabe en una línea (héroe). */
  action: string;
  /** Por qué — explica la causa, cálido (detalle). */
  detail: string;
}

export const MONITOR_COPY: Readonly<Record<MonitorCopyKind, MonitorCopy>> = Object.freeze({
  idle: {
    action: 'Apoya la yema sobre el lente y el flash',
    detail: 'Sin presionar. La luz necesita atravesar tu piel.',
  },
  cover: {
    action: 'Cubre el lente completo',
    detail: 'Tu pulso se lee donde la luz atraviesa la piel.',
  },
  center: {
    action: 'Centra la yema en el anillo',
    detail: 'Mueve el dedo hasta el centro del anillo.',
  },
  seal: {
    action: 'Sella los bordes',
    detail: 'La luz se escapa por el borde.',
  },
  press: {
    action: 'Apoya un poco más',
    detail: 'Cubre todo el lente sin huecos de luz.',
  },
  release: {
    action: 'Suelta un poco',
    detail: 'El pulso se aplana si aprietas.',
  },
  stabilizing: {
    action: 'Quieto… estabilizando',
    detail: 'Busco tu pulso periódico, no solo color.',
  },
  measuring: {
    action: 'Midiendo',
    detail: 'Mantén el dedo quieto.',
  },
  perfect: {
    action: 'Contacto perfecto — ya mido tu pulso',
    detail: 'Mantén así hasta completar.',
  },
});

/** Direcciones de corrección (flechas, nunca solo color). */
export const CENTER_ARROWS = Object.freeze({
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
} as const);

export type CenterArrowKey = keyof typeof CENTER_ARROWS;

/**
 * Compone la instrucción de centrado con dirección.
 * Pura y testeable: la flecha vive en el string, no solo en el canvas.
 */
export function centerCopy(vertical: 'up' | 'down' | null, horizontal: 'left' | 'right' | null): MonitorCopy {
  const base = MONITOR_COPY.center;
  const arrow =
    vertical && horizontal
      ? `${CENTER_ARROWS[vertical]}${CENTER_ARROWS[horizontal]}`
      : vertical
        ? CENTER_ARROWS[vertical]
        : horizontal
          ? CENTER_ARROWS[horizontal]
          : '';
  if (!arrow) return base;
  return {
    action: `Mueve el dedo ${arrow}`,
    detail: base.detail,
  };
}

/** Pasos del splash — primer ilustrado de 3 pasos (tutorial > jerga). */
export interface SplashStep {
  n: string;
  title: string;
  detail: string;
}

export const SPLASH_STEPS: readonly SplashStep[] = Object.freeze([
  { n: '1', title: 'Apoya la yema', detail: 'Sobre el lente y el flash traseros.' },
  { n: '2', title: 'Sin presionar', detail: 'Contacto pleno, presión neutra.' },
  { n: '3', title: 'Quieto 90 s', detail: 'Apoya el brazo y respira suave.' },
]);

/** Nota honesta del splash (trust calibration: qué se mide y qué no). */
export const SPLASH_HONEST_NOTE =
  'Bienestar general, no dispositivo médico. Estima tu pulso por la luz que atraviesa tu piel.';
