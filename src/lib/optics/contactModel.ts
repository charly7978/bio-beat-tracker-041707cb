/**
 * MODELO DE CONTACTO ÓPTICO — Lee la presión del dedo en la propia imagen.
 *
 * POR QUÉ EXISTE Y POR QUÉ NO HAY UN SENSOR DE PRESIÓN. Un móvil no mide
 * fuerza. La app solo tiene una cámara. Y sin embargo, la literatura dice
 * que la presión de contacto "markedly alters the PPG waveform amplitude"
 * (Chandrasekhar, IEEE TBME 2020) y que deforma tanto la morfología que
 * degrada HRV un 41-46 % (Pham et al., Sci Rep 2025). Durante dos años el
 * usuario ha atribuido su problema a "micro-temblor"; este módulo es la
 * respuesta: la presión se ve en la imagen.
 *
 * LA FIRMA ÓPTICA, Y POR QUÉ ES FÍA.
 *   - El DC (nivel de reflectancia) es MONÓTONO con la presión: el dedo
 *     aplasta la piel contra el vidrio, acerca el tejido y reduce la
 *     dispersión. Más presión, más luz devuelta.
 *   - El AC/DC (pulsatilidad) es NO MONÓTONO: crece con la presión, tiene
 *     un máximo, y luego CAE. La caída tiene causa: al apretar más se
 *     expulsan primero las arteriolas y vênulas, y solo queda sangre
 *     capilar, que late menos.
 *
 * Esa forma —DC que sube, AC/DC que sube y luego baja— es la firma. Por eso
 * el módulo NO necesita fuerza: necesita las dos mitades de la curva.
 *
 * POR QUÉ LAS VENTANAS SON POR SESIÓN. Cada piel, cada dedo y cada sensor
 * tienen una curva presión-respuesta distinta. Un óptimo absoluto sería una
 * constante fisiológica inventada. Aquí la ventana se aprende de lo que el
 * usuario ya hizo en ESTA sesión: si en algún momento hubo buena
 * pulsatilidad, ese es el objetivo al que volver.
 *
 * LO QUE ESTE MÓDULO NO HACE. No inventa señal. No suaviza picos. Solo
 * clasifica lo que la cámara ya midió, y cuando no tiene evidencia
 * suficiente dice UNKNOWN en vez de adivinar.
 */

import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { RingF32 } from '@/utils/RingBuffer';

export type ContactVerdict =
  | 'NO_CONTACT'
  | 'TOO_LIGHT'
  | 'OPTIMAL'
  | 'TOO_FIRM'
  | 'UNKNOWN';

export interface ContactEvidence {
  /** DC medio de reflectancia 0..255. Monótono con la presión. */
  dcLevel: number;
  /** Rango robusto p5..p95 de la serie AC de la ventana reciente. */
  acRange: number;
  /** acRange / dcLevel. NO monótono: este es el que tiene óptimo. */
  pulsatility: number;
  /** Frames acumulados de contacto. Por debajo del mínimo ⇒ UNKNOWN. */
  evidenceFrames: number;
  /** Fracción de píxeles quemados 0..1. */
  saturationRatio: number;
}

export interface ContactModelState {
  /** Historial de AC, para el rango robusto y para aprender la ventana. */
  acHistory: RingF32;
  /** Frames consecutivos con la misma lectura que el veredicto actual. */
  stableFrames: number;
  /** Frames de contacto acumulado (se resetea al perder contacto). */
  contactFrames: number;
  /** La mejor pulsatilidad vista en esta sesión. Es el objetivo a volver. */
  sessionBestPulsatility: number;
  /** El DC en el que se logró esa pulsatilidad. */
  sessionBestDc: number;
  /** Veredicto anterior, base de la histéresis. */
  lastVerdict: ContactVerdict;
  /** Frames que el veredicto candidato lleva sosteniéndose. */
  verdictFrames: number;
  /** Relleno, no alocado: el bucle corre a 30-60 fps. */
  scratch: Float32Array;
}

export function createContactModelState(): ContactModelState {
  const O = VITAL_THRESHOLDS.OPTICS;
  return {
    acHistory: new RingF32(O.AC_WINDOW),
    stableFrames: 0,
    contactFrames: 0,
    sessionBestPulsatility: 0,
    sessionBestDc: 0,
    lastVerdict: 'UNKNOWN',
    verdictFrames: 0,
    scratch: new Float32Array(O.AC_WINDOW),
  };
}

export function resetContactModelState(state: ContactModelState): void {
  // `reset()` y no `clear()`: es el nombre real de la API de RingF32. El
  // buffer no se borra (las lecturas se filtran por `filled`), que es
  // justamente lo que evita trabajo por frame.
  state.acHistory.reset();
  state.stableFrames = 0;
  state.contactFrames = 0;
  state.sessionBestPulsatility = 0;
  state.sessionBestDc = 0;
  state.lastVerdict = 'UNKNOWN';
  state.verdictFrames = 0;
}

/**
 * Descarta SOLO la evidencia acumulada, conservando el veredicto y su
 * contador de hist�resis.
 *
 * POR QU� HACE FALTA. Perder el dedo tiene que reiniciar la historia del
 * pulso (si no, la AC de antes se mezclar�a con la de despu�s), pero si
 * esa llamada limpiara tambi�n `verdictFrames`, entonces en cada frame sin
 * contacto el contador volver�a a cero y la hist�resis NUNCA llegar�a a
 * cumplirse: `NO_CONTACT` ser�a inalcanzable y la app nunca reconocer�a
 * que le quitaron el dedo. Es un bug real que encontr� el test de
 * "sin dedo es NO_CONTACT".
 */
function resetEvidenceOnly(state: ContactModelState): void {
  state.acHistory.reset();
  state.stableFrames = 0;
  state.contactFrames = 0;
}

/**
 * Rango robusto p5..p95 de la serie AC. Un solo artefacto no puede mover el
 * rango ni el veredicto. Es la misma razón por la que el resto del repo
 * usa `robustBounds`.
 */
export function robustAcRange(state: ContactModelState): number {
  const n = state.acHistory.copyTailInto(state.scratch, state.scratch.length);
  if (n < 8) return 0;
  const sorted = Array.from(state.scratch.subarray(0, n)).sort((a, b) => a - b);
  const p5 = sorted[Math.floor(n * 0.05)] ?? 0;
  const p95 = sorted[Math.floor(n * 0.95)] ?? 0;
  return Math.max(0, p95 - p5);
}

/**
 * Extrae la evidencia de UN fotograma y avanza el historial de AC.
 *
 * `acAmplitude` es la amplitud AC que ya midió el pipeline: aquí no se
 * calcula, solo se agrega y se extrae el rango robusto.
 *
 * `hintGeometry` (opcional): prior geométrico 0..1 de MediaPipe.
 * Solo puede EXIGIR más frames para OPTIMAL (retrasar veredicto favorable),
 * nunca adelantarlo. Implementado en updateContact.
 */
export function observeContact(
  state: ContactModelState,
  dcLevel: number,
  acAmplitude: number,
  saturationRatio: number,
  _hintGeometry?: number,
): ContactEvidence {
  const O = VITAL_THRESHOLDS.OPTICS;
  state.acHistory.push(acAmplitude);
  state.contactFrames++;

  const acRange = robustAcRange(state);
  // El ratio solo es interpretable con un DC suficiente: con el dedo fuera,
  // dividir por ~0 daría un número enorme y falso.
  const usableDc = Math.max(dcLevel, O.PULSATILITY_DC_FLOOR);
  const pulsatility = acRange / usableDc;

  return {
    dcLevel,
    acRange,
    pulsatility,
    evidenceFrames: state.contactFrames,
    saturationRatio,
  };
}

/**
 * Clasifica el contacto. Muta `state` y no aloca (hot path).
 *
 * EL ORDEN IMPORTA. Se evalúa primero lo que es un hecho físico inequívoco
 * (píxeles quemados), después el caso que solo puede ser presión excesiva
 * (DC alto Y pulsatilidad mala a la vez), y por último el resto. Invertirlo
 * permitiría que un dedo bien iluminado se clasificara como apretado.
 *
 * `hintGeometry` (opcional): prior geométrico 0..1 de MediaPipe.
 * Solo puede EXIGIR más frames para OPTIMAL (retrasar veredicto favorable),
 * nunca adelantarlo. Geometría perfecta + señal nula ⇒ NO OPTIMAL.
 */
export function updateContact(
  state: ContactModelState,
  ev: ContactEvidence,
  hintGeometry?: number,
): ContactVerdict {
  const O = VITAL_THRESHOLDS.OPTICS;

  // 1. Sin contacto físico: el DC cae a nivel de escena. Hecho, no opinión.
  if (ev.dcLevel < O.DC_MIN) {
    resetEvidenceOnly(state);
    return settleVerdict(state, 'NO_CONTACT');
  }

  // 2. Historia insuficiente: NO se afirma nada. Preferimos callar a mentir.
  //    Si hay hintGeometry bajo, exigimos MÁS frames (retraso asimétrico).
  const minFrames = hintGeometry !== undefined && hintGeometry < 0.5
    ? O.MIN_EVIDENCE_FRAMES + 8  // EXTRA_STABLE_FRAMES del config
    : O.MIN_EVIDENCE_FRAMES;
  if (ev.evidenceFrames < minFrames) {
    return settleVerdict(state, 'UNKNOWN');
  }

  // 3. Píxeles quemados: la señal está perdida por saturación, no por
  //    presión. Clasificarlo como baja calidad genérica escondería la causa.
  if (ev.saturationRatio > O.SATURATION_FORCE_FIRM) {
    return settleVerdict(state, 'TOO_FIRM');
  }

  // 4. Presión excesiva: DC alto Y pulsatilidad mala. Las DOS a la vez.
  //    Con una sola no basta: si ambas por separado dieran el mismo
  //    veredicto, no estarían midiendo dos cosas distintas.
  if (ev.dcLevel > O.TOO_FIRM_DC && ev.pulsatility < O.OPTIMAL_FLOOR) {
    return settleVerdict(state, 'TOO_FIRM');
  }

  // 5. Presión insuficiente: hay dedo pero la sangre venosa domina y la
  //    arterial no entra en la ventana. Es el caso "apoya, no tapes".
  if (ev.pulsatility < O.PULSATILITY_FLOOR) {
    return settleVerdict(state, 'TOO_LIGHT');
  }

  // 6. Señal buena. Se guarda como referencia de la sesión: si el usuario
  //    apretó de más, el objetivo al que volver es ESTE punto, no uno fijo.
  if (ev.pulsatility > state.sessionBestPulsatility) {
    state.sessionBestPulsatility = ev.pulsatility;
    state.sessionBestDc = ev.dcLevel;
  }

  // 7. GEOMETRÍA: prior asimétrica. Geometría mala (hintGeometry < 0.5)
  //    NO permite OPTIMAL aunque la señal sea buena.
  //    Geometría buena NO suma: la señal manda.
  if (hintGeometry !== undefined && hintGeometry < 0.5) {
    return settleVerdict(state, 'TOO_LIGHT');
  }

  return settleVerdict(state, 'OPTIMAL');
}

/**
 * Histéresis. Un veredicto nuevo tiene que aguantar HYSTERESIS_FRAMES antes
 * de sustituir al anterior. Sin esto, cruzar un umbral por un fotograma
 * haría parpadear la guía del usuario, que es justo lo que hace que una app
 * de medición parezca poco fiable.
 */
function settleVerdict(state: ContactModelState, candidate: ContactVerdict): ContactVerdict {
  const O = VITAL_THRESHOLDS.OPTICS;
  if (candidate === state.lastVerdict) {
    state.verdictFrames = 0;
    state.stableFrames++;
    return state.lastVerdict;
  }
  state.verdictFrames++;
  if (state.verdictFrames >= O.HYSTERESIS_FRAMES) {
    state.lastVerdict = candidate;
    state.verdictFrames = 0;
  }
  return state.lastVerdict;
}

/**
 * Calidad 0..1 dentro de la ventana buena, para las métricas de la UI.
 * Usa la distancia a la mejor pulsatilidad de la sesión, no un absoluto.
 */
export function contactQuality(state: ContactModelState, ev: ContactEvidence): number {
  if (state.sessionBestPulsatility <= 0) return 0;
  const ratio = ev.pulsatility / state.sessionBestPulsatility;
  return ratio <= 0 ? 0 : ratio >= 1 ? 1 : ratio;
}

/** Objetivo de reflectancia al que el lazo de exposición debe llevar la señal. */
export function targetDcFor(state: ContactModelState): number {
  const O = VITAL_THRESHOLDS.OPTICS;
  // Si la sesión ya encontró un punto bueno, se apunta a él. Antes de eso,
  // el objetivo es el nominal: no hay información para afinar.
  return state.sessionBestPulsatility > 0
    ? Math.max(O.DC_MIN, Math.min(O.DC_MAX, state.sessionBestDc))
    : O.DC_TARGET;
}
