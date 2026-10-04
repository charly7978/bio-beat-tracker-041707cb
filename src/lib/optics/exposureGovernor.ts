/**
 * GOBERNADOR DE EXPOSICIÓN — Lazo cerrado sobre la compensación de la cámara.
 *
 * POR QUÉ EXISTE. En la app había un PID completo escrito
 * (`computeSkinGuidePID`, CameraView.tsx:85, con Kp/Ki/Kd y anti-windup) que
 * NUNCA SE EJECUTABA: `optimizeForFinger` se llamaba una sola vez al entrar
 * en STABLE_CONTACT. Mientras tanto, el auto-exposición de la cámara sigue
 * persiguiendo un gris medio, y cuando el dedo tapa el lente la escena
 * entera cambia de luminancia. Resultado: la deriva del DC que este módulo
 * elimina. Este archivo sustituye al PID muerto; el código viejo se elimina.
 *
 * POR QUÉ `decide()` ES PURO Y DEVOLVE EL NÚMERO. `applyConstraints`
 * devuelve `Promise`. Si la decisión viviera dentro de la llamada, el lazo
 * quedaría bloqueado por promesas pendientes y no podría decidir "no tocar"
 * mientras la anterior está en vuelo. Aquí decide el motor; aplica
 * `CameraView`, que es el único que puede ser asíncrono.
 *
 * POR QUÉ EL ANTI-WINDUP ES POR SATURACIÓN Y NO POR ACUMULACIÓN. Cuando la
 * compensación llega a su tope y la señal sigue oscura, la integral seguiría
 * creciendo y al desaturar la cámara daría un salto enorme. Se acumula solo
 * mientras la salida NO está saturada.
 *
 * CamPressID (TU Delft, MASS 2022) establece que exposición, ISO y ganancia
 * interactúan con la presión de contacto: son un solo sistema de control, no
 * dos. Por eso el objetivo viene del modelo de contacto, no de un valor fijo.
 */

import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

export interface ExposureCapability {
  /** La plataforma acepta `exposureCompensation`. */
  compensation: boolean;
  min: number;
  max: number;
  step: number;
  /** La plataforma acepta `exposureMode: 'manual'`. */
  manualMode: boolean;
  currentCompensation: number;
}

export interface ExposureDecision {
  /** Cambio a aplicar, en pasos de compensación. 0 = no tocar. */
  delta: number;
  reason: 'SEEK_TARGET' | 'HOLD' | 'SATURATED' | 'UNDERSHOOT' | 'UNSUPPORTED' | 'RATE_LIMIT';
  /** Valor absoluto resultante, ya acotado a [min, max]. */
  nextCompensation: number;
}

export interface ExposureGovernorState {
  prevError: number;
  integral: number;
  /** Frames desde el último cambio. Impide actuar antes de que asiente. */
  framesSinceChange: number;
  /** Marca de tiempo del último cambio, para el tope de frecuencia. */
  lastChangeMs: number;
  /** Contador de cambios, para el diagnóstico del lazo. */
  changes: number;
}

export function createExposureGovernorState(): ExposureGovernorState {
  return { prevError: 0, integral: 0, framesSinceChange: 0, lastChangeMs: -Infinity, changes: 0 };
}

export function resetExposureGovernorState(state: ExposureGovernorState): void {
  state.prevError = 0;
  state.integral = 0;
  state.framesSinceChange = 0;
  state.lastChangeMs = -Infinity;
  state.changes = 0;
}

/**
 * Decide el próximo paso. **Puro**: no toca la cámara, no retorna promesa.
 *
 * `measuredDc` es la reflectancia real medida en el fotograma; `targetDc` la
 * que el modelo de contacto quiere.
 *
 * POR QUÉ NO HAY UN PARÁMETRO `sign`. La compensación de exposición positiva
 * significa MÁS luz, es decir MÁS reflectancia. Así que el error
 * `targetDc - measuredDc` ya trae el signo correcto: si la escena está más
 * oscura que el objetivo, el error es positivo y hay que subir; si está más
 * clara, es negativo y hay que bajar. Una versión anterior de esta función
 * multiplicaba por un `sign` externo, y el test de "escena clara pide BAJAR"
 * destapó que eso invertía la decisión: la app habría buscado más luz
 * justo cuando la había de sobra, empeorando la saturación. El parámetro se
 * eliminó en vez de documentarse, porque era el error.
 */
export function decideExposure(
  state: ExposureGovernorState,
  measuredDc: number,
  targetDc: number,
  cap: ExposureCapability,
  nowMs: number,
): ExposureDecision {
  const E = VITAL_THRESHOLDS.OPTICS.EXPOSURE;

  // 1. Sin soporte: se dice, no se finge. El resto del motor sigue operando.
  if (!cap.compensation) {
    return { delta: 0, reason: 'UNSUPPORTED', nextCompensation: cap.currentCompensation };
  }

  // 2. Tope de frecuencia. Cambiar la exposición más rápido es inútil (el
  //    sensor tarda en responder) e induce parpadeo visible.
  const minGap = E.MIN_INTERVAL_MS;
  if (nowMs - state.lastChangeMs < minGap || state.framesSinceChange < E.SETTLE_FRAMES) {
    return { delta: 0, reason: 'RATE_LIMIT', nextCompensation: cap.currentCompensation };
  }

  // 3. Error con zona muerta. Por debajo, no se toca nada: `HOLD` es el
  //    estado por defecto y el que debe ganarse, no elXdefault.
  const error = targetDc - measuredDc;
  if (Math.abs(error) < E.DEADZONE) {
    state.prevError = error;
    state.framesSinceChange++;
    return { delta: 0, reason: 'HOLD', nextCompensation: cap.currentCompensation };
  }

  // 4. PID.
  const derivative = error - state.prevError;
  state.prevError = error;
  const raw = E.KP * error + E.KI * state.integral + E.KD * derivative;

  // 5. Anti-windup por saturación: el término integral SOLO se acumula si
  //    la salida NO está saturada. Sin esta guarda, la integral crece
  //    mientras la cámara está clavada en un tope y al liberarse produce un
  //    salto que arruina la señal.
  const wouldSaturate =
    (raw > 0 && cap.currentCompensation >= cap.max - cap.step) ||
    (raw < 0 && cap.currentCompensation <= cap.min + cap.step);
  if (!wouldSaturate) {
    state.integral += error;
    if (state.integral > E.INTEGRAL_LIMIT) state.integral = E.INTEGRAL_LIMIT;
    if (state.integral < -E.INTEGRAL_LIMIT) state.integral = -E.INTEGRAL_LIMIT;
  }

  const stepped = Math.max(-E.MAX_STEP, Math.min(E.MAX_STEP, Math.round(raw)));
  const delta = stepped === 0 ? 0 : stepped;
  const nextCompensation = cap.currentCompensation + delta;

  // 6. ¿El paso lleva a saturar? Entonces ya no hay nada que hacer aquí:
  //    avisarlo es más útil que seguir pidiendo cambios que noRatings.
  const saturatedHigh = nextCompensation >= cap.max && delta > 0;
  const saturatedLow = nextCompensation <= cap.min && delta < 0;
  if (saturatedHigh || saturatedLow) {
    state.framesSinceChange++;
    return {
      delta: 0,
      reason: saturatedHigh ? 'SATURATED' : 'UNDERSHOOT',
      nextCompensation: cap.currentCompensation,
    };
  }

  state.framesSinceChange = 0;
  state.lastChangeMs = nowMs;
  state.changes++;
  return { delta, reason: 'SEEK_TARGET', nextCompensation };
}
