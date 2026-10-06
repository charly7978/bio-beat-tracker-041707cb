import { beatsPerPulse, decideBeatHaptic, decideHaptic, type HapticContext } from './hapticPolicy';
import type { HapticSignature, VibrateFn } from './hapticLanguage';
import { createHapticsDriver, type HapticsBackend, type HapticsDriver } from './hapticsDriver';

/**
 * FACLADA DE RETROALIMENTACIÓN — El único punto por el que la app vibra.
 *
 * POR QUÉ EXISTE. Sin esta capa, cada componente decidiría por su cuenta si
 * vibra, con qué patrón y cada cuánto. Cuatro llamadores independientes
 * significarían cuatro copias de las reglas de "no vibrar en reposo", "no
 * marcar sin latido real" y "limitar la carga cognitiva". Bastaría un
 * `navigator.vibrate` olvidado en un handler para romper las tres.
 *
 * Aquí se concentran, y son la única vía:
 *   - `notify(sig)`  → un evento concreto (toca, cambio de fase, fin).
 *   - `onBeat(ctx)`  → el pulso por latido, con limitador de ritmo.
 *
 * SIN ASIGNACIONES EN EL CAMINO CALIENTE. `onBeat` se evalúa en cada frame
 * durante la medición. Antes de pedir decisión a la política comprueba
 * `hasRealBeat`, que es falso en la gran mayoría de los frames: así la
 * política (que sí devuelve objetos) solo se invoca 1-2 veces por segundo en
 * lugar de 60.
 *
 * DEGRADACIÓN. Sin `navigator.vibrate` (escritorio) o con el interruptor del
 * usuario apagado, no ocurre nada y no se lanza nada. La ausencia de háptica
 * nunca es un error: el canal táctil solo existe en un móvil.
 */

/** Factoría de la función de vibración. Inyectable para poder testear. */
export type VibrateFactory = () => VibrateFn | null;

/** Contexto de la política más el instante actual, para deduplicar. */
export interface TimedContext extends HapticContext {
  now: number;
}

export interface FeedbackHubOptions {
  /**
   * Devuelve la función de vibración o `null` si no hay soporte.
   * @deprecated usar `driverFactory`: `navigator.vibrate` por sí solo no es
   * fiable en WebView, que es donde corre la app en Android.
   */
  vibrate?: VibrateFactory;
  /** Fábrica del driver de háptica. Por defecto elige por plataforma. */
  driverFactory?: () => HapticsDriver;
  /**
   * Ventana de deduplicación en ms para firmas iniciadas por el usuario.
   *
   * Motivo: un doble toque, o un `pointerdown` que además dispara un `click`,
   * no debe sonar dos veces. Las firmas del pipeline NO se deduplican por
   * tiempo: dos arritmias reales en 200 ms son dos hechos distintos que el
   * usuario debe notar.
   */
  userDedupMs?: number;
  /** Frecuencia cardíaca inicial, para el limitador de ritmo del pulso. */
  bpm?: number;
}

export interface FeedbackHub {
  /** Evento concreto. Devuelve si emitió y por qué. */
  notify(signature: HapticSignature, ctx: HapticContext): boolean;
  /** Pulso por latido. Devuelve si emitió. */
  onBeat(ctx: HapticContext): boolean;
  setEnabled(on: boolean): void;
  setReducedMotion(on: boolean): void;
  setBpm(bpm: number): void;
  /** ¿Hay soporte real de háptica en esta plataforma? */
  readonly supported: boolean;
  /** Backend activo: `native` en Android, `web` en escritorio, `none` sin soporte. */
  readonly backend: HapticsBackend;
  /** Por qué no vibró, o la última razón de emisión. */
  lastReason(): string;
  /** Contadores para telemetría y tests. */
  stats(): { emitted: number; suppressed: number; lastSignature: string | null };
}

/** `navigator.vibrate` real, o `null` si la plataforma no lo tiene. */
export const defaultVibrateFactory: VibrateFactory = () => {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { vibrate?: VibrateFn };
  if (typeof nav.vibrate !== 'function') return null;
  // Se devuelve una envoltura: invocado desligado del objeto, en algunos
  // WebView `navigator.vibrate` lanza "Illegal invocation".
  return (pattern) => nav.vibrate(pattern);
};


/**
 * Firmas iniciadas por el usuario (un toque), frente a las que describe el
 * pipeline. Solo las primeras se deduplican: dos toques rápidos son un solo
 * gesto, pero dos arritmias seguidas son dos hechos.
 *
 * Réplica local del criterio de `hapticPolicy` para poder deduplicar ANTES de
 * pedir decisión, sin pagar un objeto por frame. `feedbackHub.test.ts` verifica
 * que este conjunto coincide con el de la política: si se desviaran, la
 * deduplicación caería sobre las firmas equivocadas.
 */
const USER_SIGS: ReadonlySet<HapticSignature> = new Set<HapticSignature>([
  'tap',
  'commit',
  'sessionEnd',
  'error',
]);

function isUserInitiated(signature: HapticSignature): boolean {
  return USER_SIGS.has(signature);
}

class FeedbackHubImpl implements FeedbackHub {
  private readonly driver: HapticsDriver;
  private readonly userDedupMs: number;
  private readonly lastUserFire = new Map<HapticSignature, number>();
  private lastReasonText: string;

  private enabled = true;
  private reducedMotion = false;
  private bpm: number;
  /** Latidos contados desde el último pulso emitido. */
  private beatsSincePulse = 0;
  private emittedCount = 0;
  private suppressedCount = 0;
  private lastSig: string | null = null;

  constructor(opts: FeedbackHubOptions = {}) {
    // El driver decide la plataforma. `opts.vibrate` se acepta como override
    // (tests y back-compat), pero NUNCA es el camino por defecto: en Android
    // WebView `navigator.vibrate` no es fiable, y de ahí venía el bug.
    let driver: HapticsDriver;
    try {
      driver = opts.driverFactory
        ? opts.driverFactory()
        : opts.vibrate
          ? createHapticsDriver({ native: false, vibrate: opts.vibrate() })
          : createHapticsDriver();
    } catch {
      // Una fábrica que lanza (permisos, WebView raro) degrada a "sin háptica"
      // en lugar de tumbar el bucle de render.
      driver = createHapticsDriver({ native: false, vibrate: null });
    }
    this.driver = driver;
    this.userDedupMs = opts.userDedupMs ?? 120;
    const bpm = opts.bpm;
    this.bpm = typeof bpm === 'number' && Number.isFinite(bpm) && bpm > 0 ? bpm : 0;
    this.lastReasonText = driver.lastError ?? `backend ${driver.backend}`;
  }

  /** Backend activo: `native` en Android, `web` en escritorio. */
  get backend(): HapticsBackend {
    return this.driver.backend;
  }

  get supported(): boolean {
    return this.driver.backend !== 'none' && !this.driver.disabled;
  }

  lastReason(): string {
    return this.lastReasonText;
  }

  stats(): { emitted: number; suppressed: number; lastSignature: string | null } {
    return { emitted: this.emittedCount, suppressed: this.suppressedCount, lastSignature: this.lastSig };
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) {
      // Corta la vibración en curso: 0 cancela el patrón activo (MDN).
      this.cancelPattern();
      this.beatsSincePulse = 0;
    }
  }

  setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
  }

  setBpm(bpm: number): void {
    if (Number.isFinite(bpm) && bpm > 0) this.bpm = bpm;
  }

  notify(signature: HapticSignature, ctx: HapticContext): boolean {
    const effective = this.effectiveContext(ctx);

    if (isUserInitiated(signature)) {
      const last = this.lastUserFire.get(signature);
      if (last !== undefined && effective.now - last < this.userDedupMs) {
        return this.record(false, `firma "${signature}" deduplicada`);
      }
    }

    const decision = decideHaptic(effective, signature);
    if (!decision.vibrate) return this.record(false, decision.reason);

    // Se usa el resultado REAL de `fire`, no el de la política: si la
    // plataforma no tiene actuador, o el vibrate lanzó, la política pudo
    // decir "sí" y aun así no hubo nada que sentir. Reportar `true` sin
    // emisión sería una telemetria mentirosa: el usuario creería que
    // tiene el tactil activo cuando no lo tiene.
    const fired = this.fire(signature);
    if (!fired) return this.record(false, this.lastReasonText);
    if (isUserInitiated(signature)) this.lastUserFire.set(signature, effective.now);
    return this.record(true, decision.reason);
  }

  onBeat(ctx: HapticContext): boolean {
    const effective = this.effectiveContext(ctx);

    // Filtro barato ANTES de pedir decisión: la política devuelve un objeto y
    // esto corre en cada frame. Sin latido real no hay nada que decidir.
    if (!effective.hasRealBeat) {
      return this.record(false, 'sin latido real en este frame');
    }

    // Limitador de ritmo: por encima de MAX_RHYTHMIC_HZ se pulsa 1 de cada N
    // latidos. Sin esto, a 180 lpm la app emitiría 3 pulsos/s durante 60 s.
    const every = beatsPerPulse(this.bpm);
    this.beatsSincePulse += 1;
    if (this.beatsSincePulse < every) {
      return this.record(false, `latido ${this.beatsSincePulse}/${every} (limitador)`);
    }
    this.beatsSincePulse = 0;

    const decision = decideBeatHaptic(effective);
    if (!decision.vibrate) return this.record(false, decision.reason);

    // El latido usa la firma `tap`: un pulso corto y limpio, que es justo lo
    // que el vocabulario diseñó para "el dedo confirmó algo". La decisión de
    // QUÉ patrón se juega la toma el driver según la plataforma.
    if (!this.fire('tap')) return this.record(false, this.lastReasonText);
    return this.record(true, decision.reason);
  }

  /** Aplica los ajustes del hub sobre el contexto recibido. */
  private effectiveContext(ctx: HapticContext): TimedContext {
    return {
      ...ctx,
      enabled: ctx.enabled && this.enabled,
      reducedMotion: ctx.reducedMotion || this.reducedMotion,
      now: nowMs(),
    };
  }

  /**
   * Ejecuta una firma. El driver decide CÓMO se juega: impacto nativo o patrón
   * temporal web. El hub no compone patrones: eso es trabajo del vocabulario.
   */
  private fire(signature: HapticSignature): boolean {
    if (this.driver.backend === 'none' || this.driver.disabled) {
      this.lastReasonText = this.driver.lastError ?? 'sin soporte de vibración';
      return false;
    }
    try {
      this.driver.play(signature);
      // El driver captura sus propios fallos y se cierra, así que `play` no
      // lanza. Si se cerró AQUÍ, la emisión NO ocurrió: reportarla como
      // exitosa sería contar un latido que nadie sintió, y además taparía el
      // motivo real del fallo en `lastReason()`.
      if (this.driver.disabled) {
        this.lastReasonText = this.driver.lastError ?? 'la vibración falló';
        return false;
      }
      return true;
    } catch {
      // Una API que lanza no puede tumbar el bucle de render ni la medición.
      // El canal táctil se pierde; la app sigue funcionando.
      this.lastReasonText = 'la vibración falló y se desactivó';
      return false;
    }
  }

  private cancelPattern(): void {
    this.driver.cancel();
  }

  private record(emitted: boolean, reason: string): boolean {
    this.lastReasonText = reason;
    if (emitted) {
      this.emittedCount += 1;
      this.lastSig = reason;
    } else {
      this.suppressedCount += 1;
    }
    return emitted;
  }
}

/** Reloj inyectable: los tests fijan el tiempo, la app usa el real. */
let clock: () => number = () => Date.now();

export function setFeedbackClock(fn: () => number): void {
  clock = fn;
}

function nowMs(): number {
  return clock();
}

export function createFeedbackHub(opts: FeedbackHubOptions = {}): FeedbackHub {
  return new FeedbackHubImpl(opts);
}
