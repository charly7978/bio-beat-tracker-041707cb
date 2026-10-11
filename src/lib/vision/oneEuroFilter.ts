/**
 * FILTRO ONE EURO (1€) — suavizado adaptativo de landmarks.
 *
 * POR QUÉ NO UN EMA PLANO. Un suavizado exponencial tiene un compromiso FIJO:
 * con alpha alto sigue bien el movimiento pero deja pasar el temblor; con alpha
 * bajo elimina el temblor pero introduce latencia perceptible. Para una guía de
 * colocación ese compromiso es el peor de los dos mundos: cuando el usuario
 * mueve el dedo hacia el centro, la guía llega tarde; cuando lo deja quieto, la
 * guía tiembla.
 *
 * El filtro One Euro (Casiez, Roussel & Vogel, CHI 2012, "1€ Filter: A Simple
 * Speed-based Low-pass Filter for Noisy Input in Interactive Systems") rompe
 * ese compromiso: estima la VELOCIDAD de la señal y sube la frecuencia de corte
 * cuando la señal se mueve rápido (poca latencia) y la baja cuando está quieta
 * (mucho suavizado). Un solo parámetro (`beta`) gobierna esa adaptación, y la
 * mejora sobre el EMA es doble: menos jitter en reposo Y menos latencia en
 * movimiento. Es el estándar de facto para suavizar landmarks interactivos.
 *
 * DISEÑO Y RESTRICCIONES.
 *  - Multidimensional: un solo filtro cubre los N componentes de un landmark
 *    (o los 63 de una mano completa) sin crear N objetos.
 *  - Cero asignaciones en `filter()`: el estado vive en `Float64Array`
 *    preasignados y el resultado se lee de `output`.
 *  - Determinista: mismos inputs y mismos `dt` producen exactamente la misma
 *    salida. No hay aleatoriedad de ningún tipo.
 *  - `dt` se sanea: un `dt` no finito o no positivo (frame duplicado, reloj que
 *    retrocede) NO debe envenenar el estado interno. Se ignora el frame.
 */

import { clamp } from '@/utils/math';

export interface OneEuroConfig {
  /** Frecuencia de corte mínima (Hz). Más baja = más suavizado en reposo. */
  minCutoff: number;
  /** Sensibilidad a la velocidad: cuánto sube la corte al moverse rápido. */
  beta: number;
  /** Frecuencia de corte del estimador de velocidad (Hz). */
  dCutoff: number;
}

/**
 * Guardas internas del filtro (segundos). No son umbrales fisiológicos: son
 * cotas de sanidad del integrador temporal. Un `dt` por debajo de 1 ms indica
 * frames duplicados (división por ~0 produce una velocidad falsa); por encima
 * de 250 ms indica que el bucle se detuvo (la velocidad media no representa al
 * movimiento real del usuario).
 */
const MIN_DT_S = 0.001;
const MAX_DT_S = 0.25;

/** Corte mínima segura: evita un tiempo de relajación infinito. */
const MIN_CUTOFF_FLOOR = 1e-3;

const TWO_PI = Math.PI * 2;

/**
 * Coeficiente de suavizado para una frecuencia de corte y un paso temporal.
 * Es la fórmula canónica del filtro: cuanto mayor la corte (o mayor `dt`),
 * más peso a la muestra nueva.
 */
function smoothingFactor(cutoffHz: number, dtS: number): number {
  const tau = 1 / (TWO_PI * Math.max(MIN_CUTOFF_FLOOR, cutoffHz));
  return 1 / (1 + tau / dtS);
}

/**
 * Filtro One Euro n-dimensional. Estado mutable por diseño: se crea una vez por
 * señal y se reutiliza durante toda la sesión.
 */
export class OneEuroFilter {
  private readonly dim: number;
  private readonly cfg: OneEuroConfig;

  /** Última muestra de entrada por componente. */
  private readonly xPrev: Float64Array;
  /** Última derivada suavizada por componente. */
  private readonly dxHatPrev: Float64Array;
  /** Estado del pasa-bajos de la señal por componente. */
  private readonly yPrev: Float64Array;
  /** Resultado vigente. Se lee tras `filter()`; nunca se reasigna. */
  private readonly y: Float64Array;

  private hasPrev = false;

  constructor(dim: number, cfg: OneEuroConfig) {
    if (!Number.isInteger(dim) || dim === 0 || dim !== Math.abs(dim)) {
      throw new Error(`OneEuroFilter: dimension invalida (${dim})`);
    }
    this.dim = dim;
    this.cfg = cfg;
    this.xPrev = new Float64Array(dim);
    this.dxHatPrev = new Float64Array(dim);
    this.yPrev = new Float64Array(dim);
    this.y = new Float64Array(dim);
  }

  /** Dimensión configurada. Útil para validar la entrada del llamador. */
  get dimensions(): number {
    return this.dim;
  }

  /** Resultado vigente (no copiar en el hot path: leer y usar). */
  get output(): Float64Array {
    return this.y;
  }

  /** ¿Tiene ya una muestra previa? Antes de la primera, la salida es la entrada. */
  get initialized(): boolean {
    return this.hasPrev;
  }

  /**
   * Filtra una muestra de `dim` componentes IN-PLACE sobre la salida interna.
   *
   * La primera muestra se acepta tal cual (no hay historia para suavizar) y las
   * siguientes se filtran con la corte adaptada a la velocidad estimada. Un
   * `dtMs` no finito o no positivo se descarta: se conserva el estado anterior
   * sin tocarlo, en vez de corromperlo.
   */
  filter(values: ArrayLike<number>, dtMs: number): void {
    if (values.length !== this.dim) {
      throw new Error(
        `OneEuroFilter: se esperaban ${this.dim} componentes, llegaron ${values.length}`,
      );
    }
    if (!Number.isFinite(dtMs) || !(dtMs > 0)) return;
    const dtS = clamp(dtMs / 1000, MIN_DT_S, MAX_DT_S);

    const n = this.dim;
    if (!this.hasPrev) {
      for (let i = 0; i !== n; i++) {
        const v = values[i]!;
        this.xPrev[i] = v;
        this.dxHatPrev[i] = 0;
        this.yPrev[i] = v;
        this.y[i] = v;
      }
      this.hasPrev = true;
      return;
    }

    // La corte del estimador de velocidad es fija: suaviza la velocidad para
    // que un pico aislado no dispare la adaptación.
    const alphaD = smoothingFactor(this.cfg.dCutoff, dtS);

    for (let i = 0; i !== n; i++) {
      const x = values[i]!;
      const dx = (x - this.xPrev[i]!) / dtS;
      // Pasa-bajos de la derivada: estado previo más el peso de la muestra nueva.
      const dxHat = this.dxHatPrev[i]! + alphaD * (dx - this.dxHatPrev[i]!);
      this.dxHatPrev[i] = dxHat;

      // La corte sube con la velocidad: rápido implica poca latencia; quieto,
      // mucho suavizado. Este es el corazón del filtro.
      const cutoff = this.cfg.minCutoff + this.cfg.beta * Math.abs(dxHat);
      const alpha = smoothingFactor(cutoff, dtS);

      const yPrev = this.yPrev[i]!;
      const y = yPrev + alpha * (x - yPrev);
      this.yPrev[i] = y;
      this.xPrev[i] = x;
      this.y[i] = y;
    }
  }

  /** Velocidad suavizada vigente por componente (unidades/s). Solo lectura. */
  velocityInto(out: Float64Array): void {
    if (out.length !== this.dim) {
      throw new Error(
        `OneEuroFilter: salida de velocidad de tamano ${out.length}, se esperaban ${this.dim}`,
      );
    }
    out.set(this.dxHatPrev);
  }

  /**
   * Borra la historia. Se llama al cambiar de cámara, de modo o de sesión: sin
   * esto, la primera muestra de la nueva escena se mezclaría con la última de la
   * anterior y la guía arrancaría desviada.
   */
  reset(): void {
    this.hasPrev = false;
    this.xPrev.fill(0);
    this.dxHatPrev.fill(0);
    this.yPrev.fill(0);
    this.y.fill(0);
  }
}

/** Crea un filtro One Euro de `dim` componentes con la configuración dada. */
export function createOneEuro(dim: number, cfg: OneEuroConfig): OneEuroFilter {
  return new OneEuroFilter(dim, cfg);
}
