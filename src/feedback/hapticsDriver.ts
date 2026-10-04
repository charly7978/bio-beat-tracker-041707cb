import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { isNative } from '@/lib/device/platform';
import { HAPTIC, type HapticSignature, type VibrateFn } from './hapticLanguage';

/**
 * DRIVER DE HÁPTICA — Traduce una FIRMA a la API que la plataforma soporta.
 *
 * POR QUÉ EXISTE. La app se probó en Android y no vibraba. La causa: el hub
 * usaba SOLO `navigator.vibrate`, que MDN marca como **no Baseline** —no
 * funciona en algunos de los navegadores más usados— y cuyo soporte en WebView
 * es desigual. Mientras tanto, `@capacitor/haptics` estaba instalado, con el
 * permiso VIBRATE concedido y el bridge registrado en el proyecto Android, y
 * nadie lo llamaba. Este driver usa lo que ya estaba.
 *
 * LAS DOS APIs NO SON INTERCAMBIABLES.
 *   - `navigator.vibrate`: patrones on/off en ms. SIN amplitud, con la guía de
 *     Android de por medio (10–20 ms por pulso, evitar one-shot legacy).
 *     Es el piso: si esto falla, no hay táctil.
 *   - `Haptics.impact/notification`: amplitud REAL (`Light`/`Medium`/`Heavy`) y
 *     feedback del sistema. Es el techo: es lo que un Android sabe hacer.
 *
 * LA FIRMA NO CAMBIA ENTRE PLATAFORMAS. "arrhythmia" significa lo mismo en un
 * portátil y en un teléfono. Lo que cambia es CÓMO se juega: en web, timing
 * extraído del vocabulario; en nativo, el estilo de impacto más cercano a la
 * urgencia de esa firma.
 *
 * SINCRONO A PROPÓSITO. `play()` se llama desde `onBeat()`, que corre en cada
 * frame del bucle de render. El puente de Capacitor devuelve `Promise<void>`, así
 * que se dispara y NO se espera: encadenar un `.then()` por frame acumularía
 * microtareas sin límite a 60 Hz. El error se guarda en `lastError` para
 * diagnóstico y nunca se propaga al hot path.
 */

export type HapticsBackend = 'native' | 'web' | 'none';

export interface HapticsDriver {
  readonly backend: HapticsBackend;
  /** SYNCRONO: corre en el hot path. No retorna Promise. */
  play(signature: HapticSignature): void;
  /** Corta la vibración en curso. */
  cancel(): void;
  /** Último error del backend, para diagnóstico en dispositivo. */
  readonly lastError: string | null;
  /**
   * El backend se cerró por fallo. `false` = sano, `true` = cerrado tras un
   * error. El hub lo usa para no seguir contando emisiones que no ocurren.
   */
  readonly disabled: boolean;
}

/**
 * Interfaz mínima del plugin, inyectable para tests. El módulo real de
 * Capacitor cumple esta forma; los tests pasan un doble.
 */
export interface HapticsApi {
  impact(opts: { style: ImpactStyle }): Promise<void>;
  notification(opts: { type: NotificationType }): Promise<void>;
}

export interface HapticsDriverDeps {
  /** Sobrescribe la detección de plataforma (tests). */
  native?: boolean;
  /** Sobrescribe el plugin nativo (tests). */
  api?: HapticsApi | null;
  /** Sobrescribe `navigator.vibrate` (tests). */
  vibrate?: VibrateFn | null;
}

/**
 * URGENCIA de cada firma en la API nativa.
 *
 * `Haptics.notification` solo admite Success / Warning / Error, así que el
 * mapeo es por urgencia, no por nombre de firma. Es una traducción, no una
 * decisión: qué urgencia corresponde a qué firma ya está decidido en
 * `hapticLanguage.ts` y aquí solo se proyecta al dominio de la API nativa.
 */
const NATIVE_URGENCY: Readonly<
  Record<HapticSignature, 'light' | 'medium' | 'success' | 'warning' | 'error'>
> = Object.freeze({
  tap: 'light',
  commit: 'medium',
  phaseEnter: 'light',
  phaseReady: 'medium',
  sessionEnd: 'success',
  degraded: 'warning',
  error: 'error',
  arrhythmia: 'warning',
});

/** `navigator.vibrate` real, o `null` si esta plataforma no lo tiene. */
function webVibrateFn(): VibrateFn | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { vibrate?: VibrateFn };
  if (typeof nav.vibrate !== 'function') return null;
  // Envoltura: invocado desligado del objeto, porque en algunos WebView
  // `navigator.vibrate` lanza "Illegal invocation" con `this` nulo.
  return (pattern) => nav.vibrate(pattern);
}

class HapticsDriverImpl implements HapticsDriver {
  readonly backend: HapticsBackend;
  private readonly api: HapticsApi | null;
  private readonly vibrate: VibrateFn | null;
  private errorText: string | null = null;
  /**
   * Cerrojo de fallo. Un actuador que lanza en cada intento no se va a
   * arreglar reintentando 70 veces por sesión: tras el primer fallo el canal se
   * cierra y se informa. Sin esto, una app con el driver roto acumula 70
   * excepciones por medición.
   */
  private disabledFlag = false;

  constructor(deps: HapticsDriverDeps = {}) {
    const native = deps.native ?? isNative();
    if (native) {
      // Camino preferido: el puente nativo tiene amplitud real y es fiable en
      // WebView, que es donde vive esta app en Android.
      this.api = deps.api === undefined ? (Haptics as unknown as HapticsApi) : deps.api;
      this.vibrate = null;
      this.backend = this.api ? 'native' : 'none';
      if (!this.api) {
        this.errorText = 'isNative() pero el bridge de Haptics no está disponible';
      }
    } else {
      this.api = null;
      this.vibrate = deps.vibrate === undefined ? webVibrateFn() : deps.vibrate;
      this.backend = this.vibrate ? 'web' : 'none';
      if (!this.vibrate) {
        this.errorText = 'navigator.vibrate no existe en esta plataforma';
      }
    }
  }

  get lastError(): string | null {
    return this.errorText;
  }

  get disabled(): boolean {
    return this.disabledFlag;
  }

  play(signature: HapticSignature): void {
    if (this.disabledFlag) return;
    if (this.backend === 'native') {
      this.playNative(signature);
      return;
    }
    if (this.backend === 'web' && this.vibrate) {
      try {
        // El patrón sale del VOCABULARIO, no de un literal aquí: si mañana
        // cambia `[12]` por otra temporización, el camino web lo hereda sin
        // tocar este archivo.
        this.vibrate([...HAPTIC[signature].pattern]);
      } catch (err) {
        this.errorText = `webPlay lanzó: ${String(err)}`;
        // Cerrojo: no se reintenta en cada latido (ver `disabled`).
        this.disabledFlag = true;
      }
    }
  }

  cancel(): void {
    // Solo el camino web tiene "cancelar": `navigator.vibrate(0)` corta el
    // patrón en curso. En nativo no hay equivalente público; los impactos son
    // instantáneos y ya terminaron.
    if (this.backend === 'web' && this.vibrate && !this.disabledFlag) {
      try {
        this.vibrate(0);
      } catch {
        this.errorText = 'cancel lanzó';
        this.disabledFlag = true;
      }
    }
  }

  private playNative(signature: HapticSignature): void {
    if (!this.api) return;
    const urgency = NATIVE_URGENCY[signature] ?? 'light';
    // Fire-and-forget: el hot path no puede esperar una promesa. El rechazo se
    // registra para que el log de arranque lo muestre, en vez de producir un
    // unhandledrejection silencioso.
    void (urgency === 'success' || urgency === 'warning' || urgency === 'error'
      ? this.api.notification({
          type:
            urgency === 'success'
              ? NotificationType.Success
              : urgency === 'warning'
                ? NotificationType.Warning
                : NotificationType.Error,
        })
      : this.api.impact({
          style: urgency === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light,
        })
    ).catch((err: unknown) => {
      this.errorText = `playNative rechazó: ${String(err)}`;
      // Cerrojo: un rechazo del puente significa que no hay actuador. Reintentar
      // en cada latido solo acumularía rechazos no tratados.
      this.disabledFlag = true;
    });
  }
}

export function createHapticsDriver(deps: HapticsDriverDeps = {}): HapticsDriver {
  return new HapticsDriverImpl(deps);
}
