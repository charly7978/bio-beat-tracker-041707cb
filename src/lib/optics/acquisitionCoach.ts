/**
 * ENTRENADOR DE ADQUISICIÓN — Traduce el estado óptico a una instrucción.
 *
 * POR QUÉ ESTE MÓDULO EXISTE Y POR QUÉ NO ES DECORATIVO. El modelo de
 * contacto sabe distinguir "aprieta de más" de "apoya más" de "mueve el
 * dedo". Si eso no llega al usuario en palabras accionables, el trabajo del
 * motor no sirve de nada: la app seguiría diciendo "señal baja" a alguien
 * que está apretando como si le pidieran más fuerza. La diferencia entre
 * "algo va mal" y "suelta un poco el dedo" es la diferencia entre una app
 * que el usuario corrige solo y una en la que rinde.
 *
 * LA REGLA QUE GOBIERNA TODO: `UNKNOWN` NUNCA da un consejo de presión.
 * Sin evidencia no se puede decir "aprieta más": sería inventar un
 * diagnóstico. Se dice lo único verdadero, que es que aún se está
 * estabilizando.
 *
 * TONO. Instrucciones cortas, en imperativo y en segunda persona, sin
 * jerga clínica ni técnica. Cada texto cabe en la píldora de una mano sin que
 * el usuario tenga que apartar la vista del dedo.
 */

import type { ContactVerdict, ContactEvidence } from './contactModel';

export type CoachingTone = 'ok' | 'info' | 'warn' | 'hold';

export interface CoachingResult {
  /** Acción que el usuario puede hacer AHORA. */
  action: string;
  /** Frase corta que acompaña a la acción. */
  detail: string;
  tone: CoachingTone;
  /** Si el estado es transitorio y conviene esperar. */
  waiting: boolean;
}

const COACH: Record<ContactVerdict, CoachingResult> = {
  NO_CONTACT: {
    action: 'Cubre el lente',
    detail: 'Apoya la yema sobre la cámara trasera.',
    tone: 'info',
    waiting: false,
  },
  TOO_LIGHT: {
    action: 'Apoya un poco más',
    detail: 'Sin cubrirlo entero: con que apoye la yema vale.',
    tone: 'info',
    waiting: false,
  },
  TOO_FIRM: {
    action: 'Suelta un poco',
    detail: 'Estás apretando de más y la señal se aplana.',
    tone: 'warn',
    waiting: false,
  },
  OPTIMAL: {
    action: 'Mantén así',
    detail: 'Buen contacto. No muevas el dedo.',
    tone: 'ok',
    waiting: true,
  },
  UNKNOWN: {
    action: 'No muevas el dedo',
    detail: 'Midiendo el contacto…',
    tone: 'hold',
    waiting: true,
  },
};

/**
 * Devuelve la instrucción para el veredicto actual. Función pura: no toca
 * estado ni produce efectos, para que sea trivialmente testeable y para
 * que la misma veredicto produzca siempre la misma instrucción.
 */
export function coachAcquisition(verdict: ContactVerdict): CoachingResult {
  return COACH[verdict] ?? COACH.UNKNOWN;
}

/**
 * Variante con evidencia, para cuando el estado es transitorio: si los
 * píxeles están quemados, el consejo concreto es apartar el dedo, aunque el
 * veredicto aún no se haya movido por histéresis. Cubre el hueco entre
 * "saturado" y "apretado" sin esperar a que la histéresis venza.
 */
export function coachWithEvidence(
  verdict: ContactVerdict,
  ev: ContactEvidence | null,
): CoachingResult {
  if (ev && ev.saturationRatio > 0.35 && verdict !== 'TOO_FIRM') {
    return {
      action: 'Suelta un poco',
      detail: 'La imagen se está quemando por el flash.',
      tone: 'warn',
      waiting: false,
    };
  }
  return coachAcquisition(verdict);
}
