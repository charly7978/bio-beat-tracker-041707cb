import { SQI } from '@/design/tokens';

/**
 * LENGUAJE HÁPTICO — El vocabulario táctil de la aplicación.
 *
 * EL PROBLEMA QUE RESUELVE. La app tiene módulos de háptica escritos y casi no
 * los usa: durante los 60 s de medición no ocurre ni un solo evento. Este
 * módulo define un **vocabulario cerrado** donde cada firma es un significado
 * que el dedo aprende a reconocer. Con los ojos cerrados, el usuario sabe si
 * la sesión arrancó, si la señal se estabilizó o si algo va mal.
 *
 * POR QUÉ TIMING Y NO INTENSIDAD. `navigator.vibrate()` (MDN, *Vibration API*)
 * NO permite control de amplitud: solo patrones on/off en milisegundos. La
 * única forma de "vibrar suave" es cambiar el tiempo. Google (*Haptics design
 * principles*, android.com, act. feb-2026) lo dice de forma explícita:
 *
 *   "A good keyclick haptic feedback signal should last between 10 to 20
 *    milliseconds. However, the actuator may continue to ring for another
 *    20 to 50 milliseconds after a 20-millisecond input has ended. Therefore,
 *    it's best to avoid single-shot vibrations for this type of feedback."
 *
 * De ahí derivan las dos reglas duras del vocabulario:
 *   1. Todo pulso de confirmación dura entre 10 y 20 ms.
 *   2. Las firmas compuestas encadenan pulsos con pausas que los separan, en
 *      lugar de alargar un único pulso (que sonaría a zumbido).
 *
 * DISEÑO DE LAS FIRMAS. Cada patrón es visualmente distinto en la "forma":
 * número de pulsos, longitud, simetría. La similitud con un ritmo real es
 * intencionada: `arrhythmia` suena y se siente rota, igual que un ritmo
 * irregular. Esa correspondencia es lo que hace el patrón aprendible.
 */

/** Firma háptica: un significado que el dedo aprende a reconocer. */
export type HapticSignature =
  /** Confirmación de toque ligero (selección, foco, cambio de vista). */
  | 'tap'
  /** Acción importante aceptada (iniciar, detener la medición). */
  | 'commit'
  /** La medición cambia de fase hacia una más rica. */
  | 'phaseEnter'
  /** Señal estable: la lectura empieza a tener valor. */
  | 'phaseReady'
  /** Evento arrítmico detectado. NUNCA se emite si no lo emitió el pipeline. */
  | 'arrhythmia'
  /** Pérdida de señal: el usuario debe recolocar el dedo. */
  | 'degraded'
  /** Sesión completada correctamente. */
  | 'sessionEnd'
  /** Acción rechazada (permiso denegado, medición ya en curso). */
  | 'error';

export interface HapticPattern {
  /**
   * Pulsos y pausas alternados en milisegundos, empezando por pulso.
   * Longitud impar = termina en pulso. Longitud par = termina en pausa.
   * Es TODO lo que la web permite expresar: no hay dimensión de amplitud.
   */
  readonly pattern: readonly number[];
  /**
   * Si la firma puede repetirse rítmicamente durante la medición.
   * Solo `phaseReady` lo admite, y aun así la política lo limita por carga
   * cognitiva (ver `MAX_RHYTHMIC_HZ`).
   */
  readonly rhythmic: boolean;
}

/**
 * El vocabulario. Cerrado a propósito: una firma nueva obliga a decidir su
 * significado y su forma, no a improvisar un patrón suelto en un handler.
 */
export const HAPTIC: Readonly<Record<HapticSignature, HapticPattern>> = Object.freeze({
  // Un pulso corto y limpio: "te escuché".
  tap: { pattern: Object.freeze([12]), rhythmic: false },

  // Dos pulsos iguales: "aceptado". Un clic doble, como el de un interruptor.
  // La pausa es de 60 ms, no 40: el actuador sigue sonando 20-50 ms tras cada
  // pulso (guía de Google), así que con 40 ms los dos clics se funden en uno
  // largo y `commit` se vuelve indistinguible de `tap`. El test de Minimum
  // ring del vocabulario es lo que_impide repetir este error.
  commit: { pattern: Object.freeze([18, 60, 18]), rhythmic: false },

  // Tres pulsos en ascenso (14, 14, 20): "algo está PROGRESANDO". El último pulso
  // es más largo, que es como se percibe "subiendo".
  phaseEnter: { pattern: Object.freeze([14, 26, 14, 26, 20]), rhythmic: false },

  // Tres pulsos largos e iguales: "ya vale, esto ya es dato". Deliberadamente
  // más lento que `commit` para que no se confundan la acción y la confirmación.
  phaseReady: { pattern: Object.freeze([26, 50, 26, 50, 26]), rhythmic: false },

  // Cuatro pulsos largos y espaciados: patrón roto, como un ritmo irregular.
  // Es la única firma con 4 pulsos, y por eso es inconfundible.
  arrhythmia: { pattern: Object.freeze([46, 60, 46, 60, 46, 60, 46]), rhythmic: false },

  // Dos pulsos largos desiguales y lentos: "se me fue la señal". Deliberadamente
  // incómodo: no es un evento, es un aviso que requiere recolocar el dedo.
  degraded: { pattern: Object.freeze([80, 60, 80]), rhythmic: false },

  // Dos pulsos cortos y uno largo final: "se acabó". El pulso largo de cierre
  // es lo que lo distingue de `arrhythmia`, que también acaba en pulso largo.
  sessionEnd: { pattern: Object.freeze([20, 60, 20, 60, 60]), rhythmic: false },

  // Dos pulsos largos iguales: "no". Simétrico y negativo, como un rechazo.
  error: { pattern: Object.freeze([70, 50, 70]), rhythmic: false },
});

/**
 * Límite duro de ritmo para cualquier señal repetitiva.
 *
 * Racional, no capricho: por encima de ~2-3 eventos por segundo, la
 * retroalimentación deja de informar y pasa a ser carga atencional. Una
 * medición de 60 s a 3 pulsos/s son 180 eventos: el usuario apaga el sistema.
 *
 * Google dice en el mismo documento: el actuador "continues to ring" 20-50 ms
 * tras un pulso de 20 ms. A 2.2 Hz los pulsos todavía se perciben como
 * eventos separados; a 3 Hz se funden en un zumbido continuo.
 */
export const MAX_RHYTHMIC_HZ = 2.2;

/**
 * Umbral de SQI a partir del cual el pulso por latido se permite.
 *
 * Deriva de `SQI.GOOD`, el mismo umbral con el que la interfaz rotula una
 * señal como "BUENA". La paridad no es estética: si la pantalla llamara
 * "buena" a una señal que el dedo no marca, lo que se ve y lo que se siente
 * se contradirían. `hapticLanguage.test.ts` verifica esta igualdad.
 */
export const SQI_RHYTHMIC_MIN = SQI.GOOD;

/** Firma de la función de vibración, inyectable para poder testear. */
export type VibrateFn = (pattern: number[] | 0) => boolean;
