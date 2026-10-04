import type { MeasurementPhase } from '@/design/phaseModel';
import { HAPTIC, MAX_RHYTHMIC_HZ, SQI_RHYTHMIC_MIN, type HapticSignature } from './hapticLanguage';

/**
 * POLÍTICA HÁPTICA — Decide SI vibrar, CUÁNDO y con qué patrón.
 *
 * Aquí vive la decisión, no en los componentes. Un componente que quiera
 * vibrar pide una firma; nunca compone un patrón por su cuenta. Esa
 * centralización es lo que permite garantizar cuatro cosas que de otro modo
 * dependen de que cada llamada se acuerde:
 *
 *   1. En reposo no se siente nada. Una app que vibra sola cansa y da miedo.
 *   2. Lo que se siente es lo que se ve. Si la pantalla dice "estable" y el
 *      dedo no marca, la jerarquía se contradice.
 *   3. Nunca se marca algo que el pipeline no emitió. El pulso por latido
 *      exige `hasRealBeat`; sin él, no hay vibración. Esto es la frontera
 *      entre "retroalimentación" y "lectura falsa", y no se cruza.
 *   4. Quien pide menos movimiento no pierde el "hecho". `prefers-reduced-
 *      motion` silencia lo rítmico, no las confirmaciones.
 */

export interface HapticContext {
  /** Fase actual de la medición. */
  phase: MeasurementPhase;
  /** SQI 0-100. Cualquier valor fuera de rango se trata como "sin señal". */
  sqi: number;
  /**
   * El pipeline emitió un latido real en este frame.
   *
   * Viene de `isPeak`, que lo fija `HeartBeatProcessor` a partir de picos
   * detectados sobre la señal filtrada. Nunca se calcula aquí.
   */
  hasRealBeat: boolean;
  /** Modo de captura. NO debe afectar a la política: M3 existe en ambos. */
  mode?: 'finger' | 'gym';
  /** El usuario activó la háptica. */
  enabled: boolean;
  /** `prefers-reduced-motion` del sistema. */
  reducedMotion: boolean;
}

export interface HapticDecision {
  vibrate: boolean;
  /** Patrón a emitir, alternando on/off empezando por pulso. */
  pattern: number[];
  /** Por qué sí o por qué no. Auditable: los tests lo verifican. */
  reason: string;
}

function no(reason: string): HapticDecision {
  return { vibrate: false, pattern: [], reason };
}

function yes(pattern: readonly number[], reason: string): HapticDecision {
  return { vibrate: true, pattern: [...pattern], reason };
}

/**
 * Firmas que el usuario dispara con un toque. Son la excepción a la regla de
 * "solo en medición": son eventos discretos, no fondo, y existen para que el
 * dedo confirme que la pantalla respondió.
 */
const USER_INITIATED: ReadonlySet<HapticSignature> = new Set([
  'tap',
  'commit',
  'sessionEnd',
  'error',
]);

/** Firmas que describen un evento del pipeline, no un toque del usuario. */
const PIPELINE_INITIATED: ReadonlySet<HapticSignature> = new Set([
  'phaseEnter',
  'phaseReady',
  'arrhythmia',
  'degraded',
]);

/**
 * Fases en las que la medición está EN MARCHA: hay un dedo o un rostro en el
 * encuadre y el usuario está midiendo.
 *
 * Se usa para decidir si una firma descrita por el pipeline tiene sentido. La
 * arritmia, por ejemplo, es un evento de la señal medida: solo es interpretable
 * si la señal se está midiendo. En M0 (en espera) o M4 (resultado ya cerrado)
 * un "ARRITMIA" no significaría nada y confundiría al usuario.
 */
function isMeasuring(phase: MeasurementPhase): boolean {
  return phase === 'M1_PLACING'
    || phase === 'M2_STABILIZING'
    || phase === 'M3_MEASURING';
}

/**
 * Decide si una firma debe emitirse.
 *
 * La regla de oro: **una firma iniciada por el pipeline solo suena cuando la
 * medición está en marcha.** Una arritmia detectada mientras no se mide no
 * significa nada, y confundiría al usuario.
 */
export function decideHaptic(ctx: HapticContext, signature: HapticSignature): HapticDecision {
  if (!ctx.enabled) return no('háptica desactivada por el usuario');

  const known = HAPTIC[signature] !== undefined;
  if (!known) return no(`firma desconocida: ${signature}`);

  if (PIPELINE_INITIATED.has(signature) && !isMeasuring(ctx.phase)) {
    return no(`firma de pipeline "${signature}" fuera de medición (fase ${ctx.phase})`);
  }

  if (ctx.reducedMotion) {
    // Las confirmaciones sobreviven: pedir menos movimiento no es pedir menos
    // información. Lo que se apaga es lo que se repite 60 s.
    if (!USER_INITIATED.has(signature)) {
      return no(`prefers-reduced-motion desactiva "${signature}"`);
    }
  }

  return yes(HAPTIC[signature].pattern, `firma "${signature}" permitida`);
}

/**
 * ¿El SQI es una medición creíble?
 *
 * No basta con `sqi < GOOD` para descartar: hay tres formas de que un SQI
 * inválido se escape a un lado o al otro.
 *
 *   - `NaN`: toda comparación con NaN es `false`, así que `NaN < 60` NO
 *     dispara el descarte y el NaN pasaría como si fuera señal perfecta.
 *   - `Infinity` y valores absurdos: no son menores que 60, así que tampoco
 *     se descartan. Un SQI de 1e9 no es "señal excelente": es un bug aguas
 *     arriba, y vibrar por latido sobre él marcaría una lectura que no
 *     existe.
 *   - Negativos: sí pasarían el descarte, pero se normalizan igual aquí.
 *
 * La regla es: solo un SQI **finito y dentro de 0..100** puede habilitar el
 * pulso. Cualquier otra cosa se trata como "no hay señal", que es la postura
 * que el proyecto ya aplica en todo lo demás (priorizar "sin lectura" sobre
 * "lectura falsa").
 */
function isPlausibleSqi(sqi: number): boolean {
  return Number.isFinite(sqi) && sqi >= 0 && sqi <= 100;
}
export function decideBeatHaptic(ctx: HapticContext): HapticDecision {
  if (!ctx.enabled) return no('háptica desactivada por el usuario');
  if (ctx.phase !== 'M3_MEASURING') {
    // Solo cuando la lectura ya tiene valor. Antes, la pantalla guía; el dedo
    // solo confirma lo que se ve.
    return no(`pulso por latido solo en M3 (fase ${ctx.phase})`);
  }
  if (ctx.reducedMotion) return no('prefers-reduced-motion desactiva el pulso rítmico');
  if (!ctx.hasRealBeat) return no('sin latido real en este frame');
  if (!isPlausibleSqi(ctx.sqi)) {
    return no(`SQI no creíble (${ctx.sqi}): se trata como ausencia de señal`);
  }
  if (ctx.sqi < SQI_RHYTHMIC_MIN) {
    return no(`SQI ${Math.round(ctx.sqi)} por debajo de ${SQI_RHYTHMIC_MIN}`);
  }
  // Un pulso simple y corto (12 ms, dentro del rango 10-20 ms de la guía de
  // Google): el latido se marca, no se decora. No se compone el patrón aquí
  // a mano — se toma del vocabulario, para que el dedo aprenda la misma forma
  // que en el resto de la app.
  return yes([HAPTIC.tap.pattern[0]], 'latido real confirmado');
}

/**
 * Calcula cada cuántos latidos se emite un pulso, para no pasar de
 * `MAX_RHYTHMIC_HZ`.
 *
 * Devuelve 1 (pulsar en cada latido) mientras la frecuencia esté por debajo
 * del límite, y un divisor entero por encima. Ej.: a 180 lpm son 3 Hz → cada
 * 2 latidos → 1.5 Hz, por debajo del tope.
 */
export function beatsPerPulse(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) return 1;
  const hz = bpm / 60;
  if (hz <= MAX_RHYTHMIC_HZ) return 1;
  return Math.ceil(hz / MAX_RHYTHMIC_HZ);
}
