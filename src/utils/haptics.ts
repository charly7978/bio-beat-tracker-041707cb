/**
 * ADAPTADOR DE HÁPTICA LEGADO.
 *
 * POR QUÉ SIGUE EXISTIENDO. Tres funciones (`triggerSessionStartHaptic`,
 * `triggerSessionEndHaptic`, `triggerCalibrationCompleteHaptic`) se llamaban
 * desde hooks que no tienen acceso al hub de React. En vez de duplicar sus
 * patrones aquí —que es como estas cinco funciones acabaron contradiciendo el
 * vocabulario: vibraban 45 ms, 200 ms y `[150,100,150]` sin que nadie hubiera
 * decidido esos números— se delegan en el vocabulario central.
 *
 * LO QUE ESTÁ PROHIBIDO. Nada en este archivo compone un patrón. Si mañana se
 * añade una firma, se añade a `HAPTIC` y este archivo la expone; no se
 * inventa un patrón aquí. `scripts/check-feedback.mjs` vigila que no se
 * introduzca un `navigator.vibrate` nuevo.
 *
 * NOTA SOBRE CAPACITOR. Se conserva el intento nativo porque en el APK
 * `Haptics.impact` sí controla la AMPLITUD, y el vocabulario temporal de la web
 * no describe bien los impactos nativos. El `catch` no es decorativo: en web
 * `Haptics` lanza, y ese es el camino normal fuera del APK.
 */
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { logWarn } from './logger';
import { HAPTIC, type HapticSignature } from '@/feedback/hapticLanguage';

const HAPTICS_SCOPE = 'Haptics';

/**
 * Traduce UNA firma del vocabulario a la mejor capacidad de la plataforma.
 *
 * `Haptics.notification` solo admite Success/Warning/Error, así que el mapeo
 * se hace por URGENCIA de la firma, no por nombre. Es una traducción, no una
 * decisión: qué firma corresponde a qué urgency ya está decidido en
 * `hapticLanguage.ts`.
 */
const NATIVE_URGENCY: Partial<
  Record<HapticSignature, 'light' | 'medium' | 'success' | 'warning' | 'error'>
> = {
  tap: 'light',
  phaseEnter: 'light',
  phaseReady: 'medium',
  commit: 'medium',
  sessionEnd: 'success',
  degraded: 'warning',
  error: 'error',
  arrhythmia: 'warning',
};

/**
 * Emite una firma por la vía nativa y, si la plataforma no la soporta, cae al
 * patrón temporal del vocabulario.
 */
async function emit(signature: HapticSignature): Promise<void> {
  const urgency = NATIVE_URGENCY[signature] ?? 'light';
  try {
    if (urgency === 'success' || urgency === 'warning' || urgency === 'error') {
      await Haptics.notification({
        type:
          urgency === 'success'
            ? NotificationType.Success
            : urgency === 'warning'
              ? NotificationType.Warning
              : NotificationType.Error,
      });
    } else {
      await Haptics.impact({
        style: urgency === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light,
      });
    }
  } catch {
    // Fuera del APK (web) es el camino NORMAL, no una anomalía. El patrón del
    // vocabulario es la respuesta definitiva.
    try {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([...HAPTIC[signature].pattern]);
      }
    } catch {
      logWarn(HAPTICS_SCOPE, 'Vibrate fallback failed for ' + signature);
    }
  }
}

/** Sesión de monitoreo iniciada. Tactil + sonoro, en el mismo instante. */
export async function triggerSessionStartHaptic(): Promise<void> {
  await emit('phaseEnter');
}

/** Sesión completada correctamente. Tactil + sonoro. */
export async function triggerSessionEndHaptic(): Promise<void> {
  await emit('sessionEnd');
}

/**
 * Calibración de señal completada.
 *
 * Antes vibraba 100 ms, un solo pulso largo: exactamente el "zumbido" que el
 * vocabulario prohíbe. Ahora usa `phaseReady`, que es lo que el usuario está
 * sintiendo en realidad: "la señal ya se puede leer".
 */
export async function triggerCalibrationCompleteHaptic(): Promise<void> {
  await emit('phaseReady');
}

/**
 * Arritmia detectada por el pipeline.
 *
 * Solo se llama cuando el pipeline emitió el evento (`ARRITMIA DETECTADA`),
 * nunca por una inferencia local. La firma `arrhythmia` es deliberadamente la
 * más larga y asimétrica del vocabulario: 4 pulsos. Es lo único en la app que
 * interrumpe, y tiene que distinguirse de un latido normal con el móvil en el
 * bolsillo y sin mirar la pantalla.
 */
export async function triggerArrhythmiaHaptic(): Promise<void> {
  await emit('arrhythmia');
}
